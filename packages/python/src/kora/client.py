import base64
import hashlib
import json
import os
import re
import secrets
import shutil
from datetime import datetime, timezone
from typing import Any, Dict, Optional, Union
from urllib.parse import quote, urlparse

import requests

from .device import Device
from .error import KoraError
from .resource import Listing, Resource, Rules, Whitelists
from .signature import Signature
from .types import DeactivationResponse, ValidationResponse

def _secure(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme == "https":
        return
    if parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1"):
        return
    raise KoraError(f"Kora url must use https (http is allowed only for localhost): {url}", 0)

class Client:
    def __init__(self, url: str, api_key: Optional[str] = None, product: Optional[str] = None, public_key: Optional[str] = None, timeout_sec: float = 15.0, device: bool = False, folder: Optional[str] = None):
        _secure(url)
        self.url = re.sub(r"/api/v1$", "", url.rstrip("/"))
        self.api_key = api_key
        self.product = product
        self.public_key = public_key
        self.timeout_sec = timeout_sec
        self.use_device = device
        self.folder = folder
        self.signature = Signature()
        self.licenses = Resource(self, "licenses", "licenses", "license")
        self.products = Resource(self, "products", "products", "product")
        self.customers = Resource(self, "customers", "customers", "customer")
        self.addons = Resource(self, "addons", "addons", "addon")
        self.policies = Resource(self, "policies", "policies", "policy")
        self.rules = Rules(self, "rules", "rules", "rule")
        self.whitelists = Whitelists(self, "whitelists/groups", "groups", "group")
        self.validations = Listing(self, "validations", "validations")
        self.statuses = Listing(self, "statuses", "statuses")

    def _send(self, method: str, path: str, body: Optional[Dict[str, Any]] = None, params: Optional[Dict[str, Any]] = None) -> requests.Response:
        headers = {"Accept": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return requests.request(method, f"{self.url}/api/v1{path}", json=body, params=params, headers=headers, timeout=self.timeout_sec)

    def _data(self, response: requests.Response) -> Dict[str, Any]:
        try:
            data = response.json()
        except ValueError:
            return {}
        return data if isinstance(data, dict) else {}

    def _fail(self, response: requests.Response) -> None:
        error = self._data(response).get("error")
        raise KoraError(error if isinstance(error, str) else f"Kora answered with status {response.status_code}", response.status_code)

    def call(self, method: str, path: str, body: Optional[Dict[str, Any]] = None, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        response = self._send(method, path, body, params)
        if response.status_code >= 400:
            self._fail(response)
        return self._data(response)

    def _check(self, path: str, body: Dict[str, Any]) -> Dict[str, Any]:
        if not self.public_key:
            raise KoraError("A public_key is required to verify Kora responses", 0)
        nonce = secrets.token_hex(16)
        sent = {**({"hwid": self.device()} if self.use_device else {}), **body, "nonce": nonce}
        response = self._send("POST", path, sent)
        if response.status_code == 429 or response.status_code >= 500:
            self._fail(response)
        if not self.signature.verify(response.text, response.headers.get("x-kora-signature"), self.public_key):
            raise KoraError("Response signature verification failed", response.status_code)
        data = self._data(response)
        if data.get("nonce") != nonce:
            raise KoraError("Response does not match this request. Kora may need an update", response.status_code)
        if "hwid" in data and data["hwid"] != sent.get("hwid"):
            raise KoraError("Response was made for another device", response.status_code)
        return data

    def device(self) -> str:
        return Device().id(self.folder if self.folder is not None else os.getcwd())

    def has(self, license: Optional[Dict[str, Any]], addon: str) -> bool:
        if license is None:
            return False
        if "addon_codes" in license:
            return addon in license["addon_codes"]
        return any(isinstance(entry, dict) and entry.get("code") == addon for entry in license["addons"])

    def _body(self, key: str, product: Optional[str], fields: Dict[str, Any]) -> Dict[str, Any]:
        name = product if product is not None else self.product
        return {**fields, "license_key": key, **({"product_name": name} if name is not None else {})}

    def _validation(self, data: Dict[str, Any]) -> ValidationResponse:
        return ValidationResponse(valid=data["valid"] is True, code=data["code"], message=data["message"], license=data["license"], timestamp=data["timestamp"])

    def validate(self, key: str, product: Optional[str] = None, **fields: Any) -> ValidationResponse:
        return self._validation(self._check("/licenses/validate", self._body(key, product, fields)))

    def activate(self, key: str, product: Optional[str] = None, **fields: Any) -> ValidationResponse:
        return self._validation(self._check("/licenses/activate", self._body(key, product, fields)))

    def deactivate(self, key: str, **fields: Any) -> DeactivationResponse:
        data = self._check("/licenses/deactivate", {**fields, "license_key": key})
        return DeactivationResponse(success=data["success"] is True, code=data["code"], message=data["message"], removed=data["removed"], timestamp=data["timestamp"])

    def file(self, id: Union[int, str]) -> str:
        response = self._send("GET", f"/licenses/{quote(str(id), safe='')}/file")
        if response.status_code >= 400:
            self._fail(response)
        return response.text.strip()

    def offline(self, file: str) -> Dict[str, Any]:
        if not self.public_key:
            raise KoraError("A public_key is required to read offline licenses", 0)
        parts = file.strip().split(".")
        if len(parts) != 2:
            raise KoraError("Offline license file is malformed", 0)
        payload = base64.urlsafe_b64decode(parts[0] + "=" * (-len(parts[0]) % 4)).decode("utf-8")
        signature = base64.b64encode(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4))).decode("ascii")
        if not self.signature.verify(payload, signature, self.public_key):
            raise KoraError("Offline license signature verification failed", 0)
        license = json.loads(payload)
        now = datetime.now(timezone.utc)
        if datetime.fromisoformat(license["refresh_after"].replace("Z", "+00:00")) < now:
            raise KoraError("Offline license needs a refresh", 0)
        if license["expires_at"] is not None and datetime.fromisoformat(license["expires_at"].replace("Z", "+00:00")) < now:
            raise KoraError("Offline license expired", 0)
        return license

    def forward(self, id: str, data: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        response = self._send("POST", f"/forward/{quote(id, safe='')}", data if data is not None else {})
        signature = response.headers.get("x-kora-signature")
        if self.public_key and signature and not self.signature.verify(response.text, signature, self.public_key):
            raise KoraError("Response signature verification failed", response.status_code)
        if response.status_code >= 400:
            parsed = self._data(response)
            message = parsed.get("message")
            raise KoraError(message if isinstance(message, str) else parsed.get("error") if isinstance(parsed.get("error"), str) else f"Kora answered with status {response.status_code}", response.status_code)
        return self._data(response)

    def latest(self, product: Optional[str] = None, channel: Optional[str] = None) -> Dict[str, Any]:
        name = product if product is not None else self.product
        params: Dict[str, Any] = {}
        if name is not None:
            params["product_name"] = name
        if channel is not None:
            params["channel"] = channel
        return self.call("GET", "/downloads/latest", params=params if params else None)

    def update(self, path: str, current: Optional[str] = None, product: Optional[str] = None, info: Optional[Dict[str, Any]] = None, channel: Optional[str] = None) -> Dict[str, Any]:
        meta = info if info is not None else self.latest(product, channel)
        if current is not None and current == meta["version"]:
            return {"updated": False, "version": meta["version"], "path": path}
        _secure(meta["download"])
        algorithm = "sha256" if meta.get("sha256") else "md5" if meta.get("md5") else None
        if algorithm is None:
            raise KoraError("Update metadata has no checksum to verify", 0)
        response = requests.get(meta["download"], timeout=self.timeout_sec)
        if response.status_code >= 400:
            raise KoraError(f"Downloading the update failed with status {response.status_code}", response.status_code)
        content = response.content
        expected = meta["sha256"] if algorithm == "sha256" else meta["md5"]
        if hashlib.new(algorithm, content).hexdigest().lower() != expected.lower():
            raise KoraError(f"Update {algorithm} checksum did not match", 0)
        temp = f"{path}.kora-new"
        backup = f"{path}.kora-old"
        with open(temp, "wb") as handle:
            handle.write(content)
        had = os.path.exists(path)
        try:
            if had:
                shutil.copymode(path, temp)
                os.replace(path, backup)
            os.replace(temp, path)
        except OSError as error:
            if os.path.exists(temp):
                os.remove(temp)
            if had and not os.path.exists(path) and os.path.exists(backup):
                os.replace(backup, path)
            raise KoraError(f"Applying the update failed: {error}", 0)
        try:
            if had:
                os.remove(backup)
        except OSError:
            return {"updated": True, "version": meta["version"], "path": path}
        return {"updated": True, "version": meta["version"], "path": path}

    def fields(self) -> Dict[str, Any]:
        data = self.call("GET", "/fields")
        return {"name_format": data["name_format"], "notes": data["notes"], "total": data["total"], "fields": data["fields"]}

    def merge(self, customer: Union[int, str], duplicate: Union[int, str]) -> Dict[str, Any]:
        return self.call("POST", f"/customers/{quote(str(customer), safe='')}/merge", {"customer_id": duplicate})["customer"]
