"""WAF routes — prefix /api/waf (aaPanel-style WAF round).

Reads require ``waf:read`` (no built-in role holds it by default —
only admin via "*"; the main admin grants it per role in Roles).
Every mutation is main-admin-only (require_admin), audit-logged as
``waf.*``, and returns ``apply: {ok, error}``: the DB change is kept
even when the nginx apply fails, the previous live config is
retained, and status.last_apply records the outcome.

POST /simulate is a read (it evaluates samples in Python, changes
nothing), so it takes waf:read like the GETs.
"""
import json

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from database import get_db
from models import (
    User,
    WafCustomRule,
    WafListEntry,
    WafRegionRule,
    WafTrafficRule,
)
from services import geoip, threat_feeds
from services import waf as waf_service
from services.audit import log_audit
from services.waf import WafValidationError
from utils.auth import require_admin
from utils.permissions import require_permission

router = APIRouter()

_read = require_permission("waf:read")


def _bad(exc: WafValidationError):
    raise HTTPException(status_code=400, detail=str(exc))


def _mutate(db: Session, user: User, action: str, entity_id,
            details: dict, payload: dict) -> dict:
    """Apply the config, audit-log, and merge apply into the payload."""
    apply_result = waf_service.apply_config(db)
    log_audit(db, user.email, action, "waf",
              str(entity_id) if entity_id is not None else None,
              {**details, "apply_ok": apply_result["ok"]})
    return {**payload, "apply": apply_result}


# ---------------------------------------------------------------------------
# Status + settings
# ---------------------------------------------------------------------------

@router.get("/status")
def waf_status(db: Session = Depends(get_db),
               _user: User = Depends(_read)):
    return waf_service.waf_status(db)


@router.get("/settings")
def get_settings(db: Session = Depends(get_db),
                 _user: User = Depends(_read)):
    return waf_service.load_settings(db)


@router.put("/settings")
def put_settings(body: dict = Body(...), db: Session = Depends(get_db),
                 current_user: User = Depends(require_admin)):
    if not body:
        raise HTTPException(status_code=400, detail="Nothing to update")
    try:
        merged = waf_service.validate_settings_partial(
            body, waf_service.load_settings(db))
    except WafValidationError as exc:
        _bad(exc)
    waf_service.save_settings(db, merged)
    return _mutate(db, current_user, "waf.settings", None,
                   {"changed": sorted(body)}, {"settings": merged})


# ---------------------------------------------------------------------------
# Black/white lists
# ---------------------------------------------------------------------------

def _check_kind(kind: str) -> None:
    if kind not in waf_service.LIST_KINDS:
        raise HTTPException(status_code=404, detail=f"Unknown list kind: {kind}")


@router.get("/lists/{kind}")
def get_list(kind: str, db: Session = Depends(get_db),
             _user: User = Depends(_read)):
    _check_kind(kind)
    return {"items": [waf_service.serialize_list_entry(e)
                      for e in waf_service.list_entries(db, kind)]}


@router.post("/lists/{kind}", status_code=201)
def add_list_entry(kind: str, body: dict = Body(...),
                   db: Session = Depends(get_db),
                   current_user: User = Depends(require_admin)):
    _check_kind(kind)
    try:
        cleaned = waf_service.validate_list_entry(
            kind, body.get("value"), body.get("end_value"),
            body.get("remarks"))
    except WafValidationError as exc:
        _bad(exc)
    existing = waf_service.list_entries(db, kind)
    if len(existing) >= waf_service.MAX_LIST_ENTRIES_PER_KIND:
        raise HTTPException(status_code=400, detail="List is full")
    if any(e.value == cleaned["value"]
           and e.end_value == cleaned["end_value"] for e in existing):
        raise HTTPException(status_code=400, detail="Entry already exists")
    entry = WafListEntry(kind=kind, **cleaned)
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return _mutate(db, current_user, "waf.list.add", entry.id,
                   {"kind": kind, "value": cleaned["value"]},
                   {"item": waf_service.serialize_list_entry(entry)})


@router.delete("/lists/{kind}/{entry_id}")
def delete_list_entry(kind: str, entry_id: int,
                      db: Session = Depends(get_db),
                      current_user: User = Depends(require_admin)):
    _check_kind(kind)
    entry = db.query(WafListEntry).filter(
        WafListEntry.id == entry_id, WafListEntry.kind == kind).first()
    if entry is None:
        raise HTTPException(status_code=404, detail="Entry not found")
    value = entry.value
    db.delete(entry)
    db.commit()
    return _mutate(db, current_user, "waf.list.delete", entry_id,
                   {"kind": kind, "value": value}, {"ok": True})


