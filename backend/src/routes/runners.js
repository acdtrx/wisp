/**
 * Runner API routes (docs/specs/API-RUNNERS.md): the list and a runner's
 * record, the commands on a runner (each one of lib/runnerOperations.js),
 * and its runs — a start, a run's record, its log stream, its log and its
 * live figures.
 */
import {
  INPUT_MAX_PARTS, listRunners, getRunnerDetail, getRunDetail,
  readRunLogHistory, followRunLog, runLogReadStream, openRunFile, openRunFolder, sampleRunStats,
} from '../lib/runners/index.js';
import { createAppError } from '../lib/appErrors.js';
import { isRecordUnreadable } from '../lib/base/index.js';
import { readFieldsThenFiles } from '../lib/multipartUpload.js';
import { watchRequestBody } from '../lib/requestBodyWatch.js';
import {
  editRunner, startRunnerCreateJob, startRunnerDeleteJob, startRunnerImageUpdateJob, startRunnerRun, stopRunnerRun,
} from '../lib/runnerOperations.js';
import { onSSEClose, setupSSE, writeSSEError } from '../lib/sse.js';
import { openOnPurpose } from '../lib/schemaValidation.js';
import { containerBridgeSchema, runNameSchema, runnerNameSchema } from '../lib/validation.js';
import { jobAckSchema, noContentSchema } from './schemas.js';

/* ── Schemas ──────────────────────────────────────────────────────────── */

const nameParams = {
  type: 'object',
  required: ['name'],
  properties: { name: runnerNameSchema },
  additionalProperties: false,
};

const runParams = {
  type: 'object',
  required: ['name', 'run'],
  properties: { name: runnerNameSchema, run: runNameSchema },
  additionalProperties: false,
};

/** The folder is any text: a name none of the run's has is answered as one it does not have. */
const outputParams = {
  type: 'object',
  required: ['name', 'run', 'folder'],
  properties: { ...runParams.properties, folder: { type: 'string' } },
  additionalProperties: false,
};

const outputFileParams = {
  type: 'object',
  required: ['name', 'run', 'folder', '*'],
  properties: { ...outputParams.properties, '*': { type: 'string' } },
  additionalProperties: false,
};

const imageRefSchema = { type: 'string', minLength: 1, pattern: '\\S' };
const iconIdSchema = { type: ['string', 'null'] };
const commandSchema = { type: ['array', 'null'], items: { type: 'string' } };
const cpuLimitSchema = { type: ['number', 'null'], exclusiveMinimum: 0 };
const memoryLimitSchema = { type: ['integer', 'null'], minimum: 1 };

/** A folder (RUNNERS.md, Folders): its name a single path segment, its path absolute. */
const folderSchema = {
  type: 'object',
  required: ['name', 'containerPath'],
  properties: {
    name: { type: 'string', maxLength: 64, pattern: '^(?!.*\\.\\.)[a-zA-Z0-9][a-zA-Z0-9._-]*$' },
    containerPath: { type: 'string', minLength: 2, maxLength: 4096, pattern: '^/' },
    keep: { type: 'boolean' },
  },
  additionalProperties: false,
};

/** A runner's env as a create gives it: `{ KEY: { value, secret? } }`. */
const envEntrySchema = {
  type: 'object',
  properties: { value: { type: 'string' }, secret: { type: 'boolean' } },
  additionalProperties: false,
};

const createBodySchema = {
  type: 'object',
  required: ['name', 'image'],
  properties: {
    name: runnerNameSchema,
    image: imageRefSchema,
    command: commandSchema,
    env: openOnPurpose({ type: 'object', additionalProperties: envEntrySchema }),
    cpuLimit: cpuLimitSchema,
    memoryLimitMiB: memoryLimitSchema,
    network: {
      type: 'object',
      properties: { interface: containerBridgeSchema },
      additionalProperties: false,
    },
    folders: { type: 'array', items: folderSchema },
    stopGraceSeconds: { type: 'integer', minimum: 1 },
    keepRuns: { type: 'integer', minimum: 1 },
    iconId: iconIdSchema,
  },
  additionalProperties: false,
};

const LABEL_MAX_CHARS = 200;

/** A PATCH's env change, as a container's: `{ KEY: { value?, secret? } | null }`. */
const envPatchEntrySchema = {
  type: ['object', 'null'],
  properties: { value: { type: 'string' }, secret: { type: 'boolean' } },
  additionalProperties: false,
};

