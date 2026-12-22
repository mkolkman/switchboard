/**
 * access-panel.js: a small panel right under a macOS or 1Password dialog,
 * saying which session asks and why (access-watch.js finds both, the window
 * names the session). It floats over every app, never takes the focus and
 * lets every click through: it only informs, the dialog decides.
 *
 * Where the dialog is comes from the window list (dialog-windows.js).
 */

const { BrowserWindow, screen } = require('electron');
const { findDialog } = require('./dialog-windows');
const path = require('path');

const PANEL_WIDTH = 520;
// A first guess per row; the page measures itself and reports its height.
const ROW_HEIGHT = 88;
// The header line above the rows.
const HEADER_HEIGHT = 22;
const PANEL_PAD = 12;
const MAX_HEIGHT = 420;
const GAP = 10;
const MAX_ROWS = 4;
// How long to look for the dialog after a request: it shows within a split second.
const FIND_MS = 3000;

/** Where the panel goes: centred just under the dialog, else above it, else at the top of the screen. */
function panelBounds(dialog, height, workArea) {
  if (!dialog) {
    return { x: Math.round(workArea.x + (workArea.width - PANEL_WIDTH) / 2), y: workArea.y + 40, width: PANEL_WIDTH, height };
  }
  const x = Math.round(dialog.x + dialog.width / 2 - PANEL_WIDTH / 2);
  const below = dialog.y + dialog.height + GAP;
  const y = below + height <= workArea.y + workArea.height ? below : Math.max(workArea.y, dialog.y - GAP - height);
  return {
    x: Math.min(Math.max(x, workArea.x), workArea.x + workArea.width - PANEL_WIDTH),
    y: Math.round(y), width: PANEL_WIDTH, height,
  };
}

function panelHeight(rows) {
  return PANEL_PAD * 2 + HEADER_HEIGHT + Math.min(rows, MAX_ROWS) * ROW_HEIGHT;
}

class AccessPanel {
  constructor({ log = console } = {}) {
    this.log = log;
    this.win = null;
    this.rows = [];
    this.placedFor = null; // the request the panel was last placed for
    this.dialog = null; // where that request's dialog is, or null
    this.workArea = null;
    this.height = panelHeight(1);
    this.ready = null;
  }

  window() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    this.win = new BrowserWindow({
      width: PANEL_WIDTH, height: panelHeight(1), show: false, frame: false, transparent: true,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true,
      webPreferences: { preload: path.join(__dirname, 'access-panel-preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    // Above other apps' windows, on every desktop and over a full-screen app.
    this.win.setAlwaysOnTop(true, 'floating');
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Nothing to click: a click lands on whatever is under it.
    this.win.setIgnoreMouseEvents(true);
    this.ready = this.win.loadFile(path.join(__dirname, 'public', 'access-panel.html')).catch(err => this.log.warn?.(`[access] panel: ${err.message}`));
    this.win.on('closed', () => { this.win = null; });
    return this.win;
  }

  /**
   * The rows the main window's banner shows, newest request first: { id,
   * sessionId, title, asks, command, count, kind }. None hides the panel.
   */
  async update(rows) {
    this.rows = (rows || []).slice(0, MAX_ROWS);
    if (!this.rows.length) {
      this.placedFor = null;
      if (this.win && !this.win.isDestroyed()) this.win.hide();
      return;
    }
    const win = this.window();
    await this.ready;
    if (win.isDestroyed()) return;
    win.webContents.send('access-panel-rows', this.rows);
    const latest = this.rows[0];
    if (this.placedFor !== latest.id) {
      this.placedFor = latest.id;
      const dialog = await findDialog(latest.kind === 'tcc' ? ['UserNotificationCenter'] : ['1Password', 'UserNotificationCenter'], FIND_MS);
      if (win.isDestroyed() || this.placedFor !== latest.id) return;
      const near = dialog ? { x: dialog.x + dialog.width / 2, y: dialog.y } : screen.getCursorScreenPoint();
      this.dialog = dialog;
      this.workArea = screen.getDisplayNearestPoint(near).workArea;
      this.place();
    }
    if (!win.isVisible()) win.showInactive();
  }

  /** The page's own height, once it has laid out its rows (wrapped text); the top stays under the dialog. */
  resize(height) {
    const h = Math.min(Math.max(Math.round(Number(height) || 0), 40), MAX_HEIGHT);
    if (h === this.height) return;
    this.height = h;
    this.place();
  }

  place() {
    if (!this.win || this.win.isDestroyed() || !this.workArea) return;
    this.win.setBounds(panelBounds(this.dialog, this.height, this.workArea));
  }

  destroy() {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

module.exports = { AccessPanel, panelBounds, panelHeight, PANEL_WIDTH };
