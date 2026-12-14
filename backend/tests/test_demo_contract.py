"""Backend <-> demo-mock / frontend contract tests (v3.0.6).

Several lists exist twice — once in Python, once in the JS demo mock or
the frontend — because the demo must run standalone (no shared runtime
across the wire). They were verified in sync by hand in v3.0.6 and these
tests are what keeps them that way: edit one side without the other and
the suite fails loudly instead of drifting silently (duplicates audit
F4/F14/F15/F17/F18/F20).

All assertions parse the JS source as text (regex on the exact shapes);
if a JS file is restructured, update the extraction here alongside it.
"""
import json
import re
from pathlib import Path

from config import APP_VERSION
from schemas import BILLING_CYCLES
from services.downloads import KNOWN_MODULES
from services.settings import EDITABLE_VIA_API, SYSTEM_MANAGED, validate_setting_value
from services.sms import PROVIDERS
from services.users import USER_ROLES
from utils.permissions import (
    ALL_PERMISSIONS,
    ROLE_PERMISSIONS,
    ROLE_PERMISSION_ADDITIONS_V304,
)

REPO = Path(__file__).resolve().parents[2]
FRONTEND = REPO / "frontend" / "src"


def _read(path):
    return Path(path).read_text(encoding="utf-8")


def _quoted_list(text, anchor):
    """Parse ["a", "b"] following `anchor` (a regex) in JS source."""
    m = re.search(anchor + r"\s*=\s*\[([^\]]*)\]", text)
    assert m, f"anchor not found: {anchor}"
    return set(re.findall(r'"([^"]+)"', m.group(1)))


def _function_body(text, start_marker, end_marker="\n}\n"):
    # NOTE (v3.0.6): the default used to be the RAW string r"\n}\n"
    # (literal backslashes) — it could never match, so every caller
    # relying on it raised ValueError. It must be a real newline here.
    start = text.index(start_marker)
    end = text.index(end_marker, start)
    return text[start:end]


def test_known_modules_match_manifest():
    """F15: the downloads fallback (used when modules.json is missing)
    must say the same names/descriptions as modules.json."""
    manifest = json.loads((REPO / "modules.json").read_text())
    assert set(KNOWN_MODULES) == set(manifest)
    for mid, info in manifest.items():
        assert KNOWN_MODULES[mid]["name"] == info["name"], mid
        assert KNOWN_MODULES[mid]["description"] == info["description"], mid


def test_module_versions_parity():
    """F20: every module manifest, version.json and the release manifest
    carry the running app version (version parity)."""
    manifest = json.loads((REPO / "modules.json").read_text())
    assert set(manifest) == {
        "whmcs", "woocommerce", "wordpress", "joomla", "prestashop",
        "magento", "opencart", "shopware", "drupal", "odoo",
    }
    for mid, info in manifest.items():
        assert info["version"] == APP_VERSION, mid
        assert f"/v{APP_VERSION}/licensemanagerpro-{mid}-{APP_VERSION}.zip" in info["download"], mid
        version_json = json.loads((REPO / "modules" / mid / "version.json").read_text())
        assert version_json["version"] == APP_VERSION, mid
    dist_manifest_path = REPO / "dist" / "manifest.json"
    if dist_manifest_path.exists():
        # dist/ is gitignored (release assets); when present (after
        # scripts/build-module-zips.sh) it must agree too.
        dist_manifest = json.loads(dist_manifest_path.read_text())
        assert dist_manifest["app_version"] == APP_VERSION
        assert {m["id"] for m in dist_manifest["modules"]} == set(manifest)
        assert {m["version"] for m in dist_manifest["modules"]} == {APP_VERSION}


def test_demo_module_copy_matches_manifest():
    """F15: the demo mock's module names/descriptions must copy
    modules.json verbatim (7 of 10 had drifted into paraphrases)."""
    manifest = json.loads((REPO / "modules.json").read_text())
    demo = _read(FRONTEND / "utils" / "demoData.js")
    for mid, info in manifest.items():
        m = re.search(
            r'\{id: "' + re.escape(mid) + r'", name: "([^"]*)", version: APP_VERSION, description: "([^"]*)"\}',
            demo,
        )
        assert m, f"demo module entry missing: {mid}"
        assert m.group(1) == info["name"], mid
        assert m.group(2) == info["description"], mid


