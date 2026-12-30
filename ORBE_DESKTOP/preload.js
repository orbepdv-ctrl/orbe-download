const { contextBridge, ipcRenderer } = require('electron');
const info = ipcRenderer.sendSync('info');
contextBridge.exposeInMainWorld('orbeDesktop', {
  isDesktop: true,
  version: info.version,
  autostart: info.autostart,
  telaCheia: info.telaCheia,
  upd: info.upd,
  setTelaCheia: on => ipcRenderer.invoke('telacheia', on),
  setAutostart: on => ipcRenderer.invoke('autostart', on),
  printers: () => ipcRenderer.invoke('printers'),
  print: o => ipcRenderer.invoke('print', o),
  printRaw: o => ipcRenderer.invoke('printRaw', o),     // { printer | host, port, b64 } -> ESC/POS direto
  aoAtualizar: fn => ipcRenderer.on('upd:pronta', (_e, x) => fn(x)),   // versão nova baixada: { ver }
  aplicarAtualizacao: () => ipcRenderer.invoke('upd:aplicar'),
  aoProgramaNovo: fn => ipcRenderer.on('upd:programa', (_e, x) => fn(x)),   // programa novo baixado: instala ao fechar o ORBE
  abrirWhatsApp: () => ipcRenderer.invoke('waweb:abrir'),
  encaixarWhatsApp: r => ipcRenderer.invoke('waweb:encaixar', r),
  esconderWhatsApp: () => ipcRenderer.invoke('waweb:esconder'),
  whatsappEncaixavel: () => ipcRenderer.invoke('waweb:encaixavel'),
  conversaWhatsApp: o => ipcRenderer.invoke('waweb:conversa', o),   // { fone, texto }
  conversaWhatsAppJanela: o => ipcRenderer.invoke('waweb:conversaJanela', o),   // { fone, texto }
  aoWaNaoLidas: fn => ipcRenderer.on('waweb:naolidas', (e, n) => fn(n)),
  verificarAtualizacao: () => ipcRenderer.invoke('upd:verificar'),
  openDrawer: o => ipcRenderer.invoke('drawer', o),    // { host, port, printer }
  scaleRead: o => ipcRenderer.invoke('scale', o),      // { port, baud }
  backup: {                                             // cópias de segurança em Documentos\ORBE\Backups\<empresa>
    gravar: o => ipcRenderer.invoke('bk:gravar', o),     // { eid, empresa, arq, json }
    apagar: o => ipcRenderer.invoke('bk:apagar', o),     // { eid, empresa, arq }
    ler: o => ipcRenderer.invoke('bk:ler', o),           // { eid, empresa, arq } -> { ok, json }
    listar: o => ipcRenderer.invoke('bk:listar', o),     // { eid, empresa } -> { ok, arqs:[{arq,kb,em}] }
    abrir: o => ipcRenderer.invoke('bk:abrir', o)        // abre a pasta no Explorer
  },
  loja: {                                               // rede da loja (Fase 1): celulares e estações pela rede local
    estado: () => ipcRenderer.invoke('loja:estado'),
    ligar: on => ipcRenderer.invoke('loja:ligar', on),
    codigo: o => ipcRenderer.invoke('loja:codigo', o),   // { nome, eid } -> { codigo, endereco, ate }
    bloquear: o => ipcRenderer.invoke('loja:bloquear', o), // { n, bloq }
    fixarIp: () => ipcRenderer.invoke('loja:fixarIp'),
    sincroniza: o => ipcRenderer.invoke('loja:sincroniza', o) // { eid, eventos } -> { r, mesas, ultima } (Fase 2: mesas)
  },
  wa: {
    status: () => ipcRenderer.invoke('wa:status'),
    conectar: () => ipcRenderer.invoke('wa:conectar'),
    desconectar: () => ipcRenderer.invoke('wa:desconectar'),
    enviar: o => ipcRenderer.invoke('wa:enviar', o),   // { fone, texto }
    aoMudar: fn => ipcRenderer.on('wa:status', (_e, s) => fn(s)),
    conversas: () => ipcRenderer.invoke('wa:conversas'),
    mensagens: jid => ipcRenderer.invoke('wa:mensagens', jid),
    responder: o => ipcRenderer.invoke('wa:responder', o),   // { jid, texto }
    responderImagem: o => ipcRenderer.invoke('wa:responderImagem', o),   // { jid, base64, mime, legenda }
    lido: jid => ipcRenderer.invoke('wa:lido', jid),
    aoMsg: fn => ipcRenderer.on('wa:msg', (_e, x) => fn(x))
  }
});
