// Checks firestore.rules in the Firestore emulator (no live data is touched).
// Run: npx firebase emulators:exec --only firestore --project demo-gk "node tests/rules-test.mjs"
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, query, collection, where, writeBatch } from 'firebase/firestore';
import { readFileSync } from 'fs';

process.on('unhandledRejection', e => { console.log('::warning::CRASH ' + String(e && e.message || e).split('\n').slice(0, 3).join(' | ').slice(0, 400)); process.exit(1); });
const env = await initializeTestEnvironment({
  projectId: 'demo-gk',
  firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
});
let pass = 0, fail = 0;
const check = async (name, p) => { try { await p; pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, '→', String(e.message).replace(/\s+/g, ' ').slice(0, 600)); console.log('::warning::FAIL ' + name + ' → ' + e.message.split('\n')[0].slice(0, 200)); } };

await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  const user = (uid, name, status) => setDoc(doc(d, 'users', uid), { name, status, created: 1, favs: [] });
  await setDoc(doc(d, 'names', 'shulem schlesinger'), { uid: 'admin', email: 'a@x' }); await user('admin', 'Shulem Schlesinger', 'approved');
  await setDoc(doc(d, 'names', 'gitty'), { uid: 'gitty', email: 'g@x' }); await user('gitty', 'Gitty', 'approved');
  await setDoc(doc(d, 'names', 'malky klein'), { uid: 'malky', email: 'm@x' }); await user('malky', 'Malky Klein', 'approved');
  await setDoc(doc(d, 'names', 'new one'), { uid: 'newbie', email: 'n@x' }); await user('newbie', 'New One', 'pending');
});
const G = env.authenticatedContext('gitty').firestore();
const N = env.authenticatedContext('newbie').firestore();
const A = env.authenticatedContext('admin').firestore();

// Renaming the right way
await check('member can claim a free new name', assertSucceeds(setDoc(doc(G, 'names', 'gitty schlesinger'), { uid: 'gitty', email: 'g@x' })));
await check('member can change own name once the new name points to them', assertSucceeds(updateDoc(doc(G, 'users', 'gitty'), { name: 'Gitty Schlesinger', was: ['Gitty'] })));
await check('member can let go of the old name', assertSucceeds(deleteDoc(doc(G, 'names', 'gitty'))));
await check('member can change capital letters only', assertSucceeds(updateDoc(doc(G, 'users', 'gitty'), { name: 'gitty schlesinger' })));
await check('favorites still save', assertSucceeds(updateDoc(doc(G, 'users', 'gitty'), { favs: ['r-x'] })));
await check('a member can keep their recently opened recipes with their account', assertSucceeds(updateDoc(doc(G, 'users', 'gitty'), { opened: ['r-x', 'r-y'] })));
await check("…but not a huge list", assertFails(updateDoc(doc(G, 'users', 'gitty'), { opened: Array.from({length: 31}, (_, i) => 'r-' + i) })));
await check('a member keeps their own grocery list, Today list and settings with their account', assertSucceeds(setDoc(doc(G, 'mine', 'gitty'), { 'u:grocery': '{"items":[]}', at: 1 }, { merge: true })));
await check("…and nobody else can read or change them", assertFails(getDoc(doc(A, 'mine', 'gitty'))));
await check('a member can save their own settings', assertSucceeds(updateDoc(doc(G, 'users', 'gitty'), { prefs: { todoDays: 7 } })));
await check("…but can't sneak a role in with them", assertFails(updateDoc(doc(G, 'users', 'gitty'), { prefs: { todoDays: 3 }, role: 'admin' })));

// Things that must be refused
await check("can't take another member's name", assertFails(setDoc(doc(G, 'names', 'malky klein'), { uid: 'gitty', email: 'g@x' })));
await check("can't switch to a name that points to someone else", assertFails(updateDoc(doc(G, 'users', 'gitty'), { name: 'Malky Klein' })));
await check("can't become the admin by name", assertFails(updateDoc(doc(G, 'users', 'gitty'), { name: 'Shulem Schlesinger' })));
await check("can't approve yourself while renaming", assertFails(updateDoc(doc(N, 'users', 'newbie'), { name: 'New One', status: 'approved' })));
await check("can't sneak a status change into a rename", assertFails(updateDoc(doc(G, 'users', 'gitty'), { name: 'gitty schlesinger', status: 'denied' })));
await check("a member waiting for approval can't rename", (async () => {
  await assertSucceeds(setDoc(doc(N, 'names', 'brand new'), { uid: 'newbie', email: 'n@x' }));
  await assertFails(updateDoc(doc(N, 'users', 'newbie'), { name: 'Brand New' }));
})());
await check("can't rename someone else", assertFails(updateDoc(doc(G, 'users', 'malky'), { name: 'Gitty Schlesinger' })));
await check('admin keeps admin rights', assertSucceeds(updateDoc(doc(A, 'users', 'malky'), { status: 'approved' })));
await check('admin still recognised by name', assertSucceeds(getDoc(doc(A, 'users', 'gitty'))));

// Admin by account (meta/admin), after the admin's rename to "Shulem"
const M = env.authenticatedContext('malky').firestore();
await check("members can't make themselves admin", assertFails(setDoc(doc(M, 'meta', 'admin'), { uid: 'malky', name: 'Malky' })));
await check('admin can save who the admin is', assertSucceeds(setDoc(doc(A, 'meta', 'admin'), { uid: 'admin', name: 'Shulem' })));
await check('anyone can see the admin name', assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'meta', 'admin'))));
await check("admin can't hand admin to someone else by mistake", assertFails(setDoc(doc(A, 'meta', 'admin'), { uid: 'malky', name: 'Malky' })));
await check('admin can claim the short name', assertSucceeds(setDoc(doc(A, 'names', 'shulem'), { uid: 'admin', email: 'a@x' })));
await check('admin can rename self', assertSucceeds(updateDoc(doc(A, 'users', 'admin'), { name: 'Shulem', was: ['Shulem Schlesinger'] })));
await check('admin keeps rights after rename', assertSucceeds(updateDoc(doc(A, 'users', 'malky'), { status: 'approved' })));
await check('admin still sees all members', assertSucceeds(getDoc(doc(A, 'users', 'malky'))));
await check('admin can still edit recipes', assertSucceeds(setDoc(doc(A, 'recipes', 'r-test'), { t: 'Test', c: 'Cakes' })));
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'names', 'shulem schlesinger'), { uid: 'malky', email: 'm@x' }); });
await check('owning the old admin name no longer makes you admin', assertFails(setDoc(doc(M, 'recipes', 'r-test2'), { t: 'X', c: 'Cakes' })));
await check("members still can't edit recipes", assertFails(setDoc(doc(G, 'recipes', 'r-test3'), { t: 'X', c: 'Cakes' })));

// ---------- Password reset and recovery codes ----------
await env.clearFirestore();
const DAY = 86400000, now = Date.now();
await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  const u = (uid, name, status, extra) => Promise.all([setDoc(doc(d, 'users', uid), Object.assign({ name, status, created: 1, favs: ['r-a'] }, extra || {})), setDoc(doc(d, 'names', name.toLowerCase()), { uid, email: uid + '@x' })]);
  await setDoc(doc(d, 'meta', 'admin'), { uid: 'admin', name: 'Shulem' });
  await u('admin', 'Shulem', 'approved'); await u('rivky', 'Rivky', 'approved'); await u('other', 'Other', 'approved'); await u('pend', 'Pend', 'pending');
  await setDoc(doc(d, 'resets', 'OLDCODE2'), { key: 'other', uid: 'other', by: 'admin', created: 1, expires: 1 });
  await setDoc(doc(d, 'resets', 'ADMINSELFCODE'), { key: 'shulem', uid: 'admin', by: 'self', created: 1, expires: null });
  await setDoc(doc(d, 'resets', 'PENDCODE'), { key: 'pend', uid: 'pend', by: 'admin', created: 1, expires: now + DAY });
});
const as = uid => env.authenticatedContext(uid).firestore();
const AD = as('admin'), RV = as('rivky'), OT = as('other');
const code = (key, uid, by, expires) => ({ key, uid, by, created: now, expires });
await check('admin can make a reset code', assertSucceeds(setDoc(doc(AD, 'resets', 'ABCDEFGH'), code('rivky', 'rivky', 'admin', now + 2 * DAY))));
await check("admin code can't last more than 3 days", assertFails(setDoc(doc(AD, 'resets', 'LONGLONG'), code('rivky', 'rivky', 'admin', now + 10 * DAY))));
await check("admin code must match the member's name", assertFails(setDoc(doc(AD, 'resets', 'MISMATCH'), code('rivky', 'other', 'admin', now + DAY))));
await check("members can't make reset codes for others", assertFails(setDoc(doc(OT, 'resets', 'OTHERCODE'), code('rivky', 'rivky', 'admin', now + DAY))));
await check("members can't make recovery codes for others", assertFails(setDoc(doc(OT, 'resets', 'SELFFOROTHER'), code('rivky', 'rivky', 'self', null))));
await check('member can make own recovery code', assertSucceeds(setDoc(doc(RV, 'resets', 'RIVKYSELFCODE'), code('rivky', 'rivky', 'self', null))));
await check('recovery codes must be long', assertFails(setDoc(doc(RV, 'resets', 'SHORT123'), code('rivky', 'rivky', 'self', null))));
await check('member can note their recovery code', assertSucceeds(updateDoc(doc(RV, 'users', 'rivky'), { rc: 'RIVKYSELFCODE', rcAt: now })));
await check('a code can be checked by someone who knows it', assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'resets', 'ABCDEFGH'))));
await check("codes can't be listed", assertFails((await import('firebase/firestore')).getDocs((await import('firebase/firestore')).collection(env.unauthenticatedContext().firestore(), 'resets'))));
const R2 = as('rivky2');
await check('wrong code is refused', assertFails(setDoc(doc(R2, 'names', 'rivky'), { uid: 'rivky2', email: 'r2@x', code: 'WRONGCODE' })));
await check("another member's code is refused", assertFails(setDoc(doc(R2, 'names', 'rivky'), { uid: 'rivky2', email: 'r2@x', code: 'OLDCODE2' })));
await check('valid code moves the name to the new sign-in', assertSucceeds(setDoc(doc(R2, 'names', 'rivky'), { uid: 'rivky2', email: 'r2@x', code: 'ABCDEFGH' })));
await check('new sign-in can read the old profile', assertSucceeds(getDoc(doc(R2, 'users', 'rivky'))));
await check("someone else can't copy the profile", assertFails(setDoc(doc(as('x'), 'users', 'x'), { name: 'Rivky', status: 'approved', created: 1, favs: [], was: [], from: 'rivky' })));
await check('new sign-in copies the profile, still approved', assertSucceeds(setDoc(doc(R2, 'users', 'rivky2'), { name: 'Rivky', status: 'approved', created: 1, favs: ['r-a'], was: [], from: 'rivky' })));
await check('new sign-in removes the old profile', assertSucceeds(deleteDoc(doc(R2, 'users', 'rivky'))));
await check('new sign-in clears the used code', assertSucceeds(deleteDoc(doc(R2, 'resets', 'ABCDEFGH'))));
await check('old recovery code no longer works after a reset', assertFails(setDoc(doc(as('rivky3'), 'names', 'rivky'), { uid: 'rivky3', email: 'r3@x', code: 'RIVKYSELFCODE' })));
await check('expired code is refused', assertFails(setDoc(doc(as('other2'), 'names', 'other'), { uid: 'other2', email: 'o2@x', code: 'OLDCODE2' })));
const P2 = as('pend2');
await check('waiting member can use a code', assertSucceeds(setDoc(doc(P2, 'names', 'pend'), { uid: 'pend2', email: 'p2@x', code: 'PENDCODE' })));
await check("a reset can't approve someone", assertFails(setDoc(doc(P2, 'users', 'pend2'), { name: 'Pend', status: 'approved', created: 1, favs: [], was: [], from: 'pend' })));
await check('a reset keeps them waiting', assertSucceeds(setDoc(doc(P2, 'users', 'pend2'), { name: 'Pend', status: 'pending', created: 1, favs: [], was: [], from: 'pend' })));
const A2 = as('admin2');
await check('admin can use own recovery code', assertSucceeds(setDoc(doc(A2, 'names', 'shulem'), { uid: 'admin2', email: 'a2@x', code: 'ADMINSELFCODE' })));
await check('admin copies own profile', assertSucceeds(setDoc(doc(A2, 'users', 'admin2'), { name: 'Shulem', status: 'approved', created: 1, favs: [], was: [], from: 'admin' })));
await check("a random member can't take over admin", assertFails(setDoc(doc(OT, 'meta', 'admin'), { uid: 'other', name: 'Other' })));
await check('admin moves admin to the new sign-in', assertSucceeds(setDoc(doc(A2, 'meta', 'admin'), { uid: 'admin2', name: 'Shulem' })));
await check('admin has full rights on the new sign-in', assertSucceeds(updateDoc(doc(A2, 'users', 'other'), { status: 'approved' })));
await check('the old admin sign-in is no longer admin', assertFails(setDoc(doc(AD, 'recipes', 'r-z'), { t: 'X', c: 'Cakes' })));

// ---------- Recipe requests ----------
const rq = (uid, extra) => Object.assign({ uid, byName: 'X', items: [{ ask: 'kugel', found: [] }], text: 'kugel', photo: '', status: 'open', reply: '', recipeId: '', created: 1 }, extra || {});
await check('member can ask for a recipe', assertSucceeds(setDoc(doc(OT, 'requests', 'q1'), rq('other'))));
await check("can't ask in someone else's name", assertFails(setDoc(doc(OT, 'requests', 'q2'), rq('rivky2'))));
await check("can't send a request already answered", assertFails(setDoc(doc(OT, 'requests', 'q3'), rq('other', { status: 'done' }))));
await check("can't send a huge photo", assertFails(setDoc(doc(OT, 'requests', 'q4'), rq('other', { photo: 'x'.repeat(130000) }))));
await check("other members can't read it", assertFails(getDoc(doc(as('rivky2'), 'requests', 'q1'))));
await check('admin can read and answer it', assertSucceeds(updateDoc(doc(A2, 'requests', 'q1'), { status: 'done', reply: 'Added!' })));
await check("member can't mark it answered", assertFails(updateDoc(doc(OT, 'requests', 'q1'), { status: 'done' })));
await check('member can delete own request', assertSucceeds(deleteDoc(doc(OT, 'requests', 'q1'))));

