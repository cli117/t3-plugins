const NON_TEXT_PAUSE_TYPES = new Set([
  'command_execution',
  'file_change',
  'file_search',
  'web_search',
  'approval_request',
  'user_input_request',
  'secret_request',
  'link_request',
  'handoff_request',
  'feedback_request',
]);

const TEXT_ITEM_TYPES = new Set(['reasoning', 'proposed_plan']);
const TERMINAL_TURN_STATUSES = new Set(['completed', 'interrupted', 'failed', 'cancelled']);
const DEFAULT_BURST_GAP_MS = 2500;
const MAX_HISTORY_PER_THREAD = 10;

export function parseIsoMs(value, fallback = null) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return fallback;
}

export function estimateTokens(text) {
  if (!text) return 0;
  let score = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      score += 0.7;
    } else if (code <= 0x20) {
      score += 0.1;
    } else {
      score += 0.28;
    }
  }
  return score;
}

function emptyTurn(id, meta) {
  return {
    id,
    model: meta.model || null,
    provider: meta.provider || null,
    status: 'running',
    startedAtMs: meta.startedAtMs,
    firstTokenAtMs: null,
    completedAtMs: null,
    burstStartMs: null,
    burstLastMs: null,
    streamingMs: 0,
    estimatedTokens: 0,
    outputTokens: null,
    reasoningTokens: null,
    inputTokens: null,
    cachedInputTokens: null,
    usedTokens: null,
    maxTokens: null,
    exact: false,
    observedLive: true,
    phase: 'waiting', // 'waiting' | 'streaming' | 'tool' | 'done'
  };
}

function flushBurst(turn) {
  if (turn.burstStartMs !== null && turn.burstLastMs !== null) {
    turn.streamingMs += Math.max(0, turn.burstLastMs - turn.burstStartMs);
  }
  turn.burstStartMs = null;
  turn.burstLastMs = null;
}

export function computeMetrics(turn, nowMs = Date.now(), mode = 'streaming', burstGapMs = DEFAULT_BURST_GAP_MS) {
  if (!turn) return null;
  const liveEnd =
    turn.phase === 'streaming' && turn.burstLastMs !== null
      ? Math.min(Math.max(turn.burstLastMs, nowMs), turn.burstLastMs + burstGapMs)
      : turn.burstLastMs;
  const activeBurst =
    turn.burstStartMs !== null && liveEnd !== null
      ? Math.max(0, liveEnd - turn.burstStartMs)
      : 0;
  const streamingMs = turn.streamingMs + activeBurst;
  const streamingSec = streamingMs / 1000;
  const ttftSec =
    turn.firstTokenAtMs !== null && turn.startedAtMs !== null
      ? Math.max(0, (turn.firstTokenAtMs - turn.startedAtMs) / 1000)
      : null;

  const wallSec =
    turn.startedAtMs !== null
      ? Math.max(0, ((turn.completedAtMs ?? nowMs) - turn.startedAtMs) / 1000)
      : null;
  const activeTotalSec =
    ttftSec !== null ? ttftSec + streamingSec : streamingSec > 0 ? streamingSec : wallSec;

  const hasExact = typeof turn.outputTokens === 'number' && turn.outputTokens > 0;
  const tokens = turn.exact
    ? turn.outputTokens
    : hasExact
      ? Math.max(turn.outputTokens, turn.estimatedTokens)
      : turn.estimatedTokens;
  const isExact = turn.exact && hasExact && turn.observedLive && (streamingSec >= 0.05 || (activeTotalSec ?? 0) >= 0.05);

  let streamingTps = null;
  if (tokens > 0 && streamingSec >= 0.05) {
    streamingTps = tokens / streamingSec;
  }
  let overallTps = null;
  if (tokens > 0 && activeTotalSec !== null && activeTotalSec >= 0.05) {
    overallTps = tokens / activeTotalSec;
  }

  let primaryTps = mode === 'overall' ? overallTps : streamingTps;
  if (primaryTps === null && mode === 'streaming' && !turn.observedLive) {
    primaryTps = overallTps;
  }
  if (primaryTps === null && hasExact && streamingSec < 0.05) {
    primaryTps = overallTps;
  }

  const totalInput =
    typeof turn.inputTokens === 'number' && typeof turn.cachedInputTokens === 'number'
      ? Math.max(turn.inputTokens, turn.cachedInputTokens)
      : typeof turn.inputTokens === 'number'
        ? turn.inputTokens
        : turn.cachedInputTokens;
  const cacheHitRate =
    totalInput && totalInput > 0 && typeof turn.cachedInputTokens === 'number'
      ? turn.cachedInputTokens / totalInput
      : null;
  const contextPct =
    typeof turn.usedTokens === 'number' && typeof turn.maxTokens === 'number' && turn.maxTokens > 0
      ? Math.min(100, (turn.usedTokens / turn.maxTokens) * 100)
      : null;

  return {
    tps: primaryTps,
    streamingTps,
    overallTps,
    estimated: !isExact,
    observedLive: turn.observedLive,
    phase: turn.phase,
    status: turn.status,
    ttftSec,
    streamingSec,
    activeTotalSec,
    wallSec,
    outputTokens: hasExact ? turn.outputTokens : Math.round(turn.estimatedTokens),
    reasoningTokens: turn.reasoningTokens,
    inputTokens: turn.inputTokens,
    cachedInputTokens: turn.cachedInputTokens,
    usedTokens: turn.usedTokens,
    maxTokens: turn.maxTokens,
    cacheHitRate,
    contextPct,
    model: turn.model,
    provider: turn.provider,
  };
}

