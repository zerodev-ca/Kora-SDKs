import { execFileSync } from "child_process";
import { createHash, randomBytes } from "crypto";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { KoraError } from "./error.js";

export class Device {
    private read(command: string, args: string[], pattern: RegExp): string {
        try {
            const match = execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).match(pattern);
            return match ? match[1] : "";
        } catch {
            return "";
        }
    }

    private linux(): string {
        if (["/.dockerenv", "/run/.containerenv"].some(file => existsSync(file))) return "";
        for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
            try {
                const text = readFileSync(file, "utf8").trim();
                if (/^[0-9a-f]{32}$/.test(text)) return text;
            } catch {
                continue;
            }
        }
        return "";
    }

    private machine(): string {
        switch (process.platform) {
            case "darwin":
                return this.read("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], /"IOPlatformUUID" = "([^"]+)"/);
            case "win32":
                return this.read("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], /MachineGuid\s+REG_SZ\s+(\S+)/);
            default:
                return this.linux();
        }
    }

    private saved(folder: string): string {
        const file = join(folder, ".kora-device");
        try {
            const text = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
            if (/^[0-9a-f]{32}$/.test(text)) return text;
            const id = randomBytes(16).toString("hex");
            writeFileSync(file, id, "utf8");
            return id;
        } catch {
            throw new KoraError(`This machine has no ID and ${file} could not be saved`, 0);
        }
    }

    id(folder: string): string {
        const machine = this.machine();
        return machine ? createHash("sha256").update(`kora:${machine}`).digest("hex").slice(0, 32) : this.saved(folder);
    }
}
