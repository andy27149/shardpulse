// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.mjs';
import {
  registerRun,
  claimNextSpecs,
  heartbeatWorker,
  completeSpecTask,
  getShardBalance,
} from '../src/ee/sharding.mjs';

test('Dynamic LPT sharding learns spec durations via EWMA and dispatches slowest specs first', () => {
  const db = openDatabase(':memory:');
  const specs = ['a_fast.spec.ts', 'b_medium.spec.ts', 'c_slow.spec.ts', 'd_huge.spec.ts'];

  // Run 1 (cold start): record real durations
  const run1 = registerRun(db, { ciBuildId: 'build-1', specs });
  assert.equal(run1.total_specs, 4);

  // Idempotent second join returns same run
  const run1Join = registerRun(db, { ciBuildId: 'build-1', specs });
  assert.equal(run1Join.id, run1.id);

  const durations = {
    'a_fast.spec.ts': 1_000,
    'b_medium.spec.ts': 5_000,
    'c_slow.spec.ts': 15_000,
    'd_huge.spec.ts': 40_000,
  };

  for (const s of specs) {
    const claimed = claimNextSpecs(db, { runId: run1.id, workerId: 'w1', batchSize: 1, dynamicSharding: true });
    assert.equal(claimed.tasks.length, 1);
    completeSpecTask(db, { runId: run1.id, specFile: claimed.tasks[0].specFile, workerId: 'w1', actualMs: durations[claimed.tasks[0].specFile] });
  }

  // Run 2 (warm): MUST dispatch slowest first (d_huge -> c_slow -> b_medium -> a_fast)
  const run2 = registerRun(db, { ciBuildId: 'build-2', specs });
  const order = [];
  for (let i = 0; i < 4; i++) {
    const claimed = claimNextSpecs(db, { runId: run2.id, workerId: `w${i}`, batchSize: 1, dynamicSharding: true });
    order.push(claimed.tasks[0].specFile);
  }
  assert.deepEqual(order, ['d_huge.spec.ts', 'c_slow.spec.ts', 'b_medium.spec.ts', 'a_fast.spec.ts']);

  // Community mode (dynamicSharding=false) falls back to alphabetical order
  const run3 = registerRun(db, { ciBuildId: 'build-3', specs });
  const alphaOrder = [];
  for (let i = 0; i < 4; i++) {
    const claimed = claimNextSpecs(db, { runId: run3.id, workerId: `w${i}`, batchSize: 1, dynamicSharding: false });
    alphaOrder.push(claimed.tasks[0].specFile);
  }
  assert.deepEqual(alphaOrder, ['a_fast.spec.ts', 'b_medium.spec.ts', 'c_slow.spec.ts', 'd_huge.spec.ts']);
  db.close();
});

test('Crashed worker stale lease recovery re-assigns uncompleted specs without losing tests', () => {
  const db = openDatabase(':memory:');
  const t0 = 1_000_000;
  const run = registerRun(db, { ciBuildId: 'build-crash', specs: ['checkout.spec.ts', 'login.spec.ts'] });

  const w1Claim = claimNextSpecs(db, { runId: run.id, workerId: 'worker-dead', batchSize: 1, leaseTimeoutMs: 10_000, now: t0 });
  assert.equal(w1Claim.tasks[0].specFile, 'checkout.spec.ts');

  const w2Claim = claimNextSpecs(db, { runId: run.id, workerId: 'worker-alive', batchSize: 1, leaseTimeoutMs: 10_000, now: t0 + 1_000 });
  assert.equal(w2Claim.tasks[0].specFile, 'login.spec.ts');

  // worker-alive heartbeats at t0 + 8_000; worker-dead stays silent
  assert.equal(heartbeatWorker(db, run.id, 'worker-alive', t0 + 8_000), 1);

  // At t0 + 12_000, worker-dead's lease expired (>10_000ms), so worker-rescue reclaims checkout.spec.ts
  const rescue = claimNextSpecs(db, { runId: run.id, workerId: 'worker-rescue', batchSize: 1, leaseTimeoutMs: 10_000, now: t0 + 12_000 });
  assert.equal(rescue.tasks.length, 1);
  assert.equal(rescue.tasks[0].specFile, 'checkout.spec.ts');
  assert.equal(rescue.tasks[0].attempt, 2);

  completeSpecTask(db, { runId: run.id, specFile: 'login.spec.ts', workerId: 'worker-alive', actualMs: 2_000, now: t0 + 13_000 });
  const finalRun = completeSpecTask(db, { runId: run.id, specFile: 'checkout.spec.ts', workerId: 'worker-rescue', actualMs: 2_500, now: t0 + 14_000 });

  assert.equal(finalRun.status, 'completed');
  assert.equal(finalRun.completed_specs, 2);

  const balance = getShardBalance(db, run.id);
  assert.equal(balance.workerCount, 2);
  assert.equal(balance.totalActualMs, 4_500);
  assert.ok(balance.balanceEfficiency > 0.85);
  db.close();
});
