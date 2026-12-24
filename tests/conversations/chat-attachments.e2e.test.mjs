import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { desktopAccounts } from '../../apps/desktop/dev/accounts.mjs';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import {
  chatAttachmentContentPath,
  chatAttachmentUploadPath,
  createChatClient,
  pairWithTicket,
  parsePairingUri,
} from '../../packages/client-sdk/dist/index.js';

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function spkiFingerprintFromRawCert(raw) {
  const cert = new X509Certificate(raw);
  const spki = cert.publicKey.export({ format: 'der', type: 'spki' });
  return createHash('sha256').update(spki).digest('base64url');
}

function pinnedHttpsRaw(baseUrl, path, { method = 'GET', headers = {}, body, ca, expectedFp }) {
  return new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const req = https.request(
      target,
      {
        method,
        ca,
        rejectUnauthorized: true,
        checkServerIdentity: (_host, peerCert) => {
          const fp = spkiFingerprintFromRawCert(peerCert.raw);
          if (expectedFp && fp !== expectedFp) {
            return new Error(`SPKI fingerprint mismatch: got ${fp}, expected ${expectedFp}`);
          }
          return undefined;
        },
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          let json = null;
          try {
            json = buffer.length ? JSON.parse(buffer.toString('utf8')) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, buffer, json });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('Generic Runtime chat attachments: upload, magic bytes, 20 MiB cap, isolation, direct-access redaction, and Desktop interop', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-chat-attachments-'));
  const mockClaude = new URL(
    '../../packages/harness-driver-claude-code/tests/fixtures/mock-claude.mjs',
    import.meta.url,
  ).pathname;
  const runtimeConfigPath = join(directory, 'profiles.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({
      profiles: [
        {
          profileId: 'claude-code',
          kind: 'claude-code',
          cwd: directory,
          command: process.execPath,
          commandArgs: [mockClaude],
        },
      ],
    }),
  );

  const hostToken = randomBytes(32).toString('base64url');
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0, syncIntervalMs: 80 },
      runtimeConfigPath,
      storage: { dataRoot: directory },
      accounts: [{ tenantId: 'attach-test', accountId: 'local-user', token: hostToken }],
      agent: { config: { workspaceRoot: join(directory, 'agents') } },
    },
  );

  const service = await startRuntimeService(config);
  t.after(async () => {
    await service.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  async function localApi(path, { method = 'GET', bearer, hostCred, body, headers } = {}) {
    const response = await fetch(service.url + path, {
      method,
      headers: {
        ...(body !== undefined && !(body instanceof Uint8Array)
          ? { 'content-type': 'application/json' }
          : {}),
        ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
        ...(hostCred ? { 'x-hh-host-credential': hostCred } : {}),
        ...headers,
      },
      ...(body !== undefined
        ? { body: body instanceof Uint8Array ? body : JSON.stringify(body) }
        : {}),
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    let json = null;
    try {
      json = buffer.length ? JSON.parse(buffer.toString('utf8')) : null;
    } catch {
      json = null;
    }
    return { status: response.status, headers: response.headers, buffer, json };
  }

  // Enable direct access TLS on ephemeral port
  const enabled = await localApi('/v1/direct-access/settings', {
    method: 'POST',
    bearer: hostToken,
    body: {
      enabled: true,
      host: '127.0.0.1',
      port: 0,
      customEndpoints: [],
    },
  });
  assert.equal(enabled.status, 200);
  const directBaseUrl = enabled.json.endpoints[0];
  const expectedFp = enabled.json.fingerprint;
  const certPem = await readFile(join(directory, 'auth', 'direct-access', 'tls-cert.pem'), 'utf8');

  // Register Account A and Account B
  const regA = await localApi('/v1/auth/register', {
    method: 'POST',
    bearer: hostToken,
    body: {
      username: 'alice@example.com',
      displayName: 'Alice',
      password: 'Password-Alice-2026!',
    },
  });
  assert.equal(regA.status, 200);
  const tokenA = regA.json.token;

  const regB = await localApi('/v1/auth/register', {
    method: 'POST',
    bearer: hostToken,
    body: {
      username: 'bob@example.com',
      displayName: 'Bob',
      password: 'Password-Bob-2026!',
    },
  });
  assert.equal(regB.status, 200);
  const tokenB = regB.json.token;

  // Pair mobile device for Account A
  const ticketRes = await localApi('/v1/devices/pairing', {
    method: 'POST',
    bearer: tokenA,
    hostCred: hostToken,
    body: {},
  });
  assert.equal(ticketRes.status, 200);
  const ticket = parsePairingUri(ticketRes.json.pairingUri);
  const paired = await pairWithTicket(
    ticket,
    ticket.endpoints[0],
    { platform: 'ios', deviceName: 'Test iPhone' },
    {
      pinnedFingerprint: expectedFp,
      fetch: async (url, init) => {
        const res = await pinnedHttpsRaw(directBaseUrl, new URL(String(url)).pathname, {
          method: init?.method ?? 'POST',
          headers: init?.headers ?? {},
          body: init?.body,
          ca: certPem,
          expectedFp,
        });
        return new Response(res.buffer, { status: res.status });
      },
    },
  );
  const deviceTokenA = paired.token;

  // 1. Upload PNG without extension over direct_access -> magic bytes detect image/png and normalize .png
  const imageUpload = await pinnedHttpsRaw(directBaseUrl, chatAttachmentUploadPath('camera_shot'), {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + deviceTokenA,
      'content-type': 'application/octet-stream',
    },
    body: TINY_PNG,
    ca: certPem,
    expectedFp,
  });
  assert.equal(imageUpload.status, 201);
  assert.equal(imageUpload.json.kind, 'image');
  assert.equal(imageUpload.json.mimeType, 'image/png');
  assert.equal(imageUpload.json.name, 'camera_shot.png');
  assert.equal(imageUpload.json.sizeBytes, TINY_PNG.byteLength);
  assert.equal('path' in imageUpload.json, false, 'must never leak host absolute path');

  // 2. Upload plain text file
  const docBytes = Buffer.from('Release notes v2\n- Pinned TLS\n', 'utf8');
  const docUpload = await pinnedHttpsRaw(directBaseUrl, chatAttachmentUploadPath('notes.md'), {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + deviceTokenA,
      'content-type': 'application/octet-stream',
    },
    body: docBytes,
    ca: certPem,
    expectedFp,
  });
  assert.equal(docUpload.status, 201);
  assert.equal(docUpload.json.kind, 'file');
  assert.equal(docUpload.json.mimeType, 'text/markdown; charset=utf-8');

  // 3. Reject >20 MiB upload with 413 (real body exceeding 20 MiB)
  const tooLargeRes = await pinnedHttpsRaw(directBaseUrl, chatAttachmentUploadPath('huge.bin'), {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + deviceTokenA,
      'content-type': 'application/octet-stream',
    },
    body: Buffer.alloc(20 * 1024 * 1024 + 16),
    ca: certPem,
    expectedFp,
  });
  assert.equal(tooLargeRes.status, 413);

  // 4. Reject path traversal / non-UUID attachment IDs
  const traversalDirect = await pinnedHttpsRaw(
    directBaseUrl,
    '/v1/chat/attachments/..%2F..%2Fetc%2Fpasswd/content',
    {
      headers: { authorization: 'Bearer ' + deviceTokenA },
      ca: certPem,
      expectedFp,
    },
  );
  assert.equal(traversalDirect.status, 404);

  const traversalLoopback = await localApi('/v1/chat/attachments/not-a-uuid/content', {
    bearer: tokenA,
  });
  assert.equal(traversalLoopback.status, 400);

  // 5. Cross-account isolation: Account B cannot read Account A's attachment
  const crossAccountRead = await localApi(
    chatAttachmentContentPath(imageUpload.json.attachmentId),
    {
      bearer: tokenB,
    },
  );
  assert.equal(crossAccountRead.status, 404);

  // 5b. Failed send to a stale/non-existent conversation must NOT lock draft attachments (B4)
  const retryableUpload = await pinnedHttpsRaw(
    directBaseUrl,
    chatAttachmentUploadPath('retryable.txt'),
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + deviceTokenA,
        'content-type': 'application/octet-stream',
      },
      body: Buffer.from('Reusable after 404 send failure', 'utf8'),
      ca: certPem,
      expectedFp,
    },
  );
  assert.equal(retryableUpload.status, 201);
  const staleSend = await pinnedHttpsRaw(
    directBaseUrl,
    '/v1/chat/conversations/nonexistent-conv-id/messages',
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + deviceTokenA,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        text: 'send to stale conversation',
        clientMessageId: 'attach-stale-1',
        attachmentIds: [retryableUpload.json.attachmentId],
      }),
      ca: certPem,
      expectedFp,
    },
  );
  assert.equal(staleSend.status, 404);

  // 6. Send message with attachmentIds and empty text over direct_access
  const mainConv = await pinnedHttpsRaw(directBaseUrl, '/v1/chat/conversations/main', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + deviceTokenA,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ profileId: 'claude-code' }),
    ca: certPem,
    expectedFp,
  });
  assert.equal(mainConv.status, 200);
  const conversationId = mainConv.json.conversationId;

  // A receipt-only send must still bind the recovered draft in the message transaction.
  const chat = createChatClient({
    async request(path, method, body) {
      const res = await pinnedHttpsRaw(directBaseUrl, path, {
        method,
        headers: {
          authorization: 'Bearer ' + deviceTokenA,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        ca: certPem,
        expectedFp,
      });
      assert.equal(res.status, 200);
      return res.json;
    },
  });
  const receipt = await chat.send(
    conversationId,
    'reused on valid main',
    'attach-recovered-1',
    { response: 'receipt' },
    undefined,
    undefined,
    undefined,
    [retryableUpload.json.attachmentId],
  );

  const sentDirect = await pinnedHttpsRaw(
    directBaseUrl,
    `/v1/chat/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + deviceTokenA,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        text: '',
        clientMessageId: 'attach-msg-1',
        attachmentIds: [imageUpload.json.attachmentId, docUpload.json.attachmentId],
      }),
      ca: certPem,
      expectedFp,
    },
  );
  assert.equal(sentDirect.status, 200);
  const recoveredMsg = sentDirect.json.messages.find(
    (m) => m.clientMessageId === 'attach-recovered-1',
  );
  assert.equal(recoveredMsg?.attachments?.length, 1);
  assert.equal(recoveredMsg.attachments[0].attachmentId, retryableUpload.json.attachmentId);
  assert.deepEqual(receipt, { messageId: recoveredMsg.id });
  assert.equal(sentDirect.json.fileRoots, undefined, 'direct_access must omit host fileRoots');
  const userDirectMsg = sentDirect.json.messages.find((m) => m.clientMessageId === 'attach-msg-1');
  assert.ok(userDirectMsg);
  assert.equal(userDirectMsg.text, '', 'direct_access must strip host absolute path markdown');
  assert.equal(userDirectMsg.attachments?.length, 2);
  assert.equal(userDirectMsg.attachments[0].attachmentId, imageUpload.json.attachmentId);
  assert.equal(userDirectMsg.attachments[0].kind, 'image');
  assert.equal(userDirectMsg.attachments[1].attachmentId, docUpload.json.attachmentId);
  assert.equal(userDirectMsg.attachments[1].kind, 'file');

  const goal = await localApi('/v1/goals', {
    method: 'POST',
    bearer: tokenA,
    body: { title: 'Attachment isolation', description: 'Check binding', rules: [] },
  });
  assert.equal(goal.status, 200);
  const other = await localApi(`/v1/goals/${goal.json.goalId}/conversation`, {
    method: 'POST',
    bearer: tokenA,
    body: { profileId: 'claude-code' },
  });
  assert.equal(other.status, 200);
  const reuse = await localApi(`/v1/chat/conversations/${other.json.conversationId}/messages`, {
    method: 'POST',
    bearer: tokenA,
    body: {
      clientMessageId: 'cross-conversation',
      attachmentIds: [docUpload.json.attachmentId],
      text: '',
    },
  });
  assert.equal(reuse.status, 403);

  // Loopback Desktop still gets full attachmentMarkdown + structured attachments
  const readDesktop = () =>
    localApi(`/v1/chat/conversations/${encodeURIComponent(conversationId)}`, { bearer: tokenA });
  const desktopSnap = await readDesktop();
  assert.equal(desktopSnap.status, 200);
  const userDesktopMsg = desktopSnap.json.messages.find(
    (m) => m.clientMessageId === 'attach-msg-1',
  );
  assert.ok(userDesktopMsg);
  assert.ok(userDesktopMsg.text.includes('/.hh-attachments/' + imageUpload.json.attachmentId));
  assert.equal(userDesktopMsg.attachments?.length, 2);

  // Follow the desktop transport with the ID from the paired phone's message.
  const accounts = desktopAccounts({ url: service.url, token: tokenA }, directory);
  const proxy = createServer(
    accounts.handler(
      () => origin,
      () => {},
    ),
  );
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => proxy.close());
  const origin = 'http://127.0.0.1:' + proxy.address().port;
  const { revision } = await (await fetch(origin + '/hh-account/session')).json();
  const preview = (id, identity = revision) =>
    fetch(origin + '/hh-api' + chatAttachmentContentPath(id), {
      headers: { 'x-hh-identity': identity },
    });
  const desktopImage = await preview(userDesktopMsg.attachments[0].attachmentId);
  assert.equal(desktopImage.status, 200);
  assert.equal(await desktopImage.json(), 'data:image/png;base64,' + TINY_PNG.toString('base64'));
  assert.equal((await preview(imageUpload.json.attachmentId, 'stale')).status, 409);
  assert.equal((await preview(docUpload.json.attachmentId)).status, 400);
  assert.equal((await preview('not-an-id')).status, 403);

  // 7. Download attachment bytes over direct_access with safe security headers
  const downloaded = await pinnedHttpsRaw(
    directBaseUrl,
    chatAttachmentContentPath(imageUpload.json.attachmentId),
    {
      headers: { authorization: 'Bearer ' + deviceTokenA },
      ca: certPem,
      expectedFp,
    },
  );
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers['content-type'], 'image/png');
  assert.equal(downloaded.headers['x-content-type-options'], 'nosniff');
  assert.equal(downloaded.headers['cache-control'], 'private, max-age=3600');
  assert.ok(String(downloaded.headers['content-disposition']).startsWith('attachment;'));
  assert.deepEqual(downloaded.buffer, TINY_PNG);

  // 8. Desktop-to-Mobile interop: file placed directly in <agentWorkspace>/.hh-attachments/<uuid>/
  const wsRes = await localApi('/v1/me/workspace', { bearer: tokenA });
  assert.equal(wsRes.status, 200);
  // The Mac bridge saves uppercase UUIDs without a database record. Its draft and
  // stored bubble use the same content route as the phone upload.
  const draftId = randomUUID().toUpperCase();
  const draftDir = join(wsRes.json.workspace, '.hh-attachments', draftId);
  await mkdir(draftDir, { recursive: true });
  await writeFile(join(draftDir, '图 A.png'), TINY_PNG);
  const draft = await preview(draftId);
  assert.equal(draft.status, 200);
  assert.equal(await draft.json(), 'data:image/png;base64,' + TINY_PNG.toString('base64'));
  const desktopUuid = randomUUID();
  const desktopDir = join(wsRes.json.workspace, '.hh-attachments', desktopUuid);
  await mkdir(desktopDir, { recursive: true });
  await writeFile(join(desktopDir, 'desktop-note.txt'), 'Written by Desktop native bridge', 'utf8');

  const desktopInteropRead = await pinnedHttpsRaw(
    directBaseUrl,
    chatAttachmentContentPath(desktopUuid),
    {
      headers: { authorization: 'Bearer ' + deviceTokenA },
      ca: certPem,
      expectedFp,
    },
  );
  assert.equal(desktopInteropRead.status, 200);
  assert.equal(desktopInteropRead.buffer.toString('utf8'), 'Written by Desktop native bridge');

  // Both sends can return before execution finishes. Avoid racing shutdown with the second turn.
  await t.waitFor(
    async () => {
      const current = await readDesktop();
      assert.equal(current.status, 200);
      assert.equal(current.json.turnMessageId, userDesktopMsg.id);
      assert.equal(current.json.status, 'succeeded');
    },
    { timeout: 15_000 },
  );
});

test('B8: orphan attachment cleanup deletes disk before SQLite index and retries after transient disk errors', async (t) => {
  const { openSqliteStorage } = await import('../../plugins/storage/sqlite/dist/index.js');
  const { createChatAttachmentService } = await import(
    '../../apps/runtime-service/dist/bootstrap/chat-attachments.js'
  );
  const { stat } = await import('node:fs/promises');

  const directory = await mkdtemp(join(tmpdir(), 'hh-b8-attachments-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));

  const storage = await openSqliteStorage({ dataRoot: join(directory, 'state') });
  t.after(() => storage.close());
  const workspaceDir = join(directory, 'workspace');
  await mkdir(workspaceDir, { recursive: true });

  const ctx = {
    scope: { tenantId: 'b8', accountId: 'acct', agentId: 'agent' },
    principalId: 'acct',
    requestId: 'req-b8',
    traceId: 'tr-b8',
  };

  const root = join(workspaceDir, '.hh-attachments');
  const desktopId = randomUUID();
  await mkdir(root, { mode: 0o700 });
  await mkdir(join(root, desktopId), { mode: 0o700 });
  await writeFile(join(root, desktopId, 'desktop.txt'), 'desktop');
  const rollback = createChatAttachmentService({
    workspace: async () => workspaceDir,
    storage: {
      transaction: (context, operation) =>
        storage.transaction(context, async (tx) => {
          await operation(tx);
          throw new Error('metadata rollback');
        }),
    },
  });
  await assert.rejects(
    rollback.upload(ctx, { name: 'draft.txt', bytes: Buffer.from('unsaved') }),
    /metadata rollback/,
  );
  assert.deepEqual(await readdir(root), [desktopId]);
  assert.equal(await readFile(join(root, desktopId, 'desktop.txt'), 'utf8'), 'desktop');

  let fakeNow = Date.parse('2026-12-01T00:00:00.000Z');
  let failDiskDelete = true;
  let beforeCleanup;
  const service = createChatAttachmentService({
    storage,
    workspace: async () => {
      // Cleanup has scanned candidates, but has not started removing their directories.
      const resume = beforeCleanup;
      beforeCleanup = undefined;
      await resume?.();
      return workspaceDir;
    },
    now: () => fakeNow,
    removeDir: async (target) => {
      if (failDiskDelete) {
        const err = new Error('Simulated disk busy');
        err.code = 'EBUSY';
        throw err;
      }
      await rm(target, { recursive: true, force: true });
    },
  });

  assert.equal((await service.read(ctx, desktopId)).name, 'desktop.txt');

  // Upload one expired orphan and one bound attachment at T0
  const expiredOrphan = await service.upload(ctx, {
    name: 'orphan.txt',
    bytes: Buffer.from('stale draft', 'utf8'),
  });
  const boundDraft = await service.upload(ctx, {
    name: 'bound.txt',
    bytes: Buffer.from('bound to chat', 'utf8'),
  });
  const prepare = (id) => service.prepareForConversation(ctx, 'conv-active', [id]);
  const commit = (prepared) => storage.transaction(ctx, prepared.bind);
  await commit(await prepare(boundDraft.attachmentId));
  const sending = await service.upload(ctx, {
    name: 'sending.txt',
    bytes: Buffer.from('sent during cleanup'),
  });

  const inFlight = await prepare(sending.attachmentId);
  const abandoned = await prepare(expiredOrphan.attachmentId);
  // Simulate a message write failing after binding. No binding should survive rollback.
  await assert.rejects(
    storage.transaction(ctx, async (tx) => {
      await abandoned.bind(tx);
      throw new Error('message rejected');
    }),
    /message rejected/,
  );

  // Let the send win between scanning and claiming. No further upload is required.
  beforeCleanup = () => commit(inFlight);
  await service.cleanupOrphans(ctx, fakeNow + 25 * 60 * 60 * 1000);
  assert.equal((await service.read(ctx, sending.attachmentId)).attachmentId, sending.attachmentId);
  // Cleanup claimed the other file even though removing its directory failed.
  await assert.rejects(commit(abandoned), { code: 'not_found' });

  // Advance 25 hours and upload a fresh draft
  fakeNow += 25 * 60 * 60 * 1000;
  const freshOrphan = await service.upload(ctx, {
    name: 'fresh.txt',
    bytes: Buffer.from('recent draft', 'utf8'),
  });

  // 1. Disk delete fails -> SQLite index stays intact so retry can still clean it up
  const firstPass = await service.cleanupOrphans(ctx, fakeNow);
  assert.equal(firstPass, 0);
  const stillReadable = await service.read(ctx, expiredOrphan.attachmentId);
  assert.equal(stillReadable.attachmentId, expiredOrphan.attachmentId);

  // 2. Disk delete succeeds on retry -> expired orphan removed from BOTH disk & SQLite; bound + fresh preserved
  failDiskDelete = false;

  const secondPass = await service.cleanupOrphans(ctx, fakeNow);
  assert.equal(secondPass, 1);
  assert.equal((await service.read(ctx, sending.attachmentId)).attachmentId, sending.attachmentId);
  await assert.rejects(() => service.read(ctx, expiredOrphan.attachmentId), { code: 'not_found' });
  await assert.rejects(
    () => stat(join(workspaceDir, '.hh-attachments', expiredOrphan.attachmentId)),
    { code: 'ENOENT' },
  );
  assert.equal(
    (await service.read(ctx, boundDraft.attachmentId)).attachmentId,
    boundDraft.attachmentId,
  );
  assert.equal(
    (await service.read(ctx, freshOrphan.attachmentId)).attachmentId,
    freshOrphan.attachmentId,
  );
});
