import { pathToFileURL } from 'node:url';

const rotation = ['CharlesCheung96', 'Xinyang-S', 'fan-pengcheng', 'doer20', 'a9ia', 'GenerousMan'];

const reviewContext = `
  query ReviewContext($owner: String!, $name: String!, $number: Int!, $ids: [ID!]!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        closingIssuesReferences(first: 100) {
          nodes {
            number
            repository { nameWithOwner }
            author { login ... on User { status { indicatesLimitedAvailability } } }
          }
        }
      }
    }
    nodes(ids: $ids) { ... on User { login status { indicatesLimitedAvailability } } }
  }`;

async function github(path, body) {
  const response = await fetch('https://api.github.com/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + process.env.GH_TOKEN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || result.errors?.length) {
    throw Error(
      `GitHub ${path} (${response.status}): ${result.message ?? ''} ${JSON.stringify(result.errors ?? [])}`,
    );
  }
  return result;
}

async function* pages(api, path) {
  const separator = path.includes('?') ? '&' : '?';
  for (let page = 1; ; page++) {
    const rows = await api(`${path}${separator}per_page=100&page=${page}`);
    yield rows;
    if (rows.length < 100) return;
  }
}

async function collaborators(api, repo, affiliation) {
  const users = new Map();
  for await (const page of pages(api, repo + '/collaborators?affiliation=' + affiliation)) {
    for (const user of page) users.set(user.login, user.node_id);
  }
  return users;
}

// GitHub's round robin favors the least recently requested reviewer. Count direct
// requests too, even after a reviewer has responded or a PR has been closed.
async function rotate(api, repo, available) {
  if (!available.length) throw Error('No available reviewers in the rotation');
  if (available.length === 1) return available[0];
  const remaining = new Set(available);
  let scanned = 0;
  for await (const events of pages(api, repo + '/issues/events')) {
    for (const event of events) {
      if (event.event === 'review_requested') remaining.delete(event.requested_reviewer?.login);
      if (remaining.size === 1) return [...remaining][0];
    }
    // Bound history lookups when a new team member has never been requested.
    if (++scanned === 5) break;
  }
  return [...remaining][0];
}

export async function requestReview(repository, number, api = github, preview = false) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('Invalid pull request number');
  const repo = 'repos/' + repository;
  const path = repo + '/pulls/' + number;
  const pr = await api(path);
  if (
    pr.state !== 'open' ||
    pr.draft ||
    ['MEMBER', 'OWNER'].includes(pr.author_association) ||
    pr.requested_reviewers.length ||
    pr.requested_teams.length
  )
    return;

  // Private org membership can be hidden in author_association. All org members
  // have base access here. Outside collaborators still count as external.
  const [members, outside] = await Promise.all([
    collaborators(api, repo, 'all'),
    collaborators(api, repo, 'outside'),
  ]);
  for (const login of outside.keys()) members.delete(login);
  if (members.has(pr.user.login)) return;

  const [owner, name] = repository.split('/');
  const ids = rotation.map((login) => members.get(login)).filter(Boolean);
  const { data } = await api('graphql', {
    query: reviewContext,
    variables: { owner, name, number, ids },
  });
  const available = (user) =>
    user && members.has(user.login) && !user.status?.indicatesLimitedAvailability;
  const issue = data.repository.pullRequest.closingIssuesReferences.nodes.find(
    (item) => item.repository.nameWithOwner === repository && available(item.author),
  );
  const reviewer =
    issue?.author.login ??
    (await rotate(
      api,
      repo,
      data.nodes.filter(available).map((user) => user.login),
    ));
  if (preview) return { reviewer, issue: issue?.number };
  const { requested_reviewers } = await api(path + '/requested_reviewers', {
    reviewers: [reviewer],
  });
  if (!requested_reviewers.some((user) => user.login === reviewer))
    throw Error('GitHub did not confirm the review request');
  return { reviewer, issue: issue?.number };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, PR_NUMBER } = process.env;
  const preview = process.env.PREVIEW === 'true';
  const result = await requestReview(GITHUB_REPOSITORY, Number(PR_NUMBER), github, preview);
  if (result) {
    const reason = result.issue ? 'issue #' + result.issue : 'round robin';
    console.log(
      `PR #${PR_NUMBER}: ${preview ? 'would request' : 'requested'} @${result.reviewer} (${reason})`,
    );
  } else {
    console.log(`PR #${PR_NUMBER}: no review request needed`);
  }
}
