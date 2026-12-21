/*
 * A run's input and output archives (docs/specs/RUNNERS.md, Folders, A run →
 * What a start takes, Output): what the check refuses, what the unpack
 * writes, and that an output read back is what was sent — modes, links,
 * empty folders — with archives made by Wisp's writer, by hand, and by the
 * system's tar.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

import { checkInputArchive, entryRelativePath, extractInputArchive } from './runInput.js';
import { openRunOutput } from './runOutput.js';
import { makeRunDir, makeRunnerDir, runFolderPath, setRunnersRoot, writeRun, writeRunner, readRun } from './runnerStore.js';
import { readTar, tarEnd, tarHeader, tarPadding } from './tarArchive.js';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-run-input-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
const scratch = () => {
  const d = path.join(dir, `s${(count += 1)}`);
  mkdirSync(d);
  return d;
};

const FOLDERS = [{ name: 'spec', containerPath: '/spec', keep: false }, { name: 'output', containerPath: '/output', keep: true }];

/** An archive of entries ({ path, kind, mode?, content?, linkpath?, flag? }), gzipped, written to a file. */
function archive(entries) {
  const blocks = [];
  for (const e of entries) {
    const content = Buffer.from(e.content ?? '');
    const headers = tarHeader({
      path: e.path, kind: e.kind ?? 'file', mode: e.mode ?? 0o644, size: content.length, mtime: e.mtime ?? 1_700_000_000, linkpath: e.linkpath,
    });
    if (e.flag) {
      // A kind the writer does not make: the flag set by hand, the checksum made again.
      const header = headers.at(-1);
      header.write(e.flag, 156, 1, 'latin1');
      header.fill(0x20, 148, 156);
      let sum = 0;
      for (const byte of header) sum += byte;
      header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
    }
    blocks.push(...headers);
    if ((e.kind ?? 'file') === 'file' && content.length) {
      blocks.push(content);
      const pad = tarPadding(content.length);
      if (pad) blocks.push(pad);
    }
  }
  blocks.push(tarEnd());
  const file = path.join(scratch(), 'in.tar.gz');
  writeFileSync(file, gzipSync(Buffer.concat(blocks)));
  return file;
}

async function refusal(file, folders = FOLDERS) {
  try {
    await checkInputArchive(file, folders);
  } catch (err) {
    return err;
  }
  return null;
}

test('an entry\'s path: ./ dropped, absolute and leaving refused', () => {
  assert.equal(entryRelativePath('./spec/run.json'), 'spec/run.json');
  assert.equal(entryRelativePath('spec/'), 'spec');
  assert.equal(entryRelativePath('./'), '');
  assert.equal(entryRelativePath('spec/a/../b'), 'spec/b');
  assert.throws(() => entryRelativePath('/etc/passwd'), { code: 'RUNNER_INPUT_UNSAFE' });
  assert.throws(() => entryRelativePath('../x'), { code: 'RUNNER_INPUT_UNSAFE' });
  assert.throws(() => entryRelativePath('spec/../../x'), { code: 'RUNNER_INPUT_UNSAFE' });
  assert.throws(() => entryRelativePath('spec/../output/x'), { code: 'RUNNER_INPUT_UNSAFE' });
});

