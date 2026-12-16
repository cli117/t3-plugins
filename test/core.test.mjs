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

test('tpsTracker computes TTFT, merges parallel tool waits, avoids spikes, and holds previous TPS', () => {
  const tracker = createTpsTracker({ burstGapMs: 2500 });
  const t0 = Date.parse('2026-12-16T00:00:00.000Z');
  const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString();

  tracker.onEvent('th-1', {
    type: 'run.updated',
    occurredAt: iso(0),
    providerInstanceId: 'codex',
    payload: { id: 'r1', status: 'running', startedAt: iso(0), modelSelection: { model: 'gpt-5' } },
  });
  // Huge first batched chunk should not cause an immediate spike.
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'message',
    id: 'm1',
    mirrorItemId: 'item-m1',
    offset: 0,
    chunk: 'a'.repeat(400),
    occurredAt: iso(1000),
  });
  // Unconfirmed turn-item delta and mirrored delta must be ignored.
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'turn-item',
    id: 'item-unknown',
    offset: 0,
    chunk: 'b'.repeat(400),
    occurredAt: iso(1100),
  });
  assert.equal(tracker.getView('th-1', { nowMs: t0 + 1100 }).current.tps, null);

  // Two more streaming chunks over 1.2s total.
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'message',
    id: 'm1',
    offset: 400,
    chunk: 'x'.repeat(100),
    occurredAt: iso(1600),
  });
  tracker.onDelta('th-1', {
    kind: 'text-delta',
    target: 'message',
    id: 'm1',
    offset: 500,
    chunk: 'y'.repeat(100),
    occurredAt: iso(2200),
  });
  const live = tracker.getView('th-1', { nowMs: t0 + 2200 }).current;
  assert.equal(live.estimated, true);
  assert.ok(live.tps > 20 && live.tps < 100, `expected steady live tps, got ${live.tps}`);

  // Two overlapping parallel tool calls covering [2000, 7000] = 5s total.
  tracker.onEvent('th-1', {
    type: 'turn-item.updated',
    occurredAt: iso(2000),
    payload: { id: 'tool-1', type: 'command_execution', status: 'running', startedAt: iso(2000) },
  });
  tracker.onEvent('th-1', {
    type: 'turn-item.updated',
    occurredAt: iso(3000),
    payload: { id: 'tool-2', type: 'file_search', status: 'running', startedAt: iso(3000) },
  });
  tracker.onEvent('th-1', {
    type: 'turn-item.updated',
    occurredAt: iso(5000),
    payload: { id: 'tool-2', type: 'file_search', status: 'completed', startedAt: iso(3000), completedAt: iso(5000) },
  });
  tracker.onEvent('th-1', {
    type: 'turn-item.updated',
    occurredAt: iso(7000),
    payload: { id: 'tool-1', type: 'command_execution', status: 'completed', startedAt: iso(2000), completedAt: iso(7000) },
  });

  // Exact completion: wall 8s - tool 5s = 3s activeGen; minus 1s TTFT = 2s streaming; 100 tok -> 50 tok/s.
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

  const done = tracker.getView('th-1', { nowMs: t0 + 9000, mode: 'streaming' });
  assert.equal(done.current.estimated, false);
  assert.equal(done.current.ttftSec, 1);
  assert.equal(done.current.toolWaitSec, 5);
  assert.equal(done.current.activeGenSec, 3);
  assert.equal(done.current.tps, 50);
  assert.ok(Math.abs(done.current.overallTps - 100 / 3) < 0.01);
  assert.ok(Math.abs(done.current.cacheHitRate - 0.2) < 0.001);

  // Starting a new turn holds previous TPS in display instead of flickering to null.
  tracker.onEvent('th-1', {
    type: 'run.updated',
    occurredAt: iso(10000),
    payload: { id: 'r2', status: 'running', startedAt: iso(10000) },
  });
  const next = tracker.getView('th-1', { nowMs: t0 + 10200 });
  assert.equal(next.current.tps, null);
  assert.equal(next.display.tps, 50);
  assert.equal(next.display.holdingPrev, true);
  assert.ok(estimateTokens('你好世界') > estimateTokens('abcd'));
});

test('tpsTracker ignores late TTFT after mid-turn reload or prior tool calls', () => {
  const tracker = createTpsTracker();
  const t0 = Date.parse('2026-12-16T11:15:29.000Z');
  const iso = (s) => new Date(t0 + s * 1000).toISOString();

  // Mid-turn reload: snapshot sees already-running turn (observedLive = false).
  tracker.onSnapshot('th-reload', {
    thread: { id: 'th-reload' },
    providerTurns: [{ id: 'pt-10', ordinal: 10, status: 'running', startedAt: iso(0), completedAt: null }],
  });
  // Final chunk arrives 179s later; must not be recorded as TTFT.
  tracker.onDelta('th-reload', {
    kind: 'text-delta',
    target: 'message',
    id: 'm10',
    offset: 0,
    chunk: 'done',
    occurredAt: iso(179),
  });
  tracker.onEvent('th-reload', {
    type: 'provider-turn.updated',
    occurredAt: iso(185),
    payload: {
      id: 'pt-10',
      status: 'completed',
      startedAt: iso(0),
      completedAt: iso(185),
      turnTokenUsage: { usageStatus: 'complete', inputTokens: 1000, cachedInputTokens: 900, outputTokens: 18500 },
    },
  });
  const view = tracker.getView('th-reload', { nowMs: t0 + 186000, mode: 'streaming' }).current;
  assert.equal(view.ttftSec, null);
  assert.equal(view.tps, 100);

  // Live turn where a tool call finishes before any visible text chunk arrives.
  tracker.onEvent('th-tool', {
    type: 'run.updated',
    occurredAt: iso(0),
    payload: { id: 'r1', status: 'running', startedAt: iso(0) },
  });
  tracker.onEvent('th-tool', {
    type: 'turn-item.updated',
    occurredAt: iso(5),
    payload: { id: 'cmd-1', type: 'command_execution', status: 'running', startedAt: iso(5) },
  });
  tracker.onEvent('th-tool', {
    type: 'turn-item.updated',
    occurredAt: iso(10),
    payload: { id: 'cmd-1', type: 'command_execution', status: 'completed', startedAt: iso(5), completedAt: iso(10) },
  });
  tracker.onDelta('th-tool', {
    kind: 'text-delta',
    target: 'message',
    id: 'm1',
    offset: 0,
    chunk: 'reply',
    occurredAt: iso(15),
  });
  tracker.onEvent('th-tool', {
    type: 'provider-turn.updated',
    occurredAt: iso(16),
    payload: {
      id: 'pt-1',
      status: 'completed',
      startedAt: iso(0),
      completedAt: iso(16),
      turnTokenUsage: { usageStatus: 'complete', inputTokens: 500, cachedInputTokens: 0, outputTokens: 1100 },
    },
  });
  const tv = tracker.getView('th-tool', { nowMs: t0 + 17000, mode: 'streaming' }).current;
  assert.equal(tv.ttftSec, null);
  assert.equal(tv.activeGenSec, 11);
  assert.equal(tv.tps, 100);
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
