// SPDX-License-Identifier: MIT
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CreemAdapter, openBillingDb, processBillingWebhook, deliverLicenseEmail, exportComplianceAuditCsv } from './creem.mjs';
import { TIERS } from '../../server/src/license.mjs';

const MAX_WEBHOOK_BYTES = 1024 * 1024; // 1 MB cap

function constantTimeEquals(a, b) {
  const ha = crypto.createHash('sha256').update(String(a || '')).digest();
  const hb = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function send413(req, res) {
  if (res.headersSent) return;
  res.writeHead(413, { 'content-type': 'application/json', connection: 'close' });
  res.once('finish', () => req.socket?.destroy());
  res.end(JSON.stringify({ error: 'Payload too large' }));
}

export function createBillingServer(options = {}) {
  const db = options.db || openBillingDb(options.dbPath || ':memory:');
  const privateKeyPem = options.privateKeyPem !== undefined
    ? options.privateKeyPem
    : (process.env.SHARDPULSE_LICENSE_PRIVATE_KEY_FILE
      ? fs.readFileSync(process.env.SHARDPULSE_LICENSE_PRIVATE_KEY_FILE, 'utf8')
      : process.env.SHARDPULSE_LICENSE_PRIVATE_KEY || '');
  const adminToken = options.adminToken !== undefined ? options.adminToken : (process.env.BILLING_ADMIN_TOKEN || '');
  const webhookSecret = options.creemWebhookSecret !== undefined
    ? options.creemWebhookSecret
    : (process.env.CREEM_WEBHOOK_SECRET || '');

  if (!options.adapter && !webhookSecret) {
    throw new Error('CREEM_WEBHOOK_SECRET is required (refusing to start with an insecure default)');
  }
  if (!privateKeyPem) {
    throw new Error('SHARDPULSE_LICENSE_PRIVATE_KEY or SHARDPULSE_LICENSE_PRIVATE_KEY_FILE is required');
  }

  const adapter = options.adapter || new CreemAdapter({
    webhookSecret,
    productTierMap: options.productTierMap || {
      [process.env.CREEM_PRODUCT_TEAM || 'prod_9yKr6FLLOpCaCAelHLAsH']: TIERS.TEAM,
      [process.env.CREEM_PRODUCT_BUSINESS || 'prod_1wsUhcugZVvUm7WbjaYRcl']: TIERS.BUSINESS,
    },
  });

  const deliverFn = options.deliverLicense || deliverLicenseEmail;

  const server = http.createServer((req, res) => {
    const declaredLen = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_WEBHOOK_BYTES) {
      req.pause();
      send413(req, res);
      return;
    }

    const chunks = [];
    let total = 0;
    let tooLarge = false;

    req.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Request stream error' }));
      }
    });

    req.on('data', (c) => {
      if (tooLarge) return;
      total += c.length;
      if (total > MAX_WEBHOOK_BYTES) {
        tooLarge = true;
        req.pause();
        send413(req, res);
        return;
      }
      chunks.push(c);
    });

    req.on('end', async () => {
      if (tooLarge) return;
      try {
        const rawBody = Buffer.concat(chunks);
        // Never interpolate untrusted req.headers.host into new URL()
        const url = new URL(req.url || '/', 'http://localhost');

        if (req.method === 'GET' && url.pathname === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok' }));
          return;
        }

        if (req.method === 'POST' && url.pathname === '/webhooks/creem') {
          const out = processBillingWebhook(db, adapter, rawBody, req.headers, privateKeyPem);
          let delivery = null;
          let transientFailure = false;

          if (out.issued) {
            try {
              delivery = await deliverFn(out.issued);
              db.prepare('UPDATE issued_licenses SET delivery_status = ? WHERE id = ?')
                .run(delivery?.delivered ? 'delivered' : (delivery?.reason || 'failed'), out.issued.id);
              if (!delivery?.delivered && delivery?.transient) transientFailure = true;
            } catch {
              db.prepare("UPDATE issued_licenses SET delivery_status = 'failed' WHERE id = ?").run(out.issued.id);
              transientFailure = true;
            }
          }

          // Return 502 on transient email delivery outage so Creem retries and delivers the existing saved key
          if (transientFailure) {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
              error: 'License saved but email delivery failed transiently; retry requested',
              issuedLicenseId: out.issued?.id || null,
            }));
            return;
          }

          // Never echo the raw signed licenseKey back into Creem's webhook HTTP logs
          const safeResponse = {
            duplicate: out.duplicate,
            retryDelivery: out.retryDelivery,
            eventId: out.eventId,
            eventType: out.eventType,
            issuedLicenseId: out.issued?.id || null,
            tier: out.issued?.tier || null,
            delivered: Boolean(delivery?.delivered),
          };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(safeResponse));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/admin/audit.csv') {
          const authHeader = String(req.headers.authorization || '');
          const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
          if (!adminToken || !bearer || !constantTimeEquals(bearer, adminToken)) {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return;
          }
          const csv = exportComplianceAuditCsv(db);
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'x-content-type-options': 'nosniff',
          });
          res.end(csv);
          return;
        }

        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(err.statusCode || 400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: err.message || 'Bad request' }));
        }
      }
    });
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  return { server, db };
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const port = Number(process.env.BILLING_PORT || 4200);
  const dataDir = path.resolve(process.env.BILLING_DATA_DIR || '.billing-data');
  const { server, db } = createBillingServer({ dbPath: path.join(dataDir, 'billing.sqlite') });
  server.listen(port, '0.0.0.0', () => {
    console.log(`[ShardPulse Billing] Listening on :${port}`);
  });
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.closeIdleConnections?.();
    server.close(() => {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
      try { db.close(); } catch { /* ignore */ }
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
