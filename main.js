const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, protocol, safeStorage, screen, session: electronSession, shell } = require('electron');
const { Worker } = require('worker_threads');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const pty = require('node-pty');
const log = require('electron-log');
// getFolderIndexMtimeMs moved to session-cache.js
const { startMcpServer, shutdownMcpServer, shutdownAll: shutdownAllMcp, resolvePendingDiff, rekeyMcpServer, cleanStaleLockFiles } = require('./mcp-bridge');
// PTY processes live in a separate daemon so sessions
// survive quitting, reloading or updating the app — see pty-daemon.js.
const { PtyClient, defaultSocketPath } = require('./pty-client');
const { fetchAndTransformUsage } = require('./claude-auth');
const { runStatsCommand, refreshStatsCache } = require('./stats-refresh');
const { readHead } = require('./jsonl-scan');
const codexAuth = require('./codex-auth');
const { SCHEME, ensureLaunchToken, parseLaunchUrl } = require('./url-launch');

// SWITCHBOARD_DATA_DIR isolates a dev/test instance from the installed app:
// db.js puts switchboard.db under it, and pointing userData there gives the
// instance its own single-instance lock (requestSingleInstanceLock keys on
// userData), so both can run side by side.
if (process.env.SWITCHBOARD_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.SWITCHBOARD_DATA_DIR, 'electron'));
}

log.transports.file.level = app.isPackaged ? 'info' : 'debug';
log.transports.console.level = app.isPackaged ? 'info' : 'debug';

try { require('electron-reloader')(module, { watchRenderer: true }); } catch {};

// Clean env for child processes — strips Electron internals that cause nested
// Electron apps (or node-pty inside them) to malfunction, and pins a UTF-8
// LC_CTYPE when the launch environment has no locale. See pty-env.js.
const { buildPtyEnv } = require('./pty-env');
const cleanPtyEnv = buildPtyEnv(process.env);
const { shouldStartFresh, shouldBlockArchivedSession } = require('./session-launch');
const { createTerminalActivity } = require('./terminal-activity');

// Shell profiles → shell-profiles.js
const { discoverShellProfiles, getShellProfiles, resolveShell, isWindows, isWslShell, windowsToWslPath, shellArgs, quoteArgvForShell } = require('./shell-profiles');
const { scanSchedules } = require('./schedule-runner');
const { encodeProjectPath } = require('./encode-project-path');
const { resolveEffectiveSettings } = require('./resolve-effective-settings');
const { listProjectDirectory, readProjectFile, readPreviewFile, openFileExternally } = require('./project-files');
const { manageProjectEntry } = require('./file-management');
const { resolveTerminalFiles } = require('./terminal-file-links');
const { PREVIEW_SCHEME, PREVIEW_SCHEMES, handlePreviewAssetRequest } = require('./preview-assets');
const { GITHUB_ASSET_SCHEME, GITHUB_ASSET_SCHEMES, createGithubAssetHandler } = require('./github-assets');
// One call for every scheme: a second call would replace the first.
protocol.registerSchemesAsPrivileged([...PREVIEW_SCHEMES, ...GITHUB_ASSET_SCHEMES]);
const { createTaskManager } = require('./task-manager');
const { lastAssistantMessage, currentActivity } = require('./session-preview');
const { createPreviewWatcher } = require('./preview-urls');
const { createPreviewMcpServer } = require('./preview-mcp');
const { createChatSuggester } = require('./chat-suggest');
const { repoInfoForPath, repoInfoForPaths, findLocalClones } = require('./repo-info');
const githubTracker = require('./github-tracker');
const notionTodo = require('./notion-todo');
const helpscout = require('./helpscout');
const supportDesk = require('./support-desk');
const supportBackend = require('./support-backend');
const { AccessWatch, runningToolReason } = require('./access-watch');
const { AccessPanel } = require('./access-panel');
const { PromptNudge, CHECK_AFTER_MS: PROMPT_CHECKS_MS } = require('./prompt-nudge');
const grafana = require('./grafana');
const observability = require('./observability');
const bugsnag = require('./bugsnag');
const revenuecat = require('./revenuecat');
const appstores = require('./appstores');
const projectMaps = require('./project-maps');
const sleepControl = require('./sleep-control');


// --- Auto-updater (only in packaged builds) ---
// A build made from a local checkout carries `localBuild` in its package.json
// (electron-builder -c.extraMetadata.localBuild=true). It must never update
// itself: a release from upstream would replace it, and its changes with it.
const LOCAL_BUILD = (() => { try { return !!require('./package.json').localBuild; } catch { return false; } })();
let autoUpdater = null;
if ((app.isPackaged || process.env.FORCE_UPDATER) && !LOCAL_BUILD) {
  autoUpdater = require('electron-updater').autoUpdater;
  autoUpdater.logger = log;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  if (!app.isPackaged) autoUpdater.forceDevUpdateConfig = true;

  function sendUpdaterEvent(type, data) {
    log.info(`[updater] ${type}`, data || '');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater-event', type, data);
    }
  }
  autoUpdater.on('checking-for-update', () => sendUpdaterEvent('checking'));
  autoUpdater.on('update-available', (info) => sendUpdaterEvent('update-available', info));
  autoUpdater.on('update-not-available', (info) => sendUpdaterEvent('update-not-available', info));
  autoUpdater.on('download-progress', (progress) => sendUpdaterEvent('download-progress', progress));
  autoUpdater.on('update-downloaded', (info) => sendUpdaterEvent('update-downloaded', info));
  autoUpdater.on('error', (err) => {
    log.error('[updater] Error:', err?.message || String(err));
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater-event', 'error', { message: err?.message || String(err) });
    }
  });
}
const {
  DATA_DIR,
  getMeta, getAllMeta, toggleStar, setName, setArchived,
  isCachePopulated, getAllCached, getCachedByFolder, getCachedSession, upsertCachedSessions,
  updateCachedAiTitle,
  deleteCachedSession, deleteCachedFolder,
  getFolderMeta, getAllFolderMeta, setFolderMeta,
  upsertSearchEntries, updateSearchTitle, deleteSearchSession, deleteSearchFolder, deleteSearchType,
  searchByType, isSearchIndexPopulated, searchFtsRecreated,
  getSetting, setSetting, deleteSetting,
  copySessionAssignment, moveSessionAssignment, rekeyPlanLinks,
  addSessionLink, listSessionLinks, rekeySessionLinks,
  closeDb,
} = require('./db');
const dbModule = require('./db');

const { getHarness, DEFAULT_HARNESS, transcriptPath, availableHarnesses, allHarnesses, progressBusyState, withLaunchFlags,
        harnessForFolder: getHarnessForFolder } = require('./harnesses');
const claudeHarness = getHarness(DEFAULT_HARNESS);
const PROJECTS_DIR = claudeHarness.sessionsRoot();
const PLANS_DIR = path.join(os.homedir(), '.claude', 'plans');
const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const STATS_CACHE_PATH = path.join(CLAUDE_DIR, 'stats-cache.json');

// Active PTY sessions. The pty processes themselves belong to the daemon; each
// entry here is the app's view of one — bookkeeping plus a handle to write to it.
const activeSessions = new Map();

// A page to show beside a session: from Claude's open_preview tool, or a
// dev-server or artifact link seen in its output (preview-urls.js).
/** A popup from a preview page that signs in: Google, Apple, or Claude's own. */
function isPreviewSignIn(url) {
  if (url === 'about:blank' || url === '') return true;
  try {
    const host = new URL(url).hostname;
    return ['accounts.google.com', 'appleid.apple.com', 'claude.ai', 'anthropic.com'].some(h => host === h || host.endsWith('.' + h));
  } catch { return false; }
}

function sendPreview(sessionId, url, source) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const session = activeSessions.get(sessionId);
  mainWindow.webContents.send('preview-open', session?.realSessionId || sessionId, url, source);
  return true;
}
// A walkthrough's step: its files in Files changed beside the session
// (session-context.js). Resolves with what the window did: { shown, missing },
// { queued } or { error }, so the tool never reports what did not happen.
const prStepReplies = new Map(); // request id → resolve
const PR_STEP_REPLY_MS = 8000;
function sendPrStep(sessionId, step) {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve({ error: 'Switchboard has no window to show them in.' });
  const session = activeSessions.get(sessionId);
  const requestId = require('crypto').randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      prStepReplies.delete(requestId);
      resolve({ error: 'Switchboard did not answer in time; the files may not be shown.' });
    }, PR_STEP_REPLY_MS);
    prStepReplies.set(requestId, (result) => { clearTimeout(timer); resolve(result || { error: 'No answer from the window.' }); });
    mainWindow.webContents.send('pr-step-show', session?.realSessionId || sessionId, step, requestId);
  });
}
ipcMain.on('pr-step-result', (_event, requestId, result) => {
  const done = prStepReplies.get(requestId);
  if (done) { prStepReplies.delete(requestId); done(result); }
});
const previewMcp = createPreviewMcpServer({
  onOpen: (sessionId, url) => sendPreview(sessionId, url, 'tool'),
  onShowPrFiles: (sessionId, step) => sendPrStep(sessionId, step),
  // end_session: the window stops and archives the session once its turn ends.
  onEndSession: (sessionId, reason) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const session = activeSessions.get(sessionId);
    const id = session?.realSessionId || sessionId;
    log.info(`[end-session] ${id} asked to end${reason ? `: ${reason}` : ''}`);
    mainWindow.webContents.send('session-end-requested', id);
    return true;
  },
  isAutoSession: (sessionId) => {
    const id = activeSessions.get(sessionId)?.realSessionId || sessionId;
    try { return dbModule.isAutoStartedSession(id); } catch { return false; }
  },
  log,
  scriptDir: app.getPath('userData'),
});
let mainWindow = null;
let appIsQuitting = false;

const ptyClient = new PtyClient({
  socketPath: defaultSocketPath(DATA_DIR),
  dataDir: DATA_DIR,
  execPath: process.execPath,
  daemonScript: path.join(__dirname, 'pty-daemon.js'),
  appVersion: app.getVersion(),
  log,
  // A lost daemon connection ends every session we knew. If the daemon was
  // still there, the sessions it runs come back as adopted ones.
  onReconnect: () => adoptDaemonSessions(),
});

// --- switchboard:// launches (see url-launch.js) ---
// macOS delivers the URL through open-url, also when it starts the app for it,
// so open-url is registered before ready and launches are queued until the
// renderer has subscribed (launch-session-ready).
let launchRendererReady = false;
let windowStartupDone = false;
const queuedLaunches = [];

function rejectLaunch(reason) {
  log.warn(`[launch] rejected: ${reason}`);
  const show = () => {
    if (Notification.isSupported()) {
      new Notification({ title: 'Switchboard refused to start a session', body: reason }).show();
    }
  };
  if (app.isReady()) show(); else app.whenReady().then(show);
}

function handleLaunchUrl(rawUrl) {
  let token;
  try {
    token = ensureLaunchToken(app.getPath('userData'));
  } catch (err) {
    rejectLaunch(`cannot read launch-token: ${err.message}`);
    return;
  }
  const result = parseLaunchUrl(rawUrl, { token });
  if (!result.ok) {
    rejectLaunch(result.reason);
    return;
  }
  log.info(`[launch] new session in ${result.projectPath}`);
  queuedLaunches.push({ projectPath: result.projectPath, prompt: result.prompt });
  flushLaunches();
}

function flushLaunches() {
  // On macOS the app keeps running with every window closed: reopen one, and its
  // renderer drains the queue once it subscribes.
  if (windowStartupDone && (!mainWindow || mainWindow.isDestroyed())) {
    createWindow();
    return;
  }
  if (!launchRendererReady || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  // A background instance (a dev copy beside the real app) never takes focus.
  if (process.env.SWITCHBOARD_OPEN_IN_BACKGROUND) mainWindow.showInactive();
  else { mainWindow.show(); mainWindow.focus(); }
  while (queuedLaunches.length) {
    mainWindow.webContents.send('launch-session', queuedLaunches.shift());
  }
}

app.on('open-url', (event, rawUrl) => {
  event.preventDefault();
  handleLaunchUrl(rawUrl);
});

ipcMain.on('launch-session-ready', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  launchRendererReady = true;
  flushLaunches();
});

/**
 * The slice of session bookkeeping that has to survive this process. The daemon
 * stores it opaquely and hands it back on the next launch (see adoptDaemonSessions).
 */
function sessionState({ projectPath, projectFolder, knownJsonlFiles, sessionSlug, isPlainTerminal, sessionOptions, runtime }) {
  return {
    projectPath,
    projectFolder,
    knownJsonlFiles: knownJsonlFiles ? [...knownJsonlFiles] : [],
    sessionSlug: sessionSlug || null,
    isPlainTerminal: !!isPlainTerminal,
    forkFrom: sessionOptions?.forkFrom || null,
    // Which CLI drives the session (harnesses/), so an adopted session parses
    // its output with the right harness.
    runtime: runtime || null,
    projectId: sessionOptions?.projectId || null,
    openedAt: Date.now(),
  };
}

/**
 * Wire the data/exit stream for one session and remember how to reach it.
 * Called both for freshly spawned sessions and for sessions adopted from a
 * daemon that outlived the previous app run.
 */
function trackSession(sessionId, session) {
  activeSessions.set(sessionId, session);
  ptyClient.onData(sessionId, (data, meta) => handleSessionData(session, sessionId, data, meta));
  ptyClient.onExit(sessionId, (exitCode, signal) => handleSessionExit(session, sessionId, exitCode, signal));
}

/**
 * The daemon was started by a Switchboard build that has since been replaced.
 * macOS ties permission grants to the code signature of the process that owns
 * a shell, so every session under the old daemon keeps triggering prompts like
 * "Switchboard would like to access data from other apps" — and allowing them
 * never sticks. Swap in a fresh daemon: silently when it is idle, otherwise
 * only if the user agrees to end the running sessions.
 */
async function replaceOutdatedDaemon(hello) {
  const running = await ptyClient.list().catch(() => []);
  if (running.length > 0) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Restart Sessions', 'Later'],
      defaultId: 0,
      cancelId: 1,
      message: 'Switchboard was updated, but your sessions still run under the previous version.',
      detail: `macOS keeps asking for permissions (such as access to other apps' data) for these ${running.length} session(s) until they restart. Restarting ends them; Claude sessions can be resumed afterwards.`,
    });
    if (response !== 0) {
      log.warn(`[ptyd] keeping outdated daemon (pid ${hello.pid}) with ${running.length} session(s)`);
      return hello;
    }
  }
  log.info(`[ptyd] replacing outdated daemon (pid ${hello.pid}, ${running.length} session(s))`);
  try {
    const fresh = await ptyClient.restartDaemon();
    log.info(`[ptyd] connected to fresh daemon (pid ${fresh.pid})`);
    return fresh;
  } catch (err) {
    log.error(`[ptyd] daemon restart failed: ${err.message}`);
  }
  // Never leave the app without a daemon: reach whichever one is there now,
  // spawning a new one if the old daemon is gone.
  try {
    return await ptyClient.connect();
  } catch (err) {
    dialog.showErrorBox('Switchboard could not start its session daemon',
      `New sessions will not start until Switchboard is relaunched.\n\n${err.message}`);
    throw err;
  }
}

/**
 * Rebuild `activeSessions` from whatever the daemon is still running. Everything
 * the app needs to keep managing a session is stored in the daemon's per-session
 * `state` blob, because this process may be a completely new one.
 */
async function adoptDaemonSessions() {
  let running = [];
  try {
    running = await ptyClient.list();
  } catch (err) {
    log.error(`[ptyd] could not list sessions: ${err.message}`);
    return;
  }
  for (const { id, state } of running) {
    if (activeSessions.has(id) || activeSessions.has(state.realSessionId)) continue;
    const session = {
      pty: ptyClient.handle(id),
      rendererAttached: false,
      exited: false,
      altScreen: !!state.altScreen,
      projectPath: state.projectPath,
      firstResize: true,
      projectFolder: state.projectFolder,
      knownJsonlFiles: new Set(state.knownJsonlFiles || []),
      sessionSlug: state.sessionSlug || null,
      isPlainTerminal: !!state.isPlainTerminal,
      // Sessions adopted from a daemon started before harnesses existed are Claude.
      runtime: state.isPlainTerminal ? null : (state.runtime || DEFAULT_HARNESS),
      forkFrom: state.forkFrom || null,
      activity: state.isPlainTerminal ? createTerminalActivity({ canPollProcess: false }) : null,
      // Watches the output for dev-server and artifact links (preview-urls.js).
      previewWatcher: state.isPlainTerminal ? null : createPreviewWatcher(),
      projectId: state.projectId || null,
      // A Codex session still waiting for its transcript keeps waiting.
      pendingLaunch: state.realSessionId ? null : (state.pendingLaunch || null),
      // The IDE MCP server lived in the previous app process and is gone.
      mcpServer: null,
      _openedAt: state.openedAt || Date.now(),
      _adopted: true,
    };
    trackSession(id, session);
    // A Codex session learns its real id only after launch (resolvePendingLaunches);
    // the daemon keeps it under the launch id, the app under the real one.
    if (state.realSessionId && state.realSessionId !== id) {
      session.realSessionId = state.realSessionId;
      activeSessions.delete(id);
      activeSessions.set(state.realSessionId, session);
    }
    if (session.activity) startTerminalActivitySweep();
    log.info(`[ptyd] adopted running session ${id}`);
  }
  if (running.length > 0) {
    log.info(`[ptyd] adopted ${running.length} session(s) that outlived the last app run`);
  }
}

// Sidebar background: the window controls sit over the sidebar, so the overlay on
// Windows/Linux has to be painted the same colour or it shows as a lighter block.
// Kept in sync with #sidebar in style.css.
const CHROME_BG = '#18181f';
const CHROME_SYMBOL = '#9090a8';

