// Avisa os outros celulares da casa quando alguém lança um gasto, conta fixa ou dívida.
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

initializeApp();

// Precisa ser a mesma região do banco Firestore (Console > Firestore > local do banco).
// Se o banco for "nam5", use 'us-central1'; se for "southamerica-east1", deixe assim.
const REGIAO = 'southamerica-east1';

const brl = c => ((c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const TEXTO = {
  lanc: d => d.tipo === 'entrada'
    ? { t: 'Entrada lançada', b: `${d.desc || d.cat || 'Entrada'} · ${brl(d.valor)}`, url: '/#lancamentos' }
    : { t: 'Novo gasto', b: `${d.desc || d.cat || 'Gasto'} · ${brl(d.valor)}${d.parcelas > 1 ? ` em ${d.parcelas}x` : ''}`, url: '/#lancamentos' },
  fixas: d => ({ t: d.tipo === 'entrada' ? 'Nova entrada fixa' : 'Nova conta fixa', b: `${d.desc || d.cat} · ${brl(d.valor)} todo dia ${d.dia1}`, url: '/#contas' }),
  dividas: d => ({ t: 'Nova dívida', b: `${d.desc}${d.cred ? ' (' + d.cred + ')' : ''} · ${d.n}x de ${brl(d.valor)}`, url: '/#contas' }),
};

exports.avisaLancamento = onDocumentCreated(
  { document: 'casas/{casa}/{col}/{id}', region: REGIAO },
  async ev => {
    const { casa, col, id } = ev.params;
    if (!TEXTO[col] || !ev.data) return;
    const d = ev.data.data();
    // Não avisa lançamento muito antigo (ex.: desfazer exclusão de item velho).
    if (col === 'lanc' && d.criado && Date.now() - d.criado > 10 * 60 * 1000) return;

    const db = getFirestore();
    const disps = await db.collection(`casas/${casa}/disp`).get();
    const alvos = disps.docs.filter(x => x.id !== d.por && x.data().token);
    if (!alvos.length) return;

    const m = TEXTO[col](d);
    const title = d.autor ? `${m.t} por ${d.autor}` : m.t;
    const res = await getMessaging().sendEachForMulticast({
      tokens: alvos.map(x => x.data().token),
      data: { title, body: m.b, url: m.url, tag: `${col}-${id}` },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } },
    });

    // Remove celulares que desinstalaram ou trocaram de token.
    await Promise.all(res.responses.map((r, i) => {
      const code = r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-argument')
        return alvos[i].ref.delete();
      return null;
    }));
  }
);
