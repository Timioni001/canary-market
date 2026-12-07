# Hosting on Cloudflare

Live:

- Site: https://canary-markets.timioni1490.workers.dev
- API: https://canary-markets-api.timioni1490.workers.dev/health
- Operator: https://canary-markets-ops.timioni1490.workers.dev/health

| Piece | Where it runs | Config |
|---|---|---|
| Web app, docs, litepaper | Workers static assets | `app/wrangler.jsonc` |
| Faucet, prices and solvency API | Worker with KV, a rate limit binding and Turnstile | `cloudflare/api/wrangler.jsonc` |
| Keeper, five trading agents, indexer | One Durable Object with SQLite storage, woken by an alarm every `TICK_MS` and a cron watchdog | `cloudflare/ops/wrangler.jsonc` |
| Proof of Risk prover | GitHub Actions (Noir and the Groth16 prover need a native toolchain and minutes of CPU) | `.github/workflows` |

### Operator status and what needs a key

The operator Worker is deployed with `OPS_SECRET_KEY`, `AGENT_KEYS` and `SOLVENCY_PUBLISH_TOKEN`. It still needs `RPC_URL`:

- Public devnet (`api.devnet.solana.com`) refuses requests from Cloudflare IPs.
- Keyless public endpoints tried from the Worker answer 429 on the first loop (OnFinality) or need a paid plan (dRPC, Ankr).
- A free keyed devnet RPC works: Helius (free plan) or Alchemy (free plan). Create a devnet URL there and set it with no echo:

```bash
npx wrangler secret put RPC_URL --name canary-markets-ops
npx wrangler secret put RPC_URL --name canary-markets-api
curl https://canary-markets-ops.timioni1490.workers.dev/start
```

Until then the same Worker runs locally (`npx wrangler dev --port 8799` in `cloudflare/ops`, with `RPC_URL` pointing at a small Node relay to public devnet) and does the same work. Stop the local copy once the hosted one reports `ok`, so two operators never crank with one wallet.

What cannot run in Workers, and where it runs instead:

- The Switchboard SDK needs Node APIs. The Worker bundles a stub, and the reference price is the staked publishers' median.
- Proof generation (Noir, Groth16) needs native binaries and more CPU than a request allows. It runs on GitHub Actions; the Worker only reads verified proofs.

Secrets never go in the repository. Worker secrets are set with `wrangler secret put`. Local values for `wrangler dev` go in `cloudflare/api/.dev.vars`, which git ignores.

## 1. Sign in

```bash
cd app && npx wrangler login
```

In CI, set the `CLOUDFLARE_API_TOKEN` secret (template "Edit Cloudflare Workers") and the `CLOUDFLARE_ACCOUNT_ID` variable instead. See section 5.

## 2. Turnstile

In the Cloudflare dashboard, add a Turnstile widget for the site's hostname. Keep the site key (public) and the secret key (private).

## 3. API Worker

```bash
cd cloudflare/api
npm ci
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put RPC_URL              # devnet RPC, for example a Helius devnet URL
npx wrangler secret put FAUCET_SECRET_KEY    # the faucet keypair: the 64-number JSON array
npx wrangler secret put PYTH_API_KEY         # from a Pyth Terminal account; prices the coins its plan covers
npx wrangler deploy
```

Then set these in `wrangler.jsonc` and deploy again:

- `ALLOWED_ORIGINS`: the site origin, for example `https://canary-markets.<subdomain>.workers.dev`
- `USDC_MINT`: `collateralMint` from `.canary/devnet.json`, written by `npm run setup`

The first deploy creates the KV namespace and writes its id into `wrangler.jsonc`. Commit that id so CI deploys reuse it.

Until `USDC_MINT`, `RPC_URL`, `FAUCET_SECRET_KEY` and `TURNSTILE_SECRET_KEY` are all set, `/health` reports `"faucet": false`, the faucet answers 503 and the app keeps its paper balance.

### Live prices

