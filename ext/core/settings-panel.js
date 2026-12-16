const STYLES = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
  font-size: 12px;
  line-height: 1.4;
  color-scheme: dark light;
  --bg: rgba(24, 24, 27, 0.86);
  --bg-solid: #18181b;
  --bg-soft: rgba(255, 255, 255, 0.06);
  --bg-hover: rgba(255, 255, 255, 0.11);
  --border: rgba(255, 255, 255, 0.12);
  --text: #f4f4f5;
  --muted: #a1a1aa;
  --accent: #38bdf8;
  --accent-bg: rgba(56, 189, 248, 0.16);
  --ok: #34d399;
  --warn: #fbbf24;
  --danger: #f87171;
  --shadow: 0 10px 30px rgba(0, 0, 0, 0.38);
}
:host([data-theme="light"]) {
  --bg: rgba(255, 255, 255, 0.88);
  --bg-solid: #ffffff;
  --bg-soft: rgba(0, 0, 0, 0.045);
  --bg-hover: rgba(0, 0, 0, 0.08);
  --border: rgba(0, 0, 0, 0.12);
  --text: #18181b;
  --muted: #71717a;
  --accent: #0284c7;
  --accent-bg: rgba(2, 132, 199, 0.12);
  --ok: #059669;
  --warn: #d97706;
  --danger: #dc2626;
  --shadow: 0 10px 30px rgba(0, 0, 0, 0.14);
}
* { box-sizing: border-box; }
.dock {
  position: fixed;
  z-index: 2147483000;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px 4px;
  border-radius: 999px;
  background: var(--bg);
  border: 1px solid var(--border);
  box-shadow: var(--shadow);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: var(--text);
  user-select: none;
  -webkit-app-region: no-drag;
}
.dock-handle {
  width: 10px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  color: var(--muted);
  opacity: 0.65;
}
.dock-handle:active { cursor: grabbing; }
.dock svg { display: block; }
.dock-slots { display: inline-flex; align-items: center; gap: 2px; }
.pill-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 11.5px;
  line-height: 1;
  height: 22px;
  padding: 0 6px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.pill-btn[hidden] { display: none; }
