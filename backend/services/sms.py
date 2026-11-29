"""SMS provider (v3.0.14) — IPPanel only.

Config is one JSON setting, `sms_config`:

    {"active_provider": "ippanel" | "",
     "providers": {"ippanel": {"api_key": "...", "sender": "..."}}}

IPPanel is the ONLY SMS provider. Kavenegar and Faraz SMS
(Melipayamak) were removed in v3.0.14: `set_sms_config` rejects any
other provider name, and `get_sms_config` normalises a stored config
from an older install — a stored `active_provider` of "kavenegar" or
"faraz" (or any other value) becomes "" and stored credentials for
removed providers are dropped, so an old install degrades to "SMS
not configured" instead of crashing. Credentials are server-side
only: the public view returns only `configured` flags, never the
secrets.

IPPanel backend: REAL Edge client in services/sms_ippanel.py
(verified against github.com/ippanelcom/Edge-Document): POST
https://edge.ippanel.com/v1/api/send with header
``Authorization: <raw API key>`` and body
{"sending_type": "webservice", "from_number": ..., "message": ...,
"params": {"recipients": [...]}}; credit via GET
https://edge.ippanel.com/v1/api/payment/credit/mine. Older Mediana
REST uses http://rest.ippanel.com/v1/messages (NOT used here).
"""
import json
import logging

from sqlalchemy.orm import Session

from services.settings import get_setting_default

logger = logging.getLogger(__name__)

PROVIDERS = ("ippanel",)

# Fields each provider needs; used by the admin endpoint + Settings UI.
PROVIDER_FIELDS = {
    "ippanel": ("api_key", "sender"),
}

_DEFAULT_CONFIG = {"active_provider": "", "providers": {p: {} for p in PROVIDERS}}


def get_sms_config(db: Session) -> dict:
    """Full config (server-side only; contains secrets).

    Normalises configs stored by older installs: an
    `active_provider` other than "ippanel" (e.g. a removed provider
    such as "kavenegar" or "faraz") becomes "", and stored entries
    for removed providers are dropped — they are never read.
    """
    try:
        cfg = json.loads(get_setting_default(db, "sms_config", "{}") or "{}")
    except (ValueError, TypeError):
        cfg = {}
    merged = json.loads(json.dumps(_DEFAULT_CONFIG))
    merged.update(cfg)
    merged["providers"] = {
        **{p: {} for p in PROVIDERS},
        **{k: v for k, v in (cfg.get("providers") or {}).items() if k in PROVIDERS},
    }
    if merged.get("active_provider") not in ("", *PROVIDERS):
        merged["active_provider"] = ""
    return merged


def public_sms_config(db: Session) -> dict:
    """What the admin UI may see: active provider + per-provider
    `configured` flags, never any credential."""
    cfg = get_sms_config(db)
    return {
        "active_provider": cfg.get("active_provider") or "",
        "providers": {
            name: {
                "configured": any(
                    (fields.get(f) or "").strip()
                    for f in PROVIDER_FIELDS[name]
                    if f != "sender"
                ),
                "sender": (fields.get("sender") or ""),
            }
            for name, fields in cfg["providers"].items()
        },
    }


def set_sms_config(db: Session, payload: dict) -> dict:
    """Merge an admin update into the stored config.

    IPPanel is the only SMS provider: setting `active_provider` to
    anything other than "ippanel" or "" is rejected, as is any
    provider entry other than "ippanel". Credentials already stored
    are kept when the payload omits them (empty string keeps the
    stored value); "__CLEAR__" removes a stored secret.
    """
    from services.settings import update_setting

    cfg = get_sms_config(db)
    active = payload.get("active_provider")
    if active is not None:
        if active not in ("", *PROVIDERS):
            raise ValueError(
                f"Unknown SMS provider: {active!r} — IPPanel is the only SMS provider"
            )
        cfg["active_provider"] = active
    incoming = payload.get("providers") or {}
    for name, fields in incoming.items():
        if name not in PROVIDERS:
            raise ValueError(
                f"Unknown SMS provider: {name!r} — IPPanel is the only SMS provider"
            )
        if not isinstance(fields, dict):
            raise ValueError(f"Provider {name!r} config must be an object")
        for field, value in fields.items():
            # "configured" is a read-only computed flag the GET response
            # adds (public_sms_config); the Settings UI used to echo the
            # whole provider object back on save, so the flag arrived
            # here and was rejected as unknown. Ignore it — every other
            # unknown field is still rejected below.
            if field == "configured":
                continue
            if field not in PROVIDER_FIELDS[name]:
                raise ValueError(f"Unknown field {field!r} for provider {name!r}")
            if value == "__CLEAR__":
                cfg["providers"][name].pop(field, None)
            elif value not in (None, ""):
                cfg["providers"][name][field] = str(value)
    update_setting(db, "sms_config", json.dumps(cfg))
    return public_sms_config(db)


def active_provider(db: Session) -> str:
    return get_sms_config(db).get("active_provider") or ""


def send_pattern_sms(db: Session, to: str, pattern_code: str, params: dict) -> bool:
    """Send one IPPanel PATTERN sms (v3.0.7).

    IPPanel-only: returns False when IPPanel is not the active
    provider or is not configured. The Edge pattern send allows
    exactly ONE recipient per call — callers loop per phone.
    Failures are logged, never raised.
    """
    cfg = get_sms_config(db)
    if cfg.get("active_provider") != "ippanel":
        return False
    fields = (cfg.get("providers") or {}).get("ippanel") or {}
    try:
        from services import sms_ippanel as ippanel

        try:
            ippanel.send_pattern(
                fields["api_key"], fields.get("sender", ""), pattern_code, to, params
            )
        except ippanel.IppanelAuthError:
            logger.warning("SMS pattern send via IPPanel failed: API key rejected")
            return False
        except ippanel.IppanelError as exc:
            logger.warning("SMS pattern send via IPPanel failed: %s", exc)
            return False
        return True
    except KeyError:
        logger.warning("SMS provider IPPanel is active but missing credentials")
        return False
    except Exception as exc:  # noqa: BLE001 - provider failure must not break callers
        logger.warning("SMS pattern send via IPPanel failed: %s", exc)
        return False


def send_sms(db: Session, to: str, text: str) -> bool:
    """Send one SMS via IPPanel, the single SMS provider. Returns
    False when IPPanel is not active/configured or the provider call
    fails (the failure is logged, never raised — callers must not
    break on it).
    """
    cfg = get_sms_config(db)
    name = cfg.get("active_provider") or ""
    if name != "ippanel":
        logger.warning("SMS not configured: no SMS provider is active")
        return False
    fields = cfg["providers"].get(name) or {}
    try:
        # Real Edge client (services/sms_ippanel.py) — the endpoint,
        # auth header and body shape are pinned by the official
        # Edge reference; do not "simplify" them back.
        from services import sms_ippanel as ippanel

        try:
            ippanel.send_webservice(
                fields["api_key"], fields.get("sender", ""), to, text
            )
        except ippanel.IppanelAuthError:
            logger.warning("SMS send via IPPanel failed: API key rejected")
            return False
        except ippanel.IppanelError as exc:
            logger.warning("SMS send via IPPanel failed: %s", exc)
            return False
        return True
    except KeyError:
        logger.warning("SMS provider IPPanel is active but missing credentials")
        return False
    except Exception as exc:  # noqa: BLE001 - provider failure must not break callers
        logger.warning("SMS send via IPPanel failed: %s", exc)
        return False
