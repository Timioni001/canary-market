/**
 * 1e12 fixed point, mirroring canary_math::Fp, on bigint. Directional
 * rounding matches the on-chain crate: payouts round down, charges up.
 */
export const SCALE = 1_000_000_000_000n;
export const PRICE_DECIMALS = 9; // oracle aggregator prices
export const TOKEN_DECIMALS = 6; // devnet USDC and outcome tokens

export const fromNumber = (x: number): bigint => BigInt(Math.round(x * 1e6)) * 1_000_000n;
export const toNumber = (x: bigint): number => Number(x / 1_000_000n) / 1e6;
export const mulDown = (a: bigint, b: bigint): bigint => floorDiv(a * b, SCALE);
export const mulUp = (a: bigint, b: bigint): bigint => ceilDiv(a * b, SCALE);
export const divDown = (a: bigint, b: bigint): bigint => floorDiv(a * SCALE, b);
export const fromBps = (bps: number): bigint => (BigInt(bps) * SCALE) / 10_000n;
export const fromUnits = (amount: bigint, decimals = TOKEN_DECIMALS): bigint => amount * 10n ** BigInt(12 - decimals);
export const toUnitsDown = (x: bigint, decimals = TOKEN_DECIMALS): bigint => floorDiv(x, 10n ** BigInt(12 - decimals));
export const toUnitsUp = (x: bigint, decimals = TOKEN_DECIMALS): bigint => ceilDiv(x, 10n ** BigInt(12 - decimals));
export const abs = (x: bigint): bigint => (x < 0n ? -x : x);

export function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q;
}

export function ceilDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return (a % b !== 0n && (a < 0n) === (b < 0n)) ? q + 1n : q;
}

/** Aggregator price (9 decimals, i64) to Fp. */
export const priceToFp = (p: bigint): bigint => p * 1_000n;
