use std::io::Read;

fn main() {
    if let Err(error) = run() {
        eprintln!("token writer: {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let key_path = std::env::args()
        .nth(1)
        .ok_or("usage: catecash-token-writer KEY_FILE")?;
    let metadata = std::fs::metadata(&key_path).map_err(|_| "cannot read key file")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err("key file must be owner-only (chmod 600)".into());
        }
    }
    let key_file = std::fs::read_to_string(key_path).map_err(|_| "cannot read key file")?;
    let mut input = String::new();
    std::io::stdin()
        .take(100_000)
        .read_to_string(&mut input)
        .map_err(|_| "cannot read writer request")?;
    let mut request: serde_json::Value =
        serde_json::from_str(&input).map_err(|_| "invalid writer request JSON")?;
    let network = request["network"].as_str().ok_or("network is required")?;
    let secret_hex = if key_file.trim_start().starts_with('{') {
        let wallet: serde_json::Value =
            serde_json::from_str(&key_file).map_err(|_| "invalid miner key JSON")?;
        let (label, prefix) = match network {
            "devnet" => ("CatecashDevnet", 0xf0),
            "testnet" => ("CatecashTestnet", 0xd3),
            "mainnet" => ("CatecashMainnet", 0xd2),
            _ => return Err("unknown Catecash network".into()),
        };
        if wallet["network"].as_str() != Some(label) {
            return Err("miner key is for a different network".into());
        }
        let wif = wallet["private_key_wif"]
            .as_str()
            .ok_or("missing miner WIF")?;
        let bytes = bs58::decode(wif)
            .with_check(None)
            .into_vec()
            .map_err(|_| "invalid miner WIF checksum")?;
        if bytes.len() != 34 || bytes[0] != prefix || bytes[33] != 1 {
            return Err("invalid compressed Catecash miner WIF".into());
        }
        hex::encode(&bytes[1..33])
    } else {
        key_file.trim().to_owned()
    };
    if secret_hex.len() != 64 || !secret_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("key file must contain hex key or miner key JSON".into());
    }
    request["secret_hex"] = secret_hex.into();
    let request: catecash_token_writer::SpendRequest =
        serde_json::from_value(request).map_err(|_| "invalid writer request fields")?;
    let signed = catecash_token_writer::build_send(request)?;
    println!(
        "{}",
        serde_json::to_string(&signed).map_err(|_| "serialization failed")?
    );
    Ok(())
}
