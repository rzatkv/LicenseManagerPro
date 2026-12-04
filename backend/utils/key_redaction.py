"""M8 remainder (v3.0.38): redact license keys from notification text and
audit-log details for viewer-role callers.

v3.0.37 stripped keys from the licenses list/detail/search responses, but
notification messages embed the key in free text ("License <key> for ...")
and audit rows carry it in their details dict ({"key": ...},
{"license_key": ...}, and rendered channel text). A viewer who can read
either endpoint could read the real keys there, so both endpoints redact
server-side, the same way serialize_license(hide_key=True) does:

- structured key fields ("key" / "license_key") become None, exactly like
  a stripped license key — the frontend renders them as Hidden/پنهان;
- free-text strings have every live license key replaced with "Hidden"
  (the messages are stored in English, so the English word fits).

Redaction is exact-match against the live license keys in the database:
no regex, so no other dashed token (UUID, API key prefix) is ever
touched. A key whose license was already deleted no longer matches —
that key is dead, and its structured field is still nulled by name.
"""

from models import License

# Details-dict fields that hold a license key by name.
KEY_FIELDS = ("key", "license_key")

REPLACEMENT = "Hidden"


def live_license_keys(db) -> list[str]:
    """Every license key currently in the database."""
    return [k for (k,) in db.query(License.key).all() if k]


def redact_text(text: str | None, keys: list[str]) -> str | None:
    """Replace every live license key in free text with "Hidden"."""
    if not text or not keys:
        return text
    out = text
    for key in keys:
        if key:
            out = out.replace(key, REPLACEMENT)
    return out


def redact_details(details, keys: list[str]):
    """Redact license keys from an audit-log details value (dict/list/str).

    Structured "key"/"license_key" fields become None (same as a
    stripped license key); any other string has live keys replaced.
    """
    if isinstance(details, dict):
        return {
            field: (
                None
                if field in KEY_FIELDS
                else redact_details(value, keys)
            )
            for field, value in details.items()
        }
    if isinstance(details, list):
        return [redact_details(item, keys) for item in details]
    if isinstance(details, str):
        return redact_text(details, keys)
    return details
