//! `canary-sim`: run every incident replay with Canary Markets on and off and
//! write JSON (for the Replay Lab), SVG charts and a markdown summary.
//!
//! Usage: `cargo run -p canary-sim --release -- [out_dir]`
//! Default out_dir is `app/public/replays`.

mod engine;
mod incidents;
mod report;
mod rng;

use std::fs;
use std::path::PathBuf;

use engine::{Sim, SimConfig};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let out = PathBuf::from(std::env::args().nth(1).unwrap_or_else(|| "app/public/replays".into()));
    let charts = PathBuf::from("docs/charts");
    fs::create_dir_all(&out)?;
    fs::create_dir_all(&charts)?;
    let mut rows = Vec::new();
    let mut index = Vec::new();
    for inc in incidents::ALL {
        let on = Sim::new(SimConfig::new(inc, true)).run();
        let off = Sim::new(SimConfig::new(inc, false)).run();
        let replay = report::Replay {
            id: inc.id(),
            title: inc.title(),
            summary: inc.summary(),
            incident_start: incidents::START,
            on: &on,
            off: &off,
        };
        fs::write(out.join(format!("{}.json", inc.id())), serde_json::to_string(&compact(serde_json::to_value(&replay)?))?)?;
        fs::write(charts.join(format!("{}.svg", inc.id())), report::incident_chart(inc, &on))?;
        println!(
            "{:<12} off: bad debt {:>10} attacker {:>10} false liqs {:>4} drawdown {:>10} | on: bad debt {:>10} attacker {:>10} false liqs {:>4} drawdown {:>10} peak {}",
            inc.id(),
            report::fmt_money(off.summary.bad_debt),
            report::fmt_money(off.summary.attacker_profit),
            off.summary.false_liquidations,
            report::fmt_money(off.summary.vault_drawdown),
            report::fmt_money(on.summary.bad_debt),
            report::fmt_money(on.summary.attacker_profit),
            on.summary.false_liquidations,
            report::fmt_money(on.summary.vault_drawdown),
            on.summary.peak_state,
        );
        index.push(serde_json::json!({"id": inc.id(), "title": inc.title(), "summary": inc.summary()}));
        rows.push((inc, off.summary, on.summary));
    }
    fs::write(out.join("index.json"), serde_json::to_string_pretty(&index)?)?;
    fs::write(charts.join("comparison.svg"), report::comparison_chart(&rows))?;
    fs::write(charts.join("results.md"), report::markdown_table(&rows))?;
    println!("\n{}", report::markdown_table(&rows));
    Ok(())
}

/// Round every float to 6 significant digits. The app never shows more, and
/// it roughly halves the JSON the browser has to download and parse.
fn compact(v: serde_json::Value) -> serde_json::Value {
    use serde_json::Value;
    match v {
        Value::Number(n) if n.is_f64() => {
            let x = n.as_f64().unwrap_or(0.0);
            if x == 0.0 || !x.is_finite() {
                return Value::from(x);
            }
            let digits = 5 - x.abs().log10().floor() as i32;
            let r = if digits > 0 {
                let m = 10f64.powi(digits.min(12));
                (x * m).round() / m
            } else {
                let m = 10f64.powi(-digits);
                (x / m).round() * m
            };
            Value::from(r)
        }
        Value::Array(a) => Value::Array(a.into_iter().map(compact).collect()),
        Value::Object(o) => Value::Object(o.into_iter().map(|(k, v)| (k, compact(v))).collect()),
        other => other,
    }
}

