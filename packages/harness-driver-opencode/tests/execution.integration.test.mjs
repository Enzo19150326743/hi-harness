import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { Harness } from '@hi-harness/harness-adapter';
import { OpenCodeDriver } from '@hi-harness/harness-driver-opencode';

async function serverFor(fn, action) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    await fn(req, res, body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port;
  try {
    await action(url);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}
const reply = (res, value) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(value));
};

test('OpenCode HTTP references page within the configured directory and reject foreign IDs', async () => {
  const sessions = ['first', 'second', 'foreign'].map((id) => ({
    id,
    title: id,
    directory: id === 'foreign' ? '/elsewhere' : '/workspace',
  }));
  await serverFor(
    (req, res) => {
      const { pathname, searchParams } = new URL(req.url, 'http://local');
      assert.equal(req.method, 'GET');
      assert.equal(searchParams.get('directory'), '/workspace');
      if (pathname === '/global/health') return reply(res, { healthy: true });
      if (pathname === '/session')
        return reply(
          res,
          sessions
            .filter((s) => s.title.includes(searchParams.get('search') ?? ''))
            .slice(0, Number(searchParams.get('limit'))),
        );
      if (pathname === '/session/second/message')
        return reply(res, [
          {
            info: { role: 'user', sessionID: 'second', id: 'a' },
            parts: [{ type: 'text', text: 'Question' }],
          },
          {
            info: { role: 'assistant', sessionID: 'second', id: 'b', time: { completed: 10 } },
            parts: [
              { type: 'reasoning', text: 'hidden' },
              { type: 'text', text: 'Answer' },
            ],
          },
        ]);
      return reply(
        res,
        sessions.find((s) => pathname === '/session/' + s.id),
      );
    },
    async (baseUrl) => {
      const h = new Harness(new OpenCodeDriver({ baseUrl, directory: '/workspace' }));
      try {
        const first = await h.searchReferences({ limit: 1 });
        assert.equal(first.nextCursor, '1');
        const second = await h.searchReferences({ cursor: first.nextCursor });
        assert.deepEqual(second, await h.searchReferences({ query: 'second' }));
        assert.equal(second.items.length, 1);
        assert.equal(
          (await h.readReference(second.items[0].id)).content,
          '用户：\nQuestion\n\n助手：\nAnswer',
        );
        await assert.rejects(h.readReference('foreign'), { code: 'unavailable' });
      } finally {
        await h.dispose();
      }
    },
  );
});

test('OpenCode registers custom models in the managed workspace without changing global config or auth', async () => {
  const requests = [];
  const writes = [];
  await serverFor(
    (req, res) => {
      const url = new URL(req.url, 'http://local');
      requests.push([req.method, url.pathname, url.searchParams.get('directory')]);
      reply(res, url.pathname === '/provider' ? { all: [], connected: [], default: {} } : true);
    },
    async (baseUrl) => {
      const driver = new OpenCodeDriver({
        baseUrl,
        directory: '/workspace',
        customModels: [
          {
            id: 'local',
            provider: 'hh-test',
            protocol: 'chat-completions',
            baseUrl: 'http://127.0.0.1:8000/v1',
            apiKey: 'fixture',
          },
        ],
        writeProviders: async (providers) => {
          writes.push(providers);
        },
      });
      await driver.listModels();
      await driver.listModels();
      assert.equal(writes.length, 1);
      assert.equal(writes[0]['hh-test'].options.apiKey, 'fixture');
      assert.deepEqual(requests, [
        ['POST', '/instance/dispose', '/workspace'],
        ['GET', '/provider', '/workspace'],
        ['GET', '/provider', '/workspace'],
      ]);
    },
  );
});

test('OpenCode recovers a lost HTTP result by exact native parent ID without redispatch', async () => {
  let runId;
  let dispatched = 0;
  let ready = false;
  await serverFor(
    (req, res, body) => {
      if (req.method === 'GET' && new URL(req.url, 'http://local').pathname === '/global/health')
        return reply(res, { healthy: true, version: 'fixture' });
      if (req.url.startsWith('/session?')) return reply(res, { id: 'ses_one' });
      if (req.method === 'POST') {
        dispatched++;
        runId = body.messageID;
        assert.match(runId, /^msg_[a-f0-9]{12}.{14}$/);
        return res.destroy();
      }
      reply(res, [
        {
          info: {
            id: 'other',
            sessionID: 'ses_one',
            parentID: 'other-run',
            role: 'assistant',
            finish: 'stop',
          },
          parts: [{ type: 'text', text: 'wrong' }],
        },
        ...(ready
          ? [
              {
                info: {
                  id: 'answer',
                  sessionID: 'ses_one',
                  parentID: runId,
                  role: 'assistant',
                  finish: 'stop',
                },
                parts: [{ type: 'text', text: 'recovered' }],
              },
            ]
          : []),
      ]);
    },
    async (baseUrl) => {
      const h = new Harness(new OpenCodeDriver({ baseUrl, directory: '/workspace' }));
      const s = await h.createConversation();
      assert.equal((await h.run(s.id, 'once')).status, 'unknown');
      assert.equal((await h.reconcileRun(s.id)).status, 'unknown');
      ready = true;
      assert.equal((await h.reconcileRun(s.id)).text, 'recovered');
      assert.equal(dispatched, 1);
      await h.dispose();
    },
  );
});
