/**
 * Reading a multipart upload as it arrives (app glue for the routes): its one
 * file part, or its several, streamed to staging files the caller owns, with
 * the answers every upload gives: more file parts than it takes, a file over
 * the multipart size limit (UPLOAD_TOO_LARGE), no file (UPLOAD_NO_FILE).
 */
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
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
 * Read an upload of text parts first, then any number of file parts up to
 * `maxFiles`, each streamed to a file of its own in `stagingDir` as it comes.
 * A text part not in `fieldNames`, or one that comes after a file part,
 * answers VALIDATION_FAILED once the body is read; a file part past
 * `maxFiles`, PAYLOAD_TOO_LARGE.
 * @param {import('fastify').FastifyRequest} request
 * @param {string} stagingDir - an empty directory, the caller's
 * @param {{ fieldNames: string[], maxFiles: number }} takes
 * @returns {Promise<{ fields: Record<string, string>, files: { name: string, file: string, sizeBytes: number }[] }>}
 *   `files` in the order sent, each with its part's name and where it is staged
 */
export async function stageFieldsThenFiles(request, stagingDir, { fieldNames, maxFiles }) {
  const fields = {};
  const files = [];
  let misplaced = null;
  try {
    for await (const part of request.parts({ limits: { files: maxFiles } })) {
      if (part.type === 'file') {
        const file = join(stagingDir, String(files.length));
        await pipeline(part.file, createWriteStream(file, { mode: 0o600, flags: 'wx' }));
        if (part.file.truncated) throw uploadTooLargeError();
        files.push({ name: part.fieldname ?? '', file, sizeBytes: part.file.bytesRead });
        continue;
      }
      if (!fieldNames.includes(part.fieldname)) misplaced ??= `The text part "${part.fieldname}" is not one this upload takes (${fieldNames.join(', ')}): send a file as a file part, with a file name`;
      else if (files.length > 0) misplaced ??= `The part "${part.fieldname}" comes after a file: the text parts come first`;
      else fields[part.fieldname] = String(part.value);
    }
  } catch (err) {
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') throw uploadTooLargeError();
    if (err.code === 'FST_FILES_LIMIT') throw createAppError('PAYLOAD_TOO_LARGE', `An upload takes at most ${maxFiles} file parts`);
    throw err;
  }
  if (misplaced) throw createAppError('VALIDATION_FAILED', misplaced);
  return { fields, files };
}
