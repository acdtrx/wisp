/*
 * A run's input and output (docs/specs/RUNNERS.md, Folders, A run and Output):
 * what the check of a start's parts refuses, what they unpack to, in their
 * order, and that an output read back is what was sent — modes, links, empty
 * folders — with archives made by Wisp's writer, by hand, and by the system's
 * tar.
 */
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { randomBytes, randomInt } from 'node:crypto';
import {
  chmodSync, createReadStream, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

import { RunInput, partTarget, pathInFolder, unpackInput } from './runInput.js';
import { openRunFile, openRunFolder } from './runOutput.js';
import {
  makeInputStagingDir, makeRunDir, makeRunnerDir, readRun, openForReading, removeInputLeftovers, removeTree, runDir, runFolderPath, runnerDir, setRunnersRoot, writeRun, writeRunner,
} from './runnerStore.js';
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

/** The tar blocks of entries ({ path, kind, mode?, content?, linkpath?, flag? }), without an archive's end. */
function tarOf(entries) {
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
  return Buffer.concat(blocks);
}

/** An archive of those entries, gzipped, written to a file. */
function archive(entries) {
  const file = path.join(scratch(), 'in.tar.gz');
  writeFileSync(file, gzipSync(Buffer.concat([tarOf(entries), tarEnd()])));
  return file;
}

/** A start's parts, each [name, file]: what it sends as that part. */
const parts = (...list) => list.map(([name, file]) => ({ name, file }));

/** The parts received as a start's are, one after the other. */
async function received(list) {
  const input = new RunInput(scratch());
  for (const { name, file } of list) await input.receive(name, createReadStream(file));
  return input;
}

async function refusal(list, folders = FOLDERS) {
  const input = await received(list);
  try {
    input.checkedFor(folders);
  } catch (err) {
    return err;
  }
  return null;
}

/** Check the parts and unpack them into fresh folders; answers a path in them. */
async function unpacked(list, folders = FOLDERS) {
  const root = scratch();
  for (const f of folders) mkdirSync(path.join(root, f.name));
  await (await received(list)).checkedFor(folders).unpack((name) => path.join(root, name));
  return (...rel) => path.join(root, ...rel);
}

const modeOf = (file) => lstatSync(file).mode & 0o7777;

test('an entry\'s path: ./ dropped, absolute and leaving refused', () => {
  assert.equal(pathInFolder('./src/main.c', 'x'), 'src/main.c');
  assert.equal(pathInFolder('src/', 'x'), 'src');
  assert.equal(pathInFolder('./', 'x'), '');
  assert.equal(pathInFolder('a/../b', 'x'), 'b');
  assert.throws(() => pathInFolder('/etc/passwd', 'x'), { code: 'RUNNER_INPUT_UNSAFE' });
  assert.throws(() => pathInFolder('../x', 'x'), { code: 'RUNNER_INPUT_UNSAFE' });
  assert.throws(() => pathInFolder('a/../../x', 'x'), { code: 'RUNNER_INPUT_UNSAFE' });
});

test('a part is named for one of the runner\'s folders, or for a path in one', () => {
  const names = new Set(['spec']);
  assert.deepEqual(partTarget('spec', names), { name: 'spec', folder: 'spec', rel: null });
  assert.deepEqual(partTarget('spec/run.json', names), { name: 'spec/run.json', folder: 'spec', rel: 'run.json' });
  assert.equal(partTarget('spec/./a/b.json', names).rel, 'a/b.json');
  assert.equal(partTarget('spec/a/../b', names).rel, 'b');
  assert.equal(partTarget('spec/._x', names).rel, '._x');
  const refused = [
    ['other', 'RUNNER_INPUT_FOLDER_UNKNOWN'], ['', 'RUNNER_INPUT_FOLDER_UNKNOWN'], ['Spec', 'RUNNER_INPUT_FOLDER_UNKNOWN'],
    ['./spec', 'RUNNER_INPUT_FOLDER_UNKNOWN'], ['other/x', 'RUNNER_INPUT_FOLDER_UNKNOWN'], ['../spec/x', 'RUNNER_INPUT_FOLDER_UNKNOWN'],
    ['/spec/x', 'RUNNER_INPUT_UNSAFE'], ['spec/../x', 'RUNNER_INPUT_UNSAFE'], ['spec/a/../../x', 'RUNNER_INPUT_UNSAFE'],
    [`spec/${'n'.repeat(256)}`, 'RUNNER_INPUT_UNSAFE'],
    ['spec/', 'VALIDATION_FAILED'], ['spec/.', 'VALIDATION_FAILED'], ['spec/a/', 'VALIDATION_FAILED'],
    ['spec//etc/passwd', 'VALIDATION_FAILED'], ['spec/a//b.json', 'VALIDATION_FAILED'], ['spec/a\0b', 'VALIDATION_FAILED'],
  ];
  for (const [name, code] of refused) {
    assert.throws(() => partTarget(name, names), (err) => err.code === code && err.message.includes(`"${name.slice(0, 100)}`), name);
  }
});

/** A staged file with this content. */
function plain(content) {
  const file = path.join(scratch(), 'staged');
  writeFileSync(file, content, { mode: 0o600 });
  return file;
}

test('a file goes to its path with the mode 0644, the folders on the way made', async () => {
  const at = await unpacked(parts(['spec/run.json', plain('{"n":1}')], ['spec/a/b.json', plain('b')], ['output/._x', plain('kept')], ['spec/empty', plain('')]));
  assert.equal(readFileSync(at('spec/run.json'), 'utf8'), '{"n":1}');
  assert.equal(modeOf(at('spec/run.json')), 0o644);
  assert.equal(readFileSync(at('spec/a/b.json'), 'utf8'), 'b');
  assert.equal(modeOf(at('spec/a')), 0o755);
  assert.equal(readFileSync(at('output/._x'), 'utf8'), 'kept', 'only an archive leaves ._ names out');
  assert.equal(readFileSync(at('spec/empty'), 'utf8'), '');
});

test('of a file and its folder\'s archive, the one sent last is what is there', async () => {
  const seed = archive([{ path: 'run.json', content: 'archive', mode: 0o400 }]);
  let at = await unpacked(parts(['spec', seed], ['spec/run.json', plain('file')]));
  assert.equal(readFileSync(at('spec/run.json'), 'utf8'), 'file');
  assert.equal(modeOf(at('spec/run.json')), 0o644);
  at = await unpacked(parts(['spec/run.json', plain('file')], ['spec', seed]));
  assert.equal(readFileSync(at('spec/run.json'), 'utf8'), 'archive');
});

test('a file through a link the input makes is refused; one at the link\'s path replaces it, never followed', async () => {
  const outside = path.join(scratch(), 'outside');
  writeFileSync(outside, 'untouched');
  const seed = archive([{ path: 'l', kind: 'symlink', linkpath: outside }, { path: 'd', kind: 'symlink', linkpath: '/etc' }]);
  const err = await refusal(parts(['spec', seed], ['spec/d/x', plain('x')]));
  assert.equal(err?.code, 'RUNNER_INPUT_UNSAFE');
  assert.match(err.message, /The part "spec\/d\/x" is under "spec\/d"/);
  const at = await unpacked(parts(['spec', seed], ['spec/l', plain('a file now')], ['spec/d', plain('x')], ['spec/other', plain('y')]));
  assert.ok(lstatSync(at('spec/l')).isFile());
  assert.equal(readFileSync(at('spec/l'), 'utf8'), 'a file now');
  assert.equal(readFileSync(outside, 'utf8'), 'untouched');
});

test('each refused archive answers its code, naming the part and the entry', async () => {
  const cases = [
    [[{ path: '../x', content: 'x' }], '../x'],
    [[{ path: 'a/../../x', content: 'x' }], 'a/../../x'],
    [[{ path: '/x', content: 'x' }], '/x'],
    [[{ path: 'dev', kind: 'file', flag: '3' }], 'dev'],
    [[{ path: 'fifo', kind: 'file', flag: '6' }], 'fifo'],
    [[{ path: 'hard', kind: 'file', flag: '1' }], 'hard'],
    [[{ path: 'l', kind: 'symlink', linkpath: '/etc' }, { path: 'l/passwd', content: 'x' }], 'l/passwd'],
    [[{ path: 'l', kind: 'symlink', linkpath: '/etc' }, { path: 'l/', kind: 'directory' }], 'l/'],
    [[{ path: 'l/', kind: 'directory' }, { path: 'l', kind: 'symlink', linkpath: '/etc' }], 'l'],
    [[{ path: 'l/x', content: 'x' }, { path: 'l', kind: 'symlink', linkpath: '/etc' }], 'l'],
    [[{ path: `${'a/'.repeat(2100)}x`, content: 'x' }], 'longer than 3840 bytes'],
    [[{ path: 'n'.repeat(256), content: 'x' }], 'longer than 255 bytes'],
    [[{ path: 'l', kind: 'symlink', linkpath: 'x'.repeat(3841) }], 'link target longer than 3840'],
  ];
  for (const [entries, named] of cases) {
    const err = await refusal(parts(['output', archive([{ path: 'fine' }])], ['spec', archive(entries)]));
    assert.equal(err?.code, 'RUNNER_INPUT_UNSAFE', `${named}: ${err?.message}`);
    assert.ok(err.message.includes(named) && err.message.includes('The part "spec"'), err.message);
  }
});

test('a refusal shows a long path cut short', async () => {
  const err = await refusal(parts(['spec', archive([{ path: `${'a/'.repeat(2100)}x`, content: 'x' }])]));
  assert.ok(err.message.length < 400, err.message.length);
  assert.ok(err.message.includes('…"'));
});

test('a part named for no folder of the runner is refused, before what any part holds', async () => {
  const err = await refusal(parts(['spec', plain('not an archive')], ['other', archive([])]));
  assert.equal(err?.code, 'RUNNER_INPUT_FOLDER_UNKNOWN');
  assert.match(err.message, /"other"/);
  assert.equal((await refusal(parts(['spec', archive([])]), []))?.code, 'RUNNER_INPUT_FOLDER_UNKNOWN', 'a runner with no folders');
});

test('an entry through a link an earlier part made is refused, in the same folder only', async () => {
  const link = archive([{ path: 'l', kind: 'symlink', linkpath: '/etc' }]);
  const under = archive([{ path: 'l/x', content: 'x' }]);
  assert.equal((await refusal(parts(['spec', link], ['spec', under])))?.code, 'RUNNER_INPUT_UNSAFE');
  assert.equal(await refusal(parts(['spec', link], ['output', under])), null);
});

test('a file or a link given again at a path replaces the one before, a link removed and never followed', async () => {
  const outside = path.join(scratch(), 'outside');
  writeFileSync(outside, 'untouched');
  const first = archive([
    { path: 'a', content: 'first' },
    { path: 'a', content: 'second' },
    { path: 'b', content: 'x' },
    { path: 'b', kind: 'symlink', linkpath: 'a' },
    { path: 'c', kind: 'symlink', linkpath: outside },
    { path: 'c', content: 'a file now' },
    { path: 'd', kind: 'symlink', linkpath: outside },
    { path: 'e', kind: 'symlink', linkpath: 'a' },
    { path: 'read-only', content: 'old', mode: 0o444 },
  ]);
  const second = archive([
    { path: 'd', content: 'from the second part' },
    { path: 'e', kind: 'symlink', linkpath: 'b' },
    { path: 'read-only', content: 'new' },
  ]);
  const at = await unpacked(parts(['spec', first], ['spec', second]));
  assert.equal(readFileSync(at('spec/a'), 'utf8'), 'second');
  assert.equal(readlinkSync(at('spec/b')), 'a');
  assert.ok(lstatSync(at('spec/c')).isFile());
  assert.equal(readFileSync(at('spec/c'), 'utf8'), 'a file now');
  assert.ok(lstatSync(at('spec/d')).isFile());
  assert.equal(readFileSync(at('spec/d'), 'utf8'), 'from the second part');
  assert.equal(readlinkSync(at('spec/e')), 'b');
  assert.equal(readFileSync(at('spec/read-only'), 'utf8'), 'new');
  assert.equal(readFileSync(outside, 'utf8'), 'untouched');
});

test('a read-only folder of one part takes what a later part puts in it, and ends read-only', async () => {
  const at = await unpacked(parts(
    ['spec', archive([{ path: 'ro/', kind: 'directory', mode: 0o555 }, { path: 'ro/a', content: 'a' }])],
    ['spec', archive([{ path: 'ro/b', content: 'b' }])],
  ));
  assert.equal(modeOf(at('spec/ro')), 0o555);
  assert.deepEqual(readdirSync(at('spec/ro')).sort(), ['a', 'b']);
  chmodSync(at('spec/ro'), 0o755);
});

test('a folder and a file or a link at one path refuse the start, whichever comes first, in one archive and across parts', async () => {
  const folder = { path: 'a/', kind: 'directory' };
  const under = { path: 'a/x', content: 'x' };
  const file = { path: 'a', content: 'x' };
  const link = { path: 'a', kind: 'symlink', linkpath: 'b' };
  const cases = [
    [folder, file, /its entry "a" is a file at the path of a folder/], [under, file, /is a file at the path of a folder/],
    [folder, link, /is a symbolic link at the path of a folder/], [file, folder, /its entry "a\/" is a folder at the path of a file/],
    [link, folder, /is a folder at the path of a symbolic link/], [file, under, /its entry "a\/x" is under "spec\/a", a file/],
    [link, under, /is under "spec\/a", a symbolic link/],
  ];
  for (const [first, second, says] of cases) {
    for (const list of [parts(['spec', archive([first, second])]), parts(['spec', archive([first])], ['spec', archive([second])])]) {
      const err = await refusal(list);
      assert.equal(err?.code, 'RUNNER_INPUT_UNSAFE', `${says}`);
      assert.match(err.message, says);
      assert.match(err.message, /The part "spec"/);
    }
  }
  const sent = plain('x');
  const byPath = [
    [['spec', archive([under])], ['spec/a', sent], 'The part "spec/a" is a file at the path of a folder'],
    [['spec/a', sent], ['spec', archive([folder])], 'The part "spec": its entry "a/" is a folder at the path of a file'],
    [['spec/a', sent], ['spec/a/x', sent], 'The part "spec/a/x" is under "spec/a", a file'],
  ];
  for (const [first, second, says] of byPath) {
    const err = await refusal(parts(first, second));
    assert.equal(err?.code, 'RUNNER_INPUT_UNSAFE', says);
    assert.ok(err.message.includes(says), err.message);
  }
  assert.equal(await refusal(parts(['spec/a', sent], ['output/a/x', sent])), null, 'another folder is another path');
});

/** Whether this process holds `file` open. */
function isOpen(file) {
  const { dev, ino } = lstatSync(file);
  for (let fd = 0; fd < 1024; fd++) {
    try {
      const st = fstatSync(fd);
      if (st.ino === ino && st.dev === dev) return true;
    } catch { /* no such descriptor */ }
  }
  return false;
}

/** Wait for what a destroyed stream or an abort does a moment later. */
async function eventually(holds, message) {
  for (let i = 0; i < 100 && !(await holds()); i++) await sleep(20);
  assert.ok(await holds(), message);
}

test('an archive whose unpack fails is not left open', async () => {
  // Random, so that it stays large gzipped: most of it is unread when the reader stops.
  const failing = archive([{ path: 'a/x', content: 'x' }, { path: 'big', content: randomBytes(4_000_000) }]);
  const root = scratch();
  writeFileSync(path.join(root, 'a'), 'in the way');
  await assert.rejects(unpackInput([{ name: 'spec', folder: 'spec', rel: null, file: failing }], () => root), /The part "spec" could not be unpacked/);
  await eventually(() => !isOpen(failing), 'the archive whose unpack failed is still open');
});

test('a part refused part way is still read to its end, and so are the parts after it', { timeout: 30_000 }, async () => {
  const random = { path: 'big', content: randomBytes(4_000_000) };
  // Zeros inflate to far more than they arrive as: the check stops with the reader waiting on it.
  const zeros = { path: 'zeros', content: Buffer.alloc(64_000_000) };
  const gzipThenMore = plain(Buffer.concat([readFileSync(archive([{ path: 'a', content: 'x' }])), Buffer.alloc(4_000_000)]));
  const notGzip = plain(randomBytes(4_000_000));
  for (const [file, code] of [
    [archive([{ path: '../x' }, random]), 'RUNNER_INPUT_UNSAFE'], [archive([{ path: '../x' }, zeros]), 'RUNNER_INPUT_UNSAFE'],
    [notGzip, 'RUNNER_INPUT_INVALID'], [gzipThenMore, null],
  ]) {
    const sent = [file, plain(randomBytes(1_000_000))].map((f) => createReadStream(f));
    const input = new RunInput(scratch());
    await input.receive('spec', sent[0]);
    await input.receive('spec/after', sent[1]);
    for (const source of sent) assert.equal(source.bytesRead, lstatSync(source.path).size);
    if (code) assert.throws(() => input.checkedFor(FOLDERS), { code });
    else assert.deepEqual(input.checkedFor(FOLDERS).parts, [{ name: 'spec', sizeBytes: lstatSync(file).size }, { name: 'spec/after', sizeBytes: 1_000_000 }]);
  }
});

test('a part whose upload breaks off is an error to its caller, never an uncaught one', { timeout: 30_000 }, async () => {
  const whole = readFileSync(archive([{ path: 'big', content: randomBytes(1_000_000) }]));
  const source = Readable.from((async function* breaksOff() {
    yield whole.subarray(0, 300_000);
    throw new Error('the client went away');
  })(), { objectMode: false });
  await assert.rejects(new RunInput(scratch()).receive('spec', source), /the client went away/);
});

test('a slow check slows the upload down: what is sent ahead of it stays small', { timeout: 60_000 }, async () => {
  // 200 MB of zeros arrive as some 200 kB: the disk takes them at once, the check has to inflate them.
  const file = archive([{ path: 'zeros', content: Buffer.alloc(200_000_000) }]);
  const bytes = readFileSync(file);
  let given = 0;
  const source = new Readable({
    highWaterMark: 1024,
    read() {
      const chunk = bytes.subarray(given, given + 1024);
      given += chunk.length;
      this.push(chunk.length ? chunk : null);
    },
  });
  const input = new RunInput(scratch());
  const done = input.receive('spec', source);
  await eventually(() => given > 0);
  assert.ok(given < bytes.length / 2, `${given} of ${bytes.length} bytes taken before the check had read them`);
  await done;
  assert.deepEqual(input.checkedFor(FOLDERS).parts, [{ name: 'spec', sizeBytes: bytes.length }]);
});

test('what is not a .tar.gz answers RUNNER_INPUT_INVALID, naming the part', async () => {
  const d = scratch();
  const plain = path.join(d, 'plain.txt');
  writeFileSync(plain, 'hello');
  const notTar = path.join(d, 'not-tar.gz');
  writeFileSync(notTar, gzipSync(Buffer.from('just text, gzipped')));
  const empty = path.join(d, 'empty');
  writeFileSync(empty, '');
  const cut = path.join(d, 'cut.tar.gz');
  const whole = readFileSync(archive([{ path: 'a', content: 'x'.repeat(2000) }]));
  writeFileSync(cut, whole.subarray(0, whole.length - 30));
  for (const file of [plain, notTar, empty, cut]) {
    const err = await refusal(parts(['output', archive([])], ['spec', file]));
    assert.equal(err?.code, 'RUNNER_INPUT_INVALID', file);
    assert.match(err.message, /The part "spec"/);
  }
});

const zeros = (n) => Buffer.alloc(n);

/**
 * What a start makes of an archive that arrives as `chunks`, and its run after
 * it: the refusal's code, or what was unpacked, each path with its content.
 */
async function outcomeOf(chunks) {
  const root = scratch();
  const input = new RunInput(scratch());
  await input.receive('spec', Readable.from(chunks, { objectMode: false }));
  let checked;
  try {
    checked = input.checkedFor(FOLDERS);
  } catch (err) {
    return err.code;
  }
  await checked.unpack(() => root);
  return readdirSync(root).sort().map((name) => `${name}=${readFileSync(path.join(root, name), 'utf8').length}`).join(' ');
}

/** `bytes` cut after each of `ends`. */
function cutAt(bytes, ends) {
  const at = [0, ...ends.filter((n) => n > 0 && n < bytes.length), bytes.length];
  return at.slice(1).map((end, i) => bytes.subarray(at[i], end));
}

/** As chunks that each come once what was sent before is long read. */
async function* slowly(chunks) {
  for (const chunk of chunks) {
    yield chunk;
    await sleep(15);
  }
}

test('only zero bytes may follow an archive\'s end, however its bytes are split and however fast they come', { timeout: 60_000 }, async () => {
  const a = tarOf([{ path: 'a', content: 'x' }]);
  const b = tarOf([{ path: 'b', content: 'yy' }]);
  const whole = gzipSync(Buffer.concat([a, tarEnd()]));
  // Inflates to far more than its reader takes at once, and ends a zero byte short of a chunk of a file read.
  const slowTar = tarOf([{ path: 'a', content: zeros(3_000_000) }]);
  const withComment = (gz, n) => Buffer.concat([gz.subarray(0, 3), Buffer.from([0x10]), gz.subarray(4, 10), Buffer.alloc(n - gz.length - 1, 'c'), zeros(1), gz.subarray(10)]);
  const slow = withComment(gzipSync(slowTar), 64 * 1024 - 1);
  const second = gzipSync(Buffer.concat([b, tarEnd()]));
  const shapes = [
    ['nothing', [whole], 'a=1'],
    ['one zero', [whole, zeros(1)], 'a=1'],
    ['the padding of a tar that writes to a pipe', [whole, zeros(10240 - whole.length)], 'a=1'],
    ['zeros over more than one chunk', [whole, zeros(200_000)], 'a=1'],
    ['zero blocks, in the gzip', [gzipSync(Buffer.concat([a, tarEnd(), zeros(20 * 512)]))], 'a=1'],
    ['a second member with the rest of the tar', [gzipSync(a), second], 'a=1 b=2'],
    ['the same, its first member slow to read', [gzipSync(slowTar), second, zeros(3)], 'a=3000000 b=2'],
    ['a member of zero blocks, and an empty one', [gzipSync(a), gzipSync(tarEnd()), gzipSync(''), zeros(7)], 'a=1'],
    ['a zero, then text', [whole, zeros(1), Buffer.from('tail')], 'RUNNER_INPUT_INVALID'],
    ['a zero, then a member', [gzipSync(a), zeros(1), second], 'RUNNER_INPUT_INVALID'],
    ['a zero, then a member that starts a chunk of the staged file', [slow, zeros(1), second], 'RUNNER_INPUT_INVALID'],
    ['a zero, then an empty member', [whole, zeros(1), gzipSync('')], 'RUNNER_INPUT_INVALID'],
    ['zeros, then one byte', [whole, zeros(100_000), Buffer.from('x')], 'RUNNER_INPUT_INVALID'],
    ['text', [whole, Buffer.from('tail')], 'RUNNER_INPUT_INVALID'],
    ['half a member', [whole, second.subarray(0, 30)], 'RUNNER_INPUT_INVALID'],
    ['another archive', [whole, second], 'RUNNER_INPUT_INVALID'],
    ['an entry after the tar\'s end, in the gzip', [gzipSync(Buffer.concat([a, tarEnd(), b, tarEnd()]))], 'RUNNER_INPUT_INVALID'],
  ];
  for (const [what, pieces, expected] of shapes) {
    const bytes = Buffer.concat(pieces);
    const ends = pieces.map((_, i) => Buffer.concat(pieces.slice(0, i + 1)).length);
    const splits = {
      whole: [], 'at each piece': ends, 'a byte before': ends.map((n) => n - 1), 'a byte after': ends.map((n) => n + 1),
      'a byte around': [...new Set(ends.flatMap((n) => [n - 1, n, n + 1]))],
      'as a file is read': Array.from({ length: Math.floor(bytes.length / 65536) }, (_, i) => (i + 1) * 65536),
    };
    for (const [how, at] of Object.entries(splits)) {
      const chunks = cutAt(bytes, at);
      assert.equal(await outcomeOf(chunks), expected, `${what}, split ${how}`);
      assert.equal(await outcomeOf(slowly(chunks)), expected, `${what}, split ${how}, slowly`);
    }
  }
});

test('the check and the unpack agree on archives put together at random, each split at random', { timeout: 60_000 }, async () => {
  const pick = (list) => list[randomInt(list.length)];
  const names = ['a', 'b', 'c'];
  const pieces = [
    () => gzipSync(tarOf([{ path: pick(names), content: zeros(pick([0, 1, 511, 512, 300_000])) }])),
    () => gzipSync(tarOf([{ path: pick(names), content: randomBytes(pick([600, 70_000])) }])),
    () => gzipSync(tarEnd()), () => gzipSync(''), () => gzipSync(zeros(512)),
    () => zeros(pick([1, 2, 600, 65_536])), () => randomBytes(pick([1, 40])),
  ];
  const seen = { accepted: 0, refused: 0 };
  for (let round = 0; round < 150; round++) {
    const bytes = Buffer.concat(Array.from({ length: 1 + randomInt(4) }, () => pick(pieces)()));
    const outcomes = new Set();
    for (let split = 0; split < 4; split++) {
      const ends = Array.from({ length: randomInt(6) }, () => randomInt(bytes.length)).sort((x, y) => x - y);
      outcomes.add(await outcomeOf(cutAt(bytes, ends))); // an unpack that fails throws
    }
    assert.equal(outcomes.size, 1, `${[...outcomes]} for ${bytes.length < 2000 ? bytes.toString('base64') : `${bytes.length} bytes`}`);
    seen[outcomes.has('RUNNER_INPUT_INVALID') ? 'refused' : 'accepted'] += 1;
  }
  assert.ok(seen.accepted > 10 && seen.refused > 10, JSON.stringify(seen));
});

/** A pax header block pair giving the next entry these records. */
function paxHeader(records) {
  const body = Buffer.from(Object.entries(records).map(([k, v]) => {
    const rest = ` ${k}=${v}\n`;
    let len = rest.length + 1;
    while (`${len}${rest}`.length !== len) len += 1;
    return `${len}${rest}`;
  }).join(''));
  return tarOf([{ path: 'PaxHeader', content: body, flag: 'x' }]);
}

test('an entry that no system could make is refused, never left for the unpack to fail on', async () => {
  const sent = (...blocks) => outcomeOf([gzipSync(Buffer.concat([...blocks, tarEnd()]))]);
  const entry = tarOf([{ path: 'a', content: 'x' }]);
  const link = tarOf([{ path: 'l', kind: 'symlink', linkpath: 'a' }]);
  assert.equal(await sent(paxHeader({ path: 'a\0b' }), entry), 'RUNNER_INPUT_INVALID');
  assert.equal(await sent(paxHeader({ linkpath: 'a\0b' }), link), 'RUNNER_INPUT_INVALID');
  assert.equal(await sent(tarOf([{ path: 'l', kind: 'symlink', linkpath: '' }])), 'RUNNER_INPUT_INVALID');
  for (const mtime of ['1e300', '-1e300', 'never']) assert.equal(await sent(paxHeader({ mtime }), entry), 'a=1', mtime);
});

test('an archive the system\'s tar writes to a pipe, its end padded with zeros after the gzip, is taken', async () => {
  const src = scratch();
  writeFileSync(path.join(src, 'run.json'), '{}');
  const piped = execFileSync('tar', ['-czf', '-', '-C', src, 'run.json'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  assert.equal(await outcomeOf([piped]), 'run.json=2');
});

test('parts unpack into their folders with modes, links, empty folders and times', async () => {
  const at = await unpacked(parts(['spec', archive([
    { path: './', kind: 'directory', mode: 0o700 },
    { path: './run.json', content: '{"n":1}', mode: 0o640, mtime: 1_600_000_000 },
    { path: './bin/', kind: 'directory', mode: 0o755 },
    { path: './bin/go', content: '#!/bin/sh\n', mode: 0o4755 },
    { path: './empty/', kind: 'directory', mode: 0o700 },
    { path: './link', kind: 'symlink', linkpath: '/etc/hostname' },
    { path: `./${'long-'.repeat(40)}name`, content: 'a long name' },
  ])], ['output', archive([{ path: 'deep/er/x', content: 'implicit parents' }])]));
  assert.equal(readFileSync(at('spec/run.json'), 'utf8'), '{"n":1}');
  assert.equal(modeOf(at('spec/run.json')), 0o640);
  assert.equal(Math.floor(lstatSync(at('spec/run.json')).mtimeMs / 1000), 1_600_000_000);
  assert.equal(modeOf(at('spec/bin/go')), 0o755, 'setuid is dropped');
  assert.equal(modeOf(at('spec/empty')), 0o700);
  assert.deepEqual(readdirSync(at('spec/empty')), []);
  assert.equal(readlinkSync(at('spec/link')), '/etc/hostname');
  assert.equal(readFileSync(at('output/deep/er/x'), 'utf8'), 'implicit parents');
  assert.equal(readFileSync(at(`spec/${'long-'.repeat(40)}name`), 'utf8'), 'a long name');
});

test('one archive fills whichever folder its part names', async () => {
  const file = archive([{ path: 'src/main.c', content: 'int main;' }]);
  for (const name of ['a', 'b']) {
    const at = await unpacked(parts([name, file]), [{ name }]);
    assert.equal(readFileSync(at(name, 'src/main.c'), 'utf8'), 'int main;');
  }
});

test('macOS\'s ._ entries are left out at any depth, never refused, while dot files travel', async () => {
  const at = await unpacked(parts(['spec', archive([
    { path: './._.', content: 'appledouble of the folder' },
    { path: './._run.json', content: 'appledouble of the file' },
    { path: './run.json', content: '{}' },
    { path: './.env', content: 'A=1' },
    { path: './sub/._x', content: 'deeper' },
    { path: './sub/x', content: 'x' },
    { path: './._cache/', kind: 'directory' },
    { path: './._cache/x', content: 'under a ._ folder' },
    { path: './._dev', kind: 'file', flag: '3' },
  ])]));
  assert.deepEqual(readdirSync(at('spec')).sort(), ['.env', 'run.json', 'sub']);
  assert.deepEqual(readdirSync(at('spec/sub')), ['x']);
  assert.equal(readFileSync(at('spec/run.json'), 'utf8'), '{}');
  assert.equal(readFileSync(at('spec/.env'), 'utf8'), 'A=1');
});

test('an archive the system\'s tar makes, long names and all, is read and unpacked', async () => {
  const src = scratch();
  mkdirSync(path.join(src, 'nested'));
  const longName = `${'very-long-segment-'.repeat(8)}file.txt`;
  writeFileSync(path.join(src, 'nested', longName), 'long');
  writeFileSync(path.join(src, 'run.json'), '{}');
  symlinkSync('run.json', path.join(src, 'again'));
  const file = path.join(scratch(), 'sys.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', src, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const at = await unpacked(parts(['spec', file]));
  assert.equal(readFileSync(at('spec/nested', longName), 'utf8'), 'long');
  assert.equal(readlinkSync(at('spec/again')), 'run.json');
});

const KEPT = { name: 'output', containerPath: '/output', keep: true };

test('a kept folder is fetched as its content, a fetch of it recorded for it alone', async () => {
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
  const record = { name: 'brave-otter', state: 'running', folders: [{ ...KEPT, fetchedAt: null }, { name: 'spec', keep: false, fetchedAt: null }, { name: 'record', keep: true, fetchedAt: null }] };
  await writeRun('r', 'brave-otter', record);
  await assert.rejects(openRunFolder('r', 'brave-otter', 'output'), { code: 'RUNNER_RUN_STILL_ON' });
  await writeRun('r', 'brave-otter', { ...record, state: 'ended' });

  for (const folder of ['spec', 'other', '..', '']) {
    await assert.rejects(openRunFolder('r', 'brave-otter', folder), { code: 'RUNNER_OUTPUT_NOT_FOUND' }, folder);
  }
  const { stream, markFetched } = await openRunFolder('r', 'brave-otter', 'output');
  const file = path.join(scratch(), 'out.tar.gz');
  await pipeline(stream, createWriteStream(file));
  await markFetched();
  const [output, spec, other] = (await readRun('r', 'brave-otter')).folders;
  assert.ok(output.fetchedAt);
  assert.deepEqual([spec.fetchedAt, other.fetchedAt], [null, null]);

  const listed = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(listed, ['empty/', 'link', 'tool', `${'x'.repeat(120)}.bin`].sort());

  const at = await unpacked(parts(['spec', file]));
  assert.equal(modeOf(at('spec/tool')), 0o751);
  assert.equal(Math.floor(lstatSync(at('spec/tool')).mtimeMs / 1000), 1_650_000_000);
  assert.equal(readlinkSync(at('spec/link')), '/etc/shadow');
  assert.deepEqual(readdirSync(at('spec/empty')), []);
  assert.deepEqual(readFileSync(at('spec', `${'x'.repeat(120)}.bin`)), big);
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

test('a kept folder that was never made, and an empty one, are each an empty archive a start takes', async () => {
  await makeRunDir('r', 'quiet-heron');
  await writeRun('r', 'quiet-heron', { name: 'quiet-heron', state: 'ended', folders: [KEPT] });
  for (const made of [false, true]) {
    if (made) mkdirSync(runFolderPath('r', 'quiet-heron', 'output'), { recursive: true });
    const file = path.join(scratch(), 'empty.tar.gz');
    await pipeline((await openRunFolder('r', 'quiet-heron', 'output')).stream, createWriteStream(file));
    const at = await unpacked(parts(['spec', file]));
    assert.deepEqual(readdirSync(at('spec')), []);
  }
});

test('what the owner could not read is opened, once, and nothing else changes: modes, links, what a link names', async () => {
  const top = path.join(scratch(), 'left');
  const outside = path.join(scratch(), 'outside');
  writeFileSync(outside, 'x');
  chmodSync(outside, 0o000);
  mkdirSync(path.join(top, 'closed', 'deeper'), { recursive: true });
  const modes = {
    'closed/deeper/shut': [0o000, 0o400], 'closed/deeper': [0o000, 0o500], closed: [0o200, 0o700],
    tool: [0o4751, 0o4751], 'group-only': [0o040, 0o440], write: [0o200, 0o600], 'read-only': [0o444, 0o444],
  };
  for (const name of ['closed/deeper/shut', 'tool', 'group-only', 'write', 'read-only']) writeFileSync(path.join(top, name), name);
  symlinkSync(outside, path.join(top, 'link'));
  execFileSync('mkfifo', [path.join(top, 'fifo')]);
  chmodSync(path.join(top, 'fifo'), 0o000);
  for (const [name, [left]] of Object.entries(modes)) chmodSync(path.join(top, name), left);
  chmodSync(top, 0o000);
  const none = (at, err) => assert.fail(`passed over ${at}: ${err.message}`);
  await openForReading(top, none);
  assert.equal(modeOf(top), 0o500);
  for (const [name, [, opened]] of Object.entries(modes).reverse()) assert.equal(modeOf(path.join(top, name)), opened, name);
  assert.equal(modeOf(path.join(top, 'fifo')), 0);
  assert.equal(modeOf(outside), 0, 'what the link names is not touched');
  await openForReading(path.join(top, 'nothing-here'), none);
  await removeTree(top);
});

test('an entry that cannot be opened is passed over, and the rest of the folder is opened', async () => {
  const top = path.join(scratch(), 'left');
  mkdirSync(top);
  // A chain of folders whose whole path is longer than the system takes, made one step at a time
  // (`cd -P`: dash refuses a plain cd once the path it keeps for it is too long).
  const step = 'd'.repeat(200);
  execFileSync('sh', ['-c', `for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22; do mkdir ${step} && cd -P ${step} || exit 1; done`], { cwd: top });
  writeFileSync(path.join(top, 'z-after'), 'x');
  chmodSync(path.join(top, 'z-after'), 0o000);
  const passed = [];
  await openForReading(top, (at, err) => passed.push([at.length, err.code]));
  assert.equal(passed.length, 1, 'the one folder too deep to name');
  assert.equal(passed[0][1], 'ENAMETOOLONG');
  assert.equal(modeOf(path.join(top, 'z-after')), 0o400, 'what comes after it is opened');
  execFileSync('rm', ['-rf', top]);
});

/** An ended run whose kept folder holds `small` and a large `big`; answers the folder. */
async function largeOutput(run) {
  await makeRunDir('r', run);
  const out = runFolderPath('r', run, 'output');
  mkdirSync(out, { recursive: true });
  mkdirSync(runFolderPath('r', run, 'record'));
  writeFileSync(path.join(out, 'big'), randomBytes(8_000_000));
  writeFileSync(path.join(out, 'small'), 'small');
  await writeRun('r', run, { name: run, state: 'ended', folders: [KEPT, { ...KEPT, name: 'record' }] });
  return out;
}

/** Fetch the run's folder until a part of `big` came, and read no further. */
async function startFetch(run) {
  const { stream } = await openRunFolder('r', run, 'output');
  let got = 0;
  await new Promise((resolve) => {
    stream.on('data', (chunk) => {
      got += chunk.length;
      if (got > 1_000_000) {
        stream.pause();
        resolve();
      }
    });
  });
  return stream;
}

/** The answer of a fetch, which fails when it takes over 2 s. */
async function answered(fetch) {
  const late = new AbortController();
  const waited = sleep(2000, null, { signal: late.signal }).catch(() => { /* answered in time */ });
  const answer = await Promise.race([fetch, waited]);
  late.abort();
  assert.ok(answer, 'the fetch did not answer');
  return answer;
}

/** Every entry's name in a folder's archive, fetched whole. */
async function fetchedNames(run, folder) {
  const file = path.join(scratch(), 'whole.tar.gz');
  await pipeline((await openRunFolder('r', run, folder)).stream, createWriteStream(file));
  return execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

test('a fetch dropped part way leaves no file open, and the folder is fetched again', async () => {
  const out = await largeOutput('cut-short');
  const stream = await startFetch('cut-short');
  assert.ok(isOpen(path.join(out, 'big')), 'the file is open while it is sent');
  stream.destroy(); // what Fastify does once its client is gone
  await eventually(() => !isOpen(path.join(out, 'big')), 'the file a dropped fetch was reading is still open');
  const file = await answered(openRunFile('r', 'cut-short', 'output', 'big'));
  file.stream.destroy();
  await eventually(() => !isOpen(path.join(out, 'big')), 'the file of a dropped file fetch is still open');
  assert.deepEqual(await answered(fetchedNames('cut-short', 'output')), ['big', 'small']);
});

test('while a folder is fetched, a file of the run, its other folder and the same folder are fetched too', async () => {
  await largeOutput('side-by');
  const stream = await startFetch('side-by');
  const file = await answered(openRunFile('r', 'side-by', 'output', 'small'));
  assert.equal(file.size, 5);
  file.stream.destroy();
  assert.deepEqual(await answered(fetchedNames('side-by', 'record').then((names) => ({ names }))), { names: [] });
  assert.deepEqual(await answered(fetchedNames('side-by', 'output')), ['big', 'small']);
  assert.equal(stream.readableEnded, false, 'the first is still on its way');
  stream.destroy();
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
  await removeTree(runDir('r', 'link-trap'));
  assert.equal(existsSync(runDir('r', 'link-trap')), false);
  assert.equal(lstatSync(outside).mode & 0o7777, 0o755, 'the folder the link names is not touched');
});

test('a tree is removed whatever modes the run left: hundreds of read-only folders, a closed one in a closed one, its own top closed', async () => {
  const top = path.join(scratch(), 'left');
  mkdirSync(path.join(top, 'closed', 'deeper'), { recursive: true });
  writeFileSync(path.join(top, 'closed', 'deeper', 'file'), 'x', { mode: 0o000 });
  for (let i = 0; i < 300; i++) {
    const d = path.join(top, `module-${i}`);
    mkdirSync(d);
    writeFileSync(path.join(d, 'file'), 'x', { mode: 0o444 });
    chmodSync(d, 0o555);
  }
  chmodSync(path.join(top, 'closed', 'deeper'), 0o000);
  chmodSync(path.join(top, 'closed'), 0o000);
  chmodSync(top, 0o000);
  await removeTree(top);
  assert.equal(existsSync(top), false);
});

test('a tree with one closed folder among many is removed every time, by two removals at once too, and one that is gone is no error', async () => {
  for (let round = 0; round < 10; round++) {
    const top = path.join(scratch(), 'left');
    for (let i = 0; i < 200; i++) {
      mkdirSync(path.join(top, `d${i}`), { recursive: true });
      writeFileSync(path.join(top, `d${i}`, 'file'), 'x');
    }
    chmodSync(path.join(top, 'd0'), 0o000);
    await (round % 2 ? removeTree(top) : Promise.all([removeTree(top), removeTree(top)]));
    assert.equal(existsSync(top), false);
    await removeTree(top);
  }
});

test('a tree is removed with a folder in it whose mode cannot be changed and need not be: one runc made as root', async () => {
  const top = path.join(scratch(), 'left');
  const roots = path.join(top, 'roots');
  mkdirSync(roots, { recursive: true });
  mkdirSync(path.join(top, 'closed'));
  writeFileSync(path.join(top, 'closed', 'file'), 'x');
  chmodSync(path.join(top, 'closed'), 0o000);
  const chmod = fsPromises.chmod;
  const refusing = mock.method(fsPromises, 'chmod', async (target, mode) => {
    if (target === roots) throw Object.assign(new Error('EPERM: operation not permitted, chmod'), { code: 'EPERM' });
    return chmod(target, mode);
  });
  syncBuiltinESMExports();
  try {
    await removeTree(top);
    assert.ok(refusing.mock.callCount() > 0, 'the closed folder was opened through the stand-in');
  } finally {
    refusing.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(existsSync(top), false);
});

test('one file of a kept folder is fetched by its path; what is no file there is not found', async () => {
  await makeRunDir('r', 'one-file');
  const out = runFolderPath('r', 'one-file', 'output');
  mkdirSync(path.join(out, 'deep', 'er'), { recursive: true });
  writeFileSync(path.join(out, 'run.json'), '{}');
  writeFileSync(path.join(out, 'empty'), '');
  writeFileSync(path.join(out, 'deep', 'er', 'a b'), 'deep');
  symlinkSync('run.json', path.join(out, 'link'));
  symlinkSync('deep', path.join(out, 'way'));
  execFileSync('mkfifo', [path.join(out, 'fifo')]);
  const record = { name: 'one-file', state: 'running', folders: [{ ...KEPT, fetchedAt: null }, { name: 'spec', keep: false }] };
  await writeRun('r', 'one-file', record);
  await assert.rejects(openRunFile('r', 'one-file', 'output', 'run.json'), { code: 'RUNNER_RUN_STILL_ON' });
  await writeRun('r', 'one-file', { ...record, state: 'ended' });

  const read = async (filePath) => {
    const { stream, size, fileName } = await openRunFile('r', 'one-file', 'output', filePath);
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    const content = Buffer.concat(chunks).toString();
    assert.equal(size, content.length);
    return [fileName, content];
  };
  assert.deepEqual(await read('run.json'), ['run.json', '{}']);
  assert.deepEqual(await read('empty'), ['empty', '']);
  assert.deepEqual(await read('deep/er/a b'), ['a b', 'deep']);
  for (const none of ['nope', 'deep', 'deep/er', 'link', 'way/er/a b', 'fifo', 'run.json/x', 'a\0b', 'n'.repeat(300)]) {
    await assert.rejects(read(none), { code: 'RUNNER_OUTPUT_NOT_FOUND' }, none);
  }
  for (const bad of ['', '..', '../spec/x', 'deep/../run.json', './run.json', 'deep//er', 'run.json/']) {
    await assert.rejects(read(bad), { code: 'VALIDATION_FAILED' }, bad);
  }
  await assert.rejects(openRunFile('r', 'one-file', 'spec', 'x'), { code: 'RUNNER_OUTPUT_NOT_FOUND' });
  assert.equal((await readRun('r', 'one-file')).folders[0].fetchedAt, null);
});

test('what a start was staging when Wisp stopped is removed whole, and nothing else of the runner', async () => {
  await makeRunDir('r', 'stays');
  const staging = await makeInputStagingDir('r');
  writeFileSync(path.join(staging, '0'), 'half an upload');
  await removeInputLeftovers('r');
  const left = readdirSync(runnerDir('r'));
  assert.ok(left.includes('runs'));
  assert.ok(!left.includes(path.basename(staging)));
});
