import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import {
  openTranscription,
  synthesizeSpeech,
  pcmWave,
  speechModels,
  speechLanguages,
  transcribeFile,
} from '../../packages/plugin-sdk/dist/speech-protocol.js';
import {
  registerSpeechInput,
  registerSpeechOutput,
} from '../../packages/plugin-sdk/dist/speech-http.js';
const { WebSocketServer } = createRequire(
  new URL('../../packages/plugin-sdk/package.json', import.meta.url),
)('ws');
async function server(t, receive) {
  const http = createServer(),
    ws = new WebSocketServer({ server: http });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const headers = [];
  ws.on('connection', (socket, request) => {
    headers.push(request.headers.authorization);
    socket.on('message', (raw) => receive(socket, JSON.parse(raw.toString())));
  });
  t.after(async () => {
    for (const client of ws.clients) client.terminate();
    await new Promise((resolve) => ws.close(resolve));
    await new Promise((resolve) => http.close(resolve));
  });
  return {
    baseUrl: 'http://127.0.0.1:' + http.address().port,
    headers: { authorization: 'Bearer test-key' },
    model: 'gpt-realtime-test',
    seenHeaders: headers,
  };
}
test('live transcription keeps final corrections, ordered utterances and the final tail', async (t) => {
  const config = await server(t, (socket, event) => {
    if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
    if (event.type === 'input_audio_buffer.append') {
      assert.equal(Buffer.from(event.audio, 'base64').length, 4800);
      for (const item_id of ['first', 'second'])
        socket.send(JSON.stringify({ type: 'input_audio_buffer.committed', item_id }));
      socket.send(
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.partial',
          item_id: 'first',
          partial_transcript: '暂时',
        }),
      );
    }
    if (event.type === 'input_audio_buffer.commit') {
      socket.send(
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'second',
          transcript: '尾句',
        }),
      );
      socket.send(
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'first',
          transcript: '定稿',
        }),
      );
    }
  });
  const stream = await openTranscription(config, AbortSignal.timeout(10000));
  stream.push(Buffer.alloc(4800));
  // OpenAI manual mode completes one committed input; provider event processing retains corrections.
  assert.equal(await stream.finish(), '定稿尾句');
  assert.deepEqual(config.seenHeaders, ['Bearer test-key']);
});
test('speech synthesis keeps original wording and produces a PCM WAV', async (t) => {
  const config = await server(t, (socket, event) => {
    if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
    if (event.type === 'response.create') {
      assert.equal(event.response.conversation, 'none');
      assert.equal(event.response.input[0].content[0].text, '你好。');
      socket.send(
        JSON.stringify({
          type: 'response.output_audio.delta',
          delta: Buffer.alloc(4800).toString('base64'),
        }),
      );
      socket.send(
        JSON.stringify({ type: 'response.output_audio_transcript.delta', delta: '你好！' }),
      );
      socket.send(JSON.stringify({ type: 'response.done', response: { status: 'completed' } }));
    }
  });
  const wave = await synthesizeSpeech(config, '你好。', AbortSignal.timeout(10000));
  assert.equal(wave.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wave.readUInt32LE(24), 24000);
  assert.equal(wave.length, 4844);
});
test('a generative speech model must not replace an answer with new wording', async (t) => {
  const config = await server(t, (socket, event) => {
    if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
    if (event.type === 'response.create') {
      socket.send(
        JSON.stringify({
          type: 'response.output_audio.delta',
          delta: Buffer.alloc(48).toString('base64'),
        }),
      );
      socket.send(
        JSON.stringify({
          type: 'response.output_audio_transcript.delta',
          delta: 'A different answer',
        }),
      );
      socket.send(JSON.stringify({ type: 'response.done', response: { status: 'completed' } }));
    }
  });
  await assert.rejects(
    synthesizeSpeech(config, 'Original answer', AbortSignal.timeout(10000)),
    /changed the supplied text/,
  );
});
test('Doubao 3.0 uses its own auth, voice path and JSONL audio protocol', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(
      url,
      'https://voice.cn-beijing.volces.com/api/v3/text-to-speech/test%2Fvoice/streaming',
    );
    assert.equal(options.headers['X-Api-Key'], 'test-key');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.output_format, { format: 'pcm', sample_rate: 24000 });
    assert.equal(body.model_id, 'doubao-seed-tts-3.0');
    assert.equal(body.text, '测试');
    return new Response(
      JSON.stringify({ event: 'ready' }) +
        '\n' +
        JSON.stringify({ event: 'audio', audio: Buffer.alloc(240).toString('base64') }) +
        '\n' +
        JSON.stringify({ event: 'final', is_final: true }),
    );
  });
  const wave = await synthesizeSpeech(
    {
      baseUrl: 'https://voice.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-tts-3.0',
      voice: 'test/voice',
      headers: { authorization: 'Bearer test-key' },
    },
    '测试',
    AbortSignal.timeout(10000),
  );
  assert.equal(wave.length, 284);
  assert.deepEqual(speechModels('https://openspeech.bytedance.com/api/v3', 'asr'), [
    'seed-asr-realtime-2.0',
  ]);
});
function apiFixture() {
  const routes = new Map(),
    abort = new AbortController();
  return {
    routes,
    abort,
    signal: abort.signal,
    http: {
      register(route) {
        routes.set(route.path, route);
      },
    },
  };
}
function invoke(api, path, body, principalId = 'owner') {
  return api.routes
    .get(path)
    .handle({ body, context: { principalId }, signal: api.signal, query: {} })
    .then((result) => result.body);
}
test('dictation chunks preserve PCM, isolate callers and remove completed/cancelled sessions', async (t) => {
  const api = apiFixture(),
    config = {
      model: 'gpt-transcribe',
      baseUrl: 'https://api.openai.com/v1',
      headers: { authorization: 'Bearer test-key' },
    };
  registerSpeechInput(api, { available: async () => true, connection: async () => config });
  t.after(() => api.abort.abort());
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const bytes = Buffer.from(await options.body.get('file').arrayBuffer());
    assert.deepEqual(bytes, pcmWave(Buffer.alloc(4800), 24000));
    return Response.json({ text: '保留原文' });
  });
  const capture = await invoke(api, '/capture/start', { mode: 'dictation' });
  await assert.rejects(
    invoke(
      api,
      '/capture/push',
      { id: capture.id, sequence: 0, audio: Buffer.alloc(4800).toString('base64') },
      'another',
    ),
    /expired/,
  );
  await invoke(api, '/capture/push', {
    id: capture.id,
    sequence: 0,
    audio: Buffer.alloc(4800).toString('base64'),
  });
  await assert.rejects(
    invoke(api, '/capture/push', { id: capture.id, sequence: 0, audio: 'AAAA' }),
    /sequence/,
  );
  assert.deepEqual(await invoke(api, '/capture/finish', { id: capture.id }), { text: '保留原文' });
  await assert.rejects(invoke(api, '/capture/finish', { id: capture.id }), /expired/);
  const next = await invoke(api, '/capture/start', { mode: 'dictation' });
  await invoke(api, '/capture/cancel', { id: next.id });
  await assert.rejects(invoke(api, '/capture/finish', { id: next.id }), /expired/);
});
test('disabled settings expose no voice capability and perform no provider request', async (t) => {
  const api = apiFixture();
  const settings = {
    available: async () => false,
    connection: async () => {
      throw new Error('should not connect');
    },
  };
  registerSpeechInput(api, settings);
  assert.deepEqual(await invoke(api, '/capabilities'), { dictation: false, realtime: false });
  await assert.rejects(invoke(api, '/capture/start', { mode: 'realtime' }), /not configured/);
  const output = apiFixture();
  registerSpeechOutput(output, settings);
  assert.deepEqual(await invoke(output, '/capabilities'), { available: false });
  t.after(() => {
    api.abort.abort();
    output.abort.abort();
  });
});

