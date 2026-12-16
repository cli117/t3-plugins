import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { decodeShellEnvelope, decodeThreadEnvelope } from '../ext/core/compact.js';
import { createStore, getRoutePath, parseRoute } from '../ext/core/store.js';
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
