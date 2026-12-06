// v3.0.39: small LOCAL User-Agent parser for the Active Sessions UI
// (Telegram Settings -> Devices style). No dependencies, no network:
// the browser + platform names are derived from the UA string with a
// few regexes. Unknown or missing UAs never crash — they fall back to
// a generic "Browser" / "مرورگر" label, and the raw UA is never shown
// (it is long, ugly and leaks detail the user does not need).
//
// The device label is localised through the `lang` argument so the
// Persian UI stays 100% Persian: browser names are brand names
// (Chrome, Safari, …) in both languages, platform names are
// translated (Windows -> ویندوز, iPhone -> آیفون, …).

const PLATFORM_LABELS = {
    fa: {
        windows: "ویندوز",
        macos: "مک",
        ios: "آیفون",
        ipados: "آیپد",
        android: "اندروید",
        linux: "لینوکس",
        chromeos: "کروم‌اواس",
    },
    en: {
        windows: "Windows",
        macos: "macOS",
        ios: "iPhone",
        ipados: "iPad",
        android: "Android",
        linux: "Linux",
        chromeos: "ChromeOS",
    },
};

const UNKNOWN_BROWSER = {fa: "مرورگر", en: "Browser"};
const JOINER = {fa: " روی ", en: " on "};

// iPadOS 13+ reports itself as Macintosh, so the iPad check must run
// before the macOS check; the same ordering rule applies to the
// browsers below (Edge/Opera/Samsung all carry a Chrome token).
function detectPlatform(ua) {
    if (/iPhone/i.test(ua)) return "ios";
    if (/iPad/i.test(ua)) return "ipados";
    if (/Android/i.test(ua)) return "android";
    if (/Windows NT/i.test(ua)) return "windows";
    if (/CrOS/i.test(ua)) return "chromeos";
    if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
    if (/Linux/i.test(ua)) return "linux";
    return null;
}

function detectBrowser(ua) {
    if (/Edg(e|A|iOS)?\//i.test(ua)) return "Edge";
    if (/OPR\/|Opera/i.test(ua)) return "Opera";
    if (/SamsungBrowser\//i.test(ua)) return "Samsung Internet";
    if (/FxiOS\/|Firefox\//i.test(ua)) return "Firefox";
    if (/CriOS\/|Chrome\//i.test(ua)) return "Chrome";
    if (/Safari\//i.test(ua)) return "Safari";
    return null;
}

/**
 * Parse a User-Agent string into a short device label.
 * @param {string} ua
 * @param {string} lang "fa" | "en" (anything else falls back to "en")
 * @returns {{device: string, platform: string|null, browser: string|null, isMobile: boolean}}
 *   device is e.g. "Chrome روی ویندوز" (fa) / "Chrome on Windows" (en),
 *   or the generic browser label when nothing could be recognised.
 */
export function parseUserAgent(ua, lang = "fa") {
    const language = lang === "fa" ? "fa" : "en";
    const text = typeof ua === "string" ? ua : "";
    const platform = detectPlatform(text);
    const browser = detectBrowser(text);
    const isMobile = /Mobi|Android|iPhone|iPad|iPod|Mobile/i.test(text);
    let device;
    if (browser && platform) {
        device = `${browser}${JOINER[language]}${PLATFORM_LABELS[language][platform]}`;
    } else if (browser) {
        device = browser;
    } else if (platform) {
        device = PLATFORM_LABELS[language][platform];
    } else {
        device = UNKNOWN_BROWSER[language];
    }
    return {device, platform, browser, isMobile};
}

export default parseUserAgent;
