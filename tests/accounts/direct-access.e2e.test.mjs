import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalCaAndLeafCert } from '../support/local-cert.mjs';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { startGateway } from '../../packages/gateway/dist/index.js';
import { pairWithTicket, parsePairingUri } from '../../packages/client-sdk/dist/index.js';
import { createDebugExecution, debugContext } from '../../packages/conversations/dist/debug.js';

const gatewayRequire = createRequire(
  new URL('../../packages/gateway/package.json', import.meta.url),
);
const { WebSocket: WsClient } = gatewayRequire('ws');

function spkiFingerprintFromRawCert(raw) {
  const cert = new X509Certificate(raw);
  const spki = cert.publicKey.export({ format: 'der', type: 'spki' });
  return createHash('sha256').update(spki).digest('base64url');
}

function pinnedHttpsRequest(baseUrl, path, { method = 'GET', headers = {}, body, ca, expectedFp }) {
  return new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = https.request(
      target,
      {
        method,
        ca,
        rejectUnauthorized: true,
        checkServerIdentity: (_host, peerCert) => {
          const fp = spkiFingerprintFromRawCert(peerCert.raw);
          if (expectedFp && fp !== expectedFp) {
            return new Error(`SPKI fingerprint mismatch: got ${fp}, expected ${expectedFp}`);
          }
          return undefined;
        },
        headers: {
          ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          const text = bytes.toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, json, text, bytes });
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function openPinnedWs(baseUrl, { ca, expectedFp, origin }) {
  return new Promise((resolve, reject) => {
    const wsUrl = baseUrl.replace(/^https:/, 'wss:') + '/v1/sync';
    const ws = new WsClient(wsUrl, {
      ca,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, peerCert) => {
        const fp = spkiFingerprintFromRawCert(peerCert.raw);
        if (expectedFp && fp !== expectedFp) {
          return new Error(`SPKI fingerprint mismatch: got ${fp}, expected ${expectedFp}`);
        }
        return undefined;
      },
      ...(origin !== undefined ? { headers: { Origin: origin } } : {}),
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => {
      reject(new Error(`WS_UPGRADE_REJECTED:${res.statusCode}`));
    });
  });
}

function nextWsFrame(ws, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS frame timeout')), timeoutMs);
    ws.once('message', (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(data)));
    });
    ws.once('close', (code) => {
      clearTimeout(timer);
      resolve({ __closed: true, code });
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitWsClose(ws, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WsClient.CLOSED) {
      resolve(0);
      return;
    }
    const timer = setTimeout(() => reject(new Error('WS close timeout')), timeoutMs);
    ws.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

test('Phase 1 direct secure access: pairing, dual-gateway isolation, route allowlist, and revocation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-direct-access-'));
  const hostToken = randomBytes(32).toString('base64url');
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: {
        port: 0,
        syncIntervalMs: 80,
      },
      storage: { dataRoot: directory },
      accounts: [{ tenantId: 'desktop-test', accountId: 'local-user', token: hostToken }],
      agent: { config: { workspaceRoot: join(directory, 'agents') } },
    },
  );

  const service = await startRuntimeService(config, {
    context: debugContext,
    createExecution: ({ storage }) => createDebugExecution(storage, 0),
  });
  t.after(async () => {
    await service.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  async function localApi(path, { method = 'GET', bearer, hostCred, body } = {}) {
    const response = await fetch(service.url + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
        ...(hostCred ? { 'x-hh-host-credential': hostCred } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }

  // 1. Direct access is disabled by default; unregistered local guest cannot create pairing.
  const initialStatus = await localApi('/v1/direct-access/status', { bearer: hostToken });
  assert.equal(initialStatus.status, 200);
  assert.equal(initialStatus.json.enabled, false);
  assert.equal(initialStatus.json.listening, false);
  assert.equal(initialStatus.json.selfSignedRoot, undefined);
  await assert.rejects(readFile(join(directory, 'auth', 'direct-access', 'tls-root-key.pem')), {
    code: 'ENOENT',
  });

  const guestEnable = await localApi('/v1/direct-access/settings', {
    method: 'POST',
    bearer: hostToken,
    body: { enabled: true, host: '127.0.0.1', port: 0 },
  });
  assert.equal(guestEnable.status, 200);
  assert.equal(guestEnable.json.enabled, true);
  assert.equal(guestEnable.json.listening, true);

  const guestPairAttempt = await localApi('/v1/devices/pairing', {
    method: 'POST',
    bearer: hostToken,
    hostCred: hostToken,
    body: {},
  });
  assert.equal(guestPairAttempt.status, 403);

  // 2. Guest creates local message, upgrades via existing registration + transferGuest.
  const guestMain = await localApi('/v1/conversations/main', { bearer: hostToken });
  assert.equal(guestMain.status, 200);
  const providers = await localApi('/v1/auth/providers', { bearer: hostToken });
  assert.equal(providers.json.transferGuest, 'local-user');

  const registered = await localApi('/v1/auth/register', {
    method: 'POST',
    bearer: hostToken,
    body: {
      username: 'owner@example.com',
      password: 'Synthetic-password-1234',
      transferGuest: providers.json.transferGuest,
    },
  });
  assert.equal(registered.status, 200);
  const desktopSessionToken = registered.json.token;

  // Dual-credential check: pairing without X-HH-Host-Credential is rejected (403).
  const pairNoHostCred = await localApi('/v1/devices/pairing', {
    method: 'POST',
    bearer: desktopSessionToken,
    body: {},
  });
  assert.equal(pairNoHostCred.status, 403);

  // Pairing with formal account session + host credential succeeds.
  const ticketRes = await localApi('/v1/devices/pairing', {
    method: 'POST',
    bearer: desktopSessionToken,
    hostCred: hostToken,
    body: {},
  });
  assert.equal(ticketRes.status, 200, JSON.stringify(ticketRes.json));
  const ticket = ticketRes.json;
  assert.ok(ticket.pairingUri.startsWith('hhpair://v1?d='));
  assert.equal(ticket.trustMode, 'pin');
  assert.ok(ticket.tlsFingerprintSha256);

  const decodedPayload = JSON.parse(
    Buffer.from(new URL(ticket.pairingUri).searchParams.get('d'), 'base64url').toString('utf8'),
  );
  assert.equal(decodedPayload.v, 1);
  assert.equal(decodedPayload.rid, ticket.runtimeId);
  assert.equal(decodedPayload.fp, ticket.tlsFingerprintSha256);
  assert.equal(decodedPayload.trustMode, 'pin');
  assert.ok(Array.isArray(decodedPayload.eps) && decodedPayload.eps.length >= 1);

  const directStatus = await localApi('/v1/direct-access/status', { bearer: hostToken });
  const directUrl = directStatus.json.listenAddress;
  assert.ok(directUrl.startsWith('https://127.0.0.1:'));
  const certFile = join(directory, 'auth', 'direct-access', 'tls-cert.pem');
  let certPem = await readFile(certFile, 'utf8');

  // The certificate QR is a public download on this listener, never a pairing ticket.
  const { downloadPath, name, fingerprintSha256 } = directStatus.json.selfSignedRoot;
  assert.equal(downloadPath, '/v1/direct-access/root-ca.cer');
  const download = await pinnedHttpsRequest(directUrl, downloadPath, {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
  });
  assert.equal(download.status, 200);
  assert.equal(download.headers['content-type'], 'application/x-x509-ca-cert');
  assert.equal(download.headers['cache-control'], 'no-store');
  const issuer = new X509Certificate(download.bytes);
  assert.deepEqual(download.bytes, issuer.raw);
  assert.equal(issuer.ca, true);
  assert.ok(issuer.verify(issuer.publicKey));
  assert.equal(issuer.subject, 'CN=' + name);
  assert.equal(issuer.fingerprint256, fingerprintSha256);
  assert.notEqual(spkiFingerprintFromRawCert(issuer.raw), ticket.tlsFingerprintSha256);
  const ca = issuer.toString();
  for (const [options, status] of [
    [{ method: 'POST' }, 404],
    [{ headers: { host: 'invalid.example' } }, 400],
    [{ headers: { origin: 'https://invalid.example' } }, 403],
  ]) {
    assert.equal(
      (await pinnedHttpsRequest(directUrl, downloadPath, { ca, ...options })).status,
      status,
    );
  }
  for (const path of [downloadPath + '?key=1', '/v1/direct-access/tls-root-key.pem']) {
    assert.equal((await pinnedHttpsRequest(directUrl, path, { ca })).status, 404);
  }
  assert.notEqual((await localApi(downloadPath, { bearer: hostToken })).status, 200);

  // 3. Updating customEndpoints re-signs cert with new SAN while preserving identical SPKI fingerprint.
  const updated = await localApi('/v1/direct-access/settings', {
    method: 'POST',
    bearer: hostToken,
    body: { customEndpoints: ['https://203.0.113.10:7443', 'https://runtime.example'] },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.tlsFingerprintSha256, ticket.tlsFingerprintSha256);
  certPem = await readFile(certFile, 'utf8');
  const parsedCert = new X509Certificate(certPem);
  assert.ok(parsedCert.subjectAltName?.includes('IP Address:203.0.113.10'));
  assert.equal(parsedCert.checkHost('runtime.example'), 'runtime.example');
  assert.equal(parsedCert.ca, false);
  assert.ok(parsedCert.checkIssued(issuer) && parsedCert.verify(issuer.publicKey));
  assert.deepEqual(updated.json.selfSignedRoot, directStatus.json.selfSignedRoot);
  const activeDirectUrl = updated.json.listenAddress;
  assert.deepEqual(
    (await pinnedHttpsRequest(activeDirectUrl, downloadPath, { ca })).bytes,
    issuer.raw,
  );

  // Reject wrong pinned fingerprint before sending credentials.
  await assert.rejects(
    () =>
      pinnedHttpsRequest(activeDirectUrl, '/v1/devices/pair', {
        method: 'POST',
        ca: certPem,
        expectedFp: 'wrong-fingerprint',
        body: { pairingCode: decodedPayload.code, deviceName: 'Bad', platform: 'ios' },
      }),
    /SPKI fingerprint mismatch/,
  );

  // 4. Pairing exchange succeeds once; replay fails; rotate and clear invalidate previous code.
  const pair1 = await pinnedHttpsRequest(activeDirectUrl, '/v1/devices/pair', {
    method: 'POST',
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    body: {
      pairingCode: decodedPayload.code,
      deviceName: 'iPhone 17 Pro',
      platform: 'ios',
    },
  });
  assert.equal(pair1.status, 200, JSON.stringify(pair1.json));
  const device1Token = pair1.json.token;
  const device1Id = pair1.json.device.deviceId;
  assert.equal(pair1.json.runtimeId, ticket.runtimeId);
  assert.equal(pair1.json.device.platform, 'ios');
  assert.equal(pair1.json.device.grantSource, 'pairing');

  // Replay must fail with 401 pairing_invalid.
  const replay = await pinnedHttpsRequest(activeDirectUrl, '/v1/devices/pair', {
    method: 'POST',
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    body: {
      pairingCode: decodedPayload.code,
      deviceName: 'Replay Phone',
      platform: 'android',
    },
  });
  assert.equal(replay.status, 401);
  assert.equal(replay.json.error.code, 'pairing_invalid');

  // Rotate invalidates previous code, and clear invalidates the rotated code.
  const t2 = await localApi('/v1/devices/pairing', {
    method: 'POST',
    bearer: desktopSessionToken,
    hostCred: hostToken,
    body: {},
  });
  const code2 = JSON.parse(
    Buffer.from(new URL(t2.json.pairingUri).searchParams.get('d'), 'base64url').toString('utf8'),
  ).code;
  const t3 = await localApi('/v1/devices/pairing', {
    method: 'POST',
    bearer: desktopSessionToken,
    hostCred: hostToken,
    body: {},
  });
  const code3 = JSON.parse(
    Buffer.from(new URL(t3.json.pairingUri).searchParams.get('d'), 'base64url').toString('utf8'),
  ).code;

  const staleCodeRes = await pinnedHttpsRequest(activeDirectUrl, '/v1/devices/pair', {
    method: 'POST',
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    body: { pairingCode: code2, deviceName: 'Stale', platform: 'ios' },
  });
  assert.equal(staleCodeRes.status, 401);
  assert.equal(staleCodeRes.json.error.code, 'pairing_invalid');

  const clearRes = await localApi('/v1/devices/pairing/clear', {
    method: 'POST',
    bearer: desktopSessionToken,
    hostCred: hostToken,
    body: {},
  });
  assert.equal(clearRes.status, 200);
  assert.equal(clearRes.json.ok, true);

  const clearedCodeRes = await pinnedHttpsRequest(activeDirectUrl, '/v1/devices/pair', {
    method: 'POST',
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    body: { pairingCode: code3, deviceName: 'After Clear', platform: 'ios' },
  });
  assert.equal(clearedCodeRes.status, 401);
  assert.equal(clearedCodeRes.json.error.code, 'pairing_invalid');

  // 5. Credential isolation on direct listener (HTTP + WSS).
  // 5a. Local static host token rejected on direct HTTP & direct WSS.
  const hostOnDirectHttp = await pinnedHttpsRequest(activeDirectUrl, '/v1/me', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + hostToken },
  });
  assert.equal(hostOnDirectHttp.status, 401);

  const wsHost = await openPinnedWs(activeDirectUrl, {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
  });
  wsHost.send(JSON.stringify({ type: 'auth', token: hostToken }));
  const wsHostClose = await waitWsClose(wsHost);
  assert.equal(wsHostClose, 4401);

  // 5b. Non-device regular account session token rejected on direct HTTP & direct WSS.
  const desktopOnDirectHttp = await pinnedHttpsRequest(activeDirectUrl, '/v1/me', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + desktopSessionToken },
  });
  assert.equal(desktopOnDirectHttp.status, 401);

  const wsDesktop = await openPinnedWs(activeDirectUrl, {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
  });
  wsDesktop.send(JSON.stringify({ type: 'auth', token: desktopSessionToken }));
  const wsDesktopClose = await waitWsClose(wsDesktop);
  assert.equal(wsDesktopClose, 4401);

  // 5c. Disallowed Origin rejected on direct HTTP (403) and direct WSS upgrade.
  const badOriginHttp = await pinnedHttpsRequest(activeDirectUrl, '/v1/me', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + device1Token, origin: 'https://evil.example' },
  });
  assert.equal(badOriginHttp.status, 403);

  await assert.rejects(
    () =>
      openPinnedWs(activeDirectUrl, {
        ca: certPem,
        expectedFp: ticket.tlsFingerprintSha256,
        origin: 'https://evil.example',
      }),
    /WS_UPGRADE_REJECTED:401|WS_UPGRADE_REJECTED:403/,
  );

  // 5d. Valid device_session succeeds on direct HTTP (session, agents, chat, goals) and WSS
  // with both no Origin (iOS) and target Origin (Android).
  const sessionView = await pinnedHttpsRequest(activeDirectUrl, '/v1/auth/session', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + device1Token },
  });
  assert.equal(sessionView.status, 200);
  assert.equal(sessionView.json.device.deviceId, device1Id);

  // Activity needs the account's event page without access to channel administration.
  const readAsDevice = (path) =>
    pinnedHttpsRequest(activeDirectUrl, path, {
      ca: certPem,
      expectedFp: ticket.tlsFingerprintSha256,
      headers: { authorization: 'Bearer ' + device1Token },
    });
  const activity = await readAsDevice('/v1/events?limit=50');
  assert.equal(activity.status, 200);
  assert.ok(Array.isArray(activity.json.items));
  assert.equal((await readAsDevice('/v1/events?limit=201')).status, 400);
  assert.equal((await readAsDevice('/v1/connections')).status, 404);

  const agentsRes = await pinnedHttpsRequest(activeDirectUrl, '/v1/agents', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + device1Token },
  });
  assert.equal(agentsRes.status, 200);
  assert.ok(agentsRes.json.items.length >= 1);

  const secondAgent = await pinnedHttpsRequest(activeDirectUrl, '/v1/agents', {
    method: 'POST',
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + device1Token },
    body: { clientAgentId: 'mobile-work', name: 'Work Assistant' },
  });
  assert.equal(secondAgent.status, 201);

  const secondMain = await pinnedHttpsRequest(activeDirectUrl, '/v1/conversations/main', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: {
      authorization: 'Bearer ' + device1Token,
      'x-agent-id': secondAgent.json.agentId,
    },
  });
  assert.equal(secondMain.status, 200);

  const sendMsg = await pinnedHttpsRequest(
    activeDirectUrl,
    `/v1/conversations/${encodeURIComponent(secondMain.json.conversationId)}/messages`,
    {
      method: 'POST',
      ca: certPem,
      expectedFp: ticket.tlsFingerprintSha256,
      headers: {
        authorization: 'Bearer ' + device1Token,
        'x-agent-id': secondAgent.json.agentId,
      },
      body: { clientMessageId: 'msg-1', text: 'hello from mobile' },
    },
  );
  assert.equal(sendMsg.status, 202, JSON.stringify(sendMsg.json));

  // iOS-style WSS (no Origin)
  const wsIos = await openPinnedWs(activeDirectUrl, {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
  });
  wsIos.send(JSON.stringify({ type: 'auth', token: device1Token }));
  const iosReady = await nextWsFrame(wsIos);
  assert.equal(iosReady.type, 'ready');

  // Android-style WSS (target URL Origin)
  const wsAndroid = await openPinnedWs(activeDirectUrl, {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    origin: activeDirectUrl,
  });
  wsAndroid.send(JSON.stringify({ type: 'auth', token: device1Token }));
  const androidReady = await nextWsFrame(wsAndroid);
  assert.equal(androidReady.type, 'ready');
  wsAndroid.close();

  // 6. Route allowlist: non-business and host-management routes return 404 on direct listener.
  const disallowedRoutes = [
    ['GET', '/healthz'],
    ['POST', '/v1/auth/register'],
    ['POST', '/v1/auth/login'],
    ['GET', '/v1/auth/providers'],
    ['POST', '/v1/devices/pairing'],
    ['POST', '/v1/devices/pairing/clear'],
    ['GET', '/v1/devices'],
    ['POST', `/v1/devices/${device1Id}/revoke`],
    ['GET', '/v1/direct-access/status'],
    ['POST', '/v1/direct-access/settings'],
    ['GET', '/v1/plugins'],
    ['GET', '/v1/plugins/catalog'],
    ['POST', '/v1/diagnostics/export'],
    ['GET', '/v1/me/workspace'],
    ['GET', '/v1/debug/traces'],
    ['GET', '/v1/chat/history-sources'],
    ['POST', '/v1/browser/pairing'],
    ['POST', '/v1/auth/password'],
  ];
  for (const [method, path] of disallowedRoutes) {
    const res = await pinnedHttpsRequest(activeDirectUrl, path, {
      method,
      ca: certPem,
      expectedFp: ticket.tlsFingerprintSha256,
      headers: { authorization: 'Bearer ' + device1Token },
      ...(method === 'POST' ? { body: {} } : {}),
    });
    assert.equal(
      res.status,
      404,
      `Expected 404 on direct listener for ${method} ${path}, got ${res.status}`,
    );
  }

  // 7. Cross-surface isolation: device session cannot invoke ANY host-management or non-allowlisted
  // route on loopback (403), while regular Desktop account_session keeps full local access.
  for (const [method, path] of [
    ['GET', '/v1/plugins'],
    ['GET', '/v1/plugins/catalog'],
    ['GET', '/v1/devices'],
    ['POST', '/v1/devices/pairing'],
    ['GET', '/v1/direct-access/status'],
    ['POST', '/v1/diagnostics/export'],
    ['GET', '/v1/me/workspace'],
    ['GET', '/v1/debug/traces'],
    ['GET', '/v1/chat/history-sources'],
    ['POST', '/v1/browser/pairing'],
    ['GET', '/v1/model-configurations'],
    ['GET', '/v1/connections'],
    ['GET', '/v1/computer-use/apps'],
    ['GET', '/v1/harness-installations'],
    ['GET', '/v1/pets?petApiVersion=1'],
    ['POST', '/v1/auth/password'],
  ]) {
    const res = await localApi(path, {
      method,
      bearer: device1Token,
      ...(method === 'POST' ? { body: {} } : {}),
    });
    assert.equal(
      res.status,
      403,
      `Expected 403 on loopback for device session ${method} ${path}, got ${res.status}`,
    );
  }

  // Regular Desktop session retains full local access to host-management views.
  assert.equal((await localApi('/v1/me/workspace', { bearer: desktopSessionToken })).status, 200);

  // 8. Second device via password login + per-device revocation of Device 1 closes Device 1's active
  // WSS (4401) and rejects its HTTP, while keeping Device 2 and Desktop session unaffected.
  const dev2Login = await pinnedHttpsRequest(activeDirectUrl, '/v1/devices/login', {
    method: 'POST',
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    body: {
      username: 'owner@example.com',
      password: 'Synthetic-password-1234',
      deviceName: 'Pixel 10',
      platform: 'android',
    },
  });
  assert.equal(dev2Login.status, 200, JSON.stringify(dev2Login.json));
  const device2Token = dev2Login.json.token;
  assert.equal(dev2Login.json.device.grantSource, 'password');

  const listBefore = await localApi('/v1/devices', {
    bearer: desktopSessionToken,
    hostCred: hostToken,
  });
  assert.equal(listBefore.status, 200);
  assert.equal(listBefore.json.items.length, 2);

  const wsDev2 = await openPinnedWs(activeDirectUrl, {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
  });
  wsDev2.send(JSON.stringify({ type: 'auth', token: device2Token }));
  assert.equal((await nextWsFrame(wsDev2)).type, 'ready');

  const dev1ClosePromise = waitWsClose(wsIos, 4000);
  const revoked = await localApi(`/v1/devices/${encodeURIComponent(device1Id)}/revoke`, {
    method: 'POST',
    bearer: desktopSessionToken,
    hostCred: hostToken,
    body: {},
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.json.revoked, true);

  assert.equal(await dev1ClosePromise, 4401);
  const dev1AfterRevoke = await pinnedHttpsRequest(activeDirectUrl, '/v1/me', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + device1Token },
  });
  assert.equal(dev1AfterRevoke.status, 401);

  // Device 2 still responds on ping + HTTP.
  wsDev2.send(JSON.stringify({ type: 'ping' }));
  assert.equal((await nextWsFrame(wsDev2)).type, 'pong');
  const dev2HttpOk = await pinnedHttpsRequest(activeDirectUrl, '/v1/me', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + device2Token },
  });
  assert.equal(dev2HttpOk.status, 200);

  // 9. Device 2 logout revokes its own session while Desktop session stays active.
  const dev2Logout = await pinnedHttpsRequest(activeDirectUrl, '/v1/auth/logout', {
    method: 'POST',
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + device2Token },
    body: {},
  });
  assert.equal(dev2Logout.status, 200);
  wsDev2.close();
  const dev2AfterLogout = await pinnedHttpsRequest(activeDirectUrl, '/v1/me', {
    ca: certPem,
    expectedFp: ticket.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + device2Token },
  });
  assert.equal(dev2AfterLogout.status, 401);

  const desktopStillOk = await localApi('/v1/auth/session', { bearer: desktopSessionToken });
  assert.equal(desktopStillOk.status, 200);

  // 10. Disabling direct access does NOT affect active loopback WS or local HTTP.
  const localWs = new WsClient(service.url.replace(/^http:/, 'ws:') + '/v1/sync');
  await new Promise((resolve, reject) => {
    localWs.once('open', resolve);
    localWs.once('error', reject);
  });
  localWs.send(JSON.stringify({ type: 'auth', token: desktopSessionToken }));
  assert.equal((await nextWsFrame(localWs)).type, 'ready');

  const disabled = await localApi('/v1/direct-access/settings', {
    method: 'POST',
    bearer: hostToken,
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.json.enabled, false);
  assert.equal(disabled.json.listening, false);
  assert.equal(disabled.json.selfSignedRoot, undefined);

  localWs.send(JSON.stringify({ type: 'ping' }));
  assert.equal((await nextWsFrame(localWs)).type, 'pong');
  localWs.close();

  const localMeAfterDisable = await localApi('/v1/me', { bearer: desktopSessionToken });
  assert.equal(localMeAfterDisable.status, 200);
});