// Per-platform frameless window options. macOS keeps its traffic lights and we place
// them ourselves; Windows/Linux draw their controls into a titleBarOverlay we colour
// to match. Anything else falls back to the native title bar rather than shipping a
// window with no way to close it.
function windowChromeOptions() {
  if (process.platform === 'darwin') {
    return {
      titleBarStyle: 'hidden',
      // Vertically centred in the 44px strip the headers reserve for it.
      trafficLightPosition: { x: 18, y: 15 },
    };
  }
  if (process.platform === 'win32' || process.platform === 'linux') {
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: CHROME_BG, symbolColor: CHROME_SYMBOL, height: 40 },
    };
  }
  return {};
}

function createWindow() {
  // Restore saved window bounds
  const savedBounds = getSetting('global')?.windowBounds;
  let bounds = { width: 1400, height: 900 };

  let restorePosition = null;
  if (savedBounds && savedBounds.width && savedBounds.height) {
    bounds.width = savedBounds.width;
    bounds.height = savedBounds.height;

    // Only restore position if it's on a visible display
    if (savedBounds.x != null && savedBounds.y != null) {
      const displays = screen.getAllDisplays();
      const onScreen = displays.some(d => {
        const b = d.bounds;
        return savedBounds.x >= b.x - 100 && savedBounds.x < b.x + b.width &&
               savedBounds.y >= b.y - 100 && savedBounds.y < b.y + b.height;
      });
      if (onScreen) {
        restorePosition = { x: savedBounds.x, y: savedBounds.y };
      }
    }
  }

  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 800,
    minHeight: 500,
    title: 'Switchboard',
    icon: path.join(__dirname, 'build', 'icon.png'),
    // Frameless chrome: the app's own sidebar/terminal headers fill the strip the
    // native title bar used to occupy. The window controls stay native and sit on
    // top of that strip, which is why the renderer insets around them per platform
    // (see the .platform-* rules in style.css) and marks header areas as drag
    // regions, or the window would have nothing left to grab.
    ...windowChromeOptions(),
    // A dev window driven by tests opens behind whatever the user works in.
    ...(process.env.SWITCHBOARD_OPEN_IN_BACKGROUND ? { show: false } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      contextIsolation: true,
      // The preview browser beside a session (file-panel.js); locked down below.
      webviewTag: true,
    },
  });

  if (process.env.SWITCHBOARD_OPEN_IN_BACKGROUND) {
    // No dock icon and never activated: macOS otherwise brings a freshly
    // launched app to the front, window or not.
    if (process.platform === 'darwin') app.setActivationPolicy('accessory');
    mainWindow.once('ready-to-show', () => mainWindow.showInactive());
  }

  // A preview page gets no preload and no Node, in its own lasting partition
  // (a claude.ai login there stays), and opens new windows in the system browser.
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    // The Grafana tab's dashboards keep their own login (grafana-view.js).
    params.partition = params.partition === 'persist:grafana' ? 'persist:grafana' : 'persist:preview';
    if (!/^(https?|file):/i.test(params.src || '')) event.preventDefault();
  });
  // Google refuses sign-in in a browser that says it is Electron: the preview
  // passes for the Chrome it is.
  const previewSession = electronSession.fromPartition('persist:preview');
  previewSession.setUserAgent(mainWindow.webContents.getUserAgent().replace(/ (Electron|Switchboard|switchboard)\/\S+/g, ''));
  mainWindow.webContents.on('did-attach-webview', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      // A sign-in popup must stay in the preview's partition, or the page that
      // opened it never hears back. Anything else opens in the system browser.
      if (isPreviewSignIn(url)) {
        return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true, webPreferences: { partition: 'persist:preview', sandbox: true, contextIsolation: true, nodeIntegration: false } } };
      }
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
  });

  // Set position after creation to prevent macOS from clamping size
  if (restorePosition) {
    mainWindow.setBounds({ ...restorePosition, width: bounds.width, height: bounds.height });
  }

  launchRendererReady = false;
  mainWindow.webContents.on('did-start-loading', () => { launchRendererReady = false; });
  mainWindow.loadFile(path.join(__dirname, 'public', 'index.html'));

  // Open external links in the system browser instead of a child BrowserWindow
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    }
  });
  // Override window.open so xterm WebLinksAddon's default handler (which does
  // window.open() then sets location.href) routes through our IPC instead of
  // creating a child BrowserWindow.
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.executeJavaScript(`
      window.open = function(url) {
        if (url && /^https?:\\/\\//i.test(url)) { window.api.openExternal(url); return null; }
        const proxy = {};
        Object.defineProperty(proxy, 'location', { get() {
          const loc = {};
          Object.defineProperty(loc, 'href', {
            set(u) { if (/^https?:\\/\\//i.test(u)) window.api.openExternal(u); }
          });
          return loc;
        }});
        return proxy;
      };
      void 0;
    `);
  });

  // Prevent Cmd+R / Ctrl+Shift+R from reloading the page (Chromium built-in).
  // Ctrl+R alone on macOS is NOT a reload shortcut and must pass through to xterm
  // for reverse-i-search.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    if (key === 'r' && input.meta) event.preventDefault();
    if (key === 'r' && input.control && input.shift) event.preventDefault();
  });

  // Back and forward (nav-history.js): a swipe between pages on macOS, the
  // mouse's side buttons on Windows and Linux. The mouse buttons on macOS and
  // Cmd+[ / Cmd+] reach the page itself.
  const navStep = (dir, how) => {
    log.info(`[nav] ${dir < 0 ? 'back' : 'forward'} by ${how}`);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('nav-step', dir);
  };
  mainWindow.on('swipe', (_e, direction) => {
    if (direction === 'right') navStep(-1, 'swipe');
    else if (direction === 'left') navStep(1, 'swipe');
  });
  mainWindow.on('app-command', (_e, command) => {
    if (command === 'browser-backward') navStep(-1, 'app-command');
    else if (command === 'browser-forward') navStep(1, 'app-command');
  });

  // Save window bounds on move/resize (debounced)
  let boundsTimer = null;
  const saveBounds = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
      const b = mainWindow.getBounds();
      const global = getSetting('global') || {};
      global.windowBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
      setSetting('global', global);
    }, 500);
  };
  mainWindow.on('resize', saveBounds);
  mainWindow.on('move', saveBounds);

  // In fullscreen macOS hides the traffic lights, so the space the headers reserve
  // for them becomes a dead gap. Tell the renderer to reclaim it.
  const sendFullscreen = (isFullscreen) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('fullscreen-changed', isFullscreen);
    }
  };
  mainWindow.on('enter-full-screen', () => sendFullscreen(true));
  mainWindow.on('leave-full-screen', () => sendFullscreen(false));

  // Also save immediately before close (debounce may not have flushed)
  mainWindow.on('close', () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    if (!mainWindow.isMinimized()) {
      const b = mainWindow.getBounds();
      const global = getSetting('global') || {};
      global.windowBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
      setSetting('global', global);
    }
  });

  mainWindow.on('closed', () => {
    // Sessions live in the pty daemon and deliberately keep running: closing the
    // window (or quitting entirely) must not interrupt a turn in progress. They
    // are reattached — scrollback and all — the next time a window opens.
    for (const [, session] of activeSessions) {
      session.rendererAttached = false;
      session.mcpServer = null;
    }
    // The IDE MCP servers answer to this window. With it gone, a diff would wait
    // for a reply nobody can give: shut them down so Claude carries on without.
    shutdownAllMcp();
    taskManager.shutdown();
    mainWindow = null;
  });
}

function buildMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'toggleDevTools' },
        { type: 'separator' },
        // Not the zoom roles: they zoom whatever Electron counts as focused,
        // which can be nothing (or another window) while Switchboard is in front.
        { label: 'Actual Size', accelerator: 'CommandOrControl+0', click: () => zoomMainWindow(0) },
        { label: 'Zoom In', accelerator: 'CommandOrControl+Plus', click: () => zoomMainWindow(0.5) },
        // Cmd+= (no Shift) zooms in too, as in a browser.
        { label: 'Zoom In', accelerator: 'CommandOrControl+=', click: () => zoomMainWindow(0.5), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Zoom Out', accelerator: 'CommandOrControl+-', click: () => zoomMainWindow(-0.5) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Zoom the main window by `step` levels, or back to normal with 0. */
function zoomMainWindow(step) {
  const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
  if (!wc) return;
  wc.zoomLevel = step === 0 ? 0 : Math.min(5, Math.max(-5, wc.zoomLevel + step));
}

// --- Session cache helpers ---

const { deriveProjectPath } = claudeHarness;

// Session cache → session-cache.js
const sessionCache = require('./session-cache');
const { SessionIndexer } = require('./session-indexer');
const sessionIndexer = new SessionIndexer({
  projectsDir: PROJECTS_DIR,
  onStatus: (text, type) => sessionCache.sendStatus(text, type),
  onChanged: () => sessionCache.notifyRendererProjectsChanged('sessions'),
  onError: err => log.error('[indexer]', err),
});
sessionCache.init({
  indexer: sessionIndexer,
  PROJECTS_DIR,
  activeSessions,
  getMainWindow: () => mainWindow,
  log,
  db: {
    deleteCachedFolder, getCachedByFolder, getCachedSession, upsertCachedSessions, deleteCachedSession,
    deleteSearchFolder, deleteSearchSession, upsertSearchEntries,
    setFolderMeta, getAllFolderMeta, getAllMeta, getAllCached, getSetting, setSetting, getMeta, setName,
    updateCachedAiTitle, updateSearchTitle,
  },
});
const { refreshFolder, reconcileCacheFromFilesystem, buildProjectsFromCache,
        notifyRendererProjectsChanged, sendStatus, populateCacheViaWorker,
        refreshHarnessTitles, initializeHiddenProjectTimestamps } = sessionCache;

// --- Projects (a piece of work with a folder on disk) ---
const projects = require('./projects');
projectMaps.init({ db: dbModule, log });
projects.init({
  db: dbModule,
  log,
  buildProjectsFromCache,
  notifyRendererProjectsChanged,
  isHarnessId: (id) => allHarnesses().some(h => h.id === id),
  plansDir: PLANS_DIR,
});
// An upgrade can change the working rules in the brief. Bring every project's
// managed blocks up to date once at startup; unchanged files are not written.
projects.syncAllProjectBriefs().catch(err => log.error('[projects] brief sync failed:', err?.message || String(err)));
// Watch every project's plan-tracker.md and todos.md so a tick made by a
// session is credited to it and the page refreshes.
projects.initPlanWatch({
  activeSessions,
  send: (channel, ...args) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
  },
});
// --- Git Graph tab: read-only commit graph service ---
const gitGraphService = require('./git-graph-service');
gitGraphService.init({
  log,
  send: (channel, ...args) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
  },
});

