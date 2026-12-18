#!/usr/bin/env node
// Optional local helper for t3-plugins:
// 1. Read-only numeric Antigravity per-step metrics (never returns prompt/response text).
// 2. Manual/opt-in self-update against the hardcoded cli117/t3-plugins main branch.
// Binds strictly to 127.0.0.1 by default and requires Origin + random token auth.

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA_RE = /^[0-9a-f]{40}$/i;
const UPDATE_REPO = 'cli117/t3-plugins';
const UPDATE_BRANCH = 'main';
const REQUIRED_UPDATE_FILES = [
  'sync.mjs',
  'helper.mjs',
  'ext/core/ws-hook.js',
  'ext/core/markdown-hook.js',
  'ext/core/loader.js',
];
const MAX_TARBALL_BYTES = 10 * 1024 * 1024;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 43773;
const MAX_CACHE_CONVS = 20;
const MAX_SCAN_ROWS = 60;
const MAX_RETURN_STEPS = 200;

function readVarint(buf, pos) {
  let val = 0n;
  let shift = 0n;
  while (pos < buf.length && shift < 70n) {
    const byte = BigInt(buf[pos++]);
    val |= (byte & 0x7fn) << shift;
    if ((byte & 0x80n) === 0n) return [val, pos];
    shift += 7n;
  }
  return [null, buf.length];
}

function readFields(buf, start, end) {
  const out = [];
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    if (tag === null || tag === 0n) break;
    pos = p1;
    const fn = Number(tag >> 3n);
    const wt = Number(tag & 7n);
    if (fn <= 0 || fn > 5000) break;
    if (wt === 0) {
      const [v, p2] = readVarint(buf, pos);
      if (v === null) break;
      out.push({ fn, wt, v: Number(v) });
      pos = p2;
    } else if (wt === 1) {
      if (pos + 8 > end) break;
      pos += 8;
    } else if (wt === 2) {
      const [lenBig, p2] = readVarint(buf, pos);
      if (lenBig === null) break;
      const len = Number(lenBig);
      if (len < 0 || p2 + len > end) break;
      out.push({ fn, wt, s: p2, e: p2 + len });
      pos = p2 + len;
    } else if (wt === 5) {
      if (pos + 4 > end) break;
      pos += 4;
    } else {
      break;
    }
  }
  return out;
}

