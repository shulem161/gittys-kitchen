// Owner's request (2026-11-30): "Cookies 1" and "Cupcakes 1" are still there after 024 – made again by uploads since then,
// or only on recipes still waiting in the inboxes, which 024 didn't look at. Same merge as 024 ("Cookies 1" → "Cookies"),
// now also finding numbered categories on waiting recipes. A numbered category whose real one doesn't exist yet
// ("Cupcakes 1" with no "Cupcakes") is renamed to it, keeping its code number, so its recipes keep their numbers.
const n2 = v => String(+v).padStart(2, '0');
module.exports = async (db) => {
  const codesRef = db.collection('meta').doc('codes');
  const map = (await codesRef.get()).data() || {};
  const cats = map.cats || {}, added = map.added || [];
  const origCats = Object.keys(cats);
  const recs = await db.collection('recipes').get(), subs = await db.collection('submissions').get();
  const subCats = subs.docs.flatMap(d => [d.data().c, ...(d.data().also || [])]).filter(Boolean);
  const known = new Set([...Object.keys(cats), ...added, ...recs.docs.flatMap(d => [d.data().c, ...(d.data().also || [])]).filter(Boolean), ...subCats]);
  const lower = new Map([...known].filter(c => !/\d\)?$/.test(c)).map(c => [c.toLowerCase(), c]));
  const stripped = c => { const m = /^(.*?)[\s_-]*\(?\d{1,2}\)?$/.exec(String(c || '').trim()); return m && m[1] && m[1].trim().length > 1 && m[1].toLowerCase() !== String(c).toLowerCase() ? m[1].trim() : null; };
  const renamed = [];
  const baseOf = c => { const s = stripped(c); if (!s) return null; const b = lower.get(s.toLowerCase()); if (b) return b;
    // no real category yet: rename (keeps the code number)
    lower.set(s.toLowerCase(), s); if (cats[c] && !cats[s]) cats[s] = cats[c]; renamed.push(s); return s; };
  const merge = new Map([...known].map(c => [c, baseOf(c)]).filter(([c, b]) => b && b !== c));
  if (!merge.size) return 'No numbered duplicate categories found';
  // next free number in a category: above every number ever used there (recipes, old numbers, held numbers)
  const holds = await db.collection('codeholds').get().catch(() => ({ docs: [] }));
  const used = new Set([...recs.docs.flatMap(d => [d.data().code, ...(d.data().oldCodes || []).map(o => o.code)]), ...holds.docs.map(d => d.id)].filter(Boolean));
  const nextCode = base => { const p = '1' + n2(cats[base] || 99); let n = 0;
    used.forEach(c => { if (c.length === 6 && c.startsWith(p)) n = Math.max(n, +c.slice(3)); });
    const code = p + String(n + 1).padStart(3, '0'); used.add(code); return code; };
  const writes = []; let nr = 0, ns = 0, na = 0;
  for (const d of recs.docs) {
    const r = d.data(), up = {};
    if (merge.has(r.c)) { const to = merge.get(r.c); up.c = to; if (r.code && cats[to] && !renamed.includes(to)) { up.oldCodes = [...(r.oldCodes || []), { code: r.code, at: Date.now() }].slice(-12); up.code = nextCode(to); } nr++; }
    if (Array.isArray(r.also) && r.also.some(x => merge.has(x))) { up.also = [...new Set(r.also.map(x => merge.get(x) || x))].filter(x => x !== (up.c || r.c)); na++; }
    if (Object.keys(up).length) writes.push(b => b.update(d.ref, up));
  }
  for (const d of subs.docs) {
    const x = d.data(), up = {};
    if (merge.has(x.c)) { up.c = merge.get(x.c); ns++; }
    if (Array.isArray(x.also) && x.also.some(y => merge.has(y))) up.also = [...new Set(x.also.map(y => merge.get(y) || y))].filter(y => y !== (up.c || x.c));
    if (Object.keys(up).length) writes.push(b => b.update(d.ref, up));
  }
  const newAdded = [...new Set([...added.filter(c => !merge.has(c)), ...renamed.filter(c => !origCats.includes(c) || added.some(x => merge.get(x) === c))])];
  writes.push(b => b.set(codesRef, { added: newAdded, cats }, { merge: true }));
  for (let i = 0; i < writes.length; i += 400) { const batch = db.batch(); writes.slice(i, i + 400).forEach(w => w(batch)); await batch.commit(); }
  return `Merged ${[...merge].map(([a, b]) => `"${a}" into "${b}"`).join(', ')}: ${nr} recipes, ${ns} waiting recipes, ${na} "Also in" lists`;
};
