# zerodev-kora (Rust)

Official Rust SDK for Kora licensing.

```toml
[dependencies]
zerodev-kora = "3"
```

```rust
use kora::Client;

let kora = Client::new("https://licensing.example.com")
    .product("my-product")
    .public_key("-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----");

let result = kora.validate("LICENSE-KEY", &[])?;
if result.valid {
    // allowed
}
```

## HTTPS is required

The base url must use `https`. The client returns an error on the first request for any other
scheme. Plain `http` is allowed only for the local-development hosts `localhost`, `127.0.0.1`
and `[::1]`.

## A public key is required for validate / activate / deactivate

Kora signs validation responses. `validate`, `activate` and `deactivate` verify that signature,
the request nonce and the bound device, so a response that is unsigned, malformed or missing the
signed fields can never be read as valid. Because signing is live, these calls return an error
when no `public_key` is configured instead of trusting an unsigned response. Definitive `4xx`
answers (for example an invalid license) are still returned as data so you can read
`result.valid == false`; only the signed payload is ever trusted. `offline()` likewise requires
a public key.

## Updating

`update` downloads the latest build, verifies its checksum, and swaps it into place atomically.
The download is written to a temp path beside the target, verified, then renamed over the target;
on any failure the temp is removed and the existing file is left intact.

```rust
use std::path::Path;

let info = kora.latest(None)?;                         // version metadata for the configured product
let result = kora.update(Path::new("./bin/plugin"), Some("3.3.0"), None)?;
if result.updated {
    println!("updated to {}", result.version);
}
```

The server exposes `GET /api/v1/downloads/latest?product_name=<name>` returning:

```json
{
  "version": "3.4.0",
  "download": "https://downloads.example.com/plugin-3.4.0",
  "sha256": "<64 hex>",
  "md5": "<32 hex>",
  "size": 182344,
  "notes": "optional changelog"
}
```

`download` must be https (localhost excepted). `sha256` is preferred; `md5` is a fallback. At
least one checksum must be present or the update is refused.