test('each refused archive answers its code, naming the entry', async () => {
  const cases = [
    [[{ path: 'README', content: 'x' }], 'RUNNER_INPUT_FOLDER_UNKNOWN', 'README'],
    [[{ path: 'other/', kind: 'directory' }, { path: 'other/x', content: 'x' }], 'RUNNER_INPUT_FOLDER_UNKNOWN', 'other/'],
    [[{ path: 'spec/../x', content: 'x' }], 'RUNNER_INPUT_UNSAFE', 'spec/../x'],
    [[{ path: '../x', content: 'x' }], 'RUNNER_INPUT_UNSAFE', '../x'],
    [[{ path: '/spec/x', content: 'x' }], 'RUNNER_INPUT_UNSAFE', '/spec/x'],
    [[{ path: 'spec/dev', kind: 'file', flag: '3' }], 'RUNNER_INPUT_UNSAFE', 'spec/dev'],
    [[{ path: 'spec/fifo', kind: 'file', flag: '6' }], 'RUNNER_INPUT_UNSAFE', 'spec/fifo'],
    [[{ path: 'spec/hard', kind: 'file', flag: '1' }], 'RUNNER_INPUT_UNSAFE', 'spec/hard'],
    [[{ path: 'spec/l', kind: 'symlink', linkpath: '/etc' }, { path: 'spec/l/passwd', content: 'x' }], 'RUNNER_INPUT_UNSAFE', 'spec/l/passwd'],
    [[{ path: 'spec/l/', kind: 'directory' }, { path: 'spec/l', kind: 'symlink', linkpath: '/etc' }], 'RUNNER_INPUT_UNSAFE', 'spec/l'],
    [[{ path: 'spec/l/x', content: 'x' }, { path: 'spec/l', kind: 'symlink', linkpath: '/etc' }], 'RUNNER_INPUT_UNSAFE', 'spec/l'],
    [[{ path: 'spec/l', kind: 'symlink', linkpath: 'a' }, { path: 'spec/l', content: 'x' }], 'RUNNER_INPUT_UNSAFE', 'spec/l'],
    [[{ path: 'spec/l', kind: 'symlink', linkpath: 'a' }, { path: 'spec/l', kind: 'symlink', linkpath: 'b' }], 'RUNNER_INPUT_UNSAFE', 'spec/l'],
    [[{ path: `spec/${'a/'.repeat(2100)}x`, content: 'x' }], 'RUNNER_INPUT_UNSAFE', 'longer than 4096 bytes'],
    [[{ path: `spec/${'n'.repeat(256)}`, content: 'x' }], 'RUNNER_INPUT_UNSAFE', 'longer than 255 bytes'],
    [[{ path: 'spec/l', kind: 'symlink', linkpath: 'x'.repeat(4097) }], 'RUNNER_INPUT_UNSAFE', 'link target longer than 4096'],
  ];
  for (const [entries, code, named] of cases) {
    const err = await refusal(archive(entries));
    assert.equal(err?.code, code, `${named}: ${err?.message}`);
    assert.ok(err.message.includes(named), err.message);
  }
});

test('a refusal shows a long path cut short', async () => {
  const err = await refusal(archive([{ path: `spec/${'a/'.repeat(2100)}x`, content: 'x' }]));
  assert.ok(err.message.length < 400, err.message.length);
  assert.ok(err.raw.endsWith('…'));
});

test('a file given again, then as a link, is replaced by the link when unpacked', async () => {
  const d = scratch();
  const file = archive([
    { path: 'spec/', kind: 'directory', mode: 0o755 },
    { path: 'spec/a', content: 'first' },
    { path: 'spec/a', content: 'second' },
    { path: 'spec/b', content: 'x' },
    { path: 'spec/b', kind: 'symlink', linkpath: 'a' },
  ]);
  assert.equal(await refusal(file), null);
  const spec = path.join(d, 'out-spec');
  mkdirSync(spec);
  await extractInputArchive(file, () => spec);
  assert.equal(readFileSync(path.join(spec, 'a'), 'utf8'), 'second');
  assert.equal(readlinkSync(path.join(spec, 'b')), 'a');
});

test('an input that is gone when it is read is an error to its caller, never an uncaught one', async () => {
  const err = await refusal(path.join(dir, 'no-such-input.tar.gz'));
  assert.equal(err?.code, 'ENOENT');
});

test('what is not a .tar.gz answers RUNNER_INPUT_INVALID', async () => {
  const d = scratch();
  const plain = path.join(d, 'plain.txt');
  writeFileSync(plain, 'hello');
  const notTar = path.join(d, 'not-tar.gz');
  writeFileSync(notTar, gzipSync(Buffer.from('just text, gzipped')));
  const empty = path.join(d, 'empty');
  writeFileSync(empty, '');
  const cut = path.join(d, 'cut.tar.gz');
  const whole = readFileSync(archive([{ path: 'spec/a', content: 'x'.repeat(2000) }]));
  writeFileSync(cut, whole.subarray(0, whole.length - 30));
  for (const file of [plain, notTar, empty, cut]) {
    assert.equal((await refusal(file))?.code, 'RUNNER_INPUT_INVALID', file);
  }
});

test('a runner with no folders takes an empty archive and refuses any entry', async () => {
  assert.equal(await refusal(archive([]), []), null);
  assert.equal((await refusal(archive([{ path: 'spec/', kind: 'directory' }]), []))?.code, 'RUNNER_INPUT_FOLDER_UNKNOWN');
});

