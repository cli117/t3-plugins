#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_APP_CANDIDATES = [
  '/Applications/T3 Code (Beta).app',
  '/Applications/T3 Code.app',
];
const T3_HOME = process.env.T3CODE_HOME || path.join(os.homedir(), '.t3');
const DEFAULT_OUT_DIR = path.join(T3_HOME, 'custom-frontend');
const EXT_SRC_DIR = path.join(__dirname, 'ext');
const HELPER_SRC_FILE = path.join(__dirname, 'helper.mjs');
const STATE_DIR = path.join(T3_HOME, 't3-plugins');
const HELPER_DST_FILE = path.join(STATE_DIR, 'helper.mjs');
const HELPER_CFG_FILE = path.join(STATE_DIR, 'helper.json');
const SOURCE_FILE = path.join(STATE_DIR, 'source.json');
const MANAGED_SRC_DIR = path.join(STATE_DIR, 'src');
const UPDATE_REPO = 'cli117/t3-plugins';
const UPDATE_BRANCH = 'main';
const SHA_RE = /^[0-9a-f]{40}$/i;
const DEFAULT_HELPER_HOST = '127.0.0.1';
const DEFAULT_HELPER_PORT = 43773;
const MANIFEST_NAME = '.t3-plugins-manifest.json';
const INJECT_START = '<!-- t3-plugins:start -->';
const INJECT_END = '<!-- t3-plugins:end -->';
const LAUNCH_AGENT_LABEL = 'com.cli117.t3-plugins-sync';
const LAUNCH_AGENT_PATH = path.join(
  os.homedir(),
  'Library',
  'LaunchAgents',
  `${LAUNCH_AGENT_LABEL}.plist`,
);
const HELPER_AGENT_LABEL = 'com.cli117.t3-plugins-helper';
const HELPER_AGENT_PATH = path.join(
  os.homedir(),
  'Library',
  'LaunchAgents',
  `${HELPER_AGENT_LABEL}.plist`,
);

