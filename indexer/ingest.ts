/**
 * Maps decoded Anchor events to table rows. Pure, so the mapping is tested
 * without a database or an RPC. Field names are normalized to camelCase
 * (Anchor's TS coder keeps the IDL's snake_case) and numbers to strings.
 */
import { LIMIT_FIELDS } from "../client/layout.ts";

export interface TxCtx { sig: string; ix: number; slot: number; ts: Date | null; program: string }
export interface Row { table: string; values: Record<string, unknown> }
export interface DecodedEvent { name: string; data: Record<string, unknown> }

export const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** BN, bigint, PublicKey and byte arrays to JSON-safe scalars. */
export function norm(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "object") {
    const o = v as { toBase58?: () => string; toString?: () => string; constructor?: { name?: string } };
    if (typeof o.toBase58 === "function") return o.toBase58();
    if (o.constructor?.name === "BN") return o.toString!();
    if (Array.isArray(v)) return v.every((x) => typeof x === "number") && v.length === 16 ? Buffer.from(v).toString("utf8").replace(/\0+$/, "") : v.map(norm);
    if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [camel(k), norm(x)]));
  }
  return v;
}

export function rows(ev: DecodedEvent, c: TxCtx): Row[] {
  const d = norm(ev.data) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const base = { sig: c.sig, ix: c.ix, slot: c.slot, ts: c.ts };
  const out: Row[] = [{ table: "events", values: { ...base, program: c.program, name: ev.name, data: d } }];
  const add = (table: string, values: Record<string, unknown>) => out.push({ table, values: { ...base, ...values } });
  switch (ev.name) {
    case "OrderPlaced":
      add("orders", { kind: "place", market: d.market, account: d.account, side: d.side, order_type: d.orderType, price: d.price, size: d.size, filled: d.filled, client_id: d.clientId, index_is_reference: d.indexIsReference });
      break;
    case "OrderCancelled":
      add("orders", { kind: "cancel", market: d.market, account: d.account, order_id: d.orderId });
      break;
    case "Fill":
      add("fills", { market: d.market, maker: d.maker, taker: d.taker, price: d.price, size: d.size, taker_side: d.takerSide });
      break;
    case "MarkUpdated":
      add("funding", { market: d.market, mark: d.mark, cum_funding: d.cumFunding });
      break;
    case "Liquidated":
      add("liquidations", { kind: "liquidate", account: d.account, market: d.market, liquidator: d.liquidator, via_book: d.viaBook, taken_over: d.takenOver, liquidator_fee: d.liquidatorFee, insurance_fee: d.insuranceFee, insurance_used: d.insuranceUsed, adl_deficit_added: d.adlDeficitAdded });
      break;
    case "Deleveraged":
      add("liquidations", { kind: "adl", account: d.account, market: d.market, haircut: d.haircut, deficit_left: d.deficitLeft });
      break;
    case "Traded":
      add("canary_trades", { kind: d.buy ? "buy" : "sell", pool: d.pool, side: d.side, shares: d.shares, collateral: d.collateral, price_yes_bps: d.priceYesBps });
      break;
    case "Redeemed":
      add("canary_trades", { kind: "redeem", pool: d.pool, side: d.side, shares: d.amount, collateral: d.paid, price_yes_bps: null });
      break;
    case "PoolCreated":
      out.push({ table: "canary_pools", values: { pool: d.pool, feed: d.feed, threshold_bps: d.thresholdBps, window_start: d.windowStart, window_end: d.windowEnd, status: "open", slot: c.slot } });
      break;
    case "PoolFrozen":
      out.push({ table: "canary_pools", values: { pool: d.pool, status: "frozen", slot: c.slot } });
      break;
    case "PoolSettled":
      out.push({ table: "canary_pools", values: { pool: d.pool, status: "settled", outcome: d.outcome, max_dev_bps: d.maxDevBps, max_gap_secs: d.maxGapSecs, slot: c.slot } });
      break;
    case "RiskUpdated":
      out.push({ table: "risk_surface_snapshots", values: { risk_market: d.riskMarket, slot: c.slot, ts: c.ts, score: d.score, ema: d.ema, surface: d.surface, deviation: d.deviation, conf: d.conf, streak: d.streak } });
      break;
    case "LimitChanged":
      add("limit_changes", { risk_market: d.riskMarket, field: LIMIT_FIELDS[d.field] ?? String(d.field), old_value: d.old, new_value: d.new, target: d.target, state: d.state });
      break;
    case "StateChanged":
      add("limit_changes", { risk_market: d.riskMarket, field: "state", old_value: d.from, new_value: d.to, target: null, state: d.to });
      break;
    case "LiquidationReceipt":
      add("liquidation_receipts", {
        account: d.account, owner: d.owner, market: d.market, unix_ts: d.unixTs,
        trading_price: d.tradingPrice, reference_price: d.referencePrice, mark_price: d.markPrice, deviation_bps: d.deviationBps,
        equity_at_trading: d.equityAtTrading, maintenance_at_trading: d.maintenanceAtTrading, margin_ratio_trading_bps: d.marginRatioTradingBps,
        equity_at_reference: d.equityAtReference, maintenance_at_reference: d.maintenanceAtReference, margin_ratio_reference_bps: d.marginRatioReferenceBps,
        unhealthy_at_trading: d.unhealthyAtTrading, unhealthy_at_reference: d.unhealthyAtReference,
        dual_feed_required: d.dualFeedRequired, confirmations: d.confirmations, required: d.required,
      });
      break;
    case "SolvencyRootPosted":
      add("solvency_roots", { root: Buffer.from((ev.data as { root: number[] }).root).toString("hex"), n_accounts: d.nAccounts, liabilities: d.liabilities, vault_balance: d.vaultBalance, snapshot_slot: d.snapshotSlot, seq: d.seq });
      break;
    case "DesertModeTriggered":
    case "MarketSettledDesert":
    case "DesertExited":
    case "DeficitRepaid":
    case "Backstopped":
    case "MarketBonded":
    case "BondChecked":
    case "BondSlashed":
    case "ProposalOpened":
    case "VoteCast":
    case "ProposalExecuted":
    case "OutcomeProposed":
    case "OutcomeDisputed":
      add("clearing_events", {
        name: ev.name,
        subject: d.account ?? d.market ?? d.vault ?? d.proposal ?? d.pool ?? d.by ?? null,
        amount: d.paid ?? d.amount ?? d.bond ?? d.price ?? d.weight ?? null,
        data: d,
      });
      break;
    case "FeedUpdated":
      add("feed_updates", { market_id: d.marketId, trading: d.trading, reference: d.reference, deviation_bps: d.deviationBps, conf_bps: d.confBps, divergence_streak: d.divergenceStreak });
      break;
  }
  return out;
}

/** Upsert keys: tables keyed by something other than (sig, ix). */
export const KEYS: Record<string, string[]> = {
  canary_pools: ["pool"],
  risk_surface_snapshots: ["risk_market", "slot"],
  positions: ["account", "market"],
  cursor: ["program"],
};