// ---------- Roles: owner, admin, employee, public ----------
await env.clearFirestore();
await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  const u = (uid, name, status, role) => Promise.all([setDoc(doc(d, 'users', uid), Object.assign({ name, status, created: 1, favs: [] }, role ? { role } : {})), setDoc(doc(d, 'names', name.toLowerCase()), { uid, email: uid + '@x' })]);
  await setDoc(doc(d, 'meta', 'admin'), { uid: 'own', name: 'Shulem' });
  await u('own', 'Shulem', 'approved'); await u('adm', 'Adm', 'approved', 'admin'); await u('adm2', 'Adm Two', 'approved', 'admin');
  await u('emp', 'Emp', 'approved', 'employee'); await u('pub', 'Pub', 'approved', 'public');
  await u('ed', 'Ed', 'approved', 'employee'); await setDoc(doc(d, 'users', 'ed'), { perms: { edit: true, photos: false } }, { merge: true });
  await u('rev', 'Rev', 'approved', 'employee'); await setDoc(doc(d, 'users', 'rev'), { perms: { review: true, answer: true } }, { merge: true }); await u('norole', 'No Role', 'approved'); await u('wait', 'Wait', 'pending');
  await setDoc(doc(d, 'meta', 'public'), { allow: { requests: false, photos: false }, cats: {} });
  await setDoc(doc(d, 'recipes', 'r-pub'), { t: 'Shown', c: 'Cakes', pub: true });
  await setDoc(doc(d, 'recipes', 'r-hid'), { t: 'Hidden', c: 'Cakes', pub: false });
  await setDoc(doc(d, 'recipes', 'r-old'), { t: 'No setting', c: 'Cakes' });
  await setDoc(doc(d, 'feedback', 'f1'), { uid: 'pub', status: 'new', reply: '', text: 'Hi' });
});
const OWN = as('own'), ADM = as('adm'), EMP = as('emp'), PUB = as('pub'), NOR = as('norole');
const fs = await import('firebase/firestore');
await check('employee reads every recipe', assertSucceeds(getDoc(doc(EMP, 'recipes', 'r-hid'))));
await check('public member reads a shown recipe', assertSucceeds(getDoc(doc(PUB, 'recipes', 'r-pub'))));
await check("public member can't read a hidden recipe", assertFails(getDoc(doc(PUB, 'recipes', 'r-hid'))));
await check("public member can't read a recipe with no setting", assertFails(getDoc(doc(PUB, 'recipes', 'r-old'))));
await check('a profile with no role counts as public', assertFails(getDoc(doc(NOR, 'recipes', 'r-hid'))));
await check('public member can list shown recipes', assertSucceeds(fs.getDocs(fs.query(fs.collection(PUB, 'recipes'), fs.where('pub', '==', true)))));
await check("public member can't list all recipes", assertFails(fs.getDocs(fs.collection(PUB, 'recipes'))));
await check("employee can't edit recipes", assertFails(updateDoc(doc(EMP, 'recipes', 'r-pub'), { t: 'X' })));
await check('admin can edit recipes', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-pub'), { t: 'Shown!' })));
await check('admin can hide a recipe from the public', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-pub'), { pub: false })));
const sub = uid => ({ uid, status: 'pending', stage: 'proof', t: 'Idea', c: 'Cakes' });
await check('employee can suggest a recipe', assertSucceeds(setDoc(doc(EMP, 'submissions', 's1'), sub('emp'))));
// Per-person employee permissions
await check('employee can request', assertSucceeds(setDoc(doc(EMP, 'requests', 'q8'), rq('emp'))));
const ED = as('ed'), REV = as('rev');
await check("only admins edit: even an employee with the old edit permission can't", assertFails(updateDoc(doc(ED, 'recipes', 'r-hid'), { t: 'Hidden, edited' })));
await check("…but can't show it to the public", assertFails(updateDoc(doc(ED, 'recipes', 'r-hid'), { pub: true })));
await check('…nor add a recipe directly', assertFails(setDoc(doc(ED, 'recipes', 'r-new'), { t: 'New', c: 'Cakes', pub: true })));
await check("…but not one that breaks its category's setting", assertFails(setDoc(doc(ED, 'recipes', 'r-new2'), { t: 'New', c: 'Cakes', pub: false })));
await check('an everyday permission can be switched off for one person', assertFails(setDoc(doc(ED, 'photos', 'p8'), { uid: 'ed', status: 'pending', img: 'x', thumb: 'x', recipeId: 'r-pub' })));
await check('…while other employees keep it', assertSucceeds(setDoc(doc(EMP, 'photos', 'p7'), { uid: 'emp', status: 'pending', img: 'x', thumb: 'x', recipeId: 'r-pub' })));
await check('employee allowed to approve sees all suggestions', assertSucceeds(getDoc(doc(REV, 'submissions', 's1'))));
await check('…and can approve one', assertSucceeds(updateDoc(doc(REV, 'submissions', 's1'), { status: 'approved' })));
await check('…and can approve a photo', assertSucceeds(updateDoc(doc(REV, 'photos', 'p7'), { status: 'approved' })));
await check('…and answer requests', assertSucceeds(updateDoc(doc(REV, 'requests', 'q8'), { status: 'done', reply: 'Added' })));
await check("…but can't read comments (not allowed)", assertFails(getDoc(doc(REV, 'feedback', 'f1'))));
await check("employee allowed to edit can't approve suggestions", assertFails(updateDoc(doc(ED, 'submissions', 's1'), { status: 'denied' })));
await check("employees can't grant themselves permissions", assertFails(updateDoc(doc(EMP, 'users', 'emp'), { perms: { edit: true } })));
await check('admin can grant one employee a permission', assertSucceeds(updateDoc(doc(ADM, 'users', 'emp'), { perms: { inbox: true } })));
await check('…and then that employee can read comments', assertSucceeds(getDoc(doc(EMP, 'feedback', 'f1'))));
// Duplicate recipes: only admins
await check('admin can mark recipes as not duplicates', assertSucceeds(setDoc(doc(ADM, 'meta', 'dupes'), { ignore: ['r-a|r-b'] })));
await check("employees can't see or change the duplicates list", assertFails(getDoc(doc(EMP, 'meta', 'dupes'))));
// Moving recipes between categories, and requests to go live
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'users', 'ed'), { perms: { edit: false, move: true } }, { merge: true }); });
await check("employees can't move recipes themselves, even with the old move permission", assertFails(updateDoc(doc(ED, 'recipes', 'r-pub'), { c: 'Bread', sec: '', code: 'A099', history: [], updated: 1 })));
await check('…they ask an admin instead', assertSucceeds(setDoc(doc(ED, 'golive', 'mv1'), { uid: 'ed', byName: 'Ed', rid: 'r-pub', title: 'X', status: 'open', created: 1, kind: 'move', to: 'Cakes', sec: '', from: 'Bread' })));
await check("…but can't change anything else that way", assertFails(updateDoc(doc(ED, 'recipes', 'r-pub'), { c: 'Cakes', t: 'Renamed' })));
await check("an employee without that permission can't move recipes", assertFails(updateDoc(doc(EMP, 'recipes', 'r-pub'), { c: 'Cakes', code: 'B099' })));
const gl = uid => ({ uid, byName: 'X', rid: 'r-hid', title: 'Hidden', status: 'open', created: 1 });
await check('an employee can ask for a recipe to go live', assertSucceeds(setDoc(doc(EMP, 'golive', 'g1'), gl('emp'))));
await check("…not in someone else's name", assertFails(setDoc(doc(EMP, 'golive', 'g2'), gl('ed'))));
await check("public members can't ask", assertFails(setDoc(doc(PUB, 'golive', 'g3'), gl('pub'))));
await check("the employee can't approve it", assertFails(updateDoc(doc(EMP, 'golive', 'g1'), { status: 'approved' })));
await check('an admin can approve it', assertSucceeds(updateDoc(doc(ADM, 'golive', 'g1'), { status: 'approved' })));
// Calendars and menus: each person's own; menus can be shared
await check('a member can save their own calendar', assertSucceeds(setDoc(doc(EMP, 'plans', 'emp'), { days: { '2026-10-30': [{ k: 'a', meal: 'Supper', rid: 'r-pub', x: 1, done: false }] } })));
await check("nobody else can read someone's calendar", assertFails(getDoc(doc(PUB, 'plans', 'emp'))));
await check("…except an admin using Log in as", assertSucceeds(getDoc(doc(ADM, 'plans', 'emp'))));
const mn = (uid, shared) => ({ uid, ownerName: 'X', name: 'Friday night', items: [{ rid: 'r-pub', x: 1, course: 'Fish' }], shared, sharedNames: [] });
await check('a member can make a menu', assertSucceeds(setDoc(doc(EMP, 'menus', 'm1'), mn('emp', ['pub']))));
await check("can't make a menu in someone else's name", assertFails(setDoc(doc(EMP, 'menus', 'm2'), mn('pub', []))));
await check('the person it is shared with can read it', assertSucceeds(getDoc(doc(PUB, 'menus', 'm1'))));
await check('…and find it in a list of menus shared with them', assertSucceeds(fs.getDocs(fs.query(fs.collection(PUB, 'menus'), fs.where('shared', 'array-contains', 'pub')))));
await check("…but can't change it", assertFails(updateDoc(doc(PUB, 'menus', 'm1'), { name: 'Mine now' })));
await check("…or delete it", assertFails(deleteDoc(doc(PUB, 'menus', 'm1'))));
await check("someone it isn't shared with can't read it", assertFails(getDoc(doc(as('rev'), 'menus', 'm1'))));
await check("…or list all menus", assertFails(fs.getDocs(fs.collection(as('rev'), 'menus'))));
await check('the owner can change it', assertSucceeds(updateDoc(doc(EMP, 'menus', 'm1'), { name: 'Shabbos night' })));
await check("the owner can't hand it to someone else", assertFails(updateDoc(doc(EMP, 'menus', 'm1'), { uid: 'pub' })));
await check('the owner can delete it', assertSucceeds(deleteDoc(doc(EMP, 'menus', 'm1'))));
// Signing up with an email that must be confirmed
const S1 = env.authenticatedContext('s1', { email: 's1@x.com', email_verified: false }).firestore();
const S1ok = env.authenticatedContext('s1', { email: 's1@x.com', email_verified: true }).firestore();
const S2 = env.authenticatedContext('s2', { email: 's2@x.com', email_verified: false }).firestore();
await check('a new sign-up claims a name without storing the email there', assertSucceeds(setDoc(doc(S1, 'names', 'sara one'), { uid: 's1', email: '' })));
await check('…and saves a profile waiting for email confirmation', assertSucceeds(setDoc(doc(S1, 'users', 's1'), { name: 'Sara One', status: 'unverified', created: 1, favs: [], email: 's1@x.com' })));
await check("…with someone else's email: refused", assertFails(setDoc(doc(S1, 'users', 's1'), { name: 'Sara One', status: 'unverified', created: 1, favs: [], email: 'boss@x.com' })));
await setDoc(doc(S2, 'names', 'sara two'), { uid: 's2', email: '' }).catch(() => {});
await check("an unconfirmed email can't go straight to waiting for approval", assertFails(setDoc(doc(S2, 'users', 's2'), { name: 'Sara Two', status: 'pending', created: 1, favs: [], email: 's2@x.com' })));
await check("…or move there before the link is tapped", assertFails(updateDoc(doc(S1, 'users', 's1'), { status: 'pending' })));
await check('after the link is tapped it asks to join', assertSucceeds(updateDoc(doc(S1ok, 'users', 's1'), { status: 'pending' })));
await check("…but can't approve itself", assertFails(updateDoc(doc(S1ok, 'users', 's1'), { status: 'approved' })));
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'names', 'em one'), { uid: 'em1', email: 'mabc@gittys-kitchen.app' });
  await setDoc(doc(d, 'users', 'em1'), { name: 'Em One', status: 'approved', created: 1, favs: [] }); });
