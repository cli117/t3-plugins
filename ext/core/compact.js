// Decodes T3 Code's compactShell and idTable payloads (matches T3 v0.1.16 wire format).

const PROJECT_ID_FIELDS = ['id', 'workspaceRoot'];
const THREAD_ID_FIELDS = [
  'id',
  'projectId',
  'providerInstanceId',
  'branch',
  'worktreePath',
  'activeProviderThreadId',
  'latestRunId',
  'activeRunId',
];

const THREAD_NULL_KEYS = [
  'branch',
  'worktreePath',
  'forkedFrom',
  'activeProviderThreadId',
  'latestRunId',
  'latestRunRequestedAt',
  'latestRunStartedAt',
  'latestRunCompletedAt',
  'activeRunId',
  'activityRunStartedAt',
  'activityRunStatus',
  'lastError',
  'lastErrorClass',
  'lastErrorCode',
  'usageLimitResetAt',
  'pendingRuntimeRequest',
  'latestVisibleMessage',
  'latestUserMessageAt',
  'latestUserAuthoredMessageAt',
  'goal',
  'archivedAt',
  'deletedAt',
  'settledOverride',
  'settledAt',
  'unsettledAt',
  'snoozedUntil',
  'snoozedAt',
  'limitRecovery',
  'pinnedAt',
  'autoSettleDisabledAt',
  'pinOrderKey',
  'lastVisitedAt',
];

const THREAD_VALUE_DEFAULTS = {
  createdBy: 'user',
  creationSource: 'web',
  runtimeMode: 'full-access',
  interactionMode: 'default',
  latestRunStopRequested: false,
  latestRunBackgroundWake: false,
  blockedOnThreadWait: false,
  status: 'idle',
  pendingGuestMessageCount: 0,
  hasActionableProposedPlan: false,
  itemCount: 0,
};

const THREAD_EMPTY_ARRAY_KEYS = ['pendingBackgroundTasks', 'providerInstanceHistory'];

function isRecord(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isIdKey(k) {
  return k === 'id' || k.endsWith('Id');
}

function isIdsKey(k) {
  return k.endsWith('Ids');
}

export function resolveIdTable(container, ids) {
  if (!isRecord(container) || !Array.isArray(ids)) return container;
  const resolveObj = (obj) => {
    for (const key in obj) {
      const val = obj[key];
      if (typeof val === 'number') {
        if (isIdKey(key) && val >= 0 && val < ids.length) obj[key] = ids[val];
      } else if (Array.isArray(val)) {
        if (isIdsKey(key)) {
          for (let i = 0; i < val.length; i++) {
            if (typeof val[i] === 'number' && val[i] >= 0 && val[i] < ids.length) {
              val[i] = ids[val[i]];
            }
          }
        }
      } else if (key === 'item' && isRecord(val)) {
        resolveObj(val);
      }
    }
  };
  for (const key in container) {
    const val = container[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (isRecord(item)) resolveObj(item);
      }
    } else if (isRecord(val)) {
      resolveObj(val);
    }
  }
  return container;
}

function resolveShellIds(container, ids) {
  const lookup = (v) =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < ids.length && typeof ids[v] === 'string'
      ? ids[v]
      : v;
  const resolveModelSel = (ms) => {
    if (!isRecord(ms)) return;
    if ('instanceId' in ms) ms.instanceId = lookup(ms.instanceId);
    if ('model' in ms) ms.model = lookup(ms.model);
  };
  if (Array.isArray(container.projects)) {
    for (const p of container.projects) {
      if (!isRecord(p)) continue;
      for (const k of PROJECT_ID_FIELDS) if (k in p) p[k] = lookup(p[k]);
      resolveModelSel(p.defaultModelSelection);
    }
  }
  const resolveThreadList = (list) => {
    if (!Array.isArray(list)) return;
    for (const t of list) {
      if (!isRecord(t)) continue;
      for (const k of THREAD_ID_FIELDS) if (k in t) t[k] = lookup(t[k]);
      resolveModelSel(t.modelSelection);
      if (isRecord(t.lineage)) {
        if ('parentThreadId' in t.lineage) t.lineage.parentThreadId = lookup(t.lineage.parentThreadId);
        if ('rootThreadId' in t.lineage) t.lineage.rootThreadId = lookup(t.lineage.rootThreadId);
      }
      if (Array.isArray(t.providerInstanceHistory)) {
        for (let i = 0; i < t.providerInstanceHistory.length; i++) {
          t.providerInstanceHistory[i] = lookup(t.providerInstanceHistory[i]);
        }
      }
    }
  };
  resolveThreadList(container.threads);
  resolveThreadList(container.archivedThreads);
  const resolveCounts = (counts) => {
    if (!Array.isArray(counts)) return;
    for (const c of counts) {
      if (isRecord(c) && 'projectId' in c) c.projectId = lookup(c.projectId);
    }
  };
  if (isRecord(container.olderSettled)) resolveCounts(container.olderSettled.counts);
  resolveCounts(container.counts);
}

