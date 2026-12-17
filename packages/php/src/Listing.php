<?php

namespace ZeroDev\Kora;

class Listing
{
    public function __construct(protected Client $client, protected string $path, protected string $rows)
    {
    }

    public function list(array $query = []): array
    {
        $data = $this->client->call("GET", "/{$this->path}" . ($query ? "?" . http_build_query($query) : ""));
        return ["total" => $data["total"], "rows" => $data[$this->rows]];
    }
}
