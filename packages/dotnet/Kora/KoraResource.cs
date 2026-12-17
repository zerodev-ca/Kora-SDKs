using System.Text.Json.Nodes;

namespace Kora;

public sealed record KoraPage(int Total, JsonArray Rows);

public class KoraListing
{
    protected readonly KoraClient client;
    protected readonly string path;
    protected readonly string rows;

    internal KoraListing(KoraClient client, string path, string rows)
    {
        this.client = client;
        this.path = path;
        this.rows = rows;
    }

    internal static string Query(Dictionary<string, string>? query) => query is null || query.Count == 0 ? "" : "?" + string.Join("&", query.Select(pair => $"{Uri.EscapeDataString(pair.Key)}={Uri.EscapeDataString(pair.Value)}"));

    internal static KoraPage Page(JsonObject data, string rows) => new(data["total"]!.GetValue<int>(), data[rows]!.AsArray());

    public async Task<KoraPage> ListAsync(Dictionary<string, string>? query = null, CancellationToken token = default) => Page(await client.Call(HttpMethod.Get, path + Query(query), null, token), rows);
}

public class KoraResource : KoraListing
{
    private readonly string single;

    internal KoraResource(KoraClient client, string path, string rows, string single) : base(client, path, rows)
    {
        this.single = single;
    }

    private string Item(string id) => $"{path}/{Uri.EscapeDataString(id)}";

    public Task<JsonObject> GetAsync(string id, CancellationToken token = default) => client.Call(HttpMethod.Get, Item(id), null, token);

    public async Task<JsonObject> CreateAsync(object fields, CancellationToken token = default) => (await client.Call(HttpMethod.Post, path, fields, token))[single]!.AsObject();

    public async Task<JsonObject> UpdateAsync(string id, object fields, CancellationToken token = default) => (await client.Call(HttpMethod.Patch, Item(id), fields, token))[single]!.AsObject();

    public Task DeleteAsync(string id, bool force = false, CancellationToken token = default) => client.Call(HttpMethod.Delete, force ? Item(id) + "?force=true" : Item(id), null, token);
}

public sealed class KoraRules : KoraResource
{
    internal KoraRules(KoraClient client) : base(client, "rules", "rules", "rule")
    {
    }

    public Task<JsonObject> ExcludeAsync(string type = "ip", CancellationToken token = default) => client.Call(HttpMethod.Post, "rules/me", new { type }, token);
}

public sealed class KoraWhitelists : KoraResource
{
    internal KoraWhitelists(KoraClient client) : base(client, "whitelists/groups", "groups", "group")
    {
    }

    public async Task<KoraPage> EntriesAsync(string license, CancellationToken token = default) => Page(await client.Call(HttpMethod.Get, "licenses/whitelists" + Query(new Dictionary<string, string> { ["license_id"] = license }), null, token), "whitelists");

    public async Task<JsonObject> AddAsync(string license, string group, string value, CancellationToken token = default) => (await client.Call(HttpMethod.Post, "licenses/whitelists", new { license_id = license, group, value }, token))["entry"]!.AsObject();

    public Task RemoveAsync(string entry, CancellationToken token = default) => client.Call(HttpMethod.Delete, $"licenses/whitelists/{Uri.EscapeDataString(entry)}", null, token);

    public Task ResetAsync(string license, string? group = null, CancellationToken token = default) => client.Call(HttpMethod.Post, "licenses/whitelists/reset", group is null ? new Dictionary<string, string> { ["license_id"] = license } : new Dictionary<string, string> { ["license_id"] = license, ["group"] = group }, token);

    public async Task<JsonObject> AttachAsync(string product, string group, CancellationToken token = default) => (await client.Call(HttpMethod.Post, "whitelists/attach", new { product_id = product, group }, token))["product"]!.AsObject();

    public async Task<JsonObject> DetachAsync(string product, string group, CancellationToken token = default) => (await client.Call(HttpMethod.Post, "whitelists/detach", new { product_id = product, group }, token))["product"]!.AsObject();
}
