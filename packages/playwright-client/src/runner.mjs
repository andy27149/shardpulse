// SPDX-License-Identifier: MIT
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import path from 'node:path';

/**
 * Resolves Playwright's Node CLI script directly so we can execute it via `process.execPath`
 * across Windows/Linux/macOS without `npx.cmd` EINVAL issues or npx startup latency.
 */
export function resolvePlaywrightCli(cwd = process.cwd()) {
  try {
    const req = createRequire(path.join(cwd, 'package.json'));
    for (const candidate of ['@playwright/test/cli.js', 'playwright/cli.js', 'playwright-core/cli.js']) {
      try {
        return req.resolve(candidate);
      } catch {
        // try next
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Escapes regex metacharacters so Playwright filters an exact spec path rather than a partial substring.
 */
export function toPlaywrightSpecFilter(specFile) {
  const normalized = String(specFile || '').replace(/\\/g, '/');
  return normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
}

/**
 * Auto-detects CI metadata across GitHub Actions, GitLab CI, CircleCI, Buildkite, Jenkins.
 * Includes GITHUB_RUN_ATTEMPT so GitHub Actions "Re-run jobs" always creates a fresh ShardPulse run.
 */
export function detectCiContext(env = process.env) {
  const ghRunId = env.GITHUB_RUN_ID
    ? `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT || '1'}`
    : null;

  const ciBuildId =
    env.SHARDPULSE_BUILD_ID ||
    ghRunId ||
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
    (env.GITHUB_JOB ? `${env.GITHUB_JOB}-${crypto.randomBytes(3).toString('hex')}` : null) ||
    env.CI_NODE_INDEX ||
    `worker-${process.pid}-${crypto.randomBytes(2).toString('hex')}`;

  return { ciBuildId, branch, commitSha, workerId };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Core dynamic sharding worker loop. Accepts an injectable `executeSpec` callback so it works
 * identically with real Playwright CLI in production and deterministic runners in tests.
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
  failOnVisualDiff = true,
  waitForStragglers = false,
  stragglerPollMs = 5_000,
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
      if (!lease.tasks || lease.tasks.length === 0) {
        if (waitForStragglers && (lease.queue?.leased || 0) > 0) {
          await sleep(stragglerPollMs);
          continue;
        }
        break;
      }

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
          if (!recRes.ok) {
            hardFailureObserved = true;
          } else {
            const recJson = await recRes.json();
            if (recJson.summary && !recJson.summary.ciShouldPass) {
              hardFailureObserved = true;
            }
          }
        } else if (execOutcome?.exitCode && execOutcome.exitCode !== 0) {
          // Strict false-green protection: ONLY forgive a non-zero exit code if the server
          // confirms this exact spec reported results, has 0 hard failures, and >=1 quarantined failure.
          const detailRes = await fetch(`${base}/api/v1/runs/${encodeURIComponent(run.id)}`, { headers: authHeaders() });
          if (detailRes.ok) {
            const detail = await detailRes.json();
            const specResults = (detail.results || []).filter((r) => r.spec_file === task.specFile);
            const specHardFails = specResults.filter((r) => (r.status === 'failed' || r.status === 'timedOut') && !r.quarantined);
            const specQuarantinedFails = specResults.filter((r) => (r.status === 'failed' || r.status === 'timedOut') && r.quarantined);
            const forgivenByQuarantine = specResults.length > 0 && specHardFails.length === 0 && specQuarantinedFails.length > 0;
            if (!forgivenByQuarantine) {
              hardFailureObserved = true;
            }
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

    // Check run-level visual regression gate before exiting 0
    if (!hardFailureObserved && failOnVisualDiff) {
      const detailRes = await fetch(`${base}/api/v1/runs/${encodeURIComponent(run.id)}`, { headers: authHeaders() });
      if (detailRes.ok) {
        const detail = await detailRes.json();
        if (detail.visualSummary && detail.visualSummary.total > 0 && !detail.visualSummary.visualCheckPassed) {
          hardFailureObserved = true;
        }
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
 * Prefers invoking `@playwright/test/cli.js` directly via `process.execPath` (safe on Windows/POSIX).
 */
export function spawnPlaywrightSpec({ runId, workerId, specFile, serverUrl, apiToken, extraArgs = [] }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const specArg = toPlaywrightSpecFilter(specFile);
    const env = {
      ...process.env,
      SHARDPULSE_URL: serverUrl,
      SHARDPULSE_RUN_ID: runId,
      SHARDPULSE_WORKER_ID: workerId,
      ...(apiToken ? { SHARDPULSE_API_TOKEN: apiToken } : {}),
    };

    const pwCli = resolvePlaywrightCli(process.cwd());
    const child = pwCli
      ? spawn(process.execPath, [pwCli, 'test', specArg, ...extraArgs], { stdio: 'inherit', env })
      : spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['playwright', 'test', specArg, ...extraArgs], {
        stdio: 'inherit',
        env,
        shell: process.platform === 'win32',
      });

    let settled = false;
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      console.error(`[ShardPulse] Failed to launch Playwright for ${specFile}: ${err.message}`);
      resolve({ exitCode: 1, durationMs: Date.now() - started });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      resolve({ exitCode: code ?? 1, durationMs: Date.now() - started });
    });
  });
}
