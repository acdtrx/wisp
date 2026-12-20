/**
 * Download the latest Home Assistant OS KVM image from GitHub releases.
 * Uses the KVM image linked from https://www.home-assistant.io/installation/linux/
 * (haos_ova-*.qcow2.xz), with fallback to haos_generic-x86-64-*.qcow2.xz, from the
 * newest release that carries one: a release can be published with part of its
 * assets (18.5 held the Raspberry Pi and Yellow images alone).
 */

import { unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

import { ensureImageDir } from '../paths.js';
import { openUniqueFile } from './downloadUtils.js';
import { ssrfSafeFetch } from '../outbound/index.js';
import { downloadWithProgress } from './downloadFromUrl.js';
import { createAppError } from '../appErrors.js';
import { createStallWatchdog, stallMinutes } from '../storage/index.js';

/** The release lookup is one small JSON reply (CODING-RULES §6). */
const GITHUB_API_TIMEOUT_MS = 15_000;
/** The newest releases looked through, release candidates among them. */
const RELEASES_READ = 10;
/** Those releases' JSON, their assets listed: about a megabyte. */
const GITHUB_RELEASES_MAX_BYTES = 8 * 1024 * 1024;
/** xz runs as long as the image is big: killed only after this long without output. */
const XZ_STALL_MS = 10 * 60_000;

const GITHUB_API = `https://api.github.com/repos/home-assistant/operating-system/releases?per_page=${RELEASES_READ}`;
const ASSET_PATTERNS = [
  /^haos_ova-[\d.]+\.qcow2\.xz$/,           // KVM image from official docs
  /^haos_generic-x86-64-[\d.]+\.qcow2\.xz$/, // alternative naming in releases
];

/**
 * The KVM qcow2.xz asset of the newest stable release that has one, from GitHub's
 * release list (newest first): its download URL and the image's final filename.
 */
export async function getLatestHaosAsset() {
  const headers = { Accept: 'application/vnd.github+json' };
  const token = process.env.GITHUB_TOKEN;
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await ssrfSafeFetch(GITHUB_API, {
    headers,
    signal: AbortSignal.timeout(GITHUB_API_TIMEOUT_MS),
    maxBodyBytes: GITHUB_RELEASES_MAX_BYTES,
  });
  if (!res.ok) {
    throw createAppError('GITHUB_API', `GitHub API error: ${res.status}`, String(res.status));
  }
  const releases = await res.json();
  if (!Array.isArray(releases)) {
    throw createAppError('GITHUB_API', 'GitHub API error: the release list is not a list');
  }
  let asset;
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    asset = release.assets?.find((a) => ASSET_PATTERNS.some((re) => re.test(a.name)));
    if (asset) break;
  }
  if (!asset) {
    throw createAppError('NO_ASSET', `No haos_ova or haos_generic-x86-64 qcow2.xz asset found in the last ${RELEASES_READ} releases`);
  }
  const finalName = asset.name.replace(/\.xz$/, '');
  return { url: asset.browser_download_url, name: asset.name, finalName };
}

/**
 * Decompress srcPath with `xz -dc` into the open file handle. Success needs
 * both outcomes: the output stream finished AND xz exited 0 — a corrupt or
 * truncated input makes xz write partial output then exit non-zero, and that
 * must fail rather than leave a truncated image. If the write side fails
 * (ENOSPC), pipeline destroys xz's stdout and xz dies on the broken pipe, so
 * both always settle; the write error is the root cause and wins.
 */
async function decompressXzToFile(srcPath, handle) {
  const xz = spawn('xz', ['-dc', srcPath], { stdio: ['ignore', 'pipe', 'inherit'] });
  const watchdog = createStallWatchdog({ stallMs: XZ_STALL_MS, onStall: () => xz.kill('SIGKILL') });
  xz.stdout.on('data', watchdog.poke);
  const exited = new Promise((resolve, reject) => {
    xz.on('error', reject);
    xz.on('close', (code, signal) => {
      if (watchdog.fired) reject(new Error(`xz made no progress for ${stallMinutes(XZ_STALL_MS)} and was stopped`));
      else if (code === 0) resolve();
      else reject(new Error(`xz exited with ${code ?? signal}`));
    });
  });
  const [written, exit] = await Promise.allSettled([
    pipeline(xz.stdout, handle.createWriteStream()),
    exited,
  ]);
  watchdog.stop();
  if (watchdog.fired) throw exit.reason;
  if (written.status === 'rejected') throw written.reason;
  if (exit.status === 'rejected') throw exit.reason;
}

/**
 * Download the .xz asset, decompress with xz, write to image dir.
 * onProgress(percent, loaded, total) during download; onDecompressing() once
 * when the download is complete and xz starts (xz reports no percentage, so
 * decompression is a single indeterminate phase). On any failure the hidden
 * compressed temp and the partial output are both removed.
 */
export async function downloadAndDecompressHaos({ onProgress, onDecompressing } = {}) {
  const { url, finalName } = await getLatestHaosAsset();
  const dir = await ensureImageDir();
  const tmpPath = join(dir, `.haos_download_${Date.now()}.qcow2.xz`);
  /* downloadWithProgress removes its own partial file on failure */
  await downloadWithProgress(url, tmpPath, onProgress);

  try {
    const { handle, destPath, filename: outputName } = await openUniqueFile(dir, finalName);
    try {
      if (typeof onDecompressing === 'function') onDecompressing();
      await decompressXzToFile(tmpPath, handle);
    } catch (err) {
      await handle.close().catch(() => {
        /* the write stream already closed the handle */
      });
      await unlink(destPath).catch(() => {
        /* partial output already gone */
      });
      throw err;
    }
    const info = await stat(destPath);
    return {
      name: outputName,
      type: 'disk',
      size: info.size,
      modified: info.mtime.toISOString(),
    };
  } finally {
    await unlink(tmpPath).catch(() => {
      /* compressed temp already removed */
    });
  }
}
