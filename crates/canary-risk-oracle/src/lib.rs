//! # canary-risk-oracle
//!
//! Typed, dependency-light reader for the Canary Markets **risk oracle**
//! account: one per market, written by the `risk_controller` program on every
//! `update_risk`. Any Solana program can pass the account in and read the
//! market's Canary Score, risk state, canary odds and live limits, then
//! decide for itself (for example lower a loan-to-value ratio when the score
//! rises).
//!
//! The layout is versioned. Version 1 is frozen: new fields only ever go in a
//! new version, and `read` refuses a version it does not know.
//!
//! ```ignore
//! let oracle = canary_risk_oracle::read(account.owner.as_ref(), &account.data.borrow())?;
//! if oracle.is_stale(clock.slot, 150) || oracle.state >= canary_risk_oracle::STATE_HALTED { /* refuse */ }
//! let max_ltv_bps = canary_risk_oracle::example_ltv_bps(oracle, 8_000);
//! ```

#![no_std]

use bytemuck::{Pod, Zeroable};

/// The risk controller program on devnet.
pub const RISK_CONTROLLER_ID: [u8; 32] = decode_base58_32("5XPoBeJK3udoBLkHGYPGLkV6bZMVxXeG1HU1MNY98M26");
/// Anchor discriminator of `risk_controller::RiskOracle` (sha256("account:RiskOracle")[..8]).
pub const DISCRIMINATOR: [u8; 8] = [195, 55, 195, 227, 68, 47, 75, 151];
pub const VERSION: u16 = 1;
/// Account seed: `[SEED, risk_market]` under the risk controller.
pub const SEED: &[u8] = b"risk_oracle";
pub const MAX_DIM: usize = 6;

pub const STATE_NORMAL: u8 = 0;
pub const STATE_ELEVATED: u8 = 1;
pub const STATE_STRESSED: u8 = 2;
pub const STATE_HALTED: u8 = 3;

/// Version 1 of the risk oracle, after the 8-byte discriminator. All
/// integers are little-endian. Probabilities and scores are in basis points
/// (0 to 10,000).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable)]
pub struct RiskOracleV1 {
    pub version: u16,
    /// 0 Normal, 1 Elevated, 2 Stressed, 3 Halted.
    pub state: u8,
    /// 1 when the perp market only accepts orders that reduce risk.
    pub reduce_only: u8,
    pub n_thresholds: u8,
    pub n_horizons: u8,
    /// 1 when the trading feed was stale at the last update (score forced to 10,000).
    pub stale: u8,
    /// Canary cells with a live pool.
    pub live_cells: u8,
    /// Canary Score: feed risk score at the last update.
    pub score_bps: u32,
    /// Smoothed score the controller acts on.
    pub ema_bps: u32,
    /// Trading feed vs independent reference at the last update.
    pub deviation_bps: u32,
    /// Margin multiplier on maintenance requirements, in bps (10,000 = 1x).
    pub margin_mult_bps: u32,
    /// Max leverage times 1,000.
    pub max_leverage_milli: u64,
    /// Live open interest cap, whole quote units.
    pub oi_cap: u64,
    /// Live per-account notional cap, whole quote units.
    pub account_cap: u64,
    pub slot: u64,
    pub unix_ts: i64,
    pub risk_market: [u8; 32],
    pub feed: [u8; 32],
    pub thresholds_bps: [u32; MAX_DIM],
    pub horizons_secs: [u32; MAX_DIM],
    /// Canary YES odds per (threshold, horizon) cell.
    pub odds_bps: [[u16; MAX_DIM]; MAX_DIM],
    /// Depth of the first 3 x 3 cells in whole collateral units, row-major:
    /// the collateral it takes to move each canary's price five points. Zero
    /// in accounts written before this field existed.
    pub depth_units: [u32; 9],
    pub _reserved: [u8; 28],
}

pub const LEN: usize = 8 + core::mem::size_of::<RiskOracleV1>();

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadError {
    WrongOwner,
    TooShort,
    WrongDiscriminator,
    UnknownVersion(u16),
}

/// Checks owner, discriminator and version, then views the data in place.
pub fn read<'a>(owner: &[u8], data: &'a [u8]) -> Result<&'a RiskOracleV1, ReadError> {
    if owner != RISK_CONTROLLER_ID {
        return Err(ReadError::WrongOwner);
    }
    if data.len() < LEN {
        return Err(ReadError::TooShort);
    }
    if data[..8] != DISCRIMINATOR {
        return Err(ReadError::WrongDiscriminator);
    }
    let v: &RiskOracleV1 = bytemuck::from_bytes(&data[8..LEN]);
    if v.version != VERSION {
        return Err(ReadError::UnknownVersion(v.version));
    }
    Ok(v)
}

impl RiskOracleV1 {
    /// Older than `max_slots` at `now_slot`.
    pub fn is_stale(&self, now_slot: u64, max_slots: u64) -> bool {
        now_slot.saturating_sub(self.slot) > max_slots
    }

