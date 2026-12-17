"use client";
// Rich text editor (2026-12-17), built in-house on contentEditable:
// no extra dependency, so it works with Next 16 / React 19 static
// export and the demo build with zero bundle risk. Word-class
// feature set: block styles, bold/italic/underline/strike/sub/sup,
// font family + size, text/highlight colour, alignment, RTL/LTR
// direction, lists, indent, links, images (URL or upload), tables
// (insert + row/column add/delete), blockquote, code, horizontal
// rule, undo/redo, clear formatting, select all, find & replace,
// HTML source view, full screen, word/character count. Pasted
// markup is run through the same allowlist the server enforces
// (utils/legal.js sanitizeLegalHtml; backend/services/legal.py is
// authoritative on save).
import React, {useCallback, useEffect, useRef, useState} from "react";
import {
    AlignCenter, AlignJustify, AlignLeft, AlignRight, Baseline, Bold,
    Code, Columns3, Highlighter, Image as ImageIcon, IndentDecrease,
    IndentIncrease, Italic, Link as LinkIcon, List, ListOrdered,
    Maximize, Minimize, Minus, Pilcrow, Quote, Redo2,
    RemoveFormatting, Rows3, Search, Strikethrough, Subscript,
    Superscript, Table as TableIcon, Trash2, Underline, Undo2, Unlink, X,
} from "lucide-react";
import {escapeHtml, legalPlainText, legalWordCount, sanitizeLegalHtml}
    from "../utils/legal";

const FONT_SIZES = [12, 14, 15, 16, 18, 20, 24, 28, 32, 40];
const FONTS = [
    ["", "magazine.rteFontDefault"],
    ["Vazirmatn, Tahoma, sans-serif", "Vazirmatn"],
    ["Tahoma, sans-serif", "Tahoma"],
    ["Georgia, serif", "Georgia"],
    ["'Times New Roman', serif", "Times"],
    ["Consolas, monospace", "Consolas"],
];
const BLOCKS = [
    ["p", "magazine.rteParagraph"],
    ["h1", "magazine.rteHeading1"],
    ["h2", "magazine.rteHeading2"],
    ["h3", "magazine.rteHeading3"],
    ["h4", "magazine.rteHeading4"],
    ["blockquote", "magazine.rteQuote"],
    ["pre", "magazine.rteCodeBlock"],
];

