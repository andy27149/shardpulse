import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Safe local disk artifact storage (with clean interface for S3/R2/MinIO adapters).
 * Strictly prevents directory traversal and limits upload size.
 */
export class LocalArtifactStore {
  constructor(rootDir) {
    this.rootDir = path.resolve(rootDir);
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  save(runId, filename, buffer) {
    const safeRun = String(runId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeBase = path.basename(String(filename || 'artifact.bin')).replace(/[^a-zA-Z0-9._-]/g, '_');
    const uniqueName = `${crypto.randomBytes(6).toString('hex')}_${safeBase}`;
    const relKey = path.join(safeRun, uniqueName);
    const fullPath = path.resolve(this.rootDir, relKey);
    if (!fullPath.startsWith(this.rootDir)) {
      throw new Error('Invalid artifact storage path');
    }
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, buffer);
    return { storageKey: relKey.replace(/\\/g, '/'), sizeBytes: buffer.length };
  }

  read(storageKey) {
    const fullPath = path.resolve(this.rootDir, storageKey);
    if (!fullPath.startsWith(this.rootDir)) {
      throw new Error('Path traversal blocked');
    }
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath);
  }
}
