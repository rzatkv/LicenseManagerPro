// Pure helpers for the Google Trends Explore compare UI: country
// search, compare-term list edits and normalization of the explore
// response (multi-keyword shape plus the legacy single-keyword
// fields) into one shape the view can render. Kept dependency-free
// so it is unit-testable without React/CSS imports.

export const MAX_COMPARE = 5;

// Google Trends series colours, in compare order.
export const TREND_COLORS = ["#4285f4", "#ea4335", "#f9ab00",
    "#34a853", "#a142f4"];

/** Normalized ISO 3166-1 alpha-2 code for the SVG country badge.
 * Windows does not render regional-indicator flag emoji, so the UI
 * draws this code itself instead of relying on an emoji font. */
export function countryBadgeCode(code) {
    const cc = String(code || "").trim().toUpperCase();
    return /^[A-Z]{2}$/.test(cc) ? cc : "";
}

/** Lowercase, strip diacritics and unify Arabic/Persian letterforms
 * so country search matches however the user types it. */
export function normalizeSearch(value) {
    return String(value || "")
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/ي/g, "ی").replace(/ك/g, "ک")
        .replace(/‌/g, " ").replace(/\s+/g, " ")
        .trim().toLowerCase();
}

/** Countries are {code, name, nameEn, nameFa}; match any of them. */
export function filterCountries(countries, query) {
    const q = normalizeSearch(query);
    if (!q) return countries;
    return countries.filter((c) => [c.code, c.name, c.nameEn, c.nameFa]
        .some((v) => normalizeSearch(v).includes(q)));
}

const cleanTerm = (term) => String(term || "").trim().replace(/\s+/g, " ");
const sameTerm = (a, b) => cleanTerm(a).toLowerCase()
    === cleanTerm(b).toLowerCase();

/** Append a compare term. Returns {keywords, added, reason}. */
export function addCompareTerm(keywords, term) {
    const t = cleanTerm(term);
    if (!t) return {keywords, added: false, reason: "empty"};
    if (keywords.some((k) => sameTerm(k, t))) {
        return {keywords, added: false, reason: "duplicate"};
    }
    if (keywords.length >= MAX_COMPARE) {
        return {keywords, added: false, reason: "full"};
    }
    return {keywords: [...keywords, t], added: true, reason: ""};
}

/** Make `term` the first (main) term. A new term replaces the old
 * main term and keeps the other compare terms; a term already in
 * the comparison is moved to the front, never duplicated. */
export function setFirstTerm(keywords, term) {
    const t = cleanTerm(term);
    if (!t) return keywords;
    if (keywords.some((k) => sameTerm(k, t))) {
        return [t, ...keywords.filter((k) => !sameTerm(k, t))];
    }
    return [t, ...keywords.slice(1)].slice(0, MAX_COMPARE);
}

export function removeCompareTerm(keywords, term) {
    return keywords.filter((k) => !sameTerm(k, term));
}

const termOf = (entry) => cleanTerm(typeof entry === "string" ? entry
    : entry?.keyword || entry?.term || entry?.query || entry?.name || "");

const num = (v) => {
    const n = Number(typeof v === "object" && v !== null ? v.value : v);
    return Number.isFinite(n) ? n : 0;
};

function groupsFrom(byKeyword, kind) {
    if (!byKeyword) return null;
    const entries = Array.isArray(byKeyword)
        ? byKeyword.map((g) => [termOf(g), g])
        : Object.entries(byKeyword);
    const groups = entries.map(([keyword, group]) => ({
        keyword,
        items: (Array.isArray(group) ? group
            : group?.[kind] || group?.items || group?.top || [])
            .map((r) => ({query: r.query || r.name || "",
                value: num(r.value), formatted: r.formatted || ""}))
            .filter((r) => r.query),
    })).filter((g) => g.keyword);
    return groups.length ? groups : null;
}

/**
 * Normalize an explore response to:
 * {keywords, points:[{label,full,time,values[]}], averages[],
 *  regions:[{name,values[]}], relatedGroups, risingGroups,
 *  related, rising}
 * Accepts the multi-keyword contract (keywords, series/timeline
 * values[], averages, regions values[], related_by_keyword /
 * rising_by_keyword) and the legacy single-keyword fields
 * (keyword, timeline value, regions value, related, rising).
 */
