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
    let key = std::fs::read_to_string(key_path).map_err(|_| "cannot read key file")?;
    let key = key.trim();
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("key file must contain one hex secret key".into());
    }
    let mut input = String::new();
    std::io::stdin()
        .take(100_000)
        .read_to_string(&mut input)
        .map_err(|_| "cannot read writer request")?;
    let mut request: serde_json::Value =
        serde_json::from_str(&input).map_err(|_| "invalid writer request JSON")?;
    request["secret_hex"] = key.into();
    let request: catecash_token_writer::SpendRequest =
        serde_json::from_value(request).map_err(|_| "invalid writer request fields")?;
    let signed = catecash_token_writer::build_send(request)?;
    println!(
        "{}",
        serde_json::to_string(&signed).map_err(|_| "serialization failed")?
    );
    Ok(())
}
