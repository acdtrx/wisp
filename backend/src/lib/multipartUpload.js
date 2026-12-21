/**
 * Reading a multipart upload as it arrives (app glue for the routes): the
 * file part streamed to a staging file the caller owns, with the answers
 * every upload gives — one file part only (BAD_MULTIPART_TOO_MANY_FILES), the
 * multipart size limit (UPLOAD_TOO_LARGE), no file (UPLOAD_NO_FILE).
 */
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import { createAppError } from './appErrors.js';

/**
 * Stream the request's single file part to `stagingPath` while iterating the
 * parts, and resolve with the file name the client gave it; a request without
 * one answers UPLOAD_NO_FILE. The caller owns (and always removes) the staging
 * file.
 *
 * The file must be consumed as it arrives. busboy finishes the multipart body
 * only after every file stream has been read to its end, and @fastify/multipart
 * >= 10.1 ends the parts iterator only when busboy finishes — so holding a file
 * part unread while looking for more parts never completes.
 *
 * Staging, rather than streaming straight into the mount, keeps rejections
 * deterministic: fields are ignored, a second file part is drained and answers
 * BAD_MULTIPART_TOO_MANY_FILES once the body is read, and an upload over the
 * multipart fileSize limit answers UPLOAD_TOO_LARGE — in each case before the
 * mount is touched.
 */
export async function stageSingleMultipartFile(request, stagingPath, { mode = 0o600, what = 'file' } = {}) {
  let staged = false;
  let fileName = null;
  let extraFiles = false;
  try {
    for await (const part of request.parts()) {
      if (part.type !== 'file') continue;
      if (staged) {
        extraFiles = true;
        part.file.resume();
        continue;
      }
      staged = true;
      fileName = part.filename ?? null;
      await pipeline(part.file, createWriteStream(stagingPath, { mode, flags: 'wx' }));
      if (part.file.truncated) throw uploadTooLargeError();
    }
  } catch (err) {
    // An over-limit extra file part surfaces as the iterator's own error.
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') throw uploadTooLargeError();
    throw err;
  }
  if (extraFiles) {
    throw createAppError('BAD_MULTIPART_TOO_MANY_FILES', 'Only one file upload is allowed per request');
  }
  if (!staged) throw createAppError('UPLOAD_NO_FILE', `The request must include a ${what} upload`);
  return fileName;
}

export function uploadTooLargeError() {
  return createAppError('UPLOAD_TOO_LARGE', 'File too large', 'Upload exceeded the configured size limit');
}

/**
 * Read an upload of text parts first, then at most one file part, streamed
 * to `stagingPath` (made only when a file part comes): a start that says in
 * its fields what the file is for. A field not in `fieldNames`, or one that
 * comes after the file part, answers VALIDATION_FAILED once the body is read;
 * a second file part answers as `stageSingleMultipartFile` does.
 * @param {import('fastify').FastifyRequest} request
 * @param {string} stagingPath
 * @param {string[]} fieldNames
 * @returns {Promise<{ fields: Record<string, string>, staged: boolean }>}
 */
export async function stageFieldsThenFile(request, stagingPath, fieldNames, { mode = 0o600 } = {}) {
  const fields = {};
  let staged = false;
  let extraFiles = false;
  let misplaced = null;
  try {
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        if (staged) {
          extraFiles = true;
          part.file.resume();
          continue;
        }
        staged = true;
        await pipeline(part.file, createWriteStream(stagingPath, { mode, flags: 'wx' }));
        if (part.file.truncated) throw uploadTooLargeError();
        continue;
      }
      if (staged) misplaced ??= `The part "${part.fieldname}" comes after the file: the text parts come first`;
      else if (!fieldNames.includes(part.fieldname)) misplaced ??= `The part "${part.fieldname}" is not one this upload takes (${fieldNames.join(', ')})`;
      else fields[part.fieldname] = String(part.value);
    }
  } catch (err) {
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') throw uploadTooLargeError();
    throw err;
  }
  if (extraFiles) throw createAppError('BAD_MULTIPART_TOO_MANY_FILES', 'Only one file upload is allowed per request');
  if (misplaced) throw createAppError('VALIDATION_FAILED', misplaced);
  return { fields, staged };
}
