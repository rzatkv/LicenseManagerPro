"use client";
import React, {useState, useEffect, useCallback, useRef} from "react";
import Link from "next/link";
import {get, post, put, del} from "../utils/api";
import {checkSessionResponse} from "../utils/auth";
import {API_BASE_URL, DEMO_MODE} from "../config";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import OverflowTabs from "../components/OverflowTabs";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import {TableSkeleton} from "../components/Skeleton";
import DatePicker from "../components/DatePicker";
import {useCalendarSystem} from "../calendarSystem";
import {formatDateTimeInSystem, formatCurrency} from "../utils/format";
import {
    Send, Inbox, FileText, BookOpen, Hash, Users, Ticket,
    Package, MessageSquare, ChevronDown, Paperclip, Download,
} from "lucide-react";
import "../styles/Ippanel.css";

// IPPanel area (v3.0.17): the provider console for /api/ippanel —
// sending (all 13 sending_type variants + via-URL + cancel + price),
// reports, inbox, patterns, phonebook, sender numbers, users,
// documents and tickets, and packages. Every call goes
// through the panel backend (which returns 400 "IPPanel is not
// configured" when no API key is stored); the backend's error detail
// is shown verbatim in the inline error line + toast, never replaced
// by a generic message. In demo mode the mock in utils/demoData.js
// answers every route with realistic demo data (the live Edge API is
// down). There is deliberately NO voice-call section: only VOTP
// (voice OTP) exists on the provider side.

// Accept every list shape the backend (or a raw Edge-shaped payload)
// can produce: bare list; data/items/tickets/list/results/rows; or a
// Laravel-style paginator nested one level deeper (data.data). The
// live ticket list rendered empty because the rows nested under a key
// this did not look at — do not add a shape here without a test.
const asList = (data) => {
    if (Array.isArray(data)) return data;
    if (data && typeof data === "object") {
        for (const key of ["data", "items", "tickets", "list", "results", "rows"]) {
            if (Array.isArray(data[key])) return data[key];
        }
        if (data.data && typeof data.data === "object") return asList(data.data);
    }
    return [];
};
const asTotal = (data, list) => {
    if (data && data.total != null) return data.total;
    if (data && data.data && data.data.total != null) return data.data.total;
    return list.length;
};
// Edge ticket rows carry state/category as {id, name} objects on the
// list endpoint (docs/ticket/list-ticket.md) and as plain strings on
// the details endpoint — accept both. There is no `status` field on
// list rows, which is why the status badge rendered blank.
// Ticket state (docs/ticket/list-ticket.md, state_id table): 1 Waiting
// for response, 2 Waiting for support, 3 Answered, 4 Closed, 5
// Forwarded to another department. The list examples show the name
// for id 3 as "replied" (the show endpoint returns state "replied"
// with state_id 3). Match the id first; the name only for the
// documented "replied" and the short forms of the documented labels.
// An unknown value renders as-is with a neutral badge — never invent
// a mapping. The legacy `status` string ("open"/"answered") is only a
// fallback for old demo rows.
// Live 2026-12-12: Edge returned the state name
// "forward_for_more_review" (IPPanel's own ticket page renders it as
// «ارجاع به واحد مربوطه») — it is NOT in the Edge docs, which list
// only the five state_ids and the example name "replied", and it
// arrived without a matching state_id, so the id-5 branch missed it.
// Map the name explicitly to the Forwarded label.
const ticketStatusInfo = (tk, t) => {
    const raw = tk ? (tk.state ?? tk.status) : null;
    const rawName = raw && typeof raw === "object" ? raw.name : raw;
    const id = tk ? (tk.state_id ?? (raw && raw.id)) : null;
    const key = String(rawName ?? "").trim().toLowerCase();
    const idNum = id == null ? null : Number(id);
    if (idNum === 1 || key === "waiting for response") return {label: t("ippanel.ticketStatusWaitingResponse"), tone: "badge-warning"};
    if (idNum === 2 || key === "waiting for support") return {label: t("ippanel.ticketStatusWaitingSupport"), tone: "badge-warning"};
    if (idNum === 3 || key === "replied" || key === "answered") return {label: t("ippanel.ticketStatusAnswered"), tone: "badge-success"};
    if (idNum === 4 || key === "closed") return {label: t("ippanel.ticketStatusClosed"), tone: ""};
    if (idNum === 5 || key === "forwarded to another department" || key === "forwarded" || key === "forward_for_more_review") return {label: t("ippanel.ticketStatusForwarded"), tone: "badge-warning"};
    if (key === "open") return {label: t("ippanel.ticketStatusOpen"), tone: "badge-warning"};
    if (key === "pending") return {label: t("ippanel.ticketStatusWaitingResponse"), tone: "badge-warning"};
    if (rawName != null && String(rawName) !== "") return {label: String(rawName), tone: ""};
    return {label: "—", tone: ""};
};
const ticketCategoryName = (tk) => (typeof tk.category === "string" ? tk.category : (tk.category && tk.category.name)) || tk.category_id || "—";

// Edge document rows (docs/user/documents/list-document.md) are
// document TYPES — id / title / description / need_file /
// show_profile / expire_after_days / show_order / file_count /
// files_structure / sample_file[] / user_document. There is NO `status`
// field on the row, which is why the status badge rendered blank live
// (the table used to read d.status). The status derives from
// user_document: null = not submitted; an object = submitted, with its
// own status field (status/state/status_fa, string or {id, name}).
// Exact-match mapping only; an unknown value renders as-is with a
// neutral badge — never invent a mapping. The legacy top-level
// `status` string is only a fallback for old demo rows saved in
// localStorage before the seeds became Edge-shaped.
const documentStatusFromValue = (raw, t) => {
    const rawName = raw && typeof raw === "object" ? raw.name : raw;
    const key = String(rawName ?? "").trim().toLowerCase();
    if (key === "approved" || key === "accepted" || key === "verified" || key === "تایید شده" || key === "تاییدشده") return {label: t("ippanel.documentStatusApproved"), tone: "badge-success"};
    if (key === "pending" || key === "waiting" || key === "under_review" || key === "in_review" || key === "در انتظار تایید" || key === "در انتظار بررسی") return {label: t("ippanel.documentStatusPending"), tone: "badge-warning"};
    if (key === "rejected" || key === "denied" || key === "رد شده") return {label: t("ippanel.documentStatusRejected"), tone: "badge-danger"};
    if (key === "تایید نشده") return {label: t("ippanel.documentStatusNotApproved"), tone: "badge-warning"};
    if (rawName != null && String(rawName) !== "") return {label: String(rawName), tone: ""};
    return {label: "—", tone: ""};
};
const documentStatusInfo = (d, t) => {
    if (!d) return {label: "—", tone: ""};
    const ud = d.user_document;
    if (ud == null) {
        if (d.status != null && String(d.status) !== "") return documentStatusFromValue(d.status, t);
        return {label: t("ippanel.documentStatusNotSubmitted"), tone: ""};
    }
    if (typeof ud !== "object") return {label: t("ippanel.documentStatusSubmitted"), tone: ""};
    const raw = ud.status ?? ud.state ?? ud.status_fa ?? null;
    if (raw == null || String(raw) === "") return {label: t("ippanel.documentStatusSubmitted"), tone: ""};
    return documentStatusFromValue(raw, t);
};
// Document URLs come from the provider's payload — never trust their
// scheme. Only http(s) URLs may be opened or rendered, so a crafted
// javascript:/data:/vbscript: URL can never execute from a document
// link or image (security audit C-F4). Relative URLs resolve against
// the panel origin, which is http(s) by construction.
const isSafeHttpUrl = (url) => {
    if (typeof url !== "string" || url === "") return false;
    try {
        const parsed = new URL(url, window.location.origin);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
        return false;
    }
};
// The user's uploaded file(s) inside user_document — files[] entries
// ({title, address} / {url} / {path}) or a single address/url/path.
// sample_file[] is the TEMPLATE the user downloads before uploading,
// never the submitted file, so it is deliberately not read here.
// Returns [{title, url}] — url is the real Edge file URL.
const documentFileUrls = (d) => {
    const ud = d && d.user_document;
    if (!ud || typeof ud !== "object") return [];
    const out = [];
    const push = (entry) => {
        if (!entry) return;
        if (typeof entry === "string") { if (entry !== "") out.push({title: "", url: entry}); return; }
        if (typeof entry !== "object") return;
        const url = entry.address || entry.url || entry.path || entry.file || "";
        if (typeof url === "string" && url !== "") out.push({title: entry.title || entry.name || "", url});
    };
    if (Array.isArray(ud.files)) ud.files.forEach(push);
    if (Array.isArray(ud.file)) ud.file.forEach(push);
    else push(ud.file);
    ["address", "url", "path"].forEach((k) => push(ud[k]));
    return out
        .filter((f, i, a) => a.findIndex((x) => x.url === f.url) === i)
        .filter((f) => isSafeHttpUrl(f.url));
};
const isImageUrl = (url) => {
    const u = String(url || "").split("?")[0].toLowerCase();
    return u.startsWith("data:image/") || /\.(jpg|jpeg|png|gif|webp|bmp|svg)$/.test(u);
};

// Sender numbers (docs/numbers/list-numbers.md) carry id / number /
// operator_id / alias / gets / is_66_char — NO `send` and NO
// `assigned_to`. The table used to read n.send / n.assigned_to, which
// is why those columns rendered "—" live. `gets` (0/1) is the one
// real access value Edge returns; `send` is read tolerantly when
// present and otherwise renders "unknown" — never an invented value.
// Both access columns render in Persian with badge tones.
const numberAccessInfo = (value, t) => {
    if (value === true || value === 1 || value === "1" || value === "true") return {label: t("ippanel.numberAccessActive"), tone: "badge-success"};
    if (value === false || value === 0 || value === "0" || value === "false") return {label: t("ippanel.numberAccessInactive"), tone: ""};
    return {label: t("ippanel.numberAccessUnknown"), tone: ""};
};
const numberAssignee = (n) => (n && (n.assigned_to ?? n.target_user ?? n.user_name ?? n.username)) || null;

// Edge pattern rows (docs/pattern/list-pattern.md) carry pattern_*
// field names — pattern_code / pattern_message / pattern_description /
// pattern_is_share / pattern_status (+ pattern_status_fa, the panel's
// own Persian label) / pattern_type / updated_at — NOT the short names
// the table used to read (code / message / description / is_share /
// state / created_at). The short names are only the WRITE side: Edge
// create/update accept title/description/is_share/message/website and
// variable as [{name, type}] objects. Reading the short names is why
// the status badge rendered blank live. Accessors read the Edge shape
// first and keep the legacy demo shape as a fallback.
const patternCode = (p) => (p && (p.pattern_code || p.code)) || "";
const patternTitle = (p) => (p && p.title) || "";
const patternMessage = (p) => (p && (p.pattern_message || p.message)) || "";
const patternDescription = (p) => (p && (p.pattern_description || p.description)) || "";
const patternIsShare = (p) => (p ? (p.pattern_is_share ?? p.is_share ?? null) : null);
const patternVariables = (p) => {
    const v = (p && p.variable) || [];
    if (!Array.isArray(v)) return [];
    return v.map((x) => (typeof x === "string" ? {name: x} : x)).filter((x) => x && x.name);
};
const patternCreatedAt = (p) => {
    if (!p) return "";
    if (p.created_at) return p.created_at;
    if (p.time) return new Date(Number(p.time) * 1000).toISOString();
    return "";
};
// Status: Edge's own Persian label (pattern_status_fa: "فعال" /
// "رد شده") wins when present; otherwise map the known status values
// (docs show "active" id 1, "pending" on create/update, "inactive"
// id 2). An unknown value renders as-is with a neutral badge —
// never invent a mapping.
const patternStatusInfo = (p, t) => {
    const raw = p ? (p.pattern_status ?? p.state) : null;
    const rawName = raw && typeof raw === "object" ? raw.name : raw;
    const id = p ? (p.pattern_status_id ?? (raw && raw.id)) : null;
    const fa = p ? p.pattern_status_fa : null;
    const key = String(rawName ?? "").trim().toLowerCase();
    if (key === "active" || key === "approved" || id === 1) return {label: fa || t("ippanel.patternStatusActive"), tone: "badge-success"};
    if (key === "pending" || key === "waiting") return {label: fa || t("ippanel.patternStatusPending"), tone: "badge-warning"};
    if (key === "inactive" || key === "rejected" || id === 2) return {label: fa || t("ippanel.patternStatusInactive"), tone: "badge-danger"};
    if (fa) return {label: fa, tone: ""};
    if (rawName != null && String(rawName) !== "") return {label: String(rawName), tone: ""};
    return {label: "—", tone: ""};
};
const patternTypeLabel = (p, t) => {
    if (!p) return "—";
    if (p.pattern_type === "normal") return t("ippanel.patternTypeNormal");
    if (p.pattern_type === "systemic") return t("ippanel.patternTypeSystemic");
    if (p.pattern_type) return p.pattern_type;
    if (p.type === "sms") return t("ippanel.patternTypeSms");
    return p.type || "—";
};
// %var% / {var} placeholders inside a pattern message, for the chips
// under the message text in the details popup.
const patternMessageVars = (message) => {
    const out = [];
    for (const m of String(message || "").matchAll(/%([A-Za-z0-9_]+)%|\{([A-Za-z0-9_]+)\}/g)) {
        const name = m[1] || m[2];
        if (name && !out.includes(name)) out.push(name);
    }
    return out;
};

// Interaction author display: Edge show rows carry agent_username /
// username / partner_title; older shapes carry author.
const interactionAuthorName = (it) => (it && (it.agent_username || it.username || it.partner_title || it.author)) || "";
// Interaction timestamp (2026-12-12): live rows show NO time — the
// docs example carries `created_at`, but the live rows evidently do
// not, so the panel rendered blank. Edge message rows elsewhere
// (inbox/outbox reports, docs/report/) carry the time as unix seconds
// in `time`, and patternCreatedAt already converts that shape — so
// read `created_at` first, then `time` (seconds -> ISO). No `date`
// timestamp field exists anywhere in the Edge docs, so no other key
// is read; a row with neither shows no time, never an invented one.
// The returned ISO string goes through the panel's usual
// formatDateTimeInSystem, so it renders Shamsi (jalali default) like
// the ticket created/updated dates in the sidebar.
const interactionTime = (it) => {
    if (!it) return "";
    if (it.created_at) return it.created_at;
    if (it.time != null && it.time !== "" && Number.isFinite(Number(it.time))) return new Date(Number(it.time) * 1000).toISOString();
    return "";
};
// Own vs support, Edge-documented: an interaction is the account
// owner's own reply when its agent_id equals the ticket's user_id.
// Legacy/demo shapes without agent_id fall back to the demo reply
// author ("admin") — the demo reply flow authors its own replies so.
const isOwnInteraction = (tk, it) => {
    if (!it) return false;
    if (it.agent_id != null && tk && tk.user_id != null) return Number(it.agent_id) === Number(tk.user_id);
    return it.author === "admin";
};
// Sub-category name for the details sidebar. Edge show rows carry only
// sub_category_id (no name); list rows carry the sub_category object
// ({id, title}). Resolve an id against the loaded category tree —
// never invent a name: no match means no row.
const ticketSubCategoryName = (tk, cats) => {
    if (!tk) return "";
    if (typeof tk.sub_category === "string") return tk.sub_category;
    if (tk.sub_category && (tk.sub_category.title || tk.sub_category.name)) return tk.sub_category.title || tk.sub_category.name;
    const sid = tk.sub_category_id;
    if (sid == null) return "";
    for (const c of cats || []) {
        const sub = (c.sub_categories || []).find((s) => String(s.id) === String(sid));
        if (sub) return sub.name || sub.title || "";
    }
    return "";
};
const splitList = (value) => String(value || "").split(/[\n,]+/).map((v) => v.trim()).filter(Boolean);
const parseJson = (value, fallback) => {
    try {
        return JSON.parse(value);
    } catch (e) {
        return fallback;
    }
};

