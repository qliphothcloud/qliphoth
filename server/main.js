#!/usr/bin/env node
// Qliphoth Cloud node.
//   node server/main.js                          serve the API
//   node server/main.js credit <account> <USDG>  add funds to an account (operator only, runs against the local ledger)
//   node server/main.js account <account>        show an account
// Config (env): QLIPHOTH_HOST 127.0.0.1, QLIPHOTH_PORT 8787, QLIPHOTH_DATA ./data, QLIPHOTH_RATE 0.0004,
//   QLIPHOTH_RUNNER docker|bwrap|process (bwrap: QLIPHOTH_BOXES dir, QLIPHOTH_SECCOMP bpf file, QLIPHOTH_PYTHON / QLIPHOTH_NODE_BIN dirs), QLIPHOTH_NETWORK none, QLIPHOTH_MEMORY 512m, QLIPHOTH_CPUS 1,
//   QLIPHOTH_PIDS 256, QLIPHOTH_DOCKER_RUNTIME (e.g. runsc for gVisor), QLIPHOTH_MAX_SESSIONS 20, QLIPHOTH_MAX_PER_ACCOUNT 3, QLIPHOTH_IDLE 300, QLIPHOTH_MAX_BUDGET 10, QLIPHOTH_CURRENCY USDG,
//   QLIPHOTH_TRIAL 0.02 (free credit for a new account, once; QLIPHOTH_TRIAL_PER_CLIENT 2 per address per day, QLIPHOTH_TRIAL_DAY 1 USDG per day in all),
//   QLIPHOTH_RATE_LIMIT 240 (requests per minute per client address, 0 = off)
// On-chain deposits (all four to enable): QLIPHOTH_CHAIN_RPC, QLIPHOTH_CHAIN_ID, QLIPHOTH_VAULT, QLIPHOTH_VAULT_FROM (deploy block),
//   plus QLIPHOTH_TOKEN (shown to depositors) and QLIPHOTH_CONFIRMATIONS (default 3)
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { nodeKey } from "../src/receipt.js";
import { toMicro, fromMicro } from "../src/index.js";
import { openLedger } from "./ledger.js";
import { dockerRunner, bwrapRunner, processRunner } from "./runner.js";
import { createApp } from "./app.js";
import { watchDeposits } from "./deposits.js";

const env = process.env;
const data = resolve(env.QLIPHOTH_DATA || "data");
const ledger = openLedger(join(data, "ledger.db"));
const [cmd, ...args] = process.argv.slice(2);
// Private mode (QLIPHOTH_PRIVATE=1): only accounts listed in data/allow.txt may open sessions; edit it with allow/deny.
const ALLOW = join(data, "allow.txt");
const readAllow = () => new Set((existsSync(ALLOW) ? readFileSync(ALLOW, "utf8") : "").split(/\s+/).filter((x) => /^0x[0-9a-f]{40}$/.test(x)));
if (cmd === "allow" || cmd === "deny") {
  const acct = (args[0] ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(acct)) { console.error(`usage: ${cmd} <account 0x…40 hex>`); process.exit(2); }
  const set = readAllow(); cmd === "allow" ? set.add(acct) : set.delete(acct);
  writeFileSync(ALLOW, [...set].join("\n") + "\n", { mode: 0o600 });
  console.log(`${cmd === "allow" ? "allowed" : "removed"} ${acct} · ${set.size} account(s) on the list`);
  process.exit(0);
}

if (cmd === "credit") {
  const [account, amount, ...note] = args;
  if (!/^0x[0-9a-f]{40}$/.test(account ?? "") || !amount) { console.error("usage: credit <account 0x…40 hex> <USDG> [note]"); process.exit(2); }
  const a = ledger.credit(account, toMicro(amount), note.join(" "));
  const cur = env.QLIPHOTH_CURRENCY || "USDG";
  console.log(`credited ${amount} ${cur} · ${a.id} balance ${fromMicro(a.balance, 6)} ${cur}`);
  process.exit(0);
}
if (cmd === "account") {
  const a = ledger.account(args[0] ?? "");
  if (!a) { console.error("no such account"); process.exit(1); }
  const cur = env.QLIPHOTH_CURRENCY || "USDG";
  console.log(`${a.id}\nbalance ${fromMicro(a.balance, 6)} ${cur}\nheld    ${fromMicro(a.held, 6)} ${cur}`);
  process.exit(0);
}
if (cmd) { console.error(`unknown command "${cmd}"`); process.exit(2); }

