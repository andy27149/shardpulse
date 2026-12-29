#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectCiContext, resolvePlaywrightCli, runDynamicWorker, spawnPlaywrightSpec } from '../src/runner.mjs';

function parseCliArgs(argv) {
  const sepIdx = argv.indexOf('--');
  const ownArgs = sepIdx >= 0 ? argv.slice(0, sepIdx) : argv;
  const extraPwArgs = sepIdx >= 0 ? argv.slice(sepIdx + 1) : [];

  const flags = new Map();
  for (let i = 0; i < ownArgs.length; i++) {
    const a = ownArgs[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) {
      flags.set(a.slice(0, eq), a.slice(eq + 1));
    } else if (i + 1 < ownArgs.length && !ownArgs[i + 1].startsWith('--')) {
      flags.set(a, ownArgs[++i]);
    } else {
      flags.set(a, 'true');
    }
  }
  return { flags, extraPwArgs };
}

function discoverSpecsViaPlaywright(testDir, extraPwArgs = []) {
  try {
    const pwCli = resolvePlaywrightCli(process.cwd());
    const raw = pwCli
      ? execFileSync(process.execPath, [pwCli, 'test', '--list', '--reporter=json', ...extraPwArgs], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      : execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['playwright', 'test', '--list', '--reporter=json', ...extraPwArgs], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        shell: process.platform === 'win32',
      });

    const parsed = JSON.parse(raw);
    const rootDir = parsed?.config?.rootDir || process.cwd();
    const files = new Set();
    const walk = (suite) => {
      if (suite.file) {
        const abs = path.isAbsolute(suite.file) ? suite.file : path.resolve(rootDir, suite.file);
        const rel = path.relative(process.cwd(), abs).replace(/\\/g, '/');
        files.add(rel);
      }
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
      else if (/\.(spec|test)\.(ts|js|mjs|tsx|jsx)$/.test(entry.name)) {
        found.push(path.relative(process.cwd(), full).replace(/\\/g, '/'));
      }
    }
  };
  scan(root);
  return found;
}

async function main() {
  const { flags, extraPwArgs } = parseCliArgs(process.argv.slice(2));
  const serverUrl = flags.get('--server') || process.env.SHARDPULSE_URL || 'http://localhost:4100';
  const projectId = flags.get('--project') || process.env.SHARDPULSE_PROJECT || 'default';
  const testDir = flags.get('--dir') || 'tests';
  const batchSize = Math.max(1, Number(flags.get('--batch') || '1') || 1);
  const failOnVisualDiff = flags.get('--no-fail-on-visual-diff') !== 'true';
  const waitForStragglers = flags.get('--wait-for-stragglers') === 'true';
  const ci = detectCiContext();

  const specs = discoverSpecsViaPlaywright(testDir, extraPwArgs);
  if (specs.length === 0) {
    console.error(`[ShardPulse] No Playwright *.spec.* / *.test.* files found (checked playwright --list and "${testDir}")`);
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
    failOnVisualDiff,
    waitForStragglers,
    executeSpec: (ctx) => spawnPlaywrightSpec({ ...ctx, extraArgs: extraPwArgs }),
  });

  console.log(`[ShardPulse] Worker ${summary.workerId} finished ${summary.executedSpecs.length} specs (exitCode=${summary.exitCode})`);
  process.exit(summary.exitCode);
}

main().catch((err) => {
  console.error('[ShardPulse] Fatal error:', err.message);
  process.exit(1);
});
