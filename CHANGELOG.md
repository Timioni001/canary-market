# Changelog

## Architecture upgrades (December 2026)

- **U1 Desert Mode.** If no keeper cranks for a day, anyone can make the exchange withdraw-only, settle each market at the 30-minute reference TWAP and exit in the browser or with `npm run desert-exit`.
- **U2 Staked reference oracle.** The reference is a stake-weighted median of up to 8 staked publishers with strikes and slashing; the mark and funding now have caps, an oracle band and a sampled premium.
- **U3 Liquidation receipts.** Every liquidation emits a receipt with both prices and both health checks, viewable at `/app/receipt?sig=`.
- **U4 Proof of solvency.** Keepers post a Merkle root of every balance every ten minutes; Verify my balance rebuilds it in the browser.
- **U5 Simple and Pro modes.** New visitors get a three-tap trade screen with Canary Shield on by default; Pro is the full terminal.
- **U6 Risk oracle.** A versioned risk oracle account per market, the `canary-risk-oracle` crate, a TypeScript reader and an example lending program.
- **U7 Bonded markets.** Anyone can list a market with an isolated-margin bond priced by its own canary odds, re-checked and slashable by stake vote.
- **U8 Outcome tokens.** Canary pools mint YES and NO tokens with split, merge, redeem, nested merges across thresholds and an escrowed order book.
- **U9 Ghost fills.** A queued maker fill locks withdrawals and Desert exits for that account until it is cranked.
- **U10 Optimistic resolution.** A bonded propose and dispute flow settles a pool whose oracle record is missing, with stake votes for disputes.
- **U11 Clearing layer.** Bad debt goes liquidation, insurance, junior tranche, senior tranche, then auto-deleveraging after a grace period.
- **U12 Proof of Risk.** A Noir circuit proves the Canary Score surface term from the risk oracle's odds and depths; a Groth16 verifier on devnet checks it in about 508k compute units.
- **U13 Private positions (roadmap).** Researched Token-2022 confidential balances and Arcium; the design for encrypted canary batches with viewing keys is at `/docs/private-positions`, not built yet.

## Fixes

- **Canary math compute cost.** The depth probe solved from scratch with an exact tolerance and each fixed-point multiply did two overflow-checked 128-bit operations, so a risk update over nine pools ran past Solana's 1.4M compute limit. Depth now starts from the pool's own score with a 1e-4 price tolerance, and 64-bit operands take a native path with identical results. A full risk update now measures about 985k compute units on devnet.
- **Risk oracle depth.** The risk oracle publishes each cell's depth (`depth_units`) in its former reserved space, with no change to any existing field.
