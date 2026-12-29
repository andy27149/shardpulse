import { spawn } from 'node:child_process';
import crypto from 'node:crypto';

/**
 * Auto-detects CI metadata across GitHub Actions, GitLab CI, CircleCI, Buildkite, Jenkins.
 */
export function detectCiContext(env = process.env) {
  const ciBuildId =
    env.SHARDPULSE_BUILD_ID ||
    env.GITHUB_RUN_ID ||
    env.CI_PIPELINE_ID ||
    env.CIRCLE_WORKFLOW_ID ||
    env.BUILDKITE_BUILD_ID ||
    env.BUILD_TAG ||
    `local-${Date.now()}`;

  const branch =
    env.GITHUB_HEAD_REF ||
    env.GITHUB_REF_NAME ||
    env.CI_COMMIT_REF_NAME ||
    env.CIRCLE_BRANCH ||
    env.BUILDKITE_BRANCH ||
    'main';

  const commitSha =
    env.GITHUB_SHA ||
    env.CI_COMMIT_SHA ||
    env.CIRCLE_SHA1 ||
    env.BUILDKITE_COMMIT ||
    '';

  const workerId =
    env.SHARDPULSE_WORKER_ID ||
    (env.GITHUB_JOB ? `${env.GITHUB_JOB}-${env.STRATEGY_JOB_INDEX || crypto.randomBytes(3).toString('hex')}` : null) ||
    env.CI_NODE_INDEX ||
    `worker-${process.pid}-${crypto.randomBytes(2).toString('hex')}`;

  return { ciBuildId, branch, commitSha, workerId };
}

/**
 * Core dynamic sharding worker loop. Accepts an injectable `executeSpec` callback so it works
 * identically with real `npx playwright test` in production and deterministic runners in tests.
 */
export async function runDynamicWorker({
  serverUrl,
  apiToken = '',
  projectId = 'default',
  ciBuildId,
  branch = 'main',
  commitSha = '',
  workerId,
  specs = [],
  batchSize = 1,
  heartbeatIntervalMs = 30_000,
  executeSpec,
}) {
  const base = serverUrl.replace(/\/+$/, '');
  const authHeaders = () => {
    const h = { 'content-type': 'application/json' };
    if (apiToken) h.authorization = `Bearer ${apiToken}`;
    return h;
  };

  // 1. Idempotently register or join the shared CI run
  const regRes = await fetch(`${base}/api/v1/runs`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ projectId, ciBuildId, branch, commitSha, specs }),
  });
  if (!regRes.ok) {
    throw new Error(`Failed to register run (${regRes.status}): ${await regRes.text()}`);
  }
  const { run, dynamicShardingEnabled } = await regRes.json();

  // 2. Heartbeat timer so long specs never get reclaimed prematurely
  const hbTimer = setInterval(async () => {
    try {
      await fetch(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/heartbeat`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ workerId }),
      });
    } catch {
      // transient network error ignored; next heartbeat will refresh
    }
  }, heartbeatIntervalMs);
  hbTimer.unref?.();

  const executedSpecs = [];
  let hardFailureObserved = false;

  try {
    while (true) {
      const leaseRes = await fetch(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/lease`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ workerId, batchSize }),
      });
      if (!leaseRes.ok) {
        throw new Error(`Lease request failed (${leaseRes.status}): ${await leaseRes.text()}`);
      }
      const lease = await leaseRes.json();
      if (!lease.tasks || lease.tasks.length === 0) break;

      for (const task of lease.tasks) {
        const started = Date.now();
        const execOutcome = await executeSpec({
          runId: run.id,
          workerId,
          specFile: task.specFile,
          serverUrl: base,
          apiToken,
        });
        const actualMs = Math.max(1, execOutcome?.durationMs ?? (Date.now() - started));

        if (Array.isArray(execOutcome?.results) && execOutcome.results.length > 0) {
          const recRes = await fetch(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/results`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ results: execOutcome.results }),
          });
          if (recRes.ok) {
            const recJson = await recRes.json();
            if (recJson.summary && !recJson.summary.ciShouldPass) {
              hardFailureObserved = true;
            }
          }
        } else if (execOutcome?.exitCode && execOutcome.exitCode !== 0) {
          // Check server run summary: if failures were all quarantined, CI still passes!
          const detailRes = await fetch(`${base}/api/v1/runs/${encodeURIComponent(run.id)}`, { headers: authHeaders() });
          if (detailRes.ok) {
            const detail = await detailRes.json();
            if ((detail.run?.failed_tests || 0) > 0) hardFailureObserved = true;
          } else {
            hardFailureObserved = true;
          }
        }

        await fetch(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/complete`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ specFile: task.specFile, workerId, actualMs }),
        });

        executedSpecs.push({ specFile: task.specFile, actualMs });
      }
    }
  } finally {
    clearInterval(hbTimer);
  }

  return {
    runId: run.id,
    workerId,
    dynamicShardingEnabled,
    executedSpecs,
    exitCode: hardFailureObserved ? 1 : 0,
  };
}

/**
 * Default Playwright CLI executor for production CI use.
 */
export function spawnPlaywrightSpec({ runId, workerId, specFile, serverUrl, apiToken, extraArgs = [] }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['playwright', 'test', specFile, ...extraArgs],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          SHARDPULSE_URL: serverUrl,
          SHARDPULSE_RUN_ID: runId,
          SHARDPULSE_WORKER_ID: workerId,
          ...(apiToken ? { SHARDPULSE_API_TOKEN: apiToken } : {}),
        },
      }
    );
    child.on('close', (code) => {
      resolve({ exitCode: code ?? 1, durationMs: Date.now() - started });
    });
  });
}
