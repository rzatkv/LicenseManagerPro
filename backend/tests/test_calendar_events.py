"""Custom calendar events (v3.0.23): per-admin CRUD, range filter,
isolation between admins, validation, auth required."""

import pytest


@pytest.fixture()
def second_admin_headers(client, auth_headers):
    """A second admin (role admin) with its own JWT."""
    created = client.post(
        "/api/users",
        json={
            "email": "admin2@example.com",
            "password": "admin2pass123",
            "role": "admin",
        },
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    resp = client.post(
        "/api/auth/login",
        json={"email": "admin2@example.com", "password": "admin2pass123"},
    )
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _create(client, headers, date="2026-12-05", title="Dentist", description=None):
    body = {"date": date, "title": title}
    if description is not None:
        body["description"] = description
    return client.post("/api/calendar-events", json=body, headers=headers)


def test_create_returns_201_with_shape(client, auth_headers):
    resp = _create(client, auth_headers, description="Tooth extraction")
    assert resp.status_code == 201, resp.text
    data = resp.json()
    assert data["id"]
    assert data["date"] == "2026-12-05"
    assert data["title"] == "Dentist"
    assert data["description"] == "Tooth extraction"
    assert set(data) == {"id", "date", "title", "description"}


def test_create_without_description_stores_null(client, auth_headers):
    resp = _create(client, auth_headers)
    assert resp.status_code == 201, resp.text
    assert resp.json()["description"] is None


def test_list_returns_own_events_newest_first(client, auth_headers):
    _create(client, auth_headers, date="2026-12-05", title="Later")
    _create(client, auth_headers, date="2026-12-01", title="Earlier")
    _create(client, auth_headers, date="2026-12-03", title="Middle")
    resp = client.get("/api/calendar-events", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    dates = [item["date"] for item in resp.json()]
    assert dates == ["2026-12-05", "2026-12-03", "2026-12-01"]


def test_list_filter_by_range(client, auth_headers):
    _create(client, auth_headers, date="2026-12-01", title="Before")
    _create(client, auth_headers, date="2026-12-05", title="Inside")
    _create(client, auth_headers, date="2026-12-10", title="After")
    resp = client.get(
        "/api/calendar-events?from=2026-12-02&to=2026-12-09",
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert [item["title"] for item in resp.json()] == ["Inside"]
    # Open-ended ranges work too.
    resp = client.get("/api/calendar-events?from=2026-12-06", headers=auth_headers)
    assert [item["title"] for item in resp.json()] == ["After"]
    resp = client.get("/api/calendar-events?to=2026-12-01", headers=auth_headers)
    assert [item["title"] for item in resp.json()] == ["Before"]


def test_update_partial_and_move_date(client, auth_headers):
    event_id = _create(client, auth_headers).json()["id"]
    # Title only — date and description survive.
    resp = client.put(
        f"/api/calendar-events/{event_id}",
        json={"title": "Dentist (moved)"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["title"] == "Dentist (moved)"
    assert resp.json()["date"] == "2026-12-05"
    assert resp.json()["description"] is None
    # Move the date and set a description.
    resp = client.put(
        f"/api/calendar-events/{event_id}",
        json={"date": "2026-12-12", "description": "Saturday 11:00"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["date"] == "2026-12-12"
    assert resp.json()["description"] == "Saturday 11:00"
    # An explicit null clears the description.
    resp = client.put(
        f"/api/calendar-events/{event_id}",
        json={"description": None},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["description"] is None


def test_delete_returns_204_and_removes(client, auth_headers):
    event_id = _create(client, auth_headers).json()["id"]
    resp = client.delete(f"/api/calendar-events/{event_id}", headers=auth_headers)
    assert resp.status_code == 204, resp.text
    assert resp.content == b""
    assert client.get("/api/calendar-events", headers=auth_headers).json() == []
    # Deleting again 404s.
    resp = client.delete(f"/api/calendar-events/{event_id}", headers=auth_headers)
    assert resp.status_code == 404, resp.text


def test_per_admin_isolation(client, auth_headers, second_admin_headers):
    event_id = _create(client, auth_headers, title="Mine").json()["id"]
    # The second admin's list is empty — the event is invisible.
    resp = client.get("/api/calendar-events", headers=second_admin_headers)
    assert resp.status_code == 200, resp.text
    assert resp.json() == []
    # ... and its id 404s for update and delete (never leaks existence).
    resp = client.put(
        f"/api/calendar-events/{event_id}",
        json={"title": "Hijack"},
        headers=second_admin_headers,
    )
    assert resp.status_code == 404, resp.text
    resp = client.delete(
        f"/api/calendar-events/{event_id}", headers=second_admin_headers
    )
    assert resp.status_code == 404, resp.text
    # The owner's event is untouched.
    resp = client.get("/api/calendar-events", headers=auth_headers)
    assert [item["title"] for item in resp.json()] == ["Mine"]
    # The second admin's own events do not leak back either.
    _create(client, second_admin_headers, title="Theirs")
    assert len(client.get("/api/calendar-events", headers=auth_headers).json()) == 1


def test_validation_errors(client, auth_headers):
    # Impossible calendar date.
    resp = _create(client, auth_headers, date="2026-02-30")
    assert resp.status_code == 422, resp.text
    # Not a date at all.
    resp = _create(client, auth_headers, date="tomorrow")
    assert resp.status_code == 422, resp.text
    # Empty title.
    resp = _create(client, auth_headers, title="")
    assert resp.status_code == 422, resp.text
    # Whitespace-only title.
    resp = _create(client, auth_headers, title="   ")
    assert resp.status_code == 422, resp.text
    # Missing title / missing date.
    resp = client.post(
        "/api/calendar-events", json={"date": "2026-12-05"}, headers=auth_headers
    )
    assert resp.status_code == 422, resp.text
    resp = client.post(
        "/api/calendar-events", json={"title": "No date"}, headers=auth_headers
    )
    assert resp.status_code == 422, resp.text
    # Update with an empty title is rejected too.
    event_id = _create(client, auth_headers).json()["id"]
    resp = client.put(
        f"/api/calendar-events/{event_id}", json={"title": ""}, headers=auth_headers
    )
    assert resp.status_code == 422, resp.text
    resp = client.put(
        f"/api/calendar-events/{event_id}",
        json={"date": "2026-13-01"},
        headers=auth_headers,
    )
    assert resp.status_code == 422, resp.text
    # ... and an unknown id 404s.
    resp = client.put(
        "/api/calendar-events/99999", json={"title": "Ghost"}, headers=auth_headers
    )
    assert resp.status_code == 404, resp.text


def test_auth_required(client, auth_headers):
    event_id = _create(client, auth_headers).json()["id"]
    assert client.get("/api/calendar-events").status_code == 401
    assert client.post(
        "/api/calendar-events", json={"date": "2026-12-05", "title": "No auth"}
    ).status_code == 401
    assert client.put(
        f"/api/calendar-events/{event_id}", json={"title": "No auth"}
    ).status_code == 401
    assert client.delete(f"/api/calendar-events/{event_id}").status_code == 401
    # A bogus token is rejected too.
    bad = {"Authorization": "Bearer this-is-not-a-token"}
    assert client.get("/api/calendar-events", headers=bad).status_code == 401
