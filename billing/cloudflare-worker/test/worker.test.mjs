// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker, { signLicenseWebCrypto, verifyCreemSignatureWebCrypto } from '../src/worker.mjs';
import { generateLicenseKeyPair, verifyLicense } from '../../../server/src/license.mjs';
import { openBillingDb } from '../../src/creem.mjs';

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

function signWebhook(bodyStr, secret) {
  return crypto.createHmac('sha256', secret).update(bodyStr).digest('hex');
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

    const healthRes = await worker.fetch(new Request('https://billing.example/health'), env);
    assert.equal(healthRes.status, 200);
    const headHealth = await worker.fetch(new Request('https://billing.example/health', { method: 'HEAD' }), env);
    assert.equal(headHealth.status, 200);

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
    const sig = signWebhook(payload, env.CREEM_WEBHOOK_SECRET);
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

    // Initial subscription.paid arriving seconds later for the SAME tier does NOT double-mint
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
    const paidRes = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(initPaid, env.CREEM_WEBHOOK_SECRET) },
      body: initPaid,
    }), env);
    assert.equal((await paidRes.json()).duplicate, true);

    // /success GET & HEAD security headers
    const succRes = await worker.fetch(new Request('https://billing.example/success?checkout_id=chk_w_1'), env);
    assert.equal(succRes.status, 200);
    assert.equal(succRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(succRes.headers.get('x-frame-options'), 'DENY');
    assert.match(succRes.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    const succHtml = await succRes.text();
    assert.match(succHtml, /SP1\./);
    assert.match(succHtml, /Acme Dev/);

    const headSucc = await worker.fetch(new Request('https://billing.example/success?checkout_id=chk_w_1', { method: 'HEAD' }), env);
    assert.equal(headSucc.status, 200);
    assert.equal(headSucc.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(headSucc.headers.get('x-frame-options'), 'DENY');
    assert.equal(await headSucc.text(), '');

    const longChk = await worker.fetch(new Request(`https://billing.example/success?checkout_id=${'x'.repeat(129)}`), env);
    assert.equal(longChk.status, 400);

    // /admin/audit.csv requires Bearer token and exports row
    assert.equal((await worker.fetch(new Request('https://billing.example/admin/audit.csv'), env)).status, 401);
    const csvRes = await worker.fetch(new Request('https://billing.example/admin/audit.csv', {
      headers: { authorization: 'Bearer worker-admin-secret' },
    }), env);
    assert.equal(csvRes.status, 200);
    assert.match(await csvRes.text(), /"buyer@acme\.dev"/);
  } finally {
    sqliteDb.close();
  }
});

