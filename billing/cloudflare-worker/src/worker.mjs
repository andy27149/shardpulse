// SPDX-License-Identifier: MIT
/**
 * Zero-dependency Cloudflare Worker for ShardPulse Creem.io license fulfillment.
 * Uses pure WebCrypto (HMAC-SHA256 + Ed25519 PKCS#8), Cloudflare D1, and Resend email.
 *
 * Routes:
 *   GET/HEAD /health                      -> Liveness probe
 *   POST     /webhooks/creem              -> Verifies Creem HMAC, signs Ed25519 SP1.* key, stores in D1, emails via Resend
 *   GET/HEAD /success?checkout_id=<id>    -> Post-checkout instant 1-click Copy license key page (Creem success_url)
 *   GET      /admin/audit.csv             -> Bearer-protected compliance & accounting CSV export
 *   POST     /admin/licenses/:id/resend   -> Bearer-protected manual resend (supports optional email typo override)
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

function isAuthorizedAdmin(request, env) {
  const auth = request.headers.get('authorization') || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return Boolean(env.BILLING_ADMIN_TOKEN && bearer && constantTimeStrEqual(bearer, env.BILLING_ADMIN_TOKEN));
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

function isValidEmail(email) {
  const s = String(email || '').trim();
  return s.length >= 5 && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

async function sendResendEmail(env, issued) {
  if (!env.RESEND_API_KEY || !issued.email) {
    return { delivered: false, transient: false, reason: env.RESEND_API_KEY ? 'missing_email' : 'no_email_provider', status: 0 };
  }
  const body = {
    from: env.BILLING_FROM_EMAIL || 'ShardPulse <licenses@shardpulse.dev>',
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
      `Docs: ${env.SHARDPULSE_DOCS_URL || 'https://shardpulse.dev/docs'}`,
    ].join('\n'),
  };
  if (env.BILLING_BCC_EMAIL) body.bcc = [env.BILLING_BCC_EMAIL];

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(8_000),
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const transient = resp.status === 429 || resp.status >= 500;
    return {
      delivered: resp.ok,
      transient,
      reason: resp.ok ? 'delivered' : `failed_${resp.status}`,
      status: resp.status,
    };
  } catch (err) {
    return {
      delivered: false,
      transient: true,
      reason: 'failed_network',
      status: 0,
      error: err?.message || 'network_error',
    };
  }
}

/**
 * Best-effort real-time founder alert for delivery failures, refunds, and disputes.
 * Never throws so webhook state persistence is never blocked by an alert outage.
 */
