const { app, BrowserWindow, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

app.setName('AI Photo Assistant');
app.setAppUserModelId('com.aiphoto.assistant');

const appRoot = app.getAppPath();
process.env.AIPA_APP_ROOT = appRoot;
process.env.DATA_DIR = path.join(app.getPath('userData'), 'data');
process.env.AIPA_SQLITE = 'node';
process.env.HOST = '127.0.0.1';

const logFile = path.join(app.getPath('userData'), 'desktop.log');
function log(message) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Logging must never prevent startup.
  }
}

let mainWindow = null;
let server = null;
let ctx = null;
let shuttingDown = false;
let startupFailed = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    void start();
  });
}

async function start() {
  try {
    const bundlePath = path.join(appRoot, 'dist', 'server.js');
    if (!fs.existsSync(bundlePath)) throw new Error(`服务端构建产物不存在: ${bundlePath}`);
    log(`starting appRoot=${appRoot} data=${process.env.DATA_DIR}`);
    const serverBundle = require(bundlePath);
    const started = await serverBundle.startServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: process.env.DATA_DIR,
    });
    server = started.server;
    ctx = started.ctx;
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    if (!port) throw new Error('本地服务未能获得端口');
    log(`server listening on ${port}`);
    console.log(`local server: http://127.0.0.1:${port}`);

    mainWindow = new BrowserWindow({
      width: 1440,
      height: 940,
      minWidth: 1120,
      minHeight: 700,
      show: false,
      backgroundColor: '#111316',
      title: 'AI 照片后期助手',
      icon: path.join(appRoot, 'build', 'icon.ico'),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    mainWindow.removeMenu();
    mainWindow.once('ready-to-show', () => mainWindow.show());
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    mainWindow.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(`http://127.0.0.1:${port}`)) {
        event.preventDefault();
        if (/^https?:/i.test(url)) void shell.openExternal(url);
      }
    });
    await mainWindow.loadURL(`http://127.0.0.1:${port}`);
    log('window loaded');
    console.log('window loaded');
  } catch (error) {
    startupFailed = true;
    log(`startup failed: ${error && error.stack ? error.stack : String(error)}`);
    dialog.showErrorBox(
      'AI 照片后期助手启动失败',
      `${error && error.message ? error.message : String(error)}\n\n日志: ${logFile}`,
    );
    app.quit();
  }
}

async function shutdown() {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
  if (ctx) {
    try {
      await ctx.close();
    } catch (error) {
      log(`shutdown error: ${error && error.message ? error.message : String(error)}`);
    }
    ctx = null;
  }
}

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', (event) => {
  if (shuttingDown || startupFailed) return;
  shuttingDown = true;
  event.preventDefault();
  log('shutting down');
  void shutdown().finally(() => app.exit(0));
});
