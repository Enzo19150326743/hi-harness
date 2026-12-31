import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// `ws` is a driver dependency, not a root one; resolve it from the OpenClaw driver package.
const driverRequire = createRequire(
  new URL('../../packages/harness-driver-openclaw/package.json', import.meta.url),
);
const { WebSocketServer } = driverRequire('ws');
import { eventDispatchTools } from '../../packages/contracts/dist/index.js';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createChatClient } from '../../packages/client-sdk/dist/index.js';

const mockAcp = fileURLToPath(
  new URL('../../packages/harness-driver-antigravity/tests/fixtures/mock-acp.mjs', import.meta.url),
);
const mockClaude = fileURLToPath(
  new URL(
    '../../packages/harness-driver-claude-code/tests/fixtures/mock-claude.mjs',
    import.meta.url,
  ),
);

async function startMockOpenCodeServer(t) {
  let toolIds = [];
  let seq = 0;
  const sessions = new Map();
  const requests = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : undefined;
    const reply = (value, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    if (req.method === 'GET' && url.pathname === '/global/health') {
      return reply({ healthy: true, version: '1.19.4' });
    }
    if (req.method === 'GET' && url.pathname === '/provider') {
      return reply({
        all: [
          {
            id: 'mock-provider',
            models: {
              'mock-model': { id: 'mock-model', name: 'Mock Model' },
              'mock-alt': { id: 'mock-alt', name: 'Mock Alt' },
            },
          },
        ],
        connected: ['mock-provider'],
        default: { 'mock-provider': 'mock-model' },
      });
    }
    if (req.method === 'GET' && url.pathname === '/experimental/tool/ids') {
      return reply(toolIds);
    }
    if (req.method === 'GET' && url.pathname === '/session/status') {
      return reply({});
    }
    if (req.method === 'POST' && url.pathname === '/session') {
      const id = 'oc_ses_' + ++seq;
      const session = { id, metadata: body?.metadata ?? {}, turns: [] };
      sessions.set(id, session);
      return reply(session);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/session/')) {
      const id = decodeURIComponent(url.pathname.slice('/session/'.length));
      const session = sessions.get(id);
      if (!session) return reply({ error: 'not_found' }, 404);
      return reply(session);
    }
    if (req.method === 'POST' && /^\/session\/[^/]+\/message$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split('/')[2]);
      const session = sessions.get(id);
      if (!session) return reply({ error: 'not_found' }, 404);
      requests.push({ id, body });
      const turn = session.turns.length + 1;
      const text = `oc_session=${id} turn=${turn} model=${body.model?.providerID}/${body.model?.modelID} tools_all_false=${Object.values(body.tools ?? {}).every((v) => v === false)}`;
      session.turns.push({ user: body, text });
      return reply({
        info: {
          id: 'oc_msg_' + turn,
          sessionID: id,
          parentID: body.messageID,
          role: 'assistant',
          finish: 'stop',
        },
        parts: [{ type: 'text', text }],
      });
    }
    return reply({ error: 'unhandled', path: url.pathname }, 404);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return {
    baseUrl: 'http://127.0.0.1:' + server.address().port,
    setToolIds(ids) {
      toolIds = ids;
    },
    requests,
  };
}

async function startService(
  t,
  root,
  profiles,
  { manageHarnesses = true, extraAccounts = [], authenticate } = {},
) {
  const runtimeConfigPath = join(root, 'profiles.json');
  await writeFile(runtimeConfigPath, JSON.stringify({ profiles }));
  const token = 'sidechat-runtimes-e2e-token-for-gateway';
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0 },
      runtimeConfigPath,
      storage: { dataRoot: root },
      agent: { config: { workspaceRoot: join(root, 'agents') } },
      accounts: [
        { tenantId: 'test', accountId: 'owner', token, manageHarnesses },
        ...extraAccounts,
      ],
    },
  );
  const start = () => startRuntimeService(config, { authenticate });
  let service = await start();
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  });
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(service.url + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json();
    if (response.status !== 200)
      throw Object.assign(new Error(JSON.stringify(value)), { status: response.status, value });
    return value;
  };
  return {
    client: createChatClient({ request }),
    get service() {
      return service;
    },
    async restart() {
      await service.stop();
      service = await start();
    },
  };
}