test('Cloudflare Worker chaos: mid-cycle upgrade, lifecycle sync, Resend 4xx/5xx founder alerts, and admin resend', async () => {
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
  const sqliteDb = openBillingDb(':memory:');
  const env = {
    DB: createMockD1(sqliteDb),
    CREEM_WEBHOOK_SECRET: 'whsec_chaos_456',
    SHARDPULSE_LICENSE_PRIVATE_KEY: privateKeyPem,
    BILLING_ADMIN_TOKEN: 'chaos-admin-secret',
    RESEND_API_KEY: 're_test_mock_key',
    ALERT_EMAIL: 'founder@shardpulse.dev',
    CREEM_PRODUCT_TEAM: 'prod_9yKr6FLLOpCaCAelHLAsH',
    CREEM_PRODUCT_BUSINESS: 'prod_1wsUhcugZVvUm7WbjaYRcl',
  };

  const origFetch = globalThis.fetch;
  const fetchCalls = [];
  let resendBehavior = 'ok';

  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    fetchCalls.push({ url: String(url), body });
    const isAlert = body?.subject?.startsWith('[ALERT]');
    if (!isAlert && resendBehavior === '422') {
      return new Response(JSON.stringify({ message: 'Invalid email' }), { status: 422 });
    }
    if (!isAlert && resendBehavior === '503') {
      return new Response('overloaded', { status: 503 });
    }
    return new Response(JSON.stringify({ id: 'email_mock_1' }), { status: 200 });
  };

  try {
    const sameCycleEnd = new Date(Date.now() + 20 * 86_400_000).toISOString();

    // 1. Initial Team purchase
    const teamPayload = JSON.stringify({
      id: 'evt_c_1',
      eventType: 'checkout.completed',
      object: {
        id: 'chk_c_1',
        subscription_id: 'sub_c_1',
        product_id: 'prod_9yKr6FLLOpCaCAelHLAsH',
        current_period_end_date: sameCycleEnd,
        amount: 9900,
        currency: 'USD',
        customer: { email: 'cto@beta.dev', name: 'Beta Inc', country: 'GB' },
      },
    });
    const r1 = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(teamPayload, env.CREEM_WEBHOOK_SECRET) },
      body: teamPayload,
    }), env);
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.tier, 'team');
    assert.equal(j1.delivered, true);

    // 2. Mid-cycle upgrade Team -> Business (SAME subscription_id & SAME period end!) MUST mint new Business key
    const upgPayload = JSON.stringify({
      id: 'evt_c_2',
      eventType: 'subscription.paid',
      object: {
        id: 'sub_c_1',
        subscription_id: 'sub_c_1',
        product_id: 'prod_1wsUhcugZVvUm7WbjaYRcl',
        current_period_end_date: sameCycleEnd,
        amount: 15000,
        currency: 'USD',
        customer: { email: 'cto@beta.dev', name: 'Beta Inc', country: 'GB' },
      },
    });
    const r2 = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(upgPayload, env.CREEM_WEBHOOK_SECRET) },
      body: upgPayload,
    }), env);
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.duplicate, false);
    assert.equal(j2.tier, 'business');
    assert.equal(j2.upgradedFrom, 'team');

    const oldRow = sqliteDb.prepare('SELECT status FROM issued_licenses WHERE id = ?').get(j1.issuedLicenseId);
    const newRow = sqliteDb.prepare('SELECT status, tier, license_key FROM issued_licenses WHERE id = ?').get(j2.issuedLicenseId);
    assert.equal(oldRow.status, 'superseded');
    assert.equal(newRow.status, 'active');
    assert.equal(verifyLicense(newRow.license_key, publicKeyPem).tier, 'business');

    // 3. Resend 422 non-transient failure -> returns 200, marks failed_422, sends founder ALERT email
    resendBehavior = '422';
    fetchCalls.length = 0;
    const typoPayload = JSON.stringify({
      id: 'evt_c_3',
      eventType: 'checkout.completed',
      object: {
        id: 'chk_c_typo',
        subscription_id: 'sub_c_typo',
        product_id: 'prod_9yKr6FLLOpCaCAelHLAsH',
        amount: 9900,
        currency: 'USD',
        customer: { email: 'bad@typo.dev', name: 'Typo Corp', country: 'US' },
      },
    });
    const r3 = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(typoPayload, env.CREEM_WEBHOOK_SECRET) },
      body: typoPayload,
    }), env);
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.delivered, false);
    assert.equal(j3.deliveryStatus, 'failed_422');
    assert.equal(j3.alertSent, true);
    assert.ok(fetchCalls.some((c) => c.body?.to?.includes('founder@shardpulse.dev') && c.body?.subject?.startsWith('[ALERT]')));

    // 4. Admin manual resend corrects typo email & succeeds without exposing raw license key
    resendBehavior = 'ok';
    const unauthResend = await worker.fetch(new Request(`https://billing.example/admin/licenses/${j3.issuedLicenseId}/resend`, {
      method: 'POST',
    }), env);
    assert.equal(unauthResend.status, 401);

    const fixResend = await worker.fetch(new Request(`https://billing.example/admin/licenses/${j3.issuedLicenseId}/resend`, {
      method: 'POST',
      headers: { authorization: 'Bearer chaos-admin-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fixed@typo.dev' }),
    }), env);
    assert.equal(fixResend.status, 200);
    const fixJson = await fixResend.json();
    assert.equal(fixJson.delivered, true);
    assert.equal(fixJson.email, 'fixed@typo.dev');
    assert.equal(fixJson.licenseKey, undefined);

    const fixedRow = sqliteDb.prepare('SELECT email, delivery_status FROM issued_licenses WHERE id = ?').get(j3.issuedLicenseId);
    assert.equal(fixedRow.email, 'fixed@typo.dev');
    assert.equal(fixedRow.delivery_status, 'delivered');

    // 5. Resend 503 transient failure -> returns 502 requesting Creem retry + alerts founder
    resendBehavior = '503';
    const t503Payload = JSON.stringify({
      id: 'evt_c_4',
      eventType: 'checkout.completed',
      object: {
        id: 'chk_c_503',
        subscription_id: 'sub_c_503',
        product_id: 'prod_9yKr6FLLOpCaCAelHLAsH',
        customer: { email: 'retry@gamma.dev', name: 'Gamma', country: 'DE' },
      },
    });
    const r4 = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(t503Payload, env.CREEM_WEBHOOK_SECRET) },
      body: t503Payload,
    }), env);
    assert.equal(r4.status, 502);
    assert.equal((await r4.json()).alertSent, true);

    // 6. Lifecycle events: subscription.updated (paused), refund.created, dispute.created, subscription.expired
    const pauseEvt = JSON.stringify({ id: 'evt_c_5', eventType: 'subscription.updated', object: { id: 'sub_c_1', status: 'paused' } });
    await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(pauseEvt, env.CREEM_WEBHOOK_SECRET) },
      body: pauseEvt,
    }), env);
    assert.equal(sqliteDb.prepare('SELECT status FROM issued_licenses WHERE id = ?').get(j2.issuedLicenseId).status, 'paused');

    const expEvt = JSON.stringify({ id: 'evt_c_6', eventType: 'subscription.expired', object: { id: 'sub_c_1' } });
    await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(expEvt, env.CREEM_WEBHOOK_SECRET) },
      body: expEvt,
    }), env);
    assert.equal(sqliteDb.prepare('SELECT status FROM issued_licenses WHERE id = ?').get(j2.issuedLicenseId).status, 'expired');

    const refEvt = JSON.stringify({ id: 'evt_c_7', eventType: 'refund.created', object: { subscription_id: 'sub_c_typo', amount: 9900, currency: 'USD' } });
    const refRes = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(refEvt, env.CREEM_WEBHOOK_SECRET) },
      body: refEvt,
    }), env);
    assert.equal((await refRes.json()).statusUpdated, 'refunded');
    assert.equal(sqliteDb.prepare('SELECT status FROM issued_licenses WHERE id = ?').get(j3.issuedLicenseId).status, 'refunded');

    const dispEvt = JSON.stringify({ id: 'evt_c_8', eventType: 'dispute.created', object: { checkout_id: 'chk_c_503', customer: { email: 'retry@gamma.dev' } } });
    const dispRes = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(dispEvt, env.CREEM_WEBHOOK_SECRET) },
      body: dispEvt,
    }), env);
    const dispJson = await dispRes.json();
    assert.equal(dispJson.statusUpdated, 'disputed');
    assert.equal(dispJson.alertSent, true);

    // 7. Annual plan product support (only matches when explicitly configured!)
    resendBehavior = 'ok';
    const emptyUnmapped = JSON.stringify({
      id: 'evt_c_empty',
      eventType: 'checkout.completed',
      object: { id: 'chk_empty', product_id: '', customer: { email: 'x@y.dev' } },
    });
    const emptyRes = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(emptyUnmapped, env.CREEM_WEBHOOK_SECRET) },
      body: emptyUnmapped,
    }), env);
    assert.equal(emptyRes.status, 400);

    const annualEnv = { ...env, CREEM_PRODUCT_TEAM_ANNUAL: 'prod_team_annual_test' };
    const annPayload = JSON.stringify({
      id: 'evt_c_ann',
      eventType: 'checkout.completed',
      object: {
        id: 'chk_c_ann',
        subscription_id: 'sub_c_ann',
        product_id: 'prod_team_annual_test',
        amount: 99000,
        currency: 'USD',
        customer: { email: 'procurement@corp.dev', name: 'Corp Annual', country: 'US' },
      },
    });
    const annRes = await worker.fetch(new Request('https://billing.example/webhooks/creem', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signWebhook(annPayload, env.CREEM_WEBHOOK_SECRET) },
      body: annPayload,
    }), annualEnv);
    assert.equal(annRes.status, 200);
    const annJson = await annRes.json();
    assert.equal(annJson.tier, 'team');
    const annRow = sqliteDb.prepare('SELECT expires_at, license_key FROM issued_licenses WHERE id = ?').get(annJson.issuedLicenseId);
    const daysValid = (Date.parse(annRow.expires_at) - Date.now()) / 86_400_000;
    assert.ok(daysValid >= 378 && daysValid <= 382, `Annual key should include ~366d + 14d grace, got ${daysValid}`);
    assert.equal(verifyLicense(annRow.license_key, publicKeyPem).tier, 'team');
  } finally {
    globalThis.fetch = origFetch;
    sqliteDb.close();
  }
});
