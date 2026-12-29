// SPDX-License-Identifier: MIT
/**
 * Zero-dependency Cloudflare Worker for ShardPulse Creem.io license fulfillment.
 * Uses pure WebCrypto (HMAC-SHA256 + Ed25519 PKCS#8), Cloudflare D1, and Resend email.
 *
 * Routes:
 *   GET  /health                     -> Liveness probe
 *   POST /webhooks/creem             -> Verifies Creem HMAC, signs Ed25519 SP1.* key, stores in D1, emails via Resend
 *   GET  /success?checkout_id=<id>   -> Post-checkout instant 1-click Copy license key page (Creem success_url)
 *   GET  /admin/audit.csv            -> Bearer-protected compliance & accounting CSV export
 */

const LICENSE_PREFIX = 'SP1';
const RENEWAL_GRACE_MS = 14 * 86_400_000;
const encoder = new TextEncoder();

function base64UrlEncode(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDerBytes(pem) {
  const b64 = String(pem || '')
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeStrEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  const len = Math.max(sa.length, sb.length);
  let diff = sa.length ^ sb.length;
  for (let i = 0; i < len; i++) {
    diff |= (sa.charCodeAt(i) || 0) ^ (sb.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export async function verifyCreemSignatureWebCrypto(rawText, signatureHex, secret) {
  if (!signatureHex || !secret) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(rawText));
  const computedHex = bytesToHex(new Uint8Array(sig));
  return constantTimeStrEqual(signatureHex.trim().toLowerCase(), computedHex);
}

export async function signLicenseWebCrypto(payload, privateKeyPem) {
  const normalized = {
    id: payload.id || `lic_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`,
    tier: payload.tier,
    org: String(payload.org || 'Customer').trim(),
    email: payload.email || '',
    issuedAt: payload.issuedAt || new Date().toISOString(),
    expiresAt: payload.expiresAt,
    maxInstances: Number.isInteger(payload.maxInstances)
      ? payload.maxInstances
      : (payload.tier === 'business' ? 5 : 1),
  };

  const encodedPayload = base64UrlEncode(encoder.encode(JSON.stringify(normalized)));
  const signingInput = encoder.encode(`${LICENSE_PREFIX}.${encodedPayload}`);

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToDerBytes(privateKeyPem),
    { name: 'Ed25519' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('Ed25519', privateKey, signingInput);
  return `${LICENSE_PREFIX}.${encodedPayload}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
}

function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function sendResendEmail(env, issued) {
  if (!env.RESEND_API_KEY || !issued.email) {
    return { delivered: false, transient: false, reason: env.RESEND_API_KEY ? 'missing_email' : 'no_email_provider' };
  }
  const body = {
    from: env.BILLING_FROM_EMAIL || 'ShardPulse <licenses@shardpulse.dstchecker.com>',
    to: [issued.email],
    subject: `Your ShardPulse ${issued.tier.toUpperCase()} Offline License Key`,
    text: [
      `Thank you for purchasing ShardPulse ${issued.tier.toUpperCase()}!`,
      '',
      `Your offline Ed25519 license key (valid until ${issued.expiresAt}):`,
      '',
      issued.licenseKey,
      '',
      'Activate via:',
      `1. Docker env: SHARDPULSE_LICENSE_KEY="${issued.licenseKey}"`,
      '2. Or paste into the License & MCP tab on your ShardPulse dashboard.',
      '',
      `Docs: ${env.SHARDPULSE_DOCS_URL || 'https://shardpulse.dstchecker.com/docs'}`,
    ].join('\n'),
  };
  if (env.BILLING_BCC_EMAIL) body.bcc = [env.BILLING_BCC_EMAIL];

  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(8_000),
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return { delivered: resp.ok, transient: resp.status === 429 || resp.status >= 500, status: resp.status };
}

function jsonResp(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'GET' && pathname === '/health') {
      return jsonResp({ status: 'ok', runtime: 'cloudflare-worker' });
    }

    if (request.method === 'POST' && pathname === '/webhooks/creem') {
      const rawText = await request.text();
      if (rawText.length > 1024 * 1024) return jsonResp({ error: 'Payload too large' }, 413);

      const sig = request.headers.get('creem-signature') || '';
      const sigOk = await verifyCreemSignatureWebCrypto(rawText, sig, env.CREEM_WEBHOOK_SECRET);
      if (!sigOk) return jsonResp({ error: 'Invalid webhook signature' }, 401);

      let body;
      try {
        body = JSON.parse(rawText);
      } catch {
        return jsonResp({ error: 'Invalid JSON body' }, 400);
      }

      const eventId = body?.id;
      const eventType = body?.eventType;
      if (!eventId || !eventType) return jsonResp({ error: 'Missing event id or eventType' }, 400);

      const dup = await env.DB.prepare('SELECT event_id, license_id FROM webhook_events WHERE event_id = ?').bind(eventId).first();
      if (dup) {
        if (dup.license_id) {
          const row = await env.DB.prepare('SELECT * FROM issued_licenses WHERE id = ?').bind(dup.license_id).first();
          if (row && row.delivery_status !== 'delivered') {
            const deliv = await sendResendEmail(env, {
              id: row.id, tier: row.tier, email: row.email, expiresAt: row.expires_at, licenseKey: row.license_key,
            });
            await env.DB.prepare('UPDATE issued_licenses SET delivery_status = ? WHERE id = ?')
              .bind(deliv.delivered ? 'delivered' : (deliv.reason || 'failed'), row.id).run();
            if (!deliv.delivered && deliv.transient) {
              return jsonResp({ error: 'Transient email failure; retry requested', issuedLicenseId: row.id }, 502);
            }
            return jsonResp({ duplicate: true, retryDelivery: true, issuedLicenseId: row.id, delivered: deliv.delivered });
          }
        }
        return jsonResp({ duplicate: true, eventId });
      }

      const obj = body.object || {};
      const productId = obj.product_id || obj.product?.id || obj.order?.product || '';
      const productTierMap = {
        [env.CREEM_PRODUCT_TEAM || 'prod_9yKr6FLLOpCaCAelHLAsH']: 'team',
        [env.CREEM_PRODUCT_BUSINESS || 'prod_1wsUhcugZVvUm7WbjaYRcl']: 'business',
      };
      const tier = productTierMap[productId] || null;
      const customer = obj.customer || {};
      const checkoutId = obj.checkout_id || (eventType === 'checkout.completed' ? obj.id : '') || obj.id || '';
      const subscriptionId = obj.subscription_id || obj.subscription?.id || (eventType.startsWith('subscription.') ? obj.id : '') || '';
      const isIssuing = eventType === 'checkout.completed' || eventType === 'subscription.paid';

      if (isIssuing) {
        if (!tier) return jsonResp({ error: `Unmapped product_id: ${productId}` }, 400);

        const periodEndRaw = obj.current_period_end_date || obj.current_period_end || obj.next_billing_date || obj.subscription?.current_period_end_date || null;
        const baseEndMs = periodEndRaw && !Number.isNaN(Date.parse(periodEndRaw)) ? Date.parse(periodEndRaw) : Date.now() + 31 * 86_400_000;
        const expiresAt = new Date(baseEndMs + RENEWAL_GRACE_MS).toISOString();

        const existingCheckout = checkoutId
          ? await env.DB.prepare('SELECT * FROM issued_licenses WHERE checkout_id = ?').bind(checkoutId).first()
          : null;
        const existingSub = subscriptionId
          ? await env.DB.prepare("SELECT * FROM issued_licenses WHERE subscription_id = ? AND status = 'active' ORDER BY issued_at DESC LIMIT 1").bind(subscriptionId).first()
          : null;
        const sameCycle = Boolean(
          existingSub && (
            Date.parse(existingSub.expires_at) >= Date.parse(expiresAt) - 24 * 3600_000 ||
            (Date.now() - Date.parse(existingSub.issued_at)) < 10 * 60_000
          )
        );

        if ((existingCheckout && eventType === 'checkout.completed') || (eventType === 'subscription.paid' && sameCycle)) {
          const linked = existingCheckout || existingSub;
          await env.DB.prepare('INSERT INTO webhook_events (event_id, provider, event_type, license_id, processed_at) VALUES (?, ?, ?, ?, ?)')
            .bind(eventId, 'creem', eventType, linked?.id || null, Date.now()).run();
          return jsonResp({ duplicate: true, eventId });
        }

        const issuedAt = new Date().toISOString();
        const licenseId = `lic_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`;
        const org = obj.metadata?.org || customer.name || customer.email || 'Unknown Org';
        const email = customer.email || obj.metadata?.email || '';
        const licenseKey = await signLicenseWebCrypto({ id: licenseId, tier, org, email, issuedAt, expiresAt }, env.SHARDPULSE_LICENSE_PRIVATE_KEY);

        await env.DB.prepare(`
          INSERT INTO issued_licenses (
            id, provider, checkout_id, subscription_id, product_id, tier, org, email,
            amount_cents, currency, buyer_country, license_key, status, delivery_status, issued_at, expires_at
          ) VALUES (?, 'creem', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'queued', ?, ?)
        `).bind(
          licenseId,
          checkoutId,
          subscriptionId,
          productId,
          tier,
          org,
          email,
          Number(obj.amount ?? obj.order?.amount ?? obj.product?.price ?? 0) || 0,
          String(obj.currency || obj.order?.currency || obj.product?.currency || 'USD').toUpperCase(),
          String(customer.country || obj.billing_country || '').toUpperCase(),
          licenseKey,
          issuedAt,
          expiresAt
        ).run();

        await env.DB.prepare('INSERT INTO webhook_events (event_id, provider, event_type, license_id, processed_at) VALUES (?, ?, ?, ?, ?)')
          .bind(eventId, 'creem', eventType, licenseId, Date.now()).run();

        const deliv = await sendResendEmail(env, { id: licenseId, tier, org, email, expiresAt, licenseKey });
        await env.DB.prepare('UPDATE issued_licenses SET delivery_status = ? WHERE id = ?')
          .bind(deliv.delivered ? 'delivered' : (deliv.reason || 'failed'), licenseId).run();

        if (!deliv.delivered && deliv.transient) {
          return jsonResp({ error: 'Transient email failure; retry requested', issuedLicenseId: licenseId }, 502);
        }
        return jsonResp({ duplicate: false, eventId, eventType, issuedLicenseId: licenseId, tier, delivered: deliv.delivered });
      }

      await env.DB.prepare('INSERT INTO webhook_events (event_id, provider, event_type, license_id, processed_at) VALUES (?, ?, ?, NULL, ?)')
        .bind(eventId, 'creem', eventType, Date.now()).run();

      if (eventType === 'subscription.canceled' && subscriptionId) {
        await env.DB.prepare("UPDATE issued_licenses SET status = 'canceled', canceled_at = ? WHERE subscription_id = ?")
          .bind(new Date().toISOString(), subscriptionId).run();
      }
      return jsonResp({ duplicate: false, eventId, eventType });
    }

    // Instant post-checkout key display page (set as Creem Product Success URL)
    if (request.method === 'GET' && pathname === '/success') {
      const checkoutId = (url.searchParams.get('checkout_id') || '').trim();
      const row = checkoutId
        ? await env.DB.prepare('SELECT tier, org, expires_at, license_key FROM issued_licenses WHERE checkout_id = ?').bind(checkoutId).first()
        : null;

      const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Your ShardPulse Offline License Key</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#090d14;color:#eef4fc;max-width:720px;margin:48px auto;padding:0 20px;line-height:1.6}
.card{background:#111827;border:1px solid #233048;border-radius:12px;padding:24px}pre{background:#0b0e14;border:1px solid #233048;border-radius:8px;padding:14px;overflow-wrap:anywhere;white-space:pre-wrap;font-size:12.5px}
.btn{background:#38bdf8;color:#05131f;border:none;border-radius:8px;padding:10px 18px;font-weight:700;cursor:pointer}</style></head>
<body><div class="card">
<h1>${row ? 'Your ShardPulse ' + escapeHtml(row.tier.toUpperCase()) + ' License Key' : 'Finalizing your license key...'}</h1>
${row
  ? `<p>Organization: <strong>${escapeHtml(row.org)}</strong> &bull; Valid until: <code>${escapeHtml(row.expires_at)}</code></p>
     <pre id="keyBox">${escapeHtml(row.license_key)}</pre>
     <button class="btn" onclick="navigator.clipboard.writeText(document.getElementById('keyBox').textContent);this.textContent='Copied ✓'">Copy Offline License Key</button>
     <p style="color:#93a4bd;font-size:13px;margin-top:16px;">A backup copy has also been emailed to your checkout email. Paste into the <strong>License &amp; MCP</strong> tab on your ShardPulse dashboard or pass via <code>SHARDPULSE_LICENSE_KEY</code>.</p>`
  : `<p>Your payment is being confirmed by Creem. Refresh this page in 5 seconds or check your email inbox for your <code>SP1...</code> offline license key.</p>
     <script>setTimeout(() => location.reload(), 5000);</script>`
}
</div></body></html>`;
      return new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    if (request.method === 'GET' && pathname === '/admin/audit.csv') {
      const auth = request.headers.get('authorization') || '';
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!env.BILLING_ADMIN_TOKEN || !bearer || !constantTimeStrEqual(bearer, env.BILLING_ADMIN_TOKEN)) {
        return jsonResp({ error: 'Unauthorized' }, 401);
      }
      const { results } = await env.DB.prepare(`
        SELECT id, provider, checkout_id, subscription_id, product_id, tier, org, email,
               amount_cents, currency, buyer_country, status, delivery_status, issued_at, expires_at, canceled_at
        FROM issued_licenses ORDER BY issued_at DESC
      `).all();
      const header = 'license_id,provider,checkout_id,subscription_id,product_id,tier,org,email,amount_cents,currency,buyer_country,status,delivery_status,issued_at,expires_at,canceled_at';
      const lines = (results || []).map((r) => [
        r.id, r.provider, r.checkout_id, r.subscription_id, r.product_id,
        r.tier, r.org, r.email, r.amount_cents, r.currency, r.buyer_country,
        r.status, r.delivery_status, r.issued_at, r.expires_at, r.canceled_at,
      ].map(csvCell).join(','));
      return new Response([header, ...lines].join('\n'), {
        status: 200,
        headers: { 'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff' },
      });
    }

    return jsonResp({ error: 'Not found' }, 404);
  },
};