export function normalizeExplore(explore, fallbackKeywords = []) {
    const ex = explore || {};
    const series = Array.isArray(ex.series) ? ex.series : [];
    let keywords = (Array.isArray(ex.keywords) ? ex.keywords : [])
        .map(termOf).filter(Boolean);
    if (!keywords.length) {
        keywords = series.map(termOf).filter(Boolean);
    }
    if (!keywords.length && ex.keyword) keywords = [cleanTerm(ex.keyword)];
    if (!keywords.length) {
        keywords = fallbackKeywords.map(cleanTerm).filter(Boolean);
    }
    keywords = [...new Map(keywords.map((k) =>
        [k.toLowerCase(), k])).values()].slice(0, MAX_COMPARE);
    const width = Math.max(1, keywords.length);
    const pad = (values) => Array.from({length: width}, (_, i) =>
        num(Array.isArray(values) ? values[i]
            : values && typeof values === "object"
                ? values[keywords[i]] : i === 0 ? values : undefined));

    const timeline = Array.isArray(ex.timeline) ? ex.timeline : [];
    let points = timeline.map((p) => ({
        label: p.label || "", full: p.full || p.label || "",
        time: p.time ?? null,
        values: pad(p.values ?? [p.value]),
    }));
    if (!points.length && series.length) {
        const labels = ex.labels || series[0]?.labels || [];
        const length = Math.max(...series.map((s) =>
            (s.values || s.data || s.points || []).length), 0);
        points = Array.from({length}, (_, i) => ({
            label: labels[i]?.label || labels[i] || "",
            full: labels[i]?.full || labels[i]?.label || labels[i] || "",
            time: labels[i]?.time ?? null,
            values: pad(series.map((s) =>
                (s.values || s.data || s.points || [])[i])),
        }));
    } else if (series.length && points.length
            && points.every((p) => p.values.slice(1).every((v) => !v))) {
        // Timeline carried only the first series; fill the rest.
        points = points.map((p, i) => ({...p, values: pad(series.map(
            (s, si) => si === 0 ? p.values[0]
                : (s.values || s.data || s.points || [])[i]))}));
    }

    let averages = null;
    if (Array.isArray(ex.averages)) averages = pad(ex.averages);
    else if (ex.averages && typeof ex.averages === "object") {
        averages = keywords.map((k) => num(ex.averages[k]));
    } else if (series.some((s) => s.average != null)) {
        averages = pad(series.map((s) => s.average));
    }
    if (!averages) {
        averages = Array.from({length: width}, (_, i) => points.length
            ? Math.round(points.reduce((sum, p) => sum + p.values[i], 0)
                / points.length) : 0);
    }

    let regionRows = ex.regions;
    if (regionRows && !Array.isArray(regionRows)) {
        // {keyword: [{name, value}]} -> merged rows with values[].
        const byName = new Map();
        Object.entries(regionRows).forEach(([kw, rows]) => {
            const idx = keywords.findIndex((k) => sameTerm(k, kw));
            (rows || []).forEach((r) => {
                const name = r.name || r.query || "";
                if (!name) return;
                if (!byName.has(name)) {
                    byName.set(name, {name,
                        values: Array(width).fill(0)});
                }
                if (idx >= 0) byName.get(name).values[idx] = num(r.value);
            });
        });
        regionRows = [...byName.values()];
    }
    const regions = (regionRows || []).map((r) => ({
        name: r.name || r.query || "",
        values: pad(r.values ?? [r.value]),
    })).filter((r) => r.name);

    const flat = (rows) => (rows || []).map((r) => ({
        query: r.query || r.name || "", value: num(r.value),
        formatted: r.formatted || "",
    })).filter((r) => r.query);
    const relatedGroups = groupsFrom(
        ex.related_by_keyword || ex.relatedByKeyword, "related");
    const risingGroups = groupsFrom(
        ex.rising_by_keyword || ex.risingByKeyword, "rising");

    return {keywords, points, averages, regions,
        relatedGroups, risingGroups,
        related: flat(ex.related), rising: flat(ex.rising)};
}
