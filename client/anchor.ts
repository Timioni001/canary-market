/**
 * @anchor-lang/core is CommonJS; under Node's ESM loader only some names are
 * detected as named exports (BN and Wallet are not). Import from here.
 */
import * as ns from "@anchor-lang/core";
import def from "@anchor-lang/core";

const a = ((def as unknown) ?? ns) as typeof ns;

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
