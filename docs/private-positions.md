---
title: Private positions (roadmap)
summary: Design for keeping canary position sizes private with Arcium encrypted batches and Token-2022 confidential balances, with viewing keys for selective disclosure. Not built yet.
order: 12
---

# Private positions (roadmap)

Status: **designed, not built.** This page records the research and the design. Nothing on this page runs on devnet today.

## Why it matters

A canary is most useful when the people who know first trade first. A trader who sees a feed degrading can buy YES on the matching cell and the whole exchange tightens its limits before the drift lands. Today every canary trade is public: the trader's wallet, the side and the size are in the transaction and in the `Traded` event. An informed trader who does not want to reveal what they know, or who does not want to be copied, may stay out. Private positions keep the price and depth public, which is the signal, and hide who holds what and how much.

## What we checked

Both options were checked against official documentation and the live clusters on 7 December 2026.

**Token-2022 confidential balances.** The extension encrypts token balances and transfer amounts with twisted ElGamal, plus an AES copy of the available balance for the owner ([docs](https://www.solana-program.com/docs/confidential-balances/encryption)). A mint can carry an optional auditor ElGamal key; every transfer then also encrypts the amount to the auditor ([overview](https://www.solana-program.com/docs/confidential-balances/overview)). Account owners can share their own decryption key for read access. Deposits and withdrawals between the public and confidential balances move a cleartext amount ([mint and burn](https://www.solana-program.com/docs/confidential-balances/mint-burn)). The extension must be set when the mint is created.

The proofs these instructions need are checked by the ZK ElGamal proof program. That program was disabled in 2025 and is enabled again. `solana feature status` shows the re-enable gate `zkexuyPRdyTVbZqEAREueqL2xvvoBhRgth9xGSc1tMN` active since epoch 982 on mainnet and epoch 1055 on devnet.

**Arcium.** Arcium runs encrypted computations on multi-party computation clusters coordinated by a Solana program ([developers](https://docs.arcium.com/developers)). A client encrypts inputs with the Rescue cipher after an X25519 key exchange with the cluster ([encryption](https://docs.arcium.com/developers/encryption)). Each value is owned either by the cluster (`Enc<Mxe, T>`) or shared with one user (`Enc<Shared, T>`), and a computation can re-encrypt a result to any chosen public key ([sealing](https://docs.arcium.com/developers/encryption/sealing)). A program queues a computation with `queue_computation` and receives the result in an `#[arcium_callback]` instruction, which can write ciphertexts to a persistent account ([callback accounts](https://docs.arcium.com/developers/program/callback-accs)). The docs list a devnet cluster (offset 456) and a mainnet cluster (offset 2026) ([deployment](https://docs.arcium.com/developers/deployment)).

## Why confidential balances alone are not enough

- The canary pool prices every trade on the pm-AMM curve. The program has to know the size in the clear to move the price, so a confidential transfer cannot hide the trade from the pool or from anyone reading the pool before and after.
- Collateral enters and leaves the pool through deposits and withdrawals, which are public.
- YES and NO tokens are minted today with the classic SPL Token program. Confidential balances need Token-2022 mints created with the extension, so every pool would need new mints.
- A confidential transfer needs proofs made from the account's secret key. The canary pool is a program-owned account with no secret key, so it cannot send confidentially on its own.

Confidential balances still help after the trade: a holder can move YES or NO tokens to another wallet without showing the amount.

## Design

The design hides the size of each trade inside a short batch. The pool only sees the net flow of the batch, and each trader's fill is encrypted to that trader.

1. **Encrypted orders.** A trader encrypts side, size and limit price with the cluster key (`Enc<Shared, Order>`) and calls `submit_private_order` with an escrowed collateral cap. The cap is public and can be rounded to buckets to hide the real size.
2. **Batch window.** Orders collect for one canary batch (for example 20 slots). The keeper then queues one Arcium computation for the batch.
3. **Encrypted matching.** The computation nets YES against NO inside the batch, prices the net flow on the same pm-AMM curve, splits the fill pro rata and checks each trader's limit. It reveals only the net trade and the new pool price.
4. **Callback.** `#[arcium_callback]` applies the net trade to the pool in the clear, so the canary surface and the risk controller stay exactly as they are. Each trader's position is stored as a ciphertext owned by the cluster, and a copy is sealed to the trader's key.
5. **Settlement.** After the pool settles, a redeem computation turns a private position into a payout. The payout leaves through a public withdrawal by default, or into a Token-2022 confidential balance once collateral has a confidential mint.
6. **Viewing keys.** Each trader can seal a position to any public key they choose, such as an auditor or a counterparty. A market can also name a standing auditor key that every fill is sealed to, the same role as the auditor key on a confidential mint.

What stays public: the pool price and depth after each batch, the net flow of each batch, the escrow buckets and which wallets took part. What is hidden: each trader's side, size and position.

## Risks and open questions

- **Risk engine unchanged.** The risk controller reads pool prices and depths, which stay public. The score and limits do not change.
- **Math inside MPC.** The pm-AMM needs the normal CDF and its inverse. Inside a circuit they have to be fixed-point approximations with known error bounds, and the cost per batch must be measured.
- **Latency.** Fills land one batch later than a direct trade. Desert Mode and settlement must refuse new private orders and let open ones cancel against their escrow.
- **Trust.** Privacy holds as long as the Arcium cluster does not collude past its threshold. Correctness of the pool state rests on the callback's signed outputs.
- **Small batches leak.** A batch with one trader reveals that trader's size. The window needs a minimum number of orders, or a fallback to the public path.

## Milestones

1. Write the batch circuit in Arcis for a single cell, with a fixed-point pm-AMM step tested against `canary-math`.
2. Deploy the MXE to the devnet cluster and add `submit_private_order` and the callback to the canary program behind a feature flag.
3. Add sealed position reads to the client and a viewing key screen in the app.
4. Move collateral to a Token-2022 mint with confidential balances and an auditor key, so payouts can stay private too.
