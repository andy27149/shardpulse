// SPDX-License-Identifier: MIT
/**
 * Idempotent GitHub Pull Request comment updater for ShardPulse CI reports.
 * Zero external dependencies — uses native Node 22/24 fetch.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function syncPrComment({
  serverUrl,
  apiToken = '',
  runId = '',
  ciBuildId = '',
  projectId = 'default',
  repo,
  prNumber,
  githubToken,
  commentMarker = '<!-- shardpulse-pr-report -->',
  fetchImpl = globalThis.fetch,
}) {
  if (!prNumber) {
    console.log('[ShardPulse] Not a pull_request event; skipping PR comment.');
    return { skipped: true, reason: 'no_pr_number' };
  }
  const base = String(serverUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('serverUrl (SHARDPULSE_URL) is required');
  if (!repo || !repo.includes('/')) throw new Error('repo (GITHUB_REPOSITORY) is required in owner/name format');
  if (!githubToken) throw new Error('githubToken (GITHUB_TOKEN) is required');

  const spHeaders = { accept: 'application/json' };
  if (apiToken) spHeaders.authorization = `Bearer ${apiToken}`;

  let targetRunId = String(runId || '').trim();
  if (!targetRunId) {
    const qs = new URLSearchParams({ projectId, limit: '20' });
    const listRes = await fetchImpl(`${base}/api/v1/runs?${qs}`, { headers: spHeaders });
    if (!listRes.ok) {
      throw new Error(`Failed to list ShardPulse runs (${listRes.status}): ${await listRes.text()}`);
    }
    const { runs = [] } = await listRes.json();
    const matched = ciBuildId ? runs.find((r) => r.ci_build_id === ciBuildId) : null;
    targetRunId = matched?.id || runs[0]?.id || '';
    if (!targetRunId) {
      throw new Error(`No ShardPulse runs found for project "${projectId}"`);
    }
  }

  const detailRes = await fetchImpl(`${base}/api/v1/runs/${encodeURIComponent(targetRunId)}`, { headers: spHeaders });
  if (!detailRes.ok) {
    throw new Error(`Failed to fetch ShardPulse run ${targetRunId} (${detailRes.status}): ${await detailRes.text()}`);
  }
  const detail = await detailRes.json();
  const markdown = String(detail.prCommentMarkdown || '').trim();
  if (!markdown) throw new Error(`Run ${targetRunId} returned empty prCommentMarkdown`);
  const body = `${commentMarker}\n${markdown}`;

  const ghHeaders = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${githubToken}`,
    'content-type': 'application/json',
    'user-agent': 'shardpulse-pr-comment',
    'x-github-api-version': '2022-11-28',
  };
  const ghBase = 'https://api.github.com';
  const commentsUrl = `${ghBase}/repos/${repo}/issues/${encodeURIComponent(String(prNumber))}/comments?per_page=100`;
  const existingRes = await fetchImpl(commentsUrl, { headers: ghHeaders });
  if (!existingRes.ok) {
    throw new Error(`Failed to list GitHub PR comments (${existingRes.status}): ${await existingRes.text()}`);
  }
  const existingComments = await existingRes.json();
  const existing = Array.isArray(existingComments)
    ? existingComments.find((c) => typeof c.body === 'string' && c.body.includes(commentMarker))
    : null;

  if (existing?.id) {
    const patchRes = await fetchImpl(`${ghBase}/repos/${repo}/issues/comments/${existing.id}`, {
      method: 'PATCH',
      headers: ghHeaders,
      body: JSON.stringify({ body }),
    });
    if (!patchRes.ok) {
      throw new Error(`Failed to update GitHub PR comment (${patchRes.status}): ${await patchRes.text()}`);
    }
    return { skipped: false, action: 'updated', runId: targetRunId, commentId: existing.id };
  }

  const createRes = await fetchImpl(`${ghBase}/repos/${repo}/issues/${encodeURIComponent(String(prNumber))}/comments`, {
    method: 'POST',
    headers: ghHeaders,
    body: JSON.stringify({ body }),
  });
  if (!createRes.ok) {
    throw new Error(`Failed to create GitHub PR comment (${createRes.status}): ${await createRes.text()}`);
  }
  const created = await createRes.json();
  return { skipped: false, action: 'created', runId: targetRunId, commentId: created?.id ?? null };
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  syncPrComment({
    serverUrl: process.env.SHARDPULSE_URL,
    apiToken: process.env.SHARDPULSE_API_TOKEN || '',
    runId: process.env.SHARDPULSE_RUN_ID || '',
    ciBuildId: process.env.CI_BUILD_ID || (process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT || '1'}` : ''),
    projectId: process.env.SHARDPULSE_PROJECT || 'default',
    repo: process.env.GITHUB_REPOSITORY || '',
    prNumber: process.env.PR_NUMBER || '',
    githubToken: process.env.GITHUB_TOKEN || '',
    commentMarker: process.env.COMMENT_MARKER || '<!-- shardpulse-pr-report -->',
  })
    .then((out) => {
      console.log(`[ShardPulse] PR comment sync result: ${JSON.stringify(out)}`);
    })
    .catch((err) => {
      console.error(`[ShardPulse] PR comment sync failed: ${err.message}`);
      process.exit(1);
    });
}
