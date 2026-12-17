"use client";
// Admin landing-section editors (2026-12-17), one page per section
// under مجله: header, slider, cards under the slider, solutions,
// stage selector, quality, testimonials, FAQ, footer. Same
// draft -> preview -> publish model and magazine:* permissions as
// the legal pages; the backend validates/sanitizes every field and
// audit-logs mutations. Until the first publish the editor is
// seeded from the built-in copy the public page serves.
import React, {useCallback, useEffect, useState} from "react";
import {
    ArrowDown, ArrowUp, ExternalLink, Eye, Pencil, Plus, RotateCcw,
    Save, Send, Trash2,
} from "lucide-react";
import {useLanguage} from "../i18n";
import {get, post, put} from "../utils/api";
import {hasPermission} from "../utils/auth";
import {fmt, num} from "../utils/magazine";
import {
    LANDING_ICONS, normalizeLandingSection, seedLandingSection,
} from "../utils/landingContent";
import {useToast} from "../components/Toast";
import ConfirmModal from "../components/ConfirmModal";
import "../styles/LegalEditor.css";
import "../styles/LandingContentEditor.css";

const F = (key, label, type = "text", extra = {}) =>
    ({key, label: `magazine.landingField${label}`, type, ...extra});
const CARD_FIELDS = [
    F("title", "Title"), F("description", "Description", "textarea"),
    F("icon", "Icon", "icon"), F("enabled", "Enabled", "checkbox"),
];
const LINK_FIELDS = [
    F("label", "Label"), F("href", "Href"), F("enabled", "Enabled", "checkbox"),
];

