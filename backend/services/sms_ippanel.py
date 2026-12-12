"""IPPanel Edge API client (v3.0) — REAL HTTP calls, no mocking in prod.

Verified against the authoritative reference, github.com/ippanelcom/
Edge-Document (public, main, commit 14fd969) — read from the repo's
``docs/`` directory (``docs/auth/index.md``, ``docs/send/webservice.md``,
``docs/send/pattern.md``, ``docs/payment/my-credit.md``):

- Base URL: ``https://edge.ippanel.com/v1`` (every endpoint).
- Auth: API key from the user panel (Developers → Access Keys), sent as
  a RAW ``Authorization: <token>`` header — no "AccessKey"/"Bearer"
  prefix (that prefix belongs to the OLD Mediana REST API).
- Send (webservice): ``POST /api/send`` with
  ``{"sending_type": "webservice", "from_number": "<E.164>",
  "message": "...", "params": {"recipients": [...]}}``.
- Send (pattern): ``POST /api/send`` with
  ``{"sending_type": "pattern", "from_number": "...",
  "code": "<pattern code>", "recipients": [<ONE number>],
  "params": {...}}``.
- Credit: ``GET /api/payment/credit/mine`` → ``data.credit`` (float),
  plus ``yesterday_credit``, ``gift``, ``gift_expires_at``,
  ``updated_at``.
- Envelopes: success ``meta.status=true`` + ``message_code "200-1"``;
  a send returns ``data.message_outbox_ids``. Invalid/expired key
  (HTTP 401) → ``meta.status=false``, ``message_code "400-1"``.
  Invalid request (HTTP 422) → ``message_code "400-2"`` + ``errors``.

This module REPLACES the old IPPanel branch that lived in
``services/sms.py``: that branch used ``POST
https://edge.ippanel.com/v1/api/sms/send`` with an ``AccessKey`` auth
header and a ``{sending_number, recipients, message}`` body — path,
auth scheme AND body shape all contradict the repo. Do not reintroduce
them.

The API key is NEVER logged (not even truncated) and never leaves the
server: it comes from the stored SMS settings and is only ever sent to
``edge.ippanel.com`` in the Authorization header. Every call has a
short timeout (15s); failures raise — callers that must not break
(``send_sms``, the balance endpoint, the service-status check) catch
and degrade honestly instead of faking success.
"""
import logging
import os
import time
from datetime import datetime, timezone

import httpx

logger = logging.getLogger(__name__)

BASE_URL = "https://edge.ippanel.com/v1"
SEND_PATH = "/api/send"
CREDIT_PATH = "/api/payment/credit/mine"
_TIMEOUT = 15

# Balance cache (module-level, process-local): the dashboard widget and
# the service-status check both read the credit, and the widget
# auto-refreshes every 5 minutes — without this, every check would be
# a live call to ippanel.
_BALANCE_TTL_SECONDS = 300
_balance_cache: dict = {"at": 0.0, "key": "", "result": None}


class IppanelError(Exception):
    """Any IPPanel failure that is not an auth failure."""

    def __init__(self, message: str, code: str = "", status_code: int = 0):
        super().__init__(message)
        self.code = code
        self.status_code = status_code


class IppanelAuthError(IppanelError):
    """The API key was rejected (HTTP 401 / meta code "400-1")."""


def create_ippanel_client() -> httpx.Client:
    """Factory for the HTTP client (monkeypatch point for tests)."""
    return httpx.Client(trust_env=False, timeout=_TIMEOUT)


def _headers(api_key: str) -> dict:
    # Edge auth is the RAW token — no scheme prefix (docs/auth/index.md).
    return {"Authorization": api_key, "Content-Type": "application/json"}


def _check_envelope(payload: dict, action: str) -> dict:
    """Validate an Edge ``data``/``meta`` envelope; return ``data``.

    Raises IppanelAuthError on code "400-1", IppanelError otherwise.
    """
    meta = payload.get("meta")
    if meta is None:
        # Defensive: some endpoints (Get Genders) return a bare data[]
        # with NO meta object — treat a present data key as success.
        if "data" in payload:
            data = payload.get("data")
            return data if data is not None else {}
        raise IppanelError(f"{action} failed: no meta in response")
    if meta.get("status") is True:
        return payload.get("data") or {}
    code = str(meta.get("message_code") or "")
    message = str(meta.get("message") or "IPPanel request failed")
    errors = meta.get("errors") or {}
    detail = f"{action} failed: {message} (code {code})" if code else f"{action} failed: {message}"
    if errors:
        detail += f" — {errors}"
    if code == "400-1":
        raise IppanelAuthError(detail, code=code, status_code=401)
    raise IppanelError(detail, code=code)


def _post(client: httpx.Client, api_key: str, body: dict, action: str) -> dict:
    try:
        resp = client.post(
            f"{BASE_URL}{SEND_PATH}", headers=_headers(api_key), json=body, timeout=_TIMEOUT
        )
    except httpx.TimeoutException as exc:
        raise IppanelError(f"{action} timed out after {_TIMEOUT}s") from exc
    except httpx.HTTPError as exc:
        raise IppanelError(f"{action} request failed: {exc}") from exc
    if resp.status_code == 401:
        # 401 with no usable envelope: still an auth failure.
        try:
            _check_envelope(resp.json(), action)
        except IppanelError:
            raise
        raise IppanelAuthError(f"{action} failed: invalid or expired API key", status_code=401)
    if resp.status_code not in (200, 201):
        # A 4xx/5xx usually still carries the meta envelope (e.g. 422 +
        # code "400-2") — surface its code/message instead of a bare
        # HTTP status; fall back to the status only when the body is
        # not a parseable envelope.
        try:
            _check_envelope(resp.json(), action)
        except IppanelError:
            raise
        except ValueError:
            pass
        raise IppanelError(
            f"{action} failed: HTTP {resp.status_code}", status_code=resp.status_code
        )
    try:
        payload = resp.json()
    except ValueError as exc:
        raise IppanelError(f"{action} failed: non-JSON response from ippanel") from exc
    return _check_envelope(payload, action)


def send_webservice(
    api_key: str,
    sender: str,
    to: str,
    text: str,
    client: httpx.Client | None = None,
) -> list:
    """Send one plain SMS via the Edge webservice method.

    Returns the list of ``message_outbox_ids`` from the success
    envelope. Raises IppanelAuthError / IppanelError on failure.
    """
    own_client = client is None
    http = client if client is not None else create_ippanel_client()
    try:
        data = _post(
            http,
            api_key,
            {
                "sending_type": "webservice",
                "from_number": sender,
                "message": text,
                "params": {"recipients": [to]},
            },
            "ippanel send",
        )
        ids = data.get("message_outbox_ids")
        return list(ids) if isinstance(ids, list) else []
    finally:
        if own_client:
            http.close()


