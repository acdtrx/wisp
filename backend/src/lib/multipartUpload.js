/**
 * Reading a multipart upload as it arrives (app glue for the routes): its one
 * file part, streamed to a staging file the caller owns, or its several, each
 * handed to the caller as it comes, with the answers every upload gives: more
 * file parts than it takes, a file over the multipart size limit
 * (UPLOAD_TOO_LARGE), no file (UPLOAD_NO_FILE).
 */
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import { createAppError } from './appErrors.js';

/**
 * Stream the request's single file part to `stagingPath` and resolve with the
 * file name the client gave it. The caller owns the staging file and always
 * removes it: with the upload staged, every refusal comes before its target is
 * touched.
 *
 * The file is consumed as it arrives: busboy finishes the body only once every
 * file stream is read to its end, and @fastify/multipart >= 10.1 ends the parts
 * iterator only then, so a part held unread while looking for more never
 * completes. A second file part is drained for that reason, then refused.
 *
 * `limit` (`{ bytes, text }`) is this upload's own size limit, under the
 * multipart one, and `text` how its refusal names it ("1 GiB").
 */
export async function stageSingleMultipartFile(request, stagingPath, { mode = 0o600, what = 'file', limit = null } = {}) {
  let staged = false;
  let fileName = null;
  let extraFiles = false;
  try {
    for await (const part of request.parts(limit ? { limits: { fileSize: limit.bytes } } : undefined)) {
      if (part.type !== 'file') continue;
      if (staged) {
        extraFiles = true;
        part.file.resume();
        continue;
      }
      staged = true;
      fileName = part.filename ?? null;
      await pipeline(part.file, createWriteStream(stagingPath, { mode, flags: 'wx' }));
      if (part.file.truncated) throw uploadTooLargeError(limit);
    }
  } catch (err) {
    // An over-limit extra file part surfaces as the iterator's own error.
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') throw uploadTooLargeError(limit);
    throw err;
  }
  if (extraFiles) {
    throw createAppError('BAD_MULTIPART_TOO_MANY_FILES', 'Only one file upload is allowed per request');
  }
  if (!staged) throw createAppError('UPLOAD_NO_FILE', `The request must include a ${what} upload`);
  return fileName;
}

/** The refusal of a file over the multipart size limit, or over the upload's own `limit`, which it then names. */
export function uploadTooLargeError(limit = null) {
  if (limit) return createAppError('UPLOAD_TOO_LARGE', `File too large: this upload takes up to ${limit.text}`);
  return createAppError('UPLOAD_TOO_LARGE', 'File too large', 'Upload exceeded the configured size limit');
}

/**
 * Read an upload of text parts first, then any number of file parts up to
 * `maxFiles`, each given to `takeFile(name, stream)` in the order sent: it
 * reads the stream to its end, and the next part waits for it. A text part not
 * in `fieldNames`, or one that comes after a file part, answers
 * VALIDATION_FAILED once the body is read; a file part past `maxFiles`,
 * PAYLOAD_TOO_LARGE.
 * @param {import('fastify').FastifyRequest} request
 * @param {{ fieldNames: string[], maxFiles: number, takeFile: (name: string, stream: import('node:stream').Readable) => Promise<void> }} takes
 * @returns {Promise<Record<string, string>>} the text parts
 */
export async function readFieldsThenFiles(request, { fieldNames, maxFiles, takeFile }) {
  const fields = {};
  let filesBegun = false;
  let misplaced = null;
  try {
    for await (const part of request.parts({ limits: { files: maxFiles } })) {
      if (part.type === 'file') {
        filesBegun = true;
        await takeFile(part.fieldname ?? '', part.file);
        if (part.file.truncated) throw uploadTooLargeError();
        continue;
      }
      if (!fieldNames.includes(part.fieldname)) misplaced ??= `The text part "${part.fieldname}" is not one this upload takes (${fieldNames.join(', ')}): send a file as a file part, with a file name`;
      else if (filesBegun) misplaced ??= `The part "${part.fieldname}" comes after a file: the text parts come first`;
      else fields[part.fieldname] = String(part.value);
    }
  } catch (err) {
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') throw uploadTooLargeError();
    if (err.code === 'FST_FILES_LIMIT') throw createAppError('PAYLOAD_TOO_LARGE', `An upload takes at most ${maxFiles} file parts`);
    throw err;
  }
  if (misplaced) throw createAppError('VALIDATION_FAILED', misplaced);
  return fields;
}
