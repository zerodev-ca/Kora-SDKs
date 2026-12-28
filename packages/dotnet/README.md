# Kora .NET SDK

Official .NET SDK for Kora licensing.

```bash
dotnet add package ZeroDev.Kora
```

```csharp
using Kora;

using var kora = new KoraClient(
    url: "https://licensing.example.com",
    product: "my-product",
    publicKey: "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----");

var result = await kora.ValidateAsync("LICENSE-KEY");
if (result.Valid)
{
    // allowed
}
```

## HTTPS is required

`url` must use `https`. The client throws at construction for any other scheme. Plain `http`
is allowed only for the local-development hosts `localhost`, `127.0.0.1` and `[::1]`.

## publicKey is required for Validate / Activate / Deactivate

Kora signs validation responses. `ValidateAsync`, `ActivateAsync` and `DeactivateAsync` verify
that signature, the request nonce and the bound device, so a response that is unsigned, malformed
or missing the signed fields can never be read as valid. Because signing is live, these calls
throw when no `publicKey` is configured instead of trusting an unsigned response. Definitive
`4xx` answers (for example an invalid license) are still returned as data so you can read
`result.Valid == false`; only the signed payload is ever trusted. `Offline()` likewise requires
`publicKey`.

## Updating

`UpdateAsync` downloads the latest build, verifies its checksum, and swaps it into place
atomically. The download is written to a temp path beside the target, verified, then renamed over
the target; on any failure the temp is removed and the existing file is left intact.

```csharp
var info = await kora.LatestAsync();                   // version metadata for the configured product
var result = await kora.UpdateAsync("./bin/plugin.dll", current: "3.3.0");
if (result["updated"]!.GetValue<bool>())
{
    Console.WriteLine($"updated to {result["version"]!.GetValue<string>()}");
}
```

The server exposes `GET /api/v1/downloads/latest?product_name=<name>` returning:

```json
{
  "version": "3.4.0",
  "download": "https://downloads.example.com/plugin-3.4.0.dll",
  "sha256": "<64 hex>",
  "md5": "<32 hex>",
  "size": 182344,
  "notes": "optional changelog"
}
```

`download` must be https (localhost excepted). `sha256` is preferred; `md5` is a fallback. At
least one checksum must be present or the update is refused.
