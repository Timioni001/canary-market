//! # canary-math
//!
//! Shared, deterministic, checked fixed-point math for Canary Markets. The same
//! code runs inside the Anchor programs, the keeper, the simulator and the
//! replay engine, so off-chain results match on-chain results exactly.
//!
//! Modules:
//! - [`fixed`]: `Fp`, a 12-decimal fixed-point type with directional rounding.
//! - [`normal`]: standard normal pdf, cdf and inverse cdf in fixed point.
//! - [`amm`]: binary outcome AMMs behind the [`amm::OutcomeAmm`] trait
//!   (pm-AMM, LMSR).
//! - [`margin`]: portfolio margin, health and liquidation sizing.
//! - [`funding`]: premium, clamped funding rate, cumulative funding indices.
//! - [`mark`]: EMA mark price bounded by oracle confidence.
//! - [`surface`]: canary term structure, monotone projection, liquidity-weighted
//!   feed risk score.
//! - [`controller`]: smoothed, rate-capped risk controller with hysteresis.
//! - [`hedge`]: staircase hedge optimizer and on-chain verifier.
//! - [`solvency`]: the global solvency invariant.

#![forbid(unsafe_code)]

pub mod amm;
pub mod controller;
pub mod fixed;
pub mod funding;
pub mod hedge;
pub mod margin;
pub mod mark;
pub mod normal;
pub mod solvency;
pub mod surface;
pub mod zk;

pub use fixed::{Fp, MResult};

/// Every failure mode of the math layer. Instruction handlers map these to
/// program errors; nothing in this crate panics on user input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    DivByZero,
    Negative,
    Domain,
    NoConvergence,
    InvalidInput,
    InsufficientLiquidity,
    SlippageExceeded,
    Insolvent,
}

impl core::fmt::Display for MathError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        core::fmt::Debug::fmt(self, f)
    }
}

impl std::error::Error for MathError {}
