"use client";
// Admin magazine (مدیریت مجله): articles list + editor popup
// (content / cover+SEO / publishing tabs), categories, tags and the
// comment moderation queue. Permissions: magazine:read views,
// magazine:write edits + moderates, magazine:publish publishes —
// the backend enforces all of it; the UI only hides what the role
// cannot do. Reading time is measured automatically server-side
// (the editor shows a live estimate from the same formula).
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {Eye, Pencil, Plus, Star, Trash2} from "lucide-react";
import {useLanguage} from "../i18n";
import {del, get, post, postForm, put} from "../utils/api";
import {hasPermission} from "../utils/auth";
import {DEMO_MODE} from "../config";
import {formatDate} from "../utils/format";
import {estimateReadingTime, fmt, num, renderMarkdownPreview} from "../utils/magazine";
import {useToast} from "../components/Toast";
import Modal from "../components/Modal";
import ConfirmModal from "../components/ConfirmModal";
import EmptyState from "../components/EmptyState";
import DatePicker from "../components/DatePicker";
import "../styles/Magazine.css";

const emptyForm = {
    id: null, title: "", slug: "", excerpt: "", body: "", language: "fa",
    status: "draft", is_featured: false, cover_url: "", cover_alt: "",
    seo_title: "", seo_description: "", category_id: "", tag_ids: [],
    new_tags: "", publish_date: "", publish_time: "09:00",
};

function toLocalParts(iso) {
    if (!iso) return {date: "", time: "09:00"};
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return {date: "", time: "09:00"};
    const pad = (n) => String(n).padStart(2, "0");
    return {
        date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    };
}

