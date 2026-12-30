// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncPrComment } from '../../scripts/pr-comment-sync.mjs';

test('PR comment sync creates new comment, updates idempotently, and skips non-PR events', async () => {
  // 1. Non-PR skips cleanly
  const skipped = await syncPrComment({
    serverUrl: 'https://sp.internal',
    repo: 'acme/web',
    prNumber: '',
    githubToken: 'gh_tok',
    fetchImpl: async () => { throw new Error('must not fetch'); },
  });
  assert.equal(skipped.skipped, true);

  // 2. Creates new comment by matching ci_build_id
  const calls = [];
  let existingComments = [];
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, method, body });

    if (u.includes('/api/v1/runs?')) {
      return new Response(JSON.stringify({
        runs: [
          { id: 'run_other', ci_build_id: '999-1' },
          { id: 'run_match', ci_build_id: '12345-2' },
        ],
      }), { status: 200 });
    }
    if (u.endsWith('/api/v1/runs/run_match')) {
      return new Response(JSON.stringify({
        prCommentMarkdown: '### ShardPulse E2E Report — PASS\n\nBalance: 98%',
      }), { status: 200 });
    }
    if (u.includes('/issues/42/comments') && method === 'GET') {
      return new Response(JSON.stringify(existingComments), { status: 200 });
    }
    if (u.includes('/issues/42/comments') && method === 'POST') {
      existingComments = [{ id: 7001, body: body.body }];
      return new Response(JSON.stringify({ id: 7001 }), { status: 201 });
    }
    if (u.endsWith('/issues/comments/7001') && method === 'PATCH') {
      existingComments = [{ id: 7001, body: body.body }];
      return new Response(JSON.stringify({ id: 7001 }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const created = await syncPrComment({
    serverUrl: 'https://sp.internal',
    apiToken: 'sp_tok',
    ciBuildId: '12345-2',
    repo: 'acme/web',
    prNumber: 42,
    githubToken: 'gh_tok',
    fetchImpl: mockFetch,
  });
  assert.equal(created.action, 'created');
  assert.equal(created.runId, 'run_match');
  assert.equal(created.commentId, 7001);
  assert.match(existingComments[0].body, /<!-- shardpulse-pr-report -->/);

  // 3. Second call updates existing comment in place via PATCH (no duplicate comment!)
  const updated = await syncPrComment({
    serverUrl: 'https://sp.internal',
    apiToken: 'sp_tok',
    ciBuildId: '12345-2',
    repo: 'acme/web',
    prNumber: 42,
    githubToken: 'gh_tok',
    fetchImpl: mockFetch,
  });
  assert.equal(updated.action, 'updated');
  assert.equal(updated.commentId, 7001);
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/comments/7001')));
});