await check("others can't clear someone's sign-in on their name", assertFails(setDoc(doc(S2, 'names', 'em one'), { uid: 's2', email: '' })));
const GM = env.authenticatedContext('em1', { email: 'em1@x.com', email_verified: true }).firestore();
await check('a member who confirmed a new email saves it', assertSucceeds(updateDoc(doc(GM, 'users', 'em1'), { email: 'em1@x.com' })));
await check("…but not an email they didn't confirm", assertFails(updateDoc(doc(GM, 'users', 'em1'), { email: 'other@x.com' })));
await check('…and switches their name to email sign-in', assertSucceeds(setDoc(doc(GM, 'names', 'em one'), { uid: 'em1', email: '' })));
// Phone notices and who hears about recipe requests
await check('a member can turn on their own phone notices', assertSucceeds(setDoc(doc(EMP, 'notify', 'emp'), { topic: 'gk-0123456789abcdef0123' })));
await check("…not for someone else", assertFails(setDoc(doc(EMP, 'notify', 'adm'), { topic: 'gk-0123456789abcdef0123' })));
await check("a customer can't read a team member's notice channel", assertFails(getDoc(doc(PUB, 'notify', 'emp'))));
await check('…the team can, to send them a notice', assertSucceeds(getDoc(doc(ADM, 'notify', 'emp'))));
await check('the member can turn it off', assertSucceeds(deleteDoc(doc(EMP, 'notify', 'emp'))));
await check('admins set who hears about requests', assertSucceeds(setDoc(doc(ADM, 'meta', 'reqwatch'), { uids: ['adm', 'emp'] })));
await check("employees can't", assertFails(setDoc(doc(EMP, 'meta', 'reqwatch'), { uids: ['emp'] })));
await check('customers can read it', assertSucceeds(getDoc(doc(PUB, 'meta', 'reqwatch'))));
await setDoc(doc(EMP, 'notify', 'emp'), { topic: 'gk-0123456789abcdef0123' });
await check('…and may read the notice channel of someone who hears about requests', assertSucceeds(getDoc(doc(PUB, 'notify', 'emp'))));
await deleteDoc(doc(EMP, 'notify', 'emp'));
// Log in as: employees allowed to may look in as customers only
await setDoc(doc(PUB, 'plans', 'pub'), { days: {} });
await check("an employee can't look at a customer's profile unless allowed", assertFails(getDoc(doc(as('ed'), 'users', 'pub'))));
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'users', 'ed'), { perms: { viewas: true } }, { merge: true }); });
await check("…once allowed, they can", assertSucceeds(getDoc(doc(as('ed'), 'users', 'pub'))));
await check("…and the customer's calendar", assertSucceeds(getDoc(doc(as('ed'), 'plans', 'pub'))));
await check("…but not another employee's profile", assertFails(getDoc(doc(as('ed'), 'users', 'emp'))));
await check("…or calendar", assertFails(getDoc(doc(as('ed'), 'plans', 'emp'))));
await check('admins keep the customer list for them', assertSucceeds(setDoc(doc(ADM, 'meta', 'customers'), { list: [{ uid: 'pub', name: 'Pub' }] })));
await check('…which they can read', assertSucceeds(getDoc(doc(as('ed'), 'meta', 'customers'))));
await check("…and other employees can't", assertFails(getDoc(doc(EMP, 'meta', 'customers'))));
// Member numbers never change
await check('an admin gives a member their number', assertSucceeds(updateDoc(doc(ADM, 'users', 'pub'), { no: 1005 })));
await check("…which nobody can change, not even the owner", assertFails(updateDoc(doc(OWN, 'users', 'pub'), { no: 1006 })));
await check("…or take away", assertFails(setDoc(doc(OWN, 'users', 'pub'), { name: 'Pub', status: 'approved', created: 1, favs: [] })));
await check("the member can't give themselves one", assertFails(updateDoc(doc(EMP, 'users', 'emp'), { no: 1001 })));
// Likes and dislikes
const rt = (uid, v, reason) => ({ rid: 'r-pub', uid, name: 'X', v, reason: reason || '', text: '', at: 1 });
await check('a customer can like a recipe', assertSucceeds(setDoc(doc(PUB, 'ratings', 'r-pub_pub'), rt('pub', 1))));
await check("…not in someone else's name", assertFails(setDoc(doc(PUB, 'ratings', 'r-pub_emp'), rt('emp', 1))));
await check('a dislike needs a reason from the list', assertFails(setDoc(doc(PUB, 'ratings', 'r-pub_pub'), rt('pub', -1, 'meh'))));
await check('…and is saved with one', assertSucceeds(setDoc(doc(PUB, 'ratings', 'r-pub_pub'), rt('pub', -1, 'unclear'))));
await check('admins see all of them', assertSucceeds(fs.getDocs(fs.query(fs.collection(ADM, 'ratings'), fs.where('rid', '==', 'r-pub')))));
await check("employees can't unless allowed", assertFails(fs.getDocs(fs.query(fs.collection(EMP, 'ratings'), fs.where('rid', '==', 'r-pub')))));
await check("…or read someone's rating", assertFails(getDoc(doc(EMP, 'ratings', 'r-pub_pub'))));
// Proofreading: each person marks only their own check
await setDoc(doc(EMP, 'threads', 'pf1'), { by: 'emp', lastBy: 'emp', members: ['emp', 'adm'], names: {}, to: 'admins', rid: 'r-pub', rtitle: 'X', subject: '', msgs: [{ by: 'emp', name: 'X', text: 'Please proofread', at: 1 }], updated: 1, readAt: {}, done: false, created: 1, kind: 'proof', checks: {} });
await check('the admin can mark it', assertSucceeds(updateDoc(doc(ADM, 'threads', 'pf1'), { checks: { adm: { ok: true, at: 2 } }, lastBy: 'adm', updated: 2 })));
await check("…but not mark it for someone else", assertFails(updateDoc(doc(ADM, 'threads', 'pf1'), { checks: { adm: { ok: true, at: 2 }, emp: { ok: true, at: 2 } }, lastBy: 'adm' })));
// Recipe inboxes: three different people
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-ib'), { c: 'Cakes', t: 'Inbox cake', pub: true, rv: 'proof', s: [] });
  await setDoc(doc(d, 'users', 'pr1'), { name: 'Pr One', status: 'approved', role: 'employee', perms: { proofread: true, review: true, release: true }, created: 1, favs: [] });
  await setDoc(doc(d, 'users', 'pr2'), { name: 'Pr Two', status: 'approved', role: 'employee', perms: { review: true, release: true }, created: 1, favs: [] }); });
const PR1 = as('pr1'), PR2 = as('pr2');
await check("an employee without the permission can't move a recipe on", assertFails(updateDoc(doc(EMP, 'recipes', 'r-ib'), { rv: 'approve', rvUids: ['emp'] })));
await check('…but can ask for it', assertSucceeds(updateDoc(doc(EMP, 'recipes', 'r-ib'), { rvAsk: [{ uid: 'emp', name: 'Emp', at: 1 }] })));
await check('a proofreader moves it to For approval', assertSucceeds(updateDoc(doc(PR1, 'recipes', 'r-ib'), { rv: 'approve', rvUids: ['pr1', 'emp'], rvAsk: [], rvLog: [] })));
await check("…and can't approve it too", assertFails(updateDoc(doc(PR1, 'recipes', 'r-ib'), { rv: 'release' })));
await check("…nor can the person who asked", assertFails(updateDoc(doc(EMP, 'recipes', 'r-ib'), { rv: 'release' })));
await check('someone else approves it', assertSucceeds(updateDoc(doc(PR2, 'recipes', 'r-ib'), { rv: 'release', rvUids: ['pr1', 'emp', 'pr2'] })));
await check("…and can't release it too", assertFails(updateDoc(doc(PR2, 'recipes', 'r-ib'), { rv: '', pub: true })));
await check('a third person releases it', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-ib'), { rv: '', pub: false })));
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'recipes', 'r-hid2'), { c: 'Cakes', t: 'Hidden two', pub: false, rv: '', s: [] }); });
await check('anyone on the team can send a hidden recipe through the 3 steps', assertSucceeds(updateDoc(doc(EMP, 'recipes', 'r-hid2'), { rv: 'proof', rvUids: [], rvAsk: [], rvLog: [] })));
// The three steps are kept by the rules, not only by the app
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-skip'), { c: 'Cakes', t: 'Skip', pub: false, rv: '', s: [] });
  await setDoc(doc(d, 'recipes', 'r-skip2'), { c: 'Cakes', t: 'Skip two', pub: false, rv: 'proof', rvUids: [], s: [] });
  await setDoc(doc(d, 'recipes', 'r-skip3'), { c: 'Cakes', t: 'Skip three', pub: false, rv: 'approve', rvUids: ['pr2'], s: [] });
  await setDoc(doc(d, 'recipes', 'r-nk'), { c: 'Cakes', t: 'Not kosher', pub: true, rv: '', s: [] });
  await setDoc(doc(d, 'recipes', 'r-edb'), { c: 'Cakes', t: 'Edit back', pub: true, rv: 'approve', rvUids: ['pr2'], s: [] }); });
await check("a releaser can't make a recipe public without the 3 steps", assertFails(updateDoc(doc(PR2, 'recipes', 'r-skip'), { pub: true })));
await check("…nor release it straight from Need to proofread", assertFails(updateDoc(doc(PR1, 'recipes', 'r-skip2'), { rv: '', pub: true, rvUids: ['pr1'] })));
await check("a proofreader can't jump it to Ready to release", assertFails(updateDoc(doc(PR1, 'recipes', 'r-skip2'), { rv: 'release', rvUids: ['pr1'] })));
await check("moving it on can't wipe out who moved it before", assertFails(updateDoc(doc(PR1, 'recipes', 'r-skip3'), { rv: 'release', rvUids: [] })));
await check("…nor leave out who is moving it", assertFails(updateDoc(doc(PR1, 'recipes', 'r-skip3'), { rv: 'release', rvUids: ['pr2'] })));
await check('moving it on the right way still works', assertSucceeds(updateDoc(doc(PR1, 'recipes', 'r-skip3'), { rv: 'release', rvUids: ['pr2', 'pr1'] })));
// Item numbers for new recipes in the inboxes (4.45)
await check('someone who proofreads can take a number for a new recipe', assertSucceeds(setDoc(doc(PR1, 'codeholds', '102901'), { sid: 's-x', at: 1, by: 'Pr', code: '102901' })));
await check("…a number already taken can't be taken again", assertFails(setDoc(doc(PR2, 'codeholds', '102901'), { sid: 's-y', at: 2, by: 'Pr2', code: '102901' })));
await check('…but its time can be updated (declined: kept a year)', assertSucceeds(updateDoc(doc(PR2, 'codeholds', '102901'), { at: 3 })));
await check("an employee who doesn't work in the inboxes can't take one", assertFails(setDoc(doc(EMP, 'codeholds', '102902'), { sid: 's-z', at: 1, by: 'E', code: '102902' })));
await check("customers can't see them", assertFails(getDoc(doc(PUB, 'codeholds', '102901'))));
// Yoely inbox (4.43)
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-yo'), { c: 'Cakes', t: 'Yoely cake', pub: true, rv: '', s: [] });
  await setDoc(doc(d, 'users', 'yo1'), { name: 'Yo One', status: 'approved', role: 'employee', perms: { yoely: true, review: true, release: true }, created: 1, favs: [] }); });
const YO = as('yo1');
await check("an employee without the Yoely inbox can't put a recipe in it", assertFails(updateDoc(doc(EMP, 'recipes', 'r-yo'), { rv: 'yoely', yoelyFrom: '', rvUids: [] })));
await check('one with it can', assertSucceeds(updateDoc(doc(YO, 'recipes', 'r-yo'), { rv: 'yoely', yoelyFrom: '', rvUids: [], rvAsk: [], rvBy: 'Yo', rvAt: 1, rvLog: [] })));
await check("clearing it can't skip For approval", assertFails(updateDoc(doc(YO, 'recipes', 'r-yo'), { rv: 'release', rvUids: ['yo1'] })));
await check("…and must write down who cleared it", assertFails(updateDoc(doc(YO, 'recipes', 'r-yo'), { rv: 'approve', rvUids: [] })));
await check('cleared, it goes straight to For approval', assertSucceeds(updateDoc(doc(YO, 'recipes', 'r-yo'), { rv: 'approve', rvUids: ['yo1'], yoelyFrom: '' })));
await check("…and whoever cleared it can't approve it too", assertFails(updateDoc(doc(YO, 'recipes', 'r-yo'), { rv: 'release', rvUids: ['yo1'] })));
await check('someone else approves it', assertSucceeds(updateDoc(doc(PR2, 'recipes', 'r-yo'), { rv: 'release', rvUids: ['yo1', 'pr2'] })));
await check("…and the one who cleared it can't release it either", assertFails(updateDoc(doc(YO, 'recipes', 'r-yo'), { rv: '', pub: true })));
await check('a third person releases it', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-yo'), { rv: '', pub: true })));
await check('a recipe in For approval can\'t be put in Yoely', assertFails(updateDoc(doc(ADM, 'recipes', 'r-edb'), { rv: 'yoely', yoelyFrom: 'approve', rvUids: [] })));
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'recipes', 'r-nky'), { c: 'Cakes', t: 'NK to Yoely', pub: false, rv: 'kosher', kosherFrom: '', kosherPub: true, rvUids: [], s: [] }); });
await check('out of Not kosher, an admin can send it on to Yoely', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-nky'), { rv: 'yoely', yoelyFrom: '', kosherFrom: '', kosherPub: null, pub: true, rvNote: '', rvNoteBy: '', rvUids: [], rvAsk: [], rvBy: 'Adm', rvAt: 1, rvLog: [] })));
// Private (4.53): a recipe marked priv stays in the family; only the owner makes an exception
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-pv'), { c: 'Cakes', t: 'Private cake', pub: false, priv: true, rv: 'release', rvUids: ['pr1', 'yo1'], s: [] });
  await setDoc(doc(d, 'recipes', 'r-pv2'), { c: 'Cakes', t: 'Private two', pub: false, priv: true, rv: '', s: [] });
  await setDoc(doc(d, 'recipes', 'r-pv3'), { c: 'Cakes', t: 'Going private', pub: true, rv: '', s: [] }); });
