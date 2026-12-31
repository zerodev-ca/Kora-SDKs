mod device;

use std::fmt;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use md5::Md5;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn encode(value: &str) -> String {
    value.bytes().map(|byte| if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") }).collect()
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().map(|value| value.to_os_string()).unwrap_or_default();
    name.push(suffix);
    path.with_file_name(name)
}

fn secure(url: &str) -> Result<(), Error> {
    let trimmed = url.trim();
    let scheme_end = match trimmed.find("://") {
        Some(index) => index,
        None => return Err(Error::Config(format!("Kora url must use https: {url}"))),
    };
    let scheme = trimmed[..scheme_end].to_ascii_lowercase();
    if scheme == "https" {
        return Ok(());
    }
    if scheme == "http" {
        let rest = &trimmed[scheme_end + 3..];
        let host = match rest.strip_prefix('[') {
            Some(after) => match after.find(']') {
                Some(end) => &rest[..end + 2],
                None => rest,
            },
            None => rest.split(['/', ':', '?', '#']).next().unwrap_or(""),
        };
        if host == "localhost" || host == "127.0.0.1" || host == "[::1]" {
            return Ok(());
        }
    }
    Err(Error::Config(format!("Kora url must use https (http is allowed only for localhost): {url}")))
}

#[derive(Debug)]
pub enum Error {
    Http(String),
    Status(u16, String),
    Signature,
    Offline(String),
    Device(String),
    Nonce,
    Relayed,
    Json(String),
    Config(String),
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Http(message) => write!(formatter, "Request to Kora failed: {message}"),
            Error::Status(status, message) => write!(formatter, "{message} ({status})"),
            Error::Signature => write!(formatter, "Response signature verification failed"),
            Error::Offline(message) => write!(formatter, "{message}"),
            Error::Device(message) => write!(formatter, "{message}"),
            Error::Nonce => write!(formatter, "Response does not match this request. Kora may need an update"),
            Error::Relayed => write!(formatter, "Response was made for another device"),
            Error::Json(message) => write!(formatter, "Kora sent an unexpected answer: {message}"),
            Error::Config(message) => write!(formatter, "{message}"),
        }
    }
}

impl std::error::Error for Error {}

#[derive(Debug, Deserialize)]
pub struct Validation {
    pub valid: bool,
    pub code: String,
    pub message: String,
    pub license: Option<Value>,
    pub timestamp: i64,
}

impl Validation {
    pub fn has(&self, addon: &str) -> bool {
        matches!(&self.license, Some(license) if has(license, addon))
    }
}

pub fn has(license: &Value, addon: &str) -> bool {
    match license["addon_codes"].as_array() {
        Some(codes) => codes.iter().any(|code| code == addon),
        None => matches!(license["addons"].as_array(), Some(addons) if addons.iter().any(|entry| entry["code"] == addon)),
    }
}

#[derive(Debug, Deserialize)]
pub struct Deactivation {
    pub success: bool,
    pub code: String,
    pub message: String,
    pub removed: i64,
    pub timestamp: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateInfo {
    pub version: String,
    pub download: String,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub md5: Option<String>,
    #[serde(default)]
    pub size: Option<i64>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug)]
pub struct UpdateResult {
    pub updated: bool,
    pub version: String,
    pub path: PathBuf,
}

pub struct Client {
    base: String,
    api_key: Option<String>,
    product: Option<String>,
    public_key: Option<String>,
    device: bool,
    folder: PathBuf,
    agent: ureq::Agent,
}

pub struct Reply {
    pub status: u16,
    pub text: String,
    pub signature: Option<String>,
}

impl Client {
    pub fn new(url: &str) -> Self {
        let trimmed = url.trim_end_matches('/');
        Client {
            base: match trimmed.strip_suffix("/api/v1") {
                Some(base) => base.to_string(),
                None => trimmed.to_string(),
            },
            api_key: None,
            product: None,
            public_key: None,
            device: false,
            folder: PathBuf::new(),
            agent: ureq::AgentBuilder::new().timeout(Duration::from_secs(15)).build(),
        }
    }

    pub fn api_key(mut self, key: impl Into<String>) -> Self {
        self.api_key = Some(key.into());
        self
    }