function runCli(args, { env, stdin }) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [new URL('../../packages/client-sdk/dist/cli.js', import.meta.url).pathname, ...args],
      { env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`CLI failed (${args.join(' ')}): ${stderr || error.message}`));
          return;
        }
        resolve(JSON.parse(stdout));
      },
    );
    if (stdin !== undefined) {
      child.stdin.end(stdin);
    }
  });
}

test('Headless standalone Runtime completes register -> enable -> pair -> list -> revoke via hh CLI', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-headless-cli-'));
  const hostToken = randomBytes(32).toString('base64url');
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0, syncIntervalMs: 80 },
      storage: { dataRoot: directory },
      accounts: [{ tenantId: 'headless', accountId: 'local-user', token: hostToken }],
      agent: { config: { workspaceRoot: join(directory, 'agents') } },
    },
  );
  const service = await startRuntimeService(config, {
    context: debugContext,
    createExecution: ({ storage }) => createDebugExecution(storage, 0),
  });
  t.after(async () => {
    await service.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  const baseEnv = { HH_URL: service.url, HH_API_TOKEN: hostToken };

  // 1. Register formal account transferring guest space via stdin password.
  const registered = await runCli(
    [
      'account',
      'register',
      '--username',
      'server-owner@example.com',
      '--password-stdin',
      '--transfer-guest',
    ],
    { env: baseEnv, stdin: 'Server-pass-1234\n' },
  );
  assert.equal(registered.account.kind, 'registered');
  assert.ok(registered.token);

  // 2. Verify account login works as well.
  const loggedIn = await runCli(
    ['account', 'login', '--username', 'server-owner@example.com', '--password-stdin'],
    { env: { HH_URL: service.url }, stdin: 'Server-pass-1234\n' },
  );
  const accountEnv = { ...baseEnv, HH_ACCOUNT_TOKEN: loggedIn.token };

  // 3. Enable direct access, check status, generate pairing ticket.
  const enabled = await runCli(
    [
      'device',
      'enable',
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--endpoint',
      'https://203.0.113.55:7443',
    ],
    { env: accountEnv },
  );
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.listening, true);
  assert.ok(enabled.customEndpoints.includes('https://203.0.113.55:7443'));

  const status = await runCli(['device', 'status'], { env: accountEnv });
  assert.equal(status.listening, true);

  const ticket = await runCli(['device', 'pair'], { env: accountEnv });
  const parsed = parsePairingUri(ticket.pairingUri);
  assert.equal(parsed.trustMode, 'pin');
  assert.equal(parsed.tlsFingerprintSha256, status.tlsFingerprintSha256);

  // 4. Pair remote client over pinned HTTPS using the parsed URI.
  const certPem = await readFile(join(directory, 'auth', 'direct-access', 'tls-cert.pem'), 'utf8');
  const paired = await pinnedHttpsRequest(status.listenAddress, '/v1/devices/pair', {
    method: 'POST',
    ca: certPem,
    expectedFp: parsed.tlsFingerprintSha256,
    body: {
      pairingCode: parsed.pairingCode,
      deviceName: 'Headless Mobile',
      platform: 'ios',
    },
  });
  assert.equal(paired.status, 200);

  // 5. List and revoke device via CLI.
  const listed = await runCli(['device', 'list'], { env: accountEnv });
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].deviceId, paired.json.device.deviceId);

  const revoked = await runCli(['device', 'revoke', paired.json.device.deviceId], {
    env: accountEnv,
  });
  assert.equal(revoked.revoked, true);

  const afterRevoke = await pinnedHttpsRequest(status.listenAddress, '/v1/me', {
    ca: certPem,
    expectedFp: parsed.tlsFingerprintSha256,
    headers: { authorization: 'Bearer ' + paired.json.token },
  });
  assert.equal(afterRevoke.status, 401);

  const disabled = await runCli(['device', 'disable'], { env: accountEnv });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.listening, false);
});