def test_permissions_match_demo_mock():
    """F14: the 34 permission keys exist once in the backend and once in
    the demo mock (GET /roles/permissions list)."""
    demo = _read(FRONTEND / "utils" / "demoData.js")
    m = re.search(r'return \["api_keys:create"((?:, "[^"]+")*)\];', demo)
    assert m, "demo permission list not found"
    demo_perms = {"api_keys:create"} | set(re.findall(r'"([^"]+)"', m.group(1)))
    assert sorted(demo_perms) == ALL_PERMISSIONS
    assert len(demo_perms) == 34  # + cron:read (Cron round)


def test_manager_seed_matches_demo():
    """F14: the manager builtin role seeds the same permissions in the
    backend and in the demo mock (20 since the security audit, B-F7:
    sms:read)."""
    demo = _read(FRONTEND / "utils" / "demoData.js")
    m = re.search(r'slug: "manager".*?permissions: \[([^\]]+)\]', demo)
    assert m, "demo manager seed not found"
    demo_manager = set(re.findall(r'"([^"]+)"', m.group(1)))
    assert demo_manager == ROLE_PERMISSIONS["manager"]
    assert len(demo_manager) == 20


def test_permission_additions_subset():
    """F14: the v3.0.4 additions constant is a migration record for
    existing installs (seed_roles merges it into stored rows) — it must
    stay a subset of the current defaults, so editing one list without
    the other fails here instead of diverging fresh vs upgraded installs."""
    for role, additions in ROLE_PERMISSION_ADDITIONS_V304.items():
        assert additions, f"{role}: empty additions"
        assert additions <= ROLE_PERMISSIONS[role], role
        assert additions <= set(ALL_PERMISSIONS), role
    # v3.0.6 (security, L14): the same subset rule for the new additions.
    from utils.permissions import ROLE_PERMISSION_ADDITIONS_V306

    for role, additions in ROLE_PERMISSION_ADDITIONS_V306.items():
        assert additions, f"{role}: empty additions"
        assert additions <= ROLE_PERMISSIONS[role], role
        assert additions <= set(ALL_PERMISSIONS), role


def test_settings_keys_match_demo():
    """F17: editable + system-managed setting keys exist once per side."""
    demo = _read(FRONTEND / "utils" / "demoData.js")
    assert _quoted_list(demo, r"const EDITABLE_SETTINGS") == set(EDITABLE_VIA_API)
    assert _quoted_list(demo, r"const SYSTEM_MANAGED_SETTINGS") == set(SYSTEM_MANAGED)


def test_settings_validation_keys_match_demo():
    """F4: backend validate_setting_value and the demo's
    validateSettingValue must handle the same keys (same rules, same
    messages — verified by hand; this locks the key sets together)."""
    backend = _read(REPO / "backend" / "services" / "settings.py")
    body = _function_body(backend, "def validate_setting_value", end_marker="\ndef ")
    backend_keys = set(re.findall(r'key == "([^"]+)"', body))
    backend_keys |= set(
        k.strip().strip('"')
        for m in re.findall(r'key in \(([^)]+)\)', body)
        for k in m.split(",")
    )
    demo = _read(FRONTEND / "utils" / "demoData.js")
    demo_body = _function_body(demo, "function validateSettingValue(key, value) {")
    demo_keys = set(re.findall(r'key === "([^"]+)"', demo_body))
    assert backend_keys == demo_keys, f"backend={sorted(backend_keys)} demo={sorted(demo_keys)}"
    assert len(backend_keys) == 37  # was 28 before this round (the old 25 pin was already stale); + 5 login-SMS policy keys (code length / TTL / resend cooldown / max resends / block) + 1 site_meta_description (Next.js migration, 2026-12-13) + 2 web-terminal keys (terminal_gate_mode / terminal_blocked_commands, 2026-12-14; pin caught up in the WAF round) + 1 session_duration_hours (2026-12-14)


def test_sms_providers_match():
    """F18: the three SMS providers exist in the backend, the Settings
    page and the demo seed."""
    settings_js = _read(FRONTEND / "views" / "Settings.js")
    assert _quoted_list(settings_js, r"const SMS_PROVIDERS") == set(PROVIDERS)
    demo = _read(FRONTEND / "utils" / "demoData.js")
    # The seed nests braces (providers: {ippanel: {}, ...}), so match
    # the provider ids as object keys instead of balancing braces.
    demo_providers = set(re.findall(r"\b(ippanel|kavenegar|faraz)\b(?=\s*:\s*\{)", demo))
    assert demo_providers == set(PROVIDERS), demo_providers