await check("a private recipe can't be released to the public", assertFails(updateDoc(doc(ADM, 'recipes', 'r-pv'), { rv: '', pub: true })));
await check('…only for the team', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-pv'), { rv: '', pub: false })));
await check("an admin can't make it public another way", assertFails(updateDoc(doc(ADM, 'recipes', 'r-pv2'), { pub: true })));
await check("…nor take off the private mark", assertFails(updateDoc(doc(ADM, 'recipes', 'r-pv2'), { priv: false })));
await check('an admin can still edit it', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-pv2'), { t: 'Private cake two' })));
await check('putting a public recipe in Private makes it team only', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-pv3'), { rv: 'yoely', yoelyFrom: '', priv: true, pub: false, rvUids: [] })));
await check("…it can't stay public while private", assertFails(updateDoc(doc(ADM, 'recipes', 'r-pv3'), { pub: true })));
await check('the owner can make an exception', assertSucceeds(updateDoc(doc(OWN, 'recipes', 'r-pv2'), { pub: true, priv: false, privEx: { by: 'Owner', at: 1 } })));
// Move between inboxes (4.58) and the activity log
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'recipes', 'r-im'), { c: 'Cakes', t: 'Inbox move', pub: false, rv: 'proof', rvUids: ['pr1'], s: [] }); });
await check('an admin can move a recipe from Need to proofread to Private, with nobody written down', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-im'), { rv: 'yoely', yoelyFrom: 'proof', priv: true, pub: false, rvUids: [], rvLog: [{ moved: true, reason: 'family recipe' }] })));
await check("…and from Private into Grandma's Hungarian Recipes (Private marked hu), with nobody written down", assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-im'), { hu: true, rvUids: [], rvLog: [] })));
await check("…but an employee can't do that move", assertFails(updateDoc(doc(EMP, 'recipes', 'r-im'), { hu: false, rvUids: [] })));
await check('…and on to Not kosher', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-im'), { rv: 'kosher', kosherFrom: 'yoely', kosherPub: false, rvNote: 'check', rvUids: [] })));
await check("an employee can't move it between inboxes that way", assertFails(updateDoc(doc(PR1, 'recipes', 'r-im'), { rv: 'proof', rvUids: [] })));
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'recipes', 'r-im2'), { c: 'Cakes', t: 'Inbox move two', pub: false, rv: 'yoely', rvUids: [], s: [] }); });
await check("…and a move between inboxes can't jump a recipe to For approval", assertFails(updateDoc(doc(ADM, 'recipes', 'r-im2'), { rv: 'approve', rvUids: [] })));
await check('…but it can go from Private back to Need to proofread', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-im2'), { rv: 'proof', rvUids: [], yoelyFrom: '' })));
await check('a member can log their own photo in Activity', assertSucceeds(setDoc(doc(EMP, 'activity', 'a1'), { kind: 'photo', by: 'Emp', uid: 'emp', t: 'Cake', rid: 'r-pub', at: 1 })));
await check("…not in someone else's name", assertFails(setDoc(doc(EMP, 'activity', 'a2'), { kind: 'photo', by: 'Adm', uid: 'adm', t: 'Cake', rid: '', at: 1 })));
await check("…nor change it later", assertFails(updateDoc(doc(EMP, 'activity', 'a1'), { t: 'Other' })));
await check('admins read Activity', assertSucceeds(getDoc(doc(ADM, 'activity', 'a1'))));
await check("customers can't", assertFails(getDoc(doc(PUB, 'activity', 'a1'))));
// Remembered scanner readings (4.61)
await check('a member can remember a scanner reading', assertSucceeds(setDoc(doc(EMP, 'scans', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), { json: '{"recipes":[]}', at: 1, by: 'Emp' })));
await check("…nobody can make it shorter", assertFails(setDoc(doc(PUB, 'scans', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), { json: 'x', at: 2, by: 'Pub' })));
await check('…but recipes that were missed can be added to it', assertSucceeds(setDoc(doc(PUB, 'scans', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), { json: '{"recipes":[{"title":"Missed one"}]}', at: 3, by: 'Pub' })));
await check('members can read it', assertSucceeds(getDoc(doc(PUB, 'scans', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'))));
// Labels (4.64)
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-lb'), { c: 'Cakes', t: 'Label cake', pub: true, s: [] });
  await setDoc(doc(d, 'users', 'lb1'), { name: 'Lb One', status: 'approved', role: 'employee', perms: { labels: true }, created: 1, favs: [] }); });
await check('an employee allowed to change labels can label a recipe (snack: healthy or treat too)', assertSucceeds(updateDoc(doc(as('lb1'), 'recipes', 'r-lb'), { meals: ['breakfast'], dish: ['cake'], kind: 'dairy', pesach: true, snackKind: 'treat', updated: 1 })));
await check('…but not change the recipe itself that way', assertFails(updateDoc(doc(as('lb1'), 'recipes', 'r-lb'), { t: 'Renamed', meals: ['lunch'] })));
await check("an employee without it can't", assertFails(updateDoc(doc(EMP, 'recipes', 'r-lb'), { meals: ['supper'] })));
// New recipes: the first inbox (4.49)
await check("a new recipe that doesn't say its first inbox is refused (it would skip Need to proofread)", assertFails(setDoc(doc(EMP, 'submissions', 's-nostage'), { uid: 'emp', status: 'pending', t: 'X', c: 'Cakes' })));
await check("an employee without “Choose the first inbox” can't start a new recipe in Yoely", assertFails(setDoc(doc(EMP, 'submissions', 's-yo1'), { uid: 'emp', status: 'pending', stage: 'yoely', t: 'X', c: 'Cakes' })));
await check("…nor skip ahead to For approval", assertFails(setDoc(doc(EMP, 'submissions', 's-yo2'), { uid: 'emp', status: 'pending', stage: 'approve', t: 'X', c: 'Cakes' })));
await check('…but can send it to Need to proofread', assertSucceeds(setDoc(doc(EMP, 'submissions', 's-yo3'), { uid: 'emp', status: 'pending', stage: 'proof', t: 'X', c: 'Cakes' })));
await check('an admin can start one in Yoely', assertSucceeds(setDoc(doc(ADM, 'submissions', 's-yo4'), { uid: 'adm', status: 'pending', stage: 'yoely', t: 'X', c: 'Cakes' })));
await check('…someone with the Yoely inbox sees it', assertSucceeds(getDoc(doc(YO, 'submissions', 's-yo4'))));
await check('…and clears it straight to For approval, written down', assertSucceeds(updateDoc(doc(YO, 'submissions', 's-yo4'), { stage: 'approve', uids: ['yo1'], proofBy: 'Yo', proofUid: 'yo1', proofAt: 1 })));
await check("…but can't clear it without being written down", assertFails(updateDoc(doc(YO, 'submissions', 's-yo3'), { stage: 'approve', uids: [] })));
await check('an admin can start one in Not kosher', assertSucceeds(setDoc(doc(ADM, 'submissions', 's-nk1'), { uid: 'adm', status: 'pending', stage: 'kosher', t: 'X', c: 'Cakes', uids: [] })));
await check('…and send it on to Yoely', assertSucceeds(updateDoc(doc(ADM, 'submissions', 's-nk1'), { stage: 'yoely' })));
await check('an admin can put it in Yoely and take it out again', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-yo'), { rv: 'yoely', yoelyFrom: '', rvUids: [] }))
  .then(() => assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-yo'), { rv: '', yoelyFrom: '', rvUids: [] }))));
// Grandma's Hungarian Recipes has its own setting (4.82); until it's set it follows Private
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  for (const id of ['r-hu1', 'r-hu2', 'r-hu3', 'r-hu4']) await setDoc(doc(d, 'recipes', id), { c: 'Cakes', t: 'Hu ' + id, pub: false, rv: '', s: [] });
  await setDoc(doc(d, 'users', 'hun'), { name: 'Hu No', status: 'approved', role: 'employee', perms: { yoely: true, hu: false }, created: 1, favs: [] });
  await setDoc(doc(d, 'users', 'huy'), { name: 'Hu Yes', status: 'approved', role: 'employee', perms: { hu: true }, created: 1, favs: [] }); });
const HUN = as('hun'), HUY = as('huy');
const putHu = (db, id, hu) => updateDoc(doc(db, 'recipes', id), { rv: 'yoely', yoelyFrom: '', hu, rvUids: [], rvAsk: [], rvBy: 'X', rvAt: 1, rvLog: [] });
await check("someone with Private and nothing set for Hungarian can put a recipe in Grandma's Hungarian Recipes", assertSucceeds(putHu(YO, 'r-hu1', true)));
await check("someone with Private but not Hungarian can't", assertFails(putHu(HUN, 'r-hu2', true)));
await check('…but can still use Private', assertSucceeds(putHu(HUN, 'r-hu3', false)));
await check('someone with only Hungarian can put a recipe there', assertSucceeds(putHu(HUY, 'r-hu2', true)));
await check('…but not in Private', assertFails(putHu(HUY, 'r-hu4', false)));
await check("…and can't take one out of Private", assertFails(updateDoc(doc(HUY, 'recipes', 'r-hu3'), { rv: '', yoelyFrom: '', rvUids: [] })));
await check('…but can take one out of Grandma\'s Hungarian Recipes', assertSucceeds(updateDoc(doc(HUY, 'recipes', 'r-hu2'), { rv: '', yoelyFrom: '', rvUids: [] })));
await check('an admin can put a recipe in Not kosher', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-nk'), { rv: 'kosher', kosherFrom: '', kosherPub: true, pub: false, rvNote: 'x', rvNoteBy: 'Adm', rvBy: 'Adm', rvAt: 1, rvUids: [], rvAsk: [], rvLog: [] })));
await check("…an employee can't take it out", assertFails(updateDoc(doc(PR1, 'recipes', 'r-nk'), { rv: 'proof', rvUids: [] })));
await check('…an admin can', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-nk'), { rv: 'proof', pub: true, kosherPub: null, kosherFrom: '', rvNote: '', rvNoteBy: '', rvUids: [], rvAsk: [], rvLog: [] })));
await check('an admin can edit a recipe in For approval, sending it back in the same save', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-edb'), { t: 'Edited', rv: 'proof', rvUids: [], rvAsk: [], rvBy: 'Adm', rvAt: 1, rvLog: [] })));
await check("…but nobody can make it public directly, not even with that", assertFails(updateDoc(doc(EMP, 'recipes', 'r-hid2'), { pub: true })));
// Team messages: employees and admins only, and only the people in the conversation
const th = (by, members) => ({ by, lastBy: by, members, names: {}, to: 'admins', rid: 'r-pub', rtitle: 'X', subject: '', msgs: [{ by, name: 'X', text: 'Can you look at this?', at: 1 }], updated: 1, readAt: {}, done: false, created: 1 });
await check('an employee can write to the admins about a recipe', assertSucceeds(setDoc(doc(EMP, 'threads', 't1'), th('emp', ['emp', 'adm']))));
await check("…not in someone else's name", assertFails(setDoc(doc(EMP, 'threads', 't2'), th('adm', ['emp', 'adm']))));
await check("public members can't write team messages", assertFails(setDoc(doc(PUB, 'threads', 't3'), th('pub', ['pub', 'adm']))));
await check('the admin in it can read it', assertSucceeds(getDoc(doc(ADM, 'threads', 't1'))));
await check('…and find it in their list', assertSucceeds(fs.getDocs(fs.query(fs.collection(ADM, 'threads'), fs.where('members', 'array-contains', 'adm')))));
await check("an employee who isn't in it can't read it", assertFails(getDoc(doc(as('rev'), 'threads', 't1'))));
await check("public members can't read it", assertFails(getDoc(doc(PUB, 'threads', 't1'))));
await check('the admin can reply', assertSucceeds(updateDoc(doc(ADM, 'threads', 't1'), { msgs: [{ by: 'emp', text: 'a' }, { by: 'adm', text: 'b' }], lastBy: 'adm', updated: 2 })));
await check("…but can't reply in someone else's name", assertFails(updateDoc(doc(ADM, 'threads', 't1'), { lastBy: 'emp', updated: 3 })));
await check("nobody can add people or change the recipe", assertFails(updateDoc(doc(EMP, 'threads', 't1'), { members: ['emp', 'adm', 'pub'] })));
await check('the employee can mark it done', assertSucceeds(updateDoc(doc(EMP, 'threads', 't1'), { done: true })));
await check('employees can read the team list', assertSucceeds(getDoc(doc(EMP, 'meta', 'team'))));
await check("public members can't", assertFails(getDoc(doc(PUB, 'meta', 'team'))));
await check("employees can't change it", assertFails(setDoc(doc(EMP, 'meta', 'team'), { list: [] })));
await check('admins keep it up to date', assertSucceeds(setDoc(doc(ADM, 'meta', 'team'), { list: [{ uid: 'adm', name: 'A', role: 'admin' }] })));
// Employee settings for all employees
await check("employees can't change Employee settings", assertFails(setDoc(doc(EMP, 'meta', 'employees'), { allow: { edit: true } })));
await check('admin can change Employee settings', assertSucceeds(setDoc(doc(ADM, 'meta', 'employees'), { allow: { answer: true, photos: false } })));
await check('a setting for all employees gives everyone that permission', assertSucceeds(updateDoc(doc(EMP, 'requests', 'q8'), { reply: 'Done by an employee' })));
await check('switching an everyday permission off for all employees blocks it', assertFails(setDoc(doc(EMP, 'photos', 'p6'), { uid: 'emp', status: 'pending', img: 'x', thumb: 'x', recipeId: 'r-pub' })));
await check("one person's own permission beats Employee settings", (async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'users', 'rev'), { perms: { review: true, photos: true } }, { merge: true }); });
  await assertSucceeds(setDoc(doc(REV, 'photos', 'p5'), { uid: 'rev', status: 'pending', img: 'x', thumb: 'x', recipeId: 'r-pub' }));
})());
await check('public member can suggest (allowed)', assertSucceeds(setDoc(doc(PUB, 'submissions', 's2'), sub('pub'))));
await check("public member can't request (switched off)", assertFails(setDoc(doc(PUB, 'requests', 'q9'), rq('pub'))));
await check("public member can't send photos (switched off)", assertFails(setDoc(doc(PUB, 'photos', 'p9'), { uid: 'pub', status: 'pending', img: 'x', thumb: 'x', recipeId: 'r-pub' })));
await check("employee can't see others' suggestions", assertFails(getDoc(doc(EMP, 'submissions', 's2'))));
await check('admin sees all suggestions', assertSucceeds(getDoc(doc(ADM, 'submissions', 's2'))));
await check("members can't give themselves a role", assertFails(updateDoc(doc(EMP, 'users', 'emp'), { role: 'admin' })));
await check("public member can't become employee alone", assertFails(updateDoc(doc(PUB, 'users', 'pub'), { role: 'employee' })));
await check('admin can make a public member an employee', assertSucceeds(updateDoc(doc(ADM, 'users', 'pub'), { role: 'employee' })));
await check('admin can approve someone as public', assertSucceeds(updateDoc(doc(ADM, 'users', 'wait'), { status: 'approved', role: 'public' })));
await check("admin can't make anyone an admin", assertFails(updateDoc(doc(ADM, 'users', 'emp'), { role: 'admin' })));
await check("admin can't change another admin", assertFails(updateDoc(doc(ADM, 'users', 'adm2'), { role: 'employee' })));
await check("admin can't change the owner", assertFails(updateDoc(doc(ADM, 'users', 'own'), { status: 'denied' })));
await check("admin can't remove another admin", assertFails(deleteDoc(doc(ADM, 'users', 'adm2'))));
await check("admin can't remove the owner", assertFails(deleteDoc(doc(ADM, 'users', 'own'))));
await check("admin can't free the owner's name", assertFails(deleteDoc(doc(ADM, 'names', 'shulem'))));
await check("admin can't make a reset code for the owner", assertFails(setDoc(doc(ADM, 'resets', 'OWNERCODE1'), code('shulem', 'own', 'admin', now + DAY))));
await check("admin can't make a reset code for another admin", assertFails(setDoc(doc(ADM, 'resets', 'ADMTWOCODE'), code('adm two', 'adm2', 'admin', now + DAY))));
await check('admin can make a reset code for an employee', assertSucceeds(setDoc(doc(ADM, 'resets', 'EMPCODE12'), code('emp', 'emp', 'admin', now + DAY))));
await check("admin can't take over as owner", assertFails(setDoc(doc(ADM, 'meta', 'admin'), { uid: 'adm', name: 'Adm' })));
await check("…nor set a member up to take over as owner", assertFails(updateDoc(doc(ADM, 'users', 'pub'), { from: 'own' })));
await check('admin can still approve and change a member', assertSucceeds(updateDoc(doc(ADM, 'users', 'pub'), { status: 'approved', role: 'public' })));
await check('admin can change public settings', assertSucceeds(setDoc(doc(ADM, 'meta', 'public'), { allow: { requests: true }, cats: { Cakes: false } })));
await check("employee can't change public settings", assertFails(setDoc(doc(EMP, 'meta', 'public'), { allow: {}, cats: {} })));
await check('the owner sets the Claude reader address', assertSucceeds(setDoc(doc(OWN, 'meta', 'claude'), { url: 'https://gk.example.workers.dev', at: 1 })));
await check("…an admin can't change it", assertFails(setDoc(doc(ADM, 'meta', 'claude'), { url: 'https://evil.example', at: 1 })));
await check('…and members can read it, to use it', assertSucceeds(getDoc(doc(EMP, 'meta', 'claude'))));
await check('admin can set the design for everyone', assertSucceeds(setDoc(doc(ADM, 'meta', 'look'), { look: 'garden', by: 'Adm', at: 1 })));
await check('owner can make an employee an admin', assertSucceeds(updateDoc(doc(OWN, 'users', 'emp'), { role: 'admin' })));
await check('owner can take admin away', assertSucceeds(updateDoc(doc(OWN, 'users', 'adm2'), { role: 'employee' })));
await check('owner can remove an admin', assertSucceeds(deleteDoc(doc(OWN, 'users', 'emp'))));
await check('a new admin has admin rights', assertSucceeds(getDoc(doc(as('adm'), 'users', 'pub'))));

// Merging: whoever releases the merged recipe deletes the other one automatically, and nothing else
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'users', 'rl1'), { name: 'Rl One', status: 'approved', role: 'employee', perms: { release: true, review: false }, created: 1, favs: [] });
  await setDoc(doc(d, 'recipes', 'r-keep'), { t: 'Keep', c: 'Cakes', code: '102001', deleted: false });
  await setDoc(doc(d, 'recipes', 'r-gone'), { t: 'Gone', c: 'Cakes', code: '102002', deleted: false });
  await setDoc(doc(d, 'recipes', 'r-other'), { t: 'Other', c: 'Cakes', code: '102003', deleted: false });
  await setDoc(doc(d, 'submissions', 'sm1'), { uid: 'emp', status: 'pending', stage: 'release', editOf: 'r-keep', dropOf: 'r-gone', t: 'Keep' });
  await setDoc(doc(d, 'submissions', 'sm2'), { uid: 'emp', status: 'pending', stage: 'approve', editOf: 'r-keep', dropOf: 'r-other', t: 'Keep' }); });