def send_pattern(
    api_key: str,
    sender: str,
    pattern_code: str,
    recipient: str,
    params: dict,
    client: httpx.Client | None = None,
) -> list:
    """Send one pattern SMS (Edge: ``sending_type: "pattern"``).

    Only ONE recipient is allowed per pattern call (docs/send/pattern.md).
    ``params`` keys must match the pattern's placeholders.
    Returns the list of ``message_outbox_ids``.
    """
    own_client = client is None
    http = client if client is not None else create_ippanel_client()
    try:
        data = _post(
            http,
            api_key,
            {
                "sending_type": "pattern",
                "from_number": sender,
                "code": pattern_code,
                "recipients": [recipient],
                "params": dict(params),
            },
            "ippanel pattern send",
        )
        ids = data.get("message_outbox_ids")
        return list(ids) if isinstance(ids, list) else []
    finally:
        if own_client:
            http.close()


def get_credit(api_key: str, client: httpx.Client | None = None) -> dict:
    """Fetch the account credit (Edge: ``GET /api/payment/credit/mine``).

    Returns the ``data`` object: ``credit`` (float), ``yesterday_credit``,
    ``gift``, ``gift_expires_at``, ``updated_at``. ``credit`` is coerced
    to float; a missing/non-numeric credit raises IppanelError.
    """
    own_client = client is None
    http = client if client is not None else create_ippanel_client()
    try:
        try:
            resp = http.get(
                f"{BASE_URL}{CREDIT_PATH}", headers=_headers(api_key), timeout=_TIMEOUT
            )
        except httpx.TimeoutException as exc:
            raise IppanelError(f"ippanel credit check timed out after {_TIMEOUT}s") from exc
        except httpx.HTTPError as exc:
            raise IppanelError(f"ippanel credit check failed: {exc}") from exc
        if resp.status_code == 401:
            try:
                _check_envelope(resp.json(), "ippanel credit check")
            except IppanelError:
                raise
            raise IppanelAuthError(
                "ippanel credit check failed: invalid or expired API key", status_code=401
            )
        if resp.status_code != 200:
            # As in _post: surface the meta envelope (e.g. 422 + code
            # "400-2") when the body carries one.
            try:
                _check_envelope(resp.json(), "ippanel credit check")
            except IppanelError:
                raise
            except ValueError:
                pass
            raise IppanelError(
                f"ippanel credit check failed: HTTP {resp.status_code}",
                status_code=resp.status_code,
            )
        try:
            payload = resp.json()
        except ValueError as exc:
            raise IppanelError("ippanel credit check failed: non-JSON response") from exc
        data = _check_envelope(payload, "ippanel credit check")
        try:
            credit = float(data["credit"])
        except (KeyError, TypeError, ValueError) as exc:
            raise IppanelError("ippanel credit check failed: no numeric credit in response") from exc
        return {**data, "credit": credit}
    finally:
        if own_client:
            http.close()


def get_credit_cached(api_key: str, force: bool = False, client: httpx.Client | None = None) -> dict:
    """Credit with a ~5-minute in-memory cache (per API key).

    Returns the same dict as :func:`get_credit` plus ``_cached: bool``.
    A cached failure is NOT stored — only successes are cached, so a
    transient failure never pins the widget to an error for 5 minutes.
    """
    global _balance_cache
    now = time.monotonic()
    if (
        not force
        and _balance_cache["result"] is not None
        and _balance_cache["key"] == api_key
        and now - _balance_cache["at"] < _BALANCE_TTL_SECONDS
    ):
        return {**_balance_cache["result"], "_cached": True}
    result = get_credit(api_key, client=client)
    _balance_cache = {"at": now, "key": api_key, "result": result}
    return {**result, "_cached": False}


def reset_credit_cache() -> None:
    """Clear the balance cache (tests only)."""
    global _balance_cache
    _balance_cache = {"at": 0.0, "key": "", "result": None}
"""IPPanel Edge API extension (v3.0.14) — one function per operation group.

Appended to the existing client in this module. All functions follow the
same pattern as ``send_webservice`` / ``get_credit``: raw-token
``Authorization`` header, 15s timeout, ``data``/``meta`` envelope via
``_check_envelope`` (code "400-1" -> IppanelAuthError), mocked httpx in
tests — the live Edge API is unreachable (Cloudflare 502), so no live
call is ever made from tests.

Docs contradictions handled defensively (see the full inventory in
~/workspace/research_notes/ippanel-edge-api-full-inventory-20261129-1110/report.md):
- Country V2 send: ``sending_type`` defaults to "geolocation" (the
  example value) but accepts "country"; ``pre`` accepts int OR string.
- Get Genders may return a bare ``data[]`` with NO ``meta`` object —
  ``_check_envelope`` treats a missing ``meta`` with a ``data`` key as
  success (see the edit to that function below).
- User document upload/remove: docs say GET, examples send
  multipart/JSON — implemented as POST multipart (upload) and POST
  JSON (remove).
- Phonebook option delete body field is ``listOptions`` (the example),
  not ``listNumbers`` (the parameter table).
- Phonebook number delete uses the ``delete-list`` path (the example
  curl wrongly points at ``add-list-new``).
- ``check_exist`` example body uses ``user_name``; update-user example
  body uses ``name`` while its table says ``name_family`` — both
  accepted.
- Send-via-URL authenticates by QUERY STRING (``apikey`` OR
  ``username``+``password``), with NO Authorization header.
- V2 counts path is ``/v1/v2/api/send/banks/counts`` (``/v2/`` after
  the base URL); numbers list path is singular ``/api/number/numbers``.
- No voice-call section exists in the docs — only VOTP (``send_votp``).
"""
import contextlib



@contextlib.contextmanager
def _http(client):
    """Yield an httpx client, closing it only when we created it."""
    own_client = client is None
    http = client if client is not None else create_ippanel_client()
    try:
        yield http
    finally:
        if own_client:
            http.close()


