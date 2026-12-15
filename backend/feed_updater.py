#!/usr/bin/env python3
"""Daily WAF database updater — run by the systemd timer
``license-manager-feed-update.timer`` (08:00 server local time,
installed by installation/install.sh) as the panel user:

    <venv python> <install>/backend/feed_updater.py

Refreshes every threat feed (FireHOL, Spamhaus DROP v4+v6, Tor exit
list with fallbacks, IPsum) and the GeoIP country database through
services.threat_feeds.refresh_all: download to temp, validate
(empty/HTML/truncated/count-sanity), atomic replace, per-feed
last_attempt_at/last_error recorded for the panel UI. A failure
keeps the previous data and is only logged — the next 08:00 run
retries. The running panel's lookup caches key on file mtime/size,
so new data is picked up without a restart; afterwards a WAF config
apply regenerates the nginx region rules from the fresh GeoIP data
(best effort — a failed apply leaves the previous live config and
the next panel WAF change re-applies).

Exit code 0 unless the updater itself crashes, so a single dead
feed never marks the systemd unit failed day after day; the journal
lines carry the per-feed outcome.
"""
import json
import os
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BACKEND_DIR))


def _load_env() -> None:
    env_file = BACKEND_DIR / ".env"
    try:
        from dotenv import load_dotenv

        load_dotenv(env_file)
    except ImportError:
        if env_file.exists():
            for line in env_file.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, _, value = line.partition("=")
                    os.environ.setdefault(key.strip(), value.strip())


def main() -> int:
    _load_env()
    from services import threat_feeds

    results = threat_feeds.refresh_all()
    for name, result in results.items():
        status = "ok" if result["ok"] else "FAILED"
        print(f"feed {name}: {status} entries={result['entries']}"
              + (f" error={result['error']}" if result.get("error")
                 else ""), flush=True)
    print("results: " + json.dumps(results), flush=True)

    # Regenerate nginx region rules from the fresh GeoIP data.
    try:
        from database import SessionLocal
        from services import waf as waf_service

        db = SessionLocal()
        try:
            apply_result = waf_service.apply_config(db)
            print(f"waf apply: ok={apply_result['ok']} "
                  f"error={apply_result.get('error')}", flush=True)
        finally:
            db.close()
    except Exception as exc:  # noqa: BLE001 - data already updated
        print(f"waf apply skipped/failed: {exc}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
