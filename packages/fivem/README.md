# Kora FiveM SDK

Official FiveM (server-side) SDK for Kora licensing. Name the resource folder `kora-fivem`, start it with `ensure kora-fivem` and call it through exports.

```lua
local config = {
    url = "https://licensing.example.com",
    product = "my-product",
    publicKey = "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----",
    device = true,
}

exports["kora-fivem"]:validate(config, "LICENSE-KEY", function(valid, data)
    if valid then
        -- allowed
    end
end)
```

## HTTPS is required

`config.url` must use `https`. Any request fails with an error for any other scheme. Plain
`http` is allowed only for the local-development hosts `localhost`, `127.0.0.1` and `::1`.

## publicKey is required for validate / activate / deactivate

Kora signs validation responses. `validate`, `activate` and `deactivate` verify that signature,
the request nonce and the bound device, so a response that is unsigned, malformed or missing the
signed fields can never be read as valid. Because signing is live, these calls fail when no
`publicKey` is configured instead of trusting an unsigned response. The success flag already
requires `data.valid == true`, and only the signed payload is ever trusted. `offline` likewise
requires `publicKey`.

## Updating

`update` downloads the latest build, verifies its checksum, and swaps it into place atomically.
The download is written to a temp path beside the target, verified, then renamed over the target;
on any failure the temp is removed and the existing file is left intact.

```lua
exports["kora-fivem"]:latest(config, function(ok, info)
    -- info.version, info.download, info.sha256 ...
end)

exports["kora-fivem"]:update(config, "resources/[local]/plugin/server.js", function(ok, result)
    if ok and result.updated then
        print("updated to " .. result.version)
    end
end, "3.3.0")
```

The server exposes `GET /api/v1/downloads/latest?product_name=<name>` returning:

```json
{
  "version": "3.4.0",
  "download": "https://downloads.example.com/plugin-3.4.0.js",
  "sha256": "<64 hex>",
  "md5": "<32 hex>",
  "size": 182344,
  "notes": "optional changelog"
}
```

`download` must be https (localhost excepted). `sha256` is preferred; `md5` is a fallback. At
least one checksum must be present or the update is refused.
