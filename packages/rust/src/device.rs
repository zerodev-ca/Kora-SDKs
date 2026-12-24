use std::fs;
use std::path::Path;
use std::process::Command;

use sha2::{Digest, Sha256};

use crate::Error;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn valid(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn output(command: &str, args: &[&str]) -> String {
    match Command::new(command).args(args).output() {
        Ok(result) => String::from_utf8_lossy(&result.stdout).into_owned(),
        Err(_) => String::new(),
    }
}

fn linux() -> Option<String> {
    if ["/.dockerenv", "/run/.containerenv"].iter().any(|path| Path::new(path).exists()) {
        return None;
    }
    ["/etc/machine-id", "/var/lib/dbus/machine-id"]
        .iter()
        .filter_map(|path| fs::read_to_string(path).ok())
        .map(|text| text.trim().to_string())
        .find(|text| valid(text))
}

fn machine() -> Option<String> {
    match std::env::consts::OS {
        "macos" => output("/usr/sbin/ioreg", &["-rd1", "-c", "IOPlatformExpertDevice"])
            .lines()
            .find(|line| line.contains("\"IOPlatformUUID\""))
            .and_then(|line| line.split('"').nth(3).map(str::to_string)),
        "windows" => output("reg", &["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"])
            .lines()
            .find(|line| line.contains("MachineGuid"))
            .and_then(|line| line.split_whitespace().nth(2).map(str::to_string)),
        _ => linux(),
    }
}

pub fn random() -> Result<String, Error> {
    let mut raw = [0u8; 16];
    getrandom::getrandom(&mut raw).map_err(|error| Error::Device(error.to_string()))?;
    Ok(hex(&raw))
}

fn saved(folder: &Path) -> Result<String, Error> {
    let path = folder.join(".kora-device");
    if let Ok(text) = fs::read_to_string(&path) {
        if valid(text.trim()) {
            return Ok(text.trim().to_string());
        }
    }
    let id = random()?;
    fs::write(&path, &id).map_err(|_| Error::Device(format!("This machine has no ID and {} could not be saved", path.display())))?;
    Ok(id)
}

pub fn id(folder: &Path) -> Result<String, Error> {
    match machine() {
        Some(text) => Ok(hex(&Sha256::digest(format!("kora:{text}")))[..32].to_string()),
        None => saved(folder),
    }
}
