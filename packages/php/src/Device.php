<?php

namespace ZeroDev\Kora;

class Device
{
    private function read(string $command, string $pattern): string
    {
        if (!function_exists("shell_exec")) {
            return "";
        }
        return preg_match($pattern, (string) shell_exec($command), $match) === 1 ? $match[1] : "";
    }

    private function linux(): string
    {
        if (@file_exists("/.dockerenv") || @file_exists("/run/.containerenv")) {
            return "";
        }
        foreach (["/etc/machine-id", "/var/lib/dbus/machine-id"] as $file) {
            $text = @is_readable($file) ? trim((string) @file_get_contents($file)) : "";
            if (preg_match("/^[0-9a-f]{32}$/", $text) === 1) {
                return $text;
            }
        }
        return "";
    }

    private function machine(): string
    {
        switch (PHP_OS_FAMILY) {
            case "Darwin":
                return $this->read("/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice", '/"IOPlatformUUID" = "([^"]+)"/');
            case "Windows":
                return $this->read('reg query HKLM\\SOFTWARE\\Microsoft\\Cryptography /v MachineGuid', '/MachineGuid\s+REG_SZ\s+(\S+)/');
            default:
                return $this->linux();
        }
    }

    private function saved(string $folder): string
    {
        $file = rtrim($folder, "/\\") . "/.kora-device";
        $text = @is_readable($file) ? trim((string) @file_get_contents($file)) : "";
        if (preg_match("/^[0-9a-f]{32}$/", $text) === 1) {
            return $text;
        }
        $id = bin2hex(random_bytes(16));
        if (@file_put_contents($file, $id, LOCK_EX) === false) {
            throw new KoraException("This machine has no ID and {$file} could not be saved");
        }
        return $id;
    }

    public function id(string $folder): string
    {
        $machine = $this->machine();
        return $machine !== "" ? substr(hash("sha256", "kora:{$machine}"), 0, 32) : $this->saved($folder);
    }
}
