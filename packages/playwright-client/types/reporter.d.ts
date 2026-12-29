export interface ShardPulseReporterOptions {
  serverUrl?: string;
  apiToken?: string;
  projectId?: string;
  runId?: string;
  workerId?: string;
}

export default class ShardPulseReporter {
  constructor(options?: ShardPulseReporterOptions);
  onBegin(config?: unknown, suite?: unknown): Promise<void>;
  onTestEnd(test: unknown, result: unknown): void;
  onEnd(): Promise<void>;
}