function parseDurationSec(buf, field) {
  if (!field || field.wt !== 2) return null;
  let sec = 0;
  let nanos = 0;
  let saw = false;
  for (const f of readFields(buf, field.s, field.e)) {
    if (f.wt !== 0) continue;
    if (f.fn === 1) { sec = f.v; saw = true; }
    else if (f.fn === 2) { nanos = f.v; saw = true; }
  }
  if (!saw && field.e > field.s) return null;
  const total = sec + nanos / 1e9;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function parseUsage(buf, field) {
  if (!field || field.wt !== 2) return null;
  const map = new Map();
  for (const f of readFields(buf, field.s, field.e)) {
    if (f.wt === 0 && !map.has(f.fn)) map.set(f.fn, f.v);
  }
  if (map.size === 0) return null;
  const inputTokens = map.get(2) ?? 0;
  const cachedInputTokens = map.get(5) ?? 0;
  const thinkingTokens = map.get(9) ?? 0;
  const responseTokens = map.get(10) ?? 0;
  const outputTokens = Math.max(map.get(3) ?? 0, thinkingTokens + responseTokens);
  return { inputTokens, cachedInputTokens, outputTokens, thinkingTokens, responseTokens };
}

export function parseGenMetadata(raw) {
  if (!raw || raw.length === 0) return null;
  const buf = raw instanceof Uint8Array ? raw : Buffer.from(raw);
  const top = readFields(buf, 0, buf.length);

  const stepIndices = [];
  for (const f of top) {
    if (f.fn !== 2) continue;
    if (f.wt === 0) {
      stepIndices.push(f.v);
    } else if (f.wt === 2) {
      let p = f.s;
      while (p < f.e) {
        const [v, p2] = readVarint(buf, p);
        if (v === null) break;
        stepIndices.push(Number(v));
        p = p2;
      }
    }
  }

  const cmField = top.find((f) => f.fn === 1 && f.wt === 2);
  if (!cmField) return null;
  const cm = readFields(buf, cmField.s, cmField.e);

  let usage = parseUsage(buf, cm.find((f) => f.fn === 4 && f.wt === 2));
  const retries = cm.filter((f) => f.fn === 17 && f.wt === 2);
  for (let i = retries.length - 1; i >= 0; i--) {
    const rf = readFields(buf, retries[i].s, retries[i].e);
    const ru = parseUsage(buf, rf.find((f) => f.fn === 2 && f.wt === 2));
    if (ru) {
      usage = ru;
      break;
    }
  }

  const ttftSec = parseDurationSec(buf, cm.find((f) => f.fn === 11 && f.wt === 2));
  const streamingSec = parseDurationSec(buf, cm.find((f) => f.fn === 12 && f.wt === 2));
  if (!usage && ttftSec === null && streamingSec === null) return null;

  return {
    stepIndices,
    inputTokens: usage?.inputTokens ?? 0,
    cachedInputTokens: usage?.cachedInputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    thinkingTokens: usage?.thinkingTokens ?? 0,
    responseTokens: usage?.responseTokens ?? 0,
    ttftSec: ttftSec !== null ? Number(ttftSec.toFixed(3)) : null,
    streamingSec: streamingSec !== null ? Number(streamingSec.toFixed(3)) : null,
  };
}

export function parseStepTimestamps(raw) {
  if (!raw || raw.length === 0) return { createdAtMs: null, completedAtMs: null };
  const buf = raw instanceof Uint8Array ? raw : Buffer.from(raw);
  const fields = readFields(buf, 0, buf.length);
  const toMs = (f) => {
    const sec = parseDurationSec(buf, f);
    return sec !== null && sec > 1e9 ? Math.floor(sec * 1000) : null;
  };
  return {
    createdAtMs: toMs(fields.find((f) => f.fn === 1 && f.wt === 2)),
    completedAtMs: toMs(fields.find((f) => f.fn === 8 && f.wt === 2)),
  };
}

export function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (origin === 't3code://app' || origin === 't3code-dev://app') return true;
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function findConversationDb(providersRoot, convId) {
  if (!fs.existsSync(providersRoot)) return null;
  let rootReal;
  try {
    rootReal = fs.realpathSync(providersRoot);
  } catch {
    return null;
  }
  for (const entry of fs.readdirSync(rootReal, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const candidate = path.join(rootReal, entry.name, 'antigravity-acp', 'conversations', `${convId}.db`);
    if (!fs.existsSync(candidate)) continue;
    try {
      const real = fs.realpathSync(candidate);
      if (real.startsWith(rootReal + path.sep) && fs.statSync(real).isFile()) return real;
    } catch {}
  }
  return null;
}

export function classifyUpdateComparison(localSha, remoteSha, compareData) {
  if (!remoteSha || !SHA_RE.test(remoteSha)) {
    return { status: 'error', hasUpdate: false, behindBy: 0, localAheadBy: 0 };
  }
  const local = localSha && SHA_RE.test(localSha) ? localSha.toLowerCase() : null;
  const remote = remoteSha.toLowerCase();
  if (local && local === remote) {
    return { status: 'up_to_date', hasUpdate: false, behindBy: 0, localAheadBy: 0 };
  }
  if (!local) {
    return { status: 'update_available', hasUpdate: true, behindBy: null, localAheadBy: 0 };
  }
  if (compareData === 'not_found') {
    return { status: 'local_only', hasUpdate: false, behindBy: 0, localAheadBy: null };
  }
  if (compareData && typeof compareData === 'object') {
    const behindBy = Number(compareData.ahead_by || 0);
    const localAheadBy = Number(compareData.behind_by || 0);
    if (behindBy === 0 && localAheadBy > 0) {
      return { status: 'ahead', hasUpdate: false, behindBy: 0, localAheadBy };
    }
    if (behindBy > 0 && localAheadBy > 0) {
      return { status: 'diverged', hasUpdate: false, behindBy, localAheadBy };
    }
    if (behindBy > 0) {
      return { status: 'update_available', hasUpdate: true, behindBy, localAheadBy: 0 };
    }
  }
  return { status: 'up_to_date', hasUpdate: false, behindBy: 0, localAheadBy: 0 };
}

function readJsonBody(req, maxBytes = 4096) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); }
      catch { reject(new Error('invalid_json')); }
    });
    req.on('error', reject);
  });
}

