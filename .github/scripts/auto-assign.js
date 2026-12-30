'use strict';

// Auto-assignment of PR authors and closed issues (see CONTRIBUTING.md, "Issues").
// Run by auto-assign.yml under `pull_request`: the PR body is untrusted data.
// Node 20+, no dependencies.

const { parseReferences } = require('./issue-gate.js');

const MARKER = '<!-- auto-assign-conflict -->';
const BOT_LOGIN = 'github-actions[bot]';
// The body is untrusted: bound how many issues one PR can touch.
const MAX_ISSUES = 20;

function isBot(user) {
  return user?.type === 'Bot' || /\[bot\]$/i.test(user?.login || '');
}

// This repo's issue numbers the PR closes (GitHub's closingIssuesReferences, as
// [{ number, repo }]) or names with `Refs` (parsed as the issue gate does), as
// [{ number, closes }]. Closed issues come first, so the cap never drops them for a `Refs`.
function linkedIssues(body, repo, closing) {
  const closes = closing
    .filter((c) => c.repo.toLowerCase() === repo.toLowerCase())
    .map((c) => c.number);
  return [...new Set([...closes, ...parseReferences(body, repo).refs])]
    .slice(0, MAX_ISSUES)
    .map((number) => ({ number, closes: closes.includes(number) }));
}

// issues: [{ number, closes, state, assignees: string[] }]. Only an issue the PR closes is
// assigned: `Refs` is partial work. Existing assignees are never replaced.
function planAssignments({ author, prAssignees, issues }) {
  const plan = { assignPr: prAssignees.length === 0, assign: [], conflicts: [] };
  const me = author.toLowerCase();
  for (const { number, closes, state, assignees } of issues) {
    if (state !== 'open') continue;
    if (assignees.length === 0) {
      if (closes) plan.assign.push(number);
    } else if (!assignees.some((a) => a.toLowerCase() === me)) {
      plan.conflicts.push({ number, assignees });
    }
  }
  return plan;
}

// Logins are in backticks so that the comment notifies nobody.
function conflictComment(author, conflicts) {
  if (conflicts.length === 0) return null;
  const lines = conflicts.map(
    (c) => `- #${c.number}: assigned to ${c.assignees.map((a) => `\`${a}\``).join(', ')}`,
  );
  return (
    `${MARKER}\n### Possible overlap\n\n` +
    `This pull request by \`${author}\` links issues that someone else is assigned to:\n\n` +
    `${lines.join('\n')}\n\n` +
    'Coordinate with them before continuing. Existing assignees are never replaced. ' +
    'This comment is removed on the next pull request edit after the overlap is resolved.'
  );
}

async function run({ github, context, core }) {
  const { owner, repo } = context.repo;
  const number = context.payload.pull_request.number;
  // Read the PR again: a queued run's event payload can be stale.
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  if (pr.state !== 'open') return;
  if (isBot(pr.user)) {
    core.notice('Skipped: bot-authored pull request.');
    return;
  }
  const author = pr.user.login;

  const q = await github.graphql(
    `query($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          closingIssuesReferences(first: 100) {
            nodes { number repository { nameWithOwner } }
          }
        }
      }
    }`,
    { owner, repo, number },
  );
  const closing = q.repository.pullRequest.closingIssuesReferences.nodes.map((n) => ({
    number: n.number,
    repo: n.repository.nameWithOwner,
  }));

  const issues = [];
  for (const { number: n, closes } of linkedIssues(pr.body, `${owner}/${repo}`, closing)) {
    try {
      const { data } = await github.rest.issues.get({ owner, repo, issue_number: n });
      if (data.pull_request) continue;
      issues.push({ number: n, closes, state: data.state, assignees: data.assignees.map((a) => a.login) });
    } catch (e) {
      // 404 not found, 410 deleted issue.
      if (e.status !== 404 && e.status !== 410) throw e;
    }
  }

  const plan = planAssignments({
    author,
    prAssignees: pr.assignees.map((a) => a.login),
    issues,
  });
  for (const n of [...(plan.assignPr ? [number] : []), ...plan.assign]) {
    const { data } = await github.rest.issues.addAssignees({
      owner,
      repo,
      issue_number: n,
      assignees: [author],
    });
    // GitHub silently ignores users it cannot assign (e.g. some fork authors).
    if (!data.assignees.some((a) => a.login.toLowerCase() === author.toLowerCase()))
      core.warning(`GitHub could not assign \`${author}\` to #${n}.`);
  }

  // One comment, recognised by bot author and leading marker, so that a user cannot
  // spoof it and other bot comments that quote the marker are left alone.
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: number,
    per_page: 100,
  });
  const [existing, ...duplicates] = comments.filter(
    (c) => c.user?.login === BOT_LOGIN && c.body?.startsWith(MARKER),
  );
  const body = conflictComment(author, plan.conflicts);
  if (body && !existing) {
    await github.rest.issues.createComment({ owner, repo, issue_number: number, body });
  } else if (body && existing.body !== body) {
    await github.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body });
  }
  for (const c of body ? duplicates : existing ? [existing, ...duplicates] : []) {
    await github.rest.issues.deleteComment({ owner, repo, comment_id: c.id });
  }
}

module.exports = {
  MARKER,
  MAX_ISSUES,
  isBot,
  linkedIssues,
  planAssignments,
  conflictComment,
  run,
};