// --- IPC: browse-folder ---
ipcMain.handle('browse-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Select Project Folder',
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

// --- IPC: add-project ---
ipcMain.handle('add-project', async (_event, projectPath) => {
  try {
    // Validate the path exists and is a directory
    const stat = fs.statSync(projectPath);
    if (!stat.isDirectory()) return { error: 'Path is not a directory' };

    // Unhide if previously hidden
    const global = getSetting('global') || {};
    if (global.hiddenProjects && global.hiddenProjects.includes(projectPath)) {
      global.hiddenProjects = global.hiddenProjects.filter(p => p !== projectPath);
      if (global.hiddenProjectTimestamps) {
        delete global.hiddenProjectTimestamps[projectPath];
      }
      setSetting('global', global);
    }

    // Create the corresponding folder in ~/.claude/projects/ so it persists
    const folder = encodeProjectPath(projectPath);
    const folderPath = path.join(PROJECTS_DIR, folder);
    if (!fs.existsSync(folderPath)) {
      fs.mkdirSync(folderPath, { recursive: true });
    }

    // Seed a minimal .jsonl so deriveProjectPath can read the cwd
    if (!fs.readdirSync(folderPath).some(f => f.endsWith('.jsonl'))) {
      const seedId = require('crypto').randomUUID();
      const seedFile = path.join(folderPath, seedId + '.jsonl');
      const now = new Date().toISOString();
      const line = JSON.stringify({ type: 'user', cwd: projectPath, sessionId: seedId, uuid: require('crypto').randomUUID(), timestamp: now, message: { role: 'user', content: 'New project' } });
      fs.writeFileSync(seedFile, line + '\n');
    }

    // Immediately index the new folder so it's in cache before frontend renders
    await refreshFolder(folder);
    notifyRendererProjectsChanged();

    return { ok: true, folder, projectPath };
  } catch (err) {
    return { error: err.message };
  }
});

// --- IPC: remove-project ---
ipcMain.handle('remove-project', (_event, projectPath) => {
  try {
    // Add to hidden projects list
    const global = getSetting('global') || {};
    const hidden = global.hiddenProjects || [];
    if (!hidden.includes(projectPath)) hidden.push(projectPath);
    global.hiddenProjects = hidden;
    global.hiddenProjectTimestamps = {
      ...(global.hiddenProjectTimestamps || {}),
      [projectPath]: Date.now(),
    };
    setSetting('global', global);

    // Clean up DB cache and search index for this folder
    const folder = encodeProjectPath(projectPath);
    deleteCachedFolder(folder);
    deleteSearchFolder(folder);
    deleteSetting('project:' + projectPath);

    notifyRendererProjectsChanged();
    return { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

// --- IPC: projects ---
// Every mutating handler notifies the renderer itself (projects.js), so both
// the Sessions and the Projects tab refresh from one event.
function guarded(fn) {
  return async (_event, ...args) => {
    try { return await fn(...args); } catch (err) {
      log.error('[projects]', err);
      return { error: err.message };
    }
  };
}
ipcMain.handle('get-project-tree', guarded((showArchived) => {
  // Mirrors get-projects: until the cache is populated there is nothing to
  // file, and the renderer is told via projects-changed once there is.
  if (!isCachePopulated() || !isSearchIndexPopulated()) return { projects: [] };
  return projects.buildProjectTree(!!showArchived);
}));
ipcMain.handle('create-project', guarded((spec) => projects.createProject(spec || {})));
ipcMain.handle('update-project', guarded((id, patch) => projects.updateProject(id, patch || {})));
ipcMain.handle('delete-project', guarded((id) => projects.deleteProject(id)));
ipcMain.handle('attach-project-folder', guarded((id, spec) => projects.attachFolder(id, spec || {})));
ipcMain.handle('detach-project-folder', guarded((id, folderPath, opts) => projects.detachFolder(id, folderPath, opts || {})));
ipcMain.handle('set-session-assignment', guarded((sessionId, projectId) => {
  const cleanProjectId = projectId || null;
  const result = projects.assignSession(sessionId, cleanProjectId);
  // Raw terminals have no transcript to rehydrate this relationship from.
  // Keep the live PTY metadata aligned with the durable renderer descriptor so
  // a renderer reload cannot put a moved terminal back in its old location.
  if (!result?.error) {
    const session = activeSessions.get(sessionId);
    if (session?.isPlainTerminal) {
      session.projectId = cleanProjectId;
      // And in the daemon, which hands it back when a later app run adopts it.
      ptyClient.setState(session.pty?.sessionId || sessionId, { projectId: session.projectId });
    }
  }
  return result;
}));
// Scheduled tasks. The tick that fires them is startScheduleTicker below.
ipcMain.handle('list-schedules', guarded(() => projects.listSchedules()));
ipcMain.handle('create-schedule', guarded((spec) => projects.createSchedule(spec || {})));
ipcMain.handle('update-schedule', guarded((id, patch) => projects.updateSchedule(id, patch || {})));
ipcMain.handle('delete-schedule', guarded((id) => projects.deleteSchedule(id)));
ipcMain.handle('resolve-schedule-launch', guarded((id) => projects.resolveScheduleLaunch(id)));
ipcMain.handle('get-schedule-context', guarded((spec) => projects.resolveScheduleContext(spec || {})));
ipcMain.handle('get-projects-root', guarded(() => projects.projectsRoot()));
// Where repo-less chat sessions run: a plain folder under the projects root,
// created on first use, so they get a sidebar group of their own.
function chatFolder() {
  const dir = path.join(projects.projectsRoot(), 'Chats');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
ipcMain.handle('get-chat-folder', guarded(chatFolder));
// A Help Scout ticket's attachments, for its sessions: inside the chat folder
// they run in, so Claude reads them without asking.
const helpscoutAttachmentDir = () => path.join(chatFolder(), '.helpscout-attachments');
ipcMain.handle('get-repo-info', guarded((paths) => repoInfoForPaths(Array.isArray(paths) ? paths : [])));
// A project's GitHub tracking, fetched live (github-tracker.js keeps it in memory only).
ipcMain.handle('get-github-tracker', guarded((ref, opts) => githubTracker.getTracker(String(ref || ''), { force: !!opts?.force })));
// The review panel: read a PR or issue, queue it for merging, merge. Each acts
// with the user's own gh login, only when they click in the panel.
const ghTarget = (t) => [String(t?.owner || ''), String(t?.repo || ''), Number(t?.number)];
ipcMain.handle('github-pull-request', (_e, t) => githubTracker.asResult(githubTracker.getPullRequest(...ghTarget(t))));
ipcMain.handle('github-pr-summaries', (_e, keys) => githubTracker.asResult(githubTracker.getPrSummaries(Array.isArray(keys) ? keys : [])));
ipcMain.handle('github-issue', (_e, t) => githubTracker.asResult(githubTracker.getIssue(...ghTarget(t))));
// How a back or forward reached the page, for when a mouse's button does not (nav-history.js).
ipcMain.on('nav-input', (_e, what) => log.info(`[nav] ${String(what).slice(0, 120)}`));
ipcMain.handle('github-my-prs', () => githubTracker.asResult(githubTracker.getMyPullRequests()));
ipcMain.handle('github-search-prs', (_e, q, owners) => githubTracker.asResult(githubTracker.searchPullRequests(String(q || ''), Array.isArray(owners) ? owners : [])));
ipcMain.handle('github-merge-queues', (_e, owners) => githubTracker.asResult(githubTracker.getMergeQueues(owners)));
ipcMain.handle('github-release-status', (_e, prs, opts) => githubTracker.asResult(githubTracker.getReleaseStatus(Array.isArray(prs) ? prs : [], { force: !!opts?.force })));
ipcMain.handle('github-pr-files', (_e, t) => githubTracker.asResult(githubTracker.getPullRequestFiles(...ghTarget(t))));
ipcMain.handle('github-pr-commits', (_e, t) => githubTracker.asResult(githubTracker.getPullRequestCommits(...ghTarget(t))));
ipcMain.handle('github-commit-files', (_e, t, sha) => githubTracker.asResult(githubTracker.getCommitFiles(...ghTarget(t).slice(0, 2), String(sha || ''))));
ipcMain.handle('github-compare-files', (_e, t, base, head) => githubTracker.asResult(githubTracker.getCompareFiles(...ghTarget(t).slice(0, 2), String(base || ''), String(head || ''))));
ipcMain.handle('github-submit-review-comments', (_e, t, spec) => githubTracker.asResult(githubTracker.submitReviewWithComments(...ghTarget(t), {
  event: String(spec?.event || ''), body: String(spec?.body || ''), commitId: String(spec?.commitId || ''), comments: Array.isArray(spec?.comments) ? spec.comments : [],
})));
ipcMain.handle('github-apply-suggestion', (_e, t, commentId) => githubTracker.asResult(githubTracker.applySuggestion(...ghTarget(t), Number(commentId))));
ipcMain.handle('github-review-comments', (_e, t) => githubTracker.asResult(githubTracker.getReviewComments(...ghTarget(t))));
ipcMain.handle('github-create-review-comment', (_e, t, spec) => githubTracker.asResult(githubTracker.createReviewComment(...ghTarget(t), spec || {})));
ipcMain.handle('github-reply-review-comment', (_e, t, id, body) => githubTracker.asResult(githubTracker.replyToReviewComment(...ghTarget(t), id, String(body || ''))));
ipcMain.handle('github-add-comment', (_e, t, body) => githubTracker.asResult(githubTracker.addComment(...ghTarget(t), String(body || ''))));
ipcMain.handle('github-update-comment', (_e, t, ref, body) => githubTracker.asResult(githubTracker.updateComment(...ghTarget(t).slice(0, 2), ref, String(body || ''))));
ipcMain.handle('github-delete-comment', (_e, t, ref) => githubTracker.asResult(githubTracker.deleteComment(...ghTarget(t).slice(0, 2), ref)));
ipcMain.handle('github-set-thread-resolved', (_e, threadId, resolved) => githubTracker.asResult(githubTracker.setThreadResolved(String(threadId || ''), !!resolved)));
ipcMain.handle('github-mark-reviewed', (_e, t, headOid) => githubTracker.asResult(githubTracker.markReviewed(...ghTarget(t), headOid ? String(headOid) : null)));
ipcMain.handle('github-review-candidates', (_e, t) => githubTracker.asResult(githubTracker.getReviewCandidates(...ghTarget(t))));
ipcMain.handle('github-set-review-request', (_e, t, login, on) => githubTracker.asResult(githubTracker.setReviewRequest(...ghTarget(t), String(login || ''), !!on)));
ipcMain.handle('github-set-merge-queue', (_e, t, on) => githubTracker.asResult(githubTracker.setMergeQueue(...ghTarget(t), !!on)));
ipcMain.handle('github-rerun-checks', (_e, t, spec) => githubTracker.asResult(githubTracker.rerunChecks(...ghTarget(t).slice(0, 2), spec || {})));
ipcMain.handle('github-submit-review', (_e, t, spec) => githubTracker.asResult(githubTracker.submitReview(...ghTarget(t), { event: String(spec?.event || ''), body: String(spec?.body || ''), headOid: spec?.headOid ? String(spec.headOid) : null })));
ipcMain.handle('github-set-pr-type', (_e, t, type) => githubTracker.asResult(githubTracker.setPrType(...ghTarget(t), String(type || ''))));
// A GitHub-backed project writes its todos and plan back to GitHub.
ipcMain.handle('github-set-issue-closed', (_e, t, closed, reason) => githubTracker.asResult(githubTracker.setIssueClosed(...ghTarget(t), !!closed, String(reason || 'COMPLETED'))));
ipcMain.handle('github-rename-issue', (_e, t, title) => githubTracker.asResult(githubTracker.renameIssue(...ghTarget(t), String(title || ''))));
ipcMain.handle('github-create-todo', (_e, ref, spec) => githubTracker.asResult(githubTracker.createTodo(String(ref || ''), spec || {})));
ipcMain.handle('github-update-plan', (_e, ref, body, expected) => githubTracker.asResult(githubTracker.updatePlan(String(ref || ''), String(body ?? ''), expected || null)));
ipcMain.handle('github-set-milestone', (_e, t, title) => githubTracker.asResult(githubTracker.setIssueMilestone(...ghTarget(t), title ? String(title) : null)));
ipcMain.handle('github-set-field', (_e, t, field, value) => githubTracker.asResult(githubTracker.setIssueField(...ghTarget(t), String(field || ''), value ?? null)));
ipcMain.handle('github-seed-field', (_e, ref, column, field, opts) => githubTracker.asResult(githubTracker.seedPhaseField(String(ref || ''), String(column || ''), String(field || ''), { apply: !!opts?.apply })));
ipcMain.handle('github-seed-milestones', (_e, ref, column, opts) => githubTracker.asResult(githubTracker.seedMilestones(String(ref || ''), String(column || ''), { apply: !!opts?.apply })));
// Where the plan's repositories are checked out: ~/Sources and known folders.
const sourcesRoot = () => path.join(os.homedir(), 'Sources');
ipcMain.handle('find-local-clones', guarded((repos, knownPaths) => findLocalClones(Array.isArray(repos) ? repos : [], {
  roots: [sourcesRoot()], knownPaths: Array.isArray(knownPaths) ? knownPaths : [],
})));
ipcMain.handle('github-clone-repo', (_e, repoFull) => {
  const [owner, repo] = String(repoFull || '').split('/');
  if (!owner || !repo) return { error: 'Unknown repository' };
  fs.mkdirSync(sourcesRoot(), { recursive: true });
  return githubTracker.asResult(githubTracker.cloneRepo(owner, repo, sourcesRoot()));
});
ipcMain.handle('github-set-automerge', (_e, t, opts) => githubTracker.asResult(githubTracker.setAutoMerge(...ghTarget(t), { on: !!opts?.on, method: String(opts?.method || '') })));
ipcMain.handle('github-file-content', (_e, t, filePath, ref) => githubTracker.asResult(githubTracker.getFileContent(String(t?.owner || ''), String(t?.repo || ''), String(filePath || ''), String(ref || ''))));
ipcMain.handle('github-merge', (_e, t, opts) => githubTracker.asResult(githubTracker.mergePullRequest(...ghTarget(t), {
  method: String(opts?.method || ''), expectedHeadOid: String(opts?.expectedHeadOid || ''),
})));
ipcMain.handle('github-close-pr', (_e, t) => githubTracker.asResult(githubTracker.closePullRequest(...ghTarget(t))));
// --- IPC: the Mac's sleep switch (sleep-control.js), the sidebar toolbar's button ---
// Which session asks for access: macOS dialogs and 1Password (access-watch.js).
// Dev runs are Electron to macOS, so its dialogs name Electron.
// Why a session asks: the tool call still running at the end of its transcript.
const ACCESS_TRANSCRIPT_TAIL = 512 * 1024;
function sessionTranscriptFile(sessionId) {
  const row = getCachedSession(sessionId);
  if (row) {
    try { const file = transcriptPath(row); if (file && fs.existsSync(file)) return file; } catch {}
  }
  // A session too new for the index: its file is <id>.jsonl in some project folder.
  const projectsDir = path.join(CLAUDE_DIR, 'projects');
  for (const dir of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    const file = path.join(projectsDir, dir.name, `${sessionId}.jsonl`);
    if (dir.isDirectory() && fs.existsSync(file)) return file;
  }
  return null;
}
async function explainAccess(sessionId) {
  const file = sessionTranscriptFile(sessionId);
  if (!file) return null;
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, ACCESS_TRANSCRIPT_TAIL);
    const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    const lines = buffer.toString('utf8').split('\n');
    if (length < size) lines.shift(); // cut off mid-line
    const entries = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try { entries.push(JSON.parse(line)); } catch {}
    }
    return runningToolReason(entries);
  } finally {
    await handle.close();
  }
}
const accessWatch = new AccessWatch({
  bundleId: app.isPackaged ? 'ai.doctly.switchboard' : 'com.github.Electron',
  explain: explainAccess,
  send: (channel, payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload); },
  log,
});
ipcMain.handle('access-snapshot', () => accessWatch.snapshot());
// Which session asks and why, in a panel just under the dialog, over every app.
const accessPanel = new AccessPanel({ log });
const ACCESS_ROW_FIELDS = ['id', 'sessionId', 'title', 'asks', 'why', 'command', 'kind'];
ipcMain.handle('access-panel-rows', (_e, rows) => {
  const clean = (Array.isArray(rows) ? rows : []).map(r => ({
    ...Object.fromEntries(ACCESS_ROW_FIELDS.map(k => [k, r?.[k] == null ? '' : String(r[k]).slice(0, 400)])),
    count: Number(r?.count) || 1,
  }));
  accessPanel.update(clean).catch(err => log.warn(`[access] panel: ${err.message}`));
});
ipcMain.on('access-panel-height', (_e, height) => accessPanel.resize(height));
ipcMain.handle('get-sleep-disabled', () => sleepControl.isSleepDisabled());
ipcMain.handle('set-sleep-disabled', (_e, disabled) => sleepControl.setSleepDisabled(!!disabled, log));

// --- IPC: Grafana (grafana.js), read-only ---

ipcMain.handle('grafana-config', () => grafana.asResult(grafana.getConfig()));
ipcMain.handle('grafana-save-config', (_e, spec) => grafana.asResult(grafana.saveConfig(spec || {})));
ipcMain.handle('grafana-alerts', () => grafana.asResult(grafana.getAlerts()));
ipcMain.handle('grafana-targets', () => grafana.asResult(grafana.getTargets()));
ipcMain.handle('grafana-dashboards', () => grafana.asResult(grafana.getDashboards()));
ipcMain.handle('grafana-vitals', (_e, platform, app) => grafana.asResult(grafana.getVitals(String(platform || ''), String(app || ''))));
ipcMain.handle('grafana-logs', (_e, spec) => grafana.asResult(grafana.getLogs(spec || {})));
ipcMain.handle('grafana-log-context', (_e, spec) => grafana.asResult(grafana.getLogContext(spec || {})));
ipcMain.handle('grafana-alert-series', (_e, spec) => grafana.asResult(grafana.getAlertSeries(spec || {})));
ipcMain.handle('grafana-business', () => grafana.asResult(grafana.getBusiness()));
ipcMain.handle('grafana-session-note', () => grafana.sessionToolsNote());

// --- IPC: Observability (observability.js), read-only ---

ipcMain.handle('observability-overview', (_e, opts) => observability.asResult(observability.getOverview({ force: !!opts?.force })));
ipcMain.handle('observability-features', (_e, spec) => observability.asResult(observability.getFeatures(spec || {})));
ipcMain.handle('observability-problems', (_e, spec) => observability.asResult(observability.getProblems(spec || {})));
ipcMain.handle('observability-flags', (_e, spec) => observability.asResult(observability.getFlags(spec || {})));
ipcMain.handle('bugsnag-config', () => observability.asResult(bugsnag.getConfig()));
ipcMain.handle('bugsnag-session-note', () => bugsnag.sessionToolsNote());
ipcMain.handle('revenuecat-config', () => revenuecat.asResult(revenuecat.getConfig()));
ipcMain.handle('revenuecat-save-config', (_e, spec) => revenuecat.asResult(revenuecat.saveConfig(spec || {})));
ipcMain.handle('revenuecat-overviews', (_e, opts) => revenuecat.asResult(revenuecat.getOverviews({ force: !!opts?.force })));
ipcMain.handle('appstores-config', () => appstores.asResult(appstores.getConfig()));
ipcMain.handle('appstores-save-config', (_e, spec) => appstores.asResult(appstores.saveConfig(spec || {})));
ipcMain.handle('appstores-installs', (_e, opts) => appstores.asResult(appstores.getInstalls({ targets: Array.isArray(opts?.targets) ? opts.targets.map(String) : undefined, force: !!opts?.force })));
ipcMain.handle('appstores-start-reports', (_e, target) => appstores.asResult(appstores.startAppStoreReports(String(target || ''))));

// --- IPC: Help Scout (helpscout.js) or Support Desk (support-desk.js) ---
// Each write is a click in the Help Scout tab; a reply is only sent on Send,
// after a confirm. The tab works on whichever app Settings picks
// (support-backend.js); Help Scout unless Support Desk is chosen.
const helpscoutBackend = () => (supportBackend.backendName(getSetting(supportBackend.BACKEND_SETTING)) === 'support-desk' ? supportDesk : helpscout);
for (const [channel, handler] of Object.entries(supportBackend.helpscoutHandlers({
  backend: helpscoutBackend,
  attachmentDir: helpscoutAttachmentDir,
  openPath: (file) => shell.openPath(file),
}))) ipcMain.handle(channel, handler);
// Settings > Support inbox: the app, and Support Desk's URL and token (kept in
// the keychain by support-desk.js; the token never comes back here).
ipcMain.handle('support-backend-config', () => supportBackend.asResult(supportDesk.getConfig().then(config => ({
  backend: supportBackend.backendName(getSetting(supportBackend.BACKEND_SETTING)), ...config,
}))));
// spec: { backend, url, token }. A token is checked with Support Desk before
// it is saved; empty keeps the saved one. Help Scout needs nothing more.
ipcMain.handle('support-backend-set-config', (_e, spec = {}) => supportBackend.asResult((async () => {
  const backend = supportBackend.backendName(spec.backend);
  const url = String(spec.url || '').trim();
  const token = String(spec.token || '').trim();
  if (backend === 'support-desk' || token) await supportDesk.saveConfig({ url, token });
  setSetting(supportBackend.BACKEND_SETTING, backend);
  return { backend };
})()));

// --- IPC: the Notion todo list (notion-todo.js) ---
// The token is the first secret Switchboard keeps, so it is stored encrypted
// with safeStorage and never sent to the renderer.
const NOTION_TODO_KEY = 'notionTodo';
const NOTION_TODO_AUTO_KEY = 'notionTodoAutoChecked';
const NOTION_TODO_POLL_MS = 5 * 60 * 1000;
function notionTodoConfig() {
  const saved = getSetting(NOTION_TODO_KEY) || {};
  let token = null;
  if (saved.token) {
    try { token = safeStorage.decryptString(Buffer.from(saved.token, 'base64')); } catch (err) { log.warn('[notion-todo] token unreadable', err.message); }
  }
  return { token, pageId: saved.pageId || null };
}
const notionPageUrl = (pageId) => (pageId ? `https://www.notion.so/${pageId.replace(/-/g, '')}` : null);
ipcMain.handle('notion-todo-config', guarded(() => {
  const { token, pageId } = notionTodoConfig();
  return { hasToken: !!token, pageId, pageUrl: notionPageUrl(pageId) };
}));
// spec.token: a new token, '' to forget it, absent to keep it. spec.page: a page URL or id.
ipcMain.handle('notion-todo-set-config', guarded((spec = {}) => {
  const saved = { ...(getSetting(NOTION_TODO_KEY) || {}) };
  if (typeof spec.token === 'string') {
    if (!spec.token.trim()) delete saved.token;
    else {
      if (!safeStorage.isEncryptionAvailable()) return { error: 'This Mac cannot encrypt the token (safeStorage is unavailable).' };
      saved.token = safeStorage.encryptString(spec.token.trim()).toString('base64');
    }
  }
  if (spec.page !== undefined) {
    const pageId = notionTodo.notionId(spec.page);
    if (spec.page && !pageId) return { error: 'That is not a Notion page link or id.' };
    if (pageId !== saved.pageId) setSetting(NOTION_TODO_AUTO_KEY, []);
    saved.pageId = pageId;
  }
  setSetting(NOTION_TODO_KEY, saved);
  return { ok: true };
}));

// One run at a time: the timer and your edits read and write the same page.
let notionTodoQueue = Promise.resolve();
function notionTodoRun(opts) {
  const run = notionTodoQueue.then(() => notionTodoRefresh(opts));
  notionTodoQueue = run.catch(() => {});
  return run;
}
/**
 * Read the page and bring it up to date: apply `edit`, run the new-week
 * rotation when `rotate`, then check off todos whose GitHub links are all
 * done. A todo is checked off once: unchecking it by hand sticks.
 */
async function notionTodoRefresh({ edit = null, rotate = false } = {}) {
  const { token, pageId } = notionTodoConfig();
  if (!token || !pageId) return { ok: true, configured: false, hasToken: !!token, pageId };
  const api = notionTodo.notionClient(token);
  let { sections } = await notionTodo.readPage(api, pageId);
  if (edit) {
    await notionTodo.applyEdit(api, pageId, sections, edit);
    ({ sections } = await notionTodo.readPage(api, pageId));
  }
  let rotated = null;
  let weekUnreadable = false;
  if (rotate) {
    const plan = notionTodo.rotationPlan(sections, new Date());
    if (plan?.unreadable) weekUnreadable = true;
    else if (plan) {
      rotated = await notionTodo.rotate(api, pageId, sections, plan);
      log.info(`[notion-todo] new week: ${JSON.stringify(rotated)}`);
      ({ sections } = await notionTodo.readPage(api, pageId));
    }
  }
  const keys = [];
  const collect = (item) => { item.refs.forEach(r => keys.push(r.key)); item.children.forEach(collect); };
  sections.forEach(s => s.items.forEach(collect));
  let states = {};
  let githubError = null;
  if (keys.length) {
    try { states = await githubTracker.getRefStates(keys); } catch (err) { githubError = err.message; }
  }
  const checkedOff = [];
  if (!githubError) {
    const done = new Set(getSetting(NOTION_TODO_AUTO_KEY) || []);
    const stateOf = Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v.state]));
    for (const item of notionTodo.autoCheckCandidates(sections, stateOf)) {
      if (done.has(item.id)) continue;
      await notionTodo.applyEdit(api, pageId, sections, { op: 'check', id: item.id, checked: true });
      item.checked = true;
      done.add(item.id);
      checkedOff.push(item.segments.map(seg => seg.text).join(''));
    }
    if (checkedOff.length) {
      log.info(`[notion-todo] checked off ${checkedOff.length}: ${checkedOff.join(' | ')}`);
      setSetting(NOTION_TODO_AUTO_KEY, [...done].slice(-500));
    }
  }
  return {
    ok: true, configured: true, pageId, pageUrl: notionPageUrl(pageId), fetchedAt: new Date().toISOString(),
    sections: notionTodo.publicSections(sections), states, githubError, rotated, weekUnreadable, checkedOff,
  };
}
ipcMain.handle('notion-todo-load', guarded((opts) => notionTodoRun({ rotate: !!opts?.rotate })));
ipcMain.handle('notion-todo-edit', guarded((edit) => notionTodoRun({ edit: edit || null })));
// Checks GitHub in the background too, so a todo is ticked off while the tab is shut.
function startNotionTodoPoll() {
  const tick = () => {
    const { token, pageId } = notionTodoConfig();
    if (!token || !pageId) return;
    notionTodoRun({}).then((result) => {
      if (result.checkedOff?.length && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('notion-todo-changed', result);
    }).catch(err => log.warn('[notion-todo] background check failed:', err.message));
  };
  setTimeout(tick, 30 * 1000);
  setInterval(tick, NOTION_TODO_POLL_MS);
}
ipcMain.handle('get-project-git-status', guarded((id, opts) => projects.folderGitStatus(id, opts || {})));
ipcMain.handle('get-project-git-info', guarded((id) => projects.projectGitInfo(id)));
ipcMain.handle('get-project-git-diff', guarded((id, folderPath, filePath) => projects.projectGitDiff(id, folderPath, filePath)));
ipcMain.handle('get-folder-git-status', guarded((folderPath) => projects.folderGitInfo(String(folderPath || ''))));

// --- IPC: Git Graph tab (read-only) ---
// Every handler delegates one line into projects.js, same shape as the four
// git handlers above; projects.js re-checks the attached-folder boundary.
ipcMain.handle('get-project-git-graph', guarded((id, folderPath, opts) => projects.projectGitGraph(id, String(folderPath || ''), opts || {})));
ipcMain.handle('get-git-graph-commit-detail', guarded((id, folderPath, hash) => projects.projectGitGraphCommitDetail(id, String(folderPath || ''), hash)));
ipcMain.handle('get-git-graph-compare-detail', guarded((id, folderPath, fromHash, toHash) => projects.projectGitGraphCompareDetail(id, String(folderPath || ''), fromHash, toHash)));
ipcMain.handle('get-git-graph-file-at-revision', guarded((id, folderPath, rev, filePath) => projects.projectGitGraphFileAtRevision(id, String(folderPath || ''), rev, filePath)));
ipcMain.handle('get-git-graph-file-diff-between', guarded((id, folderPath, fromRev, toRevOrNull, filePath) => projects.projectGitGraphFileDiffBetween(id, String(folderPath || ''), fromRev, toRevOrNull, filePath)));
// The .env files a folder has, and the ones the dialog ticks by default,
// so a new worktree can be offered its repository's local environment.
ipcMain.handle('list-env-files', guarded((folderPath) => ({
  ok: true,
  files: projects.listEnvFiles(String(folderPath || '')),
  defaults: projects.defaultEnvSelection(String(folderPath || '')),
})));
ipcMain.handle('save-project-brief', guarded((id, content) => projects.saveBrief(id, content)));
ipcMain.handle('create-project-file', guarded((id, name, content) => projects.createProjectFile(id, name, content)));
ipcMain.handle('add-project-files', guarded((id, sourcePaths) => projects.addProjectFiles(id, sourcePaths)));
ipcMain.handle('list-recent-project-files', guarded((id) => projects.listRecentProjectFiles(id)));
ipcMain.handle('get-project-plan', guarded((id) => projects.readProjectPlan(id)));
ipcMain.handle('set-plan-item', guarded((id, kind, line, done) => projects.setPlanItem(id, kind, line, done)));
ipcMain.handle('append-plan-item', guarded((id, kind, text) => projects.appendPlanItem(id, kind, text)));
ipcMain.handle('edit-plan-item', guarded((id, kind, line, text) => projects.editPlanItem(id, kind, line, text)));
ipcMain.handle('adopt-plan', guarded((id, filename, opts) => projects.adoptPlan(id, filename, opts || {})));
ipcMain.handle('list-templates', guarded(() => projects.listTemplates()));

// --- IPC: Worktrees tab ---
// worktrees.js checks every path against the project's repositories itself.
const worktrees = require('./worktrees');
worktrees.init({ db: dbModule, log, projects });
const wtPath = (value) => String(value || '');
ipcMain.handle('get-project-worktrees', guarded((id) => worktrees.listProjectWorktrees(id)));
ipcMain.handle('get-worktree-settings', guarded((id) => worktrees.getSettings(id)));
ipcMain.handle('set-worktree-settings', guarded((id, patch) => worktrees.setSettings(id, patch || {})));
ipcMain.handle('list-worktree-branches', guarded((id, repoPath) => worktrees.listRepoBranches(id, wtPath(repoPath))));
ipcMain.handle('suggest-worktree-path', guarded((id, repoPath, ref) => worktrees.suggestWorktreePath(id, wtPath(repoPath), String(ref || ''))));
ipcMain.handle('worktree-create', guarded((id, spec) => worktrees.createWorktree(id, spec || {})));
ipcMain.handle('worktree-run-post-create', guarded((id, worktreePath) => worktrees.runPostCreate(id, wtPath(worktreePath))));
ipcMain.handle('worktree-remove', guarded((id, worktreePath, opts) => worktrees.removeWorktree(id, wtPath(worktreePath), opts || {})));
ipcMain.handle('worktree-delete-branch', guarded((id, repoPath, branch, opts) => worktrees.deleteBranch(id, wtPath(repoPath), String(branch || ''), opts || {})));
ipcMain.handle('worktree-merged', guarded((id, repoPath, base) => worktrees.mergedWorktrees(id, wtPath(repoPath), String(base || ''))));
ipcMain.handle('worktree-lock', guarded((id, worktreePath, reason) => worktrees.lockWorktree(id, wtPath(worktreePath), String(reason || ''))));
ipcMain.handle('worktree-unlock', guarded((id, worktreePath) => worktrees.unlockWorktree(id, wtPath(worktreePath))));
ipcMain.handle('worktree-move', guarded((id, worktreePath, newPath) => worktrees.moveWorktree(id, wtPath(worktreePath), wtPath(newPath))));
ipcMain.handle('worktree-repair', guarded((id, repoPath, paths) => worktrees.repairWorktrees(id, wtPath(repoPath), Array.isArray(paths) ? paths.map(String) : [])));
ipcMain.handle('worktree-prune-preview', guarded((id, repoPath) => worktrees.prunePreview(id, wtPath(repoPath))));
ipcMain.handle('worktree-prune', guarded((id, repoPath, opts) => worktrees.pruneWorktrees(id, wtPath(repoPath), opts || {})));
ipcMain.handle('worktree-attach', guarded((id, worktreePath) => worktrees.attachToProject(id, wtPath(worktreePath))));
ipcMain.handle('worktree-detach', guarded((id, worktreePath) => worktrees.detachFromProject(id, wtPath(worktreePath))));

// --- IPC: get-projects ---
ipcMain.handle('open-external', (_event, url) => {
  log.info('[open-external IPC]', url);
  if (/^https?:\/\//i.test(url)) return shell.openExternal(url);
});

// Reveal a folder in the OS file manager. Only existing directories, so a
// renderer value can never launch a file.
ipcMain.handle('open-path', async (_event, target) => {
  try {
    const resolved = path.resolve(String(target || ''));
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return { error: 'Not a folder' };
    const err = await shell.openPath(resolved);
    return err ? { error: err } : { ok: true };
  } catch (err) {
    return { error: err.message };
  }
});

// --- IPC: clipboard write ---
// The renderer's navigator.clipboard.writeText is gated on focus/user-activation and
// is flaky-to-dead on Linux/Wayland (Ozone). The main-process clipboard has no such
// strings attached, so all terminal copies go through here.
ipcMain.handle('clipboard-write-text', (_event, text) => {
  if (typeof text === 'string') clipboard.writeText(text);
});

// --- IPC: MCP bridge ---
ipcMain.on('mcp-diff-response', (_event, sessionId, diffId, action, editedContent) => {
  resolvePendingDiff(sessionId, diffId, action, editedContent);
});

ipcMain.handle('resolve-terminal-files', (_event, references, context) => resolveTerminalFiles(references, context));

ipcMain.handle('open-file-externally', async (_event, filePath, projectRoot) => {
  try {
    return { ok: true, ...await openFileExternally(filePath, projectRoot, shell) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('read-file-for-panel', async (_event, filePath) => {
  try {
    return { ok: true, ...readPreviewFile(filePath) };
  } catch (err) {
    return { ok: false, error: err.message, code: err.code };
  }
});

ipcMain.handle('list-project-directory', async (_event, projectPath, relativePath) => {
  try {
    return { ok: true, entries: listProjectDirectory(projectPath, relativePath) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('manage-project-entry', async (_event, projectPath, relativePath, action, newName) => {
  try {
    const result = await manageProjectEntry(projectPath, relativePath, action, newName, {
      shell,
      confirmTrash: async (filePath, isDirectory) => {
        const destination = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'question',
          message: `Move "${path.basename(filePath)}" to the ${destination}?`,
          detail: `${isDirectory ? 'The folder and its contents' : 'The file'} can be restored from the ${destination}. Open previews of this item will close; unsaved edits will be discarded.`,
          buttons: ['Cancel', `Move to ${destination}`], defaultId: 0, cancelId: 0,
          noLink: true,
        });
        return choice.response === 1;
      },
    });
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('read-project-file', async (_event, projectPath, relativePath) => {
  try {
    return { ok: true, ...readProjectFile(projectPath, relativePath) };
  } catch (err) {
    return { ok: false, error: err.message, code: err.code };
  }
});

ipcMain.handle('save-file-for-panel', async (_event, filePath, content) => {
  try {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) return { ok: false, error: 'File does not exist' };
    fs.writeFileSync(resolved, content, 'utf8');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ── File Watching (for viewer panels) ────────────────────────────────
const fileWatchers = new Map(); // filePath → FSWatcher

ipcMain.handle('watch-file', (_event, filePath) => {
  const resolved = path.resolve(filePath);
  if (fileWatchers.has(resolved)) return { ok: true };
  try {
    let debounce = null;
    const watcher = fs.watch(resolved, (eventType) => {
      if (eventType !== 'change') return;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('file-changed', resolved);
        }
      }, 300);
    });
    fileWatchers.set(resolved, watcher);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('unwatch-file', (_event, filePath) => {
  const resolved = path.resolve(filePath);
  const watcher = fileWatchers.get(resolved);
  if (watcher) {
    watcher.close();
    fileWatchers.delete(resolved);
  }
  return { ok: true };
});

ipcMain.handle('get-projects', (_event, showArchived) => {
  try {
    const needsPopulate = !sessionIndexer.initialComplete && (!isCachePopulated() || !isSearchIndexPopulated());

    if (needsPopulate) {
      populateCacheViaWorker();
      return [];
    }

    // Pick up folders changed while the app was closed, or never indexed by an
    // older build, so sessions/worktrees don't silently go missing. Stat-gated,
    // so it's cheap when nothing has changed.
    reconcileCacheFromFilesystem();
    // Backstop for a dropped fs.watch event: a session waiting for its
    // transcript would otherwise stay stuck under its temporary id. Only runs
    // while something is actually waiting.
    if (hasPendingLaunches()) sweepPendingLaunches();
    return buildProjectsFromCache(showArchived);
  } catch (err) {
    console.error('Error listing projects:', err);
    return [];
  }
});

// --- IPC: get-plans ---
ipcMain.handle('get-plans', () => {
  try {
    if (!fs.existsSync(PLANS_DIR)) return [];
    const files = fs.readdirSync(PLANS_DIR).filter(f => f.endsWith('.md'));
    const plans = [];
    for (const file of files) {
      const filePath = path.join(PLANS_DIR, file);
      try {
        const stat = fs.statSync(filePath);
        const content = fs.readFileSync(filePath, 'utf8');
        const firstLine = content.split('\n').find(l => l.trim());
        const title = firstLine && firstLine.startsWith('# ')
          ? firstLine.slice(2).trim()
          : file.replace(/\.md$/, '');
        plans.push({ filename: file, title, modified: stat.mtime.toISOString() });
      } catch {}
    }
    plans.sort((a, b) => new Date(b.modified) - new Date(a.modified));

    // Index plans for FTS
    try {
      deleteSearchType('plan');
      upsertSearchEntries(plans.map(p => ({
        id: p.filename, type: 'plan', folder: null,
        title: p.title,
        body: fs.readFileSync(path.join(PLANS_DIR, p.filename), 'utf8'),
      })));
    } catch {}

    return plans;
  } catch (err) {
    console.error('Error reading plans:', err);
    return [];
  }
});

// --- IPC: read-plan ---
ipcMain.handle('read-plan', (_event, filename) => {
  try {
    const filePath = path.join(PLANS_DIR, path.basename(filename));
    const content = fs.readFileSync(filePath, 'utf8');
    return { content, filePath };
  } catch (err) {
    console.error('Error reading plan:', err);
    return { content: '', filePath: '' };
  }
});

// --- IPC: save-plan ---
ipcMain.handle('save-plan', (_event, filePath, content) => {
  try {
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(PLANS_DIR)) {
      return { ok: false, error: 'path outside plans directory' };
    }
    fs.writeFileSync(resolved, content, 'utf8');
    return { ok: true };
  } catch (err) {
    console.error('Error saving plan:', err);
    return { ok: false, error: err.message };
  }
});

// --- IPC: get-stats ---
ipcMain.handle('get-stats', () => {
  if (!harnessEnabled(DEFAULT_HARNESS)) return null;
  try {
    if (!fs.existsSync(STATS_CACHE_PATH)) return null;
    const raw = fs.readFileSync(STATS_CACHE_PATH, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Error reading stats cache:', err);
    return null;
  }
});

// --- IPC: refresh-stats ---
let statsRefreshInFlight = null;
ipcMain.handle('refresh-stats', async () => {
  if (!harnessEnabled(DEFAULT_HARNESS)) return { stats: null, usage: {} };
  if (statsRefreshInFlight) return statsRefreshInFlight;

  statsRefreshInFlight = (async () => {
    const usagePromise = fetchAndTransformUsage().catch(() => ({}));
    const result = await refreshStatsCache(STATS_CACHE_PATH, () => {
      const globalSettings = getSetting('global') || {};
      const profile = resolveShell(globalSettings.shellProfile || SETTING_DEFAULTS.shellProfile);
      return runStatsCommand({
        spawn: (...args) => pty.spawn(...args),
        shell: profile.path,
        args: shellArgs(profile.path, 'claude "/stats"', profile.args || []),
        options: {
          name: 'xterm-256color', cols: 120, rows: 40, cwd: os.homedir(),
          env: {
            ...cleanPtyEnv,
            TERM: 'xterm-256color', COLORTERM: 'truecolor',
            TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.6.6',
            FORCE_COLOR: '3', ITERM_SESSION_ID: '1',
          },
        },
      });
    });
    if (result.statsError) log.warn('Error refreshing stats:', result.statsError);
    return { ...result, usage: await usagePromise || {} };
  })();
  try { return await statsRefreshInFlight; }
  finally { statsRefreshInFlight = null; }
});

// --- IPC: get-usage (lightweight, API-only, no PTY) ---
ipcMain.handle('get-usage', async () => {
  if (!harnessEnabled(DEFAULT_HARNESS)) return {};
  try {
    return await fetchAndTransformUsage() || {};
  } catch (err) {
    log.error('Error fetching usage:', err);
    return {};
  }
});

// --- IPC: get-codex-usage --- (same idea for the codex account)
ipcMain.handle('get-codex-usage', async () => {
  // Nothing is fetched for a CLI the user switched off, or one that was never
  // signed in — no request, no error surfaced.
  if (!harnessEnabled('codex')) return {};
  try {
    return await codexAuth.fetchAndTransformUsage() || {};
  } catch (err) {
    log.error('Error fetching codex usage:', err);
    return {};
  }
});

// --- IPC: get-memories ---
function folderToShortPath(folder) {
  // Convert "-Users-me-dev-my-app" → "dev/my-app"
  const parts = folder.replace(/^-/, '').split('-');
  const meaningful = parts.filter(Boolean);
  return meaningful.slice(-2).join('/');
}

/** Scan a directory for .md files (non-recursive). Returns array of { filename, filePath, modified }. */
function scanMdFiles(dir) {
  const results = [];
  try {
    if (!fs.existsSync(dir)) return results;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.md')) {
        const fp = path.join(dir, e.name);
        const content = fs.readFileSync(fp, 'utf8').trim();
        if (content) {
          const stat = fs.statSync(fp);
          results.push({ filename: e.name, filePath: fp, modified: stat.mtime.toISOString() });
        }
      }
    }
  } catch {}
  return results;
}

ipcMain.handle('get-memories', () => {
  const global = getSetting('global') || {};
  const hiddenProjects = new Set(global.hiddenProjects || []);

  // --- Global files ---
  const globalFiles = scanMdFiles(CLAUDE_DIR).map(f => ({ ...f, displayPath: '~/.claude' }));

  // --- Per-project files ---
  const projects = [];
  try {
    if (fs.existsSync(PROJECTS_DIR)) {
      const folders = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })
        .filter(d => d.isDirectory() && d.name !== '.git')
        .map(d => d.name);

      for (const folder of folders) {
        const folderPath = path.join(PROJECTS_DIR, folder);
        const projectPath = deriveProjectPath(folderPath, folder);
        if (projectPath && hiddenProjects.has(projectPath)) continue;

        // Use same 2-deep short path as Sessions tab (e.g. "dev/my-app")
        // Splits on both separators — `cwd` is backslash-separated on Windows,
        // where splitting on '/' alone left the whole path as one segment.
        const shortName = projectPath
          ? projectPath.split(/[\\/]/).filter(Boolean).slice(-2).join('/')
          : folderToShortPath(folder);
        const files = [];
        const seenPaths = new Set();

        // 1. ~/.claude/projects/{folder}/ — claude-home .md files
        const claudeHomeFiles = scanMdFiles(folderPath);
        for (const f of claudeHomeFiles) {
          files.push({ ...f, displayPath: '~/.claude', source: 'claude-home' });
          seenPaths.add(f.filePath);
        }
        // memory/MEMORY.md
        const memoryDir = path.join(folderPath, 'memory');
        const memoryFiles = scanMdFiles(memoryDir);
        for (const f of memoryFiles) {
          files.push({ ...f, displayPath: '~/.claude', source: 'claude-home' });
          seenPaths.add(f.filePath);
        }

        // 2. {projectPath}/ — project root CLAUDE.md, agents.md
        if (projectPath) {
          for (const name of ['CLAUDE.md', 'GEMINI.md', 'agents.md']) {
            const fp = path.join(projectPath, name);
            try {
              if (fs.existsSync(fp)) {
                const content = fs.readFileSync(fp, 'utf8').trim();
                if (content && !seenPaths.has(fp)) {
                  const stat = fs.statSync(fp);
                  files.push({ filename: name, filePath: fp, modified: stat.mtime.toISOString(), displayPath: shortName + '/', source: 'project' });
                  seenPaths.add(fp);
                }
              }
            } catch {}
          }

          // 3. {projectPath}/.claude/ — commands/*.md and other .md files
          const dotClaudeDir = path.join(projectPath, '.claude');
          const dotClaudeFiles = scanMdFiles(dotClaudeDir);
          for (const f of dotClaudeFiles) {
            if (!seenPaths.has(f.filePath)) {
              files.push({ ...f, displayPath: shortName + '/.claude/', source: 'project' });
              seenPaths.add(f.filePath);
            }
          }
          // commands/*.md
          const commandsDir = path.join(dotClaudeDir, 'commands');
          const commandFiles = scanMdFiles(commandsDir);
          for (const f of commandFiles) {
            if (!seenPaths.has(f.filePath)) {
              files.push({ ...f, displayPath: shortName + '/.claude/commands/', source: 'project' });
              seenPaths.add(f.filePath);
            }
          }
        }

        if (files.length > 0) {
          projects.push({ folder, projectPath: projectPath || '', shortName, files });
        }
      }
    }
  } catch (err) {
    console.error('Error scanning memories:', err);
  }

  // Sort projects by most recent file modified date
  projects.sort((a, b) => {
    const aMax = Math.max(...a.files.map(f => new Date(f.modified).getTime()));
    const bMax = Math.max(...b.files.map(f => new Date(f.modified).getTime()));
    return bMax - aMax;
  });

  const result = { global: { files: globalFiles }, projects };

  // Index all files for FTS
  try {
    deleteSearchType('memory');
    const allFiles = [
      ...globalFiles.map(f => ({ ...f, label: 'Global' })),
      ...projects.flatMap(p => p.files.map(f => ({ ...f, label: p.shortName }))),
    ];
    upsertSearchEntries(allFiles.map(f => ({
      id: f.filePath, type: 'memory', folder: null,
      title: f.label + ' ' + f.filename,
      body: fs.readFileSync(f.filePath, 'utf8'),
    })));
  } catch {}

  return result;
});

// --- IPC: read-memory ---
ipcMain.handle('read-memory', (_event, filePath) => {
  try {
    const resolved = path.resolve(filePath);
    // Allow paths under ~/.claude/ or any .md file that exists
    if (!resolved.endsWith('.md')) return '';
    if (!resolved.startsWith(CLAUDE_DIR) && !fs.existsSync(resolved)) return '';
    return fs.readFileSync(resolved, 'utf8');
  } catch (err) {
    console.error('Error reading memory file:', err);
    return '';
  }
});

// --- IPC: save-memory ---
ipcMain.handle('save-memory', (_event, filePath, content) => {
  try {
    const resolved = path.resolve(filePath);
    if (!resolved.endsWith('.md')) return { ok: false, error: 'not a .md file' };
    if (!fs.existsSync(resolved)) return { ok: false, error: 'file does not exist' };
    fs.writeFileSync(resolved, content, 'utf8');
    return { ok: true };
  } catch (err) {
    console.error('Error saving memory file:', err);
    return { ok: false, error: err.message };
  }
});

// --- IPC: search ---
ipcMain.handle('search-session-ids', (_event, query, sessionIds) => {
  if (typeof query !== 'string' || !Array.isArray(sessionIds) || sessionIds.some(id => typeof id !== 'string')) return [];
  return dbModule.searchSessionIds(query, sessionIds);
});

ipcMain.handle('search', (_event, type, query, titleOnly) => {
  return searchByType(type, query, 50, !!titleOnly);
});

// --- IPC: settings ---
ipcMain.handle('get-setting', (_event, key) => {
  return getSetting(key);
});

ipcMain.handle('set-setting', (_event, key, value) => {
  const beforeSet = key === 'global' ? disabledHarnessIds() : null;
  const before = beforeSet ? [...beforeSet].sort().join(',') : null;

  if (key === 'global' && Array.isArray(value?.disabledHarnesses)) {
    // At least one CLI has to stay on, or the app has nothing to show and no
    // way to start anything. The settings panel already prevents this; this is
    // the guard for any other writer. The id that was just switched off is the
    // one refused, which is what the UI does too.
    const launchable = allHarnesses().filter(h => h.buildLaunchArgs).map(h => h.id);
    const disabled = new Set(value.disabledHarnesses);
    if (launchable.length && launchable.every(id => disabled.has(id))) {
      const justAdded = launchable.filter(id => disabled.has(id) && !beforeSet.has(id));
      const keep = justAdded[0] || launchable[0];
      log.warn(`[harness-toggle] refusing to disable every CLI; keeping ${keep} on`);
      value = { ...value, disabledHarnesses: value.disabledHarnesses.filter(id => id !== keep) };
    }
  }

  setSetting(key, value);

  if (key === 'global') {
    const after = [...disabledHarnessIds()].sort().join(',');
    if (before !== after) {
      // Something was switched on or off. Watchers follow the new set, and a
      // reconcile picks up whatever a newly-enabled harness did while it was
      // being ignored — incremental, because its cached rows were kept and the
      // folder mtime gate re-reads only what actually changed.
      stopHarnessWatchers();
      startHarnessWatchers();
      try { projectsWatcher?.close(); } catch {}
      projectsWatcher = null;
      startProjectsWatcher();
      try { reconcileCacheFromFilesystem(); } catch (err) { log.error('[harness-toggle]', err.message); }
      notifyRendererProjectsChanged();
      // The status bar quota gauge only re-reads on a 5-minute timer, so
      // without this a switched-off CLI keeps its bars until the next tick.
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('harnesses-changed');
      }
    }
  }
  return { ok: true };
});

ipcMain.handle('delete-setting', (_event, key) => {
  deleteSetting(key);
  return { ok: true };
});

// --- Scheduled tasks ---

const SETTING_DEFAULTS = {
  permissionMode: null,
  dangerouslySkipPermissions: false,
  worktree: false,
  worktreeName: '',
  chrome: false,
  preLaunchCmd: '',
  addDirs: '',
  // Claude's model and effort. Empty leaves the choice to claude.
  model: '',
  effort: '',
  visibleSessionCount: 5,
  sidebarWidth: 340,
  terminalTheme: 'switchboard',
  terminalFontFamily: '',
  terminalFontSize: 12,
  terminalLineHeight: 1,
  mcpEmulation: false,
  shellProfile: 'auto',
  // Codex equivalents of the permission settings above. Kept separate because
  // the vocabularies do not map: codex has no permission modes, and Claude has
  // no sandbox policy. An empty value means "leave it to codex's own config".
  // The app starts on workspace-write: a project's attached folders only reach
  // codex under that sandbox, and read-only sessions cannot do the work.
  codexSandbox: 'workspace-write',
  codexApproval: '',
  codexModel: '',
  codexEffort: '',
};

// --- Harness enablement ---
//
// A disabled harness is not scanned, not watched, not listed as something to
// start, and its sessions are hidden. Its cached rows are deliberately KEPT:
// re-enabling then costs an incremental reconcile rather than a full re-index,
// and nothing is lost if the toggle was a mistake.
function disabledHarnessIds() {
  const global = getSetting('global') || {};
  return new Set(global.disabledHarnesses || []);
}

function harnessEnabled(id) {
  return !disabledHarnessIds().has(id || DEFAULT_HARNESS);
}

// --- IPC: harnesses --- (which CLIs this machine has, and which are switched on)
ipcMain.handle('get-harnesses', () => {
  const disabled = disabledHarnessIds();
  return allHarnesses()
    .filter(h => h.buildLaunchArgs)
    .map(h => ({ id: h.id, label: h.label, enabled: !disabled.has(h.id) }));
});

// Codex's model catalog, for model suggestions and the per-model reasoning
// efforts in session and schedule settings.
ipcMain.handle('get-codex-models', () => getHarness('codex')?.readModelCatalog?.() || []);

ipcMain.handle('get-shell-profiles', () => {
  _shellProfiles = null; // refresh on each request
  return getShellProfiles();
});

function effectiveSettings(projectPath) {
  const global = getSetting('global') || {};
  const project = projectPath ? (getSetting('project:' + projectPath) || {}) : {};
  return resolveEffectiveSettings(SETTING_DEFAULTS, global, project);
}

ipcMain.handle('get-effective-settings', (_event, projectPath) => effectiveSettings(projectPath));

// Task processes deliberately live outside activeSessions. A server can be
// stopped, restarted, or reattached without changing an AI session lifecycle.
const taskManager = createTaskManager({
  baseEnv: cleanPtyEnv,
  getShellProfile: (projectPath) => resolveShell(effectiveSettings(projectPath).shellProfile),
  // A project worktree inherits its source repo's tasks.json.
  resolveWorktreeParent: (projectPath) => projects.worktreeParentFor(projectPath),
  log,
  send: (channel, ...args) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
  },
});

ipcMain.handle('list-project-tasks', (_event, projectPath) => taskManager.listTasks(projectPath));
ipcMain.handle('list-tasks-for-projects', (_event, projectPaths) => taskManager.listTasksForProjects(projectPaths));
ipcMain.handle('get-task-run', (_event, projectPath, label) => taskManager.getRun(projectPath, label));
ipcMain.handle('start-task', (_event, projectPath, label) => taskManager.startTask(projectPath, label));
ipcMain.handle('stop-task', (_event, projectPath, label) => taskManager.stopTask(projectPath, label));
ipcMain.handle('stop-all-tasks', (_event, projectPath) => taskManager.stopAllTasks(projectPath));
ipcMain.handle('restart-task', (_event, projectPath, label) => taskManager.restartTask(projectPath, label));
ipcMain.on('task-input', (_event, projectPath, label, data) => taskManager.sendInput(projectPath, label, data));
ipcMain.on('task-resize', (_event, projectPath, label, cols, rows) => taskManager.resize(projectPath, label, cols, rows));

// --- IPC: get-active-sessions ---
ipcMain.handle('get-active-sessions', () => {
  const active = [];
  for (const [sessionId, session] of activeSessions) {
    if (!session.exited) active.push(sessionId);
  }
  return active;
});

// --- IPC: get-active-terminals --- (plain terminal sessions for renderer restore)
ipcMain.handle('get-active-terminals', () => {
  const terminals = [];
  for (const [sessionId, session] of activeSessions) {
    if (!session.exited && session.isPlainTerminal) {
      terminals.push({
        sessionId,
        projectPath: session.projectPath,
        projectId: session.projectId || null,
      });
    }
  }
  return terminals;
});

// --- IPC: stop-session ---
ipcMain.handle('stop-session', (_event, sessionId) => {
  const session = activeSessions.get(sessionId);
  if (!session || session.exited) return { ok: false, error: 'not running' };
  session.stopRequested = true;
  session.pty.kill();
  return { ok: true };
});

// --- IPC: toggle-star ---
ipcMain.handle('toggle-star', (_event, sessionId) => {
  const starred = toggleStar(sessionId);
  return { starred };
});

// --- IPC: rename-session ---
ipcMain.handle('rename-session', (_event, sessionId, name) => {
  setName(sessionId, name || null);
  // Update search index title to include the new name
  const cached = getCachedSession(sessionId);
  const summary = cached?.summary || '';
  updateSearchTitle(sessionId, 'session', (name ? name + ' ' : '') + summary);
  return { name: name || null };
});

function readSessionViewerEntries(row) {
  // The harness owns its transcript naming and its on-disk format. Normalize
  // here so neither transcript consumer needs runtime-specific branches.
  const jsonlPath = transcriptPath(row);
  const harness = getHarness(row.runtime);
  const content = fs.readFileSync(jsonlPath, 'utf-8');
  const entries = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); } catch {}
  }
  return harness.toViewerEntries(entries);
}

ipcMain.handle('read-session-jsonl', (_event, sessionId) => {
  const row = getCachedSession(sessionId);
  if (!row) return { error: 'Session not found in cache' };
  try {
    return { entries: readSessionViewerEntries(row) };
  } catch (err) {
    return { error: err.message };
  }
});

// --- Chat tab ---

// Size and mtime per transcript, so the Chat tab reads a conversation again
// only when it changed.
// Reply suggestions for the chat view (chat-suggest.js): one small Haiku
// call per finished reply. --no-session-persistence keeps these calls out of
// ~/.claude/projects, so they never show up as sessions.
let claudeBinaryPath = null;
function findClaudeBinary() {
  if (claudeBinaryPath) return Promise.resolve(claudeBinaryPath);
  const shell = resolveShell('auto').path;
  return new Promise(resolve => execFile(shell, shellArgs(shell, 'command -v claude', []), { timeout: 15000 }, (err, stdout) => {
    const found = String(stdout || '').split('\n').map(l => l.trim()).filter(l => l.startsWith('/')).pop() || null;
    if (found) claudeBinaryPath = found;
    resolve(found);
  }));
}
const chatSuggester = createChatSuggester({
  run: async (prompt) => {
    const bin = await findClaudeBinary();
    if (!bin) throw new Error('claude not found');
    return new Promise((resolve, reject) => {
      const child = require('child_process').spawn(bin, ['-p', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--setting-sources', ''], {
        cwd: os.tmpdir(), env: cleanPtyEnv, stdio: ['pipe', 'pipe', 'ignore'],
      });
      let out = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('timeout')); }, 60000);
      child.stdout.on('data', d => { out += d; });
      child.on('error', err => { clearTimeout(timer); reject(err); });
      child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`exit ${code}`)); });
      child.stdin.end(prompt);
    });
  },
});
ipcMain.handle('chat-suggest-replies', async (_event, key, input) => {
  try {
    return { suggestions: await chatSuggester.suggest(String(key || ''), { reply: String(input?.reply || ''), prompt: String(input?.prompt || '') }) };
  } catch (err) {
    return { suggestions: [], error: err.message };
  }
});

