// SPDX-License-Identifier: MIT
export interface CiContext {
  ciBuildId: string;
  branch: string;
  commitSha: string;
  workerId: string;
}

export interface ExecuteSpecContext {
  runId: string;
  workerId: string;
  projectId: string;
  specFile: string;
  serverUrl: string;
  apiToken: string;
}

export interface ExecuteBatchContext {
  runId: string;
  workerId: string;
  projectId: string;
  specFiles: string[];
  serverUrl: string;
  apiToken: string;
}

export interface ExecuteSpecOutcome {
  exitCode: number;
  durationMs?: number;
  results?: Array<Record<string, unknown>>;
  perSpecMs?: Record<string, number>;
}

export interface RunDynamicWorkerOptions {
  serverUrl: string;
  apiToken?: string;
  projectId?: string;
  ciBuildId: string;
  branch?: string;
  commitSha?: string;
  workerId: string;
  specs: string[];
  batchSize?: number | 'auto';
  heartbeatIntervalMs?: number;
  failOnVisualDiff?: boolean;
  waitForStragglers?: boolean;
  stragglerPollMs?: number;
  executeSpec?: (ctx: ExecuteSpecContext) => Promise<ExecuteSpecOutcome>;
  executeBatch?: (ctx: ExecuteBatchContext) => Promise<ExecuteSpecOutcome>;
}

export interface SpawnPlaywrightSpecOptions {
  runId: string;
  workerId: string;
  projectId?: string;
  specFile: string;
  serverUrl: string;
  apiToken?: string;
  extraArgs?: string[];
}

export interface SpawnPlaywrightSpecsOptions {
  runId: string;
  workerId: string;
  projectId?: string;
  specFiles: string[];
  serverUrl: string;
  apiToken?: string;
  extraArgs?: string[];
}

export function fetchWithRetry(url: string, init?: RequestInit, opts?: { retries?: number; timeoutMs?: number; baseDelayMs?: number }): Promise<Response>;
export function detectCiContext(env?: Record<string, string | undefined>): CiContext;
export function resolvePlaywrightCli(cwd?: string): string | null;
export function normalizeSpecPath(specFile: string): string;
export function toPlaywrightSpecFilter(specFile: string): string;
export function runDynamicWorker(options: RunDynamicWorkerOptions): Promise<{
  runId: string;
  workerId: string;
  dynamicShardingEnabled: boolean;
  executedSpecs: Array<{ specFile: string; actualMs: number }>;
  exitCode: number;
}>;
export function spawnPlaywrightSpec(options: SpawnPlaywrightSpecOptions): Promise<{ exitCode: number; durationMs: number }>;
export function spawnPlaywrightSpecs(options: SpawnPlaywrightSpecsOptions): Promise<{ exitCode: number; durationMs: number }>;
