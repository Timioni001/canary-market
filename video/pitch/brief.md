# Pitch video brief

## Time limit

The event rules we have do not set a video length, so the default applies: 3:00. The cut ends at least 3 seconds under, so the target is 2:30 to 2:57.

## Structure, from a winning sample

We studied a winning hackathon pitch (Roster Finance, 3:00). What made it work:

1. **Who and what, in one breath.** The founder names the product and its value in the first ten seconds.
2. **The problem with real numbers.** It shows the loss in dollars on the product's own landing page, not on slides.
3. **The core flow, live.** A real wallet does the main action with real numbers on screen.
4. **Why it holds up, then the vision.** It ends with what comes next and a thank you.
5. **Almost all real footage.** Text is made readable with zooms, not with slides.

Our cut follows the same order: INTRO (what Canary is), HOOK (one bad price, 108 liquidations, $113,543 lost), AHA (a live trade, Instinct, Reflexes), WHY IT WORKS (reference price, the replay with Instinct on, the ZK proof), TEAM and VISION. Brand cards appear only three times: a 1.3 s title, a 1.5 s name card and a 3.6 s end card.

## Product

Canary is a perpetuals exchange on Solana with a built-in brain called Instinct. Instinct reads Signals on every price feed and turns them into the Canary Score. Reflexes tighten max leverage, position limits and margin before a bad price lands. Canary Shield covers a trader in one tap. It runs on Solana devnet with test tokens.

## Audience and pain

- **Audience:** hackathon judges, perp traders and liquidity providers, and builders of Solana lending and trading protocols.
- **Pain:** every perp exchange trusts one price feed. When that feed prints a bad price, healthy traders are liquidated at a price that never traded, the vault takes the loss and profitable traders are deleveraged. Static limits do not see it coming.

## Aha flow

1. A trader opens a long on Trade with one tap. A real devnet transaction lands.
2. Instinct shows what the exchange senses: the Canary Score, nine Signals and the latest Reflexes.
3. A Signal reads "5% bad price within 1 hour: N% chance". When those odds rise, Reflexes lower max leverage on their own.
4. The same incident replayed without and with Instinct: 108 false liquidations become 0.

## Team

From git contributors (84 commits, December 6 to 8, 2026):

- **Timioni001:** sole builder. Seven Solana programs, the keeper, the indexer, the agents, the Workers and the web app.

## Footage sources (real product only)

- Landing page, Trade, Instinct, Risk Feed, Replay Lab and the Proof of Risk card, served from the production build at `localhost:4175` against live devnet data (local indexer and keeper reading devnet).
- A fresh keypair funded through the real devnet faucet. Every trade is a real devnet transaction.

## Banned or broken items

Do not show these:

- **Fair Liquidation Receipts list:** no liquidation has happened on devnet yet, so the list is empty.
- **The hosted site's live labels:** the hosted ops Worker has no keyed RPC yet, so the hosted site falls back to "Devnet · simulation". Record against the local live indexer instead.
- **Desert Mode exit:** it freezes the exchange for everyone.
- **Error toasts, empty states or loading states longer than 1 second:** trim them.
- **Personal data:** only the fresh devnet address may appear. No email, keys or seed phrases.
