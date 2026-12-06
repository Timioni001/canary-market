//! Replay output: JSON for the frontend's Replay Lab and SVG charts for the
//! README. The SVG writer is deliberately tiny and dependency-free.

use std::fmt::Write as _;

use serde::Serialize;

use crate::engine::{RunResult, Summary};
use crate::incidents::Incident;

#[derive(Serialize)]
pub struct Replay<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub summary: &'a str,
    pub incident_start: f64,
    pub on: &'a RunResult,
    pub off: &'a RunResult,
}

const BG: &str = "#0b0b0d";
const LINE: &str = "#27272a";
const MUTED: &str = "#8b8b94";
const INK: &str = "#fafafa";
const GOLD: &str = "#f5b82e";
const RED: &str = "#f87171";
const GREEN: &str = "#34d399";
const BLUE: &str = "#8aa4ff";

struct Frame {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn path(points: &[(f64, f64)], f: &Frame, xr: (f64, f64), yr: (f64, f64)) -> String {
    let mut d = String::new();
    for (k, (x, y)) in points.iter().enumerate() {
        let px = f.x + (x - xr.0) / (xr.1 - xr.0).max(1e-9) * f.w;
        let py = f.y + f.h - (y - yr.0) / (yr.1 - yr.0).max(1e-9) * f.h;
        let _ = write!(d, "{}{:.1},{:.1}", if k == 0 { "M" } else { "L" }, px, py);
    }
    d
}

fn range(vals: impl Iterator<Item = f64>, pad: f64) -> (f64, f64) {
    let (mut lo, mut hi) = (f64::MAX, f64::MIN);
    for v in vals {
        lo = lo.min(v);
        hi = hi.max(v);
    }
    let span = (hi - lo).max(1e-9);
    (lo - span * pad, hi + span * pad)
}

/// Price panel (reference vs trading feed) above a risk score panel.
pub fn incident_chart(inc: Incident, on: &RunResult) -> String {
    let (w, h) = (960.0, 420.0);
    let mut s = String::new();
    let _ = write!(s, r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" font-family="ui-monospace,Menlo,monospace" font-size="12">"#);
    let _ = write!(s, r#"<rect width="{w}" height="{h}" fill="{BG}"/>"#);
    let _ = write!(s, r#"<text x="24" y="32" fill="{INK}" font-size="16" font-family="ui-sans-serif,system-ui">{}</text>"#, inc.title());
    let xr = (on.samples[0].t, on.samples.last().map(|x| x.t).unwrap_or(1.0));
    let top = Frame { x: 24.0, y: 52.0, w: w - 48.0, h: 200.0 };
    let bot = Frame { x: 24.0, y: 282.0, w: w - 48.0, h: 110.0 };
    for f in [&top, &bot] {
        let _ = write!(s, r#"<rect x="{}" y="{}" width="{}" height="{}" fill="none" stroke="{LINE}"/>"#, f.x, f.y, f.w, f.h);
    }
    let refp: Vec<_> = on.samples.iter().map(|x| (x.t, x.reference)).collect();
    let trd: Vec<_> = on.samples.iter().map(|x| (x.t, x.trading)).collect();
    let yr = range(refp.iter().chain(trd.iter()).map(|p| p.1), 0.05);
    let _ = write!(s, r#"<path d="{}" fill="none" stroke="{MUTED}" stroke-width="1.5"/>"#, path(&refp, &top, xr, yr));
    let _ = write!(s, r#"<path d="{}" fill="none" stroke="{GOLD}" stroke-width="1.5"/>"#, path(&trd, &top, xr, yr));
    // State bands behind the score.
    let colors = ["transparent", "rgba(245,184,46,0.12)", "rgba(248,113,113,0.14)", "rgba(248,113,113,0.28)"];
    for win in on.samples.windows(2) {
        let st = win[0].state as usize;
        if st == 0 {
            continue;
        }
        let x0 = bot.x + (win[0].t - xr.0) / (xr.1 - xr.0) * bot.w;
        let x1 = bot.x + (win[1].t - xr.0) / (xr.1 - xr.0) * bot.w;
        let _ = write!(s, r#"<rect x="{x0:.1}" y="{}" width="{:.1}" height="{}" fill="{}"/>"#, bot.y, (x1 - x0).max(0.5), bot.h, colors[st.min(3)]);
    }
    let score: Vec<_> = on.samples.iter().map(|x| (x.t, x.score)).collect();
    let ema: Vec<_> = on.samples.iter().map(|x| (x.t, x.ema)).collect();
    let lev: Vec<_> = on.samples.iter().map(|x| (x.t, x.max_leverage / 20.0)).collect();
    let _ = write!(s, r#"<path d="{}" fill="none" stroke="{RED}" stroke-width="1" opacity="0.5"/>"#, path(&score, &bot, xr, (0.0, 1.0)));
    let _ = write!(s, r#"<path d="{}" fill="none" stroke="{RED}" stroke-width="2"/>"#, path(&ema, &bot, xr, (0.0, 1.0)));
    let _ = write!(s, r#"<path d="{}" fill="none" stroke="{BLUE}" stroke-width="1.5" stroke-dasharray="4 3"/>"#, path(&lev, &bot, xr, (0.0, 1.0)));
    let legend = [(MUTED, "reference"), (GOLD, "trading feed"), (RED, "risk score (EMA bold)"), (BLUE, "max leverage / 20")];
    for (k, (c, label)) in legend.iter().enumerate() {
        let x = 24.0 + k as f64 * 200.0;
        let _ = write!(s, r#"<rect x="{x}" y="404" width="10" height="3" fill="{c}"/><text x="{}" y="409" fill="{MUTED}">{label}</text>"#, x + 16.0);
    }
    s.push_str("</svg>");
    s
}

/// Grouped bars: Canary on vs off for the headline metrics of every incident.
pub fn comparison_chart(rows: &[(Incident, Summary, Summary)]) -> String {
    let metrics: [(&str, fn(&Summary) -> f64, bool); 3] = [
        ("Bad debt + attacker profit ($)", |s| s.bad_debt + s.attacker_profit, true),
        ("False liquidations (count)", |s| s.false_liquidations as f64, false),
        ("Vault drawdown ($)", |s| s.vault_drawdown, true),
    ];
    let (w, h) = (960.0, 120.0 + 150.0 * metrics.len() as f64);
    let mut s = String::new();
    let _ = write!(s, r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" font-family="ui-monospace,Menlo,monospace" font-size="12">"#);
    let _ = write!(s, r#"<rect width="{w}" height="{h}" fill="{BG}"/>"#);
    let _ = write!(s, r#"<text x="24" y="34" fill="{INK}" font-size="16" font-family="ui-sans-serif,system-ui">Incident replay: Canary Markets off vs on</text>"#);
    let _ = write!(s, r#"<rect x="24" y="50" width="10" height="10" fill="{RED}"/><text x="40" y="59" fill="{MUTED}">off</text><rect x="84" y="50" width="10" height="10" fill="{GREEN}"/><text x="100" y="59" fill="{MUTED}">on</text>"#);
    for (m, (label, get, money)) in metrics.iter().enumerate() {
        let y0 = 90.0 + m as f64 * 150.0;
        let _ = write!(s, r#"<text x="24" y="{y0}" fill="{INK}">{label}</text>"#);
        let max = rows.iter().map(|r| get(&r.1).max(get(&r.2))).fold(1e-9, f64::max);
        for (k, (inc, off, on)) in rows.iter().enumerate() {
            let x = 24.0 + k as f64 * 232.0;
            let base = y0 + 110.0;
            for (b, (val, col)) in [(get(off), RED), (get(on), GREEN)].iter().enumerate() {
                let bh = (val / max * 80.0).max(1.0);
                let bx = x + b as f64 * 56.0;
                let _ = write!(s, r#"<rect x="{bx}" y="{:.1}" width="48" height="{bh:.1}" fill="{col}"/>"#, base - bh);
                let txt = if *money { fmt_money(*val) } else { format!("{val:.0}") };
                let _ = write!(s, r#"<text x="{bx}" y="{:.1}" fill="{MUTED}" font-size="11">{txt}</text>"#, base - bh - 6.0);
            }
            let _ = write!(s, r#"<text x="{x}" y="{:.1}" fill="{MUTED}" font-size="11">{}</text>"#, base + 16.0, inc.id());
        }
    }
    s.push_str("</svg>");
    s
}

pub fn fmt_money(v: f64) -> String {
    let a = v.abs();
    let sign = if v < 0.0 { "-" } else { "" };
    if a >= 1e6 {
        format!("{sign}${:.2}M", a / 1e6)
    } else if a >= 1e3 {
        format!("{sign}${:.1}k", a / 1e3)
    } else {
        format!("{sign}${a:.0}")
    }
}

/// Markdown table for the README.
pub fn markdown_table(rows: &[(Incident, Summary, Summary)]) -> String {
    let mut s = String::from("| Incident | Bad debt (off / on) | Attacker profit (off / on) | False liquidations (off / on) | Vault drawdown (off / on) | Peak state | Min max-leverage |\n|---|---|---|---|---|---|---|\n");
    for (inc, off, on) in rows {
        let _ = writeln!(
            s,
            "| {} | {} / {} | {} / {} | {} / {} | {} / {} | {} | {:.1}x |",
            inc.title(),
            fmt_money(off.bad_debt),
            fmt_money(on.bad_debt),
            fmt_money(off.attacker_profit),
            fmt_money(on.attacker_profit),
            off.false_liquidations,
            on.false_liquidations,
            fmt_money(off.vault_drawdown),
            fmt_money(on.vault_drawdown),
            on.peak_state,
            on.min_max_leverage
        );
    }
    s
}