def _request(
    http: httpx.Client,
    api_key: str | None,
    method: str,
    path: str,
    action: str,
    *,
    json_body: dict | None = None,
    params: dict | None = None,
    data: dict | None = None,
    files: list | None = None,
    no_auth: bool = False,
):
    """One generic Edge request: method/path/envelope/timeout handling.

    Mirrors ``_post`` (401 -> IppanelAuthError via the envelope, other
    non-200/201 -> envelope first, then HTTP status) for GET/PUT/DELETE
    and multipart POSTs as well. ``files`` is a list of httpx-style
    ``(field, (filename, content, content_type))`` tuples; when given,
    the JSON Content-Type header is omitted so httpx sets multipart.
    The JSON Content-Type is sent ONLY with a ``json_body`` — for
    ``data=`` (form) or bodyless requests it is omitted so httpx sets
    the form content type itself. Sending ``application/json`` with a
    form-encoded body made Edge discard every field: live 2026-12-12
    a ticket create with no attachment came back 400 with subject /
    category_id / description ALL "required", although the panel had
    sent all three.
    """
    url = f"{BASE_URL}{path}"
    if no_auth:
        headers: dict = {}
    elif files is not None:
        headers = {"Authorization": api_key or ""}
    elif json_body is not None:
        headers = _headers(api_key or "")
    else:
        # Form (data=) or bodyless (GET) request: Authorization only.
        # httpx sets application/x-www-form-urlencoded for data= on
        # its own; an explicit application/json here would make Edge
        # parse the body as JSON, find nothing, and reject every
        # required field.
        headers = {"Authorization": api_key or ""}
    kwargs: dict = {"headers": headers, "timeout": _TIMEOUT}
    if params:
        kwargs["params"] = {k: v for k, v in params.items() if v is not None}
    if json_body is not None:
        kwargs["json"] = json_body
    if data is not None:
        kwargs["data"] = data
    if files is not None:
        kwargs["files"] = files
    try:
        resp = getattr(http, method.lower())(url, **kwargs)
    except httpx.TimeoutException as exc:
        raise IppanelError(f"{action} timed out after {_TIMEOUT}s") from exc
    except httpx.HTTPError as exc:
        raise IppanelError(f"{action} request failed: {exc}") from exc
    if resp.status_code == 401:
        try:
            _check_envelope(resp.json(), action)
        except IppanelError:
            raise
        raise IppanelAuthError(f"{action} failed: invalid or expired API key", status_code=401)
    if resp.status_code not in (200, 201):
        try:
            _check_envelope(resp.json(), action)
        except IppanelError as exc:
            # Keep the upstream HTTP status (e.g. 404 on cancel) so the
            # router can map it instead of a generic 502.
            if not exc.status_code:
                exc.status_code = resp.status_code
            raise
        except ValueError:
            pass
        raise IppanelError(
            f"{action} failed: HTTP {resp.status_code}", status_code=resp.status_code
        )
    try:
        payload = resp.json()
    except ValueError as exc:
        raise IppanelError(f"{action} failed: non-JSON response from ippanel") from exc
    return _check_envelope(payload, action)


def _multipart_files(field: str, files) -> list:
    """Normalise ``[(filename, content, content_type)]`` to httpx files."""
    out = []
    for item in files or []:
        if len(item) == 3:
            filename, content, content_type = item
        else:
            filename, content = item
            content_type = "application/octet-stream"
        out.append((field, (filename, content, content_type)))
    return out


def _str_data(values: dict) -> dict:
    """Stringify multipart form values (httpx data must be str)."""
    out = {}
    for key, value in values.items():
        if value is None:
            continue
        if isinstance(value, bool):
            out[key] = "1" if value else "0"
        else:
            out[key] = str(value)
    return out


def _clean(values: dict) -> dict:
    """Drop None values from a JSON body (docs: omit unused filters)."""
    return {k: v for k, v in values.items() if v is not None}


# --- 2a. Sending (16; webservice + pattern already exist above) ---------

def send_generic(api_key: str, sending_type: str, body: dict,
                 client: httpx.Client | None = None) -> dict:
    """POST /api/send with any sending_type — the router's dispatch point."""
    payload = {"sending_type": sending_type, **dict(body or {})}
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel send",
                        json_body=payload)


def send_peer_to_peer(api_key: str, from_number: str, params: list,
                      send_time: str | None = None,
                      client: httpx.Client | None = None) -> dict:
    """peer_to_peer send — params: [{recipients: [...], message: ...}]."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel peer to peer send",
                        json_body=_clean({"sending_type": "peer_to_peer",
                                          "from_number": from_number, "params": params,
                                          "send_time": send_time}))


def send_peer_to_peer_file(api_key: str, from_number: str, files,
                           send_time: str | None = None,
                           client: httpx.Client | None = None) -> dict:
    """peer_to_peer_file send (multipart) — files[] CSV/XLSX."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel peer to peer file send",
                        data=_str_data({"sending_type": "peer_to_peer_file",
                                        "from_number": from_number, "send_time": send_time}),
                        files=_multipart_files("files[]", files))


def send_postal_code(api_key: str, from_number: str, message: str, params: list,
                     other_recipients: list | None = None, send_time: str | None = None,
                     client: httpx.Client | None = None) -> dict:
    """postal_code send — params: [{bank, postal_code, gender, age_from, age_to, ...}]."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel postal code send",
                        json_body=_clean({"sending_type": "postal_code",
                                          "from_number": from_number, "message": message,
                                          "params": params,
                                          "other_recipients": other_recipients,
                                          "send_time": send_time}))


def send_country(api_key: str, from_number: str, message: str, params: list,
                 other_recipients: list | None = None, send_time: str | None = None,
                 client: httpx.Client | None = None) -> dict:
    """country (v1) send — params: [{bank, pre, province_id, county_id, city_id, ...}]."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel country send",
                        json_body=_clean({"sending_type": "country",
                                          "from_number": from_number, "message": message,
                                          "params": params,
                                          "other_recipients": other_recipients,
                                          "send_time": send_time}))


def send_geolocation(api_key: str, from_number: str, message: str, params: list,
                     other_recipients: list | None = None, send_time: str | None = None,
                     sending_type: str = "geolocation",
                     client: httpx.Client | None = None) -> dict:
    """Country V2 send — sending_type defaults to "geolocation" (the docs
    example value); pass sending_type="country" if the server wants the
    parameter-table value. ``pre`` in params may be int or string."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel geolocation send",
                        json_body=_clean({"sending_type": sending_type,
                                          "from_number": from_number, "message": message,
                                          "params": params,
                                          "other_recipients": other_recipients,
                                          "send_time": send_time}))


def send_keyword_file(api_key: str, from_number: str, message: str, files,
                      send_time: str | None = None,
                      client: httpx.Client | None = None) -> dict:
    """keyword send (multipart) — files[] XLSX with placeholder data."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel keyword send",
                        data=_str_data({"sending_type": "keyword",
                                        "from_number": from_number, "message": message,
                                        "send_time": send_time}),
                        files=_multipart_files("files[]", files))


def send_job(api_key: str, from_number: str, message: str, params: list,
             send_time: str | None = None,
             client: httpx.Client | None = None) -> dict:
    """job send — params: [{main_category_id, sub_category_id, operator: [...]}]."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel job send",
                        json_body=_clean({"sending_type": "job",
                                          "from_number": from_number, "message": message,
                                          "params": params, "send_time": send_time}))


def send_keyword_phonebook(api_key: str, from_number: str, message: str, params: list,
                           send_time: str | None = None,
                           client: httpx.Client | None = None) -> dict:
    """keyword_phonebook send — params: [{phonebook_id}]."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel keyword phonebook send",
                        json_body=_clean({"sending_type": "keyword_phonebook",
                                          "from_number": from_number, "message": message,
                                          "params": params, "send_time": send_time}))


