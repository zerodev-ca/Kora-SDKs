# Kora Go SDK

Official Go SDK for Kora licensing.

```bash
go get github.com/zerodev-ca/Kora-SDKs/packages/go/v3
```

```go
kora := kora.New(kora.Options{
    URL:       "https://licensing.example.com",
    Product:   "my-product",
    PublicKey: "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----",
})

result, err := kora.Validate(ctx, "LICENSE-KEY", nil)
if err == nil && result.Valid {
    // allowed
}
```

## HTTPS is required

`Options.URL` must use `https`. The client returns an error on the first request for any other
scheme. Plain `http` is allowed only for the local-development hosts `localhost`, `127.0.0.1`
and `::1`.

## PublicKey is required for Validate / Activate / Deactivate

Kora signs validation responses. `Validate`, `Activate` and `Deactivate` verify that signature,
the request nonce and the bound device, so a response that is unsigned, malformed or missing the
signed fields can never be read as valid. Because signing is live, these calls return an error
when no `PublicKey` is configured instead of trusting an unsigned response. Definitive `4xx`
answers (for example an invalid license) are still returned as data so you can read
`result.Valid == false`; only the signed payload is ever trusted. `Offline()` likewise requires
`PublicKey`.

## Updating

`Update` downloads the latest build, verifies its checksum, and swaps it into place atomically.
The download is written to a temp path beside the target, verified, then renamed over the target;
on any failure the temp is removed and the existing file is left intact.

```go
info, err := kora.Latest(ctx, "")                     // version metadata for the configured product
result, err := kora.Update(ctx, "./bin/plugin", "3.3.0", nil)
if err == nil && result.Updated {
    log.Printf("updated to %s", result.Version)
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