    pub fn product(mut self, product: impl Into<String>) -> Self {
        self.product = Some(product.into());
        self
    }

    pub fn public_key(mut self, key: impl Into<String>) -> Self {
        self.public_key = Some(key.into());
        self
    }

    pub fn device(mut self, device: bool) -> Self {
        self.device = device;
        self
    }

    pub fn folder(mut self, folder: impl Into<PathBuf>) -> Self {
        self.folder = folder.into();
        self
    }

    pub fn device_id(&self) -> Result<String, Error> {
        device::id(&self.folder)
    }

    fn resource(&self, path: &'static str, rows: &'static str, single: &'static str) -> Resource<'_> {
        Resource { client: self, path, rows, single }
    }

    pub fn licenses(&self) -> Resource<'_> {
        self.resource("licenses", "licenses", "license")
    }

    pub fn products(&self) -> Resource<'_> {
        self.resource("products", "products", "product")
    }

    pub fn customers(&self) -> Resource<'_> {
        self.resource("customers", "customers", "customer")
    }

    pub fn addons(&self) -> Resource<'_> {
        self.resource("addons", "addons", "addon")
    }

    pub fn policies(&self) -> Resource<'_> {
        self.resource("policies", "policies", "policy")
    }

    pub fn rules(&self) -> Rules<'_> {
        Rules(self.resource("rules", "rules", "rule"))
    }

    pub fn whitelists(&self) -> Whitelists<'_> {
        Whitelists(self.resource("whitelists/groups", "groups", "group"))
    }

    pub fn validations(&self) -> Resource<'_> {
        self.resource("validations", "validations", "validation")
    }

    pub fn statuses(&self) -> Resource<'_> {
        self.resource("statuses", "statuses", "status")
    }

    pub fn fields(&self) -> Result<Value, Error> {
        let mut data = self.call("GET", "/fields", &[], None)?;
        if let Value::Object(map) = &mut data {
            map.remove("success");
        }
        Ok(data)
    }

    fn page(&self, path: &str, query: &[(&str, &str)], rows: &str) -> Result<(i64, Vec<Value>), Error> {
        let data = self.call("GET", path, query, None)?;
        let list = data[rows].as_array().cloned().ok_or_else(|| Error::Json(format!("missing {rows}")))?;
        let total = data["total"].as_i64().ok_or_else(|| Error::Json("missing total".to_string()))?;
        Ok((total, list))
    }

    pub fn send(&self, method: &str, path: &str, query: &[(&str, &str)], body: Option<Value>) -> Result<Reply, Error> {
        secure(&self.base)?;
        let mut request = self.agent.request(method, &format!("{}/api/v1{}", self.base, path)).set("Accept", "application/json");
        if let Some(key) = &self.api_key {
            request = request.set("Authorization", &format!("Bearer {key}"));
        }
        for (name, value) in query {
            request = request.query(name, value);
        }
        let result = match body {
            Some(value) => request.send_json(value),
            None => request.call(),
        };
        let response = match result {
            Ok(response) => response,
            Err(ureq::Error::Status(_, response)) => response,
            Err(error) => return Err(Error::Http(error.to_string())),
        };
        let status = response.status();
        let signature = response.header("x-kora-signature").map(str::to_string);
        let text = response.into_string().map_err(|error| Error::Http(error.to_string()))?;
        Ok(Reply { status, text, signature })
    }

    fn fail(reply: &Reply) -> Error {
        let message = serde_json::from_str::<Value>(&reply.text).ok().and_then(|value| value.get("error").and_then(Value::as_str).map(str::to_string));
        match message {
            Some(text) => Error::Status(reply.status, text),
            None => Error::Status(reply.status, format!("Kora answered with status {}", reply.status)),
        }
    }

    pub fn call(&self, method: &str, path: &str, query: &[(&str, &str)], body: Option<Value>) -> Result<Value, Error> {
        let reply = self.send(method, path, query, body)?;
        if reply.status >= 400 {
            return Err(Self::fail(&reply));
        }
        if reply.text.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&reply.text).map_err(|error| Error::Json(error.to_string()))
    }

    fn key(&self) -> Result<VerifyingKey, Error> {
        let pem = match &self.public_key {
            Some(key) => key,
            None => return Err(Error::Offline("A public key is required".to_string())),
        };
        let body: String = pem.lines().filter(|line| !line.starts_with("-----")).map(str::trim).collect();
        let der = STANDARD.decode(body).map_err(|_| Error::Signature)?;
        if der.len() < 32 {
            return Err(Error::Signature);
        }
        let raw: [u8; 32] = der[der.len() - 32..].try_into().map_err(|_| Error::Signature)?;
        VerifyingKey::from_bytes(&raw).map_err(|_| Error::Signature)
    }

    fn verify(&self, message: &[u8], signature: &[u8]) -> Result<(), Error> {
        let signature = Signature::from_slice(signature).map_err(|_| Error::Signature)?;
        self.key()?.verify(message, &signature).map_err(|_| Error::Signature)
    }

    fn check<T: DeserializeOwned>(&self, path: &str, mut body: Map<String, Value>) -> Result<T, Error> {
        if self.public_key.is_none() {
            return Err(Error::Config("A public key is required to verify Kora responses".to_string()));
        }
        let nonce = device::random()?;
        body.insert("nonce".to_string(), json!(nonce));
        if self.device && !body.contains_key("hwid") {
            body.insert("hwid".to_string(), json!(self.device_id()?));
        }
        let hwid = body.get("hwid").cloned();
        let reply = self.send("POST", path, &[], Some(Value::Object(body)))?;
        if reply.status == 429 || reply.status >= 500 {
            return Err(Self::fail(&reply));
        }
        if self.public_key.is_some() {
            let signature = reply.signature.as_deref().ok_or(Error::Signature)?;
            self.verify(reply.text.as_bytes(), &STANDARD.decode(signature).map_err(|_| Error::Signature)?)?;
            let answer: Value = serde_json::from_str(&reply.text).map_err(|error| Error::Json(error.to_string()))?;
            if answer["nonce"] != nonce {
                return Err(Error::Nonce);
            }
            if !answer["hwid"].is_null() && hwid.as_ref() != Some(&answer["hwid"]) {
                return Err(Error::Relayed);
            }
        }
        serde_json::from_str(&reply.text).map_err(|error| Error::Json(error.to_string()))
    }

    fn body(&self, key: &str, fields: &[(&str, &str)], product: bool) -> Map<String, Value> {
        let mut body: Map<String, Value> = fields.iter().map(|(name, value)| (name.to_string(), json!(value))).collect();
        body.insert("license_key".to_string(), json!(key));
        if let (true, Some(name), false) = (product, &self.product, body.contains_key("product_name")) {
            body.insert("product_name".to_string(), json!(name));
        }
        body
    }

    pub fn validate(&self, key: &str, fields: &[(&str, &str)]) -> Result<Validation, Error> {
        self.check("/licenses/validate", self.body(key, fields, true))
    }

    pub fn activate(&self, key: &str, fields: &[(&str, &str)]) -> Result<Validation, Error> {
        self.check("/licenses/activate", self.body(key, fields, true))
    }

    pub fn deactivate(&self, key: &str, fields: &[(&str, &str)]) -> Result<Deactivation, Error> {
        self.check("/licenses/deactivate", self.body(key, fields, false))
    }

    pub fn file(&self, id: &str) -> Result<String, Error> {
        let reply = self.send("GET", &format!("/licenses/{}/file", encode(id)), &[], None)?;
        if reply.status >= 400 {
            return Err(Self::fail(&reply));
        }
        Ok(reply.text.trim().to_string())
    }

    fn date(license: &Value, field: &str) -> Result<Option<DateTime<Utc>>, Error> {
        match license.get(field).and_then(Value::as_str) {
            Some(text) => DateTime::parse_from_rfc3339(text).map(|date| Some(date.with_timezone(&Utc))).map_err(|error| Error::Offline(error.to_string())),
            None => Ok(None),
        }
    }

    pub fn offline(&self, file: &str) -> Result<Value, Error> {
        let parts: Vec<&str> = file.trim().split('.').collect();
        if parts.len() != 2 {
            return Err(Error::Offline("Offline license file is malformed".to_string()));
        }
        let payload = URL_SAFE_NO_PAD.decode(parts[0]).map_err(|_| Error::Offline("Offline license file is malformed".to_string()))?;
        let signature = URL_SAFE_NO_PAD.decode(parts[1]).map_err(|_| Error::Offline("Offline license file is malformed".to_string()))?;
        self.verify(&payload, &signature)?;
        let license: Value = serde_json::from_slice(&payload).map_err(|error| Error::Json(error.to_string()))?;
        let now = Utc::now();
        if !matches!(Self::date(&license, "refresh_after")?, Some(date) if date >= now) {
            return Err(Error::Offline("Offline license needs a refresh".to_string()));
        }
        if matches!(Self::date(&license, "expires_at")?, Some(date) if date < now) {
            return Err(Error::Offline("Offline license expired".to_string()));
        }
        Ok(license)
    }

    pub fn forward(&self, id: &str, data: Value) -> Result<Value, Error> {
        let reply = self.send("POST", &format!("/forward/{}", encode(id)), &[], Some(data))?;
        if self.public_key.is_some() {
            if let Some(signature) = reply.signature.as_deref() {
                self.verify(reply.text.as_bytes(), &STANDARD.decode(signature).map_err(|_| Error::Signature)?)?;
            }
        }
        if reply.status >= 400 {
            let message = serde_json::from_str::<Value>(&reply.text).ok().and_then(|value| value.get("message").and_then(Value::as_str).map(str::to_string));
            return Err(match message {
                Some(text) => Error::Status(reply.status, text),
                None => Self::fail(&reply),
            });
        }
        serde_json::from_str(&reply.text).map_err(|error| Error::Json(error.to_string()))
    }

    pub fn latest(&self, product: Option<&str>, channel: Option<&str>) -> Result<UpdateInfo, Error> {
        let name = product.map(str::to_string).or_else(|| self.product.clone());
        let mut query: Vec<(&str, &str)> = Vec::new();
        if let Some(value) = &name {
            query.push(("product_name", value.as_str()));
        }
        if let Some(value) = channel {
            query.push(("channel", value));
        }
        serde_json::from_value(self.call("GET", "/downloads/latest", &query, None)?).map_err(|error| Error::Json(error.to_string()))
    }

    pub fn update(&self, path: &Path, current: Option<&str>, info: Option<UpdateInfo>, channel: Option<&str>) -> Result<UpdateResult, Error> {
        let meta = match info {
            Some(value) => value,
            None => self.latest(None, channel)?,
        };
        if matches!(current, Some(version) if version == meta.version) {
            return Ok(UpdateResult { updated: false, version: meta.version, path: path.to_path_buf() });
        }
        secure(&meta.download)?;
        let (algorithm, expected) = match (&meta.sha256, &meta.md5) {
            (Some(sum), _) if !sum.is_empty() => ("sha256", sum.clone()),
            (_, Some(sum)) if !sum.is_empty() => ("md5", sum.clone()),
            _ => return Err(Error::Config("Update metadata has no checksum to verify".to_string())),
        };
        let response = match self.agent.get(&meta.download).call() {
            Ok(response) => response,
            Err(ureq::Error::Status(status, _)) => return Err(Error::Status(status, format!("Downloading the update failed with status {status}"))),
            Err(error) => return Err(Error::Http(error.to_string())),
        };
        let mut bytes = Vec::new();
        response.into_reader().read_to_end(&mut bytes).map_err(|error| Error::Http(error.to_string()))?;
        let actual = if algorithm == "sha256" { hex(&Sha256::digest(&bytes)) } else { hex(&Md5::digest(&bytes)) };
        if !actual.eq_ignore_ascii_case(&expected) {
            return Err(Error::Config(format!("Update {algorithm} checksum did not match")));
        }
        let temp = with_suffix(path, ".kora-new");
        let backup = with_suffix(path, ".kora-old");
        fs::write(&temp, &bytes).map_err(|error| Error::Http(error.to_string()))?;
        let had = path.exists();
        if had {
            if let Err(error) = fs::metadata(path).and_then(|existing| fs::set_permissions(&temp, existing.permissions())) {
                let _ = fs::remove_file(&temp);
                return Err(Error::Http(error.to_string()));
            }
            if let Err(error) = fs::rename(path, &backup) {
                let _ = fs::remove_file(&temp);
                return Err(Error::Http(error.to_string()));
            }
        }
        if let Err(error) = fs::rename(&temp, path) {
            let _ = fs::remove_file(&temp);
            if had {
                let _ = fs::rename(&backup, path);
            }
            return Err(Error::Http(error.to_string()));
        }
        if had {
            let _ = fs::remove_file(&backup);
        }
        Ok(UpdateResult { updated: true, version: meta.version, path: path.to_path_buf() })
    }

    pub fn merge(&self, customer: &str, duplicate: &str) -> Result<Value, Error> {
        let data = self.call("POST", &format!("/customers/{}/merge", encode(customer)), &[], Some(json!({ "customer_id": duplicate })))?;
        Ok(data["customer"].clone())
    }
}

