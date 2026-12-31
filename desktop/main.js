// QAP PRF para computador (Linux e Chromebook com Linux).
// O site inteiro roda dentro do app, a partir da pasta www, num endereço próprio (app://qap)
// para o banco de dados do navegador (IndexedDB) e a sincronização com a conta funcionarem.
const { app, BrowserWindow, protocol, net, Notification, shell, Tray, Menu, ipcMain, nativeImage, screen, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const atualizador = require('./atualizador');

const WWW = path.join(__dirname, 'www');
const ICONE = path.join(__dirname, 'build', 'icon.png');
const INICIO = 'app://qap/index.html';
const oculto = process.argv.includes('--hidden');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null, tray = null, saindo = false;
let timers = [];
let lista = [];
const arqLembretes = () => path.join(app.getPath('userData'), 'lembretes.json');

function mostrar(hash) {
  if (!win) criarJanela(false);
  if (win.isMinimized()) win.restore();
  win.show(); win.focus(); encaixarLogo();
  if (hash) win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
}

function criarJanela(escondida) {
  const wa = screen.getPrimaryDisplay().workArea;
  const cheia = wa.width < 1100 || wa.height > wa.width; // tela pequena ou em pé
  const W = cheia ? wa.width : Math.min(1280, wa.width), H = cheia ? wa.height : Math.min(860, wa.height);
  win = new BrowserWindow({
    width: W, height: H, x: wa.x + Math.round((wa.width - W) / 2), y: wa.y + Math.round((wa.height - H) / 2),
    minWidth: 320, minHeight: 400,
    title: 'QAP PRF', icon: ICONE, backgroundColor: '#0E2A4D',
    autoHideMenuBar: true, show: !escondida,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: true },
  });
  win.setMenuBarVisibility(false);
  // telas pequenas ou em pé (Chromebook virado): ocupa a tela toda
  if (!escondida && cheia) win.maximize();
  win.loadURL(INICIO);
  // links externos (Estratégia, YouTube, Planalto) abrem no navegador
  win.webContents.setWindowOpenHandler(({ url }) => {
    // botão "Baixar" da versão nova: o app mesmo baixa e instala (se não der, abre no navegador)
    if (ehAtualizacao(url)) { atualizador.verificar(true).then(ok => { if (ok === false) shell.openExternal(url); }); return { action: 'deny' }; }
    if (!url.startsWith('app://') && !url.startsWith('blob:')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); shell.openExternal(url); } });
  // atalhos que o menu escondido não dá: zoom, recarregar e tela cheia
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    const wc = win.webContents;
    if (i.control && (i.key === '=' || i.key === '+')) { wc.setZoomLevel(wc.getZoomLevel() + 0.5); e.preventDefault(); }
    else if (i.control && i.key === '-') { wc.setZoomLevel(wc.getZoomLevel() - 0.5); e.preventDefault(); }
    else if (i.control && i.key === '0') { wc.setZoomLevel(0); e.preventDefault(); }
    else if (i.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    else if (i.key === 'F5' || (i.control && i.key.toLowerCase() === 'r')) { wc.reload(); e.preventDefault(); }
  });
  // com lembretes ligados, fechar só esconde: o app continua avisando a hora de estudar
  win.on('close', e => {
    if (!saindo && lista.length) {
      e.preventDefault();
      win.webContents.executeJavaScript('window.__qapSync && window.__qapSync()').catch(() => {});
      win.hide();
      if (!tray) avisoUmaVez();
    }
  });
  // tela parada ou que caiu: oferece recarregar, sem precisar fechar o app
  let avisando = false;
  win.on('unresponsive', async () => {
    if (avisando || !win) return; avisando = true;
    const { response } = await dialog.showMessageBox(win, { type: 'warning', title: 'QAP PRF', message: 'O app parou de responder.', detail: 'Recarregar a tela resolve. O que você já marcou e respondeu está salvo.', buttons: ['Recarregar', 'Esperar'], defaultId: 0, cancelId: 1 });
    avisando = false;
    if (response === 0 && win) { win.webContents.forcefullyCrashRenderer(); win.webContents.reload(); }
  });
  let quedas = 0;
  win.webContents.on('render-process-gone', (e, d) => { if (avisando || d.reason === 'clean-exit' || !win || ++quedas > 3) return; setTimeout(() => { if (win) win.webContents.reload(); }, 300); });
  win.on('closed', () => { win = null; });
}

function ehAtualizacao(url) {
  return /github\.com\/YuryAle\/qap-prf-app\/releases/i.test(url) || /\.(deb|AppImage)(\?|$)/i.test(url);
}

