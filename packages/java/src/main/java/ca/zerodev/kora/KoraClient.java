package ca.zerodev.kora;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFileAttributeView;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;

public class KoraClient {
    private final String url;
    private final String apiKey;
    private final String product;
    private final String publicKey;
    private final boolean device;
    private final Path folder;
    private final HttpClient http;
    private final Gson gson;
    private final KoraSignature signature;
    private final KoraResource licenses;
    private final KoraResource products;
    private final KoraResource customers;
    private final KoraResource addons;
    private final KoraResource policies;
    private final KoraRules rules;
    private final KoraWhitelists whitelists;
    private final KoraListing validations;
    private final KoraListing statuses;

    public KoraClient(String url, String apiKey, String product, String publicKey) {
        this(url, apiKey, product, publicKey, false, Path.of(""));
    }

    public KoraClient(String url, String apiKey, String product, String publicKey, boolean device, Path folder) {
        secure(url);
        this.url = url.replaceAll("/+$", "").replaceAll("/api/v1$", "");
        this.apiKey = apiKey;
        this.product = product;
        this.publicKey = publicKey;
        this.device = device;
        this.folder = folder;
        this.http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
        this.gson = new GsonBuilder().disableHtmlEscaping().create();
        this.signature = new KoraSignature();
        this.licenses = new KoraResource(this, "licenses", "licenses", "license");
        this.products = new KoraResource(this, "products", "products", "product");
        this.customers = new KoraResource(this, "customers", "customers", "customer");
        this.addons = new KoraResource(this, "addons", "addons", "addon");
        this.policies = new KoraResource(this, "policies", "policies", "policy");
        this.rules = new KoraRules(this);
        this.whitelists = new KoraWhitelists(this);
        this.validations = new KoraListing(this, "validations", "validations");
        this.statuses = new KoraListing(this, "statuses", "statuses");
    }

    public static class Builder {
        private String url;
        private String apiKey;
        private String product;
        private String publicKey;
        private boolean device = false;
        private Path folder = Path.of("");

        public Builder url(String url) {
            this.url = url;
            return this;
        }

        public Builder apiKey(String apiKey) {
            this.apiKey = apiKey;
            return this;
        }

        public Builder product(String product) {
            this.product = product;
            return this;
        }

        public Builder publicKey(String publicKey) {
            this.publicKey = publicKey;
            return this;
        }

        public Builder device(boolean device) {
            this.device = device;
            return this;
        }

        public Builder folder(Path folder) {
            this.folder = folder;
            return this;
        }

        public KoraClient build() {
            if (this.url == null) {
                throw new IllegalArgumentException("url is required");
            }
            return new KoraClient(this.url, this.apiKey, this.product, this.publicKey, this.device, this.folder);
        }
    }

    public KoraResource licenses() {
        return this.licenses;
    }

    public KoraResource products() {
        return this.products;
    }

    public KoraResource customers() {
        return this.customers;
    }

    public KoraResource addons() {
        return this.addons;
    }

    public KoraResource policies() {
        return this.policies;
    }

    public KoraRules rules() {
        return this.rules;
    }

    public KoraWhitelists whitelists() {
        return this.whitelists;
    }

    public KoraListing validations() {
        return this.validations;
    }

    public KoraListing statuses() {
        return this.statuses;
    }

    public JsonObject fields() {
        JsonObject data = this.call("GET", "/fields", null);
        data.remove("success");
        return data;
    }

    private static void secure(String url) {
        URI uri;
        try {
            uri = URI.create(url);
        } catch (Exception exception) {
            throw new KoraException("Kora url is not a valid URL: " + url, 0);
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        String host = uri.getHost() == null ? "" : uri.getHost();
        if (scheme.equals("https")) {
            return;
        }
        if (scheme.equals("http") && (host.equals("localhost") || host.equals("127.0.0.1") || host.equals("[::1]") || host.equals("::1"))) {
            return;
        }
        throw new KoraException("Kora url must use https (http is allowed only for localhost): " + url, 0);
    }

    private HttpResponse<String> send(String method, String path, Object body) {
        HttpRequest.Builder builder = HttpRequest.newBuilder()
            .uri(URI.create(this.url + "/api/v1" + path))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .timeout(Duration.ofSeconds(15))
            .method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(this.gson.toJson(body)));
        if (this.apiKey != null && !this.apiKey.isEmpty()) {
            builder.header("Authorization", "Bearer " + this.apiKey);
        }
        try {
            return this.http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        } catch (Exception exception) {
            throw new KoraException("Request to Kora failed: " + exception.getMessage(), exception);
        }
    }

    private JsonObject parse(String body) {
        return body.startsWith("{") ? JsonParser.parseString(body).getAsJsonObject() : new JsonObject();
    }

    private KoraException fail(HttpResponse<String> response) {
        JsonObject data = this.parse(response.body());
        return new KoraException(data.has("error") ? data.get("error").getAsString() : "Kora answered with status " + response.statusCode(), response.statusCode());
    }

