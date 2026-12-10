import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Harness, CodexDriver } from './driver-fixture.mjs';
import { sendSyntheticResponse } from './responses-fixture.mjs';

test(
  'native Codex model-only switch retains thread and structured tool history',
  {
    skip: process.env.HH_NATIVE_MODELS !== '1',
    timeout: 60000,
  },
  async (t) => {
    const dir = await mkdtemp(tmpdir() + '/hh-model-switch-native-');
    const requests = [];
    const marker = randomUUID();
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      if (requests.length === 1) {
        sendSyntheticResponse(
          res,
          {
            type: 'function_call',
            id: 'fc-marker',
            call_id: 'call-marker',
            name: 'exec_command',
            arguments: JSON.stringify({ cmd: 'printf ' + marker, max_output_tokens: 100 }),
            status: 'completed',
          },
          'response-1',
        );
        return;
      }
      const text = requests.length === 2 ? marker : 'HISTORY_RETAINED';
      sendSyntheticResponse(
        res,
        {
          type: 'message',
          id: 'answer-' + requests.length,
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text, annotations: [] }],
        },
        'response-' + requests.length,
      );
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const provider = 'fixture';
    await writeFile(
      dir + '/config.toml',
      `model="model-a"
model_provider="fixture"
[model_providers.fixture]
name="synthetic"
base_url="http://127.0.0.1:${server.address().port}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
`,
    );
    const h = new Harness(
      new CodexDriver({
        cwd: dir,
        env: { ...process.env, CODEX_HOME: dir },
        model: 'model-a',
        modelProvider: provider,
        sandbox: 'workspace-write',
      }),
    );
    t.after(async () => {
      await resumedHarness?.dispose();
      await h.dispose();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await rm(dir, { recursive: true, force: true });
    });
    let resumedHarness;
    const initial = await h.createConversation({ model: { id: 'model-a', provider } });
    const first = await h.run(initial.id, 'Remember the returned marker.');
    assert.equal(first.status, 'completed', JSON.stringify({ first, requests }));
    assert.equal(first.text, marker);
    const switched = await h.setSessionModel(initial.id, { id: 'model-b', provider });
    assert.equal(switched.nativeId, initial.nativeId);
    assert.equal(switched.id, initial.id);
    const second = await h.run(initial.id, 'Continue from the earlier result.');
    assert.equal(second.status, 'completed');
    assert.equal(requests.at(-1).model, 'model-b');
    assert.equal(requests[0].model, 'model-a');
    await h.closeSession(initial.id);
    await h.dispose();
    resumedHarness = new Harness(
      new CodexDriver({
        model: 'model-a',
        cwd: dir,
        env: { ...process.env, CODEX_HOME: dir },
        modelProvider: provider,
        sandbox: 'workspace-write',
      }),
    );
    const resumed = await resumedHarness.resumeSession(switched, {
      model: { id: 'model-b', provider },
    });
    assert.equal(resumed.nativeId, initial.nativeId);
    assert.equal(
      (await resumedHarness.run(resumed.id, 'Continue after reconnect.')).status,
      'completed',
    );
    assert.equal(requests.at(-1).model, 'model-b');
    const reset = await resumedHarness.setSessionModel(resumed.id);
    assert.equal(reset.nativeId, initial.nativeId);
    assert.equal((await resumedHarness.run(resumed.id, 'Return to default.')).status, 'completed');
    assert.equal(requests.at(-1).model, 'model-a');
    assert.ok(
      requests
        .at(-1)
        .input.some(
          (item) => item.type === 'function_call_output' && JSON.stringify(item).includes(marker),
        ),
    );
    assert.ok(
      requests
        .at(-1)
        .input.some((item) => item.role === 'assistant' && JSON.stringify(item).includes(marker)),
    );
    assert.ok(
      requests
        .at(-1)
        .input.some(
          (item) =>
            item.role === 'user' && JSON.stringify(item).includes('Remember the returned marker.'),
        ),
    );
  },
);