test('cancelling a stream releases a pending final-transcript wait immediately', async (t) => {
  const config = await server(t, (socket, event) => {
    if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
  });
  const stream = await openTranscription(config, AbortSignal.timeout(10000));
  stream.push(Buffer.alloc(4800));
  const final = stream.finish();
  stream.close();
  await assert.rejects(final, /cancelled/);
});

test('speech HTTP rejects malformed requests and isolates output audio reads', async (t) => {
  const api = apiFixture();
  const settings = {
    available: async () => true,
    connection: async () => ({
      baseUrl: 'http://speech-fixture/v1',
      model: 'tts-fixture',
      headers: {},
    }),
  };
  registerSpeechOutput(api, settings);
  t.after(() => api.abort.abort());
  const wave = pcmWave(Buffer.alloc(96000), 24000);
  t.mock.method(globalThis, 'fetch', async () => new Response(wave));
  await assert.rejects(
    invoke(api, '/speech/start', { id: 'invalid', text: 'hello' }),
    (error) => error.code === 'invalid_request',
  );
  const id = '11111111-1111-4111-8111-111111111111';
  await invoke(api, '/speech/start', { id, text: 'hello' });
  await assert.rejects(
    invoke(api, '/speech/read', { id, offset: 0 }, 'another'),
    (error) => error.code === 'not_found',
  );
  const chunks = [];
  for (let offset = 0; ; ) {
    const result = await invoke(api, '/speech/read', { id, offset });
    chunks.push(Buffer.from(result.audio, 'base64'));
    if (result.done) break;
    assert.ok(result.next > offset);
    offset = result.next;
  }
  assert.deepEqual(Buffer.concat(chunks), wave);
  await assert.rejects(
    invoke(api, '/speech/read', { id, offset: 0 }),
    (error) => error.code === 'not_found',
  );
});

