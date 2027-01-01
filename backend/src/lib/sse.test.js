import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createAppError } from './appErrors.js';

// The ended sessions, which a stream's opening reads, are beside the config file:
// set its path before the module loads.
const dir = mkdtempSync(path.join(tmpdir(), 'wisp-sse-test-'));
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');
after(() => rmSync(dir, { recursive: true, force: true }));
const { closeAllSSE, setupSSE, writeSSEError } = await import('./sse.js');

/** A stand-in for the response stream: records what was written. */
function fakeResponse() {
  return {
    chunks: [],
    write(chunk) { this.chunks.push(chunk); },
  };
}

test('an error frame is the error body as one data: line, its cause redacted', () => {
  const raw = fakeResponse();
  writeSSEError(raw, createAppError('LOG_READ_FAILED', 'Failed to read run log for "x"', "EACCES: permission denied, open '/var/lib/wisp/x.log'"));
  assert.deepEqual(raw.chunks, [
    'data: {"error":"LOG_READ_FAILED","detail":"Failed to read run log for \\"x\\": EACCES: permission denied, open \'<path>\'"}\n\n',
  ]);
});

test('an error with no code is framed as INTERNAL_ERROR', () => {
  const raw = fakeResponse();
  writeSSEError(raw, new Error('cannot read /proc/x'));
  assert.deepEqual(raw.chunks, ['data: {"error":"INTERNAL_ERROR","detail":"cannot read <path>"}\n\n']);
});

/** An open stream whose client reads nothing, with more written to it than the connection takes. */
async function openFrozenStream(t) {
  const opened = Promise.withResolvers();
  const server = createServer((_req, res) => {
    setupSSE({ raw: res, request: {}, hijack() {} });
    res.write('x'.repeat(20_000_000));
    opened.resolve(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = connect(server.address().port, '127.0.0.1');
  client.pause();
  client.on('error', () => { /* the stream was cut under it */ });
  client.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
  t.after(async () => {
    client.destroy();
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  });
  return opened.promise;
}

const turn = () => new Promise((resolve) => { setImmediate(resolve); });

// An error nobody handles would end Wisp, and here fails the test.
test('closing every stream cuts one whose client stopped reading, and a later write to it harms nothing', async (t) => {
  const res = await openFrozenStream(t);
  const closed = once(res, 'close');
  closeAllSSE();
  for (let i = 0; i < 3; i += 1) res.write('data: late\n\n');
  await closed;
  assert.equal(res.writableFinished, false);
});

test('the keepalives after the end of a stream whose client stopped reading harm nothing', async (t) => {
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    const res = await openFrozenStream(t);
    res.end();
    for (let i = 0; i < 3; i += 1) {
      mock.timers.tick(25_000);
      await turn();
    }
    assert.equal(res.destroyed, false, 'the client still holds the stream');
  } finally {
    mock.timers.reset();
  }
});
