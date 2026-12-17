"use client";
// Public-page motion system (2026-12-16): animated friendly
// background, scroll progress, scroll-reveal and branded loading
// skeletons for the client/public pages only (landing, magazine,
// FAQ answer cards are excluded from reveal-hiding on purpose,
// legal). Pure CSS transforms/opacity — no layout work, no extra
// library — and everything stops under prefers-reduced-motion.
import React, {useEffect} from "react";
import "../styles/PublicMotion.css";

const REVEAL_SELECTOR = [
    ".cl-section-head", ".cl-card", ".cl-stage-panel",
    ".mag-hero", ".mag-card", ".mag-filters",
    ".legal-hero", ".legal-section", ".legal-toc", ".legal-highlight",
].join(",");

export default function PublicMotion() {
    useEffect(() => {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const bar = document.querySelector(".pm-progress-bar");
        let raf = 0;
        const onScroll = () => {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(() => {
                const max = document.documentElement.scrollHeight - window.innerHeight;
                if (bar) bar.style.transform = `scaleX(${max > 0 ? Math.min(1, window.scrollY / max) : 0})`;
            });
        };
        onScroll();
        window.addEventListener("scroll", onScroll, {passive: true});

        let observer;
        let mutation;
        if (!reduced && "IntersectionObserver" in window) {
            observer = new IntersectionObserver((entries) => {
                entries.forEach((entry) => {
                    if (entry.isIntersecting) {
                        entry.target.classList.add("pm-in");
                        observer.unobserve(entry.target);
                    }
                });
            }, {threshold: 0.12, rootMargin: "0px 0px -6% 0px"});
            const arm = () => {
                document.querySelectorAll(REVEAL_SELECTOR).forEach((el, i) => {
                    if (!el.classList.contains("pm-reveal")) {
                        el.classList.add("pm-reveal");
                        el.style.setProperty("--pm-delay", `${(i % 4) * 70}ms`);
                        observer.observe(el);
                    }
                });
            };
            arm();
            // Cards arrive after data loads / filtering — arm new ones too.
            mutation = new MutationObserver(arm);
            mutation.observe(document.body, {childList: true, subtree: true});
        }
        return () => {
            window.removeEventListener("scroll", onScroll);
            cancelAnimationFrame(raf);
            observer?.disconnect();
            mutation?.disconnect();
        };
    }, []);

    return (
        <>
            <div className="pm-progress" aria-hidden="true"><span className="pm-progress-bar" /></div>
            <div className="pm-bg" aria-hidden="true">
                <span className="pm-orb pm-orb--red" />
                <span className="pm-orb pm-orb--magenta" />
                <span className="pm-orb pm-orb--teal" />
                <span className="pm-grid" />
                <span className="pm-ring pm-ring--a" />
                <span className="pm-ring pm-ring--b" />
                <span className="pm-dot pm-dot--a" />
                <span className="pm-dot pm-dot--b" />
                <span className="pm-dot pm-dot--c" />
                <span className="pm-dot pm-dot--d" />
            </div>
        </>
    );
}

// Branded loading skeleton (cards) shown while public data loads.
export function PublicSkeleton({count = 3, label}) {
    return (
        <div className="pm-skeleton-grid" role="status" aria-label={label || undefined}>
            <div className="skeleton-dots" style={{gridColumn: "1 / -1"}}>
                <span className="lmp-loading-dots" aria-hidden="true"><i /><i /><i /></span>
            </div>
            {Array.from({length: count}, (_, i) => (
                <div className="pm-skeleton" key={i} aria-hidden="true">
                    <span className="pm-skeleton-cover" />
                    <span className="pm-skeleton-line pm-skeleton-line--wide" />
                    <span className="pm-skeleton-line" />
                    <span className="pm-skeleton-line pm-skeleton-line--short" />
                </div>
            ))}
        </div>
    );
}
