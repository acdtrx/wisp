/**
 * Wisp's own tar reader and writer, for a run's input and output
 * (docs/specs/RUNNERS.md, Folders and Output): in the process, as they stream.
 * Whether the reader takes an archive, and the entries of one it takes, depend
 * on the archive's bytes alone, never on how they are split or how fast they
 * come: an input is checked in one reading and unpacked in another. An archive
 * refused for two reasons may be refused for either.
 *
 * The reader takes ustar, pax (`x` headers: path, linkpath, size, mtime) and
 * GNU (`L`/`K` long names, base-256 numbers); a `g` header is skipped. Only
 * zero bytes may follow the archive's end, in the gzip or after it. The
 * writer writes POSIX ustar, with a pax header for what ustar cannot hold.
 */
import { createGunzip } from 'node:zlib';

const BLOCK = 512;
/** The most a pax or GNU long-name header may hold: past it the archive is not one Wisp reads (a path holds 4096 bytes at most). */
const META_MAX_BYTES = 64 * 1024;
/** The largest size ustar's 11 octal digits hold. */
const USTAR_SIZE_MAX = 0o77777777777;
/** The latest time ustar's 11 octal digits hold (the year 2242): one further from 1970 is no time a file had. */
const USTAR_MTIME_MAX = 0o77777777777;

/** The archive is not a tar, or a .tar.gz, Wisp can read. */
export class TarFormatError extends Error {}

const KIND_BY_FLAG = {
  '0': 'file', '\0': 'file', '7': 'file',
  '5': 'directory',
  '2': 'symlink',
  '1': 'hardlink',
  '3': 'character device',
  '4': 'block device',
  '6': 'fifo',
};

function cString(block, start, length) {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString('utf8');
}

function readNumber(block, start, length, what) {
  const field = block.subarray(start, start + length);
  if (field[0] & 0x80) {
    // GNU base-256: big-endian, the top bit of the first byte the marker.
    let value = BigInt(field[0] & 0x7f);
    for (let i = 1; i < field.length; i++) value = (value << 8n) | BigInt(field[i]);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new TarFormatError(`an entry's ${what} is too large`);
    return Number(value);
  }
  const text = field.toString('latin1').replace(/[\0 ]+$/u, '').replace(/^[ ]+/u, '');
  if (text === '') return 0;
  if (!/^[0-7]+$/u.test(text)) throw new TarFormatError(`an entry's ${what} is not a number`);
  return parseInt(text, 8);
}

function checksumMatches(block) {
  const stored = readNumber(block, 148, 8, 'checksum');
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : block[i];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return stored === unsigned || stored === signed;
}

function isZeros(buf) {
  for (let i = 0; i < buf.length; i++) if (buf[i] !== 0) return false;
  return true;
}

