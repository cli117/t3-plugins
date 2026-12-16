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

export const tpsMeterPlugin = {
  id: 'tps-meter',
  name: '实时 TPS 监控',
  description: '在悬浮条展示当前会话的输出速度、首字耗时（TTFT）与 Token 统计，支持 Antigravity、Codex 等所有模型。',
  defaultEnabled: true,
  settingsSchema: [
    {
      key: 'mode',
      label: 'TPS 计算口径',
      type: 'select',
      default: 'streaming',
      options: [
        { value: 'streaming', label: '仅活跃流式（不含首字与工具耗时）' },
        { value: 'overall', label: '含首字耗时（不含工具耗时）' },
      ],
    },
    {
      key: 'showTtft',
      label: '胶囊内显示首字耗时 (TTFT)',
      type: 'boolean',
      default: true,
    },
    {
      key: 'showContext',
      label: '胶囊内显示上下文占比',
      type: 'boolean',
      default: false,
    },
    {
      key: 'burstGapMs',
      label: '流式停顿分段阈值 (ms)',
      type: 'number',
      default: 2500,
      min: 500,
      max: 15000,
      step: 500,
    },
    {
      key: 'useLocalHelper',
      label: '本机 Antigravity 子步思考统计（未安装自动回退）',
      type: 'boolean',
      default: true,
    },
  ],

  mount({ store, ui, getSettings }) {
    let settings = getSettings();
    let tracker = createTpsTracker({ burstGapMs: settings.burstGapMs });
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

    const btn = document.createElement('button');
    btn.className = 'pill-btn';
    btn.title = '点击查看当前会话 TPS 详情';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const label = document.createElement('span');
    label.textContent = '-- tok/s';
    btn.append(dot, label);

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
      const { current, history } = tracker.getView(threadId, {
        mode: settings.mode,
        useNative: settings.useLocalHelper,
      });
      if (!current) {
        el.innerHTML = `<div class="empty">等待本会话产生输出…</div>`;
        return;
      }
      const badgeClass = !current.estimated ? 'ok' : current.phase === 'streaming' ? 'accent' : 'warn';
      const badgeText =
        current.nativeStepCount > 0
          ? current.phase === 'done'
            ? `原生校准 · ${current.nativeStepCount} 步`
            : `原生子步 · ${current.nativeStepCount} 步`
          : !current.estimated
            ? current.observedLive
              ? '精确校准'
              : '历史已校准'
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
          current.nativeStepCount > 0 ? '原生流式 / 工具耗时' : '有效生成 / 工具耗时',
          `${fmtSec(current.nativeStepCount > 0 ? current.streamingSec : current.activeGenSec)} / ${fmtSec(current.toolWaitSec)}`,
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
        ['输入 / 缓存', `${fmtInt(current.inputTokens)} / ${fmtInt(current.cachedInputTokens)}`],
        [
          '缓存命中 / 上下文',
          `${current.cacheHitRate !== null ? `${(current.cacheHitRate * 100).toFixed(0)}%` : '--'} / ${
            current.contextPct !== null ? `${current.contextPct.toFixed(0)}%` : '--'
          }`,
        ],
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

    function render() {
      dirty = false;
      const threadId = currentThreadId();
      if (!threadId) {
        dot.className = 'dot';
        label.textContent = '-- tok/s';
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
        label.textContent = '-- tok/s';
        stopTick();
      } else {
        dot.className = `dot ${current.phase === 'done' ? '' : current.phase}`;
        const parts = [];
        if (current.tps !== null) {
          parts.push(fmtTps(current.tps, current.estimated, 0));
        } else if (current.phase !== 'done') {
          parts.push(
            current.phase === 'tool'
              ? '工具中'
              : current.hasFirstOutput
                ? '思考中'
                : '等待中',
          );
        } else if (display?.tps != null) {
          parts.push(fmtTps(display.tps, display.estimated, 0));
        } else {
          parts.push('-- tok/s');
        }
        if (settings.showTtft && current.ttftSec !== null) {
          parts.push(`TTFT ${fmtSec(current.ttftSec)}`);
        }
        if (settings.showContext && current.contextPct !== null) {
          parts.push(`${current.contextPct.toFixed(0)}%`);
        }
        label.textContent = parts.join(' · ');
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
        const gapChanged = next.burstGapMs !== settings.burstGapMs;
        settings = next;
        if (gapChanged) tracker = createTpsTracker({ burstGapMs: settings.burstGapMs });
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