export default function RichTextEditor({
    value, onChange, dir = "rtl", t, disabled = false, ariaLabel,
}) {
    const editorRef = useRef(null);
    const wrapRef = useRef(null);
    const savedRange = useRef(null);
    const lastEmitted = useRef(null);
    const [active, setActive] = useState({});
    const [block, setBlock] = useState("p");
    const [popover, setPopover] = useState(null); // link|image|table|find
    const [sourceMode, setSourceMode] = useState(false);
    const [sourceText, setSourceText] = useState("");
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [counts, setCounts] = useState({words: 0, chars: 0});
    const [linkForm, setLinkForm] = useState({url: "", text: "", newTab: false});
    const [imageForm, setImageForm] = useState({url: "", alt: ""});
    const [tableForm, setTableForm] = useState({rows: 3, cols: 3});
    const [findForm, setFindForm] = useState({find: "", replace: "", matches: null});
    const fileRef = useRef(null);

    const emit = useCallback(() => {
        const el = editorRef.current;
        if (!el) return;
        const html = el.innerHTML;
        lastEmitted.current = html;
        setCounts({
            words: legalWordCount(html),
            chars: legalPlainText(html).length,
        });
        onChange(html);
    }, [onChange]);

    // External value (language switch, draft load, reset) replaces
    // the content; our own typing never does (caret would jump).
    useEffect(() => {
        const el = editorRef.current;
        if (!el || value === lastEmitted.current) return;
        el.innerHTML = sanitizeLegalHtml(value || "") || "<p></p>";
        lastEmitted.current = el.innerHTML;
        setCounts({
            words: legalWordCount(el.innerHTML),
            chars: legalPlainText(el.innerHTML).length,
        });
    }, [value, sourceMode]);

    const saveSelection = useCallback(() => {
        const sel = window.getSelection();
        if (sel && sel.rangeCount
            && editorRef.current?.contains(sel.anchorNode)) {
            savedRange.current = sel.getRangeAt(0).cloneRange();
        }
    }, []);

    const restoreSelection = useCallback(() => {
        const el = editorRef.current;
        if (!el) return false;
        el.focus();
        const sel = window.getSelection();
        if (savedRange.current) {
            sel.removeAllRanges();
            sel.addRange(savedRange.current);
            return true;
        }
        return false;
    }, []);

    const refreshActive = useCallback(() => {
        saveSelection();
        const states = {};
        ["bold", "italic", "underline", "strikeThrough", "subscript",
         "superscript", "insertUnorderedList", "insertOrderedList",
         "justifyLeft", "justifyCenter", "justifyRight", "justifyFull",
        ].forEach((cmd) => {
            try { states[cmd] = document.queryCommandState(cmd); }
            catch { states[cmd] = false; }
        });
        setActive(states);
        try {
            const value2 = String(
                document.queryCommandValue("formatBlock") || "p")
                .toLowerCase().replace(/[<>]/g, "");
            if (BLOCKS.some(([tag]) => tag === value2)) setBlock(value2);
        } catch { /* keep previous */ }
    }, [saveSelection]);

    useEffect(() => {
        document.addEventListener("selectionchange", refreshActive);
        return () => document.removeEventListener(
            "selectionchange", refreshActive);
    }, [refreshActive]);

    useEffect(() => {
        const onFs = () => setIsFullscreen(
            document.fullscreenElement === wrapRef.current);
        document.addEventListener("fullscreenchange", onFs);
        return () => document.removeEventListener("fullscreenchange", onFs);
    }, []);

    const exec = useCallback((command, arg = null) => {
        if (disabled) return;
        restoreSelection();
        try { document.execCommand("styleWithCSS", false, true); } catch {}
        document.execCommand(command, false, arg);
        saveSelection();
        refreshActive();
        emit();
    }, [disabled, restoreSelection, saveSelection, refreshActive, emit]);

    // Wrap the selection in a span with one style property (exact
    // font sizes; execCommand only offers 1-7).
    const wrapStyle = useCallback((prop, val) => {
        if (disabled || !restoreSelection()) return;
        const sel = window.getSelection();
        if (!sel.rangeCount || sel.isCollapsed) return;
        const range = sel.getRangeAt(0);
        const span = document.createElement("span");
        span.style[prop] = val;
        try {
            range.surroundContents(span);
        } catch {
            span.appendChild(range.extractContents());
            range.insertNode(span);
        }
        sel.removeAllRanges();
        const next = document.createRange();
        next.selectNodeContents(span);
        sel.addRange(next);
        saveSelection();
        emit();
    }, [disabled, restoreSelection, saveSelection, emit]);

    const selectedBlockElement = () => {
        restoreSelection();
        const sel = window.getSelection();
        let node = sel?.anchorNode;
        if (node && node.nodeType === 3) node = node.parentElement;
        while (node && node !== editorRef.current) {
            if (/^(P|H1|H2|H3|H4|H5|H6|LI|BLOCKQUOTE|PRE|DIV|TD|TH)$/
                .test(node.tagName)) return node;
            node = node.parentElement;
        }
        return null;
    };

    const setDirection = (direction) => {
        const el = selectedBlockElement();
        if (el) {
            el.setAttribute("dir", direction);
            el.style.direction = direction;
            el.style.textAlign = direction === "rtl" ? "right" : "left";
            emit();
        }
    };

    const insertHtml = (html) => {
        restoreSelection();
        document.execCommand("insertHTML", false, html);
        saveSelection();
        emit();
    };

    const openLink = () => {
        saveSelection();
        const sel = window.getSelection();
        const text = sel && !sel.isCollapsed ? sel.toString() : "";
        let url = "";
        let node = sel?.anchorNode;
        if (node && node.nodeType === 3) node = node.parentElement;
        const anchor = node?.closest?.("a");
        if (anchor) url = anchor.getAttribute("href") || "";
        setLinkForm({url, text, newTab: anchor?.target === "_blank"});
        setPopover(popover === "link" ? null : "link");
    };

    const applyLink = () => {
        const url = linkForm.url.trim();
        if (!/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(url)) {
            window.alert(t("magazine.rteInvalidUrl"));
            return;
        }
        restoreSelection();
        const sel = window.getSelection();
        const target = linkForm.newTab
            ? ' target="_blank" rel="noopener noreferrer"'
            : ' rel="noopener noreferrer"';
        if (sel && !sel.isCollapsed && !linkForm.text) {
            document.execCommand("createLink", false, url);
            const node = sel.anchorNode?.nodeType === 3
                ? sel.anchorNode.parentElement : sel.anchorNode;
            const anchor = node?.closest?.("a");
            if (anchor) {
                anchor.setAttribute("rel", "noopener noreferrer");
                if (linkForm.newTab) anchor.setAttribute("target", "_blank");
                else anchor.removeAttribute("target");
            }
        } else {
            insertHtml(`<a href="${escapeHtml(url)}"${target}>`
                + `${escapeHtml(linkForm.text || url)}</a>`);
        }
        setPopover(null);
        emit();
    };

    const applyImage = (src, alt) => {
        if (!/^(https:\/\/|\/|data:image\/)/i.test(src)) {
            window.alert(t("magazine.rteInvalidUrl"));
            return;
        }
        insertHtml(`<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`
            + "<p></p>");
        setPopover(null);
    };

    const onImageFile = (event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) {
            window.alert(t("magazine.rteImageTooLarge"));
            return;
        }
        // Downscale to max 1400px wide and embed as data URL: the
        // legal pages need no separate upload endpoint, and the
        // server sanitizer accepts data:image/(png|jpeg|webp|gif).
        const url = URL.createObjectURL(file);
        const img = new window.Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            const scale = Math.min(1, 1400 / (img.naturalWidth || 1400));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
            canvas.getContext("2d").drawImage(img, 0, 0,
                canvas.width, canvas.height);
            applyImage(canvas.toDataURL("image/jpeg", 0.85),
                imageForm.alt || file.name.replace(/\.[^.]+$/, ""));
        };
        img.src = url;
    };

    const applyTable = () => {
        const rows = Math.min(20, Math.max(1, Number(tableForm.rows) || 1));
        const cols = Math.min(10, Math.max(1, Number(tableForm.cols) || 1));
        const head = `<tr>${"<th></th>".repeat(cols)}</tr>`;
        const body = `<tr>${"<td></td>".repeat(cols)}</tr>`.repeat(
            Math.max(0, rows - 1));
        insertHtml(`<table><thead>${head}</thead><tbody>${body}</tbody>`
            + "</table><p></p>");
        setPopover(null);
    };

    const tableCell = () => {
        restoreSelection();
        const sel = window.getSelection();
        let node = sel?.anchorNode;
        if (node && node.nodeType === 3) node = node.parentElement;
        return node?.closest?.("td, th") || null;
    };

    const tableOp = (op) => {
        const cell = tableCell();
        if (!cell) return;
        const row = cell.parentElement;
        const table = cell.closest("table");
        const colIndex = [...row.children].indexOf(cell);
        if (op === "addRow") {
            const clone = row.cloneNode(true);
            [...clone.children].forEach((c) => { c.innerHTML = ""; });
            row.after(clone);
        } else if (op === "deleteRow") {
            if (table.rows.length > 1) row.remove();
        } else if (op === "addColumn") {
            [...table.rows].forEach((r) => {
                const ref = r.children[colIndex];
                const fresh = document.createElement(
                    ref?.tagName === "TH" ? "th" : "td");
                if (ref) ref.after(fresh); else r.appendChild(fresh);
            });
        } else if (op === "deleteColumn") {
            if (row.children.length > 1) {
                [...table.rows].forEach((r) => r.children[colIndex]?.remove());
            }
        }
        emit();
    };

    const countMatches = (needle) => {
        if (!needle || !editorRef.current) return 0;
        const text = editorRef.current.textContent || "";
        return text.split(needle).length - 1;
    };

    const replaceInText = (needle, replacement, all) => {
        const root = editorRef.current;
        if (!root || !needle) return 0;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        let done = 0;
        for (const node of nodes) {
            if (!node.textContent.includes(needle)) continue;
            if (all) {
                done += node.textContent.split(needle).length - 1;
                node.textContent = node.textContent.split(needle)
                    .join(replacement);
            } else {
                node.textContent = node.textContent.replace(
                    needle, replacement);
                done = 1;
                break;
            }
        }
        if (done) emit();
        return done;
    };

    const onPaste = (event) => {
        if (disabled) return;
        const html = event.clipboardData?.getData("text/html");
        const text = event.clipboardData?.getData("text/plain");
        if (!html && !text) return;
        event.preventDefault();
        if (html) {
            insertHtml(sanitizeLegalHtml(html));
        } else {
            insertHtml(text.split(/\n{2,}/).map((para) =>
                `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`).join(""));
        }
    };

    const onKeyDown = (event) => {
        const mod = event.ctrlKey || event.metaKey;
        if (mod && event.key.toLowerCase() === "k") {
            event.preventDefault(); openLink();
        } else if (mod && event.key.toLowerCase() === "f") {
            event.preventDefault();
            setPopover("find");
        } else if (event.key === "Tab") {
            event.preventDefault();
            exec(event.shiftKey ? "outdent" : "indent");
        }
    };

    const toggleSource = () => {
        if (!sourceMode) {
            setSourceText(sanitizeLegalHtml(editorRef.current?.innerHTML || ""));
            setSourceMode(true);
        } else {
            const clean = sanitizeLegalHtml(sourceText);
            if (editorRef.current) editorRef.current.innerHTML = clean || "<p></p>";
            lastEmitted.current = null;
            setSourceMode(false);
            emit();
        }
    };

    const toggleFullscreen = () => {
        if (document.fullscreenElement) document.exitFullscreen();
        else wrapRef.current?.requestFullscreen?.();
    };

    const num = (n) => String(n).replace(/\d/g, (d) =>
        (dir === "rtl" ? "۰۱۲۳۴۵۶۷۸۹"[d] : d));

    const Btn = ({cmd, icon: Icon, label, onClick, isActive}) => (
        <button type="button" className={`rte-btn${isActive ? " is-active" : ""}`}
                title={label} aria-label={label} aria-pressed={Boolean(isActive)}
                disabled={disabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => (onClick ? onClick() : exec(cmd))}>
            <Icon size={17} aria-hidden="true" />
        </button>
    );

    return (
        <div className={`rte${isFullscreen ? " rte-fullscreen" : ""}`} ref={wrapRef}>
            <div className="rte-toolbar" role="toolbar" aria-label={ariaLabel}>
                <div className="rte-group">
                    <select className="rte-select rte-block-select" value={block}
                            aria-label={t("magazine.rteParagraph")} disabled={disabled}
                            onMouseDown={saveSelection}
                            onChange={(e) => { setBlock(e.target.value); exec("formatBlock", e.target.value); }}>
                        {BLOCKS.map(([tag, key]) => (
                            <option key={tag} value={tag}>{t(key)}</option>
                        ))}
                    </select>
                    <select className="rte-select" defaultValue=""
                            aria-label={t("magazine.rteFont")} disabled={disabled}
                            onMouseDown={saveSelection}
                            onChange={(e) => {
                                if (e.target.value) wrapStyle("fontFamily", e.target.value);
                                e.target.value = "";
                            }}>
                        {FONTS.map(([value2, label]) => (
                            <option key={label} value={value2}>
                                {value2 ? label : t(label)}
                            </option>
                        ))}
                    </select>
                    <select className="rte-select rte-size-select" defaultValue=""
                            aria-label={t("magazine.rteFontSize")} disabled={disabled}
                            onMouseDown={saveSelection}
                            onChange={(e) => {
                                if (e.target.value) wrapStyle("fontSize", `${e.target.value}px`);
                                e.target.value = "";
                            }}>
                        <option value="">{t("magazine.rteFontSize")}</option>
                        {FONT_SIZES.map((size) => (
                            <option key={size} value={size}>{num(size)}</option>
                        ))}
                    </select>
                </div>
                <div className="rte-group">
                    <Btn cmd="bold" icon={Bold} label={t("magazine.rteBold")} isActive={active.bold} />
                    <Btn cmd="italic" icon={Italic} label={t("magazine.rteItalic")} isActive={active.italic} />
                    <Btn cmd="underline" icon={Underline} label={t("magazine.rteUnderline")} isActive={active.underline} />
                    <Btn cmd="strikeThrough" icon={Strikethrough} label={t("magazine.rteStrike")} isActive={active.strikeThrough} />
                    <Btn cmd="subscript" icon={Subscript} label={t("magazine.rteSubscript")} isActive={active.subscript} />
                    <Btn cmd="superscript" icon={Superscript} label={t("magazine.rteSuperscript")} isActive={active.superscript} />
                    <label className="rte-color" title={t("magazine.rteTextColor")}>
                        <Baseline size={17} aria-hidden="true" />
                        <input type="color" defaultValue="#c1165e" disabled={disabled}
                               aria-label={t("magazine.rteTextColor")}
                               onMouseDown={saveSelection}
                               onChange={(e) => exec("foreColor", e.target.value)} />
                    </label>
                    <label className="rte-color" title={t("magazine.rteHighlight")}>
                        <Highlighter size={17} aria-hidden="true" />
                        <input type="color" defaultValue="#fff3a3" disabled={disabled}
                               aria-label={t("magazine.rteHighlight")}
                               onMouseDown={saveSelection}
                               onChange={(e) => exec("hiliteColor", e.target.value)} />
                    </label>
                </div>
                <div className="rte-group">
                    <Btn cmd="justifyRight" icon={AlignRight} label={t("magazine.rteAlignRight")} isActive={active.justifyRight} />
                    <Btn cmd="justifyCenter" icon={AlignCenter} label={t("magazine.rteAlignCenter")} isActive={active.justifyCenter} />
                    <Btn cmd="justifyLeft" icon={AlignLeft} label={t("magazine.rteAlignLeft")} isActive={active.justifyLeft} />
                    <Btn cmd="justifyFull" icon={AlignJustify} label={t("magazine.rteAlignJustify")} isActive={active.justifyFull} />
                    <button type="button" className="rte-btn rte-dir-btn" disabled={disabled}
                            title={t("magazine.rteDirRtl")} aria-label={t("magazine.rteDirRtl")}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setDirection("rtl")}>RTL</button>
                    <button type="button" className="rte-btn rte-dir-btn" disabled={disabled}
                            title={t("magazine.rteDirLtr")} aria-label={t("magazine.rteDirLtr")}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setDirection("ltr")}>LTR</button>
                </div>
                <div className="rte-group">
                    <Btn cmd="insertUnorderedList" icon={List} label={t("magazine.rteBulletList")} isActive={active.insertUnorderedList} />
                    <Btn cmd="insertOrderedList" icon={ListOrdered} label={t("magazine.rteNumberList")} isActive={active.insertOrderedList} />
                    <Btn cmd="indent" icon={IndentIncrease} label={t("magazine.rteIndent")} />
                    <Btn cmd="outdent" icon={IndentDecrease} label={t("magazine.rteOutdent")} />
                </div>
                <div className="rte-group">
                    <Btn icon={LinkIcon} label={t("magazine.rteLink")} onClick={openLink} isActive={popover === "link"} />
                    <Btn cmd="unlink" icon={Unlink} label={t("magazine.rteUnlink")} />
                    <Btn icon={ImageIcon} label={t("magazine.rteImage")}
                         onClick={() => { saveSelection(); setPopover(popover === "image" ? null : "image"); }}
                         isActive={popover === "image"} />
                    <Btn icon={TableIcon} label={t("magazine.rteTable")}
                         onClick={() => { saveSelection(); setPopover(popover === "table" ? null : "table"); }}
                         isActive={popover === "table"} />
                    <Btn icon={Quote} label={t("magazine.rteQuote")}
                         onClick={() => exec("formatBlock", "blockquote")} />
                    <Btn icon={Code} label={t("magazine.rteCodeBlock")}
                         onClick={() => exec("formatBlock", "pre")} />
                    <Btn icon={Minus} label={t("magazine.rteHorizontalRule")}
                         onClick={() => exec("insertHorizontalRule")} />
                </div>
                <div className="rte-group">
                    <Btn cmd="undo" icon={Undo2} label={t("magazine.rteUndo")} />
                    <Btn cmd="redo" icon={Redo2} label={t("magazine.rteRedo")} />
                    <Btn cmd="removeFormat" icon={RemoveFormatting} label={t("magazine.rteClearFormat")} />
                    <Btn cmd="selectAll" icon={Pilcrow} label={t("magazine.rteSelectAll")} />
                    <Btn icon={Search} label={t("magazine.rteFindReplace")}
                         onClick={() => setPopover(popover === "find" ? null : "find")}
                         isActive={popover === "find"} />
                </div>
                <div className="rte-group">
                    <button type="button" className={`rte-btn rte-text-btn${sourceMode ? " is-active" : ""}`}
                            disabled={disabled} onClick={toggleSource}>
                        {sourceMode ? t("magazine.rteVisual") : t("magazine.rteSource")}
                    </button>
                    <Btn icon={isFullscreen ? Minimize : Maximize}
                         label={isFullscreen ? t("magazine.rteExitFullscreen") : t("magazine.rteFullscreen")}
                         onClick={toggleFullscreen} />
                </div>
            </div>

            {popover === "link" && (
                <div className="rte-popover">
                    <input type="url" dir="ltr" value={linkForm.url}
                           placeholder={t("magazine.rteLinkUrl")}
                           aria-label={t("magazine.rteLinkUrl")}
                           onChange={(e) => setLinkForm({...linkForm, url: e.target.value})} />
                    <input type="text" value={linkForm.text}
                           placeholder={t("magazine.rteLinkText")}
                           aria-label={t("magazine.rteLinkText")}
                           onChange={(e) => setLinkForm({...linkForm, text: e.target.value})} />
                    <label className="rte-check">
                        <input type="checkbox" checked={linkForm.newTab}
                               onChange={(e) => setLinkForm({...linkForm, newTab: e.target.checked})} />
                        {t("magazine.rteOpenNewTab")}
                    </label>
                    <button type="button" className="btn-small" onClick={applyLink}>
                        {t("magazine.rteInsert")}
                    </button>
                    <button type="button" className="btn-ghost btn-small"
                            onClick={() => setPopover(null)}>{t("common.cancel")}</button>
                </div>
            )}
            {popover === "image" && (
                <div className="rte-popover">
                    <input type="url" dir="ltr" value={imageForm.url}
                           placeholder={t("magazine.rteImageUrl")}
                           aria-label={t("magazine.rteImageUrl")}
                           onChange={(e) => setImageForm({...imageForm, url: e.target.value})} />
                    <input type="text" value={imageForm.alt}
                           placeholder={t("magazine.rteImageAlt")}
                           aria-label={t("magazine.rteImageAlt")}
                           onChange={(e) => setImageForm({...imageForm, alt: e.target.value})} />
                    <button type="button" className="btn-small"
                            onClick={() => applyImage(imageForm.url.trim(), imageForm.alt)}>
                        {t("magazine.rteInsert")}
                    </button>
                    <button type="button" className="btn-ghost btn-small"
                            onClick={() => fileRef.current?.click()}>
                        {t("magazine.rteUploadImage")}
                    </button>
                    <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif"
                           hidden onChange={onImageFile} />
                    <button type="button" className="btn-ghost btn-small"
                            onClick={() => setPopover(null)}>{t("common.cancel")}</button>
                </div>
            )}
            {popover === "table" && (
                <div className="rte-popover">
                    <label>{t("magazine.rteTableRows")}
                        <input type="number" min="1" max="20" value={tableForm.rows}
                               onChange={(e) => setTableForm({...tableForm, rows: e.target.value})} />
                    </label>
                    <label>{t("magazine.rteTableCols")}
                        <input type="number" min="1" max="10" value={tableForm.cols}
                               onChange={(e) => setTableForm({...tableForm, cols: e.target.value})} />
                    </label>
                    <button type="button" className="btn-small" onClick={applyTable}>
                        {t("magazine.rteInsert")}
                    </button>
                    <span className="rte-popover-sep" />
                    <button type="button" className="btn-ghost btn-small" onClick={() => tableOp("addRow")}>
                        <Rows3 size={14} aria-hidden="true" />{t("magazine.rteAddRow")}
                    </button>
                    <button type="button" className="btn-ghost btn-small" onClick={() => tableOp("addColumn")}>
                        <Columns3 size={14} aria-hidden="true" />{t("magazine.rteAddColumn")}
                    </button>
                    <button type="button" className="btn-ghost btn-small" onClick={() => tableOp("deleteRow")}>
                        <Trash2 size={14} aria-hidden="true" />{t("magazine.rteDeleteRow")}
                    </button>
                    <button type="button" className="btn-ghost btn-small" onClick={() => tableOp("deleteColumn")}>
                        <Trash2 size={14} aria-hidden="true" />{t("magazine.rteDeleteColumn")}
                    </button>
                    <button type="button" className="btn-ghost btn-small"
                            onClick={() => setPopover(null)}>{t("common.cancel")}</button>
                </div>
            )}
            {popover === "find" && (
                <div className="rte-popover">
                    <input type="text" value={findForm.find}
                           placeholder={t("magazine.rteFind")}
                           aria-label={t("magazine.rteFind")}
                           onChange={(e) => setFindForm({
                               ...findForm, find: e.target.value,
                               matches: countMatches(e.target.value),
                           })} />
                    <input type="text" value={findForm.replace}
                           placeholder={t("magazine.rteReplaceWith")}
                           aria-label={t("magazine.rteReplaceWith")}
                           onChange={(e) => setFindForm({...findForm, replace: e.target.value})} />
                    <span className="rte-matches">
                        {findForm.find
                            ? (findForm.matches
                                ? t("magazine.rteMatches").replace(
                                    "{count}", num(findForm.matches))
                                : t("magazine.rteNoMatches"))
                            : ""}
                    </span>
                    <button type="button" className="btn-ghost btn-small"
                            onClick={() => {
                                replaceInText(findForm.find, findForm.replace, false);
                                setFindForm({...findForm,
                                    matches: countMatches(findForm.find)});
                            }}>
                        {t("magazine.rteReplace")}
                    </button>
                    <button type="button" className="btn-small"
                            onClick={() => {
                                replaceInText(findForm.find, findForm.replace, true);
                                setFindForm({...findForm, matches: 0});
                            }}>
                        {t("magazine.rteReplaceAll")}
                    </button>
                    <button type="button" className="btn-ghost btn-small"
                            aria-label={t("common.close")}
                            onClick={() => setPopover(null)}>
                        <X size={14} aria-hidden="true" />
                    </button>
                </div>
            )}

            {sourceMode ? (
                <textarea className="rte-source" dir="ltr" value={sourceText}
                          aria-label={t("magazine.rteSource")} disabled={disabled}
                          onChange={(e) => setSourceText(e.target.value)} />
            ) : (
                <div ref={editorRef} className="rte-body legal-rich"
                     contentEditable={!disabled} suppressContentEditableWarning
                     dir={dir} role="textbox" aria-multiline="true"
                     aria-label={ariaLabel}
                     onInput={emit} onPaste={onPaste} onKeyDown={onKeyDown}
                     onMouseUp={refreshActive} onKeyUp={refreshActive} />
            )}
            <div className="rte-footer">
                <span>{t("magazine.rteWords").replace("{count}", num(counts.words))}</span>
                <span>{t("magazine.rteCharacters").replace("{count}", num(counts.chars))}</span>
            </div>
        </div>
    );
}
