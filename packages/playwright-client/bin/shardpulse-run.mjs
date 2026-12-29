#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectCiContext, runDynamicWorker, spawnPlaywrightSpec } from '../src/runner.mjs';

function discoverSpecsViaPlaywright(testDir) {
  try {
    const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const raw = execFileSync(cmd, ['playwright', 'test', '--list', '--reporter=json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed = JSON.parse(raw);
    const files = new Set();
    const walk = (suite) => {
      if (suite.file) files.add(suite.file.replace(/\\/g, '/'));
      for (const child of suite.suites || []) walk(child);
    };
    for (const s of parsed.suites || []) walk(s);
    if (files.size > 0) return [...files];
  } catch {
    // fallback to filesystem scan if playwright --list is unavailable
  }

  const root = path.resolve(process.cwd(), testDir || 'tests');
  if (!fs.existsSync(root)) return [];
  const found = [];
  const scan = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(full);
      else if (/\.spec\.(ts|js|mjs|tsx|jsx)$/.test(entry.name)) {
        found.push(path.relative(process.cwd(), full).replace(/\\/g, '/'));
      }
    }
  };
  scan(root);
  return found;
}

async function main() {
  const args = process.argv.slice(2);
  const getFlag = (name, def = '') => {
    const idx = args.indexOf(name);
    return idx >= 0 ? args[idx + 1] : def;
  };
  const sepIdx = args.indexOf('--');
  const extraPwArgs = sepIdx >= 0 ? args.slice(sepIdx + 1) : [];

  const serverUrl = getFlag('--server', process.env.SHARDPULSE_URL || 'http://localhost:4100');
  const projectId = getFlag('--project', process.env.SHARDPULSE_PROJECT || 'default');
  const testDir = getFlag('--dir', 'tests');
  const batchSize = Number(getFlag('--batch', '1'));
  const ci = detectCiContext();

  const specs = discoverSpecsViaPlaywright(testDir);
  if (specs.length === 0) {
    console.error(`[ShardPulse] No Playwright *.spec.* files found (checked playwright --list and "${testDir}")`);
    process.exit(1);
  }

  console.log(`[ShardPulse] Worker ${ci.workerId} joining build ${ci.ciBuildId} (${specs.length} specs) on ${serverUrl}`);
  const summary = await runDynamicWorker({
    serverUrl,
    apiToken: process.env.SHARDPULSE_API_TOKEN || '',
    projectId,
    ciBuildId: ci.ciBuildId,
    branch: ci.branch,
    commitSha: ci.commitSha,
    workerId: ci.workerId,
    specs,
    batchSize,
    executeSpec: (ctx) => spawnPlaywrightSpec({ ...ctx, extraArgs: extraPwArgs }),
  });

  console.log(`[ShardPulse] Worker ${summary.workerId} finished ${summary.executedSpecs.length} specs (exitCode=${summary.exitCode})`);
  process.exit(summary.exitCode);
}

main().catch((err) => {
  console.error('[ShardPulse] Fatal error:', err.message);
  process.exit(1);
});
