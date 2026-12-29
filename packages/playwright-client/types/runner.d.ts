export interface CiContext {
  ciBuildId: string;
  branch: string;
  commitSha: string;
  workerId: string;
}

export function detectCiContext(env?: Record<string, string | undefined>): CiContext;
export function resolvePlaywrightCli(cwd?: string): string | null;
export function toPlaywrightSpecFilter(specFile: string): string;
export function runDynamicWorker(options: Record<string, unknown>): Promise<{
  runId: string;
  workerId: string;
  dynamicShardingEnabled: boolean;
  executedSpecs: Array<{ specFile: string; actualMs: number }>;
  exitCode: number;
}>;
export function spawnPlaywrightSpec(options: Record<string, unknown>): Promise<{
  exitCode: number;
  durationMs: number;
}>;
