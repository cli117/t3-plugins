import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';
import { decodeShellEnvelope, decodeThreadEnvelope } from '../ext/core/compact.js';
import { createStore, getRoutePath, parseRoute } from '../ext/core/store.js';
import { classifySettledThread } from '../ext/plugins/settled-core.js';
import { createTpsTracker, estimateTokens } from '../ext/plugins/tps-core.js';
import {
  classifyUpdateComparison,
  createHelperServer,
  isAllowedOrigin,
  parseGenMetadata,
  parseStepTimestamps,
} from '../helper.mjs';
import { injectIntoIndexHtml } from '../sync.mjs';

test('injectIntoIndexHtml inserts before first module script and stays idempotent', () => {
  const raw = '<html><head><title>T3</title><script type="module" src="/assets/index.js"></script></head></html>';
  const once = injectIntoIndexHtml(raw, { t3Version: '0.1.16', extHash: 'abc' });
  assert.ok(once.indexOf('/ext/core/ws-hook.js') < once.indexOf('/assets/index.js'));
  assert.ok(once.indexOf('/ext/core/markdown-hook.js') < once.indexOf('/assets/index.js'));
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

  // afterSequence resume with NO snapshot: tool arrives before active turn exists,
  // then a late text-delta creates synthetic live turn, then provider-turn finishes with earlier startedAt.
  tracker.onEvent('th-resume', {
    type: 'turn-item.updated',
    occurredAt: iso(51),
    payload: {
      id: 'cmd-r',
      providerTurnId: 'pt-11',
      type: 'command_execution',
      status: 'running',
      startedAt: iso(51),
    },
  });
  tracker.onEvent('th-resume', {
    type: 'turn-item.updated',
    occurredAt: iso(58),
    payload: {
      id: 'cmd-r',
      providerTurnId: 'pt-11',
      type: 'command_execution',
      status: 'completed',
      startedAt: iso(51),
      completedAt: iso(58),
    },
  });
  tracker.onDelta('th-resume', {
    kind: 'text-delta',
    target: 'message',
    id: 'm11',
    offset: 0,
    chunk: 'final reply',
    occurredAt: iso(64),
  });
  tracker.onEvent('th-resume', {
    type: 'provider-turn.updated',
    occurredAt: iso(67),
    payload: {
      id: 'pt-11',
      status: 'completed',
      startedAt: iso(0),
      completedAt: iso(67),
      turnTokenUsage: { usageStatus: 'complete', inputTokens: 1000, cachedInputTokens: 900, outputTokens: 6000 },
    },
  });
  const rv = tracker.getView('th-resume', { nowMs: t0 + 68000, mode: 'streaming' }).current;
  assert.equal(rv.ttftSec, null);
  assert.equal(rv.toolWaitSec, 7);
  assert.equal(rv.activeGenSec, 60);
  assert.equal(rv.tps, 100);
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

test('ws-hook reassembles frameParts=1 chunks for both rpcCall and passthrough frames', async () => {
  const sent = [];
  class FakeWebSocket extends EventTarget {
    static OPEN = 1;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
    }
    send(data) {
      sent.push(data);
    }
  }
  const sandbox = {
    WebSocket: FakeWebSocket,
    TextDecoder,
    MessageEvent,
    URL,
    location: { href: 'http://127.0.0.1:19488/' },
    setTimeout,
    clearTimeout,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(new URL('../ext/core/ws-hook.js', import.meta.url), 'utf8'), sandbox);

  const observed = [];
  sandbox.__T3_EXT_WS__.subscribe((ev) => observed.push(ev));

  const ws = new sandbox.WebSocket('ws://127.0.0.1:19488/ws?frameParts=1&ackWindow=4');
  const seenA = [];
  const seenB = [];
  ws.addEventListener('message', (ev) => seenA.push(ev.data));
  ws.addEventListener('message', (ev) => seenB.push(ev.data));

  ws.send(JSON.stringify({ _tag: 'Request', id: 1, tag: 'orchestration.subscribeShell', payload: {}, headers: {} }));
  const sockets = sandbox.__T3_EXT_WS__.listRpcSockets();
  assert.equal(sockets.length, 1);

  // Split synthetic rpcCall Exit frame across 3 frameParts chunks with an interleaved binary frame.
  const callPromise = sandbox.__T3_EXT_WS__.rpcCall(sockets[0].id, 'server.getConfig', {});
  const outReq = JSON.parse(sent[sent.length - 1]);
  const exitRaw = JSON.stringify({ _tag: 'Exit', requestId: outReq.id, exit: { _tag: 'Success', value: { ok: 42 } } });
  const bin = new ArrayBuffer(2);
  ws.dispatchEvent(new MessageEvent('message', { data: `\u001e${exitRaw.slice(0, 20)}` }));
  ws.dispatchEvent(new MessageEvent('message', { data: bin }));
  ws.dispatchEvent(new MessageEvent('message', { data: `\u001e${exitRaw.slice(20, 45)}` }));
  ws.dispatchEvent(new MessageEvent('message', { data: exitRaw.slice(45) }));
  assert.deepEqual(JSON.parse(JSON.stringify(await callPromise)), { ok: 42 });
  // Both host listeners saw only the binary frame, not the swallowed Exit or \u001e chunks.
  assert.deepEqual(seenA, [bin]);
  assert.deepEqual(seenB, [bin]);

  // Split host-owned Chunk frame is reassembled once for both host listeners and observed by hook.
  const chunkRaw = JSON.stringify({ _tag: 'Chunk', requestId: 1, values: [{ kind: 'synchronized' }] });
  ws.dispatchEvent(new MessageEvent('message', { data: `\u001e${chunkRaw.slice(0, 18)}` }));
  assert.equal(seenA.length, 1);
  ws.dispatchEvent(new MessageEvent('message', { data: chunkRaw.slice(18) }));
  assert.equal(seenA[1], chunkRaw);
  assert.equal(seenB[1], chunkRaw);
  assert.ok(observed.some((e) => e.kind === 'in' && e.msg.requestId === 1 && e.msg._tag === 'Chunk'));
});

test('decodeThreadEnvelope expands turnItemsOmitLocalVisible after resolving ids', () => {
  const env = decodeThreadEnvelope({
    kind: 'snapshot',
    turnItemsOmitLocalVisible: true,
    ids: ['th-1', 'pt-1', 'it-1', 'it-2'],
    projection: {
      thread: { id: 0 },
      visibleTurnItems: [
        { visibility: 'local', sourceThreadId: 0, item: { id: 2, providerTurnId: 1, type: 'reasoning' } },
        { visibility: 'inherited', sourceThreadId: 'th-parent', item: { id: 'it-0', providerTurnId: 'pt-0', type: 'reasoning' } },
      ],
      turnItems: [{ id: 3, providerTurnId: 1, type: 'assistant_message' }],
    },
  });
  assert.deepEqual(
    env.projection.turnItems.map((i) => i.id),
    ['it-1', 'it-2'],
  );
  assert.equal(env.projection.turnItems[0].providerTurnId, 'pt-1');
});

test('tpsTracker replaces stale synthetic turn on snapshot and skips running assistant TTFT', () => {
  const tracker = createTpsTracker();
  const t0 = Date.parse('2026-12-16T00:00:00.000Z');
  const iso = (s) => new Date(t0 + s * 1000).toISOString();

  tracker.onDelta('th-s', { kind: 'text-delta', target: 'message', id: 'm1', offset: 0, chunk: 'hi', occurredAt: iso(9) });
  tracker.onSnapshot('th-s', {
    providerTurns: [
      {
        id: 'pt-1',
        ordinal: 1,
        status: 'completed',
        startedAt: iso(0),
        completedAt: iso(10),
        turnTokenUsage: { usageStatus: 'complete', outputTokens: 1000 },
      },
    ],
  });
  const doneView = tracker.getView('th-s', { nowMs: t0 + 11000 }).current;
  assert.equal(doneView.estimated, false);
  assert.equal(doneView.tps, 100);

  tracker.onSnapshot('th-run', {
    providerTurns: [{ id: 'pt-r', ordinal: 1, status: 'running', startedAt: iso(0) }],
    turnItems: [{ id: 'a1', providerTurnId: 'pt-r', type: 'assistant_message', status: 'running', startedAt: iso(8) }],
  });
  assert.equal(tracker.getView('th-run', { nowMs: t0 + 9000 }).current.ttftSec, null);
});

test('store.hydrateThread backs off after failure and skips once hydrated', async () => {
  const prevWindow = globalThis.window;
  const prevHistory = globalThis.history;
  const prevLocation = globalThis.location;
  const prevSetInterval = globalThis.setInterval;
  let listener = null;
  let calls = 0;
  let fail = true;
  globalThis.location = { pathname: '/', hash: '' };
  globalThis.history = { pushState() {}, replaceState() {} };
  globalThis.window = { addEventListener() {} };
  globalThis.setInterval = () => 0;
  try {
    const store = createStore({
      subscribe(fn) { listener = fn; },
      listRpcSockets() { return [{ id: 1, url: 'ws://127.0.0.1/ws?frameParts=1' }]; },
      rpcFirstChunk() {
        calls += 1;
        if (fail) return Promise.reject(new Error('timeout'));
        return Promise.resolve({ kind: 'snapshot', projection: { providerTurns: [] }, hasMoreHistory: false });
      },
    });
    store.start();
    listener({ kind: 'out', socketId: 1, at: 1, msg: { _tag: 'Request', id: 2, tag: 'orchestration.subscribeThread', payload: { threadId: 't-1', afterSequence: 5 } } });
    listener({ kind: 'in', socketId: 1, at: 2, msg: { _tag: 'Chunk', requestId: 2, values: [{ kind: 'synchronized' }] } });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls, 1);
    // Immediate subsequent event must respect 30s backoff and not spam.
    listener({ kind: 'in', socketId: 1, at: 3, msg: { _tag: 'Chunk', requestId: 2, values: [{ kind: 'event', event: { type: 'noop', payload: {} } }] } });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls, 1);

    // Once a thread hydrates, subsequent events do not re-hydrate it.
    fail = false;
    listener({ kind: 'out', socketId: 1, at: 4, msg: { _tag: 'Request', id: 3, tag: 'orchestration.subscribeThread', payload: { threadId: 't-2', afterSequence: 5 } } });
    listener({ kind: 'in', socketId: 1, at: 5, msg: { _tag: 'Chunk', requestId: 3, values: [{ kind: 'synchronized' }] } });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls, 2);
    listener({ kind: 'in', socketId: 1, at: 6, msg: { _tag: 'Chunk', requestId: 3, values: [{ kind: 'event', event: { type: 'noop', payload: {} } }] } });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls, 2);
    listener({ kind: 'out', socketId: 1, at: 7, msg: { _tag: 'Interrupt', requestId: 2 } });
    listener({ kind: 'out', socketId: 1, at: 8, msg: { _tag: 'Interrupt', requestId: 3 } });
  } finally {
    globalThis.window = prevWindow;
    globalThis.history = prevHistory;
    globalThis.location = prevLocation;
    globalThis.setInterval = prevSetInterval;
  }
});

