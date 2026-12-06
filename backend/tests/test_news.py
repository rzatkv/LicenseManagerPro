"""Panel news tests (v3.0.5): the seeded news.json returns its items, and
a missing or invalid file degrades to an empty list instead of an error."""

import json

import routers.news as news_module


def test_news_returns_seeded_items(client):
    response = client.get("/api/news")
    assert response.status_code == 200
    data = response.json()
    assert isinstance(data["items"], list)
    # The frontend agent owns news.json: v3.0.39 prepends a
    # "v339-release" item (mirroring v322) — 37 items if it only
    # prepends, 36 if it rotates the oldest one out. Either way the
    # first item is the new release.
    assert len(data["items"]) >= 20
    first = data["items"][0]
    assert first["id"] == "v339-release"
    assert "3.0.39" in first["title"]["en"]
    assert first["title"]["fa"]
    assert first["body"]["en"] and first["body"]["fa"]
    assert first["date"] == "2026-12-06"
    assert first["link"].startswith("https://github.com/")


def test_news_no_literal_unicode_escapes(client):
    """v3.0.37: news.json must not contain double-escaped \\uXXXX
    sequences — the v3.0.19 item rendered literal \\u062a... text in
    the widget because the file held backslash-backslash-u escapes,
    which JSON.parse leaves as literal backslash-u text."""
    data = client.get("/api/news").json()
    bs = chr(92)

    def walk(value):
        if isinstance(value, str):
            assert bs + "u" not in value, value[:80]
        elif isinstance(value, list):
            for item in value:
                walk(item)
        elif isinstance(value, dict):
            for item in value.values():
                walk(item)

    walk(data)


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
