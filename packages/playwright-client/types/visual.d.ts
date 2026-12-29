// SPDX-License-Identifier: MIT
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

/**
 * Contravariantly compatible with real Playwright `Page` and `Locator` under `strict: true`.
 */
export interface ScreenshotTarget {
  screenshot(options?: {
    type?: 'png';
    animations?: 'disabled' | 'allow';
  }): Promise<Buffer>;
}

export function captureVisualSnapshot(
  target: Buffer | ScreenshotTarget,
  name: string,
  options?: CaptureVisualOptions
): Promise<VisualSnapshotResponse>;
