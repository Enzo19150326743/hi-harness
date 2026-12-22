import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import {
  createTwilioVoiceCallProvider,
  createVoiceCallProviderRegistry,
  createWebhookVoiceCallProvider,
  isVoiceCallQuiet,
  maskPhoneNumber,
  renderAlertSpokenText,
  renderTestSpokenText,
  renderVerificationSpokenText,
} from '../dist/index.js';

async function startMockServer(t, handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    await handler(req, body, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

test('privacy-safe voice templates omit sensitive content and mask phone numbers', () => {
  const enApproval = renderAlertSpokenText('approval_pending', 'en');
  assert.match(enApproval, /hi harness/i);
  assert.match(enApproval, /approval/i);
  assert.ok(enApproval.length < 160);

  const zhUrgent = renderAlertSpokenText('urgent_alert', 'zh-CN');
  assert.match(zhUrgent, /hi harness/);

  const testMsg = renderTestSpokenText('en');
  assert.match(testMsg, /hi harness/i);

  const verifyEn = renderVerificationSpokenText('482910', 'en');
  assert.match(verifyEn, /4, 8, 2, 9, 1, 0/);

  assert.equal(maskPhoneNumber('+14155550199'), '+14*****0199');
  assert.equal(maskPhoneNumber('+8613800138000'), '+86*******8000');
});

test('quiet hours evaluation supports inherit, custom overnight windows, and off', () => {
  const lateNight = new Date(2026, 10, 23, 23, 30);
  const earlyMorning = new Date(2026, 10, 23, 7, 15);
  const midday = new Date(2026, 10, 23, 12, 0);

  const inheritedOutput = {
    quietEnabled: true,
    quietStart: 22,
    quietStartMinute: 0,
    quietEnd: 8,
    quietEndMinute: 0,
  };
  const inheritConfig = {
    mode: 'inherit',
    quietStart: 22,
    quietStartMinute: 0,
    quietEnd: 8,
    quietEndMinute: 0,
  };
  assert.equal(isVoiceCallQuiet(lateNight, inheritConfig, inheritedOutput), true);
  assert.equal(isVoiceCallQuiet(earlyMorning, inheritConfig, inheritedOutput), true);
  assert.equal(isVoiceCallQuiet(midday, inheritConfig, inheritedOutput), false);
  assert.equal(
    isVoiceCallQuiet(lateNight, inheritConfig, { ...inheritedOutput, quietEnabled: false }),
    false,
  );

  const customDay = {
    mode: 'custom',
    quietStart: 13,
    quietStartMinute: 0,
    quietEnd: 15,
    quietEndMinute: 30,
  };
  assert.equal(isVoiceCallQuiet(new Date(2026, 10, 23, 14, 0), customDay), true);
  assert.equal(isVoiceCallQuiet(midday, customDay), false);

  assert.equal(isVoiceCallQuiet(lateNight, { ...customDay, mode: 'off' }, inheritedOutput), false);
});

test('provider registry supports registering and unregistering custom providers dynamically', () => {
  const registry = createVoiceCallProviderRegistry([
    createTwilioVoiceCallProvider(),
    createWebhookVoiceCallProvider(),
  ]);
  assert.deepEqual(
    registry.list().map((p) => p.id),
    ['twilio', 'webhook'],
  );

  const unregister = registry.register({
    descriptor: {
      id: 'custom-sip',
      name: 'Custom SIP',
      description: 'Internal SIP bridge',
      supportsStatusPolling: false,
      fields: [{ key: 'host', kind: 'text', required: true, label: 'SIP Host' }],
    },
    validateConfig: (cfg) => ({ host: cfg.host ?? '' }),
    targetFingerprint: (cfg) => `sip:${cfg.host ?? ''}`,
    resolveCredentials: async (cfg) => cfg,
    placeCall: async () => ({ state: 'placed', providerCallId: 'sip_1' }),
  });

  assert.ok(registry.get('custom-sip'));
  assert.deepEqual(
    registry.list().map((p) => p.id),
    ['twilio', 'webhook', 'custom-sip'],
  );

  unregister();
  assert.equal(registry.get('custom-sip'), undefined);
});

test('Twilio voice provider validates config, computes target fingerprints, places TwiML calls, and maps status polling', async (t) => {
  const requests = [];
  let statusResponse = 'no-answer';
  const baseUrl = await startMockServer(t, (req, body, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (req.method === 'POST' && req.url === '/2010-04-01/Accounts/AC_TEST_123/Calls.json') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sid: 'CA_999', status: 'queued' }));
      return;
    }
    if (req.method === 'GET' && req.url === '/2010-04-01/Accounts/AC_TEST_123/Calls/CA_999.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sid: 'CA_999', status: statusResponse }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const provider = createTwilioVoiceCallProvider();
  const validated = provider.validateConfig({
    accountSid: 'AC_TEST_123',
    fromNumber: '+14155550100',
    baseUrl,
  });
  assert.notEqual(
    provider.targetFingerprint(validated),
    provider.targetFingerprint({ ...validated, accountSid: 'AC_OTHER_456' }),
  );

  const resolved = await provider.resolveCredentials(validated, async (key) =>
    key === 'authToken' ? 'secret-token-value' : null,
  );
  assert.ok(resolved);

  const placed = await provider.placeCall(
    resolved,
    {
      callId: 'vc_1',
      idempotencyKey: 'idem_1',
      toPhoneNumber: '+14155550199',
      kind: 'alert',
      category: 'approval_pending',
      locale: 'en',
      spokenText: 'This is hi harness & ready.',
    },
    AbortSignal.timeout(5_000),
  );
  assert.deepEqual(placed, { state: 'placed', providerCallId: 'CA_999' });

  const postReq = requests[0];
  assert.equal(
    postReq.headers.authorization,
    `Basic ${Buffer.from('AC_TEST_123:secret-token-value').toString('base64')}`,
  );
  assert.equal(postReq.headers['idempotency-key'], 'idem_1');
  const params = new URLSearchParams(postReq.body);
  assert.equal(params.get('To'), '+14155550199');
  assert.equal(params.get('From'), '+14155550100');
  assert.equal(
    params.get('Twiml'),
    '<Response><Say language="en-US">This is hi harness &amp; ready.</Say></Response>',
  );

  const unanswered = await provider.fetchStatus(resolved, 'CA_999', AbortSignal.timeout(5_000));
  assert.deepEqual(unanswered, { state: 'unanswered' });

  statusResponse = 'completed';
  const answered = await provider.fetchStatus(resolved, 'CA_999', AbortSignal.timeout(5_000));
  assert.deepEqual(answered, { state: 'answered' });
});

test('Webhook voice provider signs JSON payloads, classifies HTTP errors, and supports optional status polling', async (t) => {
  const received = [];
  let nextStatus = 200;
  let webhookCallStatus = 'no_answer';
  const baseUrl = await startMockServer(t, (req, body, res) => {
    if (req.method === 'GET' && req.url === '/voice/status/wh_call_42') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: webhookCallStatus }));
      return;
    }
    received.push({ headers: req.headers, body });
    if (nextStatus === 200) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ providerCallId: 'wh_call_42' }));
      return;
    }
    res.writeHead(nextStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'downstream_failure' }));
  });

  const provider = createWebhookVoiceCallProvider();
  const validated = provider.validateConfig({
    endpointUrl: `${baseUrl}/voice`,
    statusUrl: `${baseUrl}/voice/status/{providerCallId}`,
  });
  assert.equal(provider.supportsStatusPolling(validated), true);
  assert.equal(provider.supportsStatusPolling({ endpointUrl: `${baseUrl}/voice` }), false);

  const resolved = await provider.resolveCredentials(validated, async (key) => {
    if (key === 'authToken') return 'bearer-xyz';
    if (key === 'signingSecret') return 'hmac-secret-123';
    return null;
  });
  assert.ok(resolved);

  const ok = await provider.placeCall(
    resolved,
    {
      callId: 'vc_wh_1',
      idempotencyKey: 'idem_wh_1',
      toPhoneNumber: '+14155550199',
      kind: 'alert',
      category: 'urgent_alert',
      locale: 'en',
      spokenText: renderAlertSpokenText('urgent_alert', 'en'),
    },
    AbortSignal.timeout(5_000),
  );
  assert.deepEqual(ok, { state: 'placed', providerCallId: 'wh_call_42' });
  assert.equal(received[0].headers.authorization, 'Bearer bearer-xyz');
  assert.equal(received[0].headers['idempotency-key'], 'idem_wh_1');
  const expectedSig =
    'sha256=' + createHmac('sha256', 'hmac-secret-123').update(received[0].body).digest('hex');
  assert.equal(received[0].headers['x-hi-harness-signature-256'], expectedSig);

  const polledUnanswered = await provider.fetchStatus(
    resolved,
    'wh_call_42',
    AbortSignal.timeout(5_000),
  );
  assert.deepEqual(polledUnanswered, { state: 'unanswered' });

  webhookCallStatus = 'answered';
  const polledAnswered = await provider.fetchStatus(
    resolved,
    'wh_call_42',
    AbortSignal.timeout(5_000),
  );
  assert.deepEqual(polledAnswered, { state: 'answered' });

  nextStatus = 400;
  const rejected = await provider.placeCall(
    resolved,
    {
      callId: 'vc_wh_2',
      idempotencyKey: 'idem_wh_2',
      toPhoneNumber: '+14155550199',
      kind: 'alert',
      category: 'urgent_alert',
      locale: 'en',
      spokenText: renderAlertSpokenText('urgent_alert', 'en'),
    },
    AbortSignal.timeout(5_000),
  );
  assert.equal(rejected.state, 'failed');
  assert.equal(rejected.errorCode, 'http_400');

  nextStatus = 503;
  const uncertain = await provider.placeCall(
    resolved,
    {
      callId: 'vc_wh_3',
      idempotencyKey: 'idem_wh_3',
      toPhoneNumber: '+14155550199',
      kind: 'alert',
      category: 'urgent_alert',
      locale: 'en',
      spokenText: renderAlertSpokenText('urgent_alert', 'en'),
    },
    AbortSignal.timeout(5_000),
  );
  assert.equal(uncertain.state, 'unknown_outcome');
  assert.equal(uncertain.errorCode, 'http_503');
});

