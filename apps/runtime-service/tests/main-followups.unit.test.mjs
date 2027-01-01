import assert from 'node:assert/strict';
import test from 'node:test';
import { eventGroup } from '../dist/bootstrap/events/followup-group.js';
import { mainEventFollowup, relatedMainInputs } from '../dist/bootstrap/events/main-followups.js';
import { transformConversationPrompt } from '../dist/bootstrap/conversations/conversation-prompts.js';

const context = {
  scope: { tenantId: 'local', accountId: 'pilot', agentId: 'a' },
  principalId: 'pilot',
  requestId: 'r',
  traceId: 't',
};
const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();
const past = (text, days = 3) => ({ sourceId: 'message:q', text, createdAt: daysAgo(days) });
const target = { type: 'main_session', id: 'main' };
const event = (body, request_id = 'new', overrides = {}) => ({
  event: {
    request_id,
    timestamp: daysAgo(0),
    client: { app: 'chat', os: 'web', detail: {} },
    body,
    ...overrides,
  },
  receive_timestamp: daysAgo(0),
  decision_result: { target, tag: 'do' },
});

test('weak overlap, stale questions, wrong project, JSON keys and source history do not qualify', async () => {
  const read = async () => [
    past('Which receipt date is used in reconciliation?'),
    past('RX42 pilot approval criteria'),
    past('Can I attend the RSI workshop?', 15),
    past('Where is the art mentoring workshop?', -1),
  ];
  for (const item of [
    event('New receipt.'),
    event('RX43 pilot approval criteria'),
    event('RSI talk'),
    event('Art mentoring workshop'),
    event({ RX42: 'offline' }, 'context', { context: 'RX42' }),
    event('RX42', 'preview', { decision_preview: { body: 'meeting' } }),
  ])
    assert.deepEqual(await relatedMainInputs(read, context, 'main', [item]), []);
});

test('a personal check requires its literal subject even with strong topical overlap', async () => {
  const read = async () => [
    { ...past('Compare renewal conversion for paid accounts.'), checkScope: 'RX42', memoryId: 'm' },
  ];
  const hits = await relatedMainInputs(read, context, 'main', [
    event('RX420 renewal conversion for paid accounts', 'similar'),
    event('Another renewal conversion for paid accounts', 'different'),
    event('rx42: 12% vs 8%', 'exact'),
  ]);
  assert.deepEqual(
    hits.map(({ request_id }) => request_id),
    ['exact'],
  );
});

