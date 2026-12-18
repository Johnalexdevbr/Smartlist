// Notificações do SmartList.
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const { criaCalc, hoje, addDias, ymAdd, nomeMes, brl } = require('./calc');

initializeApp();
const db = getFirestore();

// Precisa ser a mesma região do banco Firestore (Console > Firestore > local do banco).
// Se o banco for "nam5", use 'us-central1'; se for "southamerica-east1", deixe assim.
const REGIAO = 'southamerica-east1';
const FUSO = 'America/Fortaleza';

/* ---------- envio ---------- */
async function avisar(casa, msg, exceto) {
  const disps = await db.collection(`casas/${casa}/disp`).get();
  const alvos = disps.docs.filter(x => x.id !== exceto && x.data().token);
  if (!alvos.length) return;
  const res = await getMessaging().sendEachForMulticast({
    tokens: alvos.map(x => x.data().token),
    data: { title: msg.title, body: msg.body, url: msg.url || '/', tag: msg.tag || '' },
    webpush: { headers: { Urgency: 'high', TTL: '86400' } },
  });
  // Remove celulares que desinstalaram ou trocaram de token.
  await Promise.all(res.responses.map((r, i) => {
    const code = r.error && r.error.code;
    return code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-argument' ? alvos[i].ref.delete() : null;
  }));
}

async function carregaCasa(casa) {
  const cols = ['lanc', 'cart', 'fixas', 'dividas'];
  const snaps = await Promise.all(cols.map(c => db.collection(`casas/${casa}/${c}`).get()));
  const st = {};
  cols.forEach((c, i) => { st[c] = snaps[i].docs.map(d => ({ ...d.data(), id: d.id })); });
  const cfg = await db.doc(`casas/${casa}/config/geral`).get();
  st.cfg = cfg.exists ? cfg.data() : {};
  return st;
}

// Casas que têm pelo menos um celular com notificação ligada.
async function casasComAviso() {
  const s = await db.collectionGroup('disp').get();
  return [...new Set(s.docs.map(d => d.ref.parent.parent.id))];
}

const recente = d => !d.criado || Date.now() - d.criado < 10 * 60 * 1000;
const lista = (its, max = 3) => its.slice(0, max).map(x => `${x.desc} ${brl(x.valor)}`).join(', ') + (its.length > max ? ` e mais ${its.length - max}` : '');

/* ---------- 1. Novo lançamento, conta fixa ou dívida ---------- */
const TEXTO = {
  lanc: d => d.tipo === 'entrada'
    ? { t: 'Entrada lançada', b: `${d.desc || d.cat || 'Entrada'} · ${brl(d.valor)}` }
    : { t: 'Novo gasto', b: `${d.desc || d.cat || 'Gasto'} · ${brl(d.valor)}${d.parcelas > 1 ? ` em ${d.parcelas}x` : ''}` },
  fixas: d => ({ t: d.tipo === 'entrada' ? 'Nova entrada fixa' : 'Nova conta fixa', b: `${d.desc || d.cat} · ${brl(d.valor)} todo dia ${d.dia1}` }),
  dividas: d => ({ t: 'Nova dívida', b: `${d.desc}${d.cred ? ' (' + d.cred + ')' : ''} · ${d.n}x de ${brl(d.valor)}` }),
};
const URL = { lanc: '/#lancamentos', fixas: '/#contas', dividas: '/#contas' };

