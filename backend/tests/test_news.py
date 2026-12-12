"""Panel news tests (v3.0.5): the seeded news.json returns its items, and
a missing or invalid file degrades to an empty list instead of an error."""

import json

import routers.news as news_module


def test_news_returns_seeded_items(client):
    response = client.get("/api/news")
    assert response.status_code == 200
    data = response.json()
    assert isinstance(data["items"], list)
    assert len(data["items"]) == 14
    first = data["items"][0]
    assert first["id"] == "v316-release"
    assert "3.0.16" in first["title"]["en"]
    assert first["title"]["fa"]
    assert first["body"]["en"] and first["body"]["fa"]
    assert first["date"] == "2026-11-29"
    assert first["link"].startswith("https://github.com/")


def test_news_missing_file_returns_empty(client, monkeypatch, tmp_path):
    monkeypatch.setattr(news_module, "NEWS_FILE", tmp_path / "no-such-news.json")
    monkeypatch.setattr(news_module, "_cache", {"mtime": None, "items": []})
    response = client.get("/api/news")
    assert response.status_code == 200
    assert response.json() == {"items": []}


def test_news_invalid_json_returns_empty(client, monkeypatch, tmp_path):
    bad = tmp_path / "news.json"
    bad.write_text("{not json", encoding="utf-8")
    monkeypatch.setattr(news_module, "NEWS_FILE", bad)
    monkeypatch.setattr(news_module, "_cache", {"mtime": None, "items": []})
    response = client.get("/api/news")
    assert response.status_code == 200
    assert response.json() == {"items": []}


def test_news_wrong_shape_returns_empty(client, monkeypatch, tmp_path):
    wrong = tmp_path / "news.json"
    wrong.write_text(json.dumps({"items": "not a list"}), encoding="utf-8")
    monkeypatch.setattr(news_module, "NEWS_FILE", wrong)
    monkeypatch.setattr(news_module, "_cache", {"mtime": None, "items": []})
    response = client.get("/api/news")
    assert response.status_code == 200
    assert response.json() == {"items": []}


# 403 root fix (2026-12-12): the endpoint tries raw.githubusercontent.com
# first. The tests below must not depend on the LIVE raw file (it
# changes over time), so every test starts with raw unreachable — the
# local repo file answers — and the raw path is exercised only by the
# tests that explicitly fake httpx.get.
import pytest


@pytest.fixture(autouse=True)
def _no_raw_fetch(monkeypatch):
    import httpx

    def _boom(*args, **kwargs):
        raise httpx.ConnectError("raw unreachable in tests")

    monkeypatch.setattr("httpx.get", _boom)
    monkeypatch.setattr(news_module, "_RAW_CACHE", {"expires_at": 0.0, "items": None})
    yield
    monkeypatch.setattr(news_module, "_RAW_CACHE", {"expires_at": 0.0, "items": None})


class _FakeRawResp:
    def __init__(self, status_code=200, payload=None):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        if isinstance(self._payload, Exception):
            raise self._payload
        return self._payload


def test_news_raw_first_when_reachable(client, monkeypatch):
    """Raw-first: when the raw host answers, its items win over the
    local file (fresh news without waiting for a repair)."""
    fresh = {"items": [{"id": "fresh-1", "title": "Fresh", "body": "New", "date": "2026-12-12"}]}
    monkeypatch.setattr("httpx.get", lambda *a, **k: _FakeRawResp(200, fresh))
    response = client.get("/api/news")
    assert response.status_code == 200
    items = response.json()["items"]
    assert len(items) == 1 and items[0]["id"] == "fresh-1"
    assert items[0]["title"]["en"] == "Fresh"


def test_news_raw_403_falls_back_to_local_file(client, monkeypatch):
    """A 403 from raw (or any failure) falls back to the local repo
    file instead of erroring."""
    monkeypatch.setattr("httpx.get", lambda *a, **k: _FakeRawResp(403, {"message": "forbidden"}))
    response = client.get("/api/news")
    assert response.status_code == 200
    assert len(response.json()["items"]) == 14


def test_news_raw_invalid_json_falls_back_to_local_file(client, monkeypatch):
    """Raw returning garbage falls back to the local file."""
    monkeypatch.setattr("httpx.get", lambda *a, **k: _FakeRawResp(200, ValueError("bad json")))
    response = client.get("/api/news")
    assert response.status_code == 200
    assert len(response.json()["items"]) == 14


def test_news_raw_fetch_is_cached(client, monkeypatch):
    """The raw fetch is cached: two news loads cost one raw call."""
    calls = []
    fresh = {"items": [{"id": "fresh-1", "title": "Fresh", "body": "New", "date": "2026-12-12"}]}

    def _fake(*args, **kwargs):
        calls.append(args[0] if args else kwargs.get("url"))
        return _FakeRawResp(200, fresh)

    monkeypatch.setattr("httpx.get", _fake)
    assert client.get("/api/news").status_code == 200
    assert client.get("/api/news").status_code == 200
    assert len(calls) == 1, calls
    assert calls[0].startswith("https://raw.githubusercontent.com/")
    assert "api.github.com" not in calls[0]
