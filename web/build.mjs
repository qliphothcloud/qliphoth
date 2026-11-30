// Builds the single-file site web/index.html from index.src.html (same as build.py, in Node):
// inlines the logo assets as data URIs and the Docs, Fund and Scan views as templates.
// QLIPHOTH_NODE=https://api.example.com QLIPHOTH_VAULT=0x… node web/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const b64 = (f, mt) => `data:${mt};base64,` + readFileSync(join(here, "assets", f)).toString("base64");
const shadow = readFileSync(join(here, "views", "sub.shadow.css"), "utf8");
const view = (n) => readFileSync(join(here, "views", `${n}.view.html`), "utf8").split("__SUBSHADOW__").join(shadow);

const node = process.env.QLIPHOTH_NODE || "", vault = process.env.QLIPHOTH_VAULT || "";
if (node && !/^https:\/\/[\w.-]+(:\d+)?$/.test(node) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(node)) throw new Error("QLIPHOTH_NODE must be an https URL");
if (vault && !/^0x[0-9a-fA-F]{40}$/.test(vault)) throw new Error("QLIPHOTH_VAULT must be an address");

let out = readFileSync(join(here, "index.src.html"), "utf8")
  .replace("__VIEW_DOCS__", () => view("docs")).replace("__VIEW_FUND__", () => view("fund")).replace("__VIEW_SCAN__", () => view("scan"));
const subs = { __TEX__: b64("logo-1024.webp", "image/webp"), __SM__: b64("logo-96.png", "image/png"), __FAV__: b64("favicon-64.png", "image/png"),
  "'__NODE__'": `'${node || "__NODE__"}'`, "'__VAULT__'": `'${vault || "__VAULT__"}'` };
for (const [k, v] of Object.entries(subs)) out = out.split(k).join(v);
writeFileSync(join(here, "index.html"), out);
console.log("built index.html", out.length, "bytes", node ? "node " + node : "(no node yet)", vault ? "vault " + vault : "(no vault yet)");
