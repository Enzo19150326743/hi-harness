import assert from 'node:assert/strict';
import test from 'node:test';
import { appendFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import {
  pluginInstallOptions,
  pluginPackageSpec,
  pluginUpdateCommand,
} from '@hi-harness/contracts';
import { createPluginHost } from '../../packages/plugin-sdk/dist/index.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { testDirectory } from '../support/test-directory.mjs';
import { runtime, token, other } from '../support/npm-runtime.mjs';

function release(t, definition, metadata) {
  const key = randomUUID();
  const trace = { log: [], bus: new EventTarget(), ticks: 0, authorized: false };
  globalThis[key] = trace;
  t.after(() => {
    delete globalThis[key];
  });
  const versions = { latest: '1.0.0' };
  async function install(spec, target) {
    const { name, version = '1.0.0' } = pluginPackageSpec(spec);
    const dir = join(target, 'node_modules', name);
    await mkdir(dir, { recursive: true });
    const {
      capabilities = [],
      kind = 'extension',
      id = name,
      manifestVersion = version,
      ...params
    } = metadata(version, name);
    const manifest = {
      id,
      kind,
      implementation: 'implemented',
      contractVersion: 1,
      version: manifestVersion,
      capabilities,
    };
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name,
        version,
        type: 'module',
        hhPlugin: { kind, entry: 'index.js', ...params },
      }),
    );
    await writeFile(
      join(dir, 'index.js'),
      [
        "class ChannelError extends Error {constructor(code){super(code);this.name='ChannelError';this.code=code;}}",
        'const manifest=' + JSON.stringify(manifest) + ', version=manifest.version;',
        'const trace=globalThis[' + JSON.stringify(key) + ']; trace.log.push("import "+version);',
        'export default (' + definition.toString() + ')();',
      ].join('\n'),
    );
  }
  return { install, latestVersion: async () => versions.latest, versions, trace };
}

function channel() {
  return {
    manifest,
    presentation: {
      name: 'Sample channel ' + version,
      description: 'Test connector',
      logo: '',
      sources: [],
      summary: 'Test',
      permissions: [],
      abilities: [],
    },
    authorization: {
      async begin() {
        return {
          flowId: 'sample-flow',
          url: 'https://example.com/auth',
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        };
      },
      async status() {
        trace.authorized = true;
        return 'ready';
      },
      async revoke() {
        trace.authorized = false;
      },
    },
    async create(ctx) {
      let subscriptions = [];
      return {
        capabilities: () => ({ ingress: [], outbound: false, resumable: true }),
        async start(connection) {
          if (!trace.authorized) throw new ChannelError('unauthorized');
          trace.log.push('start ' + version);
          if (version === '3.0.0') throw Error('bad adapter');
          subscriptions = (await ctx.loadCheckpoint(connection.connectionId)) ?? [];
          trace.id = connection.connectionId;
        },
        async stop() {
          trace.log.push('stop ' + version);
        },
        async discover() {
          return { items: [{ id: 'news', name: 'News', description: 'Sample' }] };
        },
        async configure(change) {
          subscriptions =
            change.action === 'subscribe' ? [{ id: 'news', label: 'News', scope: 'demo' }] : [];
          await ctx.saveCheckpoint(trace.id, subscriptions);
        },
        async settings() {
          return { subscriptions, listener: 'receiving' };
        },
      };
    },
  };
}

test('channel setup scopes credentials and routes to one assistant and restores before activation', async (t) => {
  const capabilities = ['http:register', 'secrets:manage'];
  const permissions = ['channel:register', ...capabilities];
  const { install, latestVersion, versions } = release(
    t,
    () => ({
      manifest,
      presentation: {
        name: 'Feed',
        description: 'News',
        logo: '',
        sources: [],
        summary: 'News',
        permissions: [],
        abilities: [],
        setupBeforeConnect: true,
      },
      ...(version === '4.0.0' && { authorization: { accountWide: true } }),
      setup({ http, secrets }) {
        http.register({
          method: 'POST',
          path: '/key',
          async handle({ body }) {
            await secrets.write('key', body.key);
            return { body: null };
          },
        });
        http.register({
          method: 'GET',
          path: '/key',
          async handle() {
            return { body: Boolean(await secrets.read('key')) };
          },
        });
        return {
          async create() {
            return {
              capabilities: () => ({ ingress: [], outbound: false, resumable: true }),
              async start() {
                if (version === '3.0.0') await secrets.delete('key');
                if ((await secrets.read('key')) !== 'test') throw new ChannelError('unauthorized');
              },
              async stop() {},
              account: () => 'Feed ' + version,
            };
          },
        };
      },
    }),
    () => ({ kind: 'channel', capabilities, permissions }),
  );
  const f = await runtime(t, install, latestVersion);
  const a = f.chat();
  const b = f.chat(token, (await f.gateway().createAgent('Other')).agentId);
  const id = 'test-feed';
  await assert.rejects(a.installPlugin(id + '@4.0.0', permissions), { status: 400 });
  await a.installPlugin(id, permissions);
  await b.installPlugin(id, permissions);
  const [app] = (await a.channelApplications({ search: 'Feed' })).applications.filter(
    (x) => x.pluginId === id,
  );
  const { connectionId } = await a.addChannel(app);
  await a.pluginRequest(id, 'POST', '/key', { key: 'test' });
  assert.equal(await b.pluginRequest(id, 'GET', '/key'), false);
  assert.equal((await a.connectChannel(connectionId)).status, 'connected');
  versions.latest = '2.0.0';
  assert.equal((await a.updatePlugins())[0].status, 'updated');
  versions.latest = '3.0.0';
  assert.equal((await a.updatePlugins())[0].error, 'update_failed');
  const current = (await a.connections()).find((c) => c.connectionId === connectionId);
  assert.equal(current.account, 'Feed 2.0.0');
  assert.equal(current.state, 'connected');
  await a.setPluginEnabled(id, false);
  await assert.rejects(a.pluginRequest(id, 'GET', '/key'), { status: 404 });
});

