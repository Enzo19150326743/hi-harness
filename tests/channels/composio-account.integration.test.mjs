import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createChannelHost } from '../../packages/channel-host/dist/index.js';
import { writePrivateTextFile } from '../../packages/fs/dist/index.js';
import { createSourceToolService } from '../../packages/tools/dist/index.js';
import { channelPlugin } from '../../plugins/channels/composio/dist/index.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

test('connection discovery shows GitHub logins or a generic account label', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-composio-accounts-'));
  const storage = await openSqliteStorage({ dataRoot: root });
  const context = {
    principalId: 'user',
    scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
    requestId: 'test',
    traceId: 'test',
  };
  const owner = createHash('sha256')
    .update(JSON.stringify(['t', 'a', 'user']))
    .digest('hex');
  const directory = join(root, 'channels', 'composio', owner);
  await writePrivateTextFile(
    join(directory, 'project.json'),
    JSON.stringify({ id: 'project', org: 'org', userKey: 'fixture-key' }),
  );

  const accounts = {
    ca_work: {
      toolkit: 'github',
      alias: 'github_work_connection',
      profile: { status: 200, data: { login: 'octocat', name: 'Display Name' } },
      label: '@octocat',
    },
    ca_missing: {
      toolkit: 'github',
      alias: null,
      profile: { status: 200, data: { name: 'Display Name' } },
      label: 'GitHub account',
    },
    ca_denied: {
      toolkit: 'github',
      alias: 'github_denied_connection',
      profile: { status: 403, data: { message: 'Forbidden' } },
      label: 'GitHub account',
    },
    ca_unavailable: {
      toolkit: 'github',
      alias: 'github_unavailable_connection',
      label: 'GitHub account',
    },
    ca_slack: { toolkit: 'slack', alias: 'Team workspace', label: 'Team workspace' },
  };
  const profileRequests = [];
  const triggerRequests = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://backend.composio.dev');
    const path = url.pathname;
    if (path === '/api/v3.1/toolkits/categories') return Response.json({ items: [] });
    if (path.startsWith('/api/v3.1/toolkits/')) {
      const slug = path.split('/').at(-1);
      return Response.json({ slug, name: slug === 'github' ? 'GitHub' : 'Slack', meta: {} });
    }
    if (path.startsWith('/api/v3.1/connected_accounts/')) {
      const id = path.split('/').at(-1);
      const { toolkit, alias } = accounts[id];
      return Response.json({
        id,
        alias,
        word_id: 'internal_' + id,
        status: 'ACTIVE',
        status_reason: null,
        toolkit: { slug: toolkit },
        auth_config: {
          id: 'ac_fixture',
          auth_scheme: 'OAUTH2',
          is_composio_managed: true,
          is_disabled: false,
        },
        is_disabled: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      });
    }
    if (path === '/api/v3.1/trigger_instances/active') {
      triggerRequests.push(url.searchParams.get('connected_account_ids'));
      return Response.json({ items: [], total_pages: 0 });
    }
    assert.equal(path, '/api/v3.1/tools/execute/proxy');
    assert.equal(request.method, 'POST');
    const { endpoint, method, connected_account_id, user_id } = await request.json();
    profileRequests.push({ endpoint, method, connected_account_id, user_id });
    const profile = accounts[connected_account_id].profile;
    return profile
      ? Response.json(profile)
      : Response.json({ message: 'Unavailable' }, { status: 503 });
  });

  const deployment = await channelPlugin.configure({}, { dataDirectory: root });
  const host = createChannelHost({ storage, channels: [], deployments: [deployment] });
  t.after(async () => {
    await host.close();
    await storage.close();
    await rm(root, { recursive: true, force: true });
  });

  const expectedLabels = {};
  const expectedRequests = [];
  for (const [account, { toolkit, label }] of Object.entries(accounts)) {
    const { connectionId } = await host.add(context, 'composio', toolkit);
    await writePrivateTextFile(
      join(directory, 'accounts', connectionId + '.json'),
      JSON.stringify({ project: 'project', account }),
    );
    assert.equal((await host.connect(context, connectionId)).state, 'connected');
    expectedLabels[connectionId] = label;
    if (toolkit === 'github') {
      expectedRequests.push({
        endpoint: 'https://api.github.com/user',
        method: 'GET',
        connected_account_id: account,
        user_id: 'hh-' + connectionId,
      });
    }
  }

  const sourceTools = createSourceToolService({}, host);
  const result = await sourceTools.invoke(context, {
    callId: 'check-account-labels',
    name: 'connections_discover',
    input: { kind: 'connections' },
  });
  assert.equal(result.isError, false);
  assert.deepEqual(
    Object.fromEntries(
      result.output.items.map(({ connectionId, account }) => [connectionId, account]),
    ),
    expectedLabels,
  );
  assert.deepEqual(profileRequests, expectedRequests);
  assert.deepEqual(triggerRequests, Object.keys(accounts));
});
