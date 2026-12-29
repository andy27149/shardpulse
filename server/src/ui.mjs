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
    .tabs { display: flex; gap: 8px; padding: 12px 24px 0; border-bottom: 1px solid var(--border); background: var(--surface); overflow-x: auto; flex-wrap: nowrap; }
    .tab { padding: 8px 14px; cursor: pointer; border: none; background: transparent; color: var(--muted); font-weight: 600; border-bottom: 2px solid transparent; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
    .tab.active { color: var(--text); border-bottom-color: var(--accent); }
    main { max-width: 1280px; margin: 0 auto; padding: 20px 24px 56px; }
    .banner { padding: 12px 16px; border-radius: 8px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 13px; border: 1px solid var(--border); background: var(--surface-2); }
    .banner.err { border-color: rgba(239,68,68,.5); background: rgba(239,68,68,.12); color: #fecaca; }
    .banner.ok { border-color: rgba(34,197,94,.45); background: rgba(34,197,94,.12); color: #bbf7d0; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 20px; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
    .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-value { font-size: 26px; font-weight: 700; font-family: var(--mono); margin-top: 4px; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; min-width: 640px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th { font-size: 11px; text-transform: uppercase; color: var(--muted); letter-spacing: 0.05em; }
    tr:hover td { background: rgba(56,189,248,0.04); }
    .mono { font-family: var(--mono); font-size: 12px; }
    .btn { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 600; }
    .btn:hover:not(:disabled) { border-color: var(--accent); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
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
    .compare-box { position: relative; max-width: 960px; margin: 14px auto 0; background: var(--bg); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; user-select: none; touch-action: none; }
    .compare-box img { display: block; width: 100%; height: auto; pointer-events: none; }
    .compare-overlay { position: absolute; inset: 0; pointer-events: none; }
    .swipe-line { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--accent); box-shadow: 0 0 8px var(--accent); pointer-events: none; }
    .corner-tag { position: absolute; top: 8px; font-family: var(--mono); font-size: 10px; padding: 2px 7px; border-radius: 4px; background: rgba(11,14,20,0.82); color: var(--text); border: 1px solid var(--border); pointer-events: none; }
    .slider-controls { display: flex; align-items: center; gap: 12px; margin-top: 12px; font-family: var(--mono); font-size: 12px; color: var(--muted); }
    .slider-controls input[type="range"] { flex: 1; max-width: 360px; }
    .quota-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
    .quota-item { background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
    .empty-guide { padding: 18px; color: var(--muted); font-size: 13px; }
    .auth-overlay { position: fixed; inset: 0; background: rgba(7,10,16,0.92); display: flex; align-items: center; justify-content: center; z-index: 999; padding: 20px; }
    .auth-box { max-width: 420px; width: 100%; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 24px; }
    @media (max-width: 820px) { .grid, .quota-grid { grid-template-columns: repeat(2, 1fr); } .visual-stage { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <div id="authModal" class="auth-overlay hidden">
    <form id="authForm" class="auth-box">
      <h3 style="margin:0 0 8px;">Sign in to ShardPulse</h3>
      <p style="color:var(--muted);margin:0 0 14px;font-size:13px;">This instance is protected by <code>SHARDPULSE_API_TOKEN</code>. Enter your token to start an HttpOnly browser session.</p>
      <input id="authTokenInput" type="password" autocomplete="current-password" placeholder="SHARDPULSE_API_TOKEN" required />
      <div style="margin-top:12px;display:flex;gap:10px;align-items:center;">
        <button type="submit" class="btn primary" id="loginSubmitBtn">Sign In</button>
        <span id="authErr" class="mono" style="color:var(--red);"></span>
      </div>
    </form>
  </div>

  <header>
    <div class="brand"><span class="dot"></span> ShardPulse <span class="badge">Self-Hosted</span></div>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
      <select id="projectSelect" title="Select Project"><option value="default">default</option></select>
      <span id="licenseBadge" class="badge">Checking license...</span>
      <span id="memBadge" class="badge">RAM: -- MB</span>
      <button id="logoutBtn" class="btn hidden" data-action="logout">Sign Out</button>
    </div>
  </header>
  <nav class="tabs">
    <button class="tab active" data-tab="runs">CI Runs &amp; Shards</button>
    <button class="tab" data-tab="visuals">Visual Diffs <span id="visualBadge" class="badge">0</span></button>
    <button class="tab" data-tab="flaky">Flaky Quarantine</button>
    <button class="tab" data-tab="license">License &amp; MCP</button>
  </nav>
  <main>
    <div id="uiBanner" class="banner hidden">
      <span id="uiBannerMsg"></span>
      <div style="display:flex;gap:8px;align-items:center;">
        <button id="uiBannerUpgrade" class="btn primary hidden" data-action="goto-license">Upgrade / Activate Key</button>
        <button class="btn" data-action="dismiss-banner">Dismiss</button>
      </div>
    </div>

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
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Run ID</th><th>Branch</th><th>Status</th><th>Specs</th><th>Pass / Fail / Flaky / Quarantined</th><th>Actions</th>
              </tr>
            </thead>
            <tbody id="runsBody"></tbody>
          </table>
        </div>
      </div>

      <div id="runDetailCard" class="card hidden">
        <div class="section-title">
          <span id="detailTitle">Run Detail</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn" data-action="copy-run-link">Copy Run Link</button>
            <button class="btn" data-action="close-run">Close</button>
          </div>
        </div>
        <div id="shardTimeline" style="margin-bottom:18px;"></div>
        <div id="failuresBox"></div>
      </div>
    </section>

    <section id="tab-visuals" class="hidden">
      <div class="card" style="margin-bottom:18px;">
        <div class="section-title">
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <span>Self-Hosted Visual Regression &amp; Baseline Approval</span>
            <span id="baselineQuotaBadge" class="badge">Baselines: --</span>
          </div>
          <div class="pill-row">
            <button class="pill-btn active" data-action="vfilter" data-filter="pending">Pending Review</button>
            <button class="pill-btn" data-action="vfilter" data-filter="diff">Diffs Only</button>
            <button class="pill-btn" data-action="vfilter" data-filter="new">New</button>
            <button class="pill-btn" data-action="vfilter" data-filter="approved">Approved</button>
            <button class="pill-btn" data-action="vfilter" data-filter="all">All</button>
            <button class="btn approve" id="approveAllBtn" data-action="approve-all" disabled>Approve All Pending (0)</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Snapshot</th><th>Viewport / Browser</th><th>Run / Branch</th><th>Diff %</th><th>Status</th><th>Actions</th></tr>
            </thead>
            <tbody id="visualsBody"></tbody>
          </table>
        </div>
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
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Spec</th><th>Test</th><th>Runs</th><th>Flake Rate</th><th>Status</th><th>Action</th></tr>
            </thead>
            <tbody id="flakyBody"></tbody>
          </table>
        </div>
      </div>
    </section>

    <section id="tab-license" class="hidden">
      <div class="card" style="margin-bottom:16px;">
        <div class="section-title">
          <span>Offline Ed25519 License Status</span>
          <a id="upgradeCtaLink" class="btn primary hidden" href="https://shardpulse.dstchecker.com/#pricing" target="_blank" rel="noopener">Get Team / Business Key</a>
        </div>
        <div id="licenseQuotaGrid" class="quota-grid"></div>
        <details style="margin-bottom:12px;">
          <summary class="mono" style="cursor:pointer;color:var(--muted);">Raw License Payload</summary>
          <pre id="licenseDetails" style="margin-top:8px;">Loading...</pre>
        </details>
        <div>
          <label class="kpi-label" style="display:block;margin-bottom:6px;">Activate Team / Business Offline License Key (SP1...)</label>
          <textarea id="licenseInput" rows="3" placeholder="SP1.eyJ..."></textarea>
          <div style="margin-top:8px;display:flex;gap:8px;align-items:center;">
            <button class="btn primary" data-action="activate-license">Activate Offline Key</button>
            <span id="licenseMsg" class="mono"></span>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="section-title">
          <span>Local Private MCP Server Endpoint (Claude Code / Cursor) <span id="mcpTierBadge" class="badge"></span></span>
          <button class="btn" data-action="copy-mcp">Copy JSON</button>
        </div>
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
    let activeRunId = null;
    let activePrMarkdown = '';
    let compareMode = 'side';

    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }

    function fmtLimit(val) {
      return val == null ? 'Unlimited' : String(val);
    }

    function showBanner(msg, type = 'err', showUpgrade = false) {
      const b = document.getElementById('uiBanner');
      b.className = 'banner ' + (type === 'ok' ? 'ok' : 'err');
      document.getElementById('uiBannerMsg').textContent = msg;
      document.getElementById('uiBannerUpgrade').classList.toggle('hidden', !showUpgrade);
      b.classList.remove('hidden');
    }

    function hideBanner() {
      document.getElementById('uiBanner').classList.add('hidden');
    }

    function switchTab(tabName) {
      document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
      document.querySelectorAll('main > section').forEach((s) => s.classList.add('hidden'));
      const target = document.getElementById('tab-' + tabName);
      if (target) target.classList.remove('hidden');
      if (tabName === 'visuals') loadVisuals().catch((e) => showBanner(e.message));
    }

    async function copyText(text, btn) {
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = 'Copied ✓';
        setTimeout(() => { btn.textContent = orig; }, 1400);
      } catch {
        showBanner('Clipboard copy unavailable in this browser context.');
      }
    }

    async function api(urlPath, opts) {
      const r = await fetch(urlPath, opts);
      if (r.status === 401) {
        const modal = document.getElementById('authModal');
        modal.classList.remove('hidden');
        setTimeout(() => document.getElementById('authTokenInput')?.focus(), 20);
        throw Object.assign(new Error('AUTH_REQUIRED'), { status: 401 });
      }
      const data = await r.json().catch(() => ({}));
      if (!r.ok && !opts?.allowError) {
        throw Object.assign(new Error(data.error || ('HTTP ' + r.status)), { status: r.status });
      }
      return data;
    }

    document.getElementById('projectSelect').addEventListener('change', (e) => {
      currentProject = e.target.value || 'default';
      loadAll();
    });

    document.getElementById('authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const token = document.getElementById('authTokenInput').value;
      const btn = document.getElementById('loginSubmitBtn');
      btn.disabled = true;
      try {
        const resp = await fetch('/api/v1/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        if (resp.ok) {
          document.getElementById('authErr').textContent = '';
          document.getElementById('authTokenInput').value = '';
          document.getElementById('authModal').classList.add('hidden');
          await loadAll();
        } else {
          const data = await resp.json().catch(() => ({}));
          document.getElementById('authErr').textContent = data.error || 'Invalid token';
        }
      } catch (err) {
        document.getElementById('authErr').textContent = err.message || 'Network error';
      } finally {
        btn.disabled = false;
      }
    });

    // Safe event delegation (zero inline onclick XSS vectors)
    document.addEventListener('click', async (e) => {
      const tabBtn = e.target.closest('.tab[data-tab]');
      if (tabBtn) return switchTab(tabBtn.dataset.tab);

      const btn = e.target.closest('[data-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action;

      try {
        if (action === 'dismiss-banner') return hideBanner();
        if (action === 'goto-license') { hideBanner(); return switchTab('license'); }
        if (action === 'logout') {
          await fetch('/api/v1/auth/logout', { method: 'POST' });
          location.reload();
          return;
        }
        if (action === 'refresh') return await loadAll();
        if (action === 'close-run') return document.getElementById('runDetailCard').classList.add('hidden');
        if (action === 'close-visual') return document.getElementById('visualInspector').classList.add('hidden');
        if (action === 'copy-mcp') return copyText(document.getElementById('mcpSnippet').textContent, btn);
        if (action === 'copy-pr-md') return copyText(activePrMarkdown, btn);
        if (action === 'copy-run-link' && activeRunId) return copyText(location.origin + '/?run=' + encodeURIComponent(activeRunId), btn);
        if (action === 'inspect-run') return await inspectRun(btn.dataset.runId);
        if (action === 'vfilter') {
          visualFilter = btn.dataset.filter;
          document.querySelectorAll('[data-action="vfilter"]').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          return await loadVisuals();
        }
        if (action === 'vmode') {
          compareMode = btn.dataset.mode;
          document.getElementById('modeSideBtn').classList.toggle('active', compareMode === 'side');
          document.getElementById('modeSwipeBtn').classList.toggle('active', compareMode === 'swipe');
          document.getElementById('modeOnionBtn').classList.toggle('active', compareMode === 'onion');
          return renderCompareStage();
        }
        if (action === 'inspect-visual') return openVisualInspector(btn.dataset.visualId);
        if (action === 'quick-review') {
          btn.disabled = true;
          try { await quickReviewVisual(btn.dataset.visualId, btn.dataset.decision); } finally { btn.disabled = false; }
          return;
        }
        if (action === 'review-active' && activeVisual) {
          btn.disabled = true;
          try { await quickReviewVisual(activeVisual.id, btn.dataset.decision); } finally { btn.disabled = false; }
          return;
        }
        if (action === 'approve-all') {
          btn.disabled = true;
          try { await approveAllVisibleRun(); } finally { btn.disabled = false; }
          return;
        }
        if (action === 'toggle-quarantine') {
          const item = flakyCache[Number(btn.dataset.idx)];
          if (!item) return;
          btn.disabled = true;
          try {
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
            await loadAll();
          } finally { btn.disabled = false; }
          return;
        }
        if (action === 'activate-license') return await activateLicense();
      } catch (err) {
        if (err.message !== 'AUTH_REQUIRED') {
          showBanner(err.message || 'Action failed', 'err', err.status === 403);
        }
      }
    });

    function updateSwipePosition(pct) {
      const clamped = Math.max(0, Math.min(100, Number(pct) || 50));
      const top = document.getElementById('swipeTop');
      const line = document.getElementById('swipeLine');
      const slider = document.getElementById('swipeSlider');
      if (top) top.style.clipPath = 'inset(0 0 0 ' + clamped + '%)';
      if (line) line.style.left = clamped + '%';
      if (slider) slider.value = String(Math.round(clamped));
    }

    document.addEventListener('input', (e) => {
      if (e.target.id === 'onionSlider') {
        const el = document.getElementById('onionTop');
        if (el) el.style.opacity = String(Number(e.target.value) / 100);
      } else if (e.target.id === 'swipeSlider') {
        updateSwipePosition(e.target.value);
      }
    });

    document.addEventListener('pointermove', (e) => {
      if (e.buttons !== 1) return;
      const box = e.target.closest('#swipeCompareBox');
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (rect.width > 0) updateSwipePosition(((e.clientX - rect.left) / rect.width) * 100);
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
        document.getElementById('logoutBtn').classList.toggle('hidden', !status.authEnabled);

        const lic = status.license;
        const feats = lic.features || {};
        const lb = document.getElementById('licenseBadge');
        lb.textContent = (lic.tier || 'community').toUpperCase() + (lic.valid ? ' (Verified)' : ' (Free Core)');
        lb.className = 'badge ' + (lic.valid ? 'ok' : '');
        document.getElementById('upgradeCtaLink').classList.toggle('hidden', Boolean(lic.valid));

        // Human-readable quota summary (never shows Infinity as "null")
        document.getElementById('licenseQuotaGrid').innerHTML = [
          ['Tier', (lic.tier || 'community').toUpperCase()],
          ['Projects', fmtLimit(feats.maxProjects)],
          ['Concurrent Workers', fmtLimit(feats.maxConcurrentWorkers)],
          ['Visual Baselines', status.visualBaselines + ' / ' + fmtLimit(feats.maxVisualBaselines)],
        ].map(([k, v]) => '<div class="quota-item"><div class="kpi-label">' + esc(k) + '</div><div class="mono" style="font-size:15px;font-weight:700;margin-top:4px;">' + esc(v) + '</div></div>').join('');

        document.getElementById('licenseDetails').textContent = JSON.stringify(lic, null, 2);

        const mcpServerCfg = { type: 'http', url: location.origin + '/mcp' };
        if (status.authEnabled) {
          mcpServerCfg.headers = { Authorization: 'Bearer YOUR_SHARDPULSE_API_TOKEN' };
        }
        document.getElementById('mcpSnippet').textContent = JSON.stringify({ mcpServers: { shardpulse: mcpServerCfg } }, null, 2);
        const mcpBadge = document.getElementById('mcpTierBadge');
        mcpBadge.textContent = feats.mcpServer ? 'Enabled' : 'Requires Team/Business';
        mcpBadge.className = 'badge ' + (feats.mcpServer ? 'ok' : 'warn');

        // Visual Baseline quota badge
        const qBadge = document.getElementById('baselineQuotaBadge');
        const maxB = feats.maxVisualBaselines;
        const usedB = status.visualBaselines || 0;
        qBadge.textContent = 'Baselines: ' + usedB + ' / ' + fmtLimit(maxB);
        qBadge.className = 'badge ' + (maxB != null && usedB >= maxB ? 'fail' : (maxB != null && usedB / maxB >= 0.8 ? 'warn' : 'ok'));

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
          runsBody.innerHTML = '<tr><td colspan="6" class="empty-guide">No CI runs recorded yet. Run locally with:<br/><code>SHARDPULSE_URL=' + esc(location.origin) + ' npx playwright test</code> &nbsp;or try <code>npm run demo</code> from the repo.</td></tr>';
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
          flakyBody.innerHTML = '<tr><td colspan="6" class="empty-guide">No flaky or failing tests observed yet. Enable <code>retries: 2</code> in <code>playwright.config.ts</code> to track flakes automatically.</td></tr>';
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
        if (err.message !== 'AUTH_REQUIRED') showBanner(err.message || 'Failed to load dashboard data');
      }
    }

    async function loadVisuals() {
      const data = await api('/api/v1/visuals?projectId=' + encodeURIComponent(currentProject) + '&status=' + encodeURIComponent(visualFilter) + '&limit=100');
      visualSnapshotsCache = data.snapshots || [];
      const pendingCount = visualSnapshotsCache.filter((s) => s.status === 'new' || s.status === 'diff').length;
      const approveAllBtn = document.getElementById('approveAllBtn');
      approveAllBtn.textContent = 'Approve All Pending (' + pendingCount + ')';
      approveAllBtn.disabled = pendingCount === 0;

      const body = document.getElementById('visualsBody');
      if (visualSnapshotsCache.length === 0) {
        body.innerHTML = '<tr><td colspan="6" class="empty-guide">No visual snapshots in this filter. Call <code>captureVisualSnapshot(page, &quot;checkout&quot;)</code> or attach <code>visual:*</code> PNGs from Playwright.</td></tr>';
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

      stage.innerHTML = '<div class="slider-controls"><span>Curtain Position (or drag image)</span><input id="swipeSlider" type="range" min="0" max="100" value="50" /><span>Left: Baseline / Right: Current</span></div>' +
        '<div id="swipeCompareBox" class="compare-box" style="cursor:ew-resize;">' +
          '<img src="' + esc(s.baselineUrl) + '" alt="baseline" />' +
          '<img id="swipeTop" class="compare-overlay" style="clip-path:inset(0 0 0 50%);" src="' + esc(s.currentUrl) + '" alt="current" />' +
          '<div id="swipeLine" class="swipe-line" style="left:50%;"></div>' +
          '<span class="corner-tag" style="left:8px;">BASELINE</span>' +
          '<span class="corner-tag" style="right:8px;">CURRENT</span>' +
        '</div>';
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
      showBanner('Visual snapshot ' + (decision === 'approve' ? 'approved as baseline.' : 'marked as rejected.'), 'ok');
      await loadAll();
    }

    async function approveAllVisibleRun() {
      const pendingRunIds = [...new Set(visualSnapshotsCache.filter((s) => s.status === 'new' || s.status === 'diff').map((s) => s.run_id))];
      let totalApproved = 0;
      for (const runId of pendingRunIds) {
        const res = await api('/api/v1/runs/' + encodeURIComponent(runId) + '/visuals/approve-all', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reviewedBy: 'dashboard-user' }),
        });
        totalApproved += res.approvedCount || 0;
      }
      showBanner('Approved ' + totalApproved + ' pending visual snapshot(s) as baselines.', 'ok');
      await loadAll();
    }

    async function inspectRun(runId) {
      const data = await api('/api/v1/runs/' + encodeURIComponent(runId));
      activeRunId = runId;
      activePrMarkdown = data.prCommentMarkdown || '';
      const card = document.getElementById('runDetailCard');
      card.classList.remove('hidden');
      document.getElementById('detailTitle').textContent = 'Run ' + runId + ' — Balance ' + Math.round((data.balance.balanceEfficiency || 1) * 100) + '% (' + data.balance.workerCount + ' workers)';

      const maxMs = Math.max(1, data.balance.maxWorkerMs || 1);
      document.getElementById('shardTimeline').innerHTML = data.balance.workers.map((w) => {
        const rawPcts = w.specs.map((s) => Math.max(0.5, ((s.actualMs || s.estimatedMs || 100) / maxMs) * 100));
        const sumPct = rawPcts.reduce((a, b) => a + b, 0);
        const scale = sumPct > 100 ? (100 / sumPct) : 1;
        const segs = w.specs.map((s, i) => {
          const pct = (rawPcts[i] * scale).toFixed(2);
          const showLabel = Number(pct) >= 8;
          return '<div class="bar-seg" style="width:' + pct + '%" title="' + esc(s.specFile + ' (' + (s.actualMs || 0) + 'ms)') + '">' + (showLabel ? esc(s.specFile.split('/').pop()) : '') + '</div>';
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

      document.getElementById('failuresBox').innerHTML = traceHtml + visSummary +
        '<div class="section-title" style="margin-top:12px;"><span>PR Comment Summary</span><button class="btn" data-action="copy-pr-md">Copy Markdown</button></div>' +
        '<pre>' + esc(activePrMarkdown) + '</pre>';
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
      if (res.valid) showBanner('Activated ' + res.tier.toUpperCase() + ' offline license successfully.', 'ok');
      await loadAll();
    }

    loadAll().then(() => {
      const runParam = new URLSearchParams(location.search).get('run');
      if (runParam) inspectRun(runParam).catch(() => {});
    });
  </script>
</body>
</html>`;
}