def send_phonebook(api_key: str, from_number: str, message: str, params: list,
                   send_time: str | None = None,
                   client: httpx.Client | None = None) -> dict:
    """phonebook send — params: [{phonebook_id, type: all|detail, ...}]."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel phonebook send",
                        json_body=_clean({"sending_type": "phonebook",
                                          "from_number": from_number, "message": message,
                                          "params": params, "send_time": send_time}))


def send_file(api_key: str, from_number: str, message: str, files,
              other_recipients: list | None = None, send_time: str | None = None,
              client: httpx.Client | None = None) -> dict:
    """file send (multipart) — files[] CSV/XLSX of phone numbers."""
    data = _str_data({"sending_type": "file", "from_number": from_number,
                      "message": message, "send_time": send_time})
    if other_recipients:
        data["other_recipients[]"] = other_recipients
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel file send",
                        data=data, files=_multipart_files("files[]", files))


def send_votp(api_key: str, message: str, recipients: list,
              client: httpx.Client | None = None) -> dict:
    """votp — voice OTP; no from_number in the body (per the docs)."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send", "ippanel votp send",
                        json_body={"sending_type": "votp", "message": message,
                                   "params": {"recipients": list(recipients)}})


def send_via_url(*, apikey: str | None = None, username: str | None = None,
                 password: str | None = None, sender: str, message: str, to: str,
                 client: httpx.Client | None = None) -> dict:
    """GET /api/send/webservice — auth by QUERY STRING (apikey OR
    username+password), NO Authorization header."""
    query: dict = {"from": sender, "message": message, "to": to}
    if apikey:
        query["apikey"] = apikey
    else:
        query["username"] = username
        query["password"] = password
    with _http(client) as http:
        return _request(http, None, "GET", "/api/send/webservice",
                        "ippanel send via url", params=query, no_auth=True)


def cancel_scheduled(api_key: str, message_outbox_id: int,
                     client: httpx.Client | None = None) -> dict:
    """POST /api/send/cancel — cancel a scheduled message (404 if unknown)."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send/cancel",
                        "ippanel cancel scheduled",
                        json_body={"message_outbox_id": message_outbox_id})


def calculate_price(api_key: str, number: str, message: str,
                    client: httpx.Client | None = None) -> dict:
    """POST /api/send/calculate-price — data {mci_price, other_price, parts}."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/send/calculate-price",
                        "ippanel calculate price",
                        json_body={"number": number, "message": message})


# --- 2b. Send lookups (11) ----------------------------------------------

def get_provinces(api_key: str, client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/send/banks/provinces",
                        "ippanel provinces")


def get_counties(api_key: str, province_id: int, client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/send/banks/counties",
                        "ippanel counties", params={"province_id": province_id})


def get_cities(api_key: str, county_id: int, client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/send/banks/cities",
                        "ippanel cities", params={"county_id": county_id})


def get_genders(api_key: str, client: httpx.Client | None = None):
    """Genders — the docs example returns a bare data[] with NO meta."""
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/send/banks/genders",
                        "ippanel genders")


def get_v2_counts(api_key: str, province_id: int, from_age=None, to_age=None,
                  county_id=None, city_id=None, gender=None, pre=None,
                  client: httpx.Client | None = None) -> dict:
    """GET /v2/api/send/banks/counts — note the path is /v1/v2/..."""
    with _http(client) as http:
        return _request(http, api_key, "GET", "/v2/api/send/banks/counts",
                        "ippanel v2 counts",
                        params={"province_id": province_id, "from_age": from_age,
                                "to_age": to_age, "county_id": county_id,
                                "city_id": city_id, "gender": gender, "pre": pre})


def get_v2_provinces(api_key: str, client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/v2/api/send/banks/provinces",
                        "ippanel v2 provinces")


def get_v2_counties(api_key: str, province_id: int, client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/v2/api/send/banks/counties",
                        "ippanel v2 counties", params={"province_id": province_id})


def get_v2_cities(api_key: str, county_id: int, client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/v2/api/send/banks/cities",
                        "ippanel v2 cities", params={"county_id": county_id})


def get_jobs_number_count(api_key: str, main_category_id: int, sub_category_id=None,
                          operator_id=None, start=None, size=None,
                          client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/send/jobs/number-count",
                        "ippanel jobs number count",
                        params={"main_category_id": main_category_id,
                                "sub_category_id": sub_category_id,
                                "operator_id": operator_id, "start": start, "size": size})


def get_jobs_categories(api_key: str, client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/send/jobs/categories",
                        "ippanel jobs categories")


def get_jobs_sub_categories(api_key: str, main_category_id: int,
                            client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/send/jobs/sub-categories",
                        "ippanel jobs sub-categories",
                        params={"main_category_id": main_category_id})


# --- 4. Patterns (5) ------------------------------------------------------

def create_pattern(api_key: str, description: str, is_share: bool, message: str,
                   variable: list, title: str | None = None, website: str | None = None,
                   client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/patterns/normal",
                        "ippanel create pattern",
                        json_body=_clean({"description": description, "is_share": is_share,
                                          "message": message, "variable": variable,
                                          "title": title, "website": website}))


def list_patterns(api_key: str, page: int | None = None, per_page: int | None = None,
                  filters: dict | None = None,
                  client: httpx.Client | None = None):
    params: dict = {}
    if page is not None:
        params["page"] = page
    if per_page is not None:
        params["per_page"] = per_page
    for key, value in (filters or {}).items():
        if value is not None:
            params[f"filter[{key}]"] = value
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/patterns", "ippanel list patterns",
                        params=params or None)


def get_pattern(api_key: str, pattern_code: str, client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET", f"/api/patterns/{pattern_code}",
                        "ippanel get pattern")


def update_pattern(api_key: str, pattern_code: str, fields: dict,
                   client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "PUT", f"/api/patterns/normal/{pattern_code}",
                        "ippanel update pattern", json_body=dict(fields))


def delete_pattern(api_key: str, pattern_code: str, client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "DELETE", f"/api/patterns/normal/{pattern_code}",
                        "ippanel delete pattern")


# --- 5. Inbox (1) ---------------------------------------------------------

def list_inbox(api_key: str, page: int = 1, per_page: int = 10, from_id=None,
               client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/report/messages-inbox",
                        "ippanel inbox",
                        json_body=_clean({"page": page, "per_page": per_page,
                                          "filters": {"from_id": from_id}
                                          if from_id is not None else None}))


# --- 6. Numbers (3) -------------------------------------------------------

