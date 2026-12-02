"""Weather / season logic (v3.0.25): provider normalisation, typed
weather-config endpoints, masking, test-connection and the fallback
chain.

HTTP is MOCKED here (no real provider calls) — the service itself makes
real httpx calls in production. The fake client follows the
test_sms_ippanel.py pattern: scripted responses per URL suffix.
"""
import json

import httpx
import pytest

from services import weather as weather_service

TEHRAN = {"latitude": 35.6892, "longitude": 51.3890}


class FakeResp:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class FakeClient:
    """Records every call; returns scripted responses per URL suffix."""

    def __init__(self, routes):
        self.routes = routes  # {url_suffix: FakeResp | callable}
        self.calls = []

    def get(self, url, **kwargs):
        self.calls.append(("GET", url, kwargs))
        for suffix, resp in self.routes.items():
            if url.endswith(suffix) or suffix in url:
                return resp(self, kwargs) if callable(resp) else resp
        return FakeResp(404, {})

    def close(self):
        pass


def _manager_headers(client, auth_headers):
    client.post(
        "/api/users",
        json={"email": "manager@example.com", "password": "managerpass123", "role": "manager"},
        headers=auth_headers,
    )
    resp = client.post(
        "/api/auth/login",
        json={"email": "manager@example.com", "password": "managerpass123"},
    )
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _put_weather(client, headers, payload):
    return client.put("/api/settings/weather-config", json=payload, headers=headers)


def _open_meteo_ok(code=0, temp=22.5, wind_speed=10.0, wind_dir=270):
    return FakeResp(200, {
        "current": {
            "weather_code": code,
            "temperature_2m": temp,
            "wind_speed_10m": wind_speed,
            "wind_direction_10m": wind_dir,
        }
    })


def _owm_ok(code=800, temp=20.0, wind_ms=10.0, wind_deg=180):
    return FakeResp(200, {
        "weather": [{"id": code}],
        "main": {"temp": temp},
        "wind": {"speed": wind_ms, "deg": wind_deg},
    })


def _weatherapi_ok(code=1000, temp=21.0, wind_kph=15.0, wind_deg=90):
    return FakeResp(200, {
        "current": {
            "condition": {"code": code},
            "temp_c": temp,
            "wind_kph": wind_kph,
            "wind_degree": wind_deg,
        }
    })


# --- normalisation ---------------------------------------------------------

@pytest.mark.parametrize("code,expected", [
    (0, "sunny"),
    (1, "cloudy"), (2, "cloudy"), (3, "cloudy"), (45, "cloudy"), (48, "cloudy"),
    (51, "rain"), (53, "rain"), (55, "rain"), (56, "rain"), (57, "rain"),
    (61, "rain"), (63, "rain"), (65, "rain"), (66, "rain"), (67, "rain"),
    (80, "rain"), (81, "rain"), (82, "rain"),
    (71, "snow"), (73, "snow"), (75, "snow"), (77, "snow"), (85, "snow"), (86, "snow"),
    (95, "storm"), (96, "storm"), (99, "storm"),
    (4, None), (100, None),
])
def test_normalize_open_meteo_wmo(code, expected):
    assert weather_service.normalize_condition("open-meteo", code) == expected
    # The raw-object form maps the same way.
    assert weather_service.normalize_condition("open-meteo", {"weather_code": code}) == expected


@pytest.mark.parametrize("code,expected", [
    (200, "storm"), (232, "storm"), (211, "storm"),
    (300, "rain"), (321, "rain"), (500, "rain"), (531, "rain"),
    (600, "snow"), (622, "snow"), (611, "snow"),
    (701, "cloudy"), (781, "cloudy"),
    (800, "sunny"),
    (801, "cloudy"), (804, "cloudy"),
    (900, None),
])
def test_normalize_openweathermap(code, expected):
    assert weather_service.normalize_condition("openweathermap", code) == expected
    assert weather_service.normalize_condition("openweathermap", {"id": code}) == expected


