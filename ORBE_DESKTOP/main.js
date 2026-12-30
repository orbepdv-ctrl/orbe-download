// ORBE instalável: abre o sistema numa janela própria, imprime direto, abre gaveta e lê balança.
const { app, BrowserWindow, ipcMain, Menu, dialog } = require('electron');
const path = require('path');
const http = require('http');
const https = require('https');
const fs = require('fs');
const crypto = require('crypto');
const { listPrinters, printCurrent } = require('./hardware/impressora');
const { printRaw, preaquece } = require('./hardware/raw');
const { openDrawer } = require('./hardware/gaveta');
const { readScale } = require('./hardware/balanca');
let wa = null;

const PORTA = 47821; // porta local fixa: mantém os dados do sistema sempre no mesmo lugar
const WWW = path.join(__dirname, 'www');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const SITE_APP = 'https://orbepdv.pdvorbe.workers.dev/app/index.html'; // de onde o instalado busca a versão mais nova
let win = null, server = null;
// ---- atualização automática do sistema (index.html) + configurações simples ----
const pastaSis = () => path.join(app.getPath('userData'), 'sistema');
const arqCfg = () => path.join(app.getPath('userData'), 'orbe-config.json');
const lerCfg = () => { try { return JSON.parse(fs.readFileSync(arqCfg(), 'utf8')); } catch (e) { return {}; } };
const gravaCfg = o => { try { fs.writeFileSync(arqCfg(), JSON.stringify(Object.assign(lerCfg(), o))); } catch (e) {} };
const buildDe = txt => { const x = /ORBE_BUILD\s*=\s*(\d{9,})/.exec(txt || ''); return x ? +x[1] : 0; };
function indexAtual() { // cópia baixada (se existir e ainda bater) ou a que veio no instalador
  const baixado = path.join(pastaSis(), 'index.html');
  try {
    if (fs.existsSync(baixado)) {
      /* confere que ninguem mexeu no arquivo depois que ele foi aceito: a
         marca e o resumo dos bytes gravado na hora em que a assinatura bateu.
         Sem marca ou com marca diferente, o arquivo nao e usado. */
      const marca = path.join(pastaSis(), 'index.html.sig');
      const atual = crypto.createHash('sha256').update(fs.readFileSync(baixado)).digest('hex');
      if (fs.existsSync(marca) && fs.readFileSync(marca, 'utf8').trim() === atual) return baixado;
      try { fs.rmSync(baixado, { force: true }); fs.rmSync(marca, { force: true }); } catch (e) {}
    }
  } catch (e) {}
  return path.join(WWW, 'index.html');
}
function baixaBuf(url, ms, n) { // segue redirecionamentos (o Cloudflare troca /app/index.html por /app/)
  n = n || 0;
  return new Promise(ok => {
    try {
      const rq = https.get(url, { headers: { 'Cache-Control': 'no-cache' }, timeout: ms }, r => {
        if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location && n < 5) {
          r.resume();
          let prox; try { prox = new URL(r.headers.location, url).toString(); } catch (e) { return ok(null); }
          if (!/^https:/.test(prox)) return ok(null);
          return baixaBuf(prox, ms, n + 1).then(ok);
        }
        if (r.statusCode !== 200) { r.resume(); return ok(null); }
        const partes = []; r.on('data', d => partes.push(d)); r.on('end', () => ok(Buffer.concat(partes))); r.on('error', () => ok(null));
      });
      rq.on('timeout', () => { rq.destroy(); ok(null); }); rq.on('error', () => ok(null));
    } catch (e) { ok(null); }
  });
}
/* ===== Assinatura das atualizacoes =====================================
   O app baixa o proprio sistema e o motor do WhatsApp e os executa. Antes,
   as unicas conferencias eram de formato: tamanho minimo e duas palavras
   presentes no texto. Quem controlasse aquele endereco rodava o que quisesse
   na maquina de todo cliente, e o motor roda com poder total de Node.
   Agora cada arquivo viaja com um arquivo .sig do lado, assinado com a chave
   privada que mora so no segredo do GitHub. A chave publica abaixo so CONFERE
   assinatura, nao cria nenhuma: deixa-la aqui dentro e inofensivo e e
   justamente o ponto, porque ela precisa viajar dentro do instalador.
   Regra: na duvida, RECUSA. Atualizacao sem assinatura nao entra. */
