import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  followLogFile, logFileReadStream, readLogFileHistory, readLogFileTail,
} from './logFiles.js';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-log-files-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('a log\'s last lines, and the offset a follow starts from', async () => {
  const file = path.join(dir, 'tail.log');
  writeFileSync(file, 'one\ntwo\nthree\n');
  assert.deepEqual(await readLogFileTail(file, 0, 'the log'), { lines: ['one', 'two', 'three'], totalSize: 14 });
  assert.deepEqual((await readLogFileTail(file, 2, 'the log')).lines, ['two', 'three']);
  const { lines, offset } = await readLogFileHistory(file, 2, 'the log');
  assert.deepEqual(lines, ['two', 'three']);
  assert.equal(offset, 14);
  assert.deepEqual(await readLogFileHistory(path.join(dir, 'none.log'), 5, 'the log'), { lines: [], offset: 0 });
});

test('a log that cannot be opened or read fails the same way for every reader', async () => {
  writeFileSync(path.join(dir, 'a-file'), '');
  const unopenable = path.join(dir, 'a-file', 'under-it.log');
  const unreadable = path.join(dir, 'a-directory.log');
  mkdirSync(unreadable);
  for (const file of [unopenable, unreadable]) {
    const failed = (err) => err.code === 'LOG_READ_FAILED' && err.message === 'Failed to read the log' && Boolean(err.raw);
    await assert.rejects(readLogFileTail(file, 0, 'log'), failed);
    await assert.rejects(logFileReadStream(file, 'log').toArray(), failed);
  }
  await assert.rejects(readLogFileHistory(unopenable, 5, 'log'), { code: 'LOG_READ_FAILED' });
});

test('a log streams whole', async () => {
  const file = path.join(dir, 'whole.log');
  writeFileSync(file, 'one\ntwo');
  assert.equal(Buffer.concat(await logFileReadStream(file, 'log').toArray()).toString(), 'one\ntwo');
});

test('a follow with onEnd sends the lines written after the offset, the last one unended too, then ends', async () => {
  const file = path.join(dir, 'follow.log');
  writeFileSync(file, 'old\n');
  let ended = false;
  const lines = [];
  const done = new Promise((resolve) => {
    followLogFile(file, 4, { onLine: (l) => lines.push(l), hasEnded: async () => ended, onEnd: resolve });
  });
  appendFileSync(file, 'new 1\n');
  await new Promise((r) => setTimeout(r, 50));
  appendFileSync(file, 'new 2\nno newline');
  ended = true;
  await done;
  assert.deepEqual(lines, ['new 1', 'new 2', 'no newline']);
});
