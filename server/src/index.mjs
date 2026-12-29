// SPDX-License-Identifier: MIT
import path from 'node:path';
import { createShardPulseApp } from './app.mjs';

const port = Number(process.env.PORT || 4100);
const host = process.env.HOST || '0.0.0.0';
const dataDir = path.resolve(process.env.SHARDPULSE_DATA_DIR || '.shardpulse-data');

if (process.env.NODE_ENV === 'production' && !process.env.SHARDPULSE_API_TOKEN) {
  console.warn('[ShardPulse] WARNING: SHARDPULSE_API_TOKEN is not set. Set SHARDPULSE_API_TOKEN before exposing ShardPulse outside localhost/private VPC.');
}

const { server, db } = createShardPulseApp({
  dbPath: path.join(dataDir, 'shardpulse.sqlite'),
  artifactsDir: path.join(dataDir, 'artifacts'),
});

server.listen(port, host, () => {
  const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  console.log(`[ShardPulse] Listening on http://${host}:${port} (data: ${dataDir}, RSS: ${rssMb} MB)`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[ShardPulse] Received ${signal}, draining connections gracefully...`);

  const forceTimer = setTimeout(() => {
    server.closeAllConnections?.();
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
    process.exit(0);
  }, 5000);
  if (forceTimer.unref) forceTimer.unref();

  server.closeIdleConnections?.();
  server.close(() => {
    clearTimeout(forceTimer);
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