    JsonObject call(String method, String path, Object body) {
        HttpResponse<String> response = this.send(method, path, body);
        if (response.statusCode() >= 400) {
            throw this.fail(response);
        }
        return this.parse(response.body());
    }

    private HttpResponse<String> check(String path, Map<String, Object> body) {
        if (this.publicKey == null || this.publicKey.isEmpty()) {
            throw new KoraException("A publicKey is required to verify Kora responses", 0);
        }
        String nonce = new KoraDevice().random();
        body.put("nonce", nonce);
        if (this.device && !body.containsKey("hwid")) {
            body.put("hwid", this.device());
        }
        HttpResponse<String> response = this.send("POST", path, body);
        if (response.statusCode() == 429 || response.statusCode() >= 500) {
            throw this.fail(response);
        }
        if (this.publicKey != null && !this.publicKey.isEmpty() && !this.signature.verify(response.body(), response.headers().firstValue("x-kora-signature").orElse(null), this.publicKey)) {
            throw new KoraException("Response signature verification failed", response.statusCode());
        }
        JsonObject data = this.parse(response.body());
        if (this.publicKey != null && !this.publicKey.isEmpty() && !(data.has("nonce") && data.get("nonce").getAsString().equals(nonce))) {
            throw new KoraException("Response does not match this request. Kora may need an update", response.statusCode());
        }
        if (this.publicKey != null && !this.publicKey.isEmpty() && data.has("hwid") && !data.get("hwid").getAsString().equals(body.get("hwid"))) {
            throw new KoraException("Response was made for another device", response.statusCode());
        }
        return response;
    }

    public String device() {
        return new KoraDevice().id(this.folder);
    }

    public boolean has(JsonObject license, String addon) {
        return license.has("addon_codes") && license.getAsJsonArray("addon_codes").contains(new JsonPrimitive(addon));
    }

    private Map<String, Object> body(String key, String product, Map<String, Object> fields) {
        Map<String, Object> body = new HashMap<>(fields);
        body.put("license_key", key);
        if (product != null) {
            body.put("product_name", product);
        }
        return body;
    }

    private String encode(Object value) {
        return URLEncoder.encode(String.valueOf(value), StandardCharsets.UTF_8);
    }

    public KoraResponse validate(String key) {
        return this.validate(key, this.product, Map.of());
    }

    public KoraResponse validate(String key, String product) {
        return this.validate(key, product, Map.of());
    }

    public KoraResponse validate(String key, String product, Map<String, Object> fields) {
        return this.gson.fromJson(this.check("/licenses/validate", this.body(key, product, fields)).body(), KoraResponse.class);
    }

    public KoraResponse activate(String key, Map<String, Object> fields) {
        return this.activate(key, this.product, fields);
    }

    public KoraResponse activate(String key, String product, Map<String, Object> fields) {
        return this.gson.fromJson(this.check("/licenses/activate", this.body(key, product, fields)).body(), KoraResponse.class);
    }

    public KoraDeactivation deactivate(String key, Map<String, Object> fields) {
        return this.gson.fromJson(this.check("/licenses/deactivate", this.body(key, null, fields)).body(), KoraDeactivation.class);
    }

    public JsonObject forward(String id, Object data) {
        HttpResponse<String> response = this.send("POST", "/forward/" + this.encode(id), data == null ? new JsonObject() : data);
        if (this.publicKey != null && !this.publicKey.isEmpty() && response.headers().firstValue("x-kora-signature").isPresent() && !this.signature.verify(response.body(), response.headers().firstValue("x-kora-signature").orElse(null), this.publicKey)) {
            throw new KoraException("Response signature verification failed", response.statusCode());
        }
        if (response.statusCode() >= 400) {
            JsonObject details = this.parse(response.body());
            if (details.has("message")) {
                throw new KoraException(details.get("message").getAsString(), response.statusCode());
            }
            throw this.fail(response);
        }
        return this.parse(response.body());
    }

    public String file(Object id) {
        HttpResponse<String> response = this.send("GET", "/licenses/" + this.encode(id) + "/file", null);
        if (response.statusCode() >= 400) {
            throw this.fail(response);
        }
        return response.body().trim();
    }

    public JsonObject latest() {
        return this.latest(this.product);
    }

    public JsonObject latest(String product) {
        return this.latest(product, null);
    }

    public JsonObject latest(String product, String channel) {
        String name = product != null ? product : this.product;
        StringBuilder query = new StringBuilder();
        if (name != null) {
            query.append(query.length() == 0 ? "?" : "&").append("product_name=").append(this.encode(name));
        }
        if (channel != null) {
            query.append(query.length() == 0 ? "?" : "&").append("channel=").append(this.encode(channel));
        }
        return this.call("GET", "/downloads/latest" + query, null);
    }

    public JsonObject update(Path target, String current) {
        return this.update(target, current, null, null, null);
    }

    public JsonObject update(Path target, String current, String product, JsonObject info) {
        return this.update(target, current, product, info, null);
    }

