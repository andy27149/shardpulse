// SPDX-License-Identifier: MIT
export function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ShardPulse — Self-Hosted Playwright Orchestrator &amp; Visual Diff</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230b0e14'/%3E%3Ccircle cx='16' cy='16' r='8' fill='%2338bdf8'/%3E%3C/svg%3E" />
  <style>
    :root {
      --bg: #0b0e14;
      --surface: #121722;
      --surface-2: #182030;
      --border: #243047;
      --text: #e6edf7;
      --muted: #8b9bb4;
      --accent: #38bdf8;
      --green: #22c55e;
      --amber: #f59e0b;
      --red: #ef4444;
      --pink: #ff2e88;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font-family: var(--sans); font-size: 14px; line-height: 1.5; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 14px 24px; background: var(--surface); border-bottom: 1px solid var(--border); gap: 12px; flex-wrap: wrap; }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; letter-spacing: -0.02em; }
    .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 12px var(--accent); }
    .badge { font-family: var(--mono); font-size: 11px; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); }
    .badge.ok { border-color: rgba(34,197,94,.4); color: var(--green); }
    .badge.warn { border-color: rgba(245,158,11,.4); color: var(--amber); }
    .badge.fail { border-color: rgba(239,68,68,.4); color: var(--red); }
    .badge.diff { border-color: rgba(255,46,136,.45); color: var(--pink); }
    .tabs { display: flex; gap: 8px; padding: 12px 24px 0; border-bottom: 1px solid var(--border); background: var(--surface); flex-wrap: wrap; }
    .tab { padding: 8px 14px; cursor: pointer; border: none; background: transparent; color: var(--muted); font-weight: 600; border-bottom: 2px solid transparent; display: inline-flex; align-items: center; gap: 6px; }
    .tab.active { color: var(--text); border-bottom-color: var(--accent); }
    main { max-width: 1280px; margin: 0 auto; padding: 20px 24px 56px; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 20px; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
    .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-value { font-size: 26px; font-weight: 700; font-family: var(--mono); margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th { font-size: 11px; text-transform: uppercase; color: var(--muted); letter-spacing: 0.05em; }
    tr:hover td { background: rgba(56,189,248,0.04); }
    .mono { font-family: var(--mono); font-size: 12px; }
    .btn { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 600; }
    .btn:hover { border-color: var(--accent); }
    .btn.primary { background: var(--accent); color: #05131f; border-color: var(--accent); }
    .btn.approve { background: rgba(34,197,94,0.16); color: var(--green); border-color: rgba(34,197,94,0.45); }
    .btn.reject { background: rgba(239,68,68,0.15); color: var(--red); border-color: rgba(239,68,68,0.45); }
    select, input[type="text"], input[type="password"], textarea { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 7px 10px; font-family: var(--mono); font-size: 12px; }
    textarea, input[type="password"] { width: 100%; }
    .bar-track { height: 22px; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; overflow: hidden; display: flex; }
    .bar-seg { height: 100%; border-right: 1px solid var(--bg); background: linear-gradient(90deg, #0284c7, #38bdf8); font-size: 10px; color: #041320; font-weight: 700; display: flex; align-items: center; justify-content: center; overflow: hidden; white-space: nowrap; }
    .section-title { font-size: 14px; font-weight: 700; margin: 0 0 12px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    .hidden { display: none !important; }
    pre { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 12px; overflow: auto; font-family: var(--mono); font-size: 12px; color: #cbd5e1; }
    .pill-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .pill-btn { padding: 4px 10px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg); color: var(--muted); cursor: pointer; font-size: 12px; font-weight: 600; }
    .pill-btn.active { border-color: var(--accent); color: var(--accent); background: rgba(56,189,248,0.12); }
    .visual-stage { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 14px; }
    .visual-pane { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px; }
    .visual-pane img { width: 100%; height: auto; display: block; border-radius: 4px; background: repeating-conic-gradient(#1a2234 0% 25%, #111827 0% 50%) 50% / 14px 14px; }
    .compare-box { position: relative; max-width: 960px; margin: 14px auto 0; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
    .compare-box img { display: block; width: 100%; height: auto; }
    .compare-overlay { position: absolute; inset: 0; pointer-events: none; }
    .slider-controls { display: flex; align-items: center; gap: 12px; margin-top: 12px; font-family: var(--mono); font-size: 12px; color: var(--muted); }
    .slider-controls input[type="range"] { flex: 1; max-width: 360px; }
    .auth-overlay { position: fixed; inset: 0; background: rgba(7,10,16,0.92); display: flex; align-items: center; justify-content: center; z-index: 999; padding: 20px; }
    .auth-box { max-width: 420px; width: 100%; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 24px; }
    @media (max-width: 820px) { .grid { grid-template-columns: repeat(2, 1fr); } .visual-stage { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <div id="authModal" class="auth-overlay hidden">
    <div class="auth-box">
      <h3 style="margin:0 0 8px;">Sign in to ShardPulse</h3>
      <p style="color:var(--muted);margin:0 0 14px;font-size:13px;">This instance is protected by <code>SHARDPULSE_API_TOKEN</code>. Enter your token to start an HttpOnly browser session.</p>
      <input id="authTokenInput" type="password" placeholder="SHARDPULSE_API_TOKEN" />
      <div style="margin-top:12px;display:flex;gap:10px;align-items:center;">
        <button class="btn primary" data-action="login">Sign In</button>
        <span id="authErr" class="mono" style="color:var(--red);"></span>
      </div>
    </div>
  </div>

  <header>
    <div class="brand"><span class="dot"></span> ShardPulse <span class="badge">Self-Hosted</span></div>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
      <select id="projectSelect" title="Select Project"><option value="default">default</option></select>
      <span id="licenseBadge" class="badge">Checking license...</span>
      <span id="memBadge" class="badge">RAM: -- MB</span>
    </div>
  </header>
  <nav class="tabs">
    <button class="tab active" data-tab="runs">CI Runs &amp; Shards</button>
    <button class="tab" data-tab="visuals">Visual Diffs <span id="visualBadge" class="badge">0</span></button>
    <button class="tab" data-tab="flaky">Flaky Quarantine</button>
    <button class="tab" data-tab="license">License &amp; MCP</button>
  </nav>
  <main>
    <section id="tab-runs">
      <div class="grid" id="kpis">
        <div class="card"><div class="kpi-label">Total Runs</div><div class="kpi-value" id="kpiRuns">-</div></div>
        <div class="card"><div class="kpi-label">Avg Balance Efficiency</div><div class="kpi-value" id="kpiBalance">-</div></div>
        <div class="card"><div class="kpi-label">Pending Visual Diffs</div><div class="kpi-value" id="kpiVisuals">-</div></div>
        <div class="card"><div class="kpi-label">Quarantined Flakes</div><div class="kpi-value" id="kpiQuarantined">-</div></div>
      </div>

      <div class="card" style="margin-bottom:20px;">
        <div class="section-title">
          <span>Recent Playwright CI Runs</span>
          <button class="btn" data-action="refresh">Refresh</button>
        </div>
        <table>
          <thead>
            <tr>
              <th>Run ID</th><th>Branch</th><th>Status</th><th>Specs</th><th>Pass / Fail / Flaky / Quarantined</th><th>Actions</th>
            </tr>
          </thead>
          <tbody id="runsBody"></tbody>
        </table>
      </div>

      <div id="runDetailCard" class="card hidden">
        <div class="section-title">
          <span id="detailTitle">Run Detail</span>
          <button class="btn" data-action="close-run">Close</button>
        </div>
        <div id="shardTimeline" style="margin-bottom:18px;"></div>
        <div id="failuresBox"></div>
      </div>
    </section>

    <section id="tab-visuals" class="hidden">
      <div class="card" style="margin-bottom:18px;">
        <div class="section-title">
          <span>Self-Hosted Visual Regression &amp; Baseline Approval (Zero Cloud Uploads)</span>
          <div class="pill-row">
            <button class="pill-btn active" data-action="vfilter" data-filter="pending">Pending Review</button>
            <button class="pill-btn" data-action="vfilter" data-filter="diff">Diffs Only</button>
            <button class="pill-btn" data-action="vfilter" data-filter="new">New</button>
            <button class="pill-btn" data-action="vfilter" data-filter="approved">Approved</button>
            <button class="pill-btn" data-action="vfilter" data-filter="all">All</button>
            <button class="btn approve" data-action="approve-all">Approve All Pending</button>
          </div>
        </div>
        <table>
          <thead>
            <tr><th>Snapshot</th><th>Viewport / Browser</th><th>Run / Branch</th><th>Diff %</th><th>Status</th><th>Actions</th></tr>
          </thead>
          <tbody id="visualsBody"></tbody>
        </table>
      </div>

      <div id="visualInspector" class="card hidden">
        <div class="section-title">
          <span id="viTitle">Visual Diff Inspector</span>
          <div class="pill-row">
            <button class="pill-btn active" id="modeSideBtn" data-action="vmode" data-mode="side">Side-by-Side</button>
            <button class="pill-btn" id="modeSwipeBtn" data-action="vmode" data-mode="swipe">Curtain Swipe</button>
            <button class="pill-btn" id="modeOnionBtn" data-action="vmode" data-mode="onion">Onion Skin</button>
            <button class="btn approve" data-action="review-active" data-decision="approve">Approve as Baseline</button>
            <button class="btn reject" data-action="review-active" data-decision="reject">Reject Regression</button>
            <button class="btn" data-action="close-visual">Close</button>
          </div>
        </div>
        <div id="viMeta" class="mono" style="color:var(--muted);margin-bottom:10px;"></div>
        <div id="viStage"></div>
      </div>
    </section>

    <section id="tab-flaky" class="hidden">
      <div class="card">
        <div class="section-title"><span>Flaky Tests &amp; Auto-Quarantine Board</span></div>
        <table>
          <thead>
            <tr><th>Spec</th><th>Test</th><th>Runs</th><th>Flake Rate</th><th>Status</th><th>Action</th></tr>
          </thead>
          <tbody id="flakyBody"></tbody>
        </table>
      </div>
    </section>

    <section id="tab-license" class="hidden">
      <div class="card" style="margin-bottom:16px;">
        <div class="section-title"><span>Offline Ed25519 License Status</span></div>
        <pre id="licenseDetails">Loading...</pre>
        <div style="margin-top:12px;">
          <label class="kpi-label" style="display:block;margin-bottom:6px;">Activate Team / Business Offline License Key (SP1...)</label>
          <textarea id="licenseInput" rows="3" placeholder="SP1.eyJ..."></textarea>
          <div style="margin-top:8px;display:flex;gap:8px;align-items:center;">
            <button class="btn primary" data-action="activate-license">Activate Offline Key</button>
            <span id="licenseMsg" class="mono"></span>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="section-title"><span>Local Private MCP Server Endpoint (Claude Code / Cursor)</span></div>
        <pre id="mcpSnippet"></pre>
      </div>
    </section>
  </main>

  <script>
    let currentProject = 'default';
    let visualFilter = 'pending';
    let visualSnapshotsCache = [];
    let flakyCache = [];
    let activeVisual = null;
    let compareMode = 'side';

    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }

    async function api(urlPath, opts) {
      const r = await fetch(urlPath, opts);
      if (r.status === 401) {
        document.getElementById('authModal').classList.remove('hidden');
        throw new Error('AUTH_REQUIRED');
      }
      const data = await r.json().catch(() => ({}));
      if (!r.ok && !opts?.allowError) {
        throw new Error(data.error || ('HTTP ' + r.status));
      }
      return data;
    }

    document.getElementById('projectSelect').addEventListener('change', (e) => {
      currentProject = e.target.value || 'default';
      loadAll();
    });

    // Safe event delegation (zero inline onclick XSS vectors)
    document.addEventListener('click', async (e) => {
      const tabBtn = e.target.closest('.tab[data-tab]');
      if (tabBtn) {
        document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
        tabBtn.classList.add('active');
        document.querySelectorAll('main > section').forEach((s) => s.classList.add('hidden'));
        document.getElementById('tab-' + tabBtn.dataset.tab).classList.remove('hidden');
        if (tabBtn.dataset.tab === 'visuals') loadVisuals();
        return;
      }

      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === 'login') {
        const token = document.getElementById('authTokenInput').value;
        const resp = await fetch('/api/v1/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        if (resp.ok) {
          document.getElementById('authErr').textContent = '';
          document.getElementById('authModal').classList.add('hidden');
          loadAll();
        } else {
          document.getElementById('authErr').textContent = 'Invalid token';
        }
        return;
      }
      if (action === 'refresh') return loadAll();
      if (action === 'close-run') return document.getElementById('runDetailCard').classList.add('hidden');
      if (action === 'close-visual') return document.getElementById('visualInspector').classList.add('hidden');
      if (action === 'inspect-run') return inspectRun(btn.dataset.runId);
      if (action === 'vfilter') {
        visualFilter = btn.dataset.filter;
        document.querySelectorAll('[data-action="vfilter"]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        return loadVisuals();
      }
      if (action === 'vmode') {
        compareMode = btn.dataset.mode;
        document.getElementById('modeSideBtn').classList.toggle('active', compareMode === 'side');
        document.getElementById('modeSwipeBtn').classList.toggle('active', compareMode === 'swipe');
        document.getElementById('modeOnionBtn').classList.toggle('active', compareMode === 'onion');
        return renderCompareStage();
      }
      if (action === 'inspect-visual') return openVisualInspector(btn.dataset.visualId);
      if (action === 'quick-review') return quickReviewVisual(btn.dataset.visualId, btn.dataset.decision);
      if (action === 'review-active') return activeVisual && quickReviewVisual(activeVisual.id, btn.dataset.decision);
      if (action === 'approve-all') return approveAllVisibleRun();
      if (action === 'toggle-quarantine') {
        const item = flakyCache[Number(btn.dataset.idx)];
        if (!item) return;
        await api('/api/v1/quarantine', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            projectId: currentProject,
            specFile: item.specFile,
            testTitle: item.testTitle,
            quarantined: !item.quarantined,
          }),
        });
        return loadAll();
      }
      if (action === 'activate-license') return activateLicense();
    });

    document.addEventListener('input', (e) => {
      if (e.target.id === 'onionSlider') {
        const el = document.getElementById('onionTop');
        if (el) el.style.opacity = String(Number(e.target.value) / 100);
      } else if (e.target.id === 'swipeSlider') {
        const el = document.getElementById('swipeTop');
        if (el) el.style.clipPath = 'inset(0 0 0 ' + Number(e.target.value) + '%)';
      }
    });

    async function loadAll() {
      try {
        const projData = await api('/api/v1/projects');
        const sel = document.getElementById('projectSelect');
        const projList = projData.projects || [{ id: 'default', name: 'default' }];
        sel.innerHTML = projList.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.id) + '</option>').join('');
        if (!projList.some((p) => p.id === currentProject)) currentProject = projList[0]?.id || 'default';
        sel.value = currentProject;

        const q = 'projectId=' + encodeURIComponent(currentProject);
        const [status, runsData, flakyData] = await Promise.all([
          api('/api/v1/status?' + q),
          api('/api/v1/runs?' + q + '&limit=25'),
          api('/api/v1/flaky?' + q + '&limit=50'),
        ]);

        document.getElementById('memBadge').textContent = 'RAM: ' + status.memoryRssMb + ' MB';
        const lic = status.license;
        const lb = document.getElementById('licenseBadge');
        lb.textContent = (lic.tier || 'community').toUpperCase() + (lic.valid ? ' (Verified)' : ' (Free Core)');
        lb.className = 'badge ' + (lic.valid ? 'ok' : '');
        document.getElementById('licenseDetails').textContent = JSON.stringify(lic, null, 2);
        document.getElementById('mcpSnippet').textContent = JSON.stringify({
          mcpServers: {
            shardpulse: {
              type: 'http',
              url: location.origin + '/mcp'
            }
          }
        }, null, 2);

        document.getElementById('kpiRuns').textContent = runsData.runs.length;
        flakyCache = flakyData.tests || [];
        document.getElementById('kpiQuarantined').textContent = flakyCache.filter((t) => t.quarantined).length;
        document.getElementById('kpiVisuals').textContent = status.pendingVisualReviews ?? 0;
        document.getElementById('kpiBalance').textContent = status.avgBalanceEfficiency != null ? Math.round(status.avgBalanceEfficiency * 100) + '%' : 'N/A';

        const vb = document.getElementById('visualBadge');
        vb.textContent = String(status.pendingVisualReviews ?? 0);
        vb.className = 'badge ' + ((status.pendingVisualReviews || 0) > 0 ? 'diff' : 'ok');

        const runsBody = document.getElementById('runsBody');
        if (runsData.runs.length === 0) {
          runsBody.innerHTML = '<tr><td colspan="6" style="color:var(--muted)">No CI runs recorded yet. Point @shardpulse/playwright at ' + esc(location.origin) + '</td></tr>';
        } else {
          runsBody.innerHTML = runsData.runs.map((r) => {
            const badgeCls = r.failed_tests > 0 ? 'fail' : (r.quarantined_failures > 0 || r.flaky_tests > 0 ? 'warn' : 'ok');
            const label = r.failed_tests > 0 ? 'FAILED' : (r.status === 'running' ? 'RUNNING' : 'PASSED');
            return '<tr>' +
              '<td class="mono">' + esc(r.id) + '</td>' +
              '<td class="mono">' + esc(r.branch) + '</td>' +
              '<td><span class="badge ' + badgeCls + '">' + label + '</span></td>' +
              '<td class="mono">' + r.completed_specs + '/' + r.total_specs + '</td>' +
              '<td class="mono">' + r.passed_tests + ' / <span style="color:var(--red)">' + r.failed_tests + '</span> / <span style="color:var(--amber)">' + r.flaky_tests + '</span> / ' + r.quarantined_failures + 'Q</td>' +
              '<td><button class="btn" data-action="inspect-run" data-run-id="' + esc(r.id) + '">Inspect Shards &amp; Traces</button></td>' +
              '</tr>';
          }).join('');
        }

        const flakyBody = document.getElementById('flakyBody');
        if (flakyCache.length === 0) {
          flakyBody.innerHTML = '<tr><td colspan="6" style="color:var(--muted)">No flaky or failing tests observed yet.</td></tr>';
        } else {
          flakyBody.innerHTML = flakyCache.map((t, idx) => {
            const btnText = t.quarantined ? 'Un-quarantine' : 'Quarantine';
            return '<tr>' +
              '<td class="mono">' + esc(t.specFile) + '</td>' +
              '<td>' + esc(t.testTitle) + '</td>' +
              '<td class="mono">' + t.totalRuns + '</td>' +
              '<td class="mono">' + Math.round(t.flakeRate * 100) + '%</td>' +
              '<td>' + (t.quarantined ? '<span class="badge warn">QUARANTINED (' + esc(t.quarantineMode) + ')</span>' : '<span class="badge">ACTIVE</span>') + '</td>' +
              '<td><button class="btn" data-action="toggle-quarantine" data-idx="' + idx + '">' + btnText + '</button></td>' +
              '</tr>';
          }).join('');
        }
        await loadVisuals();
      } catch (err) {
        if (err.message !== 'AUTH_REQUIRED') console.error(err);
      }
    }

    async function loadVisuals() {
      const data = await api('/api/v1/visuals?projectId=' + encodeURIComponent(currentProject) + '&status=' + encodeURIComponent(visualFilter) + '&limit=100');
      visualSnapshotsCache = data.snapshots || [];
      const body = document.getElementById('visualsBody');
      if (visualSnapshotsCache.length === 0) {
        body.innerHTML = '<tr><td colspan="6" style="color:var(--muted)">No visual snapshots in this filter. Call <code>captureVisualSnapshot(page, &quot;checkout&quot;)</code> or attach <code>visual:*</code> PNGs from Playwright.</td></tr>';
        return;
      }
      body.innerHTML = visualSnapshotsCache.map((s) => {
        const cls = s.status === 'diff' ? 'diff' : s.status === 'new' ? 'warn' : (s.status === 'matched' || s.status === 'approved') ? 'ok' : 'fail';
        const diffPct = (s.diff_ratio * 100).toFixed(3) + '%';
        return '<tr>' +
          '<td><strong>' + esc(s.name) + '</strong><div class="mono" style="color:var(--muted)">' + esc(s.spec_file || s.test_title) + '</div></td>' +
          '<td class="mono">' + esc(s.viewport) + ' / ' + esc(s.browser) + '</td>' +
          '<td class="mono">' + esc(s.run_id) + ' (' + esc(s.branch) + ')</td>' +
          '<td class="mono">' + (s.status === 'new' ? 'NEW' : diffPct + ' (' + s.diff_pixels + ' px)') + '</td>' +
          '<td><span class="badge ' + cls + '">' + esc(s.status.toUpperCase()) + '</span></td>' +
          '<td style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button class="btn" data-action="inspect-visual" data-visual-id="' + esc(s.id) + '">Inspect</button>' +
            (s.status === 'new' || s.status === 'diff'
              ? '<button class="btn approve" data-action="quick-review" data-visual-id="' + esc(s.id) + '" data-decision="approve">Approve</button>'
              : '') +
          '</td>' +
          '</tr>';
      }).join('');
    }

    function openVisualInspector(id) {
      const snap = visualSnapshotsCache.find((s) => s.id === id);
      if (!snap) return;
      activeVisual = snap;
      document.getElementById('visualInspector').classList.remove('hidden');
      document.getElementById('viTitle').textContent = snap.name + ' [' + snap.status.toUpperCase() + ']';
      document.getElementById('viMeta').textContent =
        'Run: ' + snap.run_id + ' | Branch: ' + snap.branch + ' | Viewport: ' + snap.viewport +
        ' | Size: ' + snap.width + 'x' + snap.height +
        (snap.baseline_width ? ' (Baseline: ' + snap.baseline_width + 'x' + snap.baseline_height + ')' : ' (No baseline yet)') +
        ' | Diff: ' + snap.diff_pixels + ' / ' + snap.total_pixels + ' px (' + (snap.diff_ratio * 100).toFixed(3) + '%)';
      renderCompareStage();
    }

    function renderCompareStage() {
      if (!activeVisual) return;
      const stage = document.getElementById('viStage');
      const s = activeVisual;
      if (compareMode === 'side' || !s.baselineUrl) {
        stage.innerHTML = '<div class="visual-stage">' +
          '<div class="visual-pane"><div class="kpi-label" style="margin-bottom:6px;">Approved Baseline</div>' +
            (s.baselineUrl ? '<img src="' + esc(s.baselineUrl) + '" alt="baseline" />' : '<div style="padding:36px;color:var(--muted);text-align:center;">No baseline yet (New snapshot)</div>') +
          '</div>' +
          '<div class="visual-pane"><div class="kpi-label" style="margin-bottom:6px;">Pixel Diff Highlight</div>' +
            (s.diffUrl ? '<img src="' + esc(s.diffUrl) + '" alt="diff" />' : '<div style="padding:36px;color:var(--muted);text-align:center;">No diff image (0 changed pixels or new)</div>') +
          '</div>' +
          '<div class="visual-pane"><div class="kpi-label" style="margin-bottom:6px;">Current Run</div>' +
            '<img src="' + esc(s.currentUrl) + '" alt="current" />' +
          '</div>' +
        '</div>';
        return;
      }

      if (compareMode === 'onion') {
        stage.innerHTML = '<div class="slider-controls"><span>Baseline 0%</span><input id="onionSlider" type="range" min="0" max="100" value="50" /><span>Current 100%</span></div>' +
          '<div class="compare-box"><img src="' + esc(s.baselineUrl) + '" alt="baseline" /><img id="onionTop" class="compare-overlay" style="opacity:0.5;" src="' + esc(s.currentUrl) + '" alt="current" /></div>';
        return;
      }

      stage.innerHTML = '<div class="slider-controls"><span>Curtain Position</span><input id="swipeSlider" type="range" min="0" max="100" value="50" /><span>Left: Baseline / Right: Current</span></div>' +
        '<div class="compare-box"><img src="' + esc(s.baselineUrl) + '" alt="baseline" /><img id="swipeTop" class="compare-overlay" style="clip-path:inset(0 0 0 50%);" src="' + esc(s.currentUrl) + '" alt="current" /></div>';
    }

    async function quickReviewVisual(id, decision) {
      await api('/api/v1/visuals/' + encodeURIComponent(id) + '/review', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision, reviewedBy: 'dashboard-user' }),
      });
      if (activeVisual && activeVisual.id === id) {
        document.getElementById('visualInspector').classList.add('hidden');
        activeVisual = null;
      }
      await loadAll();
    }

    async function approveAllVisibleRun() {
      const pendingRunIds = [...new Set(visualSnapshotsCache.filter((s) => s.status === 'new' || s.status === 'diff').map((s) => s.run_id))];
      for (const runId of pendingRunIds) {
        await api('/api/v1/runs/' + encodeURIComponent(runId) + '/visuals/approve-all', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reviewedBy: 'dashboard-user' }),
        });
      }
      await loadAll();
    }

    async function inspectRun(runId) {
      const data = await api('/api/v1/runs/' + encodeURIComponent(runId));
      const card = document.getElementById('runDetailCard');
      card.classList.remove('hidden');
      document.getElementById('detailTitle').textContent = 'Run ' + runId + ' — Balance ' + Math.round((data.balance.balanceEfficiency || 1) * 100) + '% (' + data.balance.workerCount + ' workers)';

      const maxMs = Math.max(1, data.balance.maxWorkerMs || 1);
      document.getElementById('shardTimeline').innerHTML = data.balance.workers.map((w) => {
        const segs = w.specs.map((s) => {
          const pct = Math.max(4, Math.round(((s.actualMs || s.estimatedMs || 100) / maxMs) * 100));
          return '<div class="bar-seg" style="width:' + pct + '%" title="' + esc(s.specFile + ' (' + s.actualMs + 'ms)') + '">' + esc(s.specFile.split('/').pop()) + '</div>';
        }).join('');
        return '<div style="margin-bottom:8px;"><div class="mono" style="margin-bottom:3px;color:var(--muted)">' + esc(w.workerId) + ' — ' + w.specCount + ' specs, ' + (w.totalMs / 1000).toFixed(2) + 's</div><div class="bar-track">' + segs + '</div></div>';
      }).join('');

      const traces = (data.artifacts || []).filter((a) => a.kind === 'trace');
      const traceHtml = traces.length ? '<h4>Uploaded Traces (Zero-Download Same-Origin)</h4>' + traces.map((a) =>
        '<div class="mono" style="margin-bottom:6px;">' + esc(a.filename) + ' (' + a.size_bytes + ' B) — <a style="color:var(--accent)" href="/trace-viewer/?trace=' + encodeURIComponent(location.origin + '/api/v1/artifacts/' + a.id) + '" target="_blank">Open in Trace Viewer</a> | <a style="color:var(--muted)" href="/api/v1/artifacts/' + esc(a.id) + '">Download</a></div>'
      ).join('') : '';

      const visSummary = data.visualSummary && data.visualSummary.total > 0
        ? '<h4>Visual Snapshots (' + data.visualSummary.total + ')</h4><div class="mono" style="margin-bottom:10px;">Matched: ' + data.visualSummary.matched + ' | Diffs: ' + data.visualSummary.diffs + ' | New: ' + data.visualSummary.newSnapshots + ' | Approved: ' + data.visualSummary.approved + '</div>'
        : '';

      document.getElementById('failuresBox').innerHTML = traceHtml + visSummary + '<h4>PR Comment Summary</h4><pre>' + esc(data.prCommentMarkdown) + '</pre>';
    }

    async function activateLicense() {
      const key = document.getElementById('licenseInput').value.trim();
      const res = await api('/api/v1/license', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ licenseKey: key }),
        allowError: true,
      });
      document.getElementById('licenseMsg').textContent = res.valid ? 'Activated: ' + res.tier : 'Rejected: ' + (res.reason || res.error);
      loadAll();
    }

    loadAll().then(() => {
      const runParam = new URLSearchParams(location.search).get('run');
      if (runParam) inspectRun(runParam).catch(() => {});
    });
  </script>
</body>
</html>`;
}
