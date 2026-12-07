// Embeds the circuit's verifying key at build time, as Sunspot's verifier-bin does.
use gnark_verifier_solana::generate_key_file;

fn main() {
    let vk = "../risk_score/keys/risk_score.vk";
    println!("cargo:rerun-if-changed={vk}");
    if let Err(e) = generate_key_file(vk, "src/generated_vk.rs") {
        panic!("could not read the verifying key {vk}: {e}");
    }
}
