package ca.zerodev.kora;

import com.google.gson.JsonObject;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Map;

public class KoraWhitelists extends KoraResource {
    KoraWhitelists(KoraClient client) {
        super(client, "whitelists/groups", "groups", "group");
    }

    public KoraPage entries(Object license) {
        return page(this.client.call("GET", "/licenses/whitelists?" + query(Map.of("license_id", license)), null), "whitelists");
    }

    public JsonObject add(Object license, String group, String value) {
        return this.client.call("POST", "/licenses/whitelists", Map.of("license_id", license, "group", group, "value", value)).getAsJsonObject("entry");
    }

    public void remove(Object entry) {
        this.client.call("DELETE", "/licenses/whitelists/" + URLEncoder.encode(String.valueOf(entry), StandardCharsets.UTF_8), null);
    }

    public void reset(Object license) {
        this.client.call("POST", "/licenses/whitelists/reset", Map.of("license_id", license));
    }

    public void reset(Object license, String group) {
        this.client.call("POST", "/licenses/whitelists/reset", Map.of("license_id", license, "group", group));
    }

    public JsonObject attach(Object product, String group) {
        return this.client.call("POST", "/whitelists/attach", Map.of("product_id", product, "group", group)).getAsJsonObject("product");
    }

    public JsonObject detach(Object product, String group) {
        return this.client.call("POST", "/whitelists/detach", Map.of("product_id", product, "group", group)).getAsJsonObject("product");
    }
}
