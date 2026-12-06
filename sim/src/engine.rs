//! Event-driven protocol simulator.
//!
//! Runs the protocol logic off-chain with the shared `canary-math` crate:
//! pm-AMM canary pools on a 3x3 term structure, the feed risk score, the
//! risk controller, portfolio margin, the liquidation waterfall, insurance,
//! vault auto-protection and one-tap hedges. The same seed and incident run
//! twice, with Canary Markets on and off, give a like-for-like comparison.
//!
//! Model notes (stated plainly so results are not oversold):
//! - The perp is cleared against an LP vault (vault is the counterparty to
//!   net trader flow). The order book is not simulated here; fills happen at
//!   the trading feed price.
//! - "False liquidation": an account liquidated on the trading feed that would
//!   have been healthy at the independent reference price at that moment.
//! - Vault drawdown is measured at the reference price, i.e. economic loss,
//!   not mark-to-feed loss.

use canary_math::amm::pmamm::PmAmm;
use canary_math::amm::{OutcomeAmm, Side};
use canary_math::controller::{ControllerParams, ControllerState, Limits, RiskState};
use canary_math::hedge::{self, Offer};
use canary_math::margin::{self, LiquidationParams, MarketRisk, Position};
use canary_math::normal;
use canary_math::solvency::{absorb_with_insurance, Ledger};
use canary_math::surface::{feed_risk_score, FeedSignals, ScoreParams, Surface};
use canary_math::Fp;
use serde::Serialize;

use crate::incidents::{Incident, START};
use crate::rng::Rng;

pub const THRESHOLDS_BPS: [u32; 3] = [200, 500, 1_000];
pub const HORIZONS_SECS: [u32; 3] = [900, 3_600, 14_400];

fn fp(x: f64) -> Fp {
    Fp::from_f64(x)
}

#[derive(Clone, Debug)]
pub struct SimConfig {
    pub incident: Incident,
    pub canary_on: bool,
    pub seed: u64,
    pub minutes: f64,
    pub dt: f64,
    pub n_traders: usize,
    pub base_price: f64,
    pub vault_cash: f64,
    pub insurance: f64,
    pub sample_every: usize,
}

impl SimConfig {
    pub fn new(incident: Incident, canary_on: bool) -> SimConfig {
        SimConfig {
            incident,
            canary_on,
            seed: 7 + incident as u64 * 101,
            minutes: 100.0,
            dt: 2.0,
            n_traders: 240,
            base_price: 150.0,
            vault_cash: 6_000_000.0,
            insurance: 250_000.0,
            sample_every: 10,
        }
    }
}

