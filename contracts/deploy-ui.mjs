// Local vault deploy desk: node contracts/deploy-ui.mjs → http://127.0.0.1:5650
// Your browser wallet signs the one transaction; no key touches this machine. The vault holds USDG deposits for the Qliphoth node.
// The result (vault address + deploy block) is saved to deployments/mainnet.json for the node's QLIPHOTH_VAULT / QLIPHOTH_VAULT_FROM.
import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
const here = new URL(".", import.meta.url).pathname;
const art = JSON.parse(readFileSync(`${here}artifacts/contracts/QliphothVault.sol/QliphothVault.json`, "utf8"));
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const out = `${here}../deployments/mainnet.json`;
const page = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Qliphoth vault deploy</title>
<style>:root{--bg:#f3f2ef;--ink:#1b1c1f;--mut:#676a71;--line:#d8d6d1;--acc:#d9822b}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,system-ui,-apple-system}
main{max-width:680px;margin:40px auto;padding:0 16px}h1{font-size:22px;margin:0 0 6px}p{color:var(--mut);margin:0 0 18px}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:18px;margin:12px 0}label{display:block;font-size:13px;color:var(--mut);margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:10px;border:1px solid var(--line);border-radius:8px;font:13px ui-monospace,monospace}
button{background:var(--ink);color:#fff;border:0;border-radius:8px;padding:10px 16px;font-weight:600;cursor:pointer;margin-top:14px}button:disabled{opacity:.4;cursor:default}
pre{background:#1b1c1f;color:#e8e6e1;border-radius:10px;padding:14px;font:12px/1.6 ui-monospace,monospace;white-space:pre-wrap;max-height:320px;overflow:auto}
.k{font-size:13px;color:var(--mut)}.k b{color:var(--ink);font-weight:600}</style>
<main><h1>Qliphoth vault deploy</h1><p>One transaction on Robinhood Chain (4663), signed in your own wallet. Gas only, a few cents of ETH.</p>
<div class=card><button id=conn>Connect wallet</button><div id=who class=k style="margin-top:10px"></div></div>
<div class=card><div class=k>Deposit token: <b>USDG</b> ${USDG}</div>
<label>Owner: the only address that can withdraw deposits from the vault (a wallet you keep safe)</label><input id=owner placeholder="0x… (defaults to the connected wallet)">
<button id=go disabled>Deploy QliphothVault</button></div>
<pre id=log>ready</pre></main>
<script src="/ethers.js"></script><script>
const $=(i)=>document.getElementById(i),L=(m)=>{$('log').textContent+='\\n'+m;$('log').scrollTop=1e9};
const ART=${JSON.stringify({ abi: art.abi, bytecode: art.bytecode })},USDG='${USDG}';let signer;
fetch('/dep').then(r=>r.json()).then(d=>{if(d.vault){L('already deployed: vault '+d.vault+' · block '+d.block+' · owner '+d.owner);$('go').textContent='Deploy another vault'}});
$('conn').onclick=async()=>{try{if(!window.ethereum)return L('no browser wallet found (install MetaMask or Rabby)');
 try{await ethereum.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x1237'}]})}catch(e){await ethereum.request({method:'wallet_addEthereumChain',params:[{chainId:'0x1237',chainName:'Robinhood Chain',nativeCurrency:{name:'Ether',symbol:'ETH',decimals:18},rpcUrls:['https://rpc.mainnet.chain.robinhood.com'],blockExplorerUrls:['https://explorer.mainnet.chain.robinhood.com']}]})}
 const p=new ethers.BrowserProvider(ethereum);signer=await p.getSigner();const n=await p.getNetwork(),me=await signer.getAddress(),bal=await p.getBalance(me);
 $('who').innerHTML='Wallet <b>'+me+'</b> · chain '+n.chainId+' · '+Number(ethers.formatEther(bal)).toFixed(5)+' ETH';
 if(n.chainId!==4663n)return L('switch the wallet to Robinhood Chain (4663)');if(bal===0n)L('this wallet has no ETH for gas');$('go').disabled=false}catch(e){L('error: '+(e.shortMessage||e.message))}};
$('go').onclick=async()=>{try{const me=await signer.getAddress(),owner=$('owner').value.trim()||me;if(!ethers.isAddress(owner))return L('owner is not an address');
 $('go').disabled=true;L('→ deploy QliphothVault(USDG, '+owner+') · confirm in wallet');
 const c=await new ethers.ContractFactory(ART.abi,ART.bytecode,signer).deploy(USDG,owner);L('  sent '+c.deploymentTransaction().hash);
 const rc=await c.deploymentTransaction().wait();const vault=await c.getAddress();
 await fetch('/save',{method:'POST',body:JSON.stringify({chainId:4663,vault,token:USDG,owner,block:rc.blockNumber,tx:rc.hash})});
 L('  ✓ vault '+vault+' · block '+rc.blockNumber+'\\nsaved. Send this vault address to Claude for the node.')}catch(e){L('error: '+(e.shortMessage||e.message));$('go').disabled=false}};
</script>`;
http.createServer((req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page);
  if (req.url === "/ethers.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(`${here}node_modules/ethers/dist/ethers.umd.min.js`));
  if (req.url === "/dep") return res.writeHead(200, { "content-type": "application/json" }).end(existsSync(out) ? readFileSync(out) : "{}");
  if (req.url === "/save" && req.method === "POST") { let s = ""; req.on("data", (d) => (s += d)); req.on("end", () => { try { const d = JSON.parse(s); mkdirSync(`${here}../deployments`, { recursive: true }); writeFileSync(out, JSON.stringify(d, null, 2)); res.writeHead(204).end(); } catch { res.writeHead(400).end(); } }); return; }
  res.writeHead(404).end();
}).listen(5650, "127.0.0.1", () => console.log("vault deploy desk: http://127.0.0.1:5650"));
