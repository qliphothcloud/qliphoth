// Qliphoth site server: the website (web/index.html), the private owner panel (/owner-<key>) and the $QLIPHOTH token engine
// (post the CA, buy back & burn for dollars, dev burn all). It never holds a key: every transaction is signed by the owner's wallet.
// The compute node (server/main.js) is a separate process on its own host.
//   PORT 8790 · DATA ./data · RPC_URL · CHAIN_ID 4663 · ETH_USD (override) · BURN_MAX_USD 5000 · SECURE_COOKIE=1 behind https
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { createToken } from "./token.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const DATA = path.resolve(process.env.DATA || path.join(HERE, "data"));
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
const token = createToken({ dataDir: DATA });
const PORT = Number(process.env.PORT || 8790), HOST = process.env.HOST || "127.0.0.1";
// ---------- the USDG vault (deployed from the panel by the owner's wallet) ----------
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", VAULT_FILE = path.join(DATA, "vault.json"), VAULT_ENV = path.join(DATA, "vault.env");
const RPC_PUBLIC = process.env.NODE_CHAIN_RPC || "https://rpc.mainnet.chain.robinhood.com";
const vaultInfo = () => { try { return JSON.parse(fs.readFileSync(VAULT_FILE, "utf8")); } catch { return null; } };
const ART = JSON.parse(fs.readFileSync(path.join(HERE, "vault-artifact.json"), "utf8"));
async function saveVault(hash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(hash || ""))) throw fail("Send the deploy transaction hash.");
  let rc = null; for (let i = 0; i < 40 && !rc; i++) { rc = await token.provider.getTransactionReceipt(hash).catch(() => null); if (!rc) await new Promise((r) => setTimeout(r, 1500)); }
  if (!rc || rc.status !== 1 || !rc.contractAddress) throw fail("That transaction did not deploy a contract.");
  const tx = await token.provider.getTransaction(hash);
  if (!tx || String(tx.data).toLowerCase().slice(0, ART.bytecode.length) !== ART.bytecode.toLowerCase()) throw fail("That contract is not the Qliphoth vault.");
  const v = new ethers.Contract(rc.contractAddress, ["function token() view returns (address)", "function owner() view returns (address)"], token.provider);
  const [tk, owner] = await Promise.all([v.token(), v.owner()]);
  if (tk.toLowerCase() !== USDG.toLowerCase()) throw fail("That vault does not take USDG.");
  const info = { chainId: token.chainId, vault: ethers.getAddress(rc.contractAddress), token: USDG, owner: ethers.getAddress(owner), block: rc.blockNumber, tx: hash, at: new Date().toISOString() };
  const w = (f, txt) => { const t = f + ".tmp"; fs.writeFileSync(t, txt, { mode: 0o600 }); fs.renameSync(t, f); };
  w(VAULT_FILE, JSON.stringify(info, null, 1));
  // read by qliphoth-node (EnvironmentFile); writing it restarts the node through qliphoth-vault.path
  w(VAULT_ENV, [`QLIPHOTH_CHAIN_RPC=${RPC_PUBLIC}`, `QLIPHOTH_CHAIN_ID=${info.chainId}`, `QLIPHOTH_VAULT=${info.vault}`, `QLIPHOTH_VAULT_FROM=${info.block}`, `QLIPHOTH_TOKEN=${USDG}`, ""].join("\n"));
  return info;
}
let pageCache = { at: 0, v: null };
const page = () => {
  const st = fs.statSync(path.join(ROOT, "web", "index.html")).mtimeMs, vi = vaultInfo(), key = st + ":" + (vi?.vault || "");
  if (pageCache.at === key) return pageCache.v;
  let html = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");
  if (vi?.vault) html = html.split("'__VAULT__'").join(`'${vi.vault}'`);
  return (pageCache = { at: key, v: html }).v;
};