exports.avisaLancamento = onDocumentCreated({ document: 'casas/{casa}/{col}/{id}', region: REGIAO }, async ev => {
  const { casa, col, id } = ev.params;
  if (!ev.data) return;
  const d = ev.data.data();

  // Lista da feira: avisa quem não adicionou. Itens seguidos se juntam numa notificação só.
  if (col === 'feira') {
    if (!recente(d)) return;
    return avisar(casa, { title: `${d.autor || 'Alguém'} adicionou na feira`, body: d.nome, url: '/#feira', tag: 'feira' }, d.por);
  }

  if (!TEXTO[col]) return;
  if (col === 'lanc' && !recente(d)) return; // ex.: desfazer exclusão de item antigo
  const m = TEXTO[col](d);
  await avisar(casa, { title: d.autor ? `${m.t} por ${d.autor}` : m.t, body: m.b, url: URL[col], tag: `${col}-${id}` }, d.por);

  // 2. Teto de gastos: avisa todo mundo quando a categoria passa de 80% ou de 100% no mês.
  if (col !== 'lanc' || d.tipo === 'entrada' || !recente(d)) return;
  const st = await carregaCasa(casa);
  const cat = d.cat || 'Outros', teto = (st.cfg.tetos || {})[cat];
  if (!(teto > 0)) return;
  const ym = hoje().slice(0, 7), c = criaCalc(st);
  const parte = d.forma === 'credito'
    ? (c.parcelas(st.lanc.find(l => l.id === id) || d).find(p => p.ym === ym) || {}).valor || 0
    : (d.data || '').slice(0, 7) === ym ? d.valor : 0;
  if (!parte) return;
  const depois = c.porCatMes(ym)[cat] || 0, antes = depois - parte;
  if (antes < teto && depois >= teto)
    await avisar(casa, { title: `Teto de ${cat} estourado`, body: `Já foram ${brl(depois)} de ${brl(teto)} em ${nomeMes(ym)} (passou ${brl(depois - teto)}).`, url: '/#inicio', tag: `teto-${cat}` });
  else if (antes < teto * 0.8 && depois >= teto * 0.8)
    await avisar(casa, { title: `${cat}: ${Math.round(depois * 100 / teto)}% do teto`, body: `Restam ${brl(teto - depois)} até o teto de ${brl(teto)} em ${nomeMes(ym)}.`, url: '/#inicio', tag: `teto-${cat}` });
});

/* ---------- 3. Lembrete de contas: todo dia às 8h ---------- */
exports.lembreteContas = onSchedule({ schedule: '0 8 * * *', timeZone: FUSO, region: REGIAO }, async () => {
  const hj = hoje(), am = addDias(hj, 1);
  for (const casa of await casasComAviso()) {
    try {
      const c = criaCalc(await carregaCasa(casa));
      const h = c.venceEm(hj), a = c.venceEm(am);
      if (!h.length && !a.length) continue;
      const tot = [...h, ...a].reduce((s, x) => s + x.valor, 0);
      const partes = [h.length && `Hoje: ${lista(h)}`, a.length && `Amanhã: ${lista(a)}`].filter(Boolean);
      await avisar(casa, { title: `${h.length + a.length} conta${h.length + a.length > 1 ? 's' : ''} vencendo · ${brl(tot)}`, body: partes.join('. '), url: '/#inicio', tag: 'lembrete' });
    } catch (e) { console.error('lembrete', casa, e); }
  }
});

/* ---------- 4. Resumo do mês: dia 1 às 8h ---------- */
exports.resumoMensal = onSchedule({ schedule: '5 8 1 * *', timeZone: FUSO, region: REGIAO }, async () => {
  const ym = ymAdd(hoje().slice(0, 7), -1), ant = ymAdd(ym, -1);
  for (const casa of await casasComAviso()) {
    try {
      const c = criaCalc(await carregaCasa(casa));
      const its = c.itensDoMes(ym), gS = c.somaS(its), gE = c.somaE(its);
      if (!gS && !gE) continue;
      const gAnt = c.somaS(c.itensDoMes(ant));
      const top = Object.entries(c.porCatMes(ym)).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, v]) => `${k} ${brl(v)}`).join(', ');
      const saldo = gE - gS;
      const cmp = gAnt && gAnt !== gS ? ` (${gS > gAnt ? '+' : '−'}${brl(Math.abs(gS - gAnt))} que ${nomeMes(ant)})` : '';
      await avisar(casa, {
        title: `Resumo de ${nomeMes(ym)}: ${saldo >= 0 ? 'sobrou' : 'faltou'} ${brl(Math.abs(saldo))}`,
        body: `Gastos ${brl(gS)}${cmp}. Entradas ${brl(gE)}.${top ? ' Mais gastos: ' + top + '.' : ''}`,
        url: '/#inicio', tag: 'resumo',
      });
    } catch (e) { console.error('resumo', casa, e); }
  }
});
