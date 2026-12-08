import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";

export const metadata: Metadata = { title: "Risk disclosure" };

export default function Risk() {
  return (
    <LegalPage title="Risk disclosure" updated="December 2026">
      <p>Canary is experimental software running on Solana devnet with test tokens. No real funds are involved. This page describes the risks the product would carry if it ever handled real money.</p>
      <h2>Perpetual futures</h2>
      <p>Perpetuals can lose all the money you put in. Leverage makes losses faster. Funding payments can cost you money every hour you hold a position.</p>
      <h2>Changing limits</h2>
      <p>Max leverage, position limits and margin requirements change with feed risk. Limits can tighten while you hold a position, which can raise the margin you need. In the Halted state the market is reduce-only.</p>
      <h2>Liquidation</h2>
      <p>A position is liquidated only if it is underwater at both the trading feed and the independent reference price. This protects you from bad prints on the feed. It does not protect you from real market moves: if both prices agree that your position is underwater, it goes through the liquidation waterfall.</p>
      <h2>Signals</h2>
      <p>Signals are fully collateralized outcome contracts. A Signal share can expire worthless. A Signal settles void at 0.50 per share if the reference price has a data gap and no breach was recorded. Prices move with liquidity, so large trades cost more per share.</p>
      <h2>Protection</h2>
      <p>Canary Shield covers a share of the loss the optimizer estimates for a broken feed. It is not a guarantee. It pays only if the Signals in your basket settle YES.</p>
      <h2>Software</h2>
      <p>Smart contracts can have bugs. The programs have not been audited. Oracles and RPC providers can fail.</p>
      <p>Nothing on this site is financial advice.</p>
    </LegalPage>
  );
}