const patchBodySchema = {
  type: 'object',
  minProperties: 1,
  properties: {
    command: commandSchema,
    cpuLimit: cpuLimitSchema,
    memoryLimitMiB: memoryLimitSchema,
    network: {
      type: 'object',
      properties: { interface: containerBridgeSchema },
      additionalProperties: false,
    },
    folders: { type: 'array', items: folderSchema },
    stopGraceSeconds: { type: 'integer', minimum: 1 },
    keepRuns: { type: 'integer', minimum: 1 },
    iconId: iconIdSchema,
    envPatch: openOnPurpose({ type: 'object', additionalProperties: envPatchEntrySchema }),
  },
  additionalProperties: false,
};

const imageUpdateBodySchema = {
  type: 'object',
  nullable: true,
  properties: { image: imageRefSchema },
  additionalProperties: false,
};

/** A start's env: each name to its value. */
const startEnvSchema = openOnPurpose({ type: 'object', additionalProperties: { type: 'string' } });

const startBodySchema = {
  type: 'object',
  nullable: true,
  properties: {
    label: { type: 'string', maxLength: LABEL_MAX_CHARS },
    env: startEnvSchema,
  },
  additionalProperties: false,
};

/** A multipart start's text parts, checked as the JSON body's schema checks them. */
function startFromParts(fields) {
  const { label } = fields;
  if (label != null && label.length > LABEL_MAX_CHARS) {
    throw createAppError('VALIDATION_FAILED', `label must NOT have more than ${LABEL_MAX_CHARS} characters`);
  }
  if (fields.env == null) return { label, env: undefined };
  let env;
  try {
    env = JSON.parse(fields.env);
  } catch (err) {
    throw createAppError('VALIDATION_FAILED', 'env must be a JSON object, as text', err.message);
  }
  if (env === null || typeof env !== 'object' || Array.isArray(env) || Object.values(env).some((v) => typeof v !== 'string')) {
    throw createAppError('VALIDATION_FAILED', 'env must be a JSON object of names to text values');
  }
  return { label, env };
}

const nullableString = { type: ['string', 'null'] };
const nullableInteger = { type: ['integer', 'null'] };

const lastRunSchema = {
  type: ['object', 'null'],
  properties: {
    name: { type: 'string' },
    label: nullableString,
    state: { type: 'string' },
    outcome: nullableString,
    exitCode: nullableInteger,
    startedAt: { type: 'string' },
    endedAt: nullableString,
  },
  additionalProperties: false,
};

/** A broken runner's row has `name`, `type`, `state` and `error` alone; any other has neither of the last two. */
const runnerListItemSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    type: { type: 'string' },
    state: { type: 'string' },
    error: { type: 'string' },
    image: { type: 'string' },
    iconId: nullableString,
    runsOn: { type: 'integer' },
    lastRun: lastRunSchema,
  },
  additionalProperties: false,
};

const maskedEnvEntrySchema = {
  type: 'object',
  properties: { value: nullableString, secret: { type: 'boolean' }, isSet: { type: 'boolean' } },
  additionalProperties: false,
};

const runnerDetailSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    image: { type: 'string' },
    imageDigest: nullableString,
    command: commandSchema,
    env: openOnPurpose({ type: 'object', additionalProperties: maskedEnvEntrySchema }),
    cpuLimit: { type: ['number', 'null'] },
    memoryLimitMiB: nullableInteger,
    network: { type: 'object', properties: { interface: nullableString }, additionalProperties: false },
    folders: { type: 'array', items: folderSchema },
    stopGraceSeconds: { type: 'integer' },
    keepRuns: { type: 'integer' },
    iconId: nullableString,
    createdAt: { type: 'string' },
    runs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ...lastRunSchema.properties, stopRequestedAt: nullableString, ip: nullableString,
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

/** A run's record (RUNNERS.md, A run), with its runner and its log's size. */
const runRecordSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    runner: { type: 'string' },
    label: nullableString,
    state: { type: 'string' },
    outcome: nullableString,
    exitCode: nullableInteger,
    error: {
      type: ['object', 'null'],
      properties: { error: { type: 'string' }, detail: { type: 'string' } },
      additionalProperties: false,
    },
    startedAt: { type: 'string' },
    endedAt: nullableString,
    stopRequestedAt: nullableString,
    image: { type: 'string' },
    imageDigest: nullableString,
    command: commandSchema,
    cpuLimit: { type: ['number', 'null'] },
    memoryLimitMiB: nullableInteger,
    stopGraceSeconds: { type: 'integer' },
    folders: {
      type: 'array',
      items: { ...folderSchema, properties: { ...folderSchema.properties, fetchedAt: nullableString } },
    },
    env: startEnvSchema,
    input: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'sizeBytes'],
        properties: { name: { type: 'string' }, sizeBytes: { type: 'integer' } },
        additionalProperties: false,
      },
    },
    network: {
      type: 'object',
      properties: { interface: nullableString, mac: nullableString, ip: nullableString, ip6: nullableString },
      additionalProperties: false,
    },
    mdnsHostname: nullableString,
    usage: {
      type: ['object', 'null'],
      properties: { cpuSeconds: { type: 'number' }, memoryPeakBytes: { type: 'integer' }, oomKills: { type: 'integer' } },
      additionalProperties: false,
    },
    logSizeBytes: { type: 'integer' },
  },
  additionalProperties: false,
};