test('explicit voice preview uses unsaved selection while disabled without changing saved settings', async (t) => {
  const api = apiFixture();
  const preview = { baseUrl: 'http://speech-fixture/v1', model: 'tts-preview', voice: 'selected' };
  let previews = 0;
  registerSpeechOutput(api, {
    available: async () => false,
    connection: async () => {
      throw new Error('Must not use saved configuration');
    },
    previewConnection: async (input) => {
      assert.deepEqual(input, preview);
      previews++;
      return { ...input, headers: {} };
    },
  });
  t.after(() => api.abort.abort());
  const wave = pcmWave(Buffer.alloc(4800), 24000);
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.model, preview.model);
    assert.equal(body.voice, preview.voice);
    return new Response(wave);
  });
  const id = '22222222-2222-4222-8222-222222222222';
  await assert.rejects(invoke(api, '/speech/start', { id, text: 'Preview' }), /not configured/);
  await invoke(api, '/speech/start', { id, text: 'Preview', preview });
  assert.equal(previews, 1);
  await assert.rejects(
    invoke(api, '/speech/cancel', { id }, 'another'),
    (e) => e.code === 'not_found',
  );
  await invoke(api, '/speech/cancel', { id });
  await assert.rejects(
    invoke(api, '/speech/read', { id, offset: 0 }),
    (e) => e.code === 'not_found',
  );
  assert.deepEqual(await invoke(api, '/capabilities'), { available: false });
});

test('voice preview reuses a saved key only for the same endpoint and never persists settings', async () => {
  const { registerMediaModelSettings } = await import(
    '../../packages/plugin-sdk/dist/media-model-settings.js'
  );
  const api = apiFixture();
  const ref = '33333333-3333-4333-8333-333333333333';
  api.request = { principalId: 'owner' };
  api.storage = {
    get: async () => ({
      revision: 1,
      value: {
        enabled: false,
        model: 'saved-model',
        voice: 'saved-voice',
        baseUrl: 'https://api.openai.com/v1',
        secretRef: ref,
      },
    }),
    put: async () => {
      throw new Error('Preview must not save');
    },
  };
  api.secrets = {
    read: async (id) => {
      assert.equal(id, ref);
      return 'test-saved-key';
    },
  };
  const settings = registerMediaModelSettings(api, /tts/, 'tts');
  const selection = {
    baseUrl: 'https://api.openai.com/v1/',
    model: 'unsaved-model',
    voice: 'unsaved-voice',
  };
  const config = await settings.previewConnection(selection);
  assert.equal(config.model, selection.model);
  assert.equal(config.voice, selection.voice);
  assert.equal(config.headers.authorization, 'Bearer test-saved-key');
  await assert.rejects(
    settings.previewConnection({ ...selection, baseUrl: 'https://another.example/v1' }),
    /API key/,
  );
  const explicit = await settings.previewConnection({
    ...selection,
    baseUrl: 'https://another.example/v1',
    apiKey: 'explicit-key',
  });
  assert.equal(explicit.headers.authorization, 'Bearer explicit-key');
  assert.equal(await settings.available(), false);
  api.abort.abort();
});

test('common languages follow the UI by default and explicit automatic remains unrestricted', () => {
  assert.deepEqual(speechLanguages('default', 'en'), ['en']);
  assert.deepEqual(speechLanguages('default', 'zh-CN'), ['zh', 'en']);
  assert.equal(speechLanguages('default', 'ja'), undefined);
  assert.equal(speechLanguages('auto', 'zh-CN'), undefined);
  assert.deepEqual(speechLanguages('ja', 'zh-CN'), ['ja']);
  assert.deepEqual(speechLanguages('ko', 'en'), ['ko']);
});
test('OpenAI transcription passes selected common languages to streaming and file APIs', async (t) => {
  const updates = [];
  const config = await server(t, (socket, event) => {
    if (event.type === 'session.update') {
      updates.push(event.session.audio.input.transcription);
      socket.send(JSON.stringify({ type: 'session.updated' }));
    }
  });
  for (const languages of [undefined, ['zh', 'en']]) {
    const stream = await openTranscription(
      { ...config, realtimeModel: 'gpt-live-transcribe', languages },
      AbortSignal.timeout(10000),
    );
    stream.close();
  }
  assert.deepEqual(updates, [
    { model: 'gpt-live-transcribe' },
    { model: 'gpt-live-transcribe', languages: ['zh', 'en'] },
  ]);
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.deepEqual(options.body.getAll('languages[]'), ['zh', 'en']);
    assert.equal(options.body.has('language'), false);
    return Response.json({ text: '中文 and English' });
  });
  assert.equal(
    await transcribeFile(
      { ...config, model: 'gpt-transcribe', languages: ['zh', 'en'] },
      pcmWave(Buffer.alloc(4800), 24000),
      'test.wav',
      'audio/wav',
      AbortSignal.timeout(10000),
    ),
    '中文 and English',
  );
});