ipcMain.handle('chat-transcript-stamps', (_event, sessionIds) => {
  const out = {};
  for (const id of Array.isArray(sessionIds) ? sessionIds.slice(0, 200) : []) {
    const row = getCachedSession(id);
    if (!row) continue;
    try {
      const st = fs.statSync(transcriptPath(row));
      out[id] = `${st.size}:${st.mtimeMs}`;
    } catch {}
  }
  return out;
});

// A thread: the parent's conversation up to one reply, as a session of its own
// (chat-thread.js). The renderer resumes it with the thread's first message.
ipcMain.handle('chat-start-thread', (_event, parentId, atUuid) => {
  const row = getCachedSession(parentId);
  if (!row) return { error: 'Session not found' };
  if ((row.runtime || DEFAULT_HARNESS) !== 'claude') return { error: 'Threads work for Claude sessions only' };
  if (typeof atUuid !== 'string' || !/^[0-9a-f-]{36}$/i.test(atUuid)) return { error: 'Invalid message' };
  try {
    const { sessionId } = require('./chat-thread').createThreadTranscript(transcriptPath(row), atUuid);
    dbModule.recordThread(sessionId, parentId, atUuid);
    copySessionAssignment(parentId, sessionId); // a thread stays in the parent's project
    refreshFolder(row.folder);
    // Indexing archives copies of test and headless (claude -p) sessions on
    // sight; a thread the user just started is neither.
    setArchived(sessionId, 0);
    notifyRendererProjectsChanged('session');
    return { ok: true, sessionId };
  } catch (err) {
    log.error('[chat] thread failed', err);
    return { error: err.message };
  }
});