pub struct Resource<'a> {
    client: &'a Client,
    path: &'static str,
    rows: &'static str,
    single: &'static str,
}

impl Resource<'_> {
    pub fn list(&self, query: &[(&str, &str)]) -> Result<(i64, Vec<Value>), Error> {
        self.client.page(&format!("/{}", self.path), query, self.rows)
    }

    pub fn get(&self, id: &str) -> Result<Value, Error> {
        self.client.call("GET", &format!("/{}/{}", self.path, encode(id)), &[], None)
    }

    pub fn create(&self, fields: Value) -> Result<Value, Error> {
        Ok(self.client.call("POST", &format!("/{}", self.path), &[], Some(fields))?[self.single].clone())
    }

    pub fn update(&self, id: &str, fields: Value) -> Result<Value, Error> {
        Ok(self.client.call("PATCH", &format!("/{}/{}", self.path, encode(id)), &[], Some(fields))?[self.single].clone())
    }

    pub fn delete(&self, id: &str, force: bool) -> Result<(), Error> {
        let query: &[(&str, &str)] = if force { &[("force", "true")] } else { &[] };
        self.client.call("DELETE", &format!("/{}/{}", self.path, encode(id)), query, None).map(|_| ())
    }
}

pub struct Rules<'a>(pub Resource<'a>);

