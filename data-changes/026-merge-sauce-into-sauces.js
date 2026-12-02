// Owner's request (2026-12-01): "Sauce" and "Sauces" are two categories for the same thing. Merge "Sauce" into "Sauces"
// (any capitals): recipes (with a new number in "Sauces", the old one kept as an old number), "Also in" lists, recipes
// still waiting in the inboxes, and the list of added categories. If there's no "Sauces" yet, "Sauce" is renamed to it and
// keeps its code number, so its recipes keep their numbers.
const n2 = v => String(+v).padStart(2, '0');
const FROM = 'sauce', TO = 'Sauces';
module.exports = async (db) => {
  const codesRef = db.collection('meta').doc('codes');
  const map = (await codesRef.get()).data() || {};
  const cats = map.cats || {}, added = map.added || [];
  const recs = await db.collection('recipes').get(), subs = await db.collection('submissions').get();
  const all = new Set([...Object.keys(cats), ...added, ...recs.docs.flatMap(d => [d.data().c, ...(d.data().also || [])]), ...subs.docs.flatMap(d => [d.data().c, ...(d.data().also || [])])].filter(Boolean));
  const froms = [...all].filter(c => c.trim().toLowerCase() === FROM);
  if (!froms.length) return 'No "Sauce" category found – nothing to merge';
  const target = [...all].find(c => c.trim().toLowerCase() === TO.toLowerCase()) || TO;
  const rename = !cats[target];   // no "Sauces" code yet: it takes over Sauce's code, recipes keep their numbers
  if (rename) { const k = froms.find(f => cats[f]); if (k) cats[target] = cats[k]; }
  const merge = new Map(froms.map(f => [f, target]));
  const holds = await db.collection('codeholds').get().catch(() => ({ docs: [] }));
  const used = new Set([...recs.docs.flatMap(d => [d.data().code, ...(d.data().oldCodes || []).map(o => o.code)]), ...holds.docs.map(d => d.id)].filter(Boolean));
  const nextCode = base => { const p = '1' + n2(cats[base] || 99); let n = 0;
    used.forEach(c => { if (c.length === 6 && c.startsWith(p)) n = Math.max(n, +c.slice(3)); });
    const code = p + String(n + 1).padStart(3, '0'); used.add(code); return code; };
  const writes = []; let nr = 0, ns = 0, na = 0;
  for (const d of recs.docs) {
    const r = d.data(), up = {};
    if (merge.has(r.c)) { up.c = target; if (r.code && cats[target] && !rename) { up.oldCodes = [...(r.oldCodes || []), { code: r.code, at: Date.now() }].slice(-12); up.code = nextCode(target); } nr++; }
    if (Array.isArray(r.also) && r.also.some(x => merge.has(x))) { up.also = [...new Set(r.also.map(x => merge.get(x) || x))].filter(x => x !== (up.c || r.c)); na++; }
    if (Object.keys(up).length) writes.push(b => b.update(d.ref, up));
  }
  for (const d of subs.docs) {
    const x = d.data(), up = {};
    if (merge.has(x.c)) { up.c = target; ns++; }
    if (Array.isArray(x.also) && x.also.some(y => merge.has(y))) up.also = [...new Set(x.also.map(y => merge.get(y) || y))].filter(y => y !== (up.c || x.c));
    if (Object.keys(up).length) writes.push(b => b.update(d.ref, up));
  }
  const wasAdded = added.some(c => merge.has(c));
  const newAdded = [...new Set([...added.filter(c => !merge.has(c)), ...(wasAdded && !added.includes(target) ? [target] : [])])];
  writes.push(b => b.set(codesRef, { added: newAdded, cats }, { merge: true }));
  for (let i = 0; i < writes.length; i += 400) { const batch = db.batch(); writes.slice(i, i + 400).forEach(w => w(batch)); await batch.commit(); }
  return `Merged ${froms.map(f => `"${f}"`).join(', ')} into "${target}"${rename ? ' (renamed, numbers kept)' : ''}: ${nr} recipes, ${ns} waiting recipes, ${na} "Also in" lists`;
};
