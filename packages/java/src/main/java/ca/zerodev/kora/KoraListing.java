package ca.zerodev.kora;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.stream.Collectors;

public class KoraListing {
    protected final KoraClient client;
    protected final String path;
    protected final String rows;

    KoraListing(KoraClient client, String path, String rows) {
        this.client = client;
        this.path = path;
        this.rows = rows;
    }

    static String query(Map<String, ?> values) {
        return values.entrySet().stream().map(entry -> URLEncoder.encode(entry.getKey(), StandardCharsets.UTF_8) + "=" + URLEncoder.encode(String.valueOf(entry.getValue()), StandardCharsets.UTF_8)).collect(Collectors.joining("&"));
    }

    static KoraPage page(JsonObject data, String rows) {
        return new KoraPage(data.get("total").getAsInt(), data.getAsJsonArray(rows).asList().stream().map(JsonElement::getAsJsonObject).toList());
    }

    public KoraPage list() {
        return this.list(Map.of());
    }

    public KoraPage list(Map<String, ?> query) {
        return page(this.client.call("GET", "/" + this.path + "?" + query(query), null), this.rows);
    }
}
