"use client";
// Admin legal pages editor (2026-12-17): /admin/magazine/privacy
// (سیاست حریم خصوصی) and /admin/magazine/terms (قوانین و شرایط
// ارائه خدمات). Edits the public /privacy-policy and
// /terms-of-service content per language (fa/en): title, intro,
// search description, highlight cards and the rich-text body.
// Draft (magazine:write) -> preview -> publish (magazine:publish);
// the backend sanitizes HTML on save and audit-logs every change.
// Until the first publish, the editor is seeded from the built-in
// copy the public page currently serves.
import React, {useCallback, useEffect, useMemo, useState} from "react";
import {ExternalLink, Eye, Pencil, RotateCcw, Save, Send, Trash2}
    from "lucide-react";
import {useLanguage} from "../i18n";
import {get, post, put} from "../utils/api";
import {hasPermission} from "../utils/auth";
import {legalSeedPage, sanitizeLegalHtml} from "../utils/legal";
import {useToast} from "../components/Toast";
import ConfirmModal from "../components/ConfirmModal";
import RichTextEditor from "../components/RichTextEditor";
import "../styles/Legal.css";
import "../styles/LegalEditor.css";

const PUBLIC_PATH = {privacy: "/privacy-policy", terms: "/terms-of-service"};

function normalizePage(page, kind, lang) {
    const seed = legalSeedPage(kind, lang);
    if (!page) return seed;
    const highlights = [0, 1, 2].map((i) =>
        (page.highlights && page.highlights[i])
            ? [page.highlights[i][0] || "", page.highlights[i][1] || ""]
            : (seed.highlights[i] || ["", ""]));
    return {
        title: page.title || seed.title,
        lead: page.lead || "",
        meta: page.meta || "",
        highlights,
        html: page.html || seed.html,
    };
}

