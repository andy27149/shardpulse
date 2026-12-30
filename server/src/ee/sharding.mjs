// SPDX-License-Identifier: LicenseRef-ShardPulse-Commercial
import crypto from 'node:crypto';
import { ensureDefaultProject, withWriteTransaction } from '../db.mjs';

const DEFAULT_SPEC_ESTIMATE_MS = 10_000;
const EWMA_ALPHA = 0.35;

/**
 * Registers or joins a CI run idempotently (multiple CI matrix workers can call this
 * simultaneously with the same (projectId, ciBuildId) and all join the exact same queue).
 */
export function registerRun(db, {
  projectId = 'default',
  ciBuildId,
  branch = 'main',
  commitSha = '',
  prNumber = null,
  specs = [],
}) {
  if (!ciBuildId || typeof ciBuildId !== 'string') {
    throw Object.assign(new Error('ciBuildId is required'), { statusCode: 400 });
  }
  ensureDefaultProject(db, projectId);

  const uniqueSpecs = [...new Set(specs.map((s) => String(s).trim()).filter(Boolean))];
  const now = Date.now();

  return withWriteTransaction(db, () => {
    let run = db.prepare(
      'SELECT * FROM runs WHERE project_id = ? AND ci_build_id = ?'
    ).get(projectId, ciBuildId);

    if (!run) {
      const runId = `run_${crypto.randomBytes(8).toString('hex')}`;
      db.prepare(`
        INSERT INTO runs (id, project_id, ci_build_id, branch, commit_sha, pr_number, status, total_specs, started_at)
        VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)
      `).run(runId, projectId, ciBuildId, branch, commitSha, prNumber, uniqueSpecs.length, now);

      const getDuration = db.prepare(
        'SELECT ewma_ms FROM spec_durations WHERE project_id = ? AND spec_file = ?'
      );
      const insertTask = db.prepare(`
        INSERT OR IGNORE INTO shard_tasks (run_id, spec_file, estimated_ms, status)
        VALUES (?, ?, ?, 'pending')
      `);

      for (const spec of uniqueSpecs) {
        const hist = getDuration.get(projectId, spec);
        const est = hist ? Math.max(100, Math.round(hist.ewma_ms)) : DEFAULT_SPEC_ESTIMATE_MS;
        insertTask.run(runId, spec, est);
      }

      run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    } else if (uniqueSpecs.length > 0 && run.total_specs === 0) {
      const getDuration = db.prepare(
        'SELECT ewma_ms FROM spec_durations WHERE project_id = ? AND spec_file = ?'
      );
      const insertTask = db.prepare(`
        INSERT OR IGNORE INTO shard_tasks (run_id, spec_file, estimated_ms, status)
        VALUES (?, ?, ?, 'pending')
      `);
      for (const spec of uniqueSpecs) {
        const hist = getDuration.get(projectId, spec);
        const est = hist ? Math.max(100, Math.round(hist.ewma_ms)) : DEFAULT_SPEC_ESTIMATE_MS;
        insertTask.run(run.id, spec, est);
      }
      const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM shard_tasks WHERE run_id = ?').get(run.id);
      db.prepare('UPDATE runs SET total_specs = ? WHERE id = ?').run(countRow.cnt, run.id);
      run = db.prepare('SELECT * FROM runs WHERE id = ?').get(run.id);
    }

    return run;
  });
}

/**
 * Reclaims leased tasks whose worker missed heartbeats beyond leaseTimeoutMs.
 */
export function reclaimStaleLeases(db, runId, leaseTimeoutMs = 120_000, now = Date.now()) {
  const cutoff = now - leaseTimeoutMs;
  const result = db.prepare(`
    UPDATE shard_tasks
    SET status = 'pending', worker_id = NULL, leased_at = NULL, heartbeat_at = NULL
    WHERE run_id = ?
      AND status = 'leased'
      AND COALESCE(heartbeat_at, leased_at) < ?
  `).run(runId, cutoff);
  return result.changes;
}

/**
 * Atomically leases the next batch of spec files using Longest-Processing-Time-First (LPT).
 * - Team / Business: unlimited concurrent workers + LPT duration ordering (slowest first).
 * - Community: up to maxConcurrentWorkers (default 2) + alphabetical ordering.
 */
