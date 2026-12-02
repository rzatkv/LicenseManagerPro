"""Live smoke test for v3.0.24 (run against a temp SQLite DB, then exit)."""
import os
import secrets
import subprocess
import sys
import time

import httpx
import pyotp

PORT = 8899
BASE = f"http://127.0.0.1:{PORT}/api"
DB = "/tmp/lmp-smoke-324.db"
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
    with httpx.Client(base_url=BASE, timeout=10, trust_env=False) as c:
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
        check("version 3.0.24", r.status_code == 200 and r.json().get("version") == "3.0.24", r.text[:200])
        # routes all 200
        for path in ("/dashboard/summary", "/notifications", "/downloads", "/product-groups", "/roles", "/search?q=test", "/dashboard/activations-trend", "/dashboard/webhook-stats"):
            r = c.get(path, headers=h)
            check(f"GET {path} 200", r.status_code == 200, r.text[:160])
        # search works
        r = c.get("/search?q=smoke", headers=h)
        check("search returns groups", r.status_code == 200 and set(r.json()) == {"licenses", "products", "users"}, r.text[:160])
        # 2FA setup/verify end to end
        r = c.post("/auth/2fa/setup", headers=h)
        check("2fa setup 200", r.status_code == 200, r.text[:200])
        secret = r.json()["secret"]
        code = pyotp.TOTP(secret).now()
        r = c.post("/auth/2fa/verify", json={"code": code}, headers=h)
        check("2fa verify correct code 200", r.status_code == 200, r.text[:200])
        old_codes = r.json().get("backup_codes", [])
        check("2fa verify returns backup codes", len(old_codes) == 8, r.text[:200])
        r = c.post("/auth/2fa/verify", json={"code": "000000"}, headers=h)
        check("2fa verify wrong code rejected", r.status_code in (400, 401), r.text[:160])
        # login now requires the TOTP step
        r = c.post("/auth/login", json={"email": "smoke@example.com", "password": "password123"})
        check("login with 2FA returns requires_2fa", r.status_code == 200 and r.json().get("requires_2fa") is True, r.text[:200])
        temp = r.json().get("temp_token")
        r = c.post("/auth/verify-2fa", json={"temp_token": temp, "code": pyotp.TOTP(secret).now()})
        check("verify-2fa issues token", r.status_code == 200 and "access_token" in r.json(), r.text[:200])
        tok2 = r.json()["access_token"]
        h2 = {"Authorization": f"Bearer {tok2}"}
        # v3.0.16: regenerate backup codes — a backup code must not
        # confirm it, and a current TOTP code mints a fresh set of 8.
        # (The code is taken from the NEXT 30s step: verify-2fa just
        # consumed the current step's code, and replay protection
        # rejects it for a second use.)
        r = c.post("/auth/2fa/regenerate", json={"code": old_codes[0]}, headers=h2)
        check("regenerate rejects backup code as confirmation", r.status_code == 400, r.text[:160])
        r = c.post("/auth/2fa/regenerate", json={"code": pyotp.TOTP(secret).at(int(time.time()) + 30)}, headers=h2)
        check("regenerate returns 8 fresh codes", r.status_code == 200 and len(r.json().get("backup_codes", [])) == 8 and set(r.json()["backup_codes"]).isdisjoint(set(old_codes)), r.text[:200])
        # v3.0.16: change-password + forgot/reset + brute-force (live)
        r = c.post("/auth/change-password", json={"current_password": "wrongpass123", "new_password": "newpass12345"}, headers=h2)
        check("change-password wrong current 401", r.status_code == 401, r.text[:160])
        r = c.post("/auth/change-password", json={"current_password": "password123", "new_password": "newpass12345"}, headers=h2)
        check("change-password 200", r.status_code == 200, r.text[:160])
        r = c.post("/auth/login", json={"email": "smoke@example.com", "password": "password123"})
        check("old password dead after change", r.status_code == 401, r.text[:160])
        r = c.post("/auth/login", json={"email": "smoke@example.com", "password": "newpass12345"})
        check("new password logs in (2FA still required)", r.status_code == 200 and r.json().get("requires_2fa") is True, r.text[:160])
        r = c.put("/settings/bruteforce_max_attempts", json={"key": "bruteforce_max_attempts", "value": "3"}, headers=h2)
        check("bruteforce_max_attempts saves", r.status_code == 200, r.text[:160])
        r = c.put("/settings/bruteforce_ban_minutes", json={"key": "bruteforce_ban_minutes", "value": "15"}, headers=h2)
        check("bruteforce_ban_minutes saves", r.status_code == 200, r.text[:160])
        for _ in range(3):
            c.post("/auth/login", json={"email": "smoke@example.com", "password": "wrongpass123"})
        r = c.post("/auth/login", json={"email": "smoke@example.com", "password": "newpass12345"})
        # The ban's detail differs from the shared 10/min auth rate
        # limiter ("Too many requests...") — assert the ban text so
        # this check cannot pass vacuously off the rate limiter.
        check("banned IP gets 429 on login", r.status_code == 429 and "failed login attempts" in r.text, r.text[:160])
        r = c.get("/system/banned-ips", headers=h2)
        check("banned-ips lists the smoke IP", r.status_code == 200 and len(r.json().get("banned", [])) == 1, r.text[:200])
        ip = r.json()["banned"][0]["ip"]
        r = c.delete(f"/system/banned-ips/{ip}", headers=h2)
        check("unban 200", r.status_code == 200, r.text[:160])
        # The shared auth rate limiter (10/min per IP) is full from
        # the calls above — wait out its 60s window before the login
        # that proves the unban worked.
        time.sleep(61)
        r = c.post("/auth/login", json={"email": "smoke@example.com", "password": "newpass12345"})
        check("login works after unban (2FA still required)", r.status_code == 200 and r.json().get("requires_2fa") is True, r.text[:160])
        # forgot/reset run after the ban section so their calls do
        # not fill the shared auth bucket before the ban check.
        r = c.post("/auth/forgot-password", json={"email": "nobody@example.com"})
        check("forgot-password unknown email 200", r.status_code == 200, r.text[:160])
        r = c.post("/auth/forgot-password", json={"email": "smoke@example.com"})
        check("forgot-password known email 200", r.status_code == 200, r.text[:160])
        r = c.post("/auth/reset-password", json={"token": "bogus-token", "new_password": "resetpass123"})
        check("reset-password bad token 400", r.status_code == 400, r.text[:160])
        # license security modes: strict vs lenient
        r = c.post("/products", json={"name": "SmokeProd", "billing_cycles": ["monthly"]}, headers=h2)
        check("product create 201", r.status_code == 201, r.text[:200])
        pid = r.json()["id"]
        r = c.post("/licenses", json={"product_id": pid, "billing_cycle": "monthly", "allowed_domains": ["a.com"]}, headers=h2)
        check("license create 201", r.status_code == 201, r.text[:200])
        key = r.json()["key"]
        r = c.post("/licenses/validate", json={"key": key, "domain": "other.com"}, headers=h2)
        check("strict mode denies domain mismatch", r.status_code == 200 and r.json().get("valid") is False, r.text[:200])
        r = c.put("/settings/license-security", json={"strictness": "lenient", "missing_lock_behavior": "allow"}, headers=h2)
        check("license-security lenient saved", r.status_code == 200 and r.json().get("strictness") == "lenient", r.text[:200])
        r = c.post("/licenses/validate", json={"key": key, "domain": "other.com"}, headers=h2)
        check("lenient mode allows with warning", r.status_code == 200 and r.json().get("valid") is True and r.json().get("warnings"), r.text[:200])
        # module key: create / use / renew / revoke + signing
        r = c.post("/api-keys", json={"scopes": ["module"], "expires_in_days": 90, "access_rights": ["create_license", "get_license_info", "renew_license"]}, headers=h2)
        check("module key create 201", r.status_code == 201, r.text[:200])
        msecret = r.json()["plain_key"]
        mkid = r.json()["id"]
        check("module key prefix only in key field", r.json()["key"] == msecret[:12], r.json()["key"])
        mh = {"X-API-Key": msecret}
        r = c.post("/licenses", json={"product_id": pid, "billing_cycle": "monthly"}, headers=mh)
        check("module key creates license", r.status_code == 201, r.text[:200])
        mlic = r.json()["id"]
        r = c.post(f"/licenses/{mlic}/renew", headers=mh)
        check("module key renews license", r.status_code == 200, r.text[:200])
        r = c.get("/users", headers=mh)
        check("module key cannot call admin endpoint", r.status_code in (401, 403), r.text[:160])
        r = c.post(f"/api-keys/{mkid}/rotate", headers=h2)
        check("rotate 200 + new secret once", r.status_code == 200 and r.json().get("plain_key") and r.json()["plain_key"] != msecret, r.text[:200])
        r = c.post("/licenses", json={"product_id": pid, "billing_cycle": "monthly"}, headers=mh)
        check("old key dead after rotation", r.status_code == 401, r.text[:160])
        # billing-cycle sync via a fresh module key
        r = c.post("/api-keys", json={"scopes": ["module"], "expires_in_days": 30, "access_rights": ["create_license"]}, headers=h2)
        fresh = r.json()["plain_key"]
        r = c.post("/licenses", json={"product_id": pid, "billing_cycle": "biennial"}, headers={"X-API-Key": fresh})
        check("module billing-cycle sync creates license", r.status_code == 201 and r.json().get("billing_cycle") == "biennial", r.text[:200])
        r = c.get(f"/products/{pid}", headers=h2)
        check("product gained biennial", "biennial" in r.json().get("billing_cycles", []), r.text[:200])
        r = c.post("/licenses", json={"product_id": pid, "billing_cycle": "triennial"}, headers={"X-API-Key": fresh})
        check("unknown cycle 422", r.status_code == 422, r.text[:160])
        # v3.0.24: custom calendar events — create/list/range/update/delete
        r = c.post("/calendar-events", json={"date": "2026-12-05", "title": "Dentist", "description": "Extraction"}, headers=h2)
        check("calendar event create 201", r.status_code == 201 and r.json().get("title") == "Dentist", r.text[:200])
        ceid = r.json()["id"]
        r = c.get("/calendar-events?from=2026-12-01&to=2026-12-31", headers=h2)
        check("calendar events range lists it", r.status_code == 200 and len(r.json()) == 1, r.text[:200])
        r = c.get("/calendar-events?from=2026-12-06", headers=h2)
        check("calendar events range excludes it", r.status_code == 200 and r.json() == [], r.text[:160])
        r = c.put(f"/calendar-events/{ceid}", json={"title": "Dentist (moved)"}, headers=h2)
        check("calendar event update 200", r.status_code == 200 and r.json().get("title") == "Dentist (moved)", r.text[:200])
        r = c.post("/calendar-events", json={"date": "2026-02-30", "title": "Bad date"}, headers=h2)
        check("calendar event bad date 422", r.status_code == 422, r.text[:160])
        r = c.post("/calendar-events", json={"date": "2026-12-05", "title": "  "}, headers=h2)
        check("calendar event blank title 422", r.status_code == 422, r.text[:160])
        r = c.delete(f"/calendar-events/{ceid}", headers=h2)
        check("calendar event delete 204", r.status_code == 204, r.text[:160])
        r = c.get("/calendar-events", headers=h2)
        check("calendar events empty after delete", r.status_code == 200 and r.json() == [], r.text[:160])
        r = c.get("/calendar-events")
        check("calendar events need auth", r.status_code == 401, r.text[:160])
        # v3.0.24: the frontend used to call /v1/calendar-events, which
        # matches no route — the page showed a "Not Found" toast. The
        # old path must stay unmounted (404), the mounted path is the
        # only one that serves.
        r = c.get("/v1/calendar-events", headers=h2)
        check("calendar events v1 path is gone (404)", r.status_code == 404 and r.json().get("detail") == "Not Found", r.text[:160])
        # v3.0.24: SVG logo upload — stored byte-identical, scripts rejected
        svg = b"<svg xmlns='http://www.w3.org/2000/svg' width='120' height='40'><rect width='120' height='40' fill='#7B6CFF'/></svg>"
        r = c.post("/settings/logo/logo_url_light", files={"file": ("light.svg", svg, "image/svg+xml")}, headers=h2)
        check("svg logo upload 200", r.status_code == 200 and r.json().get("url", "").endswith(".svg"), r.text[:200])
        # The stored URL is absolute (/api/...); this client's base
        # already ends in /api, so strip that prefix before GETting it.
        logo_url = r.json()["url"].removeprefix("/api")
        r = c.get(logo_url)
        check("svg logo served byte-identical", r.status_code == 200 and r.content == svg and r.headers.get("content-type") == "image/svg+xml", r.text[:160])
        bad_svg = b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'></svg>"
        r = c.post("/settings/logo/logo_url_light", files={"file": ("bad.svg", bad_svg, "image/svg+xml")}, headers=h2)
        check("scripted svg logo rejected", r.status_code == 400, r.text[:160])
        # downloads direct URLs
        r = c.get("/downloads", headers=h2)
        dls = {d["id"]: d for d in r.json()}
        check("downloads has 10 modules", len(dls) == 10, str(len(dls)))
        check("download URL is direct GitHub asset", dls["whmcs"]["download_url"] == "https://github.com/rzatkv/LicenseManagerPro/releases/download/v3.0.24/licensemanagerpro-whmcs-3.0.24.zip", dls["whmcs"]["download_url"])
finally:
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()

print(f"\n{passed} passed, {failed} failed.")
sys.exit(1 if failed else 0)
