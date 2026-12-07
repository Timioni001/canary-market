/**
 * @anchor-lang/core is CommonJS; under Node's ESM loader only some names are
 * detected as named exports (BN and Wallet are not). Import from here.
 */
import * as ns from "@anchor-lang/core";

// Node: the CommonJS exports sit on `default`. Bundlers (the Worker) use the
// ESM browser build, which has named exports only.
const a = (((ns as unknown as { default?: typeof ns }).default) ?? ns) as typeof ns;

export const BN = a.BN;
export type BN = ns.BN;
export const Wallet = a.Wallet;
export type Wallet = ns.Wallet;
export const AnchorProvider = a.AnchorProvider;
export type AnchorProvider = ns.AnchorProvider;
export const Program = a.Program;
export type Program<T extends ns.Idl = ns.Idl> = ns.Program<T>;
export const BorshCoder = a.BorshCoder;
export type BorshCoder = ns.BorshCoder;
export const EventParser = a.EventParser;
export type EventParser = ns.EventParser;
export type Idl = ns.Idl;
