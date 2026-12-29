// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateLicenseKeyPair, signLicense, verifyLicense, hasFeature, TIERS } from '../src/license.mjs';

test('Ed25519 offline license signing and verification works for Team and Business tiers', () => {
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
  const future = new Date(Date.now() + 30 * 86400_000).toISOString();

  const teamKey = signLicense({ tier: TIERS.TEAM, org: 'Acme Eng', email: 'cto@acme.dev', expiresAt: future }, privateKeyPem);
  const teamRes = verifyLicense(teamKey, publicKeyPem);

  assert.equal(teamRes.valid, true);
  assert.equal(teamRes.tier, 'team');
  assert.equal(teamRes.payload.org, 'Acme Eng');
  assert.equal(hasFeature(teamRes, 'dynamicSharding'), true);
  assert.equal(hasFeature(teamRes, 'autoQuarantine'), true);
  assert.equal(hasFeature(teamRes, 'mcpServer'), true);
  assert.equal(hasFeature(teamRes, 'visualDiff'), true);
  assert.equal(hasFeature(teamRes, 'prioritySla'), false);

  const bizKey = signLicense({ tier: TIERS.BUSINESS, org: 'Bank Corp', expiresAt: future }, privateKeyPem);
  const bizRes = verifyLicense(bizKey, publicKeyPem);
  assert.equal(bizRes.valid, true);
  assert.equal(hasFeature(bizRes, 'prioritySla'), true);
  assert.equal(bizRes.features.maxVisualBaselines, Infinity);
  assert.equal(bizRes.features.maxInstances, 5);
});

test('Tampered payload, wrong key, malformed format, and expired licenses downgrade safely to community', () => {
  const kp1 = generateLicenseKeyPair();
  const kp2 = generateLicenseKeyPair();
  const future = new Date(Date.now() + 86400_000).toISOString();
  const past = new Date(Date.now() - 86400_000).toISOString();

  const validKey = signLicense({ tier: TIERS.TEAM, org: 'Acme', expiresAt: future }, kp1.privateKeyPem);

  // Wrong public key
  const wrongKeyRes = verifyLicense(validKey, kp2.publicKeyPem);
  assert.equal(wrongKeyRes.valid, false);
  assert.equal(wrongKeyRes.reason, 'invalid_signature');
  assert.equal(wrongKeyRes.tier, 'community');
  assert.equal(hasFeature(wrongKeyRes, 'dynamicSharding'), false);

  // Tampered payload (trying to escalate team -> business)
  const parts = validKey.split('.');
  const decoded = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  decoded.tier = 'business';
  const tampered = `SP1.${Buffer.from(JSON.stringify(decoded)).toString('base64url')}.${parts[2]}`;
  const tamperedRes = verifyLicense(tampered, kp1.publicKeyPem);
  assert.equal(tamperedRes.valid, false);
  assert.equal(tamperedRes.reason, 'invalid_signature');

  // Expired license
  const expiredKey = signLicense({ tier: TIERS.TEAM, org: 'OldCo', expiresAt: past }, kp1.privateKeyPem);
  const expiredRes = verifyLicense(expiredKey, kp1.publicKeyPem);
  assert.equal(expiredRes.valid, false);
  assert.equal(expiredRes.reason, 'expired');
  assert.equal(expiredRes.tier, 'community');

  // Malformed
  assert.equal(verifyLicense('not-a-license', kp1.publicKeyPem).reason, 'malformed_format');
  assert.equal(verifyLicense('', kp1.publicKeyPem).reason, 'no_license');
});
