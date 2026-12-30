// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.mjs';
import { registerRun } from '../src/ee/sharding.mjs';
import { recordTestResults } from '../src/ee/quarantine.mjs';
import { handleMcpRequest } from '../src/ee/mcp.mjs';

test('Local MCP server enforces license gate and serves failing runs & flaky tests over JSON-RPC 2.0', () => {
  const db = openDatabase(':memory:');
  const run = registerRun(db, { ciBuildId: 'mcp-build-1', specs: ['auth.spec.ts'] });
  recordTestResults(db, {
    runId: run.id,
    results: [
      { specFile: 'auth.spec.ts', testTitle: 'logs in with SSO', status: 'failed', errorMessage: 'Expected 200 got 502', durationMs: 1200 },
    ],
  });

  // Unlicensed -> blocked
  const blocked = handleMcpRequest(db, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { mcpLicensed: false });
  assert.equal(blocked.error.code, -32001);

  // Licensed -> initialize, tools/list, tools/call
  const init = handleMcpRequest(db, { jsonrpc: '2.0', id: 1, method: 'initialize' }, { mcpLicensed: true });
  assert.equal(init.result.serverInfo.name, 'shardpulse-mcp');
  assert.equal(init.result.serverInfo.version, '0.4.0');

  const list = handleMcpRequest(db, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { mcpLicensed: true });
  assert.equal(list.result.tools.length, 5);
  assert.ok(list.result.tools.some((t) => t.name === 'list_visual_diffs'));

  const call = handleMcpRequest(db, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'inspect_run_failures', arguments: { runId: run.id } },
  }, { mcpLicensed: true });

  const parsed = JSON.parse(call.result.content[0].text);
  assert.equal(parsed.failures.length, 1);
  assert.equal(parsed.failures[0].error_message, 'Expected 200 got 502');
  db.close();
});
