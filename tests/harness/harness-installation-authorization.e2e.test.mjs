import { isolateAgyHome } from './antigravity-home.mjs';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createChatClient } from '../../packages/client-sdk/dist/index.js';
import { desktopAccounts } from '../../apps/desktop/dev/accounts.mjs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createManagedHarnesses } from '../../apps/runtime-service/dist/launch/managed-harnesses.js';
import { createHarnessInstallations } from '../../apps/runtime-service/dist/install/harness-tools.js';
import { writeCodexBinaries } from '../support/codex-package.mjs';
import { testDirectory } from '../support/test-directory.mjs';

const token = () => randomBytes(32).toString('base64url');
const progress = [
  {
    kind: 'dsh',
    attemptId: 'attempt-1',
    phase: 'downloading',
    download: { receivedBytes: 8192, totalBytes: 32768, totalKind: 'estimated' },
  },
  { kind: 'pi', attemptId: 'attempt-2', phase: 'checking' },
];
const plans = { dsh: { estimatedBytes: 32768, privateNode: true } };
const localAccount = (accountId, manageHarnesses) => ({
  tenantId: 'test-tenant',
  accountId,
  token: token(),
  ...(manageHarnesses === undefined ? {} : { manageHarnesses }),
});
async function start(t, accounts, extra = {}, profiles = []) {
  const root = await mkdtemp(join(tmpdir(), 'hh-install-auth-'));
  const runtimeConfigPath = join(root, 'profiles.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({ profiles: profiles.map((profile) => ({ cwd: root, ...profile })) }),
  );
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
    progress: () => progress,
    cancelInstall: async (kind, attemptId) => kind === 'dsh' && attemptId === 'attempt-1',
    installPlans: () => plans,
    discover: async (kind) => {
      probes.push(kind);
      return kind === 'codex' ? { command: '/test/codex', args: [], version: '1.0.0' } : undefined;
    },
    install: async (kind) => {
      calls.push(kind);
      return { command: join(root, kind), args: [], version: '1.0.0' };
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
  return { request, calls, probes, url: service.url, root };
}

test('Codex picker switches managed and npm executables without interrupting a running turn', async (t) => {
  const dir = await testDirectory('codex-picker-');
  const log = join(dir, 'sessions.jsonl');
  const source = String.raw`
    const fs = require('node:fs');
    const log = ${JSON.stringify(log)};
    if (process.argv.includes('--version')) console.log('codex-cli 0.171.0');
    else if (process.argv.includes('app-server') && !process.argv.includes('--help')) {
      const send = frame => console.log(JSON.stringify(frame));
      require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        const reply = result => send({ id, result });
        if (method === 'initialize') return reply({ userAgent: 'codex/0.171.0' });
        if (method === 'model/list') return reply({ data: [{ model: 'fixture', displayName: 'Fixture', isDefault: true }] });
        if (method === 'account/read') return reply({ requiresOpenaiAuth: false });
        if (method === 'config/read') return reply({ config: { model: 'fixture' } });
        if (method === 'thread/start' || method === 'thread/resume') {
          return reply({ thread: { id: params.threadId ?? require('node:crypto').randomUUID() }, model: 'fixture' });
        }
        if (method !== 'turn/start') return reply({});
        const label = params.input.map(item => item.text).join('').match(/test-(hold|npm|back)/)?.[1];
        const threadId = params.threadId, turnId = require('node:crypto').randomUUID();
        if (label) fs.appendFileSync(log, JSON.stringify({threadId, label, command:process.argv[1], pid:process.pid}) + '\n');
        reply({ turn: { id: turnId } });
        send({ method:'turn/started', params:{threadId,turn:{id:turnId}} });
        if (label === 'hold') while (!fs.existsSync(log + '.release')) await new Promise(resolve => setTimeout(resolve, 20));
        send({ method:'item/completed', params:{ threadId, turnId, item:{ type:'agentMessage', id:turnId, text:'fixture answer' } } });
        send({ method:'turn/completed', params:{threadId,turn:{id:turnId,status:'completed'}} });
      });
    }
  `;
  const managed = await writeCodexBinaries(
    join(dir, 'codex-cli', '0.171.0', 'bin'),
    '0.171.0',
    source,
  );
  const npm = join(
    dir,
    'npm prefix/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
  );
  const native = await writeCodexBinaries(dirname(npm), '0.171.0', source);
  if (native !== npm) await copyFile(native, npm);
  const pickerToken = randomBytes(32).toString('hex');
  const installations = createHarnessInstallations(
    dir,
    dir,
    {},
    {
      windowsCodexPickerToken: pickerToken,
      darwinLoginPathDirs: async () => [],
    },
  );
  const admin = localAccount('operator', true);
  const member = localAccount('member', false);
  const { request, url } = await start(
    t,
    [admin, member],
    { harnessInstallations: installations },
    [{ profileId: 'codex', kind: 'codex', requireConnection: true, codexHome: dir }],
  );
  const client = createChatClient({
    async request(path, method = 'GET', body) {
      const response = await fetch(url + path, {
        method,
        headers: { authorization: 'Bearer ' + admin.token, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
      });
      const data = await response.json();
      assert.equal(response.status, 200, path + JSON.stringify(data));
      return data;
    },
  });
  const events = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  const startTurn = async (label) => {
    const { conversationId } =
      label === 'hold'
        ? await client.main('codex')
        : await client.createHistoryDraft('codex', 'picker-' + label);
    await client.send(conversationId, 'test-' + label, label);
    return conversationId;
  };
  const finish = (id) =>
    t.waitFor(
      async () => {
        const chat = await client.get(id);
        assert.equal(chat.status, 'succeeded');
        return chat.nativeSessionId;
      },
      { timeout: 10000 },
    );
  const active = await startTurn('hold');
  try {
    await t.waitFor(async () => assert.equal((await events())[0].command, managed), {
      timeout: 12000,
    });
    const select = (body) => request(admin.token, '/codex/select', body);
    const picked = { value: npm, pickerToken };
    assert.equal((await request(member.token, '/codex/select', picked)).status, 403);
    assert.equal((await select({ value: npm })).status, 400);
    assert.equal((await select({ ...picked, pickerToken: '0'.repeat(64) })).status, 400);
    assert.equal((await select(picked)).status, 200);
    const npmThread = await finish(await startTurn('npm'));
    await client.selectCodexEntry(managed);
    const managedThread = await finish(await startTurn('back'));
    const running = await client.get(active);
    assert.equal(running.status, 'running');
    // Background title generation can also see the prompt. Check the actual conversation threads.
    const threads = [running.nativeSessionId, npmThread, managedThread];
    const records = (await events()).filter((event) => threads.includes(event.threadId));
    assert.deepEqual(
      records.map(({ label, command }) => [label, command]),
      [
        ['hold', managed],
        ['npm', npm],
        ['back', managed],
      ],
    );
    assert.equal(new Set(records.map(({ pid }) => pid)).size, 3);
  } finally {
    await writeFile(log + '.release', '');
  }
  await finish(active);
});

test('Gemini and Antigravity recover from corrupt keys and refresh custom CLI connections', async (t) => {
  const admin = localAccount('operator', true);
  const member = localAccount('member', false);
  const server = createServer((req, res) => {
    const key = req.headers['x-goog-api-key'];
    if (key !== 'first' && key !== 'second') return res.writeHead(401).end();
    res.writeHead(200).end(
      JSON.stringify({
        models: [
          { name: 'models/gemini-catalog-' + key, supportedGenerationMethods: ['generateContent'] },
        ],
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const home = await mkdtemp(join(tmpdir(), 'hh-setup-home-'));
  const envNames = [
    'HOME',
    'USERPROFILE',
    'GEMINI_API_KEY',
    'GEMINI_API_BASE_URL',
    'GOOGLE_GEMINI_BASE_URL',
  ];
  const original = new Map(envNames.map((name) => [name, process.env[name]]));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_BASE_URL = endpoint;
  process.env.GOOGLE_GEMINI_BASE_URL = endpoint;
  t.after(async () => {
    server.close();
    await rm(home, { recursive: true, force: true });
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const kinds = ['antigravity', 'gemini'];
  const args = (kind) => [
    fileURLToPath(
      new URL(
        '../../packages/harness-driver-' + kind + '/tests/fixtures/mock-acp.mjs',
        import.meta.url,
      ),
    ),
    kind === 'gemini' ? '--acp' : 'acp',
  ];
  const profiles = kinds.flatMap((kind) => [
    { profileId: kind, kind },
    { profileId: kind + '-custom', kind, command: process.execPath, commandArgs: args(kind) },
  ]);
  const { root, request, url } = await start(
    t,
    [admin, member],
    {
      harnessInstallations: {
        discover: async (kind) =>
          kinds.includes(kind)
            ? { command: process.execPath, args: args(kind), version: '1.0.0' }
            : undefined,
      },
    },
    profiles,
  );
  const catalog = async (id) => {
    const result = await fetch(url + '/v1/runtime-profiles/' + id + '/models', {
      headers: { authorization: 'Bearer ' + admin.token },
    });
    assert.equal(result.status, 200);
    const models = await result.json();
    assert.ok(models.length > 0);
    return models.map((model) => model.id).filter((id) => id.startsWith('gemini-catalog-'));
  };
  await mkdir(join(root, 'auth'), { recursive: true });
  for (const kind of kinds) {
    const statusPath = '/' + kind + '/setup';
    const changePath = '/' + kind + '/configure';
    const file = join(root, 'auth', kind + '.json');
    const damaged = kind === 'gemini' ? 'x'.repeat(1_048_577) : '{"api-key":"private-truncated';
    await writeFile(file, damaged, { mode: 0o600 });
    const status = await request(admin.token, statusPath);
    assert.equal(status.status, 200);
    assert.equal(status.body.savedCredentialUnreadable, true);
    assert.ok(!JSON.stringify(status.body).includes('private-truncated'));
    const check = async (expected) => {
      for (const id of [kind, kind + '-custom']) assert.deepEqual(await catalog(id), expected, id);
    };
    await check([]);
    assert.equal((await request(member.token, changePath, { clear: true })).status, 403);
    const rejected = await request(admin.token, changePath, { apiKey: 'first' });
    assert.equal(rejected.body.status, 'failed');
    assert.equal(rejected.body.setup.savedCredentialUnreadable, true);
    assert.ok((await readFile(file, 'utf8')) === damaged);
    const cache = join(home, '.gemini', 'antigravity-cli', 'cache');
    await mkdir(cache, { recursive: true });
    const override = join(cache, 'acp-auth-state.json');
    const contents = JSON.stringify({ methodId: 'gemini-api-key' });
    for (const key of [undefined, 'first', 'second', undefined]) {
      await writeFile(override, contents);
      const result = await request(
        admin.token,
        changePath,
        key ? { apiKey: key } : { clear: true },
      );
      assert.equal(result.body.status, 'completed');
      assert.ok(!result.body.setup.savedCredentialUnreadable);
      if (!key && kind === 'antigravity')
        await assert.rejects(readFile(override), { code: 'ENOENT' });
      else assert.equal(await readFile(override, 'utf8'), contents);
      await check(key ? ['gemini-catalog-' + key] : []);
    }
  }
});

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
    gemini: false,
    workbuddy: false,
    dsh: false,
    'qwen-code': false,
    trae: false,
    kimi: false,
    canManage: false,
  });
  assert.equal((await request(member.token, '/codex')).status, 403);
  const beforePoll = probes.length;
  assert.equal((await request(member.token, '/progress')).status, 403);
  assert.deepEqual(await request(admin.token, '/progress'), { status: 200, body: progress });
  const cancel = '/dsh/install/cancel';
  const current = { attemptId: 'attempt-1' };
  assert.equal((await request(member.token, cancel, current)).status, 403);
  assert.equal((await request(admin.token, cancel, {})).status, 400);
  assert.equal((await request(admin.token, cancel, { attemptId: 'stale' })).status, 400);
  assert.deepEqual(await request(admin.token, cancel, current), { status: 200, body: {} });
  assert.equal(probes.length, beforePoll);
  assert.equal((await request(member.token, '/opencode/setup')).status, 403);
  assert.equal((await request(member.token, '/gemini/setup')).status, 403);
  assert.equal((await request(member.token, '/workbuddy/install/cancel', current)).status, 403);
  assert.equal((await request(member.token, '/workbuddy/setup')).status, 403);
  assert.equal((await request(member.token, '/workbuddy/configure', {})).status, 403);
  assert.equal((await request(member.token, '/workbuddy/configure/cancel', {})).status, 403);
  assert.equal((await request(admin.token, '/workbuddy/configure', {})).body.status, 'failed');
  assert.equal((await request(member.token, '/antigravity/setup')).status, 403);
  assert.equal((await request(member.token, '/kimi/setup')).status, 403);
  assert.equal((await request(member.token, '/kimi/configure', {})).status, 403);
  assert.equal((await request(member.token, '/kimi/configure/cancel', {})).status, 403);
  assert.equal(
    (await request(member.token, '/antigravity/configure', { clear: true })).status,
    403,
  );
  for (const kind of ['dsh', 'claude-code', 'workbuddy']) {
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
  const adminStatus = (await request(admin.token)).body;
  assert.equal(adminStatus.canManage, true);
  assert.deepEqual(adminStatus.installPlans, plans);
  assert.equal((await request(admin.token, '/codex')).body.localAccountKey, 'test-account-key');
  assert.equal((await request(member.token, '/dsh/install', {})).status, 403);
  assert.equal((await request(admin.token, '/pi/install', {})).status, 200);
  assert.equal((await request(admin.token, '/dsh/install', {})).status, 200);
  assert.deepEqual(calls, ['pi', 'dsh']);
});

test('only a private single-owner Runtime reuses the host OpenCode environment', async (t) => {
  const owner = localAccount('operator', true);
  const member = localAccount('member');
  const original = process.env;
  const host = await mkdtemp(join(tmpdir(), 'hh-opencode-home-'));
  t.after(async () => {
    process.env = original;
    await rm(host, { recursive: true, force: true });
  });
  process.env = {
    ...original,
    XDG_CONFIG_HOME: host,
    OPENCODE_AUTH_CONTENT: 'fixture',
    OPENCODE_CONFIG_CONTENT: '{}',
  };
  const script = join(host, 'opencode.cjs');
  await writeFile(
    script,
    "console.log(process.env.OPENCODE_AUTH_CONTENT === 'fixture' ? '[{}]' : '[]')",
  );
  const installations = {
    discover: async () => ({ command: process.execPath, args: [script], version: '2.4.6' }),
  };
  for (const accounts of [[owner], [owner, member], [member]]) {
    const root = await mkdtemp(join(host, 'runtime-'));
    const managed = createManagedHarnesses(root, root, installations);
    t.after(() => managed.close());
    let env;
    const { request } = await start(t, accounts, {
      harnessInstallations: installations,
      openCodeSetup: managed.openCodeSetup,
      connectManagedHarness: (control, scope, kind) =>
        managed.connect(
          {
            ...control,
            register: (profile) => {
              env = profile.driver.options.env;
            },
          },
          scope,
          kind,
        ),
    });
    const shared = accounts.length > 1 || accounts[0] === member;
    const { token } = accounts[0];
    assert.equal((await request(token, '/opencode/connect', {})).status, 200);
    if (shared) {
      assert.notEqual(env.XDG_CONFIG_HOME, host);
      assert.ok(env.HOME.startsWith(root));
      assert.equal(env.OPENCODE_AUTH_CONTENT, undefined);
      assert.equal(env.OPENCODE_CONFIG_CONTENT, undefined);
    } else {
      assert.equal(env.XDG_CONFIG_HOME, host);
      assert.equal(env.OPENCODE_AUTH_CONTENT, 'fixture');
    }
    if (accounts[0] === owner) {
      const status = await request(token, '/opencode/setup');
      assert.equal(status.status, 200);
      assert.equal(status.body.hasCredentials, !shared);
      assert.equal(status.body.command.includes('XDG_CONFIG_HOME'), shared);
    }
  }
});

test('An incompatible OpenCode CLI is detected separately from a usable local connection', async (t) => {
  const member = localAccount('member');
  const unsupportedOpenCode = { version: '3.0.0', managedVersion: '2.x' };
  const temp = await mkdtemp(join(tmpdir(), 'hh-opencode-connect-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const installations = {
    discover: async (kind) =>
      kind === 'opencode'
        ? { command: '/fixture/opencode', args: [], version: '3.0.0', unsupportedOpenCode }
        : undefined,
  };
  const managed = createManagedHarnesses(temp, temp, installations);
  t.after(() => managed.close());
  const { request } = await start(t, [member], {
    harnessInstallations: installations,
    connectManagedHarness: managed.connect,
  });
  const status = await request(member.token, '/opencode/status');
  assert.deepEqual(status, {
    status: 200,
    body: { opencode: false, unsupportedOpenCode, canManage: false },
  });
  assert.deepEqual((await request(member.token)).body.unsupportedOpenCode, unsupportedOpenCode);
  assert.equal((await request(member.token, '/opencode/install', {})).status, 403);
  assert.equal((await request(member.token, '/opencode/connect', {})).status, 503);
  await assert.rejects(
    managed.connect(
      {},
      { tenantId: 'test-tenant', accountId: 'member', agentId: 'default' },
      'opencode',
    ),
    /opencode_version_unsupported/,
  );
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
      assert.equal(await control.useHostOpenCode(scope), false);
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
  await isolateAgyHome(t);
  const device = localAccount('local-user', true);
  let employee;
  let pluginInstalls = 0;
  const { url, request, calls } = await start(t, [device], {
    latestPluginVersion: async () => '1.1.0',
    async installPluginPackage(name, target) {
      pluginInstalls++;
      const version = '1.0.0';
      const dir = join(target, 'node_modules', name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name,
          version,
          hhPlugin: { kind: 'extension', entry: 'index.mjs' },
        }),
      );
      await writeFile(
        join(dir, 'index.mjs'),
        `export default {
        manifest:{id:'scope-test',kind:'extension',version:${JSON.stringify(version)},contractVersion:1,implementation:'implemented'},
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
    const client = createChatClient({
      async request(path, method = 'GET', body) {
        const response = await call(path.slice('/v1/harness-installations'.length), method, body);
        assert.equal(response.status, ownsManagementTarget ? 200 : 403, method + ' ' + path);
        return response.body;
      },
    });
    const snapshots = await client.harnessInstallProgress();
    if (ownsManagementTarget) assert.deepEqual(snapshots, progress);
    assert.equal((await call('/progress', 'POST')).status, 403);
    for (const kind of ['antigravity', 'gemini']) {
      const setup = await client.harnessSetupStatus(kind);
      const cleared = await client.configureGemini({ clear: true }, kind);
      if (ownsManagementTarget) {
        assert.equal(setup.kind, kind);
        assert.equal(cleared.status, 'completed');
        assert.equal(cleared.setup.kind, kind);
      }
    }
    assert.deepEqual((await call('/dsh/status', 'GET')).body, {
      dsh: false,
      canManage: ownsManagementTarget,
    });
    assert.equal((await call('/pi/install', 'POST')).status, ownsManagementTarget ? 200 : 403);
    assert.equal((await call('/dsh/install', 'POST')).status, ownsManagementTarget ? 200 : 403);
    assert.equal(
      (await call('/claude-code/install', 'POST')).status,
      ownsManagementTarget ? 200 : 403,
    );
    assert.deepEqual((await call('/opencode/connect', 'POST')).body, {
      profileId: 'employee-opencode',
    });
  }
  assert.equal(pluginInstalls, 1);
  assert.deepEqual(calls, ['pi', 'dsh', 'claude-code']);
});

test('the desktop proxy supports Antigravity setup and WorkBuddy and Claude Code installation and recheck', async (t) => {
  const home = await isolateAgyHome(t);
  const cli = join(home, 'fake.cjs');
  const link =
    'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=fixture';
  await writeFile(
    cli,
    `
 const fs=require('node:fs');
 if(process.argv[2]==='login'){
 if(fs.existsSync('signed-in'))console.log('private account');
 else {console.error('not signed in');process.exitCode=1;}
 }else if(process.argv.slice(2).join(' ')==='acp --login'){
 console.log('${link}');
 if(fs.readFileSync(0,'utf8')==='4/example\\n')fs.writeFileSync('signed-in','yes');
 else process.exitCode=1;
 }else process.exitCode=1;
 `,
  );
  let available = false;
  const admin = localAccount('operator', true);
  const member = localAccount('member');
  let antigravityInstalled = false;
  let workBuddyInstalled = false;
  const workBuddyEntry = { command: process.execPath, args: ['codebuddy'], version: '2.191.3' };
  let claudeInstalled = false;
  let qwenInstalled = false;
  let traeInstalled = false;
  let kimiInstalled = false;
  const claudeEntry = { command: "/test/Ada's tools/claude.exe", args: [], version: '2.1.348' };
  let qwenEntry = {
    command: "/test/Ada's tools/node",
    args: ["/test/Ada's tools/qwen/cli-entry.js"],
    version: '0.30.9',
  };
  let kimiEntry = {
    command: "/test/Ada's tools/node",
    args: ["/test/Ada's tools/kimi/main.mjs"],
    version: '2.11.0',
  };
  let traeEntry = { command: "/test/Ada's tools/traecli", args: [], version: '0.226.0' };
  const installations = {
    cancelInstall: async (kind, attemptId) => kind === 'workbuddy' && attemptId === 'download-id',
    discover: async (kind) => {
      if (kind === 'codex') return { command: '/test/codex', args: [], version: '1.0.0' };
      if (kind === 'antigravity' && antigravityInstalled)
        return available
          ? { command: process.execPath, args: [cli], version: '1.5.31' }
          : { command: '/test/agy', args: [], version: '1.5.26' };
      if (kind === 'claude-code' && claudeInstalled) return claudeEntry;
      if (kind === 'workbuddy' && workBuddyInstalled) return workBuddyEntry;
      if (kind === 'qwen-code' && qwenInstalled) return qwenEntry;
      if (kind === 'trae' && traeInstalled) return traeEntry;
      if (kind === 'kimi' && kimiInstalled) return kimiEntry;
      return undefined;
    },
    install: async (kind) => {
      if (kind === 'antigravity') antigravityInstalled = true;
      if (kind === 'workbuddy') {
        workBuddyInstalled = true;
        return workBuddyEntry;
      }
      if (kind === 'claude-code') {
        claudeInstalled = true;
        return claudeEntry;
      }
      if (kind === 'qwen-code') {
        qwenInstalled = true;
        return qwenEntry;
      }
      if (kind === 'kimi') {
        kimiInstalled = true;
        return kimiEntry;
      }
      if (kind === 'trae') {
        traeInstalled = true;
        return traeEntry;
      }
      return { version: '1.5.26' };
    },
    codexStatus: async () => ({ runningPath: '/test/codex', localAccountKey: 'test-account-key' }),
    selectCodex: async () => {},
    updateCodex: async () => {},
  };
  const { request, url } = await start(t, [admin, member], { harnessInstallations: installations });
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

  const client = createChatClient({
    async request(path, method, body) {
      const response = await fetch(origin + '/hh-api' + path, {
        method,
        headers: {
          origin,
          cookie: 'hh_desktop_session=' + Buffer.from(proxyIdentity).toString('base64url'),
          'x-hh-identity': createHash('sha256').update(proxyIdentity).digest('hex'),
          'content-type': 'application/json',
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      assert.equal(response.status, 200);
      return response.json();
    },
  });
  const setup = await client.harnessSetupStatus('antigravity');
  assert.equal((await request(member.token, '/workbuddy/install', {})).status, 403);
  assert.equal((await client.harnessInstallation('workbuddy')).workbuddy, false);
  await client.cancelHarnessInstall('workbuddy', 'download-id');
  assert.deepEqual(await client.installHarness('workbuddy'), { version: '2.191.3' });
  assert.equal((await client.harnessInstallation('workbuddy')).workbuddy, true);
  assert.equal((await client.harnessSetupStatus('workbuddy')).localRuntime, false);
  assert.equal((await client.startWorkBuddyLogin()).status, 'failed');
  assert.equal(setup.kind, 'antigravity');
  assert.equal(setup.installed, true);
  assert.equal(
    (await request(member.token, '/antigravity/configure', { action: 'start' })).status,
    403,
  );
  assert.equal(
    (await request(admin.token, '/antigravity/configure', { action: 'start', clear: true })).status,
    400,
  );
  assert.equal((await client.antigravityLogin({ action: 'check' })).phase, 'unverified');
  assert.equal((await client.antigravityLogin({ action: 'start' })).phase, 'unverified');
  for (const action of ['complete', 'cancel', 'status']) {
    const body = {
      action,
      flowId: '00000000-0000-4000-8000-000000000000',
      ...(action === 'complete' ? { answer: 'mock' } : {}),
    };
    assert.equal((await request(member.token, '/antigravity/configure', body)).status, 403);
    assert.equal((await client.antigravityLogin(body)).phase, 'failed');
  }
  available = true;
  const cache = join(home, '.gemini', 'antigravity-cli', 'cache');
  await mkdir(cache, { recursive: true });
  const override = join(cache, 'acp-auth-state.json');
  const key = JSON.stringify({ methodId: 'gemini-api-key' });
  await writeFile(override, key);
  const waiting = await client.antigravityLogin({ action: 'start' });
  assert.deepEqual(waiting, { phase: 'waiting', url: link, flowId: waiting.flowId });
  const complete = { action: 'complete', flowId: waiting.flowId, answer: '4/example' };
  assert.equal((await request(member.token, '/antigravity/configure', complete)).status, 403);
  assert.deepEqual(await client.antigravityLogin(complete), { phase: 'signedIn' });
  await assert.rejects(readFile(override), { code: 'ENOENT' });
  await writeFile(override, key);
  process.env.GEMINI_API_KEY = 'fixture';
  assert.deepEqual(await client.antigravityLogin({ action: 'start' }), { phase: 'signedIn' });
  assert.equal(await readFile(override, 'utf8'), key);
  delete process.env.GEMINI_API_KEY;
  const cleared = await client.configureGemini({ clear: true }, 'antigravity');
  await assert.rejects(readFile(override), { code: 'ENOENT' });
  assert.equal(cleared.status, 'completed');
  assert.equal(cleared.setup.kind, 'antigravity');
  for (const body of [{ apiKey: ' ' }, { apiKey: 'sample', clear: true }, { apiKey: 'bad\nkey' }]) {
    assert.equal((await request(admin.token, '/antigravity/configure', body)).status, 400);
  }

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
  assert.equal((await request(member.token, '/claude-code/install', {})).status, 403);
  assert.equal(claudeInstalled, false);
  assert.deepEqual(await client.installHarness('claude-code'), { version: '2.1.348' });
  const expectedLogin =
    process.platform === 'win32'
      ? "& '/test/Ada''s tools/claude.exe' auth login"
      : "'/test/Ada'\\''s tools/claude.exe' auth login";
  for (const status of [
    await client.harnessInstallation('claude-code'),
    await client.harnessInstallations(),
  ]) {
    assert.equal(status['claude-code'], true);
    assert.equal(status.claudeCodeLoginCommand, expectedLogin);
  }
  for (const path of ['', '/claude-code/status']) {
    const { body } = await request(member.token, path);
    assert.equal(body['claude-code'], true);
    assert.ok(!('claudeCodeLoginCommand' in body));
  }

  assert.equal((await request(member.token, '/qwen-code/install', {})).status, 403);
  assert.deepEqual(await client.installHarness('qwen-code'), { version: '0.30.9' });
  const expectedQwenManaged =
    process.platform === 'win32'
      ? "& '/test/Ada''s tools/node' '/test/Ada''s tools/qwen/cli-entry.js'"
      : "'/test/Ada'\\''s tools/node' '/test/Ada'\\''s tools/qwen/cli-entry.js'";
  for (const status of [
    await client.harnessInstallation('qwen-code'),
    await client.harnessInstallations(),
  ]) {
    assert.equal(status['qwen-code'], true);
    assert.equal(status.qwenCodeSignInCommand, expectedQwenManaged);
  }
  for (const path of ['', '/qwen-code/status']) {
    const { body } = await request(member.token, path);
    assert.equal(body['qwen-code'], true);
    assert.ok(!('qwenCodeSignInCommand' in body));
  }
  qwenEntry = { command: '/test/qwen', args: [], version: '0.30.9' };
  assert.equal(
    (await client.harnessInstallation('qwen-code')).qwenCodeSignInCommand,
    process.platform === 'win32' ? "& '/test/qwen'" : "'/test/qwen'",
  );

  assert.equal((await request(member.token, '/kimi/install', {})).status, 403);
  assert.deepEqual(await client.installHarness('kimi'), { version: '2.11.0' });
  const expectedKimiManaged =
    process.platform === 'win32'
      ? "& '/test/Ada''s tools/node' '/test/Ada''s tools/kimi/main.mjs' login"
      : "'/test/Ada'\\''s tools/node' '/test/Ada'\\''s tools/kimi/main.mjs' login";
  for (const status of [
    await client.harnessInstallation('kimi'),
    await client.harnessInstallations(),
  ]) {
    assert.equal(status.kimi, true);
    assert.equal(status.kimiLoginCommand, expectedKimiManaged);
  }
  for (const path of ['', '/kimi/status']) {
    const { body } = await request(member.token, path);
    assert.equal(body.kimi, true);
    assert.ok(!('kimiLoginCommand' in body));
  }
  const kimiSetup = await client.harnessSetupStatus('kimi');
  assert.equal(kimiSetup.kind, 'kimi');
  assert.equal(kimiSetup.installed, true);
  assert.equal(kimiSetup.commandHint, expectedKimiManaged);

  assert.equal((await request(member.token, '/trae/install', {})).status, 403);
  assert.deepEqual(await client.installHarness('trae'), { version: '0.226.0' });
  const expectedTraeManaged =
    process.platform === 'win32'
      ? "& '/test/Ada''s tools/traecli' login"
      : "'/test/Ada'\\''s tools/traecli' login";
  for (const status of [
    await client.harnessInstallation('trae'),
    await client.harnessInstallations(),
  ]) {
    assert.equal(status.trae, true);
    assert.equal(status.traeSignInCommand, expectedTraeManaged);
    assert.equal(status.traeLoginStatus, 'unknown');
    assert.equal(status.traeModelStatus, 'unknown');
  }
  for (const path of ['', '/trae/status']) {
    const { body } = await request(member.token, path);
    assert.equal(body.trae, true);
    assert.ok(!('traeSignInCommand' in body));
    assert.ok(!('traeLoginStatus' in body));
    assert.ok(!('traeModelStatus' in body));
  }
  traeEntry = { command: '/test/traecli', args: [], version: '0.226.0' };
  assert.equal(
    (await client.harnessInstallation('trae')).traeSignInCommand,
    process.platform === 'win32' ? "& '/test/traecli' login" : "'/test/traecli' login",
  );
});
