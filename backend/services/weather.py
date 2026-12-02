"""Weather providers (v3.0.25) — live weather for the scene backdrop.

Three providers, one shared result shape:

    {condition, temperatureC, windSpeedKmh, windDirectionDeg}

condition is 'snow' | 'rain' | 'cloudy' | 'sunny' | 'storm' | None
(None = the provider returned a code we do not map — the caller falls
back to season-only, it never invents weather).

The condition mappings mirror frontend/src/utils/weather.js exactly —
the two files are the same contract in two languages; change one and
change the other. Open-Meteo WMO codes are the authoritative mapping;
the OpenWeatherMap id ranges and WeatherAPI code lists come from the
shared contract (OWM ranges verified against the official condition
code table: 200-232 thunderstorm, 300-321 drizzle, 500-531 rain,
600-622 snow, 701-781 atmosphere, 800 clear, 801-804 clouds).

Config lives in SystemSetting keys (see services/settings.py):
  weather_provider ("open-meteo" by default),
  weather_default_city (JSON location; absent = Tehran default),
  weather_api_key_openweathermap / weather_api_key_weatherapi.
Keys are NEVER logged and NEVER returned by any public view — only
``keysConfigured`` booleans leave the server.

Fallback chain (resolve_weather / get_current_weather): the configured
provider, then Open-Meteo (keyless, free), then season-only
({condition: None, source: 'season-only'}). The chain never raises.
"""
import json
import logging

import httpx
from sqlalchemy.orm import Session

from services.settings import get_setting_default, update_setting

logger = logging.getLogger(__name__)

_TIMEOUT = 8  # seconds per provider call (test endpoint contract)

TEHRAN_DEFAULT = {
    "name": "Tehran",
    "country": "Iran",
    "countryCode": "IR",
    "latitude": 35.6892,
    "longitude": 51.3890,
}

PROVIDERS = [
    {"id": "open-meteo", "name": "Open-Meteo", "needsKey": False, "free": True},
    {"id": "openweathermap", "name": "OpenWeatherMap", "needsKey": True, "free": False},
    {"id": "weatherapi", "name": "WeatherAPI", "needsKey": True, "free": False},
]

PROVIDER_IDS = tuple(p["id"] for p in PROVIDERS)

# Which stored key holds each provider's API key ("" = keyless).
_PROVIDER_KEY_SETTING = {
    "openweathermap": "weather_api_key_openweathermap",
    "weatherapi": "weather_api_key_weatherapi",
}

# --- Condition mappings (mirror frontend/src/utils/weather.js) -------------

_WMO_SUNNY = frozenset({0})
_WMO_CLOUDY = frozenset({1, 2, 45, 48, 3})
_WMO_RAIN = frozenset({51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82})
_WMO_SNOW = frozenset({71, 73, 75, 77, 85, 86})
_WMO_STORM = frozenset({95, 96, 99})

# WeatherAPI: thunder codes take precedence over rain/snow (1273/1276
# are rain+thunder, 1282 is snow+thunder).
_WEATHERAPI_STORM = frozenset({1087, 1273, 1276, 1282})
_WEATHERAPI_SUNNY = frozenset({1000})
_WEATHERAPI_CLOUDY = frozenset({1003, 1006, 1009, 1030, 1135, 1147})
_WEATHERAPI_RAIN = frozenset({
    1063, 1150, 1153, 1168, 1171, 1180, 1183, 1186, 1189, 1192, 1195,
    1198, 1201, 1240, 1243, 1246, 1273, 1276,
})
_WEATHERAPI_SNOW = frozenset({
    1066, 1069, 1072, 1114, 1117, 1204, 1207, 1210, 1213, 1216, 1219,
    1222, 1225, 1237, 1249, 1252, 1255, 1258, 1261, 1264, 1279, 1282,
})


class WeatherError(Exception):
    """A provider call failed. ``kind`` is one of 'invalid_key' (the
    provider rejected the key, HTTP 401/403), 'unreachable' (timeout,
    transport error, or a 5xx), or 'unknown' (anything else, e.g. a
    malformed payload or a 4xx that is not an auth rejection)."""

    def __init__(self, message: str, kind: str = "unknown"):
        super().__init__(message)
        self.kind = kind


