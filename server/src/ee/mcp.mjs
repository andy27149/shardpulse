// SPDX-License-Identifier: LicenseRef-ShardPulse-Commercial
import { getShardBalance } from './sharding.mjs';
import { listFlakyTests } from './quarantine.mjs';
import { listVisualSnapshots } from './visual.mjs';

const MCP_TOOLS = [
  {
    name: 'list_recent_runs',
    description: 'List recent Playwright CI runs with pass/fail/flaky/quarantine counts and shard status.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID (default: "default")' },
        limit: { type: 'number', description: 'Maximum runs to return (default: 10)' },
      },
    },
  },
  {
    name: 'inspect_run_failures',
    description: 'Return failing and quarantined tests, error messages, stack traces, and same-origin trace artifact URLs for a CI run.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: {
        runId: { type: 'string', description: 'ShardPulse Run ID' },
      },
    },
  },
  {
    name: 'get_flaky_tests',
    description: 'List flaky tests ranked by flake rate along with quarantine status.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID (default: "default")' },
        limit: { type: 'number', description: 'Max tests to return (default: 20)' },
      },
    },
  },
  {
    name: 'get_shard_balance',
    description: 'Inspect per-worker execution balance and dynamic sharding efficiency for a run.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: {
        runId: { type: 'string', description: 'ShardPulse Run ID' },
      },
    },
  },
  {
    name: 'list_visual_diffs',
    description: 'List self-hosted visual regression snapshots (diffs, new snapshots, approved/rejected) with pixel diff ratios and same-origin image URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID (default: "default")' },
        runId: { type: 'string', description: 'Optional Run ID filter' },
        status: { type: 'string', description: 'Filter: pending | diff | new | matched | approved | rejected | all (default: "pending")' },
        limit: { type: 'number', description: 'Max snapshots to return (default: 30)' },
      },
    },
  },
];

/**
 * Handles JSON-RPC 2.0 MCP requests (initialize, notifications/*, tools/list, tools/call).
 * Designed for private VPC / localhost use by Claude Code, Cursor, or CI agents.
 */
export function handleMcpRequest(db, body, { baseUrl = 'http://localhost:4100', mcpLicensed = true } = {}) {
  const id = body?.id ?? null;
  if (!body || body.jsonrpc !== '2.0' || !body.method) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
    };
  }

  // Standard MCP 2025-03-26 client lifecycle notifications (no JSON-RPC response body)
  if (typeof body.method === 'string' && body.method.startsWith('notifications/')) {
    return { _notification: true };
  }

  if (!mcpLicensed) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32001,
        message: 'Local MCP Server requires a Team or Business license. Open the License & MCP tab on the ShardPulse dashboard (/) to activate.',
      },
    };
  }

  if (body.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'shardpulse-mcp', version: '0.3.0' },
        capabilities: { tools: {} },
      },
    };
  }

  if (body.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (body.method === 'tools/call') {
    const toolName = body.params?.name;
    const args = body.params?.arguments || {};

    if (toolName === 'list_recent_runs') {
      const projectId = args.projectId || 'default';
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 10));
      const runs = db.prepare(`
        SELECT id, ci_build_id, branch, commit_sha, status, total_specs, completed_specs,
               passed_tests, failed_tests, flaky_tests, quarantined_failures, started_at, finished_at
        FROM runs
        WHERE project_id = ?
        ORDER BY started_at DESC
        LIMIT ?
      `).all(projectId, limit);
      return wrapToolText(id, runs);
    }

    if (toolName === 'inspect_run_failures') {
      const runId = args.runId;
      if (!runId) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'runId is required' } };
      }
      const failures = db.prepare(`
        SELECT id, spec_file, test_title, fingerprint, status, retries, duration_ms,
               quarantined, error_message, error_stack
        FROM test_results
        WHERE run_id = ? AND status IN ('failed', 'timedOut', 'flaky')
        ORDER BY quarantined ASC, id ASC
      `).all(runId);

      const artifacts = db.prepare(`
        SELECT id, test_result_id, spec_file, test_title, kind, filename, size_bytes
        FROM artifacts
        WHERE run_id = ?
      `).all(runId).map((a) => ({
        ...a,
        downloadUrl: `${baseUrl}/api/v1/artifacts/${a.id}`,
        traceViewerUrl: a.kind === 'trace'
          ? `${baseUrl}/trace-viewer/?trace=${encodeURIComponent(`${baseUrl}/api/v1/artifacts/${a.id}`)}`
          : null,
      }));

      return wrapToolText(id, { runId, failures, artifacts });
    }

    if (toolName === 'get_flaky_tests') {
      const projectId = args.projectId || 'default';
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      return wrapToolText(id, listFlakyTests(db, projectId, limit));
    }

    if (toolName === 'get_shard_balance') {
      if (!args.runId) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'runId is required' } };
      }
      return wrapToolText(id, getShardBalance(db, args.runId));
    }

    if (toolName === 'list_visual_diffs') {
      const snaps = listVisualSnapshots(db, {
        projectId: args.projectId || 'default',
        runId: args.runId || null,
        status: args.status || 'pending',
        limit: Math.max(1, Math.min(100, Number(args.limit) || 30)),
      }).map((s) => ({
        id: s.id,
        runId: s.run_id,
        name: s.name,
        specFile: s.spec_file,
        viewport: s.viewport,
        browser: s.browser,
        status: s.status,
        diffPixels: s.diff_pixels,
        totalPixels: s.total_pixels,
        diffPercent: Number((s.diff_ratio * 100).toFixed(3)),
        dimensions: `${s.width}x${s.height}`,
        baselineDimensions: s.baseline_width ? `${s.baseline_width}x${s.baseline_height}` : null,
        currentUrl: `${baseUrl}/api/v1/artifacts/${s.current_artifact_id}`,
        baselineUrl: s.baseline_artifact_id ? `${baseUrl}/api/v1/artifacts/${s.baseline_artifact_id}` : null,
        diffUrl: s.diff_artifact_id ? `${baseUrl}/api/v1/artifacts/${s.diff_artifact_id}` : null,
      }));
      return wrapToolText(id, snaps);
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown MCP tool: ${toolName}` },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Unsupported MCP method: ${body.method}` },
  };
}

function wrapToolText(id, data) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    },
  };
}
