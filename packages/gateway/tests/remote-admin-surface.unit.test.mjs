import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { startGateway, startHubLoopbackGateway } from '../dist/server.js';

function httpGet(baseUrl, path, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl);
    const req = http.request(
      {
        hostname: u.hostname,
        port: Number(u.port),
        path,
        method: 'GET',
        headers,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function createDeps({ adminToken, deviceToken }) {
  const scope = { tenantId: 't1', accountId: 'a1', agentId: 'agent-1' };
  return {
    acceptsAccountToken: (token) => token === adminToken || token === deviceToken,
    conversations: {
      list: async () => [],
    },
    authenticate: async (token) => {
      if (token === adminToken || token === deviceToken) {
        return { principalId: 'p1', scope, requestId: 'r1', traceId: 't1' };
      }
      throw new Error('unauthenticated');
    },
    canManageHost: async (credential) => credential === adminToken,
    sessionDevice: async (token) =>
      token === deviceToken
        ? {
            deviceId: 'dev-1',
            deviceName: 'Phone',
            createdAt: new Date().toISOString(),
            online: true,
          }
        : null,
    directAccess: {
      runtimeId: 'rt-1',
      status: async () => ({
        enabled: false,
        state: 'disabled',
        endpoints: [],
        port: 0,
      }),
      updateSettings: async () => ({
        enabled: false,
        state: 'disabled',
        endpoints: [],
        port: 0,
      }),
      buildPairingTicket: async () => ({
        pairingUri: 'hh://pair',
        expiresAt: new Date().toISOString(),
      }),
    },
    accounts: {
      listDevices: async () => [],
    },
    status: {
      protocolVersion: 1,
      execution: 'external',
      persistence: 'sqlite',
      runtimeMode: 'remote',
      capabilities: { codexBrowserAuth: true, modelProviders: true },
    },
  };
}

test('GET /v1/status exposes runtimeMode and capabilities, and lan exposure allows admin management while blocking device sessions', async () => {
  const adminToken = 'admin-secret-token-1234567890';
  const deviceToken = 'device-secret-token-1234567890';
  const handle = await startGateway(
    {
      host: '127.0.0.1',
      port: 0,
      exposure: 'trusted-proxy',
      publicUrl: 'https://hh.example.com',
    },
    createDeps({ adminToken, deviceToken }),
  );
  try {
    const base = handle.nativeUrl;
    const statusRes = await httpGet(base, '/v1/status', {
      Host: 'hh.example.com',
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(statusRes.status, 200);
    const statusJson = JSON.parse(statusRes.body);
    assert.equal(statusJson.runtimeMode, 'remote');
    assert.equal(statusJson.capabilities?.codexBrowserAuth, true);
    assert.equal(statusJson.capabilities?.modelProviders, true);

    const adminDirect = await httpGet(base, '/v1/direct-access/status', {
      Host: 'hh.example.com',
      Authorization: `Bearer ${adminToken}`,
      'X-HH-Host-Credential': adminToken,
    });
    assert.equal(adminDirect.status, 200);

    const deviceDirect = await httpGet(base, '/v1/direct-access/status', {
      Host: 'hh.example.com',
      Authorization: `Bearer ${deviceToken}`,
      'X-HH-Host-Credential': adminToken,
    });
    assert.equal(deviceDirect.status, 403);

    const unauthDevices = await httpGet(base, '/v1/devices', {
      Host: 'hh.example.com',
      Authorization: `Bearer ${deviceToken}`,
    });
    assert.equal(unauthDevices.status, 403);

    const adminDevices = await httpGet(base, '/v1/devices', {
      Host: 'hh.example.com',
      Authorization: `Bearer ${adminToken}`,
    });
    assert.equal(adminDevices.status, 200);
  } finally {
    await handle.close();
  }
});

test('direct_access surface always blocks host management with 404 even with admin token', async () => {
  const adminToken = 'admin-secret-token-1234567890';
  const deviceToken = 'device-secret-token-1234567890';
  const handle = await startHubLoopbackGateway(createDeps({ adminToken, deviceToken }));
  try {
    const res = await httpGet(handle.nativeUrl, '/v1/direct-access/status', {
      Host: new URL(handle.nativeUrl).host,
      Authorization: `Bearer ${adminToken}`,
      'X-HH-Host-Credential': adminToken,
    });
    assert.equal(res.status, 404);
  } finally {
    await handle.close();
  }
});

test('an authenticated heartbeat works while the initial sync cursor is pending', async () => {
  const adminToken = 'a'.repeat(32);
  const deps = createDeps({ adminToken });
  const cursor = Promise.withResolvers();
  deps.conversations.syncCursor = () => cursor.promise;
  deps.conversations.resume = async () => {};
  deps.conversations.changes = async () => ({ changes: [] });
  const server = await startGateway({ host: '127.0.0.1', port: 0 }, deps);
  const socket = new WebSocket(new URL('/v1/sync', server.nativeUrl.replace('http:', 'ws:')));
  try {
    const reply = await new Promise((resolve, reject) => {
      socket.onopen = () =>
        socket.send(JSON.stringify({ type: 'auth', token: adminToken, mode: 'invalidate' }));
      socket.onerror = reject;
      socket.onmessage = ({ data }) => {
        const { type } = JSON.parse(data);
        if (type === 'ready') socket.send(JSON.stringify({ type: 'ping' }));
        else resolve(type);
      };
    });
    assert.equal(reply, 'pong');
  } finally {
    cursor.resolve('0');
    socket.close();
    await server.close();
  }
});
