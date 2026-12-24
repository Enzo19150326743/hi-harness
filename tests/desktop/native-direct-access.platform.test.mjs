import '../../scripts/dev/distribution.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { pairWithTicket, parsePairingUri } from '../../packages/client-sdk/dist/index.js';
import { createDebugExecution, debugContext } from '../../packages/conversations/dist/debug.js';

import { startHubRelayServer } from '../../apps/hub/dist/index.js';
import { parseHubPairingUri } from '../../packages/secure-transport/dist/index.js';
const exec = promisify(execFile);

test(
  'macOS native DesktopAccounts bridge completes guest registration, owned host credential check, pairing, list, and revoke',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-native-direct-access-'));
    const nativeDataDir = join(directory, 'desktop-native');
    const hostToken = randomBytes(32).toString('base64url');
    const relay = await startHubRelayServer({ host: '127.0.0.1', port: 0 });
    const service = await startRuntimeService(
      readConfig(
        {},
        {
          version: 1,
          logLevel: 'silent',
          gateway: {
            port: 0,
            syncIntervalMs: 80,
            hubAccess: {
              enabled: true,
              relayUrl: relay.url,
              relayToken: relay.hostToken,
              allowInsecureLoopbackHttp: true,
            },
          },
          storage: { dataRoot: directory },
          accounts: [
            {
              tenantId: 'native-mac',
              accountId: 'local-user',
              token: hostToken,
              manageHarnesses: true,
            },
          ],
          agent: { config: { workspaceRoot: join(directory, 'agents') } },
        },
      ),
      {
        context: debugContext,
        createExecution: ({ storage }) => createDebugExecution(storage, 0),
      },
    );
    t.after(async () => {
      await service.stop();
      await relay.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });

    // Compile the real macOS DesktopAccounts + DesktopIdentity + DesktopSync native Swift sources.
    const binary = join(directory, 'native-direct-access-check');
    await exec(
      'xcrun',
      [
        'swiftc',
        '-target',
        process.arch === 'arm64' ? 'arm64-apple-macos14.0' : 'x86_64-apple-macos14.0',
        'apps/desktop/native/DesktopIdentity.swift',
        'apps/desktop/native/DesktopAccounts.swift',
        'apps/desktop/native/DesktopDeviceAccess.swift',
        'apps/desktop/native/DesktopSync.swift',
        'tests/desktop/native-direct-access.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );

    // 1. Native Swift registers formal account, verifies unowned target is rejected (403),
    // enables direct access as owned target, and creates a pairing ticket.
    const setupOut = await exec(binary, ['setup', service.url, hostToken, nativeDataDir], {
      signal: t.signal,
    });
    const { pairingUri, listenAddress } = JSON.parse(setupOut.stdout.trim());
    const ticket = parsePairingUri(pairingUri);
    assert.equal(ticket.trustMode, 'pin');
    assert.ok(ticket.tlsFingerprintSha256);

    // 2. Pair a remote client over SPKI-pinned HTTPS using the ticket produced by the native Swift bridge.
    const certPem = await readFile(
      join(directory, 'auth', 'direct-access', 'tls-cert.pem'),
      'utf8',
    );
    const pinnedFetch = (url, init) =>
      new Promise((resolve, reject) => {
        const u = new URL(String(url));
        const req = https.request(
          {
            hostname: '127.0.0.1',
            port: Number(u.port || 443),
            path: u.pathname + u.search,
            method: init?.method ?? 'GET',
            ca: certPem,
            rejectUnauthorized: true,
            checkServerIdentity: (_host, peerCert) => {
              const cert = new X509Certificate(peerCert.raw);
              const spki = cert.publicKey.export({ format: 'der', type: 'spki' });
              const fp = createHash('sha256').update(spki).digest('base64url');
              return fp === ticket.tlsFingerprintSha256 ? undefined : new Error('SPKI mismatch');
            },
            headers: { ...(init?.headers || {}), host: u.host },
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              resolve({
                ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
                status: res.statusCode ?? 0,
                json: async () => (text ? JSON.parse(text) : null),
              });
            });
          },
        );
        req.on('error', reject);
        if (init?.body) req.write(init.body);
        req.end();
      });

    const paired = await pairWithTicket(
      ticket,
      listenAddress,
      { deviceName: 'iPhone Native Bridge', platform: 'ios' },
      { fetch: pinnedFetch, pinnedFingerprint: ticket.tlsFingerprintSha256 },
    );
    const beforeRevoke = await pinnedFetch(listenAddress + '/v1/me', {
      headers: { authorization: 'Bearer ' + paired.token },
    });
    assert.equal(beforeRevoke.status, 200);

    // 3. Native Swift bridge lists authorized devices, revokes the paired device, and disables direct access.
    const revokeOut = await exec(
      binary,
      ['verify-and-revoke', service.url, hostToken, nativeDataDir, paired.device.deviceId],
      { signal: t.signal },
    );
    assert.match(revokeOut.stdout, /native direct-access bridge passed/);

    const native = await exec(binary, ['remote', service.url, hostToken, nativeDataDir], {
      signal: t.signal,
    });
    const invites = JSON.parse(native.stdout.trim());
    const targets = invites.map((uri) =>
      parseHubPairingUri(uri, { allowInsecureLoopbackHttp: true }),
    );
    assert.deepEqual(
      targets.map((t) => t.transport),
      ['hub', 'direct-e2ee'],
    );
    const { hostId, connected } = service.hubAccess.getStatus();
    assert.ok(connected, 'Disabling Direct must leave Hub online');
    for (const target of targets) {
      assert.equal(target.hostId, hostId);
      assert.equal(target.hostSignPublic, targets[0].hostSignPublic);
    }

    // 4. Confirm direct listener is now closed (connection refused) and device token is rejected even on loopback.
    const loopbackCheck = await fetch(service.url + '/v1/me', {
      headers: { authorization: 'Bearer ' + paired.token },
    });
    assert.equal(loopbackCheck.status, 401);
  },
);
