# Security policy

Canary Markets runs on Solana devnet with test tokens only. It has not been audited. Do not deposit real funds.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's **Report a vulnerability** button on this repository's Security tab (private vulnerability reporting). Do not open a public issue.

Include:

- the program or component affected, and the commit;
- steps to reproduce, ideally a failing test;
- the impact you expect (loss of funds, wrong liquidation, frozen market).

We aim to acknowledge reports within 3 business days and to share a fix plan within 10.

## Scope

In scope: the six programs in `programs/`, the shared math in `crates/canary-math`, the keeper, the indexer and the web app.

Out of scope: devnet test tokens, third-party oracles (Pyth, Switchboard) and wallets, denial of service against public RPC endpoints, and social engineering.

## Bug bounty

A bug bounty will open before mainnet, with rewards scaled to impact and paid for valid, previously unknown reports that follow this policy. Until then we credit reporters in the release notes with their permission.

## Safe harbor

We will not take action against good-faith research that follows this policy, avoids privacy violations and service disruption, and only uses test funds on devnet.

## More

The full list of invariants, the tests that enforce them and the threat model are in [docs/security.md](docs/security.md).
