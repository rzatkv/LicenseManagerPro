"use client";
// Legal pages helpers: seed copy -> editor HTML, a client-side
// mirror of the server sanitizer (backend/services/legal.py — the
// server is authoritative; this keeps paste/preview/demo safe), and
// table-of-contents extraction from edited HTML.
import {LEGAL_CONTENT} from "./legalContent";

const ALLOWED_TAGS = new Set([
    "p", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i",
    "u", "s", "strike", "sub", "sup", "span", "div", "br", "hr",
    "ul", "ol", "li", "blockquote", "pre", "code", "a", "img",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
    "figure", "figcaption",
]);
const DROP_CONTENT_TAGS = new Set([
    "script", "style", "iframe", "object", "embed", "form", "button",
    "input", "textarea", "select", "option", "svg", "math", "template",
    "noscript", "title", "head", "link", "meta", "base", "frame",
    "frameset", "applet", "audio", "video", "source", "track", "canvas",
]);
const ALLOWED_ATTRS = {
    a: new Set(["href", "title", "target"]),
    img: new Set(["src", "alt", "title", "width", "height"]),
    td: new Set(["colspan", "rowspan"]),
    th: new Set(["colspan", "rowspan", "scope"]),
    ol: new Set(["start", "type"]),
    li: new Set(["value"]),
};
const ALLOWED_STYLE_PROPS = new Set([
    "color", "background-color", "font-size", "font-family",
    "font-weight", "font-style", "text-align", "text-decoration",
    "text-decoration-line", "line-height", "letter-spacing",
    "margin-inline-start", "margin-inline-end", "margin-left",
    "margin-right", "padding-inline-start", "padding-inline-end",
    "direction", "vertical-align", "width", "max-width",
]);
const HREF_RE = /^(https?:\/\/[^\s"'<>]+|mailto:[^\s"'<>]+|tel:\+?[0-9\s\-()]+|\/(?![/\\])[^\s"'<>]*|#[^\s"'<>]*)$/i;
const IMG_SRC_RE = /^(https:\/\/[^\s"'<>]+|\/(?![/\\])[^\s"'<>]*|data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+)$/i;

export function escapeHtml(text) {
    return String(text || "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;")
        .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function cleanStyle(raw) {
    const kept = [];
    String(raw || "").split(";").forEach((declaration) => {
        const idx = declaration.indexOf(":");
        if (idx < 0) return;
        const prop = declaration.slice(0, idx).trim().toLowerCase();
        const value = declaration.slice(idx + 1).trim();
        if (!ALLOWED_STYLE_PROPS.has(prop) || !value) return;
        const lowered = value.toLowerCase();
        if (lowered.includes("url(") || lowered.includes("expression")
            || lowered.includes("javascript") || value.includes("!")
            || value.includes("\\") || /[<>]/.test(value)
            || !/^[a-zA-Z0-9\s#.,%()\-_'"]+$/.test(value)) return;
        if (prop === "font-size"
            && !/^\d+(?:\.\d+)?(?:px|pt|em|rem|%)$/.test(value)) return;
        if ((prop === "color" || prop === "background-color")
            && !/^(#[0-9a-fA-F]{3,8}|rgba?\([\d\s.,%]+\)|[a-zA-Z]+)$/.test(value)) return;
        if (prop === "text-align"
            && !["left", "right", "center", "justify", "start", "end"].includes(value)) return;
        if (prop === "direction" && !["rtl", "ltr"].includes(value)) return;
        kept.push(`${prop}: ${value}`);
    });
    return kept.join("; ");
}

/** Mirror of the server allowlist. Returns safe HTML string. */
export function sanitizeLegalHtml(raw) {
    if (typeof DOMParser === "undefined") return "";
    const doc = new DOMParser().parseFromString(
        String(raw || ""), "text/html");
    const walk = (node) => {
        if (node.nodeType === 3) return escapeHtml(node.textContent);
        if (node.nodeType !== 1) return "";
        const tag = node.tagName.toLowerCase();
        if (DROP_CONTENT_TAGS.has(tag)) return "";
        const inner = [...node.childNodes].map(walk).join("");
        if (!ALLOWED_TAGS.has(tag)) return inner;
        const allowed = ALLOWED_ATTRS[tag] || new Set();
        const attrs = [];
        let hasHref = false;
        [...node.attributes].forEach((attr) => {
            const name = attr.name.toLowerCase();
            const value = attr.value;
            if (name.startsWith("on") || ["id", "class", "name"].includes(name)) return;
            if (name === "style") {
                const cleaned = cleanStyle(value);
                if (cleaned) attrs.push(`style="${escapeHtml(cleaned)}"`);
                return;
            }
            if (name === "dir") {
                if (["rtl", "ltr", "auto"].includes(value)) attrs.push(`dir="${value}"`);
                return;
            }
            if (!allowed.has(name)) return;
            if (tag === "a" && name === "href") {
                const candidate = value.replace(/[\x00-\x20]+/g, "");
                if (HREF_RE.test(candidate)) {
                    hasHref = true;
                    attrs.push(`href="${escapeHtml(candidate)}"`);
                }
                return;
            }
            if (tag === "a" && name === "target") {
                if (value === "_blank") attrs.push('target="_blank"');
                return;
            }
            if (tag === "img" && name === "src") {
                const candidate = value.replace(/[\x00-\x20]+/g, "");
                if (IMG_SRC_RE.test(candidate)) {
                    attrs.push(`src="${escapeHtml(candidate)}"`);
                }
                return;
            }
            if (["colspan", "rowspan", "start", "value"].includes(name)) {
                if (/^\d{1,4}$/.test(value.trim())) attrs.push(`${name}="${value.trim()}"`);
                return;
            }
            if (["width", "height"].includes(name)) {
                if (/^\d{1,4}(?:px|%)?$/.test(value.trim())) attrs.push(`${name}="${value.trim()}"`);
                return;
            }
            if (name === "type" && tag === "ol") {
                if (["1", "a", "A", "i", "I"].includes(value)) attrs.push(`type="${value}"`);
                return;
            }
            if (name === "scope") {
                if (["col", "row"].includes(value)) attrs.push(`scope="${value}"`);
                return;
            }
            attrs.push(`${name}="${escapeHtml(value.slice(0, 500))}"`);
        });
        if (tag === "a" && hasHref) attrs.push('rel="noopener noreferrer"');
        const attrText = attrs.length ? ` ${attrs.join(" ")}` : "";
        if (["br", "hr", "img"].includes(tag)) return `<${tag}${attrText}>`;
        return `<${tag}${attrText}>${inner}</${tag}>`;
    };
    return [...doc.body.childNodes].map(walk).join("").trim();
}

/** Built-in seed copy as an editable page object. */
export function legalSeedPage(kind, lang) {
    const page = (LEGAL_CONTENT[kind] || {})[lang]
        || (LEGAL_CONTENT[kind] || {}).fa;
    if (!page) return {title: "", lead: "", meta: "", highlights: [], html: ""};
    const html = page.sections.map(([title, paragraphs, bullets]) => {
        const parts = [`<h2>${escapeHtml(title)}</h2>`];
        (paragraphs || []).forEach((text) => {
            parts.push(`<p>${escapeHtml(text)}</p>`);
        });
        if (bullets && bullets.length) {
            parts.push(`<ul>${bullets.map(
                (item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`);
        }
        return parts.join("");
    }).join("");
    return {
        title: page.title,
        lead: page.lead,
        meta: page.meta,
        highlights: page.highlights.map(([t, x]) => [t, x]),
        html,
    };
}

/** TOC entries from edited HTML headings (h2/h3), with stable ids.
 * Returns {toc: [{id, text, level}], html} where html has the ids
 * injected so anchor links work. */
export function tocFromHtml(raw) {
    const html = String(raw || "");
    const toc = [];
    const used = new Set();
    const slugify = (text) => {
        const slug = text.trim().toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, "-")
            .replace(/^-+|-+$/g, "").slice(0, 80);
        return slug || "section";
    };
    const withIds = html.replace(
        /<h([23])((?:\s[^>]*)?)>([\s\S]*?)<\/h\1>/gi,
        (match, level, attrs, inner) => {
            const text = inner.replace(/<[^>]*>/g, "").trim();
            if (!text) return match;
            let id = slugify(text);
            let counter = 2;
            while (used.has(id)) { id = `${slugify(text)}-${counter}`; counter += 1; }
            used.add(id);
            toc.push({id, text, level: Number(level)});
            const cleanAttrs = String(attrs || "").replace(/\sid="[^"]*"/i, "");
            return `<h${level}${cleanAttrs} id="${id}">${inner}</h${level}>`;
        });
    return {toc, html: withIds};
}

export function legalPlainText(raw) {
    return String(raw || "")
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export function legalWordCount(raw) {
    const text = legalPlainText(raw);
    return text ? text.split(" ").filter(Boolean).length : 0;
}
