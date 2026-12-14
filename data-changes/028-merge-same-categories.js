// Owner's request (2026-12-14): "Cakes 1", "Cookies 1", "Drinks 1" and "Sauce" still show next to "Cakes", "Cookies",
// "Drinks" and "Sauces". Merge every category that is really the same one – a number at the end ("Cakes 1", "cakes_2",
// "Drinks (1)") or singular/plural ("Sauce"/"Sauces") – into the real one, the same way the app's 5.34 (samecat) shows them:
// recipes (a new number in the real category, the old one kept as an old number), "Also in" lists, recipes still waiting
// in the inboxes, and the list of added categories. If the real category has no code number yet, it takes over the other's,
// so those recipes keep their numbers. Plural wins over singular ("Sauces", as in 026). Pesach and Commercial are left alone.
const n2 = v => String(+v).padStart(2, '0');
const ORDER = ["Bread","Cakes","Cookies","Dairy","Desserts","Dips","Fish","Kugel","Meat","Miscellaneous","Pesach","Side Dish","Soups"];
const SPECIAL = /^(pesach|commercial)$/i;
const key = c => { const b = String(c).trim().replace(/[\s_-]*\(?\d{1,2}\)?$/, '').toLowerCase(); if (b.length < 2 || SPECIAL.test(b)) return '';
  return b.split(' ').map(w => w.replace(/ies$/, 'y').replace(/(ch|sh|x|ss)es$/, '$1').replace(/s$/, '')).join(' '); };
module.exports = async (db) => {
  const codesRef = db.collection('meta').doc('codes');
  const map = (await codesRef.get()).data() || {};
  const cats = map.cats || {}, added = map.added || [];
  const recs = await db.collection('recipes').get(), subs = await db.collection('submissions').get();
  const names = [...new Set([...Object.keys(cats), ...added, ...ORDER,
    ...recs.docs.flatMap(d => [d.data().c, ...(d.data().also || [])]), ...subs.docs.flatMap(d => [d.data().c, ...(d.data().also || [])])].filter(Boolean))];
  const count = c => recs.docs.filter(d => d.data().c === c && !d.data().deleted).length;
  const groups = new Map(); names.forEach(c => { const k = key(c); if (k) groups.set(k, [...(groups.get(k) || []), c]); });
  const merge = new Map(), takeover = new Set();
  groups.forEach(g => { if (g.length < 2) return;
    const best = [...g].sort((a, b) => (/\d\)?$/.test(a) - /\d\)?$/.test(b)) || (ORDER.includes(b) - ORDER.includes(a)) || (/s$/i.test(b) - /s$/i.test(a)) || (!!cats[b] - !!cats[a]) || (count(b) - count(a)) || a.length - b.length)[0];
    if (!cats[best]) { const k = g.find(c => c !== best && cats[c]); if (k) { cats[best] = cats[k]; takeover.add(best); } }
    g.forEach(c => { if (c !== best) merge.set(c, best); }); });
  if (!merge.size) return 'No categories with two names found – nothing to merge';
  const holds = await db.collection('codeholds').get().catch(() => ({ docs: [] }));
  const used = new Set([...recs.docs.flatMap(d => [d.data().code, ...(d.data().oldCodes || []).map(o => o.code)]), ...holds.docs.map(d => d.id)].filter(Boolean));
  const nextCode = base => { const p = '1' + n2(cats[base] || 99); let n = 0;
    used.forEach(c => { if (c.length === 6 && c.startsWith(p)) n = Math.max(n, +c.slice(3)); });
    const code = p + String(n + 1).padStart(3, '0'); used.add(code); return code; };
  const writes = []; let nr = 0, ns = 0, na = 0;
  for (const d of recs.docs) {
    const r = d.data(), up = {};
    if (merge.has(r.c)) { const to = merge.get(r.c); up.c = to;
      const sameCode = takeover.has(to) && cats[r.c] && cats[r.c] === cats[to];
      if (r.code && cats[to] && !sameCode) { up.oldCodes = [...(r.oldCodes || []), { code: r.code, at: Date.now() }].slice(-12); up.code = nextCode(to); }
      nr++; }
    if (Array.isArray(r.also) && r.also.some(x => merge.has(x))) { up.also = [...new Set(r.also.map(x => merge.get(x) || x))].filter(x => x !== (up.c || r.c)); na++; }
    if (Object.keys(up).length) writes.push(b => b.update(d.ref, up));
  }
  for (const d of subs.docs) {
    const x = d.data(), up = {};
    if (merge.has(x.c)) { up.c = merge.get(x.c); ns++; }
    if (Array.isArray(x.also) && x.also.some(y => merge.has(y))) up.also = [...new Set(x.also.map(y => merge.get(y) || y))].filter(y => y !== (up.c || x.c));
    if (Object.keys(up).length) writes.push(b => b.update(d.ref, up));
  }
  const newAdded = [...new Set(added.map(c => merge.get(c) || c))];
  writes.push(b => b.set(codesRef, { added: newAdded, cats }, { merge: true }));
  for (let i = 0; i < writes.length; i += 400) { const batch = db.batch(); writes.slice(i, i + 400).forEach(w => w(batch)); await batch.commit(); }
  return `Merged ${[...merge].map(([a, b]) => `"${a}" into "${b}"`).join(', ')}: ${nr} recipes, ${ns} waiting recipes, ${na} "Also in" lists`;
};
