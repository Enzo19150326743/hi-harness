import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyMemoryChunkNoise } from '../dist/noise.js';
import { createGraphExtractor } from '../dist/graph-extraction.js';

const classify = (content, headingPath = []) => classifyMemoryChunkNoise({ content, headingPath });

test('structural noise rules preserve short facts, meaningful headings and uncertain formats', () => {
  for (const content of [
    '',
    '  \n',
    '---\n***\n___',
    '---\ntype: daily\ncreated_at: 2026-11-06\nupdated_at: today\n---',
  ])
    assert.equal(classify(content), 'empty', content);
  for (const content of [
    '# MEMORY\n- [Atlas](atlas.md)',
    '## 目录\n1. [Atlas](https://example.invalid/atlas)',
    '[说明](guide.md)',
    '---\ntype: index\n---\n# 相关文档\n+ [设计](design.md)',
  ])
    assert.equal(classify(content), 'navigation', content);
  for (const content of [
    '用户只接受纯文本报告。',
    '不使用表格。',
    '512',
    '2026-11-06',
    '# Atlas 已部署\n- [Atlas](atlas.md)',
    '# MEMORY',
    '- [Atlas](atlas.md)：已完成生产发布。',
    '```md\n- [Atlas](atlas.md)\n```',
    '| 项目 | 状态 |\n| --- | --- |\n| Atlas | 已发布 |',
    '---\nname: Atlas 已发布\n---',
    '---\ntype: daily',
    '---\ntype: daily\n description: important\n---',
    '---\ntype: daily\n...\n',
    '<!-- 保留未经理解的内容 -->',
  ])
    assert.equal(classify(content), undefined, content);
  assert.equal(classify('[Atlas](atlas.md)', ['目录']), 'navigation');
  assert.equal(classify('[Atlas](atlas.md)', ['Atlas 已部署']), undefined);
  assert.equal(classify('---', ['Atlas 已部署']), undefined);
});

const configuration = (endpoint) => ({
  provider: 'openai-compatible',
  endpoint,
  model: 'synthetic-graph',
  timeoutMs: 2000,
  maxOutputTokens: 1000,
});

function job(content, chunks = [{ content, headingPath: [] }], document = {}) {
  return {
    jobId: 'noise-job',
    kind: 'graph',
    profile: 'profile',
    claimToken: 'claim',
    context: {
      scope: { tenantId: 'test', accountId: 'test', agentId: 'test' },
      principalId: 'test',
      requestId: 'test',
      traceId: 'test',
    },
    memoryId: 'noise-memory',
    revision: 1,
    document: { content, ...document },
    chunks: chunks.map((chunk, index) => ({
      chunkId: 'chunk-' + index,
      sourceSpan: { start: 0, end: chunk.content.length },
      searchText: '',
      ...chunk,
    })),
  };
}

function mockGraphResponse(t, facts, entities = []) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return Response.json({
      choices: [
        { finish_reason: 'stop', message: { content: JSON.stringify({ entities, facts }) } },
      ],
    });
  });
  return { endpoint: 'https://graph.example.test/v1/chat/completions', requests };
}

test('graph skips known structural noise before LLM and supports explicit disable without changing source', async (t) => {
  const { endpoint, requests } = mockGraphResponse(t, []);
  const filtered = createGraphExtractor(configuration(endpoint));
  const unfiltered = createGraphExtractor(configuration(endpoint), { noiseFilter: false });
  t.after(() => Promise.all([filtered.close(), unfiltered.close()]));
  assert.notEqual(filtered.profile, unfiltered.profile);
  const content = '# 目录\n- [Atlas](atlas.md)';
  const directory = job(content);
  assert.deepEqual(await filtered.extract(directory), []);
  assert.equal(requests.length, 0);
  assert.deepEqual(await unfiltered.extract(directory), []);
  assert.equal(requests.length, 1);
  await filtered.extract(job('不使用表格。'));
  await filtered.extract(job('[Atlas](atlas.md)', undefined, { title: 'Atlas 已部署' }));
  assert.equal(requests.length, 3);
  assert(requests[1].messages[0].content.includes('不使用表格。'));
  assert.deepEqual(directory, job(content));
  await filtered.close();
  await assert.rejects(filtered.extract(directory), { message: 'memory_provider_closed' });
});

