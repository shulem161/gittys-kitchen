// READ-ONLY CHECK (owner's request, 2026-12-14): "go over Gitty Schlesinger's profile and make sure she can do everything –
// only check, don't change". Nothing is written except the usual "done" mark in meta/dataChanges. The repo is public, so the
// report shows no email, phone or account number – only yes/no facts, permissions and dates.
module.exports = async (db, admin) => {
  const users = await db.collection('users').get();
  const hits = users.docs.filter(d => /gitt?y|gita|gitti/i.test(String(d.data().name || '')) && /schles/i.test(String(d.data().name || '')));
  if (!hits.length) return 'No account named like "Gitty Schlesinger" was found';
  const meta = id => db.collection('meta').doc(id).get().then(x => x.data() || {});
  const [emp, feats] = await Promise.all([meta('employees'), meta('features')]);
  const day = t => t ? new Date(+t || t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'never';
  const out = [];
  for (const d of hits) {
    const u = d.data(), uid = d.id, key = String(u.name || '').trim().toLowerCase();
    const has = async (col, id) => id ? (await db.collection(col).doc(String(id)).get()).exists : false;
    let auth = null; try { auth = await admin.auth().getUser(uid); } catch (e) { auth = null; }
    const nameDoc = (await db.collection('names').doc(key).get()).data() || {};
    const q = async (col, field) => (await db.collection(col).where(field, '==', uid).get()).size;
    const resets = (await db.collection('resets').where('uid', '==', uid).get()).docs.map(x => x.data());
    const issue = (await db.collection('signinIssues').doc(uid).get()).data();
    const facts = {
      status: u.status || '?', role: u.role || 'employee/member', linkOnly: !!u.linkOnly,
      nameOwnsAccount: nameDoc.uid === uid, nameLock: !!nameDoc.lock, numberLock: await has('numLocks', u.no), phoneLock: await has('phoneLocks', u.phone),
      hasEmail: !!u.email, hasPhone: !!u.phone, hasNumber: !!u.no,
      signIn: auth ? `account ok, ${auth.disabled ? 'DISABLED' : 'enabled'}, email verified: ${auth.emailVerified ? 'yes' : 'no'}, last sign-in ${day(Date.parse(auth.metadata.lastSignInTime))}, last active ${day(Date.parse(auth.metadata.lastRefreshTime || auth.metadata.lastSignInTime))}` : 'NO sign-in account found',
      ownPermissions: u.perms || {}, upgradeAsk: u.upgradeAsk || null,
      openResetCodes: resets.filter(x => !x.used && (!x.expires || x.expires > Date.now())).length,
      signInProblem: issue ? `${issue.kind} at ${day(issue.at)}` : 'none',
      drafts: await q('drafts', 'uid'), waitingRecipes: await q('submissions', 'uid'), menus: await q('menus', 'uid'),
      favorites: (u.favs || []).length,
    };
    out.push(`account ${uid.slice(0, 6)}…: ${JSON.stringify(facts)}`);
  }
  const on = feats.on || {};
  out.push(`Employee settings (everyone): ${JSON.stringify(emp.allow || {})}`);
  out.push(`Updates approved (${Object.keys(on).length}): ${Object.entries(on).map(([k, v]) => k + '=' + (v === true ? 'all' : v)).join(',')}`);
  return out.join(' | ').slice(0, 9000);
};
