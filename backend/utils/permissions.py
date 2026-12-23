"""Role-based permissions (v2.0).

Roles (exact strings): "admin", "manager", "support", "viewer".

- admin: everything.
- manager: everything except managing users/roles and deleting settings.
- support: read everything; no deletes, no product/user/settings writes.
- viewer: read-only.

The legacy "user" role (pre-v2.0) is treated as "support" for permission
checks, so old accounts keep working; new users must use one of the four
roles above (see services/users.py USER_ROLES).
"""
from fastapi import Depends, HTTPException

from models import User
from utils.auth import get_current_user

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "admin": {"*"},
    "manager": {
        "products:write",
        "languages:write",
        "settings:write",
        "system:check-expiring",
        "audit:read",
        # v3.0.4: granular settings + module/download + update-check
        # permissions (defaults preserve the old settings:write access).
        "security:license-locking",
        "security:captcha",
        "sms:read",
        "sms:write",
        "email:write",
        "telegram:write",
        "system:update-check",
        # v3.0.6 (security, L14): dashboard:read existed in
        # ALL_PERMISSIONS but in NO role's set, so every non-admin got
        # 403 on /api/dashboard/* — the panel's home page was admin-only.
        # The dashboard is read-only data; every role that can log in
        # can read it.
        "dashboard:read",
    },
    "support": {
        "sms:read",
        # v3.0.4: module downloads are a read; every builtin role keeps
        # the access it had when downloads were open to all logins.
        # v3.0.6 (security, L14): see the manager note above.
        "dashboard:read",
    },
    "viewer": {
        # v3.0.4: read-only.
        # existed). The viewer's OWN dashboard personalization needs no
        # permission — it is per-user data, scoped by current_user.
        # v3.0.6 (security, L14): see the manager note above.
        "dashboard:read",
    },
    # Legacy pre-v2.0 role, kept working as "support".
    "user": {"dashboard:read", "sms:read"},
}

# v3.0.4: keys added in this version, per builtin role, for the
# seed_roles() merge — existing installs keep their stored builtin
# rows, so new defaults are merged in (added only, never removed, so
# an admin's deliberate removal of an old permission is untouched).
ROLE_PERMISSION_ADDITIONS_V304: dict[str, set[str]] = {
    "manager": {
        "security:license-locking",
        "security:captcha",
        "sms:write",
        "email:write",
        "telegram:write",
        "system:update-check",
    },
    "support": set(),
    "viewer": set(),
}

# v3.0.6 (security, L14): the same migration record for this version —
# existing installs merge dashboard:read into their stored builtin
# rows via seed_roles, so upgraded panels get the fix too.
ROLE_PERMISSION_ADDITIONS_V306: dict[str, set[str]] = {
    "manager": {"dashboard:read"},
    "support": {"dashboard:read"},
    "viewer": {"dashboard:read"},
}

# Security audit (B-F7): sms:read was in ALL_PERMISSIONS but in NO
# builtin role's set, so a manager who may WRITE the SMS config could
# not READ the balance (and support could not read it either). Same
# merge record as V304/V306 — existing installs pick it up via
# seed_roles; new installs get it from ROLE_PERMISSIONS above.
ROLE_PERMISSION_ADDITIONS_SMS_READ: dict[str, set[str]] = {
    "manager": {"sms:read"},
    "support": {"sms:read"},
}

# Permissions removed 2026-12-15 with the Licenses/Downloads/API-keys
# menus and the module API: seed_roles strips them from stored
# built-in role rows so upgraded panels do not keep dead grants.
REMOVED_PERMISSIONS: set[str] = {
    "licenses:create", "licenses:renew", "licenses:write",
    "licenses:delete", "api_keys:create", "api_keys:write",
    "downloads:read",
}