test('store preserves threads on enrichment-only shell snapshot and hydrates real snapshot', async () => {
  const prevWindow = globalThis.window;
  const prevHistory = globalThis.history;
  const prevLocation = globalThis.location;
  const prevSetInterval = globalThis.setInterval;
  let listener = null;
  let shellHydrateCalls = 0;
  globalThis.location = { pathname: '/', hash: '' };
  globalThis.history = { pushState() {}, replaceState() {} };
  globalThis.window = { addEventListener() {} };
  globalThis.setInterval = () => 0;
  try {
    const store = createStore({
      subscribe(fn) { listener = fn; },
      listRpcSockets() { return [{ id: 1, url: 'ws://127.0.0.1/ws' }]; },
      rpcCall(_sid, tag) {
        if (tag === 'server.getConfig') return Promise.resolve({ environment: { environmentId: 'env-1', label: 'Mac' } });
        if (tag === 'server.getSettings') return Promise.resolve({ environmentName: '公司 Mac' });
        return Promise.resolve({});
      },
      rpcFirstChunk(_sid, tag, _payload, match) {
        assert.equal(tag, 'orchestration.subscribeShell');
        shellHydrateCalls += 1;
        const enrichment = { kind: 'snapshot', resolvedRepositoryIdentityRoots: ['/repo'], snapshot: { projects: [{ id: 'p1', title: 'P1' }], threads: [] } };
        assert.equal(Boolean(match(enrichment)), false);
        const full = {
          kind: 'snapshot',
          snapshot: {
            projects: [{ id: 'p1', title: 'P1' }],
            threads: [{ id: 't-s', projectId: 'p1', settledOverride: 'settled', settledAt: '2026-12-01T00:00:00.000Z', archivedAt: null, deletedAt: null }],
          },
        };
        assert.equal(Boolean(match(full)), true);
        return Promise.resolve(full);
      },
    });
    store.start();
    listener({ kind: 'out', socketId: 1, at: 1, msg: { _tag: 'Request', id: 1, tag: 'orchestration.subscribeShell', payload: { afterSequence: 10 } } });
    // Enrichment snapshot with threads: [] must NOT mark shell hydrated.
    listener({
      kind: 'in',
      socketId: 1,
      at: 2,
      msg: { _tag: 'Chunk', requestId: 1, values: [{ kind: 'snapshot', resolvedRepositoryIdentityRoots: ['/repo'], snapshot: { projects: [{ id: 'p1', title: 'Old' }], threads: [] } }] },
    });
    assert.equal(store.listSettledThreads().length, 0);
    await store.ensureShellHydrated();
    assert.equal(shellHydrateCalls, 1);
    assert.equal(store.listSettledThreads().length, 1);
    assert.equal(store.getEnvironment(1)?.label, '公司 Mac');

    // A later enrichment snapshot must NOT wipe hydrated threads.
    listener({
      kind: 'in',
      socketId: 1,
      at: 3,
      msg: { _tag: 'Chunk', requestId: 1, values: [{ kind: 'snapshot', resolvedRepositoryIdentityRoots: ['/repo'], snapshot: { projects: [{ id: 'p1', title: 'Updated' }], threads: [] } }] },
    });
    assert.equal(store.listSettledThreads().length, 1);
    assert.equal(store.getProjectName(1, 'p1'), 'Updated');
  } finally {
    globalThis.window = prevWindow;
    globalThis.history = prevHistory;
    globalThis.location = prevLocation;
    globalThis.setInterval = prevSetInterval;
  }
});

