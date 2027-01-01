/*
 * ended-sessions.json's strict read, on a temporary config folder (WISP_CONFIG_PATH,
 * set before the module loads), as the start's check reports it. What a sign-out
 * does with the file is in routes/signOut.test.js.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-ended-sessions-test-'));
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');
after(() => rmSync(dir, { recursive: true, force: true }));

const { checkEndedSessions } = await import('./endedSessions.js');

// A file that was read is kept, and one that was refused is not, so the cases run in this order.
test('a file that is not what Wisp writes stops the check, naming it; one that is passes', () => {
  const write = (text) => writeFileSync(path.join(dir, 'ended-sessions.json'), text);
  write('{ not json');
  assert.throws(checkEndedSessions, /ended-sessions\.json: not JSON/);
  write(JSON.stringify({ sessions: [{ id: 'a' }] }));
  assert.throws(checkEndedSessions, /ended-sessions\.json: \/sessions\/0 must have required property 'expiresAt'/);
  write(JSON.stringify({ sessions: [{ id: 'a', expiresAt: 'tomorrow' }] }));
  assert.throws(checkEndedSessions, /ended-sessions\.json: \/sessions\/0\/expiresAt must match pattern/);
  write(JSON.stringify({ sessions: [{ id: 'a', expiresAt: '2027-01-08T10:00:00.000Z' }] }));
  checkEndedSessions();
});