async function reserveFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

test('LAN IP change before regenerating a pairing ticket resyncs cert SAN and Host allowlist with identical fingerprint', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-ip-change-'));
  const hostToken = randomBytes(32).toString('base64url');
  let activeIps = ['192.168.1.10'];
  const directPort = await reserveFreePort();
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0, syncIntervalMs: 80 },
      storage: { dataRoot: directory },
      accounts: [{ tenantId: 'ip-test', accountId: 'local-user', token: hostToken }],
      agent: { config: { workspaceRoot: join(directory, 'agents') } },
    },
  );
  const service = await startRuntimeService(config, {
    context: debugContext,
    createExecution: ({ storage }) => createDebugExecution(storage, 0),
    discoverLocalIps: () => activeIps,
  });
  t.after(async () => {
    await service.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  async function localApi(path, { method = 'GET', bearer, hostCred, body } = {}) {
    const response = await fetch(service.url + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
        ...(hostCred ? { 'x-hh-host-credential': hostCred } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, json: await response.json() };
  }

  const reg = await localApi('/v1/auth/register', {
    method: 'POST',
    body: { username: 'wifi@example.com', password: 'Synthetic-password-1234' },
  });
  assert.equal(reg.status, 200);
  const accountToken = reg.json.token;

  // 1. Enable direct access on 0.0.0.0:<directPort> while laptop is on 192.168.1.10.
  const enabled = await localApi('/v1/direct-access/settings', {
    method: 'POST',
    bearer: hostToken,
    body: { enabled: true, host: '0.0.0.0', port: directPort },
  });
  assert.equal(enabled.status, 200);
  const t1 = await localApi('/v1/devices/pairing', {
    method: 'POST',
    bearer: accountToken,
    hostCred: hostToken,
    body: {},
  });
  assert.equal(t1.status, 200);
  assert.ok(t1.json.endpoints.includes(`https://192.168.1.10:${directPort}`));
  const fp1 = t1.json.tlsFingerprintSha256;
  const certFile = join(directory, 'auth', 'direct-access', 'tls-cert.pem');
  const certPem1 = await readFile(certFile, 'utf8');
  const cert1 = new X509Certificate(certPem1);
  assert.ok(cert1.subjectAltName?.includes('IP Address:192.168.1.10'));
  const base = 'https://127.0.0.1:' + directPort;
  const first = await pinnedHttpsRequest(base, '/v1/devices/pair', {
    method: 'POST',
    ca: certPem1,
    expectedFp: fp1,
    body: {
      pairingCode: parsePairingUri(t1.json.pairingUri).pairingCode,
      deviceName: 'Connected phone',
      platform: 'ios',
    },
  });
  assert.equal(first.status, 200);
  const socket = await openPinnedWs(base, { ca: certPem1, expectedFp: fp1 });
  t.after(() => socket.terminate());
  socket.send(JSON.stringify({ type: 'auth', token: first.json.token }));
  assert.equal((await nextWsFrame(socket)).type, 'ready');

  // The certificate download must work after roaming, before issuing another invitation.
  activeIps = ['192.0.2.20'];
  const fresh = await localApi('/v1/direct-access/status', { bearer: hostToken });
  assert.deepEqual(fresh.json.selfSignedRoot, enabled.json.selfSignedRoot);
  const refreshed = await readFile(certFile, 'utf8');
  assert.ok(new X509Certificate(refreshed).checkIP(activeIps[0]));
  const download = await pinnedHttpsRequest(
    `https://127.0.0.1:${directPort}`,
    fresh.json.selfSignedRoot.downloadPath,
    { headers: { host: `${activeIps[0]}:${directPort}` }, ca: refreshed, expectedFp: fp1 },
  );
  assert.equal(download.status, 200);
  assert.equal(
    new X509Certificate(download.bytes).fingerprint256,
    enabled.json.selfSignedRoot.fingerprintSha256,
  );

  // 2. Laptop switches Wi-Fi to 192.168.2.20.
  activeIps = ['192.168.2.20'];

  // 3. Regenerating pairing ticket resyncs cert SAN + Gateway allowedHosts while keeping SPKI fingerprint identical.
  const t2 = await localApi('/v1/devices/pairing', {
    method: 'POST',
    bearer: accountToken,
    hostCred: hostToken,
    body: {},
  });
  assert.equal(t2.status, 200);
  assert.equal(t2.json.tlsFingerprintSha256, fp1);
  assert.ok(t2.json.endpoints.includes(`https://192.168.2.20:${directPort}`));
  assert.ok(!t2.json.endpoints.includes(`https://192.168.1.10:${directPort}`));

  const certPem2 = await readFile(certFile, 'utf8');
  const cert2 = new X509Certificate(certPem2);
  assert.ok(cert2.subjectAltName?.includes('IP Address:192.168.2.20'));

  const pong = new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('Existing socket lost during refresh')),
      3000,
    );
    socket.once('pong', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
  socket.ping();
  await pong;
  const staleHost = await pinnedHttpsRequest(base, '/v1/auth/session', {
    ca: certPem2,
    expectedFp: fp1,
    headers: { host: '192.168.1.10:' + directPort },
  });
  assert.equal(staleHost.status, 400);
  const staleOrigin = await pinnedHttpsRequest(base, '/v1/auth/session', {
    ca: certPem2,
    expectedFp: fp1,
    headers: { origin: 'https://192.168.1.10:' + directPort },
  });
  assert.equal(staleOrigin.status, 403);

  // 4. Active direct Gateway accepts Host: 192.168.2.20:<directPort> and completes pairing over pinned TLS.
  const parsed = parsePairingUri(t2.json.pairingUri);
  const pairRes = await pinnedHttpsRequest(`https://127.0.0.1:${directPort}`, '/v1/devices/pair', {
    method: 'POST',
    ca: certPem2,
    expectedFp: parsed.tlsFingerprintSha256,
    headers: { host: `192.168.2.20:${directPort}` },
    body: { pairingCode: parsed.pairingCode, deviceName: 'WiFi Phone', platform: 'ios' },
  });
  assert.equal(pairRes.status, 200, JSON.stringify(pairRes.json));
  assert.equal(pairRes.json.runtimeId, parsed.runtimeId);
});