// ---------- wallet sign-in (a signed message, no transaction) ----------
const COOKIE = "q_s", nonces = new Map();
const SESS_FILE = path.join(DATA, "sessions.json");
const sessions = new Map(Object.entries((() => { try { return JSON.parse(fs.readFileSync(SESS_FILE, "utf8")); } catch { return {}; } })()));
const saveSessions = () => { const now = Date.now(), o = {}; for (const [k, v] of sessions) if (v.exp > now) o[k] = v; const tmp = SESS_FILE + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(tmp, SESS_FILE); };
const hash = (t) => crypto.createHash("sha256").update(t).digest("hex");
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
function nonce(wallet) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(wallet || ""))) throw fail("Connect a wallet first.");
  const n = crypto.randomBytes(16).toString("hex"), w = wallet.toLowerCase();
  const message = `Qliphoth owner panel\n\nSign to sign in. This is free and sends nothing.\n\nWallet: ${w}\nNonce: ${n}`;
  for (const [k, v] of nonces) if (v.exp < Date.now()) nonces.delete(k);
  nonces.set(n, { w, message, exp: Date.now() + 5 * 60_000 });
  return { nonce: n, message };
}
function verify(wallet, n, sig) {
  const r = nonces.get(String(n)); nonces.delete(String(n));
  if (!r || r.exp < Date.now() || r.w !== String(wallet).toLowerCase()) throw fail("Sign-in expired. Try again.", 401);
  let who; try { who = ethers.verifyMessage(r.message, String(sig)).toLowerCase(); } catch { who = ""; }
  if (who !== r.w) throw fail("That signature is not from this wallet.", 401);
  const t = crypto.randomBytes(32).toString("hex"); sessions.set(hash(t), { w: who, exp: Date.now() + 30 * 864e5 }); saveSessions();
  return t;
}
const tokenOf = (req) => (new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})`).exec(req.headers.cookie || "") || [])[1];
const who = (req) => { const t = tokenOf(req), s = t && sessions.get(hash(t)); return s && s.exp > Date.now() ? s.w : null; };

// ---------- http ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".webp": "image/webp", ".json": "application/json" };
const send = (res, status, obj, headers = {}) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }); res.end(JSON.stringify(obj)); };
const SEC = { "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", "x-frame-options": "DENY" };
function file(res, p, extra = {}) {
  fs.readFile(p, (e, buf) => {
    if (e) { res.writeHead(404, { "content-type": "text/plain", ...SEC }); return res.end("Not found"); }
    res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream", "cache-control": "no-cache", ...SEC, ...extra }); res.end(buf);
  });
}
const body = (req) => new Promise((ok, no) => { let n = 0, d = ""; req.on("data", (c) => { n += c.length; if (n > 16_384) { no(fail("Body too large.", 413)); req.destroy(); } else d += c; }); req.on("end", () => { try { ok(d ? JSON.parse(d) : {}); } catch { no(fail("Body must be JSON.")); } }); });

// per-address request budget for the API
const hits = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60_000).unref();
const ipOf = (req) => { const ra = req.socket.remoteAddress || ""; const loop = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(ra); return (loop && String(req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || ra; };
const limited = (req) => { const k = ipOf(req), now = Date.now(); let h = hits.get(k); if (!h || h.reset < now) hits.set(k, (h = { n: 0, reset: now + 60_000 })); return ++h.n > 120; };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), p = decodeURIComponent(url.pathname), k = `${req.method} ${p}`;
  try {
    // pages
    if (req.method === "GET" && (p === "/" || p === "/index.html" || /^\/(docs|fund|scan)(\/[\w-]+)?\/?$/.test(p))) { res.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-cache", ...SEC }); return res.end(page()); }
    if (req.method === "GET" && p === "/owner-" + token.panelKey()) return file(res, path.join(HERE, "panel.html"), { "x-robots-tag": "noindex" });
    if (req.method === "GET" && p === "/wallet.js") return file(res, path.join(HERE, "wallet.js"));
    if (req.method === "GET" && p === "/favicon.png") return file(res, path.join(ROOT, "web", "assets", "favicon-64.png"));
    if (req.method === "GET" && p === "/og.png") return file(res, path.join(ROOT, "web", "assets", "og.png"));
    if (req.method === "GET" && (p === "/apple-touch-icon.png" || p === "/favicon.ico")) return file(res, path.join(ROOT, "web", "assets", p === "/favicon.ico" ? "favicon-64.png" : "apple-touch-icon.png"));
    if (req.method === "GET" && p === "/robots.txt") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("User-agent: *\nDisallow: /owner-\n"); }
    if (!p.startsWith("/api/")) { res.writeHead(404, { "content-type": "text/plain", ...SEC }); return res.end("Not found"); }

    // api
    if (limited(req)) return send(res, 429, { error: "Too many requests. Slow down." });
    if (k === "GET /api/token") return send(res, 200, await token.publicView().catch(() => ({ live: false })));
    if (k === "POST /api/auth/nonce") return send(res, 200, nonce((await body(req)).wallet));
    if (k === "POST /api/auth/verify") { const b = await body(req), t = verify(b.wallet, b.nonce, b.signature); return send(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=${t}; Path=/; Max-Age=${30 * 86400}; HttpOnly; SameSite=Strict${req.headers["x-forwarded-proto"] === "https" || process.env.SECURE_COOKIE === "1" ? "; Secure" : ""}` }); }
    if (k === "POST /api/auth/logout") { const t = tokenOf(req); if (t) { sessions.delete(hash(t)); saveSessions(); } return send(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict` }); }
    if (k.startsWith("GET /api/panel/") || k.startsWith("POST /api/panel/")) {
      const w = who(req); if (!w) return send(res, 401, { error: "Sign in with your wallet first." });
      const b = req.method === "POST" ? await body(req) : {};
      // the private panel address is the key: any wallet signed in from that page may use it
      const owner = String(req.headers["x-panel-key"] || "") === token.panelKey() || await token.isOwner(w);
      if (k === "GET /api/panel/me") { const c = token.config(); return send(res, 200, { wallet: w, owner, claimable: false, ownersSet: true, chainId: token.chainId, ca: c.ca || null, symbol: c.symbol, route: c.route || null, practice: false, vault: vaultInfo() }); }
      if (!owner) return send(res, 403, { error: "This wallet is not an owner of the panel." });
      if (k === "POST /api/panel/ca") return send(res, 200, await token.setCa(b.ca, w));
      if (k === "POST /api/panel/quote") return send(res, 200, await token.quote(b.usd, w));
      if (k === "POST /api/panel/devburn") return send(res, 200, await token.devBurnTx(w));
      if (k === "POST /api/panel/record") return send(res, 200, await token.recordBurn(b.hash));
      if (k === "GET /api/panel/vault-bytecode") return send(res, 200, { bytecode: ART.bytecode, token: USDG });
      if (k === "POST /api/panel/vault") return send(res, 200, await saveVault(b.hash));
      return send(res, 404, { error: "Not found." });
    }
    return send(res, 404, { error: "Not found." });
  } catch (e) {
    if (!e.status) console.error(e);
    return send(res, e.status || 500, { error: e.status ? e.message : "Server error." });
  }
});
server.listen(PORT, HOST, () => console.log(`qliphoth site on http://${HOST}:${PORT} · panel /owner-<key> (key in ${path.join(DATA, "token", "panel.json")})`));
