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

## Releasing a change — only every 3 hours (owner's rule, after GitHub suspended his account)
NEVER push to `main` yourself. `main` publishes the site, deploys the rules and runs data changes; to keep GitHub
activity low, releases are at least 3 hours apart: the owner's scheduled tasks "Publish Gitty's Kitchen updates" (every hour at :57)
and "Publish Gitty's Kitchen updates (half past)" (every hour at :27) check every half hour; if nothing was released in the last
3 hours they run the tests and fast-forward `main` to `next`, otherwise they wait until 3 hours have passed since the last release.
HOLD WHILE WORKING (owner's rule): while you're in the middle of a piece of work, put a hold on releases so what's already
waiting on `next` goes out together with it instead of the new work having to wait 3 more hours. Start of work:
`git tag -f -a release-hold -m "<what you're doing>" origin/next && git push -f origin refs/tags/release-hold` (a tag push
starts no workflows). When you push the finished work, lift it in the same push: `git push --atomic origin next :refs/tags/release-hold`.
If you stop without pushing, delete it: `git push origin :refs/tags/release-hold`. The publishing tasks wait while the hold is
under 3 hours old and ignore an older one.
1. Work on branch `next` (create it from `origin/main` if it doesn't exist). Edit `index.html`, with a new `UPDATES` entry and
`feat()` switch for the update. 2. Bump `WEB_VERSION` in index.html, `"web"` in version.json and `CACHE` in sw.js together.
3. `node tests/run-all.js` must pass. 4. Commit and push to `next` only — one push per finished piece of work, not per step.
5. Tell the owner it goes live within half an hour (or 3 hours after the last release), then waits for his approval in Inboxes → App & web updates.
Keep GitHub activity low: don't trigger workflow runs yourself (no rules-test dispatches, no empty "nudge" commits, no
polling of runs). The publishing task runs the rules test on `next` once, only when firestore.rules changed, before publishing.
Test rule changes locally as far as you can, and say in the commit message that the rules changed. If the owner explicitly asks for something to go live right away, ask him to
confirm that he wants to skip the time slots before pushing to `main`.
The APK only needs rebuilding for native changes; its signing key is NOT in this repo (the owner has it
in Gittys-Kitchen-backup.zip). Never commit keys or the Firebase service account.

## Rules for automated check-ups
Report bugs and suggestions; do not push changes to the live site without the owner's go-ahead.

### Owner decisions — on purpose, do not report these as problems
- When someone asks for a recipe to move up, one employee may both approve and release it (decided 2026-12-06).
- Credited customers are told about a recipe before they can open it ("it's coming", with status updates on request),
  read-only and without a say in publishing (decided 2026-12-06).
