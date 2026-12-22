import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  readConfig,
  startIngestionService,
  startRuntimeService,
} from '../../apps/runtime-service/dist/index.js';
import { createChatClient, createGatewayClient } from '../../packages/client-sdk/dist/index.js';

test('a saved custom model reappears only in its owner’s settings after restarting hi harness', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-account-model-'));
  const accounts = ['alice', 'bob'].map((accountId) => ({
    accountId,
    tenantId: 'default',
    token: randomUUID(),
  }));
  const config = readConfig(
    {},
    { version: 1, storage: { dataRoot: root }, gateway: { port: 0 }, accounts },
  );
  let service;
  t.after(async () => {
    await service?.stop();
    await rm(root, { recursive: true, force: true });
  });
  service = await startRuntimeService(config);
  const client = ({ token }, agentId) =>
    createGatewayClient({ baseUrl: service.url, token, agentId });
  const chat = (account, agentId) =>
    createChatClient({
      request: (path, method, body) => client(account, agentId).request(method, path, body),
    });
  const id = randomUUID();
  const route = '/v1/model-configurations';
  const apiKey = 'synthetic-model-credential';
  await client(accounts[0]).request('POST', route, {
    id,
    expectedRevision: null,
    name: 'Team assistant',
    model: 'my-model',
    protocol: 'responses',
    baseUrl: 'https://model.example.test/v1',
    apiKey,
    maxOutputTokens: 4096,
  });
  const model = { configurationId: id, model: 'my-model' };
  assert.deepEqual(await chat(accounts[0]).sidechatTitleSettings(), { model: null });
  assert.deepEqual(await chat(accounts[0]).saveSidechatTitleSettings({ model }), { model });
  await service.stop();
  service = await startRuntimeService(config);
  const listing = await client(accounts[0]).request('GET', route);
  assert.deepEqual(
    listing.map(({ id, name, hasApiKey, maxOutputTokens }) => ({
      id,
      name,
      hasApiKey,
      maxOutputTokens,
    })),
    [{ id, name: 'Team assistant', hasApiKey: true, maxOutputTokens: 4096 }],
  );
  assert.ok(!JSON.stringify(listing).includes(apiKey));
  assert.deepEqual(await client(accounts[1]).request('GET', route), []);
  assert.deepEqual(await chat(accounts[0]).sidechatTitleSettings(), { model });
  assert.deepEqual(await chat(accounts[1]).sidechatTitleSettings(), { model: null });
  const agent = await chat(accounts[0]).createAgent('Another assistant', 'other');
  assert.deepEqual(await chat(accounts[0], agent.agentId).sidechatTitleSettings(), { model: null });
  await assert.rejects(chat(accounts[1]).saveSidechatTitleSettings({ model }), { status: 400 });
  for (const invalid of [{}, { model: { ...model, model: 'other' } }, { model, accountId: 'bob' }])
    await assert.rejects(chat(accounts[0]).saveSidechatTitleSettings(invalid), { status: 400 });
  const remove = () =>
    client(accounts[0]).request('POST', route + '/' + id + '/delete', {
      expectedRevision: listing[0].revision,
    });
  await assert.rejects(remove(), { status: 409 });
  assert.deepEqual(await chat(accounts[0]).saveSidechatTitleSettings({ model: null }), {
    model: null,
  });
  await remove();
  assert.deepEqual(await chat(accounts[0]).sidechatTitleSettings(), { model: null });
});

test('standalone service offers only available account models and accepts the same title setting via the SDK', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-standalone-title-model-'));
  const token = randomUUID();
  const accountModel = { model: 'light', accountProviderId: 'fixture' };
  const service = await startIngestionService({
    dataDirectory: root,
    token,
    context: {
      scope: { tenantId: 'default', accountId: 'account', agentId: 'assistant' },
      principalId: 'owner',
      requestId: 'fixture',
      traceId: 'fixture',
    },
    gateway: { host: '127.0.0.1', port: 0 },
    channels: [],
    accountModelProviders: [
      {
        id: 'fixture',
        name: 'Shared inference',
        inferenceProtocol: 'responses',
        async models() {
          return [
            { id: 'light', name: 'Light' },
            { id: 'retired', available: false },
          ];
        },
      },
    ],
  });
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  });
  const gateway = createGatewayClient({ baseUrl: service.url, token });
  const chat = createChatClient({
    request: (path, method, body) => gateway.request(method, path, body),
  });
  assert.deepEqual(
    (await chat.outputReviewModels()).options.map((item) => item.selection),
    [accountModel],
  );
  assert.deepEqual(await chat.saveSidechatTitleSettings({ model: accountModel }), {
    model: accountModel,
  });
  assert.deepEqual(await chat.sidechatTitleSettings(), { model: accountModel });
  await assert.rejects(
    chat.saveSidechatTitleSettings({ model: { ...accountModel, model: 'retired' } }),
    { status: 400 },
  );
  const unauthorized = await fetch(service.url + '/v1/sidechat-title/settings');
  assert.equal(unauthorized.status, 401);
});
