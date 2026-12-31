'use strict';

// Decides which apps a push to `main` deploys, and checks their pages afterwards.
// Run by deploy.yml. Rules: docs/runbooks/testnet-deployment.md. Node 20+, no dependencies.

// What the apps of the root workspace share.
const SHARED = ['packages/', 'package.json', 'bun.lock'];
// What each target is built from. A path that ends in "/" is a folder.
const TARGETS = {
  landing: ['apps/landing/'],
  api: ['apps/api/', ...SHARED],
  api_gateway: ['apps/api/gateway/'],
  checkout: ['apps/checkout/', ...SHARED],
  checkout_gateway: ['apps/checkout/gateway/'],
  merchant: ['apps/merchant/', ...SHARED],
  merchant_gateway: ['apps/merchant/gateway/'],
};
const APPS = {
  landing: ['landing'],
  api: ['api', 'api_gateway'],
  checkout: ['checkout', 'checkout_gateway'],
  merchant: ['merchant', 'merchant_gateway'],
  all: Object.keys(TARGETS),
};

const planFor = (chosen) =>
  Object.fromEntries(Object.keys(TARGETS).map((target) => [target, chosen(target)]));

const planOf = (files) =>
  planFor((target) =>
    files.some((file) => TARGETS[target].some((path) => (path.endsWith('/') ? file.startsWith(path) : file === path))),
  );

// The files that any commit changed since the last deployment that went well, or null if there is none.
// The push itself is not enough: GitHub drops a waiting run when a newer one arrives, and a
// run can fail. A run where one app failed counts as failed, so the next one repeats them all.
// Each commit counts, not only the difference: a failed run may have published a change that was
// reverted later, and then the version of `main` has to be published again.
async function changedFiles({ github, context, exec }) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...context.repo,
    workflow_id: 'deploy.yml',
    branch: 'main',
    event: 'push',
    status: 'success',
    per_page: 1,
  });
  const last = data.workflow_runs[0]?.head_sha;
  if (!last) return null;
  const { exitCode } = await exec.getExecOutput('git', ['merge-base', '--is-ancestor', last, context.sha], { ignoreReturnCode: true });
  if (exitCode !== 0) throw new Error(`A newer commit is already deployed (${last}). To go back, revert the change on main.`);
  const { stdout } = await exec.getExecOutput('git', ['log', '--format=', '--name-only', '--no-renames', '-z', `${last}..${context.sha}`]);
  return stdout.split('\0').filter(Boolean);
}

async function run({ github, context, core, exec }) {
  const byHand = context.eventName === 'workflow_dispatch';
  const app = context.payload.inputs?.app;
  if (byHand && !Object.hasOwn(APPS, app)) return core.setFailed(`Unknown app: ${app}`);
  let plan;
  try {
    const files = await changedFiles({ github, context, exec });
    plan = files ? planOf(files) : planFor(() => !byHand);
  } catch (error) {
    return core.setFailed(error.message);
  }
  // A run by hand can take the place of a push that was waiting, so it adds its app to those changes.
  if (byHand) plan = planFor((target) => plan[target] || APPS[app].includes(target));
  core.info(`Deploy: ${JSON.stringify(plan)}`);
  for (const [target, deploy] of Object.entries(plan)) core.setOutput(target, deploy);
}

const ATTEMPTS = 24;
const WAIT_MS = 5000;
const TIMEOUT_MS = 10_000;

// Fails unless `url` serves the build whose index.html is `html`, and answers 404 to `hidden`,
// a private route of the API that the page does not need.
async function checkPage({ url, hidden, html, fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) }) {
  const script = html.match(/\/assets\/[^"]+\.js/)?.[0];
  if (!script) throw new Error('The build has no script');
  const get = (path) => fetch(`${url}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  // Asks until `accept` takes the answer. Returns the last thing it said.
  const retry = async (ask, accept) => {
    let answer;
    for (let i = 0; i < ATTEMPTS && !accept(answer); i++) {
      if (i > 0) await sleep(WAIT_MS);
      answer = await ask().catch((error) => error.message);
    }
    return answer;
  };
  const isLive = async () => {
    const res = await get('/');
    return res.ok && (await res.text()).includes(script);
  };
  if ((await retry(isLive, (live) => live === true)) !== true) throw new Error(`${url} does not serve this build (${script})`);
  const status = await retry(async () => (await get(hidden)).status, (code) => code < 500);
  if (status !== 404) throw new Error(`A private route of the API answers ${status} through ${url}, not 404`);
}

module.exports = { planOf, run, checkPage };
