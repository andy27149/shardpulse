import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { URL } from 'node:url';
import { openDatabase, ensureDefaultProject } from './db.mjs';
import { registerRun, claimNextSpecs, heartbeatWorker, completeSpecTask, getShardBalance } from './sharding.mjs';
import { recordTestResults, setManualQuarantine, listFlakyTests, buildPrCommentMarkdown } from './quarantine.mjs';
import { verifyLicense, hasFeature, TIER_FEATURES } from './license.mjs';
import { handleMcpRequest } from './mcp.mjs';
import { LocalArtifactStore } from './storage.mjs';
import {
  submitVisualSnapshot,
  reviewVisualSnapshot,
  bulkApproveRunVisuals,
  listVisualSnapshots,
  listVisualBaselines,
  getVisualSummary,
} from './visual.mjs';
import { renderDashboardHtml } from './ui.mjs';

const MAX_JSON_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024; // 100MB

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
};

function readBodyBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBodyBuffer(req, MAX_JSON_BYTES);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Discovers pre-bundled Playwright Trace Viewer static assets if playwright-core is installed.
 */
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
  const artifactStore = options.artifactStore || new LocalArtifactStore(options.artifactsDir || path.resolve(process.cwd(), '.shardpulse-data/artifacts'));
  const publicKeyPem = options.licensePublicKeyPem || process.env.SHARDPULSE_LICENSE_PUBLIC_KEY || '';
  const apiToken = options.apiToken || process.env.SHARDPULSE_API_TOKEN || '';
  const traceViewerDir = findTraceViewerDir(options.traceViewerDir || process.env.SHARDPULSE_TRACE_VIEWER_DIR);
  const leaseTimeoutMs = Number(options.leaseTimeoutMs || process.env.SHARDPULSE_LEASE_TIMEOUT_MS || 120_000);

  let currentLicenseKey = options.licenseKey || process.env.SHARDPULSE_LICENSE_KEY || '';
  if (!currentLicenseKey) {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'license_key'").get();
    if (saved) currentLicenseKey = saved.value;
  }

  function getLicenseStatus() {
    if (!currentLicenseKey || !publicKeyPem) {
      return {
        valid: false,
        tier: 'community',
        features: TIER_FEATURES.community,
        reason: currentLicenseKey ? 'missing_public_key' : 'no_license',
        payload: null,
      };
    }
    return verifyLicense(currentLicenseKey, publicKeyPem);
  }

  function checkAuth(req) {
    if (!apiToken) return true;
    const auth = req.headers.authorization || '';
    return auth === `Bearer ${apiToken}` || req.headers['x-shardpulse-token'] === apiToken;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const baseUrl = `http://${req.headers.host || 'localhost:4100'}`;
      const url = new URL(req.url || '/', baseUrl);
      const pathname = url.pathname;
      const method = req.method || 'GET';

      // Dashboard UI
      if (method === 'GET' && pathname === '/') {
        const html = renderDashboardHtml();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      // Same-Origin Playwright Trace Viewer
      if (method === 'GET' && pathname.startsWith('/trace-viewer')) {
        if (!traceViewerDir) {
          const traceParam = url.searchParams.get('trace') || '';
          const fallback = `<!doctype html><html><body style="font-family:sans-serif;background:#0b0e14;color:#e6edf7;padding:32px;">
            <h2>ShardPulse Same-Origin Trace Viewer</h2>
            <p>Pre-built <code>playwright-core/lib/vite/traceViewer</code> static bundle is not mounted in this environment.</p>
            <p>Install <code>playwright-core</code> or mount <code>SHARDPULSE_TRACE_VIEWER_DIR</code> to render traces inline with zero external egress.</p>
            ${traceParam ? `<p><a style="color:#38bdf8" href="${traceParam}">Download raw trace.zip directly</a></p>` : ''}
          </body></html>`;
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(fallback);
          return;
        }
        const rel = pathname.replace(/^\/trace-viewer\/?/, '') || 'index.html';
        const full = path.resolve(traceViewerDir, rel);
        if (!full.startsWith(traceViewerDir) || !fs.existsSync(full)) {
          res.writeHead(404);
          res.end('Trace viewer asset not found');
          return;
        }
        const ext = path.extname(full);
        res.writeHead(200, { 'content-type': MIME_MAP[ext] || 'application/octet-stream' });
        res.end(fs.readFileSync(full));
        return;
      }

      // Health & Telemetry
      if (method === 'GET' && pathname === '/api/v1/health') {
        const mem = process.memoryUsage();
        const specCount = db.prepare('SELECT COUNT(*) AS cnt FROM spec_durations').get()?.cnt || 0;
        const pendingVisuals = db.prepare(
          "SELECT COUNT(*) AS cnt FROM visual_snapshots WHERE status IN ('new', 'diff')"
        ).get()?.cnt || 0;
        const visualBaselines = db.prepare(
          'SELECT COUNT(*) AS cnt FROM visual_baselines'
        ).get()?.cnt || 0;
        const recentRuns = db.prepare('SELECT id FROM runs ORDER BY started_at DESC LIMIT 10').all();
        const efficiencies = recentRuns
          .map((r) => getShardBalance(db, r.id))
          .filter((b) => b.workerCount > 0)
          .map((b) => b.balanceEfficiency);
        const avgEff = efficiencies.length
          ? Number((efficiencies.reduce((a, b) => a + b, 0) / efficiencies.length).toFixed(4))
          : null;

        sendJson(res, 200, {
          status: 'ok',
          version: '0.2.0',
          memoryRssMb: Math.round(mem.rss / (1024 * 1024)),
          trackedSpecs: specCount,
          pendingVisualReviews: pendingVisuals,
          visualBaselines,
          traceViewerMounted: Boolean(traceViewerDir),
          avgBalanceEfficiency: avgEff,
          license: getLicenseStatus(),
        });
        return;
      }

      // Local MCP JSON-RPC Endpoint
      if (method === 'POST' && pathname === '/mcp') {
        if (!checkAuth(req)) return sendJson(res, 401, { error: 'Unauthorized' });
        const body = await readJson(req);
        const lic = getLicenseStatus();
        const mcpResp = handleMcpRequest(db, body, {
          baseUrl,
          mcpLicensed: hasFeature(lic, 'mcpServer'),
        });
        sendJson(res, 200, mcpResp);
        return;
      }

      // Protect all mutating / API endpoints if apiToken is configured
      if (pathname.startsWith('/api/v1/') && !checkAuth(req)) {
        return sendJson(res, 401, { error: 'Unauthorized' });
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

      // Run detail + shard balance + PR comment
      const runDetailMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)$/);
      if (method === 'GET' && runDetailMatch) {
        const runId = decodeURIComponent(runDetailMatch[1]);
        const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
        if (!run) return sendJson(res, 404, { error: 'Run not found' });
        const balance = getShardBalance(db, runId);
        const results = db.prepare('SELECT * FROM test_results WHERE run_id = ? ORDER BY id ASC').all(runId);
        const artifacts = db.prepare('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at DESC').all(runId);
        const visuals = listVisualSnapshots(db, { projectId: run.project_id, runId, limit: 200 });
        const visualSummary = getVisualSummary(db, runId);
        const hardFailures = results.filter((r) => (r.status === 'failed' || r.status === 'timedOut') && !r.quarantined);
        const quarantinedFailures = results.filter((r) => (r.status === 'failed' || r.status === 'timedOut') && r.quarantined);
        const prCommentMarkdown = buildPrCommentMarkdown(run, hardFailures, quarantinedFailures, balance, baseUrl, visualSummary);
        sendJson(res, 200, { run, balance, results, artifacts, visuals, visualSummary, prCommentMarkdown });
        return;
      }

      // Claim next specs (Dynamic LPT Queue)
      const leaseMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/lease$/);
      if (method === 'POST' && leaseMatch) {
        const runId = decodeURIComponent(leaseMatch[1]);
        const body = await readJson(req);
        const lic = getLicenseStatus();
        const leased = claimNextSpecs(db, {
          runId,
          workerId: body.workerId,
          batchSize: body.batchSize || 1,
          leaseTimeoutMs,
          dynamicSharding: hasFeature(lic, 'dynamicSharding'),
        });
        sendJson(res, 200, { ...leased, mode: hasFeature(lic, 'dynamicSharding') ? 'dynamic_lpt' : 'community_static' });
        return;
      }

      // Worker heartbeat
      const hbMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/heartbeat$/);
      if (method === 'POST' && hbMatch) {
        const runId = decodeURIComponent(hbMatch[1]);
        const body = await readJson(req);
        const refreshed = heartbeatWorker(db, runId, body.workerId);
        sendJson(res, 200, { refreshed });
        return;
      }

      // Complete spec task
      const completeMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/complete$/);
      if (method === 'POST' && completeMatch) {
        const runId = decodeURIComponent(completeMatch[1]);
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
        const runId = decodeURIComponent(resultsMatch[1]);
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

      // Upload trace / screenshot / video artifact (raw binary body + query metadata)
      const uploadArtifactMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/artifacts$/);
      if (method === 'POST' && uploadArtifactMatch) {
        const runId = decodeURIComponent(uploadArtifactMatch[1]);
        const run = db.prepare('SELECT id FROM runs WHERE id = ?').get(runId);
        if (!run) return sendJson(res, 404, { error: 'Run not found' });

        const filename = url.searchParams.get('filename') || 'trace.zip';
        const kind = url.searchParams.get('kind') || 'trace';
        const specFile = url.searchParams.get('specFile') || '';
        const testTitle = url.searchParams.get('testTitle') || '';
        const contentType = req.headers['content-type'] || 'application/octet-stream';
        const buf = await readBodyBuffer(req, MAX_ARTIFACT_BYTES);
        const saved = artifactStore.save(runId, filename, buf);
        const id = `art_${crypto.randomBytes(8).toString('hex')}`;

        db.prepare(`
          INSERT INTO artifacts (id, run_id, spec_file, test_title, kind, filename, content_type, size_bytes, storage_key, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, runId, specFile, testTitle, kind, filename, contentType, saved.sizeBytes, saved.storageKey, Date.now());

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

      // Download artifact (same-origin for Trace Viewer)
      const getArtifactMatch = pathname.match(/^\/api\/v1\/artifacts\/([^/]+)$/);
      if (method === 'GET' && getArtifactMatch) {
        const id = decodeURIComponent(getArtifactMatch[1]);
        const row = db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id);
        if (!row) return sendJson(res, 404, { error: 'Artifact not found' });
        const buf = artifactStore.read(row.storage_key);
        if (!buf) return sendJson(res, 404, { error: 'Artifact file missing' });
        res.writeHead(200, {
          'content-type': row.content_type || 'application/octet-stream',
          'content-length': buf.length,
          'cache-control': 'private, max-age=3600',
        });
        res.end(buf);
        return;
      }

      // Upload visual regression PNG snapshot & compare against approved baseline
      const uploadVisualMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/visuals$/);
      if (method === 'POST' && uploadVisualMatch) {
        const runId = decodeURIComponent(uploadVisualMatch[1]);
        const lic = getLicenseStatus();
        const buf = await readBodyBuffer(req, MAX_ARTIFACT_BYTES);
        const snapshot = submitVisualSnapshot(db, artifactStore, {
          runId,
          name: url.searchParams.get('name') || '',
          specFile: url.searchParams.get('specFile') || '',
          testTitle: url.searchParams.get('testTitle') || '',
          viewport: url.searchParams.get('viewport') || '1280x720',
          browser: url.searchParams.get('browser') || 'chromium',
          threshold: url.searchParams.has('threshold') ? Number(url.searchParams.get('threshold')) : 0.1,
          maxDiffRatio: url.searchParams.has('maxDiffRatio') ? Number(url.searchParams.get('maxDiffRatio')) : 0.001,
          imageBuffer: buf,
          visualDiffLicensed: hasFeature(lic, 'visualDiff'),
          maxVisualBaselines: lic.features.maxVisualBaselines ?? 0,
        });
        sendJson(res, 201, {
          snapshot,
          currentUrl: `${baseUrl}/api/v1/artifacts/${snapshot.current_artifact_id}`,
          baselineUrl: snapshot.baseline_artifact_id ? `${baseUrl}/api/v1/artifacts/${snapshot.baseline_artifact_id}` : null,
          diffUrl: snapshot.diff_artifact_id ? `${baseUrl}/api/v1/artifacts/${snapshot.diff_artifact_id}` : null,
        });
        return;
      }

      // Bulk approve all pending visual snapshots in a run
      const approveAllVisualsMatch = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/visuals\/approve-all$/);
      if (method === 'POST' && approveAllVisualsMatch) {
        const runId = decodeURIComponent(approveAllVisualsMatch[1]);
        const body = await readJson(req);
        const out = bulkApproveRunVisuals(db, {
          runId,
          reviewedBy: body.reviewedBy || 'reviewer',
          reviewNote: body.reviewNote || 'Bulk approved',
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
        const snapshotId = decodeURIComponent(reviewVisualMatch[1]);
        const body = await readJson(req);
        const updated = reviewVisualSnapshot(db, {
          snapshotId,
          decision: body.decision,
          reviewedBy: body.reviewedBy || 'reviewer',
          reviewNote: body.reviewNote || '',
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

      // Manual quarantine toggle
      if (method === 'POST' && pathname === '/api/v1/quarantine') {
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
      sendJson(res, code, { error: err.message || 'Internal server error' });
    }
  });

  return { server, db, artifactStore, getLicenseStatus };
}
