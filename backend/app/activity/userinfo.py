"""Определение IP, гео и устройства клиента для журналов."""
import asyncio
import ipaddress
import json
import re
import time
import urllib.request
from typing import Mapping

# Кэш гео-данных: ip -> (timestamp, data)
_GEO_CACHE: dict[str, tuple[float, dict]] = {}
_GEO_TTL = 60 * 60 * 6  # 6 часов

_PRIVATE_PREFIXES = (
    "10.", "127.", "192.168.", "172.16.", "172.17.", "172.18.", "172.19.",
    "172.20.", "172.21.", "172.22.", "172.23.", "172.24.", "172.25.", "172.26.",
    "172.27.", "172.28.", "172.29.", "172.30.", "172.31.", "::1", "fc", "fd",
)


def get_client_ip(request) -> str | None:
    """Реальный IP с учётом прокси/CDN."""
    headers = request.headers
    for name in ("cf-connecting-ip", "true-client-ip", "x-real-ip", "x-client-ip"):
        value = headers.get(name)
        if value:
            return value.strip()
    forwarded = headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else None


def is_private_ip(ip: str | None) -> bool:
    if not ip:
        return True
    return ip.startswith(_PRIVATE_PREFIXES)


def geo_from_headers(headers: Mapping[str, str]) -> dict:
    """Гео из заголовков CDN (Cloudflare, Vercel и т.п.) — без сетевых запросов."""
    def first(*names):
        for name in names:
            value = headers.get(name)
            if value:
                return value.strip()
        return None

    country = first(
        "cf-ipcountry", "x-vercel-ip-country", "x-country-code",
        "x-geo-country", "x-appengine-country",
    )
    region = first(
        "x-vercel-ip-country-region", "cf-region", "x-geo-region",
        "x-appengine-region",
    )
    city = first(
        "x-vercel-ip-city", "cf-ipcity", "x-geo-city", "x-appengine-city",
    )
    return {
        "country": country,
        "region": region,
        "city": city,
    }


_UA_BOT = re.compile(r"(bot|crawler|spider|slurp|curl|wget|python|httpx|headless)", re.I)
_UA_TABLET = re.compile(r"(ipad|tablet|kindle|playbook|silk)", re.I)
_UA_MOBILE = re.compile(r"(mobile|iphone|ipod|android.*mobile|windows phone)", re.I)


def parse_user_agent(user_agent: str | None) -> dict:
    """Разбирает User-Agent на устройство, ОС и браузер."""
    ua = (user_agent or "").strip()
    if not ua:
        return {"device_type": None, "device_name": None, "os": None, "browser": None}

    if _UA_BOT.search(ua):
        device_type = "bot"
    elif _UA_TABLET.search(ua):
        device_type = "tablet"
    elif _UA_MOBILE.search(ua):
        device_type = "mobile"
    else:
        device_type = "desktop"

    # ОС
    os_name = None
    if re.search(r"Windows NT", ua):
        os_name = "Windows"
    elif re.search(r"iPhone|iPad|iPod", ua):
        os_name = "iOS"
    elif re.search(r"Android", ua):
        os_name = "Android"
    elif re.search(r"Mac OS X", ua):
        os_name = "macOS"
    elif re.search(r"CrOS", ua):
        os_name = "ChromeOS"
    elif re.search(r"Linux", ua):
        os_name = "Linux"

    # Браузер
    browser = None
    for pattern, name in (
        (r"Edg/", "Edge"),
        (r"OPR/|Opera", "Opera"),
        (r"YaBrowser/", "Yandex Browser"),
        (r"Firefox/", "Firefox"),
        (r"Chrome/", "Chrome"),
        (r"Safari/", "Safari"),
    ):
        if re.search(pattern, ua):
            browser = name
            break

    # Название устройства (для мобильных)
    device_name = None
    m = re.search(r"\((?:Linux; Android [^;]+;|iPhone;|iPad;)\s*([^;)]+)", ua)
    if m:
        device_name = m.group(1).strip()[:80]
    elif device_type == "desktop" and os_name:
        device_name = f"{os_name} {browser or ''}".strip()

    return {
        "device_type": device_type,
        "device_name": device_name,
        "os": os_name,
        "browser": browser,
    }


def _lookup_geo_sync(ip: str) -> dict:
    url = f"https://ipwho.is/{ip}?fields=success,country,region,city,connection"
    try:
        with urllib.request.urlopen(url, timeout=2.0) as response:
            data = json.loads(response.read().decode("utf-8", "ignore"))
        if not data.get("success"):
            return {}
        return {
            "country": data.get("country"),
            "region": data.get("region"),
            "city": data.get("city"),
        }
    except Exception:
        return {}


async def lookup_geo(ip: str | None) -> dict:
    """Гео по IP с кэшем. Ошибки сети не влияют на работу приложения."""
    try:
        address = ipaddress.ip_address(ip) if ip else None
    except ValueError:
        address = None

    if not address or address.is_private or address.is_loopback or address.is_link_local or not address.is_global:
        return {"country": "Локальная сеть", "region": None, "city": None}

    now = time.time()
    cached = _GEO_CACHE.get(ip)
    if cached and now - cached[0] < _GEO_TTL:
        return cached[1]

    data = await asyncio.to_thread(_lookup_geo_sync, ip)
    _GEO_CACHE[ip] = (now, data)
    return data


async def resolve_geo(ip: str | None, headers: Mapping[str, str]) -> dict:
    """Сначала заголовки CDN, затем (если нужно) внешний гео-сервис."""
    geo = geo_from_headers(headers)
    if not geo.get("country"):
        from app.config import settings
        if getattr(settings, "geoip_enabled", True):
            geo = {**geo, **{k: v for k, v in (await lookup_geo(ip)).items() if v}}
    if not geo.get("country"):
        geo["country"] = "Неизвестно"
    return geo
