import { decodeShellEnvelope, decodeThreadEnvelope } from './compact.js';

export function getRoutePath(
  loc = location,
  isDesktop = typeof window !== 'undefined' && window.desktopBridge !== undefined,
) {
  if (isDesktop) {
    const hash = String(loc.hash || '');
    const afterHash = hash.startsWith('#') ? hash.slice(1).split('#')[0] : '';
    return afterHash || '/';
  }
  return String(loc.pathname || '/');
}

export function parseRoute(pathname) {
  const parts = String(pathname || '/').split('?')[0].split('/').filter(Boolean);
  if (parts.length === 0) return { kind: 'home', environmentId: null, threadId: null };
  if (parts[0] === 'linked' && parts.length >= 4) {
    return { kind: 'thread', environmentId: parts[2], threadId: decodeURIComponent(parts[3]) };
  }
  if (parts[0] === 'threads' && parts.length >= 3) {
    return { kind: 'thread', environmentId: parts[1], threadId: decodeURIComponent(parts[2]) };
  }
  if (['settings', 'draft', 'new', 'usage', 'workflows', 'issues', 'pull-requests', 'worktrees'].includes(parts[0])) {
    return { kind: parts[0], environmentId: null, threadId: null };
  }
  if (parts.length >= 2) {
    return { kind: 'thread', environmentId: parts[0], threadId: decodeURIComponent(parts[1]) };
  }
  return { kind: 'other', environmentId: null, threadId: null };
}