const SCHEMAS = {
    header: {
        titleKey: "magazine.landingHeaderTitle",
        fields: [
            F("search_placeholder", "SearchPlaceholder"),
            F("search_label", "SearchLabel"),
            F("consult_title", "ConsultTitle"),
            F("consult_sub", "ConsultSub"),
            F("consult_href", "ConsultHref"),
            F("show_search", "ShowSearch", "checkbox"),
            F("show_consult", "ShowConsult", "checkbox"),
        ],
        lists: [{key: "nav_items", labelKey: "magazine.landingListNav",
                 max: 8, fields: LINK_FIELDS, blank: {label: "", href: "#", enabled: true}}],
    },
    slider: {
        titleKey: "magazine.landingSliderTitle",
        fields: [F("autoplay_seconds", "Autoplay", "number")],
        lists: [{key: "slides", labelKey: "magazine.landingListSlides", max: 8,
                 fields: [
                     F("title", "Title"),
                     F("description", "Description", "textarea"),
                     F("cta_label", "CtaLabel"), F("cta_href", "CtaHref"),
                     F("scene", "Scene", "scene"),
                     F("enabled", "Enabled", "checkbox"),
                 ],
                 blank: {title: "", description: "", cta_label: "",
                         cta_href: "#store", scene: "modules", enabled: true}}],
    },
    trust: {
        titleKey: "magazine.landingTrustTitle",
        fields: [],
        lists: [{key: "cards", labelKey: "magazine.landingListCards", max: 8,
                 fields: CARD_FIELDS,
                 blank: {title: "", description: "", icon: "sparkles", enabled: true}}],
    },
    solutions: {
        titleKey: "magazine.landingSolutionsTitle",
        fields: [F("title", "Title"), F("subtitle", "Subtitle", "textarea")],
        lists: [{key: "cards", labelKey: "magazine.landingListCards", max: 8,
                 fields: CARD_FIELDS,
                 blank: {title: "", description: "", icon: "sparkles", enabled: true}}],
    },
    stage: {
        titleKey: "magazine.landingStageTitle",
        fields: [
            F("title", "Title"), F("subtitle", "Subtitle", "textarea"),
            F("cta_label", "CtaLabel"), F("cta_href", "CtaHref"),
        ],
        lists: [{key: "stages", labelKey: "magazine.landingListStages", max: 6,
                 fields: [
                     F("tab", "Tab"), F("title", "Title"),
                     F("description", "Description", "textarea"),
                     F("points", "Points", "lines"),
                     F("icon", "Icon", "icon"),
                     F("enabled", "Enabled", "checkbox"),
                 ],
                 blank: {tab: "", title: "", description: "", points: [],
                         icon: "rocket", enabled: true}}],
    },
    quality: {
        titleKey: "magazine.landingQualityTitle",
        fields: [F("title", "Title"), F("subtitle", "Subtitle", "textarea")],
        lists: [{key: "cards", labelKey: "magazine.landingListCards", max: 8,
                 fields: CARD_FIELDS,
                 blank: {title: "", description: "", icon: "shield", enabled: true}}],
    },
    testimonials: {
        titleKey: "magazine.landingTestimonialsTitle",
        fields: [F("title", "Title"), F("subtitle", "Subtitle", "textarea")],
        lists: [{key: "items", labelKey: "magazine.landingListItems", max: 12,
                 fields: [
                     F("text", "Text", "textarea"), F("name", "Name"),
                     F("role", "Role"), F("enabled", "Enabled", "checkbox"),
                 ],
                 blank: {text: "", name: "", role: "", enabled: true}}],
    },
    faq: {
        titleKey: "magazine.landingFaqTitle",
        fields: [
            F("eyebrow", "Eyebrow"), F("title", "Title"),
            F("subtitle", "Subtitle", "textarea"),
            F("search_placeholder", "SearchPlaceholder"),
            F("category_all", "CategoryAll"),
            F("category_license", "CategoryLicense"),
            F("category_support", "CategorySupport"),
            F("category_custom", "CategoryCustom"),
            F("help_title", "HelpTitle"),
            F("help_text", "HelpText", "textarea"),
        ],
        lists: [{key: "items", labelKey: "magazine.landingListItems", max: 30,
                 fields: [
                     F("question", "Question"),
                     F("answer", "Answer", "textarea"),
                     F("category", "Category", "faqCategory"),
                     F("enabled", "Enabled", "checkbox"),
                 ],
                 blank: {question: "", answer: "", category: "license",
                         enabled: true}}],
    },
    footer: {
        titleKey: "magazine.landingFooterTitle",
        fields: [
            F("about", "About", "textarea"),
            F("links_title", "LinksTitle"),
            F("services_title", "ServicesTitle"),
            F("contact_title", "ContactTitle"),
            F("contact_text", "ContactText", "textarea"),
            F("trust_1", "Trust1"), F("trust_2", "Trust2"),
            F("trust_note", "TrustNote"), F("rights", "Rights"),
            F("no_ai", "NoAi", "textarea"),
        ],
        lists: [
            {key: "quick_links", labelKey: "magazine.landingListQuickLinks",
             max: 10, fields: LINK_FIELDS,
             blank: {label: "", href: "#", enabled: true}},
            {key: "service_links", labelKey: "magazine.landingListServiceLinks",
             max: 10, fields: LINK_FIELDS,
             blank: {label: "", href: "#solutions", enabled: true}},
        ],
    },
};

