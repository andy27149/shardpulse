// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createShardPulseApp } from '../src/app.mjs';
import { generateLicenseKeyPair, signLicense, TIERS } from '../src/license.mjs';

test('Full HTTP E2E lifecycle: license activation -> 4 workers lease/complete -> trace upload -> same-origin fetch -> MCP -> dashboard', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shardpulse-e2e-'));
  const { publicKeyPem, privateKeyPem } = generateLicenseKeyPair();
  const teamKey = signLicense({
    tier: TIERS.TEAM,
    org: 'TestOps Inc',
    expiresAt: new Date(Date.now() + 86400_000 * 30).toISOString(),
  }, privateKeyPem);

  const { server, db } = createShardPulseApp({
    dbPath: path.join(tmpDir, 'db.sqlite'),
    artifactsDir: path.join(tmpDir, 'artifacts'),
    licensePublicKeyPem: publicKeyPem,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Activate Team license offline
    const licResp = await fetch(`${base}/api/v1/license`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ licenseKey: teamKey }),
    });
    assert.equal(licResp.status, 200);
    const licJson = await licResp.json();
    assert.equal(licJson.valid, true);
    assert.equal(licJson.tier, 'team');

    // 2. Register run with 6 specs
    const specs = ['s1.spec.ts', 's2.spec.ts', 's3.spec.ts', 's4.spec.ts', 's5.spec.ts', 's6.spec.ts'];
    const runResp = await fetch(`${base}/api/v1/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ciBuildId: 'gh-999', branch: 'main', commitSha: '1234567', specs }),
    });
    assert.equal(runResp.status, 201);
    const { run, dynamicShardingEnabled } = await runResp.json();
    assert.equal(dynamicShardingEnabled, true);

    // 3. 4 concurrent workers claim all 6 specs without duplicates
    const seen = new Set();
    await Promise.all(['w1', 'w2', 'w3', 'w4'].map(async (wid) => {
      while (true) {
        const leaseRes = await fetch(`${base}/api/v1/runs/${run.id}/lease`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workerId: wid, batchSize: 1 }),
        });
        const lease = await leaseRes.json();
        if (!lease.tasks.length) break;
        const task = lease.tasks[0];
        assert.equal(seen.has(task.specFile), false, `Duplicate lease detected for ${task.specFile}`);
        seen.add(task.specFile);

        await fetch(`${base}/api/v1/runs/${run.id}/results`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            results: [{ specFile: task.specFile, testTitle: `runs ${task.specFile}`, status: 'passed', durationMs: 500, workerId: wid }],
          }),
        });

        await fetch(`${base}/api/v1/runs/${run.id}/complete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ specFile: task.specFile, workerId: wid, actualMs: 500 }),
        });
      }
    }));
    assert.equal(seen.size, 6);

    // 4. Upload a binary trace.zip and download same-origin
    const fakeZip = Buffer.from('PK\x03\x04fake-playwright-trace-payload');
    const upRes = await fetch(`${base}/api/v1/runs/${run.id}/artifacts?filename=s1-trace.zip&kind=trace&specFile=s1.spec.ts`, {
      method: 'POST',
      headers: { 'content-type': 'application/zip' },
      body: fakeZip,
    });
    assert.equal(upRes.status, 201);
    const uploaded = await upRes.json();
    assert.ok(uploaded.traceViewerUrl.includes('/trace-viewer/?trace='));

    const dlRes = await fetch(uploaded.downloadUrl);
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.deepEqual(dlBuf, fakeZip);

    // 5. Query MCP endpoint
    const mcpRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'get_shard_balance', arguments: { runId: run.id } } }),
    });
    const mcpJson = await mcpRes.json();
    const balance = JSON.parse(mcpJson.result.content[0].text);
    assert.equal(balance.totalActualMs, 3000);

    // 6. Verify embedded HTML dashboard serves cleanly
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /ShardPulse/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