def assign_number(api_key: str, target: dict, send: bool | None = None,
                  gets: bool | None = None, client: httpx.Client | None = None) -> dict:
    """target: {number_id|number, target_user_id|target_user} (either/or)."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/numbers/assign",
                        "ippanel assign number",
                        json_body=_clean({**target, "send": send, "gets": gets}))


def unassign_number(api_key: str, target: dict, client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/numbers/unassign",
                        "ippanel unassign number", json_body=dict(target))


def list_numbers(api_key: str, page: int | None = None, per_page: int | None = None,
                 client: httpx.Client | None = None):
    """Note the singular path /api/number/numbers (docs inconsistency)."""
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/number/numbers",
                        "ippanel list numbers",
                        params=_clean({"page": page, "per_page": per_page}) or None)


# --- 7. Reports (4) -------------------------------------------------------

def list_outbox(api_key: str, page: int = 1, limit: int = 10, filters: dict | None = None,
                client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/report/new_list",
                        "ippanel outbox list",
                        json_body=_clean({"page": page, "limit": limit,
                                          "filters": filters}))


def get_outbox_by_id(api_key: str, messages_outbox_id: int,
                     client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/report/by_bulk",
                        "ippanel outbox by id",
                        params={"messages_outbox_id": messages_outbox_id})


def get_bulk_stats(api_key: str, bulk_id, client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/report/bulk_stats",
                        "ippanel bulk stats", params={"bulk_id": bulk_id})


def list_recipients(api_key: str, bulk_id, page: int = 1, per_page: int = 10,
                    client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/report/recipients",
                        "ippanel recipients",
                        params={"bulk_id": bulk_id, "page": page, "per_page": per_page})


# --- 9. Users (10) --------------------------------------------------------

def get_parents_tree(api_key: str, user_id: int, client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/user/parents_tree",
                        "ippanel parents tree", params={"user_id": user_id})


def list_users(api_key: str, page: int | None = None, per_page: int | None = None,
               filters: dict | None = None, client: httpx.Client | None = None):
    params = _clean({"page": page, "per_page": per_page, **(filters or {})})
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/user/list", "ippanel list users",
                        params=params or None)


def create_user(api_key: str, fields: dict, client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/user/create",
                        "ippanel create user", json_body=dict(fields))


def check_user_exist(api_key: str, user_name: str, client: httpx.Client | None = None) -> dict:
    """Example body uses user_name (the parameter table says username)."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/user/check_exist",
                        "ippanel check user exist", json_body={"user_name": user_name})


def update_user(api_key: str, user_id: int, fields: dict,
                client: httpx.Client | None = None) -> dict:
    """Accepts both 'name' (example body) and 'name_family' (table)."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/user/update",
                        "ippanel update user",
                        json_body={"user_id": user_id, **dict(fields)})


def show_user(api_key: str, user_id: int, client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/user/show",
                        "ippanel show user", params={"user_id": user_id})


def list_user_documents(api_key: str, client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/user/documents",
                        "ippanel list documents")


def upload_user_document(api_key: str, document_id, files,
                         client: httpx.Client | None = None) -> dict:
    """Docs say GET; the example sends a multipart upload — POST multipart."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/user/documents/upload",
                        "ippanel upload document",
                        data=_str_data({"document_id": document_id}),
                        files=_multipart_files("files[]", files))


def remove_user_document(api_key: str, document_id,
                         client: httpx.Client | None = None) -> dict:
    """Docs say GET; the example sends a JSON body — POST JSON."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/user/documents/remove",
                        "ippanel remove document", json_body={"document_id": document_id})


# --- 10. Package (1) ------------------------------------------------------

def list_packages(api_key: str, page: int = 1, per_page: int = 10,
                  client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/acl/package/list",
                        "ippanel list packages",
                        params={"page": page, "per_page": per_page})


# --- 11. Phonebook (17) ---------------------------------------------------

def list_phonebooks(api_key: str, page: int = 1, per_page: int = 10,
                    title: str | None = None, phonebook_id=None,
                    client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/phonebooks/list-new",
                        "ippanel list phonebooks",
                        params=_clean({"page": page, "per_page": per_page,
                                       "title": title, "id": phonebook_id}))


def create_phonebook(api_key: str, title: str, options: list | None = None,
                     client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/phonebooks",
                        "ippanel create phonebook",
                        json_body=_clean({"title": title, "options": options}))


def delete_phonebooks(api_key: str, list_phonebooks: list,
                      client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/phonebooks/delete-list",
                        "ippanel delete phonebooks",
                        json_body={"listPhonebooks": list(list_phonebooks)})


def update_phonebook(api_key: str, phonebook_id: int, title: str | None = None,
                     options: list | None = None,
                     client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "PUT", f"/api/phonebooks/{phonebook_id}",
                        "ippanel update phonebook",
                        json_body=_clean({"title": title, "options": options}))


def add_phonebook_numbers(api_key: str, items: list,
                          client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/phonebooks/numbers/add-list-new",
                        "ippanel add phonebook numbers",
                        json_body={"list": list(items)})


def delete_phonebook_numbers(api_key: str, list_numbers: list,
                             client: httpx.Client | None = None) -> dict:
    """Uses the delete-list path (the docs example curl is wrong)."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/phonebooks/numbers/delete-list",
                        "ippanel delete phonebook numbers",
                        json_body={"listNumbers": list(list_numbers)})


def show_phonebook_number(api_key: str, contact_id: int,
                          client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET",
                        f"/api/phonebooks/numbers/contact-list/{contact_id}",
                        "ippanel show phonebook number")


def list_phonebook_numbers(api_key: str, filters: dict | None = None,
                           client: httpx.Client | None = None):
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/phonebooks/numbers/contact-list",
                        "ippanel list phonebook numbers",
                        params=_clean(dict(filters or {})) or None)


def export_phonebook_numbers(api_key: str, filters: dict | None = None,
                             client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET",
                        "/api/phonebooks/numbers/contact-list/export",
                        "ippanel export phonebook numbers",
                        params=_clean(dict(filters or {})) or None)


def update_phonebook_number(api_key: str, contact_id: int, number: str, phonebook_id: int,
                            pre=None, name: str | None = None, email: str | None = None,
                            options: dict | None = None,
                            client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "PUT",
                        f"/api/phonebooks/numbers/update-new/{contact_id}",
                        "ippanel update phonebook number",
                        json_body=_clean({"number": number, "phonebook_id": phonebook_id,
                                          "pre": pre, "name": name, "email": email,
                                          "options": options}))


def import_phonebook_numbers(api_key: str, phonebook_id: int, files,
                             client: httpx.Client | None = None) -> dict:
    """Multipart import (header table says JSON, example uses --form)."""
    with _http(client) as http:
        return _request(http, api_key, "POST", f"/api/phonebooks/{phonebook_id}/import",
                        "ippanel import phonebook numbers",
                        files=_multipart_files("file", files))


def get_phonebook_import_sample(api_key: str, phonebook_id: int,
                                client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET",
                        f"/api/phonebooks/{phonebook_id}/import/get-sample",
                        "ippanel import sample")


def export_phonebook_members(api_key: str, phonebook_id: int,
                             client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET", f"/api/phonebooks/{phonebook_id}/export",
                        "ippanel export phonebook members")


def create_phonebook_option(api_key: str, option_type: str, title: str,
                            client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/phonebooks/options",
                        "ippanel create phonebook option",
                        json_body={"type": option_type, "title": title})


def update_phonebook_option(api_key: str, option_id: int, title: str,
                            client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "PUT", f"/api/phonebooks/options/{option_id}",
                        "ippanel update phonebook option", json_body={"title": title})


