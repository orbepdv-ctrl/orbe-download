// Diario da loja (Fase 2 do plano "ORBE na rede da loja").
// O servidor da loja e o DONO das mesas (regra 2). Garcons e estacoes nao
// gravam na mesa: mandam linhas ("acrescentei item", "cancelei item") e so o
// servidor as escreve, uma vez, no fim do diario (regra 3: so acrescenta).
// Toda linha nasce no aparelho com uma digital unica (regra 4): chegou de novo,
// o servidor responde "ja" e nao grava nem imprime outra vez.
// Cada empresa tem a sua pasta e o seu arquivo; uma linha sem empresa, ou de
// empresa diferente da do cracha, e recusada (erro antigo: loja vazando em outra).
const fs = require('fs');
const path = require('path');

const TIPOS = new Set(['item_add', 'item_cancela', 'item_envia', 'mesa_fecha', 'impresso']);
const pastaDe = eid => String(eid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);

function criaDiario(o) {
  const raiz = path.join(o.pasta, 'diario');
  const emps = new Map();                 // eid -> { arq, linhas, digs, ordem }

  function abre(eid) {
    const nome = pastaDe(eid);
    if (!nome) return null;
    if (emps.has(nome)) return emps.get(nome);
    const dir = path.join(raiz, nome), arq = path.join(dir, 'eventos.jsonl');
    const e = { arq, linhas: [], digs: new Map(), ordem: 0 };
    try {
      const txt = fs.readFileSync(arq, 'utf8');
      // queda de energia no meio de uma gravacao deixa a ultima linha cortada e sem
      // quebra de linha: fecha a linha antes de acrescentar, senao a proxima grudaria nela
      if (txt.length && !txt.endsWith('\n')) fs.appendFileSync(arq, '\n');
      txt.split('\n').forEach(l => {
        if (!l.trim()) return;
        let x; try { x = JSON.parse(l); } catch (err) { return; }   // linha cortada por queda de energia: ignora so ela
        if (!x || !x.dig || e.digs.has(x.dig)) return;
        e.linhas.push(x); e.digs.set(x.dig, x); if (x.ordem > e.ordem) e.ordem = x.ordem;
      });
    } catch (err) {}
    emps.set(nome, e);
    return e;
  }

  function grava(e, x) {
    fs.mkdirSync(path.dirname(e.arq), { recursive: true });
    const fd = fs.openSync(e.arq, 'a');
    try { fs.writeSync(fd, JSON.stringify(x) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    e.linhas.push(x); e.digs.set(x.dig, x);
    if (e.M) aplica(e, x);
  }

  // estado das mesas, refeito a partir do diario linha por linha (nada e guardado por cima)
  function aplica(e, x) {
    const M = e.M, k = String(x.mesa);
    const acha = () => { const m = M[e.ses.get(x.alvo)]; return m && m.itens.find(i => i.dig === x.alvo); };
    if (x.tipo === 'item_add') {
      if (!M[k] || !M[k].aberta) M[k] = { mesa: x.mesa, aberta: true, abriu: x.ordem, itens: [] };
      M[k].itens.push({ dig: x.dig, u: x.item.u || x.dig, prod: x.item.prod, nome: x.item.nome, qtd: x.item.qtd, preco: x.item.preco, obs: x.item.obs || '', dados: x.item.dados || null, est: x.est, ordem: x.ordem, envia: !!x.item.envia, cancelado: false, impresso: false, cancQtd: 0 });
      e.ses.set(x.dig, k);
    } else if (x.tipo === 'item_cancela') {
      // cancela tudo ou so uma parte (qtd). Nunca apaga: so acrescenta a linha de cancelamento.
      const it = acha();
      if (it) { const q = +x.qtd > 0 ? Math.min(+x.qtd, it.qtd) : it.qtd; it.qtd = Math.round((it.qtd - q) * 1000) / 1000; it.cancQtd = Math.round((it.cancQtd + q) * 1000) / 1000; if (it.qtd <= 0) it.cancelado = true; it.motivo = x.motivo || ''; }
    } else if (x.tipo === 'item_envia') {
      const it = acha(); if (it) it.envia = true;
    } else if (x.tipo === 'impresso') {
      const it = acha(); if (it) { it.impresso = true; it.envia = true; }
    } else if (x.tipo === 'mesa_fecha') {
      if (M[k]) M[k].aberta = false;
    }
  }
  function mesasDe(e) {
    if (!e.M) { e.M = {}; e.ses = new Map(); e.linhas.forEach(x => aplica(e, x)); }
    return e.M;
  }

  function confere(e, x, est, M) {
    if (!x || typeof x !== 'object') return 'linha inválida';
    if (typeof x.dig !== 'string' || x.dig.length < 8 || x.dig.length > 120) return 'sem digital';
    if (!TIPOS.has(x.tipo)) return 'tipo desconhecido';
    if (x.mesa == null || String(x.mesa).length > 20) return 'sem mesa';
    const k = String(x.mesa), m = M[k];
    if (x.tipo === 'item_add') {
      const i = x.item || {};
      if (!i.nome || !(+i.qtd > 0) || !(+i.preco >= 0)) return 'item incompleto';
    }
    if (x.tipo === 'item_cancela' || x.tipo === 'impresso' || x.tipo === 'item_envia') {
      const it = m && m.aberta && m.itens.find(i => i.dig === x.alvo);
      if (!it) return 'item não está nesta mesa aberta';
      if (x.tipo === 'item_cancela' && it.cancelado) return 'item já cancelado';
      if (x.tipo === 'item_cancela' && x.qtd != null && !(+x.qtd > 0 && +x.qtd <= it.qtd)) return 'quantidade a cancelar inválida';
      if (x.tipo === 'impresso' && est !== 1) return 'só o servidor imprime';
    }
    if (x.tipo === 'mesa_fecha' && !(m && m.aberta)) return 'mesa não está aberta';
    if (x.tipo === 'mesa_fecha' && est !== 1) return 'só o caixa fecha a conta';
    return '';
  }

  // recebe linhas de um aparelho. eid e est vem do cracha, nunca da linha.
  function recebe(eid, est, lista) {
    const e = abre(eid);
    if (!e) return (lista || []).map(x => ({ dig: x && x.dig, ok: 'recusado', motivo: 'aparelho sem empresa: pareie de novo' }));
    const out = [];
    for (const x of (Array.isArray(lista) ? lista : [])) {
      if (x && x.dig && e.digs.has(x.dig)) { out.push({ dig: x.dig, ok: 'ja', ordem: e.digs.get(x.dig).ordem }); continue; }
      if (x && x.eid && pastaDe(x.eid) !== pastaDe(eid)) { out.push({ dig: x.dig, ok: 'recusado', motivo: 'empresa diferente da do aparelho' }); continue; }
      const M = mesasDe(e), erro = confere(e, x, est, M);
      if (erro) { out.push({ dig: x && x.dig, ok: 'recusado', motivo: erro }); continue; }
      const linha = { dig: x.dig, ordem: e.ordem + 1, eid: pastaDe(eid), est, tipo: x.tipo, mesa: x.mesa, criado: +x.criado || Date.now(), recebido: Date.now() };
      if (x.tipo === 'item_add') {
        linha.item = { prod: x.item.prod || null, nome: String(x.item.nome).slice(0, 80), qtd: +x.item.qtd, preco: Math.round(+x.item.preco * 100) / 100, obs: String(x.item.obs || '').slice(0, 140) };
        if (x.item.u) linha.item.u = String(x.item.u).slice(0, 80);
        if (x.item.envia) linha.item.envia = true;
        if (x.item.dados && typeof x.item.dados === 'object') { const d = JSON.stringify(x.item.dados); if (d.length <= 3000) linha.item.dados = JSON.parse(d); }
      }
      if (x.alvo) linha.alvo = String(x.alvo);
      if (x.tipo === 'item_cancela' && +x.qtd > 0) linha.qtd = +x.qtd;
      if (x.motivo) linha.motivo = String(x.motivo).slice(0, 140);
      grava(e, linha); e.ordem = linha.ordem;
      out.push({ dig: x.dig, ok: 'novo', ordem: linha.ordem });
      // caixa fechou a conta sem ter visto um item que chegou do garcom no mesmo instante:
      // o item nao some nem fica numa conta ja paga; vai para uma conta nova da mesma mesa
      if (x.tipo === 'mesa_fecha' && Array.isArray(x.visto)) {
        const visto = new Set(x.visto.map(String)), sobra = (M[String(x.mesa)].itens || []).filter(i => !i.cancelado && !visto.has(i.dig));
        sobra.forEach(i => {
          const n = { dig: i.dig + '#r', ordem: e.ordem + 1, eid: pastaDe(eid), est: i.est, tipo: 'item_add', mesa: x.mesa, criado: Date.now(), recebido: Date.now(),
            item: { prod: i.prod || null, nome: i.nome, qtd: i.qtd, preco: i.preco, obs: i.obs, u: i.u + '#r', envia: i.envia || undefined, dados: i.dados || undefined }, reaberto: i.dig };
          if (e.digs.has(n.dig)) return;
          grava(e, JSON.parse(JSON.stringify(n))); e.ordem = n.ordem;
          if (i.impresso) { const m = { dig: n.dig + ':imp', ordem: e.ordem + 1, eid: pastaDe(eid), est: 1, tipo: 'impresso', mesa: x.mesa, alvo: n.dig, criado: Date.now(), recebido: Date.now() }; grava(e, m); e.ordem = m.ordem; }
        });
        out[out.length - 1].reabriu = sobra.length;
      }
    }
    return out;
  }

  function desde(eid, n, lim) {
    const e = abre(eid); if (!e) return { eventos: [], ultima: 0 };
    const ev = e.linhas.filter(x => x.ordem > (+n || 0)).slice(0, lim || 500);
    return { eventos: ev, ultima: e.ordem };
  }
  const mesas = eid => { const e = abre(eid); return e ? mesasDe(e) : {}; };
  // itens que ainda precisam sair na cozinha (o servidor imprime e marca "impresso")
  const pendentes = eid => { const M = mesas(eid), p = []; Object.values(M).forEach(m => m.aberta && m.itens.forEach(i => { if (!i.impresso && !i.cancelado) p.push(Object.assign({ mesa: m.mesa }, i)); })); return p; };
  // copia das mesas abertas para os aparelhos (so leitura: o dono e o servidor)
  const abertas = eid => { const M = mesas(eid), o = {}; Object.keys(M).forEach(k => { if (M[k].aberta) o[k] = M[k]; }); return JSON.parse(JSON.stringify(o)); };
  const ultima = eid => { const e = abre(eid); return e ? e.ordem : 0; };

  return { recebe, desde, mesas, pendentes, abertas, ultima };
}

module.exports = { criaDiario };
