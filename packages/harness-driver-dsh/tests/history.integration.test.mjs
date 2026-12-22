import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { createHarness } from '@hi-harness/harness-adapter';
import { createDriver } from '@hi-harness/harness-driver-dsh/build';
import { closeAfterPartialReply } from '../../../tests/support/acp-prompt-recovery.mjs';

function fixtureOptions(home) {
  return {
    cwd: home,
    command: process.execPath,
    commandArgs: [
      fileURLToPath(new URL('../../harness-adapter/tests/fixtures/acp-agent.mjs', import.meta.url)),
      'deepseek-harness-acp',
      join(home, 'prompts.jsonl'),
    ],
    env: { ...process.env, DSH_HOME: home, ACP_FIXTURE_UNTITLED: '1' },
  };
}

async function openDsh(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-history-'));
  const sdk = createHarness('dsh', fixtureOptions(home));
  t.after(async () => {
    await sdk.dispose();
    await rm(home, { recursive: true, force: true });
  });
  return { sdk, home };
}

test('DSH fills missing ACP titles only from matching local session metadata', async (t) => {
  const { sdk, home } = await openDsh(t);
  const id = 'history-page-2-session';
  const cwd = '/projects/archive';
  const cursor = 'page-2';
  const title = async (query = '') =>
    (await sdk.searchHistory({ allProjects: true, cursor, query })).items[0]?.title;
  assert.equal(await title(), id);
  const titleRow = (value) => ({
    title: { ver: 1, val: value },
    privateState: { val: 'unrelated' },
  });
  const legacy = join(home, 'storages', 'session_projcache', 'sessions');
  const current = join(home, 'storages', 'session_projcache_archive_manager_v2', 'sessions');
  await Promise.all([mkdir(legacy, { recursive: true }), mkdir(current, { recursive: true })]);
  const legacyFile = join(legacy, id + '.json');
  const currentFile = join(
    current,
    'session_' + createHash('sha256').update(id).digest('base64url') + '.json',
  );
  const record = { identity: { cwd }, rows: titleRow('Saved project title') };
  await writeFile(legacyFile, JSON.stringify({ version: 7, record }));
  assert.equal(await title('saved project'), 'Saved project title');
  await writeFile(
    currentFile,
    JSON.stringify({
      version: 2,
      record: { ...record, sessionId: id, rows: titleRow('Renamed project') },
    }),
  );
  assert.equal(await title(), 'Renamed project');
  await writeFile(
    currentFile,
    JSON.stringify({
      version: 2,
      record: { ...record, sessionId: 'another', rows: titleRow('Wrong session') },
    }),
  );
  assert.equal(await title(), 'Saved project title');
  await writeFile(
    legacyFile,
    JSON.stringify({ version: 7, record: { ...record, identity: { cwd: '/another/project' } } }),
  );
  assert.equal(await title(), id);
  await writeFile(legacyFile, '{');
  assert.equal(await title(), id);
  if (process.platform !== 'win32') {
    await rm(legacyFile);
    const elsewhere = join(home, 'outside.json');
    await writeFile(elsewhere, JSON.stringify({ version: 7, record }));
    await symlink(elsewhere, legacyFile);
    assert.equal(await title(), id);
  }
});

const archivedId = 'history-page-2-session';
const header = (version) => ({
  type: 'session',
  version,
  id: archivedId,
  cwd: '/projects/archive',
});
const text = (value) => ({ type: 'text', text: value });
const row = (type, seq, data) => ({ type, seq, surfaceOp: 'append', data });
const jsonl = (...rows) =>
  Buffer.from(rows.map((value) => JSON.stringify(value)).join('\n') + '\n');

async function archiveFixture(t) {
  const { sdk, home } = await openDsh(t);
  const dir = join(home, 'sessions', '--projects-archive--', archivedId);
  await mkdir(dir, { recursive: true });
  return { sdk, dir, home };
}

