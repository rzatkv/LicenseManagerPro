import React, {useState, useEffect, useCallback} from "react";
import {Link} from "react-router-dom";
import {get, post, put, del} from "../utils/api";
import {API_BASE_URL, DEMO_MODE} from "../config";
import {useLanguage} from "../i18n";
import {useToast} from "../components/Toast";
import TabDropdown from "../components/TabDropdown";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import {TableSkeleton} from "../components/Skeleton";
import DatePicker from "../components/DatePicker";
import {useCalendarSystem} from "../calendarSystem";
import {formatDateTimeInSystem, formatCurrency} from "../utils/format";
import {
    Send, Inbox, FileText, BookOpen, Hash, Users, User, Ticket,
    PenLine, Package, KeyRound, MessageSquare,
} from "lucide-react";
import "../styles/Ippanel.css";

// IPPanel area (v3.0.14): the provider console for /api/ippanel —
// sending (all 13 sending_type variants + via-URL + cancel + price),
// reports, inbox, patterns, phonebook, sender numbers, users, the
// account auth flows, tickets, drafts and packages. Every call goes
// through the panel backend (which returns 400 "IPPanel is not
// configured" when no API key is stored); the backend's error detail
// is shown verbatim in the inline error line + toast, never replaced
// by a generic message. In demo mode the mock in utils/demoData.js
// answers every route with realistic demo data (the live Edge API is
// down). There is deliberately NO voice-call section: only VOTP
// (voice OTP) exists on the provider side.

const asList = (data) => {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.data)) return data.data;
    if (data && Array.isArray(data.items)) return data.items;
    return [];
};
const asTotal = (data, list) => (data && data.total != null ? data.total : list.length);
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

