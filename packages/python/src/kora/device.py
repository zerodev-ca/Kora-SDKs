import hashlib
import os
import re
import secrets
import subprocess
import sys

from .error import KoraError

class Device:
    def _mac(self) -> str:
        try:
            output = subprocess.run(["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], capture_output=True, text=True, check=True).stdout
        except (OSError, subprocess.SubprocessError):
            return ""
        match = re.search(r'"IOPlatformUUID" = "([^"]+)"', output)
        return match.group(1) if match else ""

    def _windows(self) -> str:
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography", 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
                return str(winreg.QueryValueEx(key, "MachineGuid")[0])
        except OSError:
            return ""

    def _linux(self) -> str:
        if any(os.path.exists(path) for path in ("/.dockerenv", "/run/.containerenv")):
            return ""
        for path in ("/etc/machine-id", "/var/lib/dbus/machine-id"):
            try:
                with open(path, encoding="utf-8") as file:
                    text = file.read().strip()
            except OSError:
                continue
            if re.fullmatch(r"[0-9a-f]{32}", text):
                return text
        return ""

    def _machine(self) -> str:
        if sys.platform == "darwin":
            return self._mac()
        if sys.platform == "win32":
            return self._windows()
        return self._linux()

    def _saved(self, folder: str) -> str:
        path = os.path.join(folder, ".kora-device")
        try:
            if os.path.exists(path):
                with open(path, encoding="utf-8") as file:
                    text = file.read().strip()
                if re.fullmatch(r"[0-9a-f]{32}", text):
                    return text
            id = secrets.token_hex(16)
            with open(path, "w", encoding="utf-8") as file:
                file.write(id)
            return id
        except OSError as error:
            raise KoraError(f"This machine has no ID and {path} could not be saved", 0) from error

    def id(self, folder: str) -> str:
        machine = self._machine()
        return hashlib.sha256(f"kora:{machine}".encode("utf-8")).hexdigest()[:32] if machine else self._saved(folder)