def create_weather_client() -> httpx.Client:
    """Factory for the HTTP client (monkeypatch point for tests)."""
    return httpx.Client(trust_env=False, timeout=_TIMEOUT)


def _code_from_raw(raw, field: str):
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return int(raw)
    if isinstance(raw, dict) and isinstance(raw.get(field), (int, float)):
        return int(raw[field])
    return None


def normalize_condition(provider_id: str, raw) -> str | None:
    """Map one provider's raw condition code to a shared condition.
    ``raw`` is the numeric code, or the provider's raw weather object
    ({weather_code} / {id} / {code}). Unknown codes return None."""
    if provider_id == "open-meteo":
        code = _code_from_raw(raw, "weather_code")
        if code is None:
            return None
        if code in _WMO_SUNNY:
            return "sunny"
        if code in _WMO_CLOUDY:
            return "cloudy"
        if code in _WMO_RAIN:
            return "rain"
        if code in _WMO_SNOW:
            return "snow"
        if code in _WMO_STORM:
            return "storm"
        return None
    if provider_id == "openweathermap":
        code = _code_from_raw(raw, "id")
        if code is None:
            return None
        if 200 <= code <= 232:
            return "storm"
        if 300 <= code <= 321 or 500 <= code <= 531:
            return "rain"
        if 600 <= code <= 622:
            return "snow"
        if 701 <= code <= 781 or 801 <= code <= 804:
            return "cloudy"
        if code == 800:
            return "sunny"
        return None
    if provider_id == "weatherapi":
        code = _code_from_raw(raw, "code")
        if code is None:
            return None
        if code in _WEATHERAPI_STORM:
            return "storm"
        if code in _WEATHERAPI_SUNNY:
            return "sunny"
        if code in _WEATHERAPI_CLOUDY:
            return "cloudy"
        if code in _WEATHERAPI_RAIN:
            return "rain"
        if code in _WEATHERAPI_SNOW:
            return "snow"
        return None
    return None


def _num(value):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if n == n and n not in (float("inf"), float("-inf")) else None


def _raise_for_status(resp: httpx.Response, provider: str) -> None:
    status = resp.status_code
    if status in (401, 403):
        raise WeatherError(f"{provider} rejected the API key (HTTP {status})", "invalid_key")
    if status >= 500:
        raise WeatherError(f"{provider} returned HTTP {status}", "unreachable")
    if status >= 400:
        raise WeatherError(f"{provider} returned HTTP {status}", "unknown")


def _get(client: httpx.Client, url: str, provider: str) -> dict:
    """One GET with the shared error classification. Raises WeatherError."""
    try:
        resp = client.get(url)
    except httpx.TimeoutException as exc:
        raise WeatherError(f"{provider} timed out: {exc}", "unreachable") from exc
    except httpx.TransportError as exc:
        raise WeatherError(f"{provider} unreachable: {exc}", "unreachable") from exc
    _raise_for_status(resp, provider)
    try:
        return resp.json()
    except ValueError as exc:
        raise WeatherError(f"{provider} returned invalid JSON", "unknown") from exc