ipcMain.handle('get-session-last-message', (_event, sessionId) => {
  const row = getCachedSession(sessionId);
  if (!row) return { error: 'Session not found in cache' };
  try {
    const { text, truncated } = lastAssistantMessage(readSessionViewerEntries(row));
    return { text, truncated };
  } catch (err) {
    return { error: err.message };
  }
});

// The last thing a session said and what it is doing now, from one read of
// its transcript: the PR panel shows both for sessions working on the PR.
ipcMain.handle('get-session-glance', (_event, sessionId) => {
  const row = getCachedSession(sessionId);
  if (!row) return { error: 'Session not found in cache' };
  try {
    const entries = readSessionViewerEntries(row);
    return { text: lastAssistantMessage(entries).text, activity: currentActivity(entries) };
  } catch (err) {
    return { error: err.message };
  }
});

// A draft session's reply and notes, from its last message in full (the
// glance above is cut short for the panels); helpscout.js splits them.
ipcMain.handle('helpscout-draft-reply', (_event, sessionId) => {
  const row = getCachedSession(sessionId);
  if (!row) return { error: 'Session not found in cache' };
  try {
    return helpscout.splitDraftReply(lastAssistantMessage(readSessionViewerEntries(row), Infinity).text);
  } catch (err) {
    return { error: err.message };
  }
});

