<?php

namespace ZeroDev\Kora;

class Client
{
    public readonly Resource $licenses;
    public readonly Resource $products;
    public readonly Resource $customers;
    public readonly Resource $addons;
    public readonly Resource $policies;
    public readonly Rules $rules;
    public readonly Whitelists $whitelists;
    public readonly Listing $validations;
    public readonly Listing $statuses;
    private string $base;

    public function __construct(string $url, private ?string $apiKey = null, private ?string $product = null, private ?string $publicKey = null, private int $timeout = 15, private bool $device = false, private ?string $folder = null)
    {
        self::secure($url);
        $this->base = preg_replace("#/api/v1$#", "", rtrim($url, "/"));
        $this->licenses = new Resource($this, "licenses", "licenses", "license");
        $this->products = new Resource($this, "products", "products", "product");
        $this->customers = new Resource($this, "customers", "customers", "customer");
        $this->addons = new Resource($this, "addons", "addons", "addon");
        $this->policies = new Resource($this, "policies", "policies", "policy");
        $this->rules = new Rules($this, "rules", "rules", "rule");
        $this->whitelists = new Whitelists($this, "whitelists/groups", "groups", "group");
        $this->validations = new Listing($this, "validations", "validations");
        $this->statuses = new Listing($this, "statuses", "statuses");
    }

    private static function secure(string $url): void
    {
        $parts = parse_url($url);
        $scheme = isset($parts["scheme"]) ? strtolower($parts["scheme"]) : "";
        $host = isset($parts["host"]) ? $parts["host"] : "";
        if ($scheme === "https") {
            return;
        }
        if ($scheme === "http" && in_array($host, ["localhost", "127.0.0.1", "::1", "[::1]"], true)) {
            return;
        }
        throw new KoraException("Kora url must use https (http is allowed only for localhost): {$url}");
    }

