import fs from 'node:fs';
import { generateLicenseKeyPair, signLicense, verifyLicense } from './license.mjs';

const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'keygen') {
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
  console.log('=== PUBLIC KEY (embed in ShardPulse server) ===');
  console.log(publicKeyPem);
  console.log('=== PRIVATE KEY (keep offline / billing server only) ===');
  console.log(privateKeyPem);
  process.exit(0);
}

if (cmd === 'sign') {
  const getArg = (flag, def = '') => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : def;
  };
  const keyFile = getArg('--key');
  const tier = getArg('--tier', 'team');
  const org = getArg('--org', 'Acme Corp');
  const email = getArg('--email', '');
  const days = Number(getArg('--days', '365'));
  if (!keyFile) {
    console.error('Usage: node server/src/license-cli.mjs sign --key private.pem --tier team --org "Acme" --days 365');
    process.exit(1);
  }
  const privateKeyPem = fs.readFileSync(keyFile, 'utf8');
  const expiresAt = new Date(Date.now() + days * 86400 * 1000).toISOString();
  console.log(signLicense({ tier, org, email, expiresAt }, privateKeyPem));
  process.exit(0);
}

if (cmd === 'verify') {
  const pubIdx = args.indexOf('--pub');
  const licIdx = args.indexOf('--license');
  if (pubIdx < 0 || licIdx < 0) {
    console.error('Usage: node server/src/license-cli.mjs verify --pub public.pem --license SP1...');
    process.exit(1);
  }
  const publicKeyPem = fs.readFileSync(args[pubIdx + 1], 'utf8');
  console.log(JSON.stringify(verifyLicense(args[licIdx + 1], publicKeyPem), null, 2));
  process.exit(0);
}

console.log('Usage: node server/src/license-cli.mjs <keygen|sign|verify>');
