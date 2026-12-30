'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planOf, run, checkPage } = require('./deploy.js');

const plan = (...targets) => ({
  landing: targets.includes('landing'),
  api: targets.includes('api'),
  api_gateway: targets.includes('api_gateway'),
  checkout: targets.includes('checkout'),
  checkout_gateway: targets.includes('checkout_gateway'),
  merchant: targets.includes('merchant'),
  merchant_gateway: targets.includes('merchant_gateway'),
});

test('only what changed is deployed', () => {
  assert.deepEqual(planOf(['apps/landing/src/App.tsx']), plan('landing'));
  assert.deepEqual(planOf(['apps/checkout/src/App.tsx']), plan('checkout'));
  assert.deepEqual(planOf(['apps/merchant/src/App.tsx']), plan('merchant'));
  assert.deepEqual(planOf(['apps/api/src/index.ts', 'apps/api/migrations/0017_a.sql']), plan('api'));
  assert.deepEqual(planOf(['docs/product-definition.md', '.github/workflows/deploy.yml']), plan());
  assert.deepEqual(planOf(['apps/landing-old/a.ts', 'docs/apps/checkout/a.md']), plan());
  assert.deepEqual(planOf([]), plan());
});

test('a change in what the API, the checkout and the merchant app share deploys them, not the landing', () => {
  for (const file of ['packages/domain/src/money.ts', 'bun.lock', 'package.json']) {
    assert.deepEqual(planOf([file]), plan('api', 'checkout', 'merchant'), file);
  }
});

test('the address of an app is deployed only when it changes', () => {
  assert.deepEqual(planOf(['apps/api/gateway/wrangler.jsonc']), plan('api', 'api_gateway'));
  assert.deepEqual(planOf(['apps/checkout/gateway/public/_worker.js']), plan('checkout', 'checkout_gateway'));
  assert.deepEqual(planOf(['apps/merchant/gateway/public/_worker.js']), plan('merchant', 'merchant_gateway'));
});

const HEAD = 'head';
/** Runs the plan with a fake GitHub and git. `last` is the commit of the last deployment that went well. */
async function runWith({ event = 'push', app, last = 'last', files = [], ancestor = true } = {}) {
  const out = {};
  const failed = [];
  const asked = [];
  const calls = [];
  await run({
    context: { eventName: event, sha: HEAD, repo: { owner: 'o', repo: 'r' }, payload: { inputs: app && { app } } },
    core: { setOutput: (k, v) => (out[k] = v), setFailed: (m) => failed.push(m), info() {} },
    github: {
      rest: { actions: { listWorkflowRuns: async (q) => (asked.push(q), { data: { workflow_runs: last ? [{ head_sha: last }] : [] } }) } },
    },
    exec: {
      getExecOutput: async (cmd, args) => {
        calls.push([cmd, ...args].join(' '));
        if (args[0] === 'merge-base') return { exitCode: ancestor ? 0 : 1, stdout: '' };
        return { exitCode: 0, stdout: files.map((f) => `${f}\0`).join('') };
      },
    },
  });
  return { out, failed, asked, calls };
}

test('compares with the last deployment that went well, so a skipped or failed one is not lost', async () => {
  const { out, asked, calls } = await runWith({ files: ['apps/checkout/src/ñ.ts'] });
  assert.deepEqual(out, plan('checkout'));
  assert.equal(asked[0].workflow_id, 'deploy.yml');
  assert.equal(asked[0].status, 'success');
  assert.equal(asked[0].branch, 'main');
  // A manual run may deploy a single app: it says nothing about the others.
  assert.equal(asked[0].event, 'push');
  assert.ok(calls.some((call) => call.endsWith(' last..head')), calls.join('\n'));
});

test('in a real repository, every commit since that deployment counts, even one that was reverted', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'test: change');
    return git('rev-parse', 'HEAD').trim();
  };
  const planBetween = async (last, sha) => {
    const out = {};
    await run({
      context: { eventName: 'push', sha, repo: {}, payload: {} },
      core: { setOutput: (k, v) => (out[k] = v), setFailed: assert.fail, info() {} },
      github: { rest: { actions: { listWorkflowRuns: async () => ({ data: { workflow_runs: [{ head_sha: last }] } }) } } },
      exec: { getExecOutput: async (_, args) => ({ exitCode: 0, stdout: git(...args) }) },
    });
    return out;
  };

  git('init', '-q', '-b', 'main');
  write('apps/checkout/a ñ.ts', 'good');
  write('apps/landing/b.ts', 'good');
  const good = commit();
  assert.deepEqual(await planBetween(good, good), plan());

  // Its deployment published it and then failed: the revert has to publish the good version again.
  write('apps/checkout/a ñ.ts', 'bad');
  commit();
  write('apps/checkout/a ñ.ts', 'good');
  const reverted = commit();
  assert.deepEqual(await planBetween(good, reverted), plan('checkout'));

  // A file that moves to another app changes both.
  git('mv', 'apps/landing/b.ts', 'apps/checkout/b.ts');
  assert.deepEqual(await planBetween(reverted, commit()), plan('landing', 'checkout'));

  // The same through a merge commit.
  const before = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', '-b', 'side');
  write('apps/landing/c.ts', 'new');
  commit();
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '--no-gpg-sign', '-m', 'test: merge', 'side');
  assert.deepEqual(await planBetween(before, git('rev-parse', 'HEAD').trim()), plan('landing'));
});

