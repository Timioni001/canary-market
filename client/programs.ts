/**
 * Anchor programs from the IDLs that `anchor build` writes to target/idl.
 * Loaded at runtime so the off-chain code does not depend on generated
 * TypeScript types.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AnchorProvider, BorshCoder, EventParser, Program, Wallet, type Idl } from "./anchor.ts";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

export const PROGRAMS = ["oracle_aggregator", "canary", "risk_controller", "perp_engine", "protection", "keeper_registry"] as const;
export type ProgramName = (typeof PROGRAMS)[number];

export function loadIdl(name: ProgramName, root = process.env.CANARY_ROOT ?? process.cwd()): Idl {
  const path = resolve(root, "target/idl", `${name}.json`);
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Idl;
  } catch {
    throw new Error(`IDL not found at ${path}. Run \`anchor build\` first.`);
  }
}

export function loadKeypair(path = process.env.KEYPAIR ?? `${process.env.HOME}/.config/solana/id.json`): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

/** RPC: Helius or OrbitFlare free developer plans, or public devnet. */
export function rpcUrl(): string {
  return process.env.RPC_URL ?? "https://api.devnet.solana.com";
}

export type Programs = Record<ProgramName, Program> & { provider: AnchorProvider; connection: Connection };

export function connect(payer: Keypair = loadKeypair()): Programs {
  return connectWith(Object.fromEntries(PROGRAMS.map((n) => [n, loadIdl(n)])) as Record<ProgramName, Idl>, payer, rpcUrl());
}

/** Programs from IDLs already in memory, for runtimes without a file system (Workers). */
export function connectWith(idls: Record<ProgramName, Idl>, payer: Keypair, url: string, fetcher?: typeof fetch): Programs {
  const connection = new Connection(url, { commitment: "confirmed", ...(fetcher ? { fetch: fetcher } : {}) });
  const provider = new AnchorProvider(connection, new Wallet(payer), { commitment: "confirmed" });
  const out = { provider, connection } as Programs;
  for (const name of PROGRAMS) out[name] = new Program(idls[name], provider);
  return out;
}

/** Decode Anchor events from transaction logs for one program. */
export function eventParser(name: ProgramName, programId: PublicKey, idl = loadIdl(name)): EventParser {
  return new EventParser(programId, new BorshCoder(idl));
}
