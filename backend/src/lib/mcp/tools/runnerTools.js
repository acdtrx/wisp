/**
 * Runner tools (docs/specs/MCP.md): a runner and its runs read with a `read`
 * token; a run started and stopped with an `agent` one, at once, with no job
 * — the run's record tells what follows. A tool call carries no file, so a
 * run started here has its folders empty.
 */
import { getRunDetail, getRunnerDetail, readRunLogTail } from '../../runners/index.js';
import { startRunnerRun, stopRunnerRun } from '../../runnerOperations.js';
import { openOnPurpose } from '../../schemaValidation.js';
import { runNameSchema, runnerNameSchema } from '../../validation.js';

const LOG_LINES_DEFAULT = 100;
const LOG_LINES_MAX = 1000;

/* The arguments have passed the tool's inputSchema (lib/mcp/mcpServer.js). */
const runnerArgument = { ...runnerNameSchema, description: 'Runner name' };
const runArgument = { ...runNameSchema, description: 'Run name, as get_runner lists it (brave-otter)' };

export const runnerTools = [
  {
    name: 'get_runner',
    title: 'Runner detail',
    description:
      'One runner — an image run on demand, to its end, any number of times: its settings (image, ' +
      'command, env with secret values masked, limits, folders, keepRuns), the digest the host holds ' +
      'for its image, and every run it holds, newest first, with each one\'s state, outcome, exit code ' +
      'and LAN IP.',
    inputSchema: {
      type: 'object',
      properties: { name: runnerArgument },
      required: ['name'],
      additionalProperties: false,
    },
    scope: 'read',
    handler: async ({ name }) => getRunnerDetail(name),
  },
  {
    name: 'get_run',
    title: 'Run record',
    description:
      'One run\'s record: its state (starting, running, ended) and outcome (exited, stopped, killed, ' +
      'failed, interrupted), exit code, the error of a start that failed, its times, the image and ' +
      'digest it started from, the settings and env it ran with, its MAC and LAN IP (while it is on, ' +
      'the address is the run\'s only), its mDNS name, and what it used.',
    inputSchema: {
      type: 'object',
      properties: { runner: runnerArgument, run: runArgument },
      required: ['runner', 'run'],
      additionalProperties: false,
    },
    scope: 'read',
    handler: async ({ runner, run }) => getRunDetail(runner, run),
  },
  {
    name: 'get_run_logs',
    title: 'Run logs',
    description: 'Tail of a run\'s log, its standard output and error, while it is on or after it ended.',
    inputSchema: {
      type: 'object',
      properties: {
        runner: runnerArgument,
        run: runArgument,
        lines: {
          type: 'integer',
          minimum: 1,
          maximum: LOG_LINES_MAX,
          default: LOG_LINES_DEFAULT,
          description: `How many trailing lines to return (default ${LOG_LINES_DEFAULT})`,
        },
      },
      required: ['runner', 'run'],
      additionalProperties: false,
    },
    scope: 'read',
    handler: async ({ runner, run, lines }) => {
      await getRunDetail(runner, run);
      return { lines: await readRunLogTail(runner, run, lines ?? LOG_LINES_DEFAULT) };
    },
  },
  {
    name: 'start_run',
    title: 'Start a run',
    description:
      'Start a run of a runner: returns { name }, the run\'s name, at once (no job). get_run then tells ' +
      'its state, its address and how it ended. env adds names and values over the runner\'s for this ' +
      'run, and is kept in the run\'s record, so a secret belongs in the runner\'s env; label is a line ' +
      'of text kept with the run, which the run does not see. The run\'s folders start empty: a run ' +
      'with an input is started with the wisp CLI or the REST API.',
    inputSchema: {
      type: 'object',
      properties: {
        runner: runnerArgument,
        label: { type: 'string', maxLength: 200, description: 'A line of text kept with the run' },
        env: openOnPurpose({
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Env for this run, { KEY: "value" }, over the runner\'s',
        }),
      },
      required: ['runner'],
      additionalProperties: false,
    },
    scope: 'agent',
    handler: async ({ runner, label, env }) => startRunnerRun({ name: runner, label, env }),
  },
  {
    name: 'stop_run',
    title: 'Stop a run',
    description:
      'Ask a run to stop: SIGTERM, then SIGKILL once the runner\'s stop grace has passed; kill: true ' +
      'sends SIGKILL now. Returns { name } at once; get_run tells when it has ended, and how.',
    inputSchema: {
      type: 'object',
      properties: {
        runner: runnerArgument,
        run: runArgument,
        kill: { type: 'boolean', description: 'Kill the run now instead of asking it to stop' },
      },
      required: ['runner', 'run'],
      additionalProperties: false,
    },
    scope: 'agent',
    handler: async ({ runner, run, kill }) => {
      await stopRunnerRun({ name: runner, run, kill: kill === true });
      return { name: run };
    },
  },
];
