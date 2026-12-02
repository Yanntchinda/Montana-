'use strict';

const path = require('node:path');
const { app, BrowserWindow, shell, session, safeStorage, ipcMain } = require('electron');
const fs = require('node:fs');
const { createAuth } = require('./auth.cjs');
const { fileURLToPath } = require('url');

const APP_ID = 'cm.grosoeuvre.pro';
const APP_NAME = 'GROS ŒUVRE PRO';

app.setName(APP_NAME);
app.setAppUserModelId(APP_ID);

// Évite d'ouvrir plusieurs instances sur les mêmes données locales.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();

let mainWindow = null;

function isTrustedLocalUrl(url) {
  try {
    return new URL(url).protocol === 'file:';
  } catch {
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: APP_NAME,
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b1f3a',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Autoriser uniquement une autre fenêtre de cette application locale, jamais une page arbitraire.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    try {
      const cible = new URL(url);
      if (cible.protocol === 'file:' && path.resolve(fileURLToPath(cible)) === path.resolve(__dirname, '..', 'index.html') && cible.searchParams.has('nouvelle-fenetre')) {
        return { action: 'allow', overrideBrowserWindowOptions: {
          title: APP_NAME, width: 1440, height: 920, minWidth: 1024, minHeight: 700,
          autoHideMenuBar: true, backgroundColor: '#0b1f3a',
          webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: !app.isPackaged, spellcheck: false }
        } };
      }
    } catch (_) {}
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => { if (!isTrustedLocalUrl(url)) event.preventDefault(); });
});

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (!mainWindow) mainWindow = BrowserWindow.getAllWindows()[0] || null;
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    let config = null;
    const customConfig = path.join(app.getPath('userData'), 'auth-config.json');
    try {
      // Une configuration personnelle n'est jamais ignorée si elle est invalide.
      const source = fs.existsSync(customConfig) ? customConfig : path.join(__dirname, 'auth-config.default.json');
      config = JSON.parse(fs.readFileSync(source, 'utf8'));
    } catch (_) {}
    const auth = createAuth({config, safeStorage, storePath: path.join(app.getPath('userData'), 'auth-session.bin'), onRevoked: message => BrowserWindow.getAllWindows().forEach(window => window.webContents.send('auth:closed', message))});
    const senderOk = event => { try { return path.resolve(fileURLToPath(event.senderFrame.url)) === path.resolve(__dirname, '..', 'index.html'); } catch (_) { return false; } };
    ipcMain.handle('auth:status', event => senderOk(event) ? auth.status() : {ok:false,error:'Accès refusé.'});
    ipcMain.handle('auth:login', (event, username, password) => senderOk(event) ? auth.login(username,password) : {ok:false,error:'Accès refusé.'});
    ipcMain.handle('auth:logout', async event => {
      if (!senderOk(event)) return {ok:false,error:'Accès refusé.'};
      const result = await auth.logout();
      if (result.ok) BrowserWindow.getAllWindows().forEach(window => { if (window.webContents !== event.sender) window.webContents.send('auth:closed'); });
      return result;
    });
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
