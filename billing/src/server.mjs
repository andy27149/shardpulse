import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { CreemAdapter, openBillingDb, processBillingWebhook, exportComplianceAuditCsv } from './creem.mjs';
import { TIERS } from '../../server/src/license.mjs';

export function createBillingServer(options = {}) {
  const db = options.db || openBillingDb(options.dbPath || ':memory:');
  const privateKeyPem = options.privateKeyPem || (process.env.SHARDPULSE_LICENSE_PRIVATE_KEY_FILE
    ? fs.readFileSync(process.env.SHARDPULSE_LICENSE_PRIVATE_KEY_FILE, 'utf8')
    : process.env.SHARDPULSE_LICENSE_PRIVATE_KEY || '');
  const adminToken = options.adminToken || process.env.BILLING_ADMIN_TOKEN || '';

  const adapter = options.adapter || new CreemAdapter({
    webhookSecret: options.creemWebhookSecret || process.env.CREEM_WEBHOOK_SECRET || 'whsec_test_secret',
    productTierMap: options.productTierMap || {
      [process.env.CREEM_PRODUCT_TEAM || 'prod_9yKr6FLLOpCaCAelHLAsH']: TIERS.TEAM,
      [process.env.CREEM_PRODUCT_BUSINESS || 'prod_1wsUhcugZVvUm7WbjaYRcl']: TIERS.BUSINESS,
    },
  });

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks);
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost:4200'}`);

      if (req.method === 'POST' && url.pathname === '/webhooks/creem') {
        try {
          const out = processBillingWebhook(db, adapter, rawBody, req.headers, privateKeyPem);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(out));
        } catch (err) {
          res.writeHead(err.statusCode || 500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/admin/audit.csv') {
        if (adminToken && req.headers.authorization !== `Bearer ${adminToken}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        const csv = exportComplianceAuditCsv(db);
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8' });
        res.end(csv);
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });

  return { server, db };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  const port = Number(process.env.BILLING_PORT || 4200);
  const dataDir = path.resolve(process.env.BILLING_DATA_DIR || '.billing-data');
  const { server } = createBillingServer({ dbPath: path.join(dataDir, 'billing.sqlite') });
  server.listen(port, '0.0.0.0', () => {
    console.log(`[ShardPulse Billing] Listening on :${port}`);
  });
}
