/**
 * A task's log file as containerd-shim-runc-v2 writes it (`file://` stdio:
 * stdout and stderr appended to one file), read by path: its tail, the
 * history a live view starts from, a follow of what is appended, and a read
 * stream. Pure filesystem work — the container run logs
 * (containerManagerLogs.js) and the runs of a runner (lib/runners) share the
 * format and these readers; the macOS stub exports them too.
 */
import { open } from 'node:fs/promises';
import { createReadStream, watch } from 'node:fs';
import { PassThrough } from 'node:stream';

import { containerError } from '../containerManagerShared.js';

const TAIL_READ_CHUNK_BYTES = 64 * 1024;
/** A line still without its newline past this size is delivered as it stands (bounds the live tail's buffer). */
const MAX_PARTIAL_LINE_BYTES = 64 * 1024;
/** How often a follow reads the file again without a change notification. */
const FOLLOW_POLL_MS = 2000;

/**
 * Read backwards from the end of an open file in fixed chunks until the bytes
 * read hold more than `tailLines` newlines (or the start is reached) — enough
 * for the last `tailLines` newline-separated segments to be complete — so a
 * multi-hundred-MB log costs a few chunk reads. Chunks are joined before
 * decoding, so a UTF-8 sequence split across a chunk boundary decodes intact.
 */
async function readTailBytes(fh, size, tailLines) {
  const chunks = [];
  let pos = size;
  let newlines = 0;
  while (pos > 0 && newlines <= tailLines) {
    const len = Math.min(TAIL_READ_CHUNK_BYTES, pos);
    pos -= len;
    const chunk = Buffer.alloc(len);
    const { bytesRead } = await fh.read(chunk, 0, len, pos);
    const got = chunk.subarray(0, bytesRead);
    for (const byte of got) if (byte === 0x0a) newlines += 1;
    chunks.unshift(got);
  }
  return Buffer.concat(chunks);
}

function readFailed(what, err) {
  return containerError('LOG_READ_FAILED', `Failed to read the ${what}`, err.message);
}

/**
 * The last `tailLines` lines of a log (all when 0), blank lines dropped, and
 * its byte size. A missing file is an empty log. `what` names the log in an
 * error (`run log for "web"`).
 * @returns {Promise<{ lines: string[], totalSize: number }>}
 */