def list_phonebook_options(api_key: str, option_type: str | None = None,
                           title: str | None = None, page: int = 1, per_page: int = 10,
                           client: httpx.Client | None = None):
    """type+title are sent when provided (docs mark them required)."""
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/phonebooks/options/list-new",
                        "ippanel list phonebook options",
                        params=_clean({"type": option_type, "title": title,
                                       "page": page, "per_page": per_page}))


def delete_phonebook_options(api_key: str, list_options: list,
                             client: httpx.Client | None = None) -> dict:
    """Body field is listOptions (the example); the table says listNumbers."""
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/phonebooks/options/delete-list",
                        "ippanel delete phonebook options",
                        json_body={"listOptions": list(list_options)})


# --- 12. Tickets (4) ------------------------------------------------------

def _parse_ticket_created_at(value):
    """Parse an Edge created_at ("2025-01-01T10:00:00.000000Z", or with
    an offset) to an aware datetime; None when missing/unparseable."""
    if not value or not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _find_recent_ticket(items, subject, category_id, window_minutes=10):
    """The ticket Edge just created, if it is in a re-fetched list:
    same subject (stripped) and category_id, created within the last
    ``window_minutes`` minutes. The newest match wins; rows without a
    parseable recent created_at never match, so an old ticket with the
    same subject cannot be mistaken for the new one."""
    wanted_subject = (subject or "").strip()
    try:
        wanted_category = int(category_id)
    except (TypeError, ValueError):
        wanted_category = None
    now = datetime.now(timezone.utc)
    best = None
    best_at = None
    for row in items or []:
        if not isinstance(row, dict):
            continue
        if (row.get("subject") or "").strip() != wanted_subject:
            continue
        try:
            row_category = int(row.get("category_id"))
        except (TypeError, ValueError):
            continue
        if wanted_category is not None and row_category != wanted_category:
            continue
        created = _parse_ticket_created_at(row.get("created_at"))
        if created is None:
            continue
        if (now - created).total_seconds() > window_minutes * 60:
            continue
        if best_at is None or created > best_at:
            best, best_at = row, created
    return best


def create_ticket(api_key: str, subject: str, category_id: int, description: str,
                  sms_notification: str | None = None, file=None,
                  client: httpx.Client | None = None) -> dict:
    """Create a ticket. Live 2026-12-12 Edge answered POST /api/ticket
    with HTTP 500 AFTER creating the ticket row (list 4 -> 5) — a 5xx
    here therefore does NOT mean "not created". On a 5xx the list is
    re-fetched and a ticket matching the just-submitted subject +
    category, created in the last 10 minutes, is returned as the
    created ticket instead of failing. Only when no such ticket is
    found does the call fail, with a clear Persian message — never a
    bare "HTTP 500"."""
    data = _str_data({"subject": subject, "category_id": category_id,
                      "description": description, "sms_notification": sms_notification})
    files = _multipart_files("file", [file]) if file else None
    with _http(client) as http:
        try:
            return _request(http, api_key, "POST", "/api/ticket", "ippanel create ticket",
                            data=data, files=files)
        except IppanelError as exc:
            status = exc.status_code or 0
            if status < 500:
                logger.error("ippanel create ticket failed: Edge HTTP %s", status)
                raise
            # Edge 5xx after create: verify against the live list
            # before reporting failure — the ticket may already exist.
            try:
                items = list_tickets(api_key, client=http)["items"]
            except Exception as list_exc:  # noqa: BLE001 — re-fetch is best-effort
                logger.error(
                    "ippanel create ticket failed: Edge HTTP %s and list "
                    "re-fetch failed: %s", status, list_exc)
                raise IppanelError(
                    "ایجاد تیکت در آی‌پی‌پنل ناموفق بود — سرور آی‌پی‌پنل خطا داد "
                    f"(کد {status}) و بررسی لیست تیکت‌ها هم ممکن نشد. لطفاً لیست "
                    "تیکت‌ها را بررسی کنید و در صورت نیاز دوباره تلاش کنید.",
                    status_code=status) from exc
            found = _find_recent_ticket(items, subject, category_id)
            if found is not None:
                ticket_id = found.get("ticket_id") or found.get("id")
                logger.warning(
                    "ippanel create ticket: Edge HTTP %s after create; recovered "
                    "ticket_id=%s from re-fetched list", status, ticket_id)
                return found
            logger.error(
                "ippanel create ticket failed: Edge HTTP %s, no matching ticket "
                "in re-fetched list", status)
            raise IppanelError(
                "ایجاد تیکت در آی‌پی‌پنل ناموفق بود — سرور آی‌پی‌پنل خطا داد "
                f"(کد {status}) و تیکت جدیدی در لیست پیدا نشد. لطفاً دوباره "
                "تلاش کنید.",
                status_code=status) from exc


def list_tickets(api_key: str, page: int | None = None, per_page: int | None = None,
                 client: httpx.Client | None = None):
    """List tickets, normalised to {"items": [...], "total": int}.

    The raw Edge shape is normalised by _normalise_ticket_list (the
    docs show a bare list in data; live 2026-12-12 the raw shape IS a
    bare list — raw type=list, normalised=4 then 5 — but every
    plausible nesting is still accepted). The router returns this
    dict as-is; the frontend reads items/total from it.
    """
    with _http(client) as http:
        raw = _request(http, api_key, "GET", "/api/ticket", "ippanel list tickets",
                       params=_clean({"page": page, "per_page": per_page}) or None)
    result = _normalise_ticket_list(raw, page=page, per_page=per_page)
    return result


def show_ticket(api_key: str, ticket_id, client: httpx.Client | None = None) -> dict:
    with _http(client) as http:
        return _request(http, api_key, "GET", "/api/ticket/show",
                        "ippanel show ticket", params={"ticket_id": ticket_id})


def reply_ticket(api_key: str, ticket_id: int, description: str, file=None,
                 client: httpx.Client | None = None) -> dict:
    data = _str_data({"ticket_id": ticket_id, "description": description})
    files = _multipart_files("file", [file]) if file else None
    with _http(client) as http:
        return _request(http, api_key, "POST", "/api/ticket/interaction",
                        "ippanel reply ticket", data=data, files=files)


# Ticket attachments. The IPPanel site's own «ثبت درخواست» form is the
# authority for the form: its file input is
# accept=".jpg,.jpeg,.png,.zip,.pdf,.rar" and its help text reads
# "* فرمت فایل باید zip ,jpg ,png ,pdf ,rar و حجم آن حداکثر ۱۰ مگابایت
# باشد." (verified from the saved page HTML, create-ticket.htm).
# The Edge docs (docs/ticket/reply-ticket.md) only mention zip/jpg/png
# at 10 MB — the site allows pdf/rar too, so the site wins here.
# Maximum file size is 10 MB either way.
TICKET_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
TICKET_ATTACHMENT_EXTENSIONS = frozenset(
    {".jpg", ".jpeg", ".png", ".zip", ".pdf", ".rar"})