export function expandCompactThread(t) {
  if (!isRecord(t)) return t;
  for (const k of THREAD_NULL_KEYS) if (!(k in t)) t[k] = null;
  for (const [k, v] of Object.entries(THREAD_VALUE_DEFAULTS)) if (!(k in t)) t[k] = v;
  for (const k of THREAD_EMPTY_ARRAY_KEYS) if (!(k in t)) t[k] = [];
  if (!('providerInstanceId' in t) && isRecord(t.modelSelection) && typeof t.modelSelection.instanceId === 'string') {
    t.providerInstanceId = t.modelSelection.instanceId;
  }
  if (!('visibleItemCount' in t) && typeof t.itemCount === 'number') {
    t.visibleItemCount = t.itemCount;
  }
  if (!('updatedAt' in t)) {
    const fallback = typeof t.settledAt === 'string' ? t.settledAt : t.createdAt;
    if (typeof fallback === 'string') t.updatedAt = fallback;
  }
  if (!('lineage' in t) && typeof t.id === 'string') {
    t.lineage = { parentThreadId: null, rootThreadId: t.id, relationshipToParent: null };
  }
  return t;
}

export function decodeShellEnvelope(msg) {
  if (!isRecord(msg)) return msg;
  const ids = Array.isArray(msg.ids) ? msg.ids : null;
  const compact = msg.compactShell === true;
  if (!ids && !compact) return msg;

  const target =
    msg.kind === 'snapshot' && isRecord(msg.snapshot)
      ? msg.snapshot
      : msg.kind === 'thread.updated'
        ? msg.thread
        : msg.kind === 'project.updated'
          ? msg.project
          : msg;

  if (ids && (msg.kind === 'snapshot' || msg.kind === undefined)) {
    resolveShellIds(target, ids);
  }
  if (compact) {
    if (msg.kind === 'thread.updated') {
      expandCompactThread(target);
    } else if (msg.kind === 'snapshot' || msg.kind === undefined) {
      if (isRecord(target)) {
        if (!Array.isArray(target.projects) && msg.kind === 'snapshot') target.projects = [];
        if (!Array.isArray(target.threads)) target.threads = [];
        if (!Array.isArray(target.archivedThreads) && msg.kind === 'snapshot') target.archivedThreads = [];
        for (const t of target.threads) expandCompactThread(t);
        if (Array.isArray(target.archivedThreads)) {
          for (const t of target.archivedThreads) expandCompactThread(t);
        }
      }
    }
  }
  return msg;
}

export function decodeThreadEnvelope(msg) {
  if (!isRecord(msg)) return msg;
  if (msg.kind === 'snapshot' && isRecord(msg.projection)) {
    if (Array.isArray(msg.ids)) {
      resolveIdTable(msg.projection, msg.ids);
    }
    if (msg.turnItemsOmitLocalVisible === true && Array.isArray(msg.projection.visibleTurnItems)) {
      const threadId = msg.projection.thread?.id;
      const local = msg.projection.visibleTurnItems
        .filter(
          (row) =>
            isRecord(row) &&
            isRecord(row.item) &&
            (row.visibility === 'local' || (threadId && row.sourceThreadId === threadId)),
        )
        .map((row) => row.item);
      if (local.length > 0) {
        const existing = Array.isArray(msg.projection.turnItems) ? msg.projection.turnItems : [];
        msg.projection = { ...msg.projection, turnItems: [...local, ...existing] };
      }
    }
  }
  return msg;
}
