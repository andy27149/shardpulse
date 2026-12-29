// SPDX-License-Identifier: MIT
import { detectCiContext, fetchWithRetry } from './runner.mjs';

/**
 * Drop-in Playwright visual regression helper for self-hosted ShardPulse servers.
 * - Auto-detects viewport and browser name (chromium / firefox / webkit) from Playwright Page/Locator.
 * - Safely supports both Page (with fullPage) and Locator (without fullPage).
 * - Auto-registers/joins a run if SHARDPULSE_RUN_ID is unset (using inherited SHARDPULSE_BUILD_ID).
 * - Defaults `failOnDiff` to `true` so visual regressions fail CI automatically unless opted out.
 */
export async function captureVisualSnapshot(target, name, options = {}) {
  const serverUrl = (options.serverUrl || process.env.SHARDPULSE_URL || '').replace(/\/+$/, '');
  const apiToken = options.apiToken || process.env.SHARDPULSE_API_TOKEN || '';
  const projectId = options.projectId || process.env.SHARDPULSE_PROJECT || 'default';
  let runId = options.runId || process.env.SHARDPULSE_RUN_ID || '';

  if (!serverUrl) {
    console.warn(`[ShardPulse] SHARDPULSE_URL is not set; skipping visual snapshot "${name}".`);
    return { skipped: true, reason: 'SHARDPULSE_URL not set' };
  }

  if (!runId) {
    const ci = detectCiContext();
    const regHeaders = { 'content-type': 'application/json' };
    if (apiToken) regHeaders.authorization = `Bearer ${apiToken}`;
    const regRes = await fetchWithRetry(`${serverUrl}/api/v1/runs`, {
      method: 'POST',
      headers: regHeaders,
      body: JSON.stringify({
        projectId,
        ciBuildId: ci.ciBuildId,
        branch: ci.branch,
        commitSha: ci.commitSha,
        specs: [],
      }),
    });
    if (!regRes.ok) {
      throw new Error(`ShardPulse auto-run registration failed (${regRes.status}): ${await regRes.text()}`);
    }
    const regData = await regRes.json();
    runId = regData.run.id;
    process.env.SHARDPULSE_RUN_ID = runId;
  }

  let imageBuffer;
  let viewport = options.viewport || '';
  let detectedBrowser = options.browser || process.env.SHARDPULSE_BROWSER || '';

  if (Buffer.isBuffer(target)) {
    imageBuffer = target;
  } else if (target && typeof target.screenshot === 'function') {
    const isLocator = typeof target.page === 'function';
    const pageObj = isLocator ? target.page() : target;
    if (!viewport && typeof pageObj?.viewportSize === 'function') {
      const vp = pageObj.viewportSize();
      if (vp?.width && vp?.height) viewport = `${vp.width}x${vp.height}`;
    }
    if (!detectedBrowser) {
      try {
        detectedBrowser = pageObj?.context?.()?.browser?.()?.browserType?.()?.name?.() || '';
      } catch {
        detectedBrowser = '';
      }
    }
    const shotOpts = {
      type: 'png',
      animations: options.animations || 'disabled',
    };
    if (!isLocator) {
      shotOpts.fullPage = Boolean(options.fullPage);
    }
    imageBuffer = await target.screenshot(shotOpts);
  } else {
    throw new Error('captureVisualSnapshot expects a Playwright Page, Locator, or PNG Buffer');
  }

  const qs = new URLSearchParams({
    name: String(name || '').trim(),
    viewport: viewport || '1280x720',
    browser: detectedBrowser || 'chromium',
    specFile: options.specFile || '',
    testTitle: options.testTitle || '',
  });
  if (options.threshold !== undefined) qs.set('threshold', String(options.threshold));
  if (options.maxDiffRatio !== undefined) qs.set('maxDiffRatio', String(options.maxDiffRatio));

  const headers = { 'content-type': 'image/png' };
  if (apiToken) headers.authorization = `Bearer ${apiToken}`;

  const resp = await fetchWithRetry(`${serverUrl}/api/v1/runs/${encodeURIComponent(runId)}/visuals?${qs}`, {
    method: 'POST',
    headers,
    body: imageBuffer,
  });

  const rawText = await resp.text();
  let payload = {};
  try {
    payload = rawText ? JSON.parse(rawText) : {};
  } catch {
    payload = { error: rawText.slice(0, 300) };
  }

  if (!resp.ok) {
    throw new Error(`ShardPulse visual upload failed (${resp.status}): ${payload.error || 'unknown error'}`);
  }

  const failOnDiff = options.failOnDiff !== false;
  if (failOnDiff && payload.snapshot?.status === 'diff') {
    const pct = (payload.snapshot.diff_ratio * 100).toFixed(3);
    throw new Error(
      `Visual regression detected for "${name}": ${payload.snapshot.diff_pixels} px (${pct}%) differ from approved baseline. Review at ${serverUrl}`
    );
  }

  return payload;
}
