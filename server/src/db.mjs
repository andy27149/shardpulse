// SPDX-License-Identifier: MIT
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Opens and initializes the ShardPulse SQLite database in WAL mode.
 * Zero external native addons: uses Node's built-in node:sqlite.
 */
export function openDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      api_key_hash TEXT,
      flake_threshold REAL NOT NULL DEFAULT 0.25,
      flake_min_runs INTEGER NOT NULL DEFAULT 5,
      auto_quarantine INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      ci_build_id TEXT NOT NULL,
      branch TEXT NOT NULL DEFAULT 'main',
      commit_sha TEXT NOT NULL DEFAULT '',
      pr_number INTEGER,
      status TEXT NOT NULL DEFAULT 'running',
      total_specs INTEGER NOT NULL DEFAULT 0,
      completed_specs INTEGER NOT NULL DEFAULT 0,
      passed_tests INTEGER NOT NULL DEFAULT 0,
      failed_tests INTEGER NOT NULL DEFAULT 0,
      flaky_tests INTEGER NOT NULL DEFAULT 0,
      quarantined_failures INTEGER NOT NULL DEFAULT 0,
      skipped_tests INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_project_build
      ON runs(project_id, ci_build_id);

    CREATE TABLE IF NOT EXISTS shard_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      spec_file TEXT NOT NULL,
      estimated_ms INTEGER NOT NULL DEFAULT 10000,
      status TEXT NOT NULL DEFAULT 'pending',
      worker_id TEXT,
      attempt INTEGER NOT NULL DEFAULT 0,
      leased_at INTEGER,
      heartbeat_at INTEGER,
      completed_at INTEGER,
      actual_ms INTEGER,
      FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_shard_tasks_run_spec
      ON shard_tasks(run_id, spec_file);
    CREATE INDEX IF NOT EXISTS idx_shard_tasks_claim
      ON shard_tasks(run_id, status, estimated_ms DESC);

    CREATE TABLE IF NOT EXISTS spec_durations (
      project_id TEXT NOT NULL,
      spec_file TEXT NOT NULL,
      ewma_ms REAL NOT NULL,
      last_ms INTEGER NOT NULL,
      samples INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, spec_file)
    );

    CREATE TABLE IF NOT EXISTS test_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      spec_file TEXT NOT NULL,
      test_title TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      status TEXT NOT NULL,
      retries INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      worker_id TEXT,
      error_message TEXT,
      error_stack TEXT,
      quarantined INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_test_results_run
      ON test_results(run_id);
    CREATE INDEX IF NOT EXISTS idx_test_results_fp
      ON test_results(project_id, fingerprint, created_at DESC);

    CREATE TABLE IF NOT EXISTS quarantined_tests (
      project_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      spec_file TEXT NOT NULL,
      test_title TEXT NOT NULL,
      reason TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'auto',
      flake_rate REAL NOT NULL DEFAULT 0,
      total_runs INTEGER NOT NULL DEFAULT 0,
      quarantined_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, fingerprint)
    );

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      test_result_id INTEGER,
      spec_file TEXT NOT NULL DEFAULT '',
      test_title TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL,
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      storage_key TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_artifacts_run
      ON artifacts(run_id);

    CREATE TABLE IF NOT EXISTS visual_baselines (
      project_id TEXT NOT NULL,
      snapshot_key TEXT NOT NULL,
      name TEXT NOT NULL,
      viewport TEXT NOT NULL DEFAULT '1280x720',
      browser TEXT NOT NULL DEFAULT 'chromium',
      branch TEXT NOT NULL DEFAULT 'main',
      artifact_id TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      approved_by TEXT NOT NULL DEFAULT 'system',
      approved_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, snapshot_key),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS visual_snapshots (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      snapshot_key TEXT NOT NULL,
      name TEXT NOT NULL,
      spec_file TEXT NOT NULL DEFAULT '',
      test_title TEXT NOT NULL DEFAULT '',
      viewport TEXT NOT NULL DEFAULT '1280x720',
      browser TEXT NOT NULL DEFAULT 'chromium',
      branch TEXT NOT NULL DEFAULT 'main',
      status TEXT NOT NULL,
      baseline_artifact_id TEXT,
      current_artifact_id TEXT NOT NULL,
      diff_artifact_id TEXT,
      current_sha256 TEXT NOT NULL,
      diff_pixels INTEGER NOT NULL DEFAULT 0,
      total_pixels INTEGER NOT NULL DEFAULT 0,
      diff_ratio REAL NOT NULL DEFAULT 0,
      threshold REAL NOT NULL DEFAULT 0.1,
      max_diff_ratio REAL NOT NULL DEFAULT 0.001,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      baseline_width INTEGER,
      baseline_height INTEGER,
      reviewed_by TEXT,
      review_note TEXT,
      reviewed_at INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_visual_snapshots_run
      ON visual_snapshots(run_id);
    CREATE INDEX IF NOT EXISTS idx_visual_snapshots_project_status
      ON visual_snapshots(project_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  return db;
}

export function ensureDefaultProject(db, projectId = 'default', name = 'Default Project') {
  const existing = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (existing) return existing;
  const now = Date.now();
  db.prepare(`
    INSERT INTO projects (id, name, created_at)
    VALUES (?, ?, ?)
  `).run(projectId, name, now);
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
}

/**
 * Runs a synchronous SQLite write transaction (`BEGIN IMMEDIATE ... COMMIT`) with
 * bounded retry on transient SQLITE_BUSY / SQLITE_LOCKED contention, mapping exhausted
 * lock contention to HTTP 503 so clients can back off cleanly.
 */
export function withWriteTransaction(db, fn, maxAttempts = 4) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (err) {
      const busy = err?.errcode === 5 || err?.errcode === 6 || /database is locked/i.test(err?.message || '');
      if (busy && attempt < maxAttempts) continue;
      if (busy) {
        throw Object.assign(new Error('Database temporarily busy; please retry'), { statusCode: 503 });
      }
      throw err;
    }

    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      const busy = err?.errcode === 5 || err?.errcode === 6 || /database is locked/i.test(err?.message || '');
      if (busy && attempt < maxAttempts) continue;
      if (busy) {
        throw Object.assign(new Error('Database temporarily busy; please retry'), { statusCode: 503 });
      }
      throw err;
    }
  }
}
