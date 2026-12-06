"""售前草稿可选对照共享目录。dual 只记录差异，不改原来的回答。"""
import json
import logging
import os
import urllib.request

log = logging.getLogger(__name__)


def maybe_shared_catalog(local):
    mode = os.getenv("SHOP_READ_MODE", "").strip()
    base = os.getenv("SHOP_PLATFORM_URL", "").strip().rstrip("/")
    if mode not in {"dual", "shared"} or not base:
        return local
    token = os.getenv("SHOP_SERVICE_TOKEN", "")
    request = urllib.request.Request(
        f"{base}/api/desk/catalog/presales",
        headers={"Authorization": f"Bearer {token}", "X-Shop-Caller": "desk"},
    )
    try:
        with urllib.request.urlopen(request, timeout=2) as response:
            payload = json.loads(response.read().decode("utf-8"))
        remote = local.__class__.model_validate(payload)
    except Exception as exc:
        log.warning("共享目录读不到: %s", type(exc).__name__)
        if mode == "shared":
            raise RuntimeError("共享目录暂时不可用") from exc
        return local
    if mode == "dual":
        local_prices = _prices(local)
        remote_prices = _prices(remote)
        if local_prices != remote_prices:
            log.warning("共享目录和售前目录的价格不一致: %s / %s", local_prices, remote_prices)
        return local
    return remote


def _prices(catalog) -> dict[str, str]:
    found = {}
    for product in catalog.products:
        for fact in product.facts:
            if getattr(fact.kind, "value", fact.kind) == "price":
                found[product.sku] = fact.value
    return found
