//! Proof of Risk (U12).
//!
//! Verifies a Groth16 proof, made with Noir and Sunspot from
//! `zk/risk_score`, that a Canary Score surface term was computed by the
//! published formula from the canary odds and depths the risk controller
//! wrote to a market's risk oracle.
//!
//! The caller supplies only the proof and the claimed score. The program
//! rebuilds every other public input from the risk oracle account itself, so
//! a proof over any other numbers fails.
//!
//! Accounts: `[risk_oracle]` (read-only).
//! Data: proof bytes, then the claimed surface score in bps (u64 LE).
//! Return data: score (u64 LE), then the oracle slot it covers (u64 LE).

mod generated_vk;

use canary_risk_oracle::RiskOracleV1;
use gnark_verifier_solana::{GnarkProof, GnarkVerifier, GnarkWitness};
use solana_program::{
    account_info::AccountInfo, entrypoint::ProgramResult, msg, program::set_return_data,
    program_error::ProgramError, pubkey::Pubkey,
};

/// The grid the circuit is written for.
pub const THRESHOLDS_BPS: [u32; 3] = [200, 500, 1_000];
pub const HORIZONS_SECS: [u32; 3] = [900, 3_600, 14_400];
/// 9 odds, 9 depths, the score.
pub const NR_INPUTS: usize = 19;
pub const WITNESS_LEN: usize = 12 + NR_INPUTS * 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ZkError {
    BadData = 1,
    MissingOracle = 2,
    BadOracle = 3,
    WrongGrid = 4,
    BadProof = 5,
    NotVerified = 6,
}

impl From<ZkError> for ProgramError {
    fn from(e: ZkError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

/// The circuit's public inputs for this oracle and score, in gnark's public
/// witness encoding: a 12-byte header (public count, private count, vector
/// length, each u32 big-endian) then 32-byte big-endian field elements.
pub fn public_witness(o: &RiskOracleV1, score_bps: u64) -> Result<[u8; WITNESS_LEN], ZkError> {
    if o.n_thresholds != 3 || o.n_horizons != 3 || o.thresholds_bps[..3] != THRESHOLDS_BPS || o.horizons_secs[..3] != HORIZONS_SECS {
        return Err(ZkError::WrongGrid);
    }
    let mut w = [0u8; WITNESS_LEN];
    w[0..4].copy_from_slice(&(NR_INPUTS as u32).to_be_bytes());
    w[8..12].copy_from_slice(&(NR_INPUTS as u32).to_be_bytes());
    let mut put = |k: usize, v: u64| {
        let at = 12 + k * 32 + 24;
        w[at..at + 8].copy_from_slice(&v.to_be_bytes());
    };
    for k in 0..9 {
        put(k, o.odds_bps[k / 3][k % 3] as u64);
        put(9 + k, o.depth_units[k] as u64);
    }
    put(18, score_bps);
    Ok(w)
}

/// Checks `proof` for `score_bps` against the oracle's own numbers.
pub fn verify(o: &RiskOracleV1, proof: &[u8], score_bps: u64) -> Result<(), ZkError> {
    const N_COMMITMENTS: usize = generated_vk::VK.commitment_keys.len();
    let witness = public_witness(o, score_bps)?;
    let proof = GnarkProof::<N_COMMITMENTS>::from_bytes(proof).map_err(|_| ZkError::BadProof)?;
    let witness = GnarkWitness::<NR_INPUTS>::from_bytes(&witness).map_err(|_| ZkError::BadData)?;
    let mut verifier: GnarkVerifier<NR_INPUTS> = GnarkVerifier::new(&generated_vk::VK);
    verifier.verify(proof, witness).map_err(|_| ZkError::NotVerified)
}

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

pub fn process_instruction(_program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if data.len() <= 8 {
        return Err(ZkError::BadData.into());
    }
    let (proof, score) = data.split_at(data.len() - 8);
    let score_bps = u64::from_le_bytes(score.try_into().map_err(|_| ZkError::BadData)?);
    let ai = accounts.first().ok_or(ZkError::MissingOracle)?;
    let bytes = ai.try_borrow_data()?;
    let o = canary_risk_oracle::read(ai.owner.as_ref(), &bytes).map_err(|_| ZkError::BadOracle)?;
    verify(o, proof, score_bps)?;
    msg!("canary-zk: surface {} bps verified for risk oracle slot {}", score_bps, o.slot);
    let mut out = [0u8; 16];
    out[..8].copy_from_slice(&score_bps.to_le_bytes());
    out[8..].copy_from_slice(&o.slot.to_le_bytes());
    set_return_data(&out);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The oracle that matches `zk/risk_score/Prover.toml`.
    fn oracle() -> RiskOracleV1 {
        // SAFETY: plain old data, all zeros is valid.
        let mut o: RiskOracleV1 = unsafe { core::mem::zeroed() };
        o.version = 1;
        o.n_thresholds = 3;
        o.n_horizons = 3;
        o.thresholds_bps[..3].copy_from_slice(&THRESHOLDS_BPS);
        o.horizons_secs[..3].copy_from_slice(&HORIZONS_SECS);
        let odds = [1000, 2000, 3500, 300, 800, 1500, 100, 200, 500];
        for k in 0..9 {
            o.odds_bps[k / 3][k % 3] = odds[k];
            o.depth_units[k] = 5_000;
        }
        o
    }

    #[test]
    fn witness_is_byte_for_byte_what_sunspot_wrote() {
        let want = include_bytes!("../test_files/risk_score.pw");
        assert_eq!(&public_witness(&oracle(), 182).unwrap()[..], &want[..]);
    }

    #[test]
    fn the_committed_proof_verifies() {
        let proof = include_bytes!("../test_files/risk_score.proof");
        assert_eq!(verify(&oracle(), proof, 182), Ok(()));
    }

    #[test]
    fn a_different_score_or_oracle_fails() {
        let proof = include_bytes!("../test_files/risk_score.proof");
        assert_eq!(verify(&oracle(), proof, 183), Err(ZkError::NotVerified));
        let mut o = oracle();
        o.depth_units[4] = 5_001;
        assert_eq!(verify(&o, proof, 182), Err(ZkError::NotVerified));
        let mut g = oracle();
        g.horizons_secs[2] = 7_200;
        assert_eq!(verify(&g, proof, 182), Err(ZkError::WrongGrid));
    }
}
