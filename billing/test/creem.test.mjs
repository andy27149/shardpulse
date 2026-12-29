import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBillingServer } from '../src/server.mjs';
import { generateLicenseKeyPair, verifyLicense, TIERS } from '../../server/src/license.mjs';

function signCreemPayload(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

test('Creem.io webhook verifies HMAC-SHA256, deduplicates retries, issues offline Ed25519 license, handles cancel, and exports compliance CSV', async () => {
  const secret = 'whsec_test_987654321';
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
  const { server, db } = createBillingServer({
    creemWebhookSecret: secret,
    privateKeyPem,
    adminToken: 'secret-admin',
    productTierMap: { prod_team_99: TIERS.TEAM, prod_biz_249: TIERS.BUSINESS },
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
        status: 'completed',
        customer: { id: 'cus_1', email: 'devops@startup.io', name: 'Startup IO' },
        metadata: { org: 'Startup IO' },
      },
    });

    // 1. Bad signature -> 401
    const badRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': 'deadbeef' },
      body: payload,
    });
    assert.equal(badRes.status, 401);

    // 2. Valid signature -> issues valid Ed25519 Team license
    const sig = signCreemPayload(payload, secret);
    const okRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig },
      body: payload,
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.duplicate, false);
    assert.ok(okJson.issued.licenseKey.startsWith('SP1.'));

    const verified = verifyLicense(okJson.issued.licenseKey, publicKeyPem);
    assert.equal(verified.valid, true);
    assert.equal(verified.tier, 'team');
    assert.equal(verified.payload.org, 'Startup IO');

    // 3. Duplicate retry with same event ID -> idempotent (no second license issued)
    const dupRes = await fetch(`${base}/webhooks/creem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'creem-signature': sig },
      body: payload,
    });
    const dupJson = await dupRes.json();
    assert.equal(dupJson.duplicate, true);
    assert.equal(dupJson.licenseKey, null);

    // 4. Subscription canceled event updates ledger status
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

    // 5. Compliance audit CSV export (protected by admin token)
    const csvRes = await fetch(`${base}/admin/audit.csv`, {
      headers: { authorization: 'Bearer secret-admin' },
    });
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    assert.match(csv, /Startup IO/);
    assert.match(csv, /canceled/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
