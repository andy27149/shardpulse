// SPDX-License-Identifier: LicenseRef-ShardPulse-Commercial
import crypto from 'node:crypto';

function safeRollback(db) {
  try {
    db.exec('ROLLBACK');
  } catch {
    // ignore if transaction already closed
  }
}

/**
 * Deterministic fingerprint for a test across runs (specFile + full title).
 */
export function testFingerprint(specFile, testTitle) {
  return crypto
    .createHash('sha256')
    .update(`${String(specFile).trim()}::${String(testTitle).trim()}`)
    .digest('hex')
    .slice(0, 24);
}

/**
 * Computes flake statistics over the last `windowSize` runs of a test fingerprint.
 */
export function computeFlakeStats(db, projectId, fingerprint, windowSize = 20) {
  const rows = db.prepare(`
    SELECT status, retries, duration_ms, created_at
    FROM test_results
    WHERE project_id = ? AND fingerprint = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(projectId, fingerprint, windowSize);

  const totalRuns = rows.length;
  if (totalRuns === 0) {
    return { totalRuns: 0, flakyCount: 0, failedCount: 0, passedCount: 0, flakeRate: 0 };
  }

  let flakyCount = 0;
  let failedCount = 0;
  let passedCount = 0;
  let transitions = 0;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.status === 'flaky') {
      flakyCount += 1;
    } else if (r.status === 'failed' || r.status === 'timedOut') {
      failedCount += 1;
    } else if (r.status === 'passed') {
      passedCount += 1;
    }

    if (i > 0) {
      const prev = rows[i - 1].status;
      const curr = r.status;
      const prevOk = prev === 'passed';
      const currOk = curr === 'passed';
      if (prevOk !== currOk) transitions += 1;
    }
  }

  const effectiveFlakeEvents = flakyCount + Math.floor(transitions / 2);
  const flakeRate = Math.min(1, Number((effectiveFlakeEvents / totalRuns).toFixed(4)));

  return { totalRuns, flakyCount, failedCount, passedCount, transitions, flakeRate };
}

/**
 * Records a batch of test results for a run, applies quarantine status if active,
 * evaluates auto-quarantine rules (when enabled by license & project), and updates run counters.
 */
export function recordTestResults(db, {
  runId,
  results = [],
  autoQuarantineLicensed = true,
  now = Date.now(),
}) {
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  if (!run) throw Object.assign(new Error(`Run not found: ${runId}`), { statusCode: 404 });

  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(run.project_id);
  const threshold = project?.flake_threshold ?? 0.25;
  const minRuns = project?.flake_min_runs ?? 5;
  const autoEnabled = Boolean(autoQuarantineLicensed && (project?.auto_quarantine ?? 1));

  const checkQuarantined = db.prepare(
    'SELECT * FROM quarantined_tests WHERE project_id = ? AND fingerprint = ?'
  );
  const insertResult = db.prepare(`
    INSERT INTO test_results (
      run_id, project_id, spec_file, test_title, fingerprint,
      status, retries, duration_ms, worker_id, error_message, error_stack, quarantined, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const upsertQuarantine = db.prepare(`
    INSERT INTO quarantined_tests (
      project_id, fingerprint, spec_file, test_title, reason, mode, flake_rate, total_runs, quarantined_at
    ) VALUES (?, ?, ?, ?, ?, 'auto', ?, ?, ?)
    ON CONFLICT(project_id, fingerprint) DO UPDATE SET
      flake_rate = excluded.flake_rate,
      total_runs = excluded.total_runs,
      reason = CASE WHEN quarantined_tests.mode = 'manual' THEN quarantined_tests.reason ELSE excluded.reason END
  `);

  const inserted = [];
  const newlyQuarantined = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of results) {
      const specFile = String(item.specFile || '').trim();
      const testTitle = String(item.testTitle || '').trim();
      if (!specFile || !testTitle) continue;

      const fp = testFingerprint(specFile, testTitle);
      const status = item.status || 'passed';
      const existingQ = checkQuarantined.get(run.project_id, fp);
      const isQuarantined = existingQ ? 1 : 0;

      // Deduplicate by (run_id, fingerprint) so stale-lease reclamation overwrites an earlier
      // dead worker's failure when a rescue worker re-runs and passes the spec.
      db.prepare('DELETE FROM test_results WHERE run_id = ? AND fingerprint = ?').run(runId, fp);

      const info = insertResult.run(
        runId,
        run.project_id,
        specFile,
        testTitle,
        fp,
        status,
        Number(item.retries) || 0,
        Math.max(0, Math.round(Number(item.durationMs) || 0)),
        item.workerId || null,
        item.errorMessage ? String(item.errorMessage).slice(0, 4000) : null,
        item.errorStack ? String(item.errorStack).slice(0, 12000) : null,
        isQuarantined,
        now
      );

      inserted.push({
        id: Number(info.lastInsertRowid),
        fingerprint: fp,
        specFile,
        testTitle,
        status,
        quarantined: Boolean(isQuarantined),
      });

      if (autoEnabled && (status === 'flaky' || status === 'failed' || status === 'timedOut' || status === 'interrupted')) {
        const stats = computeFlakeStats(db, run.project_id, fp);
        if (stats.totalRuns >= minRuns && stats.flakeRate >= threshold) {
          const reason = `Auto-quarantined: ${(stats.flakeRate * 100).toFixed(1)}% flake rate over ${stats.totalRuns} runs (threshold ${(threshold * 100).toFixed(0)}%)`;
          upsertQuarantine.run(
            run.project_id,
            fp,
            specFile,
            testTitle,
            reason,
            stats.flakeRate,
            stats.totalRuns,
            now
          );
          if (!existingQ) {
            newlyQuarantined.push({ fingerprint: fp, specFile, testTitle, flakeRate: stats.flakeRate });
          }
        }
      }
    }

    const agg = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) AS passed,
        SUM(CASE WHEN status IN ('failed', 'timedOut', 'interrupted') AND quarantined = 0 THEN 1 ELSE 0 END) AS hard_failed,
        SUM(CASE WHEN status IN ('failed', 'timedOut', 'interrupted') AND quarantined = 1 THEN 1 ELSE 0 END) AS q_failed,
        SUM(CASE WHEN status = 'flaky' THEN 1 ELSE 0 END) AS flaky,
        SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
      FROM test_results
      WHERE run_id = ?
    `).get(runId);

    db.prepare(`
      UPDATE runs
      SET passed_tests = ?,
          failed_tests = ?,
          quarantined_failures = ?,
          flaky_tests = ?,
          skipped_tests = ?
      WHERE id = ?
    `).run(
      agg?.passed || 0,
      agg?.hard_failed || 0,
      agg?.q_failed || 0,
      agg?.flaky || 0,
      agg?.skipped || 0,
      runId
    );

    db.exec('COMMIT');
    return {
      inserted,
      newlyQuarantined,
      summary: {
        passed: agg?.passed || 0,
        hardFailed: agg?.hard_failed || 0,
        quarantinedFailures: agg?.q_failed || 0,
        flaky: agg?.flaky || 0,
        skipped: agg?.skipped || 0,
        ciShouldPass: (agg?.hard_failed || 0) === 0,
      },
    };
  } catch (err) {
    safeRollback(db);
    throw err;
  }
}

export function setManualQuarantine(db, { projectId, specFile, testTitle, reason = 'Manual quarantine', quarantined = true }) {
  const cleanSpec = String(specFile || '').trim();
  const cleanTitle = String(testTitle || '').trim();
  if (!cleanSpec || !cleanTitle) {
    throw Object.assign(new Error('specFile and testTitle are required'), { statusCode: 400 });
  }
  const fp = testFingerprint(cleanSpec, cleanTitle);
  if (!quarantined) {
    const res = db.prepare(
      'DELETE FROM quarantined_tests WHERE project_id = ? AND fingerprint = ?'
    ).run(projectId, fp);
    return { fingerprint: fp, quarantined: false, removed: res.changes > 0 };
  }
  const stats = computeFlakeStats(db, projectId, fp);
  db.prepare(`
    INSERT INTO quarantined_tests (
      project_id, fingerprint, spec_file, test_title, reason, mode, flake_rate, total_runs, quarantined_at
    ) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?)
    ON CONFLICT(project_id, fingerprint) DO UPDATE SET
      reason = excluded.reason,
      mode = 'manual',
      quarantined_at = excluded.quarantined_at
  `).run(projectId, fp, cleanSpec, cleanTitle, reason, stats.flakeRate, stats.totalRuns, Date.now());
  return { fingerprint: fp, quarantined: true, mode: 'manual' };
}

export function listFlakyTests(db, projectId = 'default', limit = 50) {
  const rows = db.prepare(`
    SELECT
      tr.fingerprint,
      tr.spec_file,
      tr.test_title,
      COUNT(*) AS total_runs,
      SUM(CASE WHEN tr.status = 'flaky' THEN 1 ELSE 0 END) AS flaky_runs,
      SUM(CASE WHEN tr.status IN ('failed','timedOut') THEN 1 ELSE 0 END) AS failed_runs,
      ROUND(AVG(tr.duration_ms)) AS avg_duration_ms,
      MAX(tr.created_at) AS last_seen_at,
      qt.mode AS quarantine_mode,
      qt.reason AS quarantine_reason
    FROM test_results tr
    LEFT JOIN quarantined_tests qt
      ON qt.project_id = tr.project_id AND qt.fingerprint = tr.fingerprint
    WHERE tr.project_id = ?
    GROUP BY tr.fingerprint
    HAVING flaky_runs > 0 OR failed_runs > 0 OR qt.fingerprint IS NOT NULL
    ORDER BY (CAST(flaky_runs AS REAL) / COUNT(*)) DESC, failed_runs DESC
    LIMIT ?
  `).all(projectId, limit);

  return rows.map((r) => ({
    fingerprint: r.fingerprint,
    specFile: r.spec_file,
    testTitle: r.test_title,
    totalRuns: r.total_runs,
    flakyRuns: r.flaky_runs,
    failedRuns: r.failed_runs,
    flakeRate: Number((r.flaky_runs / Math.max(1, r.total_runs)).toFixed(4)),
    avgDurationMs: r.avg_duration_ms,
    lastSeenAt: r.last_seen_at,
    quarantined: Boolean(r.quarantine_mode),
    quarantineMode: r.quarantine_mode || null,
    quarantineReason: r.quarantine_reason || null,
  }));
}

/**
 * Generates a crisp GitHub/GitLab PR markdown comment summarizing run status,
 * hard failures, quarantined flakes, visual diffs, and shard balance.
 */
export function buildPrCommentMarkdown(run, hardFailures, quarantinedFailures, balance, baseUrl = 'http://localhost:4100', visualSummary = null) {
  const hasVisualBlock = Boolean(visualSummary && (visualSummary.diffs > 0 || visualSummary.rejected > 0));
  const icon = run.failed_tests === 0 && !hasVisualBlock ? 'PASS' : 'FAIL';
  const lines = [
    `### ShardPulse E2E Report — ${icon}`,
    '',
    `| Metric | Value |`,
    `| :--- | :--- |`,
    `| Run ID | \`${run.id}\` |`,
    `| Branch / Commit | \`${run.branch}\` (\`${(run.commit_sha || 'n/a').slice(0, 7)}\`) |`,
    `| Passed | **${run.passed_tests}** |`,
    `| Hard Failures | **${run.failed_tests}** |`,
    `| Quarantined Failures (Non-blocking) | **${run.quarantined_failures}** |`,
    `| Flaky (Passed on Retry) | **${run.flaky_tests}** |`,
    `| Shard Balance Efficiency | **${Math.round((balance?.balanceEfficiency || 1) * 100)}%** across ${balance?.workerCount || 0} workers |`,
  ];

  if (visualSummary && visualSummary.total > 0) {
    lines.push(
      `| Visual Snapshots | **${visualSummary.matched} matched**, **${visualSummary.diffs} diffs**, **${visualSummary.newSnapshots} new**, **${visualSummary.approved} approved** |`
    );
  }
  lines.push('');

  if (hardFailures.length > 0) {
    lines.push('#### Blocking Failures');
    for (const f of hardFailures.slice(0, 10)) {
      lines.push(`- **${f.spec_file}** — \`${f.test_title}\`: ${(f.error_message || 'Failed').split('\n')[0].slice(0, 140)}`);
    }
    lines.push('');
  }

  if (quarantinedFailures.length > 0) {
    lines.push('#### Quarantined Flakes (Did Not Block Merge)');
    for (const q of quarantinedFailures.slice(0, 10)) {
      lines.push(`- \`${q.spec_file}\` — ${q.test_title}`);
    }
    lines.push('');
  }

  lines.push(`[Open Embedded Trace Viewer & Run Timeline](${baseUrl}/?run=${encodeURIComponent(run.id)})`);
  return lines.join('\n');
}
