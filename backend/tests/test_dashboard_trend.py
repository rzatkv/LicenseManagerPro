"""Dashboard summary (2026-12-15): product/user counts only; the
license/activation trend endpoints were deleted with the Licenses menu."""


def test_dashboard_summary_counts(client, auth_headers):
    response = client.get("/api/dashboard/summary", headers=auth_headers)
    assert response.status_code == 200, response.text
    assert response.json() == {"usersCount": 1, "productsCount": 0, "customersCount": 0, "ordersCount": 0, "activeServicesCount": 0, "pendingTicketsCount": 0}
    for path in ("/api/dashboard/license-trend", "/api/dashboard/activations-trend"):
        assert client.get(path, headers=auth_headers).status_code == 404