function PatternsSection() {
    const {t} = useLanguage();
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
            await post("/ippanel/patterns", {...createForm, variable: splitList(createForm.variable)});
            setCreateForm({description: "", message: "", variable: "", title: "", website: "", is_share: false});
            toast.success(t("ippanel.patternCreated"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleUpdate = async () => {
        try {
            const payload = {...editing, variable: Array.isArray(editing.variable) ? editing.variable : splitList(editing.variable || "")};
            await put(`/ippanel/patterns/${editing.code}`, payload);
            setEditing(null);
            toast.success(t("ippanel.patternUpdated"));
            load();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleDelete = async () => {
        try {
            await del(`/ippanel/patterns/${deleting.code}`);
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
                                {rows.map((p) => (
                                    <tr key={p.code}>
                                        <td dir="ltr">{p.code}</td>
                                        <td>{p.title || "—"}</td>
                                        <td><span className="badge">{p.state}</span></td>
                                        <td>{p.type}</td>
                                        <td className="ippanel-row-actions">
                                            <button type="button" className="btn-ghost" onClick={() => setViewing(p)}>{t("ippanel.view")}</button>
                                            <button type="button" className="btn-ghost" onClick={() => setEditing({...p, variable: Array.isArray(p.variable) ? p.variable.join(", ") : (p.variable || "")})}>{t("ippanel.edit")}</button>
                                            <button type="button" className="btn-ghost" onClick={() => setDeleting(p)}>{t("ippanel.delete")}</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
            </div>

            {viewing && (
                <Modal open={!!viewing} title={viewing.code} onClose={() => setViewing(null)}>
                    <ResultBox data={viewing} />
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
                message={deleting ? `${deleting.code} — ${deleting.title || deleting.description}` : ""}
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
                                {rows.map((n) => (
                                    <tr key={n.id || n.number}>
                                        <td dir="ltr">{n.number}</td>
                                        <td>{n.assigned_to || "—"}</td>
                                        <td>{n.send ? "✓" : "—"}</td>
                                        <td>{n.gets ? "✓" : "—"}</td>
                                    </tr>
                                ))}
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
                <div className="row-actions">
                    <button type="button" onClick={handleCreate} disabled={!createForm.user_name || !createForm.password || !createForm.national_code || !createForm.mobile_number || !createForm.birth_date || !createForm.acl_id}>{t("ippanel.createUser")}</button>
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
        </div>
    );
}

// --- Account (auth flows + my info / tariff / documents) ---------------

function AccountSection() {
    const {t} = useLanguage();
    const {toast} = useToast();
    const [token, setToken] = useState("");
    const [loginForm, setLoginForm] = useState({username: "", password: ""});
    const [otpForm, setOtpForm] = useState({token: "", otp: ""});
    const [forgotForm, setForgotForm] = useState({username: "", mobile: ""});
    const [changeForm, setChangeForm] = useState({token: "", otp: "", password: ""});
    const [result, setResult] = useState(null);
    const [resultTitle, setResultTitle] = useState("");
    const [showId, setShowId] = useState("");
    const [myInfo, setMyInfo] = useState(null);
    const [tariff, setTariff] = useState(null);
    const [documents, setDocuments] = useState([]);
    const [docId, setDocId] = useState("");
    const [docFile, setDocFile] = useState(null);

    const run = async (title, fn, onOk) => {
        setResult(null);
        setResultTitle(title);
        try {
            const data = await fn();
            setResult(data);
            if (onOk) onOk(data);
            toast.success(title);
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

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
                <h3><KeyRound size={18} />{t("ippanel.section.account")}</h3>
                <p className="hint">{t("ippanel.demoCodeHint")}</p>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.username")}>
                        <input type="text" value={loginForm.username} onChange={(e) => setLoginForm((p) => ({...p, username: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.password")}>
                        <input type="password" autoComplete="new-password" value={loginForm.password} onChange={(e) => setLoginForm((p) => ({...p, password: e.target.value}))} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={() => run(t("ippanel.login"), () => post("/ippanel/auth/login", loginForm), (d) => { if (d.token) setToken(d.token); })} disabled={!loginForm.username || !loginForm.password}>{t("ippanel.login")}</button>
                </div>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.token")}>
                        <input type="text" value={token} onChange={(e) => setToken(e.target.value)} placeholder="demo-ippanel-token" dir="ltr" />
                    </Field>
                    <Field label={t("ippanel.otp")}>
                        <input type="text" value={otpForm.otp} onChange={(e) => setOtpForm((p) => ({...p, otp: e.target.value}))} inputMode="numeric" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" className="btn-ghost" onClick={() => run(t("ippanel.otpSent"), () => post("/ippanel/auth/send-sms-otp", {token}), (d) => { if (d.token) setToken(d.token); })} disabled={!token}>{t("ippanel.sendOtp")}</button>
                    <button type="button" className="btn-ghost" onClick={() => run(t("ippanel.otpConfirmed"), () => post("/ippanel/auth/confirm-otp", {token, otp: otpForm.otp}), (d) => { if (d.token) setToken(d.token); })} disabled={!token || !otpForm.otp}>{t("ippanel.confirmOtp")}</button>
                    <button type="button" className="btn-ghost" onClick={() => run(t("ippanel.checkToken"), () => post("/ippanel/auth/check-token", {token}))} disabled={!token}>{t("ippanel.checkToken")}</button>
                    <button type="button" className="btn-ghost" onClick={() => run(t("ippanel.loggedOut"), () => post("/ippanel/auth/logout", {token}), () => setToken(""))} disabled={!token}>{t("ippanel.logout")}</button>
                </div>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.username")}>
                        <input type="text" value={forgotForm.username} onChange={(e) => setForgotForm((p) => ({...p, username: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.mobileNumber")}>
                        <input type="tel" value={forgotForm.mobile} onChange={(e) => setForgotForm((p) => ({...p, mobile: e.target.value}))} placeholder="+989121234567" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" className="btn-ghost" onClick={() => run(t("ippanel.otpSent"), () => post("/ippanel/auth/forgot-password", forgotForm))} disabled={!forgotForm.username || !forgotForm.mobile}>{t("ippanel.forgotPassword")}</button>
                </div>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.token")}>
                        <input type="text" value={changeForm.token} onChange={(e) => setChangeForm((p) => ({...p, token: e.target.value}))} dir="ltr" />
                    </Field>
                    <Field label={t("ippanel.otp")}>
                        <input type="text" value={changeForm.otp} onChange={(e) => setChangeForm((p) => ({...p, otp: e.target.value}))} inputMode="numeric" />
                    </Field>
                    <Field label={t("ippanel.newPassword")}>
                        <input type="password" autoComplete="new-password" value={changeForm.password} onChange={(e) => setChangeForm((p) => ({...p, password: e.target.value}))} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" className="btn-ghost" onClick={() => run(t("ippanel.passwordChanged"), () => post("/ippanel/auth/change-password", changeForm))} disabled={!changeForm.token || !changeForm.otp || !changeForm.password}>{t("ippanel.changePassword")}</button>
                </div>
                <ResultBox title={resultTitle} data={result} />
            </div>

            <div className="glass-card settings-section">
                <h3><User size={18} />{t("ippanel.myInfo")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.userId")}>
                        <input type="number" value={showId} onChange={(e) => setShowId(e.target.value)} placeholder="1" />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={async () => {
                        try { setMyInfo(await get(`/ippanel/users/show?user_id=${showId}`)); } catch (err) { toast.error(err.message || t("common.error")); }
                    }} disabled={!showId}>{t("ippanel.view")}</button>
                    <button type="button" className="btn-ghost" onClick={async () => {
                        try { setTariff(await get("/ippanel/users/tariff")); } catch (err) { toast.error(err.message || t("common.error")); }
                    }}>{t("ippanel.tariff")}</button>
                </div>
                <ResultBox title={t("ippanel.myInfo")} data={myInfo} />
                <ResultBox title={t("ippanel.tariff")} data={tariff} />
            </div>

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
                                {documents.map((d) => (
                                    <tr key={d.id}>
                                        <td>{d.title}</td>
                                        <td><span className="badge">{d.status}</span></td>
                                        <td className="ippanel-row-actions">
                                            <button type="button" className="btn-ghost" onClick={async () => {
                                                try {
                                                    await post("/ippanel/users/documents/remove", {document_id: d.id});
                                                    toast.success(t("ippanel.documentRemoved"));
                                                    loadDocuments();
                                                } catch (err) { toast.error(err.message || t("common.error")); }
                                            }}>{t("ippanel.delete")}</button>
                                        </td>
                                    </tr>
                                ))}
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
        </div>
    );
}

// --- Tickets ------------------------------------------------------------

function TicketsSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [createForm, setCreateForm] = useState({subject: "", category_id: "", description: "", sms_notification: ""});
    const [ticketFile, setTicketFile] = useState(null);
    const [viewing, setViewing] = useState(null);
    const [replyText, setReplyText] = useState("");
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

    const handleCreate = async () => {
        try {
            let data;
            if (DEMO_MODE) {
                data = await post("/ippanel/tickets", {...createForm, category_id: Number(createForm.category_id), file_name: ticketFile ? ticketFile.name : undefined});
            } else {
                const fd = new FormData();
                fd.append("subject", createForm.subject);
                fd.append("category_id", createForm.category_id);
                fd.append("description", createForm.description);
                if (createForm.sms_notification) fd.append("sms_notification", createForm.sms_notification);
                if (ticketFile) fd.append("file", ticketFile);
                data = await postForm("/ippanel/tickets", fd);
            }
            setCreateForm({subject: "", category_id: "", description: "", sms_notification: ""});
            setTicketFile(null);
            toast.success(t("ippanel.ticketCreated"));
            load();
            return data;
        } catch (err) {
            toast.error(err.message || t("common.error"));
            return null;
        }
    };

    const openTicket = async (id) => {
        try {
            setViewing(await get(`/ippanel/tickets/show?ticket_id=${id}`));
            setReplyText("");
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const handleReply = async () => {
        try {
            let updated;
            if (DEMO_MODE) {
                updated = await post("/ippanel/tickets/interaction", {ticket_id: viewing.id, description: replyText});
            } else {
                const fd = new FormData();
                fd.append("ticket_id", String(viewing.id));
                fd.append("description", replyText);
                updated = await postForm("/ippanel/tickets/interaction", fd);
            }
            setViewing(updated);
            setReplyText("");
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
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.ticketSubject")}>
                        <input type="text" value={createForm.subject} onChange={(e) => setCreateForm((p) => ({...p, subject: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.ticketCategory")}>
                        <input type="number" value={createForm.category_id} onChange={(e) => setCreateForm((p) => ({...p, category_id: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.ticketDescription")}>
                        <textarea rows={3} value={createForm.description} onChange={(e) => setCreateForm((p) => ({...p, description: e.target.value}))} />
                    </Field>
                    <Field label={t("ippanel.smsNotification")}>
                        <input type="text" value={createForm.sms_notification} onChange={(e) => setCreateForm((p) => ({...p, sms_notification: e.target.value}))} placeholder="+989121234567" />
                    </Field>
                    <Field label={t("ippanel.uploadFile")}>
                        <input type="file" onChange={(e) => setTicketFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={handleCreate} disabled={!createForm.subject || !createForm.category_id || !createForm.description}>{t("ippanel.createTicket")}</button>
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
                                    <th>{t("ippanel.ticketCategory")}</th>
                                    <th>{t("ippanel.status")}</th>
                                    <th>{t("ippanel.createdAt")}</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((tk) => (
                                    <tr key={tk.id}>
                                        <td>{tk.subject}</td>
                                        <td>{tk.category_id}</td>
                                        <td><span className="badge">{tk.status}</span></td>
                                        <td>{tk.created_at ? formatDateTimeInSystem(tk.created_at, calendarSystem, lang) : "—"}</td>
                                        <td className="ippanel-row-actions">
                                            <button type="button" className="btn-ghost" onClick={() => openTicket(tk.id)}>{t("ippanel.view")}</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager page={page} total={total} perPage={PER_PAGE} onPage={setPage} />
            </div>

            {viewing && (
                <Modal open={!!viewing} title={viewing.subject} onClose={() => setViewing(null)}>
                    <p className="hint">{viewing.description}</p>
                    <h4>{t("ippanel.interactions")}</h4>
                    {(viewing.interactions || []).length === 0 ? (
                        <EmptyState title={t("ippanel.noData")} />
                    ) : (
                        <ul className="ippanel-interactions">
                            {(viewing.interactions || []).map((it) => (
                                <li key={it.id}>
                                    <strong>{it.author}</strong> · {it.created_at ? formatDateTimeInSystem(it.created_at, calendarSystem, lang) : ""}
                                    <p>{it.description}</p>
                                </li>
                            ))}
                        </ul>
                    )}
                    <Field label={t("ippanel.reply")}>
                        <textarea rows={3} value={replyText} onChange={(e) => setReplyText(e.target.value)} />
                    </Field>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setViewing(null)}>{t("ippanel.close")}</button>
                        <button onClick={handleReply} disabled={!replyText.trim()}>{t("ippanel.reply")}</button>
                    </div>
                </Modal>
            )}
        </div>
    );
}

// --- Drafts -------------------------------------------------------------

function DraftsSection() {
    const {t, lang} = useLanguage();
    const {calendarSystem} = useCalendarSystem();
    const {toast} = useToast();
    const [groups, setGroups] = useState([]);
    const [selectedGroup, setSelectedGroup] = useState("");
    const [newGroupTitle, setNewGroupTitle] = useState("");
    const [renamingGroup, setRenamingGroup] = useState(null);
    const [deletingGroup, setDeletingGroup] = useState(null);
    const [drafts, setDrafts] = useState([]);
    const [draftsTotal, setDraftsTotal] = useState(0);
    const [draftsPage, setDraftsPage] = useState(1);
    const [newDraft, setNewDraft] = useState("");
    const [editingDraft, setEditingDraft] = useState(null);
    const [deletingDraft, setDeletingDraft] = useState(null);
    const PER_PAGE = 10;

    const loadGroups = useCallback(async () => {
        try {
            const list = asList(await get("/ippanel/drafts/groups"));
            setGroups(list);
            if (list.length > 0 && !selectedGroup) setSelectedGroup(String(list[0].id));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    }, [selectedGroup, t, toast]);

    useEffect(() => { loadGroups(); }, [loadGroups]);

    const loadDrafts = useCallback(async () => {
        if (!selectedGroup) return;
        try {
            const data = await get(`/ippanel/drafts?draft_group_id=${selectedGroup}&page=${draftsPage}&per_page=${PER_PAGE}`);
            const list = asList(data);
            setDrafts(list);
            setDraftsTotal(asTotal(data, list));
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    }, [selectedGroup, draftsPage, t, toast]);

    useEffect(() => { loadDrafts(); }, [loadDrafts]);

    return (
        <div className="ippanel-sections">
            <div className="glass-card settings-section">
                <h3><PenLine size={18} />{t("ippanel.draftGroups")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.groupTitle")}>
                        <input type="text" value={newGroupTitle} onChange={(e) => setNewGroupTitle(e.target.value)} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={async () => {
                        try {
                            await post("/ippanel/drafts/groups", {title: newGroupTitle});
                            setNewGroupTitle("");
                            toast.success(t("ippanel.groupCreated"));
                            loadGroups();
                        } catch (err) { toast.error(err.message || t("common.error")); }
                    }} disabled={!newGroupTitle.trim()}>{t("ippanel.createGroup")}</button>
                </div>
                {groups.length === 0 ? (
                    <EmptyState title={t("ippanel.noData")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("ippanel.groupTitle")}</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {groups.map((g) => (
                                    <tr key={g.id} className={String(g.id) === selectedGroup ? "ippanel-selected-row" : ""}>
                                        <td>{g.title}</td>
                                        <td className="ippanel-row-actions">
                                            <button type="button" className="btn-ghost" onClick={() => { setSelectedGroup(String(g.id)); setDraftsPage(1); }}>{t("ippanel.view")}</button>
                                            <button type="button" className="btn-ghost" onClick={() => setRenamingGroup({...g})}>{t("ippanel.edit")}</button>
                                            <button type="button" className="btn-ghost" onClick={() => setDeletingGroup(g)}>{t("ippanel.delete")}</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            <div className="glass-card settings-section">
                <h3>{t("ippanel.section.drafts")}</h3>
                <div className="ippanel-form-grid">
                    <Field label={t("ippanel.draftGroups")}>
                        <select value={selectedGroup} onChange={(e) => { setSelectedGroup(e.target.value); setDraftsPage(1); }}>
                            <option value="">—</option>
                            {groups.map((g) => (
                                <option key={g.id} value={g.id}>{g.title}</option>
                            ))}
                        </select>
                    </Field>
                    <Field label={t("ippanel.draftMessage")}>
                        <textarea rows={3} value={newDraft} onChange={(e) => setNewDraft(e.target.value)} />
                    </Field>
                </div>
                <div className="row-actions">
                    <button type="button" onClick={async () => {
                        try {
                            await post("/ippanel/drafts", {draft_group_id: Number(selectedGroup), message: newDraft});
                            setNewDraft("");
                            toast.success(t("ippanel.draftCreated"));
                            loadDrafts();
                        } catch (err) { toast.error(err.message || t("common.error")); }
                    }} disabled={!selectedGroup || !newDraft.trim()}>{t("ippanel.createDraft")}</button>
                </div>
                {drafts.length === 0 ? (
                    <EmptyState title={t("ippanel.noData")} />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>{t("ippanel.draftMessage")}</th>
                                    <th>{t("ippanel.createdAt")}</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {drafts.map((d) => (
                                    <tr key={d.id}>
                                        <td>{d.message}</td>
                                        <td>{d.created_at ? formatDateTimeInSystem(d.created_at, calendarSystem, lang) : "—"}</td>
                                        <td className="ippanel-row-actions">
                                            <button type="button" className="btn-ghost" onClick={() => setEditingDraft({...d})}>{t("ippanel.edit")}</button>
                                            <button type="button" className="btn-ghost" onClick={() => setDeletingDraft(d)}>{t("ippanel.delete")}</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <Pager page={draftsPage} total={draftsTotal} perPage={PER_PAGE} onPage={setDraftsPage} />
            </div>

            {renamingGroup && (
                <Modal open={!!renamingGroup} title={t("ippanel.edit")} onClose={() => setRenamingGroup(null)}>
                    <Field label={t("ippanel.groupTitle")}>
                        <input type="text" value={renamingGroup.title} onChange={(e) => setRenamingGroup((p) => ({...p, title: e.target.value}))} />
                    </Field>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setRenamingGroup(null)}>{t("common.cancel")}</button>
                        <button onClick={async () => {
                            try {
                                await put("/ippanel/drafts/groups", {draft_group_id: renamingGroup.id, title: renamingGroup.title});
                                setRenamingGroup(null);
                                toast.success(t("ippanel.groupUpdated"));
                                loadGroups();
                            } catch (err) { toast.error(err.message || t("common.error")); }
                        }}>{t("ippanel.save")}</button>
                    </div>
                </Modal>
            )}
            <ConfirmModal open={!!deletingGroup} title={t("ippanel.delete")} message={deletingGroup ? deletingGroup.title : ""} onConfirm={async () => {
                try {
                    await post("/ippanel/drafts/groups/delete", {draft_group_id: deletingGroup.id});
                    setDeletingGroup(null);
                    setSelectedGroup("");
                    toast.success(t("ippanel.groupDeleted"));
                    loadGroups();
                } catch (err) { toast.error(err.message || t("common.error")); }
            }} onCancel={() => setDeletingGroup(null)} />
            {editingDraft && (
                <Modal open={!!editingDraft} title={t("ippanel.edit")} onClose={() => setEditingDraft(null)}>
                    <Field label={t("ippanel.draftMessage")}>
                        <textarea rows={4} value={editingDraft.message} onChange={(e) => setEditingDraft((p) => ({...p, message: e.target.value}))} />
                    </Field>
                    <div className="modal-actions">
                        <button className="btn-ghost" onClick={() => setEditingDraft(null)}>{t("common.cancel")}</button>
                        <button onClick={async () => {
                            try {
                                await put("/ippanel/drafts", {draft_id: editingDraft.id, message: editingDraft.message});
                                setEditingDraft(null);
                                toast.success(t("ippanel.draftUpdated"));
                                loadDrafts();
                            } catch (err) { toast.error(err.message || t("common.error")); }
                        }}>{t("ippanel.save")}</button>
                    </div>
                </Modal>
            )}
            <ConfirmModal open={!!deletingDraft} title={t("ippanel.delete")} message={deletingDraft ? deletingDraft.message : ""} onConfirm={async () => {
                try {
                    await post("/ippanel/drafts/delete", {draft_ids: [deletingDraft.id]});
                    setDeletingDraft(null);
                    toast.success(t("ippanel.draftDeleted"));
                    loadDrafts();
                } catch (err) { toast.error(err.message || t("common.error")); }
            }} onCancel={() => setDeletingDraft(null)} />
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
    {id: "account", icon: <KeyRound size={16} />},
    {id: "tickets", icon: <Ticket size={16} />},
    {id: "drafts", icon: <PenLine size={16} />},
    {id: "packages", icon: <Package size={16} />},
];

function Ippanel() {
    const {t, lang} = useLanguage();
    const [section, setSection] = useState("send");
    const [balance, setBalance] = useState(null);
    const [balanceError, setBalanceError] = useState(null);

    useEffect(() => {
        get("/sms/balance")
            .then((data) => setBalance(data))
            .catch((err) => setBalanceError(err.message || t("common.error")));
    }, [t]);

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
                <Link className="btn-ghost" to="/settings?tab=sms">{t("ippanel.openSettings")}</Link>
            </div>
            <div className="ippanel-tabs">
                <TabDropdown
                    options={SECTIONS.map((s) => ({value: s.id, label: t(`ippanel.section.${s.id}`), icon: s.icon}))}
                    value={section}
                    onChange={setSection}
                    ariaLabel={t("ippanel.title")}
                />
            </div>
            {section === "send" && <SendSection />}
            {section === "reports" && <ReportsSection />}
            {section === "inbox" && <InboxSection />}
            {section === "patterns" && <PatternsSection />}
            {section === "phonebook" && <PhonebookSection />}
            {section === "numbers" && <NumbersSection />}
            {section === "users" && <UsersSection />}
            {section === "account" && <AccountSection />}
            {section === "tickets" && <TicketsSection />}
            {section === "drafts" && <DraftsSection />}
            {section === "packages" && <PackagesSection />}
        </div>
    );
}

export default Ippanel;
