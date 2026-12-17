// Landing section content (2026-12-17): built-in seed copy + merge
// helpers for the nine sections managed under /admin/magazine/*.
// Published backend content replaces the seed per section/language;
// a missing section keeps serving the seed below (which mirrors the
// landing.* translation copy the page shipped with).
import {BUILTIN} from "../i18n/translations";

export const LANDING_SECTIONS = [
    "header", "slider", "trust", "solutions", "stage", "quality",
    "testimonials", "faq", "footer",
];

export const LANDING_ICONS = [
    "headphones", "zap", "refresh", "shield", "badge", "users",
    "building", "rocket", "trending", "landmark", "key", "globe",
    "download", "puzzle", "message", "package", "sparkles", "heart",
    "star", "check", "server", "palette", "wrench", "life-buoy",
];

const dict = (lang) => BUILTIN[lang === "en" ? "en" : "fa"] || BUILTIN.en;
const s = (lang, key) => dict(lang)[key] || BUILTIN.en[key] || "";

export function seedLandingSection(section, lang) {
    const t = (key) => s(lang, key);
    switch (section) {
    case "header":
        return {
            search_placeholder: t("landing.searchPlaceholder"),
            search_label: t("landing.searchLabel"),
            consult_title: t("landing.consultTitle"),
            consult_sub: t("landing.consultSub"),
            consult_href: "#contact",
            show_search: true,
            show_consult: true,
            nav_items: [
                {label: t("landing.navHome"), href: "#home", enabled: true},
                {label: t("landing.navStore"), href: "#store", enabled: true},
                {label: t("landing.navMagazine"), href: "/magazine", enabled: true},
                {label: t("landing.navFaq"), href: "#faq", enabled: true},
            ],
        };
    case "slider":
        return {
            autoplay_seconds: 6,
            slides: [
                {scene: "modules", cta_href: "#store"},
                {scene: "templates", cta_href: "#store"},
                {scene: "enterprise", cta_href: "#solutions"},
                {scene: "websites", cta_href: "#contact"},
            ].map((base, i) => ({
                ...base,
                title: t(`landing.slide${i + 1}Title`),
                description: t(`landing.slide${i + 1}Desc`),
                cta_label: t(`landing.slide${i + 1}Cta`),
                enabled: true,
            })),
        };
    case "trust":
        return {
            cards: ["headphones", "zap", "refresh", "shield"].map((icon, i) => ({
                icon,
                title: t(`landing.trust${i + 1}Title`),
                description: t(`landing.trust${i + 1}Desc`),
                enabled: true,
            })),
        };
    case "solutions":
        return {
            title: t("landing.solutionsTitle"),
            subtitle: t("landing.solutionsSub"),
            cards: ["zap", "badge", "users", "building"].map((icon, i) => ({
                icon,
                title: t(`landing.sol${i + 1}Title`),
                description: t(`landing.sol${i + 1}Desc`),
                enabled: true,
            })),
        };
    case "stage":
        return {
            title: t("landing.stageTitle"),
            subtitle: t("landing.stageSub"),
            cta_label: t("landing.stageCta"),
            cta_href: "#contact",
            stages: ["rocket", "trending", "landmark"].map((icon, i) => ({
                icon,
                tab: t(`landing.stage${i + 1}Tab`),
                title: t(`landing.stage${i + 1}Title`),
                description: t(`landing.stage${i + 1}Desc`),
                points: [1, 2, 3].map((n) => t(`landing.stage${i + 1}Point${n}`)),
                enabled: true,
            })),
        };
    case "quality":
        return {
            title: t("landing.qualityTitle"),
            subtitle: t("landing.qualityDesc"),
            cards: [1, 2, 3].map((n) => ({
                icon: "shield",
                title: t(`landing.quality${n}Title`),
                description: t(`landing.quality${n}Desc`),
                enabled: true,
            })),
        };
    case "testimonials":
        return {
            title: t("landing.voicesTitle"),
            subtitle: t("landing.voicesSub"),
            items: [1, 2, 3].map((n) => ({
                text: t(`landing.voice${n}Text`),
                name: "",
                role: t(`landing.voice${n}Role`),
                enabled: true,
            })),
        };
    case "faq": {
        const cats = {1: "license", 2: "support", 3: "license", 4: "custom",
                      5: "custom", 6: "license", 7: "support", 8: "custom",
                      9: "support"};
        return {
            eyebrow: t("landing.faqEyebrow"),
            title: t("landing.faqTitle"),
            subtitle: t("landing.faqSub"),
            search_placeholder: t("landing.faqSearch"),
            category_all: t("landing.faqCatAll"),
            category_license: t("landing.faqCatLicense"),
            category_support: t("landing.faqCatSupport"),
            category_custom: t("landing.faqCatCustom"),
            help_title: t("landing.faqHelpTitle"),
            help_text: t("landing.faqHelpText"),
            items: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
                question: t(`landing.faq${n}Q`),
                answer: t(`landing.faq${n}A`),
                category: cats[n],
                enabled: true,
            })),
        };
    }
    case "footer":
        return {
            about: t("landing.footerAbout"),
            links_title: t("landing.footerLinks"),
            services_title: t("landing.footerServices"),
            contact_title: t("landing.footerContact"),
            contact_text: t("landing.footerContactText"),
            trust_1: t("landing.footerTrust1"),
            trust_2: t("landing.footerTrust2"),
            trust_note: t("landing.footerTrustNote"),
            rights: t("landing.footerRights"),
            no_ai: t("landing.footerNoAi"),
            quick_links: [
                {label: t("landing.navHome"), href: "#home", enabled: true},
                {label: t("landing.navStore"), href: "#store", enabled: true},
                {label: t("landing.navMagazine"), href: "/magazine", enabled: true},
                {label: t("landing.navFaq"), href: "#faq", enabled: true},
                {label: t("landing.footerPrivacy"), href: "/privacy-policy", enabled: true},
                {label: t("landing.footerTerms"), href: "/terms-of-service", enabled: true},
            ],
            service_links: [1, 2, 3, 4].map((n) => ({
                label: t(`landing.slide${n}Title`),
                href: "#solutions",
                enabled: true,
            })),
        };
    default:
        return {};
    }
}

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

// Published content wins field-by-field; arrays replace the seed
// wholesale (the editor always saves the full list), scalars fall
// back to the seed when blank so a half-filled save cannot blank
// the public page.
export function normalizeLandingSection(section, content, lang) {
    const seed = seedLandingSection(section, lang);
    if (!isObj(content)) return seed;
    const out = {...seed};
    for (const [key, value] of Object.entries(content)) {
        if (key === "updated_at" || key === "updated_by") continue;
        if (Array.isArray(value)) {
            out[key] = value.filter(isObj);
        } else if (typeof value === "boolean" || typeof value === "number") {
            out[key] = value;
        } else if (typeof value === "string" && value.trim()) {
            out[key] = value;
        }
    }
    return out;
}

export function normalizeLandingSections(sections, lang) {
    const out = {};
    for (const section of LANDING_SECTIONS) {
        out[section] = normalizeLandingSection(
            section, sections ? sections[section] : null, lang);
    }
    return out;
}