def test_theme_ids_match_frontend():
    """F18: the backend theme-id allowlist is the frontend THEME_PRESETS
    list (40 ids); 'custom' is a separate builder value, not a preset."""
    from routers.users import THEME_PRESETS as backend_presets

    theme_js = _read(FRONTEND / "theme.js")
    start = theme_js.index("export const THEME_PRESETS = [")
    end = theme_js.index("\n];", start)
    frontend_ids = set(re.findall(r'id: "([^"]+)"', theme_js[start:end]))
    assert frontend_ids == backend_presets - {"custom"}, (
        f"frontend-only={sorted(frontend_ids - backend_presets)} "
        f"backend-only={sorted(backend_presets - {'custom'} - frontend_ids)}"
    )
    assert len(frontend_ids) == 40


def test_roles_match_demo():
    """F18: the four roles exist once per side."""
    demo = _read(FRONTEND / "utils" / "demoData.js")
    assert _quoted_list(demo, r"export const ROLES") == set(USER_ROLES)


def test_billing_cycles_match():
    """F18: the six billing cycles exist in the backend, the demo mock
    and the i18n cycle.* keys."""
    demo = _read(FRONTEND / "utils" / "demoData.js")
    assert _quoted_list(demo, r"export const BILLING_CYCLES") == set(BILLING_CYCLES)
    assert len(BILLING_CYCLES) == 6
    translations = _read(FRONTEND / "i18n" / "translations.js")
    i18n_cycles = {c for c in re.findall(r'"cycle\.([a-z]+)"', translations)}
    assert i18n_cycles == set(BILLING_CYCLES)


def test_audit_channels_match():
    """F18: audit channels exist in the backend prefix map, the AuditLogs
    page and the i18n audit.channel.* keys ('all' is a UI-only filter)."""
    audit_py = _read(REPO / "backend" / "routers" / "audit_logs.py")
    body = _function_body(audit_py, "prefixes = {", end_marker="}")
    backend_channels = set(re.findall(r'"(\w+)":', body))
    audit_js = _read(FRONTEND / "views" / "AuditLogs.js")
    page_channels = _quoted_list(audit_js, r"const CHANNELS")
    assert page_channels == backend_channels | {"all"}
    translations = _read(FRONTEND / "i18n" / "translations.js")
    i18n_channels = set(re.findall(r'"audit\.channel\.([a-z]+)"', translations))
    assert i18n_channels == backend_channels | {"all"}


def test_version_agreement():
    """F20: the single version constant agrees everywhere it is written
    down (frontend version.js, package.json, module manifests, news)."""
    version_js = _read(FRONTEND / "version.js")
    m = re.search(r'APP_VERSION = "([^"]+)"', version_js)
    assert m and m.group(1) == APP_VERSION
    package = json.loads((REPO / "frontend" / "package.json").read_text())
    assert package["version"] == APP_VERSION
    news = json.loads((REPO / "news.json").read_text())
    assert APP_VERSION in news["items"][0]["title"]["en"]
    # News ids are the version as a 3-digit build number (3.0.9 -> v309,
    # 3.0.10 -> v310); plain dot-stripping gives v3010 for 3.0.10, which
    # is not the id the panel and the demo mock both use.
    major, minor, patch = (int(p) for p in APP_VERSION.split("."))
    assert news["items"][0]["id"] == f"v{major * 100 + minor * 10 + patch}-release"


def test_dashboard_layout_covers_all_blocks():
    """v3.0.11: the dashboard layout order holds ALL 16 blocks (summary
    first, pinned) and the S/M/L size map covers every one of them —
    sections are widgets now, not a fixed tail below the charts."""
    dashboard = _read(FRONTEND / "views" / "Dashboard.js")
    expected = [
        "summary", "actions", "highlights", "news",
        "trend", "status", "perMonth", "byProduct",
        "activations", "webhooks", "services", "sending",
        "expiring", "recentLicenses", "recentApiKeys", "recentUsers",
    ]
    assert set(_quoted_list(dashboard, r"const ALL_BLOCK_IDS")) == set(expected)
    assert dashboard.index('"summary"') < dashboard.index('"actions"')
    m = re.search(r"const DEFAULT_BLOCK_SIZES = \{([^}]*)\}", dashboard)
    assert m, "DEFAULT_BLOCK_SIZES not found"
    sizes = dict(re.findall(r'(\w+):\s*"([SML])"', m.group(1)))
    # Every block except the summary has an S/M/L default (the summary
    # is pinned full-width with no size control, so it has none).
    assert set(sizes) == set(expected) - {"summary"}, f"sizes cover {sorted(sizes)}"
    # The default order is the full block list (migration appends the
    # sections to old widget-only layouts in normalizeLayout).
    assert "order: [...ALL_BLOCK_IDS]" in dashboard