function parseArgs(argv) {
  const opts = {
    app: null,
    out: DEFAULT_OUT_DIR,
    force: false,
    status: false,
    install: false,
    uninstall: false,
    noHelper: false,
    helperHost: DEFAULT_HELPER_HOST,
    helperPort: DEFAULT_HELPER_PORT,
    installWatcher: false,
    uninstallWatcher: false,
    enable: false,
    disable: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--app' && argv[i + 1]) opts.app = path.resolve(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (arg === '--force') opts.force = true;
    else if (arg === '--status') opts.status = true;
    else if (arg === '--install') opts.install = true;
    else if (arg === '--uninstall') opts.uninstall = true;
    else if (arg === '--no-helper') opts.noHelper = true;
    else if (arg === '--helper-host' && argv[i + 1]) opts.helperHost = argv[++i];
    else if (arg === '--helper-port' && argv[i + 1]) opts.helperPort = Number(argv[++i]);
    else if (arg === '--install-watcher') opts.installWatcher = true;
    else if (arg === '--uninstall-watcher') opts.uninstallWatcher = true;
    else if (arg === '--enable') opts.enable = true;
    else if (arg === '--disable') opts.disable = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function findT3App(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) {
      throw new Error(`T3 Code app not found at: ${explicitPath}`);
    }
    return explicitPath;
  }
  for (const candidate of DEFAULT_APP_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Could not find T3 Code app. Checked: ${DEFAULT_APP_CANDIDATES.join(', ')}. Pass --app <path>.`,
  );
}

function getAppExecutable(appPath) {
  const macosDir = path.join(appPath, 'Contents', 'MacOS');
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  if (fs.existsSync(plistPath)) {
    const plist = fs.readFileSync(plistPath, 'utf8');
    const match = plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/);
    if (match) {
      const candidate = path.join(macosDir, match[1]);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  const entries = fs.readdirSync(macosDir);
  if (entries.length === 0) throw new Error(`No executable found in ${macosDir}`);
  return path.join(macosDir, entries[0]);
}

function getAppVersion(appPath) {
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plistPath)) return 'unknown';
  const plist = fs.readFileSync(plistPath, 'utf8');
  const match = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
  return match ? match[1] : 'unknown';
}

function ensureElectronRuntime(appPath, rawArgv) {
  if (process.versions && process.versions.electron) return;
  if (process.env.T3_PLUGINS_REEXEC === '1') {
    throw new Error('Failed to enter Electron Node runtime to read app.asar.');
  }
  const execPath = getAppExecutable(appPath);
  const res = spawnSync(execPath, [__filename, ...rawArgv], {
    stdio: 'inherit',
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      T3_PLUGINS_REEXEC: '1',
    },
  });
  process.exit(res.status ?? 1);
}

function hashDirectory(dir) {
  const hash = crypto.createHash('sha256');
  const files = [];
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  walk(dir);
  files.sort();
  for (const file of files) {
    hash.update(path.relative(dir, file));
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

function syncTree(srcDir, dstDir, { ignoreTop = new Set(), skipFiles = new Set(), compareContent = false } = {}) {
  const stats = { copied: 0, skipped: 0, removed: 0 };
  fs.mkdirSync(dstDir, { recursive: true });
  const expected = new Set();

  function walk(rel) {
    const src = rel ? path.join(srcDir, rel) : srcDir;
    const dst = rel ? path.join(dstDir, rel) : dstDir;
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (!rel && ignoreTop.has(entry.name)) continue;
      if (skipFiles.has(childRel)) continue;
      const srcPath = path.join(src, entry.name);
      const dstPath = path.join(dst, entry.name);
      if (entry.isDirectory()) {
        expected.add(childRel);
        walk(childRel);
      } else if (entry.isFile()) {
        expected.add(childRel);
        const srcStat = fs.statSync(srcPath);
        let unchanged = false;
        if (fs.existsSync(dstPath)) {
          const dstStat = fs.statSync(dstPath);
          if (dstStat.isFile() && dstStat.size === srcStat.size) {
            unchanged = compareContent
              ? fs.readFileSync(srcPath).equals(fs.readFileSync(dstPath))
              : true;
          }
        }
        if (unchanged) {
          stats.skipped++;
        } else {
          fs.writeFileSync(dstPath, fs.readFileSync(srcPath));
          stats.copied++;
        }
      }
    }
  }

  walk('');

  function prune(rel) {
    const dst = rel ? path.join(dstDir, rel) : dstDir;
    for (const entry of fs.readdirSync(dst, { withFileTypes: true })) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (!rel && ignoreTop.has(entry.name)) continue;
      if (skipFiles.has(childRel)) continue;
      const dstPath = path.join(dst, entry.name);
      if (!expected.has(childRel)) {
        fs.rmSync(dstPath, { recursive: true, force: true });
        stats.removed++;
      } else if (entry.isDirectory()) {
        prune(childRel);
      }
    }
  }

  prune('');
  return stats;
}

export function injectIntoIndexHtml(html, meta) {
  const cleaned = html.replace(
    new RegExp(`${INJECT_START}[\\s\\S]*?${INJECT_END}\\s*`, 'g'),
    '',
  );
  const safeMeta = JSON.stringify(meta).replace(/</g, '\\u003c');
  const snippet = [
    INJECT_START,
    `<script>window.__T3_EXT_META__=${safeMeta};</script>`,
    '<script src="/ext/core/ws-hook.js"></script>',
    '<script src="/ext/core/markdown-hook.js"></script>',
    '<script type="module" src="/ext/core/loader.js"></script>',
    INJECT_END,
  ].join('\n    ');

  const moduleScriptIdx = cleaned.search(/<script\b[^>]*type=["']module["']/i);
  if (moduleScriptIdx !== -1) {
    return `${cleaned.slice(0, moduleScriptIdx)}${snippet}\n    ${cleaned.slice(moduleScriptIdx)}`;
  }
  const headCloseIdx = cleaned.search(/<\/head>/i);
  if (headCloseIdx !== -1) {
    return `${cleaned.slice(0, headCloseIdx)}    ${snippet}\n  ${cleaned.slice(headCloseIdx)}`;
  }
  throw new Error('Could not find insertion point in T3 index.html');
}

function readManifest(outDir) {
  const manifestPath = path.join(outDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

function getRealAsarSig(asarPath) {
  const prevNoAsar = process.noAsar;
  process.noAsar = true;
  try {
    const stat = fs.statSync(asarPath);
    return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } finally {
    process.noAsar = prevNoAsar;
  }
}

function readHelperConfig() {
  if (!fs.existsSync(HELPER_CFG_FILE)) return null;
  try {
    const cfg = JSON.parse(fs.readFileSync(HELPER_CFG_FILE, 'utf8'));
    if (!cfg?.token || !cfg?.port) return null;
    const host = cfg.host || DEFAULT_HELPER_HOST;
    return { host, port: Number(cfg.port), token: cfg.token, url: `http://${host}:${Number(cfg.port)}` };
  } catch {
    return null;
  }
}