test('providers reject embedded URL credentials, placeholder host injection, and HTTP 3xx redirects', async (t) => {
  const webhook = createWebhookVoiceCallProvider();
  assert.throws(
    () => webhook.validateConfig({ endpointUrl: 'https://user:pass@voice.example.com/call' }),
    /must not embed credentials/,
  );
  assert.throws(
    () =>
      webhook.validateConfig({
        endpointUrl: 'https://voice.example.com/call',
        statusUrl: 'https://{providerCallId}.example.com/status',
      }),
    /must not place \{providerCallId\} in the host/,
  );

  let redirectedTargetHit = false;
  const baseUrl = await startMockServer(t, (req, _body, res) => {
    if (req.url === '/redirect-target') {
      redirectedTargetHit = true;
      res.writeHead(200);
      res.end('{}');
      return;
    }
    res.writeHead(302, { Location: `${baseUrl}/redirect-target` });
    res.end();
  });

  const validated = webhook.validateConfig({ endpointUrl: `${baseUrl}/start` });
  const resolved = await webhook.resolveCredentials(validated, async (k) =>
    k === 'authToken' ? 'do-not-forward' : null,
  );
  const result = await webhook.placeCall(
    resolved,
    {
      callId: 'vc_redir',
      idempotencyKey: 'idem_redir',
      toPhoneNumber: '+14155550199',
      kind: 'alert',
      category: 'urgent_alert',
      locale: 'en',
      spokenText: renderAlertSpokenText('urgent_alert', 'en'),
    },
    AbortSignal.timeout(5_000),
  );
  assert.equal(result.state, 'unknown_outcome');
  assert.equal(result.errorCode, 'network_error');
  assert.equal(redirectedTargetHit, false);
});
