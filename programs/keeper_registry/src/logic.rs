//! Host-testable keeper economics.

pub const N_TASKS: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum TaskKind {
    OracleUpdate = 0,
    RiskUpdate = 1,
    Funding = 2,
    Events = 3,
    Settle = 4,
}

impl TaskKind {
    pub fn from_u8(v: u8) -> Option<TaskKind> {
        Some(match v {
            0 => TaskKind::OracleUpdate,
            1 => TaskKind::RiskUpdate,
            2 => TaskKind::Funding,
            3 => TaskKind::Events,
            4 => TaskKind::Settle,
            _ => return None,
        })
    }

    /// Critical tasks can be taken on duty and slashed when they lapse.
    pub fn is_critical(self) -> bool {
        matches!(self, TaskKind::OracleUpdate | TaskKind::RiskUpdate | TaskKind::Funding)
    }

    /// Minimum slots between rewarded executions on the same target.
    pub fn min_interval_slots(self) -> u64 {
        match self {
            TaskKind::OracleUpdate => 2,
            TaskKind::RiskUpdate => 10,
            TaskKind::Funding => 150,
            TaskKind::Events => 0,
            TaskKind::Settle => 0,
        }
    }
}

/// Reward for a task done at `slot`, last done at `last_slot`. Repeats
/// inside the minimum interval earn nothing (no reward for spam); the duty
/// keeper earns a bonus on top.
pub fn reward(kind: TaskKind, base: u64, duty_bonus: u64, last_slot: u64, slot: u64, on_duty: bool) -> u64 {
    let interval = kind.min_interval_slots();
    if last_slot != 0 && slot.saturating_sub(last_slot) < interval.max(1) && interval > 0 {
        return 0;
    }
    if kind == TaskKind::Settle && last_slot != 0 {
        // Settlement happens once per pool.
        return 0;
    }
    base + if on_duty { duty_bonus } else { 0 }
}

/// Has the task gone undone for longer than the deadline while on duty?
/// The clock starts at the later of the last execution and the duty start.
pub fn lapsed(last_slot: u64, duty_since: u64, max_gap: u64, now: u64) -> bool {
    now.saturating_sub(last_slot.max(duty_since)) > max_gap
}

/// Slash `slash_bps` of `stake`: (to reporter, to reward vault).
pub fn slash_split(stake: u64, slash_bps: u32) -> (u64, u64) {
    let total = (stake as u128 * slash_bps as u128 / 10_000) as u64;
    let to_reporter = total / 2;
    (to_reporter, total - to_reporter)
}

/// Seconds a stake vote stays open.
pub const VOTE_SECS: i64 = 86_400;
pub const PROPOSAL_RESOLVE: u8 = 0;
pub const PROPOSAL_SLASH_BOND: u8 = 1;

/// Result of a stake vote. `tally[c]` is the stake behind choice `c`.
/// A choice wins once it holds a majority of all registered stake (it may
/// execute early). At the deadline without a majority: a resolution vote
/// settles Void (3), a slash vote fails (0). None while still open.
pub fn vote_result(kind: u8, tally: &[u64; 4], total_stake: u64, after_deadline: bool) -> Option<u8> {
    let choices: &[u8] = if kind == PROPOSAL_RESOLVE { &[1, 2, 3] } else { &[0, 1] };
    for &c in choices {
        if (tally[c as usize] as u128) * 2 > total_stake as u128 {
            return Some(c);
        }
    }
    if after_deadline {
        Some(if kind == PROPOSAL_RESOLVE { 3 } else { 0 })
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewards_are_rate_limited() {
        assert_eq!(reward(TaskKind::RiskUpdate, 100, 50, 0, 1_000, false), 100);
        assert_eq!(reward(TaskKind::RiskUpdate, 100, 50, 995, 1_000, true), 0, "spam inside interval");
        assert_eq!(reward(TaskKind::RiskUpdate, 100, 50, 990, 1_000, true), 150, "duty bonus");
        assert_eq!(reward(TaskKind::Events, 10, 0, 999, 1_000, false), 10, "events always pay (work is checked)");
        assert_eq!(reward(TaskKind::Settle, 500, 0, 0, 1_000, false), 500);
        assert_eq!(reward(TaskKind::Settle, 500, 0, 1_000, 1_001, false), 0);
    }

    #[test]
    fn lapse_and_slash() {
        assert!(!lapsed(1_000, 900, 50, 1_050));
        assert!(lapsed(1_000, 900, 50, 1_051));
        // Clock starts at duty start if the task was stale before duty.
        assert!(!lapsed(100, 1_000, 50, 1_040));
        assert_eq!(slash_split(10_000, 1_000), (500, 500));
        assert_eq!(slash_split(3, 5_000), (0, 1));
        assert!(TaskKind::RiskUpdate.is_critical() && !TaskKind::Settle.is_critical());
    }

    #[test]
    fn stake_majority_decides() {
        // 1000 staked in total.
        assert_eq!(vote_result(PROPOSAL_RESOLVE, &[0, 300, 200, 0], 1_000, false), None);
        assert_eq!(vote_result(PROPOSAL_RESOLVE, &[0, 501, 200, 0], 1_000, false), Some(1), "early majority");
        assert_eq!(vote_result(PROPOSAL_RESOLVE, &[0, 400, 400, 0], 1_000, true), Some(3), "no majority: void");
        assert_eq!(vote_result(PROPOSAL_SLASH_BOND, &[0, 600, 0, 0], 1_000, false), Some(1));
        assert_eq!(vote_result(PROPOSAL_SLASH_BOND, &[100, 450, 0, 0], 1_000, true), Some(0), "slash needs a majority");
        assert_eq!(vote_result(PROPOSAL_RESOLVE, &[999, 0, 0, 0], 1_000, false), None, "choice 0 is not an outcome");
    }

}
