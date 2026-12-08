# Canary: submission pack

Live app: https://canary-markets.timioni1490.workers.dev
Code: https://github.com/timioni001/canary-market
Network: Solana devnet with test tokens only.

## One line

Canary is a perpetuals exchange on Solana with a built-in brain called Instinct that senses bad prices before they land and tightens risk by reflex.

## Description

Canary is a perpetuals exchange on Solana. You trade SOL-PERP on an on-chain order book with Simple and Pro modes, portfolio margin and funding. What sets it apart is Instinct, a brain built into the exchange.

Every perp exchange trusts its price feed. When the feed prints a bad price, healthy traders are liquidated at a price that never traded and the vault absorbs the loss. Static risk limits cannot see this coming.

Instinct watches each feed through Signals. A Signal is a fully collateralized YES and NO contract that asks one question: will this feed drift 2%, 5% or 10% from an independent reference within 15 minutes, 1 hour or 4 hours? Participants back their read with money, so the odds rise when trouble builds. Instinct folds the nine Signals into one Canary Score.

The score drives Reflexes. As it rises, Reflexes lower max leverage, tighten position limits, raise margin and finally halt new risk. Each change is public and carries a zero-knowledge Proof of Risk. A position is liquidated only if it fails at both the trading price and the reference price, and every liquidation leaves a Fair Liquidation Receipt. Traders add Canary Shield in one tap to cover the loss if the feed breaks. If keepers ever stop, Desert Mode lets everyone exit at the last fair price.

On replays of four real oracle failures a standard engine made 108 to 151 false liquidations. With Instinct on, Canary made none. Seven programs run on Solana devnet today.

## Short description (50 words)

Canary is a perpetuals exchange on Solana with a built-in brain. Instinct reads Signals on every price feed and turns them into a live Canary Score. Reflexes tighten leverage before a bad price lands, liquidations need two prices to agree and Canary Shield covers you in one tap.

## What we built during the hackathon

- **The perp exchange.** An on-chain order book with crank-matched fills, portfolio margin, funding, a guarded mark price and Simple and Pro trading screens.
- **Instinct.** Nine Signals per market on a 3 by 3 grid of drift thresholds and time windows. Each is a fully collateralized YES and NO contract priced by our own implementation of Paradigm's pm-AMM, with split, merge, redeem and an escrowed order book.
- **Reflexes.** A risk controller that turns Signal odds into the Canary Score, four risk states, max leverage, open interest caps and margin multipliers, with rate caps and hysteresis.
- **A staked reference oracle.** A stake-weighted median of up to 8 publishers with strikes and slashing. Signals settle on it and never on the feed they watch.
- **Dual price liquidation.** An account is liquidated only if it fails at the reference price too. Each liquidation writes a Fair Liquidation Receipt.
- **Canary Shield.** A one-tap hedge that buys the cheapest Signal basket covering a chosen share of the loss, re-checked on chain with a max cost bound.
- **A clearing waterfall.** Insurance, junior tranche, senior tranche, then auto-deleveraging after a grace period. The vault and the insurance fund hedge themselves by reflex.
- **Desert Mode.** If keepers stop for a day anyone can freeze the exchange, settle at the reference TWAP and exit from the browser.
- **Proof of solvency.** Keepers post a Merkle root of every balance and users verify their own balance in the browser.
- **Proof of Risk.** A Noir circuit proves the Canary Score surface term and a verifier program checks the Groth16 proof on devnet.
- **A public risk oracle.** One account per market, a Rust crate, a TypeScript reader and an example lending program that reads Canary's Instinct.
- **Operations.** A keeper, an indexer and five trading agents in one Cloudflare Durable Object, plus an API Worker with a Turnstile-protected devnet faucet.
- **The web app.** Landing page, Trade, Markets, Portfolio, Shield, Vault, Instinct, Risk Feed, Receipts, Metrics, Status, docs and a litepaper.
- **Replays.** Four real oracle failure patterns that compare Instinct on and off with the same engine code.

## Why Solana

A perp exchange with instincts only works if its reflexes are faster than the market. On Solana a keeper can post a new oracle price, recompute the Canary Score over nine Signals and update leverage caps every few seconds for a fraction of a cent. The perp engine, the Signal pools and the protection vaults read each other in one atomic transaction, so a Shield purchase and the position it covers never drift apart. Pyth publishes natively on Solana, which gives the exchange a fast trading feed without a bridge. Cheap transactions let every liquidation keep a full receipt on chain and let keepers post a solvency root every ten minutes. Groth16 verification fits in one transaction, so Proof of Risk runs on chain today. Any Solana program can read the risk oracle in the same transaction as its own logic.

## X thread (6 posts)

1/ Canary is a perp exchange on Solana with instincts. It senses bad prices before they land and protects your trade by reflex. Live on devnet.

2/ Most perp exchanges trust one price feed. When it breaks, healthy traders get liquidated at a price that never traded. Static limits never see it coming.

3/ Canary has a built-in brain called Instinct. Signals on every feed ask: will this price drift 2%, 5% or 10% from an independent reference within the hour? Their odds become the Canary Score.

4/ The score drives Reflexes. As it rises, max leverage falls, limits tighten and new risk halts at the top state. Every Reflex is public and the score carries a ZK proof checked on chain.

5/ Liquidations need two failures: the trading price and the reference price. On four real failure replays a standard engine made 108 to 151 false liquidations. Canary made 0.

6/ Add Canary Shield in one tap to cover a broken feed. Verify your own balance against a posted Merkle root. Try it on devnet: https://canary-markets.timioni1490.workers.dev

## Videos

- Pitch: `video/pitch` (brief, script, report and the final MP4 with captions).
- Technical walkthrough: `video/technical` (brief, script, report and the final MP4 with captions).

Each folder has a `brief.md`, a `script.md` and a `report.md` with the QA results.