# Every permission key the app knows (v2.3, shown as a checklist in the
# Roles page). Built-in roles above are the seeded defaults.
ALL_PERMISSIONS: list[str] = sorted(
    {
        "products:write",
        "languages:write",
        "settings:write",
        "system:check-expiring",
        "audit:read",
        "audit:delete",
        "users:write",
        "roles:write",
        # v3.0.4: granular permissions for everything that needed
        # access control but had no permission entry (audit round).
        # security:twofa-model is admin-only by design (the 2FA model
        # is a global policy set only by the main admin); the rest
        # default to the access their endpoint had before.
        "security:twofa-model",
        "security:license-locking",
        "security:captcha",
        "sms:write",
        "sms:read",
        "email:write",
        "telegram:write",
        "notifications:write",
        "blacklist:write",
        "dashboard:read",
        "system:update",
        "system:update-check",
        # Audit-logs round (v3.0.40): per-page view permissions for the
        # firewall / network / database addon pages. NO built-in role
        # gets them by default — only the admin role holds them via
        # "*"; the main admin grants them per role in Roles.
        "firewall:read",
        "network:read",
        "database:read",
        # Web terminal round: opening the root web terminal. Like the
        # addon page permissions above, NO built-in role gets it by
        # default — only the admin role holds it via "*"; the main
        # admin grants it per role in Roles.
        "terminal:use",
        # System monitor round: viewing the monitor page + history.
        # Same pattern as terminal:use — NO built-in role gets it by
        # default; only the admin role holds it via "*"; the main
        # admin grants it per role in Roles. Settings/clear stay
        # main-admin-only regardless.
        "monitor:read",
        # WAF round: viewing the WAF page + its reports. Same pattern
        # as monitor:read — NO built-in role gets it by default; only
        # the admin role holds it via "*"; the main admin grants it
        # per role in Roles. Every WAF mutation stays main-admin-only
        # regardless of waf:read.
        "waf:read",
        # Cron round: viewing the Cron page (tasks, logs, schedule,
        # script library). Same pattern as waf:read — NO built-in
        # role gets it by default; only the admin role holds it via
        # "*"; the main admin grants it per role in Roles. Every
        # cron mutation + Execute now stays main-admin-only
        # regardless of cron:read.
        "cron:read",
        # FTP round: categorized permissions for the Pure-FTPd page.
        # Same pattern as cron:read — NO built-in role gets any of
        # them by default; only the admin role holds them via "*";
        # the main admin grants them per role in Roles. Each key
        # grants only its slice (read / create / update+reset /
        # delete / service+settings+SSL / logs), server-enforced on
        # every /api/ftp endpoint.
        "ftp:read",
        "ftp:create",
        "ftp:update",
        "ftp:delete",
        "ftp:service",
        "ftp:logs",
        # SSL page round (panel HTTPS certificate, aaPanel-style):
        # same pattern — default none, main admin via "*". ssl:read
        # = status, ssl:apply = Let's Encrypt apply/renew + custom
        # upload, ssl:settings = auto-renew / force-HTTPS / HSTS.
        "ssl:read",
        "ssl:apply",
        "ssl:settings",
        # Jibit inquiry round: categorized permissions for the
        # «استعلام جیبیت» Addons page. Same pattern — NO built-in role
        # gets them by default; only the admin role holds them via
        # "*"; the main admin grants them per role in Roles.
        # jibit:read = view page/balance/usage, jibit:query = run
        # inquiries. Keys stay main-admin-only regardless.
        "jibit:read",
        "jibit:query",
        # Products round (2026-12-15): categorized permissions for the
        # NEW product features. Same pattern as jibit:read — NO
        # built-in role gets them by default; only the admin role
        # holds them via "*"; the main admin grants them per role in
        # Roles. products:pricing = view/manage priced periods,
        # products:files = upload/list/download/delete version files.
        # Plain product CRUD stays on the existing products:write.
        "products:pricing",
        "products:files",
        # Customers round (کاربران, Reza 2026-12-15): categorized
        # permissions for the customers page. Same pattern — NO
        # built-in role gets any of them by default; only the admin
        # role holds them via "*"; the main admin grants them per
        # role in Roles. customers:read = list/detail/groups list,
        # create/update/delete = the matching mutations (group
        # create/update/delete ride the same keys), verify = mobile
        # OTP + Shahkar, email verification, password change and
        # customer 2FA provisioning.
        "customers:read",
        "customers:create",
        "customers:update",
        "customers:delete",
        "customers:verify",
        # Tickets round (2026-12-15): categorized permissions for the
        # support-ticket system + departments. Same pattern — NO
        # built-in role gets them by default; only the admin role
        # holds them via "*"; the main admin grants them per role.
        "tickets:read",
        "tickets:create",
        "tickets:reply",
        "tickets:update",
        "tickets:delete",
        "departments:read",
        "departments:write",
        "departments:delete",
        # Finance round (2026-12-15): orders, invoices,
        # transactions + financial reports. Default none.
        "orders:read", "orders:create", "orders:update", "orders:delete",
        "invoices:read", "invoices:create", "invoices:update",
        "invoices:delete",
        "finance:read", "finance:write", "reports:read",
        # Magazine round (مجله, 2026-12-16): categorized permissions
        # for articles/categories/tags + comment moderation. Same
        # pattern — NO built-in role gets them by default; only the
        # admin role holds them via "*"; the main admin grants them
        # per role in Roles. magazine:read = admin list/detail +
        # moderation queue view, magazine:write = create/edit/delete
        # drafts, categories, tags and moderate comments,
        # magazine:publish = publish/schedule/unpublish articles.
        "magazine:read", "magazine:write", "magazine:publish",
        # Analytics + SEO round (آمار و سئو, 2026-12-16): same
        # pattern — NO built-in role gets them by default; only the
        # admin role holds them via "*". analytics:read = the
        # آمار و سئو page + Search Console report,
        # analytics:settings = GA4/GSC/retention settings + purge.
        "analytics:read", "analytics:settings",
        # File manager round («مدیریت فایل», Reza 2026-12-23):
        # categorized permissions for the Addons file-manager page.
        # Same pattern — NO built-in role gets any of them by
        # default; only the admin role holds them via "*"; the main
        # admin grants them per role in Roles. files:read = roots /
        # list / info / view text content, files:create = new file /
        # folder / upload, files:update = edit content / rename,
        # files:delete = delete entries, files:download = download.
        "files:read",
        "files:create",
        "files:update",
        "files:delete",
        "files:download",
    }
)


