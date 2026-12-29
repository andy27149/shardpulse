// SPDX-License-Identifier: MIT
import crypto from 'node:crypto';

export const TIERS = Object.freeze({
  COMMUNITY: 'community',
  TEAM: 'team',
  BUSINESS: 'business',
});

/**
 * Production ShardPulse Ed25519 public key (private signing key is held strictly offline).
 * Tests or custom air-gapped deployments may override via options or SHARDPULSE_LICENSE_PUBLIC_KEY.
 */
export const DEFAULT_LICENSE_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAps2CxxDMSguMjnvsprm0m6NnphUIPpqh2nvhVuKIBlM=',
  '-----END PUBLIC KEY-----',
].join('\n');

export const TIER_FEATURES = Object.freeze({
  community: {
    maxProjects: 2,
    maxConcurrentWorkers: 2,
    dynamicSharding: false,
    autoQuarantine: false,
    mcpServer: false,
    visualDiff: true,
    maxVisualBaselines: 25,
    maxInstances: 1,
    prioritySla: false,
    priceMonthlyUsd: 0,
  },
  team: {
    maxProjects: Infinity,
    maxConcurrentWorkers: Infinity,
    dynamicSharding: true,
    autoQuarantine: true,
    mcpServer: true,
    visualDiff: true,
    maxVisualBaselines: 500,
    maxInstances: 1,
    prioritySla: false,
    priceMonthlyUsd: 99,
  },
  business: {
    maxProjects: Infinity,
    maxConcurrentWorkers: Infinity,
    dynamicSharding: true,
    autoQuarantine: true,
    mcpServer: true,
    visualDiff: true,
    maxVisualBaselines: Infinity,
    maxInstances: 5,
    prioritySla: true,
    priceMonthlyUsd: 249,
  },
});

const LICENSE_PREFIX = 'SP1';

function toBase64Url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function fromBase64Url(str) {
  return Buffer.from(str, 'base64url');
}

/**
 * Generates an Ed25519 keypair in PEM format for signing & verifying offline licenses.
 */
export function generateLicenseKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

/**
 * Signs a structured license payload into an offline-verifiable key:
 * SP1.<base64url(payloadJson)>.<base64url(ed25519Sig)>
 */
export function signLicense(payload, privateKeyPem) {
  if (!payload || !payload.tier || !TIER_FEATURES[payload.tier]) {
    throw new Error(`Invalid license tier: ${payload?.tier}`);
  }
  if (!payload.org || typeof payload.org !== 'string') {
    throw new Error('License payload requires non-empty org');
  }
  if (!payload.expiresAt || typeof payload.expiresAt !== 'string') {
    throw new Error('License payload requires ISO expiresAt');
  }

  const normalized = {
    id: payload.id || `lic_${crypto.randomBytes(8).toString('hex')}`,
    tier: payload.tier,
    org: payload.org.trim(),
    email: payload.email || '',
    issuedAt: payload.issuedAt || new Date().toISOString(),
    expiresAt: payload.expiresAt,
    maxInstances: Number.isInteger(payload.maxInstances)
      ? payload.maxInstances
      : TIER_FEATURES[payload.tier].maxInstances,
  };

  const encodedPayload = toBase64Url(JSON.stringify(normalized));
  const signingInput = Buffer.from(`${LICENSE_PREFIX}.${encodedPayload}`, 'utf8');
  const signature = crypto.sign(null, signingInput, privateKeyPem);
  return `${LICENSE_PREFIX}.${encodedPayload}.${toBase64Url(signature)}`;
}

/**
 * Verifies an offline Ed25519 license key without any network call.
 */
export function verifyLicense(licenseKey, publicKeyPem = DEFAULT_LICENSE_PUBLIC_KEY_PEM, now = new Date()) {
  if (!licenseKey || typeof licenseKey !== 'string') {
    return {
      valid: false,
      tier: TIERS.COMMUNITY,
      features: TIER_FEATURES.community,
      reason: 'no_license',
      payload: null,
    };
  }

  const keyPem = publicKeyPem || DEFAULT_LICENSE_PUBLIC_KEY_PEM;
  const parts = licenseKey.trim().split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) {
    return {
      valid: false,
      tier: TIERS.COMMUNITY,
      features: TIER_FEATURES.community,
      reason: 'malformed_format',
      payload: null,
    };
  }

  const [prefix, encodedPayload, encodedSig] = parts;
  let payload;
  try {
    payload = JSON.parse(fromBase64Url(encodedPayload).toString('utf8'));
  } catch {
    return {
      valid: false,
      tier: TIERS.COMMUNITY,
      features: TIER_FEATURES.community,
      reason: 'invalid_payload_json',
      payload: null,
    };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Object.hasOwn(TIER_FEATURES, payload.tier)) {
    return {
      valid: false,
      tier: TIERS.COMMUNITY,
      features: TIER_FEATURES.community,
      reason: 'unknown_tier',
      payload: null,
    };
  }

  let signatureOk = false;
  try {
    const signingInput = Buffer.from(`${prefix}.${encodedPayload}`, 'utf8');
    const sigBuf = fromBase64Url(encodedSig);
    signatureOk = crypto.verify(null, signingInput, keyPem, sigBuf);
  } catch {
    signatureOk = false;
  }

  if (!signatureOk) {
    return {
      valid: false,
      tier: TIERS.COMMUNITY,
      features: TIER_FEATURES.community,
      reason: 'invalid_signature',
      payload: null,
    };
  }

  const expiresTime = Date.parse(payload.expiresAt);
  if (Number.isNaN(expiresTime) || expiresTime <= now.getTime()) {
    return {
      valid: false,
      tier: TIERS.COMMUNITY,
      features: TIER_FEATURES.community,
      reason: 'expired',
      payload,
    };
  }

  return {
    valid: true,
    tier: payload.tier,
    features: TIER_FEATURES[payload.tier],
    reason: 'ok',
    payload,
  };
}

export function hasFeature(licenseResult, featureName) {
  const features = licenseResult?.features || TIER_FEATURES.community;
  return Boolean(features[featureName]);
}