const runNameAnswerSchema = {
  type: 'object',
  required: ['name'],
  properties: { name: { type: 'string' } },
  additionalProperties: false,
};

/* ── Routes ───────────────────────────────────────────────────────────── */

export default async function runnerRoutes(fastify) {
  fastify.get('/runners', {
    config: { auth: 'read' },
    schema: { response: { 200: { type: 'array', items: runnerListItemSchema } } },
    handler: async () => listRunners(),
  });

  // A job, the image pull included; the name, the folders and the env are
  // checked first and answered at once.
  fastify.post('/runners', {
    config: { auth: 'agent', agentRefuses: ['network'] },
    schema: { body: createBodySchema, response: { 202: jobAckSchema } },
    handler: async (request, reply) => reply.code(202).send(await startRunnerCreateJob({ body: request.body, log: request.log })),
  });

  fastify.get('/runners/:name', {
    config: { auth: 'read' },
    schema: { params: nameParams, response: { 200: runnerDetailSchema } },
    handler: async (request) => getRunnerDetail(request.params.name),
  });

  // 201 once the run is named and its record written; what follows is in
  // the record, never an error of this request. JSON for a start with no
  // input; multipart (label, env, then the file parts, each named for where
  // it goes) for one with an input, every part checked as it arrives.
  fastify.post('/runners/:name/runs', {
    config: { auth: 'agent' },
    schema: { params: nameParams, body: startBodySchema, response: { 201: runNameAnswerSchema } },
    handler: async (request, reply) => {
      const { name } = request.params;
      if (!request.isMultipart()) {
        const { label, env } = request.body ?? {};
        return reply.code(201).send(await startRunnerRun({ name, label, env }));
      }
      const bodyWatch = watchRequestBody(request);
      try {
        const answer = await startRunnerRun({
          name,
          receive: async (takeFile) => {
            const fields = await readFieldsThenFiles(request, { fieldNames: ['label', 'env'], maxFiles: INPUT_MAX_PARTS, takeFile });
            bodyWatch.stop();
            return startFromParts(fields);
          },
        });
        return reply.code(201).send(answer);
      } finally {
        bodyWatch.stop();
      }
    },
  });

  // The settings given change; a run that is on keeps what it started with.
  fastify.patch('/runners/:name', {
    config: { auth: 'agent', agentRefuses: ['network'] },
    schema: { params: nameParams, body: patchBodySchema, response: { 204: noContentSchema } },
    handler: async (request, reply) => {
      await editRunner({ name: request.params.name, changes: request.body });
      return reply.code(204).send();
    },
  });

  // A job: the image pulled again, or another one; the runner then names it.
  fastify.post('/runners/:name/image-update', {
    config: { auth: 'agent' },
    schema: { params: nameParams, body: imageUpdateBodySchema, response: { 202: jobAckSchema } },
    handler: async (request, reply) => reply.code(202).send(await startRunnerImageUpdateJob({
      name: request.params.name, image: request.body?.image, log: request.log,
    })),
  });

  // A job: the runs that are on are killed, then everything of the runner goes.
  fastify.delete('/runners/:name', {
    config: { auth: 'admin' },
    schema: { params: nameParams, response: { 202: jobAckSchema } },
    handler: async (request, reply) => reply.code(202).send(await startRunnerDeleteJob({ name: request.params.name, log: request.log })),
  });

  // Answered once the signal is sent; the end is in the run's record.
  for (const [action, kill] of [['stop', false], ['kill', true]]) {
    fastify.post(`/runners/:name/runs/:run/${action}`, {
      config: { auth: 'agent' },
      schema: { params: runParams, response: { 204: noContentSchema } },
      handler: async (request, reply) => {
        await stopRunnerRun({ name: request.params.name, run: request.params.run, kill });
        return reply.code(204).send();
      },
    });
  }

  fastify.get('/runners/:name/runs/:run', {
    config: { auth: 'read' },
    schema: { params: runParams, response: { 200: runRecordSchema } },
    handler: async (request) => getRunDetail(request.params.name, request.params.run),
  });

  // The last 500 complete lines, then each new one, then `end` once the run
  // has ended and its last line is out; the server then ends the response.
  fastify.get('/runners/:name/runs/:run/logs', {
    config: { auth: 'read', answers: 'sse' },
    schema: { params: runParams },
    handler: async (request, reply) => {
      const { name, run } = request.params;
      await getRunDetail(name, run);
      setupSSE(reply);
      let history;
      try {
        history = await readRunLogHistory(name, run);
      } catch (err) {
        writeSSEError(reply.raw, err);
        reply.raw.end();
        return;
      }
      reply.raw.write(`data: ${JSON.stringify({ type: 'history', lines: history.lines })}\n\n`);
      const handle = followRunLog(name, run, history.offset, {
        onLine: (line) => {
          try {
            reply.raw.write(`data: ${JSON.stringify({ type: 'line', line })}\n\n`);
          } catch { /* the client disconnected: onSSEClose stops the follow */ }
        },
        onEnd: ({ outcome, exitCode }) => {
          try {
            reply.raw.write(`data: ${JSON.stringify({ type: 'end', outcome, exitCode })}\n\n`);
            reply.raw.end();
          } catch { /* the client disconnected: nothing is left to send */ }
        },
        onBroken: (err) => {
          writeSSEError(reply.raw, err);
          reply.raw.end();
        },
      });
      onSSEClose(reply, () => handle.stop());
    },
  });

  // The run's figures, a container's with the same interval; the stream ends with the run.
  fastify.get('/runners/:name/runs/:run/stats', {
    config: { auth: 'read', answers: 'sse' },
    schema: {
      params: runParams,
      querystring: {
        type: 'object',
        properties: { intervalMs: { type: 'integer', minimum: 2000, maximum: 60000, default: 3000 } },
        additionalProperties: false,
      },
    },
    handler: async (request, reply) => {
      const { name, run } = request.params;
      await getRunDetail(name, run);
      setupSSE(reply);
      let ended = false;
      let timer = null;
      const end = () => {
        ended = true;
        clearInterval(timer);
        reply.raw.end();
      };
      const send = async () => {
        let stats;
        try {
          stats = await sampleRunStats(name, run);
        } catch (err) {
          if (ended) return;
          writeSSEError(reply.raw, err);
          // A run removed by its retention, its runner deleted, or a record that broke: nothing is left to follow.
          if (err?.code === 'RUNNER_RUN_NOT_FOUND' || err?.code === 'RUNNER_NOT_FOUND' || isRecordUnreadable(err)) end();
          return;
        }
        if (ended) return;
        reply.raw.write(`data: ${JSON.stringify(stats)}\n\n`);
        if (stats.state === 'ended') end();
      };
      await send();
      if (!ended) timer = setInterval(send, request.query.intervalMs);
      onSSEClose(reply, () => {
        ended = true;
        clearInterval(timer);
      });
    },
  });

  fastify.get('/runners/:name/runs/:run/log', {
    config: { auth: 'read', answers: 'download' },
    schema: { params: runParams },
    handler: async (request, reply) => {
      const { name, run } = request.params;
      await getRunDetail(name, run);
      const filename = encodeURIComponent(`${name}-${run}.log`);
      reply
        .header('Content-Type', 'text/plain; charset=utf-8')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
      return reply.send(runLogReadStream(name, run));
    },
  });

  // Made as it is sent; the folder's fetchedAt is set once all of it was: an
  // archive that failed never ends, though the error's answer finishes. No
  // HEAD: it would send nothing, and count as a fetch.
  fastify.get('/runners/:name/runs/:run/output/:folder', {
    config: { auth: 'agent', answers: 'download' },
    exposeHeadRoute: false,
    schema: { params: outputParams },
    handler: async (request, reply) => {
      const { name, run, folder } = request.params;
      const { stream, markFetched } = await openRunFolder(name, run, folder);
      reply.raw.once('finish', () => {
        if (!stream.readableEnded) return;
        markFetched().catch((err) => request.log.warn({ err: err?.message || err, runner: name, run, folder }, '[runners] recording that a folder was fetched failed'));
      });
      stream.once('error', (err) => request.log.warn({ err: err?.message || err, runner: name, run, folder }, '[runners] sending a folder failed'));
      const filename = encodeURIComponent(`${name}-${run}-${folder}.tar.gz`);
      reply
        .header('Content-Type', 'application/gzip')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
      return reply.send(stream);
    },
  });

  // One file, by its path in the folder; it records no fetch.
  fastify.get('/runners/:name/runs/:run/output/:folder/*', {
    config: { auth: 'agent', answers: 'download' },
    schema: { params: outputFileParams },
    handler: async (request, reply) => {
      const { name, run, folder, '*': filePath } = request.params;
      const { stream, size, fileName } = await openRunFile(name, run, folder, filePath);
      reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Length', size)
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      return reply.send(stream);
    },
  });
}
