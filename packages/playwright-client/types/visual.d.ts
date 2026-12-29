export interface CaptureVisualOptions {
  serverUrl?: string;
  runId?: string;
  apiToken?: string;
  projectId?: string;
  viewport?: string;
  browser?: string;
  specFile?: string;
  testTitle?: string;
  fullPage?: boolean;
  animations?: 'disabled' | 'allow';
  threshold?: number;
  maxDiffRatio?: number;
  failOnDiff?: boolean;
}

export interface VisualSnapshotResponse {
  skipped?: boolean;
  reason?: string;
  snapshot?: {
    id: string;
    run_id: string;
    name: string;
    status: 'new' | 'matched' | 'diff' | 'approved' | 'rejected';
    diff_pixels: number;
    total_pixels: number;
    diff_ratio: number;
  };
  currentUrl?: string;
  baselineUrl?: string | null;
  diffUrl?: string | null;
}

export function captureVisualSnapshot(
  target: Buffer | { screenshot(opts?: Record<string, unknown>): Promise<Buffer> },
  name: string,
  options?: CaptureVisualOptions
): Promise<VisualSnapshotResponse>;
