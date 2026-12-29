// SPDX-License-Identifier: MIT
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PaymentAdapter } from './adapter.mjs';
import { signLicense, TIERS } from '../../server/src/license.mjs';

const RENEWAL_GRACE_MS = 14 * 86_400_000; // 14-day renewal grace buffer so CI never breaks at period boundary

/**
 * Verified Creem.io MoR webhook adapter:
 * - Signature header: `creem-signature` (hex HMAC-SHA256 of untouched raw request body)
 * - Envelope: { id, eventType, created_at, object }
 * - Events: checkout.completed, subscription.paid, subscription.canceled
 * - Strictly requires mapped product_id (no untrusted metadata tier escalation).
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
    const mappedTier = this.productTierMap[productId] || null;
    const customer = obj.customer || {};

    return {
      eventId: env.id,
      eventType: env.eventType,
      createdAt: env.created_at || Date.now(),
      provider: 'creem',
      checkoutId: obj.id || '',
      subscriptionId: obj.subscription_id || (env.eventType?.startsWith('subscription.') ? obj.id : ''),
      productId,
      tier: mappedTier,
      customerEmail: customer.email || obj.metadata?.email || '',
      customerOrg: obj.metadata?.org || customer.name || customer.email || 'Unknown Org',
      amountCents: Number(obj.amount ?? obj.product?.price ?? 0) || 0,
      currency: String(obj.currency || obj.product?.currency || 'USD').toUpperCase(),
      buyerCountry: String(customer.country || obj.billing_country || '').toUpperCase(),
      periodEndIso: obj.current_period_end_date || null,
      raw: env,
    };
  }
}

export function openBillingDb(dbPath = ':memory:') {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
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
      amount_cents INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      buyer_country TEXT NOT NULL DEFAULT '',
      license_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      delivery_status TEXT NOT NULL DEFAULT 'pending',
      issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      canceled_at TEXT
    );
  `);
  return db;
}

function safeRollback(db) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
}

/**
 * Optional Resend transactional email delivery for issued Ed25519 keys.
 */
export async function deliverLicenseEmail(issued, {
  resendApiKey = process.env.RESEND_API_KEY || '',
  fromEmail = process.env.BILLING_FROM_EMAIL || 'ShardPulse <licenses@shardpulse.dstchecker.com>',
} = {}) {
  if (!resendApiKey || !issued?.email) {
    return { delivered: false, reason: resendApiKey ? 'missing_email' : 'no_email_provider' };
  }
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${resendApiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [issued.email],
      subject: `Your ShardPulse ${issued.tier.toUpperCase()} Offline License Key`,
      text: [
        `Thank you for purchasing ShardPulse ${issued.tier.toUpperCase()}!`,
        '',
        'Your offline Ed25519 license key (valid until ' + issued.expiresAt + '):',
        '',
        issued.licenseKey,
        '',
        'Activate via:',
        '1. Docker env: SHARDPULSE_LICENSE_KEY="' + issued.licenseKey + '"',
        '2. Or paste into the License & MCP tab on your ShardPulse dashboard.',
        '',
        'Docs: https://shardpulse.dstchecker.com/docs',
      ].join('\n'),
    }),
  });
  return { delivered: resp.ok, status: resp.status };
}

/**
 * Idempotent billing webhook processor:
 * 1. Verifies HMAC-SHA256 signature on untouched raw body.
 * 2. Deduplicates retries by Creem event_id AND avoids double-minting across checkout.completed + subscription.active.
 * 3. Strictly validates product_id -> tier mapping (no untrusted metadata tier escalation).
 * 4. Issues signed Ed25519 offline license keys with 14-day renewal grace buffer and records full audit proof.
 */
export function processBillingWebhook(db, adapter, rawBody, headers, privateKeyPem) {
  if (!adapter.verifySignature(rawBody, headers)) {
    throw Object.assign(new Error('Invalid webhook signature'), { statusCode: 401 });
  }
  if (!privateKeyPem) {
    throw Object.assign(new Error('License signing private key not configured'), { statusCode: 500 });
  }

  const evt = adapter.parseEvent(rawBody);
  if (!evt.eventId || !evt.eventType) {
    throw Object.assign(new Error('Missing event id or eventType'), { statusCode: 400 });
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const dup = db.prepare('SELECT event_id FROM webhook_events WHERE event_id = ?').get(evt.eventId);
    if (dup) {
      db.exec('COMMIT');
      return { duplicate: true, eventId: evt.eventId, issued: null };
    }

    db.prepare(`
      INSERT INTO webhook_events (event_id, provider, event_type, processed_at)
      VALUES (?, ?, ?, ?)
    `).run(evt.eventId, evt.provider, evt.eventType, Date.now());

    let issued = null;
    const isIssuingEvent = evt.eventType === 'checkout.completed' || evt.eventType === 'subscription.paid';

    if (isIssuingEvent) {
      if (!evt.tier || (evt.tier !== TIERS.TEAM && evt.tier !== TIERS.BUSINESS)) {
        safeRollback(db);
        throw Object.assign(new Error(`Unmapped or invalid product_id: ${evt.productId}`), { statusCode: 400 });
      }

      // Deduplicate initial issuance by checkout_id
      const existingCheckout = evt.checkoutId
        ? db.prepare('SELECT * FROM issued_licenses WHERE checkout_id = ?').get(evt.checkoutId)
        : null;

      if (existingCheckout && evt.eventType === 'checkout.completed') {
        db.exec('COMMIT');
        return { duplicate: true, eventId: evt.eventId, issued: null };
      }

      const issuedAt = new Date().toISOString();
      const baseEndMs = evt.periodEndIso && !Number.isNaN(Date.parse(evt.periodEndIso))
        ? Date.parse(evt.periodEndIso)
        : Date.now() + 31 * 86_400_000;
      const expiresAt = new Date(baseEndMs + RENEWAL_GRACE_MS).toISOString();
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
          amount_cents, currency, buyer_country, license_key, status, delivery_status, issued_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'queued', ?, ?)
      `).run(
        licenseId,
        evt.provider,
        evt.checkoutId,
        evt.subscriptionId || '',
        evt.productId || '',
        evt.tier,
        evt.customerOrg,
        evt.customerEmail,
        evt.amountCents,
        evt.currency,
        evt.buyerCountry,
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
    safeRollback(db);
    throw err;
  }
}

/**
 * Neutralizes CSV spreadsheet formula injection (=, +, -, @, tab, CR) and escapes quotes.
 */
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * Exports a clean CSV compliance ledger of all digital software sales & license deliveries
 * (for China cross-border Alipay / bank income-source proof & annual IIT reconciliation).
 */
export function exportComplianceAuditCsv(db) {
  const rows = db.prepare(`
    SELECT id, provider, checkout_id, subscription_id, product_id, tier, org, email,
           amount_cents, currency, buyer_country, status, delivery_status, issued_at, expires_at, canceled_at
    FROM issued_licenses
    ORDER BY issued_at DESC
  `).all();

  const header = 'license_id,provider,checkout_id,subscription_id,product_id,tier,org,email,amount_cents,currency,buyer_country,status,delivery_status,issued_at,expires_at,canceled_at';
  const lines = rows.map((r) => [
    r.id, r.provider, r.checkout_id, r.subscription_id, r.product_id,
    r.tier, r.org, r.email, r.amount_cents, r.currency, r.buyer_country,
    r.status, r.delivery_status, r.issued_at, r.expires_at, r.canceled_at,
  ].map(csvCell).join(','));

  return [header, ...lines].join('\n');
}