const host = env.QLIPHOTH_HOST || "127.0.0.1", port = Number(env.QLIPHOTH_PORT || 8787);
const kind = env.QLIPHOTH_RUNNER || "docker";
if (kind === "process" && !["127.0.0.1", "::1", "localhost"].includes(host)) {
  console.error("refusing to start: the process runner has no isolation and may only listen on localhost");
  process.exit(1);
}
const bwrapWorkers = () => {
  const py = env.QLIPHOTH_PYTHON, nd = env.QLIPHOTH_NODE_BIN;   // dirs holding a python3 / node binary, mounted read-only
  return {
    python: { label: env.QLIPHOTH_PYTHON_LABEL || "python3", path: py ? [py] : [] },
    node: { label: env.QLIPHOTH_NODE_LABEL || "node", path: nd ? [nd] : [] },
    shell: { label: "sh", path: [] },
  };
};
const runner = kind === "process" ? processRunner()
  : kind === "bwrap" ? bwrapRunner({ root: env.QLIPHOTH_BOXES || join(data, "boxes"), workers: bwrapWorkers(), seccomp: env.QLIPHOTH_SECCOMP || "",
    nproc: Number(env.QLIPHOTH_PIDS || 64), extraRo: (env.QLIPHOTH_RO || "").split(",").filter(Boolean),
    memory: env.QLIPHOTH_SESSION_MEMORY_MB ? Number(env.QLIPHOTH_SESSION_MEMORY_MB) * 1024 * 1024 : 0 })
  : dockerRunner({ network: env.QLIPHOTH_NETWORK || "none", memory: env.QLIPHOTH_MEMORY || "512m", cpus: env.QLIPHOTH_CPUS || "1",
    pids: Number(env.QLIPHOTH_PIDS || 256), runtime: env.QLIPHOTH_DOCKER_RUNTIME || "" });
const key = nodeKey(data);
const currency = env.QLIPHOTH_CURRENCY || "USDG";
const deposit = env.QLIPHOTH_VAULT && env.QLIPHOTH_CHAIN_RPC ? {
  chainId: Number(env.QLIPHOTH_CHAIN_ID || 4663), vault: env.QLIPHOTH_VAULT, token: env.QLIPHOTH_TOKEN || null, currency,
  decimals: 6, confirmations: Number(env.QLIPHOTH_CONFIRMATIONS || 3), method: "deposit(bytes20 account, uint256 amount)",
  fundUrl: env.QLIPHOTH_FUND_URL || null } : null;
const app = createApp({
  ledger, runner, key,
  trial: Number(env.QLIPHOTH_TRIAL || 0) > 0 ? { amount: toMicro(env.QLIPHOTH_TRIAL), perClient: Number(env.QLIPHOTH_TRIAL_PER_CLIENT || 2), dayCap: toMicro(env.QLIPHOTH_TRIAL_DAY || "1") } : null,
  rate: env.QLIPHOTH_RATE || "0.0004",
  maxSessions: Number(env.QLIPHOTH_MAX_SESSIONS || 20), maxPerAccount: Number(env.QLIPHOTH_MAX_PER_ACCOUNT || 3), rateLimit: Number(env.QLIPHOTH_RATE_LIMIT ?? 240),
  idleSeconds: Number(env.QLIPHOTH_IDLE || 300), maxBudget: env.QLIPHOTH_MAX_BUDGET || "10", currency, deposit,
  allowed: env.QLIPHOTH_PRIVATE === "1" ? (a) => readAllow().has(a) : null,
  internalKey: env.QLIPHOTH_INTERNAL_KEY || "",   // shared with the website for holder credits (loopback only)
  log: (s) => console.log(new Date().toISOString(), s),
});
const rec = await app.recover();
if (rec.swept || rec.refunded) console.log(`recovered: removed ${rec.swept} stray sandboxes, refunded ${rec.refunded} interrupted sessions`);
let watcher = null;
if (deposit) {
  watcher = watchDeposits({ ledger, rpc: env.QLIPHOTH_CHAIN_RPC, vault: deposit.vault, from: Number(env.QLIPHOTH_VAULT_FROM || 0),
    confirmations: deposit.confirmations, log: (s) => console.log(new Date().toISOString(), s) }).start();
  console.log(`watching deposits on chain ${deposit.chainId} vault ${deposit.vault}`);
}
app.server.listen(port, host, () => console.log(`qliphoth node ${key.id} · ${kind} runner · ${env.QLIPHOTH_PRIVATE === "1" ? "private" : "public"} · http://${host}:${port}`));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, async () => {
  console.log("shutting down, closing open sessions");
  app.server.close();
  watcher?.stop();
  await app.shutdown();
  ledger.close();
  process.exit(0);
});