export function createTpsTracker({ burstGapMs = DEFAULT_BURST_GAP_MS } = {}) {
  const threads = new Map();

  function getState(threadId) {
    let st = threads.get(threadId);
    if (!st) {
      st = {
        active: null,
        history: [],
        seenTurns: new Set(),
        charLenById: new Map(),
        ignoredMirrorIds: new Set(),
        turnItemTypes: new Map(),
        model: null,
        provider: null,
        latestRunStartMs: null,
        contextUsage: null,
      };
      threads.set(threadId, st);
    }
    return st;
  }

  function recordHistory(st, turn) {
    const idx = st.history.findIndex((t) => t.id === turn.id);
    if (idx !== -1) st.history[idx] = { ...turn };
    else st.history.unshift({ ...turn });
    if (st.history.length > MAX_HISTORY_PER_THREAD) {
      st.history.length = MAX_HISTORY_PER_THREAD;
    }
  }

  function applyUsage(turn, pt) {
    const ttu = pt.turnTokenUsage;
    const tu = pt.tokenUsage;
    if (ttu && typeof ttu === 'object') {
      if (typeof ttu.outputTokens === 'number') turn.outputTokens = ttu.outputTokens;
      if (typeof ttu.inputTokens === 'number') turn.inputTokens = ttu.inputTokens;
      if (typeof ttu.cachedInputTokens === 'number') turn.cachedInputTokens = ttu.cachedInputTokens;
      if (typeof ttu.reasoningTokens === 'number') turn.reasoningTokens = ttu.reasoningTokens;
      if (ttu.usageStatus === 'complete' && typeof ttu.outputTokens === 'number') turn.exact = true;
    }
    if (tu && typeof tu === 'object') {
      if (typeof tu.outputTokens === 'number' && !turn.exact) turn.outputTokens = tu.outputTokens;
      if (typeof tu.inputTokens === 'number' && turn.inputTokens === null) turn.inputTokens = tu.inputTokens;
      if (typeof tu.cachedInputTokens === 'number' && turn.cachedInputTokens === null) {
        turn.cachedInputTokens = tu.cachedInputTokens;
      }
      if (typeof tu.reasoningOutputTokens === 'number' && turn.reasoningTokens === null) {
        turn.reasoningTokens = tu.reasoningOutputTokens;
      }
      if (typeof tu.usedTokens === 'number') turn.usedTokens = tu.usedTokens;
      if (typeof tu.maxTokens === 'number') turn.maxTokens = tu.maxTokens;
    }
  }

  function ensureActiveTurn(st, id, ts, meta = {}) {
    if (st.active && st.active.id === id) {
      if (meta.model) st.active.model = meta.model;
      if (meta.provider) st.active.provider = meta.provider;
      return st.active;
    }
    if (st.active && st.active.phase !== 'done') {
      flushBurst(st.active);
      st.active.phase = 'done';
      if (st.active.completedAtMs === null) st.active.completedAtMs = ts;
      recordHistory(st, st.active);
    }
    const turn = emptyTurn(id, {
      model: meta.model || st.model,
      provider: meta.provider || st.provider,
      startedAtMs: meta.startedAtMs ?? ts,
    });
    st.active = turn;
    st.seenTurns.add(id);
    return turn;
  }

  function addChunk(st, text, ts) {
    if (!text) return;
    if (!st.active || st.active.phase === 'done') {
      const syntheticId = `live:${ts}`;
      ensureActiveTurn(st, syntheticId, st.latestRunStartMs ?? ts, {
        startedAtMs: st.latestRunStartMs ?? ts,
      });
    }
    const turn = st.active;
    if (turn.firstTokenAtMs === null) turn.firstTokenAtMs = ts;
    if (turn.burstStartMs !== null && turn.burstLastMs !== null) {
      if (ts - turn.burstLastMs <= burstGapMs && turn.phase === 'streaming') {
        turn.burstLastMs = Math.max(turn.burstLastMs, ts);
      } else {
        flushBurst(turn);
        turn.burstStartMs = ts;
        turn.burstLastMs = ts;
      }
    } else {
      turn.burstStartMs = ts;
      turn.burstLastMs = ts;
    }
    turn.phase = 'streaming';
    turn.estimatedTokens += estimateTokens(text);
  }

  function pauseBurst(st, phase = 'tool') {
    if (!st.active || st.active.phase === 'done') return;
    flushBurst(st.active);
    if (phase === 'tool' || st.active.phase === 'streaming') {
      st.active.phase = phase;
    }
  }

  function finishTurn(st, turn, status, ts) {
    flushBurst(turn);
    turn.status = status;
    turn.phase = 'done';
    if (turn.completedAtMs === null || ts > turn.completedAtMs) {
      turn.completedAtMs = ts;
    }
    recordHistory(st, turn);
  }

  return {
    onSnapshot(threadId, projection, at = Date.now()) {
      const st = getState(threadId);
      const t = projection?.thread;
      if (t) {
        st.model = t.modelSelection?.model || st.model;
        st.provider = t.providerInstanceId || t.modelSelection?.instanceId || st.provider;
      }
      if (Array.isArray(projection?.messages)) {
        for (const m of projection.messages) {
          if (m?.id && typeof m.text === 'string') {
            st.charLenById.set(`msg:${m.id}`, m.text.length);
          }
        }
      }
      if (Array.isArray(projection?.turnItems)) {
        for (const item of projection.turnItems) {
          if (!item?.id) continue;
          if (item.type) st.turnItemTypes.set(item.id, item.type);
          if (typeof item.text === 'string') st.charLenById.set(`item:${item.id}`, item.text.length);
          if (typeof item.markdown === 'string') st.charLenById.set(`item:${item.id}`, item.markdown.length);
        }
      }
      if (Array.isArray(projection?.providerThreads)) {
        for (const pt of projection.providerThreads) {
          if (pt?.contextUsage && typeof pt.contextUsage.usedTokens === 'number') {
            st.contextUsage = {
              usedTokens: pt.contextUsage.usedTokens,
              maxTokens: pt.contextUsage.maxTokens ?? null,
            };
          }
        }
      }
      if (Array.isArray(projection?.providerTurns) && projection.providerTurns.length > 0) {
        const sorted = [...projection.providerTurns].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
        for (const pt of sorted) {
          if (!pt?.id || st.seenTurns.has(pt.id)) continue;
          const startedAtMs = parseIsoMs(pt.startedAt, null);
          const completedAtMs = parseIsoMs(pt.completedAt, null);
          const turn = emptyTurn(pt.id, {
            model: pt.model || st.model,
            provider: st.provider,
            startedAtMs: startedAtMs ?? at,
          });
          turn.observedLive = false;
          turn.status = pt.status || 'completed';
          turn.completedAtMs = completedAtMs;
          turn.phase = TERMINAL_TURN_STATUSES.has(turn.status) ? 'done' : 'waiting';
          applyUsage(turn, pt);
          st.seenTurns.add(pt.id);
          if (turn.phase === 'done') {
            if (turn.outputTokens !== null) recordHistory(st, turn);
          } else {
            st.active = turn;
          }
        }
        if (!st.active && st.history.length > 0) {
          st.active = { ...st.history[0] };
        }
      }
    },

    onDelta(threadId, delta, at = Date.now()) {
      const st = getState(threadId);
      const ts = parseIsoMs(delta.occurredAt || delta.updatedAt, at);
      if (delta.target === 'message') {
        if (delta.mirrorItemId) st.ignoredMirrorIds.add(delta.mirrorItemId);
        const key = `msg:${delta.id}`;
        const prev = st.charLenById.get(key) ?? 0;
        const offset = typeof delta.offset === 'number' ? delta.offset : prev;
        const chunk = typeof delta.chunk === 'string' ? delta.chunk : '';
        const end = offset + chunk.length;
        if (end > prev) {
          const fresh = chunk.slice(Math.max(0, prev - offset));
          st.charLenById.set(key, end);
          addChunk(st, fresh, ts);
        }
        if (delta.done === true) pauseBurst(st, 'waiting');
      } else if (delta.target === 'turn-item') {
        if (st.ignoredMirrorIds.has(delta.id)) return;
        const itemType = st.turnItemTypes.get(delta.id);
        if (itemType && !TEXT_ITEM_TYPES.has(itemType)) return;
        const key = `item:${delta.id}`;
        const prev = st.charLenById.get(key) ?? 0;
        const offset = typeof delta.offset === 'number' ? delta.offset : prev;
        const chunk = typeof delta.chunk === 'string' ? delta.chunk : '';
        const end = offset + chunk.length;
        if (end > prev) {
          const fresh = chunk.slice(Math.max(0, prev - offset));
          st.charLenById.set(key, end);
          addChunk(st, fresh, ts);
        }
        if (delta.done === true) pauseBurst(st, 'waiting');
      }
    },

    onEvent(threadId, event, at = Date.now()) {
      const st = getState(threadId);
      const payload = event?.payload;
      if (!payload || typeof payload !== 'object') return;
      const ts = parseIsoMs(event.occurredAt, at);
      if (event.providerInstanceId) st.provider = event.providerInstanceId;

      if (event.type === 'provider-thread.created' || event.type === 'provider-thread.updated') {
        if (payload.contextUsage && typeof payload.contextUsage.usedTokens === 'number') {
          st.contextUsage = {
            usedTokens: payload.contextUsage.usedTokens,
            maxTokens: payload.contextUsage.maxTokens ?? null,
          };
        }
        return;
      }

      if (event.type === 'run.created' || event.type === 'run.updated') {
        if (payload.modelSelection?.model) st.model = payload.modelSelection.model;
        if (payload.providerInstanceId) st.provider = payload.providerInstanceId;
        if (payload.status === 'running' || payload.status === 'starting') {
          st.latestRunStartMs = parseIsoMs(payload.startedAt || payload.requestedAt, ts);
          if (!st.active || st.active.phase === 'done') {
            ensureActiveTurn(st, `run:${payload.id}`, st.latestRunStartMs, {
              model: st.model,
              provider: st.provider,
              startedAtMs: st.latestRunStartMs,
            });
          }
        } else if (TERMINAL_TURN_STATUSES.has(payload.status)) {
          st.latestRunStartMs = null;
          if (st.active && st.active.phase !== 'done') {
            finishTurn(st, st.active, payload.status, parseIsoMs(payload.completedAt, ts));
          }
        }
        return;
      }

      if (event.type === 'provider-turn.created' || event.type === 'provider-turn.updated') {
        if (payload.model) st.model = payload.model;
        const ptId = payload.id;
        if (!ptId) return;
        const startedAtMs = parseIsoMs(payload.startedAt, st.latestRunStartMs ?? ts);
        let turn = null;
        if (st.active && (st.active.id === ptId || st.active.id.startsWith('run:') || st.active.id.startsWith('live:'))) {
          turn = st.active;
          if (turn.id !== ptId) {
            turn.id = ptId;
            st.seenTurns.add(ptId);
          }
          if (startedAtMs < turn.startedAtMs && (turn.firstTokenAtMs === null || startedAtMs <= turn.firstTokenAtMs)) {
            turn.startedAtMs = startedAtMs;
          }
        } else if (!TERMINAL_TURN_STATUSES.has(payload.status)) {
          turn = ensureActiveTurn(st, ptId, startedAtMs, {
            model: payload.model || st.model,
            provider: st.provider,
            startedAtMs,
          });
        } else {
          // Late usage update for an already-recorded turn.
          const hist = st.history.find((h) => h.id === ptId);
          if (hist) {
            applyUsage(hist, payload);
            if (payload.completedAt) hist.completedAtMs = parseIsoMs(payload.completedAt, hist.completedAtMs);
            if (st.active && st.active.id === ptId) st.active = { ...hist };
            return;
          }
          turn = emptyTurn(ptId, {
            model: payload.model || st.model,
            provider: st.provider,
            startedAtMs,
          });
          turn.observedLive = false;
          st.active = turn;
        }
        if (payload.model) turn.model = payload.model;
        applyUsage(turn, payload);
        if (TERMINAL_TURN_STATUSES.has(payload.status)) {
          finishTurn(st, turn, payload.status, parseIsoMs(payload.completedAt, ts));
        }
        return;
      }

      if (event.type === 'message.updated') {
        if (payload.role !== 'assistant' || !payload.id) return;
        const key = `msg:${payload.id}`;
        const prev = st.charLenById.get(key) ?? 0;
        if (typeof payload.text === 'string' && payload.text.length > prev) {
          const fresh = payload.text.slice(prev);
          st.charLenById.set(key, payload.text.length);
          addChunk(st, fresh, parseIsoMs(payload.updatedAt, ts));
        }
        if (payload.streaming === false) pauseBurst(st, 'waiting');
        return;
      }

      if (event.type === 'turn-item.updated') {
        if (!payload.id) return;
        if (payload.type) st.turnItemTypes.set(payload.id, payload.type);
        if (NON_TEXT_PAUSE_TYPES.has(payload.type)) {
          pauseBurst(st, 'tool');
          return;
        }
        if (st.ignoredMirrorIds.has(payload.id)) return;
        if (TEXT_ITEM_TYPES.has(payload.type)) {
          const key = `item:${payload.id}`;
          const text = typeof payload.text === 'string' ? payload.text : payload.markdown;
          const prev = st.charLenById.get(key) ?? 0;
          if (typeof text === 'string' && text.length > prev) {
            const fresh = text.slice(prev);
            st.charLenById.set(key, text.length);
            addChunk(st, fresh, parseIsoMs(payload.updatedAt, ts));
          }
          if (payload.streaming === false) pauseBurst(st, 'waiting');
        }
      }
    },

    getView(threadId, { nowMs = Date.now(), mode = 'streaming' } = {}) {
      const st = threads.get(threadId);
      if (!st) return { current: null, history: [] };
      const withCtx = (turn) =>
        turn && turn.usedTokens === null && st.contextUsage
          ? { ...turn, usedTokens: st.contextUsage.usedTokens, maxTokens: st.contextUsage.maxTokens }
          : turn;
      const current = computeMetrics(withCtx(st.active), nowMs, mode, burstGapMs);
      const history = st.history.map((h) => ({
        id: h.id,
        ...computeMetrics(h, nowMs, mode, burstGapMs),
      }));
      return { current, history };
    },
  };
}
