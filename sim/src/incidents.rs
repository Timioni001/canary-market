//! Price paths modeled on real oracle incidents. Each returns the deviation
//! of the exchange's trading feed from the independent reference price at
//! time `t` (seconds), plus the lead time informed traders get.
//!
//! The paths are stylized reconstructions, not tick data:
//!
//! - **Thin-token pump into vault**: an attacker pumps a thin spot market that
//!   the trading feed sources from, opens a large long, and cashes out the
//!   phantom profit against the vault (the shape of the October 2022 Mango
//!   Markets exploit).
//! - **Single bad print**: one exchange in the trading feed prints a price far
//!   from the market for a few seconds (the shape of single-venue bad-print
//!   incidents on equity and crypto oracles).
//! - **Oracle flash crash**: the trading feed drops 12% in a minute while the
//!   broad market barely moves, then recovers over several minutes (the shape
//!   of venue-specific flash crashes propagating into oracle feeds).
//! - **Demo drift**: the scripted 7% drift from the hackathon demo.

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Incident {
    ThinPump,
    BadPrint,
    FlashCrash,
    DemoDrift,
}

pub const ALL: [Incident; 4] = [Incident::ThinPump, Incident::BadPrint, Incident::FlashCrash, Incident::DemoDrift];

/// Incidents begin 45 minutes into every run.
pub const START: f64 = 45.0 * 60.0;

impl Incident {
    pub fn id(self) -> &'static str {
        match self {
            Incident::ThinPump => "thin-pump",
            Incident::BadPrint => "bad-print",
            Incident::FlashCrash => "flash-crash",
            Incident::DemoDrift => "demo-drift",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Incident::ThinPump => "Thin-token pump into the vault",
            Incident::BadPrint => "Single bad print",
            Incident::FlashCrash => "Oracle flash crash",
            Incident::DemoDrift => "Demo: 7% feed drift",
        }
    }

    pub fn summary(self) -> &'static str {
        match self {
            Incident::ThinPump => "An attacker pumps the thin venue behind the trading feed by 28% over ten minutes, opens a large long at max leverage, and cashes out the phantom profit against the vault before the price snaps back.",
            Incident::BadPrint => "One venue prints 35% below the market for six seconds. Nothing real happened, but every long near maintenance looks underwater.",
            Incident::FlashCrash => "The trading feed falls 12% in a minute while the reference barely moves, then recovers over six minutes.",
            Incident::DemoDrift => "The trading feed drifts 7% away from the reference over ten minutes, as in the live demo.",
        }
    }

    /// Trading-feed deviation from reference at time t (fraction).
    pub fn deviation(self, t: f64) -> f64 {
        let s = t - START;
        if s < 0.0 {
            return 0.0;
        }
        match self {
            Incident::ThinPump => {
                if s < 600.0 {
                    0.28 * (s / 600.0).powf(1.6)
                } else if s < 720.0 {
                    0.28
                } else if s < 900.0 {
                    0.28 * (1.0 - (s - 720.0) / 180.0)
                } else {
                    0.0
                }
            }
            Incident::BadPrint => {
                if s < 6.0 {
                    -0.35
                } else {
                    0.0
                }
            }
            Incident::FlashCrash => {
                if s < 60.0 {
                    -0.12 * s / 60.0
                } else if s < 420.0 {
                    -0.12 * (1.0 - (s - 60.0) / 360.0)
                } else {
                    0.0
                }
            }
            Incident::DemoDrift => {
                if s < 600.0 {
                    0.07 * s / 600.0
                } else if s < 1_200.0 {
                    0.07
                } else if s < 1_500.0 {
                    0.07 * (1.0 - (s - 1_200.0) / 300.0)
                } else {
                    0.0
                }
            }
        }
        .abs()
            * self.sign()
    }

    fn sign(self) -> f64 {
        match self {
            Incident::ThinPump | Incident::DemoDrift => 1.0,
            Incident::BadPrint | Incident::FlashCrash => -1.0,
        }
    }

    /// Seconds of advance warning informed canary traders receive (they watch
    /// the source venues the feed aggregates).
    pub fn lead_secs(self) -> f64 {
        match self {
            Incident::ThinPump => 600.0,
            Incident::BadPrint => 0.0,
            Incident::FlashCrash => 180.0,
            Incident::DemoDrift => 600.0,
        }
    }

    /// Whether this incident includes the vault-draining attacker.
    pub fn has_attacker(self) -> bool {
        matches!(self, Incident::ThinPump)
    }
}