function syncHelperScript() {
  if (!fs.existsSync(HELPER_SRC_FILE)) return false;
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const src = fs.readFileSync(HELPER_SRC_FILE);
  if (fs.existsSync(HELPER_DST_FILE) && fs.readFileSync(HELPER_DST_FILE).equals(src)) return false;
  fs.writeFileSync(HELPER_DST_FILE, src);
  return true;
}

function ensureHelperFiles(opts) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const existing = readHelperConfig();
  const token = existing?.token || crypto.randomBytes(32).toString('hex');
  const host = opts.helperHost || existing?.host || DEFAULT_HELPER_HOST;
  const port = Number.isFinite(opts.helperPort) && opts.helperPort > 0
    ? opts.helperPort
    : existing?.port || DEFAULT_HELPER_PORT;
  fs.writeFileSync(HELPER_CFG_FILE, JSON.stringify({ host, port, token }, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.chmodSync(HELPER_CFG_FILE, 0o600);
  const scriptChanged = syncHelperScript();
  return { host, port, token, url: `http://${host}:${port}`, scriptChanged };
}

function isAgentLoaded(label) {
  const uid = process.getuid();
  return spawnSync('launchctl', ['print', `gui/${uid}/${label}`], { stdio: 'ignore' }).status === 0;
}

function detectCommitSha(dir) {
  if (fs.existsSync(path.join(dir, '.git'))) {
    const res = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 2000 });
    const sha = res.status === 0 ? res.stdout.trim() : '';
    if (SHA_RE.test(sha)) return sha.toLowerCase();
  }
  const commitFile = path.join(dir, '.commit');
  if (fs.existsSync(commitFile)) {
    const sha = fs.readFileSync(commitFile, 'utf8').trim();
    if (SHA_RE.test(sha)) return sha.toLowerCase();
  }
  return null;
}