// Chromebook girado (vertical/horizontal) ou monitor trocado: traz a janela de volta para dentro da tela
function encaixar() {
  if (!win || win.isDestroyed() || win.isFullScreen() || !win.isVisible()) return;
  const d = screen.getDisplayMatching(win.getBounds()) || screen.getPrimaryDisplay();
  const wa = d.workArea; const b = win.getBounds();
  const foraDaTela = b.x < wa.x - 8 || b.y < wa.y - 8 || b.x + b.width > wa.x + wa.width + 8 || b.y + b.height > wa.y + wa.height + 8;
  if (win.isMaximized()) { win.unmaximize(); win.maximize(); return; }
  if (foraDaTela || wa.height > wa.width) {
    if (wa.width < 1100 || wa.height > wa.width) { win.setBounds(wa); win.maximize(); }
    else win.setBounds({ x: wa.x + Math.max(0, Math.round((wa.width - Math.min(b.width, wa.width)) / 2)), y: wa.y, width: Math.min(b.width, wa.width), height: Math.min(b.height, wa.height) });
  }
}
let tEncaixe = null;
const encaixarLogo = () => { clearTimeout(tEncaixe); tEncaixe = setTimeout(encaixar, 250); setTimeout(encaixar, 1200); };

function avisoUmaVez() {
  const marca = path.join(app.getPath('userData'), 'aviso-fundo');
  if (fs.existsSync(marca)) return;
  fs.writeFileSync(marca, '1');
  new Notification({ title: 'QAP PRF continua aberto', body: 'Para avisar a hora de estudar. Abra pelo ícone do QAP PRF quando quiser.', icon: ICONE }).show();
}

function criarBandeja() {
  try {
    tray = new Tray(nativeImage.createFromPath(ICONE).resize({ width: 22, height: 22 }));
    tray.setToolTip('QAP PRF');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Abrir o QAP PRF', click: () => mostrar() },
      { label: 'Hoje', click: () => mostrar('#/hoje') },
      { type: 'separator' },
      { label: 'Sair', click: () => { saindo = true; app.quit(); } },
    ]));
    tray.on('click', () => mostrar());
  } catch (e) { tray = null; }
}

// ---------------------------------------------------------------- lembretes
function notificar(item) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: item.title || 'QAP PRF', body: item.body || '', icon: ICONE });
  n.on('click', () => mostrar(item.url || '#/hoje'));
  n.show();
}
function agendar(json) {
  timers.forEach(clearTimeout); timers = [];
  try { lista = JSON.parse(json || '[]'); } catch (e) { lista = []; }
  if (!Array.isArray(lista)) lista = [];
  const agora = Date.now();
  lista = lista.filter(x => x && x.at > agora);
  for (const item of lista) {
    const ms = item.at - agora;
    if (ms < 2147483647) timers.push(setTimeout(() => { notificar(item); lista = lista.filter(x => x !== item); }, ms));
  }
  autostart(lista.length > 0);
  if (lista.length && !tray && app.isReady()) criarBandeja();
}
// inicia junto com o computador (escondido) enquanto houver lembretes ligados
function autostart(ligar) {
  if (process.platform !== 'linux') { try { app.setLoginItemSettings({ openAtLogin: ligar, args: ['--hidden'] }); } catch (e) {} return; }
  const dir = path.join(os.homedir(), '.config', 'autostart');
  const arq = path.join(dir, 'qap-prf.desktop');
  try {
    if (!ligar) { if (fs.existsSync(arq)) fs.unlinkSync(arq); return; }
    const exe = process.env.APPIMAGE || process.execPath;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(arq, `[Desktop Entry]\nType=Application\nName=QAP PRF\nComment=Lembretes de estudo\nExec="${exe}" --hidden\nIcon=qap-prf\nX-GNOME-Autostart-enabled=true\nNoDisplay=false\n`);
  } catch (e) { /* sem permissão: segue sem iniciar sozinho */ }
}

ipcMain.on('qap:lembretes', (e, json) => {
  try { fs.writeFileSync(arqLembretes(), json); } catch (err) {}
  agendar(json);
});
ipcMain.on('qap:versao', e => { e.returnValue = Number(String(app.getVersion()).split('.').pop()) || 0; });
ipcMain.on('qap:testar', (e, titulo, texto) => notificar({ title: titulo, body: texto, url: '#/config' }));

// ---------------------------------------------------------------- início
app.setName('QAP PRF');
if (process.platform === 'win32') app.setAppUserModelId('app.qapprf.desktop'); // notificações do Windows
app.on('second-instance', () => mostrar());
app.on('before-quit', () => { saindo = true; });
app.on('window-all-closed', () => { if (!lista.length) app.quit(); });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  protocol.handle('app', req => {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname);
    if (!p || p === '/') p = '/index.html';
    const arq = path.normalize(path.join(WWW, p));
    if (!arq.startsWith(WWW + path.sep)) return new Response('Não encontrado', { status: 404 });
    return net.fetch(pathToFileURL(arq).toString());
  });
  try { agendar(fs.readFileSync(arqLembretes(), 'utf8')); } catch (e) {}
  criarJanela(oculto);
  screen.on('display-metrics-changed', encaixarLogo);
  screen.on('display-added', encaixarLogo);
  screen.on('display-removed', encaixarLogo);
  if (lista.length || oculto) criarBandeja();
  atualizador.iniciar({ icone: ICONE, janela: () => win });
});