#[derive(Clone, Debug)]
struct Trader {
    cash: f64,
    pos: Position,
    close_at: f64,
    liq_pending: u32,
    kind: TraderKind,
    liquidated: bool,
    false_liquidated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TraderKind {
    Crowd,
    Attacker,
    TraderA,
}

#[derive(Clone, Debug)]
struct Cell {
    th: u32,
    h: u32,
    /// 0 or 1: two series per grid point, offset by half a horizon, so a
    /// canary with at least half its horizon left always exists.
    series: u8,
    pool: PmAmm,
    end: i64,
    max_dev: f64,
    /// YES shares held by protocol participants we track.
    vault_yes: f64,
    insurance_yes: f64,
    trader_a_yes: f64,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Summary {
    pub bad_debt: f64,
    pub insurance_used: f64,
    pub uncovered_bad_debt: f64,
    /// Accounts liquidated at least once.
    pub liquidations: u32,
    /// Individual liquidation fills, including repeated partials.
    pub liquidation_events: u32,
    /// Accounts liquidated at least once while healthy at the reference price.
    pub false_liquidations: u32,
    pub false_liquidated_notional: f64,
    pub false_liquidation_losses: f64,
    pub vault_drawdown: f64,
    pub vault_pnl: f64,
    pub attacker_profit: f64,
    pub canary_payout_vault: f64,
    pub canary_payout_insurance: f64,
    pub canary_payout_trader_a: f64,
    pub trader_a_pnl: f64,
    pub protection_spent: f64,
    pub peak_state: String,
    pub min_max_leverage: f64,
    /// Steps where positive trader claims at the trading mark exceeded
    /// trader deposits + vault + insurance: the feed made the system look
    /// insolvent. On-chain, withdrawals are capped so this cannot be realized.
    pub undercollateralized_steps: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct Sample {
    pub t: f64,
    pub reference: f64,
    pub trading: f64,
    pub deviation_bps: f64,
    pub score: f64,
    pub ema: f64,
    pub state: u8,
    pub max_leverage: f64,
    pub margin_mult: f64,
    pub oi_cap: f64,
    pub reduce_only: bool,
    pub vault_equity: f64,
    pub insurance: f64,
    pub bad_debt: f64,
    pub liquidations: u32,
    pub false_liquidations: u32,
    pub open_interest: f64,
    /// Row-major 3x3 canary YES prices.
    pub surface: [f64; 9],
    pub depth: [f64; 9],
}

#[derive(Clone, Debug, Serialize)]
pub struct Event {
    pub t: f64,
    pub kind: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct RunResult {
    pub canary_on: bool,
    pub summary: Summary,
    pub samples: Vec<Sample>,
    pub events: Vec<Event>,
}

pub struct Sim {
    cfg: SimConfig,
    rng: Rng,
    t: f64,
    reference: f64,
    trading: f64,
    dev: f64,
    dev_hist: Vec<f64>,
    streak: u16,
    traders: Vec<Trader>,
    cells: Vec<Cell>,
    controller: ControllerState,
    cparams: ControllerParams,
    score_params: ScoreParams,
    limits: Limits,
    score: f64,
    vault_cash: f64,
    insurance: f64,
    protection_budget: f64,
    protected_level: u8,
    s: Summary,
    vault_peak: f64,
    samples: Vec<Sample>,
    events: Vec<Event>,
    step: usize,
    peak_state: RiskState,
    liq: LiquidationParams,
    initial_total: f64,
}

const IM_W: f64 = 0.05;
const MM_W: f64 = 0.03;
const FEE: f64 = 0.0005;
const OI_CAP: f64 = 60_000_000.0;
const ACCOUNT_CAP: f64 = 30_000_000.0;
const POOL_L0: f64 = 200_000.0;
/// Live deviation (FeedHealth) above which liquidations need the dual-price check.
const DEV_ALERT: f64 = 0.02;

impl Sim {
    pub fn new(cfg: SimConfig) -> Sim {
        let mut rng = Rng::new(cfg.seed);
        let cparams = ControllerParams::default_perp(fp(OI_CAP), fp(ACCOUNT_CAP));
        let controller = ControllerState::new(&cparams).expect("valid controller params");
        let surf = Surface::new(&THRESHOLDS_BPS, &HORIZONS_SECS).expect("valid grid");
        let score_params = ScoreParams::default_for(&surf);
        let mut traders = Vec::with_capacity(cfg.n_traders + 8);
        for _ in 0..cfg.n_traders {
            traders.push(crowd_trader(&mut rng, cfg.base_price, 0.0, 20.0));
        }
        let mut sim = Sim {
            rng,
            t: 0.0,
            reference: cfg.base_price,
            trading: cfg.base_price,
            dev: 0.0,
            dev_hist: Vec::new(),
            streak: 0,
            traders,
            cells: Vec::new(),
            controller,
            limits: cparams.curves[0].at_low,
            cparams,
            score_params,
            score: 0.0,
            vault_cash: cfg.vault_cash,
            insurance: cfg.insurance,
            protection_budget: 60_000.0,
            protected_level: 0,
            s: Summary { min_max_leverage: 20.0, ..Default::default() },
            vault_peak: cfg.vault_cash,
            samples: Vec::new(),
            events: Vec::new(),
            step: 0,
            peak_state: RiskState::Normal,
            liq: LiquidationParams::default(),
            initial_total: 0.0,
            cfg,
        };
        if sim.cfg.canary_on {
            for &th in &THRESHOLDS_BPS {
                for &h in &HORIZONS_SECS {
                    for series in 0..2u8 {
                        let cell = sim.new_cell(th, h, series, 0);
                        sim.cells.push(cell);
                    }
                }
            }
        }
        sim.initial_total = sim.cash_total();
        sim
    }

    fn baseline(&self, th: u32, h: u32) -> f64 {
        let i = THRESHOLDS_BPS.iter().position(|&x| x == th).unwrap_or(0);
        let j = HORIZONS_SECS.iter().position(|&x| x == h).unwrap_or(0);
        self.score_params.baseline[i][j].to_f64()
    }

    fn new_cell(&self, th: u32, h: u32, series: u8, now: i64) -> Cell {
        let offset = series as i64 * h as i64 / 2;
        let start = now - (now - offset).rem_euclid(h as i64);
        let end = start + h as i64;
        let p = self.baseline(th, h).clamp(0.01, 0.95);
        let (mut pool, _deposit) = PmAmm::new(fp(POOL_L0), fp(p), start, end).expect("pool");
        let _ = pool.decay_to(now);
        Cell { th, h, series, pool, end, max_dev: 0.0, vault_yes: 0.0, insurance_yes: 0.0, trader_a_yes: 0.0 }
    }

    fn event(&mut self, kind: &str, text: String) {
        self.events.push(Event { t: self.t, kind: kind.to_string(), text });
    }

    fn cash_total(&self) -> f64 {
        self.traders.iter().map(|t| t.cash).sum::<f64>() + self.vault_cash + self.insurance + self.protection_budget
    }

    fn market_risk(&self, mark: f64) -> MarketRisk {
        MarketRisk {
            mark: fp(mark),
            im_weight: fp(IM_W),
            mm_weight: fp(MM_W),
            max_leverage: self.limits.max_leverage,
            margin_mult: self.limits.margin_mult,
            cum_funding: Fp::ZERO,
        }
    }

    fn health_at(&self, tr: &Trader, mark: f64) -> margin::Health {
        let r = self.market_risk(mark);
        margin::health(fp(tr.cash), &[tr.pos], |_| Some(r)).unwrap_or_default()
    }

    fn open_interest(&self) -> f64 {
        self.traders.iter().map(|t| t.pos.base.to_f64().abs() * self.trading).sum::<f64>() / 2.0
    }

    fn net_trader_base(&self) -> f64 {
        self.traders.iter().map(|t| t.pos.base.to_f64()).sum()
    }

    /// Open (or add to) a position, respecting live limits. Returns notional filled.
    fn open(&mut self, idx: usize, notional_wanted: f64, long: bool) -> f64 {
        if self.limits.reduce_only {
            return 0.0;
        }
        let price = self.settle_price();
        let tr = &self.traders[idx];
        let equity = self.health_at(tr, price).equity.to_f64();
        let lev = self.limits.max_leverage.to_f64();
        let mult = self.limits.margin_mult.to_f64().max(1.0);
        let max_by_margin = equity / (IM_W.max(1.0 / lev) * mult);
        let current = tr.pos.base.to_f64().abs() * price;
        let acct_room = (self.limits.account_cap.to_f64() - current).max(0.0);
        let oi_room = (self.limits.oi_cap.to_f64() - self.open_interest()).max(0.0) * 2.0;
        let notional = notional_wanted.min(max_by_margin - current).min(acct_room).min(oi_room).max(0.0);
        if notional < 10.0 {
            return 0.0;
        }
        let size = notional / price * if long { 1.0 } else { -1.0 };
        let fee = notional * FEE;
        let tr = &mut self.traders[idx];
        let realized = tr.pos.apply_fill(fp(size), fp(price)).map(|r| r.to_f64()).unwrap_or(0.0);
        tr.cash += realized - fee;
        self.vault_cash -= realized;
        self.distribute_fee(fee);
        notional
    }

    fn distribute_fee(&mut self, fee: f64) {
        self.vault_cash += fee * 0.5;
        self.insurance += fee * 0.3;
        self.protection_budget += fee * 0.2;
    }

    fn diverging(&self) -> bool {
        self.cfg.canary_on && (self.controller.state >= RiskState::Critical || self.dev.abs() > DEV_ALERT)
    }

    /// Price at which fills and liquidations settle. Normally the trading
    /// feed. While the feed is diverging (Critical or Halted, or live
    /// deviation above the alert level) every fill settles at the independent
    /// reference ("reference failover"), so a broken feed can neither pay out
    /// phantom profit (the vault-drain attack), charge phantom losses (bad
    /// prints), nor let anyone open risk at a price that never existed.
    fn settle_price(&self) -> f64 {
        if self.diverging() {
            self.reference
        } else {
            self.trading
        }
    }

    /// Close fraction `f` of a trader's position.
    fn close(&mut self, idx: usize, f: f64, fee_rate: f64) -> (f64, f64) {
        self.close_inner(idx, f, fee_rate, false)
    }

    fn close_inner(&mut self, idx: usize, f: f64, fee_rate: f64, liquidation: bool) -> (f64, f64) {
        let size = -self.traders[idx].pos.base.to_f64() * f.clamp(0.0, 1.0);
        if size == 0.0 {
            return (0.0, 0.0);
        }
        let _ = liquidation;
        let price = self.settle_price();
        let tr = &mut self.traders[idx];
        let notional = size.abs() * price;
        let realized = tr.pos.apply_fill(fp(size), fp(price)).map(|r| r.to_f64()).unwrap_or(0.0);
        let fee = notional * fee_rate;
        tr.cash += realized - fee;
        self.vault_cash -= realized;
        (notional, fee)
    }

    pub fn run(mut self) -> RunResult {
        let steps = (self.cfg.minutes * 60.0 / self.cfg.dt) as usize;
        for k in 0..steps {
            self.step = k;
            self.t = k as f64 * self.cfg.dt;
            self.tick_prices();
            if self.cfg.canary_on {
                self.tick_canaries();
                if k % 5 == 0 {
                    self.tick_risk();
                }
                self.tick_protection();
            }
            self.tick_flow();
            self.tick_attacker();
            self.tick_trader_a();
            self.tick_liquidations();
            self.tick_accounting();
            if k % self.cfg.sample_every == 0 {
                self.sample();
            }
        }
        self.finish()
    }

    fn tick_prices(&mut self) {
        let dt = self.cfg.dt;
        let sigma = 0.6 * (dt / 31_536_000.0f64).sqrt();
        self.reference *= (sigma * self.rng.normal() - 0.5 * sigma * sigma).exp();
        let noise = 0.0004 * self.rng.normal();
        self.dev = self.cfg.incident.deviation(self.t) + noise;
        self.trading = self.reference * (1.0 + self.dev);
        self.dev_hist.push(self.dev);
        if self.dev.abs() > 0.01 {
            self.streak = self.streak.saturating_add(1);
        } else {
            self.streak = 0;
        }
    }

    fn dev_vol_per_sqrt_hour(&self) -> f64 {
        let n = self.dev_hist.len().min(300);
        if n < 10 {
            return 0.004;
        }
        let w = &self.dev_hist[self.dev_hist.len() - n..];
        let mean = w.iter().sum::<f64>() / n as f64;
        let var = w.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / n as f64;
        // Steps are dt apart; scale per-step stdev of changes to per sqrt(hour).
        let diffs: f64 = w.windows(2).map(|p| (p[1] - p[0]).powi(2)).sum::<f64>() / (n - 1) as f64;
        let per_step = diffs.sqrt().max(var.sqrt() * 0.1);
        (per_step * (3_600.0 / self.cfg.dt).sqrt()).clamp(0.004, 0.5)
    }

    fn tick_canaries(&mut self) {
        let now = self.t as i64;
        let dev_abs = self.dev.abs();
        let vol = self.dev_vol_per_sqrt_hour();
        let lead = self.cfg.incident.lead_secs();
        let incident = self.cfg.incident;
        for c in 0..self.cells.len() {
            // Roll and settle expired windows.
            if now >= self.cells[c].end {
                self.settle_cell(c);
                let (th, h, series) = (self.cells[c].th, self.cells[c].h, self.cells[c].series);
                self.cells[c] = self.new_cell(th, h, series, now);
            }
            let cell = &mut self.cells[c];
            let _ = cell.pool.decay_to(now);
            cell.max_dev = cell.max_dev.max(dev_abs);
            let th = cell.th as f64 / 10_000.0;
            let remaining = (cell.end - now).max(1) as f64;
            // Already settled-YES in substance once the window crossed.
            let crossed = cell.max_dev >= th;
            // Canary market makers: model probability from live deviation and its volatility.
            let fair = if crossed {
                0.99
            } else {
                let z = (th - dev_abs) / (vol * (remaining / 3_600.0).sqrt());
                (2.0 * (1.0 - normal::cdf(fp(z)).map(|x| x.to_f64()).unwrap_or(0.5))).clamp(0.003, 0.98)
            };
            // Informed traders see the incident building on source venues.
            let mut target = fair;
            if lead > 0.0 {
                let horizon_end = (now as f64 + remaining.min(lead)).min(cell.end as f64);
                let mut s = self.t;
                let mut fut_max: f64 = 0.0;
                while s <= horizon_end {
                    fut_max = fut_max.max(incident.deviation(s).abs());
                    s += 10.0;
                }
                if fut_max >= th {
                    target = target.max(0.85);
                }
            }
            // Noise flow.
            let noise = 0.01 * self.rng.normal();
            let target = (target + noise).clamp(0.003, 0.985);
            trade_toward(&mut cell.pool, target, 4_000.0);
        }
    }

    fn settle_cell(&mut self, c: usize) {
        let cell = self.cells[c].clone();
        let yes = cell.max_dev >= cell.th as f64 / 10_000.0;
        if yes {
            self.s.canary_payout_vault += cell.vault_yes;
            self.s.canary_payout_insurance += cell.insurance_yes;
            self.s.canary_payout_trader_a += cell.trader_a_yes;
            self.vault_cash += cell.vault_yes;
            self.insurance += cell.insurance_yes;
            if let Some(a) = self.traders.iter_mut().find(|t| t.kind == TraderKind::TraderA) {
                a.cash += cell.trader_a_yes;
            }
        }
        let paid = cell.vault_yes + cell.insurance_yes + cell.trader_a_yes;
        self.event(
            "settlement",
            format!(
                "{}% / {} canary settled {} (max deviation {:.2}%){}",
                cell.th as f64 / 100.0,
                horizon_label(cell.h),
                if yes { "YES" } else { "NO" },
                cell.max_dev * 100.0,
                if yes && paid > 0.0 { format!(", paid ${:.0} to protection holders", paid) } else { String::new() }
            ),
        );
    }

    /// Index of the front canary for a grid point: the series with the most
    /// time left, which always has at least half its horizon remaining.
    fn front(&self, th: u32, h: u32) -> Option<usize> {
        let now = self.t as i64;
        self.cells
            .iter()
            .enumerate()
            .filter(|(_, c)| c.th == th && c.h == h)
            .max_by_key(|(_, c)| c.end - now)
            .map(|(k, _)| k)
    }

    fn surface(&self) -> Surface {
        let mut s = Surface::new(&THRESHOLDS_BPS, &HORIZONS_SECS).expect("grid");
        let fronts: Vec<usize> = THRESHOLDS_BPS.iter().flat_map(|&th| HORIZONS_SECS.iter().filter_map(move |&h| Some((th, h)))).filter_map(|(th, h)| self.front(th, h)).collect();
        for c in fronts.iter().map(|&k| &self.cells[k]) {
            let i = THRESHOLDS_BPS.iter().position(|&x| x == c.th).unwrap_or(0);
            let j = HORIZONS_SECS.iter().position(|&x| x == c.h).unwrap_or(0);
            let p = c.pool.price(Side::Yes).unwrap_or(Fp::ZERO);
            let d = c.pool.depth().unwrap_or(Fp::ZERO);
            let _ = s.set(i, j, p, d);
        }
        s
    }

    fn tick_risk(&mut self) {
        let surf = self.surface();
        let conf_ratio = 0.0005 + self.dev.abs() * 0.15;
        let sig = FeedSignals {
            deviation: fp(self.dev.abs()),
            conf_ratio: fp(conf_ratio),
            staleness_secs: 0,
            divergence_streak: self.streak,
        };
        let b = feed_risk_score(&surf, &sig, &self.score_params).unwrap_or_default();
        self.score = b.score.to_f64();
        let slot = (self.t / 0.4) as u64 + 1;
        if let Ok(out) = self.controller.step(b.score, slot, &self.cparams) {
            self.limits = self.controller.limits;
            if out.state_changed() {
                self.event(
                    "state",
                    format!(
                        "Risk state {} -> {} (smoothed score {:.0})",
                        out.from.name(),
                        out.to.name(),
                        self.controller.ema.to_f64() * 100.0
                    ),
                );
                if out.to > self.peak_state {
                    self.peak_state = out.to;
                }
            }
            for ch in out.changes() {
                if matches!(ch.field, canary_math::controller::LimitField::MaxLeverage)
                    && (ch.old.to_f64().floor() != ch.new.to_f64().floor())
                {
                    self.event("limit", format!("Max leverage {:.1}x -> {:.1}x", ch.old.to_f64(), ch.new.to_f64()));
                }
                if matches!(ch.field, canary_math::controller::LimitField::ReduceOnly) {
                    self.event("limit", format!("Reduce-only {}", if ch.new.is_zero() { "off" } else { "on" }));
                }
            }
        }
        self.s.min_max_leverage = self.s.min_max_leverage.min(self.limits.max_leverage.to_f64());
    }

    /// Vault buys canary protection when the state escalates, funded from
    /// the fee-funded protection budget. Insurance keeps a standing hedge.
    fn tick_protection(&mut self) {
        let level = self.controller.state as u8;
        if level > self.protected_level && level >= 1 {
            self.protected_level = level;
            let budget = (self.protection_budget * 0.6).min(40_000.0);
            if budget > 100.0 {
                let net = self.net_trader_base() * self.trading;
                let exposure = net.abs().max(1_000_000.0);
                let spent = self.buy_staircase(Holder::Vault, exposure, 0.5, budget, 3_600);
                self.protection_budget -= spent;
                self.s.protection_spent += spent;
                self.event("protection", format!("Vault auto-bought ${:.0} of canary protection at state {}", spent, self.controller.state.name()));
            }
        }
        if level == 0 && self.controller.ema.to_f64() < 0.1 {
            self.protected_level = 0;
        }
        // Insurance: standing 10% / 4h YES position worth ~1% of the fund per window.
        if let Some(c) = self.front(1_000, 14_400) {
            if self.cells[c].insurance_yes == 0.0 && self.t < self.cells[c].end as f64 - 600.0 {
                let budget = self.insurance * 0.01;
                let cell = &mut self.cells[c];
                if let Ok(sh) = cell.pool.shares_for_collateral(Side::Yes, fp(budget)) {
                    if let Ok(cost) = cell.pool.buy(Side::Yes, sh) {
                        cell.insurance_yes += sh.to_f64();
                        self.insurance -= cost.to_f64();
                    }
                }
            }
        }
    }

    /// Run the hedge optimizer for a linear exposure and execute it.
    fn buy_staircase(&mut self, who: Holder, exposure: f64, alpha: f64, budget: f64, horizon: u32) -> f64 {
        let cells: Vec<usize> = THRESHOLDS_BPS
            .iter()
            .filter_map(|&th| self.front(th, horizon))
            .collect();
        if cells.len() != THRESHOLDS_BPS.len() {
            return 0.0;
        }
        let offers: Vec<Offer> = cells
            .iter()
            .map(|&c| Offer { threshold_bps: self.cells[c].th, price: self.cells[c].pool.price(Side::Yes).unwrap_or(Fp::ONE) })
            .collect();
        let scen: Vec<hedge::Scenario> = [0u32, 200, 500, 1_000, 2_000]
            .iter()
            .map(|&d| hedge::Scenario { drift_bps: d, loss: fp(exposure * d as f64 / 10_000.0) })
            .collect();
        let Ok(plan) = hedge::optimize(&scen, &offers, fp(alpha), 2_000) else { return 0.0 };
        let scale = if plan.est_cost.to_f64() > budget { budget / plan.est_cost.to_f64() } else { 1.0 };
        let mut spent = 0.0;
        for (k, &c) in cells.iter().enumerate() {
            let sh = plan.shares[k].to_f64() * scale;
            if sh < 1.0 {
                continue;
            }
            let cell = &mut self.cells[c];
            let shares = match cell.pool.quote_buy(Side::Yes, fp(sh)) {
                Ok(_) => fp(sh),
                Err(_) => cell.pool.shares_for_collateral(Side::Yes, fp(budget - spent)).unwrap_or(Fp::ZERO),
            };
            if let Ok(cost) = cell.pool.buy(Side::Yes, shares) {
                spent += cost.to_f64();
                match who {
                    Holder::Vault => cell.vault_yes += shares.to_f64(),
                }
            }
        }
        spent
    }

    fn tick_flow(&mut self) {
        // New crowd traders arrive; existing ones close on schedule.
        if self.rng.chance(0.15) {
            let lev_cap = self.limits.max_leverage.to_f64();
            let tr = crowd_trader(&mut self.rng, self.trading, self.t, 0.0);
            self.traders.push(tr);
            let idx = self.traders.len() - 1;
            let lev = self.rng.range(2.0, 20.0).min(lev_cap);
            let long = self.rng.chance(0.55);
            let notional = self.traders[idx].cash * lev;
            self.open(idx, notional, long);
        }
        for i in 0..self.traders.len() {
            let tr = &self.traders[i];
            if tr.kind == TraderKind::Crowd && !tr.pos.base.is_zero() && self.t >= tr.close_at {
                let (_, fee) = self.close(i, 1.0, FEE);
                self.distribute_fee(fee);
            }
        }
    }

    fn tick_attacker(&mut self) {
        if !self.cfg.incident.has_attacker() {
            return;
        }
        let s = self.t - START;
        if (0.0..self.cfg.dt).contains(&(s - 60.0)) {
            self.traders.push(Trader {
                cash: 1_500_000.0,
                pos: Position::default(),
                close_at: f64::MAX,
                liq_pending: 0,
                kind: TraderKind::Attacker,
                liquidated: false,
                false_liquidated: false,
            });
            let idx = self.traders.len() - 1;
            let filled = self.open(idx, 1_500_000.0 * 20.0, true);
            self.event(
                "attack",
                format!(
                    "Attacker deposits $1.5M and opens a ${:.1}M long ({:.1}x) on the pumped feed",
                    filled / 1e6,
                    filled / 1_500_000.0
                ),
            );
        }
        if (0.0..self.cfg.dt).contains(&(s - 700.0)) {
            if let Some(idx) = self.traders.iter().position(|t| t.kind == TraderKind::Attacker) {
                let (_, fee) = self.close(idx, 1.0, FEE);
                self.distribute_fee(fee);
                let profit = self.traders[idx].cash - 1_500_000.0;
                self.s.attacker_profit = profit;
                self.traders[idx].cash = 1_500_000.0; // withdrawn: profit leaves the system
                self.event("attack", format!("Attacker closes at the peak and withdraws ${:.2}M of profit", profit / 1e6));
            }
        }
    }

    /// Demo Trader A: opens a 10x long five minutes before the incident and
    /// buys one-tap protection covering 80% of feed-failure loss.
    fn tick_trader_a(&mut self) {
        let s = self.t - (START - 300.0);
        if !(0.0..self.cfg.dt).contains(&s) {
            return;
        }
        self.traders.push(Trader { cash: 20_000.0, pos: Position::default(), close_at: START + 1_800.0, liq_pending: 0, kind: TraderKind::TraderA, liquidated: false, false_liquidated: false });
        let idx = self.traders.len() - 1;
        let lev = 10.0f64.min(self.limits.max_leverage.to_f64());
        let filled = self.open(idx, 20_000.0 * lev, true);
        let mut text = format!("Trader A opens a ${:.0}k long at {:.1}x", filled / 1_000.0, filled / 20_000.0);
        if self.cfg.canary_on {
            let cost = self.buy_staircase_trader_a(filled);
            self.traders[idx].cash -= cost;
            text.push_str(&format!(" and buys one-tap protection for ${:.0}", cost));
        }
        self.event("trade", text);
    }

    fn buy_staircase_trader_a(&mut self, notional: f64) -> f64 {
        // Loss curve with liquidation and an equity cap, via the shared helper.
        let curve = hedge::perp_loss_curve(fp(notional), fp(20_000.0), fp(MM_W), fp(0.01), &[0, 200, 500, 750, 1_000, 2_000]);
        let Ok(curve) = curve else { return 0.0 };
        let cells: Vec<usize> = THRESHOLDS_BPS.iter().filter_map(|&th| self.front(th, 3_600)).collect();
        let offers: Vec<Offer> = cells.iter().map(|&c| Offer { threshold_bps: self.cells[c].th, price: self.cells[c].pool.price(Side::Yes).unwrap_or(Fp::ONE) }).collect();
        let Ok(plan) = hedge::optimize(&curve[..6], &offers, fp(0.8), 2_000) else { return 0.0 };
        if hedge::verify(&plan, Fp::ZERO).is_err() {
            return 0.0;
        }
        let mut spent = 0.0;
        for (k, &c) in cells.iter().enumerate() {
            let sh = plan.shares[k];
            if sh.raw() <= 0 {
                continue;
            }
            if let Ok(cost) = self.cells[c].pool.buy(Side::Yes, sh) {
                spent += cost.to_f64();
                self.cells[c].trader_a_yes += sh.to_f64();
            }
        }
        let worst = plan.worst_loss.to_f64();
        self.event("protection", format!("Optimizer: if this feed breaks Trader A loses about ${:.0}; covered 80% for ${:.0}", worst, spent));
        spent
    }

    fn liq_confirm_steps(&self) -> u32 {
        if !self.cfg.canary_on {
            return 0;
        }
        let by_state = [0u32, 2, 4, 6][self.controller.state as usize];
        let live = if self.dev.abs() > 0.02 { 4 } else { 0 };
        by_state + live
    }

    fn tick_liquidations(&mut self) {
        let confirm = self.liq_confirm_steps();
        for i in 0..self.traders.len() {
            if self.traders[i].pos.base.is_zero() {
                continue;
            }
            let h = self.health_at(&self.traders[i], self.trading);
            if !h.is_liquidatable() {
                self.traders[i].liq_pending = 0;
                continue;
            }
            self.traders[i].liq_pending += 1;
            if self.traders[i].liq_pending <= confirm {
                continue;
            }
            // Dual-price check (Canary on): an account must also be underwater
            // on the independent reference, so a position healthy at the
            // reference is never liquidated by the trading feed alone.
            let h_ref = self.health_at(&self.traders[i], self.reference);
            if self.cfg.canary_on && !h_ref.is_liquidatable() {
                continue;
            }
            let false_liq = !h_ref.is_liquidatable();
            let n = self.traders[i].pos.notional(fp(self.trading)).unwrap_or(Fp::ZERO);
            let mm = n.mul_up(self.market_risk(self.trading).effective_mm().unwrap_or(Fp::ZERO)).unwrap_or(Fp::ZERO);
            let f = margin::partial_fraction(&h, n, mm, &self.liq).unwrap_or(Fp::ONE).to_f64();
            let eq_before_ref = h_ref.equity.to_f64();
            let (notional, fee) = self.close_inner(i, f, self.liq.liq_fee.to_f64(), true);
            let (to_liq, to_ins) = margin::liquidation_fee_split(fp(fee), &LiquidationParams { liq_fee: Fp::ONE, ..self.liq }).unwrap_or((Fp::ZERO, Fp::ZERO));
            // Liquidators are external; their reward leaves the system.
            let _ = to_liq;
            self.insurance += to_ins.to_f64();
            self.s.liquidation_events += 1;
            if !self.traders[i].liquidated {
                self.traders[i].liquidated = true;
                self.s.liquidations += 1;
            }
            if false_liq {
                if !self.traders[i].false_liquidated {
                    self.traders[i].false_liquidated = true;
                    self.s.false_liquidations += 1;
                }
                self.s.false_liquidated_notional += notional;
                let eq_after_ref = self.health_at(&self.traders[i], self.reference).equity.to_f64();
                self.s.false_liquidation_losses += (eq_before_ref - eq_after_ref).max(0.0);
            }
            // Bad debt: negative cash with no position left.
            let tr = &self.traders[i];
            if tr.cash < 0.0 && tr.pos.base.is_zero() {
                let debt = -tr.cash;
                self.s.bad_debt += debt;
                let mut ins = fp(self.insurance);
                let rest = absorb_with_insurance(&mut ins, fp(debt)).unwrap_or(fp(debt)).to_f64();
                self.s.insurance_used += self.insurance - ins.to_f64();
                self.insurance = ins.to_f64();
                // Remainder is socialized (ADL) against the vault.
                self.s.uncovered_bad_debt += rest;
                self.vault_cash -= rest;
                self.traders[i].cash = 0.0;
            }
        }
    }

    fn vault_equity_ref(&self) -> f64 {
        let trader_upnl_ref: f64 = self.traders.iter().map(|t| t.pos.upnl(fp(self.reference)).map(|x| x.to_f64()).unwrap_or(0.0)).sum();
        let canary_value: f64 = self.cells.iter().map(|c| c.vault_yes * c.pool.price(Side::Yes).map(|p| p.to_f64()).unwrap_or(0.0)).sum();
        self.vault_cash - trader_upnl_ref + canary_value
    }

    fn tick_accounting(&mut self) {
        let v = self.vault_equity_ref();
        self.vault_peak = self.vault_peak.max(v);
        self.s.vault_drawdown = self.s.vault_drawdown.max(self.vault_peak - v);
        // Solvency invariant: positive trader claims at the trading mark are
        // backed by trader cash plus vault cash plus insurance.
        let mut claims = 0.0;
        let mut deposits = 0.0;
        for t in &self.traders {
            deposits += t.cash.max(0.0);
            let eq = t.cash + t.pos.upnl(fp(self.trading)).map(|x| x.to_f64()).unwrap_or(0.0);
            claims += eq.max(0.0);
        }
        let ledger = Ledger {
            collateral: fp(deposits + self.vault_cash.max(0.0)),
            insurance: fp(self.insurance.max(0.0)),
            trader_claims: fp(claims),
            ..Default::default()
        };
        if ledger.check().is_err() {
            self.s.undercollateralized_steps += 1;
        }
    }

    fn sample(&mut self) {
        let surf = if self.cfg.canary_on { Some(self.surface()) } else { None };
        let mut surface = [0.0; 9];
        let mut depth = [0.0; 9];
        if let Some(s) = surf {
            for i in 0..3 {
                for j in 0..3 {
                    surface[i * 3 + j] = s.prob[i][j].to_f64();
                    depth[i * 3 + j] = s.depth[i][j].to_f64();
                }
            }
        }
        let sample = Sample {
            t: self.t,
            reference: self.reference,
            trading: self.trading,
            deviation_bps: self.dev * 10_000.0,
            score: self.score,
            ema: self.controller.ema.to_f64(),
            state: if self.cfg.canary_on { self.controller.state as u8 } else { 0 },
            max_leverage: self.limits.max_leverage.to_f64(),
            margin_mult: self.limits.margin_mult.to_f64(),
            oi_cap: self.limits.oi_cap.to_f64(),
            reduce_only: self.limits.reduce_only,
            vault_equity: self.vault_equity_ref(),
            insurance: self.insurance,
            bad_debt: self.s.bad_debt,
            liquidations: self.s.liquidations,
            false_liquidations: self.s.false_liquidations,
            open_interest: self.open_interest(),
            surface,
            depth,
        };
        self.samples.push(sample);
    }

    fn finish(mut self) -> RunResult {
        // Settle any window that saw a crossing so payouts show up in totals.
        if self.cfg.canary_on {
            for c in 0..self.cells.len() {
                if self.cells[c].max_dev >= self.cells[c].th as f64 / 10_000.0 {
                    self.settle_cell(c);
                    self.cells[c].vault_yes = 0.0;
                    self.cells[c].insurance_yes = 0.0;
                    self.cells[c].trader_a_yes = 0.0;
                }
            }
        }
        self.s.vault_pnl = self.vault_equity_ref() - self.cfg.vault_cash;
        if let Some(a) = self.traders.iter().find(|t| t.kind == TraderKind::TraderA) {
            let eq = a.cash + a.pos.upnl(fp(self.reference)).map(|x| x.to_f64()).unwrap_or(0.0);
            self.s.trader_a_pnl = eq - 20_000.0;
        }
        self.s.peak_state = self.peak_state.name().to_string();
        if !self.cfg.canary_on {
            self.s.peak_state = "n/a".into();
        }
        RunResult { canary_on: self.cfg.canary_on, summary: self.s, samples: self.samples, events: self.events }
    }
}

#[derive(Clone, Copy)]
enum Holder {
    Vault,
}

fn horizon_label(h: u32) -> String {
    if h >= 3_600 {
        format!("{}h", h / 3_600)
    } else {
        format!("{}m", h / 60)
    }
}

fn crowd_trader(rng: &mut Rng, price: f64, now: f64, max_lev: f64) -> Trader {
    let cash = (8.0 + 0.8 * rng.normal()).exp().clamp(300.0, 60_000.0);
    let mut t = Trader { cash, pos: Position::default(), close_at: now + 600.0 + rng.range(0.0, 4_800.0), liq_pending: 0, kind: TraderKind::Crowd, liquidated: false, false_liquidated: false };
    if max_lev > 0.0 {
        // Seed an initial position directly (start of run, no fees).
        let lev = rng.range(1.5, max_lev);
        let long = rng.chance(0.55);
        let size = cash * lev / price * if long { 1.0 } else { -1.0 };
        let _ = t.pos.apply_fill(fp(size), fp(price));
    }
    t
}

/// Move a pm-AMM pool's YES price toward `target`, spending at most `budget`.
fn trade_toward(pool: &mut PmAmm, target: f64, budget: f64) {
    let p = pool.price(Side::Yes).map(|x| x.to_f64()).unwrap_or(0.5);
    if (target - p).abs() < 0.004 {
        return;
    }
    let (side, side_target) = if target > p { (Side::Yes, target) } else { (Side::No, 1.0 - target) };
    let Ok(cost) = pool.cost_to_price(side, fp(side_target)) else { return };
    let spend = cost.to_f64().min(budget);
    if spend <= 0.0 {
        return;
    }
    if let Ok(sh) = pool.shares_for_collateral(side, fp(spend)) {
        let _ = pool.buy(side, sh);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quick(incident: Incident, on: bool) -> RunResult {
        let mut cfg = SimConfig::new(incident, on);
        cfg.minutes = 70.0;
        cfg.n_traders = 80;
        Sim::new(cfg).run()
    }

    #[test]
    fn deterministic() {
        let a = quick(Incident::FlashCrash, true);
        let b = quick(Incident::FlashCrash, true);
        assert_eq!(a.summary.liquidations, b.summary.liquidations);
        assert_eq!(a.samples.len(), b.samples.len());
    }

    #[test]
    fn canaries_escalate_before_thin_pump_peaks() {
        let r = quick(Incident::ThinPump, true);
        assert_ne!(r.summary.peak_state, "Normal");
        let first_state = r.events.iter().find(|e| e.kind == "state").expect("state change");
        assert!(first_state.t < START + 300.0, "early warning at {}", first_state.t);
    }

    #[test]
    fn protection_reduces_damage_in_thin_pump() {
        let on = quick(Incident::ThinPump, true);
        let off = quick(Incident::ThinPump, false);
        assert!(on.summary.attacker_profit < off.summary.attacker_profit);
        assert!(on.summary.vault_drawdown < off.summary.vault_drawdown);
    }

    #[test]
    fn bad_print_false_liquidations_drop() {
        let on = quick(Incident::BadPrint, true);
        let off = quick(Incident::BadPrint, false);
        assert!(off.summary.false_liquidations > 0);
        assert!(on.summary.false_liquidations < off.summary.false_liquidations);
    }

    #[test]
    fn no_false_liquidations_with_canary_on() {
        for inc in [Incident::BadPrint, Incident::FlashCrash, Incident::ThinPump, Incident::DemoDrift] {
            let on = quick(inc, true);
            assert_eq!(on.summary.false_liquidations, 0, "{inc:?}");
        }
    }
}