impl Rules<'_> {
    pub fn exclude(&self, kind: &str) -> Result<Value, Error> {
        self.0.client.call("POST", "/rules/me", &[], Some(json!({ "type": kind })))
    }
}

pub struct Whitelists<'a>(pub Resource<'a>);

impl Whitelists<'_> {
    pub fn entries(&self, license: &str) -> Result<(i64, Vec<Value>), Error> {
        self.0.client.page("/licenses/whitelists", &[("license_id", license)], "whitelists")
    }

    pub fn add(&self, license: &str, group: &str, value: &str) -> Result<Value, Error> {
        Ok(self.0.client.call("POST", "/licenses/whitelists", &[], Some(json!({ "license_id": license, "group": group, "value": value })))?["entry"].clone())
    }

    pub fn remove(&self, entry: &str) -> Result<(), Error> {
        self.0.client.call("DELETE", &format!("/licenses/whitelists/{}", encode(entry)), &[], None).map(|_| ())
    }

    pub fn reset(&self, license: &str, group: Option<&str>) -> Result<(), Error> {
        let body = match group {
            Some(name) => json!({ "license_id": license, "group": name }),
            None => json!({ "license_id": license }),
        };
        self.0.client.call("POST", "/licenses/whitelists/reset", &[], Some(body)).map(|_| ())
    }

    pub fn attach(&self, product: &str, group: &str) -> Result<Value, Error> {
        Ok(self.0.client.call("POST", "/whitelists/attach", &[], Some(json!({ "product_id": product, "group": group })))?["product"].clone())
    }

    pub fn detach(&self, product: &str, group: &str) -> Result<Value, Error> {
        Ok(self.0.client.call("POST", "/whitelists/detach", &[], Some(json!({ "product_id": product, "group": group })))?["product"].clone())
    }
}
