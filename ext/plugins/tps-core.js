const NON_TEXT_PAUSE_TYPES = new Set([
  'command_execution',
  'dynamic_tool',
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
const ACTIVE_ITEM_STATUSES = new Set(['pending', 'running', 'waiting']);
const TERMINAL_ITEM_STATUSES = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
const DEFAULT_BURST_GAP_MS = 2500;
const MIN_LIVE_MS = 1000;
const MIN_LIVE_TOKENS = 15;
const MIN_LIVE_CHUNKS = 2;
const EMA_ALPHA = 0.28;
const EMA_INTERVAL_MS = 400;
const MAX_HISTORY_PER_THREAD = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractNativeConvId(ref) {
  if (!ref || ref.driver !== 'antigravity' || typeof ref.nativeId !== 'string') return null;
  const base = ref.nativeId.split(':')[0];
  return UUID_RE.test(base) ? base : null;
}

function aggregateNativeSteps(steps, turn) {
  if (!Array.isArray(steps) || steps.length === 0 || !turn || turn.startedAtMs === null) return null;
  const minMs = turn.startedAtMs - 1500;
  const maxMs = turn.completedAtMs !== null ? turn.completedAtMs + 1000 : Infinity;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let responseTokens = 0;
  let streamingSec = 0;
  let totalTtftSec = 0;
  let totalUncachedInput = 0;
  let totalCachedInput = 0;
  let latestCacheStep = null;
  let stepCount = 0;
  let first = null;
  let last = null;
  for (const s of steps) {
    if (!s || !(s.outputTokens > 0) || typeof s.streamingSec !== 'number' || s.streamingSec <= 0.05) continue;
    const startTs = s.createdAtMs ?? s.completedAtMs;
    if (startTs !== null && startTs !== undefined && (startTs < minMs || startTs > maxMs)) continue;
    if (!first) first = s;
    last = s;
    stepCount++;
    outputTokens += s.outputTokens;
    thinkingTokens += s.thinkingTokens || 0;
    responseTokens += s.responseTokens || 0;
    streamingSec += s.streamingSec;
    if (typeof s.ttftSec === 'number' && s.ttftSec >= 0) totalTtftSec += s.ttftSec;
    // Antigravity gen_metadata field 2 (inputTokens) is uncached-only; total input = uncached + cached.
    const stepUncached = typeof s.inputTokens === 'number' && s.inputTokens >= 0 ? s.inputTokens : 0;
    const stepCached = typeof s.cachedInputTokens === 'number' && s.cachedInputTokens >= 0 ? s.cachedInputTokens : 0;
    const stepTotal = stepUncached + stepCached;
    if (stepTotal > 0) {
      totalUncachedInput += stepUncached;
      totalCachedInput += stepCached;
      latestCacheStep = { total: stepTotal, cached: stepCached };
    }
  }
  if (stepCount === 0 || streamingSec <= 0.05) return null;
  const totalInputTokens = totalUncachedInput + totalCachedInput;
  const streamingTps = outputTokens / streamingSec;
  const overallDenom = totalTtftSec + streamingSec;
  const overallTps = overallDenom > 0.05 ? outputTokens / overallDenom : streamingTps;
  const latestStreamingTps = last.outputTokens / last.streamingSec;
  const latestOverallDenom = (last.ttftSec ?? 0) + last.streamingSec;
  const latestOverallTps = latestOverallDenom > 0.05 ? last.outputTokens / latestOverallDenom : latestStreamingTps;
  return {
    stepCount,
    outputTokens,
    thinkingTokens,
    responseTokens,
    totalInputTokens: totalInputTokens > 0 ? totalInputTokens : null,
    cachedInputTokens: totalInputTokens > 0 ? totalCachedInput : null,
    latestInputTokens: latestCacheStep ? latestCacheStep.total : null,
    latestCachedInputTokens: latestCacheStep ? latestCacheStep.cached : null,
    streamingSec,
    totalTtftSec,
    firstTtftSec: typeof first.ttftSec === 'number' ? first.ttftSec : null,
    streamingTps,
    overallTps,
    latestStreamingTps,
    latestOverallTps,
    latestOutputTokens: last.outputTokens,
    latestThinkingTokens: last.thinkingTokens || 0,
    latestTtftSec: typeof last.ttftSec === 'number' ? last.ttftSec : null,
    latestStreamingSec: last.streamingSec,
  };
}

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

function makeCacheStat(totalInput, cachedInput, { isFirstCall = false, scope = 'turn' } = {}) {
  if (typeof totalInput !== 'number' || typeof cachedInput !== 'number' || cachedInput < 0) return null;
  const total = Math.max(totalInput, cachedInput);
  if (!(total > 0)) return null;
  const cached = Math.min(cachedInput, total);
  const uncached = total - cached;
  const rate = cached / total;
  const pct = rate * 100;
  let level = 'good';
  if ((isFirstCall && cached === 0) || total < 12000) level = 'cold';
  else if (pct < 25 && uncached >= 20000) level = 'low';
  else if (pct < 50 && uncached >= 15000) level = 'warn';
  else if (pct >= 75) level = 'high';
  return { rate, total, cached, uncached, level, scope };
}

function tokenUsageSig(tu) {
  if (!tu || typeof tu !== 'object') return null;
  return `${tu.usedTokens ?? ''}|${tu.inputTokens ?? ''}|${tu.cachedInputTokens ?? ''}|${tu.outputTokens ?? ''}|${tu.reasoningOutputTokens ?? ''}`;
}

function emptyTurn(id, meta) {
  return {
    id,
    model: meta.model || null,
    provider: meta.provider || null,
    driver: meta.driver || null,
    status: 'running',
    startedAtMs: meta.startedAtMs,
    firstTokenAtMs: null,
    completedAtMs: null,
    burstStartMs: null,
    burstLastMs: null,
    liveStreamMs: 0,
    estimatedTokens: 0,
    postFirstTokens: 0,
    streamChunkCount: 0,
    smoothedLiveTps: null,
    lastEmaAtMs: 0,
    activeToolIds: new Set(),
    toolIntervals: new Map(),
    outputTokens: null,
    reasoningTokens: null,
    inputTokens: null,
    cachedInputTokens: null,
    lastStepInputTokens: null,
    lastStepCachedInputTokens: null,
    lastStepUsageSig: null,
    codexStepCount: 0,
    codexStepInputTokens: 0,
    codexStepCachedInputTokens: 0,
    codexStepOutputTokens: 0,
    codexStepReasoningTokens: 0,
    codexLastStepAtMs: null,
    usedTokens: null,
    maxTokens: null,
    hasTtuUsage: false,
    exact: false,
    observedLive: true,
    phase: 'waiting', // 'waiting' | 'streaming' | 'tool' | 'done'
  };
}

function cloneTurn(turn) {
  return {
    ...turn,
    activeToolIds: new Set(turn.activeToolIds),
    toolIntervals: new Map(
      [...turn.toolIntervals.entries()].map(([k, v]) => [k, { ...v }]),
    ),
  };
}

function flushBurst(turn) {
  if (turn.burstStartMs !== null && turn.burstLastMs !== null) {
    turn.liveStreamMs += Math.max(0, turn.burstLastMs - turn.burstStartMs);
  }
  turn.burstStartMs = null;
  turn.burstLastMs = null;
}

export function computeToolWaitMs(toolIntervals, clampStart, clampEnd) {
  if (!toolIntervals || toolIntervals.size === 0 || clampEnd <= clampStart) return 0;
  const spans = [];
  for (const { startMs, endMs } of toolIntervals.values()) {
    const s = Math.max(clampStart, startMs);
    const e = Math.min(clampEnd, endMs ?? clampEnd);
    if (e > s) spans.push([s, e]);
  }
  if (spans.length === 0) return 0;
  spans.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [curS, curE] = spans[0];
  for (let i = 1; i < spans.length; i++) {
    const [s, e] = spans[i];
    if (s <= curE) {
      if (e > curE) curE = e;
    } else {
      total += curE - curS;
      curS = s;
      curE = e;
    }
  }
  return total + (curE - curS);
}

export function computeMetrics(turn, nowMs = Date.now(), mode = 'streaming', native = null, { isFirstTurn = false } = {}) {
  if (!turn) return null;
  const endMs = turn.completedAtMs ?? nowMs;
  const wallMs = turn.startedAtMs !== null ? Math.max(0, endMs - turn.startedAtMs) : 0;
  const toolWaitMs =
    turn.startedAtMs !== null ? computeToolWaitMs(turn.toolIntervals, turn.startedAtMs, endMs) : 0;
  const activeGenMs = Math.max(0, wallMs - toolWaitMs);
  const ttftMs =
    turn.observedLive && turn.firstTokenAtMs !== null && turn.startedAtMs !== null
      ? Math.max(0, turn.firstTokenAtMs - turn.startedAtMs)
      : null;

  const wallSec = turn.startedAtMs !== null ? wallMs / 1000 : null;
  const toolWaitSec = toolWaitMs / 1000;
  const activeGenSec = activeGenMs / 1000;
  const ttftSec = ttftMs !== null ? ttftMs / 1000 : null;

  const hasExact = turn.exact && typeof turn.outputTokens === 'number' && turn.outputTokens > 0;
  const hasFinalTtu = turn.exact || (turn.phase === 'done' && turn.hasTtuUsage);
  const codexStepCount = !native ? turn.codexStepCount : 0;
  const hasCodexSteps =
    !hasFinalTtu &&
    !native &&
    codexStepCount > 0 &&
    turn.codexStepOutputTokens > 0 &&
    turn.codexLastStepAtMs !== null &&
    turn.startedAtMs !== null;
  let codexStepActiveSec = 0;
  if (hasCodexSteps) {
    const stepEndMs = Math.max(turn.startedAtMs, turn.codexLastStepAtMs);
    const stepToolWaitMs = computeToolWaitMs(turn.toolIntervals, turn.startedAtMs, stepEndMs);
    codexStepActiveSec = Math.max(0, stepEndMs - turn.startedAtMs - stepToolWaitMs) / 1000;
  }
  const liveStreamSec =
    (turn.liveStreamMs +
      (turn.burstStartMs !== null && turn.burstLastMs !== null
        ? Math.max(0, turn.burstLastMs - turn.burstStartMs)
        : 0)) /
    1000;

  let streamingTps = null;
  let overallTps = null;
  let estimated = true;

  if (native) {
    streamingTps = native.streamingTps;
    overallTps = native.overallTps;
    estimated = false;
  } else if (hasExact && activeGenSec >= 0.1) {
    overallTps = turn.outputTokens / activeGenSec;
    if (ttftSec !== null && activeGenSec > ttftSec + 0.2) {
      streamingTps = turn.outputTokens / (activeGenSec - ttftSec);
    } else {
      streamingTps = overallTps;
    }
    estimated = false;
  } else if (hasCodexSteps && codexStepActiveSec >= 0.1) {
    overallTps = turn.codexStepOutputTokens / codexStepActiveSec;
    if (ttftSec !== null && codexStepActiveSec > ttftSec + 0.2) {
      streamingTps = turn.codexStepOutputTokens / (codexStepActiveSec - ttftSec);
    } else {
      streamingTps = overallTps;
    }
    estimated = true;
  } else if (turn.smoothedLiveTps !== null) {
    streamingTps = turn.smoothedLiveTps;
    const denom = ttftSec !== null ? ttftSec + Math.max(liveStreamSec, 0.1) : Math.max(liveStreamSec, 0.1);
    overallTps = turn.estimatedTokens / denom;
    estimated = true;
  }

  const primaryTps = mode === 'overall' ? overallTps : streamingTps;
  const hasExactInput = hasFinalTtu && typeof turn.inputTokens === 'number' && typeof turn.cachedInputTokens === 'number';
  const useNativeInput = !hasExactInput && Boolean(native && native.totalInputTokens !== null);
  const useCodexInput = !hasExactInput && !useNativeInput && codexStepCount > 0 && turn.codexStepInputTokens > 0;
  const inputTokens = useNativeInput ? native.totalInputTokens : useCodexInput ? turn.codexStepInputTokens : turn.inputTokens;
  const cachedInputTokens = useNativeInput ? native.cachedInputTokens : useCodexInput ? turn.codexStepCachedInputTokens : turn.cachedInputTokens;
  const turnCache = makeCacheStat(inputTokens, cachedInputTokens, { isFirstCall: isFirstTurn, scope: 'turn' });
  const isFirstStep = isFirstTurn && !(native && native.stepCount > 1) && codexStepCount <= 1;
  const latestCache =
    native && native.latestInputTokens !== null
      ? makeCacheStat(native.latestInputTokens, native.latestCachedInputTokens, { isFirstCall: isFirstStep, scope: 'step' })
      : turn.lastStepInputTokens !== null && turn.lastStepCachedInputTokens !== null
        ? makeCacheStat(turn.lastStepInputTokens, turn.lastStepCachedInputTokens, { isFirstCall: isFirstStep, scope: 'step' })
        : turnCache;
  const cacheHitRate = turnCache ? turnCache.rate : null;
  const contextPct =
    typeof turn.usedTokens === 'number' && typeof turn.maxTokens === 'number' && turn.maxTokens > 0
      ? Math.min(100, (turn.usedTokens / turn.maxTokens) * 100)
      : null;

  const effectiveTtftSec = native && native.firstTtftSec !== null ? native.firstTtftSec : ttftSec;

  return {
    tps: primaryTps,
    streamingTps,
    overallTps,
    estimated,
    observedLive: turn.observedLive,
    hasFirstOutput: turn.firstTokenAtMs !== null || turn.estimatedTokens > 0 || Boolean(native) || codexStepCount > 0,
    phase: turn.phase,
    status: turn.status,
    ttftSec: effectiveTtftSec,
    streamingSec: native
      ? native.streamingSec
      : hasExact
        ? ttftSec !== null && activeGenSec > ttftSec + 0.2
          ? activeGenSec - ttftSec
          : activeGenSec
        : hasCodexSteps
          ? codexStepActiveSec
          : liveStreamSec,
    activeGenSec,
    toolWaitSec,
    wallSec,
    outputTokens: hasFinalTtu && turn.outputTokens !== null
      ? turn.outputTokens
      : native
        ? native.outputTokens
        : codexStepCount > 0
          ? turn.codexStepOutputTokens
          : Math.round(turn.estimatedTokens),
    reasoningTokens: hasFinalTtu && turn.reasoningTokens !== null
      ? turn.reasoningTokens
      : native
        ? native.thinkingTokens
        : codexStepCount > 0
          ? turn.codexStepReasoningTokens
          : turn.reasoningTokens,
    responseTokens: native ? native.responseTokens : null,
    nativeStepCount: native ? native.stepCount : 0,
    codexStepCount,
    latestStepTps: native ? (mode === 'overall' ? native.latestOverallTps : native.latestStreamingTps) : null,
    latestStepOutputTokens: native ? native.latestOutputTokens : null,
    latestStepTtftSec: native ? native.latestTtftSec : null,
    inputTokens,
    cachedInputTokens,
    usedTokens: turn.usedTokens,
    maxTokens: turn.maxTokens,
    cacheHitRate,
    cache: turnCache,
    latestCache,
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
        sessionTurnUsage: new Map(), // providerTurnId -> { total, cached }
        hasMoreHistory: false,
        charLenById: new Map(),
        ignoredMirrorIds: new Set(),
        turnItemTypes: new Map(),
        model: null,
        provider: null,
        latestRunStartMs: null,
        contextUsage: null,
        nativeConversationId: null,
        nativeSteps: [],
        driverByProviderThreadId: new Map(), // providerThreadId -> driver
        toolsByTurnId: new Map(), // providerTurnId -> Map<itemId, { startMs, endMs }>
      };
      threads.set(threadId, st);
    }
    return st;
  }

  function recordHistory(st, turn) {
    const snap = cloneTurn(turn);
    const idx = st.history.findIndex((t) => t.id === turn.id);
    if (idx !== -1) st.history[idx] = snap;
    else st.history.unshift(snap);
    if (st.history.length > MAX_HISTORY_PER_THREAD) {
      st.history.length = MAX_HISTORY_PER_THREAD;
    }
  }

  function resolveTurnDriver(st, pt, eventDriver = null, fallback = null) {
    return (
      pt?.nativeTurnRef?.driver ||
      pt?.nativeThreadRef?.driver ||
      eventDriver ||
      (pt?.providerThreadId ? st.driverByProviderThreadId.get(pt.providerThreadId) : null) ||
      fallback ||
      null
    );
  }

  function recordSessionUsage(st, turn) {
    if (!turn || !turn.id || turn.id.startsWith('live:') || turn.id.startsWith('run:')) return;
    if (!turn.exact && turn.phase !== 'done') return;
    const useCodex = !turn.hasTtuUsage && turn.codexStepCount > 0 && turn.codexStepInputTokens > 0;
    const rawIn = useCodex ? turn.codexStepInputTokens : turn.inputTokens;
    const rawCached = useCodex ? turn.codexStepCachedInputTokens : turn.cachedInputTokens;
    if (typeof rawIn !== 'number' || typeof rawCached !== 'number') return;
    const total = Math.max(rawIn, rawCached);
    if (!(total > 0) || rawCached < 0) return;
    st.sessionTurnUsage.set(turn.id, { total, cached: Math.min(rawCached, total) });
  }

  function applyUsage(turn, pt, { live = false, eventTs = null, isTerminal = false } = {}) {
    const ttu = pt.turnTokenUsage;
    const tu = pt.tokenUsage;
    const hasTtuInput = typeof ttu?.inputTokens === 'number';
    const hasTtuOutput = typeof ttu?.outputTokens === 'number';
    if (ttu && typeof ttu === 'object') {
      if (hasTtuInput || hasTtuOutput) turn.hasTtuUsage = true;
      if (hasTtuInput) turn.inputTokens = ttu.inputTokens;
      if (hasTtuOutput) turn.outputTokens = ttu.outputTokens;
      if (typeof ttu.cachedInputTokens === 'number') turn.cachedInputTokens = ttu.cachedInputTokens;
      if (typeof ttu.reasoningTokens === 'number') turn.reasoningTokens = ttu.reasoningTokens;
      if (ttu.usageStatus === 'complete' && hasTtuOutput) turn.exact = true;
    }
    if (tu && typeof tu === 'object') {
      if (turn.driver === 'codex') {
        const sig = tokenUsageSig(tu);
        const hasStepData =
          (typeof tu.outputTokens === 'number' && tu.outputTokens > 0) ||
          (typeof tu.inputTokens === 'number' && tu.inputTokens > 0);
        if (
          live &&
          !isTerminal &&
          !turn.exact &&
          !hasTtuInput &&
          !hasTtuOutput &&
          turn.observedLive &&
          hasStepData &&
          sig !== null &&
          sig !== turn.lastStepUsageSig
        ) {
          // Codex tokenUsage.inputTokens includes cachedInputTokens; outputTokens includes reasoningOutputTokens.
          const stepCached = typeof tu.cachedInputTokens === 'number' && tu.cachedInputTokens > 0 ? tu.cachedInputTokens : 0;
          const stepIn = typeof tu.inputTokens === 'number' && tu.inputTokens > 0 ? Math.max(tu.inputTokens, stepCached) : stepCached;
          const stepOut = typeof tu.outputTokens === 'number' && tu.outputTokens > 0 ? tu.outputTokens : 0;
          const stepReason = typeof tu.reasoningOutputTokens === 'number' && tu.reasoningOutputTokens > 0 ? tu.reasoningOutputTokens : 0;
          turn.codexStepCount += 1;
          turn.codexStepInputTokens += stepIn;
          turn.codexStepCachedInputTokens += stepCached;
          turn.codexStepOutputTokens += stepOut;
          turn.codexStepReasoningTokens += stepReason;
          const stepAtMs = parseIsoMs(tu.updatedAt, eventTs);
          if (stepAtMs !== null) {
            turn.codexLastStepAtMs = turn.codexLastStepAtMs !== null ? Math.max(turn.codexLastStepAtMs, stepAtMs) : stepAtMs;
          }
        }
        if (sig !== null) turn.lastStepUsageSig = sig;
      }
      if (typeof tu.outputTokens === 'number' && !turn.exact && !hasTtuOutput) turn.outputTokens = tu.outputTokens;
      if (typeof tu.inputTokens === 'number' && typeof tu.cachedInputTokens === 'number') {
        turn.lastStepInputTokens = tu.inputTokens;
        turn.lastStepCachedInputTokens = tu.cachedInputTokens;
        if (!turn.exact && !hasTtuInput) {
          turn.inputTokens = tu.inputTokens;
          turn.cachedInputTokens = tu.cachedInputTokens;
        }
      } else {
        if (typeof tu.inputTokens === 'number' && turn.inputTokens === null) turn.inputTokens = tu.inputTokens;
        if (typeof tu.cachedInputTokens === 'number' && turn.cachedInputTokens === null) {
          turn.cachedInputTokens = tu.cachedInputTokens;
        }
      }
      if (typeof tu.reasoningOutputTokens === 'number' && turn.reasoningTokens === null) {
        turn.reasoningTokens = tu.reasoningOutputTokens;
      }
      if (typeof tu.usedTokens === 'number') turn.usedTokens = tu.usedTokens;
      if (typeof tu.maxTokens === 'number') turn.maxTokens = tu.maxTokens;
    }
  }

  function updateToolInterval(turn, item, ts) {
    const prev = turn.toolIntervals.get(item.id);
    const startMs = parseIsoMs(item.startedAt, prev?.startMs ?? ts);
    if (ACTIVE_ITEM_STATUSES.has(item.status)) {
      turn.activeToolIds.add(item.id);
      turn.toolIntervals.set(item.id, { startMs, endMs: null });
      flushBurst(turn);
      turn.phase = 'tool';
    } else if (TERMINAL_ITEM_STATUSES.has(item.status)) {
      turn.activeToolIds.delete(item.id);
      const endMs = parseIsoMs(item.completedAt || item.updatedAt, ts);
      turn.toolIntervals.set(item.id, { startMs, endMs: Math.max(startMs, endMs) });
      if (turn.activeToolIds.size === 0 && turn.phase === 'tool') {
        turn.phase = 'waiting';
      }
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
      // A chunk arrived without seeing run/provider-turn start (e.g. mid-turn resume);
      // never treat it as observedLive or mark it as TTFT.
      const synthetic = ensureActiveTurn(st, `live:${ts}`, ts, { startedAtMs: ts });
      synthetic.observedLive = false;
    }
    const turn = st.active;
    const tok = estimateTokens(text);
    if (turn.observedLive && turn.firstTokenAtMs === null && turn.toolIntervals.size === 0 && turn.codexStepCount === 0) {
      turn.firstTokenAtMs = ts;
    }
    turn.estimatedTokens += tok;

    const continuingBurst =
      turn.burstStartMs !== null &&
      turn.burstLastMs !== null &&
      turn.phase === 'streaming' &&
      ts - turn.burstLastMs <= burstGapMs;

    if (continuingBurst) {
      turn.burstLastMs = Math.max(turn.burstLastMs, ts);
      turn.postFirstTokens += tok;
      turn.streamChunkCount++;
    } else {
      // Exclude the first batched chunk of each burst from the speed numerator;
      // its generation happened before this burst timestamp.
      flushBurst(turn);
      turn.burstStartMs = ts;
      turn.burstLastMs = ts;
    }
    turn.phase = 'streaming';

    const liveMs = turn.liveStreamMs + Math.max(0, turn.burstLastMs - turn.burstStartMs);
    if (
      turn.activeToolIds.size === 0 &&
      liveMs >= MIN_LIVE_MS &&
      turn.postFirstTokens >= MIN_LIVE_TOKENS &&
      turn.streamChunkCount >= MIN_LIVE_CHUNKS &&
      (turn.smoothedLiveTps === null || ts - turn.lastEmaAtMs >= EMA_INTERVAL_MS)
    ) {
      const raw = turn.postFirstTokens / (liveMs / 1000);
      turn.smoothedLiveTps =
        turn.smoothedLiveTps === null
          ? raw
          : turn.smoothedLiveTps * (1 - EMA_ALPHA) + raw * EMA_ALPHA;
      turn.lastEmaAtMs = ts;
    }
  }

  function finishTurn(st, turn, status, ts) {
    flushBurst(turn);
    for (const id of turn.activeToolIds) {
      const span = turn.toolIntervals.get(id);
      if (span && span.endMs === null) span.endMs = Math.max(span.startMs, ts);
    }
    turn.activeToolIds.clear();
    turn.status = status;
    turn.phase = 'done';
    if (turn.completedAtMs === null || ts > turn.completedAtMs) {
      turn.completedAtMs = ts;
    }
    if (turn.outputTokens !== null || turn.smoothedLiveTps !== null) {
      recordHistory(st, turn);
    }
  }

  return {
    onSnapshot(threadId, projection, at = Date.now(), { hasMoreHistory = false } = {}) {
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
      const toolsByTurnId = new Map();
      const earliestItemByTurnId = new Map();
      if (Array.isArray(projection?.turnItems)) {
        for (const item of projection.turnItems) {
          if (!item?.id) continue;
          if (item.type) st.turnItemTypes.set(item.id, item.type);
          if (typeof item.text === 'string') st.charLenById.set(`item:${item.id}`, item.text.length);
          if (typeof item.markdown === 'string') st.charLenById.set(`item:${item.id}`, item.markdown.length);
          if (item.providerTurnId) {
            const sMs = parseIsoMs(item.startedAt, null);
            if (sMs !== null && (NON_TEXT_PAUSE_TYPES.has(item.type) || TEXT_ITEM_TYPES.has(item.type) || item.type === 'assistant_message')) {
              const prev = earliestItemByTurnId.get(item.providerTurnId);
              if (!prev || sMs < prev.startMs) earliestItemByTurnId.set(item.providerTurnId, { type: item.type, startMs: sMs });
            }
            if (NON_TEXT_PAUSE_TYPES.has(item.type)) {
              let list = toolsByTurnId.get(item.providerTurnId);
              if (!list) {
                list = [];
                toolsByTurnId.set(item.providerTurnId, list);
              }
              list.push(item);
            }
          }
        }
      }
      if (Array.isArray(projection?.providerThreads)) {
        for (const pt of projection.providerThreads) {
          if (pt?.id) {
            const drv = pt.driver || pt.nativeThreadRef?.driver;
            if (drv) st.driverByProviderThreadId.set(pt.id, drv);
          }
          const convId = extractNativeConvId(pt?.nativeThreadRef);
          if (convId) st.nativeConversationId = convId;
          if (pt?.contextUsage && typeof pt.contextUsage.usedTokens === 'number') {
            st.contextUsage = {
              usedTokens: pt.contextUsage.usedTokens,
              maxTokens: pt.contextUsage.maxTokens ?? null,
            };
          }
        }
      }
      if (Array.isArray(projection?.providerTurns) && projection.providerTurns.length > 0) {
        st.hasMoreHistory = Boolean(hasMoreHistory);
        const sorted = [...projection.providerTurns].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
        for (const pt of sorted) {
          if (!pt?.id) continue;
          const convId = extractNativeConvId(pt.nativeTurnRef);
          if (convId) st.nativeConversationId = convId;
          const startedAtMs = parseIsoMs(pt.startedAt, null);
          const completedAtMs = parseIsoMs(pt.completedAt, null);
          const isTerminal = TERMINAL_ITEM_STATUSES.has(pt.status || 'completed');

          // If we had already started tracking this turn (or a synthetic live:/run: turn), merge tool intervals.
          const existing =
            st.active && (st.active.id === pt.id || (!isTerminal && (st.active.id.startsWith('live:') || st.active.id.startsWith('run:'))))
              ? st.active
              : st.history.find((h) => h.id === pt.id) || null;
          if (existing) {
            if (existing.id !== pt.id) {
              existing.id = pt.id;
              st.seenTurns.add(pt.id);
            }
            if (startedAtMs !== null && startedAtMs < existing.startedAtMs - 2000) {
              existing.startedAtMs = startedAtMs;
              existing.observedLive = false;
              existing.firstTokenAtMs = null;
            }
            for (const item of toolsByTurnId.get(pt.id) || []) {
              if (!existing.toolIntervals.has(item.id) || TERMINAL_ITEM_STATUSES.has(item.status)) {
                updateToolInterval(existing, item, startedAtMs ?? at);
              }
            }
            const driver = resolveTurnDriver(st, pt, null, existing.driver);
            if (driver) existing.driver = driver;
            applyUsage(existing, pt, { live: false, isTerminal });
            if (isTerminal) {
              existing.activeToolIds.clear();
              existing.phase = 'done';
              if (completedAtMs !== null) existing.completedAtMs = completedAtMs;
              if (existing.outputTokens !== null) recordHistory(st, existing);
            }
            recordSessionUsage(st, existing);
            continue;
          }

          if (st.seenTurns.has(pt.id)) continue;
          const turn = emptyTurn(pt.id, {
            model: pt.model || st.model,
            provider: st.provider,
            driver: resolveTurnDriver(st, pt),
            startedAtMs: startedAtMs ?? at,
          });
          turn.observedLive = false;
          turn.status = pt.status || 'completed';
          turn.completedAtMs = completedAtMs;
          turn.phase = isTerminal ? 'done' : 'waiting';
          for (const item of toolsByTurnId.get(pt.id) || []) {
            updateToolInterval(turn, item, startedAtMs ?? at);
          }
          if (!hasMoreHistory && startedAtMs !== null) {
            const first = earliestItemByTurnId.get(pt.id);
            const hasReasoningTokens = (pt.turnTokenUsage?.reasoningTokens || 0) > 0;
            const validFirst =
              first &&
              first.startMs >= startedAtMs &&
              (TEXT_ITEM_TYPES.has(first.type) || (first.type === 'assistant_message' && isTerminal && !hasReasoningTokens));
            if (validFirst) {
              turn.firstTokenAtMs = first.startMs;
              turn.observedLive = true;
            }
          }
          if (isTerminal) {
            turn.activeToolIds.clear();
            turn.phase = 'done';
          }
          applyUsage(turn, pt, { live: false, isTerminal });
          recordSessionUsage(st, turn);
          st.seenTurns.add(pt.id);
          if (turn.phase === 'done') {
            if (turn.outputTokens !== null) recordHistory(st, turn);
          } else {
            st.active = turn;
          }
        }
        const staleSynthetic =
          st.active &&
          (st.active.id.startsWith('live:') || st.active.id.startsWith('run:')) &&
          st.history[0]?.completedAtMs != null &&
          st.active.startedAtMs <= st.history[0].completedAtMs;
        if ((!st.active || staleSynthetic) && st.history.length > 0) {
          st.active = cloneTurn(st.history[0]);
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
          st.charLenById.set(key, end);
          addChunk(st, chunk.slice(Math.max(0, prev - offset)), ts);
        }
        if (delta.done === true && st.active && st.active.phase === 'streaming') {
          flushBurst(st.active);
          st.active.phase = 'waiting';
        }
      } else if (delta.target === 'turn-item') {
        if (st.ignoredMirrorIds.has(delta.id)) return;
        const itemType = st.turnItemTypes.get(delta.id);
        if (!TEXT_ITEM_TYPES.has(itemType)) return;
        const key = `item:${delta.id}`;
        const prev = st.charLenById.get(key) ?? 0;
        const offset = typeof delta.offset === 'number' ? delta.offset : prev;
        const chunk = typeof delta.chunk === 'string' ? delta.chunk : '';
        const end = offset + chunk.length;
        if (end > prev) {
          st.charLenById.set(key, end);
          addChunk(st, chunk.slice(Math.max(0, prev - offset)), ts);
        }
        if (delta.done === true && st.active && st.active.phase === 'streaming') {
          flushBurst(st.active);
          st.active.phase = 'waiting';
        }
      }
    },

    onEvent(threadId, event, at = Date.now()) {
      const st = getState(threadId);
      const payload = event?.payload;
      if (!payload || typeof payload !== 'object') return;
      const ts = parseIsoMs(event.occurredAt, at);
      if (event.providerInstanceId) st.provider = event.providerInstanceId;

      if (event.type === 'provider-thread.created' || event.type === 'provider-thread.updated') {
        if (payload.id) {
          const drv = payload.driver || payload.nativeThreadRef?.driver;
          if (drv) st.driverByProviderThreadId.set(payload.id, drv);
        }
        const convId = extractNativeConvId(payload.nativeThreadRef);
        if (convId) st.nativeConversationId = convId;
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
            const turn = ensureActiveTurn(st, `run:${payload.id}`, st.latestRunStartMs, {
              model: st.model,
              provider: st.provider,
              startedAtMs: st.latestRunStartMs,
            });
            if (ts - st.latestRunStartMs > 2000) turn.observedLive = false;
          }
        } else if (TERMINAL_ITEM_STATUSES.has(payload.status)) {
          st.latestRunStartMs = null;
          if (st.active && st.active.phase !== 'done') {
            finishTurn(st, st.active, payload.status, parseIsoMs(payload.completedAt, ts));
          }
        }
        return;
      }

      if (event.type === 'provider-turn.created' || event.type === 'provider-turn.updated') {
        const convId = extractNativeConvId(payload.nativeTurnRef);
        if (convId) st.nativeConversationId = convId;
        if (payload.model) st.model = payload.model;
        const ptId = payload.id;
        if (!ptId) return;
        const startedAtMs = parseIsoMs(payload.startedAt, st.latestRunStartMs ?? ts);
        let turn = null;
        if (st.active && (st.active.id === ptId || st.active.id.startsWith('run:') || st.active.id.startsWith('live:'))) {
          turn = st.active;
          const wasSynthetic = turn.id !== ptId;
          if (wasSynthetic) {
            turn.id = ptId;
            st.seenTurns.add(ptId);
          }
          if (startedAtMs < turn.startedAtMs - 2000) {
            turn.startedAtMs = startedAtMs;
            turn.observedLive = false;
            turn.firstTokenAtMs = null;
          } else if (startedAtMs < turn.startedAtMs && (turn.firstTokenAtMs === null || startedAtMs <= turn.firstTokenAtMs)) {
            turn.startedAtMs = startedAtMs;
          }
        } else if (!TERMINAL_ITEM_STATUSES.has(payload.status)) {
          turn = ensureActiveTurn(st, ptId, startedAtMs, {
            model: payload.model || st.model,
            provider: st.provider,
            startedAtMs,
          });
          if (ts - startedAtMs > 2000) turn.observedLive = false;
        } else {
          const hist = st.history.find((h) => h.id === ptId);
          if (hist) {
            const driver = resolveTurnDriver(st, payload, event.driver, hist.driver);
            if (driver) hist.driver = driver;
            applyUsage(hist, payload, { live: true, eventTs: ts, isTerminal: true });
            recordSessionUsage(st, hist);
            if (payload.completedAt) hist.completedAtMs = parseIsoMs(payload.completedAt, hist.completedAtMs);
            if (st.active && st.active.id === ptId) st.active = cloneTurn(hist);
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
        const driver = resolveTurnDriver(st, payload, event.driver, turn.driver);
        if (driver) turn.driver = driver;
        const bufferedTools = st.toolsByTurnId.get(ptId);
        if (bufferedTools) {
          for (const [id, span] of bufferedTools.entries()) {
            if (!turn.toolIntervals.has(id) || span.endMs !== null) {
              turn.toolIntervals.set(id, { ...span });
            }
          }
          st.toolsByTurnId.delete(ptId);
        }
        const isTerminal = TERMINAL_ITEM_STATUSES.has(payload.status);
        applyUsage(turn, payload, { live: true, eventTs: ts, isTerminal });
        if (isTerminal) {
          finishTurn(st, turn, payload.status, parseIsoMs(payload.completedAt, ts));
        }
        recordSessionUsage(st, turn);
        return;
      }

      if (event.type === 'message.updated') {
        if (payload.role !== 'assistant' || !payload.id) return;
        const key = `msg:${payload.id}`;
        const prev = st.charLenById.get(key) ?? 0;
        if (typeof payload.text === 'string' && payload.text.length > prev) {
          st.charLenById.set(key, payload.text.length);
          addChunk(st, payload.text.slice(prev), parseIsoMs(payload.updatedAt, ts));
        }
        if (payload.streaming === false && st.active && st.active.phase === 'streaming') {
          flushBurst(st.active);
          st.active.phase = 'waiting';
        }
        return;
      }

      if (event.type === 'turn-item.updated') {
        if (!payload.id) return;
        if (payload.type) st.turnItemTypes.set(payload.id, payload.type);
        if (NON_TEXT_PAUSE_TYPES.has(payload.type)) {
          if (st.active && st.active.phase !== 'done') {
            updateToolInterval(st.active, payload, ts);
          } else if (payload.providerTurnId) {
            let map = st.toolsByTurnId.get(payload.providerTurnId);
            if (!map) {
              map = new Map();
              st.toolsByTurnId.set(payload.providerTurnId, map);
            }
            const prev = map.get(payload.id);
            const startMs = parseIsoMs(payload.startedAt, prev?.startMs ?? ts);
            const endMs = TERMINAL_ITEM_STATUSES.has(payload.status)
              ? parseIsoMs(payload.completedAt || payload.updatedAt, ts)
              : null;
            map.set(payload.id, { startMs, endMs: endMs !== null ? Math.max(startMs, endMs) : null });
          }
          return;
        }
        if (st.ignoredMirrorIds.has(payload.id)) return;
        if (TEXT_ITEM_TYPES.has(payload.type)) {
          const key = `item:${payload.id}`;
          const text = typeof payload.text === 'string' ? payload.text : payload.markdown;
          const prev = st.charLenById.get(key) ?? 0;
          if (typeof text === 'string' && text.length > prev) {
            st.charLenById.set(key, text.length);
            addChunk(st, text.slice(prev), parseIsoMs(payload.updatedAt, ts));
          }
          if (payload.streaming === false && st.active && st.active.phase === 'streaming') {
            flushBurst(st.active);
            st.active.phase = 'waiting';
          }
        }
      }
    },

    setNativeSteps(threadId, steps) {
      if (!Array.isArray(steps)) return;
      const st = getState(threadId);
      st.nativeSteps = steps;
    },

    getHelperTarget(threadId) {
      const st = threads.get(threadId);
      if (!st || !st.nativeConversationId) return null;
      const starts = [];
      if (st.active?.startedAtMs != null) starts.push(st.active.startedAtMs);
      for (const h of st.history) {
        if (h.startedAtMs != null) starts.push(h.startedAtMs);
      }
      const sinceMs = starts.length > 0 ? Math.min(...starts) : Date.now() - 3600000;
      return {
        nativeConversationId: st.nativeConversationId,
        sinceMs,
        isRunning: Boolean(st.active && st.active.phase !== 'done'),
      };
    },

    getView(threadId, { nowMs = Date.now(), mode = 'streaming', useNative = true } = {}) {
      const st = threads.get(threadId);
      if (!st) return { current: null, history: [], display: null, sessionCache: null };
      const withCtx = (turn) =>
        turn && turn.usedTokens === null && st.contextUsage
          ? { ...turn, usedTokens: st.contextUsage.usedTokens, maxTokens: st.contextUsage.maxTokens }
          : turn;
      const curNative = useNative ? aggregateNativeSteps(st.nativeSteps, st.active) : null;
      const activeId = st.active?.id;
      const isFirstTurn =
        !st.hasMoreHistory &&
        (st.sessionTurnUsage.size === 0 || (st.sessionTurnUsage.size === 1 && activeId != null && st.sessionTurnUsage.has(activeId)));
      const current = computeMetrics(withCtx(st.active), nowMs, mode, curNative, { isFirstTurn });
      const history = st.history.map((h) => ({
        id: h.id,
        ...computeMetrics(h, nowMs, mode, useNative ? aggregateNativeSteps(st.nativeSteps, h) : null),
      }));

      let sessTotal = 0;
      let sessCached = 0;
      let sessTurns = 0;
      const activeRunning = Boolean(st.active && st.active.phase !== 'done');
      for (const [id, u] of st.sessionTurnUsage.entries()) {
        if (activeRunning && id === activeId) continue;
        sessTotal += u.total;
        sessCached += u.cached;
        sessTurns++;
      }
      if (
        current &&
        (activeRunning || (activeId != null && !st.sessionTurnUsage.has(activeId))) &&
        current.cache
      ) {
        sessTotal += current.cache.total;
        sessCached += current.cache.cached;
        sessTurns++;
      }
      const baseSessionCache = makeCacheStat(sessTotal, sessCached, {
        isFirstCall: sessTurns === 1 && !st.hasMoreHistory,
        scope: 'session',
      });
      const sessionCache = baseSessionCache
        ? { ...baseSessionCache, turnCount: sessTurns, partial: st.hasMoreHistory }
        : null;

      let display = null;
      if (current && current.tps !== null) {
        display = { tps: current.tps, estimated: current.estimated, holdingPrev: false };
      } else {
        const prev = history.find((h) => h.tps !== null);
        if (prev) {
          display = { tps: prev.tps, estimated: prev.estimated, holdingPrev: true };
        }
      }
      return { current, history, display, sessionCache };
    },
  };
}