test('the first run deploys everything', async () => {
  assert.deepEqual((await runWith({ last: null })).out, plan('landing', 'api', 'api_gateway', 'checkout', 'checkout_gateway', 'merchant', 'merchant_gateway'));
});

test('running an old run again does not put an old version back', async () => {
  const { out, failed } = await runWith({ ancestor: false, files: ['apps/checkout/src/App.tsx'] });
  assert.deepEqual(out, {});
  assert.match(failed[0], /newer/);
});

test('by hand, the chosen app is deployed even if it did not change', async () => {
  const landing = await runWith({ event: 'workflow_dispatch', app: 'landing' });
  assert.deepEqual(landing.out, plan('landing'));
  assert.deepEqual((await runWith({ event: 'workflow_dispatch', app: 'checkout' })).out, plan('checkout', 'checkout_gateway'));
  assert.deepEqual((await runWith({ event: 'workflow_dispatch', app: 'merchant' })).out, plan('merchant', 'merchant_gateway'));
  assert.deepEqual((await runWith({ event: 'workflow_dispatch', app: 'all' })).out, plan('landing', 'api', 'api_gateway', 'checkout', 'checkout_gateway', 'merchant', 'merchant_gateway'));
  const unknown = await runWith({ event: 'workflow_dispatch', app: 'nope' });
  assert.deepEqual(unknown.out, {});
  assert.equal(unknown.failed.length, 1);
});

const HTML = '<script type="module" crossorigin src="/assets/index-NEW.js"></script><link href="/assets/index-NEW.css">';
/** `pages` and `routes` are the answers of the page and of the private route, in order; the last one repeats. */
const site = (pages, ...routes) => {
  let visit = 0;
  let ask = 0;
  return async (url) => {
    if (url === 'https://x.test/v1/payment_links') {
      const status = routes[Math.min(ask++, routes.length - 1)] ?? 404;
      if (status instanceof Error) throw status;
      return { status, text: async () => '' };
    }
    assert.equal(url, 'https://x.test/');
    const page = pages[Math.min(visit++, pages.length - 1)];
    if (page instanceof Error) throw page;
    return { status: page.status ?? 200, ok: !page.status, text: async () => page.html ?? '' };
  };
};
const check = (fetch) => checkPage({ url: 'https://x.test', hidden: '/v1/payment_links', html: HTML, fetch, sleep: async () => {} });

test('a run by hand also deploys what a waiting push would have deployed', async () => {
  const byHand = { event: 'workflow_dispatch', app: 'landing' };
  assert.deepEqual((await runWith({ ...byHand, files: ['apps/checkout/src/App.tsx'] })).out, plan('landing', 'checkout'));
  assert.deepEqual((await runWith({ ...byHand, last: null })).out, plan('landing'));
});

test('the check gives up on a request that never ends', async () => {
  const limits = [];
  const answer = site([{ html: HTML }]);
  await check((url, options) => (limits.push(options?.signal instanceof AbortSignal), answer(url)));
  assert.deepEqual(limits, [true, true]);
});

test('the check waits until the page serves this build', async () => {
  await check(site([{ html: HTML }]));
  await check(site([new Error('offline'), { status: 500 }, { html: HTML.replaceAll('NEW', 'OLD') }, { html: HTML }]));
});

test('a passing error of the private route does not fail a good deployment', async () => {
  await check(site([{ html: HTML }], new Error('offline'), 503, 404));
  await assert.rejects(check(site([{ html: HTML }], 503)), /503/);
  // One answer is enough to know that it can be reached.
  await assert.rejects(check(site([{ html: HTML }], 200, 404)), /200/);
});

test('the check fails if the page never serves this build, or the private API can be reached', async () => {
  await assert.rejects(check(site([{ html: HTML.replaceAll('NEW', 'OLD') }])), /this build/);
  await assert.rejects(check(site([{ status: 500, html: HTML }])), /this build/);
  await assert.rejects(check(site([{ html: HTML }], 401)), /401/);
  await assert.rejects(checkPage({ url: 'https://x.test', hidden: '/v1/payment_links', html: '', fetch: site([{ html: '' }]), sleep: async () => {} }), /no script/);
});
