'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MARKER,
  MAX_ISSUES,
  isBot,
  linkedIssues,
  planAssignments,
  conflictComment,
  run,
} = require('./auto-assign.js');

const REPO = 'Zer0-Knowledge-Hack/capipay';
const BOT = 'github-actions[bot]';
const cl = (...nums) => nums.map((number) => ({ number, repo: REPO }));
const open = (number, assignees = [], closes = true) => ({ number, state: 'open', assignees, closes });
const linked = (closes, refs) => [
  ...closes.map((number) => ({ number, closes: true })),
  ...refs.map((number) => ({ number, closes: false })),
];

test('linked issues: closing references and Refs, deduplicated', () => {
  assert.deepEqual(linkedIssues('Refs #2\nRefs #1', REPO, cl(1, 3)), linked([1, 3], [2]));
});

test('linked issues: Refs inside code and HTML comments are ignored, as in the issue gate', () => {
  const body = '<!-- Refs #1 -->\n```\nRefs #2\n```\n`Refs #3`\nRefs #4';
  assert.deepEqual(linkedIssues(body, REPO, []), linked([], [4]));
});

test('linked issues: other repositories are ignored', () => {
  const body = `Refs other/repo#5\nRefs ${REPO}#6`;
  const closing = [{ number: 7, repo: 'other/repo' }, ...cl(8)];
  assert.deepEqual(linkedIssues(body, REPO, closing), linked([8], [6]));
});

test('linked issues: an empty body is fine and the number of issues is capped', () => {
  assert.deepEqual(linkedIssues(null, REPO, []), []);
  const body = Array.from({ length: MAX_ISSUES + 5 }, (_, i) => `Refs #${i + 1}`).join('\n');
  assert.equal(linkedIssues(body, REPO, []).length, MAX_ISSUES);
});

test('bot authors are detected by type or login suffix', () => {
  assert.equal(isBot({ login: 'dependabot[bot]', type: 'Bot' }), true);
  assert.equal(isBot({ login: 'renovate[bot]' }), true);
  assert.equal(isBot({ login: 'some-app', type: 'Bot' }), true);
  assert.equal(isBot({ login: 'ana', type: 'User' }), false);
});

test('plan: assigns the PR and the unassigned open issues it closes', () => {
  const p = planAssignments({ author: 'ana', prAssignees: [], issues: [open(1), open(2)] });
  assert.deepEqual(p, { assignPr: true, assign: [1, 2], conflicts: [] });
});

test('plan: a referenced issue is never assigned, but an overlap is still flagged', () => {
  const p = planAssignments({
    author: 'ana',
    prAssignees: [],
    issues: [open(1, [], false), open(2, ['bob'], false)],
  });
  assert.deepEqual(p, {
    assignPr: true,
    assign: [],
    conflicts: [{ number: 2, assignees: ['bob'] }],
  });
});

test('plan: existing assignees are never replaced; someone else is a conflict', () => {
  const p = planAssignments({
    author: 'ana',
    prAssignees: ['bob'],
    issues: [open(1, ['bob']), open(2, ['Ana', 'bob']), open(3)],
  });
  assert.deepEqual(p, {
    assignPr: false,
    assign: [3],
    conflicts: [{ number: 1, assignees: ['bob'] }],
  });
});

test('plan: closed issues are neither assigned nor flagged', () => {
  const p = planAssignments({
    author: 'ana',
    prAssignees: [],
    issues: [
      { number: 1, state: 'closed', assignees: [] },
      { number: 2, state: 'closed', assignees: ['bob'] },
    ],
  });
  assert.deepEqual(p.assign, []);
  assert.deepEqual(p.conflicts, []);
});

