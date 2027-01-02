/**
 * Self-update (docs/specs/UPDATES.md): checks GitHub's releases every hour,
 * downloads and verifies a release's tarball, stages it under
 * /var/lib/wisp/updates/ and hands it to wisp-updater.service, which installs
 * it and restarts Wisp.
 */
import { readFileSync, createReadStream } from 'node:fs';
import { mkdir, readdir, rm, access, writeFile, rename } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile as execFileCb, spawn } from 'node:child_process';
import { promisify } from 'node:util';

import { createAppError } from './appErrors.js';
import { getSettings } from './settings.js';
import { writeResponseToFile } from './downloads/index.js';
import { ssrfSafeFetch } from './outbound/index.js';
import { createStallWatchdog, stallMinutes, killProcessGroup } from './storage/index.js';
import { createEmitter, runPrivileged } from './base/index.js';
import { log } from './log.js';

const execFileAsync = promisify(execFileCb);

const __dirname = dirname(fileURLToPath(import.meta.url));
/* backend/src/lib → project root (install dir on the deployed host) */
const INSTALL_DIR = resolve(__dirname, '../../..');

/**
 * Staging directory for downloaded tarballs and extracted release trees. Lives
 * under /var/lib/wisp/ which is created and chowned to the deploy user by
 * scripts/linux/setup/dirs.sh — `/opt` (the typical install dir parent) is
 * root-owned, so staging beside the install dir would need sudo.
 */
const STAGING_ROOT = '/var/lib/wisp/updates';
/** The updater takes a staged tree by this name only (backend/scripts/wisp-updater, STAGING_PREFIX). */
const STAGED_TREE_PREFIX = 'staging-';
/** A downloaded release and its checksum file. */
const RELEASE_ARCHIVE_RE = /^wisp-.+\.tar\.gz(\.sha256)?$/;

const DEFAULT_REPO = 'acdtrx/wisp';
function getRepo() {
  return (process.env.WISP_UPDATE_REPO || DEFAULT_REPO).trim();
}

const UPDATER_UNIT = 'wisp-updater.service';
const UPDATER_UNIT_FILE = '/etc/systemd/system/wisp-updater.service';
const TARGET_FILE = join(STAGING_ROOT, 'target');

const CHECK_INTERVAL_MS = 60 * 60 * 1000; // hourly
const INITIAL_DELAY_MS = 30_000;
const HTTP_TIMEOUT_MS = 30_000;
/** A release, or a page of releases with their notes: a few hundred KB. */
const GITHUB_JSON_MAX_BYTES = 8 * 1024 * 1024;

/* Releases fetched per beta check. The newest release is always in the first
 * page, so this only has to cover "the highest version isn't the newest by
 * date" — a stable cut published after a later-numbered prerelease. */
const BETA_LIST_SIZE = 15;

/* In-memory cache. Shape exposed via getCachedStatus(). */
const cache = {
  current: getCurrentVersion(),
  latest: null,
  available: false,
  notes: null,
  publishedAt: null,
  asset: null,
  sha256Asset: null,
  lastChecked: null,
  lastError: null,
};