export async function readLogFileTail(logPath, tailLines, what) {
  let fh;
  try {
    fh = await open(logPath, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return { lines: [], totalSize: 0 };
    throw readFailed(what, err);
  }
  try {
    const { size } = await fh.stat();
    const buf = tailLines > 0 ? await readTailBytes(fh, size, tailLines) : await fh.readFile();
    const all = buf.toString('utf8').split('\n');
    if (all.at(-1) === '') all.pop(); // the newline that ends the last line starts no line of its own
    const lines = (tailLines > 0 ? all.slice(-tailLines) : all).filter((l) => l.length > 0);
    return { lines, totalSize: size };
  } catch (err) {
    throw readFailed(what, err);
  } finally {
    await fh.close().catch(() => { /* read result already settled; nothing to report */ });
  }
}

/**
 * History for a live log view: the last `tailLines` complete lines (blank
 * lines dropped) and the byte `offset` a follow continues from — just past
 * the last newline. A trailing line still being written is not part of the
 * history; the follow delivers it once its newline lands (or the writer has
 * ended), so no line is shown twice or split.
 * @returns {Promise<{ lines: string[], offset: number }>}
 */
export async function readLogFileHistory(logPath, tailLines, what) {
  let fh;
  try {
    fh = await open(logPath, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return { lines: [], offset: 0 };
    throw readFailed(what, err);
  }
  try {
    const { size } = await fh.stat();
    const buf = await readTailBytes(fh, size, tailLines);
    const bufStart = size - buf.length;
    const lastNewline = buf.lastIndexOf(0x0a);
    if (lastNewline === -1) return { lines: [], offset: bufStart };
    const complete = buf.subarray(0, lastNewline).toString('utf8').split('\n');
    const lines = complete.slice(-tailLines).filter((l) => l.length > 0);
    return { lines, offset: bufStart + lastNewline + 1 };
  } catch (err) {
    throw readFailed(what, err);
  } finally {
    await fh.close().catch(() => { /* read result already settled; nothing to report */ });
  }
}

/**
 * The whole log as a stream (a download). A failed open or read destroys it
 * with the same error the other readers throw.
 */
export function logFileReadStream(logPath, what) {
  const out = new PassThrough();
  const source = createReadStream(logPath);
  source.on('error', (err) => out.destroy(readFailed(what, err)));
  out.on('close', () => source.destroy());
  return source.pipe(out);
}

/**
 * Follow the lines appended to a log from byte `fromOffset` on — the
 * `offset` of the `readLogFileHistory` call the caller showed, so the history
 * and the follow meet exactly. `onLine(line)` is called once per complete
 * line, in order (blank lines dropped). A trailing line without its newline
 * is held until the newline arrives, or until `hasEnded()` says the writer
 * has ended (then delivered as it stands); one past MAX_PARTIAL_LINE_BYTES is
 * delivered as it stands.
 *
 * With `onEnd`, the follow ends with the writer: once `hasEnded()` answers
 * true, the file is read to its end once more, the held line delivered, and
 * `onEnd()` called once; the follow then stops. Without it, `hasEnded` is
 * asked only to deliver a held line, and the follow goes on until stopped.
 *
 * Reads are serialized: a change notification (fs.watch, the poll) that
 * arrives while a read is in flight marks a rerun instead of starting a
 * second reader over the same byte range. Returns a { stop() } handle; stop
 * closes the file handle once no read is in flight.
 *
 * @param {string} logPath
 * @param {number} fromOffset
 * @param {{ onLine: (line: string) => void, hasEnded: () => Promise<boolean>, onEnd?: () => void }} handlers
 */
export function followLogFile(logPath, fromOffset, { onLine, hasEnded, onEnd }) {
  let offset = fromOffset;
  let partial = Buffer.alloc(0);
  let fh = null;
  let watcher = null;
  let stopped = false;
  let reading = false;
  let rerun = false;
  let interval = null;

  function emitLines(chunk) {
    let data = partial.length ? Buffer.concat([partial, chunk]) : chunk;
    let nl;
    while ((nl = data.indexOf(0x0a)) !== -1) {
      const line = data.subarray(0, nl).toString('utf8');
      data = data.subarray(nl + 1);
      if (line.length > 0) onLine(line);
    }
    partial = Buffer.from(data);
    if (partial.length > MAX_PARTIAL_LINE_BYTES) flushPartial();
  }

  function flushPartial() {
    if (partial.length === 0) return;
    const line = partial.toString('utf8');
    partial = Buffer.alloc(0);
    if (line.length > 0) onLine(line);
  }

  async function readToEnd() {
    if (!fh) {
      try {
        fh = await open(logPath, 'r');
      } catch {
        /* log file not created yet (or already removed) — the next notification retries */
        return;
      }
    }
    const { size } = await fh.stat();
    if (size < offset) {
      /* truncated in place: start over from its new beginning */
      offset = 0;
      partial = Buffer.alloc(0);
    }
    while (!stopped && size > offset) {
      const buf = Buffer.alloc(size - offset);
      const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
      emitLines(buf.subarray(0, bytesRead));
    }
  }

  async function readPass() {
    await readToEnd();
    if (stopped) return;
    if (!onEnd && partial.length === 0) return;
    if (!(await hasEnded())) return;
    /* The writer ended after its last write: read once more now that the end
     * is known, then the held partial line is its last line. */
    await readToEnd();
    if (stopped) return;
    flushPartial();
    if (onEnd) {
      stop();
      onEnd();
    }
  }

  function closeHandle() {
    if (!fh) return;
    const handle = fh;
    fh = null;
    handle.close().catch(() => { /* closing a read-only handle; nothing to report */ });
  }

  function scheduleRead() {
    if (stopped) return;
    if (reading) {
      rerun = true;
      return;
    }
    reading = true;
    (async () => {
      do {
        rerun = false;
        try {
          await readPass();
        } catch {
          /* transient read failure — the next notification retries from the same offset */
        }
      } while (rerun && !stopped);
    })().finally(() => {
      reading = false;
      if (stopped) closeHandle();
    });
  }

  function stop() {
    stopped = true;
    clearInterval(interval);
    if (watcher) watcher.close();
    watcher = null;
    if (!reading) closeHandle();
  }

  try {
    watcher = watch(logPath, scheduleRead);
    watcher.on('error', () => {
      /* the file went away — the poll keeps reading a missing file harmlessly */
      watcher?.close();
      watcher = null;
    });
  } catch {
    /* log file missing — the poll picks it up once it exists */
  }

  interval = setInterval(scheduleRead, FOLLOW_POLL_MS);
  /* bytes appended between the history read and the watch setup */
  scheduleRead();

  return { stop };
}
