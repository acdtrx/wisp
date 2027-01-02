/**
 * Pure container manager helpers (no containerd), shared by the linux and
 * darwin implementations: the manager's error factory and its wrapping twin, and
 * what a container whose record cannot be read is.
 */

/** Set by every Wisp error factory (lib/appErrors.js, which this manager cannot import). */
const WISP_ERROR = Symbol.for('wisp.error');

export function containerError(code, message, raw) {
  const err = new Error(message);
  err.code = code;
  if (raw) err.raw = raw;
  Object.defineProperty(err, WISP_ERROR, { value: true });
  return err;
}

/** True for an error a Wisp factory built: its code is from the table, its message Wisp's words. */
export function isWispError(err) {
  return err?.[WISP_ERROR] === true;
}

/**
 * The error that says `message` about the failures `inners` — the manager's
 * twin of lib/appErrors.js's wrapAppError (docs/specs/ERROR-HANDLING.md, The
 * error body): a Wisp error's message joins the outer message whole and its
 * raw cause is the raw cause; any other error's text is all cause.
 */
export function wrapContainerError(code, message, ...inners) {
  const messages = [];
  const raws = [];
  for (const inner of inners) {
    if (isWispError(inner)) {
      messages.push(inner.message);
      if (inner.raw) raws.push(inner.raw);
    } else {
      raws.push(inner?.message || String(inner));
    }
  }
  return containerError(code, messages.length ? `${message}: ${messages.join('; ')}` : message, raws.join('; '));
}

/** Set on the errors of a `container.json` that is there and cannot be read. */
const RECORD_UNREADABLE = Symbol('record-unreadable');

/** `err`, marked as the reason a container's record cannot be read. */
export function asRecordUnreadable(err) {
  Object.defineProperty(err, RECORD_UNREADABLE, { value: true });
  return err;
}

/**
 * The one test of a broken container: `err`, which a read of its record threw, says that
 * the record is there and cannot be read. A record that is missing is no container.
 */
export function isContainerRecordUnreadable(err) {
  return err?.[RECORD_UNREADABLE] === true;
}

/** A broken container's row in the list: all that is known of it (docs/specs/API-CONTAINERS.md, Reading). */
export function brokenContainerRow(name, err) {
  return { name, type: 'container', state: 'broken', error: err.raw ? `${err.message}: ${err.raw}` : err.message };
}
