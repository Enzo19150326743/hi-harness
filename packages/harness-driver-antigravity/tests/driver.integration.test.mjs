import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ActionUnavailableError,
  createHarness,
  Harness,
  RunNotActiveError,
} from '@hi-harness/harness-adapter';
import { observeSubagents } from '../dist/adapters/antigravity-hooks.js';

import { AcpRpcError } from '@hi-harness/harness-adapter/driver-acp';
import { AntigravityDriver } from '../dist/index.js';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/mock-acp.mjs');

function createScriptedHarness(overrides = {}) {
  // Pass mock script path as the first argument to node, avoiding injecting `acp` before the script.
  return createHarness('antigravity', {
    cwd: process.cwd(),
    command: process.execPath,
    commandArgs: [fixture, 'acp'],
    ...overrides,
  });
}

test('signed-out ACP discovery returns an empty catalog without caching an error', async () => {
  const harness = createScriptedHarness({ commandArgs: [fixture, 'acp', '--signed-out'] });
  try {
    assert.deepEqual(await harness.listModels(), []);
  } finally {
    await harness.dispose();
  }
});

async function waitForEvent(handle, predicate) {
  for await (const event of handle.events()) {
    if (predicate(event)) return event;
  }
  throw new Error('Expected run event before stream ended');
}

test('Antigravity driver discovers version, models, runs turns with systemPrompt & model selection, and handles MCP tools', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const info = await harness.describe();
  assert.equal(info.name, 'antigravity');
  assert.equal(info.availability, 'ready');
  assert.equal(info.version, '1.5.27');
  assert.equal(info.capabilities.resourceLinks, true);
  assert.equal(info.capabilities.imageInput, true);
  assert.equal(info.capabilities.steer, true);
  assert.equal(info.capabilities.currentRunSteer, true);

  const models = await harness.listModels();
  assert.equal(models.length, 2);
  assert.equal(models[0]?.id, 'gemini-4-neon-high');
  assert.equal(models[0]?.isDefault, true);

  harness.mount({
    id: 'test-ext',
    version: '1.0.0',
    systemPrompt: 'SYS_EXT',
    tools: [
      {
        name: 'echo_tool',
        description: 'Echo text',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
        },
        execute: async (input) => ({ echoed: input.text }),
      },
    ],
  });

  const session = await harness.createConversation({
    model: { id: 'claude-opus-5-5-high' },
    permission: 'full',
    systemPrompt: 'SYS_SESSION',
  });

  const res1 = await harness.run(session.id, 'HELLO');
  assert.equal(res1.status, 'completed');
  assert.match(res1.text, /model=claude-opus-5-5-high/);
  assert.match(res1.text, /mode=auto/);
  assert.match(res1.text, /pps=1/);
  assert.match(res1.text, /SYS_EXT/);
  assert.match(res1.text, /SYS_SESSION/);

  const res2 = await harness.run(session.id, 'CALL_MCP');
  assert.equal(res2.status, 'completed');
  assert.equal(res2.text, 'MCP={"echoed":"hello-mcp"}');

  await harness.closeSession(session.id);
});

test('Antigravity accepts edits but still asks about commands, and Full works without native Auto', async (t) => {
  const harness = createScriptedHarness({ env: { MOCK_ACP_NO_AUTO: '1' } });
  t.after(() => harness.dispose());
  const edits = await harness.createConversation({ permission: 'auto' });
  assert.match((await harness.run(edits.id, 'HELLO')).text, /mode=accept-edits/);
  const command = harness.startRun(edits.id, 'NEED_PERMISSION');
  const request = await waitForEvent(command, (e) => e.type === 'approval.requested');
  await harness.respondApproval(command.id, request.request.id, 'deny');
  assert.equal((await command.result).text, 'DENIED');
  await harness.closeSession(edits.id);
  const full = await harness.createConversation({ permission: 'full' });
  assert.equal((await harness.run(full.id, 'NEED_PERMISSION')).text, 'APPROVED');
  await harness.closeSession(full.id);
  const resumed = await harness.resumeSession(full, { permission: 'full' });
  assert.equal((await harness.run(resumed.id, 'NEED_PERMISSION')).text, 'APPROVED');
  await harness.closeSession(resumed.id);
  const unsupported = createScriptedHarness({ env: { MOCK_REJECT_MODE: 'accept-edits' } });
  t.after(() => unsupported.dispose());
  await assert.rejects(unsupported.createConversation({ permission: 'auto' }), /Mode unavailable/);
});

test('Antigravity authenticates new and resumed sessions in the host directory with a managed key', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hh-agy-key-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const app = join(home, '.gemini', 'antigravity-cli');
  mkdirSync(join(app, 'cache'), { recursive: true });
  const state = join(app, 'cache', 'acp-auth-state.json');
  const login = JSON.stringify({ methodId: 'oauth-personal' });
  writeFileSync(state, login);
  const settings = JSON.stringify({
    modelProvider: 'google',
    permissions: { deny: ['command(*)'], ask: ['write_file(*)'] },
    sandbox: { enabled: true },
  });
  writeFileSync(join(app, 'settings.json'), settings);
  const harness = createScriptedHarness({
    useGeminiApiKey: true,
    env: {
      HOME: home,
      USERPROFILE: home,
      GEMINI_API_KEY: 'mock-credential',
      MOCK_REQUIRE_GEMINI_AUTH: '1',
    },
  });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  await harness.closeSession(session.id);
  const resumed = await harness.resumeSession(session);
  assert.equal((await harness.run(resumed.id, 'HELLO')).status, 'completed');
  await harness.closeSession(resumed.id);
  assert.equal(readFileSync(state, 'utf8'), login);
  assert.equal(readFileSync(join(app, 'settings.json'), 'utf8'), settings);
  assert.deepEqual(readdirSync(app).sort(), ['cache', 'settings.json']);
  writeFileSync(join(app, 'settings.json'), '{');
  // The capability probe must fail closed if the host's rules cannot be read.
  await assert.rejects(harness.createConversation(), ActionUnavailableError);
  assert.equal(readFileSync(join(app, 'settings.json'), 'utf8'), '{');
  assert.deepEqual(readdirSync(app).sort(), ['cache', 'settings.json']);
});