The app lists 26 classic coins (`app/public/markets.json`, built into both the app and this Worker). A coin is listed while it has a fresh price, read from two sources side by side:

- **This Worker.** Pyth's Hermes API needs an API key since August 26, 2026, and the key must stay on a server. With `PYTH_API_KEY` set, `/prices` returns the latest price of each coin the key's plan covers and `/health` reports `"prices": true`. Each Worker instance asks Hermes at most once every 2 seconds, however many visitors are polling.
- **Solana devnet.** Pyth keeps SOL, BTC, ETH, JUP, PYTH and RAY updated on devnet. The app reads those price accounts directly, with no key.

Each coin keeps the more recent of the two prices.

A Pyth plan may not cover every feed, and Hermes then refuses the whole request. The Worker retries one feed per request, skips the refused feeds and asks again every 30 minutes, so coins appear on their own when the plan grows. Keep the catalog at 45 coins or fewer so that probe stays under the 50 subrequests a free-plan Worker may make.

To change the list, edit `CLASSIC` in `app/scripts/gen-catalog.mjs`, run `cd app && node scripts/gen-catalog.mjs` and redeploy both Workers.

### Faucet wallet

The faucet sends from its own balance and holds no authority, so a leaked key can only lose what it holds.

```bash
solana-keygen new --no-bip39-passphrase -o faucet.json   # keep this file out of the repo
FAUCET=$(solana-keygen pubkey faucet.json) npm run fund-faucet
```

`fund-faucet` runs from the repository root with the admin keypair. It mints 1,000,000 dUSDC to the faucet and tops it up to 2 devnet SOL. Each drip sends 10,000 dUSDC and 0.05 SOL, once per wallet per day and at most three per IP per day, after a Turnstile check.

### Routes

| Route | Body | Result |
|---|---|---|
| `GET /health` | | `{ ok, faucet, prices }` |
| `GET /prices` | | `{ t, prices: { SOL: [price, confidence, publishTime] } }`, cached 2 seconds |
| `POST /faucet` | `{ wallet, token }` | `{ ok, signature, usdc, sol }` |
| `POST /waitlist` | `{ email, token }` | `{ ok }`, the same whether or not the address was already listed |

`token` is the Turnstile token. The POST routes are limited to 5 requests a minute per IP in each Cloudflare location. `/prices` is polled by every open app, so it relies on its cache instead.

## 4. Web app

```bash
cd app
NEXT_PUBLIC_SITE_URL=https://<site origin> \
NEXT_PUBLIC_RPC_URL=https://api.devnet.solana.com \
NEXT_PUBLIC_API_URL=https://canary-markets-api.<subdomain>.workers.dev \
NEXT_PUBLIC_TURNSTILE_SITE_KEY=<site key> \
npm run build
npx wrangler deploy
```

Also set `NEXT_PUBLIC_INDEXER_URL` and `NEXT_PUBLIC_KEEPER_URL` once those services run. The build writes `out/_headers`, whose Content Security Policy only allows network calls to the hosts above, so rebuild whenever one changes.

Without `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` the waitlist form is hidden and Get test funds credits the paper balance.

## 5. Continuous deployment

`.github/workflows/ci.yml` runs every test on each push. On `main` it also deploys both Workers when the repository has:

- secret `CLOUDFLARE_API_TOKEN`
- variable `CLOUDFLARE_ACCOUNT_ID`
- variables for the build: `SITE_URL`, `RPC_URL`, `API_URL`, `TURNSTILE_SITE_KEY`, and later `INDEXER_URL`, `KEEPER_URL`

## Local checks

```bash
cd cloudflare/api && npm test            # 15 tests: routes, cooldowns, Turnstile, drip transaction, prices
cd cloudflare/api && npx wrangler dev    # local Worker on :8787 with local KV
cd app && npx wrangler deploy --dry-run  # confirms the site bundle
```

For local development, Turnstile's test keys always pass: site key `1x00000000000000000000AA`, secret key `1x0000000000000000000000000000000AA`.
