package ca.zerodev.kora;

import com.google.gson.JsonObject;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Map;

public class KoraResource extends KoraListing {
    private final String single;

    KoraResource(KoraClient client, String path, String rows, String single) {
        super(client, path, rows);
        this.single = single;
    }

    private String item(Object id) {
        return "/" + this.path + "/" + URLEncoder.encode(String.valueOf(id), StandardCharsets.UTF_8);
    }

    public JsonObject get(Object id) {
        return this.client.call("GET", this.item(id), null);
    }

    public JsonObject create(Map<String, ?> fields) {
        return this.client.call("POST", "/" + this.path, fields).getAsJsonObject(this.single);
    }

    public JsonObject update(Object id, Map<String, ?> fields) {
        return this.client.call("PATCH", this.item(id), fields).getAsJsonObject(this.single);
    }

    public void delete(Object id) {
        this.delete(id, false);
    }

    public void delete(Object id, boolean force) {
        this.client.call("DELETE", force ? this.item(id) + "?force=true" : this.item(id), null);
    }
}