def test_validate_setting_value_rejects_garbage():
    """F4 (behaviour, not just keys): the on/off toggles reject anything
    that is not on/off on the backend, exactly like the demo mock."""
    import pytest
    from fastapi import HTTPException

    for key in ("strip_4byte", "product_notes_enabled", "maintenance_mode"):
        with pytest.raises(HTTPException):
            validate_setting_value(key, "maybe")
        validate_setting_value(key, "on")
        validate_setting_value(key, "off")


def _js_object_map(text, anchor):
    """Parse `anchor = {event: [...], ...}` in JS source into
    {event: [items]} (single-line entries only)."""
    start = text.index(anchor)
    end = text.index("\n};", start)
    body = text[start:end]
    out = {}
    for m in re.finditer(r'(\w+): \[([^\]]*)\]', body):
        out[m.group(1)] = re.findall(r'"([^"]+)"', m.group(2))
    return out


def test_notification_texts_and_patterns_match_frontend():
    """v3.0.7: the editable texts + IPPanel pattern codes exist once per
    side — same events, same per-event variables, same defaults, same
    pattern param keys and length caps. Edit one side without the other
    and this fails loudly instead of drifting silently."""
    from services.notify_channels import (
        DEFAULT_TEXTS,
        EVENTS,
        MAX_PATTERN_CODE_LENGTH,
        MAX_TEXT_LENGTH,
        NOTIFY_TEXT_VARIABLES,
        PATTERN_PARAM_KEYS,
    )

    # Events: backend, Settings page, demo mock.
    settings_js = _read(FRONTEND / "views" / "Settings.js")
    assert _quoted_list(settings_js, r"const NOTIFY_EVENTS") == set(EVENTS)
    demo = _read(FRONTEND / "utils" / "demoData.js")
    assert _quoted_list(demo, r"const NOTIFY_EVENTS") == set(EVENTS)

    # Per-event template variables: backend vs Settings page.
    assert _js_object_map(settings_js, "const NOTIFY_TEXT_VARIABLES = {") == {
        event: list(NOTIFY_TEXT_VARIABLES[event]) for event in EVENTS
    }

    # Defaults: backend vs demo mock (byte-identical hardcoded output).
    # %var% forms since the 12-12 %var% conversion (was {title} before).
    assert re.search(
        r'const DEFAULT_NOTIFY_TEXT = \{sms: "%title%: %message%", telegram: "%title%\\n%message%"\}',
        demo,
    ), "demo DEFAULT_NOTIFY_TEXT drifted from the backend defaults"
    for event in EVENTS:
        assert DEFAULT_TEXTS[event] == {
            "sms": "%title%: %message%",
            "telegram": "%title%\n%message%",
        }

    # Pattern params: backend vs demo mock, same keys and cap.
    assert _quoted_list(demo, r"const PATTERN_PARAM_KEYS") == set(PATTERN_PARAM_KEYS)
    assert re.search(
        rf"const MAX_PATTERN_CODE_LENGTH = {MAX_PATTERN_CODE_LENGTH};", demo
    ), "demo pattern-code cap drifted"
    assert re.search(
        rf"const MAX_NOTIFY_TEXT_LENGTH = {MAX_TEXT_LENGTH};", demo
    ), "demo text cap drifted"

    # The pattern send only ever carries the listed variables.
    assert set(PATTERN_PARAM_KEYS) == set(NOTIFY_TEXT_VARIABLES["license_expiring"]) | {
        "title",
        "message",
        "role",
    }