@router.post("/lists/{kind}/import")
def import_list(kind: str, body: dict = Body(...),
                db: Session = Depends(get_db),
                current_user: User = Depends(require_admin)):
    """One entry per line. IP lists: 'value' or 'value-end' or
    'value end'; UA/URL lists: the literal line. Invalid and
    duplicate lines are skipped and counted, never fatal."""
    _check_kind(kind)
    text = body.get("text")
    if not isinstance(text, str):
        raise HTTPException(status_code=400, detail="text must be a string")
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) > waf_service.MAX_IMPORT_LINES:
        raise HTTPException(
            status_code=400,
            detail=f"at most {waf_service.MAX_IMPORT_LINES} lines per import")
    existing = {(e.value, e.end_value)
                for e in waf_service.list_entries(db, kind)}
    added = skipped = 0
    for line in lines:
        value, end_value = line, None
        if kind in waf_service.IP_KINDS:
            parts = line.replace(",", " ").split()
            if len(parts) == 2:
                value, end_value = parts
            elif len(parts) == 1 and "-" in parts[0] and "/" not in parts[0]:
                value, _, end_value = parts[0].partition("-")
            elif len(parts) != 1:
                skipped += 1
                continue
        try:
            cleaned = waf_service.validate_list_entry(
                kind, value, end_value, None)
        except WafValidationError:
            skipped += 1
            continue
        key = (cleaned["value"], cleaned["end_value"])
        if key in existing:
            skipped += 1
            continue
        if len(existing) >= waf_service.MAX_LIST_ENTRIES_PER_KIND:
            skipped += 1
            continue
        existing.add(key)
        db.add(WafListEntry(kind=kind, **cleaned))
        added += 1
    db.commit()
    return _mutate(db, current_user, "waf.list.import", None,
                   {"kind": kind, "added": added, "skipped": skipped},
                   {"added": added, "skipped": skipped})


@router.get("/lists/{kind}/export")
def export_list(kind: str, db: Session = Depends(get_db),
                _user: User = Depends(_read)):
    _check_kind(kind)
    lines = []
    for entry in waf_service.list_entries(db, kind):
        if entry.expires_at is not None:
            continue  # temp bans are not config
        if entry.end_value:
            lines.append(f"{entry.value}-{entry.end_value}")
        else:
            lines.append(entry.value)
    return {"text": "\n".join(lines)}


@router.post("/lists/{kind}/clear")
def clear_list(kind: str, db: Session = Depends(get_db),
               current_user: User = Depends(require_admin)):
    _check_kind(kind)
    cleared = db.query(WafListEntry).filter(
        WafListEntry.kind == kind).delete()
    db.commit()
    return _mutate(db, current_user, "waf.list.clear", None,
                   {"kind": kind, "cleared": cleared}, {"ok": True})


# ---------------------------------------------------------------------------
# Region
# ---------------------------------------------------------------------------

@router.get("/countries")
def get_countries(_user: User = Depends(_read)):
    return {"items": geoip.country_list()}


@router.get("/region")
def get_region(db: Session = Depends(get_db),
               _user: User = Depends(_read)):
    return {"items": [waf_service.serialize_region(r)
                      for r in waf_service.region_rules(db)]}


@router.post("/region", status_code=201)
def add_region(body: dict = Body(...), db: Session = Depends(get_db),
               current_user: User = Depends(require_admin)):
    try:
        cleaned = waf_service.validate_region(body)
    except WafValidationError as exc:
        _bad(exc)
    if any(r.country_code == cleaned["country_code"]
           for r in waf_service.region_rules(db)):
        raise HTTPException(
            status_code=400,
            detail=f"a region rule for {cleaned['country_code']} already exists")
    rule = WafRegionRule(**cleaned)
    db.add(rule)
    db.commit()
    db.refresh(rule)
    return _mutate(db, current_user, "waf.region.add", rule.id, cleaned,
                   {"item": waf_service.serialize_region(rule)})


