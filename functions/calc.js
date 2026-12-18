// Mesmas contas do app (app-web/index.html), para o servidor saber o que vence e quanto já gastou.
const pad = n => String(n).padStart(2, '0');
const isoLocal = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const ymAdd = (ym, n) => { let [y, m] = ym.split('-').map(Number); m += n; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1; return y + '-' + pad(m); };
const ymDif = (a, b) => { const [ay, am] = a.split('-').map(Number), [by, bm] = b.split('-').map(Number); return (by - ay) * 12 + (bm - am); };
const diasNoMes = ym => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const diaEm = (ym, d) => ym + '-' + pad(Math.min(d, diasNoMes(ym)));
const addDias = (s, n) => { const [y, m, d] = s.split('-').map(Number); return isoLocal(new Date(y, m - 1, d + n)); };
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const nomeMes = ym => MESES[+ym.slice(5) - 1];
const brl = c => ((c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// Data de hoje no fuso de João Pessoa, independente de onde o servidor roda.
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function criaCalc(st) {
  const card = id => st.cart.find(c => c.id === id);
  const nomeCartao = c => c ? c.nome + (c.dono ? ' (' + c.dono + ')' : '') : 'Cartão';
  function primeiraFatura(l) {
    const c = card(l.cartao) || { fecha: 1, vence: 10 };
    const [y, m, d] = l.data.split('-').map(Number);
    let ym = y + '-' + pad(m);
    if (d >= +c.fecha) ym = ymAdd(ym, 1);
    if (+c.vence <= +c.fecha) ym = ymAdd(ym, 1);
    return ym;
  }
  const valorParcela = (l, i) => { const n = l.parcelas || 1, b = Math.floor(l.valor / n); return i === n - 1 ? l.valor - b * (n - 1) : b; };
  const parcelas = l => { const n = l.parcelas || 1, f = primeiraFatura(l); return Array.from({ length: n }, (_, i) => ({ ym: ymAdd(f, i), i, valor: valorParcela(l, i) })); };
  const dvPaga = (d, i, ym) => i < (+d.jaPagas || 0) || !!(d.pagos && d.pagos[ym]);

  function itensDoMes(ym) {
    const out = [];
    for (const l of st.lanc) {
      if (l.tipo !== 'entrada' && l.forma === 'credito') {
        if (!l.data) continue;
        for (const p of parcelas(l)) if (p.ym === ym) {
          const c = card(l.cartao);
          out.push({ k: 'parc', ref: l, valor: p.valor, tipo: 'saida', cat: l.cat, cartao: l.cartao, pago: !!(c && c.pagas && c.pagas[ym]) });
        }
      } else if (l.data && l.data.slice(0, 7) === ym) {
        out.push({ k: 'lanc', ref: l, valor: l.valor, tipo: l.tipo || 'saida', cat: l.cat, pago: true });
      }
    }
    for (const f of st.fixas) {
      if (!f.inicio || f.inicio > ym || (f.fim && f.fim < ym)) continue;
      const dias = f.freq === 'quinzenal' ? [f.dia1, f.dia2 || 15] : [f.dia1];
      dias.forEach((d, n) => {
        const key = ym + '-' + (n + 1);
        out.push({ k: 'fixa', ref: f, desc: f.desc + (f.freq === 'quinzenal' ? ` (${n + 1}ª quinzena)` : ''), valor: f.valor, data: diaEm(ym, +d || 1), tipo: f.tipo || 'saida', cat: f.cat, pago: !!(f.pagos && f.pagos[key]) });
      });
    }
    for (const d of st.dividas) {
      if (!d.inicio) continue; const i = ymDif(d.inicio, ym);
      if (i < 0 || i >= (+d.n || 1)) continue;
      out.push({ k: 'divida', ref: d, desc: `${d.desc} (${i + 1}/${d.n})`, valor: d.valor, data: diaEm(ym, +d.dia || 1), tipo: 'saida', cat: d.cat || 'Dívidas e empréstimos', pago: dvPaga(d, i, ym) });
    }
    return out;
  }
  const somaS = its => its.filter(x => x.tipo !== 'entrada').reduce((s, x) => s + x.valor, 0);
  const somaE = its => its.filter(x => x.tipo === 'entrada').reduce((s, x) => s + x.valor, 0);
  const porCatMes = ym => { const r = {}; itensDoMes(ym).filter(x => x.tipo !== 'entrada').forEach(x => { const c = x.cat || 'Outros'; r[c] = (r[c] || 0) + x.valor; }); return r; };
  const faturasMes = ym => { const f = {}; itensDoMes(ym).filter(x => x.k === 'parc').forEach(x => { f[x.cartao] = (f[x.cartao] || 0) + x.valor; }); return f; };

  // Contas e faturas sem pagar que vencem no dia informado.
  function venceEm(dia) {
    const ym = dia.slice(0, 7), r = [];
    itensDoMes(ym).filter(x => (x.k === 'fixa' || x.k === 'divida') && x.tipo !== 'entrada' && !x.pago && x.data === dia).forEach(x => r.push({ desc: x.desc, valor: x.valor }));
    const fat = faturasMes(ym);
    st.cart.forEach(c => { if (fat[c.id] && !(c.pagas && c.pagas[ym]) && diaEm(ym, +c.vence) === dia) r.push({ desc: 'Fatura ' + nomeCartao(c), valor: fat[c.id] }); });
    return r;
  }
  return { itensDoMes, somaS, somaE, porCatMes, venceEm, parcelas };
}

module.exports = { criaCalc, hoje, addDias, ymAdd, nomeMes, brl };
