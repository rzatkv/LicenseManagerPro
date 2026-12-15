"""Addon feature switches (Jibit round, Reza 2026-12-15).

Two addons can be switched off from Settings -> Security by the main
admin: the IPPanel console and the Jibit inquiry system. When a
feature is OFF its Addons-menu item disappears for everyone, its page
is blocked, and its addon APIs refuse with 403 ``feature_disabled``.

Boundary (deliberate): the IPPanel switch gates ONLY the addon
console (``/api/ippanel/*``). Internal SMS plumbing that happens to
send through IPPanel — phone-login codes, 2FA SMS, notifications,
``/api/sms/*`` — is NOT gated, so switching the console off can never
lock anyone out of the panel or silently stop notifications. The
Jibit settings endpoints (keys + connection test) likewise stay
reachable for the main admin while Jibit is off, so it can be
re-enabled; inquiry/balance/report APIs refuse.

Defaults: both ON (IPPanel preserves existing behaviour; Jibit's menu
is still permission-gated and inquiries still need configured keys).
Stored as system settings ``feature_<name>_enabled`` = "on"/"off";
a missing key reads as ON, so existing installs are unaffected.
"""
from fastapi import Depends, HTTPException
from sqlalchemy.orm import Session

from database import get_db
from services.settings import get_setting_default, update_setting

FEATURES = ("ippanel", "jibit")

FEATURE_LABELS_FA = {
    "ippanel": "آی‌پی‌پنل",
    "jibit": "سیستم استعلام جیبیت",
}


def feature_key(name: str) -> str:
    return f"feature_{name}_enabled"


def is_feature_enabled(db: Session, name: str) -> bool:
    return get_setting_default(db, feature_key(name), "on") != "off"


def all_features(db: Session) -> dict:
    return {name: is_feature_enabled(db, name) for name in FEATURES}


def set_feature_enabled(db: Session, name: str, enabled: bool) -> dict:
    if name not in FEATURES:
        raise HTTPException(status_code=404, detail=f"Feature '{name}' not found")
    update_setting(db, feature_key(name), "on" if enabled else "off")
    return all_features(db)


def feature_disabled_error(name: str) -> HTTPException:
    label = FEATURE_LABELS_FA.get(name, name)
    return HTTPException(
        status_code=403,
        detail={
            "code": "feature_disabled",
            "feature": name,
            "message": f"{label} غیرفعال است. مدیر اصلی می‌تواند آن را از تنظیمات ← امنیت فعال کند.",
        },
    )


def require_feature(name: str):
    """FastAPI dependency: refuse with 403 feature_disabled when off."""

    def _check(db: Session = Depends(get_db)) -> None:
        if not is_feature_enabled(db, name):
            raise feature_disabled_error(name)

    return _check
