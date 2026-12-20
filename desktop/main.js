const { app, BrowserWindow, protocol, net, ipcMain, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// app.getVersion() devuelve la version de Electron cuando NO esta empaquetado.
// Leemos package.json directo para que dev y prod reporten lo mismo.
const APP_VERSION = require('./package.json').version;
const { initUpdater } = require('./updater');
const { buildMenu } = require('./menu');
const { resolveAppFilePath, isSafeExternalUrl } = require('./routes');

// www/ está al lado de main.js en dev; en resources/ cuando está empaquetado.
const WWW_DIR = app.isPackaged
  ? path.join(process.resourcesPath, 'www')
  : path.join(__dirname, '..', 'www');

// Host fijo. La ventana carga app://bundle/sistema/index.html y las rutas
// absolutas del frontend (/js/app/estado.js, /css/main.css) resuelven como
// app://bundle/js/app/estado.js — el pathname es la ruta bajo www/.
const APP_ORIGIN = 'app://bundle';

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
}]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [w] = BrowserWindow.getAllWindows();
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });

  app.whenReady().then(() => {
    ipcMain.on('app:getVersion', (e) => { e.returnValue = APP_VERSION; });

    protocol.handle('app', (request) => {
      const { pathname } = new URL(request.url);
      const filePath = resolveAppFilePath(WWW_DIR, pathname);
      if (!filePath) {
        return new Response('Not found', { status: 404 });
      }
      return net.fetch(pathToFileURL(filePath).toString());
    });

    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: path.join(__dirname, 'preload.js')
      }
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalUrl(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith(`${APP_ORIGIN}/`)) {
        e.preventDefault();
        if (isSafeExternalUrl(url)) shell.openExternal(url);
      }
    });
    win.once('ready-to-show', () => { win.maximize(); win.show(); });
    win.loadURL(`${APP_ORIGIN}/sistema/index.html`);
    buildMenu(win);
    initUpdater(win);

    win.webContents.on('did-fail-load', (_e, code, desc, url) => {
      console.error('did-fail-load', code, desc, url);
    });
  });

  app.on('window-all-closed', () => app.quit());
}
