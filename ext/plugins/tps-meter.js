import { createTpsTracker } from './tps-core.js';

function fmtTps(v, estimated) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-- tok/s';
  return `${estimated ? '~' : ''}${v.toFixed(1)} tok/s`;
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
  ],

  mount({ store, ui, getSettings }) {
    let settings = getSettings();
    let tracker = createTpsTracker({ burstGapMs: settings.burstGapMs });
    let tickTimer = null;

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
      const { current, history } = tracker.getView(threadId, { mode: settings.mode });
      if (!current) {
        el.innerHTML = `<div class="empty">等待本会话产生输出…</div>`;
        return;
      }
      const badgeClass = !current.estimated ? 'ok' : current.phase === 'streaming' ? 'accent' : 'warn';
      const badgeText = !current.estimated
        ? '精确校准'
        : current.phase === 'streaming'
          ? '流式估算中'
          : current.observedLive
            ? '估算'
            : '历史总耗时';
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
        ['活跃流式耗时', current.observedLive ? fmtSec(current.streamingSec) : fmtSec(current.wallSec)],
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
      for (const [k, v] of items) {
        const kv = document.createElement('div');
        kv.className = 'kv';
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

    function render() {
      const threadId = currentThreadId();
      if (!threadId) {
        dot.className = 'dot';
        label.textContent = '-- tok/s';
        stopTick();
        if (ui.isPopoverOpen('tps-meter')) ui.updatePopover('tps-meter', renderPopover);
        return;
      }
      const { current } = tracker.getView(threadId, { mode: settings.mode });
      if (!current) {
        dot.className = 'dot';
        label.textContent = '-- tok/s';
        stopTick();
      } else {
        dot.className = `dot ${current.phase === 'done' ? '' : current.phase}`;
        const parts = [fmtTps(current.tps, current.estimated)];
        if (settings.showTtft && current.ttftSec !== null) {
          parts.push(`TTFT ${fmtSec(current.ttftSec)}`);
        }
        if (settings.showContext && current.contextPct !== null) {
          parts.push(`${current.contextPct.toFixed(0)}%`);
        }
        label.textContent = parts.join(' · ');
        if (current.phase === 'streaming') startTick();
        else stopTick();
      }
      if (ui.isPopoverOpen('tps-meter')) ui.updatePopover('tps-meter', renderPopover);
    }

    function startTick() {
      if (tickTimer !== null) return;
      tickTimer = setInterval(render, 250);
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
      store.on('thread:snapshot', ({ threadId, projection, at }) => {
        tracker.onSnapshot(threadId, projection, at);
        if (threadId === currentThreadId()) render();
      }),
      store.on('thread:delta', ({ threadId, delta, at }) => {
        tracker.onDelta(threadId, delta, at);
        if (threadId === currentThreadId()) render();
      }),
      store.on('thread:event', ({ threadId, event, at }) => {
        tracker.onEvent(threadId, event, at);
        if (threadId === currentThreadId()) render();
      }),
      store.on('route:change', render),
    ];

    const initialThreadId = currentThreadId();
    if (initialThreadId) {
      const snap = store.getThreadSnapshot(initialThreadId);
      if (snap) tracker.onSnapshot(initialThreadId, snap.projection, snap.at);
    }

    ui.setDockSlot('tps-meter', btn);
    render();

    return {
      onSettingsChange(next) {
        const gapChanged = next.burstGapMs !== settings.burstGapMs;
        settings = next;
        if (gapChanged) tracker = createTpsTracker({ burstGapMs: settings.burstGapMs });
        render();
      },
      unmount() {
        stopTick();
        for (const fn of unsubs) fn();
        ui.closePopover('tps-meter');
        ui.setDockSlot('tps-meter', null);
      },
    };
  },
};
