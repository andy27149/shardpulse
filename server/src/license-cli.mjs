// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import { generateLicenseKeyPair, signLicense, verifyLicense, DEFAULT_LICENSE_PUBLIC_KEY_PEM } from './license.mjs';

const args = process.argv.slice(2);
const cmd = args[0];

function getArg(flag, fallback = '') {
  const idx = args.indexOf(flag);
  if (idx < 0 || idx + 1 >= args.length || args[idx + 1].startsWith('--')) return fallback;
  return args[idx + 1];
}

if (cmd === 'keygen') {
  const outDir = path.resolve(getArg('--out', '.shardpulse-keys'));
  fs.mkdirSync(outDir, { recursive: true });
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
  fs.writeFileSync(path.join(outDir, 'public.pem'), publicKeyPem, 'utf8');
  fs.writeFileSync(path.join(outDir, 'private.pem'), privateKeyPem, { encoding: 'utf8', mode: 0o600 });
  console.log(`Generated Ed25519 keypair in ${outDir}`);
} else if (cmd === 'sign') {
  const keyFile = getArg('--key');
  const tier = getArg('--tier', 'team');
  const org = getArg('--org');
  const email = getArg('--email', '');
  const days = Number(getArg('--days', '365'));
  const maxInstancesRaw = getArg('--max-instances', '');
  if (!keyFile || !org) {
    console.error('Usage: node server/src/license-cli.mjs sign --key <private.pem> --tier <team|business> --org "<Org>" [--email <email>] [--days 365] [--max-instances 1]');
    process.exit(1);
  }
  if (!Number.isFinite(days) || days <= 0) {
    console.error('--days must be a positive number');
    process.exit(1);
  }
  const privateKeyPem = fs.readFileSync(keyFile, 'utf8');
  const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  const payload = { tier, org, email, expiresAt };
  if (maxInstancesRaw) {
    const mi = Number(maxInstancesRaw);
    if (!Number.isInteger(mi) || mi <= 0) {
      console.error('--max-instances must be a positive integer');
      process.exit(1);
    }
    payload.maxInstances = mi;
  }
  const key = signLicense(payload, privateKeyPem);
  console.log(key);
} else if (cmd === 'verify') {
  const pubFile = getArg('--pub', '');
  const licenseKey = getArg('--license');
  if (!licenseKey) {
    console.error('Usage: node server/src/license-cli.mjs verify --license <SP1...> [--pub <public.pem>]');
    process.exit(1);
  }
  const publicKeyPem = pubFile ? fs.readFileSync(pubFile, 'utf8') : DEFAULT_LICENSE_PUBLIC_KEY_PEM;
  const res = verifyLicense(licenseKey, publicKeyPem);
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.valid ? 0 : 1);
} else {
  console.log('ShardPulse Offline Ed25519 License CLI');
  console.log('  keygen [--out dir]');
  console.log('  sign   --key private.pem --tier team|business --org "Acme" [--days 365] [--max-instances 1]');
  console.log('  verify --license SP1... [--pub public.pem]');
}
