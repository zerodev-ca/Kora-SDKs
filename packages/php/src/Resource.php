<?php

namespace ZeroDev\Kora;

class Resource extends Listing
{
    public function __construct(Client $client, string $path, string $rows, private string $single)
    {
        parent::__construct($client, $path, $rows);
    }

    private function item(int|string $id): string
    {
        return "/{$this->path}/" . rawurlencode((string) $id);
    }

    public function get(int|string $id): array
    {
        return $this->client->call("GET", $this->item($id));
    }

    public function create(array $fields): array
    {
        return $this->client->call("POST", "/{$this->path}", $fields)[$this->single];
    }

    public function update(int|string $id, array $fields): array
    {
        return $this->client->call("PATCH", $this->item($id), $fields)[$this->single];
    }

    public function delete(int|string $id, bool $force = false): void
    {
        $this->client->call("DELETE", $this->item($id) . ($force ? "?force=true" : ""));
    }
}