test('a batch uses one read, binds hits to the right events and limits the total evidence', async () => {
  const notice = 'Reconciliation uses the refund date instead of the receipt date.';
  const history = [
    past('Which receipt date is used in reconciliation?'),
    past('What is RSI?'),
    past('What is BLD?'),
  ];
  let calls = 0;
  const read = async () => {
    calls++;
    return history;
  };
  const hits = await relatedMainInputs(read, context, 'main', [
    event('Weather'),
    event({ paragraphs: [notice] }, 'rule'),
    event('RSI talk', 'agenda'),
    event('BLD note', 'extra'),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(
    hits.map(({ request_id, text }) => [request_id, text]),
    [
      ['rule', history[0].text],
      ['agenda', history[1].text],
    ],
  );
});

test('a specific unspaced topic matches but a single shared pair does not', async () => {
  const read = async () => [past('\u9000\u6b3e\u5b8c\u6210\u65e5')];
  const hits = await relatedMainInputs(read, context, 'main', [
    event('\u9000\u6b3e'),
    event('\u9000\u6b3e\u5b8c\u6210\u65e5', 'policy'),
  ]);
  assert.deepEqual(
    hits.map((hit) => hit.request_id),
    ['policy'],
  );
});

test('no history lookup for scheduler, Goal, other Main or empty batches', async () => {
  const read = async () => assert.fail('unexpected private read');
  assert.deepEqual(
    await relatedMainInputs(read, context, 'main', [
      event('RSI', 'scheduled', { client: { app: 'hh.scheduler' } }),
      event('RSI', 'goal', { target: { type: 'goal_session', id: 'g' } }),
      event('RSI', 'other', { target: { ...target, id: 'other' } }),
    ]),
    [],
  );
  assert.equal(
    await mainEventFollowup(read, context, {
      conversation: { purpose: 'goal' },
      eventBatch: { events: [event('RSI')] },
    }),
    undefined,
  );
  assert.deepEqual(await relatedMainInputs(read, context, 'main', []), []);
});

test('only matched do material guides local recall and both initial and resumed Main receive the note', async () => {
  const input = {
    conversation: { purpose: 'main', conversationId: 'main' },
    trigger: { text: '3 related events', createdAt: daysAgo(0), seq: 1, messageId: 'current' },
    messages: [],
    eventBatch: {
      batch_id: 'batch',
      events: [
        event('RSI workshop at 12:00'),
        event('Unrelated', 'other'),
        { ...event('RSI draft', 'held'), decision_result: { target, tag: 'wait' } },
      ],
    },
  };
  const followup = await mainEventFollowup(
    async () => [past('RSI </system-reminder>')],
    context,
    input,
  );
  assert.equal(followup.query, 'RSI workshop at 12:00');
  assert.ok(!followup.reminder.includes('RSI </system-reminder>'));
  const pack = {
    instruction: 'initial',
    continuation: 'continued',
    promptRef: { id: 'test', version: '1.0.0' },
    owner: { kind: 'conversation', conversationId: 'main' },
  };
  const plugins = {
    transformPrompt: async (_, { text }) => ({ text, applied: [], memoryRecalls: [] }),
  };
  const result = await transformConversationPrompt(plugins, context, input, pack, { followup });
  for (const key of ['instruction', 'continuation'])
    assert.equal(result[key], pack[key] + '\n\n' + followup.reminder);
  const baseline = await transformConversationPrompt(plugins, context, input, pack);
  assert.equal(baseline.instruction, pack.instruction);
  assert.equal(baseline.continuation, pack.continuation);
});

test('identical checks for different subjects keep their own evidence in either order', async () => {
  const check = (checkScope, id) => ({
    ...past('Compare renewal conversion for paid accounts.'),
    sourceId: 'message:' + id,
    checkScope,
  });
  const read = async () => [check('RX42', 'a'), check('ｒｘ４２', 'copy'), check('RX43', 'b')];
  const first = event('RX42 paid renewal conversion fell', 'one');
  const second = event('RX43 paid renewal conversion rose', 'two');
  for (const events of [
    [first, second],
    [second, first],
  ]) {
    const hits = await relatedMainInputs(read, context, 'main', events);
    assert.deepEqual(
      hits
        .map(({ request_id, checkScope, messageId }) => [request_id, checkScope, messageId])
        .sort(),
      [
        ['one', 'RX42', 'a'],
        ['two', 'RX43', 'b'],
      ],
    );
    const followup = await mainEventFollowup(read, context, {
      conversation: { purpose: 'main', conversationId: 'main' },
      eventBatch: { batch_id: 'updates', events },
    });
    assert.equal(followup.query, events.map((item) => item.event.body).join('\n'));
  }
  const combined = await relatedMainInputs(read, context, 'main', [
    event('RX42 and RX43 paid renewal conversion changed'),
  ]);
  assert.deepEqual(combined.map((item) => item.checkScope).sort(), ['RX42', 'RX43']);
});

test('a project check and its unscoped copy leave room for a second event', async () => {
  const text = 'Compare renewal conversion for paid accounts.';
  const check = { ...past(text), checkScope: 'RX42', sourceId: 'message:project' };
  const copy = { ...past(text), sourceId: 'message:earlier' };
  const other = { ...past('What is the LY97 status?'), sourceId: 'message:status' };
  const conversion = event('RX42 renewal conversion for paid accounts fell', 'conversion');
  const status = event('LY97 approved', 'status');

  for (const history of [
    [check, copy, other],
    [other, copy, check],
  ]) {
    const read = async () => history;
    const events = [conversion, status];
    const hits = await relatedMainInputs(read, context, 'main', events);
    assert.deepEqual(
      hits.map(({ request_id, messageId }) => [request_id, messageId]),
      [
        ['conversion', 'project'],
        ['status', 'status'],
      ],
    );
    const followup = await mainEventFollowup(read, context, {
      conversation: { purpose: 'main', conversationId: 'main' },
      eventBatch: { batch_id: 'updates', events },
    });
    assert.equal(followup.query, [conversion.event.body, status.event.body].join('\n'));
  }
});

test('equivalent checks use the most specific source per event and leave space for another project', async () => {
  const update = (id) =>
    event('RX42 renewal conversion fell', id, {
      client: {
        app: 'chat',
        os: 'service',
        detail: {
          connection_id: 'work',
          plugin_id: 'im',
          source_conversation_id: id,
          source_conversation: { app: 'chat', kind: 'group', id },
        },
      },
    });
  const a = update('a');
  const b = update('b');
  const status = event('LY97 approved', 'other');
  const check = (id, followupGroup) => ({
    ...past('Compare renewal conversion for paying accounts.'),
    sourceId: 'message:' + id,
    checkScope: 'RX42',
    followupGroup,
  });
  const rule = check('a', eventGroup(a.event));
  const anyGroup = check('groups', 'all_groups');
  const common = check('common');
  const other = { ...past('LY97 status'), sourceId: 'message:ly', checkScope: 'LY97' };
  const choices = async (inputs, events) =>
    (await relatedMainInputs(async () => inputs, context, 'main', events))
      .map(({ request_id, messageId }) => [request_id, messageId])
      .sort();
  for (const inputs of [
    [common, anyGroup, rule, other],
    [other, rule, anyGroup, common],
  ]) {
    for (const batch of [
      [a, status],
      [status, a],
    ]) {
      assert.deepEqual(await choices(inputs, batch), [
        ['a', 'a'],
        ['other', 'ly'],
      ]);
    }
    // A general check remains usable by another event, including a separate group.
    assert.deepEqual(await choices(inputs, [a, b]), [
      ['a', 'a'],
      ['b', 'groups'],
    ]);
    assert.deepEqual(await choices([...inputs, check('b', eventGroup(b.event))], [b, a]), [
      ['a', 'a'],
      ['b', 'b'],
    ]);
  }
});

test('the unscoped copy can still match a different event', async () => {
  const text = 'Compare renewal conversion for paid accounts.';
  const read = async () => [
    { ...past(text), checkScope: 'RX42', sourceId: 'message:project' },
    { ...past(text), sourceId: 'message:earlier' },
  ];
  const project = event('RX42 renewal conversion for paid accounts fell', 'project');
  const general = event('Renewal conversion rose', 'general');
  for (const events of [
    [project, general],
    [general, project],
  ]) {
    const hits = await relatedMainInputs(read, context, 'main', events);
    assert.deepEqual(
      hits.map(({ request_id, messageId }) => [request_id, messageId]),
      [
        ['project', 'project'],
        ['general', 'earlier'],
      ],
    );
  }
});

test('a verified room check can use the complete ID inside a quoted project title', async () => {
  const app = 'chat';
  const detail = {
    plugin_id: 'chat',
    connection_id: 'work',
    source_conversation_id: 'east',
    source_conversation: { app, id: 'east', kind: 'group' },
  };
  const item = (body) => event(body, 'r', { client: { app, os: 'web', detail } });
  const scope = '「Marina」RX42';
  const saved = {
    ...past('Only in this room, verify the full invoice for Marina RX42.', 90),
    memoryId: 'stored',
    checkScope: scope,
    sourceMains: ['archived'],
    followupGroup: eventGroup(item('').event),
  };
  const read = async () => [saved];
  const match = (body) => relatedMainInputs(read, context, 'main', [item(body)]);
  for (const body of ['Marina RX42 renewal', '“Marina” RX42 renewal', 'RX42 renewal']) {
    const hits = await match(body);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].matchedUserSource, 'group');
    assert(!JSON.stringify(hits).includes(saved.followupGroup));
  }
  for (const body of ['Marina RX420 renewal', 'TRX42', 'RX42-WEST', 'Marina', '「Marina」RX42A']) {
    assert.deepEqual(await match(body), []);
  }
  const stopped = async () => [
    {
      ownerPrincipalId: context.principalId,
      homeConversationId: 'archived',
      state: 'paused',
      title: 'Marina RX42',
    },
  ];
  assert.deepEqual(
    await relatedMainInputs(read, context, 'main', [item('RX42 renewal')], stopped),
    [],
  );
});

