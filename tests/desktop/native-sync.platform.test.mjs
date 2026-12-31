import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const desktopRequire = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { WebSocket, WebSocketServer } = desktopRequire('ws');

async function upstream(t) {
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  const auth = [];
  sockets.on('connection', (socket) => {
    socket.on('error', () => {});
    socket.on('message', (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === 'ping') {
        socket.send('{"type":"pong"}');
        return;
      }
      auth.push(frame);
      socket.send(
        JSON.stringify({
          type: 'ready',
          protocolVersion: 1,
          accountId: frame.token === 'native-other-token' ? 'bob' : 'alice',
          agentId: frame.agentId,
        }),
      );
      if (frame.cursor) {
        socket.send(JSON.stringify({ type: 'caught_up', cursor: frame.agentId + ':2' }));
      } else
        socket.send(
          JSON.stringify({
            type: 'snapshot',
            snapshot: { cursor: frame.agentId + ':1', conversations: [], messages: [], turns: [] },
          }),
        );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await new Promise((r) => sockets.close(r));
    await new Promise((r) => server.close(r));
  });
  return { auth, url: 'http://127.0.0.1:' + server.address().port };
}

test(
  'Swift URLSession really authenticates, resumes a cursor and replaces account/Agent connections',
  { skip: process.platform !== 'darwin', timeout: 60000 },
  async (t) => {
    const remote = await upstream(t);
    const directory = await mkdtemp(join(tmpdir(), 'hh-native-sync-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const run = promisify(execFile);
    const binary = join(directory, 'sync-check');
    await run(
      'xcrun',
      [
        'swiftc',
        'apps/desktop/native/DesktopSync.swift',
        'tests/desktop/native-desktop-sync.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );
    const result = await run(binary, [remote.url.replace(/^http/, 'ws') + '/v1/sync']);
    assert.match(result.stdout, /native WS auth, ping, cursor resume and scope cleanup passed/);
    assert.deepEqual(remote.auth, [
      { type: 'auth', token: 'native-test-token', agentId: 'agent-a', mode: 'invalidate' },
      {
        type: 'auth',
        token: 'native-test-token',
        agentId: 'agent-a',
        cursor: 'agent-a:1',
        mode: 'invalidate',
      },
      { type: 'auth', token: 'native-other-token', agentId: 'agent-b', mode: 'invalidate' },
    ]);
  },
);

test(
  'Gateway edits retain agent binding, isolate same-host profiles and roll back failed switches',
  { skip: process.platform !== 'darwin', timeout: 60000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-native-gateways-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const run = promisify(execFile);
    const binary = join(directory, 'gateway-check');
    await run(
      'xcrun',
      [
        'swiftc',
        'apps/desktop/native/DesktopIdentity.swift',
        'apps/desktop/native/DesktopSync.swift',
        'apps/desktop/native/DesktopGateways.swift',
        'tests/desktop/native-gateways.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );
    // A streaming peer can keep an idle timeout alive without completing its response.
    const server = createServer((_, response) => {
      response.write(Buffer.alloc(65537, 32));
      const interval = setInterval(() => response.write(' '), 250);
      response.on('close', () => clearInterval(interval));
    });
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await run(binary, [directory, 'http://127.0.0.1:' + server.address().port], {
      signal: t.signal,
      timeout: 5000,
    });
  },
);
