//! Optimistic resolution fallback. Normal settlement reads the oracle
//! aggregator's window record. If that record is still missing
//! `RESOLUTION_GRACE_SECS` after the window ends, anyone may propose an
//! outcome with a bond. Undisputed for `DISPUTE_WINDOW_SECS`, the proposal
//! settles the pool and the bond returns. A dispute (matching bond)
//! escalates to the keeper registry's stake-weighted vote, whose winner
//! takes both bonds. If oracle data arrives first, the deterministic
//! settlement wins and both bonds are returned.

pub const RESOLUTION_GRACE_SECS: i64 = 3_600;
pub const DISPUTE_WINDOW_SECS: i64 = 7_200;
/// Minimum proposal bond, collateral base units (10 with 6 decimals).
pub const MIN_RESOLUTION_BOND: u64 = 10_000_000;

pub const RES_NONE: u8 = 0;
pub const RES_PROPOSED: u8 = 1;
pub const RES_DISPUTED: u8 = 2;
pub const RES_DONE: u8 = 3;

/// May an outcome be proposed now? The window's data must be missing well
/// after it ended.
pub fn may_propose(now: i64, window_end: i64, finalized: bool) -> bool {
    !finalized && now >= window_end + RESOLUTION_GRACE_SECS
}

pub fn may_dispute(state: u8, now: i64, proposed_ts: i64) -> bool {
    state == RES_PROPOSED && now < proposed_ts + DISPUTE_WINDOW_SECS
}

pub fn may_finalize(state: u8, now: i64, proposed_ts: i64) -> bool {
    state == RES_PROPOSED && now >= proposed_ts + DISPUTE_WINDOW_SECS
}

/// Collateral the strict pool owes the loose pool for a nested merge of
/// `amount`, given the loose pool's outcome (1 YES, 2 NO, 3 Void).
pub fn nest_transfer(loose_outcome: u8, amount: u64) -> u64 {
    match loose_outcome {
        2 => amount,
        3 => amount / 2,
        _ => 0,
    }
}

/// The strict pool's surplus from `nest_out` burned NO tokens, by its own
/// outcome.
pub fn nest_surplus(strict_outcome: u8, nest_out: u64) -> u64 {
    match strict_outcome {
        2 => nest_out,
        3 => nest_out / 2,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proposal_dispute_and_finalize_windows() {
        assert!(!may_propose(1_000 + RESOLUTION_GRACE_SECS - 1, 1_000, false));
        assert!(may_propose(1_000 + RESOLUTION_GRACE_SECS, 1_000, false));
        assert!(!may_propose(1_000_000, 1_000, true), "data arrived: settle normally");
        assert!(may_dispute(RES_PROPOSED, 10 + DISPUTE_WINDOW_SECS - 1, 10));
        assert!(!may_dispute(RES_PROPOSED, 10 + DISPUTE_WINDOW_SECS, 10));
        assert!(!may_dispute(RES_DISPUTED, 11, 10));
        assert!(may_finalize(RES_PROPOSED, 10 + DISPUTE_WINDOW_SECS, 10));
        assert!(!may_finalize(RES_DISPUTED, i64::MAX, 10), "disputes go to the vote");
    }

    #[test]
    fn nested_merge_is_always_covered() {
        // strict and loose share feed and window, strict threshold higher:
        // joint outcomes are (strict, loose) in {(Y,Y), (N,Y), (N,N), (V,V)}.
        let a = 1_000_000;
        for (s, l) in [(1u8, 1u8), (2, 1), (2, 2), (3, 3)] {
            let owed = nest_transfer(l, a);
            assert!(owed <= nest_surplus(s, a), "strict can always pay: {s} {l}");
            // The loose pool's NO side is over-issued by `a` burned YES; its
            // shortfall is exactly what the strict pool owes.
            let shortfall = match l { 2 => a, 3 => a / 2, _ => 0 };
            assert_eq!(owed, shortfall);
        }
    }
}
