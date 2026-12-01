// Builds the single-file site web/index.html from index.src.html (same as build.py, in Node):
// the Docs, Fund and Scan views are inlined as templates; the logo images are inlined as data URIs,
// or, with QLIPHOTH_LINK_ASSETS=1 (the deploy), linked as /assets/<file>?v=<hash> so browsers cache them once.
// QLIPHOTH_NODE=https://api.example.com QLIPHOTH_VAULT=0x… [QLIPHOTH_LINK_ASSETS=1] node web/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const link = process.env.QLIPHOTH_LINK_ASSETS === "1";
const asset = (f, mt) => {
  const buf = readFileSync(join(here, "assets", f));
  return link ? `/assets/${f}?v=${createHash("sha256").update(buf).digest("hex").slice(0, 10)}` : `data:${mt};base64,` + buf.toString("base64");
};
const shadow = readFileSync(join(here, "views", "sub.shadow.css"), "utf8");
const view = (n) => readFileSync(join(here, "views", `${n}.view.html`), "utf8").split("__SUBSHADOW__").join(shadow);

const node = process.env.QLIPHOTH_NODE || "", vault = process.env.QLIPHOTH_VAULT || "";
if (node && !/^https:\/\/[\w.-]+(:\d+)?$/.test(node) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(node)) throw new Error("QLIPHOTH_NODE must be an https URL");
if (vault && !/^0x[0-9a-fA-F]{40}$/.test(vault)) throw new Error("QLIPHOTH_VAULT must be an address");

let out = readFileSync(join(here, "index.src.html"), "utf8")
  .replace("__VIEW_DOCS__", () => view("docs")).replace("__VIEW_FUND__", () => view("fund")).replace("__VIEW_SCAN__", () => view("scan"))
  .replace("__VIEW_PLAY__", () => view("play")).replace("__VIEW_BURNS__", () => view("burns"));
const subs = { __TEX__: asset(link ? "logo-2048.webp" : "logo-1024.webp", "image/webp"), __SM__: asset("logo-96.png", "image/png"), __FAV__: asset("favicon-64.png", "image/png"),
  "'__NODE__'": `'${node || "__NODE__"}'`, "'__VAULT__'": `'${vault || "__VAULT__"}'` };
for (const [k, v] of Object.entries(subs)) out = out.split(k).join(v);
writeFileSync(join(here, "index.html"), out);
console.log("built index.html", out.length, "bytes", link ? "(assets linked)" : "(assets inlined)", node ? "node " + node : "(no node yet)", vault ? "vault " + vault : "(no vault yet)");