test('publicUrl with CA-signed TLS emits trustMode=ca (no fp) and enforces cross-surface device_session isolation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-public-ca-'));
  const hostToken = randomBytes(32).toString('base64url');
  const { caPem, leafCertPem, leafKeyPem } = createLocalCaAndLeafCert();
  const certFile = join(directory, 'server-cert.pem');
  const keyFile = join(directory, 'server-key.pem');
  await writeFile(certFile, leafCertPem, { mode: 0o600 });
  await writeFile(keyFile, leafKeyPem, { mode: 0o600 });

  // 1. Seed a formal account on loopback first (publicUrl disables registration).
  const seedConfig = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0 },
      storage: { dataRoot: directory },
      accounts: [{ tenantId: 'ca-test', accountId: 'local-user', token: hostToken }],
      agent: { config: { workspaceRoot: join(directory, 'agents') } },
    },
  );
  const seedService = await startRuntimeService(seedConfig, {
    context: debugContext,
    createExecution: ({ storage }) => createDebugExecution(storage, 0),
  });
  const seedReg = await fetch(seedService.url + '/v1/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'ca-owner@example.com', password: 'Synthetic-password-1234' }),
  });
  assert.equal(seedReg.status, 200);
  const seedAccount = await seedReg.json();
  await seedService.stop();

  // 2. Restart Runtime in publicUrl + local CA TLS mode (no separate direct-access listener).
  const publicPort = await reserveFreePort();
  const publicUrl = `https://localhost:${publicPort}`;
  const publicConfig = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: {
        host: '127.0.0.1',
        port: publicPort,
        publicUrl,
        tls: { certFile, keyFile },
        syncIntervalMs: 80,
      },
      storage: { dataRoot: directory },
      accounts: [
        { tenantId: 'ca-test', accountId: 'local-user', token: hostToken, manageHarnesses: true },
      ],
      agent: { config: { workspaceRoot: join(directory, 'agents') } },
    },
  );
  const service = await startRuntimeService(publicConfig, {
    context: debugContext,
    createExecution: ({ storage }) => createDebugExecution(storage, 0),
  });
  t.after(async () => {
    await service.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  // Helper performing standard CA-verified HTTPS against our local test Root CA (no SPKI pinning).
  function caHttps(path, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const target = new URL(path, publicUrl);
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const req = https.request(
        target,
        {
          method,
          ca: caPem,
          rejectUnauthorized: true,
          headers: {
            ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null });
          });
        },
      );
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  // 3. Generate pairing ticket from loopback -> must be trustMode='ca' with NO fingerprint.
  const ticketRes = await caHttps('/v1/devices/pairing', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + seedAccount.token,
      'x-hh-host-credential': hostToken,
    },
    body: {},
  });
  assert.equal(ticketRes.status, 200, JSON.stringify(ticketRes.json));
  assert.equal(ticketRes.json.trustMode, 'ca');
  assert.equal(ticketRes.json.tlsFingerprintSha256, undefined);
  assert.deepEqual(ticketRes.json.endpoints, [publicUrl]);

  const parsed = parsePairingUri(ticketRes.json.pairingUri);
  assert.equal(parsed.trustMode, 'ca');
  assert.equal(parsed.tlsFingerprintSha256, undefined);

  // 4. Pair via SDK pairWithTicket using CA-verified fetch.
  const caFetch = async (url, init) => {
    const u = new URL(String(url));
    const res = await caHttps(u.pathname + u.search, {
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.json,
    };
  };
  const paired = await pairWithTicket(
    parsed,
    publicUrl,
    { deviceName: 'CA Web Client', platform: 'web' },
    { fetch: caFetch },
  );
  assert.equal(paired.runtimeId, parsed.runtimeId);
  const deviceToken = paired.token;

  // 5. Business routes & WSS succeed with device_session over publicUrl.
  assert.equal(
    (await caHttps('/v1/me', { headers: { authorization: 'Bearer ' + deviceToken } })).status,
    200,
  );
  assert.equal(
    (await caHttps('/v1/agents', { headers: { authorization: 'Bearer ' + deviceToken } })).status,
    200,
  );

  // 6. Cross-surface isolation: host-management routes on publicUrl MUST return 403 for device_session.
  for (const [method, path] of [
    ['POST', '/v1/diagnostics/export'],
    ['GET', '/v1/me/workspace'],
    ['GET', '/v1/debug/traces'],
    ['GET', '/v1/plugins'],
    ['GET', '/v1/devices'],
    ['POST', '/v1/devices/pairing'],
    ['GET', '/v1/direct-access/status'],
    ['GET', '/v1/harness-installations'],
    ['GET', '/v1/model-configurations'],
    ['GET', '/v1/connections'],
    ['GET', '/v1/computer-use/apps'],
    ['POST', '/v1/browser/pairing'],
    ['POST', '/v1/auth/password'],
  ]) {
    const res = await caHttps(path, {
      method,
      headers: { authorization: 'Bearer ' + deviceToken },
      ...(method === 'POST' ? { body: {} } : {}),
    });
    assert.equal(
      res.status,
      403,
      `Expected 403 on publicUrl for device_session ${method} ${path}, got ${res.status}`,
    );
  }
});

