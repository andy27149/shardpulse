// SPDX-License-Identifier: LicenseRef-ShardPulse-Commercial
import crypto from 'node:crypto';
import { comparePngBuffers, decodePng, sha256Hex } from './png-diff.mjs';

function safeRollback(db) {
  try {
    db.exec('ROLLBACK');
  } catch {
    // ignore
  }
}

function parseFiniteUnit(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export function normalizeSnapshotKey(name, viewport = 'default', browser = 'chromium') {
  const clean = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${clean(name)}::${clean(viewport || 'default')}::${clean(browser || 'chromium')}`;
}

/**
 * Submits a Playwright PNG screenshot for visual regression comparison against
 * the project's approved baseline. Single-decode, transactional DB write + file cleanup on error.
 */
export function submitVisualSnapshot(db, artifactStore, {
  runId,
  name,
  specFile = '',
  testTitle = '',
  viewport = '1280x720',
  browser = 'chromium',
  imageBuffer,
  threshold = 0.1,
  maxDiffRatio = 0.001,
  visualDiffLicensed = true,
  maxVisualBaselines = Infinity,
  now = Date.now(),
}) {
  if (!visualDiffLicensed) {
    throw Object.assign(
      new Error('Self-hosted Visual Diff is disabled on this license.'),
      { statusCode: 403 }
    );
  }
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  if (!run) {
    throw Object.assign(new Error(`Run not found: ${runId}`), { statusCode: 404 });
  }
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw Object.assign(new Error('Visual snapshot name is required'), { statusCode: 400 });
  }
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length < 33) {
    throw Object.assign(new Error('Valid PNG image buffer is required'), { statusCode: 400 });
  }

  const safeThreshold = parseFiniteUnit(threshold, 0.1);
  const safeMaxDiffRatio = parseFiniteUnit(maxDiffRatio, 0.001);
  const snapKey = normalizeSnapshotKey(cleanName, viewport, browser);
  const existingBaseline = db.prepare(`
    SELECT * FROM visual_baselines
    WHERE project_id = ? AND snapshot_key = ?
  `).get(run.project_id, snapKey);

  if (!existingBaseline && Number.isFinite(maxVisualBaselines)) {
    const baselineCount = db.prepare(
      'SELECT COUNT(*) AS cnt FROM visual_baselines WHERE project_id = ?'
    ).get(run.project_id)?.cnt || 0;
    if (baselineCount >= maxVisualBaselines) {
      throw Object.assign(
        new Error(`Visual baseline limit reached (${maxVisualBaselines}). Upgrade license for more visual baselines.`),
        { statusCode: 403 }
      );
    }
  }

  // Decode & verify PNG once (throws 400 on corrupt PNG or decompression bomb)
  const currMeta = decodePng(imageBuffer);
  const currHash = sha256Hex(imageBuffer);
  const safeSlug = cleanName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);

  let status = 'new';
  let baselineArtifactId = null;
  let diffPixels = 0;
  let totalPixels = currMeta.width * currMeta.height;
  let diffRatio = 0;
  let baselineWidth = null;
  let baselineHeight = null;
  let diffBufToSave = null;

  if (existingBaseline) {
    baselineArtifactId = existingBaseline.artifact_id;
    baselineWidth = existingBaseline.width;
    baselineHeight = existingBaseline.height;

    const baseArt = db.prepare('SELECT storage_key FROM artifacts WHERE id = ?').get(existingBaseline.artifact_id);
    const baseBuf = baseArt ? artifactStore.read(baseArt.storage_key) : null;

    if (baseBuf) {
      const cmp = comparePngBuffers(baseBuf, imageBuffer, {
        threshold: safeThreshold,
        includeDiffBuffer: true,
        currentDecoded: currMeta,
      });
      diffPixels = cmp.diffPixels;
      totalPixels = cmp.totalPixels;
      diffRatio = cmp.diffRatio;
      baselineWidth = cmp.baselineWidth;
      baselineHeight = cmp.baselineHeight;

      const failedThreshold = cmp.dimensionMismatch || cmp.diffRatio > safeMaxDiffRatio;
      status = failedThreshold ? 'diff' : 'matched';
      diffBufToSave = cmp.diffBuffer;
    }
  }

  // Save files and persist all DB rows atomically (delete saved files on DB failure)
  const writtenKeys = [];
  try {
    const currSaved = artifactStore.save(runId, `visual_current_${safeSlug}.png`, imageBuffer);
    writtenKeys.push(currSaved.storageKey);
    const currentArtifactId = `art_${crypto.randomBytes(8).toString('hex')}`;

    let diffArtifactId = null;
    let diffSaved = null;
    if (diffBufToSave) {
      diffSaved = artifactStore.save(runId, `visual_diff_${safeSlug}.png`, diffBufToSave);
      writtenKeys.push(diffSaved.storageKey);
      diffArtifactId = `art_${crypto.randomBytes(8).toString('hex')}`;
    }

    const snapshotId = `vis_${crypto.randomBytes(8).toString('hex')}`;

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`
        INSERT INTO artifacts (id, run_id, spec_file, test_title, kind, filename, content_type, size_bytes, storage_key, created_at)
        VALUES (?, ?, ?, ?, 'visual_current', ?, 'image/png', ?, ?, ?)
      `).run(
        currentArtifactId,
        runId,
        specFile,
        testTitle || cleanName,
        `${safeSlug}.png`,
        currSaved.sizeBytes,
        currSaved.storageKey,
        now
      );

      if (diffSaved && diffArtifactId) {
        db.prepare(`
          INSERT INTO artifacts (id, run_id, spec_file, test_title, kind, filename, content_type, size_bytes, storage_key, created_at)
          VALUES (?, ?, ?, ?, 'visual_diff', ?, 'image/png', ?, ?, ?)
        `).run(
          diffArtifactId,
          runId,
          specFile,
          testTitle || cleanName,
          `${safeSlug}.diff.png`,
          diffSaved.sizeBytes,
          diffSaved.storageKey,
          now
        );
      }

      db.prepare(`
        INSERT INTO visual_snapshots (
          id, run_id, project_id, snapshot_key, name, spec_file, test_title,
          viewport, browser, branch, status,
          baseline_artifact_id, current_artifact_id, diff_artifact_id,
          current_sha256, diff_pixels, total_pixels, diff_ratio,
          threshold, max_diff_ratio, width, height, baseline_width, baseline_height, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        snapshotId,
        runId,
        run.project_id,
        snapKey,
        cleanName,
        specFile,
        testTitle || cleanName,
        viewport,
        browser,
        run.branch || 'main',
        status,
        baselineArtifactId,
        currentArtifactId,
        diffArtifactId,
        currHash,
        diffPixels,
        totalPixels,
        diffRatio,
        safeThreshold,
        safeMaxDiffRatio,
        currMeta.width,
        currMeta.height,
        baselineWidth,
        baselineHeight,
        now
      );

      db.exec('COMMIT');
    } catch (dbErr) {
      safeRollback(db);
      throw dbErr;
    }

    return db.prepare('SELECT * FROM visual_snapshots WHERE id = ?').get(snapshotId);
  } catch (err) {
    for (const k of writtenKeys) {
      try { artifactStore.delete?.(k); } catch { /* ignore */ }
    }
    throw err;
  }
}

