# qliphoth

Per-second compute and settlement for agents. Wrap any command, pay only for the seconds it ran, and get back a receipt signed by the node that ran it.

```
$ qliphoth run --budget 2.00 -- python scraper.py
✓ session opened   0x7f3a…c21e
  rate 0.0004 USDG/s · budget 2.00 USDG · worker python · local node 0x3a93…306e
⧗ metered   412s  ████████████  0.1648 USDG
✓ receipt signed   ~/.qliphoth/receipts/0x7f3a….json
✓ settled 0.1648 USDG · refund 1.8352 USDG (local run: metered and signed, no funds moved · add --cloud for a paid sandbox)
```

> **Two modes.** *Local* (default) runs the command on your own machine: seconds are metered and receipts signed for real, but no money moves (`"settlement": "local"`). *Cloud* (`--cloud <url>`) runs it in a locked-down sandbox on a Qliphoth node and pays from your balance on that node (`"settlement": "ledger"`). Balances are funded on chain through the QliphothVault contract (or credited by the operator).

**Free trial:** a new account gets 0.02 USDG of cloud time on its first request to qliphoth.cloud (about 50 seconds, once): `npx qliphoth run --cloud -- echo hello`. Public node data: [/v1/node](https://qliphoth.cloud/v1/node) · [/v1/stats](https://qliphoth.cloud/v1/stats).

Site [qliphoth.cloud](https://qliphoth.cloud) · npm [qliphoth](https://www.npmjs.com/package/qliphoth) · GitHub [qliphothcloud/qliphoth](https://github.com/qliphothcloud/qliphoth) · X [@qliphothcloud](https://x.com/qliphothcloud)

## Install

Needs Node 18.17 or newer. No dependencies.

```sh
# run it once
npx qliphoth --help

# or install the `qliphoth` command
npm install -g qliphoth
```

## Cloud

Your account is your local ed25519 key (`~/.qliphoth/node.key`). There is no sign-up and no API key: every request is signed with that key.

```sh
export QLIPHOTH_CLOUD=https://<your node>
qliphoth account                 # prints your account id and balance
qliphoth run --worker python --budget 0.05 -- python -c "print(6*7)"
```

```
✓ session opened   0xe964…5e47  https://<your node>
  rate 0.0004 USDG/s · budget 0.05 USDG · worker python (python:3.12-slim) · node 0x7efd…af48
42
⧗ metered     1s  ░░░░░░░░░░░░  0.0004 USDG
✓ receipt signed   ~/.qliphoth/receipts/0xe964….json
✓ settled 0.0004 USDG · refund 0.0496 USDG (ledger)
```

- Opening a session holds the budget from your balance. Stopping it pays the seconds the sandbox was up (per started second) and returns the rest.
- When the budget runs out the sandbox is destroyed. An idle sandbox is closed after 2 minutes on qliphoth.cloud (5 by default).
- Workers: `shell` (POSIX sh), `python` (3.12), `node` (24). On qliphoth.cloud each session is a bubblewrap sandbox (`QLIPHOTH_RUNNER=bwrap`): no network, separate namespaces, a read-only system, a private `/work` deleted at the end, up to 150 MB of memory, half a CPU core, 64 processes and 64 MB per file. A self-hosted node can use `QLIPHOTH_RUNNER=docker` instead (one container per session, optional gVisor).
- The receipt is signed by the node; `qliphoth verify` checks it, and the CLI refuses a receipt signed by a different node than the one that opened the session.
- Plain `http://` is only accepted for localhost.

### Funding an account

Deposits go through `QliphothVault` (`contracts/`): `deposit(bytes20 account, uint256 amount)` pulls a 6-decimal stablecoin (USDG on Robinhood Chain by default) and emits `Deposit(account, from, amount)`. The node watches those events and credits the account once, after `QLIPHOTH_CONFIRMATIONS` blocks (default 3), keyed by transaction and log index so a rescan never pays twice.

- In a browser: `https://qliphoth.cloud/fund?account=<your account>` connects a wallet and does the approve and the deposit.
- From any wallet or script: approve the vault for the amount, then call `deposit(account, amount)`.

Deposits pay for compute on that node; they are not withdrawable back to the depositor. Unused session budget always returns to the account balance. The vault owner (the node operator) can withdraw what was paid in.

To deploy a vault: `cd contracts && npm install && npx hardhat test`, then
`DEPLOYER_KEY=… OWNER=0x… npx hardhat run scripts/deploy.js --network robinhood` and put the printed `QLIPHOTH_VAULT` / `QLIPHOTH_VAULT_FROM` into the node's service file.

### API

| | |
| --- | --- |
| `GET /v1/node` | node id, rate, workers (public) |
| `GET /v1/account` | balance, held funds, recent sessions |
| `POST /v1/sessions` `{worker, budget}` | open a sandbox, hold the budget |
| `POST /v1/sessions/:id/exec` `{cmd}` | run a command, output streamed as NDJSON |
| `POST /v1/sessions/:id/stop` | close, settle, return the signed receipt |
| `GET /v1/sessions/:id` | status, and the receipt once closed |
| `GET /v1/receipts/:id` | a closed session's receipt (public) |

Signed requests carry `x-qliphoth-key` (spki, base64), `x-qliphoth-ts` (ms), `x-qliphoth-nonce` and `x-qliphoth-sig`: an ed25519 signature over `METHOD\nPATH\nTS\nNONCE\nsha256(body)`. Requests older than 60 seconds or with a reused nonce are refused.

## Qliphoth Scan

[qliphoth.cloud/scan](https://qliphoth.cloud/scan) lists every session the public node has closed, with live totals. Opening one fetches its receipt and checks the ed25519 signature in your browser (WebCrypto), with a tamper test: edit the seconds or the price and the check fails. Cloud runs on the public node print their Scan link.

## Playground, burn tracker, share cards, holder seconds

- [qliphoth.cloud/play](https://qliphoth.cloud/play) runs Python or Node from the browser in the same sealed sandbox the CLI uses. The browser makes its own ed25519 key (WebCrypto) and signs every request exactly like the CLI, so the account is the key and there is no sign-up.
- [qliphoth.cloud/burns](https://qliphoth.cloud/burns) lists every transfer of the token to the burn address, read from Robinhood Chain (`site/extras.mjs`): the dev burn, each buyback, the running total and a transaction link.
- On Scan, a verified receipt can be downloaded as a share card (drawn in the browser) or posted to X.
- Holder seconds: a wallet holding at least `HOLDER_MIN` tokens signs a free message, the site checks the balance and asks the node to credit `HOLDER_AMOUNT` to the playground account, once per wallet and per account every 24 hours, capped by `HOLDER_DAY_CAP` a day. The site reaches the node on `POST /v1/internal/credit`, which only answers a direct loopback call carrying `QLIPHOTH_INTERNAL_KEY` and refuses anything that came through the reverse proxy.

## Agents (MCP)

Qliphoth is also an MCP server, so an agent can rent the sandbox itself: run code, pay by the second, get a verified receipt.

```sh
# Claude Code
claude mcp add qliphoth -- npx -y qliphoth mcp

# Claude Desktop, Cursor and other MCP clients: prints the JSON block
npx qliphoth mcp setup
```

| tool | what the agent gets |
| --- | --- |
| `qliphoth_run` | One-shot: runs `code` (python, node or sh) or a `command` in a sealed sandbox, with optional input `files` and `outputs` to bring back. Returns stdout, stderr, exit code, seconds, paid and refund, and the receipt, already verified. |
| `qliphoth_session_open` | Opens a sandbox that stays up across calls for multi-step work. Billed per second while open, closed after 2 idle minutes. |
| `qliphoth_exec` | Runs in an open session; `/work` is kept between calls. Takes `files` and `outputs`. |
| `qliphoth_session_close` | Pays the seconds, refunds the rest, returns the verified receipt. |
| `qliphoth_account` | Account id, balance, free trial, rate, workers, how to fund. |
| `qliphoth_quote` | The price of a number of seconds. |
| `qliphoth_verify` | Checks a receipt by session id, URL or JSON. |
| `qliphoth_receipts` | The latest receipts on this machine. |

`files` places inputs in `/work` (text `content` or a `local_path`, 512 KB per call); `outputs` brings files back to `~/.qliphoth/files/<session>/`, with text up to 64 KB inline. Paths must stay inside `/work`.

Each `qliphoth_run` may hold at most 0.10 USDG by default (`--max-budget` or `QLIPHOTH_MAX_BUDGET` to change it). The account is the same local key the CLI uses.

## Run a node

A node needs a Linux server of its own: strangers' code runs on it, inside containers. Do not use a machine that hosts anything else.

```sh
# on a fresh Ubuntu 22.04/24.04 server, with DNS for the hostname pointing at it
# copy this folder to the server first (rsync or scp), then inside it:
sudo DOMAIN=api.example.com bash deploy/install.sh

# credit an account (the id comes from `qliphoth account`)
sudo -u qliphoth QLIPHOTH_DATA=/var/lib/qliphoth node /opt/qliphoth/server/main.js credit 0x… 5.00
```

The script installs Docker, Node 22 and Caddy (HTTPS), creates a `qliphoth` system user, pulls the worker images, and starts `qliphoth.service`. Settings are environment variables in `deploy/qliphoth.service`: `QLIPHOTH_RATE`, `QLIPHOTH_NETWORK` (`none` by default), `QLIPHOTH_MEMORY`, `QLIPHOTH_CPUS`, `QLIPHOTH_MAX_SESSIONS`, `QLIPHOTH_MAX_PER_ACCOUNT`, `QLIPHOTH_IDLE`, `QLIPHOTH_MAX_BUDGET`. The ledger is SQLite at `/var/lib/qliphoth/ledger.db`; the node key sits next to it. If the node restarts with sessions open, it removes their sandboxes and refunds them in full.

To try it locally: `QLIPHOTH_RUNNER=docker node server/main.js` with Docker running (needs Node 22.13+ for `node:sqlite`).

## Commands

| command | what it does |
| --- | --- |
| `qliphoth run [--budget 2.00] [--worker name] [--cloud [url]] -- <cmd> [args]` | Runs the command, meters it by the second, stops it if the budget runs out, signs a receipt. Exits with the command's exit code (124 if the budget ran out). |
| `qliphoth quote <seconds> [--rate]` | What that many seconds cost. |
| `qliphoth receipts [--json]` | Every receipt on this machine, newest first. |
| `qliphoth verify <file \| session id>` | Checks a receipt's signature. Any edit to any field breaks it. |
| `qliphoth account [--cloud [url]]` | Your account id, and with a node, its balance and recent sessions. |
| `qliphoth whoami` | Your key's id and public key. |
| `qliphoth mcp [--max-budget 0.10]` | MCP server on stdio for agents; `qliphoth mcp setup` prints the client config. |

Billing is per started second, in USDG with 6 decimals, computed in integers so it never rounds wrong. The default rate is 0.0004 USDG/s and the default budget 2.00 USDG.

## The receipt

```json
{
  "v": 1,
  "mode": "local",
  "session": "0x7f3a…c21e",
  "worker": "python",
  "seconds": 412,
  "rate": "0.000400 USDG/s",
  "budget": "2.000000 USDG",
  "paid": "0.164800 USDG",
  "refund": "1.835200 USDG",
  "status": "completed",
  "settlement": "local",
  "execs": [{ "cmd": "python scraper.py", "code": 0, "signal": null }],
  "output": "sha256:91c7…",
  "node": { "id": "0x3a93…306e", "pub": "MCowBQYDK2VwAyEA…" },
  "sig": "5d0a…"
}
```

- `output` is the sha256 of everything the command wrote to stdout and stderr, in order.
- `sig` is an ed25519 signature over the canonical JSON of every other field (keys sorted, no whitespace).
- `node.id` is the first 20 bytes of sha256 of the node's public key, so a receipt can't swap in another key.

The node key is created on first use at `~/.qliphoth/node.key` with mode 0600 and is never printed. Set `QLIPHOTH_HOME` to keep state somewhere else.

## SDK

```js
import qliphoth from "qliphoth"; // npm install qliphoth

const session = await qliphoth.open({ worker: "python", seconds: 600 });
const out = await session.exec("python main.py");
const receipt = await session.stop();

qliphoth.verifyReceipt(receipt); // { ok: true }
```

`open` takes `budget` (USDG) or `seconds` (the same cap in time), plus `rate` and an `onTick` callback. `exec` takes a shell string or an `[cmd, ...args]` array and resolves with `{ code, signal, stdout, stderr }`.

## Develop

```sh
npm test                             # everything except the docker sandbox
QLIPHOTH_TEST_DOCKER=1 npm test      # with Docker running
cd contracts && npm install && npx hardhat test
# deposits end to end: (cd contracts && npx hardhat node) & QLIPHOTH_TEST_CHAIN=http://127.0.0.1:8545 npm test
```

The website is `web/` (single file, `node web/build.mjs`), served with the private owner panel and the $QLIPH buy back & burn engine by `site/server.mjs`.

## License

MIT
