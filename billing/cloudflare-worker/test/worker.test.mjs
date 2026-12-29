// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker, { signLicenseWebCrypto, verifyCreemSignatureWebCrypto } from '../src/worker.mjs';
import { generateLicenseKeyPair, verifyLicense } from '../../../server/src/license.mjs';
import { openBillingDb } from '../../src/creem.mjs';

/**
 * Minimal Cloudflare D1 adapter backed by in-memory node:sqlite so we can
 * run full end-to-end Worker tests locally in Node without Wrangler/network!
 */
function createMockD1(sqliteDb) {
  return {
    prepare(sql) {
      const stmt = sqliteDb.prepare(sql);
      return {
        bind(...params) {
          return {
            async first() { return stmt.get(...params) ?? null; },
            async all() { return { results: stmt.all(...params) }; },
            async run() { return stmt.run(...params); },
          };
        },
        async first() { return stmt.get() ?? null; },
        async all() { return { results: stmt.all() }; },
        async run() { return stmt.run(); },
      };
    },
  };
}

test('Cloudflare Worker WebCrypto Ed25519 signing, Creem HMAC, deduplication, /success page, and /admin/audit.csv work end-to-end', async () => {
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
  const sqliteDb = openBillingDb(':memory:');
  const env = {
    DB: createMockD1(sqliteDb),
    CREEM_WEBHOOK_SECRET: 'whsec_worker_test_123',
    SHARDPULSE_LICENSE_PRIVATE_KEY: privateKeyPem,
    BILLING_ADMIN_TOKEN: 'worker-admin-secret',
    CREEM_PRODUCT_TEAM: 'prod_9yKr6FLLOpCaCAelHLAsH',
    CREEM_PRODUCT_BUSINESS: 'prod_1wsUhcugZVvUm7WbjaYRcl',
  };

  try {
    // 1. WebCrypto Ed25519 signed key verifies against server/src/license.mjs!
    const directKey = await signLicenseWebCrypto({
      tier: 'business',
      org: 'Edge Corp',
      email: 'ops@edge.dev',
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    }, privateKeyPem);
    const verified = verifyLicense(directKey, publicKeyPem);
    assert.equal(verified.valid, true);
    assert.equal(verified.tier, 'business');
    assert.equal(verified.payload.maxInstances, 5);

    // 2. /health works
    const healthRes = await worker.fetch(new Request('https://billing.example/health'), env);
    assert.equal(healthRes.status, 200);

    // 3. Creem webhook -> signs key, stores in D1, rejects duplicate initial subscription.paid
    const payload = JSON.stringify({
      id: 'evt_w_1',
      eventType: 'checkout.completed',
      object: {
        id: 'chk_w_1',
        subscription_id: 'sub_w_1',
        product_id: 'prod_9yKr6FLLOpCaCAelHLAsH',
        amount: 9900,
        currency: 'USD',
        customer: { email: 'buyer@acme.dev', name: 'Acme Dev', country: 'US' },
      },
    });
    const sig = crypto.createHmac('sha256', env.CREEM_WEBHOOK_SECRET).update(payload).digest('hex');
    assert.equal(await verifyCreemSignatureWebCrypto(payload, sig, env.CREEM_WEBHOOK_SECRET), true);

    const whRes = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig },
      body: payload,
    }), env);
    assert.equal(whRes.status, 200);
    const whJson = await whRes.json();
    assert.equal(whJson.duplicate, false);
    assert.equal(whJson.tier, 'team');
    assert.equal(whJson.licenseKey, undefined);

    // Initial subscription.paid arriving seconds later for the same subscription does NOT double-mint
    const initPaid = JSON.stringify({
      id: 'evt_w_2',
      eventType: 'subscription.paid',
      object: {
        id: 'sub_w_1',
        subscription_id: 'sub_w_1',
        product_id: 'prod_9yKr6FLLOpCaCAelHLAsH',
        customer: { email: 'buyer@acme.dev', name: 'Acme Dev', country: 'US' },
      },
    });
    const paidSig = crypto.createHmac('sha256', env.CREEM_WEBHOOK_SECRET).update(initPaid).digest('hex');
    const paidRes = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': paidSig },
      body: initPaid,
    }), env);
    const paidJson = await paidRes.json();
    assert.equal(paidJson.duplicate, true);

    // 4. /success?checkout_id=chk_w_1 renders valid SP1 key for 1-click copy
    const succRes = await worker.fetch(new Request('https://billing.example/success?checkout_id=chk_w_1'), env);
    assert.equal(succRes.status, 200);
    const succHtml = await succRes.text();
    assert.match(succHtml, /SP1\./);
    assert.match(succHtml, /Acme Dev/);

    // 5. /admin/audit.csv requires Bearer token and exports row
    const unauth = await worker.fetch(new Request('https://billing.example/admin/audit.csv'), env);
    assert.equal(unauth.status, 401);
    const csvRes = await worker.fetch(new Request('https://billing.example/admin/audit.csv', {
      headers: { authorization: 'Bearer worker-admin-secret' },
    }), env);
    assert.equal(csvRes.status, 200);
    assert.match(await csvRes.text(), /"buyer@acme\.dev"/);
  } finally {
    sqliteDb.close();
  }
});
