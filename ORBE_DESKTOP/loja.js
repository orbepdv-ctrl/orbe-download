// Rede da loja (Fases 1 e 2 do plano "ORBE na rede da loja").
// O ORBE deste computador (o servidor da loja) passa a atender celulares,
// maquininhas e estacoes pela rede da loja, sem precisar de internet.
// Entrega o sistema para aparelhos pareados e (Fase 2) recebe deles as linhas
// das mesas no diario (diario.js). Nao mexe em venda nem nota fiscal.
// Desligado por padrao: so liga quando o dono liga em Loja e Equipe > Aparelhos.
//
// Pareamento: o servidor gera um codigo de 6 numeros (vale 10 minutos, uma vez
// so). O aparelho abre http://IP:PORTA/parear?c=CODIGO, recebe um cracha (token)
// guardado num cookie e passa a abrir o sistema. Sem cracha valido, tudo e
// recusado. Cada aparelho ganha um numero de estacao que nunca e reaproveitado
// (regra 1 do plano): o servidor e a estacao 1, o proximo pareado e a 2, e assim
// por diante, mesmo que algum seja removido.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { criaDiario } = require('./diario');

const PORTA_LOJA = 47822;
const CODIGO_VALE = 10 * 60 * 1000;
const COOKIE = 'orbe_loja';

const hash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const iguais = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function ipsDaRede() {
  const out = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach(nome => (ifs[nome] || []).forEach(i => {
    if (i && (i.family === 'IPv4' || i.family === 4) && !i.internal) out.push(i.address);
  }));
  return out;
}