def validate_ticket_attachment(filename: str, content: bytes) -> None:
    """Reject a ticket attachment IPPanel would not accept.

    Raises ValueError with a clear message (the router maps it to
    HTTP 400). Checked on both the create and the reply upload paths.
    """
    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in TICKET_ATTACHMENT_EXTENSIONS:
        raise ValueError(
            "File type not allowed — only JPG, JPEG, PNG, ZIP, PDF and "
            "RAR files are accepted.")
    if len(content) > TICKET_ATTACHMENT_MAX_BYTES:
        raise ValueError("File is too large — maximum 10 MB.")


_TICKET_LIST_KEYS = ("data", "items", "tickets", "list", "results", "rows")


def _normalise_ticket_list(data, page=None, per_page=None) -> dict:
    """Normalise any ticket-list shape to {"items", "total", "page", "per_page"}.

    The Edge docs (docs/ticket/list-ticket.md in ippanelcom/Edge-Document)
    show data as a bare list with pagination in meta — but the live list
    rendered empty, so the live shape must nest the rows somewhere the
    old code did not look. Accept: a bare list; a dict with the list under
    data / items / tickets / list / results / rows; or a Laravel-style
    paginator nested one level deeper (data: {data: [...], total}).
    Total comes from the same level as the list (total / count) when
    present, else the list length. Never raises on an unknown shape —
    it yields an empty list.
    """
    items: list = []
    total = None
    if isinstance(data, list):
        items = data
    elif isinstance(data, dict):
        for key in _TICKET_LIST_KEYS:
            value = data.get(key)
            if isinstance(value, list):
                items = value
                total = data.get("total", data.get("count"))
                break
            if isinstance(value, dict):
                inner = _normalise_ticket_list(value)
                if inner["items"] or inner["total"]:
                    items = inner["items"]
                    total = inner["total"]
                    break
    if total is None:
        total = len(items)
    try:
        total = int(total)
    except (TypeError, ValueError):
        total = len(items)
    return {"items": items, "total": total, "page": page, "per_page": per_page}


def _normalise_ticket_categories(data) -> list:
    """Normalise a ticket-category list to [{"id": int, "name": str}].

    Accepts a bare list; a dict wrapping one ("items" / "categories" /
    "list" / "data" / "result"); or a dict mapping id -> name
    (e.g. {"1": "مالی"}). Item ids live under "id" / "category_id" /
    "categoryId", labels under "name" / "title" / "label". Skips
    unnamed or unidentified entries, collapses duplicates by id,
    sorts by name.
    """
    if isinstance(data, dict):
        for key in ("items", "categories", "list", "data", "result"):
            if isinstance(data.get(key), list):
                data = data[key]
                break
        else:
            # id -> name mapping, e.g. {"1": "مالی", "2": "فنی"}.
            mapping: dict[int, str] = {}
            for key, value in data.items():
                if not isinstance(value, str):
                    continue
                name = value.strip()
                if not name:
                    continue
                try:
                    mapping[int(key)] = name
                except (TypeError, ValueError):
                    continue
            if mapping:
                return [{"id": cid, "name": mapping[cid]}
                        for cid in sorted(mapping, key=lambda c: mapping[c])]
            return []
    if not isinstance(data, list):
        return []
    seen: dict[int, str] = {}
    for item in data:
        if not isinstance(item, dict):
            continue
        cid = item.get("id")
        if cid is None:
            cid = item.get("category_id")
        if cid is None:
            cid = item.get("categoryId")
        name = (item.get("name") or item.get("title")
                or item.get("label") or "").strip()
        if cid is None or not name:
            continue
        try:
            cid = int(cid)
        except (TypeError, ValueError):
            continue
        seen[cid] = name
    return [{"id": cid, "name": seen[cid]}
            for cid in sorted(seen, key=lambda c: seen[c])]



def _fetch_ticket_sub_categories(http, api_key: str, category_id: int) -> list:
    """Sub-categories of one top-level ticket category.

    GET /api/ticket/sub_category?category_id=X (TicketSubCategory
    in the saved page bundle — the site's form loads sub-categories
    only once a category is picked). Same shape-tolerant parsing
    as the category list (bare list / envelope / id->name mapping).
    Any failure (timeout / HTTP error / non-200 / non-JSON /
    envelope error) returns [] — a category whose sub-categories
    fail must not break the others or the popup.
    """
    action = "ippanel ticket sub-categories"
    try:
        resp = http.get(f"{BASE_URL}/api/ticket/sub_category",
                        headers=_headers(api_key),
                        params={"category_id": category_id},
                        timeout=_TIMEOUT)
    except httpx.TimeoutException:
        logger.warning("%s for category %s timed out after %ss",
                       action, category_id, _TIMEOUT)
        return []
    except httpx.HTTPError as exc:
        logger.warning("%s for category %s request failed: %s",
                       action, category_id, exc)
        return []
    if resp.status_code not in (200, 201):
        logger.warning("%s for category %s failed: HTTP %s",
                       action, category_id, resp.status_code)
        return []
    try:
        payload = resp.json()
    except ValueError:
        logger.warning("%s for category %s failed: non-JSON response",
                       action, category_id)
        return []
    if isinstance(payload, list):
        data = payload
    elif isinstance(payload, dict):
        try:
            data = _check_envelope(payload, action)
        except IppanelError as exc:
            logger.warning("%s for category %s failed: %s",
                           action, category_id, exc)
            return []
    else:
        logger.warning("%s for category %s failed: unexpected response",
                       action, category_id)
        return []
    return _normalise_ticket_categories(data)


def _attach_ticket_sub_categories(items: list, api_key: str,
                                  client: httpx.Client | None = None) -> None:
    """Attach each top-level category's sub-categories, in place.

    One GET /api/ticket/sub_category per category; a failure leaves
    that category with an empty list. (The sub-category names log
    that used to live here was removed 2026-12-12 — the live names
    were proven by Reza's repair and the sub-category hypothesis
    is dead: only «مالی» matches anything.)
    """
    with _http(client) as http:
        for item in items:
            item["sub_categories"] = _fetch_ticket_sub_categories(
                http, api_key, item["id"])


def _fetch_ticket_faq_categories(http, api_key: str) -> list:
    """FAQ categories for the ticket section.

    GET /api/ticket/faq/category?section=ticket (CategoryFaq in the
    saved page bundle — the site's FAQ sidebar loads its categories
    from exactly this endpoint). Same shape-tolerant parsing as the
    category list (bare list / envelope / id->name mapping). Any
    failure (timeout / HTTP error / non-200 / non-JSON / envelope
    error) returns [] — the FAQ categories are a third resolution
    source for the popup subjects, never a hard dependency.
    """
    action = "ippanel ticket faq categories"
    try:
        resp = http.get(f"{BASE_URL}/api/ticket/faq/category",
                        headers=_headers(api_key),
                        params={"section": "ticket"},
                        timeout=_TIMEOUT)
    except httpx.TimeoutException:
        logger.warning("%s timed out after %ss", action, _TIMEOUT)
        return []
    except httpx.HTTPError as exc:
        logger.warning("%s request failed: %s", action, exc)
        return []
    if resp.status_code not in (200, 201):
        logger.warning("%s failed: HTTP %s", action, resp.status_code)
        return []
    try:
        payload = resp.json()
    except ValueError:
        logger.warning("%s failed: non-JSON response", action)
        return []
    if isinstance(payload, list):
        data = payload
    elif isinstance(payload, dict):
        try:
            data = _check_envelope(payload, action)
        except IppanelError as exc:
            logger.warning("%s failed: %s", action, exc)
            return []
    else:
        logger.warning("%s failed: unexpected response", action)
        return []
    return _normalise_ticket_categories(data)


