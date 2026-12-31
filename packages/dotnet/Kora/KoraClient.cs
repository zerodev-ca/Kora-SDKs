using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;

namespace Kora;

public sealed class KoraException : Exception
{
    public KoraException(string message, int status = 0) : base(message)
    {
        Status = status;
    }

    public int Status { get; }
}

public sealed record ValidationResponse(bool Valid, string Code, string Message, JsonObject? License, long Timestamp);

public sealed record DeactivationResponse(bool Success, string Code, string Message, int Removed, long Timestamp);

public sealed record ForwardResponse(bool Ok, string Id, int Status, JsonNode? Body, long Timestamp);

public sealed class KoraClient : IDisposable
{
    private static readonly JsonSerializerOptions Json = new() { PropertyNameCaseInsensitive = true };
    private readonly HttpClient http;
    private readonly string? apiKey;
    private readonly string? product;
    private readonly string? publicKey;
    private readonly bool device;
    private readonly string folder;

    public KoraClient(string url, string? apiKey = null, string? product = null, string? publicKey = null, TimeSpan? timeout = null, bool device = false, string? folder = null)
    {
        Secure(url);
        var trimmed = url.TrimEnd('/');
        http = new HttpClient { BaseAddress = new Uri((trimmed.EndsWith("/api/v1") ? trimmed : trimmed + "/api/v1") + "/"), Timeout = timeout.HasValue ? timeout.Value : TimeSpan.FromSeconds(15) };
        http.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        this.apiKey = apiKey;
        this.product = product;
        this.publicKey = publicKey;
        this.device = device;
        this.folder = folder is null ? Directory.GetCurrentDirectory() : folder;
        Licenses = new KoraResource(this, "licenses", "licenses", "license");
        Products = new KoraResource(this, "products", "products", "product");
        Customers = new KoraResource(this, "customers", "customers", "customer");
        Addons = new KoraResource(this, "addons", "addons", "addon");
        Policies = new KoraResource(this, "policies", "policies", "policy");
        Rules = new KoraRules(this);
        Whitelists = new KoraWhitelists(this);
        Validations = new KoraListing(this, "validations", "validations");
        Statuses = new KoraListing(this, "statuses", "statuses");
    }

    public KoraResource Licenses { get; }

    public KoraResource Products { get; }

    public KoraResource Customers { get; }

    public KoraResource Addons { get; }

    public KoraResource Policies { get; }

    public KoraRules Rules { get; }

    public KoraWhitelists Whitelists { get; }

    public KoraListing Validations { get; }

    public KoraListing Statuses { get; }

