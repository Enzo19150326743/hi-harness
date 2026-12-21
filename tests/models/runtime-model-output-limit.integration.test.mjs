import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createFileSecretStore } from '../../packages/credentials/dist/index.js';
import { createRuntimeModelSettings } from '../../packages/runtime/dist/index.js';

const context = {
  scope: { tenantId: 'test', accountId: 'synthetic', agentId: 'pa' },
  principalId: 'synthetic',
  requestId: 'request',
  traceId: 'trace',
};
const responsesTarget = { kind: 'codex', protocols: ['responses'] };

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hh-model-output-limit-'));
  const storage = await openSqliteStorage({ dataRoot: root });
  const requests = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      url: req.url,
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const settings = createRuntimeModelSettings({
    storage,
    secrets: createFileSecretStore(join(root, 'auth', 'models.json')),
    assertUnused: async () => {},
    providers: [],
    ...options,
  });
  t.after(async () => {
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    await settings.close();
    await storage.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    settings,
    requests,
    baseUrl: 'http://127.0.0.1:' + upstream.address().port + '/v1',
  };
}

const draft = (baseUrl, overrides = {}) => ({
  id: randomUUID(),
  expectedRevision: null,
  name: 'Team assistant',
  model: 'my-model',
  protocol: 'responses',
  baseUrl,
  apiKey: 'synthetic-model-credential',
  ...overrides,
});

test('a saved output token limit reaches the Responses API request as max_output_tokens', async (t) => {
  const f = await fixture(t);
  const saved = await f.settings.api.save(context, draft(f.baseUrl, { maxOutputTokens: 2048 }));
  assert.equal(saved.maxOutputTokens, 2048);
  assert.deepEqual(
    (await f.settings.api.list(context)).map((item) => item.maxOutputTokens),
    [2048],
  );
  const [selection] = await f.settings.registry.list(context, responsesTarget);
  const binding = await f.settings.registry.resolve(
    context,
    responsesTarget,
    selection,
    'conversation-1',
  );
  binding.beginRun('run-1');
  assert.notEqual(binding.model.baseUrl, f.baseUrl);
  assert.equal(binding.model.maxOutputTokens, 2048);

  const response = await fetch(binding.model.baseUrl + '/responses', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + binding.model.apiKey,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: 'my-model', input: 'hello', stream: true }),
  });
  assert.equal(response.status, 200);
  await response.json();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, '/v1/responses');
  assert.equal(f.requests[0].headers.authorization, 'Bearer synthetic-model-credential');
  assert.deepEqual(f.requests[0].body, {
    model: 'my-model',
    input: 'hello',
    stream: true,
    max_output_tokens: 2048,
  });

  await f.settings.api.remove(context, saved.id, saved.revision);
  const removed = await fetch(binding.model.baseUrl + '/responses', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + binding.model.apiKey,
      'content-type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(removed.status, 401);
  assert.equal(f.requests.length, 1);
});

test('a saved model without an output token limit keeps its direct endpoint and credential', async (t) => {
  const f = await fixture(t);
  const saved = await f.settings.api.save(context, draft(f.baseUrl));
  assert.equal(saved.maxOutputTokens, undefined);
  assert.equal('maxOutputTokens' in saved, false);
  const [selection] = await f.settings.registry.list(context, responsesTarget);
  const binding = await f.settings.registry.resolve(
    context,
    responsesTarget,
    selection,
    'conversation-2',
  );
  assert.equal(binding.model.baseUrl, f.baseUrl);
  assert.equal(binding.model.apiKey, 'synthetic-model-credential');
  assert.equal(binding.model.maxOutputTokens, undefined);
});