// Multipart POST for the live backend (api.js only speaks JSON, and
// the mock cannot receive FormData — in demo mode the page posts a
// JSON body with file_names instead, see the upload call sites).
async function postForm(path, form) {
    const token = localStorage.getItem("token");
    const res = await fetch(`${API_BASE_URL}${path}`, {
        method: "POST",
        headers: token ? {Authorization: `Bearer ${token}`} : {},
        body: form,
    });
    await checkSessionResponse(res);
    if (!res.ok) {
        let detail = `Error: ${res.status}`;
        try {
            const err = await res.json();
            detail = err.detail || detail;
        } catch (e) {}
        const error = new Error(detail);
        error.status = res.status;
        throw error;
    }
    return res.json();
}

function Field({label, children, hint}) {
    return (
        <label className="settings-field">
            {label}
            {children}
            {hint && <span className="hint">{hint}</span>}
        </label>
    );
}

function ResultBox({title, data}) {
    if (data == null) return null;
    return (
        <div className="ippanel-result">
            {title && <div className="ippanel-result-title">{title}</div>}
            <pre>{typeof data === "string" ? data : JSON.stringify(data, null, 2)}</pre>
        </div>
    );
}

function ErrorLine({error}) {
    if (!error) return null;
    return <p className="ippanel-error" role="alert">{error}</p>;
}

function Pager({page, total, perPage, onPage}) {
    const pages = Math.max(1, Math.ceil(total / perPage));
    return (
        <div className="ippanel-pager">
            <button type="button" className="btn-ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>←</button>
            <span>{page} / {pages}</span>
            <button type="button" className="btn-ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>→</button>
        </div>
    );
}

// --- Send ---------------------------------------------------------------

const SEND_TYPES = [
    "webservice", "peer_to_peer", "peer_to_peer_file", "postal_code",
    "country", "geolocation", "keyword", "job", "keyword_phonebook",
    "phonebook", "pattern", "file", "votp",
];
const UPLOAD_TYPES = ["peer_to_peer_file", "keyword", "file"];
const SEND_TYPE_FIELDS = {
    webservice: ["from_number", "message", "recipients"],
    peer_to_peer: ["from_number", "message", "recipients"],
    peer_to_peer_file: ["from_number", "send_time", "files"],
    postal_code: ["from_number", "message", "params_list"],
    country: ["from_number", "message", "params_list"],
    geolocation: ["from_number", "message", "params_json"],
    keyword: ["from_number", "message", "send_time", "files"],
    job: ["from_number", "message", "job"],
    keyword_phonebook: ["from_number", "message", "params_json"],
    phonebook: ["from_number", "message", "phonebook"],
    pattern: ["from_number", "code", "recipients", "params_json"],
    file: ["from_number", "message", "send_time", "files"],
    votp: ["message", "recipients"],
};

function SendSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [sendingType, setSendingType] = useState("webservice");
    const [form, setForm] = useState({from_number: "", message: "", recipients: "", code: "", paramsJson: "{\n  \"code\": \"123456\"\n}", paramsList: "", sendTime: "", sendTimeOfDay: "", jobMain: "", jobSub: "", jobOperator: "", phonebookId: "", phonebookType: "all"});
    // send_time is a DATE-TIME (v3.0.35): the DatePicker edits the DATE
    // part (Gregorian ISO out, stored verbatim — the backend never
    // converts) and a separate time input edits the TIME part; the
    // combined "YYYY-MM-DDTHH:mm" in form.sendTime is exactly what
    // the native datetime-local produced before. The time of day is
    // kept in sendTimeOfDay too, so a time picked before any date is
    // not lost when the date is picked later.
    const sendDate = form.sendTime ? form.sendTime.slice(0, 10) : "";
    const setSendDate = (iso) => setForm((p) => ({...p, sendTime: iso ? `${iso}T${p.sendTimeOfDay || "00:00"}` : ""}));
    const setSendTimeOfDay = (hhmm) => setForm((p) => ({...p, sendTimeOfDay: hhmm, sendTime: p.sendTime ? `${p.sendTime.slice(0, 10)}T${hhmm}` : ""}));
    const [files, setFiles] = useState([]);
    const [phonebooks, setPhonebooks] = useState([]);
    const [sending, setSending] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState(null);
    const [viaUrl, setViaUrl] = useState({sender: "", message: "", to: "", apikey: "", username: "", password: ""});
    const [viaResult, setViaResult] = useState(null);
    const [cancelId, setCancelId] = useState("");
    const [cancelResult, setCancelResult] = useState(null);
    const [priceForm, setPriceForm] = useState({number: "", message: ""});
    const [priceResult, setPriceResult] = useState(null);
    const [lookups, setLookups] = useState({provinces: [], counties: [], cities: [], genders: [], v2Provinces: [], v2Counties: [], v2Cities: [], jobCategories: [], jobSubs: []});
    const [lookupSel, setLookupSel] = useState({province: "", county: "", v2Province: "", v2County: "", jobMain: ""});
    const [v2Form, setV2Form] = useState({province_id: "", from_age: "", to_age: "", county_id: "", city_id: "", gender: "", pre: ""});
    const [jobsForm, setJobsForm] = useState({main_category_id: "", sub_category_id: "", operator_id: ""});
    const [lookupResult, setLookupResult] = useState(null);
    const [lookupError, setLookupError] = useState(null);

    const set = (key, value) => setForm((prev) => ({...prev, [key]: value}));
    const fail = (err) => {
        const msg = err.message || t("common.error");
        setError(msg);
        toast.error(msg);
    };

    useEffect(() => {
        get("/ippanel/phonebooks?per_page=100")
            .then((data) => setPhonebooks(asList(data)))
            .catch(() => {});
    }, []);

    const buildPayload = () => {
        const base = {sending_type: sendingType};
        const recips = splitList(form.recipients);
        switch (sendingType) {
            case "webservice":
                return {...base, from_number: form.from_number, message: form.message, params: {recipients: recips}};
            case "peer_to_peer":
                return {...base, from_number: form.from_number, params: [{recipients: recips, message: form.message}]};
            case "postal_code":
            case "country":
                return {...base, from_number: form.from_number, message: form.message, params: splitList(form.paramsList)};
            case "geolocation":
            case "keyword_phonebook":
                return {...base, from_number: form.from_number, message: form.message, params: parseJson(form.paramsJson, [])};
            case "job":
                return {...base, from_number: form.from_number, message: form.message, params: [{main_category_id: Number(form.jobMain) || undefined, sub_category_id: form.jobSub ? Number(form.jobSub) : undefined, operator: splitList(form.jobOperator)}], send_time: form.sendTime || undefined};
            case "phonebook":
                return {...base, from_number: form.from_number, message: form.message, params: [{phonebook_id: Number(form.phonebookId), type: form.phonebookType}], send_time: form.sendTime || undefined};
            case "pattern":
                return {...base, from_number: form.from_number, code: form.code, recipients: recips, params: parseJson(form.paramsJson, {})};
            case "votp":
                return {...base, message: form.message, params: {recipients: recips}};
            default:
                return {...base, from_number: form.from_number, message: form.message};
        }
    };

    const handleSend = async () => {
        setSending(true);
        setError(null);
        setResult(null);
        try {
            let data;
            if (UPLOAD_TYPES.includes(sendingType)) {
                if (DEMO_MODE) {
                    data = await post("/ippanel/send/upload", {sending_type: sendingType, from_number: form.from_number, message: form.message, send_time: form.sendTime || undefined, file_names: files.map((f) => f.name)});
                } else {
                    const fd = new FormData();
                    fd.append("sending_type", sendingType);
                    fd.append("from_number", form.from_number);
                    if (form.message) fd.append("message", form.message);
                    if (form.sendTime) fd.append("send_time", form.sendTime);
                    files.forEach((f) => fd.append("files", f));
                    data = await postForm("/ippanel/send/upload", fd);
                }
            } else {
                data = await post("/ippanel/send", buildPayload());
            }
            setResult(data);
            toast.success(t("ippanel.sent"));
        } catch (err) {
            fail(err);
        } finally {
            setSending(false);
        }
    };

    const handleViaUrl = async () => {
        setError(null);
        setViaResult(null);
        try {
            const data = await post("/ippanel/send/via-url", {...viaUrl});
            setViaResult(data);
            toast.success(t("ippanel.sent"));
        } catch (err) {
            fail(err);
        }
    };

    const handleCancel = async () => {
        setError(null);
        setCancelResult(null);
        try {
            const data = await post("/ippanel/send/cancel", {message_outbox_id: Number(cancelId)});
            setCancelResult(data);
            toast.success(t("ippanel.cancelled"));
        } catch (err) {
            fail(err);
        }
    };

    const handlePrice = async () => {
        setError(null);
        setPriceResult(null);
        try {
            const data = await post("/ippanel/send/calculate-price", {number: priceForm.number, message: priceForm.message});
            setPriceResult(data);
        } catch (err) {
            fail(err);
        }
    };

    const loadLookup = async (key, url) => {
        setLookupError(null);
        try {
            const data = await get(url);
            setLookups((prev) => ({...prev, [key]: asList(data)}));
        } catch (err) {
            setLookupError(err.message || t("common.error"));
        }
    };

    const loadCounts = async (kind) => {
        setLookupError(null);
        setLookupResult(null);
        try {
            let data;
            if (kind === "v2") {
                const q = new URLSearchParams({province_id: v2Form.province_id});
                for (const k of ["from_age", "to_age", "county_id", "city_id", "gender", "pre"]) {
                    if (v2Form[k]) q.set(k, v2Form[k]);
                }
                data = await get(`/ippanel/send/v2/counts?${q.toString()}`);
            } else {
                const q = new URLSearchParams({main_category_id: jobsForm.main_category_id});
                for (const k of ["sub_category_id", "operator_id"]) {
                    if (jobsForm[k]) q.set(k, jobsForm[k]);
                }
                data = await get(`/ippanel/send/jobs/number-count?${q.toString()}`);
            }
            setLookupResult(data);
        } catch (err) {
            setLookupError(err.message || t("common.error"));
        }
    };

    const fields = SEND_TYPE_FIELDS[sendingType] || [];
    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3><Send size={18} />{t("ippanel.section.send")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.sendingType")}>
                        <select value={sendingType} onChange={(e) => setSendingType(e.target.value)}>
                            {SEND_TYPES.map((st) => (
                                <option key={st} value={st}>{st}</option>
                            ))}
                        </select>
                    </Field>
                    {fields.includes("from_number") && (
                        <Field label={t("ippanel.fromNumber")}>
                            <input type="text" value={form.from_number} onChange={(e) => set("from_number", e.target.value)} placeholder="+9810001234" />
                        </Field>
                    )}
                    {fields.includes("code") && (
                        <Field label={t("ippanel.patternCode")}>
                            <input type="text" value={form.code} onChange={(e) => set("code", e.target.value)} placeholder="lic-new" />
                        </Field>
                    )}
                    {fields.includes("send_time") && (
                        <Field label={t("ippanel.sendTime")}>
                            <DatePicker value={sendDate} onChange={setSendDate} lang={lang} testId="ippanel-send-date" initialSystem={calendarSystem} ariaLabel={t("ippanel.sendTime")} />
                            <input type="time" value={form.sendTimeOfDay} onChange={(e) => setSendTimeOfDay(e.target.value)} data-testid="ippanel-send-time" aria-label={t("ippanel.sendTime")} />
                        </Field>
                    )}
                    {fields.includes("message") && (
                        <Field label={t("ippanel.message")}>
                            <textarea rows={3} value={form.message} onChange={(e) => set("message", e.target.value)} />
                        </Field>
                    )}
                    {fields.includes("recipients") && (
                        <Field label={t("ippanel.recipients")} hint={t("ippanel.recipientsHint")}>
                            <textarea rows={3} value={form.recipients} onChange={(e) => set("recipients", e.target.value)} placeholder="+989121234567" />
                        </Field>
                    )}
                    {fields.includes("params_list") && (
                        <Field label={t("ippanel.paramsList")} hint={t("ippanel.paramsListHint")}>
                            <textarea rows={3} value={form.paramsList} onChange={(e) => set("paramsList", e.target.value)} />
                        </Field>
                    )}
                    {fields.includes("params_json") && (
                        <Field label={t("ippanel.params")} hint={t("ippanel.paramsHint")}>
                            <textarea rows={4} value={form.paramsJson} onChange={(e) => set("paramsJson", e.target.value)} dir="ltr" />
                        </Field>
                    )}
                    {fields.includes("job") && (
                        <>
                            <Field label={t("ippanel.jobMainCategory")}>
                                <input type="number" value={form.jobMain} onChange={(e) => set("jobMain", e.target.value)} />
                            </Field>
                            <Field label={t("ippanel.jobSubCategory")}>
                                <input type="number" value={form.jobSub} onChange={(e) => set("jobSub", e.target.value)} />
                            </Field>
                            <Field label={t("ippanel.jobOperator")}>
                                <input type="text" value={form.jobOperator} onChange={(e) => set("jobOperator", e.target.value)} placeholder="1,2" />
                            </Field>
                        </>
                    )}
                    {fields.includes("phonebook") && (
                        <>
                            <Field label={t("ippanel.phonebookId")}>
                                <select value={form.phonebookId} onChange={(e) => set("phonebookId", e.target.value)}>
                                    <option value="">—</option>
                                    {phonebooks.map((b) => (
                                        <option key={b.id} value={b.id}>{b.title} ({b.id})</option>
                                    ))}
                                </select>
                            </Field>
                            <Field label={t("ippanel.phonebookType")}>
                                <select value={form.phonebookType} onChange={(e) => set("phonebookType", e.target.value)}>
                                    <option value="all">{t("ippanel.phonebookTypeAll")}</option>
                                    <option value="detail">{t("ippanel.phonebookTypeDetail")}</option>
                                </select>
                            </Field>
                        </>
                    )}
                    {fields.includes("files") && (
                        <Field label={t("ippanel.uploadFile")} hint={t("ippanel.uploadHint")}>
                            <input type="file" multiple accept=".csv,.xlsx,.xls,.txt" onChange={(e) => setFiles([...(e.target.files || [])])} />
                        </Field>
                    )}
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleSend} disabled={sending}>{t("ippanel.send")}</button>
                </div>
                <ErrorLine error={error} />
                <ResultBox title={t("ippanel.result")} data={result} />
            </div>

            <div className="glass-card settings-section">
                <h3><Send size={18} />{t("ippanel.viaUrl")}</h3>
                <p className="hint">{t("ippanel.viaUrlHint")}</p>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.fromNumber")}>
                        <input type="text" value={viaUrl.sender} onChange={(e) => setViaUrl((p) => ({...p, sender: e.target.value}))} placeholder="+9810001234" />
                    </Field>
                    <Field label={t("ippanel.to")}>
                        <input type="text" value={viaUrl.to} onChange={(e) => setViaUrl((p) => ({...p, to: e.target.value}))} placeholder="+989121234567" />
                    </Field>
                    <Field label={t("ippanel.message")}>
                        <textarea rows={2} value={viaUrl.message} onChange={(e) => setViaUrl((p) => ({...p, message: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.apikey")}>
                        <input type="password" autoComplete="new-password" value={viaUrl.apikey} onChange={(e) => setViaUrl((p) => ({...p, apikey: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.username")}>
                        <input type="text" value={viaUrl.username} onChange={(e) => setViaUrl((p) => ({...p, username: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.password")}>
                        <input type="password" autoComplete="new-password" value={viaUrl.password} onChange={(e) => setViaUrl((p) => ({...p, password: e.target.value}))} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleViaUrl}>{t("ippanel.send")}</button>
                </div>
                <ResultBox title={t("ippanel.result")} data={viaResult} />
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.cancel")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.cancelId")}>
                        <input type="number" value={cancelId} onChange={(e) => setCancelId(e.target.value)} placeholder="101" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleCancel} disabled={!cancelId}>{t("ippanel.cancel")}</button>
                </div>
                <ResultBox title={t("ippanel.result")} data={cancelResult} />
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.priceCalc")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.number")}>
                        <input type="text" value={priceForm.number} onChange={(e) => setPriceForm((p) => ({...p, number: e.target.value}))} placeholder="+989121234567" />
                    </Field>
                    <Field label={t("ippanel.message")}>
                        <textarea rows={2} value={priceForm.message} onChange={(e) => setPriceForm((p) => ({...p, message: e.target.value}))} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handlePrice} disabled={!priceForm.number || !priceForm.message}>{t("ippanel.calculate")}</button>
                </div>
                <ResultBox title={t("ippanel.result")} data={priceResult} />
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.lookups")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.provinces")}>
                        <select value={lookupSel.province} onChange={async (e) => {
                            const id = e.target.value;
                            setLookupSel((p) => ({...p, province: id, county: ""}));
                            setLookups((p) => ({...p, cities: []}));
                            if (id) await loadLookup("counties", `/ippanel/send/counties?province_id=${id}`);
                        }}>
                            <option value="">—</option>
                            {lookups.provinces.map((p) => (
                                <option key={p.id} value={p.id}>{p.title || p.name}</option>
                            ))}
                        </select>
                    </Field>
                    <Field label={t("ippanel.counties")}>
                        <select value={lookupSel.county} onChange={async (e) => {
                            const id = e.target.value;
                            setLookupSel((p) => ({...p, county: id}));
                            if (id) await loadLookup("cities", `/ippanel/send/cities?county_id=${id}`);
                        }}>
                            <option value="">—</option>
                            {lookups.counties.map((c) => (
                                <option key={c.id} value={c.id}>{c.title || c.name}</option>
                            ))}
                        </select>
                    </Field>
                    <Field label={t("ippanel.cities")}>
                        <select>
                            <option value="">—</option>
                            {lookups.cities.map((c) => (
                                <option key={c.id} value={c.id}>{c.title || c.name}</option>
                            ))}
                        </select>
                    </Field>
                    <Field label={t("ippanel.genders")}>
                        <select>
                            <option value="">—</option>
                            {lookups.genders.map((g) => (
                                <option key={g.id} value={g.id}>{g.title || g.name}</option>
                            ))}
                        </select>
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" className="btn-ghost" onClick={() => loadLookup("provinces", "/ippanel/send/provinces")}>{t("ippanel.load")} — {t("ippanel.provinces")}</button>
                    <button type="button" className="btn-ghost" onClick={() => loadLookup("genders", "/ippanel/send/genders")}>{t("ippanel.load")} — {t("ippanel.genders")}</button>
                    <button type="button" className="btn-ghost" onClick={() => loadLookup("v2Provinces", "/ippanel/send/v2/provinces")}>{t("ippanel.load")} — {t("ippanel.v2Counts")}</button>
                    <button type="button" className="btn-ghost" onClick={() => loadLookup("jobCategories", "/ippanel/send/jobs/categories")}>{t("ippanel.load")} — {t("ippanel.jobCategories")}</button>
                </div>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.v2Counts")}>
                        <input type="number" value={v2Form.province_id} onChange={(e) => setV2Form((p) => ({...p, province_id: e.target.value}))} placeholder={t("ippanel.provinces")} />
                    </Field>
                    <Field label={t("ippanel.fromAge")}>
                        <input type="number" value={v2Form.from_age} onChange={(e) => setV2Form((p) => ({...p, from_age: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.toAge")}>
                        <input type="number" value={v2Form.to_age} onChange={(e) => setV2Form((p) => ({...p, to_age: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.pre")}>
                        <input type="text" value={v2Form.pre} onChange={(e) => setV2Form((p) => ({...p, pre: e.target.value}))} placeholder="912" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" className="btn-ghost" onClick={() => loadCounts("v2")} disabled={!v2Form.province_id}>{t("ippanel.count")}</button>
                </div>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.jobsNumberCount")}>
                        <input type="number" value={jobsForm.main_category_id} onChange={(e) => setJobsForm((p) => ({...p, main_category_id: e.target.value}))} placeholder={t("ippanel.jobMainCategory")} />
                    </Field>
                    <Field label={t("ippanel.jobSubCategory")}>
                        <input type="number" value={jobsForm.sub_category_id} onChange={(e) => setJobsForm((p) => ({...p, sub_category_id: e.target.value}))} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" className="btn-ghost" onClick={() => loadCounts("jobs")} disabled={!jobsForm.main_category_id}>{t("ippanel.count")}</button>
                    <button type="button" className="btn-ghost" onClick={async () => {
                        if (!lookupSel.jobMain) return;
                        await loadLookup("jobSubs", `/ippanel/send/jobs/sub-categories?main_category_id=${lookupSel.jobMain}`);
                    }}>{t("ippanel.load")} — {t("ippanel.jobSubCategories")}</button>
                </div>
                <ErrorLine error={lookupError} />
                <ResultBox title={t("ippanel.result")} data={lookupResult} />
                {(lookups.v2Provinces.length > 0 || lookups.jobCategories.length > 0 || lookups.jobSubs.length > 0) && (
                    <ResultBox title={t("ippanel.lookups")} data={{v2Provinces: lookups.v2Provinces, jobCategories: lookups.jobCategories, jobSubs: lookups.jobSubs}} />
                )}
            </div>
        </div>
    );
}

// --- Reports ------------------------------------------------------------

function ReportsSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [statusFilter, setStatusFilter] = useState("");
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [byId, setById] = useState("");
    const [byIdResult, setByIdResult] = useState(null);
    const [bulkId, setBulkId] = useState("");
    const [bulkStats, setBulkStats] = useState(null);
    const [recipients, setRecipients] = useState([]);
    const [recipientsTotal, setRecipientsTotal] = useState(0);
    const [recipientsPage, setRecipientsPage] = useState(1);
    const PER_PAGE = 10;

    const loadOutbox = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await post("/ippanel/reports/outbox", {page, limit: PER_PAGE, filters: statusFilter ? {status: statusFilter} : null});
            const list = asList(data);
            setRows(list);
            setTotal(asTotal(data, list));
        } catch (err) {
            setError(err.message || t("common.error"));
            toast.error(err.message || t("common.error"));
        } finally {
            setLoading(false);
        }
    }, [page, statusFilter, t, toast]);

    useEffect(() => { loadOutbox(); }, [loadOutbox]);

    const handleById = async () => {
        setByIdResult(null);
        try {
            const data = await get(`/ippanel/reports/outbox/by-id?messages_outbox_id=${byId}`);
            setByIdResult(data);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleBulkStats = async () => {
        setBulkStats(null);
        try {
            const data = await get(`/ippanel/reports/bulk-stats?bulk_id=${encodeURIComponent(bulkId)}`);
            setBulkStats(data);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const loadRecipients = async (p) => {
        try {
            const data = await get(`/ippanel/reports/recipients?bulk_id=${encodeURIComponent(bulkId)}&page=${p}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setRecipients(list);
            setRecipientsTotal(asTotal(data, list));
            setRecipientsPage(p);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3><FileText size={18} />{t("ippanel.outbox")}</h3>
                <div className="toolbar">
                    <div className="filter-container">
                        <label>{t("ippanel.status")}:</label>
                        <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
                            <option value="">{t("common.all")}</option>
                            {["sent", "delivered", "cancelled"].map((s) => (
                                <option key={s} value={s}>{s}</option>
                            ))}
                        </select>
                    </div>
                    <button type="button" className="btn-ghost" onClick={loadOutbox}>{t("ippanel.refresh")}</button>
                </div>
                <ErrorLine error={error} />
                {loading ? (
                    <TableSkeleton rows={5} />
                ) : rows.length === 0 ? (
                    <EmptyState title={t("ippanel.noData")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("ippanel.outboxId")}</th>
                                    <th>{t("ippanel.bulkId")}</th>
                                    <th>{t("ippanel.from")}</th>
                                    <th>{t("ippanel.message")}</th>
                                    <th>{t("ippanel.status")}</th>
                                    <th>{t("ippanel.createdAt")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((r) => (
                                    <tr key={r.id}>
                                        <td>{r.id}</td>
                                        <td>{r.bulk_id}</td>
                                        <td dir="ltr">{r.from_number || "—"}</td>
                                        <td>{r.message}</td>
                                        <td><span className="badge">{r.status}</span></td>
                                        <td>{r.created_at ? formatDateTimeInSystem(r.created_at, calendarSystem, lang) : "—"}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.byId")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.outboxId")}>
                        <input type="number" value={byId} onChange={(e) => setById(e.target.value)} placeholder="101" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleById} disabled={!byId}>{t("ippanel.view")}</button>
                </div>
                <ResultBox title={t("ippanel.result")} data={byIdResult} />
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.bulkStats")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.bulkId")}>
                        <input type="text" value={bulkId} onChange={(e) => setBulkId(e.target.value)} placeholder="demo-bulk-1" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleBulkStats} disabled={!bulkId}>{t("ippanel.bulkStats")}</button>
                    <button type="button" className="btn-ghost" onClick={() => loadRecipients(1)} disabled={!bulkId}>{t("ippanel.recipientsStatus")}</button>
                </div>
                <ResultBox title={t("ippanel.bulkStats")} data={bulkStats} />
                {recipients.length > 0 && (
                    <>
                        <div className="table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>{t("ippanel.to")}</th>
                                        <th>{t("ippanel.status")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {recipients.map((r) => (
                                        <tr key={r.id || r.number}>
                                            <td dir="ltr">{r.number}</td>
                                            <td><span className="badge">{r.status}</span></td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <Pager page={recipientsPage} total={recipientsTotal} perPage={PER_PAGE} onPage={loadRecipients} />
                    </>
                )}
            </div>
        </div>
    );
}

// --- Inbox --------------------------------------------------------------

function InboxSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [fromId, setFromId] = useState("");
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const PER_PAGE = 10;

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await post("/ippanel/inbox", {page, per_page: PER_PAGE, from_id: fromId ? Number(fromId) : null});
            const list = asList(data);
            setRows(list);
            setTotal(asTotal(data, list));
        } catch (err) {
            setError(err.message || t("common.error"));
            toast.error(err.message || t("common.error"));
        } finally {
            setLoading(false);
        }
    }, [page, fromId, t, toast]);

    useEffect(() => { load(); }, [load]);

    return (
        <div className="glass-card settings-section">
            <h3><Inbox size={18} />{t("ippanel.section.inbox")}</h3>
            <div className="toolbar">
                <div className="filter-container">
                    <label>{t("ippanel.outboxId")} &gt;:</label>
                    <input type="number" value={fromId} onChange={(e) => { setFromId(e.target.value); setPage(1); }} placeholder="0" />
                </div>
                <button type="button" className="btn-ghost" onClick={load}>{t("ippanel.refresh")}</button>
            </div>
            <ErrorLine error={error} />
            {loading ? (
                <TableSkeleton rows={5} />
            ) : rows.length === 0 ? (
                <EmptyState title={t("ippanel.noData")} />
            ) : (
                <div className="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>{t("ippanel.from")}</th>
                                <th>{t("ippanel.to")}</th>
                                <th>{t("ippanel.message")}</th>
                                <th>{t("ippanel.receivedAt")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((m) => (
                                <tr key={m.id}>
                                    <td dir="ltr">{m.from_number}</td>
                                    <td dir="ltr">{m.to_number}</td>
                                    <td>{m.message}</td>
                                    <td>{m.received_at ? formatDateTimeInSystem(m.received_at, calendarSystem, lang) : "—"}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
        </div>
    );
}

// --- Patterns -----------------------------------------------------------

// Pattern view popup: a categorized detail view, NOT a raw API dump.
// Every row renders only when its data exists — never invented. The
// old popup showed ResultBox (JSON.stringify) of the raw Edge object,
// which no admin can read.
function PatternDetails({pattern, t, lang, calendarSystem}) {
    const p = pattern || {};
    const st = patternStatusInfo(p, t);
    const vars = patternVariables(p);
    const msg = patternMessage(p);
    const msgVars = patternMessageVars(msg);
    const isShare = patternIsShare(p);
    const createdAt = patternCreatedAt(p);
    return (
        <div className="ippanel-pattern-details">
            <div className="ippanel-ticket-side">
                <div className="ippanel-ticket-side-title">
                    <span className="ippanel-ticket-side-label">{t("ippanel.patternTitle")}</span>
                    <span className="ippanel-ticket-side-value">{patternTitle(p) || "—"}</span>
                </div>
                <div className="ippanel-ticket-side-grid">
                    <div className="ippanel-ticket-side-cell">
                        <span className="ippanel-ticket-side-label">{t("ippanel.patternCode")}</span>
                        <span className="ippanel-ticket-side-value" dir="ltr">{patternCode(p) || "—"}</span>
                    </div>
                    <div className="ippanel-ticket-side-cell">
                        <span className="ippanel-ticket-side-label">{t("ippanel.state")}</span>
                        <span className={`badge ${st.tone}`}>{st.label}</span>
                    </div>
                    <div className="ippanel-ticket-side-cell">
                        <span className="ippanel-ticket-side-label">{t("ippanel.type")}</span>
                        <span className="ippanel-ticket-side-value">{patternTypeLabel(p, t)}</span>
                    </div>
                    {isShare != null && (
                        <div className="ippanel-ticket-side-cell">
                            <span className="ippanel-ticket-side-label">{t("ippanel.isShare")}</span>
                            <span className="ippanel-ticket-side-value">{isShare ? t("common.yes") : t("common.no")}</span>
                        </div>
                    )}
                    {createdAt && (
                        <div className="ippanel-ticket-side-cell">
                            <span className="ippanel-ticket-side-label">{t("ippanel.patternCreatedAt")}</span>
                            <span className="ippanel-ticket-side-value">{formatDateTimeInSystem(createdAt, calendarSystem, lang)}</span>
                        </div>
                    )}
                    {p.updated_at && (
                        <div className="ippanel-ticket-side-cell">
                            <span className="ippanel-ticket-side-label">{t("ippanel.patternUpdatedAt")}</span>
                            <span className="ippanel-ticket-side-value">{formatDateTimeInSystem(p.updated_at, calendarSystem, lang)}</span>
                        </div>
                    )}
                    {p.website && (
                        <div className="ippanel-ticket-side-cell">
                            <span className="ippanel-ticket-side-label">{t("ippanel.website")}</span>
                            <span className="ippanel-ticket-side-value" dir="ltr">{p.website}</span>
                        </div>
                    )}
                </div>
            </div>
            <div className="ippanel-pattern-body">
                {patternDescription(p) && (
                    <div className="ippanel-pattern-block">
                        <span className="ippanel-ticket-side-label">{t("ippanel.patternDescription")}</span>
                        <div className="ippanel-pattern-text">{patternDescription(p)}</div>
                    </div>
                )}
                {msg && (
                    <div className="ippanel-pattern-block">
                        <span className="ippanel-ticket-side-label">{t("ippanel.patternMessage")}</span>
                        <div className="ippanel-pattern-message" dir="auto">{msg}</div>
                        {msgVars.length > 0 && (
                            <div className="ippanel-pattern-chips">
                                {msgVars.map((v) => (
                                    <span key={v} className="ippanel-pattern-chip" dir="ltr">%{v}%</span>
                                ))}
                            </div>
                        )}
                    </div>
                )}
                {vars.length > 0 && (
                    <div className="ippanel-pattern-block">
                        <span className="ippanel-ticket-side-label">{t("ippanel.patternVariables")}</span>
                        <div className="ippanel-pattern-chips">
                            {vars.map((v) => (
                                <span key={v.name} className="ippanel-pattern-chip" dir="ltr">
                                    {v.name}{v.type ? ` · ${v.type}` : ""}{v.len ? ` · ${v.len}` : ""}
                                </span>
                            ))}
                        </div>
                    </div>
                )}
                {p.admin_comment && (
                    <div className="ippanel-pattern-block">
                        <span className="ippanel-ticket-side-label">{t("ippanel.patternAdminComment")}</span>
                        <div className="ippanel-pattern-text">{p.admin_comment}</div>
                    </div>
                )}
                {p.reject_text && (
                    <div className="ippanel-pattern-block ippanel-pattern-reject">
                        <span className="ippanel-ticket-side-label">{t("ippanel.patternRejectReason")}</span>
                        <div className="ippanel-pattern-text">{p.reject_text}</div>
                    </div>
                )}
            </div>
        </div>
    );
}

function PatternsSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [createForm, setCreateForm] = useState({description: "", message: "", variable: "", title: "", website: "", is_share: false});
    const [editing, setEditing] = useState(null);
    const [viewing, setViewing] = useState(null);
    const [deleting, setDeleting] = useState(null);
    const PER_PAGE = 10;

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await get(`/ippanel/patterns?page=${page}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setRows(list);
            setTotal(asTotal(data, list));
        } catch (err) {
            setError(err.message || t("common.error"));
            toast.error(err.message || t("common.error"));
        } finally {
            setLoading(false);
        }
    }, [page, t, toast]);

    useEffect(() => { load(); }, [load]);

    const handleCreate = async () => {
        try {
            // Edge create/update take variable as [{name, type}] objects
            // (docs/pattern/create-pattern.md) — plain strings 422.
            await post("/ippanel/patterns", {...createForm, variable: splitList(createForm.variable).map((name) => ({name, type: "string"}))});
            setCreateForm({description: "", message: "", variable: "", title: "", website: "", is_share: false});
            toast.success(t("ippanel.patternCreated"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleUpdate = async () => {
        try {
            const payload = {...editing, variable: (Array.isArray(editing.variable) ? editing.variable : splitList(editing.variable || "")).map((v) => (typeof v === "string" ? {name: v, type: "string"} : v))};
            await put(`/ippanel/patterns/${patternCode(editing)}`, payload);
            setEditing(null);
            toast.success(t("ippanel.patternUpdated"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleDelete = async () => {
        try {
            await del(`/ippanel/patterns/${patternCode(deleting)}`);
            setDeleting(null);
            toast.success(t("ippanel.patternDeleted"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3><BookOpen size={18} />{t("ippanel.patternsTitle")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.patternTitle")}>
                        <input type="text" value={createForm.title} onChange={(e) => setCreateForm((p) => ({...p, title: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.patternDescription")}>
                        <input type="text" value={createForm.description} onChange={(e) => setCreateForm((p) => ({...p, description: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.patternMessage")}>
                        <textarea rows={2} value={createForm.message} onChange={(e) => setCreateForm((p) => ({...p, message: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.patternVariables")} hint={t("ippanel.patternVariablesHint")}>
                        <input type="text" value={createForm.variable} onChange={(e) => setCreateForm((p) => ({...p, variable: e.target.value}))} placeholder="license_key, product_name" />
                    </Field>
                    <Field label={t("ippanel.website")}>
                        <input type="text" value={createForm.website} onChange={(e) => setCreateForm((p) => ({...p, website: e.target.value}))} />
                    </Field>
                    <label className="settings-field">
                        <span className="ippanel-check"><input type="checkbox" checked={createForm.is_share} onChange={(e) => setCreateForm((p) => ({...p, is_share: e.target.checked}))} /> {t("ippanel.isShare")}</span>
                    </label>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleCreate} disabled={!createForm.description || !createForm.message}>{t("ippanel.createPattern")}</button>
                    <button type="button" className="btn-ghost" onClick={load}>{t("ippanel.refresh")}</button>
                </div>
                <ErrorLine error={error} />
                {loading ? (
                    <TableSkeleton rows={5} />
                ) : rows.length === 0 ? (
                    <EmptyState title={t("ippanel.noData")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("ippanel.patternCode")}</th>
                                    <th>{t("ippanel.patternTitle")}</th>
                                    <th>{t("ippanel.state")}</th>
                                    <th>{t("ippanel.type")}</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((p) => {
                                    const st = patternStatusInfo(p, t);
                                    return (
                                    <tr key={patternCode(p)}>
                                        <td dir="ltr">{patternCode(p)}</td>
                                        <td>{patternTitle(p) || "—"}</td>
                                        <td><span className={`badge ${st.tone}`}>{st.label}</span></td>
                                        <td>{patternTypeLabel(p, t)}</td>
                                        <td className="ippanel-row-actions">
                                            <button type="button" className="btn-ghost" onClick={() => setViewing(p)}>{t("ippanel.view")}</button>
                                            <button type="button" className="btn-ghost" onClick={() => setEditing({code: patternCode(p), title: patternTitle(p), description: patternDescription(p), message: patternMessage(p), variable: patternVariables(p).map((v) => v.name).join(", "), website: p.website || "", is_share: patternIsShare(p) === true})}>{t("ippanel.edit")}</button>
                                            <button type="button" className="btn-ghost" onClick={() => setDeleting(p)}>{t("ippanel.delete")}</button>
                                        </td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
            </div>

            {viewing && (
                <Modal open={!!viewing} title={patternCode(viewing)} onClose={() => setViewing(null)} wide>
                    <PatternDetails pattern={viewing} t={t} lang={lang} calendarSystem={calendarSystem} />
                </Modal>
            )}
            {editing && (
                <Modal open={!!editing} title={`${t("ippanel.editPattern")} — ${editing.code}`} onClose={() => setEditing(null)}>
                    <div className="ippanel-form-grid">
                        <Field label={t("ippanel.patternTitle")}>
                            <input type="text" value={editing.title || ""} onChange={(e) => setEditing((p) => ({...p, title: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.patternDescription")}>
                            <input type="text" value={editing.description || ""} onChange={(e) => setEditing((p) => ({...p, description: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.patternMessage")}>
                            <textarea rows={3} value={editing.message || ""} onChange={(e) => setEditing((p) => ({...p, message: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.patternVariables")} hint={t("ippanel.patternVariablesHint")}>
                            <input type="text" value={editing.variable || ""} onChange={(e) => setEditing((p) => ({...p, variable: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.website")}>
                            <input type="text" value={editing.website || ""} onChange={(e) => setEditing((p) => ({...p, website: e.target.value}))} />
                        </Field>
                    </div>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setEditing(null)}>{t("common.cancel")}</button>
                        <button onClick={handleUpdate}>{t("ippanel.save")}</button>
                    </div>
                </Modal>
            )}
            <ConfirmModal
                open={!!deleting}
                title={t("ippanel.delete")}
                message={deleting ? `${patternCode(deleting)} — ${patternTitle(deleting) || patternDescription(deleting)}` : ""}
                onConfirm={handleDelete}
                onCancel={() => setDeleting(null)}
            />
        </div>
    );
}

// --- Phonebook ----------------------------------------------------------

function PhonebookSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [sub, setSub] = useState("lists");
    const [books, setBooks] = useState([]);
    const [booksTotal, setBooksTotal] = useState(0);
    const [booksPage, setBooksPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [newTitle, setNewTitle] = useState("");
    const [renaming, setRenaming] = useState(null);
    const [deletingBook, setDeletingBook] = useState(null);
    const [selectedBook, setSelectedBook] = useState("");
    const [contacts, setContacts] = useState([]);
    const [contactsTotal, setContactsTotal] = useState(0);
    const [contactsPage, setContactsPage] = useState(1);
    const [contactForm, setContactForm] = useState({number: "", name: "", email: "", pre: "98"});
    const [editingContact, setEditingContact] = useState(null);
    const [deletingContact, setDeletingContact] = useState(null);
    const [importFile, setImportFile] = useState(null);
    const [sample, setSample] = useState(null);
    const [options, setOptions] = useState([]);
    const [optionsTotal, setOptionsTotal] = useState(0);
    const [optionsPage, setOptionsPage] = useState(1);
    const [optionForm, setOptionForm] = useState({type: "", title: ""});
    const [editingOption, setEditingOption] = useState(null);
    const [deletingOption, setDeletingOption] = useState(null);
    const PER_PAGE = 10;

    const loadBooks = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await get(`/ippanel/phonebooks?page=${booksPage}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setBooks(list);
            setBooksTotal(asTotal(data, list));
            if (list.length > 0 && !selectedBook) setSelectedBook(String(list[0].id));
        } catch (err) {
            setError(err.message || t("common.error"));
            toast.error(err.message || t("common.error"));
        } finally {
            setLoading(false);
        }
    }, [booksPage, selectedBook, t, toast]);

    useEffect(() => { loadBooks(); }, [loadBooks]);

    const loadContacts = useCallback(async () => {
        if (!selectedBook) return;
        try {
            const data = await get(`/ippanel/phonebooks/numbers?phonebook_id=${selectedBook}&page=${contactsPage}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setContacts(list);
            setContactsTotal(asTotal(data, list));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    }, [selectedBook, contactsPage, t, toast]);

    useEffect(() => { loadContacts(); }, [loadContacts]);

    const loadOptions = useCallback(async () => {
        try {
            const data = await get(`/ippanel/phonebooks/options?page=${optionsPage}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setOptions(list);
            setOptionsTotal(asTotal(data, list));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    }, [optionsPage, t, toast]);

    useEffect(() => { if (sub === "options") loadOptions(); }, [sub, loadOptions]);

    const handleCreateBook = async () => {
        try {
            await post("/ippanel/phonebooks", {title: newTitle});
            setNewTitle("");
            toast.success(t("ippanel.listCreated"));
            loadBooks();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleRenameBook = async () => {
        try {
            await put(`/ippanel/phonebooks/${renaming.id}`, {title: renaming.title});
            setRenaming(null);
            toast.success(t("ippanel.listUpdated"));
            loadBooks();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleDeleteBook = async () => {
        try {
            await post("/ippanel/phonebooks/delete-list", {listPhonebooks: [deletingBook.id]});
            setDeletingBook(null);
            toast.success(t("ippanel.listDeleted"));
            loadBooks();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleAddContact = async () => {
        try {
            await post("/ippanel/phonebooks/numbers/add-list", {list: [{...contactForm, phonebook_id: Number(selectedBook)}]});
            setContactForm({number: "", name: "", email: "", pre: "98"});
            toast.success(t("ippanel.contactAdded"));
            loadContacts();
            loadBooks();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleUpdateContact = async () => {
        try {
            await put(`/ippanel/phonebooks/numbers/${editingContact.id}`, {...editingContact, phonebook_id: Number(editingContact.phonebook_id)});
            setEditingContact(null);
            toast.success(t("ippanel.contactUpdated"));
            loadContacts();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleDeleteContact = async () => {
        try {
            await post("/ippanel/phonebooks/numbers/delete-list", {listNumbers: [deletingContact.id]});
            setDeletingContact(null);
            toast.success(t("ippanel.contactDeleted"));
            loadContacts();
            loadBooks();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleExport = async () => {
        try {
            const data = await get(`/ippanel/phonebooks/${selectedBook}/export`);
            const list = asList(data);
            const csv = ["number,name,email", ...list.map((c) => [c.number, c.name || "", c.email || ""].join(","))].join("\n");
            const blob = new Blob([csv], {type: "text/csv"});
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `phonebook-${selectedBook}.csv`;
            a.click();
            URL.revokeObjectURL(url);
            toast.success(t("ippanel.exported"));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleImport = async () => {
        if (!importFile) return;
        try {
            let data;
            if (DEMO_MODE) {
                data = await post(`/ippanel/phonebooks/${selectedBook}/import`, {file_names: [importFile.name]});
            } else {
                const fd = new FormData();
                fd.append("file", importFile);
                data = await postForm(`/ippanel/phonebooks/${selectedBook}/import`, fd);
            }
            toast.success(t("ippanel.imported"));
            setImportFile(null);
            loadContacts();
            loadBooks();
            return data;
        } catch (err) {
            toast.error(err.message || t("common.error"));
            return null;
        }
    };

    const handleCreateOption = async () => {
        try {
            await post("/ippanel/phonebooks/options", optionForm);
            setOptionForm({type: "", title: ""});
            toast.success(t("ippanel.optionCreated"));
            loadOptions();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleUpdateOption = async () => {
        try {
            await put(`/ippanel/phonebooks/options/${editingOption.id}`, {title: editingOption.title});
            setEditingOption(null);
            toast.success(t("ippanel.optionUpdated"));
            loadOptions();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleDeleteOption = async () => {
        try {
            await post("/ippanel/phonebooks/options/delete-list", {listOptions: [deletingOption.id]});
            setDeletingOption(null);
            toast.success(t("ippanel.optionDeleted"));
            loadOptions();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3><BookOpen size={18} />{t("ippanel.section.phonebook")}</h3>
                <div className="ippanel-subtabs" role="tablist">
                    {["lists", "contacts", "options"].map((s) => (
                        <button key={s} type="button" role="tab" aria-selected={sub === s} className={`btn-ghost${sub === s ? " active" : ""}`} onClick={() => setSub(s)}>
                            {t(`ippanel.phonebook${s === "lists" ? "Lists" : s === "contacts" ? "Contacts" : "Options"}`)}
                        </button>
                    ))}
                </div>
                <ErrorLine error={error} />
                {sub === "lists" && (
                    <>
                        <div className="ippanel-form-grid">
                            <Field label={t("ippanel.listTitle")}>
                                <input type="text" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
                            </Field>
                        </div>
                        <div className="row-actions">
                            <button type="button" onClick={handleCreateBook} disabled={!newTitle.trim()}>{t("ippanel.createList")}</button>
                        </div>
                        {loading ? (
                            <TableSkeleton rows={3} />
                        ) : books.length === 0 ? (
                            <EmptyState title={t("ippanel.noData")} />
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>{t("ippanel.listTitle")}</th>
                                            <th>{t("ippanel.numbersCount")}</th>
                                            <th>{t("ippanel.createdAt")}</th>
                                            <th></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {books.map((b) => (
                                            <tr key={b.id}>
                                                <td>{b.title}</td>
                                                <td>{b.numbers_count ?? "—"}</td>
                                                <td>{b.created_at ? formatDateTimeInSystem(b.created_at, calendarSystem, lang) : "—"}</td>
                                                <td className="ippanel-row-actions">
                                                    <button type="button" className="btn-ghost" onClick={() => { setSelectedBook(String(b.id)); setSub("contacts"); }}>{t("ippanel.view")}</button>
                                                    <button type="button" className="btn-ghost" onClick={() => setRenaming({...b})}>{t("ippanel.edit")}</button>
                                                    <button type="button" className="btn-ghost" onClick={() => setDeletingBook(b)}>{t("ippanel.delete")}</button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <Pager page={booksPage} total={booksTotal} perPage={PER_PAGE} onPage={setBooksPage} />
                    </>
                )}
                {sub === "contacts" && (
                    <>
                        <div className="ippanel-form-grid">
                            <Field label={t("ippanel.phonebookId")}>
                                <select value={selectedBook} onChange={(e) => { setSelectedBook(e.target.value); setContactsPage(1); }}>
                                    <option value="">—</option>
                                    {books.map((b) => (
                                        <option key={b.id} value={b.id}>{b.title}</option>
                                    ))}
                                </select>
                            </Field>
                            <Field label={t("ippanel.number")}>
                                <input type="text" value={contactForm.number} onChange={(e) => setContactForm((p) => ({...p, number: e.target.value}))} placeholder="+989121234567" />
                            </Field>
                            <Field label={t("ippanel.contactName")}>
                                <input type="text" value={contactForm.name} onChange={(e) => setContactForm((p) => ({...p, name: e.target.value}))} />
                            </Field>
                            <Field label={t("ippanel.contactEmail")}>
                                <input type="email" value={contactForm.email} onChange={(e) => setContactForm((p) => ({...p, email: e.target.value}))} />
                            </Field>
                        </div>
                        <div className="row-actions">
                            <button type="button" onClick={handleAddContact} disabled={!selectedBook || !contactForm.number}>{t("ippanel.addContact")}</button>
                            <button type="button" className="btn-ghost" onClick={handleExport} disabled={!selectedBook}>{t("ippanel.export")}</button>
                            <button type="button" className="btn-ghost" onClick={async () => {
                                const data = await get(`/ippanel/phonebooks/${selectedBook}/import/sample`);
                                setSample(data);
                            }} disabled={!selectedBook}>{t("ippanel.importSample")}</button>
                        </div>
                        <div className="ippanel-form-grid">
                            <Field label={t("ippanel.import")}>
                                <input type="file" accept=".csv,.xlsx,.xls,.txt" onChange={(e) => setImportFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
                            </Field>
                        </div>
                        <div className="row-actions">
                            <button type="button" className="btn-ghost" onClick={handleImport} disabled={!selectedBook || !importFile}>{t("ippanel.import")}</button>
                        </div>
                        <ResultBox title={t("ippanel.importSample")} data={sample} />
                        {contacts.length === 0 ? (
                            <EmptyState title={t("ippanel.noData")} />
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>{t("ippanel.number")}</th>
                                            <th>{t("ippanel.contactName")}</th>
                                            <th>{t("ippanel.contactEmail")}</th>
                                            <th></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {contacts.map((c) => (
                                            <tr key={c.id}>
                                                <td dir="ltr">{c.number}</td>
                                                <td>{c.name || "—"}</td>
                                                <td dir="ltr">{c.email || "—"}</td>
                                                <td className="ippanel-row-actions">
                                                    <button type="button" className="btn-ghost" onClick={() => setEditingContact({...c})}>{t("ippanel.edit")}</button>
                                                    <button type="button" className="btn-ghost" onClick={() => setDeletingContact(c)}>{t("ippanel.delete")}</button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <Pager page={contactsPage} total={contactsTotal} perPage={PER_PAGE} onPage={setContactsPage} />
                    </>
                )}
                {sub === "options" && (
                    <>
                        <div className="ippanel-form-grid">
                            <Field label={t("ippanel.optionType")}>
                                <input type="text" value={optionForm.type} onChange={(e) => setOptionForm((p) => ({...p, type: e.target.value}))} placeholder="city" />
                            </Field>
                            <Field label={t("ippanel.optionTitle")}>
                                <input type="text" value={optionForm.title} onChange={(e) => setOptionForm((p) => ({...p, title: e.target.value}))} />
                            </Field>
                        </div>
                        <div className="row-actions">
                            <button type="button" onClick={handleCreateOption} disabled={!optionForm.type || !optionForm.title}>{t("ippanel.createOption")}</button>
                        </div>
                        {options.length === 0 ? (
                            <EmptyState title={t("ippanel.noData")} />
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>{t("ippanel.optionType")}</th>
                                            <th>{t("ippanel.optionTitle")}</th>
                                            <th></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {options.map((o) => (
                                            <tr key={o.id}>
                                                <td>{o.type}</td>
                                                <td>{o.title}</td>
                                                <td className="ippanel-row-actions">
                                                    <button type="button" className="btn-ghost" onClick={() => setEditingOption({...o})}>{t("ippanel.edit")}</button>
                                                    <button type="button" className="btn-ghost" onClick={() => setDeletingOption(o)}>{t("ippanel.delete")}</button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <Pager page={optionsPage} total={optionsTotal} perPage={PER_PAGE} onPage={setOptionsPage} />
                    </>
                )}
            </div>

            {renaming && (
                <Modal open={!!renaming} title={t("ippanel.edit")} onClose={() => setRenaming(null)}>
                    <Field label={t("ippanel.listTitle")}>
                        <input type="text" value={renaming.title} onChange={(e) => setRenaming((p) => ({...p, title: e.target.value}))} />
                    </Field>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setRenaming(null)}>{t("common.cancel")}</button>
                        <button onClick={handleRenameBook}>{t("ippanel.save")}</button>
                    </div>
                </Modal>
            )}
            <ConfirmModal open={!!deletingBook} title={t("ippanel.delete")} message={deletingBook ? deletingBook.title : ""} onConfirm={handleDeleteBook} onCancel={() => setDeletingBook(null)} />
            {editingContact && (
                <Modal open={!!editingContact} title={t("ippanel.edit")} onClose={() => setEditingContact(null)}>
                    <div className="ippanel-form-grid">
                        <Field label={t("ippanel.number")}>
                            <input type="text" value={editingContact.number} onChange={(e) => setEditingContact((p) => ({...p, number: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.contactName")}>
                            <input type="text" value={editingContact.name || ""} onChange={(e) => setEditingContact((p) => ({...p, name: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.contactEmail")}>
                            <input type="email" value={editingContact.email || ""} onChange={(e) => setEditingContact((p) => ({...p, email: e.target.value}))} />
                        </Field>
                    </div>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setEditingContact(null)}>{t("common.cancel")}</button>
                        <button onClick={handleUpdateContact}>{t("ippanel.save")}</button>
                    </div>
                </Modal>
            )}
            <ConfirmModal open={!!deletingContact} title={t("ippanel.delete")} message={deletingContact ? deletingContact.number : ""} onConfirm={handleDeleteContact} onCancel={() => setDeletingContact(null)} />
            {editingOption && (
                <Modal open={!!editingOption} title={t("ippanel.edit")} onClose={() => setEditingOption(null)}>
                    <Field label={t("ippanel.optionTitle")}>
                        <input type="text" value={editingOption.title} onChange={(e) => setEditingOption((p) => ({...p, title: e.target.value}))} />
                    </Field>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setEditingOption(null)}>{t("common.cancel")}</button>
                        <button onClick={handleUpdateOption}>{t("ippanel.save")}</button>
                    </div>
                </Modal>
            )}
            <ConfirmModal open={!!deletingOption} title={t("ippanel.delete")} message={deletingOption ? deletingOption.title : ""} onConfirm={handleDeleteOption} onCancel={() => setDeletingOption(null)} />
        </div>
    );
}

// --- Numbers ------------------------------------------------------------

function NumbersSection() {
    const {t} = useLanguage();
    const {toast} = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [assignForm, setAssignForm] = useState({number: "", target_user: "", target_user_id: "", send: true, gets: true});
    const [unassignNumber, setUnassignNumber] = useState("");
    const PER_PAGE = 10;

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await get(`/ippanel/numbers?page=${page}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setRows(list);
            setTotal(asTotal(data, list));
        } catch (err) {
            setError(err.message || t("common.error"));
            toast.error(err.message || t("common.error"));
        } finally {
            setLoading(false);
        }
    }, [page, t, toast]);

    useEffect(() => { load(); }, [load]);

    const handleAssign = async () => {
        try {
            const payload = {number: assignForm.number || undefined, target_user: assignForm.target_user || undefined, target_user_id: assignForm.target_user_id ? Number(assignForm.target_user_id) : undefined, send: assignForm.send, gets: assignForm.gets};
            await post("/ippanel/numbers/assign", payload);
            toast.success(t("ippanel.assigned"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleUnassign = async () => {
        try {
            await post("/ippanel/numbers/unassign", {number: unassignNumber});
            toast.success(t("ippanel.unassigned"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3><Hash size={18} />{t("ippanel.section.numbers")}</h3>
                <ErrorLine error={error} />
                {loading ? (
                    <TableSkeleton rows={3} />
                ) : rows.length === 0 ? (
                    <EmptyState title={t("ippanel.noData")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("ippanel.number")}</th>
                                    <th>{t("ippanel.assignedTo")}</th>
                                    <th>{t("ippanel.sendAccess")}</th>
                                    <th>{t("ippanel.getsAccess")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((n) => {
                                    const send = numberAccessInfo(n.send ?? n.send_access, t);
                                    const gets = numberAccessInfo(n.gets ?? n.gets_access, t);
                                    return (
                                        <tr key={n.id || n.number}>
                                            <td dir="ltr">{n.number}</td>
                                            <td>{numberAssignee(n) || t("ippanel.numberAccessUnknown")}</td>
                                            <td><span className={`badge ${send.tone}`.trim()}>{send.label}</span></td>
                                            <td><span className={`badge ${gets.tone}`.trim()}>{gets.label}</span></td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
                <div className="row-actions">
                    <button type="button" className="btn-ghost" onClick={load}>{t("ippanel.refresh")}</button>
                </div>
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.assign")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.number")}>
                        <input type="text" value={assignForm.number} onChange={(e) => setAssignForm((p) => ({...p, number: e.target.value}))} placeholder="+9810001234" />
                    </Field>
                    <Field label={t("ippanel.targetUser")}>
                        <input type="text" value={assignForm.target_user} onChange={(e) => setAssignForm((p) => ({...p, target_user: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.targetUserId")}>
                        <input type="number" value={assignForm.target_user_id} onChange={(e) => setAssignForm((p) => ({...p, target_user_id: e.target.value}))} />
                    </Field>
                    <label className="settings-field">
                        <span className="ippanel-check"><input type="checkbox" checked={assignForm.send} onChange={(e) => setAssignForm((p) => ({...p, send: e.target.checked}))} /> {t("ippanel.sendAccess")}</span>
                    </label>
                    <label className="settings-field">
                        <span className="ippanel-check"><input type="checkbox" checked={assignForm.gets} onChange={(e) => setAssignForm((p) => ({...p, gets: e.target.checked}))} /> {t("ippanel.getsAccess")}</span>
                    </label>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleAssign} disabled={!assignForm.number}>{t("ippanel.assign")}</button>
                </div>
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.unassign")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.number")}>
                        <input type="text" value={unassignNumber} onChange={(e) => setUnassignNumber(e.target.value)} placeholder="+9810001234" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleUnassign} disabled={!unassignNumber}>{t("ippanel.unassign")}</button>
                </div>
            </div>
        </div>
    );
}

// --- Users --------------------------------------------------------------

function UsersSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [createForm, setCreateForm] = useState({user_name: "", password: "", national_code: "", mobile_number: "", birth_date: "", acl_id: "", name_family: "", email: "", company: ""});
    const [createOpen, setCreateOpen] = useState(false);
    const [editing, setEditing] = useState(null);
    const [showId, setShowId] = useState("");
    const [showResult, setShowResult] = useState(null);
    const [checkName, setCheckName] = useState("");
    const [checkResult, setCheckResult] = useState(null);
    const [treeResult, setTreeResult] = useState(null);
    const PER_PAGE = 10;

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await get(`/ippanel/users?page=${page}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setRows(list);
            setTotal(asTotal(data, list));
        } catch (err) {
            setError(err.message || t("common.error"));
            toast.error(err.message || t("common.error"));
        } finally {
            setLoading(false);
        }
    }, [page, t, toast]);

    useEffect(() => { load(); }, [load]);

    const handleCreate = async () => {
        try {
            await post("/ippanel/users", {...createForm, acl_id: Number(createForm.acl_id)});
            setCreateForm({user_name: "", password: "", national_code: "", mobile_number: "", birth_date: "", acl_id: "", name_family: "", email: "", company: ""});
            setCreateOpen(false);
            toast.success(t("ippanel.userCreated"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleUpdate = async () => {
        try {
            await put("/ippanel/users", {...editing});
            setEditing(null);
            toast.success(t("ippanel.userUpdated"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3><Users size={18} />{t("ippanel.section.users")}</h3>
                <div className="row-actions">
                    <button type="button" onClick={() => setCreateOpen(true)}>{t("ippanel.createUser")}</button>
                    <button type="button" className="btn-ghost" onClick={load}>{t("ippanel.refresh")}</button>
                </div>
                <ErrorLine error={error} />
                {loading ? (
                    <TableSkeleton rows={3} />
                ) : rows.length === 0 ? (
                    <EmptyState title={t("ippanel.noData")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("ippanel.userName")}</th>
                                    <th>{t("ippanel.nameFamily")}</th>
                                    <th>{t("ippanel.mobileNumber")}</th>
                                    <th>{t("ippanel.status")}</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((u) => (
                                    <tr key={u.id}>
                                        <td>{u.user_name}</td>
                                        <td>{u.name_family || "—"}</td>
                                        <td dir="ltr">{u.mobile_number}</td>
                                        <td><span className="badge">{u.status}</span></td>
                                        <td className="ippanel-row-actions">
                                            <button type="button" className="btn-ghost" onClick={() => setEditing({...u})}>{t("ippanel.edit")}</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.showUser")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.userId")}>
                        <input type="number" value={showId} onChange={(e) => setShowId(e.target.value)} placeholder="1" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={async () => {
                        setShowResult(null);
                        try {
                            setShowResult(await get(`/ippanel/users/show?user_id=${showId}`));
                        } catch (err) { toast.error(err.message || t("common.error")); }
                    }} disabled={!showId}>{t("ippanel.view")}</button>
                    <button type="button" className="btn-ghost" onClick={async () => {
                        setTreeResult(null);
                        try {
                            setTreeResult(await get(`/ippanel/users/parents-tree?user_id=${showId}`));
                        } catch (err) { toast.error(err.message || t("common.error")); }
                    }} disabled={!showId}>{t("ippanel.parentsTree")}</button>
                </div>
                <ResultBox title={t("ippanel.showUser")} data={showResult} />
                <ResultBox title={t("ippanel.parentsTree")} data={treeResult} />
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.checkExist")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.userName")}>
                        <input type="text" value={checkName} onChange={(e) => setCheckName(e.target.value)} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={async () => {
                        setCheckResult(null);
                        try {
                            setCheckResult(await post("/ippanel/users/check-exist", {user_name: checkName}));
                        } catch (err) { toast.error(err.message || t("common.error")); }
                    }} disabled={!checkName}>{t("ippanel.checkExist")}</button>
                </div>
                {checkResult && (
                    <p className="hint">{checkResult.exists ? t("ippanel.exists") : t("ippanel.notExists")}</p>
                )}
            </div>

            {editing && (
                <Modal open={!!editing} title={`${t("ippanel.edit")} — ${editing.user_name}`} onClose={() => setEditing(null)}>
                    <div className="ippanel-form-grid">
                        <Field label={t("ippanel.nameFamily")}>
                            <input type="text" value={editing.name_family || ""} onChange={(e) => setEditing((p) => ({...p, name_family: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.company")}>
                            <input type="text" value={editing.company || ""} onChange={(e) => setEditing((p) => ({...p, company: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.email")}>
                            <input type="email" value={editing.email || ""} onChange={(e) => setEditing((p) => ({...p, email: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.status")}>
                            <select value={editing.status || ""} onChange={(e) => setEditing((p) => ({...p, status: e.target.value}))}>
                                <option value="active">active</option>
                                <option value="inactive">inactive</option>
                            </select>
                        </Field>
                    </div>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setEditing(null)}>{t("common.cancel")}</button>
                        <button onClick={handleUpdate}>{t("ippanel.save")}</button>
                    </div>
                </Modal>
            )}

            {createOpen && (
                <Modal open={createOpen} title={t("ippanel.createUser")} onClose={() => setCreateOpen(false)}>
                    <div className="ippanel-form-grid">
                        <Field label={t("ippanel.userName")}>
                            <input type="text" value={createForm.user_name} onChange={(e) => setCreateForm((p) => ({...p, user_name: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.password")}>
                            <input type="password" autoComplete="new-password" value={createForm.password} onChange={(e) => setCreateForm((p) => ({...p, password: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.nationalCode")}>
                            <input type="text" value={createForm.national_code} onChange={(e) => setCreateForm((p) => ({...p, national_code: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.mobileNumber")}>
                            <input type="tel" value={createForm.mobile_number} onChange={(e) => setCreateForm((p) => ({...p, mobile_number: e.target.value}))} placeholder="+989121234567" />
                        </Field>
                        <Field label={t("ippanel.birthDate")}>
                            <DatePicker value={createForm.birth_date} onChange={(iso) => setCreateForm((p) => ({...p, birth_date: iso}))} lang={lang} testId="ippanel-birth-date" initialSystem={calendarSystem} ariaLabel={t("ippanel.birthDate")} />
                        </Field>
                        <Field label={t("ippanel.aclId")}>
                            <input type="number" value={createForm.acl_id} onChange={(e) => setCreateForm((p) => ({...p, acl_id: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.nameFamily")}>
                            <input type="text" value={createForm.name_family} onChange={(e) => setCreateForm((p) => ({...p, name_family: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.email")}>
                            <input type="email" value={createForm.email} onChange={(e) => setCreateForm((p) => ({...p, email: e.target.value}))} />
                        </Field>
                        <Field label={t("ippanel.company")}>
                            <input type="text" value={createForm.company} onChange={(e) => setCreateForm((p) => ({...p, company: e.target.value}))} />
                        </Field>
                    </div>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setCreateOpen(false)}>{t("common.cancel")}</button>
                        <button onClick={handleCreate} disabled={!createForm.user_name || !createForm.password || !createForm.national_code || !createForm.mobile_number || !createForm.birth_date || !createForm.acl_id}>{t("ippanel.createUser")}</button>
                    </div>
                </Modal>
            )}
        </div>
    );
}

// --- Documents (the former Account tab, documents only) ----------------

function DocumentsSection() {
    const {t} = useLanguage();
    const {toast} = useToast();
    const [documents, setDocuments] = useState([]);
    const [docId, setDocId] = useState("");
    const [docFile, setDocFile] = useState(null);
    const [viewing, setViewing] = useState(null);

    // Details popup data, derived from the viewed row (null when closed).
    const viewingStatus = viewing ? documentStatusInfo(viewing, t) : null;
    const viewingFiles = viewing ? documentFileUrls(viewing) : [];
    const viewingImages = viewingFiles.filter((f) => isImageUrl(f.url));
    const viewingOthers = viewingFiles.filter((f) => !isImageUrl(f.url));

    const loadDocuments = async () => {
        try {
            setDocuments(asList(await get("/ippanel/users/documents")));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { loadDocuments(); }, []);

    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3>{t("ippanel.documents")}</h3>
                <div className="row-actions">
                    <button type="button" className="btn-ghost" onClick={loadDocuments}>{t("ippanel.refresh")}</button>
                </div>
                {documents.length === 0 ? (
                    <EmptyState title={t("ippanel.noData")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("ippanel.patternTitle")}</th>
                                    <th>{t("ippanel.status")}</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {documents.map((d) => {
                                    const st = documentStatusInfo(d, t);
                                    return (
                                        <tr key={d.id}>
                                            <td>{d.title}</td>
                                            <td><span className={`badge ${st.tone}`.trim()}>{st.label}</span></td>
                                            <td className="ippanel-row-actions">
                                                <button type="button" className="btn-ghost" onClick={() => setViewing(d)}>{t("ippanel.viewDocument")}</button>
                                                <button type="button" className="btn-ghost" onClick={async () => {
                                                    try {
                                                        await post("/ippanel/users/documents/remove", {document_id: d.id});
                                                        toast.success(t("ippanel.documentRemoved"));
                                                        loadDocuments();
                                                    } catch (err) { toast.error(err.message || t("common.error")); }
                                                }}>{t("ippanel.delete")}</button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.uploadDocument")}>
                        <input type="number" value={docId} onChange={(e) => setDocId(e.target.value)} placeholder="1" />
                    </Field>
                    <Field label={t("ippanel.uploadFile")}>
                        <input type="file" onChange={(e) => setDocFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={async () => {
                        try {
                            if (DEMO_MODE) {
                                await post("/ippanel/users/documents/upload", {document_id: Number(docId), file_names: docFile ? [docFile.name] : []});
                            } else {
                                const fd = new FormData();
                                fd.append("document_id", docId);
                                if (docFile) fd.append("files", docFile);
                                await postForm("/ippanel/users/documents/upload", fd);
                            }
                            toast.success(t("ippanel.documentUploaded"));
                            setDocFile(null);
                            loadDocuments();
                        } catch (err) { toast.error(err.message || t("common.error")); }
                    }} disabled={!docId || !docFile}>{t("ippanel.uploadDocument")}</button>
                </div>
            </div>
            {viewing && (
                <Modal open={!!viewing} title={viewing.title} onClose={() => setViewing(null)}>
                    <div className="detail-row">
                        <strong>{t("ippanel.status")}</strong>
                        <span className={`badge ${viewingStatus.tone}`.trim()}>{viewingStatus.label}</span>
                    </div>
                    {viewing.description ? (
                        <div className="detail-row">
                            <strong>{t("ippanel.description")}</strong>
                            <span>{viewing.description}</span>
                        </div>
                    ) : null}
                    {viewingImages.map((f) => (
                        <figure className="ippanel-doc-image" key={f.url}>
                            <img src={f.url} alt={f.title || viewing.title} />
                            <figcaption>
                                <span>{f.title || viewing.title}</span>
                                <a className="btn-ghost" href={f.url} download={f.title || undefined} target="_blank" rel="noreferrer">
                                    <Download size={16} /> {t("ippanel.download")}
                                </a>
                            </figcaption>
                        </figure>
                    ))}
                    {viewingOthers.map((f) => (
                        <div className="detail-row" key={f.url}>
                            <strong>{f.title || t("ippanel.documentFile")}</strong>
                            <a className="btn-ghost" href={f.url} download={f.title || undefined} target="_blank" rel="noreferrer">
                                <Download size={16} /> {t("ippanel.download")}
                            </a>
                        </div>
                    ))}
                    {viewingFiles.length === 0 ? (
                        <p className="hint">{t("ippanel.documentNoFile")}</p>
                    ) : null}
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setViewing(null)}>{t("common.close")}</button>
                    </div>
                </Modal>
            )}
        </div>
    );
}

// --- Tickets ------------------------------------------------------------

// Ticket attachments (IPPanel Edge docs, docs/ticket/reply-ticket.md):
// a zip file or jpg/png, maximum 10 MB.
// New-ticket attachment rules — copied from the IPPanel site's own
// «ثبت درخواست» form (saved page HTML): the file input is
// accept=".jpg,.jpeg,.png,.zip,.pdf,.rar" and the help text reads
// "* فرمت فایل باید zip ,jpg ,png ,pdf ,rar و حجم آن حداکثر ۱۰ مگابایت
// باشد." The Edge docs only mention zip/jpg/png — the site wins.
const TICKET_FILE_ACCEPT = ".jpg,.jpeg,.png,.zip,.pdf,.rar";
const TICKET_FILE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".zip", ".pdf", ".rar"];
const TICKET_FILE_MAX_BYTES = 10 * 1024 * 1024;

// «انتخاب موضوع درخواست» — the subject list for the new-ticket popup,
// EXACTLY as Reza gave it (2026-12-10), in EXACTLY this order. This is
// the authoritative list; take it from no other source (not the web
// service, not the zip, not the live page, not guessing). The ids are
// NOT hardcoded here: each name resolves to its category_id at runtime
// from the live categories (GET /ippanel/tickets/categories) by
// normalised name match — the live list is the panel's own full
// category list, so every subject has an id; a name absent from that
// list has no known id and its option stays unselectable. Do not
// reorder, do not invent ids.
const TICKET_REQUEST_SUBJECTS = [
    "ارسال به بلک لیست",
    "ارسال دکل LBS",
    "مالی",
    "ویرایش اطلاعات",
    "مشکلات سامانه",
    "فنی",
    "عدم ارسال",
];

// Normalise a ticket-subject name for lookup only: strip ZWNJ/ZWJ,
// collapse whitespace, unify Arabic ي/ك to Persian ی/ک. Displayed
// names are never passed through this — they stay Reza's exact
// strings.
function normaliseTicketSubjectName(name) {
    return String(name || "")
        .replace(/[\u200C\u200D]/g, "")
        .replace(/\u064A/g, "\u06CC")
        .replace(/\u0643/g, "\u06A9")
        .replace(/\s+/g, " ")
        .trim();
}

// FAQs per subject, shown in the new-ticket popup when the subject is
// selected — like the IPPanel site's own «سوالات متداول» sidebar:
// accordion-style (a clickable question header with a chevron, the
// answer expanding below, line breaks preserved). VERBATIM text from
// Reza (2026-12-10) — do not normalise digits, bullets or wording:
// the blacklist Q3 uses 3000505 in Latin digits, Q4 uses ۳۰۰۰۵۰۵ in
// Persian digits; the LBS answer keeps its line breaks and its
// «شرایط» / «نیازمندی‌ها» / «توجه!» sections. ALL SEVEN subjects are
// populated («ارسال به بلک لیست» 4, «ارسال دکل LBS» 1, «مالی» 5,
// «ویرایش اطلاعات» 3, «مشکلات سامانه» 6, «فنی» 10, «عدم ارسال» 5) —
// 34 Q&As total. No subject is left without FAQ.
const TICKET_SUBJECT_FAQS = {
    "ارسال به بلک لیست": [
        {q: "خط تبلیغاتی چیست؟", a: "خط تبلیغاتی یک نوع خط اختصاصی در سامانه پیامکی است که برای ارسال پیامک های تبلیغاتی به مشتریان استفاده می شود. این خطوط معمولاً با پیش شماره های 1000، 2000 یا 5000 شروع می شوند و امکان ارسال پیامک به صورت انبوه را فراهم می کنند."},
        {q: "خط خدماتی چیست؟", a: "خط خدماتی، خطی پیامکی است که برای ارسال پیامک‌های اطلاع‌رسانی و خدماتی به تمام مشتریان، حتی کسانی که دریافت پیامک‌های تبلیغاتی را مسدود کرده‌اند، استفاده می‌شود. این خطوط برای ارسال پیام‌های مهم مانند تأییدیه‌ها، کد ورود و اطلاعیه‌های سازمانی به‌کار می‌روند."},
        {q: "چرا بلک‌لیست، درصد بالایی از ارسال‌های من را گرفته است؟", a: "بسیار از مخاطبان با استفاده از کدهای دستوری اپراتور، پیامک‌های تبلیغاتی‌شان را غیرفعال کرده‌اند؛ به‌همین دلیل، شماره آنها در بلک‌لیست قرار گرفته است. برای ارسال پیامک به شماره‌های بلک‌لیست، متناسب با محتوای پیامک باید از این خطوط خدماتی استفاده کنید: • خط 3000505: برای پیامک خدماتی مانند کد تایید و احراز هویت • خط 98event: برای پیامک اطلاع‌رسانی مانند تبریک، تسلیت و اطلاع‌رسانی به اعضای باشگاه مشتریان • خطوط 98bank و 98pro: برای ارسال انبوه پیامک به بلک‌لیست."},
        {q: "می‌خواهم مخاطبان بلک‌لیست نیز پیامکم را دریافت کنند،‌ از چه خطی استفاده کنم؟", a: "برای ارسال پیامک به شماره‌های بلک‌لیست، متناسب با محتوای پیامک باید از این خطوط خدماتی استفاده کنید: • خط ۳۰۰۰۵۰۵: برای پیامک خدماتی مانند کد تایید و احراز هویت • خط 98event: برای پیامک اطلاع‌رسانی مانند تبریک، تسلیت و اطلاع‌رسانی به اعضای باشگاه مشتریان • خطوط 98bank و 98pro: برای ارسال انبوه پیامک به بلک‌لیست (با تعرفه ویژه!)"},
    ],
    "ارسال دکل LBS": [
        {q: "چگونه ارسال پیامک زنده (LBS) داشته باشم؟", a: "سرویس پیامک زنده یا LBS به شما امکان می‌دهد تا شماره‌های همراه اول را که در موقعیت جغرافیایی خاصی قرار دارند (ورود/خروج/حضور)،‌ مخاطب قرار داده و پیامک‌هایتان را برای آنها ارسال کنید. برای ارسال پیامک زنده کافی است شرایط ارسال را مطالعه کرده و درخواست دهید:\n\nشرایط\n• حداقل تعداد پیامک: ۵,۰۰۰ عدد\n• شعاع پوشش: ۵۰۰-۲۰۰ متر از مختصات موردنظر\n• مخاطبین: فقط شماره‌های روشن و غیربلک‌لیست\n• انتخاب مخاطبین: امکان انتخاب جنسیت، بازه سنی و سیستم‌عامل\n• هزینه: بالاتر از ارسال عادی\n\nنیازمندی‌ها\n• استخراج مختصات GPS از Google Maps\n• ذکرکردن عبارت «لغو 11» در انتهای متن پیامک\n• مهلت ثبت درخواست حداقل ۹۶ ساعت کاری قبل از ارسال\n• تکمیل فرم و ارسال در تیکت\n\nتوجه! هزینه ارسال‌های ناموفق بازگشت داده نمی‌شود."},
    ],
    "مالی": [
        {q: "می‌خواهم هزینه‌ای را که برای شارژ پنل پرداختم، پس بگیرم. چه کنم؟", a: "طبق شرایط و قوانین اعلام‌شده هنگام خرید شارژ، پس از پرداخت، امکان بازگشت هزینه وجود ندارد. لطفاً هنگام پرداخت به مبلغ دقت کنید."},
        {q: "وضعیت شارژم به «منقضی‌شده» تغییر کرده، چه کنم؟", a: "وضعیت «منقضی‌شده» معمولاً به دلیل پرداخت ناموفق یا پرداخت ناقص ایجاد می‌شود. برای رفع این وضعیت، ابتدا اطلاعات بانک پرداخت‌کننده را بررسی کنید و مطمئن شوید که پرداخت انجام شده است. اگر پرداخت درست بود، اطلاعات زیر را در تیکت ثبت کنید تا کارشناسان ما آن را بررسی کنند: • شماره کارت پرداخت‌کننده • مبلغ پرداختی • تاریخ پرداخت"},
        {q: "چطور وضعیت پرداخت‌های خود را مشاهده کنم؟", a: "برای مشاهده ریزتراکنش‌ها کافی است وارد کیف پول شوید و تاریخچه تمام تراکنش‌هایتان را ببینید."},
        {q: "چطور پنل خود را شارژ کنم؟", a: "برای شارژ پنل کافی است وارد کیف پول شوید و به میزان دلخواه پنل خود را شارژ کنید."},
        {q: "پرداخت کرده‌ام اما پنل شارژ نشده، چه کنم؟", a: "ابتدا اطلاعات بانک پرداخت‌کننده را بررسی کنید و مطمئن شوید که پرداخت انجام شده است. پرداخت خود را با بانک پرداخت‌کننده بررسی کنید. اگر پرداخت درست بود، اطلاعات زیر را در تیکت ثبت کنید تا کارشناسان ما آن را بررسی کنند: • شماره کارت پرداخت‌کننده • مبلغ پرداختی • تاریخ پرداخت"},
    ],
    "ویرایش اطلاعات": [
        {q: "چطور رمز عبور خود را تغییر دهم؟", a: "وارد پروفایل خود شوید و از منوی تنظیمات امنیتی نسبت به تغییر رمز اقدام نمایید."},
        {q: "چطور شماره موبایل ثبت‌شده در زمان ثبت‌نام را تغییر دهم؟", a: "وارد پروفایل خود شوید و از منوی اطلاعات حساب نسبت به تغییر شماره موبایل ثبت شده اقدام نمایید. توجه نمایید امکان ویرایش کد ملی وجود ندارد و شماره موبایل باید متعلق به کد ملی ثبت شده در هنکام خرید پنل باشد."},
        {q: "چطور نام کاربری خود را ویرایش کنم؟", a: "متاسفانه به‌دلیل محدودیت‌های زیرساختی، امکان ویرایش نام کاربری وجود ندارد."},
    ],
    "مشکلات سامانه": [
        {q: "چطور پیامک انبوه ارسال کنم؟", a: "برای ارسال پیامک انبوه می‌توانید از ۲ روش استفاده کنید: • ارسال از فایل: فایل شماره‌هایتان را بارگذاری کنید و در کادر متن ، متن پیامک را بنویسید. • بانک‌های شماره پنل: از بانک‌های موقعیت‌جغرافیایی (شهر و استان/کدپستی/نقشه) در منوی ارسال استفاده کنید. برای ارسال انبود، از خطوط 98pro یا 98bank استفاده کنید."},
        {q: "چرا فایل شماره‌ها در بخش مخاطبین بارگذاری نمی‌شود؟", a: "فایل نمونه را دریافت کرده و فایل شماره‌هایتان را کاملاً بر اساس آن آماده کنید."},
        {q: "چطور از مخاطبین پیامک دریافت کنم؟", a: "برای دریافت پیامک از مخاطبین، باید خط اختصاصی تهیه کنید."},
        {q: "چطور تعرفه‌های پنل را ببینم؟", a: "وارد بخش پروفایل شوید در منوی تعرفه‌ها میتوانید تعرفه ارسال با هر اپراتور را مشاهده نمایید."},
        {q: "هزینه ارسال پیامک چگونه محاسبه می‌شود؟", a: "به پروفایل مراجعه نمایید در قسمت تعرفه ها می توانید تعرفه ارسال هر پیامک برای اپراتور همراه اول و ایرانسل را مشاهده نمایید."},
        {q: "چطور نتیجه ارسال پیامک‌هایم را ببینم؟", a: "کافی است وارد منوی گزارش ارسال شوید تا گزارش تمام ارسال‌هایتان را با جزئیات ببینید."},
    ],
    "فنی": [
        {q: "در راه‌اندازی افزونه ووکامرس مشکل دارم، راهنمایی‌ام می‌کنید؟", a: "برای راه‌اندازی ووکامرس در سایت: 1. نصب و فعال‌سازی: وارد پیشخوان وردپرس شوید و ووکامرس را از بخش افزونه‌ها نصب و فعال کنید. 2. پیکربندی اولیه: اطلاعات فروشگاه، ارز و روش‌های پرداخت و حمل‌ونقل را تنظیم کنید. 3. افزودن محصولات: محصولات جدید را با جزئیات کامل اضافه کنید. 4. تنظیمات فروشگاه: تنظیمات عمومی، محصولات و ایمیل‌ها را در ووکامرس پیکربندی کنید. 5. انتخاب قالب سازگار: قالبی مانند Storefront یا Astra را برای طراحی بهینه انتخاب کنید. 6. تست فروشگاه: یک خرید تستی انجام دهید تا از عملکرد صحیح فروشگاه مطمئن شوید. این مراحل به شما کمک می‌کنند تا فروشگاه ووکامرس خود را سریع راه‌اندازی کنید."},
        {q: "در راه‌اندازی افزونه دیجیتس مشکل دارم، راهنمایی‌ام می‌کنید؟", a: "برای راه‌اندازی افزونه دیجیتس (Digits) در وردپرس: 1. نصب و فعال‌سازی: وارد پیشخوان وردپرس شوید، افزونه دیجیتس را از بخش افزونه‌ها نصب و فعال کنید. 2. پیکربندی اولیه: در تنظیمات دیجیتس، کشور پیش‌فرض و قالب فرم‌ها را تنظیم کنید. 3. تنظیم ارائه‌دهنده پیامک: ارائه‌دهنده پیامک را انتخاب کرده و API Key را وارد کنید. 4. تست عملکرد: با یک شماره موبایل تستی، ثبت‌نام و ورود را امتحان کنید. 5. ادغام با ووکامرس (اختیاری): در صورت نیاز، تنظیمات را برای ادغام با ووکامرس فعال کنید. این مراحل به شما کمک می‌کنند تا دیجیتس را سریع و کارآمد راه‌اندازی کنید."},
        {q: "کدام افزونه‌ها در آی‌پی‌پنل قابل‌استفاده است؟", a: "منوی برنامه نویسان >> افزونه ها تمام افزونه‌های موردتایید آی‌پی‌پنل، را ببینید. به‌جز افزونه‌های موردتایید، هر افزونه‌ای که از API پنل پشتیبانی کند، قابل‌استفاده است."},
        {q: "مستندات وب سرویس کجاست؟", a: "مستندات وب‌سرویس پنل در منوی برنامه نویسان>> گیت‌هاب در دسترس شماست."},
        {q: "کجا می‌توانم به API Key دسترسی داشته باشم؟", a: "به منوی برنامه نویسان >> کلید دسترسی مراجعه نمایید."},
        {q: "از کدام افزونه برای ارسال پیامک‌های سفارش استفاده کنم؟", a: "افزونه ووکامرس برای ارسال پیامک‌های سفارش مناسب است و کاربران بسیاری دارد."},
        {q: "از کدام افزونه برای ارسال کد ورود استفاده کنم؟", a: "افزونه دیجیتس برای ارسال کد ورود مناسب است و کاربران بسیاری دارد."},
        {q: "چرا تاخیر در ارسال کد تایید وب‌سایتم وجود دارد؟", a: "ارسال‌های وب‌سرویس نیازمند بررسی محتوا توسط تیم مانیتورینگ هستند، به‌همین دلیل با تاخیر ارسال می‌شوند. برای افزایش سرعت ارسال، کافی است پترن بسازید و کد پترن را در تنظیمات وب‌سایت خود وارد کنید. ارسال‌ پترن فقط یک بار نیاز به تایید دارد و پس از تایید، برای همیشه بدون تاخیر انجام می‌شود."},
        {q: "چرا پیامک سفارش‌هایم ارسال نمی‌شود؟", a: "ابتدا با مراجعه به تنظیمات از درستی تنظیمات API Key (نام کاربری و رمزعبور پنل) و قراردادن خط ارسال‌کننده روی 3000505 مطمئن شوید. در صورت رفع‌نشدن مشکل، نام افزونه، دسترسی پیشخان یا request/response را در یک فایل ZIP در تیکت ثبت و ارسال کنید."},
        {q: "چرا کد تایید وب‌سایتم ارسال نمی‌شود؟", a: "ابتدا با مراجعه به تنظیمات از درستی تنظیمات API Key (نام کاربری و رمزعبور پنل) و قراردادن خط ارسال‌کننده روی 3000505 مطمئن شوید. در صورت رفع‌نشدن مشکل، نام افزونه، دسترسی پیشخان یا request/response را در یک فایل ZIP در تیکت ثبت و ارسال کنید."},
    ],
    "عدم ارسال": [
        {q: "چرا ارسال در وضعیت «نرسیده به گوشی» مانده است؟", a: "در ارسال انبوه، نرسیدن بخشی از پیامک‌ها به گوشی طبیعی است و به‌دلایل زیر اتفاق می‌افتد: • در دسترس‌نبودن تلفن همراه مخاطب • خاموش‌بودن تلفن همراه مخاطب • آنتن‌دهی نامناسب اگر تمام یا بخش زیادی از ارسال‌های شما در وضعیت «نرسیده به گوشی» است، شناسه ارسال را در تیکت ثبت کنید تا کارشناسان ما به‌سرعت پیگیری کنند."},
        {q: "چرا ارسال در وضعیت «رسیده به مخابرات» مانده است؟", a: "وضعیت «رسیده به مخابرات» یعنی ارسال به اپراتور موفقیت‌آمیز بوده است. اگر ۲۴-۶ ساعت پس از ارسال، گزارش به وضعیت «رسیده به گوشی» یا «نرسیده به گوشی» تغییر نکرد، شناسه ارسال را در تیکت ثبت کنید تا کارشناسان ما به‌سرعت رسیدگی کنند."},
        {q: "علت فعال‌ماندن ارسال چیست؟", a: "برای بررسی وضعیت فعال‌ماندن ارسال، شرایط زیر را بررسی کنید: • زمان کمی از ارسال گذشته: وضعیت تایید ارسال را بررسی کنید. • ارسال در انتظار تایید مانده: تا زمان تایید، وضعیت فعال نمایش داده می‌شود. • مدت ۳۰ دقیقه از زمان ارسال گذشته: ارسال باید دوباره انجام شود. برای پیگیری بیشتر می‌توانید شناسه ارسال خود را در تیکت ثبت کنید."},
        {q: "چرا ارسال در وضعیت «عدم شارژ کافی» مانده است؟", a: "اگر شارژ پنل شما برای ارسال کافی نباشد، ارسال انجام نخواهد شد. قبل از ارسال، از گزینه محاسبه هزینه استفاده کنید تا از هزینه دقیق مطمئن شوید، سپس پنل را شارژ کنید تا ارسال را انجام دهید. توجه! ارسال‌هایی که به‌دلیل کمبود شارژ انجام نشده است، پس از شارژ پنل به‌طور خودکار انجام نمی‌شود. باید دوباره این ارسال‌ها را ثبت کنید."},
        {q: "ارسال فعال مونده", a: "اگر زمان کمی از ارسال گذشته و وضعیت فعال است، ابتدا وضعیت تأیید ارسال را بررسی کنید. اگر ارسال در وضعیت در انتظار تأیید باشد، تا زمان تأیید، وضعیت فعال نمایش داده می‌شود. در صورتی که از مدت زمان ارسال 30 دقیقه گذشته باشد و ارسال در حالت فعال باقی مانده باشد ارسال باید مجددا انجام شود برای پیگیری بیشتر می توانید شناسه ارسال خود را از طریق تیکت پشتیبانی ارسال کنید."},
    ],
};

function TicketsSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [createForm, setCreateForm] = useState({subject: "", category_id: "", description: ""});
    const [ticketFile, setTicketFile] = useState(null);
    const [ticketFileName, setTicketFileName] = useState("");
    const ticketFileRef = useRef(null);
    const [createOpen, setCreateOpen] = useState(false);
    const [openFaqIndex, setOpenFaqIndex] = useState(null);
    const [categories, setCategories] = useState([]);
    const [faqCategories, setFaqCategories] = useState([]);
    const [categoriesError, setCategoriesError] = useState(null);
    const [viewing, setViewing] = useState(null);
    const [replyText, setReplyText] = useState("");
    const [replyFile, setReplyFile] = useState(null);
    const [replyFileName, setReplyFileName] = useState("");
    const replyFileRef = useRef(null);
    const PER_PAGE = 10;

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await get(`/ippanel/tickets?page=${page}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setRows(list);
            setTotal(asTotal(data, list));
        } catch (err) {
            setError(err.message || t("common.error"));
            toast.error(err.message || t("common.error"));
        } finally {
            setLoading(false);
        }
    }, [page, t, toast]);

    useEffect(() => { load(); }, [load]);

    // The subject dropdown shows Reza's list (TICKET_REQUEST_SUBJECTS)
    // and resolves each name to its category_id from the live
    // categories by normalised name match. The live top-level AND
    // sub-category names do NOT match his subjects (diagnosed
    // 2026-12-12: only «مالی» matches anything — the sub-category
    // hypothesis is dead), so each name is looked up in the
    // sub-categories first, then the top-level names, then the FAQ
    // categories (the site's FAQ sidebar loads its categories from
    // GET /api/ticket/faq/category?section=ticket, and his seven
    // subjects group his 34 FAQs); the submitted category_id is the
    // id that matched. Live names can differ from the dictated
    // spellings by invisible characters (ZWNJ/ZWJ), extra spaces,
    // or Arabic vs Persian letters (ي/ك vs ی/ک) — normalise both
    // sides for the lookup only; displayed names stay Reza's exact
    // strings. A name with no live id has no known id — its option
    // is shown but disabled, never submitted with an invented id.
    // Near-misses are NOT matches — exact normalised equality only.
    const subjectOptions = TICKET_REQUEST_SUBJECTS.map((name) => {
        const wanted = normaliseTicketSubjectName(name);
        let live = null;
        for (const c of categories) {
            const sub = (c.sub_categories || []).find(
                (s) => normaliseTicketSubjectName(s.name) === wanted);
            if (sub) { live = sub; break; }
        }
        if (!live) {
            live = categories.find(
                (c) => normaliseTicketSubjectName(c.name) === wanted);
        }
        if (!live) {
            live = faqCategories.find(
                (f) => normaliseTicketSubjectName(f.name) === wanted);
        }
        return {name, id: live ? String(live.id) : ""};
    });
    const unresolvedSubjectCount = subjectOptions.filter((o) => !o.id).length;

    // FAQs for the selected subject (TICKET_SUBJECT_FAQS) — shown only
    // when the selected subject has FAQs; the other subjects show no
    // FAQ section.
    const selectedFaqs = createForm.subject ? (TICKET_SUBJECT_FAQS[createForm.subject] || []) : [];

    // Categories come from IPPanel itself (GET
    // /ippanel/tickets/categories): the panel's own full category
    // list, with a fallback to the distinct categories on the
    // account's own tickets if that call fails. The response is
    // {categories: [...], faq_categories: [...]} — a bare list
    // still works (older backend / other mocks).
    const loadCategories = useCallback(async () => {
        try {
            setCategoriesError(null);
            const data = await get("/ippanel/tickets/categories");
            const tree = (data && Array.isArray(data.categories)) ? data.categories : asList(data);
            const faq = (data && Array.isArray(data.faq_categories)) ? data.faq_categories : [];
            setCategories(tree);
            setFaqCategories(faq);
        } catch (err) {
            setCategoriesError(err.message || t("common.error"));
            setCategories([]);
            setFaqCategories([]);
        }
    }, [t]);

    useEffect(() => { loadCategories(); }, [loadCategories]);

    const checkTicketFile = (file) => {
        if (!file) return true;
        const name = file.name || "";
        const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")).toLowerCase() : "";
        if (!TICKET_FILE_EXTENSIONS.includes(ext)) {
            toast.error(t("ippanel.fileTypeNotAllowed"));
            return false;
        }
        if (file.size > TICKET_FILE_MAX_BYTES) {
            toast.error(t("ippanel.fileTooLarge"));
            return false;
        }
        return true;
    };

    const handleCreate = async () => {
        if (!checkTicketFile(ticketFile)) return;
        try {
            let data;
            if (DEMO_MODE) {
                data = await post("/ippanel/tickets", {...createForm, category_id: Number(createForm.category_id), file_name: ticketFile ? ticketFile.name : undefined});
            } else {
                const fd = new FormData();
                fd.append("subject", createForm.subject);
                fd.append("category_id", createForm.category_id);
                fd.append("description", createForm.description);
                if (ticketFile) fd.append("file", ticketFile);
                data = await postForm("/ippanel/tickets", fd);
            }
            setCreateForm({subject: "", category_id: "", description: ""});
            setTicketFile(null);
            setTicketFileName("");
            setCreateOpen(false);
            toast.success(t("ippanel.ticketCreated"));
            load();
            return data;
        } catch (err) {
            toast.error(err.message || t("common.error"));
            return null;
        }
    };

    const openTicket = async (row) => {
        try {
            const shown = await get(`/ippanel/tickets/show?ticket_id=${row.id}`);
            // Show rows carry no updated_at / owner name; keep the list
            // row's values where the show response is silent — show wins
            // everywhere else (state/category as strings, interactions).
            setViewing({...row, ...shown});
            setReplyText("");
            setReplyFile(null);
            setReplyFileName("");
            if (replyFileRef.current) replyFileRef.current.value = "";
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleReply = async () => {
        if (!checkTicketFile(replyFile)) return;
        try {
            if (DEMO_MODE) {
                await post("/ippanel/tickets/interaction", {ticket_id: viewing.id, description: replyText, file_name: replyFile ? replyFile.name : undefined});
            } else {
                const fd = new FormData();
                fd.append("ticket_id", String(viewing.id));
                fd.append("description", replyText);
                if (replyFile) fd.append("file", replyFile);
                await postForm("/ippanel/tickets/interaction", fd);
            }
            // Edge's interaction response carries no ticket body, so
            // re-read the ticket — the modal keeps showing it with the
            // new reply instead of going blank. (The demo mock returns
            // the full ticket; re-reading it is the same ticket.)
            try {
                const refreshed = await get(`/ippanel/tickets/show?ticket_id=${viewing.id}`);
                setViewing((prev) => ({...prev, ...refreshed}));
            } catch (e) { /* keep the previous ticket shown */ }
            setReplyText("");
            setReplyFile(null);
            setReplyFileName("");
            if (replyFileRef.current) replyFileRef.current.value = "";
            toast.success(t("ippanel.replied"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3><Ticket size={18} />{t("ippanel.section.tickets")}</h3>
                <div className="row-actions">
                    <button type="button" onClick={() => { loadCategories(); setOpenFaqIndex(null); setCreateOpen(true); }}>{t("ippanel.createTicket")}</button>
                    <button type="button" className="btn-ghost" onClick={load}>{t("ippanel.refresh")}</button>
                </div>
                <ErrorLine error={error} />
                {loading ? (
                    <TableSkeleton rows={3} />
                ) : rows.length === 0 ? (
                    <EmptyState title={t("ippanel.noData")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("ippanel.ticketSubject")}</th>
                                    <th>{t("ippanel.ticketDepartment")}</th>
                                    <th>{t("ippanel.status")}</th>
                                    <th>{t("ippanel.createdAt")}</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((tk) => {
                                    const st = ticketStatusInfo(tk, t);
                                    return (
                                    <tr key={tk.id}>
                                        <td>{tk.subject}</td>
                                        <td>{ticketCategoryName(tk)}</td>
                                        <td><span className={`badge ${st.tone}`.trim()}>{st.label}</span></td>
                                        <td>{tk.created_at ? formatDateTimeInSystem(tk.created_at, calendarSystem, lang) : "—"}</td>
                                        <td className="ippanel-row-actions">
                                            <button type="button" className="btn-ghost" onClick={() => openTicket(tk)}>{t("ippanel.view")}</button>
                                        </td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
            </div>

            {viewing && (
                <Modal open={!!viewing} title={viewing.subject} onClose={() => setViewing(null)} wide>
                    <div className="ippanel-ticket-details">
                        <aside className="ippanel-ticket-side">
                            <div className="ippanel-ticket-side-title">
                                <span className="ippanel-ticket-side-label">{t("ippanel.ticketTitle")}</span>
                                <span className="ippanel-ticket-side-value">{viewing.subject}</span>
                            </div>
                            <div className="ippanel-ticket-side-grid">
                                <div className="ippanel-ticket-side-cell">
                                    <span className="ippanel-ticket-side-label">{t("ippanel.ticketNumber")}</span>
                                    <span className="ippanel-ticket-side-value">{viewing.ticket_id || viewing.id}</span>
                                </div>
                                <div className="ippanel-ticket-side-cell">
                                    <span className="ippanel-ticket-side-label">{t("ippanel.status")}</span>
                                    <span className={`badge ${ticketStatusInfo(viewing, t).tone}`.trim()}>{ticketStatusInfo(viewing, t).label}</span>
                                </div>
                                <div className="ippanel-ticket-side-cell">
                                    <span className="ippanel-ticket-side-label">{t("ippanel.ticketCategory")}</span>
                                    <span className="ippanel-ticket-side-value">{ticketCategoryName(viewing)}</span>
                                </div>
                                {ticketSubCategoryName(viewing, categories) && (
                                    <div className="ippanel-ticket-side-cell">
                                        <span className="ippanel-ticket-side-label">{t("ippanel.ticketSubCategory")}</span>
                                        <span className="ippanel-ticket-side-value">{ticketSubCategoryName(viewing, categories)}</span>
                                    </div>
                                )}
                                <div className="ippanel-ticket-side-cell">
                                    <span className="ippanel-ticket-side-label">{t("ippanel.ticketCreatedAt")}</span>
                                    <span className="ippanel-ticket-side-value">{viewing.created_at ? formatDateTimeInSystem(viewing.created_at, calendarSystem, lang) : "—"}</span>
                                </div>
                                {viewing.updated_at && (
                                    <div className="ippanel-ticket-side-cell">
                                        <span className="ippanel-ticket-side-label">{t("ippanel.ticketUpdatedAt")}</span>
                                        <span className="ippanel-ticket-side-value">{formatDateTimeInSystem(viewing.updated_at, calendarSystem, lang)}</span>
                                    </div>
                                )}
                            </div>
                        </aside>
                        <div className="ippanel-ticket-chat">
                            <h4>{t("ippanel.ticketConversation")}</h4>
                            <div className="ippanel-chat-list">
                                <div className="ippanel-chat-msg own">
                                    <span className="ippanel-chat-avatar">{((viewing.user && viewing.user.uname) || "?").slice(0, 1)}</span>
                                    <div className="ippanel-chat-bubble own">
                                        {viewing.user && viewing.user.uname && <div className="ippanel-chat-author">{viewing.user.uname}</div>}
                                        <div className="ippanel-chat-text">{viewing.description}</div>
                                        <div className="ippanel-chat-time">{viewing.created_at ? formatDateTimeInSystem(viewing.created_at, calendarSystem, lang) : ""}</div>
                                    </div>
                                </div>
                                {(viewing.interactions || []).map((it) => {
                                    const own = isOwnInteraction(viewing, it);
                                    const author = interactionAuthorName(it);
                                    const ts = interactionTime(it);
                                    return (
                                        <div key={it.id} className={`ippanel-chat-msg${own ? " own" : " support"}`}>
                                            {own ? (
                                                <>
                                                    <span className="ippanel-chat-avatar">{(author || "?").slice(0, 1)}</span>
                                                    <div className="ippanel-chat-bubble own">
                                                        {author && <div className="ippanel-chat-author">{author}</div>}
                                                        <div className="ippanel-chat-text">{it.description}</div>
                                                        <div className="ippanel-chat-time">{ts ? formatDateTimeInSystem(ts, calendarSystem, lang) : ""}</div>
                                                    </div>
                                                </>
                                            ) : (
                                                <>
                                                    <div className="ippanel-chat-bubble">
                                                        {author && <div className="ippanel-chat-author">{author}</div>}
                                                        <div className="ippanel-chat-text">{it.description}</div>
                                                        <div className="ippanel-chat-time">{ts ? formatDateTimeInSystem(ts, calendarSystem, lang) : ""}</div>
                                                    </div>
                                                    <span className="ippanel-chat-avatar">{(author || "?").slice(0, 1)}</span>
                                                </>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                            {replyFileName && (
                                <div className="ippanel-replyfile">
                                    <span>{replyFileName}</span>
                                    <button type="button" className="btn-ghost" onClick={() => { setReplyFile(null); setReplyFileName(""); if (replyFileRef.current) replyFileRef.current.value = ""; }} aria-label={t("ippanel.removeFile")}>×</button>
                                </div>
                            )}
                            <div className="ippanel-replybar">
                                <input type="text" placeholder={t("ippanel.replyPlaceholder")} value={replyText} onChange={(e) => setReplyText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && replyText.trim()) handleReply(); }} />
                                <input ref={replyFileRef} type="file" style={{display: "none"}} accept={TICKET_FILE_ACCEPT} onChange={(e) => {
                                    const f = e.target.files && e.target.files[0] ? e.target.files[0] : null;
                                    if (f && !checkTicketFile(f)) { e.target.value = ""; setReplyFile(null); setReplyFileName(""); return; }
                                    setReplyFile(f);
                                    setReplyFileName(f ? f.name : "");
                                }} />
                                <button type="button" className="btn-ghost ippanel-replybar-attach" onClick={() => replyFileRef.current && replyFileRef.current.click()} aria-label={t("ippanel.uploadFileButton")}><Paperclip size={18} /></button>
                                <button type="button" onClick={handleReply} disabled={!replyText.trim()}><Send size={16} /> {t("ippanel.send")}</button>
                            </div>
                        </div>
                    </div>
                </Modal>
            )}

            {createOpen && (
                <Modal open={createOpen} title={t("ippanel.submitRequest")} onClose={() => setCreateOpen(false)}>
                    <h4>{t("ippanel.details")}</h4>
                    <div className="ippanel-form-grid">
                        <Field label={t("ippanel.chooseRequestSubject")}>
                            <select value={createForm.category_id} onChange={(e) => {
                                const id = e.target.value;
                                const opt = id ? subjectOptions.find((o) => o.id === id) : undefined;
                                setCreateForm((p) => ({...p, category_id: id, subject: opt ? opt.name : ""}));
                                setOpenFaqIndex(null);
                            }}>
                                <option value="">{t("ippanel.chooseRequestSubject")}</option>
                                {subjectOptions.map((o) => (
                                    <option key={o.name} value={o.id} disabled={!o.id}>{o.name}</option>
                                ))}
                            </select>
                        </Field>
                        <Field label={t("ippanel.ticketDescription")}>
                            <textarea rows={7} value={createForm.description} onChange={(e) => setCreateForm((p) => ({...p, description: e.target.value}))} />
                        </Field>
                        <div>
                            <input ref={ticketFileRef} type="file" style={{display: "none"}} accept={TICKET_FILE_ACCEPT} onChange={(e) => {
                                const f = e.target.files && e.target.files[0] ? e.target.files[0] : null;
                                if (f && !checkTicketFile(f)) { e.target.value = ""; setTicketFile(null); setTicketFileName(""); return; }
                                setTicketFile(f);
                                setTicketFileName(f ? f.name : "");
                            }} />
                            <div className="row-actions">
                                <button type="button" className="btn-ghost" onClick={() => ticketFileRef.current && ticketFileRef.current.click()}>{t("ippanel.uploadFileButton")}</button>
                                {ticketFileName && <span>{ticketFileName}</span>}
                            </div>
                            <p className="hint">{t("ippanel.ticketFileFormatDescription")}</p>
                        </div>
                    </div>
                    {categoriesError && <ErrorLine error={categoriesError} />}
                    {unresolvedSubjectCount > 0 && !categoriesError && (
                        <p className="hint">{t("ippanel.ticketSubjectUnresolvedHint")}</p>
                    )}
                    {selectedFaqs.length > 0 && (
                        <div className="ippanel-faq">
                            <h4>{t("ippanel.frequentlyAskedQuestions")}</h4>
                            {selectedFaqs.map((faq, idx) => (
                                <div key={idx} className="ippanel-faq-item">
                                    <button type="button" className="ippanel-faq-question" aria-expanded={openFaqIndex === idx} onClick={() => setOpenFaqIndex(openFaqIndex === idx ? null : idx)}>
                                        <span>{faq.q}</span>
                                        <ChevronDown size={16} style={{transform: openFaqIndex === idx ? "rotate(180deg)" : "none", transition: "transform 0.2s", flexShrink: 0}} />
                                    </button>
                                    {openFaqIndex === idx && (
                                        <p className="ippanel-faq-answer" style={{whiteSpace: "pre-wrap"}}>{faq.a}</p>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setCreateOpen(false)}>{t("common.cancel")}</button>
                        <button onClick={handleCreate} disabled={!createForm.category_id || !createForm.description.trim()}>{t("ippanel.submit")}</button>
                    </div>
                </Modal>
            )}
        </div>
    );
}

// --- Packages -----------------------------------------------------------

function PackagesSection() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const PER_PAGE = 10;

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await get(`/ippanel/packages?page=${page}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setRows(list);
            setTotal(asTotal(data, list));
        } catch (err) {
            setError(err.message || t("common.error"));
            toast.error(err.message || t("common.error"));
        } finally {
            setLoading(false);
        }
    }, [page, t, toast]);

    useEffect(() => { load(); }, [load]);

    return (
        <div className="glass-card settings-section">
            <h3><Package size={18} />{t("ippanel.section.packages")}</h3>
            <div className="row-actions">
                <button type="button" className="btn-ghost" onClick={load}>{t("ippanel.refresh")}</button>
            </div>
            <ErrorLine error={error} />
            {loading ? (
                <TableSkeleton rows={3} />
            ) : rows.length === 0 ? (
                <EmptyState title={t("ippanel.noData")} />
            ) : (
                <div className="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>{t("ippanel.packageName")}</th>
                                <th>{t("ippanel.smsCount")}</th>
                                <th>{t("ippanel.price")}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((p) => (
                                <tr key={p.id}>
                                    <td>{p.name}</td>
                                    <td>{p.sms_count}</td>
                                    <td>{formatCurrency(p.price, p.currency, lang)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
        </div>
    );
}

// --- Page shell ---------------------------------------------------------

const SECTIONS = [
    {id: "send", icon: <Send size={16} />},
    {id: "reports", icon: <FileText size={16} />},
    {id: "inbox", icon: <Inbox size={16} />},
    {id: "patterns", icon: <BookOpen size={16} />},
    {id: "phonebook", icon: <BookOpen size={16} />},
    {id: "numbers", icon: <Hash size={16} />},
    {id: "users", icon: <Users size={16} />},
    {id: "documents", labelKey: "ippanel.documents", icon: <FileText size={16} />},
    {id: "tickets", icon: <Ticket size={16} />},
    {id: "packages", icon: <Package size={16} />},
];

function Ippanel() {
    const {t, lang} = useLanguage();
    // Feature switch (Settings -> Security): when IPPanel is off the
    // direct route is blocked with a clear message (the menu item is
    // hidden and /api/ippanel/* refuses with feature_disabled too).
    const [featureDisabled, setFeatureDisabled] = useState(false);
    const [featureChecked, setFeatureChecked] = useState(false);
    useEffect(() => {
        let cancelled = false;
        get("/settings/features")
            .then((data) => {
                if (!cancelled && data && data.ippanel === false) {
                    setFeatureDisabled(true);
                }
            })
            .catch(() => {})
            .finally(() => { if (!cancelled) setFeatureChecked(true); });
        return () => { cancelled = true; };
    }, []);
    const [section, setSection] = useState("send");
    const [balance, setBalance] = useState(null);
    const [balanceError, setBalanceError] = useState(null);

    useEffect(() => {
        get("/sms/balance")
            .then((data) => setBalance(data))
            .catch((err) => setBalanceError(err.message || t("common.error")));
    }, [t]);

    if (!featureChecked) {
        return (
            <div className="ippanel-container page-enter">
                <h1 className="gradient-text">{t("ippanel.title")}</h1>
            </div>
        );
    }
    if (featureDisabled) {
        return (
            <div className="ippanel-container page-enter">
                <h1 className="gradient-text">{t("ippanel.title")}</h1>
                <EmptyState title={t("ippanel.disabledTitle")} />
                <p className="hint" style={{textAlign: "center"}}>{t("ippanel.disabledBody")}</p>
            </div>
        );
    }

    return (
        <div className="ippanel-container page-enter">
            <h1 className="gradient-text">{t("ippanel.title")}</h1>
            <p className="hint">{t("ippanel.subtitle")}</p>
            <div className="ippanel-credit glass-card">
                <span><MessageSquare size={18} /> {t("ippanel.credit")}: </span>
                {balance ? (
                    <strong>{balance.configured ? formatCurrency(balance.credit, balance.unit, lang) : t("ippanel.notConfigured")}</strong>
                ) : balanceError ? (
                    <span className="ippanel-error">{balanceError}</span>
                ) : (
                    <span>…</span>
                )}
                <Link className="btn-ghost" href="/settings?tab=sms">{t("ippanel.openSettings")}</Link>
            </div>
            <div className="ippanel-tabs">
                <OverflowTabs
                    options={SECTIONS.map((s) => ({value: s.id, label: t(s.labelKey || `ippanel.section.${s.id}`), icon: s.icon}))}
                    value={section}
                    onChange={setSection}
                    ariaLabel={t("ippanel.title")}
                    moreLabel={t("ippanel.moreSections")}
                />
            </div>
            {section === "send" && <SendSection />}
            {section === "reports" && <ReportsSection />}
            {section === "inbox" && <InboxSection />}
            {section === "patterns" && <PatternsSection />}
            {section === "phonebook" && <PhonebookSection />}
            {section === "numbers" && <NumbersSection />}
            {section === "users" && <UsersSection />}
            {section === "documents" && <DocumentsSection />}
            {section === "tickets" && <TicketsSection />}
            {section === "packages" && <PackagesSection />}
        </div>
    );
}

export default Ippanel;