const RL = env.authenticatedContext('rl1').firestore();
const del = (id, sub, extra) => Object.assign({ deleted: true, deletedAt: 1, updated: 1, mergedBy: sub }, extra || {});
await check("a releaser can't delete a recipe the merge didn't name", assertFails(updateDoc(doc(RL, 'recipes', 'r-other'), del('r-other', 'sm1'))));
await check("…nor one whose merge hasn't reached Ready to release", assertFails(updateDoc(doc(RL, 'recipes', 'r-other'), del('r-other', 'sm2'))));
await check("…nor change anything else while deleting", assertFails(updateDoc(doc(RL, 'recipes', 'r-gone'), del('r-gone', 'sm1', { t: 'X' }))));
await check('whoever releases a merge deletes the recipe merged into it', assertSucceeds(updateDoc(doc(RL, 'recipes', 'r-gone'), del('r-gone', 'sm1'))));
await check("an employee without release can't", assertFails(updateDoc(doc(EMP, 'recipes', 'r-other'), del('r-other', 'sm2'))));

// Owner's view: only the owner OKs a new version
await check('the owner can OK a new version', assertSucceeds(setDoc(doc(OWN, 'meta', 'release'), { approve: '4.17', by: 'Owner', at: 1 })));
await check('…and see what was OK\'d', assertSucceeds(getDoc(doc(OWN, 'meta', 'release'))));
await check("an admin can't OK a version", assertFails(setDoc(doc(ADM, 'meta', 'release'), { approve: '4.18', by: 'Adm', at: 1 })));
await check("an employee can't", assertFails(setDoc(doc(EMP, 'meta', 'release'), { approve: '4.18', by: 'Emp', at: 1 })));
await check("a customer can't see it", assertFails(getDoc(doc(PUB, 'meta', 'release'))));
await check("…and nothing else can be stored there", assertFails(setDoc(doc(OWN, 'meta', 'release'), { approve: '4.18', x: 1 })));

await check('the owner can switch a new feature on for everyone', assertSucceeds(setDoc(doc(OWN, 'meta', 'features'), { on: { nk: true }, by: 'Owner', at: 1 })));
await check('…everyone signed in can see the switches', assertSucceeds(getDoc(doc(PUB, 'meta', 'features'))));
await check("…an admin can't switch them", assertFails(setDoc(doc(ADM, 'meta', 'features'), { on: { nk: false } })));
await check("…nor an employee", assertFails(setDoc(doc(EMP, 'meta', 'features'), { on: { nk: false } })));

// An edit sends a recipe back to Need to proofread; nobody can jump it forward that way
await env.withSecurityRulesDisabled(async c => { const d = c.firestore(); await setDoc(doc(d, 'recipes', 'r-eb'), { t: 'EB', c: 'Cakes', rv: 'release', rvUids: ['pr1', 'pr2'] });
  await setDoc(doc(d, 'users', 'e9'), { name: 'E Nine', status: 'approved', role: 'employee', created: 1, favs: [] });
  await setDoc(doc(d, 'users', 'c9'), { name: 'C Nine', status: 'approved', role: 'public', created: 1, favs: [] }); });
const E9 = as('e9'), C9 = as('c9');
await check("an employee can't send a recipe forward", assertFails(updateDoc(doc(E9, 'recipes', 'r-eb'), { rv: '', rvUids: [] })));
await check("…nor send it back while keeping who moved it", assertFails(updateDoc(doc(E9, 'recipes', 'r-eb'), { rv: 'proof' })));
await check("…nor change the recipe while doing it", assertFails(updateDoc(doc(E9, 'recipes', 'r-eb'), { rv: 'proof', rvUids: [], t: 'X' })));
await check('an edit by anyone on the team sends it back to Need to proofread', assertSucceeds(updateDoc(doc(E9, 'recipes', 'r-eb'), { rv: 'proof', rvUids: [], rvLog: [{ to: 'proof', edited: true }] })));
await check("a customer can't", assertFails(updateDoc(doc(C9, 'recipes', 'r-eb'), { rv: 'proof', rvUids: [] })));

// "Log in as": an admin saves that person's own things to their account
await check("the owner can save someone's calendar", assertSucceeds(setDoc(doc(OWN, 'plans', 'e9'), { days: {} })));
await check('…make a menu in their name', assertSucceeds(setDoc(doc(OWN, 'menus', 'm-e9'), { uid: 'e9', name: 'For E9', items: [], shared: [] })));
await check('…and send a recipe in their name', assertSucceeds(setDoc(doc(OWN, 'submissions', 's-e9'), { uid: 'e9', status: 'pending', stage: 'proof', t: 'X' })));
await check("an employee can't save someone else's calendar", assertFails(setDoc(doc(E9, 'plans', 'c9'), { days: {} })));
await check("…nor make a menu in their name", assertFails(setDoc(doc(E9, 'menus', 'm-c9'), { uid: 'c9', name: 'X', items: [], shared: [] })));
await check('the owner can make a menu for a customer too', assertSucceeds(setDoc(doc(OWN, 'menus', 'm-c9b'), { uid: 'c9', name: 'For C9', items: [], shared: [] })));
await check("…and an employee can't change that customer's menu", assertFails(updateDoc(doc(E9, 'menus', 'm-c9b'), { uid: 'c9', name: 'Mine', items: [], shared: [] })));
await check("an admin can't save the owner's calendar", assertFails(setDoc(doc(as('adm'), 'plans', 'own'), { days: {} })));

// History: versions are kept for the team, written once
await check('the team can save a version to the history', assertSucceeds(setDoc(doc(E9, 'versions', 'v1'), { rid: 'r-eb', uid: 'e9', by: 'E Nine', at: 1, s: [] })));
await check('…and read it', assertSucceeds(getDoc(doc(E9, 'versions', 'v1'))));
await check("…but not change it afterwards", assertFails(updateDoc(doc(E9, 'versions', 'v1'), { by: 'Someone else' })));
await check("…nor save one in someone else's name", assertFails(setDoc(doc(E9, 'versions', 'v2'), { rid: 'r-eb', uid: 'own', by: 'Owner', at: 1, s: [] })));
await check("customers can't see the history", assertFails(getDoc(doc(C9, 'versions', 'v1'))));

// AI menus: kept for the AI to learn from; each person rates only their own
await check('anyone signed in can keep an AI menu they made', assertSucceeds(setDoc(doc(C9, 'menuideas', 'mi1'), { uid: 'c9', at: 1, request: 'chicken', courses: ['Main'], title: 'T', picks: [], v: 0 })));
await check('…and rate it', assertSucceeds(updateDoc(doc(C9, 'menuideas', 'mi1'), { v: -1, reason: 'match', text: 'no', ratedAt: 2 })));
await check("…but not rate someone else's", assertFails(updateDoc(doc(E9, 'menuideas', 'mi1'), { v: 1, ratedAt: 3 })));
await check("…nor keep one in someone else's name", assertFails(setDoc(doc(E9, 'menuideas', 'mi2'), { uid: 'c9', at: 1, request: 'x', courses: [], title: 'T', picks: [], v: 0 })));
await check("…nor add a made-up rating when keeping it", assertFails(setDoc(doc(E9, 'menuideas', 'mi3'), { uid: 'e9', at: 1, request: 'x', courses: [], title: 'T', picks: [], v: 1 })));
await check('a menu someone made themselves counts as liked', assertSucceeds(setDoc(doc(E9, 'menuideas', 'own-m1'), { uid: 'e9', at: 1, request: 'Friday', title: 'Friday', picks: [], v: 1, src: 'own' })));
await check('…and stays up to date when they change it', assertSucceeds(setDoc(doc(E9, 'menuideas', 'own-m1'), { uid: 'e9', at: 2, request: 'Friday night', title: 'Friday night', picks: [], v: 1, src: 'own' })));
await check("…but can't be turned into a dislike", assertFails(updateDoc(doc(E9, 'menuideas', 'own-m1'), { v: -1 })));
await check('everyone signed in can read them, so the AI can learn', assertSucceeds(getDoc(doc(C9, 'menuideas', 'own-m1'))));
// menuphoto: good menus the team photographed
const MP = { uid: 'e9', at: 1, request: 'Wedding', title: 'Wedding dinner', picks: [{ course: 'Main', name: 'Roast', rid: '' }, { course: 'Dessert', name: 'Sorbet', rid: '' }], v: 1, src: 'photo' };
await check('the team can keep a good menu from a photo', assertSucceeds(setDoc(doc(E9, 'menuideas', 'photo-1'), MP)));
await check("…customers can't", assertFails(setDoc(doc(C9, 'menuideas', 'photo-2'), Object.assign({}, MP, { uid: 'c9' }))));
await check("…it can't be turned into a dislike", assertFails(updateDoc(doc(E9, 'menuideas', 'photo-1'), { v: -1, ratedAt: 2 })));
await check("…a customer can't remove it", assertFails(deleteDoc(doc(C9, 'menuideas', 'photo-1'))));
await check('…whoever kept it can remove it', assertSucceeds(deleteDoc(doc(E9, 'menuideas', 'photo-1'))));
await check("…but an AI menu can't be removed", assertFails(deleteDoc(doc(C9, 'menuideas', 'mi1'))));
await check('an admin chooses who sees the names', assertSucceeds(setDoc(doc(OWN, 'meta', 'menunames'), { show: 'none' })));
await check("…an employee can't", assertFails(setDoc(doc(E9, 'meta', 'menunames'), { show: 'ratings' })));

// "Edit recipes directly": one employee may edit the recipe itself, nothing else
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'users', 'ed2'), { name: 'Ed Two', status: 'approved', role: 'employee', perms: { editdirect: true }, created: 1, favs: [] });
  await setDoc(doc(d, 'recipes', 'r-ed2'), { t: 'Ed', c: 'Cakes', pub: false, deleted: false, s: [] }); });
const ED2 = as('ed2');
await check('an employee given “Edit recipes directly” can edit a recipe', assertSucceeds(updateDoc(doc(ED2, 'recipes', 'r-ed2'), { t: 'Ed 2', n: 'note', updated: 2 })));
await check("…but can't make it public", assertFails(updateDoc(doc(ED2, 'recipes', 'r-ed2'), { pub: true })));
await check("…nor move it to another category", assertFails(updateDoc(doc(ED2, 'recipes', 'r-ed2'), { c: 'Bread' })));
await check("…nor delete it", assertFails(updateDoc(doc(ED2, 'recipes', 'r-ed2'), { deleted: true })));
await check("…nor add a new recipe directly", assertFails(setDoc(doc(ED2, 'recipes', 'r-new-ed2'), { t: 'New', c: 'Cakes', pub: false })));
await check("an employee without it can't edit", assertFails(updateDoc(doc(E9, 'recipes', 'r-ed2'), { t: 'X' })));
await check("…nor one who only had the old edit permission", assertFails(updateDoc(doc(as('ed'), 'recipes', 'r-ed2'), { t: 'X' })));

// More extra privileges for one employee: each only its own part, off unless given
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'users', 'xp'), { name: 'X P', status: 'approved', role: 'employee', perms: { del: true, moverec: true, pub: true, kosher: true, members: true, portal: true }, created: 1, favs: [] });
  await setDoc(doc(d, 'users', 'jn'), { name: 'Joiner', status: 'pending', created: 1, favs: [] });
  await setDoc(doc(d, 'recipes', 'r-xp'), { t: 'XP', c: 'Cakes', pub: false, deleted: false, s: [] });
  await setDoc(doc(d, 'recipes', 'r-xp2'), { t: 'XP2', c: 'Cakes', pub: false, deleted: false, s: [] }); });