.pill-btn:hover { background: var(--bg-hover); }
.pill-btn:disabled { opacity: 0.6; cursor: wait; }
.pill-btn.update-pill { background: var(--accent-bg); color: var(--accent); font-weight: 500; }
.pill-btn.update-pill:hover:not(:disabled) { filter: brightness(1.06); }
.pill-btn.icon-only { padding: 0; width: 22px; justify-content: center; color: var(--muted); }
.pill-btn.icon-only:hover { color: var(--text); }
.pill-slot { display: inline-grid; align-items: center; justify-items: center; }
.pill-slot > * { grid-area: 1 / 1; }
.pill-sizer { visibility: hidden; pointer-events: none; user-select: none; }
.pill-pair { display: inline-flex; align-items: center; gap: 3px; }
.pill-pair.wide { gap: 5px; }
.pill-label { font-size: 11px; color: var(--muted); }
.pill-group { display: inline-flex; align-items: center; }
.pill-group[hidden] { display: none; }
.pill-sep { width: 1px; height: 10px; background: var(--border); flex: none; margin: 0 6px; }
.pill-cache-icon { display: inline-flex; align-items: center; flex: none; color: var(--muted); transform: translateY(-0.5px); }
.pill-group.tone-warn .pill-cache-icon,
.pill-group.tone-danger .pill-cache-icon { color: inherit; }
.tone-warn { color: var(--warn); }
.tone-danger { color: var(--danger); }
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--muted);
  flex: none;
}
.dot.streaming { background: var(--ok); animation: pulse 1.2s ease-in-out infinite; }
.dot.waiting { background: var(--accent); }
.dot.tool { background: var(--warn); }
@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}
.muted { color: var(--muted); }
.popover {
  position: fixed;
  z-index: 2147483001;
  min-width: 280px;
  max-width: 360px;
  background: var(--bg-solid);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
  color: var(--text);
  padding: 12px;
  -webkit-app-region: no-drag;
}
.popover[hidden] { display: none; }
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147483002;
  background: rgba(0, 0, 0, 0.42);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  -webkit-app-region: no-drag;
}
.backdrop[hidden] { display: none; }
.modal {
  width: 100%;
  max-width: 620px;
  max-height: 82vh;
  background: var(--bg-solid);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: var(--shadow);
  color: var(--text);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.modal.modal-wide { max-width: 760px; height: min(520px, 82vh); }
.settings-shell { display: flex; flex: 1; min-height: 0; overflow: hidden; }
.settings-nav {
  width: 192px;
  flex: none;
  border-right: 1px solid var(--border);
  background: var(--bg-soft);
  padding: 10px 8px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nav-sep { height: 1px; background: var(--border); margin: 8px 6px; }
.nav-group { font-size: 10.5px; font-weight: 500; color: var(--muted); padding: 8px 10px 4px; }
.nav-item {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  border-radius: 7px;
  padding: 6px 10px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  width: 100%;
  min-width: 0;
}
.nav-item:hover { background: var(--bg-hover); }
.nav-item.active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); font-weight: 500; }
.nav-label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav-icon { width: 14px; height: 14px; flex: none; display: inline-flex; align-items: center; justify-content: center; color: var(--muted); }
.nav-item.active .nav-icon { color: var(--accent); }
.dot.on { background: var(--ok); }
.settings-pane {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.overview-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--muted);
}
.overview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-soft);
}
.overview-main { flex: 1; min-width: 0; cursor: pointer; }
.overview-main:hover .card-name { color: var(--accent); }
.overview-desc {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.overview-right { display: flex; align-items: center; gap: 8px; flex: none; }
.pane-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}
.pane-title-row { display: flex; align-items: center; gap: 7px; }
.pane-title { font-size: 14.5px; font-weight: 600; margin: 0; }
.pane-section-title { font-size: 11.5px; font-weight: 600; color: var(--muted); margin-top: 4px; }
.chev { color: var(--muted); font-size: 14px; line-height: 1; cursor: pointer; padding: 0 2px; }
.field-hint { font-size: 10.5px; color: var(--muted); margin-top: 1px; }
.commit-list { display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: var(--muted); }
.commit-row { display: flex; gap: 6px; min-width: 0; }
.commit-sha { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; color: var(--accent); flex: none; }
.commit-msg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border);
}
.modal-title { font-size: 14px; font-weight: 600; margin: 0; }
.modal-body {
  padding: 14px 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.modal-foot {
  padding: 10px 16px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--muted);
}
.card {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  background: var(--bg-soft);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.card-name { font-size: 13px; font-weight: 600; }
.card-desc { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
.fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.fields:first-child { padding-top: 0; border-top: none; }
.field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.field label:not(.switch) { font-size: 12px; color: var(--text); flex: 1; }
.field input[type="number"],
.field input[type="text"],
.field select {
  background: var(--bg-solid);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 4px 8px;
  font: inherit;
  font-size: 11.5px;
  min-width: 140px;
  max-width: 240px;
}
.switch {
  position: relative;
  width: 34px;
  height: 19px;
  flex: none;
}
.switch input { opacity: 0; width: 0; height: 0; position: absolute; }
.slider {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: var(--border);
  cursor: pointer;
  transition: background 0.15s;
}
.slider::before {
  content: "";
  position: absolute;
  width: 13px;
  height: 13px;
  left: 3px;
  top: 3px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.15s;
}
.switch input:checked + .slider { background: var(--accent); }
.switch input:checked + .slider::before { transform: translateX(15px); }
.btn {
  appearance: none;
  border: 1px solid var(--border);
  background: var(--bg-soft);
  color: var(--text);
  border-radius: 7px;
  padding: 5px 10px;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.btn:hover:not(:disabled) { background: var(--bg-hover); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn.primary { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); }
.btn.danger { background: rgba(248, 113, 113, 0.14); border-color: var(--danger); color: var(--danger); }
.row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.between { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.select-sm {
  border: 1px solid var(--border);
  background: var(--bg-soft);
  color: var(--text);
  border-radius: 7px;
  padding: 4px 8px;
  font: inherit;
  font-size: 11.5px;
  max-width: 140px;
}
.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  background: var(--bg-hover);
  color: var(--muted);
}
.badge.ok { background: rgba(52, 211, 153, 0.15); color: var(--ok); }
.badge.warn { background: rgba(251, 191, 36, 0.15); color: var(--warn); }
.badge.danger { background: rgba(248, 113, 113, 0.15); color: var(--danger); }
.badge.accent { background: var(--accent-bg); color: var(--accent); }
.pop-sec { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border); }
.kv-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 10px;
  margin-top: 8px;
}
.kv { display: flex; flex-direction: column; gap: 1px; }
.kv-k { font-size: 10.5px; color: var(--muted); }
.kv-v { font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; }
.hist-list {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 150px;
  overflow-y: auto;
}
.hist-row {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.tabs { display: flex; gap: 4px; }
.tab {
  border: 1px solid var(--border);
  background: transparent;
  color: var(--muted);
  border-radius: 7px;
  padding: 4px 9px;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.tab.active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent); }
.thread-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 46vh;
  overflow-y: auto;
}
.thread-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-soft);
}
.thread-item.protected { opacity: 0.55; }
.thread-meta { flex: 1; min-width: 0; }
.thread-title {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.thread-title:hover { color: var(--accent); }
.thread-sub { font-size: 10.5px; color: var(--muted); margin-top: 2px; display: flex; gap: 6px; flex-wrap: wrap; }
.empty { text-align: center; padding: 24px 12px; color: var(--muted); font-size: 12px; }
.status-msg { font-size: 11.5px; color: var(--muted); }
.status-msg:empty { display: none; }
.status-msg.err { color: var(--danger); }
.status-msg.ok { color: var(--ok); }
`;

function detectTheme() {
  const root = document.documentElement;
  if (root.classList.contains('light') || root.dataset.theme === 'light') return 'light';
  if (root.classList.contains('dark') || root.dataset.theme === 'dark') return 'dark';
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function createUiHost({ config, store, plugins }) {
  const existing = document.getElementById('t3-plugins-root');
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = 't3-plugins-root';
  host.setAttribute('data-theme', detectTheme());
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = STYLES;
  shadow.appendChild(style);

  const dock = document.createElement('div');
  dock.className = 'dock';
  const handleIcon = `<svg width="6" height="12" viewBox="0 0 6 12" fill="currentColor" aria-hidden="true"><circle cx="3" cy="2.5" r="1"/><circle cx="3" cy="6" r="1"/><circle cx="3" cy="9.5" r="1"/></svg>`;
  const settingsIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`;
  dock.innerHTML = `<span class="dock-handle" title="拖动位置">${handleIcon}</span><div class="dock-slots"></div><button class="pill-btn update-pill" data-role="update" hidden>↑ 更新</button><button class="pill-btn icon-only" data-role="settings" title="T3 插件集设置 (Alt+Shift+P)" aria-label="插件设置">${settingsIcon}</button>`;
  shadow.appendChild(dock);

  const slotsEl = dock.querySelector('.dock-slots');
  const handleEl = dock.querySelector('.dock-handle');
  const updateDockBtn = dock.querySelector('[data-role="update"]');
  const settingsBtn = dock.querySelector('[data-role="settings"]');

  const popover = document.createElement('div');
  popover.className = 'popover';
  popover.hidden = true;
  shadow.appendChild(popover);

  const backdrop = document.createElement('div');
  backdrop.className = 'backdrop';
  backdrop.hidden = true;
  shadow.appendChild(backdrop);

  const slotNodes = new Map();
  const cardActions = new Map();
  let activePopoverId = null;
  let activeModalId = null;
  let modalOnClose = null;

  function applyDockPosition() {
    const ui = config.getUi();
    if (typeof ui.y === 'number' && (typeof ui.right === 'number' || typeof ui.x === 'number')) {
      const maxX = Math.max(8, window.innerWidth - Math.max(dock.offsetWidth, 80) - 8);
      const maxY = Math.max(8, window.innerHeight - 36);
      dock.style.top = `${Math.min(Math.max(8, ui.y), maxY)}px`;
      dock.style.bottom = 'auto';
      if (typeof ui.right === 'number') {
        dock.style.right = `${Math.min(Math.max(8, ui.right), maxX)}px`;
        dock.style.left = 'auto';
      } else {
        dock.style.left = `${Math.min(Math.max(8, ui.x), maxX)}px`;
        dock.style.right = 'auto';
      }
    } else {
      dock.style.top = '8px';
      dock.style.right = '180px';
      dock.style.left = 'auto';
      dock.style.bottom = 'auto';
    }
  }

  function installDrag() {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handleEl.addEventListener('pointerdown', (ev) => {
      dragging = true;
      const rect = dock.getBoundingClientRect();
      startX = ev.clientX;
      startY = ev.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      handleEl.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });

    handleEl.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const maxX = Math.max(8, window.innerWidth - dock.offsetWidth - 8);
      const maxY = Math.max(8, window.innerHeight - dock.offsetHeight - 8);
      const nextX = Math.min(Math.max(8, origLeft + (ev.clientX - startX)), maxX);
      const nextY = Math.min(Math.max(8, origTop + (ev.clientY - startY)), maxY);
      dock.style.left = `${nextX}px`;
      dock.style.top = `${nextY}px`;
      dock.style.right = 'auto';
      dock.style.bottom = 'auto';
      if (!popover.hidden) positionPopover();
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      const rect = dock.getBoundingClientRect();
      const y = Math.round(rect.top);
      if (rect.left + rect.width / 2 > window.innerWidth / 2) {
        config.updateUi({ x: null, right: Math.round(Math.max(8, window.innerWidth - rect.right)), y });
      } else {
        config.updateUi({ x: Math.round(rect.left), right: null, y });
      }
      applyDockPosition();
    };
    handleEl.addEventListener('pointerup', endDrag);
    handleEl.addEventListener('pointercancel', endDrag);
  }

  function positionPopover() {
    const rect = dock.getBoundingClientRect();
    const popW = Math.min(360, window.innerWidth - 16);
    const left = Math.min(Math.max(8, rect.right - popW), window.innerWidth - popW - 8);
    const belowTop = rect.bottom + 8;
    const placeAbove = belowTop + 260 > window.innerHeight && rect.top > 260;
    popover.style.left = `${left}px`;
    if (placeAbove) {
      popover.style.top = 'auto';
      popover.style.bottom = `${window.innerHeight - rect.top + 8}px`;
    } else {
      popover.style.top = `${belowTop}px`;
      popover.style.bottom = 'auto';
    }
  }

  function closePopover() {
    activePopoverId = null;
    popover.hidden = true;
    popover.innerHTML = '';
  }

  function closeModal() {
    const cb = modalOnClose;
    activeModalId = null;
    modalOnClose = null;
    backdrop.hidden = true;
    backdrop.innerHTML = '';
    if (cb) cb();
  }

  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) closeModal();
  });

  document.addEventListener('pointerdown', (ev) => {
    if (popover.hidden) return;
    if (ev.composedPath().includes(host)) return;
    closePopover();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (!backdrop.hidden) closeModal();
      else if (!popover.hidden) closePopover();
    } else if (ev.altKey && ev.shiftKey && (ev.key === 'P' || ev.key === 'p')) {
      ev.preventDefault();
      if (activeModalId === 'settings') closeModal();
      else openSettingsModal();
    }
  });

  const UPDATE_REPO = 'cli117/t3-plugins';
  const AUTO_CHECK_DELAY_MS = 12000;
  const AUTO_CHECK_INTERVAL_MS = 60 * 60 * 1000;
  let selectedSettingsTab = 'overview';
  let helperStatus = { kind: '', text: '未安装' };
  let helperBadgeEl = null;
  let updateState = {
    phase: 'idle', // 'idle' | 'checking' | 'ready' | 'updating' | 'done' | 'error'
    hasUpdate: false,
    canApply: false,
    status: null,
    mode: null,
    currentSha: null,
    latestSha: null,
    behindBy: null,
    localAheadBy: 0,
    blockReason: null,
    commits: [],
    error: null,
    checkedAt: 0,
  };
  let autoCheckDelayTimer = null;
  let autoCheckIntervalTimer = null;

  function shortSha(sha) {
    return typeof sha === 'string' && sha.length >= 7 ? sha.slice(0, 7) : '';
  }

  function refreshOverviewIfOpen() {
    if (activeModalId === 'settings' && selectedSettingsTab === 'overview' && !backdrop.hidden) {
      renderSettingsModal(backdrop);
    }
  }

  function syncUpdateDockBtn() {
    const autoOn = Boolean(config.getUi().autoCheckUpdate);
    const show = updateState.phase === 'updating' || (autoOn && updateState.hasUpdate);
    updateDockBtn.hidden = !show;
    if (updateState.phase === 'updating') {
      updateDockBtn.disabled = true;
      updateDockBtn.textContent = '更新中…';
      updateDockBtn.title = '正在更新 T3 插件集…';
    } else if (show) {
      updateDockBtn.disabled = false;
      updateDockBtn.textContent =
        typeof updateState.behindBy === 'number' && updateState.behindBy > 0
          ? `↑ 更新 (${updateState.behindBy})`
          : '↑ 更新';
      const target = shortSha(updateState.latestSha);
      updateDockBtn.title = updateState.canApply
        ? `发现新版本${target ? ` (${target})` : ''}，点击立即更新`
        : `发现新版本${target ? ` (${target})` : ''}，点击查看详情`;
    }
  }

  async function checkForUpdate({ silent = false } = {}) {
    if (updateState.phase === 'checking' || updateState.phase === 'updating') return;
    const meta = window.__T3_EXT_META__ || {};
    updateState = { ...updateState, phase: 'checking', error: null };
    if (!silent) refreshOverviewIfOpen();
    try {
      if (meta.helper?.url && meta.helper?.token) {
        const res = await fetch(`${meta.helper.url}/v1/update/check`, {
          headers: { 'X-T3-Plugins-Token': meta.helper.token },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || `检查失败 (HTTP ${res.status})`);
        updateState = {
          phase: 'ready',
          hasUpdate: Boolean(data.hasUpdate),
          canApply: Boolean(data.canApply),
          status: data.status || null,
          mode: data.mode || null,
          currentSha: data.currentSha || meta.commitSha || null,
          latestSha: data.latestSha || null,
          behindBy: data.behindBy ?? null,
          localAheadBy: data.localAheadBy || 0,
          blockReason: data.blockReason || null,
          commits: Array.isArray(data.commits) ? data.commits : [],
          error: null,
          checkedAt: Date.now(),
        };
      } else {
        const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/commits/main`, {
          headers: { accept: 'application/vnd.github+json' },
        });
        if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
        const data = await res.json();
        const latest = typeof data?.sha === 'string' ? data.sha.toLowerCase() : null;
        const current = typeof meta.commitSha === 'string' ? meta.commitSha.toLowerCase() : null;
        const hasUpdate = Boolean(latest && (!current || current !== latest));
        updateState = {
          phase: 'ready',
          hasUpdate,
          canApply: false,
          status: hasUpdate ? 'update_available' : 'up_to_date',
          mode: 'frontend',
          currentSha: current,
          latestSha: latest,
          behindBy: null,
          localAheadBy: 0,
          blockReason: hasUpdate ? '纯前端模式无法自动写盘，请在终端执行 git pull && node sync.mjs' : null,
          commits: hasUpdate && data?.commit?.message
            ? [{ sha: shortSha(latest), message: String(data.commit.message).split('\n')[0].slice(0, 120) }]
            : [],
          error: null,
          checkedAt: Date.now(),
        };
      }
    } catch (err) {
      updateState = {
        ...updateState,
        phase: 'error',
        error: meta.helper?.url && err?.name === 'TypeError'
          ? '本机服务未运行，请确认已执行 node sync.mjs --install'
          : err?.message || '检查更新失败',
        checkedAt: Date.now(),
      };
    } finally {
      syncUpdateDockBtn();
      refreshOverviewIfOpen();
    }
  }

  async function applyUpdate({ openOnError = false } = {}) {
    if (updateState.phase === 'updating' || !updateState.canApply) return;
    const meta = window.__T3_EXT_META__ || {};
    if (!meta.helper?.url || !meta.helper?.token) return;
    const targetSha = updateState.latestSha;
    updateState = { ...updateState, phase: 'updating', error: null };
    syncUpdateDockBtn();
    refreshOverviewIfOpen();
    try {
      const res = await fetch(`${meta.helper.url}/v1/update`, {
        method: 'POST',
        headers: {
          'X-T3-Plugins-Token': meta.helper.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(targetSha ? { targetSha } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.reason || data.message || data.error || `HTTP ${res.status}`);
      updateState = {
        ...updateState,
        phase: 'done',
        hasUpdate: false,
        canApply: false,
        status: 'up_to_date',
        currentSha: data.updatedTo || data.currentSha || updateState.currentSha,
        latestSha: data.updatedTo || updateState.latestSha,
        behindBy: 0,
        commits: [],
        error: null,
      };
    } catch (err) {
      updateState = {
        ...updateState,
        phase: 'ready',
        error: err?.message || '更新失败',
      };
      if (openOnError) openSettingsModal('overview');
    } finally {
      syncUpdateDockBtn();
      refreshOverviewIfOpen();
    }
  }

  function scheduleAutoCheck() {
    if (autoCheckDelayTimer !== null) {
      clearTimeout(autoCheckDelayTimer);
      autoCheckDelayTimer = null;
    }
    if (autoCheckIntervalTimer !== null) {
      clearInterval(autoCheckIntervalTimer);
      autoCheckIntervalTimer = null;
    }
    if (!config.getUi().autoCheckUpdate) return;
    autoCheckDelayTimer = setTimeout(() => void checkForUpdate({ silent: true }), AUTO_CHECK_DELAY_MS);
    autoCheckIntervalTimer = setInterval(() => void checkForUpdate({ silent: true }), AUTO_CHECK_INTERVAL_MS);
  }

  function makeSwitch(checked, ariaLabel, onChange) {
    const sw = document.createElement('label');
    sw.className = 'switch';
    if (ariaLabel) sw.setAttribute('aria-label', ariaLabel);
    sw.innerHTML = '<input type="checkbox" /><span class="slider"></span>';
    const inp = sw.querySelector('input');
    inp.checked = Boolean(checked);
    inp.addEventListener('change', () => onChange(inp.checked));
    return sw;
  }

  function makeIcon(svgText) {
    if (typeof svgText !== 'string' || !svgText.trim().startsWith('<svg')) return null;
    try {
      const doc = new DOMParser().parseFromString(svgText.trim(), 'image/svg+xml');
      const svg = doc.documentElement;
      if (!svg || svg.tagName.toLowerCase() !== 'svg' || svg.querySelector('script')) return null;
      const wrap = document.createElement('span');
      wrap.className = 'nav-icon';
      wrap.appendChild(document.importNode(svg, true));
      return wrap;
    } catch {
      return null;
    }
  }

  function getOrderedPlugins() {
    return [...plugins].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }

  function syncHelperBadge() {
    if (!helperBadgeEl || !helperBadgeEl.isConnected) return;
    helperBadgeEl.className = `badge ${helperStatus.kind}`.trim();
    helperBadgeEl.textContent = helperStatus.text;
  }

  async function probeHelperStatus() {
    const helper = window.__T3_EXT_META__?.helper;
    if (!helper?.url || !helper?.token) {
      helperStatus = { kind: '', text: '未安装' };
      syncHelperBadge();
      return;
    }
    helperStatus = { kind: '', text: '检测中…' };
    syncHelperBadge();
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 2000) : null;
    try {
      const res = await fetch(`${helper.url}/v1/health`, {
        headers: { 'X-T3-Plugins-Token': helper.token },
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      helperStatus = res.ok ? { kind: 'ok', text: '已连接' } : { kind: 'warn', text: '未运行' };
    } catch {
      helperStatus = { kind: 'warn', text: '未运行' };
    } finally {
      if (timer !== null) clearTimeout(timer);
      syncHelperBadge();
    }
  }

  function renderSettingsModal(container) {
    const meta = window.__T3_EXT_META__ || {};
    const ordered = getOrderedPlugins();
    if (selectedSettingsTab !== 'overview' && !ordered.some((p) => p.id === selectedSettingsTab)) {
      selectedSettingsTab = 'overview';
    }
    helperBadgeEl = null;
    container.innerHTML = '';

    const modal = document.createElement('div');
    modal.className = 'modal modal-wide';

    const head = document.createElement('div');
    head.className = 'modal-head';
    head.innerHTML = `<h3 class="modal-title">T3 插件集</h3><button class="btn" data-close>关闭</button>`;
    head.querySelector('[data-close]').addEventListener('click', closeModal);
    modal.appendChild(head);

    const shell = document.createElement('div');
    shell.className = 'settings-shell';

    const nav = document.createElement('div');
    nav.className = 'settings-nav';
    const makeNavItem = (id, labelText, { dotOn = null, icon = null } = {}) => {
      const item = document.createElement('button');
      item.className = `nav-item ${selectedSettingsTab === id ? 'active' : ''}`.trim();
      if (dotOn !== null) {
        const d = document.createElement('span');
        d.className = `dot ${dotOn ? 'on' : ''}`.trim();
        item.appendChild(d);
      }
      const ic = makeIcon(icon);
      if (ic) item.appendChild(ic);
      const lbl = document.createElement('span');
      lbl.className = 'nav-label';
      lbl.textContent = labelText;
      item.appendChild(lbl);
      item.addEventListener('click', () => {
        selectedSettingsTab = id;
        renderSettingsModal(container);
      });
      return item;
    };

    nav.appendChild(makeNavItem('overview', '总览与通用'));
    const sep = document.createElement('div');
    sep.className = 'nav-sep';
    nav.appendChild(sep);

    const hasCategories = ordered.some((p) => typeof p.category === 'string' && p.category.trim());
    if (hasCategories) {
      const groups = new Map();
      for (const def of ordered) {
        const cat = (typeof def.category === 'string' && def.category.trim()) || '其他';
        let list = groups.get(cat);
        if (!list) {
          list = [];
          groups.set(cat, list);
        }
        list.push(def);
      }
      for (const [cat, list] of groups) {
        const g = document.createElement('div');
        g.className = 'nav-group';
        g.textContent = cat;
        nav.appendChild(g);
        for (const def of list) {
          nav.appendChild(makeNavItem(def.id, def.name, { dotOn: config.isEnabled(def.id), icon: def.icon }));
        }
      }
    } else {
      for (const def of ordered) {
        nav.appendChild(makeNavItem(def.id, def.name, { dotOn: config.isEnabled(def.id), icon: def.icon }));
      }
    }

    const pane = document.createElement('div');
    pane.className = 'settings-pane';

    if (selectedSettingsTab === 'overview') {
      const enabledCount = ordered.filter((p) => config.isEnabled(p.id)).length;
      const summary = document.createElement('div');
      summary.className = 'overview-summary';
      const countEl = document.createElement('span');
      countEl.textContent = `已启用 ${enabledCount} / ${ordered.length} 个插件`;
      const helperWrap = document.createElement('div');
      helperWrap.className = 'row';
      const helperLabel = document.createElement('span');
      helperLabel.textContent = '本机思考统计服务';
      helperBadgeEl = document.createElement('span');
      syncHelperBadge();
      helperWrap.append(helperLabel, helperBadgeEl);
      summary.append(countEl, helperWrap);
      pane.appendChild(summary);

      for (const def of ordered) {
        const enabled = config.isEnabled(def.id);
        const cardAction = enabled ? cardActions.get(def.id) : null;
        const row = document.createElement('div');
        row.className = 'overview-row';

        const main = document.createElement('div');
        main.className = 'overview-main';
        const nameRow = document.createElement('div');
        nameRow.className = 'pane-title-row';
        const ic = makeIcon(def.icon);
        if (ic) nameRow.appendChild(ic);
        const name = document.createElement('div');
        name.className = 'card-name';
        name.textContent = def.name;
        nameRow.appendChild(name);
        const desc = document.createElement('div');
        desc.className = 'overview-desc';
        desc.textContent = def.description || '';
        main.append(nameRow, desc);
        const openDetail = () => {
          selectedSettingsTab = def.id;
          renderSettingsModal(container);
        };
        main.addEventListener('click', openDetail);

        const right = document.createElement('div');
        right.className = 'overview-right';
        if (cardAction) {
          const openBtn = document.createElement('button');
          openBtn.className = 'btn primary';
          openBtn.textContent = cardAction.label;
          openBtn.addEventListener('click', cardAction.onClick);
          right.appendChild(openBtn);
        }
        right.appendChild(
          makeSwitch(enabled, `启用${def.name}`, (val) => {
            config.setEnabled(def.id, val);
            renderSettingsModal(container);
          }),
        );
        const chev = document.createElement('span');
        chev.className = 'chev';
        chev.textContent = '›';
        chev.addEventListener('click', openDetail);
        right.appendChild(chev);

        row.append(main, right);
        pane.appendChild(row);
      }

      const updTitle = document.createElement('div');
      updTitle.className = 'pane-section-title';
      updTitle.textContent = '插件更新';
      pane.appendChild(updTitle);

      const updCard = document.createElement('div');
      updCard.className = 'card';
      const autoRow = document.createElement('div');
      autoRow.className = 'field';
      const autoLabelBox = document.createElement('div');
      autoLabelBox.style.flex = '1';
      const autoLbl = document.createElement('label');
      autoLbl.textContent = '自动检查更新';
      const autoHint = document.createElement('div');
      autoHint.className = 'field-hint';
      autoHint.textContent = '跟踪 GitHub main 分支；开启后发现新版会在右上角浮条显示更新按钮';
      autoLabelBox.append(autoLbl, autoHint);
      autoRow.append(
        autoLabelBox,
        makeSwitch(Boolean(config.getUi().autoCheckUpdate), '自动检查更新', (val) => {
          config.updateUi({ autoCheckUpdate: val });
          syncUpdateDockBtn();
          scheduleAutoCheck();
          if (val && !updateState.checkedAt) void checkForUpdate();
        }),
      );
      updCard.appendChild(autoRow);

      const updActionWrap = document.createElement('div');
      updActionWrap.className = 'fields';
      const updBar = document.createElement('div');
      updBar.className = 'between';
      const updInfo = document.createElement('div');
      updInfo.className = 'row';
      const curVer = shortSha(updateState.currentSha || meta.commitSha) || meta.extHash || '?';
      const curEl = document.createElement('span');
      curEl.className = 'muted';
      curEl.style.fontSize = '11.5px';
      curEl.textContent = `当前 ${curVer}`;
      updInfo.appendChild(curEl);

      const statusBadge = document.createElement('span');
      if (updateState.phase === 'checking') {
        statusBadge.className = 'badge';
        statusBadge.textContent = '检查中…';
      } else if (updateState.phase === 'updating') {
        statusBadge.className = 'badge accent';
        statusBadge.textContent = '更新中…';
      } else if (updateState.phase === 'done') {
        statusBadge.className = 'badge ok';
        statusBadge.textContent = '已更新';
      } else if (updateState.hasUpdate) {
        statusBadge.className = 'badge accent';
        statusBadge.textContent =
          typeof updateState.behindBy === 'number' && updateState.behindBy > 0
            ? `可更新 · ${updateState.behindBy} 个提交`
            : `可更新 · ${shortSha(updateState.latestSha)}`;
      } else if (updateState.status === 'up_to_date') {
        statusBadge.className = 'badge ok';
        statusBadge.textContent = '已是最新';
      } else if (updateState.status === 'ahead') {
        statusBadge.className = 'badge warn';
        statusBadge.textContent = `本地领先 ${updateState.localAheadBy} 个提交`;
      } else if (updateState.status === 'diverged') {
        statusBadge.className = 'badge warn';
        statusBadge.textContent = '与远端已分叉';
      } else if (updateState.status === 'local_only') {
        statusBadge.className = 'badge';
        statusBadge.textContent = '本地未推送提交';
      }
      if (statusBadge.textContent) updInfo.appendChild(statusBadge);

      const updBtns = document.createElement('div');
      updBtns.className = 'row';
      const checkBtn = document.createElement('button');
      checkBtn.className = 'btn';
      checkBtn.textContent = updateState.phase === 'checking' ? '检查中…' : '检查更新';
      checkBtn.disabled = updateState.phase === 'checking' || updateState.phase === 'updating';
      checkBtn.addEventListener('click', () => void checkForUpdate());
      updBtns.appendChild(checkBtn);
      if (updateState.hasUpdate && updateState.canApply) {
        const applyBtn = document.createElement('button');
        applyBtn.className = 'btn primary';
        applyBtn.textContent = updateState.phase === 'updating' ? '更新中…' : '立即更新';
        applyBtn.disabled = updateState.phase === 'updating';
        applyBtn.addEventListener('click', () => void applyUpdate());
        updBtns.appendChild(applyBtn);
      }
      updBar.append(updInfo, updBtns);
      updActionWrap.appendChild(updBar);

      if (updateState.hasUpdate && updateState.commits.length > 0) {
        const cl = document.createElement('div');
        cl.className = 'commit-list';
        for (const c of updateState.commits) {
          const cr = document.createElement('div');
          cr.className = 'commit-row';
          const cs = document.createElement('span');
          cs.className = 'commit-sha';
          cs.textContent = c.sha;
          const cm = document.createElement('span');
          cm.className = 'commit-msg';
          cm.textContent = c.message;
          cr.append(cs, cm);
          cl.appendChild(cr);
        }
        updActionWrap.appendChild(cl);
      }
      if (updateState.blockReason) {
        const bm = document.createElement('div');
        bm.className = 'status-msg';
        bm.textContent = updateState.blockReason;
        updActionWrap.appendChild(bm);
      }
      if (updateState.error) {
        const em = document.createElement('div');
        em.className = 'status-msg err';
        em.textContent = updateState.error;
        updActionWrap.appendChild(em);
      } else if (updateState.phase === 'done') {
        const dm = document.createElement('div');
        dm.className = 'status-msg ok';
        dm.textContent = `已更新至 ${shortSha(updateState.currentSha)}，T3 将自动刷新。`;
        updActionWrap.appendChild(dm);
      }
      updCard.appendChild(updActionWrap);
      pane.appendChild(updCard);

      const genTitle = document.createElement('div');
      genTitle.className = 'pane-section-title';
      genTitle.textContent = '通用';
      pane.appendChild(genTitle);

      const genCard = document.createElement('div');
      genCard.className = 'card';
      const genBtns = document.createElement('div');
      genBtns.className = 'row';
      const msgEl = document.createElement('div');
      msgEl.className = 'status-msg';

      const resetPosBtn = document.createElement('button');
      resetPosBtn.className = 'btn';
      resetPosBtn.textContent = '重置浮条位置';
      resetPosBtn.addEventListener('click', () => {
        config.updateUi({ x: null, right: null, y: null });
        applyDockPosition();
        msgEl.textContent = '浮条位置已重置';
        msgEl.className = 'status-msg ok';
      });

      const exportBtn = document.createElement('button');
      exportBtn.className = 'btn';
      exportBtn.textContent = '导出配置';
      exportBtn.addEventListener('click', () => {
        const blob = new Blob([config.exportJson()], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 't3-plugins-config.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });

      const importBtn = document.createElement('button');
      importBtn.className = 'btn';
      importBtn.textContent = '导入配置';
      importBtn.addEventListener('click', () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'application/json';
        input.addEventListener('change', async () => {
          const file = input.files?.[0];
          if (!file) return;
          try {
            config.importJson(await file.text());
            syncUpdateDockBtn();
            scheduleAutoCheck();
            renderSettingsModal(container);
            const nextMsg = container.querySelector('.status-msg');
            if (nextMsg) {
              nextMsg.textContent = '配置已导入';
              nextMsg.className = 'status-msg ok';
            }
          } catch (err) {
            msgEl.textContent = `导入失败: ${err.message}`;
            msgEl.className = 'status-msg err';
          }
        });
        input.click();
      });

      genBtns.append(resetPosBtn, exportBtn, importBtn);
      genCard.append(genBtns, msgEl);
      pane.appendChild(genCard);
    } else {
      const def = ordered.find((p) => p.id === selectedSettingsTab);
      const enabled = config.isEnabled(def.id);
      const settings = config.getSettings(def.id);
      const cardAction = enabled ? cardActions.get(def.id) : null;
      const schema = Array.isArray(def.settingsSchema) ? def.settingsSchema : [];

      const pHead = document.createElement('div');
      pHead.className = 'pane-head';
      const titleBox = document.createElement('div');
      titleBox.style.minWidth = '0';
      const titleRow = document.createElement('div');
      titleRow.className = 'pane-title-row';
      const ic = makeIcon(def.icon);
      if (ic) titleRow.appendChild(ic);
      const title = document.createElement('h4');
      title.className = 'pane-title';
      title.textContent = def.name;
      titleRow.appendChild(title);
      const desc = document.createElement('div');
      desc.className = 'card-desc';
      desc.textContent = def.description || '';
      titleBox.append(titleRow, desc);
      pHead.append(
        titleBox,
        makeSwitch(enabled, `启用${def.name}`, (val) => {
          config.setEnabled(def.id, val);
          renderSettingsModal(container);
        }),
      );
      pane.appendChild(pHead);

      if (!enabled) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = '已停用，开启右上角开关后可配置与使用。';
        pane.appendChild(empty);
      } else {
        if (cardAction) {
          const actRow = document.createElement('div');
          actRow.className = 'row';
          const openBtn = document.createElement('button');
          openBtn.className = 'btn primary';
          openBtn.textContent = cardAction.label;
          openBtn.addEventListener('click', cardAction.onClick);
          actRow.appendChild(openBtn);
          pane.appendChild(actRow);
        }

        if (schema.length > 0) {
          const card = document.createElement('div');
          card.className = 'card';
          const fields = document.createElement('div');
          fields.className = 'fields';
          for (const field of schema) {
            const row = document.createElement('div');
            row.className = 'field';
            const label = document.createElement('label');
            label.textContent = field.label;
            if (field.hint) {
              const labelBox = document.createElement('div');
              labelBox.style.flex = '1';
              labelBox.style.minWidth = '0';
              const hint = document.createElement('div');
              hint.className = 'field-hint';
              hint.textContent = field.hint;
              labelBox.append(label, hint);
              row.appendChild(labelBox);
            } else {
              row.appendChild(label);
            }

            if (field.type === 'boolean') {
              row.appendChild(
                makeSwitch(Boolean(settings[field.key]), field.label, (val) => {
                  config.updateSetting(def.id, field.key, val);
                }),
              );
            } else if (field.type === 'select') {
              const sel = document.createElement('select');
              for (const opt of field.options || []) {
                const o = document.createElement('option');
                o.value = opt.value;
                o.textContent = opt.label;
                sel.appendChild(o);
              }
              sel.value = String(settings[field.key] ?? field.default ?? '');
              sel.addEventListener('change', () => config.updateSetting(def.id, field.key, sel.value));
              row.appendChild(sel);
            } else if (field.type === 'number') {
              const inp = document.createElement('input');
              inp.type = 'number';
              if (field.min !== undefined) inp.min = String(field.min);
              if (field.max !== undefined) inp.max = String(field.max);
              if (field.step !== undefined) inp.step = String(field.step);
              inp.value = String(settings[field.key] ?? field.default ?? 0);
              inp.addEventListener('change', () => {
                const num = Number(inp.value);
                if (Number.isFinite(num)) config.updateSetting(def.id, field.key, num);
              });
              row.appendChild(inp);
            } else {
              const inp = document.createElement('input');
              inp.type = 'text';
              inp.value = String(settings[field.key] ?? field.default ?? '');
              if (field.placeholder) inp.placeholder = field.placeholder;
              inp.addEventListener('change', () => config.updateSetting(def.id, field.key, inp.value));
              row.appendChild(inp);
            }
            fields.appendChild(row);
          }
          const actions = document.createElement('div');
          actions.className = 'row';
          actions.style.marginTop = '4px';
          const resetBtn = document.createElement('button');
          resetBtn.className = 'btn';
          resetBtn.textContent = '恢复默认';
          resetBtn.addEventListener('click', () => {
            config.resetPlugin(def.id);
            renderSettingsModal(container);
          });
          actions.appendChild(resetBtn);
          fields.appendChild(actions);
          card.appendChild(fields);
          pane.appendChild(card);
        } else if (!cardAction) {
          const empty = document.createElement('div');
          empty.className = 'empty';
          empty.textContent = '该插件暂无可配置项。';
          pane.appendChild(empty);
        }
      }
    }

    shell.append(nav, pane);
    modal.appendChild(shell);

    const foot = document.createElement('div');
    foot.className = 'modal-foot';
    const info = document.createElement('span');
    info.textContent = `T3 ${meta.t3Version || '?'} · ext ${meta.extHash || '?'} · RPC 连接 ${store.getRpcSocketCount()}`;
    foot.appendChild(info);
    modal.appendChild(foot);
    container.appendChild(modal);
  }

  function openSettingsModal(targetTab) {
    closePopover();
    closeModal();
    selectedSettingsTab =
      typeof targetTab === 'string' && plugins.some((p) => p.id === targetTab) ? targetTab : 'overview';
    activeModalId = 'settings';
    backdrop.hidden = false;
    renderSettingsModal(backdrop);
    void probeHelperStatus();
    if (config.getUi().autoCheckUpdate && Date.now() - updateState.checkedAt > 5 * 60 * 1000) {
      void checkForUpdate({ silent: true });
    }
  }

  settingsBtn.addEventListener('click', () => openSettingsModal());
  updateDockBtn.addEventListener('click', () => {
    if (updateState.canApply) void applyUpdate({ openOnError: true });
    else openSettingsModal('overview');
  });

  const themeObserver = new MutationObserver(() => {
    host.setAttribute('data-theme', detectTheme());
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme'],
  });
  window.addEventListener('resize', () => {
    applyDockPosition();
    if (!popover.hidden) positionPopover();
  });

  function mount() {
    const attach = () => {
      if (!document.body) return;
      document.body.appendChild(host);
      applyDockPosition();
    };
    if (document.body) attach();
    else window.addEventListener('DOMContentLoaded', attach, { once: true });
    installDrag();
    syncUpdateDockBtn();
    scheduleAutoCheck();
  }

  return {
    mount,
    setDockSlot(id, node) {
      const prev = slotNodes.get(id);
      if (prev && prev.parentNode) prev.remove();
      slotNodes.delete(id);
      if (node) {
        slotNodes.set(id, node);
        slotsEl.appendChild(node);
      }
    },
    setCardAction(id, action) {
      if (action) cardActions.set(id, action);
      else cardActions.delete(id);
    },
    togglePopover(id, renderFn) {
      if (activePopoverId === id && !popover.hidden) {
        closePopover();
        return false;
      }
      closeModal();
      activePopoverId = id;
      popover.innerHTML = '';
      renderFn(popover);
      popover.hidden = false;
      positionPopover();
      return true;
    },
    isPopoverOpen: (id) => activePopoverId === id && !popover.hidden,
    updatePopover(id, renderFn) {
      if (activePopoverId !== id || popover.hidden) return;
      popover.innerHTML = '';
      renderFn(popover);
      positionPopover();
    },
    closePopover(id) {
      if (!id || activePopoverId === id) closePopover();
    },
    openModal(id, renderFn, onClose) {
      closePopover();
      closeModal();
      activeModalId = id;
      modalOnClose = onClose || null;
      backdrop.hidden = false;
      renderFn(backdrop);
    },
    closeModal(id) {
      if (!id || activeModalId === id) closeModal();
    },
    openSettings: openSettingsModal,
  };
}
