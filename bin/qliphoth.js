#!/usr/bin/env node
// qliphoth: wrap any command, meter it by the second, get a signed receipt.
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { constants } from "node:os";
import { open, quote, receipts, verifyReceipt, whoami, cloud, DEFAULT_RATE, DEFAULT_CLOUD, scanUrl } from "../src/index.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const tty = process.stderr.isTTY && !process.env.NO_COLOR;
const c = (n) => (s) => (tty ? `\x1b[${n}m${s}\x1b[0m` : String(s));
const dim = c("90"), ok = c("36"), warm = c("33"), bold = c("1"), red = c("31");
const short = (h) => h.slice(0, 6) + "…" + h.slice(-4);
const err = (...a) => process.stderr.write(a.join(" ") + "\n");

const HELP = `${bold("qliphoth")} ${pkg.version} · per-second compute with signed receipts

${bold("Usage")}
  qliphoth run [--budget 2.00] [--rate ${DEFAULT_RATE}] [--worker name] -- <command> [args...]
  qliphoth run --cloud [url] [--budget 0.24] [--worker shell|python|node] -- <command> [args...]
  qliphoth account [--cloud [url]]
  qliphoth quote <seconds> [--rate ${DEFAULT_RATE}]
  qliphoth receipts [--json]
  qliphoth verify <receipt.json | session id | receipt URL>
  qliphoth whoami
  qliphoth mcp [--cloud url] [--max-budget 0.10]   ${dim("# MCP server: agents rent the sandbox themselves")}
  qliphoth mcp setup                              ${dim("# print the config for Claude Code, Claude Desktop, Cursor")}

${bold("Examples")}
  qliphoth run --budget 2.00 -- python scraper.py
  qliphoth run --budget 0.01 -- sleep 60        ${dim("# stopped at 25 s when the budget runs out")}
  qliphoth verify ~/.qliphoth/receipts/0x….json

Money is in USDG, billed per started second.
Local mode (default): your machine is the worker, receipts are signed by a
local key and no funds move (settlement: local).
Cloud mode (--cloud, --cloud <url> or QLIPHOTH_CLOUD; bare --cloud uses QLIPHOTH_CLOUD,\nelse ${DEFAULT_CLOUD}): the command runs in a sandbox
on a Qliphoth node, paid from your balance there (settlement: ledger). Your
account is your local key; \`qliphoth account\` prints its id for funding.
State lives in ~/.qliphoth (QLIPHOTH_HOME).`;

function flags(argv) {
  const f = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { rest.push(...argv.slice(i + 1)); f["--"] = true; break; }
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      if (["json", "help", "version", "local"].includes(k)) f[k] = true;
      else if (k === "cloud" && v === undefined && (i + 1 >= argv.length || argv[i + 1].startsWith("--"))) f[k] = process.env.QLIPHOTH_CLOUD || DEFAULT_CLOUD; // bare --cloud: your QLIPHOTH_CLOUD, else the public node
      else f[k] = v ?? argv[++i];
    } else rest.push(a);
  }
  return { f, rest };
}

