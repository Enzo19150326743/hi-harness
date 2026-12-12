import assert from 'node:assert/strict';
import test from 'node:test';
import { sidechatTitleGenerator } from '../../packages/conversations/dist/sidechat-title.js';

const context = {
  principalId: 'user',
  scope: { tenantId: 'team', accountId: 'account', agentId: 'agent' },
};
const opening = {
  conversationId: 'chat',
  profileId: 'opening-pi',
  model: { id: 'first-turn' },
  user: 'Diagnose a slow build',
};
const savedId = '6cc59089-8346-405d-b658-8330fc0df377';

for (const [name, preference, catalog, expected] of [
  ['first turn', null, [], opening.model],
  [
    'native override',
    { profileId: 'opening-pi', model: 'quick', provider: 'local' },
    [],
    { id: 'quick', provider: 'local' },
  ],
  [
    'saved configuration',
    { configurationId: savedId, model: 'small' },
    [{ id: 'small', configurationId: savedId, provider: 'saved-route' }],
    { id: 'small', configurationId: savedId, provider: 'saved-route' },
  ],
  [
    'account provider',
    { accountProviderId: 'account', model: 'small' },
    [{ id: 'small', accountProviderId: 'account', provider: 'account-route' }],
    { id: 'small', accountProviderId: 'account', provider: 'account-route' },
  ],
]) {
  test('title uses the opening harness with ' + name, async () => {
    const generate = sidechatTitleGenerator({
      sidechatTitleModel: async (owner) => {
        assert.equal(owner, context);
        return preference;
      },
      runtimes: {
        models: async (_owner, profileId) => {
          assert.equal(profileId, opening.profileId);
          return catalog;
        },
        completeSidechatTitle: async (owner, profileId, input) => {
          assert.equal(owner, context);
          assert.equal(profileId, opening.profileId);
          assert.deepEqual(input.model, expected);
          assert.equal(input.conversationId, opening.conversationId);
          assert.ok(input.prompt.includes(opening.user));
          return 'Build latency';
        },
      },
    });
    assert.equal(await generate(context, opening, new AbortController().signal), 'Build latency');
  });
}
test('a model available only on another harness cannot redirect the opening message there', async () => {
  const generate = sidechatTitleGenerator({
    sidechatTitleModel: async () => ({ profileId: 'other', model: 'other-model' }),
    runtimes: {
      models: async () => [],
      completeSidechatTitle: () => assert.fail('unexpected inference'),
    },
  });
  assert.equal(await generate(context, opening, new AbortController().signal), undefined);
});