const XP = as('xp');
await check('an employee given “Move recipes” can move one', assertSucceeds(updateDoc(doc(XP, 'recipes', 'r-xp'), { c: 'Bread', sec: '', code: '101099', updated: 2 })));
await check("…but not change the recipe while moving it", assertFails(updateDoc(doc(XP, 'recipes', 'r-xp'), { c: 'Cakes', t: 'Renamed' })));
await check('given “Make recipes public”, they can make one public', assertSucceeds(updateDoc(doc(XP, 'recipes', 'r-xp'), { pub: true, updated: 3 })));
await check('given “Not kosher”, they can put one in Not kosher', assertSucceeds(updateDoc(doc(XP, 'recipes', 'r-xp2'), { rv: 'kosher', pub: false, kosherPub: false, kosherFrom: '', rvNote: 'x' })));
await check('given “Delete recipes”, they can delete one', assertSucceeds(updateDoc(doc(XP, 'recipes', 'r-xp'), { deleted: true, deletedAt: 4, updated: 4 })));
await check("…but not edit the recipe itself without “Edit recipes directly”", assertFails(updateDoc(doc(XP, 'recipes', 'r-xp2'), { t: 'Changed' })));
await check('given “Approve people who ask to join”, they can approve someone as a customer', assertSucceeds(updateDoc(doc(XP, 'users', 'jn'), { status: 'approved', decided: 5, role: 'public' })));
await check("…but never as an employee", assertFails(updateDoc(doc(XP, 'users', 'c9'), { role: 'employee' })));
await check('given “Customer portal settings”, they can change them', assertSucceeds(setDoc(doc(XP, 'meta', 'public'), { allow: {}, cats: {} })));
await check("an employee without these privileges can't do any of it", assertFails(updateDoc(doc(E9, 'recipes', 'r-xp2'), { pub: true })));
await check("…nor approve people", assertFails(updateDoc(doc(E9, 'users', 'jn'), { status: 'denied' })));

// Recycle bin: employees allowed to delete can restore, but only admins delete forever
await check('an employee allowed to delete can restore from the Recycle bin', assertSucceeds(updateDoc(doc(XP, 'recipes', 'r-xp'), { deleted: false, restoredAt: 6, updated: 6 })));
await check("…but can't delete it forever", assertFails(setDoc(doc(XP, 'recipes', 'r-xp'), { deleted: true, purged: true, code: '', updated: 7 })));
await check('an admin (here the owner) can delete one forever, keeping its inbox steps as they were', assertSucceeds(setDoc(doc(OWN, 'recipes', 'r-xp2'), { rv: 'kosher', rvNote: 'x', deleted: true, purged: true, code: '', updated: 7 })));

// Weekly check-up fixes (4.41)
// Moving a recipe up for someone who asked: it goes on the asker's name; the asker can't take the next step, whoever tapped can
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-ask1'), { c: 'Cakes', t: 'Ask one', pub: false, rv: 'approve', rvUids: ['pr1'], rvAsk: [{ uid: 'emp', name: 'Emp', at: 1 }], s: [] });
  await setDoc(doc(d, 'recipes', 'r-ask2'), { c: 'Cakes', t: 'Ask two', pub: false, rv: 'approve', rvUids: ['pr1'], rvAsk: [{ uid: 'emp', name: 'Emp', at: 1 }], s: [] });
  await setDoc(doc(d, 'recipes', 'r-back'), { c: 'Cakes', t: 'Back', pub: false, rv: 'release', rvUids: ['pr1', 'pr2'], s: [] }); });
await check('moving up for someone who asked goes on their name, leaving the tapper out', assertSucceeds(updateDoc(doc(PR2, 'recipes', 'r-ask1'), { rv: 'release', rvUids: ['pr1', 'emp'], rvAsk: [], rvLog: [] })));
await check('…so whoever tapped may also take the next step', assertSucceeds(updateDoc(doc(PR2, 'recipes', 'r-ask1'), { rv: '', pub: true })));
await check("moving a recipe back a step can't wipe out who moved it", assertFails(updateDoc(doc(EMP, 'recipes', 'r-back'), { rv: 'approve', rvUids: [] })));
await check('…undoing the last step still works', assertSucceeds(updateDoc(doc(PR2, 'recipes', 'r-back'), { rv: 'approve', rvUids: ['pr1'] })));
// Member recipes: who handled one is never wiped out
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'submissions', 'su1'), { uid: 'emp', status: 'pending', stage: 'approve', uids: ['pr1'], t: 'Sub' }); });
await check("an approver can't wipe out who proofread it and approve it", assertFails(updateDoc(doc(PR2, 'submissions', 'su1'), { uids: [], status: 'approved' })));
await check("…nor move it on without being noted", assertFails(updateDoc(doc(PR2, 'submissions', 'su1'), { stage: 'release', uids: ['pr1'] })));
await check('…nor move it on while wiping the list', assertFails(updateDoc(doc(PR2, 'submissions', 'su1'), { stage: 'release', uids: ['pr2'] })));
await check('approving it the right way works', assertSucceeds(updateDoc(doc(PR2, 'submissions', 'su1'), { stage: 'release', uids: ['pr1', 'pr2'] })));
await check("…undo can't keep it in Ready to release", assertFails(updateDoc(doc(PR2, 'submissions', 'su1'), { uids: ['pr1'] })));
await check('…undo one step back works', assertSucceeds(updateDoc(doc(PR2, 'submissions', 'su1'), { stage: 'approve', uids: ['pr1'] })));
await check('sending it back to Need to proofread starts over', assertSucceeds(updateDoc(doc(PR2, 'submissions', 'su1'), { stage: 'proof', uids: [] })));
await check('a note on it is still fine', assertSucceeds(updateDoc(doc(PR2, 'submissions', 'su1'), { proofNote: 'x', proofNoteBy: 'Pr Two', proofNoteAt: 1 })));
// "Ask to join again": someone whose profile was removed can see the update switches and send a new request
await check('someone without a profile can read the update switches', assertSucceeds(getDoc(doc(as('gone'), 'meta', 'features'))));
await check('the sign-in page (not signed in) can read the update switches', assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'meta', 'features'))));
await check('…but not change them', assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'meta', 'features'), { on: {} })));
await check('…but not change them', assertFails(setDoc(doc(as('gone'), 'meta', 'features'), { on: {} })));

// Photos of public recipes only, for customers (4.89 photopub: on once the owner approves it for everyone)
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'photos', 'pp-pub'), { uid: 'adm', status: 'approved', img: 'x', thumb: 'x', recipeId: 'r-pub', pub: true });
  await setDoc(doc(d, 'photos', 'pp-team'), { uid: 'adm', status: 'approved', img: 'x', thumb: 'x', recipeId: 'r-team', pub: false });
  await setDoc(doc(d, 'photos', 'pp-old'), { uid: 'adm', status: 'approved', img: 'x', thumb: 'x', recipeId: 'r-old' });
  await setDoc(doc(d, 'users', 'phteam'), { name: 'Photo Team', status: 'approved', role: 'employee', perms: {}, created: 1, favs: [] });
  await setDoc(doc(d, 'meta', 'features'), { on: {} }, { merge: true }); });
await check('before the update is on, a customer still reads approved photos as before', assertSucceeds(getDoc(doc(PUB, 'photos', 'pp-team'))));
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'meta', 'features'), { on: { photopub: true } }, { merge: true }); });
await check('once it is on, a customer reads a photo of a public recipe', assertSucceeds(getDoc(doc(PUB, 'photos', 'pp-pub'))));
await check("…but not one of a team-only recipe", assertFails(getDoc(doc(PUB, 'photos', 'pp-team'))));
await check("…or one not marked public", assertFails(getDoc(doc(PUB, 'photos', 'pp-old'))));
await check('the team still reads every approved photo', assertSucceeds(getDoc(doc(as('phteam'), 'photos', 'pp-team'))));
await check('a customer can list the public photos of a recipe', assertSucceeds(getDocs(query(collection(PUB, 'photos'), where('recipeId', '==', 'r-pub'), where('status', '==', 'approved'), where('pub', '==', true)))));
await check("…but not all of a recipe's photos", assertFails(getDocs(query(collection(PUB, 'photos'), where('recipeId', '==', 'r-team'), where('status', '==', 'approved')))));
await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), 'meta', 'features'), { on: { photopub: false } }, { merge: true }); });

// Credited recipes (4.93): the person named in “From” can read a waiting recipe linked to them, nobody else
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'users', 'cred1'), { name: 'Cred One', status: 'approved', role: 'public', created: 1, favs: [] });
  await setDoc(doc(d, 'users', 'cred2'), { name: 'Cred Two', status: 'approved', role: 'public', created: 1, favs: [] });
  await setDoc(doc(d, 'submissions', 's-cred'), { uid: 'adm', status: 'pending', stage: 'proof', t: 'Credited', c: 'Cakes', creditUid: 'cred1' }); });
await check('someone credited on a waiting recipe can read it', assertSucceeds(getDoc(doc(as('cred1'), 'submissions', 's-cred'))));
await check('…and list the ones credited to them', assertSucceeds(getDocs(query(collection(as('cred1'), 'submissions'), where('creditUid', '==', 'cred1')))));
await check("…but someone else can't", assertFails(getDoc(doc(as('cred2'), 'submissions', 's-cred'))));

// Given by, several people (4.94)
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-giv'), { c: 'Cakes', t: 'Given cake', pub: true, s: [], ownerUid: 'gvown' });
  await setDoc(doc(d, 'users', 'gvown'), { name: 'Giv Own', status: 'approved', role: 'public', created: 1, favs: [] });
  await setDoc(doc(d, 'photos', 'ph-giv'), { uid: 'gvown', status: 'approved', img: 'x', thumb: 'x', recipeId: 'r-giv', pub: false });
  await setDoc(doc(d, 'submissions', 's-giv'), { uid: 'adm', status: 'pending', stage: 'proof', t: 'Given', c: 'Cakes', givers: [{ name: 'Cred One', uid: 'cred1' }], creditUids: ['cred1'] });
  await setDoc(doc(d, 'users', 'gvemp'), { name: 'Giv Emp', status: 'approved', role: 'employee', perms: {}, created: 1, favs: [] }); });
await check('the person who added a recipe can say who gave it', assertSucceeds(updateDoc(doc(as('gvown'), 'recipes', 'r-giv'), { givers: [{ name: 'Cred One', uid: 'cred1' }, { name: 'Bobby' }], creditUids: ['cred1'], updated: 1 })));
await check("…but not change anything else that way", assertFails(updateDoc(doc(as('gvown'), 'recipes', 'r-giv'), { givers: [], creditUids: [], t: 'X' })));
await check('an admin can change who gave it', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-giv'), { givers: [{ name: 'Bobby' }], creditUids: [], updated: 2 })));
await check("an employee who didn't add it can't", assertFails(updateDoc(doc(as('gvemp'), 'recipes', 'r-giv'), { givers: [], creditUids: [], updated: 3 })));
await check("a customer can't say who gave a recipe", assertFails(updateDoc(doc(PUB, 'recipes', 'r-giv'), { givers: [], creditUids: [] })));
await check("an employee who didn't add a photo can't say who gave it", assertFails(updateDoc(doc(as('gvemp'), 'photos', 'ph-giv'), { givers: [], creditUids: [] })));
await check('the person who added a photo can say who gave it', assertSucceeds(updateDoc(doc(as('gvown'), 'photos', 'ph-giv'), { givers: [{ name: 'Cred One', uid: 'cred1' }], creditUids: ['cred1'] })));
await check("…but not approve it that way", assertFails(updateDoc(doc(as('gvown'), 'photos', 'ph-giv'), { status: 'rejected' })));
await check('someone credited (of several) reads the waiting recipe', assertSucceeds(getDoc(doc(as('cred1'), 'submissions', 's-giv'))));
await check('…and lists the ones credited to them', assertSucceeds(getDocs(query(collection(as('cred1'), 'submissions'), where('creditUids', 'array-contains', 'cred1')))));
await check("…but someone else can't", assertFails(getDoc(doc(as('cred2'), 'submissions', 's-giv'))));
await check('the team can read the people list for the picker', assertSucceeds(getDoc(doc(as('gvemp'), 'meta', 'people'))));
await check("…customers can't", assertFails(getDoc(doc(PUB, 'meta', 'people'))));

// One recipe shared to read (4.97)
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-shr'), { c: 'Cakes', t: 'Shared cake', pub: false, rv: 'yoely', s: [], sharedWith: ['cred1'] });
  await setDoc(doc(d, 'submissions', 's-shr'), { uid: 'adm', status: 'pending', stage: 'proof', t: 'Shared new', c: 'Cakes', sharedWith: ['cred1'] }); });
await check('a customer can read a recipe shared with them, even if it is not public', assertSucceeds(getDoc(doc(as('cred1'), 'recipes', 'r-shr'))));
await check('…and list the ones shared with them', assertSucceeds(getDocs(query(collection(as('cred1'), 'recipes'), where('sharedWith', 'array-contains', 'cred1')))));
await check("…but can't change it", assertFails(updateDoc(doc(as('cred1'), 'recipes', 'r-shr'), { t: 'X' })));
await check("another customer can't read it", assertFails(getDoc(doc(as('cred2'), 'recipes', 'r-shr'))));
await check('a waiting recipe shared with someone can be read by them', assertSucceeds(getDoc(doc(as('cred1'), 'submissions', 's-shr'))));
await check("…but not changed", assertFails(updateDoc(doc(as('cred1'), 'submissions', 's-shr'), { t: 'X' })));
await check('an admin can share a recipe', assertSucceeds(updateDoc(doc(ADM, 'recipes', 'r-shr'), { sharedWith: ['cred1', 'cred2'] })));
await check("an employee can't share one", assertFails(updateDoc(doc(as('gvemp'), 'recipes', 'r-shr'), { sharedWith: ['gvemp'] })));

// Share links and employees asking (4.97)
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'recipes', 'r-lnk'), { c: 'Cakes', t: 'Linked cake', pub: false, s: [] });
  await setDoc(doc(d, 'recipes', 'r-lnk2'), { c: 'Cakes', t: 'Other cake', pub: false, s: [] }); });
