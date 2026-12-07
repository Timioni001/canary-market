# Canary Markets: submission pack

Live app: https://canary-markets.timioni1490.workers.dev
Code: https://github.com/timioni001/canary-market
Network: Solana devnet with test tokens only.

## Description (150 words)

Canary Markets is a Solana perpetuals exchange that prices the risk of its own price feeds. Every market is paired with canaries: small prediction markets that ask whether the trading oracle will drift from an independent reference within 15 minutes, 1 hour or 4 hours. Their odds become a live Canary Score. The score sets max leverage, open interest caps and margin in real time and can halt new risk before a bad price spreads. A liquidation must fail at both the trading price and the reference price, and every one leaves a public receipt. Traders can add Canary Shield in one tap to cover the loss if a feed breaks. Vault depositors, canary market makers and keepers earn the fees and premiums. On replays of real oracle failures the protocol made 0 false liquidations where a standard exchange made 108 to 151. Seven programs run on Solana devnet today.

## What we built during the hackathon

- Seven Anchor programs on devnet: oracle aggregator, risk controller, canary pools, keeper registry, protection vaults, perp engine and a Groth16 risk verifier.
- Canary pools on a 3 by 3 grid of drift thresholds and time windows, with YES and NO tokens, split, merge, redeem and an escrowed order book.
- A risk controller that turns canary odds into a Canary Score, risk states, max leverage, open interest caps and margin multipliers.
- A staked reference oracle: a stake weighted median of up to 8 publishers with strikes and slashing.
- Dual price liquidation: an account is liquidated only if it fails at the reference price too, and each liquidation writes a Fair Liquidation Receipt.
- Canary Shield: a one tap hedge that buys the cheapest canary basket covering a chosen share of the loss, re-checked on chain with a max cost bound.
- A clearing waterfall: insurance, junior tranche, senior tranche, then auto deleveraging after a grace period.
- Desert Mode: if keepers stop for a day anyone can freeze the exchange, settle at the reference TWAP and exit from the browser.
- Proof of solvency: keepers post a Merkle root of every balance and users verify their own balance in the browser.
- Proof of Risk: a Noir circuit proves the Canary Score surface term and a verifier program checks it on devnet.
- A public risk oracle account plus a Rust crate, a TypeScript reader and an example lending program that reads it.
- A keeper, an indexer and five trading agents in one Cloudflare Durable Object, plus an API Worker with a Turnstile protected faucet.
- The web app: landing page, Simple and Pro trading, Canaries, Protect, Vault, Portfolio, Risk Feed, Receipts, Metrics, Status, docs and a litepaper.
- Four replays of real oracle failures that compare Canary on and off with the same engine code.

## Why Solana

Canary Markets only works if risk limits move as fast as prices. On Solana a keeper can post a new oracle price, recompute the Canary Score over nine pools and update leverage caps every few seconds for a fraction of a cent. The perp engine, the canary pools and the protection vaults call each other in one atomic transaction, so a Shield purchase and the position it covers can never drift apart. Pyth and Switchboard publish on Solana natively, which gives us two independent price sources without a bridge. Cheap transactions also let every liquidation keep a full on chain receipt and let keepers post a solvency root every ten minutes. Finally Groth16 verification fits in one transaction, so Proof of Risk runs on chain today rather than in a slide.

## X thread (6 posts)

1/ Most perp exchanges trust one price feed. When it breaks, traders get liquidated at prices that never really happened. We built Canary Markets on Solana so the exchange sees a broken feed coming. Live on devnet.

2/ Every market gets canaries: tiny prediction markets that ask "will this feed drift 2%, 5% or 10% from an independent reference in the next 15 minutes, hour or 4 hours?" Their odds become a live Canary Score.

3/ The score runs the risk engine. As the odds rise, max leverage falls, open interest caps tighten and new risk halts at the top state. No committee and no delay: it updates every few seconds on chain.

4/ Liquidations need two failures: the account must be underwater at the trading price and at the reference price. Every liquidation leaves a public Fair Liquidation Receipt with both prices and both checks.

5/ The proof: on a replay of a 7% oracle drift a standard engine made 108 false liquidations. With Canary on it made 0. Across four real failure replays the standard engine made 108 to 151. Canary made 0 every time.

6/ Traders add Canary Shield in one tap. Vault depositors, canary market makers and keepers earn the fees. Balances are provable against a posted Merkle root and the risk score has a ZK proof. Try it on devnet: https://canary-markets.timioni1490.workers.dev

## Video script (2 minutes)

**0:00 to 0:15. Problem.**
Screen: the landing page Problem timeline with the toggle on "Without Canary". Scroll through the four steps.
Voice: "Perp exchanges trust one price feed. When it drifts, healthy traders get liquidated at a price that never existed. It has already cost real traders real money."

**0:15 to 0:30. Insight.**
Screen: the landing hero with the live SOL-PERP Canary card. Point at the Canary Score, the max leverage bar and the odds chip.
Voice: "Markets are good at pricing risk. So we let them price the risk of the feed itself. Every market has a canary, and its odds run the exchange."

**0:30 to 1:05. Live demo.**
Screen 1: /app. Click Connect, pick the wallet, click Get test funds. Show the toast "10,000 test USDC and 0.05 SOL sent".
Screen 2: /app/trade?m=SOL-PERP in Simple Mode. Pick Long and $500, click Open. Show the toast "Long sent on devnet" and click View to open the explorer.
Screen 3: /app/canaries. Tap the 5% within 1 hour cell and show its odds.
Screen 4: /app/portfolio. Show the Devnet account card, then click Verify my balance and show "Verified".
Voice: "Test funds, a real devnet order, the canary odds behind it and a balance I can verify myself. All in under a minute."

**1:05 to 1:25. Star features.**
Screen: /app/protect, buy Canary Shield. Then /app/risk with the Proof of Risk card, then the Receipts tab.
Voice: "Canary Shield covers the loss if the feed breaks, in one tap. The risk score carries a ZK proof checked on chain. And every liquidation leaves a receipt with both prices."

**1:25 to 1:40. Proof.**
Screen: /protocol#replay. Run the demo drift replay with Canary off, then on.
Voice: "Same engine, same 7% oracle drift. Canary off: 108 false liquidations. Canary on: zero. Across four real failure replays the standard engine made 108 to 151. Canary made zero."

**1:40 to 1:50. Who earns.**
Screen: /app/vault with the junior and senior tranches, then the landing Features section.
Voice: "Vault depositors earn trading fees and Shield premiums. Canary market makers earn the spread. Keepers earn a share of fees for every crank."

**1:50 to 2:00. What is next.**
Screen: /docs/private-positions, then back to the landing Final CTA "Trade with a canary on watch."
Voice: "Next: mainnet with more markets, private positions and the risk oracle for every lending protocol on Solana. Trade with a canary on watch."
