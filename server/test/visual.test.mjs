// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodePngRgba, decodePng, comparePngBuffers } from '../src/ee/png-diff.mjs';
import { createShardPulseApp } from '../src/app.mjs';
import { generateLicenseKeyPair, signLicense, TIERS } from '../src/license.mjs';
import { captureVisualSnapshot } from '../../packages/playwright-client/src/visual.mjs';
import ShardPulseReporter from '../../packages/playwright-client/src/reporter.mjs';

function makeSolidPng(width, height, [r, g, b, a = 255], rect = null) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      let cr = r;
      let cg = g;
      let cb = b;
      let ca = a;
      if (rect && x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h) {
        [cr, cg, cb, ca = 255] = rect.color;
      }
      rgba[idx] = cr;
      rgba[idx + 1] = cg;
      rgba[idx + 2] = cb;
      rgba[idx + 3] = ca;
    }
  }
  return encodePngRgba(width, height, rgba);
}

test('Pure-Node PNG codec & perceptual YIQ pixel diff handles identical, changed, and resized images', () => {
  const basePng = makeSolidPng(40, 30, [20, 30, 48, 255], { x: 10, y: 10, w: 10, h: 5, color: [56, 189, 248, 255] });
  const decoded = decodePng(basePng);
  assert.equal(decoded.width, 40);
  assert.equal(decoded.height, 30);
  assert.equal(decoded.data.length, 40 * 30 * 4);

  // 1. Identical fast-path
  const same = comparePngBuffers(basePng, Buffer.from(basePng));
  assert.equal(same.identicalBytes, true);
  assert.equal(same.diffPixels, 0);
  assert.equal(same.diffRatio, 0);
  assert.equal(same.diffBuffer, null);

  // 2. Changed button color (10x5 = 50 pixels changed out of 1200)
  const mutatedPng = makeSolidPng(40, 30, [20, 30, 48, 255], { x: 10, y: 10, w: 10, h: 5, color: [239, 68, 68, 255] });
  const diff = comparePngBuffers(basePng, mutatedPng, { threshold: 0.1 });
  assert.equal(diff.identicalBytes, false);
  assert.equal(diff.dimensionMismatch, false);
  assert.equal(diff.diffPixels, 50);
  assert.equal(diff.totalPixels, 1200);
  assert.ok(Math.abs(diff.diffRatio - 50 / 1200) < 0.0001);
  assert.ok(Buffer.isBuffer(diff.diffBuffer));

  const diffImg = decodePng(diff.diffBuffer);
  assert.equal(diffImg.width, 40);
  assert.equal(diffImg.height, 30);
  // Check vivid magenta highlight at mutated pixel (12, 12)
  const pIdx = (12 * 40 + 12) * 4;
  assert.deepEqual([...diffImg.data.subarray(pIdx, pIdx + 4)], [255, 46, 136, 255]);

  // 3. Layout height shift (40x30 -> 40x40 => 400 extra rows pixels flagged)
  const tallerPng = makeSolidPng(40, 40, [20, 30, 48, 255], { x: 10, y: 10, w: 10, h: 5, color: [56, 189, 248, 255] });
  const shift = comparePngBuffers(basePng, tallerPng);
  assert.equal(shift.dimensionMismatch, true);
  assert.equal(shift.diffPixels, 400);
  assert.equal(shift.totalPixels, 1600);
  const shiftImg = decodePng(shift.diffBuffer);
  assert.equal(shiftImg.height, 40);
  const sIdx = (35 * 40 + 5) * 4;
  assert.deepEqual([...shiftImg.data.subarray(sIdx, sIdx + 4)], [245, 158, 11, 255]);
});