await check('an admin can make a share link', assertSucceeds(setDoc(doc(ADM, 'shares', 'code1234abcd'), { rid: 'r-lnk', by: 'Adm', at: 1 })));
await check("an employee can't make one", assertFails(setDoc(doc(as('gvemp'), 'shares', 'code9999zzzz'), { rid: 'r-lnk', by: 'E', at: 1 })));
await check("before using the link, a customer can't read the recipe", assertFails(getDoc(doc(as('cred2'), 'recipes', 'r-lnk'))));
await check('a customer with the link can claim it', assertSucceeds(setDoc(doc(as('cred2'), 'shareAccess', 'r-lnk_cred2'), { rid: 'r-lnk', uid: 'cred2', code: 'code1234abcd', at: 1 })));
await check('…and then read that recipe', assertSucceeds(getDoc(doc(as('cred2'), 'recipes', 'r-lnk'))));
await check("…but not use the code for another recipe", assertFails(setDoc(doc(as('cred2'), 'shareAccess', 'r-lnk2_cred2'), { rid: 'r-lnk2', uid: 'cred2', code: 'code1234abcd', at: 1 })));
await check("…or read the other recipe", assertFails(getDoc(doc(as('cred2'), 'recipes', 'r-lnk2'))));
await check("…or change the recipe", assertFails(updateDoc(doc(as('cred2'), 'recipes', 'r-lnk'), { t: 'X' })));
await check("a made-up code doesn't work", assertFails(setDoc(doc(as('cred1'), 'shareAccess', 'r-lnk2_cred1'), { rid: 'r-lnk2', uid: 'cred1', code: 'nonexistent99', at: 1 })));
await check('an employee can ask to share a recipe', assertSucceeds(setDoc(doc(as('gvemp'), 'golive', 'gl-share1'), { uid: 'gvemp', byName: 'E', rid: 'r-lnk2', title: 'Other cake', status: 'open', created: 1, kind: 'share', to: 'cred1', sec: 'link' })));

// Link-only accounts (4.97)
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'users', 'lonly'), { name: 'Link Only', status: 'approved', role: 'public', linkOnly: true, created: 1, favs: [] });
  await setDoc(doc(d, 'recipes', 'r-lopub'), { t: 'Public for link-only check', c: 'Cakes', pub: true, s: [] }); });
await check("a link-only account can't read public recipes", assertFails(getDoc(doc(as('lonly'), 'recipes', 'r-lopub'))));
await check('…can ask for a full account', assertSucceeds(updateDoc(doc(as('lonly'), 'users', 'lonly'), { upgradeAsk: 5 })));
await check("…but can't upgrade itself", assertFails(updateDoc(doc(as('lonly'), 'users', 'lonly'), { linkOnly: false })));
await check('an admin can upgrade it to a customer', assertSucceeds(updateDoc(doc(ADM, 'users', 'lonly'), { linkOnly: false, upgradeAsk: 0, role: 'public' })));
await check('…and then it reads public recipes', assertSucceeds(getDoc(doc(as('lonly'), 'recipes', 'r-lopub'))));

// A link to a waiting recipe (4.98)
await check('an admin can make a link to a waiting recipe', assertSucceeds(setDoc(doc(ADM, 'shares', 'subcode12345'), { rid: 's-shr', by: 'Adm', at: 1, kind: 'sub' })));
await check('someone with it can claim it', assertSucceeds(setDoc(doc(as('cred2'), 'shareAccess', 's-shr_cred2'), { rid: 's-shr', uid: 'cred2', code: 'subcode12345', at: 1, kind: 'sub' })));
await check('…and read that waiting recipe', assertSucceeds(getDoc(doc(as('cred2'), 'submissions', 's-shr'))));

// Sign-in problems (5.00)
await check('someone signed in without a profile can tell the admins', assertSucceeds(setDoc(doc(as('lostone'), 'signinIssues', 'lostone'), { kind: 'removed', name: 'Lost One', email: '', at: 1 })));
await check('…but not for someone else', assertFails(setDoc(doc(as('lostone'), 'signinIssues', 'someoneelse'), { kind: 'removed', name: 'X', email: '', at: 1 })));
await check("…and members can't read them", assertFails(getDoc(doc(G, 'signinIssues', 'lostone'))));
await check('admins read them', assertSucceeds(getDoc(doc(ADM, 'signinIssues', 'lostone'))));
await check('admins clear them', assertSucceeds(deleteDoc(doc(ADM, 'signinIssues', 'lostone'))));
// Sign in with name or account number (5.01)
{ const L = { s: 'c2FsdA==', iv: 'aXZpdml2aXZpdml2', ct: 'Y2lwaGVy' };
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, 'users', 'numowner'), { name: 'Num Owner', status: 'approved', no: 4242 });
    await setDoc(doc(d, 'names', 'num owner'), { uid: 'numowner', email: '' });
    await setDoc(doc(d, 'names', 'fake owner'), { uid: 'fakeowner', email: 'm1@gittys-kitchen.app' }); });
  await check('a member locks their email under their own account number', assertSucceeds(setDoc(doc(as('numowner'), 'numLocks', '4242'), { uid: 'numowner', lock: L })));
  await check("…but not under someone else's number", assertFails(setDoc(doc(as('numowner'), 'numLocks', '4243'), { uid: 'numowner', lock: L })));
  await check("…and nobody else can take over their number", assertFails(setDoc(doc(as('fakeowner'), 'numLocks', '4242'), { uid: 'fakeowner', lock: L })));
  await check('anyone can look up a number to sign in (it is locked), but not list them', assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'numLocks', '4242'))));
  await check('…not list them', assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'numLocks'))));
  await check('a member puts their locked email on their name', assertSucceeds(updateDoc(doc(as('numowner'), 'names', 'num owner'), { lock: L })));
  await check("…but can't change anything else with it", assertFails(updateDoc(doc(as('numowner'), 'names', 'num owner'), { lock: L, uid: 'x' })));
  await check("…and can't lock a name that isn't theirs", assertFails(updateDoc(doc(as('fakeowner'), 'names', 'num owner'), { lock: L }))); }

// Phone numbers as usernames (5.04)
{ const L = { s: 'c2FsdA==', iv: 'aXZpdml2aXZpdml2', ct: 'Y2lwaGVy' };
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, 'users', 'phowner'), { name: 'Ph Owner', status: 'approved', no: 5151 });
    await setDoc(doc(d, 'users', 'phother'), { name: 'Ph Other', status: 'approved', no: 5152 }); });
  await check('a member adds their own phone number', assertSucceeds(updateDoc(doc(as('phowner'), 'users', 'phowner'), { phone: '18455550101' })));
  await check("…but not something that isn't a phone number", assertFails(updateDoc(doc(as('phowner'), 'users', 'phowner'), { phone: '12ab' })));
  await check("…or someone else's", assertFails(updateDoc(doc(as('phowner'), 'users', 'phother'), { phone: '18455550102' })));
  await check('a member locks their email under their own phone number', assertSucceeds(setDoc(doc(as('phowner'), 'phoneLocks', '18455550101'), { uid: 'phowner', lock: L })));
  await check("…not under a number that isn't on their profile", assertFails(setDoc(doc(as('phowner'), 'phoneLocks', '18455550199'), { uid: 'phowner', lock: L })));
  await check("the same phone can't go on a second profile while the first one signs in with it", assertFails(updateDoc(doc(as('phother'), 'users', 'phother'), { phone: '18455550101' })));
  await check("…and can't take over its sign-in", assertFails(setDoc(doc(as('phother'), 'phoneLocks', '18455550101'), { uid: 'phother', lock: L })));
  await check('anyone can look up a phone number to sign in, but not list them', assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'phoneLocks', '18455550101'))).then(() => assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'phoneLocks')))));
  await check('a member removes their phone and its lock', assertSucceeds(updateDoc(doc(as('phowner'), 'users', 'phowner'), { phone: '' }).then(() => deleteDoc(doc(as('phowner'), 'phoneLocks', '18455550101'))))); }

// A reset copies the employee's permissions, only as they were (5.08)
await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
  await setDoc(doc(d, 'users', 'rkold'), { name: 'Reset Keeper', status: 'approved', role: 'employee', no: 6161, perms: { yoely: true } });
  await setDoc(doc(d, 'names', 'reset keeper'), { uid: 'rknew', email: 'mrk@gittys-kitchen.app', code: 'RKCODE01' }); });
await check("a reset can't give the new sign-in more permissions", assertFails(setDoc(doc(as('rknew'), 'users', 'rknew'), { name: 'Reset Keeper', status: 'approved', role: 'employee', no: 6161, from: 'rkold', created: 1, favs: [], was: [], perms: { yoely: true, members: true } })));
await check('a reset copies the permissions as they were', assertSucceeds(setDoc(doc(as('rknew'), 'users', 'rknew'), { name: 'Reset Keeper', status: 'approved', role: 'employee', no: 6161, from: 'rkold', created: 1, favs: [], was: [], perms: { yoely: true }, opened: ['r1'] })));

// Sharing gives the person their own pass (5.10)
await check('an admin gives a member a pass to a shared recipe', assertSucceeds(setDoc(doc(ADM, 'shareAccess', 'r-hid_pub'), { rid: 'r-hid', uid: 'pub', code: 'direct', at: 1 })));
await check("…a member can't give themselves one without a link", assertFails(setDoc(doc(PUB, 'shareAccess', 'r-old_pub'), { rid: 'r-old', uid: 'pub', code: 'direct', at: 1 })));
await check("…and an admin can't give one to someone who isn't a member", assertFails(setDoc(doc(ADM, 'shareAccess', 'r-hid_nobody'), { rid: 'r-hid', uid: 'nobody', code: 'direct', at: 1 })));

// Stronger locks (5.11): the number of PBKDF2 rounds may be stored, within limits
{ const L2 = { s: 'c2FsdA==', iv: 'aXZpdml2aXZpdml2', ct: 'Y2lwaGVy', n: 600000 };
  await check('a lock may say it uses 600,000 rounds', assertSucceeds(setDoc(doc(as('numowner'), 'numLocks', '4242'), { uid: 'numowner', lock: L2 })));
  await check('…but not a weaker number', assertFails(setDoc(doc(as('numowner'), 'numLocks', '4242'), { uid: 'numowner', lock: Object.assign({}, L2, { n: 1000 }) }))); }

// Share links can be listed and stopped by admins (5.12)
await check('admins list a recipe\'s share links', assertSucceeds(getDocs(query(collection(ADM, 'shares'), where('rid', '==', 'r-hid')))));
await check("…members can't", assertFails(getDocs(query(collection(PUB, 'shares'), where('rid', '==', 'r-hid')))));

// 5.14–5.20
await check('a member reads a doorbell channel', assertSucceeds(getDoc(doc(PUB, 'bells', 'adm'))));
await check('a member asks to be kept posted', assertSucceeds(setDoc(doc(PUB, 'follows', 'subX_pub'), { id: 'subX', uid: 'pub', at: 1 })));
await check("…but not for someone else", assertFails(setDoc(doc(PUB, 'follows', 'subX_adm'), { id: 'subX', uid: 'adm', at: 1 })));
await check("a customer can't see original cards", assertFails(getDoc(doc(PUB, 'cards', 'c1'))));
await check('admins can', assertSucceeds(getDoc(doc(ADM, 'cards', 'c1'))));
await check('someone sets their own quiet times', assertSucceeds(setDoc(doc(PUB, 'quiet', 'pub'), { shabbos: true, night: true, from: '23:00', to: '07:00' })));
await check("…not someone else's", assertFails(setDoc(doc(PUB, 'quiet', 'adm'), { shabbos: false, night: false, from: '23:00', to: '07:00' })));
await check('admins choose Coming up recipes', assertSucceeds(setDoc(doc(ADM, 'meta', 'comingup'), { picks: { chanukah: { add: ['r1'], drop: [] } } })));
await check("…members can't", assertFails(setDoc(doc(PUB, 'meta', 'comingup'), { picks: {} })));

// 5.30 / 5.32 calories
const NU = { serv: 8, per: 'slice', total: 2000, cal: 250, h: 'abc', at: 1, v: 1 };
await check('a customer can read calories', assertSucceeds(getDoc(doc(PUB, 'nutrition', 'r1'))));
await check('before 5.32 is approved, a customer may save calories', assertSucceeds(setDoc(doc(PUB, 'nutrition', 'r1'), NU)));
await check('…but not odd fields', assertFails(setDoc(doc(PUB, 'nutrition', 'r1'), { ...NU, x: 1 })));
await check('the owner approves 5.32', assertSucceeds(setDoc(doc(OWN, 'meta', 'features'), { on: { nk: true, calteam: true }, by: 'Owner', at: 2 })));
await check("then a customer can't save calories", assertFails(setDoc(doc(PUB, 'nutrition', 'r2'), NU)));
await check("…nor an employee who can't edit recipes", assertFails(setDoc(doc(EMP, 'nutrition', 'r2'), NU)));
await check('…an admin can', assertSucceeds(setDoc(doc(ADM, 'nutrition', 'r3'), NU)));
await check('…an employee with "Edit recipes directly" can', assertSucceeds(setDoc(doc(as('ed2'), 'nutrition', 'r4'), NU)));
await check('…and customers still read them', assertSucceeds(getDoc(doc(PUB, 'nutrition', 'r3'))));

// 5.33 drafts: only yours
const DRF = { uid: 'pub', rid: '', subId: '', cat: 'Cakes', t: 'My cake', k: { t: 'My cake' }, secs: [{ ing: true, h: '', items: 'flour' }], pre: [], at: 1, mode: 'new' };
await check('a member can keep a draft', assertSucceeds(setDoc(doc(PUB, 'drafts', 'd1'), DRF)));
await check('…and read it back', assertSucceeds(getDoc(doc(PUB, 'drafts', 'd1'))));
await check("…but not as someone else", assertFails(setDoc(doc(PUB, 'drafts', 'd2'), { ...DRF, uid: 'emp' })));
await check("others can't read it", assertFails(getDoc(doc(EMP, 'drafts', 'd1'))));
await check("others can't take it over", assertFails(setDoc(doc(EMP, 'drafts', 'd1'), { ...DRF, uid: 'emp' })));
await check("others can't delete it", assertFails(deleteDoc(doc(EMP, 'drafts', 'd1'))));
await check('…but its owner can', assertSucceeds(deleteDoc(doc(PUB, 'drafts', 'd1'))));