const CHAVE_PUBLICA = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAQjue0pvhexvQ8YkRkQknCs0js1fkvqJOws1amGgYf24=
-----END PUBLIC KEY-----`;
function assinaturaOk(buf, ass) {
  try {
    if (!buf || !ass) return false;
    return crypto.verify(null, buf, crypto.createPublicKey(CHAVE_PUBLICA),
      Buffer.from(String(ass).trim(), 'base64'));
  } catch (e) { return false; }
}
/* baixa o arquivo e a assinatura dele, e so devolve se bater */
async function baixaAssinado(url, ms) {
  const buf = await baixaBuf(url + '?t=' + Date.now(), ms);
  if (!buf) return null;
  const sig = await baixaBuf(url + '.sig?t=' + Date.now(), ms);
  if (!sig) return { erro: 'o site nao tem a assinatura deste arquivo' };
  if (!assinaturaOk(buf, sig.toString('utf8'))) return { erro: 'a assinatura nao confere' };
  return { buf: buf, txt: buf.toString('utf8') };
}
const arqSt = () => path.join(pastaSis(), 'status.json');
const gravaSt = o => { try { fs.mkdirSync(pastaSis(), { recursive: true }); fs.writeFileSync(arqSt(), JSON.stringify(Object.assign({ em: new Date().toISOString() }, o))); } catch (e) {} };
const lerSt = () => { try { return JSON.parse(fs.readFileSync(arqSt(), 'utf8')); } catch (e) { return null; } };
async function atualizaSistema() {
  try {
    const r = await baixaAssinado(SITE_APP, 8000);
    if (!r) { gravaSt({ ok: false, motivo: 'sem resposta do site (internet fora ou endereço indisponível)' }); return false; }
    if (r.erro) { gravaSt({ ok: false, motivo: 'atualização recusada: ' + r.erro }); return false; }
    const novo = r.txt;
    if (novo.length < 300000 || !/<\/html>\s*$/i.test(novo) || !novo.includes('ORBE_VER')) { gravaSt({ ok: false, motivo: 'o arquivo recebido não é o sistema (' + novo.length + ' bytes)' }); return false; } // não é o sistema (erro/offline)
    let atual = ''; try { atual = fs.readFileSync(indexAtual(), 'utf8'); } catch (e) {}
    if (buildDe(novo) <= buildDe(atual)) { gravaSt({ ok: true, motivo: 'já está na versão mais nova', build: buildDe(atual) }); return false; } // só aceita se for mais novo
    fs.mkdirSync(pastaSis(), { recursive: true });
    const tmp = path.join(pastaSis(), 'index.tmp'); fs.writeFileSync(tmp, r.buf); fs.renameSync(tmp, path.join(pastaSis(), 'index.html'));
    fs.writeFileSync(path.join(pastaSis(), 'index.html.sig'), crypto.createHash('sha256').update(r.buf).digest('hex'));
    gravaSt({ ok: true, motivo: 'atualizado para a versão nova', build: buildDe(novo) });
    return true;
  } catch (e) { gravaSt({ ok: false, motivo: 'erro ao atualizar: ' + (e && e.message || e) }); return false; }
}
// se o instalador for mais novo que a cópia baixada, apaga a cópia velha
function limpaCopiaVelha() { try { const b = buildDe(fs.readFileSync(path.join(WWW, 'index.html'), 'utf8')), c = buildDe(fs.readFileSync(path.join(pastaSis(), 'index.html'), 'utf8')); if (c < b) fs.rmSync(path.join(pastaSis(), 'index.html'), { force: true }); } catch (e) {} }

// ---- o "motor" do WhatsApp também se atualiza sozinho (mesmo site, arquivo whatsapp.js) ----
const SITE_MOTOR = 'https://orbepdv.pdvorbe.workers.dev/app/whatsapp.js';
const motorDe = txt => { const x = /ORBE_MOTOR\s*=\s*(\d+)/.exec(txt || ''); return x ? +x[1] : 0; };
const motorBaixado = () => path.join(pastaSis(), 'whatsapp.js');
async function atualizaMotor() {
  try {
    const r = await baixaAssinado(SITE_MOTOR, 6000);
    if (!r || r.erro) return false;
    const novo = r.txt;
    if (novo.length < 3000 || !novo.includes('criaWhatsapp') || !novo.includes('module.exports')) return false;
    let atual = ''; try { atual = fs.readFileSync(fs.existsSync(motorBaixado()) ? motorBaixado() : path.join(__dirname, 'whatsapp.js'), 'utf8'); } catch (e) {}
    if (motorDe(novo) <= motorDe(atual)) return false;
    fs.mkdirSync(pastaSis(), { recursive: true });
    const tmp = path.join(pastaSis(), 'motor.tmp'); fs.writeFileSync(tmp, r.buf); fs.renameSync(tmp, motorBaixado());
    fs.writeFileSync(motorBaixado() + '.sig', crypto.createHash('sha256').update(r.buf).digest('hex'));
    return true;
  } catch (e) { return false; }
}
function carregaMotor() {
  const emb = path.join(__dirname, 'whatsapp.js');
  try {
    const f = motorBaixado();
    if (fs.existsSync(f)) {
      /* este arquivo vira codigo rodando com poder total. Qualquer processo da
         maquina que consiga escrever nele teria execucao no proximo inicio, por
         isso a marca e conferida aqui tambem, e nao so na hora de baixar. */
      const bruto = fs.readFileSync(f);
      const marca = f + '.sig';
      const atual = crypto.createHash('sha256').update(bruto).digest('hex');
      if (!fs.existsSync(marca) || fs.readFileSync(marca, 'utf8').trim() !== atual) {
        try { fs.rmSync(f, { force: true }); fs.rmSync(marca, { force: true }); } catch (e) {}
        return { fn: require('./whatsapp').criaWhatsapp, extra: false, ver: 0 };
      }
      const src = bruto.toString('utf8');
      if (motorDe(src) > motorDe(fs.readFileSync(emb, 'utf8')) && motorDe(src) > motorRuim()) {
        const Module = require('module'); const m = new Module(f, module);
        m.filename = emb; m.paths = Module._nodeModulePaths(__dirname); m._compile(src, emb);   // acha qrcode/pino do instalador
        if (m.exports && typeof m.exports.criaWhatsapp === 'function') return { fn: m.exports.criaWhatsapp, extra: true, ver: motorDe(src) };
      }
    }
  } catch (e) {}
  return { fn: require('./whatsapp').criaWhatsapp, extra: false, ver: 0 };   // se der qualquer problema, usa o que veio no instalador
}
const arqRuim = () => path.join(pastaSis(), 'motor-ruim.txt');
const motorRuim = () => { try { return +fs.readFileSync(arqRuim(), 'utf8') || 0; } catch (e) { return 0; } };

// entrega um arquivo do sistema (usado pelo servidor deste computador e pela rede da loja)
function entregaArquivo(req, res, caminho) {
  let p; try { p = decodeURIComponent(caminho || '/'); } catch (e) { res.writeHead(400); return res.end(); }
  if (p.endsWith('/')) p += 'index.html';
  let f = path.normalize(path.join(WWW, p));
  if (!f.startsWith(WWW)) { res.writeHead(403); return res.end(); }
  if (path.basename(f) === 'index.html' && path.dirname(f) === WWW) f = indexAtual();
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : d);
  });
}
// rede da loja (Fase 1): desligada por padrão; liga em Loja e Equipe > Aparelhos
let loja = null;
const lojaPronta = () => { if (!loja) loja = require('./loja').criaLoja({ pasta: app.getPath('userData'), servir: entregaArquivo }); return loja; };

function sobeServidor() {
  return new Promise((ok, erro) => {
    server = http.createServer((req, res) => {
      let p = decodeURIComponent((req.url || '/').split('?')[0]);
      if (p.endsWith('/')) p += 'index.html';
      let f = path.normalize(path.join(WWW, p));
      if (!f.startsWith(WWW)) { res.writeHead(403); return res.end(); }
      if (path.basename(f) === 'index.html' && path.dirname(f) === WWW) f = indexAtual();
      fs.readFile(f, (e, d) => {
        if (e) { res.writeHead(404); return res.end('Não encontrado'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        res.end(d);
      });
    });
    server.on('error', erro);
    server.listen(PORTA, '127.0.0.1', ok);
  });
}

// ---- versão carregada na janela x versão baixada no disco ----
let buildNaJanela = 0;
const buildNoDisco = () => { try { return buildDe(fs.readFileSync(indexAtual(), 'utf8')); } catch (e) { return 0; } };
const verNoDisco = () => { try { const x = /ORBE_VER\s*=\s*"([^"]*)"/.exec(fs.readFileSync(indexAtual(), 'utf8')); return x ? x[1] : ''; } catch (e) { return ''; } };
function avisaSeNova() { if (win && !win.isDestroyed() && buildNoDisco() > buildNaJanela) win.webContents.send('upd:pronta', { ver: verNoDisco() }); }
ipcMain.handle('upd:aplicar', () => { if (win && !win.isDestroyed()) { buildNaJanela = buildNoDisco(); win.webContents.reloadIgnoringCache(); } return true; });
ipcMain.handle('upd:verificar', async () => { const r = await atualizaSistema(); const st = lerSt() || {}; return { nova: buildNoDisco() > buildNaJanela, ver: verNoDisco(), motivo: st.motivo || '', ok: st.ok !== false, baixou: r }; });
function criaJanela() {
  buildNaJanela = buildNoDisco();
  win = new BrowserWindow({
    width: 1366, height: 800, show: false, autoHideMenuBar: true, backgroundColor: '#14181d', title: 'ORBE',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { win.maximize(); win.show(); if (lerCfg().telaCheia) win.setFullScreen(true); });
  win.loadURL('http://127.0.0.1:' + PORTA + '/index.html');
  win.webContents.on('did-start-loading', () => { try { waViewMostra(false); } catch (e) {} });
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    if (i.type === 'keyDown' && i.key === 'F5') { buildNaJanela = buildNoDisco(); win.webContents.reloadIgnoringCache(); e.preventDefault(); }
  });
  // links externos (WhatsApp, etc.) abrem no navegador do Windows
  win.webContents.setWindowOpenHandler(({ url }) => { require('electron').shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; try { if (waView) { waView.webContents.close(); waView = null; } } catch (e) {} if (waWin && !waWin.isDestroyed()) { saindo = true; waWin.destroy(); } });
}

// ---- WhatsApp completo (o próprio WhatsApp Web) numa janela do ORBE; a sessão fica salva no computador ----
let waWin = null, saindo = false;
const UA_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + (process.versions.chrome || '130.0.0.0') + ' Safari/537.36';
function abreWaWeb() {
  if (waWin && !waWin.isDestroyed()) { if (waWin.isMinimized()) waWin.restore(); waWin.show(); waWin.focus(); return true; }
  waWin = new BrowserWindow({
    width: 1280, height: 820, autoHideMenuBar: true, backgroundColor: '#111b21', title: 'WhatsApp · ORBE',
    webPreferences: { partition: 'persist:whatsapp', contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true }
  });
  const ses = waWin.webContents.session;
  ses.setUserAgent(UA_CHROME);
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'mediaKeySystem'].includes(perm)));
  waWin.loadURL('https://web.whatsapp.com/', { userAgent: UA_CHROME });
  waWin.webContents.setWindowOpenHandler(({ url }) => { require('electron').shell.openExternal(url); return { action: 'deny' }; });
  waWin.webContents.on('page-title-updated', (e, t) => { const m = /\((\d+)\)/.exec(t || ''); if (win && !win.isDestroyed()) win.webContents.send('waweb:naolidas', m ? +m[1] : 0); });
  // fechar a janela só esconde: o WhatsApp continua conectado e abre na hora da próxima vez
  waWin.on('close', e => { if (!saindo) { e.preventDefault(); waWin.hide(); } });
  waWin.on('closed', () => { waWin = null; });
  return true;
}
ipcMain.handle('waweb:abrir', () => abreWaWeb());

// ---- WhatsApp ENCAIXADO na aba Conversas (painel ancorado na janela principal) ----
// Se qualquer coisa falhar aqui, a pagina continua podendo usar a janela flutuante acima.
let waView = null;
function waViewMostra(on) {
  if (!waView) return;
  try { if (typeof waView.setVisible === 'function') { waView.setVisible(!!on); return; } } catch (e) {}
  try { if (!on) waView.setBounds({ x: 0, y: 0, width: 0, height: 0 }); } catch (e) {}
}
function waViewCria() {
  if (waView) return waView;
  const { WebContentsView } = require('electron');
  if (!WebContentsView || !win || win.isDestroyed() || !win.contentView) return null;
  const v = new WebContentsView({
    webPreferences: { partition: 'persist:whatsapp', contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true }
  });
  const ses = v.webContents.session;
  ses.setUserAgent(UA_CHROME);
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'mediaKeySystem'].includes(perm)));
  v.webContents.setWindowOpenHandler(({ url }) => { require('electron').shell.openExternal(url); return { action: 'deny' }; });
  v.webContents.on('page-title-updated', (e, t) => { const m = /\((\d+)\)/.exec(t || ''); if (win && !win.isDestroyed()) win.webContents.send('waweb:naolidas', m ? +m[1] : 0); });
  win.contentView.addChildView(v);
  v.webContents.loadURL('https://web.whatsapp.com/', { userAgent: UA_CHROME });
  waView = v;
  waViewMostra(false);
  return v;
}
ipcMain.handle('waweb:encaixar', (e, r) => {
  try {
    if (!win || win.isDestroyed() || !r) return false;
    const v = waViewCria(); if (!v) return false;
    const b = { x: Math.max(0, Math.round(r.x || 0)), y: Math.max(0, Math.round(r.y || 0)),
                width: Math.round(r.w || 0), height: Math.round(r.h || 0) };
    if (b.width < 120 || b.height < 120) { waViewMostra(false); return false; }
    v.setBounds(b); waViewMostra(true);
    return true;
  } catch (err) { try { waViewMostra(false); } catch (e2) {} return false; }
});
// 30/12: abre a conversa de UM cliente no WhatsApp encaixado do ORBE (o mesmo do Delivery > Conversas).
// So aceita numero (10 a 15 digitos) e texto; o endereco e sempre o do WhatsApp Web.
ipcMain.handle('waweb:conversa', (e, o) => {
  try {
    const f = String((o && o.fone) || '').replace(/\D/g, '');
    if (f.length < 10 || f.length > 15) return false;
    const t = String((o && o.texto) || '').slice(0, 4000);
    const v = waViewCria(); if (!v) return false;
    v.webContents.loadURL('https://web.whatsapp.com/send?phone=' + f + (t ? '&text=' + encodeURIComponent(t) : ''), { userAgent: UA_CHROME });
    return true;
  } catch (err) { return false; }
});
// 30/12: mesma conversa, mas na JANELA do WhatsApp do ORBE (para quem nao usa o Delivery). Mesma conta (persist:whatsapp).
ipcMain.handle('waweb:conversaJanela', (e, o) => {
  try {
    const f = String((o && o.fone) || '').replace(/\D/g, '');
    if (f.length < 10 || f.length > 15) return false;
    const t = String((o && o.texto) || '').slice(0, 4000);
    abreWaWeb();
    if (!waWin || waWin.isDestroyed()) return false;
    waWin.loadURL('https://web.whatsapp.com/send?phone=' + f + (t ? '&text=' + encodeURIComponent(t) : ''), { userAgent: UA_CHROME });
    return true;
  } catch (err) { return false; }
});
ipcMain.handle('waweb:esconder', () => { try { waViewMostra(false); } catch (e) {} return true; });
ipcMain.handle('waweb:encaixavel', () => { try { return !!require('electron').WebContentsView; } catch (e) { return false; } });
// ---- 30/12: o PROGRAMA (esta parte instalada) também se atualiza sozinho ----
// Baixa a versão nova em segundo plano e só instala quando o ORBE é FECHADO (nunca no meio de uma venda).
// Vendas, fila sem internet, cadastros e WhatsApp ficam na pasta do usuário (AppData): a instalação não mexe neles.
function atualizaPrograma() {
  if (!app.isPackaged) return;
  let au; try { au = require('electron-updater').autoUpdater; } catch (e) { return; }
  au.autoDownload = true; au.autoInstallOnAppQuit = true; au.disableDifferentialDownload = true; au.allowDowngrade = false;
  au.on('update-downloaded', i => {
    const ver = (i && i.version) || '';
    gravaCfg({ programaNovo: ver });
    if (win && !win.isDestroyed()) win.webContents.send('upd:programa', { ver });
  });
  au.on('error', () => {}); // sem internet ou GitHub fora: tenta de novo mais tarde, sem incomodar
  const confere = () => { try { au.checkForUpdates().catch(() => {}); } catch (e) {} };
  setTimeout(confere, 60 * 1000);                 // 1 minuto depois de abrir
  setInterval(confere, 4 * 60 * 60 * 1000);       // e de 4 em 4 horas
}

app.on('before-quit', () => { saindo = true; });

const trava = app.requestSingleInstanceLock();
if (!trava) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    try { await sobeServidor(); }
    catch (e) { dialog.showErrorBox('ORBE', 'Não consegui iniciar o sistema (porta ' + PORTA + ' ocupada). Feche outro ORBE aberto e tente de novo.'); return app.quit(); }
    limpaCopiaVelha();
    const baixando = Promise.all([atualizaSistema(), atualizaMotor()]);
    await Promise.race([baixando, new Promise(r => setTimeout(r, 10000))]); // sem internet ou lenta: abre com a versão que já tem
    criaJanela();
    try { lojaPronta().iniciar(); } catch (e) {} // só sobe se o dono já tiver ligado a rede da loja
    setTimeout(preaquece, 3000); // deixa o motor de impressão pronto (cupom sai na hora)
    // se a versão nova terminar de baixar depois que a janela abriu, avisa o sistema (botão "Atualizar agora")
    baixando.then(() => avisaSeNova()).catch(() => {});
    setInterval(async () => { try { await atualizaSistema(); avisaSeNova(); } catch (e) {} }, 15 * 60 * 1000); // confere de 15 em 15 minutos
    const opcoes = { pasta: path.join(app.getPath('userData'), 'whatsapp'), avisa: s => { if (win && !win.isDestroyed()) win.webContents.send('wa:status', s); }, aoMsg: x => { if (win && !win.isDestroyed()) win.webContents.send('wa:msg', x); } };
    const m = carregaMotor();
    wa = m.fn(m.extra ? Object.assign({}, opcoes, { avisa: s => {
      // se o motor baixado der erro ao iniciar, volta sozinho para o que veio no instalador
      if (s && s.estado === 'erro' && m.extra && !wa._voltou) {
        try { fs.mkdirSync(pastaSis(), { recursive: true }); fs.writeFileSync(arqRuim(), String(m.ver)); } catch (e) {}
        try { wa.pausar && wa.pausar(); } catch (e) {}
        wa = require('./whatsapp').criaWhatsapp(opcoes); wa._voltou = true; wa.aoIniciar(); return;
      }
      opcoes.avisa(s);
    } }) : opcoes);
    wa.aoIniciar();
    try { atualizaPrograma(); } catch (e) {}
  });
  app.on('window-all-closed', () => { if (server) server.close(); try { if (loja) loja.parar(); } catch (e) {} app.quit(); });
}

// ---- ponte com o sistema (preload.js expõe como window.orbeDesktop) ----
ipcMain.on('info', e => { e.returnValue = { version: app.getVersion(), autostart: app.getLoginItemSettings().openAtLogin, telaCheia: !!lerCfg().telaCheia, upd: lerSt() }; });
ipcMain.handle('telacheia', (_e, on) => { gravaCfg({ telaCheia: !!on }); if (win) win.setFullScreen(!!on); return true; });
ipcMain.handle('autostart', (_e, on) => { app.setLoginItemSettings({ openAtLogin: !!on }); return true; });
ipcMain.handle('printers', async () => listPrinters(win));
ipcMain.handle('print', async (_e, o) => printCurrent(win, o || {}));
ipcMain.handle('printRaw', async (_e, o) => printRaw(win, o || {}));
ipcMain.handle('drawer', async (_e, o) => openDrawer(o || {}, win));
ipcMain.handle('scale', async (_e, o) => readScale(o || {}));

// ---- WhatsApp da loja ----
ipcMain.handle('wa:status', () => (wa ? wa.status() : { estado: 'desligado' }));
ipcMain.handle('wa:conectar', () => wa && wa.conectar());
ipcMain.handle('wa:desconectar', () => wa && wa.desconectar());
ipcMain.handle('wa:enviar', (_e, o) => (wa ? wa.envia(o || {}) : { ok: false, motivo: 'desconectado' }));
ipcMain.handle('wa:conversas', () => (wa ? wa.conversas() : []));
ipcMain.handle('wa:mensagens', (_e, jid) => (wa ? wa.mensagens(jid) : []));
ipcMain.handle('wa:responder', (_e, o) => (wa ? wa.responder(o || {}) : { ok: false, motivo: 'desconectado' }));
ipcMain.handle('wa:responderImagem', (_e, o) => (wa ? wa.responderImagem(o || {}) : { ok: false, motivo: 'desconectado' }));
ipcMain.handle('wa:lido', (_e, jid) => (wa ? wa.lido(jid) : true));
ipcMain.handle('loja:estado', () => lojaPronta().estado());
ipcMain.handle('loja:ligar', (_e, on) => lojaPronta().ligar(!!on));
ipcMain.handle('loja:codigo', (_e, o) => lojaPronta().novoCodigo(o || {}));
ipcMain.handle('loja:bloquear', (_e, o) => lojaPronta().bloquear((o || {}).n, (o || {}).bloq));
ipcMain.handle('loja:fixarIp', () => lojaPronta().fixarIpAtual());
ipcMain.handle('loja:sincroniza', (_e, o) => lojaPronta().sincroniza((o || {}).eid, (o || {}).eventos));

// ---- cópias de segurança em pasta (30/12, depois do apagão da UNISHOP) ----
// O sistema manda o JSON; aqui só grava/lista/lê/apaga DENTRO de
// Documentos\ORBE\Backups\<empresa>. Só mexe em arquivos com o nome no padrão
// das cópias (copia-AAAA-MM-DD-HHhMMmSS[-antes-de-trocar].json).
const BK_ARQ = /^copia-\d{4}-\d{2}-\d{2}-\d{2}h\d{2}m\d{2}(-antes-de-trocar)?\.json$/;
const bkRaiz = () => path.join(app.getPath('documents'), 'ORBE', 'Backups');
const bkPasta = o => {
  const nome = String((o && o.empresa) || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/, '').trim().slice(0, 60);
  const eid = String((o && o.eid) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8);
  return path.join(bkRaiz(), nome || ('empresa-' + (eid || 'local')));
};
const bkArq = o => { const a = String((o && o.arq) || ''); if (!BK_ARQ.test(a)) throw new Error('nome de arquivo inválido'); return path.join(bkPasta(o), a); };
ipcMain.handle('bk:gravar', async (_e, o) => {
  try { const f = bkArq(o); fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.tmp'; fs.writeFileSync(tmp, String(o.json || '')); fs.renameSync(tmp, f); return { ok: true, pasta: path.dirname(f) }; }
  catch (e) { return { ok: false, motivo: String(e.message || e) }; }
});
ipcMain.handle('bk:apagar', async (_e, o) => { try { const f = bkArq(o); if (fs.existsSync(f)) fs.unlinkSync(f); return { ok: true }; } catch (e) { return { ok: false, motivo: String(e.message || e) }; } });
ipcMain.handle('bk:ler', async (_e, o) => { try { return { ok: true, json: fs.readFileSync(bkArq(o), 'utf8') }; } catch (e) { return { ok: false, motivo: String(e.message || e) }; } });
ipcMain.handle('bk:listar', async (_e, o) => {
  try { const p = bkPasta(o); if (!fs.existsSync(p)) return { ok: true, arqs: [] };
    const arqs = fs.readdirSync(p).filter(a => BK_ARQ.test(a)).map(a => { const s = fs.statSync(path.join(p, a)); return { arq: a, kb: Math.round(s.size / 1024), em: s.mtimeMs }; }).sort((a, b) => b.em - a.em);
    return { ok: true, arqs }; }
  catch (e) { return { ok: false, arqs: [], motivo: String(e.message || e) }; }
});
ipcMain.handle('bk:abrir', async (_e, o) => { try { const p = bkPasta(o); if (!fs.existsSync(p)) return { ok: false }; const r = await require('electron').shell.openPath(p); return { ok: !r }; } catch (e) { return { ok: false }; } });