test('DSH references only human input and committed assistant text across native archive generations', async (t) => {
  const { sdk, dir } = await archiveFixture(t);
  const legacy = join(dir, 'session.jsonl');
  await writeFile(
    legacy,
    jsonl(
      header(0),
      row('user/message', 1, { source: { kind: 'user' }, content: [text('Legacy question')] }),
      row('assistant/message', 2, { provenance: {}, content: [text('Legacy answer')] }),
    ),
  );
  assert.equal(
    (await sdk.readReference(archivedId)).content,
    '用户：\nLegacy question\n\n助手：\nLegacy answer',
  );

  const user = { role: 'user', source: { kind: 'user' }, content: [text('项目问题')] };
  const assistant = {
    role: 'assistant',
    id: 'reply',
    content: [
      { type: 'thinking', thinking: 'internal reasoning' },
      text('First line'),
      { type: 'tool-call', name: 'private_tool' },
      text('Second line'),
    ],
  };
  const bytes = jsonl(
    header(4),
    row('user/message', 1, user),
    row('user/message', 2, { ...user, source: { kind: 'plugin' }, content: [text('Injected')] }),
    row('user/message', 3, { ...user, role: 'system', content: [text('System instructions')] }),
    row('tool/result', 4, { message: { content: [text('tool output')] } }),
    row('assistant/message', 5, { message: assistant }),
    {
      ...row('assistant/message', 6, { message: assistant }),
      surfaceOp: { op: 'replace', start: 0 },
    },
  );
  const boundary = bytes.indexOf('项') + 1;
  const compressed = Buffer.concat([
    zstdCompressSync(bytes.subarray(0, boundary)),
    zstdCompressSync(bytes.subarray(boundary)),
  ]);
  const path = join(dir, 'session.v4.jsonl.zstd');
  await writeFile(path, compressed);
  const result = await sdk.readReference(archivedId);
  assert.equal(result.cwd, '/projects/archive');
  assert.equal(result.content, '用户：\n项目问题\n\n助手：\nFirst line\nSecond line');
  assert.deepEqual(await readFile(path), compressed);
});

test('DSH refuses unavailable, mismatched, unsupported and oversized reference archives', async (t) => {
  const { sdk, dir } = await archiveFixture(t);
  const read = () => sdk.readReference(archivedId);
  await assert.rejects(read, { code: 'unavailable' });
  const path = join(dir, 'session.v4.jsonl');
  for (const change of [{ id: 'another-session' }, { cwd: '/other' }, { version: 3 }]) {
    await writeFile(path, jsonl({ ...header(4), ...change }));
    await assert.rejects(read, { code: 'unavailable' });
  }
  await writeFile(path, jsonl(header(4)));
  assert.equal((await read()).content, '');
  for (const other of ['session.v5.jsonl', 'session.v4.jsonl.zstd']) {
    const file = join(dir, other);
    await writeFile(file, jsonl(header(4)));
    await assert.rejects(read, { code: 'unsupported' });
    await rm(file);
  }
  await writeFile(path, Buffer.concat([jsonl(header(4)), Buffer.from('{"private":"fragment"')]));
  await assert.rejects(read, {
    code: 'unknown',
    message: 'Cannot read the selected DSH session log',
  });
  await writeFile(
    path,
    jsonl(
      header(4),
      row('user/message', 1, {
        role: 'user',
        source: { kind: 'user' },
        content: [text('x'.repeat(16 * 1024 * 1024))],
      }),
    ),
  );
  await assert.rejects(read, { code: 'rejected' });
  if (process.platform !== 'win32') {
    await rm(path);
    const outside = join(dir, '..', 'other-session.jsonl');
    await writeFile(outside, jsonl(header(4)));
    await symlink(outside, path);
    await assert.rejects(read, { code: 'unavailable' });
  }
});

test('DSH gates imageResourceLinks on read_image availability', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-caps-'));
  const fixtureArgs = [
    fileURLToPath(new URL('../../harness-adapter/tests/fixtures/acp-agent.mjs', import.meta.url)),
    'deepseek-harness-acp',
  ];
  const make = (extra = {}) =>
    createHarness('dsh', {
      cwd: home,
      command: process.execPath,
      commandArgs: fixtureArgs,
      env: { ...process.env, DSH_HOME: home },
      ...extra,
    });
  const enabled = make();
  const disabledByFlag = make({ readImage: false });
  const disabledByTools = make({ disabledTools: ['read_image'] });
  const disabledByArgs = make({
    commandArgs: [...fixtureArgs, '--disallowedTools', 'read_image'],
  });
  t.after(async () => {
    await Promise.all([
      enabled.dispose(),
      disabledByFlag.dispose(),
      disabledByTools.dispose(),
      disabledByArgs.dispose(),
    ]);
    await rm(home, { recursive: true, force: true });
  });

  assert.equal((await enabled.describe()).capabilities.imageResourceLinks, true);
  assert.equal((await disabledByFlag.describe()).capabilities.imageResourceLinks, false);
  assert.equal((await disabledByTools.describe()).capabilities.imageResourceLinks, false);
  assert.equal((await disabledByArgs.describe()).capabilities.imageResourceLinks, false);
});