async function run(f, cmd) {
  if (!cmd.length) { err(red("✗"), "nothing to run. Put the command after --, e.g. qliphoth run -- python main.py"); return 2; }
  const url = f.local ? null : (f.cloud ?? process.env.QLIPHOTH_CLOUD);
  if (url) return runCloud(f, cmd, url);
  const worker = f.worker || basename(cmd[0]);
  const bar = (n, max) => { const w = 12, k = Math.min(w, Math.round((n / max) * w)); return ok("█".repeat(k)) + dim("░".repeat(w - k)); };
  let line = "", last = { seconds: 0, cost: "0.0000" };
  const draw = () => { if (tty) process.stderr.write("\r\x1b[2K" + line); };
  const clear = () => { if (tty && line) process.stderr.write("\r\x1b[2K"); };

  const s = await open({ worker, budget: f.budget ?? "2.00", rate: f.rate ?? DEFAULT_RATE, onTick: (t) => {
    last = t;
    line = `${warm("⧗")} metering  ${String(t.seconds).padStart(4)}s  ${bar(t.seconds, t.max)}  ${t.cost} USDG`;
    draw();
  } });
  err(`${ok("✓")} session opened   ${dim(short(s.id))}`);
  err(`  rate ${s.rate.replace(/0+$/, "")} USDG/s · budget ${s.budget.replace(/0{1,4}$/, "")} USDG · worker ${worker} · ${dim("local node " + short(s.node))}`);

  const onSig = () => {}; // let the child receive Ctrl-C; we still sign what was used
  process.on("SIGINT", onSig);
  let res;
  try {
    res = await s.exec(cmd, { stdio: "tee", onData: (k, b) => { clear(); (k === "stdout" ? process.stdout : process.stderr).write(b); draw(); } });
  } catch (e) {
    clear(); err(red("✗"), `could not start ${cmd[0]}: ${e.message}`);
    res = { code: 127 };
  }
  process.off("SIGINT", onSig);
  const r = await s.stop();
  clear();
  err(`${warm("⧗")} metered  ${String(r.seconds).padStart(4)}s  ${bar(r.seconds, s.maxSeconds)}  ${s.cost(r.seconds)} USDG`);
  if (r.status === "budget_exhausted") err(`${red("■")} budget exhausted, command stopped after ${r.seconds}s`);
  err(`${ok("✓")} receipt signed   ${dim(r.file.replace(process.env.HOME || "~", "~"))}`);
  err(`${ok("✓")} settled ${warm(r.paid.replace(/(\.\d{4})\d+/, "$1"))} · refund ${r.refund.replace(/(\.\d{4})\d+/, "$1")} ${dim("(local run: metered and signed, no funds moved · add --cloud for a paid sandbox)")}`);
  if (r.status === "budget_exhausted") return 124;
  return res.code ?? (res.signal ? 128 + (constants.signals[res.signal] ?? 0) : 1); // 130 after Ctrl-C, like a shell
}

async function runCloud(f, cmd, url) {
  const c = cloud(url);
  const bar = (n, max) => { const w = 12, k = Math.min(w, Math.round((n / max) * w)); return ok("█".repeat(k)) + dim("░".repeat(w - k)); };
  let line = "";
  const draw = () => { if (tty) process.stderr.write("\r\x1b[2K" + line); };
  const clear = () => { if (tty && line) process.stderr.write("\r\x1b[2K"); };
  const worker = f.worker || "shell";
  let s;
  try {
    s = await c.open({ worker, budget: f.budget ?? "0.24", onTick: (t) => { line = `${warm("⧗")} metering  ${String(t.seconds).padStart(4)}s  ${bar(t.seconds, t.max)}  ${t.cost}`; draw(); } });
  } catch (e) {
    err(red("✗"), e.message);
    if (e.status === 402) err(dim(`  fund your account first: qliphoth account --cloud ${c.url}`));
    return e.status === 402 ? 3 : 1;
  }
  err(`${ok("✓")} session opened   ${dim(short(s.id))}  ${dim(c.url)}`);
  const cur = s.currency || "USDG";
  err(`  rate ${s.rate.replace(/0+$/, "")} ${cur}/s · budget ${s.budget.replace(/0{1,4}$/, "")} ${cur} · worker ${worker} (${s.image}) · ${dim("node " + short(s.node))}`);
  let res = { code: 1 };
  let interrupted = false;
  const onSig = () => { interrupted = true; s.stop().catch(() => {}); };
  process.once("SIGINT", onSig);
  try { res = await s.exec(cmd, { onData: (k, b) => { clear(); (k === "stdout" ? process.stdout : process.stderr).write(b); draw(); } }); }
  catch (e) { clear(); err(red("✗"), e.message); }
  process.off("SIGINT", onSig);
  const r = await s.stop();
  clear();
  err(`${warm("⧗")} metered  ${String(r.seconds).padStart(4)}s  ${bar(r.seconds, s.maxSeconds)}  ${r.paid.replace(/(\.\d{4})\d+/, "$1")}`);
  if (r.status === "budget_exhausted") err(`${red("■")} budget exhausted, the sandbox was stopped after ${r.seconds}s`);
  err(`${ok("✓")} receipt signed   ${dim(r.file.replace(process.env.HOME || "~", "~"))}`);
  err(`${ok("✓")} settled ${warm(r.paid.replace(/(\.\d{4})\d+/, "$1"))} · refund ${r.refund.replace(/(\.\d{4})\d+/, "$1")} ${dim("(ledger)")}`);
  const scan = scanUrl(c.url, r.session);
  if (scan) err(`${ok("✓")} public proof     ${scan}`);
  if (r.status === "budget_exhausted") return 124;
  if (interrupted) return 130;
  return res.code ?? (res.signal ? 128 + (constants.signals[res.signal] ?? 0) : 1); // 130 after Ctrl-C, like a shell
}

