import assert from 'node:assert/strict';
import test from 'node:test';
import {
  folderPaths,
  groupByFolder,
  folderLabel,
  matchesProject,
} from '../dist/features/chat/sidechat-folders.js';
import {
  canStart,
  lastSidechatUpdate,
  sidechatMatcher,
  projectFor,
  projectsFor,
  sendFirstTurn,
  sidechatGroup,
  sidechatKind,
  sidechatProfiles,
  sidechatSource,
} from '../dist/features/chat/sidechats.js';

test('workers keep their actual source, project and lifecycle across mixed harnesses', () => {
  const a = {
    conversationId: 'one-id',
    title: 'Daily report',
    profileId: 'p',
    repo: 'mobile',
    status: 'running',
    autoSettled: true,
  };
  const b = {
    ...a,
    conversationId: 'two-id',
    profileId: 'q',
    repo: 'web',
    sourceLabel: 'OpenCode',
    status: 'done',
  };
  const ws = {
    folders: [{ id: 'f', name: 'mobile' }],
    sessions: [a, b],
    sources: [{ profileId: 'p', kind: 'codex' }],
  };
  const projects = projectsFor(ws);
  assert.equal(projectFor(a, projects).id, 'f');
  assert.equal(projectFor(b, projects).virtual, true);
  assert.equal(sidechatSource(a, ws), 'Codex');
  assert.equal(sidechatKind(a, ws), 'codex');
  assert.equal(sidechatKind({ ...a, runtimeKind: 'opencode' }, ws), 'opencode');
  assert.equal(sidechatSource(b, ws), 'OpenCode');
  assert.equal(sidechatGroup(a), 'working');
  assert.equal(sidechatGroup(b), 'settled');
  assert.equal(sidechatGroup({ ...a, status: 'attention' }), 'active');
  assert.equal(sidechatGroup({ ...a, external: true }), 'external');
  assert.equal(sidechatGroup({ ...a, archived: true }), 'archived');
  assert.deepEqual(sidechatMatcher(ws.sessions)('Daily report'), []);
  assert.deepEqual(sidechatMatcher(ws.sessions)('Daily report · two-id'), [b]);
  assert.deepEqual(sidechatMatcher([a])('Daily report'), [a]);
  const p = { profileId: 'p', kind: 'codex', availability: 'ready' };
  assert.deepEqual(sidechatProfiles([p, { ...p, profileId: 'other' }], ws.sources), [p]);
  assert.equal(canStart({ ...p, availability: 'unavailable' }), false);
  assert.equal(canStart({ ...p, kind: 'openclaw' }), false);
  assert.equal(canStart(p), true);
});

test('first send uses the chosen harness, model and real project, and retries reuse both request IDs', async () => {
  const log = [];
  const client = {
    async createHistoryDraft(profileId, id) {
      log.push(['create', profileId, id]);
      return { purpose: 'history', conversationId: 'actual', profileId };
    },
    async selectRuntime(id, input) {
      log.push(['model', id, input]);
    },
    async manageSidechats(input) {
      log.push([input.action, input]);
    },
    async send(id, text, messageId) {
      log.push(['send', id, text, messageId]);
      if (log.length === 5) throw new Error('lost receipt');
    },
  };
  const input = {
    clientConversationId: 'draft',
    clientMessageId: 'msg',
    profileId: 'opencode',
    model: { id: 'mini', provider: 'provider' },
    project: { id: 'folder' },
    text: 'Plan\na release',
  };
  await assert.rejects(
    sendFirstTurn(client, input, () => true),
    /lost receipt/,
  );
  assert.deepEqual(await sendFirstTurn(client, input, () => true), {
    conversationId: 'actual',
    title: 'Plan a release',
  });
  assert.deepEqual(log.slice(0, 5), log.slice(5));
  assert.deepEqual(log[0], ['create', 'opencode', 'draft']);
  assert.deepEqual(log[1], ['model', 'actual', { profileId: 'opencode', model: input.model }]);
  assert.equal(log[3][1].folderId, 'folder');
  assert.deepEqual(log[4], ['send', 'actual', input.text, 'msg']);
  log.length = 0;
  await sendFirstTurn(client, { ...input, project: { id: 'repo:x', virtual: true } }, () => true);
  assert.equal(
    log.some(([name]) => name === 'move'),
    false,
  );
  log.length = 0;
  await sendFirstTurn(client, input, () => false);
  assert.deepEqual(
    log.map((row) => row[0]),
    ['create'],
  );
  log.length = 0;
  await sendFirstTurn(
    {
      ...client,
      async createHistoryDraft(profileId) {
        return {
          profileId,
          purpose: 'history',
          conversationId: 'actual',
          messages: [{ role: 'user' }],
        };
      },
    },
    input,
    () => true,
  );
  assert.deepEqual(log, [['send', 'actual', input.text, 'msg']]);
});

test('only completed side chat tools invalidate the index, once per run and call', () => {
  const event = { type: 'tool_completed', name: 'sidechat_dispatch', failed: false, callId: '1' };
  const row = { runId: 'abc', event };
  assert.equal(lastSidechatUpdate([row]), 'abc/1');
  assert.equal(lastSidechatUpdate([row, { ...row, event: { type: 'text' } }]), 'abc/1');
  assert.equal(
    lastSidechatUpdate([{ ...row, event: { ...event, name: 'mcp__hh__sidechat_list' } }]),
    'abc/1',
  );
  assert.equal(lastSidechatUpdate([{ ...row, event: { ...event, failed: true } }]), undefined);
  assert.equal(lastSidechatUpdate([{ ...row, event: { ...event, name: 'other' } }]), undefined);
});

test('folder trees keep mixed workers and archives under their actual parents across moves', () => {
  const top = { id: 't', name: 'Design', parentId: null };
  const nested = { id: 'n', name: 'Drafts', parentId: 't' };
  const other = { id: 'o', name: 'Drafts', parentId: null };
  const paths = folderPaths([nested, other, top]);
  const a = { conversationId: 'a', folderId: 'n', runtimeKind: 'pi', repo: 'Drafts' };
  const b = { ...a, conversationId: 'b', runtimeKind: 'codex' };
  const root = { ...a, conversationId: 'free', folderId: null, repo: 'mobile' };
  assert.equal(folderLabel(paths, 'n'), 'Design / Drafts');
  assert.equal(matchesProject(a, other, paths), false);
  const grouped = groupByFolder(paths, [a, b, root], undefined, true);
  assert.deepEqual(grouped.items, [root]);
  assert.equal(grouped.children[0].count, 2);
  assert.deepEqual(grouped.children[0].children[0].items, [a, b]);
  assert.equal(grouped.children[1].count, 0);
  assert.deepEqual(groupByFolder(paths, [a, b], top, true).children[0].items, [a, b]);
  const moved = { ...a, folderId: 'o', archived: true };
  assert.deepEqual(
    groupByFolder(paths, [moved], undefined, false).children.map((f) => f.folder.id),
    ['o'],
  );
  assert.equal(groupByFolder(paths, [moved], top, false).count, 0);
  assert.deepEqual(
    groupByFolder(paths, [{ ...moved, archived: false }], other, true).items.map(
      (i) => i.conversationId,
    ),
    ['a'],
  );
  assert.equal(
    groupByFolder(paths, [root], { id: 'repo:mobile', name: 'mobile', virtual: true }, true)
      .children.length,
    0,
  );
  assert.deepEqual(
    groupByFolder(paths, [{ ...a, folderId: 'deleted' }], undefined, false).items.map(
      (i) => i.conversationId,
    ),
    ['a'],
  );
});
