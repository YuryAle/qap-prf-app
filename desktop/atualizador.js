// Atualização automática do app de computador (Linux e Chromebook).
// Procura a versão nova nas publicações do GitHub (tags linux-vN), baixa o arquivo certo
// para este computador e instala sozinho:
//  - AppImage: troca o próprio arquivo .AppImage pelo novo;
//  - .deb: instala com "sudo" (no Chromebook não pede senha) ou, se precisar, com a janela de senha do sistema.
// Depois reinicia o app (na hora, se ele estiver escondido; senão pergunta).
const { app, net, Notification, dialog, shell } = require('electron');
const { execFile, spawn } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const path = require('path');
const fs = require('fs');
const os = require('os');

const REPO = 'YuryAle/qap-prf-app';
// repositório privado: a lista de versões vem do Supabase (tabela pública qap_versao) e o download abre no navegador
const SUPA_URL = 'https://vkydrrgbccecfugaozdo.supabase.co';
const SUPA_KEY = 'sb_publishable_qbE9YCfkTADTbFcM1IwbRg_pPyHtsBC';
let avisada = 0;
const INTERVALO = 6 * 60 * 60 * 1000; // procura de 6 em 6 horas
const PRIMEIRA = 30 * 1000;           // e 30 s depois de abrir

let ocupado = false;
let instalada = 0; // versão já instalada nesta sessão, esperando reiniciar
let ctx = { icone: null, janela: () => null };

const versaoAtual = () => Number(String(app.getVersion()).split('.').pop()) || 0;
const WIN = process.platform === 'win32';
const PLAT = WIN ? 'windows' : 'linux';
const tipo = () => (WIN ? (app.isPackaged ? 'nsis' : null) : process.env.APPIMAGE ? 'appimage' : (fs.existsSync('/usr/bin/dpkg') && process.execPath.startsWith('/opt/') ? 'deb' : null));
const nomeArq = t => {
  if (t === 'nsis') return /QAP-PRF-Setup-[\d.]+\.exe$/;
  const a = process.arch === 'arm64' ? 'arm64' : (t === 'deb' ? 'amd64' : 'x86_64');
  return new RegExp(`-${a}\\.${t === 'deb' ? 'deb' : 'AppImage'}$`);
};

function avisar(titulo, texto) {
  try { if (Notification.isSupported()) new Notification({ title: titulo, body: texto, icon: ctx.icone }).show(); } catch (e) {}
}

function rodar(cmd, args) {
  return new Promise(ok => execFile(cmd, args, { timeout: 10 * 60 * 1000 }, (err, so, se) => ok({ ok: !err, msg: String(se || (err && err.message) || '') })));
}

async function procurarNova() {
  const r = await net.fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'QAP-PRF-desktop' },
  });
  if (r.status === 404 || r.status === 403 || r.status === 401) return procurarNoSupabase(); // repositório privado
  if (!r.ok) throw new Error('GitHub respondeu ' + r.status);
  const lista = await r.json();
  let melhor = null;
  for (const rel of lista) {
    const m = new RegExp(`^${PLAT}-v(\\d+)$`).exec(rel.tag_name || '');
    if (!m || rel.draft || rel.prerelease) continue;
    const v = Number(m[1]);
    if (!melhor || v > melhor.v) melhor = { v, rel };
  }
  return melhor;
}

async function procurarNoSupabase() {
  const r = await net.fetch(`${SUPA_URL}/rest/v1/qap_versao?plataforma=eq.${PLAT}&select=versao,nome,url`, { headers: { apikey: SUPA_KEY } });
  if (!r.ok) throw new Error('servidor respondeu ' + r.status);
  const [v] = await r.json();
  return v ? { v: v.versao, rel: null, url: v.url, nome: v.nome } : null;
}

async function baixar(asset) {
  const destino = path.join(os.tmpdir(), `qap-prf-atualizacao-${process.pid}-${asset.name}`);
  const r = await net.fetch(asset.browser_download_url);
  if (!r.ok || !r.body) throw new Error('download falhou (' + r.status + ')');
  await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(destino));
  const tam = fs.statSync(destino).size;
  if (asset.size && tam !== asset.size) { fs.rmSync(destino, { force: true }); throw new Error('arquivo baixado incompleto'); }
  return destino;
}

async function instalarDeb(arq) {
  // Chromebook (Linux do ChromeOS): sudo sem senha. Outros Linux: janela de senha do sistema (pkexec).
  let r = await rodar('sudo', ['-n', 'apt-get', 'install', '-y', '--allow-downgrades', arq]);
  if (!r.ok) r = await rodar('sudo', ['-n', 'dpkg', '-i', arq]);
  if (!r.ok && fs.existsSync('/usr/bin/pkexec')) r = await rodar('pkexec', ['dpkg', '-i', arq]);
  return r;
}

async function instalarAppImage(arq) {
  const atual = process.env.APPIMAGE;
  const novo = atual + '.novo';
  fs.copyFileSync(arq, novo);
  fs.chmodSync(novo, 0o755);
  fs.renameSync(novo, atual); // troca de uma vez: o app aberto continua funcionando até reiniciar
  return { ok: true };
}