// --- IPC: what a session works on (session-context.js) ---

ipcMain.handle('session-links', guarded(() => listSessionLinks()));
ipcMain.handle('add-session-link', guarded((link) => {
  if (!link?.sessionId || !link?.kind || !link?.ref) throw new Error('A session link needs sessionId, kind and ref.');
  addSessionLink(link);
  // A session on a map's ticket belongs to the map's project (project-maps.js).
  projectMaps.assignLinkedSession(link.sessionId, link.kind, link.ref).catch(() => {});
  return {};
}));

// --- IPC: projects from wayfinder maps (project-maps.js) ---

ipcMain.handle('sync-map-projects', () => projectMaps.asResult(projectMaps.syncMapProjects()));
ipcMain.handle('github-map-plans', (_e, opts) => projectMaps.asResult(projectMaps.getMapPlans({ repos: Array.isArray(opts?.repos) ? opts.repos.map(String) : [], force: !!opts?.force })));

const NOT_A_PR_BRANCH = new Set(['main', 'master', 'develop', 'development', 'staging']);
const { sessionOpenedPrsIn, transcriptsChangedAt } = require('./session-opened-prs');
const { countedBranch, parseFolderGit } = require('./session-branch');
const branchPrCache = new Map(); // "owner/repo|branch" → { at, pr }

/**
 * The folder a session last worked in and the branch Claude recorded there,
 * from the newest entry of its transcript that has both. That gitBranch is the
 * branch of the folder it started in; a session that moved into a worktree
 * says so only through cwd, so the caller reads cwd's own branch.
 */
function sessionBranch(row) {
  const file = transcriptPath(row);
  const size = fs.statSync(file).size;
  const length = Math.min(size, 1024 * 1024);
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(length);
  try { fs.readSync(fd, buf, 0, length, size - length); } finally { fs.closeSync(fd); }
  const lines = buf.toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"gitBranch"')) continue;
    try {
      const entry = JSON.parse(lines[i]);
      if (entry.cwd) return { branch: entry.gitBranch || null, cwd: entry.cwd };
    } catch {}
  }
  return null;
}

/** Whether the session's last folder lies outside the folder it started in. */
function sessionMovedFolder(row, cwd) {
  if (!row.projectPath || !cwd) return true;
  const rel = path.relative(row.projectPath, cwd);
  return rel.startsWith('..') || path.isAbsolute(rel);
}

/** A folder's branch now and whether it is a linked worktree; null when it is no git folder. */
function folderGit(cwd, timeout) {
  if (!cwd || !fs.existsSync(cwd)) return Promise.resolve(null);
  return new Promise(resolve => execFile('git', ['-C', cwd, 'rev-parse', '--git-dir', '--git-common-dir', '--abbrev-ref', 'HEAD'], { timeout },
    (err, out) => resolve(err ? null : parseFolderGit(out, cwd))));
}

/**
 * The branch a session works on itself (session-branch.js): the one Claude
 * recorded in its start folder, or a worktree's it moved into. Never the
 * branch of a shared checkout it only read in, which could tie it to a plan
 * it has nothing to do with.
 */
async function sessionCountedBranch(row, found, timeout) {
  const moved = sessionMovedFolder(row, found.cwd);
  const folder = moved ? await folderGit(found.cwd, timeout) : null;
  return countedBranch({ recorded: found.branch, moved, folder });
}

// --- Sessions working on a branch (the PR panel's list) ---

const SESSIONS_ON_BRANCH_DAYS = 30;
const sessionWorkBranches = new Map(); // sessionId → { mtime, repo: "owner/name" | null, branch }

/** Where a session last worked: its repo ("owner/name") and the branch of that folder; read again only when its transcript changed. */
async function sessionWorkBranch(row) {
  let mtime;
  try { mtime = (await fs.promises.stat(transcriptPath(row))).mtimeMs; } catch { return null; }
  const known = sessionWorkBranches.get(row.sessionId);
  if (known && known.mtime === mtime) return known;
  let found = null;
  try { found = sessionBranch(row); } catch {}
  const branch = found?.cwd ? await sessionCountedBranch(row, found, 3000) : null;
  const repo = found?.cwd ? repoInfoForPath(found.cwd) : null;
  const entry = { mtime, repo: repo ? `${repo.owner}/${repo.name}` : null, branch };
  sessionWorkBranches.set(row.sessionId, entry);
  return entry;
}

// The Claude sessions of the last month whose last work was on this branch of
// this repo, newest first: a PR's sessions also when nothing linked them to it.
ipcMain.handle('sessions-on-branch', guarded(async (repo, branch) => {
  if (!repo || !branch || NOT_A_PR_BRANCH.has(branch)) return { sessions: [] };
  const want = String(repo).toLowerCase();
  const since = Date.now() - SESSIONS_ON_BRANCH_DAYS * 86400000;
  const rows = (getAllCached() || [])
    .filter(r => (!r.runtime || r.runtime === 'claude') && Date.parse(r.modified || 0) >= since)
    .sort((a, b) => Date.parse(b.modified || 0) - Date.parse(a.modified || 0));
  const sessions = [];
  for (const row of rows) {
    // A session that started in another repo's folder is passed over without reading its transcript.
    const started = row.projectPath ? repoInfoForPath(row.projectPath) : null;
    if (started && `${started.owner}/${started.name}`.toLowerCase() !== want) continue;
    const work = await sessionWorkBranch(row);
    if (work?.repo && work.repo.toLowerCase() === want && work.branch === branch) sessions.push(row.sessionId);
  }
  return { sessions };
}));

// The PRs a session or its subagents opened (session-opened-prs.js), read
// again only when one of its transcripts changed.
const sessionOpenedPrCache = new Map(); // sessionId → { at, prs }
async function sessionOpenedPrs(row) {
  let file;
  try { file = transcriptPath(row); } catch { return []; }
  const at = await transcriptsChangedAt(file);
  const known = sessionOpenedPrCache.get(row.sessionId);
  if (known && known.at === at) return known.prs;
  const prs = await sessionOpenedPrsIn(file).catch(() => []);
  sessionOpenedPrCache.set(row.sessionId, { at, prs });
  return prs;
}

// The pull request of the branch a session works on, if any: a session in a
// worktree for a PR gets that PR as its context without being started from it.
// Also the PRs it opened itself (`opened`), which its branch may no longer lead to.
ipcMain.handle('session-branch-pr', guarded(async (sessionId) => {
  const row = getCachedSession(sessionId);
  if (!row || (row.runtime && row.runtime !== 'claude')) return { pr: null };
  const opened = await sessionOpenedPrs(row);
  const branchPr = await sessionBranchPrOf(row);
  return { ...branchPr, opened };
}));

/** The PR of the branch a session is on: { pr, branch? }. */
async function sessionBranchPrOf(row) {
  let found = null;
  try { found = sessionBranch(row); } catch { return { pr: null }; }
  if (!found) return { pr: null };
  found.branch = await sessionCountedBranch(row, found, 5000);
  if (!found.branch || found.branch === 'HEAD' || NOT_A_PR_BRANCH.has(found.branch)) return { pr: null };
  const repo = repoInfoForPath(found.cwd);
  if (!repo) return { pr: null };
  const key = `${repo.owner}/${repo.name}|${found.branch}`;
  const cached = branchPrCache.get(key);
  // No PR yet is kept briefly: the session may be about to open it.
  if (cached && Date.now() - cached.at < (cached.pr ? 10 : 2) * 60 * 1000) return { pr: cached.pr, branch: found.branch };
  const pr = await githubTracker.pullRequestForBranch(repo.owner, repo.name, found.branch).catch(() => undefined);
  if (pr === undefined) return { pr: null, branch: found.branch };
  branchPrCache.set(key, { at: Date.now(), pr });
  return { pr, branch: found.branch };
}

// --- IPC: archive-session ---

ipcMain.handle('archive-session', (_event, sessionId, archived) => {
  const val = archived ? 1 : 0;
  setArchived(sessionId, val);
  return { archived: val };
});

/** Press Enter for a session whose first prompt sits typed in but unsent (prompt-nudge.js). */
function watchFirstPrompt(sessionId, session, prompt) {
  session.promptNudge = new PromptNudge(prompt);
  for (const ms of PROMPT_CHECKS_MS) {
    setTimeout(() => {
      const nudge = session.promptNudge;
      if (!nudge || nudge.done || session.exited) return;
      let submitted = false;
      try { submitted = !!sessionTranscriptFile(session.realSessionId || sessionId); } catch {}
      if (nudge.shouldPress({ submitted, busy: !!session._cliBusy })) {
        log.info(`[first-prompt] session=${sessionId} still shows its prompt unsent after ${ms / 1000}s; pressing Enter`);
        session.pty.write('\r');
      }
      if (nudge.done || ms === PROMPT_CHECKS_MS[PROMPT_CHECKS_MS.length - 1]) session.promptNudge = null;
    }, ms);
  }
}

// Everything the app derives from a session's output: busy state, iTerm2
// notifications, alternate-screen tracking. The bytes arrive over the daemon
// socket instead of straight off a local pty, but the parsing is unchanged.
function handleSessionData(session, sessionId, data, meta = {}) {
  const currentId = session.realSessionId || sessionId;

  // Replayed scrollback is forwarded without parsing: those sequences were
  // already interpreted when they first arrived, and re-running them on every
  // reattach would re-fire stale notifications and busy-state flips.
  if (meta.replay) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('terminal-data', currentId, data);
    }
    return;
  }

  if (session.promptNudge) session.promptNudge.feed(data);

  // Every chunk, not just those with "://": a URL can be split across two.
  if (session.previewWatcher) {
    for (const url of session.previewWatcher.feed(data)) sendPreview(currentId, url, 'output');
  }

  // Prompt marks for a plain terminal. Cheap on every chunk: the parse
  // returns immediately unless the chunk actually contains an OSC 133.
  if (session.activity) {
    const busy = session.activity.feedData(data);
    if (busy !== null) sendTerminalBusy(session, currentId, busy);
  }

  const harness = session.runtime ? getHarness(session.runtime) : null;

  // Parse OSC sequences (title changes, progress, notifications, etc.)
  if (data.includes('\x1b]')) {
    const oscMatches = data.matchAll(/\x1b\](\d+);([^\x07\x1b]*)(?:\x07|\x1b\\)/g);
    for (const m of oscMatches) {
      const code = m[1];
      const payload = m[2].slice(0, 120);
      // Detect Claude CLI busy state from OSC 0 title (spinner chars = busy, ✳ = idle)
      if (code === '0' && harness) {
        // What a title means is the harness's business: Claude marks idle with
        // ✳, codex drops the spinner prefix and says "Action Required" when
        // it is blocked on the user.
        const titleState = harness.parseTitleState(payload);
        // Remembered for the OSC 9;4 handler below, which trusts the title
        // over a progress report from any process in the PTY.
        if (titleState) session._titleBusy = titleState === 'busy';
        const isBusy = titleState === 'busy';
        const isIdle = titleState === 'idle' || titleState === 'attention';
        log.debug(`[OSC 0] session=${currentId} state=${titleState || 'none'} wasBusy=${!!session._cliBusy}`);

        // A blocked session is announced by OSC 9 too, but only when the CLI's
        // notifications are on — which a session started before Switchboard
        // began forcing them is not. The title is the signal that is always
        // there, so it raises attention on its own. Latched, because the title
        // is rewritten on every repaint.
        if (titleState === 'attention') {
          if (!session._titleAttention) {
            session._titleAttention = true;
            log.info(`[OSC 0] session=${currentId} → ATTENTION "${payload}"`);
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('terminal-notification', currentId, payload, 'attention');
            }
          }
        } else if (titleState) {
          session._titleAttention = false;
        }

        if (isBusy && !session._cliBusy) {
          session._cliBusy = true;
          session._oscIdle = false;
          log.debug(`[OSC 0] session=${currentId} → BUSY`);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('cli-busy-state', currentId, true);
          }
        } else if (isIdle && session._cliBusy) {
          session._cliBusy = false;
          session._oscIdle = true;
          log.debug(`[OSC 0] session=${currentId} → IDLE`);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('cli-busy-state', currentId, false);
          }
        }
      }
    }
    // Parse iTerm2 OSC 9 sequences (terminated by BEL \x07 or ST \x1b\\)
    const osc9Matches = data.matchAll(/\x1b\]9;([^\x07\x1b]*)(?:\x07|\x1b\\)/g);
    for (const osc9 of osc9Matches) {
      const payload = osc9[1];
      // OSC 9;4 progress: 4;0; = clear/done, 4;1;N = running at N%, 4;2;N = error, 4;3; = indeterminate
      if (payload.startsWith('4;')) {
        const level = payload.split(';')[1];
        const progressState = progressBusyState({ level, titleBusy: !!session._titleBusy });
        log.debug(`[OSC 9;4] session=${currentId} level=${level} payload="${payload}" state=${progressState || 'none'} titleBusy=${!!session._titleBusy} wasBusy=${!!session._cliBusy}`);
        if (progressState === 'busy' && !session._cliBusy) {
          session._cliBusy = true;
          session._oscIdle = false;
          log.debug(`[OSC 9;4] session=${currentId} → BUSY`);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('cli-busy-state', currentId, true);
          }
        } else if (progressState === 'idle' && session._cliBusy) {
          // The end of the progress run. Without acting on this, a busy state
          // raised by 9;4 could only be cleared by a spinner-to-idle title
          // change, which does not come for a slash command — the session sat
          // spinning until Claude's "waiting for your input" notice a full
          // minute later.
          session._cliBusy = false;
          session._oscIdle = true;
          log.debug(`[OSC 9;4] session=${currentId} → IDLE`);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('cli-busy-state', currentId, false);
          }
        }
      } else {
        // Regular notification (attention, permission, etc.). The harness
        // decides what its own wording means — codex says "Approval
        // requested: …" where Claude says "needs your permission…" — so the
        // renderer is handed a kind rather than re-deriving one from text.
        const kind = harness ? harness.classifyNotification(payload) : null;
        log.info(`[OSC 9] session=${currentId} kind=${kind || 'none'} message="${payload}"`);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('terminal-notification', currentId, payload, kind);
        }
      }
    }
  }

  // Standalone BEL (not part of an OSC sequence)
  if (data.includes('\x07') && !data.includes('\x1b]')) {
    log.info(`[BEL] session=${currentId}`);
  }

  // Track alternate screen mode (only if data contains the marker)
  if (data.includes('\x1b[?')) {
    if (data.includes('\x1b[?1049h') || data.includes('\x1b[?47h')) {
      session.altScreen = true;
      ptyClient.setState(session.pty?.sessionId || currentId, { altScreen: true });
      log.info(`[altscreen] session=${currentId} ON`);
    }
    if (data.includes('\x1b[?1049l') || data.includes('\x1b[?47l')) {
      session.altScreen = false;
      ptyClient.setState(session.pty?.sessionId || currentId, { altScreen: false });
      log.info(`[altscreen] session=${currentId} OFF`);
    }
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('terminal-data', currentId, data);
  }
}

// The daemon reaps the process, so this only has to tell the renderer and
// forget our own bookkeeping.
function handleSessionExit(session, sessionId, exitCode, signal) {
  session.exited = true;
  // Clean up MCP server
  const mcpId = session.realSessionId || sessionId;
  shutdownMcpServer(mcpId);
  session.mcpServer = null;

  const realId = session.realSessionId || sessionId;
  // The renderer needs to tell "the user ended this" from "this died" to
  // decide whether to tear the terminal down or leave it up with a banner.
  // A signal kill reports exitCode 0, so pass the signal and the
  // stop-session flag along rather than making it guess from the code.
  const stopRequested = !!session.stopRequested;
  if (!appIsQuitting && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('process-exited', realId, exitCode, signal, stopRequested);
    // If a fork/plan-accept transition re-keyed this session under realId
    // but the PTY exited before transition detection ran, also notify the
    // renderer for the original sessionId so it doesn't stay stuck as "Running".
    if (realId !== sessionId && activeSessions.has(sessionId)) {
      mainWindow.webContents.send('process-exited', sessionId, exitCode, signal, stopRequested);
    }
  }
  activeSessions.delete(realId);
  // Clean up the original key too in case transition detection hasn't run yet
  activeSessions.delete(sessionId);
  ptyClient.forgetSession(realId);
  ptyClient.forgetSession(sessionId);
}

