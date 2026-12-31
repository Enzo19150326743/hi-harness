import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { computerUseHeader, computerUseSources } from '../../scripts/build/macos-computer-use.mjs';

const desktop = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { WebSocketServer } = desktop('ws');
test(
  'macOS recovers its executor after a disconnect and releases the turn without device input',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-device-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const binary = join(directory, 'Check');
    const exec = promisify(execFile);
    await exec(
      'xcrun',
      [
        'swiftc',
        '-import-objc-header',
        computerUseHeader,
        ...computerUseSources,
        'apps/desktop/native/DesktopSync.swift',
        'apps/desktop/native/DesktopLanguage.swift',
        'apps/desktop/native/DesktopStorage.swift',
        'apps/desktop/native/DesktopEdition.swift',
        'apps/desktop/native/RuntimeLog.swift',
        'tests/desktop/native-computer-use.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    t.after(() => {
      for (const client of server.clients) client.terminate();
      server.close();
    });
    await once(server, 'listening');
    const check = exec(binary, ['http://127.0.0.1:' + server.address().port], {
      signal: t.signal,
      env: { ...process.env, HH_CUA_APPS: 'org.example.Card=12' },
    });
    let registrations = 0;
    const actions = [
      { type: 'status', prompt: true },
      { type: 'release' },
      { type: 'open', appId: 'org.example.Other' },
    ];
    const results = [];
    let auth;
    server.on('connection', (ws, request) => {
      ws.on('error', () => {});
      const send = (frame) => ws.send(JSON.stringify(frame));
      let id;
      ws.on('message', (raw) => {
        const frame = JSON.parse(raw.toString());
        assert.equal(request.url, '/v1/devices/executor');
        if (!id) {
          registrations++;
          auth = frame;
          send({ version: 1, type: 'ready' });
        } else {
          assert.equal(frame.id, id);
          results.push(frame.result);
          if (results.length === 1) return ws.terminate();
        }
        const action = actions.shift();
        if (!action) return check.child.stdin.end();
        id = randomUUID();
        send({ version: 1, id, action });
      });
    });
    await check;
    assert.equal(registrations, 2);
    assert.deepEqual(auth, {
      type: 'auth',
      version: 1,
      adapter: 'hi-cua',
      platform: 'macos',
      token: 'test-token',
      agentId: 'test-agent',
      name: auth.name,
    });
    assert.ok(auth.name.length > 0);
    assert.deepEqual(results, [
      { ok: false, error: 'invalid_action' },
      { ok: true },
      { ok: false, error: 'application_not_allowed' },
    ]);
  },
);
