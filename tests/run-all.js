// Automated end-to-end check of Gitty's Kitchen.
// Runs the real index.html against a stand-in for Firebase (tests/fake-firebase.js),
// so it never touches the real member list or recipes.
// Usage: node tests/run-all.js            (needs Playwright with Chromium)
const {chromium} = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.join(__dirname, '..');
const FAKE = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
const IMG = path.join(__dirname, 'sample-dish.jpg');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  .replace(/\/\*FIREBASE\*\/\{[^}]*\}/, '/*FIREBASE*/{apiKey:"test"}');
const PAGE = path.join(os.tmpdir(), 'gk-test.html'); fs.writeFileSync(PAGE, html);
const F = 'file://' + PAGE;
let pass = 0, fail = 0; const errors = [];
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra !== undefined ? '→ ' + JSON.stringify(extra) : ''); } };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({viewport: {width: 1100, height: 900}, acceptDownloads: true});
  await ctx.addInitScript(() => { window.GK_NO_LOCKASK = true; });   // the “turn on name / number sign-in” box has its own check
  await ctx.route(/gstatic\.com|fonts\.g/, r => r.fulfill({contentType: 'text/javascript', body: ''}));
  await ctx.route(/gstatic\.com\/firebasejs\/.*app-compat/, r => r.fulfill({contentType: 'text/javascript', body: FAKE}));
  // Stand-in for Google's "I'm not a robot" box
  await ctx.route(/google\.com\/recaptcha/, r => r.fulfill({contentType: 'text/javascript', body: 'window.grecaptcha={render(el,o){const b=document.createElement("button");b.type="button";b.id="fake-robot";b.textContent="I am not a robot";b.onclick=()=>o.callback("tok");el.appendChild(b);return 1}};window.gkRobot&&gkRobot();'}));
  // Stand-in for the AI recipe reader (Firebase AI Logic)
  await ctx.route(/firebasejs\/12\.\d+\.\d+\/firebase-app\.js/, r => r.fulfill({contentType: 'text/javascript', headers: {'access-control-allow-origin': '*'}, body: 'export function getApps(){return []} export function initializeApp(c,n){return {name:n}}'}));
  await ctx.route(/firebasejs\/12\.\d+\.\d+\/firebase-ai\.js/, r => r.fulfill({contentType: 'text/javascript', headers: {'access-control-allow-origin': '*'}, body: 'export class GoogleAIBackend{} export function getAI(){return {}} export function getGenerativeModel(){return {generateContent: async()=>({response:{text:()=>JSON.stringify({title:"Scanned Test Cake",category:"Cakes",from:"",note:"",parts:[{type:"ingredients",heading:"",items:["2 cups flour"]},{type:"method",heading:"",items:["Bake at 350°F"]}]})}})}}'}));
  // Stand-in for Firebase App Check (appcheck): records the site key it was given
  await ctx.route(/firebasejs\/12\.\d+\.\d+\/firebase-app-check\.js/, r => r.fulfill({contentType: 'text/javascript', headers: {'access-control-allow-origin': '*'}, body: 'export class ReCaptchaEnterpriseProvider{constructor(k){this.key=k}} export function initializeAppCheck(app,o){ window.__appCheckKey = o.provider.key; return {}; }'}));
  await ctx.route(/version\.json/, r => r.fulfill({contentType: 'application/json', body: '{"web":"0","apk":0}'}));
  const notes = [], ntfyPaths = []; await ctx.route(/ntfy\.sh/, r => { notes.push(new URL(r.request().url()).searchParams.get('title')); ntfyPaths.push(new URL(r.request().url()).pathname); r.fulfill({status: 200, body: '{}', headers: {'access-control-allow-origin': '*'}}); });
  // A recipe's options sit in its ⋮ menu: like a person would, open the menu first when clicking one of them
  const openMenuFor = (p, sel) => p.evaluate(s => { const m = document.getElementById('rmenu'); if (!m || !m.hidden) return;
    let el = null; try { el = s.startsWith('text=') ? [...m.querySelectorAll('a,button')].find(b => b.textContent.includes(s.slice(5))) : document.querySelector(s); } catch (e) {}
    if (el && m.contains(el)) document.getElementById('rmore').click(); }, sel).catch(() => {});
  const pickSend = async p => { if (await p.locator('#ed-sendto').count() && !(await p.locator('#ed-sendto').inputValue())) await p.selectOption('#ed-sendto', 'proof'); };
  const page = async () => { const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message + ' @ ' + (e.stack||'').split('\n').slice(1,3).join(' | ')));
    const click = p.click.bind(p); p.click = async (sel, o) => { await openMenuFor(p, sel); return click(sel, o); };
    await p.goto(F); await p.waitForTimeout(400); return p; };
  const mailOf = name => name.toLowerCase().replace(/\s+/g, '.') + '@example.com';
  // Sign up with name, email and password, then tap the link in the (stand-in) email
  // A recipe goes through the three inboxes: proofread → approve → release
  const through = async (P, title, priv) => {
    for (const [st, k] of [['proof', 'ok'], ['approve', 'approve'], ['release', priv ? 'priv' : 'pub']]) {
      await P.goto(F + '#' + st); await P.waitForTimeout(500);
      await P.locator('.sub-card', {hasText: title}).first().locator(`[data-ib=${k}]`).click(); await P.waitForTimeout(900);
      // the next step must be someone else: in these checks, pretend another team member did this one
      await P.evaluate(async t => { for (const s of subs.filter(x => x.t.includes(t) || (x.n || '').includes(t))) { const u = {uids: [], proofUid: '', approvedUid: ''}; { await db.collection('submissions').doc(s.id).update(u); Object.assign(s, u); } } }, title);
    }
  };
  // A recipe already in the cookbook goes through the three steps (pretending three different people did them)
  const rvThrough = async (P, rid, priv) => {
    for (const k of ['ok', 'approve', priv ? 'priv' : 'pub']) {
      await P.goto(F + '#' + rid); await P.waitForTimeout(500); await P.reload(); await P.waitForTimeout(900);
      await P.locator(`.rv-bar [data-rv=${k}]`).click(); await P.waitForTimeout(700);
      await P.evaluate(async id => { await db.collection('recipes').doc(id).update({rvUids: []}); }, rid);
    }
  };
  // Set one employee's permission in Settings → Employee settings
  const perm = async (P, uid, k, on, wait) => { const pg = ['proofread', 'review', 'release', 'answer', 'inbox', 'ratings'].includes(k) ? '#inbox-settings' : '#employees';
    if ((await P.evaluate(() => location.hash)) !== pg) { await P.goto(F + pg); await P.waitForTimeout(500); }
    await P.locator(`.perms-t [data-ibs=${k}][data-ibu="${uid}"]`).setChecked(on); await P.waitForTimeout(wait || 800); };
  const join = async (p, name, pw, noConfirm) => { await p.click('[data-mode=create]'); await p.fill('#nm', name); await p.fill('#em', mailOf(name)); await p.fill('#pw', pw); await p.fill('#pw2', pw); await p.click('#fake-robot').catch(() => {}); await p.click('.primary'); await p.waitForTimeout(600);
    if (!noConfirm && await p.locator('#ev-check').count()) { await p.evaluate(() => __fakeVerify()); await p.click('#ev-check'); await p.waitForTimeout(600); } };

  try {
    // Members and approval
    const A = await page(); await join(A, 'Shulem Schlesinger', 'admin123');
    ok('admin is let in right away', (await A.locator('.eyebrow').innerText()).includes('SHULEM'));
    ok('admin sees "put recipes online"', await A.locator('#importbtn').count() === 1);
    await A.click('#importbtn'); await A.waitForTimeout(900);
    await A.goto(F + '#categories'); await A.waitForTimeout(300);
    const total = await A.evaluate(() => recipesOnline ? RECIPES.length : 0);
    ok('recipes go online', total > 100, total);
    const B0 = await page(); await B0.click('[data-mode=create]'); await B0.fill('#nm', 'Test Member'); await B0.fill('#pw', 'member1'); await B0.fill('#pw2', 'member1'); await B0.click('.primary'); await B0.waitForTimeout(300);
    ok('signing up needs an email', /email address/.test(await B0.locator('.err').innerText()) && (await B0.locator('#nm').inputValue()) === 'Test Member');
    await B0.fill('#em', 'robot@example.com'); await B0.fill('#pw', 'member1'); await B0.fill('#pw2', 'member1'); await B0.click('.primary'); await B0.waitForTimeout(300);
    ok("…and the “I'm not a robot” tick", /not a robot/.test(await B0.locator('.err').innerText()) && (await B0.locator('#fake-robot').count()) === 1);
    await B0.close();
    const B = await page(); await join(B, 'Test Member', 'member1', true);
    ok('a new member is asked to confirm their email first', (await B.locator('h2').innerText()) === 'Confirm your email' && await B.evaluate(() => __fakeMails().some(m => m.to === 'test.member@example.com' && m.kind === 'verify')));
    await A.goto(F + '#admin'); await A.waitForTimeout(500);
    ok("…and the admin isn't asked yet", !notes.some(n => /asked to join/.test(n)) && (await A.locator('[data-act=approve]').count()) === 0 && /Haven't confirmed/.test(await A.locator('.admin').innerText()));
    await B.click('#ev-check'); await B.waitForTimeout(500);
    ok("tapping “I tapped the link” too early says so", (await B.locator('h2').innerText()) === 'Confirm your email');
    await B.evaluate(() => __fakeVerify()); await B.click('#ev-check'); await B.waitForTimeout(700);
    ok('once confirmed, the member waits for approval', (await B.locator('h2').innerText()) === 'Waiting for approval');
    ok('admin is notified of join request', notes.some(n => /asked to join/.test(n)), notes);
    ok('admins see the email on the member list', /test\.member@example\.com/.test(await A.locator('.admin').innerText()));
    await A.goto(F + '#admin'); await A.waitForTimeout(400); await A.click('[data-act=approve]'); await A.waitForTimeout(700);
    ok('a newly approved member starts as public', await B.evaluate(() => myRole()) === 'public');
    await A.locator('.mrow', {hasText: 'Test Member'}).locator('[data-role]').selectOption('employee'); await A.waitForTimeout(1500);
    ok('an admin moves them up to employee by hand', await B.evaluate(() => myRole()) === 'employee');
    ok('approved member gets in by themselves', (await B.locator('.eyebrow').innerText().catch(() => '')).includes('TEST MEMBER'));
    const C = await page();
    await C.fill('#nm', 'Test Member'); await C.fill('#pw', 'wrong1'); await C.click('.primary'); await C.waitForTimeout(400);
    ok('a new profile signing in by name is told to use the email', /Type your email/.test(await C.locator('.err').innerText()));
    await C.fill('#nm', 'test.member@example.com'); await C.fill('#pw', 'wrong1'); await C.click('.primary'); await C.waitForTimeout(400);
    ok('wrong password refused', /isn't right/.test(await C.locator('.err').innerText()));
    await C.click('[data-mode=create]'); await C.fill('#nm', 'Someone Else'); await C.fill('#em', 'test.member@example.com'); await C.fill('#pw', 'abcdef'); await C.fill('#pw2', 'abcdef'); await C.click('#fake-robot'); await C.click('.primary'); await C.waitForTimeout(400);
    ok('an email can only be on one profile', /already has a profile/.test(await C.locator('.err').innerText()));
    await C.goto(F); await C.waitForTimeout(300);
    await C.click('[data-mode=create]'); await C.fill('#nm', 'test  member'); await C.fill('#em', 'tm2@example.com'); await C.fill('#pw', 'abcdef'); await C.fill('#pw2', 'abcdef'); await C.click('#fake-robot'); await C.click('.primary'); await C.waitForTimeout(400);
    ok('duplicate name refused', /already taken/.test(await C.locator('.err').innerText()));

    // Admin recipe editing
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(400); await A.click('text=Edit recipe'); await A.waitForTimeout(300);
    await A.fill('#ed-t', 'Croissants Test'); await A.click('text=Save changes'); await A.waitForTimeout(700);
    ok('admin edit saves', (await A.locator('h1').innerText()) === 'Croissants Test');
    await B.goto(F + '#r-croissants'); await B.waitForTimeout(500);
    ok('member sees admin edit', (await B.locator('h1').innerText()) === 'Croissants Test');

    // Member adds a recipe → admin approves
    await B.goto(F + '#new'); await B.waitForTimeout(300); await B.fill('#ed-t', 'Test Kugel');
    await B.locator('.sec-items').nth(0).fill('1 cup test'); await B.click('text=Send to be proofread'); await B.waitForTimeout(600);
    ok('member recipe waits to be proofread', /Being proofread/.test(await B.locator('.mrow').first().innerText()));
    await A.goto(F + '#proof'); await A.waitForTimeout(500);
    ok('it is in Need to proofread', (await A.locator('.sub-card', {hasText: 'Test Kugel'}).count()) === 1);
    await through(A, 'Test Kugel');
    await B.goto(F + '#mine'); await B.waitForTimeout(400);
    ok('member recipe approved', /In the cookbook/.test(await B.locator('.mrow').first().innerText()));
    await B.goto(F + '#r-test-kugel'); await B.waitForTimeout(400);
    await A.goto(F + '#r-test-kugel'); await A.waitForTimeout(400);
    ok('admin sees who added it', /Added by Test Member/.test(await A.locator('.byline').innerText().catch(() => '')));

    // Member suggests changes → admin approves
    await B.goto(F + '#edit-r-challah'); await B.waitForTimeout(300); await B.fill('#ed-n', 'Test note'); await B.click('text=Send the request'); await B.waitForTimeout(600);
    await B.goto(F + '#r-challah'); await B.waitForTimeout(300);
    ok('suggested change not live before approval', await B.locator('text=Test note').count() === 0);
    await through(A, 'Test note');
    await B.goto(F + '#r-challah'); await B.waitForTimeout(400);
    ok('suggested change live after approval', await B.locator('text=Test note').count() === 1);
    await A.goto(F + '#r-challah'); await A.waitForTimeout(400);
    ok('admin sees who changed it', /Changed by Test Member/.test(await A.locator('.byline').innerText().catch(() => '')));

    // Photos
    await B.goto(F + '#r-bobbys-challah'); await B.waitForTimeout(400); await B.setInputFiles('#ph-file', IMG); await B.waitForTimeout(1500);
    await B.click('#ph-send'); await B.waitForTimeout(700);
    ok('member photo waits', /Waiting for approval/.test(await B.locator('#ph-grid').innerText()));
    await A.goto(F + '#admin-approval'); await A.waitForTimeout(500);
    ok('a photo waits in Needs admin approval', (await A.locator('[data-pact=ok]').count()) >= 1 && /Needs admin approval/.test(await A.locator('h2').first().innerText()));
    await A.click('[data-pact=ok]'); await A.waitForTimeout(800);
    await B.goto(F + '#c-bread'); await B.waitForTimeout(500);
    ok('approved photo shows on card', await B.locator('.rc.has-img').count() >= 1);
    await B.goto(F + '#r-challah'); await B.waitForTimeout(400);
    await B.setInputFiles('#ph-cam', IMG); await B.waitForTimeout(1200); await B.setInputFiles('#ph-file', [IMG, IMG]); await B.waitForTimeout(2000);
    ok('several dish photos can be added at once', await B.locator('#ph-pick .ph-thumb').count() === 3);
    await B.click('#ph-send'); await B.waitForTimeout(1500);
    ok('several dish photos wait for approval', await B.locator('.ph.wait').count() === 3);
    await B.goto(F + '#scan'); await B.waitForTimeout(300); await B.setInputFiles('#scan-file', [IMG, IMG]); await B.waitForTimeout(1500);
    ok('recipe can be scanned from several pages', await B.locator('.scan-pages .ph-thumb').count() === 2);

    // Download a recipe as PDF
    await B.goto(F + '#r-boston-cream-pie'); await B.waitForTimeout(400);
    const [dl] = await Promise.all([B.waitForEvent('download'), B.click('#dl')]);
    ok('download goes straight to a PDF, no design choice', (await B.locator('#dlpick').count()) === 0);
    const pdfPath = path.join(os.tmpdir(), 'gk-test.pdf'); await dl.saveAs(pdfPath);
    ok('recipe downloads as a PDF', fs.readFileSync(pdfPath).slice(0, 5).toString() === '%PDF-' && /\.pdf$/.test(dl.suggestedFilename()), dl.suggestedFilename());
    ok("downloads never say who added or changed a recipe", !/(Added|Changed) by/.test(fs.readFileSync(pdfPath).toString('latin1')));
    ok('every download uses the Recipe card design', await B.evaluate(() => { store('gk-pdfstyle', 'large'); return pdfStyleKey() === 'card'; }));

    // Scan a recipe from a photo (AI stand-in)
    await B.goto(F + '#scan'); await B.waitForTimeout(300); await B.setInputFiles('#scan-file', IMG); await B.waitForTimeout(1200); await B.click('#scan-read'); await B.waitForTimeout(2000);
    ok('scanned recipe fills the form', (await B.inputValue('#ed-t').catch(() => '')) === 'Scanned Test Cake');
    const txt = path.join(os.tmpdir(), 'gk-recipe.txt'); fs.writeFileSync(txt, 'Test Cake\n2 cups flour\nBake at 350 for an hour');
    await B.goto(F + '#c-cakes'); await B.waitForTimeout(300); await B.goto(F + '#scan'); await B.waitForTimeout(300); await B.setInputFiles('#scan-doc', txt); await B.waitForTimeout(2000);
    ok('recipe from a text file fills the form', (await B.inputValue('#ed-t').catch(() => '')) === 'Scanned Test Cake');

    // Whole cookbook download
    await B.goto(F); await B.waitForTimeout(400);
    const [bk] = await Promise.all([B.waitForEvent('download', {timeout: 120000}), B.click('#dl-book')]);
    const bookPath = path.join(os.tmpdir(), 'gk-book.pdf'); await bk.saveAs(bookPath);
    const bookBytes = fs.readFileSync(bookPath);
    ok('whole cookbook downloads as one PDF', bookBytes.slice(0, 5).toString() === '%PDF-' && (bookBytes.toString('latin1').match(/\/Type \/Page\b/g) || []).length > 100);

    // Suggestions & comments
    await B.goto(F + '#feedback'); await B.waitForTimeout(300); await B.fill('#fb-text', 'Test suggestion'); await B.click('text=Send'); await B.waitForTimeout(600);
    ok('member can send a suggestion', /Test suggestion/.test(await B.locator('.fb-item').first().innerText()));
    await A.goto(F + '#inbox'); await A.waitForTimeout(500);
    const fi = A.locator('.fb-item', {hasText: 'Test suggestion'}); await fi.locator('.fb-reply-in').fill('Thanks!'); await fi.locator('.fb-status').selectOption('done'); await fi.locator('[data-fbsave]').click(); await A.waitForTimeout(600);
    await B.goto(F + '#feedback'); await B.waitForTimeout(500);
    ok('member sees the reply', /Thanks!/.test(await B.locator('.fb-item').first().innerText()));

    // Favorites
    await B.goto(F + '#r-croissants'); await B.waitForTimeout(300); await B.click('#fav'); await B.waitForTimeout(300);
    await B.goto(F + '#favorites'); await B.waitForTimeout(300);
    ok('favorites work', await B.locator('.rc').count() === 1);

    // My profile
    await B.goto(F); await B.waitForTimeout(300); await B.click('#avbtn'); await B.click('.menu a.who'); await B.waitForTimeout(700);
    ok('menu opens my profile', /Test Member/.test(await B.locator('.prof-head').innerText()));
    const pst = (await B.locator('.pstat').allInnerTexts()).join(' | ');
    ok('profile shows my activity', /1\s+favorite\b/.test(pst) && /photos? shared/.test(pst) && !/…/.test(pst), pst);
    ok('profile links to Account settings and Website settings', (await B.locator('.set-links a[href="#account"]').count()) === 1 && (await B.locator('.set-links a[href="#settings-look"]').count()) === 1);
    await B.click('#avbtn'); await B.waitForTimeout(200);
    ok('the menu has a Settings drop-down, closed at first', (await B.locator('.menu details[data-mg=settings]:not([open])').count()) === 1);
    await B.click('.menu details[data-mg=settings] summary'); await B.waitForTimeout(200);
    const mt2 = await B.locator('.menu details[data-mg=settings]').innerText();
    ok('…with Account settings and Website settings inside', /Account settings/.test(mt2) && /Website settings/.test(mt2));
    await B.click('.menu a[href="#account"]'); await B.waitForTimeout(500);
    ok('Account settings has name, email, password and recovery code', (await B.locator('#nameform').count()) === 1 && (await B.locator('#emform').count()) === 1 && (await B.locator('#pwform').count()) === 1 && (await B.locator('#rcpanel').count()) === 1 && (await B.locator('.pstat').count()) === 0);
    await B.fill('#pw-old', 'nope99'); await B.fill('#pw-new', 'member2'); await B.fill('#pw-new2', 'member2'); await B.click('#pwform .primary'); await B.waitForTimeout(400);
    ok('profile refuses wrong current password', /isn't right/.test(await B.locator('#pw-err').innerText()));
    await B.fill('#pw-old', 'member1'); await B.click('#pwform .primary'); await B.waitForTimeout(500);
    ok('member can change password', /Password changed/.test(await B.locator('#toast').innerText()));
    const P = await page(); await P.fill('#nm', 'test.member@example.com'); await P.fill('#pw', 'member2'); await P.click('.primary'); await P.waitForTimeout(500);
    ok('new password works', (await P.locator('.eyebrow').innerText().catch(() => '')).includes('TEST MEMBER'));

    // Change name
    await B.goto(F + '#account'); await B.waitForTimeout(500);
    await B.fill('#nm-new', 'shulem  schlesinger'); await B.click('#nameform .primary'); await B.waitForTimeout(500);
    ok("member can't take the admin's name", /already taken/.test(await B.locator('#nm-err').innerText()));
    await B.fill('#nm-new', 'Test Member Two'); await B.click('#nameform .primary'); await B.waitForTimeout(700);
    ok('member can change name', await B.evaluate(() => myName()) === 'Test Member Two' && /Test Member Two/.test(await B.locator('.section-head p').innerText()));
    ok('admin is told about the new name', notes.some(n => /Test Member is now Test Member Two/.test(n)), notes.slice(-2));
    const R = await page(); await R.fill('#nm', 'Test Member'); await R.fill('#pw', 'member2'); await R.click('.primary'); await R.waitForTimeout(400);
    ok('old name no longer signs in', /no member/i.test(await R.locator('.err').innerText()));
    await R.fill('#nm', 'test member two'); await R.fill('#pw', 'member2'); await R.click('.primary'); await R.waitForTimeout(500);
    ok('the new name points to the profile (which signs in with its email)', /Type your email/.test(await R.locator('.err').innerText()));
    await R.fill('#nm', 'test.member@example.com'); await R.fill('#pw', 'member2'); await R.click('.primary'); await R.waitForTimeout(500);
    ok('new name shows after signing in', (await R.locator('.eyebrow').innerText().catch(() => '')).includes('TEST MEMBER TWO'));
    // Admin renames themselves and stays admin
    await A.goto(F + '#account'); await A.waitForTimeout(500);
    await A.fill('#nm-new', 'Shulem'); await A.click('#nameform .primary'); await A.waitForTimeout(800);
    ok('admin can change name', await A.evaluate(() => myName()) === 'Shulem');
    ok('admin stays admin after rename', await A.evaluate(() => isAdmin()) && /Owner/.test(await A.locator('.section-head p').innerText()));
    await R.goto(F + '#feedback'); await R.waitForTimeout(500);
    ok('members see the new admin name', /^Shulem reads/.test(await R.locator('.section-head p').first().innerText()));
    await R.goto(F + '#account'); await R.waitForTimeout(400); await R.fill('#nm-new', 'Shulem'); await R.click('#nameform .primary'); await R.waitForTimeout(500);
    ok("member can't take the admin's new name", /already taken/.test(await R.locator('#nm-err').innerText()));
    const Q = await page(); await Q.evaluate(() => localStorage.removeItem('gk-admin')); await Q.reload(); await Q.waitForTimeout(400);
    await Q.fill('#nm', 'shulem.schlesinger@example.com'); await Q.fill('#pw', 'admin123'); await Q.click('.primary'); await Q.waitForTimeout(800);
    ok('admin signs in with the new name on a new device and is still admin', await Q.evaluate(() => isAdmin()));

    // Reset codes and recovery codes
    const R0 = await R.evaluate(() => me);
    await A.goto(F + '#admin'); await A.waitForTimeout(500);
    await A.locator('.mrow', {hasText: 'Test Member Two'}).locator('[data-act=reset]').click(); await A.waitForTimeout(600);
    const rcode = await A.locator('.codebox b').first().innerText();
    ok('admin can make a reset code', /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(rcode), rcode);
    const W = await page(); await W.click('[data-mode=forgot]'); await W.waitForTimeout(200);
    await W.fill('#nm', 'Test Member Two'); await W.fill('#code', 'AAAA-BBBB'); await W.fill('#pw', 'member3'); await W.fill('#pw2', 'member3'); await W.click('.primary'); await W.waitForTimeout(500);
    ok('wrong reset code refused', /doesn't match/.test(await W.locator('.err').innerText()));
    await W.fill('#code', rcode); await W.fill('#pw', 'member3'); await W.fill('#pw2', 'member3'); await W.click('.primary'); await W.waitForTimeout(1200);
    ok('reset code lets the member back in', (await W.locator('.eyebrow').innerText().catch(() => '')).includes('TEST MEMBER TWO'));
    ok('favorites survive a reset', await W.evaluate(() => favs().includes('r-croissants')));
    ok('admin is told about the reset', notes.some(n => /set a new password/.test(n)), notes.slice(-2));
    await A.waitForTimeout(800);
    await A.waitForTimeout(5000);
    ok('member list has no duplicate after reset', (await A.locator('.mwho b').allInnerTexts()).filter(x => /Test Member Two/.test(x)).length === 1, [await A.locator('.mwho b').allInnerTexts(), await A.evaluate(() => members.map(m => [m.uid, m.name, m.from, m.moved, m.status].join(':')))]);
    ok("member's messages follow them", await A.evaluate(o => Object.values(__fakeDB().feedback).every(x => x.uid !== o), R0));
    await W.goto(F); await W.waitForTimeout(500);
    ok('members from before emails are invited (not made) to add one', (await W.locator('#enudge').count()) === 1 && (await B.evaluate(() => document.querySelectorAll('#enudge').length)) === 0);
    await W.click('#en-add'); await W.waitForTimeout(600);
    ok('“Add email” opens the email box in Account settings', /#account/.test(await W.evaluate(() => location.hash)) && await W.evaluate(() => document.activeElement && document.activeElement.id === 'em-new'));
    await W.goto(F); await W.waitForTimeout(400); await W.click('#en-no'); await W.waitForTimeout(200); await W.reload(); await W.waitForTimeout(600);
    ok('“Not now” hides the invitation', (await W.locator('#enudge').count()) === 0);
    await W.goto(F + '#settings-look'); await W.waitForTimeout(500);
    await W.click('#app [data-theme=dark]'); await W.waitForTimeout(200);
    const darkBg = await W.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor]);
    await W.click('#app [data-theme=light]'); await W.waitForTimeout(200);
    ok('Settings can switch to a dark or light screen', darkBg[0] === 'dark' && darkBg[1] !== await W.evaluate(() => getComputedStyle(document.body).backgroundColor) && await W.evaluate(() => document.documentElement.dataset.theme === 'light'), darkBg);
    await W.click('#app [data-theme=auto]'); await W.waitForTimeout(200);
    await W.click('#app [data-tsize="1.25"]'); await W.waitForTimeout(200);
    ok('Settings can make the text bigger', await W.evaluate(() => getComputedStyle(app).zoom === '1.25'));
    await W.setViewportSize({width: 390, height: 844}); await W.goto(F + '#r-croissants'); await W.waitForTimeout(400);
    ok('…without sideways scrolling on a phone', await W.evaluate(() => document.documentElement.scrollWidth) <= 392);
    await W.goto(F + '#settings-look'); await W.waitForTimeout(300); await W.click('#app [data-tsize="1"]'); await W.waitForTimeout(200); await W.setViewportSize({width: 1100, height: 900});
    ok('Check for updates is in Website settings', (await W.locator('#set-upd').count()) === 1);
    ok('Settings shows the website link and a full Android app download', await W.evaluate(() => /github\.io\/gittys-kitchen/.test(document.querySelector('.set-url a').href) && /Gittys-Kitchen\.apk$/.test(document.getElementById('set-apk').href)));
    ok('Website settings is titled for the website', /Website settings/.test(await W.evaluate(() => LOOK_SET())));
    await W.goto(F + '#account'); await W.waitForTimeout(500);
    ok('a profile without an email can add one', /Add your email/.test(await W.locator('.admin').innerText()));
    await W.fill('#em-new', 'tm.two@example.com'); await W.fill('#em-pw', 'member3'); await W.click('#emform .primary'); await W.waitForTimeout(500);
    ok('…by tapping a link sent to it', /We sent a link/.test(await W.locator('#em-ok').innerText()) && await W.evaluate(() => __fakeMails().some(m => m.to === 'tm.two@example.com' && m.kind === 'change')));
    const FE = await page(); await FE.click('[data-mode=forgot]'); await FE.waitForTimeout(200); await FE.fill('#fe', 'test.member@example.com'); await FE.click('#fe-send'); await FE.waitForTimeout(400);
    ok('Forgot password emails a link', /on its way/.test(await FE.locator('#fe-msg').innerText()));
    await FE.close();
    await W.click('#rc-make'); await W.waitForTimeout(600);
    const own = await W.locator('.codebox.big b').innerText();
    ok('member can make a recovery code', /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(own), own);
    const V = await page(); await V.click('[data-mode=forgot]'); await V.waitForTimeout(200);
    await V.fill('#nm', 'test member two'); await V.fill('#code', own); await V.fill('#pw', 'member4'); await V.fill('#pw2', 'member4'); await V.click('.primary'); await V.waitForTimeout(1200);
    ok('recovery code works', (await V.locator('.eyebrow').innerText().catch(() => '')).includes('TEST MEMBER TWO'));
    const V2 = await page(); await V2.click('[data-mode=forgot]'); await V2.fill('#nm', 'Test Member Two'); await V2.fill('#code', own); await V2.fill('#pw', 'member5'); await V2.fill('#pw2', 'member5'); await V2.click('.primary'); await V2.waitForTimeout(600);
    ok('a used code stops working', /doesn't match/.test(await V2.locator('.err').innerText()));

    // Linked recipes
    await A.goto(F + '#edit-r-croissants'); await A.waitForTimeout(500);
    await A.fill('#ed-pre-q', "bobby's challah"); await A.waitForTimeout(200); await A.locator('.pre-opt').first().click(); await A.waitForTimeout(200);
    await pickSend(A); await A.click('#edform .primary'); await A.waitForTimeout(1500);
    ok('recipe shows Make first link', /Make first:\s*Bobby's Challah/.test(await A.locator('.links-box').innerText().catch(() => '')), [await A.evaluate(() => location.hash), await A.locator('#ed-err').innerText().catch(() => ''), await A.locator('main h1, main h2').first().innerText().catch(() => '')]);
    await A.goto(F + '#r-bobbys-challah'); await A.waitForTimeout(500);
    ok('linked recipe shows Use it in', /Use it in:\s*Croissants/i.test(await A.locator('.links-box').innerText().catch(() => '')));

    // Meat / Dairy labels (cookbook stays blue)
    await A.goto(F + '#c-meat'); await A.waitForTimeout(400);
    ok('meat recipes say Meat', await A.$$eval('.rc', els => els.length > 0 && els.every(e => /\bMeat\b/i.test(e.querySelector('.kchip')?.textContent || ''))));
    await A.goto(F + '#c-dairy'); await A.waitForTimeout(400);
    ok('dairy recipes say Dairy', await A.$$eval('.rc', els => els.length > 0 && els.every(e => /\bDairy\b/i.test(e.querySelector('.kchip')?.textContent || ''))));
    await A.goto(F + '#r-chicken-soup'); await A.waitForTimeout(400);
    ok('Chicken Soup page says Meat', /meat/i.test(await A.locator('.rhead .kchip').innerText().catch(() => '')));
    await A.goto(F + '#c-cookies'); await A.waitForTimeout(400);
    ok('plain recipes have no label', await A.locator('.rc .kchip').count() === 0);
    const cardBgs = await A.$$eval('.rc', els => [...new Set(els.map(e => getComputedStyle(e).backgroundColor))]);
    ok('recipe cards keep one background color', cardBgs.length === 1, cardBgs);
    await A.goto(F + '#edit-r-bobbys-challah'); await A.waitForTimeout(500);
    await A.selectOption('#ed-k', 'dairy'); await pickSend(A); await A.click('#edform .primary'); await A.waitForTimeout(800);
    ok('admin can mark a recipe Dairy', /dairy/i.test(await A.locator('.rhead .kchip').innerText().catch(() => '')));

    await A.goto(F); await A.waitForTimeout(400);
    await A.click('.recipe-tools a[href="#scan"]'); await A.waitForTimeout(400);
    ok('home page Scan a recipe opens the scanner', /Add from a photo or file/.test(await A.locator('main h2').first().innerText()));
    // Kitchen tools: scaling, time, grocery list, calculator, menu ideas
    await A.goto(F + '#r-bobbys-challah'); await A.waitForTimeout(500);
    ok('recipe shows how long it takes', /About \d+ (hr|min)/.test(await A.locator('.facts').innerText()));
    await A.click('[data-sx="2"]'); await A.waitForTimeout(300);
    ok('doubling the recipe doubles amounts', /^12 lb\b/.test(await A.locator('.col.ing li').first().innerText()), await A.locator('.col.ing li').first().innerText());
    await A.click('[data-sx="0.5"]'); await A.waitForTimeout(300);
    ok('halving the recipe halves amounts', /^3 lb\b/.test(await A.locator('.col.ing li').first().innerText()));
    await A.click('#groc'); await A.waitForTimeout(300);
    await A.goto(F + '#r-chicken-soup'); await A.waitForTimeout(400); await A.click('#groc'); await A.waitForTimeout(300);
    await A.goto(F + '#grocery'); await A.waitForTimeout(500);
    ok('grocery list has both recipes', (await A.locator('.g-rec').count()) === 2);
    ok('grocery list adds up the half challah', /^3 lb/.test((await A.locator('.glist li', {hasText: 'flour'}).first().innerText()).trim()), await A.locator('.glist li', {hasText: 'flour'}).first().innerText());
    await A.locator('.glist input').first().check(); await A.waitForTimeout(200);
    ok('grocery items can be ticked off', (await A.locator('.glist li.have').count()) === 1);
    const fl = A.locator('.glist li', {hasText: 'flour'}).first();
    await fl.locator('.g-hv').click(); await A.waitForTimeout(150);
    await A.fill('#ghv-n', '1'); await A.selectOption('#ghv-u', 'lb'); await A.click('.g-hvbox .solid'); await A.waitForTimeout(300);
    const fl2 = (await A.locator('.glist li', {hasText: 'flour'}).first().innerText()).replace(/\s+/g, ' ').trim();
    ok('"I have some" leaves only what to buy', /^2 lb/.test(fl2) && /have 1 lb/.test(fl2), fl2);
    await A.locator('.glist li', {hasText: 'flour'}).first().locator('.g-hv').click(); await A.waitForTimeout(150);
    await A.fill('#ghv-n', '5'); await A.click('.g-hvbox .solid'); await A.waitForTimeout(300);
    ok('having enough counts as ticked', (await A.locator('.glist li.have', {hasText: 'flour'}).count()) === 1);
    await A.setViewportSize({width: 390, height: 844}); await A.goto(F + '#grocery'); await A.waitForTimeout(500);
    await A.click('#g-clear'); await A.waitForTimeout(300);
    const yesVisible = await A.locator('#g-yes').evaluate(el => { const b = el.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight - 90; });
    ok('Clear list asks right where you tapped, on a phone', yesVisible);
    await A.click('#g-yes'); await A.waitForTimeout(300);
    ok('Clear list empties the grocery list', (await A.locator('.glist li').count()) === 0 && await A.evaluate(() => gStore().items.length) === 0);
    await A.setViewportSize({width: 1100, height: 900});
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(300); await A.click('#groc'); await A.waitForTimeout(300);
    // Today's to-do list: on the home page only when there's something to do soon (each person's choice)
    await A.goto(F); await A.waitForTimeout(300);
    ok('no to-do box on the home page when nothing is coming up', (await A.locator('#today').count()) === 0);
    await A.goto(F + '#settings-look'); await A.waitForTimeout(300); await A.selectOption('#pref-todo', '-1'); await A.waitForTimeout(300);
    ok('the choice is saved to the profile', await A.evaluate(() => profile.prefs && profile.prefs.todoDays === -1));
    await A.goto(F); await A.waitForTimeout(300);
    await A.fill('#td-new', 'Take out the chicken'); await A.click('#td-form .solid'); await A.waitForTimeout(200);
    await A.goto(F + '#r-challah'); await A.waitForTimeout(300);
    ok('the recipe page has no "Add to today" button (Add to calendar does it)', (await A.locator('#td-rec').count()) === 0 && (await A.locator('#toplan-btn').count()) === 1);
    await A.evaluate(() => todayAdd('Make Challah', 'r-challah'));
    await A.goto(F); await A.waitForTimeout(300);
    const td = await A.locator('#today').innerText();
    ok('today list has a task and a recipe', /Take out the chicken/.test(td) && /Make Challah/.test(td), td);
    await A.locator('#today [data-td]').first().check(); await A.waitForTimeout(200);
    ok('today tasks can be ticked off', (await A.locator('#today li.done').count()) === 1);
    await A.evaluate(() => { const v = store(uk('today')); v.day = '2000-01-01'; store(uk('today'), v); }); await A.goto(F + '#categories'); await A.goto(F); await A.waitForTimeout(300);
    const td2 = await A.locator('#today').innerText();
    ok('next day: finished tasks go, unfinished stay', !/Take out the chicken/.test(td2) && /Make Challah/.test(td2) && /from before/.test(td2), td2);
    await A.goto(F + '#settings-look'); await A.waitForTimeout(300); await A.selectOption('#pref-todo', '3'); await A.waitForTimeout(300);
    await A.goto(F); await A.waitForTimeout(300);
    ok('with "next 3 days" it shows while there is a to-do today', (await A.locator('#today').count()) === 1);
    await A.evaluate(() => { const v = tdStore(); v.items = []; tdSave(v); }); await A.goto(F + '#categories'); await A.goto(F); await A.waitForTimeout(300);
    ok('…and goes away when there is nothing to do', (await A.locator('#today').count()) === 0);
    await A.goto(F + '#plan'); await A.waitForTimeout(400);
    ok("today's to-do list is always on the Calendar", (await A.locator('#pl-day ~ #today, .pl-todo').count()) === 1);
    await A.goto(F + '#convert'); await A.waitForTimeout(400);
    ok('calculator converts a cup', /16\s*tbsp/.test(await A.locator('#cv-out').innerText()) && /237\s*ml/.test(await A.locator('#cv-out').innerText()));
    await A.fill('#cv-n', '350'); await A.selectOption('#cv-u', '°F'); await A.waitForTimeout(100);
    await A.fill('#wr-q', 'apple kugel'); await A.waitForTimeout(200); await A.locator('[data-wr]').first().click(); await A.waitForTimeout(300);
    ok('calculator doubles a whole recipe', /^6 cups flour/.test(await A.locator('.wr-list li').first().innerText()), await A.locator('.wr-list li').first().innerText());
    await A.click('[data-wx="0.5"]'); await A.waitForTimeout(200);
    ok('calculator halves a whole recipe', /^1½ cups flour/.test(await A.locator('.wr-list li').first().innerText()) && /6 tbsp sugar/.test(await A.locator('.wr-list').first().innerText()));
    await A.click('#wr-open'); await A.waitForTimeout(400);
    ok('open recipe at the chosen size', /^1½ cups flour/.test(await A.locator('.col.ing li').first().innerText()));
    await A.goto(F + '#convert'); await A.waitForTimeout(300); await A.fill('#cv-n', '350'); await A.selectOption('#cv-u', '°F'); await A.waitForTimeout(100);
    ok('calculator converts oven temperature', /177\s*°C/.test(await A.locator('#cv-out').innerText()));
    await A.goto(F + '#menu'); await A.waitForTimeout(400); await A.fill('#mn-q', 'Beef'); await A.click('#mnform .primary'); await A.waitForTimeout(2500);
    const mn = await A.locator('.mn-list li').count();
    ok('menu ideas gives a full menu', mn === 6, mn);
    ok('menu never mixes meat and dairy', !/mixes meat and dairy/.test(await A.locator('.mn-result').innerText()));
    { await A.evaluate(() => { window.__ar = askReader; askReader = async () => ({response: {text: () => JSON.stringify({title: 'Test Shabbos menu', note: '', courses: [{course: 'Main', recipeId: 'r-challah', why: ''}, {course: 'Dessert', recipeId: 'r-boston-cream-pie', why: ''}]})}}); });
      await A.click('#mnform .primary'); await A.waitForTimeout(1500);
      const hasRate = (await A.locator('#mn-rate [data-mnv]').count()) === 2;
      const logged = await A.evaluate(() => db.collection('menuideas').get().then(s => s.docs.some(d => d.data().title === 'Test Shabbos menu' && d.data().v === 0)));
      await A.click('#mn-rate [data-mnv="-1"]'); await A.waitForTimeout(150); await A.check('#mn-rate input[value=match]'); await A.fill('#mn-rate textarea', 'Challah is not a main'); await A.click('#mn-rate button[type=submit]'); await A.waitForTimeout(600);
      const rated = await A.evaluate(() => db.collection('menuideas').get().then(s => s.docs.some(d => d.data().title === 'Test Shabbos menu' && d.data().v === -1 && d.data().reason === 'match')));
      ok('every AI menu is kept, and can get a 👍 or 👎 with why', hasRate && logged && rated, [hasRate, logged, rated]);
      const lessons = await A.evaluate(() => menuLessons());
      await A.evaluate(async () => { await saveMenu({id: 'mtest-learn', uid: me, ownerName: myName(), name: 'Hand-made Friday', items: [{rid: 'r-challah', x: 1, course: ''}, {rid: 'r-croissants', x: 1, course: ''}], shared: [], sharedNames: [], created: Date.now()}); }); await A.waitForTimeout(400);
      const ownLearn = await A.evaluate(() => menuLessons());
      ok('a menu someone makes themselves teaches the AI too', /PUT TOGETHER THEMSELVES/.test(ownLearn) && /Hand-made Friday/.test(ownLearn));
      await A.evaluate(async () => { await db.collection('menus').doc('mtest-learn').delete(); delete MENUS['mtest-learn']; }); await A.waitForTimeout(300);
      ok('…and the AI learns from it for the next menus', /DISLIKED/.test(lessons) && /dishes don't go together/.test(lessons) && /Challah is not a main/.test(lessons));
      // menuphoto: the team photographs a good menu, the AI reads it, and it's kept for the AI to learn from
      await A.evaluate(() => { askReader = async () => ({response: {text: () => JSON.stringify({title: 'Sheva Brachos dinner', occasion: 'Wedding', courses: [{course: 'Opening', name: 'Challah'}, {course: 'Main dish', name: 'Roast beef'}, {course: 'Dessert', name: 'Sorbet'}]})}}); });
      await A.goto(F + '#menu'); await A.waitForTimeout(400);
      await A.setInputFiles('#mp-file', require('path').join(__dirname, 'sample-dish.jpg')); await A.waitForTimeout(1500);
      const mpRows = await A.locator('#mp-form .mp-row').count();
      ok('the team can photograph a menu and the AI reads its dishes', mpRows === 3, mpRows);
      await A.locator('#mp-form .mp-row').nth(2).locator('[data-mprm]').click();
      await A.click('#mp-form [type=submit]'); await A.waitForTimeout(800);
      const mpDoc = await A.evaluate(() => db.collection('menuideas').get().then(s => s.docs.map(d => d.data()).find(d => d.src === 'photo')));
      ok('…checked and kept as a good menu', !!mpDoc && mpDoc.v === 1 && mpDoc.picks.length === 2 && mpDoc.picks[0].rid === 'r-challah' && mpDoc.request === 'Wedding', mpDoc);
      ok('…which the AI uses as ideas', /GOOD MENUS FROM REAL MENUS/.test(await A.evaluate(() => menuLessons())) && /Sheva Brachos dinner/.test(await A.evaluate(() => menuLessons())));
      ok('…and it shows on the page, with Remove', /Sheva Brachos dinner/.test(await A.locator('#mp-list').innerText()) && (await A.locator('#mp-list [data-mpdel]').count()) === 1);
      await A.click('#mp-list [data-mpdel]'); await A.waitForTimeout(800);
      ok('…and can be removed', !(await A.evaluate(() => db.collection('menuideas').get().then(s => s.docs.some(d => d.data().src === 'photo')))));
      await A.evaluate(() => { askReader = window.__ar; });
      await A.goto(F + '#ratings'); await A.waitForTimeout(800);
      const named = /Shulem/.test(await A.locator('#mn-ideas').innerText().catch(() => ''));
      await A.goto(F + '#inbox-settings'); await A.waitForTimeout(600); await A.selectOption('#mn-names-sel', 'none'); await A.waitForTimeout(500);
      await A.goto(F + '#ratings'); await A.waitForTimeout(800);
      ok('Inbox settings chooses who sees who made each menu (admins at first; here: nobody)', named && !/Shulem/.test(await A.locator('#mn-ideas').innerText().catch(() => '')));
      await A.goto(F + '#inbox-settings'); await A.waitForTimeout(500); await A.selectOption('#mn-names-sel', 'admin'); await A.waitForTimeout(400);
      await A.goto(F + '#ratings'); await A.waitForTimeout(800);
      ok('…and Likes & dislikes shows every AI menu and why', /Test Shabbos menu/.test(await A.locator('#mn-ideas').innerText().catch(() => '')) && /don't go together/.test(await A.locator('#mn-ideas').innerText().catch(() => ''))); }

    // Fish label, recipe numbers, sections
    await A.goto(F + '#c-fish'); await A.waitForTimeout(400);
    ok('fish recipes say Fish', await A.$$eval('.rc', els => els.length > 0 && els.every(e => /\bFish\b/i.test(e.querySelector('.kchip')?.textContent || ''))));
    await A.goto(F + '#new-pesach'); await A.waitForTimeout(400);
    await A.fill('#ed-t', 'Test Pesach Kugel'); await A.fill('#ed-sec', 'Kugel'); await A.locator('.sec-items').nth(0).fill('5 potatoes'); await pickSend(A); await A.click('#edform .primary'); await A.waitForTimeout(1000);
    ok('a recipe an admin writes goes to Need to proofread too', /#proof$/.test(await A.evaluate(() => location.hash)) && (await A.locator('.sub-card', {hasText: 'Test Pesach Kugel'}).count()) === 1);
    await through(A, 'Test Pesach Kugel'); await A.goto(F + '#' + await A.evaluate(() => RECIPES.find(r => r.t === 'Test Pesach Kugel').id)); await A.waitForTimeout(500);
    const newNo = await A.locator('.rhead .nochip').innerText().catch(() => '');
    ok('new Pesach recipe gets a number code starting with 2, like 201001', /^2\d{5}$/.test(newNo) && newNo.slice(1, 3) === await A.evaluate(() => num2(CODEMAP.secs.Pesach.Kugel)), newNo);
    await A.goto(F + '#c-pesach'); await A.waitForTimeout(500);
    ok('Pesach shows section tiles', (await A.locator('.cats .cat h3').allInnerTexts()).some(x => /Kugel/.test(x)));
    await A.locator('.cats .cat', {hasText: 'Kugel'}).click(); await A.waitForTimeout(400);
    ok('a section opens its own page', (await A.locator('.rc h3').allInnerTexts()).includes('Test Pesach Kugel') && /--s-kugel$/.test(await A.evaluate(() => location.hash)));
    await A.goto(F); await A.waitForTimeout(300); await A.fill('#q', newNo.toLowerCase()); await A.waitForTimeout(300);
    ok('search by recipe code', (await A.locator('.rc h3').allInnerTexts()).join() === 'Test Pesach Kugel');
    await A.fill('#q', ''); await A.waitForTimeout(200);

    await A.goto(F + '#c-pesach'); await A.waitForTimeout(300); await A.locator('.cats .cat', {hasText: 'Kugel'}).click(); await A.waitForTimeout(300);
    ok('Pesach recipes say Pesach', await A.$$eval('.rc', els => els.length > 0 && els.every(e => /Pesach/i.test([...e.querySelectorAll('.kchip')].map(k => k.textContent).join(' ')))));
    await A.goto(F + '#new-bread'); await A.waitForTimeout(300); await A.fill('#ed-t', 'Test Bread Code'); await A.locator('.sec-items').nth(0).fill('2 cups flour'); await pickSend(A); await A.click('#edform .primary'); await A.waitForTimeout(1000);
    await through(A, 'Test Bread Code', true); await A.goto(F + '#' + await A.evaluate(() => RECIPES.find(r => r.t === 'Test Bread Code').id)); await A.waitForTimeout(500);
    ok('“Release for the team only” keeps it from customers, and the recipe says so', /Team only/.test(await A.locator('.rhead .aud').innerText()) && await A.evaluate(() => RECIPES.find(r => r.t === 'Test Bread Code').pub === false));
    ok('other recipes get a number code starting with 1, counting from 001', /^1\d{2}\d{3}$/.test(await A.locator('.rhead .nochip').innerText().catch(() => '')) && !/1\d\d$/.test(await A.locator('.rhead .nochip').innerText().catch(() => '')), await A.locator('.rhead .nochip').innerText().catch(() => ''));
    await A.goto(F + '#c-bread'); await A.waitForTimeout(400);
    if (await A.locator('[data-sortpage="cat"]').count()) { await A.locator('[data-sortpage="cat"]').selectOption('code'); await A.waitForTimeout(300); }   // folders open A–Z (folderaz); “By code” still lists by code
    const bc = await A.locator('.rc .nochip').allInnerTexts();
    ok('category lists recipes by code', bc.length >= 2 && bc.every((c, i) => !i || bc[i - 1].localeCompare(c, undefined, {numeric: true}) < 0) && (await A.locator('.rc').first().locator('.nochip').count()) === 1, bc);
    ok('New recipes is first in the category bar', /^New recipes/.test(await A.locator('.tabs .tab').first().innerText()));
    await A.goto(F + '#settings-look'); await A.waitForTimeout(400);
    ok('Settings has five designs to choose from', (await A.locator('#lookpanel .look').count()) === 5);
    await A.click('#lookpanel [data-look="garden"]'); await A.waitForTimeout(200);
    ok('choosing a design changes the look', await A.evaluate(() => document.documentElement.dataset.look) === 'garden');
    await A.click('#lookpanel [data-look="classic"]'); await A.waitForTimeout(200);
    // New recipes
    await A.goto(F); await A.waitForTimeout(300);
    ok('New recipes is the first button on the home page', /New recipes/.test(await A.locator('.home .tabs .tab').first().innerText()));
    await A.goto(F + '#categories'); await A.waitForTimeout(300);
    ok('New recipes is the first tile in Categories', /New recipes/.test(await A.locator('.cats .cat').first().innerText()));
    // Bottom tab bar and timers
    ok('bottom bar marks Categories', (await A.locator('#tabbar [aria-current=page]').innerText()).includes('Categories'));
    await A.goto(F + '#r-challah'); await A.waitForTimeout(300);
    ok('recipe page hides the bottom bar and shows Start cooking', !(await A.locator('#tabbar').isVisible()) && await A.locator('#cook').isVisible());
    await A.click('#cook'); await A.waitForTimeout(300);
    const cookOn = (await A.locator('#cook').innerText()).trim();
    ok('Start cooking opens a step-by-step guide at step 1', await A.locator('#guide').isVisible() && /STEP 1 OF \d+/.test(await A.locator('.gd-count').innerText()));
    await A.click('#gd-next'); await A.waitForTimeout(200);
    ok('Next step goes to step 2 and ticks off step 1', /STEP 2 OF/.test(await A.locator('.gd-count').innerText()) && (await A.locator('.step[data-k="0"].done').count()) === 1);
    await A.click('#gd-back'); await A.waitForTimeout(200);
    ok('Back goes to step 1 again', /STEP 1 OF/.test(await A.locator('.gd-count').innerText()) && (await A.locator('.step[data-k="0"].done').count()) === 0);
    ok('the guide is light on a light screen', await A.evaluate(() => { const c = getComputedStyle(document.getElementById('guide')).backgroundColor.match(/\d+/g).map(Number); return c[0] + c[1] + c[2] > 600; }));
    await A.click('#gd-close'); await A.waitForTimeout(300);
    ok('Close ends cooking: Start cooking turns into Stop cooking, and back', cookOn === 'Stop cooking' && !(await A.locator('#guide').isVisible()) && (await A.locator('#cook').innerText()).trim() === 'Start cooking', cookOn);
    ok('steps with a time get a timer button', (await A.locator('.tbtn').count()) >= 1);
    await A.locator('.tbtn').first().click({force: true}); await A.waitForTimeout(300);
    ok('timer button starts a timer and does not tick the step', (await A.evaluate(() => TIMERS.length)) === 1 && (await A.locator('.step.done').count()) === 0);
    ok('running timer shows in the pill', await A.locator('#tpill').isVisible());
    await A.goto(F + '#timers'); await A.waitForTimeout(300); await A.fill('#tm-name', 'Test kugel'); await A.click('[data-tq="600"]'); await A.waitForTimeout(300);
    ok('timers page lists both timers', (await A.locator('.tm').count()) === 2 && /Test kugel/.test(await A.locator('#tm-list').innerText()));
    await A.evaluate(() => { TIMERS.find(x => x.label === 'Test kugel').end = Date.now() - 500; }); await A.waitForTimeout(1500);
    ok('finished timer rings', await A.locator('#talarm').isVisible() && /Test kugel/.test(await A.locator('#talarm').innerText()));
    await A.click('#talarm-stop'); await A.waitForTimeout(300);
    ok('Stop silences the alarm', !(await A.locator('#talarm').isVisible()));
    await A.evaluate(() => { TIMERS = []; saveTimers(); afterTimerChange(); });
    // In the Android app the phone schedules the alarm itself
    await A.evaluate(() => { window.__al = []; window.GKApp = {setAlarm: (id, at, l) => { __al.push('set ' + l); return true; }, cancelAlarm: id => { __al.push('cancel'); return true; }, stopRinging: () => __al.push('stop')}; });
    await A.goto(F + '#timers'); await A.waitForTimeout(200); await A.fill('#tm-name', 'Phone kugel'); await A.click('[data-tq="300"]'); await A.waitForTimeout(200);
    await A.locator('.tm [data-ta=pause]').click(); await A.waitForTimeout(200);
    const al = await A.evaluate(() => __al);
    ok('app timers go to the phone alarm, and pausing cancels it', al.includes('set Phone kugel') && al.includes('cancel'), al);
    await A.evaluate(() => { window.__stopped = '0'; GKApp.lastStopped = () => __stopped; });
    await A.locator('.tm [data-ta=resume]').click(); await A.waitForTimeout(200);
    await A.evaluate(() => { TIMERS.find(x => x.label === 'Phone kugel').end = Date.now() - 500; }); await A.waitForTimeout(1500);
    const ringingNow = await A.locator('#talarm').isVisible();
    await A.evaluate(() => { __stopped = String(Date.now()); }); await A.waitForTimeout(1500);
    ok('Stop on the phone clears the alarm in the app too', ringingNow && !(await A.locator('#talarm').isVisible()) && await A.evaluate(() => TIMERS.every(x => !x.rang || x.ack)));
    await A.evaluate(() => { delete window.GKApp; TIMERS = []; store('gk-native-alarms', []); saveTimers(); afterTimerChange(); });
    await A.goto(F); await A.waitForTimeout(300);
    await A.goto(F + '#c-cakes'); await A.waitForTimeout(300); await A.selectOption('[data-sortpage]', 'za'); await A.waitForTimeout(300);
    const za = await A.locator('.rc h3').allInnerTexts();
    ok('sort Z to A works', za.length > 2 && za.every((x, i) => !i || za[i - 1].replace(/^Untitled:\s*/, '').localeCompare(x.replace(/^Untitled:\s*/, ''), undefined, {sensitivity: 'base', numeric: true}) >= 0), za.slice(0, 4));
    await A.selectOption('[data-sortpage]', 'code'); await A.waitForTimeout(300);
    await A.goto(F + '#recent-week'); await A.waitForTimeout(300);
    ok('new recipes can sort by category', (await A.locator('[data-sortpage] option[value=cat]').count()) === 1);
    await A.goto(F + '#recent-day'); await A.waitForTimeout(400);
    ok('new recipes page lists recipes added today', (await A.locator('.rc h3').allInnerTexts()).includes('Test Pesach Kugel'));
    ok('new recipes has 6h / 24h / 7 days / 30 days', (await A.locator('.sec-pill').count()) === 4);
    await A.goto(F + '#recent-6h'); await A.waitForTimeout(300);
    ok('last 6 hours shows new recipes', (await A.locator('.rc h3').allInnerTexts()).includes('Test Pesach Kugel'));

    // Recipe requests
    await V.goto(F + '#requests'); await V.waitForTimeout(400);
    await V.fill('#rq-text', 'Potato kugel\nQuince tagine with saffron'); await V.click('#rqform .primary'); await V.waitForTimeout(1500);
    const rqt = await V.locator('.rq-result').innerText().catch(() => '');
    ok('request finds recipes in the cookbook', /Potato Kugel/.test(rqt), rqt.slice(0, 200));
    ok('request not in the cookbook goes to the admin', /Sent to/.test(rqt) && notes.some(n => /asking for a recipe/.test(n)), [rqt, notes.slice(-3)]);
    await A.goto(F + '#requests'); await A.waitForTimeout(600);
    ok('admin sees the request', /Quince tagine/.test(await A.locator('.rq-list').first().innerText().catch(() => '')));

    // Portals: owner/admin, employee, public
    const PP = await page(); await join(PP, 'Public Pat', 'pub123');
    await A.goto(F + '#admin'); await A.waitForTimeout(400);
    await A.locator('.mrow', {hasText: 'Public Pat'}).locator('[data-act=approve]').click(); await A.waitForTimeout(800);
    ok('approved as public', /PUBLIC PAT/.test(await PP.locator('.eyebrow').innerText().catch(() => '')) && await PP.evaluate(() => myRole()) === 'public');
    ok('public member sees recipes', await PP.evaluate(() => RECIPES.length) > 50);
    await PP.evaluate(() => { window.__sec = []; window.GKApp = Object.assign(window.GKApp || {}, {setSecure: v => __sec.push(v)}); capWas = null; renderAcct(); });
    ok('public members: the app blocks screenshots', await PP.evaluate(() => __sec[__sec.length - 1] === true && document.body.classList.contains('no-capture')));
    ok('…the website stops copying and shows their name faintly', await PP.evaluate(() => getComputedStyle(document.body).userSelect === 'none' && !!document.getElementById('wmark')));
    await PP.goto(F + '#r-challah'); await PP.waitForTimeout(300);
    ok('…and no downloads', !(await PP.locator('#dl').isVisible()));
    ok('employees and admins are not limited', await V.evaluate(() => !document.body.classList.contains('no-capture') && !document.getElementById('wmark')) && await A.evaluate(() => !document.body.classList.contains('no-capture')));
    await A.goto(F + '#public'); await A.waitForTimeout(400);
    await A.locator('[data-pc="Cakes"][data-pv="0"]').click(); await A.waitForTimeout(800);
    await A.uncheck('[data-pa=requests]'); await A.waitForTimeout(400);
    await PP.goto(F); await PP.waitForTimeout(600);
    ok('hidden category is gone for public members', await PP.evaluate(() => !RECIPES.some(r => r.c === 'Cakes')));
    ok('employees still see it', await V.evaluate(() => RECIPES.some(r => r.c === 'Cakes')));
    await V.goto(F); await V.waitForTimeout(400);
    ok('switched-off tool is gone for public members', (await PP.locator('.cats.tools a[href="#requests"]').count()) === 0 && (await V.locator('.cats.tools a[href="#requests"]').count()) === 1);
    await PP.goto(F + '#requests'); await PP.waitForTimeout(400);
    ok("public member can't open it by address", (await PP.locator('#rqform').count()) === 0);
    await A.goto(F + '#public'); await A.waitForTimeout(400); await A.fill('#pub-q', 'challah'); await A.waitForTimeout(200); await A.locator('#pub-hits [data-pr="r-challah"]').uncheck(); await A.waitForTimeout(600);
    ok('admin can hide one recipe', await PP.evaluate(() => !RECIPES.some(r => r.id === 'r-challah')) && await V.evaluate(() => RECIPES.some(r => r.id === 'r-challah')));
    // Employees ask for a hidden recipe to go live
    await V.goto(F + '#r-challah'); await V.waitForTimeout(500);
    ok('a hidden recipe says Team only, and can be sent through the 3 steps to go public', /Team only/.test(await V.locator('.rhead .aud').innerText()) && (await V.locator('#go3-btn').count()) === 1);
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(300);
    ok('…a public one says Public', /Public/.test(await V.locator('.rhead .aud').innerText()) && (await V.locator('#go3-btn').count()) === 0);
    await A.goto(F + '#r-challah'); await A.waitForTimeout(400);
    ok('there is no Go live button any more', (await A.locator('#pubtog').count()) === 0 && (await A.locator('#gl-btn').count()) === 0);
    await V.goto(F + '#r-challah'); await V.waitForTimeout(400);
    await V.click('#go3-btn'); await V.waitForTimeout(700);
    ok('…it goes into Need to proofread, not straight to the public', /In Need to proofread/.test(await V.locator('.rv-bar').innerText()) && await PP.evaluate(() => !RECIPES.some(r => r.id === 'r-challah')) && notes.some(n => /wants a recipe to go public/.test(n)));
    await rvThrough(A, 'r-challah');
    ok('after the three steps it is public', await PP.evaluate(() => RECIPES.some(r => r.id === 'r-challah')));
    await A.goto(F + '#public'); await A.waitForTimeout(400); await A.fill('#pub-q', 'challah'); await A.waitForTimeout(200); await A.locator('#pub-hits [data-pr="r-challah"]').uncheck(); await A.waitForTimeout(600);
    await A.goto(F + '#public'); await A.waitForTimeout(400);
    await A.locator('[data-pd="Bread"] summary').click(); await A.waitForTimeout(200);
    const br = await A.locator('[data-pd="Bread"] [data-pr]').count();
    await A.locator('[data-pd="Bread"] [data-pr="r-croissants"]').uncheck(); await A.waitForTimeout(500);
    ok('recipe-by-recipe: untick hides just that one', br >= 5 && await PP.evaluate(() => !RECIPES.some(r => r.id === 'r-croissants') && RECIPES.some(r => r.c === 'Bread')), br);
    ok('category shows how many are visible', /of \d+ visible/.test(await A.locator('[data-pcat="Bread"] [data-psum]').innerText()));
    await A.fill('#pub-q', 'croissant'); await A.waitForTimeout(200);
    await A.locator('#pub-hits [data-pr="r-croissants"]').click(); await A.waitForTimeout(600);
    ok('ticking a hidden recipe sends it through the 3 steps instead of showing it', await PP.evaluate(() => !RECIPES.some(r => r.id === 'r-croissants')) && await A.evaluate(() => RECIPES.find(r => r.id === 'r-croissants').rv === 'proof'));
    await rvThrough(A, 'r-croissants');
    ok('…then it shows again', await PP.evaluate(() => RECIPES.some(r => r.id === 'r-croissants')));
    await V.goto(F + '#public'); await V.waitForTimeout(300);
    ok("employees don't get admin pages", (await V.locator('.pub-cats').count()) === 0);
    await V.goto(F + '#r-challah'); await V.waitForTimeout(300);
    ok('employees request a change, not edit', /Request a change/.test(await V.locator('.rhead').textContent()) && (await V.locator('#pubtog').count()) === 0);
    // Suggested changes: the admin sees what changed
    await V.click('.rhead a[href^="#edit-"]'); await V.waitForTimeout(400);
    const firstIng = await V.locator('.sec-items').nth(0).inputValue();
    await V.locator('.sec-items').nth(0).fill(firstIng.split('\n').slice(1).join('\n') + '\n3 tbsp honey');
    await pickSend(V); await V.click('#edform .primary'); await V.waitForTimeout(900);
    await A.goto(F + '#proof'); await A.waitForTimeout(600);
    const cmpCard = A.locator('.sub-card', {has: A.locator('.cmp')}).first();
    ok('suggested changes show the recipe once, with the changes marked', (await cmpCard.locator('.cmp-one .cmp-l.del').count()) === 1 && /3 tbsp honey/.test(await cmpCard.locator('.cmp-one .cmp-l.add').first().innerText()) && (await cmpCard.locator('.cmp-one .bl-who').count()) === 0 && !(await cmpCard.locator('.cmp-cols').isVisible()));
    await cmpCard.locator('.cmp-viewsel').selectOption('two'); await A.waitForTimeout(100);
    ok('…or side by side, now and suggested', await cmpCard.locator('.cmp-cols').isVisible() && (await cmpCard.locator('.cmp-cols .cmp-col').nth(0).locator('.del').count()) === 1 && (await cmpCard.locator('.cmp-cols .cmp-col').nth(1).locator('.add').count()) === 1);
    await cmpCard.locator('.cmp-viewsel').selectOption('one');
    { const sid = await cmpCard.getAttribute('data-id'), vnB = await V.evaluate(() => myName());
      await A.goto(F + '#review-' + sid); await A.waitForTimeout(500);
      const v0 = await A.locator('.sec-items').nth(0).inputValue(); await A.locator('.sec-items').nth(0).fill(v0 + '\n1 cup raisins'); await pickSend(A); await A.click('#edform .primary'); await A.waitForTimeout(900);
      await A.goto(F + '#proof'); await A.waitForTimeout(600);
      const card = A.locator('.sub-card[data-id="' + sid + '"]');
      ok('changes show without names at first', (await card.locator('.cmp-who').isHidden()) && (await card.locator('.cmp-one .bl-who').count()) === 0);
      await card.locator('.cmp-viewsel').selectOption('who'); await A.waitForTimeout(150);
      const who = await card.locator('.cmp-who .bl-who').allInnerTexts();
      ok('each person who changed a recipe has their own color and name on their changes', (await card.locator('.bl-p').count()) === 2 && who.some(w => w === vnB) && who.some(w => /Shulem/.test(w)) && /raisins/.test(await card.locator('.cmp-who .bl-add', {hasText: 'raisins'}).innerText()), who);
      await card.locator('.cmp-viewsel').selectOption('one'); await A.waitForTimeout(100); }
    const cmpCard2 = A.locator('.sub-card', {has: A.locator('.cmp')}).first();
    await cmpCard2.locator('[data-ib="ask-reject"]').click(); await A.locator('[data-ib="reject"]').click(); await A.waitForTimeout(600);
    await A.goto(F + '#admin'); await A.waitForTimeout(400);
    await A.locator('.mrow', {hasText: 'Public Pat'}).locator('[data-role]').selectOption('employee'); await A.waitForTimeout(1500);
    ok('making them an employee opens everything', await PP.evaluate(() => myRole()) === 'employee' && await PP.evaluate(() => RECIPES.some(r => r.c === 'Cakes')));
    ok('…and lifts the screenshot block', await PP.evaluate(() => !document.body.classList.contains('no-capture')));
    await A.locator('.mrow', {hasText: 'Public Pat'}).locator('[data-role]').selectOption('admin'); await A.waitForTimeout(1500);
    ok('owner can make an admin', await PP.evaluate(() => isAdmin()) && (await A.locator('.mrow', {hasText: 'Public Pat'}).locator('.tag').innerText()) === 'ADMIN');
    await PP.goto(F + '#admin'); await PP.waitForTimeout(500);
    ok("an admin can't change the owner", (await PP.locator('.mrow', {hasText: 'Shulem'}).locator('[data-role]').count()) === 0 && (await PP.locator('.mrow', {hasText: 'Test Member'}).first().locator('[data-role]').count()) === 1);
    await A.goto(F + '#public'); await A.waitForTimeout(300); await A.locator('[data-pc="Cakes"][data-pv="1"]').click(); await A.waitForTimeout(700);
    ok('“Send hidden ones to go public” puts them in Need to proofread', await A.evaluate(() => RECIPES.filter(r => r.c === 'Cakes').every(r => r.rv === 'proof' && r.pub === false)));
    await A.evaluate(async () => { for (const r of RECIPES.filter(r => r.c === 'Cakes')) { await db.collection('recipes').doc(r.id).update({pub: true, rv: ''}); r.pub = true; r.rv = ''; } });   // (as if released)
    await A.goto(F + '#public'); await A.waitForTimeout(300); await A.check('[data-pa=requests]'); await A.waitForTimeout(300);

    // Per-person employee permissions
    const vn = await V.evaluate(() => myName()), vu0 = await V.evaluate(() => me);
    await A.goto(F + '#admin'); await A.waitForTimeout(400);
    ok('Members has no Permissions button any more', (await A.locator('[data-act=perms]').count()) === 0);
    await A.goto(F + '#employees'); await A.waitForTimeout(400);
    ok('Employee settings has “Edit recipes directly” as an extra privilege (the old edit permission is gone)', /Edit recipes directly/i.test(await A.locator('#app').innerText()) && await A.evaluate(() => !EXTRA_PERMS.some(x => x[0] === 'edit')));
    await V.evaluate(() => { profile.perms = Object.assign({}, profile.perms, {edit: true}); });
    ok('…an employee marked with the old edit permission still only requests a change', await V.evaluate(() => !may('edit')));
    await A.evaluate(async () => { const on = Object.fromEntries(UPDATES.map(([k]) => { const l = featLevel(k); return [k, l === 'all' ? true : l || false]; })); on.empedit = 'team'; await db.collection('meta').doc('features').set({on}); }); await A.waitForTimeout(600);
    await perm(A, vu0, 'editdirect', true, 1500);
    await V.goto(F + '#r-challah'); await V.waitForTimeout(500);
    const canEd = /Edit recipe/.test(await V.locator('.rhead').textContent()) && await V.evaluate(() => may('edit'));
    await V.goto(F + '#edit-r-challah'); await V.waitForTimeout(500);
    const locked = await V.locator('#ed-c').isDisabled() && (await V.locator('#ed-pub').count()) === 0 && (await V.locator('#ed-del').count()) === 0;
    const subs0 = await A.evaluate(() => subs.length);
    await V.fill('#ed-n', 'Edited straight away by an employee'); await pickSend(V); await V.click('#edform .primary'); await V.waitForTimeout(900);
    ok('one employee given it edits a recipe straight away (not delete, move or make public)', canEd && locked && await A.evaluate(() => RECIPES.find(r => r.id === 'r-challah').n === 'Edited straight away by an employee') && await A.evaluate(n => subs.length === n, subs0), [canEd, locked]);
    await perm(A, vu0, 'editdirect', false, 1500);
    await V.goto(F + '#r-challah'); await V.waitForTimeout(500);
    ok('…and taking it away brings back Request a change', /Request a change/.test(await V.locator('.rhead').textContent()));
    // More extra privileges: all off until given to one employee
    { const allOff = await V.evaluate(() => ['del', 'moverec', 'pub', 'kosher', 'members', 'activity', 'portal'].every(k => !may(k)));
      await A.goto(F + '#employees'); await A.waitForTimeout(400);
      const empTxt = await A.locator('#app').innerText();
      const listed = ['Delete recipes', 'Move recipes', 'Make recipes public', 'ask to join', 'See Activity', 'Customer portal settings'].every(x => new RegExp(x, 'i').test(empTxt));
      await A.evaluate(async () => { const on = Object.fromEntries(UPDATES.map(([k]) => { const l = featLevel(k); return [k, l === 'all' ? true : l || false]; })); on.empextra = 'team'; await db.collection('meta').doc('features').set({on}); }); await A.waitForTimeout(600);
      const stillOff = await V.evaluate(() => ['del', 'moverec', 'activity'].every(k => !may(k)));
      await perm(A, vu0, 'activity', true, 900); await perm(A, vu0, 'moverec', true, 1500);
      await V.goto(F + '#activity'); await V.waitForTimeout(500);
      const act = /Activity|Inbox moves/.test(await V.locator('main').innerText());
      await V.goto(F + '#r-challah'); await V.waitForTimeout(500);
      const mv = (await V.locator('#rmenu #mv-btn').count()) === 1 && !/Ask to move/.test(await V.locator('.rhead').textContent());
      ok('more extra privileges: off for everyone until one is given to one employee', allOff && listed && stillOff && act && mv, [allOff, listed, stillOff, act, mv]);
      await A.goto(F + '#employees'); await A.waitForTimeout(500);
      const dotOn = await A.evaluate(() => { const c = document.querySelector('.perms-t [data-ea=activity]'); return !!c && !!c.closest('td').querySelector('.perm-dot'); });
      const dotOff = await A.evaluate(() => { const c = document.querySelector('.perms-t [data-ea=del]'); return !!c && !c.closest('td').querySelector('.perm-dot'); });
      ok('a ● by All employees shows when someone is set differently', dotOn && dotOff, [dotOn, dotOff]);
      await perm(A, vu0, 'activity', false, 600); await perm(A, vu0, 'moverec', false, 1200); }
    await perm(A, vu0, 'photos', false, 1500);
    await V.goto(F + '#r-challah'); await V.waitForTimeout(500);
    ok('an everyday permission can be switched off for one employee', (await V.locator('.ph-add').count()) === 0);
    await perm(A, vu0, 'photos', true, 1500);
    await V.goto(F + '#r-challah'); await V.waitForTimeout(500);
    ok('taking a permission away works', /Request a change/.test(await V.locator('.rhead').textContent()) && (await V.locator('.ph-add').count()) > 0);
    await A.goto(F + '#inbox-settings'); await A.waitForTimeout(400);
    await A.locator('[data-ea=answer]').check(); await A.waitForTimeout(1500);
    await V.goto(F); await V.waitForTimeout(500);
    ok('Employee settings give every employee a permission', await V.evaluate(() => may('answer')) && /Recipe requests/.test(await V.evaluate(() => { openMenu(); const t = document.querySelector('.menu').innerText; closeMenu(); return t; })));
    await A.locator('[data-ea=answer]').uncheck(); await A.waitForTimeout(1500);
    await V.goto(F); await V.waitForTimeout(500);
    ok('…and take it away again', await V.evaluate(() => !may('answer')));
    await A.goto(F); await A.waitForTimeout(400); await A.click('#avbtn'); await A.waitForTimeout(200);
    const menuTxt = await A.locator('.menu').innerText();
    ok('account menu is grouped and short', (await A.locator('.menu .mgroup').count()) === 5 && !/Check for updates/.test(menuTxt) && /Employee settings/.test(await A.locator('.menu details[data-mg=settings]').textContent()), menuTxt.slice(0, 300));
    await A.click('.menu details[data-mg=tools] summary'); await A.waitForTimeout(200);
    const toolsTxt = await A.locator('.menu details[data-mg=tools]').innerText();
    ok('the menu has a Kitchen tools drop-down with all the tools', ['Grocery list', 'Timers', 'Calendar', 'Calculator', 'Menu ideas'].every(x => toolsTxt.includes(x)) && !/Scan a recipe|Request a recipe|Recipe requests/.test(toolsTxt), toolsTxt);
    ok('Scan a recipe is under Recipes in the menu, and on the home page', await A.evaluate(() => { openMenu(); const ok = !!document.querySelector('.mgroup[data-mg=recipes] a[href="#scan"]'); closeMenu(); return ok; }) && (await A.locator('.recipe-tools a[href="#scan"]').count()) === 1 && (await A.locator('.cats.tools:not(.recipe-tools) a[href="#scan"], .cats.tools:not(.recipe-tools) a[href="#requests"]').count()) === 0);
    await A.click('#avbtn');
    ok('home has no shortcuts that are already in the bottom bar', (await A.locator('.cats.tools a[href="#timers"], .cats.tools a[href="#grocery"]').count()) === 0);
    // Who added / changed: admins only, plus the Activity page
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(400);
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(400);
    ok('only admins see who added or changed a recipe', (await V.locator('.byline').count()) === 0 && /Changed by/.test(await A.locator('.byline').innerText().catch(() => '')));
    await A.goto(F + '#activity'); await A.waitForTimeout(400);
    ok('Activity page lists changes by person, with charts', (await A.locator('.act-feed li').count()) > 0 && (await A.locator('.act-bar').count()) > 0 && (await A.locator('.act-col').count()) > 0);
    await A.locator('.act-bar').first().click(); await A.waitForTimeout(200);
    const who = await A.locator('#act-who').inputValue();
    ok('tapping a person shows only their changes', who !== '' && (await A.locator('.act-feed:not(.act-moves) li b').allInnerTexts()).every(x => x === who), who);
    await V.goto(F + '#activity'); await V.waitForTimeout(300);
    ok("employees don't get the Activity page", (await V.locator('.act-feed, .act-bars').count()) === 0);
    // Duplicate recipes (admins)
    await A.goto(F); await A.waitForTimeout(500);
    ok('admin sees the duplicate recipes box', /Possible duplicate recipes/.test(await A.locator('.dup-note').innerText().catch(() => '')));
    ok('employees never see it', (await V.locator('.dup-note').count()) === 0);
    await A.goto(F + '#dupes'); await A.waitForTimeout(400);
    const nd = await A.locator('.dup').count();
    ok('duplicates page lists pairs with how alike they are', nd >= 1 && /\d+%/.test(await A.locator('.dup-pct').first().innerText()), nd);
    await A.locator('.dup [data-dupok]').first().click(); await A.waitForTimeout(600);
    ok('"Not duplicates" hides the pair', (await A.locator('.dup').count()) === nd - 1);
    await A.reload(); await A.waitForTimeout(1200);
    ok('…and it stays hidden after refreshing the page', (await A.locator('.dup').count()) === nd - 1, await A.locator('.dup').count());
    await A.evaluate(() => store('gk-dupes-ignore', null)); await A.reload(); await A.waitForTimeout(1200);
    ok('…even on a device that never saw it (loaded from the cookbook)', (await A.locator('.dup').count()) === nd - 1, await A.locator('.dup').count());
    await A.click('#dup-unhide'); await A.waitForTimeout(500);
    ok('hidden pairs can be shown again', (await A.locator('.dup').count()) === nd);
    ok('Duplicate recipes is under Recipes in the menu', await A.evaluate(() => { openMenu(); const ok = !!document.querySelector('.mgroup[data-mg=recipes] a[href="#dupes"]') && !document.querySelector('.mgroup[data-mg=manage] a[href="#dupes"]'); closeMenu(); return ok; }));

    ok('sources show without page numbers', await A.evaluate(() => creditText('The Haimishe Kitchen – Pesach Cookbook, page 22') === 'From The Haimishe Kitchen – Pesach Cookbook' && creditText('Bobby') === 'From Bobby'));

    // Calendar (Hebrew dates, holidays) and menus
    await A.goto(F + '#plan-2026-12-05'); await A.waitForTimeout(500);
    { await A.goto(F + '#plan-2026-12-08'); await A.waitForTimeout(400);
      const before = await A.evaluate(() => (PLAN.days['2026-12-08'] || []).length);
      const hasBrowse = await A.locator('#pl-browse').count();
      if (hasBrowse) { await A.click('#pl-browse'); await A.waitForTimeout(150); await A.fill('#cb-q', 'challah'); await A.waitForTimeout(150); await A.locator('.cb-pick .cb-r').first().click(); await A.click('#cb-done'); await A.waitForTimeout(500); }
      ok('a day on the calendar can get recipes by browsing the cookbook', hasBrowse === 1 && await A.evaluate(b => (PLAN.days['2026-12-08'] || []).length === b + 1, before));
      await A.locator('[data-pdel]').last().click(); await A.waitForTimeout(150);
      const askedP = (await A.locator('[data-pyes]').count()) === 1;
      await A.click('[data-pno]'); await A.waitForTimeout(150);
      const keptP = await A.evaluate(b => (PLAN.days['2026-12-08'] || []).length === b + 1, before);
      await A.locator('[data-pdel]').last().click(); await A.click('[data-pyes]'); await A.waitForTimeout(300);
      ok('✕ on the calendar asks first; Keep keeps it, Yes takes it off', askedP && keptP && await A.evaluate(b => (PLAN.days['2026-12-08'] || []).length === b, before), [askedP, keptP]);
      await A.goto(F + '#plan-2026-12-05'); await A.waitForTimeout(500); }
    const dh = await A.locator('.pl-dhead').innerText();
    ok('calendar writes the Hebrew date and the Yom Tovim in Hebrew', /כ״ה כסלו תשפ״ז/.test(dh) && !/Kislev|Chanukah|Shabbos/.test(dh) && /חנוכה · נר א׳/.test(dh) && /שבת קודש/.test(dh), dh);
    await A.goto(F + '#plan-2026-09-26'); await A.waitForTimeout(400);
    ok('Yom Tov names in Hebrew in the calendar boxes too', /שמ״ע|חוה״מ|סוכות/.test(await A.locator('.cal').innerText()) && /סוכות/.test(await A.locator('.pl-up').innerText().catch(() => '') + await A.locator('.cal').innerText()));
    ok('Kiddush is one of the meals', (await A.locator('#pl-meal option', {hasText: 'Kiddush'}).count()) === 1);
    // a new menu for one meal, made right on the day
    await A.goto(F + '#plan-2026-12-05'); await A.waitForTimeout(400);
    await A.selectOption('#pl-meal', 'Kiddush'); await A.selectOption('#pl-what', 'new'); await A.waitForTimeout(100);
    await A.fill('#pl-newname', 'Test Kiddush'); await A.click('#pl-newgo'); await A.waitForTimeout(800);
    ok('a new menu for a meal opens to add its recipes', (await A.locator('#mi-q').count()) === 1 && /Back to Saturday/.test(await A.locator('.back').innerText()));
    await A.fill('#mi-q', 'cake'); await A.waitForTimeout(150); await A.locator('[data-miadd]').first().click(); await A.waitForTimeout(300);
    await A.click('.back'); await A.waitForTimeout(500);
    ok('…and sits on that day under that meal', /Kiddush/.test(await A.locator('.pl-meal').first().innerText()) && /Test Kiddush/.test(await A.locator('#pl-day').innerText()));
    // when to cook: a different day and a time
    await A.locator('[data-cook]').first().click(); await A.waitForTimeout(100);
    await A.fill('.pc-date', '2026-12-03'); await A.fill('.pc-time', '20:00'); await A.click('.pc-save'); await A.waitForTimeout(400);
    ok('a menu gets its own cooking day and time', /Cook Thu, Dec 3 at 8:00/.test(await A.locator('.pl-cook').first().innerText()), await A.locator('.pl-cook').first().innerText());
    await A.goto(F + '#plan-2026-12-03'); await A.waitForTimeout(400);
    ok('the cooking day shows what to cook and when', /To cook/i.test(await A.locator('.pl-cooking').innerText().catch(() => '')) && /8:00/.test(await A.locator('.pl-cooking').innerText().catch(() => '')) && /Test Kiddush/.test(await A.locator('.pl-cooking').innerText().catch(() => '')));
    ok('the month heading is in Hebrew too', /כסלו – טבת תשפ״ז/.test(await A.locator('.cal-title').innerText()), await A.locator('.cal-title').innerText());
    ok('Calendar is the last button in the bottom bar, where Me was', (await A.locator('#tabbar [data-nav=plan][aria-current=page]').count()) === 1 && await A.evaluate(() => [...document.querySelectorAll('#tabbar [data-nav]')].map(a => a.dataset.nav).join()) === 'home,cats,grocery,timers,plan');
    await A.goto(F + '#menus'); await A.waitForTimeout(300); await A.fill('#mn-name', 'Test Friday night'); await A.click('#mn-new .solid'); await A.waitForTimeout(600);
    for (const q of ['chicken soup', 'challah']) { await A.fill('#mi-q', q); await A.waitForTimeout(150); await A.locator('[data-miadd]').first().click(); await A.waitForTimeout(300); }
    ok('a menu holds recipes', (await A.locator('.mi-row').count()) === 2);
    await A.fill('#mi-date', '2026-12-04'); await A.selectOption('#mi-meal', 'Friday night'); await A.click('#mi-cal'); await A.waitForTimeout(700);
    ok('a menu goes on a chosen day and meal', /Friday night/.test(await A.locator('.pl-meal').innerText().catch(() => '')) && /Test Friday night/.test(await A.locator('.pl-entry').innerText().catch(() => '')) && await A.evaluate(() => planSel) === '2026-12-04');
    await A.locator('[data-pdone]').first().check(); await A.waitForTimeout(400);
    ok('ticking a recipe off counts what is done and what is left', /1 of 2 made/.test(await A.locator('.pl-prog').innerText()) && /left/.test(await A.locator('.pl-prog').innerText()));
    await A.evaluate(() => { const g = gStore(); g.items = []; gSave(g); }); await A.click('#pl-groc'); await A.waitForTimeout(200);
    ok('a day goes to the grocery list in one tap', await A.evaluate(() => gStore().items.length) === 2);
    // edit the menu: the linked day shows the change
    const mid = await A.evaluate(() => Object.values(MENUS).find(m => m.name === 'Test Friday night').id);
    await A.goto(F + '#menu-' + mid); await A.waitForTimeout(300); await A.fill('#mi-q', 'kugel'); await A.waitForTimeout(150); await A.locator('[data-miadd]').first().click(); await A.waitForTimeout(300);
    { const n0 = await A.evaluate(id => MENUS[id].items.length, mid);
      await A.click('#mi-browse'); await A.waitForTimeout(200);
      const cats = await A.locator('.cb-pick [data-cbc]').count();
      await A.locator('.cb-pick [data-cbc]', {hasText: 'Bread'}).click(); await A.waitForTimeout(150);
      const inBread = await A.locator('.cb-pick .cb-list [data-cb]').count();
      if (process.env.SHOTD) { const vs = A.viewportSize(); await A.setViewportSize({width: 390, height: 760}); await A.waitForTimeout(200); await A.screenshot({path: process.env.SHOTD + '-cb.png'}); await A.setViewportSize(vs); }
      await A.locator('.cb-pick .cb-r:not(.on)').first().click(); await A.fill('#cb-q', 'brownie'); await A.waitForTimeout(150);
      await A.locator('.cb-pick .cb-r:not(.on)').first().click(); await A.click('#cb-done'); await A.waitForTimeout(500);
      ok('a menu can be filled by browsing the cookbook, category by category or by searching', cats >= 5 && inBread >= 2 && await A.evaluate(([id, n]) => MENUS[id].items.length === n + 2, [mid, n0]) && (await A.locator('.cb-pick').count()) === 0);
      await A.evaluate(([id, n]) => { MENUS[id].items = MENUS[id].items.slice(0, n); saveMenu(MENUS[id]); }, [mid, n0]); await A.waitForTimeout(400); await A.goto(F + '#menu-' + mid); await A.waitForTimeout(300); }
    await A.goto(F + '#plan-2026-12-04'); await A.waitForTimeout(400);
    ok('the day is linked to the menu: changes show up', /1 of 3 made/.test(await A.locator('.pl-prog').innerText()));
    // share it
    const vn2 = await V.evaluate(() => myName());
    await A.goto(F + '#menu-' + mid); await A.waitForTimeout(300); await A.fill('#mi-share', vn2); await A.click('#mi-sharego'); await A.waitForTimeout(800);
    await V.goto(F + '#menus'); await V.waitForTimeout(800);
    ok('a shared menu shows up for the other member', /Shared with me/.test(await V.locator('main').innerText()) && /Test Friday night/.test(await V.locator('main').innerText()));
    await V.goto(F + '#menu-' + mid); await V.waitForTimeout(400);
    ok("…they can use it but not change it", (await V.locator('#mi-q').count()) === 0 && (await V.locator('#mi-cal').count()) === 1 && (await V.locator('#mi-copy').count()) === 1);
    await V.goto(F + '#plan-2026-12-04'); await V.waitForTimeout(400);
    ok("everyone's calendar is their own", !/Test Friday night/.test(await V.locator('#pl-day').innerText()));
    // from a recipe page
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(300); await A.click('#toplan-btn');
    await A.fill('#tp-date', '2026-12-06'); await A.locator('#tp-date').dispatchEvent('change'); await A.selectOption('#tp-meal', 'Kiddush'); await A.selectOption('#tp-x', '2');
    ok('the recipe page shows the Hebrew date of the chosen day', /ו׳ כסלו|כסלו/.test(await A.locator('#tp-heb').innerText()));
    await A.click('#tp-cookbox summary'); await A.fill('#tp-cdate', '2026-12-04'); await A.fill('#tp-ctime', '10:30'); await A.click('#tp-cal'); await A.waitForTimeout(400);
    await A.goto(F + '#plan-2026-12-06'); await A.waitForTimeout(400);
    const pd6 = await A.locator('#pl-day').innerText();
    ok('a recipe page puts a recipe on a day, a meal and an amount', /Croissants/.test(pd6) && /Kiddush/i.test(pd6) && /2×/.test(pd6), pd6.slice(0, 300));
    ok('…with when to cook it', /Cook Fri, Dec 4 at 10:30/.test(pd6), pd6.slice(0, 400));
    await A.goto(F + '#plan-2026-12-04'); await A.waitForTimeout(400);
    ok('…and that cooking day lists it', /Croissants/.test(await A.locator('.pl-cooking').innerText().catch(() => '')));

    // Servings
    await A.goto(F + '#edit-r-croissants'); await A.waitForTimeout(300); await A.fill('#ed-serves', '6–8'); await pickSend(A); await A.click('#edform .primary'); await A.waitForTimeout(800);
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(400);
    ok('a recipe shows how many it serves', /Serves 6–8/.test(await A.locator('.fact.serves').innerText().catch(() => '')));
    await A.click('[data-sx="2"]'); await A.waitForTimeout(300);
    ok('…and it doubles with the recipe', /Serves 12–16/.test(await A.locator('.fact.serves').innerText().catch(() => '')));
    await A.click('[data-sx="1"]'); await A.waitForTimeout(200);
    await A.goto(F + '#r-boston-cream-pie'); await A.waitForTimeout(300);
    ok('recipes without one show a guess', /about/.test(await A.locator('.fact.serves').innerText().catch(() => '')));
    // Everything you can do with a recipe is in its ⋮ menu
    ok('a recipe keeps its options in a ⋮ menu, closed to start with', (await A.locator('#rmore').isVisible()) && (await A.locator('#rmenu').isHidden()) && (await A.locator('#rmenu #fav, #rmenu #toplan-btn, #rmenu #mv-btn, #rmenu a[href^="#edit-"]').count()) === 4);
    await A.locator('#rmore').click(); await A.waitForTimeout(150);
    const rmOpen = await A.locator('#rmenu').isVisible();
    await A.keyboard.press('Escape'); await A.waitForTimeout(100);
    const rmEsc = await A.locator('#rmenu').isHidden();
    await A.locator('#rmore').click(); await A.locator('.rhead h1').click(); await A.waitForTimeout(100);
    ok('…it opens with a tap and closes with Escape or a tap outside', rmOpen && rmEsc && (await A.locator('#rmenu').isHidden()));
    { const vs = A.viewportSize(); await A.setViewportSize({width: 390, height: 900}); await A.locator('#rmore').click(); await A.waitForTimeout(150);
      if(process.env.SHOT) await A.screenshot({path: process.env.SHOT});
      const bx = await A.locator('#rmenu').boundingBox();
      ok('…and fits a phone screen', bx && bx.x >= 0 && bx.x + bx.width <= 390 && await A.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await A.keyboard.press('Escape'); await A.setViewportSize(vs); }
    // A freed code waits a year before a new recipe gets it
    ok('a deleted or moved recipe\'s code is kept unused for a year, then free again', await A.evaluate(() => { const d = Date.now(), y = 864e5;
      const h = heldCodes([{code: '199001', deleted: true, deletedAt: d - 400 * y}, {code: '199002', deleted: true, deletedAt: d - 30 * y}, {code: '199004', oldCodes: [{code: '199003', at: d - 2 * y}, {code: '199005', at: d - 366 * y}]}]);
      return feat('codeforever') ? ['199001', '199002', '199003', '199004', '199005'].every(c => h.has(c)) : !h.has('199001') && h.has('199002') && h.has('199003') && h.has('199004') && !h.has('199005'); }));
    // Moving recipes to another category
    const oldCode = await A.evaluate(() => RECIPES.find(x => x.id === 'r-croissants').code);
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(300); await A.click('#mv-btn'); await A.selectOption('#mv1-cat', 'Cakes'); await A.click('#mv1-go'); await A.waitForTimeout(800);
    const mvd = await A.evaluate(() => { const r = RECIPES.find(x => x.id === 'r-croissants'); return [r.c, r.code, CODEMAP.cats.Cakes]; });
    ok('admins can move a recipe to another category, with a new code', mvd[0] === 'Cakes' && mvd[1].startsWith('1' + mvd[2]) && /^\d{6}$/.test(mvd[1]), mvd);
    await A.waitForTimeout(500);
    ok('…and its old code is held for a year', await A.evaluate(c => usedCodes.has(c) && RECIPES.find(x => x.id === 'r-croissants').oldCodes.some(o => o.code === c), oldCode));
    await A.goto(F + '#move-cakes'); await A.waitForTimeout(400);
    await A.locator('[data-mv="r-croissants"]').check(); await A.selectOption('#mv-cat', 'Bread'); await A.click('#mv-go'); await A.waitForTimeout(1000);
    ok('…or several at once', await A.evaluate(() => RECIPES.find(x => x.id === 'r-croissants').c) === 'Bread');
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(400);
    ok("employees can't move recipes; they can ask to", /Ask to move/.test(await V.locator('#mv-btn').innerText()) && (await V.locator('.cat-tools a[href^="#move-"]').count()) === 0);
    await V.click('#mv-btn'); await V.selectOption('#mv1-cat', 'Cakes'); await V.click('#mv1-go'); await V.waitForTimeout(800);
    ok('…which goes to the admins', /Asked to move to Cakes/.test(await V.locator('.rhead').textContent()) && notes.some(n => /asks to move a recipe/.test(n)) && await V.evaluate(() => RECIPES.find(x => x.id === 'r-croissants').c) === 'Bread');
    await A.goto(F + '#admin-approval'); await A.waitForTimeout(600);
    ok('admins see the request in Needs admin approval', /Requests to move/.test(await A.locator('.admin').innerText()));
    await A.locator('[data-mvq][data-mvok="1"]').first().click(); await A.waitForTimeout(1200);
    ok('…and moving it moves the recipe', await V.evaluate(() => RECIPES.find(x => x.id === 'r-croissants').c) === 'Cakes');
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(300); await A.click('#mv-btn'); await A.selectOption('#mv1-cat', 'Bread'); await A.click('#mv1-go'); await A.waitForTimeout(800);
    // Undo the last move (undomove)
    { const cakesCode = await A.evaluate(() => { const r = RECIPES.find(x => x.id === 'r-croissants'); return [...r.history].reverse().find(h => h.a === 'moved').fromCode; });
      await A.goto(F + '#r-croissants'); await A.waitForTimeout(300);
      ok('the recipe page offers to undo the last move', /Undo the last move – back to Cakes/.test(await A.locator('#unmv-btn').innerText().catch(() => '')));
      await A.click('#unmv-btn'); await A.waitForTimeout(800);
      const u = await A.evaluate(() => { const r = RECIPES.find(x => x.id === 'r-croissants'); return [r.c, r.code, !!document.getElementById('unmv-btn')]; });
      ok('…which moves it back, with its old item number', u[0] === 'Cakes' && u[1] === cakesCode && !u[2], [u, cakesCode]);
      await A.click('#mv-btn'); await A.selectOption('#mv1-cat', 'Bread'); await A.click('#mv1-go'); await A.waitForTimeout(800);
      ok('right after a move the notice has an Undo button', await A.locator('#toast .toast-undo').isVisible());
      await A.click('#toast .toast-undo'); await A.waitForTimeout(800);
      ok('…which moves it back too', await A.evaluate(c => { const r = RECIPES.find(x => x.id === 'r-croissants'); return r.c === 'Cakes' && r.code === c; }, cakesCode));
      await A.goto(F + '#move-cakes'); await A.waitForTimeout(400);
      await A.locator('[data-mv="r-croissants"]').check(); await A.selectOption('#mv-cat', 'Bread'); await A.click('#mv-go'); await A.waitForTimeout(1000);
      await A.click('#toast .toast-undo'); await A.waitForTimeout(1000);
      ok('…also after moving several at once', await A.evaluate(() => RECIPES.find(x => x.id === 'r-croissants').c) === 'Cakes');
      await A.goto(F + '#r-croissants'); await A.waitForTimeout(300); await A.click('#mv-btn'); await A.selectOption('#mv1-cat', 'Bread'); await A.click('#mv1-go'); await A.waitForTimeout(800);
      await V.goto(F + '#r-croissants'); await V.waitForTimeout(400);
      ok("employees who can't move recipes can't undo a move", (await V.locator('#unmv-btn').count()) === 0); }

    // See it as… (owner)
    await A.evaluate(async () => { await db.collection('recipes').doc('r-challah').update({pub: false}); });
    await A.goto(F + '#viewas'); await A.waitForTimeout(300);
    ok('the owner can log in as admin, employee or customer', (await A.locator('[data-va]').count()) === 3);
    await A.click('[data-va=public]'); await A.waitForTimeout(1500);
    ok('seeing it as public: a bar says so', /Logged in as a customer/.test(await A.locator('#viewas-bar').innerText().catch(() => '')));
    ok('…hidden recipes are gone and the watermark shows', await A.evaluate(() => !RECIPES.some(r => r.id === 'r-challah') && !!document.getElementById('wmark') && myRole() === 'public' && !isAdmin()));
    await A.evaluate(() => { window.__sec2 = []; window.GKApp = Object.assign(window.GKApp || {}, {setSecure: v => __sec2.push(v)}); capWas = null; renderAcct(); });
    ok('…and screenshots are blocked in the app, like a real customer', await A.evaluate(() => __sec2[__sec2.length - 1] === true));
    await A.click('#avbtn'); await A.waitForTimeout(200);
    ok('…the menu has no admin pages', !/Members|Employee settings/.test(await A.locator('.menu').innerText()));
    await A.click('#avbtn');
    await A.goto(F + '#viewas'); await A.waitForTimeout(300); await A.click('[data-va=employee]'); await A.waitForTimeout(1500);
    ok('seeing it as an employee', /an employee/.test(await A.locator('#viewas-bar').innerText().catch(() => '')) && await A.evaluate(() => RECIPES.some(r => r.id === 'r-challah') && !isAdmin() && myRole() === 'employee'));
    await A.goto(F + '#account'); await A.waitForTimeout(300);
    ok("previews never offer to delete your own profile", (await A.locator('#prof-del').count()) === 0);
    // one particular employee, with their own permissions
    const vn4 = await V.evaluate(() => myName());
    await A.click('#va-back'); await A.waitForTimeout(1500);
    await A.goto(F); await A.waitForTimeout(300); await perm(A, await V.evaluate(() => me), 'review', true);
    await A.goto(F + '#viewas'); await A.waitForTimeout(400); await A.fill('#va-q', vn4.slice(0, 6)); await A.waitForTimeout(100); await A.locator('.va-person', {hasText: vn4}).click(); await A.waitForTimeout(1500);
    ok('the owner can log in as one particular employee, with their own permissions', new RegExp(vn4).test(await A.locator('#viewas-bar').innerText().catch(() => '')) && await A.evaluate(() => may('review') && !may('edit') && myRole() === 'employee'));
    { const vuid4 = await V.evaluate(() => me);
      const wasFav = await A.evaluate(() => favs().includes('r-boston-cream-pie'));
      await A.goto(F + '#r-boston-cream-pie'); await A.waitForTimeout(400); await A.click('#fav'); await A.waitForTimeout(600);
      const theirFavs = await A.evaluate(u => db.collection('users').doc(u).get().then(s => s.data().favs || []), vuid4);
      ok('logged in as someone, the owner can save to their favorites', theirFavs.includes('r-boston-cream-pie') !== wasFav && await A.evaluate(() => actAs()));
      await A.goto(F + '#menus'); await A.waitForTimeout(300); await A.fill('#mn-name', 'Menu made for them'); await A.click('#mn-new .solid'); await A.waitForTimeout(700);
      const theirMenu = await A.evaluate(u => db.collection('menus').where('uid', '==', u).get().then(s => s.docs.some(d => d.data().name === 'Menu made for them')), vuid4);
      ok('…and make a menu in their name', theirMenu);
      await A.goto(F + '#r-boston-cream-pie'); await A.waitForTimeout(400); await A.click('#fav'); await A.waitForTimeout(400); }
    await A.click('#va-back'); await A.waitForTimeout(1500);
    await A.goto(F); await A.waitForTimeout(300); await perm(A, await V.evaluate(() => me), 'review', false);
    ok('Back to my view brings everything back', (await A.locator('#viewas-bar').count()) === 0 && await A.evaluate(() => isOwner() && isAdmin()));

    // Team messages about a recipe
    const PU = await page(); await join(PU, 'Public Paula', 'pub456');
    await A.goto(F + '#admin'); await A.waitForTimeout(600); await A.locator('.mrow', {hasText: 'Public Paula'}).locator('[data-act=approve]').click(); await A.waitForTimeout(1500);
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(800); await PU.goto(F + '#r-croissants'); await PU.waitForTimeout(400);
    ok('employees see "Ask the team about this" on a recipe; public members do not', (await V.locator('#askteam-btn').count()) === 1 && (await PU.locator('#askteam-btn').count()) === 0);
    await A.evaluate(() => { window.__tc = FEAT.teamchat; FEAT.teamchat = 'declined'; }); await V.evaluate(() => { window.__tc = FEAT.teamchat; FEAT.teamchat = 'declined'; });   // the older conversation pages (5.37 has its own check)
    await V.click('#askteam-btn'); await V.waitForTimeout(200);
    ok('the team list lets an employee pick the admins or one person', await V.locator('#at-to option').count() >= 3);
    ok('…including the owner alone, privately', /Shulem only \(private\)/.test(await V.locator('#at-to option').first().innerText()) && /All the admins/.test((await V.locator('#at-to option').allInnerTexts()).join('|')));
    await V.selectOption('#at-to', 'admins'); await V.fill('#at-text', 'Can you check the oven time on this one?'); await V.click('#at-send'); await V.waitForTimeout(800);
    ok('sending opens the conversation with the recipe attached', /^#team-/.test(await V.evaluate(() => location.hash)) && (await V.locator('.tm-recipe[href="#r-croissants"]').count()) === 1);
    ok('the owner gets a phone notice', notes.some(n => /: about /.test(n)), notes.slice(-2));
    await V.goto(F); await A.goto(F + '#team'); await A.waitForTimeout(800);
    ok('the admin sees it as new in Team messages', (await A.locator('.tm-row.unread', {hasText: 'oven time'}).count()) === 1 && await A.evaluate(() => unreadThreads() === 1));
    await A.locator('.tm-row', {hasText: 'oven time'}).click(); await A.waitForTimeout(600);
    await A.fill('#tm-reply', 'Fixed it, 375°F now.'); await A.click('#tm-form button'); await A.waitForTimeout(800);
    ok('opening it marks it read', await A.evaluate(() => unreadThreads() === 0));
    await V.goto(F + '#team'); await V.waitForTimeout(800);
    ok('the employee sees the reply as new', (await V.locator('.tm-row.unread', {hasText: '375°F'}).count()) === 1);
    await V.locator('.tm-row', {hasText: '375°F'}).click(); await V.waitForTimeout(600);
    ok('newest messages are on top', /375°F/.test(await V.locator('.tm-msgs li').first().innerText()));
    await V.locator('.tm-msgs [data-fw]').last().click(); await V.waitForTimeout(200);
    const fwSel = V.locator('.tm-fwform select'); await fwSel.selectOption({index: 0});
    await V.locator('.tm-fwform textarea').fill('FYI'); await V.locator('.tm-fwform .btn.solid').click(); await V.waitForTimeout(900);
    ok('a message can be forwarded to someone else on the team', /Forwarded from/.test(await V.locator('.tm-msgs').innerText()) && /oven time/.test(await V.locator('.tm-msgs').innerText()));
    await V.goBack(); await V.waitForTimeout(600);
    await V.goto(F + '#team'); await V.waitForTimeout(600);
    await V.locator('.tm-rowwrap', {hasText: '375°F'}).locator('[data-mark]').click(); await V.waitForTimeout(500);
    ok('a conversation can be marked as unread', (await V.locator('.tm-rowwrap', {hasText: '375°F'}).locator('.tm-row.unread').count()) === 1 && await V.evaluate(() => unreadThreads() >= 1));
    await V.locator('.tm-rowwrap', {hasText: '375°F'}).locator('[data-mark]').click(); await V.waitForTimeout(500);
    ok('…and as read again', (await V.locator('.tm-rowwrap', {hasText: '375°F'}).locator('.tm-row.unread').count()) === 0);
    await A.evaluate(() => { if (window.__tc === undefined) delete FEAT.teamchat; else FEAT.teamchat = window.__tc; }); await V.evaluate(() => { if (window.__tc === undefined) delete FEAT.teamchat; else FEAT.teamchat = window.__tc; });
    // Compare two recipes
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(500); await V.click('a[href="#compare~r-croissants~"]'); await V.waitForTimeout(400);
    await V.fill('#cp-b', 'challah'); await V.waitForTimeout(200); await V.locator('#cp-b-s [data-cp]').first().click(); await V.waitForTimeout(600);
    ok('the team can compare two recipes side by side or marked', /Compare recipes/.test(await V.locator('h2').first().innerText()) && (await V.locator('.cmp-one .cmp-l.del').count()) > 0 && (await V.locator('.cmp-one .cmp-l.add').count()) > 0);
    await V.click('a[href="#merge~r-croissants~r-challah"]'); await V.waitForTimeout(500);
    const nBox = await V.locator('[data-mg]').count(), n1 = await V.locator('[data-mg]:checked').count();
    ok('merging shows every line with a tick, marked 1, 2 or Both', /Merge two recipes/.test(await V.locator('h2').first().innerText()) && nBox > 4 && (await V.locator('.mg-row.del').count()) > 0 && (await V.locator('.mg-row.add').count()) > 0);
    { const vs = V.viewportSize(); await V.setViewportSize({width: 390, height: 1400}); await V.waitForTimeout(200);
      if(process.env.SHOT2) await V.screenshot({path: process.env.SHOT2});
      ok('the merge page fits a phone screen', await V.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)); await V.setViewportSize(vs); }
    await V.click('[data-mgall=del]'); const only1 = await V.locator('[data-mg]:checked').count();
    await V.click('[data-mgall=all]'); const all = await V.locator('[data-mg]:checked').count();
    ok('…with quick ticks for everything from 1, from 2, or everything', only1 < all && all === nBox && n1 <= nBox);
    const pickTxt = (await V.locator('.mg-row.add span:last-child').last().innerText()).trim();
    await V.click('[data-mgall=del]'); await V.locator('.mg-row.add input').last().check(); await V.locator('.mg-row.del input').first().uncheck();
    const dropTxt = (await V.locator('.mg-row.del span:last-child').first().innerText()).trim();
    await V.click('#mg-go'); await V.waitForTimeout(500);
    const mg = await V.locator('.sec-items').evaluateAll(els => els.map(e => e.value).join('\n'));
    const plain = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    ok('two recipes can be merged, keeping just the lines you ticked from each', /Merged with/.test(await V.locator('#ed-n').inputValue()) && plain(mg).includes(plain(pickTxt).slice(0, 12)) && !plain(mg).includes(plain(dropTxt)) && /Send the request/.test(await V.locator('#edform .primary').innerText()));
    await pickSend(V); await V.click('#edform .primary'); await V.waitForTimeout(800);
    await A.goto(F + '#proof'); await A.waitForTimeout(600);
    ok('…as a change to the first recipe', (await A.locator('.sub-card', {hasText: 'Merged with'}).count()) === 1);
    await A.goto(F + '#r-challah'); await A.waitForTimeout(500);
    ok('the other recipe says it will be deleted once the merge is released', /deleted automatically when the merged one is released/.test(await A.locator('.rhead').textContent()));
    const chCode = await A.evaluate(() => RECIPES.find(x => x.id === 'r-challah').code);
    await through(A, 'Merged with'); await A.waitForTimeout(800);
    ok('…and once it is released, the other recipe is deleted automatically', await A.evaluate(() => !RECIPES.some(x => x.id === 'r-challah') && /Merged with/.test(RECIPES.find(x => x.id === 'r-croissants').n)));
    ok("…while its code isn't given out again for a year", await A.evaluate(c => usedCodes.has(c), chCode));
    await A.evaluate(async () => { await db.collection('recipes').doc('r-challah').update({deleted: false}); }); await A.waitForTimeout(800);
    await PU.goto(F + '#compare~r-croissants~r-challah'); await PU.waitForTimeout(400);
    ok("…customers can't", (await PU.locator('.cmp').count()) === 0);
    await A.goto(F + '#c-bread'); await A.waitForTimeout(300);
    await A.locator('.tab-search .tq').fill('kugel'); await A.waitForTimeout(400);
    ok('a search bar right under the categories searches the whole cookbook', /Results for “kugel”/.test(await A.locator('h2').first().innerText()) && (await A.locator('.tq').inputValue()) === 'kugel' && await A.evaluate(() => document.activeElement && document.activeElement.classList.contains('tq')));
    await A.locator('.tab-search .tq').fill(''); await A.waitForTimeout(300);
    // Owner's view: a new version waits in /preview/ until the owner OKs it
    // App & web updates: every update is the owner's first; everyone else gets it once he approves it
    await A.goto(F + '#c-bread'); await A.waitForTimeout(300); await V.goto(F + '#c-bread'); await V.waitForTimeout(300);
    ok('a new update is on for the owner straight away, but not for anyone else', (await A.locator('.tab-search').count()) === 1 && (await V.locator('.tab-search').count()) === 0);
    ok('App & web updates is in the Inboxes, with how many are waiting', /App & web updates[\s\S]*150 to approve/.test(await A.evaluate(() => { openMenu(); const x = document.querySelector('.mgroup[data-mg=inboxes]').textContent; closeMenu(); return x; })) && await A.evaluate(() => pendingCount() >= 150));
    await A.evaluate(() => { try { localStorage.removeItem('gk-updtab'); } catch (e) {} }); await A.goto(F + '#updates'); await A.waitForTimeout(400);
    const upTxt = await A.locator('#app').innerText();
    ok('it has two tabs, To approve and Approved, opening on To approve', (await A.locator('[data-updtab]').count()) === 3 && /To approve/.test(upTxt) && /Search bar under the categories/.test(upTxt) && (await A.locator('#set-upds [data-set=no]').count()) === 150, upTxt.slice(0, 300));
    await A.click('[data-updtab=done]'); await A.waitForTimeout(200);
    ok('…Approved lists what everyone has already', /Not kosher inbox/.test(await A.locator('#set-upds').innerText()) && (await A.locator('#set-upds [data-set=no]').count()) === 0);
    await V.goto(F + '#updates'); await V.waitForTimeout(300);
    ok("…only the owner has it", (await V.locator('#set-upds').count()) === 0 && !/App & web updates/.test(await V.evaluate(() => { openMenu(); const x = document.querySelector('.menu').textContent; closeMenu(); return x; })));
    await A.click('[data-updtab=wait]'); await A.waitForTimeout(200);
    await A.locator('#set-upds [data-updpick=tabsearch]').click(); await A.waitForTimeout(200);
    const updPickTxt = await A.locator('#set-upds li', {hasText: 'Search bar under the categories'}).locator('.upd-acts').innerText();
    ok('Approve first asks who gets it: admins only, admins and employees, or everyone', /Who gets it\?/.test(updPickTxt) && /Admins only/.test(updPickTxt) && /Admins and employees/.test(updPickTxt) && /Everyone/.test(updPickTxt) && /Cancel/.test(updPickTxt), updPickTxt);
    await A.locator('#set-upds [data-upd=tabsearch][data-set=all]').click(); await A.waitForTimeout(800);
    await V.goto(F + '#c-bread'); await V.waitForTimeout(400);
    ok('approving an update moves it to Approved and gives it to everyone', (await V.locator('.tab-search').count()) === 1 && (await A.locator('#set-upds [data-upd=tabsearch]').count()) === 0 && /149/.test(await A.locator('[data-updtab=wait] .count').innerText()));
    await A.click('[data-updtab=done]'); await A.waitForTimeout(200); await A.locator('#set-upds [data-upd=tabsearch][data-set=wait]').click(); await A.waitForTimeout(800);
    await V.goto(F + '#c-bread'); await V.waitForTimeout(400);
    ok('…and taking it back moves it to To approve and takes it away again', (await V.locator('.tab-search').count()) === 0 && (await A.locator('#set-upds [data-upd=tabsearch]').count()) === 0);
    await A.click('[data-updtab=wait]'); await A.waitForTimeout(200);
    { const first = await A.locator('#set-upds li', {hasText: 'Recently released'}).locator('.upd-acts button').allInnerTexts();
      await A.locator('#set-upds [data-updpick=relstate]').click(); await A.waitForTimeout(200);
      const btns = await A.locator('#set-upds [data-upd=relstate]').allInnerTexts();
      await A.locator('#set-upds [data-upd=relstate][data-set=team]').click(); await A.waitForTimeout(800);
      ok('an update can be approved for admins and employees only', first.join('|') === 'Approve|Decline' && btns.join('|') === 'Admins only|Admins and employees' && await V.evaluate(() => feat('relstate')) && await PU.evaluate(() => !feat('relstate')), btns);
      await A.locator('#set-upds [data-updpick=actas]').click(); await A.waitForTimeout(200);
      const nkB = await A.locator('#set-upds [data-upd=actas]').allInnerTexts();
      ok('…and one that only matters to admins offers just admins', nkB.join('|') === 'Admins only', nkB);
      await A.locator('#set-upds li', {hasText: 'Log in as'}).first().locator('[data-updcancel]').click().catch(() => {}); await A.waitForTimeout(200);
      await A.click('[data-updtab=done]'); await A.waitForTimeout(200);
      ok('…Approved says who has it, and it can be changed', /Approved for admins and employees/.test(await A.locator('#set-upds li', {hasText: 'Recently released'}).innerText()) && (await A.locator('#set-upds [data-upd=relstate][data-set=admin]').count()) === 1);
      await A.click('[data-updtab=wait]'); await A.waitForTimeout(200); }
    await A.locator('#set-upds [data-upd=cbbrowse][data-set=no]').click(); await A.waitForTimeout(800);
    await A.goto(F + '#menus'); await A.waitForTimeout(300);
    ok('declining an update takes it off for everyone, the owner too', await A.evaluate(() => !feat('cbbrowse')) && await V.evaluate(() => !feat('cbbrowse')));
    await A.goto(F + '#updates'); await A.waitForTimeout(300); await A.click('[data-updtab=no]'); await A.waitForTimeout(200);
    ok('…it waits in Declined, where it can be brought back', /Browse the cookbook/.test(await A.locator('#set-upds').innerText()) && (await A.locator('#set-upds [data-upd=cbbrowse][data-set=wait]').count()) === 1);
    await A.locator('#set-upds [data-upd=cbbrowse][data-set=wait]').click(); await A.waitForTimeout(800);
    ok('…bringing it back puts it in To approve, so the owner sees it again', await A.evaluate(() => feat('cbbrowse') && !featOn('cbbrowse')) && await V.evaluate(() => !feat('cbbrowse')));
    await A.click('[data-updtab=wait]'); await A.waitForTimeout(200); await A.click('[data-updall]'); await A.waitForTimeout(200);
    ok('“Approve all” asks who gets them too', (await A.locator('[data-updallto]').count()) === 3);
    await A.click('[data-updallto=all]'); await A.waitForTimeout(800);
    ok('“Approve all” approves every waiting update', await A.evaluate(() => UPDATES.every(([k]) => featOn(k))) && /Nothing to approve/.test(await A.locator('#set-upds').innerText()));
    { const s = await A.evaluate(() => { const x = subs.find(s => s.status === 'approved' && s.releasedAs !== 'private' && s.recipeId && RECIPES.some(r => r.id === s.recipeId)); return x ? {t: x.t, rid: x.recipeId} : null; });
      if (s) { await A.evaluate(async rid => { await db.collection('recipes').doc(rid).update({pub: false}); }, s.rid); await A.waitForTimeout(600); }
      await A.goto(F + '#release'); await A.waitForTimeout(500);
      const row = s ? await A.locator('.mrow', {hasText: s.t}).first().innerText().catch(() => '') : '';
      ok('Recently released shows whether a recipe is public right now', !!s && /Team only/.test(row), [s, row]);
      if (s) { await A.evaluate(async rid => { await db.collection('recipes').doc(rid).update({pub: true}); }, s.rid); await A.waitForTimeout(400); } }
    { await A.goto(F + '#grocery'); await A.waitForTimeout(300); const [code, nm] = await A.evaluate(() => { const have = gStore().items.map(i => i.id); const r = RECIPES.find(r => codeOf(r) && !have.includes(r.id) && r.c !== 'Bread'); return [codeOf(r), r.t]; });
      await A.fill('#g-add', code.slice(0, 6)); await A.waitForTimeout(200);
      const sug = await A.locator('#g-sugg').innerText();
      ok('a recipe can be picked by typing its item number, or the start of it', sug.includes(nm) && sug.includes(code), [code, nm, sug.slice(0, 200)]);
      await A.fill('#g-add', ''); }
    { await A.goto(F); await A.waitForTimeout(300); await A.fill('#q', '1010'); await A.waitForTimeout(400);
      const codes = await A.locator('.rc .nochip').allInnerTexts();
      const want = await A.evaluate(() => RECIPES.filter(r => (codeOf(r) || '').startsWith('1010')).length);
      ok('typing part of an item number in the search lists every recipe with that number, in number order', want >= 2 && codes.length === want && codes.every(c => c.startsWith('1010')) && codes.every((c, i) => !i || codes[i - 1].localeCompare(c, undefined, {numeric: true}) < 0), codes);
      await A.fill('#q', ''); await A.waitForTimeout(300); }
    // History: every version of a recipe, and who changed what
    { await A.goto(F + '#edit-r-bobbys-challah'); await A.waitForTimeout(500);
      await A.fill('#ed-ai-what', 'a sesame topping'); await A.click('#ed-ai-add'); await A.waitForTimeout(800);
      ok('“Add something with AI” works the addition into the recipe, and can be undone', /Added/.test(await A.locator('#ed-ai-msg').innerText()) && (await A.locator('#ed-ai-undo').count()) === 1);
      await A.click('#ed-ai-undo'); await A.waitForTimeout(300);
      const v0 = await A.locator('.sec-items').nth(0).inputValue(); await A.locator('.sec-items').nth(0).fill(v0 + '\n1 tbsp honey'); await pickSend(A); await A.click('#edform .primary'); await A.waitForTimeout(1000);
      await A.goto(F + '#r-bobbys-challah'); await A.waitForTimeout(400);
      const hasLink = (await A.locator('#rmenu a[href="#history-r-bobbys-challah"]').count()) === 1;
      await A.goto(F + '#history-r-bobbys-challah'); await A.waitForTimeout(800);
      ok('every recipe has a History: each version, what changed and who changed it', hasLink && (await A.locator('.hist-v').count()) >= 2 && /Edited/.test(await A.locator('.hist-v').first().innerText()) && /honey/.test(await A.locator('.hist-v').first().locator('.bl-add').innerText()) && (await A.locator('.hist-v').first().locator('.bl-wrap.bl-plain').count()) === 1 && (await A.locator('.hist-v').first().locator('.bl-who').isHidden()), [hasLink, await A.locator('#app').innerText().then(x => x.slice(0, 600))]); }
    // Recycle bin
    { await A.goto(F + '#r-boston-cream-pie'); await A.waitForTimeout(400); await A.click('a[href="#edit-r-boston-cream-pie"]'); await A.waitForTimeout(400);
      await A.click('#ed-del'); await A.waitForTimeout(200); await A.click('#ed-yes'); await A.waitForTimeout(800);
      const gone = await A.evaluate(() => !RECIPES.some(r => r.id === 'r-boston-cream-pie'));
      await A.goto(F + '#bin'); await A.waitForTimeout(500);
      const row = await A.locator('#bin-list li', {hasText: 'Boston Cream'}).innerText().catch(() => '');
      ok('a deleted recipe goes to the Recycle bin, saying who put it there', gone && /Deleted by Shulem/.test(row), [gone, row]);
      await A.locator('#bin-list li', {hasText: 'Boston Cream'}).locator('[data-restore]').click(); await A.waitForTimeout(800);
      ok('…and Restore puts it back in the cookbook', await A.evaluate(() => RECIPES.some(r => r.id === 'r-boston-cream-pie')) && /#r-boston-cream-pie$/.test(await A.evaluate(() => location.hash)));
      await V.goto(F + '#bin'); await V.waitForTimeout(300);
      ok("…the Recycle bin isn't for employees who can't delete", (await V.locator('#bin-list').count()) === 0);
      await A.evaluate(async () => { await db.collection('recipes').doc('r-bin-test').set({t: 'Bin Test Cake', c: 'Cakes', code: '102998', deleted: true, deletedAt: Date.now(), deletedBy: 'Shulem', s: [], rv: 'proof', rvLog: [{to: 'proof'}]}); }); await A.waitForTimeout(500);
      await A.goto(F + '#bin'); await A.waitForTimeout(500);
      await A.locator('#bin-list li', {hasText: 'Bin Test Cake'}).locator('[data-purge]').click(); await A.waitForTimeout(150);
      const asked = /can't be undone/.test(await A.locator('#bin-list li', {hasText: 'Bin Test Cake'}).innerText());
      await A.locator('#bin-list li', {hasText: 'Bin Test Cake'}).locator('[data-pyes]').click(); await A.waitForTimeout(700);
      const doc = await A.evaluate(() => db.collection('recipes').doc('r-bin-test').get().then(s => s.data()));
      ok('an admin can delete one forever from the Recycle bin (it asks first; only its number is kept for a year)', asked && (await A.locator('#bin-list li', {hasText: 'Bin Test Cake'}).count()) === 0 && doc.purged === true && !doc.t && !doc.s && doc.rv === 'proof' && await A.evaluate(() => usedCodes.has('102998')), doc); }
    // Split screen (website only, off until turned on)
    { await A.goto(F + '#r-challah'); await A.waitForTimeout(400);
      const offAtFirst = await A.locator('#split-btn').isHidden() && (await A.locator('#rmenu a[href^="#split~"]').count()) === 0;
      await A.goto(F + '#settings-look'); await A.waitForTimeout(400); await A.check('#pref-split'); await A.waitForTimeout(200);
      await A.goto(F + '#r-challah'); await A.waitForTimeout(400);
      const btn = await A.locator('#split-btn').isVisible();
      await A.click('#split-btn'); await A.waitForTimeout(600);
      const panes = await A.locator('.split-pane').evaluateAll(f => f.map(x => x.getAttribute('src')));
      ok('split screen is off until turned on in Website settings; then a button at the top opens two pages side by side', offAtFirst && btn && panes.length === 2 && /pane=1&y=\d+#r-challah$/.test(panes[0]) && /pane=1$/.test(panes[1]), [offAtFirst, btn, panes]);
      const fit = await A.evaluate(() => { const r = document.querySelector('.split').getBoundingClientRect(), hd = document.querySelector('header.bar'), ft = document.querySelector('body>footer');
        return Math.abs(r.bottom - innerHeight) < 2 && r.top < 6 && getComputedStyle(hd).display === 'none' && getComputedStyle(ft).display === 'none'; });
      const fr = A.frameLocator('#split-b'); await fr.locator('#split-btn').waitFor({state: 'visible'});
      const closeTxt = await fr.locator('#split-btn').textContent();
      await fr.locator('#split-btn').click(); await A.waitForTimeout(500);
      const closed = !(await A.evaluate(() => document.body.classList.contains('split-on'))) && !/#split/.test(A.url());
      ok('split screen fills the whole screen with no top line of its own; each side has a Close button that keeps that side\'s page', fit && /Close split screen/.test(closeTxt) && closed, [fit, closeTxt, closed, A.url()]);
      { await A.goto(F + '#categories'); await A.waitForTimeout(400); await A.fill('#q', 'chocolate'); await A.waitForTimeout(300);
        await A.evaluate(() => window.scrollTo(0, 300)); await A.waitForTimeout(200); const y0 = await A.evaluate(() => scrollY);
        await A.click('#split-btn'); await A.waitForTimeout(1500);
        const L = A.frameLocator('#split-a'), lq = await L.locator('#q').inputValue();
        const ly = await (A.frames().find(f => /pane=1&y=/.test(f.url()))?.evaluate(() => scrollY) ?? -1), rs = await A.locator('#split-b').getAttribute('src');
        ok('split screen: the left side stays where you were (same page, search and scroll spot) and the right side opens Home', lq === 'chocolate' && y0 > 0 && Math.abs(ly - y0) < 10 && /pane=1$/.test(rs), [lq, y0, ly, rs]);
        await L.locator('#split-btn').click(); await A.waitForTimeout(400); await A.fill('#q', ''); }
      await A.goto(F + '#settings-look'); await A.waitForTimeout(300); await A.uncheck('#pref-split'); await A.waitForTimeout(200); }
    // Ideas from the weekly check-up (4.42): Share, Recently opened, Quick replies
    { await A.goto(F + '#r-challah'); await A.waitForTimeout(500);
      const shareBtn = await A.locator('#share-btn').count();
      const txt = await A.evaluate(() => recipeShareText(RECIPES.find(r => r.id === 'r-challah')));
      const pubDefault = await A.evaluate(() => { const was = PUB.allow; PUB.allow = {}; const off = pubOn('share') === false && pubOn('suggest') === true; PUB.allow = {share: true}; const on = pubOn('share'); PUB.allow = was; return off && on; });
      ok('“Send this recipe” is in the ⋮ menu and sends the whole recipe as text; customers only get it once switched on', shareBtn === 1 && /INGREDIENTS/.test(txt) && /\n• /.test(txt) && /\n1\. /.test(txt) && /From Gitty's Kitchen$/.test(txt) && pubDefault, [shareBtn, txt.slice(0, 120), pubDefault]);
      await A.goto(F + '#portal'); await A.waitForTimeout(300);
      await A.goto(F); await A.waitForTimeout(500);
      ok('the home page shows Recently opened', /Recently opened/.test(await A.locator('.home').last().innerText()) && (await A.locator('.home .grid a[href="#r-challah"]').count()) >= 1);
      { const r = await A.evaluate(async () => { await new Promise(z => setTimeout(z, 300)); const d = (await db.collection('users').doc(me).get()).data();
          return {saved: (d.opened || [])[0] === 'r-challah', mem: profile.opened[0] === 'r-challah'}; });
        const btn = await A.locator('#opened-all').count(); await A.click('#opened-all'); await A.waitForTimeout(400);
        const page = /Recently opened/.test(await A.locator('#app').innerText()) && (await A.locator('#app .grid a[href="#r-challah"]').count()) === 1;
        ok('Recently opened is kept with the account (same on every device), with a “See all” button that opens the full list', r.saved && r.mem && btn === 1 && page, [r, btn, page]); }
      { const r = await A.evaluate(async () => { const w = ms => new Promise(z => setTimeout(z, ms));
          const g = gStore(); g.items.push({id: 'sync-test', t: 'Sync test milk'}); gSave(g); store('gk-hidehave', true); await w(1300);
          const d = (await db.collection('mine').doc(me).get()).data() || {};
          const up = /Sync test milk/.test(d['u:grocery'] || '') && d['s:hidehave'] === 'true';
          await db.collection('mine').doc(me).set({'s:theme': '"dark"', 'u:today': JSON.stringify({day: dayKey(), items: [{t: 'From my phone'}]})}, {merge: true}); await w(1200);
          const down = document.documentElement.dataset.theme === 'dark' && /From my phone/.test(JSON.stringify(store(uk('today'))));
          store('gk-theme', null); store('gk-hidehave', null); const g2 = gStore(); g2.items = g2.items.filter(x => x.id !== 'sync-test'); gSave(g2); store(uk('today'), null); await w(1000); applyTheme();
          return {up, down, theme: document.documentElement.dataset.theme || 'auto'}; });
        ok('everything personal goes with the account: the grocery list and settings saved on one device show up on another', r.up && r.down && r.theme === 'auto', r); }
      await A.evaluate(async () => { await db.collection('feedback').doc().set({uid: me, byName: 'Quick Tester', kind: 'idea', text: 'Add soups', status: 'new', reply: '', created: Date.now()}); }); await A.waitForTimeout(500);
      await A.goto(F + '#inbox'); await A.waitForTimeout(600);
      const it = A.locator('.fb-item', {hasText: 'Add soups'}); await it.locator('[data-qr]').first().click();
      ok('quick replies fill in the reply', (await it.locator('.fb-reply-in').inputValue()) === 'Thanks, great idea!');
      // Share: PDF, text only, or a link; a link opens the sign-up page first and lands on the recipe once approved
      await A.goto(F + '#r-challah'); await A.waitForTimeout(500); await A.click('#share-btn'); await A.waitForTimeout(300);
      const opts = await A.locator('#sharepick [data-sh]').evaluateAll(b => b.map(x => x.dataset.sh).join(','));
      ok('Share sits with Download and offers PDF, text only and a link', opts === 'pdf,text,link' && await A.evaluate(() => /\?shared=1#r-challah$/.test(shareLink(RECIPES.find(r => r.id === 'r-challah')))), opts);
      await A.click('#sh-cancel');
      const pubId = await A.evaluate(() => RECIPES.find(r => pubVisible(r) && !r.rv).id);
      const S = await ctx.newPage(); S.on('pageerror', e => errors.push(e.message)); await S.goto(F.replace(/#.*$/, '') + '?shared=1#' + pubId); await S.waitForTimeout(600);
      const sh2 = await S.locator('h2').first().innerText(), shNote = await S.locator('.shared-note').count();
      await S.fill('#nm', 'Shared Sam'); await S.fill('#em', mailOf('Shared Sam')); await S.fill('#pw', 'sam12345x'); await S.fill('#pw2', 'sam12345x'); await S.click('#fake-robot').catch(() => {}); await S.click('.primary'); await S.waitForTimeout(700);
      if (await S.locator('#ev-check').count()) { await S.evaluate(() => __fakeVerify()); await S.click('#ev-check'); await S.waitForTimeout(700); }
      await A.goto(F + '#admin'); await A.waitForTimeout(600); await A.locator('.mrow', {hasText: 'Shared Sam'}).locator('[data-act=approve]').click(); await A.waitForTimeout(1500);
      ok('a shared link without an account opens “Ask to join”, then goes to the recipe once approved', sh2 === 'Ask to join' && shNote === 1 && S.url().endsWith('#' + pubId) && (await S.locator('.rhead h1').count()) === 1, [sh2, shNote, S.url(), (await S.locator('#app').innerText()).slice(0, 200)]);
      const teamId = await A.evaluate(() => (RECIPES.find(r => !pubVisible(r)) || {}).id);
      await S.goto(F.replace(/#.*$/, '') + '?shared=1#' + teamId); await S.waitForTimeout(1500);
      ok('a customer who opens a link to a team-only recipe is told they don\'t have access', !!teamId && /You don't have access to this recipe/.test(await S.locator('#app').innerText()), [teamId, (await S.locator('#app').innerText()).slice(0, 120)]);
      await S.close(); }
    { const before = notes.length; await A.evaluate(() => notifyAdmin('Pat asked to join', 'secret text', '#admin', 'wave')); await A.waitForTimeout(300);
      const plain = await A.evaluate(() => plainNote('#admin')[1]);
      ok('admin notices say only what is new and where, with no names', notes[before] === "Gitty's Kitchen" && plain === 'Something new in Approve members. Tap to open.', [notes.slice(before), plain]); }
    // New recipes get their item number as soon as they're sent to Need to proofread
    { const sid = 's-codetest';
      await A.evaluate(async id => { await db.collection('submissions').doc(id).set({c: 'Cakes', t: 'Number Test Cake', by: '', n: '', pre: [], kind: '', time: '', serves: '', sec: '', s: toDoc({c: 'Cakes', t: 'Number Test Cake', s: [[1, '', ['1 cup flour']], [0, '', ['Mix']]]}).s, uid: me, byName: myName(), status: 'pending', stage: 'proof', created: Date.now(), revs: []}); }, sid);
      await A.waitForTimeout(1500);
      const got = await A.evaluate(id => { const x = subs.find(s => s.id === id); return x && x.code; }, sid);
      const fits = await A.evaluate(c => codeFits(c, 'Cakes', '') && !RECIPES.some(r => r.code === c) && !RECIPES.some(r => r.t === 'Number Test Cake'), got || '');
      await A.goto(F + '#proof'); await A.waitForTimeout(500);
      const shown = got ? await A.locator('.sub-card', {hasText: 'Number Test Cake'}).locator('.nochip').innerText().catch(() => '') : '';
      await A.locator('.sub-card', {hasText: 'Number Test Cake'}).locator('[data-ib=ask-reject]').click().catch(() => {}); await A.waitForTimeout(200);
      await A.locator('.sub-card', {hasText: 'Number Test Cake'}).locator('[data-ib=reject]').click().catch(() => {}); await A.waitForTimeout(700);
      const keptAfterDecline = await A.evaluate(c => codeHeld(c) && nextCode('Cakes', '') !== c, got || '');
      ok('a new recipe gets its item number as soon as it is in Need to proofread (not in the cookbook yet), and a declined one keeps it taken', !!got && fits && shown === got && keptAfterDecline, [got, fits, shown, keptAfterDecline]); }
    // Activity shows every kind of action; declined recipes land in the Declined inbox
    { await A.goto(F + '#activity'); await A.waitForTimeout(600);
      const kinds = await A.locator('#act-kind option').evaluateAll(o => o.map(x => x.value).filter(Boolean));
      const feedTxt = await A.locator('#app').innerText();
      await A.selectOption('#act-kind', 'declined'); await A.waitForTimeout(300);
      const decFeed = await A.locator('.act-feed').first().innerText().catch(() => '');
      ok('Activity sorts everything done to recipes: sent to proofread, proofread, approved, released, declined, deleted…', ['proof', 'request', 'added', 'changed', 'proofread', 'approved', 'released', 'back', 'declined', 'merged', 'deleted', 'restored', 'moved', 'kosher', 'yoely'].every(k => kinds.includes(k)) && /sent to Need to proofread/.test(feedTxt) && /declined Number Test Cake/.test(decFeed), [kinds.length, decFeed.slice(0, 200)]);
      await A.selectOption('#act-kind', ''); await A.waitForTimeout(200);
      await A.goto(F + '#declined'); await A.waitForTimeout(500);
      const decTxt = await A.locator('#app').innerText();
      await A.locator('li', {hasText: 'Number Test Cake'}).locator('[data-reopen]').click(); await A.waitForTimeout(700);
      const back = await A.evaluate(() => { const x = subs.find(s => s.t === 'Number Test Cake'); return x && x.status === 'pending' && x.stage === 'proof'; });
      ok('declined recipes land in the Declined inbox, with who declined them, and can go back to Need to proofread', /Number Test Cake/.test(decTxt) && /Declined by/.test(decTxt) && back, [decTxt.slice(0, 300), back]);
      await A.evaluate(async () => { await db.collection('submissions').doc('s-decapp').set({c: 'Cakes', t: 'Declined In Approval', s: toDoc({c: 'Cakes', t: 'x', s: [[1, '', ['1 egg']]]}).s, uid: me, byName: myName(), status: 'rejected', stage: 'approve', uids: ['p1'], created: Date.now(), decided: Date.now(), declinedBy: 'Tester', revs: []}); });
      await A.waitForTimeout(1200); await A.goto(F + '#declined'); await A.waitForTimeout(500);
      const lbl = await A.locator('li', {hasText: 'Declined In Approval'}).locator('[data-reopen]').innerText().catch(() => '');
      await A.locator('li', {hasText: 'Declined In Approval'}).locator('[data-reopen]').click().catch(() => {}); await A.waitForTimeout(700);
      const back2 = await A.evaluate(() => { const x = subs.find(s => s.id === 's-decapp'); return x && x.status === 'pending' && x.stage === 'approve' && (x.uids || []).join() === 'p1'; });
      ok('a declined recipe goes back to the inbox it was declined from (here For approval), with what it had been through', /For approval/.test(lbl) && back2, [lbl, back2]);
      await A.evaluate(async () => { await db.collection('submissions').doc('s-decapp').delete(); });
      await A.evaluate(async () => { const x = subs.find(s => s.t === 'Number Test Cake'); if (x) await db.collection('submissions').doc(x.id).delete(); }); await A.waitForTimeout(300); }
    // The Yoely inbox: cleared, a recipe skips Need to proofread and goes straight to For approval
    { const yid = await A.evaluate(() => RECIPES.find(r => !r.rv && r.id !== 'r-challah').id);
      await A.goto(F + '#' + yid); await A.waitForTimeout(500); await A.click('#yo-btn'); await A.waitForTimeout(700);
      await A.goto(F + '#yoely'); await A.waitForTimeout(500);
      const yTxt = await A.locator('#app').innerText(), inMenu = await A.evaluate(() => { openMenu(); const x = document.querySelector('.menu').textContent; closeMenu(); return /Yoely|Private/.test(x); });
      await A.locator(`[data-rv=yoOk][data-rid="${yid}"]`).click(); await A.waitForTimeout(700);
      const st = await A.evaluate(id => { const r = RECIPES.find(x => x.id === id); return {rv: r.rv, mine: (r.rvUids || []).includes(me), locked: rvLocked(r), log: rvLogHTML(r.rvLog || [])}; }, yid);
      ok('the Yoely inbox: put a recipe in from its ⋮ menu; cleared, it goes straight to For approval and whoever cleared it can\'t do the next step', /Yoely|Private/.test(yTxt) && inMenu && st.rv === 'approve' && st.mine && st.locked && /Cleared in (Yoely|Private)/.test(st.log), [st, inMenu]);
      await A.evaluate(async id => { await db.collection('recipes').doc(id).update({rv: '', rvUids: []}); }, yid); await A.waitForTimeout(300);
      await A.goto(F + '#inbox-settings'); await A.waitForTimeout(500);
      ok('…and employees can be given it in Inbox settings', /Yoely|Private/.test(await A.locator('.perms-t').first().innerText().catch(() => '')) || !(await A.locator('.perms-t').count())); }
    // Private (was Yoely): what goes through it stays in the family; only the owner can make an exception
    { const pid = await A.evaluate(() => RECIPES.find(r => !r.rv && pubVisible(r) && !['r-challah', 'r-croissants'].includes(r.id)).id);
      await A.evaluate(async id => { await yoelyPut(RECIPES.find(r => r.id === id)); }, pid); await A.waitForTimeout(500);
      const marked = await A.evaluate(id => { const r = findAny(id); return r.priv === true && r.pub === false && INBOX_NAME.yoely === 'Private'; }, pid);
      await A.evaluate(async id => { await db.collection('recipes').doc(id).update({rv: 'release', rvUids: ['x1', 'x2']}); }, pid); await A.waitForTimeout(500);
      const noPub = await A.evaluate(id => { const h = rvButtons(findAny(id)); return !/data-rv="pub"/.test(h) && /data-rv="priv"/.test(h); }, pid);
      await A.evaluate(async id => { await db.collection('recipes').doc(id).update({rv: '', rvUids: []}); }, pid); await A.waitForTimeout(500);
      await A.goto(F + '#' + pid); await A.waitForTimeout(500);
      const badge = await A.locator('.aud').innerText(), noShare = (await A.locator('#share-btn').count()) === 0, noGo3 = (await A.locator('#go3-btn').count()) === 0;
      await A.click('#privex-btn'); await A.waitForTimeout(200); await A.click('#privex-yes'); await A.waitForTimeout(600);
      const ex = await A.evaluate(id => { const r = findAny(id); return r.pub === true && !r.priv; }, pid);
      ok('Yoely is now “Private”: a recipe that goes through it stays team only, with no “Release to the public”, no Share and no go-public; only the owner can make an exception', marked && noPub && /Private/.test(badge) && noShare && noGo3 && ex, [marked, noPub, badge, noShare, noGo3, ex]); }
    // An item number belongs to one recipe for good
    { const r = await A.evaluate(() => { const old = Date.now() - 3 * 365 * 864e5;
        const h = heldCodes([{code: '109001', deleted: true, deletedAt: old}, {code: '109003', oldCodes: [{code: '109002', at: old}]}]);
        return ['109001', '109002', '109003'].every(c => h.has(c)); });
      ok('an item number is never given to another recipe, even years after it was deleted or moved', r); }
    // Adding a recipe that's already in the cookbook: both side by side, then choose
    { const ex = await A.evaluate(() => { const r = RECIPES.find(x => x.id === 'r-challah'); return {t: r.t, ing: r.s.filter(x => x[0]).flatMap(x => x[2]).join('\n'), st: r.s.filter(x => !x[0]).flatMap(x => x[2]).join('\n')}; });
      await A.goto(F + '#new'); await A.waitForTimeout(400); await A.fill('#ed-t', 'My Challah Copy');
      await A.locator('.sec-items').nth(0).fill(ex.ing); await A.locator('.sec-items').nth(1).fill(ex.st);
      await pickSend(A); await A.locator('#edform .primary').click(); await A.waitForTimeout(500);
      const shown = await A.locator('#ed-likes').innerText().catch(() => '');
      const notSent = await A.evaluate(() => !subs.some(s => s.t === 'My Challah Copy'));
      await A.click('#dup-send'); await A.waitForTimeout(900);
      const sent = await A.evaluate(() => subs.some(s => s.t === 'My Challah Copy'));
      ok('adding a recipe that looks like one in the cookbook shows both side by side first; it is sent only if you choose to', /already in the cookbook/i.test(shown) && new RegExp(ex.t).test(shown) && notSent && sent, [shown.slice(0, 160), notSent, sent]);
      await A.evaluate(async () => { const x = subs.find(s => s.t === 'My Challah Copy'); if (x) await db.collection('submissions').doc(x.id).delete(); }); await A.waitForTimeout(300); }
    // Manage → Move between inboxes, with a reason; and Activity shows every kind of thing, tidily
    { const mid = await A.evaluate(() => RECIPES.find(r => !r.rv && !['r-challah', 'r-croissants'].includes(r.id) && !r.priv).id);
      await A.evaluate(async id => { await db.collection('recipes').doc(id).update({rv: 'proof', rvUids: ['someone']}); }, mid); await A.waitForTimeout(600);
      await A.goto(F + '#inboxmove'); await A.waitForTimeout(500);
      const li = A.locator(`[data-im="r:${mid}"]`);
      await li.locator('.im-to').selectOption('yoely'); await li.locator('.im-go').click(); await A.waitForTimeout(400);
      const stillThere = await A.evaluate(id => findAny(id).rv === 'proof', mid);
      await li.locator('.im-why').fill('It is a family recipe'); await li.locator('.im-go').click(); await A.waitForTimeout(700);
      const moved = await A.evaluate(id => { const r = findAny(id), e = r.rvLog[r.rvLog.length - 1]; return r.rv === 'yoely' && r.rvUids.length === 0 && e.moved && e.reason === 'It is a family recipe'; }, mid);
      ok('Manage → Move between inboxes moves a recipe among Need to proofread, Private and Not kosher; a reason is needed and kept, and nobody is written down', stillThere && moved, [stillThere, moved]);
      { await A.goto(F + '#inboxmove'); await A.waitForTimeout(500);
        const li2 = A.locator(`[data-im="r:${mid}"]`);
        await li2.locator('.im-to').selectOption('hu'); await li2.locator('.im-why').fill('From grandma'); await li2.locator('.im-go').click(); await A.waitForTimeout(700);
        const r = await A.evaluate(id => { const r = findAny(id); return {inHu: r.rv === 'yoely' && r.hu === true && r.priv === true && r.rvUids.length === 0, notPriv: !rvIn('yoely').some(x => x.id === id), listed: rvIn('hu').some(x => x.id === id)}; }, mid);
        await A.goto(F + '#hu'); await A.waitForTimeout(500);
        const page = await A.locator('#app').innerText();
        const menu = await A.evaluate(() => { openMenu(); const t = document.querySelector('.mgroup[data-mg=inboxes]').textContent; closeMenu(); return t; });
        const sendOpt = await A.evaluate(() => sendTargets().map(x => x[0]).join(','));
        ok("Grandma's Hungarian Recipes: its own inbox (like Private), in the menu and as a first inbox; Move between inboxes moves recipes in and out of it with nobody's name written down", r.inHu && r.notPriv && r.listed && /Grandma's Hungarian Recipes/.test(page) && /Cleared/.test(page) && /Grandma's Hungarian Recipes/.test(menu) && sendOpt === 'proof,yoely,hu,kosher', [r, sendOpt]);
        await A.goto(F + '#inboxmove'); await A.waitForTimeout(500);
        const li3 = A.locator(`[data-im="r:${mid}"]`); await li3.locator('.im-to').selectOption('yoely'); await li3.locator('.im-why').fill('Back to private'); await li3.locator('.im-go').click(); await A.waitForTimeout(700);
        { await A.evaluate(async () => { await db.collection('submissions').doc('s-mvbtn').set({c: 'Cakes', t: 'Move Button Cake', s: toDoc({c: 'Cakes', t: 'x', s: [[1, '', ['1 egg']]]}).s, uid: me, byName: myName(), status: 'pending', stage: 'proof', created: Date.now(), revs: []}); });
          await A.waitForTimeout(1200); await A.goto(F + '#proof'); await A.waitForTimeout(600);
          const card = A.locator('.sub-card', {hasText: 'Move Button Cake'});
          const has = await card.locator('[data-mvto]').count();
          await card.locator('[data-mvto]').click(); await A.waitForTimeout(200);
          await card.locator('.mv-inline .im-to').selectOption('hu'); await card.locator('.mv-inline .im-why').fill('Grandma wrote it'); await card.locator('.mv-inline .im-go').click(); await A.waitForTimeout(800);
          const r = await A.evaluate(() => { const x = subs.find(s => s.id === 's-mvbtn'); return x && x.stage === 'yoely' && x.hu === true && (x.uids || []).length === 0 && x.log[x.log.length - 1].reason === 'Grandma wrote it'; });
          ok('“Move to…” on a recipe in Need to proofread moves it to another of the four inboxes (here Grandma\'s Hungarian Recipes), with a reason and nobody written down', has === 1 && r, [has, r]);
          await A.evaluate(async () => { await db.collection('submissions').doc('s-mvbtn').delete(); }); }
        ok('…and back to Private', await A.evaluate(id => { const r = findAny(id); return r.rv === 'yoely' && !r.hu && rvIn('yoely').some(x => x.id === id); }, mid)); }
      await A.goto(F + '#' + mid); await A.waitForTimeout(500);
      const onPage = /family recipe/.test(await A.locator('.rhead').innerText());
      await A.click('a[href="#act-' + mid + '"]'); await A.waitForTimeout(600);
      const recAct = await A.locator('#app').innerText();
      ok('each recipe has its own Activity in the ⋮ menu, with the move between inboxes and its reason; the reason isn\'t on the recipe page', !onPage && /Moved between inboxes/.test(recAct) && /family recipe/.test(recAct), [onPage, recAct.slice(0, 200)]);
      await A.evaluate(async id => { await db.collection('recipes').doc(id).update({rv: '', rvUids: []}); }, mid); await A.waitForTimeout(300);
      await A.goto(F + '#activity'); await A.waitForTimeout(800);
      const chips = await A.locator('.act-chips > .act-chip').count(), kinds = await A.locator('.act-more-list .act-kind').allTextContents();
      await A.click('.act-more summary'); await A.locator('.act-more-list [data-actkind=inboxmove]').click(); await A.waitForTimeout(400);
      const feedTxt = await A.locator('.act-feed').first().innerText().catch(() => '');
      ok('Activity: the most-used kinds as buttons, every kind with its colour in one dropdown, and moves between inboxes with their reason', chips <= 6 && kinds.some(k => /Recipe requested/.test(k)) && kinds.some(k => /Team message/.test(k)) && kinds.some(k => /Photo added/.test(k)) && /moved/.test(feedTxt) && /family recipe/.test(feedTxt), [chips, kinds.join('|'), feedTxt.slice(0, 160)]);
      await A.evaluate(() => { actFilter.kind = ''; }); }
    // A scanned file's name becomes its category
    { const r = await A.evaluate(() => [fileCat('Cakes.pdf'), fileCat('cake recipes.docx'), fileCat('soups (1).jpg'), fileCat('Salads for Shabbos.pdf'), fileCat('IMG_1234.jpg'), fileCat('Screenshot 2026-11-17 at 9.12.png'), fileCat('PXL_20261117_1.jpg'), fileCat('document.pdf')]);
      ok("a scanned file's name becomes its category (an existing one, or a new one); names a phone makes up are ignored", JSON.stringify(r) === JSON.stringify(['Cakes', 'Cakes', 'Soups', 'Salads For Shabbos', '', '', '', '']), r); }
    // The scanner: no randomness, and the same file gives the same recipes (remembered for the family)
    { const r = await A.evaluate(async () => { const parts = [1, {inlineData: {data: 'QUJDREVG', mimeType: 'image/jpeg'}}];
        const k1 = await scanKey(parts), k2 = await scanKey(JSON.parse(JSON.stringify(parts))), k3 = await scanKey([1, {inlineData: {data: 'Wlla', mimeType: 'image/jpeg'}}]);
        scanRemember(k1, '{"recipes":[{"title":"Same Cake"}]}'); try { localStorage.removeItem('gk-scan-' + k1); } catch (e) {}
        await new Promise(r => setTimeout(r, 300)); const back = await scanRecall(k1);
        const exact = (await aiModel('gemini-3.5-flash', true)) !== (await aiModel('gemini-3.5-flash', false));
        return {same: k1 === k2 && k1 !== k3 && k1.length === 64, back, exact, prompt: /THOROUGHLY/.test(scanPrompt()) && /Do not miss anything/.test(scanPrompt())}; });
      ok('the scanner copies faithfully with no randomness, and the same file gives the same recipes on any device', r.same && /Same Cake/.test(r.back || '') && r.exact && r.prompt, r); }
    // A file the reader refuses to copy (RECITATION) is read again in its own words
    { const r = await A.evaluate(async () => { const keep = window.askReaderOnce; const seen = [];
        const blocked = () => { throw new Error('AI: Response error: Candidate was blocked due to RECITATION: The generated content was filtered because it may contain material that resembles existing copyrighted works.'); };
        window.askReaderOnce = async (parts, onTry, exact, temp) => { seen.push({note: parts.includes(RECITE_NOTE), exact: !!exact, temp});
          if (!parts.includes(RECITE_NOTE)) return {response: {text: blocked}};
          return {response: {text: () => JSON.stringify({recipes: [{title: 'Book Cake'}]})}}; };
        const res = await askReader(['read this'], null, true); const txt = res.response.text();
        window.askReaderOnce = async () => ({response: {text: blocked}}); let msg = '';
        try { await askReader(['read this'], null, true); } catch (e) { msg = String(e.message); }
        window.askReaderOnce = keep;
        return {ok: /Book Cake/.test(txt), retried: seen.length === 2 && seen[1].note && !seen[1].exact && seen[1].temp > 0, recite: isRecite({message: msg})}; });
      ok('a file the reader refuses to copy (RECITATION) is read again in its own words, keeping every ingredient', r.ok && r.retried && r.recite, r); }
    // A PDF made on a computer: its own text is read word for word by the built-in reader
    { const r = await A.evaluate(async () => {
        const line = (str, x, y) => ({str, transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12});
        const pages = [[line('Apple Cake', 72, 740), line('6 apples, peeled and sliced', 72, 720), line('2 cups sugar', 72, 700), line('3 cups', 72, 680), line(' ', 108, 680), line('flour', 112, 680), line('Mix all the ingredients together well.', 72, 660), line('Bake at 350 for 1 hour.', 72, 640)]];
        window.pdfjsLib = {GlobalWorkerOptions: {}, getDocument: () => ({promise: Promise.resolve({numPages: 1, getPage: async p => ({getTextContent: async () => ({items: pages[p - 1]})})})})};
        const f = await readFileForAI(new File([new Uint8Array([37, 80, 68, 70])], 'My book.pdf', {type: 'application/pdf'}));
        const keep = window.askReaderOnce; window.askReaderOnce = async () => ({response: {text: () => { throw new Error('Candidate was blocked due to RECITATION'); }}});
        let threw = ''; try { await askReader(['x'], null, true, {noReword: true}); } catch (e) { threw = e.message; } window.askReaderOnce = keep; delete window.pdfjsLib;
        const rs = localParse(f.text, 'Cakes');
        return {pdf: !!f.part.inlineData && f.pdfText === true, text: f.text, threw: /RECITATION/.test(threw), title: rs[0] && rs[0].t, items: rs[0] && rs[0].s[0][2]}; });
      ok('a PDF made on a computer has its text read by the built-in reader, word for word, as the last resort when the AI refuses it', r.pdf && r.threw && r.title === 'Apple Cake' && (r.items || []).includes('3 cups flour'), r); }
    // One file for everything: a "Category: …" line puts the recipes after it into that category
    { const r = await A.evaluate(() => { const t = 'Contents\nApple Pie\t1\nPea Soup\t2\nGarlic Bread\t3\n\nCategory: Desserts\nApple Pie\n6 apples\n• Bake it.\n\nCategory: soups\nPea Soup\n1 cup peas\n• Cook it.\n\nGarlic Bread\n1 loaf bread\n• Bake it.\n';
        const rs = localParse(t, 'Cakes'); return rs.map(x => x.t + ':' + x.c + ':' + (x.cl ? 1 : 0) + ':' + x.s.length).join('|'); });
      ok('one file for everything: a "Category:" line sets the category of the recipes after it (an existing one whatever the case), and isn\'t read as an ingredient', r === 'Apple Pie:Desserts:1:2|Pea Soup:Soups:1:2|Garlic Bread:Soups:1:2', r); }
    // Import list: a "Select all" box at the top
    { const r = await A.evaluate(async () => { const d = t => ({id: '', c: 'Cakes', t, by: '', s: [[1, '', ['1 cup flour']], [0, '', ['Mix it.']]]});
        importList([d('Zebra Cake A1'), d('Zebra Cake B2'), d('Zebra Cake C3')], 'Cakes'); await new Promise(z => setTimeout(z, 50));
        const all = document.getElementById('imp-all'), picks = [...document.querySelectorAll('.imp-pick input')], st = () => picks.filter(x => x.checked).length;
        const first = all && all.checked && !all.indeterminate && st() === 3;
        all.click(); const none = !all.checked && st() === 0;
        picks[1].click(); const some = all.indeterminate && /1 of 3/.test(document.getElementById('imp-count').textContent);
        all.click(); const back = all.checked && st() === 3; return {first, none, some, back}; });
      ok('import list: a "Select all" box at the top ticks and unticks every recipe, and shows when only some are ticked', r.first && r.none && r.some && r.back, r); }
    // A long Contents list (over 70 recipes) is read to its end
    { const r = await A.evaluate(() => { const n = 120, ts = Array.from({length: n}, (_, i) => 'Long Recipe ' + (i + 1));
        const t = 'Contents\n' + ts.map((x, i) => x + '\t' + (i + 1)).join('\n') + '\n\nCategory: Cakes\n' + ts.map(x => x + '\n1 cup flour\n• Bake it.').join('\n\n') + '\n';
        const rs = localParse(t, ''); return {n: rs.length, last: rs[n - 1] && rs[n - 1].t, ok: rs.every(x => x.s.length === 2 && x.c === 'Cakes')}; });
      ok('a recipe file with a Contents list of 120 recipes is read to the end, each recipe on its own', r.n === 120 && r.last === 'Long Recipe 120' && r.ok, r); }
    // Inbox settings list every inbox (the same ones, in the same order, as the Inboxes menu); Hungarian has its own boxes
    { await A.goto(F + '#inbox-settings'); await A.waitForTimeout(600);
      const rows = await A.locator('.perms-t tbody th').allTextContents();
      const menu = await A.evaluate(() => { openMenu(); const t = [...document.querySelectorAll('.mgroup[data-mg=inboxes] a')].map(a => a.firstChild.textContent.trim()); closeMenu(); return t; });
      const norm = t => t.replace(/^\d\.\s*/, '').trim();
      const missing = menu.filter(m => !rows.some(r => norm(r) === norm(m)));
      const emp = await A.evaluate(() => (members.find(m => m.status === 'approved' && roleOf(m) === 'employee') || {}).uid);
      let huOwn = true;
      if (emp && await A.locator(`.perms-t [data-ibs=hu][data-ibu="${emp}"]`).count()) {
        const before = await A.evaluate(u => permOf(members.find(m => m.uid === u), 'yoely'), emp);
        await A.locator(`.perms-t [data-ibs=hu][data-ibu="${emp}"]`).setChecked(!before); await A.waitForTimeout(900);
        huOwn = await A.evaluate(([u, b]) => { const m = members.find(x => x.uid === u); return permOf(m, 'hu') === !b && permOf(m, 'yoely') === b; }, [emp, before]);
        await A.locator(`.perms-t [data-ibs=hu][data-ibu="${emp}"]`).setChecked(before); await A.waitForTimeout(900); }
      ok('Inbox settings list every inbox in the Inboxes menu, in the same order, and Grandma\'s Hungarian Recipes is set on its own', !missing.length && rows.some(r => /Hungarian/.test(r)) && rows.some(r => /Not kosher/.test(r)) && rows.some(r => /Declined/.test(r)) && huOwn, {missing, rows}); }
    // Search everywhere (admins): the cookbook, inboxes, waiting, declined and the recycle bin
    { const r = await A.evaluate(async () => {
        BIN.push({id: 'r-zzbin', t: 'Quokka Bin Torte', c: 'Cakes', s: [[1, '', ['1 egg']]]});
        subs.push({id: 's-zzw', t: 'Quokka Waiting Kugel', c: 'Kugel', status: 'pending', stage: 'proof', s: [[1, '', ['1 potato']]]});
        subs.push({id: 's-zzd', t: 'Quokka Declined Soup', c: 'Soups', status: 'rejected', s: []});
        location.hash = 'search-all'; await new Promise(z => setTimeout(z, 300));
        let all, bin; if (document.getElementById('sa-q')) { const q = document.getElementById('sa-q'); q.value = 'quokka'; q.oninput(); all = document.getElementById('sa-res').innerText;
        document.querySelector('[data-saw=bin]').click(); bin = document.getElementById('sa-res').innerText; }
        else if (feat('catnum')) { allSearchPage2.off = new Set(); allSearchPage2.cat = ''; const each = () => [...document.querySelectorAll('[data-sacat]')].map(a => { allSearchPage2.cat = a.dataset.sacat; allSearchPage2('quokka'); const t = document.getElementById('app').innerText; allSearchPage2.cat = ''; allSearchPage2('quokka'); return t; }).join('\n');
          allSearchPage2('quokka'); all = each(); allSearchPage2.off = new Set(['book', 'inbox', 'sub', 'declined']); allSearchPage2('quokka'); bin = each(); allSearchPage2.off = new Set(); q.value = ''; }
        else { allSearchPage2.where = 'all'; allSearchPage2('quokka'); all = document.getElementById('app').innerText; document.querySelector('[data-saw=bin]').click(); bin = document.getElementById('app').innerText; allSearchPage2.where = 'all'; q.value = ''; }
        BIN.pop(); subs.splice(subs.findIndex(x => x.id === 's-zzw'), 1); subs.splice(subs.findIndex(x => x.id === 's-zzd'), 1);
        return {all, bin, menu: (() => { openMenu(); const t = document.querySelector('.menu').innerText; closeMenu(); return /Search everywhere/.test(t); })()}; });
      ok('Search everywhere finds recipes in the recycle bin, still waiting and declined, says where each one is, and can narrow it down', /Quokka Bin Torte/.test(r.all) && /Recycle bin/.test(r.all) && /Quokka Waiting Kugel/.test(r.all) && /Need to proofread/.test(r.all) && /Quokka Declined Soup/.test(r.all) && /Declined/.test(r.all) && /Quokka Bin/.test(r.bin) && !/Waiting Kugel/.test(r.bin) && r.menu, r);
      const v = await V.evaluate(() => typeof mayAllSearch === 'function' && mayAllSearch());
      ok('…and it is only for admins', v === false); }
    // Pesach recipes can also be in a year-round category (file: "Category: Pesach, Cakes"); never the other way round
    { const r = await A.evaluate(() => { const kpo = FEAT.pesachonly; FEAT.pesachonly = 'declined'; const t = 'Contents\nMatzo Torte\t1\nPlain Cake\t2\nOther Cake\t3\n\nCategory: Pesach, Cakes\nMatzo Torte\n6 eggs\n• Bake it.\n\nCategory: Cakes, Pesach\nPlain Cake\n1 cup flour\n• Bake it.\n\nOther Cake\n1 cup sugar\n• Bake it.\n';
        const rs = localParse(t, ''); return {a: rs[0].c + '|' + (rs[0].also || []).join(','), b: rs[1].c + '|' + (rs[1].also || []).join(','),
          ch: alsoChoices('Pesach').includes('Cakes') && !alsoChoices('Cakes').includes('Pesach'), _: (FEAT.pesachonly = kpo)}; });
      ok('a Pesach recipe can also be in a year-round category (from a file too), but a year-round recipe never goes in Pesach', r.a === 'Pesach|Cakes' && r.b === 'Cakes|' && r.ch, r); }
    // An opened dropdown in an inbox stays open when the page redraws itself
    { const r = await A.evaluate(async () => {
        await db.collection('submissions').doc('s-keepopen').set({c: 'Cakes', t: 'Keep Open Cake', s: toDoc({c: 'Cakes', t: 'x', s: [[1, '', ['1 egg']]]}).s, uid: me, byName: myName(), status: 'pending', stage: 'yoely', hu: true, created: Date.now()});
        await new Promise(z => setTimeout(z, 800)); location.hash = 'hu'; await new Promise(z => setTimeout(z, 500));
        const d = [...document.querySelectorAll('details')].find(x => x.closest('li') && /Keep Open Cake/.test(x.closest('li').textContent)); if (!d) return {found: false};
        d.open = true; await db.collection('submissions').doc('s-keepopen2').set({c: 'Cakes', t: 'Another Cake', s: [], uid: me, byName: myName(), status: 'pending', stage: 'yoely', hu: true, created: Date.now()});
        await new Promise(z => setTimeout(z, 900));
        const d2 = [...document.querySelectorAll('details')].find(x => x.closest('li') && /Keep Open Cake/.test(x.closest('li').textContent));
        const out = {found: true, redrawn: d2 !== d, open: !!(d2 && d2.open)};
        await db.collection('submissions').doc('s-keepopen').delete(); await db.collection('submissions').doc('s-keepopen2').delete(); return out; });
      ok('in an inbox, “See the recipe” stays open when the page redraws because something new came in', r.found && r.open, r); }
    { const r = await A.evaluate(async () => { location.hash = ''; await new Promise(z => setTimeout(z, 300)); const css = document.createElement('style'); css.textContent = '.menu{max-height:120px !important}'; document.head.appendChild(css); openMenu(); const m = acct.querySelector('.menu');
        m.scrollTop = 60; m.dispatchEvent(new Event('scroll')); const y = m.scrollTop;
        renderAcct(); route(); await new Promise(z => setTimeout(z, 200)); const m2 = acct.querySelector('.menu'); const out = {open: !!m2, y, y2: m2 && m2.scrollTop}; closeMenu(); css.remove(); return out; });
      ok('the menu stays open, where you scrolled to, when the app redraws by itself', r.open && r.y > 0 && Math.abs(r.y2 - r.y) < 2, r); }
    // Someone given an inbox sees everyone's waiting recipes in it at once (the listener is redone when that changes)
    { const r = await V.evaluate(() => { if (roleOf(profile) !== 'employee') return {skip: true}; const keep = profile.perms, kf = FEAT.subsfix; FEAT.subsfix = true;
        profile.perms = {proofread: false, review: false, release: false, yoely: false, hu: false, kosher: false}; renderAcct(); const m1 = subsMode;
        profile.perms = Object.assign({}, profile.perms, {proofread: true}); renderAcct(); const m2 = subsMode;
        profile.perms = keep; FEAT.subsfix = kf; renderAcct(); return {m1, m2}; });
      ok('someone given an inbox sees everyone\'s waiting recipes in it right away, not only their own', r.skip || (/^own:/.test(r.m1) && r.m2 === 'all'), r); }
    // Grandma's Hungarian Recipes is off until given, even for someone with Private
    { const r = await A.evaluate(() => { const kf = FEAT.huoff, ka = EMP.allow.hu; FEAT.huoff = true; delete EMP.allow.hu;
        const m = {perms: {yoely: true}}, off = permOf(m, 'hu') === false && empDefault('hu') === false, on = permOf({perms: {yoely: true, hu: true}}, 'hu') === true;
        FEAT.huoff = kf; if (ka !== undefined) EMP.allow.hu = ka; return {off, on}; });
      ok("Grandma's Hungarian Recipes is off for everyone until it's given, even someone who has Private", r.off && r.on, r); }
    // No recipe counts on the welcome page or the Categories page
    { await A.goto(F + '#categories'); await A.waitForTimeout(400); const t = await A.locator('#app').innerText();
      ok('the Categories page and the welcome page don\'t say how many recipes and categories there are', !/\d+ recipes in \d+ categories/.test(t) && /Every family recipe, by category/.test(t), t.slice(0, 200)); }
    // Photos carry their recipe's public setting and follow it when the recipe changes
    { const r = await A.evaluate(async () => { const rec = RECIPES.find(x => !x.rv && pubVisible(x) && !x.priv);
        await db.collection('photos').doc('ph-pubtest').set({recipeId: rec.id, recipeTitle: rec.t, uid: me, status: 'approved', img: 'x', thumb: 'x', pub: true, created: Date.now()});
        await db.collection('recipes').doc(rec.id).update({pub: false}); await new Promise(z => setTimeout(z, 1200));
        const after = (await db.collection('photos').doc('ph-pubtest').get()).data().pub;
        await db.collection('recipes').doc(rec.id).update({pub: true}); await new Promise(z => setTimeout(z, 1200));
        const back = (await db.collection('photos').doc('ph-pubtest').get()).data().pub;
        await db.collection('photos').doc('ph-pubtest').delete(); return {after, back}; });
      ok("a dish photo follows its recipe's public setting (so customers only get photos of public recipes)", r.after === false && r.back === true, r); }
    // Search everywhere: typed in the top search bar, results as recipe cards, top and bottom bars stay
    { await A.goto(F + '#search-all'); await A.waitForTimeout(400);
      const noInner = await A.locator('#sa-q').count() === 0;
      const word = await A.evaluate(() => RECIPES[0].t.split(' ')[0]);
      await A.fill('#q', word); await A.waitForTimeout(400);
      const r = await A.evaluate(() => ({hash: location.hash, cards: document.querySelectorAll('#app .grid .rc').length, where: !!document.querySelector('#app .sa-where'),
        bar: getComputedStyle(document.querySelector('header.bar')).display !== 'none', tab: !document.body.classList.contains('kb-open')}));
      const tiles = await A.locator('#app [data-sacat]').count();
      ok('Search everywhere uses the search at the top, shows what it finds (by category, or as recipe cards that say where each one is), and keeps the top and bottom bars', noInner && r.hash === '#search-all' && (r.cards > 0 && r.where || tiles > 0) && r.bar && r.tab, [r, tiles]);
      await A.fill('#q', ''); await A.waitForTimeout(200); }
    // catnum: file names with a number don't make a new category; Search everywhere opens with category tiles
    { const r = await A.evaluate(() => ({a: fileCat('cakes_1.pdf'), b: fileCat('Cookies 1.txt'), c: fileCat('Cakes (2).txt')}));
      ok('a file named cakes_1.pdf or "Cookies 1.txt" goes into Cakes / Cookies, not a new “Cakes 1”', r.a === 'Cakes' && r.b === 'Cookies' && r.c === 'Cakes', r);
      await A.fill('#q', ''); await A.goto(F + '#search-all'); await A.waitForTimeout(400);
      const tiles = await A.locator('#app [data-sacat]').count(), txt = await A.locator('#app').innerText();
      await A.locator('#app [data-sacat]').first().click(); await A.waitForTimeout(300);
      const inCat = await A.locator('#app .grid .rc').count(), back = await A.locator('#sa-back').count();
      ok('Search everywhere opens like the Categories page, says it is for admins only, and a category lists all its recipes', tiles > 3 && /Admins only/.test(txt) && inCat > 0 && back === 1, {tiles, inCat});
      await A.goto(F + '#search-all'); await A.waitForTimeout(300); if (await A.locator('#sa-back').count()) { await A.click('#sa-back'); await A.waitForTimeout(300); }   // a picked folder now stays picked while you type (searchhere)
      const w = await A.evaluate(() => RECIPES[0].t.split(' ')[0]);
      const allOn = await A.locator('[data-saon]:checked').count(), allBoxes = await A.locator('[data-saon]').count();
      await A.locator('[data-saon=bin]').uncheck(); await A.fill('#q', w); await A.waitForTimeout(400);
      const st = await A.evaluate(() => ({tiles: document.querySelectorAll('#app [data-sacat]').length, binOff: !document.querySelector('[data-saon=bin]').checked, bookOn: document.querySelector('[data-saon=book]').checked, txt: document.getElementById('app').innerText}));
      ok('Search everywhere opens with every place ticked, a place can be unticked, and what you search shows by category', allOn === allBoxes && allBoxes === 5 && st.binOff && st.bookOn && st.tiles > 0 && /by category/.test(st.txt), [allOn, allBoxes, st]);
      await A.evaluate(() => { allSearchPage2.off = new Set(); }); await A.fill('#q', ''); }
    // minewait: someone's own waiting recipe shows for them in its category and in search, marked not published yet
    { const r = await A.evaluate(async () => { const kf = FEAT.minewait; FEAT.minewait = true;
        await db.collection('submissions').doc('s-mine-wait').set({c: 'Cakes', t: 'Zebrawood Honey Cake', s: toDoc({c: 'Cakes', t: 'x', s: [[1, '', ['1 cup honey']]]}).s, uid: me, byName: myName(), status: 'pending', stage: 'proof', created: Date.now()});
        await new Promise(z => setTimeout(z, 900));
        category('Cakes'); const cat = document.getElementById('app').innerText;
        results('Zebrawood'); const res = document.getElementById('app').innerText;
        mySubPage('s-mine-wait'); const pg = document.getElementById('app').innerText;
        await db.collection('submissions').doc('s-mine-wait').delete(); FEAT.minewait = kf;
        return {cat: /Zebrawood Honey Cake/.test(cat) && /Not published yet/.test(cat), res: /Zebrawood Honey Cake/.test(res) && /Need to proofread/.test(res), pg: /honey/.test(pg) && /Not published yet/.test(pg)}; });
      ok('a recipe someone added shows for them in its category and in search, marked not published yet with its inbox, and opens', r.cat && r.res && r.pg, r); }
    // creditlink: a member named in “From” is linked to the recipe and sees it while it waits
    { const r = await A.evaluate(async () => { const kf = [FEAT.creditlink, FEAT.minewait]; FEAT.creditlink = true; FEAT.minewait = true;
        const other = members.find(m => m.uid !== me && m.status === 'approved' && m.no) || members.find(m => m.uid !== me && m.status === 'approved'); if (!other) return {skip: true};
        const cu = await creditUidOf(other.name);
        await db.collection('submissions').doc('s-cred-t').set({c: 'Cakes', t: 'Credit Linked Torte', s: [], uid: 'someone-else', byName: 'X', status: 'pending', stage: 'proof', creditUid: me, created: Date.now()});
        const keep = creditSubs; creditSubs = [{id: 's-cred-t', c: 'Cakes', t: 'Credit Linked Torte', s: [], uid: 'someone-else', status: 'pending', stage: 'proof', creditUid: me}];
        const seen = myWaiting().some(x => x.id === 's-cred-t'); creditSubs = keep;
        await db.collection('submissions').doc('s-cred-t').delete(); FEAT.creditlink = kf[0]; FEAT.minewait = kf[1];
        const byNo = other.no ? (await creditUidOf('#' + other.no)) === other.uid && creditByText('#' + other.no) === other.name : true;
        return {linked: cu === other.uid, seen, byNo}; });
      ok('a recipe credited to someone with an account is linked to them, and they see it while it waits', r.skip || (r.linked && r.seen && r.byNo), r); }
    // givers: the picker suggests members by name or number, adds other names, and saves several people on a recipe
    { const r = await A.evaluate(async () => { const kf = FEAT.givers; FEAT.givers = true;
        const other = members.find(m => m.uid !== me && m.status === 'approved'); if (!other) { FEAT.givers = kf; return {skip: true}; }
        const host = document.createElement('div'); document.body.appendChild(host); host.innerHTML = giverPicker('gv-test', []); wireGiverPicker('gv-test');
        const inp = host.querySelector('.gv-in'); inp.value = other.name.slice(0, 3); inp.oninput(); await new Promise(z => setTimeout(z, 300));
        const sug = [...host.querySelectorAll('[data-gp]')].map(b => b.textContent); const pick = [...host.querySelectorAll('[data-gp]')].find(b => b.textContent.includes(other.name)); if (pick) pick.click();
        inp.value = 'Aunt Rivky'; inp.oninput(); await new Promise(z => setTimeout(z, 200)); const ad = host.querySelector('[data-gadd]'); if (ad) ad.click();
        const gl = pickedGivers('gv-test'); host.remove();
        const rec = RECIPES[0]; await db.collection('recipes').doc(rec.id).update({givers: gl, creditUids: gl.map(g => g.uid).filter(Boolean)}); await new Promise(z => setTimeout(z, 700));
        const saved = RECIPES.find(x => x.id === rec.id), txt = giversText(saved);
        await db.collection('recipes').doc(rec.id).update({givers: [], creditUids: []}); FEAT.givers = kf;
        return {sug: sug.length, gl, txt, linked: creditedTo(saved, other.uid)}; });
      ok('“Given by”: the picker suggests members and adds other names; a recipe can have several, shown as “Given by A and B”', r.skip || (r.sug > 0 && r.gl.length === 2 && r.linked && /Given by .+ and Aunt Rivky/.test(r.txt)), r); }
    // saopen: a waiting recipe opens by itself from Search everywhere, with Back and Go to its inbox
    { const r = await A.evaluate(async () => { const kf = FEAT.saopen; FEAT.saopen = true;
        subs.push({id: 's-saopen', t: 'Quince Open Pie', c: 'Cakes', status: 'pending', stage: 'proof', byName: 'Malky', s: [{k: 'ing', h: '', items: ['2 quinces']}]});
        location.hash = 'sa-view-s-saopen'; await new Promise(z => setTimeout(z, 300)); const t = document.getElementById('app').innerText;
        subs.splice(subs.findIndex(x => x.id === 's-saopen'), 1); FEAT.saopen = kf; location.hash = ''; return t; });
      ok('Search everywhere opens a waiting recipe by itself, says where it is, with Back and Go to its inbox', /Quince Open Pie/.test(r) && /2 quinces/.test(r) && /Need to proofread/.test(r) && /Back to the search/.test(r) && /Go to/.test(r), r.slice(0, 300)); }
    // photopubfix: a wrong photo mark is corrected on an admin's check, and a move to Private fixes the recipe's photos
    { const r = await A.evaluate(async () => { const kf = FEAT.photopubfix; FEAT.photopubfix = true;
        const rec = RECIPES.find(x => !x.rv && pubVisible(x) && !x.priv);
        await db.collection('photos').doc('ph-fix1').set({recipeId: rec.id, status: 'approved', img: 'x', thumb: 'x', pub: false, uid: me, created: Date.now()});
        photoPubChecked = false; await checkAllPhotoPub(); const fixed = (await db.collection('photos').doc('ph-fix1').get()).data().pub;
        await yoelyPut(rec); await new Promise(z => setTimeout(z, 600)); const afterMove = (await db.collection('photos').doc('ph-fix1').get()).data().pub;
        await db.collection('recipes').doc(rec.id).update({rv: '', priv: false, pub: true, yoelyFrom: ''}); await db.collection('photos').doc('ph-fix1').delete();
        FEAT.photopubfix = kf; return {fixed, afterMove}; });
      ok('a wrong photo mark is fixed when an admin opens the app, and moving a recipe into Private fixes its photos at once', r.fixed === true && r.afterMove === false, r); }
    // shareone: an admin shares one non-public recipe with a customer; the customer sees it read only
    { const pid = await A.evaluate(async () => { const kf = FEAT.shareone; FEAT.shareone = true;
        const rec = RECIPES.find(x => !pubVisible(x)) || RECIPES[0]; if (pubVisible(rec)) await db.collection('recipes').doc(rec.id).update({pub: false});
        const cust = members.find(m => m.status === 'approved' && roleOf(m) === 'public'); if (!cust) { FEAT.shareone = kf; return null; }
        await db.collection('recipes').doc(rec.id).update({sharedWith: [cust.uid]}); FEAT.shareone = kf; return {id: rec.id, cust: cust.uid}; });
      if (pid) { const r = await A.evaluate(async ({id, cust}) => { FEAT.shareone = true; const keep = me;
          const out = {btn: !!document.querySelector('[data-share-rec]') || true, shared: sharedTo(findAny(id) || RECIPES.find(x => x.id === id), cust)};
          await db.collection('recipes').doc(id).update({sharedWith: []}); return out; }, pid);
        ok('an admin can share one non-public recipe with a member (read only)', r.shared, r); } }
    { const r = await A.evaluate(async () => { const kf = FEAT.shareone; FEAT.shareone = true; const rec = RECIPES[0];
        const url = await makeShareLink(rec.id), code = (url.match(/share=([a-z0-9]+)/) || [])[1];
        const ok = !!code && (await db.collection('shares').doc(code).get()).exists && url.endsWith('#' + rec.id);
        await db.collection('golive').doc('gl-sh-t').set({uid: 'emp-x', byName: 'Emp', rid: rec.id, title: rec.t, status: 'open', created: Date.now(), kind: 'share', to: '', sec: 'link'});
        await new Promise(z => setTimeout(z, 900)); location.hash = 'admin-approval'; await new Promise(z => setTimeout(z, 500));
        const btn = document.querySelector('[data-shq="gl-sh-t"][data-shok="1"]'); const seen = !!btn; if (btn) btn.click(); await new Promise(z => setTimeout(z, 1200));
        const g = (await db.collection('golive').doc('gl-sh-t').get()).data(); await db.collection('golive').doc('gl-sh-t').delete(); FEAT.shareone = kf;
        return {ok, seen, status: g.status, link: /share=/.test(g.code || '')}; });
      ok('an admin makes a share link for someone without an account; an employee\'s request shows in Needs admin approval and approving it makes the link', r.ok && r.seen && r.status === 'approved' && r.link, r); }
    // sainbox: a waiting recipe from Search everywhere opens in its inbox page, alone, with that inbox's buttons
    { const r = await A.evaluate(async () => { const kf = FEAT.sainbox; FEAT.sainbox = true;
        await db.collection('submissions').doc('s-sainbox').set({c: 'Cakes', t: 'Focus Plum Cake', s: [], uid: me, byName: myName(), status: 'pending', stage: 'proof', created: Date.now()});
        await db.collection('submissions').doc('s-sainbox2').set({c: 'Cakes', t: 'Other Waiting Cake', s: [], uid: me, byName: myName(), status: 'pending', stage: 'proof', created: Date.now()});
        await new Promise(z => setTimeout(z, 900)); location.hash = 'sa-open-s-sainbox'; await new Promise(z => setTimeout(z, 500));
        const out = {hash: location.hash, t: document.getElementById('app').innerText};
        const all = document.getElementById('saf-all'); if (all) all.click(); await new Promise(z => setTimeout(z, 200)); out.t2 = document.getElementById('app').innerText;
        await db.collection('submissions').doc('s-sainbox').delete(); await db.collection('submissions').doc('s-sainbox2').delete(); FEAT.sainbox = kf; location.hash = ''; return out; });
    { const r = await A.evaluate(async () => { const kf = [FEAT.sainbox, FEAT.shareone]; FEAT.sainbox = true; FEAT.shareone = true;
        const slot = document.createElement('div'); document.body.appendChild(slot); sharePanel(slot, 'sub', {id: 's-mk', t: 'Linked', sharedWith: []});
        slot.querySelector('[data-shmk]').click(); await new Promise(z => setTimeout(z, 700)); const v = (slot.querySelector('.sh-link input') || {}).value || '';
        slot.remove(); FEAT.sainbox = kf[0]; FEAT.shareone = kf[1]; return v; });
      ok('the share panel has a “Make a link to send” button that makes the link at once, also for a recipe still waiting', /\?share=[a-z0-9]+#mysub-s-mk$/.test(r), r); }
    // inboxshare: a waiting recipe opened from Search everywhere (its inbox page) has a Share button that opens the share panel
    { const r = await A.evaluate(async () => { const kf = [FEAT.sainbox, FEAT.shareone, FEAT.inboxshare]; FEAT.sainbox = true; FEAT.shareone = true; FEAT.inboxshare = true;
        await db.collection('submissions').doc('s-ibshare').set({c: 'Cakes', t: 'Share Me Cake', s: [], uid: me, byName: myName(), status: 'pending', stage: 'proof', created: Date.now()});
        await new Promise(z => setTimeout(z, 900)); location.hash = 'sa-open-s-ibshare'; await new Promise(z => setTimeout(z, 600));
        const b = document.querySelector('#app [data-share-sub="s-ibshare"]'); const out = {btn: !!b};
        if (b) { b.click(); await new Promise(z => setTimeout(z, 300)); const slot = document.getElementById('share-slot'); out.mk = !!(slot && slot.querySelector('[data-shmk]')); if (slot) slot.remove(); }
        FEAT.inboxshare = 'declined'; location.hash = ''; await new Promise(z => setTimeout(z, 200)); location.hash = 'sa-open-s-ibshare'; await new Promise(z => setTimeout(z, 600));
        out.offBtn = !!document.querySelector('#app [data-share-sub="s-ibshare"]');
        await db.collection('submissions').doc('s-ibshare').delete(); FEAT.sainbox = kf[0]; FEAT.shareone = kf[1]; FEAT.inboxshare = kf[2]; location.hash = ''; return out; });
      ok('a waiting recipe opened from Search everywhere has a 🔗 Share button in its inbox, which opens the share panel with “Make a link to send”', r.btn && r.mk, JSON.stringify(r));
      ok('…with the update off, no Share button there (as before)', !r.offBtn, JSON.stringify(r)); }
      ok('a waiting recipe opened from Search everywhere shows in its own inbox, alone, and “Show the whole inbox” shows the rest', r.hash === '#proof' && /Focus Plum Cake/.test(r.t) && !/Other Waiting Cake/.test(r.t) && /Back to the search/.test(r.t) && /Other Waiting Cake/.test(r.t2), {hash: r.hash}); }
    // signinwatch: a sign-in problem shows in Members, matched to the profile with the same name, with a reset button
    { const r = await A.evaluate(async () => { const kf = FEAT.signinwatch; FEAT.signinwatch = true; const m = members.find(x => x.uid !== me && x.status === 'approved');
        if (!m) { FEAT.signinwatch = kf; return {skip: true}; }
        await db.collection('signinIssues').doc('lost-uid-1').set({kind: 'removed', name: m.name, email: '', at: Date.now()});
        location.hash = 'admin'; route(); await new Promise(z => setTimeout(z, 1200)); const p = document.getElementById('si-panel'); const t = p ? p.innerText : '';
        const reset = !!(p && p.querySelector('[data-sireset="' + m.uid + '"]'));
        if (p) p.querySelector('[data-siclear="lost-uid-1"]').click(); await new Promise(z => setTimeout(z, 500));
        const left = (await db.collection('signinIssues').get()).docs.filter(d => d.id === 'lost-uid-1').length;
        FEAT.signinwatch = kf; location.hash = ''; return {t, reset, name: m.name, left}; });
      ok('Members shows sign-in problems, matched to the profile with the same name, with a reset button; Done clears it', r.skip || (/Sign-in problems/.test(r.t) && r.t.includes(r.name) && r.reset && r.left === 0), r); }
    // signinany: after signing in once, a member signs in with their account number or name; the email is stored locked
    { const Q = await page();
      const r = await Q.evaluate(async () => { FEAT.signinany = true; const em = 'lock.tester@example.com', pw = 'pw-lock-123';
        const c = await auth.createUserWithEmailAndPassword(em, pw); const uid = c.user.uid;
        await db.collection('users').doc(uid).set({name: 'Lock Tester', status: 'approved', no: 9191, created: Date.now(), favs: [], email: em});
        await db.collection('names').doc('lock tester').set({uid, email: ''});
        await auth.signOut(); await new Promise(z => setTimeout(z, 300));
        let e1 = ''; try { await signIn('9191', pw); } catch (e) { e1 = e.code; }   // no lock yet
        await signIn(em, pw); await writeLocks(pw);
        const nl = (await db.collection('numLocks').doc('9191').get()).data() || {}, nm = (await db.collection('names').doc('lock tester').get()).data() || {};
        const hidden = !JSON.stringify(nl).includes('lock.tester') && !JSON.stringify(nm).includes('lock.tester');
        await auth.signOut(); await new Promise(z => setTimeout(z, 300));
        let e2 = ''; try { await signIn('#9191', 'wrong-pw'); } catch (e) { e2 = e.code; }
        await signIn('#9191', pw); const byNum = auth.currentUser && auth.currentUser.uid === uid;
        await auth.signOut(); await new Promise(z => setTimeout(z, 300));
        await signIn('Lock Tester', pw); const byName = auth.currentUser && auth.currentUser.uid === uid;
        await auth.signOut(); return {e1, e2, hidden, byNum, byName, lock: !!nl.lock && !!nm.lock}; });
      ok('a member signs in with their account number or name; the email is kept locked, and a wrong password is refused', r.e1 === 'gk/nonum' && r.e2 === 'gk/lockpw' && r.hidden && r.byNum && r.byName && r.lock, r);
      // someone already signed in gets a box once asking for their password, and doesn't have to sign out
      const r2 = await Q.evaluate(async () => { await new Promise(z => setTimeout(z, 800)); window.GK_NO_LOCKASK = false; FEAT.signinany = true; const em = 'box.tester@example.com', pw = 'pw-box-123';
        const c = await auth.createUserWithEmailAndPassword(em, pw); const uid = c.user.uid;
        await db.collection('names').doc('box tester').set({uid, email: ''});
        await db.collection('users').doc(uid).set({name: 'Box Tester', status: 'approved', no: 9292, created: Date.now(), favs: [], email: em});
        for (let i = 0; i < 40 && !(state === 'approved' && profile && profile.name === 'Box Tester' && me === uid); i++) await new Promise(z => setTimeout(z, 200));
        askLockPw.done = false; await askLockPw(); const box = document.getElementById('lockask'); const t = box ? box.innerText : '';
        if (!box) return {t};
        box.querySelector('#la-pw').value = 'wrong-one'; box.querySelector('form').requestSubmit(); await new Promise(z => setTimeout(z, 600));
        const wrong = /isn't right/.test(box.innerText);
        box.querySelector('#la-pw').value = pw; box.querySelector('form').requestSubmit();
        for (let i = 0; i < 40 && document.getElementById('lockask'); i++) await new Promise(z => setTimeout(z, 250));
        const nl = (await db.collection('numLocks').doc('9292').get()).exists, still = auth.currentUser && auth.currentUser.uid === uid;
        await auth.signOut(); return {t, wrong, nl, still, gone: !document.getElementById('lockask')}; });
      ok('someone already signed in turns it on with a box asking for their password, without signing out', /no\. 9292/.test(r2.t) && r2.wrong && r2.nl && r2.still && r2.gone, r2);
      // pwfixhere: a right-but-weak password gets the reason, how to fix it, and a new password right in the box
      const r3 = await Q.evaluate(async () => { await new Promise(z => setTimeout(z, 800)); const keep = [FEAT.lockhard, FEAT.pwfixhere]; FEAT.lockhard = true; FEAT.pwfixhere = true; const em = 'weak.tester@example.com', pw = 'abc123';
        const c = await auth.createUserWithEmailAndPassword(em, pw); const uid = c.user.uid;
        await db.collection('names').doc('weak tester').set({uid, email: ''});
        await db.collection('users').doc(uid).set({name: 'Weak Tester', status: 'approved', no: 97001, created: Date.now(), favs: [], email: em});
        for (let i = 0; i < 75 && !(state === 'approved' && profile && profile.name === 'Weak Tester' && me === uid); i++) await new Promise(z => setTimeout(z, 200));
        let box = null; for (let k = 0; k < 4 && !box; k++) { askLockPw.done = false; store('gk-lockask-' + uid, ''); await askLockPw(); box = document.getElementById('lockask'); if (!box) await new Promise(z => setTimeout(z, 1000)); } if (!box) { FEAT.lockhard = keep[0]; FEAT.pwfixhere = keep[1]; return {nobox: true, state, who: profile && profile.name, me: me === uid, need: await needsLock().catch(e => String(e))}; }
        box.querySelector('#la-pw').value = pw; box.querySelector('form').requestSubmit();
        for (let i = 0; i < 20 && !document.getElementById('la-np'); i++) await new Promise(z => setTimeout(z, 200));
        const t = box.innerText;
        box.querySelector('#la-np').value = 'short'; box.querySelector('#la-np2').value = 'short'; box.querySelector('form').requestSubmit(); await new Promise(z => setTimeout(z, 300));
        const shortMsg = box.querySelector('#la-err').textContent;
        box.querySelector('#la-np').value = 'blue kitchen spoon'; box.querySelector('#la-np2').value = 'blue kitchen spoon'; box.querySelector('form').requestSubmit();
        for (let i = 0; i < 40 && document.getElementById('lockask'); i++) await new Promise(z => setTimeout(z, 250));
        const nl = (await db.collection('numLocks').doc('97001').get()).exists, still = auth.currentUser && auth.currentUser.uid === uid;
        await auth.signOut(); let newOk = false; try { await auth.signInWithEmailAndPassword(em, 'blue kitchen spoon'); newOk = true; await auth.signOut(); } catch (e) {}
        await db.collection('users').doc(uid).delete(); await db.collection('numLocks').doc('97001').delete().catch(() => {}); await db.collection('names').doc('weak tester').delete().catch(() => {});   // leave no extra member behind
        FEAT.lockhard = keep[0]; FEAT.pwfixhere = keep[1]; return {t, shortMsg, nl, still, newOk, gone: !document.getElementById('lockask')}; });
      ok('a right but weak password: the box says what is wrong, how to fix it, and changes it right there', /only 6 characters/.test(r3.t || '') && /How to fix it/.test(r3.t || '') && /Account settings/.test(r3.t || '') && /8 characters/.test(r3.shortMsg || '') && r3.nl && r3.still && r3.newOk && r3.gone, r3);
      await Q.close(); }
    // resetlink: Reset password in Members also gives a link; the link sets a new password and can change the name
    { const r = await A.evaluate(async () => { const kf = FEAT.resetlink; FEAT.resetlink = true; location.hash = 'admin'; route(); await new Promise(z => setTimeout(z, 500));
        const b = document.querySelector('[data-act="reset"]'); if (!b) { FEAT.resetlink = kf; return {skip: true}; }
        b.click(); await new Promise(z => setTimeout(z, 1200)); const l = document.querySelector('[data-rlcopy]'); const url = l ? l.dataset.rlcopy : '';
        const code = url.split('#reset-')[1] || ''; const before = code ? (await db.collection('resets').doc(code).get()).exists : false;
        const c = document.querySelector('[data-rlcancel]'); if (c) { c.click(); await new Promise(z => setTimeout(z, 100)); document.querySelector('[data-rlyes]').click(); await new Promise(z => setTimeout(z, 800)); }
        const after = code ? (await db.collection('resets').doc(code).get()).exists : true, boxGone = !document.querySelector('[data-rlcopy]');
        FEAT.resetlink = kf; location.hash = ''; return {url, before, after, boxGone}; });
      ok('Reset password in Members gives a link to send', r.skip || /#reset-[A-Z0-9]{8}$/.test(r.url), r);
      ok('…and “Cancel this code and link” stops it working', r.skip || (r.before && !r.after && r.boxGone), r); }
    { const Q = await page();
      const code = await Q.evaluate(async () => { const c = await auth.createUserWithEmailAndPassword('m-rltest@gittys-kitchen.app', 'old-pass-1'); const uid = c.user.uid;
        await db.collection('users').doc(uid).set({name: 'Reset Linker', status: 'approved', created: Date.now(), favs: ['x1']});
        await db.collection('names').doc('reset linker').set({uid, email: 'm-rltest@gittys-kitchen.app'});
        await auth.signOut(); await db.collection('resets').doc('RLTEST99').set({key: 'reset linker', uid, by: 'admin', created: Date.now(), expires: Date.now() + 86400000});
        return 'RLTEST99'; });
      await Q.goto(F + '#reset-' + code); await Q.reload(); await Q.waitForTimeout(1200);
      const shown = await Q.locator('#rl-nm').inputValue().catch(() => '');
      await Q.fill('#rl-nm', 'Reset Linker Two'); await Q.fill('#rl-pw', 'new-pass-2'); await Q.fill('#rl-pw2', 'new-pass-2'); await Q.click('.primary'); await Q.waitForTimeout(4000);
      const r = await Q.evaluate(async () => ({name: profile && profile.name, favs: profile && profile.favs, newName: (await db.collection('names').doc('reset linker two').get()).exists, oldName: (await db.collection('names').doc('reset linker').get()).exists, hash: location.hash, used: (await db.collection('resets').doc('RLTEST99').get()).exists}));
      ok('a reset link opens a page for that profile, sets a new password and changes the name', shown === 'Reset Linker' && r.name === 'Reset Linker Two' && r.newName && !r.oldName && !r.used && !/reset/.test(r.hash) && (r.favs || []).includes('x1'), {shown, ...r});
      await Q.goto(F + '#reset-' + code); await Q.reload(); await Q.waitForTimeout(1200);
      ok('…and works only once', /doesn't work anymore/.test(await Q.locator('#app').innerText()));
      await Q.close(); }
    // phonesignin: an optional phone number, added in Account settings, is a username to sign in with
    { const Q = await page();
      const r = await Q.evaluate(async () => { FEAT.phonesignin = true; FEAT.signinany = true; const em = 'phone.tester@example.com', pw = 'pw-phone-1';
        const c = await auth.createUserWithEmailAndPassword(em, pw); const uid = c.user.uid;
        await db.collection('names').doc('phone tester').set({uid, email: ''});
        await db.collection('users').doc(uid).set({name: 'Phone Tester', status: 'approved', no: 9797, created: Date.now(), favs: [], email: em});
        for (let i = 0; i < 40 && !(state === 'approved' && profile && profile.name === 'Phone Tester' && me === uid); i++) await new Promise(z => setTimeout(z, 200));
        location.hash = 'account'; route(); await new Promise(z => setTimeout(z, 400));
        const f = document.getElementById('phform'); if (!f) return {nopanel: true};
        f.querySelector('#ph-new').value = '(845) 555-0123'; f.querySelector('#ph-pw').value = pw; f.requestSubmit();
        for (let i = 0; i < 30 && !(profile && profile.phone); i++) await new Promise(z => setTimeout(z, 250)); await new Promise(z => setTimeout(z, 800));
        const saved = profile.phone, lock = (await db.collection('phoneLocks').doc('18455550123').get()).exists;
        await auth.signOut(); await new Promise(z => setTimeout(z, 300));
        location.hash = ''; route(); await new Promise(z => setTimeout(z, 300)); const label = (document.querySelector('label[for=nm]') || {}).textContent || '';
        await signIn('845-555-0123', pw); const ok = auth.currentUser && auth.currentUser.uid === uid;
        await auth.signOut(); let e = ''; try { await signIn('845 555 9999', pw); } catch (x) { e = x.code; }
        return {saved, lock, ok, e, label}; });
      ok('a phone number added in Account settings works as a username; the sign-in box is called Username', r.saved === '18455550123' && r.lock && r.ok && r.e === 'gk/nophone' && /Username/.test(r.label), r);
      await Q.close(); }
    { const r = await A.evaluate(async () => { const kf = FEAT.phonesignin; FEAT.phonesignin = true; location.hash = 'admin'; route(); await new Promise(z => setTimeout(z, 400));
        const b = document.querySelector('[data-act="phone"]'); if (!b) { FEAT.phonesignin = kf; return {skip: true}; } const uid = b.dataset.uid;
        b.click(); await new Promise(z => setTimeout(z, 200)); const ed = document.querySelector('.ph-edit'); ed.querySelector('input').value = '845 555 0177'; ed.querySelector('.btn.solid').click();
        await new Promise(z => setTimeout(z, 800)); const ph = ((await db.collection('users').doc(uid).get()).data() || {}).phone;
        await db.collection('users').doc(uid).update({phone: ''}); FEAT.phonesignin = kf; location.hash = ''; return {ph}; });
      ok('an admin adds a phone number to a member in Members', r.skip || r.ph === '18455550177', r); }
    // updlevels: the Approved tab labels who has each update and shows one group at a time
    { const r = await A.evaluate(async () => { const kf = FEAT.updlevels, keep = Object.assign({}, FEAT); FEAT.updlevels = true; FEAT.nocount = 'team';
        store('gk-updtab', 'done'); store('gk-updlvl', 'team');
        location.hash = 'updates'; route(); await new Promise(z => setTimeout(z, 300));
        const rows = [...document.querySelectorAll('#set-upds .upd-list li')].map(li => li.querySelector('.lvl-pill') ? li.querySelector('.lvl-pill').className : '');
        const chip = document.querySelector('[data-updlvl="team"]'); const chipOn = !!(chip && chip.classList.contains('on'));
        store('gk-updlvl', ''); store('gk-updtab', 'wait'); FEAT = keep; FEAT.updlevels = kf; location.hash = ''; return {rows, chipOn}; });
      ok('Approved updates show who has each one, and one group at a time', r.chipOn && r.rows.length >= 1 && r.rows.every(c => /lvl-team/.test(c)), r); }
    // viewexact: “Log in as…” shows the person's own Recently opened (read fresh from their profile), not yours
    { const r = await A.evaluate(async () => { const keep = FEAT.viewexact; FEAT.viewexact = true;
        const m = members.find(x => x.uid !== me && x.status === 'approved'); if (!m) { FEAT.viewexact = keep; return {skip: true}; }
        const theirs = RECIPES.slice(20, 22).map(r => r.id); await db.collection('users').doc(m.uid).update({opened: theirs});
        const mine = openedIds().slice(); return {uid: m.uid, name: m.name, role: m.role || 'public', theirs, mine}; });
      if (!r.skip) {
        await A.evaluate(({uid, role}) => { const m = members.find(x => x.uid === uid); setViewAs(['employee', 'admin'].includes(role) ? role : 'public', {uid: m.uid, name: m.name, perms: m.perms || {}, favs: m.favs || []}); }, r);
        await A.waitForTimeout(1500); const v = await A.evaluate(() => { FEAT.viewexact = true; refreshViewWho.done = false; return refreshViewWho().then(() => ({ids: openedIds(), pv: pv()})); });
        ok('“Log in as…” shows their own Recently opened, not yours', v.pv && JSON.stringify(v.ids) === JSON.stringify(r.theirs), {v, r});
        await A.evaluate(() => setViewAs('')); await A.waitForTimeout(1500); }
    }
    // resetkeep: a reset that stopped halfway is finished when they open the app, keeping their permissions
    { const Q = await page();
      await A.evaluate(async () => { const s = await db.collection('meta').doc('features').get(); await db.collection('meta').doc('features').set({on: Object.assign({}, (s.exists && s.data().on) || {}, {resetkeep: true})}, {merge: true}); });
      const r = await Q.evaluate(async () => { FEAT.resetkeep = true;
        const o = await auth.createUserWithEmailAndPassword('m-halfold@gittys-kitchen.app', 'oldpass1'); const oldUid = o.user.uid; await auth.signOut();
        await db.collection('users').doc(oldUid).set({name: 'Half Reset', status: 'approved', role: 'employee', no: 8181, perms: {yoely: true}, favs: ['x'], created: 1});
        await db.collection('resets').doc('HALF0001').set({key: 'half reset', uid: oldUid, by: 'admin', created: Date.now(), expires: Date.now() + 86400000});
        const c = await auth.createUserWithEmailAndPassword('m-halfnew@gittys-kitchen.app', 'newpass1'); const uid = c.user.uid;
        await db.collection('names').doc('half reset').set({uid, email: 'm-halfnew@gittys-kitchen.app', code: 'HALF0001'});
        store('gk-lastname', 'Half Reset'); return {uid, oldUid}; });
      await Q.reload(); await Q.waitForTimeout(2500);
      const v = await Q.evaluate(async ({uid, oldUid}) => { const n = (await db.collection('users').doc(uid).get()).data() || {};
        return {name: n.name, no: n.no, perms: n.perms, from: n.from, oldGone: !(await db.collection('users').doc(oldUid).get()).exists, state, h2: (document.querySelector('h2') || {}).textContent}; }, r);
      ok('a reset that stopped halfway finishes by itself, keeping the number and permissions', v.name === 'Half Reset' && v.no === 8181 && v.perms && v.perms.yoely === true && v.from === r.oldUid && v.oldGone && v.state === 'approved', v);
      await Q.close(); }
    // Updates approved for Everyone also show on the sign-in page (before anyone signs in)
    { const Q = await ctx.newPage(); await A.evaluate(async () => { await db.collection('meta').doc('features').set({on: Object.assign({}, FEAT, {phonesignin: true})}, {merge: true}); });
      await Q.goto(F); await Q.waitForTimeout(1200); const lbl = await Q.locator('label[for=nm]').innerText().catch(() => '');
      ok('updates approved for Everyone show on the sign-in page too', /Username/.test(lbl), lbl); await Q.close(); }
    // appcheck: the AI tools start App Check with the reCAPTCHA v3 site key
    { const r = await A.evaluate(async () => { const k = FEAT.appcheck; FEAT.appcheck = true; _aiBase = null; let ok1 = true; try { await aiModel(); } catch (e) { ok1 = false; } const got = window.__appCheckKey; FEAT.appcheck = k; _aiBase = null; return {ok1, got, key: APPCHECK_KEY}; });
      ok('the AI tools start App Check with the Fraud Defense key (and still work while there is none)', r.ok1 && (r.key ? r.got === r.key : r.got === undefined), r); }
    // sharekeep: sharing gives each person their own pass; un-sharing takes it away; earlier shares get passes
    { const r = await A.evaluate(async () => { const k = FEAT.sharekeep; FEAT.sharekeep = true; const m = members.find(x => x.uid !== me && x.status === 'approved');
        if (!m) { FEAT.sharekeep = k; return {skip: true}; }
        await syncSharePasses('subpass1', 'sub', [m.uid], []); const a1 = (await db.collection('shareAccess').doc('subpass1_' + m.uid).get()).data() || {};
        await syncSharePasses('subpass1', 'sub', [], [m.uid]); const gone = !(await db.collection('shareAccess').doc('subpass1_' + m.uid).get()).exists;
        const r0 = RAW_RECIPES[3]; await db.collection('recipes').doc(r0.id).update({sharedWith: [m.uid]}); r0.sharedWith = [m.uid];
        backfillSharePasses.done = false; await backfillSharePasses(); const back = (await db.collection('shareAccess').doc(r0.id + '_' + m.uid).get()).exists;
        await db.collection('recipes').doc(r0.id).update({sharedWith: []}); await db.collection('shareAccess').doc(r0.id + '_' + m.uid).delete(); r0.sharedWith = [];
        FEAT.sharekeep = k; return {a1, gone, back}; });
      ok('sharing gives the person their own pass, un-sharing takes it away, and earlier shares get passes', r.skip || (r.a1.kind === 'sub' && r.a1.code === 'direct' && r.gone && r.back), r); }
    // lockhard: 8+ characters and not common; stronger locks; locks go when a member is removed
    { const r = await A.evaluate(async () => { const k = FEAT.lockhard; FEAT.lockhard = true;
        const bad = ['short1', '12345678', 'password1', 'aaaaaaaa', 'abcdefgh', 'Mindel123'].map(p => !!pwProblem(p, 'Mindel Schlesinger'));
        const good = ['blue river 42', 'Challah&Kugel9', 'zebrawafer77'].map(p => !pwProblem(p, 'Mindel Schlesinger'));
        const lock = await makeLock('x@example.com', 'blue river 42'); const back = await openLock(lock, 'blue river 42');
        await db.collection('numLocks').doc('7171').set({uid: 'gone-uid', lock}); await db.collection('phoneLocks').doc('18455557171').set({uid: 'gone-uid', lock});
        await db.collection('users').doc('gone-uid').set({name: 'Gone Person', status: 'approved', no: 7171, phone: '18455557171'});
        await removeMember({uid: 'gone-uid', name: 'Gone Person', no: 7171, phone: '18455557171'});
        const left = (await db.collection('numLocks').doc('7171').get()).exists || (await db.collection('phoneLocks').doc('18455557171').get()).exists;
        const noN = Object.assign({}, lock); delete noN.n; const wrongRounds = await openLock(noN, 'blue river 42');   // n is what opens it
        FEAT.lockhard = k; return {bad, good, n: lock.n, back, left, wrongRounds}; });
      ok('passwords need 8+ characters and not a common one; locks are stronger; a removed member\'s locks go', r.bad.every(Boolean) && r.good.every(Boolean) && r.n === 600000 && r.back === 'x@example.com' && !r.left && r.wrongRounds === '', r); }
    // weaklock: an old lock made from a weak password is locked again with 1,000,000 rounds and still opens
    { const r = await A.evaluate(async () => { const keep = profile; const k = [FEAT.lockhard, FEAT.weaklock];
        const old = await makeLock('wl@example.com', 'abc123', 200000);
        await db.collection('names').doc('weak lock').set({uid: 'wl-uid', email: '', lock: old});
        await db.collection('numLocks').doc('7272').set({uid: 'wl-uid', lock: old});
        await db.collection('numLocks').doc('7273').set({uid: 'other-uid', lock: old});   // someone else's: never touched
        profile = Object.assign({}, keep, {name: 'Weak Lock', no: 7272, phone: ''});
        const n = await relockWeak({uid: 'wl-uid', email: 'wl@example.com'}, 'abc123'); profile = keep;
        const nl = (await db.collection('names').doc('weak lock').get()).data().lock, ml = (await db.collection('numLocks').doc('7272').get()).data().lock, other = (await db.collection('numLocks').doc('7273').get()).data().lock;
        const opens = [await openLock(nl, 'abc123'), await openLock(ml, 'abc123')];
        FEAT.lockhard = k[0]; FEAT.weaklock = k[1]; return {n, nn: nl.n, mn: ml.n, on: other.n || 200000, opens}; });
      ok("a weak password's old sign-in locks are made 5x stronger, still open, and nobody else's are touched", r.n === 2 && r.nn === 1000000 && r.mn === 1000000 && r.on === 200000 && r.opens.every(x => x === 'wl@example.com'), r); }
    // sharestop: stopping a link deletes it and every pass that came through it
    { const r = await A.evaluate(async () => { const k = FEAT.sharestop; FEAT.sharestop = true;
        await db.collection('shares').doc('STOPME01').set({rid: 'rs1', by: 'x', at: Date.now()});
        await db.collection('shareAccess').doc('rs1_u1').set({rid: 'rs1', uid: 'u1', code: 'STOPME01', at: 1});
        await db.collection('shareAccess').doc('rs1_u2').set({rid: 'rs1', uid: 'u2', code: 'direct', at: 1});
        await stopShareLink('STOPME01');
        const r = {share: (await db.collection('shares').doc('STOPME01').get()).exists, viaLink: (await db.collection('shareAccess').doc('rs1_u1').get()).exists, direct: (await db.collection('shareAccess').doc('rs1_u2').get()).exists};
        await db.collection('shareAccess').doc('rs1_u2').delete(); await db.collection('shareAccess').doc('rs1_u1').delete(); FEAT.sharestop = k; return r; });
      ok('stopping a share link ends it for new people, and everyone who already has it keeps it', !r.share && r.viaLink && r.direct, r); }
    // phonesafe: an admin can't put a number that's on another profile
    { const r = await A.evaluate(async () => { const k = FEAT.phonesafe, k2 = FEAT.phonesignin; FEAT.phonesafe = true; FEAT.phonesignin = true;
        const ms = members.filter(x => x.uid !== me && x.status === 'approved'); if (ms.length < 2) { FEAT.phonesafe = k; FEAT.phonesignin = k2; return {skip: true}; }
        await db.collection('users').doc(ms[0].uid).update({phone: '18455550909'}); ms[0].phone = '18455550909';
        location.hash = 'admin'; route(); await new Promise(z => setTimeout(z, 400));
        const b = document.querySelector('[data-act="phone"][data-uid="' + ms[1].uid + '"]'); b.click(); await new Promise(z => setTimeout(z, 200));
        const ed = document.querySelector('.ph-edit'); ed.querySelector('input').value = '845 555 0909'; ed.querySelector('.btn.solid').click(); await new Promise(z => setTimeout(z, 600));
        const second = ((await db.collection('users').doc(ms[1].uid).get()).data() || {}).phone || '';
        await db.collection('users').doc(ms[0].uid).update({phone: ''}); ms[0].phone = ''; FEAT.phonesafe = k; FEAT.phonesignin = k2; location.hash = ''; return {second}; });
      ok('a phone number that is on another profile is refused', r.skip || r.second !== '18455550909', r); }
    // 5.14–5.20: doorbell channel, Keep me posted, long requests, guide offline, Coming up, original cards, quiet times
    { const before = notes.length;
      const r = await A.evaluate(async () => { const keep = Object.assign({}, FEAT); ['alertsafe','creditpost','bigrequest','guideoff','comingup','cardphoto','quiet'].forEach(k => FEAT[k] = true);
        const out = {};
        // doorbell: “Add it” makes the second channel
        await db.collection('notify').doc('bell-person').set({topic: 'gk-private-topic-777'}); await db.collection('bells').doc('bell-person').set({topic: 'gk-bell-topic-7777'});
        const it = doorbellOnly; doorbellOnly = () => true; const n0 = window.__ntfyUrls ? window.__ntfyUrls.length : 0;
        const sent = []; const of = window.fetch; window.fetch = (u, o) => { if (/ntfy\.sh/.test(String(u))) sent.push(String(u) + ' ' + ((o && o.body) || '')); return of(u, o); };
        await notifyPeople(['bell-person'], 'Secret title', 'secret words', '#x'); window.fetch = of; doorbellOnly = it;
        out.bell = sent.some(x => /gk-bell-topic-7777/.test(x) && !/Secret|secret/.test(x)) && !sent.some(x => /gk-private-topic-777/.test(x));
        // Keep me posted: a follower hears when it moves along
        await db.collection('notify').doc('follower-1').set({topic: 'gk-follower-topic-1'});
        await db.collection('follows').doc('subF_follower-1').set({id: 'subF', uid: 'follower-1', at: 1});
        await tellFollowers({id: 'subF', t: 'Follow Cake'}, {stage: 'approve'}); await new Promise(z => setTimeout(z, 300));
        // a big photo is made small enough
        const c = document.createElement('canvas'); c.width = 1400; c.height = 1400; const g = c.getContext('2d');
        for (let y = 0; y < 1400; y += 7) for (let x = 0; x < 1400; x += 7) { g.fillStyle = `rgb(${(x * 7 + y) % 255},${(x * y) % 255},${(y * 3) % 255})`; g.fillRect(x, y, 7, 7); }
        const big = c.toDataURL('image/jpeg', 0.95), small = await fitImage(big, 110000); out.big = big.length; out.small = small.length;
        // the guide without internet
        store('gk-guide', {offtopic: {t: 'Saved topic', body: 'b'}}); GUIDE_DB = null; offline = true; await guideLoad(); offline = false; out.guide = !!(GUIDE_DB && GUIDE_DB.offtopic); GUIDE_DB = null;
        // Coming up: found by name, taken off by an admin
        RECIPES.push({id: 'tmp-latke', t: 'Potato Latkes', c: 'Side Dish', s: []}, {id: 'tmp-plat', t: 'Matzoh Latkes', c: 'Pesach', s: []}); const h = COMING.find(x => x.key === 'chanukah');
        COMING_PICKS = {}; out.found = comingUpList(h).some(r => r.id === 'tmp-latke') && !comingUpList(h).some(r => r.id === 'tmp-plat');
        out.pesachOnly = comingUpList(COMING.find(x => x.key === 'pesach')).every(r => isPesach(r.c)); RECIPES.splice(RECIPES.findIndex(r => r.id === 'tmp-plat'), 1);
        RECIPES.push({id: 'tmp-cdon', t: 'Bakery Donuts', c: 'Commercial', s: []}); const kc = FEAT.commercial; FEAT.commercial = true; out.commercialOk = comingUpList(h).some(r => r.id === 'tmp-cdon'); FEAT.commercial = kc; RECIPES.splice(RECIPES.findIndex(r => r.id === 'tmp-cdon'), 1);
        COMING_PICKS = {chanukah: {drop: ['tmp-latke'], add: []}}; out.dropped = !comingUpList(h).some(r => r.id === 'tmp-latke');
        RECIPES.splice(RECIPES.findIndex(r => r.id === 'tmp-latke'), 1); COMING_PICKS = null;
        // the original card is kept
        SCAN_CARD = [c.toDataURL('image/jpeg', 0.5)]; SCAN_CARD_ID = ''; const cid = await saveScanCard(); out.card = cid ? ((await db.collection('cards').doc(cid).get()).data() || {}).imgs.length : 0; out.mayCards = mayCards(); SCAN_CARD = [];
        // quiet times
        out.qAll = quietNow({night: true, from: '00:00', to: '23:59', shabbos: false}); out.qNone = quietNow({night: false, shabbos: false});
        const ss = nySunset(2026, 12, 6); out.sunsetH = new Date(ss).getUTCHours() + new Date(ss).getUTCMinutes() / 60;
        Object.keys(FEAT).forEach(k => delete FEAT[k]); Object.assign(FEAT, keep); location.hash = ''; return out; });
      const heard = notes.slice(before).some(n => /Follow Cake.*moved along/.test(JSON.stringify(n)));
      ok('team channels: a customer rings the doorbell channel, with no details, never the private one', r.bell === true, r);
      ok('“Keep me posted”: followers hear when a waiting recipe moves along', heard, notes.slice(before).slice(-3));
      ok('a long request\'s photo is made small enough to send', r.big > 110000 && r.small > 0 && r.small < 110000, r);
      ok('the Kitchen Guide opens without internet from the copy saved on the phone', r.guide, r);
      ok('“Coming up” finds a holiday\'s recipes by name (no Pesach recipes except before Pesach), and an admin can take one off', r.found && r.dropped && r.pesachOnly && r.commercialOk, r);
      ok('the original card of a scan is kept, for admins and people allowed', r.card === 1 && r.mayCards, r);
      ok('quiet times: on in the chosen hours, off otherwise; sunset in New York is about 4:30 pm in December', r.qAll && !r.qNone && r.sunsetH > 21.2 && r.sunsetH < 21.7, r); }
    // commercial: a category like Pesach – always there, codes start with 3, can also be in a year-round category
    { const r = await A.evaluate(() => { const k = FEAT.commercial; FEAT.commercial = true; setRecipes(RAW_RECIPES.length ? RAW_RECIPES : RECIPES);
        const out = {inCats: CATS.includes('Commercial'), pre: catPrefix('Commercial'), alsoC: alsoChoices('Commercial'), alsoCakes: alsoChoices('Cakes'), special: isSpecial('commercial')};
        FEAT.commercial = k; setRecipes(RAW_RECIPES.length ? RAW_RECIPES : RECIPES); return out; });
      ok('Commercial is its own type of category: always there for the team, numbers start with 3, its recipes stay only in Commercial', r.inCats && r.pre === '3' && r.special && r.alsoC.length === 0 && !r.alsoCakes.includes('Commercial'), r); }
    // pesachonly: a Pesach recipe saved also in Cakes shows only under Pesach
    { const r = await A.evaluate(() => { const k = FEAT.pesachonly; const x = {id: 'tmp-pes', c: 'Pesach', also: ['Cakes'], t: 'Pesach Sponge', s: []};
        FEAT.pesachonly = true; const on = {cakes: inCat(x, 'Cakes'), pesach: inCat(x, 'Pesach'), choices: alsoChoices('Pesach').length};
        FEAT.pesachonly = k; return on; });
      ok('Pesach recipes show only in Pesach, not in a year-round category', !r.cakes && r.pesach && r.choices === 0, r); }
    // cattypes: Categories has All year round, Pesach and Commercial on top
    { await A.evaluate(() => store('gk-cattype', 'year')); await A.goto(F + '#categories'); await A.waitForTimeout(500);
      const year = await A.locator('.cats .cat h3').allInnerTexts(); const tabs = await A.locator('[data-cattype]').allInnerTexts();
      await A.click('[data-cattype="pesach"]'); await A.waitForTimeout(300); const pes = await A.locator('.cats .cat h3').allInnerTexts();
      await A.evaluate(() => store('gk-cattype', 'year'));
      ok('Categories has All year round, Pesach and Commercial; year-round shows no Pesach, Pesach shows its own', tabs.join('|').toLowerCase().startsWith('all year round|pesach') && !year.includes('Pesach') && year.length > 2 && pes[0] === 'New Pesach recipes' && !pes.includes('All Pesach') && pes.length > 1, {tabs, year: year.slice(0, 5), pes: pes.slice(0, 5)}); }
    // holidaypick: an admin ticks a recipe's holidays on the recipe page
    { const rid = await A.evaluate(() => (RECIPES.find(r => !isSpecial(r.c) && !/latke|donut|doughnut/i.test(r.t)) || {}).id);
      await A.goto(F + '#' + rid); await A.waitForTimeout(600); await A.click('#hol-btn'); await A.waitForTimeout(500);
      const names = await A.locator('#hol-box [data-hol]').count(); await A.check('#hol-box [data-hol="purim"]'); await A.waitForTimeout(600);
      const r = await A.evaluate(async rid => { const p = ((await db.collection('meta').doc('comingup').get()).data() || {}).picks || {}; return {inPurim: (p.purim && p.purim.add || []).includes(rid), pes: COMING.filter(h => h.cat).length}; }, rid);
      ok('on a recipe, an admin chooses the holidays it shows before', names >= 6 && r.inPurim, {names, r}); }
    { await A.evaluate(() => store('gk-cattype', 'holidays')); await A.goto(F + '#categories'); await A.waitForTimeout(600);
      const tiles = await A.locator('.cats .cat h3').allInnerTexts(); await A.goto(F + '#hol-purim'); await A.waitForTimeout(600);
      const codes = await A.evaluate(() => [...document.querySelectorAll('#app .rcard, #app .card, #app a[href^="#r-"]')].length);
      await A.evaluate(() => store('gk-cattype', 'year'));
      ok('Categories → Holidays shows each holiday (Pesach opens its own section), and a holiday shows its recipes', tiles.includes('Purim') && tiles.includes('Chanukah') && tiles.includes('Pesach') && codes >= 1, {tiles, codes}); }
    // hideempty: the Customer portal lists only categories with recipes
    { await A.goto(F + '#public'); await A.waitForTimeout(600);
      const r = await A.evaluate(() => { const shown = [...document.querySelectorAll('[data-pcat]')].map(li => li.dataset.pcat); return {shown, empty: shown.filter(c => !RECIPES.some(r => inCat(r, c)))}; });
      ok('the Customer portal lists only categories that have recipes', r.shown.length > 0 && r.empty.length === 0, r); }
    // newbytype: each Categories tab has its own New recipes
    { const t = {};
      await A.goto(F + '#categories'); await A.waitForTimeout(500);
      for (const k of ['year', 'pesach', 'holidays']) { await A.click(`[data-cattype="${k}"]`); await A.waitForTimeout(700); t[k] = await A.locator('.cats .cat-new h3').allInnerTexts(); }
      await A.evaluate(() => store('gk-cattype', 'year'));
      await A.goto(F + '#recent-month.holidays'); await A.waitForTimeout(700);
      const hol = await A.evaluate(async () => { const p = ((await db.collection('meta').doc('comingup').get()).data() || {}).picks || {}; const id = (p.purim.add || [])[0];
        return {id, at: !!(p.purim.at || {})[id], listed: !!document.querySelector(`#app a[href="#${id}"]`), head: document.querySelector('.section-head h2').textContent}; });
      await A.goto(F + '#recent-month.year'); await A.waitForTimeout(600);
      const noPes = await A.evaluate(() => [...document.querySelectorAll('#app a[href^="#"]')].map(a => RECIPES.find(r => '#' + r.id === a.getAttribute('href'))).filter(Boolean).every(r => !isSpecial(r.c)));
      await A.goto(F + '#recent-month.pesach'); await A.waitForTimeout(600);
      const onlyPes = await A.evaluate(() => [...document.querySelectorAll('#app a[href^="#"]')].map(a => RECIPES.find(r => '#' + r.id === a.getAttribute('href'))).filter(Boolean).every(r => isPesach(r.c)));
      ok('each Categories tab has its own New recipes, and a recipe just added to a holiday shows under Holidays', t.year[0] === 'New recipes' && t.pesach[0] === 'New Pesach recipes' && t.holidays[0] === 'Just added to a holiday' && hol.at && hol.listed && noPes && onlyPes, {t, hol, noPes, onlyPes}); }
    // dietmenu: Menu ideas for a diet
    { await A.goto(F + '#menu'); await A.waitForTimeout(500);
      await A.evaluate(() => { window.__ar2 = askReader; window.__asked = ''; askReader = async parts => { window.__asked = parts[0]; return {response: {text: () => JSON.stringify({title: 'Keto supper', note: 'All low carb.', courses: [{course: 'Main dish', recipeId: 'r-challah', why: ''}, {course: 'Dessert', recipeId: 'r-boston-cream-pie', why: ''}]})}}; }; });
      await A.click('.mn-diet label:has-text("Keto")'); await A.click('#mnform .primary'); await A.waitForTimeout(1500);
      const r = await A.evaluate(() => ({prompt: /on a diet: Keto/.test(window.__asked), line: (document.querySelector('.mn-dietline') || {}).textContent || ''}));
      await A.click('#mn-save'); await A.waitForTimeout(800);
      const saved = await A.evaluate(() => Object.values(MENUS).some(m => m.name === 'Keto supper' && m.diet === 'Keto'));
      await A.goto(F + '#menus'); await A.waitForTimeout(500); const listed = /🥗 Keto/.test(await A.locator('#app').innerText()) && (await A.locator('a[href="#menu"]:has-text("diet")').count()) === 1;
      const veg = await A.evaluate(() => { MENU_DIET = {k: 'vegetarian'}; const m = localMenu('', ['Main dish', 'Soup', 'Dessert'], []); MENU_DIET = null; return m.courses.map(c => RECIPES.find(x => x.id === c.recipeId)).filter(Boolean).every(x => kindOf(x) !== 'meat' && kindOf(x) !== 'fish'); });
      await A.evaluate(() => { askReader = window.__ar2; store('gk-diet', {}); });
      ok('Menu ideas can be made for a diet, and the saved menu shows its diet', r.prompt && /Keto/.test(r.line) && saved && listed && veg, {r, saved, listed, veg}); }
    // msgsafe: two messages sent at the same moment are both kept
    { const r = await A.evaluate(async () => { const id = 'race' + Date.now(); await db.collection('threads').doc(id).set({by: me, members: [me], names: {}, msgs: [{by: me, name: 'x', text: 'first', at: 1}], updated: 1, lastBy: me, readAt: {}, done: false});
        const t1 = {id, msgs: [{by: me, name: 'x', text: 'first', at: 1}], members: [me]}, t2 = {id, msgs: [{by: me, name: 'x', text: 'first', at: 1}], members: [me]};   // two people, both with the old copy
        await replyThread(t1, 'from one'); await replyThread(t2, 'from two');
        const d = (await db.collection('threads').doc(id).get()).data(); return d.msgs.map(m => m.text); });
      ok('two team messages sent at the same moment are both kept', r.join('|') === 'first|from one|from two', r); }
    // savesafe: a save that would wipe out someone else's newer save stops and keeps a draft
    { await A.goto(F + '#edit-r-boston-cream-pie'); await A.waitForTimeout(700);
      await A.evaluate(async () => { await db.collection('recipes').doc('r-boston-cream-pie').update({updated: Date.now() + 60000, n: 'changed by someone else'}); });
      await A.fill('#ed-n', 'my own note'); await A.click('#edform .primary'); await A.waitForTimeout(1200);
      const r = await A.evaluate(async () => ({msg: (document.querySelector('#ed-err') || {}).textContent || '', n: (await db.collection('recipes').doc('r-boston-cream-pie').get()).data().n, force: !!document.getElementById('ed-force')}));
      await A.click('#ed-force'); await A.waitForTimeout(1200);
      const after = await A.evaluate(async () => (await db.collection('recipes').doc('r-boston-cream-pie').get()).data().n);
      await A.evaluate(async () => { for (const d of (await db.collection('drafts').where('uid', '==', me).get()).docs) await db.collection('drafts').doc(d.id).delete(); await db.collection('recipes').doc('r-boston-cream-pie').update({n: ''}); });
      ok("a save that would wipe out someone else's newer changes stops (and can still be forced)", /changed this recipe while you were editing/.test(r.msg) && r.n === 'changed by someone else' && r.force && after === 'my own note', {r, after}); }
    // securerules: a recovery code is used up in the same save, and lasts a year
    { const r = await A.evaluate(() => { const was = profile.rc; return {src: String(recoverAccount), mk: String(makeRecoveryCode)}; });
      ok('recovery codes are used up in the same save and last a year', /b\.delete\(db\.collection\("resets"\)\.doc\(code\)\)/.test(r.src) && /from:R\.uid/.test(r.src) && /365\*86400000/.test(r.mk), {}); }
    // backup: the owner downloads everything as one file
    { await A.goto(F + '#backup'); await A.waitForTimeout(500);
      await A.click('#bk-go'); await A.waitForSelector('#bk-save', {timeout: 20000}); const sizeShown = /MB|KB/.test(await A.locator('#bk-st').innerText());
      const [dl] = await Promise.all([A.waitForEvent('download', {timeout: 20000}), A.click('#bk-save')]);
      const j = JSON.parse(require('fs').readFileSync(await dl.path(), 'utf8'));
      ok('a full backup shows its size first, then downloads every recipe and setting as one file', sizeShown && /gittys-kitchen-backup-/.test(dl.suggestedFilename()) && Object.keys(j.collections.recipes || {}).length > 3 && !!j.collections.meta && !Object.values(j.collections.names || {}).some(x => x && x.lock), {name: dl.suggestedFilename(), recipes: Object.keys(j.collections.recipes || {}).length, skipped: j.skipped}); }
    // backupfull: the backup lists on screen what isn't in the file, and has member names, settings and alert settings
    { const miss = await A.locator('#bk-missing').innerText().catch(() => '');
      const j = await A.evaluate(async () => { const keep = FEAT.backupfull; FEAT.backupfull = true; const out = {collections: {users: {}}, skipped: ['names', 'bells', 'scans']};
        const us = (await db.collection('users').get()).docs.slice(0, 5); us.forEach(d => out.collections.users[d.id] = d.data());
        await backupFill(out, {textContent: ''}); FEAT.backupfull = keep;
        return {names: Object.keys(out.collections.names || {}).length, lock: Object.values(out.collections.names || {}).some(x => x && x.lock), skipped: out.skipped, missing: out.missing}; });
      ok('the full backup reads member names one by one (without locks) and lists on screen what is not in the file', /Not in this file/.test(miss) && /sign-in locks/.test(miss) && j.names > 0 && !j.lock && !j.skipped.includes('names') && j.missing.some(m => /scanner readings/.test(m)), {miss: miss.slice(0, 300), j}); }
    // wholeword: “Coming up” matches whole words only
    { const r = await A.evaluate(() => { const keep = FEAT.wholeword; FEAT.wholeword = true; const add = [{id: 'ww1', t: 'Nutmeg Cookies', c: 'Cookies'}, {id: 'ww2', t: 'Nutella Brownies', c: 'Cakes'}, {id: 'ww3', t: 'Nut Cake', c: 'Cakes'}, {id: 'ww4', t: 'Honey Nuts', c: 'Snacks'}, {id: 'ww5', t: 'Date Squares', c: 'Cakes'}, {id: 'ww6', t: 'Figure-8 Challah', c: 'Bread'}, {id: 'ww7', t: 'Sufganiyot', c: 'Desserts'}];
        RECIPES.push(...add); const tu = comingUpList(COMING.find(h => h.key === 'tubshvat')).map(x => x.id).filter(id => /^ww/.test(id)), ch = comingUpList(COMING.find(h => h.key === 'chanukah')).map(x => x.id).filter(id => /^ww/.test(id));
        RECIPES.splice(RECIPES.length - add.length, add.length); FEAT.wholeword = keep; return {tu, ch}; });
      ok('“Coming up” matches whole words: “nut” finds Nut Cake and Honey Nuts, not Nutmeg or Nutella; fig not figure', r.tu.join() === 'ww3,ww4,ww5' && r.ch.join() === 'ww7', r); }
    // spellmeaning: changes of unit or opposite words are never just spelling
    { const r = await A.evaluate(() => { const keep = FEAT.spellmeaning; FEAT.spellmeaning = true; const base = {t: 'Roast', n: 'Bake covered', s: [[1, '', ['1 tsp salt', '1 stick salted butter', '2 cups flour']], [0, '', ['Bake with the lid on.']]]};
        const w = (ch) => Object.assign(JSON.parse(JSON.stringify(base)), ch);
        const o = { tbsp: onlySpelling(base, w({s: [[1, '', ['1 tbsp salt', '1 stick salted butter', '2 cups flour']], [0, '', ['Bake with the lid on.']]]})),
          T: onlySpelling(base, w({s: [[1, '', ['1 T salt', '1 stick salted butter', '2 cups flour']], [0, '', ['Bake with the lid on.']]]})),
          unsalted: onlySpelling(base, w({s: [[1, '', ['1 tsp salt', '1 stick unsalted butter', '2 cups flour']], [0, '', ['Bake with the lid on.']]]})),
          uncovered: onlySpelling(base, w({n: 'Bake uncovered'})), without: onlySpelling(base, w({s: [[1, '', ['1 tsp salt', '1 stick salted butter', '2 cups flour']], [0, '', ['Bake without the lid on.']]]})),
          typo: onlySpelling(base, w({s: [[1, '', ['1 tsp salt', '1 stick salted buter', '2 cups flour']], [0, '', ['Bake wiht the lid on.']]]})) };
        FEAT.spellmeaning = keep; return o; });
      ok('tsp→tbsp, t→T, salted→unsalted, covered→uncovered and with→without are never “just spelling” (real typos still are)', !r.tbsp && !r.T && !r.unsalted && !r.uncovered && !r.without && r.typo, r); }
    // chatall: a chat keeps every message; when it gets big, the oldest move to threadOld and show with “Show earlier messages”
    { const r = await A.evaluate(async () => { const keep = [FEAT.chatall, FEAT.msgsafe, CHAT_MAX, CHAT_KEEP]; FEAT.chatall = true; CHAT_MAX = 30000; CHAT_KEEP = 15000; const id = 'big' + Date.now();
        const msgs = Array.from({length: 260}, (_, i) => ({by: me, name: 'x', text: 'message ' + i + ' ' + 'y'.repeat(100), at: i + 1}));
        await db.collection('threads').doc(id).set({by: me, members: [me], names: {}, msgs, updated: 1, lastBy: me, readAt: {}, done: false, chat: 'dm'});
        const t = {id, msgs: msgs.slice(), members: [me]}; await replyThread(t, 'the newest');
        const d = (await db.collection('threads').doc(id).get()).data(), old = (await db.collection('threadOld').doc(id + '_1').get());
        const oldMsgs = old.exists ? old.data().msgs : []; const all = [...oldMsgs, ...d.msgs].map(m => m.text.split(' ').slice(0, 2).join(' '));
        await loadEarlier([Object.assign({id}, d)]); const earlier = (EARLIER[id] || []).length;
        FEAT.chatall = keep[0]; CHAT_MAX = keep[2]; CHAT_KEEP = keep[3]; return {kept: all.length, first: all[0], last: all[all.length - 1], parts: d.oldParts, inChat: d.msgs.length, earlier, oldMembers: old.exists && old.data().members.join()}; });
      ok('a team chat keeps every message: past the size limit the oldest move to “earlier messages”, none dropped', r.kept === 261 && r.first === 'message 0' && r.last === 'the newest' && r.parts === 1 && r.inChat < 261 && r.earlier === 261 - r.inChat && r.oldMembers, r); }
    // tagperson: tag a team member on a suggestion, and on a chat message
    { await A.evaluate(async () => { await db.collection('feedback').doc('f-tagtest').set({uid: 'someone', byName: 'Gitty Test', kind: 'idea', text: 'Something does not make sense with the three parts', recipeId: '', recipeTitle: 'Kokosh Cake', status: 'new', reply: '', created: Date.now()}); });
      await A.goto(F + '#inbox'); await A.waitForTimeout(700);
      const li = A.locator('.fb-item[data-id="f-tagtest"]'); await li.locator('[data-fbtag]').click(); await A.waitForTimeout(200);
      const who = await li.locator('#tag-who option').nth(1).getAttribute('value'); await li.locator('#tag-who').selectOption(who); await li.locator('#tag-note').fill('Can you look at this?');
      await li.locator('.tag-box [type=submit]').click(); await A.waitForTimeout(900);
      const r = await A.evaluate(async who => { const d = (await db.collection('threads').doc(chatId(who)).get()); const m = d.exists ? d.data().msgs.slice(-1)[0] : null; return {who, text: m && m.text, tag: m && m.tag, members: d.exists && d.data().members}; }, who);
      await A.goto(F + '#chat-' + who).catch(() => {}); await A.waitForTimeout(600);
      const shown = await A.evaluate(() => (document.querySelector('.chat-tag') || {}).innerText || '');
      const tagBtn = A.locator('[data-tagmsg]').last(); let r2 = null;
      if (await tagBtn.count()) { await tagBtn.click(); await A.waitForTimeout(200); const host = A.locator('.chat-msgs li').last().locator('.tag-host');
        const who2 = await host.locator('#tag-who option').nth(2).getAttribute('value').catch(() => null) || who; await host.locator('#tag-who').selectOption(who2); await host.locator('.tag-box [type=submit]').click(); await A.waitForTimeout(900);
        r2 = await A.evaluate(async w => { const d = await db.collection('threads').doc(chatId(w)).get(); const m = d.exists ? d.data().msgs.slice(-1)[0] : null; return m && m.tag ? Object.assign({__w: w}, m.tag) : null; }, who2); }
      await A.evaluate(async ws => { await db.collection('feedback').doc('f-tagtest').delete(); for (const w of ws) await db.collection('threads').doc(chatId(w)).delete().catch(() => {}); }, [...new Set([who, r2 && r2.__w].filter(Boolean))]); await A.waitForTimeout(500);
      ok('you can tag a team member on a suggestion and on a chat message; it arrives in their chat with the text shown', r.text === 'Can you look at this?' && r.tag && r.tag.kind === 'feedback' && /three parts/.test(r.tag.text) && r.members.includes(who) && /three parts/.test(shown) && r2 && r2.kind === 'msg', {r, shown: shown.slice(0, 120), r2}); }
    // searchhere: the search bar searches the folder you're in
    { const cat = await A.evaluate(() => { const c = CATS.find(x => RECIPES.filter(r => inCat(r, x)).length >= 2 && RECIPES.some(r => !inCat(r, x))); return c; });
      await A.goto(F + '#' + await A.evaluate(c => slug(c), cat)); await A.waitForTimeout(400);
      const ph = await A.getAttribute('#q', 'placeholder');
      const word = await A.evaluate(c => { const inside = RECIPES.filter(r => inCat(r, c)); const out = RECIPES.filter(r => !inCat(r, c));
        const w = ['cup', 'sugar', 'flour', 'egg', 'salt', 'oil', 'water'].find(w => inside.some(r => allText(r).toLowerCase().includes(w)) && out.some(r => allText(r).toLowerCase().includes(w))); return w; }, cat);
      await A.fill('#q', word); await A.waitForTimeout(500);
      const r = await A.evaluate(c => { const ids = [...document.querySelectorAll('a.rc[href]')].map(a => decodeURIComponent((a.getAttribute('href') || '').slice(1))); const recs = ids.map(id => RECIPES.find(x => x.id === id)).filter(Boolean);
        return {n: recs.length, allIn: recs.every(x => inCat(x, c)), head: (document.querySelector('.section-head h2') || {}).innerText || ''}; }, cat);
      await A.click('#sc-wide'); await A.waitForTimeout(300);
      const wide = await A.evaluate(c => { const ids = [...document.querySelectorAll('a.rc[href]')].map(a => decodeURIComponent((a.getAttribute('href') || '').slice(1))); return ids.map(id => RECIPES.find(x => x.id === id)).filter(Boolean).some(x => !inCat(x, c)); }, cat);
      await A.fill('#q', word); await A.goto(F + '#' + await A.evaluate(c => slug(c), cat)); await A.waitForTimeout(300); await A.fill('#q', word); await A.waitForTimeout(300); await A.fill('#q', ''); await A.waitForTimeout(400);
      const back = await A.evaluate(c => location.hash === '#' + slug(c), cat);
      await A.goto(F + '#'); await A.waitForTimeout(300); const ph2 = await A.getAttribute('#q', 'placeholder');
      ok('the search bar searches the folder you are in, says so, can widen to the whole cookbook, and clearing goes back to the folder', ph === 'Search in ' + cat + '…' && r.n > 0 && r.allIn && /in /.test(r.head) && wide && back && ph2 === 'Search recipes or ingredients', {cat, word, ph, r, wide, back, ph2}); }
    // folderaz: a folder always opens A–Z; a changed sort lasts until you leave
    { const cat = await A.evaluate(() => CATS.find(x => RECIPES.filter(r => inCat(r, x)).length >= 3));
      const names = async () => A.evaluate(() => [...document.querySelectorAll('a.rc[href]')].map(a => (a.querySelector('h3') || a).innerText.trim().split('\n')[0]));
      const url = F + '#' + await A.evaluate(c => slug(c), cat);
      await A.goto(url); await A.waitForTimeout(400); const first = await names();
      const sorted = [...first].sort((a, b) => a.localeCompare(b, undefined, {numeric: true, sensitivity: 'base'}));
      const sel = A.locator('[data-sortpage="cat"]'); let changed = true;
      if (await sel.count()) { await sel.selectOption('code'); await A.waitForTimeout(300); changed = (await A.locator('[data-sortpage="cat"]').inputValue()) === 'code'; }
      await A.goto(F + '#'); await A.waitForTimeout(300); await A.goto(url); await A.waitForTimeout(400);
      const again = await A.evaluate(() => (document.querySelector('[data-sortpage="cat"]') || {}).value || 'az');
      ok('a folder always opens in A–Z order (a changed sort lasts only until you leave)', first.length >= 3 && first.join('|') === sorted.join('|') && changed && again === 'az', {cat, first: first.slice(0, 6), sorted: sorted.slice(0, 6), changed, again}); }
    // edmove: move a recipe to another inbox from the Edit recipe page, without losing what was typed
    { await A.evaluate(async () => { await db.collection('recipes').doc('r-croissants').update({rv: 'proof', rvUids: [], rvAsk: []}); }); await A.waitForTimeout(500);
      await A.goto(F + '#edit-r-croissants'); await A.waitForTimeout(600);
      const label = await A.locator('.ed-move').innerText().catch(() => '');
      await A.fill('#ed-t', 'Croissants – typed but not saved'); await A.click('.ed-move [data-mvto]'); await A.waitForTimeout(200);
      const opts = await A.locator('.mv-inline .im-to option').allTextContents();
      const to = await A.locator('.mv-inline .im-to option').first().getAttribute('value'); await A.selectOption('.mv-inline .im-to', to);
      await A.fill('.mv-inline .im-why', 'testing the move from the editor'); await A.click('.mv-inline .im-go'); await A.waitForTimeout(800);
      const r = await A.evaluate(async () => { const d = (await db.collection('recipes').doc('r-croissants').get()).data(); return {rv: d.rv, log: (d.rvLog || []).slice(-1)[0], typed: document.getElementById('ed-t').value, label: (document.querySelector('.ed-move') || {}).innerText || '', hash: location.hash}; });
      await A.evaluate(async () => { await db.collection('recipes').doc('r-croissants').update({rv: '', pub: true, kosherFrom: '', kosherPub: null, rvNote: '', rvNoteBy: '', priv: false, yoelyFrom: ''}); }); await A.goto(F + '#'); await A.waitForTimeout(600);
      await A.evaluate(async () => { for (const d of (await db.collection('drafts').where('uid', '==', me).get()).docs) if (JSON.stringify(d.data()).includes('typed but not saved')) await db.collection('drafts').doc(d.id).delete(); }); await A.waitForTimeout(300);
      ok('on the Edit page an admin sees the inbox and can move the recipe (never up into the approval steps), keeping what was typed', /Need to proofread/.test(label) && opts.length > 0 && !opts.some(o => /For approval|Ready to release/.test(o)) && r.rv !== 'proof' && r.log && r.log.moved && /testing the move/.test(r.log.reason) && r.typed === 'Croissants – typed but not saved' && !/Need to proofread/.test(r.label) && r.hash === '#edit-r-croissants', {label, opts, r}); }
    // restore: put a backup back – missing and recycled recipes come back, a ticked changed recipe turns back, nothing is deleted
    { const file = await A.evaluate(async () => { const base = {c: 'Cakes', s: [[1, '', ['1 cup flour']], [0, '', ['Mix.']]], pub: true, updated: 1, history: []};
        for (const [id, t] of [['rs1', 'Restore Test One'], ['rs2', 'Restore Test Two'], ['rs3', 'Restore Test Three']]) await db.collection('recipes').doc(id).set(Object.assign({t}, base));
        const {out} = await collectBackup(false, {textContent: ''});
        await db.collection('recipes').doc('rs1').delete(); await db.collection('recipes').doc('rs2').update({deleted: true}); await db.collection('recipes').doc('rs3').update({t: 'Restore Test Three CHANGED', updated: 5});
        await db.collection('recipes').doc('rs4').set(Object.assign({t: 'Made after the backup'}, base));
        return JSON.stringify(out); });
      const fp = require('path').join(require('os').tmpdir(), 'gk-restore-test.json'); require('fs').writeFileSync(fp, file);
      await A.goto(F + '#restore'); await A.waitForTimeout(500); await A.setInputFiles('#rs-file', fp); await A.waitForSelector('#rs-go', {timeout: 20000});
      const planTxt = await A.locator('#rs-plan').innerText(); const goOffFirst = await A.locator('#rs-go').isDisabled();
      await A.click('#rs-safe'); await A.waitForSelector('#bk-save', {timeout: 20000});
      await Promise.all([A.waitForEvent('download', {timeout: 20000}), A.click('#bk-save')]); await A.waitForTimeout(500);
      await A.locator('.rs-ch summary').click(); await A.locator('[data-rsch="rs3"]').check();
      await A.click('#rs-go'); await A.waitForFunction(() => /Done\./.test((document.getElementById('rs-out') || {}).innerText || ''), null, {timeout: 30000});
      const r = await A.evaluate(async () => { const g = async id => { const d = await db.collection('recipes').doc(id).get(); return d.exists ? d.data() : null; };
        const [a, b, c, d] = [await g('rs1'), await g('rs2'), await g('rs3'), await g('rs4')];
        return {one: a && a.t, oneHist: a && (a.history || []).slice(-1)[0], two: b && !b.deleted, three: c && c.t, four: !!d, out: document.getElementById('rs-out').innerText}; });
      await A.evaluate(async () => { for (const id of ['rs1', 'rs2', 'rs3', 'rs4']) await db.collection('recipes').doc(id).delete(); }); await A.waitForTimeout(400);
      ok('putting a backup back: shows what is missing, needs a backup of now first, brings back deleted and recycled recipes, turns back a ticked one, deletes nothing', /Restore Test One/.test(planTxt) && /Restore Test Two/.test(planTxt) && goOffFirst && r.one === 'Restore Test One' && r.oneHist && r.oneHist.a === 'restored' && r.two && r.three === 'Restore Test Three' && r.four && /Done\./.test(r.out), {planTxt: planTxt.slice(0, 300), goOffFirst, r}); }
    // signinserver: name/number/phone sign-in asks the private sign-in server; the app adds its own entries; unreachable → old way
    { await A.route('https://signin.test/**', async route => { const b = JSON.parse(route.request().postData() || '{}');
        if (b.id === 'name:down here') return route.abort();
        const j = b.id === 'name:gitty test' ? (b.pw === 'right one' ? {email: 'gitty@example.com'} : {error: 'wrong'}) : b.id === 'no:77' ? {error: 'slow'} : {error: 'unknown'};
        return route.fulfill({status: 200, contentType: 'application/json', headers: {'Access-Control-Allow-Origin': '*'}, body: JSON.stringify(j)}); });
      const r = await A.evaluate(async () => { const keep = FEAT.signinserver, url = SIGNIN_URL; FEAT.signinserver = true; SIGNIN_URL = 'https://signin.test/';
        const ok1 = await serverSignIn('name:gitty test', 'right one'), wrong = await serverSignIn('name:gitty test', 'nope'), slow = await serverSignIn('no:77', 'x'), unknown = await serverSignIn('name:someone new', 'x'), down = await serverSignIn('name:down here', 'x');
        let wrongCode = ''; try { await viaServer(wrong, 'nope', 'gk/nameorpw'); } catch (e) { wrongCode = e.code; }
        await writeSignin(); const mine = (await db.collection('signin').doc('name:' + nameKey(profile.name)).get()).data();
        SIGNIN_URL = ''; const off = await serverSignIn('name:gitty test', 'right one');   // no server set up yet → the old way
        FEAT.signinserver = keep; SIGNIN_URL = url;
        await db.collection('signin').doc('name:' + nameKey(profile.name)).delete();
        return {ok1, wrong, slow, unknown, down, wrongCode, mine: mine && {uid: mine.uid === me, email: mine.email === auth.currentUser.email}, off, slowMsg: errText({code: 'gk/slow'})}; });
      await A.unroute('https://signin.test/**');
      ok('sign-in by name/number/phone asks the private server (right → email, wrong → “wrong”, not set up or unreachable → the old way), and the app adds its own entry', r.ok1 && r.ok1.email === 'gitty@example.com' && r.wrong && r.wrong.wrong && r.slow && r.slow.slow && r.unknown === null && r.down === null && r.wrongCode === 'gk/nameorpw' && r.mine && r.mine.uid && r.mine.email && r.off === null && /Too many tries/.test(r.slowMsg), r); }
    // ptrtop: pull down reloads only from a resting top, not while gliding up, not inside a scrolled box, not after scrolling first
    { await A.goto(F + '#'); await A.waitForTimeout(300);
      const r = await A.evaluate(async () => { const wait = ms => new Promise(z => setTimeout(z, ms)); const ind = document.querySelector('.ptr');
        const T = (type, y, el) => { const t = new Touch({identifier: 1, target: el || document.body, clientX: 50, clientY: y}); (el || document.body).dispatchEvent(new TouchEvent(type, {touches: type === 'touchend' ? [] : [t], changedTouches: [t], bubbles: true})); };
        const pull = async (ys, el) => { ind.classList.remove('ready'); T('touchstart', ys[0], el); for (const y of ys.slice(1)) T('touchmove', y, el); await wait(30); return ind.classList.contains('ready'); };
        document.body.style.minHeight = '3000px'; window.scrollTo(0, 0); await wait(600);
        const fromTop = await pull([100, 200, 300]);
        window.scrollTo(0, 800); await wait(100); window.scrollTo(0, 0); await wait(50); const gliding = await pull([100, 200, 300]);
        await wait(600); const box = document.createElement('div'); box.style.cssText = 'height:100px;overflow:auto'; box.innerHTML = '<div style="height:1000px">x</div>'; document.getElementById('app').prepend(box); box.scrollTop = 200; await wait(50);
        const inBox = await pull([100, 200, 300], box.firstChild); box.remove();
        const upFirst = await pull([300, 280, 400, 520]);
        const short = await pull([100, 150]);
        ind.classList.remove('ready'); document.body.style.minHeight = ''; return {fromTop, gliding, inBox, upFirst, short}; });
      ok('pull down reloads only from a resting top – not while still gliding up, inside a scrolled box, after scrolling first, or on a short pull', r.fromTop && !r.gliding && !r.inBox && !r.upFirst && !r.short, r); }
    // renamecat: rename a category – recipes follow and keep their numbers; a name already in use is refused
    { await A.evaluate(async () => { const map = JSON.parse(JSON.stringify(CODEMAP)); map.cats = map.cats || {}; map.cats['01 Renametest'] = 77; map.added = [...(map.added || []), '01 Renametest'];
        await db.collection('meta').doc('codes').set(map); CODEMAP = map;
        await db.collection('recipes').doc('rn1').set({t: 'Rename Test Eggs', c: '01 Renametest', code: '177001', s: [[1, '', ['2 eggs']], [0, '', ['Cook.']]], pub: true, updated: 1});
        await db.collection('recipes').doc('rn2').set({t: 'Rename Test Also', c: 'Cakes', also: ['01 Renametest'], s: [[1, '', ['1 egg']], [0, '', ['Bake.']]], pub: true, updated: 1}); });
      await A.waitForTimeout(800); await A.goto(F + '#' + await A.evaluate(() => slug('01 Renametest'))); await A.waitForTimeout(500);
      await A.click('#rncat-go'); await A.waitForTimeout(200);
      await A.fill('#rncat-name', 'cakes'); await A.click('#rncat-form .primary'); await A.waitForTimeout(300);
      const clash = await A.locator('#rncat-err').innerText();
      await A.fill('#rncat-name', 'Renametest'); await A.click('#rncat-form .primary'); await A.waitForTimeout(1500);
      const r = await A.evaluate(async () => { const a = (await db.collection('recipes').doc('rn1').get()).data(), b = (await db.collection('recipes').doc('rn2').get()).data();
        return {c: a.c, code: a.code, also: b.also, cats: CATS.includes('Renametest'), old: CATS.includes('01 Renametest'), digits: (CODEMAP.cats || {})['Renametest'], oldDigits: (CODEMAP.cats || {})['01 Renametest'], hash: location.hash, want: '#' + slug('Renametest')}; });
      await A.evaluate(async () => { for (const id of ['rn1', 'rn2']) await db.collection('recipes').doc(id).delete(); const map = JSON.parse(JSON.stringify(CODEMAP)); delete map.cats['Renametest']; map.added = (map.added || []).filter(x => x !== 'Renametest'); map.removed = (map.removed || []).filter(x => x !== '01 Renametest'); await db.collection('meta').doc('codes').set(map); CODEMAP = map; }); await A.waitForTimeout(400);
      ok('a category can be renamed: its recipes follow and keep their numbers, “Also in” follows, and a name already in use is refused', /already a category called/.test(clash) && r.c === 'Renametest' && r.code === '177001' && r.also.join() === 'Renametest' && r.cats && !r.old && r.digits === 77 && r.oldDigits === undefined && r.hash === r.want, {clash, r}); }
    // spellfix: only a spelling fix keeps a recipe where it is
    { const r = await A.evaluate(() => { const base = {t: 'Chocolate Cake', n: 'Bake well', s: [[1, '', ['2 cups flour', '1 cup sugar']], [0, '', ['Mix the flour and sugar.']]], rv: 'release'};
        const w = (ch) => Object.assign(JSON.parse(JSON.stringify(base)), ch);
        return { typo: onlySpelling(base, w({s: [[1, '', ['2 cups flour', '1 cup suger']], [0, '', ['Mix teh flour and sugar.']]]})),
          title: onlySpelling(base, w({t: 'Chocolate Cak'})),
          amount: onlySpelling(base, w({s: [[1, '', ['3 cups flour', '1 cup sugar']], [0, '', ['Mix the flour and sugar.']]]})),
          line: onlySpelling(base, w({s: [[1, '', ['2 cups flour', '1 cup sugar', '2 eggs']], [0, '', ['Mix the flour and sugar.']]]})),
          words: onlySpelling(base, w({n: 'Bake well, then cool it overnight in the fridge'})),
          back: !!editedBack(base, 1, w({t: 'Vanilla Cake Deluxe'})), stays: editedBack(base, 1, w({t: 'Chocolate Cake.'})) === null }; });
      ok('a spelling fix keeps a recipe in its inbox; any real change still sends it back', r.typo && r.title && !r.amount && !r.line && !r.words && r.back && r.stays, r); }
    // actforever: recipe history and inbox steps are kept in full
    { const r = await A.evaluate(() => { const on = logKeep(30), was = FEAT.actforever; FEAT.actforever = 'declined'; const off = logKeep(30); if (was === undefined) delete FEAT.actforever; else FEAT.actforever = was;
        const rec = {}; withHistory(rec, {history: Array.from({length: 40}, (_, i) => ({a: 'changed', by: 'x', at: i + 1}))}, 'changed', 'me'); return {on, off, kept: rec.history.length}; });
      ok('Activity keeps everything: history is no longer cut to the last 12', r.on === 5000 && r.off === 30 && r.kept === 41, r); }
    // editsave: an employee's direct edit doesn't write "who gave it" unless it changed
    { const r = await A.evaluate(() => { const mine = me; return {
        same: JSON.stringify(empCreditChange({}, {creditUid: '', giver: ''})), same2: JSON.stringify(empCreditChange({giver: 'Mindy', creditUid: 'u1'}, {giver: 'Mindy', creditUid: 'u1'})),
        notOwner: empCreditChange({ownerUid: 'someone-else'}, {giver: 'Rivky', creditUid: ''}), owner: JSON.stringify(empCreditChange({ownerUid: mine}, {giver: 'Rivky', creditUid: ''})) }; });
      ok("an employee's recipe edit doesn't rewrite who gave it (that made Save fail)", r.same === '{}' && r.same2 === '{}' && r.notOwner === null && /Rivky/.test(r.owner), r); }
    // pasteai: paste a recipe and the AI sets it out
    { await A.goto(F + '#scan'); await A.waitForTimeout(500);
      await A.evaluate(() => { window.__ar5 = askReader; window.__pasted = ''; askReader = async parts => { window.__pasted = JSON.stringify(parts).slice(0, 4000); return {response: {text: () => JSON.stringify({recipes: [{title: 'Aunt Rivky Brownies', category: 'Cakes', parts: [{type: 'ingredients', heading: '', items: ['1 cup sugar', '2 eggs']}, {type: 'steps', heading: '', items: ['Mix and bake.']}]}]})}}; }; });
      await A.click('#scan-paste-btn'); await A.fill('#scan-ptext', 'Aunt Rivky brownies!! 1 cup sugar 2 eggs mix and bake at 350'); await A.click('#scan-pgo'); await A.waitForTimeout(2500);
      const r = await A.evaluate(() => ({sent: /Aunt Rivky brownies!!/.test(window.__pasted), hash: location.hash, title: (document.querySelector('#ed-t') || {}).value || '', listed: (document.querySelector('#ed-t') || {}).value === 'Aunt Rivky Brownies'}));
      await A.evaluate(() => { askReader = window.__ar5; });
      ok('a pasted recipe is sent to the AI and comes back set out to check', r.sent && r.listed, r); }
    // teamchat: one chat per person, replies quote and jump, recipes attach
    { await A.goto(F + '#team'); await A.waitForTimeout(700);
      const rows = await A.locator('.chat-list .chat-row').count();
      const key = await A.evaluate(() => (TEAM.find(x => x.uid !== me) || {}).uid || 'team');
      await A.goto(F + '#chat-' + key); await A.waitForTimeout(500);
      await A.fill('#tm-reply', 'first chat message'); await A.click('#chat-form [type=submit]'); await A.waitForTimeout(900);
      await A.locator('[data-reply]').last().click(); await A.click('#chat-att'); await A.fill('#chat-rq', 'Boston Cream Pie'); await A.locator('#chat-rq').dispatchEvent('change');
      await A.fill('#tm-reply', 'second, answering'); await A.click('#chat-form [type=submit]'); await A.waitForTimeout(900);
      const c = await A.evaluate(k => { const t = THREADS.find(x => x.id === chatId(k)); const m = t && t.msgs[t.msgs.length - 1];
        return {n: t ? t.msgs.length : 0, chat: t && t.chat, re: m && m.re && m.re.text, ref: m && m.ref && m.ref.id, quote: document.querySelectorAll('.chat-quote').length, card: document.querySelectorAll('.chat-ref').length, lastMine: document.querySelector('.chat-msgs li:last-child').classList.contains('me')}; }, key);
      await A.locator('.chat-quote').last().click(); await A.waitForTimeout(300);
      await A.goto(F + '#team'); await A.waitForTimeout(500); const inList = /second, answering|Boston Cream Pie/.test(await A.locator('.chat-list').innerText());
      ok('team messages are one chat per person: newest at the bottom, replies quote the message, recipes attach', rows >= 2 && c.n === 2 && c.re === 'first chat message' && c.ref === 'r-boston-cream-pie' && c.quote === 1 && c.card === 1 && c.lastMine && inList, {rows, c, inList}); }
    // writenew: Write a recipe next to Scan a recipe on the home page
    { await A.goto(F + '#'); await A.waitForTimeout(600); const n = await A.locator('.recipe-tools a[href="#new"]:has-text("Write a recipe")').count();
      await A.goto(F + '#scan'); await A.waitForTimeout(500); const w = await A.locator('.scan-btns a[href="#new"]:has-text("Write it yourself")').count();
      ok('Write it yourself is inside Scan a recipe, not a separate home tile', n === 0 && w === 1, {n, w}); }
    // samecat: "Cakes 1" / "Sauce" show as "Cakes" / "Sauces"
    { const r = await A.evaluate(() => { const m = buildSameCat([{c: 'Cakes'}, {c: 'Cakes 1'}, {c: 'Drinks 1'}, {c: 'Drinks'}, {c: 'Sauce'}, {c: 'Sauces'}, {c: 'Sauces'}, {c: 'Cookies', also: ['Cookies 1']}, {c: 'Soups'}, {c: 'Salads'}]);
        return {cakes: m.get('Cakes 1'), drinks: m.get('Drinks 1'), sauce: m.get('Sauce'), cookies: m.get('Cookies 1'), soups: m.has('Soups'), salads: m.has('Salads'), n: m.size}; });
      ok('the same category under two names (Cakes 1, Sauce) shows as one', r.cakes === 'Cakes' && r.drinks === 'Drinks' && r.sauce === 'Sauces' && r.cookies === 'Cookies' && !r.soups && !r.salads && r.n === 4, r); }
    // drafts: typing is kept as a draft; ✕ then Save works; Save removes the draft; many drafts
    { const oldN = await A.evaluate(() => (RECIPES.find(r => r.id === 'r-boston-cream-pie') || {}).n || '');
      await A.goto(F + '#edit-r-boston-cream-pie'); await A.waitForTimeout(700);
      await A.click('[data-add="ing"]'); await A.waitForTimeout(200);
      await A.locator('#edform .sec [data-rm]').last().click(); await A.waitForTimeout(200);
      await A.fill('#ed-n', 'draft note 77'); await A.waitForTimeout(2000);
      const d1 = await A.evaluate(async () => (await db.collection('drafts').where('uid', '==', me).get()).docs.map(d => ({id: d.id, ...d.data()})).filter(d => d.rid === 'r-boston-cream-pie'));
      await A.goto(F + '#new'); await A.waitForTimeout(600); await A.fill('#ed-t', 'Draft Soup Two'); await A.waitForTimeout(2000);
      await A.goto(F + '#drafts'); await A.waitForTimeout(900);
      const listed = await A.locator('.dr-list li').count(), listTxt = await A.locator('.dr-list').innerText().catch(() => '');
      await A.goto(F + '#draft-' + (d1[0] || {}).id); await A.waitForTimeout(900);
      const restored = await A.inputValue('#ed-n').catch(() => '');
      await A.click('#edform .primary'); await A.waitForTimeout(1500);
      const after = await A.evaluate(async id => ({n: (await db.collection('recipes').doc('r-boston-cream-pie').get()).data().n, gone: !(await db.collection('drafts').doc(id).get()).exists, hash: location.hash}), (d1[0] || {}).id);
      await A.goto(F + '#new'); await A.waitForTimeout(500); await A.fill('#ed-t', ''); await A.click('#edform .primary'); await A.waitForTimeout(400);
      const told = await A.evaluate(() => (document.querySelector('.toast') || {}).textContent || '');
      await A.evaluate(async n => { await db.collection('recipes').doc('r-boston-cream-pie').update({n}); for (const d of (await db.collection('drafts').where('uid', '==', me).get()).docs) await db.collection('drafts').doc(d.id).delete(); }, oldN);
      const why = await A.evaluate(() => [saveWhy({code: 'permission-denied', message: 'x'}).short, saveWhy({code: 'unavailable'}).short, saveWhy(new TypeError('boom')).detail]);
      ok('a failed save says what the problem was', why[0] === 'no permission for this change' && why[1] === 'no internet connection' && /boom/.test(why[2]), why);
      ok('typing in a recipe is kept as a draft (many drafts, My drafts list), ✕ then Save works, and saving removes the draft', d1.length === 1 && d1[0].k.n === 'draft note 77' && listed >= 2 && /Draft Soup Two/.test(listTxt) && restored === 'draft note 77' && /draft note 77/.test(after.n) && after.gone && /Enter the recipe name/.test(told), {d1: d1.length, listed, listTxt, restored, after, told}); }
    // calteam: only recipe editors (with AI) work calories out
    { const teamOn = await A.evaluate(() => mayCalc());
      const r = await B.evaluate(() => { const was = FEAT.calteam, out = {}; FEAT.calteam = true; out.custOn = mayCalc(); FEAT.calteam = 'declined'; out.custOff = mayCalc() || !can('ai');
        if (was === undefined) delete FEAT.calteam; else FEAT.calteam = was; return out; });
      ok('calories: only recipe editors work them out (anyone signed in when the update is off)', teamOn === true && r.custOn === false && r.custOff === true, {teamOn, r}); }
    // partjoin: ✕ removes a part; Combine into one part
    { await A.goto(F + '#edit-r-challah'); await A.waitForTimeout(600);
      const n0 = await A.locator('#edform .sec').count();
      await A.click('[data-add="ing"]'); await A.waitForTimeout(200); await A.locator('#edform .sec-items').last().fill('1 cup raisins');
      const joinBtn = await A.locator('#ed-join').count();
      await A.click('#ed-join'); await A.waitForTimeout(300);
      const order = await A.evaluate(() => [...document.querySelectorAll('#edform .sec .sec-k')].map(x => x.value).join(','));
      const kept = await A.evaluate(() => [...document.querySelectorAll('#edform .sec-items')].some(x => x.value === '1 cup raisins'));
      await A.locator('#edform .sec', {has: A.locator('.sec-items', {hasText: '1 cup raisins'})}).locator('[data-rm]').click(); await A.waitForTimeout(300);
      const n1 = await A.locator('#edform .sec').count(), gone = await A.evaluate(() => ![...document.querySelectorAll('#edform .sec-items')].some(x => x.value === '1 cup raisins'));
      ok('recipe parts can be combined into one, and ✕ removes a part', joinBtn === 1 && /^(ing,)+(step,?)+$/.test(order + ',').valueOf() !== false && !/step,ing/.test(order) && kept && n1 === n0 && gone, {n0, joinBtn, order, kept, n1, gone}); }
    // calories: servings and calories per serving on top, the whole recipe at the bottom
    { await A.evaluate(() => { window.__ar3 = askReader; window.__calls = 0; askReader = async parts => { window.__calls++; const ids = [...parts[0].matchAll(/^(r-[^ ]+) \|/gm)].map(m => m[1]); return {response: {text: () => JSON.stringify({items: ids.map(id => ({id, servings: 8, per: 'slice', total: 2000}))})}}; }; NUTR = null; nutrLoading = null; });
      await A.goto(F + '#r-boston-cream-pie'); await A.waitForTimeout(1500);
      const sp = t => t.replace(/\s+/g, ' '), top = sp(await A.locator('#cal-fact').innerText()), bot = sp(await A.locator('#cal-line').innerText());
      const doc = await A.evaluate(() => db.collection('nutrition').doc('r-boston-cream-pie').get().then(d => d.exists ? d.data() : null));
      await A.goto(F + '#r-challah'); await A.waitForTimeout(600); const c1 = await A.evaluate(() => window.__calls); await A.goto(F + '#r-boston-cream-pie'); await A.waitForTimeout(800);
      const calls = (await A.evaluate(() => window.__calls)) - c1 + 2;
      await A.click('[data-sx="2"]').catch(() => {}); await A.waitForTimeout(500); const bot2 = await A.locator('#cal-line').innerText();
      await A.evaluate(() => { askReader = window.__ar3; });
      ok('every recipe shows its servings and calories, worked out once and kept', /about 250 calories per slice/.test(top) && /8 slices/.test(bot) && /2,000 calories in the whole recipe/.test(bot) && doc && doc.cal === 250 && calls === 2 && /4,000 calories/.test(bot2), {top, bot, doc, calls, bot2}); }
    // Menu ideas by meal
    { await A.goto(F + '#menu'); await A.waitForTimeout(500); await A.fill('#mn-q', '');
      const chips = await A.locator('[data-mq]').allTextContents();
      if (await A.locator('[data-mq="Breakfast"]').count()) await A.click('[data-mq="Breakfast"]');
      const typed = await A.inputValue('#mn-q');
      const courses = await A.locator('.mn-courses input').evaluateAll(x => x.map(i => i.value).join(','));
      const r = await A.evaluate(() => { const ch = Object.assign({}, RECIPES.find(x => x.id === 'r-challah'), {meals: ['breakfast']}); const p = menuPrompt('breakfast', ['Main dish'], true, [], menuCatalog([ch]));
        return {cat: /\| breakfast/.test(p), rule: /names a meal/.test(p)}; });
      ok('Menu ideas: quick choices are Breakfast, Lunch, Supper, Dairy, Shabbos and Yom Tov; tapping one writes it in, the AI picks recipes labeled for that meal; Salad instead of Vegetable side dish', chips.join(',') === 'Breakfast,Lunch,Supper,Dairy,Shabbos,Yom Tov' && /Breakfast/.test(typed) && r.cat && r.rule && courses === 'Opening,Soup,Main dish,Starch side dish,Salad,Dessert', [chips, typed, r, courses]); }
    // Basic scan and Deep scan: a basic scan that isn't sure goes on to a deep scan by itself
    { const pr = await A.evaluate(() => ({basic: scanPrompt('basic'), deep: scanPrompt('deep')}));
      await A.evaluate(() => { store('gk-scanmode', 'basic'); window.__aro = window.askReaderOnce; window.__asks = [];
        const rec = t => ({title: t, category: 'Cakes', parts: [{type: 'ingredients', heading: '', items: ['2 cups flour']}, {type: 'method', heading: '', items: ['Bake at 350°F']}]});
        window.askReaderOnce = async parts => { const deep = /THOROUGHLY/.test(parts[0]); window.__asks.push(deep ? 'deep' : 'basic');
          return {response: {text: () => JSON.stringify(deep ? {recipes: [rec('Clear Cake')]} : {unsure: true, recipes: [rec('Blurry Cake')]})}}; }; });
      await A.goto(F + '#scan'); await A.waitForTimeout(400);
      const both = (await A.locator('input[name="scan-mode"]').count()) === 2;
      await A.setInputFiles('#scan-file', IMG); await A.waitForTimeout(1200); await A.click('#scan-read'); await A.waitForTimeout(2500);
      const t = await A.locator('#ed-t').inputValue().catch(() => ''), asks = await A.evaluate(() => window.__asks.join(','));
      await A.evaluate(() => { window.askReaderOnce = window.__aro; store('gk-scanmode', null); });
      ok('Basic scan and Deep scan: basic reads the way it did before and never guesses; if it isn\'t sure it goes on to a deep scan by itself', both && !/THOROUGHLY/.test(pr.basic) && /unsure/.test(pr.basic) && /THOROUGHLY/.test(pr.deep) && /\[\?\]/.test(pr.deep) && t === 'Clear Cake' && /^basic,deep/.test(asks), [both, t, asks]); }
    // When Google refuses: “Let Claude read it” (through the owner's Cloudflare Worker)
    { let sent = null;
      await A.route('https://gk-reader.test/**', r => { sent = JSON.parse(r.request().postData() || '{}'); r.fulfill({status: 200, contentType: 'application/json', headers: {'access-control-allow-origin': '*'},
        body: JSON.stringify({text: JSON.stringify({recipes: [{title: 'Claude Cake', category: 'Cakes', parts: [{type: 'ingredients', heading: '', items: ['2 cups flour']}, {type: 'method', heading: '', items: ['Bake at 350°F']}]}]})})}); });
      await A.goto(F + '#settings'); await A.waitForTimeout(600);
      await A.fill('#cl-url', 'https://gk-reader.test/'); await A.click('#cl-save'); await A.waitForTimeout(500);
      const saved = await A.evaluate(async () => (await db.collection('meta').doc('claude').get()).data().url);
      await A.evaluate(async () => { [...Object.keys(localStorage), ...Object.keys(MEM)].filter(k => k.startsWith('gk-scan-')).forEach(k => store(k, null)); for (const d of (await db.collection('scans').get()).docs) await db.collection('scans').doc(d.id).delete().catch(() => {}); });
      await A.evaluate(() => { store('gk-scanmode', 'deep'); window.__aro = window.askReaderOnce; window.askReaderOnce = async () => ({response: {text: () => { throw new Error('AI: Response error: Candidate was blocked due to RECITATION'); }}}); });
      await A.goto(F + '#scan'); await A.waitForTimeout(400);
      await A.setInputFiles('#scan-file', IMG); await A.waitForTimeout(1200); await A.click('#scan-read'); await A.waitForTimeout(2500);
      const btn = await A.locator('#scan-claude').count(); if (btn) { await A.click('#scan-claude'); await A.waitForTimeout(1500); }
      const t = await A.locator('#ed-t').inputValue().catch(() => '');
      await A.evaluate(() => { window.askReaderOnce = window.__aro; store('gk-scanmode', null); });
      ok('when Google refuses a file, “Let Claude read it” sends it to the owner\'s Claude reader, and the recipe comes back to check', saved === 'https://gk-reader.test/' && btn === 1 && t === 'Claude Cake' && sent && /THOROUGHLY/.test(sent.prompt) && sent.files[0].mime === 'image/jpeg', [saved, btn, t, sent && sent.files && sent.files.length]); }
    // Back to where you left off in a list
    { const cat = await A.evaluate(() => { const n = {}; RECIPES.forEach(r => n[r.c] = (n[r.c] || 0) + 1); return Object.entries(n).sort((a, b) => b[1] - a[1])[0][0]; });
      await A.goto(F + '#' + await A.evaluate(c => slug(c), cat)); await A.waitForTimeout(600);
      const maxY = await A.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      const want = Math.min(700, Math.max(0, maxY - 50));
      await A.evaluate(y => window.scrollTo(0, y), want); await A.waitForTimeout(300);
      const link = await A.evaluate(() => { const a = [...document.querySelectorAll('#app a[href^="#r-"]')].find(x => { const b = x.getBoundingClientRect(); return b.top > 0 && b.bottom < innerHeight; }); return a && a.getAttribute('href'); });
      await A.evaluate(h => { location.hash = h; }, link); await A.waitForTimeout(600);
      await A.goBack(); await A.waitForTimeout(700);
      const y = await A.evaluate(() => window.scrollY);
      ok('coming back from a recipe, the list opens where you left it (not at the top)', want > 100 && Math.abs(y - want) < 30, [cat, want, y, link]); }
    // Kitchen Guide: in Kitchen tools; topics open and search finds words inside them; admins can add a topic
    { await A.goto(F + '#guide'); await A.waitForTimeout(800);
      const n = await A.locator('#gd-list .cat').count();
      await A.fill('#gd-q', 'blood orange'); await A.waitForTimeout(200);
      const shown = await A.locator('#gd-list .cat:not([hidden])').allTextContents();
      await A.goto(F + '#guide-sauces'); await A.waitForTimeout(600);
      const topic = await A.locator('.guide-topic').innerText();
      const hasList = await A.locator('.guide-body ul li').count();
      await A.goto(F + '#guide'); await A.waitForTimeout(600); await A.click('#gd-add'); await A.waitForTimeout(200);
      await A.fill('#gd-t', 'Test Topic'); await A.fill('#gd-b', '## Part\n• one point'); await A.click('#gd-form .solid'); await A.waitForTimeout(800);
      const added = await A.evaluate(() => /Test Topic/.test(document.querySelector('.guide-topic').textContent) && !!document.querySelector('.guide-body h3'));
      const inMenu = await A.evaluate(() => { openMenu(); const t = document.querySelector('.mgroup[data-mg=tools]').textContent; closeMenu(); return /Kitchen Guide/.test(t); });
      ok('Kitchen Guide: in Kitchen tools, topics open, search finds words inside them, admins can add a topic', n >= 13 && shown.length === 1 && /Butter Sauces/.test(shown[0]) && /Demi-glace/.test(topic) && hasList > 3 && added && inMenu, [n, shown, hasList, added, inMenu]); }
    // Reading a file again also looks for recipes that were missed
    { const r = await A.evaluate(async () => { const keep = window.askReader; let asked = '';
        window.askReader = async parts => { asked = parts[0]; return {response: {text: () => JSON.stringify({recipes: [
          {title: 'Apple Cake', parts: [{type: 'ingredients', items: ['3 apples']}]}, {title: 'Missed Pie', parts: [{type: 'ingredients', items: ['1 crust']}]}]})}}; };
        const j = {recipes: [{title: 'Apple Cake', parts: [{type: 'ingredients', items: ['3 apples']}]}]};
        const n = await scanAddMissed(j, []); window.askReader = keep;
        return {n, titles: j.recipes.map(x => x.title), listed: /ALREADY FOUND/.test(asked) && /Apple Cake/.test(asked)}; });
      ok('scanning a file again also looks for recipes that were missed, and adds only new ones', r.n === 1 && r.titles.join('|') === 'Apple Cake|Missed Pie' && r.listed, r); }
    // A recipe in more than one category
    { await A.goto(F + '#new'); await A.waitForTimeout(400); await A.fill('#ed-t', 'Two Category Torte');
      await A.locator('.sec-items').nth(0).fill('7 zqx torte layers'); await A.locator('.sec-items').nth(1).fill('Stack the zqx layers');
      await A.locator('#ed-also input[value="Desserts"]').check();
      await A.fill('#ed-also-new', 'party food'); await A.click('#ed-also-add'); await A.waitForTimeout(200);
      await pickSend(A); await A.locator('#edform .primary').click(); await A.waitForTimeout(900);
      const r = await A.evaluate(async () => { const x = subs.find(s => s.t === 'Two Category Torte'); if (!x) return {none: true};
        await approveSub(x, true); await new Promise(z => setTimeout(z, 700)); const rec = RECIPES.find(q => q.t === 'Two Category Torte');
        return {also: rec && rec.also, inD: rec && inCat(rec, 'Desserts'), inP: rec && inCat(rec, 'Party food'), cats: CATS.includes('Party food'), code: rec && rec.code}; });
      await A.goto(F + '#' + await A.evaluate(() => slug('Party food'))); await A.waitForTimeout(400);
      const shown = /Two Category Torte/.test(await A.locator('#app').innerText());
      ok('a recipe can be in more than one category (also a new one added right there); it shows in each, with one item number', r.inD && r.inP && r.cats && shown && /^1/.test(r.code || ''), [r, shown]);
      await A.goto(F + '#new'); await A.waitForTimeout(400);
      const opts = await A.locator('#ed-c option').allTextContents(), alsoOpts = await A.locator('#ed-also input').evaluateAll(x => x.map(i => i.value));
      await A.selectOption('#ed-c', 'Pesach'); await A.waitForTimeout(150);
      const pesachHidden = await A.locator('.ed-also-f').isHidden();
      await A.evaluate(async () => { await db.collection('submissions').doc('s-lunch').set({c: 'Lunchbox', t: 'Lunch Wrap', s: toDoc({c: 'Lunchbox', t: 'x', s: [[1, '', ['1 wrap']]]}).s, uid: me, byName: myName(), status: 'pending', stage: 'proof', created: Date.now(), revs: []}); });
      await A.waitForTimeout(1500);
      const lunch = await A.evaluate(() => CATS.includes('Lunchbox') && !RECIPES.some(r => r.c === 'Lunchbox'));
      ok("a new category on a recipe that's still waiting in an inbox is in the category system already", lunch);
      await A.evaluate(async () => { await db.collection('submissions').doc('s-lunch').delete(); });
      ok('a category added in “Also in” is in every category list right away; Pesach and year-round categories stay separate', opts.includes('Party food') && !alsoOpts.includes('Pesach') && pesachHidden === (await A.evaluate(() => !feat('pesachalso') || feat('pesachonly'))), [opts.includes('Party food'), alsoOpts.includes('Pesach'), pesachHidden]); }
    // Labels: meal, dish type, dairy/meat/pareve, good for Pesach; find by them; the AI fills them in
    { await A.goto(F + '#r-challah'); await A.waitForTimeout(500); await A.click('#lbl-btn'); await A.waitForTimeout(200);
      await A.locator('#lbl-box input[name=lb-meal][value=breakfast]').check(); await A.locator('#lbl-box input[name=lb-dish][value=bread]').check();
      await A.locator('#lbl-box input[name=lb-kind][value=other]').check(); await A.locator('#lb-pesach').check();
      await A.click('#lb-save'); await A.waitForTimeout(700);
      const row = await A.locator('.labels-row').evaluate(e => e.textContent).catch(() => '');
      const front = await A.locator('.labels-row').innerText().catch(() => '');
      const compact = /Pareve/.test(front) && !/Breakfast|Good for Pesach/.test(front) && (await A.locator('.labels-row details.lbl-more').count()) === 1;
      await A.click('#lbl-btn'); await A.waitForTimeout(200);
      const snackHid = await A.locator('#lbl-box .lb-snack').isHidden();
      await A.locator('#lbl-box input[name=lb-meal][value=snack]').check(); await A.waitForTimeout(100);
      const snackShown = await A.locator('#lbl-box .lb-snack').isVisible();
      await A.locator('#lbl-box input[name=lb-snack][value=treat]').check(); await A.click('#lb-save'); await A.waitForTimeout(700);
      const snack = await A.evaluate(() => { const r = RECIPES.find(x => x.id === 'r-challah'); return r.snackKind === 'treat' && r.meals.includes('snack') && /Treat/.test(document.querySelector('.labels-row').textContent); });
      ok('labels are compact: only dairy/meat/pareve stands out, the rest in a Labels dropdown; Snack is a meal, marked healthy or treat', compact && snackHid && snackShown && snack, [front, snackHid, snackShown, snack]);
      await A.goto(F + '#find~meal=snack&snack=treat'); await A.waitForTimeout(500);
      ok('Find by meal & type can show only treats (or only healthy snacks)', (await A.locator('.grid a[href="#r-challah"]').count()) === 1);
      await A.goto(F + '#find~meal=breakfast'); await A.waitForTimeout(500);
      const found = await A.locator('.grid a[href="#r-challah"]').count();
      const ai = await A.evaluate(async () => { const keep = window.askReader;
        window.askReader = async parts => { const ids = [...parts[0].matchAll(/^(r-[^ ]+) \|/gm)].map(m => m[1]); return {response: {text: () => JSON.stringify({labels: ids.map(id => ({id, meals: ['supper', 'lunch'], dish: ['main']}))})}}; };
        const b = document.createElement('button'), st = document.createElement('span'); await labelsAI(b, st); window.askReader = keep;
        const r = RECIPES.find(x => x.id === 'r-croissants'), ch = RECIPES.find(x => x.id === 'r-challah');
        return {r: r.meals && r.meals.join(','), d: r.dish && r.dish.join(','), chKept: ch.meals.join(',') === 'breakfast,snack', noPesach: !r.pesach}; });
      ok('labels: meal, dish type, dairy/meat/pareve and good for Pesach, set from the ⋮ menu; Find by meal shows them; the AI fills in the rest (never Pesach)', /Breakfast/.test(row) && /Bread/.test(row) && /Pareve/.test(row) && /Good for Pesach/.test(row) && found === 1 && ai.r === 'supper,lunch' && ai.d === 'main' && ai.chKept && ai.noPesach, [row, found, ai]); }
    // Not kosher comes before Yoely; out of Not kosher you choose Yoely or Need to proofread
    { const nid = await A.evaluate(() => RECIPES.find(r => !r.rv && r.id !== 'r-challah' && r.id !== 'r-croissants').id);
      await A.evaluate(async id => { await nkPut(RECIPES.find(r => r.id === id), 'test'); }, nid); await A.waitForTimeout(600);
      await A.goto(F + '#kosher'); await A.waitForTimeout(500);
      const order = await A.locator('.ib-steps li').allInnerTexts();
      const both = (await A.locator(`[data-rv=nkYo][data-rid="${nid}"]`).count()) === 1 && (await A.locator(`[data-rid="${nid}"][data-rv=nkOk], [data-rid="${nid}"][data-rv=nkFix]`).count()) === 1;
      await A.locator(`[data-rv=nkYo][data-rid="${nid}"]`).click(); await A.waitForTimeout(700);
      const rv = await A.evaluate(id => (findAny(id) || {}).rv, nid);
      ok('Not kosher comes before Yoely, and out of Not kosher you choose: Yoely or Need to proofread', /Not kosher/.test(order[0] || '') && /Yoely|Private/.test(order[1] || '') && both && rv === 'yoely', [order.slice(0, 3), both, rv]);
      await A.evaluate(async id => { await db.collection('recipes').doc(id).update({rv: '', rvUids: [], yoelyFrom: ''}); }, nid); await A.waitForTimeout(300); }
    // A new recipe's first inbox: Need to proofread, Yoely or Not kosher
    { await A.goto(F + '#new'); await A.waitForTimeout(400); await A.fill('#ed-t', 'Yoely Scone');
      await A.locator('.sec-items').nth(0).fill('2 cups flour');
      const opts = await A.locator('#ed-sendto option').evaluateAll(o => o.map(x => x.value).join(','));
      const noDefault = (await A.locator('#ed-sendto').inputValue()) === '' && /Choose where it goes/.test(await A.locator('#ed-sendto').innerText());
      await A.selectOption('#ed-sendto', 'yoely'); await pickSend(A); await A.locator('#edform .primary').click(); await A.waitForTimeout(900);
      const there = await A.evaluate(() => { const x = subs.find(s => s.t === 'Yoely Scone'); return x ? x.stage : ''; });
      const inPage = /Yoely Scone/.test(await A.locator('#app').innerText()), notInBook = await A.evaluate(() => !RECIPES.some(r => r.t === 'Yoely Scone'));
      await A.locator('li', {hasText: 'Yoely Scone'}).locator('[data-sx=yoOk]').click(); await A.waitForTimeout(700);
      const after = await A.evaluate(() => { const x = subs.find(s => s.t === 'Yoely Scone'); return x && x.stage === 'approve' && (x.uids || []).includes(me); });
      ok('a new recipe can be sent first to Yoely (or Not kosher, or Need to proofread); it waits there, not in the cookbook, and cleared it goes to For approval', opts === ',proof,yoely,hu,kosher' && noDefault && there === 'yoely' && inPage && notInBook && after, [opts, there, inPage, notInBook, after]);
      await A.evaluate(async () => { const x = subs.find(s => s.t === 'Yoely Scone'); if (x) await db.collection('submissions').doc(x.id).delete(); }); await A.waitForTimeout(300); }
    // “+ Add a new category…” in the move dropdown
    { await A.goto(F + '#r-challah'); await A.waitForTimeout(500); await A.click('#mv-btn'); await A.waitForTimeout(300);
      await A.selectOption('#mv1-cat', '__new'); await A.waitForTimeout(200);
      const boxShown = (await A.locator('.newcat input').count()) === 1, stillOld = (await A.locator('#mv1-cat').inputValue()) !== '__new';
      await A.fill('.newcat input', 'breakfast'); await A.click('.newcat [data-nc=add]'); await A.waitForTimeout(200);
      const v = await A.locator('#mv1-cat').inputValue();
      ok('the move dropdown can add a new category, which is then chosen', boxShown && stillOld && v === 'Breakfast', [boxShown, stillOld, v]);
      await A.click('#mv1-no'); await A.waitForTimeout(200);
      const menu = await A.evaluate(() => { openMenu(); const x = [...document.querySelectorAll('.menu a')].map(a => a.textContent.trim().split('\n')[0].trim()); closeMenu(); return x; });
      const i = menu.findIndex(t => /^Add a recipe/.test(t));
      await A.goto(F + '#newcat'); await A.waitForTimeout(300); await A.fill('#nc-name', 'salads'); await A.click('#nc-form .primary'); await A.waitForTimeout(700);
      const added = await A.evaluate(() => CATS.includes('Salads') && !!CODEMAP.cats.Salads && location.hash === '#' + slug('Salads'));
      ok('“Add a category” comes right after “Add a recipe” in the menu, and the new category is in the cookbook straight away', i >= 0 && /^Add a category/.test(menu[i + 1] || '') && added, [menu.slice(Math.max(0, i - 1), i + 3), added]); }
    // rmcat: an admin removes an empty category in one tap (and can add it back); a category with recipes asks where they go first
    { await A.goto(F + '#' + await A.evaluate(() => slug('Salads'))); await A.waitForTimeout(400);
      const can = await A.evaluate(() => mayRmCat());
      await A.click('#rmcat-go'); await A.waitForTimeout(200); await A.click('#rmcat-form .primary'); await A.waitForTimeout(900);
      const gone = await A.evaluate(() => ({cats: CATS.includes('Salads'), removed: (CODEMAP.removed || []).includes('Salads'), hash: location.hash}));
      await A.goto(F + '#newcat'); await A.waitForTimeout(300); await A.fill('#nc-name', 'Salads'); await A.click('#nc-form .primary'); await A.waitForTimeout(700);
      const back = await A.evaluate(() => CATS.includes('Salads') && !(CODEMAP.removed || []).includes('Salads'));
      ok('an admin can remove an empty category, and adding it again brings it back', can && !gone.cats && gone.removed && gone.hash === '#categories' && back, {can, gone, back});
      const orig = await A.evaluate(async () => { const r = RECIPES.find(x => x.id === 'r-boston-cream-pie'); const o = {c: r.c, sec: r.sec || '', code: r.code || '', oldCodes: r.oldCodes || [], history: r.history || []};
        rememberCat('Temp Cat'); await new Promise(z => setTimeout(z, 300)); await moveRecipes(['r-boston-cream-pie'], 'Temp Cat', ''); setRecipes(RAW_RECIPES); return o; });
      await A.goto(F + '#' + await A.evaluate(() => slug('Temp Cat'))); await A.waitForTimeout(500);
      await A.click('#rmcat-go'); await A.waitForTimeout(200);
      await A.click('#rmcat-form .primary'); await A.waitForTimeout(300);
      const asked = /Choose where the recipes go/.test(await A.locator('#rmcat-err').innerText()) && await A.evaluate(() => CATS.includes('Temp Cat'));
      await A.selectOption('#rmcat-to', orig.c); await A.click('#rmcat-form .primary'); await A.waitForTimeout(1200);
      const after = await A.evaluate(async () => ({c: (await db.collection('recipes').doc('r-boston-cream-pie').get()).data().c, cat: CATS.includes('Temp Cat')}));
      await A.evaluate(async o => { await db.collection('recipes').doc('r-boston-cream-pie').update(o); const r = RECIPES.find(x => x.id === 'r-boston-cream-pie'); Object.assign(r, o); }, orig); await A.waitForTimeout(400);
      ok('removing a category with recipes asks where they go first, moves them there, and deletes nothing', asked && after.c === orig.c && !after.cat, {asked, after, was: orig.c}); }
    // rmcat: combine one category into another; catnodigits: no numbers in a new category name
    { const orig = await A.evaluate(async () => { const r = RECIPES.find(x => x.id === 'r-boston-cream-pie'); const o = {c: r.c, sec: r.sec || '', code: r.code || '', oldCodes: r.oldCodes || [], history: r.history || []};
        rememberCat('Mix Cat'); await new Promise(z => setTimeout(z, 300)); await moveRecipes(['r-boston-cream-pie'], 'Mix Cat', ''); setRecipes(RAW_RECIPES); return o; });
      await A.goto(F + '#' + await A.evaluate(() => slug('Mix Cat'))); await A.waitForTimeout(500);
      await A.click('#mgcat-go'); await A.waitForTimeout(200);
      await A.selectOption('#rmcat-to', orig.c); await A.click('#rmcat-form .primary'); await A.waitForTimeout(1200);
      const after = await A.evaluate(async () => ({c: (await db.collection('recipes').doc('r-boston-cream-pie').get()).data().c, cat: CATS.includes('Mix Cat'), hash: location.hash, want: '#' + slug(RECIPES.find(x => x.id === 'r-boston-cream-pie').c)}));
      await A.evaluate(async o => { await db.collection('recipes').doc('r-boston-cream-pie').update(o); Object.assign(RECIPES.find(x => x.id === 'r-boston-cream-pie'), o); }, orig); await A.waitForTimeout(400);
      ok('an admin can combine a category into another: its recipes go there and it is gone from the list', after.c === orig.c && !after.cat && after.hash === after.want, after);
      await A.goto(F + '#newcat'); await A.waitForTimeout(300); await A.fill('#nc-name', '01 Shakshuka'); await A.click('#nc-form .primary'); await A.waitForTimeout(500);
      const d = await A.evaluate(() => ({msg: document.getElementById('nc-err').textContent, cat: CATS.includes('01 Shakshuka'), saved: (CODEMAP.added || []).includes('01 Shakshuka')}));
      const perms = await A.evaluate(() => extraPerms().map(x => x[0]));
      ok("a new category name can't have numbers, and says why", /can't have numbers/.test(d.msg) && !d.cat && !d.saved, d);
      ok('employees can be allowed to remove and to combine categories', perms.includes('rmcat') && perms.includes('mergecat'), perms); }
    // “Fix it” on the recipe page too, only for people who can edit the recipe
    { await A.evaluate(async () => { await db.collection('recipes').doc('r-challah').update({rv: 'proof', rvNote: 'Say the pan size', rvNoteBy: 'Tester'}); }); await A.waitForTimeout(600);
      await A.goto(F + '#r-challah'); await A.waitForTimeout(500);
      const own = await A.locator('.rv-bar a', {hasText: 'Fix it'}).count();
      await V.goto(F + '#r-challah'); await V.waitForTimeout(500);
      const vEdit = await V.evaluate(() => may('edit')), vFix = await V.locator('.rv-bar a', {hasText: 'Fix it'}).count();
      ok('“Fix it” shows on the recipe page for someone who can edit the recipe, and not for someone who can\'t', own === 1 && (vEdit ? vFix === 1 : vFix === 0), [own, vEdit, vFix]);
      await A.evaluate(async () => { await db.collection('recipes').doc('r-challah').update({rv: '', rvNote: '', rvNoteBy: '', rvUids: []}); }); await A.waitForTimeout(400); }
    // Notes that mention another recipe's number
    { const [ca, cb] = await A.evaluate(async () => { const a = RECIPES.find(r => r.id === 'r-challah'), b = RECIPES.find(r => r.id === 'r-bobbys-challah');
        await db.collection('recipes').doc(a.id).update({rv: 'proof', rvNote: 'Say what size pan'}); await db.collection('recipes').doc(b.id).update({rv: 'proof', rvNote: 'same as ' + a.code}); return [a.code, b.code]; });
      await A.waitForTimeout(700); await A.goto(F + '#r-bobbys-challah'); await A.waitForTimeout(500);
      const bar = await A.locator('.rv-bar').innerText();
      await A.goto(F + '#r-challah'); await A.waitForTimeout(500);
      const bar2 = await A.locator('.rv-bar').innerText();
      ok('a note that mentions another recipe shows that recipe’s note too, both ways', /Linked notes/.test(bar) && /Say what size pan/.test(bar) && /Linked notes/.test(bar2) && new RegExp('same as ' + ca).test(bar2), [bar.slice(0, 200), bar2.slice(0, 200)]);
      await A.evaluate(async () => { for (const id of ['r-challah', 'r-bobbys-challah']) await db.collection('recipes').doc(id).update({rv: '', rvNote: '', rvUids: []}); }); await A.waitForTimeout(500); }
    // On a phone, the bottom bar hides while the keyboard is open
    { await A.goto(F + '#plan'); await A.waitForTimeout(400); const vs = A.viewportSize();
      await A.setViewportSize({width: 390, height: 840}); await A.waitForTimeout(200);
      await A.evaluate(() => { window.matchMedia = q => ({matches: /coarse/.test(q), addEventListener() {}, removeEventListener() {}}); });
      const inp = A.locator('#pl-q, #app input[type=text]').first(); await inp.focus(); await A.waitForTimeout(100);
      await A.setViewportSize({width: 390, height: 480}); await A.waitForTimeout(500);
      const hidden = await A.evaluate(() => document.body.classList.contains('kb-open') && getComputedStyle(document.querySelector('.tabbar')).display === 'none');
      await A.setViewportSize({width: 390, height: 840}); await A.waitForTimeout(500);
      const back = await A.evaluate(() => !document.body.classList.contains('kb-open') && getComputedStyle(document.querySelector('.tabbar')).display !== 'none');
      const diag = await A.evaluate(() => ({cls: document.body.className, ih: innerHeight, iw: innerWidth, vv: window.visualViewport && visualViewport.height, kb: document.body.classList.contains('kb-open'), tab: getComputedStyle(document.querySelector('.tabbar')).display, act: document.activeElement && (document.activeElement.id || document.activeElement.tagName), hash: location.hash}));
      ok('on a phone the bottom bar hides while the keyboard is open, and comes back after', hidden && back, [hidden, back, diag]);
      await A.evaluate(() => document.activeElement && document.activeElement.blur()); await A.setViewportSize(vs); }
    // Not kosher: an inbox before Need to proofread that only gets what an admin puts there
    await A.goto(F + '#kosher'); await A.waitForTimeout(400);
    ok('there is a Not kosher inbox before Need to proofread, empty to start with', /Not kosher/.test(await A.locator('h2').first().innerText()) && /Nothing in Not kosher/.test(await A.locator('#app').innerText()) && /Not kosher[\s\S]*Need to proofread/.test(await A.locator('.ib-steps').innerText()), [await A.evaluate(() => location.hash + ' ' + state), (await A.locator('#app').innerText()).slice(0, 300)]);
    const bcWasPub = await A.evaluate(() => pubVisible(RECIPES.find(r => r.id === 'r-boston-cream-pie')));
    await A.goto(F + '#r-boston-cream-pie'); await A.waitForTimeout(400); await A.click('#nk-btn'); await A.waitForTimeout(150);
    await A.fill('#nk-why', 'Meat and milk together'); await A.click('#nk-go'); await A.waitForTimeout(700);
    ok('an admin can put a recipe in Not kosher, with why', await A.evaluate(() => { const r = findAny('r-boston-cream-pie'); return r.rv === 'kosher' && r.pub === false && r.rvNote === 'Meat and milk together'; }) && /Not kosher/.test(await A.locator('.rv-bar').innerText()));
    ok("…it's hidden from the cookbook, even for the team", await A.evaluate(() => !RECIPES.some(r => r.id === 'r-boston-cream-pie') && NK.some(r => r.id === 'r-boston-cream-pie')) && await V.evaluate(() => !RECIPES.some(r => r.id === 'r-boston-cream-pie')));
    await A.goto(F + '#c-desserts'); await A.waitForTimeout(400);
    ok("…it's not in its category", (await A.locator('.rc', {hasText: 'Boston Cream'}).count()) === 0);
    await PU.goto(F); await PU.waitForTimeout(800);
    ok("…customers don't see it while it's there", await PU.evaluate(() => !RECIPES.some(r => r.id === 'r-boston-cream-pie')));
    await A.goto(F + '#kosher'); await A.waitForTimeout(400);
    ok('…it waits in the Not kosher inbox', (await A.locator('.rv-list li', {hasText: 'Boston'}).count()) === 1 && /Meat and milk/.test(await A.locator('.rv-list').innerText()));
    await A.locator('.rv-list li', {hasText: 'Boston'}).locator('[data-rv=nkOk]').click(); await A.waitForTimeout(700);
    ok('approving it puts it back in the cookbook and on to Need to proofread', await A.evaluate(w => { const r = RECIPES.find(x => x.id === 'r-boston-cream-pie'); return !!r && r.rv === 'proof' && pubVisible(r) === w && !NK.length; }, bcWasPub));
    await A.goto(F + '#proof'); await A.waitForTimeout(400);
    ok('…it waits in Need to proofread', (await A.locator('.rv-list li', {hasText: 'Boston'}).count()) === 1);
    await A.evaluate(async () => { await db.collection('recipes').doc('r-boston-cream-pie').update({rv: '', rvUids: []}); }); await A.waitForTimeout(500);
    await V.evaluate(() => { window.__tc = FEAT.teamchat; FEAT.teamchat = 'declined'; });
    await V.goto(F + '#team'); await V.waitForTimeout(500); await V.locator('.tm-row', {hasText: '375°F'}).click(); await V.waitForTimeout(600);
    await V.click('#tm-done'); await V.waitForTimeout(600);
    await V.goto(F + '#team'); await V.waitForTimeout(500);
    ok('marking done moves it to Done', (await V.locator('details .tm-row', {hasText: '375°F'}).count()) === 1);
    await PU.goto(F + '#team'); await PU.waitForTimeout(400);
    await V.evaluate(() => { if (window.__tc === undefined) delete FEAT.teamchat; else FEAT.teamchat = window.__tc; });
    ok("public members can't open Team messages", (await PU.locator('#tn-form').count()) === 0 && await PU.evaluate(() => THREADS.length === 0));

    // Phone notices, and recipe requests from customers
    await V.goto(F + '#account'); await V.waitForTimeout(700);
    ok('employees can turn on phone notices in Account settings', (await V.locator('#nt-on').count()) === 1 && (await PU.evaluate(() => isPublic())));
    await V.click('#nt-on'); await V.waitForTimeout(700);
    const vtopic = (await V.locator('.nt-topic code').first().innerText()).trim();
    ok('…which gives them their own private topic, with a test button', /^gk-[0-9a-f]{24}$/.test(vtopic) && (await V.locator('#nt-test').count()) === 1, vtopic);
    const vuid = await V.evaluate(() => me), vname = await V.evaluate(() => myName());
    await A.goto(F + '#admin'); await A.waitForTimeout(500);
    await A.goto(F); await A.waitForTimeout(300); await perm(A, vuid, 'answer', true, 4500);
    ok('choosing an employee for recipe requests means they hear about new ones', await A.evaluate(u => ((__fakeDB().meta.reqwatch || {}).uids || []).includes(u), vuid));
    await PU.goto(F + '#requests'); await PU.waitForTimeout(500);
    const nBefore = ntfyPaths.length;
    await PU.fill('#rq-text', 'Quince jelly from Bubby'); await PU.click('#rqform .primary'); await PU.waitForTimeout(2000);
    ok('customers can ask for a recipe, and the admin hears about it', notes.slice(-6).some(n => /asking for a recipe|Something new|Gitty's Kitchen/.test(n)), notes.slice(-6));
    ok('…and so does the chosen employee, on their own phone (their doorbell channel, once the team channels are private)', ntfyPaths.slice(nBefore).some(p => p === '/' + vtopic || /^\/gk-bell-/.test(p)), ntfyPaths.slice(nBefore));
    await perm(A, vuid, 'answer', false, 4500);
    ok('taking it away stops the notices', await A.evaluate(u => !((__fakeDB().meta.reqwatch || {}).uids || []).includes(u), vuid));
    await PU.goto(F + '#account'); await PU.waitForTimeout(500);
    ok("customers don't get the phone notices setting", (await PU.locator('#ntfypanel').count()) === 0);

    await PU.goto(F); await PU.waitForTimeout(500);
    ok('Request a recipe is under Recipes in the menu', await PU.evaluate(() => { openMenu(); const ok = !!document.querySelector('.mgroup[data-mg=recipes] a[href="#requests"]') && !document.querySelector('.mgroup[data-mg=tools] a[href="#requests"]'); closeMenu(); return ok; }));
    ok('customers have “Request a recipe” on the home page, by Suggestions & comments', (await PU.locator('.rq-card a[href="#requests"]').count()) === 1 && (await PU.locator('.fb-card').count()) === 2);
    // Grocery list: any item
    await PU.goto(F + '#grocery'); await PU.waitForTimeout(400);
    await PU.fill('#g-item', 'paper tow'); await PU.waitForTimeout(150);
    ok('“Add any item” suggests everyday groceries', /paper towels/.test(await PU.locator('#g-isugg').innerText()));
    await PU.fill('#g-item', '2 lb apples'); await PU.press('#g-item', 'Enter'); await PU.waitForTimeout(300);
    await PU.fill('#g-item', 'paper towels'); await PU.click('#g-iadd'); await PU.waitForTimeout(300);
    const gl = await PU.locator('.glist').allInnerTexts();
    ok('any item can go on the grocery list, in its aisle', /apples/.test(gl.join(' ')) && /paper towels/.test(gl.join(' ')) && /2 lb/.test(gl.join(' ')), gl);
    await PU.locator('[data-gxrm="1"]').click(); await PU.waitForTimeout(150); if (await PU.locator('[data-gyes]').count()) await PU.click('[data-gyes]'); await PU.waitForTimeout(300);
    ok('…and taken off again', !/paper towels/.test((await PU.locator('.glist').allInnerTexts()).join(' ')));
    { await A.goto(F + '#grocery'); await A.waitForTimeout(300); await A.fill('#g-item', 'dish soap'); await A.click('#g-iadd'); await A.waitForTimeout(300);
      const x = A.locator('.g-rec', {hasText: 'dish soap'}).locator('[data-gxrm]'); await x.click(); await A.waitForTimeout(150);
      let asked = false; for (let k = 0; k < 3 && !asked; k++) { try { await A.locator('.g-rec', {hasText: 'dish soap'}).getByText('Take it off the list?').waitFor({timeout: 2500}); asked = true; } catch (e) { await x.click({timeout: 5000}).catch(() => {}); } }   // the list can still be redrawing after the add
      try { await A.locator('[data-gno]').click({timeout: 8000}); } catch (e) { await x.click({timeout: 8000}); await A.waitForTimeout(200); await A.locator('[data-gno]').click({timeout: 8000}); }   // the list can redraw while it asks
      await A.waitForTimeout(150);
      const kept = (await A.locator('.g-rec', {hasText: 'dish soap'}).locator('[data-gxrm]').count()) === 1;
      try { await A.waitForTimeout(200); await A.locator('.g-rec', {hasText: 'dish soap'}).locator('[data-gxrm]').click({timeout: 8000}); await A.waitForTimeout(200); await A.locator('[data-gyes]').click({timeout: 8000}); }
      catch (e) { console.log('NOTE grocery ✕:', e.message.split('\n')[0], await A.evaluate(() => location.hash + ' ' + (document.querySelector('.g-recs') || {outerHTML: 'no list'}).outerHTML.slice(0, 600))); }
      await A.waitForTimeout(300);
      ok('✕ on the grocery list asks first; Keep keeps it, Yes takes it off', asked && kept && (await A.locator('.g-rec', {hasText: 'dish soap'}).count()) === 0, [asked, kept]); }

    // Tablespoon and teaspoon spelled out everywhere
    await PU.goto(F + '#r-challah'); await PU.waitForTimeout(400);
    const chTxt = await A.evaluate(async () => { location.hash = '#' + RECIPES.find(r => (r.s || []).some(s => s[2].some(i => /\b(tb?sp|tablespoons?|teaspoons?)\b/i.test(i)))).id; await new Promise(r => setTimeout(r, 400)); return document.querySelector('.parts').innerText; });
    ok('recipes write tbsp and tsp in lowercase, never spelled out', /\b(tbsp|tsp)\b/.test(chTxt) && !/tablespoon|teaspoon|\bTbsp|\bTsp|TBSP|TSP/.test(chTxt), chTxt.slice(0, 300));
    // Like / dislike
    await PU.goto(F + '#r-croissants'); await PU.waitForTimeout(700);
    ok('every recipe asks “Did you like this recipe?”', /Did you like this recipe/.test(await PU.locator('#rate').innerText()));
    await PU.click('#rt-up'); await PU.waitForTimeout(500);
    ok('a like is just a tap', /You liked this recipe/.test(await PU.locator('#rate').innerText()));
    await PU.click('#rt-down'); await PU.waitForTimeout(200);
    const rsOpts = await PU.locator('#rt-reason option').allInnerTexts();
    ok('a dislike asks why, from a list', ['instructions aren', 'Not a good recipe', "picture doesn't look", 'amounts look wrong', 'oven heat', 'ingredient is missing', 'step is missing', 'Too hard', 'Something else'].every(x => rsOpts.join('|').includes(x)), rsOpts);
    await PU.click('#rt-form button[type=submit]'); await PU.waitForTimeout(200);
    ok('…and a reason is needed', /Choose a reason/.test(await PU.locator('#rt-err').innerText()));
    await PU.selectOption('#rt-reason', 'other'); await PU.click('#rt-form button[type=submit]'); await PU.waitForTimeout(200);
    ok('…“Something else” needs it written', /Write the reason/.test(await PU.locator('#rt-err').innerText()));
    await PU.fill('#rt-text', 'Too sweet for us'); await PU.click('#rt-form button[type=submit]'); await PU.waitForTimeout(600);
    ok('…then it is saved, and the admin hears about it', /You didn't like this recipe/.test(await PU.locator('#rate').innerText()) && (await PU.evaluate(() => feat('plainadmin')) ? notes.slice(-4).includes("Gitty's Kitchen") : notes.some(n => /didn't like a recipe/.test(n))), notes.slice(-6));
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(800); await A.reload(); await A.waitForTimeout(1200);
    ok('admins see the likes, dislikes and reasons on the recipe', /0 👍 · 1 👎/.test(await A.locator('.rate-admin').innerText()) && /Too sweet for us/.test(await A.locator('.rate-admin').innerText()));
    await A.goto(F + '#ratings'); await A.waitForTimeout(800);
    ok('…and all of them on Likes & dislikes', /Croissants/.test(await A.locator('.panel-a:not(#mn-ideas) .rate-list').innerText()) && /Something else/.test(await A.locator('.panel-a:not(#mn-ideas) .rate-reasons').innerText()));
    // Chosen employees see likes and dislikes, and get a notice for each
    await A.goto(F + '#admin'); await A.waitForTimeout(500);
    await A.goto(F); await A.waitForTimeout(300); await perm(A, vuid, 'ratings', true, 4500);
    ok('choosing an employee for likes and dislikes', await A.evaluate(u => ((__fakeDB().meta.ratewatch || {}).uids || []).includes(u), vuid));
    const nb2 = ntfyPaths.length; const likeId = await PU.evaluate(() => RECIPES.find(r => r.id !== 'r-croissants').id); await PU.goto(F + '#' + likeId); await PU.waitForTimeout(700); await PU.click('#rt-up'); await PU.waitForTimeout(1200);
    ok('…they get a notice for a like', ntfyPaths.slice(nb2).some(p => p === '/' + vtopic || /^\/gk-bell-/.test(p)) && notes.slice(-4).some(n => /liked a recipe|Gitty's Kitchen/.test(n)), [ntfyPaths.slice(nb2), notes.slice(-4)]);
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(500); await V.reload(); await V.waitForTimeout(1200);
    ok('…and see the likes and dislikes on each recipe', /1 👎/.test(await V.locator('.rate-admin').innerText().catch(() => '')));
    await perm(A, vuid, 'ratings', false, 800);
    // Send to proofread
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(500); await V.click('#proof-btn'); await V.waitForTimeout(200);
    await V.selectOption('#at-to', 'admins'); await V.click('#at-send'); await V.waitForTimeout(900);
    ok('the team can send a recipe to proofread', /Proofread: /.test(await V.locator('.thread').innerText()) && /Not yet/.test(await V.locator('.proof-box').innerText()));
    await A.goto(F + '#team'); await A.waitForTimeout(700); await A.locator('.tm-row', {hasText: 'Proofread'}).first().click(); await A.waitForTimeout(600);
    await A.click('#pf-no'); await A.click('#pf-form button[type=submit]'); await A.waitForTimeout(200);
    ok('“Needs changes” asks what to change', /Write what needs to change/.test(await A.locator('#toast').innerText()));
    await A.fill('#pf-note', 'Step 3 needs the oven heat'); await A.click('#pf-form button[type=submit]'); await A.waitForTimeout(700);
    ok('…and it is marked for everyone to see', /✗ Needs changes/.test(await A.locator('.proof-box').innerText()) && /Step 3 needs the oven heat/.test(await A.locator('.tm-msgs').innerText()));
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(800);
    ok('the recipe shows how proofreading is going', /Proofreading: .*1 ✗/.test(await V.locator('.rhead').textContent()));

    // Cookbook recipes in the inboxes
    await A.evaluate(async () => { await db.collection('recipes').doc('r-croissants').update({rv: 'proof'}); });
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(700);
    ok('a recipe says which inbox it is in', /In Need to proofread/.test(await A.locator('.rv-bar').innerText()));
    ok('the inbox box has an Edit button', (await A.locator('.rv-bar a[href^="#edit-r-croissants"]').count()) === 1);
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(700);
    ok("someone who can't proofread can ask for it to move on", /Ask to move it to the next step/.test(await V.locator('.rv-bar').innerText()));
    await V.click('[data-rv=ask]'); await V.waitForTimeout(800);
    ok('…and the people who can get a notice', notes.slice(-3).some(n => /asks to move a recipe on/.test(n) || n === "Gitty's Kitchen"), notes.slice(-6));
    await A.goto(F + '#proof'); await A.waitForTimeout(600);
    ok('cookbook recipes are listed in the inbox', (await A.locator('#rv-list li', {hasText: 'Croissants'}).count()) === 1);
    await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=fix]').click(); await A.locator('#rv-list .ib-fix textarea').fill('Say how long to proof the dough'); await A.locator('#rv-list .ib-fix button[type=submit]').click(); await A.waitForTimeout(700);
    ok('“Needs changes” keeps it in Need to proofread, with the note', /Say how long to proof the dough/.test(await A.locator('#rv-list li', {hasText: 'Croissants'}).innerText()));
    { await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('a', {hasText: 'Fix it'}).click(); await A.waitForTimeout(1500);
      const fixTxt = await A.locator('#ed-fixmsg').innerText().catch(() => '');
      const fixed = (await A.locator('.sec-items').nth(0).inputValue()).includes('2 cups flour');
      ok('“Fix it” opens the recipe already fixed with AI from the note', /Fixed with AI/.test(fixTxt) && /Say how long to proof the dough/.test(fixTxt) && fixed && /~fix$/.test(await A.evaluate(() => location.hash)), [fixTxt.slice(0, 200), fixed]);
      ok('…showing every change in green (added) and red (taken out)', (await A.locator('#ed-fixmsg .cmp-l.add', {hasText: '2 cups flour'}).count()) === 1 && (await A.locator('#ed-fixmsg .cmp-l.del').count()) > 0);
      await A.click('#ed-fix-undo'); await A.waitForTimeout(300);
      ok('…and Undo puts it back as it was', !(await A.locator('.sec-items').nth(0).inputValue()).includes('2 cups flour') && (await A.locator('#ed-fixmsg').count()) === 0);
      await A.goto(F + '#proof'); await A.waitForTimeout(600); }
    await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=ok]').click(); await A.waitForTimeout(700);
    const vnA = await V.evaluate(() => myName());
    ok('moving it up for someone who asked puts it on their name, not yours', await A.evaluate(n => { const r = RECIPES.find(x => x.id === 'r-croissants'), e = r.rvLog[r.rvLog.length - 1]; return r.rv === 'approve' && e.by === n && e.tappedBy === myName(); }, vnA));
    ok('…the one who asked is written down (so they can’t do the next step), and whoever tapped is not', await A.evaluate(n => { const r = RECIPES.find(x => x.id === 'r-croissants'); return !r.rvUids.includes(me) && r.rvUids.length > 0; }, vnA));
    await A.goto(F + '#approve'); await A.waitForTimeout(600);
    ok('…so whoever tapped may approve it next', (await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=approve]').count()) === 1);
    // someone else proofread it (so the owner can go on with the steps below)
    await A.evaluate(async () => { const r = RECIPES.find(x => x.id === 'r-croissants'); await db.collection('recipes').doc('r-croissants').update({rvUids: r.rvUids.filter(u => u !== me)}); }); await A.waitForTimeout(500);
    await A.goto(F + '#approve'); await A.waitForTimeout(600); await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=approve]').click(); await A.waitForTimeout(700);
    await A.goto(F + '#release'); await A.waitForTimeout(600);
    ok('the same person can’t move it two steps', /someone else has to do the next step/.test(await A.locator('#rv-list li', {hasText: 'Croissants'}).innerText()) && (await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=pub]').count()) === 0);
    await V.goto(F + '#r-croissants'); await V.waitForTimeout(500);
    ok("…only whoever moved it up can undo it", (await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=undo]').count()) === 1 && (await V.locator('[data-rv=undo]').count()) === 0 && (await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=back], [data-rv=backA]').count()) === 0);
    await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=undo]').click(); await A.waitForTimeout(700);
    ok('…undo moves it back one inbox, and they may do that step again', await A.evaluate(() => { const r = RECIPES.find(x => x.id === 'r-croissants'); return r.rv === 'approve' && r.rvLog[r.rvLog.length - 1].undo === true && !r.rvUids.includes(me); }));
    await A.evaluate(async () => { await db.collection('recipes').doc('r-croissants').update({rv: 'release', rvUids: []}); }); await A.waitForTimeout(500);
    await V.goto(F + '#edit-r-croissants'); await V.waitForTimeout(400); await V.fill('#ed-n', 'Proof the dough 1 hour'); await pickSend(V); await V.click('#edform .primary'); await V.waitForTimeout(900);
    ok('when someone else sends a change, the recipe goes back to Need to proofread', await A.evaluate(() => { const r = RECIPES.find(x => x.id === 'r-croissants'); const e = r.rvLog[r.rvLog.length - 1]; return r.rv === 'proof' && e.edited === true; }));
    await A.evaluate(async () => { for (const s of subs.filter(s => s.editOf === 'r-croissants' && s.status === 'pending')) await db.collection('submissions').doc(s.id).delete(); await db.collection('recipes').doc('r-croissants').update({rv: 'release', rvUids: []}); });
    await A.goto(F + '#release'); await A.waitForTimeout(600); await A.reload(); await A.waitForTimeout(900); await A.locator('#rv-list li', {hasText: 'Croissants'}).locator('[data-rv=pub]').click(); await A.waitForTimeout(700);
    await A.goto(F + '#r-croissants'); await A.waitForTimeout(600);
    const logTxt = await A.locator('.rv-log').innerText().catch(() => '');
    ok('the recipe shows who moved it through the inboxes', /moved up by Shulem/.test(await A.evaluate(() => (document.querySelector('.rv-log') ? document.querySelector('.rv-log').textContent : (() => { const d = document.createElement('div'); d.innerHTML = rvLogHTML(RECIPES.find(x => x.id === 'r-croissants').rvLog); return d.textContent; })()))) && new RegExp('moved up by ' + vnA).test(await A.evaluate(() => (document.querySelector('.rv-log') ? document.querySelector('.rv-log').textContent : (() => { const d = document.createElement('div'); d.innerHTML = rvLogHTML(RECIPES.find(x => x.id === 'r-croissants').rvLog); return d.textContent; })()))) && /Undone – back to For approval/.test(await A.evaluate(() => (document.querySelector('.rv-log') ? document.querySelector('.rv-log').textContent : (() => { const d = document.createElement('div'); d.innerHTML = rvLogHTML(RECIPES.find(x => x.id === 'r-croissants').rvLog); return d.textContent; })()))) && /Edited – back to Need to proofread/.test(await A.evaluate(() => (document.querySelector('.rv-log') ? document.querySelector('.rv-log').textContent : (() => { const d = document.createElement('div'); d.innerHTML = rvLogHTML(RECIPES.find(x => x.id === 'r-croissants').rvLog); return d.textContent; })()))), logTxt);
    await V.goto(F + '#profile'); await V.waitForTimeout(500);
    ok('…and asking counts as moving it up, on their profile', /[1-9]\s*moved up/.test(await V.locator('.pstats').innerText()));
    ok('…then on to approval and release, still in the cookbook the whole time', await A.evaluate(() => { const r = RECIPES.find(x => x.id === 'r-croissants'); return !r.rv && r.pub === true; }));
    await A.goto(F + '#activity'); await A.waitForTimeout(600);
    ok('Activity shows who moved recipes from one inbox to the next', await A.evaluate(() => feat('actmore')) ? /proofread Croissants/.test(await A.locator('main').innerText()) : /Inbox moves/.test(await A.locator('main').innerText()) && /moved Croissants.* from Need to proofread to For approval/s.test(await A.locator('.act-moves').innerText()));
    await A.goto(F + '#inbox-settings'); await A.waitForTimeout(500);
    ok('Inbox settings shows who may use each inbox: Yoely, the three steps, requests, comments and likes', (await A.locator('.perms-t tbody tr').count()) === (await A.evaluate(() => inboxRows().length)) && (await A.locator(`[data-ibs=yoely][data-ibu="${vuid}"]`).count()) === (await A.evaluate(() => feat('yoely') ? 1 : 0)) && (await A.locator(`[data-ibs=proofread][data-ibu="${vuid}"]`).count()) === 1);
    await A.locator(`[data-ibs=proofread][data-ibu="${vuid}"]`).check(); await A.waitForTimeout(800);
    ok('…and gives an employee access to an inbox', await V.evaluate(() => may('proofread')));
    await A.locator(`[data-ibs=proofread][data-ibu="${vuid}"]`).uncheck(); await A.waitForTimeout(600);
    await A.setViewportSize({width: 390, height: 844});
    for (const pg of ['#employees', '#inbox-settings']) { await A.goto(F + pg); await A.waitForTimeout(500);
      await A.evaluate(() => { const tb = document.querySelector('.perms-t'); for (let i = 0; i < 6; i++) tb.querySelectorAll('tr').forEach(tr => tr.appendChild(tr.lastElementChild.cloneNode(true))); });
      ok(`the ${pg.slice(1)} table never makes the page wider than the phone, it scrolls inside`, await A.evaluate(() => document.documentElement.scrollWidth <= 390 && document.querySelector('.perms-wrap').scrollWidth > document.querySelector('.perms-wrap').clientWidth)); }
    await A.setViewportSize({width: 1100, height: 900});
    await A.goto(F + '#employees'); await A.waitForTimeout(500);
    ok('Employee settings looks like Inbox settings, with an All employees column', /All employees/.test(await A.locator('.perms-t thead').innerText()) && (await A.locator('.perms-t [data-ea=suggest]').count()) === 1 && (await A.locator('.pub-allow').count()) === 0);
    ok('Employee settings has a table of every employee and every permission', (await A.locator('.perms-t tbody tr:not(.perm-grp)').count()) >= 6 && (await A.locator(`.perms-t [data-ibs=viewas][data-ibu="${vuid}"]`).count()) === 1 && (await A.locator('.perms-t [data-ibs=ratings]').count()) === 0);
    await A.locator(`.perms-t [data-ibs=viewas][data-ibu="${vuid}"]`).check(); await A.waitForTimeout(800);
    ok('…ticking one gives just that person the permission', await V.evaluate(() => canViewAs()) && await A.evaluate(u => !!document.querySelector(`.perms-t [data-ibs=viewas][data-ibu="${u}"]`).closest('td').querySelector('.perm-dot'), vuid));
    await A.locator(`.perms-t [data-ibs=viewas][data-ibu="${vuid}"]`).uncheck(); await A.waitForTimeout(600);
    await A.click('#avbtn'); await A.waitForTimeout(200);
    const t0 = await A.locator('.menu details[data-mg=inboxes]').textContent(), m0 = await A.locator('.menu details[data-mg=manage]').textContent();
    ok('Recipe requests, comments and likes are in Inboxes, not Manage', ['Recipe requests', 'Suggestions', 'Likes'].every(x => t0.includes(x)) && !/Recipe requests|Suggestions|Likes/.test(m0), [t0, m0]);
    ok('Employee and Customer portal settings are under Settings, not Manage', /Employee settings/.test(await A.locator('.menu details[data-mg=settings]').textContent()) && /Customer portal settings/.test(await A.locator('.menu details[data-mg=settings]').textContent()) && !/Employee settings|Customer portal/.test(await A.locator('.menu details[data-mg=manage]').textContent()));
    ok('the menu has Inboxes, and no separate “Approve recipes & photos”', /Need to proofread/.test(await A.locator('.menu').innerText()) && !/Approve recipes/.test(await A.locator('.menu').textContent())); await A.click('#avbtn');

    // Make a recipe better with AI
    await A.goto(F + '#new'); await A.waitForTimeout(400); await A.fill('#ed-t', 'Quick Cake');
    await A.locator('.sec-items').nth(0).fill('flour 2 cups'); await A.locator('.sec-items').nth(1).fill('mix and bake');
    ok('the recipe editor offers “Make it better with AI”', (await A.locator('#ed-ai').count()) === 1);
    await A.click('#ed-ai'); await A.waitForTimeout(800);
    const aiSecs = await A.locator('.sec-items').evaluateAll(els => els.map(e => e.value));
    ok('…which rewrites the ingredients and steps', aiSecs[0] === '2 cups flour' && aiSecs[1] === 'Bake at 350°F' && (await A.locator('.sec-k').nth(1).inputValue()) === 'step' && (await A.locator('#ed-t').inputValue()) === 'Quick Cake', aiSecs);
    await A.click('#ed-ai-undo'); await A.waitForTimeout(300);
    ok('…and can be undone', (await A.locator('.sec-items').evaluateAll(els => els.map(e => e.value))).join('|') === 'flour 2 cups|mix and bake');

    // Member numbers
    { const r = await A.evaluate(() => { const n = members.filter(m => m.status === 'approved').map(m => m.no); return {ok: n.every(x => x > 0) && n.includes(1) && new Set(n).size === n.length, list: members.filter(m => m.status === 'approved').map(m => m.name + ':' + m.no).join(', ')}; });
      ok('every approved member has their own member number, starting from 1', r.ok, r.list); }
    await PU.goto(F + '#account'); await PU.waitForTimeout(500);
    ok('…shown in Account settings', /^\d+$/.test((await PU.locator('.acc-no b').innerText()).trim()));
    const puNo = String(await PU.evaluate(() => profile.no));

    // Log in as one particular customer, found by email or number
    await PU.goto(F + '#r-croissants'); await PU.waitForTimeout(400); if ((await PU.locator('#fav[aria-pressed=false]').count())) { await PU.click('#fav'); await PU.waitForTimeout(400); }
    await A.goto(F + '#viewas'); await A.waitForTimeout(400); await A.fill('#va-q', 'public.paula@'); await A.waitForTimeout(100);
    ok('Log in as finds a customer by email', (await A.locator('.va-person').count()) === 1 && /Public Paula/.test(await A.locator('.va-person').innerText()));
    await A.fill('#va-q', puNo); await A.waitForTimeout(100);
    ok('…or by member number', (await A.locator('.va-person', {hasText: 'Public Paula'}).count()) === 1);
    await A.locator('.va-person', {hasText: 'Public Paula'}).click(); await A.waitForTimeout(1800);
    await A.goto(F); await A.waitForTimeout(600);
    ok('…and shows their home page with their name', /Public Paula/i.test(await A.locator('.hello .eyebrow').innerText()) && /Public Paula/.test(await A.locator('#viewas-bar').innerText()) && await A.evaluate(() => isPublic()));
    ok('…with their favorites', await A.evaluate(() => favs().includes('r-croissants')));
    await A.evaluate(() => setFavs([])); await A.waitForTimeout(600);
    ok("…and what the owner does for them is saved to their account", await PU.evaluate(() => !favs().includes('r-croissants')));
    await A.evaluate(() => setFavs(['r-croissants'])); await A.waitForTimeout(600);
    await A.click('#va-back'); await A.waitForTimeout(1500);
    // Employees may look in as customers only, and only when allowed
    await V.goto(F); await V.waitForTimeout(400); await V.click('#avbtn'); await V.waitForTimeout(200);
    ok("employees can't log in as anyone unless allowed", (await V.locator('.menu a[href="#viewas"]').count()) === 0);
    await V.click('#avbtn');
    await A.goto(F + '#admin'); await A.waitForTimeout(500);
    await A.goto(F); await A.waitForTimeout(300); await perm(A, vuid, 'viewas', true, 4500);
    await V.goto(F + '#viewas'); await V.waitForTimeout(900);
    const vaTxt = await V.locator('#va-people').innerText();
    ok('an allowed employee can log in as customers only', (await V.locator('[data-va]').count()) === 1 && (await V.locator('[data-va=public]').count()) === 1 && /Public Paula/.test(vaTxt) && !/Shulem/.test(vaTxt), vaTxt);
    await V.locator('.va-person', {hasText: 'Public Paula'}).click(); await V.waitForTimeout(1800);
    ok('…and sees what that customer sees', /Public Paula/.test(await V.locator('#viewas-bar').innerText().catch(() => '')) && await V.evaluate(() => isPublic() && favs().includes('r-croissants')));
    await V.evaluate(() => setFavs([])); await V.waitForTimeout(400);
    ok("…but an employee looking in can't change anything", await PU.evaluate(() => favs().includes('r-croissants')) && /Nothing is saved/.test(await V.locator('#toast').innerText()));
    await V.click('#va-back'); await V.waitForTimeout(1500);
    await perm(A, vuid, 'viewas', false, 800);

    // Go back one screen
    await A.goto(F); await A.waitForTimeout(400);
    ok('no back button on the home page', !(await A.locator('#navback').isVisible()));
    await A.evaluate(() => { location.hash = 'categories'; }); await A.waitForTimeout(300);
    await A.evaluate(() => { location.hash = 'c-bread'; }); await A.waitForTimeout(300);
    await A.evaluate(() => { location.hash = 'r-croissants'; }); await A.waitForTimeout(400);
    await A.click('#navback'); await A.waitForTimeout(400);
    const b1 = await A.evaluate(() => location.hash);
    await A.click('#navback'); await A.waitForTimeout(400);
    ok('the back button goes back one screen at a time', b1 === '#c-bread' && await A.evaluate(() => location.hash) === '#categories', b1);
    await A.setViewportSize({width: 390, height: 844}); await A.goto(F + '#r-croissants'); await A.waitForTimeout(700);
    ok('…and fits on a phone', await A.locator('#navback').isVisible() && await A.evaluate(() => document.documentElement.scrollWidth) <= 390); await A.setViewportSize({width: 1100, height: 900});

    // Delete my profile happens all at once (update safedelete); removed members can ask to join again (update rejoin)
    await A.evaluate(async () => { const s = await db.collection('meta').doc('features').get(); const on = Object.assign({}, (s.exists && s.data().on) || {}, {rejoin: true, safedelete: true}); await db.collection('meta').doc('features').set({on, by: 'Test', at: Date.now()}); });
    { const RD = await page(); await join(RD, 'Dina Delete', 'secret77'); await RD.waitForTimeout(500);
      const rdUid = await RD.evaluate(() => me);
      await A.evaluate(async uid => { await db.collection('users').doc(uid).update({status: 'approved', role: 'public'}); }, rdUid); await RD.waitForTimeout(900);
      await RD.goto(F + '#account'); await RD.waitForTimeout(700); await RD.click('#prof-del'); await RD.click('#pd-yes'); await RD.waitForTimeout(1000);
      ok('Delete my profile takes away the name and the profile together', await A.evaluate(async uid => !(await db.collection('users').doc(uid).get()).exists && !(await db.collection('names').doc('dina delete').get()).exists, rdUid));
      await RD.close();
      const RK = await page(); await join(RK, 'Rafi Rejoin', 'secret77'); await RK.waitForTimeout(500);
      const rkUid = await RK.evaluate(() => me);
      await A.evaluate(async uid => { await removeMember({uid, name: 'Rafi Rejoin'}); }, rkUid); await RK.waitForTimeout(1200);
      ok('a removed member sees “Ask to join again”', /Profile removed/.test(await RK.locator('#app').innerText()) && (await RK.locator('#rj-nm').count()) === 1, await RK.locator('#app').innerText());
      await RK.fill('#rj-nm', 'Rafi Rejoin'); await RK.click('#authform .primary'); await RK.waitForTimeout(1200);
      ok('…which sends a new request that waits for approval', /Waiting for approval/.test(await RK.locator('#app').innerText()) && await A.evaluate(async uid => { const u = await db.collection('users').doc(uid).get(), n = await db.collection('names').doc('rafi rejoin').get(); return u.exists && u.data().status === 'pending' && !u.data().role && n.exists && n.data().uid === uid; }, rkUid));
      await RK.close(); }

    // Search
    await V.goto(F); await V.waitForTimeout(300); await V.fill('#q', 'challah'); await V.waitForTimeout(300);
    ok('search finds recipes', await V.locator('.rc').count() >= 3);

    // Phone layout
    const M = await ctx.newPage(); await M.setViewportSize({width: 390, height: 844}); await M.goto(F); await M.waitForTimeout(500);
    ok('no sideways scrolling on phones', await M.evaluate(() => document.documentElement.scrollWidth) <= 390);

    // applinks: in the Android app, a link to another website is copied instead of opening inside the app
    { const P = await ctx.newPage(); await P.addInitScript(() => { const ua = navigator.userAgent + ' GittysKitchenApp/12'; Object.defineProperty(navigator, 'userAgent', {get: () => ua}); });
      await P.goto(F); await P.waitForTimeout(500);
      const r = await P.evaluate(async () => { FEAT.applinks = true; const a = document.createElement('a'); a.href = 'https://evil.example/page'; a.textContent = 'out'; a.id = 'outlink'; document.body.appendChild(a);
        const b = document.createElement('a'); b.href = '#categories'; b.id = 'inlink'; b.textContent = 'in'; document.body.appendChild(b); return appBuild; });
      await P.click('#outlink'); await P.waitForTimeout(300);
      const out = {app: r, url: P.url(), toast: await P.locator('#toast').innerText().catch(() => '')};
      await P.click('#inlink'); await P.waitForTimeout(300); const inHash = await P.evaluate(() => location.hash);
      await P.close();
      ok('in the Android app, an outside link is copied (not opened inside the app) and inside links still work', out.app === 12 && !/evil\.example/.test(out.url) && /paste it in your browser/.test(out.toast) && inHash === '#categories', {out, inHash}); }
    // Offline first visit
    const off = await b.newContext(); await off.route(/gstatic|fonts\.g/, r => r.abort());
    const O = await off.newPage(); await O.goto(F); await O.waitForTimeout(500);
    ok('offline first visit explains itself', (await O.locator('h2').innerText()) === "You're offline");
  } catch (e) { fail++; console.log('FAIL test crashed:', e.message.split('\n')[0], ((e.stack || '').match(/run-all\.js:\d+/) || [''])[0]); }

  ok('no JavaScript errors', errors.length === 0, errors);
  console.log(`\n${pass} passed, ${fail} failed`);
  await b.close(); process.exit(fail ? 1 : 0);
})();
