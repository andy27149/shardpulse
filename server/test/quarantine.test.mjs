// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.mjs';
import { registerRun } from '../src/ee/sharding.mjs';
import { recordTestResults, setManualQuarantine, listFlakyTests, buildPrCommentMarkdown } from '../src/ee/quarantine.mjs';

test('Auto-quarantine triggers once flake rate meets threshold and prevents quarantined flakes from failing CI', () => {
  const db = openDatabase(':memory:');

  // Simulate 5 historical runs where "flaky checkout" is flaky 2/5 times (40% >= 25% default threshold)
  const statuses = ['passed', 'flaky', 'passed', 'flaky', 'passed'];
  let newly = [];
  for (let i = 0; i < statuses.length; i++) {
    const run = registerRun(db, { ciBuildId: `hist-${i}`, specs: ['checkout.spec.ts'] });
    const res = recordTestResults(db, {
      runId: run.id,
      autoQuarantineLicensed: true,
      now: 1000 + i * 1000,
      results: [
        { specFile: 'checkout.spec.ts', testTitle: 'completes 3DS payment', status: statuses[i], retries: statuses[i] === 'flaky' ? 1 : 0, durationMs: 3200 },
        { specFile: 'checkout.spec.ts', testTitle: 'renders cart total', status: 'passed', durationMs: 400 },
      ],
    });
    newly.push(...res.newlyQuarantined);
  }

  // Trigger a 6th run with a flaky result to ensure minRuns=5 threshold triggers quarantine
  const run6 = registerRun(db, { ciBuildId: 'hist-6', specs: ['checkout.spec.ts'] });
  const r6 = recordTestResults(db, {
    runId: run6.id,
    autoQuarantineLicensed: true,
    now: 7000,
    results: [
      { specFile: 'checkout.spec.ts', testTitle: 'completes 3DS payment', status: 'flaky', retries: 1, durationMs: 3100 },
    ],
  });
  newly.push(...r6.newlyQuarantined);
  assert.ok(newly.length >= 1, 'Expected test to be auto-quarantined');

  // Run 7: The quarantined test FAILS hard — CI should STILL pass because it's quarantined!
  const run7 = registerRun(db, { ciBuildId: 'pr-42', branch: 'feat/billing', commitSha: 'abcdef123456', specs: ['checkout.spec.ts'] });
  const r7 = recordTestResults(db, {
    runId: run7.id,
    autoQuarantineLicensed: true,
    now: 8000,
    results: [
      { specFile: 'checkout.spec.ts', testTitle: 'completes 3DS payment', status: 'failed', errorMessage: 'Timeout waiting for 3DS iframe', durationMs: 30000 },
      { specFile: 'checkout.spec.ts', testTitle: 'renders cart total', status: 'passed', durationMs: 380 },
    ],
  });

  assert.equal(r7.summary.hardFailed, 0);
  assert.equal(r7.summary.quarantinedFailures, 1);
  assert.equal(r7.summary.ciShouldPass, true);

  const flakyList = listFlakyTests(db, 'default');
  assert.equal(flakyList[0].quarantined, true);

  // Manual un-quarantine works
  const unq = setManualQuarantine(db, {
    projectId: 'default',
    specFile: 'checkout.spec.ts',
    testTitle: 'completes 3DS payment',
    quarantined: false,
  });
  assert.equal(unq.removed, true);

  const updatedRun7 = db.prepare('SELECT * FROM runs WHERE id = ?').get(run7.id);
  const md = buildPrCommentMarkdown(updatedRun7, [], [{ spec_file: 'checkout.spec.ts', test_title: 'completes 3DS payment' }], { balanceEfficiency: 0.94, workerCount: 4 });
  assert.match(md, /PASS/);
  assert.match(md, /Quarantined Flakes/);
  db.close();
});