@pytest.mark.parametrize("code,expected", [
    (1000, "sunny"),
    (1003, "cloudy"), (1006, "cloudy"), (1009, "cloudy"), (1030, "cloudy"),
    (1135, "cloudy"), (1147, "cloudy"),
    (1063, "rain"), (1180, "rain"), (1195, "rain"), (1246, "rain"),
    (1066, "snow"), (1114, "snow"), (1225, "snow"), (1279, "snow"),
    # Thunder takes precedence over rain/snow.
    (1087, "storm"), (1273, "storm"), (1276, "storm"), (1282, "storm"),
    (9999, None),
])
def test_normalize_weatherapi(code, expected):
    assert weather_service.normalize_condition("weatherapi", code) == expected
    assert weather_service.normalize_condition("weatherapi", {"code": code}) == expected


def test_normalize_unknown_provider_is_none():
    assert weather_service.normalize_condition("nope", 0) is None


# --- direct provider calls (mocked httpx) ----------------------------------

def test_fetch_open_meteo_maps_fields():
    fake = FakeClient({"open-meteo.com": _open_meteo_ok(code=71, temp=-3.0, wind_speed=12.0, wind_dir=45)})
    result = weather_service.fetch_weather("open-meteo", TEHRAN, client=fake)
    assert result == {
        "condition": "snow", "temperatureC": -3.0,
        "windSpeedKmh": 12.0, "windDirectionDeg": 45,
    }


def test_fetch_openweathermap_converts_wind_ms_to_kmh():
    fake = FakeClient({"openweathermap.org": _owm_ok(code=500, wind_ms=10.0)})
    result = weather_service.fetch_weather("openweathermap", TEHRAN, api_key="K", client=fake)
    assert result["condition"] == "rain"
    assert result["windSpeedKmh"] == pytest.approx(36.0)


def test_fetch_weatherapi_maps_fields():
    fake = FakeClient({"weatherapi.com": _weatherapi_ok(code=1273, wind_kph=44.0)})
    result = weather_service.fetch_weather("weatherapi", TEHRAN, api_key="K", client=fake)
    assert result["condition"] == "storm"
    assert result["windSpeedKmh"] == 44.0


def test_fetch_openweathermap_without_key_raises():
    with pytest.raises(weather_service.WeatherError):
        weather_service.fetch_weather("openweathermap", TEHRAN, client=FakeClient({}))


def test_fetch_invalid_key_classified():
    fake = FakeClient({"openweathermap.org": FakeResp(401, {"message": "Invalid API key"})})
    with pytest.raises(weather_service.WeatherError) as excinfo:
        weather_service.fetch_weather("openweathermap", TEHRAN, api_key="BAD", client=fake)
    assert excinfo.value.kind == "invalid_key"


def test_fetch_timeout_is_unreachable():
    def _boom(client, kwargs):
        raise httpx.TimeoutException("timed out")

    fake = FakeClient({"open-meteo.com": _boom})
    with pytest.raises(weather_service.WeatherError) as excinfo:
        weather_service.fetch_weather("open-meteo", TEHRAN, client=fake)
    assert excinfo.value.kind == "unreachable"


# --- config endpoints ------------------------------------------------------

