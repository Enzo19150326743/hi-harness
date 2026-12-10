import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { desktopAccounts } from '../../apps/desktop/dev/accounts.mjs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createManagedHarnesses } from '../../apps/runtime-service/dist/launch/managed-harnesses.js';

const token = () => randomBytes(32).toString('base64url');
const localAccount = (accountId, manageHarnesses) => ({
  tenantId: 'test-tenant',
  accountId,
  token: token(),
  ...(manageHarnesses === undefined ? {} : { manageHarnesses }),
});
async function start(t, accounts, extra = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hh-install-auth-'));
  const runtimeConfigPath = join(root, 'profiles.json');
  await writeFile(runtimeConfigPath, JSON.stringify({ profiles: [] }));
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0 },
      runtimeConfigPath,
      storage: { dataRoot: root },
      agent: { config: { workspaceRoot: join(root, 'agents') } },
      accounts,
    },
  );
  const calls = [];
  const probes = [];
  const installations = {
    discover: async (kind) => {
      probes.push(kind);
      return kind === 'codex' ? { command: '/test/codex', args: [], version: '1.0.0' } : undefined;
    },
    install: async (kind) => {
      calls.push(kind);
      return { version: '1.0.0' };
    },
    codexStatus: async () => ({ runningPath: '/test/codex', localAccountKey: 'test-account-key' }),
    selectCodex: async () => {
      calls.push('select');
    },
    updateCodex: async () => {
      calls.push('update');
    },
  };
  const managed = createManagedHarnesses(root, root, installations);
  const service = await startRuntimeService(config, {
    harnessInstallations: installations,
    connectManagedHarness: managed.connect,
    ...extra,
  });
  t.after(async () => {
    await service.stop();
    managed.close();
    await rm(root, { recursive: true, force: true });
  });
  const request = async (credential, path = '', body) => {
    const response = await fetch(service.url + '/v1/harness-installations' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'content-type': 'application/json',
        ...(credential ? { authorization: 'Bearer ' + credential } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { request, calls, probes, url: service.url };
}

test('zero-profile Runtime separates installation privileges from account-scoped connection', async (t) => {
  const admin = localAccount('operator', true),
    member = localAccount('member');
  const { request, calls, probes } = await start(t, [admin, member]);
  assert.equal((await request(undefined)).status, 401);
  const status = await request(member.token);
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, {
    pi: false,
    codex: true,
    opencode: false,
    openclaw: false,
    'claude-code': false,
    antigravity: false,
    dsh: false,
    canManage: false,
  });
  assert.equal((await request(member.token, '/codex')).status, 403);
  for (const kind of ['dsh']) {
    const before = probes.length;
    assert.deepEqual(await request(member.token, '/' + kind + '/status'), {
      status: 200,
      body: { [kind]: false, canManage: false },
    });
    assert.deepEqual(probes.slice(before), [kind]);
  }
  for (const action of ['install', 'select', 'update'])
    assert.equal((await request(member.token, '/codex/' + action, { value: '1.0.0' })).status, 403);
  const missing = await request(member.token, '/openclaw/connect', {});
  assert.equal(missing.status, 503);
  assert.deepEqual(calls, []);
  assert.equal((await request(admin.token)).body.canManage, true);
  assert.equal((await request(admin.token, '/codex')).body.localAccountKey, 'test-account-key');
  assert.equal((await request(member.token, '/dsh/install', {})).status, 403);
  assert.equal((await request(admin.token, '/pi/install', {})).status, 200);
  assert.equal((await request(admin.token, '/dsh/install', {})).status, 200);
  assert.deepEqual(calls, ['pi', 'dsh']);
});

test('a sole provisioned account has no implicit installation privilege', async (t) => {
  const account = localAccount('operator');
  const { request, calls } = await start(t, [account]);
  assert.equal((await request(account.token)).body.canManage, false);
  assert.equal((await request(account.token, '/pi/install', {})).status, 403);
  assert.deepEqual(calls, []);
});

test('custom authentication authorizes scoped connect independently of host management', async (t) => {
  const sso = localAccount('employee');
  const { request, calls } = await start(t, [sso], {
    authenticate: async (bearer) => {
      assert.equal(bearer, sso.token);
      return {
        scope: { tenantId: sso.tenantId, accountId: sso.accountId },
        principalId: sso.accountId,
        requestId: 'test',
        traceId: 'test',
      };
    },
    canManageHarnesses: async () => false,
    connectManagedHarness: async (control, scope, kind) => {
      assert.deepEqual(scope, {
        tenantId: sso.tenantId,
        accountId: sso.accountId,
        agentId: 'default',
      });
      const connection = await control.connection(scope);
      assert.ok(connection.endsWith('runtime-goals.json'));
      return kind + '-employee';
    },
  });
  assert.equal((await request(sso.token, '/pi/install', {})).status, 403);
  assert.deepEqual(await request(sso.token, '/opencode/connect', {}), {
    status: 200,
    body: { profileId: 'opencode-employee' },
  });
  assert.deepEqual(calls, []);
});

test('signed-in employee keeps account scope; only an owned desktop can use its device credential for installation', async (t) => {
  const device = localAccount('local-user', true);
  let employee;
  let pluginInstalls = 0;
  const { url, request, calls } = await start(t, [device], {
    latestPluginVersion: async () => '1.1.0',
    async installPluginPackage(name, target) {
      pluginInstalls++;
      const dir = join(target, 'node_modules', name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name,
          version: '1.0.0',
          hhPlugin: { kind: 'extension', entry: 'index.mjs' },
        }),
      );
      await writeFile(
        join(dir, 'index.mjs'),
        `export default {
        manifest:{id:'scope-test',kind:'extension',version:'1',contractVersion:1,implementation:'implemented'},
        async create(ctx){if(ctx.request.scope.accountId!==${JSON.stringify(employee)}) throw Error('Wrong account');}
      }`,
      );
    },
    accountLoginProviders: [
      {
        id: 'test-sso',
        label: 'Employee test provider',
        begin: async () => ({
          authorizationUrl: 'https://login.example.test/',
          complete: async () => ({
            subject: 'test-user',
            displayName: 'Test User',
            save: async (context) => {
              employee = context.scope.accountId;
            },
          }),
        }),
        isAuthenticated: async () => true,
        verifySession: async () => true,
      },
    ],
    connectManagedHarness: async (_, scope) => {
      assert.equal(scope.accountId, employee);
      return 'employee-opencode';
    },
  });
  async function auth(action, payload) {
    const res = await fetch(url + '/v1/auth/external/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const value = await res.json();
    assert.equal(res.status, 200, JSON.stringify(value));
    return value;
  }
  const flow = await auth('start', { providerId: 'test-sso' });
  const login = await auth('complete', { flowId: flow.flowId, secret: flow.secret });
  assert.equal(login.account.accountId, employee);
  assert.equal((await request(login.token)).body.canManage, false);

  const identity = JSON.stringify({
    token: login.token,
    agentId: login.agent.agentId,
    local: false,
  });
  for (const ownsManagementTarget of [false, true]) {
    const proxy = desktopAccounts({ url, token: device.token }, 'workspace', {
      requiresLogin: true,
      ownsManagementTarget,
    });
    const server = createServer((req, res) =>
      proxy.handler(
        () => origin,
        () => {},
        true,
      )(req, res, () => res.end()),
    );
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    t.after(() => new Promise((done) => server.close(done)));
    async function call(suffix, method, body = {}) {
      const path = suffix.startsWith('/plugins/') ? suffix : '/harness-installations' + suffix;
      const res = await fetch(origin + '/hh-api/v1' + path, {
        method,
        headers: {
          origin,
          'content-type': 'application/json',
          cookie: 'hh_desktop_session=' + Buffer.from(identity).toString('base64url'),
          'x-hh-identity': createHash('sha256').update(identity).digest('hex'),
        },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: await res.json() };
    }
    assert.equal(
      (await call('/plugins/install', 'POST', { spec: 'scope-test' })).status,
      ownsManagementTarget ? 200 : 403,
    );
    const updates = await call('/plugins/update', 'POST', { checkOnly: true });
    assert.equal(updates.status, ownsManagementTarget ? 200 : 403);
    if (ownsManagementTarget) {
      assert.equal(updates.body[0].name, 'scope-test');
      assert.equal(updates.body[0].status, 'available');
    }
    assert.equal((await call('', 'GET')).body.canManage, ownsManagementTarget);
    assert.deepEqual((await call('/dsh/status', 'GET')).body, {
      dsh: false,
      canManage: ownsManagementTarget,
    });
    assert.equal((await call('/pi/install', 'POST')).status, ownsManagementTarget ? 200 : 403);
    assert.equal((await call('/dsh/install', 'POST')).status, ownsManagementTarget ? 200 : 403);
    assert.deepEqual((await call('/opencode/connect', 'POST')).body, {
      profileId: 'employee-opencode',
    });
  }
  assert.equal(pluginInstalls, 1);
  assert.deepEqual(calls, ['pi', 'dsh']);
});

test('single-harness status endpoint checks antigravity readiness and desktop proxy routes allow it', async (t) => {
  const admin = localAccount('operator', true);
  let antigravityInstalled = false;
  const installations = {
    discover: async (kind) => {
      if (kind === 'codex') return { command: '/test/codex', args: [], version: '1.0.0' };
      if (kind === 'antigravity' && antigravityInstalled)
        return { command: '/test/agy', args: [], version: '1.5.26' };
      return undefined;
    },
    install: async (kind) => {
      if (kind === 'antigravity') antigravityInstalled = true;
      return { version: '1.5.26' };
    },
    codexStatus: async () => ({ runningPath: '/test/codex', localAccountKey: 'test-account-key' }),
    selectCodex: async () => {},
    updateCodex: async () => {},
  };
  const { request, url } = await start(t, [admin], { harnessInstallations: installations });
  assert.deepEqual(await request(admin.token, '/antigravity/status'), {
    status: 200,
    body: { antigravity: false, canManage: true },
  });
  assert.equal((await request(admin.token, '/unknown-kind/status')).status, 400);
  assert.equal((await request(admin.token, '/antigravity/install', {})).status, 200);
  assert.deepEqual(await request(admin.token, '/antigravity/status'), {
    status: 200,
    body: { antigravity: true, canManage: true },
  });

  const proxyIdentity = JSON.stringify({
    token: admin.token,
    agentId: 'default',
    local: true,
  });
  const proxy = desktopAccounts({ url, token: admin.token }, 'workspace', {
    requiresLogin: false,
    ownsManagementTarget: true,
  });
  const server = createServer((req, res) =>
    proxy.handler(
      () => origin,
      () => {},
      true,
    )(req, res, () => res.end()),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(() => new Promise((done) => server.close(done)));
  const proxied = await fetch(origin + '/hh-api/v1/harness-installations/antigravity/status', {
    headers: {
      origin,
      cookie: 'hh_desktop_session=' + Buffer.from(proxyIdentity).toString('base64url'),
      'x-hh-identity': createHash('sha256').update(proxyIdentity).digest('hex'),
    },
  });
  assert.equal(proxied.status, 200);
  assert.deepEqual(await proxied.json(), { antigravity: true, canManage: true });

  const proxiedClaude = await fetch(
    origin + '/hh-api/v1/harness-installations/claude-code/status',
    {
      headers: {
        origin,
        cookie: 'hh_desktop_session=' + Buffer.from(proxyIdentity).toString('base64url'),
        'x-hh-identity': createHash('sha256').update(proxyIdentity).digest('hex'),
      },
    },
  );
  assert.equal(proxiedClaude.status, 200);
  assert.deepEqual(await proxiedClaude.json(), { 'claude-code': false, canManage: true });
});
