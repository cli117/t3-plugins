const ACTIVE_STATUSES = new Set(['preparing', 'queued', 'starting', 'running', 'waiting']);

export function parseKeywords(raw) {
  return String(raw || '')
    .split(/[,，\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function hasOpenPullRequest(thread) {
  if (typeof thread.openPullRequestCount === 'number' && thread.openPullRequestCount > 0) {
    return true;
  }
  const prs = [
    ...(Array.isArray(thread.pullRequests) ? thread.pullRequests : []),
    ...(thread.linkedPullRequest ? [thread.linkedPullRequest] : []),
  ];
  return prs.some((pr) => {
    const state = String(pr?.state || pr?.status || '').toLowerCase();
    return state === 'open' || state === 'draft';
  });
}

export function classifySettledThread(thread, rules, { nowMs = Date.now(), currentThreadId = null } = {}) {
  const skipReasons = [];
  if (currentThreadId && thread.id === currentThreadId) skipReasons.push('当前会话');
  if (rules.skipPinned !== false && thread.pinnedAt != null) skipReasons.push('已置顶');
  if (rules.skipOpenPr !== false && hasOpenPullRequest(thread)) skipReasons.push('有未关闭 PR');
  if (ACTIVE_STATUSES.has(thread.status) || thread.activeRunId != null) skipReasons.push('运行中');
  if (Array.isArray(thread.pendingBackgroundTasks) && thread.pendingBackgroundTasks.length > 0) {
    skipReasons.push('有后台任务');
  }
  if (thread.pendingRuntimeRequest != null) skipReasons.push('等待确认');

  const refIso = thread.settledAt || thread.updatedAt || thread.createdAt;
  const refMs = refIso ? Date.parse(refIso) : NaN;
  const ageDays = Number.isFinite(refMs) ? Math.max(0, (nowMs - refMs) / 86400000) : 0;

  const reasons = [];
  const maxAgeDays = Number(rules.maxAgeDays);
  if (Number.isFinite(maxAgeDays) && maxAgeDays > 0 && ageDays >= maxAgeDays) {
    reasons.push('expired');
  }

  const title = String(thread.title || '').trim().toLowerCase();
  const keywords = parseKeywords(rules.keywords);
  if (title && keywords.some((kw) => title.includes(kw))) {
    reasons.push('keyword');
  }

  const maxItems = Number(rules.maxItems);
  const itemCount = typeof thread.itemCount === 'number' ? thread.itemCount : null;
  if (Number.isFinite(maxItems) && maxItems > 0 && itemCount !== null && itemCount <= maxItems) {
    reasons.push('short');
  }

  return {
    protected: skipReasons.length > 0,
    skipReasons,
    reasons,
    ageDays,
    itemCount,
    isExpired: reasons.includes('expired'),
    isTrivial: reasons.includes('keyword') || reasons.includes('short'),
  };
}
