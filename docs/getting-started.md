---
title: Getting started
summary: Try Canary Markets in three steps, with or without a wallet.
order: 1
---

# Getting started

Canary Markets runs on Solana devnet with test tokens. Nothing here uses real money.

## Try it in three steps

1. **Get test funds.** Open [Portfolio](/app/portfolio) and press **Get test funds**. You receive 10,000 test USDC.
2. **Open a position.** Go to [Trade](/app/trade), pick a size and leverage, and place the order. The order form tells you in one line what you open, the margin you post and the move that would liquidate you.
3. **Protect it in one tap.** After your first trade a prompt offers **Protect it**. The Protect screen starts from your position, prices your loss if the price feed breaks and buys the cheapest canary basket that covers your chosen share of it.

Everything you do shows up in [Portfolio](/app/portfolio): positions, profit and loss, protection coverage and history.

## With or without a wallet

You do not need a wallet to try the product. Until the indexer is connected the app runs on the protocol simulator and every screen says **Devnet · simulation**. Orders go into a paper account kept in your browser.

To trade on devnet, connect any Wallet Standard wallet (Phantom, Solflare, Backpack) with the **Connect wallet** button. Switch the wallet to devnet first.

## What to look at first

| Screen | What it shows |
|---|---|
| [Markets](/app) | Every perp market with its live risk state, max leverage and the canary with the highest odds |
| [Canaries](/app/canaries) | The 3 x 3 risk surface. Each cell is a prediction market on feed drift |
| [Risk Feed](/app/risk) | The score over time and every state and limit change |
| [Replay Lab](/app/replay) | Four real incident patterns replayed with Canary off and on |
| [Metrics](/app/metrics) | What Canary prevents, in numbers |
| [Status](/app/status) | Live health checks against devnet |

## Run it locally

Requirements: Node 22 or later and Rust stable. For the programs: the Solana CLI (Agave) and Anchor 1.2.2.

```bash
npm install && (cd app && npm install)
cd app && npm run dev        # http://localhost:3000
```

See [Architecture](/docs/architecture) for the full system and the [README](https://github.com/timioni001/canary-market#readme) for deploying the programs to devnet.