test('Antigravity reclaims settings after an interrupted Runtime without disturbing live sessions', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hh-agy-recovery-'));
  const app = join(home, '.gemini', 'antigravity-cli');
  const env = { HOME: home, USERPROFILE: home, GEMINI_API_KEY: 'mock-credential' };
  const harness = createScriptedHarness({ useGeminiApiKey: true, env });
  const next = createScriptedHarness({ useGeminiApiKey: true, env });
  t.after(async () => {
    await Promise.all([harness.dispose(), next.dispose()]);
    rmSync(home, { recursive: true, force: true });
  });
  const live = await harness.createConversation();
  const userDir = join(app, 'hh-agy-manual');
  mkdirSync(userDir);
  const before = readdirSync(app).sort();

  // Leave a real session directory behind without running the Runtime's dispose hooks.
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {createHarness} from '@hi-harness/harness-adapter';
    const h = createHarness('antigravity', {
      command:process.execPath,commandArgs:[process.argv[1],'acp'],
      cwd:process.env.HOME,useGeminiApiKey:true,
    });
    await h.createConversation();
    process.exit(0);
  `,
      fixture,
    ],
    { cwd: dirname(fixture), env: { ...process.env, ...env }, timeout: 10000 },
  );
  assert.ok(readdirSync(app).length > before.length);
  assert.equal((await next.describe()).availability, 'ready');
  assert.deepEqual(readdirSync(app).sort(), before);
  assert.equal((await harness.run(live.id, 'HELLO')).status, 'completed');
});

test('Antigravity never sends a key to a base URL configured only for Gemini CLI', async (t) => {
  const origins = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    origins.push([new URL(url).origin, headers['x-goog-api-key']]);
    return Response.json({
      models: [{ name: 'models/gemini-pro', supportedGenerationMethods: ['generateContent'] }],
    });
  });
  const harness = createScriptedHarness({
    requireAuthenticatedCatalog: true,
    env: {
      GEMINI_API_KEY: 'mock-credential',
      GEMINI_API_BASE_URL: 'https://gemini-cli-only.invalid',
      GOOGLE_GEMINI_BASE_URL: undefined,
    },
  });
  t.after(() => harness.dispose());
  assert.equal((await harness.listModels())[0]?.id, 'gemini-pro');
  assert.deepEqual(origins, [['https://generativelanguage.googleapis.com', 'mock-credential']]);
});

test('Antigravity only offers extra API models accepted by the discovery session', async (t) => {
  const keys = [];
  const server = createServer((req, res) => {
    keys.push(req.headers['x-goog-api-key']);
    if (!req.url.startsWith('/v1beta/models?') || keys.length === 1)
      return res.writeHead(503).end();
    const secondPage =
      new URL(req.url, 'http://localhost').searchParams.get('pageToken') === 'page 2';
    if (secondPage && keys.length === 3) return res.writeHead(503).end();
    const ids = secondPage
      ? ['gemini-verified', 'gemini-refused', 'gemini-tts', 'imagen']
      : ['gemini-4-neon', 'gemini-4-neon-high', 'gemini-page-one'];
    const models = ids.map((id) => ({
      name: 'models/' + id,
      displayName: 'API ' + id,
      description: 'Description ' + id,
      supportedGenerationMethods: ['generateContent'],
    }));
    models.push({ name: 'models/gemini-nonchat', supportedGenerationMethods: ['embedContent'] });
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ models, ...(!secondPage && { nextPageToken: 'page 2' }) }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const harness = createScriptedHarness({
    env: {
      MOCK_REJECT_MODEL: 'gemini-refused',
      GEMINI_API_KEY: 'mock-credential',
      GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    },
  });
  t.after(() => harness.dispose());
  const chat = await harness.createConversation();
  const native = await harness.listModels();
  assert.equal(native.length, 2);
  const partial = await harness.listModels();
  assert.deepEqual(
    partial.map((x) => x.id),
    [...native.map((x) => x.id), 'gemini-page-one'],
  );
  const models = await harness.listModels();
  assert.deepEqual(
    models.map((x) => x.id),
    [...partial.map((x) => x.id), 'gemini-verified'],
  );
  assert.equal(models[0].name, native[0].name);
  assert.equal(models[0].description, 'Description gemini-4-neon-high');
  assert.deepEqual(await harness.listModels(), models);
  assert.deepEqual(keys, Array(5).fill('mock-credential'));
  assert.match((await harness.run(chat.id, 'unchanged')).text, /model=gemini-4-neon-high/);
  await harness.setSessionModel(chat.id, { id: 'gemini-verified' });
  assert.match((await harness.run(chat.id, 'updated')).text, /model=gemini-verified/);
});

test('Antigravity driver routes ACP permission requests and supports cancellation & resume', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({ permission: 'ask' });

  const handle = harness.startRun(session.id, 'NEED_PERMISSION');
  const events = [];
  for await (const event of handle.events()) {
    events.push(event);
    if (event.type === 'approval.requested') {
      await harness.respondApproval(handle.id, event.request.id, 'allow');
    }
  }
  const res = await handle.result;
  assert.equal(res.status, 'completed');
  assert.equal(res.text, 'APPROVED');
  assert.ok(events.some((e) => e.type === 'approval.requested'));

  const cancelHandle = harness.startRun(session.id, 'HANG');
  await cancelHandle.accepted;
  await harness.interrupt(cancelHandle.id);
  const cancelled = await cancelHandle.result;
  assert.equal(cancelled.status, 'cancelled');

  // Re-open with a fresh harness instance via resumeSession
  await harness.closeSession(session.id);
  const harness2 = createScriptedHarness();
  t.after(() => harness2.dispose());
  const resumed = await harness2.resumeSession(session, { permission: 'ask' });
  const afterResume = await harness2.run(resumed.id, 'AFTER_RESUME');
  assert.equal(afterResume.status, 'completed');
  assert.match(afterResume.text, /msg=AFTER_RESUME/);
});

function activityWorkspace(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'hh-agy-hooks-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const agents = join(cwd, '.agents');
  const plugins = join(agents, 'plugins');
  const options = { cwd, managedWorkspace: true };
  return { cwd, agents, plugins, options };
}

test('child hooks keep only the owning turn alive across a silent ACP stream and resume', async (t) => {
  const { cwd, agents, plugins, options } = activityWorkspace(t);
  mkdirSync(join(plugins, 'user-plugin'), { recursive: true });
  const hooks = join(agents, 'hooks.json');
  writeFileSync(hooks, '{ "mine": {} }');
  const a = createScriptedHarness({ cwd, timeoutMs: 1100 });
  const b = createScriptedHarness({ cwd, timeoutMs: 1100 });
  t.after(() => Promise.all([a.dispose(), b.dispose()]));
  const goal = { ...options, purpose: 'goal' };
  const [first, second] = await Promise.all([
    a.createConversation(goal),
    b.createConversation(options),
  ]);
  // Both mock peers issue the same native ID. Their local channels must still be independent.
  assert.equal(first.nativeId, second.nativeId);
  assert.equal(readdirSync(plugins).length, 2);
  const active = a.run(first.id, 'CHILD_ACTIVITY');
  const invalid = await b.run(second.id, 'INVALID_ACTIVITY');
  assert.equal(invalid.failureReason, 'runtime_timeout');
  await b.dispose();
  assert.equal(readdirSync(plugins).length, 2);
  assert.equal((await active).status, 'completed');
  const receipt = { ...first };
  await a.closeSession(first.id);
  assert.deepEqual(readdirSync(plugins), ['user-plugin']);
  const resumed = await a.resumeSession(receipt, goal);
  assert.equal((await a.run(resumed.id, 'CHILD_ACTIVITY')).status, 'completed');
  writeFileSync(hooks, '{ "edited": {} }');
  await a.closeSession(resumed.id);
  assert.deepEqual(readdirSync(plugins), ['user-plugin']);
  assert.equal(readFileSync(hooks, 'utf8'), '{ "edited": {} }');
});

test(
  'last hook release blocks only the same workspace during concurrent reopen',
  { timeout: 15000 },
  async (t) => {
    const { cwd, agents, plugins, options } = activityWorkspace(t);
    const other = activityWorkspace(t);
    const [first, a, b, independent] = [cwd, cwd, cwd, other.cwd].map((directory) =>
      createScriptedHarness({ cwd: directory, timeoutMs: 1100 }),
    );
    t.after(() => Promise.all([first, a, b, independent].map((h) => h.dispose())));
    const session = await first.createConversation(options);

    // Pause the last close after it removed its own plugin but before it removes the shared directory.
    const removing = Promise.withResolvers();
    const proceed = Promise.withResolvers();
    const rmdir = fs.rmdir;
    const gate = t.mock.method(fs, 'rmdir', async (path, ...args) => {
      if (path === plugins) {
        removing.resolve();
        await proceed.promise;
      }
      return rmdir(path, ...args);
    });
    syncBuiltinESMExports();
    const closing = first.closeSession(session.id);
    await removing.promise;
    const reopening = Promise.all([
      a.createConversation(options),
      b.createConversation({ ...options, cwd: cwd + '/.' }),
    ]);
    try {
      const separate = await independent.createConversation(other.options);
      assert.equal(readdirSync(other.plugins).length, 1);
      await independent.closeSession(separate.id);
      assert.deepEqual(readdirSync(plugins), []);
    } finally {
      proceed.resolve();
      gate.mock.restore();
      syncBuiltinESMExports();
      await closing;
    }

    const [left, right] = await reopening;
    assert.equal(readdirSync(plugins).length, 1);
    await a.closeSession(left.id);
    assert.equal((await b.run(right.id, 'CHILD_ACTIVITY')).status, 'completed');
    await b.closeSession(right.id);
    assert.equal(existsSync(agents), false);
  },
);

test('hook setup recovers when another Runtime removes the empty parent directories', async (t) => {
  const { cwd, agents, plugins, options } = activityWorkspace(t);
  const harness = createScriptedHarness({ cwd });
  t.after(() => harness.dispose());
  const mkdir = fs.mkdir;
  let removed = false;
  const gate = t.mock.method(fs, 'mkdir', async (path, ...args) => {
    // Another process can finish cleanup between the directory check and plugin creation.
    if (!removed && dirname(path) === plugins) {
      await fs.rmdir(plugins);
      await fs.rmdir(agents);
      removed = true;
    }
    return mkdir(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    const session = await harness.createConversation(options);
    assert.equal(removed, true);
    assert.equal(readdirSync(plugins).length, 1);
    await harness.closeSession(session.id);
    assert.equal(existsSync(agents), false);
  } finally {
    gate.mock.restore();
    syncBuiltinESMExports();
  }
});

test('unfinished hook connections cannot starve fresh subagent activity', async (t) => {
  const { cwd } = activityWorkspace(t);
  const roots = [];
  const observer = await observeSubagents(cwd, () => (root) => roots.push(root));
  assert.ok(observer);
  const pipe = observer.env.HH_AGY_ACTIVITY_PIPE;
  const stalled = Array.from({ length: 16 }, () => connect(pipe));
  try {
    await Promise.all(stalled.map((socket) => once(socket, 'connect')));
    for (const socket of stalled) socket.write('{"root":');
    for (const [child, event] of [
      ['a', 'Stop'],
      ['b', 'PreInvocation'],
    ]) {
      const socket = connect(pipe);
      const closed = once(socket, 'close');
      socket.end(JSON.stringify({ root: 'parent', child, event }));
      await closed;
    }
    assert.deepEqual(roots, ['parent', 'parent']);
  } finally {
    for (const socket of stalled) socket.destroy();
    await observer.close();
  }
});

test('only explicit managed workspaces get hooks and cancellation removes temporary files', async (t) => {
  const { cwd, agents, plugins, options } = activityWorkspace(t);
  const harness = createScriptedHarness({ cwd, timeoutMs: 500 });
  t.after(() => harness.dispose());
  await harness.describe();
  await harness.listModels();
  for (const config of [{ cwd }, { managedWorkspace: true }, { ...options, purpose: 'sidechat' }]) {
    const session = await harness.createConversation(config);
    assert.equal(existsSync(agents), false);
    await harness.closeSession(session.id);
  }
  const session = await harness.createConversation(options);
  assert.equal(readdirSync(plugins).length, 1);
  const run = harness.startRun(session.id, 'STUCK_CANCEL');
  await run.accepted;
  await harness.interrupt(run.id);
  assert.equal((await run.result).status, 'cancelled');
  await harness.dispose();
  assert.equal(existsSync(agents), false);
});

test('hook installation skips linked directories and preserves foreign files on cleanup', async (t) => {
  const { cwd, agents, plugins, options } = activityWorkspace(t);
  const harness = createScriptedHarness({ cwd });
  t.after(() => harness.dispose());
  const linked = join(cwd, 'outside');
  mkdirSync(linked);
  symlinkSync(linked, agents, 'junction');
  const plain = await harness.createConversation(options);
  assert.deepEqual(readdirSync(linked), []);
  assert.equal((await harness.run(plain.id, 'HELLO')).status, 'completed');
  await harness.closeSession(plain.id);
  rmSync(agents);
  const session = await harness.createConversation(options);
  const folder = join(plugins, readdirSync(plugins)[0]);
  writeFileSync(join(folder, 'notes'), 'keep');
  await harness.closeSession(session.id);
  assert.deepEqual(readdirSync(folder), ['notes']);
});

test('reopening a workspace reclaims only owned hooks left by a dead process', async (t) => {
  const { cwd, plugins, options } = activityWorkspace(t);
  const harness = createScriptedHarness({ cwd });
  t.after(() => harness.dispose());
  const first = await harness.createConversation(options);
  const [name] = readdirSync(plugins);
  const exited = execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).trim();
  const stale = name.replace(`-${process.pid}-`, `-${exited}-`);
  const folder = join(plugins, stale);
  mkdirSync(folder);
  for (const file of ['plugin.json', 'hooks.json'])
    writeFileSync(
      join(folder, file),
      readFileSync(join(plugins, name, file), 'utf8').replaceAll(name, stale),
    );
  await harness.closeSession(first.id);
  const foreign = join(plugins, `hh-agy-activity-${exited}-0000000000000000`);
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'hooks.json'), 'user data');
  const next = await harness.createConversation(options);
  assert.equal(existsSync(folder), false);
  assert.equal(readFileSync(join(foreign, 'hooks.json'), 'utf8'), 'user data');
  await harness.closeSession(next.id);
});

test('failure during session startup releases the observer', async (t) => {
  const { cwd, agents, options } = activityWorkspace(t);
  const harness = createScriptedHarness({ cwd, env: { MOCK_REJECT_MODEL: 'unavailable' } });
  t.after(() => harness.dispose());
  await assert.rejects(() =>
    harness.createConversation({ ...options, model: { id: 'unavailable' } }),
  );
  assert.equal(existsSync(agents), false);
});

test('Antigravity driver quarantines session when cancellation times out', async (t) => {
  const harness = createScriptedHarness({ timeoutMs: 250 });
  t.after(() => harness.dispose());

  const session = await harness.createConversation();
  const receipt = { ...session };
  const handle = harness.startRun(session.id, 'STUCK_CANCEL');
  await handle.accepted;
  await harness.interrupt(handle.id);

  const cancelled = await handle.result;
  assert.equal(cancelled.status, 'cancelled');

  await assert.rejects(() => harness.run(session.id, 'AFTER_TIMEOUT'), /Native session not bound/);

  const harness2 = createScriptedHarness({ timeoutMs: 250 });
  t.after(() => harness2.dispose());
  const recovered = await harness2.resumeSession(receipt);
  const afterRecover = await harness2.run(recovered.id, 'RECOVERED');
  assert.equal(afterRecover.status, 'completed');
  assert.match(afterRecover.text, /msg=RECOVERED/);
});

test('Antigravity driver discovers models and switches via configOptions fallback', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_CONFIG_ONLY: '1' },
  });
  t.after(() => harness.dispose());

  const models = await harness.listModels();
  assert.equal(models.length, 2);
  assert.equal(models[0]?.id, 'gemini-4-neon-high');
  assert.equal(models[0]?.isDefault, true);

  const session = await harness.createConversation({
    model: { id: 'claude-opus-5-5-high' },
  });
  const res = await harness.run(session.id, 'HELLO');
  assert.equal(res.status, 'completed');
  assert.match(res.text, /model=claude-opus-5-5-high/);

  await harness.closeSession(session.id);
});

test('Antigravity driver rejects HTTP MCP tools when peer does not advertise http capability', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_NO_HTTP_MCP: '1' },
  });
  t.after(() => harness.dispose());
  harness.mount({
    id: 'test-http-check',
    version: '1.0.0',
    tools: [
      {
        name: 'ping',
        description: 'Ping',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({ ok: true }),
      },
    ],
  });

  await assert.rejects(() => harness.createConversation(), /does not advertise HTTP MCP support/);
});

test('Antigravity driver strictly maps allow_once, denial, unmatched approval cancellation, and stopReason failures', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({ permission: 'ask' });

  const allowHandle = harness.startRun(session.id, 'NEED_PERMISSION_ALWAYS_FIRST');
  for await (const event of allowHandle.events()) {
    if (event.type === 'approval.requested') {
      await harness.respondApproval(allowHandle.id, event.request.id, 'allow');
    }
  }
  const allowRes = await allowHandle.result;
  assert.equal(allowRes.status, 'completed');
  assert.equal(allowRes.text, 'OUTCOME=once');

  const denyHandle = harness.startRun(session.id, 'NEED_PERMISSION_ALWAYS_FIRST');
  for await (const event of denyHandle.events()) {
    if (event.type === 'approval.requested') {
      await harness.respondApproval(denyHandle.id, event.request.id, 'deny');
    }
  }
  const denyRes = await denyHandle.result;
  assert.equal(denyRes.status, 'completed');
  assert.equal(denyRes.text, 'OUTCOME=deny');

  const unmatchedHandle = harness.startRun(session.id, 'NEED_PERMISSION_UNMATCHED');
  for await (const event of unmatchedHandle.events()) {
    if (event.type === 'approval.requested') {
      await harness.respondApproval(unmatchedHandle.id, event.request.id, 'allow');
    }
  }
  const unmatchedRes = await unmatchedHandle.result;
  assert.equal(unmatchedRes.status, 'completed');
  assert.equal(unmatchedRes.text, 'OUTCOME=cancelled');

  const refusal = await harness.run(session.id, 'STOP_REFUSAL');
  assert.equal(refusal.status, 'failed');
  assert.equal(refusal.failureReason, 'model_request_rejected');

  const maxTokens = await harness.run(session.id, 'STOP_MAX_TOKENS');
  assert.equal(maxTokens.status, 'failed');
  assert.equal(maxTokens.failureReason, 'model_context_exceeded');

  await harness.closeSession(session.id);
});

test('Antigravity driver applies setSystemPrompt across turns while preserving native session ID', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({ systemPrompt: 'SYS_A' });
  const first = await harness.run(session.id, 'TURN_1');
  assert.equal(first.status, 'completed');
  assert.match(first.text, /sys=SYS_A/);

  const updated = await harness.setSessionSystemPrompt(session.id, 'SYS_B');
  assert.equal(updated.nativeId, session.nativeId);

  const second = await harness.run(session.id, 'TURN_2');
  assert.equal(second.status, 'completed');
  assert.match(second.text, /sys=SYS_B/);
  assert.doesNotMatch(second.text, /SYS_A/);

  await harness.closeSession(session.id);
});

function recordPrompts(t) {
  const dir = mkdtempSync(join(tmpdir(), 'antigravity-prompts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'prompts.jsonl');
  return {
    env: { ...process.env, MOCK_ACP_PROMPT_LOG: file },
    read: () =>
      readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  };
}

test('Antigravity driver forwards resource_link and image prompt blocks and gates images on promptCapabilities', async (t) => {
  const prompts = recordPrompts(t);
  const withImages = createScriptedHarness({ env: prompts.env });
  t.after(() => withImages.dispose());

  // Calling listModels before describe should still preserve advertised promptCapabilities.
  await withImages.listModels();
  const readyInfo = await withImages.describe();
  assert.equal(readyInfo.capabilities.resourceLinks, true);
  assert.equal(readyInfo.capabilities.imageInput, true);

  const session = await withImages.createConversation();
  const blocks = [
    { type: 'text', text: 'INSPECT_BLOCKS' },
    {
      type: 'image',
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
      uri: 'file:///tmp/.hh-attachments/a1/shot.png',
    },
    {
      type: 'resource_link',
      uri: 'file:///tmp/.hh-attachments/a1/spec.md',
      name: 'spec.md',
      mimeType: 'text/markdown',
      title: 'Design Spec',
    },
  ];
  const delivered = await withImages.run(session.id, 'INSPECT_BLOCKS', { inputBlocks: blocks });
  assert.equal(delivered.status, 'completed');
  assert.deepEqual(prompts.read(), [blocks]);
  await withImages.closeSession(session.id);

  const withoutImages = createScriptedHarness({
    env: { ...prompts.env, MOCK_ACP_NO_IMAGE: '1' },
  });
  t.after(() => withoutImages.dispose());
  const noImageInfo = await withoutImages.describe();
  assert.equal(noImageInfo.capabilities.resourceLinks, true);
  assert.equal(noImageInfo.capabilities.imageInput, false);

  const restrictedSession = await withoutImages.createConversation();
  const linkOnly = [
    { type: 'text', text: 'INSPECT_BLOCKS' },
    {
      type: 'resource_link',
      uri: 'file:///tmp/notes.txt',
      name: 'notes.txt',
      mimeType: 'text/plain',
    },
  ];
  const linkRes = await withoutImages.run(restrictedSession.id, 'INSPECT_BLOCKS', {
    inputBlocks: linkOnly,
  });
  assert.equal(linkRes.status, 'completed');
  assert.deepEqual(prompts.read(), [blocks, linkOnly]);

  const rejectedImage = await withoutImages.run(restrictedSession.id, 'INSPECT_BLOCKS', {
    inputBlocks: [
      { type: 'text', text: 'INSPECT_BLOCKS' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ],
  });
  assert.equal(rejectedImage.status, 'failed');
  assert.equal(rejectedImage.failureReason, 'image_input_unsupported');
  assert.equal(rejectedImage.text, '');
  assert.equal(withoutImages.getSession(restrictedSession.id).outcomeUnknown, false);
  assert.deepEqual(prompts.read(), [blocks, linkOnly]);

  // Rejecting an unsupported image before dispatch must keep the session usable for subsequent turns.
  const followUp = await withoutImages.run(restrictedSession.id, 'STILL_USABLE');
  assert.equal(followUp.status, 'completed');
  assert.match(followUp.text, /msg=STILL_USABLE/);
  await withoutImages.closeSession(restrictedSession.id);

  const unavailable = createScriptedHarness({
    command: join(process.cwd(), 'nonexistent-agy-binary'),
  });
  t.after(() => unavailable.dispose());
  const unavailableInfo = await unavailable.describe();
  assert.equal(unavailableInfo.availability, 'unavailable');
  assert.equal(unavailableInfo.capabilities.imageInput, false);
});

test('Antigravity sends attachments only on the initial prompt of a steered run', async (t) => {
  const prompts = recordPrompts(t);
  const harness = createScriptedHarness({ env: prompts.env });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  const inputBlocks = [
    { type: 'text', text: 'STEERABLE' },
    { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
  ];
  const handle = harness.startRun(session.id, 'STEERABLE', { inputBlocks });
  await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));
  assert.deepEqual(await harness.steer(handle.id, 'FOLLOW_UP'), { status: 'accepted' });
  assert.equal((await handle.result).status, 'completed');
  assert.deepEqual(prompts.read(), [inputBlocks, [{ type: 'text', text: 'FOLLOW_UP' }]]);
  await harness.closeSession(session.id);
});

test('Antigravity driver steers in-flight turns (including chained steers) within one observed run', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));

  const first = await harness.steer(handle.id, 'STEER_HOLD:FIRST');
  assert.deepEqual(first, { status: 'accepted' });

  const second = await harness.steer(handle.id, 'SECOND');
  assert.deepEqual(second, { status: 'accepted' });

  const result = await handle.result;
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'P1_START|STEERED:STEER_HOLD:FIRST|STEERED:SECOND');

  await assert.rejects(() => harness.steer(handle.id, 'LATE'), RunNotActiveError);
  await harness.closeSession(session.id);
});

test('Antigravity driver advertises steer only for supporting peers and rejects unsupported peers cleanly', async (t) => {
  for (const [label, env] of [
    ['non-antigravity ACP peer', { ...process.env, MOCK_ACP_NO_AGY_META: '1' }],
    ['pre-1.5 Antigravity peer', { ...process.env, MOCK_ACP_VERSION: '1.4.9' }],
    ['1.5.0 prerelease peer', { ...process.env, MOCK_ACP_VERSION: '1.5.0-rc.1' }],
    ['explicit steer=false metadata', { ...process.env, MOCK_ACP_STEER_META_FALSE: '1' }],
  ]) {
    await t.test(label, async (st) => {
      const harness = createScriptedHarness({ env });
      st.after(() => harness.dispose());

      const info = await harness.describe();
      assert.equal(info.availability, 'ready');
      assert.equal(info.capabilities.steer, false);
      assert.equal(info.capabilities.currentRunSteer, false);

      const session = await harness.createConversation();
      const handle = harness.startRun(session.id, 'HANG');
      await handle.accepted;

      const receipt = await harness.steer(handle.id, 'SHOULD_NOT_STEER');
      assert.equal(receipt.status, 'not_supported');
      assert.equal(receipt.disposition, 'next-turn');

      await harness.interrupt(handle.id);
      const result = await handle.result;
      assert.equal(result.status, 'cancelled');
    });
  }
});

test('Antigravity driver handles steer with cancellation and permission interactions', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({ permission: 'ask' });

  // 1. Steer rejected while client approval is pending; original run remains healthy.
  const permHandle = harness.startRun(session.id, 'NEED_PERMISSION');
  const approvalEvent = await waitForEvent(permHandle, (e) => e.type === 'approval.requested');
  const duringApproval = await harness.steer(permHandle.id, 'WHILE_WAITING_APPROVAL');
  assert.equal(duringApproval.status, 'not_supported');
  assert.equal(duringApproval.disposition, 'next-turn');
  assert.equal(duringApproval.reason, 'approval_pending');

  await harness.respondApproval(permHandle.id, approvalEvent.request.id, 'allow');
  const permResult = await permHandle.result;
  assert.equal(permResult.status, 'completed');
  assert.equal(permResult.text, 'APPROVED');

  // 2. Permission requested after steering still routes through the same observed run.
  const steeredPermHandle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(
    steeredPermHandle,
    (e) => e.type === 'text.delta' && e.text.includes('P1_START'),
  );
  const steerToPerm = await harness.steer(steeredPermHandle.id, 'STEER_PERMISSION');
  assert.deepEqual(steerToPerm, { status: 'accepted' });
  const steeredApproval = await waitForEvent(
    steeredPermHandle,
    (e) => e.type === 'approval.requested',
  );
  await harness.respondApproval(steeredPermHandle.id, steeredApproval.request.id, 'allow');
  const steeredPermRes = await steeredPermHandle.result;
  assert.equal(steeredPermRes.status, 'completed');
  assert.equal(steeredPermRes.text, 'P1_START|STEER_PERM:allow');

  // 3. Peer-side RPC rejection (e.g. question pending) rolls back handoff and keeps P1 intact.
  const questionHandle = harness.startRun(session.id, 'STEERABLE_QUESTION');
  await waitForEvent(questionHandle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));
  const rejectedOnWire = await harness.steer(questionHandle.id, 'DURING_QUESTION');
  assert.equal(rejectedOnWire.status, 'not_supported');
  assert.equal(rejectedOnWire.disposition, 'next-turn');
  assert.equal(rejectedOnWire.reason, 'approval_pending');
  const questionRes = await questionHandle.result;
  assert.equal(questionRes.status, 'completed');
  assert.equal(questionRes.text, 'P1_START|P1_DONE');

  // 4. Interrupt after steer cancels the handed-off prompt cleanly.
  const cancelHandle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(cancelHandle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));
  const accepted = await harness.steer(cancelHandle.id, 'STEER_HOLD:BEFORE_CANCEL');
  assert.deepEqual(accepted, { status: 'accepted' });
  await harness.interrupt(cancelHandle.id);
  const cancelled = await cancelHandle.result;
  assert.equal(cancelled.status, 'cancelled');

  await harness.closeSession(session.id);
});

test('Antigravity driver maps peer steer rejection to next-turn and keeps active prompt intact', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_REJECT_STEER: '1' },
  });
  t.after(() => harness.dispose());

  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));

  const receipt = await harness.steer(handle.id, 'REJECTED_STEER');
  assert.equal(receipt.status, 'not_supported');
  assert.equal(receipt.disposition, 'next-turn');

  const result = await handle.result;
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'P1_START|P1_DONE');
  await harness.closeSession(session.id);
});

test('Antigravity driver reports unknown when transport drops or steer acknowledgement times out', async (t) => {
  await t.test('transport drop during steer', async (st) => {
    const harness = createScriptedHarness({
      env: { ...process.env, MOCK_ACP_DROP_ON_STEER: '1' },
    });
    st.after(() => harness.dispose());

    const session = await harness.createConversation();
    const handle = harness.startRun(session.id, 'STEERABLE');
    await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));

    const receipt = await harness.steer(handle.id, 'CRASH_ON_STEER');
    assert.deepEqual(receipt, { status: 'unknown' });

    const result = await handle.result;
    assert.equal(result.status, 'unknown');
    assert.equal(result.failureReason, 'runtime_connection_lost');
  });

  await t.test('steer acknowledgement timeout leaves active run alive', async (st) => {
    const harness = createScriptedHarness({
      timeoutMs: 250,
      env: { ...process.env, MOCK_ACP_HANG_STEER: '1' },
    });
    st.after(() => harness.dispose());

    const session = await harness.createConversation();
    const handle = harness.startRun(session.id, 'STEERABLE');
    await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));

    const receipt = await harness.steer(handle.id, 'UNACKED_STEER');
    assert.deepEqual(receipt, { status: 'unknown' });

    // The underlying session was not killed by the steer timeout, so interrupt still works.
    await harness.interrupt(handle.id);
    const result = await handle.result;
    assert.equal(result.status, 'cancelled');
  });
});

async function startSteeringCase(t) {
  const harness = createScriptedHarness({ timeoutMs: 550 });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(
    handle,
    (event) => event.type === 'text.delta' && event.text.includes('P1_START'),
  );
  return { harness, handle };
}

test(
  'steering regression F1: a processed prompt followed by a generic error is not safe to retry',
  { timeout: 10000 },
  async (t) => {
    const { harness, handle } = await startSteeringCase(t);
    const receipt = await harness.steer(handle.id, 'PROCESSED_WITH_ERROR');
    const result = await handle.result;
    t.diagnostic(JSON.stringify({ receipt, status: result.status, text: result.text }));
    assert.match(result.text, /ALREADY_HANDLED/);
    assert.equal(receipt.status, 'unknown');
    assert.notEqual(receipt.disposition, 'next-turn');
    assert.equal(result.status, 'completed');
    assert.match(result.text, /ORIGINAL_DONE/);
  },
);

for (const [control, status, failureReason] of [
  ['BATCHED_REJECTION', 'completed', undefined],
  ['REJECT_AFTER_END', 'completed', undefined],
  ['REJECT_AFTER_LIMIT', 'failed', 'model_context_exceeded'],
]) {
  test(
    'steering regression F2: retain original result for ' + control,
    { timeout: 10000 },
    async (t) => {
      const { harness, handle } = await startSteeringCase(t);
      const receipt = await harness.steer(handle.id, control);
      const result = await handle.result;
      t.diagnostic(
        JSON.stringify({ receipt, status: result.status, failureReason: result.failureReason }),
      );
      assert.deepEqual(
        [receipt.status, receipt.disposition, result.status, result.failureReason],
        ['not_supported', 'next-turn', status, failureReason],
      );
      assert.match(result.text, /ORIGINAL_DONE/);
    },
  );
}

test('Antigravity emits a correlated late acceptance before the run ends', async (t) => {
  const { harness, handle } = await startSteeringCase(t);
  const identity = { inputId: 'follow-up', attemptId: 'first-attempt' };
  assert.deepEqual(await harness.steer(handle.id, 'LATE_ACCEPTED', identity), {
    status: 'unknown',
  });
  const event = await waitForEvent(handle, (item) => item.type === 'steer.updated');
  assert.equal(event.inputId, identity.inputId);
  assert.equal(event.attemptId, identity.attemptId);
  assert.deepEqual(event.receipt, { status: 'accepted' });
  assert.match((await handle.result).text, /LATE_OUTPUT/);
});

test(
  'steering regression F3: a late rejection must not detach an accepted third prompt',
  { timeout: 10000 },
  async (t) => {
    const { harness, handle } = await startSteeringCase(t);
    const identity = { inputId: 'second', attemptId: 'first-attempt' };
    const second = await harness.steer(handle.id, 'SECOND_UNCONFIRMED', identity);
    assert.equal(second.status, 'unknown');
    const third = await harness.steer(handle.id, 'THIRD_DURING_UNCERTAINTY');
    assert.deepEqual(third, {
      status: 'not_supported',
      disposition: 'next-turn',
      reason: 'steer_pending',
    });
    const event = await waitForEvent(handle, (item) => item.type === 'steer.updated');
    assert.equal(event.inputId, identity.inputId);
    assert.equal(event.attemptId, identity.attemptId);
    assert.equal(event.receipt.status, 'not_supported');
    const result = await handle.result;
    assert.equal(result.status, 'completed');
    assert.doesNotMatch(result.text, /THIRD_HANDLED/);
  },
);

test('a steered prompt can be accepted and then hit the token limit', async (t) => {
  const { harness, handle } = await startSteeringCase(t);
  const receipt = await harness.steer(handle.id, 'STEER_LIMIT', {
    inputId: 'follow-up',
    attemptId: 'first',
  });
  assert.deepEqual(receipt, { status: 'accepted' });
  const result = await handle.result;
  assert.equal(result.status, 'failed');
  assert.equal(result.failureReason, 'model_context_exceeded');
  assert.match(result.text, /STEERED:STEER_LIMIT/);
});

test('an empty ACP reply cannot acknowledge a steer', async (t) => {
  const { harness, handle } = await startSteeringCase(t);
  assert.deepEqual(await harness.steer(handle.id, 'MALFORMED_ACK'), { status: 'unknown' });
  assert.equal((await handle.result).status, 'completed');
});

test('Antigravity includes cachedReadTokens in total inputTokens for usage updates and prompt results', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({
    model: { id: 'gemini-4-neon-high' },
    permission: 'full',
  });
  const handle = harness.startRun(session.id, 'CACHED_USAGE');
  const usages = [];
  for await (const event of handle.events()) {
    if (event.type === 'usage.updated') usages.push(event.usage);
  }
  const result = await handle.result;
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'CACHED_OK');
  assert.deepEqual(usages, [
    {
      inputTokens: 160,
      cachedInputTokens: 150,
      outputTokens: 4,
      reasoningOutputTokens: 2,
      totalTokens: 164,
    },
    {
      inputTokens: 255,
      cachedInputTokens: 200,
      outputTokens: 12,
      reasoningOutputTokens: 6,
      totalTokens: 267,
    },
  ]);

  await harness.closeSession(session.id);
});

test('Antigravity child activity prevents replay after a missing plan model', async (t) => {
  const { cwd, options } = activityWorkspace(t);
  const prompts = recordPrompts(t);
  const harness = createScriptedHarness({
    cwd,
    env: { ...prompts.env, MOCK_MODEL_FAULT: 'child-model' },
  });
  t.after(() => harness.dispose());
  const session = await harness.createConversation(options);
  const result = await harness.run(session.id, 'CHILD_ACTIVITY');
  assert.equal(prompts.read().length, 1);
  assert.equal(result.status, 'failed');
  assert.match(result.failureDetails, /plan model not specified/);
});

test('Antigravity fails without replay for a missing plan model on an accepted steer', async (t) => {
  const prompts = recordPrompts(t);
  const harness = createScriptedHarness({ env: prompts.env });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'HANG');
  await handle.accepted;
  assert.equal((await harness.steer(handle.id, 'STEER_MODEL_ERROR')).status, 'accepted');
  const result = await handle.result;
  assert.equal(prompts.read().length, 2);
  assert.equal(result.status, 'failed');
  assert.match(result.failureDetails, /plan model not specified/);
});

for (const control of ['STEER_AFTER_NETWORK', 'STEER_NETWORK']) {
  test('Antigravity retains a network failure across batched prompts: ' + control, async (t) => {
    const prompts = recordPrompts(t);
    const harness = createScriptedHarness({ env: prompts.env });
    t.after(() => harness.dispose());
    const session = await harness.createConversation();
    const handle = harness.startRun(session.id, 'HANG');
    await handle.accepted;
    assert.equal((await harness.steer(handle.id, control)).status, 'accepted');
    const result = await handle.result;
    assert.equal(prompts.read().length, 2);
    assert.match(
      result.text,
      control === 'STEER_NETWORK'
        ? /Original answer.*network issue/s
        : /network issue.*Follow-up answer/s,
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.failureReason, 'model_service_unavailable');
  });
}

for (const fault of ['network', 'network-tool', 'network-quote']) {
  test('Antigravity offline notice: ' + fault, async (t) => {
    const prompts = recordPrompts(t);
    const harness = createScriptedHarness({ env: { ...prompts.env, MOCK_MODEL_FAULT: fault } });
    t.after(() => harness.dispose());
    const session = await harness.createConversation({ model: { id: 'claude-opus-5-5-high' } });
    const handle = harness.startRun(session.id, 'Hello');
    let tools = 0;
    let streamed = '';
    for await (const event of handle.events()) {
      if (event.type === 'tool.started') tools++;
      if (event.type === 'text.delta') streamed += event.text;
    }
    const result = await handle.result;
    assert.equal(prompts.read().length, 1);
    assert.equal(tools, fault === 'network-tool' ? 1 : 0);
    assert.equal(streamed, result.text);
    if (fault === 'network-quote') {
      assert.equal(result.status, 'completed');
      assert.match(result.text, /network issue.*you asked about/s);
    } else {
      assert.equal(result.status, 'failed');
      assert.match(result.failureDetails, /network issue connecting to the server/);
    }
  });
}

for (const fault of [
  'empty',
  'once',
  'rpc',
  'short',
  'crlf',
  'bare',
  'bare-lf',
  'bare-crlf',
  'persistent',
  'tool',
  'quote',
  'disconnect',
]) {
  test('Antigravity model startup: ' + fault, async (t) => {
    const prompts = recordPrompts(t);
    const harness = createScriptedHarness({
      env: { MOCK_MODEL_FAULT: fault, MOCK_ACP_PROMPT_LOG: prompts.env.MOCK_ACP_PROMPT_LOG },
    });
    t.after(() => harness.dispose());
    const session = await harness.createConversation({
      model: { id: 'claude-opus-5-5-high' },
      permission: 'auto',
    });
    const handle = harness.startRun(session.id, 'Hello');
    let streamed = '';
    const deltas = [];
    let tools = 0;
    for await (const event of handle.events()) {
      if (event.type === 'text.delta') {
        streamed += event.text;
        deltas.push(event.text);
      }
      if (event.type === 'tool.started') tools++;
    }
    const result = await handle.result;
    if (['persistent', 'tool', 'disconnect'].includes(fault)) {
      assert.equal(result.status, 'failed');
      assert.match(result.failureDetails, /plan model not specified/);
      assert.equal(tools, fault === 'tool' ? 1 : 0);
    } else {
      assert.equal(result.status, 'completed');
      assert.match(
        result.text,
        fault === 'quote'
          ? /plan model not specified.*you asked about/s
          : /model=claude-opus-5-5-high mode=accept-edits.*msg=Hello/,
      );
    }
    assert.equal(streamed, result.text);
    if (fault === 'quote') {
      assert.equal(deltas.length, 2);
      assert.equal(deltas[1], ' More details.');
    } else assert.doesNotMatch(streamed, /plan model not specified/);
    const attempts = prompts.read();
    assert.equal(
      attempts.length,
      ['once', 'rpc', 'short', 'crlf', 'bare', 'bare-lf', 'bare-crlf', 'persistent'].includes(fault)
        ? 2
        : 1,
    );
    if (fault === 'once') {
      assert.notEqual(attempts[0].pid, attempts[1].pid);
      assert.equal(attempts[0].sid, session.nativeId);
      assert.equal(attempts[1].sid, session.nativeId);
      assert.deepEqual(attempts[0].blocks, attempts[1].blocks);
      await harness.setSessionModel(session.id);
      assert.match((await harness.run(session.id, 'Next')).text, /model=gemini-4-neon-high/);
    } else assert.deepEqual(attempts.at(-1), attempts[0]);
    if (fault === 'persistent') {
      const next = await harness.run(session.id, 'Next');
      assert.equal(next.status, 'completed');
      assert.match(next.text, /model=claude-opus-5-5-high/);
      assert.ok(!harness.getSession(session.id).outcomeUnknown);
      assert.equal(prompts.read().length, 3);
    }
  });
}

test('Antigravity keeps text turns available if the replacement loses image support', async (t) => {
  const prompts = recordPrompts(t);
  const harness = createScriptedHarness({
    env: { ...prompts.env, MOCK_MODEL_FAULT: 'once', MOCK_ACP_NO_IMAGE: 'after-prompt' },
  });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  const inputBlocks = [
    { type: 'text', text: 'Hello' },
    { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
  ];
  assert.equal((await harness.run(session.id, 'Hello', { inputBlocks })).status, 'failed');
  assert.equal((await harness.run(session.id, 'Next')).status, 'completed');
  assert.deepEqual(
    prompts.read().map(({ sid, blocks }) => [sid, blocks]),
    [
      [session.nativeId, inputBlocks],
      [session.nativeId, [{ type: 'text', text: 'Next' }]],
    ],
  );
});

test('Antigravity accepts model and instruction changes after a retired model worker', async (t) => {
  const harness = createScriptedHarness({ env: { MOCK_MODEL_FAULT: 'persistent' } });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  assert.equal((await harness.run(session.id, 'Hello')).status, 'failed');
  const model = await harness.setSessionModel(session.id, { id: 'claude-opus-5-5-high' });
  assert.equal(model.nativeId, session.nativeId);
  assert.match((await harness.run(session.id, 'Next')).text, /model=claude-opus-5-5-high/);
  assert.equal((await harness.run(session.id, 'Hello')).status, 'failed');
  const updated = await harness.setSessionSystemPrompt(session.id, 'SYS_NEW');
  assert.equal(updated.nativeId, session.nativeId);
  assert.match(
    (await harness.run(session.id, 'Again')).text,
    /model=claude-opus-5-5-high .*sys=SYS_NEW/,
  );
});

test('Antigravity discards a session when an unconfirmed model cannot be selected', async (t) => {
  const harness = createScriptedHarness({
    env: { MOCK_MODEL_FAULT: 'empty', MOCK_REJECT_MODEL: 'missing' },
  });
  t.after(() => harness.dispose());
  await assert.rejects(
    harness.createConversation({ model: { id: 'missing' } }),
    /Unknown model ID/,
  );
  await assert.rejects(harness.createConversation(), /plan model not specified/);
  const next = await harness.createConversation({ model: { id: 'available' } });
  assert.match((await harness.run(next.id, 'Hello')).text, /model=available/);
});

function mountEchoTool(harness, execute) {
  harness.mount({
    id: 'echo',
    version: '1.0.0',
    tools: [
      {
        name: 'echo_tool',
        description: 'Echo',
        inputSchema: { type: 'object' },
        execute,
      },
    ],
  });
}

test(
  'host MCP progress keeps only its own silent ACP turn alive',
  { timeout: 10000 },
  async (t) => {
    const active = createScriptedHarness();
    const idle = createScriptedHarness();
    t.after(() => Promise.all([active.dispose(), idle.dispose()]));
    mountEchoTool(active, async () => {
      t.mock.timers.tick(120_000);
      return 'done';
    });
    const first = await active.createConversation();
    const second = await idle.createConversation();
    assert.equal(first.nativeId, second.nativeId);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const waiting = idle.startRun(second.id, 'STUCK_CANCEL');
    const working = active.startRun(first.id, 'CALL_MCP');
    await Promise.all([waiting.accepted, working.accepted]);
    // Each gap is shorter than the default idle deadline. The peer sends no ACP tool updates.
    t.mock.timers.tick(120_000);
    await waitForEvent(working, (event) => event.type === 'tool.completed');
    await new Promise(setImmediate);
    t.mock.timers.tick(120_000);
    const result = await working.result;
    assert.equal(result.status, 'completed');
    assert.equal(result.text, 'MCP="done"');
    assert.equal((await waiting.result).failureReason, 'runtime_timeout');
  },
);

test('a denied MCP request does not extend a silent turn', { timeout: 10000 }, async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());
  let calls = 0;
  mountEchoTool(harness, async () => ++calls);
  const session = await harness.createConversation();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = harness.startRun(session.id, 'CALL_MCP', { authorizeTool: async () => 'deny' });
  await run.accepted;
  t.mock.timers.tick(120_000);
  await waitForEvent(run, (event) => event.type === 'tool.completed' && event.failed);
  await new Promise(setImmediate);
  t.mock.timers.tick(120_000);
  assert.equal((await run.result).failureReason, 'runtime_timeout');
  assert.equal(calls, 0);
});

test('Antigravity never replays after a host MCP invocation without ACP tool updates', async (t) => {
  const harness = createScriptedHarness({ env: { MOCK_MODEL_FAULT: 'mcp' } });
  t.after(() => harness.dispose());
  let calls = 0;
  mountEchoTool(harness, async () => ++calls);
  const session = await harness.createConversation();
  const result = await harness.run(session.id, 'CALL_MCP');
  assert.equal(result.status, 'failed');
  assert.equal(calls, 1);
});

test(
  'Antigravity interrupt during worker replacement prevents replay',
  { timeout: 5000 },
  async (t) => {
    const prompts = recordPrompts(t);
    const harness = createScriptedHarness({
      env: { MOCK_MODEL_FAULT: 'cancel', MOCK_ACP_PROMPT_LOG: prompts.env.MOCK_ACP_PROMPT_LOG },
    });
    t.after(() => harness.dispose());
    const session = await harness.createConversation();
    const handle = harness.startRun(session.id, 'Hello');
    await handle.accepted;
    for (let i = 0; i < 150; i++) {
      if (existsSync(prompts.env.MOCK_ACP_PROMPT_LOG) && prompts.read().at(-1) === 'resuming')
        break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(prompts.read().at(-1), 'resuming');
    await harness.interrupt(handle.id);
    assert.equal((await handle.result).status, 'cancelled');
    assert.equal(prompts.read().length, 2);
  },
);

test(
  'Antigravity keeps the confirmed default and session approval across recovery',
  { timeout: 5000 },
  async (t) => {
    const harness = createScriptedHarness({ env: { MOCK_MODEL_FAULT: 'once' } });
    t.after(() => harness.dispose());
    const session = await harness.createConversation();
    const first = harness.startRun(session.id, 'NEED_PERMISSION');
    const approval = await waitForEvent(first, (e) => e.type === 'approval.requested');
    await harness.respondApproval(first.id, approval.request.id, 'allow-session');
    assert.equal((await first.result).text, 'APPROVED');
    assert.match((await harness.run(session.id, 'Hello')).text, /model=gemini-4-neon-high/);
    assert.equal((await harness.run(session.id, 'NEED_PERMISSION')).text, 'APPROVED');
  },
);

test('Antigravity keeps a startup RPC failure even if a steer was accepted', async (t) => {
  const prompts = recordPrompts(t);
  const harness = createScriptedHarness({ env: prompts.env });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(handle, (e) => e.type === 'text.delta');
  assert.equal((await harness.steer(handle.id, 'STEER_AFTER_MODEL_FAILURE')).status, 'accepted');
  assert.equal((await handle.result).status, 'failed');
  assert.equal(prompts.read().length, 2);
});

test('Antigravity keeps a standalone startup error separate from a subsequent steer reply', async (t) => {
  const prompts = recordPrompts(t);
  const harness = createScriptedHarness({ env: prompts.env });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'HANG');
  await handle.accepted;
  await harness.steer(handle.id, 'STEER_AFTER_MODEL_TEXT');
  assert.equal((await handle.result).status, 'failed');
  assert.equal(prompts.read().length, 2);
});

for (const [target, reported, config, expected] of [
  ['next', 'next', false, 'ok'],
  ['next', 'next:high', true, 'ok'],
  ['next', 'next-high', false, 'ok'],
  ['next', 'next', true, 'persistent'],
  ['next', 'nextgen', false, 'reject'],
  ['next', 'next-other', false, 'reject'],
  ['next', 'next:other', true, 'reject'],
  ['MODEL_PLACEHOLDER_1', 'MODEL_PLACEHOLDER_1', false, 'reject'],
]) {
  test('Antigravity stale model ' + reported + ' ' + expected, async (t) => {
    const log = recordPrompts(t);
    const harness = createScriptedHarness({
      env: {
        ...log.env,
        MOCK_MODEL_FAULT: expected === 'persistent' ? 'stale-always' : 'stale-model',
        MOCK_ACP_CONFIG_ONLY: config ? '1' : '',
        MOCK_REPORTED_MODEL: reported,
      },
    });
    t.after(() => harness.dispose());
    const session = await harness.createConversation();
    const change = harness.setSessionModel(session.id, { id: target });
    if (expected === 'ok') await change;
    else await assert.rejects(change, /Unknown model ID/);
    const events = log.read();
    assert.equal(events.length, expected === 'persistent' ? 3 : expected === 'reject' ? 1 : 2);
    if (expected !== 'reject') {
      assert.equal(events[1].resume, session.nativeId);
      assert.notEqual(events[1].pid, events[0].pid);
    }
    if (expected === 'ok')
      assert.match((await harness.run(session.id, 'Next')).text, /model=next /);
    if (expected === 'persistent')
      assert.equal((await harness.run(session.id, 'Next')).status, 'completed');
  });
}

test('Antigravity rejects a disconnect during the before hook without leaving a pending run', async (t) => {
  let client;
  class DisconnectableDriver extends AntigravityDriver {
    async launchClient(options) {
      const started = await super.launchClient(options);
      client = started.client;
      return started;
    }
  }
  const driver = new DisconnectableDriver({
    cwd: process.cwd(),
    command: process.execPath,
    commandArgs: [fixture, 'acp'],
  });
  const harness = new Harness(driver);
  t.after(() => harness.dispose());
  harness.mount({
    id: 'disconnect',
    version: '1',
    hooks: { 'run.before': () => client.stop() },
  });
  const session = await harness.createConversation();
  await assert.rejects(harness.run(session.id, 'unsent'), /runtime_connection_lost/);
  assert.equal(harness.getSession(session.id).outcomeUnknown, false);
  await harness.closeSession(session.id);
});

test('A late stale-model rejection cannot retire a worker running another prompt', async (t) => {
  const gate = Promise.withResolvers();
  class DelayedDriver extends AntigravityDriver {
    async applySessionModel(client, id, model, ...args) {
      if (model !== 'next') return super.applySessionModel(client, id, model, ...args);
      await gate.promise;
      throw new AcpRpcError(-32602, 'Unknown model ID: next');
    }
  }
  const prompts = recordPrompts(t);
  const driver = new DelayedDriver({
    cwd: process.cwd(),
    command: process.execPath,
    commandArgs: [fixture, 'acp'],
    env: prompts.env,
  });
  const harness = new Harness(driver);
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  // Exercise the driver directly, bypassing the Harness model-switch lock.
  const change = driver.setModel(session.nativeId, { id: 'next' });
  const handle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(handle, (event) => event.type === 'text.delta');
  gate.resolve();
  await assert.rejects(change, /busy/);
  await assert.rejects(driver.setModel(session.nativeId, { id: 'next' }), /busy/);
  assert.equal(prompts.read().length, 1);
  assert.equal((await harness.steer(handle.id, 'finish')).status, 'accepted');
  assert.equal((await handle.result).status, 'completed');
  assert.equal(prompts.read().length, 2);
});
