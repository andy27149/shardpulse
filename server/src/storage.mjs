// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Safe local disk artifact storage with streaming upload/download,
 * strict sibling-directory path traversal defense, and deletion support for retention pruning.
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
   * Avoids buffering large trace/video uploads (up to 100 MB) in RAM.
   */
  saveStream(runId, filename, readableStream, maxBytes = 100 * 1024 * 1024) {
    const { relKey, fullPath } = this._allocatePaths(runId, filename);
    const tmpPath = `${fullPath}.tmp_${crypto.randomBytes(4).toString('hex')}`;

    return new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmpPath);
      let total = 0;
      let settled = false;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        ws.destroy();
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        reject(err);
      };

      readableStream.on('data', (chunk) => {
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
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Deletes runs older than retentionDays and removes unreferenced artifact files from disk.
 * Never deletes any artifact still referenced by an approved visual baseline.
 */
export function pruneExpiredData(db, artifactStore, retentionDays = 30, now = Date.now()) {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return { prunedRuns: 0, prunedArtifacts: 0 };
  }
  const cutoff = now - Math.round(retentionDays * 86_400_000);
  const oldRuns = db.prepare(`
    SELECT id FROM runs
    WHERE started_at < ?
      AND id NOT IN (
        SELECT DISTINCT a.run_id FROM artifacts a
        INNER JOIN visual_baselines vb ON vb.artifact_id = a.id
      )
  `).all(cutoff);

  if (oldRuns.length === 0) return { prunedRuns: 0, prunedArtifacts: 0 };

  let prunedArtifacts = 0;
  const delRunStmt = db.prepare('DELETE FROM runs WHERE id = ?');
  const getRunArts = db.prepare('SELECT id, storage_key FROM artifacts WHERE run_id = ?');

  for (const r of oldRuns) {
    const arts = getRunArts.all(r.id);
    delRunStmt.run(r.id);
    for (const a of arts) {
      if (artifactStore.delete(a.storage_key)) prunedArtifacts += 1;
    }
  }

  return { prunedRuns: oldRuns.length, prunedArtifacts };
}
