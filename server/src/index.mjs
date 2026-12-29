import path from 'node:path';
import { createShardPulseApp } from './app.mjs';

const port = Number(process.env.PORT || 4100);
const host = process.env.HOST || '0.0.0.0';
const dataDir = path.resolve(process.env.SHARDPULSE_DATA_DIR || '.shardpulse-data');

const { server, db } = createShardPulseApp({
  dbPath: path.join(dataDir, 'shardpulse.sqlite'),
  artifactsDir: path.join(dataDir, 'artifacts'),
});

server.listen(port, host, () => {
  const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  console.log(`[ShardPulse] Listening on http://${host}:${port} (data: ${dataDir}, RSS: ${rssMb} MB)`);
});

function shutdown() {
  console.log('[ShardPulse] Shutting down gracefully...');
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