function pagina(titulo, texto) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ORBE</title>
<style>body{font-family:system-ui,Arial,sans-serif;background:#14181d;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px}
.c{background:#fff;color:#22282e;border-radius:12px;padding:22px;max-width:420px}h1{font-size:20px;margin:0 0 10px}p{font-size:15px;line-height:1.4;margin:0}</style></head>
<body><div class="c"><h1>${titulo}</h1><p>${texto}</p></div></body></html>`;
}

function criaLoja(o) {
  const arq = path.join(o.pasta, 'rede-loja.json');
  const servir = o.servir;            // (req, res, caminho) => entrega o arquivo do sistema
  const ips = o.ips || ipsDaRede;
  const porta = o.porta || PORTA_LOJA;
  let server = null, erroAoLigar = '';
  const diario = criaDiario({ pasta: o.pasta });
  const erros = [];                   // tentativas de codigo errado (contra quem tenta adivinhar)

  function ler() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(arq, 'utf8')) || {}; } catch (e) {}
    if (!Array.isArray(s.aps)) s.aps = [];
    if (!(s.prox >= 2)) s.prox = 2;   // estacao 1 e este computador
    return s;
  }
  let st = ler();
  function grava() {
    try { fs.mkdirSync(o.pasta, { recursive: true }); const tmp = arq + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(st)); fs.renameSync(tmp, arq); } catch (e) {}
  }

  const cookieDe = req => {
    const c = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(COOKIE + '='));
    return c ? decodeURIComponent(c.slice(COOKIE.length + 1)) : '';
  };
  const aparelhoDe = req => {
    const t = cookieDe(req); if (!t) return null;
    const h = hash(t);
    return st.aps.find(a => !a.bloq && a.th && iguais(a.th, h)) || null;
  };

  function travado() {
    const agora = Date.now();
    while (erros.length && agora - erros[0] > 60000) erros.shift();
    return erros.length >= 5;
  }

  function atende(req, res) {
    const fim = (cod, html, extra) => { res.writeHead(cod, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {})); res.end(html); };
    let url;
    try { url = new URL(req.url || '/', 'http://loja'); } catch (e) { return fim(400, pagina('Endereço inválido', '')); }
    const lancando = req.method === 'POST' && url.pathname === '/rede-loja/eventos';
    if (req.method !== 'GET' && req.method !== 'HEAD' && !lancando) return fim(405, pagina('Não permitido', 'Este endereço só abre o ORBE.'));

    if (url.pathname === '/parear') {
      if (travado()) return fim(429, pagina('Espere um minuto', 'Muitos códigos errados seguidos. Espere um minuto e tente de novo.'));
      const c = String(url.searchParams.get('c') || '').replace(/\D/g, '');
      const cod = st.cod;
      if (!cod || !c || Date.now() > cod.ate || !iguais(c, cod.c)) {
        erros.push(Date.now());
        return fim(403, pagina('Código inválido ou vencido', 'Peça um código novo no caixa principal: Cadastros &gt; Aparelhos &gt; Parear aparelho.'));
      }
      const token = crypto.randomBytes(32).toString('hex');
      const ap = { n: st.prox, nome: cod.nome || ('ESTAÇÃO ' + st.prox), eid: cod.eid || '', th: hash(token), criado: Date.now(), visto: Date.now(), bloq: false };
      st.prox += 1;                   // numero de estacao nunca volta para tras
      st.aps.push(ap); st.cod = null; grava();
      return fim(302, '', { Location: '/index.html', 'Set-Cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=315360000` });
    }

    const ap = aparelhoDe(req);
    if (!ap) return fim(403, pagina('Aparelho não pareado', 'Este aparelho ainda não está liberado neste ORBE. No caixa principal, abra Cadastros &gt; Aparelhos &gt; Parear aparelho e use o código que aparecer.'));
    if (Date.now() - (ap.visto || 0) > 60000) { ap.visto = Date.now(); grava(); }

    const json = (cod, x) => { res.writeHead(cod, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(x)); };
    // Fase 2: o aparelho manda linhas para o diario. Empresa e estacao vem do cracha.
    if (lancando) {
      let corpo = '', grande = false;
      req.on('data', d => { corpo += d; if (corpo.length > 256 * 1024) { grande = true; req.destroy(); } });
      req.on('end', () => {
        if (grande) return;
        let x; try { x = JSON.parse(corpo); } catch (e) { return json(400, { erro: 'corpo inválido' }); }
        // responde junto a copia das mesas abertas, ja com o que acabou de entrar
        json(200, { r: diario.recebe(ap.eid, ap.n, x && x.eventos), mesas: diario.abertas(ap.eid), ultima: diario.ultima(ap.eid) });
      });
      return;
    }
    if (url.pathname === '/rede-loja/eventos') return json(200, diario.desde(ap.eid, url.searchParams.get('desde'), 500));
    if (url.pathname === '/rede-loja/mesas') return json(200, { mesas: diario.abertas(ap.eid), ultima: diario.ultima(ap.eid) });
    if (url.pathname === '/rede-loja/eu') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ n: ap.n, nome: ap.nome, eid: ap.eid }));
    }
    return servir(req, res, url.pathname);
  }

  async function ligar(on) {
    st.ligado = !!on; grava();
    if (on) return iniciar();
    parar(); return estado();
  }
  function iniciar() {
    return new Promise(ok => {
      if (!st.ligado || server) return ok(estado());
      erroAoLigar = '';
      const s = http.createServer((req, res) => { try { atende(req, res); } catch (e) { try { res.writeHead(500); res.end(); } catch (x) {} } });
      s.on('error', e => { erroAoLigar = (e && e.code === 'EADDRINUSE') ? 'A porta ' + porta + ' já está em uso neste computador.' : String(e && e.message || e); server = null; ok(estado()); });
      s.listen(porta, '0.0.0.0', () => {
        server = s;
        const ip = ips()[0] || '';
        if (ip && !st.ip) { st.ip = ip; grava(); }   // primeiro IP visto: e o que os aparelhos guardaram
        ok(estado());
      });
    });
  }
  function parar() { if (server) { try { server.close(); } catch (e) {} server = null; } }

  function novoCodigo(x) {
    x = x || {};
    const c = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    st.cod = { c, nome: String(x.nome || '').slice(0, 40).toUpperCase(), eid: String(x.eid || ''), ate: Date.now() + CODIGO_VALE };
    grava();
    const ip = ips()[0] || '';
    return { codigo: c, ate: st.cod.ate, endereco: ip ? `http://${ip}:${porta}/parear?c=${c}` : '' };
  }
  function bloquear(n, bloq) {
    const a = st.aps.find(x => x.n === +n); if (!a) return estado();
    a.bloq = !!bloq; grava(); return estado();
  }

  function estado() {
    const lista = ips();
    return {
      ligado: !!st.ligado, rodando: !!server, porta, ips: lista, erro: erroAoLigar,
      ipGuardado: st.ip || '', ipMudou: !!(st.ip && lista.length && !lista.includes(st.ip)),
      prox: st.prox,
      aps: st.aps.map(a => ({ n: a.n, nome: a.nome, eid: a.eid, criado: a.criado, visto: a.visto, bloq: !!a.bloq }))
    };
  }
  function fixarIpAtual() { st.ip = ips()[0] || ''; grava(); return estado(); }

  // o proprio servidor e a estacao 1: lanca e le o diario direto, sem rede
  const lancar = (eid, eventos) => diario.recebe(eid, 1, eventos);
  const eventos = (eid, n) => diario.desde(eid, n, 500);
  const pendentes = eid => diario.pendentes(eid);
  const mesas = eid => diario.mesas(eid);
  // o caixa manda o que mudou nele e recebe, na mesma chamada, a copia das mesas abertas
  const sincroniza = (eid, evs) => ({ r: diario.recebe(eid, 1, evs || []), mesas: diario.abertas(eid), ultima: diario.ultima(eid) });
  return { ligar, iniciar, parar, novoCodigo, bloquear, estado, fixarIpAtual, atende, lancar, eventos, pendentes, mesas, sincroniza };
}

module.exports = { criaLoja, PORTA_LOJA, ipsDaRede };