function writeSourceMeta({ appPath, outDir, commitSha }) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const isManaged = path.resolve(__dirname) === path.resolve(MANAGED_SRC_DIR);
  const hasGit = !isManaged && fs.existsSync(path.join(__dirname, '.git'));
  const payload = {
    repo: UPDATE_REPO,
    branch: UPDATE_BRANCH,
    mode: hasGit ? 'git' : 'managed',
    repoDir: hasGit ? __dirname : null,
    srcDir: MANAGED_SRC_DIR,
    commitSha,
    appPath,
    outDir: path.resolve(outDir),
  };
  fs.writeFileSync(SOURCE_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

function restartHelperIfLoaded() {
  if (process.env.T3_PLUGINS_SELF_UPDATE === '1') return;
  if (!isAgentLoaded(HELPER_AGENT_LABEL)) return;
  const uid = process.getuid();
  spawnSync('launchctl', ['kickstart', '-k', `gui/${uid}/${HELPER_AGENT_LABEL}`], { stdio: 'ignore' });
}

function doSync(opts) {
  const appPath = findT3App(opts.app);
  const asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar');
  const clientSrc = path.join(asarPath, 'apps', 'server', 'dist', 'client');
  const indexSrc = path.join(clientSrc, 'index.html');

  if (!fs.existsSync(indexSrc)) {
    throw new Error(`Bundled T3 client not found at ${indexSrc}`);
  }

  let helperScriptChanged = false;
  let helperCfg = null;
  if (!opts.noHelper) {
    if (opts.install) {
      helperCfg = ensureHelperFiles(opts);
      helperScriptChanged = helperCfg.scriptChanged;
    } else if (fs.existsSync(HELPER_CFG_FILE)) {
      helperScriptChanged = syncHelperScript();
      helperCfg = readHelperConfig();
    }
  }
  const helperSig = helperCfg
    ? crypto.createHash('sha256').update(`${helperCfg.url}:${helperCfg.token}`).digest('hex').slice(0, 16)
    : 'none';

  const t3Version = getAppVersion(appPath);
  const asarSig = getRealAsarSig(asarPath);
  const extHash = hashDirectory(EXT_SRC_DIR);
  const commitSha = detectCommitSha(__dirname);
  const prev = readManifest(opts.out);
  const indexDst = path.join(opts.out, 'index.html');
  const asarChanged = !prev || prev.appPath !== appPath || prev.asarSig !== asarSig;
  if (helperCfg || opts.install) {
    writeSourceMeta({ appPath, outDir: opts.out, commitSha });
  }

  if (
    !opts.force &&
    prev &&
    !asarChanged &&
    prev.t3Version === t3Version &&
    prev.extHash === extHash &&
    (prev.commitSha || null) === commitSha &&
    (prev.helperSig || 'none') === helperSig &&
    fs.existsSync(indexDst) &&
    fs.readFileSync(indexDst, 'utf8').includes(INJECT_START)
  ) {
    if (helperScriptChanged) restartHelperIfLoaded();
    console.log(`[t3-plugins] Already up to date (T3 ${t3Version}, ext ${extHash}).`);
    return;
  }

  let clientStats = { copied: 0, skipped: 0, removed: 0 };
  if (opts.force || asarChanged) {
    clientStats = syncTree(clientSrc, opts.out, {
      ignoreTop: new Set(['ext', MANIFEST_NAME]),
      skipFiles: new Set(['index.html']),
      compareContent: false,
    });
  }

  const extStats = syncTree(EXT_SRC_DIR, path.join(opts.out, 'ext'), {
    compareContent: true,
  });

  const meta = {
    t3Version,
    extHash,
    commitSha,
    syncedAt: new Date().toISOString(),
    ...(helperCfg ? { helper: { url: helperCfg.url, token: helperCfg.token } } : {}),
  };
  const rawIndex = fs.readFileSync(indexSrc, 'utf8');
  const patchedIndex = injectIntoIndexHtml(rawIndex, meta);
  // Write index.html last so T3 Desktop's watcher reloads after all assets are ready.
  fs.writeFileSync(indexDst, patchedIndex, 'utf8');

  fs.writeFileSync(
    path.join(opts.out, MANIFEST_NAME),
    JSON.stringify({ appPath, t3Version, asarSig, extHash, commitSha, helperSig, syncedAt: meta.syncedAt }, null, 2) + '\n',
    'utf8',
  );

  if ((helperScriptChanged || asarChanged) && !opts.install) {
    restartHelperIfLoaded();
  }

  console.log(
    `[t3-plugins] Synced to ${opts.out} (T3 ${t3Version}, ext ${extHash}, helper ${helperCfg ? helperCfg.url : 'off'})` +
      ` | client +${clientStats.copied}/=${clientStats.skipped}/-${clientStats.removed}` +
      ` | ext +${extStats.copied}/=${extStats.skipped}/-${extStats.removed}`,
  );
}

function escapeXml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function listDirs(root) {
  const dirs = [root];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) dirs.push(...listDirs(path.join(root, entry.name)));
  }
  return dirs;
}