test('DSH caches nativeId -> cwd from listings and skips oversized non-dialogue records', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-cache-'));
  const log = join(home, 'requests.log');
  const sdk = createHarness('dsh', {
    cwd: home,
    command: process.execPath,
    commandArgs: [
      fileURLToPath(new URL('../../harness-adapter/tests/fixtures/acp-agent.mjs', import.meta.url)),
      'deepseek-harness-acp',
      join(home, 'prompts.jsonl'),
    ],
    env: { ...process.env, DSH_HOME: home, ACP_FIXTURE_REQUEST_LOG: log },
  });
  t.after(async () => {
    await sdk.dispose();
    await rm(home, { recursive: true, force: true });
  });

  const dir = join(home, 'sessions', '--projects-archive--', archivedId);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'session.v4.jsonl'),
    jsonl(
      header(4),
      row('user/message', 1, {
        role: 'user',
        source: { kind: 'user' },
        content: [text('Keep this question')],
      }),
      // > 64 KiB tool/result should be skipped early without JSON.parse or rejecting the session.
      row('tool/result', 2, { output: 'z'.repeat(128 * 1024) }),
      row('assistant/message', 3, {
        message: { role: 'assistant', content: [text('Keep this answer')] },
      }),
    ),
  );

  // Listing page-2 populates the bounded nativeId -> cwd cache.
  const page = await sdk.searchHistory({ allProjects: true, cursor: 'page-2' });
  assert.equal(page.items[0]?.nativeSessionId, archivedId);
  const listCallsBefore = (await readFile(log, 'utf8'))
    .split('\n')
    .filter((m) => m === 'session/list').length;

  const ref = await sdk.readReference(archivedId);
  assert.equal(ref.content, '用户：\nKeep this question\n\n助手：\nKeep this answer');
  const listCallsAfter = (await readFile(log, 'utf8'))
    .split('\n')
    .filter((m) => m === 'session/list').length;
  assert.equal(listCallsAfter, listCallsBefore);
});

for (const failure of ['disconnect', 'timeout']) {
  test('DSH checks history after partial output and ' + failure, async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-recovery-'));
    const driver = createDriver({ ...fixtureOptions(home), timeoutMs: 1000 });
    t.after(async () => {
      await driver.dispose();
      await rm(home, { recursive: true, force: true });
    });
    const dir = join(home, 'sessions', '--projects-archive--', archivedId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(jsonl(header(4))));
    const opts = { cwd: header(4).cwd, systemPrompt: 'Original', tools: [] };
    await driver.resume(archivedId, opts);
    await closeAfterPartialReply(driver, archivedId, failure);
    await driver.resume(archivedId, opts);
    for (const expected of [true, false]) {
      assert.equal((await driver.run(archivedId, 'inspect-selection')).status, 'completed');
      const wire = await readFile(join(home, 'prompts.jsonl'), 'utf8');
      const blocks = JSON.parse(wire.trim().split('\n').at(-1));
      assert.equal(
        blocks.some((b) => b.text.includes(opts.systemPrompt)),
        expected,
      );
    }
  });
}

