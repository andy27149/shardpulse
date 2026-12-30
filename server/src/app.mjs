// SPDX-License-Identifier: MIT
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { URL } from 'node:url';
import { openDatabase, ensureDefaultProject } from './db.mjs';
import { registerRun, claimNextSpecs, heartbeatWorker, completeSpecTask, getShardBalance } from './ee/sharding.mjs';
import { recordTestResults, setManualQuarantine, listFlakyTests, buildPrCommentMarkdown } from './ee/quarantine.mjs';
import { verifyLicense, hasFeature, TIER_FEATURES, DEFAULT_LICENSE_PUBLIC_KEY_PEM } from './license.mjs';
import { handleMcpRequest } from './ee/mcp.mjs';
import { LocalArtifactStore, pruneExpiredData } from './storage.mjs';
import {
  submitVisualSnapshot,
  reviewVisualSnapshot,
  bulkApproveRunVisuals,
  listVisualSnapshots,
  listVisualBaselines,
  getVisualSummary,
} from './ee/visual.mjs';
import { renderDashboardHtml } from './ui.mjs';

const MAX_JSON_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_VISUAL_BYTES = 20 * 1024 * 1024; // 20 MB per PNG
const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024; // 100 MB streamed to disk
const SESSION_COOKIE_NAME = 'shardpulse_session';
const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/;

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
};

const SAFE_INLINE_ARTIFACT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'video/webm',
  'video/mp4',
  'application/zip',
  'application/octet-stream',
]);

const SIMPLE_CORS_FORM_TYPES = new Set([
  'text/plain',
  'application/x-www-form-urlencoded',
  'multipart/form-data',
]);

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(new Error('Malformed URL parameter encoding'), { statusCode: 400 });
  }
}

function constantTimeEquals(a, b) {
  const ha = crypto.createHash('sha256').update(String(a || '')).digest();
  const hb = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = v;
  }
  return out;
}

function readBodyBuffer(req, maxBytes) {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return Promise.reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let exceeded = false;
    req.on('data', (chunk) => {
      if (exceeded) return;
      total += chunk.length;
      if (total > maxBytes) {
        exceeded = true;
        req.pause();
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!exceeded) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!exceeded) reject(err);
    });
  });
}

async function readJson(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct && !ct.includes('application/json')) {
    throw Object.assign(new Error('Content-Type must be application/json'), { statusCode: 415 });
  }
  const buf = await readBodyBuffer(req, MAX_JSON_BYTES);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}, req = null) {
  const body = JSON.stringify(payload);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  };
  if (statusCode === 413) {
    headers.connection = 'close';
  }
  res.writeHead(statusCode, headers);
  if (statusCode === 413 && req?.socket) {
    res.once('finish', () => req.socket?.destroy());
  }
  res.end(body);
}