function installWatcher(opts) {
  const appPath = findT3App(opts.app);
  const execPath = getAppExecutable(appPath);
  const logPath = path.join(T3_HOME, 'custom-frontend-sync.log');
  const watchPaths = [
    path.join(appPath, 'Contents', 'Info.plist'),
    ...listDirs(EXT_SRC_DIR),
    ...(fs.existsSync(HELPER_SRC_FILE) ? [HELPER_SRC_FILE] : []),
  ];
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ELECTRON_RUN_AS_NODE</key>
    <string>1</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(execPath)}</string>
    <string>${escapeXml(__filename)}</string>
    <string>--app</string>
    <string>${escapeXml(appPath)}</string>
    <string>--out</string>
    <string>${escapeXml(opts.out)}</string>
  </array>
  <key>WatchPaths</key>
  <array>
${watchPaths.map((p) => `    <string>${escapeXml(p)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>2</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;

  fs.mkdirSync(path.dirname(LAUNCH_AGENT_PATH), { recursive: true });
  const uid = process.getuid();
  spawnSync('launchctl', ['bootout', `gui/${uid}/${LAUNCH_AGENT_LABEL}`], { stdio: 'ignore' });
  fs.writeFileSync(LAUNCH_AGENT_PATH, plist, 'utf8');
  const res = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, LAUNCH_AGENT_PATH], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`launchctl bootstrap failed: ${res.stderr || res.stdout}`);
  }
  console.log(`[t3-plugins] Installed LaunchAgent: ${LAUNCH_AGENT_PATH}`);
}

function installHelper(opts) {
  const appPath = findT3App(opts.app);
  const execPath = getAppExecutable(appPath);
  const logPath = path.join(T3_HOME, 'custom-frontend-helper.log');
  ensureHelperFiles(opts);
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${HELPER_AGENT_LABEL}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ELECTRON_RUN_AS_NODE</key>
    <string>1</string>
    <key>T3CODE_HOME</key>
    <string>${escapeXml(T3_HOME)}</string>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(execPath)}</string>
    <string>${escapeXml(HELPER_DST_FILE)}</string>
    <string>--config</string>
    <string>${escapeXml(HELPER_CFG_FILE)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
  fs.mkdirSync(path.dirname(HELPER_AGENT_PATH), { recursive: true });
  const uid = process.getuid();
  spawnSync('launchctl', ['bootout', `gui/${uid}/${HELPER_AGENT_LABEL}`], { stdio: 'ignore' });
  fs.writeFileSync(HELPER_AGENT_PATH, plist, 'utf8');
  const res = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, HELPER_AGENT_PATH], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`launchctl bootstrap (helper) failed: ${res.stderr || res.stdout}`);
  }
  console.log(`[t3-plugins] Installed helper LaunchAgent: ${HELPER_AGENT_PATH}`);
}

function uninstallHelper({ removeFiles = true } = {}) {
  const uid = process.getuid();
  spawnSync('launchctl', ['bootout', `gui/${uid}/${HELPER_AGENT_LABEL}`], { stdio: 'ignore' });
  if (fs.existsSync(HELPER_AGENT_PATH)) {
    fs.rmSync(HELPER_AGENT_PATH);
    console.log(`[t3-plugins] Removed helper LaunchAgent: ${HELPER_AGENT_PATH}`);
  }
  if (removeFiles) {
    if (fs.existsSync(HELPER_CFG_FILE)) fs.rmSync(HELPER_CFG_FILE);
    if (fs.existsSync(HELPER_DST_FILE)) fs.rmSync(HELPER_DST_FILE);
    if (fs.existsSync(SOURCE_FILE)) fs.rmSync(SOURCE_FILE);
  }
}

function uninstallWatcher() {
  const uid = process.getuid();
  spawnSync('launchctl', ['bootout', `gui/${uid}/${LAUNCH_AGENT_LABEL}`], { stdio: 'ignore' });
  if (fs.existsSync(LAUNCH_AGENT_PATH)) {
    fs.rmSync(LAUNCH_AGENT_PATH);
    console.log(`[t3-plugins] Removed LaunchAgent: ${LAUNCH_AGENT_PATH}`);
  } else {
    console.log('[t3-plugins] LaunchAgent is not installed.');
  }
}

function updateDesktopSettings(outDir, enable) {
  const settingsPath = path.join(T3_HOME, 'userdata', 'desktop-settings.json');
  const current = fs.existsSync(settingsPath)
    ? JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    : {};
  if (enable) current.customFrontend = { directory: path.resolve(outDir) };
  else delete current.customFrontend;
  fs.writeFileSync(settingsPath, JSON.stringify(current), 'utf8');
  console.log(
    enable
      ? `[t3-plugins] Enabled customFrontend in ${settingsPath}. Restart T3 Code (or select it in View -> Use Custom Frontend...).`
      : `[t3-plugins] Cleared customFrontend in ${settingsPath}. Restart T3 Code to use the bundled frontend.`,
  );
}

function printStatus(opts) {
  let appPath = null;
  let appVersion = 'not found';
  try {
    appPath = findT3App(opts.app);
    appVersion = getAppVersion(appPath);
  } catch {}
  const manifest = readManifest(opts.out);
  const settingsPath = path.join(T3_HOME, 'userdata', 'desktop-settings.json');
  const desktopSettings = fs.existsSync(settingsPath)
    ? JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    : {};
  const helperCfg = readHelperConfig();
  console.log(
    JSON.stringify(
      {
        appPath,
        appVersion,
        outDir: opts.out,
        synced: manifest,
        currentExtHash: hashDirectory(EXT_SRC_DIR),
        desktopCustomFrontend: desktopSettings.customFrontend ?? null,
        watcherLoaded: isAgentLoaded(LAUNCH_AGENT_LABEL),
        helperLoaded: isAgentLoaded(HELPER_AGENT_LABEL),
        helperUrl: helperCfg?.url ?? null,
      },
      null,
      2,
    ),
  );
}

function main() {
  const rawArgv = process.argv.slice(2);
  const opts = parseArgs(rawArgv);
  if (opts.help) {
    console.log(`Usage: node sync.mjs [options]
  --install              Sync frontend, install auto-sync watcher, and install local read-only helper (macOS)
  --no-helper            With --install, skip the local Antigravity helper (pure frontend mode)
  --helper-host <host>   Helper bind host (default: ${DEFAULT_HELPER_HOST})
  --helper-port <port>   Helper listen port (default: ${DEFAULT_HELPER_PORT})
  --uninstall            Remove watcher and helper LaunchAgents (macOS) and clear helper config
  --app <path>           Path to T3 Code .app bundle
  --out <path>           Output custom frontend directory (default: ${DEFAULT_OUT_DIR})
  --force                Force re-sync all bundled assets
  --status               Print sync, settings, watcher, and helper status
  --install-watcher      Install auto-sync LaunchAgent only
  --uninstall-watcher    Remove auto-sync LaunchAgent only
  --enable               Write customFrontend directory into desktop-settings.json
  --disable              Remove customFrontend from desktop-settings.json`);
    return;
  }
  if (opts.status) return printStatus(opts);
  if (opts.uninstall) {
    uninstallWatcher();
    uninstallHelper({ removeFiles: true });
    if (fs.existsSync(opts.out)) {
      const appPath = findT3App(opts.app);
      ensureElectronRuntime(appPath, ['--no-helper', '--out', opts.out, ...(opts.app ? ['--app', opts.app] : [])]);
      doSync({ ...opts, noHelper: true });
    }
    return;
  }
  if (opts.uninstallWatcher) return uninstallWatcher();
  if (opts.disable) return updateDesktopSettings(opts.out, false);

  const appPath = findT3App(opts.app);
  ensureElectronRuntime(appPath, rawArgv);
  if (opts.install && opts.noHelper) uninstallHelper({ removeFiles: true });
  doSync(opts);
  if (opts.install) {
    installWatcher(opts);
    if (!opts.noHelper) installHelper(opts);
  } else if (opts.installWatcher) {
    installWatcher(opts);
  }
  if (opts.enable) updateDesktopSettings(opts.out, true);
}

if (path.resolve(process.argv[1] || '') === __filename) {
  main();
}
