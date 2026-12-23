"use client";
// Magazine (مجله) shared frontend helpers: visitor identity for guest
// engagement, local bookmarks, {placeholder} interpolation, the
// client-side markdown-lite preview renderer (same allow-list rules
// as backend/services/magazine.py — the server rendering is the one
// that ships publicly), and SEO head injection for the static export.
import {formatNumber} from "./format";

const VISITOR_KEY = "lmp-magazine-visitor";
const BOOKMARKS_KEY = "lmp-magazine-bookmarks";

/** Stable per-browser visitor id (random, no personal data). The
 * backend stores only a salted hash of it. */
export function visitorId() {
    try {
        let id = localStorage.getItem(VISITOR_KEY);
        if (!id) {
            const rand = Math.random().toString(36).slice(2, 10);
            id = `visitor-${Date.now().toString(36)}-${rand}`;
            localStorage.setItem(VISITOR_KEY, id);
        }
        return id;
    } catch (e) {
        return "visitor-anonymous-0000";
    }
}

export function localBookmarks() {
    try {
        const parsed = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

export function setLocalBookmark(slug, bookmarked) {
    try {
        const current = new Set(localBookmarks());
        if (bookmarked) current.add(slug);
        else current.delete(slug);
        localStorage.setItem(BOOKMARKS_KEY, JSON.stringify([...current]));
    } catch (e) { /* storage unavailable: backend count still works */ }
}

/** t() has no interpolation; magazine strings use {name} slots. */
export function fmt(template, vars) {
    return String(template || "").replace(/\{(\w+)\}/g, (match, key) =>
        vars && vars[key] !== undefined ? String(vars[key]) : match);
}

export function num(value, lang) {
    return formatNumber(value ?? 0, lang);
}

/** Automatic reading time mirror (admin editor live estimate; the
 * saved value is always the server-computed one). */
export function estimateReadingTime(body, language) {
    const plain = String(body || "")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[#>*`_~|-]+/g, " ");
    const words = plain.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
    const wpm = language === "en" ? 220 : 180;
    return {words, minutes: Math.max(1, Math.ceil(words / wpm))};
}

const escapeHtml = (text) => String(text || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const SAFE_URL = /^(https?:\/\/[^\s"'<>]+|mailto:[^\s"'<>]+|\/[^\s"'<>]*|#[^\s"'<>]*)$/i;
const SAFE_IMG = /^(https:\/\/[^\s"'<>]+|\/api\/public\/magazine\/cover\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)|data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+)$/i;

function inline(escaped) {
    let out = escaped.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) =>
        alt.trim() && SAFE_IMG.test(url)
            ? `<img src="${url}" alt="${alt.trim()}" loading="lazy" decoding="async" />`
            : m);
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) =>
        SAFE_URL.test(url)
            ? `<a href="${url}"${/^https?:/i.test(url) ? ' rel="noopener noreferrer" target="_blank"' : ""}>${label}</a>`
            : label);
    out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");
    return out;
}

/** Markdown-lite -> sanitized HTML for the editor preview only. */
export function renderMarkdownPreview(markdown) {
    const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let paragraph = [];
    let listTag = null;
    let inCode = false;
    let code = [];
    const flushP = () => {
        if (paragraph.length) {
            out.push(`<p>${inline(escapeHtml(paragraph.join(" ")))}</p>`);
            paragraph = [];
        }
    };
    const flushList = () => {
        if (listTag) { out.push(`</${listTag}>`); listTag = null; }
    };
    for (const raw of lines) {
        const line = raw.replace(/\s+$/, "");
        if (line.trim().startsWith("```")) {
            if (inCode) {
                out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
                code = []; inCode = false;
            } else { flushP(); flushList(); inCode = true; }
            continue;
        }
        if (inCode) { code.push(line); continue; }
        const stripped = line.trim();
        if (!stripped) { flushP(); flushList(); continue; }
        const heading = stripped.match(/^(#{1,4})\s+(.+)$/);
        if (heading) {
            flushP(); flushList();
            const level = Math.min(4, Math.max(2, heading[1].length));
            out.push(`<h${level}>${inline(escapeHtml(heading[2].trim()))}</h${level}>`);
            continue;
        }
        if (/^(-{3,}|\*{3,})$/.test(stripped)) {
            flushP(); flushList(); out.push("<hr />"); continue;
        }
        if (stripped.startsWith("> ")) {
            flushP(); flushList();
            out.push(`<blockquote><p>${inline(escapeHtml(stripped.slice(2)))}</p></blockquote>`);
            continue;
        }
        const bullet = stripped.match(/^[-*]\s+(.+)$/);
        const numbered = stripped.match(/^\d+[.)]\s+(.+)$/);
        if (bullet || numbered) {
            flushP();
            const wanted = bullet ? "ul" : "ol";
            if (listTag !== wanted) {
                flushList(); out.push(`<${wanted}>`); listTag = wanted;
            }
            out.push(`<li>${inline(escapeHtml((bullet || numbered)[1]))}</li>`);
            continue;
        }
        flushList();
        paragraph.push(stripped);
    }
    if (inCode && code.length) {
        out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
    }
    flushP(); flushList();
    return out.join("\n");
}

/** Absolute URL for canonical/OG/share, from the current origin. */
export function absoluteUrl(path) {
    try {
        return new URL(path, window.location.origin).toString();
    } catch (e) {
        return path;
    }
}

const SEO_MARK = "data-lmp-seo";

/** Inject per-page SEO into <head> (static export has no server):
 * title, description, canonical, OpenGraph, Twitter card, hreflang
 * fa/en alternates and JSON-LD. Replaces only nodes we marked, so
 * branding-init defaults survive on other pages. Returns cleanup.
 *
 * Branding-flash fix (2026-12-23): meta tags that ALREADY exist in
 * the served HTML — the shell's <meta name="description"> and the
 * og:/twitter: tags nginx sub_filter injects with the configured
 * branding — are UPDATED in place (previous content restored on
 * cleanup), never duplicated with a second tag. */
export function applySeo({title, description, canonicalPath, image,
                          type = "website", lang = "fa", jsonLd = []}) {
    if (typeof document === "undefined") return () => {};
    const head = document.head;
    head.querySelectorAll(`[${SEO_MARK}]`).forEach((node) => node.remove());
    const previousTitle = document.title;
    if (title) document.title = title;
    const add = (tag, attrs, text) => {
        const node = document.createElement(tag);
        Object.entries(attrs || {}).forEach(([k, v]) => {
            if (v !== undefined && v !== null && v !== "") node.setAttribute(k, v);
        });
        node.setAttribute(SEO_MARK, "1");
        if (text !== undefined) node.textContent = text;
        head.appendChild(node);
        return node;
    };
    const restoreMeta = [];
    const setMeta = (attr, key, content) => {
        if (content === undefined || content === null || content === "") return;
        const existing = head.querySelector(`meta[${attr}="${key}"]:not([${SEO_MARK}])`);
        if (existing) {
            restoreMeta.push([existing, existing.getAttribute("content")]);
            existing.setAttribute("content", content);
        } else {
            add("meta", {[attr]: key, content});
        }
    };
    const canonical = canonicalPath ? absoluteUrl(canonicalPath) : "";
    setMeta("name", "description", description);
    if (canonical) {
        add("link", {rel: "canonical", href: canonical});
        const sep = canonical.includes("?") ? "&" : "?";
        add("link", {rel: "alternate", hreflang: "fa", href: `${canonical}${sep}lang=fa`});
        add("link", {rel: "alternate", hreflang: "en", href: `${canonical}${sep}lang=en`});
        add("link", {rel: "alternate", hreflang: "x-default", href: canonical});
    }
    setMeta("property", "og:title", title);
    setMeta("property", "og:description", description);
    setMeta("property", "og:type", type);
    setMeta("property", "og:url", canonical);
    setMeta("property", "og:locale", lang === "fa" ? "fa_IR" : "en_US");
    if (image) setMeta("property", "og:image", absoluteUrl(image));
    setMeta("name", "twitter:card",
            image ? "summary_large_image" : "summary");
    setMeta("name", "twitter:title", title);
    setMeta("name", "twitter:description", description);
    if (image) setMeta("name", "twitter:image", absoluteUrl(image));
    (jsonLd || []).filter(Boolean).forEach((entry) => {
        add("script", {type: "application/ld+json"}, JSON.stringify(entry));
    });
    return () => {
        head.querySelectorAll(`[${SEO_MARK}]`).forEach((node) => node.remove());
        restoreMeta.forEach(([node, content]) => {
            if (content === null) node.removeAttribute("content");
            else node.setAttribute("content", content);
        });
        document.title = previousTitle;
    };
}
