import { test } from "node:test";
import assert from "node:assert/strict";
import { BN } from "../client/anchor.ts";
import { Keypair } from "@solana/web3.js";
import { rows, norm, camel } from "./ingest.ts";

const ctx = { sig: "S", ix: 0, slot: 10, ts: new Date(0), program: "perp_engine" };

test("normalizes Anchor values", () => {
  const k = Keypair.generate().publicKey;
  assert.equal(camel("cum_funding"), "cumFunding");
  assert.deepEqual(norm({ cum_funding: new BN("123456789012345678901234"), who: k, n: 5n }), { cumFunding: "123456789012345678901234", who: k.toBase58(), n: "5" });
  const id = Array.from(Buffer.concat([Buffer.from("SOL-PERP"), Buffer.alloc(8)]));
  assert.equal(norm(id), "SOL-PERP");
});

test("fills, liquidations and limit changes map to their tables", () => {
  const m = Keypair.generate().publicKey;
  const fill = rows({ name: "Fill", data: { market: m, maker: m, taker: m, price: new BN(1500), size: new BN(3), taker_side: 1 } }, ctx);
  assert.deepEqual(fill.map((r) => r.table), ["events", "fills"]);
  assert.equal(fill[1].values.price, "1500");
  assert.equal(fill[1].values.taker_side, 1);

  const lim = rows({ name: "LimitChanged", data: { risk_market: m, slot: new BN(10), field: 0, old: new BN(10), new: new BN(5), target: new BN(3), state: 2 } }, { ...ctx, program: "risk_controller" });
  assert.equal(lim[1].values.field, "max_leverage");
  assert.equal(lim[1].values.new_value, "5");

  const st = rows({ name: "StateChanged", data: { risk_market: m, slot: new BN(10), from: 0, to: 1, ema: new BN(0) } }, ctx);
  assert.equal(st[1].values.field, "state");

  const settle = rows({ name: "PoolSettled", data: { pool: m, outcome: 1, max_dev_bps: 700, max_gap_secs: 3 } }, ctx);
  assert.deepEqual(settle[1].values, { pool: m.toBase58(), status: "settled", outcome: 1, max_dev_bps: 700, max_gap_secs: 3, slot: 10 });

  assert.equal(rows({ name: "Unknown", data: {} }, ctx).length, 1, "kept in events only");
});

test("liquidation receipts, solvency roots and clearing events map to their tables", () => {
  const k = Keypair.generate().publicKey;
  const r = rows({ name: "LiquidationReceipt", data: {
    account: k, owner: k, market: k, slot: new BN(10), unix_ts: new BN(99), trading_price: new BN(100), reference_price: new BN(101), mark_price: new BN(100),
    deviation_bps: 100, equity_at_trading: new BN(5), maintenance_at_trading: new BN(8), margin_ratio_trading_bps: new BN(6250),
    equity_at_reference: new BN(6), maintenance_at_reference: new BN(8), margin_ratio_reference_bps: new BN(7500),
    unhealthy_at_trading: true, unhealthy_at_reference: true, dual_feed_required: true, confirmations: 2, required: 2,
  } }, ctx);
  assert.deepEqual(r.map((x) => x.table), ["events", "liquidation_receipts"]);
  assert.equal(r[1].values.owner, k.toBase58());
  assert.equal(r[1].values.margin_ratio_reference_bps, "7500");
  assert.equal(r[1].values.unhealthy_at_reference, true);
  assert.equal(r[1].values.sig, "S", "the receipt carries the transaction signature");

  const root = Array.from({ length: 32 }, (_, i) => i);
  const s = rows({ name: "SolvencyRootPosted", data: { root, n_accounts: 3, liabilities: new BN(7), vault_balance: new BN(9), snapshot_slot: new BN(8), seq: new BN(1) } }, ctx);
  assert.equal(s[1].values.root, Buffer.from(root).toString("hex"));

  const ex = rows({ name: "DesertExited", data: { account: k, pnl: new BN(-3), paid: new BN(42), insurance_used: new BN(0), deficit_added: new BN(0) } }, ctx);
  assert.equal(ex[1].table, "clearing_events");
  assert.equal(ex[1].values.subject, k.toBase58());
  assert.equal(ex[1].values.amount, "42");
});