function listJsFilesNoSymlinks(root) {
  const out = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) throw new Error(`Tarball contains symlink: ${path.relative(root, full)}`);
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) out.push(full);
    }
  }
  walk(root);
  return out;
}

export function createHelperServer({
  t3Home = path.join(os.homedir(), '.t3'),
  token,
  version = 1,
  fetchImpl = globalThis.fetch,
  githubApiBase = 'https://api.github.com',
  githubTarballBase = 'https://codeload.github.com',
  runSyncImpl = null,
  exitOnRestart = false,
} = {}) {
  const providersRoot = path.join(t3Home, 'userdata', 'providers', 'antigravity');
  const stateDir = path.join(t3Home, 't3-plugins');
  const sourceFile = path.join(stateDir, 'source.json');
  const helperDst = path.join(stateDir, 'helper.mjs');
  const cache = new Map(); // convId -> { dbPath, maxIdx, minIdx, scannedFloorMs, reachedStart, byIdx: Map }
  let requests = 0;
  let hits = 0;
  let lastRequestAt = null;
  let headEtag = null;
  let headShaCached = null;
  const compareCache = new Map(); // `${local}:${remote}` -> compareData | 'not_found'
  let updateInflight = false;

  function readSource() {
    if (!fs.existsSync(sourceFile)) return null;
    try { return JSON.parse(fs.readFileSync(sourceFile, 'utf8')); }
    catch { return null; }
  }

  async function inspectLocalSource() {
    const src = readSource();
    const outDir = src?.outDir || path.join(t3Home, 'custom-frontend');
    const appPath = src?.appPath || null;
    const srcDir = src?.srcDir || path.join(stateDir, 'src');
    const repoDir = src?.repoDir && fs.existsSync(path.join(src.repoDir, '.git')) ? src.repoDir : null;
    if (src?.mode === 'git' && repoDir) {
      let currentSha = src.commitSha || null;
      let branch = null;
      let dirty = false;
      try {
        const { stdout: shaOut } = await execFileAsync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { timeout: 3000 });
        if (SHA_RE.test(shaOut.trim())) currentSha = shaOut.trim().toLowerCase();
        const { stdout: brOut } = await execFileAsync('git', ['-C', repoDir, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 3000 });
        branch = brOut.trim() || null;
        const { stdout: stOut } = await execFileAsync('git', ['-C', repoDir, 'status', '--porcelain'], { timeout: 3000 });
        dirty = stOut.trim().length > 0;
      } catch {}
      return { mode: 'git', repoDir, srcDir, appPath, outDir, currentSha, branch, dirty };
    }
    let currentSha = src?.commitSha || null;
    const commitFile = path.join(srcDir, '.commit');
    if (fs.existsSync(commitFile)) {
      const v = fs.readFileSync(commitFile, 'utf8').trim();
      if (SHA_RE.test(v)) currentSha = v.toLowerCase();
    }
    return { mode: 'managed', repoDir: null, srcDir, appPath, outDir, currentSha, branch: UPDATE_BRANCH, dirty: false };
  }

  async function ghFetch(url, extraHeaders = {}, timeoutMs = 15000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetchImpl(url, {
        headers: {
          'accept': 'application/vnd.github+json',
          'user-agent': 't3-plugins-helper',
          ...extraHeaders,
        },
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchRemoteMainSha() {
    const headers = headEtag ? { 'if-none-match': headEtag } : {};
    const res = await ghFetch(`${githubApiBase}/repos/${UPDATE_REPO}/commits/${UPDATE_BRANCH}`, headers);
    if (res.status === 304 && headShaCached) return headShaCached;
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const data = await res.json();
    const sha = typeof data?.sha === 'string' && SHA_RE.test(data.sha) ? data.sha.toLowerCase() : null;
    if (!sha) throw new Error('Invalid commit SHA from GitHub');
    const etag = res.headers.get('etag');
    if (etag) headEtag = etag;
    headShaCached = sha;
    return sha;
  }

  async function fetchCompare(localSha, remoteSha) {
    const key = `${localSha}:${remoteSha}`;
    if (compareCache.has(key)) return compareCache.get(key);
    const res = await ghFetch(`${githubApiBase}/repos/${UPDATE_REPO}/compare/${localSha}...${UPDATE_BRANCH}`);
    let val;
    if (res.status === 404) {
      val = 'not_found';
    } else if (!res.ok) {
      throw new Error(`GitHub compare HTTP ${res.status}`);
    } else {
      val = await res.json();
    }
    compareCache.set(key, val);
    if (compareCache.size > 16) compareCache.delete(compareCache.keys().next().value);
    return val;
  }

  async function checkUpdate() {
    const local = await inspectLocalSource();
    const remoteSha = await fetchRemoteMainSha();
    let compareData = null;
    if (local.currentSha && local.currentSha !== remoteSha) {
      compareData = await fetchCompare(local.currentSha, remoteSha);
    }
    const cls = classifyUpdateComparison(local.currentSha, remoteSha, compareData);
    let blockReason = null;
    if (cls.hasUpdate && local.mode === 'git') {
      if (local.dirty) blockReason = '本地仓库有未提交改动，请先提交或暂存';
      else if (local.branch && local.branch !== UPDATE_BRANCH) blockReason = `当前分支为 ${local.branch}，请切回 ${UPDATE_BRANCH}`;
    } else if (cls.status === 'diverged') {
      blockReason = '本地与远端 main 已分叉，请手动处理';
    }
    const commits =
      compareData && typeof compareData === 'object' && Array.isArray(compareData.commits)
        ? compareData.commits.slice(-5).reverse().map((c) => ({
            sha: String(c.sha || '').slice(0, 7),
            message: String(c.commit?.message || '').split('\n')[0].slice(0, 120),
          }))
        : [];
    return {
      ...cls,
      canApply: cls.hasUpdate && !blockReason,
      blockReason,
      mode: local.mode,
      currentSha: local.currentSha,
      latestSha: remoteSha,
      dirty: local.dirty,
      branch: local.branch,
      commits,
      checkedAt: new Date().toISOString(),
    };
  }

  async function runSync(syncScript, args) {
    if (runSyncImpl) return runSyncImpl(syncScript, args);
    await execFileAsync(process.execPath, [syncScript, ...args], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        T3_PLUGINS_SELF_UPDATE: '1',
        T3CODE_HOME: t3Home,
      },
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024,
    });
  }

  async function applyUpdate(targetSha) {
    const local = await inspectLocalSource();
    const check = await checkUpdate();
    if (!check.hasUpdate) {
      return { statusCode: 200, body: { ok: true, updated: false, status: check.status, currentSha: check.currentSha } };
    }
    if (!check.canApply) {
      return { statusCode: 409, body: { error: 'blocked', reason: check.blockReason, status: check.status } };
    }
    const sha = check.latestSha;
    if (targetSha && targetSha.toLowerCase() !== sha) {
      return { statusCode: 409, body: { error: 'stale_target', latestSha: sha, reason: '远端已有更新的提交，请重新检查' } };
    }
    const prevHelper = fs.existsSync(helperDst) ? fs.readFileSync(helperDst) : null;
    const syncBaseArgs = [...(local.appPath ? ['--app', local.appPath] : []), '--out', local.outDir];
    let updatedTo = sha;

    if (local.mode === 'git' && local.repoDir) {
      await execFileAsync('git', ['-C', local.repoDir, 'fetch', '--quiet', 'origin', UPDATE_BRANCH], { timeout: 30000 });
      const { stdout: stOut } = await execFileAsync('git', ['-C', local.repoDir, 'status', '--porcelain'], { timeout: 3000 });
      if (stOut.trim()) {
        return { statusCode: 409, body: { error: 'blocked', reason: '本地仓库有未提交改动，请先提交或暂存' } };
      }
      await execFileAsync('git', ['-C', local.repoDir, 'pull', '--ff-only', '--quiet', 'origin', UPDATE_BRANCH], { timeout: 30000 });
      const { stdout: headOut } = await execFileAsync('git', ['-C', local.repoDir, 'rev-parse', 'HEAD'], { timeout: 3000 });
      if (SHA_RE.test(headOut.trim())) updatedTo = headOut.trim().toLowerCase();
      await runSync(path.join(local.repoDir, 'sync.mjs'), syncBaseArgs);
    } else {
      const staging = path.join(stateDir, `.staging-${sha.slice(0, 12)}-${Date.now()}`);
      const unpacked = path.join(staging, 'unpacked');
      const archive = path.join(staging, 'archive.tar.gz');
      const prevDir = path.join(stateDir, '.prev');
      fs.mkdirSync(unpacked, { recursive: true, mode: 0o700 });
      try {
        const res = await ghFetch(`${githubTarballBase}/${UPDATE_REPO}/tar.gz/${sha}`, {}, 30000);
        if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > MAX_TARBALL_BYTES) {
          throw new Error('Downloaded archive size out of range');
        }
        fs.writeFileSync(archive, buf);

        const { stdout: listOut } = await execFileAsync('tar', ['-tzf', archive], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
        const entries = listOut.split('\n').filter(Boolean);
        if (entries.length === 0) throw new Error('Empty archive');
        for (const e of entries) {
          if (e.startsWith('/') || e.split('/').includes('..')) {
            throw new Error(`Unsafe archive path: ${e}`);
          }
        }
        await execFileAsync('tar', ['-xzf', archive, '-C', unpacked, '--strip-components=1'], { timeout: 15000 });
        for (const reqFile of REQUIRED_UPDATE_FILES) {
          const full = path.join(unpacked, reqFile);
          if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) {
            throw new Error(`Missing required file: ${reqFile}`);
          }
        }
        const jsFiles = [
          path.join(unpacked, 'sync.mjs'),
          path.join(unpacked, 'helper.mjs'),
          ...listJsFilesNoSymlinks(path.join(unpacked, 'ext')),
        ];
        for (const f of jsFiles) {
          await execFileAsync(process.execPath, ['--check', f], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            timeout: 10000,
          });
        }
        fs.writeFileSync(path.join(unpacked, '.commit'), `${sha}\n`, 'utf8');

        fs.rmSync(prevDir, { recursive: true, force: true });
        if (fs.existsSync(local.srcDir)) fs.renameSync(local.srcDir, prevDir);
        fs.renameSync(unpacked, local.srcDir);

        try {
          await runSync(path.join(local.srcDir, 'sync.mjs'), ['--install-watcher', ...syncBaseArgs]);
        } catch (err) {
          fs.rmSync(local.srcDir, { recursive: true, force: true });
          if (fs.existsSync(prevDir)) fs.renameSync(prevDir, local.srcDir);
          throw err;
        }
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    }

    const nextHelper = fs.existsSync(helperDst) ? fs.readFileSync(helperDst) : null;
    const restartingHelper = Boolean(prevHelper && nextHelper && !prevHelper.equals(nextHelper));
    compareCache.clear();
    return { statusCode: 200, body: { ok: true, updated: true, updatedTo, restartingHelper } };
  }

  function getCachedSteps(convId, sinceMs) {
    let entry = cache.get(convId);
    if (entry && !fs.existsSync(entry.dbPath)) {
      cache.delete(convId);
      entry = null;
    }
    const dbPath = entry?.dbPath || findConversationDb(providersRoot, convId);
    if (!dbPath) return { found: false, steps: [] };

    if (!entry) {
      entry = { dbPath, maxIdx: -1, minIdx: Infinity, scannedFloorMs: Infinity, reachedStart: false, byIdx: new Map() };
      cache.set(convId, entry);
      if (cache.size > MAX_CACHE_CONVS) {
        cache.delete(cache.keys().next().value);
      }
    }

    const floorTarget = Number.isFinite(sinceMs) ? sinceMs - 60000 : 0;
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 100');
      const getRow = db.prepare('SELECT idx, data FROM gen_metadata WHERE idx = ?');
      const getStepMeta = db.prepare('SELECT metadata FROM steps WHERE idx = ?');

      const loadIdx = (idx) => {
        const row = getRow.get(idx);
        if (!row?.data) return null;
        const parsed = parseGenMetadata(row.data);
        if (!parsed) return null;
        let createdAtMs = null;
        let completedAtMs = null;
        if (parsed.stepIndices.length > 0) {
          const sm = getStepMeta.get(parsed.stepIndices[0]);
          if (sm?.metadata) {
            ({ createdAtMs, completedAtMs } = parseStepTimestamps(sm.metadata));
          }
        }
        const record = {
          idx: row.idx,
          outputTokens: parsed.outputTokens,
          thinkingTokens: parsed.thinkingTokens,
          responseTokens: parsed.responseTokens,
          inputTokens: parsed.inputTokens,
          cachedInputTokens: parsed.cachedInputTokens,
          ttftSec: parsed.ttftSec,
          streamingSec: parsed.streamingSec,
          createdAtMs,
          completedAtMs,
        };
        entry.byIdx.set(row.idx, record);
        return record;
      };

      if (entry.maxIdx === -1) {
        const allIdxs = db.prepare('SELECT idx FROM gen_metadata ORDER BY idx DESC').all();
        let scanned = 0;
        let highestFinal = -1;
        for (const { idx } of allIdxs) {
          if (scanned++ >= MAX_SCAN_ROWS) break;
          const rec = loadIdx(idx);
          if (idx < entry.minIdx) entry.minIdx = idx;
          if (rec && rec.outputTokens > 0 && rec.streamingSec !== null && idx > highestFinal) {
            highestFinal = idx;
          }
          const ts = rec?.completedAtMs ?? rec?.createdAtMs;
          if (ts !== null && ts !== undefined) {
            if (ts < entry.scannedFloorMs) entry.scannedFloorMs = ts;
            if (ts < floorTarget) break;
          }
        }
        entry.maxIdx = highestFinal;
        if (scanned >= allIdxs.length) entry.reachedStart = true;
      } else {
        const newer = db.prepare('SELECT idx FROM gen_metadata WHERE idx > ? ORDER BY idx ASC').all(entry.maxIdx);
        let canAdvance = true;
        for (const { idx } of newer) {
          const rec = loadIdx(idx);
          if (idx < entry.minIdx) entry.minIdx = idx;
          const settled = Boolean(rec && rec.outputTokens > 0 && rec.streamingSec !== null);
          if (settled && canAdvance) entry.maxIdx = idx;
          else canAdvance = false;
        }
        if (!entry.reachedStart && floorTarget < entry.scannedFloorMs && Number.isFinite(entry.minIdx)) {
          const older = db.prepare('SELECT idx FROM gen_metadata WHERE idx < ? ORDER BY idx DESC').all(entry.minIdx);
          let scanned = 0;
          for (const { idx } of older) {
            if (scanned++ >= MAX_SCAN_ROWS) break;
            const rec = loadIdx(idx);
            entry.minIdx = idx;
            const ts = rec?.completedAtMs ?? rec?.createdAtMs;
            if (ts !== null && ts !== undefined) {
              if (ts < entry.scannedFloorMs) entry.scannedFloorMs = ts;
              if (ts < floorTarget) break;
            }
          }
          if (scanned >= older.length) entry.reachedStart = true;
        }
      }
    } finally {
      try { db?.close(); } catch {}
    }

    const steps = [...entry.byIdx.values()]
      .filter((s) => s.outputTokens > 0 || s.streamingSec !== null)
      .filter((s) => {
        if (!Number.isFinite(sinceMs)) return true;
        const ts = s.completedAtMs ?? s.createdAtMs;
        return ts === null || ts === undefined || ts >= sinceMs - 5000;
      })
      .sort((a, b) => a.idx - b.idx);
    if (steps.length > MAX_RETURN_STEPS) steps.splice(0, steps.length - MAX_RETURN_STEPS);
    return { found: true, steps };
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (!isAllowedOrigin(origin)) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end('{"error":"forbidden_origin"}');
      return;
    }
    // Production T3 Desktop strips Origin (`t3code://app`) via webRequest.onBeforeSendHeaders
    // even for loopback URLs, while Chromium still enforces CORS on the response; disallow any
    // present non-matching Origin above, and always emit CORS headers when Origin is absent.
    const cors = {
      'vary': 'Origin',
      'cache-control': 'no-store',
      'access-control-allow-origin': origin || '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'X-T3-Plugins-Token, Content-Type',
      'access-control-allow-private-network': 'true',
      'access-control-max-age': '600',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.writeHead(405, { ...cors, 'content-type': 'application/json' });
      res.end('{"error":"method_not_allowed"}');
      return;
    }
    if (!tokensEqual(req.headers['x-t3-plugins-token'], token)) {
      res.writeHead(401, { ...cors, 'content-type': 'application/json' });
      res.end('{"error":"unauthorized"}');
      return;
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/health') {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, version, requests, hits, lastRequestAt }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/update/check') {
      try {
        const result = await checkUpdate();
        res.writeHead(200, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(502, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'check_failed', message: err?.message || 'check failed' }));
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/update') {
      if (updateInflight) {
        res.writeHead(409, { ...cors, 'content-type': 'application/json' });
        res.end('{"error":"update_in_progress"}');
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        res.writeHead(400, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
      if (body.targetSha !== undefined && (typeof body.targetSha !== 'string' || !SHA_RE.test(body.targetSha))) {
        res.writeHead(400, { ...cors, 'content-type': 'application/json' });
        res.end('{"error":"invalid_sha"}');
        return;
      }
      updateInflight = true;
      try {
        const { statusCode, body: payload } = await applyUpdate(body.targetSha);
        res.writeHead(statusCode, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
        if (statusCode === 200 && payload.restartingHelper && exitOnRestart) {
          setTimeout(() => server.close(() => process.exit(0)), 250);
        }
      } catch (err) {
        res.writeHead(500, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'update_failed', message: err?.message || 'update failed' }));
      } finally {
        updateInflight = false;
      }
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/antigravity/steps') {
      requests += 1;
      lastRequestAt = new Date().toISOString();
      const id = url.searchParams.get('id') || '';
      if (!UUID_RE.test(id)) {
        res.writeHead(400, { ...cors, 'content-type': 'application/json' });
        res.end('{"error":"invalid_id"}');
        return;
      }
      const sinceRaw = url.searchParams.get('sinceMs');
      const sinceMs = sinceRaw !== null && sinceRaw !== '' ? Number(sinceRaw) : NaN;
      try {
        const result = getCachedSteps(id, sinceMs);
        if (result.found) hits += 1;
        res.writeHead(200, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'read_failed' }));
      }
      return;
    }
    res.writeHead(404, { ...cors, 'content-type': 'application/json' });
    res.end('{"error":"not_found"}');
  });
  return server;
}