/**
 * Approves (promotes to baseline) or rejects a visual snapshot.
 * Enforces maxVisualBaselines when introducing a brand-new baseline.
 */
export function reviewVisualSnapshot(db, {
  snapshotId,
  decision,
  reviewedBy = 'reviewer',
  reviewNote = '',
  maxVisualBaselines = Infinity,
  now = Date.now(),
}) {
  if (decision !== 'approve' && decision !== 'reject') {
    throw Object.assign(new Error('decision must be "approve" or "reject"'), { statusCode: 400 });
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const snap = db.prepare('SELECT * FROM visual_snapshots WHERE id = ?').get(snapshotId);
    if (!snap) {
      safeRollback(db);
      throw Object.assign(new Error(`Visual snapshot not found: ${snapshotId}`), { statusCode: 404 });
    }

    if (decision === 'approve' && Number.isFinite(maxVisualBaselines)) {
      const existing = db.prepare(
        'SELECT 1 FROM visual_baselines WHERE project_id = ? AND snapshot_key = ?'
      ).get(snap.project_id, snap.snapshot_key);
      if (!existing) {
        const baselineCount = db.prepare(
          'SELECT COUNT(*) AS cnt FROM visual_baselines WHERE project_id = ?'
        ).get(snap.project_id)?.cnt || 0;
        if (baselineCount >= maxVisualBaselines) {
          safeRollback(db);
          throw Object.assign(
            new Error(`Visual baseline limit reached (${maxVisualBaselines}). Upgrade license for more visual baselines.`),
            { statusCode: 403 }
          );
        }
      }
    }

    const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
    db.prepare(`
      UPDATE visual_snapshots
      SET status = ?, reviewed_by = ?, review_note = ?, reviewed_at = ?
      WHERE id = ?
    `).run(nextStatus, String(reviewedBy || 'reviewer').slice(0, 120), String(reviewNote || '').slice(0, 500), now, snapshotId);

    if (decision === 'approve') {
      db.prepare(`
        INSERT INTO visual_baselines (
          project_id, snapshot_key, name, viewport, browser, branch,
          artifact_id, sha256, width, height, approved_by, approved_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, snapshot_key) DO UPDATE SET
          branch = excluded.branch,
          artifact_id = excluded.artifact_id,
          sha256 = excluded.sha256,
          width = excluded.width,
          height = excluded.height,
          approved_by = excluded.approved_by,
          approved_at = excluded.approved_at,
          updated_at = excluded.updated_at
      `).run(
        snap.project_id,
        snap.snapshot_key,
        snap.name,
        snap.viewport,
        snap.browser,
        snap.branch,
        snap.current_artifact_id,
        snap.current_sha256,
        snap.width,
        snap.height,
        String(reviewedBy || 'reviewer').slice(0, 120),
        now,
        now
      );
    }

    db.exec('COMMIT');
    return db.prepare('SELECT * FROM visual_snapshots WHERE id = ?').get(snapshotId);
  } catch (err) {
    safeRollback(db);
    throw err;
  }
}

