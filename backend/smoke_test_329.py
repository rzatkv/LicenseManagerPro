"""Live smoke test for v3.0.33 (run against a temp SQLite DB, then exit)."""
import os
import secrets
import subprocess
import sys
import time

import httpx

PORT = 8901
BASE = f"http://127.0.0.1:{PORT}/api"
DB = "/tmp/lmp-smoke-327.db"
for suffix in ("", "-journal"):
    try:
        os.remove(DB + suffix)
    except FileNotFoundError:
        pass

env = dict(os.environ, DATABASE_URL=f"sqlite:///{DB}", SECRET_KEY=secrets.token_hex(32))
proc = subprocess.Popen(
    [sys.executable, "-m", "uvicorn", "main:app", "--port", str(PORT)],
    cwd=os.path.dirname(os.path.abspath(__file__)) or ".",
    env=env,
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
)
passed, failed = 0, 0


def check(name, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"  ok  {name}")
    else:
        failed += 1
        print(f"  FAIL {name} {extra}")


try:
    with httpx.Client(base_url=BASE, timeout=15, trust_env=False) as c:
        for _ in range(30):
            try:
                if c.get("/system/ready").status_code in (200, 503):
                    break
            except httpx.ConnectError:
                time.sleep(0.5)
        # register + login
        r = c.post("/auth/register", json={"email": "smoke@example.com", "password": "password123"})
        check("register 201", r.status_code == 201, r.text[:200])
        r = c.post("/auth/login", json={"email": "smoke@example.com", "password": "password123"})
        check("login 200", r.status_code == 200, r.text[:200])
        tok = r.json()["access_token"]
        h = {"Authorization": f"Bearer {tok}"}
        # version
        r = c.get("/system/info", headers=h)
        check("version 3.0.33", r.status_code == 200 and r.json().get("version") == "3.0.33", r.text[:200])
        r = c.get("/dashboard/summary", headers=h)
        check("GET /dashboard/summary 200", r.status_code == 200, r.text[:160])
        # v3.0.25: weather-config defaults — open-meteo, Tehran, no keys
        r = c.get("/settings/weather-config", headers=h)
        check("weather-config defaults 200", r.status_code == 200, r.text[:200])
        cfg = r.json()
        check("weather-config default provider open-meteo", cfg.get("provider") == "open-meteo", r.text[:200])
        city = cfg.get("default_city") or {}
        check("weather-config default city Tehran", city.get("name") == "Tehran" and abs(city.get("latitude", 0) - 35.6892) < 0.001 and abs(city.get("longitude", 0) - 51.3890) < 0.001, r.text[:200])
        check("weather-config keysConfigured false", cfg.get("keysConfigured") == {"openweathermap": False, "weatherapi": False}, r.text[:200])
        # v3.0.25: PUT weather-config — provider + city + key round-trip
        r = c.put("/settings/weather-config", json={
            "provider": "openweathermap",
            "default_city": {"name": "Paris", "country": "France", "countryCode": "FR", "latitude": 48.8566, "longitude": 2.3522},
            "api_key_openweathermap": "OWM-SMOKE-KEY-1",
        }, headers=h)
        check("weather-config PUT 200", r.status_code == 200, r.text[:200])
        body = r.json()
        check("weather-config PUT provider saved", body.get("provider") == "openweathermap", r.text[:200])
        check("weather-config PUT city saved", (body.get("default_city") or {}).get("name") == "Paris", r.text[:200])
        check("weather-config PUT keysConfigured true", (body.get("keysConfigured") or {}).get("openweathermap") is True and (body.get("keysConfigured") or {}).get("weatherapi") is False, r.text[:200])
        check("weather-config PUT never returns key value", "OWM-SMOKE-KEY-1" not in r.text, r.text[:200])
        # GET never returns the key value either.
        r = c.get("/settings/weather-config", headers=h)
        check("weather-config GET never returns key value", r.status_code == 200 and "OWM-SMOKE-KEY-1" not in r.text, r.text[:200])
        # Empty-string key keeps the stored one.
        r = c.put("/settings/weather-config", json={"api_key_openweathermap": ""}, headers=h)
        check("weather-config empty key keeps stored key", r.status_code == 200 and r.json().get("keysConfigured", {}).get("openweathermap") is True, r.text[:200])
        # Bad provider is rejected.
        r = c.put("/settings/weather-config", json={"provider": "accuweather"}, headers=h)
        check("weather-config bad provider 400", r.status_code == 400, r.text[:160])
        # Back to open-meteo so the live test below needs no key.
        r = c.put("/settings/weather-config", json={"provider": "open-meteo"}, headers=h)
        check("weather-config provider back to open-meteo", r.status_code == 200 and r.json().get("provider") == "open-meteo", r.text[:200])
        # v3.0.25: test-connection against live Open-Meteo. NOTE: this
        # sandbox has NO direct egress (direct TLS fails; only the
        # sandbox proxy works, and the weather client deliberately
        # bypasses proxies with trust_env=False), so here the live
        # call returns ok=False/error="unreachable" — the endpoint
        # shape is asserted, and the live leg (ok=True + condition)
        # is asserted whenever the network allows it. The live leg
        # still needs a check on the real server / in the browser.
        r = c.post("/settings/weather-config/test", json={}, headers=h)
        check("weather test 200", r.status_code == 200, r.text[:200])
        test = r.json()
        check("weather test shape (ok bool + provider)", isinstance(test.get("ok"), bool) and test.get("provider") == "open-meteo", r.text[:200])
        if test.get("ok") is True:
            check("weather test ok true (open-meteo)", True)
            check("weather test returns a condition", isinstance(test.get("condition"), str) and test["condition"], r.text[:200])
            check("weather test returns a temperature", isinstance(test.get("temperatureC"), (int, float)), r.text[:200])
        else:
            print("  NOTE  live Open-Meteo unreachable in this sandbox (no direct egress) — live leg not verified here")
            check("weather test failure is the network kind", test.get("error") == "unreachable", r.text[:200])
        # v3.0.25: live current weather for one coordinate
        r = c.get("/settings/weather-current?latitude=35.6892&longitude=51.3890", headers=h)
        check("weather-current 200", r.status_code == 200, r.text[:200])
        cur = r.json()
        check("weather-current returns condition + source", "condition" in cur and "source" in cur, r.text[:200])
        # v3.0.30: test and current must agree when both read live
        # Open-Meteo for the same city (the demo test used to return a
        # canned "snow, -2C" that never read live weather).
        if test.get("ok") is True and cur.get("source") == "live":
            check("weather test and current agree (live)", test.get("condition") == cur.get("condition"),
                  f"test={test.get('condition')} current={cur.get('condition')}")
        check("weather-current source is known", cur.get("source") in ("live", "fallback-open-meteo", "season-only"), r.text[:200])
        if cur.get("source") == "live":
            check("weather-current live condition is a string", isinstance(cur.get("condition"), str) and cur["condition"], r.text[:200])
        r = c.get("/settings/weather-current?latitude=200&longitude=0", headers=h)
        check("weather-current bad latitude 422", r.status_code == 422, r.text[:160])
        # v3.0.33: news first item is the v333 release note.
        r = c.get("/news", headers=h)
        items = (r.json() or {}).get("items") or []
        check("news first item is v333-release", r.status_code == 200 and bool(items) and items[0].get("id") == "v333-release",
              r.text[:200])
        # v3.0.25: per-admin weather_location preference round-trip
        paris = {"name": "Paris", "country": "France", "countryCode": "FR", "latitude": 48.8566, "longitude": 2.3522}
        r = c.put("/users/me/preferences", json={"key": "weather_location", "value": paris}, headers=h)
        check("weather_location preference PUT 200", r.status_code == 200 and r.json().get("preferences", {}).get("weather_location") == paris, r.text[:200])
        r = c.get("/users/me/preferences", headers=h)
        check("weather_location preference GET round-trips", r.status_code == 200 and r.json().get("preferences", {}).get("weather_location") == paris, r.text[:200])
        # v3.0.25: weather keys are SYSTEM_MANAGED — generic PUT is 400
        r = c.put("/settings/weather_provider", json={"key": "weather_provider", "value": "weatherapi"}, headers=h)
        check("generic PUT weather_provider 400", r.status_code == 400, r.text[:160])
        r = c.put("/settings/weather_default_city", json={"key": "weather_default_city", "value": "{}"}, headers=h)
        check("generic PUT weather_default_city 400", r.status_code == 400, r.text[:160])
        # v3.0.25: the settings list never exposes the stored API key
        r = c.get("/settings", headers=h)
        check("settings list 200", r.status_code == 200, r.text[:160])
        check("settings list contains no key value", "OWM-SMOKE-KEY-1" not in r.text, r.text[:200])
        check("settings list omits weather key settings", "weather_api_key_openweathermap" not in r.json() and "weather_api_key_weatherapi" not in r.json(), r.text[:200])
finally:
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()

print(f"\n{passed} passed, {failed} failed.")
sys.exit(1 if failed else 0)
