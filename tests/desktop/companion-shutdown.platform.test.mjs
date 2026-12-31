import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildNativeCompanion } from '../support/native-companion.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// This regression must remain safe to run in an ordinary check: no visible UI or system alerts.
const exec = promisify(execFile);
let directory;
let binary;

// A cold module cache must not consume the timeout for the network assertions.
test.before(
  async (t) => {
    if (process.platform !== 'darwin') return;
    directory = await mkdtemp(join(tmpdir(), 'hh-companion-shutdown-'));
    binary = await buildNativeCompanion({
      directory,
      name: 'CompanionShutdown',
      identifier: 'dev.hh.companion-shutdown-test',
      source: 'tests/desktop/native-companion-shutdown.swift',
      signal: t.signal,
    });
  },
  { timeout: 120000 },
);
test.after(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

test(
  'the companion rejects a stale read across reconnect and stops refreshing after shutdown without showing UI',
  { skip: process.platform !== 'darwin', timeout: 60000 },
  async (t) => {
    const require = createRequire(new URL('../../packages/gateway/package.json', import.meta.url));
    const { WebSocketServer } = require('ws');
    let count = 0;
    let invalidated = false;
    let held;
    const item = (key) => ({
      key,
      kind: 'result',
      conversationId: 'test-chat',
      title: 'Shutdown test',
      summary: 'Synthetic input',
      createdAt: new Date().toISOString(),
      requiresAction: false,
      systemNotification: false,
    });
    const snapshot = (phase) =>
      JSON.stringify({
        cursor: 'phase-' + phase,
        runningCount: 1,
        queuedCount: 1,
        activeWork: [{ id: 'work', title: 'Shutdown test' }],
        items: [
          item('first'),
          ...(phase === 2 ? [item('stale')] : []),
          ...(phase === 3 || phase === 4 ? [item('gap')] : []),
          ...(phase === 4 ? [item('fresh')] : []),
        ],
      });
    const attempts = [];
    const server = createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/auth/session')
        res.end(
          JSON.stringify({
            account: { tenantId: 'test', accountId: 'test' },
            agent: { agentId: 'first', name: 'Test' },
          }),
        );
      else if (req.url === '/v1/chat/conversations/main') res.end('{"conversationId":"main"}');
      else if (req.url === '/v1/chat/conversations/main/messages?response=receipt') {
        let body = '';
        for await (const chunk of req) body += chunk;
        attempts.push(JSON.parse(body));
        const status = [
          'unknown',
          'unknown',
          undefined,
          'accepted',
          'accepted',
          'accepted',
          'unknown',
          'accepted',
        ][attempts.length - 1];
        res.end(
          JSON.stringify({ messageId: 'stored', steering: { runId: 'run', receipt: { status } } }),
        );
      } else if (req.url === '/v1/runtime-profiles/quotas') {
        res.end(
          JSON.stringify([
            { profileId: 'local', kind: 'codex', limits: [{ remainingPercent: 0 }] },
          ]),
        );
      } else if (req.url === '/v1/notifications') {
        count++;
        if (count === 2) {
          // The old HTTP response is held across a real socket loss, before its replacement read.
          held = res;
          for (const socket of sockets.clients) socket.terminate();
        } else if (count === 6) held = res;
        else res.end(snapshot(count));
      } else if (req.url === '/test/stale') {
        held.end(snapshot(2));
        held = undefined;
        res.end('{}');
      } else if (req.url === '/test/invalidate') {
        invalidated = true;
        for (const socket of sockets.clients)
          socket.send(
            JSON.stringify({ type: 'invalidate', cursor: 'later', conversationIds: ['test-chat'] }),
          );
        res.end('{}');
      } else if (req.url === '/test/release') {
        held?.end(snapshot(1));
        res.end('{}');
      } else if (req.url === '/test/status')
        res.end(JSON.stringify({ waiting: Boolean(held), notificationRequests: count }));
      else {
        res.writeHead(404);
        res.end('{}');
      }
    });
    const sockets = new WebSocketServer({ server });
    sockets.on('connection', (socket) =>
      socket.on('message', (raw) => {
        const input = JSON.parse(raw.toString());
        if (input.type === 'auth') {
          socket.send(
            JSON.stringify({
              type: 'ready',
              protocolVersion: 1,
              accountId: 'test',
              agentId: input.agentId,
            }),
          );
          // As in Gateway, immediately invalidate the snapshot after subscribing.
          if (input.cursor === 'phase-1' || input.cursor === 'phase-3' || invalidated) {
            for (let i = 0; i < 4; i++)
              socket.send(
                JSON.stringify({ type: 'invalidate', cursor: 'later', conversationIds: [] }),
              );
          }
        }
      }),
    );
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      held?.end(snapshot(1));
      for (const socket of sockets.clients) socket.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => sockets.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    });
    const result = await exec(binary, ['http://127.0.0.1:' + server.address().port, directory], {
      signal: t.signal,
      env: { ...process.env, HOME: directory, CFFIXED_USER_HOME: directory },
    });
    assert.match(result.stdout, /native companion shutdown passed/);
    assert.deepEqual(
      attempts.map(({ text }) => text),
      ['A', 'B', 'A', 'B', 'A', 'A', 'C', 'C'],
    );
    const ids = attempts.map(({ clientMessageId }) => clientMessageId);
    assert.ok(ids.every(Boolean));
    assert.equal(ids[0], ids[2]);
    assert.equal(ids[0], ids[4]);
    assert.equal(ids[1], ids[3]);
    assert.equal(
      new Set(ids).size,
      5,
      'confirmation and identity reset release only their retry IDs',
    );
    assert.equal(
      count,
      6,
      'a closed companion must not resume notifications after an identity callback',
    );
  },
);