    public JsonObject update(Path target, String current, String product, JsonObject info, String channel) {
        JsonObject meta = info != null ? info : this.latest(product, channel);
        String version = meta.get("version").getAsString();
        if (current != null && current.equals(version)) {
            return this.result(false, version, target);
        }
        String download = meta.get("download").getAsString();
        secure(download);
        String algorithm = this.checksum(meta, "sha256") != null ? "SHA-256" : this.checksum(meta, "md5") != null ? "MD5" : null;
        if (algorithm == null) {
            throw new KoraException("Update metadata has no checksum to verify", 0);
        }
        String expected = algorithm.equals("SHA-256") ? this.checksum(meta, "sha256") : this.checksum(meta, "md5");
        byte[] bytes;
        try {
            HttpResponse<byte[]> response = this.http.send(HttpRequest.newBuilder().uri(URI.create(download)).timeout(Duration.ofSeconds(15)).GET().build(), HttpResponse.BodyHandlers.ofByteArray());
            if (response.statusCode() >= 400) {
                throw new KoraException("Downloading the update failed with status " + response.statusCode(), response.statusCode());
            }
            bytes = response.body();
        } catch (KoraException exception) {
            throw exception;
        } catch (Exception exception) {
            throw new KoraException("Downloading the update failed: " + exception.getMessage(), exception);
        }
        String actual;
        try {
            actual = HexFormat.of().formatHex(MessageDigest.getInstance(algorithm).digest(bytes));
        } catch (Exception exception) {
            throw new KoraException("Update checksum could not be computed: " + exception.getMessage(), exception);
        }
        if (!actual.equalsIgnoreCase(expected)) {
            throw new KoraException("Update " + algorithm + " checksum did not match", 0);
        }
        Path temp = target.resolveSibling(target.getFileName() + ".kora-new");
        Path backup = target.resolveSibling(target.getFileName() + ".kora-old");
        try {
            Files.write(temp, bytes);
            boolean had = Files.exists(target);
            PosixFileAttributeView view = Files.getFileAttributeView(target, PosixFileAttributeView.class);
            try {
                if (had && view != null) {
                    Files.setPosixFilePermissions(temp, view.readAttributes().permissions());
                }
                if (had) {
                    Files.move(target, backup, StandardCopyOption.REPLACE_EXISTING);
                }
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
            } catch (IOException move) {
                Files.deleteIfExists(temp);
                if (had && !Files.exists(target) && Files.exists(backup)) {
                    Files.move(backup, target, StandardCopyOption.REPLACE_EXISTING);
                }
                throw move;
            }
        } catch (IOException exception) {
            throw new KoraException("Applying the update failed: " + exception.getMessage(), exception);
        }
        try {
            Files.deleteIfExists(backup);
        } catch (IOException exception) {
            return this.result(true, version, target);
        }
        return this.result(true, version, target);
    }

    private String checksum(JsonObject meta, String field) {
        if (!meta.has(field) || meta.get(field).isJsonNull() || meta.get(field).getAsString().isEmpty()) {
            return null;
        }
        return meta.get(field).getAsString();
    }

    private JsonObject result(boolean updated, String version, Path target) {
        JsonObject result = new JsonObject();
        result.addProperty("updated", updated);
        result.addProperty("version", version);
        result.addProperty("path", target.toString());
        return result;
    }

    public JsonObject offline(String file) {
        try {
            return this.read(file);
        } catch (KoraException exception) {
            throw exception;
        } catch (RuntimeException exception) {
            throw new KoraException("Offline license file is malformed", exception);
        }
    }

    private JsonObject read(String file) {
        if (this.publicKey == null || this.publicKey.isEmpty()) {
            throw new KoraException("A publicKey is required to read offline licenses", 0);
        }
        String[] parts = file.trim().split("\\.");
        if (parts.length != 2) {
            throw new KoraException("Offline license file is malformed", 0);
        }
        String payload = new String(Base64.getUrlDecoder().decode(parts[0]), StandardCharsets.UTF_8);
        if (!this.signature.verify(payload, Base64.getEncoder().encodeToString(Base64.getUrlDecoder().decode(parts[1])), this.publicKey)) {
            throw new KoraException("Offline license signature verification failed", 0);
        }
        JsonObject license = JsonParser.parseString(payload).getAsJsonObject();
        if (Instant.parse(license.get("refresh_after").getAsString()).isBefore(Instant.now())) {
            throw new KoraException("Offline license needs a refresh", 0);
        }
        if (!license.get("expires_at").isJsonNull() && Instant.parse(license.get("expires_at").getAsString()).isBefore(Instant.now())) {
            throw new KoraException("Offline license expired", 0);
        }
        return license;
    }

    public JsonObject merge(Object customer, Object duplicate) {
        return this.call("POST", "/customers/" + this.encode(customer) + "/merge", Map.of("customer_id", duplicate)).getAsJsonObject("customer");
    }
}
