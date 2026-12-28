// Checks tools/signin-worker.js with stand-ins for Google's token, Firestore and sign-in services.
// Run: node tests/signin-worker-test.mjs
import { generateKeyPairSync, createVerify } from "node:crypto";
import worker from "../tools/signin-worker.mjs";

let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log("PASS", name); } else { fail++; console.log("FAIL", name, "→", JSON.stringify(info)); } };

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = {
  FIREBASE_API_KEY: "test-api-key", PROJECT_ID: "gittys-kitchen", ALLOWED_ORIGIN: "https://shulem161.github.io",
  SERVICE_ACCOUNT: JSON.stringify({ client_email: "reader@gittys-kitchen.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }),
};
const DB = { "signin/name:gitty schlesinger": { uid: "u1", email: "gitty@example.com" }, "signin/no:12": { uid: "u1", email: "gitty@example.com" } };
const PW = { "gitty@example.com": "right password" };
const seen = { jwtOk: null, fsAuth: null, signins: 0 };

globalThis.fetch = async (url, opt = {}) => {
  url = String(url);
  if (url === "https://oauth2.googleapis.com/token") {
    const jwt = decodeURIComponent(String(opt.body).split("assertion=")[1]); const [h, c, s] = jwt.split(".");
    const v = createVerify("RSA-SHA256"); v.update(h + "." + c);
    seen.jwtOk = v.verify(publicKey, Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64")) && JSON.parse(Buffer.from(c, "base64url")).scope.includes("datastore");
    return new Response(JSON.stringify({ access_token: "tok123", expires_in: 3600 }));
  }
  if (url.startsWith("https://firestore.googleapis.com/")) {
    seen.fsAuth = (opt.headers || {}).Authorization;
    const id = decodeURIComponent(url.split("/documents/")[1]);
    const d = DB[id]; if (!d) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ fields: { uid: { stringValue: d.uid }, email: { stringValue: d.email } } }));
  }
  if (url.startsWith("https://identitytoolkit.googleapis.com/")) {
    seen.signins++; const b = JSON.parse(opt.body);
    if (!url.endsWith("key=test-api-key")) return new Response(JSON.stringify({ error: { message: "API_KEY_INVALID" } }), { status: 400 });
    if (PW[b.email] === b.password) return new Response(JSON.stringify({ localId: "u1" }));
    return new Response(JSON.stringify({ error: { message: "INVALID_LOGIN_CREDENTIALS" } }), { status: 400 });
  }
  throw new Error("unexpected fetch " + url);
};

let ipN = 0;
const call = async (body, { origin = env.ALLOWED_ORIGIN, method = "POST", ip } = {}) => {
  const req = new Request("https://signin.example.workers.dev/", { method, headers: { "Content-Type": "application/json", Origin: origin, "CF-Connecting-IP": ip || ("10.0.0." + (++ipN)) }, body: method === "POST" ? JSON.stringify(body) : undefined });
  const r = await worker.fetch(req, env); let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, j, cors: r.headers.get("Access-Control-Allow-Origin") };
};

let r = await call({ id: "name:gitty schlesinger", pw: "right password" });
ok("right name and password → the email", r.status === 200 && r.j.email === "gitty@example.com" && r.cors === env.ALLOWED_ORIGIN, r);
ok("…its Google login token is properly signed for reading Firestore", seen.jwtOk === true && seen.fsAuth === "Bearer tok123", seen);
r = await call({ id: "no:12", pw: "right password" });
ok("right member number and password → the email", r.j && r.j.email === "gitty@example.com", r);
r = await call({ id: "name:gitty schlesinger", pw: "wrong" });
ok("wrong password → no email, just “wrong”", r.j && r.j.error === "wrong" && !r.j.email, r);
r = await call({ id: "name:nobody here", pw: "anything" });
ok("someone not set up yet → “unknown” (the app falls back to the old way)", r.j && r.j.error === "unknown" && !r.j.email, r);
const before = seen.signins; r = await call({ id: "name:nobody here", pw: "anything" });
ok("…and no password check is even tried for them", seen.signins === before, seen);
r = await call({ id: "name:gitty schlesinger", pw: "right password" }, { origin: "https://evil.example" });
ok("another website can't use it", r.status === 403 && !(r.j && r.j.email), r);
r = await call({ id: "users/u1", pw: "x" });
ok("only name:, no: and phone: lookups are allowed", r.status === 400, r);
r = await call(null, { method: "GET" });
ok("only POST", r.status === 405, r);
let last; for (let i = 0; i < 11; i++) last = await call({ id: "name:gitty schlesinger", pw: "guess" + i }, { ip: "10.9.9.9" });
ok("too many tries from one place → told to slow down", last.status === 429 && last.j.error === "slow", last);
r = await new Response(null);   // keep linters quiet
const src = (await import("node:fs")).readFileSync(new URL("../tools/signin-worker.mjs", import.meta.url), "utf8");
ok("the password is never logged or stored", !/console\.(log|error|warn)/.test(src) && !/pw[^=]*\)\s*;?\s*\/\/\s*store/.test(src), {});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
