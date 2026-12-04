// Owner's request (2026-12-03): Yoel Schlesinger used a reset code, but the reset stopped halfway – his name already
// points to his new sign-in, but his profile (no. 7, employee, permissions, phone…) was never copied to it, so he sees
// "Profile removed". (His iPad ran an old copy of the app.) Finish every reset stuck like that: for a name whose sign-in
// has no profile, copy the old profile with the same name to the new sign-in (all of it, marked `from` the old one so the
// app moves their recipes, photos and messages), remove the old profile, the used code and the old sign-in locks.
const keyOf = n => String(n || '').trim().replace(/\s+/g, ' ').toLowerCase();
module.exports = async (db) => {
  const [names, users] = await Promise.all([db.collection('names').get(), db.collection('users').get()]);
  const byId = new Map(users.docs.map(d => [d.id, d.data()]));
  const adminRef = db.collection('meta').doc('admin'), adminDoc = (await adminRef.get()).data() || {};
  const fixed = [], skipped = [];
  for (const n of names.docs) {
    const uid = (n.data() || {}).uid; if (!uid || byId.has(uid)) continue;
    const olds = users.docs.filter(d => d.id !== uid && keyOf(d.data().name) === n.id);
    if (olds.length !== 1) { if (olds.length) skipped.push(`${n.id} (${olds.length} old profiles)`); continue; }
    const old = olds[0], o = old.data();
    const copy = Object.assign({}, o, { from: old.id, was: o.was || [] }); delete copy.rc;
    await db.collection('users').doc(uid).set(copy);
    await db.collection('users').doc(old.id).delete();
    if (n.data().code) await db.collection('resets').doc(n.data().code).delete().catch(() => {});
    for (const [col, id] of [['numLocks', o.no ? String(o.no) : ''], ['phoneLocks', o.phone || '']]) {
      if (!id) continue; const l = await db.collection(col).doc(id).get(); if (l.exists && l.data().uid === old.id) await l.ref.delete(); }
    const si = await db.collection('signinIssues').doc(uid).get(); if (si.exists) await si.ref.delete();
    if (adminDoc.uid === old.id) await adminRef.set({ uid, name: o.name }, { merge: true });
    fixed.push(`${o.name}${o.no ? ' (no. ' + o.no + ')' : ''}`);
  }
  return fixed.length ? `Finished the stuck reset for ${fixed.join(', ')}${skipped.length ? `; left alone: ${skipped.join(', ')}` : ''}`
    : `No stuck resets found${skipped.length ? `; left alone: ${skipped.join(', ')}` : ''}`;
};