def test_template_variables_match_frontend():
    """v3.0.8: the shared renderer (services/template_render) and its
    two frontend mirrors agree — same % aliases, same sample values in
    the demo mock and the Settings guide, so the preview the admin
    sees is the render the backend performs. Edit one side without
    the other and this fails loudly instead of drifting silently."""
    from services.template_render import SAMPLE_VALUES, VARIABLE_ALIASES, VARIABLE_GUIDE

    demo = _read(FRONTEND / "utils" / "demoData.js")

    def _js_string_map(text, anchor):
        start = text.index(anchor)
        end = text.index("};", start)
        body = text[start:end]
        return dict(re.findall(r'(\w+): "((?:[^"\\]|\\.)*)"', body))

    demo_aliases = _js_string_map(demo, "const NOTIFY_VAR_ALIASES = {")
    assert demo_aliases == VARIABLE_ALIASES
    demo_samples = _js_string_map(demo, "const NOTIFY_VAR_SAMPLES = {")
    assert demo_samples == SAMPLE_VALUES

    settings_js = _read(FRONTEND / "views" / "Settings.js")
    settings_samples = _js_string_map(settings_js, "const TEMPLATE_SAMPLES = {")
    # The Settings guide uses the same samples (plus the 2FA code
    # sample, which the guide never shows as a template variable).
    for key, value in SAMPLE_VALUES.items():
        assert settings_samples.get(key) == value, key
    assert settings_samples.get("client_name") == SAMPLE_VALUES["client_name"]

    # The guide lists every variable exactly once, in display order —
    # the % alias where one exists, else the canonical name — and
    # every guide entry resolves through the renderer.
    guide_names = [name for name, _ in VARIABLE_GUIDE]
    assert len(guide_names) == len(set(guide_names))
    display_names = set(VARIABLE_ALIASES) | {
        k for k in SAMPLE_VALUES if k not in VARIABLE_ALIASES.values()
    }
    assert set(guide_names) == display_names
    from services.template_render import render_template_text, sample_context

    ctx = sample_context()
    for name, _ in VARIABLE_GUIDE:
        assert render_template_text(f"%{name}%", ctx, "FB") != f"%{name}%", name



# ---- ApiDocs sync (v3.0.9) -------------------------------------------------
# The in-app API docs page (frontend/src/views/ApiDocs.js) drifted from
# the backend twice: the validate samples showed the full license record
# the public endpoint stopped returning in v3.0.6, and the endpoint
# table missed whole backend areas (2FA, roles, search, SMS, the v3.0.7
# notification settings). These tests pin the docs to the real backend
# so the next drift fails loudly instead of shipping stale samples.

def _apidocs_endpoints():
    """Parse the [method, path, i18n-key] rows of ApiDocs.js ENDPOINTS."""
    docs = _read(FRONTEND / "views" / "ApiDocs.js")
    start = docs.index("const ENDPOINTS = [")
    end = docs.index("];", start)
    body = docs[start:end]
    rows = re.findall(r'\["(GET|POST|PUT|DELETE|PATCH)",\s*"([^"]+)",\s*"([^"]+)"\]', body)
    assert rows, "no ENDPOINTS rows parsed from ApiDocs.js"
    return rows, docs


def _backend_routes():
    """(method, normalised path) for every real route — `{param}` names
    are normalised away, so docs `{id}` matches backend `{license_id}`.
    Uses app.openapi(): app.routes holds the 20 routers as lazy
    _IncludedRouter entries (no .path/.methods of their own), so a
    plain app.routes walk only sees the 5 top-level routes."""
    from main import app

    routes = set()
    for path, methods in app.openapi()["paths"].items():
        norm = re.sub(r"\{[^}]+\}", "{}", path)
        for method in methods:
            if method.upper() in ("GET", "POST", "PUT", "DELETE", "PATCH"):
                routes.add((method.upper(), norm))
    return routes


def test_apidocs_endpoints_exist_in_backend():
    """Every row of the ApiDocs endpoint table must be a real route."""
    rows, _ = _apidocs_endpoints()
    routes = _backend_routes()
    for method, path, _key in rows:
        bare = path.split("?")[0]
        norm = re.sub(r"\{[^}]+\}", "{}", bare)
        assert (method, norm) in routes, f"docs endpoint missing in backend: {method} {path}"