test('local references list, search and freeze only visible text without starting a CLI', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-local-references-'));
  const claude = join(root, 'projects', '-work');
  const gemini = join(root, '.gemini', 'tmp', 'workspace', 'chats');
  const agy = join(root, 'antigravity-cli', 'brain', 'agy-id', '.system_generated', 'logs');
  for (const dir of [claude, gemini, agy]) await mkdir(dir, { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: root, GEMINI_CLI_HOME: root };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
  const profiles = ['claude-code', 'antigravity', 'gemini'].map((kind) => ({
    kind,
    profileId: kind,
    cwd: root,
    command: join(root, 'no-cli'),
    ...(kind === 'antigravity' && { commandArgs: ['--gemini-dir', root] }),
  }));
  const log = (...rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  const hidden = { type: 'thinking', thinking: 'private' };
  for (let i = 0; i < 12; i++) {
    const id = 'session-' + i;
    await writeFile(
      join(claude, id + '.jsonl'),
      log(
        { type: 'user', sessionId: id, cwd: '/work', message: { content: 'Question ' + i } },
        { type: 'user', isMeta: true, message: { content: 'private' } },
        { type: 'user', message: { content: [{ type: 'tool_result', content: 'private' }] } },
        { type: 'assistant', message: { content: [hidden, { type: 'text', text: 'Answer' }] } },
      ),
    );
  }
  await writeFile(join(claude, 'broken.jsonl'), 'invalid');
  await symlink(join(claude, 'session-0.jsonl'), join(claude, 'outside.jsonl'));
  await writeFile(
    join(agy, 'transcript_full.jsonl'),
    log(
      {
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        step_index: 1,
        content:
          '<USER_REQUEST>\n<system-reminder>private\n[Turn initiated directly by the user]\n</system-reminder>\n\nQuestion\n</USER_REQUEST>\nprivate',
      },
      { type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'private' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'CANCELED', content: 'private' },
      {
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        status: 'DONE',
        step_index: 2,
        thinking: 'private',
        content: 'Answer',
      },
    ),
  );
  const rows = [
    { id: 'u', type: 'user', content: 'private', displayContent: [{ text: 'Question' }] },
    { id: 'a', type: 'gemini', content: [{ thought: true, text: 'private' }, { text: 'Answer' }] },
  ];
  await writeFile(
    join(gemini, 'session-a.json'),
    JSON.stringify({ sessionId: 'legacy', messages: rows }),
  );
  await writeFile(
    join(gemini, 'session-b.jsonl'),
    log(
      { sessionId: 'current' },
      ...rows,
      { type: 'user', id: 'old', content: 'private' },
      { $rewindTo: 'old' },
    ),
  );
  await writeFile(
    join(gemini, 'session-c.jsonl'),
    log(
      { sessionId: 'patched', projectHash: 'workspace' },
      { id: 'removed-user', type: 'user', content: 'private question' },
      { id: 'u', type: 'user', content: 'Question' },
      { id: 'removed-reply', type: 'gemini', content: 'private answer' + 'x'.repeat(65536) },
      { id: 'a', type: 'gemini', content: 'Answer' },
      { $patch: { removeIds: ['removed-user', 'removed-reply'] } },
    ),
  );
  const { client } = await startService(t, root, profiles);
  const sources = await client.referenceSources();
  assert.deepEqual(
    sources.map((s) => s.id),
    profiles.map(({ kind }) => kind + ':' + kind),
  );
  for (const source of sources) {
    assert.ok(source.searchable && source.crossProfile);
    const sourceId = source.id;
    const first = await client.referenceSessions({ sourceId });
    let items = first.items;
    if (source.profileId === 'claude-code') {
      assert.equal(items.length, 10);
      const next = await client.referenceSessions({ sourceId, cursor: first.nextCursor });
      assert.equal(new Set([...items, ...next.items].map((item) => item.id)).size, 12);
      assert.equal(next.nextCursor, undefined);
      items = (await client.referenceSessions({ sourceId, query: 'qUestion 11' })).items;
      assert.deepEqual(
        items.map((item) => item.id),
        ['session-11'],
      );
      assert.equal(items[0].project.name, 'work');
    } else if (source.profileId === 'gemini') {
      assert.equal(items.length, 3);
      assert.equal(items.find((item) => item.id === 'patched')?.title, 'Question');
      const removed = await client.referenceSessions({ sourceId, query: 'private question' });
      assert.deepEqual(removed.items, []);
    } else assert.equal(items.length, 1);
    for (const item of items) {
      assert.match(item.title, /^Question/);
      const ref = await client.prepareReference({ sourceId, id: item.id });
      assert.equal(ref.sourceLabel, source.label);
      assert.doesNotMatch(ref.contextText, /private/);
      if (source.profileId === 'claude-code') await rm(join(claude, 'session-11.jsonl'));
      assert.equal(
        (await client.previewReference(ref.id)).content,
        '用户：\n' + item.title + '\n\n助手：\nAnswer',
      );
    }
    await assert.rejects(client.prepareReference({ sourceId, id: '../outside' }), { status: 404 });
  }
});

test('missing DSH and empty Pi history do not appear in the source catalog', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-references-empty-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });
  await mkdir(join(root, 'sessions', '--project--'), { recursive: true });
  const { client } = await startService(t, root, [
    { kind: 'dsh', profileId: 'dsh', cwd: root, command: join(root, 'missing-dsh') },
    { kind: 'pi', profileId: 'pi', cwd: root },
    { kind: 'antigravity', profileId: 'empty', cwd: root, commandArgs: ['--gemini-dir', root] },
  ]);
  assert.deepEqual(await client.referenceSources(), []);
});