test('graph deduplicates exact fact identity while retaining condition, time, quote and source differences', async (t) => {
  const content = '林舟负责 Atlas\n条件为测试批准。2026-11-06 已发布。';
  const base = {
    statement: '林舟负责 Atlas。',
    subject: 'p',
    predicate: 'responsible_for',
    object: 'a',
    polarity: 'affirmed',
    status: 'current',
    evidenceRanges: [[1, 2]],
  };
  const short = '林舟负责 Atlas';
  const { endpoint } = mockGraphResponse(
    t,
    [
      base,
      structuredClone(base),
      { ...base, condition: '测试批准' },
      { ...base, time: '2026-11-06' },
      { ...base, evidenceRanges: [[1, 1]] },
    ],
    [
      { id: 'p', name: '林舟', type: 'ACTOR', subtype: 'person' },
      { id: 'a', name: 'Atlas', type: 'CONCEPT', subtype: 'project' },
    ],
  );
  const extractor = createGraphExtractor(configuration(endpoint));
  t.after(() => extractor.close());
  const original = job(content);
  const results = await extractor.extract(original);
  assert.equal(results.length, 4);
  assert.equal(new Set(results.map((entry) => entry.factId)).size, 4);
  assert(results.some((entry) => entry.condition === '测试批准'));
  assert(results.some((entry) => entry.time?.range?.from === '2026-11-06'));
  assert(results.some((entry) => entry.quotes[0].text === short));
  const otherSource = await extractor.extract({ ...original, memoryId: 'another-memory' });
  assert(otherSource.every((entry) => !results.some((old) => old.factId === entry.factId)));
});

test('graph accepts open daily-life subtypes and normalizes casing', async (t) => {
  const content = '用户喜欢在西雅图的蓝瓶咖啡馆喝燕麦拿铁。';
  const { endpoint } = mockGraphResponse(
    t,
    [
      {
        statement: '用户喜欢在蓝瓶咖啡馆喝燕麦拿铁。',
        subject: 'u',
        predicate: 'prefers',
        object: 'd',
        polarity: 'affirmed',
        status: 'current',
        evidenceRanges: [[1, 1]],
      },
      {
        statement: '行号越界应被丢弃。',
        subject: 'u',
        predicate: 'prefers',
        value: 'invalid',
        polarity: 'affirmed',
        status: 'current',
        evidenceRanges: [[1, 2]],
      },
      {
        statement: '用户常去西雅图的蓝瓶咖啡馆。',
        subject: 'u',
        predicate: 'participates_in',
        object: 'p',
        polarity: 'affirmed',
        status: 'current',
        evidenceRanges: [[1, 1]],
      },
      {
        statement: '西雅图咖啡相关记录。',
        subject: 'x',
        predicate: 'related_to',
        object: 'd',
        polarity: 'affirmed',
        status: 'current',
        evidenceRanges: [[1, 1]],
      },
    ],
    [
      { id: 'u', name: '用户', type: 'ACTOR', subtype: 'person' },
      { id: 'd', name: '燕麦拿铁', type: 'RESOURCE', subtype: 'Food' },
      { id: 'p', name: '蓝瓶咖啡馆', type: 'CONCEPT', subtype: 'Coffee Shop' },
      { id: 'x', name: '西雅图', type: 'CONCEPT', subtype: '   ' },
    ],
  );
  const extractor = createGraphExtractor(configuration(endpoint));
  t.after(() => extractor.close());
  const results = await extractor.extract(job(content));
  assert.equal(results.length, 3);
  assert.equal(results[0].object.subtype, 'food');
  assert.equal(results[1].object.subtype, 'coffee_shop');
  assert.equal(results[2].subject.subtype, 'other');
  assert.equal(results[0].quotes[0].text, content);
});

test('graph resolves facts that cite known entities by ref without redeclaring them', async (t) => {
  const content = '用户上周把早餐换成了燕麦粥。';
  const { endpoint } = mockGraphResponse(
    t,
    [
      {
        statement: '用户把早餐换成了燕麦粥。',
        subject: 'k1',
        predicate: 'prefers',
        object: 'f',
        polarity: 'affirmed',
        status: 'current',
        evidenceRanges: [[1, 1]],
      },
      {
        statement: '不存在的已知实体引用应被丢弃。',
        subject: 'k9',
        predicate: 'prefers',
        value: '燕麦粥',
        polarity: 'affirmed',
        status: 'current',
        evidenceRanges: [[1, 1]],
      },
    ],
    [{ id: 'f', name: '燕麦粥', type: 'RESOURCE', subtype: 'food' }],
  );
  const extractor = createGraphExtractor(configuration(endpoint));
  t.after(() => extractor.close());
  const known = {
    key: 'local:earlier-memory:ACTOR:用户',
    name: '用户',
    type: 'ACTOR',
    subtype: 'person',
    identity: 'local',
  };
  const results = await extractor.extract(job(content), { knownEntities: [known] });
  assert.equal(results.length, 1);
  assert.equal(results[0].subject.key, known.key);
  assert.equal(results[0].subject.type, 'ACTOR');
  assert.equal(results[0].object.name, '燕麦粥');
});