function findTraceViewerDir(explicitDir) {
  if (explicitDir && fs.existsSync(explicitDir)) return path.resolve(explicitDir);
  const candidates = [
    path.resolve(process.cwd(), 'node_modules/playwright-core/lib/vite/traceViewer'),
    path.resolve(process.cwd(), 'packages/playwright-client/node_modules/playwright-core/lib/vite/traceViewer'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.html'))) return c;
  }
  return null;
}

export function createShardPulseApp(options = {}) {
  const db = options.db || openDatabase(options.dbPath || ':memory:');
  ensureDefaultProject(db);
  const artifactStore = options.artifactStore || new LocalArtifactStore(
    options.artifactsDir || path.resolve(process.cwd(), '.shardpulse-data/artifacts')
  );
  const publicKeyPem = options.licensePublicKeyPem !== undefined
    ? options.licensePublicKeyPem
    : (process.env.SHARDPULSE_LICENSE_PUBLIC_KEY || DEFAULT_LICENSE_PUBLIC_KEY_PEM);
  const apiToken = options.apiToken !== undefined ? options.apiToken : (process.env.SHARDPULSE_API_TOKEN || '');
  const publicUrlOverride = (options.publicUrl || process.env.SHARDPULSE_PUBLIC_URL || '').replace(/\/+$/, '');
  const trustProxy = Boolean(options.trustProxy || process.env.SHARDPULSE_TRUST_PROXY === '1');
  const traceViewerDir = findTraceViewerDir(options.traceViewerDir || process.env.SHARDPULSE_TRACE_VIEWER_DIR);
  const leaseTimeoutMs = Number(options.leaseTimeoutMs || process.env.SHARDPULSE_LEASE_TIMEOUT_MS || 120_000);
  const retentionDays = options.retentionDays !== undefined
    ? Number(options.retentionDays)
    : Number(process.env.SHARDPULSE_RETENTION_DAYS || 30);
  const maxConcurrentVisuals = Math.max(1, Number(options.maxConcurrentVisuals || process.env.SHARDPULSE_MAX_CONCURRENT_VISUALS || 2));

  let activeVisualDiffs = 0;

  // Per-IP login brute-force rate limiter (10 failed attempts / 5 min window)
  const LOGIN_MAX_FAILS = Math.max(1, Number(options.loginMaxFailures || 10));
  const LOGIN_WINDOW_MS = Math.max(1_000, Number(options.loginWindowMs || 5 * 60_000));
  const loginAttempts = new Map();

  function getClientIp(req) {
    if (trustProxy) {
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (fwd) return fwd.slice(0, 64);
    }
    return String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
  }

  function pruneLoginBuckets(now) {
    if (loginAttempts.size < 1000) return;
    for (const [k, v] of loginAttempts) {
      if (now >= v.resetAt) loginAttempts.delete(k);
    }
  }

  const sessionSecret = apiToken
    ? crypto.createHmac('sha256', 'shardpulse-cookie-v1').update(apiToken).digest('hex')
    : '';

  let currentLicenseKey = options.licenseKey || process.env.SHARDPULSE_LICENSE_KEY || '';
  if (!currentLicenseKey) {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'license_key'").get();
    if (saved) currentLicenseKey = saved.value;
  }

  if (Number.isFinite(retentionDays) && retentionDays > 0) {
    try { pruneExpiredData(db, artifactStore, retentionDays); } catch { /* ignore */ }
  }
  const pruneTimer = (Number.isFinite(retentionDays) && retentionDays > 0)
    ? setInterval(() => {
      try { pruneExpiredData(db, artifactStore, retentionDays); } catch { /* ignore */ }
    }, 6 * 3600_000)
    : null;
  if (pruneTimer?.unref) pruneTimer.unref();

  function getLicenseStatus() {
    if (!currentLicenseKey) {
      return {
        valid: false,
        tier: 'community',
        features: TIER_FEATURES.community,
        reason: 'no_license',
        payload: null,
      };
    }
    if (!publicKeyPem) {
      return {
        valid: false,
        tier: 'community',
        features: TIER_FEATURES.community,
        reason: 'missing_public_key',
        payload: null,
      };
    }
    return verifyLicense(currentLicenseKey, publicKeyPem);
  }

  function makeSessionCookieValue() {
    const issued = String(Date.now());
    const sig = crypto.createHmac('sha256', sessionSecret).update(issued).digest('hex');
    return `${issued}.${sig}`;
  }

  function verifySessionCookie(rawCookieVal) {
    if (!rawCookieVal || !sessionSecret) return false;
    const dot = rawCookieVal.indexOf('.');
    if (dot <= 0) return false;
    const issued = rawCookieVal.slice(0, dot);
    const sig = rawCookieVal.slice(dot + 1);
    const ts = Number(issued);
    if (!Number.isFinite(ts) || Date.now() - ts > 7 * 86_400_000) return false;
    const expected = crypto.createHmac('sha256', sessionSecret).update(issued).digest('hex');
    return constantTimeEquals(sig, expected);
  }

  function checkAuth(req) {
    if (!apiToken) return { ok: true, via: 'open' };
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ') && constantTimeEquals(auth.slice(7), apiToken)) {
      return { ok: true, via: 'bearer' };
    }
    if (req.headers['x-shardpulse-token'] && constantTimeEquals(req.headers['x-shardpulse-token'], apiToken)) {
      return { ok: true, via: 'header' };
    }
    const cookies = parseCookies(req.headers.cookie);
    if (verifySessionCookie(cookies[SESSION_COOKIE_NAME])) {
      return { ok: true, via: 'cookie' };
    }
    return { ok: false, via: 'none' };
  }

  function resolveBaseUrl(req) {
    if (publicUrlOverride) return publicUrlOverride;
    let proto = req.socket?.encrypted ? 'https' : 'http';
    if (trustProxy) {
      const fwd = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      if (fwd === 'https' || fwd === 'http') proto = fwd;
    }
    const rawHost = String(req.headers.host || '').trim();
    const safeHost = SAFE_HOST_RE.test(rawHost) ? rawHost : 'localhost:4100';
    return `${proto}://${safeHost}`;
  }

  function checkSameOriginCsrf(req, baseUrl, authVia = 'open') {
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite === 'cross-site' || (authVia === 'cookie' && secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none')) {
      return false;
    }
    const origin = req.headers.origin;
    if (origin) {
      try {
        const oUrl = new URL(origin);
        const bUrl = new URL(baseUrl);
        if (oUrl.origin !== bUrl.origin) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const baseUrl = resolveBaseUrl(req);
      let url;
      try {
        url = new URL(req.url || '/', baseUrl);
      } catch {
        return sendJson(res, 400, { error: 'Malformed request URL' });
      }
      const pathname = url.pathname;
      const method = req.method || 'GET';

      // Minimal unauthenticated liveness probe (zero PII, zero DB queries)
      if (method === 'GET' && pathname === '/api/v1/health') {
        sendJson(res, 200, { status: 'ok', version: '0.4.0' });
        return;
      }

      // Dashboard UI shell
      if (method === 'GET' && pathname === '/') {
        const html = renderDashboardHtml();
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'x-content-type-options': 'nosniff',
          'x-frame-options': 'SAMEORIGIN',
        });
        res.end(html);
        return;
      }

      // UI Session login / logout for SHARDPULSE_API_TOKEN
      if (method === 'POST' && pathname === '/api/v1/auth/login') {
        if (!checkSameOriginCsrf(req, baseUrl, 'cookie')) {
          return sendJson(res, 403, { error: 'Cross-site request blocked' });
        }
        const now = Date.now();
        pruneLoginBuckets(now);
        const clientIp = getClientIp(req);
        const bucket = loginAttempts.get(clientIp);
        if (bucket && now < bucket.resetAt && bucket.count >= LOGIN_MAX_FAILS) {
          const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
          return sendJson(res, 429, { error: 'Too many failed login attempts. Try again later.' }, { 'retry-after': String(retryAfterSec) });
        }
        const body = await readJson(req);
        if (!apiToken) {
          return sendJson(res, 200, { authenticated: true, authEnabled: false });
        }
        if (!body.token || !constantTimeEquals(body.token, apiToken)) {
          if (!bucket || now >= bucket.resetAt) {
            loginAttempts.set(clientIp, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
          } else {
            bucket.count += 1;
          }
          return sendJson(res, 401, { error: 'Invalid API token' });
        }
        loginAttempts.delete(clientIp);
        const secureAttr = baseUrl.startsWith('https://') ? '; Secure' : '';
        const cookie = `${SESSION_COOKIE_NAME}=${makeSessionCookieValue()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secureAttr}`;
        return sendJson(res, 200, { authenticated: true, authEnabled: true }, { 'set-cookie': cookie });
      }

      if (method === 'POST' && pathname === '/api/v1/auth/logout') {
        if (!checkSameOriginCsrf(req, baseUrl, 'cookie')) {
          return sendJson(res, 403, { error: 'Cross-site request blocked' });
        }
        return sendJson(res, 200, { authenticated: false }, {
          'set-cookie': `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
        });
      }

      // Same-Origin Playwright Trace Viewer
      if (method === 'GET' && (pathname === '/trace-viewer' || pathname.startsWith('/trace-viewer/'))) {
        if (pathname === '/trace-viewer') {
          const qs = url.search || '';
          res.writeHead(302, { location: `/trace-viewer/${qs}` });
          res.end();
          return;
        }
        if (!traceViewerDir) {
          const rawTrace = url.searchParams.get('trace') || '';
          let safeTraceHref = '';
          try {
            if (rawTrace) {
              const parsed = new URL(rawTrace, baseUrl);
              if (parsed.origin === new URL(baseUrl).origin && /^\/api\/v1\/artifacts\/art_[a-f0-9]+$/.test(parsed.pathname)) {
                safeTraceHref = parsed.pathname;
              }
            }
          } catch {
            safeTraceHref = '';
          }
          const fallback = `<!doctype html><html><body style="font-family:sans-serif;background:#0b0e14;color:#e6edf7;padding:32px;">
            <h2>ShardPulse Same-Origin Trace Viewer</h2>
            <p>Pre-built <code>playwright-core/lib/vite/traceViewer</code> static bundle is not mounted in this environment.</p>
            <p>Use the official Docker image (<code>ghcr.io/andy27149/shardpulse:latest</code>) or set <code>SHARDPULSE_TRACE_VIEWER_DIR</code> to render traces inline with zero external egress.</p>
            ${safeTraceHref ? `<p><a style="color:#38bdf8" href="${escapeHtml(safeTraceHref)}">Download raw trace.zip directly</a></p>` : ''}
          </body></html>`;
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
          });
          res.end(fallback);
          return;
        }
        const rel = pathname.replace(/^\/trace-viewer\/?/, '') || 'index.html';
        const full = path.resolve(traceViewerDir, rel);
        if (full !== traceViewerDir && !full.startsWith(traceViewerDir + path.sep)) {
          res.writeHead(400);
          res.end('Invalid path');
          return;
        }
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
          res.writeHead(404);
          res.end('Trace viewer asset not found');
          return;
        }
        const ext = path.extname(full);
        res.writeHead(200, {
          'content-type': MIME_MAP[ext] || 'application/octet-stream',
          'x-content-type-options': 'nosniff',
        });
        const tvStream = fs.createReadStream(full);
        res.on('close', () => tvStream.destroy());
        tvStream.pipe(res);
        return;
      }

      // Local MCP JSON-RPC Endpoint
      if (method === 'POST' && pathname === '/mcp') {
        const authInfo = checkAuth(req);
        if (!authInfo.ok) return sendJson(res, 401, { error: 'Unauthorized' });
        if (!checkSameOriginCsrf(req, baseUrl, authInfo.via)) return sendJson(res, 403, { error: 'Cross-site request blocked' });
        const body = await readJson(req);
        const lic = getLicenseStatus();
        const mcpResp = handleMcpRequest(db, body, {
          baseUrl,
          mcpLicensed: hasFeature(lic, 'mcpServer'),
        });
        if (mcpResp?._notification) {
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(res, 200, mcpResp);
        return;
      }

      // Protect all /api/v1/* endpoints when apiToken is configured
      let apiAuth = { ok: true, via: 'open' };
      if (pathname.startsWith('/api/v1/')) {
        apiAuth = checkAuth(req);
        if (!apiAuth.ok) {
          return sendJson(res, 401, { error: 'Unauthorized', authRequired: true });
        }
        if (method !== 'GET' && method !== 'HEAD' && !checkSameOriginCsrf(req, baseUrl, apiAuth.via)) {
          return sendJson(res, 403, { error: 'Cross-site request blocked' });
        }
      }

      // Authenticated status, telemetry, and license info
      if (method === 'GET' && pathname === '/api/v1/status') {
        const mem = process.memoryUsage();
        const projectId = url.searchParams.get('projectId') || 'default';
        const specCount = db.prepare('SELECT COUNT(*) AS cnt FROM spec_durations WHERE project_id = ?').get(projectId)?.cnt || 0;
        const pendingVisuals = db.prepare(
          "SELECT COUNT(*) AS cnt FROM visual_snapshots WHERE project_id = ? AND status IN ('new', 'diff')"
        ).get(projectId)?.cnt || 0;
        const visualBaselines = db.prepare(
          'SELECT COUNT(*) AS cnt FROM visual_baselines'
        ).get()?.cnt || 0;
        const recentRuns = db.prepare(
          'SELECT id FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 10'
        ).all(projectId);
        const efficiencies = recentRuns
          .map((r) => getShardBalance(db, r.id))
          .filter((b) => b.workerCount > 0)
          .map((b) => b.balanceEfficiency);
        const avgEff = efficiencies.length
          ? Number((efficiencies.reduce((a, b) => a + b, 0) / efficiencies.length).toFixed(4))
          : null;

        sendJson(res, 200, {
          status: 'ok',
          version: '0.4.0',
          authEnabled: Boolean(apiToken),
          memoryRssMb: Math.round(mem.rss / (1024 * 1024)),
          trackedSpecs: specCount,
          pendingVisualReviews: pendingVisuals,
          visualBaselines,
          retentionDays,
          traceViewerMounted: Boolean(traceViewerDir),
          avgBalanceEfficiency: avgEff,
          license: getLicenseStatus(),
        });
        return;
      }

      // List all projects for multi-project dashboard switcher
      if (method === 'GET' && pathname === '/api/v1/projects') {
        const projects = db.prepare('SELECT id, name, created_at FROM projects ORDER BY created_at ASC').all();
        sendJson(res, 200, { projects });
        return;
      }

      // License activation
      if (method === 'POST' && pathname === '/api/v1/license') {
        const body = await readJson(req);
        const key = String(body.licenseKey || '').trim();
        const status = publicKeyPem ? verifyLicense(key, publicKeyPem) : { valid: false, reason: 'missing_public_key' };
        if (status.valid) {
          currentLicenseKey = key;
          db.prepare(`
            INSERT INTO settings (key, value, updated_at) VALUES ('license_key', ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
          `).run(key, Date.now());
        }
        sendJson(res, status.valid ? 200 : 400, status);
        return;
      }

      // List runs
      if (method === 'GET' && pathname === '/api/v1/runs') {
        const projectId = url.searchParams.get('projectId') || 'default';
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 20));
        const runs = db.prepare(`
          SELECT * FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT ?
        `).all(projectId, limit);
        sendJson(res, 200, { runs });
        return;
      }

      // Register / join CI run
      if (method === 'POST' && pathname === '/api/v1/runs') {
        const body = await readJson(req);
        const lic = getLicenseStatus();
        const projectId = body.projectId || 'default';
        const existingProject = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
        if (!existingProject) {
          const totalProjects = db.prepare('SELECT COUNT(*) AS cnt FROM projects').get().cnt;
          if (totalProjects >= lic.features.maxProjects) {
            return sendJson(res, 403, {
              error: `Community edition allows up to ${lic.features.maxProjects} projects. Upgrade to Team for unlimited projects.`,
            });
          }
        }
        const run = registerRun(db, {
          projectId,
          ciBuildId: body.ciBuildId,
          branch: body.branch,
          commitSha: body.commitSha,
          prNumber: body.prNumber ?? null,
          specs: Array.isArray(body.specs) ? body.specs : [],
        });
        sendJson(res, 201, { run, dynamicShardingEnabled: hasFeature(lic, 'dynamicSharding') });
        return;
      }

      // Run detail + shard balance + visual summary + PR comment
      const runDetailMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)$/);
      if (method === 'GET' && runDetailMatch) {
        const runId = safeDecodeParam(runDetailMatch[1]);
        const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
        if (!run) return sendJson(res, 404, { error: 'Run not found' });
        const balance = getShardBalance(db, runId);
        const results = db.prepare('SELECT * FROM test_results WHERE run_id = ? ORDER BY id ASC').all(runId);
        const artifacts = db.prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at DESC').all(runId);
        const visuals = listVisualSnapshots(db, { projectId: run.project_id, runId, limit: 200 });
        const visualSummary = getVisualSummary(db, runId);
        const hardFailures = results.filter((r) => (r.status === 'failed' || r.status === 'timedOut' || r.status === 'interrupted') && !r.quarantined);
        const quarantinedFailures = results.filter((r) => (r.status === 'failed' || r.status === 'timedOut' || r.status === 'interrupted') && r.quarantined);
        const prCommentMarkdown = buildPrCommentMarkdown(run, hardFailures, quarantinedFailures, balance, baseUrl, visualSummary);
        sendJson(res, 200, { run, balance, results, artifacts, visuals, visualSummary, prCommentMarkdown });
        return;
      }

      // Claim next specs (Dynamic LPT Queue with Community worker & active-lease cap)
      const leaseMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/lease$/);
      if (method === 'POST' && leaseMatch) {
        const runId = safeDecodeParam(leaseMatch[1]);
        const body = await readJson(req);
        const lic = getLicenseStatus();
        const leased = claimNextSpecs(db, {
          runId,
          workerId: body.workerId,
          batchSize: body.batchSize || 1,
          leaseTimeoutMs,
          dynamicSharding: hasFeature(lic, 'dynamicSharding'),
          maxConcurrentWorkers: lic.features.maxConcurrentWorkers ?? 2,
        });
        sendJson(res, 200, { ...leased, mode: hasFeature(lic, 'dynamicSharding') ? 'dynamic_lpt' : 'community_static' });
        return;
      }

      // Worker heartbeat
      const hbMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/heartbeat$/);
      if (method === 'POST' && hbMatch) {
        const runId = safeDecodeParam(hbMatch[1]);
        const body = await readJson(req);
        const refreshed = heartbeatWorker(db, runId, body.workerId);
        sendJson(res, 200, { refreshed });
        return;
      }

      // Complete spec task
      const completeMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/complete$/);
      if (method === 'POST' && completeMatch) {
        const runId = safeDecodeParam(completeMatch[1]);
        const body = await readJson(req);
        const run = completeSpecTask(db, {
          runId,
          specFile: body.specFile,
          workerId: body.workerId,
          actualMs: body.actualMs,
        });
        sendJson(res, 200, { run });
        return;
      }

      // Record test results
      const resultsMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/results$/);
      if (method === 'POST' && resultsMatch) {
        const runId = safeDecodeParam(resultsMatch[1]);
        const body = await readJson(req);
        const lic = getLicenseStatus();
        const out = recordTestResults(db, {
          runId,
          results: Array.isArray(body.results) ? body.results : [],
          autoQuarantineLicensed: hasFeature(lic, 'autoQuarantine'),
        });
        sendJson(res, 200, out);
        return;
      }

      // Upload trace / screenshot / video artifact (streamed directly to disk)
      const uploadArtifactMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/artifacts$/);
      if (method === 'POST' && uploadArtifactMatch) {
        const rawCt = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
        if (SIMPLE_CORS_FORM_TYPES.has(rawCt)) {
          return sendJson(res, 415, { error: 'Unsupported media type for binary artifact upload' });
        }
        const runId = safeDecodeParam(uploadArtifactMatch[1]);
        const run = db.prepare('SELECT id FROM runs WHERE id = ?').get(runId);
        if (!run) return sendJson(res, 404, { error: 'Run not found' });

        const filename = url.searchParams.get('filename') || 'trace.zip';
        const kind = url.searchParams.get('kind') || 'trace';
        const specFile = url.searchParams.get('specFile') || '';
        const testTitle = url.searchParams.get('testTitle') || '';
        const safeContentType = SAFE_INLINE_ARTIFACT_TYPES.has(rawCt) ? rawCt : 'application/octet-stream';

        const saved = await artifactStore.saveStream(runId, filename, req, MAX_ARTIFACT_BYTES);
        const id = `art_${crypto.randomBytes(8).toString('hex')}`;

        try {
          db.prepare(`
            INSERT INTO artifacts (id, run_id, spec_file, test_title, kind, filename, content_type, size_bytes, storage_key, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, runId, specFile, testTitle, kind, filename, safeContentType, saved.sizeBytes, saved.storageKey, Date.now());
        } catch (dbErr) {
          artifactStore.delete(saved.storageKey);
          throw dbErr;
        }

        sendJson(res, 201, {
          id,
          sizeBytes: saved.sizeBytes,
          downloadUrl: `${baseUrl}/api/v1/artifacts/${id}`,
          traceViewerUrl: kind === 'trace'
            ? `${baseUrl}/trace-viewer/?trace=${encodeURIComponent(`${baseUrl}/api/v1/artifacts/${id}`)}`
            : null,
        });
        return;
      }

      // Download artifact (streamed from disk + strict XSS sandbox + FD leak guard)
      const getArtifactMatch = pathname.match(/^\/api\/v1\/artifacts\/([^/]+)$/);
      if (method === 'GET' && getArtifactMatch) {
        const id = safeDecodeParam(getArtifactMatch[1]);
        const row = db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id);
        if (!row) return sendJson(res, 404, { error: 'Artifact not found' });
        const opened = artifactStore.createReadStream(row.storage_key);
        if (!opened) return sendJson(res, 404, { error: 'Artifact file missing' });

        const rawCt = String(row.content_type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
        const safeCt = SAFE_INLINE_ARTIFACT_TYPES.has(rawCt) ? rawCt : 'application/octet-stream';
        const headers = {
          'content-type': safeCt,
          'content-length': opened.sizeBytes,
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
        };
        if (safeCt === 'application/octet-stream') {
          headers['content-disposition'] = `attachment; filename="${String(row.filename || 'artifact.bin').replace(/[^a-zA-Z0-9._-]/g, '_')}"`;
        }
        res.writeHead(200, headers);
        res.on('close', () => opened.stream.destroy());
        opened.stream.pipe(res);
        return;
      }

      // Upload visual regression PNG snapshot (concurrency-capped to prevent OOM under burst CI uploads)
      const uploadVisualMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/visuals$/);
      if (method === 'POST' && uploadVisualMatch) {
        const rawCt = String(req.headers['content-type'] || 'image/png').split(';')[0].trim().toLowerCase();
        if (SIMPLE_CORS_FORM_TYPES.has(rawCt)) {
          return sendJson(res, 415, { error: 'Content-Type must be image/png' });
        }
        if (activeVisualDiffs >= maxConcurrentVisuals) {
          return sendJson(res, 429, { error: 'Visual diff engine busy; retry shortly' }, { 'retry-after': '2' });
        }
        activeVisualDiffs += 1;
        try {
          const runId = safeDecodeParam(uploadVisualMatch[1]);
          const lic = getLicenseStatus();
          const buf = await readBodyBuffer(req, MAX_VISUAL_BYTES);
          const snapshot = submitVisualSnapshot(db, artifactStore, {
            runId,
            name: url.searchParams.get('name') || '',
            specFile: url.searchParams.get('specFile') || '',
            testTitle: url.searchParams.get('testTitle') || '',
            viewport: url.searchParams.get('viewport') || '1280x720',
            browser: url.searchParams.get('browser') || 'chromium',
            threshold: url.searchParams.has('threshold') ? url.searchParams.get('threshold') : 0.1,
            maxDiffRatio: url.searchParams.has('maxDiffRatio') ? url.searchParams.get('maxDiffRatio') : 0.001,
            imageBuffer: buf,
            visualDiffLicensed: hasFeature(lic, 'visualDiff'),
            maxVisualBaselines: lic.features.maxVisualBaselines ?? 25,
          });
          sendJson(res, 201, {
            snapshot,
            currentUrl: `${baseUrl}/api/v1/artifacts/${snapshot.current_artifact_id}`,
            baselineUrl: snapshot.baseline_artifact_id ? `${baseUrl}/api/v1/artifacts/${snapshot.baseline_artifact_id}` : null,
            diffUrl: snapshot.diff_artifact_id ? `${baseUrl}/api/v1/artifacts/${snapshot.diff_artifact_id}` : null,
          });
        } finally {
          activeVisualDiffs -= 1;
        }
        return;
      }

      // Bulk approve all pending visual snapshots in a run
      const approveAllVisualsMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/visuals\/approve-all$/);
      if (method === 'POST' && approveAllVisualsMatch) {
        const runId = safeDecodeParam(approveAllVisualsMatch[1]);
        const lic = getLicenseStatus();
        if (!hasFeature(lic, 'visualDiff')) {
          return sendJson(res, 403, { error: 'Visual Diff is not enabled on this license.' });
        }
        const body = await readJson(req);
        const out = bulkApproveRunVisuals(db, {
          runId,
          reviewedBy: body.reviewedBy || 'reviewer',
          reviewNote: body.reviewNote || 'Bulk approved',
          maxVisualBaselines: lic.features.maxVisualBaselines ?? 25,
        });
        sendJson(res, 200, out);
        return;
      }

      // List visual snapshots across runs or filtered by status/runId
      if (method === 'GET' && pathname === '/api/v1/visuals') {
        const projectId = url.searchParams.get('projectId') || 'default';
        const runId = url.searchParams.get('runId') || null;
        const status = url.searchParams.get('status') || 'all';
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 100));
        const snapshots = listVisualSnapshots(db, { projectId, runId, status, limit }).map((s) => ({
          ...s,
          currentUrl: `/api/v1/artifacts/${s.current_artifact_id}`,
          baselineUrl: s.baseline_artifact_id ? `/api/v1/artifacts/${s.baseline_artifact_id}` : null,
          diffUrl: s.diff_artifact_id ? `/api/v1/artifacts/${s.diff_artifact_id}` : null,
        }));
        sendJson(res, 200, { snapshots });
        return;
      }

      // List approved visual baselines
      if (method === 'GET' && pathname === '/api/v1/visuals/baselines') {
        const projectId = url.searchParams.get('projectId') || 'default';
        const baselines = listVisualBaselines(db, projectId).map((b) => ({
          ...b,
          artifactUrl: `/api/v1/artifacts/${b.artifact_id}`,
        }));
        sendJson(res, 200, { baselines });
        return;
      }

      // Approve or reject a single visual snapshot
      const reviewVisualMatch = pathname.match(/^\/api\/v1\/visuals\/([^/]+)\/review$/);
      if (method === 'POST' && reviewVisualMatch) {
        const snapshotId = safeDecodeParam(reviewVisualMatch[1]);
        const lic = getLicenseStatus();
        if (!hasFeature(lic, 'visualDiff')) {
          return sendJson(res, 403, { error: 'Visual Diff is not enabled on this license.' });
        }
        const body = await readJson(req);
        const updated = reviewVisualSnapshot(db, {
          snapshotId,
          decision: body.decision,
          reviewedBy: body.reviewedBy || 'reviewer',
          reviewNote: body.reviewNote || '',
          maxVisualBaselines: lic.features.maxVisualBaselines ?? 25,
        });
        sendJson(res, 200, { snapshot: updated });
        return;
      }

      // List flaky tests
      if (method === 'GET' && pathname === '/api/v1/flaky') {
        const projectId = url.searchParams.get('projectId') || 'default';
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
        sendJson(res, 200, { tests: listFlakyTests(db, projectId, limit) });
        return;
      }

      // Manual quarantine toggle (requires Team/Business autoQuarantine license)
      if (method === 'POST' && pathname === '/api/v1/quarantine') {
        const lic = getLicenseStatus();
        if (!hasFeature(lic, 'autoQuarantine')) {
          return sendJson(res, 403, { error: 'Flaky quarantine requires a Team ($99/mo) or Business ($249/mo) license.' });
        }
        const body = await readJson(req);
        const out = setManualQuarantine(db, {
          projectId: body.projectId || 'default',
          specFile: body.specFile,
          testTitle: body.testTitle,
          reason: body.reason || 'Manual quarantine',
          quarantined: body.quarantined !== false,
        });
        sendJson(res, 200, out);
        return;
      }

      sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    } catch (err) {
      const code = err.statusCode || 500;
      const extraHeaders = code === 503 ? { 'retry-after': '1' } : {};
      if (!res.headersSent) {
        sendJson(res, code, { error: err.message || 'Internal server error' }, extraHeaders, req);
      }
    }
  });

  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
  server.on('close', () => {
    if (pruneTimer) clearInterval(pruneTimer);
  });

  return { server, db, artifactStore, getLicenseStatus };
}