    private function send(string $method, string $path, ?array $body = null): array
    {
        $signature = null;
        $handle = curl_init($this->base . "/api/v1" . $path);
        curl_setopt_array($handle, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $this->timeout,
            CURLOPT_HTTPHEADER => array_merge(["Content-Type: application/json", "Accept: application/json"], $this->apiKey ? ["Authorization: Bearer {$this->apiKey}"] : []),
            CURLOPT_POSTFIELDS => $body === null ? null : ($body === [] ? "{}" : json_encode($body)),
            CURLOPT_HEADERFUNCTION => function ($curl, string $header) use (&$signature): int {
                if (stripos($header, "x-kora-signature:") === 0) {
                    $signature = trim(substr($header, 17));
                }
                return strlen($header);
            }
        ]);
        $text = curl_exec($handle);
        if ($text === false) {
            throw new KoraException("Request to Kora failed: " . curl_error($handle));
        }
        $status = curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        $data = json_decode($text, true);
        return ["status" => $status, "text" => $text, "data" => is_array($data) ? $data : [], "signature" => $signature];
    }

    private function fail(array $reply): KoraException
    {
        return new KoraException(isset($reply["data"]["error"]) ? $reply["data"]["error"] : "Kora answered with status {$reply["status"]}", $reply["status"]);
    }

    public function call(string $method, string $path, ?array $body = null): array
    {
        $reply = $this->send($method, $path, $body);
        if ($reply["status"] >= 400) {
            throw $this->fail($reply);
        }
        return $reply["data"];
    }

    private function key(): string
    {
        $der = base64_decode(preg_replace("#-----[A-Z ]+-----|\s#", "", $this->publicKey));
        return substr($der, -SODIUM_CRYPTO_SIGN_PUBLICKEYBYTES);
    }

    private function verify(string $text, string $signature): bool
    {
        $raw = base64_decode($signature, true);
        return $raw !== false && strlen($raw) === SODIUM_CRYPTO_SIGN_BYTES && sodium_crypto_sign_verify_detached($raw, $text, $this->key());
    }

    private function check(string $path, array $body): array
    {
        if (!$this->publicKey) {
            throw new KoraException("A publicKey is required to verify Kora responses");
        }
        $nonce = bin2hex(random_bytes(16));
        $sent = array_merge($this->device && !isset($body["hwid"]) ? ["hwid" => $this->device()] : [], $body, ["nonce" => $nonce]);
        $reply = $this->send("POST", $path, $sent);
        if ($reply["status"] === 429 || $reply["status"] >= 500) {
            throw $this->fail($reply);
        }
        if ($this->publicKey && !$this->verify($reply["text"], (string) $reply["signature"])) {
            throw new KoraException("Response signature verification failed", $reply["status"]);
        }
        if ($this->publicKey && (!isset($reply["data"]["nonce"]) || $reply["data"]["nonce"] !== $nonce)) {
            throw new KoraException("Response does not match this request. Kora may need an update", $reply["status"]);
        }
        if ($this->publicKey && isset($reply["data"]["hwid"]) && (!isset($sent["hwid"]) || $reply["data"]["hwid"] !== $sent["hwid"])) {
            throw new KoraException("Response was made for another device", $reply["status"]);
        }
        return $reply["data"];
    }

    public function device(): string
    {
        return (new Device())->id($this->folder !== null ? $this->folder : getcwd());
    }

    public function has(?array $license, string $addon): bool
    {
        if ($license === null) {
            return false;
        }
        return in_array($addon, isset($license["addon_codes"]) ? $license["addon_codes"] : array_column($license["addons"], "code"), true);
    }

    private function body(string $key, array $fields, ?string $product): array
    {
        $name = $product !== null ? $product : $this->product;
        return array_merge($fields, ["license_key" => $key], $name !== null ? ["product_name" => $name] : []);
    }

    public function validate(string $key, array $fields = [], ?string $product = null): array
    {
        return $this->check("/licenses/validate", $this->body($key, $fields, $product));
    }

    public function activate(string $key, array $fields = [], ?string $product = null): array
    {
        return $this->check("/licenses/activate", $this->body($key, $fields, $product));
    }

    public function deactivate(string $key, array $fields = []): array
    {
        return $this->check("/licenses/deactivate", array_merge($fields, ["license_key" => $key]));
    }

    public function file(int|string $id): string
    {
        $reply = $this->send("GET", "/licenses/" . rawurlencode((string) $id) . "/file");
        if ($reply["status"] >= 400) {
            throw $this->fail($reply);
        }
        return trim($reply["text"]);
    }

    public function offline(string $file): array
    {
        if (!$this->publicKey) {
            throw new KoraException("A publicKey is required to read offline licenses");
        }
        $parts = explode(".", trim($file));
        if (count($parts) !== 2) {
            throw new KoraException("Offline license file is malformed");
        }
        $decode = fn (string $value): string => base64_decode(strtr($value, "-_", "+/") . str_repeat("=", (4 - strlen($value) % 4) % 4));
        $payload = $decode($parts[0]);
        $signature = $decode($parts[1]);
        if (strlen($signature) !== SODIUM_CRYPTO_SIGN_BYTES || !sodium_crypto_sign_verify_detached($signature, $payload, $this->key())) {
            throw new KoraException("Offline license signature verification failed");
        }
        $license = json_decode($payload, true);
        if (strtotime($license["refresh_after"]) < time()) {
            throw new KoraException("Offline license needs a refresh");
        }
        if ($license["expires_at"] !== null && strtotime($license["expires_at"]) < time()) {
            throw new KoraException("Offline license expired");
        }
        return $license;
    }

    public function forward(string $id, array $data = []): array
    {
        $reply = $this->send("POST", "/forward/" . rawurlencode($id), $data);
        if ($this->publicKey && $reply["signature"] !== null && !$this->verify($reply["text"], (string) $reply["signature"])) {
            throw new KoraException("Response signature verification failed", $reply["status"]);
        }
        if ($reply["status"] >= 400) {
            if (isset($reply["data"]["message"])) {
                throw new KoraException($reply["data"]["message"], $reply["status"]);
            }
            throw $this->fail($reply);
        }
        return $reply["data"];
    }

    public function latest(?string $product = null, ?string $channel = null): array
    {
        $name = $product !== null ? $product : $this->product;
        $params = array_merge($name !== null ? ["product_name" => $name] : [], $channel !== null ? ["channel" => $channel] : []);
        return $this->call("GET", "/downloads/latest" . ($params ? "?" . http_build_query($params) : ""));
    }

    public function update(string $path, ?string $current = null, ?string $product = null, ?array $info = null, ?string $channel = null): array
    {
        $meta = $info !== null ? $info : $this->latest($product, $channel);
        if ($current !== null && $current === $meta["version"]) {
            return ["updated" => false, "version" => $meta["version"], "path" => $path];
        }
        self::secure($meta["download"]);
        $algorithm = !empty($meta["sha256"]) ? "sha256" : (!empty($meta["md5"]) ? "md5" : null);
        if ($algorithm === null) {
            throw new KoraException("Update metadata has no checksum to verify");
        }
        $handle = curl_init($meta["download"]);
        curl_setopt_array($handle, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => $this->timeout, CURLOPT_FOLLOWLOCATION => true]);
        $content = curl_exec($handle);
        if ($content === false) {
            throw new KoraException("Downloading the update failed: " . curl_error($handle));
        }
        $status = curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        if ($status >= 400) {
            throw new KoraException("Downloading the update failed with status {$status}", $status);
        }
        $expected = $algorithm === "sha256" ? $meta["sha256"] : $meta["md5"];
        if (!hash_equals(strtolower($expected), hash($algorithm, $content))) {
            throw new KoraException("Update {$algorithm} checksum did not match");
        }
        $temp = $path . ".kora-new";
        $backup = $path . ".kora-old";
        if (file_put_contents($temp, $content) === false) {
            throw new KoraException("Could not write the downloaded update");
        }
        $had = file_exists($path);
        if ($had) {
            @chmod($temp, fileperms($path) & 0777);
        }
        if ($had && !@rename($path, $backup)) {
            @unlink($temp);
            throw new KoraException("Could not set the existing file aside");
        }
        if (!@rename($temp, $path)) {
            @unlink($temp);
            if ($had) {
                @rename($backup, $path);
            }
            throw new KoraException("Applying the update failed");
        }
        if ($had) {
            @unlink($backup);
        }
        return ["updated" => true, "version" => $meta["version"], "path" => $path];
    }

    public function fields(): array
    {
        $data = $this->call("GET", "/fields");
        return ["name_format" => $data["name_format"], "notes" => $data["notes"], "total" => $data["total"], "fields" => $data["fields"]];
    }

    public function merge(int|string $customer, int|string $duplicate): array
    {
        return $this->call("POST", "/customers/" . rawurlencode((string) $customer) . "/merge", ["customer_id" => $duplicate])["customer"];
    }
}
