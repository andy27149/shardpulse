// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import { detectCiContext, fetchWithRetry, normalizeSpecPath } from './runner.mjs';

/**
 * Drop-in Playwright Custom Reporter for ShardPulse.
 * - Synchronously pins SHARDPULSE_* env vars before Playwright forks workers so standalone
 *   `npx playwright test` + `captureVisualSnapshot()` always join the exact same run.
 * - Handles Playwright's non-awaited onBegin() safely (buffers tests & awaits run init in onEnd()).
 * - Deduplicates retries per test.id (including visual:* attachments), handles test.fail() & interrupted,
 *   normalizes cross-OS titlePaths, and respects multi-browser project metadata.
 */
export default class ShardPulseReporter {
  constructor(options = {}) {
    this.serverUrl = (options.serverUrl || process.env.SHARDPULSE_URL || '').replace(/\/+$/, '');
    this.apiToken = options.apiToken || process.env.SHARDPULSE_API_TOKEN || '';
    this.projectId = options.projectId || process.env.SHARDPULSE_PROJECT || 'default';
    this.runId = options.runId || process.env.SHARDPULSE_RUN_ID || '';
    this.workerId = options.workerId || process.env.SHARDPULSE_WORKER_ID || `worker-${process.pid}`;
    this.failOnVisualDiff = options.failOnVisualDiff !== false;

    this.resultsByKey = new Map();
    this.visualsByKey = new Map();
    this.pendingArtifacts = [];
    this.uploadErrors = [];
    this.globalErrors = [];
    this._runInitPromise = null;

    // Synchronously pin shared env vars so forked Playwright worker processes inherit them
    if (this.serverUrl && !process.env.SHARDPULSE_URL) process.env.SHARDPULSE_URL = this.serverUrl;
    if (this.apiToken && !process.env.SHARDPULSE_API_TOKEN) process.env.SHARDPULSE_API_TOKEN = this.apiToken;
    if (this.projectId && !process.env.SHARDPULSE_PROJECT) process.env.SHARDPULSE_PROJECT = this.projectId;
    if (!this.runId && !process.env.SHARDPULSE_RUN_ID && !process.env.SHARDPULSE_BUILD_ID) {
      process.env.SHARDPULSE_BUILD_ID = detectCiContext().ciBuildId;
    }
  }

  _ensureRun() {
    if (this.runId) return Promise.resolve(this.runId);
    if (!this.serverUrl) return Promise.resolve('');
    if (this._runInitPromise) return this._runInitPromise;

    const ci = detectCiContext();
    const headers = { 'content-type': 'application/json' };
    if (this.apiToken) headers.authorization = `Bearer ${this.apiToken}`;

    this._runInitPromise = (async () => {
      try {
        const res = await fetchWithRetry(`${this.serverUrl}/api/v1/runs`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            projectId: this.projectId,
            ciBuildId: ci.ciBuildId,
            branch: ci.branch,
            commitSha: ci.commitSha,
            specs: [],
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.run?.id) {
            this.runId = data.run.id;
            process.env.SHARDPULSE_RUN_ID = data.run.id;
            return this.runId;
          }
        } else {
          const msg = `[ShardPulseReporter] Failed to auto-register run (${res.status}): ${await res.text()}`;
          this.uploadErrors.push(msg);
          console.error(msg);
        }
      } catch (err) {
        const msg = `[ShardPulseReporter] Failed to reach ${this.serverUrl}: ${err.message}`;
        this.uploadErrors.push(msg);
        console.error(msg);
      }
      return '';
    })();

