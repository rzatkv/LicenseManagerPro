"""Country GeoIP lookup from the MaxMind GeoLite2 country CSV.

The installer downloads the GeoLite2 country CSVs redistributed by
sapics/ip-location-db (GitHub releases; DB-IP country lite only as a
fallback when that fails and no file exists yet - DB-IP mapped
datacenter/VPN ranges to the registration country, e.g. a London
address to FR) and merges them into
``<install>/waf/geoip-country.csv.gz``. Format per line (no header):
``start_ip,end_ip,CC`` for IPv4 and IPv6 ranges. This module loads it
into sorted integer ranges and answers:

* ``lookup(ip)`` -> ISO alpha-2 code or None (bisect),
* ``ranges_for_country(code)`` -> [(start_ip, end_ip), ...] for the
  nginx ``geo`` block the WAF generator emits,
* ``country_list()`` -> [{code, name}] from the embedded ISO table
  (the frontend localizes names via Intl.DisplayNames).

A missing/corrupt file is NOT an error: every function degrades to
"unknown country" so region rules simply never match and the rest of
the WAF keeps working. The parsed data is cached and reloaded when
the file's mtime/size changes (the installer refreshes it on every
repair, and on install when older than 7 days).
"""
import bisect
import csv
import gzip
import ipaddress
import logging
import os
import threading
from pathlib import Path

logger = logging.getLogger(__name__)