test('tpsTracker aggregates Antigravity native sub-steps bounded per turn and honors useNative', () => {
  const tracker = createTpsTracker();
  const t0 = Date.parse('2026-12-16T12:00:00.000Z');
  const iso = (s) => new Date(t0 + s * 1000).toISOString();
  const convId = '11111111-2222-3333-4444-555555555555';

  tracker.onSnapshot('th-ag', {
    providerThreads: [{ nativeThreadRef: { driver: 'antigravity', nativeId: convId } }],
    providerTurns: [
      { id: 'pt-1', ordinal: 1, status: 'completed', startedAt: iso(0), completedAt: iso(20), turnTokenUsage: { usageStatus: 'complete', outputTokens: 1000 } },
      { id: 'pt-2', ordinal: 2, status: 'running', startedAt: iso(30) },
    ],
  });
  assert.equal(tracker.getHelperTarget('th-ag')?.nativeConversationId, convId);
  assert.equal(tracker.getHelperTarget('th-ag')?.isRunning, true);

  tracker.setNativeSteps('th-ag', [
    { idx: 1, outputTokens: 1000, thinkingTokens: 600, responseTokens: 400, ttftSec: 5, streamingSec: 5, createdAtMs: t0 + 1000, completedAtMs: t0 + 11000 },
    { idx: 2, outputTokens: 1000, thinkingTokens: 700, responseTokens: 300, ttftSec: 4, streamingSec: 4, createdAtMs: t0 + 31000, completedAtMs: t0 + 39000 },
    { idx: 3, outputTokens: 500, thinkingTokens: 200, responseTokens: 300, ttftSec: 2, streamingSec: 2, createdAtMs: t0 + 40000, completedAtMs: t0 + 44000 },
  ]);
  const v = tracker.getView('th-ag', { nowMs: t0 + 50000, mode: 'streaming' });
  assert.equal(v.current.nativeStepCount, 2);
  assert.equal(v.current.estimated, false);
  assert.equal(v.current.ttftSec, 4);
  assert.equal(Math.round(v.current.streamingTps), 250);
  assert.equal(Math.round(v.current.overallTps), 125);
  assert.equal(Math.round(v.current.latestStepTps), 250);
  assert.equal(v.current.reasoningTokens, 900);
  assert.equal(v.history[0].nativeStepCount, 1);
  assert.equal(Math.round(v.history[0].streamingTps), 200);

  const fallback = tracker.getView('th-ag', { nowMs: t0 + 50000, mode: 'streaming', useNative: false });
  assert.equal(fallback.current.nativeStepCount, 0);
  assert.equal(fallback.current.tps, null);
});

