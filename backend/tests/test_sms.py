"""SMS settings (v3.0): single active provider, credentials hidden."""
import json

from services import sms as sms_service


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


def test_sms_config_hides_credentials(client, auth_headers):
    resp = client.put(
        "/api/settings/sms-config",
        json={
            "active_provider": "ippanel",
            "providers": {"ippanel": {"api_key": "SECRETKEY123", "sender": "1000"}},
        },
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["active_provider"] == "ippanel"
    assert body["providers"]["ippanel"]["configured"] is True
    assert "SECRETKEY123" not in json.dumps(body)

    # The generic settings list never exposes sms_config at all.
    resp = client.get("/api/settings", headers=auth_headers)
    assert "sms_config" not in resp.json()
    resp = client.get("/api/settings/sms_config", headers=auth_headers)
    assert resp.status_code == 404


def test_only_ippanel_provider_active(client, auth_headers):
    # Enable ippanel...
    resp = client.put(
        "/api/settings/sms-config",
        json={
            "active_provider": "ippanel",
            "providers": {"ippanel": {"api_key": "K1", "sender": "2000"}},
        },
        headers=auth_headers,
    )
    assert resp.status_code == 200
    assert resp.json()["active_provider"] == "ippanel"
    # ...then try to enable a removed provider: rejected, and IPPanel
    # stays active by construction.
    resp = client.put(
        "/api/settings/sms-config",
        json={
            "active_provider": "kavenegar",
            "providers": {"kavenegar": {"api_key": "K2", "sender": "1000"}},
        },
        headers=auth_headers,
    )
    assert resp.status_code == 400
    # Read back: exactly one active provider, never two.
    resp = client.get("/api/settings/sms-config", headers=auth_headers)
    assert resp.json()["active_provider"] == "ippanel"


def test_sms_config_rejects_unknown_provider(client, auth_headers):
    resp = client.put(
        "/api/settings/sms-config",
        json={"active_provider": "twilio"},
        headers=auth_headers,
    )
    assert resp.status_code == 400


def test_sms_config_rejects_removed_providers(client, auth_headers):
    """Kavenegar / Faraz were removed in v3.0.14: neither may be
    activated nor have credentials stored, via active_provider or
    via the providers object."""
    for removed in ("kavenegar", "faraz"):
        resp = client.put(
            "/api/settings/sms-config",
            json={"active_provider": removed},
            headers=auth_headers,
        )
        assert resp.status_code == 400, removed
        resp = client.put(
            "/api/settings/sms-config",
            json={"providers": {removed: {"api_key": "K2", "sender": "1000"}}},
            headers=auth_headers,
        )
        assert resp.status_code == 400, removed


def test_sms_send_mocked(client, auth_headers, monkeypatch):
    """send_sms via IPPanel, HTTP mocked (no live call)."""
    calls = []

    def fake_send(api_key, sender, to, text):
        calls.append((api_key, sender, to, text))

    monkeypatch.setattr("services.sms_ippanel.send_webservice", fake_send)
    client.put(
        "/api/settings/sms-config",
        json={
            "active_provider": "ippanel",
            "providers": {"ippanel": {"api_key": "K2", "sender": "1000"}},
        },
        headers=auth_headers,
    )
    from database import SessionLocal

    db = SessionLocal()
    try:
        assert sms_service.send_sms(db, "+989121234567", "hello") is True
    finally:
        db.close()
    assert len(calls) == 1
    assert calls[0] == ("K2", "1000", "+989121234567", "hello")


def test_sms_send_no_provider_is_false(client, auth_headers):
    from database import SessionLocal

    db = SessionLocal()
    try:
        assert sms_service.send_sms(db, "+989121234567", "hello") is False
    finally:
        db.close()


def test_legacy_removed_provider_config_degrades_to_not_configured(
    client, auth_headers, monkeypatch
):
    """An install that had Kavenegar/Faraz active (stored config from
    before v3.0.14) degrades to 'SMS not configured' — never crashes,
    and the removed provider's credentials are never read."""
    from database import SessionLocal
    from services.settings import update_setting

    db = SessionLocal()
    try:
        update_setting(
            db,
            "sms_config",
            json.dumps(
                {
                    "active_provider": "kavenegar",
                    "providers": {
                        "kavenegar": {"api_key": "OLDKEY", "sender": "1000"},
                        "faraz": {"username": "u", "password": "p", "sender": "2000"},
                        "ippanel": {},
                    },
                }
            ),
        )
        cfg = sms_service.get_sms_config(db)
        assert cfg["active_provider"] == ""
        assert "kavenegar" not in cfg["providers"]
        assert "faraz" not in cfg["providers"]
        assert sms_service.active_provider(db) == ""
        # No provider call is attempted: send_sms is False even with
        # the IPPanel client mocked to fail loudly if called.
        monkeypatch.setattr(
            "services.sms_ippanel.send_webservice",
            lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not be called")),
        )
        assert sms_service.send_sms(db, "+989121234567", "hello") is False
        assert sms_service.send_pattern_sms(db, "+989121234567", "pat", {}) is False
    finally:
        db.close()
    # The public view also shows no active provider.
    resp = client.get("/api/settings/sms-config", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["active_provider"] == ""
    assert set(resp.json()["providers"]) == {"ippanel"}


def test_sms_config_tolerates_configured_flag(client, auth_headers):
    """The Settings UI echoes the whole provider object back on save,
    including the read-only 'configured' flag the GET response adds.
    That flag must be ignored (it is the API's own output shape), so a
    save with every provider field filled in succeeds."""
    resp = client.put(
        "/api/settings/sms-config",
        json={
            "active_provider": "ippanel",
            "providers": {
                "ippanel": {"api_key": "IPANELKEY123", "sender": "2000", "configured": True}
            },
        },
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["active_provider"] == "ippanel"
    assert body["providers"]["ippanel"]["configured"] is True
    assert body["providers"]["ippanel"]["sender"] == "2000"


def test_sms_config_rejects_unknown_field(client, auth_headers):
    """Any other unknown field is still rejected (fail closed)."""
    resp = client.put(
        "/api/settings/sms-config",
        json={
            "active_provider": "ippanel",
            "providers": {"ippanel": {"api_key": "K1", "sender": "2000", "carrier": "x"}},
        },
        headers=auth_headers,
    )
    assert resp.status_code == 400, resp.text
