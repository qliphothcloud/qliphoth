// Website extras: the live burn tracker (read from the chain) and holder seconds (a wallet signature plus a token balance
// check, then the node credits sandbox time). The site never holds a key; the wallet only signs a free message.
//   HOLDER_MIN (tokens, default 500000) · HOLDER_AMOUNT (USDG, default 0.12 = 300 s) · HOLDER_DAY_CAP (USDG, default 6)
//   QLIPHOTH_NODE_LOCAL (default http://127.0.0.1:8787) · QLIPHOTH_INTERNAL_KEY (shared with the node)
import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";

const DEAD = "0x000000000000000000000000000000000000dEaD", ZERO = ethers.ZeroAddress;
const TRANSFER = ethers.id("Transfer(address,address,uint256)");
const STEP = 9_900_000; // the RPC allows 10M blocks per log query

export function createExtras({ token, dataDir, env = process.env }) {
  const provider = token.provider;
  const NODE = (env.QLIPHOTH_NODE_LOCAL || "http://127.0.0.1:8787").replace(/\/$/, "");
  const KEY = env.QLIPHOTH_INTERNAL_KEY || "";
  const MIN = Number(env.HOLDER_MIN || 500000), AMOUNT = String(env.HOLDER_AMOUNT || "0.12"), DAY_CAP = Number(env.HOLDER_DAY_CAP || 6);
  const RATE = 0.0004, SECONDS = Math.round(Number(AMOUNT) / RATE);
  const file = (n) => path.join(dataDir, n);
  const read = (n, d) => { try { return JSON.parse(fs.readFileSync(file(n), "utf8")); } catch { return d; } };
  const write = (n, v) => { const t = file(n) + ".tmp"; fs.writeFileSync(t, JSON.stringify(v), { mode: 0o600 }); fs.renameSync(t, file(n)); };
  const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });

  // ---------- burn tracker ----------
  // every Transfer of the CA to 0x…dEaD or 0x0, newest first; dev burns pay no ETH, buybacks do
  let busy = null, cache = { at: 0, v: null };
  async function scan(ca) {
    const st = read("burnlog.json", null);
    const log = st && st.ca === ca.toLowerCase() ? st : { ca: ca.toLowerCase(), cursor: null, burns: [] };
    const head = await provider.getBlockNumber();
    // first run: start from the block the CA was first seen moving (searched backwards in 10M-block windows)
    if (log.cursor == null) {
      // walk back window by window; the earliest window that still has transfers holds the launch
      let to = head, first = null;
      while (to >= 0) {
        const from = Math.max(0, to - STEP + 1);
        const any = await provider.getLogs({ address: ca, topics: [TRANSFER], fromBlock: from, toBlock: to });
        if (any.length) first = any[0].blockNumber; else if (first != null) break;
        if (from === 0) break; to = from - 1;
      }
      log.cursor = (first ?? head) - 1;
    }
    const seen = new Set(log.burns.map((b) => b.tx + ":" + b.i));
    for (let from = log.cursor + 1; from <= head; from += STEP) {
      const to = Math.min(head, from + STEP - 1);
      for (const dst of [DEAD, ZERO]) {
        const logs = await provider.getLogs({ address: ca, topics: [TRANSFER, null, ethers.zeroPadValue(dst, 32)], fromBlock: from, toBlock: to });
        for (const l of logs) {
          const id = l.transactionHash + ":" + l.index; if (seen.has(id)) continue; seen.add(id);
          const [tx, b] = await Promise.all([provider.getTransaction(l.transactionHash), provider.getBlock(l.blockNumber)]);
          const eth = tx ? Number(ethers.formatEther(tx.value)) : 0;
          log.burns.push({ tx: l.transactionHash, i: l.index, block: l.blockNumber, at: b ? b.timestamp * 1000 : null, amount: Number(ethers.formatUnits(l.data, 18)),
            from: tx ? tx.from.toLowerCase() : null, eth, kind: eth > 0 ? "buyback" : "burn" });
        }
      }
      log.cursor = to;
    }
    log.burns.sort((a, b) => b.block - a.block || b.i - a.i);
    // the first plain burn from the launch wallet is the dev burn
    const oldestPlain = [...log.burns].reverse().find((x) => x.kind !== "buyback");
    for (const x of log.burns) if (x.kind !== "buyback") x.kind = x === oldestPlain ? "dev" : "burn";
    write("burnlog.json", log);
    return log;
  }
  async function burns() {
    if (cache.v && Date.now() - cache.at < 30_000) return cache.v;
    const { ca, symbol } = token.config();
    if (!ca) return { live: false, symbol };
    if (!busy) busy = (async () => {
      try {
        const [log, pub, eu] = await Promise.all([scan(ca), token.publicView().catch(() => null), token.ethUsd().catch(() => null)]);
        let n = 0; const list = [...log.burns].reverse().map((x) => ({ ...x, n: x.kind === "buyback" ? ++n : null })).reverse();
        cache = { at: Date.now(), v: { live: true, ca, symbol, burned: pub?.burned ?? null, burnedPct: pub?.burnedPct ?? null, totalSupply: pub?.totalSupply ?? null,
          ethUsd: eu, buybacks: list.filter((x) => x.kind === "buyback").length, buybackEth: +list.reduce((a, x) => a + (x.kind === "buyback" ? x.eth : 0), 0).toFixed(6),
          explorer: "https://robinhoodchain.blockscout.com", burns: list.slice(0, 200) } };
      } finally { busy = null; }
    })();
    await busy;
    return cache.v;
  }

  // ---------- holder seconds ----------
  const message = (account, wallet, ts) => `Qliphoth holder seconds\n\nSign to claim sandbox time for this account. This is free and sends nothing.\n\nAccount: ${account}\nWallet: ${wallet}\nTime: ${ts}`;
  const holderConfig = () => ({ enabled: KEY.length >= 32 && !!token.config().ca, minTokens: MIN, amount: AMOUNT, seconds: SECONDS, every: "24 hours", symbol: token.config().symbol });
  async function claim({ account, wallet, ts, signature }) {
    const cfg = holderConfig(); if (!cfg.enabled) throw fail("Holder seconds are not switched on yet.", 503);
    account = String(account || "").toLowerCase(); wallet = String(wallet || "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(account)) throw fail("Open the playground first so your browser has an account.");
    if (!/^0x[0-9a-f]{40}$/.test(wallet)) throw fail("Connect a wallet first.");
    const t = Number(ts); if (!Number.isFinite(t) || Math.abs(Date.now() - t) > 10 * 60_000) throw fail("That signature is too old. Sign again.");
    let signer = ""; try { signer = ethers.verifyMessage(message(account, wallet, t), String(signature)).toLowerCase(); } catch {}
    if (signer !== wallet) throw fail("That signature is not from this wallet.", 401);
    const st = read("holders.json", { claims: [] }), now = Date.now(), day = now - 864e5;
    st.claims = st.claims.filter((c) => c.at > now - 7 * 864e5);
    const last = st.claims.find((c) => (c.wallet === wallet || c.account === account) && c.at > day);
    if (last) throw fail(`Already claimed in the last 24 hours. Next claim after ${new Date(last.at + 864e5).toISOString().slice(11, 16)} UTC.`, 429);
    const today = st.claims.filter((c) => c.at > day).reduce((a, c) => a + Number(c.amount), 0);
    if (today + Number(AMOUNT) > DAY_CAP) throw fail("Today's holder seconds are all handed out. Try again tomorrow.", 429);
    const erc = new ethers.Contract(token.config().ca, ["function balanceOf(address) view returns (uint256)"], provider);
    const bal = Number(ethers.formatUnits(await erc.balanceOf(wallet), 18));
    if (bal < MIN) throw fail(`This wallet holds ${Math.floor(bal).toLocaleString("en-US")} $${cfg.symbol}. Holder seconds start at ${MIN.toLocaleString("en-US")}.`, 403);
    const r = await fetch(NODE + "/v1/internal/credit", { method: "POST", headers: { "content-type": "application/json", "x-qliphoth-internal": KEY },
      body: JSON.stringify({ account, amount: AMOUNT, note: "holder " + wallet.slice(0, 10) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(r.status === 404 && /unknown account/.test(j.error || "") ? "Run the playground once first so the node knows this account." : "The node did not accept the credit. Try again shortly.", 502);
    st.claims.push({ wallet, account, amount: AMOUNT, at: now }); write("holders.json", st);
    return { ok: true, credited: AMOUNT, seconds: SECONDS, balance: j.balance, holding: Math.floor(bal) };
  }

  return { burns, holderConfig, holderMessage: message, claim };
}