test('additional media presets are scoped to each plugin and support deployment aliases', async (t) => {
  const { mediaServices } = await import('../../packages/plugin-sdk/dist/media-providers.js');
  const { registerMediaModelSettings } = await import(
    '../../packages/plugin-sdk/dist/media-model-settings.js'
  );
  const internal = {
    name: 'Example internal gateway',
    url: 'https://models.example/v1/',
    kinds: ['image', 'asr', 'tts'],
  };
  assert.equal(mediaServices('asr', [internal]).at(-1).url, 'https://models.example/v1');
  assert.equal(mediaServices('tts', [internal]).at(-1).name, internal.name);
  assert.equal(mediaServices('image', [internal]).at(-1).name, internal.name);
  assert.equal(
    mediaServices('asr').some((p) => p.name === internal.name),
    false,
  );
  const api = apiFixture();
  api.request = { principalId: 'owner' };
  api.storage = { get: async () => null };
  registerMediaModelSettings(api, /transcribe/, 'asr', {
    async discoverModels(input) {
      assert.equal(input.kind, 'asr');
      assert.equal(input.apiKey, 'fixture-key');
      assert.equal(input.signal.aborted, false);
      return ['deployment-b', 'deployment-a', 'deployment-a'];
    },
  });
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Must use the supplied catalog adapter');
  });
  assert.deepEqual(await invoke(api, '/models', { baseUrl: internal.url, apiKey: 'fixture-key' }), [
    'deployment-a',
    'deployment-b',
  ]);
  api.abort.abort();
});
test('custom speech adapters retain bounded transport, cancellation and caller isolation', async (t) => {
  const api = apiFixture(),
    config = { baseUrl: 'https://models.example/v1', model: 'deployment-a', headers: {} };
  const settings = { available: async () => true, connection: async () => ({ ...config }) };
  let streamed = 0,
    closed = 0;
  registerSpeechInput(api, settings, {
    sampleRate: () => 16000,
    supportsRealtime: () => true,
    async transcribeFile(received, wave) {
      assert.equal(received.model, config.model);
      assert.equal(wave.readUInt32LE(24), 16000);
      return 'custom dictation';
    },
    async openTranscription(received, signal) {
      assert.equal(received.model, config.model);
      assert.equal(signal.aborted, false);
      return {
        push(bytes) {
          streamed += bytes.length;
        },
        text: () => 'custom partial',
        finish: async () => 'custom final',
        close() {
          closed++;
        },
      };
    },
  });
  assert.deepEqual(await invoke(api, '/capabilities'), {
    dictation: true,
    realtime: true,
    sampleRate: 16000,
  });
  for (const mode of ['dictation', 'realtime']) {
    const capture = await invoke(api, '/capture/start', { mode });
    await invoke(api, '/capture/push', {
      id: capture.id,
      sequence: 0,
      audio: Buffer.alloc(4800).toString('base64'),
    });
    assert.deepEqual(await invoke(api, '/capture/finish', { id: capture.id }), {
      text: mode === 'dictation' ? 'custom dictation' : 'custom final',
    });
  }
  assert.equal(streamed, 4800);
  assert.equal(closed, 1);
  const output = apiFixture(),
    wave = pcmWave(Buffer.alloc(4800), 24000);
  registerSpeechOutput(output, settings, {
    async synthesizeSpeech(received, text) {
      assert.equal(received.model, config.model);
      assert.equal(text, 'custom output');
      return wave;
    },
  });
  const id = '44444444-4444-4444-8444-444444444444';
  await invoke(output, '/speech/start', { id, text: 'custom output' });
  await assert.rejects(
    invoke(output, '/speech/read', { id, offset: 0 }, 'another'),
    (error) => error.code === 'not_found',
  );
  assert.deepEqual(
    Buffer.from((await invoke(output, '/speech/read', { id, offset: 0 })).audio, 'base64'),
    wave,
  );
  api.abort.abort();
  output.abort.abort();
});
