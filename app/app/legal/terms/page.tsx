import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";

export const metadata: Metadata = { title: "Terms" };

export default function Terms() {
  return (
    <LegalPage title="Terms" updated="December 2026">
      <p>Canary Markets is a hackathon project. By using this site you accept these terms.</p>
      <h2>Test network only</h2>
      <p>The site connects to Solana devnet. Devnet tokens have no value. Do not send real assets to any address shown here.</p>
      <h2>No warranty</h2>
      <p>The software is provided as is, without warranty of any kind. It may be changed, reset or taken offline at any time, and devnet balances may be lost.</p>
      <h2>No advice</h2>
      <p>Nothing on this site is financial, legal or tax advice.</p>
      <h2>Open source</h2>
      <p>The source code is public on GitHub. Third-party components keep their own licenses, listed in the README.</p>
    </LegalPage>
  );
}