/** Finds a receipt from anything the CLI prints or a user might paste: a file path (with ~), a full or shortened
 *  session id (0x2a9b…03d1), a public receipt URL, a receipts list, or a node reply that wraps the receipt. */
async function load(arg) {
  const home = process.env.HOME || "";
  const unwrap = (j) => {
    if (Array.isArray(j)) { if (j.length === 1) j = j[0]; else throw new Error(`that file holds ${j.length} receipts; pass one session id instead`); }
    if (j && !j.sig && j.receipt && typeof j.receipt === "object") j = j.receipt;
    if (j && typeof j === "object") delete j.file;
    return j;
  };
  const byId = (id) => {
    const [a, b] = id.split(/…|\.\.\./);
    const hit = receipts().filter((r) => r.session.startsWith(a) && (!b || r.session.endsWith(b)));
    if (hit.length !== 1) throw new Error(hit.length ? "more than one receipt matches that id" : `no receipt with session ${id} in ${home ? "~/.qliphoth/receipts" : "the receipts folder"}`);
    const { file, ...r } = hit[0]; return r;
  };
  if (/^https?:\/\//.test(arg)) {
    const res = await fetch(arg).catch((e) => { throw new Error(`could not fetch ${arg}: ${e.message}`); });
    if (!res.ok) throw new Error(`${arg} answered ${res.status}`);
    return unwrap(await res.json());
  }
  if (/^0x[0-9a-f]{4,}((…|\.\.\.)[0-9a-f]{2,})?$/i.test(arg)) return byId(arg);
  let path = arg.replace(/^~(?=\/|$)/, home), text;
  try { text = readFileSync(path, "utf8"); }
  catch (e) {
    if (e.code === "EISDIR") throw new Error(`${arg} is a folder; pass one receipt file or a session id (see qliphoth receipts)`);
    if (e.code !== "ENOENT") throw e;
    const m = arg.match(/0x[0-9a-f]{64}/i);
    if (m) return byId(m[0].toLowerCase());
    throw new Error(`no file at ${arg}`);
  }
  try { return unwrap(JSON.parse(text)); }
  catch (e) {
    const m = text.match(/0x[0-9a-f]{64}/i);
    if (m) return byId(m[0].toLowerCase());
    throw new Error(`${arg} is not a receipt (it is not JSON). Pass the .json file the CLI printed, or the session id`);
  }
}

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  const { f, rest } = flags(argv);
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h" || f.help) { console.log(HELP); return 0; }
  if (cmd === "--version" || cmd === "-v" || cmd === "version") { console.log(pkg.version); return 0; }

  if (cmd === "run") return run(f, rest);

  if (cmd === "quote") {
    const n = Number(rest[0]);
    if (!Number.isInteger(n) || n < 1) { err(red("✗"), "give a whole number of seconds, e.g. qliphoth quote 600"); return 2; }
    console.log(`${n}s at ${f.rate ?? DEFAULT_RATE} USDG/s = ${quote(n, f.rate ?? DEFAULT_RATE)} USDG`);
    return 0;
  }

  if (cmd === "receipts") {
    const list = receipts();
    if (f.json) { console.log(JSON.stringify(list, null, 2)); return 0; }
    if (!list.length) { console.log("No receipts yet. Run something: qliphoth run -- echo hello"); return 0; }
    for (const r of list)
      console.log(`${dim(r.closed.slice(0, 19).replace("T", " "))}  ${short(r.session)}  ${String(r.seconds).padStart(5)}s  ${r.paid.padStart(14)}  ${r.worker}${r.status === "completed" ? "" : "  " + red(r.status)}`);
    return 0;
  }

  if (cmd === "verify") {
    if (!rest[0]) { err(red("✗"), "give a receipt file or a session id"); return 2; }
    let r;
    try { r = await load(rest[0]); } catch (e) { err(red("✗"), e.message); return 2; }
    const v = verifyReceipt(r);
    if (v.ok) console.log(`${ok("✓")} valid · session ${short(r.session)} · ${r.seconds}s · paid ${r.paid} · signed by node ${short(r.node.id)}`);
    else console.log(`${red("✗")} invalid · ${v.reason}`);
    return v.ok ? 0 : 1;
  }

  if (cmd === "account") {
    const url = f.cloud ?? process.env.QLIPHOTH_CLOUD;
    const w = whoami();
    if (!url) { console.log(`account ${w.id}\n${dim("add --cloud to see your balance on the Qliphoth node (new accounts get a small free trial there)")}`); return 0; }
    const c = cloud(url);
    const [a, n] = await Promise.all([c.balance(), c.node()]);
    if (f.json) { console.log(JSON.stringify({ ...a, node: n }, null, 2)); return 0; }
    const cur = a.currency || "USDG";
    console.log(`account ${a.account}\nnode    ${n.node.id} · ${c.url}\nbalance ${a.balance} ${cur}${a.held !== "0.000000" ? `  (${a.held} held by open sessions)` : ""}\nrate    ${n.rate} ${cur}/s · workers ${n.workers.join(", ")}`);
    if (a.trial) console.log(ok(`trial   ${a.trial} ${cur} of free time added to this new account (once). Try: qliphoth run --cloud -- echo hello`));
    if (n.deposit) console.log(`fund    send ${cur} to vault ${n.deposit.vault} on chain ${n.deposit.chainId}: ${n.deposit.method} with account ${a.account}` + (n.deposit.fundUrl ? `\n        or open ${n.deposit.fundUrl}?account=${a.account}` : ""));
    for (const d of a.deposits || []) console.log(dim(`  + ${d.amount} ${cur}  ${d.at.slice(0, 19).replace("T", " ")}  tx ${short(d.tx)}`));
    for (const x of a.sessions) console.log(dim(`  ${new Date(x.opened).toISOString().slice(0, 19).replace("T", " ")}  ${short(x.id)}  ${String(x.seconds ?? "-").padStart(5)}s  ${(x.paid ?? "-").padStart(9)}  ${x.worker}  ${x.status}`));
    return 0;
  }

  if (cmd === "mcp") {
    const url = f.cloud ?? process.env.QLIPHOTH_CLOUD ?? DEFAULT_CLOUD;
    const max = f["max-budget"] ?? process.env.QLIPHOTH_MAX_BUDGET ?? "0.10";
    if (rest[0] === "setup") {
      const args = ["-y", "qliphoth", "mcp", ...(f["max-budget"] ? ["--max-budget", max] : [])];
      console.log(`${bold("Claude Code")}\n  claude mcp add qliphoth -- npx ${args.join(" ")}\n`);
      console.log(`${bold("Claude Desktop")} ${dim("(claude_desktop_config.json)")} · ${bold("Cursor")} ${dim("(.cursor/mcp.json)")}`);
      console.log(JSON.stringify({ mcpServers: { qliphoth: { command: "npx", args } } }, null, 2));
      console.log(`\n${dim(`account ${whoami().id} · node ${url} · cap ${max} USDG per run`)}`);
      return 0;
    }
    const { serve } = await import("../src/mcp.js");
    if (process.stdin.isTTY) err(`${ok("✓")} qliphoth MCP server on stdio · node ${url} · cap ${max} USDG per run\n  ${dim("this is meant to be started by an MCP client. To add it: qliphoth mcp setup")}`);
    await serve({ url, maxBudget: max });
    return 0;
  }

  if (cmd === "whoami") {
    const w = whoami();
    console.log(`node ${w.id}\npub  ${w.pub}\nhome ${w.home}`);
    return 0;
  }

  err(red("✗"), `unknown command "${cmd}". Run qliphoth --help`);
  return 2;
}

main().then((code) => process.exit(code), (e) => { err(red("✗"), e.message); process.exit(1); });
