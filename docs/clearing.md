---
title: Clearing and safety
summary: Desert Mode, liquidation receipts, proof of solvency, escrow at match time and the loss waterfall.
order: 9
---

# Clearing and safety

What happens when something goes wrong: a position goes bankrupt, the keepers stop, or someone asks whether the exchange can pay everyone back. Every rule here is enforced by the programs, and every result can be checked from public chain data.

## The loss waterfall

When a liquidated account owes more than it holds, the loss moves down this ladder. Each step runs only once the one above it is used up.

```text
 1. Liquidation     the book absorbs the position; a liquidator takes over what the book cannot
        │  the account's collateral is gone
        ▼
 2. Insurance fund  pays the rest of the bad debt (fed by 40% of trading fees)
        │  insurance is empty: the debt is recorded as the ADL deficit
        ▼
 3. Junior tranche  protection vault, first loss
        │
        ▼
 4. Senior tranche  protection vault, after junior is wiped out
        │  150 slots (about a minute) after the deficit opened
        ▼
 5. ADL             auto-deleveraging haircuts the most profitable, most levered positions
```

Steps 3 and 4 are one permissionless call, `protection::backstop`. It moves cash from the vault to the exchange through `perp_engine::repay_deficit`, and books the loss against the junior tranche's value before the senior's. Auto-deleveraging is refused until `deficit_since_slot + 150`, so the vault always gets the first chance. Keepers run the backstop automatically whenever insurance is empty and a deficit is open.

The ledger check after every instruction that moves money is

```text
total_collateral - pnl_settled + insurance + fee_pool  <=  vault balance + adl_deficit
```

`pnl_settled` adds up every realized profit and loss, so a profitable close never looks like missing money.

## Desert Mode

If no keeper has cranked the exchange for `desert_after_slots` (216,000 slots on devnet, about a day), anyone can call `trigger_desert_mode`. It is permanent. From then on:

- The exchange is withdraw-only. Deposits are refused and orders may only reduce positions.
- Funding and mark updates stop.
- Each market settles once, permissionlessly, at the 30-minute reference TWAP from the oracle ring (`settle_market_desert`). The formula is on [Prices, mark and funding](/docs/pricing).
- Every trader calls `desert_exit`, signed by them alone. It closes every position at its settlement price and pays the whole balance to their wallet. A negative balance is covered by insurance, then recorded for ADL.
- Open Signal pools can be frozen by anyone (`desert_freeze`) and then settle on their usual rules.
- Vault LPs call `protection::desert_withdraw`. Senior is paid from idle cash first. Junior is paid only from cash beyond the whole senior claim. Shares burn in proportion to what is paid, so an unpaid remainder stays claimable.

No keeper, indexer or frontend is needed. The app has an [Exit page](/app/exit) that builds each transaction in the browser from raw instruction bytes, and the repository has a script that needs only a key file and an RPC:

```bash
KEYPAIR=~/.config/solana/id.json RPC_URL=https://api.devnet.solana.com npm run desert-exit
```

**Test.** `programs/perp_engine/tests/desert.rs` runs random trading between five accounts on the real order book while keepers crank, proves Desert Mode cannot trigger while they are alive, halts them, checks the trigger only opens after the limit, settles at the TWAP and exits every account in random order. Every account receives exactly its equity at the settlement price and the vault covers every exit (200 random cases per run).

## Liquidation receipts

Every liquidation emits a `LiquidationReceipt` event in the same transaction. It holds:

| Field | Meaning |
|---|---|
| account, owner, market | who was liquidated, where |
| slot, time | when |
| trading price, reference price, mark price | the three prices the program saw |
| equity and maintenance at the trading price | with the margin ratio, `equity / maintenance` |
| equity and maintenance at the reference price | the same check at the independent price |
| unhealthy at each price | the result of each check |
| dual-feed required, confirmations | whether the feeds were apart, and how many consecutive checks agreed |

The transaction signature is the receipt's address. Open any receipt at `/app/receipt?sig=<signature>`: the page reads the event straight from the transaction logs on devnet and leads with the verdict, for example "Liquidated only because it was unhealthy at both prices." Portfolio lists the connected wallet's receipts and the Risk Feed has a Receipts tab.

## Proof of solvency

Every ten minutes a staked keeper hashes every balance into a Merkle tree and posts the root with `post_solvency_root`:

```text
leaf = sha256(0x00 | kind | account | owner | amount as i128 LE)    kind 0 margin equity, 1 vault position
node = sha256(0x01 | left | right)
```

Leaves are sorted by kind and account, and an odd node moves up a level unchanged. The program records the root, the number of leaves and the margin liabilities next to the vault balance it reads on chain, so the collateral side is never self-reported. The API Worker serves the leaves at `GET /solvency`.

**Verify my balance** on the Portfolio page downloads the leaves, rebuilds the root in the browser, compares it with the root on chain and finds the wallet's own leaves with their proofs. The Metrics page shows the latest root, the collateral to liabilities ratio and the time of the last proof.

## Escrow at match time

A fill must never point at money that already left.

- **Perps.** A maker's fill sits in the event queue until the crank applies it. While any fill for an account is queued, `withdraw` and `desert_exit` are refused for that account (`PendingFills`). The taker's side settles inside `place_order` itself.
- **Canary order book.** `place_canary_order` moves the order's full cost into an escrow account owned by the order at placement. Matching pays only from escrow, so a balance change between match and settlement cannot create a phantom fill.

The test `a_matched_fill_locks_the_maker_until_cranked` matches two accounts, checks the maker is locked and the taker is not, cranks, and checks both legs exist and net to zero.
