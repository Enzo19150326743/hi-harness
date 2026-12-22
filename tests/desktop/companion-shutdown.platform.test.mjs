import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// This regression must remain safe to run in an ordinary check: no visible UI or system alerts.
test(
  'closing the companion cancels an in-flight refresh and rejects later callbacks without showing test UI',
  { skip: process.platform !== 'darwin', timeout: 60000 },
  async (t) => {
    const require = createRequire(new URL('../../packages/gateway/package.json', import.meta.url));
    const { WebSocketServer } = require('ws');
    const directory = await mkdtemp(join(tmpdir(), 'hh-companion-shutdown-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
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
        items: [item('first'), ...(phase ? [item('late')] : [])],
      });
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/auth/session')
        res.end(
          JSON.stringify({
            account: { tenantId: 'test', accountId: 'test' },
            agent: { agentId: 'first', name: 'Test' },
          }),
        );
      else if (req.url === '/v1/runtime-profiles/quotas') {
        res.end(
          JSON.stringify([
            { profileId: 'local', kind: 'codex', limits: [{ remainingPercent: 0 }] },
          ]),
        );
      } else if (req.url === '/v1/notifications') {
        count++;
        if (count === 1) res.end(snapshot(0));
        else held = res;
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
          if (invalidated)
            socket.send(
              JSON.stringify({
                type: 'invalidate',
                cursor: 'later',
                conversationIds: ['test-chat'],
              }),
            );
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
    const app = join(directory, 'CompanionShutdown.app');
    const binary = join(app, 'Contents/MacOS/CompanionShutdown');
    await mkdir(join(app, 'Contents/MacOS'), { recursive: true });
    await writeFile(
      join(app, 'Contents/Info.plist'),
      '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.hh.companion-shutdown-test</string><key>CFBundleExecutable</key><string>CompanionShutdown</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
    );
    const exec = promisify(execFile);
    await exec(
      'xcrun',
      [
        'swiftc',
        '-target',
        process.arch === 'arm64' ? 'arm64-apple-macos14.0' : 'x86_64-apple-macos14.0',
        ...[
          'CompanionState',
          'CompanionUsage',
          'CompanionView',
          'DesktopLanguage',
          'DesktopStorage',
          'DesktopEdition',
          'RuntimeLog',
          'CompanionSprite',
          'PetDefinition',
          'DesktopPets',
          'DesktopCompanion',
          'DesktopIdentity',
          'DesktopAccounts',
          'DesktopSync',
        ].map((file) => 'apps/desktop/native/' + file + '.swift'),
        'tests/desktop/native-companion-shutdown.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );
    await exec('codesign', ['--force', '--sign', '-', app], { signal: t.signal });
    const result = await exec(binary, ['http://127.0.0.1:' + server.address().port, directory], {
      signal: t.signal,
    });
    assert.match(result.stdout, /native companion shutdown passed/);
    assert.equal(
      count,
      2,
      'a closed companion must not resume notifications after an identity callback',
    );
  },
);
