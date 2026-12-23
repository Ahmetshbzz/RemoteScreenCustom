use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub const LIFETIME: u64 = 30 * 24 * 60 * 60;
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(u64::MAX, |d| d.as_secs())
}

// Store only a verifier of a random 256-bit cookie. Bind it to the login
// credentials and origin so rotating either invalidates remembered devices.
pub fn verifier(app: &super::Config, token: &str) -> [u8; 32] {
    Sha256::new()
        .chain_update(app.hash)
        .chain_update(app.origin.as_bytes())
        .chain_update(token.as_bytes())
        .finalize()
        .into()
}
pub fn save(path: &Path, key: &[u8; 32], expires: u64) -> std::io::Result<()> {
    let tmp = path.with_extension(format!("{}.secret", rand::random::<u64>()));
    let mut f = OpenOptions::new()
        .mode(0o600)
        .create_new(true)
        .write(true)
        .open(&tmp)?;
    let result = (|| {
        f.write_all(&expires.to_be_bytes())?;
        f.write_all(key)?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
pub fn clear(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        r => r,
    }
}
pub fn load(path: &Path) -> Option<([u8; 32], u64)> {
    let m = fs::symlink_metadata(path).ok()?;
    if !m.is_file() || m.permissions().mode() & 0o077 != 0 || m.len() != 40 {
        return None;
    }
    let bytes: [u8; 40] = fs::read(path).ok()?.try_into().ok()?;
    let expires = u64::from_be_bytes(bytes[..8].try_into().ok()?);
    let time = now();
    if expires <= time || expires - time > LIFETIME {
        return None;
    }
    Some((bytes[8..].try_into().ok()?, expires))
}