// Windows: roda o instalador novo em silêncio; ele fecha este app, instala por cima e abre de novo
function instalarNsis(arq) {
  try {
    spawn(arq, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.exit(0), 800);
    return { ok: true };
  } catch (e) { return { ok: false, msg: e.message }; }
}

function reiniciar() {
  const args = process.argv.slice(1).filter(a => a !== '--hidden');
  const w = ctx.janela();
  if (!w || !w.isVisible()) args.push('--hidden');
  // no AppImage o executável fica numa pasta temporária que some ao fechar: reabre pelo próprio .AppImage
  app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE, args } : { args });
  app.exit(0);
}

async function perguntarReiniciar(v) {
  const w = ctx.janela();
  if (!w || w.isDestroyed() || !w.isVisible()) { reiniciar(); return; } // escondido (só lembretes): reinicia na hora
  try { await w.webContents.executeJavaScript('window.__qapSync && window.__qapSync()'); } catch (e) {}
  const { response } = await dialog.showMessageBox(w, {
    type: 'info', title: 'QAP PRF atualizado',
    message: `A versão ${v} do QAP PRF foi instalada.`,
    detail: 'Reinicie o app para usar a versão nova. Seu progresso fica salvo.',
    buttons: ['Reiniciar agora', 'Depois'], defaultId: 0, cancelId: 1,
  });
  if (response === 0) reiniciar();
}

// manual = true quando a pessoa pediu (botão do app): avisa também quando não há nada novo ou dá erro.
async function verificar(manual = false) {
  if (ocupado) { if (manual) avisar('QAP PRF', 'Já estou atualizando o app.'); return; }
  const t = tipo();
  if (!t) return false; // instalado de outro jeito: quem chamou abre a página de download
  ocupado = true;
  try {
    const nova = await procurarNova();
    const atual = Math.max(versaoAtual(), instalada);
    if (!nova || nova.v <= atual) {
      if (instalada && manual) await perguntarReiniciar(instalada);
      else if (manual) avisar('QAP PRF', 'Você já está na versão mais recente.');
      return true;
    }
    if (!nova.rel) {
      // sem acesso direto aos arquivos: avisa (uma vez por versão) e abre a página de download no navegador
      if (manual) return false; // quem chamou abre a página
      if (avisada !== nova.v) {
        avisada = nova.v;
        try {
          const n = new Notification({ title: 'Versão nova do QAP PRF', body: `${nova.nome || 'Versão ' + nova.v} disponível. Clique para baixar.`, icon: ctx.icone });
          n.on('click', () => shell.openExternal(nova.url));
          n.show();
        } catch (e) {}
      }
      return true;
    }
    const asset = (nova.rel.assets || []).find(a => nomeArq(t).test(a.name));
    if (!asset) { if (manual) avisar('QAP PRF', 'A versão nova ainda não tem arquivo para este computador.'); return true; }
    if (manual) avisar('QAP PRF', `Baixando a versão ${nova.v}…`);
    const arq = await baixar(asset);
    if (t === 'nsis') {
      const w = ctx.janela();
      if (w && !w.isDestroyed() && w.isVisible()) {
        try { await w.webContents.executeJavaScript('window.__qapSync && window.__qapSync()'); } catch (e) {}
        const { response } = await dialog.showMessageBox(w, { type: 'info', title: 'Atualização do QAP PRF', message: `A versão ${nova.v} do QAP PRF está pronta.`, detail: 'O app fecha por alguns segundos, instala e abre de novo. Seu progresso fica salvo.', buttons: ['Instalar agora', 'Depois'], defaultId: 0, cancelId: 1 });
        if (response !== 0) { instalada = 0; return true; }
      }
      const r = instalarNsis(arq);
      if (!r.ok && manual) avisar('QAP PRF', 'Não consegui instalar a versão nova sozinho. Baixe pelo GitHub.');
      return r.ok;
    }
    const r = t === 'deb' ? await instalarDeb(arq) : await instalarAppImage(arq);
    fs.rmSync(arq, { force: true });
    if (!r.ok) {
      console.error('[atualizador] não instalou:', r.msg);
      if (manual) avisar('QAP PRF', 'Não consegui instalar a versão nova sozinho. Baixe pelo GitHub.');
      return false;
    }
    instalada = nova.v;
    await perguntarReiniciar(nova.v);
    return true;
  } catch (e) {
    console.error('[atualizador]', e && e.message);
    if (manual) avisar('QAP PRF', 'Não consegui procurar a atualização agora (sem internet?).');
    return false;
  } finally {
    ocupado = false;
  }
}

function iniciar(opcoes) {
  ctx = { ...ctx, ...opcoes };
  if (!app.isPackaged) return; // rodando do código (npm start): não mexe em nada
  setTimeout(() => verificar(false), PRIMEIRA);
  setInterval(() => verificar(false), INTERVALO);
}

module.exports = { iniciar, verificar, versaoAtual };
