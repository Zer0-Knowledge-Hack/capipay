'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planOf, run, checkCheckout } = require('./deploy.js');

const plan = (...targets) => ({
  landing: targets.includes('landing'),
  checkout: targets.includes('checkout'),
  checkout_gateway: targets.includes('checkout_gateway'),
});

test('only what changed is deployed', () => {
  assert.deepEqual(planOf(['apps/landing/src/App.tsx']), plan('landing'));
  assert.deepEqual(planOf(['apps/checkout/src/App.tsx']), plan('checkout'));
  assert.deepEqual(planOf(['apps/api/src/index.ts', 'docs/product-definition.md', '.github/workflows/deploy.yml']), plan());
  assert.deepEqual(planOf(['apps/landing-old/a.ts', 'docs/apps/checkout/a.md']), plan());
  assert.deepEqual(planOf([]), plan());
});

test('a change in what the checkout is built from deploys the checkout, not the landing', () => {
  for (const file of ['packages/domain/src/money.ts', 'bun.lock', 'package.json']) {
    assert.deepEqual(planOf([file]), plan('checkout'), file);
  }
});

test('the address of the checkout is deployed only when it changes', () => {
  assert.deepEqual(planOf(['apps/checkout/gateway/public/_worker.js']), plan('checkout', 'checkout_gateway'));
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
  // Without renames, a file that leaves an app counts as a change of that app.
  assert.ok(calls.includes('git diff --name-only --no-renames -z last head'), calls.join('\n'));
});

test('the first run deploys everything', async () => {
  assert.deepEqual((await runWith({ last: null })).out, plan('landing', 'checkout', 'checkout_gateway'));
});

test('running an old run again does not put an old version back', async () => {
  const { out, failed } = await runWith({ ancestor: false, files: ['apps/checkout/src/App.tsx'] });
  assert.deepEqual(out, {});
  assert.match(failed[0], /newer/);
});

test('by hand, the chosen app is deployed without looking at what changed', async () => {
  const landing = await runWith({ event: 'workflow_dispatch', app: 'landing' });
  assert.deepEqual(landing.out, plan('landing'));
  assert.deepEqual(landing.calls, []);
  assert.deepEqual((await runWith({ event: 'workflow_dispatch', app: 'checkout' })).out, plan('checkout', 'checkout_gateway'));
  assert.deepEqual((await runWith({ event: 'workflow_dispatch', app: 'all' })).out, plan('landing', 'checkout', 'checkout_gateway'));
  const unknown = await runWith({ event: 'workflow_dispatch', app: 'api' });
  assert.deepEqual(unknown.out, {});
  assert.equal(unknown.failed.length, 1);
});

const HTML = '<script type="module" crossorigin src="/assets/index-NEW.js"></script><link href="/assets/index-NEW.css">';
/** `pages` are the answers of the page, in order; the last one repeats. */
const site = (pages, privateStatus = 404) => {
  let visit = 0;
  return async (url) => {
    if (url === 'https://x.test/v1/payment_links') return { status: privateStatus, text: async () => '' };
    assert.equal(url, 'https://x.test/');
    const page = pages[Math.min(visit++, pages.length - 1)];
    if (page instanceof Error) throw page;
    return { status: page.status ?? 200, ok: !page.status, text: async () => page.html ?? '' };
  };
};
const check = (fetch) => checkCheckout({ url: 'https://x.test', html: HTML, fetch, sleep: async () => {} });

test('the check waits until the page serves this build', async () => {
  await check(site([{ html: HTML }]));
  await check(site([new Error('offline'), { status: 500 }, { html: HTML.replaceAll('NEW', 'OLD') }, { html: HTML }]));
});

test('the check fails if the page never serves this build, or the private API can be reached', async () => {
  await assert.rejects(check(site([{ html: HTML.replaceAll('NEW', 'OLD') }])), /this build/);
  await assert.rejects(check(site([{ status: 500, html: HTML }])), /this build/);
  await assert.rejects(check(site([{ html: HTML }], 401)), /401/);
  await assert.rejects(checkCheckout({ url: 'https://x.test', html: '', fetch: site([{ html: '' }]), sleep: async () => {} }), /no script/);
});
