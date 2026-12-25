/*
 * The runner tools through the MCP server (docs/specs/MCP.md), with the
 * runner operations and views mocked (node --test
 * --experimental-test-module-mocks): a read token reads and cannot start or
 * stop; an agent token starts and stops, and gets the names back.
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
mock.module(new URL('../../runnerOperations.js', import.meta.url).href, {
  exports: {
    startRunnerRun: async (args) => { calls.push(['start', args]); return { name: 'brave-otter' }; },
    stopRunnerRun: async (args) => { calls.push(['stop', args]); },
  },
});
mock.module(new URL('../../runners/index.js', import.meta.url).href, {
  exports: {
    getRunnerDetail: async (name) => ({ name, env: { TOKEN: { value: null, secret: true, isSet: true } }, runs: [] }),
    getRunDetail: async (runner, run) => ({ name: run, runner, state: 'ended', outcome: 'exited', exitCode: 0 }),
    readRunLogTail: async (runner, run, lines) => Array.from({ length: lines }, (_, i) => `line ${i}`),
    listRunnersForOverview: async () => [],
    countRunsOn: () => 0,
    readRunnerImageUsers: async () => () => [],
    subscribeRunnerImageChange: () => () => {},
  },
});

const { handleMcpMessage } = await import('../mcpServer.js');

const call = async (scope, name, args) => (await handleMcpMessage(
  { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  { scope },
)).body.result;

test('a read token reads a runner, a run and its log, and its list has no start_run or stop_run', async () => {
  assert.deepEqual((await call('read', 'get_runner', { name: 'build' })).structuredContent.env.TOKEN, { value: null, secret: true, isSet: true });
  assert.equal((await call('read', 'get_run', { runner: 'build', run: 'brave-otter' })).structuredContent.outcome, 'exited');
  assert.equal((await call('read', 'get_run_logs', { runner: 'build', run: 'brave-otter', lines: 3 })).structuredContent.lines.length, 3);
  const { tools } = (await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { scope: 'read' })).body.result;
  const names = tools.map((t) => t.name);
  assert.ok(names.includes('get_runner') && names.includes('get_run') && names.includes('get_run_logs'));
  assert.ok(!names.includes('start_run') && !names.includes('stop_run'));
});

test('with a read token start_run and stop_run fail SCOPE_INSUFFICIENT; an agent token starts and stops', async () => {
  for (const [name, args] of [['start_run', { runner: 'build' }], ['stop_run', { runner: 'build', run: 'brave-otter' }]]) {
    const refused = await call('read', name, args);
    assert.equal(refused.isError, true);
    assert.equal(refused.structuredContent.error, 'SCOPE_INSUFFICIENT');
  }
  assert.equal(calls.length, 0);
  assert.deepEqual((await call('agent', 'start_run', { runner: 'build', label: 'x', env: { A: 'b' } })).structuredContent, { name: 'brave-otter' });
  assert.deepEqual(calls.at(-1), ['start', { name: 'build', label: 'x', env: { A: 'b' } }]);
  assert.deepEqual((await call('agent', 'stop_run', { runner: 'build', run: 'brave-otter', kill: true })).structuredContent, { name: 'brave-otter' });
  assert.deepEqual(calls.at(-1), ['stop', { name: 'build', run: 'brave-otter', kill: true }]);
  const bad = await call('agent', 'start_run', { runner: 'build', env: { A: 1 } });
  assert.equal(bad.isError, true);
});