# ISO 3166-1 alpha-2 -> English name. Embedded (no pycountry dep);
# the frontend re-localizes via Intl.DisplayNames, so these names are
# the fallback / API contract only.
COUNTRIES: dict[str, str] = {
    "AD": "Andorra", "AE": "United Arab Emirates", "AF": "Afghanistan",
    "AG": "Antigua and Barbuda", "AI": "Anguilla", "AL": "Albania",
    "AM": "Armenia", "AO": "Angola", "AQ": "Antarctica",
    "AR": "Argentina", "AS": "American Samoa", "AT": "Austria",
    "AU": "Australia", "AW": "Aruba", "AX": "Åland Islands",
    "AZ": "Azerbaijan", "BA": "Bosnia and Herzegovina", "BB": "Barbados",
    "BD": "Bangladesh", "BE": "Belgium", "BF": "Burkina Faso",
    "BG": "Bulgaria", "BH": "Bahrain", "BI": "Burundi", "BJ": "Benin",
    "BL": "Saint Barthélemy", "BM": "Bermuda", "BN": "Brunei",
    "BO": "Bolivia", "BQ": "Bonaire, Sint Eustatius and Saba",
    "BR": "Brazil", "BS": "Bahamas", "BT": "Bhutan", "BV": "Bouvet Island",
    "BW": "Botswana", "BY": "Belarus", "BZ": "Belize", "CA": "Canada",
    "CC": "Cocos (Keeling) Islands", "CD": "Congo (DRC)",
    "CF": "Central African Republic", "CG": "Congo", "CH": "Switzerland",
    "CI": "Côte d'Ivoire", "CK": "Cook Islands", "CL": "Chile",
    "CM": "Cameroon", "CN": "China", "CO": "Colombia", "CR": "Costa Rica",
    "CU": "Cuba", "CV": "Cabo Verde", "CW": "Curaçao",
    "CX": "Christmas Island", "CY": "Cyprus", "CZ": "Czechia",
    "DE": "Germany", "DJ": "Djibouti", "DK": "Denmark", "DM": "Dominica",
    "DO": "Dominican Republic", "DZ": "Algeria", "EC": "Ecuador",
    "EE": "Estonia", "EG": "Egypt", "EH": "Western Sahara",
    "ER": "Eritrea", "ES": "Spain", "ET": "Ethiopia", "FI": "Finland",
    "FJ": "Fiji", "FK": "Falkland Islands", "FM": "Micronesia",
    "FO": "Faroe Islands", "FR": "France", "GA": "Gabon",
    "GB": "United Kingdom", "GD": "Grenada", "GE": "Georgia",
    "GF": "French Guiana", "GG": "Guernsey", "GH": "Ghana",
    "GI": "Gibraltar", "GL": "Greenland", "GM": "Gambia", "GN": "Guinea",
    "GP": "Guadeloupe", "GQ": "Equatorial Guinea", "GR": "Greece",
    "GS": "South Georgia and the South Sandwich Islands",
    "GT": "Guatemala", "GU": "Guam", "GW": "Guinea-Bissau",
    "GY": "Guyana", "HK": "Hong Kong",
    "HM": "Heard Island and McDonald Islands", "HN": "Honduras",
    "HR": "Croatia", "HT": "Haiti", "HU": "Hungary", "ID": "Indonesia",
    "IE": "Ireland", "IL": "Israel", "IM": "Isle of Man", "IN": "India",
    "IO": "British Indian Ocean Territory", "IQ": "Iraq", "IR": "Iran",
    "IS": "Iceland", "IT": "Italy", "JE": "Jersey", "JM": "Jamaica",
    "JO": "Jordan", "JP": "Japan", "KE": "Kenya", "KG": "Kyrgyzstan",
    "KH": "Cambodia", "KI": "Kiribati", "KM": "Comoros",
    "KN": "Saint Kitts and Nevis", "KP": "North Korea",
    "KR": "South Korea", "KW": "Kuwait", "KY": "Cayman Islands",
    "KZ": "Kazakhstan", "LA": "Laos", "LB": "Lebanon", "LC": "Saint Lucia",
    "LI": "Liechtenstein", "LK": "Sri Lanka", "LR": "Liberia",
    "LS": "Lesotho", "LT": "Lithuania", "LU": "Luxembourg",
    "LV": "Latvia", "LY": "Libya", "MA": "Morocco", "MC": "Monaco",
    "MD": "Moldova", "ME": "Montenegro", "MF": "Saint Martin",
    "MG": "Madagascar", "MH": "Marshall Islands", "MK": "North Macedonia",
    "ML": "Mali", "MM": "Myanmar", "MN": "Mongolia", "MO": "Macao",
    "MP": "Northern Mariana Islands", "MQ": "Martinique",
    "MR": "Mauritania", "MS": "Montserrat", "MT": "Malta",
    "MU": "Mauritius", "MV": "Maldives", "MW": "Malawi", "MX": "Mexico",
    "MY": "Malaysia", "MZ": "Mozambique", "NA": "Namibia",
    "NC": "New Caledonia", "NE": "Niger", "NF": "Norfolk Island",
    "NG": "Nigeria", "NI": "Nicaragua", "NL": "Netherlands",
    "NO": "Norway", "NP": "Nepal", "NR": "Nauru", "NU": "Niue",
    "NZ": "New Zealand", "OM": "Oman", "PA": "Panama", "PE": "Peru",
    "PF": "French Polynesia", "PG": "Papua New Guinea",
    "PH": "Philippines", "PK": "Pakistan", "PL": "Poland",
    "PM": "Saint Pierre and Miquelon", "PN": "Pitcairn",
    "PR": "Puerto Rico", "PS": "Palestine", "PT": "Portugal",
    "PW": "Palau", "PY": "Paraguay", "QA": "Qatar", "RE": "Réunion",
    "RO": "Romania", "RS": "Serbia", "RU": "Russia", "RW": "Rwanda",
    "SA": "Saudi Arabia", "SB": "Solomon Islands", "SC": "Seychelles",
    "SD": "Sudan", "SE": "Sweden", "SG": "Singapore",
    "SH": "Saint Helena, Ascension and Tristan da Cunha",
    "SI": "Slovenia", "SJ": "Svalbard and Jan Mayen", "SK": "Slovakia",
    "SL": "Sierra Leone", "SM": "San Marino", "SN": "Senegal",
    "SO": "Somalia", "SR": "Suriname", "SS": "South Sudan",
    "ST": "Sao Tome and Principe", "SV": "El Salvador",
    "SX": "Sint Maarten", "SY": "Syria", "SZ": "Eswatini",
    "TC": "Turks and Caicos Islands", "TD": "Chad",
    "TF": "French Southern Territories", "TG": "Togo", "TH": "Thailand",
    "TJ": "Tajikistan", "TK": "Tokelau", "TL": "Timor-Leste",
    "TM": "Turkmenistan", "TN": "Tunisia", "TO": "Tonga",
    "TR": "Türkiye", "TT": "Trinidad and Tobago", "TV": "Tuvalu",
    "TW": "Taiwan", "TZ": "Tanzania", "UA": "Ukraine", "UG": "Uganda",
    "UM": "United States Minor Outlying Islands", "US": "United States",
    "UY": "Uruguay", "UZ": "Uzbekistan", "VA": "Vatican City",
    "VC": "Saint Vincent and the Grenadines", "VE": "Venezuela",
    "VG": "British Virgin Islands", "VI": "U.S. Virgin Islands",
    "VN": "Vietnam", "VU": "Vanuatu", "WF": "Wallis and Futuna",
    "WS": "Samoa", "YE": "Yemen", "YT": "Mayotte", "ZA": "South Africa",
    "ZM": "Zambia", "ZW": "Zimbabwe",
}


