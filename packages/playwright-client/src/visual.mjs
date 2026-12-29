/**
 * Drop-in Playwright visual regression helper for self-hosted ShardPulse servers.
 * Replaces cloud-only Percy / Chromatic / shut-down Lost Pixel with zero external uploads.
 *
 * Usage inside any Playwright test:
 *   import { captureVisualSnapshot } from '@shardpulse/playwright/visual';
 *   await captureVisualSnapshot(page, 'checkout-summary', { fullPage: true });
 */
export async function captureVisualSnapshot(target, name, options = {}) {
  const serverUrl = (options.serverUrl || process.env.SHARDPULSE_URL || '').replace(/\/+$/, '');
  const runId = options.runId || process.env.SHARDPULSE_RUN_ID || '';
  const apiToken = options.apiToken || process.env.SHARDPULSE_API_TOKEN || '';

  if (!serverUrl || !runId) {
    return { skipped: true, reason: 'SHARDPULSE_URL or SHARDPULSE_RUN_ID not set' };
  }

  let imageBuffer;
  let viewport = options.viewport || '';
  if (Buffer.isBuffer(target)) {
    imageBuffer = target;
  } else if (target && typeof target.screenshot === 'function') {
    if (!viewport && typeof target.viewportSize === 'function') {
      const vp = target.viewportSize();
      if (vp?.width && vp?.height) viewport = `${vp.width}x${vp.height}`;
    }
    imageBuffer = await target.screenshot({
      type: 'png',
      fullPage: Boolean(options.fullPage),
      animations: options.animations || 'disabled',
    });
  } else {
    throw new Error('captureVisualSnapshot expects a Playwright Page, Locator, or PNG Buffer');
  }

  const qs = new URLSearchParams({
    name: String(name || '').trim(),
    viewport: viewport || '1280x720',
    browser: options.browser || process.env.SHARDPULSE_BROWSER || 'chromium',
    specFile: options.specFile || '',
    testTitle: options.testTitle || '',
  });
  if (options.threshold !== undefined) qs.set('threshold', String(options.threshold));
  if (options.maxDiffRatio !== undefined) qs.set('maxDiffRatio', String(options.maxDiffRatio));

  const headers = { 'content-type': 'image/png' };
  if (apiToken) headers.authorization = `Bearer ${apiToken}`;

  const resp = await fetch(`${serverUrl}/api/v1/runs/${encodeURIComponent(runId)}/visuals?${qs}`, {
    method: 'POST',
    headers,
    body: imageBuffer,
  });

  const payload = await resp.json();
  if (!resp.ok) {
    throw new Error(`ShardPulse visual upload failed (${resp.status}): ${payload.error || 'unknown error'}`);
  }

  if (options.failOnDiff && payload.snapshot?.status === 'diff') {
    const pct = (payload.snapshot.diff_ratio * 100).toFixed(3);
    throw new Error(
      `Visual regression detected for "${name}": ${payload.snapshot.diff_pixels} px (${pct}%) differ from approved baseline. Review at ${serverUrl}`
    );
  }

  return payload;
}
