// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createShardPulseApp } from '../../../server/src/app.mjs';
import { generateLicenseKeyPair, signLicense, TIERS } from '../../../server/src/license.mjs';
import { runDynamicWorker, detectCiContext } from '../src/runner.mjs';
import ShardPulseReporter from '../src/reporter.mjs';

test('detectCiContext extracts GitHub Actions variables including GITHUB_RUN_ATTEMPT', () => {
  const ctx = detectCiContext({
    GITHUB_RUN_ID: '123456',
    GITHUB_RUN_ATTEMPT: '2',
    GITHUB_HEAD_REF: 'feat/sharding',
    GITHUB_SHA: 'deadbeef',
    GITHUB_JOB: 'e2e',
    SHARDPULSE_WORKER_ID: 'e2e-2',
  });
  assert.equal(ctx.ciBuildId, '123456-2');
  assert.equal(ctx.branch, 'feat/sharding');
  assert.equal(ctx.commitSha, 'deadbeef');
  assert.equal(ctx.workerId, 'e2e-2');
});

test('runDynamicWorker + ShardPulseReporter coordinate 3 concurrent workers and upload traces cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-client-'));
  const kp = generateLicenseKeyPair();
  const key = signLicense({ tier: TIERS.TEAM, org: 'ClientTest', expiresAt: new Date(Date.now() + 86400_000).toISOString() }, kp.privateKeyPem);

  const { server, db } = createShardPulseApp({
    dbPath: path.join(tmpDir, 'db.sqlite'),
    artifactsDir: path.join(tmpDir, 'artifacts'),
    licensePublicKeyPem: kp.publicKeyPem,
    licenseKey: key,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const fakeTracePath = path.join(tmpDir, 'sample-trace.zip');
  fs.writeFileSync(fakeTracePath, Buffer.from('PK\x03\x04dummy-trace'));

  try {
    const specs = ['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'd.spec.ts', 'e.spec.ts'];
    const outcomes = await Promise.all(['w1', 'w2', 'w3'].map((wid) =>
      runDynamicWorker({
        serverUrl: base,
        ciBuildId: 'client-build-1',
        workerId: wid,
        specs,
        executeSpec: async ({ runId, workerId, specFile, serverUrl }) => {
          const reporter = new ShardPulseReporter({ serverUrl, runId, workerId });
          reporter.onTestEnd(
            { location: { file: path.join(process.cwd(), specFile) }, titlePath: () => [specFile, 'renders cleanly'] },
            {
              status: 'passed',
              retry: 0,
              duration: 40,
              attachments: specFile === 'a.spec.ts'
                ? [{ name: 'trace', path: fakeTracePath, contentType: 'application/zip' }]
                : [],
            }
          );
          await reporter.onEnd();
          return { exitCode: 0, durationMs: 40 };
        },
      })
    ));

    const allExecuted = outcomes.flatMap((o) => o.executedSpecs.map((s) => s.specFile)).sort();
    assert.deepEqual(allExecuted, specs);
    assert.ok(outcomes.every((o) => o.exitCode === 0));

    const detail = await (await fetch(`${base}/api/v1/runs/${outcomes[0].runId}`)).json();
    assert.equal(detail.run.status, 'completed');
    assert.equal(detail.run.passed_tests, 5);
    assert.equal(detail.artifacts.length, 1);
    assert.equal(detail.artifacts[0].kind, 'trace');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
