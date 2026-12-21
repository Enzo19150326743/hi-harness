import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { Harness } from '@hi-harness/harness-adapter';
import { PiDriver } from '@hi-harness/harness-driver-pi';
import { piCli as cli } from '../../../tests/fixtures/pi-cli.mjs';

async function bashProvider(t) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    requests.push(body);
    const lastUser = body.messages.findLastIndex((message) => message.role === 'user');
    const calls = body.messages.slice(lastUser + 1).filter((message) => message.role === 'tool');
    const next = calls.length < 2;
    const delta = next
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'bash-' + requests.length,
              type: 'function',
              function: {
                name: 'bash',
                arguments: JSON.stringify({
                  command: 'printf "env=%s|session=%s" "$HH_TEST_BASH_VALUE" "$HH_SESSION_ID"',
                }),
              },
            },
          ],
        }
      : { role: 'assistant', content: 'done' };
    const frame = {
      id: 'reply',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'test',
      choices: [{ index: 0, delta, finish_reason: null }],
    };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify(frame) + '\n\n');
    res.write(
      'data: ' +
        JSON.stringify({
          ...frame,
          choices: [{ index: 0, delta: {}, finish_reason: next ? 'tool_calls' : 'stop' }],
        }) +
        '\n\n',
    );
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}

test('Pi prepares Bash environment after approval, for each command, and releases it once', async (t) => {
  const { requests, baseUrl } = await bashProvider(t);
  let prepared = 0,
    disposed = 0;
  const model = { id: 'test', provider: 'hh-fixture' };
  const sdk = new Harness(
    new PiDriver({
      ...cli,
      cwd: tmpdir(),
      customModels: [
        {
          ...model,
          protocol: 'chat-completions',
          baseUrl,
        },
      ],
      shellEnvironment: {
        async prepare(_signal, sessionEnv, cwd) {
          assert.equal(sessionEnv.HH_SESSION_ID, 'allowed');
          assert.equal(cwd, tmpdir());
          return {
            HH_TEST_BASH_VALUE: 'prepared-' + ++prepared,
            HH_SESSION_ID: 'stale-provider-value',
          };
        },
        async dispose() {
          disposed++;
        },
      },
    }),
  );
  t.after(() => sdk.dispose());
  const denied = await sdk.createConversation({ permission: 'ask', model });
  const deniedRun = sdk.startRun(denied.id, 'Run Bash.');
  for await (const event of deniedRun.events()) {
    if (event.type === 'approval.requested')
      sdk.respondApproval(deniedRun.id, event.request.id, 'deny');
  }
  await deniedRun.result;
  assert.equal(prepared, 0);
  const allowed = await sdk.createConversation({
    permission: 'full',
    model,
    env: { HH_SESSION_ID: 'allowed' },
  });
  const run = sdk.startRun(allowed.id, 'Run Bash twice.');
  assert.equal((await run.result).status, 'completed');
  assert.equal(prepared, 2);
  const toolOutputs = requests.at(-1).messages.filter((message) => message.role === 'tool');
  assert.match(JSON.stringify(toolOutputs[0]), /env=prepared-1\|session=allowed/);
  assert.match(JSON.stringify(toolOutputs[1]), /env=prepared-2\|session=allowed/);
  assert.equal(process.env.HH_TEST_BASH_VALUE, undefined);
  await sdk.dispose();
  await sdk.dispose();
  assert.equal(disposed, 1);
});

test('Pi refuses a busy source and keeps session approvals out of a native fork', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'hh-pi-fork-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { baseUrl } = await bashProvider(t);
  const model = { id: 'test', provider: 'hh-fixture' };
  const sdk = new Harness(
    new PiDriver({
      ...cli,
      cwd,
      sessionDir: join(cwd, 'history'),
      customModels: [{ ...model, protocol: 'chat-completions', baseUrl }],
    }),
  );
  t.after(() => sdk.dispose());
  const options = { permission: 'ask', model };
  const source = await sdk.createConversation(options);
  const run = sdk.startRun(source.id, 'Run twice.');
  let approvals = 0;
  for await (const event of run.events()) {
    if (event.type !== 'approval.requested') continue;
    approvals++;
    await assert.rejects(sdk.forkConversation(source.nativeId, options), {
      name: 'ActionUnavailableError',
    });
    sdk.respondApproval(run.id, event.request.id, 'allow-session');
  }
  assert.equal((await run.result).status, 'completed');
  assert.equal(approvals, 1);
  const fork = await sdk.forkConversation(source.nativeId, options);
  const branchRun = sdk.startRun(fork.id, 'Run again.');
  let requested = 0;
  for await (const event of branchRun.events()) {
    if (event.type !== 'approval.requested') continue;
    requested++;
    sdk.respondApproval(branchRun.id, event.request.id, 'deny');
  }
  assert.equal((await branchRun.result).status, 'completed');
  assert.equal(requested, 2);
});