test('conflict comment: lists issues without mentioning anyone, or is null', () => {
  assert.equal(conflictComment('ana', []), null);
  const body = conflictComment('ana', [{ number: 4, assignees: ['bob', 'eve'] }]);
  assert.ok(body.startsWith(MARKER));
  assert.match(body, /#4: assigned to `bob`, `eve`/);
  assert.doesNotMatch(body, /@/);
});

// In-memory GitHub. `issues` maps number -> { state, assignees, pull_request } (missing = 404).
function fake({
  pr = {},
  issues = {},
  closing = [],
  comments = [],
  unassignable = [],
  errors = {},
} = {}) {
  const calls = [];
  const notes = [];
  const data = {
    number: 99,
    state: 'open',
    body: '',
    user: { login: 'ana', type: 'User' },
    assignees: [],
    ...pr,
  };
  const listComments = () => {};
  const github = {
    graphql: async () => ({
      repository: {
        pullRequest: {
          closingIssuesReferences: {
            nodes: closing.map((c) => ({
              number: c.number,
              repository: { nameWithOwner: c.repo },
            })),
          },
        },
      },
    }),
    // Comments arrive in pages of one: only paginate() sees all of them.
    paginate: async (method) => {
      assert.equal(method, listComments);
      return comments;
    },
    rest: {
      pulls: { get: async () => ({ data }) },
      issues: {
        listComments,
        get: async ({ issue_number }) => {
          if (errors[issue_number]) throw { status: errors[issue_number] };
          const i = issues[issue_number];
          if (!i) throw { status: 404 };
          return {
            data: {
              state: i.state || 'open',
              pull_request: i.pull_request,
              assignees: (i.assignees || []).map((login) => ({ login })),
            },
          };
        },
        addAssignees: async ({ issue_number, assignees }) => {
          calls.push(['assign', issue_number, ...assignees]);
          const added = assignees.filter((a) => !unassignable.includes(a));
          return { data: { assignees: added.map((login) => ({ login })) } };
        },
        createComment: async ({ body }) => calls.push(['create', body]),
        updateComment: async ({ comment_id, body }) => calls.push(['update', comment_id, body]),
        deleteComment: async ({ comment_id }) => calls.push(['delete', comment_id]),
      },
    },
  };
  const context = {
    repo: { owner: 'Zer0-Knowledge-Hack', repo: 'capipay' },
    payload: { pull_request: { number: 99 } },
  };
  const core = { notice: (m) => notes.push(m), warning: (m) => notes.push(m) };
  return { args: { github, context, core }, calls, notes };
}

const comment = (id, login, body = `${MARKER}\nold`) => ({ id, user: { login }, body });

test('run: assigns the author to the PR and to the closed issues, not the referenced ones', async () => {
  const f = fake({ pr: { body: 'Refs #2' }, closing: cl(1), issues: { 1: {}, 2: {} } });
  await run(f.args);
  assert.deepEqual(f.calls, [
    ['assign', 99, 'ana'],
    ['assign', 1, 'ana'],
  ]);
});

test('run: a bot-authored PR is skipped entirely', async () => {
  const f = fake({
    pr: { body: 'Refs #1', user: { login: 'dependabot[bot]', type: 'Bot' } },
    issues: { 1: {} },
  });
  await run(f.args);
  assert.deepEqual(f.calls, []);
});

test('run: a closed PR is skipped', async () => {
  const f = fake({ pr: { state: 'closed', body: 'Refs #1' }, issues: { 1: {} } });
  await run(f.args);
  assert.deepEqual(f.calls, []);
});

test('run: PR numbers, missing and deleted issues are ignored', async () => {
  const f = fake({
    pr: { body: 'Refs #1\nRefs #2\nRefs #3', assignees: [{ login: 'ana' }] },
    issues: { 1: { pull_request: {} } },
    errors: { 3: 410 },
  });
  await run(f.args);
  assert.deepEqual(f.calls, []);
});

test('run: an unexpected API error fails the job', async () => {
  const f = fake({ pr: { body: 'Refs #1' }, errors: { 1: 500 } });
  await assert.rejects(run(f.args));
});

test('run: an author GitHub will not assign produces a warning', async () => {
  const f = fake({ closing: cl(1), issues: { 1: {} }, unassignable: ['ana'] });
  await run(f.args);
  assert.match(f.notes.join('\n'), /could not assign `ana` to #1/i);
});

test('run: a conflict creates one comment', async () => {
  const f = fake({
    pr: { body: 'Refs #1', assignees: [{ login: 'ana' }] },
    issues: { 1: { assignees: ['bob'] } },
  });
  await run(f.args);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][0], 'create');
});

test('run: the bot comment is updated, and duplicates removed', async () => {
  const f = fake({
    pr: { body: 'Refs #1', assignees: [{ login: 'ana' }] },
    issues: { 1: { assignees: ['bob'] } },
    comments: [comment(5, 'eve', 'hi'), comment(6, BOT), comment(7, BOT)],
  });
  await run(f.args);
  assert.deepEqual(
    f.calls.map((c) => c.slice(0, 2)),
    [
      ['update', 6],
      ['delete', 7],
    ],
  );
});

test('run: an unchanged comment is left alone', async () => {
  const body = conflictComment('ana', [{ number: 1, assignees: ['bob'] }]);
  const f = fake({
    pr: { body: 'Refs #1', assignees: [{ login: 'ana' }] },
    issues: { 1: { assignees: ['bob'] } },
    comments: [comment(6, BOT, body)],
  });
  await run(f.args);
  assert.deepEqual(f.calls, []);
});

test('run: the comment is deleted once resolved, even with no linked issues left', async () => {
  const f = fake({ pr: { assignees: [{ login: 'ana' }] }, comments: [comment(6, BOT)] });
  await run(f.args);
  assert.deepEqual(f.calls, [['delete', 6]]);
});

test('run: spoofed markers and other bot comments are never touched', async () => {
  const f = fake({
    pr: { assignees: [{ login: 'ana' }] },
    comments: [comment(5, 'eve'), comment(8, BOT, `quoted issue text ${MARKER}`)],
  });
  await run(f.args);
  assert.deepEqual(f.calls, []);
});