test('tpsTracker computes per-step and weighted session cache hit rates across >10 turns', () => {
  const tracker = createTpsTracker();
  const t0 = Date.parse('2026-12-16T12:00:00.000Z');
  const iso = (s) => new Date(t0 + s * 1000).toISOString();

  // 12 completed turns (exceeding MAX_HISTORY_PER_THREAD = 10) + 1 running turn.
  const turns = [];
  for (let i = 1; i <= 12; i++) {
    turns.push({
      id: `pt-${i}`,
      ordinal: i,
      status: 'completed',
      startedAt: iso(i * 10),
      completedAt: iso(i * 10 + 5),
      turnTokenUsage: { usageStatus: 'complete', inputTokens: 10000, cachedInputTokens: 9000, outputTokens: 100 },
    });
  }
  turns.push({ id: 'pt-13', ordinal: 13, status: 'running', startedAt: iso(200) });
  tracker.onSnapshot('th-cache', { providerTurns: turns }, t0 + 201000, { hasMoreHistory: true });

  // Antigravity native step inputTokens is uncached-only; step 2 drops sharply to trigger 'low'.
  tracker.setNativeSteps('th-cache', [
    { idx: 1, outputTokens: 200, inputTokens: 2000, cachedInputTokens: 18000, ttftSec: 1, streamingSec: 2, createdAtMs: t0 + 201000 },
    { idx: 2, outputTokens: 200, inputTokens: 25000, cachedInputTokens: 5000, ttftSec: 1, streamingSec: 2, createdAtMs: t0 + 205000 },
  ]);
  const live = tracker.getView('th-cache', { nowMs: t0 + 210000 });
  assert.equal(live.current.latestCache.scope, 'step');
  assert.equal(live.current.latestCache.total, 30000);
  assert.equal(live.current.latestCache.uncached, 25000);
  assert.equal(live.current.latestCache.level, 'low');
  assert.ok(Math.abs(live.current.cacheHitRate - 23000 / 50000) < 0.001);
  // Session weighted average: (12*9000 + 23000) / (12*10000 + 50000) = 131000 / 170000.
  assert.equal(live.sessionCache.turnCount, 13);
  assert.equal(live.sessionCache.partial, true);
  assert.ok(Math.abs(live.sessionCache.rate - 131000 / 170000) < 0.001);

  // Completing pt-13 replaces running native contribution with exact turnTokenUsage (no double counting).
  tracker.onEvent('th-cache', {
    type: 'provider-turn.updated',
    occurredAt: iso(215),
    payload: {
      id: 'pt-13',
      status: 'completed',
      startedAt: iso(200),
      completedAt: iso(215),
      turnTokenUsage: { usageStatus: 'complete', inputTokens: 60000, cachedInputTokens: 30000, outputTokens: 400 },
    },
  });
  const done = tracker.getView('th-cache', { nowMs: t0 + 216000 });
  assert.equal(done.sessionCache.turnCount, 13);
  assert.ok(Math.abs(done.sessionCache.rate - 138000 / 180000) < 0.001);

  // First-turn first-call zero cache stays 'cold'; second Codex tokenUsage update refreshes latestCache.
  tracker.onEvent('th-cdx', {
    type: 'provider-turn.updated',
    occurredAt: iso(300),
    payload: { id: 'c-1', status: 'running', startedAt: iso(300), tokenUsage: { inputTokens: 30000, cachedInputTokens: 0 } },
  });
  assert.equal(tracker.getView('th-cdx', { nowMs: t0 + 301000 }).current.latestCache.level, 'cold');
  tracker.onEvent('th-cdx', {
    type: 'provider-turn.updated',
    occurredAt: iso(310),
    payload: { id: 'c-1', status: 'running', startedAt: iso(300), tokenUsage: { inputTokens: 30000, cachedInputTokens: 24000 } },
  });
  const cdx = tracker.getView('th-cdx', { nowMs: t0 + 311000 });
  assert.equal(cdx.current.latestCache.level, 'high');
  assert.ok(Math.abs(cdx.current.latestCache.rate - 0.8) < 0.001);
});