def country_list() -> list[dict]:
    """[{code, name}] sorted by English name."""
    return [
        {"code": code, "name": name}
        for code, name in sorted(COUNTRIES.items(), key=lambda kv: kv[1])
    ]


def waf_dir() -> Path:
    """The WAF runtime directory: $LMP_WAF_DIR, else <install>/waf
    (this file is <install>/backend/services/geoip.py). Read on every
    call so tests can point it at a tmp dir via the environment."""
    override = os.environ.get("LMP_WAF_DIR")
    if override:
        return Path(override)
    return Path(__file__).resolve().parents[2] / "waf"


def geoip_path() -> Path:
    return waf_dir() / "geoip-country.csv.gz"


class _GeoData:
    """Parsed ranges: per IP version, parallel sorted lists."""

    def __init__(self):
        # version -> (starts, ends, codes)
        self.by_version: dict[int, tuple[list[int], list[int], list[str]]] = {
            4: ([], [], []),
            6: ([], [], []),
        }
        # code -> [(start_ip_str, end_ip_str)] in file order
        self.by_country: dict[str, list[tuple[str, str]]] = {}


_cache_lock = threading.Lock()
_cache: dict = {"key": None, "data": None}


def _load(path: Path) -> _GeoData | None:
    data = _GeoData()
    try:
        with gzip.open(path, "rt", encoding="utf-8", errors="replace") as fh:
            for row in csv.reader(fh):
                if len(row) < 3:
                    continue
                start_s, end_s, code = row[0].strip(), row[1].strip(), row[2].strip().upper()
                if len(code) != 2 or not code.isalpha():
                    continue
                try:
                    start = ipaddress.ip_address(start_s)
                    end = ipaddress.ip_address(end_s)
                except ValueError:
                    continue
                if start.version != end.version or int(end) < int(start):
                    continue
                starts, ends, codes = data.by_version[start.version]
                starts.append(int(start))
                ends.append(int(end))
                codes.append(code)
                data.by_country.setdefault(code, []).append((start_s, end_s))
    except (OSError, EOFError) as exc:
        logger.warning("WAF GeoIP file unreadable (%s): %s", path, exc)
        return None
    for version in (4, 6):
        starts, ends, codes = data.by_version[version]
        order = sorted(range(len(starts)), key=lambda i: starts[i])
        data.by_version[version] = (
            [starts[i] for i in order],
            [ends[i] for i in order],
            [codes[i] for i in order],
        )
    if not data.by_country:
        logger.warning("WAF GeoIP file has no usable rows: %s", path)
        return None
    return data


def _data() -> _GeoData | None:
    """Cached parsed data; reloads when the file changes on disk."""
    path = geoip_path()
    try:
        stat = path.stat()
        key = (str(path), stat.st_mtime_ns, stat.st_size)
    except OSError:
        key = None
    with _cache_lock:
        if _cache["key"] == key:
            return _cache["data"]
        data = _load(path) if key is not None else None
        _cache["key"] = key
        _cache["data"] = data
        return data


def available() -> bool:
    return _data() is not None


def updated_at() -> int | None:
    """Unix mtime of the GeoIP file, or None when absent."""
    try:
        return int(geoip_path().stat().st_mtime)
    except OSError:
        return None


def lookup(ip: str) -> str | None:
    """Country code for an IP string, or None (unknown/private/no file)."""
    data = _data()
    if data is None or not ip:
        return None
    try:
        addr = ipaddress.ip_address(ip.strip())
    except ValueError:
        return None
    # IPv4-mapped IPv6 (::ffff:1.2.3.4) looks up as IPv4.
    if addr.version == 6 and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    starts, ends, codes = data.by_version[addr.version]
    value = int(addr)
    idx = bisect.bisect_right(starts, value) - 1
    if idx >= 0 and value <= ends[idx]:
        return codes[idx]
    return None


def ranges_for_country(code: str) -> list[tuple[str, str]]:
    """[(start_ip, end_ip)] ranges for a country (empty without file)."""
    data = _data()
    if data is None:
        return []
    return list(data.by_country.get((code or "").upper(), []))
