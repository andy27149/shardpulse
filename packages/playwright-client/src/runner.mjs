// SPDX-License-Identifier: MIT
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Shared resilient HTTP fetch with timeout and jittered exponential backoff
 * for transient proxy/gateway/load-balancer errors (429, 502, 503, 504, network resets).
 */
export async function fetchWithRetry(url, init = {}, {
  retries = 3,
  timeoutMs = 30_000,
  baseDelayMs = 250,
} = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: init.signal || AbortSignal.timeout(timeoutMs),
      });
      if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) {
        const retryAfterSec = Number(res.headers.get('retry-after'));
        const delay = Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(10_000, retryAfterSec * 1000)
          : baseDelayMs * (2 ** attempt) + Math.floor(Math.random() * 150);
        await sleep(delay);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await sleep(baseDelayMs * (2 ** attempt) + Math.floor(Math.random() * 150));
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr;
}

/**
 * Resolves Playwright's Node CLI script via `package.json` `bin.playwright` so strict
 * package `exports` maps never force an unsafe Windows `npx.cmd` shell fallback.
 */
export function resolvePlaywrightCli(cwd = process.cwd()) {
  try {
    const req = createRequire(path.join(cwd, 'package.json'));
    for (const pkgName of ['@playwright/test', 'playwright', 'playwright-core']) {
      try {
        const pkgJsonPath = req.resolve(`${pkgName}/package.json`);
        const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        const binRel = typeof pkgJson.bin === 'string' ? pkgJson.bin : (pkgJson.bin?.playwright || 'cli.js');
        const fullCli = path.resolve(path.dirname(pkgJsonPath), binRel);
        if (fs.existsSync(fullCli)) return fullCli;
      } catch {
        // try next package
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Normalizes spec paths consistently across Windows & POSIX (forward slashes, no leading ./).
 */
export function normalizeSpecPath(specFile) {
  return String(specFile || '').replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

/**
 * Escapes regex metacharacters and anchors with `(?:^|/)...$` so `tests/login.spec.ts`
 * never matches `old-tests/login.spec.ts` or `admin-login.spec.ts`.
 */
export function toPlaywrightSpecFilter(specFile) {
  const clean = normalizeSpecPath(specFile).replace(/^(?:\.\.\/)+/, '');
  return `(?:^|/)${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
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
 * Core dynamic sharding worker loop.
 * - Supports `executeBatch` for true multi-spec Playwright invocations (`--batch N` amortizes `globalSetup`)
 *   with proportional per-spec EWMA duration attribution.
 * - Preserves `executeSpec` for single-spec execution & programmatic callers.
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
  executeBatch,
}) {
  const base = serverUrl.replace(/\/+$/, '');
  const authHeaders = () => {
    const h = { 'content-type': 'application/json' };
    if (apiToken) h.authorization = `Bearer ${apiToken}`;
    return h;
  };

  // 1. Idempotently register or join the shared CI run
  const regRes = await fetchWithRetry(`${base}/api/v1/runs`, {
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
      await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/heartbeat`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ workerId }),
      }, { retries: 1, timeoutMs: 10_000 });
    } catch {
      // transient network error ignored; next heartbeat will refresh
    }
  }, heartbeatIntervalMs);
  hbTimer.unref?.();

  const executedSpecs = [];
  let hardFailureObserved = false;

  try {
    while (true) {
      const leaseRes = await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/lease`, {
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

      // True multi-spec batch execution when executeBatch is supplied
      if (typeof executeBatch === 'function' && lease.tasks.length > 0) {
        const specFiles = lease.tasks.map((t) => t.specFile);
        const started = Date.now();
        let batchOutcome;
        try {
          batchOutcome = await executeBatch({
            runId: run.id,
            workerId,
            projectId,
            specFiles,
            serverUrl: base,
            apiToken,
          });
        } catch (err) {
          console.error(`[ShardPulse] Batch execution threw: ${err.message}`);
          hardFailureObserved = true;
          batchOutcome = { exitCode: 1, durationMs: Date.now() - started };
        }
        const batchWallMs = Math.max(1, batchOutcome?.durationMs ?? (Date.now() - started));

        let detail = null;
        if (Array.isArray(batchOutcome?.results) && batchOutcome.results.length > 0) {
          const recRes = await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/results`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ results: batchOutcome.results }),
          });
          if (!recRes.ok) {
            hardFailureObserved = true;
          } else {
            const recJson = await recRes.json();
            if (recJson.summary && !recJson.summary.ciShouldPass) hardFailureObserved = true;
          }
        } else {
          const detailRes = await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}`, { headers: authHeaders() });
          if (detailRes.ok) detail = await detailRes.json();

          if (batchOutcome?.exitCode && batchOutcome.exitCode !== 0) {
            if (!detail) {
              hardFailureObserved = true;
            } else {
              const normSet = new Set(specFiles.map(normalizeSpecPath));
              const batchResults = (detail.results || []).filter((r) => normSet.has(normalizeSpecPath(r.spec_file)));
              const batchHardFails = batchResults.filter((r) => (r.status === 'failed' || r.status === 'timedOut' || r.status === 'interrupted') && !r.quarantined);
              const batchQuarantinedFails = batchResults.filter((r) => (r.status === 'failed' || r.status === 'timedOut' || r.status === 'interrupted') && r.quarantined);
              const forgiven = batchResults.length > 0 && batchHardFails.length === 0 && batchQuarantinedFails.length > 0;
              if (!forgiven) hardFailureObserved = true;
            }
          }
        }

        // Attribute per-spec EWMA duration proportionally from recorded test timings
        const perSpecSum = new Map();
        if (detail?.results) {
          for (const r of detail.results) {
            const key = normalizeSpecPath(r.spec_file);
            perSpecSum.set(key, (perSpecSum.get(key) || 0) + (Number(r.duration_ms) || 0));
          }
        }
        const totalReportedMs = specFiles.reduce((acc, s) => acc + (perSpecSum.get(normalizeSpecPath(s)) || 0), 0);

        for (const task of lease.tasks) {
          const specReported = perSpecSum.get(normalizeSpecPath(task.specFile)) || 0;
          const actualMs = batchOutcome?.perSpecMs?.[task.specFile]
            ?? (totalReportedMs > 0
              ? Math.max(1, Math.round((specReported / totalReportedMs) * batchWallMs))
              : Math.max(1, Math.round(batchWallMs / lease.tasks.length)));

          const compRes = await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/complete`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ specFile: task.specFile, workerId, actualMs }),
          });
          if (!compRes.ok) {
            console.error(`[ShardPulse] Failed to complete task ${task.specFile} (${compRes.status})`);
          }
          executedSpecs.push({ specFile: task.specFile, actualMs });
        }
        continue;
      }

      // Single-spec execution loop
      for (const task of lease.tasks) {
        const started = Date.now();
        let execOutcome;
        try {
          execOutcome = await executeSpec({
            runId: run.id,
            workerId,
            projectId,
            specFile: task.specFile,
            serverUrl: base,
            apiToken,
          });
        } catch (err) {
          console.error(`[ShardPulse] Spec execution threw for ${task.specFile}: ${err.message}`);
          hardFailureObserved = true;
          execOutcome = { exitCode: 1, durationMs: Date.now() - started };
        }
        const actualMs = Math.max(1, execOutcome?.durationMs ?? (Date.now() - started));

        if (Array.isArray(execOutcome?.results) && execOutcome.results.length > 0) {
          const recRes = await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/results`, {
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
          const detailRes = await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}`, { headers: authHeaders() });
          if (detailRes.ok) {
            const detail = await detailRes.json();
            const targetNorm = normalizeSpecPath(task.specFile);
            const specResults = (detail.results || []).filter((r) => normalizeSpecPath(r.spec_file) === targetNorm);
            const specHardFails = specResults.filter((r) => (r.status === 'failed' || r.status === 'timedOut' || r.status === 'interrupted') && !r.quarantined);
            const specQuarantinedFails = specResults.filter((r) => (r.status === 'failed' || r.status === 'timedOut' || r.status === 'interrupted') && r.quarantined);
            const forgivenByQuarantine = specResults.length > 0 && specHardFails.length === 0 && specQuarantinedFails.length > 0;
            if (!forgivenByQuarantine) {
              hardFailureObserved = true;
            }
          } else {
            hardFailureObserved = true;
          }
        }

        const compRes = await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}/complete`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ specFile: task.specFile, workerId, actualMs }),
        });
        if (!compRes.ok) {
          console.error(`[ShardPulse] Failed to mark ${task.specFile} completed (${compRes.status})`);
        }

        executedSpecs.push({ specFile: task.specFile, actualMs });
      }
    }

    // Fail-closed run-level visual regression gate
    if (!hardFailureObserved && failOnVisualDiff) {
      const detailRes = await fetchWithRetry(`${base}/api/v1/runs/${encodeURIComponent(run.id)}`, { headers: authHeaders() });
      if (!detailRes.ok) {
        console.error(`[ShardPulse] Unable to verify visual regression status (HTTP ${detailRes.status}); failing closed.`);
        hardFailureObserved = true;
      } else {
        const detail = await detailRes.json();
        if (detail.visualSummary && detail.visualSummary.total > 0 && !detail.visualSummary.visualCheckPassed) {
          console.error(
            `[ShardPulse] Visual regression check FAILED: ${detail.visualSummary.diffs} diff(s), ${detail.visualSummary.rejected} rejected. Review at ${base}/?run=${encodeURIComponent(run.id)}`
          );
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
 * Executes one or more spec files in a SINGLE Playwright CLI invocation (amortizing globalSetup).
 */
export function spawnPlaywrightSpecs({ runId, workerId, projectId = 'default', specFiles = [], serverUrl, apiToken, extraArgs = [] }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const specArgs = specFiles.map(toPlaywrightSpecFilter);
    const env = {
      ...process.env,
      SHARDPULSE_URL: serverUrl,
      SHARDPULSE_RUN_ID: runId,
      SHARDPULSE_WORKER_ID: workerId,
      SHARDPULSE_PROJECT: projectId,
      ...(apiToken ? { SHARDPULSE_API_TOKEN: apiToken } : {}),
    };

    const pwCli = resolvePlaywrightCli(process.cwd());
    const child = pwCli
      ? spawn(process.execPath, [pwCli, 'test', ...specArgs, ...extraArgs], { stdio: 'inherit', env })
      : spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['playwright', 'test', ...specArgs, ...extraArgs], {
        stdio: 'inherit',
        env,
        shell: process.platform === 'win32',
      });

    let settled = false;
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      console.error(`[ShardPulse] Failed to launch Playwright for [${specFiles.join(', ')}]: ${err.message}`);
      resolve({ exitCode: 1, durationMs: Date.now() - started });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      resolve({ exitCode: code ?? 1, durationMs: Date.now() - started });
    });
  });
}

export function spawnPlaywrightSpec({ runId, workerId, projectId = 'default', specFile, serverUrl, apiToken, extraArgs = [] }) {
  return spawnPlaywrightSpecs({ runId, workerId, projectId, specFiles: [specFile], serverUrl, apiToken, extraArgs });
}