test('tpsTracker accumulates live Codex tokenUsage steps with dedup, frozen denominator, and reload guard', () => {
  const tracker = createTpsTracker();
  const t0 = Date.parse('2026-12-16T12:00:00.000Z');
  const iso = (s) => new Date(t0 + s * 1000).toISOString();

  // Custom instance name (e.g. codex-custom) resolved via provider-thread driver === 'codex'.
  tracker.onEvent('th-c', {
    type: 'provider-thread.created',
    occurredAt: iso(0),
    providerInstanceId: 'codex-custom',
    payload: { id: 'pth-1', driver: 'codex', providerInstanceId: 'codex-custom' },
  });
  tracker.onEvent('th-c', {
    type: 'run.created',
    occurredAt: iso(0),
    providerInstanceId: 'codex-custom',
    payload: { id: 'r-1', status: 'running', startedAt: iso(0) },
  });

  // Step 1 on first turn with cached=0 stays 'cold'; outputTokens includes reasoningOutputTokens.
  tracker.onEvent('th-c', {
    type: 'provider-turn.updated',
    occurredAt: iso(5),
    payload: {
      id: 'pt-1',
      providerThreadId: 'pth-1',
      status: 'running',
      startedAt: iso(0),
      tokenUsage: {
        usedTokens: 25500,
        inputTokens: 25000,
        cachedInputTokens: 0,
        outputTokens: 500,
        reasoningOutputTokens: 400,
        updatedAt: iso(5),
      },
    },
  });
  // Duplicate 5-tuple with newer updatedAt must be ignored and keep denominator frozen at t=5s.
  tracker.onEvent('th-c', {
    type: 'provider-turn.updated',
    occurredAt: iso(12),
    payload: {
      id: 'pt-1',
      providerThreadId: 'pth-1',
      status: 'running',
      startedAt: iso(0),
      tokenUsage: {
        usedTokens: 25500,
        inputTokens: 25000,
        cachedInputTokens: 0,
        outputTokens: 500,
        reasoningOutputTokens: 400,
        updatedAt: iso(12),
      },
    },
  });
  const s1 = tracker.getView('th-c', { nowMs: t0 + 20000 });
  assert.equal(s1.current.estimated, true);
  assert.equal(s1.current.nativeStepCount, 0);
  assert.equal(s1.current.codexStepCount, 1);
  assert.equal(s1.current.outputTokens, 500);
  assert.equal(s1.current.reasoningTokens, 400);
  assert.equal(s1.current.tps, 100); // 500 / 5s, not diluted by nowMs=20s or duplicate updatedAt=12s
  assert.equal(s1.current.latestCache.level, 'cold');

  // Late text chunk after step 1 (even before any tool starts) must not set TTFT.
  tracker.onDelta('th-c', { target: 'message', id: 'm-1', offset: 0, chunk: 'ok', occurredAt: iso(6) });
  assert.equal(tracker.getView('th-c', { nowMs: t0 + 6500 }).current.ttftSec, null);

  // Tool runs 7s..17s (10s).
  tracker.onEvent('th-c', {
    type: 'turn-item.updated',
    occurredAt: iso(7),
    payload: { id: 'tool-1', type: 'command_execution', status: 'running', startedAt: iso(7) },
  });
  tracker.onEvent('th-c', {
    type: 'turn-item.updated',
    occurredAt: iso(17),
    payload: { id: 'tool-1', type: 'command_execution', status: 'completed', startedAt: iso(7), completedAt: iso(17) },
  });

  // Step 2 on first turn with cached=0 must classify as 'low' (not 'cold'), and accumulate inclusive inputs.
  tracker.onEvent('th-c', {
    type: 'provider-turn.updated',
    occurredAt: iso(25),
    driver: 'codex',
    payload: {
      id: 'pt-1',
      providerThreadId: 'pth-1',
      status: 'running',
      startedAt: iso(0),
      tokenUsage: {
        usedTokens: 31500,
        inputTokens: 30000,
        cachedInputTokens: 0,
        outputTokens: 1500,
        reasoningOutputTokens: 1100,
        updatedAt: iso(25),
      },
    },
  });
  const s2 = tracker.getView('th-c', { nowMs: t0 + 40000 });
  assert.equal(s2.current.codexStepCount, 2);
  assert.equal(s2.current.outputTokens, 2000);
  assert.equal(s2.current.reasoningTokens, 1500);
  assert.equal(s2.current.inputTokens, 55000); // inclusive (25000 + 30000), not double-counted
  assert.equal(s2.current.cachedInputTokens, 0);
  assert.ok(Math.abs(s2.current.tps - 2000 / 15) < 0.01); // 25s - 10s tool wait
  assert.equal(s2.current.latestCache.level, 'low');
  assert.equal(s2.sessionCache.total, 55000);
  assert.equal(s2.sessionCache.turnCount, 1);

  // Step 3 with cachedInputTokens > 0 must NOT be double-added into inputTokens.
  tracker.onEvent('th-c', {
    type: 'provider-turn.updated',
    occurredAt: iso(30),
    driver: 'codex',
    payload: {
      id: 'pt-1',
      providerThreadId: 'pth-1',
      status: 'running',
      startedAt: iso(0),
      tokenUsage: {
        usedTokens: 35500,
        inputTokens: 35000,
        cachedInputTokens: 28000,
        outputTokens: 500,
        reasoningOutputTokens: 300,
        updatedAt: iso(30),
      },
    },
  });
  const s3 = tracker.getView('th-c', { nowMs: t0 + 40000 });
  assert.equal(s3.current.codexStepCount, 3);
  assert.equal(s3.current.inputTokens, 90000); // 25000 + 30000 + 35000 (inclusive)
  assert.equal(s3.current.cachedInputTokens, 28000);
  assert.ok(Math.abs(s3.current.latestCache.rate - 0.8) < 0.001);
  assert.ok(Math.abs(s3.sessionCache.rate - 28000 / 90000) < 0.001);

  // Reconnect snapshot repeating step 3 must not increment codexStepCount.
  tracker.onSnapshot('th-c', {
    providerThreads: [{ id: 'pth-1', driver: 'codex' }],
    providerTurns: [{
      id: 'pt-1',
      providerThreadId: 'pth-1',
      status: 'running',
      startedAt: iso(0),
      tokenUsage: {
        usedTokens: 35500,
        inputTokens: 35000,
        cachedInputTokens: 28000,
        outputTokens: 500,
        reasoningOutputTokens: 300,
        updatedAt: iso(31),
      },
    }],
  }, t0 + 31000);
  assert.equal(tracker.getView('th-c', { nowMs: t0 + 40000 }).current.codexStepCount, 3);

  // Turn completion replaces mid-turn estimate with exact turnTokenUsage (no double counting).
  tracker.onEvent('th-c', {
    type: 'provider-turn.updated',
    occurredAt: iso(30),
    driver: 'codex',
    payload: {
      id: 'pt-1',
      providerThreadId: 'pth-1',
      status: 'completed',
      startedAt: iso(0),
      completedAt: iso(30),
      tokenUsage: {
        usedTokens: 31500,
        inputTokens: 30000,
        cachedInputTokens: 24000,
        outputTokens: 1500,
        reasoningOutputTokens: 1100,
        updatedAt: iso(30),
      },
      turnTokenUsage: {
        usageStatus: 'complete',
        inputTokens: 60000,
        cachedInputTokens: 24000,
        outputTokens: 2400,
        reasoningTokens: 1600,
      },
    },
  });
  const done = tracker.getView('th-c', { nowMs: t0 + 31000 });
  assert.equal(done.current.estimated, false);
  assert.equal(done.current.outputTokens, 2400);
  assert.equal(done.current.tps, 120); // 2400 / (30 - 10)
  assert.equal(done.current.latestCache.scope, 'step');
  assert.ok(Math.abs(done.current.latestCache.rate - 0.8) < 0.001);
  assert.ok(Math.abs(done.current.cache.rate - 0.4) < 0.001);
  assert.equal(done.sessionCache.total, 60000);
  assert.equal(done.sessionCache.turnCount, 1);

  // Mid-turn reload on a fresh tracker must not accumulate or dilute TPS, while keeping latestCache live.
  const reloaded = createTpsTracker();
  reloaded.onSnapshot('th-c2', {
    providerThreads: [{ id: 'pth-2', driver: 'codex' }],
    providerTurns: [{
      id: 'pt-9',
      providerThreadId: 'pth-2',
      status: 'running',
      startedAt: iso(0),
      tokenUsage: { usedTokens: 40000, inputTokens: 39000, cachedInputTokens: 30000, outputTokens: 1000, reasoningOutputTokens: 500, updatedAt: iso(50) },
    }],
  }, t0 + 60000);
  reloaded.onEvent('th-c2', {
    type: 'provider-turn.updated',
    occurredAt: iso(70),
    driver: 'codex',
    payload: {
      id: 'pt-9',
      providerThreadId: 'pth-2',
      status: 'running',
      startedAt: iso(0),
      tokenUsage: { usedTokens: 45000, inputTokens: 44000, cachedInputTokens: 40000, outputTokens: 1000, reasoningOutputTokens: 200, updatedAt: iso(70) },
    },
  });
  const rv = reloaded.getView('th-c2', { nowMs: t0 + 75000 });
  assert.equal(rv.current.codexStepCount, 0);
  assert.equal(rv.current.tps, null);
  assert.equal(rv.current.latestCache.total, 44000);
  assert.ok(Math.abs(rv.current.latestCache.rate - 40000 / 44000) < 0.001);
});

