package ca.zerodev.kora;

import com.google.gson.JsonObject;
import java.util.Map;

public class KoraRules extends KoraResource {
    KoraRules(KoraClient client) {
        super(client, "rules", "rules", "rule");
    }

    public JsonObject exclude(String type) {
        return this.client.call("POST", "/rules/me", Map.of("type", type));
    }
}