// --- IPC: open-terminal ---
ipcMain.handle('open-terminal', async (_event, sessionId, projectPath, isNew, sessionOptions) => {
  if (!mainWindow) return { ok: false, error: 'no window' };

  const isPlainTerminal = sessionOptions?.type === 'terminal';
  if (shouldBlockArchivedSession({
    isNew,
    isPlainTerminal,
    archived: getMeta(sessionId)?.archived,
  })) {
    return { ok: false, error: 'Session is archived. Unarchive it before resuming.' };
  }

  // Reattach to existing session
  if (activeSessions.has(sessionId)) {
    const session = activeSessions.get(sessionId);
    session.rendererAttached = true;
    session.firstResize = !session.isPlainTerminal;

    // If TUI is in alternate screen mode, send escape to switch into it
    if (session.altScreen && !session.isPlainTerminal) {
      mainWindow.webContents.send('terminal-data', sessionId, '\x1b[?1049h');
    }

    // Replay the daemon's scrollback. It arrives as replay-tagged frames, which
    // handleSessionData forwards to the renderer without re-parsing.
    try {
      // The daemon knows a Codex session by its launch id, not its detected one.
      await ptyClient.replay(session.pty?.sessionId || sessionId);
    } catch (err) {
      log.error(`[ptyd] replay failed for ${sessionId}: ${err.message}`);
    }

    if (!session.isPlainTerminal) {
      // Hide cursor after buffer replay — the live PTY stream or resize nudge
      // will re-show it at the correct position, avoiding a stale cursor artifact
      mainWindow.webContents.send('terminal-data', sessionId, '\x1b[?25l');
    }

    return { ok: true, reattached: true, mcpActive: !!session.mcpServer };
  }

  // Spawn new PTY
  if (!fs.existsSync(projectPath)) {
    return { ok: false, error: `project directory no longer exists: ${projectPath}` };
  }

  // A session that never wrote a transcript cannot be resumed — the CLI has no
  // record of the id, and asking it to resume one produces an error the user
  // can do nothing about ("No saved session found with ID ..."). Start it
  // fresh instead, which is what re-opening a session that never got going
  // means in practice.
  const cachedSession = getCachedSession(sessionId);
  const startFresh = shouldStartFresh({
    isNew,
    isPlainTerminal,
    hasCachedSession: !!cachedSession,
    resumeExisting: !!sessionOptions?.resumeExisting,
  });
  if (startFresh && !isNew && !isPlainTerminal) {
    log.info(`[open-terminal] ${sessionId} has no transcript; starting a new session instead of resuming`);
  }

  // A session that belongs to a project gets the project folder and every
  // attached folder as extra directories, so the brief loads wherever it
  // starts and the agent can edit the repos. New sessions say which project
  // in their options; resumed ones are looked up by their assignment.
  let projectEnv = {};
  // A fork of a project session belongs to the same project, even
  // when it is started from the Sessions tab where no project is in play.
  if (!isPlainTerminal && sessionOptions?.forkFrom && !sessionOptions.projectId) {
    const source = getMeta(sessionOptions.forkFrom);
    if (source?.projectId) sessionOptions = { ...sessionOptions, projectId: source.projectId };
  }
  if (!isPlainTerminal) {
    const launchProjectId = sessionOptions?.projectId || getMeta(sessionId)?.projectId || null;
    if (launchProjectId) {
      try {
        const ctx = projects.launchContext(launchProjectId, projectPath);
        if (ctx && ctx.addDirs.length) {
          sessionOptions = { ...(sessionOptions || {}), addDirs: projects.mergeAddDirs(sessionOptions?.addDirs, ctx.addDirs) };
          projectEnv = ctx.env;
        }
        // A project worktree is already the isolated checkout; asking Claude
        // for another one on top of it would nest worktrees.
        if (ctx?.worktree && sessionOptions?.worktree) {
          sessionOptions = { ...sessionOptions };
          delete sessionOptions.worktree;
          delete sessionOptions.worktreeName;
        }
      } catch (err) {
        log.error('[projects] launch context failed', err);
      }
    }
  }

  // Which CLI drives this session. The cached row is authoritative for anything
  // that already exists on disk; the caller only gets to say for a brand-new
  // session, which has no row yet.
  const runtimeId = isPlainTerminal
    ? null
    : (cachedSession?.runtime || sessionOptions?.runtime || DEFAULT_HARNESS);
  const harness = runtimeId ? getHarness(runtimeId) : null;
  const isClaudeSession = runtimeId === DEFAULT_HARNESS;

  if (harness && !harness.buildLaunchArgs) {
    return { ok: false, error: `${harness.label} sessions cannot be launched yet` };
  }

  // Resolve shell profile from effective settings
  const effectiveProfileId = (() => {
    const global = getSetting('global') || {};
    const project = projectPath ? (getSetting('project:' + projectPath) || {}) : {};
    let profileId = SETTING_DEFAULTS.shellProfile;
    if (global.shellProfile !== undefined && global.shellProfile !== null) profileId = global.shellProfile;
    if (project.shellProfile !== undefined && project.shellProfile !== null) profileId = project.shellProfile;
    return profileId;
  })();
  // WSL profiles only work for plain terminals — Claude CLI sessions need the
  // Windows shell because session data lives on the Windows filesystem.
  const requestedProfile = resolveShell(effectiveProfileId);
  const useWslProfile = isWslShell(requestedProfile.path) && isPlainTerminal;
  const shellProfile = (isWslShell(requestedProfile.path) && !isPlainTerminal)
    ? resolveShell('auto')
    : requestedProfile;
  const shell = shellProfile.path;
  const shellExtraArgs = [...(shellProfile.args || [])];
  const isWsl = isWslShell(shell);
  // For WSL, convert Windows path to /mnt/ path and pass via --cd;
  // the spawn cwd must remain a valid Windows path for wsl.exe itself.
  if (isWsl) {
    const wslCwd = windowsToWslPath(projectPath);
    shellExtraArgs.unshift('--cd', wslCwd);
  }
  log.info(`[shell] profile=${shellProfile.id} shell=${shell} args=${JSON.stringify(shellExtraArgs)}`);

  let knownJsonlFiles = new Set();
  let sessionSlug = null;
  let projectFolder = null;

  if (isClaudeSession) {
    // Snapshot existing .jsonl files before spawning (for new session + fork/plan detection)
    projectFolder = encodeProjectPath(projectPath);
    const claudeProjectDir = path.join(PROJECTS_DIR, projectFolder);
    if (fs.existsSync(claudeProjectDir)) {
      try {
        knownJsonlFiles = new Set(
          fs.readdirSync(claudeProjectDir).filter(f => f.endsWith('.jsonl'))
        );
      } catch {}
    }

    // Read slug from the session's jsonl file (for plan-accept detection)
    if (!startFresh) {
      try {
        const jsonlPath = path.join(claudeProjectDir, sessionId + '.jsonl');
        const head = readHead(jsonlPath, 8192);
        const firstLines = head.split('\n').filter(Boolean);
        for (const line of firstLines) {
          const entry = JSON.parse(line);
          if (entry.slug) { sessionSlug = entry.slug; break; }
        }
      } catch {}
    }
  }

  let ptyProcess;
  let mcpServer = null;
  try {
    if (isPlainTerminal) {
      // Plain terminal: interactive login shell, no claude command
      // Do not inherit Claude Code's nested-session marker if Switchboard was
      // itself launched from Claude; this is the user's shell and `claude`
      // should resolve normally from their profile/PATH.
      const terminalEnv = {
        ...cleanPtyEnv,
        TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.6.6', FORCE_COLOR: '3', ITERM_SESSION_ID: '1',
      };
      delete terminalEnv.CLAUDECODE;
      ptyProcess = await ptyClient.spawn({
        id: sessionId,
        file: shell,
        args: shellArgs(shell, undefined, shellExtraArgs),
        cwd: isWsl ? os.homedir() : projectPath,
        cols: 120,
        rows: 30,
        env: terminalEnv,
        state: sessionState({ projectPath, projectFolder, knownJsonlFiles, sessionSlug, isPlainTerminal, sessionOptions, runtime: runtimeId }),
      });
    } else {
      // A session running in the background (`claude --bg`) cannot be resumed
      // while it runs: open it with `claude attach` instead, without our flags.
      const attachTo = !startFresh && !sessionOptions?.forkFrom && harness.backgroundJobId ? harness.backgroundJobId(sessionId) : null;
      if (attachTo) log.info(`[open-terminal] ${sessionId} runs in the background as ${attachTo}; attaching`);
      // Argv is built by the harness and quoted here, so a value can never be
      // spliced into the command line as shell syntax.
      const cliArgs = harness.buildLaunchArgs({
        sessionId, isNew: startFresh, options: attachTo ? { attachTo } : sessionOptions,
      });

      // preLaunchCmd is raw shell by design (e.g. "aws-vault exec profile --") — block newlines only
      const pre = sessionOptions?.preLaunchCmd ? String(sessionOptions.preLaunchCmd) : '';
      if (/[\r\n]/.test(pre)) {
        return { ok: false, error: 'preLaunchCmd must not contain newlines' };
      }

      const launchFlags = [];
      // Start MCP server for this session so Claude CLI sends diffs/file opens to Switchboard
      // (skip if user disabled IDE emulation in global settings)
      if (isClaudeSession && !attachTo && sessionOptions?.mcpEmulation !== false) {
        try {
          mcpServer = await startMcpServer(sessionId, [projectPath], mainWindow, log);
          launchFlags.push('--ide');
        } catch (err) {
          log.error(`[mcp] Failed to start MCP server for ${sessionId}: ${err.message}`);
        }
      }
      // The open_preview tool, from a server of its own: an IDE server's tools
      // other than diagnostics never reach the model.
      if (isClaudeSession && !attachTo) {
        try {
          launchFlags.push(...await previewMcp.launchArgs(sessionId));
        } catch (err) {
          log.error(`[preview-mcp] Could not start: ${err.message}`);
        }
      }

      const launchArgs = withLaunchFlags(cliArgs, launchFlags);
      let claudeCmd = harness.binary;
      if (launchArgs.length) claudeCmd += ' ' + quoteArgvForShell(shell, launchArgs);
      // customArgs is raw shell too, like preLaunchCmd below: the user's shell
      // does the quoting, e.g. --settings '{"outputStyle": "Learning"}'
      if (sessionOptions?.customArgs) {
        const custom = String(sessionOptions.customArgs);
        if (/[\r\n]/.test(custom)) {
          return { ok: false, error: 'customArgs must not contain newlines' };
        }
        claudeCmd += ' ' + custom;
      }
      if (pre) claudeCmd = pre + ' ' + claudeCmd;

      const ptyEnv = {
        ...cleanPtyEnv,
        TERM: 'xterm-256color', COLORTERM: 'truecolor',
        TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.6.6', FORCE_COLOR: '3', ITERM_SESSION_ID: '1',
        ...projectEnv,
      };
      // A harness that cannot be told its session id up front gets to stamp the
      // environment instead, so its transcript can be recognised afterwards.
      if (startFresh && harness.launchEnv) Object.assign(ptyEnv, harness.launchEnv(sessionId));
      if (mcpServer) {
        ptyEnv.CLAUDE_CODE_SSE_PORT = String(mcpServer.port);
      }
      // Links the session opens: prototype pages beside it, the rest as before.
      try { Object.assign(ptyEnv, await previewMcp.launchEnv(sessionId)); } catch (err) {
        log.error(`[preview-mcp] No BROWSER for ${sessionId}: ${err.message}`);
      }

      ptyProcess = await ptyClient.spawn({
        id: sessionId,
        file: shell,
        args: shellArgs(shell, claudeCmd, shellExtraArgs),
        cwd: isWsl ? os.homedir() : projectPath,
        cols: 120,
        rows: 30,
        // TERM_PROGRAM=iTerm.app: Claude Code checks this to decide whether to emit
        // OSC 9 notifications (e.g. "needs your attention"). Without it, the packaged
        // app's minimal Electron environment won't trigger those sequences.
        env: ptyEnv,
        state: sessionState({ projectPath, projectFolder, knownJsonlFiles, sessionSlug, isPlainTerminal, sessionOptions, runtime: runtimeId }),
      });

    }
  } catch (err) {
    if (mcpServer) shutdownMcpServer(sessionId);
    return { ok: false, error: `Error spawning PTY: ${err.message}` };
  }

  const session = {
    pty: ptyProcess, rendererAttached: true, exited: false,
    altScreen: false,
    projectPath, firstResize: true,
    projectFolder, knownJsonlFiles, sessionSlug,
    isPlainTerminal, runtime: runtimeId, forkFrom: sessionOptions?.forkFrom || null,
    // A plain terminal has no CLI to report a busy state, so one is derived
    // from the shell's own OSC 133 prompt marks. The foreground process cannot
    // be polled: the pty lives in the daemon, not in this process.
    activity: isPlainTerminal ? createTerminalActivity({
      shellName: path.basename(shell),
      canPollProcess: false,
    }) : null,
    // Plain terminals have no transcript row to carry their project filing.
    // Keep the launch context on the live PTY so renderer reloads can put a
    // terminal started in an attached folder back into the same project.
    projectId: sessionOptions?.projectId || null,
    // Set for a harness whose real session id only appears once its transcript
    // does; cleared by resolvePendingLaunches when the transcript is matched.
    pendingLaunch: (harness?.needsIdDetection?.({ isNew: startFresh, options: sessionOptions })) ? {
      tag: harness.originatorTag ? harness.originatorTag(sessionId) : null,
      // A fork is identified by its parent, not by our env tag — codex copies
      // the originator from the thread being forked.
      forkFrom: sessionOptions?.forkFrom || null,
      projectPath,
      spawnedAt: Date.now(),
    } : null,
    mcpServer, _openedAt: Date.now(),
  };
  trackSession(sessionId, session);
  // A first message Claude only typed in gets its Enter (prompt-nudge.js).
  if (isClaudeSession && startFresh && !sessionOptions?.forkFrom && sessionOptions?.initialPrompt) watchFirstPrompt(sessionId, session, sessionOptions.initialPrompt);
  // If the app quits before the transcript appears, the next run still has to
  // match it to this session.
  if (session.pendingLaunch) ptyClient.setState(sessionId, { pendingLaunch: session.pendingLaunch });
  if (session.activity) startTerminalActivitySweep();

  // A session launched from a project is filed there. Recorded under whatever
  // id the session has right now; resolvePendingLaunches moves it to the real
  // id for a harness that only learns its id from the transcript.
  if (startFresh && !isPlainTerminal && sessionOptions?.projectId) {
    try {
      const assignment = projects.recordLaunchAssignment(sessionId, sessionOptions);
      if (assignment) {
        session.projectId = assignment.projectId;
        // Started from a phase or a todo on the project page.
        const item = sessionOptions.planItem;
        if (item?.itemText) projects.recordPlanLink(assignment.projectId, item.file, item.itemText, sessionId, 'started');
      }
    } catch (err) {
      log.error('[projects] could not record launch assignment', err);
    }
  }
  // Started by a schedule: the session remembers which, the schedule
  // remembers the run. Folder schedules have no project, so this is separate
  // from the assignment above.
  if (startFresh && !isPlainTerminal && sessionOptions?.scheduleId) {
    try { projects.recordScheduleRun(sessionOptions.scheduleId, sessionId); } catch (err) {
      log.error('[schedule] could not record the run', err);
    }
  }
  // Started without the user (the PR auto-fix monitor): remembered, so the
  // sidebar keeps it under "Automatic" after a restart too.
  if (startFresh && !isPlainTerminal && typeof sessionOptions?.autoStart === 'string') {
    try { dbModule.recordAutoStart(sessionId, sessionOptions.autoStart.slice(0, 40)); } catch (err) {
      log.error('[auto-start] could not record', err);
    }
  }
  // A resumed project session is a project session too, for the plan watcher.
  if (!isPlainTerminal && !session.projectId) {
    const meta = getMeta(session.realSessionId || sessionId);
    if (meta?.projectId) session.projectId = meta.projectId;
  }

  // A resumed conversation replays its old links first; a new one has none.
  if (session.previewWatcher && startFresh) session.previewWatcher = createPreviewWatcher({ quietMs: 0 });

  if (sessionOptions?.forkFrom) {
    log.info(`[fork-spawn] tempId=${sessionId} forkFrom=${sessionOptions.forkFrom} folder=${projectFolder} knownFiles=${knownJsonlFiles.size}`);
  }

  return { ok: true, reattached: false, mcpActive: !!mcpServer };
});

// --- IPC: terminal-input (fire-and-forget) ---
ipcMain.on('terminal-input', (_event, sessionId, data) => {
  const session = activeSessions.get(sessionId);
  if (session && !session.exited) {
    session.pty.write(data);
  }
});

// --- IPC: terminal-resize (fire-and-forget) ---
ipcMain.on('terminal-resize', (_event, sessionId, cols, rows) => {
  const session = activeSessions.get(sessionId);
  if (session && !session.exited) {
    // For plain terminals, suppress buffering during resize to avoid
    // accumulating prompt redraws that pollute reattach replay
    if (session.isPlainTerminal) session.pty.setSuppressBuffer(true);

    session.pty.resize(cols, rows);

    if (session.isPlainTerminal) {
      setTimeout(() => session.pty.setSuppressBuffer(false), 200);
    }

    // First resize: nudge to force TUI redraw on reattach (skip for plain terminals — causes duplicate prompts)
    if (session.firstResize && !session.isPlainTerminal) {
      session.firstResize = false;
      setTimeout(() => {
        try {
          session.pty.resize(cols + 1, rows);
          setTimeout(() => {
            try { session.pty.resize(cols, rows); } catch {}
          }, 50);
        } catch {}
      }, 50);
    }
  }
});

// --- IPC: close-terminal ---
ipcMain.on('close-terminal', (_event, sessionId) => {
  const session = activeSessions.get(sessionId);
  if (session) {
    session.rendererAttached = false;
    if (session.exited) {
      activeSessions.delete(sessionId);
    }
  }
});

// --- Plain-terminal activity: working, or waiting at the prompt? ---

/** One place to tell the renderer a terminal started or stopped working. */
function sendTerminalBusy(session, sessionId, busy) {
  session._cliBusy = busy;
  log.debug(`[terminal-activity] session=${sessionId} → ${busy ? 'BUSY' : 'IDLE'} ${JSON.stringify(session.activity.state())}`);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('cli-busy-state', sessionId, busy);
  }
}

// One sweep for every tracked terminal rather than a timer each. Reading
// `pty.process` costs ~18us, and only a shell that sends no prompt marks is
// read at all, so 50 terminals stay well under a millisecond per sweep.
const TERMINAL_ACTIVITY_INTERVAL_MS = 500;
let terminalActivityTimer = null;