test('a checked archive unpacks into its folders with modes, links, empty folders and times', async () => {
  const file = archive([
    { path: './spec/', kind: 'directory', mode: 0o755 },
    { path: './spec/run.json', content: '{"n":1}', mode: 0o640, mtime: 1_600_000_000 },
    { path: './spec/bin/', kind: 'directory', mode: 0o755 },
    { path: './spec/bin/go', content: '#!/bin/sh\n', mode: 0o4755 },
    { path: './spec/empty/', kind: 'directory', mode: 0o700 },
    { path: './spec/link', kind: 'symlink', linkpath: '/etc/hostname' },
    { path: './output/deep/er/x', content: 'implicit parents' },
    { path: `./spec/${'long-'.repeat(40)}name`, content: 'a long name' },
  ]);
  assert.equal(await refusal(file), null);
  const root = scratch();
  const folderDir = (name) => path.join(root, name);
  for (const f of FOLDERS) mkdirSync(folderDir(f.name));
  await extractInputArchive(file, folderDir);
  assert.equal(readFileSync(path.join(root, 'spec/run.json'), 'utf8'), '{"n":1}');
  assert.equal(lstatSync(path.join(root, 'spec/run.json')).mode & 0o7777, 0o640);
  assert.equal(Math.floor(lstatSync(path.join(root, 'spec/run.json')).mtimeMs / 1000), 1_600_000_000);
  assert.equal(lstatSync(path.join(root, 'spec/bin/go')).mode & 0o7777, 0o755, 'setuid is dropped');
  assert.equal(lstatSync(path.join(root, 'spec/empty')).mode & 0o7777, 0o700);
  assert.deepEqual(readdirSync(path.join(root, 'spec/empty')), []);
  assert.ok(lstatSync(path.join(root, 'spec/link')).isSymbolicLink());
  assert.equal(readlinkSync(path.join(root, 'spec/link')), '/etc/hostname');
  assert.equal(readFileSync(path.join(root, 'output/deep/er/x'), 'utf8'), 'implicit parents');
  assert.equal(readFileSync(path.join(root, `spec/${'long-'.repeat(40)}name`), 'utf8'), 'a long name');
});

test('macOS\'s ._ entries are left out at any depth, never refused, while dot files travel', async () => {
  const file = archive([
    { path: './._spec', content: 'appledouble of the folder' },
    { path: './spec/', kind: 'directory', mode: 0o755 },
    { path: './spec/._run.json', content: 'appledouble of the file' },
    { path: './spec/run.json', content: '{}' },
    { path: './spec/.env', content: 'A=1' },
    { path: './spec/.gitignore', content: 'node_modules' },
    { path: './spec/._cache/', kind: 'directory' },
    { path: './spec/._cache/x', content: 'under a ._ folder' },
    { path: './._other/', kind: 'directory' },
    { path: './._other/y', content: 'in no folder of the runner' },
    { path: './spec/._dev', kind: 'file', flag: '3' },
    { path: './output/._x', content: 'appledouble in a folder' },
  ]);
  assert.equal(await refusal(file), null);
  const root = scratch();
  const folderDir = (name) => path.join(root, name);
  for (const f of FOLDERS) mkdirSync(folderDir(f.name));
  await extractInputArchive(file, folderDir);
  assert.deepEqual(readdirSync(root).sort(), ['output', 'spec']);
  assert.deepEqual(readdirSync(path.join(root, 'spec')).sort(), ['.env', '.gitignore', 'run.json']);
  assert.deepEqual(readdirSync(path.join(root, 'output')), []);
  assert.equal(readFileSync(path.join(root, 'spec/run.json'), 'utf8'), '{}');
  assert.equal(readFileSync(path.join(root, 'spec/.env'), 'utf8'), 'A=1');
  assert.equal(readFileSync(path.join(root, 'spec/.gitignore'), 'utf8'), 'node_modules');
});

