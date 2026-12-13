"use client";
import React, {useState, useEffect, useRef, useCallback} from "react";
import {createPortal} from "react-dom";
import {useLanguage} from "../i18n";
import {useDismissOnOutsideOrEscape} from "../utils/useDismiss";

/** Overflow tab bar (IPPanel, v3.0.17): a real tab strip that shows as
 * many tabs as fit in the available width and puts the rest behind an
 * arrow button (») at the END of the bar — clicking it opens a
 * dropdown listing the remaining tabs. The active tab is ALWAYS
 * visible in the bar, never hidden inside the overflow menu. Widths
 * are measured (hidden measurer renders every tab with the same
 * styles) and re-computed on resize via ResizeObserver, so the bar
 * adapts to desktop and phone widths. In RTL (Persian) the tabs flow
 * right-to-left and the arrow sits at the inline end (left), with the
 * chevron pointing toward the hidden tabs («); in LTR it is » at the
 * right end. The overflow list is portaled to document.body so no
 * scrolling ancestor can clip it (same pattern as TabDropdown).
 * options: [{value, label, icon?}]. */
const GAP = 8;
const OVERFLOW_RESERVE = 48; // overflow button (40px) + one gap
const LIST_WIDTH = 220;

export default function OverflowTabs({options, value, onChange, ariaLabel, moreLabel}) {
  const {lang} = useLanguage();
  const rtl = lang === "fa";
  const [visible, setVisible] = useState(options.map((o) => o.value));
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const barRef = useRef(null);
  const measureRef = useRef(null);
  const btnRef = useRef(null);
  const listRef = useRef(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const computeVisible = useCallback(() => {
    const bar = barRef.current;
    const measure = measureRef.current;
    if (!bar || !measure) return;
    const width = bar.clientWidth;
    if (width <= 0) return;
    const nodes = [...measure.querySelectorAll(".overflow-tabs-tab")];
    const widths = options.map((o, i) => (nodes[i] ? nodes[i].offsetWidth : 0));
    const total = widths.reduce((a, w) => a + w, 0) + GAP * Math.max(0, widths.length - 1);
    let next;
    if (total <= width) {
      next = options.map((o) => o.value);
    } else {
      const budget = width - OVERFLOW_RESERVE;
      // Fit in order within the budget.
      let used = 0;
      next = [];
      for (let i = 0; i < options.length; i++) {
        const w = widths[i] + (next.length > 0 ? GAP : 0);
        if (used + w > budget && next.length > 0) break;
        used += w;
        next.push(options[i].value);
      }
      // The active tab must always be visible: insert it at its natural
      // position and drop tabs from the end until it fits again.
      if (!next.includes(value)) {
        const withActive = options
          .filter((o) => next.includes(o.value) || o.value === value)
          .map((o) => o.value);
        let activeUsed = withActive.reduce(
          (a, v) => a + widths[options.findIndex((o) => o.value === v)], 0) +
          GAP * Math.max(0, withActive.length - 1);
        while (withActive.length > 1 && activeUsed > budget) {
          // Drop the last non-active tab.
          let dropIdx = withActive.length - 1;
          while (dropIdx >= 0 && withActive[dropIdx] === value) dropIdx--;
          if (dropIdx < 0) break;
          const dropped = withActive[dropIdx];
          activeUsed -= widths[options.findIndex((o) => o.value === dropped)] + GAP;
          withActive.splice(dropIdx, 1);
        }
        // If even the active tab alone exceeds the budget, show it alone.
        next = withActive.length > 0 ? withActive : [value];
      }
    }
    const prev = visibleRef.current;
    if (next.length !== prev.length || next.some((v, i) => v !== prev[i])) {
      setVisible(next);
    }
  }, [options, value]);

  useEffect(() => { computeVisible(); }, [computeVisible]);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => computeVisible());
    ro.observe(bar);
    return () => ro.disconnect();
  }, [computeVisible]);

  const toggle = () => {
    if (open) { setOpen(false); return; }
    const r = btnRef.current ? btnRef.current.getBoundingClientRect() : null;
    if (!r) return;
    setPos({
      top: r.bottom + 4,
      // Align the list with the button's inline-end edge: in RTL the
      // button sits at the left end, in LTR at the right end.
      left: rtl ? Math.max(8, r.right - LIST_WIDTH) : Math.min(r.left, window.innerWidth - LIST_WIDTH - 8),
      width: LIST_WIDTH,
      maxHeight: Math.max(160, Math.min(320, window.innerHeight - r.bottom - 16)),
    });
    setOpen(true);
  };

  useDismissOnOutsideOrEscape([btnRef, listRef], () => setOpen(false), {
    enabled: open, closeOnScroll: true, scrollInsideRefs: [listRef],
  });

  useEffect(() => {
    if (!open || !listRef.current) return;
    const first = listRef.current.querySelector("button");
    if (first) first.focus();
  }, [open]);

  const onListKey = (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const btns = listRef.current ? [...listRef.current.querySelectorAll("button")] : [];
    if (btns.length === 0) return;
    const i = btns.indexOf(document.activeElement);
    const n = e.key === "ArrowDown" ? (i + 1) % btns.length : (i - 1 + btns.length) % btns.length;
    btns[n].focus();
  };

  const visibleOptions = options.filter((o) => visible.includes(o.value));
  const hiddenOptions = options.filter((o) => !visible.includes(o.value));

  return (
    <div className="overflow-tabs" ref={barRef} role="tablist" aria-label={ariaLabel}>
      {/* Hidden measurer: every tab rendered with the same styles so the
          widths match the visible bar exactly. */}
      <div className="overflow-tabs-measure" aria-hidden="true" ref={measureRef}>
        {options.map((o) => (
          <span key={o.value} className="overflow-tabs-tab">
            {o.icon}
            <span>{o.label}</span>
          </span>
        ))}
      </div>
      {visibleOptions.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          className={`overflow-tabs-tab${o.value === value ? " active" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          <span>{o.label}</span>
        </button>
      ))}
      {hiddenOptions.length > 0 && (
        <button
          type="button"
          ref={btnRef}
          className="overflow-tabs-more"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={moreLabel}
          onClick={toggle}
        >
          {rtl ? "«" : "»"}
        </button>
      )}
      {open && pos && createPortal(
        <div
          className="overflow-tabs-list"
          role="listbox"
          aria-label={moreLabel}
          ref={listRef}
          onKeyDown={onListKey}
          style={{top: pos.top, left: pos.left, width: pos.width, maxHeight: pos.maxHeight}}
        >
          {hiddenOptions.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={false}
              className="overflow-tabs-option"
              onClick={() => { onChange(o.value); setOpen(false); }}
            >
              {o.icon}
              <span>{o.label}</span>
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}