export function claimNextSpecs(db, {
  runId,
  workerId,
  batchSize = 1,
  targetBatchMs = 8_000,
  maxAutoBatch = 4,
  leaseTimeoutMs = 120_000,
  dynamicSharding = true,
  maxConcurrentWorkers = Infinity,
  now = Date.now(),
}) {
  if (!runId || !workerId) {
    throw Object.assign(new Error('runId and workerId are required'), { statusCode: 400 });
  }
  const isAutoBatch = String(batchSize).toLowerCase() === 'auto';
  const safeBatch = isAutoBatch ? 1 : Math.max(1, Math.min(20, Number(batchSize) || 1));

  return withWriteTransaction(db, () => {
    reclaimStaleLeases(db, runId, leaseTimeoutMs, now);

    // Enforce concurrent worker AND active-lease cap on Community edition so sharing a workerId
    // cannot bypass the 2-worker free tier limit.
    if (Number.isFinite(maxConcurrentWorkers)) {
      const distinctWorkers = db.prepare(`
        SELECT DISTINCT worker_id FROM shard_tasks
        WHERE run_id = ? AND worker_id IS NOT NULL
      `).all(runId).map((r) => r.worker_id);

      if (!distinctWorkers.includes(workerId) && distinctWorkers.length >= maxConcurrentWorkers) {
        throw Object.assign(
          new Error(`Community edition supports up to ${maxConcurrentWorkers} concurrent sharding workers per run. Activate a Team ($99/mo) license for unlimited workers and dynamic LPT sharding.`),
          { statusCode: 403 }
        );
      }

      const activeLeased = db.prepare(
        "SELECT COUNT(*) AS cnt FROM shard_tasks WHERE run_id = ? AND status = 'leased'"
      ).get(runId)?.cnt || 0;
      if (activeLeased >= maxConcurrentWorkers) {
        throw Object.assign(
          new Error(`Community edition supports up to ${maxConcurrentWorkers} concurrently leased specs per run. Activate a Team ($99/mo) license for unlimited concurrency.`),
          { statusCode: 403 }
        );
      }
    }

    const orderBy = dynamicSharding
      ? 'estimated_ms DESC, spec_file ASC'
      : 'spec_file ASC';

    let candidates;
    if (isAutoBatch && !Number.isFinite(maxConcurrentWorkers)) {
      const countsRow = db.prepare(`
        SELECT
          SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
          SUM(CASE WHEN status = 'leased' THEN 1 ELSE 0 END) AS leased
        FROM shard_tasks
        WHERE run_id = ?
      `).get(runId);
      const pendingCount = countsRow?.pending || 0;
      const leasedCount = countsRow?.leased || 0;
      const pool = db.prepare(`
        SELECT id, spec_file, estimated_ms, attempt
        FROM shard_tasks
        WHERE run_id = ? AND status = 'pending'
        ORDER BY ${orderBy}
        LIMIT ?
      `).all(runId, Math.max(1, maxAutoBatch));

      candidates = [];
      if (pool.length > 0) {
        candidates.push(pool[0]);
        let accumulatedMs = pool[0].estimated_ms;
        // Keep heavy specs solo (>= targetBatchMs).
        // Pack fast specs together without starving peer workers; allow tail packing of <=2 fast specs when peers already have active leases.
        const maxPerWorker = pendingCount <= 2 && leasedCount > 0
          ? Math.min(maxAutoBatch, pendingCount)
          : Math.min(maxAutoBatch, Math.max(1, Math.floor(pendingCount / 2)));
        if (accumulatedMs < targetBatchMs && maxPerWorker > 1) {
          for (let i = 1; i < pool.length && candidates.length < maxPerWorker; i++) {
            const next = pool[i];
            if (accumulatedMs + next.estimated_ms <= targetBatchMs) {
              candidates.push(next);
              accumulatedMs += next.estimated_ms;
            }
          }
        }
      }
    } else {
      const effectiveBatch = Number.isFinite(maxConcurrentWorkers)
        ? Math.min(safeBatch, 1)
        : safeBatch;
      candidates = db.prepare(`
        SELECT id, spec_file, estimated_ms, attempt
        FROM shard_tasks
        WHERE run_id = ? AND status = 'pending'
        ORDER BY ${orderBy}
        LIMIT ?
      `).all(runId, effectiveBatch);
    }

    const updateStmt = db.prepare(`
      UPDATE shard_tasks
      SET status = 'leased',
          worker_id = ?,
          attempt = attempt + 1,
          leased_at = ?,
          heartbeat_at = ?
      WHERE id = ? AND status = 'pending'
    `);

    const leased = [];
    for (const task of candidates) {
      const res = updateStmt.run(workerId, now, now, task.id);
      if (res.changes === 1) {
        leased.push({
          id: task.id,
          specFile: task.spec_file,
          estimatedMs: task.estimated_ms,
          attempt: task.attempt + 1,
        });
      }
    }

    const remainingRow = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'leased' THEN 1 ELSE 0 END) AS leased,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
      FROM shard_tasks
      WHERE run_id = ?
    `).get(runId);

    return {
      tasks: leased,
      queue: {
        pending: remainingRow?.pending || 0,
        leased: remainingRow?.leased || 0,
        completed: remainingRow?.completed || 0,
      },
    };
  });
}

/**
 * Refreshes heartbeat timestamp for all tasks currently leased by workerId on runId.
 */
export function heartbeatWorker(db, runId, workerId, now = Date.now()) {
  const res = db.prepare(`
    UPDATE shard_tasks
    SET heartbeat_at = ?
    WHERE run_id = ? AND worker_id = ? AND status = 'leased'
  `).run(now, runId, workerId);
  return res.changes;
}

/**
 * Marks a spec task completed, records actual duration into EWMA history for future LPT runs,
 * and marks the run completed once all specs are done.
 */
export function completeSpecTask(db, {
  runId,
  specFile,
  workerId,
  actualMs,
  now = Date.now(),
}) {
  const safeDuration = Math.max(1, Math.round(Number(actualMs) || 1));

  return withWriteTransaction(db, () => {
    const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    if (!run) {
      throw Object.assign(new Error(`Run not found: ${runId}`), { statusCode: 404 });
    }

    const updateRes = db.prepare(`
      UPDATE shard_tasks
      SET status = 'completed',
          worker_id = COALESCE(?, worker_id),
          completed_at = ?,
          actual_ms = ?
      WHERE run_id = ? AND spec_file = ? AND status != 'completed'
    `).run(workerId || null, now, safeDuration, runId, specFile);

    if (updateRes.changes === 1) {
      const existing = db.prepare(
        'SELECT ewma_ms, samples FROM spec_durations WHERE project_id = ? AND spec_file = ?'
      ).get(run.project_id, specFile);

      if (!existing) {
        db.prepare(`
          INSERT INTO spec_durations (project_id, spec_file, ewma_ms, last_ms, samples, updated_at)
          VALUES (?, ?, ?, ?, 1, ?)
        `).run(run.project_id, specFile, safeDuration, safeDuration, now);
      } else {
        const nextEwma = EWMA_ALPHA * safeDuration + (1 - EWMA_ALPHA) * existing.ewma_ms;
        db.prepare(`
          UPDATE spec_durations
          SET ewma_ms = ?, last_ms = ?, samples = samples + 1, updated_at = ?
          WHERE project_id = ? AND spec_file = ?
        `).run(nextEwma, safeDuration, now, run.project_id, specFile);
      }

      const counts = db.prepare(`
        SELECT COUNT(*) AS total,
               SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done
        FROM shard_tasks
        WHERE run_id = ?
      `).get(runId);

      const allDone = counts.total > 0 && counts.done >= counts.total;
      db.prepare(`
        UPDATE runs
        SET completed_specs = ?,
            status = CASE WHEN ? = 1 THEN 'completed' ELSE status END,
            finished_at = CASE WHEN ? = 1 THEN ? ELSE finished_at END
        WHERE id = ?
      `).run(counts.done || 0, allDone ? 1 : 0, allDone ? 1 : 0, now, runId);
    }

    return db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  });
}

/**
 * Returns per-worker timeline & utilization balance metrics for a run.
 */
export function getShardBalance(db, runId) {
  const tasks = db.prepare(`
    SELECT spec_file, worker_id, estimated_ms, actual_ms, leased_at, completed_at, status, attempt
    FROM shard_tasks
    WHERE run_id = ?
    ORDER BY leased_at ASC, spec_file ASC
  `).all(runId);

  const byWorker = new Map();
  let totalActualMs = 0;

  for (const t of tasks) {
    const wid = t.worker_id || 'unassigned';
    if (!byWorker.has(wid)) {
      byWorker.set(wid, {
        workerId: wid,
        specCount: 0,
        totalMs: 0,
        firstLeasedAt: t.leased_at,
        lastCompletedAt: t.completed_at,
        specs: [],
      });
    }
    const bucket = byWorker.get(wid);
    bucket.specCount += 1;
    const dur = t.actual_ms || 0;
    bucket.totalMs += dur;
    totalActualMs += dur;
    if (t.leased_at && (!bucket.firstLeasedAt || t.leased_at < bucket.firstLeasedAt)) {
      bucket.firstLeasedAt = t.leased_at;
    }
    if (t.completed_at && (!bucket.lastCompletedAt || t.completed_at > bucket.lastCompletedAt)) {
      bucket.lastCompletedAt = t.completed_at;
    }
    bucket.specs.push({
      specFile: t.spec_file,
      estimatedMs: t.estimated_ms,
      actualMs: t.actual_ms,
      leasedAt: t.leased_at,
      completedAt: t.completed_at,
      status: t.status,
    });
  }

  const workers = [...byWorker.values()].filter((w) => w.workerId !== 'unassigned');
  const maxWorkerMs = workers.reduce((m, w) => Math.max(m, w.totalMs), 0);
  const avgWorkerMs = workers.length > 0 ? totalActualMs / workers.length : 0;
  const balanceEfficiency = maxWorkerMs > 0 ? Number((avgWorkerMs / maxWorkerMs).toFixed(4)) : 1;

  return {
    runId,
    workerCount: workers.length,
    totalActualMs,
    maxWorkerMs,
    avgWorkerMs: Math.round(avgWorkerMs),
    balanceEfficiency,
    workers,
  };
}
