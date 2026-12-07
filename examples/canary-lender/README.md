# canary-lender

A minimal native Solana program that shows how another protocol reads the Canary Markets risk oracle.

One instruction. Accounts: the market's risk oracle (read-only). Data: the base loan-to-value in bps as a little-endian `u32`.

The program checks the oracle's owner, discriminator and version, refuses data older than 150 slots, then sets its loan-to-value with `canary_risk_oracle::example_ltv_bps`. It returns the result as return data (a little-endian `u32`) and logs it. A halted or stale feed lends nothing.

```bash
cargo test -p canary-lender
cargo-build-sbf --manifest-path examples/canary-lender/Cargo.toml
```

It is an example, not deployed. See the "On-chain risk oracle" section of `docs/api.md`.