test('Full self-hosted Visual Diff lifecycle: license gate, upload, approve baseline, match, diff, bulk approve, client & MCP', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shardpulse-vis-'));
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
  const teamKey = signLicense({
    tier: TIERS.TEAM,
    org: 'VisualTest Inc',
    expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
  }, privateKeyPem);

  // Start WITHOUT license first to verify Community 403 gate
  const app = createShardPulseApp({
    dbPath: path.join(tmpDir, 'sp.sqlite'),
    artifactsDir: path.join(tmpDir, 'artifacts'),
    licensePublicKeyPem: publicKeyPem,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Create Run 1
    const r1Res = await fetch(`${baseUrl}/api/v1/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ciBuildId: 'vis-build-1', branch: 'main', specs: ['checkout.spec.ts'] }),
    }).then((r) => r.json());
    const run1Id = r1Res.run.id;

    const baselinePng = makeSolidPng(32, 24, [15, 23, 42, 255], { x: 4, y: 4, w: 8, h: 6, color: [34, 197, 94, 255] });
    const changedPng = makeSolidPng(32, 24, [15, 23, 42, 255], { x: 4, y: 4, w: 8, h: 6, color: [239, 68, 68, 255] });

    // Community edition allows up to 25 visual baselines free for real local evaluation!
    // Verify Community upload succeeds (201) and baseline approval works out of the box.
    const freeTrial = await fetch(`${baseUrl}/api/v1/runs/${run1Id}/visuals?name=community-smoke`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: baselinePng,
    });
    assert.equal(freeTrial.status, 201);

    // Activate Team License
    const act = await fetch(`${baseUrl}/api/v1/license`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ licenseKey: teamKey }),
    }).then((r) => r.json());
    assert.equal(act.valid, true);

    // Upload via @shardpulse/playwright/visual helper -> status = 'new'
    const first = await captureVisualSnapshot(baselinePng, 'checkout-card', {
      serverUrl: baseUrl,
      runId: run1Id,
      viewport: '1280x720',
      specFile: 'checkout.spec.ts',
    });
    assert.equal(first.snapshot.status, 'new');
    assert.equal(first.baselineUrl, null);
    assert.equal(first.diffUrl, null);

    // Approve baseline
    const approved = await fetch(`${baseUrl}/api/v1/visuals/${first.snapshot.id}/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', reviewedBy: 'alice@acme.dev' }),
    }).then((r) => r.json());
    assert.equal(approved.snapshot.status, 'approved');

    // Run 2: identical PNG -> status = 'matched'
    const r2Res = await fetch(`${baseUrl}/api/v1/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ciBuildId: 'vis-build-2', branch: 'feat/nav', specs: ['checkout.spec.ts'] }),
    }).then((r) => r.json());
    const matched = await captureVisualSnapshot(baselinePng, 'checkout-card', {
      serverUrl: baseUrl,
      runId: r2Res.run.id,
      viewport: '1280x720',
      failOnDiff: true,
    });
    assert.equal(matched.snapshot.status, 'matched');
    assert.equal(matched.snapshot.diff_pixels, 0);

    // Run 3: mutated PNG -> status = 'diff', failOnDiff throws, diff PNG downloadable
    const r3Res = await fetch(`${baseUrl}/api/v1/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ciBuildId: 'vis-build-3', branch: 'feat/red-cta', specs: ['checkout.spec.ts'] }),
    }).then((r) => r.json());
    await assert.rejects(
      () => captureVisualSnapshot(changedPng, 'checkout-card', {
        serverUrl: baseUrl,
        runId: r3Res.run.id,
        viewport: '1280x720',
        failOnDiff: true,
      }),
      /Visual regression detected/
    );

    // Also test reporter auto-routing of "visual:*" PNG attachment
    const reporter = new ShardPulseReporter({ serverUrl: baseUrl, runId: r3Res.run.id });
    reporter.onTestEnd(
      { location: { file: path.join(process.cwd(), 'pricing.spec.ts') }, titlePath: () => ['pricing', 'renders tier cards'] },
      {
        status: 'passed',
        retry: 0,
        duration: 420,
        attachments: [{ name: 'visual:pricing-tiers', body: baselinePng, contentType: 'image/png' }],
      }
    );
    await reporter.onEnd();

    // Verify Run 3 detail includes visualSummary & PR comment visual line
    const detail3 = await fetch(`${baseUrl}/api/v1/runs/${r3Res.run.id}`).then((r) => r.json());
    assert.equal(detail3.visualSummary.total, 2);
    assert.equal(detail3.visualSummary.diffs, 1);
    assert.equal(detail3.visualSummary.newSnapshots, 1);
    assert.equal(detail3.visualSummary.visualCheckPassed, false);
    assert.match(detail3.prCommentMarkdown, /Visual Snapshots/);

    const diffSnap = detail3.visuals.find((v) => v.name === 'checkout-card');
    assert.ok(diffSnap.diff_artifact_id);
    const diffPngRes = await fetch(`${baseUrl}/api/v1/artifacts/${diffSnap.diff_artifact_id}`);
    assert.equal(diffPngRes.status, 200);
    assert.equal(diffPngRes.headers.get('content-type'), 'image/png');
    const diffBytes = Buffer.from(await diffPngRes.arrayBuffer());
    assert.equal(decodePng(diffBytes).width, 32);

    // Verify MCP list_visual_diffs returns pending snapshots (2 in Run 3)
    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'list_visual_diffs', arguments: { runId: r3Res.run.id, status: 'pending' } },
      }),
    }).then((r) => r.json());
    const mcpList = JSON.parse(mcpRes.result.content[0].text);
    assert.equal(mcpList.length, 2);
    assert.equal(mcpList[0].name, 'checkout-card');
    assert.equal(mcpList[0].diffPixels, 48);

    // Bulk approve Run 3 pending snapshots
    const bulk = await fetch(`${baseUrl}/api/v1/runs/${r3Res.run.id}/visuals/approve-all`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reviewedBy: 'qa-lead@acme.dev' }),
    }).then((r) => r.json());
    assert.equal(bulk.approvedCount, 2);

    // Confirm baselines table now has 2 baselines (checkout-card + pricing-tiers)
    const baselines = await fetch(`${baseUrl}/api/v1/visuals/baselines`).then((r) => r.json());
    assert.equal(baselines.baselines.length, 2);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    app.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
