/*
 * The update check's failures, with the SSRF-guarded fetch mocked
 * (node --test --experimental-test-module-mocks): a test cannot reach
 * api.github.com, and the guard refuses a local stub. The mock fails as the
 * real one does past `maxBodyBytes`: DOWNLOAD_FAILED, thrown when the declared
 * length is over it, or from the body as it is read.
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createAppError } from './appErrors.js';

let answer;

mock.module(new URL('./outbound/index.js', import.meta.url).href, {
  exports: { ssrfSafeFetch: async (url, init) => answer(init, url) },
});
mock.module(new URL('./downloads/index.js', import.meta.url).href, {
  exports: {
    writeResponseToFile: async (res, destPath) => {
      const body = Buffer.from(await res.arrayBuffer());
      writeFileSync(destPath, body);
      return body.length;
    },
  },
});
mock.module(new URL('./settings.js', import.meta.url).href, {
  exports: { getSettings: async () => ({ updateChannel: 'stable' }) },
});
mock.module(new URL('./storage/index.js', import.meta.url).href, {
  exports: { createStallWatchdog: () => ({ poke() {}, stop() {}, fired: false }), stallMinutes() {}, killProcessGroup() {} },
});

const {
  checkForUpdate, getCachedStatus, checkStagedVersion, removeStagedTrees, removeReleaseArchives, downloadAndStage,
} = await import('./wispUpdate.js');

const tooLarge = (maxBodyBytes) => createAppError('DOWNLOAD_FAILED', `The answer is larger than ${maxBodyBytes} bytes`);

function overBound(err) {
  return err.code === 'UPDATE_CHECK_UNAVAILABLE'
    && /answered more than its \d+-byte bound/.test(err.message)
    && /larger than \d+ bytes/.test(err.raw);
}

test('an answer whose declared length is over the bound fails the check as too large', async () => {
  answer = ({ maxBodyBytes }) => { throw tooLarge(maxBodyBytes); };
  await assert.rejects(checkForUpdate(), overBound);
  assert.equal(getCachedStatus().lastError, 'GitHub API answer too large');
});

test('an answer that passes the bound as it is read fails the check as too large', async () => {
  answer = ({ maxBodyBytes }) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"tag_name":'));
      controller.error(tooLarge(maxBodyBytes));
    },
  }));
  await assert.rejects(checkForUpdate(), overBound);
  assert.equal(getCachedStatus().lastError, 'GitHub API answer too large');
});

test('an answer that is not JSON is still malformed', async () => {
  answer = () => new Response('<html>');
  await assert.rejects(checkForUpdate(), { code: 'UPDATE_CHECK_UNAVAILABLE', message: 'Malformed GitHub API response' });
  assert.equal(getCachedStatus().lastError, 'Malformed GitHub API response');
});

test("a staged tree is checked by its root package.json's version", () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wisp-staged-'));
  try {
    assert.throws(() => checkStagedVersion(dir, '2.9.0'), { code: 'UPDATE_CHECK_UNAVAILABLE', message: 'Staged tree is missing its package.json' });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'wisp', version: '2.9.0' }));
    checkStagedVersion(dir, '2.9.0');
    assert.throws(() => checkStagedVersion(dir, '2.9.1'), { code: 'UPDATE_CHECK_UNAVAILABLE', message: 'Staged tree version mismatch' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('removing the staged trees takes every version\'s and leaves the rest of the folder', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wisp-updates-'));
  try {
    for (const tree of ['staging-3.0.0', 'staging-3.1.0-beta.1']) {
      mkdirSync(path.join(dir, tree, 'backend'), { recursive: true });
      writeFileSync(path.join(dir, tree, 'package.json'), '{}');
    }
    writeFileSync(path.join(dir, 'target'), `${dir}/staging-3.0.0\n`);
    await removeStagedTrees(dir);
    assert.deepEqual(readdirSync(dir), ['target']);
    await removeStagedTrees(dir);
    assert.deepEqual(readdirSync(dir), ['target']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the tarballs and checksums go, of every version, and the staged trees stay', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wisp-updates-'));
  try {
    mkdirSync(path.join(dir, 'staging-3.0.0'));
    for (const file of ['target', 'wisp-3.0.0.tar.gz', 'wisp-3.1.0-beta.1.tar.gz', 'wisp-3.1.0-beta.1.tar.gz.sha256']) {
      writeFileSync(path.join(dir, file), 'x');
    }
    await removeReleaseArchives(dir);
    assert.deepEqual(readdirSync(dir).sort(), ['staging-3.0.0', 'target']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a download that fails leaves nothing it wrote', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wisp-updates-'));
  const tarball = 'not a tarball';
  const sha256 = createHash('sha256').update(tarball).digest('hex');
  const release = {
    tag_name: 'v999.0.0',
    assets: ['wisp-999.0.0.tar.gz', 'wisp-999.0.0.tar.gz.sha256'].map((name) => ({ name, browser_download_url: `https://releases.test/${name}` })),
  };
  /** The release as GitHub gives it, its checksum file answered by `checksum`. */
  const releaseWith = (checksum) => (_init, url) => {
    if (url.endsWith('/releases/latest')) return Response.json(release);
    return url.endsWith('.sha256') ? checksum() : new Response(tarball);
  };
  try {
    for (const [step, checksum, error] of [
      ['the checksum download', () => new Response('', { status: 503 }), { code: 'DOWNLOAD_FAILED' }],
      ['the verification', () => new Response(`${'0'.repeat(64)}  wisp-999.0.0.tar.gz\n`), { code: 'HASH_FAILED' }],
      ['the unpacking', () => new Response(`${sha256}  wisp-999.0.0.tar.gz\n`), /tar|Unpacking/],
    ]) {
      answer = releaseWith(checksum);
      await checkForUpdate();
      await assert.rejects(downloadAndStage(null, undefined, { root: dir }), error, step);
      assert.deepEqual(readdirSync(dir), [], step);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