export default function LandingContentEditor({section}) {
    const {t, lang: uiLang} = useLanguage();
    const {toast} = useToast();
    const schema = SCHEMAS[section];
    const canWrite = hasPermission("magazine:write");
    const canPublish = hasPermission("magazine:publish");
    const [editLang, setEditLang] = useState(uiLang === "en" ? "en" : "fa");
    const [tab, setTab] = useState("edit");
    const [form, setForm] = useState(() =>
        seedLandingSection(section, uiLang === "en" ? "en" : "fa"));
    const [entry, setEntry] = useState({published: null, draft: null});
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [confirm, setConfirm] = useState(null);
    const dir = editLang === "fa" ? "rtl" : "ltr";

    const applyEntry = useCallback((data, forLang) => {
        setEntry({published: data?.published || null,
                  draft: data?.draft || null});
        setForm(normalizeLandingSection(
            section, data?.draft || data?.published, forLang));
        setDirty(false);
    }, [section]);

    const load = useCallback((forLang) => {
        setLoading(true);
        get(`/magazine/landing/${section}/${forLang}`)
            .then((data) => applyEntry(data, forLang))
            .catch((err) => {
                applyEntry(null, forLang);
                toast.error(err.message || t("magazine.legalSaveFailed"));
            })
            .finally(() => setLoading(false));
    }, [section, applyEntry, t, toast]);

    useEffect(() => { load(editLang); }, [editLang, load]);

    const update = (patch) => {
        setForm((prev) => ({...prev, ...patch}));
        setDirty(true);
    };
    const updateItem = (listKey, index, patch) => {
        setForm((prev) => ({
            ...prev,
            [listKey]: (prev[listKey] || []).map((item, i) =>
                i === index ? {...item, ...patch} : item),
        }));
        setDirty(true);
    };
    const moveItem = (listKey, index, delta) => {
        setForm((prev) => {
            const list = [...(prev[listKey] || [])];
            const target = index + delta;
            if (target < 0 || target >= list.length) return prev;
            [list[index], list[target]] = [list[target], list[index]];
            return {...prev, [listKey]: list};
        });
        setDirty(true);
    };
    const removeItem = (listKey, index) => {
        setForm((prev) => ({
            ...prev,
            [listKey]: (prev[listKey] || []).filter((_, i) => i !== index),
        }));
        setDirty(true);
    };
    const addItem = (list) => {
        setForm((prev) => ({
            ...prev,
            [list.key]: [...(prev[list.key] || []), {...list.blank}],
        }));
        setDirty(true);
    };

    const run = async (action, successKey) => {
        setSaving(true);
        try {
            const data = await action();
            applyEntry(data, editLang);
            toast.success(t(successKey));
        } catch (err) {
            toast.error(err.message || t("magazine.legalSaveFailed"));
        } finally {
            setSaving(false);
            setConfirm(null);
        }
    };
    const saveDraft = () => run(
        () => put(`/magazine/landing/${section}/${editLang}`, form),
        "magazine.legalDraftSaved");
    const publish = () => run(
        () => post(`/magazine/landing/${section}/${editLang}/publish`, form),
        "magazine.legalPublished");
    const discard = () => run(
        () => post(`/magazine/landing/${section}/${editLang}/discard-draft`, {}),
        "magazine.legalDraftDiscarded");
    const reset = () => run(
        () => post(`/magazine/landing/${section}/${editLang}/reset`, {}),
        "magazine.legalResetDone");

    const status = entry.draft
        ? {cls: "is-draft", label: t("magazine.legalStatusDraft")}
        : entry.published
            ? {cls: "", label: t("magazine.legalStatusPublished")}
            : {cls: "is-seed", label: t("magazine.legalStatusSeed")};
    const updatedLabel = entry.published?.updated_at
        ? new Intl.DateTimeFormat(uiLang === "fa" ? "fa-IR" : "en-GB",
            {dateStyle: "long", timeStyle: "short"})
            .format(new Date(entry.published.updated_at))
        : null;

    const renderField = (field, value, onChange) => {
        const label = t(field.label);
        if (field.type === "checkbox") {
            return (
                <label className="landing-check" key={field.key}>
                    <input type="checkbox" checked={value !== false}
                           disabled={!canWrite}
                           onChange={(e) => onChange(e.target.checked)} />
                    <span>{label}</span>
                </label>
            );
        }
        let control;
        if (field.type === "textarea" || field.type === "lines") {
            control = (
                <textarea rows={field.type === "lines" ? 3 : 3}
                          value={field.type === "lines"
                              ? (Array.isArray(value) ? value.join("\n") : "")
                              : (value || "")}
                          disabled={!canWrite}
                          onChange={(e) => onChange(field.type === "lines"
                              ? e.target.value.split("\n")
                              : e.target.value)} />
            );
        } else if (field.type === "icon" || field.type === "scene"
                   || field.type === "faqCategory") {
            const options = field.type === "icon" ? LANDING_ICONS
                : field.type === "scene"
                    ? ["modules", "templates", "enterprise", "websites"]
                    : ["license", "support", "custom"];
            control = (
                <select value={value || options[0]} disabled={!canWrite}
                        onChange={(e) => onChange(e.target.value)}>
                    {options.map((option) => (
                        <option key={option} value={option}>{option}</option>
                    ))}
                </select>
            );
        } else if (field.type === "number") {
            control = (
                <input type="number" min="0" max="60" value={value ?? 6}
                       disabled={!canWrite}
                       onChange={(e) => onChange(Number(e.target.value))} />
            );
        } else {
            control = (
                <input type="text" value={value || ""} disabled={!canWrite}
                       onChange={(e) => onChange(e.target.value)} />
            );
        }
        return (
            <label className="legal-field" key={field.key}>
                <span>{label}</span>
                {control}
            </label>
        );
    };

    const previewItems = schema.lists.flatMap((list) =>
        (form[list.key] || []).map((item) => ({list, item})));

    return (
        <div className="legal-admin">
            <div className="legal-admin-head">
                <div className="legal-admin-head-text">
                    <h1>{t(schema.titleKey)}</h1>
                    <p>{t("magazine.landingSubtitle")}</p>
                </div>
                <div className="legal-admin-actions">
                    <a className="btn-ghost btn-small" target="_blank"
                       rel="noreferrer" href="/">
                        <ExternalLink size={14} aria-hidden="true" />
                        {t("magazine.legalViewPublic")}
                    </a>
                    {canWrite && (
                        <button type="button" className="btn-ghost btn-small"
                                disabled={saving || loading || !dirty}
                                onClick={saveDraft}>
                            <Save size={14} aria-hidden="true" />
                            {t("magazine.legalSaveDraft")}
                        </button>
                    )}
                    {canPublish && (
                        <button type="button" className="btn-small"
                                disabled={saving || loading}
                                onClick={publish}>
                            <Send size={14} aria-hidden="true" />
                            {t("magazine.legalPublish")}
                        </button>
                    )}
                </div>
            </div>

            <div className="legal-status" role="status">
                <span className={`legal-status-dot ${status.cls}`} />
                <strong>{status.label}</strong>
                {updatedLabel && (
                    <small>{t("magazine.legalLastUpdated")}: {updatedLabel}</small>
                )}
                {dirty && <span className="legal-unsaved">
                    {t("magazine.legalUnsaved")}</span>}
                {!canWrite && <small>{t("magazine.legalReadOnly")}</small>}
            </div>

            <div className="legal-lang-tabs" role="tablist">
                {[["fa", t("magazine.legalLangFa")],
                  ["en", t("magazine.legalLangEn")]].map(([code, label]) => (
                    <button key={code} type="button" role="tab"
                            aria-selected={editLang === code}
                            className={`legal-lang-tab${editLang === code ? " is-active" : ""}`}
                            onClick={() => { setEditLang(code); setTab("edit"); }}>
                        {label}
                    </button>
                ))}
                <span style={{flex: 1}} />
                {[["edit", t("magazine.legalEditTab"), Pencil],
                  ["preview", t("magazine.legalPreview"), Eye]]
                    .map(([code, label, Icon]) => (
                        <button key={code} type="button" role="tab"
                                aria-selected={tab === code}
                                className={`legal-lang-tab${tab === code ? " is-active" : ""}`}
                                onClick={() => setTab(code)}>
                            <Icon size={14} aria-hidden="true" /> {label}
                        </button>
                    ))}
            </div>

            {loading ? <p>{t("common.loading")}</p>
             : tab === "preview" ? (
                <div className="landing-preview" dir={dir}>
                    <p className="landing-preview-note">
                        {t("magazine.landingPreviewNote")}
                    </p>
                    {(form.title || form.consult_title) && (
                        <div className="landing-preview-hero">
                            <h2>{form.title || form.consult_title}</h2>
                            {(form.subtitle || form.consult_sub) && (
                                <p>{form.subtitle || form.consult_sub}</p>
                            )}
                        </div>
                    )}
                    <div className="landing-preview-grid">
                        {previewItems.map(({item}, i) => (
                            <article key={i}
                                     className={`landing-preview-card${item.enabled === false ? " is-hidden" : ""}`}>
                                <h3>{item.title || item.question || item.label
                                     || item.tab || item.role || "—"}</h3>
                                <p>{item.description || item.answer || item.text
                                    || item.href || ""}</p>
                                {item.enabled === false && (
                                    <span>{t("magazine.landingHidden")}</span>
                                )}
                            </article>
                        ))}
                    </div>
                </div>
             ) : (
                <>
                    {schema.fields.length > 0 && (
                        <section className="legal-card" dir={dir}>
                            <div className="landing-fields">
                                {schema.fields.map((field) => renderField(
                                    field, form[field.key],
                                    (value) => update({[field.key]: value})))}
                            </div>
                        </section>
                    )}
                    {schema.lists.map((list) => (
                        <section className="legal-card" dir={dir} key={list.key}>
                            <div className="landing-list-head">
                                <h2>{t(list.labelKey)}</h2>
                                {canWrite && (form[list.key] || []).length < list.max && (
                                    <button type="button"
                                            className="btn-ghost btn-small"
                                            onClick={() => addItem(list)}>
                                        <Plus size={14} aria-hidden="true" />
                                        {t("magazine.landingAddItem")}
                                    </button>
                                )}
                            </div>
                            <div className="landing-items">
                                {(form[list.key] || []).map((item, index) => (
                                    <div className="landing-item" key={index}>
                                        <div className="landing-item-head">
                                            <strong>
                                                {fmt(t("magazine.landingItem"),
                                                     {count: num(index + 1, uiLang)})}
                                            </strong>
                                            {canWrite && (
                                                <span className="landing-item-actions">
                                                    <button type="button"
                                                            aria-label={t("magazine.landingMoveUp")}
                                                            disabled={index === 0}
                                                            onClick={() => moveItem(list.key, index, -1)}>
                                                        <ArrowUp size={15} />
                                                    </button>
                                                    <button type="button"
                                                            aria-label={t("magazine.landingMoveDown")}
                                                            disabled={index === (form[list.key] || []).length - 1}
                                                            onClick={() => moveItem(list.key, index, 1)}>
                                                        <ArrowDown size={15} />
                                                    </button>
                                                    <button type="button"
                                                            aria-label={t("magazine.landingRemoveItem")}
                                                            onClick={() => removeItem(list.key, index)}>
                                                        <Trash2 size={15} />
                                                    </button>
                                                </span>
                                            )}
                                        </div>
                                        <div className="landing-fields">
                                            {list.fields.map((field) => renderField(
                                                field, item[field.key],
                                                (value) => updateItem(
                                                    list.key, index,
                                                    {[field.key]: value})))}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </section>
                    ))}
                    <div className="landing-danger">
                        {canWrite && entry.draft && (
                            <button type="button" className="btn-ghost btn-small"
                                    disabled={saving}
                                    onClick={() => setConfirm("discard")}>
                                <Trash2 size={14} aria-hidden="true" />
                                {t("magazine.legalDiscardDraft")}
                            </button>
                        )}
                        {canPublish && (entry.published || entry.draft) && (
                            <button type="button" className="btn-ghost btn-small"
                                    disabled={saving}
                                    onClick={() => setConfirm("reset")}>
                                <RotateCcw size={14} aria-hidden="true" />
                                {t("magazine.legalReset")}
                            </button>
                        )}
                    </div>
                </>
             )}

            {confirm && (
                <ConfirmModal
                    open={confirm !== null}
                    title={confirm === "reset"
                        ? t("magazine.legalReset")
                        : t("magazine.legalDiscardDraft")}
                    message={confirm === "reset"
                        ? t("magazine.legalResetConfirm")
                        : t("magazine.legalDiscardConfirm")}
                    confirmLabel={confirm === "reset"
                        ? t("magazine.legalReset")
                        : t("magazine.legalDiscardDraft")}
                    cancelLabel={t("common.cancel")}
                    onConfirm={confirm === "reset" ? reset : discard}
                    onCancel={() => setConfirm(null)}
                />
            )}
        </div>
    );
}
