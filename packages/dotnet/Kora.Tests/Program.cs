using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Kora;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;
using Org.BouncyCastle.Security;
using Org.BouncyCastle.X509;

var secret = new Ed25519PrivateKeyParameters(new SecureRandom());
var key = Convert.ToBase64String(SubjectPublicKeyInfoFactory.CreateSubjectPublicKeyInfo(secret.GeneratePublicKey()).GetDerEncoded());
var mode = "good";
var last = new JsonObject();
var failed = 0;

byte[] Sign(byte[] data)
{
    var signer = new Ed25519Signer();
    signer.Init(true, secret);
    signer.BlockUpdate(data, 0, data.Length);
    return signer.GenerateSignature();
}

void Check(string name, bool passed)
{
    Console.WriteLine($"{(passed ? "PASS" : "FAIL")} {name}");
    if (!passed) failed++;
}

async Task<string> Catch(Func<Task> run)
{
    try
    {
        await run();
        return "";
    }
    catch (KoraException exception)
    {
        return exception.Message;
    }
}

using var server = new HttpListener();
server.Prefixes.Add("http://127.0.0.1:39110/");
server.Start();
_ = Task.Run(async () =>
{
    while (server.IsListening)
    {
        var context = await server.GetContextAsync();
        last = JsonNode.Parse(await new StreamReader(context.Request.InputStream).ReadToEndAsync())!.AsObject();
        var answer = new JsonObject
        {
            ["valid"] = true,
            ["code"] = "valid",
            ["message"] = "Valid",
            ["license"] = new JsonObject { ["addons"] = new JsonArray(new JsonObject { ["name"] = "Premium", ["code"] = "premium" }) },
            ["timestamp"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
        };
        if (mode != "old") answer["nonce"] = mode == "replay" ? "saved" : last["nonce"]!.GetValue<string>();
        if (last["hwid"] is not null) answer["hwid"] = mode == "relay" ? "other" : last["hwid"]!.GetValue<string>();
        var body = Encoding.UTF8.GetBytes(answer.ToJsonString());
        context.Response.AddHeader("x-kora-signature", Convert.ToBase64String(mode == "forged" ? new byte[64] : Sign(body)));
        context.Response.OutputStream.Write(body);
        context.Response.Close();
    }
});

using var kora = new KoraClient("http://127.0.0.1:39110", product: "Test", publicKey: key, device: true);
var result = await kora.ValidateAsync("TEST");
Check("valid answer is accepted", result.Valid && result.Code == "valid");
Check("device ID is sent and stable", kora.DeviceId().Length == 32 && last["hwid"]!.GetValue<string>() == kora.DeviceId());
if (File.Exists("/etc/machine-id")) Check("device ID uses the shared formula", kora.DeviceId() == Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"kora:{File.ReadAllText("/etc/machine-id").Trim()}"))).ToLowerInvariant()[..32]);
Check("addon is found by ID", KoraClient.Has(result.License, "premium") && !KoraClient.Has(result.License, "missing"));
await kora.ValidateAsync("TEST", fields: new Dictionary<string, string> { ["hwid"] = "own" });
Check("own hwid wins", last["hwid"]!.GetValue<string>() == "own");
mode = "replay";
Check("replayed answer is refused", (await Catch(() => kora.ValidateAsync("TEST"))).StartsWith("Response does not match"));
mode = "relay";
Check("answer for another device is refused", (await Catch(() => kora.ValidateAsync("TEST"))).StartsWith("Response was made for another device"));
mode = "old";
Check("answer without a nonce is refused", (await Catch(() => kora.ValidateAsync("TEST"))).StartsWith("Response does not match"));
using var open = new KoraClient("http://127.0.0.1:39110", product: "Test");
Check("a public key is required", (await Catch(() => open.ValidateAsync("TEST"))).StartsWith("A publicKey is required"));
mode = "forged";
Check("forged signature is refused", (await Catch(() => kora.ValidateAsync("TEST"))).StartsWith("Response signature"));
var payload = Encoding.UTF8.GetBytes(new JsonObject { ["refresh_after"] = DateTimeOffset.UtcNow.AddDays(1).ToString("O"), ["expires_at"] = null, ["addon_codes"] = new JsonArray("premium") }.ToJsonString());
Check("offline addon is found by ID", KoraClient.Has(kora.Offline($"{Convert.ToBase64String(payload)}.{Convert.ToBase64String(Sign(payload))}"), "premium"));
var denied = Encoding.UTF8.GetBytes(new JsonObject { ["valid"] = false, ["code"] = "not_found" }.ToJsonString());
Check("signed answer is refused as an offline license", (await Catch(() => Task.Run(() => kora.Offline($"{Convert.ToBase64String(denied)}.{Convert.ToBase64String(Sign(denied))}")))).Length > 0);
server.Stop();
return failed;