/** The running release's version: the root package.json's, the one source (every tree ships it). */
export function getCurrentVersion() {
  try {
    const pkg = JSON.parse(readFileSync(resolve(INSTALL_DIR, 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    /* No readable package.json: no version to compare with, so every release is newer. */
    return '0.0.0';
  }
}

const NUMERIC_IDENTIFIER_RE = /^\d+$/;

/* Leading `v` optional, trailing `+build` metadata (and anything else past the
 * prerelease) ignored — build metadata carries no precedence. */
function parseSemver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v).trim());
  if (!m) return { major: 0, minor: 0, patch: 0, prerelease: [] };
  return {
    major: parseInt(m[1], 10),
    minor: parseInt(m[2], 10),
    patch: parseInt(m[3], 10),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

/* Semver identifier precedence: two numeric identifiers compare numerically, a
 * numeric identifier is always lower than an alphanumeric one, and two
 * alphanumerics compare in ASCII order. */
function comparePrereleaseIdentifier(a, b) {
  const aNumeric = NUMERIC_IDENTIFIER_RE.test(a);
  const bNumeric = NUMERIC_IDENTIFIER_RE.test(b);
  if (aNumeric && bNumeric) return parseInt(a, 10) - parseInt(b, 10);
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function comparePrerelease(a, b) {
  /* A version with a prerelease list is lower than the same version without. */
  if (a.length === 0) return b.length === 0 ? 0 : 1;
  if (b.length === 0) return -1;
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    const cmp = comparePrereleaseIdentifier(a[i], b[i]);
    if (cmp !== 0) return cmp;
  }
  /* Prefix-equal: the shorter list is lower (2.2.0-beta < 2.2.0-beta.1). */
  return a.length - b.length;
}

/**
 * Compare two semver strings by spec precedence. Returns >0 if a>b, 0 if eq,
 * <0 if a<b. Exported for verification.
 */
export function compareSemver(a, b) {
  const va = parseSemver(a);
  const vb = parseSemver(b);
  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  if (va.patch !== vb.patch) return va.patch - vb.patch;
  return comparePrerelease(va.prerelease, vb.prerelease);
}

/** Notified after every check settles — success, failure or the hourly poll —
 *  since each rewrites the cached status. No replay: a cue to read it again. */
const updateChange = createEmitter('wispUpdate: change', log);

export const subscribeWispUpdateChange = updateChange.subscribe;

function announceWispUpdateChange() {
  updateChange.emit();
}

export function getCachedStatus() {
  return {
    current: cache.current,
    latest: cache.latest,
    available: cache.available,
    notes: cache.notes,
    publishedAt: cache.publishedAt,
    lastChecked: cache.lastChecked,
    lastError: cache.lastError,
    repo: getRepo(),
  };
}

/* Records the failure on the cache and returns the error to throw, so every
 * check failure timestamps itself the same way. */
function checkFailure(lastError, message, detail) {
  cache.lastError = lastError;
  cache.lastChecked = new Date().toISOString();
  return createAppError('UPDATE_CHECK_UNAVAILABLE', message, detail);
}

function malformedResponse() {
  return checkFailure('Malformed GitHub API response', 'Malformed GitHub API response');
}

/* In this fetch, DOWNLOAD_FAILED is only the body's size bound tripping: the
 * guard and the network fail with other codes, or none. */
function overSizeBound(err) {
  return err?.code === 'DOWNLOAD_FAILED';
}

function answerTooLarge(err) {
  return checkFailure(
    'GitHub API answer too large',
    `GitHub Releases answered more than its ${GITHUB_JSON_MAX_BYTES}-byte bound`,
    err.message,
  );
}

/** GET a GitHub API endpoint. Returns null on 404 — the repo has no releases. */
async function fetchGithubJson(url, signal) {
  /* One deadline over the request and its (small) JSON body. */
  const deadline = AbortSignal.timeout(HTTP_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let res;
  try {
    res = await ssrfSafeFetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'application/vnd.github+json',
        'User-Agent': `wisp-updater/${cache.current}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: requestSignal,
      maxBodyBytes: GITHUB_JSON_MAX_BYTES,
    });
  } catch (err) {
    if (overSizeBound(err)) throw answerTooLarge(err);
    if (deadline.aborted) {
      throw checkFailure('GitHub API timed out', 'GitHub Releases did not answer in time', err.message);
    }
    throw checkFailure(`Network error: ${err.message}`, 'Failed to reach GitHub Releases', err.message);
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.text().catch(() => '' /* the status is the error; the body only adds detail */);
    throw checkFailure(`GitHub API ${res.status}`, `GitHub API returned ${res.status}`, body.slice(0, 200));
  }
  let data;
  try {
    data = await res.json();
  } catch (err) {
    if (overSizeBound(err)) throw answerTooLarge(err);
    if (deadline.aborted) {
      throw checkFailure('GitHub API timed out', 'GitHub Releases did not answer in time', err.message);
    }
    data = null;
  }
  if (!data || typeof data !== 'object') throw malformedResponse();
  return data;
}

/**
 * Stable channel. GitHub's `releases/latest` excludes prereleases server-side,
 * so the release it names is always the newest stable one.
 */
async function fetchStableRelease(repo, signal) {
  const data = await fetchGithubJson(`https://api.github.com/repos/${repo}/releases/latest`, signal);
  if (data === null) return null;
  if (Array.isArray(data)) throw malformedResponse();
  return data;
}

/**
 * Beta channel. Lists recent releases (prereleases included) and picks the
 * highest semver tag among the published ones. No release in the window —
 * empty repo, or drafts only — reads as "nothing to update to".
 */
async function fetchBetaRelease(repo, signal) {
  const data = await fetchGithubJson(
    `https://api.github.com/repos/${repo}/releases?per_page=${BETA_LIST_SIZE}`,
    signal,
  );
  if (data === null) return null;
  if (!Array.isArray(data)) throw malformedResponse();
  let best = null;
  for (const release of data) {
    if (!release || typeof release !== 'object' || release.draft === true) continue;
    if (best === null || compareSemver(release.tag_name || '', best.tag_name || '') > 0) {
      best = release;
    }
  }
  return best;
}

/** Fill the cache from a GitHub release object (or clear it when given null). */
function cacheRelease(release) {
  cache.lastError = null;
  cache.lastChecked = new Date().toISOString();
  if (!release) {
    /* Nothing published on this channel — not an error, just nothing to update to. */
    cache.latest = null;
    cache.available = false;
    cache.notes = null;
    cache.publishedAt = null;
    cache.asset = null;
    cache.sha256Asset = null;
    return getCachedStatus();
  }

  const tag = String(release.tag_name || '');
  const latest = tag.replace(/^v/, '');
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const tarballAsset = assets.find((a) => /^wisp-[\d].*\.tar\.gz$/.test(a.name || ''));
  const sha256Asset = assets.find((a) => /^wisp-[\d].*\.tar\.gz\.sha256$/.test(a.name || ''));

  cache.latest = latest || null;
  cache.publishedAt = release.published_at || null;
  cache.notes = release.body || null;
  cache.asset = tarballAsset
    ? { name: tarballAsset.name, url: tarballAsset.browser_download_url, size: tarballAsset.size }
    : null;
  cache.sha256Asset = sha256Asset
    ? { name: sha256Asset.name, url: sha256Asset.browser_download_url }
    : null;
  /* Strictly newer only — a beta host that flips back to stable is never
   * offered a downgrade, it just waits for stable to catch up. */
  cache.available = !!latest && compareSemver(latest, cache.current) > 0 && !!cache.asset && !!cache.sha256Asset;
  return getCachedStatus();
}

/**
 * Find the release this host's channel should be on, parse it, and update the
 * cache. Returns the new cached status. Throws
 * { code: 'UPDATE_CHECK_UNAVAILABLE', ... } on network/parse errors so route
 * handlers can map to a 503.
 *
 * The channel is read from settings at check time — flipping it in the UI takes
 * effect on the next check, with no wiring from settings back into the checker.
 */
export async function checkForUpdate(signal) {
  try {
    const repo = getRepo();
    const { updateChannel } = await getSettings();
    const release = updateChannel === 'beta'
      ? await fetchBetaRelease(repo, signal)
      : await fetchStableRelease(repo, signal);
    return cacheRelease(release);
  } finally {
    // A failure records itself on the cache too (lastError, lastChecked).
    announceWispUpdateChange();
  }
}

async function downloadToFile(url, destPath, onProgress, signal) {
  // Route through the same SSRF-safe fetch used for library downloads: DNS-pinned,
  // private/loopback IPs blocked, and every redirect Location re-validated. The
  // asset URL comes from the GitHub API (not user input at the API layer), so this
  // is defense-in-depth against a hostile WISP_UPDATE_REPO or a redirect to an
  // internal endpoint.
  const res = await ssrfSafeFetch(url, {
    method: 'GET',
    headers: { 'User-Agent': `wisp-updater/${cache.current}`, 'Accept': 'application/octet-stream' },
    signal,
  });
  if (!res.ok) {
    throw createAppError('DOWNLOAD_FAILED', `Download failed (HTTP ${res.status})`, url);
  }
  const totalHeader = res.headers.get('content-length');
  const total = totalHeader ? parseInt(totalHeader, 10) : null;
  let lastReport = 0;
  /* Shared with library downloads: backpressured pipeline, write errors
   * (ENOSPC) reject instead of crashing, partial file removed on failure. */
  const received = await writeResponseToFile(res, destPath, (loaded) => {
    const now = Date.now();
    if (onProgress && now - lastReport > 250) {
      lastReport = now;
      onProgress({ received: loaded, total });
    }
  });
  if (onProgress) onProgress({ received, total: total || received });
  return { received, total };
}

/*
 * The release tar extract is bounded on inactivity: GNU tar
 * prints a checkpoint dot every 100 records (~1 MB), and tar is stopped after
 * TAR_IDLE_MS without one. macOS dev has bsdtar, which has no checkpoints: a
 * fixed bound there.
 */
const TAR_IDLE_MS = 60_000;

function extractTarball(tarballPath, stagingDir) {
  const args = ['-xzf', tarballPath, '-C', stagingDir, '--strip-components=1'];
  if (process.platform !== 'linux') return execFileAsync('tar', args, { timeout: TAR_IDLE_MS });
  return new Promise((resolve, reject) => {
    /* tar -z forks (a reader and gzip) that hold its pipes too: tar runs in a
     * process group of its own, and a stall kills the whole group. */
    const tar = spawn('tar', [...args, '--checkpoint=100', '--checkpoint-action=dot'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let stderr = '';
    const watchdog = createStallWatchdog({ stallMs: TAR_IDLE_MS, onStall: () => killProcessGroup(tar) });
    tar.stdout.on('data', watchdog.poke);
    tar.stderr.on('data', (d) => { watchdog.poke(); stderr = (stderr + d).slice(-4096); });
    tar.on('error', (err) => { watchdog.stop(); reject(err); });
    tar.on('close', (code, signal) => {
      watchdog.stop();
      if (watchdog.fired) reject(createAppError('UPDATE_CHECK_UNAVAILABLE', `Unpacking the release made no progress for ${stallMinutes(TAR_IDLE_MS)} and was stopped`));
      else if (code === 0) resolve();
      else reject(createAppError('UPDATE_CHECK_UNAVAILABLE', 'Unpacking the release failed', stderr.replace(/^\.+/gm, '').trim() || `tar exited ${code ?? signal}`));
    });
  });
}

async function fileSha256(path) {
  return await new Promise((resolveHash, reject) => {
    const h = createHash('sha256');
    const s = createReadStream(path);
    s.on('data', (chunk) => h.update(chunk));
    s.on('end', () => resolveHash(h.digest('hex')));
    s.on('error', reject);
  });
}

/**
 * Remove every staged tree under `root`: an earlier attempt's, and the one a
 * rolled-back release leaves for a look until the next download.
 */
export async function removeStagedTrees(root) {
  for (const name of await readdir(root)) {
    if (name.startsWith(STAGED_TREE_PREFIX)) await rm(join(root, name), { recursive: true, force: true });
  }
}

/** Remove every downloaded tarball and checksum file under `root`. Returns their names. */
export async function removeReleaseArchives(root) {
  const archives = (await readdir(root)).filter((name) => RELEASE_ARCHIVE_RE.test(name));
  for (const name of archives) await rm(join(root, name), { force: true });
  return archives;
}

/**
 * At the start, before a download can begin: remove what one that a stop of
 * Wisp cut left. Staged trees stay (removeStagedTrees says for how long).
 */
export async function removeCutDownloads(log) {
  try {
    const files = await removeReleaseArchives(STAGING_ROOT);
    if (files.length > 0) log.warn({ files }, 'Removed the files of a release download that was cut');
  } catch (err) {
    if (err.code !== 'ENOENT') log.warn({ err: err.message, dir: STAGING_ROOT }, 'Could not remove the files of a cut release download');
  }
}

/**
 * Download the latest release tarball + sha256, verify, extract to a staging
 * dir under `root`. Returns the staging dir absolute path. The tarball and its
 * checksum are gone when it ends, however it ends, and the tree too when it fails.
 *
 * Progress callback receives one of:
 *   { step: 'download', received, total }
 *   { step: 'verify' }
 *   { step: 'extract' }
 */
export async function downloadAndStage(onProgress, signal, { root = STAGING_ROOT } = {}) {
  if (!cache.asset || !cache.sha256Asset) {
    throw createAppError('UPDATE_CHECK_UNAVAILABLE', 'No update available — run check first');
  }
  const version = cache.latest;
  await mkdir(root, { recursive: true });
  const stagingDir = join(root, `${STAGED_TREE_PREFIX}${version}`);
  const tarballPath = join(root, `wisp-${version}.tar.gz`);
  const shaPath = `${tarballPath}.sha256`;

  await removeStagedTrees(root);
  await removeReleaseArchives(root);

  try {
    if (onProgress) onProgress({ step: 'download', received: 0, total: cache.asset.size || null });
    await downloadToFile(cache.asset.url, tarballPath, (p) => {
      if (onProgress) onProgress({ step: 'download', received: p.received, total: p.total });
    }, signal);

    /* Tiny file — fetch via fetch, parse "<hash>  filename" format from sha256sum. */
    await downloadToFile(cache.sha256Asset.url, shaPath, null, signal);

    if (onProgress) onProgress({ step: 'verify' });
    const expected = readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
    const actual = await fileSha256(tarballPath);
    if (!/^[0-9a-f]{64}$/i.test(expected) || actual.toLowerCase() !== expected.toLowerCase()) {
      throw createAppError('HASH_FAILED', 'Tarball checksum mismatch', `expected ${expected}, got ${actual}`);
    }

    if (onProgress) onProgress({ step: 'extract' });
    await mkdir(stagingDir, { recursive: true });
    /* Tarball top-level dir is `wisp/`; --strip-components=1 puts contents at stagingDir root. */
    await extractTarball(tarballPath, stagingDir);

    checkStagedVersion(stagingDir, version);
    return stagingDir;
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true });
    throw err;
  } finally {
    await removeReleaseArchives(root);
  }
}

/**
 * How long a claimed install may stay in flight: the updater unit's start
 * limit (`TimeoutStartSec=1800` in systemd/linux/wisp-updater.service). An
 * updater that fails before it stops this process never comes back to release
 * the claim; past this, systemd has failed the unit, so a new install is safe.
 */
const INSTALL_CLAIM_MAX_MS = 30 * 60_000;

/** When the current install was claimed (monotonic ms, `performance.now()` — a wall-clock step can't skew the expiry), or null when none is in flight. */
let installClaimedAt = null;

/**
 * Claim the one install slot: returns a release function, or null when an
 * install is already in flight. Synchronous, so a caller that claims before
 * its first await can't race another request between check and claim. The
 * caller releases on failure only — after a successful hand-off the updater
 * stops this process, and a second install in that window must still be
 * refused. A claim older than INSTALL_CLAIM_MAX_MS has expired.
 */
export function claimUpdateInstall() {
  if (installClaimedAt !== null && performance.now() - installClaimedAt < INSTALL_CLAIM_MAX_MS) return null;
  const claimedAt = performance.now();
  installClaimedAt = claimedAt;
  return () => {
    if (installClaimedAt === claimedAt) installClaimedAt = null;
  };
}

/**
 * The staged tree is the release asked for: its root package.json, the version's
 * one source, holds `version`. Throws UPDATE_CHECK_UNAVAILABLE otherwise.
 */
export function checkStagedVersion(stagingDir, version) {
  let stagingVersion = null;
  try {
    stagingVersion = JSON.parse(readFileSync(join(stagingDir, 'package.json'), 'utf8')).version;
  } catch (err) {
    throw createAppError('UPDATE_CHECK_UNAVAILABLE', 'Staged tree is missing its package.json', err.message);
  }
  if (stagingVersion !== version) {
    throw createAppError('UPDATE_CHECK_UNAVAILABLE', 'Staged tree version mismatch', `expected ${version}, got ${stagingVersion}`);
  }
}

/**
 * Start wisp-updater.service on the staged tree. It is a unit of its own, so it
 * outlives this process when it stops wisp.service. The staging path travels in
 * /var/lib/wisp/updates/target; the install folder is in the unit. The page
 * sees the end in GET /api/host's `wispVersion`, and the updater's progress is
 * in the journal (`journalctl -u wisp-updater.service`).
 */
export async function applyUpdate(stagingPath) {
  if (typeof stagingPath !== 'string' || !stagingPath.startsWith(`${STAGING_ROOT}/${STAGED_TREE_PREFIX}`)) {
    throw createAppError('INVALID_REQUEST', 'staging path must be inside /var/lib/wisp/updates/');
  }
  try {
    await access(UPDATER_UNIT_FILE);
  } catch {
    throw createAppError(
      'UPDATE_CHECK_UNAVAILABLE',
      `${UPDATER_UNIT_FILE} missing — run setup as root: <install-dir>/scripts/linux/setup/common-steps.sh <install-dir> <deploy-user>`
    );
  }

  /* Atomic write: stage to .tmp, rename into place. The updater reads this
   * file on start, so a partial write would be a real bug. */
  const tmp = `${TARGET_FILE}.tmp`;
  await writeFile(tmp, `${stagingPath}\n`, { mode: 0o644 });
  await rename(tmp, TARGET_FILE);

  // --no-block returns at once; 15 s means sudo or systemd hung.
  await runPrivileged('/usr/bin/systemctl', ['start', '--no-block', UPDATER_UNIT], { timeoutMs: 15_000 });
  return { started: true };
}

let intervalId = null;
let initialTimeoutId = null;
let activeAbort = null;

/** Start the hourly auto-check. First check after INITIAL_DELAY_MS. */
export function startUpdateChecker(log) {
  if (intervalId != null) return;
  function run() {
    const ac = new AbortController();
    activeAbort = ac;
    checkForUpdate(ac.signal)
      .catch((err) => {
        if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') return;
        if (log) log.warn({ err: err.message }, 'Wisp update check failed');
      })
      .finally(() => {
        if (activeAbort === ac) activeAbort = null;
      });
  }
  initialTimeoutId = setTimeout(() => {
    initialTimeoutId = null;
    run();
  }, INITIAL_DELAY_MS);
  intervalId = setInterval(run, CHECK_INTERVAL_MS);
}

export function stopUpdateChecker() {
  if (initialTimeoutId != null) {
    clearTimeout(initialTimeoutId);
    initialTimeoutId = null;
  }
  if (intervalId != null) {
    clearInterval(intervalId);
    intervalId = null;
  }
  if (activeAbort != null) {
    try { activeAbort.abort(); } catch { /* abort is sync — ignore odd platforms */ }
    activeAbort = null;
  }
}
