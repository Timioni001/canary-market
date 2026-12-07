---
title: Proof of Risk
summary: A Groth16 proof, verified on Solana, that the Canary Score was computed by the published formula from on-chain canary data.
order: 11
---

# Proof of Risk

Every limit change on Canary Markets follows the Canary Score. Proof of Risk lets anyone check that score without re-running it: a zero-knowledge proof shows that the score's surface term was computed by the published formula from the canary odds and depths on chain, and a Solana program verifies the proof.

## What is proven

The circuit (`zk/risk_score`, Noir) takes the standard 3 x 3 grid: drifts of 2%, 5% and 10% within 15 minutes, 1 hour and 4 hours. Its public inputs are the YES odds of each cell in bps, the depth of each cell in whole collateral units, and the score it returns.

```text
envelope[i][j] = max of odds[i2][j2] over i2 >= i and j2 <= j
eff            = (depth * envelope + 2,000 * base) / (depth + 2,000)
excess         = max(eff - base, 0) * 10,000 / (10,000 - base)
surface        = sum(weight * excess) / sum(weight)
```

`base` is the quiet-market odds of each cell and `weight` is `threshold_bps / 100 / sqrt(horizon_minutes)`, the same parameters the risk engine uses (a test checks they agree). The envelope enforces the grid's logic: a drift past 10% is also a drift past 5%, and a drift within 15 minutes is also a drift within an hour. Everything is integer arithmetic, so the circuit, the Rust reference (`canary_math::zk`) and the TypeScript copy (`client/zk.ts`) give the same answer on shared test vectors.

## Binding to the chain

The risk controller writes each cell's odds and depth to the market's [risk oracle](/docs/api) on every `update_risk`. The verifier program (`zk/verifier`) receives only the proof and the claimed score. It reads the risk oracle account itself, checks its owner, discriminator and grid, and rebuilds every other public input from it. A proof made over any other numbers fails, and so does a wrong score.

## Toolchain

| Piece | Version |
|---|---|
| Circuit | Noir 1.0.0-beta.22 |
| Proving system | Groth16 on BN254 through Sunspot (gnark) |
| On-chain verifier | `gnark-verifier-solana` 2.0.0, using Solana's alt_bn128 syscalls |

## Measured

| | |
|---|---|
| Circuit size | 547 ACIR opcodes, 2,271 constraints |
| Proof | 388 bytes, made in about 0.2 seconds on a laptop-class CPU |
| Verification on devnet | 507,828 compute units ([transaction](https://explorer.solana.com/tx/3uDxfYnbWVsoqzrp8JrQgPX3HNwgh7JHQbtAqYdt8aywYFPfsHLyYVxKW5BYPCm7PjJR6fPLEw4yCD97DnKKigxL?cluster=devnet)) |

The verify transaction asks for 1.4M compute units. Verifier program: `4ot5FPHGWwTvA2T8mt92QSS9152Edv1D7JZusPAGJC81`.

## Run it

```bash
NARGO=/path/to/nargo SUNSPOT=/path/to/sunspot npm run prove-risk
```

The script reads the devnet risk oracle, computes the score, makes the proof and sends it to the verifier, then prints the transaction and its compute units. The Risk Feed shows the latest verified proof and marks each risk change a proof covers with "Verified by ZK proof".

## Limits

- **Trusted setup.** The proving and verifying keys in `zk/risk_score/keys` come from Sunspot's single-party setup, which keeps no protection against the toxic waste. That is fine for devnet. Production needs a multi-party ceremony such as Reilabs' gnark trusted-setup tool.
- **The proof checks the score; it does not gate it yet.** `update_risk` still computes the score on chain and applies it at once. The proof is an independent public check of the same computation. Making `update_risk` accept a score only with a proof would need the pool reads (about 985,000 compute units for nine pools) and the verification (about 508,000) in one transaction, which is above Solana's 1.4M limit. The next step is a two-transaction flow: one records the inputs, the next applies a proven score.
- **Grid.** The circuit covers the 3 x 3 grid. Another grid needs its own circuit and keys.