/** A pax header's records, `<len> <key>=<value>\n` each. */
function parsePax(buf) {
  const out = {};
  let i = 0;
  while (i < buf.length) {
    const space = buf.indexOf(0x20, i);
    if (space === -1) break;
    const len = parseInt(buf.toString('latin1', i, space), 10);
    if (!Number.isInteger(len) || len <= space - i || i + len > buf.length) throw new TarFormatError('a pax header is malformed');
    const record = buf.toString('utf8', space + 1, i + len - 1);
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

/**
 * Read a tar stream (already decompressed) as events, in order:
 * `{ type: 'entry', entry: { path, kind, mode, mtime, size, linkpath } }`,
 * then a file's content as `{ type: 'data', chunk }` events, then
 * `{ type: 'end' }`. `kind` is file, directory, symlink, hardlink, a device
 * or fifo kind, or `other (<flag>)`. A chunk is valid until the next event
 * is asked for. Throws TarFormatError for what is not a tar.
 * @param {AsyncIterable<Buffer>} source
 */
export async function* readTar(source) {
  let buf = Buffer.alloc(0);
  let state = 'header';
  let remaining = 0; // body bytes left of the current entry
  let padding = 0;
  let yieldBody = false;
  let meta = null; // { flag, chunks, size }
  let pending = {}; // what pax and GNU headers set for the next entry
  let zeroBlocks = 0;

  for await (const chunk of source) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (state === 'finished') {
        if (!isZeros(buf)) throw new TarFormatError('something follows the archive\'s end');
        buf = Buffer.alloc(0);
        break;
      }
      if (state === 'body') {
        if (remaining > 0) {
          if (buf.length === 0) break;
          const n = Math.min(remaining, buf.length);
          const piece = buf.subarray(0, n);
          buf = buf.subarray(n);
          remaining -= n;
          if (meta) meta.chunks.push(piece);
          else if (yieldBody) yield { type: 'data', chunk: piece };
          if (remaining > 0) continue;
        }
        if (padding > 0) {
          if (buf.length === 0) break;
          const n = Math.min(padding, buf.length);
          buf = buf.subarray(n);
          padding -= n;
          if (padding > 0) continue;
        }
        if (meta) {
          const body = Buffer.concat(meta.chunks);
          if (meta.flag === 'x') Object.assign(pending, parsePax(body));
          else if (meta.flag === 'L') pending.path = cString(body, 0, body.length);
          else if (meta.flag === 'K') pending.linkpath = cString(body, 0, body.length);
          meta = null;
        } else {
          yield { type: 'end' };
        }
        state = 'header';
        continue;
      }
      // A header.
      if (buf.length < BLOCK) break;
      const block = buf.subarray(0, BLOCK);
      buf = buf.subarray(BLOCK);
      if (isZeros(block)) {
        zeroBlocks += 1;
        if (zeroBlocks >= 2) state = 'finished';
        continue;
      }
      zeroBlocks = 0;
      if (!checksumMatches(block)) throw new TarFormatError('a header\'s checksum is wrong: this is not a tar archive, or it is damaged');
      const flag = String.fromCharCode(block[156]);
      const size = pending.size != null ? Number(pending.size) : readNumber(block, 124, 12, 'size');
      if (!Number.isSafeInteger(size) || size < 0) throw new TarFormatError('an entry\'s size is not a number');
      const blocks = Math.ceil(size / BLOCK) * BLOCK;
      if (flag === 'x' || flag === 'g' || flag === 'L' || flag === 'K') {
        if (size > META_MAX_BYTES) throw new TarFormatError('a pax or long-name header is too large');
        meta = { flag, chunks: [] }; // a `g` header's records are read and dropped
        state = 'body';
        remaining = size;
        padding = blocks - size;
        delete pending.size;
        continue;
      }
      let path = cString(block, 0, 100);
      const magic = block.toString('latin1', 257, 263);
      if (magic === 'ustar\0') {
        const prefix = cString(block, 345, 155);
        if (prefix) path = `${prefix}/${path}`;
      }
      const kind = KIND_BY_FLAG[flag] ?? `other (${JSON.stringify(flag)})`;
      const mtime = pending.mtime != null ? Number(pending.mtime) : readNumber(block, 136, 12, 'mtime');
      const entry = {
        path: pending.path ?? path,
        kind,
        mode: readNumber(block, 100, 8, 'mode') & 0o7777,
        mtime: Math.abs(mtime) <= USTAR_MTIME_MAX ? mtime : 0,
        size: kind === 'file' ? size : 0,
        linkpath: pending.linkpath ?? cString(block, 157, 100),
      };
      pending = {};
      // A pax header can say either, and no system makes them.
      if (entry.path.includes('\0') || entry.linkpath.includes('\0')) throw new TarFormatError('an entry\'s path, or its link\'s target, holds a zero byte');
      if (kind === 'symlink' && entry.linkpath === '') throw new TarFormatError('a symbolic link has no target');
      yield { type: 'entry', entry };
      state = 'body';
      remaining = size;
      padding = blocks - size;
      yieldBody = kind === 'file';
    }
  }
  if (state === 'body' || buf.length > 0) throw new TarFormatError('the archive ends inside an entry');
}

/**
 * Give `chunk` to `gunzip`, and wait until it has taken what it wants of it:
 * all, or up to a zero byte after the gzip's end, which ends its output. Once
 * that is read it may never call back, so its end is listened for too. Also
 * answers when it is destroyed.
 */
function give(gunzip, chunk) {
  return new Promise((resolve) => {
    const taken = () => {
      gunzip.off('end', taken).off('close', taken);
      resolve();
    };
    gunzip.once('end', taken).once('close', taken).write(chunk, taken);
  });
}

/**
 * Feed `source` to `gunzip` up to where the gzip ends, and check that the rest
 * is zeros. `gunzip` itself goes on with another member after a zero byte when
 * that member starts one of its chunks, so it is given nothing past its end.
 */
async function feedGunzip(source, gunzip) {
  let given = 0;
  let ended = false;
  for await (const chunk of source) {
    let rest = chunk;
    if (!ended) {
      await give(gunzip, chunk);
      if (gunzip.destroyed) return;
      rest = chunk.subarray(gunzip.bytesWritten - given);
      given += chunk.length;
      ended = rest.length > 0;
    }
    if (!isZeros(rest)) throw new TarFormatError('something follows the gzip\'s end');
  }
  if (!ended) gunzip.end();
}