test('the output token limit is validated and can be preserved, updated, or cleared', async (t) => {
  const f = await fixture(t);
  const first = await f.settings.api.save(context, draft(f.baseUrl, { maxOutputTokens: 1024 }));
  const base = {
    id: first.id,
    name: first.name,
    model: first.model,
    protocol: first.protocol,
    baseUrl: first.baseUrl,
  };
  const preserved = await f.settings.api.save(context, {
    ...base,
    expectedRevision: first.revision,
  });
  assert.equal(preserved.maxOutputTokens, 1024);
  const updated = await f.settings.api.save(context, {
    ...base,
    expectedRevision: preserved.revision,
    maxOutputTokens: 4096,
  });
  assert.equal(updated.maxOutputTokens, 4096);
  const cleared = await f.settings.api.save(context, {
    ...base,
    expectedRevision: updated.revision,
    maxOutputTokens: null,
  });
  assert.equal(cleared.maxOutputTokens, undefined);
  assert.equal('maxOutputTokens' in cleared, false);
  for (const maxOutputTokens of [0, -5, 1.5, '2048', 2 ** 53, Number.NaN]) {
    await assert.rejects(
      f.settings.api.save(context, draft(f.baseUrl, { maxOutputTokens })),
      { code: 'invalid_request' },
      'rejects maxOutputTokens ' + String(maxOutputTokens),
    );
  }
});

test('a Chat Completions configuration rejects an output token limit and keeps its direct endpoint', async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.settings.api.save(
      context,
      draft(f.baseUrl, { protocol: 'chat-completions', maxOutputTokens: 2048 }),
    ),
    { code: 'invalid_request' },
  );
  assert.deepEqual(await f.settings.api.list(context), []);
  const saved = await f.settings.api.save(
    context,
    draft(f.baseUrl, { protocol: 'chat-completions', maxOutputTokens: null }),
  );
  assert.equal(saved.maxOutputTokens, undefined);
  const target = { kind: 'pi', protocols: ['responses', 'chat-completions'] };
  const [selection] = await f.settings.registry.list(context, target);
  const binding = await f.settings.registry.resolve(context, target, selection, 'conversation-3');
  assert.equal(binding.model.baseUrl, f.baseUrl);
  assert.equal(binding.model.apiKey, 'synthetic-model-credential');
  assert.equal(binding.model.maxOutputTokens, undefined);
});

test('switching a capped Responses configuration to Chat Completions clears the limit', async (t) => {
  const f = await fixture(t);
  const first = await f.settings.api.save(context, draft(f.baseUrl, { maxOutputTokens: 2048 }));
  const switched = await f.settings.api.save(context, {
    id: first.id,
    expectedRevision: first.revision,
    name: first.name,
    model: first.model,
    protocol: 'chat-completions',
    baseUrl: first.baseUrl,
  });
  assert.equal(switched.protocol, 'chat-completions');
  assert.equal(switched.maxOutputTokens, undefined);
  assert.equal('maxOutputTokens' in switched, false);
  const [listed] = await f.settings.api.list(context);
  assert.equal(listed.protocol, 'chat-completions');
  assert.equal(listed.maxOutputTokens, undefined);
  const target = { kind: 'pi', protocols: ['responses', 'chat-completions'] };
  const [selection] = await f.settings.registry.list(context, target);
  const binding = await f.settings.registry.resolve(context, target, selection, 'conversation-4');
  assert.equal(binding.model.baseUrl, f.baseUrl);
  assert.equal(binding.model.maxOutputTokens, undefined);
});

test('the proxied custom model request keeps model usage observation', async (t) => {
  const prompts = [];
  const calls = [];
  const f = await fixture(t, {
    modelUsage: {
      isPromptRetentionEnabled: async () => true,
      capturePrompt: async (_context, observationId, source, content) => {
        prompts.push({ observationId, source, content: content() });
      },
      recordCall: async (_context, observationId, call) => {
        calls.push({ observationId, call });
      },
    },
  });
  await f.settings.api.save(context, draft(f.baseUrl, { maxOutputTokens: 2048 }));
  const [selection] = await f.settings.registry.list(context, responsesTarget);
  const binding = await f.settings.registry.resolve(
    context,
    responsesTarget,
    selection,
    'conversation-4',
  );
  binding.beginRun('run-4');
  const response = await fetch(binding.model.baseUrl + '/responses', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + binding.model.apiKey,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: 'my-model', input: 'observed prompt' }),
  });
  assert.equal(response.status, 200);
  await response.text();
  const request = prompts.find((item) => item.source === 'provider_request');
  assert.ok(request, JSON.stringify(prompts));
  assert.equal(request.observationId, 'run:run-4');
  assert.match(JSON.stringify(request.content), /observed prompt/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].observationId, 'run:run-4');
});
