// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Safe local disk artifact storage with streaming upload/download,
 * strict sibling-directory path traversal defense, clean temp-file cleanup,
 * and empty-directory removal during retention pruning.
 */
export class LocalArtifactStore {
  constructor(rootDir) {
    this.rootDir = path.resolve(rootDir);
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  _assertInsideRoot(targetPath) {
    const resolved = path.resolve(targetPath);
    if (resolved !== this.rootDir && !resolved.startsWith(this.rootDir + path.sep)) {
      throw Object.assign(new Error('Path traversal blocked'), { statusCode: 400 });
    }
    return resolved;
  }

  _allocatePaths(runId, filename) {
    const safeRun = String(runId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeBase = path.basename(String(filename || 'artifact.bin')).replace(/[^a-zA-Z0-9._-]/g, '_');
    const uniqueName = `${crypto.randomBytes(6).toString('hex')}_${safeBase}`;
    const relKey = path.join(safeRun, uniqueName);
    const fullPath = this._assertInsideRoot(path.resolve(this.rootDir, relKey));
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    return { relKey: relKey.replace(/\\/g, '/'), fullPath };
  }

  save(runId, filename, buffer) {
    const { relKey, fullPath } = this._allocatePaths(runId, filename);
    fs.writeFileSync(fullPath, buffer);
    return { storageKey: relKey, sizeBytes: buffer.length };
  }

  /**
   * Streams an incoming HTTP request directly to disk via temp file + atomic rename.
   * Fast-fails on oversized Content-Length, cleans up temp files safely on Windows & POSIX,
   * and settles cleanly if the upload socket aborts mid-stream.
   */
  saveStream(runId, filename, readableStream, maxBytes = 100 * 1024 * 1024) {
    const declaredLen = Number(readableStream?.headers?.['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      return Promise.reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
    }

    const { relKey, fullPath } = this._allocatePaths(runId, filename);
    const tmpPath = `${fullPath}.tmp_${crypto.randomBytes(4).toString('hex')}`;

    return new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmpPath);
      let total = 0;
      let settled = false;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        ws.once('close', () => {
          try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        });
        ws.destroy();
        reject(err);
      };

      readableStream.on('data', (chunk) => {
        if (settled) return;
        total += chunk.length;
        if (total > maxBytes) {
          readableStream.pause();
          fail(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
          return;
        }
        if (!ws.write(chunk)) {
          readableStream.pause();
          ws.once('drain', () => {
            if (!settled) readableStream.resume();
          });
        }
      });

      readableStream.on('end', () => {
        if (!settled) ws.end();
      });
      readableStream.on('close', () => {
        if (!settled && !readableStream.complete) {
          fail(Object.assign(new Error('Upload stream aborted prematurely'), { statusCode: 499 }));
        }
      });
      readableStream.on('error', fail);
      ws.on('error', fail);
      ws.on('finish', () => {
        if (settled) return;
        try {
          fs.renameSync(tmpPath, fullPath);
          settled = true;
          resolve({ storageKey: relKey, sizeBytes: total });
        } catch (err) {
          fail(err);
        }
      });
    });
  }

  resolveExistingFile(storageKey) {
    const fullPath = this._assertInsideRoot(path.resolve(this.rootDir, storageKey));
    if (!fs.existsSync(fullPath)) return null;
    const st = fs.statSync(fullPath);
    if (!st.isFile()) return null;
    return { fullPath, sizeBytes: st.size };
  }

  read(storageKey) {
    const info = this.resolveExistingFile(storageKey);
    if (!info) return null;
    return fs.readFileSync(info.fullPath);
  }

  createReadStream(storageKey) {
    const info = this.resolveExistingFile(storageKey);
    if (!info) return null;
    return { stream: fs.createReadStream(info.fullPath), sizeBytes: info.sizeBytes };
  }