async function sendFounderAlert(env, subject, details) {
  let alertSent = false;
  const textBody = Array.isArray(details) ? details.join('\n') : String(details || '');

  if (env.ALERT_WEBHOOK_URL) {
    try {
      const r = await fetch(env.ALERT_WEBHOOK_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(5_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: `**[ShardPulse Billing Alert] ${subject}**\n${textBody}` }),
      });
      if (r.ok) alertSent = true;
    } catch {
      // swallow alert webhook errors
    }
  }

  const alertEmail = env.ALERT_EMAIL || env.BILLING_BCC_EMAIL || 'support@shardpulse.dev';
  if (env.RESEND_API_KEY && alertEmail) {
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(5_000),
        headers: {
          authorization: `Bearer ${env.RESEND_API_KEY}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from: env.BILLING_FROM_EMAIL || 'ShardPulse <licenses@shardpulse.dev>',
          to: [alertEmail],
          subject: `[ALERT] ${subject}`,
          text: textBody,
        }),
      });
      if (r.ok) alertSent = true;
    } catch {
      // swallow alert email errors
    }
  }

  return alertSent;
}

function jsonResp(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

function resolveProductPlan(env, productId) {
  if (!productId) return null;
  const map = new Map([
    [env.CREEM_PRODUCT_TEAM || 'prod_9yKr6FLLOpCaCAelHLAsH', { tier: 'team', interval: 'monthly' }],
    [env.CREEM_PRODUCT_BUSINESS || 'prod_1wsUhcugZVvUm7WbjaYRcl', { tier: 'business', interval: 'monthly' }],
  ]);
  if (env.CREEM_PRODUCT_TEAM_ANNUAL) {
    map.set(env.CREEM_PRODUCT_TEAM_ANNUAL, { tier: 'team', interval: 'annual' });
  }
  if (env.CREEM_PRODUCT_BUSINESS_ANNUAL) {
    map.set(env.CREEM_PRODUCT_BUSINESS_ANNUAL, { tier: 'business', interval: 'annual' });
  }
  return map.get(productId) || null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const isHead = request.method === 'HEAD';

    if ((request.method === 'GET' || isHead) && pathname === '/health') {
      if (isHead) {
        return new Response(null, {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' },
        });
      }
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
              .bind(deliv.delivered ? 'delivered' : deliv.reason, row.id).run();
            let alertSent = false;
            if (!deliv.delivered) {
              alertSent = await sendFounderAlert(env, `License email retry failed (${deliv.reason})`, [
                `License ID: ${row.id}`,
                `Tier: ${row.tier}`,
                `Recipient: ${row.email}`,
                `Event ID: ${eventId}`,
                `Manual resend: POST /admin/licenses/${row.id}/resend`,
              ]);
            }
            if (!deliv.delivered && deliv.transient) {
              return jsonResp({ error: 'Transient email failure; retry requested', issuedLicenseId: row.id, alertSent }, 502);
            }
            return jsonResp({ duplicate: true, retryDelivery: true, issuedLicenseId: row.id, delivered: deliv.delivered, alertSent });
          }
        }
        return jsonResp({ duplicate: true, eventId });
      }

      const obj = body.object || {};
      const productId = obj.product_id || obj.product?.id || obj.order?.product || '';
      const plan = resolveProductPlan(env, productId);
      const tier = plan?.tier || null;
      const interval = plan?.interval || 'monthly';
      const customer = obj.customer || {};
      const checkoutId = obj.checkout_id || (eventType === 'checkout.completed' ? obj.id : '') || obj.id || '';
      const subscriptionId = obj.subscription_id || obj.subscription?.id || (eventType.startsWith('subscription.') ? obj.id : '') || '';
      const isIssuing = eventType === 'checkout.completed' || eventType === 'subscription.paid';

      if (isIssuing) {
        if (!tier) return jsonResp({ error: `Unmapped product_id: ${productId}` }, 400);

        const defaultPeriodMs = interval === 'annual' ? 366 * 86_400_000 : 31 * 86_400_000;
        const periodEndRaw = obj.current_period_end_date || obj.current_period_end || obj.next_billing_date || obj.subscription?.current_period_end_date || null;
        const baseEndMs = periodEndRaw && !Number.isNaN(Date.parse(periodEndRaw)) ? Date.parse(periodEndRaw) : Date.now() + defaultPeriodMs;
        const expiresAt = new Date(baseEndMs + RENEWAL_GRACE_MS).toISOString();

        const existingCheckout = checkoutId
          ? await env.DB.prepare('SELECT * FROM issued_licenses WHERE checkout_id = ?').bind(checkoutId).first()
          : null;
        const existingSub = subscriptionId
          ? await env.DB.prepare("SELECT * FROM issued_licenses WHERE subscription_id = ? AND status = 'active' ORDER BY issued_at DESC LIMIT 1").bind(subscriptionId).first()
          : null;

        // Tier change (e.g. mid-cycle Team -> Business upgrade) MUST always mint a new key even in the same billing cycle!
        const isTierChange = Boolean(existingSub && existingSub.tier !== tier);
        const sameCycleSameTier = Boolean(
          existingSub &&
          !isTierChange &&
          (
            Date.parse(existingSub.expires_at) >= Date.parse(expiresAt) - 24 * 3600_000 ||
            (Date.now() - Date.parse(existingSub.issued_at)) < 10 * 60_000
          )
        );

        if ((existingCheckout && eventType === 'checkout.completed' && existingCheckout.tier === tier) || (eventType === 'subscription.paid' && sameCycleSameTier)) {
          const linked = existingCheckout || existingSub;
          await env.DB.prepare('INSERT INTO webhook_events (event_id, provider, event_type, license_id, processed_at) VALUES (?, ?, ?, ?, ?)')
            .bind(eventId, 'creem', eventType, linked?.id || null, Date.now()).run();
          return jsonResp({ duplicate: true, eventId });
        }

        const issuedAt = new Date().toISOString();
        const licenseId = `lic_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`;
        const org = obj.metadata?.org || customer.name || customer.email || existingSub?.org || 'Unknown Org';
        const email = customer.email || obj.metadata?.email || existingSub?.email || '';
        const licenseKey = await signLicenseWebCrypto({ id: licenseId, tier, org, email, issuedAt, expiresAt }, env.SHARDPULSE_LICENSE_PRIVATE_KEY);

        if (isTierChange && existingSub) {
          await env.DB.prepare("UPDATE issued_licenses SET status = 'superseded' WHERE subscription_id = ? AND status = 'active'")
            .bind(subscriptionId).run();
        }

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
          .bind(deliv.delivered ? 'delivered' : deliv.reason, licenseId).run();

        let alertSent = false;
        if (!deliv.delivered) {
          alertSent = await sendFounderAlert(env, `License email delivery failed (${deliv.reason})`, [
            `License ID: ${licenseId}`,
            `Tier: ${tier}${isTierChange ? ` (upgraded/changed from ${existingSub.tier})` : ''}`,
            `Org: ${org}`,
            `Recipient: ${email || '(empty)'}`,
            `Checkout ID: ${checkoutId}`,
            `Subscription ID: ${subscriptionId}`,
            `HTTP Status: ${deliv.status}`,
            `Manual resend: POST /admin/licenses/${licenseId}/resend`,
          ]);
        }

        if (!deliv.delivered && deliv.transient) {
          return jsonResp({ error: 'Transient email failure; retry requested', issuedLicenseId: licenseId, alertSent }, 502);
        }
        return jsonResp({
          duplicate: false,
          eventId,
          eventType,
          issuedLicenseId: licenseId,
          tier,
          upgradedFrom: isTierChange ? existingSub.tier : null,
          delivered: deliv.delivered,
          deliveryStatus: deliv.delivered ? 'delivered' : deliv.reason,
          alertSent,
        });
      }

      // Non-issuing lifecycle events: ledger sync + founder alerts for refunds/disputes
      await env.DB.prepare('INSERT INTO webhook_events (event_id, provider, event_type, license_id, processed_at) VALUES (?, ?, ?, NULL, ?)')
        .bind(eventId, 'creem', eventType, Date.now()).run();

      const nowIso = new Date().toISOString();
      let alertSent = false;
      let statusUpdated = null;

      if (eventType === 'subscription.canceled' && subscriptionId) {
        statusUpdated = 'canceled';
        await env.DB.prepare("UPDATE issued_licenses SET status = 'canceled', canceled_at = ? WHERE subscription_id = ? AND status = 'active'")
          .bind(nowIso, subscriptionId).run();
      } else if (eventType === 'subscription.expired' && subscriptionId) {
        statusUpdated = 'expired';
        await env.DB.prepare("UPDATE issued_licenses SET status = 'expired', canceled_at = COALESCE(canceled_at, ?) WHERE subscription_id = ? AND status IN ('active', 'canceled', 'paused')")
          .bind(nowIso, subscriptionId).run();
      } else if (eventType === 'subscription.paused' && subscriptionId) {
        statusUpdated = 'paused';
        await env.DB.prepare("UPDATE issued_licenses SET status = 'paused' WHERE subscription_id = ? AND status = 'active'")
          .bind(subscriptionId).run();
      } else if (eventType === 'subscription.updated' && subscriptionId) {
        const subStatus = String(obj.status || '').toLowerCase();
        if (subStatus === 'canceled' || subStatus === 'cancelled') {
          statusUpdated = 'canceled';
          await env.DB.prepare("UPDATE issued_licenses SET status = 'canceled', canceled_at = COALESCE(canceled_at, ?) WHERE subscription_id = ? AND status = 'active'")
            .bind(nowIso, subscriptionId).run();
        } else if (subStatus === 'expired') {
          statusUpdated = 'expired';
          await env.DB.prepare("UPDATE issued_licenses SET status = 'expired', canceled_at = COALESCE(canceled_at, ?) WHERE subscription_id = ? AND status IN ('active', 'canceled', 'paused')")
            .bind(nowIso, subscriptionId).run();
        } else if (subStatus === 'paused') {
          statusUpdated = 'paused';
          await env.DB.prepare("UPDATE issued_licenses SET status = 'paused' WHERE subscription_id = ? AND status = 'active'")
            .bind(subscriptionId).run();
        } else if (subStatus === 'active') {
          // Reactivate paused/canceled rows only for metadata sync; tier changes wait for paid invoice
          statusUpdated = 'synced_active';
        }
      } else if (eventType === 'refund.created') {
        statusUpdated = 'refunded';
        const matchSub = subscriptionId || '';
        const matchChk = checkoutId || obj.order?.checkout_id || '';
        if (matchSub) {
          await env.DB.prepare("UPDATE issued_licenses SET status = 'refunded', canceled_at = COALESCE(canceled_at, ?) WHERE subscription_id = ?")
            .bind(nowIso, matchSub).run();
        } else if (matchChk) {
          await env.DB.prepare("UPDATE issued_licenses SET status = 'refunded', canceled_at = COALESCE(canceled_at, ?) WHERE checkout_id = ?")
            .bind(nowIso, matchChk).run();
        }
        alertSent = await sendFounderAlert(env, 'Refund created on Creem', [
          `Event ID: ${eventId}`,
          `Checkout ID: ${matchChk || '(none)'}`,
          `Subscription ID: ${matchSub || '(none)'}`,
          `Amount: ${obj.amount ?? obj.order?.amount ?? 'unknown'} ${obj.currency || obj.order?.currency || ''}`,
          `Action: Ledger marked refunded. Check /admin/audit.csv.`,
        ]);
      } else if (eventType === 'dispute.created') {
        statusUpdated = 'disputed';
        const matchSub = subscriptionId || '';
        const matchChk = checkoutId || obj.order?.checkout_id || '';
        if (matchSub) {
          await env.DB.prepare("UPDATE issued_licenses SET status = 'disputed', canceled_at = COALESCE(canceled_at, ?) WHERE subscription_id = ?")
            .bind(nowIso, matchSub).run();
        } else if (matchChk) {
          await env.DB.prepare("UPDATE issued_licenses SET status = 'disputed', canceled_at = COALESCE(canceled_at, ?) WHERE checkout_id = ?")
            .bind(nowIso, matchChk).run();
        }
        alertSent = await sendFounderAlert(env, 'DISPUTE / CHARGEBACK created on Creem', [
          `Event ID: ${eventId}`,
          `Checkout ID: ${matchChk || '(none)'}`,
          `Subscription ID: ${matchSub || '(none)'}`,
          `Customer: ${customer.email || '(unknown)'}`,
          `Action: Respond promptly inside Creem dashboard!`,
        ]);
      }

      return jsonResp({ duplicate: false, eventId, eventType, statusUpdated, alertSent });
    }

    // Instant post-checkout key display page (set as Creem Product Success URL)
    if ((request.method === 'GET' || isHead) && pathname === '/success') {
      const checkoutId = (url.searchParams.get('checkout_id') || '').trim();
      if (checkoutId.length > 128) {
        return jsonResp({ error: 'Invalid checkout_id' }, 400);
      }
      const secHeaders = {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      };
      if (isHead) {
        return new Response(null, { status: 200, headers: secHeaders });
      }
      const row = checkoutId
        ? await env.DB.prepare('SELECT tier, org, expires_at, license_key FROM issued_licenses WHERE checkout_id = ? ORDER BY issued_at DESC LIMIT 1').bind(checkoutId).first()
        : null;

      const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="referrer" content="no-referrer" />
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
      return new Response(html, { status: 200, headers: secHeaders });
    }

    // Admin manual resend endpoint (handles customer email typos & non-transient delivery failures)
    const resendMatch = pathname.match(/^\/admin\/licenses\/([^/]+)\/resend$/);
    if (request.method === 'POST' && resendMatch) {
      if (!isAuthorizedAdmin(request, env)) {
        return jsonResp({ error: 'Unauthorized' }, 401);
      }
      const licenseId = decodeURIComponent(resendMatch[1]).trim();
      const row = await env.DB.prepare('SELECT * FROM issued_licenses WHERE id = ?').bind(licenseId).first();
      if (!row) return jsonResp({ error: 'License not found' }, 404);

      let overrideEmail = '';
      try {
        const raw = await request.text();
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          if (parsed.email) overrideEmail = String(parsed.email).trim();
        }
      } catch {
        return jsonResp({ error: 'Invalid JSON body' }, 400);
      }

      const targetEmail = overrideEmail || row.email;
      if (!isValidEmail(targetEmail)) {
        return jsonResp({ error: 'Valid recipient email is required' }, 400);
      }

      const deliv = await sendResendEmail(env, {
        id: row.id, tier: row.tier, org: row.org, email: targetEmail, expiresAt: row.expires_at, licenseKey: row.license_key,
      });
      const nextStatus = deliv.delivered ? 'delivered' : deliv.reason;
      await env.DB.prepare('UPDATE issued_licenses SET email = ?, delivery_status = ? WHERE id = ?')
        .bind(targetEmail, nextStatus, row.id).run();

      return jsonResp({
        ok: deliv.delivered,
        licenseId: row.id,
        tier: row.tier,
        email: targetEmail,
        delivered: deliv.delivered,
        deliveryStatus: nextStatus,
        httpStatus: deliv.status,
      }, deliv.delivered ? 200 : 502);
    }

    if (request.method === 'GET' && pathname === '/admin/audit.csv') {
      if (!isAuthorizedAdmin(request, env)) {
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