def fetch_weather(
    provider_id: str,
    location: dict,
    api_key: str | None = None,
    client: httpx.Client | None = None,
) -> dict:
    """One direct provider call. Returns {condition, temperatureC,
    windSpeedKmh, windDirectionDeg}. Raises WeatherError on any failure
    (callers own the fallback); raises ValueError for an unknown
    provider id or a missing key on a keyed provider."""
    latitude = location["latitude"]
    longitude = location["longitude"]
    own_client = client is None
    client = client or create_weather_client()
    try:
        if provider_id == "open-meteo":
            url = (
                "https://api.open-meteo.com/v1/forecast"
                f"?latitude={latitude}&longitude={longitude}"
                "&current=weather_code,temperature_2m,wind_speed_10m,wind_direction_10m"
            )
            data = _get(client, url, "Open-Meteo")
            current = data.get("current") if isinstance(data, dict) else None
            if not isinstance(current, dict) or not isinstance(
                current.get("weather_code"), (int, float)
            ):
                raise WeatherError("Open-Meteo response has no current weather_code")
            return {
                "condition": normalize_condition("open-meteo", current["weather_code"]),
                "temperatureC": _num(current.get("temperature_2m")),
                "windSpeedKmh": _num(current.get("wind_speed_10m")),
                "windDirectionDeg": _num(current.get("wind_direction_10m")),
            }
        if provider_id == "openweathermap":
            if not api_key:
                raise WeatherError("OpenWeatherMap needs an API key", "unknown")
            url = (
                "https://api.openweathermap.org/data/2.5/weather"
                f"?lat={latitude}&lon={longitude}&appid={api_key}&units=metric"
            )
            data = _get(client, url, "OpenWeatherMap")
            weather = data.get("weather") if isinstance(data, dict) else None
            first = weather[0] if isinstance(weather, list) and weather else None
            if not isinstance(first, dict) or not isinstance(first.get("id"), (int, float)):
                raise WeatherError("OpenWeatherMap response has no weather id")
            main = data.get("main") or {}
            wind = data.get("wind") or {}
            wind_ms = _num(wind.get("speed"))
            return {
                "condition": normalize_condition("openweathermap", first["id"]),
                "temperatureC": _num(main.get("temp")),
                # wind.speed is m/s; the shared shape is km/h.
                "windSpeedKmh": None if wind_ms is None else wind_ms * 3.6,
                "windDirectionDeg": _num(wind.get("deg")),
            }
        if provider_id == "weatherapi":
            if not api_key:
                raise WeatherError("WeatherAPI needs an API key", "unknown")
            url = (
                "https://api.weatherapi.com/v1/current.json"
                f"?key={api_key}&q={latitude},{longitude}"
            )
            data = _get(client, url, "WeatherAPI")
            current = data.get("current") if isinstance(data, dict) else None
            condition = current.get("condition") if isinstance(current, dict) else None
            if not isinstance(condition, dict) or not isinstance(
                condition.get("code"), (int, float)
            ):
                raise WeatherError("WeatherAPI response has no current condition code")
            return {
                "condition": normalize_condition("weatherapi", condition["code"]),
                "temperatureC": _num(current.get("temp_c")),
                "windSpeedKmh": _num(current.get("wind_kph")),
                "windDirectionDeg": _num(current.get("wind_degree")),
            }
        raise ValueError(f"Unknown weather provider: {provider_id!r}")
    finally:
        if own_client:
            client.close()


def resolve_weather(
    provider_id: str,
    location: dict,
    api_key: str | None = None,
    client: httpx.Client | None = None,
) -> dict:
    """Fallback chain: the configured provider, then Open-Meteo, then
    season-only ({condition: None, source: 'season-only'}). Never raises.
    ``api_key`` is the configured provider's key (Open-Meteo needs none)."""
    attempts = []
    if provider_id and provider_id != "open-meteo":
        attempts.append(provider_id)
    attempts.append("open-meteo")
    for attempt in attempts:
        try:
            result = fetch_weather(
                attempt, location,
                api_key if attempt == provider_id else None,
                client=client,
            )
            return {
                **result,
                "provider": attempt,
                "source": (
                    "fallback-open-meteo"
                    if attempt == "open-meteo" and provider_id not in (None, "", "open-meteo")
                    else "live"
                ),
            }
        except Exception as exc:  # noqa: BLE001 - any provider failure falls through
            logger.warning("Weather provider %s failed: %s", attempt, exc)
    return {
        "condition": None,
        "temperatureC": None,
        "windSpeedKmh": None,
        "windDirectionDeg": None,
        "provider": provider_id or "open-meteo",
        "source": "season-only",
    }


# --- Stored config -----------------------------------------------------------

def _validate_location(value) -> dict:
    if not isinstance(value, dict):
        raise ValueError("default_city must be an object")
    name = value.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("default_city.name must be a non-empty string")
    country = value.get("country", "")
    if not isinstance(country, str):
        raise ValueError("default_city.country must be a string")
    country_code = value.get("countryCode", "")
    if not isinstance(country_code, str):
        raise ValueError("default_city.countryCode must be a string")
    try:
        latitude = float(value.get("latitude"))
        longitude = float(value.get("longitude"))
    except (TypeError, ValueError):
        raise ValueError("default_city latitude/longitude must be numbers") from None
    if not -90 <= latitude <= 90:
        raise ValueError("default_city.latitude must be between -90 and 90")
    if not -180 <= longitude <= 180:
        raise ValueError("default_city.longitude must be between -180 and 180")
    return {
        "name": name.strip(),
        "country": country,
        "countryCode": country_code,
        "latitude": latitude,
        "longitude": longitude,
    }