  delete(storageKey) {
    if (!storageKey) return false;
    const fullPath = this._assertInsideRoot(path.resolve(this.rootDir, storageKey));
    if (!fs.existsSync(fullPath)) return false;
    try {
      fs.unlinkSync(fullPath);
      const parentDir = path.dirname(fullPath);
      if (parentDir !== this.rootDir && parentDir.startsWith(this.rootDir + path.sep)) {
        try {
          if (fs.readdirSync(parentDir).length === 0) fs.rmdirSync(parentDir);
        } catch { /* ignore non-empty or race */ }
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Sweeps stale `.tmp_*` files older than maxAgeMs left behind by abrupt process kills.
   */
  sweepStaleTempFiles(maxAgeMs = 3_600_000, now = Date.now()) {
    let removed = 0;
    if (!fs.existsSync(this.rootDir)) return removed;
    for (const entry of fs.readdirSync(this.rootDir, { withFileTypes: true })) {
      const full = path.join(this.rootDir, entry.name);
      if (entry.isDirectory()) {
        for (const child of fs.readdirSync(full, { withFileTypes: true })) {
          if (!child.isFile() || !child.name.includes('.tmp_')) continue;
          const childPath = path.join(full, child.name);
          try {
            const st = fs.statSync(childPath);
            if (now - st.mtimeMs > maxAgeMs) {
              fs.unlinkSync(childPath);
              removed += 1;
            }
          } catch { /* ignore */ }
        }
        try {
          if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
        } catch { /* ignore */ }
      }
    }
    return removed;
  }
}

/**
 * Deletes expired runs and unreferenced artifacts older than retentionDays.
 * - Preserves artifacts still referenced by active visual_baselines OR by non-expired visual_snapshots.
 * - Prunes heavy trace/video artifacts even from runs that own a pinned baseline so disk stays bounded.
 * - Removes empty run directories, sweeps stale temp files, and checkpoints WAL.
 */
export function pruneExpiredData(db, artifactStore, retentionDays = 30, now = Date.now()) {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return { prunedRuns: 0, prunedArtifacts: 0, sweptTemps: 0 };
  }
  const cutoff = now - Math.round(retentionDays * 86_400_000);

  // 1. Delete unreferenced artifacts belonging to expired runs (never deleting active baselines or recent snapshot refs)
  const disposableArts = db.prepare(`
    SELECT a.id, a.storage_key
    FROM artifacts a
    INNER JOIN runs r ON r.id = a.run_id
    WHERE r.started_at < ?
      AND a.id NOT IN (SELECT artifact_id FROM visual_baselines)
      AND a.id NOT IN (
        SELECT DISTINCT vs.baseline_artifact_id
        FROM visual_snapshots vs
        INNER JOIN runs r2 ON r2.id = vs.run_id
        WHERE r2.started_at >= ? AND vs.baseline_artifact_id IS NOT NULL
      )
  `).all(cutoff, cutoff);

  let prunedArtifacts = 0;
  if (disposableArts.length > 0) {
    const delArt = db.prepare('DELETE FROM artifacts WHERE id = ?');
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const a of disposableArts) delArt.run(a.id);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    for (const a of disposableArts) {
      if (artifactStore.delete(a.storage_key)) prunedArtifacts += 1;
    }
  }

  // 2. Delete expired runs that have zero protected artifacts remaining
  const oldRuns = db.prepare(`
    SELECT r.id FROM runs r
    WHERE r.started_at < ?
      AND NOT EXISTS (SELECT 1 FROM artifacts a WHERE a.run_id = r.id)
  `).all(cutoff);

  if (oldRuns.length > 0) {
    const delRun = db.prepare('DELETE FROM runs WHERE id = ?');
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of oldRuns) delRun.run(r.id);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  const sweptTemps = artifactStore.sweepStaleTempFiles?.(3_600_000, now) || 0;
  if (oldRuns.length > 0 || prunedArtifacts > 0) {
    try { db.exec('PRAGMA wal_checkpoint(PASSIVE);'); } catch { /* ignore */ }
  }

  return { prunedRuns: oldRuns.length, prunedArtifacts, sweptTemps };
}