def test_weather_config_defaults(client, auth_headers):
    resp = client.get("/api/settings/weather-config", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["provider"] == "open-meteo"
    assert body["default_city"]["name"] == "Tehran"
    assert body["default_city"]["latitude"] == pytest.approx(35.6892)
    assert body["default_city"]["longitude"] == pytest.approx(51.3890)
    assert body["keysConfigured"] == {"openweathermap": False, "weatherapi": False}


def test_weather_config_put_bad_provider_400(client, auth_headers):
    resp = _put_weather(client, auth_headers, {"provider": "accuweather"})
    assert resp.status_code == 400, resp.text


def test_weather_config_put_bad_latitude_400(client, auth_headers):
    resp = _put_weather(client, auth_headers, {
        "default_city": {"name": "Nowhere", "country": "", "latitude": 200, "longitude": 0},
    })
    assert resp.status_code == 400, resp.text


def test_weather_config_put_bad_longitude_400(client, auth_headers):
    resp = _put_weather(client, auth_headers, {
        "default_city": {"name": "Nowhere", "country": "", "latitude": 0, "longitude": -200},
    })
    assert resp.status_code == 400, resp.text


def test_weather_config_put_missing_city_name_400(client, auth_headers):
    resp = _put_weather(client, auth_headers, {
        "default_city": {"name": "  ", "country": "", "latitude": 0, "longitude": 0},
    })
    assert resp.status_code == 400, resp.text


def test_weather_config_put_non_main_admin_403(client, auth_headers):
    manager = _manager_headers(client, auth_headers)
    resp = _put_weather(client, manager, {"provider": "weatherapi"})
    assert resp.status_code == 403, resp.text


def test_weather_config_get_allowed_for_manager(client, auth_headers):
    manager = _manager_headers(client, auth_headers)
    resp = client.get("/api/settings/weather-config", headers=manager)
    assert resp.status_code == 200, resp.text


def test_weather_config_put_roundtrip_and_key_kept_on_empty(client, auth_headers):
    resp = _put_weather(client, auth_headers, {
        "provider": "openweathermap",
        "default_city": {"name": "Paris", "country": "France", "countryCode": "FR",
                         "latitude": 48.8566, "longitude": 2.3522},
        "api_key_openweathermap": "OWM-SECRET-1",
    })
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["provider"] == "openweathermap"
    assert body["default_city"]["name"] == "Paris"
    assert body["keysConfigured"] == {"openweathermap": True, "weatherapi": False}
    # Empty-string key keeps the stored one.
    resp = _put_weather(client, auth_headers, {"api_key_openweathermap": ""})
    assert resp.status_code == 200, resp.text
    assert resp.json()["keysConfigured"]["openweathermap"] is True
    # Replacing the key keeps it configured.
    resp = _put_weather(client, auth_headers, {"api_key_openweathermap": "OWM-SECRET-2"})
    assert resp.json()["keysConfigured"]["openweathermap"] is True


def test_weather_keys_never_exposed(client, auth_headers):
    _put_weather(client, auth_headers, {
        "provider": "weatherapi",
        "api_key_openweathermap": "OWM-SECRET-1",
        "api_key_weatherapi": "WAPI-SECRET-2",
    })
    for url in (
        "/api/settings/weather-config",
        "/api/settings",
    ):
        resp = client.get(url, headers=auth_headers)
        assert resp.status_code == 200, resp.text
        assert "OWM-SECRET-1" not in json.dumps(resp.json())
        assert "WAPI-SECRET-2" not in json.dumps(resp.json())
    # The generic list never carries the key settings at all.
    settings = client.get("/api/settings", headers=auth_headers).json()
    assert "weather_api_key_openweathermap" not in settings
    assert "weather_api_key_weatherapi" not in settings
    # …nor the single-key read (indistinguishable from missing).
    assert client.get("/api/settings/weather_api_key_openweathermap",
                      headers=auth_headers).status_code == 404
    assert client.get("/api/settings/weather_api_key_weatherapi",
                      headers=auth_headers).status_code == 404


def test_weather_config_not_writable_via_generic_put(client, auth_headers):
    # The typed endpoint is the single writer: the generic PUT refuses
    # the weather keys (400 = system-managed, like sms_config).
    for key in ("weather_provider", "weather_default_city"):
        resp = client.put(f"/api/settings/{key}", json={"key": key, "value": "x"},
                          headers=auth_headers)
        assert resp.status_code == 400, resp.text


# --- test-connection -------------------------------------------------------

def test_weather_test_success(client, auth_headers, monkeypatch):
    fake = FakeClient({"open-meteo.com": _open_meteo_ok(code=0)})
    monkeypatch.setattr(weather_service, "create_weather_client", lambda: fake)
    resp = client.post("/api/settings/weather-config/test", json={}, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ok"] is True
    assert body["provider"] == "open-meteo"
    assert body["condition"] == "sunny"
    assert body["temperatureC"] == pytest.approx(22.5)


def test_weather_test_invalid_key(client, auth_headers, monkeypatch):
    _put_weather(client, auth_headers, {
        "provider": "openweathermap", "api_key_openweathermap": "BAD-KEY",
    })
    fake = FakeClient({"openweathermap.org": FakeResp(401, {"cod": 401})})
    monkeypatch.setattr(weather_service, "create_weather_client", lambda: fake)
    resp = client.post("/api/settings/weather-config/test", json={}, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"ok": False, "error": "invalid_key", "provider": "openweathermap"}


def test_weather_test_unreachable(client, auth_headers, monkeypatch):
    def _boom(client_obj, kwargs):
        raise httpx.ConnectError("connection refused")

    fake = FakeClient({"open-meteo.com": _boom})
    monkeypatch.setattr(weather_service, "create_weather_client", lambda: fake)
    resp = client.post("/api/settings/weather-config/test", json={}, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json()["error"] == "unreachable"
    assert resp.json()["ok"] is False


def test_weather_test_no_key(client, auth_headers):
    _put_weather(client, auth_headers, {"provider": "weatherapi"})
    resp = client.post("/api/settings/weather-config/test", json={}, headers=auth_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"ok": False, "error": "no_key", "provider": "weatherapi"}


def test_weather_test_non_main_admin_403(client, auth_headers):
    manager = _manager_headers(client, auth_headers)
    resp = client.post("/api/settings/weather-config/test", json={}, headers=manager)
    assert resp.status_code == 403, resp.text


# --- weather-current proxy + fallback chain --------------------------------

def test_weather_current_live(client, auth_headers, monkeypatch):
    fake = FakeClient({"open-meteo.com": _open_meteo_ok(code=3, temp=18.0, wind_speed=5.0, wind_dir=90)})
    monkeypatch.setattr(weather_service, "create_weather_client", lambda: fake)
    resp = client.get(
        "/api/settings/weather-current?latitude=35.6892&longitude=51.389",
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["condition"] == "cloudy"
    assert body["temperatureC"] == pytest.approx(18.0)
    assert body["windSpeedKmh"] == pytest.approx(5.0)
    assert body["windDirectionDeg"] == pytest.approx(90)
    assert body["provider"] == "open-meteo"
    assert body["source"] == "live"


def test_weather_current_falls_back_to_open_meteo(client, auth_headers, monkeypatch):
    _put_weather(client, auth_headers, {
        "provider": "openweathermap", "api_key_openweathermap": "OWM-KEY",
    })
    fake = FakeClient({
        "openweathermap.org": FakeResp(500, {}),
        "open-meteo.com": _open_meteo_ok(code=71, temp=-1.0),
    })
    monkeypatch.setattr(weather_service, "create_weather_client", lambda: fake)
    resp = client.get(
        "/api/settings/weather-current?latitude=35.6892&longitude=51.389",
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["condition"] == "snow"
    assert body["provider"] == "open-meteo"
    assert body["source"] == "fallback-open-meteo"


def test_weather_current_both_fail_is_season_only(client, auth_headers, monkeypatch):
    _put_weather(client, auth_headers, {
        "provider": "weatherapi", "api_key_weatherapi": "WAPI-KEY",
    })

    def _boom(client_obj, kwargs):
        raise httpx.ConnectError("down")

    fake = FakeClient({"weatherapi.com": _boom, "open-meteo.com": _boom})
    monkeypatch.setattr(weather_service, "create_weather_client", lambda: fake)
    resp = client.get(
        "/api/settings/weather-current?latitude=35.6892&longitude=51.389",
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["condition"] is None
    assert body["source"] == "season-only"


def test_weather_current_requires_auth(client):
    resp = client.get("/api/settings/weather-current?latitude=35&longitude=51")
    assert resp.status_code == 401


def test_weather_current_validates_coordinates(client, auth_headers):
    resp = client.get(
        "/api/settings/weather-current?latitude=200&longitude=51",
        headers=auth_headers,
    )
    assert resp.status_code == 422, resp.text
