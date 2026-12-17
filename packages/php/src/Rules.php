<?php

namespace ZeroDev\Kora;

class Rules extends Resource
{
    public function exclude(string $type = "ip"): array
    {
        return $this->client->call("POST", "/rules/me", ["type" => $type]);
    }
}
