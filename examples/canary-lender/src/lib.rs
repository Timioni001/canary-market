//! Example: a lending program that sets its loan-to-value ratio from the
//! Canary Markets risk oracle.
//!
//! Accounts: `[risk_oracle]` (read-only).
//! Data: `base_ltv_bps` as a little-endian u32.
//! Returns the loan-to-value in bps as a little-endian u32 (return data).

use canary_risk_oracle::{example_ltv_bps, read, ReadError, RiskOracleV1};
#[allow(deprecated)]
use solana_program::sysvar::{clock::Clock, Sysvar};
use solana_program::{
    account_info::AccountInfo, entrypoint::ProgramResult, msg, program::set_return_data,
    program_error::ProgramError, pubkey::Pubkey,
};

/// Oracle data older than this many slots (about a minute) is refused.
pub const MAX_AGE_SLOTS: u64 = 150;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LenderError {
    BadData,
    MissingAccount,
    Oracle(ReadError),
    Stale,
}

impl From<LenderError> for ProgramError {
    fn from(e: LenderError) -> Self {
        ProgramError::Custom(match e {
            LenderError::BadData => 1,
            LenderError::MissingAccount => 2,
            LenderError::Oracle(_) => 3,
            LenderError::Stale => 4,
        })
    }
}

/// The policy, kept free of any runtime call so it can be tested on its own.
pub fn max_ltv_bps(owner: &[u8], data: &[u8], now_slot: u64, base_ltv_bps: u32) -> Result<u32, LenderError> {
    let oracle: &RiskOracleV1 = read(owner, data).map_err(LenderError::Oracle)?;
    if oracle.is_stale(now_slot, MAX_AGE_SLOTS) {
        return Err(LenderError::Stale);
    }
    Ok(example_ltv_bps(oracle, base_ltv_bps))
}

pub fn parse_base(data: &[u8]) -> Result<u32, LenderError> {
    let b: [u8; 4] = data.try_into().map_err(|_| LenderError::BadData)?;
    let v = u32::from_le_bytes(b);
    if v > 10_000 {
        return Err(LenderError::BadData);
    }
    Ok(v)
}

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

pub fn process_instruction(_program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let base = parse_base(data)?;
    let oracle = accounts.first().ok_or(LenderError::MissingAccount)?;
    let now = Clock::get()?.slot;
    let ltv = max_ltv_bps(oracle.owner.as_ref(), &oracle.try_borrow_data()?, now, base)?;
    msg!("canary-lender: max LTV {} bps (base {})", ltv, base);
    set_return_data(&ltv.to_le_bytes());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytemuck::Zeroable;
    use canary_risk_oracle::{DISCRIMINATOR, LEN, RISK_CONTROLLER_ID, STATE_HALTED, VERSION};

    /// An account image in a u64 buffer, so the in-place view is aligned as it is on chain.
    struct Account(Vec<u64>);

    impl Account {
        fn new(score: u32, ema: u32, state: u8, stale: u8, slot: u64) -> Self {
            let mut o = RiskOracleV1::zeroed();
            o.version = VERSION;
            o.state = state;
            o.stale = stale;
            o.score_bps = score;
            o.ema_bps = ema;
            o.slot = slot;
            let mut words = vec![0u64; LEN.div_ceil(8)];
            let buf: &mut [u8] = bytemuck::cast_slice_mut(&mut words);
            buf[..8].copy_from_slice(&DISCRIMINATOR);
            buf[8..LEN].copy_from_slice(bytemuck::bytes_of(&o));
            Account(words)
        }
        fn data(&self) -> &[u8] {
            &bytemuck::cast_slice(&self.0)[..LEN]
        }
    }

    #[test]
    fn scales_with_the_canary_score() {
        let calm = Account::new(0, 0, 0, 0, 100);
        assert_eq!(max_ltv_bps(&RISK_CONTROLLER_ID, calm.data(), 120, 8_000), Ok(8_000));
        let risky = Account::new(2_000, 5_000, 1, 0, 100);
        assert_eq!(max_ltv_bps(&RISK_CONTROLLER_ID, risky.data(), 120, 8_000), Ok(4_000));
    }

    #[test]
    fn lends_nothing_when_halted_or_feed_stale() {
        let halted = Account::new(0, 0, STATE_HALTED, 0, 100);
        assert_eq!(max_ltv_bps(&RISK_CONTROLLER_ID, halted.data(), 120, 8_000), Ok(0));
        let stale_feed = Account::new(0, 0, 0, 1, 100);
        assert_eq!(max_ltv_bps(&RISK_CONTROLLER_ID, stale_feed.data(), 120, 8_000), Ok(0));
    }

    #[test]
    fn refuses_old_or_foreign_oracles() {
        let o = Account::new(0, 0, 0, 0, 100);
        assert_eq!(max_ltv_bps(&RISK_CONTROLLER_ID, o.data(), 100 + MAX_AGE_SLOTS + 1, 8_000), Err(LenderError::Stale));
        assert_eq!(max_ltv_bps(&[7; 32], o.data(), 120, 8_000), Err(LenderError::Oracle(ReadError::WrongOwner)));
    }

    #[test]
    fn parses_the_base() {
        assert_eq!(parse_base(&8_000u32.to_le_bytes()), Ok(8_000));
        assert_eq!(parse_base(&[1, 2, 3]), Err(LenderError::BadData));
        assert_eq!(parse_base(&20_000u32.to_le_bytes()), Err(LenderError::BadData));
    }
}
