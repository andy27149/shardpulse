import fs from 'node:fs';
import path from 'node:path';

/**
 * Drop-in Playwright Custom Reporter for ShardPulse.
 * Usage in playwright.config.ts:
 *   reporter: [['@shardpulse/playwright/reporter', { serverUrl: process.env.SHARDPULSE_URL }]]
 */
export default class ShardPulseReporter {
  constructor(options = {}) {
    this.serverUrl = (options.serverUrl || process.env.SHARDPULSE_URL || '').replace(/\/+$/, '');
    this.apiToken = options.apiToken || process.env.SHARDPULSE_API_TOKEN || '';
    this.runId = options.runId || process.env.SHARDPULSE_RUN_ID || '';
    this.workerId = options.workerId || process.env.SHARDPULSE_WORKER_ID || `worker-${process.pid}`;
    this.pendingResults = [];
    this.pendingArtifacts = [];
    this.pendingVisuals = [];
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
    this.pendingResults.push({
      specFile,
      testTitle: titlePath,
      status,
      retries: result.retry || 0,
      durationMs: result.duration || 0,
      workerId: this.workerId,
      errorMessage: firstErr?.message || null,
      errorStack: firstErr?.stack || null,
    });

    for (const att of result.attachments || []) {
      const hasFile = Boolean(att.path && fs.existsSync(att.path));
      const hasBody = Boolean(att.body && Buffer.isBuffer(att.body));
      if (!hasFile && !hasBody) continue;

      // Auto-route attachments prefixed with "visual:" to self-hosted Visual Diff engine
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

    if (this.pendingResults.length > 0) {
      await fetch(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/results`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ results: this.pendingResults }),
      });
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
      await fetch(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/artifacts?${qs}`, {
        method: 'POST',
        headers: artHeaders,
        body: buf,
      });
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
      await fetch(`${this.serverUrl}/api/v1/runs/${encodeURIComponent(this.runId)}/visuals?${qs}`, {
        method: 'POST',
        headers: visHeaders,
        body: buf,
      });
    }
  }
}