test('direct graph references stay local to the cited evidence and yield to declarations', async (t) => {
  const content = 'Alice leads Atlas.\nBob leads Bravo.';
  const fact = (subject, object, line) => ({
    statement: line === 1 ? 'Alice leads Atlas.' : 'Bob leads Bravo.',
    subject,
    object,
    predicate: 'responsible_for',
    polarity: 'affirmed',
    status: 'current',
    evidenceRanges: [[line, line]],
  });
  const { endpoint } = mockGraphResponse(
    t,
    [
      fact('k1', 'k2', 1),
      fact('k1', 'k3', 2),
      fact('bob', 'k2', 2),
      fact('bob', 'k3', 2),
      fact('k4', 'k3', 2),
    ],
    [
      { id: 'bob', name: 'Bob', type: 'person', subtype: '', ref: 'k1' },
      { id: 'k4', name: 'Invalid' },
    ],
  );
  const extractor = createGraphExtractor(configuration(endpoint));
  t.after(() => extractor.close());
  const knownEntities = ['Absent', 'Alice', 'Atlas', 'Bravo', 'Bob'].map((name) => ({
    key: 'known:' + name,
    name,
    identity: 'local',
    type: ['Alice', 'Bob'].includes(name) ? 'ACTOR' : 'CONCEPT',
    subtype: 'other',
  }));
  const results = await extractor.extract(job(content), { knownEntities });
  assert.deepEqual(
    results.map(({ subject, object }) => [subject.key, object.key]),
    [
      ['known:Alice', 'known:Atlas'],
      ['local:noise-memory:ACTOR:bob', 'known:Bravo'],
    ],
  );
});

test('graph maps an entity category written as a subtype word instead of dropping its facts', async (t) => {
  const content = 'Mia moved to Lisbon and bought a road bike.';
  const fact = (statement, subject, object) => ({
    statement,
    subject,
    predicate: 'related_to',
    object,
    polarity: 'affirmed',
    status: 'current',
    evidenceRanges: [[1, 1]],
  });
  const { endpoint } = mockGraphResponse(
    t,
    [
      fact('Mia moved to Lisbon.', 'm', 'l'),
      fact('Mia bought a road bike.', 'm', 'b'),
      fact('Unsupported category text is still dropped.', 'm', 'x'),
    ],
    [
      { id: 'm', name: 'Mia', type: 'person', subtype: '' },
      { id: 'l', name: 'Lisbon', type: 'place', subtype: 'city' },
      { id: 'b', name: 'road bike', type: 'Item' },
      { id: 'x', name: 'Lisbon', type: 'unknown_category', subtype: '' },
    ],
  );
  const extractor = createGraphExtractor(configuration(endpoint));
  t.after(() => extractor.close());
  const results = await extractor.extract(job(content));
  assert.equal(results.length, 2);
  assert.equal(results[0].subject.type, 'ACTOR');
  assert.equal(results[0].subject.subtype, 'person');
  assert.equal(results[0].object.type, 'CONCEPT');
  assert.equal(results[0].object.subtype, 'city');
  assert.equal(results[1].object.type, 'CONCEPT');
  assert.equal(results[1].object.subtype, 'item');
});

test('graph normalizes entity type casing, fine-grained predicate aliases, and long statements', async (t) => {
  const content = 'Alice owns Project Atlas which belongs to Platform Org.';
  const longStatement =
    'Alice is responsible for leading Project Atlas within Platform Org, coordinating cross-team milestones, technical reviews, architecture decisions, and release readiness across multiple quarters without dropping any core reliability requirements, incident response playbooks, or SLA commitments for production users.';
  assert(longStatement.length > 300);
  const { endpoint } = mockGraphResponse(
    t,
    [
      {
        statement: longStatement,
        subject: 'a',
        predicate: 'OWNS',
        object: 'p',
        polarity: 'affirmed',
        status: 'current',
        evidenceRanges: [[1, 1]],
      },
      {
        statement: 'Project Atlas belongs to Platform Org.',
        subject: 'p',
        predicate: 'BELONGS_TO',
        object: 'o',
        polarity: 'affirmed',
        status: 'current',
        evidenceRanges: [[1, 1]],
      },
    ],
    [
      { id: 'a', name: 'Alice', type: 'actor', subtype: 'person' },
      { id: 'p', name: 'Project Atlas', type: 'Concept', subtype: 'project' },
      { id: 'o', name: 'Platform Org', type: 'actor', subtype: 'organization' },
    ],
  );
  const extractor = createGraphExtractor(configuration(endpoint));
  t.after(() => extractor.close());
  const results = await extractor.extract(job(content));
  assert.equal(results.length, 2);
  assert.equal(results[0].predicate, 'responsible_for');
  assert.equal(results[0].subject.type, 'ACTOR');
  assert.equal(results[0].object.type, 'CONCEPT');
  assert.equal(results[1].predicate, 'part_of');
});

test('changing graph generation settings preserves the fact profile', async (t) => {
  const settings = {
    provider: 'model-settings',
    configurationId: 'one',
    timeoutMs: 2000,
    maxOutputTokens: 500,
  };
  const extractors = [
    configuration('https://first.example.test'),
    { ...configuration('https://second.example.test'), model: 'other', thinking: 'enabled' },
    settings,
    { ...settings, configurationId: 'two', model: 'alternate', maxOutputTokens: 2000 },
  ].map((config) => createGraphExtractor(config));
  t.after(() => Promise.all(extractors.map((e) => e.close())));
  assert.equal(new Set(extractors.map((e) => e.profile)).size, 1);
});
