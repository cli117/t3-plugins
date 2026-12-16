import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeShellEnvelope, decodeThreadEnvelope } from '../ext/core/compact.js';
import { getRoutePath, parseRoute } from '../ext/core/store.js';
import { classifySettledThread } from '../ext/plugins/settled-core.js';
import { createTpsTracker, estimateTokens } from '../ext/plugins/tps-core.js';
import { injectIntoIndexHtml } from '../sync.mjs';

test('injectIntoIndexHtml inserts before first module script and stays idempotent', () => {
  const raw = '<html><head><title>T3</title><script type="module" src="/assets/index.js"></script></head></html>';
  const once = injectIntoIndexHtml(raw, { t3Version: '0.1.16', extHash: 'abc' });
  assert.ok(once.indexOf('/ext/core/ws-hook.js') < once.indexOf('/assets/index.js'));
  assert.ok(once.indexOf('/ext/core/loader.js') < once.indexOf('/assets/index.js'));
  const twice = injectIntoIndexHtml(once, { t3Version: '0.1.17', extHash: 'def' });
  assert.equal((twice.match(/t3-plugins:start/g) || []).length, 1);
  assert.ok(twice.includes('0.1.17'));
});

test('decodeShellEnvelope expands ids table and compact thread defaults', () => {
  const msg = {
    kind: 'snapshot',
    compactShell: true,
    ids: ['proj-1', 't-1', 'antigravity', 'gemini-4-neon'],
    snapshot: {
      projects: [{ id: 0, title: 'Demo' }],
      threads: [
        {
          id: 1,
          projectId: 0,
          title: 'Hello',
          modelSelection: { instanceId: 2, model: 3 },
          settledOverride: 'settled',
          settledAt: '2026-12-01T00:00:00.000Z',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  };
  decodeShellEnvelope(msg);
  const t = msg.snapshot.threads[0];
  assert.equal(msg.snapshot.projects[0].id, 'proj-1');
  assert.equal(t.id, 't-1');
  assert.equal(t.projectId, 'proj-1');
  assert.equal(t.providerInstanceId, 'antigravity');
  assert.equal(t.modelSelection.model, 'gemini-4-neon');
  assert.equal(t.archivedAt, null);
  assert.equal(t.deletedAt, null);
  assert.equal(t.pinnedAt, null);
  assert.equal(t.updatedAt, '2026-12-01T00:00:00.000Z');
  assert.equal(t.lineage.parentThreadId, null);
});

test('decodeThreadEnvelope resolves projection idTable', () => {
  const env = {
    kind: 'snapshot',
    ids: ['th-1', 'run-1', 'msg-1'],
    projection: {
      thread: { id: 0 },
      messages: [{ id: 2, threadId: 0, runId: 1 }],
    },
  };
  decodeThreadEnvelope(env);
  assert.equal(env.projection.messages[0].id, 'msg-1');
  assert.equal(env.projection.messages[0].runId, 'run-1');
});

test('parseRoute extracts threadId across T3 route patterns and desktop hash history', () => {
  assert.deepEqual(parseRoute('/env1/th1'), { kind: 'thread', environmentId: 'env1', threadId: 'th1' });
  assert.deepEqual(parseRoute('/threads/env1/th2?tab=diff'), { kind: 'thread', environmentId: 'env1', threadId: 'th2' });
  assert.deepEqual(parseRoute('/linked/via/env2/th3'), { kind: 'thread', environmentId: 'env2', threadId: 'th3' });
  assert.equal(parseRoute('/settings/archived').kind, 'settings');
  assert.equal(getRoutePath({ pathname: '/', hash: '#/env1/th9?foo=1#sec' }, true), '/env1/th9?foo=1');
  assert.equal(getRoutePath({ pathname: '/', hash: '' }, true), '/');
  assert.equal(getRoutePath({ pathname: '/env1/th9', hash: '' }, false), '/env1/th9');
});

test('tpsTracker computes TTFT, excludes tool pause, avoids mirror double count, and calibrates on exact usage', () => {
  const tracker = createTpsTracker({ burstGapMs: 2500 });
  const t0 = Date.parse('2026-12-16T00:00:00.000Z');
  const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString();

  tracker.onEvent('th-1', {
    type: 'run.updated',
    occurredAt: iso(0),
    providerInstanceId: 'codex',
    payload: { id: 'r1', status: 'running', startedAt: iso(0), modelSelection: { model: 'gpt-5' } },
  });
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'message',
    id: 'm1',
    mirrorItemId: 'item-m1',
    offset: 0,
    chunk: 'hello world ',
    occurredAt: iso(1000),
  });
  // Mirrored turn-item delta should be ignored.
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'turn-item',
    id: 'item-m1',
    offset: 0,
    chunk: 'hello world ',
    occurredAt: iso(1000),
  });
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'message',
    id: 'm1',
    mirrorItemId: 'item-m1',
    offset: 12,
    chunk: 'more tokens here',
    occurredAt: iso(2000),
  });
  // Duplicate full message update should not double count.
  tracker.onEvent('th-1', {
    type: 'message.updated',
    occurredAt: iso(2000),
    payload: { id: 'm1', role: 'assistant', text: 'hello world more tokens here', streaming: true },
  });

  // Tool call pauses streaming for 5 seconds.
  tracker.onEvent('th-1', {
    type: 'turn-item.updated',
    occurredAt: iso(2000),
    payload: { id: 'tool-1', type: 'command_execution', status: 'running' },
  });

  // Second burst: 1 second.
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'message',
    id: 'm1',
    offset: 28,
    chunk: 'final ',
    occurredAt: iso(7000),
  });
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'message',
    id: 'm1',
    offset: 34,
    chunk: 'answer',
    occurredAt: iso(8000),
    done: true,
  });

  // Exact completion usage: 100 output tokens across 2s of active streaming (1s + 1s).
  tracker.onEvent('th-1', {
    type: 'provider-turn.updated',
    occurredAt: iso(8000),
    payload: {
      id: 'pt-1',
      status: 'completed',
      startedAt: iso(0),
      completedAt: iso(8000),
      model: 'gpt-5',
      turnTokenUsage: { usageStatus: 'complete', inputTokens: 1000, cachedInputTokens: 200, outputTokens: 100 },
    },
  });

  const { current } = tracker.getView('th-1', { nowMs: t0 + 9000, mode: 'streaming' });
  assert.equal(current.estimated, false);
  assert.equal(current.ttftSec, 1);
  assert.equal(current.streamingSec, 2);
  assert.equal(current.tps, 50);
  assert.ok(Math.abs(current.overallTps - 100 / 3) < 0.01);
  assert.ok(Math.abs(current.cacheHitRate - 0.2) < 0.001);
  assert.ok(estimateTokens('你好世界') > estimateTokens('abcd'));
});

test('classifySettledThread marks reasons and respects protection rules', () => {
  const nowMs = Date.parse('2026-12-16T00:00:00.000Z');
  const rules = { maxAgeDays: 7, keywords: 'test,测试', maxItems: 4, skipPinned: true, skipOpenPr: true };

  const oldTest = classifySettledThread(
    {
      id: '1',
      title: 'My test thread',
      settledAt: '2026-12-01T00:00:00.000Z',
      itemCount: 2,
      pinnedAt: null,
      status: 'completed',
    },
    rules,
    { nowMs, currentThreadId: 'other' },
  );
  assert.equal(oldTest.protected, false);
  assert.deepEqual(oldTest.reasons, ['expired', 'keyword', 'short']);

  const pinned = classifySettledThread(
    {
      id: '2',
      title: 'test',
      settledAt: '2026-12-01T00:00:00.000Z',
      itemCount: 1,
      pinnedAt: '2026-12-01T00:00:00.000Z',
      openPullRequestCount: 1,
      status: 'completed',
    },
    rules,
    { nowMs, currentThreadId: '2' },
  );
  assert.equal(pinned.protected, true);
  assert.deepEqual(pinned.skipReasons, ['当前会话', '已置顶', '有未关闭 PR']);
});
