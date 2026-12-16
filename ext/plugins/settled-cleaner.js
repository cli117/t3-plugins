import { classifySettledThread } from './settled-core.js';

const REASON_LABEL = {
  expired: '超期',
  keyword: '关键词',
  short: '极短',
};

function fmtAge(days) {
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} 小时前`;
  return `${days.toFixed(days >= 10 ? 0 : 1)} 天前`;
}

export const settledCleanerPlugin = {
  id: 'settled-cleaner',
  name: 'Settled 批量归档',
  description: '按超期天数、测试关键词与极短条目筛选 Settled 会话并一键批量归档（可随时在设置 → 已归档会话中恢复）。',
  defaultEnabled: false,
  settingsSchema: [
    {
      key: 'maxAgeDays',
      label: '超过多少天算过期',
      hint: '填 0 表示关闭',
      type: 'number',
      default: 7,
      min: 0,
      max: 365,
      step: 1,
    },
    {
      key: 'keywords',
      label: '测试/无意义标题关键词',
      type: 'string',
      default: 'test,tmp,temp,demo,hello,你好,测试,调试,试一下',
    },
    {
      key: 'maxItems',
      label: '极短会话最多几条记录',
      hint: '填 0 表示关闭',
      type: 'number',
      default: 4,
      min: 0,
      max: 50,
      step: 1,
    },
    {
      key: 'skipPinned',
      label: '保护置顶会话',
      type: 'boolean',
      default: true,
    },
    {
      key: 'skipOpenPr',
      label: '保护有未关闭 PR 的会话',
      type: 'boolean',
      default: true,
    },
  ],

  mount({ store, ui, getSettings }) {
    let settings = getSettings();
    let activeTab = 'matched'; // 'matched' | 'expired' | 'trivial' | 'all'
    let envFilter = 'all'; // 'all' | String(socketId)
    const selected = new Set();
    let loading = false;
    let busy = false;
    let confirmPending = false;
    let statusText = '';
    let statusKind = '';
    let modalEl = null;

    function getRows() {
      const currentThreadId = store.getRoute().threadId;
      return store
        .listSettledThreads()
        .map((thread) => ({
          thread,
          envLabel: store.getEnvironment(thread.__socketId)?.label || '',
          project: store.getProjectName(thread.__socketId, thread.projectId),
          info: classifySettledThread(thread, settings, { currentThreadId }),
        }))
        .sort((a, b) => b.info.ageDays - a.info.ageDays);
    }

    function filterRows(rows) {
      if (activeTab === 'expired') return rows.filter((r) => !r.info.protected && r.info.isExpired);
      if (activeTab === 'trivial') return rows.filter((r) => !r.info.protected && r.info.isTrivial);
      if (activeTab === 'matched') return rows.filter((r) => !r.info.protected && r.info.reasons.length > 0);
      return rows;
    }

    function renderModal(container) {
      modalEl = container;
      const envs = store.listEnvironments();
      if (envFilter !== 'all' && !envs.some((e) => String(e.socketId) === envFilter)) {
        envFilter = 'all';
      }
      const multiEnv = envs.length > 1;
      const allRows = getRows();
      const scopedRows =
        envFilter === 'all' ? allRows : allRows.filter((r) => String(r.thread.__socketId) === envFilter);
      const visible = filterRows(scopedRows);
      const validKeys = new Set(allRows.filter((r) => !r.info.protected).map((r) => r.thread.__key));
      for (const k of [...selected]) {
        if (!validKeys.has(k)) selected.delete(k);
      }

      const matchedCount = scopedRows.filter((r) => !r.info.protected && r.info.reasons.length > 0).length;
      const expiredCount = scopedRows.filter((r) => !r.info.protected && r.info.isExpired).length;
      const trivialCount = scopedRows.filter((r) => !r.info.protected && r.info.isTrivial).length;
      const olderCount = store.getOlderSettledCount();

      container.innerHTML = '';
      const modal = document.createElement('div');
      modal.className = 'modal';

      const head = document.createElement('div');
      head.className = 'modal-head';
      head.innerHTML = `<h3 class="modal-title">Settled 批量归档</h3><div class="row"><button class="btn" data-load>加载更早</button><button class="btn" data-cfg>规则</button><button class="btn" data-close>关闭</button></div>`;
      const loadBtn = head.querySelector('[data-load]');
      loadBtn.textContent = olderCount > 0 ? `加载更早 (${olderCount})` : '加载更早';
      loadBtn.disabled = busy || loading;
      loadBtn.addEventListener('click', async () => {
        busy = true;
        confirmPending = false;
        statusText = '正在加载更早的 Settled 会话…';
        statusKind = '';
        renderModal(container);
        const { loaded, errors } = await store.loadOlderSettled({ maxPages: 10, pageSize: 50 });
        busy = false;
        if (errors.length > 0) {
          statusText = `已加载 ${loaded} 条，部分失败: ${errors[0]}`;
          statusKind = 'err';
        } else {
          statusText = loaded > 0 ? `新加载了 ${loaded} 条更早的 Settled 会话` : '没有更早的 Settled 会话了';
          statusKind = 'ok';
        }
        if (modalEl) renderModal(modalEl);
      });
      head.querySelector('[data-cfg]').addEventListener('click', () => ui.openSettings('settled-cleaner'));
      head.querySelector('[data-close]').addEventListener('click', () => ui.closeModal('settled-cleaner'));
      modal.appendChild(head);

      const body = document.createElement('div');
      body.className = 'modal-body';

      const bar = document.createElement('div');
      bar.className = 'between';
      const tabs = document.createElement('div');
      tabs.className = 'tabs';
      for (const [id, text] of [
        ['matched', `命中 (${matchedCount})`],
        ['expired', `超期 (${expiredCount})`],
        ['trivial', `测试/极短 (${trivialCount})`],
        ['all', `全部 (${scopedRows.length})`],
      ]) {
        const t = document.createElement('button');
        t.className = `tab ${activeTab === id ? 'active' : ''}`;
        t.textContent = text;
        t.addEventListener('click', () => {
          activeTab = id;
          confirmPending = false;
          renderModal(container);
        });
        tabs.appendChild(t);
      }

      const selBtns = document.createElement('div');
      selBtns.className = 'row';
      if (multiEnv) {
        const envSel = document.createElement('select');
        envSel.className = 'select-sm';
        envSel.title = '按环境筛选';
        const allOpt = document.createElement('option');
        allOpt.value = 'all';
        allOpt.textContent = '全部环境';
        envSel.appendChild(allOpt);
        for (const env of envs) {
          const opt = document.createElement('option');
          opt.value = String(env.socketId);
          opt.textContent = env.label;
          envSel.appendChild(opt);
        }
        envSel.value = envFilter;
        envSel.addEventListener('change', () => {
          envFilter = envSel.value;
          confirmPending = false;
          renderModal(container);
        });
        selBtns.appendChild(envSel);
      }
      const selectAllBtn = document.createElement('button');
      selectAllBtn.className = 'btn';
      selectAllBtn.textContent = '全选当前';
      selectAllBtn.disabled = busy;
      selectAllBtn.addEventListener('click', () => {
        for (const r of visible) {
          if (!r.info.protected) selected.add(r.thread.__key);
        }
        confirmPending = false;
        renderModal(container);
      });
      const clearSelBtn = document.createElement('button');
      clearSelBtn.className = 'btn';
      clearSelBtn.textContent = '清空勾选';
      clearSelBtn.disabled = busy;
      clearSelBtn.addEventListener('click', () => {
        selected.clear();
        confirmPending = false;
        renderModal(container);
      });
      selBtns.append(selectAllBtn, clearSelBtn);
      bar.append(tabs, selBtns);
      body.appendChild(bar);

      const list = document.createElement('div');
      list.className = 'thread-list';
      if (visible.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = loading && allRows.length === 0
          ? '正在加载 Settled 会话…'
          : scopedRows.length === 0
            ? olderCount > 0
              ? `当前窗口未加载到 Settled 会话（还有 ${olderCount} 条更早，可点击右上角「加载更早」）`
              : '当前未加载到 Settled 会话（可点击右上角「加载更早」）'
            : '当前筛选下没有匹配的会话';
        list.appendChild(empty);
      } else {
        for (const row of visible) {
          const item = document.createElement('div');
          item.className = `thread-item ${row.info.protected ? 'protected' : ''}`;

          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.disabled = busy || row.info.protected;
          cb.checked = selected.has(row.thread.__key);
          cb.style.marginTop = '3px';
          cb.addEventListener('change', () => {
            if (cb.checked) selected.add(row.thread.__key);
            else selected.delete(row.thread.__key);
            confirmPending = false;
            renderModal(container);
          });

          const meta = document.createElement('div');
          meta.className = 'thread-meta';
          const title = document.createElement('div');
          title.className = 'thread-title';
          title.textContent = row.thread.title || '(无标题)';
          title.title = `${row.thread.title || ''}\n点击跳转`;
          title.addEventListener('click', () => {
            store.navigateToThread(row.thread);
            ui.closeModal('settled-cleaner');
          });

          const sub = document.createElement('div');
          sub.className = 'thread-sub';
          if (multiEnv && row.envLabel) {
            const eb = document.createElement('span');
            eb.className = 'badge accent';
            eb.textContent = row.envLabel;
            sub.appendChild(eb);
          }
          const bits = [];
          if (row.project) bits.push(row.project);
          bits.push(fmtAge(row.info.ageDays));
          if (row.info.itemCount !== null) bits.push(`${row.info.itemCount} 条`);
          const txt = document.createElement('span');
          txt.textContent = bits.join(' · ');
          sub.appendChild(txt);

          for (const r of row.info.reasons) {
            const b = document.createElement('span');
            b.className = 'badge warn';
            b.textContent = REASON_LABEL[r] || r;
            sub.appendChild(b);
          }
          for (const s of row.info.skipReasons) {
            const b = document.createElement('span');
            b.className = 'badge';
            b.textContent = `跳过: ${s}`;
            sub.appendChild(b);
          }

          meta.append(title, sub);
          item.append(cb, meta);
          list.appendChild(item);
        }
      }
      body.appendChild(list);

      if (statusText) {
        const st = document.createElement('div');
        st.className = `status-msg ${statusKind}`;
        st.textContent = statusText;
        body.appendChild(st);
      }

      modal.appendChild(body);

      const foot = document.createElement('div');
      foot.className = 'modal-foot';
      const hint = document.createElement('span');
      hint.textContent = '归档可逆：可在 T3「设置 → 已归档会话」随时恢复';
      const footBtns = document.createElement('div');
      footBtns.className = 'row';

      if (confirmPending) {
        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'btn';
        cancelBtn.textContent = '取消';
        cancelBtn.addEventListener('click', () => {
          confirmPending = false;
          renderModal(container);
        });
        const goBtn = document.createElement('button');
        goBtn.className = 'btn danger';
        goBtn.textContent = `确认归档 ${selected.size} 条`;
        goBtn.disabled = busy;
        goBtn.addEventListener('click', async () => {
          const targets = allRows.filter((r) => selected.has(r.thread.__key)).map((r) => r.thread);
          busy = true;
          confirmPending = false;
          let ok = 0;
          const failed = [];
          for (let i = 0; i < targets.length; i++) {
            statusText = `正在归档 ${i + 1} / ${targets.length}…`;
            statusKind = '';
            if (modalEl) renderModal(modalEl);
            try {
              await store.archiveThread(targets[i]);
              selected.delete(targets[i].__key);
              ok++;
            } catch (err) {
              failed.push(`${targets[i].title || targets[i].id}: ${err.message}`);
            }
          }
          busy = false;
          if (failed.length > 0) {
            statusText = `完成：成功 ${ok} 条，失败 ${failed.length} 条（${failed[0]}）`;
            statusKind = 'err';
          } else {
            statusText = `已归档 ${ok} 条会话`;
            statusKind = 'ok';
          }
          if (modalEl) renderModal(modalEl);
        });
        footBtns.append(cancelBtn, goBtn);
      } else {
        const archiveBtn = document.createElement('button');
        archiveBtn.className = 'btn primary';
        archiveBtn.textContent = `归档已选 (${selected.size})`;
        archiveBtn.disabled = busy || selected.size === 0;
        archiveBtn.addEventListener('click', () => {
          confirmPending = true;
          renderModal(container);
        });
        footBtns.appendChild(archiveBtn);
      }

      foot.append(hint, footBtns);
      modal.appendChild(foot);
      container.appendChild(modal);
    }

    function open() {
      statusText = '';
      statusKind = '';
      confirmPending = false;
      loading = true;
      ui.openModal('settled-cleaner', renderModal, () => {
        modalEl = null;
      });
      void store.ensureShellHydrated().finally(() => {
        loading = false;
        if (modalEl && !busy) renderModal(modalEl);
      });
    }

    const unsub = store.on('shell:change', () => {
      if (modalEl && !busy) renderModal(modalEl);
    });
    ui.setCardAction('settled-cleaner', { label: '打开清理面板', onClick: open });

    return {
      onSettingsChange(next) {
        settings = next;
        if (modalEl) renderModal(modalEl);
      },
      unmount() {
        unsub();
        ui.closeModal('settled-cleaner');
        ui.setCardAction('settled-cleaner', null);
      },
    };
  },
};