function sweepTerminalActivity() {
  let tracked = 0;
  for (const [sessionId, session] of activeSessions) {
    if (!session.activity || session.exited) continue;
    tracked++;
    let busy = null;
    if (session.activity.needsPoll()) {
      // A PTY that has just exited throws here rather than returning a name.
      let name = null;
      try { name = session.pty.process; } catch {}
      busy = session.activity.feedProcess(name);
    }
    // Ticked either way: a silent command crosses the busy threshold with no
    // output to settle on.
    if (busy === null) busy = session.activity.tick();
    if (busy !== null) sendTerminalBusy(session, sessionId, busy);
  }
  if (tracked === 0) {
    clearInterval(terminalActivityTimer);
    terminalActivityTimer = null;
  }
}

/** Started when the first terminal appears, stopped when the last one goes. */
function startTerminalActivitySweep() {
  if (terminalActivityTimer) return;
  terminalActivityTimer = setInterval(sweepTerminalActivity, TERMINAL_ACTIVITY_INTERVAL_MS);
  terminalActivityTimer.unref?.();
}

// Session transitions → session-transitions.js
const sessionTransitions = require('./session-transitions');
sessionTransitions.init({
  PROJECTS_DIR, activeSessions, getMainWindow: () => mainWindow, log, copySessionAssignment,
  archiveSession: (id) => setArchived(id, 1),
  // Re-keying has to reach the daemon as well: it keys sessions and their output
  // frames by the same id.
  rekeyMcpServer: (oldId, newId) => {
    rekeyMcpServer(oldId, newId);
    const rekeyed = ptyClient.rekey(oldId, newId);
    // The pty handle tags input, resize and kill with its id; the daemon only
    // knows the new one now. The rekey request is already on the socket, so
    // input sent under the new id reaches the daemon after it.
    const moved = activeSessions.get(newId);
    if (moved?.pty) moved.pty = ptyClient.handle(newId);
    rekeyed.then(() => {
      // Persist what the transition changed, so a later app run adopts the
      // session with an up-to-date view and can still spot the next transition.
      const session = activeSessions.get(newId);
      if (session) {
        ptyClient.setState(newId, {
          knownJsonlFiles: [...session.knownJsonlFiles],
          sessionSlug: session.sessionSlug || null,
          realSessionId: session.realSessionId || null,
        });
      }
    }).catch((err) => log.error(`[ptyd] rekey failed: ${err.message}`));
  },
});
const { detectSessionTransitions } = sessionTransitions;

// --- fs.watch on projects directory ---
let projectsWatcher = null;

function startProjectsWatcher() {
  if (!fs.existsSync(PROJECTS_DIR)) return;
  if (!harnessEnabled(DEFAULT_HARNESS)) return;

  const pendingFolders = new Set();
  let debounceTimer = null;

  function flushChanges() {
    debounceTimer = null;
    const folders = new Set(pendingFolders);
    pendingFolders.clear();

    // Claim a fork's transcript before indexing it, so the renderer learns the
    // real id in the same beat the row appears. A Claude fork mints its own id
    // (--fork-session ignores --session-id), so it needs this exactly as codex
    // sessions do.
    if (hasPendingLaunches()) {
      const candidates = [];
      for (const folder of folders) {
        try { candidates.push(...claudeHarness.listTranscripts(path.join(PROJECTS_DIR, folder))); } catch {}
      }
      resolvePendingLaunches(candidates);
    }

    let changed = false;
    for (const folder of folders) {
      const folderPath = path.join(PROJECTS_DIR, folder);
      if (fs.existsSync(folderPath)) {
        detectSessionTransitions(folder);
        refreshFolder(folder);
      } else refreshFolder(folder);
      changed = true;
    }

    if (changed) {
      // A transcript folder moved: sessions only, not the projects themselves.
      notifyRendererProjectsChanged('sessions');
    }
  }

  try {
    projectsWatcher = fs.watch(PROJECTS_DIR, { recursive: true }, (_eventType, filename) => {
      if (!filename) return;

      // filename is relative, e.g. "folder-name/sessions-index.json" or "folder-name/abc.jsonl"
      const parts = filename.split(path.sep);
      const folder = parts[0];
      if (!folder || folder === '.git') return;

      // Only care about .jsonl changes or top-level folder add/remove
      const basename = parts[parts.length - 1];
      if (parts.length === 1) {
        pendingFolders.add(folder);
      } else if (basename.endsWith('.jsonl')) {
        pendingFolders.add(folder);
      } else {
        return;
      }

      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(flushChanges, 500);
    });

    projectsWatcher.on('error', (err) => {
      console.error('Projects watcher error:', err);
    });
  } catch (err) {
    console.error('Failed to start projects watcher:', err);
  }
}

/**
 * Adopt a just-written transcript as the real identity of a pending session.
 *
 * A harness that cannot be told its session id up front (codex) is launched
 * under a temporary uuid. When its transcript appears, the session is re-keyed
 * onto the real id — everything downstream (terminal data, exit, the renderer's
 * sidebar row) follows session.realSessionId, exactly as fork detection does.
 */
function resolvePendingLaunches(candidatePaths) {
  for (const [tempId, session] of [...activeSessions]) {
    if (session.exited || !session.pendingLaunch || session.realSessionId) continue;
    const harness = getHarness(session.runtime);
    if (!harness.matchesLaunch) continue;

    for (const filePath of candidatePaths) {
      const signals = harness.readLaunchSignals(filePath);
      if (!harness.matchesLaunch(signals, session.pendingLaunch)) continue;
      // Another live session already owns this transcript.
      if (activeSessions.has(signals.sessionId)) continue;

      const realId = signals.sessionId;
      log.info(`[launch-detect] ${tempId} → ${realId} (originator=${signals.originator || 'none'})`);
      session.realSessionId = realId;
      session.pendingLaunch = null;
      activeSessions.delete(tempId);
      activeSessions.set(realId, session);
      // The daemon keeps the session under its launch id (its pty handle and
      // output frames use that id); remember the real one for the next app run.
      ptyClient.setState(tempId, { realSessionId: realId, pendingLaunch: null });
      if (session.projectId) {
        try {
          moveSessionAssignment(tempId, realId);
          rekeyPlanLinks(tempId, realId);
        } catch (err) { log.error('[projects] assignment move failed', err); }
      }
      try { dbModule.rekeyScheduleSession(tempId, realId); } catch (err) { log.error('[schedule] rekey failed', err); }
      try { rekeySessionLinks(tempId, realId); } catch (err) { log.error('[session-links] rekey failed', err); }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('session-detected', tempId, realId);
      }
      break;
    }
  }
}

/**
 * Look through every folder a pending session could have landed in.
 *
 * Only the folders that changed since the launch are worth reading, which in
 * practice is today's date directory.
 */
function sweepPendingLaunches() {
  const roots = new Map(); // harness → earliest spawn time still waiting
  for (const session of activeSessions.values()) {
    if (session.exited || !session.pendingLaunch || session.realSessionId) continue;
    const h = getHarness(session.runtime);
    if (!h.matchesLaunch) continue;
    const at = session.pendingLaunch.spawnedAt;
    roots.set(h, Math.min(roots.get(h) ?? at, at));
  }

  for (const [h, since] of roots) {
    const candidates = [];
    // Claude's folders live under the injected PROJECTS_DIR, not its own root.
    const dirs = h.folderPrefix
      ? h.listFolders().map(f => h.folderPath(f.slice(h.folderPrefix.length)))
      : h.listFolders().map(f => path.join(PROJECTS_DIR, f));
    for (const dir of dirs) {
      for (const filePath of h.listTranscripts(dir)) {
        try {
          if (fs.statSync(filePath).mtimeMs >= since - 60000) candidates.push(filePath);
        } catch {}
      }
    }
    resolvePendingLaunches(candidates);
  }
}

/** Is any session still waiting for its transcript to appear? */
function hasPendingLaunches() {
  for (const session of activeSessions.values()) {
    if (!session.exited && session.pendingLaunch && !session.realSessionId) return true;
  }
  return false;
}

// --- fs.watch on each non-Claude harness's sessions directory ---
//
// Separate from startProjectsWatcher because the path shape is different: a
// Claude event names <project-folder>/<file>, a codex event names
// <YYYY>/<MM>/<DD>/<file>. Both end up calling refreshFolder with a folder key.
const harnessWatchers = [];

function resolveHarnessFolderPath(folder) {
  const h = getHarnessForFolder(folder);
  return h.folderPath(h.folderPrefix ? folder.slice(h.folderPrefix.length) : folder);
}

function stopHarnessWatchers() {
  while (harnessWatchers.length) {
    try { harnessWatchers.pop().close(); } catch {}
  }
}

function startHarnessWatchers() {
  for (const h of availableHarnesses()) {
    if (!h.folderPrefix) continue; // Claude's root is startProjectsWatcher's job
    if (!harnessEnabled(h.id)) continue;
    const root = h.sessionsRoot();
    if (!fs.existsSync(root)) continue;

    const pendingFolders = new Set();
    let debounceTimer = null;

    function flush() {
      debounceTimer = null;
      const folders = new Set(pendingFolders);
      pendingFolders.clear();

      // Claim transcripts before indexing them, so the renderer learns the real
      // session id in the same beat the row appears.
      if (hasPendingLaunches()) {
        const candidates = [];
        for (const folder of folders) {
          try { candidates.push(...h.listTranscripts(resolveHarnessFolderPath(folder))); } catch {}
        }
        resolvePendingLaunches(candidates);
      }

      for (const folder of folders) {
        try { refreshFolder(folder); } catch (err) { log.error('[harness-watch]', folder, err.message); }
      }
      const titlesChanged = refreshHarnessTitles(h);
      if (folders.size || titlesChanged) notifyRendererProjectsChanged('sessions');
    }

    try {
      const watcher = fs.watch(root, { recursive: true }, (_eventType, filename) => {
        if (!filename) return;
        const parts = filename.split(path.sep);
        // Transcripts sit at <YYYY>/<MM>/<DD>/<file>; anything shallower is a
        // directory being created, which the next file event will cover.
        if (parts.length < 4 || !parts[parts.length - 1].endsWith('.jsonl')) return;
        pendingFolders.add(h.folderPrefix + parts.slice(0, 3).join('/'));
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(flush, 500);
      });
      watcher.on('error', (err) => log.error(`[harness-watch] ${h.id}:`, err.message));
      harnessWatchers.push(watcher);
      log.info(`[harness-watch] watching ${h.id} at ${root}`);
    } catch (err) {
      log.error(`[harness-watch] failed to watch ${h.id}:`, err.message);
    }

    // Codex names live next to sessions/, not underneath it, so the recursive
    // transcript watcher above can never observe an auto-title or `/rename`.
    // Watch the containing directory so atomic replacement of the index is
    // handled as well as ordinary appends.
    if (h.titleIndexPath && h.readSessionTitles) {
      const indexPath = h.titleIndexPath();
      const indexDir = path.dirname(indexPath);
      const indexName = path.basename(indexPath);
      let titleTimer = null;
      try {
        const titleWatcher = fs.watch(indexDir, (_eventType, filename) => {
          if (filename && String(filename) !== indexName) return;
          if (titleTimer) clearTimeout(titleTimer);
          titleTimer = setTimeout(() => {
            titleTimer = null;
            if (refreshHarnessTitles(h)) notifyRendererProjectsChanged('sessions');
          }, 300);
        });
        titleWatcher.on('error', (err) => log.error(`[harness-title-watch] ${h.id}:`, err.message));
        harnessWatchers.push(titleWatcher);
        log.info(`[harness-title-watch] watching ${h.id} at ${indexPath}`);
      } catch (err) {
        log.error(`[harness-title-watch] failed to watch ${h.id}:`, err.message);
      }
    }
  }
}

// --- IPC: app version ---
ipcMain.handle('get-app-version', () => app.getVersion());

// --- IPC: auto-updater ---
ipcMain.handle('updater-check', () => {
  if (!autoUpdater) return { available: false, dev: true };
  return autoUpdater.checkForUpdates();
});
ipcMain.handle('updater-download', () => {
  if (!autoUpdater) return;
  return autoUpdater.downloadUpdate();
});
ipcMain.handle('updater-install', () => {
  if (!autoUpdater) return;
  autoUpdater.quitAndInstall();
});

// --- App lifecycle ---
// Prevent a second Electron instance from killing active PTY sessions.
// This happens when the user replaces the AppImage while Switchboard is running:
// the OS spawns the new binary, which would otherwise initialise a second process
// and leave the first one's node-pty sessions orphaned or killed.
// requestSingleInstanceLock ensures only one instance runs at a time. The second
// launch quits immediately; the first brings its window to the front.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // Focus the existing window when a second launch is attempted.
  app.on('second-instance', () => {
    if (mainWindow && !process.env.SWITCHBOARD_OPEN_IN_BACKGROUND) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });


// --- Scheduled task ticker ---
// Main owns the clock: a renderer timer is throttled while the window is
// hidden, and a schedule has to fire at the minute it names. Each fire is one
// 'schedule-due' event; the renderer launches the session, because the
// terminal lives there. A schedule whose last session is still working is
// skipped by projects.dueSchedules.
let scheduleTickerStop = null;
// "Still working" is the CLI being busy, not the PTY being open: an
// interactive session sits at its prompt until someone closes it, and that
// must not stop the next run.
function isSessionBusy(sessionId) {
  const session = activeSessions.get(sessionId);
  return !!session && !session.exited && !!session._cliBusy;
}
function fireSchedules(ids, reason) {
  if (!ids.length || !mainWindow || mainWindow.isDestroyed()) return;
  for (const id of ids) {
    const launch = projects.resolveScheduleLaunch(id);
    if (launch.error) { log.warn(`[schedule] ${id}: ${launch.error}`); continue; }
    log.info(`[schedule] ${reason}: ${launch.schedule.name}`);
    mainWindow.webContents.send('schedule-due', launch);
  }
}
function startScheduleTicker() {
  if (scheduleTickerStop) return;
  let interval = null;
  const tick = () => {
    try { fireSchedules(projects.dueSchedules(new Date(), isSessionBusy), 'due'); } catch (err) {
      log.error('[schedule] tick failed', err);
    }
  };
  // Align to the minute so a 9:00 schedule fires at 9:00:00, not 9:00:37.
  const first = setTimeout(() => { tick(); interval = setInterval(tick, 60 * 1000); }, (60 - new Date().getSeconds()) * 1000);
  // Catch-up runs, for schedules that asked for it, once the renderer has had
  // time to load. Missed while the app was closed means missed since the last
  // run (projects.missedSchedules).
  const catchUp = setTimeout(() => {
    try { fireSchedules(projects.missedSchedules(new Date(), isSessionBusy), 'catch-up'); } catch (err) {
      log.error('[schedule] catch-up failed', err);
    }
  }, 20 * 1000);
  scheduleTickerStop = () => { clearTimeout(first); clearTimeout(catchUp); if (interval) clearInterval(interval); scheduleTickerStop = null; };
}

  app.whenReady().then(async () => {
    protocol.handle(PREVIEW_SCHEME, handlePreviewAssetRequest);
    protocol.handle(GITHUB_ASSET_SCHEME, createGithubAssetHandler(() => githubTracker.ghToken()));
    buildMenu();

    // Dev runs (electron .) register the Electron binary; only the packaged app
    // claims the scheme so a dev instance doesn't steal it from the installed one.
    if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME);
    try { ensureLaunchToken(app.getPath('userData')); } catch (err) { log.error(`[launch] token: ${err.message}`); }

    // Reach the pty daemon before showing a window: any session still running
    // from a previous app run has to be adopted first, or the sidebar would show
    // it as stopped and a click would try to spawn a second process for it.
    try {
      let hello = await ptyClient.connect();
      log.info(`[ptyd] connected (pid ${hello.pid}, protocol v${hello.version})`);
      if (hello.binaryReplaced) hello = await replaceOutdatedDaemon(hello);
      await adoptDaemonSessions();
    } catch (err) {
      log.error(`[ptyd] unavailable: ${err.message}`);
    }

    initializeHiddenProjectTimestamps();
    createWindow();
    windowStartupDone = true;
    startProjectsWatcher();
    startHarnessWatchers();
    // Retry legacy imports each launch; successful files are remembered in
    // the DB, including deleted tasks. Missing folders can be picked up later.
    // Then tick once a minute and launch due tasks through the renderer.
    try {
      const imported = projects.importLegacySchedules(scanSchedules(log));
      if (imported) log.info(`[schedule] Imported ${imported} schedule file(s) as folder schedules`);
    } catch (err) { log.error('[schedule] legacy import failed', err); }
    startScheduleTicker();
    startNotionTodoPoll();
    accessWatch.start();

    // Re-index search if FTS table was recreated (e.g. tokenizer config change)
    if (searchFtsRecreated) populateCacheViaWorker();

    // Check for updates after launch
    if (autoUpdater) {
      setTimeout(() => autoUpdater.checkForUpdates().catch(e => log.error('[updater] check failed:', e?.message || String(e))), 5000);
      // Re-check every 4 hours for long-running sessions
      setInterval(() => autoUpdater.checkForUpdates().catch(e => log.error('[updater] check failed:', e?.message || String(e))), 4 * 60 * 60 * 1000);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }); // end app.whenReady
} // end gotSingleInstanceLock else-branch

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  // The renderer persists raw-terminal descriptors and scrollback during its
  // unload. Do not report a session ending during shutdown as a user-initiated
  // terminal exit, or that renderer cleanup would delete the descriptors.
  appIsQuitting = true;
  // Shut down all MCP servers
  shutdownAllMcp();
  previewMcp.stop();
  accessWatch.stop();
  accessPanel.destroy();
  taskManager.shutdown();

  // Close filesystem watcher
  if (projectsWatcher) {
    projectsWatcher.close();
    projectsWatcher = null;
  }

  // PTY processes stay up: they belong to the daemon, and surviving a quit is
  // the point. Stopping a session is an explicit user action (the stop button),
  // never a side effect of closing the app.
  const live = [...activeSessions.values()].filter(s => !s.exited).length;
  if (live > 0) log.info(`[ptyd] leaving ${live} session(s) running in the daemon`);
});

// Close SQLite after all windows are closed to avoid "connection is not open" errors
app.on('will-quit', () => {
  closeDb();
});
