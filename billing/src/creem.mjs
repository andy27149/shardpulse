import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PaymentAdapter } from './adapter.mjs';
import { signLicense, TIERS } from '../../server/src/license.mjs';

/**
 * Verified Creem.io MoR webhook adapter:
 * - Signature header: `creem-signature` (hex HMAC-SHA256 of untouched raw request body)
 * - Envelope: { id, eventType, created_at, object }
 * - Events: checkout.completed, subscription.active, subscription.canceled
 */
export class CreemAdapter extends PaymentAdapter {
  constructor({ webhookSecret, productTierMap = {} }) {
    super();
    if (!webhookSecret) throw new Error('Creem webhookSecret is required');
    this.webhookSecret = webhookSecret;
    this.productTierMap = productTierMap;
  }

  get providerName() {
    return 'creem';
  }

  verifySignature(rawBody, headers) {
    const sig = headers['creem-signature'] || headers['Creem-Signature'];
    if (!sig || typeof sig !== 'string') return false;

    const computed = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');

    const sigBuf = Buffer.from(sig.trim(), 'utf8');
    const compBuf = Buffer.from(computed, 'utf8');
    if (sigBuf.length !== compBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, compBuf);
  }

  parseEvent(rawBody) {
    const env = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
    const obj = env.object || {};
    const productId = obj.product_id || obj.product?.id || '';
    const tier = this.productTierMap[productId] || obj.metadata?.tier || TIERS.TEAM;
    const customer = obj.customer || {};

    return {
      eventId: env.id,
      eventType: env.eventType,
      createdAt: env.created_at || Date.now(),
      provider: 'creem',
      checkoutId: obj.id || '',
      subscriptionId: obj.subscription_id || (env.eventType?.startsWith('subscription.') ? obj.id : ''),
      productId,
      tier,
      customerEmail: customer.email || obj.metadata?.email || '',
      customerOrg: obj.metadata?.org || customer.name || customer.email || 'Unknown Org',
      periodEndIso: obj.current_period_end_date || null,
      raw: env,
    };
  }
}

export function openBillingDb(dbPath = ':memory:') {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_events (
      event_id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      event_type TEXT NOT NULL,
      processed_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS issued_licenses (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      checkout_id TEXT NOT NULL,
      subscription_id TEXT NOT NULL DEFAULT '',
      product_id TEXT NOT NULL DEFAULT '',
      tier TEXT NOT NULL,
      org TEXT NOT NULL,
      email TEXT NOT NULL,
      license_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      canceled_at TEXT
    );
  `);
  return db;
}

/**
 * Idempotent billing webhook processor:
 * 1. Verifies HMAC-SHA256 signature on untouched raw body.
 * 2. Deduplicates retries by Creem event_id.
 * 3. Issues signed Ed25519 offline license keys and records full audit proof.
 */
export function processBillingWebhook(db, adapter, rawBody, headers, privateKeyPem) {
  if (!adapter.verifySignature(rawBody, headers)) {
    const err = new Error('Invalid webhook signature');
    err.statusCode = 401;
    throw err;
  }

  const evt = adapter.parseEvent(rawBody);
  if (!evt.eventId || !evt.eventType) {
    const err = new Error('Missing event id or eventType');
    err.statusCode = 400;
    throw err;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const dup = db.prepare('SELECT event_id FROM webhook_events WHERE event_id = ?').get(evt.eventId);
    if (dup) {
      db.exec('COMMIT');
      return { duplicate: true, eventId: evt.eventId, licenseKey: null };
    }

    db.prepare(`
      INSERT INTO webhook_events (event_id, provider, event_type, processed_at)
      VALUES (?, ?, ?, ?)
    `).run(evt.eventId, evt.provider, evt.eventType, Date.now());

    let issued = null;

    if (evt.eventType === 'checkout.completed' || evt.eventType === 'subscription.active') {
      const issuedAt = new Date().toISOString();
      const expiresAt = evt.periodEndIso || new Date(Date.now() + 35 * 86400_000).toISOString();
      const licenseId = `lic_${crypto.randomBytes(8).toString('hex')}`;
      const licenseKey = signLicense({
        id: licenseId,
        tier: evt.tier,
        org: evt.customerOrg,
        email: evt.customerEmail,
        issuedAt,
        expiresAt,
      }, privateKeyPem);

      db.prepare(`
        INSERT INTO issued_licenses (
          id, provider, checkout_id, subscription_id, product_id, tier, org, email,
          license_key, status, issued_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        licenseId,
        evt.provider,
        evt.checkoutId,
        evt.subscriptionId || '',
        evt.productId || '',
        evt.tier,
        evt.customerOrg,
        evt.customerEmail,
        licenseKey,
        issuedAt,
        expiresAt
      );
      issued = { id: licenseId, tier: evt.tier, org: evt.customerOrg, email: evt.customerEmail, expiresAt, licenseKey };
    } else if (evt.eventType === 'subscription.canceled' && evt.subscriptionId) {
      db.prepare(`
        UPDATE issued_licenses
        SET status = 'canceled', canceled_at = ?
        WHERE subscription_id = ?
      `).run(new Date().toISOString(), evt.subscriptionId);
    }

    db.exec('COMMIT');
    return { duplicate: false, eventId: evt.eventId, eventType: evt.eventType, issued };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Exports a clean CSV compliance ledger of all digital software sales & license deliveries
 * (useful for cross-border Alipay / bank income-source proof checks).
 */
export function exportComplianceAuditCsv(db) {
  const rows = db.prepare(`
    SELECT id, provider, checkout_id, subscription_id, product_id, tier, org, email, status, issued_at, expires_at, canceled_at
    FROM issued_licenses
    ORDER BY issued_at DESC
  `).all();

  const header = 'license_id,provider,checkout_id,subscription_id,product_id,tier,org,email,status,issued_at,expires_at,canceled_at';
  const escape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = rows.map((r) => [
    r.id, r.provider, r.checkout_id, r.subscription_id, r.product_id,
    r.tier, r.org, r.email, r.status, r.issued_at, r.expires_at, r.canceled_at,
  ].map(escape).join(','));

  return [header, ...lines].join('\n');
}