@router.put("/region/{rule_id}")
def update_region(rule_id: int, body: dict = Body(...),
                  db: Session = Depends(get_db),
                  current_user: User = Depends(require_admin)):
    rule = db.query(WafRegionRule).filter(WafRegionRule.id == rule_id).first()
    if rule is None:
        raise HTTPException(status_code=404, detail="Region rule not found")
    try:
        cleaned = waf_service.validate_region(
            body, base=waf_service.serialize_region(rule))
    except WafValidationError as exc:
        _bad(exc)
    if any(r.country_code == cleaned["country_code"] and r.id != rule_id
           for r in waf_service.region_rules(db)):
        raise HTTPException(
            status_code=400,
            detail=f"a region rule for {cleaned['country_code']} already exists")
    for key, value in cleaned.items():
        if key != "id":
            setattr(rule, key, value)
    db.commit()
    db.refresh(rule)
    return _mutate(db, current_user, "waf.region.update", rule.id, cleaned,
                   {"item": waf_service.serialize_region(rule)})


@router.delete("/region/{rule_id}")
def delete_region(rule_id: int, db: Session = Depends(get_db),
                  current_user: User = Depends(require_admin)):
    rule = db.query(WafRegionRule).filter(WafRegionRule.id == rule_id).first()
    if rule is None:
        raise HTTPException(status_code=404, detail="Region rule not found")
    code = rule.country_code
    db.delete(rule)
    db.commit()
    return _mutate(db, current_user, "waf.region.delete", rule_id,
                   {"country_code": code}, {"ok": True})


# ---------------------------------------------------------------------------
# Traffic rules
# ---------------------------------------------------------------------------

@router.get("/traffic")
def get_traffic(db: Session = Depends(get_db),
                _user: User = Depends(_read)):
    entries = waf_service.read_log_entries()
    hits = waf_service.traffic_hits(db, entries)
    return {"items": [
        waf_service.serialize_traffic(
            r, hits=hits.get(r.id, r.hits) if entries else r.hits)
        for r in waf_service.traffic_rules(db)]}


@router.post("/traffic", status_code=201)
def add_traffic(body: dict = Body(...), db: Session = Depends(get_db),
                current_user: User = Depends(require_admin)):
    try:
        cleaned = waf_service.validate_traffic(body)
    except WafValidationError as exc:
        _bad(exc)
    rule = WafTrafficRule(**cleaned)
    db.add(rule)
    db.commit()
    db.refresh(rule)
    return _mutate(db, current_user, "waf.traffic.add", rule.id, cleaned,
                   {"item": waf_service.serialize_traffic(rule)})


@router.put("/traffic/{rule_id}")
def update_traffic(rule_id: int, body: dict = Body(...),
                   db: Session = Depends(get_db),
                   current_user: User = Depends(require_admin)):
    rule = db.query(WafTrafficRule).filter(
        WafTrafficRule.id == rule_id).first()
    if rule is None:
        raise HTTPException(status_code=404, detail="Traffic rule not found")
    base = {k: v for k, v in waf_service.serialize_traffic(rule).items()
            if k not in ("id", "hits")}
    try:
        cleaned = waf_service.validate_traffic(body, base=base)
    except WafValidationError as exc:
        _bad(exc)
    for key, value in cleaned.items():
        setattr(rule, key, value)
    db.commit()
    db.refresh(rule)
    return _mutate(db, current_user, "waf.traffic.update", rule.id, cleaned,
                   {"item": waf_service.serialize_traffic(rule)})


@router.delete("/traffic/{rule_id}")
def delete_traffic(rule_id: int, db: Session = Depends(get_db),
                   current_user: User = Depends(require_admin)):
    rule = db.query(WafTrafficRule).filter(
        WafTrafficRule.id == rule_id).first()
    if rule is None:
        raise HTTPException(status_code=404, detail="Traffic rule not found")
    name = rule.name
    db.delete(rule)
    db.commit()
    return _mutate(db, current_user, "waf.traffic.delete", rule_id,
                   {"name": name}, {"ok": True})


# ---------------------------------------------------------------------------
# Custom rules
# ---------------------------------------------------------------------------

@router.get("/custom")
def get_custom(db: Session = Depends(get_db),
               _user: User = Depends(_read)):
    entries = waf_service.read_log_entries()
    hits = waf_service.custom_hits(db, entries)
    return {"items": [
        waf_service.serialize_custom(
            r, hits=hits.get(r.id, r.hits) if entries else r.hits)
        for r in waf_service.custom_rules(db)]}


