import { createTpsTracker } from './tps-core.js';

function fmtTps(v, estimated, digits = 1) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-- tok/s';
  return `${estimated ? '~' : ''}${digits === 0 ? Math.round(v) : v.toFixed(digits)} tok/s`;
}

function fmtSec(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '--';
  return `${v.toFixed(v >= 10 ? 1 : 2)}s`;
}

function fmtInt(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '--';
  return Math.round(v).toLocaleString();
}

function fmtPct(v, digits = 0) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '--%';
  return `${(v * 100).toFixed(digits)}%`;
}

const CACHE_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/></svg>';

const CACHE_LEVEL_META = {
  high: { label: '高命中', badge: 'ok' },
  good: { label: '正常', badge: 'ok' },
  cold: { label: '冷启动', badge: '' },
  warn: { label: '偏低', badge: 'warn', tone: 'tone-warn' },
  low: { label: '低命中', badge: 'danger', tone: 'tone-danger' },
};

export const tpsMeterPlugin = {
  id: 'tps-meter',
  name: '实时 TPS 监控',
  description: '在悬浮条展示当前会话的输出速度、首字耗时（TTFT）与 Token 统计，支持 Antigravity、Codex 等所有模型。',
  defaultEnabled: true,
  settingsSchema: [
    {
      key: 'mode',
      label: '速度统计方式',
      hint: '均自动排除工具执行时间',
      type: 'select',
      default: 'streaming',
      options: [
        { value: 'streaming', label: '纯生成速度（不含首字等待）' },
        { value: 'overall', label: '综合速度（含首字等待）' },
      ],
    },
    {
      key: 'showTtft',
      label: '浮条显示首字耗时 (TTFT)',
      type: 'boolean',
      default: true,
    },
    {
      key: 'showCache',
      label: '浮条显示缓存命中率',
      hint: '显示最新一步命中率，缓存骤降时变色提醒',
      type: 'boolean',
      default: true,
    },
    {
      key: 'showContext',
      label: '浮条显示上下文占比',
      type: 'boolean',
      default: false,
    },
    {
      key: 'useLocalHelper',
      label: '显示本机 Antigravity 思考期速度',
      hint: '按每次思考与工具调用实时刷新；未安装或查看远程会话时自动回退',
      type: 'boolean',
      default: true,
    },
  ],

  mount({ store, ui, getSettings }) {
    let settings = getSettings();
    let tracker = createTpsTracker();
    let tickTimer = null;
    let helperInflight = false;
    let helperDisabledUntil = 0;
    let lastHelperPollAt = 0;
    const missingConvUntil = new Map();
    const fetchedIdleConvs = new Set();
    let disposed = false;

    async function maybePollHelper({ force = false } = {}) {
      if (disposed || !settings.useLocalHelper || helperInflight) return;
      const helper = globalThis.__T3_EXT_META__?.helper;
      if (!helper?.url || !helper?.token) return;
      const now = Date.now();
      if (now < helperDisabledUntil) return;
      const threadId = currentThreadId();
      if (!threadId) return;
      const target = tracker.getHelperTarget(threadId);
      if (!target) return;
      if (!force) {
        if (now < (missingConvUntil.get(target.nativeConversationId) || 0)) return;
        if (target.isRunning) {
          if (now - lastHelperPollAt < 2500) return;
        } else if (fetchedIdleConvs.has(target.nativeConversationId)) {
          return;
        }
      }
      helperInflight = true;
      lastHelperPollAt = now;
      try {
        const url = `${helper.url}/v1/antigravity/steps?id=${encodeURIComponent(target.nativeConversationId)}&sinceMs=${Math.floor(target.sinceMs)}`;
        const res = await fetch(url, {
          headers: { 'X-T3-Plugins-Token': helper.token },
        });
        if (!res.ok) {
          helperDisabledUntil = Date.now() + 60000;
          return;
        }
        const data = await res.json();
        if (disposed) return;
        if (data?.found && Array.isArray(data.steps)) {
          missingConvUntil.delete(target.nativeConversationId);
          if (!target.isRunning) fetchedIdleConvs.add(target.nativeConversationId);
          tracker.setNativeSteps(threadId, data.steps);
          if (threadId === currentThreadId()) render();
        } else {
          missingConvUntil.set(target.nativeConversationId, Date.now() + (target.isRunning ? 15000 : 300000));
        }
      } catch {
        helperDisabledUntil = Date.now() + 60000;
      } finally {
        helperInflight = false;
      }
    }

    function makePair(children, wide = false) {
      const el = document.createElement('span');
      el.className = wide ? 'pill-pair wide' : 'pill-pair';
      el.append(...children);
      return el;
    }

    function makeSlot(sizerText, initialText, makePrefix = null, wide = false) {
      const wrap = document.createElement('span');
      wrap.className = 'pill-slot';
      const sizerVal = document.createElement('span');
      sizerVal.textContent = sizerText;
      const sizer = makePair(makePrefix ? [makePrefix(), sizerVal] : [sizerVal], wide);
      sizer.classList.add('pill-sizer');
      sizer.setAttribute('aria-hidden', 'true');
      const val = document.createElement('span');
      val.textContent = initialText;
      const prefix = makePrefix ? makePrefix() : null;
      wrap.append(sizer, makePair(prefix ? [prefix, val] : [val], wide));
      return { wrap, val, prefix };
    }

    function makeGroup(child) {
      const group = document.createElement('span');
      group.className = 'pill-group';
      const sep = document.createElement('span');
      sep.className = 'pill-sep';
      sep.setAttribute('aria-hidden', 'true');
      group.append(sep, child);
      return group;
    }

    const makeDot = () => {
      const d = document.createElement('span');
      d.className = 'dot';
      return d;
    };
    const makeTtftLabel = () => {
      const s = document.createElement('span');
      s.className = 'pill-label';
      s.textContent = 'TTFT';
      return s;
    };
    const makeCacheIcon = () => {
      const s = document.createElement('span');
      s.className = 'pill-cache-icon';
      s.innerHTML = CACHE_ICON_SVG;
      return s;
    };

    const btn = document.createElement('button');
    btn.className = 'pill-btn';
    btn.title = '点击查看当前会话 TPS 详情';
    const mainSlot = makeSlot('~999 tok/s', '-- tok/s', makeDot, true);
    const dot = mainSlot.prefix;
    const ttftSlot = makeSlot('99.9s', '--', makeTtftLabel);
    const ttftGroup = makeGroup(ttftSlot.wrap);
    const cacheSlot = makeSlot('100%', '--%', makeCacheIcon);
    const cacheGroup = makeGroup(cacheSlot.wrap);
    cacheGroup.title = '缓存命中率（优先显示最新一步，点击查看会话平均）';
    const ctxSlot = makeSlot('100%', '--%');
    const ctxGroup = makeGroup(ctxSlot.wrap);
    btn.append(mainSlot.wrap, ttftGroup, cacheGroup, ctxGroup);

    function currentThreadId() {
      const route = store.getRoute();
      return route.kind === 'thread' ? route.threadId : null;
    }

    function renderPopover(el) {
      const threadId = currentThreadId();
      if (!threadId) {
        el.innerHTML = `<div class="empty">请先打开一个会话</div>`;
        return;
      }
      const { current, history, sessionCache } = tracker.getView(threadId, {
        mode: settings.mode,
        useNative: settings.useLocalHelper,
      });
      if (!current) {
        el.innerHTML = `<div class="empty">等待本会话产生输出…</div>`;
        return;
      }
      const isCodexStepEst = current.estimated && current.codexStepCount > 0;
      const badgeClass = !current.estimated ? 'ok' : current.phase === 'streaming' || isCodexStepEst ? 'accent' : 'warn';
      const badgeText =
        current.nativeStepCount > 0
          ? current.phase === 'done'
            ? `原生校准 · ${current.nativeStepCount} 步`
            : `原生子步 · ${current.nativeStepCount} 步`
          : !current.estimated
            ? current.observedLive
              ? '精确校准'
              : '历史已校准'
            : isCodexStepEst
              ? `按步估算 · ${current.codexStepCount} 步`
              : current.phase === 'streaming'
                ? '流式平滑估算'
                : current.hasFirstOutput
                  ? '思考中 · 等待子步'
                  : '等待输出';
      const header = document.createElement('div');
      header.className = 'between';
      const titleWrap = document.createElement('div');
      titleWrap.style.minWidth = '0';
      const title = document.createElement('div');
      title.className = 'card-name';
      title.style.overflow = 'hidden';
      title.style.textOverflow = 'ellipsis';
      title.style.whiteSpace = 'nowrap';
      title.textContent = current.model || '当前模型';
      const sub = document.createElement('div');
      sub.className = 'muted';
      sub.style.fontSize = '10.5px';
      sub.textContent = [current.provider, current.phase === 'tool' ? '执行工具中（已暂停计时）' : current.phase === 'waiting' ? '等待输出' : '']
        .filter(Boolean)
        .join(' · ');
      titleWrap.append(title, sub);
      const badge = document.createElement('span');
      badge.className = `badge ${badgeClass}`;
      badge.textContent = badgeText;
      header.append(titleWrap, badge);
      el.appendChild(header);

      const grid = document.createElement('div');
      grid.className = 'kv-grid';
      const items = [
        ['流式速度', fmtTps(current.streamingTps, current.estimated)],
        ['含首字速度', fmtTps(current.overallTps, current.estimated)],
        ['首字耗时 (TTFT)', fmtSec(current.ttftSec)],
        [
          current.nativeStepCount > 0
            ? '原生流式 / 工具耗时'
            : isCodexStepEst
              ? '已计步 / 工具耗时'
              : '有效生成 / 工具耗时',
          `${fmtSec(current.nativeStepCount > 0 || isCodexStepEst ? current.streamingSec : current.activeGenSec)} / ${fmtSec(current.toolWaitSec)}`,
        ],
        ...(current.nativeStepCount > 0
          ? [[
              '最近一步',
              `${fmtTps(current.latestStepTps, false)} (${fmtInt(current.latestStepOutputTokens)} tok · 首字 ${fmtSec(current.latestStepTtftSec)})`,
              true,
            ]]
          : []),
        ['输出 Token', fmtInt(current.outputTokens)],
        ['思考 Token', fmtInt(current.reasoningTokens)],
        ['本轮输入', fmtInt(current.inputTokens)],
        ['上下文占比', current.contextPct !== null ? `${current.contextPct.toFixed(0)}%` : '--'],
      ];
      for (const [k, v, fullWidth] of items) {
        const kv = document.createElement('div');
        kv.className = 'kv';
        if (fullWidth) kv.style.gridColumn = '1 / -1';
        kv.innerHTML = `<span class="kv-k"></span><span class="kv-v"></span>`;
        kv.querySelector('.kv-k').textContent = k;
        kv.querySelector('.kv-v').textContent = v;
        grid.appendChild(kv);
      }
      el.appendChild(grid);

      const latest = current.latestCache;
      const cacheSec = document.createElement('div');
      cacheSec.className = 'pop-sec';
      const cacheHead = document.createElement('div');
      cacheHead.className = 'between';
      const cacheTitle = document.createElement('span');
      cacheTitle.className = 'kv-k';
      cacheTitle.textContent = latest?.scope === 'step' ? '缓存命中 · 最新一步' : latest ? '缓存命中 · 本轮' : '缓存命中';
      const meta = latest ? CACHE_LEVEL_META[latest.level] : null;
      const cacheBadge = document.createElement('span');
      cacheBadge.className = `badge${meta?.badge ? ` ${meta.badge}` : ''}`;
      cacheBadge.textContent = meta ? meta.label : '待统计';
      cacheHead.append(cacheTitle, cacheBadge);
      cacheSec.appendChild(cacheHead);

      const cacheGrid = document.createElement('div');
      cacheGrid.className = 'kv-grid';
      const sessLabel = sessionCache
        ? `会话平均（${sessionCache.partial ? '已加载 ' : ''}${sessionCache.turnCount} 轮）`
        : '会话平均命中率';
      const cacheItems = [
        [latest?.scope === 'step' ? '最新一步命中率' : '本轮命中率', latest ? fmtPct(latest.rate, 1) : '--', meta?.tone || ''],
        [sessLabel, sessionCache ? fmtPct(sessionCache.rate, 1) : '--', ''],
        ['缓存复用', latest ? fmtInt(latest.cached) : '--', ''],
        ['未缓存新增', latest ? fmtInt(latest.uncached) : '--', ''],
      ];
      for (const [k, v, tone] of cacheItems) {
        const kv = document.createElement('div');
        kv.className = 'kv';
        const kEl = document.createElement('span');
        kEl.className = 'kv-k';
        kEl.textContent = k;
        const vEl = document.createElement('span');
        vEl.className = `kv-v${tone ? ` ${tone}` : ''}`;
        vEl.textContent = v;
        kv.append(kEl, vEl);
        cacheGrid.appendChild(kv);
      }
      cacheSec.appendChild(cacheGrid);
      if (sessionCache) {
        const foot = document.createElement('div');
        foot.className = 'field-hint';
        foot.style.marginTop = '5px';
        const showTurnTotal =
          current.cache &&
          (current.nativeStepCount > 1 ||
            current.codexStepCount > 1 ||
            (latest?.scope === 'step' && current.cache.total > latest.total));
        foot.textContent = showTurnTotal
          ? `本轮累计 ${fmtPct(current.cache.rate, 1)} · 会话累计 ${fmtInt(sessionCache.cached)} / ${fmtInt(sessionCache.total)}`
          : `会话累计复用 ${fmtInt(sessionCache.cached)} / ${fmtInt(sessionCache.total)}`;
        cacheSec.appendChild(foot);
      }
      el.appendChild(cacheSec);

      if (history.length > 0) {
        const list = document.createElement('div');
        list.className = 'hist-list';
        const hTitle = document.createElement('div');
        hTitle.className = 'kv-k';
        hTitle.textContent = `最近 ${history.length} 次回合`;
        list.appendChild(hTitle);
        history.forEach((h, idx) => {
          const row = document.createElement('div');
          row.className = 'hist-row';
          const left = document.createElement('span');
          left.textContent = `#${history.length - idx} · ${fmtInt(h.outputTokens)} tok`;
          const right = document.createElement('span');
          right.textContent = `${fmtTps(h.tps, h.estimated)} · TTFT ${fmtSec(h.ttftSec)}`;
          row.append(left, right);
          list.appendChild(row);
        });
        el.appendChild(list);
      }
    }

    let dirty = false;

    function setSecondary(ttftSec, latestCache, contextPct) {
      ttftGroup.hidden = !settings.showTtft;
      if (settings.showTtft) {
        const hasTtft = ttftSec !== null;
        ttftGroup.classList.toggle('muted', !hasTtft);
        ttftSlot.val.textContent = hasTtft ? fmtSec(ttftSec) : '--';
      }
      cacheGroup.hidden = !settings.showCache;
      if (settings.showCache) {
        const hasCache = Boolean(latestCache);
        cacheGroup.classList.toggle('muted', !hasCache);
        cacheGroup.classList.toggle('tone-warn', latestCache?.level === 'warn');
        cacheGroup.classList.toggle('tone-danger', latestCache?.level === 'low');
        cacheSlot.val.textContent = hasCache ? fmtPct(latestCache.rate) : '--%';
      }
      ctxGroup.hidden = !settings.showContext;
      if (settings.showContext) {
        const hasCtx = contextPct !== null;
        ctxGroup.classList.toggle('muted', !hasCtx);
        ctxSlot.val.textContent = hasCtx ? `${contextPct.toFixed(0)}%` : '--%';
      }
    }

    function render() {
      dirty = false;
      const threadId = currentThreadId();
      if (!threadId) {
        dot.className = 'dot';
        mainSlot.val.textContent = '-- tok/s';
        setSecondary(null, null, null);
        stopTick();
        if (ui.isPopoverOpen('tps-meter')) ui.updatePopover('tps-meter', renderPopover);
        return;
      }
      const { current, display } = tracker.getView(threadId, {
        mode: settings.mode,
        useNative: settings.useLocalHelper,
      });
      if (!current) {
        dot.className = 'dot';
        mainSlot.val.textContent = '-- tok/s';
        setSecondary(null, null, null);
        stopTick();
      } else {
        dot.className = `dot ${current.phase === 'done' ? '' : current.phase}`;
        if (current.tps !== null) {
          mainSlot.val.textContent = fmtTps(current.tps, current.estimated, 0);
        } else if (current.phase !== 'done') {
          mainSlot.val.textContent =
            current.phase === 'tool'
              ? '工具中'
              : current.hasFirstOutput
                ? '思考中'
                : '等待中';
        } else if (display?.tps != null) {
          mainSlot.val.textContent = fmtTps(display.tps, display.estimated, 0);
        } else {
          mainSlot.val.textContent = '-- tok/s';
        }
        setSecondary(current.ttftSec, current.latestCache, current.contextPct);
        if (current.phase === 'streaming' || current.phase === 'waiting' || current.phase === 'tool') {
          startTick();
        } else {
          stopTick();
        }
      }
      if (ui.isPopoverOpen('tps-meter')) ui.updatePopover('tps-meter', renderPopover);
    }

    function scheduleRender() {
      dirty = true;
      startTick();
    }

    function startTick() {
      if (tickTimer !== null) return;
      tickTimer = setInterval(() => {
        if (dirty || ui.isPopoverOpen('tps-meter')) render();
        void maybePollHelper();
      }, 500);
    }

    function stopTick() {
      if (tickTimer === null) return;
      clearInterval(tickTimer);
      tickTimer = null;
    }

    btn.addEventListener('click', () => {
      ui.togglePopover('tps-meter', renderPopover);
    });

    const unsubs = [
      store.on('thread:snapshot', ({ threadId, projection, hasMoreHistory, at }) => {
        tracker.onSnapshot(threadId, projection, at, { hasMoreHistory });
        if (threadId === currentThreadId()) {
          render();
          void maybePollHelper({ force: true });
        }
      }),
      store.on('thread:delta', ({ threadId, delta, at }) => {
        tracker.onDelta(threadId, delta, at);
        if (threadId === currentThreadId()) scheduleRender();
      }),
      store.on('thread:event', ({ threadId, event, at }) => {
        tracker.onEvent(threadId, event, at);
        if (threadId === currentThreadId()) {
          if (event.type === 'provider-turn.updated' || event.type === 'run.updated') {
            render();
            if (event.payload?.status === 'completed' || event.payload?.status === 'failed' || event.payload?.status === 'interrupted') {
              setTimeout(() => void maybePollHelper({ force: true }), 250);
            }
          } else {
            if (event.type === 'turn-item.updated' && event.payload?.status === 'running' && event.payload?.type !== 'reasoning' && event.payload?.type !== 'assistant_message') {
              setTimeout(() => void maybePollHelper({ force: true }), 200);
            }
            scheduleRender();
          }
        }
      }),
      store.on('route:change', () => {
        render();
        void maybePollHelper({ force: true });
      }),
    ];

    const initialThreadId = currentThreadId();
    if (initialThreadId) {
      const snap = store.getThreadSnapshot(initialThreadId);
      if (snap) tracker.onSnapshot(initialThreadId, snap.projection, snap.at, { hasMoreHistory: snap.hasMoreHistory });
    }

    ui.setDockSlot('tps-meter', btn);
    render();
    void maybePollHelper({ force: true });

    return {
      onSettingsChange(next) {
        settings = next;
        if (settings.useLocalHelper) {
          helperDisabledUntil = 0;
          void maybePollHelper({ force: true });
        }
        render();
      },
      unmount() {
        disposed = true;
        stopTick();
        for (const fn of unsubs) fn();
        ui.closePopover('tps-meter');
        ui.setDockSlot('tps-meter', null);
      },
    };
  },
};