test('scoped npm channel supports approval, authorization, subscriptions, restart and exclusive reconnect rollback', async (t) => {
  const { install, latestVersion, trace, versions } = release(t, channel, () => ({
    kind: 'channel',
  }));
  const f = await runtime(t, install, latestVersion);
  const chat = f.chat(),
    name = 'news-feed';
  const apps = async (client = chat) =>
    (await client.channelApplications({ search: 'Sample channel' })).applications;
  assert.deepEqual(await apps(), []);
  await assert.rejects(chat.installPlugin(name), { status: 403 });
  assert.deepEqual(await chat.installPluginWithReview(name), {
    state: 'approval_required',
    version: '1.0.0',
    requiredPermissions: ['channel:register'],
  });
  await assert.rejects(f.chat(other).installPluginWithReview(name), { status: 403 });
  await assert.rejects(f.chat(other).installPlugin(name, ['channel:register']), { status: 403 });
  assert.deepEqual(trace.log, []);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['packages/client-sdk/dist/cli.js', 'install', name, '--allow=channel:register'],
    { env: { ...process.env, HH_URL: f.url, HH_API_TOKEN: token, HH_AGENT_ID: 'default' } },
  );
  assert.equal(JSON.parse(stdout).state, 'enabled');
  const [app] = await apps();
  assert.equal(app.pluginId, name);
  const agent = await f.gateway().createAgent('Other');
  const second = f.chat(token, agent.agentId);
  assert.deepEqual(await apps(second), []);
  assert.deepEqual(await apps(f.chat(other)), []);
  const { connectionId: id } = await chat.addChannel(app);
  assert.equal((await chat.connectChannel(id)).status, 'authorizing');
  for (
    let i = 0;
    i < 100 && (await chat.channelAuthorization('sample-flow')).status !== 'ready';
    i++
  )
    await delay(20);
  const current = async () => (await chat.connections()).find((c) => c.connectionId === id);
  assert.equal((await current()).state, 'connected');
  assert.equal((await chat.channelCapabilities(id, { kind: 'events' })).items[0].id, 'news');
  await chat.configureChannel(id, { action: 'subscribe', trigger: 'news', config: {} });
  assert.equal(
    (await second.installPluginWithReview(name + '@1.0.0', ['channel:register'])).state,
    'enabled',
  );
  const secondConnection = await second.addChannel((await apps(second))[0]);
  assert.notEqual(secondConnection.connectionId, id);
  await f.restart();
  assert.equal((await current()).state, 'connected');
  assert.equal((await chat.channelSettings(id)).subscriptions.length, 1);
  versions.latest = '2.0.0';
  assert.equal((await chat.updatePlugins())[0].status, 'updated');
  assert.equal((await apps())[0].presentation.name, 'Sample channel 2.0.0');
  assert.equal((await apps(second))[0].presentation.name, 'Sample channel 1.0.0');
  assert.deepEqual(trace.log.slice(-2), ['stop 1.0.0', 'start 2.0.0']);
  versions.latest = '3.0.0';
  assert.equal((await chat.updatePlugins())[0].error, 'update_failed');
  assert.equal((await current()).state, 'connected');
  assert.equal((await apps())[0].presentation.name, 'Sample channel 2.0.0');
  assert.deepEqual(trace.log.slice(-4), ['stop 2.0.0', 'start 3.0.0', 'stop 3.0.0', 'start 2.0.0']);
  await chat.setPluginEnabled(name, false);
  assert.equal(await current(), undefined);
  assert.deepEqual(await apps(), []);
  await chat.setPluginEnabled(name, true);
  assert.equal((await current()).state, 'connected');
  assert.equal((await chat.uninstallPlugin(name)).data, 'retained');
  await f.restart();
  await chat.installPlugin(name + '@2.0.0', ['channel:register']);
  assert.equal((await current()).state, 'connected');
  assert.equal((await chat.channelSettings(id)).subscriptions.length, 1);
  await chat.disconnectChannel(id);
  assert.equal(trace.authorized, false);
  await f.restart();
  assert.equal((await current()).state, 'disconnected');
  assert.equal((await chat.uninstallPlugin(name, { by: 'id', purge: true })).data, 'purged');
  await f.restart();
  await chat.installPlugin(name, ['channel:register']);
  assert.equal(await current(), undefined);
  const fresh = await chat.addChannel((await apps())[0]);
  assert.notEqual(fresh.connectionId, id);
  assert.ok(
    (await second.connections()).some((c) => c.connectionId === secondConnection.connectionId),
  );
});