test('an archive the system\'s tar makes, long names and all, is read and unpacked', async () => {
  const src = scratch();
  mkdirSync(path.join(src, 'spec', 'nested'), { recursive: true });
  const longName = `${'very-long-segment-'.repeat(8)}file.txt`;
  writeFileSync(path.join(src, 'spec', 'nested', longName), 'long');
  writeFileSync(path.join(src, 'spec', 'run.json'), '{}');
  symlinkSync('run.json', path.join(src, 'spec', 'again'));
  const file = path.join(scratch(), 'sys.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', src, 'spec'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  assert.equal(await refusal(file), null);
  const root = scratch();
  mkdirSync(path.join(root, 'spec'));
  mkdirSync(path.join(root, 'output'));
  await extractInputArchive(file, (name) => path.join(root, name));
  assert.equal(readFileSync(path.join(root, 'spec', 'nested', longName), 'utf8'), 'long');
  assert.equal(readlinkSync(path.join(root, 'spec', 'again')), 'run.json');
});

test('an output is the kept folders, read back as sent, and the system\'s tar lists it; it records the fetch', async () => {
  setRunnersRoot(path.join(dir, 'runners'));
  await makeRunnerDir('r');
  await writeRunner('r', { name: 'r', folders: FOLDERS });
  await makeRunDir('r', 'brave-otter');
  const out = runFolderPath('r', 'brave-otter', 'output');
  mkdirSync(path.join(out, 'empty'), { recursive: true });
  mkdirSync(runFolderPath('r', 'brave-otter', 'spec'), { recursive: true });
  writeFileSync(path.join(runFolderPath('r', 'brave-otter', 'spec'), 'secret'), 'not output');
  writeFileSync(path.join(out, 'tool'), 'run me');
  chmodSync(path.join(out, 'tool'), 0o751);
  utimesSync(path.join(out, 'tool'), 1_650_000_000, 1_650_000_000);
  symlinkSync('/etc/shadow', path.join(out, 'link'));
  const big = Buffer.alloc(700_000, 7);
  writeFileSync(path.join(out, `${'x'.repeat(120)}.bin`), big);
  const record = { name: 'brave-otter', state: 'running', folders: FOLDERS, outputFetchedAt: null };
  await writeRun('r', 'brave-otter', record);
  await assert.rejects(openRunOutput('r', 'brave-otter'), { code: 'RUNNER_RUN_STILL_ON' });
  await writeRun('r', 'brave-otter', { ...record, state: 'ended' });

  const { stream, markFetched } = await openRunOutput('r', 'brave-otter');
  const file = path.join(scratch(), 'out.tar.gz');
  await pipeline(stream, createWriteStream(file));
  await markFetched();
  assert.ok((await readRun('r', 'brave-otter')).outputFetchedAt);

  const listed = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(listed, ['output/', 'output/empty/', 'output/link', 'output/tool', `output/${'x'.repeat(120)}.bin`].sort());

  // Sent back as an input, it unpacks to what was there.
  assert.equal(await refusal(file), null);
  const root = scratch();
  mkdirSync(path.join(root, 'spec'));
  mkdirSync(path.join(root, 'output'));
  await extractInputArchive(file, (name) => path.join(root, name));
  assert.equal(lstatSync(path.join(root, 'output/tool')).mode & 0o7777, 0o751);
  assert.equal(Math.floor(lstatSync(path.join(root, 'output/tool')).mtimeMs / 1000), 1_650_000_000);
  assert.equal(readlinkSync(path.join(root, 'output/link')), '/etc/shadow');
  assert.ok(lstatSync(path.join(root, 'output/empty')).isDirectory());
  assert.deepEqual(readFileSync(path.join(root, `output/${'x'.repeat(120)}.bin`)), big);
  assert.deepEqual(readdirSync(path.join(root, 'spec')), []);
});

test('the reader takes pax sizes and paths, GNU long names, and a global header', async () => {
  const pax = (records) => Buffer.from(records.map(([k, v]) => {
    const body = ` ${k}=${v}\n`;
    let len = Buffer.byteLength(body) + 2;
    if (String(len).length !== 2) len += 1;
    return `${len}${body}`;
  }).join(''));
  const raw = (name, flag, size) => {
    const [h] = tarHeader({ path: name, kind: 'file', mode: 0o644, size, mtime: 1 }).slice(-1);
    h.write(flag, 156, 1, 'latin1');
    h.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of h) sum += byte;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
    return h;
  };
  const withPad = (b) => [b, tarPadding(b.length)].filter(Boolean);
  const g = pax([['comment', 'made by git']]);
  const x = pax([['path', 'spec/from-pax'], ['mtime', '1234.5']]);
  const longName = Buffer.from('spec/from-gnu-long-name\0');
  const blocks = [
    raw('pax_global_header', 'g', g.length), ...withPad(g),
    raw('PaxHeader', 'x', x.length), ...withPad(x),
    raw('short', '0', 2), ...withPad(Buffer.from('hi')),
    raw('././@LongLink', 'L', longName.length), ...withPad(longName),
    raw('trunc', '0', 0),
    tarEnd(),
  ];
  const entries = [];
  for await (const ev of readTar(Readable.from([Buffer.concat(blocks)]))) if (ev.type === 'entry') entries.push(ev.entry);
  assert.deepEqual(entries.map((e) => [e.path, e.mtime]), [['spec/from-pax', 1234.5], ['spec/from-gnu-long-name', 1]]);
});