    /// YES odds for a drift beyond `threshold_bps` within `horizon_secs`, if that cell exists.
    pub fn odds(&self, threshold_bps: u32, horizon_secs: u32) -> Option<u16> {
        let i = self.thresholds_bps[..self.n_thresholds as usize].iter().position(|t| *t == threshold_bps)?;
        let j = self.horizons_secs[..self.n_horizons as usize].iter().position(|h| *h == horizon_secs)?;
        Some(self.odds_bps[i][j])
    }
}

/// An example policy for a lending protocol: scale a base loan-to-value by
/// the room left under the Canary Score, and lend nothing on a halted or
/// stale feed. At score 0 the LTV is `base_ltv_bps`; at 5,000 it is half.
pub fn example_ltv_bps(o: &RiskOracleV1, base_ltv_bps: u32) -> u32 {
    if o.state >= STATE_HALTED || o.stale == 1 {
        return 0;
    }
    let room = 10_000u64.saturating_sub(o.ema_bps.max(o.score_bps) as u64);
    (base_ltv_bps as u64 * room / 10_000) as u32
}

const fn decode_base58_32(s: &str) -> [u8; 32] {
    const ALPHABET: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let b = s.as_bytes();
    let mut out = [0u8; 32];
    let mut i = 0;
    while i < b.len() {
        let mut digit = 0usize;
        while ALPHABET[digit] != b[i] {
            digit += 1;
        }
        let mut carry = digit as u32;
        let mut j = 32;
        while j > 0 {
            j -= 1;
            let v = out[j] as u32 * 58 + carry;
            out[j] = (v & 0xff) as u8;
            carry = v >> 8;
        }
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> [u8; LEN] {
        let mut o = RiskOracleV1::zeroed();
        o.version = VERSION;
        o.state = STATE_ELEVATED;
        o.n_thresholds = 3;
        o.n_horizons = 3;
        o.score_bps = 2_000;
        o.ema_bps = 1_500;
        o.slot = 100;
        o.thresholds_bps[..3].copy_from_slice(&[200, 500, 1_000]);
        o.horizons_secs[..3].copy_from_slice(&[900, 3_600, 14_400]);
        o.odds_bps[1][1] = 3_300;
        let mut buf = [0u8; LEN];
        buf[..8].copy_from_slice(&DISCRIMINATOR);
        buf[8..].copy_from_slice(bytemuck::bytes_of(&o));
        buf
    }

    #[test]
    fn reads_and_validates() {
        let buf = sample();
        let o = read(&RISK_CONTROLLER_ID, &buf).unwrap();
        assert_eq!(o.score_bps, 2_000);
        assert_eq!(o.odds(500, 3_600), Some(3_300));
        assert_eq!(o.odds(700, 3_600), None);
        assert!(!o.is_stale(200, 150) && o.is_stale(300, 150));
        assert_eq!(read(&[1; 32], &buf), Err(ReadError::WrongOwner));
        assert_eq!(read(&RISK_CONTROLLER_ID, &buf[..LEN - 1]), Err(ReadError::TooShort));
        let mut bad = buf;
        bad[0] ^= 1;
        assert_eq!(read(&RISK_CONTROLLER_ID, &bad), Err(ReadError::WrongDiscriminator));
        let mut v2 = buf;
        v2[8] = 2;
        assert_eq!(read(&RISK_CONTROLLER_ID, &v2), Err(ReadError::UnknownVersion(2)));
    }

    /// Offsets the TypeScript SDK (client/risk-oracle.ts) reads.
    #[test]
    fn offsets_match_the_ts_sdk() {
        use core::mem::offset_of;
        assert_eq!(LEN, 320);
        assert_eq!(offset_of!(RiskOracleV1, score_bps), 8);
        assert_eq!(offset_of!(RiskOracleV1, max_leverage_milli), 24);
        assert_eq!(offset_of!(RiskOracleV1, slot), 48);
        assert_eq!(offset_of!(RiskOracleV1, risk_market), 64);
        assert_eq!(offset_of!(RiskOracleV1, thresholds_bps), 128);
        assert_eq!(offset_of!(RiskOracleV1, horizons_secs), 152);
        assert_eq!(offset_of!(RiskOracleV1, odds_bps), 176);
        assert_eq!(offset_of!(RiskOracleV1, depth_units), 248);
    }

    #[test]
    fn example_ltv_policy() {
        let buf = sample();
        let o = *read(&RISK_CONTROLLER_ID, &buf).unwrap();
        assert_eq!(example_ltv_bps(&o, 8_000), 6_400, "score 20% leaves 80% of 80%");
        let halted = RiskOracleV1 { state: STATE_HALTED, ..o };
        assert_eq!(example_ltv_bps(&halted, 8_000), 0);
        let stale = RiskOracleV1 { stale: 1, ..o };
        assert_eq!(example_ltv_bps(&stale, 8_000), 0);
    }
}