def get_weather_config(db: Session) -> dict:
    """Public config view: provider + default city + per-provider
    ``keysConfigured`` flags. Key VALUES are never returned."""
    provider = get_setting_default(db, "weather_provider", "open-meteo") or "open-meteo"
    if provider not in PROVIDER_IDS:
        provider = "open-meteo"
    try:
        stored_city = json.loads(
            get_setting_default(db, "weather_default_city", "") or ""
        )
        default_city = _validate_location(stored_city)
    except (ValueError, TypeError):
        default_city = dict(TEHRAN_DEFAULT)
    return {
        "provider": provider,
        "default_city": default_city,
        "keysConfigured": {
            pid: bool(get_setting_default(db, key, ""))
            for pid, key in _PROVIDER_KEY_SETTING.items()
        },
    }


def set_weather_config(db: Session, payload: dict) -> dict:
    """Merge an admin update into the stored config. An empty-string key
    keeps the stored value; a non-empty key replaces it. Raises
    ValueError on any invalid value. Never returns key values."""
    if not isinstance(payload, dict):
        raise ValueError("weather config must be an object")
    for key in payload:
        if key not in (
            "provider",
            "default_city",
            "api_key_openweathermap",
            "api_key_weatherapi",
        ):
            raise ValueError(f"Unknown weather config field: {key!r}")
    provider = payload.get("provider")
    if provider is not None:
        if provider not in PROVIDER_IDS:
            raise ValueError(
                f"Unknown weather provider: {provider!r} — "
                f"expected one of {', '.join(PROVIDER_IDS)}"
            )
        update_setting(db, "weather_provider", provider)
    if "default_city" in payload and payload["default_city"] is not None:
        city = _validate_location(payload["default_city"])
        update_setting(db, "weather_default_city", json.dumps(city))
    for field, setting_key in (
        ("api_key_openweathermap", "weather_api_key_openweathermap"),
        ("api_key_weatherapi", "weather_api_key_weatherapi"),
    ):
        if field in payload and payload[field] not in (None, ""):
            update_setting(db, setting_key, str(payload[field]))
    return get_weather_config(db)


def get_current_weather(
    db: Session,
    latitude: float,
    longitude: float,
    client: httpx.Client | None = None,
) -> dict:
    """Backend proxy for live weather: the configured provider + saved
    key, with the fallback chain. Never raises; the worst case is
    season-only."""
    cfg = get_weather_config(db)
    provider = cfg["provider"]
    api_key = None
    key_setting = _PROVIDER_KEY_SETTING.get(provider)
    if key_setting:
        api_key = get_setting_default(db, key_setting, "") or None
    return resolve_weather(
        provider,
        {"latitude": latitude, "longitude": longitude},
        api_key=api_key,
        client=client,
    )


def test_weather_config(db: Session, client: httpx.Client | None = None) -> dict:
    """Test the saved config against the default city. Returns
    {ok, provider, condition, temperatureC, windSpeedKmh,
    windDirectionDeg} or {ok: False, error} where error is
    'invalid_key' | 'unreachable' | 'no_key' | 'unknown'. Never logs or
    returns keys."""
    cfg = get_weather_config(db)
    provider = cfg["provider"]
    city = cfg["default_city"]
    api_key = None
    key_setting = _PROVIDER_KEY_SETTING.get(provider)
    if key_setting:
        api_key = get_setting_default(db, key_setting, "") or None
        if not api_key:
            return {"ok": False, "error": "no_key", "provider": provider}
    try:
        result = fetch_weather(provider, city, api_key=api_key, client=client)
    except WeatherError as exc:
        logger.warning("Weather test failed (%s): %s", provider, exc)
        return {"ok": False, "error": exc.kind, "provider": provider}
    except Exception as exc:  # noqa: BLE001 - test must report, never raise
        logger.warning("Weather test failed (%s): %s", provider, exc)
        return {"ok": False, "error": "unknown", "provider": provider}
    return {"ok": True, "provider": provider, **result}
