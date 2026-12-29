# ShardPulse Billing — Zero-Cost Cloudflare Worker Fulfillment

Deploys the Creem.io HMAC-SHA256 webhook receiver, WebCrypto Ed25519 offline license signer, D1 audit ledger, Resend email delivery, and `/success` instant-copy license key page on Cloudflare's free tier.

## 4-Command Deploy

```bash
cd billing/cloudflare-worker

# 1. Create D1 database and paste the returned database_id into wrangler.toml
npx wrangler d1 create shardpulse-billing

# 2. Apply schema
npx wrangler d1 execute shardpulse-billing --remote --file=schema.sql

# 3. Upload secrets (private key stays strictly inside Cloudflare Secrets)
npx wrangler secret put CREEM_WEBHOOK_SECRET
npx wrangler secret put SHARDPULSE_LICENSE_PRIVATE_KEY
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put BILLING_ADMIN_TOKEN

# 4. Deploy Worker
npx wrangler deploy
```

Then in Creem.io Dashboard:
- **Webhook URL:** `https://<your-worker-or-custom-domain>/webhooks/creem` (subscribe to `checkout.completed`, `subscription.paid`, `subscription.canceled`)
- **Product Success URL:** `https://<your-worker-or-custom-domain>/success?checkout_id={checkout_id}`