for (const [mode, options] of [
  ['no host permission', { manageHarnesses: false }],
  [
    'multiple tenants',
    { extraAccounts: [{ tenantId: 'other', accountId: 'member', token: 'other-account-token' }] },
  ],
  [
    'external authentication',
    {
      authenticate: async () => ({
        scope: { tenantId: 'test', accountId: 'owner' },
        principalId: 'owner',
      }),
    },
  ],
]) {
  test('host files are inaccessible with ' + mode, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-references-private-'));
    const local = ['claude-code', 'antigravity', 'gemini'].map((kind) => ({
      kind,
      profileId: 'local-' + kind,
      cwd: root,
    }));
    const { client } = await startService(
      t,
      root,
      [...local, { kind: 'pi', profileId: 'scoped', cwd: root }],
      options,
    );
    assert.deepEqual(await client.referenceSources(), []);
    assert.deepEqual(await client.referenceSessions({ sourceId: 'pi:scoped' }), { items: [] });
    for (const { kind, profileId } of local) {
      const sourceId = kind + ':' + profileId;
      await assert.rejects(client.referenceSessions({ sourceId }), { status: 404 });
      await assert.rejects(client.prepareReference({ sourceId, id: 'guess' }), { status: 404 });
    }
  });
}

test('Runtime Service supports creating and continuing multi-turn sidechats on Antigravity, Claude Code, and OpenCode 1.x while keeping native history gated', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-sidechat-runtimes-e2e-'));
  const openCode = await startMockOpenCodeServer(t);
  const profiles = [
    {
      profileId: 'antigravity',
      kind: 'antigravity',
      cwd: root,
      command: process.execPath,
      commandArgs: [mockAcp, 'acp'],
    },
    {
      profileId: 'claude-code',
      kind: 'claude-code',
      cwd: root,
      command: process.execPath,
      commandArgs: [mockClaude],
    },
    {
      profileId: 'opencode',
      kind: 'opencode',
      scope: { tenantId: 'test', accountId: 'owner', agentId: 'default' },
      baseUrl: openCode.baseUrl,
      directory: root,
    },
  ];
  const env = await startService(t, root, profiles);
  const connPath = await env.service.localRuntimes.connection({
    tenantId: 'test',
    accountId: 'owner',
    agentId: 'default',
  });
  const conn = JSON.parse(await readFile(connPath, 'utf8'));
  const baseTools = (conn.registeredTools ?? conn.definition.tools).map((item) => item.name);
  openCode.setToolIds([...baseTools, ...eventDispatchTools.map((item) => item.name)]);

  const { client } = env;

  assert.ok((await client.referenceSources()).some((source) => source.id === 'opencode:opencode'));
  assert.deepEqual(
    (await client.historySources()).map((item) => item.profileId),
    ['antigravity', 'claude-code', 'opencode'],
  );
  assert.deepEqual(
    (await client.sidechats()).sources.map((item) => item.profileId),
    ['antigravity', 'claude-code', 'opencode'],
  );

  for (const profileId of ['antigravity', 'claude-code', 'opencode']) {
    await assert.rejects(client.historySessions(profileId), (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.value?.error, 'invalid_request');
      return true;
    });
    await assert.rejects(
      client.resumeHistorySession(profileId, { nativeSessionId: 'external-1' }),
      (error) => {
        assert.equal(error.status, 400);
        assert.equal(error.value?.error, 'invalid_request');
        return true;
      },
    );
  }

  // Antigravity starts in approval mode and keeps an explicit permission across model changes and restart.
  const agyDraft = await client.createHistoryDraft('antigravity', 'agy-sidechat-1');
  assert.equal(agyDraft.purpose, 'history');
  assert.equal(agyDraft.kind, 'antigravity');
  assert.equal(agyDraft.permission, 'ask');
  const agySelected = await client.selectRuntime(agyDraft.conversationId, {
    profileId: 'antigravity',
  });
  assert.equal(agySelected.model?.id, 'gemini-4-neon-high');

  const edits = await client.selectRuntime(agyDraft.conversationId, {
    profileId: 'antigravity',
    permission: 'auto',
  });
  assert.equal(edits.permission, 'auto');
  const agyPrompt1 = 'Antigravity sidechat first turn for temporary title check';
  await client.send(agyDraft.conversationId, agyPrompt1, 'agy-t1');
  let agyNativeId = '';
  await t.waitFor(
    async () => {
      const snap = await client.get(agyDraft.conversationId);
      assert.equal(snap.status, 'succeeded');
      const reply = snap.messages.find((m) => m.role === 'assistant');
      assert.ok(reply, snap.status);
      assert.match(reply.text, /model=gemini-4-neon-high/);
      assert.match(reply.text, /mode=accept-edits/);
      assert.equal(snap.title, agyPrompt1.slice(0, 40));
      assert.ok(snap.nativeSessionId);
      agyNativeId = snap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  await client.selectRuntime(agyDraft.conversationId, {
    profileId: 'antigravity',
    model: { id: 'claude-opus-5-5-high' },
    permission: 'full',
  });
  await client.send(agyDraft.conversationId, 'Antigravity second turn', 'agy-t2');
  await t.waitFor(
    async () => {
      const snap = await client.get(agyDraft.conversationId);
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      assert.match(replies[1].text, /model=claude-opus-5-5-high/);
      assert.match(replies[1].text, /mode=auto/);
      assert.equal(snap.nativeSessionId, agyNativeId);
      assert.equal(snap.title, agyPrompt1.slice(0, 40));
    },
    { timeout: 12_000, interval: 60 },
  );

  // 2. Claude Code sidechat: default model, native permission then live permission switch to full, multi-turn.
  const ccDraft = await client.createHistoryDraft('claude-code', 'cc-sidechat-1');
  assert.equal(ccDraft.permission, undefined);
  const ccSelected = await client.selectRuntime(ccDraft.conversationId, {
    profileId: 'claude-code',
  });
  assert.equal(ccSelected.model?.id, 'default');

  const ccPrompt1 = 'Claude Code sidechat first turn';
  await client.send(ccDraft.conversationId, ccPrompt1, 'cc-t1');
  let ccNativeId = '';
  await t.waitFor(
    async () => {
      const snap = await client.get(ccDraft.conversationId);
      assert.equal(snap.status, 'succeeded');
      const reply = snap.messages.find((m) => m.role === 'assistant');
      assert.ok(reply);
      assert.match(reply.text, /model=default/);
      assert.match(reply.text, /perm=default/);
      assert.equal(snap.title, ccPrompt1);
      assert.ok(snap.nativeSessionId);
      ccNativeId = snap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  const ccPermUpdated = await client.selectRuntime(ccDraft.conversationId, {
    profileId: 'claude-code',
    permission: 'full',
  });
  assert.equal(ccPermUpdated.permission, 'full');
  await client.send(ccDraft.conversationId, 'Claude Code second turn', 'cc-t2');
  await t.waitFor(
    async () => {
      const snap = await client.get(ccDraft.conversationId);
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      assert.match(replies[1].text, /perm=bypassPermissions/);
      assert.match(replies[1].text, new RegExp(`resumed=${ccNativeId}`));
      assert.equal(snap.nativeSessionId, ccNativeId);
    },
    { timeout: 12_000, interval: 60 },
  );

  // 3. OpenCode 1.x HTTP sidechat: default model, no permission, host tools disabled, multi-turn.
  const ocDraft = await client.createHistoryDraft('opencode', 'oc-sidechat-1');
  assert.equal(ocDraft.permission, undefined);
  const ocSelected = await client.selectRuntime(ocDraft.conversationId, {
    profileId: 'opencode',
  });
  assert.deepEqual(ocSelected.model, { id: 'mock-model', provider: 'mock-provider' });

  const ocPrompt1 = 'OpenCode sidechat first turn';
  await client.send(ocDraft.conversationId, ocPrompt1, 'oc-t1');
  let ocNativeId = '';
  await t.waitFor(
    async () => {
      const snap = await client.get(ocDraft.conversationId);
      assert.equal(snap.status, 'succeeded');
      const reply = snap.messages.find((m) => m.role === 'assistant');
      assert.ok(reply);
      assert.match(reply.text, /turn=1/);
      assert.match(reply.text, /model=mock-provider\/mock-model/);
      assert.match(reply.text, /tools_all_false=true/);
      assert.equal(snap.title, ocPrompt1);
      assert.ok(snap.nativeSessionId);
      ocNativeId = snap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  const nextModel = { provider: 'mock-provider', id: 'mock-alt' };
  const switched = await client.selectRuntime(ocDraft.conversationId, {
    profileId: 'opencode',
    model: nextModel,
  });
  assert.deepEqual(switched.model, nextModel);
  await client.send(ocDraft.conversationId, 'OpenCode second turn', 'oc-t2');
  await t.waitFor(
    async () => {
      const snap = await client.get(ocDraft.conversationId);
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      assert.match(replies[1].text, /turn=2 model=mock-provider\/mock-alt/);
      assert.equal(snap.nativeSessionId, ocNativeId);
    },
    { timeout: 12_000, interval: 60 },
  );

  // Sidechat listing includes all three created sidechats with their fallback titles.
  const listed = await client.sidechats();
  assert.equal(listed.sessions.length, 3);
  assert.deepEqual(listed.sessions.map((s) => s.profileId).sort(), [
    'antigravity',
    'claude-code',
    'opencode',
  ]);

  // 4. Restart Runtime Service and verify all three sidechats resume and continue cleanly.
  await env.restart();

  await client.send(agyDraft.conversationId, 'Antigravity third turn after restart', 'agy-t3');
  await t.waitFor(
    async () => {
      const snap = await client.get(agyDraft.conversationId);
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 3);
      assert.match(replies[2].text, /model=claude-opus-5-5-high/);
      assert.equal(snap.permission, 'full');
      assert.match(replies[2].text, /mode=auto/);
      assert.equal(snap.nativeSessionId, agyNativeId);
    },
    { timeout: 12_000, interval: 60 },
  );

  await client.send(ccDraft.conversationId, 'Claude Code third turn after restart', 'cc-t3');
  await t.waitFor(
    async () => {
      const snap = await client.get(ccDraft.conversationId);
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 3);
      assert.match(replies[2].text, new RegExp(`resumed=${ccNativeId}`));
      assert.equal(snap.nativeSessionId, ccNativeId);
    },
    { timeout: 12_000, interval: 60 },
  );

  await client.send(ocDraft.conversationId, 'OpenCode third turn after restart', 'oc-t3');
  await t.waitFor(
    async () => {
      const snap = await client.get(ocDraft.conversationId);
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 3);
      assert.match(replies[2].text, /turn=3 model=mock-provider\/mock-alt/);
      assert.equal(snap.nativeSessionId, ocNativeId);
    },
    { timeout: 12_000, interval: 60 },
  );
});

// A mock OpenClaw Gateway that runs a full side chat turn. It rejects any RPC the driver was not
// expected to call, so an untested protocol path fails loudly instead of silently succeeding.
async function startMockOpenClawGateway(
  t,
  {
    scopes = ['operator.read', 'operator.write'],
    methods = ['sessions.create', 'sessions.list', 'chat.send', 'chat.abort'],
  } = {},
) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  const sessions = new Map();
  let seq = 0;
  let turns = 0;
  server.on('connection', (socket) => {
    const send = (value) => socket.send(JSON.stringify(value));
    const ok = (id, payload) => send({ type: 'res', id, ok: true, payload });
    const fail = (id, message) =>
      send({ type: 'res', id, ok: false, error: { code: 'INVALID_REQUEST', message } });
    send({
      type: 'event',
      event: 'connect.challenge',
      payload: { nonce: 'mock_nonce', ts: Date.now() },
    });
    socket.on('message', (bytes) => {
      const request = JSON.parse(bytes.toString());
      const { id, method, params } = request;
      if (method === 'connect') {
        ok(id, {
          type: 'hello-ok',
          protocol: 3,
          server: { version: '2026.10.9', connId: 'mock' },
          features: { methods, events: ['chat', 'agent'] },
          auth: { scopes },
          snapshot: {},
          policy: { maxPayload: 524288, maxBufferedBytes: 524288, tickIntervalMs: 30000 },
        });
      } else if (method === 'sessions.create') {
        const sessionId = 'oc-native-' + ++seq;
        sessions.set(sessionId, { key: params.key, label: params.label });
        ok(id, { key: params.key, sessionId });
      } else if (method === 'sessions.resolve') {
        const session = sessions.get(params.sessionId);
        if (!session) return fail(id, 'unknown session ' + params.sessionId);
        ok(id, { key: session.key });
      } else if (method === 'sessions.list') {
        const rows = [...sessions.entries()]
          .filter(([, session]) => session.key === params.search)
          .map(([sessionId, session]) => ({ key: session.key, sessionId, label: session.label }));
        ok(id, { sessions: rows });
      } else if (method === 'sessions.patch') {
        ok(id, {});
      } else if (method === 'chat.send') {
        const runId = params.idempotencyKey;
        ok(id, { runId });
        send({
          type: 'event',
          event: 'chat',
          payload: {
            runId,
            sessionKey: params.sessionKey,
            state: 'final',
            message: { content: `openclaw turn=${++turns} sessionKey=${params.sessionKey}` },
          },
        });
      } else {
        fail(id, 'unexpected method ' + method);
      }
    });
  });
  t.after(() => {
    for (const client of server.clients) client.terminate();
    return new Promise((resolve) => server.close(resolve));
  });
  return { url: 'ws://127.0.0.1:' + server.address().port };
}