function extension() {
  return {
    manifest,
    async migrate(value, from, to) {
      if (version === '2.0.0' && value.n === 2) throw Error('migration failed');
      return { ...value, from, to };
    },
    async create(api) {
      const record = (key) => api.storage.get(key);
      api.resources.defer(() => {
        trace.log.push('cleanup ' + version);
      });
      api.resources.listen(trace.bus, 'tick', () => {
        trace.log.push('tick ' + version);
      });
      api.resources.interval(() => {
        trace.ticks++;
      }, 10);
      api.http.register({
        method: 'POST',
        path: '/seed',
        async handle() {
          for (const n of [1, 2])
            await api.storage.put({ id: 'row' + n, expectedRevision: null, value: { n } });
          return { body: true };
        },
      });
      api.http.register({
        method: 'GET',
        path: '/status',
        async handle() {
          return { body: [(await record('row1'))?.value, (await record('row2'))?.value] };
        },
      });
      if (manifest.capabilities.includes('hooks:listen')) {
        for (const topic of ['message', 'conversation', 'event'])
          api.hooks.on(topic, (value) => {
            trace.log.push([topic, value]);
          });
      }
      if (manifest.capabilities.includes('storage:intercept')) {
        api.storage.intercept({
          collections: ['sample'],
          async beforeWrite(input) {
            return { ...input.value, checked: true };
          },
        });
      }
      return {
        async start() {
          trace.log.push('start ' + version);
        },
        async stop() {
          trace.log.push('stop ' + version);
        },
      };
    },
  };
}
const config = (version) => ({
  exclusive: true,
  schemaVersion: version === '1.0.0' ? 1 : 2,
  capabilities: [
    'http:register',
    'storage:read',
    'storage:write',
    ...(version === '1.0.0' ? [] : ['hooks:listen', 'storage:intercept']),
  ],
  ...(version === '1.0.0' ? {} : { permissions: ['hooks:listen', 'storage:intercept:sample'] }),
});
const grants = ['hooks:listen', 'storage:intercept:sample'];
test('new permissions need scoped opt-in before import, migrations roll back with activation and resources drain', async (t) => {
  const { install, latestVersion, trace, versions } = release(t, extension, config);
  const f = await runtime(t, install, latestVersion),
    chat = f.chat(),
    name = 'data-plugin';
  const status = () => chat.pluginRequest(name, 'GET', '/status');
  await chat.installPlugin(name);
  await chat.pluginRequest(name, 'POST', '/seed', {});
  versions.latest = '2.0.0';
  await assert.rejects(chat.updatePlugins({ allow: grants }), { status: 400 });
  const [blocked] = await chat.updatePlugins();
  assert.equal(blocked.error, 'approval_required');
  assert.deepEqual(blocked.requiredPermissions, grants);
  assert.deepEqual(trace.log, ['import 1.0.0', 'start 1.0.0']);
  assert.equal((await chat.updatePlugins({ name, allow: grants }))[0].error, 'update_failed');
  assert.deepEqual(await status(), [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(trace.log.slice(-4), [
    'start 2.0.0',
    'stop 2.0.0',
    'cleanup 2.0.0',
    'start 1.0.0',
  ]);
  versions.latest = '2.1.0';
  const { conversationId } = await chat.mainConversation();
  await chat.updatePluginsFromChat(
    conversationId,
    'hh update ' + name + ' --allow=' + grants.join(','),
    'grant',
  );
  assert.deepEqual(await status(), [
    { n: 1, from: 1, to: 2 },
    { n: 2, from: 1, to: 2 },
  ]);
  assert.ok(trace.log.some(([topic]) => topic === 'message'));
  assert.ok(trace.log.some(([topic]) => topic === 'conversation'));
  trace.bus.dispatchEvent(new Event('tick'));
  await delay(40);
  assert.deepEqual(
    trace.log.filter((v) => typeof v === 'string' && v.startsWith('tick')),
    ['tick 2.1.0'],
  );
  assert.ok(trace.ticks > 0);
  await chat.setPluginEnabled(name, false);
  const before = trace.ticks;
  trace.bus.dispatchEvent(new Event('tick'));
  await delay(40);
  assert.equal(trace.ticks, before);
  assert.equal(trace.log.filter((v) => typeof v === 'string' && v.startsWith('tick')).length, 1);
  await chat.setPluginEnabled(name, true);
  await f.restart();
  assert.deepEqual(await status(), [
    { n: 1, from: 1, to: 2 },
    { n: 2, from: 1, to: 2 },
  ]);
});

test('Runtime compatibility rejects a candidate before import and preserves installed state', async (t) => {
  const name = 'compat-clock';
  const { install, trace, versions } = release(t, extension, (version) => ({
    capabilities: ['http:register', 'storage:read', 'storage:write'],
    exclusive: true,
    ...(version !== '1.0.0' && {
      runtimeApi: { '1.1.0': '^1.0.0', '2.0.0': '>=2', '3.0.0': 'invalid' }[version],
    }),
  }));
  let attempts = 0;
  const f = await runtime(
    t,
    (...args) => {
      attempts++;
      return install(...args);
    },
    async () => versions.latest,
  );
  const chat = f.chat();
  await assert.rejects(chat.installPlugin(name + '@2.0.0'), { status: 409 });
  assert.deepEqual(await chat.installPluginWithReview(name + '@2.0.0'), {
    state: 'failed',
    error: 'incompatible_runtime',
    requiredRuntimeApi: '>=2',
    runtimeApiVersion: '1.1.0',
  });
  await assert.rejects(chat.installPlugin(name + '@3.0.0'), { status: 400 });
  assert.deepEqual(trace.log, []);
  assert.ok(!(await chat.plugins()).items.some((entry) => entry.manifest.id === name));

  await chat.installPlugin(name); // Packages predating runtimeApi are still supported.
  await chat.pluginRequest(name, 'POST', '/seed', {});
  const before = [...trace.log];
  versions.latest = { version: '2.0.0', runtimeApi: '>=2' };
  const beforeCheck = attempts;
  for (const checkOnly of [true, false]) {
    const [blocked] = await chat.updatePlugins({ name, checkOnly });
    assert.equal(blocked.error, 'incompatible_runtime');
    assert.equal(blocked.currentVersion, '1.0.0');
    assert.equal(blocked.requiredRuntimeApi, '>=2');
    assert.equal(blocked.runtimeApiVersion, '1.1.0');
  }
  assert.equal(attempts, beforeCheck);
  versions.latest = { version: '2.0.0', runtimeApi: '^1' }; // Recheck the actual downloaded manifest.
  assert.equal((await chat.updatePlugins({ name }))[0].error, 'incompatible_runtime');
  assert.equal(attempts, beforeCheck + 1);
  assert.deepEqual(trace.log, before);
  assert.deepEqual(await chat.pluginRequest(name, 'GET', '/status'), [{ n: 1 }, { n: 2 }]);
  await chat.setPluginEnabled(name, false);
  const disabled = [...trace.log];
  assert.equal((await chat.updatePlugins({ name }))[0].error, 'incompatible_runtime');
  assert.deepEqual(trace.log, disabled);
  await f.restart();
  const view = () =>
    chat.plugins().then(({ items }) => items.find((entry) => entry.manifest.id === name));
  assert.equal((await view()).manifest.version, '1.0.0');
  assert.equal((await view()).desiredEnabled, false);
  versions.latest = { version: '1.1.0', runtimeApi: '>=1 <2' };
  assert.equal((await chat.updatePlugins({ name }))[0].status, 'updated');
  assert.equal((await view()).desiredEnabled, false);
  await chat.setPluginEnabled(name, true);
  assert.deepEqual(await chat.pluginRequest(name, 'GET', '/status'), [{ n: 1 }, { n: 2 }]);
});

test('permission parsing never approves a bulk action or a protected collection', () => {
  assert.deepEqual(pluginInstallOptions('hh install demo --allow=hooks:listen'), {
    spec: 'demo',
    allow: ['hooks:listen'],
  });
  for (const cmd of [
    'hh update --allow=hooks:listen',
    'hh update demo --allow=hooks:listen --check',
    'hh update demo --allow=storage:intercept:plugin_registry_v1',
    'hh update demo --allow=*',
    'hh update demo --allow=hooks:listen,hooks:listen',
  ])
    assert.equal(pluginUpdateCommand(cmd), undefined);
});

test('only committed events notify observers, storage interceptors stay scoped and disappear on disable', async (t) => {
  const dir = await testDirectory('hh-hooks-');
  const storage = await openSqliteStorage(join(dir, 'test.sqlite'));
  const { install, trace } = release(t, extension, config);
  const context = {
    scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
    principalId: 'a',
    requestId: 'r',
    traceId: 't',
  };
  const host = createPluginHost({ storage, packages: { root: dir, install } });
  t.after(async () => {
    await host.close();
    await storage.close();
  });
  await host.install(context, 'data-plugin@2.1.0', grants);
  const hooked = host.wrapStorage(storage);
  async function commit(id, fail = false) {
    const timestamp = new Date().toISOString();
    const event = {
      request_id: id,
      timestamp,
      client: { os: 'test', app: 'news', detail: {} },
      body: 'hello',
    };
    await hooked.transaction(
      context,
      async (tx) => {
        await tx.put('events', {
          id,
          expectedRevision: null,
          value: {
            eventId: id,
            received: { event, receive_timestamp: timestamp },
            evaluation: null,
          },
        });
        if (fail) throw Error('abort');
      },
      { stream: 'events' },
    );
    return hooked.transaction(
      context,
      async (tx) => (await tx.put('sample', { id, expectedRevision: null, value: { id } })).value,
    );
  }
  await assert.rejects(commit('abort', true), /abort/);
  assert.deepEqual(await commit('ok'), { id: 'ok', checked: true });
  await delay(10);
  assert.deepEqual(
    trace.log.filter(Array.isArray).map(([topic, value]) => [topic, value.request_id]),
    [['event', 'ok']],
  );
  await host.disable(context, 'data-plugin');
  assert.deepEqual(await commit('disabled'), { id: 'disabled' });
  assert.equal(trace.log.filter(Array.isArray).length, 1);
});

function socketPlugin() {
  return {
    manifest,
    async create(api) {
      const { createServer } = await import('node:net');
      const server = createServer((socket) => socket.end(version));
      api.resources.defer(async () => {
        if (server.listening)
          await new Promise((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          );
      });
      return {
        async start() {
          await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(trace.port ?? 0, '127.0.0.1', resolve);
          });
          trace.port = server.address().port;
          if (version === '3.0.0') throw Error('failed after binding');
        },
        async stop() {},
      };
    },
  };
}
test('exclusive updates reuse the same TCP port, including rollback after binding it', async (t) => {
  const { connect } = await import('node:net');
  const { install, latestVersion, trace, versions } = release(t, socketPlugin, () => ({
    exclusive: true,
  }));
  const f = await runtime(t, install, latestVersion),
    chat = f.chat();
  await chat.installPlugin('port-holder');
  const port = trace.port;
  const read = () =>
    new Promise((resolve, reject) => {
      const client = connect(port, '127.0.0.1');
      client.setEncoding('utf8');
      client.on('error', reject);
      let text = '';
      client.on('data', (chunk) => {
        text += chunk;
      });
      client.on('end', () => resolve(text));
    });
  assert.equal(await read(), '1.0.0');
  versions.latest = '2.0.0';
  assert.equal((await chat.updatePlugins())[0].status, 'updated');
  assert.equal(await read(), '2.0.0');
  versions.latest = '3.0.0';
  assert.equal((await chat.updatePlugins())[0].error, 'update_failed');
  assert.equal(await read(), '2.0.0');
  await chat.setPluginEnabled('port-holder', false);
  await assert.rejects(read(), { code: 'ECONNREFUSED' });
});

test('disabled plugins migrate before replacing the saved version without starting a listener', async (t) => {
  const { install, latestVersion, trace, versions } = release(t, extension, config);
  const f = await runtime(t, install, latestVersion),
    chat = f.chat(),
    name = 'data-plugin';
  await chat.installPlugin(name);
  await chat.pluginRequest(name, 'POST', '/seed', {});
  await chat.setPluginEnabled(name, false);
  versions.latest = '2.0.0';
  assert.equal((await chat.updatePlugins({ name, allow: grants }))[0].error, 'update_failed');
  assert.equal(
    (await chat.plugins()).items.find((i) => i.manifest.id === name).manifest.version,
    '1.0.0',
  );
  versions.latest = '2.1.0';
  const [pending] = await chat.updatePlugins({ name });
  assert.equal(pending.error, 'approval_required');
  assert.deepEqual(pending.requiredPermissions, grants);
  assert.equal(pending.latestVersion, '2.1.0');
  versions.latest = '3.0.0';
  await assert.rejects(chat.updatePlugins({ name, version: '2.1.0' }), { status: 400 });
  await assert.rejects(chat.updatePlugins({ version: '2.1.0', allow: grants }), { status: 400 });
  assert.equal(
    (
      await chat.updatePlugins({
        name,
        version: pending.latestVersion,
        allow: pending.requiredPermissions,
      })
    )[0].status,
    'updated',
  );
  await f.restart();
  const installed = (await chat.plugins()).items.find((i) => i.manifest.id === name);
  assert.equal(installed.desiredEnabled, false);
  assert.equal(installed.manifest.version, '2.1.0');
  assert.equal(trace.log.filter((v) => v === 'start 2.1.0').length, 0);
  await chat.setPluginEnabled(name, true);
  assert.deepEqual(await chat.pluginRequest(name, 'GET', '/status'), [
    { n: 1, from: 1, to: 2 },
    { n: 2, from: 1, to: 2 },
  ]);
});

test('the main chat reports missing permissions and accepts an explicit grant for one package', async (t) => {
  const { install, latestVersion, trace, versions } = release(
    t,
    () => ({
      manifest,
      async create() {
        trace.log.push('create ' + version);
      },
    }),
    (version) =>
      version === '1.0.0'
        ? { capabilities: ['hooks:listen'], permissions: ['hooks:listen'] }
        : { capabilities: ['hooks:listen', 'storage:read'], permissions: ['hooks:listen'] },
  );
  const f = await runtime(t, install, latestVersion),
    chat = f.chat();
  const { conversationId } = await chat.mainConversation();
  const installChat = (command, id) => chat.installPluginFromChat(conversationId, command, id);
  const reply = await installChat('hh install audit', 'initial');
  assert.match(reply.messages.at(-1).text, /hh install audit --allow=hooks:listen/);
  assert.deepEqual(trace.log, []);
  await installChat('hh install audit --allow=hooks:listen', 'confirmed');
  assert.deepEqual(trace.log, ['import 1.0.0', 'create 1.0.0']);
  versions.latest = '2.0.0';
  const update = await chat.updatePluginsFromChat(conversationId, 'hh update', 'preview');
  assert.match(update.messages.at(-1).text, /hh update audit --allow=storage:read/);
  assert.ok(!trace.log.includes('create 2.0.0'));
  const result = await chat.updatePlugins({ name: 'audit', allow: ['storage:read'] });
  assert.equal(result[0].status, 'updated');
  assert.ok(trace.log.includes('create 2.0.0'));
});

test('uninstalls user-installed npm plugins, allows reinstall, and protects built-in plugins', async (t) => {
  const { install, latestVersion, trace } = release(t, extension, config);
  const f = await runtime(t, install, latestVersion),
    chat = f.chat(),
    name = 'data-plugin';
  await chat.installPlugin(name);
  const installedView = (await chat.plugins()).items.find((i) => i.manifest.id === name);
  assert.equal(installedView?.removable, true);
  for (const item of (await chat.plugins()).items) {
    if (item.manifest.id !== name) assert.equal(item.removable, false);
  }
  const builtIn = (await chat.plugins()).items.find((i) => !i.removable);
  if (builtIn) {
    await assert.rejects(() => chat.uninstallPlugin(builtIn.manifest.id), { status: 403 });
  }
  const removed = await chat.uninstallPlugin(name);
  assert.equal(removed.status, 'uninstalled');
  assert.equal(removed.pluginId, name);
  assert.equal(
    (await chat.plugins()).items.some((i) => i.manifest.id === name),
    false,
  );
  assert.ok(trace.log.includes('stop 1.0.0'));
  await f.restart();
  assert.equal(
    (await chat.plugins()).items.some((i) => i.manifest.id === name),
    false,
  );
  const { conversationId } = await chat.mainConversation();
  await chat.installPluginFromChat(conversationId, 'hh install ' + name, 'reinstall');
  assert.equal(
    (await chat.plugins()).items.some((i) => i.manifest.id === name),
    true,
  );
  await chat.uninstallPluginFromChat(conversationId, 'hh uninstall ' + name, 'chat-uninstall');
  assert.equal(
    (await chat.plugins()).items.some((i) => i.manifest.id === name),
    false,
  );
});

test('uninstall requires an exact target when a package name collides with another plugin ID', async (t) => {
  const { install } = release(
    t,
    () => ({ manifest, async create() {} }),
    (_, name) => ({ id: name === 'alpha' ? 'beta' : 'gamma' }),
  );
  const f = await runtime(t, install);
  const chat = f.chat();
  const installed = async () =>
    (await chat.plugins()).items
      .filter((item) => item.removable)
      .map((item) => item.packageName)
      .sort();
  await chat.installPlugin('beta');
  await chat.installPlugin('alpha');
  await assert.rejects(chat.uninstallPlugin('beta', { purge: true }), { status: 409 });
  await assert.rejects(chat.uninstallPlugin('alpha', { by: 'id' }), { status: 404 });
  await assert.rejects(chat.uninstallPlugin('gamma', { by: 'package' }), { status: 404 });
  for (const options of [{ by: 'other' }, { purge: 'true' }, { purge: true, extra: true }])
    await assert.rejects(
      f.gateway().request('POST', '/v1/plugins/uninstall', { target: 'beta', ...options }),
      { status: 400 },
    );
  await assert.rejects(f.chat(other).uninstallPlugin('beta', { by: 'id', purge: true }), {
    status: 403,
  });
  assert.deepEqual(await installed(), ['alpha', 'beta']);
  assert.equal((await chat.uninstallPlugin('beta', { by: 'id' })).name, 'alpha');
  assert.deepEqual(await installed(), ['beta']);
  await chat.installPlugin('alpha');
  assert.equal(
    (await chat.uninstallPlugin('beta', { by: 'package', purge: true })).pluginId,
    'gamma',
  );
  await f.restart();
  assert.deepEqual(await installed(), ['alpha']);
});

test('review and update report only safe failure details and keep the active version on manifest mismatch', async (t) => {
  const { install, versions, latestVersion } = release(
    t,
    () => ({
      manifest,
      async create() {
        if (version === '3.0.0') throw Error('private activation details');
      },
    }),
    (v) => ({ id: 'reports', manifestVersion: v === '2.0.0' ? '1.0.0' : v }),
  );
  const f = await runtime(
    t,
    async (spec, target) => {
      if (spec.endsWith('@4.0.0')) throw Error('private registry credentials');
      return install(spec, target);
    },
    latestVersion,
  );
  const chat = f.chat();
  const current = async () =>
    (await chat.plugins()).items.find((item) => item.manifest.id === 'reports');
  await chat.installPlugin('reports');
  const before = await current();
  assert.deepEqual(await chat.installPluginWithReview('other-package'), {
    state: 'failed',
    error: 'conflict',
  });
  for (const [v, reason] of [
    ['2.0.0', 'invalid_package'],
    ['3.0.0', 'activation_failed'],
    ['4.0.0', 'download_failed'],
  ]) {
    versions.latest = v;
    assert.deepEqual(await chat.installPluginWithReview('reports@' + v), {
      state: 'failed',
      error: reason,
    });
    const [result] = await chat.updatePlugins({ name: 'reports' });
    assert.equal(result.error, 'update_failed');
    assert.equal(result.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /private/);
    const after = await current();
    assert.equal(after.details.diagnostics[0].code, reason);
    assert.doesNotMatch(JSON.stringify(after.details.diagnostics), /private/);
    assert.deepEqual(
      { ...after, details: { ...after.details, diagnostics: before.details.diagnostics } },
      before,
    );
  }
  await chat.setPluginEnabled('reports', false);
  await assert.rejects(chat.installPlugin('reports@2.0.0'), { status: 400 });
  await f.restart();
  assert.equal((await current()).manifest.version, '1.0.0');
  assert.equal((await current()).desiredEnabled, false);
});

function privateExtension() {
  return {
    manifest,
    async migrate(value, from, to) {
      if (version === '2.0.0') throw Error('cannot migrate');
      return { value, from, to };
    },
    async create(api) {
      api.http.register({
        method: 'GET',
        path: '/state',
        async handle() {
          return {
            body: {
              record: (await api.storage.get('row'))?.value ?? null,
              secret: await api.secrets.read('key'),
              config: api.config,
            },
          };
        },
      });
      api.http.register({
        method: 'POST',
        path: '/seed',
        async handle({ body }) {
          await api.storage.put({ id: 'row', expectedRevision: null, value: body.value });
          await api.secrets.write('key', body.value);
          return { body: true };
        },
      });
    },
  };
}

test('uninstall retains private data by package and schema, never restores grants, and purges only its own assistant', async (t) => {
  const allow = ['secrets:manage'];
  const { install } = release(t, privateExtension, (v) => ({
    id: 'shared-id',
    schemaVersion: v === '1.0.0' ? 1 : 2,
    permissions: allow,
    capabilities: ['http:register', 'storage:read', 'storage:write', ...allow],
  }));
  const f = await runtime(t, install);
  const chat = f.chat();
  const agent = await f.gateway().createAgent('Other');
  const second = f.chat(token, agent.agentId);
  const read = (client) => client.pluginRequest('shared-id', 'GET', '/state');
  const seed = (client, value) => client.pluginRequest('shared-id', 'POST', '/seed', { value });
  const files = () => readdir(join(f.root, 'auth', 'plugin-data'));
  const empty = { record: null, secret: null, config: {} };
  for (const [client, value] of [
    [chat, 'first'],
    [second, 'second'],
  ]) {
    await client.installPlugin('original', allow);
    await seed(client, value);
  }
  await chat.setPluginEnabled('shared-id', false);
  await chat.configurePlugin('shared-id', { example: true });
  assert.equal((await files()).length, 2);
  const old = (await chat.plugins()).items.find((p) => p.manifest.id === 'shared-id');
  assert.ok(old.installationId);
  assert.equal((await chat.uninstallPlugin('original')).data, 'retained');
  await f.restart();
  await chat.installPlugin('unrelated', allow);
  assert.deepEqual(await read(chat), empty);
  await seed(chat, 'other');
  // The first desktop confirmation is still open after a second client replaces the package.
  await assert.rejects(
    f.chat().uninstallPlugin('shared-id', {
      by: 'id',
      purge: true,
      installationId: old.installationId,
    }),
    { status: 409 },
  );
  assert.deepEqual(await read(chat), { config: {}, record: 'other', secret: 'other' });
  await chat.uninstallPlugin('unrelated');
  await assert.rejects(chat.installPlugin('original'), { status: 403 });
  await assert.rejects(chat.installPlugin('original@2.0.0', allow), { status: 503 });
  await chat.installPlugin('original@2.0.1', allow);
  assert.deepEqual(await read(chat), {
    config: {},
    record: { value: 'first', from: 1, to: 2 },
    secret: 'first',
  });
  await chat.uninstallPlugin('original');
  await assert.rejects(chat.installPlugin('original@1.0.0', allow), { status: 409 });
  await chat.installPlugin('original@2.0.1', allow);
  await chat.setPluginEnabled('shared-id', false);
  assert.equal((await chat.uninstallPlugin('shared-id', { by: 'id', purge: true })).data, 'purged');
  assert.equal((await files()).length, 2);
  await f.restart();
  await chat.installPlugin('original', allow);
  assert.deepEqual(await read(chat), empty);
  assert.deepEqual(await read(second), { config: {}, record: 'second', secret: 'second' });
  await chat.uninstallPlugin('original', { purge: true });
  await chat.installPlugin('unrelated', allow);
  assert.deepEqual(await read(chat), { config: {}, record: 'other', secret: 'other' });
});

test('reapproval accepts the full set of declared and implicit basic grants after restart', async (t) => {
  const name = 'many-grants';
  const declared = Array.from({ length: 32 }, (_, i) => 'storage:intercept:collection' + i);
  const basic = [
    'http:register',
    'storage:read',
    'storage:write',
    'prompt:transform',
    'tools:register',
  ];
  const { install } = release(
    t,
    () => ({ manifest, async create() {} }),
    () => ({
      capabilities: ['storage:intercept', ...basic],
      permissions: declared,
    }),
  );
  const service = await runtime(t, install);
  const chat = service.chat();
  await chat.installPlugin(name, declared);
  await chat.revokePluginPermissions(name, declared);
  await chat.revokePluginPermissions(name, basic);
  await service.restart();
  const entry = (await chat.plugins()).items.find((item) => item.manifest.id === name);
  const all = [...declared, ...basic];
  assert.deepEqual(entry.details.revoked, all);
  const grant = (items) => chat.reapprovePlugin(name, entry.installationId, items);
  await assert.rejects(grant(declared), { status: 409 });
  await assert.rejects(grant([...declared, 'storage:intercept:extra']), { status: 400 });
  await assert.rejects(grant([...declared, basic[0], basic[0]]), { status: 400 });
  assert.equal((await grant(all)).state, 'enabled');
  await assert.rejects(grant(all), { status: 409 });
  assert.deepEqual(
    pluginInstallOptions('hh install ' + name + ' --allow=' + all.join(','))?.allow,
    all,
  );
  assert.deepEqual(
    pluginUpdateCommand('hh update ' + name + ' --allow=' + all.join(','))?.allow,
    all,
  );
});

test('purge of legacy records is scoped, paginated and retryable after credential cleanup fails', async (t) => {
  const root = await testDirectory('hh-legacy-uninstall-');
  const storage = await openSqliteStorage(join(root, 'registry.sqlite'));
  const context = {
    scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
    principalId: 'a',
    requestId: 'r',
    traceId: 't',
  };
  const { install } = release(
    t,
    () => ({ manifest, async create() {} }),
    () => ({}),
  );
  const id = 'legacy-test';
  let fail = true;
  const open = () =>
    createPluginHost({
      storage,
      packages: { root, install },
      async purgeSecrets(_, dataId) {
        assert.equal(dataId, id);
        if (fail) throw new Error('private credential failure');
      },
    });
  let host = open();
  t.after(async () => {
    await host.close();
    await storage.close();
  });
  await host.install(context, id);
  await host.close();
  const registry = 'plugin_registry_v1';
  const records = 'plugin:' + id;
  await storage.transaction(context, async (tx) => {
    const { value, revision } = await tx.get(registry, 'settings');
    delete value[id].dataId;
    await tx.put(registry, { id: 'settings', expectedRevision: revision, value });
    for (let i = 0; i < 1001; i++)
      await tx.put(records, { id: String(i), expectedRevision: null, value: i });
    await tx.put(records + '-other', { id: 'row', expectedRevision: null, value: true });
  });
  host = open();
  await host.uninstall(context, id);
  await host.install(context, id);
  await assert.rejects(host.uninstall(context, id, { purge: true }), { code: 'unknown_outcome' });
  await storage.transaction(context, async (tx) => {
    assert.equal((await tx.get(registry, 'settings')).value[id].enabled, false);
    assert.ok(await tx.get(records, '102'));
  });
  await host.close();
  host = open();
  fail = false;
  // Count rows returned by SQLite, including any repeated reads hidden by the transaction overlay.
  const reader = storage.topology.getPrimary().reader.records;
  const list = reader.list.bind(reader);
  let scanned = 0;
  t.mock.method(reader, 'list', async (scope, collection, query) => {
    const page = await list(scope, collection, query);
    if (collection === records) scanned += page.items.length;
    return page;
  });
  assert.equal((await host.uninstall(context, id, { purge: true })).data, 'purged');
  assert.equal(scanned, 1001);
  await storage.transaction(context, async (tx) => {
    assert.deepEqual((await tx.list(records, { limit: 10 })).items, []);
    assert.ok(await tx.get(records + '-other', 'row'));
    assert.deepEqual((await tx.get(registry, 'settings')).value, {});
  });
});

test('background version checks share bounded lookups without delaying revocation or reporting replaced instances', async (t) => {
  const { install } = release(t, extension, () => config('1.0.0'));
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  let calls = 0,
    active = 0,
    peak = 0;
  const service = await runtime(t, install, async () => {
    calls++;
    peak = Math.max(peak, ++active);
    started.resolve();
    await gate.promise;
    active--;
    return '1.1.0';
  });
  const chat = service.chat(),
    cli = service.chat();
  const names = Array.from({ length: 6 }, (_, i) => 'lookup-' + i);
  for (const name of names) await chat.installPlugin(name);
  const check = chat.updatePlugins({ checkOnly: true });
  await started.promise;
  const duplicate = cli.updatePlugins({ checkOnly: true, name: names[0] });
  try {
    // A blocked registry must never own the lifecycle queue.
    const revoked = await Promise.race([
      cli.revokePluginPermissions(names[0], ['storage:read']),
      delay(3000, null, { ref: false }),
    ]);
    assert.equal(revoked?.state, 'registered');
    await cli.uninstallPlugin(names[1]);
    await cli.installPlugin(names[1]);
    assert.ok(peak > 1 && peak <= 4);
  } finally {
    gate.resolve();
  }
  const [updates, single] = await Promise.all([check, duplicate]);
  assert.deepEqual(
    updates.map((u) => u.name),
    names.filter((n) => n !== names[1]),
  );
  assert.equal(single[0].status, 'available');
  assert.equal(calls, names.length);
  assert.ok(peak <= 4);
});

function pauseUpdate(t) {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  return {
    async wait() {
      entered.resolve();
      await resume.promise;
    },
    async whilePaused(action) {
      try {
        await Promise.race([
          entered.promise.then(action),
          delay(3000, undefined, { ref: false }).then(() =>
            assert.fail('Update blocked an independent operation'),
          ),
        ]);
      } finally {
        resume.resolve();
      }
    },
  };
}

test('manual updates use fresh metadata and release the mutation queue through lookup and download', async (t) => {
  const { install, trace } = release(t, extension, () => config('1.0.0'));
  const background = pauseUpdate(t),
    lookup = pauseUpdate(t),
    download = pauseUpdate(t);
  let checks = 0;
  const service = await runtime(
    t,
    async (spec, target) => {
      await install(spec, target);
      if (spec.endsWith('@2.0.0')) await download.wait();
    },
    async () => {
      if (++checks === 1) {
        await background.wait();
        return '1.0.0';
      }
      await lookup.wait();
      return '2.0.0';
    },
  );
  const desktop = service.chat(),
    cli = service.chat(),
    name = 'updating';
  await cli.installPlugin(name);
  await cli.installPlugin('other');
  const folders = async () => (await readdir(join(service.root, 'plugins', 'npm'))).sort();
  const initial = await folders();
  const check = desktop.updatePlugins({ name, checkOnly: true });
  await background.whilePaused(async () => {
    const update = cli.updatePlugins({ name });
    await lookup.whilePaused(async () => {
      const revoked = await desktop.revokePluginPermissions('other', ['storage:read']);
      assert.equal(revoked.state, 'registered');
    });
    await download.whilePaused(async () => {
      await desktop.setPluginEnabled(name, false);
      await desktop.configurePlugin(name, { edited: true });
    });
    const [result] = await update;
    assert.equal(result.reason, 'conflict');
    assert.equal(result.latestVersion, '2.0.0');
  });
  assert.equal((await check)[0].status, 'current');
  assert.equal(checks, 2);
  assert.ok(!trace.log.includes('import 2.0.0'));
  assert.deepEqual(await folders(), initial);
  const current = (await desktop.plugins()).items.find((item) => item.packageName === name);
  assert.deepEqual(current.config, { edited: true });
  assert.equal(current.desiredEnabled, false);
  assert.equal(current.manifest.version, '1.0.0');
});

test('an update that loses its installation during import cannot activate or replace the new instance', async (t) => {
  const { install, trace } = release(t, extension, () => config('1.0.0'));
  const name = 'replace-during-import';
  const loading = pauseUpdate(t);
  trace.pause = loading.wait;
  const service = await runtime(
    t,
    async (spec, target) => {
      await install(spec, target);
      if (spec.endsWith('@2.0.0'))
        await appendFile(join(target, 'node_modules', name, 'index.js'), '\nawait trace.pause();');
    },
    async () => '2.0.0',
  );
  const desktop = service.chat(),
    cli = service.chat();
  const view = async () =>
    (await desktop.plugins()).items.find((item) => item.packageName === name);
  await cli.installPlugin(name);
  const { installationId } = await view();
  const update = desktop.updatePlugins({ name, installationId });
  await loading.whilePaused(async () => {
    await cli.uninstallPlugin(name);
    await cli.installPlugin(name);
  });
  await assert.rejects(update, { status: 409 });
  const current = await view();
  assert.notEqual(current.installationId, installationId);
  assert.equal(current.manifest.version, '1.0.0');
  assert.equal(current.state, 'enabled');
  assert.ok(!trace.log.includes('start 2.0.0'));
  assert.equal((await readdir(join(service.root, 'plugins', 'npm'))).length, 1);
});

test('concurrent manual requests switch once and close drains a staged download without importing it', async (t) => {
  const directory = await testDirectory('hh-staged-upgrade-');
  const root = join(directory, 'packages');
  const storage = await openSqliteStorage(join(directory, 'registry.sqlite'));
  const { install, trace, versions, latestVersion } = release(t, extension, () => config('1.0.0'));
  const context = {
    scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
    principalId: 'a',
    requestId: 'r',
    traceId: 't',
  };
  const name = 'staged-update';
  const staged = pauseUpdate(t);
  const downloads = [];
  const host = createPluginHost({
    storage,
    packages: {
      root,
      latestVersion,
      async install(spec, target) {
        downloads.push(spec);
        await install(spec, target);
        if (spec.endsWith('@3.0.0')) await staged.wait();
      },
    },
  });
  t.after(async () => {
    await host.close();
    await storage.close();
  });
  await host.install(context, name);
  versions.latest = '2.0.0';
  const update = () => host.update(context, { name });
  const [[first], [second]] = await Promise.all([update(), update()]);
  assert.equal(first.status, 'updated');
  assert.equal(second.reason, 'conflict');
  assert.deepEqual(downloads, [name, name + '@2.0.0']);
  const installed = await readdir(root);
  versions.latest = '3.0.0';
  const pending = update();
  let closed = false;
  await staged.whilePaused(async () => {
    void host.close().then(() => {
      closed = true;
    });
    await delay(0);
    assert.equal(closed, false);
  });
  await host.close();
  assert.deepEqual(await readdir(root), installed);
  assert.equal((await pending)[0].status, 'failed');
  assert.ok(!trace.log.includes('import 3.0.0'));
});

test('observer and resource failures appear as safe diagnostic codes without blocking delivery', async (t) => {
  const { install, trace } = release(
    t,
    () => ({
      manifest,
      async create(api) {
        api.resources.listen(trace.bus, 'fail', async () => {
          throw Error('private resource data');
        });
        api.hooks.on('message', async () => {
          throw Error('private message data');
        });
      },
    }),
    () => ({ capabilities: ['hooks:listen'], permissions: ['hooks:listen'] }),
  );
  const service = await runtime(t, install, async () => '1.0.0');
  const chat = service.chat();
  const name = 'observer-failure';
  await chat.installPlugin(name, ['hooks:listen']);
  trace.bus.dispatchEvent(new Event('fail'));
  const { conversationId } = await chat.mainConversation();
  await chat.updatePluginsFromChat(conversationId, 'hh update ' + name, 'observer-test');
  const item = (await chat.plugins()).items.find((p) => p.manifest.id === name);
  assert.equal(item.state, 'enabled');
  const events = item.details.diagnostics;
  assert.ok(events.some((e) => e.code === 'hook_failed'));
  assert.ok(events.some((e) => e.code === 'resource_failed'));
  assert.doesNotMatch(JSON.stringify(events), /private (resource|message) data/);
});
