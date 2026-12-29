// SPDX-License-Identifier: MIT
export interface ShardPulseReporterOptions {
  serverUrl?: string;
  apiToken?: string;
  projectId?: string;
  runId?: string;
  workerId?: string;
  failOnVisualDiff?: boolean;
}

export default class ShardPulseReporter {
  uploadErrors: string[];
  globalErrors: string[];
  constructor(options?: ShardPulseReporterOptions);
  onBegin(config?: unknown, suite?: unknown): void;
  onError(error: unknown): void;
  onTestEnd(test: unknown, result: unknown): void;
  onEnd(result?: unknown): Promise<{ status?: 'failed' } | void>;
}