    private static void Secure(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) throw new KoraException($"Kora url is not a valid URL: {url}");
        if (uri.Scheme == Uri.UriSchemeHttps) return;
        if (uri.Scheme == Uri.UriSchemeHttp && (uri.Host == "localhost" || uri.Host == "127.0.0.1" || uri.Host == "::1" || uri.Host == "[::1]")) return;
        throw new KoraException($"Kora url must use https (http is allowed only for localhost): {url}");
    }

    private async Task<(HttpStatusCode Status, string Text, string? Signature)> Send(HttpMethod method, string path, object? body, CancellationToken token)
    {
        using var request = new HttpRequestMessage(method, path.TrimStart('/'));
        if (!string.IsNullOrEmpty(apiKey)) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        if (body is not null) request.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
        using var response = await http.SendAsync(request, token);
        return (response.StatusCode, await response.Content.ReadAsStringAsync(token), response.Headers.TryGetValues("x-kora-signature", out var values) ? values.First() : null);
    }

    private static KoraException Fail(HttpStatusCode status, string text)
    {
        try
        {
            var data = JsonNode.Parse(text);
            if (data is JsonObject body && body["error"] is JsonValue error) return new KoraException(error.GetValue<string>(), (int)status);
        }
        catch (JsonException)
        {
        }
        return new KoraException($"Kora answered with status {(int)status}", (int)status);
    }

    internal async Task<JsonObject> Call(HttpMethod method, string path, object? body = null, CancellationToken token = default)
    {
        var (status, text, _) = await Send(method, path, body, token);
        if ((int)status >= 400) throw Fail(status, text);
        return string.IsNullOrEmpty(text) ? new JsonObject() : JsonNode.Parse(text)!.AsObject();
    }

    private byte[] Key()
    {
        var der = Convert.FromBase64String(string.Concat(publicKey!.Split('\n').Where(line => !line.StartsWith("-----")).Select(line => line.Trim())));
        return der[^32..];
    }

    private bool Verify(byte[] message, byte[] signature)
    {
        var verifier = new Ed25519Signer();
        verifier.Init(false, new Ed25519PublicKeyParameters(Key(), 0));
        verifier.BlockUpdate(message, 0, message.Length);
        return verifier.VerifySignature(signature);
    }

    private bool Signed(string text, string? signature)
    {
        try
        {
            return signature is not null && Verify(Encoding.UTF8.GetBytes(text), Convert.FromBase64String(signature));
        }
        catch (FormatException)
        {
            return false;
        }
    }

    private async Task<T> Check<T>(string path, Dictionary<string, object?> body, CancellationToken token)
    {
        if (string.IsNullOrEmpty(publicKey)) throw new KoraException("A publicKey is required to verify Kora responses");
        var nonce = KoraDevice.Random();
        body["nonce"] = nonce;
        if (device && !body.ContainsKey("hwid")) body["hwid"] = DeviceId();
        var (status, text, signature) = await Send(HttpMethod.Post, path, body, token);
        if (status == HttpStatusCode.TooManyRequests || (int)status >= 500) throw Fail(status, text);
        if (!string.IsNullOrEmpty(publicKey) && !Signed(text, signature)) throw new KoraException("Response signature verification failed", (int)status);
        if (!string.IsNullOrEmpty(publicKey) && (JsonNode.Parse(text)!["nonce"] is not JsonValue answer || answer.GetValue<string>() != nonce)) throw new KoraException("Response does not match this request. Kora may need an update", (int)status);
        if (!string.IsNullOrEmpty(publicKey) && JsonNode.Parse(text)!["hwid"] is JsonValue bound && (!body.TryGetValue("hwid", out var sent) || !Equals(sent, bound.GetValue<string>()))) throw new KoraException("Response was made for another device", (int)status);
        return JsonSerializer.Deserialize<T>(text, Json)!;
    }

    public string DeviceId() => KoraDevice.Id(folder);

    public static bool Has(JsonObject? license, string addon)
    {
        if (license is null) return false;
        if (license["addon_codes"] is JsonArray codes) return codes.Any(code => code is not null && code.GetValue<string>() == addon);
        return license["addons"] is JsonArray addons && addons.Any(entry => entry is JsonObject fields && fields["code"] is JsonValue code && code.GetValue<string>() == addon);
    }

    private Dictionary<string, object?> Body(string key, Dictionary<string, string>? fields, string? name)
    {
        var body = fields is null ? new Dictionary<string, object?>() : fields.ToDictionary(pair => pair.Key, pair => (object?)pair.Value);
        body["license_key"] = key;
        var chosen = name is not null ? name : product;
        if (chosen is not null) body["product_name"] = chosen;
        return body;
    }

    public Task<ValidationResponse> ValidateAsync(string key, string? product = null, Dictionary<string, string>? fields = null, CancellationToken token = default) => Check<ValidationResponse>("licenses/validate", Body(key, fields, product), token);

    public Task<ValidationResponse> ActivateAsync(string key, string? product = null, Dictionary<string, string>? fields = null, CancellationToken token = default) => Check<ValidationResponse>("licenses/activate", Body(key, fields, product), token);

    public Task<DeactivationResponse> DeactivateAsync(string key, Dictionary<string, string>? fields = null, CancellationToken token = default)
    {
        var body = Body(key, fields, null);
        body.Remove("product_name");
        return Check<DeactivationResponse>("licenses/deactivate", body, token);
    }

    public async Task<ForwardResponse> ForwardAsync(string id, object? data = null, CancellationToken token = default)
    {
        var (status, text, signature) = await Send(HttpMethod.Post, $"forward/{Uri.EscapeDataString(id)}", data is null ? new JsonObject() : data, token);
        if (!string.IsNullOrEmpty(publicKey) && signature is not null && !Signed(text, signature)) throw new KoraException("Response signature verification failed", (int)status);
        if ((int)status >= 400)
        {
            try
            {
                if (JsonNode.Parse(text) is JsonObject details && details["message"] is JsonValue reason) throw new KoraException(reason.GetValue<string>(), (int)status);
            }
            catch (JsonException)
            {
            }
            throw Fail(status, text);
        }
        return JsonSerializer.Deserialize<ForwardResponse>(text, Json)!;
    }

    public async Task<string> FileAsync(string id, CancellationToken token = default)
    {
        var (status, text, _) = await Send(HttpMethod.Get, $"licenses/{Uri.EscapeDataString(id)}/file", null, token);
        if ((int)status >= 400) throw Fail(status, text);
        return text.Trim();
    }

    private static byte[] Decode(string value) => Convert.FromBase64String(value.Replace('-', '+').Replace('_', '/').PadRight(value.Length + (4 - value.Length % 4) % 4, '='));

    public JsonObject Offline(string file)
    {
        try
        {
            return Read(file);
        }
        catch (Exception exception) when (exception is FormatException or JsonException or InvalidOperationException or NullReferenceException)
        {
            throw new KoraException("Offline license file is malformed");
        }
    }

    private JsonObject Read(string file)
    {
        if (string.IsNullOrEmpty(publicKey)) throw new KoraException("A publicKey is required to read offline licenses");
        var parts = file.Trim().Split('.');
        if (parts.Length != 2) throw new KoraException("Offline license file is malformed");
        var payload = Decode(parts[0]);
        if (!Verify(payload, Decode(parts[1]))) throw new KoraException("Offline license signature verification failed");
        var license = JsonNode.Parse(payload)!.AsObject();
        if (DateTimeOffset.Parse(license["refresh_after"]!.GetValue<string>()) < DateTimeOffset.UtcNow) throw new KoraException("Offline license needs a refresh");
        var expires = license["expires_at"];
        if (expires is not null && DateTimeOffset.Parse(expires.GetValue<string>()) < DateTimeOffset.UtcNow) throw new KoraException("Offline license expired");
        return license;
    }

    public async Task<JsonObject> LatestAsync(string? product = null, string? channel = null, CancellationToken token = default)
    {
        var name = product is not null ? product : this.product;
        var query = string.Join("&", new[] { name is not null ? $"product_name={Uri.EscapeDataString(name)}" : null, channel is not null ? $"channel={Uri.EscapeDataString(channel)}" : null }.Where(part => part is not null));
        return await Call(HttpMethod.Get, query.Length > 0 ? $"downloads/latest?{query}" : "downloads/latest", null, token);
    }

    public async Task<JsonObject> UpdateAsync(string path, string? current = null, string? product = null, JsonObject? info = null, string? channel = null, CancellationToken token = default)
    {
        var meta = info is not null ? info : await LatestAsync(product, channel, token);
        var version = meta["version"]!.GetValue<string>();
        if (current is not null && current == version) return Result(false, version, path);
        var download = meta["download"]!.GetValue<string>();
        Secure(download);
        var sha = Checksum(meta, "sha256");
        var md5 = Checksum(meta, "md5");
        var algorithm = sha is not null ? "sha256" : md5 is not null ? "md5" : null;
        if (algorithm is null) throw new KoraException("Update metadata has no checksum to verify");
        using var response = await http.GetAsync(download, token);
        if ((int)response.StatusCode >= 400) throw new KoraException($"Downloading the update failed with status {(int)response.StatusCode}", (int)response.StatusCode);
        var bytes = await response.Content.ReadAsByteArrayAsync(token);
        var actual = Convert.ToHexString(algorithm == "sha256" ? SHA256.HashData(bytes) : MD5.HashData(bytes));
        if (!string.Equals(actual, algorithm == "sha256" ? sha : md5, StringComparison.OrdinalIgnoreCase)) throw new KoraException($"Update {algorithm} checksum did not match");
        var temp = path + ".kora-new";
        var backup = path + ".kora-old";
        await File.WriteAllBytesAsync(temp, bytes, token);
        var had = File.Exists(path);
        try
        {
            if (had && !OperatingSystem.IsWindows()) File.SetUnixFileMode(temp, File.GetUnixFileMode(path));
            if (had) File.Move(path, backup, true);
            File.Move(temp, path, true);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            if (File.Exists(temp)) File.Delete(temp);
            if (had && !File.Exists(path) && File.Exists(backup)) File.Move(backup, path, true);
            throw new KoraException("Applying the update failed");
        }
        try
        {
            File.Delete(backup);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return Result(true, version, path);
        }
        return Result(true, version, path);
    }

    private static string? Checksum(JsonObject meta, string field) => meta[field] is JsonValue value && value.TryGetValue<string>(out var text) && text.Length > 0 ? text : null;

    private static JsonObject Result(bool updated, string version, string path) => new() { ["updated"] = updated, ["version"] = version, ["path"] = path };

    public async Task<JsonObject> FieldsAsync(CancellationToken token = default)
    {
        var data = await Call(HttpMethod.Get, "fields", null, token);
        data.Remove("success");
        return data;
    }

    public async Task<JsonObject> MergeAsync(string customer, string duplicate, CancellationToken token = default) => (await Call(HttpMethod.Post, $"customers/{Uri.EscapeDataString(customer)}/merge", new { customer_id = duplicate }, token))["customer"]!.AsObject();

    public void Dispose() => http.Dispose();
}