def list_ticket_faq_categories(api_key: str,
                               client: httpx.Client | None = None) -> list:
    """FAQ categories for the ticket section (GET
    /api/ticket/faq/category?section=ticket). Fail-closed: any
    failure returns [] and logs a warning, never raising."""
    with _http(client) as http:
        return _fetch_ticket_faq_categories(http, api_key)


def _ticket_categories_response(items, api_key, client):
    """Compose the GET /ippanel/tickets/categories response.

    {"categories": [...], "faq_categories": [...]} — the FAQ
    categories are fetched independently of the primary/fallback
    source, so they are present even when the category list fell
    back to the account's tickets.
    """
    faq = list_ticket_faq_categories(api_key, client)
    return {"categories": items, "faq_categories": faq}


def list_ticket_categories(api_key: str, client: httpx.Client | None = None) -> dict:
    """Full ticket-category (support department) list for this account.

    Primary source: GET /api/ticket/category — the IPPanel panel's own
    category list. The site's create-ticket form loads its subject
    dropdown from exactly this endpoint (TicketCategory in the saved
    page bundle, a plain GET with no parameters), and it lists EVERY
    department — including ones this account has never ticketed in.
    That is what the new-ticket popup needs: Reza's seven subjects
    resolve by name match, and a subject with no ticket yet
    must still be selectable.

    Each top-level category then gets its sub-categories from GET
    /api/ticket/sub_category?category_id=X (TicketSubCategory in
    the saved page bundle — the site's form loads sub-categories
    only once a category is picked). The live top-level AND
    sub-category names do NOT match Reza's seven subjects
    (diagnosed 2026-12-12: only «مالی» matches anything — the
    sub-category hypothesis is dead), so the popup resolves each
    subject against sub-category names first, then top-level
    names, then the FAQ categories from GET
    /api/ticket/faq/category?section=ticket (CategoryFaq in the
    saved page bundle — the site's FAQ sidebar loads its
    categories from it, and Reza's seven subjects group his 34
    FAQs, so the FAQ list is the prime suspect for where they
    come from). A category whose sub-category call fails keeps an
    empty list and never breaks the others; a failed FAQ call
    leaves faq_categories empty and never breaks the popup.

    The primary call is a manual GET (not the generic ``_request``):
    a 200 with a bare list is normalised directly, a dict payload
    goes through the envelope first — the endpoint's shape is
    undocumented and has varied (bare list / envelope / id->name
    mapping), and the generic path raises on a bare list. The Edge
    API docs publish no ticket-categories endpoint, so if this call
    fails for any reason (404 / 401 / timeout / non-JSON) fall back
    to the distinct categories on the account's own tickets
    (one page, up to 1000 tickets: the API maximum) — the previous
    behaviour, which left ticket-less subjects unselectable. Returns
    {"categories": [{"id": int, "name": str, "sub_categories":
    [{"id": int, "name": str}]}], "faq_categories": [{"id": int,
    "name": str}]} — categories sorted by name. Do NOT hardcode
    department names here.

    Logging (counts and reasons only, never the API key) records
    which source answered, so a live panel that still shows only
    one subject can be diagnosed from the service journal.

    NOTE: this is the ticket/category endpoint, NOT the float-hint
    service (panel/float-hint/*) — that one must never be called.
    """
    action = "ippanel list ticket categories"
    try:
        with _http(client) as http:
            try:
                resp = http.get(f"{BASE_URL}/api/ticket/category",
                                headers=_headers(api_key), timeout=_TIMEOUT)
            except httpx.TimeoutException as exc:
                raise IppanelError(f"{action} timed out after {_TIMEOUT}s") from exc
            except httpx.HTTPError as exc:
                raise IppanelError(f"{action} request failed: {exc}") from exc
            if resp.status_code == 401:
                # 401 with no usable envelope: still an auth failure.
                try:
                    _check_envelope(resp.json(), action)
                except IppanelError:
                    raise
                raise IppanelAuthError(
                    f"{action} failed: invalid or expired API key",
                    status_code=401)
            if resp.status_code not in (200, 201):
                # A 4xx/5xx usually still carries the meta envelope
                # (e.g. 422 + code "400-2") — surface its code/message
                # instead of a bare HTTP status; fall back to the
                # status only when the body is not a parseable envelope.
                try:
                    _check_envelope(resp.json(), action)
                except IppanelError as exc:
                    if not exc.status_code:
                        exc.status_code = resp.status_code
                    raise
                except ValueError:
                    pass
                raise IppanelError(
                    f"{action} failed: HTTP {resp.status_code}",
                    status_code=resp.status_code)
            try:
                payload = resp.json()
            except ValueError as exc:
                raise IppanelError(
                    f"{action} failed: non-JSON response from ippanel") from exc
            if isinstance(payload, list):
                data = payload
            elif isinstance(payload, dict):
                data = _check_envelope(payload, action)
            else:
                raise IppanelError(f"{action} failed: unexpected response")
        items = _normalise_ticket_categories(data)
        if items:
            logger.info("ippanel ticket categories: primary returned %d",
                        len(items))
            _attach_ticket_sub_categories(items, api_key, client)
            return _ticket_categories_response(items, api_key, client)
        logger.warning(
            "ippanel ticket categories: primary returned no categories, "
            "falling back to tickets")
    except IppanelError as exc:
        logger.warning(
            "ippanel ticket categories: primary failed (%s), "
            "falling back to tickets", exc)
    # Fallback: distinct categories on the account's own tickets.
    # list_tickets already normalises every list shape to
    # {"items": [...], "total": ...}.
    result = list_tickets(api_key, page=1, per_page=1000, client=client)
    items = result.get("items") if isinstance(result, dict) else (result or [])
    seen: dict[int, str] = {}
    for tk in items if isinstance(items, list) else []:
        cat = (tk or {}).get("category") or {}
        cid = cat.get("id")
        name = (cat.get("name") or "").strip()
        if cid is None or not name:
            continue
        seen[int(cid)] = name
    fallback = [{"id": cid, "name": seen[cid], "sub_categories": []}
                for cid in sorted(seen, key=lambda c: seen[c])]
    logger.info("ippanel ticket categories: fallback returned %d",
                len(fallback))
    return _ticket_categories_response(fallback, api_key, client)