async function startOpenClawService(t, gateway) {
  const root = await mkdtemp(join(tmpdir(), 'hh-sidechat-openclaw-e2e-'));
  const tokenFile = join(root, 'openclaw-token');
  await writeFile(tokenFile, 'mock-openclaw-token');
  const profiles = [
    {
      profileId: 'openclaw',
      kind: 'openclaw',
      scope: { tenantId: 'test', accountId: 'owner', agentId: 'default' },
      nativeAgentId: 'main',
      url: gateway.url,
      tokenFile,
    },
  ];
  return startService(t, root, profiles);
}

test('Runtime Service offers OpenClaw side chats and reports the capabilities the picker gates on, keeping native history gated', async (t) => {
  const gateway = await startMockOpenClawGateway(t);
  const env = await startOpenClawService(t, gateway);
  const { client } = env;

  // Issue #312: OpenClaw is now a side chat source, while native history browsing stays gated.
  assert.deepEqual(
    (await client.referenceSources()).map((source) => source.id),
    ['openclaw:openclaw'],
  );
  assert.deepEqual(
    (await client.historySources()).map((item) => item.profileId),
    ['openclaw'],
  );
  assert.deepEqual(
    (await client.sidechats()).sources.map((item) => item.profileId),
    ['openclaw'],
  );
  await assert.rejects(client.historySessions('openclaw'), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.value?.error, 'invalid_request');
    return true;
  });

  // The capability signal the desktop picker gates on: create, continue and turn start available.
  const [profile] = await client.profiles('openclaw');
  assert.equal(profile.availability, 'ready');
  assert.equal(profile.capabilities.actions.createConversation.available, true);
  assert.equal(profile.capabilities.actions.continueConversation.available, true);
  assert.equal(profile.capabilities.supportsTurnStart, true);

  // Draft creation no longer rejects OpenClaw with "Runtime does not support native sidechats".
  const draft = await client.createHistoryDraft('openclaw', 'oc-sidechat-1');
  assert.equal(draft.purpose, 'history');
  assert.equal(draft.kind, 'openclaw');
});

test('a read-only OpenClaw gateway is connected but cannot create or start side chats', async (t) => {
  const gateway = await startMockOpenClawGateway(t, { scopes: ['operator.read'] });
  const env = await startOpenClawService(t, gateway);
  const { client } = env;

  const [profile] = await client.profiles('openclaw');
  assert.equal(profile.availability, 'ready');
  // operator.write is missing, so the desktop picker must not offer this ready runtime.
  assert.equal(profile.capabilities.actions.createConversation.available, false);
  assert.equal(profile.capabilities.supportsTurnStart, false);
});
