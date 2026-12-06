/**
 * Decode Anchor events from transaction logs across all six programs. Used
 * by the log subscription, by backfill and by the Helius webhook path.
 */
import { BorshCoder, EventParser, type Idl } from "../client/anchor.ts";
import { PublicKey } from "@solana/web3.js";
import { rows, type Row } from "./ingest.ts";

export interface Parser { program: string; parser: EventParser }

export function parsers(idls: { name: string; programId: PublicKey; idl: Idl }[]): Parser[] {
  return idls.map((p) => ({ program: p.name, parser: new EventParser(p.programId, new BorshCoder(p.idl)) }));
}

/** All rows for one transaction. `ix` numbers events in log order across programs. */
export function rowsFromLogs(ps: Parser[], logs: string[], sig: string, slot: number, blockTime: number | null): Row[] {
  const out: Row[] = [];
  const ts = blockTime ? new Date(blockTime * 1000) : null;
  let ix = 0;
  for (const p of ps) {
    for (const ev of p.parser.parseLogs(logs)) {
      out.push(...rows({ name: ev.name, data: ev.data as Record<string, unknown> }, { sig, ix: ix++, slot, ts, program: p.program }));
    }
  }
  return out;
}

/**
 * Helius raw webhook payload: an array of transactions in the RPC
 * getTransaction shape. Failed transactions are skipped.
 */
export function rowsFromWebhook(ps: Parser[], payload: unknown): Row[] {
  if (!Array.isArray(payload)) throw new Error("expected an array of transactions");
  const out: Row[] = [];
  for (const tx of payload as { slot: number; blockTime?: number; meta?: { err: unknown; logMessages?: string[] }; transaction?: { signatures?: string[] } }[]) {
    if (!tx?.meta || tx.meta.err || !tx.meta.logMessages || !tx.transaction?.signatures?.[0]) continue;
    out.push(...rowsFromLogs(ps, tx.meta.logMessages, tx.transaction.signatures[0], tx.slot, tx.blockTime ?? null));
  }
  return out;
}