def _permissions_for_user(user) -> set[str]:
    """Effective permission set for a user.

    v2.3: when the user links to a Role row (role_id), the row's
    permission list wins. Otherwise the legacy role-name map above
    applies, so pre-v2.3 accounts keep working unchanged.
    """
    import json

    role_row = getattr(user, "role_row", None)
    if role_row is not None:
        try:
            perms = set(json.loads(role_row.permissions or "[]"))
        except (ValueError, TypeError):
            perms = set()
        return perms
    return ROLE_PERMISSIONS.get(user.role, set())


def user_permissions(user) -> list[str]:
    """Effective permission list for a user, sorted.

    The same set user_has_permission() checks: the linked Role row's
    JSON permissions when present, else the builtin role map.
    ["*"] for the admin role (and any custom role holding "*").
    """
    return sorted(_permissions_for_user(user))


def role_has_permission(role: str, perm: str) -> bool:
    perms = ROLE_PERMISSIONS.get(role, set())
    return "*" in perms or perm in perms


def user_has_permission(user, perm: str) -> bool:
    perms = _permissions_for_user(user)
    return "*" in perms or perm in perms


def user_can_see_license_keys(user) -> bool:
    """M8 (v3.0.37, user decision 2026-12-04): admin, manager AND
    support see full license keys — support needs them to resolve
    customer issues. ONLY the viewer role (بیننده, the read-only role)
    must NOT see license keys. A custom role counts as viewer only
    when its linked Role row is the built-in viewer row (slug
    "viewer"); the legacy role string is checked the same way. The
    legacy pre-v2.0 "user" role is support-equivalent, so it sees
    keys."""

    if getattr(user, "role", None) == "viewer":
        return False
    role_row = getattr(user, "role_row", None)
    if role_row is not None and getattr(role_row, "slug", None) == "viewer":
        return False
    return True


def require_permission(perm: str):
    """FastAPI dependency factory: the current user must hold `perm`."""

    def _check(current_user: User = Depends(get_current_user)) -> User:
        if not user_has_permission(current_user, perm):
            raise HTTPException(
                status_code=403,
                detail=f"Permission '{perm}' required",
            )
        return current_user

    return _check


def require_admin_or_manager(current_user: User = Depends(get_current_user)) -> User:
    """Dependency: the current user must be an admin or a manager.

    v2.3: a custom role counts when it holds the manager-level
    "settings:write" permission (or "*").
    """
    if (
        current_user.role not in ("admin", "manager")
        and not user_has_permission(current_user, "settings:write")
        and not user_has_permission(current_user, "*")
    ):
        raise HTTPException(
            status_code=403, detail="Admin or manager privileges required"
        )
    return current_user