def _store_custom(cleaned: dict) -> dict:
    stored = dict(cleaned)
    stored["conditions"] = json.dumps(cleaned["conditions"])
    return stored


@router.post("/custom", status_code=201)
def add_custom(body: dict = Body(...), db: Session = Depends(get_db),
               current_user: User = Depends(require_admin)):
    try:
        cleaned = waf_service.validate_custom(body)
    except WafValidationError as exc:
        _bad(exc)
    rule = WafCustomRule(**_store_custom(cleaned))
    db.add(rule)
    db.commit()
    db.refresh(rule)
    return _mutate(db, current_user, "waf.custom.add", rule.id,
                   {"name": cleaned["name"]},
                   {"item": waf_service.serialize_custom(rule)})


@router.put("/custom/{rule_id}")
def update_custom(rule_id: int, body: dict = Body(...),
                  db: Session = Depends(get_db),
                  current_user: User = Depends(require_admin)):
    rule = db.query(WafCustomRule).filter(WafCustomRule.id == rule_id).first()
    if rule is None:
        raise HTTPException(status_code=404, detail="Custom rule not found")
    base = {k: v for k, v in waf_service.serialize_custom(rule).items()
            if k not in ("id", "hits")}
    try:
        cleaned = waf_service.validate_custom(body, base=base)
    except WafValidationError as exc:
        _bad(exc)
    for key, value in _store_custom(cleaned).items():
        setattr(rule, key, value)
    db.commit()
    db.refresh(rule)
    return _mutate(db, current_user, "waf.custom.update", rule.id,
                   {"name": cleaned["name"]},
                   {"item": waf_service.serialize_custom(rule)})


@router.delete("/custom/{rule_id}")
def delete_custom(rule_id: int, db: Session = Depends(get_db),
                  current_user: User = Depends(require_admin)):
    rule = db.query(WafCustomRule).filter(WafCustomRule.id == rule_id).first()
    if rule is None:
        raise HTTPException(status_code=404, detail="Custom rule not found")
    name = rule.name
    db.delete(rule)
    db.commit()
    return _mutate(db, current_user, "waf.custom.delete", rule_id,
                   {"name": name}, {"ok": True})


@router.post("/custom/{rule_id}/copy", status_code=201)
def copy_custom(rule_id: int, db: Session = Depends(get_db),
                current_user: User = Depends(require_admin)):
    rule = db.query(WafCustomRule).filter(WafCustomRule.id == rule_id).first()
    if rule is None:
        raise HTTPException(status_code=404, detail="Custom rule not found")
    clone = WafCustomRule(
        name=f"{rule.name} (copy)"[:100],
        enabled=rule.enabled,
        conditions=rule.conditions,
        action_status=rule.action_status,
    )
    db.add(clone)
    db.commit()
    db.refresh(clone)
    return _mutate(db, current_user, "waf.custom.copy", clone.id,
                   {"source_id": rule_id, "name": clone.name},
                   {"item": waf_service.serialize_custom(clone)})


# ---------------------------------------------------------------------------
# Blockade + analytics (log-derived reads)
# ---------------------------------------------------------------------------

@router.get("/blockade")
def get_blockade(type: str = Query(default="interception"),
                 search: str = Query(default=""),
                 date: str = Query(default="all"),
                 page: int = Query(default=1),
                 per_page: int = Query(default=10),
                 _user: User = Depends(_read)):
    try:
        return waf_service.blockade(
            waf_service.read_log_entries(), type, search, date, page,
            per_page)
    except WafValidationError as exc:
        _bad(exc)


@router.post("/blockade/block-ip")
def blockade_block_ip(body: dict = Body(...), db: Session = Depends(get_db),
                      current_user: User = Depends(require_admin)):
    try:
        cleaned = waf_service.validate_list_entry(
            "ip-blacklist", body.get("ip"), None, body.get("remarks"))
    except WafValidationError as exc:
        _bad(exc)
    existing = [e for e in waf_service.list_entries(db, "ip-blacklist")
                if e.value == cleaned["value"] and e.end_value is None]
    if existing:
        entry = existing[0]
    else:
        entry = WafListEntry(kind="ip-blacklist", **cleaned)
        db.add(entry)
        db.commit()
        db.refresh(entry)
    return _mutate(db, current_user, "waf.blockade.block_ip", entry.id,
                   {"ip": cleaned["value"]},
                   {"ok": True,
                    "item": waf_service.serialize_list_entry(entry)})


