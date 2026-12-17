from typing import Any, Dict, Optional, Union
from urllib.parse import quote

from .types import Page

class Listing:
    def __init__(self, transport: Any, path: str, rows: str):
        self.transport = transport
        self.path = path
        self.rows = rows

    def list(self, **query: Any) -> Page:
        data = self.transport.call("GET", f"/{self.path}", params={key: value for key, value in query.items() if value is not None})
        return Page(total=data["total"], rows=data[self.rows])

class Resource(Listing):
    def __init__(self, transport: Any, path: str, rows: str, single: str):
        super().__init__(transport, path, rows)
        self.single = single

    def _path(self, id: Union[int, str]) -> str:
        return f"/{self.path}/{quote(str(id), safe='')}"

    def get(self, id: Union[int, str]) -> Dict[str, Any]:
        return self.transport.call("GET", self._path(id))

    def create(self, **fields: Any) -> Dict[str, Any]:
        return self.transport.call("POST", f"/{self.path}", body=fields)[self.single]

    def update(self, id: Union[int, str], **fields: Any) -> Dict[str, Any]:
        return self.transport.call("PATCH", self._path(id), body=fields)[self.single]

    def delete(self, id: Union[int, str], force: bool = False) -> None:
        self.transport.call("DELETE", self._path(id), params={"force": "true"} if force else None)

class Rules(Resource):
    def exclude(self, type: str = "ip") -> Dict[str, Any]:
        return self.transport.call("POST", "/rules/me", body={"type": type})

class Whitelists(Resource):
    def entries(self, license: Union[int, str]) -> Page:
        data = self.transport.call("GET", "/licenses/whitelists", params={"license_id": license})
        return Page(total=data["total"], rows=data["whitelists"])

    def add(self, license: Union[int, str], group: str, value: str) -> Dict[str, Any]:
        return self.transport.call("POST", "/licenses/whitelists", body={"license_id": license, "group": group, "value": value})["entry"]

    def remove(self, entry: Union[int, str]) -> None:
        self.transport.call("DELETE", f"/licenses/whitelists/{quote(str(entry), safe='')}")

    def reset(self, license: Union[int, str], group: Optional[str] = None) -> None:
        self.transport.call("POST", "/licenses/whitelists/reset", body={"license_id": license} if group is None else {"license_id": license, "group": group})

    def attach(self, product: Union[int, str], group: str) -> Dict[str, Any]:
        return self.transport.call("POST", "/whitelists/attach", body={"product_id": product, "group": group})["product"]

    def detach(self, product: Union[int, str], group: str) -> Dict[str, Any]:
        return self.transport.call("POST", "/whitelists/detach", body={"product_id": product, "group": group})["product"]
