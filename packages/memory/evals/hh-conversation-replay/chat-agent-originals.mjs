import { originalDocument, generatedDocument } from './chat-documents.mjs';
import { qs, save, read, pool } from './common.mjs';
import { chunks } from './chunks.mjs';
import fs from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { gzipSync, gunzipSync } from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
const root = resolve('../../../..'),
  imp = (p) => import(join(root, p));
const { readConfig, startRuntimeService } = await imp('apps/runtime-service/dist/index.js');
const { createChatClient, createGatewayClient, createMemoryClient } = await imp(
  'packages/client-sdk/dist/index.js',
);
const { compileConversationContext } = await imp('packages/context/dist/index.js');
const { localAgentDefinePlugin } = await imp('plugins/agent-definitions/local/dist/index.js');
const { piInstallations } = await imp('tests/fixtures/pi-cli.mjs');
const { createOpenAiChoiceProvider } = await imp('packages/openai-decisions-client/dist/index.js');
const { assessRecallWithDecision } = await imp(
  'apps/runtime-service/dist/bootstrap/memory/memory-recall-decision.js',
);
const model = 'gpt-4.1-2025-04-14',
  dir = resolve('local/agent-originals');
if (process.argv.includes('--check')) {
  const { sourceSchema } = await imp('packages/memory/dist/validation.js');
  for (const chunk of chunks) {
    const doc = originalDocument(chunk);
    sourceSchema.parse(doc.source);
    assert.equal(doc.source.kind, 'original');
  }
  let records = 0;
  for (const q of qs)
    for (const version of ['v118', 'v119']) {
      const snap = read('local/' + version + '-' + q.id + '.json');
      assert.equal(snap.before, q.before);
      for (const m of snap.records) {
        const doc = generatedDocument(m);
        sourceSchema.parse(doc.source);
        assert.equal(doc.source.kind, 'document');
        assert.deepEqual(
          doc,
          generatedDocument({
            ...m,
            evidence: m.evidence.map((e) => ({ ...e, quote: 'changed' })),
          }),
        );
        records++;
      }
    }
  console.log({ questions: qs.length, chunks: chunks.length, records });
  process.exit(0);
}
const key = fs.readFileSync(0, 'utf8').trim();
assert(key.startsWith('sk-'));
fs.mkdirSync(dir, { recursive: true });
const catalog = join(root, 'distributions/public/dist/plugin-catalog.json');
const storage = read(catalog).plugins.find((e) => e.manifest.id === 'storage-sqlite');
const pluginCatalog = join(dir, 'plugins.json');
if (!process.env.CHILD_TAG)
  save(pluginCatalog, {
    version: 1,
    plugins: [{ ...storage, module: resolve(dirname(catalog), storage.module) }],
  });
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const run = async (dataRoot, tag, fn) => {
  fs.mkdirSync(dataRoot, { recursive: true });
  const runtimeConfigPath = join(dataRoot, 'runtime.json'),
    token = randomUUID() + randomUUID(),
    auth = randomUUID();
  save(runtimeConfigPath, { profiles: [{ kind: 'pi', profileId: 'pi', cwd: dataRoot }] });
  const trace = process.env.RECOVER_TAG
    ? JSON.parse(gunzipSync(fs.readFileSync(join(dir, tag + '.gz'))))
    : { tag, requests: [], assess: [], compiled: [], http: [] };
  const flush = () =>
    fs.writeFileSync(join(dir, tag + '.gz'), gzipSync(JSON.stringify(trace), { level: 1 }));
  const provider = createServer(async (req, res) => {
    try {
      if (req.url != '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + auth)
        return res.writeHead(403).end();
      const bytes = [];
      for await (const b of req) bytes.push(b);
      const body = Buffer.concat(bytes),
        request = JSON.parse(body);
      assert.equal(request.model, model);
      const record = { request, time: Date.now() };
      trace.requests.push(record);
      flush();
      console.log(tag, 'model', trace.requests.length, request.messages.at(-1)?.role);
      const out = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(120000),
      });
      record.status = out.status;
      record.id = out.headers.get('x-request-id');
      res.writeHead(out.status, { 'content-type': out.headers.get('content-type') });
      const responseParts = [];
      for await (const data of out.body) {
        responseParts.push(data);
        res.write(data);
      }
      record.result = Buffer.concat(responseParts).toString();
      record.end = Date.now();
      flush();
      res.end();
      if (out.status === 429)
        fs.writeFileSync(join(dir, 'pause'), 'Upstream rate or credit limit reached.');
      if (!out.ok) console.log(tag, 'upstream', out.status, JSON.parse(record.result).error?.code);
    } catch (e) {
      console.log(tag, 'proxy', e.message.slice(0, 100));
      res.end();
    }
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  let service;
  try {
    service = await startRuntimeService(
      readConfig(
        { HH_API_TOKEN: token },
        {
          version: 1,
          logLevel: 'silent',
          pluginCatalog,
          runtimeConfigPath,
          gateway: { host: '127.0.0.1', port: 0 },
          storage: { dataRoot },
          agent: { config: { workspaceRoot: join(dataRoot, 'agents') } },
          memory: { enabled: true, graph: { enabled: false } },
          models: {
            providers: {
              local: {
                protocol: 'chat-completions',
                model,
                baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1',
                apiKey: auth,
              },
            },
          },
        },
      ),
      {
        agentDefineProviders: [localAgentDefinePlugin],
        harnessInstallations: piInstallations,
        context: {
          supportsIncrementalHistory: true,
          compile(ctx, input) {
            trace.compiled.push({ trigger: input.trigger, recall: input.memoryRecall });
            return compileConversationContext(ctx, input);
          },
        },
        memoryReranker: {
          profile: 'openai-decisions',
          async close() {},
          async assess(ctx, input) {
            const a = { input, start: Date.now() };
            trace.assess.push(a);
            try {
              a.output = await assessRecallWithDecision(
                createOpenAiChoiceProvider('gpt-6-luna', async (body) => {
                  const res = await fetch('https://api.openai.com/v1/decisions', {
                    method: 'POST',
                    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(15000),
                  });
                  a.status = res.status;
                  return res.json();
                }),
                ctx,
                input,
              );
              return a.output;
            } finally {
              a.end = Date.now();
            }
          },
        },
      },
    );
    const gateway = createGatewayClient({ baseUrl: service.url, token });
    const transport = {
      request: (path, method = 'GET', body) => {
        if (method === 'POST' && path.endsWith('/messages')) {
          trace.http.push({ path, method, body });
          flush();
        }
        if (method !== 'GET') return gateway.request(method, path, body);
        return (async () => {
          for (let i = 0; ; i++) {
            try {
              return await gateway.request(method, path, body);
            } catch (e) {
              if (i >= 4 || e.message !== 'fetch failed') throw e;
              await sleep(600);
            }
          }
        })();
      },
    };
    const chat = createChatClient(transport),
      memory = createMemoryClient(transport);
    await fn({ chat, gateway, trace, flush, memory });
  } finally {
    if (tag !== 'seed') flush();
    try {
      await service?.stop();
    } catch (e) {
      console.log('stop', tag, e.message);
    } finally {
      provider.closeAllConnections();
      provider.close();
    }
  }
};
const seed = join(dir, 'seed'),
  empty = join(dir, 'empty');
if (!fs.existsSync(join(empty, 'db/db.json'))) await run(empty, 'seed', async () => {});

async function grow(q) {
  const left = fs.existsSync(join(dir, 'n.json')) ? read(join(dir, 'n.json')) : 0,
    next = chunks.filter((x) => x.time < q.before).length;
  assert(next >= left);
  if (left === next) return;
  await run(seed, 'seed', async ({ memory }) => {
    let done = left;
    await pool(chunks.slice(left, next), 6, async (x) => {
      assert(x.time < q.before);
      await memory.upsert(originalDocument(x));
      if (++done % 500 === 0) console.log('indexed', done, Date.now());
    });
  });
  save(join(dir, 'n.json'), next);
  console.log('ready', q.id, next);
}
async function ask(q, arm) {
  assert(/^(none|profile|raw|both|resident|old|new)-[123]$/.test(arm));
  const tag = q.id + '-' + arm,
    out = join(dir, tag + '.json'),
    dataRoot = join(dir, tag);
  if (fs.existsSync(out)) return;
  if (!process.env.RECOVER_TAG)
    assert(!fs.existsSync(join(dir, tag + '.gz')), 'already attempted ' + tag);
  const [group, repeat] = arm.split('-'),
    withRaw = !['none', 'profile'].includes(group),
    version = group === 'old' ? 'v118' : 'v119';
  const snap = read('local/' + version + '-' + q.id + '.json');
  assert.equal(q.before, snap.before);
  const full = ['old', 'new'].includes(group);
  if (!full && group !== 'resident') snap.resident = '';
  if (!full)
    snap.records = snap.records.filter((m) => ['user', 'reflection'].includes(m.memory_type));
  if (group === 'none' || group === 'raw') snap.records = [];
  const seedPath = withRaw ? seed : empty;
  const raw = withRaw ? read(join(dir, 'n.json')) : 0;
  assert(!withRaw || raw === chunks.filter((x) => x.time < q.before).length);

  if (!process.env.RECOVER_TAG) {
    fs.mkdirSync(dataRoot, { recursive: true });
    execFileSync('/bin/cp', ['-cR', join(seedPath, 'db'), join(dataRoot, 'db')]);
  }
  const config = join(dataRoot, 'db/db.json');
  const dbConfig = JSON.parse(fs.readFileSync(config, 'utf8').replaceAll(seedPath, dataRoot));
  const instance = dbConfig.instances[0];
  assert(instance.config.rootDir.startsWith(dataRoot + '/'));
  const stat = fs.statSync(instance.config.rootDir);
  instance.cleanupProof.fileKey = stat.dev + ':' + stat.ino;
  save(config, dbConfig);
  const dbpath = () =>
    join(
      instance.config.rootDir,
      'agents',
      fs.readdirSync(join(instance.config.rootDir, 'agents'))[0],
      'pa-memory.sqlite',
    );
  const count = () => {
    if (!fs.existsSync(dbpath())) return 0;
    const db = new DatabaseSync(dbpath(), { readOnly: true });
    try {
      return db.prepare('select count(*) as n from memory_documents').get().n;
    } finally {
      db.close();
    }
  };
  if (!process.env.RECOVER_TAG && withRaw) assert.equal(count(), raw);
  await run(dataRoot, tag, async ({ chat, memory, gateway, trace, flush }) => {
    const { conversationId } = await chat.main('pi');
    if (!process.env.RECOVER_TAG) {
      await chat.selectRuntime(conversationId, {
        profileId: 'pi',
        model: { provider: 'hh-local', id: model },
        permission: 'ask',
      });
      const dual = snap.records.length > 0;
      if (dual) await pool(snap.records, 4, (m) => memory.upsert(generatedDocument(m)));
      await chat.memory('user');
      fs.writeFileSync(
        join(dataRoot, 'agents', fs.readdirSync(join(dataRoot, 'agents'))[0], 'USER.md'),
        snap.resident,
      );
      const saved = await chat.memory('user');
      assert.equal(saved.text.trim(), snap.resident.trim());
      trace.seed = {
        rawPolicy: 'agent-only',
        raw,
        generated: snap.records.length,
        resident: snap.resident,
        version,
        group,
        repeat,
        records: snap.records.map((m) => [m.memory_path, m.memory_type]),
      };
      assert.equal(count(), trace.seed.raw + trace.seed.generated);
      assert.equal((await chat.get(conversationId)).messages.length, 0);
      const text = '[回放时间 ' + q.before + ']\n' + q.text;
      await chat.send(conversationId, text, randomUUID());
      console.log(tag, 'sent', Date.now());
    } else {
      assert.equal(trace.http[0].path.split('/')[4], conversationId);
      console.log('recover', tag);
    }
    for (let i = 0; i < 540; i++) {
      await sleep(500);
      const current = await chat.get(conversationId);
      if (current.status === 'awaiting_approval') {
        const pending = new Map();
        for (const { runId, event: e } of current.events)
          if (runId === current.runId) {
            if (e.type === 'approval_required') pending.set(e.approvalRef, e.request);
            if (e.type === 'approval_resolved') pending.delete(e.approvalRef);
          }
        for (const r of pending.values()) {
          await chat.respondApproval(conversationId, r.id, 'deny');
          console.log(tag, 'deny approval');
        }
      }
      const { turns } = await gateway.snapshot().catch(async (e) => {
        if (e.message !== 'fetch failed') throw e;
        await sleep(500);
        return gateway.snapshot();
      });
      const turn = turns.find((t) => t.conversationId === conversationId);

      if (i % 60 === 0) console.log(tag, 'state', current.status, current.messages.length);
      if (
        turn &&
        ['succeeded', 'failed', 'cancelled', 'canceled', 'interrupted'].includes(current.status) &&
        ['succeeded', 'failed', 'cancelled', 'canceled', 'interrupted'].includes(turn.state)
      ) {
        if (current.messages.length < 2 && i < (process.env.RECOVER_TAG ? 8 : 80)) continue;
        await sleep(800);
        trace.turn = turn;
        trace.final = await chat.get(conversationId);
        flush();
        if (['running', 'queued'].includes(trace.final.status)) continue;
        console.log(
          tag,
          turn.state,
          'models',
          trace.requests.length,
          'assess',
          trace.assess.length,
        );
        assert.equal(turn.state, 'succeeded');
        assert(!trace.assess.some((a) => JSON.stringify(a.input).includes('local/raw-')));
        assert(!JSON.stringify(trace.requests[0].request.messages).includes('local/raw-'));
        assert(trace.requests.length > 0);
        assert.equal(trace.http.length, 1);
        save(out, { tag, arm, conversationId, turn, final: trace.final });
        return;
      }
    }
    throw Error('timeout ' + tag);
  });
  fs.rmSync(dataRoot, { recursive: true, force: true });
}

if (process.env.CHILD_TAG) {
  const [id, ...rest] = process.env.CHILD_TAG.split('-');
  await ask(
    qs.find((q) => q.id === id),
    rest.join('-'),
  );
  process.exit(0);
}
function child(tag) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [process.argv[1]], {
      stdio: ['pipe', 'inherit', 'inherit'],
      env: { ...process.env, CHILD_TAG: tag },
    });
    c.stdin.end(key);
    c.on('exit', (code) => (code === 0 ? resolve() : reject(Error('worker exited ' + code))));
  });
}
for (const [index, q] of qs.entries()) {
  const groups = ['none', 'profile', 'raw', 'both', 'resident', 'old', 'new'];
  const list = [1, 2, 3].flatMap((r) =>
    Array.from({ length: 7 }, (_, j) => groups[(index + r * 2 + j * 3) % 7]).map(
      (g) => g + '-' + r,
    ),
  );
  const todo = list.filter((a) => !fs.existsSync(join(dir, q.id + '-' + a + '.json')));
  if (!todo.length) continue;
  await grow(q);
  const jobs = Number(process.env.REPEAT_WORKERS || 2);
  await pool(todo, jobs, async (arm) => {
    if (fs.existsSync(join(dir, 'pause'))) return;
    try {
      await child(q.id + '-' + arm);
    } catch (e) {
      console.log('ERROR', q.id, arm, e.message?.slice(0, 180), e.stack?.split('\n').slice(1, 4));
      process.exitCode = 1;
    }
  });
  if (process.exitCode || fs.existsSync(join(dir, 'pause'))) break;
  console.log('FINISH', q.id, Date.now());
}
process.exit(process.exitCode || 0);
