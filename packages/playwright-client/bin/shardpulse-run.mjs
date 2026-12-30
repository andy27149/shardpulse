#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectCiContext, resolvePlaywrightCli, runDynamicWorker, spawnPlaywrightSpecs } from '../src/runner.mjs';

const BOOL_FLAGS = new Set(['--wait-for-stragglers', '--no-fail-on-visual-diff', '--help', '-h', '--version', '-v']);
const VALUE_FLAGS = new Set(['--server', '--project', '--dir', '--batch']);

function printHelp() {
  console.log(`shardpulse-run v0.4.0 — Dynamic duration-based Playwright CI sharding runner

Usage:
  npx shardpulse-run --server <url> [options] [-- <extra playwright args>]

Options:
  --server <url>             ShardPulse server URL (or SHARDPULSE_URL env)
  --project <id>             Project ID (default: SHARDPULSE_PROJECT or "default")
  --dir <path>               Fallback test directory if playwright --list fails (default: "tests")
  --batch <n|auto>           Specs per Playwright invocation (default: auto — keeps heavy specs solo, packs fast specs)
  --wait-for-stragglers      Wait briefly while leased tasks remain so crashed workers are rescued
  --no-fail-on-visual-diff   Do not fail worker exit code on unresolved visual diffs
  --help, -h                 Show this help message
  --version, -v              Show CLI version`);
}

function parseCliArgs(argv) {
  const sepIdx = argv.indexOf('--');
  const ownArgs = sepIdx >= 0 ? argv.slice(0, sepIdx) : argv;
  const extraPwArgs = sepIdx >= 0 ? argv.slice(sepIdx + 1) : [];

  const flags = new Map();
  for (let i = 0; i < ownArgs.length; i++) {
    const a = ownArgs[i];
    if (BOOL_FLAGS.has(a)) {
      flags.set(a, 'true');
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 0) {
      const k = a.slice(0, eq);
      flags.set(k, a.slice(eq + 1));
      continue;
    }
    if (VALUE_FLAGS.has(a)) {
      if (i + 1 >= ownArgs.length || ownArgs[i + 1].startsWith('--')) {
        throw new Error(`Missing value for CLI flag ${a}`);
      }
      flags.set(a, ownArgs[++i]);
    }
  }
  return { flags, extraPwArgs };
}

function stripReporterArgs(pwArgs) {
  const out = [];
  for (let i = 0; i < pwArgs.length; i++) {
    const a = pwArgs[i];
    if (a === '--reporter' || a === '-r') {
      i += 1;
      continue;
    }
    if (a.startsWith('--reporter=')) continue;
    out.push(a);
  }
  return out;
}

function discoverSpecsViaPlaywright(testDir, extraPwArgs = []) {
  const tmpJson = path.join(os.tmpdir(), `shardpulse-list-${crypto.randomBytes(6).toString('hex')}.json`);
  try {
    const pwCli = resolvePlaywrightCli(process.cwd());
    const listArgs = ['test', '--list', '--reporter=json', ...stripReporterArgs(extraPwArgs)];
    const env = { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: tmpJson };

    let raw = '';
    if (pwCli) {
      raw = execFileSync(process.execPath, [pwCli, ...listArgs], {
        encoding: 'utf8',
        maxBuffer: 50 * 1024 * 1024,
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } else {
      raw = execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['playwright', ...listArgs], {
        encoding: 'utf8',
        maxBuffer: 50 * 1024 * 1024,
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
        shell: process.platform === 'win32',
      });
    }

    const jsonText = fs.existsSync(tmpJson) ? fs.readFileSync(tmpJson, 'utf8') : raw;
    const parsed = JSON.parse(jsonText);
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
  } finally {
    try { fs.unlinkSync(tmpJson); } catch { /* ignore */ }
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
  if (flags.has('--help') || flags.has('-h')) {
    printHelp();
    process.exit(0);
  }
  if (flags.has('--version') || flags.has('-v')) {
    console.log('0.4.0');
    process.exit(0);
  }

  const serverUrl = flags.get('--server') || process.env.SHARDPULSE_URL || 'http://localhost:4100';
  const projectId = flags.get('--project') || process.env.SHARDPULSE_PROJECT || 'default';
  const testDir = flags.get('--dir') || 'tests';
  const rawBatch = String(flags.get('--batch') || 'auto').trim().toLowerCase();
  const batchSize = rawBatch === 'auto' ? 'auto' : Math.max(1, Math.min(20, Number(rawBatch) || 1));
  const failOnVisualDiff = flags.get('--no-fail-on-visual-diff') !== 'true';
  const waitForStragglers = flags.get('--wait-for-stragglers') === 'true';
  const ci = detectCiContext();

  const specs = discoverSpecsViaPlaywright(testDir, extraPwArgs);
  if (specs.length === 0) {
    console.error(`[ShardPulse] No Playwright *.spec.* / *.test.* files found (checked playwright --list and "${testDir}")`);
    process.exit(1);
  }

  console.log(`[ShardPulse] Worker ${ci.workerId} joining build ${ci.ciBuildId} (${specs.length} specs, batch=${batchSize}) on ${serverUrl}`);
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
    executeBatch: (ctx) => spawnPlaywrightSpecs({ ...ctx, extraArgs: extraPwArgs }),
  });

  console.log(`[ShardPulse] Run ${summary.runId} — worker ${summary.workerId} finished ${summary.executedSpecs.length} specs (exitCode=${summary.exitCode})`);
  process.exit(summary.exitCode);
}

main().catch((err) => {
  console.error('[ShardPulse] Fatal error:', err.message);
  process.exit(1);
});