export function createStore(wsHook) {
  const handlers = new Map();
  const requestsBySocket = new Map(); // socketId -> Map<reqKey, { kind, threadId? }>
  const envBySocket = new Map(); // socketId -> { environmentId, label }
  const projectsByKey = new Map(); // `${socketId}:${projectId}` -> project
  const threadsByKey = new Map(); // `${socketId}:${threadId}` -> threadRecord
  const olderSettledBySocket = new Map(); // socketId -> { count, loadedAll }
  const lastSnapshotByThread = new Map(); // threadId -> { projection, at }
  const hydratedShellSockets = new Set();
  const shellHydrateState = new Map(); // socketId -> { inflight, attempts, nextRetryAt }
  const envFetchedSockets = new Set();
  const hydratedThreads = new Set(); // `${socketId}:${threadId}`
  const threadHydrateState = new Map(); // `${socketId}:${threadId}` -> { inflight, attempts, nextRetryAt }
  const MAX_HYDRATE_ATTEMPTS = 2;
  let started = false;
  let route = parseRoute(getRoutePath());

  function on(event, fn) {
    let set = handlers.get(event);
    if (!set) {
      set = new Set();
      handlers.set(event, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  function emit(event, detail) {
    const set = handlers.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(detail);
      } catch (err) {
        console.error(`[t3-plugins] store handler error (${event}):`, err);
      }
    }
  }

  function getReqMap(socketId) {
    let map = requestsBySocket.get(socketId);
    if (!map) {
      map = new Map();
      requestsBySocket.set(socketId, map);
    }
    return map;
  }

  function upsertThread(socketId, raw, location) {
    if (!raw || typeof raw.id !== 'string') return;
    const key = `${socketId}:${raw.id}`;
    if (location === 'archive' || raw.archivedAt != null || raw.deletedAt != null) {
      threadsByKey.delete(key);
      return;
    }
    threadsByKey.set(key, { ...raw, __socketId: socketId, __key: key });
  }

  function handleShellValue(socketId, value, req) {
    const env = decodeShellEnvelope(value);
    if (!env || typeof env !== 'object') return;
    if (env.kind === 'snapshot' && env.snapshot) {
      const snap = env.snapshot;
      // Enrichment snapshots only update repository identity for projects (threads is always []).
      if (Array.isArray(env.resolvedRepositoryIdentityRoots)) {
        if (Array.isArray(snap.projects)) {
          for (const p of snap.projects) {
            if (p && typeof p.id === 'string') {
              projectsByKey.set(`${socketId}:${p.id}`, { ...p, __socketId: socketId });
            }
          }
          emit('shell:change', { socketId });
        }
        return;
      }
      if (req) req.sawSnapshot = true;
      hydratedShellSockets.add(socketId);
      for (const k of [...projectsByKey.keys()]) {
        if (k.startsWith(`${socketId}:`)) projectsByKey.delete(k);
      }
      for (const k of [...threadsByKey.keys()]) {
        if (k.startsWith(`${socketId}:`)) threadsByKey.delete(k);
      }
      if (Array.isArray(snap.projects)) {
        for (const p of snap.projects) {
          if (p && typeof p.id === 'string') {
            projectsByKey.set(`${socketId}:${p.id}`, { ...p, __socketId: socketId });
          }
        }
      }
      if (Array.isArray(snap.threads)) {
        for (const t of snap.threads) upsertThread(socketId, t, 'active');
      }
      const olderCount = Array.isArray(snap.olderSettled?.counts)
        ? snap.olderSettled.counts.reduce((sum, c) => sum + (Number(c?.count) || 0), 0)
        : null;
      olderSettledBySocket.set(socketId, {
        count: olderCount,
        loadedAll: olderCount === 0,
      });
      emit('shell:change', { socketId });
    } else if (env.kind === 'project.updated' && env.project?.id) {
      projectsByKey.set(`${socketId}:${env.project.id}`, { ...env.project, __socketId: socketId });
      emit('shell:change', { socketId });
    } else if (env.kind === 'project.removed' && env.projectId) {
      projectsByKey.delete(`${socketId}:${env.projectId}`);
      emit('shell:change', { socketId });
    } else if (env.kind === 'thread.updated' && env.thread?.id) {
      upsertThread(socketId, env.thread, env.location || 'active');
      emit('shell:change', { socketId });
    } else if (env.kind === 'thread.patched' && env.threadId && env.patch) {
      const key = `${socketId}:${env.threadId}`;
      const existing = threadsByKey.get(key);
      if (existing) {
        const merged = { ...existing, ...env.patch };
        if (env.location === 'archive' || merged.archivedAt != null || merged.deletedAt != null) {
          threadsByKey.delete(key);
        } else {
          threadsByKey.set(key, merged);
        }
        emit('shell:change', { socketId });
      }
    } else if (env.kind === 'thread.removed' && env.threadId) {
      threadsByKey.delete(`${socketId}:${env.threadId}`);
      emit('shell:change', { socketId });
    } else if (env.kind === 'synchronized' && req && !req.sawSnapshot && !hydratedShellSockets.has(socketId)) {
      void hydrateShell(socketId);
    }
  }

  function handleOlderSettledResult(socketId, value) {
    const decoded = decodeShellEnvelope(value);
    if (!decoded || !Array.isArray(decoded.threads)) return 0;
    for (const t of decoded.threads) upsertThread(socketId, t, 'active');
    emit('shell:change', { socketId });
    return decoded.threads.length;
  }

  function hydrateShell(socketId, { force = false } = {}) {
    if (!wsHook || hydratedShellSockets.has(socketId)) return Promise.resolve();
    const state = shellHydrateState.get(socketId) || { inflight: null, attempts: 0, nextRetryAt: 0 };
    if (state.inflight) return state.inflight;
    if (!force && (state.attempts >= MAX_HYDRATE_ATTEMPTS || Date.now() < state.nextRetryAt)) {
      return Promise.resolve();
    }
    shellHydrateState.set(socketId, state);
    state.inflight = wsHook
      .rpcFirstChunk(
        socketId,
        'orchestration.subscribeShell',
        { omitIdleSubagents: true, compactShell: true, compactIds: true },
        (v) => v && typeof v === 'object' && v.kind === 'snapshot' && !Array.isArray(v.resolvedRepositoryIdentityRoots),
      )
      .then((snapEnv) => {
        shellHydrateState.delete(socketId);
        handleShellValue(socketId, snapEnv);
      })
      .catch((err) => {
        state.attempts += 1;
        state.nextRetryAt = Date.now() + 30000 * state.attempts;
        console.warn('[t3-plugins] hydrateShell failed:', err?.message || err);
      })
      .finally(() => {
        state.inflight = null;
      });
    return state.inflight;
  }

  function hydrateThread(socketId, threadId) {
    if (!wsHook || !threadId) return;
    const key = `${socketId}:${threadId}`;
    if (hydratedThreads.has(key)) return;
    const state = threadHydrateState.get(key) || { inflight: false, attempts: 0, nextRetryAt: 0 };
    if (state.inflight || state.attempts >= MAX_HYDRATE_ATTEMPTS || Date.now() < state.nextRetryAt) return;
    state.inflight = true;
    threadHydrateState.set(key, state);
    wsHook
      .rpcFirstChunk(
        socketId,
        'orchestration.subscribeThread',
        {
          threadId,
          acceptBoundedSnapshot: true,
          acceptCompactIds: true,
          acceptCompactItemBodies: true,
          acceptPrunedOffWindowMessages: true,
        },
        (v) => v && typeof v === 'object' && v.kind === 'snapshot',
      )
      .then((snapEnv) => {
        threadHydrateState.delete(key);
        handleThreadValue(socketId, threadId, snapEnv, Date.now());
      })
      .catch((err) => {
        state.attempts += 1;
        state.nextRetryAt = Date.now() + 30000 * state.attempts;
        console.warn('[t3-plugins] hydrateThread failed:', err?.message || err);
      })
      .finally(() => {
        state.inflight = false;
      });
  }

  function handleThreadValue(socketId, threadId, value, at, req) {
    const env = decodeThreadEnvelope(value);
    if (!env || typeof env !== 'object') return;
    if (env.kind === 'snapshot' && env.projection) {
      if (req) req.sawSnapshot = true;
      hydratedThreads.add(`${socketId}:${threadId}`);
      const hasMoreHistory = env.hasMoreHistory === true || Boolean(req?.deferredWork);
      lastSnapshotByThread.delete(threadId);
      lastSnapshotByThread.set(threadId, { projection: env.projection, at, hasMoreHistory });
      if (lastSnapshotByThread.size > 20) {
        lastSnapshotByThread.delete(lastSnapshotByThread.keys().next().value);
      }
      emit('thread:snapshot', {
        socketId,
        threadId,
        projection: env.projection,
        hasMoreHistory,
        at,
      });
    } else if (env.kind === 'synchronized') {
      if (req && !req.sawSnapshot && !hydratedThreads.has(`${socketId}:${threadId}`)) {
        hydrateThread(socketId, threadId);
      }
    } else if (env.kind === 'event' && env.event) {
      if (req && req.resumed && !req.sawSnapshot && !hydratedThreads.has(`${socketId}:${threadId}`)) {
        hydrateThread(socketId, threadId);
      }
      emit('thread:event', { socketId, threadId, event: env.event, at });
    } else if (env.kind === 'text-delta') {
      if (req && req.resumed && !req.sawSnapshot && !hydratedThreads.has(`${socketId}:${threadId}`)) {
        hydrateThread(socketId, threadId);
      }
      emit('thread:delta', { socketId, threadId, delta: env, at });
    }
  }

  function onWs(item) {
    if (item.kind === 'close') {
      requestsBySocket.delete(item.socketId);
      envBySocket.delete(item.socketId);
      olderSettledBySocket.delete(item.socketId);
      hydratedShellSockets.delete(item.socketId);
      shellHydrateState.delete(item.socketId);
      envFetchedSockets.delete(item.socketId);
      for (const k of [...hydratedThreads]) {
        if (k.startsWith(`${item.socketId}:`)) hydratedThreads.delete(k);
      }
      for (const k of [...threadHydrateState.keys()]) {
        if (k.startsWith(`${item.socketId}:`)) threadHydrateState.delete(k);
      }
      for (const k of [...projectsByKey.keys()]) {
        if (k.startsWith(`${item.socketId}:`)) projectsByKey.delete(k);
      }
      for (const k of [...threadsByKey.keys()]) {
        if (k.startsWith(`${item.socketId}:`)) threadsByKey.delete(k);
      }
      emit('shell:change', { socketId: item.socketId });
      return;
    }

    const { socketId, msg, at } = item;
    if (!msg || typeof msg._tag !== 'string') return;

    if (item.kind === 'out') {
      if (msg._tag === 'Request' && msg.id !== undefined) {
        const key = String(msg.id);
        const reqMap = getReqMap(socketId);
        if (msg.tag === 'orchestration.subscribeShell') {
          reqMap.set(key, { kind: 'shell', sawSnapshot: false });
        } else if (msg.tag === 'orchestration.subscribeThread' && msg.payload?.threadId) {
          const threadId = msg.payload.threadId;
          const req = {
            kind: 'thread',
            threadId,
            sawSnapshot: false,
            resumed: msg.payload?.afterSequence !== undefined,
            deferredWork: Boolean(msg.payload?.acceptDeferredWork || msg.payload?.acceptDeferredTurns),
          };
          reqMap.set(key, req);
          if (req.resumed) {
            setTimeout(() => {
              if (requestsBySocket.get(socketId)?.get(key) === req && !req.sawSnapshot && !hydratedThreads.has(`${socketId}:${threadId}`)) {
                hydrateThread(socketId, threadId);
              }
            }, 300);
          }
        } else if (msg.tag === 'orchestration.getOlderSettledThreads') {
          reqMap.set(key, { kind: 'olderSettled' });
        } else if (msg.tag === 'server.getConfig') {
          reqMap.set(key, { kind: 'serverConfig' });
        } else if (msg.tag === 'server.getSettings') {
          reqMap.set(key, { kind: 'serverSettings' });
        }
      } else if (msg._tag === 'Interrupt' && msg.requestId !== undefined) {
        const reqMap = requestsBySocket.get(socketId);
        const key = String(msg.requestId);
        const req = reqMap?.get(key);
        if (req?.kind === 'thread') hydratedThreads.delete(`${socketId}:${req.threadId}`);
        reqMap?.delete(key);
      }
      return;
    }

    if (item.kind === 'in' && msg.requestId !== undefined) {
      const reqMap = requestsBySocket.get(socketId);
      const req = reqMap?.get(String(msg.requestId));
      if (!req) return;

      if (msg._tag === 'Chunk' && Array.isArray(msg.values)) {
        for (const v of msg.values) {
          if (req.kind === 'shell') handleShellValue(socketId, v, req);
          else if (req.kind === 'thread') handleThreadValue(socketId, req.threadId, v, at, req);
        }
      } else if (msg._tag === 'Exit') {
        reqMap.delete(String(msg.requestId));
        if (msg.exit?._tag === 'Success') {
          if (req.kind === 'olderSettled') {
            handleOlderSettledResult(socketId, msg.exit.value);
          } else if (req.kind === 'serverConfig') {
            applyEnvInfo(socketId, msg.exit.value?.environment, msg.exit.value?.settings?.environmentName);
          } else if (req.kind === 'serverSettings') {
            applyEnvInfo(socketId, null, msg.exit.value?.environmentName);
          }
        }
      }
    }
  }

  function applyEnvInfo(socketId, envInfo, customName) {
    const cleanName = typeof customName === 'string' && customName.trim() ? customName.trim() : null;
    const prev = envBySocket.get(socketId);
    const environmentId = envInfo?.environmentId || prev?.environmentId || null;
    const baseLabel = envInfo?.label || prev?.baseLabel || null;
    const nextCustom = cleanName || prev?.customName || null;
    const label = nextCustom || baseLabel || environmentId;
    if (!label) return;
    if (prev && prev.label === label && prev.environmentId === environmentId && prev.customName === nextCustom) return;
    envBySocket.set(socketId, { environmentId, baseLabel, customName: nextCustom, label });
    emit('shell:change', { socketId });
  }

  async function ensureEnvInfo(socketId) {
    if (!wsHook || envFetchedSockets.has(socketId)) return;
    const cur = envBySocket.get(socketId);
    if (cur?.customName && cur?.environmentId) {
      envFetchedSockets.add(socketId);
      return;
    }
    envFetchedSockets.add(socketId);
    try {
      const cfg = await wsHook.rpcCall(socketId, 'server.getConfig', {}, { timeoutMs: 5000 });
      applyEnvInfo(socketId, cfg?.environment, cfg?.settings?.environmentName);
    } catch {}
    if (!envBySocket.get(socketId)?.customName) {
      try {
        const settings = await wsHook.rpcCall(socketId, 'server.getSettings', {}, { timeoutMs: 5000 });
        applyEnvInfo(socketId, null, settings?.environmentName);
      } catch {}
    }
  }

  function checkRoute() {
    const next = parseRoute(getRoutePath());
    if (next.threadId !== route.threadId || next.environmentId !== route.environmentId || next.kind !== route.kind) {
      route = next;
      emit('route:change', route);
    }
  }

  function installRouteWatcher() {
    const origPush = history.pushState.bind(history);
    const origReplace = history.replaceState.bind(history);
    history.pushState = (...args) => {
      const res = origPush(...args);
      checkRoute();
      return res;
    };
    history.replaceState = (...args) => {
      const res = origReplace(...args);
      checkRoute();
      return res;
    };
    window.addEventListener('popstate', checkRoute);
    window.addEventListener('hashchange', checkRoute);
    setInterval(checkRoute, 500);
  }

  installRouteWatcher();

  return {
    on,
    start() {
      if (started) return;
      started = true;
      if (wsHook) wsHook.subscribe(onWs);
    },
    getThreadSnapshot(threadId) {
      return lastSnapshotByThread.get(threadId) || null;
    },
    getRoute: () => route,
    getRpcSocketCount: () => (wsHook ? wsHook.listRpcSockets().length : 0),
    getEnvironment(socketId) {
      return envBySocket.get(socketId) || null;
    },
    listEnvironments() {
      const sockets = wsHook ? wsHook.listRpcSockets() : [];
      return sockets.map(({ id }) => {
        const info = envBySocket.get(id);
        return {
          socketId: id,
          environmentId: info?.environmentId || null,
          label: info?.label || `环境 ${id}`,
        };
      });
    },
    getOlderSettledCount() {
      let total = 0;
      for (const info of olderSettledBySocket.values()) {
        if (!info.loadedAll && typeof info.count === 'number' && info.count > 0) total += info.count;
      }
      return total;
    },
    getProjectName(socketId, projectId) {
      if (!projectId) return '';
      return projectsByKey.get(`${socketId}:${projectId}`)?.title || '';
    },
    getThread(threadId) {
      for (const t of threadsByKey.values()) {
        if (t.id === threadId) return t;
      }
      return null;
    },
    listThreads() {
      return [...threadsByKey.values()];
    },
    listSettledThreads() {
      return [...threadsByKey.values()].filter(
        (t) =>
          t.settledOverride === 'settled' &&
          t.archivedAt == null &&
          t.deletedAt == null &&
          !t.lineage?.parentThreadId,
      );
    },
    async ensureShellHydrated() {
      if (!wsHook) return;
      const sockets = wsHook.listRpcSockets();
      await Promise.all(
        sockets.flatMap(({ id }) => [hydrateShell(id, { force: true }), ensureEnvInfo(id)]),
      );
    },
    async loadOlderSettled({ maxPages = 10, pageSize = 50 } = {}) {
      if (!wsHook) return { loaded: 0, errors: [] };
      const sockets = wsHook.listRpcSockets();
      let loaded = 0;
      const errors = [];

      for (const { id: socketId } of sockets) {
        let pages = 0;
        let prevBeforeKey = null;
        while (pages < maxPages) {
          const settled = this.listSettledThreads()
            .filter((t) => t.__socketId === socketId && typeof t.settledAt === 'string')
            .sort((a, b) => a.settledAt.localeCompare(b.settledAt) || a.id.localeCompare(b.id));
          const oldest = settled[0];
          const before = oldest
            ? { settledAt: oldest.settledAt, threadId: oldest.id }
            : { settledAt: new Date().toISOString() };
          const beforeKey = `${before.settledAt}|${before.threadId || ''}`;
          if (beforeKey === prevBeforeKey) break;
          prevBeforeKey = beforeKey;
          try {
            const res = await wsHook.rpcCall(socketId, 'orchestration.getOlderSettledThreads', {
              before,
              limit: pageSize,
            });
            const count = handleOlderSettledResult(socketId, res);
            loaded += count;
            pages++;
            if (count < pageSize) {
              olderSettledBySocket.set(socketId, { count: 0, loadedAll: true });
              break;
            }
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
            break;
          }
        }
      }
      return { loaded, errors };
    },
    async archiveThread(threadRecord) {
      if (!wsHook) throw new Error('WebSocket hook unavailable');
      const commandId = `cmd:t3ext:${crypto.randomUUID()}`;
      await wsHook.rpcCall(threadRecord.__socketId, 'orchestration.dispatchCommand', {
        type: 'thread.archive',
        commandId,
        threadId: threadRecord.id,
      });
      threadsByKey.delete(threadRecord.__key);
      emit('shell:change', { socketId: threadRecord.__socketId });
    },
    navigateToThread(threadRecord) {
      const env = envBySocket.get(threadRecord.__socketId);
      const envId = env?.environmentId || route.environmentId;
      if (!envId) return;
      const target = `/${encodeURIComponent(envId)}/${encodeURIComponent(threadRecord.id)}`;
      if (typeof window !== 'undefined' && window.desktopBridge !== undefined) {
        location.hash = `#${target}`;
        checkRoute();
      } else {
        history.pushState(null, '', target);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    },
  };
}
