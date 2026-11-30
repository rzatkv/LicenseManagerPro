"""Dashboard widget list caps (v3.0.19): admin settings for how many
news items / list rows a dashboard widget shows before it scrolls
internally. Site-wide, editable by any admin with settings:write —
like the general settings, NOT main-admin-only like the brute-force
limits. Defaults 2 news items / 5 rows.
"""


def _put(client, auth_headers, key, value):
    return client.put(
        f"/api/settings/{key}",
        json={"key": key, "value": value},
        headers=auth_headers,
    )


def test_widget_settings_defaults(client, auth_headers):
    """Fresh installs seed 2 news items / 5 rows."""
    for key, default in (("widget_news_visible", "2"), ("widget_list_rows", "5")):
        resp = client.get(f"/api/settings/{key}", headers=auth_headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["value"] == default


def test_widget_settings_validation(client, auth_headers):
    for key, bad in (
        ("widget_news_visible", "0"),
        ("widget_news_visible", "11"),
        ("widget_news_visible", "abc"),
        ("widget_list_rows", "0"),
        ("widget_list_rows", "21"),
        ("widget_list_rows", "abc"),
    ):
        assert _put(client, auth_headers, key, bad).status_code == 400


def test_widget_settings_save_and_read_back(client, auth_headers):
    """Save 3 / 4, read them back, restore the defaults."""
    assert _put(client, auth_headers, "widget_news_visible", "3").status_code == 200
    assert _put(client, auth_headers, "widget_list_rows", "4").status_code == 200
    assert (
        client.get("/api/settings/widget_news_visible", headers=auth_headers).json()["value"]
        == "3"
    )
    assert (
        client.get("/api/settings/widget_list_rows", headers=auth_headers).json()["value"]
        == "4"
    )
    assert _put(client, auth_headers, "widget_news_visible", "2").status_code == 200
    assert _put(client, auth_headers, "widget_list_rows", "5").status_code == 200
