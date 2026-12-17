<?php

namespace ZeroDev\Kora;

class Whitelists extends Resource
{
    public function entries(int|string $license): array
    {
        $data = $this->client->call("GET", "/licenses/whitelists?" . http_build_query(["license_id" => $license]));
        return ["total" => $data["total"], "rows" => $data["whitelists"]];
    }

    public function add(int|string $license, string $group, string $value): array
    {
        return $this->client->call("POST", "/licenses/whitelists", ["license_id" => $license, "group" => $group, "value" => $value])["entry"];
    }

    public function remove(int|string $entry): void
    {
        $this->client->call("DELETE", "/licenses/whitelists/" . rawurlencode((string) $entry));
    }

    public function reset(int|string $license, ?string $group = null): void
    {
        $this->client->call("POST", "/licenses/whitelists/reset", $group === null ? ["license_id" => $license] : ["license_id" => $license, "group" => $group]);
    }

    public function attach(int|string $product, string $group): array
    {
        return $this->client->call("POST", "/whitelists/attach", ["product_id" => $product, "group" => $group])["product"];
    }

    public function detach(int|string $product, string $group): array
    {
        return $this->client->call("POST", "/whitelists/detach", ["product_id" => $product, "group" => $group])["product"];
    }
}