@router.post("/blockade/white-url")
def blockade_white_url(body: dict = Body(...), db: Session = Depends(get_db),
                       current_user: User = Depends(require_admin)):
    try:
        cleaned = waf_service.validate_list_entry(
            "url-whitelist", body.get("url"), None, body.get("remarks"))
    except WafValidationError as exc:
        _bad(exc)
    existing = [e for e in waf_service.list_entries(db, "url-whitelist")
                if e.value == cleaned["value"]]
    if existing:
        entry = existing[0]
    else:
        entry = WafListEntry(kind="url-whitelist", **cleaned)
        db.add(entry)
        db.commit()
        db.refresh(entry)
    return _mutate(db, current_user, "waf.blockade.white_url", entry.id,
                   {"url": cleaned["value"]},
                   {"ok": True,
                    "item": waf_service.serialize_list_entry(entry)})


@router.post("/blockade/clear-log")
def blockade_clear_log(db: Session = Depends(get_db),
                       current_user: User = Depends(require_admin)):
    path = waf_service.log_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8"):
            pass  # truncate; nginx keeps appending (copytruncate-style)
        apply_result = {"ok": True, "error": None}
    except OSError as exc:
        apply_result = {"ok": False, "error": str(exc)[:300]}
    log_audit(db, current_user.email, "waf.blockade.clear_log", "waf",
              None, {"apply_ok": apply_result["ok"]})
    return {"ok": apply_result["ok"], "apply": apply_result}


@router.get("/overview")
def get_overview(date: str = Query(default="today"),
                 _user: User = Depends(_read)):
    try:
        return waf_service.overview(waf_service.read_log_entries(), date)
    except WafValidationError as exc:
        _bad(exc)


@router.get("/realtime")
def get_realtime(_user: User = Depends(_read)):
    return waf_service.realtime(waf_service.read_log_entries())


@router.get("/attack-map")
def get_attack_map(_user: User = Depends(_read)):
    return waf_service.attack_map(waf_service.read_log_entries())


@router.get("/report")
def get_report(date: str | None = Query(default=None),
               from_date: str | None = Query(default=None, alias="from"),
               to_date: str | None = Query(default=None, alias="to"),
               _user: User = Depends(_read)):
    try:
        return waf_service.report(
            waf_service.read_log_entries(), date, from_date, to_date)
    except WafValidationError as exc:
        _bad(exc)


# ---------------------------------------------------------------------------
# Simulate + export/import/restore
# ---------------------------------------------------------------------------

@router.post("/simulate")
def post_simulate(db: Session = Depends(get_db),
                  _user: User = Depends(_read)):
    return waf_service.simulate(db)


@router.get("/export-config")
def export_config(db: Session = Depends(get_db),
                  _user: User = Depends(_read)):
    return {"config": waf_service.export_config(db)}


@router.post("/import-config")
def import_config(body: dict = Body(...), db: Session = Depends(get_db),
                  current_user: User = Depends(require_admin)):
    try:
        waf_service.import_config(db, body.get("config"))
    except WafValidationError as exc:
        _bad(exc)
    return _mutate(db, current_user, "waf.import_config", None, {},
                   {"ok": True})


@router.post("/threat-feeds/update")
def update_threat_feeds(db: Session = Depends(get_db),
                        current_user: User = Depends(require_admin)):
    """Manual refresh of every threat feed + GeoIP (main-admin, like
    every WAF mutation). Failures keep the previous data and are
    reported per feed, never as a wholesale error."""
    results = threat_feeds.refresh_all()
    # Regenerate nginx region rules from the fresh GeoIP data; the
    # lookup caches already picked the new files up via mtime.
    return _mutate(
        db, current_user, "waf.threat_feeds.update", None,
        {"results": {name: r["ok"] for name, r in results.items()}},
        {"results": results,
         "feeds": threat_feeds.feed_status(),
         "next_update_at": threat_feeds.next_scheduled_update()})


@router.post("/restore-defaults")
def restore_defaults(db: Session = Depends(get_db),
                     current_user: User = Depends(require_admin)):
    waf_service.restore_defaults(db)
    return _mutate(db, current_user, "waf.restore_defaults", None, {},
                   {"ok": True})