def test_apidocs_covers_new_v309_endpoints():
    """The v3.0.9 additions (2FA, captcha, roles, search, news, SMS,
    notification settings, key rotation) must all be in the table."""
    rows, _ = _apidocs_endpoints()
    have = {(m, p.split("?")[0]) for m, p, _ in rows}
    expected = {
        ("POST", "/api/auth/verify-2fa"),
        ("GET", "/api/auth/2fa/status"),
        ("POST", "/api/auth/2fa/setup"),
        ("POST", "/api/auth/2fa/verify"),
        ("POST", "/api/auth/2fa/disable"),
        ("GET", "/api/captcha/config"),
        ("POST", "/api/captcha/challenge"),
        ("POST", "/api/api-keys/{id}/rotate"),
        ("GET", "/api/roles"),
        ("POST", "/api/roles"),
        ("GET", "/api/roles/permissions"),
        ("PUT", "/api/roles/{id}"),
        ("DELETE", "/api/roles/{id}"),
        ("GET", "/api/news"),
        ("GET", "/api/search"),
        ("GET", "/api/sms/balance"),
        ("POST", "/api/sms/test"),
        ("GET", "/api/settings/notification-texts"),
        ("PUT", "/api/settings/notification-texts"),
        ("GET", "/api/settings/notification-channels"),
        ("PUT", "/api/settings/notification-channels"),
        ("GET", "/api/settings/notification-patterns"),
        ("PUT", "/api/settings/notification-patterns"),
        ("GET", "/api/settings/captcha-config"),
        ("PUT", "/api/settings/captcha-config"),
    }
    missing = expected - have
    assert not missing, f"endpoints missing from ApiDocs table: {sorted(missing)}"


def test_apidocs_validate_samples_show_minimal_response():
    """The validate samples must show the real 7-field LicenseValidateInfo
    (v3.0.6) — never the full record — and the observed-IP note in every
    language. The webhook payload sample must be the flat shape the
    backend actually sends (license_key, not a nested license object)."""
    _, docs = _apidocs_endpoints()
    # No stale "full record" shapes anywhere in the docs source.
    assert '"license": {...}' not in docs
    assert '"license": {"id": 12' not in docs
    assert '"product": {"id": 1, "name": "CloudPanel Pro"' not in docs
    # The cURL validate sample shows all 7 fields of the real response.
    start = docs.index("validate: {")
    curl = docs[start:docs.index("python:", start)]
    for field in ("product", "product_id", "billing_cycle", "status", "expires_at", "max_activations", "activations"):
        assert f'"{field}"' in curl, f"validate cURL sample missing field: {field}"
    # The observed-IP note is in every validate sample language (8x).
    assert docs.count("connection IP, not this field") == 8
    # The webhook payload is the flat license_payload shape.
    payload = docs[docs.index("const WEBHOOK_PAYLOAD"):docs.index("`;", docs.index("const WEBHOOK_PAYLOAD"))]
    assert '"license_key"' in payload
    assert '"license": {' not in payload


def test_calendar_events_frontend_paths_exist_in_backend():
    """v3.0.24 regression: the Calendar Events page showed a "Not Found"
    toast at the top on the real server because the frontend called
    /api/v1/calendar-events while the backend mounts the router at
    /api/calendar-events (no /v1/ segment, like every other router).
    The backend tests only ever hit the mounted path, so the mismatch
    slipped through. Every calendar-events call the frontend makes must
    resolve to a real backend route, and the demo mock must route the
    same path."""
    routes = _backend_routes()
    assert ("GET", "/api/calendar-events") in routes
    assert ("POST", "/api/calendar-events") in routes
    assert ("PUT", "/api/calendar-events/{}") in routes
    assert ("DELETE", "/api/calendar-events/{}") in routes
    call_re = re.compile(
        r'\b(get|post|put|del)\(\s*[`"](/calendar-events(?:/\$\{[^}]*\})?)'
        r'(?:\?[^`"]*)?[`"]'
    )
    for rel in ("views/CalendarEvents.js", "components/CalendarPopover.js"):
        src = _read(FRONTEND / rel)
        assert "/v1/calendar-events" not in src, rel
        calls = call_re.findall(src)
        assert calls, f"no calendar-events calls parsed from {rel}"
        for method, path in calls:
            norm = re.sub(r"/\$\{[^}]*\}", "/{}", path)
            want = ({"get": "GET", "post": "POST", "put": "PUT", "del": "DELETE"}[method], "/api" + norm)
            assert want in routes, f"frontend call has no backend route: {rel} {method} {path} -> {want}"
    mock = _read(FRONTEND / "utils" / "demoData.js")
    assert 'barePath === "/v1/calendar-events"' not in mock
    assert 'barePath === "/calendar-events"' in mock
    assert 'parts[0] === "calendar-events"' in mock