export default function LegalEditor({kind}) {
    const {t, lang: uiLang} = useLanguage();
    const {toast} = useToast();
    const canWrite = hasPermission("magazine:write");
    const canPublish = hasPermission("magazine:publish");
    const [editLang, setEditLang] = useState(uiLang === "en" ? "en" : "fa");
    const [tab, setTab] = useState("edit");
    const [form, setForm] = useState(() =>
        normalizePage(null, kind, uiLang === "en" ? "en" : "fa"));
    const [entry, setEntry] = useState({published: null, draft: null});
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [confirm, setConfirm] = useState(null); // reset|discard

    const title = kind === "privacy"
        ? t("magazine.legalPrivacyTitle") : t("magazine.legalTermsTitle");
    const dir = editLang === "fa" ? "rtl" : "ltr";

    const applyEntry = useCallback((data, forLang) => {
        setEntry({
            published: data?.published || null,
            draft: data?.draft || null,
        });
        setForm(normalizePage(data?.draft || data?.published, kind, forLang));
        setDirty(false);
    }, [kind]);

    const load = useCallback((forLang) => {
        setLoading(true);
        get(`/magazine/legal/${kind}/${forLang}`)
            .then((data) => applyEntry(data, forLang))
            .catch((err) => {
                // Backend unreachable (e.g. older server): seed the
                // editor from the built-in copy so the text is
                // still visible; saving will surface the error.
                applyEntry(null, forLang);
                toast.error(err.message || t("magazine.legalSaveFailed"));
            })
            .finally(() => setLoading(false));
    }, [kind, applyEntry, t, toast]);

    useEffect(() => { load(editLang); }, [editLang, load]);

    const update = (patch) => {
        setForm((prev) => ({...prev, ...patch}));
        setDirty(true);
    };

    const payload = useMemo(() => ({
        title: form.title.trim(),
        lead: form.lead,
        meta: form.meta,
        highlights: form.highlights.filter(([a, b]) => a.trim() || b.trim()),
        html: sanitizeLegalHtml(form.html),
    }), [form]);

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
        }
    };

    const saveDraft = () => run(
        () => put(`/magazine/legal/${kind}/${editLang}`, payload),
        "magazine.legalDraftSaved");
    const publish = () => run(
        () => post(`/magazine/legal/${kind}/${editLang}/publish`, payload),
        "magazine.legalPublished");
    const discard = () => run(
        () => post(`/magazine/legal/${kind}/${editLang}/discard-draft`, {}),
        "magazine.legalDraftDiscarded");
    const reset = () => run(
        () => post(`/magazine/legal/${kind}/${editLang}/reset`, {}),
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

    return (
        <div className="legal-admin">
            <div className="legal-admin-head">
                <div className="legal-admin-head-text">
                    <h1>{title}</h1>
                    <p>{t("magazine.legalSubtitle")}</p>
                </div>
                <div className="legal-admin-actions">
                    <a className="btn-ghost btn-small" target="_blank"
                       rel="noreferrer" href={PUBLIC_PATH[kind]}>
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
                                disabled={saving || loading || !payload.title}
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
                {dirty && (
                    <span className="legal-unsaved">
                        {t("magazine.legalUnsaved")}
                    </span>
                )}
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

            {loading ? (
                <p>{t("common.loading")}</p>
            ) : tab === "preview" ? (
                <div className="legal-preview" dir={dir}>
                    <div className="legal-preview-hero">
                        <h2>{form.title}</h2>
                        <p>{form.lead}</p>
                    </div>
                    {form.highlights.some(([a, b]) => a || b) && (
                        <div className="legal-preview-cards">
                            {form.highlights.filter(([a, b]) => a || b)
                                .map(([a, b], i) => (
                                    <div key={i} className="legal-preview-card">
                                        <h3>{a}</h3><p>{b}</p>
                                    </div>
                                ))}
                        </div>
                    )}
                    <div className="legal-preview-body">
                        <div className="legal-rich"
                             dangerouslySetInnerHTML={{
                                 __html: sanitizeLegalHtml(form.html),
                             }} />
                    </div>
                </div>
            ) : (
                <>
                    <section className="legal-card" dir={dir}>
                        <label className="legal-field">
                            <span>{t("magazine.legalTitleField")}</span>
                            <input type="text" value={form.title}
                                   disabled={!canWrite} maxLength={200}
                                   onChange={(e) => update({title: e.target.value})} />
                        </label>
                        <label className="legal-field">
                            <span>{t("magazine.legalLeadField")}</span>
                            <textarea rows={3} value={form.lead}
                                      disabled={!canWrite} maxLength={2000}
                                      onChange={(e) => update({lead: e.target.value})} />
                        </label>
                        <label className="legal-field">
                            <span>{t("magazine.legalMetaField")}</span>
                            <textarea rows={2} value={form.meta}
                                      disabled={!canWrite} maxLength={500}
                                      onChange={(e) => update({meta: e.target.value})} />
                            <small>{t("magazine.legalMetaHint")}</small>
                        </label>
                        <div className="legal-field">
                            <span>{t("magazine.legalHighlights")}</span>
                            <div className="legal-highlights-grid">
                                {form.highlights.map(([a, b], i) => (
                                    <div key={i} className="legal-highlight-box">
                                        <label className="legal-field">
                                            <span>{t("magazine.legalHighlightTitle")}</span>
                                            <input type="text" value={a}
                                                   disabled={!canWrite} maxLength={120}
                                                   onChange={(e) => {
                                                       const next = form.highlights.map(
                                                           (pair, j) => j === i
                                                               ? [e.target.value, pair[1]] : pair);
                                                       update({highlights: next});
                                                   }} />
                                        </label>
                                        <label className="legal-field">
                                            <span>{t("magazine.legalHighlightText")}</span>
                                            <textarea rows={2} value={b}
                                                      disabled={!canWrite} maxLength={500}
                                                      onChange={(e) => {
                                                          const next = form.highlights.map(
                                                              (pair, j) => j === i
                                                                  ? [pair[0], e.target.value] : pair);
                                                          update({highlights: next});
                                                      }} />
                                        </label>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </section>

                    <section className="legal-card">
                        <div className="legal-field">
                            <span>{t("magazine.legalBody")}</span>
                        </div>
                        <RichTextEditor
                            value={form.html}
                            dir={dir}
                            t={t}
                            disabled={!canWrite}
                            ariaLabel={t("magazine.legalBody")}
                            onChange={(html) => update({html})}
                        />
                    </section>

                    <div className="legal-admin-actions">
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
                        <span style={{flex: 1}} />
                        {canWrite && (
                            <button type="button" className="btn-ghost btn-small"
                                    disabled={saving || !dirty} onClick={saveDraft}>
                                <Save size={14} aria-hidden="true" />
                                {t("magazine.legalSaveDraft")}
                            </button>
                        )}
                        {canPublish && (
                            <button type="button" className="btn-small"
                                    disabled={saving || !payload.title}
                                    onClick={publish}>
                                <Send size={14} aria-hidden="true" />
                                {t("magazine.legalPublish")}
                            </button>
                        )}
                    </div>
                </>
            )}

            <ConfirmModal
                open={confirm !== null}
                title={confirm === "reset"
                    ? t("magazine.legalReset") : t("magazine.legalDiscardDraft")}
                message={confirm === "reset"
                    ? t("magazine.legalResetConfirm")
                    : t("magazine.legalDiscardConfirm")}
                confirmLabel={confirm === "reset"
                    ? t("magazine.legalReset") : t("magazine.legalDiscardDraft")}
                onCancel={() => setConfirm(null)}
                onConfirm={() => {
                    const action = confirm;
                    setConfirm(null);
                    if (action === "reset") reset(); else discard();
                }}
            />
        </div>
    );
}