function main() {
  const args = process.argv.slice(2);
  let configPath = null;
  let host = DEFAULT_HOST;
  let port = DEFAULT_PORT;
  let t3Home = process.env.T3CODE_HOME || path.join(os.homedir(), '.t3');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config' && args[i + 1]) configPath = path.resolve(args[++i]);
    else if (args[i] === '--host' && args[i + 1]) host = args[++i];
    else if (args[i] === '--port' && args[i + 1]) port = Number(args[++i]);
    else if (args[i] === '--t3-home' && args[i + 1]) t3Home = path.resolve(args[++i]);
  }
  const cfgFile = configPath || path.join(t3Home, 't3-plugins', 'helper.json');
  if (!fs.existsSync(cfgFile)) {
    console.error(`[t3-plugins-helper] Missing config: ${cfgFile}`);
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  if (!cfg.token || typeof cfg.token !== 'string') {
    console.error('[t3-plugins-helper] Invalid config: missing token');
    process.exit(1);
  }
  const bindHost = cfg.host || host;
  const bindPort = Number(cfg.port || port);
  const server = createHelperServer({ t3Home, token: cfg.token, exitOnRestart: true });
  server.on('error', (err) => {
    console.error(`[t3-plugins-helper] Server error: ${err.message}`);
    process.exit(1);
  });
  server.listen(bindPort, bindHost, () => {
    console.log(`[t3-plugins-helper] Listening on http://${bindHost}:${bindPort}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (path.resolve(process.argv[1] || '') === __filename) {
  main();
}
