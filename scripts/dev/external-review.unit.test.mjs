import assert from 'node:assert/strict';
import test from 'node:test';
import { requestReview } from './external-review.mjs';

const repo = 'org/repo';
const path = 'repos/org/repo/pulls/42';
const pool = ['CharlesCheung96', 'Xinyang-S', 'fan-pengcheng', 'doer20', 'a9ia', 'GenerousMan'];
const issue = (login, nameWithOwner = repo) => ({
  number: 12,
  repository: { nameWithOwner },
  author: login && { login },
});

function fixture({ pr = {}, issues = [], busy = [], events = [], hidden = [] } = {}) {
  const requests = [];
  const members = [...pool, 'reporter'].map((login) => ({ login, node_id: 'id-' + login }));
  const outsider = { login: 'contributor', node_id: 'outside' };
  async function api(url, body) {
    if (url === path)
      return {
        state: 'open',
        draft: false,
        user: { login: 'contributor' },
        author_association: 'FIRST_TIME_CONTRIBUTOR',
        requested_reviewers: [],
        requested_teams: [],
        ...pr,
      };
    if (url.includes('/collaborators?affiliation=all&'))
      return [...members.filter((user) => !hidden.includes(user.login)), outsider];
    if (url.includes('/collaborators?affiliation=outside&')) return [outsider];
    if (url.endsWith('/permission')) {
      const login = url.split('/').at(-2);
      const user = members.find((member) => member.login === login);
      return {
        user: user ?? { login },
        permission: user || login === outsider.login ? 'write' : 'read',
      };
    }
    if (url === 'graphql') {
      const nodes = body.variables.ids.map((id) => members.find((user) => user.node_id === id));
      assert.deepEqual(
        nodes.map((user) => user.login),
        pool,
      );
      return {
        data: {
          repository: { pullRequest: { closingIssuesReferences: { nodes: issues } } },
          nodes: nodes.map(({ login }) => ({
            login,
            status: { indicatesLimitedAvailability: busy.includes(login) },
          })),
        },
      };
    }
    if (url.includes('/issues/events?')) {
      const page = Number(new URL(url, 'https://api.github.com').searchParams.get('page'));
      return events.slice(100 * (page - 1), 100 * page);
    }
    if (url === path + '/requested_reviewers') {
      requests.push(body);
      return { requested_reviewers: body.reviewers.map((login) => ({ login })) };
    }
    assert.fail('Unexpected API call: ' + url);
  }
  return { requests, run: (preview) => requestReview(repo, 42, api, preview) };
}

test('a same-repository Member reporting a closing issue takes precedence over the pool', async () => {
  const { run, requests } = fixture({
    issues: [
      issue('a9ia', 'other/repo'),
      issue(null),
      issue('contributor'),
      issue('reporter'),
      issue('a9ia'),
    ],
  });
  assert.deepEqual(await run(), { reviewer: 'reporter', issue: 12 });
  assert.deepEqual(requests, [{ reviewers: ['reporter'] }]);
});

test('manual previews select the same reviewer without posting a request', async () => {
  const { run, requests } = fixture({ issues: [issue('reporter')] });
  assert.deepEqual(await run(true), { reviewer: 'reporter', issue: 12 });
  assert.deepEqual(requests, []);
});

test('private membership is respected for PR authors, issue authors and the rotation', async () => {
  const hidden = ['reporter', pool[0], pool[5]];
  const internal = fixture({ hidden, pr: { user: { login: 'reporter' } } });
  await internal.run();
  assert.deepEqual(internal.requests, []);
  const external = { hidden, pr: { user: { login: 'guest' } } };
  for (const login of ['reporter', pool[5]]) {
    const { run } = fixture({ ...external, issues: [issue('guest'), issue(login)] });
    assert.deepEqual(await run(), { reviewer: login, issue: 12 });
  }
  const { run } = fixture(external);
  assert.equal((await run()).reviewer, pool[0]);
});

test('round robin skips Busy users and accounts for earlier requests across pages', async () => {
  const events = Array(100).fill({ event: 'labeled' });
  for (const login of ['GenerousMan', 'a9ia', 'doer20', 'fan-pengcheng']) {
    events.push({ event: 'review_requested', requested_reviewer: { login } });
  }
  const { run, requests } = fixture({
    issues: [issue('contributor')],
    busy: ['CharlesCheung96'],
    events,
  });
  await run();
  assert.deepEqual(requests, [{ reviewers: ['Xinyang-S'] }]);
});

test('an unlinked outside collaborator gets one individual invitation', async () => {
  const { run, requests } = fixture({ pr: { author_association: 'COLLABORATOR' } });
  await run();
  assert.deepEqual(requests, [{ reviewers: [pool[0]] }]);
});

test('members, drafts, closed PRs and existing invitations stay untouched', async () => {
  for (const pr of [
    { author_association: 'MEMBER' },
    { author_association: 'OWNER' },
    { user: { login: 'reporter' }, author_association: 'CONTRIBUTOR' },
    { draft: true },
    { state: 'closed' },
    { requested_reviewers: [{ login: 'reviewer' }] },
    { requested_teams: [{ slug: 'maintainers' }] },
  ]) {
    const { run, requests } = fixture({ pr });
    await run();
    assert.deepEqual(requests, []);
  }
});

test('a single available reviewer remains eligible even after a recent request', async () => {
  const { run, requests } = fixture({
    busy: pool.slice(1),
    events: [{ event: 'review_requested', requested_reviewer: { login: pool[0] } }],
  });
  await run();
  assert.deepEqual(requests, [{ reviewers: [pool[0]] }]);
});

test('fail visibly instead of silently requesting an unavailable team', async () => {
  const { run, requests } = fixture({ busy: pool });
  await assert.rejects(run, /No available reviewers/);
  assert.deepEqual(requests, []);
  await assert.rejects(requestReview(repo, NaN), /Invalid pull request number/);
});