function Magazine() {
    const {t, lang} = useLanguage();
    const {toast} = useToast();
    const canWrite = hasPermission("magazine:write");
    const canPublish = hasPermission("magazine:publish");
    const [tab, setTab] = useState("articles");
    const [articles, setArticles] = useState([]);
    const [totalPages, setTotalPages] = useState(1);
    const [page, setPage] = useState(1);
    const [search, setSearch] = useState("");
    const [statusFilter, setStatusFilter] = useState("");
    const [categories, setCategories] = useState([]);
    const [tags, setTags] = useState([]);
    const [stats, setStats] = useState(null);
    const [loading, setLoading] = useState(true);
    const [editorOpen, setEditorOpen] = useState(false);
    const [editorTab, setEditorTab] = useState("content");
    const [form, setForm] = useState(emptyForm);
    const [showPreview, setShowPreview] = useState(false);
    const [saving, setSaving] = useState(false);
    const [pendingDelete, setPendingDelete] = useState(null);
    const bodyRef = useRef(null);

    const [categoryForm, setCategoryForm] = useState(null);
    const [tagForm, setTagForm] = useState(null);
    const [comments, setComments] = useState([]);
    const [commentStatus, setCommentStatus] = useState("pending");
    const [commentPages, setCommentPages] = useState(1);
    const [commentPage, setCommentPage] = useState(1);

    const loadArticles = useCallback(() => {
        const params = new URLSearchParams({page: String(page), page_size: "20"});
        if (search.trim()) params.set("search", search.trim());
        if (statusFilter) params.set("status", statusFilter);
        setLoading(true);
        get(`/magazine/articles?${params.toString()}`)
            .then((data) => {
                setArticles(Array.isArray(data?.items) ? data.items : []);
                setTotalPages(data?.total_pages || 1);
            })
            .catch((err) => toast.error(err.message || t("common.failedFetch")))
            .finally(() => setLoading(false));
    }, [page, search, statusFilter, t, toast]);

    const loadMeta = useCallback(() => {
        get("/magazine/categories").then((d) => setCategories(Array.isArray(d) ? d : [])).catch(() => {});
        get("/magazine/tags").then((d) => setTags(Array.isArray(d) ? d : [])).catch(() => {});
        get("/magazine/stats").then(setStats).catch(() => {});
    }, []);

    const loadComments = useCallback(() => {
        const params = new URLSearchParams({
            page: String(commentPage), page_size: "20",
        });
        if (commentStatus) params.set("status", commentStatus);
        get(`/magazine/comments?${params.toString()}`)
            .then((data) => {
                setComments(Array.isArray(data?.items) ? data.items : []);
                setCommentPages(data?.total_pages || 1);
            })
            .catch((err) => toast.error(err.message || t("common.failedFetch")));
    }, [commentPage, commentStatus, t, toast]);

    useEffect(loadArticles, [loadArticles]);
    useEffect(loadMeta, [loadMeta]);
    useEffect(() => { if (tab === "comments") loadComments(); }, [tab, loadComments]);

    const estimate = useMemo(
        () => estimateReadingTime(form.body, form.language),
        [form.body, form.language]);

    const openEditor = (article) => {
        if (article) {
            const parts = toLocalParts(article.published_at);
            setForm({
                id: article.id, title: article.title || "",
                slug: article.slug || "", excerpt: article.excerpt || "",
                body: article.body || "", language: article.language || "fa",
                status: article.status || "draft",
                is_featured: Boolean(article.is_featured),
                cover_url: article.cover_url || "",
                cover_alt: article.cover_alt || "",
                seo_title: article.seo_title || "",
                seo_description: article.seo_description || "",
                category_id: article.category_id || "",
                tag_ids: (article.tags || []).map((tag) => tag.id),
                new_tags: "",
                publish_date: parts.date, publish_time: parts.time,
            });
        } else {
            setForm({...emptyForm, language: lang === "en" ? "en" : "fa"});
        }
        setEditorTab("content");
        setShowPreview(false);
        setEditorOpen(true);
    };

    const insertMarkdown = (before, after = "", placeholder = "") => {
        const el = bodyRef.current;
        const start = el ? el.selectionStart : form.body.length;
        const end = el ? el.selectionEnd : form.body.length;
        const selected = form.body.slice(start, end) || placeholder;
        const next = form.body.slice(0, start) + before + selected + after
            + form.body.slice(end);
        setForm((f) => ({...f, body: next}));
        requestAnimationFrame(() => {
            if (el) {
                el.focus();
                el.setSelectionRange(start + before.length,
                                     start + before.length + selected.length);
            }
        });
    };

    const uploadCover = async (file) => {
        if (!file) return;
        try {
            if (DEMO_MODE) {
                // Demo has no server: keep the cover as a data URL.
                const dataUrl = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = reject;
                    reader.readAsDataURL(file);
                });
                setForm((f) => ({...f, cover_url: String(dataUrl)}));
            } else {
                const formData = new FormData();
                formData.append("file", file);
                const data = await postForm("/magazine/cover", formData);
                setForm((f) => ({...f, cover_url: data.url}));
            }
        } catch (err) {
            toast.error(err.message || t("common.error"));
        }
    };

    const saveArticle = async (statusOverride) => {
        const status = statusOverride || form.status;
        if (!form.title.trim()) { toast.error(t("magazine.articleTitle")); return; }
        if (form.cover_url && !form.cover_alt.trim()) {
            toast.error(t("magazine.coverAltHint"));
            setEditorTab("seo");
            return;
        }
        let publishedAt = null;
        if (status === "scheduled" || (status === "published" && form.publish_date)) {
            if (!form.publish_date) {
                toast.error(t("magazine.publishAt"));
                setEditorTab("publish");
                return;
            }
            publishedAt = new Date(
                `${form.publish_date}T${form.publish_time || "09:00"}:00`).toISOString();
        }
        const payload = {
            title: form.title.trim(),
            slug: form.slug.trim() || null,
            excerpt: form.excerpt.trim() || null,
            body: form.body,
            language: form.language,
            status,
            is_featured: form.is_featured,
            cover_url: form.cover_url.trim() || null,
            cover_alt: form.cover_alt.trim() || null,
            seo_title: form.seo_title.trim() || null,
            seo_description: form.seo_description.trim() || null,
            category_id: form.category_id ? Number(form.category_id) : null,
            tag_ids: form.tag_ids,
            new_tags: form.new_tags.split(",").map((s) => s.trim()).filter(Boolean),
            published_at: publishedAt,
        };
        setSaving(true);
        try {
            if (form.id) await put(`/magazine/articles/${form.id}`, payload);
            else await post("/magazine/articles", payload);
            toast.success(t("magazine.saved"));
            setEditorOpen(false);
            loadArticles();
            loadMeta();
        } catch (err) {
            toast.error(err.message || t("common.error"));
        } finally { setSaving(false); }
    };

    const quickPublish = async (article) => {
        try {
            await post(`/magazine/articles/${article.id}/publish`, {});
            toast.success(t("magazine.published"));
            loadArticles(); loadMeta();
        } catch (err) { toast.error(err.message || t("common.error")); }
    };
    const quickUnpublish = async (article) => {
        try {
            await post(`/magazine/articles/${article.id}/unpublish`, {});
            toast.success(t("magazine.unpublished"));
            loadArticles(); loadMeta();
        } catch (err) { toast.error(err.message || t("common.error")); }
    };

    const saveCategory = async () => {
        try {
            const payload = {
                name: categoryForm.name.trim(),
                slug: categoryForm.slug.trim() || null,
                description: categoryForm.description.trim() || null,
                color: categoryForm.color || "#C1165E",
                sort_order: Number(categoryForm.sort_order) || 0,
            };
            if (categoryForm.id) await put(`/magazine/categories/${categoryForm.id}`, payload);
            else await post("/magazine/categories", payload);
            toast.success(t("magazine.categorySaved"));
            setCategoryForm(null);
            loadMeta();
        } catch (err) { toast.error(err.message || t("common.error")); }
    };
    const saveTag = async () => {
        try {
            const payload = {
                name: tagForm.name.trim(),
                slug: tagForm.slug.trim() || null,
            };
            if (tagForm.id) await put(`/magazine/tags/${tagForm.id}`, payload);
            else await post("/magazine/tags", payload);
            toast.success(t("magazine.tagSaved"));
            setTagForm(null);
            loadMeta();
        } catch (err) { toast.error(err.message || t("common.error")); }
    };

    const moderate = async (comment, status) => {
        try {
            await post(`/magazine/comments/${comment.id}/moderate`, {status});
            toast.success(t("magazine.commentModerated"));
            loadComments(); loadMeta();
        } catch (err) { toast.error(err.message || t("common.error")); }
    };

    const statusLabel = (status) => t(
        status === "published" ? "magazine.statusPublished"
            : status === "scheduled" ? "magazine.statusScheduled"
                : "magazine.statusDraft");
    const commentStatusLabel = (status) => t(
        status === "approved" ? "magazine.moderateApproved"
            : status === "rejected" ? "magazine.moderateRejected"
                : status === "spam" ? "magazine.moderateSpam"
                    : "magazine.moderatePending");

    return (
        <div className="page-enter">
            <h1 className="gradient-text">{t("magazine.adminTitle")}</h1>
            {stats && (
                <div className="mag-stats">
                    <div className="mag-stat">
                        <strong>{num((stats.articles?.published || 0)
                            + (stats.articles?.draft || 0)
                            + (stats.articles?.scheduled || 0), lang)}</strong>
                        <span>{t("magazine.statsArticles")}</span>
                    </div>
                    <div className="mag-stat">
                        <strong>{num(stats.articles?.published || 0, lang)}</strong>
                        <span>{t("magazine.statusPublished")}</span>
                    </div>
                    <div className="mag-stat">
                        <strong>{num(stats.comments?.pending || 0, lang)}</strong>
                        <span>{t("magazine.moderatePending")}</span>
                    </div>
                    <div className="mag-stat">
                        <strong>{num(stats.views || 0, lang)}</strong>
                        <span>{t("magazine.statsViews")}</span>
                    </div>
                </div>
            )}
            <div className="mag-admin-tabs" role="tablist">
                {[
                    ["articles", t("magazine.articles")],
                    ["categories", t("magazine.categories")],
                    ["tags", t("magazine.tags")],
                    ["comments", `${t("magazine.moderation")}${stats?.comments?.pending ? ` (${num(stats.comments.pending, lang)})` : ""}`],
                ].map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={tab === id}
                            className={`mag-chip${tab === id ? " is-active" : ""}`}
                            onClick={() => setTab(id)}>{label}</button>
                ))}
            </div>

            {tab === "articles" && (
                <>
                    <div className="toolbar">
                        {canWrite && (
                            <button type="button" onClick={() => openEditor(null)}>
                                <Plus size={16} aria-hidden="true" />{t("magazine.newArticle")}
                            </button>
                        )}
                        <input autoComplete="off" name="lmp-search" data-lpignore="true" data-1p-ignore="true" type="search" value={search} placeholder={t("magazine.searchPlaceholder")}
                               aria-label={t("magazine.searchPlaceholder")}
                               onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
                        <select value={statusFilter} aria-label={t("magazine.status")}
                                onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}>
                            <option value="">{t("magazine.allStatuses")}</option>
                            <option value="draft">{t("magazine.statusDraft")}</option>
                            <option value="published">{t("magazine.statusPublished")}</option>
                            <option value="scheduled">{t("magazine.statusScheduled")}</option>
                        </select>
                    </div>
                    {loading && <p className="mag-state">{t("common.loading")}</p>}
                    {!loading && articles.length === 0 && (
                        <EmptyState title={t("magazine.emptyAdmin")} />
                    )}
                    {!loading && articles.length > 0 && (
                        <div className="mag-admin-table-wrap">
                            <table className="mag-admin-table">
                                <thead>
                                    <tr>
                                        <th>{t("magazine.articleTitle")}</th>
                                        <th>{t("magazine.category")}</th>
                                        <th>{t("magazine.status")}</th>
                                        <th>{t("magazine.readingTime").replace("{count}", "")}</th>
                                        <th>{t("magazine.views").replace("{count}", "")}</th>
                                        <th>{t("magazine.comments")}</th>
                                        <th>{t("common.updatedAt")}</th>
                                        <th>{t("common.actions")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {articles.map((article) => (
                                        <tr key={article.id}>
                                            <td>
                                                <strong>{article.title}</strong>
                                                {article.is_featured && (
                                                    <> <Star size={14} aria-label={t("magazine.featuredBadge")} /></>
                                                )}
                                                <div><small dir="ltr">/magazine/article?slug={article.slug}</small></div>
                                            </td>
                                            <td>{article.category?.name || t("magazine.noCategory")}</td>
                                            <td>
                                                <span className={`mag-status mag-status-${article.status}`}>
                                                    {statusLabel(article.status)}
                                                </span>
                                                {article.published_at && (
                                                    <div><small>{formatDate(article.published_at, lang)}</small></div>
                                                )}
                                            </td>
                                            <td>{fmt(t("magazine.readingTime"),
                                                     {count: num(article.reading_time_minutes, lang)})}</td>
                                            <td>{num(article.view_count || 0, lang)}</td>
                                            <td>{num(article.comment_count || 0, lang)}</td>
                                            <td>{formatDate(article.updated_at, lang)}</td>
                                            <td>
                                                <div className="mag-row-actions">
                                                    {article.status === "published" && (
                                                        <a className="btn-ghost btn-small" target="_blank" rel="noreferrer"
                                                           href={`/magazine/article?slug=${encodeURIComponent(article.slug)}`}>
                                                            <Eye size={14} aria-hidden="true" />{t("magazine.viewPublic")}
                                                        </a>
                                                    )}
                                                    {canWrite && (
                                                        <button type="button" className="btn-ghost btn-small"
                                                                onClick={() => openEditor(article)}>
                                                            <Pencil size={14} aria-hidden="true" />{t("common.edit")}
                                                        </button>
                                                    )}
                                                    {canPublish && article.status === "draft" && (
                                                        <button type="button" className="btn-ghost btn-small"
                                                                onClick={() => quickPublish(article)}>
                                                            {t("magazine.publish")}
                                                        </button>
                                                    )}
                                                    {canPublish && article.status !== "draft" && (
                                                        <button type="button" className="btn-ghost btn-small"
                                                                onClick={() => quickUnpublish(article)}>
                                                            {t("magazine.unpublish")}
                                                        </button>
                                                    )}
                                                    {canWrite && (
                                                        <button type="button" className="btn-ghost btn-small btn-danger-ghost"
                                                                onClick={() => setPendingDelete(
                                                                    {kind: "article", id: article.id})}>
                                                            <Trash2 size={14} aria-hidden="true" />{t("common.delete")}
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {totalPages > 1 && (
                        <nav className="mag-pager" aria-label={t("common.pagination")}>
                            <button type="button" className="btn-ghost" disabled={page <= 1}
                                    onClick={() => setPage((p) => p - 1)}>{t("common.previous")}</button>
                            <span>{fmt(t("magazine.pageOf"),
                                       {page: num(page, lang), pages: num(totalPages, lang)})}</span>
                            <button type="button" className="btn-ghost" disabled={page >= totalPages}
                                    onClick={() => setPage((p) => p + 1)}>{t("common.next")}</button>
                        </nav>
                    )}
                </>
            )}

            {tab === "categories" && (
                <>
                    <div className="toolbar">
                        {canWrite && (
                            <button type="button" onClick={() => setCategoryForm(
                                {id: null, name: "", slug: "", description: "", color: "#C1165E", sort_order: 0})}>
                                <Plus size={16} aria-hidden="true" />{t("magazine.newCategory")}
                            </button>
                        )}
                    </div>
                    <div className="mag-admin-table-wrap">
                        <table className="mag-admin-table">
                            <thead><tr>
                                <th>{t("magazine.categoryName")}</th>
                                <th>{t("magazine.slug")}</th>
                                <th>{t("magazine.articles")}</th>
                                <th>{t("common.actions")}</th>
                            </tr></thead>
                            <tbody>
                                {categories.map((category) => (
                                    <tr key={category.id}>
                                        <td>
                                            <span className="mag-chip-dot"
                                                  style={{background: category.color, display: "inline-block"}} />
                                            {" "}<strong>{category.name}</strong>
                                            {category.description && <div><small>{category.description}</small></div>}
                                        </td>
                                        <td dir="ltr">{category.slug}</td>
                                        <td>{num(category.article_count || 0, lang)}</td>
                                        <td><div className="mag-row-actions">
                                            {canWrite && (
                                                <button type="button" className="btn-ghost btn-small"
                                                        onClick={() => setCategoryForm({
                                                            id: category.id, name: category.name,
                                                            slug: category.slug,
                                                            description: category.description || "",
                                                            color: category.color || "#C1165E",
                                                            sort_order: category.sort_order || 0,
                                                        })}>{t("common.edit")}</button>
                                            )}
                                            {canWrite && (
                                                <button type="button" className="btn-ghost btn-small btn-danger-ghost"
                                                        onClick={() => setPendingDelete(
                                                            {kind: "category", id: category.id})}>
                                                    {t("common.delete")}
                                                </button>
                                            )}
                                        </div></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}

            {tab === "tags" && (
                <>
                    <div className="toolbar">
                        {canWrite && (
                            <button type="button" onClick={() => setTagForm({id: null, name: "", slug: ""})}>
                                <Plus size={16} aria-hidden="true" />{t("magazine.newTag")}
                            </button>
                        )}
                    </div>
                    <div className="mag-chips">
                        {tags.map((tag) => (
                            <span key={tag.id} className="mag-chip">
                                {tag.name} ({num(tag.article_count || 0, lang)})
                                {canWrite && (
                                    <button type="button" className="btn-ghost btn-small"
                                            onClick={() => setTagForm(
                                                {id: tag.id, name: tag.name, slug: tag.slug})}>
                                        {t("common.edit")}
                                    </button>
                                )}
                                {canWrite && (
                                    <button type="button" className="btn-ghost btn-small btn-danger-ghost"
                                            onClick={() => setPendingDelete({kind: "tag", id: tag.id})}>
                                        {t("common.delete")}
                                    </button>
                                )}
                            </span>
                        ))}
                        {tags.length === 0 && <p className="mag-state">{t("common.noData")}</p>}
                    </div>
                </>
            )}

            {tab === "comments" && (
                <>
                    <div className="toolbar">
                        <select value={commentStatus} aria-label={t("magazine.status")}
                                onChange={(e) => { setCommentStatus(e.target.value); setCommentPage(1); }}>
                            <option value="pending">{t("magazine.moderatePending")}</option>
                            <option value="approved">{t("magazine.moderateApproved")}</option>
                            <option value="rejected">{t("magazine.moderateRejected")}</option>
                            <option value="spam">{t("magazine.moderateSpam")}</option>
                            <option value="">{t("magazine.allStatuses")}</option>
                        </select>
                        {stats?.comments?.pending > 0 && (
                            <span>{fmt(t("magazine.pendingCount"),
                                       {count: num(stats.comments.pending, lang)})}</span>
                        )}
                    </div>
                    {comments.length === 0 && <EmptyState title={t("common.noData")} />}
                    {comments.map((comment) => (
                        <article key={comment.id} className="mag-comment">
                            <div className="mag-comment-head">
                                <strong>{comment.author_name}</strong>
                                <span dir="ltr">{comment.author_email}</span>
                                <span className={`mag-status mag-status-${comment.status}`}>
                                    {commentStatusLabel(comment.status)}
                                </span>
                                <time dateTime={comment.created_at}>
                                    {formatDate(comment.created_at, lang)}
                                </time>
                            </div>
                            {comment.article_title && (
                                <div><small>{comment.article_title}</small></div>
                            )}
                            <p className="mag-comment-body">{comment.body}</p>
                            {canWrite && (
                                <div className="mag-comment-actions">
                                    {comment.status !== "approved" && (
                                        <button type="button" onClick={() => moderate(comment, "approved")}>
                                            {t("magazine.approve")}
                                        </button>
                                    )}
                                    {comment.status !== "rejected" && (
                                        <button type="button" onClick={() => moderate(comment, "rejected")}>
                                            {t("magazine.reject")}
                                        </button>
                                    )}
                                    {comment.status !== "spam" && (
                                        <button type="button" onClick={() => moderate(comment, "spam")}>
                                            {t("magazine.markSpam")}
                                        </button>
                                    )}
                                    {comment.status !== "pending" && (
                                        <button type="button" onClick={() => moderate(comment, "pending")}>
                                            {t("magazine.restorePending")}
                                        </button>
                                    )}
                                    <button type="button"
                                            onClick={() => setPendingDelete(
                                                {kind: "comment", id: comment.id})}>
                                        {t("common.delete")}
                                    </button>
                                </div>
                            )}
                        </article>
                    ))}
                    {commentPages > 1 && (
                        <nav className="mag-pager" aria-label={t("common.pagination")}>
                            <button type="button" className="btn-ghost" disabled={commentPage <= 1}
                                    onClick={() => setCommentPage((p) => p - 1)}>{t("common.previous")}</button>
                            <span>{fmt(t("magazine.pageOf"),
                                       {page: num(commentPage, lang), pages: num(commentPages, lang)})}</span>
                            <button type="button" className="btn-ghost" disabled={commentPage >= commentPages}
                                    onClick={() => setCommentPage((p) => p + 1)}>{t("common.next")}</button>
                        </nav>
                    )}
                </>
            )}

            {/* ---- article editor popup ---- */}
            <Modal open={editorOpen} wide
                   title={form.id ? t("magazine.editArticle") : t("magazine.newArticle")}
                   onClose={() => setEditorOpen(false)}>
                <div className="mag-editor">
                    <div className="mag-admin-tabs" role="tablist">
                        {[
                            ["content", t("magazine.editorTabContent")],
                            ["seo", t("magazine.editorTabSeo")],
                            ["publish", t("magazine.editorTabPublish")],
                        ].map(([id, label]) => (
                            <button key={id} type="button" role="tab" aria-selected={editorTab === id}
                                    className={`mag-chip${editorTab === id ? " is-active" : ""}`}
                                    onClick={() => setEditorTab(id)}>{label}</button>
                        ))}
                    </div>
                    {editorTab === "content" && (
                        <>
                            <div className="mag-field">
                                <label htmlFor="mag-title">{t("magazine.articleTitle")}</label>
                                <input id="mag-title" value={form.title} maxLength={300}
                                       onChange={(e) => setForm({...form, title: e.target.value})} />
                            </div>
                            <div className="mag-form-row">
                                <div className="mag-field">
                                    <label htmlFor="mag-category">{t("magazine.category")}</label>
                                    <select id="mag-category" value={form.category_id}
                                            onChange={(e) => setForm({...form, category_id: e.target.value})}>
                                        <option value="">{t("magazine.noCategory")}</option>
                                        {categories.map((c) => (
                                            <option key={c.id} value={c.id}>{c.name}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="mag-field">
                                    <label htmlFor="mag-language">{t("magazine.language")}</label>
                                    <select id="mag-language" value={form.language}
                                            onChange={(e) => setForm({...form, language: e.target.value})}>
                                        <option value="fa">{t("magazine.languageFa")}</option>
                                        <option value="en">{t("magazine.languageEn")}</option>
                                    </select>
                                </div>
                            </div>
                            <div className="mag-field">
                                <label>{t("magazine.tags")}</label>
                                <div className="mag-chips">
                                    {tags.map((tag) => {
                                        const active = form.tag_ids.includes(tag.id);
                                        return (
                                            <button key={tag.id} type="button"
                                                    className={`mag-chip${active ? " is-active" : ""}`}
                                                    aria-pressed={active}
                                                    onClick={() => setForm((f) => ({
                                                        ...f,
                                                        tag_ids: active
                                                            ? f.tag_ids.filter((id) => id !== tag.id)
                                                            : [...f.tag_ids, tag.id],
                                                    }))}>
                                                {tag.name}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                            <div className="mag-field">
                                <label htmlFor="mag-new-tags">{t("magazine.newTags")}</label>
                                <input id="mag-new-tags" value={form.new_tags}
                                       onChange={(e) => setForm({...form, new_tags: e.target.value})} />
                                <small>{t("magazine.newTagsHint")}</small>
                            </div>
                            <div className="mag-field">
                                <label htmlFor="mag-excerpt">{t("magazine.excerpt")}</label>
                                <textarea id="mag-excerpt" rows={2} value={form.excerpt}
                                          onChange={(e) => setForm({...form, excerpt: e.target.value})} />
                                <small>{t("magazine.excerptHint")}</small>
                            </div>
                            <div className="mag-field">
                                <label htmlFor="mag-body">{t("magazine.body")}</label>
                                <div className="mag-editor-tools">
                                    <button type="button" onClick={() => insertMarkdown("## ", "", "…")}>H2</button>
                                    <button type="button" onClick={() => insertMarkdown("### ", "", "…")}>H3</button>
                                    <button type="button" onClick={() => insertMarkdown("**", "**", "…")}>
                                        <strong>B</strong>
                                    </button>
                                    <button type="button" onClick={() => insertMarkdown("*", "*", "…")}>
                                        <em>I</em>
                                    </button>
                                    <button type="button" onClick={() => insertMarkdown("- ", "", "…")}>•</button>
                                    <button type="button" onClick={() => insertMarkdown("> ", "", "…")}>❝</button>
                                    <button type="button"
                                            onClick={() => insertMarkdown("[", "](https://)", "…")}>🔗</button>
                                    <button type="button"
                                            onClick={() => setShowPreview((v) => !v)}>
                                        {t("magazine.preview")}
                                    </button>
                                </div>
                                <textarea id="mag-body" ref={bodyRef} className="mag-body-input"
                                          value={form.body}
                                          onChange={(e) => setForm({...form, body: e.target.value})} />
                                <small>
                                    {t("magazine.bodyHint")}{" "}
                                    {fmt(t("magazine.wordCount"), {count: num(estimate.words, lang)})}
                                    {" — "}
                                    {fmt(t("magazine.readingTime"), {count: num(estimate.minutes, lang)})}
                                    {". "}{t("magazine.autoReadingTime")}
                                </small>
                            </div>
                            {showPreview && (
                                <div className="mag-preview mag-body"
                                     dangerouslySetInnerHTML={{
                                         __html: renderMarkdownPreview(form.body),
                                     }} />
                            )}
                        </>
                    )}
                    {editorTab === "seo" && (
                        <>
                            <div className="mag-field">
                                <label htmlFor="mag-slug">{t("magazine.slug")}</label>
                                <input id="mag-slug" dir="ltr" value={form.slug}
                                       onChange={(e) => setForm({...form, slug: e.target.value})} />
                                <small>{t("magazine.slugHint")}</small>
                            </div>
                            <div className="mag-field">
                                <label htmlFor="mag-cover-file">{t("magazine.cover")}</label>
                                <input id="mag-cover-file" type="file"
                                       accept="image/png,image/jpeg,image/webp"
                                       onChange={(e) => uploadCover(e.target.files?.[0])} />
                            </div>
                            <div className="mag-field">
                                <label htmlFor="mag-cover-url">{t("magazine.coverUrl")}</label>
                                <input id="mag-cover-url" dir="ltr" value={
                                           form.cover_url.startsWith("data:") ? "" : form.cover_url}
                                       placeholder="https://…"
                                       onChange={(e) => setForm({...form, cover_url: e.target.value})} />
                            </div>
                            {form.cover_url && (
                                <img className="mag-cover-preview" src={form.cover_url}
                                     alt={form.cover_alt || ""} />
                            )}
                            <div className="mag-field">
                                <label htmlFor="mag-cover-alt">{t("magazine.coverAlt")}</label>
                                <input id="mag-cover-alt" value={form.cover_alt} maxLength={300}
                                       onChange={(e) => setForm({...form, cover_alt: e.target.value})} />
                                <small>{t("magazine.coverAltHint")}</small>
                            </div>
                            <div className="mag-field">
                                <label htmlFor="mag-seo-title">{t("magazine.seoTitle")}</label>
                                <input id="mag-seo-title" value={form.seo_title} maxLength={300}
                                       onChange={(e) => setForm({...form, seo_title: e.target.value})} />
                            </div>
                            <div className="mag-field">
                                <label htmlFor="mag-seo-desc">{t("magazine.seoDescription")}</label>
                                <textarea id="mag-seo-desc" rows={3} value={form.seo_description}
                                          maxLength={500}
                                          onChange={(e) => setForm({...form, seo_description: e.target.value})} />
                                <small>{t("magazine.seoHint")}</small>
                            </div>
                        </>
                    )}
                    {editorTab === "publish" && (
                        <>
                            <div className="mag-field">
                                <label htmlFor="mag-status">{t("magazine.status")}</label>
                                <select id="mag-status" value={form.status}
                                        onChange={(e) => setForm({...form, status: e.target.value})}>
                                    <option value="draft">{t("magazine.statusDraft")}</option>
                                    <option value="published" disabled={!canPublish}>
                                        {t("magazine.statusPublished")}
                                    </option>
                                    <option value="scheduled" disabled={!canPublish}>
                                        {t("magazine.statusScheduled")}
                                    </option>
                                </select>
                            </div>
                            <div className="mag-form-row">
                                <div className="mag-field">
                                    <label>{t("magazine.publishAt")}</label>
                                    <DatePicker value={form.publish_date} lang={lang}
                                                ariaLabel={t("magazine.publishAt")}
                                                onChange={(iso) => setForm((f) => ({
                                                    ...f, publish_date: iso,
                                                }))} />
                                </div>
                                <div className="mag-field">
                                    <label htmlFor="mag-publish-time">{t("magazine.publishAt")}</label>
                                    <input id="mag-publish-time" type="time" dir="ltr"
                                           value={form.publish_time}
                                           onChange={(e) => setForm(
                                               {...form, publish_time: e.target.value})} />
                                </div>
                            </div>
                            <label className="mag-check">
                                <input type="checkbox" checked={form.is_featured}
                                       onChange={(e) => setForm(
                                           {...form, is_featured: e.target.checked})} />
                                {t("magazine.featured")}
                            </label>
                        </>
                    )}
                    <div className="mag-row-actions">
                        <button type="button" disabled={saving}
                                onClick={() => saveArticle("draft")}>
                            {t("magazine.saveDraft")}
                        </button>
                        {canPublish && (
                            <button type="button" disabled={saving}
                                    onClick={() => saveArticle(
                                        form.status === "scheduled" ? "scheduled" : "published")}>
                                {form.status === "scheduled"
                                    ? t("magazine.schedule") : t("magazine.publish")}
                            </button>
                        )}
                        <button type="button" className="btn-ghost" disabled={saving}
                                onClick={() => saveArticle()}>
                            {t("common.save")}
                        </button>
                        <button type="button" className="btn-ghost"
                                onClick={() => setEditorOpen(false)}>
                            {t("common.cancel")}
                        </button>
                    </div>
                </div>
            </Modal>

            {/* ---- category popup ---- */}
            <Modal open={Boolean(categoryForm)}
                   title={categoryForm?.id ? t("magazine.editCategory") : t("magazine.newCategory")}
                   onClose={() => setCategoryForm(null)}>
                {categoryForm && (
                    <div className="mag-editor">
                        <div className="mag-field">
                            <label htmlFor="mag-cat-name">{t("magazine.categoryName")}</label>
                            <input id="mag-cat-name" value={categoryForm.name}
                                   onChange={(e) => setCategoryForm(
                                       {...categoryForm, name: e.target.value})} />
                        </div>
                        <div className="mag-field">
                            <label htmlFor="mag-cat-slug">{t("magazine.slug")}</label>
                            <input id="mag-cat-slug" dir="ltr" value={categoryForm.slug}
                                   onChange={(e) => setCategoryForm(
                                       {...categoryForm, slug: e.target.value})} />
                        </div>
                        <div className="mag-field">
                            <label htmlFor="mag-cat-desc">{t("magazine.categoryDescription")}</label>
                            <textarea id="mag-cat-desc" rows={2} value={categoryForm.description}
                                      onChange={(e) => setCategoryForm(
                                          {...categoryForm, description: e.target.value})} />
                        </div>
                        <div className="mag-field">
                            <label htmlFor="mag-cat-color">{t("magazine.categoryColor")}</label>
                            <input id="mag-cat-color" type="color" value={categoryForm.color}
                                   onChange={(e) => setCategoryForm(
                                       {...categoryForm, color: e.target.value})} />
                        </div>
                        <div className="mag-row-actions">
                            <button type="button" onClick={saveCategory}>{t("common.save")}</button>
                            <button type="button" className="btn-ghost"
                                    onClick={() => setCategoryForm(null)}>{t("common.cancel")}</button>
                        </div>
                    </div>
                )}
            </Modal>

            {/* ---- tag popup ---- */}
            <Modal open={Boolean(tagForm)}
                   title={tagForm?.id ? t("magazine.editTag") : t("magazine.newTag")}
                   onClose={() => setTagForm(null)}>
                {tagForm && (
                    <div className="mag-editor">
                        <div className="mag-field">
                            <label htmlFor="mag-tag-name">{t("magazine.tagName")}</label>
                            <input id="mag-tag-name" value={tagForm.name}
                                   onChange={(e) => setTagForm({...tagForm, name: e.target.value})} />
                        </div>
                        <div className="mag-field">
                            <label htmlFor="mag-tag-slug">{t("magazine.slug")}</label>
                            <input id="mag-tag-slug" dir="ltr" value={tagForm.slug}
                                   onChange={(e) => setTagForm({...tagForm, slug: e.target.value})} />
                        </div>
                        <div className="mag-row-actions">
                            <button type="button" onClick={saveTag}>{t("common.save")}</button>
                            <button type="button" className="btn-ghost"
                                    onClick={() => setTagForm(null)}>{t("common.cancel")}</button>
                        </div>
                    </div>
                )}
            </Modal>

            <ConfirmModal
                open={Boolean(pendingDelete)}
                title={t("common.confirmDelete")}
                message={pendingDelete?.kind === "article"
                    ? t("magazine.confirmDeleteArticle")
                    : pendingDelete?.kind === "category"
                        ? t("magazine.confirmDeleteCategory")
                        : pendingDelete?.kind === "tag"
                            ? t("magazine.confirmDeleteTag")
                            : t("magazine.confirmDeleteComment")}
                onCancel={() => setPendingDelete(null)}
                onConfirm={async () => {
                    const target = pendingDelete;
                    setPendingDelete(null);
                    try {
                        if (target.kind === "article") {
                            await del(`/magazine/articles/${target.id}`);
                            toast.success(t("magazine.deleted"));
                            loadArticles();
                        } else if (target.kind === "category") {
                            await del(`/magazine/categories/${target.id}`);
                            toast.success(t("magazine.categoryDeleted"));
                        } else if (target.kind === "tag") {
                            await del(`/magazine/tags/${target.id}`);
                            toast.success(t("magazine.tagDeleted"));
                        } else {
                            await del(`/magazine/comments/${target.id}`);
                            toast.success(t("magazine.commentDeleted"));
                            loadComments();
                        }
                        loadMeta();
                    } catch (err) {
                        toast.error(err.message || t("common.error"));
                    }
                }}
            />
        </div>
    );
}

export default Magazine;
