// Оценка изменения iRating по текущим позициям внутри класса.
// Формула — общеизвестная реконструкция расчёта iRacing (Elo-подобная, BR = 1600 / ln 2).

const BR = 1600 / Math.LN2;

function chance(a,b){
  // Numerically equivalent logistic form, stable even for large valid ratings.
  const odds=x=>x/BR+Math.log(-Math.expm1(-x/BR));
  return 1/(1+Math.exp(odds(b)-odds(a)));
}

// entries: [{carIdx, irating, position}] — позиции 1..N внутри класса
// Возвращает Map carIdx -> целое изменение iRating
function estimateIratingDeltas(entries) {
  const list = Array.isArray(entries)?entries:[];
  const n = list.length;
  const out = new Map();
  // Do not filter an incomplete or unclassified class into a different race.
  // Every participant must have a credible rating and a unique rank 1..N.
  if(n<2||list.some(e=>!Number.isSafeInteger(e?.carIdx)||e.carIdx<0||!Number.isSafeInteger(e.irating)||e.irating<=0||!Number.isSafeInteger(e.position)||e.position<1||e.position>n)||new Set(list.map(e=>e.carIdx)).size!==n||new Set(list.map(e=>e.position)).size!==n)return out;
  for (const e of list) {
    let expected = -0.5; // шанс «обыграть самого себя» = 0.5, вычитаем
    for (const o of list) expected += chance(e.irating, o.irating);
    const fudge = (n / 2 - e.position) / 100;
    const delta = ((n - e.position - expected - fudge) * 200) / n;
    out.set(e.carIdx, Math.round(delta));
  }
  return out;
}

module.exports = { estimateIratingDeltas };