export function bulkApproveRunVisuals(db, {
  runId,
  reviewedBy = 'reviewer',
  reviewNote = 'Bulk approved',
  maxVisualBaselines = Infinity,
  now = Date.now(),
}) {
  const pending = db.prepare(`
    SELECT id FROM visual_snapshots
    WHERE run_id = ? AND status IN ('new', 'diff')
    ORDER BY created_at ASC
  `).all(runId);

  const approved = [];
  for (const row of pending) {
    approved.push(reviewVisualSnapshot(db, {
      snapshotId: row.id,
      decision: 'approve',
      reviewedBy,
      reviewNote,
      maxVisualBaselines,
      now,
    }));
  }
  return { runId, approvedCount: approved.length, snapshots: approved };
}

export function listVisualSnapshots(db, { projectId = 'default', runId = null, status = null, limit = 100 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100));
  const where = ['project_id = ?'];
  const params = [projectId];

  if (runId) {
    where.push('run_id = ?');
    params.push(runId);
  }
  if (status && status !== 'all') {
    if (status === 'pending') {
      where.push("status IN ('new', 'diff')");
    } else {
      where.push('status = ?');
      params.push(status);
    }
  }
  params.push(safeLimit);

  return db.prepare(`
    SELECT * FROM visual_snapshots
    WHERE ${where.join(' AND ')}
    ORDER BY CASE status WHEN 'diff' THEN 0 WHEN 'new' THEN 1 WHEN 'rejected' THEN 2 WHEN 'approved' THEN 3 ELSE 4 END,
             created_at DESC
    LIMIT ?
  `).all(...params);
}

export function listVisualBaselines(db, projectId = 'default') {
  return db.prepare(`
    SELECT * FROM visual_baselines
    WHERE project_id = ?
    ORDER BY updated_at DESC
  `).all(projectId);
}

export function getVisualSummary(db, runId) {
  const row = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'matched' THEN 1 ELSE 0 END) AS matched,
      SUM(CASE WHEN status = 'diff' THEN 1 ELSE 0 END) AS diffs,
      SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_snapshots,
      SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
      SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected
    FROM visual_snapshots
    WHERE run_id = ?
  `).get(runId);

  const diffs = row?.diffs || 0;
  const newSnapshots = row?.new_snapshots || 0;
  const rejected = row?.rejected || 0;

  return {
    total: row?.total || 0,
    matched: row?.matched || 0,
    diffs,
    newSnapshots,
    approved: row?.approved || 0,
    rejected,
    pendingReview: diffs + newSnapshots,
    visualCheckPassed: diffs === 0 && rejected === 0,
  };
}
