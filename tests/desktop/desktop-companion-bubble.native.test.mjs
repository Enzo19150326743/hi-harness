import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundlePetFixture } from '../support/pet-fixture.mjs';

test(
  'native companion only speaks in background, opens and reads items, and isolates a PA switch',
  {
    skip: process.platform !== 'darwin' || process.env.HH_NATIVE_COMPANION_UI !== '1',
    timeout: 90000,
  },
  async (t) => {
    const { createServer } = await import('node:http');
    const { createRequire } = await import('node:module');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const require = createRequire(new URL('../../packages/gateway/package.json', import.meta.url));
    const { WebSocketServer } = require('ws');
    const requests = [];
    let phase = 0;
    let approved = false;
    const locale = process.env.HH_NATIVE_COMPANION_LOCALE === 'en' ? 'en' : 'zh-CN';
    const item = (key, action = false, conversationId = 'first-chat') => ({
      key,
      kind: action ? 'approval' : 'result',
      ...(key === 'second-approval' && { runId: 'r2', approvalId: 'a2' }),
      conversationId,
      title: 'fixture',
      summary: '外部原文 / R&D',
      ...(key === 'approval'
        ? { presentation: { source: 'side', conversationTitle: '团队 <Ops>', variant: 'approval' } }
        : {}),
      createdAt: '2026-11-04T10:00:00Z',
      requiresAction: action,
      systemNotification: key !== 'history',
    });
    const errors = (conversationId) =>
      phase >= 10
        ? ['failed', 'unknown'].map((kind) => ({
            ...item('dismiss-' + kind, true, conversationId),
            kind,
          }))
        : [];
    const server = createServer((req, res) => {
      requests.push({ path: req.url, agent: req.headers['x-agent-id'] });
      assert.equal(req.headers.authorization, 'Bearer companion-fixture-token');
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/auth/session')
        res.end(
          JSON.stringify({
            account: { tenantId: 't', accountId: 'alice' },
            agent: { agentId: req.headers['x-agent-id'], name: 'hi bot' },
          }),
        );
      else if (req.url === '/v1/runtime-profiles/quotas') {
        res.end(
          JSON.stringify([
            {
              profileId: 'local',
              kind: 'codex',
              limits: [
                { windowMinutes: 300, remainingPercent: 83 },
                { windowMinutes: 10080, remainingPercent: 12, resetsAt: 1893456000 },
              ],
            },
            { profileId: 'other', kind: 'claude-code', limits: [] },
          ]),
        );
      } else if (req.url === '/v1/chat/conversations/second-chat/approvals?runId=r2') {
        res.end(
          JSON.stringify({
            runId: 'r2',
            requests: [
              {
                id: 'a2',
                source: 'native',
                scope: 'run',
                continuation: 'same-run',
                kind: 'command',
                details: { command: 'pwd', cwd: '/tmp' },
              },
            ],
          }),
        );
      } else if (req.url === '/v1/chat/conversations/second-chat/approvals') {
        assert.equal(req.headers['x-agent-id'], 'second');
        assert.equal(req.method, 'POST');
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          assert.deepEqual(JSON.parse(body), { runId: 'r2', approvalId: 'a2', decision: 'allow' });
          assert.equal(approved, false);
          approved = true;
          res.end(JSON.stringify({ status: 'accepted' }));
        });
      } else if (req.url === '/v1/outputs/quick-output/claim')
        res.end(JSON.stringify({ deliveryId: 'quick-delivery' }));
      else if (req.url === '/v1/outputs/quick-output/receipt') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          assert.deepEqual(JSON.parse(body), { deliveryId: 'quick-delivery', state: 'accepted' });
          res.end('{}');
        });
      } else if (req.url === '/fixture/advance') {
        phase++;
        for (const socket of sockets.clients)
          socket.send(
            JSON.stringify({
              type: 'invalidate',
              cursor: 'phase-' + phase,
              conversationIds: ['first-chat'],
            }),
          );
        res.end('{}');
      } else
        res.end(
          JSON.stringify({
            cursor: 'fixture-cursor',
            runningCount: req.headers['x-agent-id'] === 'second' ? 0 : 1,
            queuedCount: 0,
            activeWork:
              req.headers['x-agent-id'] === 'second'
                ? []
                : [{ id: 'active-work', title: '整理周报', goalId: 'weekly' }],
            items:
              req.headers['x-agent-id'] === 'second'
                ? [
                    ...(approved ? [] : [item('second-approval', true, 'second-chat')]),
                    ...errors('second-chat'),
                    ...(phase >= 4 ? [item('second-fresh-approval', true, 'second-chat')] : []),
                    ...(phase >= 5 ? [item('second-next-approval', true, 'second-chat')] : []),
                    ...(phase >= 6
                      ? [
                          {
                            ...item('second-quick-result', false, 'second-chat'),
                            systemNotification: false,
                            outputRequestId: 'quick-output',
                            outputChannels: ['companion_bubble'],
                          },
                        ]
                      : []),
                    ...(phase >= 7 ? [item('second-later-result', false, 'second-chat')] : []),
                    ...(phase >= 9
                      ? [{ ...item('goal-b-new', false, 'goal-b-chat'), goalId: 'goal-b' }]
                      : []),
                    ...(phase >= 8
                      ? [
                          { ...item('goal-a-one', false, 'goal-a-chat'), goalId: 'goal-a' },
                          { ...item('goal-a-two', false, 'goal-a-chat'), goalId: 'goal-a' },
                          { ...item('goal-b-one', false, 'goal-b-chat'), goalId: 'goal-b' },
                          {
                            ...item('side-chat-result', false, 'side-chat'),
                            conversationPurpose: 'history',
                          },
                          {
                            ...item('goal-report', false, 'second-chat'),
                            messageId: 'report-message',
                          },
                        ]
                      : []),
                  ]
                : [
                    item('history'),
                    ...errors('first-chat'),
                    ...(phase >= 1 ? [item('fresh'), item('approval', true)] : []),
                    ...(phase >= 2 ? [item('result-a'), item('result-b')] : []),
                    ...(phase >= 3 ? [item('result-c'), item('another-approval', true)] : []),
                  ],
          }),
        );
    });
    const sockets = new WebSocketServer({ server });
    sockets.on('connection', (socket) =>
      socket.on('message', (raw) => {
        const input = JSON.parse(raw.toString());
        if (input.type !== 'auth') return;
        assert.equal(input.token, 'companion-fixture-token');
        assert.equal(input.mode, 'invalidate');
        socket.send(
          JSON.stringify({
            type: 'ready',
            protocolVersion: 1,
            accountId: 'alice',
            agentId: input.agentId,
          }),
        );
        if (input.agentId === 'first') {
          if (phase === 0) phase = 1;
          socket.send(
            JSON.stringify({ type: 'invalidate', cursor: 'next', conversationIds: ['first-chat'] }),
          );
        }
      }),
    );
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      for (const socket of sockets.clients) socket.terminate();
      await new Promise((resolve) => sockets.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    });
    const directory = await mkdtemp(join(tmpdir(), 'hh-companion-transport-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const app = join(directory, 'CompanionAcceptance.app');
    const binary = join(app, 'Contents/MacOS/CompanionAcceptance');
    await mkdir(join(app, 'Contents/MacOS'), { recursive: true });
    await bundlePetFixture(join(app, 'Contents/Resources/companion/default-pet'));
    await cp(
      'apps/desktop/public/hh-app-icon.png',
      join(app, 'Contents/Resources/HHStatusIcon.png'),
    );
    await writeFile(
      join(app, 'Contents/Info.plist'),
      '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.hh.companion-acceptance</string><key>CFBundleExecutable</key><string>CompanionAcceptance</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
    );
    const exec = promisify(execFile);
    await exec(
      'xcrun',
      [
        'swiftc',
        '-target',
        process.arch === 'arm64' ? 'arm64-apple-macos14.0' : 'x86_64-apple-macos14.0',
        ...[
          'DesktopLanguage',
          'DesktopStorage',
          'DesktopEdition',
          'RuntimeLog',
          'CompanionState',
          'CompanionUsage',
          'CompanionView',
          'CompanionSprite',
          'PetDefinition',
          'DesktopPets',
          'DesktopCompanion',
          'DesktopIdentity',
          'DesktopAccounts',
          'DesktopSync',
        ].map((file) => 'apps/desktop/native/' + file + '.swift'),
        'tests/desktop/native-companion-transport.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );
    await exec('codesign', ['--force', '--sign', '-', app]);
    const result = await exec(
      binary,
      ['http://127.0.0.1:' + server.address().port, directory, locale],
      {
        signal: t.signal,
      },
    );
    assert.match(result.stdout, /native companion transport passed/);
    assert.equal(
      requests.filter((r) => r.path === '/v1/outputs/quick-output/claim' && r.agent === 'second')
        .length,
      1,
    );
    assert.equal(
      requests.filter((r) => r.path === '/v1/outputs/quick-output/receipt' && r.agent === 'second')
        .length,
      1,
    );
    assert.ok(requests.some((r) => r.path === '/v1/notifications' && r.agent === 'second'));
    assert.ok(approved);
    assert.deepEqual(
      requests.filter((r) => r.path === '/v1/runtime-profiles/quotas').map((r) => r.agent),
      ['second', 'second'],
    );
    // Includes conversation reads and restoring dismissed errors across identity switches.
    assert.ok(
      requests.filter((r) => r.path === '/v1/notifications').length <= 20,
      'native refresh must coalesce changes instead of polling',
    );
  },
);
