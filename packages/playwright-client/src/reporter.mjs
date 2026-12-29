// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import { detectCiContext } from './runner.mjs';

/**
 * Drop-in Playwright Custom Reporter for ShardPulse.
 * - Deduplicates retry attempts so flaky tests passing on retry are recorded ONCE as 'flaky' (not hard failed).
 * - Automatically registers/joins a run in onBegin() when SHARDPULSE_RUN_ID is not pre-set by shardpulse-run.
 * - Auto-routes `visual:*` PNG attachments to ShardPulse's self-hosted Visual Diff engine.
 */
export default class ShardPulseReporter {
  constructor(options = {}) {
    this.serverUrl = (options.serverUrl || process.env.SHARDPULSE_URL || '').replace(/\/+$/, '');
    this.apiToken = options.apiToken || process.env.SHARDPULSE_API_TOKEN || '';
    this.projectId = options.projectId || process.env.SHARDPULSE_PROJECT || 'default';
    this.runId = options.runId || process.env.SHARDPULSE_RUN_ID || '';
    this.workerId = options.workerId || process.env.SHARDPULSE_WORKER_ID || `worker-${process.pid}`;
    this.resultsByKey = new Map();
    this.pendingArtifacts = [];
    this.pendingVisuals = [];
    this.uploadErrors = [];
  }

  async onBegin() {
    if (!this.serverUrl) {
      console.warn('[ShardPulseReporter] SHARDPULSE_URL is not configured; skipping telemetry upload.');
      return;
    }
    if (this.runId) return;

    // Auto-create / join a run when invoked directly via `npx playwright test` (without shardpulse-run)
    const ci = detectCiContext();
    const headers = { 'content-type': 'application/json' };
    if (this.apiToken) headers.authorization = `Bearer ${this.apiToken}`;
    try {
      const res = await fetch(`${this.serverUrl}/api/v1/runs`, {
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
        }
      } else {
        console.error(`[ShardPulseReporter] Failed to auto-register run (${res.status}): ${await res.text()}`);
      }
    } catch (err) {
      console.error(`[ShardPulseReporter] Failed to reach ${this.serverUrl}: ${err.message}`);
    }
  }

  onTestEnd(test, result) {
    if (!this.serverUrl || !this.runId) return;

    const specFile = test.location?.file
      ? path.relative(process.cwd(), test.location.file).replace(/\\/g, '/')
      : 'unknown.spec.ts';
    const titlePath = typeof test.titlePath === 'function'
      ? test.titlePath().filter(Boolean).join(' > ')
      : test.title || 'unnamed test';

    let status = result.status || 'passed';
    if (status === 'passed' && (result.retry || 0) > 0) {
      status = 'flaky';
    }

    const firstErr = result.errors?.[0] || result.error || null;
    // Key by Playwright test.id (or spec::title) so retry attempts overwrite earlier failures
    // and only the final outcome is sent to ShardPulse.
    const dedupeKey = test.id || `${specFile}::${titlePath}`;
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

    for (const att of result.attachments || []) {
      const hasFile = Boolean(att.path && fs.existsSync(att.path));
      const hasBody = Boolean(att.body && Buffer.isBuffer(att.body));
      if (!hasFile && !hasBody) continue;

      if (typeof att.name === 'string' && att.name.startsWith('visual:') && (att.contentType === 'image/png' || att.path?.endsWith('.png'))) {
        this.pendingVisuals.push({
          name: att.name.slice('visual:'.length).trim() || titlePath,
          filePath: hasFile ? att.path : null,
          body: hasBody ? att.body : null,
          specFile,
          testTitle: titlePath,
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
  }

  async onEnd() {
    if (!this.serverUrl || !this.runId) return;
    const headers = { 'content-type': 'application/json' };
    if (this.apiToken) headers.authorization = `Bearer ${this.apiToken}`;

    const finalResults = [...this.resultsByKey.values()];
    if (finalResults.length > 0) {
      const res = await fetch(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/results`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ results: finalResults }),
      });
      if (!res.ok) {
        const msg = `[ShardPulseReporter] Failed to upload results (${res.status}): ${await res.text()}`;
        this.uploadErrors.push(msg);
        console.error(msg);
      }
    }

    for (const art of this.pendingArtifacts) {
      const buf = fs.readFileSync(art.filePath);
      const qs = new URLSearchParams({
        filename: art.filename,
        kind: art.kind,
        specFile: art.specFile,
        testTitle: art.testTitle,
      });
      const artHeaders = { 'content-type': art.contentType };
      if (this.apiToken) artHeaders.authorization = `Bearer ${this.apiToken}`;
      const res = await fetch(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/artifacts?${qs}`, {
        method: 'POST',
        headers: artHeaders,
        body: buf,
      });
      if (!res.ok) {
        const msg = `[ShardPulseReporter] Failed to upload artifact ${art.filename} (${res.status})`;
        this.uploadErrors.push(msg);
        console.error(msg);
      }
    }

    for (const vis of this.pendingVisuals) {
      const buf = vis.body || fs.readFileSync(vis.filePath);
      const qs = new URLSearchParams({
        name: vis.name,
        specFile: vis.specFile,
        testTitle: vis.testTitle,
      });
      const visHeaders = { 'content-type': 'image/png' };
      if (this.apiToken) visHeaders.authorization = `Bearer ${this.apiToken}`;
      const res = await fetch(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/visuals?${qs}`, {
        method: 'POST',
        headers: visHeaders,
        body: buf,
      });
      if (!res.ok) {
        const msg = `[ShardPulseReporter] Failed to upload visual "${vis.name}" (${res.status}): ${await res.text()}`;
        this.uploadErrors.push(msg);
        console.error(msg);
      }
    }
  }
}