test('Gateway fails closed (503) when sessionDevice throws a lookup error while still returning 401 on invalid tokens', async (t) => {
  let workspaceCalled = false;
  let throwStorageError = true;
  const gateway = await startGateway(
    { host: '127.0.0.1', port: 0 },
    {
      status: { service: 'hi-harness', persistence: 'sqlite', execution: 'debug_echo' },
      authenticate: async () => ({
        tenantId: 't1',
        accountId: 'a1',
        agentId: 'ag1',
        principalId: 'a1',
        scope: { tenantId: 't1', accountId: 'a1', agentId: 'ag1' },
      }),
      sessionDevice: async () => {
        if (throwStorageError) throw new Error('sqlite_io_error');
        return null;
      },
      agents: {
        list: async () => [],
        create: async () => {
          throw new Error('unused');
        },
        rename: async () => {
          throw new Error('unused');
        },
        resolve: async (ctx) => ctx,
        getDefinition: async () => {
          workspaceCalled = true;
          return { workspace: '/tmp/secret-workspace' };
        },
        readReplyStyle: async () => ({ mode: 'balanced' }),
        changeReplyStyle: async () => ({ mode: 'balanced' }),
      },
      conversations: {
        main: async () => {
          throw new Error('unused');
        },
        list: async () => [],
        create: async () => {
          throw new Error('unused');
        },
        get: async () => {
          throw new Error('unused');
        },
        messages: async () => ({ items: [] }),
        send: async () => {
          throw new Error('unused');
        },
        cancel: async () => {
          throw new Error('unused');
        },
        reconcile: async () => {
          throw new Error('unused');
        },
        snapshot: async () => ({ cursor: '0', conversations: [], messages: [], turns: [] }),
        changes: async () => ({ items: [] }),
      },
    },
  );
  t.after(() => gateway.close());

  // 1. Storage failure during sessionDevice lookup MUST fail closed (503) and NEVER reach the controller.
  const failClosedRes = await fetch(gateway.url + '/v1/me/workspace', {
    headers: { authorization: 'Bearer some-token' },
  });
  assert.equal(failClosedRes.status, 503);
  assert.equal(workspaceCalled, false);

  // 2. Once sessionDevice cleanly reports non-device (null), regular access proceeds normally.
  throwStorageError = false;
  const okRes = await fetch(gateway.url + '/v1/me/workspace', {
    headers: { authorization: 'Bearer some-token' },
  });
  assert.equal(okRes.status, 200);
  assert.equal(workspaceCalled, true);

  // 3. Real RuntimeService: invalid Bearer token still produces 401 (unauthenticated is not masked as 503).
  const directory = await mkdtemp(join(tmpdir(), 'hh-fail-closed-real-'));
  const hostToken = randomBytes(32).toString('base64url');
  const service = await startRuntimeService(
    readConfig(
      {},
      {
        version: 1,
        logLevel: 'silent',
        gateway: { port: 0 },
        storage: { dataRoot: directory },
        accounts: [{ tenantId: 'fc', accountId: 'local-user', token: hostToken }],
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
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  const unauthRes = await fetch(service.url + '/v1/me/workspace', {
    headers: { authorization: 'Bearer totally-invalid-token' },
  });
  assert.equal(unauthRes.status, 401);
});

test('failed direct access enable rolls back persisted setting instead of leaving enabled=true stuck on disk', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-da-rollback-'));
  const hostToken = randomBytes(32).toString('base64url');
  const service = await startRuntimeService(
    readConfig(
      {},
      {
        version: 1,
        logLevel: 'silent',
        gateway: { port: 0 },
        storage: { dataRoot: directory },
        accounts: [{ tenantId: 'rb', accountId: 'local-user', token: hostToken }],
        agent: { config: { workspaceRoot: join(directory, 'agents') } },
      },
    ),
    {
      context: debugContext,
      createExecution: ({ storage }) => createDebugExecution(storage, 0),
    },
  );

  // Occupy a loopback TCP port so enabling direct access on it fails with EADDRINUSE.
  const blocker = createServer();
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '127.0.0.1', () => resolve());
  });
  const occupiedPort = blocker.address().port;

  t.after(async () => {
    await new Promise((resolve) => blocker.close(() => resolve()));
    await service.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  async function localApi(path, { method = 'GET', bearer, hostCred, body } = {}) {
    const response = await fetch(service.url + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
        ...(hostCred ? { 'x-hh-host-credential': hostCred } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, json: await response.json() };
  }

  const reg = await localApi('/v1/auth/register', {
    method: 'POST',
    body: { username: 'rollback@example.com', password: 'Synthetic-password-1234' },
  });
  assert.equal(reg.status, 200);
  const accountToken = reg.json.token;

  // 1. Attempting to enable on an already-occupied port fails and rolls back enabled -> false.
  const failedEnable = await localApi('/v1/direct-access/settings', {
    method: 'POST',
    bearer: accountToken,
    hostCred: hostToken,
    body: { enabled: true, host: '127.0.0.1', port: occupiedPort },
  });
  assert.notEqual(failedEnable.status, 200);

  const afterFailed = await localApi('/v1/direct-access/status', {
    bearer: accountToken,
    hostCred: hostToken,
  });
  assert.equal(afterFailed.status, 200);
  assert.equal(afterFailed.json.enabled, false);
  assert.equal(afterFailed.json.listening, false);
  assert.ok(afterFailed.json.error, 'expected failure reason to be visible in status');

  const settingsPath = join(directory, 'auth', 'direct-access', 'settings.json');
  const persistedAfterFail = await readFile(settingsPath, 'utf8').catch(() => null);
  if (persistedAfterFail !== null) {
    assert.equal(JSON.parse(persistedAfterFail).enabled, false);
  }

  // 2. Enabling on a free port succeeds; then switching to the occupied port fails and restores the previous listener.
  const freePort = await reserveFreePort();
  const enabledOk = await localApi('/v1/direct-access/settings', {
    method: 'POST',
    bearer: accountToken,
    hostCred: hostToken,
    body: { enabled: true, host: '127.0.0.1', port: freePort },
  });
  assert.equal(enabledOk.status, 200);
  assert.equal(enabledOk.json.enabled, true);
  assert.equal(enabledOk.json.listening, true);
  assert.equal(enabledOk.json.port, freePort);

  const failedPortChange = await localApi('/v1/direct-access/settings', {
    method: 'POST',
    bearer: accountToken,
    hostCred: hostToken,
    body: { port: occupiedPort },
  });
  assert.notEqual(failedPortChange.status, 200);

  const afterRestored = await localApi('/v1/direct-access/status', {
    bearer: accountToken,
    hostCred: hostToken,
  });
  assert.equal(afterRestored.status, 200);
  assert.equal(afterRestored.json.enabled, true);
  assert.equal(afterRestored.json.listening, true);
  assert.equal(afterRestored.json.port, freePort);
  assert.equal(JSON.parse(await readFile(settingsPath, 'utf8')).port, freePort);
});

test('C1: device sessions receive redacted host workspace paths on both loopback and direct_access while desktop keeps full paths', async (t) => {
  const workspaceRoot = '/private/var/folders/test/hh-c1-workspace/agents/ag1/workspace';
  const mockSnapshot = {
    conversationId: 'conv-c1',
    fileRoots: [workspaceRoot],
    messages: [{ id: 'm1', role: 'user', text: 'Keep my user prose intact' }],
    events: [
      {
        id: 'e1',
        event: {
          type: 'approval.requested',
          input: { file_path: `${workspaceRoot}/notes/plan.md` },
          output: { stdout: `Wrote ${workspaceRoot}/notes/plan.md` },
          request: {
            details: { cwd: workspaceRoot, command: `cat ${workspaceRoot}/notes/plan.md` },
          },
        },
      },
    ],
    artifacts: [
      {
        artifactId: 'art-c1',
        type: 'doc',
        title: 'Plan',
        fileRoot: workspaceRoot,
        path: `${workspaceRoot}/notes/plan.md`,
      },
    ],
  };

  const services = {
    authenticate: async (token) => {
      if (token === 'desktop-token' || token === 'device-token') {
        return {
          scope: { tenantId: 't1', accountId: 'a1', agentId: 'ag1' },
          principalId: 'a1',
          requestId: 'r1',
          traceId: 'r1',
        };
      }
      throw new Error('unauthenticated');
    },
    workspaceRoot: async () => workspaceRoot,
    conversations: {
      get: async () => mockSnapshot,
      run: async () => ({
        runId: 'run-c1',
        events: mockSnapshot.events,
      }),
    },
  };

  const deps = {
    status: { execution: 'external' },
    authenticate: services.authenticate,
    sessionDevice: async (token) =>
      token === 'device-token'
        ? {
            deviceId: 'dev-1',
            platform: 'ios',
            deviceName: 'iPhone',
            grantSource: 'pairing',
            createdAt: new Date().toISOString(),
            lastSeenAt: new Date().toISOString(),
          }
        : null,
    agents: {
      list: async () => [],
      create: async () => {
        throw new Error('unused');
      },
      rename: async () => {
        throw new Error('unused');
      },
      ensureDefault: async () => {
        throw new Error('unused');
      },
      resolve: async (ctx) => ctx,
      getDefinition: async () => ({ workspace: workspaceRoot }),
      readReplyStyle: async () => ({ mode: 'balanced' }),
      changeReplyStyle: async () => ({ mode: 'balanced' }),
    },
    conversations: {
      main: async () => mockSnapshot,
      list: async () => [],
      create: async () => mockSnapshot,
      get: async () => mockSnapshot,
      listArtifacts: async () => mockSnapshot.artifacts,
      messages: async () => ({ items: [] }),
      send: async () => mockSnapshot,
      cancel: async () => {},
      reconcile: async () => {},
      snapshot: async () => ({ cursor: '0', conversations: [], messages: [], turns: [] }),
      changes: async () => ({ items: [] }),
    },
    services,
  };

  const loopbackGw = await startGateway(
    { surface: 'default', host: '127.0.0.1', port: 0 },
    deps,
    services,
  );
  t.after(() => loopbackGw.close());

  // 1. Desktop session on loopback receives unredacted host paths & fileRoots.
  const desktopChat = await fetch(loopbackGw.url + '/v1/chat/conversations/conv-c1?limit=40', {
    headers: { authorization: 'Bearer desktop-token' },
  });
  assert.equal(desktopChat.status, 200);
  const desktopJson = await desktopChat.json();
  assert.deepEqual(desktopJson.fileRoots, [workspaceRoot]);
  assert.equal(desktopJson.events[0].event.request.details.cwd, workspaceRoot);

  // 2. Device session on loopback receives redacted snapshot, run, and artifacts (zero host paths).
  const loopbackDeviceChat = await fetch(
    loopbackGw.url + '/v1/chat/conversations/conv-c1?limit=40',
    {
      headers: { authorization: 'Bearer device-token' },
    },
  );
  assert.equal(loopbackDeviceChat.status, 200);
  const loopbackDeviceJson = await loopbackDeviceChat.json();
  assert.equal('fileRoots' in loopbackDeviceJson, false);
  assert.equal(loopbackDeviceJson.events[0].event.request.details.cwd, 'workspace');
  assert.equal(loopbackDeviceJson.events[0].event.input.file_path, 'notes/plan.md');
  assert.equal(JSON.stringify(loopbackDeviceJson).includes(workspaceRoot), false);
  assert.equal(loopbackDeviceJson.messages[0].text, 'Keep my user prose intact');

  const loopbackDeviceRun = await fetch(
    loopbackGw.url + '/v1/chat/conversations/conv-c1/runs/run-c1',
    {
      headers: { authorization: 'Bearer device-token' },
    },
  );
  assert.equal(loopbackDeviceRun.status, 200);
  const loopbackDeviceRunJson = await loopbackDeviceRun.json();
  assert.equal(JSON.stringify(loopbackDeviceRunJson).includes(workspaceRoot), false);

  const loopbackDeviceArtifacts = await fetch(
    loopbackGw.url + '/v1/conversations/conv-c1/artifacts',
    {
      headers: { authorization: 'Bearer device-token' },
    },
  );
  assert.equal(loopbackDeviceArtifacts.status, 200);
  const artifactsJson = await loopbackDeviceArtifacts.json();
  assert.equal('fileRoot' in artifactsJson[0], false);
  assert.equal(artifactsJson[0].path, 'notes/plan.md');
});

test('direct_access allows sidechat draft creation while blocking host history discovery/resume, and persists notification read receipts (B1, B6)', async (t) => {
  const { isDirectAccessRouteAllowed, startGateway } = await import(
    '../../packages/gateway/dist/index.js'
  );
  const { openSqliteStorage } = await import('../../plugins/storage/sqlite/dist/index.js');
  const { createAttentionReadReceipts } = await import(
    '../../packages/notifications/dist/index.js'
  );
  // B1: sidechat draft creation allowed; host history discovery/sources/resume remain blocked
  assert.equal(isDirectAccessRouteAllowed('POST', '/v1/chat/history-sessions/create'), true);
  assert.equal(isDirectAccessRouteAllowed('GET', '/v1/chat/history-sources'), false);
  assert.equal(isDirectAccessRouteAllowed('GET', '/v1/chat/history-sessions'), false);
  assert.equal(isDirectAccessRouteAllowed('POST', '/v1/chat/history-sessions/resume'), false);
  assert.equal(isDirectAccessRouteAllowed('POST', '/v1/devices/push/resolve'), true);
  assert.equal(isDirectAccessRouteAllowed('GET', '/v1/devices/push/resolve'), false);
  assert.equal(isDirectAccessRouteAllowed('GET', '/v1/goal-updates/v2/items/demo'), true);
  assert.equal(
    isDirectAccessRouteAllowed('GET', '/v1/goal-updates/v2/items/demo/attachments/ref/preview'),
    false,
  );
  // B6: notification read receipt route allowed
  assert.equal(isDirectAccessRouteAllowed('POST', '/v1/notifications/read'), true);

  const directory = await mkdtemp(join(tmpdir(), 'hh-b6-notifications-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));

  const storage = await openSqliteStorage({ dataRoot: directory });
  t.after(() => storage.close());
  const scope = { tenantId: 'b6-test', accountId: 'acct-1', agentId: 'agent-1' };
  const ownerCtx = { scope, principalId: 'principal-1', requestId: 'req-seed', traceId: 'tr-seed' };
  const conversationId = 'conv-b6';
  const assistantMessageId = 'msg-b6-assistant-1';
  await storage.transaction(ownerCtx, async (tx) => {
    await tx.put('conversation-messages', {
      id: `${conversationId}:000001:${assistantMessageId}`,
      expectedRevision: null,
      value: {
        messageId: assistantMessageId,
        conversationId,
        seq: 1,
        role: 'assistant',
        text: 'Task finished: AMBER-STEER',
        createdAt: new Date().toISOString(),
      },
    });
  });

  const attentionReads = createAttentionReadReceipts(storage);
  let notifyCount = 0;
  const unsub = attentionReads.subscribe(ownerCtx, () => {
    notifyCount++;
  });
  t.after(unsub);

  const baseAttention = {
    cursor: 'c1',
    items: [
      {
        key: 'result:run-b6',
        kind: 'result',
        conversationId,
        messageId: assistantMessageId,
        title: 'Main chat',
        summary: 'Task finished: AMBER-STEER',
        createdAt: new Date().toISOString(),
        requiresAction: false,
        systemNotification: true,
      },
    ],
    activeWork: [],
    runningCount: 0,
    queuedCount: 0,
  };
  const gwDeps = {
    status: { protocolVersion: 1, persistence: 'sqlite', execution: 'debug_echo' },
    authenticate: async (token) => {
      if (token === 'desktop-tok' || token === 'device-tok') {
        return { scope, principalId: 'principal-1', requestId: 'req', traceId: 'tr' };
      }
      throw new Error('unauthenticated');
    },
    sessionDevice: async (token) =>
      token === 'device-tok'
        ? {
            deviceId: 'dev-b6',
            platform: 'android',
            deviceName: 'Pixel',
            grantSource: 'pairing',
            createdAt: new Date().toISOString(),
            lastSeenAt: new Date().toISOString(),
          }
        : null,
    readAttention: async () => baseAttention,
    attentionReads,
    conversations: {
      main: async () => ({ conversationId }),
      list: async () => [],
      create: async () => ({ conversationId }),
      get: async () => ({ conversationId }),
      messages: async () => ({ items: [] }),
      send: async () => ({}),
      cancel: async () => {},
      reconcile: async () => {},
      snapshot: async () => ({ cursor: '0', conversations: [], messages: [], turns: [] }),
      changes: async () => ({ items: [] }),
    },
  };

  const { caPem, leafCertPem, leafKeyPem } = createLocalCaAndLeafCert();
  const certFile = join(directory, 'b6-cert.pem');
  const keyFile = join(directory, 'b6-key.pem');
  await writeFile(certFile, leafCertPem, { mode: 0o600 });
  await writeFile(keyFile, leafKeyPem, { mode: 0o600 });
  const leafFp = createHash('sha256')
    .update(new X509Certificate(leafCertPem).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64url');

  const directGw = await startGateway(
    {
      surface: 'direct_access',
      host: '127.0.0.1',
      port: 0,
      allowedHosts: ['127.0.0.1'],
      tls: { certFile, keyFile },
    },
    gwDeps,
  );
  t.after(() => directGw.close());
  const loopbackGw = await startGateway({ surface: 'default', host: '127.0.0.1', port: 0 }, gwDeps);
  t.after(() => loopbackGw.close());

  // Before opening: unread on both Desktop and Mobile
  const before = await (
    await fetch(loopbackGw.url + '/v1/notifications', {
      headers: { authorization: 'Bearer desktop-tok' },
    })
  ).json();
  assert.equal(Boolean(before.items[0].seen), false);

  // Mobile marks read over direct_access
  const markRes = await pinnedHttpsRequest(directGw.url, '/v1/notifications/read', {
    method: 'POST',
    ca: caPem,
    expectedFp: leafFp,
    headers: { authorization: 'Bearer device-tok' },
    body: { conversationId, messageIds: [assistantMessageId] },
  });
  assert.equal(markRes.status, 200);
  assert.deepEqual(markRes.json, { ok: true });
  assert.equal(notifyCount, 1, 'must notify attentionReads subscribers for live sync');

  // Desktop sees seen === true immediately
  const afterDesktop = await (
    await fetch(loopbackGw.url + '/v1/notifications', {
      headers: { authorization: 'Bearer desktop-tok' },
    })
  ).json();
  assert.equal(afterDesktop.items[0].seen, true);

  // New attentionReads instance on same SQLite persists seen === true across restart
  const restartedReads = createAttentionReadReceipts(storage);
  const afterRestart = await restartedReads.annotate(ownerCtx, baseAttention);
  assert.equal(afterRestart.items[0].seen, true);

  // Host history discovery & resume remain 404 on direct_access
  const blockedList = await pinnedHttpsRequest(
    directGw.url,
    '/v1/chat/history-sessions?profileId=codex',
    {
      method: 'GET',
      ca: caPem,
      expectedFp: leafFp,
      headers: { authorization: 'Bearer device-tok' },
    },
  );
  assert.equal(blockedList.status, 404);
  const blockedResume = await pinnedHttpsRequest(directGw.url, '/v1/chat/history-sessions/resume', {
    method: 'POST',
    ca: caPem,
    expectedFp: leafFp,
    headers: { authorization: 'Bearer device-tok' },
    body: { profileId: 'codex', nativeSessionId: 'fake' },
  });
  assert.equal(blockedResume.status, 404);
});