test('helper parses gen_metadata protobuf and serves authenticated read-only steps', async () => {
  const varint = (n) => {
    const out = [];
    let v = BigInt(n);
    while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; }
    out.push(Number(v));
    return Buffer.from(out);
  };
  const fieldV = (fn, n) => Buffer.concat([varint((fn << 3) | 0), varint(n)]);
  const fieldB = (fn, buf) => Buffer.concat([varint((fn << 3) | 2), varint(buf.length), buf]);

  const usage = Buffer.concat([fieldV(2, 100), fieldV(3, 500), fieldV(5, 9000), fieldV(9, 300), fieldV(10, 200)]);
  const retryUsage = Buffer.concat([fieldV(2, 110), fieldV(3, 600), fieldV(5, 9100), fieldV(9, 350), fieldV(10, 250)]);
  const retry = fieldB(2, retryUsage);
  const ttft = Buffer.concat([fieldV(1, 5), fieldV(2, 250000000)]);
  const stream = Buffer.concat([fieldV(1, 3), fieldV(2, 0)]);
  const cm = Buffer.concat([fieldB(4, usage), fieldB(11, ttft), fieldB(12, stream), fieldB(17, retry)]);
  const top = Buffer.concat([fieldB(1, cm), fieldB(2, Buffer.concat([varint(10), varint(11)]))]);

  const parsed = parseGenMetadata(top);
  assert.deepEqual(parsed.stepIndices, [10, 11]);
  assert.equal(parsed.outputTokens, 600);
  assert.equal(parsed.thinkingTokens, 350);
  assert.equal(parsed.responseTokens, 250);
  assert.equal(parsed.ttftSec, 5.25);
  assert.equal(parsed.streamingSec, 3);

  const stepMeta = Buffer.concat([
    fieldB(1, fieldV(1, 1797422000)),
    fieldB(8, fieldV(1, 1797422008)),
  ]);
  assert.deepEqual(parseStepTimestamps(stepMeta), { createdAtMs: 1797422000000, completedAtMs: 1797422008000 });
  assert.equal(isAllowedOrigin('t3code://app'), true);
  assert.equal(isAllowedOrigin('https://evil.example'), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't3-helper-test-'));
  const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const convDir = path.join(tmp, 'userdata', 'providers', 'antigravity', 'acct', 'antigravity-acp', 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  const db = new DatabaseSync(path.join(convDir, `${convId}.db`));
  db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);');
  db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, top);
  db.prepare('INSERT INTO steps (idx, metadata) VALUES (?, ?)').run(10, stepMeta);
  db.close();

  const srv = createHelperServer({ t3Home: tmp, token: 'test-token-123' });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${base}/v1/health`)).status, 401);
    assert.equal((await fetch(`${base}/v1/health`, { headers: { origin: 'https://evil.example', 'x-t3-plugins-token': 'test-token-123' } })).status, 403);
    assert.equal((await fetch(`${base}/v1/health`, { headers: { origin: 'null', 'x-t3-plugins-token': 'test-token-123' } })).status, 403);
    // Stripped Origin (production T3 Desktop) must still receive CORS headers.
    const stripped = await fetch(`${base}/v1/antigravity/steps`, { method: 'OPTIONS' });
    assert.equal(stripped.status, 204);
    assert.equal(stripped.headers.get('access-control-allow-origin'), '*');
    assert.equal(stripped.headers.get('access-control-allow-headers'), 'X-T3-Plugins-Token, Content-Type');
    assert.equal(stripped.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
    assert.equal(stripped.headers.get('access-control-allow-private-network'), 'true');
    assert.equal((await fetch(`${base}/v1/antigravity/steps?id=../etc`, { headers: { 'x-t3-plugins-token': 'test-token-123' } })).status, 400);
    const miss = await (await fetch(`${base}/v1/antigravity/steps?id=00000000-0000-0000-0000-000000000000`, { headers: { 'x-t3-plugins-token': 'test-token-123' } })).json();
    assert.equal(miss.found, false);
    const hit = await (await fetch(`${base}/v1/antigravity/steps?id=${convId}`, { headers: { origin: 't3code://app', 'x-t3-plugins-token': 'test-token-123' } })).json();
    assert.equal(hit.found, true);
    assert.equal(hit.steps.length, 1);
    assert.equal(hit.steps[0].outputTokens, 600);
    assert.equal(hit.steps[0].ttftSec, 5.25);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('classifyUpdateComparison protects local-ahead, diverged, and local-only commits', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  assert.equal(classifyUpdateComparison(a, a, null).status, 'up_to_date');
  assert.equal(classifyUpdateComparison(a, b, 'not_found').status, 'local_only');
  assert.equal(classifyUpdateComparison(a, b, { ahead_by: 0, behind_by: 2 }).status, 'ahead');
  assert.equal(classifyUpdateComparison(a, b, { ahead_by: 0, behind_by: 2 }).hasUpdate, false);
  const div = classifyUpdateComparison(a, b, { ahead_by: 3, behind_by: 1 });
  assert.equal(div.status, 'diverged');
  assert.equal(div.hasUpdate, false);
  const upd = classifyUpdateComparison(a, b, { ahead_by: 2, behind_by: 0 });
  assert.equal(upd.status, 'update_available');
  assert.equal(upd.hasUpdate, true);
  assert.equal(upd.behindBy, 2);
});

test('helper update endpoints cache ETag, guard dirty git repos, validate tarballs, and roll back on failure', async () => {
  const oldSha = '1'.repeat(40);
  const newSha = '2'.repeat(40);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't3-upd-test-'));
  const stateDir = path.join(tmp, 't3-plugins');
  const srcDir = path.join(stateDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'marker.txt'), 'old-version');

  const makeTarball = (files) => {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 't3-tar-'));
    const top = path.join(stage, `cli117-t3-plugins-${newSha}`);
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(top, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    const tgz = path.join(stage, 'out.tar.gz');
    execFileSync('tar', ['-czf', tgz, '-C', stage, path.basename(top)]);
    const buf = fs.readFileSync(tgz);
    fs.rmSync(stage, { recursive: true, force: true });
    return buf;
  };

  const validTar = makeTarball({
    'sync.mjs': 'export const ok = 1;\n',
    'helper.mjs': 'export const ok = 1;\n',
    'ext/core/ws-hook.js': '(() => {})();\n',
    'ext/core/markdown-hook.js': '(() => {})();\n',
    'ext/core/loader.js': 'export const ok = 1;\n',
  });
  const badSyntaxTar = makeTarball({
    'sync.mjs': 'export const = ;\n',
    'helper.mjs': 'export const ok = 1;\n',
    'ext/core/ws-hook.js': '(() => {})();\n',
    'ext/core/markdown-hook.js': '(() => {})();\n',
    'ext/core/loader.js': 'export const ok = 1;\n',
  });

  // Create a dirty git repo for protection test
  const repoDir = path.join(tmp, 'repo');
  fs.mkdirSync(repoDir);
  execFileSync('git', ['-C', repoDir, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 't@example.com']);
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 't']);
  fs.writeFileSync(path.join(repoDir, 'a.txt'), '1');
  execFileSync('git', ['-C', repoDir, 'add', '.']);
  execFileSync('git', ['-C', repoDir, 'commit', '-q', '-m', 'init']);
  const gitHead = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'dirty');

  fs.writeFileSync(path.join(stateDir, 'source.json'), JSON.stringify({
    mode: 'git', repoDir, srcDir, commitSha: gitHead, outDir: path.join(tmp, 'out'),
  }));

  let headCalls = 0;
  let activeTar = validTar;
  let syncShouldFail = false;
  let syncInvocations = 0;
  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/commits/main')) {
      headCalls += 1;
      if (opts.headers?.['if-none-match'] === '"etag-1"') return new Response(null, { status: 304 });
      return new Response(JSON.stringify({ sha: newSha }), { status: 200, headers: { etag: '"etag-1"' } });
    }
    if (u.includes('/compare/')) {
      return new Response(JSON.stringify({
        ahead_by: 1,
        behind_by: 0,
        commits: [{ sha: newSha, commit: { message: 'feat: shiny\n\nbody' } }],
      }), { status: 200 });
    }
    if (u.includes('/tar.gz/')) {
      return new Response(activeTar, { status: 200 });
    }
    return new Response(null, { status: 404 });
  };

  const srv = createHelperServer({
    t3Home: tmp,
    token: 'tok',
    fetchImpl: mockFetch,
    runSyncImpl: async () => {
      syncInvocations += 1;
      if (syncShouldFail) throw new Error('sync boom');
    },
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const hdrs = { 'x-t3-plugins-token': 'tok', 'content-type': 'application/json' };
  try {
    // 1. Dirty git repo is blocked (409) and ETag is sent on second check.
    const c1 = await (await fetch(`${base}/v1/update/check`, { headers: hdrs })).json();
    assert.equal(c1.hasUpdate, true);
    assert.equal(c1.canApply, false);
    assert.equal(c1.commits[0].message, 'feat: shiny');
    assert.equal((await fetch(`${base}/v1/update`, { method: 'POST', headers: hdrs, body: '{}' })).status, 409);
    assert.ok(headCalls >= 2);

    // 2. Switch to managed mode: invalid SHA -> 400, stale SHA -> 409.
    fs.writeFileSync(path.join(stateDir, 'source.json'), JSON.stringify({
      mode: 'managed', repoDir: null, srcDir, commitSha: oldSha, outDir: path.join(tmp, 'out'),
    }));
    assert.equal((await fetch(`${base}/v1/update`, { method: 'POST', headers: hdrs, body: JSON.stringify({ targetSha: 'bad' }) })).status, 400);
    assert.equal((await fetch(`${base}/v1/update`, { method: 'POST', headers: hdrs, body: JSON.stringify({ targetSha: oldSha }) })).status, 409);

    // 3. Bad syntax tarball is rejected before swap.
    activeTar = badSyntaxTar;
    const badRes = await fetch(`${base}/v1/update`, { method: 'POST', headers: hdrs, body: JSON.stringify({ targetSha: newSha }) });
    assert.equal(badRes.status, 500);
    assert.equal(fs.readFileSync(path.join(srcDir, 'marker.txt'), 'utf8'), 'old-version');

    // 4. sync failure rolls back src from .prev.
    activeTar = validTar;
    syncShouldFail = true;
    const failRes = await fetch(`${base}/v1/update`, { method: 'POST', headers: hdrs, body: JSON.stringify({ targetSha: newSha }) });
    assert.equal(failRes.status, 500);
    assert.equal(fs.readFileSync(path.join(srcDir, 'marker.txt'), 'utf8'), 'old-version');

    // 5. Clean managed update succeeds, writes .commit, backs up .prev, cleans staging.
    syncShouldFail = false;
    const okRes = await (await fetch(`${base}/v1/update`, { method: 'POST', headers: hdrs, body: JSON.stringify({ targetSha: newSha }) })).json();
    assert.equal(okRes.ok, true);
    assert.equal(okRes.updated, true);
    assert.equal(okRes.updatedTo, newSha);
    assert.equal(fs.readFileSync(path.join(srcDir, '.commit'), 'utf8').trim(), newSha);
    assert.equal(fs.readFileSync(path.join(stateDir, '.prev', 'marker.txt'), 'utf8'), 'old-version');
    assert.ok(syncInvocations >= 2);
    assert.equal(fs.readdirSync(stateDir).some((n) => n.startsWith('.staging-')), false);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function buildSyntheticMarkdownWasm({ includeSeed = true } = {}) {
  const section = (id, body) => [id, body.length, ...body];
  const str = (s) => [s.length, ...Buffer.from(s, 'utf8')];
  const types = includeSeed
    ? [2, 0x60, 0, 1, 0x7f, 0x60, 1, 0x7f, 0] // ()->i32, (i32)->()
    : [1, 0x60, 0, 1, 0x7f];
  const funcs = includeSeed ? [2, 0, 1] : [1, 0];
  const mem = [1, 0, 1];
  const exportsBody = includeSeed
    ? [3, ...str('memory'), 0x02, 0, ...str('render'), 0x00, 0, ...str('seed'), 0x00, 1]
    : [2, ...str('memory'), 0x02, 0, ...str('render'), 0x00, 0];
  // render(): returns memory[31] (u8)
  const renderBody = [0, 0x41, 0, 0x2d, 0, 31, 0x0b];
  const seedBody = [0, 0x0b];
  const codeBody = includeSeed
    ? [2, renderBody.length, ...renderBody, seedBody.length, ...seedBody]
    : [1, renderBody.length, ...renderBody];
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, types),
    ...section(3, funcs),
    ...section(5, mem),
    ...section(7, exportsBody),
    ...section(10, codeBody),
  ]);
}

test('markdown-hook sets singleTilde=false flag on matching WASM instances, handles memory.grow, and respects toggle', async () => {
  const hookSrc = fs.readFileSync(new URL('../ext/core/markdown-hook.js', import.meta.url), 'utf8');

  const createSandbox = (storedJson = null) => {
    const waProxy = {
      Module: WebAssembly.Module,
      Instance: WebAssembly.Instance,
      Memory: WebAssembly.Memory,
      instantiate: WebAssembly.instantiate.bind(WebAssembly),
    };
    const sandbox = {
      WebAssembly: waProxy,
      Uint8Array,
      Proxy,
      Reflect,
      WeakMap,
      Object,
      Boolean,
      JSON,
      localStorage: {
        getItem(k) {
          return k === 't3-plugins:v1' ? storedJson : null;
        },
      },
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(hookSrc, sandbox);
    return sandbox;
  };

  // 1. Default enabled when localStorage has no entry.
  const sb = createSandbox(null);
  assert.equal(sb.__T3_EXT_MD__.isEnabled(), true);

  const mdBytes = buildSyntheticMarkdownWasm({ includeSeed: true });
  const mdMod = new sb.WebAssembly.Module(mdBytes);
  const inst = new sb.WebAssembly.Instance(mdMod, {});
  assert.equal(inst instanceof WebAssembly.Instance, true);
  assert.equal(sb.__T3_EXT_MD__.getStats().hookedCount, 1);

  // Byte 31 starts with cjk=1 | directives=64 -> hook must OR in bit 4 -> 69.
  new Uint8Array(inst.exports.memory.buffer)[31] = 1 | 64;
  assert.equal(inst.exports.render(), 1 | 64 | 4);

  // Survives memory.grow() (detached ArrayBuffer).
  inst.exports.memory.grow(1);
  new Uint8Array(inst.exports.memory.buffer)[31] = 1;
  assert.equal(inst.exports.render(), 1 | 4);

  // Runtime toggle off stops setting bit 4.
  sb.__T3_EXT_MD__.setEnabled(false);
  new Uint8Array(inst.exports.memory.buffer)[31] = 1;
  assert.equal(inst.exports.render(), 1);

  // Non-matching WASM module is untouched.
  sb.__T3_EXT_MD__.setEnabled(true);
  const otherMod = new sb.WebAssembly.Module(buildSyntheticMarkdownWasm({ includeSeed: false }));
  const otherInst = new sb.WebAssembly.Instance(otherMod, {});
  new Uint8Array(otherInst.exports.memory.buffer)[31] = 1;
  assert.equal(otherInst.exports.render(), 1);
  assert.equal(sb.__T3_EXT_MD__.getStats().hookedCount, 1);

  // Async WebAssembly.instantiate (both Module and bytes overloads) also wraps matching module.
  const instFromMod = await sb.WebAssembly.instantiate(mdMod, {});
  new Uint8Array(instFromMod.exports.memory.buffer)[31] = 1;
  assert.equal(instFromMod.exports.render(), 1 | 4);

  const { instance: instFromBytes } = await sb.WebAssembly.instantiate(mdBytes, {});
  new Uint8Array(instFromBytes.exports.memory.buffer)[31] = 1;
  assert.equal(instFromBytes.exports.render(), 1 | 4);

  // 2. Respects persisted enabled=false at initial boot.
  const sbOff = createSandbox(JSON.stringify({ plugins: { 'markdown-tilde-fix': { enabled: false } } }));
  assert.equal(sbOff.__T3_EXT_MD__.isEnabled(), false);
  const instOff = new sbOff.WebAssembly.Instance(mdMod, {});
  new Uint8Array(instOff.exports.memory.buffer)[31] = 1;
  assert.equal(instOff.exports.render(), 1);
});

test('markdown-hook disables single-tilde strikethrough on real T3 bundled Markdown WASM when present', (t) => {
  const assetsDir = path.join(os.homedir(), '.t3', 'custom-frontend', 'assets');
  if (!fs.existsSync(assetsDir)) {
    t.skip('custom-frontend assets directory not present');
    return;
  }
  const chunkName = fs
    .readdirSync(assetsDir)
    .find((f) => f.startsWith('collapsible-') && f.endsWith('.js'));
  if (!chunkName) {
    t.skip('T3 collapsible chunk not found');
    return;
  }
  const chunkSrc = fs.readFileSync(path.join(assetsDir, chunkName), 'utf8');
  const match = chunkSrc.match(/var VC=atob\(`([^`]+)`\)/);
  if (!match) {
    t.skip('bundled WASM payload not found in collapsible chunk');
    return;
  }

  const hookSrc = fs.readFileSync(new URL('../ext/core/markdown-hook.js', import.meta.url), 'utf8');
  const waProxy = {
    Module: WebAssembly.Module,
    Instance: WebAssembly.Instance,
    Memory: WebAssembly.Memory,
    instantiate: WebAssembly.instantiate.bind(WebAssembly),
  };
  const sandbox = {
    WebAssembly: waProxy,
    Uint8Array,
    Proxy,
    Reflect,
    WeakMap,
    Object,
    Boolean,
    JSON,
    localStorage: { getItem: () => null },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(hookSrc, sandbox);

  const mod = new sandbox.WebAssembly.Module(Buffer.from(match[1], 'base64'));
  const inst = new sandbox.WebAssembly.Instance(mod, {});
  inst.exports.seed(42);

  const renderHtml = (input) => {
    const encoded = new TextEncoder().encode(input);
    const offset = 4 * 65536;
    const mem = new Uint8Array(inst.exports.memory.buffer);
    const dv = new DataView(inst.exports.memory.buffer);
    mem.set(encoded, offset);
    dv.setUint8(0, 0);
    dv.setUint8(1, 0);
    dv.setUint16(32, 0, true);
    dv.setUint8(31, 1); // cjk=true, singleTilde=true (T3 default for assistant messages)
    dv.setUint16(34, 0, true);
    dv.setUint32(44, 0, true);
    dv.setUint32(2, encoded.length, true);
    dv.setUint16(26, 0, true);
    dv.setUint32(22, 0, true);
    mem.fill(0, offset + encoded.length, offset + encoded.length + 32);
    inst.exports.render();
    const outOff = dv.getUint32(6, true);
    const outLen = dv.getUint32(10, true);
    return new TextDecoder().decode(new Uint8Array(inst.exports.memory.buffer, outOff, outLen));
  };

  const sample = '价格 6万~8万，另付 500~1000 元，以及 ~~真正删除线~~ 还有 ~单波浪~';
  const fixed = renderHtml(sample);
  assert.ok(fixed.includes('6万~8万'), `expected intact range, got: ${fixed}`);
  assert.ok(fixed.includes('500~1000'), `expected intact range, got: ${fixed}`);
  assert.ok(fixed.includes('~单波浪~'), `expected intact single tilde, got: ${fixed}`);
  assert.ok(fixed.includes('<del>真正删除线</del>'), `expected double-tilde strikethrough, got: ${fixed}`);

  sandbox.__T3_EXT_MD__.setEnabled(false);
  const raw = renderHtml(sample);
  assert.ok(raw.includes('<del>8万，另付 500</del>'), `expected original bug when disabled, got: ${raw}`);
});