test('an output with no kept folder is an empty archive', async () => {
  await makeRunDir('r', 'quiet-heron');
  await writeRun('r', 'quiet-heron', { name: 'quiet-heron', state: 'ended', folders: [], outputFetchedAt: null });
  const chunks = [];
  const { stream } = await openRunOutput('r', 'quiet-heron');
  for await (const c of stream) chunks.push(c);
  const entries = [];
  for await (const ev of readTar(Readable.from([gunzipSync(Buffer.concat(chunks))]))) entries.push(ev);
  assert.deepEqual(entries, []);
});

test('an output holds a file and a folder of mode 000 whole, each with the mode the run left, and leaves their modes as they were', async () => {
  await makeRunDir('r', 'shut-door');
  const out = runFolderPath('r', 'shut-door', 'output');
  mkdirSync(path.join(out, 'closed'), { recursive: true });
  writeFileSync(path.join(out, 'closed', 'inside'), 'kept inside');
  writeFileSync(path.join(out, 'unreadable'), 'kept too');
  chmodSync(path.join(out, 'unreadable'), 0o000);
  chmodSync(path.join(out, 'closed'), 0o000);
  await writeRun('r', 'shut-door', { name: 'shut-door', state: 'ended', folders: FOLDERS, outputFetchedAt: null });
  try {
    // Two fetches at once: each sees the modes as the run left them.
    const fetchOutput = async () => {
      const chunks = [];
      const { stream } = await openRunOutput('r', 'shut-door');
      for await (const c of stream) chunks.push(c);
      const entries = new Map();
      let current = null;
      for await (const ev of readTar(Readable.from([gunzipSync(Buffer.concat(chunks))]))) {
        if (ev.type === 'entry') {
          current = { mode: ev.entry.mode & 0o7777, kind: ev.entry.kind, data: '' };
          entries.set(ev.entry.path.replace(/\/$/, ''), current);
        } else if (ev.type === 'data') {
          current.data += ev.chunk.toString();
        }
      }
      return entries;
    };
    const [a, b] = await Promise.all([fetchOutput(), fetchOutput()]);
    for (const entries of [a, b]) {
      assert.equal(entries.get('output/unreadable').mode, 0);
      assert.equal(entries.get('output/unreadable').data, 'kept too');
      assert.equal(entries.get('output/closed').mode, 0);
      assert.equal(entries.get('output/closed').kind, 'directory');
      assert.equal(entries.get('output/closed/inside').data, 'kept inside');
    }
    assert.equal(lstatSync(path.join(out, 'unreadable')).mode & 0o7777, 0);
    assert.equal(lstatSync(path.join(out, 'closed')).mode & 0o7777, 0);
  } finally {
    chmodSync(path.join(out, 'closed'), 0o755);
  }
});

test('removing a run\'s tree opens up its closed folders, and never changes the mode of what a link points to', async () => {
  const outside = path.join(scratch(), 'outside');
  mkdirSync(outside);
  chmodSync(outside, 0o755);
  await makeRunDir('r', 'link-trap');
  const out = runFolderPath('r', 'link-trap', 'output');
  mkdirSync(path.join(out, 'closed', 'deeper'), { recursive: true });
  // The link alone in a folder it cannot be removed from: the removal's first refusal names the link.
  symlinkSync(outside, path.join(out, 'closed', 'deeper', 'to-outside'));
  chmodSync(path.join(out, 'closed', 'deeper'), 0o500);
  chmodSync(path.join(out, 'closed'), 0o000);
  const { removeTree, runDir } = await import('./runnerStore.js');
  await removeTree(runDir('r', 'link-trap'));
  assert.equal(existsSync(runDir('r', 'link-trap')), false);
  assert.equal(lstatSync(outside).mode & 0o7777, 0o755, 'the folder the link names is not touched');
});
