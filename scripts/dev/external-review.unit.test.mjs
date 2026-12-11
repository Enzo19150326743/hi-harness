import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(
  readFileSync(new URL('../../.github/workflows/external-review.yml', import.meta.url), 'utf8'),
);

// Run the workflow's query and routing against local GitHub responses.
function request(overrides) {
  const pr = {
    state: 'open',
    draft: false,
    author_association: 'CONTRIBUTOR',
    user: { id: 1 },
    requested_reviewers: [],
    requested_teams: [],
    ...overrides,
  };
  const github = `
    gh() {
      case "$*" in
        *'/pulls/42/requested_reviewers'*) echo "$*" ;;
        *'/pulls/42 '*) jq -r "\${!#}" <<< "$PR" ;;
        *'affiliation=all'*) printf '11\\n22\\n' ;;
        *'affiliation=outside'*) echo 22 ;;
        *) exit 1 ;;
      esac
    }
  `;
  return execFileSync(
    'bash',
    ['-eo', 'pipefail', '-c', github + workflow.jobs.review.steps[0].run],
    {
      env: {
        PATH: process.env.PATH,
        GITHUB_REPOSITORY: 'org/repo',
        PR_NUMBER: '42',
        PR: JSON.stringify(pr),
      },
      encoding: 'utf8',
    },
  ).trim();
}

test('only unassigned external PRs receive a team review request', () => {
  const expected =
    /POST repos\/org\/repo\/pulls\/42\/requested_reviewers .*team_reviewers\[\]=code-review$/;
  assert.match(request({}), expected);
  assert.match(request({ author_association: 'FIRST_TIMER' }), expected);
  assert.match(request({ author_association: 'COLLABORATOR', user: { id: 22 } }), expected);
  assert.equal(request({ author_association: 'MEMBER' }), '');
  assert.equal(request({ author_association: 'OWNER' }), '');
  assert.equal(request({ user: { id: 11 } }), '');
  assert.equal(request({ draft: true }), '');
  assert.equal(request({ state: 'closed' }), '');
  assert.equal(request({ requested_reviewers: [{ login: 'reviewer' }] }), '');
  assert.equal(request({ requested_teams: [{ slug: 'maintainers' }] }), '');
});
