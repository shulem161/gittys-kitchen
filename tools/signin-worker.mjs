// Gitty's Kitchen sign-in helper – a Cloudflare Worker (free plan).
//
// Why: signing in with a name, member number or phone number needs the account's email before anyone is signed in.
// Until now the app fetched a "lock" (the email locked with the password) from the public database, so anyone could
// copy locks and guess weak passwords at home, as fast as they like. This Worker keeps that step private:
//   the app sends { id: "name:gitty schlesinger" | "no:12" | "phone:18455551234", pw }
//   → the Worker reads signin/{id} from Firestore with its own key (nobody else can read that collection)
//   → checks the password with Firebase Authentication (which blocks repeated wrong guesses)
//   → only if the password is right, answers { email }. The app then signs in normally.
// The password is only passed on to Firebase; it is never stored or logged here.
//
// Settings (Cloudflare → Workers → this worker → Settings → Variables):
//   FIREBASE_API_KEY  – the web API key that is already in index.html (public, not a secret)
//   PROJECT_ID        – gittys-kitchen
//   ALLOWED_ORIGIN    – https://shulem161.github.io
//   SERVICE_ACCOUNT   – SECRET: the Firebase service-account JSON for a key that may only READ Firestore
//                       (paste it straight into Cloudflare as an encrypted secret – never into chat or GitHub)

const MAX_TRIES = 10, WINDOW_MS = 10 * 60 * 1000;   // per visitor (IP), per Worker instance – Firebase also limits per account
const tries = new Map();
let cachedToken = null;   // {token, exp}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": origin === env.ALLOWED_ORIGIN ? origin : env.ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return reply({ error: "method" }, 405);
    if (origin !== env.ALLOWED_ORIGIN) return reply({ error: "origin" }, 403);

    // simple per-visitor limit (Cloudflare's own rate-limiting rule can be added on top)
    const ip = req.headers.get("CF-Connecting-IP") || "?", now = Date.now();
    const t = tries.get(ip) || { n: 0, at: now };
    if (now - t.at > WINDOW_MS) { t.n = 0; t.at = now; }
    if (++t.n > MAX_TRIES) { tries.set(ip, t); return reply({ error: "slow" }, 429); }
    tries.set(ip, t);

    let body;
    try { body = await req.json(); } catch (e) { return reply({ error: "bad" }, 400); }
    const id = String(body && body.id || ""), pw = String(body && body.pw || "");
    if (!/^(name:.{1,80}|no:\d{1,7}|phone:\d{10,15})$/.test(id) || !pw || pw.length > 200) return reply({ error: "bad" }, 400);

    let entry;
    try { entry = await readEntry(env, id); } catch (e) { return reply({ error: "server" }, 502); }
    if (!entry) return reply({ error: "unknown" });   // not set up yet for this person: the app uses the old way

    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${env.FIREBASE_API_KEY}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: entry.email, password: pw, returnSecureToken: false }),
    });
    if (r.ok) { tries.set(ip, { n: Math.max(0, t.n - 1), at: t.at }); return reply({ email: entry.email }); }
    let msg = ""; try { msg = ((await r.json()).error || {}).message || ""; } catch (e) {}
    if (/TOO_MANY_ATTEMPTS/.test(msg)) return reply({ error: "slow" }, 429);
    if (/USER_DISABLED/.test(msg)) return reply({ error: "disabled" });
    return reply({ error: "wrong" });   // wrong password – said the same way whatever the reason
  },
};

async function readEntry(env, id) {
  const token = await accessToken(env);
  const url = `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents/signin/${encodeURIComponent(id)}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("firestore " + r.status);
  const f = (await r.json()).fields || {};
  const email = f.email && f.email.stringValue, uid = f.uid && f.uid.stringValue;
  return email && uid ? { email, uid } : null;
}

// A Google access token from the service account (signed JWT → OAuth token), kept until shortly before it expires
async function accessToken(env) {
  if (cachedToken && cachedToken.exp > Date.now() + 60000) return cachedToken.token;
  const sa = JSON.parse(env.SERVICE_ACCOUNT), now = Math.floor(Date.now() / 1000);
  const b64 = o => btoa(typeof o === "string" ? o : String.fromCharCode(...new Uint8Array(o))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + claim));
  const jwt = head + "." + claim + "." + b64(sig);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + jwt,
  });
  if (!r.ok) throw new Error("token " + r.status);
  const j = await r.json();
  cachedToken = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return cachedToken.token;
}