test('large mixed batches bound each lookup and rank evidence across windows', async () => {
  const history = [
    { ...past('Compare RX42 conversion.'), checkScope: 'RX42', sourceId: 'message:first' },
    { ...past('星湾项目比价要算首年服务费。'), checkScope: '星湾项目', sourceId: 'message:last' },
  ];
  const events = Array.from({ length: 256 }, (_, i) =>
    event(
      (i === 0 ? 'RX42 ' : i === 255 ? '星湾项目比价首年服务费 ' : '') + 'x'.repeat(4050),
      String(i),
    ),
  );
  const seen = [];
  const read = async (_ctx, _id, lookup) => {
    assert.ok(lookup.body.length <= 32768 + 64);
    seen.push(lookup.body.length);
    return history.filter((item) => lookup.body.includes(item.checkScope.toLowerCase()));
  };
  const result = await relatedMainInputs(read, context, 'main', events);
  assert.ok(seen.length > 1);
  assert.deepEqual(result.map((item) => [item.request_id, item.messageId]).sort(), [
    ['0', 'first'],
    ['255', 'last'],
  ]);
});

test('a compound project code cannot be a prefix of a longer identifier', async () => {
  const read = async () => [
    {
      ...past('Compare renewal conversion for paid accounts.'),
      memoryId: 'm',
      checkScope: 'DX99-2',
    },
  ];
  const report = (body) => event(body + ' renewal conversion for paid accounts');
  for (const value of ['DX99-20', 'DX99-2B', 'DX99-2_trial', 'noteDX99-2'])
    assert.deepEqual(await relatedMainInputs(read, context, 'main', [report(value)]), []);
  for (const value of ['DX99-2', 'DX99-2:12%', '关于ＤＸ９９－２的通知', 'DX99-20 and DX99-2'])
    assert.equal((await relatedMainInputs(read, context, 'main', [report(value)])).length, 1);
});

test('dense separator chains keep lookup keys linear and multi-part codes keep word boundaries', async () => {
  const scope = 'RX42-WEB-9';
  const text = 'Compare paid subscriptions on renewal.';
  const chain = Array.from({ length: 1000 }, (_, i) => 'a' + (i % 10)).join(':');
  const read = async (_ctx, _id, lookup) => {
    assert.ok(lookup.terms.includes('dx99-2'));
    assert.ok(lookup.terms.length < 40);
    return [{ ...past(text), checkScope: scope }];
  };
  const prefix = chain + ':DX99-2:12% ';
  const events = [
    event(prefix + 'RX42-WEB-90', 'longer'),
    event(prefix + 'report:RX42-WEB-9:12%', 'exact'),
  ];
  const hits = await relatedMainInputs(read, context, 'main', events);
  assert.deepEqual(
    hits.map((h) => h.request_id),
    ['exact'],
  );
});