/**
 * The content of a gzip stream: of its members, one right after the other, which
 * zero bytes may follow (a tar that writes to a pipe pads its last record so).
 * A reader that stops early closes `source`. Throws TarFormatError for what is
 * not a gzip, and `source`'s own error.
 * @param {AsyncIterable<Buffer>} source
 */
async function* gunzipped(source) {
  const gunzip = createGunzip();
  gunzip.on('error', () => { /* thrown below, by its iterator or by the feed */ });
  const fed = feedGunzip(source, gunzip);
  fed.catch((err) => gunzip.destroy(err));
  try {
    yield* gunzip.iterator({ destroyOnReturn: false });
    await fed;
  } catch (err) {
    if (typeof err?.code === 'string' && err.code.startsWith('Z_')) throw new TarFormatError(err.message);
    throw err;
  } finally {
    gunzip.destroy();
  }
}

/**
 * Read a .tar.gz stream as `readTar`'s events.
 * @param {AsyncIterable<Buffer>} source - closed once the reading is over
 */
export function readTarGz(source) {
  return readTar(gunzipped(source));
}

/* ── Writing ───────────────────────────────────────────────────────────── */

function writeString(block, value, start, length) {
  block.write(value, start, length, 'utf8');
}

function writeOctal(block, value, start, length) {
  writeString(block, value.toString(8).padStart(length - 1, '0'), start, length - 1);
}

/** `path` as ustar's name and prefix, or null when it does not fit them. */
function splitUstarPath(path) {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: '' };
  for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100 && name) return { name, prefix };
  }
  return null;
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  const base = Buffer.byteLength(body);
  // The length counts its own digits.
  let len = base + String(base).length;
  if (String(len).length !== String(base).length) len = base + String(len).length;
  return `${len}${body}`;
}

function ustarHeader({ path, flag, mode, size, mtime, linkpath }) {
  const block = Buffer.alloc(BLOCK);
  const split = splitUstarPath(path) ?? { name: path.slice(-100), prefix: '' };
  writeString(block, split.name, 0, 100);
  writeOctal(block, mode & 0o7777, 100, 8);
  writeOctal(block, 0, 108, 8);
  writeOctal(block, 0, 116, 8);
  writeOctal(block, Math.min(size, USTAR_SIZE_MAX), 124, 12);
  writeOctal(block, Math.max(0, Math.min(Math.floor(mtime), USTAR_SIZE_MAX)), 136, 12);
  block.fill(0x20, 148, 156);
  writeString(block, flag, 156, 1);
  writeString(block, linkpath ?? '', 157, 100);
  writeString(block, 'ustar\0', 257, 6);
  writeString(block, '00', 263, 2);
  writeOctal(block, 0, 329, 8);
  writeOctal(block, 0, 337, 8);
  writeString(block, split.prefix, 345, 155);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += block[i];
  writeString(block, `${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return block;
}

function padTo(size) {
  const pad = (BLOCK - (size % BLOCK)) % BLOCK;
  return pad ? Buffer.alloc(pad) : null;
}

/**
 * The header blocks of one entry: a pax header first when ustar cannot hold
 * its path, its link's target or its size.
 * @param {{ path: string, kind: 'file'|'directory'|'symlink', mode: number, size?: number, mtime: number, linkpath?: string }} entry
 * @returns {Buffer[]}
 */
export function tarHeader(entry) {
  const flag = entry.kind === 'directory' ? '5' : entry.kind === 'symlink' ? '2' : '0';
  const path = entry.kind === 'directory' && !entry.path.endsWith('/') ? `${entry.path}/` : entry.path;
  const size = entry.kind === 'file' ? entry.size : 0;
  const records = [];
  if (!splitUstarPath(path)) records.push(paxRecord('path', path));
  if (entry.linkpath && Buffer.byteLength(entry.linkpath) > 100) records.push(paxRecord('linkpath', entry.linkpath));
  if (size > USTAR_SIZE_MAX) records.push(paxRecord('size', String(size)));
  const blocks = [];
  if (records.length) {
    const body = Buffer.from(records.join(''), 'utf8');
    blocks.push(ustarHeader({ path: 'PaxHeader', flag: 'x', mode: 0o644, size: body.length, mtime: entry.mtime }), body);
    const pad = padTo(body.length);
    if (pad) blocks.push(pad);
  }
  blocks.push(ustarHeader({ path, flag, mode: entry.mode, size, mtime: entry.mtime, linkpath: entry.linkpath }));
  return blocks;
}

/** The zero padding after a file's `size` bytes of content, or null. */
export function tarPadding(size) {
  return padTo(size);
}

/** The two zero blocks that end an archive. */
export function tarEnd() {
  return Buffer.alloc(BLOCK * 2);
}