test('DSH rechecks compaction while closed before the first resumed prompt', async (t) => {
  const { sdk, home, dir } = await archiveFixture(t);
  const path = join(dir, 'session.v4.jsonl.zstd');
  const opts = { systemPrompt: 'Alpha', cwd: header(4).cwd };
  const block = 'Runtime instructions:\n[hi-harness instructions chars 5]\nAlpha\n\n';
  const original = block + '[hi-harness input ' + randomUUID() + ']\nFirst';
  await writeFile(
    path,
    zstdCompressSync(
      jsonl(
        header(4),
        row('user/message', 1, {
          role: 'user',
          source: { kind: 'user' },
          content: [text(original)],
        }),
      ),
    ),
  );
  async function send(session) {
    const run = sdk.startRun(session.id, 'inspect-selection');
    const events = await Array.fromAsync(run.events());
    assert.equal((await run.result).status, 'completed');
    assert.ok(!events.some((event) => event.type === 'context.compacted'));
    const wire = await readFile(join(home, 'prompts.jsonl'), 'utf8');
    const blocks = JSON.parse(wire.trim().split('\n').at(-1));
    return blocks.filter((b) => b.text.startsWith('Runtime instructions:'));
  }
  const session = await sdk.continueConversation(archivedId, opts);
  assert.deepEqual(await send(session), []);
  await sdk.closeSession(session.id);
  await appendFile(
    path,
    zstdCompressSync(
      jsonl(row('compaction/end', 2, { compactionId: 'failed', error: 'summary failed' })),
    ),
  );
  const unchanged = await sdk.continueConversation(archivedId, opts);
  assert.deepEqual(await send(unchanged), []);
  await sdk.closeSession(unchanged.id);
  await appendFile(
    path,
    zstdCompressSync(jsonl(row('compaction/end', 3, { compactionId: 'detached' }))),
  );
  const resumed = await sdk.continueConversation(archivedId, opts);
  const restored = await send(resumed);
  assert.equal(restored.length, 1);
  assert.ok(restored[0].text.startsWith(block));
  assert.deepEqual(await send(resumed), []);
});

test('DSH checks the latest instruction block and follows appended compaction records', async (t) => {
  const { sdk, home, dir } = await archiveFixture(t);
  const path = join(dir, 'session.v4.jsonl.zstd');
  const block = 'Runtime instructions:\n[hi-harness instructions chars 5]\nAlpha\n\n';
  const boundary = '[hi-harness input ' + randomUUID() + ']\n';
  const literal = 'Runtime instructions:\n[hi-harness instructions chars 4]\nBeta\n\n';
  const clear = 'Runtime instructions:\nThe previous runtime instructions no longer apply.\n\n';
  const user = (seq, value) =>
    row('user/message', seq, { role: 'user', source: { kind: 'user' }, content: [text(value)] });
  await writeFile(
    path,
    zstdCompressSync(
      jsonl(
        header(4),
        user(1, block + boundary + 'One'),
        user(2, 'Runtime instructions:\nPasted log'),
        user(3, literal),
        user(4, clear),
        user(5, boundary + literal + boundary + 'Pasted turn'),
      ),
    ),
  );
  const reference = await sdk.readReference(archivedId);
  assert.deepEqual(
    reference.messages.map((m) => m.text),
    [
      block + 'One',
      'Runtime instructions:\nPasted log',
      literal,
      clear,
      literal + boundary + 'Pasted turn',
    ],
  );
  // The listing supplied the native cwd, which differs from the driver default.
  const session = await sdk.continueConversation(archivedId, { systemPrompt: 'Alpha' });
  async function send(expectedEvents = 0) {
    const run = sdk.startRun(session.id, 'inspect-selection');
    const events = await Array.fromAsync(run.events());
    assert.equal((await run.result).status, 'completed');
    assert.equal(events.filter((e) => e.type === 'context.compacted').length, expectedEvents);
  }
  await send();
  await appendFile(
    path,
    zstdCompressSync(
      jsonl(row('compaction/end', 6, { compactionId: 'failed', error: 'summary failed' })),
    ),
  );
  await send();
  await appendFile(
    path,
    zstdCompressSync(
      jsonl(
        {
          ...row('compaction/end', 7, { compactionId: 'done', metadata: 'x'.repeat(96 * 1024) }),
          surfaceOp: 'none',
        },
        user(8, clear),
        user(9, literal),
      ),
    ),
  );
  await send(1);
  await send();
  await send();
  const turns = (await readFile(join(home, 'prompts.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.deepEqual(
    turns.map((parts) => parts.length),
    [1, 1, 1, 2, 1],
  );
  assert.ok(turns[3][0].text.startsWith(block));
  assert.match(turns[3][0].text.slice(block.length), /^\[hi-harness input [0-9a-f-]{36}\]\n$/);
});
