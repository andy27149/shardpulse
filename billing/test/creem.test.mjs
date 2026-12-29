// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBillingServer } from '../src/server.mjs';
import { generateLicenseKeyPair, verifyLicense, TIERS } from '../../server/src/license.mjs';

function signCreemPayload(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

test('Creem.io webhook verifies HMAC-SHA256, rejects unmapped product_id, hides raw key from HTTP response, handles renewals/cancel, and secures CSV export', async () => {
  const secret = 'whsec_test_987654321';
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();

  // Refuses to start with missing webhook secret
  assert.throws(() => createBillingServer({ privateKeyPem, creemWebhookSecret: '' }), /CREEM_WEBHOOK_SECRET/);

  const deliveredEmails = [];
  const { server, db } = createBillingServer({
    creemWebhookSecret: secret,
    privateKeyPem,
    adminToken: 'secret-admin',
    productTierMap: { prod_team_99: TIERS.TEAM, prod_biz_249: TIERS.BUSINESS },
    deliverLicense: async (issued) => {
      deliveredEmails.push(issued);
      return { delivered: true };
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const payload = JSON.stringify({
      id: 'evt_checkout_001',
      eventType: 'checkout.completed',
      created_at: Date.now(),
      object: {
        id: 'ch_1001',
        subscription_id: 'sub_1001',
        product_id: 'prod_team_99',
        amount: 9900,
        currency: 'USD',
        status: 'completed',
        customer: { id: 'cus_1', email: 'devops@startup.io', name: '=CMD|Startup IO', country: 'US' },
        metadata: { org: '=CMD|Startup IO' },
      },
    });

    // 1. Bad signature -> 401
    const badRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': 'deadbeef' },
      body: payload,
    });
    assert.equal(badRes.status, 401);

    // 2. Unmapped product_id -> 400 (blocks tier escalation via untrusted metadata)
    const bogusPayload = JSON.stringify({
      id: 'evt_bogus_001',
      eventType: 'checkout.completed',
      object: { id: 'ch_bad', product_id: 'prod_unknown', metadata: { tier: 'business' } },
    });
    const bogusRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signCreemPayload(bogusPayload, secret) },
      body: bogusPayload,
    });
    assert.equal(bogusRes.status, 400);

    // 3. Valid signature -> issues Ed25519 key, delivers via hook, does NOT echo raw key in HTTP 200
    const sig = signCreemPayload(payload, secret);
    const okRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig },
      body: payload,
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.duplicate, false);
    assert.equal(okJson.delivered, true);
    assert.equal(okJson.licenseKey, undefined, 'Raw licenseKey must never be echoed in webhook HTTP response');

    assert.equal(deliveredEmails.length, 1);
    const verified = verifyLicense(deliveredEmails[0].licenseKey, publicKeyPem);
    assert.equal(verified.valid, true);
    assert.equal(verified.tier, 'team');

    // 4. Duplicate retry -> idempotent
    const dupRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig },
      body: payload,
    });
    const dupJson = await dupRes.json();
    assert.equal(dupJson.duplicate, true);
    assert.equal(deliveredEmails.length, 1);

    // 5. Subscription renewal (subscription.paid) for a LATER period issues renewed key with 14-day grace buffer
    // First, verify initial subscription.paid arriving right after checkout.completed is deduplicated!
    const initPaidPayload = JSON.stringify({
      id: 'evt_init_paid_001',
      eventType: 'subscription.paid',
      object: {
        id: 'sub_1001',
        subscription_id: 'sub_1001',
        product_id: 'prod_team_99',
        customer: { email: 'devops@startup.io', name: 'Startup IO', country: 'US' },
      },
    });
    const initPaidRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signCreemPayload(initPaidPayload, secret) },
      body: initPaidPayload,
    });
    assert.equal(initPaidRes.status, 200);
    assert.equal((await initPaidRes.json()).duplicate, true);
    assert.equal(deliveredEmails.length, 1);

    // Backdate initial license so a true next-month renewal is accepted
    db.prepare('UPDATE issued_licenses SET issued_at = ? WHERE subscription_id = ?')
      .run(new Date(Date.now() - 25 * 86_400_000).toISOString(), 'sub_1001');
    const renewEnd = new Date(Date.now() + 60 * 86_400_000).toISOString();
    const renewPayload = JSON.stringify({
      id: 'evt_renew_001',
      eventType: 'subscription.paid',
      object: {
        id: 'sub_1001',
        subscription_id: 'sub_1001',
        product_id: 'prod_team_99',
        current_period_end_date: renewEnd,
        customer: { email: 'devops@startup.io', name: 'Startup IO', country: 'US' },
      },
    });
    const renewRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signCreemPayload(renewPayload, secret) },
      body: renewPayload,
    });
    assert.equal(renewRes.status, 200);
    assert.equal(deliveredEmails.length, 2);
    assert.ok(Date.parse(deliveredEmails[1].expiresAt) > Date.parse(renewEnd) + 10 * 86_400_000);

    // 6. Subscription canceled updates ledger
    const cancelPayload = JSON.stringify({
      id: 'evt_cancel_001',
      eventType: 'subscription.canceled',
      created_at: Date.now(),
      object: { id: 'sub_1001', status: 'canceled' },
    });
    const cancelRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': signCreemPayload(cancelPayload, secret) },
      body: cancelPayload,
    });
    assert.equal(cancelRes.status, 200);

    // 7. Unauthenticated CSV -> 401; authenticated CSV neutralizes formula injection & includes amount/country
    const unauthCsv = await fetch(`${base}/admin/audit.csv`);
    assert.equal(unauthCsv.status, 401);

    const csvRes = await fetch(`${base}/admin/audit.csv`, {
      headers: { authorization: 'Bearer secret-admin' },
    });
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    assert.match(csv, /"'=CMD\|Startup IO"/);
    assert.match(csv, /"9900","USD","US"/);
    assert.match(csv, /"canceled"/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
