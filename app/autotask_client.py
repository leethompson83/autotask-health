from typing import Any
import httpx


class AutotaskClient:
    ZONE_INFO_URL = "https://webservices.autotask.net/ATServicesRest/V1.0/zoneInformation"

    def __init__(self, integration_code: str, username: str, secret: str) -> None:
        self.headers = {
            "ApiIntegrationCode": integration_code,
            "UserName": username,
            "Secret": secret,
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        self.username = username
        self._base_url: str | None = None
        self._client = httpx.Client(timeout=30.0)

    def get_base_url(self) -> str:
        if self._base_url:
            return self._base_url
        resp = self._client.get(
            self.ZONE_INFO_URL,
            params={"user": self.username},
        )
        resp.raise_for_status()
        data = resp.json()
        url = data["url"].rstrip("/")
        self._base_url = f"{url}/V1.0" if not url.endswith("/V1.0") else url
        return self._base_url

    def get_entity_fields(self, entity: str) -> list[dict[str, Any]]:
        base = self.get_base_url()
        resp = self._client.get(
            f"{base}/{entity}/entityInformation/fields",
            headers=self.headers,
        )
        resp.raise_for_status()
        return resp.json().get("fields", [])

    def query(
        self,
        entity: str,
        filters: list[dict[str, Any]],
        max_pages: int | None = None,
    ) -> list[dict[str, Any]]:
        base = self.get_base_url()
        url: str | None = f"{base}/{entity}/query"
        payload: dict[str, Any] = {"filter": filters}
        items: list[dict[str, Any]] = []
        pages = 0

        while url:
            resp = self._client.post(url, headers=self.headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            items.extend(data.get("items", []))
            pages += 1
            if max_pages and pages >= max_pages:
                break
            url = data.get("pageDetails", {}).get("nextPageUrl")

        return items

    def query_in_chunks(
        self,
        entity: str,
        field: str,
        values: list[Any],
        chunk_size: int = 50,
    ) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        unique_vals = list(dict.fromkeys(values))
        for i in range(0, len(unique_vals), chunk_size):
            batch = unique_vals[i : i + chunk_size]
            results.extend(self.query(entity, [{"op": "in", "field": field, "value": batch}]))
        return results

    def close(self) -> None:
        self._client.close()
