# Gitty's Kitchen — notes for Claude

Family cookbook web app for Shulem Schlesinger (admin). Live at https://shulem161.github.io/gittys-kitchen/
(GitHub Pages from `main`). The Android app (Gittys-Kitchen.apk) is a WebView that loads that URL.

## Files
- `index.html` — the whole app (HTML/CSS/JS in one file). The built-in recipes are the `BUNDLED` array;
  Firebase settings follow `/*FIREBASE*/`. Edit this file directly. (`preview/` only redirects to the site now.)
- EVERY UPDATE IS THE OWNER'S FIRST: add an entry at the top of the `UPDATES` list in index.html
  ([key, version, date, title, what it does, false]) and put the new behaviour behind `feat("key")`, keeping the old
  behaviour when it's off. The owner sees all updates at once; admins, employees and customers get one only after he
  approves it in Inboxes → App & web updates (stored in `meta/features.on`). Never approve for him.
  Pushing index.html runs `.github/workflows/notify-updates.yml` (`tools/notify-updates.js`), which alerts his phone about new
  waiting updates once each (`meta/updnotified`).
- `sw.js` (offline cache), `manifest.webmanifest`, `icon-*.png` — installable web app.
- `version.json` — drives the in-app "Update now" / "Download update" bar.
- `firestore.rules` — Firestore security rules. Pushing a change deploys it automatically
  (`.github/workflows/firebase-rules.yml`, secret `FIREBASE_SERVICE_ACCOUNT`).
- `data-changes/NNN-*.js` — one-time changes to the live Firestore data (e.g. moving recipes between
  categories). Pushing a new file runs it once via `.github/workflows/data-changes.yml`; results show as
  notices on the run. Applied changes are recorded in `meta/dataChanges`. A data change affects everyone at once —
  ask the owner before adding one for an update he hasn't approved.
- `tests/run-all.js` — end-to-end checks against a Firebase stand-in. Run before every push.

## Data (Firebase project `gittys-kitchen`, Firestore)
`names/{lowercased name}` → uid · `users/{uid}` {name,status: pending|approved|denied,favs} ·
`recipes/{id}` (admin writes; `deleted:true` = removed; `cover` thumb) · `submissions/{id}` (member recipes
and suggested changes, `editOf` = recipe id) · `photos/{id}` (base64 JPEG `img` + `thumb`, status).
Admin = whoever owns `names/shulem schlesinger`. Notifications: ntfy.sh topic in `NTFY_TOPIC`.

## Releasing a change (owner's rule, changed 2026-12-29: no scheduled publishing tasks, no waiting period)
`main` publishes the site, deploys the rules and runs data changes. There are no publishing tasks any more: when the work is
finished and ALL tests pass, Claude puts it online right away itself.
1. Work on branch `next` (create it from `origin/main` if it doesn't exist). Edit `index.html`, with a new `UPDATES` entry and
`feat()` switch for the update. 2. Bump `WEB_VERSION` in index.html, `"web"` in version.json and `CACHE` in sw.js together.
3. `node tests/run-all.js` must pass (run it in the background; 10–20 minutes). If firestore.rules changed, run the rules test once
(`gh workflow run rules-test.yml --ref next`) and read its result before going on.
4. Push once: `git push origin next` and `git push origin next:main` (fast-forward only, never force). Check the "pages build and
deployment" run once, then tell the owner it's live and that it waits for his approval in Inboxes → App & web updates.
Working on several changes? Keep them on `next` and push to `main` once at the end, so they go out together. If the owner asked to see
something before it goes online, wait for his yes.
Keep GitHub activity low (GitHub once suspended his account): one push per finished piece of work, no empty "nudge" commits, no
polling of runs. Say in the commit message when the rules changed.
The APK only needs rebuilding for native changes; its signing key is NOT in this repo (the owner has it
in Gittys-Kitchen-backup.zip). Never commit keys or the Firebase service account.

## Rules for automated check-ups
Report bugs and suggestions; do not push changes to the live site without the owner's go-ahead.

### Owner decisions — on purpose, do not report these as problems
- When someone asks for a recipe to move up, one employee may both approve and release it (decided 2026-12-06).
- Credited customers are told about a recipe before they can open it ("it's coming", with status updates on request),
  read-only and without a say in publishing (decided 2026-12-06).