// 5.46 securerules
await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  // 'emp' was removed earlier ('owner can remove an admin'): bring a team employee back for these checks
  await setDoc(doc(d, 'users', 'emp'), { name: 'Emp', status: 'approved', role: 'employee', created: 1, favs: [] });
  await setDoc(doc(d, 'names', 'emp'), { uid: 'emp', email: 'emp@x' });
  await setDoc(doc(d, 'users', 'pub2'), { name: 'Pub Two', status: 'approved', role: 'public', created: 1, favs: [] });
  await setDoc(doc(d, 'bells', 'pub2'), { topic: 'gk-bell-0123456789abcdef' }); await setDoc(doc(d, 'bells', 'emp'), { topic: 'gk-bell-fedcba9876543210' });
  await setDoc(doc(d, 'quiet', 'pub2'), { shabbos: true, night: false, from: '23:00', to: '07:00' }); await setDoc(doc(d, 'quiet', 'emp'), { shabbos: true, night: false, from: '23:00', to: '07:00' });
  await setDoc(doc(d, 'users', 'old1'), { name: 'Reset Me', status: 'approved', role: 'public', created: 1, favs: [] });
  await setDoc(doc(d, 'names', 'reset me'), { uid: 'old1', email: 'r@x' });
  await setDoc(doc(d, 'resets', 'ABCDEFGHJKMN'), { key: 'reset me', uid: 'old1', by: 'self', created: 1, expires: null });
});
await check('before 5.46: a customer may still read another customer\'s doorbell', assertSucceeds(getDoc(doc(PUB, 'bells', 'pub2'))));
const F546 = (await (async () => { let on = {}; await env.withSecurityRulesDisabled(async c => { on = ((await getDoc(doc(c.firestore(), 'meta', 'features'))).data() || {}).on || {}; }); return on; })());
await check('the owner approves 5.46', assertSucceeds(setDoc(doc(OWN, 'meta', 'features'), { on: { ...F546, securerules: true }, by: 'Owner', at: 3 })));
await check("then a customer can't read another customer's doorbell", assertFails(getDoc(doc(PUB, 'bells', 'pub2'))));
await check("…but can still ring the team's doorbell", assertSucceeds(getDoc(doc(PUB, 'bells', 'emp'))));
await check("…and read their own", assertSucceeds(getDoc(doc(as('pub2'), 'bells', 'pub2'))));
await check("a customer can't read another customer's quiet times", assertFails(getDoc(doc(PUB, 'quiet', 'pub2'))));
await check("…but can read the team's (to send quietly)", assertSucceeds(getDoc(doc(PUB, 'quiet', 'emp'))));
await check("…and the team can read anyone's", assertSucceeds(getDoc(doc(EMP, 'quiet', 'pub2'))));
await check('an admin can still change an employee\'s permissions', assertSucceeds(updateDoc(doc(ADM, 'users', 'emp'), { perms: { inbox: true } })));
await check("…but not their email", assertFails(updateDoc(doc(ADM, 'users', 'emp'), { email: 'evil@x' })));
await check("…nor their name", assertFails(updateDoc(doc(ADM, 'users', 'emp'), { name: 'Someone Else' })));
await check("the owner can't change another person's email either", assertFails(updateDoc(doc(OWN, 'users', 'emp'), { email: 'evil@x' })));
await check('…but can change their role', assertSucceeds(updateDoc(doc(OWN, 'users', 'pub2'), { role: 'public', status: 'approved' })));
const NEW1 = as('new1'), NEW2 = as('new2');
await check("a recovery code can't be used without being used up", assertFails(setDoc(doc(NEW1, 'names', 'reset me'), { uid: 'new1', email: 'n1@x', code: 'ABCDEFGHJKMN', from: 'old1' })));
await check('…used up in the same save, it works', assertSucceeds((async () => { const b = writeBatch(NEW1); b.set(doc(NEW1, 'names', 'reset me'), { uid: 'new1', email: 'n1@x', code: 'ABCDEFGHJKMN', from: 'old1' }); b.delete(doc(NEW1, 'resets', 'ABCDEFGHJKMN')); await b.commit(); })()));
await check("…and can never be used again", assertFails((async () => { const b = writeBatch(NEW2); b.set(doc(NEW2, 'names', 'reset me'), { uid: 'new2', email: 'n2@x', code: 'ABCDEFGHJKMN', from: 'old1' }); b.delete(doc(NEW2, 'resets', 'ABCDEFGHJKMN')); await b.commit(); })()));
await check('…the name now belongs to the new sign-in', (async () => { const n = await getDoc(doc(NEW1, 'names', 'reset me')); if (n.data().uid !== 'new1') throw new Error('name is ' + JSON.stringify(n.data())); })());
await check("…and the new sign-in can still read the old profile to copy it", assertSucceeds(getDoc(doc(NEW1, 'users', 'old1'))));
await check('a member can make a recovery code that lasts a year', assertSucceeds(setDoc(doc(NEW1, 'resets', 'QRSTUVWXYZ23'), { key: 'reset me', uid: 'new1', by: 'self', created: 1, expires: Date.now() + 365 * 86400000 })));
await check('…but not one that lasts longer', assertFails(setDoc(doc(NEW1, 'resets', 'QRSTUVWXYZ24'), { key: 'reset me', uid: 'new1', by: 'self', created: 1, expires: Date.now() + 400 * 86400000 })));

// 5.49 rmcat: employees allowed to remove or combine categories
await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  await setDoc(doc(d, 'users', 'rmc'), { name: 'Rm Cat', status: 'approved', role: 'employee', created: 1, favs: [], perms: { rmcat: true } });
  await setDoc(doc(d, 'users', 'mgc'), { name: 'Mg Cat', status: 'approved', role: 'employee', created: 1, favs: [], perms: { mergecat: true } });
  await setDoc(doc(d, 'users', 'nocat'), { name: 'No Cat', status: 'approved', role: 'employee', created: 1, favs: [], perms: {} });
  await setDoc(doc(d, 'recipes', 'rc1'), { t: 'Cat test', c: 'Oops', also: ['Oops2'], code: '9901', updated: 1, history: [] });
});
await check('an employee allowed to remove categories can move its recipes', assertSucceeds(updateDoc(doc(as('rmc'), 'recipes', 'rc1'), { c: 'Cakes', code: '9902', oldCodes: [], history: [], updated: 2 })));
await check('…and take it off a recipe\'s extra categories', assertSucceeds(updateDoc(doc(as('rmc'), 'recipes', 'rc1'), { also: [], updated: 3 })));
await check('…and save the category list', assertSucceeds(setDoc(doc(as('rmc'), 'meta', 'codes'), { cats: {}, secs: {}, removed: ['Oops'] })));
await check('…but not change anything else on a recipe', assertFails(updateDoc(doc(as('rmc'), 'recipes', 'rc1'), { t: 'Renamed', updated: 4 })));
await check('an employee allowed to combine categories can move recipes too', assertSucceeds(updateDoc(doc(as('mgc'), 'recipes', 'rc1'), { c: 'Oops', also: ['Cakes'], updated: 5 })));
await check("an employee without either can't change a recipe's extra categories", assertFails(updateDoc(doc(as('nocat'), 'recipes', 'rc1'), { also: [], updated: 6 })));

// 5.54 backupfull + 5.56 chatall
await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  await setDoc(doc(d, 'users', 'emp'), { name: 'Emp', status: 'approved', role: 'employee', created: 1, favs: [] });
  await setDoc(doc(d, 'users', 'adm'), { name: 'Adm', status: 'approved', role: 'admin', created: 1, favs: [] });
  await setDoc(doc(d, 'scans', 'a'.repeat(64)), { json: '{}', at: 1, by: 'adm' });
  await setDoc(doc(d, 'threads', 'ch1'), { by: 'emp', lastBy: 'emp', members: ['emp', 'adm'], names: {}, chat: 'dm', msgs: Array.from({ length: 200 }, (_, i) => ({ by: 'emp', name: 'E', text: 'm' + i, at: i })), updated: 1, readAt: {}, done: false });
});
const F554 = await (async () => { let on = {}; await env.withSecurityRulesDisabled(async c => { on = ((await getDoc(doc(c.firestore(), 'meta', 'features'))).data() || {}).on || {}; }); return on; })();
await check("before 5.54 is approved, an admin can't list all settings", assertFails(getDocs(collection(ADM, 'meta'))));
await check('before 5.56 is approved, a chat stops at 200 messages', assertFails(updateDoc(doc(EMP, 'threads', 'ch1'), { msgs: Array.from({ length: 201 }, (_, i) => ({ by: 'emp', name: 'E', text: 'm' + i, at: i })), lastBy: 'emp', updated: 2 })));
await check('the owner approves 5.54 and 5.56', assertSucceeds(setDoc(doc(OWN, 'meta', 'features'), { on: { ...F554, backupfull: true, chatall: true }, by: 'Owner', at: 4 })));
await check('then an admin can list all settings for the backup', assertSucceeds(getDocs(collection(ADM, 'meta'))));
await check('…and the scanner readings', assertSucceeds(getDocs(collection(ADM, 'scans'))));
await check("…but an employee can't", assertFails(getDocs(collection(EMP, 'scans'))));
await check('a chat keeps more than 200 messages', assertSucceeds(updateDoc(doc(EMP, 'threads', 'ch1'), { msgs: Array.from({ length: 201 }, (_, i) => ({ by: 'emp', name: 'E', text: 'm' + i, at: i })), lastBy: 'emp', updated: 2 })));
await check('the oldest messages can move to earlier messages in the same step', assertSucceeds((async () => { const b = writeBatch(EMP);
  b.set(doc(EMP, 'threadOld', 'ch1_1'), { thread: 'ch1', part: 1, members: ['emp', 'adm'], msgs: [{ by: 'emp', name: 'E', text: 'm0', at: 0 }], at: 3, by: 'emp' });
  b.update(doc(EMP, 'threads', 'ch1'), { msgs: [{ by: 'emp', name: 'E', text: 'm1', at: 1 }], oldParts: 1, lastBy: 'emp', updated: 3 }); await b.commit(); })()));
await check("…but a chat can't say it moved messages without saving them", assertFails(updateDoc(doc(EMP, 'threads', 'ch1'), { oldParts: 2, lastBy: 'emp', updated: 4 })));
await check('the members can read the earlier messages', assertSucceeds(getDoc(doc(as('adm'), 'threadOld', 'ch1_1'))));
await check("…someone who isn't in the chat can't", assertFails(getDoc(doc(as('ed2'), 'threadOld', 'ch1_1'))));
await check("…and nobody can change or delete them", assertFails(updateDoc(doc(EMP, 'threadOld', 'ch1_1'), { msgs: [] })));
await check("a non-member can't write earlier messages for someone else's chat", assertFails(setDoc(doc(PUB, 'threadOld', 'ch1_2'), { thread: 'ch1', part: 2, members: ['emp', 'adm'], msgs: [{ text: 'fake' }], at: 5, by: 'pub' })));

// 5.62 signinserver: the private sign-in list
await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  await setDoc(doc(d, 'users', 'sgn'), { name: 'Sign Test', status: 'approved', role: 'public', created: 1, favs: [], no: 77, phone: '18455550000' });
  await setDoc(doc(d, 'names', 'sign test'), { uid: 'sgn', email: '' });
  await setDoc(doc(d, 'users', 'sgn2'), { name: 'Other Person', status: 'approved', role: 'public', created: 1, favs: [], no: 78 });
  await setDoc(doc(d, 'names', 'other person'), { uid: 'sgn2', email: '' });
});
const SG = env.authenticatedContext('sgn', { email: 'sign@example.com' }).firestore(), SG2 = env.authenticatedContext('sgn2', { email: 'other@example.com' }).firestore();
const F562 = await (async () => { let on = {}; await env.withSecurityRulesDisabled(async c => { on = ((await getDoc(doc(c.firestore(), 'meta', 'features'))).data() || {}).on || {}; }); return on; })();
await check("before 5.62 is approved, nobody writes the sign-in list", assertFails(setDoc(doc(SG, 'signin', 'name:sign test'), { uid: 'sgn', email: 'sign@example.com', at: 1 })));
await check('the owner approves 5.62', assertSucceeds(setDoc(doc(OWN, 'meta', 'features'), { on: { ...F562, signinserver: true }, by: 'Owner', at: 5 })));
await check('a member adds their own name to the sign-in list', assertSucceeds(setDoc(doc(SG, 'signin', 'name:sign test'), { uid: 'sgn', email: 'sign@example.com', at: 1 })));
await check('…their own member number', assertSucceeds(setDoc(doc(SG, 'signin', 'no:77'), { uid: 'sgn', email: 'sign@example.com', at: 1 })));
await check('…and their own phone', assertSucceeds(setDoc(doc(SG, 'signin', 'phone:18455550000'), { uid: 'sgn', email: 'sign@example.com', at: 1 })));
await check("…but not with an email that isn't theirs", assertFails(setDoc(doc(SG, 'signin', 'name:sign test'), { uid: 'sgn', email: 'evil@example.com', at: 2 })));
await check("…nor someone else's name", assertFails(setDoc(doc(SG, 'signin', 'name:other person'), { uid: 'sgn', email: 'sign@example.com', at: 1 })));
await check("…nor someone else's number", assertFails(setDoc(doc(SG, 'signin', 'no:78'), { uid: 'sgn', email: 'sign@example.com', at: 1 })));
await check("…nor point someone else's entry at their account", assertFails(setDoc(doc(SG2, 'signin', 'name:sign test'), { uid: 'sgn2', email: 'other@example.com', at: 3 })));
await check("nobody can read the sign-in list from the app – not the member", assertFails(getDoc(doc(SG, 'signin', 'name:sign test'))));
await check("…not someone signed out", assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'signin', 'name:sign test'))));
await check("…not even the owner", assertFails(getDoc(doc(OWN, 'signin', 'name:sign test'))));
await check("…and nobody can list it", assertFails(getDocs(collection(OWN, 'signin'))));
await check('a member can remove their own entry', assertSucceeds(deleteDoc(doc(SG, 'signin', 'no:77'))));

await env.cleanup();
console.log(`\n${pass} passed, ${fail} failed`);
console.log(`::notice::Rule checks: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
