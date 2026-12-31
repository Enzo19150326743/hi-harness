import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AcpClient, AcpTransportError } from '../dist/driver-acp.js';

const lost = (error) =>
  error instanceof AcpTransportError && error.reason === 'runtime_connection_lost';

const peer = `
  const { closeSync, createReadStream, writeSync } = require('node:fs');
  const { createInterface } = require('node:readline');
  // Read fd 0 directly. On Windows, process.stdin can duplicate the pipe handle.
  const input = createReadStream(null, { fd: 0, autoClose: false });
  let listed = false;
  createInterface({ input }).on('line', (line) => {
    const { id, method } = JSON.parse(line);
    const reply = (result) => writeSync(1, JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
    if (method === 'initialize') reply({ protocolVersion: 1 });
    // Leave session/new pending. Acknowledge session/list only after closing the input pipe.
    if (method === 'session/list') {
      // Reply to any unexpected repeat so the parent fails its rejection assertion.
      if (listed) return reply({ sessions: [] });
      listed = true;
      input.push(null);
      closeSync(0);
      reply({ sessions: [] });
      setTimeout(() => process.exit(), 15000);
    }
  });
`;

test(
  'ACP rejects pending requests and retires a peer that closed stdin',
  { timeout: 10_000 },
  async (t) => {
    const { client } = await AcpClient.start({
      command: process.execPath,
      args: ['-e', peer],
      cwd: process.cwd(),
    });
    t.after(() => client.stop());
    const closed = Promise.withResolvers();
    client.disposeOnClose(async () => closed.resolve());

    const pending = assert.rejects(
      client.request('session/new', { cwd: process.cwd(), mcpServers: [] }),
      lost,
    );
    await client.request('session/list');

    await Promise.all([pending, assert.rejects(client.request('session/list'), lost)]);
    assert.equal(client.alive, false);
    await assert.rejects(client.request('session/list'), lost);
    await closed.promise;
  },
);

const endingPeer = String.raw`
  const { writeFileSync } = require('node:fs');
  const { createInterface } = require('node:readline');
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    const reply = (result) => JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n';
    if (method === 'initialize') process.stdout.write(reply({ protocolVersion: 1 }));
    if (method === 'session/list') {
      // Leave the next write in flight across EOF, then drain or close the pipe.
      process.stdin.pause();
      process.stdout.end(reply({ sessions: [] }));
      setTimeout(() => process.argv[1] === 'drain' ? process.stdin.resume() : process.exit(), 100);
    }
    if (method === 'session/prompt') writeFileSync('received', String(params.prompt[0].text.length));
  });
`;

for (const mode of ['drain', 'exit']) {
  test(
    `ACP preserves the final reply when stdout ends during a write (${mode})`,
    { timeout: 10_000 },
    async (t) => {
      const cwd = await mkdtemp(join(tmpdir(), 'hh-acp-eof-'));
      t.after(() => rm(cwd, { recursive: true, force: true }));
      const { client } = await AcpClient.start({
        command: process.execPath,
        args: ['-e', endingPeer, mode],
        cwd,
      });
      t.after(() => client.stop());

      const list = client.request('session/list');
      const text = 'x'.repeat(1024 * 1024);
      const prompt = client.request(
        'session/prompt',
        { sessionId: 's', prompt: [{ type: 'text', text }] },
        5000,
      );
      const [reply] = await Promise.all([list, assert.rejects(prompt, lost)]);
      assert.deepEqual(reply, { sessions: [] });
      assert.equal(client.alive, false);
      await assert.rejects(client.request('session/list'), lost);
      await client.stop();
      if (mode === 'drain')
        assert.equal(await readFile(join(cwd, 'received'), 'utf8'), String(text.length));
    },
  );
}
