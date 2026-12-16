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

  function handleShellValue(socketId, value) {
    const env = decodeShellEnvelope(value);
    if (!env || typeof env !== 'object') return;
    if (env.kind === 'snapshot' && env.snapshot) {
      const snap = env.snapshot;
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
    }
  }

  function handleOlderSettledResult(socketId, value) {
    const decoded = decodeShellEnvelope(value);
    if (!decoded || !Array.isArray(decoded.threads)) return 0;
    for (const t of decoded.threads) upsertThread(socketId, t, 'active');
    emit('shell:change', { socketId });
    return decoded.threads.length;
  }

  function handleThreadValue(socketId, threadId, value, at) {
    const env = decodeThreadEnvelope(value);
    if (!env || typeof env !== 'object') return;
    if (env.kind === 'snapshot' && env.projection) {
      lastSnapshotByThread.delete(threadId);
      lastSnapshotByThread.set(threadId, { projection: env.projection, at });
      if (lastSnapshotByThread.size > 20) {
        lastSnapshotByThread.delete(lastSnapshotByThread.keys().next().value);
      }
      emit('thread:snapshot', { socketId, threadId, projection: env.projection, at });
    } else if (env.kind === 'event' && env.event) {
      emit('thread:event', { socketId, threadId, event: env.event, at });
    } else if (env.kind === 'text-delta') {
      emit('thread:delta', { socketId, threadId, delta: env, at });
    }
  }

  function onWs(item) {
    if (item.kind === 'close') {
      requestsBySocket.delete(item.socketId);
      envBySocket.delete(item.socketId);
      olderSettledBySocket.delete(item.socketId);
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
          reqMap.set(key, { kind: 'shell' });
        } else if (msg.tag === 'orchestration.subscribeThread' && msg.payload?.threadId) {
          reqMap.set(key, { kind: 'thread', threadId: msg.payload.threadId });
        } else if (msg.tag === 'orchestration.getOlderSettledThreads') {
          reqMap.set(key, { kind: 'olderSettled' });
        } else if (msg.tag === 'server.getConfig') {
          reqMap.set(key, { kind: 'serverConfig' });
        }
      } else if (msg._tag === 'Interrupt' && msg.requestId !== undefined) {
        requestsBySocket.get(socketId)?.delete(String(msg.requestId));
      }
      return;
    }

    if (item.kind === 'in' && msg.requestId !== undefined) {
      const reqMap = requestsBySocket.get(socketId);
      const req = reqMap?.get(String(msg.requestId));
      if (!req) return;

      if (msg._tag === 'Chunk' && Array.isArray(msg.values)) {
        for (const v of msg.values) {
          if (req.kind === 'shell') handleShellValue(socketId, v);
          else if (req.kind === 'thread') handleThreadValue(socketId, req.threadId, v, at);
        }
      } else if (msg._tag === 'Exit') {
        reqMap.delete(String(msg.requestId));
        if (msg.exit?._tag === 'Success') {
          if (req.kind === 'olderSettled') {
            handleOlderSettledResult(socketId, msg.exit.value);
          } else if (req.kind === 'serverConfig') {
            const envInfo = msg.exit.value?.environment;
            if (envInfo?.environmentId) {
              envBySocket.set(socketId, {
                environmentId: envInfo.environmentId,
                label: envInfo.label || envInfo.environmentId,
              });
            }
          }
        }
      }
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