    return this._runInitPromise;
  }

  onBegin() {
    if (!this.serverUrl) {
      console.warn('[ShardPulseReporter] SHARDPULSE_URL is not configured; skipping telemetry upload.');
      return;
    }
    // Kick off run registration asynchronously; onEnd() always awaits _ensureRun().
    this._ensureRun();
  }

  onError(error) {
    this.globalErrors.push(error?.message || String(error));
  }

  onTestEnd(test, result) {
    if (!this.serverUrl) return;

    const specFile = test.location?.file
      ? normalizeSpecPath(path.relative(process.cwd(), test.location.file))
      : 'unknown.spec.ts';

    const project = typeof test.parent?.project === 'function' ? test.parent.project() : null;
    const projectName = project?.name || '';
    const rawTitleParts = typeof test.titlePath === 'function'
      ? test.titlePath().filter(Boolean).map((p) => String(p).replace(/\\/g, '/'))
      : [String(test.title || 'unnamed test')];
    if (projectName && rawTitleParts[0] !== projectName) {
      rawTitleParts.unshift(projectName);
    }
    const titlePath = rawTitleParts.join(' > ');

    // Respect Playwright test.fail() (expectedStatus === 'failed')
    let status = result.status || 'passed';
    if (test.expectedStatus === 'failed') {
      if (status === 'failed') status = 'passed';
      else if (status === 'passed') status = 'failed';
    }
    if (status === 'passed' && (result.retry || 0) > 0) {
      status = 'flaky';
    }

    const dedupeKey = test.id || `${specFile}::${titlePath}`;
    const prev = this.resultsByKey.get(dedupeKey);
    // Do not let a trailing 'interrupted' hide an earlier concrete failure/timeout
    if (status === 'interrupted' && prev && (prev.status === 'failed' || prev.status === 'timedOut')) {
      status = prev.status;
    }

    const firstErr = result.errors?.[0] || result.error || null;
    this.resultsByKey.set(dedupeKey, {
      specFile,
      testTitle: titlePath,
      status,
      retries: result.retry || 0,
      durationMs: result.duration || 0,
      workerId: this.workerId,
      errorMessage: status === 'passed' || status === 'flaky' ? null : (firstErr?.message || null),
      errorStack: status === 'passed' || status === 'flaky' ? null : (firstErr?.stack || null),
    });

    const browserName = project?.use?.defaultBrowserType || project?.use?.browserName || projectName || 'chromium';
    const vp = project?.use?.viewport;
    const viewport = (vp?.width && vp?.height) ? `${vp.width}x${vp.height}` : '1280x720';

    // Replace previous retry attempt's visual attachments for this test so a passed retry
    // never uploads a broken screenshot from attempt 0.
    const attemptVisuals = [];
    for (const att of result.attachments || []) {
      const hasFile = Boolean(att.path && fs.existsSync(att.path));
      const hasBody = Boolean(att.body && Buffer.isBuffer(att.body));
      if (!hasFile && !hasBody) continue;

      if (typeof att.name === 'string' && att.name.startsWith('visual:') && (att.contentType === 'image/png' || att.path?.endsWith('.png'))) {
        attemptVisuals.push({
          name: att.name.slice('visual:'.length).trim() || titlePath,
          filePath: hasFile ? att.path : null,
          body: hasBody ? att.body : null,
          specFile,
          testTitle: titlePath,
          browser: browserName,
          viewport,
        });
        continue;
      }

      if (!hasFile) continue;
      const isTrace = att.name === 'trace' || att.path.endsWith('.zip');
      const isShot = att.contentType?.startsWith('image/');
      const isVideo = att.contentType?.startsWith('video/');
      if (isTrace || isShot || isVideo) {
        this.pendingArtifacts.push({
          filePath: att.path,
          kind: isTrace ? 'trace' : isShot ? 'screenshot' : 'video',
          contentType: att.contentType || 'application/octet-stream',
          filename: path.basename(att.path),
          specFile,
          testTitle: titlePath,
        });
      }
    }
    this.visualsByKey.set(dedupeKey, attemptVisuals);
  }

  async onEnd() {
    if (!this.serverUrl) return;
    await this._ensureRun();
    if (!this.runId) return;

    const headers = { 'content-type': 'application/json' };
    if (this.apiToken) headers.authorization = `Bearer ${this.apiToken}`;

    const finalResults = [...this.resultsByKey.values()];
    if (finalResults.length > 0) {
      try {
        const res = await fetchWithRetry(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/results`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ results: finalResults }),
        });
        if (!res.ok) {
          const msg = `[ShardPulseReporter] Failed to upload results (${res.status}): ${await res.text()}`;
          this.uploadErrors.push(msg);
          console.error(msg);
        }
      } catch (err) {
        const msg = `[ShardPulseReporter] Result upload error: ${err.message}`;
        this.uploadErrors.push(msg);
        console.error(msg);
      }
    }

    for (const art of this.pendingArtifacts) {
      try {
        if (!fs.existsSync(art.filePath)) continue;
        const qs = new URLSearchParams({
          filename: art.filename,
          kind: art.kind,
          specFile: art.specFile,
          testTitle: art.testTitle,
        });
        const artHeaders = { 'content-type': art.contentType };
        if (this.apiToken) artHeaders.authorization = `Bearer ${this.apiToken}`;
        const stream = fs.createReadStream(art.filePath);
        const res = await fetchWithRetry(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/artifacts?${qs}`, {
          method: 'POST',
          headers: artHeaders,
          body: stream,
          duplex: 'half',
        }, { retries: 1, timeoutMs: 60_000 });
        if (!res.ok) {
          const msg = `[ShardPulseReporter] Failed to upload artifact ${art.filename} (${res.status})`;
          this.uploadErrors.push(msg);
          console.error(msg);
        }
      } catch (err) {
        const msg = `[ShardPulseReporter] Artifact upload error (${art.filename}): ${err.message}`;
        this.uploadErrors.push(msg);
        console.error(msg);
      }
    }

    let visualDiffDetected = false;
    for (const list of this.visualsByKey.values()) {
      for (const vis of list) {
        try {
          const buf = vis.body || (vis.filePath && fs.existsSync(vis.filePath) ? fs.readFileSync(vis.filePath) : null);
          if (!buf) continue;
          const qs = new URLSearchParams({
            name: vis.name,
            specFile: vis.specFile,
            testTitle: vis.testTitle,
            browser: vis.browser || 'chromium',
            viewport: vis.viewport || '1280x720',
          });
          const visHeaders = { 'content-type': 'image/png' };
          if (this.apiToken) visHeaders.authorization = `Bearer ${this.apiToken}`;
          const res = await fetchWithRetry(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/visuals?${qs}`, {
            method: 'POST',
            headers: visHeaders,
            body: buf,
          });
          const text = await res.text();
          if (!res.ok) {
            const msg = `[ShardPulseReporter] Failed to upload visual "${vis.name}" (${res.status}): ${text.slice(0, 200)}`;
            this.uploadErrors.push(msg);
            console.error(msg);
          } else {
            try {
              const parsed = JSON.parse(text);
              if (parsed?.snapshot?.status === 'diff') visualDiffDetected = true;
            } catch { /* ignore */ }
          }
        } catch (err) {
          const msg = `[ShardPulseReporter] Visual upload error ("${vis.name}"): ${err.message}`;
          this.uploadErrors.push(msg);
          console.error(msg);
        }
      }
    }

    if (visualDiffDetected && this.failOnVisualDiff) {
      return { status: 'failed' };
    }
  }
}
