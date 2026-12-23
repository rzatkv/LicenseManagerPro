"use client";
import {DEMO_MODE} from "../config";
// v3.0.5: single version constant (frontend/src/version.js) — the demo
// and the real app can never disagree about the version again.
import {APP_VERSION} from "../version";
import {estimateReadingTime, renderMarkdownPreview} from "./magazine";
import {sanitizeLegalHtml} from "./legal";
import {getCountries, getProvinces} from "./locations";

/**
 * Demo backend: an in-browser mock of the real FastAPI API (v2.3).
 *
 * Active only when the app is built with NEXT_PUBLIC_DEMO_MODE=true
 * (the GitHub Pages demo). Data lives in localStorage so creates and
 * deletes survive a page reload, and a "Reset demo data" is available
 * via resetDemoData(). Nothing here ever talks to a server.
 */

export {DEMO_MODE};

// Audit E#5 (2026-12-13): the demo admin password lives ONLY in
// this module — never as a literal in Login.js or translations.js —
// so the non-demo build (which excludes this module, see
// next.config.js) carries no demo credential at all. The login page
// lazy-loads it in demo mode for the prefill + demo notice.
export const DEMO_PASSWORD = "demo1234";

const STORAGE_KEY = "lmp-demo-db-v30";
// Demo 2FA (v2.3): the demo secret is DEMO2FASECRET and the only accepted
// code is 123456 — the Profile page says so. Module scope so the login
// handler (which runs before the 2FA section) can use DEMO_2FA_CODE.
const DEMO_2FA_SECRET = "DEMO2FASECRET";
const DEMO_2FA_CODE = "123456";
// Phone-login resend state (OTP round, mirrors
// backend/services/twofa_delivery.py): per canonical phone, in-memory
// like the real backend — a page reload clears it, exactly as a
// backend restart would. {lastSentAt (unix s), resendCount,
// blockedUntil (unix s or null), code, codeExpiresAt (unix s or null)}.
// codeExpiresAt is the pending code's TTL deadline: once it passes,
// the resend state resets to a fresh cycle (full allowance, no
// cooldown) — unless a block is active, which code expiry never
// lifts early.
const _phoneLoginResend = new Map();
// Phone-change codes (audit fix F1, mirrors
// backend/services/twofa_delivery.py): per (user id, canonical
// phone), in-memory like the real backend. {code, expiresAt (unix
// s)}. A fresh request-code overwrites the pending code; a
// successful PUT /users/me consumes it.
const _phoneChangeCodes = new Map();
// Demo IPPanel ticket categories (two levels, like the live account):
// the 7 top-level departments are the live names (2026-12-12), and
// Reza's 7 subjects live one level down as sub-categories under
// plausible parents — «مالی» matches at the top level. The
// sub-category names are Reza's exact strings, in the same order as
// the new-ticket popup's TICKET_REQUEST_SUBJECTS. Demo ids are NOT
// the real IPPanel ids.
const DEMO_TICKET_CATEGORIES = [
    {id: 11, name: "ارسال مدارک و ویرایش کاربری", sub_categories: [{id: 101, name: "ویرایش اطلاعات"}]},
    {id: 12, name: "افزونه\u200cها، دامنه ها، api", sub_categories: [{id: 102, name: "فنی"}]},
    {id: 13, name: "تائید یا رد محتوای پیامک", sub_categories: [{id: 103, name: "ارسال به بلک لیست"}]},
    {id: 14, name: "خرید، تمدید، استعلام خط", sub_categories: []},
    {id: 15, name: "سؤالات سامانه", sub_categories: [{id: 104, name: "مشکلات سامانه"}]},
    {id: 16, name: "مالی", sub_categories: []},
    {id: 17, name: "مشکل در ارسال", sub_categories: [{id: 105, name: "ارسال دکل LBS"}, {id: 106, name: "عدم ارسال"}]},
];
// FAQ categories for the ticket section (GET
// /api/ticket/faq/category?section=ticket) — demo names are NOT
// the real IPPanel FAQ categories. They exist so the new
// faq_categories key is exercised; none of them matches one of
// Reza's 7 subjects, so the sub-category mapping above stays the
// winning source on demo and the demo ids do not change.
const DEMO_TICKET_FAQ_CATEGORIES = [
    {id: 201, name: "عمومی"},
    {id: 202, name: "ارسال پیامک"},
    {id: 203, name: "خطوط"},
];
// v3.0.6: panel news — seeded items mirror the repo-root news.json
// (same ids, titles, bodies and dates). GET /news in the mock returns
// these; the Dashboard in demo mode tries the live file from
// raw.githubusercontent.com first and falls back to these when offline.
const NEWS_ITEMS = [
    {id: "v316-release", title: {en: "LicenseManagerPro v3.0.16 is out", fa: "نسخه ۳٫۰٫۱۶ لایسنس منیجر پرو منتشر شد"}, body: {en: "Google and GitHub login settings each get their own tab in Settings now — they used to share the Telegram tab — so each provider's client ID and secret live on its own page, still main-admin-only, with its own Save button. Backup codes can be regenerated from Profile now (confirmed with an authenticator code), and enabling 2FA finally shows the codes instead of hiding them — they stay visible until you confirm you saved them. Change your password from Profile, and reset a forgotten one from the login page with an emailed link (single-use, expires in an hour). Brute force is blocked now: after a few wrong passwords the IP is banned and the account locked, with the threshold and ban length set by the main admin in Settings → Security, and a banned-IP list with a manual unban. And the browser no longer auto-fills the saved admin password into the API-key and secret fields.", fa: "تنظیمات ورود با گوگل و گیت‌هاب حالا در تنظیمات هر کدام تب جداگانه خودشان را دارند — پیش از این هر دو توی تب تلگرام بودند — پس Client ID و Secret هر سرویس روی صفحه خودش است، هنوز فقط برای مدیر اصلی، و هر کدام دکمه ذخیره خودش را دارد. کدهای پشتیبان را حالا می‌توان از پروفایل دوباره ساخت (با تأیید کد برنامه احراز هویت)، و فعال‌کردن 2FA بالاخره کدها را نشان می‌دهد به‌جای پنهان‌کردنشان — تا وقتی تأیید کنید ذخیره‌شان کردید دیده می‌شوند. رمز عبور را می‌توان از پروفایل تغییر داد، و رمز فراموش‌شده را از صفحه ورود با لینک ایمیلی بازنشانی کرد (یک‌بارمصرف، یک ساعت اعتبار). بروت فورس هم حالا مسدود می‌شود: پس از چند رمز اشتباه، آی‌پی مسدود و حساب قفل می‌شود؛ آستانه و مدت مسدودی را مدیر اصلی در تنظیمات ← امنیت تعیین می‌کند و فهرست آی‌پی‌های مسدود با دکمه رفع مسدودی آنجاست. و مرورگر دیگر رمز ذخیره‌شده مدیر را به‌صورت خودکار در فیلدهای کلید API و رمزها نمی‌ریزد."}, date: "2026-11-29", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v315-release", title: {en: "LicenseManagerPro v3.0.15 is out", fa: "نسخه ۳٫۰٫۱۵ لایسنس منیجر پرو منتشر شد"}, body: {en: "The IPPanel balance now reads in Persian — ۱٬۲۵۰٬۰۰۰ ریال — instead of Latin digits, package prices are formatted the same way, and Telegram finally links: the login widget never rendered because its eval was blocked by the security policy, so Telegram now signs in through its own button and auth popup, with a brand-colored button for Telegram, Google and GitHub on the login page and in Profile.", fa: "موجودی آی‌پی‌پنل حالا به فارسی خوانده می‌شود — ۱٬۲۵۰٬۰۰۰ ریال — به‌جای اعداد لاتین، قیمت بسته‌ها هم همین‌طور قالب‌بندی می‌شوند، و تلگرام بالاخره متصل می‌شود: ویجت ورود هیچ‌وقت رندر نمی‌شد چون eval آن توسط سیاست امنیتی مسدود بود، پس تلگرام حالا با دکمه خودش و پنجره احراز هویت وارد می‌شود، و دکمه‌های تلگرام، گوگل و گیت‌هاب در صفحه ورود و پروفایل هر کدام رنگ برند خودشان را دارند."}, date: "2026-11-29", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v314-release", title: {en: "LicenseManagerPro v3.0.14 is out", fa: "نسخه ۳٫۰٫۱۴ لایسنس منیجر پرو منتشر شد"}, body: {en: "Two-factor login now honours the email/SMS channel with a resend button, SMS codes can go out as an IPPanel pattern, and you can sign in with Telegram, Google or GitHub — linked per user from Profile — or with a passwordless SMS code on your phone. About → Update now installs backend dependencies and rebuilds the frontend before restarting, so one click really updates.", fa: "ورود دو مرحله‌ای حالا کانال ایمیل/پیامک را رعایت می‌کند و دکمه ارسال دوباره دارد، کدهای پیامکی می‌توانند با الگوی آی‌پی‌پنل ارسال شوند، و می‌توانید با تلگرام، گوگل یا گیت‌هاب — با اتصال جداگانه هر کاربر از پروفایل — یا با کد پیامکی بدون رمز روی گوشی وارد شوید. «درباره ما ← آپدیت» حالا پیش از ریستارت وابستگی‌های بک‌اند را نصب و فرانت‌اند را دوباره می‌سازد، پس یک کلیک واقعاً آپدیت می‌کند."}, date: "2026-11-29", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v313-release", title: {en: "LicenseManagerPro v3.0.13 is out", fa: "نسخه ۳٫۰٫۱۳ لایسنس منیجر پرو منتشر شد"}, body: {en: "The login page fits on phones without scrolling now — the hero and form compact on short screens so the login box sits higher, and the language menu hides the hero lines instead of pushing them down.", fa: "صفحه ورود حالا در گوشی بدون اسکرول جا می‌شود — هیرو و فرم در صفحه‌های کوتاه جمع‌وجورتر می‌شوند تا باکس ورود بالاتر بنشیند، و منوی زبان به‌جای هل‌دادن خط‌های هیرو، آن‌ها را پنهان می‌کند."}, date: "2026-11-28", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v312-release", title: {en: "LicenseManagerPro v3.0.12 is out", fa: "نسخه ۳٫۰٫۱۲ لایسنس منیجر پرو منتشر شد"}, body: {en: "Widget titles wrap instead of clipping on phones, the topbar icons sit on one shared center line, and every widget control lives in its own raised card that closes with its widget — the customize bar too — while the four “view all” links are real buttons now.", fa: "عنوان ویجت‌ها به‌جای بریده‌شدن در گوشی می‌شکنند و می‌روند خط بعد، آیکون‌های هدر روی یک خط وسط مشترک نشستند، و همه کنترل‌های هر ویجت توی کارت برجسته‌ی خودشان‌اند که با بسته‌شدن ویجت بسته می‌شوند — نوار سایز و جابه‌جایی هم — و چهار لینک «مشاهده همه» حالا دکمه‌ی واقعی‌اند."}, date: "2026-11-28", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v311-release", title: {en: "LicenseManagerPro v3.0.11 is out", fa: "نسخه ۳٫۰٫۱۱ لایسنس منیجر پرو منتشر شد"}, body: {en: "Every dashboard block except the summary is now a real widget — rich tables with copy buttons and colored chips, S/M/L sizes, four-direction moves and mouse drag-and-drop, and a per-widget refresh button, all in the same glass style.", fa: "همه بخش‌های داشبورد به‌جز خلاصه حالا ویجت واقعی‌اند — جدول‌های زیبا با دکمه کپی و برچسب‌های رنگی، اندازه S/M/L، جابه‌جایی چهارجهته و کشیدن با ماوس، و دکمه تازه‌سازی برای هر ویجت، همه با همان سبک شیشه‌ای."}, date: "2026-11-28", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v310-release", title: {en: "LicenseManagerPro v3.0.10 is out", fa: "نسخه ۳٫۰٫۱۰ لایسنس منیجر پرو منتشر شد"}, body: {en: "The summary section never collapses now, and every dashboard block's size control visibly works — webhook and service widgets scale with S/M/L at every width, and section density steps are clearly visible on all eight sections.", fa: "بخش خلاصه دیگر جمع نمی‌شود و کنترل اندازه همه بخش‌های داشبورد واقعاً کار می‌کند — ویجت‌های وب‌هوک و سرویس با S/M/L در همه عرض‌ها تغییر اندازه می‌دهند و پله‌های تراکم هر هشت بخش کاملاً محسوس‌اند."}, date: "2026-11-27", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v309-release", title: {en: "LicenseManagerPro v3.0.9 is out", fa: "نسخه ۳٫۰٫۹ لایسنس منیجر پرو منتشر شد"}, body: {en: "Full-width desktop dashboard with a real responsive widget grid — widgets sit side by side on wide screens, every block collapses, summary cards link to their pages, modals size per breakpoint, proper pagination with a live page-size selector, and the in-app API docs are synced with the backend.", fa: "داشبورد دسکتاپ تمام‌عرض با گرید واکنش‌گرای واقعی — ویجت‌ها در صفحه‌های عریض کنار هم می‌نشینند، هر بخش جمع می‌شود، کارت‌های خلاصه به صفحه‌هایشان لینک می‌دهند، مودال‌ها بر اساس اندازه صفحه بزرگ می‌شوند، صفحه‌بندی درست با انتخاب‌گر زنده اندازه صفحه، و مستندات API داخل برنامه با بک‌اند همگام شد."}, date: "2026-11-27", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v308-release", title: {en: "LicenseManagerPro v3.0.8 is out", fa: "نسخه ۳٫۰٫۸ لایسنس منیجر پرو منتشر شد"}, body: {en: "Notification template variables with sample values — %client% and %license% (plus %var% aliases for every variable) now work in email, SMS and Telegram, with a click-to-insert variable guide and a live preview rendered with sample values.", fa: "متغیرهای قالب اعلان با مقادیر نمونه — %client% و %license% (به‌علاوه نام مستعار %var% برای همه متغیرها) حالا در ایمیل، پیامک و تلگرام کار می‌کنند، با راهنمای متغیرها برای درج با یک کلیک و پیش‌نمایش زنده با مقادیر نمونه."}, date: "2026-11-27", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v307-release", title: {en: "LicenseManagerPro v3.0.7 is out", fa: "نسخه ۳٫۰٫۷ لایسنس منیجر پرو منتشر شد"}, body: {en: "Editable SMS and Telegram notification texts for every event, plus IPPanel pattern sending — set a pattern code per event and the SMS goes out as a pattern instead of free text.", fa: "متن‌های قابل ویرایش برای اعلان‌های پیامکی و تلگرامی هر رویداد، به‌علاوه ارسال الگویی آی‌پی‌پنل — برای هر رویداد یک کد الگو بگذارید تا پیامک به‌صورت الگویی ارسال شود نه متن آزاد."}, date: "2026-11-27", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v306-release", title: {en: "LicenseManagerPro v3.0.6 is out", fa: "نسخه ۳٫۰٫۶ لایسنس منیجر پرو منتشر شد"}, body: {en: "Collapsible dashboard widgets, fixed dropdowns, API docs code boxes that grow to fit their content, a rational menu grouping, a duplicates cleanup and a full security audit with patches.", fa: "ویجت‌های داشبورد که جمع و باز می‌شوند، رفع مشکل دراپ‌داون‌ها، باکس‌های کد مستندات API که به اندازه محتوایشان بلند می‌شوند، طبقه‌بندی عقلانی منوها، پاک‌سازی موارد تکراری و ممیزی امنیتی کامل با پچ‌ها."}, date: "2026-11-27", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v305-release", title: {en: "LicenseManagerPro v3.0.5 is out", fa: "نسخه ۳٫۰٫۵ لایسنس منیجر پرو منتشر شد"}, body: {en: "Vazirmatn Persian font, grouped menus, a Telegram-style bottom nav, full glass design, a live News section, prettier gradient cards, 20 themes and bounded section sizes.", fa: "فونت فارسی وزیرمتن، منوهای طبقه‌بندی‌شده، منوی پایین به سبک تلگرام، طراحی کاملاً شیشه‌ای، بخش اخبار زنده، کارت‌های گرادیانی زیباتر، ۲۰ تم و اندازه‌های محدود برای بخش‌ها."}, date: "2026-11-27", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "news-howto", title: {en: "How news works in this panel", fa: "اخبار در این پنل چطور کار می‌کند؟"}, body: {en: "Edit this file (news.json) in the repository and the news appears on every panel dashboard automatically — no deploy needed for the demo, which reads the file straight from GitHub.", fa: "همین فایل (news.json) را در مخزن ویرایش کنید تا خبرها به‌صورت خودکار روی داشبورد همه پنل‌ها بیایند؛ نسخه دمو فایل را مستقیم از گیت‌هاب می‌خواند و نیازی به استقرار دوباره ندارد."}, date: "2026-11-27", link: null},
    {id: "welcome-admins", title: {en: "Welcome, admins", fa: "به ادمین‌ها خوش‌آمدید"}, body: {en: "Every dashboard block can be hidden from the gear menu, resized from Customize, and personalized separately for each admin.", fa: "هر بخش داشبورد را می‌توان از منوی چرخ‌دنده پنهان کرد، از بخش سفارشی‌سازی اندازه‌اش را عوض کرد و برای هر ادمین جداگانه شخصی‌سازی نمود."}, date: "2026-11-26", link: null},
];
export const BILLING_CYCLES = ["monthly", "quarterly", "semiannual", "annual", "biennial", "lifetime"];
export const CYCLE_MONTHS = {monthly: 1, quarterly: 3, semiannual: 6, annual: 12, biennial: 24, lifetime: null};
export const WEBHOOK_EVENTS = ["license.created", "license.renewed", "license.revoked", "license.expiring", "license.expired", "license.validated_failed"];
export const ROLES = ["admin", "manager", "support", "viewer"];

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isoDaysFromNow = (days) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString();
};

const isoDaysAgo = (days) => {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.toISOString();
};

// Add whole calendar months (same rule as the backend: Jan 31 + 1 month -> Feb 28).
function addMonths(date, months) {
    const d = new Date(date);
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + months);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
    return d;
}

function expiryForCycle(cycle, from) {
    const months = CYCLE_MONTHS[cycle];
    if (months == null) return null; // lifetime
    return addMonths(from || new Date(), months).toISOString();
}

const randomToken = (length) => {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let out = "";
    for (let i = 0; i < length; i++) {
        out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
};

const randomLicenseKey = (product) => {
    // Unique-part length (2026-12-15): "<prefix>-xxxxx" exactly.
    if (product && product.license_key_length) {
        const raw = Array.from({length: product.license_key_length}, () =>
            "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]
        ).join("");
        return product.key_prefix ? `${product.key_prefix}-${raw}` : raw;
    }
    // Honour the product's key format (prefix / segments / segment length).
    const segments = (product && product.key_segments) || 4;
    const length = (product && product.key_segment_length) || 4;
    const group = () =>
        Array.from({length}, () =>
            "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[Math.floor(Math.random() * 36)]
        ).join("");
    const parts = Array.from({length: segments}, group);
    const prefix = product && product.key_prefix ? `${product.key_prefix}-` : "LIC-";
    return prefix + parts.join("-");
};

const splitList = (value) => {
    if (!value) return [];
    if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
    return String(value).split(",").map((v) => v.trim()).filter(Boolean);
};

// Demo document image (2026-12-12): a 2000x1500 SVG used as the
// submitted file of the approved demo document — oversized on purpose,
// so the probe can verify the popup scales it down (max-height 60vh)
// instead of breaking the layout. A data URI keeps the demo offline
// and deterministic; live rows carry the real Edge file URL here.
const DEMO_DOC_IMAGE = "data:image/svg+xml;utf8," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='2000' height='1500'><rect width='2000' height='1500' fill='#7c5cbf'/><text x='1000' y='750' font-size='72' text-anchor='middle' fill='#ffffff'>Business licence - 2000 x 1500</text></svg>");


// Magazine (مجله, 2026-12-16) demo seed — DEMO ONLY sample articles;
// the live site starts empty and shows only what the admin publishes.
function seedMagazine() {
    const para = (sentence, times) => Array(times).fill(sentence).join(" ");
    const faBody = (intro, middle) => [
        "## چرا این موضوع مهم است", "",
        para(intro, 14), "",
        "## گام‌های عملی", "",
        para(middle, 14), "",
        "- نخست وضعیت فعلی را دقیق اندازه بگیرید",
        "- سپس کارهای تکراری را به سامانه بسپارید",
        "- در پایان نتیجه را با گزارش واقعی بررسی کنید", "",
        "### نکته پایانی", "",
        para("تغییر کوچک اما پیوسته، از بازسازی بزرگ و پرخطر نتیجه بهتری می‌دهد و تیم پشتیبانی هم فرصت پیدا می‌کند سراغ مسئله‌های واقعی مشتری برود.", 8),
    ].join("\n");
    const enBody = (intro, middle) => [
        "## Why this matters", "",
        para(intro, 14), "",
        "## Practical steps", "",
        para(middle, 14), "",
        "- Measure the current state first",
        "- Hand repetitive work to the system",
        "- Verify the result with real reports", "",
        "### Final note", "",
        para("Small steady change beats a risky rebuild, and the support team finally gets time for real customer problems.", 8),
    ].join("\n");
    const categories = [
        {id: 1, name: "آموزش", slug: "tutorials", description: "آموزش‌های گام‌به‌گام", color: "#C1165E", sort_order: 0, created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
        {id: 2, name: "امنیت", slug: "security", description: "امنیت سرور و پنل", color: "#6D5DF6", sort_order: 1, created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
        {id: 3, name: "عملیات", slug: "operations", description: "عملیات روزمره هاستینگ", color: "#0EA5E9", sort_order: 2, created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
    ];
    const tags = [
        {id: 1, name: "WHMCS", slug: "whmcs", created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
        {id: 2, name: "امنیت", slug: "security-tag", created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
        {id: 3, name: "اتوماسیون", slug: "automation", created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
    ];
    const article = (id, fields) => ({
        id, excerpt: "", body: "", language: "fa", status: "published",
        is_featured: false, cover_url: null, cover_alt: "",
        seo_title: "", seo_description: "", author_id: 1,
        author_name: "تیم آقای WHMCS", category_id: 1, tag_ids: [],
        view_count: 0, published_at: isoDaysAgo(3),
        created_at: isoDaysAgo(5), updated_at: isoDaysAgo(2), ...fields,
    });
    const articles = [
        article(1, {
            title: "پنج قدم دستی پنهان در جریان تمدید شما",
            slug: "hidden-manual-steps-renewal", category_id: 3,
            tag_ids: [1, 3], is_featured: true, view_count: 128,
            excerpt: "بیشتر تیم‌های هاستینگ ساعت‌ها را صرف یادآوری، تعلیق و فعال‌سازی دوباره می‌کنند؛ کارهایی که سامانه سر وقت انجامشان می‌دهد.",
            body: faBody(
                "تمدید سرویس در ظاهر ساده است، اما پشت هر تمدید چند قدم دستی پنهان شده که وقت تیم را می‌گیرد و خطای انسانی را بالا می‌برد.",
                "یادآوری خودکار، تعلیق به‌موقع و فعال‌سازی دوباره پس از پرداخت، سه جایی هستند که اتوماسیون بیشترین سود را می‌رساند."),
            published_at: isoDaysAgo(2),
        }),
        article(2, {
            title: "قفل لایسنس، بدون قفل کردن مشتری",
            slug: "license-locking-without-locking-customers", category_id: 2,
            tag_ids: [1, 2], view_count: 86,
            excerpt: "بررسی دامنه و آی‌پی از محصولتان محافظت می‌کند؛ اما اگر بد انجام شود، همان‌هایی را تنبیه می‌کند که پولش را داده‌اند.",
            body: faBody(
                "قفل لایسنس برای محافظت از محصول لازم است، اما تجربه مشتری نباید قربانی آن شود و پیام خطا باید راه حل را هم نشان بدهد.",
                "قفل دامنه و آی‌پی را با مهلت تنفس و صدور دوباره آسان همراه کنید تا مشتری واقعی هیچ‌وقت پشت در نماند."),
            published_at: isoDaysAgo(5),
        }),
        article(3, {
            title: "مشتری در ناحیه کاربری واقعاً دنبال چیست؟",
            slug: "what-customers-want-client-area", category_id: 1,
            tag_ids: [3], view_count: 54,
            excerpt: "صورتحساب، وضعیت سرویس و یک دکمه پشتیبانی واضح، از داشبورد پر از ویجت مهم‌ترند.",
            body: faBody(
                "مشتری وارد ناحیه کاربری می‌شود تا یک کار مشخص انجام بدهد؛ صورتحساب را ببیند، وضعیت سرویس را بداند یا تیکت باز کند.",
                "هر صفحه باید یک کار اصلی داشته باشد و بقیه چیزها در حاشیه بمانند تا مشتری بدون تماس با پشتیبانی کارش را تمام کند."),
            published_at: isoDaysAgo(8),
        }),
        article(4, {
            title: "Five hidden manual steps in your renewal flow",
            slug: "five-hidden-manual-steps", category_id: 3,
            tag_ids: [1, 3], language: "en", view_count: 41,
            author_name: "Mr WHMCS Team",
            excerpt: "Most hosting teams spend hours on reminders, suspensions and reactivations the system can do on time.",
            body: enBody(
                "Renewals look simple, but behind every renewal sit manual steps that eat team time and invite human error.",
                "Automatic reminders, timely suspension and reactivation after payment are where automation pays off most."),
            published_at: isoDaysAgo(4),
        }),
        article(5, {
            title: "License locking without locking out customers",
            slug: "license-locking-guide-en", category_id: 2,
            tag_ids: [1, 2], language: "en", view_count: 33,
            author_name: "Mr WHMCS Team",
            excerpt: "Domain and IP checks protect your product; done badly, they punish the people who paid for it.",
            body: enBody(
                "License locking protects the product, but the customer experience must not pay for it and errors should show the way out.",
                "Pair domain and IP locks with a grace period and easy reissue so real customers never stay locked out."),
            published_at: isoDaysAgo(6),
        }),
        article(6, {
            title: "پیش‌نویس: راهنمای قیمت‌گذاری سرویس",
            slug: "pricing-draft", category_id: 1, tag_ids: [3],
            status: "draft", published_at: null,
            excerpt: "هنوز در حال نوشتن است.",
            body: faBody("قیمت‌گذاری درست از شناخت هزینه واقعی شروع می‌شود.",
                         "هزینه سرور، پشتیبانی و لایسنس را جدا حساب کنید."),
        }),
        article(7, {
            title: "زمان‌بندی: چک‌لیست امنیت ماهانه",
            slug: "monthly-security-checklist", category_id: 2,
            tag_ids: [2], status: "scheduled",
            published_at: isoDaysFromNow(3),
            excerpt: "چک‌لیستی که هر ماه باید مرور شود.",
            body: faBody("امنیت یک کار یک‌باره نیست و باید هر ماه مرور شود.",
                         "به‌روزرسانی‌ها، دسترسی‌ها و نسخه‌های پشتیبان را بررسی کنید."),
        }),
    ];
    const comments = [
        {id: 1, article_id: 1, parent_id: null, author_name: "سارا محمدی",
         author_email: "sara@example.com", status: "approved",
         body: "دقیقاً همین قدم‌های دستی وقت تیم ما را می‌گرفت. بخش تعلیق خودکار خیلی کاربردی بود.",
         created_at: isoDaysAgo(1), updated_at: isoDaysAgo(1)},
        {id: 2, article_id: 1, parent_id: 1, author_name: "رضا کریمی",
         author_email: "reza@example.com", status: "approved",
         body: "ممنون از بازخوردتان؛ در مقاله بعدی درباره مهلت تنفس قبل از تعلیق می‌نویسیم.",
         created_at: isoDaysAgo(1), updated_at: isoDaysAgo(1)},
        {id: 3, article_id: 2, parent_id: null, author_name: "امیر حسینی",
         author_email: "amir@example.com", status: "pending",
         body: "برای قفل آی‌پی وقتی مشتری آی‌پی ثابت ندارد چه پیشنهادی دارید؟",
         created_at: isoDaysAgo(0), updated_at: isoDaysAgo(0)},
    ];
    const reactions = [
        {id: 1, target_type: "article", target_id: 1, fingerprint: "demo-reader-1", value: 1},
        {id: 2, target_type: "article", target_id: 1, fingerprint: "demo-reader-2", value: 1},
        {id: 3, target_type: "article", target_id: 2, fingerprint: "demo-reader-1", value: 1},
        {id: 4, target_type: "comment", target_id: 1, fingerprint: "demo-reader-2", value: 1},
    ];
    const ratings = [
        {id: 1, article_id: 1, fingerprint: "demo-reader-1", stars: 5},
        {id: 2, article_id: 1, fingerprint: "demo-reader-2", stars: 4},
        {id: 3, article_id: 2, fingerprint: "demo-reader-1", stars: 5},
    ];
    const bookmarks = [
        {id: 1, article_id: 1, fingerprint: "demo-reader-1"},
    ];
    return {
        categories, tags, articles, comments, reactions, ratings, bookmarks,
        views: [], nextCategoryId: 4, nextTagId: 4, nextArticleId: 8,
        nextCommentId: 4, nextReactionId: 5, nextRatingId: 4,
        nextBookmarkId: 2,
    };
}


function seed() {
    const now = new Date().toISOString();
    // Cron round: seed last-run / log timestamps a few hours back so
    // the task list reads like a live panel on first open.
    const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
    const productGroups = [
        {id: 1, name: "Server Tools", slug: "server-tools", description: "Control panels and server software.", color: "#7B6CFF", sort_order: 0, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
        {id: 2, name: "Business Apps", slug: "business-apps", description: "CRM, helpdesk and office tools.", color: "#C1165E", sort_order: 1, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
    ];
    const products = [
        {id: 1, name: "CloudPanel Pro", slug: "cloudpanel-pro", description: "Server control panel with license management.", status: "active", billing_cycles: ["monthly", "quarterly", "annual", "lifetime"], webhook_url: "https://example.com/hooks/lmp", webhook_events: ["license.created", "license.renewed", "license.expiring"], webhook_secret: "whsec_demo_cloudpanel", group_id: 1, key_prefix: "CPN", key_segments: 4, key_segment_length: 4, max_reissues: 3, security_overrides: null, notes: "Flagship product — priority support.", created_at: isoDaysAgo(30), updated_at: isoDaysAgo(2)},
        {id: 2, name: "CRM Suite", slug: "crm-suite", description: "Customer relationship management suite.", status: "active", billing_cycles: ["monthly", "semiannual", "annual"], webhook_url: null, webhook_events: [], webhook_secret: null, group_id: 2, key_prefix: null, key_segments: 4, key_segment_length: 4, max_reissues: 0, security_overrides: null, notes: null, created_at: isoDaysAgo(20), updated_at: isoDaysAgo(5)},
        {id: 3, name: "HelpDesk", slug: "helpdesk", description: "Support ticket system for small teams.", status: "active", billing_cycles: ["monthly", "annual", "biennial"], webhook_url: null, webhook_events: [], webhook_secret: null, group_id: 1, key_prefix: "HDK", key_segments: 3, key_segment_length: 4, max_reissues: 1, security_overrides: null, notes: null, created_at: isoDaysAgo(12), updated_at: isoDaysAgo(1)},
    ];
    // Products round (2026-12-15): type, lock toggles, priced periods
    // (whole amounts in the system currency) + version files.
    products.forEach((product) => Object.assign(product, {
        product_type: "license", license_key_length: null,
        lock_ip: true, lock_domain: true, lock_install_path: true,
        user_can_view_install_path: false, periods: [],
    }));
    products[0].periods = [
        {id: 1, product_id: 1, cycle: "monthly", duration_days: null, label: null, price: 50000, is_active: true, sort_order: 0, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
        {id: 2, product_id: 1, cycle: "annual", duration_days: null, label: null, price: 500000, is_active: true, sort_order: 1, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
    ];
    products[1].periods = [
        {id: 3, product_id: 2, cycle: "monthly", duration_days: null, label: null, price: 30000, is_active: true, sort_order: 0, created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
    ];
    // Client landing demo: every seeded product needs a priced period
    // so the public showcase shows real demo prices, not blanks.
    products[2].periods = [
        {id: 4, product_id: 3, cycle: "monthly", duration_days: null, label: null, price: 20000, is_active: true, sort_order: 0, created_at: isoDaysAgo(12), updated_at: isoDaysAgo(12)},
        {id: 5, product_id: 3, cycle: "annual", duration_days: null, label: null, price: 200000, is_active: true, sort_order: 1, created_at: isoDaysAgo(12), updated_at: isoDaysAgo(12)},
    ];
    const productFiles = [
        {id: 1, product_id: 1, version_label: "1.2.0", original_filename: "cloudpanel-pro-1.2.0.zip", content_type: "application/zip", size_bytes: 5242880, uploaded_by: "demo@demo.com", created_at: isoDaysAgo(2)},
    ];
    const lic = (id, productId, product, owner, status, expires, created, extra) => ({
        id, key: randomLicenseKey(products.find((p) => p.id === productId)), product, product_id: productId,
        billing_cycle: productId === 1 ? "annual" : productId === 2 ? "monthly" : "annual",
        owner_email: owner, status, expires_at: expires, max_activations: 5, activations: 1,
        allowed_domains: [], allowed_ips: [], install_path: null, reissue_count: 0, notes: null,
        created_at: created, updated_at: created, ...(extra || {}),
    });
    return {
        users: [
            {id: 1, email: "demo@demo.com", role: "admin", role_id: 1, display_name: "Demo Admin", avatar_url: null, phone: "+989000000000", totp_enabled: false, last_login_at: now, is_active: true, created_at: isoDaysAgo(30)},
            {id: 2, email: "manager@demo.com", role: "manager", role_id: 2, display_name: "Demo Manager", avatar_url: null, phone: null, totp_enabled: false, last_login_at: isoDaysAgo(1), is_active: true, created_at: isoDaysAgo(12)},
            {id: 3, email: "support@demo.com", role: "support", role_id: 3, display_name: "Demo Support", avatar_url: null, phone: null, totp_enabled: false, last_login_at: isoDaysAgo(2), is_active: true, created_at: isoDaysAgo(5)},
            {id: 4, email: "viewer@demo.com", role: "viewer", role_id: 4, display_name: "Demo Viewer", avatar_url: null, phone: null, totp_enabled: false, last_login_at: null, is_active: true, created_at: isoDaysAgo(3)},
        ],
        currentUserId: 1,
        // v3.0.16: demo passwords (change/forgot password rotate
        // them). Only the admin has one stored (demo1234); other
        // demo users accept any password, as before.
        demoPasswords: {1: DEMO_PASSWORD},
        demoResetToken: null,
        // Built-in roles (v2.3): same permission sets as the backend seed.
        roles: [
            {id: 1, name: "Admin", slug: "admin", description: "Full access to everything.", permissions: ["*"], is_builtin: true, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
            {id: 2, name: "Manager", slug: "manager", description: "Everything except managing users and roles.", permissions: ["products:write", "languages:write", "settings:write", "system:check-expiring", "audit:read", "security:license-locking", "security:captcha", "sms:read", "sms:write", "email:write", "telegram:write", "system:update-check", "dashboard:read"], is_builtin: true, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
            {id: 3, name: "Support", slug: "support", description: "Read everything.", permissions: ["dashboard:read", "sms:read"], is_builtin: true, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
            {id: 4, name: "Viewer", slug: "viewer", description: "Read-only.", permissions: ["dashboard:read"], is_builtin: true, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
        ],
        // Per-user preferences (v2.3): theme + dashboard layout.
        // v3.0.35: the demo admin's display calendar (calendar_system,
        // jalali | gregorian | hijri, default jalali) — the same key
        // the real backend stores per admin; the header popover, the
        // date-field picker and Settings > General all read it.
        preferences: {1: {calendar_system: "jalali"}},
        // Global license-security config (v2.3): the strict default.
        licenseSecurity: {strictness: "strict", enforce_domain_lock: true, enforce_ip_lock: true, enforce_install_path_lock: true, enforce_activation_limit: true, missing_lock_behavior: "deny"},
        products,
        productFiles,
        magazine: seedMagazine(),
        licenses: [
            lic(1, 1, "CloudPanel Pro", "acme@example.com", "active", isoDaysFromNow(200), isoDaysAgo(30), {billing_cycle: "annual", allowed_domains: ["acme.example.com"], activations: 3, max_activations: 10, notes: "Enterprise customer — renew early."}),
            lic(2, 1, "CloudPanel Pro", "studio@example.com", "active", isoDaysFromNow(30), isoDaysAgo(20), {billing_cycle: "quarterly", allowed_domains: ["studio.example.com"], allowed_ips: ["203.0.213.10"]}),
            lic(3, 2, "CRM Suite", "acme@example.com", "inactive", isoDaysAgo(10), isoDaysAgo(45), {billing_cycle: "monthly"}),
            lic(4, 3, "HelpDesk", "billing@example.com", "active", isoDaysFromNow(365), now, {billing_cycle: "annual", install_path: "/var/www/html"}),
            lic(5, 2, "CRM Suite", "studio@example.com", "active", isoDaysFromNow(120), isoDaysAgo(3), {billing_cycle: "semiannual", activations: 2}),
            lic(6, 1, "CloudPanel Pro", "ops@example.com", "active", null, isoDaysAgo(10), {billing_cycle: "lifetime", activations: 0}),
            lic(7, 3, "HelpDesk", "help@example.com", "active", isoDaysFromNow(15), isoDaysAgo(2), {billing_cycle: "monthly", allowed_domains: ["help.example.com"]}),
            lic(8, 2, "CRM Suite", "sales@example.com", "active", isoDaysFromNow(60), isoDaysAgo(1), {billing_cycle: "annual"}),
        ],
        languages: [
            {code: "en", name: "English", builtin: true, translations: {}},
            {code: "fa", name: "فارسی", builtin: true, translations: {}},
            {code: "de", name: "Deutsch (sample)", builtin: false, translations: {
                "common.appName": "License Manager Pro",
                "nav.dashboard": "Dashboard",
                "nav.products": "Produkte",
                "nav.users": "Benutzer",
                "nav.settings": "Einstellungen",
                "nav.about": "Über",
                "common.save": "Speichern",
                "common.cancel": "Abbrechen",
                "common.delete": "Löschen",
                "login.title": "Anmelden",
                "login.button": "Anmelden",
            }},
        ],
        deliveries: [
            {id: 1, product_id: 1, event: "license.created", url: "https://example.com/hooks/lmp", status_code: 200, success: true, created_at: isoDaysAgo(1)},
            {id: 2, product_id: 1, event: "license.renewed", url: "https://example.com/hooks/lmp", status_code: 200, success: true, created_at: isoDaysAgo(2)},
        ],
        settings: {
            app_version: APP_VERSION,
            latest_version: APP_VERSION,
            last_updated: new Date().toISOString().slice(0, 10),
            site_name: "License Manager Pro",
            // v3.0.20: per-language display names are NOT seeded —
            // mirroring the backend (database.py seeds only the
            // legacy site_name). The branding endpoint + Settings
            // fall back to the custom legacy name, else the
            // per-language defaults, so a pre-v3.0.20 custom name
            // keeps showing in both languages until the admin sets
            // the per-language names explicitly.
            logo_url: "./logo.svg",
            // v3.0.17: per-theme logos — both default to the LMP logo.
            logo_url_light: "",
            logo_url_dark: "",
            // v3.0.19: dashboard widget list caps — how many news items
            // / list rows a widget shows before it scrolls internally.
            widget_news_visible: "2",
            widget_list_rows: "5",
            // v3.0: panel domain ("" = request host), maintenance off.
            panel_domain: "",
            maintenance_mode: "off",
            maintenance_message: "",
            // v3.0: date calendar, 4-byte strip, 2FA channel, encoding, notes.
            // v3.0.19 fix: default is jalali (Shamsi), not gregorian.
            date_calendar: "jalali",
            strip_4byte: "on",
            twofa_channel: "totp",
            twofa_sms_pattern: "",
            twofa_sms_pattern_var: "",
            // Login SMS (phone login): its own pattern + variable +
            // free-text template, separate from the 2FA settings.
            login_sms_pattern: "",
            login_sms_pattern_var: "",
            login_sms_text: "کد ورود شما: %code%",
            // Login SMS code policy (OTP round): length / TTL / resend
            // cooldown / max resends / resend block. Phone-login ONLY.
            login_sms_code_length: "6",
            login_sms_code_ttl_seconds: "300",
            login_sms_resend_cooldown_seconds: "60",
            login_sms_max_resends: "3",
            login_sms_resend_block_seconds: "600",
            // Customer mobile verification (کاربران round).
            customer_sms_pattern: "",
            customer_sms_pattern_var: "",
            customer_sms_text: "کد تأیید شماره موبایل شما: %code%",
            // v3.0.16: brute-force limits (main-admin-only).
            bruteforce_max_attempts: "5",
            bruteforce_ban_minutes: "15",
            // Web terminal (terminal round): password gate by
            // default; rm/reboot/shutdown blocked for non-main admins.
            terminal_gate_mode: "password",
            terminal_blocked_commands: JSON.stringify(["rm", "reboot", "shutdown"]),
            // Session lifetime in hours (main-admin-only).
            session_duration_hours: "1",
            // Addon feature switches (both on by default).
            feature_ippanel_enabled: "on",
            feature_jibit_enabled: "on",
            system_encoding: "utf-8",
            product_notes_enabled: "on",
            system_currency: "toman",
            vat_percent: "10", official_invoice_enabled: "on", proforma_validity_days: "7",
            seller_name: "", seller_economic_code: "", seller_national_id: "",
            seller_register_number: "", seller_province: "", seller_county: "",
            seller_city: "", seller_address: "", seller_postal_code: "", seller_phone: "",
            invoice_signature_url: "", invoice_stamp_url: "", invoice_notes: "",
            // v3.0.14: Google/GitHub OAuth keys (plain settings; the
            // secrets are stored here in the demo only, never in prod).
            google_client_id: "",
            google_client_secret: "",
            github_client_id: "",
            github_client_secret: "",
            // v3.0: JSON configs (mirrors the backend settings).
            // v3.0.14: IPPanel is the only SMS provider — the demo seeds
            // a demo API key + sender so the IPPanel area works end to
            // end (the live backend returns 400 "IPPanel is not
            // configured" when no key is stored).
            sms_config: JSON.stringify({active_provider: "ippanel", providers: {ippanel: {api_key: "demo-key", sender: "+9810001234"}}}),
            email_config: JSON.stringify({}),
            telegram_config: JSON.stringify({bot_token: "", bot_username: "", chat_ids: []}),
            notification_channels: JSON.stringify({}),
            notification_texts: JSON.stringify({}),
            sms_ippanel_patterns: JSON.stringify({}),
            // Analytics: empty GTM/GA ids = nothing injected (demo).
            ga_measurement_id: "",
            gtm_container_id: "",
            // Clarity: no project ID (nothing injected), but a demo
            // Data Export token so the insights cards show in demo.
            clarity_project_id: "",
            clarity_api_token: "demo-clarity-token",
        },
        product_groups: productGroups,
        // Customers (کاربران round): natural persons, distinct from
        // the admin users above.
        customer_groups: [
            {id: 1, name: "ویژه", description: null, discount_percent: 10, official_invoice_allowed: true, created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
            {id: 2, name: "عادی", description: null, discount_percent: 0, official_invoice_allowed: true, created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
        ],
        customers: [
            {id: 1, full_name: "علی رضایی", father_name: "محمد", birth_date: "1990-05-10", email: "ali@example.com", mobile: "09123456789", national_code: "0012345679", status: "active", group_id: 1, postal_code: "1234567890", province: "تهران", county: "تهران", city: "تهران", village: null, district: "مرکزی", street: "خیابان ولیعصر", plaque: "۱۲", floor: "۳", address: "تهران، خیابان ولیعصر، پلاک ۱۲، طبقه ۳", permissions: {portal_login: true, view_services: true, support_tickets: false}, notes: null, has_password: true, totp_enabled: false, backup_codes_remaining: 0, mobile_verified: true, mobile_verified_at: isoDaysAgo(2), shahkar_status: "matched", shahkar_matched: true, shahkar_checked_at: isoDaysAgo(2), shahkar_message: "کدملی و شماره موبایل با هم تطابق دارند (شاهکار).", email_verified: true, email_verified_at: isoDaysAgo(2), created_at: isoDaysAgo(20), updated_at: isoDaysAgo(2)},
            {id: 2, full_name: "سارا محمدی", father_name: "رضا", birth_date: "1995-09-21", email: "sara@example.com", mobile: "09120000000", national_code: null, status: "active", group_id: 2, postal_code: null, province: "اصفهان", county: "اصفهان", city: "اصفهان", village: null, district: null, street: null, plaque: null, floor: null, address: null, permissions: {portal_login: true, view_services: false, support_tickets: false}, notes: null, has_password: false, totp_enabled: false, backup_codes_remaining: 0, mobile_verified: false, mobile_verified_at: null, shahkar_status: "not_checked", shahkar_matched: null, shahkar_checked_at: null, shahkar_message: null, email_verified: false, email_verified_at: null, created_at: isoDaysAgo(10), updated_at: isoDaysAgo(10)},
            {id: 3, full_name: "مریم کریمی", father_name: "حسن", birth_date: "1988-01-15", email: "maryam@example.com", mobile: "09121111111", national_code: "1234567891", status: "suspended", group_id: 2, postal_code: null, province: "مشهد", county: "مشهد", city: "مشهد", village: null, district: null, street: null, plaque: null, floor: null, address: null, permissions: {}, notes: null, has_password: true, totp_enabled: true, backup_codes_remaining: 8, mobile_verified: true, mobile_verified_at: isoDaysAgo(5), shahkar_status: "not_matched", shahkar_matched: false, shahkar_checked_at: isoDaysAgo(5), shahkar_message: "کدملی و شماره موبایل با هم تطابق ندارند (شاهکار).", email_verified: false, email_verified_at: null, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(5)},
            {id: 4, customer_type: "legal", legal_national_code: "14012463917", economic_code: "411234567890", company_name: "شرکت نمونه", company_register_number: "123456", company_register_date: "13900101", company_registration_unit: "اداره ثبت شرکت‌های تهران", company_type: "سهامی خاص", company_state: "فعال", company_address: "تهران، خیابان ولیعصر، پلاک ۱۲", company_total_stock: "1000000", company_signature_authority: "مدیرعامل", company_province: "تهران", company_city: "تهران", company_postal_code: "1234567890", company_checked_at: isoDaysAgo(3), full_name: "رضا احمدی", father_name: "علی", birth_date: "1985-03-20", email: "info@example.com", mobile: "09122222222", national_code: "0084575948", status: "active", group_id: 1, postal_code: null, province: "تهران", county: "تهران", city: "تهران", village: null, district: null, street: null, plaque: null, floor: null, address: null, permissions: {portal_login: true, view_services: true, support_tickets: true}, notes: null, has_password: true, totp_enabled: false, backup_codes_remaining: 0, mobile_verified: true, mobile_verified_at: isoDaysAgo(3), shahkar_status: "matched", shahkar_matched: true, shahkar_checked_at: isoDaysAgo(3), shahkar_message: "کدملی و شماره موبایل با هم تطابق دارند (شاهکار).", email_verified: true, email_verified_at: isoDaysAgo(3), created_at: isoDaysAgo(15), updated_at: isoDaysAgo(3)},
        ],
        nextCustomerId: 5,
        nextCustomerGroupId: 3,
        notifications: [
            {id: 1, user_id: null, title: "Welcome to v3.0.13", message: "The login page fits on phones without scrolling now — the login box sits higher on short screens.", type: "info", link: "/admin/docs", is_read: false, created_at: isoDaysAgo(1)},
            {id: 2, user_id: null, title: "License expiring soon", message: "License LIC-XXXX-XXXX-XXXX (HelpDesk) expires in 15 days.", type: "warning", link: "/admin/products", is_read: false, created_at: isoDaysAgo(1)},
            {id: 3, user_id: null, title: "License created", message: "A new CRM Suite license was created for sales@example.com.", type: "success", link: "/admin/products", is_read: true, created_at: isoDaysAgo(2)},
        ],
        blacklist: [],
        // v3.0.23: custom calendar events (see nextCalendarEventId below).
        calendarEvents: [],
        activations: [
            {id: 1, license_id: 1, fingerprint: "fp-demo-acme-01", label: "acme-web-01", created_at: isoDaysAgo(10)},
        ],
        audit_logs: [
            {id: 1, actor_email: "demo@demo.com", action: "license.create", entity: "license", entity_id: 8, details: {key: "LIC-XXXX-XXXX-XXXX", product: "CRM Suite"}, created_at: isoDaysAgo(1)},
            {id: 2, actor_email: "manager@demo.com", action: "product.update", entity: "product", entity_id: 1, details: {name: "CloudPanel Pro"}, created_at: isoDaysAgo(2)},
            {id: 3, actor_email: "demo@demo.com", action: "user.create", entity: "user", entity_id: 4, details: {email: "viewer@demo.com", role: "viewer"}, created_at: isoDaysAgo(3)},
            {id: 4, actor_email: "support@demo.com", action: "license.renew", entity: "license", entity_id: 7, details: {billing_cycle: "monthly"}, created_at: isoDaysAgo(2)},
            {id: 5, actor_email: "demo@demo.com", action: "api_key.create", entity: "api_key", entity_id: 3, details: {access_rights: ["get_license_info"]}, created_at: isoDaysAgo(5)},
            // v3.0: per-channel send logs (demo seed for the Logs channel
            // filters + the dashboard sending charts).
            {id: 6, actor_email: "system", action: "notify.email_sent", entity: "notification", entity_id: null, details: {event: "license_created", channel: "email", to: "acme@example.com"}, created_at: isoDaysAgo(0)},
            {id: 7, actor_email: "system", action: "notify.email_sent", entity: "notification", entity_id: null, details: {event: "license_created", channel: "email", to: "studio@example.com"}, created_at: isoDaysAgo(0)},
            {id: 8, actor_email: "system", action: "notify.email_failed", entity: "notification", entity_id: null, details: {event: "license_expiring", channel: "email", to: "sales@example.com"}, created_at: isoDaysAgo(0)},
            {id: 9, actor_email: "system", action: "notify.sms_sent", entity: "notification", entity_id: null, details: {event: "license_expiring", channel: "sms", to: "+989000000000"}, created_at: isoDaysAgo(1)},
            {id: 10, actor_email: "system", action: "notify.telegram_sent", entity: "notification", entity_id: null, details: {event: "license_created", channel: "telegram", to: ""}, created_at: isoDaysAgo(1)},
            {id: 11, actor_email: "system", action: "twofa.email_sent", entity: "notification", entity_id: null, details: {event: "twofa_code", channel: "email", to: "demo@demo.com"}, created_at: isoDaysAgo(2)},
            {id: 12, actor_email: "system", action: "notify.email_sent", entity: "notification", entity_id: null, details: {event: "license_expiring", channel: "email", to: "help@example.com"}, created_at: isoDaysAgo(3)},
            {id: 13, actor_email: "system", action: "notify.sms_failed", entity: "notification", entity_id: null, details: {event: "license_expired", channel: "sms", to: "+989000000000"}, created_at: isoDaysAgo(5)},
            {id: 14, actor_email: "system", action: "notify.telegram_sent", entity: "notification", entity_id: null, details: {event: "webhook_failed", channel: "telegram", to: ""}, created_at: isoDaysAgo(7)},
            {id: 15, actor_email: "system", action: "notify.email_sent", entity: "notification", entity_id: null, details: {event: "license_renewed", channel: "email", to: "ops@example.com"}, created_at: isoDaysAgo(9)},
            {id: 16, actor_email: "system", action: "service_status.check_failed", entity: "service", entity_id: "email", details: {event: "service_status_check", channel: "system", service: "email", status: "unreachable", detail: "Connection timed out"}, created_at: isoDaysAgo(4)},
            // Audit-logs round: scoped firewall / network / database
            // seed rows (several staff actors, varied actions/dates/
            // results, before/after details) for the per-page log tabs.
            {id: 17, actor_email: "demo@demo.com", action: "firewall.rule.create", entity: "firewall_rule", entity_id: 1, details: {before: null, after: {action: "allow", direction: "in", protocol: "tcp", port: 22, source: null, comment: "SSH"}}, result: "success", created_at: isoDaysAgo(1)},
            {id: 18, actor_email: "demo@demo.com", action: "firewall.rule.create", entity: "firewall_rule", entity_id: 2, details: {before: null, after: {action: "allow", direction: "in", protocol: "tcp", port: 443, source: null, comment: "HTTPS"}}, result: "success", created_at: isoDaysAgo(1)},
            {id: 19, actor_email: "manager@demo.com", action: "firewall.rule.update", entity: "firewall_rule", entity_id: 1, details: {before: {port: 22, comment: "SSH"}, after: {port: 2222, comment: "SSH (moved)"}}, result: "success", created_at: isoDaysAgo(2)},
            {id: 20, actor_email: "support@demo.com", action: "firewall.rule.delete", entity: "firewall_rule", entity_id: 4, details: {before: {action: "deny", direction: "in", protocol: "tcp", port: 23, source: "203.0.113.0/24", comment: "Block Telnet from bad range"}, after: null}, result: "success", created_at: isoDaysAgo(3)},
            {id: 21, actor_email: "demo@demo.com", action: "firewall.enable", entity: "firewall", entity_id: null, details: {before: {enabled: false}, after: {enabled: true}}, result: "success", created_at: isoDaysAgo(4)},
            {id: 22, actor_email: "manager@demo.com", action: "firewall.defaults.update", entity: "firewall", entity_id: null, details: {before: {incoming: "allow", outgoing: "allow"}, after: {incoming: "deny", outgoing: "allow"}, error: "Backend rejected the change (HTTP 503)"}, result: "failure", created_at: isoDaysAgo(5)},
            {id: 23, actor_email: "demo@demo.com", action: "network.address.create", entity: "network_interface", entity_id: "eth0", details: {before: null, after: {address: "192.168.0.50", prefix: 24}}, result: "success", created_at: isoDaysAgo(1)},
            {id: 24, actor_email: "support@demo.com", action: "network.route.create", entity: "network_route", entity_id: "10.0.0.0/8", details: {before: null, after: {destination: "10.0.0.0/8", gateway: "192.168.0.254", interface: "eth0", metric: 200}}, result: "success", created_at: isoDaysAgo(2)},
            {id: 25, actor_email: "demo@demo.com", action: "network.interface.down", entity: "network_interface", entity_id: "eth1", details: {before: {state: "up"}, after: {state: "down"}}, result: "success", created_at: isoDaysAgo(3)},
            {id: 26, actor_email: "demo@demo.com", action: "network.gateway.update", entity: "network_gateway", entity_id: null, details: {before: {gateway: "192.168.0.1"}, after: {gateway: "192.168.0.254"}, error: "Backend rejected the change (HTTP 503)"}, result: "failure", created_at: isoDaysAgo(6)},
            {id: 27, actor_email: "support@demo.com", action: "network.interface.mtu", entity: "network_interface", entity_id: "eth0", details: {before: {mtu: 1500}, after: {mtu: 9000}}, result: "success", created_at: isoDaysAgo(7)},
            {id: 28, actor_email: "demo@demo.com", action: "database.create", entity: "database", entity_id: "shop_db", details: {before: null, after: {name: "shop_db", collation: "utf8mb4_unicode_ci"}}, result: "success", created_at: isoDaysAgo(1)},
            {id: 29, actor_email: "support@demo.com", action: "database.row.delete", entity: "database_table", entity_id: "license_manager.licenses", details: {before: {id: 42, owner_email: "audit@example.com", product: "CRM Suite"}, after: null}, result: "success", created_at: isoDaysAgo(2)},
            {id: 30, actor_email: "demo@demo.com", action: "database.sql.run", entity: "database", entity_id: null, details: {sql: "SELECT * FROM licenses WHERE status = 'expired'", affected_rows: 3}, result: "success", created_at: isoDaysAgo(3)},
            {id: 31, actor_email: "support@demo.com", action: "database.user.create", entity: "database_user", entity_id: "report_user@localhost", details: {before: null, after: {user: "report_user", host: "localhost"}}, result: "success", created_at: isoDaysAgo(8)},
            {id: 32, actor_email: "demo@demo.com", action: "database.column.create", entity: "database_table", entity_id: "license_manager.licenses", details: {before: null, after: {table: "licenses", column: "notes", type: "text"}, error: "Backend rejected the change (HTTP 503)"}, result: "failure", created_at: isoDaysAgo(9)},
            // Security (Reza 2026-12-13): a details payload carrying a
            // secret — the log tab must render it as Hidden/پنهان,
            // never the real value (PageAuditLogs SECRET_FIELD_NAMES).
            {id: 33, actor_email: "demo@demo.com", action: "database.user.create", entity: "database_user", entity_id: "app_user@%", details: {before: null, after: {user: "app_user", host: "%", password: "s3cr3t-must-never-render"}}, result: "success", created_at: isoDaysAgo(0)},
            // Terminal round: scoped terminal seed rows for the
            // terminal page's log tab (session, command, blocked).
            {id: 34, actor_email: "demo@demo.com", action: "terminal.session.open", entity: "terminal", entity_id: null, details: {gate_mode: "password"}, result: "success", created_at: isoDaysAgo(1)},
            {id: 35, actor_email: "demo@demo.com", action: "terminal.command", entity: "terminal", entity_id: null, details: {command: "systemctl status license-manager"}, result: "success", created_at: isoDaysAgo(1)},
            {id: 36, actor_email: "manager@demo.com", action: "terminal.command.blocked", entity: "terminal", entity_id: null, details: {command: "reboot"}, result: "failure", created_at: isoDaysAgo(2)},
            // FTP round: scoped ftp seed rows for the FTP page's log tab.
            {id: 37, actor_email: "demo@demo.com", action: "ftp.account.create", entity: "ftp_account", entity_id: "shopfiles", details: {before: null, after: {username: "shopfiles", home_dir: "/home/ftp/shopfiles", quota_mb: 5120, enabled: true}}, result: "success", created_at: isoDaysAgo(1)},
            {id: 38, actor_email: "demo@demo.com", action: "ftp.service.restart", entity: "ftp_service", entity_id: null, details: {before: {running: true}, after: {running: true}}, result: "success", created_at: isoDaysAgo(2)},
            {id: 39, actor_email: "manager@demo.com", action: "ftp.settings.update", entity: "ftp_settings", entity_id: null, details: {before: {max_clients: 50}, after: {max_clients: 100}}, result: "success", created_at: isoDaysAgo(3)},
            {id: 40, actor_email: "demo@demo.com", action: "ftp.ssl.letsencrypt", entity: "ftp_ssl", entity_id: null, details: {before: {source: "none"}, after: {source: "letsencrypt"}}, result: "success", created_at: isoDaysAgo(4)},
            // SSL round: scoped ssl seed rows for the SSL page's log tab.
            {id: 41, actor_email: "demo@demo.com", action: "ssl.letsencrypt", entity: "ssl_certificate", entity_id: "panel.example.com", details: {domain: "panel.example.com", type: "letsencrypt"}, result: "success", created_at: isoDaysAgo(30)},
            {id: 42, actor_email: "manager@demo.com", action: "ssl.settings.update", entity: "ssl_settings", entity_id: null, details: {before: {force_https: false}, after: {force_https: true}}, result: "success", created_at: isoDaysAgo(2)},
            // Jibit round: scoped jibit seed rows for the page log tab.
            {id: 43, actor_email: "demo@demo.com", action: "jibit.query", entity: "jibit", entity_id: "postal.address", details: {operation: "postal.address", inputs: {code: "123••••90"}}, result: "success", created_at: isoDaysAgo(1)},
            {id: 44, actor_email: "demo@demo.com", action: "jibit.settings.test", entity: "jibit", entity_id: null, details: {}, result: "success", created_at: isoDaysAgo(2)},
            // File Manager round: scoped files seed rows for the page log tab.
            {id: 45, actor_email: "demo@demo.com", action: "files.file.create", entity: "file", entity_id: "site:robots.txt", details: {root: "site", path: "robots.txt"}, result: "success", created_at: isoDaysAgo(1)},
            {id: 46, actor_email: "demo@demo.com", action: "files.file.upload", entity: "file", entity_id: "site:uploads/banner.jpg", details: {root: "site", path: "uploads/banner.jpg"}, result: "success", created_at: isoDaysAgo(1)},
            {id: 47, actor_email: "manager@demo.com", action: "files.file.edit", entity: "file", entity_id: "site:index.html", details: {root: "site", path: "index.html"}, result: "success", created_at: isoDaysAgo(2)},
            {id: 48, actor_email: "demo@demo.com", action: "files.folder.create", entity: "file", entity_id: "site:uploads", details: {root: "site", path: "uploads"}, result: "success", created_at: isoDaysAgo(3)},
        ],

        // Tickets round (2026-12-15): departments + tickets + thread.
        departments: [
            {id: 1, name_fa: "پشتیبانی فنی", name_en: "Technical Support", description_fa: "مشکلات فنی و خطاهای پنل", description_en: "Technical problems and panel errors", is_active: true, sort_order: 0, default_priority: "high", created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
            {id: 2, name_fa: "مالی و فروش", name_en: "Billing & Sales", description_fa: "پرداخت، فاکتور و تمدید", description_en: "Payments, invoices and renewals", is_active: true, sort_order: 1, default_priority: "medium", created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
            {id: 3, name_fa: "عمومی", name_en: "General", description_fa: "سؤال‌های عمومی", description_en: "General questions", is_active: false, sort_order: 2, default_priority: "low", created_at: isoDaysAgo(20), updated_at: isoDaysAgo(20)},
        ],
        tickets: [
            {id: 1, subject: "مشکل ورود به پنل", department_id: 1, customer_id: 101, customer_name: "مشتری نمونه", customer_mobile: "09120000000", customer_email: "customer@example.com", status: "open", priority: "urgent", assignee_id: 3, created_by_id: 1, source: "admin", admin_unread: true, customer_unread: false, last_reply_at: hoursAgo(2), last_reply_by: "customer", closed_at: null, created_at: isoDaysAgo(1), updated_at: hoursAgo(2)},
            {id: 2, subject: "درخواست فاکتور تمدید", department_id: 2, customer_id: 102, customer_name: "شرکت نمونه", customer_mobile: "09121111111", customer_email: "billing@example.com", status: "answered", priority: "medium", assignee_id: 2, created_by_id: 1, source: "admin", admin_unread: false, customer_unread: true, last_reply_at: hoursAgo(5), last_reply_by: "admin", closed_at: null, created_at: isoDaysAgo(2), updated_at: hoursAgo(5)},
            {id: 3, subject: "سؤال درباره فعال‌سازی", department_id: 1, customer_id: null, customer_name: "کاربر مهمان", customer_mobile: null, customer_email: "guest@example.com", status: "closed", priority: "low", assignee_id: null, created_by_id: 1, source: "admin", admin_unread: false, customer_unread: false, last_reply_at: isoDaysAgo(3), last_reply_by: "admin", closed_at: now, created_at: isoDaysAgo(4), updated_at: now},
        ],
        ticketMessages: [
            {id: 1, ticket_id: 1, author_type: "admin", author_id: 1, author_name: "Demo Admin", body: "سلام، تیکت شما برای بررسی مشکل ورود ثبت شد.", is_internal_note: false, notification_status: null, created_at: isoDaysAgo(1)},
            {id: 2, ticket_id: 1, author_type: "customer", author_id: null, author_name: "مشتری نمونه", body: "ممنون، هنوز خطای ورود می‌گیرم.", is_internal_note: false, notification_status: null, created_at: hoursAgo(2)},
            {id: 3, ticket_id: 1, author_type: "admin", author_id: 3, author_name: "Demo Support", body: "یادداشت داخلی: لاگ ورود بررسی شود.", is_internal_note: true, notification_status: null, created_at: hoursAgo(1)},
            {id: 4, ticket_id: 2, author_type: "admin", author_id: 1, author_name: "Demo Admin", body: "فاکتور تمدید برای شما صادر شد.", is_internal_note: false, notification_status: "email:sent", created_at: hoursAgo(5)},
            {id: 5, ticket_id: 3, author_type: "admin", author_id: 1, author_name: "Demo Admin", body: "راهنمای فعال‌سازی ارسال شد.", is_internal_note: false, notification_status: null, created_at: isoDaysAgo(3)},
        ],
        ticketAttachments: [
            {id: 1, ticket_id: 1, message_id: 2, filename: "error-log.txt", content_type: "text/plain", size_bytes: 128, created_at: hoursAgo(2)},
        ],
        nextDepartmentId: 4,
        nextTicketId: 4,
        nextTicketMessageId: 6,
        nextTicketAttachmentId: 2,
        // Finance round seed.
        orders: [
            {id: 1, number: "ORD-000001", customer_id: 1, status: "paid", payment_status: "paid", discount_percent: 10, currency: "toman", notes: null, paid_at: isoDaysAgo(2), items: [{id: 1, product_id: 1, period_id: 1, product_name: "CloudPanel Pro", period_label: "ماهانه", cycle: "monthly", duration_days: 30, quantity: 1, unit_price: 150000, license_id: 1, service_id: 1}], created_at: isoDaysAgo(2), updated_at: isoDaysAgo(2)},
            {id: 2, number: "ORD-000002", customer_id: 4, status: "pending", payment_status: "unpaid", discount_percent: 10, currency: "toman", notes: null, paid_at: null, items: [{id: 1, product_id: 2, period_id: null, product_name: "CRM Suite", period_label: null, cycle: null, duration_days: null, quantity: 2, unit_price: 200000, license_id: null, service_id: null}], created_at: isoDaysAgo(1), updated_at: isoDaysAgo(1)},
        ],
        invoices: [
            {id: 1, kind: "official", number: 1, serial: "OFF-1", order_id: 1, customer_id: 1, status: "paid", subtotal: 150000, discount_amount: 15000, vat_percent: 10, vat_amount: 13500, total: 148500, currency: "toman", seller: {name: "فروشنده نمونه", economic_code: "", national_id: "", register_number: "", province: "تهران", county: "تهران", city: "تهران", address: "", postal_code: "", phone: ""}, buyer: {name: "علی رضایی", customer_type: "natural", province: "تهران", county: "تهران", city: "تهران", address: "تهران، خیابان ولیعصر، پلاک ۱۲", economic_code: null, postal_code: "1234567890", national_id: "0012345679", register_number: null, phone: "09123456789", email: "ali@example.com"}, notes: null, validity_days: null, due_date: null, paid_at: isoDaysAgo(2), amount_in_words: "", items: [{id: 1, description: "CloudPanel Pro — ماهانه", quantity: 1, unit_price: 150000, discount_amount: 15000, vat_amount: 13500, total: 148500, line_total: 150000}], created_at: isoDaysAgo(2), updated_at: isoDaysAgo(2)},
            {id: 2, kind: "proforma", number: 1, serial: "PF-1", order_id: 2, customer_id: 4, status: "unpaid", subtotal: 400000, discount_amount: 40000, vat_percent: 0, vat_amount: 0, total: 360000, currency: "toman", seller: {name: "فروشنده نمونه"}, buyer: {name: "شرکت نمونه", customer_type: "legal"}, notes: null, validity_days: 7, due_date: null, paid_at: null, amount_in_words: "", items: [{id: 1, description: "CRM Suite", quantity: 2, unit_price: 200000, discount_amount: 40000, vat_amount: 0, total: 360000, line_total: 400000}], created_at: isoDaysAgo(1), updated_at: isoDaysAgo(1)},
        ],
        transactions: [
            {id: 1, kind: "income", amount: 135000, currency: "toman", customer_id: 1, order_id: 1, invoice_id: 1, method: "کارت‌به‌کارت", reference: "1001", description: "پرداخت سفارش", occurred_at: isoDaysAgo(2), created_at: isoDaysAgo(2)},
        ],
        customerServices: [
            {id: 1, customer_id: 1, order_id: 1, product_id: 1, license_id: 1, license_key: "LIC-DEMO-0001", name: "CloudPanel Pro", period_label: "ماهانه", status: "active", starts_at: isoDaysAgo(2), expires_at: isoDaysAgo(-28), created_at: isoDaysAgo(2)},
        ],
        emailLogs: [
            {id: 1, customer_id: 1, recipient: "ali@example.com", subject: "فاکتور OFF-1", body: "", status: "sent", error: null, created_at: isoDaysAgo(2)},
        ],
        nextOrderId: 3, nextInvoiceId: 3, nextTransactionId: 2,
        nextServiceId: 2, nextEmailLogId: 2,
        nextLicenseId: 9,
        nextUserId: 5,
        nextProductId: 4,
        nextPeriodId: 6,
        nextProductFileId: 2,
        nextDeliveryId: 3,
        nextAuditLogId: 49,
        nextGroupId: 3,
        nextNotificationId: 4,
        nextBlacklistId: 1,
        nextActivationId: 2,
        nextRoleId: 5,
        nextCalendarEventId: 1,
        // Firewall / network / database demo state (2026-12-13):
        // stateful mock for /firewall/*, /network/* and /database/*,
        // mirroring the API contract. Persisted in the demo DB like
        // everything else here; the loadDb backfill below seeds it
        // into demo DBs saved before this round.
        // System Monitor demo state (monitor round): the series itself
        // is generated deterministically per request (see the monitor
        // handlers at the end of mockRequest); only the toggle,
        // retention and clear/disable timestamps persist.
        monitor: {
            enabled: true,
            retention_days: 30,
            cleared_at: 0,
            disabled_at: 0,
        },
        // WAF demo state (waf round): settings, lists, region, traffic
        // and custom rules persist; blockade records and chart series
        // are generated deterministically per request (see the waf
        // handlers at the end of mockRequest), like the monitor series.
        waf: {
            settings: {
                enabled: true, cc_enabled: true, cc_rate_per_sec: 20, cc_burst: 40,
                cc_status: 503, request_defense_threshold: 20, static_protection: false,
                crawl_protection: true, fake_spider: true, waiting_room: false,
                waiting_room_rate_per_sec: 10,
                threat_categories: {sqli: true, xss: true, cmdexec: true, traversal: true, scanner: true},
                sensitive_words: [], scan_detection: true,
                // Suspicious-IP challenge (challenge round): enabled in
                // demo to showcase the card; backend default is off.
                challenge: {
                    enabled: true, cookie_hours: 24,
                    sources: {threat_feeds: true, tor: true, behavioral: true},
                    behavioral_block_threshold: 5, behavioral_window_minutes: 60,
                    behavioral_rate_threshold: 600, pow_difficulty: 17, stage2_attempts: 3,
                },
            },
            lists: {
                "ip-whitelist": [
                    {id: 1, value: "127.0.0.1", end_value: "127.0.0.255", remarks: "Loopback", created_at: isoDaysAgo(30)},
                    {id: 2, value: "192.168.1.10", end_value: null, remarks: "Office", created_at: isoDaysAgo(12)},
                ],
                "ip-blacklist": [
                    {id: 3, value: "203.0.113.44", end_value: null, remarks: "Repeated SQL injection", created_at: isoDaysAgo(3)},
                    {id: 4, value: "198.51.100.0/24", end_value: null, remarks: "Scanner range", created_at: isoDaysAgo(6)},
                ],
                "ua-whitelist": [
                    {id: 5, value: "Googlebot", end_value: null, remarks: "Search crawler", created_at: isoDaysAgo(20)},
                ],
                "ua-blacklist": [
                    {id: 6, value: "sqlmap", end_value: null, remarks: "Attack tool", created_at: isoDaysAgo(9)},
                    {id: 7, value: "masscan", end_value: null, remarks: "Port scanner", created_at: isoDaysAgo(9)},
                ],
                "url-whitelist": [
                    {id: 8, value: "/api/health", end_value: null, remarks: "Health check", created_at: isoDaysAgo(15)},
                ],
                "url-blacklist": [
                    {id: 9, value: "/wp-admin", end_value: null, remarks: "Not a WordPress site", created_at: isoDaysAgo(11)},
                    {id: 10, value: "/.env", end_value: null, remarks: "Secret file probe", created_at: isoDaysAgo(11)},
                ],
            },
            region: [
                {id: 1, country_code: "BR", enabled: true, status_code: 444, action: "intercept"},
                {id: 2, country_code: "AU", enabled: true, status_code: 403, action: "intercept"},
                {id: 3, country_code: "US", enabled: true, status_code: 503, action: "pass"},
            ],
            traffic: [
                {id: 1, name: "api_login_10", url_pattern: "/api/auth/login", rate_per_sec: 10, action_status: 503, enabled: true, hits: 42},
                {id: 2, name: "otp_5", url_pattern: "/api/auth/phone", rate_per_sec: 5, action_status: 503, enabled: true, hits: 17},
            ],
            custom: [
                {id: 1, name: "block-debug-params", enabled: true, hits: 23, action_status: 403,
                 conditions: [{field: "param", operator: "contains", value: "XDEBUG_SESSION_START"}]},
                {id: 2, name: "old-scanner-ua", enabled: true, hits: 6, action_status: 444,
                 conditions: [{field: "ua", operator: "contains", value: "Nmap"},
                              {field: "method", operator: "equals", value: "GET"}]},
            ],
            nextListId: 11, nextRegionId: 4, nextTrafficId: 3, nextCustomId: 3,
            cleared_at: 0, last_apply: null,
        },
        // Cron demo state (cron round): tasks of every type, the script
        // library and per-task execution logs persist; next_run_at is
        // computed from the cycle per request (see the cron handlers
        // at the end of mockRequest), like the monitor series.
        cron: {
            tasks: [
                {id: 1, name: "Renew Let's Encrypt Certificate", type: "shell", enabled: true,
                 cycle: {kind: "daily", interval: null, minute: 38, hour: 2, day_of_week: null, day_of_month: null},
                 execute_user: "root", script: "certbot renew --quiet\nnginx -s reload",
                 url: null, user_agent: null, backup_dir: null, keep_count: null,
                 source_path: null, exclusions: null,
                 last_run_at: hoursAgo(9), last_status: "success", created_at: isoDaysAgo(30)},
                {id: 2, name: "Backup Database [ALL]", type: "backup_database", enabled: true,
                 cycle: {kind: "daily", interval: null, minute: 30, hour: 1, day_of_week: null, day_of_month: null},
                 execute_user: "root", script: null, url: null, user_agent: null,
                 backup_dir: "/www/backup/database", keep_count: 3,
                 source_path: null, exclusions: null,
                 last_run_at: hoursAgo(10), last_status: "success", created_at: isoDaysAgo(28)},
                {id: 3, name: "Backup Directory [/www/wwwroot]", type: "backup_directory", enabled: true,
                 cycle: {kind: "weekly", interval: null, minute: 30, hour: 1, day_of_week: 1, day_of_month: null},
                 execute_user: "root", script: null, url: null, user_agent: null,
                 backup_dir: "/www/backup/site", keep_count: 3,
                 source_path: "/www/wwwroot", exclusions: "*/cache\n*.log",
                 last_run_at: isoDaysAgo(2), last_status: "success", created_at: isoDaysAgo(28)},
                {id: 4, name: "Warm up homepage cache", type: "access_url", enabled: true,
                 cycle: {kind: "minutes", interval: 5, minute: null, hour: null, day_of_week: null, day_of_month: null},
                 execute_user: "lmp", script: null, url: "https://example.com/",
                 user_agent: "Mozilla/5.0 (compatible; LicenseManagerPro/1.0)",
                 backup_dir: null, keep_count: null, source_path: null, exclusions: null,
                 last_run_at: hoursAgo(0.1), last_status: "success", created_at: isoDaysAgo(12)},
                {id: 5, name: "Cut Log [ALL]", type: "cut_log", enabled: true,
                 cycle: {kind: "daily", interval: null, minute: 30, hour: 1, day_of_week: null, day_of_month: null},
                 execute_user: "root", script: null, url: null, user_agent: null,
                 backup_dir: null, keep_count: 180,
                 source_path: "/www/wwwlogs/access.log", exclusions: null,
                 last_run_at: hoursAgo(10), last_status: "success", created_at: isoDaysAgo(28)},
                {id: 6, name: "[Do Not Delete] Scheduled task check", type: "shell", enabled: false,
                 cycle: {kind: "hourly", interval: null, minute: 0, hour: null, day_of_week: null, day_of_month: null},
                 execute_user: "root", script: "systemctl is-active license-manager",
                 url: null, user_agent: null, backup_dir: null, keep_count: null,
                 source_path: null, exclusions: null,
                 last_run_at: isoDaysAgo(1), last_status: "failed", created_at: isoDaysAgo(20)},
                {id: 7, name: "Monthly license report", type: "shell", enabled: true,
                 cycle: {kind: "monthly", interval: null, minute: 0, hour: 3, day_of_week: null, day_of_month: 1},
                 execute_user: "lmp", script: "echo \"monthly report\" > /www/backup/report.txt",
                 url: null, user_agent: null, backup_dir: null, keep_count: null,
                 source_path: null, exclusions: null,
                 last_run_at: isoDaysAgo(13), last_status: "success", created_at: isoDaysAgo(25)},
            ],
            scripts: [
                {id: 1, name: "Clean temporary files", description: "Remove stale files from /tmp",
                 content: "find /tmp -type f -mtime +7 -delete\necho done", created_at: isoDaysAgo(20)},
                {id: 2, name: "Check disk space", description: "Print disk usage of the root filesystem",
                 content: "df -h /", created_at: isoDaysAgo(18)},
                {id: 3, name: "Renew SSL certificate", description: "Renew certificates and reload nginx",
                 content: "certbot renew --quiet\nnginx -s reload", created_at: isoDaysAgo(15)},
            ],
            logs: {
                "1": [
                    {id: 1, started_at: hoursAgo(9), finished_at: hoursAgo(8.99), duration_seconds: 24,
                     exit_code: 0, status: "success", trigger: "cron",
                     output_tail: "Certificate not yet due for renewal\nnginx: configuration file test is successful"},
                    {id: 2, started_at: isoDaysAgo(1), finished_at: isoDaysAgo(1), duration_seconds: 31,
                     exit_code: 0, status: "success", trigger: "cron",
                     output_tail: "Certificate not yet due for renewal"},
                ],
                "2": [
                    {id: 3, started_at: hoursAgo(10), finished_at: hoursAgo(9.98), duration_seconds: 68,
                     exit_code: 0, status: "success", trigger: "cron",
                     output_tail: "mysqldump: license_manager -> /www/backup/database/license_manager.sql.gz (4.2 MB)"},
                ],
                "4": [
                    {id: 4, started_at: hoursAgo(0.1), finished_at: hoursAgo(0.1), duration_seconds: 1,
                     exit_code: 0, status: "success", trigger: "cron",
                     output_tail: "GET https://example.com/ -> 200 (184 ms)"},
                ],
                "6": [
                    {id: 5, started_at: isoDaysAgo(1), finished_at: isoDaysAgo(1), duration_seconds: 2,
                     exit_code: 3, status: "failed", trigger: "manual",
                     output_tail: "inactive"},
                ],
            },
            nextTaskId: 8, nextScriptId: 4, nextLogId: 6,
        },
        // FTP demo state (FTP + FTPS round): service status, accounts,
        // server settings, the FTPS certificate status and the
        // login/transfer log persist; CRUD is stateful like cron.
        ftp: {
            running: true,
            version: "vsftpd 3.0.5",
            accounts: [
                {username: "shopfiles", home_dir: "/home/ftp/shopfiles", quota_mb: 5120,
                 bandwidth_kbps: 1024, enabled: true, created_at: isoDaysAgo(24)},
                {username: "backups", home_dir: "/home/ftp/backups", quota_mb: null,
                 bandwidth_kbps: null, enabled: true, created_at: isoDaysAgo(18)},
                {username: "designer", home_dir: "/home/ftp/designer", quota_mb: 1024,
                 bandwidth_kbps: 512, enabled: false, created_at: isoDaysAgo(6)},
            ],
            settings: {
                port: 21, passive_min_port: 39000, passive_max_port: 40000,
                max_clients: 100, ftps_enabled: true, force_tls: false,
            },
            ssl: {
                source: "letsencrypt", issuer: "Let's Encrypt",
                subject: "panel.example.com", not_after: isoDaysFromNow(60),
                letsencrypt_available: true,
            },
            logs: [
                {id: 1, created_at: hoursAgo(1), username: "shopfiles", ip: "203.0.113.10", action: "login", path: null, result: "success"},
                {id: 2, created_at: hoursAgo(1), username: "shopfiles", ip: "203.0.113.10", action: "upload", path: "/public_html/index.html", result: "success"},
                {id: 3, created_at: hoursAgo(3), username: "backups", ip: "198.51.100.7", action: "download", path: "/backup-2026-12-14.tar.gz", result: "success"},
                {id: 4, created_at: hoursAgo(5), username: "admin", ip: "192.0.2.99", action: "login_failed", path: null, result: "failure"},
                {id: 5, created_at: isoDaysAgo(1), username: "designer", ip: "203.0.113.44", action: "delete", path: "/old-banner.png", result: "success"},
                {id: 6, created_at: isoDaysAgo(1), username: "shopfiles", ip: "203.0.113.10", action: "logout", path: null, result: "success"},
            ],
            nextLogId: 7,
        },
        // File Manager demo state (Reza, 2026-12-23): a mock
        // filesystem — website root (public), project folder and
        // another project — persisted like the FTP state, so
        // create/edit/upload/rename/delete visibly mutate the tree
        // and survive a reload. Text files carry their content;
        // binary-ish files carry only name/size metadata.
        files: {
            limits: {max_upload_bytes: 50 * 1024 * 1024, max_files_per_upload: 20, max_edit_bytes: 1024 * 1024},
            roots: [
                {
                    id: "site", kind: "site", label: "Website root",
                    path: "/var/www/mrwhmcs.ir/public_html",
                    writable: true, public_base: "/",
                    children: [
                        {name: "index.html", type: "file", size: 214, modified_at: isoDaysAgo(1),
                         permissions_text: "rw-r--r--",
                         content: "<!DOCTYPE html>\n<html lang=\"fa\" dir=\"rtl\">\n<head><meta charset=\"utf-8\"><title>mrwhmcs.ir</title></head>\n<body><h1>به سایت ما خوش آمدید</h1></body>\n</html>\n"},
                        {name: "robots.txt", type: "file", size: 64, modified_at: isoDaysAgo(4),
                         permissions_text: "rw-r--r--",
                         content: "User-agent: *\nAllow: /\nSitemap: https://mrwhmcs.ir/sitemap.xml\n"},
                        {name: "sitemap.xml", type: "file", size: 318, modified_at: isoDaysAgo(2),
                         permissions_text: "rw-r--r--",
                         content: "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n  <url><loc>https://mrwhmcs.ir/</loc></url>\n</urlset>\n"},
                        {name: "assets", type: "folder", size: 0, modified_at: isoDaysAgo(6),
                         permissions_text: "rwxr-xr-x",
                         children: [
                            {name: "style.css", type: "file", size: 96, modified_at: isoDaysAgo(6),
                             permissions_text: "rw-r--r--",
                             content: "body { font-family: Vazirmatn, sans-serif; margin: 0; }\n"},
                            {name: "logo.png", type: "file", size: 48213, modified_at: isoDaysAgo(9),
                             permissions_text: "rw-r--r--"},
                         ]},
                        {name: "uploads", type: "folder", size: 0, modified_at: isoDaysAgo(3),
                         permissions_text: "rwxr-xr-x",
                         children: [
                            {name: "banner.jpg", type: "file", size: 184320, modified_at: isoDaysAgo(1),
                             permissions_text: "rw-r--r--"},
                            {name: "price-list.pdf", type: "file", size: 96256, modified_at: isoDaysAgo(5),
                             permissions_text: "rw-r--r--"},
                         ]},
                        {name: "current", type: "symlink", size: 7, modified_at: isoDaysAgo(12),
                         permissions_text: "rwxrwxrwx"},
                    ],
                },
                {
                    id: "app", kind: "app", label: "Project folder",
                    path: "/opt/license-manager",
                    writable: true, public_base: null,
                    children: [
                        {name: "README.md", type: "file", size: 128, modified_at: isoDaysAgo(2),
                         permissions_text: "rw-r--r--",
                         content: "# LicenseManagerPro\n\nپنل مدیریت لایسنس.\n"},
                        {name: "config.json", type: "file", size: 82, modified_at: isoDaysAgo(7),
                         permissions_text: "rw-------",
                         content: "{\n  \"site_name\": \"License Manager Pro\",\n  \"debug\": false\n}\n"},
                        {name: "backend", type: "folder", size: 0, modified_at: isoDaysAgo(1),
                         permissions_text: "rwxr-xr-x",
                         children: [
                            {name: "main.py", type: "file", size: 112, modified_at: isoDaysAgo(1),
                             permissions_text: "rw-r--r--",
                             content: "from fastapi import FastAPI\n\napp = FastAPI(title=\"License Manager Pro\")\n"},
                         ]},
                        {name: "frontend", type: "folder", size: 0, modified_at: isoDaysAgo(1),
                         permissions_text: "rwxr-xr-x",
                         children: [
                            {name: "package.json", type: "file", size: 74, modified_at: isoDaysAgo(1),
                             permissions_text: "rw-r--r--",
                             content: "{\n  \"name\": \"license-manager-pro-frontend\",\n  \"private\": true\n}\n"},
                         ]},
                    ],
                },
                {
                    id: "project-shop", kind: "project", label: "shop.example.com",
                    path: "/var/www/shop.example.com/public_html",
                    writable: true, public_base: null,
                    children: [
                        {name: "index.php", type: "file", size: 58, modified_at: isoDaysAgo(8),
                         permissions_text: "rw-r--r--",
                         content: "<?php\n// Silence is golden.\n"},
                        {name: "wp-content", type: "folder", size: 0, modified_at: isoDaysAgo(8),
                         permissions_text: "rwxr-xr-x",
                         children: [
                            {name: "uploads", type: "folder", size: 0, modified_at: isoDaysAgo(8),
                             permissions_text: "rwxr-xr-x", children: []},
                         ]},
                    ],
                },
            ],
        },
        // SSL demo state (SSL round): the panel's own HTTPS
        // certificate — a Let's Encrypt cert with a future expiry —
        // plus the auto-renew / force-HTTPS / HSTS toggles.
        ssl: {
            domain: "panel.example.com",
            sans: ["panel.example.com", "www.panel.example.com"],
            issuer: "Let's Encrypt",
            not_before: isoDaysAgo(30),
            not_after: isoDaysFromNow(60),
            type: "letsencrypt",
            auto_renew: true,
            force_https: true,
            hsts: false,
        },
        // Jibit demo state: demo keys so the inquiry page works out
        // of the box; only masked hints ever leave the mock.
        jibit: {
            api_key: "demo-jibit-api-key", secret_key: "demo-jibit-secret-key",
            // Performed-inquiries history seed (full values, no
            // masking — Reza 2026-12-15, like backend).
            history: [
                {id: 1, actor_email: "demo@demo.com",
                 operation: "identity.info",
                 status: "success",
                 inputs: {nationalCode: "0012345678", birthDate: "13600331"},
                 result: {identityInfo: {
                     firstName: "علی", lastName: "رضایی",
                     fatherName: "حسن", gender: "MALE",
                     birthDate: "13600331", nationalCode: "0012345678",
                     birthPlace: "تهران", alive: true}},
                 error_code: null, error_message: null,
                 track_id: "lmp-demo-hist1", created_at: isoDaysAgo(2)},
                {id: 2, actor_email: "demo@demo.com",
                 operation: "matching.nationalcode_mobile",
                 status: "success",
                 inputs: {nationalCode: "0012345678", mobileNumber: "09123456789"},
                 result: {matched: true},
                 error_code: null, error_message: null,
                 track_id: "lmp-demo-hist2", created_at: isoDaysAgo(1)},
                {id: 3, actor_email: "demo@demo.com",
                 operation: "identity.legal",
                 status: "failure", inputs: {nationalCode: "14012345670"},
                 result: null,
                 error_code: "legal_identity_info.not_found",
                 error_message: "اطلاعات حقوقی یافت نشد.",
                 track_id: "lmp-demo-hist3", created_at: isoDaysAgo(1)},
                {id: 4, actor_email: "demo@demo.com", operation: "postal.address",
                 status: "success", inputs: {code: "1234567890"},
                 result: {addressInfo: {
                     postalCode: "1234567890", province: "تهران",
                     county: "تهران",
                     address: "تهران، خیابان ولیعصر، کوچه نمونه، پلاک ۱۲"}},
                 error_code: null, error_message: null,
                 note: "نشانی مشتری نمونه",
                 track_id: "lmp-demo-hist4", created_at: isoDaysAgo(0)},
                // Legacy-shaped row (pre-cleanup snapshot, Reza
                // screenshot 2026-12-15): duplicate code, توضیح
                // rows, طبقه/پلاک 0 — rendering must hide them.
                {id: 5, actor_email: "demo@demo.com",
                 operation: "postal.address",
                 status: "success", inputs: {code: "6561234575"},
                 result: {code: "6561234575", addressInfo: {
                     postalCode: "6561234575",
                     address: "استان همدان، شهرستان فامنین، بخش مرکزی، روستا مفتح، محله مسجد حضرت ابوالفضل(ع)، خیابان (اصلی)، خیابان امام خمینی، پلاک ۰، طبقه ۰",
                     province: "همدان", district: "اسله", city: "فامنین",
                     street: "محله مسجد حضرت ابوالفضل(ع)، خیابان (اصلی)، خیابان امام خمینی",
                     floor: 0,
                     districtDescription: "مرکزی",
                     village: "مفتح",
                     villageDescription: "روستا",
                     localityDescription: "مسجد حضرت ابوالفضل(ع)",
                     streetTypeDescription: "خیابان (اصلی)",
                     streetDescription: "خیابان امام خمینی",
                     no: 0}},
                 error_code: null, error_message: null,
                 track_id: "lmp-demo-hist5", created_at: isoDaysAgo(0)},
            ],
        },
        firewall: {
            enabled: true,
            backend: "ufw",
            backend_label: "UFW",
            os_name: "Ubuntu 24.04",
            default_incoming: "deny",
            default_outgoing: "allow",
            privileged: true,
            message: "",
            available_backends: ["ufw", "iptables"],
            rules: [
                {id: 1, action: "allow", direction: "in", protocol: "tcp", port: 22, source: null, comment: "SSH", enabled: true},
                {id: 2, action: "allow", direction: "in", protocol: "tcp", port: 80, source: null, comment: "HTTP", enabled: true},
                {id: 3, action: "allow", direction: "in", protocol: "tcp", port: 443, source: null, comment: "HTTPS", enabled: true},
                {id: 4, action: "deny", direction: "in", protocol: "tcp", port: 23, source: "203.0.113.0/24", comment: "Block Telnet from bad range", enabled: true},
            ],
            presets: [
                {id: "ssh", name: "SSH", port: 22, protocol: "tcp"},
                {id: "http", name: "HTTP", port: 80, protocol: "tcp"},
                {id: "https", name: "HTTPS", port: 443, protocol: "tcp"},
                {id: "mysql", name: "MySQL", port: 3306, protocol: "tcp"},
                {id: "dns", name: "DNS", port: 53, protocol: "udp"},
            ],
            nextRuleId: 5,
        },
        network: {
            interfaces: [
                {name: "eth0", mac: "52:54:00:12:34:56", state: "up", mtu: 1500, ipv4: [{address: "192.168.0.106", prefix: 24}], ipv6: [{address: "fe80::5054:ff:fe12:3456", prefix: 64}], gateway: "192.168.0.1"},
                {name: "eth1", mac: "52:54:00:12:34:57", state: "down", mtu: 1500, ipv4: [], ipv6: [], gateway: null},
                {name: "lo", mac: "00:00:00:00:00:00", state: "up", mtu: 65536, ipv4: [{address: "127.0.0.1", prefix: 8}], ipv6: [{address: "::1", prefix: 128}], gateway: null},
            ],
            routes: [
                {destination: "default", gateway: "192.168.0.1", interface: "eth0", metric: 100},
                {destination: "192.168.0.0/24", gateway: null, interface: "eth0", metric: 100},
                {destination: "10.0.0.0/8", gateway: "192.168.0.254", interface: "eth0", metric: 200},
            ],
        },
        database: {
            // MySQL users (no privileges editor — the backend does not
            // offer GRANT/REVOKE editing either).
            users: [
                {user: "app_user", host: "%"},
                {user: "report_user", host: "localhost"},
            ],
            databases: [
                {name: "license_manager", tables: [
                    {name: "licenses", engine: "InnoDB", collation: "utf8mb4_unicode_ci",
                     columns: [
                         {name: "id", type: "int(11)", nullable: false, key: "PRI", default: null, extra: "auto_increment"},
                         {name: "key", type: "varchar(255)", nullable: false, key: "UNI", default: null, extra: ""},
                         {name: "product", type: "varchar(100)", nullable: false, key: "", default: null, extra: ""},
                         {name: "owner_email", type: "varchar(255)", nullable: true, key: "", default: null, extra: ""},
                         {name: "status", type: "varchar(20)", nullable: false, key: "", default: "active", extra: ""},
                         {name: "expires_at", type: "datetime", nullable: true, key: "", default: null, extra: ""},
                     ],
                     indexes: [
                         {name: "PRIMARY", columns: ["id"], unique: true},
                         {name: "key", columns: ["key"], unique: true},
                         {name: "owner_email", columns: ["owner_email"], unique: false},
                     ],
                     rows: [
                         {id: 1, key: "LIC-DEMO-0001", product: "CloudPanel Pro", owner_email: "acme@example.com", status: "active", expires_at: "2027-06-01 00:00:00"},
                         {id: 2, key: "LIC-DEMO-0002", product: "CRM Suite", owner_email: "studio@example.com", status: "active", expires_at: "2026-12-30 00:00:00"},
                         {id: 3, key: "LIC-DEMO-0003", product: "HelpDesk", owner_email: "help@example.com", status: "inactive", expires_at: null},
                     ]},
                    {name: "products", engine: "InnoDB", collation: "utf8mb4_unicode_ci",
                     columns: [
                         {name: "id", type: "int(11)", nullable: false, key: "PRI", default: null, extra: "auto_increment"},
                         {name: "name", type: "varchar(100)", nullable: false, key: "", default: null, extra: ""},
                         {name: "slug", type: "varchar(100)", nullable: false, key: "UNI", default: null, extra: ""},
                         {name: "status", type: "varchar(20)", nullable: false, key: "", default: "active", extra: ""},
                     ],
                     indexes: [
                         {name: "PRIMARY", columns: ["id"], unique: true},
                         {name: "slug", columns: ["slug"], unique: true},
                     ],
                     rows: [
                         {id: 1, name: "CloudPanel Pro", slug: "cloudpanel-pro", status: "active"},
                         {id: 2, name: "CRM Suite", slug: "crm-suite", status: "active"},
                         {id: 3, name: "HelpDesk", slug: "helpdesk", status: "active"},
                     ]},
                    {name: "users", engine: "InnoDB", collation: "utf8mb4_unicode_ci",
                     columns: [
                         {name: "id", type: "int(11)", nullable: false, key: "PRI", default: null, extra: "auto_increment"},
                         {name: "email", type: "varchar(255)", nullable: false, key: "UNI", default: null, extra: ""},
                         {name: "role", type: "varchar(20)", nullable: false, key: "", default: "viewer", extra: ""},
                         {name: "is_active", type: "tinyint(1)", nullable: false, key: "", default: 1, extra: ""},
                     ],
                     indexes: [
                         {name: "PRIMARY", columns: ["id"], unique: true},
                         {name: "email", columns: ["email"], unique: true},
                     ],
                     rows: [
                         {id: 1, email: "demo@demo.com", role: "admin", is_active: 1},
                         {id: 2, email: "manager@demo.com", role: "manager", is_active: 1},
                     ]},
                ]},
                {name: "app_logs", tables: [
                    {name: "audit_logs", engine: "InnoDB", collation: "utf8mb4_unicode_ci",
                     columns: [
                         {name: "id", type: "int(11)", nullable: false, key: "PRI", default: null, extra: "auto_increment"},
                         {name: "actor_email", type: "varchar(255)", nullable: false, key: "", default: null, extra: ""},
                         {name: "action", type: "varchar(100)", nullable: false, key: "", default: null, extra: ""},
                         {name: "created_at", type: "datetime", nullable: false, key: "", default: null, extra: ""},
                     ],
                     indexes: [{name: "PRIMARY", columns: ["id"], unique: true}],
                     rows: [
                         {id: 1, actor_email: "demo@demo.com", action: "license.create", created_at: "2026-12-12 10:00:00"},
                         {id: 2, actor_email: "manager@demo.com", action: "product.update", created_at: "2026-12-11 09:30:00"},
                     ]},
                ]},
                {name: "demo_shop", tables: [
                    {name: "orders", engine: "InnoDB", collation: "utf8mb4_unicode_ci",
                     columns: [
                         {name: "id", type: "int(11)", nullable: false, key: "PRI", default: null, extra: "auto_increment"},
                         {name: "customer", type: "varchar(100)", nullable: false, key: "", default: null, extra: ""},
                         {name: "total", type: "decimal(10,2)", nullable: false, key: "", default: "0.00", extra: ""},
                         {name: "status", type: "varchar(20)", nullable: false, key: "", default: "pending", extra: ""},
                     ],
                     indexes: [{name: "PRIMARY", columns: ["id"], unique: true}],
                     rows: [
                         {id: 1, customer: "Acme Ltd", total: "49.00", status: "paid"},
                         {id: 2, customer: "Studio One", total: "19.00", status: "pending"},
                     ]},
                ]},
            ],
        },
        // v3.0.23: custom calendar events (GET/POST/PUT/DELETE
        // /calendar-events). Seeded empty; created events persist in
        // the demo DB (localStorage) across reloads, like everything
        // else in this mock.
        // v3.0.14: per-user linked social accounts (demo: single user).
        socialLinks: {telegram_linked: false, google_linked: false, github_linked: false},
        // v3.0.14: IPPanel demo state — patterns, phonebooks, tickets,
        // outbox/inbox, numbers, users, packages. The mock
        // routes below read/write these; the demo DB persists them.
        ippanel: {
            // Patterns are seeded in the real Edge shape
            // (docs/pattern/list-pattern.md): pattern_code /
            // pattern_message / pattern_description / pattern_is_share /
            // pattern_status (+ the panel's own Persian label
            // pattern_status_fa) / pattern_type / updated_at. One of
            // each state so the status badges + details popup can be
            // probed: active, pending, rejected.
            patterns: [
                {id: "demo-pat-1", pattern_code: "lic-new", title: "License created", username: "demo", user_id: "1", pattern_description: "Sent when a license is created", pattern_message: "License %license_key% for %product_name% is ready. Expires %expiry_date%.", variable: [{name: "license_key", type: "string", len: 20}, {name: "product_name", type: "string", len: 20}, {name: "expiry_date", type: "string", len: 20}], delimiter: "%", pattern_is_share: false, pattern_status: "active", pattern_status_fa: "فعال", pattern_status_id: 1, admin_comment: "متن پترن مورد تائید است.", reject_text: "", website: null, type: "sms", pattern_type: "normal", readonly: false, updated_at: isoDaysAgo(10), time: Math.floor(Date.now() / 1000) - 10 * 86400},
                {id: "demo-pat-2", pattern_code: "twofa-code", title: "2FA code", username: "demo", user_id: "1", pattern_description: "Two-factor login code", pattern_message: "Your verification code is %code%.", variable: [{name: "code", type: "integer", len: 0}], delimiter: "%", pattern_is_share: false, pattern_status: "pending", pattern_status_fa: "در انتظار تایید", pattern_status_id: null, admin_comment: null, reject_text: "", website: null, type: "sms", pattern_type: "normal", readonly: false, updated_at: isoDaysAgo(20), time: Math.floor(Date.now() / 1000) - 20 * 86400},
                {id: "demo-pat-3", pattern_code: "welcome-promo", title: "Welcome discount", username: "demo", user_id: "1", pattern_description: "Welcome offer for new customers", pattern_message: "Welcome %name%! Your discount code is %discount%.", variable: [{name: "name", type: "string", len: 20}, {name: "discount", type: "string", len: 20}], delimiter: "%", pattern_is_share: false, pattern_status: "inactive", pattern_status_fa: "رد شده", pattern_status_id: 2, admin_comment: "لطفا نام مجموعه را در متن پترن درج نمایید تا گیرنده متوجه مرجع پیام باشد.", reject_text: "نام مجموعه در متن پترن درج نشده است.", website: null, type: "sms", pattern_type: "normal", readonly: false, updated_at: isoDaysAgo(5), time: Math.floor(Date.now() / 1000) - 5 * 86400},
            ],
            phonebooks: [
                {id: 1, title: "Customers", created_at: isoDaysAgo(15)},
                {id: 2, title: "VIP clients", created_at: isoDaysAgo(8)},
            ],
            contacts: [
                {id: 1, phonebook_id: 1, number: "+989121234567", pre: "98", name: "Ali Rezaei", email: "ali.rezaei@example.com", options: {}, created_at: isoDaysAgo(15)},
                {id: 2, phonebook_id: 1, number: "+989352221100", pre: "98", name: "Sara Mohammadi", email: "", options: {}, created_at: isoDaysAgo(14)},
                {id: 3, phonebook_id: 1, number: "+989123334455", pre: "98", name: "", email: "", options: {}, created_at: isoDaysAgo(12)},
                {id: 4, phonebook_id: 2, number: "+989121234567", pre: "98", name: "Ali Rezaei", email: "ali.rezaei@example.com", options: {}, created_at: isoDaysAgo(8)},
            ],
            options: [
                {id: 1, type: "city", title: "Tehran"},
                {id: 2, type: "city", title: "Isfahan"},
                {id: 3, type: "job", title: "Developer"},
            ],
            tickets: [
                // Ticket 1's second reply carries its time ONLY as
                // Edge's unix-seconds `time` (no created_at) — the
                // live shape that rendered blank; interactionTime
                // must still show it, in Shamsi like the first reply.
                {id: 1, subject: "Sender number not delivering", category_id: 17, category: {id: 17, name: "مشکل در ارسال"}, sub_category_id: 105, sub_category: {id: 105, title: "ارسال دکل LBS"}, description: "Messages from +9810001234 arrive late.", status: "answered", state: {id: 3, name: "replied"}, user_id: 200001, user: {user_id: 200001, uname: "rzatkv"}, created_at: isoDaysAgo(3), updated_at: isoDaysAgo(2), interactions: [{id: 1, agent_id: 300001, agent_username: "پشتیبانی", username: "پشتیبانی", author: "support", description: "We are checking the route.", created_at: isoDaysAgo(2)}, {id: 2, agent_id: 300001, agent_username: "پشتیبانی", username: "پشتیبانی", author: "support", description: "The route is fixed now.", time: Math.floor(Date.now() / 1000) - 86400}]},
                {id: 2, subject: "Invoice question", category_id: 13, category: {id: 13, name: "تائید یا رد محتوای پیامک"}, sub_category_id: 103, sub_category: {id: 103, title: "ارسال به بلک لیست"}, description: "Please send the latest invoice.", status: "open", state: {id: 2, name: "waiting"}, user_id: 200001, user: {user_id: 200001, uname: "rzatkv"}, created_at: isoDaysAgo(6), updated_at: isoDaysAgo(5), interactions: []},
                // Live 2026-12-12: Edge returned the state name
                // "forward_for_more_review" with NO documented state_id
                // (the docs list only 1-5) — the panel rendered the raw
                // English name. The mock pins the name-only path: the
                // state object carries the name and no id, so only the
                // forward_for_more_review key maps it to «ارجاع به واحد
                // مربوطه». The details endpoint returns the same state
                // as a plain string; ticketStatusInfo accepts both.
                {id: 3, subject: "Forwarded for more review", category_id: 10, category: {id: 10, name: "Plugins, Domains, API"}, sub_category_id: 20, sub_category: {id: 20, title: "System Errors"}, description: "Edge forwarded this ticket for more review.", status: "forward_for_more_review", state: {name: "forward_for_more_review"}, user_id: 200001, user: {user_id: 200001, uname: "rzatkv"}, created_at: isoDaysAgo(1), updated_at: isoDaysAgo(1), interactions: []},
            ],
            outbox: [
                {id: 101, bulk_id: "demo-bulk-1", from_number: "+9810001234", message: "License LIC-DEMO-1234 for CloudPanel Pro is ready.", recipients: ["+989121234567", "+989352221100"], status: "sent", created_at: isoDaysAgo(1)},
                {id: 102, bulk_id: "demo-bulk-2", from_number: "+9810001234", message: "Your verification code is 123456.", recipients: ["+989121234567"], status: "delivered", created_at: isoDaysAgo(2)},
            ],
            inbox: [
                {id: 1, from_number: "+989121234567", to_number: "+9810001234", message: "STOP", received_at: isoDaysAgo(1)},
                {id: 2, from_number: "+989352221100", to_number: "+9810001234", message: "Thanks, got it.", received_at: isoDaysAgo(3)},
            ],
            // Sender numbers (2026-12-12): Edge-shaped rows
            // (docs/numbers/list-numbers.md) — id / number /
            // operator_id / alias / gets / is_66_char. NO `send` and NO
            // assignee field: Edge's list endpoint returns neither, so
            // the mock must not invent them either (the old seeds did,
            // which is why the demo looked right while live showed "-").
            numbers: [
                {id: 1, number: "+9810001234", operator_id: 1, alias: "Main line", gets: 1, is_66_char: 0},
                {id: 2, number: "+9810005678", operator_id: 2, alias: null, gets: 0, is_66_char: 0},
            ],
            users: [
                {id: 1, user_name: "demo", name_family: "Demo User", mobile_number: "+989121234567", email: "demo@demo.com", company: "Demo Co", status: "active", created_at: isoDaysAgo(30)},
            ],
            // Documents (2026-12-12): Edge-shaped document TYPE rows
            // (docs/user/documents/list-document.md) — id / title /
            // description / need_file / show_profile /
            // expire_after_days / show_order / file_count /
            // files_structure / sample_file[] / user_document. NO
            // top-level `status`: the old seeds invented one, which is
            // why the demo badge looked right while live rendered
            // blank. user_document null = not submitted; an object =
            // submitted, with its own status + submitted files.
            documents: [
                {id: 1, title: "National ID card", description: "National ID card (front and back)", need_file: "1", show_profile: "1", expire_after_days: "365", show_order: "1", file_count: "1", files_structure: [{title: "Front", type: "file"}, {title: "Back", type: "file"}], sample_file: [], user_document: null},
                {id: 2, title: "Business licence", description: "Business licence scan", need_file: "1", show_profile: "0", expire_after_days: "365", show_order: "2", file_count: "1", files_structure: [{title: "Scan", type: "file"}], sample_file: [], user_document: {status: "approved", files: [{title: "licence.png", address: DEMO_DOC_IMAGE}]}},
                {id: 3, title: "Contract", description: "Signed contract", need_file: "1", show_profile: "0", expire_after_days: "0", show_order: "3", file_count: "1", files_structure: [{title: "Contract", type: "file"}], sample_file: [], user_document: {status: "pending", files: [{title: "contract.pdf", address: "data:application/pdf;base64,JVBERi0xLjQK"}]}},
            ],
            packages: [
                {id: 1, name: "Starter", sms_count: 1000, price: 1200000, currency: "rial"},
                {id: 2, name: "Business", sms_count: 10000, price: 10000000, currency: "rial"},
            ],
            nextPatternSeq: 3,
            nextPhonebookId: 3,
            nextContactId: 5,
            nextOptionId: 4,
            nextTicketId: 4,
            nextInteractionId: 2,
            nextOutboxId: 103,
            nextUserId: 2,
        },
    };
}

function loadDb() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.licenses)) {
                const fresh = seed();
                // Migrate a v2-shaped DB forward if it ever lands under v3 key.
                if (!parsed.audit_logs) {
                    parsed.audit_logs = fresh.audit_logs;
                    parsed.nextAuditLogId = fresh.nextAuditLogId;
                }
                if (!parsed.products) {
                    parsed.products = fresh.products;
                    parsed.languages = fresh.languages;
                    parsed.deliveries = fresh.deliveries;
                    parsed.nextProductId = fresh.nextProductId;
                    parsed.nextDeliveryId = fresh.nextDeliveryId;
                    parsed.currentUserId = parsed.currentUserId || 1;
                }
                // v2.2 collections: backfill when a pre-v2.2 DB is loaded.
                if (!parsed.product_groups) { parsed.product_groups = fresh.product_groups; parsed.nextGroupId = fresh.nextGroupId; }
                // Products round backfill: periods/files/currency.
                if (!parsed.productFiles) { parsed.productFiles = fresh.productFiles; parsed.nextProductFileId = fresh.nextProductFileId; parsed.nextPeriodId = fresh.nextPeriodId; }
                if (parsed.settings && !parsed.settings.system_currency) parsed.settings.system_currency = "toman";
                (parsed.products || []).forEach((product) => {
                    if (!product.product_type) product.product_type = "license";
                    if (!Array.isArray(product.periods)) product.periods = [];
                    if (product.lock_ip === undefined) { product.lock_ip = true; product.lock_domain = true; product.lock_install_path = true; product.user_can_view_install_path = false; }
                });
                if (!parsed.notifications) { parsed.notifications = fresh.notifications; parsed.nextNotificationId = fresh.nextNotificationId; }
                if (!parsed.blacklist) { parsed.blacklist = []; parsed.nextBlacklistId = 1; }
                // v3.0.23: backfill the calendar-events collection for
                // demo DBs saved before v3.0.23.
                if (!parsed.calendarEvents) { parsed.calendarEvents = []; parsed.nextCalendarEventId = 1; }
                // Firewall / network / database demo state (2026-12-13):
                // backfill for demo DBs saved before this round.
                if (!parsed.monitor) parsed.monitor = fresh.monitor;
                if (!parsed.waf) parsed.waf = fresh.waf;
                // Challenge round: backfill the nested challenge settings
                // into demo DBs saved before this round.
                if (parsed.waf.settings && !parsed.waf.settings.challenge) {
                    parsed.waf.settings.challenge = fresh.waf.settings.challenge;
                }
                if (!parsed.cron) parsed.cron = fresh.cron;
                // FTP round: same backfill for the FTP demo state +
                // scoped log rows.
                if (!parsed.ftp) parsed.ftp = fresh.ftp;
                // File Manager round: same backfill for the mock
                // filesystem + scoped log rows (below).
                if (!parsed.files) parsed.files = fresh.files;
                // SSL round: same backfill for the SSL demo state +
                // scoped log rows.
                if (!parsed.ssl) parsed.ssl = fresh.ssl;
                // Jibit round backfill.
                if (!parsed.jibit) parsed.jibit = fresh.jibit;
                // Customers round backfill.
                if (!parsed.customers) { parsed.customers = fresh.customers; parsed.customer_groups = fresh.customer_groups; parsed.nextCustomerId = fresh.nextCustomerId; parsed.nextCustomerGroupId = fresh.nextCustomerGroupId; }
                if (parsed.settings.customer_sms_pattern === undefined) parsed.settings.customer_sms_pattern = "";
                if (parsed.settings.customer_sms_pattern_var === undefined) parsed.settings.customer_sms_pattern_var = "";
                if (parsed.settings.customer_sms_text === undefined) parsed.settings.customer_sms_text = "کد تأیید شماره موبایل شما: %code%";
                if (!parsed.orders) { parsed.orders = fresh.orders; parsed.invoices = fresh.invoices; parsed.transactions = fresh.transactions; parsed.customerServices = fresh.customerServices; parsed.emailLogs = fresh.emailLogs; parsed.nextOrderId = fresh.nextOrderId; parsed.nextInvoiceId = fresh.nextInvoiceId; parsed.nextTransactionId = fresh.nextTransactionId; parsed.nextServiceId = fresh.nextServiceId; parsed.nextEmailLogId = fresh.nextEmailLogId; }
                for (const key of ["vat_percent", "official_invoice_enabled", "proforma_validity_days", "seller_name", "seller_economic_code", "seller_national_id", "seller_register_number", "seller_province", "seller_county", "seller_city", "seller_address", "seller_postal_code", "seller_phone", "invoice_signature_url", "invoice_stamp_url", "invoice_notes"]) {
                    if (parsed.settings[key] === undefined) parsed.settings[key] = fresh.settings[key];
                }
                // Magazine round backfill.
                if (!parsed.magazine) parsed.magazine = fresh.magazine;
                // Tickets round backfill.
                if (!parsed.departments) {
                    parsed.departments = fresh.departments;
                    parsed.tickets = fresh.tickets;
                    parsed.ticketMessages = fresh.ticketMessages;
                    parsed.ticketAttachments = fresh.ticketAttachments;
                    parsed.nextDepartmentId = fresh.nextDepartmentId;
                    parsed.nextTicketId = fresh.nextTicketId;
                    parsed.nextTicketMessageId = fresh.nextTicketMessageId;
                    parsed.nextTicketAttachmentId = fresh.nextTicketAttachmentId;
                }

                if (parsed.jibit && !Array.isArray(parsed.jibit.history)) {
                    parsed.jibit.history = fresh.jibit.history;
                }
                if (parsed.settings.feature_ippanel_enabled === undefined) parsed.settings.feature_ippanel_enabled = "on";
                if (parsed.settings.feature_jibit_enabled === undefined) parsed.settings.feature_jibit_enabled = "on";
                if (parsed.audit_logs && !parsed.audit_logs.some((l) => /^jibit\./.test(l.action || ""))) {
                    const scoped = fresh.audit_logs.filter((l) => /^jibit\./.test(l.action || ""));
                    scoped.forEach((l) => { parsed.audit_logs.push({...l, id: parsed.nextAuditLogId++}); });
                }
                if (parsed.audit_logs && !parsed.audit_logs.some((l) => /^ssl\./.test(l.action || ""))) {
                    const scoped = fresh.audit_logs.filter((l) => /^ssl\./.test(l.action || ""));
                    scoped.forEach((l) => { parsed.audit_logs.push({...l, id: parsed.nextAuditLogId++}); });
                }
                if (parsed.audit_logs && !parsed.audit_logs.some((l) => /^ftp\./.test(l.action || ""))) {
                    const scoped = fresh.audit_logs.filter((l) => /^ftp\./.test(l.action || ""));
                    scoped.forEach((l) => { parsed.audit_logs.push({...l, id: parsed.nextAuditLogId++}); });
                }
                if (parsed.audit_logs && !parsed.audit_logs.some((l) => /^files\./.test(l.action || ""))) {
                    const scoped = fresh.audit_logs.filter((l) => /^files\./.test(l.action || ""));
                    scoped.forEach((l) => { parsed.audit_logs.push({...l, id: parsed.nextAuditLogId++}); });
                }
                if (!parsed.firewall) parsed.firewall = fresh.firewall;
                if (!parsed.network) parsed.network = fresh.network;
                if (!parsed.database) parsed.database = fresh.database;
                if (parsed.database && !parsed.database.users) parsed.database.users = fresh.database.users;
                // Audit-logs round: backfill the scoped firewall /
                // network / database seed rows into demo DBs saved
                // before this round (same pattern as the state above).
                if (parsed.audit_logs && !parsed.audit_logs.some((l) => /^(firewall|network|database)\./.test(l.action || ""))) {
                    const scoped = fresh.audit_logs.filter((l) => /^(firewall|network|database)\./.test(l.action || ""));
                    scoped.forEach((l) => { parsed.audit_logs.push({...l, id: parsed.nextAuditLogId++}); });
                }
                // Terminal round: same backfill for the terminal
                // settings + scoped log rows.
                if (parsed.settings.terminal_gate_mode === undefined) parsed.settings.terminal_gate_mode = "password";
                if (parsed.settings.terminal_blocked_commands === undefined) parsed.settings.terminal_blocked_commands = JSON.stringify(["rm", "reboot", "shutdown"]);
                if (parsed.settings.session_duration_hours === undefined) parsed.settings.session_duration_hours = "1";
                if (parsed.audit_logs && !parsed.audit_logs.some((l) => /^terminal\./.test(l.action || ""))) {
                    const scoped = fresh.audit_logs.filter((l) => /^terminal\./.test(l.action || ""));
                    scoped.forEach((l) => { parsed.audit_logs.push({...l, id: parsed.nextAuditLogId++}); });
                }
                if (!parsed.activations) { parsed.activations = []; parsed.nextActivationId = 1; }
                // v2.3 collections: backfill when a pre-v2.3 DB is loaded.
                if (!parsed.roles) { parsed.roles = fresh.roles; parsed.nextRoleId = fresh.nextRoleId; }
                if (!parsed.preferences) parsed.preferences = {};
                if (!parsed.licenseSecurity) parsed.licenseSecurity = fresh.licenseSecurity;
                if (parsed.users.length && !parsed.users[0].role_id) {
                    parsed.users.forEach((u, i) => {
                        u.role_id = i + 1;
                        u.display_name = u.display_name || null;
                        u.avatar_url = u.avatar_url || null;
                        u.totp_enabled = u.totp_enabled || false;
                        u.last_login_at = u.last_login_at || null;
                    });
                }
                // 2026-12-15: API keys/downloads/licenses menus deleted.
                delete parsed.apiKeys;
                delete parsed.nextApiKeyId;
                for (const role of parsed.roles || []) {
                    role.permissions = (role.permissions || []).filter(
                        (perm) => !["licenses:create", "licenses:renew", "licenses:write", "licenses:delete", "api_keys:create", "api_keys:write", "downloads:read"].includes(perm)
                    );
                }
                if (!parsed.settings.site_name) parsed.settings.site_name = "License Manager Pro";
                // v3.0.20: do NOT backfill site_name_fa/en here — a
                // pre-v3.0.20 saved DB keeps its custom legacy name
                // via the branding endpoint's fallback (mirrors the
                // backend, which never seeds the per-language keys).
                if (!parsed.settings.logo_url) parsed.settings.logo_url = "./logo.svg";
                if (parsed.settings.logo_url_light === undefined) parsed.settings.logo_url_light = "";
                if (parsed.settings.logo_url_dark === undefined) parsed.settings.logo_url_dark = "";
                if (parsed.settings.widget_news_visible === undefined) parsed.settings.widget_news_visible = "2";
                if (parsed.settings.widget_list_rows === undefined) parsed.settings.widget_list_rows = "5";
                // v3.0.14: backfill the social-links state + OAuth keys
                // when an older demo DB is loaded.
                if (!parsed.socialLinks) parsed.socialLinks = {telegram_linked: false, google_linked: false, github_linked: false};
                for (const key of ["google_client_id", "google_client_secret", "github_client_id", "github_client_secret", "vat_percent", "official_invoice_enabled", "proforma_validity_days", "seller_name", "seller_economic_code", "seller_national_id", "seller_register_number", "seller_province", "seller_county", "seller_city", "seller_address", "seller_postal_code", "seller_phone", "invoice_signature_url", "invoice_stamp_url", "invoice_notes"]) {
                    if (parsed.settings[key] === undefined) parsed.settings[key] = "";
                }
                // v3.0.14: backfill the IPPanel demo state + drop the
                // removed SMS providers (kavenegar/faraz) from an older
                // demo DB — the live backend normalises them away the
                // same way.
                if (!parsed.ippanel) parsed.ippanel = fresh.ippanel;
                else for (const key of Object.keys(fresh.ippanel)) {
                    if (parsed.ippanel[key] === undefined) parsed.ippanel[key] = fresh.ippanel[key];
                }
                try {
                    const oldCfg = JSON.parse(parsed.settings.sms_config || "{}");
                    const oldProviders = oldCfg.providers || {};
                    if (oldProviders.kavenegar || oldProviders.faraz) {
                        delete oldProviders.kavenegar;
                        delete oldProviders.faraz;
                        if (oldCfg.active_provider === "kavenegar" || oldCfg.active_provider === "faraz") oldCfg.active_provider = "";
                        parsed.settings.sms_config = JSON.stringify({...oldCfg, providers: oldProviders});
                    }
                } catch (e) {}
                return parsed;
            }
        }
    } catch (e) {}
    const fresh = seed();
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
    } catch (e) {}
    return fresh;
}

let db = loadDb();

// v3.0.18: cross-tab sync — the demo DB lives in localStorage, but
// each tab keeps its own in-memory copy, loaded once at import. A
// Settings save in another tab writes localStorage, so without this
// an already-open tab (e.g. the login page) keeps serving stale
// branding forever, no matter how often it refetches — the refetch
// reads this stale copy. The storage event fires in every OTHER tab
// when localStorage changes, so reload the copy here. (The tab that
// made the change already has the fresh values in memory.) This is
// demo-only: the real backend reads its database on every request.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (e) => {
        if (e.key === STORAGE_KEY) db = loadDb();
    });
}

// Self-update job simulation (v3.0.14): the mock's in-memory job state
// for POST /system/update/start + GET /system/update-status. It is
// deliberately NOT persisted in the demo DB — a reload resets it to
// idle, exactly like a real backend restart clears the live job.
const UPDATE_RUNNING_STAGES = ["checking", "downloading", "verifying", "staging", "applying", "restarting"];
let demoUpdateJob = null;

function save() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch (e) {}
}

export function resetDemoData() {
    db = seed();
    save();
    return db;
}

function fail(status, message, detail) {
    const error = new Error(message);
    error.status = status;
    // A dict detail (e.g. the 429 cooldown/blocked answers) travels
    // on the error itself — api.js rethrows demo errors as-is, so
    // Login.js reads err.detail.error / retry_after_seconds exactly
    // like it does for the live backend.
    if (detail !== undefined) error.detail = detail;
    throw error;
}

// Clarity: bare ID or full installation snippet -> bare ID,
// "" = off, null = invalid. Mirrors backend
// normalize_clarity_project_id / ga.js extractClarityProjectId.
function extractClarityId(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    const lowered = text.toLowerCase();
    if (/^[a-z0-9]{6,20}$/.test(lowered)) return lowered;
    const patterns = [
        /clarity\.ms\/tag\/([a-z0-9]{6,20})/i,
        /["']clarity["']\s*,\s*["']script["']\s*,\s*["']([a-z0-9]{6,20})["']/i,
        /clarity\.microsoft\.com\/projects\/view\/([a-z0-9]{6,20})/i,
    ];
    for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) return match[1].toLowerCase();
    }
    return null;
}

function currentUser() {
    return db.users.find((u) => u.id === db.currentUserId) || db.users[0];
}

// Role enforcement mirroring the backend: viewer is read-only, support
// cannot delete or manage products/users/settings, manager cannot manage users.
// v3.0.6: the two role sets used at ~37 call sites are named constants,
// so the sets cannot drift apart site by site.
const ADMIN_MANAGER = ["admin", "manager"];
const ADMIN_MANAGER_SUPPORT = ["admin", "manager", "support"];
function requireRole(allowed) {
    const role = currentUser().role;
    if (!allowed.includes(role)) {
        fail(403, `Role '${role}' is not allowed to perform this action`);
    }
}

// Permission checks mirroring the backend (utils/permissions): the
// current user's role row carries the permission keys; the admin
// role carries "*".
function currentUserPermissions() {
    const user = currentUser();
    const roleRow = (db.roles || []).find((r) => r.id === user.role_id)
        || (db.roles || []).find((r) => r.slug === user.role);
    return roleRow && Array.isArray(roleRow.permissions) ? roleRow.permissions : [];
}
function userHasPermission(perm) {
    const perms = currentUserPermissions();
    return perms.includes("*") || perms.includes(perm);
}
function requirePermission(perm) {
    if (!userHasPermission(perm)) fail(403, `Permission '${perm}' is required`);
}

// Products round helpers: period validation/normalization + product
// serialization mirroring the backend (prices only with
// products:pricing; counts for everyone).
const PERIOD_CYCLES = [...BILLING_CYCLES, "custom"];
function normalizeDemoPeriods(rows, productId) {
    if (!Array.isArray(rows)) fail(400, "periods must be a list");
    const seen = new Set();
    return rows.map((row, index) => {
        if (!PERIOD_CYCLES.includes(row.cycle)) fail(400, `Invalid period cycle: ${row.cycle}`);
        const durationDays = row.cycle === "custom" ? Number(row.duration_days) || null : null;
        if (row.cycle === "custom" && !durationDays) fail(400, "duration_days is required for a custom period");
        const key = `${row.cycle}:${durationDays || ""}`;
        if (seen.has(key)) fail(400, `Duplicate period: ${row.cycle}`);
        seen.add(key);
        const now = new Date().toISOString();
        return {
            id: row.id || db.nextPeriodId++, product_id: productId, cycle: row.cycle,
            duration_days: durationDays, label: row.label || null,
            price: Math.max(0, Number(row.price) || 0),
            is_active: row.is_active !== false,
            sort_order: row.sort_order != null ? Number(row.sort_order) : index,
            created_at: row.created_at || now, updated_at: now,
        };
    });
}
function syncDemoBillingCycles(product) {
    const cycles = [];
    [...(product.periods || [])].sort((a, b) => a.sort_order - b.sort_order).forEach((row) => {
        if (row.is_active !== false && BILLING_CYCLES.includes(row.cycle) && !cycles.includes(row.cycle)) cycles.push(row.cycle);
    });
    if (cycles.length) product.billing_cycles = cycles;
}
function serializeDemoProduct(product) {
    const canPricing = userHasPermission("products:pricing");
    return {
        ...product,
        product_type: product.product_type || "license",
        license_key_length: product.license_key_length ?? null,
        lock_ip: product.lock_ip !== false,
        lock_domain: product.lock_domain !== false,
        lock_install_path: product.lock_install_path !== false,
        user_can_view_install_path: !!product.user_can_view_install_path,
        periods: canPricing ? [...(product.periods || [])] : [],
        period_count: (product.periods || []).length,
        file_count: (db.productFiles || []).filter((f) => f.product_id === product.id).length,
        license_count: db.licenses.filter((l) => l.product_id === product.id).length,
    };
}

// Shared audit-log filtering for the list + summary endpoints:
// scope stream, free-text q, exact action, actor substring, date
// range, result, entity_id substring (plus the legacy entity +
// channel filters). Rows without a result count as "success", like
// the pre-round seeds.
function filterAuditLogs(query) {
    let list = [...(db.audit_logs || [])];
    const scope = query.get("scope");
    if (scope) list = list.filter((l) => (l.action || "").startsWith(`${scope}.`));
    const entity = query.get("entity");
    if (entity) list = list.filter((l) => l.entity === entity);
    const actor = query.get("actor");
    if (actor) list = list.filter((l) => (l.actor_email || "").toLowerCase().includes(actor.toLowerCase()));
    const channel = query.get("channel");
    if (channel) {
        const prefixes = {email: "notify.email_", sms: "notify.sms_", telegram: "notify.telegram_", twofa: "twofa.", system: "service_status."};
        if (!(channel in prefixes)) fail(400, `Unknown channel: ${channel}`);
        list = list.filter((l) => (l.action || "").startsWith(prefixes[channel]));
    }
    const q = query.get("q");
    if (q) {
        const needle = q.toLowerCase();
        list = list.filter((l) => [l.actor_email, l.action, l.entity, l.entity_id == null ? "" : String(l.entity_id), typeof l.details === "string" ? l.details : JSON.stringify(l.details || "")].join(" ").toLowerCase().includes(needle));
    }
    const action = query.get("action");
    if (action) list = list.filter((l) => l.action === action);
    const fromDate = query.get("from_date");
    if (fromDate) list = list.filter((l) => (l.created_at || "") >= fromDate);
    const toDate = query.get("to_date");
    if (toDate) list = list.filter((l) => (l.created_at || "").slice(0, 10) <= toDate);
    const result = query.get("result");
    if (result) list = list.filter((l) => (l.result || "success") === result);
    const entityId = query.get("entity_id");
    if (entityId) list = list.filter((l) => (l.entity_id == null ? "" : String(l.entity_id)).includes(entityId));
    return list;
}

// M8 remainder (v3.0.38): notification messages embed the key in free
// text ("License <key> for ... was created") and audit rows carry it in
// their details ({"key": ...}, {"license_key": ...}, rendered channel
// text). Mirrors the real backend (utils/key_redaction.py): structured
// key fields become null — the frontend renders them as Hidden/پنهان
// — and free text has every live license key replaced with "Hidden".
// Exact-match against the live keys only, so no other dashed token is
// ever touched. Applied at read time, in this demo "API" layer, so the
// stored rows keep the real key exactly like the real backend's DB.
function redactLicenseKeysFromText(text) {
    if (typeof text !== "string" || currentUser().role !== "viewer") return text;
    let out = text;
    for (const lic of db.licenses || []) {
        if (lic.key) out = out.split(lic.key).join("Hidden");
    }
    return out;
}

function redactLicenseKeysFromDetails(details) {
    if (currentUser().role !== "viewer") return details;
    if (Array.isArray(details)) return details.map(redactLicenseKeysFromDetails);
    if (details && typeof details === "object") {
        const out = {};
        for (const [field, value] of Object.entries(details)) {
            out[field] = (field === "key" || field === "license_key") ? null : redactLicenseKeysFromDetails(value);
        }
        return out;
    }
    if (typeof details === "string") return redactLicenseKeysFromText(details);
    return details;
}

function redactNotificationForViewer(note) {
    if (currentUser().role !== "viewer") return note;
    return {...note, title: redactLicenseKeysFromText(note.title), message: redactLicenseKeysFromText(note.message)};
}

// ---- CAPTCHA (v3.0, mirrors backend/services/captcha.py) -----------------
// In-memory single-use challenges; the demo has no Google, so reCAPTCHA
// verification always fails closed here (the login page shows the
// graceful "could not load" state with placeholder keys).
const CAPTCHA_TYPES = ["off", "custom", "recaptcha-v2", "recaptcha-v3"];
const CAPTCHA_MODELS = ["math", "text", "reverse"];
const _captchaChallenges = new Map();
const _TEXT_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function captchaConfig() {
    let cfg = {type: "off", model: "math", site_key: "", secret_key: "", v3_threshold: 0.5};
    try {
        const stored = JSON.parse(db.settings.captcha_config || "null");
        if (stored && typeof stored === "object") cfg = {...cfg, ...stored};
    } catch (e) {}
    if (!CAPTCHA_TYPES.includes(cfg.type)) cfg.type = "off";
    if (!CAPTCHA_MODELS.includes(cfg.model)) cfg.model = "math";
    return cfg;
}

function publicCaptchaConfig() {
    const cfg = captchaConfig();
    return {
        type: cfg.type,
        model: cfg.model,
        site_key: (cfg.type === "recaptcha-v2" || cfg.type === "recaptcha-v3") ? cfg.site_key : "",
        v3_threshold: cfg.v3_threshold,
        secret_configured: !!cfg.secret_key,
    };
}

function generateCaptchaChallenge(model) {
    if (!CAPTCHA_MODELS.includes(model)) model = "math";
    const id = `ch_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    let display, answer, prompt;
    if (model === "math") {
        const a = 2 + Math.floor(Math.random() * 18);
        const b = 2 + Math.floor(Math.random() * 18);
        if (Math.random() < 0.5) { display = `${a} + ${b} = ?`; answer = String(a + b); }
        else { display = `${a + b} - ${a} = ?`; answer = String(b); }
        prompt = "Solve the calculation";
    } else if (model === "text") {
        const code = Array.from({length: 5}, () => _TEXT_ALPHABET[Math.floor(Math.random() * _TEXT_ALPHABET.length)]).join("");
        display = code.split("").join(" ");
        answer = code;
        prompt = "Type the characters shown";
    } else {
        const digits = Array.from({length: 4}, () => String(Math.floor(Math.random() * 10))).join("");
        display = digits;
        answer = digits.split("").reverse().join("");
        prompt = "Type these digits in reverse order";
    }
    _captchaChallenges.set(id, {answer, expires: Date.now() + 300000});
    return {challenge_id: id, model, prompt, display};
}

function verifyCaptchaChallenge(id, answer) {
    if (!id || answer == null) return false;
    const stored = _captchaChallenges.get(id);
    _captchaChallenges.delete(id);
    if (!stored || Date.now() > stored.expires) return false;
    const norm = (s) => String(s).replace(/\s+/g, "").toLowerCase();
    return norm(answer) === norm(stored.answer);
}

function verifyLoginCaptcha(body) {
    const cfg = captchaConfig();
    if (cfg.type === "off") return true;
    if (cfg.type === "custom") {
        return verifyCaptchaChallenge(body && body.captcha_challenge_id, body && body.captcha_answer);
    }
    // reCAPTCHA in the demo: no Google to verify against — fail closed.
    return false;
}

function isValidHostname(value) {
    if (!value || value.length > 253) return false;
    if (value.includes("://") || value.includes("/") || value.includes(":") || value.includes("_")) return false;
    const label = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
    return new RegExp(`^${label}(?:\\.${label})*$`).test(value);
}

// Settings the demo mock accepts through PUT /settings/{key} (mirrors the
// backend allowlist); system-managed keys are rejected, unknown keys 404.
const EDITABLE_SETTINGS = ["site_name", "site_name_fa", "site_name_en", "site_meta_description", "logo_url", "logo_url_light", "logo_url_dark", "widget_news_visible", "widget_list_rows", "panel_domain", "maintenance_mode", "maintenance_message", "date_calendar", "strip_4byte", "twofa_channel", "twofa_sms_pattern", "twofa_sms_pattern_var", "login_sms_pattern", "login_sms_pattern_var", "login_sms_text", "login_sms_code_length", "login_sms_code_ttl_seconds", "login_sms_resend_cooldown_seconds", "login_sms_max_resends", "login_sms_resend_block_seconds", "customer_sms_pattern", "customer_sms_pattern_var", "customer_sms_text", "bruteforce_max_attempts", "bruteforce_ban_minutes", "terminal_gate_mode", "terminal_blocked_commands", "session_duration_hours", "system_encoding", "product_notes_enabled", "system_currency", "google_client_id", "google_client_secret", "github_client_id", "github_client_secret", "vat_percent", "official_invoice_enabled", "proforma_validity_days", "seller_name", "seller_economic_code", "seller_national_id", "seller_register_number", "seller_province", "seller_county", "seller_city", "seller_address", "seller_postal_code", "seller_phone", "invoice_signature_url", "invoice_stamp_url", "invoice_notes"];
const SYSTEM_MANAGED_SETTINGS = ["app_version", "latest_version", "last_updated", "license_security", "captcha_config", "sms_config", "email_config", "telegram_config", "notification_channels", "notification_texts", "sms_ippanel_patterns", "jibit_config", "ga_measurement_id", "gtm_container_id", "ga_consent_enabled", "ga_ip_anonymize", "analytics_retention_days", "gsc_site_url", "gsc_service_account_json", "ga4_property_id", "ga4_service_account_json", "ai_bot_block_enabled", "google_oauth_client_id", "google_oauth_client_secret", "google_oauth_refresh_token", "google_oauth_email", "google_oauth_state", "clarity_project_id", "clarity_api_token", "matomo_token", "matomo_site_id", "matomo_url"];

function validateSettingValue(key, value) {
    if (key === "panel_domain") {
        if (value && !isValidHostname(value)) fail(400, "panel_domain must be a valid hostname, e.g. panel.example.com");
    } else if (key === "maintenance_mode") {
        if (value !== "on" && value !== "off") fail(400, "maintenance_mode must be 'on' or 'off'");
    } else if (key === "maintenance_message") {
        if (String(value).length > 500) fail(400, "maintenance_message must be at most 500 characters");
    } else if (key === "site_name" || key === "site_name_fa" || key === "site_name_en") {
        if (!String(value).trim() || String(value).length > 100) fail(400, `${key} must be 1-100 characters`);
    } else if (key === "site_meta_description") {
        // Meta description (Next.js migration, 2026-12-13): at most
        // 160 characters; empty reads back as the factory default.
        if (String(value).length > 160) fail(400, "site_meta_description must be at most 160 characters");
    } else if (key === "logo_url" || key === "logo_url_light" || key === "logo_url_dark") {
        // A logo may be an uploaded image stored as a data URL (the
        // Settings page downscales it to ~10-30KB); the old 500-char cap
        // rejected every real logo the UI itself produced.
        if (String(value).length > 200000) fail(400, `${key} must be at most 200000 characters`);
    } else if (key === "date_calendar") {
        if (!["gregorian", "jalali", "hijri"].includes(value)) fail(400, "date_calendar must be gregorian, jalali or hijri");
    } else if (key === "strip_4byte" || key === "product_notes_enabled") {
        if (value !== "on" && value !== "off") fail(400, `${key} must be 'on' or 'off'`);
    } else if (key === "system_currency") {
        if (value !== "toman" && value !== "rial") fail(400, "system_currency must be 'toman' or 'rial'");
    } else if (key === "twofa_channel") {
        if (!["totp", "email", "sms"].includes(value)) fail(400, "twofa_channel must be totp, email or sms");
    } else if (key === "twofa_sms_pattern") {
        if (String(value).length > 100) fail(400, "twofa_sms_pattern must be at most 100 characters");
    } else if (key === "twofa_sms_pattern_var") {
        // Blank is allowed and means "code" (mirrors the backend).
        if (value && !/^[A-Za-z0-9_]{1,64}$/.test(String(value))) fail(400, "twofa_sms_pattern_var must be blank or 1-64 letters, digits or underscores");
    } else if (key === "login_sms_pattern") {
        if (String(value).length > 200) fail(400, "login_sms_pattern must be at most 200 characters");
    } else if (key === "login_sms_pattern_var") {
        if (String(value).length > 100) fail(400, "login_sms_pattern_var must be at most 100 characters");
    } else if (key === "customer_sms_pattern") {
        if (String(value).length > 200) fail(400, "customer_sms_pattern must be at most 200 characters");
    } else if (key === "customer_sms_pattern_var") {
        if (String(value).length > 100) fail(400, "customer_sms_pattern_var must be at most 100 characters");
    } else if (key === "customer_sms_text") {
        if (String(value).length > 1000) fail(400, "customer_sms_text must be at most 1000 characters");
        if (String(value).trim() && !String(value).includes("%code%")) fail(400, "customer_sms_text must contain %code%");
    } else if (key === "login_sms_text") {
        // A non-empty template must carry the %code% placeholder;
        // empty means "use the built-in Persian default" (backend).
        if (String(value).length > 1000) fail(400, "login_sms_text must be at most 1000 characters");
        if (String(value).trim() && !String(value).includes("%code%")) fail(400, "login_sms_text must contain %code%");
    } else if (key === "login_sms_code_length") {
        // Login SMS code policy (OTP round): whole numbers inside
        // the backend ranges; messages mirror services/settings.py.
        if (!/^-?\d+$/.test(String(value).trim())) fail(400, "login_sms_code_length must be a whole number");
        const n = Number(value);
        if (n < 5 || n > 8) fail(400, "login_sms_code_length must be between 5 and 8");
    } else if (key === "login_sms_code_ttl_seconds") {
        if (!/^-?\d+$/.test(String(value).trim())) fail(400, "login_sms_code_ttl_seconds must be a whole number");
        const n = Number(value);
        if (n < 30 || n > 3600) fail(400, "login_sms_code_ttl_seconds must be between 30 and 3600");
    } else if (key === "login_sms_resend_cooldown_seconds") {
        if (!/^-?\d+$/.test(String(value).trim())) fail(400, "login_sms_resend_cooldown_seconds must be a whole number");
        const n = Number(value);
        if (n < 10 || n > 600) fail(400, "login_sms_resend_cooldown_seconds must be between 10 and 600");
    } else if (key === "login_sms_max_resends") {
        if (!/^-?\d+$/.test(String(value).trim())) fail(400, "login_sms_max_resends must be a whole number");
        const n = Number(value);
        if (n < 0 || n > 10) fail(400, "login_sms_max_resends must be between 0 and 10");
    } else if (key === "login_sms_resend_block_seconds") {
        if (!/^-?\d+$/.test(String(value).trim())) fail(400, "login_sms_resend_block_seconds must be a whole number");
        const n = Number(value);
        if (n < 60 || n > 86400) fail(400, "login_sms_resend_block_seconds must be between 60 and 86400");
    } else if (key === "bruteforce_max_attempts") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 100) fail(400, "bruteforce_max_attempts must be between 1 and 100");
    } else if (key === "bruteforce_ban_minutes") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 1440) fail(400, "bruteforce_ban_minutes must be between 1 and 1440");
    } else if (key === "terminal_gate_mode") {
        if (!["password", "totp"].includes(value)) fail(400, "terminal_gate_mode must be password or totp");
    } else if (key === "terminal_blocked_commands") {
        let parsed = null;
        try { parsed = JSON.parse(String(value)); } catch (e) { /* rejected below */ }
        if (!Array.isArray(parsed) || parsed.some((c) => typeof c !== "string" || !/^[A-Za-z0-9._-]+$/.test(c))) {
            fail(400, "terminal_blocked_commands must be a JSON list of command names");
        }
    } else if (key === "session_duration_hours") {
        if (!/^-?\d+$/.test(String(value).trim())) fail(400, "session_duration_hours must be a whole number");
        const n = Number(value);
        if (n < 1 || n > 720) fail(400, "session_duration_hours must be between 1 and 720");
    } else if (key === "widget_news_visible") {
        // Dashboard widget list caps (v3.0.19): whole numbers — the
        // news widget shows this many items, every other list widget
        // this many rows, the rest scrolling inside the widget.
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 10) fail(400, "widget_news_visible must be between 1 and 10");
    } else if (key === "widget_list_rows") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 20) fail(400, "widget_list_rows must be between 1 and 20");
    } else if (key === "system_encoding") {
        if (!["utf-8", "windows-1256", "iso-8859-1"].includes(String(value).toLowerCase())) fail(400, "system_encoding must be utf-8, windows-1256 or iso-8859-1");
    } else if (key === "google_client_id" || key === "github_client_id") {
        if (String(value).length > 200) fail(400, `${key} must be at most 200 characters`);
    } else if (key === "google_client_secret" || key === "github_client_secret") {
        if (String(value).length > 500) fail(400, `${key} must be at most 500 characters`);
    } else if (key === "vat_percent") {
        const n = Number(value);
        if (Number.isNaN(n) || n < 0 || n > 100) fail(400, "vat_percent must be between 0 and 100");
    } else if (key === "official_invoice_enabled") {
        if (value !== "on" && value !== "off") fail(400, "official_invoice_enabled must be 'on' or 'off'");
    } else if (key === "proforma_validity_days") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 365) fail(400, "proforma_validity_days must be between 1 and 365");
    } else if (key === "seller_name" || key === "seller_economic_code" || key === "seller_national_id" || key === "seller_register_number" || key === "seller_province" || key === "seller_county" || key === "seller_city" || key === "seller_postal_code" || key === "seller_phone") {
        if (String(value).length > 255) fail(400, `${key} must be at most 255 characters`);
    } else if (key === "seller_address" || key === "invoice_notes") {
        if (String(value).length > 2000) fail(400, `${key} must be at most 2000 characters`);
    } else if (key === "invoice_signature_url" || key === "invoice_stamp_url") {
        const v = String(value).trim();
        if (v && !v.startsWith("data:image/png;base64,") && !v.startsWith("data:image/jpeg;base64,") && !v.startsWith("data:image/webp;base64,")) {
            fail(400, `${key} must be a PNG, JPEG or WebP image`);
        }
        if (v.length > 700000) fail(400, `${key} image is too large`);
    }
}

// ---- 4-byte strip (v3.0, mirrors backend/services/strip4.py) -------------
function strip4byteText(text) {
    // Remove characters outside the Basic Multilingual Plane (emoji, etc.).
    return String(text).replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "");
}

function strip4byteDeep(value) {
    if (typeof value === "string") return strip4byteText(value);
    if (Array.isArray(value)) return value.map(strip4byteDeep);
    if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) out[k] = strip4byteDeep(v);
        return out;
    }
    return value;
}

// ---- SMS / Email / Telegram configs (v3.0, mirrors the backend) ---------
// v3.0.14: IPPanel is the only SMS provider (kavenegar/faraz removed).
const SMS_PROVIDERS = ["ippanel"];
const SMS_PROVIDER_FIELDS = {ippanel: ["api_key", "sender"]};

function smsConfig() {
    try {
        const cfg = JSON.parse(db.settings.sms_config || "{}");
        return {active_provider: cfg.active_provider || "", providers: {ippanel: {}, ...(cfg.providers || {})}};
    } catch {
        return {active_provider: "", providers: {ippanel: {}}};
    }
}

function publicSmsConfig() {
    const cfg = smsConfig();
    const providers = {};
    for (const name of SMS_PROVIDERS) {
        const fields = cfg.providers[name] || {};
        providers[name] = {
            configured: SMS_PROVIDER_FIELDS[name].some((f) => f !== "sender" && (fields[f] || "").trim()),
            sender: fields.sender || "",
        };
    }
    return {active_provider: cfg.active_provider, providers};
}

function emailConfig() {
    try {
        return JSON.parse(db.settings.email_config || "{}");
    } catch {
        return {};
    }
}

function publicEmailConfig() {
    const cfg = emailConfig();
    return {
        smtp_host: cfg.smtp_host || "",
        smtp_port: cfg.smtp_port || 587,
        encryption: cfg.encryption || "tls",
        username: cfg.username || "",
        password_configured: Boolean(cfg.password),
        from_address: cfg.from_address || "",
        from_name: cfg.from_name || "",
        templates: emailTemplates(),
        signature: emailSignature(),
    };
}

const DEFAULT_TEMPLATES = {
    twofa_code: {subject: "Your verification code", body: "Hello,\n\nYour verification code is: {{code}}\n\nThis code expires in 5 minutes. If you did not request it, ignore this email.\n"},
    license_created: {subject: "Your license for {{product_name}} is ready", body: "Hello,\n\nYour license has been created.\n\nLicense key: {{license_key}}\nProduct: {{product_name}}\nExpires: {{expiry_date}}\n"},
    license_renewed: {subject: "Your license for {{product_name}} was renewed", body: "Hello,\n\nYour license has been renewed.\n\nLicense key: {{license_key}}\nProduct: {{product_name}}\nExpires: {{expiry_date}}\n"},
    license_expiring: {subject: "Your license for {{product_name}} expires soon", body: "Hello,\n\nYour license expires in {{days_left}} day(s).\n\nLicense key: {{license_key}}\nProduct: {{product_name}}\nExpires: {{expiry_date}}\n\nPlease renew it before it expires.\n"},
    license_expired: {subject: "Your license for {{product_name}} has expired", body: "Hello,\n\nYour license has expired.\n\nLicense key: {{license_key}}\nProduct: {{product_name}}\nExpired: {{expiry_date}}\n"},
    user_created: {subject: "Your account on {{site_name}}", body: "Hello,\n\nAn account was created for you on {{site_name}}.\n\nEmail: {{user_email}}\nRole: {{role}}\n"},
    // Test-send template (demo mirrors the backend default): Persian,
    // %var% placeholders — the Settings → Email test box renders it
    // with the same sample values the backend uses.
    customer_email_verification: {subject: "تأیید ایمیل در %site_name%", body: "سلام %client%،\n\nکد تأیید ایمیل شما: %code%\nلینک تأیید: %link%\n\nاگر این درخواست از طرف شما نبوده است، این ایمیل را نادیده بگیرید.\n"},
    test_email: {subject: "ایمیل آزمایشی از %site_name%", body: "سلام %client%،\n\nاین یک ایمیل آزمایشی است. اگر این پیام را دریافت کرده‌اید، تنظیمات ایمیل (SMTP) سامانه %site_name% درست کار می‌کند.\n\nنمونه متغیرها:\nلایسنس: %license%\nکد: %code%\n"},
};

function emailTemplates() {
    const stored = (emailConfig().templates) || {};
    const merged = {};
    for (const [name, tpl] of Object.entries(DEFAULT_TEMPLATES)) {
        merged[name] = {...tpl, ...(stored[name] || {})};
    }
    return merged;
}

function emailSignature() {
    const cfg = emailConfig();
    return cfg.signature !== undefined ? cfg.signature : "--\nLicense Manager Pro";
}

function telegramConfig() {
    try {
        const cfg = JSON.parse(db.settings.telegram_config || "{}");
        return {bot_token: cfg.bot_token || "", bot_username: cfg.bot_username || "", chat_ids: cfg.chat_ids || []};
    } catch {
        return {bot_token: "", bot_username: "", chat_ids: []};
    }
}

function publicTelegramConfig() {
    const cfg = telegramConfig();
    return {token_configured: Boolean(cfg.bot_token), bot_username: cfg.bot_username, chat_ids: [...cfg.chat_ids]};
}

// ---- Notification channels (v3.0) ----------------------------------------
const NOTIFY_EVENTS = ["license_created", "license_reissued", "license_expiring", "license_expired", "webhook_failed", "webhook_blocked", "user_created", "api_key_expiring"];
const NOTIFY_CHANNELS = ["email", "sms", "telegram"];

function notificationChannels() {
    let stored = {};
    try {
        stored = JSON.parse(db.settings.notification_channels || "{}");
    } catch {
        stored = {};
    }
    const merged = {};
    for (const event of NOTIFY_EVENTS) {
        merged[event] = {email: true, sms: false, telegram: false, ...(stored[event] || {})};
    }
    return merged;
}

// ---- Notification texts (v3.0.7): editable SMS/Telegram templates ----
// Defaults reproduce the pre-v3.0.7 hardcoded output byte-for-byte.
const NOTIFY_TEXT_CHANNELS = ["sms", "telegram"];
const DEFAULT_NOTIFY_TEXT = {sms: "%title%: %message%", telegram: "%title%\n%message%"};
const MAX_NOTIFY_TEXT_LENGTH = 2000;

function notificationTexts() {
    let stored = {};
    try {
        stored = JSON.parse(db.settings.notification_texts || "{}");
    } catch {
        stored = {};
    }
    const merged = {};
    for (const event of NOTIFY_EVENTS) {
        merged[event] = {sms: DEFAULT_NOTIFY_TEXT.sms, telegram: DEFAULT_NOTIFY_TEXT.telegram, ...(stored[event] || {})};
    }
    return merged;
}

// ---- Notification template variables (v3.0.8) -----------------------
// Mirror of backend services/template_render: %alias% -> canonical
// key, and the sample values the Settings guide + preview use. The
// contract test pins both against the backend constants.
// %client% derives: explicit client_name, else the user_email
// local-part, else «مشتری گرامی» — never empty.
const NOTIFY_VAR_ALIASES = {client: "client_name", license: "license_key", product: "product_name", expiry: "expiry_date", days: "days_left", email: "user_email"};
export const NOTIFY_VAR_SAMPLES = {title: "License created", message: "License LIC-DEMO-1234-5678 for CloudPanel Pro was created.", client_name: "علی رضایی", license_key: "XXXX-XXXX-XXXX-XXXX", product_name: "محصول نمونه", expiry_date: "۱۴۰۵/۰۹/۰۶", days_left: "۷", user_email: "client@example.com", role: "مدیر", site_name: "License Manager Pro", code: "482917"};

function resolveClientName(context) {
    const ctx = context || {};
    if (typeof ctx.client_name === "string" && ctx.client_name.trim()) return ctx.client_name.trim();
    if (typeof ctx.user_email === "string" && ctx.user_email.includes("@")) {
        const local = ctx.user_email.split("@", 1)[0].trim();
        if (local) return local;
    }
    return "مشتری گرامی";
}

function resolveTemplateVariables(context) {
    const full = {...(context || {})};
    full.client_name = resolveClientName(context);
    for (const [alias, key] of Object.entries(NOTIFY_VAR_ALIASES)) {
        if (full[key] !== undefined) full[alias] = full[key];
    }
    return full;
}

// Mirror of backend render_notification_text: %var%, {var} and
// {{var}} all work; unknown placeholders stay literal, never a crash.
function renderNotificationText(template, title, message, context) {
    const full = resolveTemplateVariables({...context, title, message});
    return String(template).replace(/%([A-Za-z0-9_]+)%|\{\{\s*([A-Za-z0-9_]+)\s*\}\}|\{([A-Za-z0-9_]+)\}/g, (m, p1, p2, p3) => {
        const name = p1 || p2 || p3;
        return full[name] !== undefined ? String(full[name]) : m;
    });
}

// ---- IPPanel pattern codes (v3.0.7, added scope) ------------------------
// Per-event pattern code, IPPanel only; empty = free text via webservice.
const MAX_PATTERN_CODE_LENGTH = 200;
const PATTERN_PARAM_KEYS = ["title", "message", "license_key", "product_name", "expiry_date", "days_left", "user_email", "role"];

function ippanelPatterns() {
    let stored = {};
    try {
        stored = JSON.parse(db.settings.sms_ippanel_patterns || "{}");
    } catch {
        stored = {};
    }
    const merged = {};
    for (const event of NOTIFY_EVENTS) {
        merged[event] = typeof stored[event] === "string" ? stored[event] : "";
    }
    return merged;
}

// Mirror of backend build_pattern_params: title/message + context vars,
// stringified; missing/empty values omitted.
function buildPatternParams(title, message, context) {
    const full = {...(context || {}), title, message};
    const params = {};
    for (const key of PATTERN_PARAM_KEYS) {
        const value = full[key];
        if (value === undefined || value === null) continue;
        const text = String(value);
        if (text === "") continue;
        params[key] = text;
    }
    return params;
}

// Per-channel log (v3.0): records a send outcome in the audit trail so
// the Logs page filters + sending charts see it. Demo only: no real send.
// `extra` (e.g. mode/pattern_code) is merged into the audit details.
function logChannelSend(channel, event, ok, to, text, extra) {
    const details = {event, channel, to: to || ""};
    if (text !== undefined) details.text = text;
    if (extra) Object.assign(details, extra);
    logAudit(`notify.${channel}_${ok ? "sent" : "failed"}`, "notification", null, details, "system");
}

// Demo "send": simulates an outbound send per the channel matrix and
// logs it. In the demo nothing leaves the browser.
function notifyEvent(event, title, message, type, link, context) {
    notify(title, message, type, link, null);
    const channels = notificationChannels();
    if (!channels[event]) return;
    const texts = notificationTexts();
    const ctx = {...(context || {}), site_name: "License Manager Pro"};
    if (channels[event].email) logChannelSend("email", event, true, "admin@demo");
    if (channels[event].sms) {
        // v3.0.7: pattern path when IPPanel is active and a code is set
        // for the event — the demo log records the mode + params, so the
        // Logs page shows what a real send would have done.
        const cfg = smsConfig();
        const code = ippanelPatterns()[event] || "";
        if (cfg.active_provider === "ippanel" && code) {
            logChannelSend("sms", event, true, "+989000000000", `[pattern ${code}]`, {mode: "pattern", pattern_code: code, params: buildPatternParams(title, message, ctx)});
        } else {
            logChannelSend("sms", event, true, "+989000000000", renderNotificationText(texts[event].sms, title, message, ctx), {mode: "webservice"});
        }
    }
    if (channels[event].telegram) logChannelSend("telegram", event, true, "", renderNotificationText(texts[event].telegram, title, message, ctx));
}

function effectiveStatus(license) {
    if (license.expires_at && new Date(license.expires_at) < new Date()) {
        return "expired";
    }
    return license.status;
}

function withEffectiveStatus(license) {
    return {...license, status: effectiveStatus(license)};
}

// v3.0.6 (security, M2): the PUBLIC validate endpoint returns only the
// fields modules actually use — never the owner email, notes, lock
// lists or install path. Mirrors serialize_license_public on the backend.
function publicLicense(license) {
    return {
        product: license.product,
        product_id: license.product_id,
        billing_cycle: license.billing_cycle,
        status: effectiveStatus(license),
        expires_at: license.expires_at,
        max_activations: license.max_activations,
        activations: license.activations,
    };
}

function recordDelivery(productId, event, url) {
    const delivery = {
        id: db.nextDeliveryId++,
        product_id: productId,
        event,
        url: url || null,
        status_code: 200,
        success: true,
        created_at: new Date().toISOString(),
    };
    db.deliveries.unshift(delivery);
    return delivery;
}

// Audit log: newest first. Appended on every mock mutation (license /
// product / user / api-key create/update/delete, settings changes).
function logAudit(action, entity, entityId, details, actorOverride) {
    if (!Array.isArray(db.audit_logs)) db.audit_logs = [];
    if (!db.nextAuditLogId) db.nextAuditLogId = db.audit_logs.length + 1;
    const user = currentUser();
    db.audit_logs.unshift({
        id: db.nextAuditLogId++,
        actor_email: actorOverride || (user ? user.email : "system"),
        action,
        entity,
        entity_id: entityId,
        details: details || null,
        created_at: new Date().toISOString(),
    });
}

// Notification helper (mirrors the backend notify() service): broadcast
// (user_id null) reaches every admin; a user_id targets one user.
function notify(title, message, type, link, userId) {
    if (!Array.isArray(db.notifications)) db.notifications = [];
    if (!db.nextNotificationId) db.nextNotificationId = db.notifications.length + 1;
    db.notifications.unshift({
        id: db.nextNotificationId++,
        user_id: userId == null ? null : userId,
        title,
        message,
        type: type || "info",
        link: link || null,
        is_read: false,
        created_at: new Date().toISOString(),
    });
}

// Blacklist matching (mirrors the backend): domain exact-or-subdomain,
// IP exact-or-CIDR.
function isBlacklisted(ip, domain) {
    const list = db.blacklist || [];
    for (const entry of list) {
        if (entry.type === "domain" && domain) {
            const d = domain.toLowerCase();
            const v = entry.value.toLowerCase();
            if (d === v || d.endsWith(`.${v}`)) return true;
        }
        if (entry.type === "ip" && ip) {
            if (entry.value === ip) return true;
            const m = entry.value.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/);
            if (m) {
                const bits = Number(m[2]);
                const toInt = (s) => s.split(".").reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
                const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
                if ((toInt(ip) & mask) === (toInt(m[1]) & mask)) return true;
            }
        }
    }
    return false;
}

// ?skip&limit pagination shared by the list endpoints. When neither param
// is present the full list is returned (backward compat for get()).
// When present, returns {items, total} like the real API's X-Total-Count.
function paginate(list, query) {
    const skipRaw = query.get("skip");
    const limitRaw = query.get("limit");
    if (skipRaw == null && limitRaw == null) return list;
    const skip = Math.max(0, Number(skipRaw) || 0);
    const limit = limitRaw != null ? Math.max(0, Number(limitRaw) || 0) : list.length;
    return {items: list.slice(skip, skip + limit), total: list.length};
}

export async function mockRequest(method, endpoint, body) {
    await delay(250);

    const [path, queryString] = endpoint.split("?");
    const query = new URLSearchParams(queryString || "");
    const parts = path.split("/").filter(Boolean);
    // v3.0.0 demo fix: callers use the real-API "/api/..." paths (e.g.
    // Settings.js config endpoints); the mock dispatches on the bare path,
    // so strip a leading "api" segment. No route legitimately starts with
    // "api" as a resource name. v3.0.6: `path` itself must be rebuilt from
    // the stripped parts — every `barePath === "..."` route below (auth/login,
    // captcha/config, system/maintenance, dashboard/*, ...) compares
    // against the bare path, so an "/api/..." caller used to miss them all
    // and log "Demo API has no route" on every login-page load.
    if (parts[0] === "api") parts.shift();
    const barePath = "/" + parts.join("/");

    // v3.0: auto-strip 4-byte characters (mirrors the backend middleware):
    // when the strip_4byte setting is on, every JSON body is stripped of
    // emoji etc. before any handler sees it.
    // File Manager upload: the body is a real FormData — the deep
    // strip would flatten it to {} (no enumerable entries), so it
    // passes through untouched.
    const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
    if (body && typeof body === "object" && !isFormData && db.settings.strip_4byte !== "off") {
        body = strip4byteDeep(body);
    }

    // ---- Auth -------------------------------------------------------------
    if (method === "POST" && barePath === "/auth/login") {
        // v3.0 CAPTCHA: verified before the password is checked (when on).
        if (!verifyLoginCaptcha(body)) fail(400, "Captcha verification failed");
        const match = db.users.find((u) => u.email === String((body && body.email) || "").trim().toLowerCase());
        // Login audit 2026-12-14: an unknown email used to fall
        // through to the demo admin. Live answers 401; demo too.
        if (!match) fail(401, "Invalid email or password");
        // v3.0.16: the demo admin has a stored password (demo1234,
        // rotated by change/forgot password); other demo users
        // accept any password, as before. A login call that carries
        // no password at all (internal user-switching) is not checked.
        const demoPw = match && db.demoPasswords && db.demoPasswords[match.id];
        if (match && demoPw && body.password !== undefined && body.password !== demoPw) fail(401, "Invalid email or password");
        db.currentUserId = match.id;
        // v3.0: 2FA channel — totp returns the usual temp token; email/sms
        // "send" a code (demo: the code IS the demo 2FA code, returned as
        // demo_code so the login page can show it — demo only, never in
        // production).
        if (match && match.totp_enabled) {
            const channel = db.settings.twofa_channel || "totp";
            if (channel === "email" || channel === "sms") {
                logAudit(`twofa.${channel}_sent`, "notification", null, {event: "twofa_code", channel, to: channel === "email" ? match.email : (match.phone || "")}, "system");
                save();
                return {access_token: "", token_type: "bearer", requires_2fa: true, temp_token: "demo-temp-token", twofa_channel: channel, demo_code: DEMO_2FA_CODE};
            }
            save();
            return {access_token: "", token_type: "bearer", requires_2fa: true, temp_token: "demo-temp-token", twofa_channel: "totp"};
        }
        save();
        return {access_token: "demo-token", token_type: "bearer"};
    }

    // ---- Change / forgot / reset password (v3.0.16) -------------------
    // Mirrors the backend: change requires the current password,
    // forgot always answers 200 and (demo only) returns the reset
    // token, reset consumes the single-use token once.
    const DEMO_RESET_TOKEN = "DEMO-RESET-TOKEN";
    const demoPasswordOf = (userId) => (db.demoPasswords && db.demoPasswords[userId]) || DEMO_PASSWORD;
    if (method === "POST" && barePath === "/auth/change-password") {
        const me = currentUser();
        if (!body || !body.current_password || !body.new_password) fail(400, "current_password and new_password are required");
        if (body.current_password !== demoPasswordOf(me.id)) fail(401, "Current password is incorrect");
        if (body.new_password.length < 8) fail(400, "New password must be at least 8 characters");
        if (body.new_password === body.current_password) fail(400, "New password must be different from the current password");
        if (!db.demoPasswords) db.demoPasswords = {};
        db.demoPasswords[me.id] = body.new_password;
        logAudit("user.password_changed", "user", me.id, {});
        save();
        return {message: "Password changed"};
    }
    if (method === "POST" && barePath === "/auth/forgot-password") {
        if (!body || !body.email) fail(400, "email is required");
        const match = db.users.find((u) => u.email === body.email);
        if (match) {
            db.demoResetToken = {userId: match.id, token: DEMO_RESET_TOKEN};
            logAudit("user.password_reset_requested", "user", match.id, {});
            save();
            return {message: "If that email exists, a reset link was sent.", demo_token: DEMO_RESET_TOKEN};
        }
        return {message: "If that email exists, a reset link was sent."};
    }
    if (method === "POST" && barePath === "/auth/reset-password") {
        if (!body || !body.token || !body.new_password) fail(400, "token and new_password are required");
        if (!db.demoResetToken || body.token !== db.demoResetToken.token) fail(400, "Invalid or expired reset token");
        if (body.new_password.length < 8) fail(400, "New password must be at least 8 characters");
        if (!db.demoPasswords) db.demoPasswords = {};
        db.demoPasswords[db.demoResetToken.userId] = body.new_password;
        logAudit("user.password_reset", "user", db.demoResetToken.userId, {});
        db.demoResetToken = null;
        save();
        return {message: "Password reset"};
    }

    // ---- Social login + phone login (v3.0.14, mirrors the backend) -----
    // Demo config is fixed (never real secrets): the Telegram widget
    // uses demo_login_bot, Google/GitHub use demo client ids. Any OAuth
    // code logs in as the demo admin; Telegram login 404s until the
    // account is linked from Profile, exactly like the real backend.
    const DEMO_SOCIAL_CONFIG = {telegram_bot_username: "demo_login_bot", telegram_bot_id: null, google_client_id: "demo-google-client-id", github_client_id: "demo-github-client-id"};
    const demoSocialLinks = () => {
        if (!db.socialLinks) db.socialLinks = {telegram_linked: false, google_linked: false, github_linked: false};
        return db.socialLinks;
    };
    if (method === "GET" && barePath === "/auth/social-config") {
        return {...DEMO_SOCIAL_CONFIG};
    }
    // v3.0.17: public branding (mirrors GET /api/auth/branding) —
    // the login page reads it without auth, like the real backend.
    // v3.0.20: per-language names, same legacy-aware fallback as the
    // backend (a custom legacy name shows in both languages until
    // the per-language names are set).
    if (method === "GET" && barePath === "/auth/branding") {
        const legacy = db.settings.site_name || "License Manager Pro";
        const customLegacy = legacy !== "License Manager Pro" ? legacy : "";
        return {
            site_name: legacy,
            site_name_fa: db.settings.site_name_fa || customLegacy || "لایسنس منیجر پرو",
            site_name_en: db.settings.site_name_en || customLegacy || "LicenseManagerPro",
            logo_url: db.settings.logo_url || "./logo.svg",
            logo_url_light: db.settings.logo_url_light || "",
            logo_url_dark: db.settings.logo_url_dark || "",
            // Meta description (Next.js migration, 2026-12-13): empty
            // in storage reads back as the factory default.
            site_meta_description: db.settings.site_meta_description || "License Manager Pro - product license verification and admin panel",
        };
    }
    if (method === "GET" && barePath === "/auth/social-links") {
        return {...demoSocialLinks()};
    }
    // Client landing (public, no auth): mirrors GET /api/public/products.
    // Derived from the demo catalogue itself — active products, their
    // priced periods, and order_count counted from demo orders — so the
    // demo showcase never invents a product the panel does not have.
    if (method === "GET" && barePath === "/public/products") {
        const groupName = (id) => {
            const group = (db.product_groups || []).find((g) => g.id === id);
            return group ? group.name : null;
        };
        const orderCount = (productId) => (db.orders || []).filter(
            (order) => (order.items || []).some((item) => item.product_id === productId)
        ).length;
        return {
            currency: db.settings.system_currency || "toman",
            products: (db.products || [])
                .filter((product) => product.status === "active")
                .map((product) => ({
                    id: product.id,
                    name: product.name,
                    slug: product.slug,
                    description: product.description || "",
                    group: groupName(product.group_id),
                    created_at: product.created_at,
                    order_count: orderCount(product.id),
                    periods: [...(product.periods || [])]
                        .filter((period) => period.is_active !== false)
                        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
                        .map((period) => ({
                            cycle: period.cycle,
                            label: period.label || null,
                            duration_days: period.duration_days || null,
                            price: period.price,
                        })),
                })),
        };
    }

    // Login audit 2026-12-14: phone/social demo logins honour the
    // 2FA step-up like the backend (_issue_jwt_or_2fa).
    const demoAuthResponse = (user) => {
        if (user && user.totp_enabled) {
            return {access_token: "", token_type: "bearer", requires_2fa: true, temp_token: "demo-temp-token", twofa_channel: db.settings.twofa_channel || "totp", demo_code: DEMO_2FA_CODE};
        }
        return {access_token: "demo-token", token_type: "bearer"};
    };
    if (method === "POST" && barePath === "/auth/telegram") {
        if (!demoSocialLinks().telegram_linked) fail(404, "No Telegram account is linked to this user. Link it from your Profile first.");
        db.currentUserId = 1;
        save();
        return demoAuthResponse(db.users.find((u) => u.id === 1));
    }
    if (method === "POST" && barePath === "/auth/telegram/link") {
        demoSocialLinks().telegram_linked = true;
        save();
        return {linked: true};
    }
    if (method === "POST" && barePath === "/auth/telegram/unlink") {
        demoSocialLinks().telegram_linked = false;
        save();
        return {linked: false};
    }
    for (const provider of ["google", "github"]) {
        if (method === "POST" && barePath === `/auth/${provider}`) {
            if (!body || !body.code) fail(400, "Authorization code is required");
            db.currentUserId = 1;
            save();
            return demoAuthResponse(db.users.find((u) => u.id === 1));
        }
        if (method === "POST" && barePath === `/auth/${provider}/link`) {
            if (!body || !body.code) fail(400, "Authorization code is required");
            demoSocialLinks()[`${provider}_linked`] = true;
            save();
            return {linked: true};
        }
        if (method === "POST" && barePath === `/auth/${provider}/unlink`) {
            demoSocialLinks()[`${provider}_linked`] = false;
            save();
            return {linked: false};
        }
    }
    // Phone login: the demo number is 09123456789 (the demo admin's own
    // +989000000000 works too). The code is the first N digits of
    // "12345678" (N = the login_sms_code_length setting, default 6),
    // returned as demo_code so the login page can show it — demo only,
    // never in production. Unknown numbers 404, like the real backend.
    const DEMO_PHONE = "+989123456789";
    const normalizeDemoPhone = (value) => {
        const cleaned = String(value || "").replace(/[\s-]/g, "");
        if (/^0\d{10}$/.test(cleaned)) return `+98${cleaned.slice(1)}`;
        return cleaned.startsWith("+") ? cleaned : `+${cleaned}`;
    };
    const demoPhoneKnown = (phone) => {
        const admin = db.users.find((u) => u.id === 1);
        const adminPhone = admin && admin.phone ? normalizeDemoPhone(admin.phone) : "";
        return phone === DEMO_PHONE || phone === adminPhone;
    };
    const maskDemoPhone = (phone) => {
        const digits = String(phone).replace(/\D/g, "");
        return digits.length >= 7 ? `+${digits.slice(0, 2)} *** *** ${digits.slice(-3)}` : phone;
    };
    // Resends are enforced per canonical phone, mirroring the backend
    // state machine: inside the cooldown → 429 cooldown; past
    // max_resends → the (N+1)-th attempt sends nothing, invalidates
    // the pending code and blocks → 429 blocked. Both 429s carry the
    // same {error, retry_after_seconds, message} detail shape the
    // live backend returns, so Login.js handles demo and live
    // identically. When the pending code's TTL expires, the resend
    // state resets to a fresh cycle (full allowance, cooldown
    // cleared) — but code expiry during a block never lifts the
    // block early. Successful verify clears the state.
    const demoLoginSmsPolicy = () => {
        const read = (key, def, low, high) => {
            const n = Number(db.settings[key]);
            return Number.isInteger(n) ? Math.min(high, Math.max(low, n)) : def;
        };
        return {
            codeLength: read("login_sms_code_length", 6, 5, 8),
            ttlSeconds: read("login_sms_code_ttl_seconds", 300, 30, 3600),
            resendCooldownSeconds: read("login_sms_resend_cooldown_seconds", 60, 10, 600),
            maxResends: read("login_sms_max_resends", 3, 0, 10),
            resendBlockSeconds: read("login_sms_resend_block_seconds", 600, 60, 86400),
        };
    };
    const demoPhoneCode = (length) => "12345678".slice(0, length);
    const demoPhoneResendFail = (error, retryAfterSeconds) => {
        const message = error === "blocked"
            ? `Too many code requests — try again in ${retryAfterSeconds} seconds`
            : `Please wait ${retryAfterSeconds} seconds before requesting a new code`;
        fail(429, message, {error, retry_after_seconds: retryAfterSeconds, message});
    };
    if (method === "POST" && barePath === "/auth/phone/request-code") {
        const phone = normalizeDemoPhone(body && body.phone);
        if (!demoPhoneKnown(phone)) fail(404, "No account with this phone number");
        const policy = demoLoginSmsPolicy();
        const now = Date.now() / 1000;
        const blocked = _phoneLoginResend.get(phone);
        if (blocked && blocked.blockedUntil != null) {
            if (now < blocked.blockedUntil) {
                demoPhoneResendFail("blocked", Math.ceil(blocked.blockedUntil - now));
            }
            // Block expired: clear the state, fresh cycle.
            _phoneLoginResend.delete(phone);
        }
        // Code TTL expired: reset the resend state to a fresh cycle
        // (full allowance, cooldown cleared). Checked AFTER the block
        // above, so expiry during a block never unblocks early.
        const expired = _phoneLoginResend.get(phone);
        if (expired && expired.codeExpiresAt != null && now > expired.codeExpiresAt) {
            _phoneLoginResend.delete(phone);
        }
        const state = _phoneLoginResend.get(phone);
        if (state && state.lastSentAt != null && now - state.lastSentAt < policy.resendCooldownSeconds) {
            demoPhoneResendFail("cooldown", Math.ceil(policy.resendCooldownSeconds - (now - state.lastSentAt)));
        }
        if (state && state.resendCount >= policy.maxResends) {
            // (N+1)-th resend: start the block and kill the pending
            // code, so NO code is verifiable during the block.
            state.blockedUntil = now + policy.resendBlockSeconds;
            state.code = null;
            state.codeExpiresAt = null;
            save();
            demoPhoneResendFail("blocked", policy.resendBlockSeconds);
        }
        const code = demoPhoneCode(policy.codeLength);
        const resendCount = state ? state.resendCount + 1 : 0;
        _phoneLoginResend.set(phone, {lastSentAt: now, resendCount, blockedUntil: null, code, codeExpiresAt: now + policy.ttlSeconds});
        save();
        return {sent: true, destination: maskDemoPhone(phone), demo_code: code, expires_in: policy.ttlSeconds, code_length: policy.codeLength, resend_cooldown_seconds: policy.resendCooldownSeconds, resends_remaining: Math.max(0, policy.maxResends - resendCount)};
    }
    if (method === "POST" && barePath === "/auth/phone/verify") {
        const phone = normalizeDemoPhone(body && body.phone);
        if (!demoPhoneKnown(phone)) fail(404, "No account with this phone number");
        const state = _phoneLoginResend.get(phone);
        if (!state || !state.code || String(body && body.code).trim() !== state.code) fail(401, "Invalid verification code");
        // Successful verification clears the resend/block state, so
        // the next login starts a fresh cycle (mirrors the backend).
        _phoneLoginResend.delete(phone);
        db.currentUserId = 1;
        save();
        return demoAuthResponse(db.users.find((u) => u.id === 1));
    }

    // ---- Phone change (audit fix F1, mirrors the backend) -----------
    // POST /auth/phone/change/request-code sends a code to the NEW
    // number (any number not owned by another demo user); PUT
    // /users/me below proves it together with the current password.
    // The code is the first N digits of "12345678" (same helper as
    // phone login), returned as demo_code so the Profile page can
    // show it — demo only, never in production.
    if (method === "POST" && barePath === "/auth/phone/change/request-code") {
        const me = currentUser();
        const phone = normalizeDemoPhone(body && body.phone);
        if (!phone) fail(400, "phone is required");
        const clash = db.users.find((u) => u.id !== me.id && u.phone && normalizeDemoPhone(u.phone) === phone);
        if (clash) fail(400, "This phone number is already linked to another account");
        const policy = demoLoginSmsPolicy();
        const code = demoPhoneCode(policy.codeLength);
        _phoneChangeCodes.set(`${me.id}:${phone}`, {code, expiresAt: Date.now() / 1000 + policy.ttlSeconds});
        save();
        return {sent: true, destination: maskDemoPhone(phone), demo_code: code, expires_in: policy.ttlSeconds, code_length: policy.codeLength, resend_cooldown_seconds: policy.resendCooldownSeconds, resends_remaining: policy.maxResends};
    }

    if (method === "GET" && barePath === "/users/me") {
        // The frontend's permission guards read this list (admin: ["*"]).
        return {...currentUser(), permissions: currentUserPermissions()};
    }

    // ---- CAPTCHA (v3.0, public) -------------------------------------------
    if (method === "GET" && barePath === "/captcha/config") {
        return publicCaptchaConfig();
    }
    if (method === "POST" && barePath === "/captcha/challenge") {
        return generateCaptchaChallenge(captchaConfig().model);
    }

    // ---- Maintenance mode (v3.0) ------------------------------------------
    // When on, every API call except the login flow, captcha and the
    // public maintenance status is 503 for non-admins (admin bypass).
    if (db.settings.maintenance_mode === "on") {
        const exempt = barePath.startsWith("/auth/") || barePath.startsWith("/captcha/")
            || barePath === "/system/maintenance" || barePath === "/system/ready";
        if (!exempt && currentUser().role !== "admin") {
            fail(503, db.settings.maintenance_message || "Maintenance");
        }
    }

    // ---- Dashboard ----------------------------------------------------------
    if (method === "GET" && barePath === "/dashboard/summary") {
        return {
            usersCount: db.users.length,
            productsCount: db.products.length,
            customersCount: (db.customers || []).length,
            ordersCount: (db.orders || []).length,
            activeServicesCount: (db.customerServices || []).filter((s) => s.status === "active").length,
            pendingTicketsCount: (db.tickets || []).filter((t) => ["open", "in_progress"].includes(t.status)).length,
            ...(() => {
                const cur = db.settings.system_currency || "toman";
                const jalali = (d) => {
                    const parts = new Intl.DateTimeFormat("fa-IR-u-nu-latn", {timeZone: "Asia/Tehran", year: "numeric", month: "numeric", day: "numeric"}).formatToParts(d);
                    const get = (t) => Number(parts.find((x) => x.type === t)?.value || 0);
                    return {y: get("year"), m: get("month"), d: get("day")};
                };
                const nowJ = jalali(new Date());
                const paid = (db.invoices || []).filter((i) => i.status === "paid" && i.paid_at && (i.currency || "toman") === cur);
                const sum = (fn) => paid.filter(fn).reduce((a, i) => a + (i.total || 0), 0);
                return {
                    billingToday: sum((i) => { const j = jalali(new Date(i.paid_at)); return j.y === nowJ.y && j.m === nowJ.m && j.d === nowJ.d; }),
                    billingMonth: sum((i) => { const j = jalali(new Date(i.paid_at)); return j.y === nowJ.y && j.m === nowJ.m; }),
                    billingYear: sum((i) => jalali(new Date(i.paid_at)).y === nowJ.y),
                    billingTotal: sum(() => true),
                    currency: cur,
                    ticketsAwaitingReply: (db.tickets || []).filter((t) => ["open", "in_progress"].includes(t.status)).length,
                    ticketsAssignedToMe: (db.tickets || []).filter((t) => t.assignee_id === currentUser().id && t.status !== "closed").length,
                    // Zebra list mirrors the backend gate: rows only
                    // with the page permission, counts for everyone.
                    recentTickets: userHasPermission("tickets:read")
                        ? (db.tickets || []).filter((t) => ["open", "in_progress"].includes(t.status))
                            .sort((a, b) => new Date(b.last_reply_at || b.created_at) - new Date(a.last_reply_at || a.created_at))
                            .slice(0, 5)
                            .map((t) => ({id: t.id, subject: t.subject, status: t.status, last_reply_at: t.last_reply_at || null, created_at: t.created_at || null}))
                        : [],
                };
            })(),
        };
    }
    if (method === "GET" && barePath === "/dashboard/webhook-stats") {
        const deliveries = db.deliveries || [];
        const total = deliveries.length;
        const success = deliveries.filter((d) => d.success).length;
        const byEvent = {};
        for (const d of deliveries) {
            const entry = byEvent[d.event] || (byEvent[d.event] = {total: 0, success: 0});
            entry.total += 1;
            if (d.success) entry.success += 1;
        }
        return {
            total,
            success,
            failed: total - success,
            success_rate: total ? Math.round((1000 * success) / total) / 10 : 100,
            by_event: byEvent,
        };
    }

    // ---- Products -----------------------------------------------------------
    if (parts[0] === "products") {
        if (method === "GET" && parts.length === 1) {
            let list = db.products.map((p) => serializeDemoProduct(p));
            const groupId = query.get("group_id");
            if (groupId != null) {
                list = String(groupId) === "0"
                    ? list.filter((p) => p.group_id == null)
                    : list.filter((p) => String(p.group_id) === String(groupId));
            }
            const slug = query.get("slug");
            if (slug != null) list = list.filter((p) => p.slug === slug);
            const status = query.get("status");
            if (status != null) list = list.filter((p) => p.status === status);
            const productType = query.get("product_type");
            if (productType != null) list = list.filter((p) => (p.product_type || "license") === productType);
            const search = (query.get("search") || "").trim().toLowerCase();
            if (search) {
                list = list.filter((p) => [p.name, p.slug, p.description]
                    .some((value) => (value || "").toLowerCase().includes(search)));
            }
            const hasPeriods = query.get("has_periods");
            if (hasPeriods != null) list = list.filter((p) => (p.period_count > 0) === (hasPeriods === "true"));
            const hasFiles = query.get("has_files");
            if (hasFiles != null) list = list.filter((p) => (p.file_count > 0) === (hasFiles === "true"));
            return paginate(list, query);
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(ADMIN_MANAGER);
            if (!body || !body.name) fail(400, "Product name is required");
            if (body.product_type && body.product_type !== "license") fail(400, `Invalid product_type: ${body.product_type}`);
            if (body.periods != null) requirePermission("products:pricing");
            // v3.0: notes are rejected while the notes feature is disabled.
            if (body.notes && db.settings.product_notes_enabled === "off") {
                fail(400, "Product & license notes are disabled in Settings \u2192 General");
            }
            const cycles = (body.billing_cycles || []).filter((c) => BILLING_CYCLES.includes(c));
            const created = {
                id: db.nextProductId++,
                name: body.name,
                slug: body.slug || body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
                description: body.description || null,
                status: body.status || "active",
                product_type: body.product_type || "license",
                billing_cycles: cycles,
                webhook_url: body.webhook_url || null,
                webhook_events: (body.webhook_events || []).filter((e) => WEBHOOK_EVENTS.includes(e)),
                webhook_secret: body.webhook_secret || null,
                group_id: body.group_id != null ? Number(body.group_id) : null,
                key_prefix: body.key_prefix ? String(body.key_prefix).replace(/-+$/, "") : null,
                key_segments: Number(body.key_segments) || 4,
                key_segment_length: Number(body.key_segment_length) || 4,
                license_key_length: body.license_key_length ? Number(body.license_key_length) : null,
                lock_ip: body.lock_ip !== false,
                lock_domain: body.lock_domain !== false,
                lock_install_path: body.lock_install_path !== false,
                user_can_view_install_path: !!body.user_can_view_install_path,
                periods: [],
                max_reissues: Number(body.max_reissues) || 0,
                security_overrides: body.security_overrides || null,
                notes: body.notes || null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            if (body.periods != null) {
                created.periods = normalizeDemoPeriods(body.periods, created.id);
                syncDemoBillingCycles(created);
            }
            db.products.push(created);
            logAudit("product.create", "product", created.id, {name: created.name});
            save();
            return serializeDemoProduct(created);
        }
        if (parts.length === 3 && parts[2] === "test-webhook" && /^\d+$/.test(parts[1])) {
            requireRole(ADMIN_MANAGER);
            const product = db.products.find((p) => p.id === Number(parts[1]));
            if (!product) fail(404, "Product not found");
            if (!product.webhook_url) fail(400, "Product has no webhook URL configured");
            recordDelivery(product.id, "license.created", product.webhook_url);
            save();
            return {success: true, status_code: 200};
        }
        // Priced periods (products:pricing).
        if (parts.length >= 3 && parts[2] === "periods" && /^\d+$/.test(parts[1])) {
            requirePermission("products:pricing");
            const product = db.products.find((p) => p.id === Number(parts[1]));
            if (!product) fail(404, "Product not found");
            product.periods = product.periods || [];
            if (method === "GET" && parts.length === 3) {
                return [...product.periods].sort((a, b) => a.sort_order - b.sort_order);
            }
            if (method === "POST" && parts.length === 3) {
                const rows = normalizeDemoPeriods([...product.periods, body || {}], product.id);
                product.periods = rows;
                syncDemoBillingCycles(product);
                logAudit("product.period.create", "product", product.id, {cycle: body && body.cycle});
                save();
                return rows[rows.length - 1];
            }
            if (parts.length === 4 && /^\d+$/.test(parts[3])) {
                const periodId = Number(parts[3]);
                const index = product.periods.findIndex((row) => row.id === periodId);
                if (index < 0) fail(404, "Product period not found");
                if (method === "PUT") {
                    const others = product.periods.filter((_, i) => i !== index);
                    const rows = normalizeDemoPeriods([...others, {...(body || {}), id: periodId}], product.id);
                    product.periods = rows;
                    syncDemoBillingCycles(product);
                    logAudit("product.period.update", "product", product.id, {period_id: periodId});
                    save();
                    return rows.find((row) => row.id === periodId);
                }
                if (method === "DELETE") {
                    product.periods = product.periods.filter((_, i) => i !== index);
                    syncDemoBillingCycles(product);
                    logAudit("product.period.delete", "product", product.id, {period_id: periodId});
                    save();
                    return {message: "Product period deleted"};
                }
            }
        }
        // Downloadable version files (products:files; metadata only in demo).
        if (parts.length >= 3 && parts[2] === "files" && /^\d+$/.test(parts[1])) {
            requirePermission("products:files");
            const product = db.products.find((p) => p.id === Number(parts[1]));
            if (!product) fail(404, "Product not found");
            db.productFiles = db.productFiles || [];
            if (method === "GET" && parts.length === 3) {
                return db.productFiles.filter((f) => f.product_id === product.id)
                    .sort((a, b) => b.id - a.id);
            }
            if (method === "POST" && parts.length === 3) {
                const filename = String((body && body.filename) || "");
                const ext = (filename.split(".").pop() || "").toLowerCase();
                const allowed = ["zip", "tar", "gz", "tgz", "bz2", "xz", "rar", "7z", "pdf", "txt", "md", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "exe", "msi", "dmg", "pkg", "deb", "rpm", "apk", "ipa", "whl", "jar", "war", "nupkg", "gem", "iso", "img"];
                if (!allowed.includes(ext)) fail(400, "File type not allowed");
                if (!body || !String(body.version_label || "").trim()) fail(400, "version_label is required");
                const created = {
                    id: db.nextProductFileId++, product_id: product.id,
                    version_label: String(body.version_label).trim(),
                    original_filename: filename.split(/[\\/]/).pop(),
                    content_type: body.content_type || null,
                    size_bytes: Number(body.size_bytes) || 0,
                    uploaded_by: currentUser().email,
                    created_at: new Date().toISOString(),
                };
                db.productFiles.push(created);
                logAudit("product.file.upload", "product", product.id, {file_id: created.id, filename: created.original_filename});
                save();
                return created;
            }
            if (parts.length >= 4 && /^\d+$/.test(parts[3])) {
                const fileId = Number(parts[3]);
                const file = db.productFiles.find((f) => f.id === fileId && f.product_id === product.id);
                if (!file) fail(404, "Product file not found");
                if (method === "GET" && parts.length === 5 && parts[4] === "download") {
                    return {demo: true, ...file};
                }
                if (method === "DELETE" && parts.length === 4) {
                    db.productFiles = db.productFiles.filter((f) => f.id !== fileId);
                    logAudit("product.file.delete", "product", product.id, {file_id: fileId});
                    save();
                    return {message: "Product file deleted"};
                }
            }
        }
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            const id = Number(parts[1]);
            const product = db.products.find((p) => p.id === id);
            if (!product) fail(404, "Product not found");
            if (method === "GET") {
                return serializeDemoProduct(product);
            }
            if (method === "PUT") {
                requireRole(ADMIN_MANAGER);
                if (body && body.product_type && body.product_type !== "license") fail(400, `Invalid product_type: ${body.product_type}`);
                if (body && "periods" in body && body.periods != null) requirePermission("products:pricing");
                if (body && body.notes && db.settings.product_notes_enabled === "off") {
                    fail(400, "Product & license notes are disabled in Settings \u2192 General");
                }
                const periods = body && "periods" in body ? body.periods : undefined;
                const rest = {...(body || {})};
                delete rest.periods;
                Object.assign(product, rest, {updated_at: new Date().toISOString()});
                if (body && body.billing_cycles) {
                    product.billing_cycles = body.billing_cycles.filter((c) => BILLING_CYCLES.includes(c));
                }
                if (periods != null) {
                    product.periods = normalizeDemoPeriods(periods, id);
                    syncDemoBillingCycles(product);
                }
                logAudit("product.update", "product", id, {name: product.name});
                save();
                return serializeDemoProduct(product);
            }
            if (method === "DELETE") {
                requireRole(ADMIN_MANAGER);
                if (db.licenses.some((l) => l.product_id === id)) {
                    fail(400, "Cannot delete product: licenses still reference this product");
                }
                db.products = db.products.filter((p) => p.id !== id);
                db.productFiles = (db.productFiles || []).filter((f) => f.product_id !== id);
                logAudit("product.delete", "product", id, {name: product.name});
                save();
                return {message: "Product deleted"};
            }
        }
    }

    // ---- Product groups -----------------------------------------------------
    if (parts[0] === "product-groups") {
        const publicProductGroup = (g) => {
            const inGroup = db.products.filter((pr) => pr.group_id === g.id);
            const activeCount = inGroup.filter((pr) => pr.status === "active").length;
            return {...g, product_count: inGroup.length,
                active_product_count: activeCount,
                status: inGroup.length === 0 ? "empty" : (activeCount ? "active" : "inactive")};
        };
        if (method === "GET" && parts.length === 1) {
            let list = [...db.product_groups].sort((a, b) => (a.sort_order - b.sort_order) || a.id - b.id)
                .map(publicProductGroup);
            const search = (query.get("search") || "").trim().toLowerCase();
            if (search) {
                list = list.filter((g) => [g.name, g.slug, g.description]
                    .some((v) => (v || "").toLowerCase().includes(search)));
            }
            const statusFilter = query.get("status");
            if (statusFilter) {
                if (!["active", "inactive", "empty"].includes(statusFilter)) {
                    fail(400, `Invalid status: ${statusFilter} (expected one of active, inactive, empty)`);
                }
                list = list.filter((g) => g.status === statusFilter);
            }
            return paginate(list, query);
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(ADMIN_MANAGER);
            if (!body || !body.name) fail(400, "Group name is required");
            const slug = body.slug || body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
            if (db.product_groups.some((g) => g.slug === slug)) fail(400, "Group slug already exists");
            if (body.color && !/^#[0-9a-fA-F]{6}$/.test(body.color)) fail(400, "color must be a #RRGGBB hex value");
            const created = {
                id: db.nextGroupId++,
                name: body.name,
                slug,
                description: body.description || null,
                color: body.color || "#7B6CFF",
                sort_order: Number(body.sort_order) || 0,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            db.product_groups.push(created);
            save();
            return publicProductGroup(created);
        }
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            const id = Number(parts[1]);
            const group = db.product_groups.find((g) => g.id === id);
            if (!group) fail(404, "Product group not found");
            if (method === "GET") return publicProductGroup(group);
            if (method === "PUT") {
                requireRole(ADMIN_MANAGER);
                if (body && body.slug && body.slug !== group.slug && db.product_groups.some((g) => g.slug === body.slug)) {
                    fail(400, "Group slug already exists");
                }
                Object.assign(group, body || {}, {updated_at: new Date().toISOString()});
                save();
                return publicProductGroup(group);
            }
            if (method === "DELETE") {
                requireRole(ADMIN_MANAGER);
                if (db.products.some((p) => p.group_id === id)) {
                    fail(400, "Cannot delete group: products still belong to this group");
                }
                db.product_groups = db.product_groups.filter((g) => g.id !== id);
                save();
                return {message: "Product group deleted"};
            }
        }
    }


    // ---- Support departments + tickets (tickets round) ----------------------
    if (parts[0] === "departments" || parts[0] === "tickets") {
        const serializeDepartment = (dept) => ({
            ...dept,
            ticket_count: (db.tickets || []).filter((t) => t.department_id === dept.id).length,
            open_ticket_count: (db.tickets || []).filter((t) => t.department_id === dept.id && t.status !== "closed").length,
        });
        const serializeAttachment = (a) => ({...a});
        const serializeMessage = (m) => ({
            ...m,
            attachments: (db.ticketAttachments || []).filter((a) => a.message_id === m.id).map(serializeAttachment),
        });
        const serializeTicket = (ticket) => {
            const dept = (db.departments || []).find((d) => d.id === ticket.department_id);
            const assignee = db.users.find((u) => u.id === ticket.assignee_id);
            const creator = db.users.find((u) => u.id === ticket.created_by_id);
            return {
                ...ticket,
                department_name_fa: dept ? dept.name_fa : null,
                department_name_en: dept ? dept.name_en : null,
                assignee_name: assignee ? (assignee.display_name || assignee.email) : null,
                created_by_name: creator ? (creator.display_name || creator.email) : null,
                message_count: (db.ticketMessages || []).filter((m) => m.ticket_id === ticket.id).length,
                attachment_count: (db.ticketAttachments || []).filter((a) => a.ticket_id === ticket.id).length,
            };
        };
        const serializeTicketDetail = (ticket) => ({
            ...serializeTicket(ticket),
            messages: (db.ticketMessages || []).filter((m) => m.ticket_id === ticket.id)
                .sort((a, b) => a.id - b.id).map(serializeMessage),
            attachments: (db.ticketAttachments || []).filter((a) => a.ticket_id === ticket.id).map(serializeAttachment),
        });
        const findTicket = (id) => {
            const ticket = (db.tickets || []).find((t) => t.id === id);
            if (!ticket) fail(404, "Ticket not found");
            return ticket;
        };
        const notifyStatus = (ticket, body) => {
            const outcomes = [];
            if (body && body.notify_sms) outcomes.push(ticket.customer_mobile ? "sms:sent" : "sms:no_contact");
            if (body && body.notify_email) outcomes.push(ticket.customer_email ? "email:sent" : "email:no_contact");
            return outcomes.length ? outcomes.join(",") : null;
        };

        if (parts[0] === "departments") {
            if (method === "GET" && parts.length === 1) {
                if (!userHasPermission("departments:read") && !userHasPermission("tickets:read") && !userHasPermission("tickets:create")) {
                    fail(403, "Permission 'departments:read' required");
                }
                let list = [...(db.departments || [])].sort((a, b) => (a.sort_order - b.sort_order) || a.id - b.id);
                if (query.get("active_only") === "true") list = list.filter((d) => d.is_active);
                return list.map(serializeDepartment);
            }
            if (method === "POST" && parts.length === 1) {
                requirePermission("departments:write");
                if (!body || !body.name_fa || !body.name_en) fail(400, "Both names are required");
                const created = {
                    id: db.nextDepartmentId++, name_fa: body.name_fa, name_en: body.name_en,
                    description_fa: body.description_fa || null, description_en: body.description_en || null,
                    is_active: body.is_active !== false, sort_order: Number(body.sort_order) || 0,
                    default_priority: body.default_priority || "medium",
                    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
                };
                db.departments.push(created);
                logAudit("department.create", "department", created.id, {name_fa: created.name_fa});
                save();
                return serializeDepartment(created);
            }
            if (parts.length === 2 && /^\d+$/.test(parts[1])) {
                const dept = (db.departments || []).find((d) => d.id === Number(parts[1]));
                if (!dept) fail(404, "Department not found");
                if (method === "GET") return serializeDepartment(dept);
                if (method === "PUT") {
                    requirePermission("departments:write");
                    Object.assign(dept, body || {}, {updated_at: new Date().toISOString()});
                    logAudit("department.update", "department", dept.id, {name_fa: dept.name_fa});
                    save();
                    return serializeDepartment(dept);
                }
                if (method === "DELETE") {
                    requirePermission("departments:delete");
                    if ((db.tickets || []).some((t) => t.department_id === dept.id)) {
                        fail(400, "Cannot delete department: tickets reference it");
                    }
                    db.departments = db.departments.filter((d) => d.id !== dept.id);
                    logAudit("department.delete", "department", dept.id, {});
                    save();
                    return {message: "Department deleted successfully"};
                }
            }
        }

        if (parts[0] === "tickets") {
            if (method === "GET" && parts.length === 2 && parts[1] === "stats") {
                requirePermission("tickets:read");
                const list = db.tickets || [];
                const today = new Date().toISOString().slice(0, 10);
                const count = (fn) => list.filter(fn).length;
                return {
                    total: list.length,
                    open: count((t) => t.status === "open"),
                    in_progress: count((t) => t.status === "in_progress"),
                    answered: count((t) => t.status === "answered"),
                    closed: count((t) => t.status === "closed"),
                    closed_today: count((t) => t.status === "closed" && (t.closed_at || "").slice(0, 10) === today),
                    created_today: count((t) => (t.created_at || "").slice(0, 10) === today),
                    unread: count((t) => t.admin_unread),
                    unassigned: count((t) => !t.assignee_id && t.status !== "closed"),
                    urgent_open: count((t) => t.priority === "urgent" && t.status !== "closed"),
                };
            }
            if (method === "GET" && parts.length === 2 && parts[1] === "assignees") {
                requirePermission("tickets:read");
                return db.users.filter((u) => u.is_active).map((u) => ({
                    id: u.id, name: u.display_name || u.email, email: u.email,
                }));
            }
            if (method === "GET" && parts.length === 1) {
                requirePermission("tickets:read");
                let list = [...(db.tickets || [])];
                const status = query.get("status");
                const priority = query.get("priority");
                if (status && !["open", "in_progress", "answered", "closed"].includes(status)) fail(400, "Invalid status");
                if (priority && !["low", "medium", "high", "urgent"].includes(priority)) fail(400, "Invalid priority");
                if (status) list = list.filter((t) => t.status === status);
                if (priority) list = list.filter((t) => t.priority === priority);
                if (query.get("department_id")) list = list.filter((t) => t.department_id === Number(query.get("department_id")));
                if (query.get("assignee_id")) {
                    const assigneeId = Number(query.get("assignee_id"));
                    list = list.filter((t) => assigneeId < 0 ? !t.assignee_id : t.assignee_id === assigneeId);
                }
                if (query.get("customer_id")) list = list.filter((t) => t.customer_id === Number(query.get("customer_id")));
                if (query.get("unread_only") === "true") list = list.filter((t) => t.admin_unread);
                if (query.get("date_from")) list = list.filter((t) => (t.created_at || "").slice(0, 10) >= query.get("date_from"));
                if (query.get("date_to")) list = list.filter((t) => (t.created_at || "").slice(0, 10) <= query.get("date_to"));
                const search = (query.get("search") || "").trim().toLowerCase();
                if (search) {
                    list = list.filter((t) => [t.subject, t.customer_name, t.customer_mobile, t.customer_email, String(t.id), String(t.customer_id || "")]
                        .join(" ").toLowerCase().includes(search));
                }
                list.sort((a, b) => (b.admin_unread - a.admin_unread) || (new Date(b.updated_at) - new Date(a.updated_at)));
                return paginate(list.map(serializeTicket), query);
            }
            if (method === "POST" && parts.length === 1) {
                requirePermission("tickets:create");
                if (!body || !body.subject || !body.message) fail(400, "Subject and message are required");
                if (!body.customer_id && !body.customer_name) fail(400, "customer_name or customer_id is required");
                const dept = body.department_id
                    ? (db.departments || []).find((d) => d.id === body.department_id) : null;
                if (body.department_id && !dept) fail(404, "Department not found");
                if (dept && !dept.is_active) fail(400, "Department is not active");
                const nowIso = new Date().toISOString();
                const ticket = {
                    id: db.nextTicketId++, subject: body.subject,
                    department_id: body.department_id || null,
                    customer_id: body.customer_id || null,
                    customer_name: body.customer_name || null,
                    customer_mobile: body.customer_mobile || null,
                    customer_email: body.customer_email || null,
                    status: "open",
                    priority: body.priority || (dept ? dept.default_priority : "medium"),
                    assignee_id: body.assignee_id || null,
                    created_by_id: currentUser().id, source: "admin",
                    admin_unread: false, customer_unread: true,
                    last_reply_at: nowIso, last_reply_by: "admin", closed_at: null,
                    created_at: nowIso, updated_at: nowIso,
                };
                db.tickets.push(ticket);
                db.ticketMessages.push({
                    id: db.nextTicketMessageId++, ticket_id: ticket.id,
                    author_type: "admin", author_id: currentUser().id,
                    author_name: currentUser().display_name || currentUser().email,
                    body: body.message, is_internal_note: false,
                    notification_status: notifyStatus(ticket, body), created_at: nowIso,
                });
                logAudit("ticket.create", "ticket", ticket.id, {subject: ticket.subject});
                save();
                return serializeTicketDetail(ticket);
            }
            if (parts.length >= 2 && /^\d+$/.test(parts[1])) {
                const ticket = findTicket(Number(parts[1]));
                if (method === "GET" && parts.length === 2) {
                    requirePermission("tickets:read");
                    return serializeTicketDetail(ticket);
                }
                if (method === "PUT" && parts.length === 2) {
                    requirePermission("tickets:update");
                    const patch = {...(body || {})};
                    if (patch.status) {
                        ticket.closed_at = patch.status === "closed" ? new Date().toISOString() : null;
                    }
                    Object.assign(ticket, patch, {updated_at: new Date().toISOString()});
                    logAudit("ticket.update", "ticket", ticket.id, {status: ticket.status});
                    save();
                    return serializeTicket(ticket);
                }
                if (method === "DELETE" && parts.length === 2) {
                    requirePermission("tickets:delete");
                    db.tickets = db.tickets.filter((t) => t.id !== ticket.id);
                    db.ticketMessages = db.ticketMessages.filter((m) => m.ticket_id !== ticket.id);
                    db.ticketAttachments = db.ticketAttachments.filter((a) => a.ticket_id !== ticket.id);
                    logAudit("ticket.delete", "ticket", ticket.id, {});
                    save();
                    return {message: "Ticket deleted successfully"};
                }
                if (method === "POST" && parts.length === 3 && parts[2] === "read") {
                    requirePermission("tickets:read");
                    ticket.admin_unread = false;
                    save();
                    return serializeTicket(ticket);
                }
                if (method === "POST" && parts.length === 3 && parts[2] === "messages") {
                    requirePermission("tickets:reply");
                    if (!body || !body.body) fail(400, "Message body is required");
                    const isNote = !!body.is_internal_note;
                    if (ticket.status === "closed" && !isNote) fail(400, "Ticket is closed; reopen it before replying");
                    const nowIso = new Date().toISOString();
                    const message = {
                        id: db.nextTicketMessageId++, ticket_id: ticket.id,
                        author_type: "admin", author_id: currentUser().id,
                        author_name: currentUser().display_name || currentUser().email,
                        body: body.body, is_internal_note: isNote,
                        notification_status: isNote ? null : notifyStatus(ticket, body),
                        created_at: nowIso,
                    };
                    db.ticketMessages.push(message);
                    if (!isNote) {
                        ticket.status = "answered";
                        ticket.closed_at = null;
                        ticket.customer_unread = true;
                        ticket.admin_unread = false;
                        ticket.last_reply_at = nowIso;
                        ticket.last_reply_by = "admin";
                    }
                    ticket.updated_at = nowIso;
                    logAudit(isNote ? "ticket.internal_note" : "ticket.reply", "ticket", ticket.id, {message_id: message.id});
                    save();
                    return serializeMessage(message);
                }
                if (method === "POST" && parts.length === 3 && parts[2] === "attachments") {
                    if (!userHasPermission("tickets:create") && !userHasPermission("tickets:reply")) {
                        fail(403, "Permission 'tickets:reply' required");
                    }
                    const filename = (body && body.filename) || "file";
                    const extension = filename.includes(".") ? filename.split(".").pop().toLowerCase() : "";
                    if (!["pdf", "png", "jpg", "jpeg", "gif", "webp", "txt", "zip", "doc", "docx", "xls", "xlsx", "csv", "log"].includes(extension)) {
                        fail(400, "File type is not allowed for ticket attachments");
                    }
                    if ((body.size_bytes || 0) > 10 * 1024 * 1024) fail(400, "Attachment exceeds the 10 MB limit");
                    const attachment = {
                        id: db.nextTicketAttachmentId++, ticket_id: ticket.id,
                        message_id: body.message_id || null, filename,
                        content_type: body.content_type || null,
                        size_bytes: body.size_bytes || 0,
                        created_at: new Date().toISOString(),
                    };
                    db.ticketAttachments.push(attachment);
                    save();
                    return serializeAttachment(attachment);
                }
                if (parts.length === 5 && parts[2] === "attachments" && /^\d+$/.test(parts[3]) && parts[4] === "download" && method === "GET") {
                    requirePermission("tickets:read");
                    const attachment = (db.ticketAttachments || []).find((a) => a.id === Number(parts[3]) && a.ticket_id === ticket.id);
                    if (!attachment) fail(404, "Attachment not found");
                    return {filename: attachment.filename, content: "Demo attachment: " + attachment.filename};
                }
                if (parts.length === 4 && parts[2] === "attachments" && /^\d+$/.test(parts[3]) && method === "DELETE") {
                    requirePermission("tickets:update");
                    db.ticketAttachments = db.ticketAttachments.filter((a) => !(a.id === Number(parts[3]) && a.ticket_id === ticket.id));
                    save();
                    return {message: "Attachment deleted successfully"};
                }
            }
        }
    }

    // ---- Blacklist ----------------------------------------------------------
    if (parts[0] === "blacklist") {
        if (method === "GET" && parts.length === 1) {
            requireRole(["admin"]);
            let list = [...db.blacklist];
            const type = query.get("type");
            if (type) list = list.filter((e) => e.type === type);
            return paginate(list, query);
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(["admin"]);
            if (!body || !["ip", "domain"].includes(body.type)) fail(400, "type must be 'ip' or 'domain'");
            if (!body.value) fail(400, "value is required");
            if (db.blacklist.some((e) => e.type === body.type && e.value === body.value)) {
                fail(400, "This value is already blacklisted");
            }
            if (body.type === "ip" && !/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(body.value)) {
                fail(400, "Invalid IP address or CIDR");
            }
            if (body.type === "domain" && !body.value.includes(".")) {
                fail(400, "Domain must contain a dot");
            }
            const created = {
                id: db.nextBlacklistId++,
                type: body.type,
                value: body.value,
                reason: body.reason || null,
                created_at: new Date().toISOString(),
                created_by: currentUser() ? currentUser().email : null,
            };
            db.blacklist.push(created);
            save();
            return {...created};
        }
        if (parts.length === 2 && /^\d+$/.test(parts[1]) && method === "DELETE") {
            requireRole(["admin"]);
            const id = Number(parts[1]);
            if (!db.blacklist.some((e) => e.id === id)) fail(404, "Blacklist entry not found");
            db.blacklist = db.blacklist.filter((e) => e.id !== id);
            save();
            return {message: "Blacklist entry deleted"};
        }
    }

    // ---- Notifications ------------------------------------------------------
    if (parts[0] === "notifications") {
        const user = currentUser();
        const visible = (db.notifications || []).filter(
            (n) => user.role === "admin" || n.user_id === null || n.user_id === user.id
        );
        if (method === "GET" && parts.length === 1) {
            const sorted = [...visible].sort((a, b) => (a.is_read - b.is_read) || (new Date(b.created_at) - new Date(a.created_at)));
            // M8 remainder (v3.0.38): a viewer reads the messages with
            // every live license key replaced by "Hidden", server-side
            // (demo layer) — the stored rows keep the real key.
            const redacted = sorted.map(redactNotificationForViewer);
            const paged = paginate(redacted, query);
            if (Array.isArray(paged)) {
                return {notifications: paged, total: paged.length, unread: paged.filter((n) => !n.is_read).length};
            }
            return {notifications: paged.items, total: paged.total, unread: redacted.filter((n) => !n.is_read).length};
        }
        if (method === "POST" && parts.length === 2 && parts[1] === "read-all") {
            let count = 0;
            for (const n of visible) {
                if (!n.is_read) { n.is_read = true; count += 1; }
            }
            save();
            return {message: `${count} notification(s) marked as read`};
        }
        if (method === "POST" && parts.length === 3 && parts[2] === "read" && /^\d+$/.test(parts[1])) {
            const id = Number(parts[1]);
            const note = visible.find((n) => n.id === id);
            if (!note) fail(404, "Notification not found");
            note.is_read = true;
            save();
            // M8 remainder (v3.0.38): the returned row is redacted for
            // a viewer, same as the list.
            return redactNotificationForViewer({...note});
        }
    }

    // ---- Licenses: verification ONLY (2026-12-15) -------------------------
    // No license CRUD in the demo either; seed license records stay so
    // product license counts and this public check keep working.
    if (parts[0] === "licenses") {
        if (method === "POST" && parts.length === 2 && parts[1] === "validate") {
            if (isBlacklisted(body && body.ip, body && body.domain)) {
                return {valid: false, detail: "blocked: blacklisted", license: null, grace: false, warnings: []};
            }
            const found = db.licenses.find((l) => l.key === (body && body.key));
            if (!found) return {valid: false, detail: "License key not found", license: null, grace: false, warnings: []};
            const failWith = (detail) => {
                const product = found.product_id ? db.products.find((p) => p.id === found.product_id) : null;
                if (product && product.webhook_url) recordDelivery(product.id, "license.validated_failed", product.webhook_url);
                save();
                return {valid: false, detail, license: publicLicense(found), grace: false, warnings: []};
            };
            const status = effectiveStatus(found);
            if (status === "expired") return failWith("License has expired");
            if (status !== "active") return failWith(`License is ${status}`);
            // Product lock toggles win over the global config (ON
            // enforces even when global is off; OFF disables even
            // when global is on) — mirrors license_security.py.
            const lockProduct = found.product_id ? db.products.find((p) => p.id === found.product_id) : null;
            const sec = db.licenseSecurity || {};
            const enforceDomain = lockProduct ? lockProduct.lock_domain !== false : sec.enforce_domain_lock !== false;
            const enforceIp = lockProduct ? lockProduct.lock_ip !== false : sec.enforce_ip_lock !== false;
            const enforcePath = lockProduct ? lockProduct.lock_install_path !== false : sec.enforce_install_path_lock !== false;
            if (enforceDomain && body && body.domain && found.allowed_domains && found.allowed_domains.length && !found.allowed_domains.includes(body.domain)) {
                return failWith("domain not allowed");
            }
            if (enforceIp && body && body.ip && found.allowed_ips && found.allowed_ips.length && !found.allowed_ips.includes(body.ip)) {
                return failWith("ip not allowed");
            }
            if (enforcePath && body && body.install_path && found.install_path && found.install_path !== body.install_path) {
                return failWith("install path not allowed");
            }
            return {valid: true, detail: "License is valid", license: publicLicense(found), grace: false, warnings: []};
        }
    }

    // ---- Webhook deliveries -------------------------------------------------
    if (parts[0] === "webhooks" && parts[1] === "deliveries" && method === "GET") {
        const productId = query.get("product_id");
        const limit = Number(query.get("limit")) || 50;
        let list = [...db.deliveries];
        if (productId) list = list.filter((d) => d.product_id === Number(productId));
        return list.slice(0, limit);
    }

    // ---- Users --------------------------------------------------------------
    if (parts[0] === "users") {
        if (method === "PUT" && parts.length === 2 && parts[1] === "me") {
            const me = currentUser();
            if (body && body.display_name !== undefined) me.display_name = body.display_name || null;
            // v3.0: phone number for SMS 2FA codes / SMS notifications.
            // Audit fix F1 (mirrors the backend): a changed phone
            // needs the current password AND the code sent to the NEW
            // number (POST /auth/phone/change/request-code). Same
            // number in another spelling is not a change.
            if (body && body.phone !== undefined) {
                const newPhone = (body.phone || "").trim();
                const oldPhone = me.phone || "";
                if (newPhone && normalizeDemoPhone(newPhone) !== normalizeDemoPhone(oldPhone)) {
                    if (!body.current_password) fail(403, "Current password is required to change the phone number");
                    if (body.current_password !== demoPasswordOf(me.id)) fail(401, "Current password is incorrect");
                    const pending = _phoneChangeCodes.get(`${me.id}:${normalizeDemoPhone(newPhone)}`);
                    if (!body.phone_code) fail(403, "A verification code sent to the new phone number is required");
                    if (!pending || !pending.code || String(body.phone_code).trim() !== pending.code || Date.now() / 1000 > pending.expiresAt) fail(400, "Invalid or expired verification code");
                    _phoneChangeCodes.delete(`${me.id}:${normalizeDemoPhone(newPhone)}`);
                    me.phone = normalizeDemoPhone(newPhone);
                } else {
                    me.phone = newPhone || null;
                }
            }
            if (body && body.avatar_url !== undefined) {
                const url = body.avatar_url || "";
                if (url) {
                    if (url.length > 3000000) fail(400, "Avatar is too large (max ~2 MB)");
                    if (!url.startsWith("data:image/png;base64,") && !url.startsWith("data:image/jpeg;base64,") && !url.startsWith("data:image/webp;base64,") && !url.startsWith("http://") && !url.startsWith("https://")) {
                        fail(400, "Avatar must be a PNG/JPEG/WebP data URL or an http(s) URL (SVG is not allowed)");
                    }
                }
                me.avatar_url = url || null;
            }
            logAudit("user.profile_update", "user", me.id, null);
            save();
            return {...me};
        }
        if (parts.length === 3 && parts[1] === "me" && parts[2] === "preferences") {
            const me = currentUser();
            if (!db.preferences) db.preferences = {};
            if (method === "GET") {
                // v3.0.35: same legacy alias as the backend — a stored
                // "calendar" row (pre-v3.0.35 popover) reads back as
                // "calendar_system" when the new key was never stored.
                const prefs = {...(db.preferences[me.id] || {})};
                if (prefs.calendar_system === undefined && ["jalali", "gregorian", "hijri"].includes(prefs.calendar)) {
                    prefs.calendar_system = prefs.calendar;
                }
                return {preferences: prefs};
            }
            if (method === "PUT") {
                // v3.0.35: same validation as the backend — the
                // calendar system is a plain string, jalali |
                // gregorian | hijri; anything else is a 400.
                if (body.key === "calendar_system" || body.key === "calendar") {
                    if (!["jalali", "gregorian", "hijri"].includes(body.value)) fail(400, "calendar_system must be jalali, gregorian or hijri");
                }
                // v3.0 per-admin themes: same validation as the backend —
                // unknown preset/mode or a non-hex custom colour is a 400.
                if (body.key === "theme") {
                    const v = body.value || {};
                    const presets = ["default", "ocean", "forest", "sunset", "graphite", "rose", "teal", "amber", "lime", "ruby", "midnight", "coral", "mint", "sky", "plum", "gold", "crimson", "azure", "lavender", "slate", "citrine", "cyan", "pink", "fuchsia", "iris", "tangerine", "olive", "berry", "navy", "wine", "jade", "aqua", "magenta", "brick", "bronze", "steel", "blush", "moss", "apricot", "cobalt", "custom"];
                    if (v.preset !== undefined && !presets.includes(v.preset)) fail(400, `unknown theme preset: ${v.preset}`);
                    if (v.mode !== undefined && !["light", "dark", "auto"].includes(v.mode)) fail(400, `unknown theme mode: ${v.mode}`);
                    if (v.custom !== undefined) {
                        if (!v.custom || typeof v.custom !== "object") fail(400, "theme.custom must be an object");
                        for (const [k, c] of Object.entries(v.custom)) {
                            if (!["accent", "accent2", "bg", "surface"].includes(k)) fail(400, `unknown theme.custom field: ${k}`);
                            if (typeof c !== "string" || !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(c)) fail(400, `theme.custom.${k} must be a hex colour`);
                        }
                    }
                }
                const prefs = db.preferences[me.id] || (db.preferences[me.id] = {});
                prefs[body.key] = body.value;
                // v3.0.35: writing the new key drops the legacy one,
                // like the backend — one source of truth.
                if (body.key === "calendar_system") delete prefs.calendar;
                save();
                return {preferences: prefs};
            }
        }
        if (method === "GET" && parts.length === 1) {
            return paginate(db.users.map((u) => ({...u})), query);
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(["admin"]);
            if (!body || !body.email) fail(400, "Email is required");
            if (!body.password || body.password.length < 8) fail(400, "Password must be at least 8 characters");
            if (!ROLES.includes(body.role || "viewer")) fail(400, `Invalid role: ${body.role}`);
            if (db.users.some((u) => u.email === body.email)) fail(400, "User already exists");
            const roleRow = body.role_id != null
                ? (db.roles || []).find((r) => r.id === Number(body.role_id))
                : (db.roles || []).find((r) => r.slug === (body.role || "viewer"));
            const created = {
                id: db.nextUserId++,
                email: body.email,
                role: roleRow ? roleRow.slug : (body.role || "viewer"),
                role_id: roleRow ? roleRow.id : null,
                display_name: body.display_name || null,
                avatar_url: null,
                phone: body.phone || null,
                totp_enabled: false,
                last_login_at: null,
                is_active: true,
                created_at: new Date().toISOString(),
            };
            db.users.push(created);
            logAudit("user.create", "user", created.id, {email: created.email, role: created.role});
            // v3.0.7: same context the backend sends for user_created.
            notifyEvent("user_created", "User created", `User ${created.email} (${created.role}) was created.`, "info", "/admin/users", {user_email: created.email, role: created.role});
            save();
            return {...created};
        }
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            const id = Number(parts[1]);
            const user = db.users.find((u) => u.id === id);
            if (!user) fail(404, "User not found");
            if (method === "PUT") {
                requireRole(["admin"]);
                if (body && body.role && !ROLES.includes(body.role)) fail(400, `Invalid role: ${body.role}`);
                if (body && body.role_id != null) {
                    const roleRow = (db.roles || []).find((r) => r.id === Number(body.role_id));
                    if (!roleRow) fail(400, `Role id ${body.role_id} not found`);
                    body.role = roleRow.slug;
                    user.role_id = roleRow.id;
                } else if (body && body.role) {
                    const roleRow = (db.roles || []).find((r) => r.slug === body.role);
                    user.role_id = roleRow ? roleRow.id : null;
                }
                Object.assign(user, body || {});
                logAudit(body && body.role ? "user.role_change" : "user.update", "user", id, {email: user.email, role: user.role});
                save();
                return {...user};
            }
            if (method === "DELETE") {
                requireRole(["admin"]);
                const admins = db.users.filter((u) => u.role === "admin");
                if (user.role === "admin" && admins.length <= 1) fail(400, "Cannot delete the last admin");
                db.users = db.users.filter((u) => u.id !== id);
                logAudit("user.delete", "user", id, {email: user.email});
                save();
                return {message: "User deleted"};
            }
        }
    }

    // ---- Languages ----------------------------------------------------------
    if (parts[0] === "languages") {
        if (method === "GET" && parts.length === 1) {
            return db.languages.map((l) => ({code: l.code, name: l.name}));
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(ADMIN_MANAGER);
            if (!body || !body.code) fail(400, "Language code is required");
            if (db.languages.some((l) => l.code === body.code)) fail(400, "Language already exists");
            const created = {code: body.code, name: body.name || body.code, builtin: false, translations: (body.translations || {})};
            db.languages.push(created);
            save();
            return {...created};
        }
        if (parts.length === 2) {
            const code = decodeURIComponent(parts[1]);
            let lang = db.languages.find((l) => l.code === code);
            if (!lang && method === "PUT") {
                // PUT upserts: the Languages page creates a language this way.
                requireRole(ADMIN_MANAGER);
                lang = {code, name: (body && body.name) || code, builtin: false, translations: {}};
                db.languages.push(lang);
            }
            if (!lang) fail(404, "Language not found");
            if (method === "GET") return {code: lang.code, name: lang.name, translations: {...lang.translations}};
            if (method === "PUT") {
                requireRole(ADMIN_MANAGER);
                if (lang.builtin) fail(400, "Built-in languages cannot be edited");
                if (body && body.name) lang.name = body.name;
                if (body && body.translations) lang.translations = {...body.translations};
                save();
                return {code: lang.code, name: lang.name, translations: {...lang.translations}};
            }
            if (method === "DELETE") {
                requireRole(ADMIN_MANAGER);
                if (lang.builtin) fail(400, "Built-in languages cannot be deleted");
                db.languages = db.languages.filter((l) => l.code !== code);
                save();
                return {message: "Language deleted"};
            }
        }
    }

    // ---- Global search (v2.3) ---------------------------------------------
    if (method === "GET" && barePath === "/search") {
        const q = (query.get("q") || "").trim().toLowerCase();
        if (!q) return {products: [], users: []};
        const matches = (s) => (s || "").toLowerCase().includes(q);
        const products = db.products
            .filter((p) => matches(p.name) || matches(p.slug))
            .slice(0, 5)
            .map((p) => ({type: "product", id: p.id, title: p.name, subtitle: p.slug, link: "/admin/products"}));
        const users = (currentUser().role === "admin" || currentUser().role === "manager")
            ? db.users.filter((u) => matches(u.email)).slice(0, 5).map((u) => ({type: "user", id: u.id, title: u.email, subtitle: u.role, link: "/admin/users"}))
            : [];
        return {products, users};
    }

    // ---- Roles (v2.3) -------------------------------------------------------
    if (parts[0] === "roles") {
        if (method === "GET" && parts.length === 2 && parts[1] === "permissions") {
            // Same shape as the real backend (GET /roles/permissions returns
            // a bare array, response_model=list[str]): the Roles page reads
            // it with Array.isArray, and a wrapped {permissions: [...]}
            // object silently produced an empty checklist (v2.3.1 defect).
            return ["audit:delete", "audit:read", "blacklist:write", "cron:read", "customers:create", "customers:delete", "customers:read", "customers:update", "customers:verify", "dashboard:read", "database:read", "email:write", "firewall:read", "files:create", "files:delete", "files:download", "files:read", "files:update", "ftp:create", "ftp:delete", "ftp:logs", "ftp:read", "ftp:service", "ftp:update", "languages:write", "monitor:read", "network:read", "notifications:write", "products:files", "products:pricing", "products:write", "roles:write", "security:captcha", "security:license-locking", "security:twofa-model", "settings:write", "sms:read", "sms:write", "jibit:query", "jibit:read", "ssl:apply", "ssl:read", "ssl:settings", "system:check-expiring", "system:update", "system:update-check", "telegram:write", "terminal:use", "orders:read", "orders:create", "orders:update", "orders:delete", "invoices:read", "invoices:create", "invoices:update", "invoices:delete", "finance:read", "finance:write", "reports:read", "magazine:read", "magazine:write", "magazine:publish", "analytics:read", "analytics:settings", "tickets:read", "tickets:create", "tickets:reply", "tickets:update", "tickets:delete", "departments:read", "departments:write", "departments:delete", "users:write", "waf:read"];
        }
        if (method === "GET" && parts.length === 1) {
            requireRole(["admin"]);
            return [...(db.roles || [])];
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(["admin"]);
            if (!body || !body.name) fail(400, "Role name is required");
            const slug = body.slug || body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
            if ((db.roles || []).some((r) => r.slug === slug)) fail(400, "Role slug already exists");
            const created = {
                id: db.nextRoleId++,
                name: body.name,
                slug,
                description: body.description || null,
                permissions: (body.permissions || []).filter((p) => typeof p === "string"),
                is_builtin: false,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            db.roles.push(created);
            logAudit("role.create", "role", created.id, {name: created.name});
            save();
            return {...created};
        }
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            requireRole(["admin"]);
            const id = Number(parts[1]);
            const role = (db.roles || []).find((r) => r.id === id);
            if (!role) fail(404, "Role not found");
            if (method === "GET") return {...role};
            if (method === "PUT") {
                if (role.is_builtin && body && body.slug && body.slug !== role.slug) fail(400, "Built-in roles cannot be renamed");
                if (body && body.name) role.name = body.name;
                if (body && body.description !== undefined) role.description = body.description;
                if (body && body.permissions) role.permissions = body.permissions.filter((p) => typeof p === "string");
                role.updated_at = new Date().toISOString();
                logAudit("role.update", "role", id, {name: role.name});
                save();
                return {...role};
            }
            if (method === "DELETE") {
                if (role.is_builtin) fail(400, "Built-in roles cannot be deleted");
                if (db.users.some((u) => u.role_id === id)) fail(400, "Cannot delete role: users are assigned to it");
                db.roles = db.roles.filter((r) => r.id !== id);
                logAudit("role.delete", "role", id, {name: role.name});
                save();
                return {message: "Role deleted"};
            }
        }
    }

    // ---- Two-factor auth, demo mode (v2.3) ----------------------------------
    // v3.0.14: the setup/resend shapes branch on the 2FA channel, like
    // the backend — totp keeps the QR shape; email/sms return the
    // code_sent shape with a masked destination, and resend 400s for totp.
    const demoTwofaChannel = () => db.settings.twofa_channel || "totp";
    const maskDemoDestination = (channel, user) => {
        if (channel === "sms") {
            const phone = String((user && user.phone) || "");
            const digits = phone.replace(/\D/g, "");
            return digits.length >= 4 ? `+${digits.slice(0, 2)} *** *** ${digits.slice(-2)}` : "+98 *** *** 00";
        }
        const email = String((user && user.email) || "");
        const at = email.indexOf("@");
        if (at <= 0) return "****@****";
        return `${email[0]}***${email.slice(at)}`;
    };
    if (parts[0] === "auth" && parts[1] === "2fa") {
        const me = currentUser();
        if (method === "GET" && parts[2] === "status") {
            return {enabled: !!me.totp_enabled, backup_codes_remaining: me.totp_enabled ? 8 : 0, channel: demoTwofaChannel()};
        }
        if (method === "POST" && parts[2] === "setup") {
            if (me.totp_enabled) fail(400, "2FA is already enabled");
            const channel = demoTwofaChannel();
            if (channel === "email" || channel === "sms") {
                logAudit(`twofa.${channel}_sent`, "notification", null, {event: "twofa_code", channel, to: channel === "email" ? me.email : (me.phone || "")}, "system");
                save();
                return {channel, code_sent: true, destination: maskDemoDestination(channel, me), demo_code: DEMO_2FA_CODE};
            }
            return {
                secret: DEMO_2FA_SECRET,
                otpauth_url: `otpauth://totp/LicenseManagerPro:${me.email}?secret=${DEMO_2FA_SECRET}&issuer=LicenseManagerPro`,
                qr_data_url: "",
                // v3.0.6 (security, M7): the Profile page keys the demo
                // note off these flags instead of comparing the literal
                // secret, so the main bundle needs no demo literals.
                demo_secret: true,
                demo_code: DEMO_2FA_CODE,
            };
        }
        if (method === "POST" && parts[2] === "resend") {
            const channel = demoTwofaChannel();
            if (channel === "totp") fail(400, "Resend is only available for the email/SMS channel");
            logAudit(`twofa.${channel}_sent`, "notification", null, {event: "twofa_code", channel, to: channel === "email" ? me.email : (me.phone || "")}, "system");
            save();
            return {sent: true};
        }
        if (method === "POST" && parts[2] === "verify") {
            if (body && String(body.code).trim() === DEMO_2FA_CODE) {
                me.totp_enabled = true;
                logAudit("user.2fa_enable", "user", me.id, null);
                save();
                return {backup_codes: ["DEMO-BACKUP-1", "DEMO-BACKUP-2", "DEMO-BACKUP-3", "DEMO-BACKUP-4", "DEMO-BACKUP-5", "DEMO-BACKUP-6", "DEMO-BACKUP-7", "DEMO-BACKUP-8"]};
            }
            fail(400, "Invalid verification code");
        }
        if (method === "POST" && parts[2] === "disable") {
            if (!me.totp_enabled) fail(400, "2FA is not enabled");
            if (body && String(body.code).trim() !== DEMO_2FA_CODE) fail(400, "Invalid verification code");
            me.totp_enabled = false;
            logAudit("user.2fa_disable", "user", me.id, null);
            save();
            return {message: "Two-factor authentication disabled"};
        }
        // v3.0.16: regenerate backup codes — a fresh set, distinct
        // from the enable set, confirmed by the demo TOTP code only.
        if (method === "POST" && parts[2] === "regenerate") {
            if (!me.totp_enabled) fail(400, "2FA is not enabled");
            if (body && String(body.code).trim() !== DEMO_2FA_CODE) fail(400, "Invalid verification code");
            logAudit("user.2fa_backup_codes_regenerated", "user", me.id, null);
            save();
            return {backup_codes: ["DEMO-BACKUP-R1", "DEMO-BACKUP-R2", "DEMO-BACKUP-R3", "DEMO-BACKUP-R4", "DEMO-BACKUP-R5", "DEMO-BACKUP-R6", "DEMO-BACKUP-R7", "DEMO-BACKUP-R8"]};
        }
    }
    if (method === "POST" && barePath === "/auth/2fa/resend-login") {
        if (!body || body.temp_token !== "demo-temp-token") fail(401, "Invalid temporary token");
        const channel = demoTwofaChannel();
        if (channel === "totp") fail(400, "Resend is only available for the email/SMS channel");
        return {sent: true};
    }
    if (method === "POST" && barePath === "/auth/verify-2fa") {
        if (!body || body.temp_token !== "demo-temp-token") fail(401, "Invalid or expired 2FA session");
        const entered = String(body.code || "").trim().toUpperCase();
        if (entered === DEMO_2FA_CODE || /^DEMO-BACKUP-/.test(entered)) {
            return {access_token: "demo-token", token_type: "bearer"};
        }
        fail(401, "Invalid verification code");
    }

    // ---- License security (v2.3) --------------------------------------------
    if (parts[0] === "settings" && parts[1] === "license-security") {
        if (method === "GET" && parts.length === 2) {
            return {...(db.licenseSecurity || {})};
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            const next = {...(db.licenseSecurity || {}), ...(body || {})};
            if (next.strictness && !["strict", "lenient"].includes(next.strictness)) {
                fail(400, "strictness must be 'strict' or 'lenient'");
            }
            if (next.missing_lock_behavior && !["deny", "allow"].includes(next.missing_lock_behavior)) {
                fail(400, "missing_lock_behavior must be 'deny' or 'allow'");
            }
            db.licenseSecurity = next;
            logAudit("setting.update", "setting", "license_security", {value: next});
            save();
            return {...next};
        }
    }

    // ---- Settings -----------------------------------------------------------
    // v3.0: predefined settings only — PUT rejects unknown keys (404) and
    // system-managed keys (400); there is no DELETE endpoint any more.
    if (parts[0] === "settings" && parts[1] === "captcha-config") {
        if (method === "GET" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            return publicCaptchaConfig();
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            const patch = body || {};
            if (patch.type != null && !CAPTCHA_TYPES.includes(patch.type)) fail(400, "captcha type must be off, custom, recaptcha-v2 or recaptcha-v3");
            if (patch.model != null && !CAPTCHA_MODELS.includes(patch.model)) fail(400, "captcha model must be math, text or reverse");
            if (patch.v3_threshold != null && (Number.isNaN(Number(patch.v3_threshold)) || Number(patch.v3_threshold) < 0 || Number(patch.v3_threshold) > 1)) fail(400, "v3_threshold must be a number between 0 and 1");
            const cfg = captchaConfig();
            if (patch.type != null) cfg.type = patch.type;
            if (patch.model != null) cfg.model = patch.model;
            if (patch.site_key != null) cfg.site_key = String(patch.site_key).slice(0, 200);
            if (patch.secret_key != null) {
                if (patch.secret_key === "__CLEAR__") cfg.secret_key = "";
                else if (patch.secret_key !== "") cfg.secret_key = String(patch.secret_key).slice(0, 500);
            }
            if (patch.v3_threshold != null) cfg.v3_threshold = Math.min(1, Math.max(0, Number(patch.v3_threshold)));
            db.settings.captcha_config = JSON.stringify(cfg);
            logAudit("setting.update", "setting", "captcha_config", {value: publicCaptchaConfig()});
            save();
            return publicCaptchaConfig();
        }
    }
    // Specific config routes (sms/email/telegram/notification-channels,
    // handled below) must not be swallowed by this generic single-setting
    // block — it runs first in the file.
    // Addon feature switches (Settings -> Security tiles, main admin).
    if (parts[0] === "settings" && parts[1] === "features") {
        const featureState = () => ({
            ippanel: db.settings.feature_ippanel_enabled !== "off",
            jibit: db.settings.feature_jibit_enabled !== "off",
        });
        if (method === "GET" && parts.length === 2) return featureState();
        if (method === "PUT" && parts.length === 3) {
            if (currentUser().role !== "admin") {
                fail(403, "Only the main admin can change feature switches");
            }
            const name = decodeURIComponent(parts[2]);
            if (!["ippanel", "jibit"].includes(name)) fail(404, "Feature not found");
            if (!body || typeof body.enabled !== "boolean") fail(400, "enabled must be a boolean");
            db.settings[`feature_${name}_enabled`] = body.enabled ? "on" : "off";
            logAudit("feature.toggle", "feature", name, {enabled: body.enabled});
            save();
            return featureState();
        }
    }
    const CONFIG_ROUTES = ["sms-config", "email-config", "telegram-config", "notification-channels", "notification-texts", "notification-patterns", "features"];
    if (parts[0] === "settings" && !CONFIG_ROUTES.includes(parts[1])) {
        if (method === "GET" && parts.length === 1) {
            // v3.0.16: the raw OAuth secrets never leave the API (like
            // the JSON configs above) — only the boolean *_configured
            // flags, mirroring the backend list endpoint.
            const {captcha_config: _hidden, sms_config: _sms, email_config: _email, telegram_config: _tg, google_client_secret: _gsec, github_client_secret: _ghsec, jibit_config: _jibit, ...rest} = db.settings;
            return {...rest, google_client_secret_configured: Boolean(_gsec), github_client_secret_configured: Boolean(_ghsec)};
        }
        if (parts.length === 2) {
            const key = decodeURIComponent(parts[1]);
            if (key === "captcha_config" || key === "jibit_config") fail(404, "Setting not found");
            // v3.0.16: single-key GET of an OAuth secret 404s (like
            // captcha_config); PUT still works — it is an editable key.
            if (method === "GET" && (key === "google_client_secret" || key === "github_client_secret")) fail(404, "Setting not found");
            if (method === "GET") {
                if (!(key in db.settings)) fail(404, "Setting not found");
                return {key, value: db.settings[key]};
            }
            if (method === "PUT") {
                requireRole(ADMIN_MANAGER);
                // v3.0.4: the 2FA MODEL is a global policy set ONLY by the
                // main admin — a manager holds settings:write but gets 403.
                // v3.0.16: the brute-force limits are main-admin-only too.
                // The login SMS pattern/text is main-admin-only as well.
                if (["twofa_channel", "twofa_sms_pattern", "twofa_sms_pattern_var", "login_sms_pattern", "login_sms_pattern_var", "login_sms_text", "login_sms_code_length", "login_sms_code_ttl_seconds", "login_sms_resend_cooldown_seconds", "login_sms_max_resends", "login_sms_resend_block_seconds", "customer_sms_pattern", "customer_sms_pattern_var", "customer_sms_text", "bruteforce_max_attempts", "bruteforce_ban_minutes", "terminal_gate_mode", "terminal_blocked_commands", "session_duration_hours"].includes(key) && currentUser().role !== "admin") fail(403, "Only the main admin can change this setting");
                if (SYSTEM_MANAGED_SETTINGS.includes(key)) fail(400, `Setting '${key}' is managed by the system and cannot be edited`);
                if (!EDITABLE_SETTINGS.includes(key)) fail(404, "Setting not found");
                validateSettingValue(key, body && body.value !== undefined ? body.value : "");
                let value = String(body && body.value !== undefined ? body.value : "");
                if (key === "system_encoding") value = value.toLowerCase();
                db.settings[key] = value;
                logAudit("setting.update", "setting", key, {value: db.settings[key]});
                save();
                return {key, value: db.settings[key]};
            }
        }
    }

    // ---- SMS / Email / Telegram configs + notification channels (v3.0) ----
    if (parts[0] === "settings" && parts[1] === "sms-config") {
        if (method === "GET" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            return publicSmsConfig();
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            const patch = body || {};
            const cfg = smsConfig();
            if (patch.active_provider != null) {
                if (!["", ...SMS_PROVIDERS].includes(patch.active_provider)) fail(400, `Unknown SMS provider: ${patch.active_provider}`);
                cfg.active_provider = patch.active_provider;
            }
            for (const [name, fields] of Object.entries(patch.providers || {})) {
                if (!SMS_PROVIDERS.includes(name)) fail(400, `Unknown SMS provider: ${name}`);
                for (const [field, value] of Object.entries(fields || {})) {
                    // "configured" is a read-only computed flag the GET
                    // response adds; the UI echoes the whole provider object
                    // back on save, so ignore it here (as the real backend
                    // does with unknown read-only fields).
                    if (field === "configured") continue;
                    if (!SMS_PROVIDER_FIELDS[name].includes(field)) fail(400, `Unknown field ${field} for provider ${name}`);
                    if (value === "__CLEAR__") delete cfg.providers[name][field];
                    else if (value !== "" && value != null) cfg.providers[name][field] = String(value);
                }
            }
            db.settings.sms_config = JSON.stringify(cfg);
            logAudit("setting.update", "setting", "sms_config", {active_provider: cfg.active_provider});
            save();
            return publicSmsConfig();
        }
    }
    if (parts[0] === "settings" && parts[1] === "email-config") {
        if (method === "GET" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            return publicEmailConfig();
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            const patch = body || {};
            const cfg = emailConfig();
            if (patch.reset_templates) {
                delete cfg.templates;
                delete cfg.signature;
            }
            for (const key of ["smtp_host", "username", "from_address", "from_name", "signature"]) {
                if (patch[key] != null) cfg[key] = String(patch[key]);
            }
            if (patch.smtp_port != null) {
                const port = Number(patch.smtp_port);
                if (!Number.isInteger(port) || port < 1 || port > 65535) fail(400, "smtp_port must be 1-65535");
                cfg.smtp_port = port;
            }
            if (patch.encryption != null) {
                if (!["none", "tls", "ssl"].includes(patch.encryption)) fail(400, "encryption must be none, tls or ssl");
                cfg.encryption = patch.encryption;
            }
            if (patch.password != null) {
                if (patch.password === "__CLEAR__") cfg.password = "";
                else if (patch.password !== "") cfg.password = String(patch.password);
            }
            if (patch.templates != null) {
                const stored = cfg.templates || {};
                for (const [name, tpl] of Object.entries(patch.templates)) {
                    if (!(name in DEFAULT_TEMPLATES)) fail(400, `Unknown template: ${name}`);
                    stored[name] = {subject: String(tpl.subject || ""), body: String(tpl.body || "")};
                }
                cfg.templates = stored;
            }
            db.settings.email_config = JSON.stringify(cfg);
            logAudit("setting.update", "setting", "email_config", {});
            save();
            return publicEmailConfig();
        }
        // Test-send (demo: clearly mocked — no real email is ever sent.
        // sent is true only when an SMTP host is configured, mirroring
        // the /sms/test demo mock; the demo seeds no SMTP host, so the
        // honest first answer is sent:false + not_configured until the
        // admin saves one. The audit row matches the real endpoint's
        // notify.email_sent/failed entry, event "email_test").
        if (method === "POST" && parts.length === 3 && parts[2] === "test") {
            requireRole(["admin"]);
            const to = String((body && body.to) || "").trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) fail(400, "Invalid email address");
            const cfg = emailConfig();
            const sent = Boolean((cfg.smtp_host || "").trim());
            logAudit(`notify.email_${sent ? "sent" : "failed"}`, "notification", null, {event: "email_test", channel: "email", to}, "system");
            save();
            return {sent, demo: true, error: sent ? null : "not_configured"};
        }
    }
    if (parts[0] === "settings" && parts[1] === "telegram-config") {
        if (method === "GET" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            return publicTelegramConfig();
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            const patch = body || {};
            const cfg = telegramConfig();
            if (patch.bot_token != null) {
                if (patch.bot_token === "__CLEAR__") cfg.bot_token = "";
                else if (patch.bot_token !== "") cfg.bot_token = String(patch.bot_token);
            }
            if (patch.bot_username != null) {
                cfg.bot_username = String(patch.bot_username).replace(/^@/, "").slice(0, 200);
            }
            if (patch.chat_ids != null) {
                let ids = patch.chat_ids;
                if (typeof ids === "string") ids = ids.split(",").map((s) => s.trim()).filter(Boolean);
                if (!Array.isArray(ids)) fail(400, "chat_ids must be a list of chat IDs");
                cfg.chat_ids = ids.map(String);
            }
            db.settings.telegram_config = JSON.stringify(cfg);
            logAudit("setting.update", "setting", "telegram_config", {chat_ids: cfg.chat_ids});
            save();
            return publicTelegramConfig();
        }
        if (method === "POST" && parts.length === 3 && parts[2] === "test") {
            requireRole(ADMIN_MANAGER);
            const cfg = telegramConfig();
            // Demo: no real Telegram call — "sent" when a token + chats exist.
            const sent = Boolean(cfg.bot_token) && cfg.chat_ids.length > 0;
            logAudit(`notify.telegram_${sent ? "sent" : "failed"}`, "notification", null, {event: "telegram_test", channel: "telegram", to: ""}, "system");
            save();
            return {sent};
        }
    }
    if (parts[0] === "settings" && parts[1] === "notification-channels") {
        if (method === "GET" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            return notificationChannels();
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(["admin"]); // admin-only: managers can read, not change
            const patch = body || {};
            for (const event of Object.keys(patch)) {
                if (!NOTIFY_EVENTS.includes(event)) fail(400, `Unknown notification event: ${event}`);
                for (const channel of Object.keys(patch[event] || {})) {
                    if (!NOTIFY_CHANNELS.includes(channel)) fail(400, `Unknown channel: ${channel}`);
                }
            }
            db.settings.notification_channels = JSON.stringify(patch);
            logAudit("setting.update", "setting", "notification_channels", {});
            save();
            return notificationChannels();
        }
    }

    if (parts[0] === "settings" && parts[1] === "notification-texts") {
        if (method === "GET" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            return notificationTexts();
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(["admin"]); // admin-only: managers can read, not change
            const patch = body || {};
            for (const event of Object.keys(patch)) {
                if (!NOTIFY_EVENTS.includes(event)) fail(400, `Unknown notification event: ${event}`);
                const texts = patch[event] || {};
                if (typeof texts !== "object" || texts === null || Array.isArray(texts)) fail(400, `Texts for ${event} must be an object`);
                for (const channel of Object.keys(texts)) {
                    if (!NOTIFY_TEXT_CHANNELS.includes(channel)) fail(400, `Unknown channel: ${channel}`);
                    if (typeof texts[channel] !== "string") fail(400, `Text for ${event}/${channel} must be a string`);
                    if (texts[channel].length > MAX_NOTIFY_TEXT_LENGTH) fail(400, `Text for ${event}/${channel} exceeds ${MAX_NOTIFY_TEXT_LENGTH} characters`);
                }
            }
            db.settings.notification_texts = JSON.stringify(patch);
            logAudit("setting.update", "setting", "notification_texts", {});
            save();
            return notificationTexts();
        }
    }

    if (parts[0] === "settings" && parts[1] === "notification-patterns") {
        if (method === "GET" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            return ippanelPatterns();
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(["admin"]); // admin-only: managers can read, not change
            const patch = body || {};
            for (const event of Object.keys(patch)) {
                if (!NOTIFY_EVENTS.includes(event)) fail(400, `Unknown notification event: ${event}`);
                if (typeof patch[event] !== "string") fail(400, `Pattern code for ${event} must be a string`);
                if (patch[event].length > MAX_PATTERN_CODE_LENGTH) fail(400, `Pattern code for ${event} exceeds ${MAX_PATTERN_CODE_LENGTH} characters`);
            }
            const cleaned = {};
            for (const event of Object.keys(patch)) cleaned[event] = patch[event].trim();
            db.settings.sms_ippanel_patterns = JSON.stringify(cleaned);
            logAudit("setting.update", "setting", "sms_ippanel_patterns", {});
            save();
            return ippanelPatterns();
        }
    }

    // ---- Audit logs ---------------------------------------------------------
    if (parts[0] === "audit-logs" && method === "GET" && parts.length === 1) {
        // A scoped stream is governed by the page's view key, not by
        // the legacy admin/manager gate of the unscoped history page.
        const scope = query.get("scope");
        if (scope) {
            if (!["firewall", "network", "database", "terminal", "ftp", "ssl", "jibit", "files"].includes(scope)) fail(400, `Unknown scope: ${scope}`);
            requirePermission(scope === "terminal" ? "terminal:use" : `${scope}:read`);
            requirePermission("audit:read");
        } else {
            requireRole(ADMIN_MANAGER);
        }
        // M8 remainder (v3.0.38): mirror the backend — a viewer-role
        // caller who reaches this endpoint gets key fields nulled and
        // free text redacted in the details (the gate above 403s the
        // builtin viewer today; this is the stripping itself).
        const list = filterAuditLogs(query).map((l) => ({...l, details: redactLicenseKeysFromDetails(l.details)}));
        return paginate(list, query);
    }
    // Scoped summary (audit-logs round): the same filters as the list
    // (minus pagination), aggregated per admin / action / day.
    if (parts[0] === "audit-logs" && method === "GET" && parts.length === 2 && parts[1] === "summary") {
        const scope = query.get("scope");
        if (!scope || !["firewall", "network", "database", "terminal", "ftp", "ssl", "jibit", "files"].includes(scope)) fail(400, "summary requires scope=firewall|network|database|terminal|ftp|ssl|jibit|files");
        requirePermission(scope === "terminal" ? "terminal:use" : `${scope}:read`);
        requirePermission("audit:read");
        const list = filterAuditLogs(query);
        const byKey = (keyFn, outKey) => {
            const counts = new Map();
            list.forEach((l) => { const k = keyFn(l); counts.set(k, (counts.get(k) || 0) + 1); });
            return [...counts.entries()]
                .map(([k, count]) => ({[outKey]: k, count}))
                .sort((a, b) => b.count - a.count || String(a[outKey]).localeCompare(String(b[outKey])));
        };
        return {
            total: list.length,
            by_admin: byKey((l) => l.actor_email || "", "actor"),
            by_action: byKey((l) => l.action || "", "action"),
            by_day: byKey((l) => (l.created_at || "").slice(0, 10), "date").sort((a, b) => String(b.date).localeCompare(String(a.date))),
        };
    }
    // v3.0: single delete + clear-all. Both require "audit:delete"
    // (the admin role holds "*" so its behaviour is unchanged); a
    // ?scope= narrows the delete to that page's rows only.
    if (parts[0] === "audit-logs" && method === "DELETE" && parts.length === 2) {
        requirePermission("audit:delete");
        const scope = query.get("scope");
        const id = Number(parts[1]);
        const target = (db.audit_logs || []).find((l) => l.id === id);
        if (!target) fail(404, `Audit log ${id} not found`);
        if (scope && !(target.action || "").startsWith(`${scope}.`)) fail(404, `Audit log ${id} not found in scope ${scope}`);
        db.audit_logs = (db.audit_logs || []).filter((l) => l.id !== id);
        save();
        return {message: `Activity history entry ${id} deleted successfully`};
    }
    if (parts[0] === "audit-logs" && method === "DELETE" && parts.length === 1) {
        requirePermission("audit:delete");
        const scope = query.get("scope");
        if (scope) {
            const scoped = (db.audit_logs || []).filter((l) => (l.action || "").startsWith(`${scope}.`));
            db.audit_logs = (db.audit_logs || []).filter((l) => !(l.action || "").startsWith(`${scope}.`));
            save();
            return {message: `Deleted ${scoped.length} activity history entr${scoped.length === 1 ? "y" : "ies"}`, deleted: scoped.length};
        }
        const count = (db.audit_logs || []).length;
        db.audit_logs = [];
        save();
        return {message: `Deleted ${count} activity history entr${count === 1 ? "y" : "ies"}`, deleted: count};
    }

    // ---- System -------------------------------------------------------------
    if (method === "GET" && barePath === "/system/maintenance") {
        return {enabled: db.settings.maintenance_mode === "on", message: db.settings.maintenance_message || ""};
    }
    // v3.0: service status (demo — simulated from configuration: a service
    // with credentials configured shows connected; the demo has no live
    // network, so nothing is really probed).
    if (method === "GET" && barePath === "/system/service-status") {
        requireRole(["admin"]);
        const emailCfg = emailConfig();
        const smsCfg = smsConfig();
        const tgCfg = telegramConfig();
        const services = [
            {key: "database", label: "Database", status: "connected", detail: "Query answered (demo)"},
            {key: "email", label: "Email (SMTP)", status: emailCfg.smtp_host ? "connected" : "not_configured", detail: emailCfg.smtp_host ? `Connected to ${emailCfg.smtp_host} (demo)` : "No SMTP host configured"},
            {key: "sms", label: `SMS (${smsCfg.active_provider || "none"})`, status: smsCfg.active_provider ? "connected" : "not_configured", detail: smsCfg.active_provider ? `${smsCfg.active_provider} reachable (demo)` : "No SMS provider active"},
            {key: "telegram", label: "Telegram bot", status: tgCfg.bot_token ? "connected" : "not_configured", detail: tgCfg.bot_token ? "Bot OK (demo)" : "No bot token configured"},
            {key: "github", label: "GitHub (updates)", status: "connected", detail: "GitHub reachable (demo)"},
        ];
        return {services, checked_at: new Date().toISOString()};
    }
    // v3.0: IPPanel SMS balance + test-send (demo: clearly mocked — the
    // balance is a fixed demo number, marked demo:true; no real SMS is
    // ever sent from the demo). Both the bare path and the /api-prefixed
    // path are accepted: Dashboard calls /sms/balance, Settings calls
    // /api/sms/test.
    if (method === "GET" && barePath === "/sms/balance") {
        requireRole(["admin"]);
        const cfg = smsConfig();
        const ip = cfg.providers.ippanel || {};
        const base = {provider: "ippanel", configured: Boolean((ip.api_key || "").trim()), active: cfg.active_provider === "ippanel", available: false, credit: null, unit: "rial", checked_at: null, cached: false, error: null, demo: true};
        if (!base.configured) return {...base, error: "not_configured"};
        return {...base, available: true, credit: 1250000, checked_at: new Date().toISOString()};
    }
    if (method === "POST" && barePath === "/sms/test") {
        requireRole(["admin"]);
        const cfg = smsConfig();
        const sent = Boolean(cfg.active_provider);
        // v3.0.7: an event exercises exactly what that event would send
        // — the pattern path (with sample params) when IPPanel is active
        // and a code is set, else the editable SMS text for the event.
        let mode = "webservice";
        let patternCode = "";
        const event = (body && body.event) || null;
        if (event !== null && !NOTIFY_EVENTS.includes(event)) fail(400, `Unknown notification event: ${event}`);
        if (event !== null) {
            const code = ippanelPatterns()[event] || "";
            if (cfg.active_provider === "ippanel" && code) {
                mode = "pattern";
                patternCode = code;
            }
        }
        const details = {event: "sms_test", channel: "sms", to: (body && body.to) || "", mode};
        if (mode === "pattern") details.pattern_code = patternCode;
        if (event !== null) details.test_event = event;
        logAudit(`notify.sms_${sent ? "sent" : "failed"}`, "notification", null, details, "system");
        save();
        return {sent, provider: cfg.active_provider || "", mode, event};
    }
    // v3.0: sending stats — per-day, per-channel sent/failed counts
    // aggregated from the demo audit-log channel stream.
    if (method === "GET" && barePath === "/system/sending-stats") {
        requireRole(["admin"]);
        const days = Math.min(90, Math.max(1, Number(query.get("days")) || 14));
        const dates = [];
        const today = new Date();
        for (let i = days - 1; i >= 0; i--) {
            const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
            dates.push(d.toISOString().slice(0, 10));
        }
        const channels = ["email", "sms", "telegram"];
        const series = {};
        for (const ch of [...channels, "total"]) {
            series[ch] = dates.map((date) => ({date, sent: 0, failed: 0}));
        }
        const index = Object.fromEntries(dates.map((d, i) => [d, i]));
        for (const row of db.audit_logs || []) {
            const match = String(row.action || "").match(/^(?:notify|twofa)\.(\w+)_(sent|failed)$/);
            if (!match) continue;
            const [, channel, outcome] = match;
            if (!channels.includes(channel)) continue;
            const day = String(row.created_at || "").slice(0, 10);
            if (!(day in index)) continue;
            series[channel][index[day]][outcome] += 1;
            series.total[index[day]][outcome] += 1;
        }
        return {days, dates, series};
    }
    // ---- Custom calendar events (v3.0.23) ---------------------------
    // Mirrors the real backend contract exactly:
    // GET /calendar-events?from=YYYY-MM-DD&to=YYYY-MM-DD ->
    //   [{id, date, title, description}]
    // POST /calendar-events {date, title, description?} -> 201 event
    // PUT /calendar-events/{id} -> 200 event
    // DELETE /calendar-events/{id} -> 204 (the mock returns {} here;
    // the live 204 is handled by api.js handleResponse).
    // Dates are Gregorian YYYY-MM-DD strings; the range filter is
    // inclusive. Events live in the demo DB (localStorage), so they
    // survive reloads. The frontend calls "/calendar-events"
    // (API_BASE_URL already carries "/api"), so barePath is
    // "/calendar-events" — the same path the real backend mounts
    // (v3.0.24 fix: the frontend used to call "/v1/calendar-events",
    // which matches no real route and 404s as "Not Found").
    const calendarEventShape = (ev) => ({id: ev.id, date: ev.date, title: ev.title, description: ev.description || null});
    if (method === "GET" && barePath === "/calendar-events") {
        if (!db.calendarEvents) db.calendarEvents = [];
        const from = query.get("from") || "0000-01-01";
        const to = query.get("to") || "9999-12-31";
        return db.calendarEvents
            .filter((ev) => ev.date >= from && ev.date <= to)
            .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
            .map(calendarEventShape);
    }
    if (method === "POST" && barePath === "/calendar-events") {
        if (!db.calendarEvents) { db.calendarEvents = []; db.nextCalendarEventId = 1; }
        if (!body || !/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ""))) fail(400, "date must be YYYY-MM-DD");
        if (!body.title || !String(body.title).trim()) fail(400, "title is required");
        const created = {
            id: db.nextCalendarEventId++,
            date: body.date,
            title: String(body.title).trim(),
            description: body.description ? String(body.description).trim() : null,
            created_at: new Date().toISOString(),
        };
        db.calendarEvents.push(created);
        save();
        return calendarEventShape(created);
    }
    if ((method === "PUT" || method === "DELETE") && parts[0] === "calendar-events" && parts[1]) {
        if (!db.calendarEvents) db.calendarEvents = [];
        const id = Number(parts[1]);
        const idx = db.calendarEvents.findIndex((ev) => ev.id === id);
        if (idx === -1) fail(404, "Calendar event not found");
        if (method === "DELETE") {
            db.calendarEvents.splice(idx, 1);
            save();
            return {};
        }
        if (body && body.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.date))) fail(400, "date must be YYYY-MM-DD");
        if (body && body.title !== undefined && !String(body.title).trim()) fail(400, "title is required");
        const ev = db.calendarEvents[idx];
        if (body && body.date !== undefined) ev.date = body.date;
        if (body && body.title !== undefined) ev.title = String(body.title).trim();
        if (body && body.description !== undefined) ev.description = body.description ? String(body.description).trim() : null;
        save();
        return calendarEventShape(ev);
    }
    if (method === "GET" && barePath === "/news") {
        // v3.0.6: seeded items mirror the repo-root news.json (same ids,
        // titles, bodies and dates). The Dashboard in demo mode tries the
        // live file from raw.githubusercontent.com first and falls back
        // to these when offline.
        return {items: NEWS_ITEMS};
    }
    if (method === "GET" && barePath === "/system/info") {
        // v3.0: version comes from code (APP_VERSION), never from settings.
        // v3.0.2: full stack. DEMO values only — the real stack versions
        // this project targets (Python 3.12, FastAPI 0.165.0, SQLAlchemy
        // 2.0.36, Pydantic 2.14.4, MySQL 8), shown as demo data, never
        // presented as a live measurement of the machine serving the demo.
        return {version: APP_VERSION, lastUpdated: db.settings.last_updated, panel_domain: db.settings.panel_domain || "",
            python_version: "3.12", fastapi_version: "0.165.0", sqlalchemy_version: "2.0.36", pydantic_version: "2.14.4",
            database_engine: "mysql", database_version: "8.0.36", os: "Linux x86_64"};
    }
    if (method === "GET" && barePath === "/system/check-updates") {
        return {updateAvailable: db.settings.latest_version !== APP_VERSION, currentVersion: APP_VERSION, latestVersion: db.settings.latest_version};
    }
    if (method === "GET" && barePath === "/system/update-check") {
        // The demo has no newer release: it is always up to date.
        return {
            current_version: APP_VERSION,
            latest_version: db.settings.latest_version,
            update_available: db.settings.latest_version !== APP_VERSION,
            release_url: "https://github.com/rzatkv/LicenseManagerPro/releases/latest",
            release_notes: null,
            published_at: null,
            error: null,
        };
    }
    if (method === "POST" && barePath === "/system/update") {
        requireRole(ADMIN_MANAGER);
        // Demo staging: no tarball is really downloaded; report the staged
        // state so the About page flow can be exercised.
        db.settings.app_version = db.settings.latest_version;
        db.settings.last_updated = new Date().toISOString().slice(0, 10);
        save();
        return {staged: true, version: db.settings.app_version, next_step: "bash scripts/update.sh"};
    }
    // Self-update job (v3.0.14): the demo simulates the background job —
    // each status poll advances one stage, so the About popup's progress
    // bar can be exercised end to end. The demo never really applies
    // anything: the job finishes as done with the manual command.
    if (method === "POST" && barePath === "/system/update/start") {
        requireRole(ADMIN_MANAGER);
        if (demoUpdateJob && UPDATE_RUNNING_STAGES.includes(demoUpdateJob.status)) {
            return {...demoUpdateJob};
        }
        demoUpdateJob = {
            status: "downloading",
            progress: 5,
            version: db.settings.latest_version || APP_VERSION,
            message: null,
            error: null,
            auto_applied: false,
            next_step: null,
        };
        return {...demoUpdateJob};
    }
    if (method === "GET" && barePath === "/system/update-status") {
        requireRole(ADMIN_MANAGER);
        if (!demoUpdateJob) {
            return {status: "idle", progress: 0, version: null, message: null, error: null, auto_applied: false, next_step: null};
        }
        const next = {
            downloading: {status: "verifying", progress: 70},
            verifying: {status: "staging", progress: 80},
            staging: {status: "done", progress: 100, auto_applied: false, next_step: "bash scripts/update.sh"},
        }[demoUpdateJob.status];
        if (next) demoUpdateJob = {...demoUpdateJob, ...next};
        return {...demoUpdateJob};
    }
    // ---- Brute-force bans (v3.0.16, mirrors the backend) ------------
    // The demo never bans anyone, so the list is always empty and an
    // unban 404s — the Settings UI still renders against these.
    if (method === "GET" && barePath === "/system/banned-ips") {
        requireRole(["admin"]);
        return {banned: []};
    }
    if (method === "DELETE" && parts[0] === "system" && parts[1] === "banned-ips" && parts.length === 3) {
        requireRole(["admin"]);
        fail(404, "IP is not banned");
    }
    if (method === "POST" && barePath === "/system/check-expiring") {
        requireRole(ADMIN_MANAGER);
        const days = Number(query.get("days")) || 7;
        const horizon = new Date();
        horizon.setDate(horizon.getDate() + days);
        const now = new Date();
        let expiring = 0;
        let expired = 0;
        for (const lic of db.licenses) {
            if (!lic.expires_at) continue;
            const exp = new Date(lic.expires_at);
            if (exp < now) expired += 1;
            else if (exp <= horizon && lic.status === "active") expiring += 1;
        }
        return {expiring_notified: expiring, expired_notified: expired};
    }

    // ---- IPPanel (v3.0.14) ----------------------------------------------
    // Demo mock of /api/ippanel/* — the live Edge API is down, so the
    // demo is the only way the IPPanel area is exercised. The demo does
    // NOT enforce the stored API key: the area works end to end out of
    // the box. The live backend returns 400 "IPPanel is not configured"
    // when no key is stored, and the page surfaces that detail verbatim.
    // In demo mode file uploads arrive as JSON (file_names / rows) —
    // api.js cannot send FormData through the mock; the live page sends
    // real multipart FormData instead.
    if (parts[0] === "ippanel") {
        // Feature switch: the addon console refuses while off
        // (internal /sms/* sending is deliberately not gated).
        if (db.settings.feature_ippanel_enabled === "off") {
            fail(403, "آی‌پی‌پنل غیرفعال است. مدیر اصلی می‌تواند آن را از تنظیمات ← امنیت فعال کند.",
                 {code: "feature_disabled", feature: "ippanel",
                  message: "آی‌پی‌پنل غیرفعال است. مدیر اصلی می‌تواند آن را از تنظیمات ← امنیت فعال کند."});
        }
        const ipState = () => {
            if (!db.ippanel) db.ippanel = seed().ippanel;
            return db.ippanel;
        };
        const ipPage = (list, page, perPage) => {
            const p = Math.max(1, Number(page) || 1);
            const n = Math.min(100, Math.max(1, Number(perPage) || 10));
            return {items: list.slice((p - 1) * n, p * n), total: list.length, page: p, per_page: n};
        };
        const ipNumbersCount = (phonebookId) => ipState().contacts.filter((c) => c.phonebook_id === phonebookId).length;
        const rest = parts.slice(1);

        // Send (one route, sending_type dispatches the 13 variants).
        if (method === "POST" && barePath === "/ippanel/send") {
            const st = ipState();
            if (!body || !body.sending_type) fail(400, "sending_type is required");
            const recipients = Array.isArray(body.recipients) ? body.recipients
                : (body.params && Array.isArray(body.params.recipients) ? body.params.recipients : []);
            const id = st.nextOutboxId++;
            const bulkId = `demo-bulk-${id}`;
            const row = {id, bulk_id: bulkId, from_number: body.from_number || null, message: body.message || "", code: body.code || null, sending_type: body.sending_type, recipients, status: "sent", created_at: new Date().toISOString()};
            st.outbox.unshift(row);
            save();
            return {message_outbox_ids: [id], bulk_id: bulkId, sent_count: Math.max(recipients.length, 1)};
        }
        if (method === "POST" && barePath === "/ippanel/send/upload") {
            const st = ipState();
            if (!body || !body.sending_type) fail(400, "sending_type is required");
            if (!["peer_to_peer_file", "keyword", "file"].includes(body.sending_type)) fail(400, `Multipart send not supported for '${body.sending_type}'`);
            const id = st.nextOutboxId++;
            const bulkId = `demo-bulk-${id}`;
            st.outbox.unshift({id, bulk_id: bulkId, from_number: body.from_number || null, message: body.message || "", sending_type: body.sending_type, recipients: [], files: body.file_names || [], status: "sent", created_at: new Date().toISOString()});
            save();
            return {message_outbox_ids: [id], bulk_id: bulkId, files: body.file_names || []};
        }
        if (method === "POST" && barePath === "/ippanel/send/via-url") {
            if (!body || !body.sender || !body.message || !body.to) fail(400, "sender, message and to are required");
            if (!body.apikey && !(body.username && body.password)) fail(400, "Provide apikey or username+password");
            const st = ipState();
            const id = st.nextOutboxId++;
            const bulkId = `demo-bulk-${id}`;
            st.outbox.unshift({id, bulk_id: bulkId, from_number: body.sender, message: body.message, sending_type: "via-url", recipients: [body.to], status: "sent", created_at: new Date().toISOString()});
            save();
            return {message_outbox_ids: [id], bulk_id: bulkId};
        }
        if (method === "POST" && barePath === "/ippanel/send/cancel") {
            const st = ipState();
            const row = st.outbox.find((r) => r.id === Number(body && body.message_outbox_id));
            if (!row) fail(404, "Scheduled message not found");
            row.status = "cancelled";
            save();
            return {cancelled: true, message_outbox_id: row.id};
        }
        if (method === "POST" && barePath === "/ippanel/send/calculate-price") {
            if (!body || !body.number || !body.message) fail(400, "number and message are required");
            const parts = Math.max(1, Math.ceil(String(body.message).length / 70));
            return {number: body.number, parts, mci_price: parts * 120, other_price: parts * 150, currency: "rial"};
        }

        // Patterns — Edge shape (docs/pattern/*): reads return
        // pattern_* fields; writes accept the short names
        // (title/description/is_share/message/website + variable as
        // [{name, type}]). The mock normalizes both ways, like the
        // real backend + Edge do. A created or edited pattern comes
        // back pending — Edge re-reviews it (update-pattern.md).
        const patternVars = (variable) => {
            const arr = Array.isArray(variable) ? variable : String(variable || "").split(/[\n,]+/).map((v) => v.trim()).filter(Boolean);
            return arr.map((v) => (typeof v === "string" ? {name: v, type: "string", len: 20} : {name: v.name, type: v.type || "string", len: v.len ?? 20})).filter((v) => v.name);
        };
        const findPattern = (st, code) => st.patterns.find((p) => p.pattern_code === code || p.code === code);
        if (method === "POST" && barePath === "/ippanel/patterns") {
            const st = ipState();
            if (!body || !body.description || !body.message) fail(400, "description and message are required");
            const now = new Date().toISOString();
            const pattern = {id: `demo-pat-${st.nextPatternSeq}`, pattern_code: `demo-${st.nextPatternSeq++}`, title: body.title || null, username: "demo", user_id: "1", pattern_description: body.description, pattern_message: body.message, pattern_is_share: !!body.is_share, pattern_status: "pending", pattern_status_fa: "در انتظار تایید", pattern_status_id: null, variable: patternVars(body.variable), delimiter: "%", website: body.website || null, admin_comment: null, reject_text: "", type: "sms", pattern_type: "normal", readonly: false, updated_at: now, time: Math.floor(Date.now() / 1000)};
            st.patterns.unshift(pattern);
            save();
            return pattern;
        }
        if (method === "GET" && barePath === "/ippanel/patterns") {
            let list = [...ipState().patterns];
            const codeFilter = query.get("code") || query.get("pattern_code");
            if (codeFilter) list = list.filter((p) => (p.pattern_code || p.code) === codeFilter);
            if (query.get("title")) list = list.filter((p) => (p.title || "").includes(query.get("title")));
            const shareFilter = query.get("is_share") != null ? query.get("is_share") : query.get("pattern_is_share");
            if (shareFilter != null) list = list.filter((p) => String(p.pattern_is_share ?? p.is_share) === shareFilter);
            const stateFilter = query.get("state") || query.get("pattern_status");
            if (stateFilter) list = list.filter((p) => (p.pattern_status || p.state) === stateFilter);
            const typeFilter = query.get("type") || query.get("pattern_type");
            if (typeFilter) list = list.filter((p) => (p.pattern_type || p.type) === typeFilter);
            return ipPage(list, query.get("page"), query.get("per_page"));
        }
        if (rest[0] === "patterns" && rest[1]) {
            const st = ipState();
            const code = decodeURIComponent(rest[1]);
            const row = findPattern(st, code);
            if (method === "GET") {
                if (!row) fail(404, "Pattern not found");
                return row;
            }
            if (method === "PUT") {
                if (!row) fail(404, "Pattern not found");
                const b = body || {};
                if (b.title !== undefined) row.title = b.title;
                if (b.description !== undefined || b.pattern_description !== undefined) row.pattern_description = b.description ?? b.pattern_description;
                if (b.message !== undefined || b.pattern_message !== undefined) row.pattern_message = b.message ?? b.pattern_message;
                if (b.is_share !== undefined || b.pattern_is_share !== undefined) row.pattern_is_share = !!(b.is_share ?? b.pattern_is_share);
                if (b.website !== undefined) row.website = b.website;
                if (b.variable !== undefined) row.variable = patternVars(b.variable);
                row.pattern_status = "pending";
                row.pattern_status_fa = "در انتظار تایید";
                row.pattern_status_id = null;
                row.updated_at = new Date().toISOString();
                row.time = Math.floor(Date.now() / 1000);
                save();
                return row;
            }
            if (method === "DELETE") {
                if (!row) fail(404, "Pattern not found");
                st.patterns = st.patterns.filter((p) => p !== row);
                save();
                return {deleted: true, code: row.pattern_code || row.code};
            }
        }

        // Inbox.
        if (method === "POST" && barePath === "/ippanel/inbox") {
            let list = [...ipState().inbox];
            if (body && body.from_id != null) list = list.filter((m) => m.id > Number(body.from_id));
            return ipPage(list, body && body.page, body && body.per_page);
        }

        // Numbers.
        if (method === "POST" && barePath === "/ippanel/numbers/assign") {
            const st = ipState();
            const row = st.numbers.find((n) => (body.number_id != null && n.id === Number(body.number_id)) || (body.number && n.number === body.number));
            if (!row) fail(404, "Number not found");
            // Edge's list endpoint returns no `send` and no assignee
            // field, so the mock must not store them on the row either —
            // after an assign the re-fetched list still carries no
            // send/assignee. `gets` IS a list field, so it updates.
            if (body.gets != null) row.gets = body.gets ? 1 : 0;
            save();
            return {assigned: true, number: row.number};
        }
        if (method === "POST" && barePath === "/ippanel/numbers/unassign") {
            const st = ipState();
            const row = st.numbers.find((n) => (body.number_id != null && n.id === Number(body.number_id)) || (body.number && n.number === body.number));
            if (!row) fail(404, "Number not found");
            return {unassigned: true, number: row.number};
        }
        if (method === "GET" && barePath === "/ippanel/numbers") {
            return ipPage([...ipState().numbers], query.get("page"), query.get("per_page"));
        }

        // Reports.
        if (method === "POST" && barePath === "/ippanel/reports/outbox") {
            let list = [...ipState().outbox];
            const filters = (body && body.filters) || {};
            if (filters.status) list = list.filter((r) => r.status === filters.status);
            if (filters.from_number) list = list.filter((r) => r.from_number === filters.from_number);
            if (filters.bulk_id) list = list.filter((r) => r.bulk_id === filters.bulk_id);
            return ipPage(list, body && body.page, body && body.limit);
        }
        if (method === "GET" && barePath === "/ippanel/reports/outbox/by-id") {
            const row = ipState().outbox.find((r) => r.id === Number(query.get("messages_outbox_id")));
            if (!row) fail(404, "Outbox message not found");
            return row;
        }
        if (method === "GET" && barePath === "/ippanel/reports/bulk-stats") {
            const row = ipState().outbox.find((r) => r.bulk_id === query.get("bulk_id"));
            if (!row) fail(404, "Bulk not found");
            const total = Math.max((row.recipients || []).length, 1);
            const delivered = row.status === "delivered" ? total : 0;
            return {bulk_id: row.bulk_id, total, sent: total - delivered, delivered, failed: 0, pending: 0};
        }
        if (method === "GET" && barePath === "/ippanel/reports/recipients") {
            const row = ipState().outbox.find((r) => r.bulk_id === query.get("bulk_id"));
            const list = row ? (row.recipients || []).map((number, i) => ({id: i + 1, bulk_id: row.bulk_id, number, status: row.status === "delivered" ? "delivered" : "sent"})) : [];
            return ipPage(list, query.get("page"), query.get("per_page"));
        }

        // Users.
        if (method === "GET" && barePath === "/ippanel/users/parents-tree") {
            const user = ipState().users.find((u) => u.id === Number(query.get("user_id")));
            if (!user) fail(404, "User not found");
            return {user_id: user.id, parents: [{id: 0, user_name: "root", name_family: "Root Admin"}]};
        }
        if (method === "GET" && barePath === "/ippanel/users") {
            return ipPage([...ipState().users], query.get("page"), query.get("per_page"));
        }
        if (method === "POST" && barePath === "/ippanel/users") {
            const st = ipState();
            for (const f of ["user_name", "password", "national_code", "mobile_number", "birth_date", "acl_id"]) {
                if (body == null || body[f] == null || body[f] === "") fail(400, `${f} is required`);
            }
            const user = {id: st.nextUserId++, status: "active", created_at: new Date().toISOString(), ...(body || {})};
            delete user.password;
            st.users.unshift(user);
            save();
            return user;
        }
        if (method === "POST" && barePath === "/ippanel/users/check-exist") {
            if (!body || !body.user_name) fail(400, "user_name is required");
            return {exists: ipState().users.some((u) => u.user_name === body.user_name), user_name: body.user_name};
        }
        if (method === "PUT" && barePath === "/ippanel/users") {
            const st = ipState();
            const user = st.users.find((u) => u.id === Number(body && body.user_id));
            if (!user) fail(404, "User not found");
            const {user_id: _id, password: _pw, ...fields} = body || {};
            Object.assign(user, fields);
            save();
            return user;
        }
        if (method === "GET" && barePath === "/ippanel/users/show") {
            const user = ipState().users.find((u) => u.id === Number(query.get("user_id")));
            if (!user) fail(404, "User not found");
            return user;
        }
        if (method === "GET" && barePath === "/ippanel/users/documents") {
            return [...ipState().documents];
        }
        if (method === "POST" && barePath === "/ippanel/users/documents/upload") {
            if (!body || body.document_id == null) fail(400, "document_id is required");
            const st = ipState();
            const row = st.documents.find((d) => d.id === Number(body.document_id));
            if (!row) fail(404, "Document not found");
            // Edge marks the type submitted (awaiting review); the
            // mock never receives file bytes, so no file URL is
            // invented — the popup shows the pending status + no file.
            row.user_document = {status: "pending", files: []};
            save();
            return {uploaded: true, document_id: Number(body.document_id), files: body.file_names || []};
        }
        if (method === "POST" && barePath === "/ippanel/users/documents/remove") {
            const st = ipState();
            if (!body || body.document_id == null) fail(400, "document_id is required");
            const row = st.documents.find((d) => d.id === Number(body.document_id));
            if (!row) fail(404, "Document not found");
            // Edge remove deletes the SUBMITTED document, not the
            // document type — the row stays, user_document goes null.
            row.user_document = null;
            save();
            return {removed: true, document_id: Number(body.document_id)};
        }

        // Packages.
        if (method === "GET" && barePath === "/ippanel/packages") {
            return ipPage([...ipState().packages], query.get("page"), query.get("per_page"));
        }

        // Phonebook — numbers/export + numbers/{id} must be checked
        // before the generic /phonebooks/{id} branches below.
        if (method === "POST" && barePath === "/ippanel/phonebooks/numbers/add-list") {
            const st = ipState();
            const list = (body && body.list) || [];
            if (!Array.isArray(list) || list.length === 0) fail(400, "list must be a non-empty array");
            for (const entry of list) {
                st.contacts.push({id: st.nextContactId++, phonebook_id: Number(entry.phonebook_id), number: entry.number, pre: entry.pre || "", name: entry.name || "", email: entry.email || "", options: entry.options || {}, created_at: new Date().toISOString()});
            }
            save();
            return {added: list.length};
        }
        if (method === "POST" && barePath === "/ippanel/phonebooks/numbers/delete-list") {
            const st = ipState();
            const ids = new Set(((body && body.listNumbers) || []).map(Number));
            const before = st.contacts.length;
            st.contacts = st.contacts.filter((c) => !ids.has(c.id));
            save();
            return {deleted: before - st.contacts.length};
        }
        if (method === "GET" && barePath === "/ippanel/phonebooks/numbers/export") {
            let list = [...ipState().contacts];
            if (query.get("number")) list = list.filter((c) => c.number.includes(query.get("number")));
            if (query.get("phonebook_id")) list = list.filter((c) => c.phonebook_id === Number(query.get("phonebook_id")));
            if (query.get("phonebook_title")) {
                const book = ipState().phonebooks.find((b) => b.title === query.get("phonebook_title"));
                list = book ? list.filter((c) => c.phonebook_id === book.id) : [];
            }
            return ipPage(list, query.get("page"), query.get("per_page"));
        }
        if (method === "GET" && rest[0] === "phonebooks" && rest[1] === "numbers" && rest[2] != null) {
            const st = ipState();
            const contact = st.contacts.find((c) => c.id === Number(rest[2]));
            if (!contact) fail(404, "Contact not found");
            return contact;
        }
        if (method === "GET" && barePath === "/ippanel/phonebooks/numbers") {
            let list = [...ipState().contacts];
            if (query.get("number")) list = list.filter((c) => c.number.includes(query.get("number")));
            if (query.get("phonebook_id")) list = list.filter((c) => c.phonebook_id === Number(query.get("phonebook_id")));
            if (query.get("phonebook_title")) {
                const book = ipState().phonebooks.find((b) => b.title === query.get("phonebook_title"));
                list = book ? list.filter((c) => c.phonebook_id === book.id) : [];
            }
            return ipPage(list, query.get("page"), query.get("per_page"));
        }
        if (method === "PUT" && rest[0] === "phonebooks" && rest[1] === "numbers" && rest[2] != null) {
            const st = ipState();
            const contact = st.contacts.find((c) => c.id === Number(rest[2]));
            if (!contact) fail(404, "Contact not found");
            Object.assign(contact, body || {});
            save();
            return contact;
        }
        if (method === "GET" && barePath === "/ippanel/phonebooks") {
            const list = ipState().phonebooks.map((b) => ({...b, numbers_count: ipNumbersCount(b.id)}));
            let filtered = list;
            if (query.get("title")) filtered = filtered.filter((b) => b.title.includes(query.get("title")));
            if (query.get("id")) filtered = filtered.filter((b) => b.id === Number(query.get("id")));
            return ipPage(filtered, query.get("page"), query.get("per_page"));
        }
        if (method === "POST" && barePath === "/ippanel/phonebooks") {
            const st = ipState();
            if (!body || !body.title) fail(400, "title is required");
            const book = {id: st.nextPhonebookId++, title: body.title, options: body.options || null, created_at: new Date().toISOString()};
            st.phonebooks.unshift(book);
            save();
            return {...book, numbers_count: 0};
        }
        if (method === "POST" && barePath === "/ippanel/phonebooks/delete-list") {
            const st = ipState();
            const ids = new Set(((body && body.listPhonebooks) || []).map(Number));
            const before = st.phonebooks.length;
            st.phonebooks = st.phonebooks.filter((b) => !ids.has(b.id));
            st.contacts = st.contacts.filter((c) => !ids.has(c.phonebook_id));
            save();
            return {deleted: before - st.phonebooks.length};
        }
        if (method === "PUT" && rest[0] === "phonebooks" && rest[1] != null && rest[1] !== "numbers" && rest[1] !== "options") {
            const st = ipState();
            const book = st.phonebooks.find((b) => b.id === Number(rest[1]));
            if (!book) fail(404, "Phonebook not found");
            if (body && body.title !== undefined) book.title = body.title;
            if (body && body.options !== undefined) book.options = body.options;
            save();
            return {...book, numbers_count: ipNumbersCount(book.id)};
        }
        if (method === "POST" && rest[0] === "phonebooks" && rest[1] != null && rest[2] === "import") {
            const st = ipState();
            const book = st.phonebooks.find((b) => b.id === Number(rest[1]));
            if (!book) fail(404, "Phonebook not found");
            const rows = (body && body.rows) || [];
            let added = 0;
            for (const row of rows) {
                st.contacts.push({id: st.nextContactId++, phonebook_id: book.id, number: row.number, pre: row.pre || "", name: row.name || "", email: row.email || "", options: {}, created_at: new Date().toISOString()});
                added += 1;
            }
            if (added === 0) {
                for (const sample of [{number: "+989121111111", name: "Demo Import 1"}, {number: "+989122222222", name: "Demo Import 2"}]) {
                    st.contacts.push({id: st.nextContactId++, phonebook_id: book.id, number: sample.number, pre: "98", name: sample.name, email: "", options: {}, created_at: new Date().toISOString()});
                    added += 1;
                }
            }
            save();
            return {imported: added, phonebook_id: book.id, files: (body && body.file_names) || []};
        }
        if (method === "GET" && rest[0] === "phonebooks" && rest[1] != null && rest[2] === "import" && rest[3] === "sample") {
            return {headers: ["number", "name", "email"], sample_rows: [{number: "+989121234567", name: "Ali Rezaei", email: "ali.rezaei@example.com"}]};
        }
        if (method === "GET" && rest[0] === "phonebooks" && rest[1] != null && rest[2] === "export") {
            const list = ipState().contacts.filter((c) => c.phonebook_id === Number(rest[1]));
            return ipPage(list, query.get("page"), query.get("per_page"));
        }
        if (method === "POST" && barePath === "/ippanel/phonebooks/options") {
            const st = ipState();
            if (!body || !body.type || !body.title) fail(400, "type and title are required");
            const option = {id: st.nextOptionId++, type: body.type, title: body.title};
            st.options.unshift(option);
            save();
            return option;
        }
        if (method === "PUT" && rest[0] === "phonebooks" && rest[1] === "options" && rest[2] != null) {
            const st = ipState();
            const option = st.options.find((o) => o.id === Number(rest[2]));
            if (!option) fail(404, "Option not found");
            if (body && body.title !== undefined) option.title = body.title;
            save();
            return option;
        }
        if (method === "GET" && barePath === "/ippanel/phonebooks/options") {
            let list = [...ipState().options];
            if (query.get("type")) list = list.filter((o) => o.type === query.get("type"));
            if (query.get("title")) list = list.filter((o) => o.title.includes(query.get("title")));
            return ipPage(list, query.get("page"), query.get("per_page"));
        }
        if (method === "POST" && barePath === "/ippanel/phonebooks/options/delete-list") {
            const st = ipState();
            const ids = new Set(((body && body.listOptions) || []).map(Number));
            const before = st.options.length;
            st.options = st.options.filter((o) => !ids.has(o.id));
            save();
            return {deleted: before - st.options.length};
        }

        // Tickets.
        if (method === "POST" && barePath === "/ippanel/tickets") {
            const st = ipState();
            if (!body || !body.subject || body.category_id == null || !body.description) fail(400, "subject, category_id and description are required");
            const categoryMatch = (() => {
                const cid = Number(body.category_id);
                for (const c of DEMO_TICKET_CATEGORIES) {
                    if (c.id === cid) return {name: c.name, sub: null};
                    const sub = (c.sub_categories || []).find((s) => s.id === cid);
                    if (sub) return {name: sub.name, sub: {id: sub.id, title: sub.name}};
                }
                const faq = DEMO_TICKET_FAQ_CATEGORIES.find((f) => f.id === cid);
                if (faq) return {name: faq.name, sub: null};
                return {name: null, sub: null};
            })();
            const categoryName = categoryMatch.name;
            const now = new Date().toISOString();
            const ticket = {id: st.nextTicketId++, subject: body.subject, category_id: Number(body.category_id), category: categoryName ? {id: Number(body.category_id), name: categoryName} : null, sub_category_id: categoryMatch.sub ? categoryMatch.sub.id : null, sub_category: categoryMatch.sub, description: body.description, sms_notification: body.sms_notification || null, status: "open", state: {id: 2, name: "waiting"}, user_id: 200001, user: {user_id: 200001, uname: "rzatkv"}, created_at: now, updated_at: now, interactions: []};
            st.tickets.unshift(ticket);
            save();
            return ticket;
        }
        if (method === "GET" && barePath === "/ippanel/tickets") {
            return ipPage([...ipState().tickets], query.get("page"), query.get("per_page"));
        }
        if (method === "GET" && barePath === "/ippanel/tickets/categories") {
            // DEMO ONLY: the live two-level category tree (see
            // DEMO_TICKET_CATEGORIES) — top-level departments with
            // Reza's subjects as sub-categories — plus the FAQ
            // categories (see DEMO_TICKET_FAQ_CATEGORIES). Demo ids
            // are NOT the real IPPanel ids. Never copy these ids
            // into production code.
            return {categories: DEMO_TICKET_CATEGORIES,
                    faq_categories: DEMO_TICKET_FAQ_CATEGORIES};
        }
        if (method === "GET" && barePath === "/ippanel/tickets/show") {
            const ticket = ipState().tickets.find((tk) => String(tk.id) === String(query.get("ticket_id")));
            if (!ticket) fail(404, "Ticket not found");
            return ticket;
        }
        if (method === "POST" && barePath === "/ippanel/tickets/interaction") {
            const st = ipState();
            if (!body || body.ticket_id == null || !body.description) fail(400, "ticket_id and description are required");
            const ticket = st.tickets.find((tk) => tk.id === Number(body.ticket_id));
            if (!ticket) fail(404, "Ticket not found");
            // The reply is the account owner's own message: Edge marks it
            // with agent_id === the ticket's user_id.
            const now = new Date().toISOString();
            const interaction = {id: st.nextInteractionId++, agent_id: ticket.user_id || null, agent_username: (ticket.user && ticket.user.uname) || "demo", username: (ticket.user && ticket.user.uname) || "demo", author: "admin", description: body.description, created_at: now};
            ticket.interactions.push(interaction);
            ticket.updated_at = now;
            if (ticket.status === "open") { ticket.status = "answered"; ticket.state = {id: 3, name: "replied"}; }
            save();
            return ticket;
        }

    fail(404, `Demo API has no route ${method} ${path}`);
    }

    // ---- Firewall (2026-12-13) ------------------------------------------
    const fwState = () => {
        if (!db.firewall) db.firewall = seed().firewall;
        return db.firewall;
    };
    // Demo privilege toggle (2026-12-13, sudoers round): the demo can
    // show BOTH privilege states. Set localStorage
    // "lmp-demo-firewall-privileged" to "false" to preview the
    // unprivileged read-only warning (status.privileged === false, and
    // mutations answer 503 like the real API); any other value, or
    // unset, means privileged. Default is privileged.
    const demoFirewallPrivileged = () => {
        try {
            return localStorage.getItem("lmp-demo-firewall-privileged") !== "false";
        } catch (e) { return true; }
    };
    const requireFirewallPrivileged = () => {
        if (!demoFirewallPrivileged()) {
            fail(503, "Firewall commands are refused on this host (permission denied).");
        }
    };
    if (method === "GET" && barePath === "/firewall/status") {
        requireRole(["admin"]);
        const fw = fwState();
        const privileged = demoFirewallPrivileged();
        return {backend: fw.backend, backend_label: fw.backend_label, os_name: fw.os_name, enabled: fw.enabled, default_incoming: fw.default_incoming, default_outgoing: fw.default_outgoing, available_backends: fw.available_backends, privileged, message: privileged ? fw.message : "Backend ufw detected but the panel runs as an unprivileged user: firewall commands are refused (permission denied). Grant the privilege on the host (e.g. a sudoers drop-in for the panel user) to manage the firewall from here."};
    }
    if (method === "GET" && barePath === "/firewall/rules") {
        requireRole(["admin"]);
        return {rules: fwState().rules};
    }
    if (method === "POST" && barePath === "/firewall/rules") {
        requireRole(["admin"]);
        requireFirewallPrivileged();
        if (!body || !body.action || !body.direction) fail(400, "action and direction are required");
        const fw = fwState();
        const rule = {id: fw.nextRuleId++, action: body.action, direction: body.direction, protocol: body.protocol || "any", port: body.port == null || body.port === "" ? null : String(body.port), source: body.source || null, comment: body.comment || null, enabled: true};
        fw.rules.push(rule);
        save();
        return rule;
    }
    if ((method === "PUT" || method === "DELETE") && parts[0] === "firewall" && parts[1] === "rules" && parts[2]) {
        requireRole(["admin"]);
        requireFirewallPrivileged();
        const fw = fwState();
        const idx = fw.rules.findIndex((r) => String(r.id) === parts[2]);
        if (idx === -1) fail(404, "Rule not found");
        if (method === "DELETE") {
            const removed = fw.rules.splice(idx, 1)[0];
            save();
            return removed;
        }
        const cur = fw.rules[idx];
        // The backend has no per-rule on/off switch: a listed rule is
        // enforced, so enabled is always true here, like the real API.
        const next = {...cur, ...body, id: cur.id, port: body && body.port != null && body.port !== "" ? String(body.port) : (body && "port" in body ? null : cur.port), enabled: true};
        fw.rules[idx] = next;
        save();
        return next;
    }
    if (method === "POST" && (barePath === "/firewall/enable" || barePath === "/firewall/disable")) {
        requireRole(["admin"]);
        requireFirewallPrivileged();
        const fw = fwState();
        fw.enabled = barePath === "/firewall/enable";
        save();
        return {enabled: fw.enabled};
    }
    if (method === "PUT" && barePath === "/firewall/defaults") {
        requireRole(["admin"]);
        requireFirewallPrivileged();
        const fw = fwState();
        if (body && body.incoming) fw.default_incoming = body.incoming;
        if (body && body.outgoing) fw.default_outgoing = body.outgoing;
        save();
        return {incoming: fw.default_incoming, outgoing: fw.default_outgoing};
    }
    if (method === "GET" && barePath === "/firewall/presets") {
        requireRole(["admin"]);
        return {presets: fwState().presets};
    }

    // ---- Network (2026-12-13) -------------------------------------------
    const netState = () => {
        if (!db.network) db.network = seed().network;
        return db.network;
    };
    if (method === "GET" && barePath === "/network/interfaces") {
        requireRole(["admin"]);
        return {interfaces: netState().interfaces};
    }
    if (method === "GET" && barePath === "/network/routes") {
        requireRole(["admin"]);
        return {routes: netState().routes};
    }
    if (method === "POST" && parts[0] === "network" && parts[1] === "interfaces" && parts[3] === "addresses") {
        requireRole(["admin"]);
        const st = netState();
        const iface = st.interfaces.find((i) => i.name === decodeURIComponent(parts[2]));
        if (!iface) fail(404, "Interface not found");
        if (!body || !body.address || body.prefix == null) fail(400, "address and prefix are required");
        const list = String(body.address).includes(":") ? iface.ipv6 : iface.ipv4;
        if (!list.some((a) => a.address === body.address && Number(a.prefix) === Number(body.prefix))) {
            list.push({address: body.address, prefix: Number(body.prefix)});
        }
        save();
        return {address: body.address, prefix: Number(body.prefix)};
    }
    if (method === "DELETE" && parts[0] === "network" && parts[1] === "interfaces" && parts[3] === "addresses") {
        requireRole(["admin"]);
        const st = netState();
        const iface = st.interfaces.find((i) => i.name === decodeURIComponent(parts[2]));
        if (!iface) fail(404, "Interface not found");
        const address = query.get("address");
        const prefix = query.get("prefix");
        const drop = (list) => {
            const before = list.length;
            const kept = list.filter((a) => !(a.address === address && String(a.prefix) === String(prefix)));
            list.length = 0;
            list.push(...kept);
            return before - kept.length;
        };
        const removed = drop(iface.ipv4) + drop(iface.ipv6);
        if (!removed) fail(404, "Address not found");
        save();
        return {deleted: removed};
    }
    if (method === "POST" && parts[0] === "network" && parts[1] === "interfaces" && (parts[3] === "up" || parts[3] === "down")) {
        requireRole(["admin"]);
        const st = netState();
        const iface = st.interfaces.find((i) => i.name === decodeURIComponent(parts[2]));
        if (!iface) fail(404, "Interface not found");
        iface.state = parts[3];
        save();
        return iface;
    }
    if (method === "PUT" && parts[0] === "network" && parts[1] === "interfaces" && parts[3] === "mtu") {
        requireRole(["admin"]);
        const st = netState();
        const iface = st.interfaces.find((i) => i.name === decodeURIComponent(parts[2]));
        if (!iface) fail(404, "Interface not found");
        if (!body || body.mtu == null) fail(400, "mtu is required");
        iface.mtu = Number(body.mtu);
        save();
        return iface;
    }
    if (method === "POST" && barePath === "/network/routes") {
        requireRole(["admin"]);
        if (!body || !body.destination || !body.gateway) fail(400, "destination and gateway are required");
        const st = netState();
        const route = {destination: body.destination, gateway: body.gateway, interface: body.interface || null, metric: body.metric == null ? null : Number(body.metric)};
        st.routes.push(route);
        save();
        return route;
    }
    if (method === "DELETE" && barePath === "/network/routes") {
        requireRole(["admin"]);
        const st = netState();
        const before = st.routes.length;
        st.routes = st.routes.filter((r) => !(
            r.destination === query.get("destination")
            && String(r.gateway || "") === String(query.get("gateway") || "")
            && String(r.interface || "") === String(query.get("interface") || "")
        ));
        if (st.routes.length === before) fail(404, "Route not found");
        save();
        return {deleted: before - st.routes.length};
    }
    if (method === "PUT" && barePath === "/network/gateway") {
        requireRole(["admin"]);
        if (!body || !body.gateway) fail(400, "gateway is required");
        const st = netState();
        const target = body.interface
            ? st.interfaces.find((i) => i.name === body.interface)
            : st.interfaces.find((i) => i.state === "up" && i.name !== "lo") || st.interfaces[0];
        if (!target) fail(404, "Interface not found");
        target.gateway = body.gateway;
        save();
        return {gateway: body.gateway, interface: target.name};
    }

    // ---- Database (2026-12-13) ------------------------------------------
    // No /database/users routes: the backend has no users/privileges
    // endpoints yet, so the Database page ships without that section.
    const demoDbState = () => {
        if (!db.database) db.database = seed().database;
        return db.database;
    };
    const demoDbSize = (d) => d.tables.reduce((sum, t) => sum + t.rows.length * 512 + 4096, 0);
    const demoTableSize = (t) => t.rows.length * 512 + 4096;
    const findDemoDb = (name) => demoDbState().databases.find((d) => d.name === name);
    const findDemoTable = (d, name) => d && d.tables.find((t) => t.name === name);
    if (method === "GET" && barePath === "/database/databases") {
        requireRole(["admin"]);
        return {databases: demoDbState().databases.map((d) => ({name: d.name, tables: d.tables.length, size_bytes: demoDbSize(d)}))};
    }
    if (method === "POST" && barePath === "/database/databases") {
        requireRole(["admin"]);
        if (!body || !body.name) fail(400, "name is required");
        const st = demoDbState();
        if (st.databases.some((d) => d.name === body.name)) fail(400, "Database already exists");
        const created = {name: body.name, tables: []};
        st.databases.push(created);
        save();
        return {name: created.name, tables: 0, size_bytes: 0};
    }
    if (method === "DELETE" && parts[0] === "database" && parts[1] === "databases" && parts[2]) {
        requireRole(["admin"]);
        const st = demoDbState();
        const before = st.databases.length;
        st.databases = st.databases.filter((d) => d.name !== decodeURIComponent(parts[2]));
        if (st.databases.length === before) fail(404, "Database not found");
        save();
        return {deleted: 1};
    }
    if (method === "PUT" && parts[0] === "database" && parts[1] === "databases" && parts[3] === "rename") {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[2]));
        if (!d) fail(404, "Database not found");
        if (!body || !body.new_name) fail(400, "new_name is required");
        if (demoDbState().databases.some((x) => x.name === body.new_name)) fail(400, "Database already exists");
        d.name = body.new_name;
        save();
        return {name: d.name, tables: d.tables.length, size_bytes: demoDbSize(d)};
    }
    if (method === "GET" && parts[0] === "database" && parts[2] === "tables" && parts.length === 3) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        if (!d) fail(404, "Database not found");
        return {tables: d.tables.map((t) => ({name: t.name, rows: t.rows.length, size_bytes: demoTableSize(t), engine: t.engine, collation: t.collation}))};
    }
    if (method === "GET" && parts[0] === "database" && parts[2] === "tables" && parts[4] === "rows" && parts.length === 5) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        const page = Math.max(1, Number(query.get("page")) || 1);
        const perPage = Math.max(1, Number(query.get("per_page")) || 10);
        const sortCol = query.get("sort") || "";
        const dir = query.get("dir") === "desc" ? "desc" : "asc";
        const search = (query.get("search") || "").toLowerCase();
        let list = [...t.rows];
        if (search) list = list.filter((r) => Object.values(r).some((v) => v != null && String(v).toLowerCase().includes(search)));
        if (sortCol && t.columns.some((c) => c.name === sortCol)) {
            list.sort((a, b) => {
                const av = a[sortCol];
                const bv = b[sortCol];
                if (av == null && bv == null) return 0;
                if (av == null) return dir === "asc" ? -1 : 1;
                if (bv == null) return dir === "asc" ? 1 : -1;
                const cmp = String(av).localeCompare(String(bv), undefined, {numeric: true});
                return dir === "asc" ? cmp : -cmp;
            });
        }
        const total = list.length;
        return {columns: t.columns.map((c) => ({name: c.name, type: c.type})), rows: list.slice((page - 1) * perPage, page * perPage), total, page, per_page: perPage};
    }
    if (method === "GET" && parts[0] === "database" && parts[2] === "tables" && parts[4] === "structure" && parts.length === 5) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        return {columns: t.columns, indexes: t.indexes, primary_key: t.columns.filter((c) => c.key === "PRI").map((c) => c.name)};
    }
    if (method === "POST" && parts[0] === "database" && parts[2] === "tables" && parts[4] === "rows" && parts.length === 5) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        const values = (body && body.values) || {};
        const row = {};
        t.columns.forEach((c) => { row[c.name] = values[c.name] !== undefined ? values[c.name] : null; });
        t.columns.filter((c) => c.key === "PRI" && /auto_increment/.test(c.extra || "")).forEach((c) => {
            row[c.name] = t.rows.reduce((m, r) => Math.max(m, Number(r[c.name]) || 0), 0) + 1;
        });
        t.rows.push(row);
        save();
        return row;
    }
    if (method === "PUT" && parts[0] === "database" && parts[2] === "tables" && parts[4] === "rows" && parts.length === 5) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        const pk = (body && body.pk) || {};
        const idx = t.rows.findIndex((r) => Object.keys(pk).every((k) => String(r[k]) === String(pk[k])));
        if (idx === -1) fail(404, "Row not found");
        t.rows[idx] = {...t.rows[idx], ...((body && body.values) || {})};
        save();
        return t.rows[idx];
    }
    if (method === "DELETE" && parts[0] === "database" && parts[2] === "tables" && parts[4] === "rows" && parts.length === 5) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        const pk = (body && body.pk) || {};
        const before = t.rows.length;
        t.rows = t.rows.filter((r) => !Object.keys(pk).every((k) => String(r[k]) === String(pk[k])));
        if (t.rows.length === before) fail(404, "Row not found");
        save();
        return {deleted: before - t.rows.length};
    }
    if (method === "POST" && parts[0] === "database" && parts[2] === "tables" && parts[4] === "columns" && parts.length === 5) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        if (!body || !body.name || !body.type) fail(400, "name and type are required");
        if (t.columns.some((c) => c.name === body.name)) fail(400, "Column already exists");
        const col = {name: body.name, type: body.type, nullable: body.nullable !== false, key: "", default: body.default != null ? body.default : null, extra: body.extra || ""};
        t.columns.push(col);
        t.rows.forEach((r) => { r[col.name] = col.default; });
        save();
        return col;
    }
    if ((method === "PUT" || method === "DELETE") && parts[0] === "database" && parts[2] === "tables" && parts[4] === "columns" && parts[5]) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        const idx = t.columns.findIndex((c) => c.name === decodeURIComponent(parts[5]));
        if (idx === -1) fail(404, "Column not found");
        if (method === "DELETE") {
            const removed = t.columns.splice(idx, 1)[0];
            t.rows.forEach((r) => { delete r[removed.name]; });
            save();
            return removed;
        }
        const old = t.columns[idx];
        const next = {name: (body && body.name) || old.name, type: (body && body.type) || old.type, nullable: body && body.nullable !== undefined ? body.nullable : old.nullable, key: old.key, default: body && body.default !== undefined ? body.default : old.default, extra: body && body.extra !== undefined ? body.extra : old.extra};
        if (next.name !== old.name) t.rows.forEach((r) => { r[next.name] = r[old.name]; delete r[old.name]; });
        t.columns[idx] = next;
        save();
        return next;
    }
    if (method === "POST" && parts[0] === "database" && parts[2] === "tables" && parts[4] === "indexes" && parts.length === 5) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        const cols = (body && body.columns) || [];
        if (!Array.isArray(cols) || cols.length === 0) fail(400, "columns are required");
        const name = (body && body.name) || cols.join("_");
        if (t.indexes.some((ix) => ix.name === name)) fail(400, "Index already exists");
        const ix = {name, columns: cols, unique: !!(body && body.unique)};
        t.indexes.push(ix);
        save();
        return ix;
    }
    if (method === "DELETE" && parts[0] === "database" && parts[2] === "tables" && parts[4] === "indexes" && parts[5]) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        const t = findDemoTable(d, decodeURIComponent(parts[3]));
        if (!t) fail(404, "Table not found");
        const before = t.indexes.length;
        t.indexes = t.indexes.filter((ix) => ix.name !== decodeURIComponent(parts[5]));
        if (t.indexes.length === before) fail(404, "Index not found");
        save();
        return {deleted: 1};
    }
    if (method === "POST" && barePath === "/database/sql") {
        requireRole(["admin"]);
        if (!body || !body.sql) fail(400, "sql is required");
        const sql = String(body.sql).trim();
        const d = body.database ? findDemoDb(body.database) : demoDbState().databases[0];
        const fromMatch = sql.match(/from\s+`?([A-Za-z0-9_]+)`?/i);
        const table = fromMatch ? findDemoTable(d, fromMatch[1]) : null;
        if (/^\s*select\b/i.test(sql)) {
            if (!table) return {columns: [{name: "result", type: "int"}], rows: [{result: 1}], affected_rows: null, truncated: false};
            let list = [...table.rows];
            // Tiny WHERE support for one `col = 'value'` / `col LIKE '%value%'` condition.
            const whereMatch = sql.match(/where\s+([A-Za-z0-9_]+)\s*(=|like)\s*'([^']*)'/i);
            if (whereMatch) {
                const [, col, op, val] = whereMatch;
                list = list.filter((r) => {
                    const v = r[col] == null ? "" : String(r[col]);
                    return op.toLowerCase() === "like" ? v.toLowerCase().includes(val.toLowerCase()) : v === val;
                });
            }
            const limitMatch = sql.match(/limit\s+(\d+)/i);
            const limit = limitMatch ? Number(limitMatch[1]) : 100;
            return {columns: table.columns.map((c) => ({name: c.name, type: c.type})), rows: list.slice(0, limit), affected_rows: null, truncated: list.length > limit};
        }
        if (!body.confirm && /^\s*(insert|update|delete|drop|create|alter|truncate)\b/i.test(sql)) {
            fail(400, "This statement changes data — send confirm: true to run it");
        }
        return {columns: [], rows: [], affected_rows: 1, truncated: false};
    }
    if (method === "POST" && barePath === "/database/import") {
        requireRole(["admin"]);
        if (!body || !body.database || !body.sql) fail(400, "database and sql are required");
        const d = findDemoDb(body.database);
        if (!d) fail(404, "Database not found");
        if (!body.confirm) fail(400, "Send confirm: true to import");
        const statements = String(body.sql).split(";").map((s) => s.trim()).filter(Boolean);
        const created = [];
        for (const st of statements) {
            const m = st.match(/create\s+table\s+(?:if\s+not\s+exists\s+)?`?([A-Za-z0-9_]+)`?\s*\(/i);
            if (m && !d.tables.some((t) => t.name === m[1])) {
                d.tables.push({name: m[1], engine: "InnoDB", collation: "utf8mb4_unicode_ci", columns: [{name: "id", type: "int(11)", nullable: false, key: "PRI", default: null, extra: "auto_increment"}], indexes: [{name: "PRIMARY", columns: ["id"], unique: true}], rows: []});
                created.push(m[1]);
            }
        }
        save();
        return {imported: true, statements: statements.length, tables_created: created};
    }
    if (method === "GET" && parts[0] === "database" && parts[2] === "export" && parts.length === 3) {
        requireRole(["admin"]);
        const d = findDemoDb(decodeURIComponent(parts[1]));
        if (!d) fail(404, "Database not found");
        const lines = [`-- Demo export of ${d.name}`, ""];
        d.tables.forEach((t) => {
            lines.push(`CREATE TABLE \`${t.name}\` (`);
            lines.push(t.columns.map((c) => `  \`${c.name}\` ${c.type}${c.nullable ? "" : " NOT NULL"}${c.default != null ? ` DEFAULT '${c.default}'` : ""}${c.extra ? ` ${c.extra}` : ""}`).join(",\n"));
            lines.push(");", "");
            t.rows.forEach((r) => {
                const vals = t.columns.map((c) => {
                    const v = r[c.name];
                    return v == null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`;
                });
                lines.push(`INSERT INTO \`${t.name}\` (\`${t.columns.map((c) => c.name).join("`, `")}\`) VALUES (${vals.join(", ")});`);
            });
            lines.push("");
        });
        return {filename: `${d.name}.sql`, sql: lines.join("\n")};
    }

    if (method === "GET" && barePath === "/database/users") {
        requireRole(["admin"]);
        return {users: demoDbState().users || []};
    }
    if (method === "POST" && barePath === "/database/users") {
        requireRole(["admin"]);
        if (!body || !body.user || !body.password) fail(400, "user and password are required");
        const st = demoDbState();
        if (!st.users) st.users = [];
        const host = body.host || "%";
        if (st.users.some((u) => u.user === body.user && u.host === host)) fail(400, "User already exists");
        const created = {user: body.user, host};
        st.users.push(created);
        save();
        return created;
    }
    if (method === "DELETE" && barePath === "/database/users") {
        requireRole(["admin"]);
        const st = demoDbState();
        const user = query.get("user");
        const host = query.get("host") || "%";
        const before = (st.users || []).length;
        st.users = (st.users || []).filter((u) => !(u.user === user && u.host === host));
        if (st.users.length === before) fail(404, "User not found");
        save();
        return null;
    }

    // ---- Web terminal (terminal round) --------------------------------
    // Demo only: config + verify mirror the live contract; the shell
    // itself is a local mock in views/Terminal.js (no real commands).
    // Gate password = the demo account password (demo1234 for the
    // admin, rotated by change-password); gate TOTP = the demo 2FA
    // code 123456 — the same conventions as demo login.
    if (method === "GET" && barePath === "/terminal/config") {
        requirePermission("terminal:use");
        return {gate_mode: db.settings.terminal_gate_mode === "totp" ? "totp" : "password"};
    }
    if (method === "POST" && barePath === "/terminal/verify") {
        requirePermission("terminal:use");
        const gateMode = db.settings.terminal_gate_mode === "totp" ? "totp" : "password";
        if (gateMode === "totp") {
            if (!body || !body.code) fail(400, "code is required");
            if (String(body.code).trim() !== DEMO_2FA_CODE) {
                logAudit("terminal.gate.verify", "terminal", null, {gate_mode: gateMode, reason: "invalid_code"});
                save();
                fail(401, "Invalid verification code");
            }
        } else {
            if (!body || !body.password) fail(400, "password is required");
            if (body.password !== demoPasswordOf(currentUser().id)) {
                logAudit("terminal.gate.verify", "terminal", null, {gate_mode: gateMode, reason: "invalid_password"});
                save();
                fail(401, "Incorrect password");
            }
        }
        logAudit("terminal.gate.verify", "terminal", null, {gate_mode: gateMode});
        // The live session.open row is written when the WebSocket
        // connects; the demo shell starts right after verify, so the
        // mock writes it here to keep the log tab realistic.
        logAudit("terminal.session.open", "terminal", null, {gate_mode: gateMode});
        save();
        return {ticket: `demo-ticket-${Date.now()}`, expires_in: 60};
    }

    // ---- System Monitor (monitor round) -------------------------------
    // The series is generated deterministically (daily sine wave +
    // seeded noise, 1-minute resolution) instead of stored: the same
    // timestamp always yields the same sample, so status.latest and
    // history agree and reloads keep a stable chart. Only the toggle,
    // retention and cleared_at/disabled_at persist in db.monitor.
    // Clearing empties the series (samples resume from cleared_at,
    // like the live collector); disabling freezes it at disabled_at.
    if (parts[0] === "monitor") {
        const MONITOR_INTERFACES = ["eth0", "eth1"];
        const monitorState = () => {
            if (!db.monitor) db.monitor = {enabled: true, retention_days: 30, cleared_at: 0, disabled_at: 0};
            return db.monitor;
        };
        const round2 = (v) => Math.round(v * 100) / 100;
        const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
        const monitorPoint = (ts) => {
            const noise = (seed) => {
                const x = Math.sin((ts / 60) * 12.9898 + seed * 78.233) * 43758.5453;
                return x - Math.floor(x);
            };
            // Daily rhythm: quiet at night, busy around midday.
            const dayFrac = (ts % 86400) / 86400;
            const wave = Math.sin(dayFrac * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5;
            const cpu = clamp(16 + 40 * wave + 12 * Math.sin(ts / 1800) + (noise(1) - 0.5) * 18, 2, 97);
            const diskSpike = noise(6) > 0.92 ? 2600 * noise(7) : 0;
            return {
                ts,
                load1: round2(Math.max(0.05, cpu / 36 + noise(4) * 0.6)),
                load5: round2(Math.max(0.05, cpu / 40 + noise(5) * 0.4)),
                load15: round2(Math.max(0.05, cpu / 44 + noise(8) * 0.3)),
                cpu_percent: round2(cpu),
                memory_percent: round2(clamp(52 + 11 * wave + 4 * Math.sin(ts / 7200) + (noise(2) - 0.5) * 3, 30, 92)),
                swap_percent: round2(clamp(5 + 6 * wave + (noise(3) - 0.5) * 2, 0, 40)),
                disk_read_kbps: round2(Math.max(0, 180 + 850 * wave * noise(9) + diskSpike)),
                disk_write_kbps: round2(Math.max(0, 120 + 620 * wave * noise(10) + diskSpike * 0.6)),
                disk_read_iops: round2(Math.max(0, 14 + 90 * wave * noise(11) + diskSpike / 28)),
                disk_write_iops: round2(Math.max(0, 10 + 70 * wave * noise(12) + diskSpike / 40)),
                network: {
                    eth0: {
                        up_kbps: round2(Math.max(0, 140 + 950 * wave * (0.35 + noise(13)))),
                        down_kbps: round2(Math.max(0, 380 + 2700 * wave * (0.35 + noise(14)))),
                    },
                    eth1: {
                        up_kbps: round2(Math.max(0, 24 + 180 * wave * noise(15))),
                        down_kbps: round2(Math.max(0, 60 + 420 * wave * noise(16))),
                    },
                },
            };
        };
        // The retained window: [earliest, end] unix seconds.
        const monitorWindow = () => {
            const st = monitorState();
            const now = Math.floor(Date.now() / 1000);
            const end = st.enabled ? now : (st.disabled_at || now);
            const earliest = Math.max(end - st.retention_days * 86400, st.cleared_at || 0);
            return {st, end, earliest};
        };
        const monitorStatus = () => {
            const {st, end, earliest} = monitorWindow();
            const sampleCount = Math.max(0, Math.floor((end - earliest) / 60));
            return {
                enabled: !!st.enabled,
                retention_days: st.retention_days,
                // ~180 bytes per stored sample (row + indexes).
                data_size_bytes: sampleCount * 180,
                sample_count: sampleCount,
                interfaces: [...MONITOR_INTERFACES],
                latest: sampleCount > 0 ? monitorPoint(Math.floor(end / 60) * 60) : null,
            };
        };

        if (method === "GET" && barePath === "/monitor/status") {
            requirePermission("monitor:read");
            return monitorStatus();
        }
        if (method === "PUT" && barePath === "/monitor/settings") {
            requireRole(["admin"]);
            const st = monitorState();
            if (body && body.enabled !== undefined) {
                if (typeof body.enabled !== "boolean") fail(400, "enabled must be a boolean");
                st.enabled = body.enabled;
                st.disabled_at = body.enabled ? 0 : Math.floor(Date.now() / 1000);
            }
            if (body && body.retention_days !== undefined) {
                const days = Number(body.retention_days);
                if (!Number.isInteger(days) || days < 1 || days > 3650) {
                    fail(400, "retention_days must be a positive whole number");
                }
                st.retention_days = days;
            }
            logAudit("monitor.settings.update", "monitor", null, {enabled: st.enabled, retention_days: st.retention_days});
            save();
            return monitorStatus();
        }
        if (method === "POST" && barePath === "/monitor/clear") {
            requireRole(["admin"]);
            const cleared = monitorStatus().sample_count;
            monitorState().cleared_at = Math.floor(Date.now() / 1000);
            logAudit("monitor.clear", "monitor", null, {cleared});
            save();
            return {cleared};
        }
        if (method === "GET" && barePath === "/monitor/history") {
            requirePermission("monitor:read");
            const from = Number(query.get("from"));
            const to = Number(query.get("to"));
            if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
                fail(400, "from and to (unix seconds, to > from) are required");
            }
            const {end, earliest} = monitorWindow();
            const start = Math.max(from, earliest);
            const stop = Math.min(to, end);
            const points = [];
            if (stop > start) {
                // 1-minute resolution, capped at ~7 days of points;
                // wider ranges step up so the payload stays bounded.
                const step = Math.max(60, Math.ceil((stop - start) / 10080 / 60) * 60);
                for (let ts = Math.ceil(start / step) * step; ts <= stop; ts += step) {
                    points.push(monitorPoint(ts));
                }
            }
            return {interfaces: [...MONITOR_INTERFACES], points};
        }
    }

    // ---- WAF (waf round) ------------------------------------------------
    // Settings/lists/region/traffic/custom persist in db.waf (CRUD is
    // stateful); blockade records and chart series are generated
    // deterministically per day (seeded PRNG), like the monitor
    // series, so reloads keep stable charts. Reads need waf:read,
    // mutations are main-admin only, mirroring the contract. Every
    // mutation answers with apply:{ok,error} and is audit-logged.
    if (parts[0] === "waf") {
        if (!db.waf) db.waf = seed().waf;
        const waf = db.waf;
        const WAF_LIST_KINDS = ["ip-whitelist", "ip-blacklist", "ua-whitelist", "ua-blacklist", "url-whitelist", "url-blacklist"];
        const wafApply = (action, details) => {
            waf.last_apply = {ok: true, at: Math.floor(Date.now() / 1000), error: null};
            logAudit(action, "waf", null, details || {});
            save();
            return {ok: true, error: null};
        };
        const wafRead = () => requirePermission("waf:read");
        const wafAdmin = () => requireRole(["admin"]);

        // Threat feeds (challenge): daily 08:00 auto-update + manual
        // "update now" (2026-12-15). updated_at stays epoch seconds,
        // last_attempt_at / next_update_at are ISO, mirroring the
        // backend contract; a manual update stamps feeds_updated_at
        // so the refreshed status shows the new attempt time.
        const wafNextFeedUpdate = () => {
            const next = new Date();
            next.setHours(8, 0, 0, 0);
            if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
            return next.toISOString();
        };
        const wafFeedStatus = () => {
            const now = Math.floor(Date.now() / 1000);
            const stamped = waf.feeds_updated_at || null;
            const feed = (name, entries, offsetSeconds) => {
                const updatedAt = stamped || now - offsetSeconds;
                return {
                    name, available: true, entries, updated_at: updatedAt,
                    last_attempt_at: new Date(updatedAt * 1000).toISOString(),
                    last_error: null,
                };
            };
            return [
                feed("firehol", 125430, 6 * 3600),
                feed("spamhaus", 1427, 26 * 3600),
                feed("tor", 1328, 3 * 3600),
                feed("ipsum", 152340, 50 * 3600),
            ];
        };

        // Deterministic PRNG (mulberry32) seeded per day.
        const rngFor = (seedValue) => {
            let a = seedValue >>> 0;
            return () => {
                a = (a + 0x6D2B79F5) >>> 0;
                let x = a;
                x = Math.imul(x ^ (x >>> 15), x | 1);
                x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
                return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
            };
        };
        const dayStart = (offsetDays) => {
            const d = new Date();
            d.setHours(0, 0, 0, 0);
            return Math.floor(d.getTime() / 1000) - offsetDays * 86400;
        };
        const WAF_COUNTRIES_POOL = ["US", "CN", "RU", "DE", "NL", "FR", "GB", "IN", "BR", "TR",
            "BG", "BE", "SE", "CH", "JP", "IT", "VN", "HK", "KR", "PL", "UA", "ES", "CA", "AU", "IR"];
        const WAF_REASONS = ["custom", "cc", "sqli", "cmdexec", "scanner", "ip_blacklist",
            "ua_blacklist", "url_blacklist", "region", "xss", "traversal", "keyword",
            "crawl", "fake_spider", "traffic"];
        const WAF_URLS = ["/", "/api/tags", "/xmlrpc.php", "/wp-login.php", "/.env",
            "/?XDEBUG_SESSION_START=phpstorm", "/cgi-bin/luci/;stok=/locale",
            "/api/auth/login", "/admin", "/phpmyadmin/", "/.git/config",
            "/api/licenses?search=%27%20OR%201=1", "/uploads/shell.php", "/favicon.ico"];
        const WAF_UAS = ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
            "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
            "sqlmap/1.8#stable (https://sqlmap.org)", "python-requests/2.32.3",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Firefox/133.0",
            "masscan/1.3", "curl/8.7.1", "Nmap Scripting Engine"];
        // Blockade records for one day (offset 0 = today), newest first.
        const wafRecordsForDay = (offsetDays) => {
            const start = dayStart(offsetDays);
            const now = Math.floor(Date.now() / 1000);
            const end = offsetDays === 0 ? now : start + 86400;
            if (end <= start) return [];
            const rand = rngFor(start / 86400);
            const count = 90 + Math.floor(rand() * 70);
            const records = [];
            for (let i = 0; i < count; i++) {
                const time = start + Math.floor(rand() * (end - start));
                if (time <= (waf.cleared_at || 0)) continue;
                const reason = WAF_REASONS[Math.floor(rand() * WAF_REASONS.length)];
                records.push({
                    time,
                    ip: `${11 + Math.floor(rand() * 210)}.${Math.floor(rand() * 256)}.${Math.floor(rand() * 256)}.${1 + Math.floor(rand() * 254)}`,
                    country_code: WAF_COUNTRIES_POOL[Math.floor(rand() * WAF_COUNTRIES_POOL.length)],
                    method: rand() < 0.78 ? "GET" : "POST",
                    url: WAF_URLS[Math.floor(rand() * WAF_URLS.length)],
                    status: [403, 444, 503, 404][Math.floor(rand() * 4)],
                    reason,
                    ua: WAF_UAS[Math.floor(rand() * WAF_UAS.length)],
                });
            }
            return records.sort((a, b) => b.time - a.time);
        };
        const wafRecordsRange = (days) => {
            const out = [];
            for (let d = 0; d < days; d++) out.push(...wafRecordsForDay(d));
            return out.sort((a, b) => b.time - a.time);
        };
        const wafDayOffset = (dateParam) => {
            if (!dateParam || dateParam === "today") return 0;
            if (dateParam === "yesterday") return 1;
            const parsed = Date.parse(`${dateParam}T00:00:00`);
            if (!Number.isFinite(parsed)) fail(400, "Invalid date");
            return Math.round((dayStart(0) - Math.floor(parsed / 1000)) / 86400);
        };
        const wafRequestsForDay = (offsetDays) => {
            const rand = rngFor(dayStart(offsetDays) / 86400 + 777);
            return 4200 + Math.floor(rand() * 2800);
        };

        if (method === "GET" && barePath === "/waf/status") {
            wafRead();
            const today = wafRecordsForDay(0);
            return {
                enabled: !!waf.settings.enabled,
                geoip_available: true,
                geoip_updated_at: Math.floor(Date.now() / 1000) - 3 * 86400,
                log_available: true,
                interceptions_total: wafRecordsRange(30).length + 18420,
                interceptions_today: today.length,
                requests_today: wafRequestsForDay(0),
                last_apply: waf.last_apply,
                settings: waf.settings,
                next_update_at: wafNextFeedUpdate(),
                challenge: {
                    stats: {
                        challenged_today: 37, passed_today: 29, failed_today: 8,
                        challenged_total: 4123, passed_total: 3560, failed_total: 563,
                    },
                    feeds: wafFeedStatus(),
                    next_update_at: wafNextFeedUpdate(),
                },
            };
        }
        if (method === "GET" && barePath === "/waf/settings") {
            wafRead();
            return waf.settings;
        }
        if (method === "PUT" && barePath === "/waf/settings") {
            wafAdmin();
            const allowed = ["enabled", "cc_enabled", "cc_rate_per_sec", "cc_burst", "cc_status",
                "request_defense_threshold", "static_protection", "crawl_protection", "fake_spider",
                "waiting_room", "waiting_room_rate_per_sec", "threat_categories", "sensitive_words",
                "scan_detection", "challenge"];
            for (const key of allowed) {
                if (body && body[key] !== undefined) waf.settings[key] = body[key];
            }
            const apply = wafApply("waf.settings.update", {...(body || {})});
            return {settings: waf.settings, apply};
        }

        // Lists: /waf/lists/{kind}[/{id}|/import|/export|/clear]
        if (parts[1] === "lists" && WAF_LIST_KINDS.includes(parts[2])) {
            const kind = parts[2];
            const list = waf.lists[kind];
            const validateValue = (value, endValue) => {
                if (!value || typeof value !== "string" || value.length > 512
                    || /[\u0000-\u001f\u007f]/.test(value)) {
                    fail(400, "Invalid value");
                }
                if (kind.startsWith("ip-")) {
                    const ipRe = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$|^[0-9a-fA-F:]+(\/\d{1,3})?$/;
                    if (!ipRe.test(value.trim())) fail(400, "Invalid IP address");
                    if (endValue && !ipRe.test(String(endValue).trim())) fail(400, "Invalid end IP address");
                }
            };
            if (method === "GET" && parts.length === 3) {
                wafRead();
                return {items: [...list]};
            }
            if (method === "POST" && parts.length === 3) {
                wafAdmin();
                validateValue(body && body.value, body && body.end_value);
                const item = {
                    id: waf.nextListId++, value: String(body.value).trim(),
                    end_value: body.end_value ? String(body.end_value).trim() : null,
                    remarks: body.remarks || null, created_at: new Date().toISOString(),
                };
                list.push(item);
                const apply = wafApply("waf.list.add", {kind, value: item.value});
                return {item, apply};
            }
            if (method === "DELETE" && parts.length === 4) {
                wafAdmin();
                const index = list.findIndex((i) => i.id === Number(parts[3]));
                if (index === -1) fail(404, "Entry not found");
                const [removed] = list.splice(index, 1);
                const apply = wafApply("waf.list.delete", {kind, value: removed.value});
                return {ok: true, apply};
            }
            if (method === "POST" && parts[3] === "import") {
                wafAdmin();
                let added = 0;
                let skipped = 0;
                for (const line of String((body && body.text) || "").split("\n")) {
                    const value = line.trim();
                    if (!value) continue;
                    try {
                        validateValue(value, null);
                        if (list.some((i) => i.value === value)) { skipped++; continue; }
                        list.push({id: waf.nextListId++, value, end_value: null,
                            remarks: null, created_at: new Date().toISOString()});
                        added++;
                    } catch (e) { skipped++; }
                }
                const apply = wafApply("waf.list.import", {kind, added, skipped});
                return {added, skipped, apply};
            }
            if (method === "GET" && parts[3] === "export") {
                wafRead();
                return {text: list.map((i) => i.value).join("\n")};
            }
            if (method === "POST" && parts[3] === "clear") {
                wafAdmin();
                waf.lists[kind] = [];
                const apply = wafApply("waf.list.clear", {kind});
                return {ok: true, apply};
            }
        }

        if (method === "GET" && barePath === "/waf/countries") {
            wafRead();
            const codes = ("AF AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BV BR IO BN BG BF BI CV KH CM CA KY CF TD CL CN CX CC CO KM CG CD CK CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER EE ET FK FO FJ FI FR GF PF TF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF MP NO OM PK PW PS PA PG PY PE PH PL PT PR QA RE RO RU RW BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS SS ES LK SD SR SJ SZ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR TM TC TV UG UA AE GB US UM UY UZ VU VE VN VG VI WF EH YE ZM ZW").split(" ");
            let names = null;
            try { names = new Intl.DisplayNames(["en"], {type: "region"}); } catch (e) {}
            return {items: codes.map((code) => ({code, name: (names && names.of(code)) || code}))};
        }

        // Region rules.
        if (parts[1] === "region") {
            if (method === "GET" && parts.length === 2) {
                wafRead();
                return {items: [...waf.region]};
            }
            if (method === "POST" && parts.length === 2) {
                wafAdmin();
                if (!body || !/^[A-Z]{2}$/.test(body.country_code || "")) fail(400, "Invalid country code");
                const item = {
                    id: waf.nextRegionId++, country_code: body.country_code,
                    enabled: true, status_code: Number(body.status_code) || 444,
                    action: body.action === "pass" ? "pass" : "intercept",
                };
                waf.region.push(item);
                const apply = wafApply("waf.region.add", {country_code: item.country_code});
                return {item, apply};
            }
            if (method === "PUT" && parts.length === 3) {
                wafAdmin();
                const item = waf.region.find((i) => i.id === Number(parts[2]));
                if (!item) fail(404, "Region rule not found");
                for (const key of ["enabled", "status_code", "action"]) {
                    if (body && body[key] !== undefined) item[key] = body[key];
                }
                const apply = wafApply("waf.region.update", {id: item.id});
                return {item, apply};
            }
            if (method === "DELETE" && parts.length === 3) {
                wafAdmin();
                const index = waf.region.findIndex((i) => i.id === Number(parts[2]));
                if (index === -1) fail(404, "Region rule not found");
                waf.region.splice(index, 1);
                const apply = wafApply("waf.region.delete", {id: Number(parts[2])});
                return {ok: true, apply};
            }
        }

        // Traffic rules.
        if (parts[1] === "traffic") {
            if (method === "GET" && parts.length === 2) {
                wafRead();
                return {items: [...waf.traffic]};
            }
            if (method === "POST" && parts.length === 2) {
                wafAdmin();
                if (!body || !body.name || !body.url_pattern || !(Number(body.rate_per_sec) > 0)) {
                    fail(400, "name, url_pattern and rate_per_sec are required");
                }
                const item = {
                    id: waf.nextTrafficId++, name: body.name, url_pattern: body.url_pattern,
                    rate_per_sec: Number(body.rate_per_sec),
                    action_status: Number(body.action_status) || 503, enabled: true, hits: 0,
                };
                waf.traffic.push(item);
                const apply = wafApply("waf.traffic.add", {name: item.name});
                return {item, apply};
            }
            if (method === "PUT" && parts.length === 3) {
                wafAdmin();
                const item = waf.traffic.find((i) => i.id === Number(parts[2]));
                if (!item) fail(404, "Traffic rule not found");
                for (const key of ["name", "url_pattern", "rate_per_sec", "action_status", "enabled"]) {
                    if (body && body[key] !== undefined) item[key] = body[key];
                }
                const apply = wafApply("waf.traffic.update", {id: item.id});
                return {item, apply};
            }
            if (method === "DELETE" && parts.length === 3) {
                wafAdmin();
                const index = waf.traffic.findIndex((i) => i.id === Number(parts[2]));
                if (index === -1) fail(404, "Traffic rule not found");
                waf.traffic.splice(index, 1);
                const apply = wafApply("waf.traffic.delete", {id: Number(parts[2])});
                return {ok: true, apply};
            }
        }

        // Custom rules.
        if (parts[1] === "custom") {
            if (method === "GET" && parts.length === 2) {
                wafRead();
                return {items: [...waf.custom]};
            }
            if (method === "POST" && parts.length === 2) {
                wafAdmin();
                if (!body || !body.name || !Array.isArray(body.conditions) || body.conditions.length === 0) {
                    fail(400, "name and conditions are required");
                }
                const item = {
                    id: waf.nextCustomId++, name: body.name, enabled: true, hits: 0,
                    conditions: body.conditions, action_status: Number(body.action_status) || 403,
                };
                waf.custom.push(item);
                const apply = wafApply("waf.custom.add", {name: item.name});
                return {item, apply};
            }
            if (method === "POST" && parts.length === 4 && parts[3] === "copy") {
                wafAdmin();
                const source = waf.custom.find((i) => i.id === Number(parts[2]));
                if (!source) fail(404, "Custom rule not found");
                const item = {...JSON.parse(JSON.stringify(source)),
                    id: waf.nextCustomId++, name: `${source.name}_copy`, hits: 0};
                waf.custom.push(item);
                const apply = wafApply("waf.custom.copy", {id: source.id});
                return {item, apply};
            }
            if (method === "PUT" && parts.length === 3) {
                wafAdmin();
                const item = waf.custom.find((i) => i.id === Number(parts[2]));
                if (!item) fail(404, "Custom rule not found");
                for (const key of ["name", "conditions", "action_status", "enabled"]) {
                    if (body && body[key] !== undefined) item[key] = body[key];
                }
                const apply = wafApply("waf.custom.update", {id: item.id});
                return {item, apply};
            }
            if (method === "DELETE" && parts.length === 3) {
                wafAdmin();
                const index = waf.custom.findIndex((i) => i.id === Number(parts[2]));
                if (index === -1) fail(404, "Custom rule not found");
                waf.custom.splice(index, 1);
                const apply = wafApply("waf.custom.delete", {id: Number(parts[2])});
                return {ok: true, apply};
            }
        }

        // Blockade records + actions.
        if (parts[1] === "blockade") {
            if (method === "GET" && parts.length === 2) {
                wafRead();
                const type = query.get("type") || "interception";
                const search = (query.get("search") || "").toLowerCase();
                const date = query.get("date") || "all";
                let records = date === "all" ? wafRecordsRange(7)
                    : wafRecordsForDay(wafDayOffset(date));
                if (type === "ip_block") {
                    records = records.filter((r) => ["ip_blacklist", "cc", "traffic"].includes(r.reason));
                } else if (type === "rule_hit") {
                    records = records.filter((r) => !["ip_blacklist", "cc", "traffic"].includes(r.reason));
                }
                if (search) {
                    records = records.filter((r) => [r.ip, r.url, r.ua, r.country_code, r.reason]
                        .some((v) => String(v).toLowerCase().includes(search)));
                }
                const page = Math.max(1, Number(query.get("page")) || 1);
                const perPage = Math.max(1, Number(query.get("per_page")) || 10);
                return {
                    items: records.slice((page - 1) * perPage, page * perPage),
                    total: records.length,
                };
            }
            if (method === "POST" && parts[2] === "block-ip") {
                wafAdmin();
                if (!body || !body.ip) fail(400, "ip is required");
                if (!waf.lists["ip-blacklist"].some((i) => i.value === body.ip)) {
                    waf.lists["ip-blacklist"].push({id: waf.nextListId++, value: body.ip,
                        end_value: null, remarks: "Blocked from blockade log",
                        created_at: new Date().toISOString()});
                }
                const apply = wafApply("waf.blockade.block_ip", {ip: body.ip});
                return {ok: true, apply};
            }
            if (method === "POST" && parts[2] === "white-url") {
                wafAdmin();
                if (!body || !body.url) fail(400, "url is required");
                if (!waf.lists["url-whitelist"].some((i) => i.value === body.url)) {
                    waf.lists["url-whitelist"].push({id: waf.nextListId++, value: body.url,
                        end_value: null, remarks: "Whitelisted from blockade log",
                        created_at: new Date().toISOString()});
                }
                const apply = wafApply("waf.blockade.white_url", {url: body.url});
                return {ok: true, apply};
            }
            if (method === "POST" && parts[2] === "clear-log") {
                wafAdmin();
                waf.cleared_at = Math.floor(Date.now() / 1000);
                const apply = wafApply("waf.blockade.clear_log", {});
                return {ok: true, apply};
            }
        }

        if (method === "GET" && barePath === "/waf/overview") {
            wafRead();
            const offset = wafDayOffset(query.get("date") || "today");
            const records = wafRecordsForDay(offset);
            const requests = wafRequestsForDay(offset);
            const start = dayStart(offset);
            const rand = rngFor(start / 86400 + 4242);
            const trend = [];
            for (let i = 0; i < 48; i++) {
                const wave = Math.sin((i / 48) * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5;
                const total = Math.round((requests / 48) * (0.25 + wave) * (0.6 + rand() * 0.9));
                trend.push({
                    time: start + i * 1800, total,
                    blocked: Math.round(total * (records.length / Math.max(1, requests)) * (0.5 + rand())),
                    traffic_bytes: Math.round(total * (9000 + rand() * 22000)),
                    ip_count: Math.round(total * (0.3 + rand() * 0.4)),
                });
            }
            const hourly = Array.from({length: 24}, (_, hour) => ({
                hour,
                bytes: Math.round(trend[hour * 2].traffic_bytes + trend[hour * 2 + 1].traffic_bytes),
            }));
            const ranking = {};
            records.forEach((r) => {
                if (!ranking[r.ip]) {
                    ranking[r.ip] = {ip: r.ip, country_code: r.country_code, blocks: 0, traffic_bytes: 0};
                }
                ranking[r.ip].blocks++;
                ranking[r.ip].traffic_bytes += 1200;
            });
            return {
                requests, malicious: records.length,
                requests_prev: wafRequestsForDay(offset + 1),
                malicious_prev: wafRecordsForDay(offset + 1).length,
                trend, hourly_traffic: hourly,
                clients: [
                    {name: "Chrome", count: Math.round(requests * 0.52)},
                    {name: "Firefox", count: Math.round(requests * 0.14)},
                    {name: "Safari", count: Math.round(requests * 0.11)},
                    {name: "Edge", count: Math.round(requests * 0.08)},
                    {name: "Bot", count: Math.round(requests * 0.15)},
                ],
                status_codes: [
                    {code: 200, count: Math.round(requests * 0.81)},
                    {code: 301, count: Math.round(requests * 0.04)},
                    {code: 403, count: Math.round(records.length * 0.55)},
                    {code: 404, count: Math.round(requests * 0.07)},
                    {code: 444, count: Math.round(records.length * 0.3)},
                    {code: 503, count: Math.round(records.length * 0.15)},
                ],
                blocked_ranking: Object.values(ranking)
                    .sort((a, b) => b.blocks - a.blocks).slice(0, 10),
            };
        }

        if (method === "GET" && barePath === "/waf/realtime") {
            wafRead();
            const now = Math.floor(Date.now() / 1000);
            const series = (base, spread, seedSalt) => Array.from({length: 30}, (_, i) => {
                const t = now - (29 - i) * 10;
                const rand = rngFor(Math.floor(t / 10) + seedSalt);
                const v = waf.settings.enabled
                    ? Math.max(0, base + (rand() - 0.35) * spread) : 0;
                return {t, v: Math.round(v * 100) / 100};
            });
            return {
                qps: series(2.4, 3.2, 11),
                traffic_kbps: series(180, 260, 22),
                latency_ms: series(24, 30, 33),
            };
        }

        if (method === "GET" && barePath === "/waf/attack-map") {
            wafRead();
            const week = wafRecordsRange(7);
            const today = wafRecordsForDay(0);
            const byCountry = {};
            const byIp = {};
            week.forEach((r) => {
                if (!byCountry[r.country_code]) {
                    byCountry[r.country_code] = {code: r.country_code, blocks: 0, requests: 0};
                }
                byCountry[r.country_code].blocks++;
                byCountry[r.country_code].requests += 9;
                if (!byIp[r.ip]) {
                    byIp[r.ip] = {ip: r.ip, country_code: r.country_code, hits: 0,
                        last_time: r.time, last_url: r.url, reason: r.reason};
                }
                byIp[r.ip].hits++;
                if (r.time > byIp[r.ip].last_time) {
                    byIp[r.ip].last_time = r.time;
                    byIp[r.ip].last_url = r.url;
                    byIp[r.ip].reason = r.reason;
                }
            });
            const types = {};
            today.forEach((r) => { types[r.reason] = (types[r.reason] || 0) + 1; });
            return {
                countries: Object.values(byCountry).sort((a, b) => b.blocks - a.blocks),
                top_attackers: Object.values(byIp).sort((a, b) => b.hits - a.hits).slice(0, 20),
                totals: {
                    requests_today: wafRequestsForDay(0),
                    malicious_today: today.length,
                    total_blocks: week.length + 18420,
                    blocks_today: today.length,
                },
                blocked_7d: Array.from({length: 7}, (_, i) => {
                    const offset = 6 - i;
                    const d = new Date(dayStart(offset) * 1000);
                    const pad = (n) => String(n).padStart(2, "0");
                    return {
                        date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
                        count: wafRecordsForDay(offset).length,
                    };
                }),
                block_types: Object.entries(types)
                    .map(([reason, count]) => ({reason, count}))
                    .sort((a, b) => b.count - a.count),
                qps_now: waf.settings.enabled ? 2.4 : 0,
            };
        }

        if (method === "GET" && barePath === "/waf/report") {
            wafRead();
            let records;
            if (query.get("from") && query.get("to")) {
                const fromOffset = wafDayOffset(query.get("from"));
                const toOffset = wafDayOffset(query.get("to"));
                records = [];
                for (let d = toOffset; d <= fromOffset && d < toOffset + 31; d++) {
                    records.push(...wafRecordsForDay(d));
                }
            } else {
                records = wafRecordsForDay(wafDayOffset(query.get("date") || "today"));
            }
            const total = Math.max(1, records.length);
            const aggregate = (keyFn, shape) => {
                const map = {};
                records.forEach((r) => {
                    const key = keyFn(r);
                    if (!map[key]) map[key] = shape(r);
                    map[key].attacks++;
                });
                return Object.values(map)
                    .map((row) => ({...row, ratio: row.attacks / total}))
                    .sort((a, b) => b.attacks - a.attacks);
            };
            const types = {};
            const leaderboard = {};
            records.forEach((r) => {
                types[r.reason] = (types[r.reason] || 0) + 1;
                leaderboard[r.country_code] = (leaderboard[r.country_code] || 0) + 1;
            });
            return {
                ip_report: aggregate((r) => r.ip,
                    (r) => ({ip: r.ip, country_code: r.country_code, attacks: 0})).slice(0, 50),
                uri_report: aggregate((r) => r.url,
                    (r) => ({uri: r.url, attacks: 0})).slice(0, 50),
                types: Object.entries(types).map(([reason, count]) => ({reason, count}))
                    .sort((a, b) => b.count - a.count),
                leaderboard: Object.entries(leaderboard)
                    .map(([country_code, count]) => ({country_code, count}))
                    .sort((a, b) => b.count - a.count).slice(0, 12),
            };
        }

        if (method === "POST" && barePath === "/waf/threat-feeds/update") {
            // Manual threat-feed refresh: main-admin only, like the
            // other WAF mutations. Demo always succeeds (Tor included)
            // and stamps the attempt so status reflects it.
            wafAdmin();
            waf.feeds_updated_at = Math.floor(Date.now() / 1000);
            logAudit("waf.threat_feeds.update", "waf", null, {});
            save();
            return {
                ok: true,
                feeds: wafFeedStatus(),
                next_update_at: wafNextFeedUpdate(),
            };
        }

        if (method === "POST" && barePath === "/waf/simulate") {
            // Read-only evaluation: waf:read, matching the backend.
            wafRead();
            const threats = waf.settings.threat_categories || {};
            const sample = (name, blocked, reason) => ({
                name, blocked: !!(waf.settings.enabled && blocked),
                reason: waf.settings.enabled && blocked ? reason : "pass",
            });
            return {results: [
                sample("SQL injection (UNION SELECT)", threats.sqli, "sqli"),
                sample("XSS (<script> in parameter)", threats.xss, "xss"),
                sample("Command execution (; cat /etc/passwd)", threats.cmdexec, "cmdexec"),
                sample("Path traversal (../../.env)", threats.traversal, "traversal"),
                sample("Scanner probe (sqlmap User-Agent)", threats.scanner, "scanner"),
                sample("Normal panel login page", false, "pass"),
                sample("Normal API request", false, "pass"),
            ]};
        }

        if (method === "GET" && barePath === "/waf/export-config") {
            wafRead();
            return {config: {
                settings: waf.settings, lists: waf.lists, region: waf.region,
                traffic: waf.traffic, custom: waf.custom,
            }};
        }
        if (method === "POST" && barePath === "/waf/import-config") {
            wafAdmin();
            const config = body && body.config;
            if (!config || typeof config !== "object") fail(400, "config is required");
            if (config.settings) waf.settings = {...waf.settings, ...config.settings};
            if (config.lists) {
                for (const kind of WAF_LIST_KINDS) {
                    if (Array.isArray(config.lists[kind])) waf.lists[kind] = config.lists[kind];
                }
            }
            if (Array.isArray(config.region)) waf.region = config.region;
            if (Array.isArray(config.traffic)) waf.traffic = config.traffic;
            if (Array.isArray(config.custom)) waf.custom = config.custom;
            const apply = wafApply("waf.config.import", {});
            return {ok: true, apply};
        }
        if (method === "POST" && barePath === "/waf/restore-defaults") {
            wafAdmin();
            const fresh = seed().waf;
            waf.settings = fresh.settings;
            waf.lists = fresh.lists;
            waf.region = fresh.region;
            waf.traffic = fresh.traffic;
            waf.custom = fresh.custom;
            const apply = wafApply("waf.config.restore_defaults", {});
            return {ok: true, apply};
        }
    }

    // ---- Cron (cron round) ---------------------------------------------
    // Tasks/scripts/logs persist in db.cron (CRUD is stateful);
    // next_run_at is computed from the cycle per request. Reads need
    // cron:read, mutations are main-admin only, mirroring the
    // contract. Mutations answer crontab_synced: true (the demo has
    // no system crontab to fail) and warn on dangerous commands.
    if (parts[0] === "cron") {
        if (!db.cron) db.cron = seed().cron;
        const cron = db.cron;
        const cronRead = () => requirePermission("cron:read");
        const cronAdmin = () => requireRole(["admin"]);
        const CRON_TYPES = ["shell", "backup_database", "backup_directory", "access_url", "cut_log"];
        const CRON_KINDS = ["minutes", "hourly", "daily", "weekly", "monthly"];
        const DANGEROUS = /\b(shutdown|mkfs|passwd|chpasswd|mke2fs)\b|init\s+0|--stdin/;

        const cycleMatches = (cycle, date) => {
            if (!cycle) return false;
            switch (cycle.kind) {
                case "minutes":
                    return date.getMinutes() % (Number(cycle.interval) || 1) === 0;
                case "hourly":
                    return date.getMinutes() === (Number(cycle.minute) || 0);
                case "daily":
                    return date.getHours() === (Number(cycle.hour) || 0)
                        && date.getMinutes() === (Number(cycle.minute) || 0);
                case "weekly":
                    return date.getDay() === (Number(cycle.day_of_week) || 0)
                        && date.getHours() === (Number(cycle.hour) || 0)
                        && date.getMinutes() === (Number(cycle.minute) || 0);
                case "monthly":
                    return date.getDate() === (Number(cycle.day_of_month) || 1)
                        && date.getHours() === (Number(cycle.hour) || 0)
                        && date.getMinutes() === (Number(cycle.minute) || 0);
                default:
                    return false;
            }
        };
        // Next whole minute matching the cycle (minute-step scan; the
        // longest cycle is monthly, so 40 days always finds one).
        const nextRunAt = (cycle, from) => {
            const start = new Date(from || Date.now());
            start.setSeconds(0, 0);
            start.setMinutes(start.getMinutes() + 1);
            for (let i = 0; i < 40 * 24 * 60; i++) {
                const candidate = new Date(start.getTime() + i * 60000);
                if (cycleMatches(cycle, candidate)) return candidate.toISOString();
            }
            return null;
        };
        const publicTask = (task) => ({
            ...task,
            next_run_at: task.enabled ? nextRunAt(task.cycle) : null,
        });
        const findTask = (id) => {
            const task = cron.tasks.find((row) => row.id === Number(id));
            if (!task) fail(404, "Cron task not found");
            return task;
        };
        const findScript = (id) => {
            const script = cron.scripts.find((row) => row.id === Number(id));
            if (!script) fail(404, "Cron script not found");
            return script;
        };

        const validateTask = (input) => {
            if (!input || !String(input.name || "").trim()) fail(400, "Task name is required");
            if (!CRON_TYPES.includes(input.type)) fail(400, "Unknown task type");
            const cycle = input.cycle || {};
            if (!CRON_KINDS.includes(cycle.kind)) fail(400, "Unknown cycle kind");
            const intIn = (value, min, max, label) => {
                if (!Number.isInteger(Number(value)) || Number(value) < min || Number(value) > max) {
                    fail(400, `${label} must be between ${min} and ${max}`);
                }
            };
            if (cycle.kind === "minutes") intIn(cycle.interval, 1, 59, "Interval");
            if (cycle.kind !== "minutes") intIn(cycle.minute, 0, 59, "Minute");
            if (["daily", "weekly", "monthly"].includes(cycle.kind)) intIn(cycle.hour, 0, 23, "Hour");
            if (cycle.kind === "weekly") intIn(cycle.day_of_week, 0, 6, "Day of week");
            if (cycle.kind === "monthly") intIn(cycle.day_of_month, 1, 31, "Day of month");
            if (input.execute_user && !["root", "lmp"].includes(input.execute_user)) {
                fail(400, "Execute user must be root or lmp");
            }
            if (input.type === "shell" && !String(input.script || "").trim()) {
                fail(400, "Script content is required");
            }
            if (input.type === "access_url" && !/^https?:\/\/\S+$/.test(String(input.url || "").trim())) {
                fail(400, "A valid URL is required");
            }
            if (["backup_database", "backup_directory"].includes(input.type)
                && !String(input.backup_dir || "").trim()) {
                fail(400, "Backup directory is required");
            }
            if (input.type === "backup_directory" && !String(input.source_path || "").trim()) {
                fail(400, "Source directory is required");
            }
            if (input.type === "cut_log" && !String(input.source_path || "").trim()) {
                fail(400, "Log file path is required");
            }
            if (["backup_database", "backup_directory", "cut_log"].includes(input.type)) {
                intIn(input.keep_count, 1, 365, "Keep count");
            }
        };
        const taskFields = (input) => ({
            name: String(input.name).trim(),
            type: input.type,
            enabled: input.enabled !== false,
            cycle: {
                kind: input.cycle.kind,
                interval: input.cycle.interval == null ? null : Number(input.cycle.interval),
                minute: input.cycle.minute == null ? null : Number(input.cycle.minute),
                hour: input.cycle.hour == null ? null : Number(input.cycle.hour),
                day_of_week: input.cycle.day_of_week == null ? null : Number(input.cycle.day_of_week),
                day_of_month: input.cycle.day_of_month == null ? null : Number(input.cycle.day_of_month),
            },
            execute_user: input.execute_user || "root",
            script: input.script || null,
            url: input.url || null,
            user_agent: input.user_agent || null,
            backup_dir: input.backup_dir || null,
            keep_count: input.keep_count == null ? null : Number(input.keep_count),
            source_path: input.source_path || null,
            exclusions: input.exclusions || null,
        });
        const taskWarnings = (task) => (
            task.type === "shell" && task.script && DANGEROUS.test(task.script)
                ? ["The script contains a dangerous command (shutdown, mkfs, passwd, ...)."]
                : []
        );
        const cronMutation = (action, entityId, details, extra) => {
            logAudit(action, "cron_task", entityId, details || {});
            save();
            return {ok: true, crontab_synced: true, ...(extra || {})};
        };

        if (method === "GET" && barePath === "/cron/tasks") {
            cronRead();
            return {tasks: cron.tasks.map(publicTask)};
        }
        if (method === "POST" && barePath === "/cron/tasks") {
            cronAdmin();
            validateTask(body);
            const task = {
                id: cron.nextTaskId++,
                ...taskFields(body),
                last_run_at: null,
                last_status: null,
                created_at: new Date().toISOString(),
            };
            cron.tasks.push(task);
            return cronMutation("cron.task.create", task.id, {name: task.name, type: task.type},
                {task: publicTask(task), warnings: taskWarnings(task)});
        }
        if (method === "GET" && barePath === "/cron/schedule") {
            cronRead();
            const upcoming = cron.tasks
                .filter((task) => task.enabled)
                .map((task) => ({
                    task_id: task.id, name: task.name, type: task.type,
                    next_run_at: nextRunAt(task.cycle),
                }))
                .filter((row) => row.next_run_at)
                .sort((a, b) => a.next_run_at.localeCompare(b.next_run_at));
            return {upcoming};
        }
        if (method === "GET" && barePath === "/cron/scripts") {
            cronRead();
            return {scripts: cron.scripts};
        }
        if (method === "POST" && barePath === "/cron/scripts") {
            cronAdmin();
            if (!body || !String(body.name || "").trim()) fail(400, "Script name is required");
            if (!String(body.content || "").trim()) fail(400, "Script content is required");
            const script = {
                id: cron.nextScriptId++,
                name: String(body.name).trim(),
                description: body.description || null,
                content: body.content,
                created_at: new Date().toISOString(),
            };
            cron.scripts.push(script);
            logAudit("cron.script.create", "cron_script", script.id, {name: script.name});
            save();
            return {ok: true, script};
        }
        if (parts[1] === "scripts" && parts.length === 3) {
            if (method === "PUT") {
                cronAdmin();
                const script = findScript(parts[2]);
                if (!body || !String(body.name || "").trim()) fail(400, "Script name is required");
                if (!String(body.content || "").trim()) fail(400, "Script content is required");
                script.name = String(body.name).trim();
                script.description = body.description || null;
                script.content = body.content;
                logAudit("cron.script.update", "cron_script", script.id, {name: script.name});
                save();
                return {ok: true, script};
            }
            if (method === "DELETE") {
                cronAdmin();
                const script = findScript(parts[2]);
                cron.scripts = cron.scripts.filter((row) => row.id !== script.id);
                logAudit("cron.script.delete", "cron_script", script.id, {name: script.name});
                save();
                return {ok: true};
            }
        }
        if (parts[1] === "tasks" && parts.length === 3) {
            if (method === "PUT") {
                cronAdmin();
                const task = findTask(parts[2]);
                validateTask(body);
                Object.assign(task, taskFields(body));
                return cronMutation("cron.task.update", task.id, {name: task.name, type: task.type},
                    {task: publicTask(task), warnings: taskWarnings(task)});
            }
            if (method === "DELETE") {
                cronAdmin();
                const task = findTask(parts[2]);
                cron.tasks = cron.tasks.filter((row) => row.id !== task.id);
                delete cron.logs[String(task.id)];
                return cronMutation("cron.task.delete", task.id, {name: task.name});
            }
        }
        if (parts[1] === "tasks" && parts.length === 4 && parts[3] === "toggle" && method === "POST") {
            cronAdmin();
            const task = findTask(parts[2]);
            task.enabled = !!(body && body.enabled);
            return cronMutation("cron.task.toggle", task.id,
                {name: task.name, enabled: task.enabled}, {task: publicTask(task)});
        }
        if (parts[1] === "tasks" && parts.length === 4 && parts[3] === "execute" && method === "POST") {
            cronAdmin();
            const task = findTask(parts[2]);
            const failed = task.type === "shell" && /\bexit\s+[1-9]/.test(task.script || "");
            const nowIso = new Date().toISOString();
            const outputByType = {
                shell: failed ? "script exited with an error" : "done",
                backup_database: `mysqldump -> ${task.backup_dir}/database.sql.gz`,
                backup_directory: `tar -> ${task.backup_dir}/directory.tar.gz`,
                access_url: `GET ${task.url} -> 200`,
                cut_log: `rotated ${task.source_path}`,
            };
            const entry = {
                id: cron.nextLogId++,
                started_at: nowIso,
                finished_at: nowIso,
                duration_seconds: failed ? 1 : 3,
                exit_code: failed ? 1 : 0,
                status: failed ? "failed" : "success",
                trigger: "manual",
                output_tail: outputByType[task.type] || "done",
            };
            const key = String(task.id);
            if (!Array.isArray(cron.logs[key])) cron.logs[key] = [];
            cron.logs[key].unshift(entry);
            task.last_run_at = nowIso;
            task.last_status = entry.status;
            logAudit("cron.task.execute", "cron_task", task.id, {name: task.name});
            save();
            return {ok: true, started: true};
        }
        if (parts[1] === "tasks" && parts.length === 4 && parts[3] === "logs") {
            if (method === "GET") {
                cronRead();
                const task = findTask(parts[2]);
                const logs = [...(cron.logs[String(task.id)] || [])]
                    .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
                return {logs};
            }
            if (method === "DELETE") {
                cronAdmin();
                const task = findTask(parts[2]);
                cron.logs[String(task.id)] = [];
                logAudit("cron.log.clear", "cron_task", task.id, {name: task.name});
                save();
                return {ok: true};
            }
        }
    }

    // ---- FTP (FTP + FTPS round) -----------------------------------------
    // Service status, accounts, settings, FTPS certificate and the
    // login/transfer log persist in db.ftp. Permission checks mirror
    // the contract: ftp:read opens the page, ftp:create/update/delete
    // gate account mutations, ftp:service the service + settings +
    // SSL, ftp:logs the log. Passwords and private keys are accepted
    // and discarded — never stored, never returned, never audited.
    // ---- Jibit inquiry (Jibit round) --------------------------------------
    // Demo parity for /jibit/*: settings (main-admin only, masked),
    // connection test, balances, daily usage and all 20 inquiry
    // operations with realistic Persian sample data. The feature
    // switch gates balances/report/query exactly like the backend;
    // settings + test stay reachable so it can be re-enabled.
    if (parts[0] === "jibit") {
        if (!db.jibit) db.jibit = seed().jibit;
        if (!Array.isArray(db.jibit.history)) db.jibit.history = seed().jibit.history;
        const jibitEnabled = () => db.settings.feature_jibit_enabled !== "off";
        const requireJibitEnabled = () => {
            if (!jibitEnabled()) {
                fail(403, "سیستم استعلام جیبیت غیرفعال است. مدیر اصلی می‌تواند آن را از تنظیمات ← امنیت فعال کند.",
                     {code: "feature_disabled", feature: "jibit",
                      message: "سیستم استعلام جیبیت غیرفعال است. مدیر اصلی می‌تواند آن را از تنظیمات ← امنیت فعال کند."});
            }
        };
        const maskKey = (v) => (!v ? "" : v.length <= 4 ? "••••" : `${v.slice(0, 2)}••••${v.slice(-2)}`);
        const publicJibitConfig = () => ({
            configured: Boolean(db.jibit.api_key && db.jibit.secret_key),
            api_key_configured: Boolean(db.jibit.api_key),
            secret_key_configured: Boolean(db.jibit.secret_key),
            api_key_masked: maskKey(db.jibit.api_key),
            secret_key_masked: maskKey(db.jibit.secret_key),
            enabled: jibitEnabled(),
        });
        const demoBalances = [
            {balanceType: "PRF", currency: "IRR", amount: 12500000},
            {balanceType: "POF", currency: "IRR", amount: 0},
        ];
        const trackId = () => `lmp-demo-${Math.random().toString(16).slice(2, 10)}`;
        const requireMainAdmin = () => {
            if (currentUser().role !== "admin") {
                fail(403, "Only the main admin can manage the Jibit settings");
            }
        };

        if (method === "GET" && barePath === "/jibit/settings") {
            requireMainAdmin();
            return publicJibitConfig();
        }
        if (method === "PUT" && barePath === "/jibit/settings") {
            requireMainAdmin();
            for (const field of ["api_key", "secret_key"]) {
                const value = body && body[field] != null ? String(body[field]).trim() : "";
                if (value === "__CLEAR__") db.jibit[field] = "";
                else if (value) db.jibit[field] = value;
            }
            logAudit("jibit.settings.update", "jibit", null, {
                api_key_configured: Boolean(db.jibit.api_key),
                secret_key_configured: Boolean(db.jibit.secret_key)});
            save();
            return publicJibitConfig();
        }
        if (method === "POST" && barePath === "/jibit/settings/test") {
            requireMainAdmin();
            if (!publicJibitConfig().configured) {
                fail(400, "کلیدهای جیبیت هنوز تنظیم نشده‌اند؛ مدیر اصلی باید آن‌ها را در تنظیمات ← امنیت وارد کند.",
                     {code: "not_configured",
                      message: "کلیدهای جیبیت هنوز تنظیم نشده‌اند؛ مدیر اصلی باید آن‌ها را در تنظیمات ← امنیت وارد کند."});
            }
            logAudit("jibit.settings.test", "jibit", null, {});
            save();
            return {ok: true, balances: demoBalances, track_id: trackId()};
        }
        if (method === "GET" && barePath === "/jibit/balances") {
            requireJibitEnabled();
            requirePermission("jibit:read");
            if (!publicJibitConfig().configured) {
                fail(400, "کلیدهای جیبیت هنوز تنظیم نشده‌اند.",
                     {code: "not_configured", message: "کلیدهای جیبیت هنوز تنظیم نشده‌اند."});
            }
            return {balances: demoBalances, track_id: trackId()};
        }
        if (method === "GET" && barePath === "/jibit/reports/daily") {
            requireJibitEnabled();
            requirePermission("jibit:read");
            const day = query.get("yearMonthDay") || "";
            if (!/^\d{6}$/.test(day)) fail(400, "تاریخ گزارش معتبر نیست.");
            return {yearMonthDay: day, track_id: trackId(), report: [{services: [
                {service: "identity", persianName: "استعلام اطلاعات هویتی", count: 12},
                {service: "matching", persianName: "تطابق کد ملی با شماره موبایل", count: 5},
                {service: "postal", persianName: "استعلام کدپستی", count: 3},
            ]}]};
        }
        if (method === "GET" && barePath === "/jibit/history") {
            requireJibitEnabled();
            requirePermission("jibit:read");
            const status = query.get("status") || "";
            if (status && !["success", "failure"].includes(status)) {
                fail(400, "Invalid status filter");
            }
            let list = [...db.jibit.history].sort((a, b) => b.id - a.id);
            const operation = query.get("operation") || "";
            const admin = (query.get("admin") || "").toLowerCase();
            const search = (query.get("search") || "").trim().toLowerCase();
            const dateFrom = query.get("date_from") || "";
            const dateTo = query.get("date_to") || "";
            if (operation) list = list.filter((h) => h.operation === operation);
            if (status) list = list.filter((h) => h.status === status);
            if (admin) list = list.filter(
                (h) => h.actor_email.toLowerCase().includes(admin));
            if (dateFrom) list = list.filter(
                (h) => String(h.created_at) >= dateFrom);
            if (dateTo) list = list.filter(
                (h) => String(h.created_at).slice(0, 10) <= dateTo.slice(0, 10));
            if (search) list = list.filter((h) => [
                h.operation, h.actor_email, h.track_id || "",
                h.error_code || "", h.error_message || "", h.note || "",
                JSON.stringify(h.inputs || {}),
            ].join(" ").toLowerCase().includes(search));
            const page = Math.max(1, Number(query.get("page")) || 1);
            const perPage = Math.min(100,
                Math.max(1, Number(query.get("per_page")) || 20));
            const items = list.slice((page - 1) * perPage, page * perPage)
                .map(({result, ...rest}) => rest);
            return {
                items, total: list.length, page, per_page: perPage,
                pages: Math.max(1, Math.ceil(list.length / perPage)),
                admins: [...new Set(db.jibit.history.map((h) => h.actor_email))].sort(),
            };
        }
        if (method === "GET" && parts[1] === "history" && parts.length === 3) {
            requireJibitEnabled();
            requirePermission("jibit:read");
            const row = db.jibit.history.find(
                (h) => h.id === Number(parts[2]));
            if (!row) fail(404, "History entry not found");
            return row;
        }
        // Edit = admin note only; delete one = jibit:query;
        // delete all = main admin (backend parity, Reza 2026-12-15).
        if (method === "PATCH" && parts[1] === "history" && parts.length === 3) {
            requireJibitEnabled();
            requirePermission("jibit:query");
            if (Object.keys(body || {}).some((k) => k !== "note")) {
                fail(400, "Only the note of a history entry can be edited");
            }
            const note = body && body.note != null ? String(body.note).trim() : "";
            if (note.length > 1000) fail(400, "note is too long");
            const row = db.jibit.history.find(
                (h) => h.id === Number(parts[2]));
            if (!row) fail(404, "History entry not found");
            row.note = note || null;
            logAudit("jibit.history.update", "jibit", row.operation,
                     {history_id: row.id, note_length: note.length});
            save();
            return row;
        }
        if (method === "DELETE" && parts[1] === "history" && parts.length === 3) {
            requireJibitEnabled();
            requirePermission("jibit:query");
            const idx = db.jibit.history.findIndex(
                (h) => h.id === Number(parts[2]));
            if (idx < 0) fail(404, "History entry not found");
            const [row] = db.jibit.history.splice(idx, 1);
            logAudit("jibit.history.delete", "jibit", row.operation,
                     {history_id: row.id, status: row.status,
                      actor_email: row.actor_email});
            save();
            return {ok: true, deleted: 1, id: row.id};
        }
        if (method === "DELETE" && barePath === "/jibit/history") {
            requireJibitEnabled();
            requireMainAdmin();
            const deleted = db.jibit.history.length;
            db.jibit.history = [];
            logAudit("jibit.history.delete_all", "jibit", null, {deleted});
            save();
            return {ok: true, deleted};
        }
        if (method === "POST" && barePath === "/jibit/query") {
            requireJibitEnabled();
            requirePermission("jibit:query");
            const operation = body && body.operation;
            const params = (body && body.params) || {};
            // Validation parity with backend: getIdentity takes
            // nationalCode + birthDate; getLegalIdentity takes the
            // 11-digit شناسه ملی حقوقی (check digit) as nationalCode.
            const faDigits = (v) => String(v ?? "")
                .replace(/[۰-۹]/g, (c) => "۰۱۲۳۴۵۶۷۸۹".indexOf(c))
                .replace(/[\s-]/g, "");
            const legalIdOk = (v) => {
                if (!/^\d{11}$/.test(v)) return false;
                const d = [...v].map(Number), z = d[9] + 2;
                const coef = [29, 27, 23, 19, 17];
                let check = d.slice(0, 10)
                    .reduce((sum, digit, i) =>
                        sum + (digit + z) * coef[i % 5], 0) % 11;
                if (check === 10) check = 0;
                return check === d[10];
            };
            const invalidInput = (message) => fail(400, message,
                {code: "invalid.input", message});
            if (operation === "identity.info"
                    && Object.keys(params).some((k) =>
                        !["nationalCode", "birthDate"].includes(k))) {
                invalidInput("پارامتر ناشناخته برای این استعلام");
            }
            if (operation === "identity.legal"
                    && !legalIdOk(faDigits(params.nationalCode))) {
                invalidInput("شناسه ملی حقوقی (۱۱ رقم) معتبر نیست.");
            }
            const results = {
                "identity.info": {identityInfo: {
                    firstName: "علی", lastName: "رضایی",
                    fatherName: "حسن", gender: "MALE",
                    birthDate: params.birthDate,
                    nationalCode: params.nationalCode,
                    identificationNumber: 12345,
                    identificationSerialCode: "الف",
                    identificationSerialNumber: 67890,
                    birthPlace: "تهران", birthPlaceCode: 1,
                    alive: true}},
                "identity.legal": {legalIdentityInfo: {
                    name: "شرکت نمونه", nationalCode: params.nationalCode,
                    economicCode: "411234567890",
                    registerNumber: "123456", registerDate: "13900101",
                    establishmentDate: "13900101",
                    lastChangeDate: "14030101",
                    registrationUnitTitle: "اداره ثبت شرکت‌های تهران",
                    companyTypeDescription: "سهامی خاص",
                    state: "فعال", type: "شخص حقوقی",
                    activity: "خدمات فناوری اطلاعات",
                    address: "تهران، خیابان نمونه، پلاک ۱۲",
                    postalCode: "1234567890",
                    addressInfo: {province: "تهران", city: "تهران"},
                    totalStock: "1000000000",
                    bankruptcyState: false, reviewTypeState: false,
                    suspensionState: false}},
                "matching.nationalcode_mobile": {matched: true},
                "postal.address": {addressInfo: {
                    postalCode: params.code, province: "تهران",
                    county: "تهران", district: "بخش مرکزی",
                    street: "خیابان ولیعصر",
                    address: "تهران، خیابان ولیعصر، کوچه نمونه، پلاک ۱۲، طبقه ۳",
                    no: "۱۲", floor: "۳"}},
            };
            const result = results[operation];
            if (!result) {
                db.jibit.history.push({
                    id: Math.max(0, ...db.jibit.history.map((h) => h.id)) + 1,
                    actor_email: currentUser().email,
                    operation: String(operation || ""), status: "failure",
                    inputs: {}, result: null,
                    error_code: "invalid.operation",
                    error_message: "عملیات استعلام انتخاب‌شده معتبر نیست.",
                    track_id: null, created_at: new Date().toISOString(),
                });
                save();
                fail(400, "عملیات استعلام انتخاب‌شده معتبر نیست.",
                     {code: "invalid.operation",
                      message: "عملیات استعلام انتخاب‌شده معتبر نیست."});
            }
            // Audit log keeps masked inputs; history stores the
            // full inputs + full result (Reza 2026-12-15: performed
            // inquiries must not be masked for later viewing).
            const masked = {};
            for (const [k, v] of Object.entries(params)) {
                const text = String(v);
                masked[k] = text.length > 6
                    ? `${text.slice(0, 3)}••••${text.slice(-2)}` : "••••";
            }
            logAudit("jibit.query", "jibit", operation,
                     {operation, inputs: masked});
            const tid = trackId();
            const sanitizeResult = (value) => {
                if (Array.isArray(value)) return value.map(sanitizeResult);
                if (value && typeof value === "object") {
                    const out = {};
                    for (const [k, v] of Object.entries(value)) {
                        // «حتی ذخیرشون هم نکن»: explanation fields
                        // are never stored (company type excepted).
                        if (k !== "companyTypeDescription"
                            && /description|explanation|explain|توضیح/i.test(k)) {
                            continue;
                        }
                        out[k] = /password|secret|token|api[_-]?key|apikey|credential/i.test(k)
                            ? "[redacted]" : sanitizeResult(v);
                    }
                    return out;
                }
                return value;
            };
            db.jibit.history.push({
                id: Math.max(0, ...db.jibit.history.map((h) => h.id)) + 1,
                actor_email: currentUser().email, operation,
                status: "success", inputs: {...params},
                result: sanitizeResult(result),
                error_code: null, error_message: null,
                track_id: tid, created_at: new Date().toISOString(),
            });
            save();
            return {operation, result, track_id: tid};
        }
        fail(404, "Not found");
    }

    if (parts[0] === "ftp") {
        if (!db.ftp) db.ftp = seed().ftp;
        const ftp = db.ftp;
        const ftpStatus = () => ({
            installed: true,
            running: !!ftp.running,
            status: ftp.running ? "running" : "stopped",
            version: ftp.version,
            port: ftp.settings.port,
            accounts_count: ftp.accounts.length,
        });
        const ftpSslStatus = () => {
            const notAfter = ftp.ssl.not_after ? new Date(ftp.ssl.not_after).getTime() : null;
            const daysLeft = notAfter == null ? null
                : Math.floor((notAfter - Date.now()) / 86400000);
            return {
                enabled: !!ftp.settings.ftps_enabled,
                force_tls: !!ftp.settings.force_tls,
                source: ftp.ssl.source,
                issuer: ftp.ssl.issuer,
                subject: ftp.ssl.subject,
                not_after: ftp.ssl.not_after,
                days_left: daysLeft,
                expired: daysLeft != null && daysLeft < 0,
                letsencrypt_available: !!ftp.ssl.letsencrypt_available,
            };
        };
        const findAccount = (username) => {
            const account = ftp.accounts.find((a) => a.username === username);
            if (!account) fail(404, "FTP account not found");
            return account;
        };
        const optionalPositiveInt = (value, label) => {
            if (value == null || value === "") return null;
            const n = Number(value);
            if (!Number.isInteger(n) || n <= 0) fail(400, `${label} must be a positive whole number`);
            return n;
        };
        const accountFields = (input) => {
            const home = input && input.home_dir ? String(input.home_dir).trim() : null;
            if (home && !home.startsWith("/")) fail(400, "Home directory must be an absolute path");
            return {
                home_dir: home,
                quota_mb: optionalPositiveInt(input && input.quota_mb, "Quota"),
                bandwidth_kbps: optionalPositiveInt(input && input.bandwidth_kbps, "Bandwidth"),
                enabled: !input || input.enabled !== false,
            };
        };

        if (method === "GET" && barePath === "/ftp/status") {
            requirePermission("ftp:read");
            return ftpStatus();
        }
        if (method === "POST" && parts[1] === "service" && parts.length === 3) {
            requirePermission("ftp:service");
            const action = parts[2];
            if (!["start", "stop", "restart"].includes(action)) fail(404, "Unknown service action");
            ftp.running = action !== "stop";
            logAudit(`ftp.service.${action}`, "ftp_service", null, {running: ftp.running});
            save();
            return {ok: true, ...ftpStatus()};
        }
        if (method === "GET" && barePath === "/ftp/accounts") {
            requirePermission("ftp:read");
            return {accounts: ftp.accounts};
        }
        if (method === "POST" && barePath === "/ftp/accounts") {
            requirePermission("ftp:create");
            const username = String((body && body.username) || "").trim();
            if (!/^[A-Za-z0-9._-]+$/.test(username)) fail(400, "Invalid username");
            if (ftp.accounts.some((a) => a.username === username)) fail(400, "FTP account already exists");
            if (!body || String(body.password || "").length < 8) fail(400, "Password must be at least 8 characters");
            const account = {
                username,
                ...accountFields(body),
                created_at: new Date().toISOString(),
            };
            if (!account.home_dir) account.home_dir = `/home/ftp/${username}`;
            ftp.accounts.push(account);
            logAudit("ftp.account.create", "ftp_account", username,
                {username, home_dir: account.home_dir, quota_mb: account.quota_mb, enabled: account.enabled});
            save();
            return {ok: true, account};
        }
        if (parts[1] === "accounts" && parts.length === 3) {
            const username = decodeURIComponent(parts[2]);
            if (method === "PUT") {
                requirePermission("ftp:update");
                const account = findAccount(username);
                const before = {home_dir: account.home_dir, quota_mb: account.quota_mb,
                    bandwidth_kbps: account.bandwidth_kbps, enabled: account.enabled};
                Object.assign(account, accountFields(body));
                if (!account.home_dir) account.home_dir = `/home/ftp/${username}`;
                logAudit("ftp.account.update", "ftp_account", username,
                    {before, after: {home_dir: account.home_dir, quota_mb: account.quota_mb,
                        bandwidth_kbps: account.bandwidth_kbps, enabled: account.enabled}});
                save();
                return {ok: true, account};
            }
            if (method === "DELETE") {
                requirePermission("ftp:delete");
                findAccount(username);
                ftp.accounts = ftp.accounts.filter((a) => a.username !== username);
                logAudit("ftp.account.delete", "ftp_account", username, {username});
                save();
                return {ok: true};
            }
        }
        if (method === "POST" && parts[1] === "accounts" && parts.length === 4 && parts[3] === "password") {
            requirePermission("ftp:update");
            const username = decodeURIComponent(parts[2]);
            findAccount(username);
            if (!body || String(body.password || "").length < 8) fail(400, "Password must be at least 8 characters");
            logAudit("ftp.account.password", "ftp_account", username, {username});
            save();
            return {ok: true};
        }
        if (method === "GET" && barePath === "/ftp/settings") {
            requirePermission("ftp:service");
            return {...ftp.settings};
        }
        if (method === "PUT" && barePath === "/ftp/settings") {
            requirePermission("ftp:service");
            const port = Number(body && body.port);
            const min = Number(body && body.passive_min_port);
            const max = Number(body && body.passive_max_port);
            const maxClients = Number(body && body.max_clients);
            if (!Number.isInteger(port) || port < 1 || port > 65535) fail(400, "Invalid port");
            if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 65535 || min > max) {
                fail(400, "Invalid passive port range");
            }
            if (!Number.isInteger(maxClients) || maxClients < 1) fail(400, "Invalid maximum clients");
            const before = {...ftp.settings};
            ftp.settings = {
                port, passive_min_port: min, passive_max_port: max,
                max_clients: maxClients,
                ftps_enabled: !!(body && body.ftps_enabled),
                force_tls: !!(body && body.ftps_enabled && body.force_tls),
            };
            logAudit("ftp.settings.update", "ftp_settings", null, {before, after: {...ftp.settings}});
            save();
            return {ok: true, settings: {...ftp.settings}};
        }
        if (method === "GET" && barePath === "/ftp/logs") {
            requirePermission("ftp:logs");
            const search = (query.get("search") || "").trim().toLowerCase();
            let list = [...ftp.logs].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
            if (search) {
                list = list.filter((log) => [log.username, log.ip, log.action, log.path || ""]
                    .join(" ").toLowerCase().includes(search));
            }
            const page = Math.max(1, Number(query.get("page")) || 1);
            const perPage = Math.max(1, Number(query.get("per_page")) || 20);
            return {
                items: list.slice((page - 1) * perPage, page * perPage),
                total: list.length, page, per_page: perPage,
            };
        }
        if (method === "GET" && barePath === "/ftp/ssl") {
            requirePermission("ftp:read");
            return ftpSslStatus();
        }
        if (method === "POST" && barePath === "/ftp/ssl/custom") {
            requirePermission("ftp:service");
            const certPem = String((body && body.cert_pem) || "");
            const keyPem = String((body && body.key_pem) || "");
            if (!certPem.includes("-----BEGIN CERTIFICATE-----")) {
                fail(400, "Invalid certificate PEM");
            }
            if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(keyPem)) {
                fail(400, "Invalid private key PEM");
            }
            ftp.ssl = {
                source: "custom", issuer: "Custom CA (demo)",
                subject: "panel.example.com", not_after: isoDaysFromNow(365),
                letsencrypt_available: ftp.ssl.letsencrypt_available,
            };
            logAudit("ftp.ssl.custom_upload", "ftp_ssl", null, {source: "custom"});
            save();
            return {ok: true, ...ftpSslStatus()};
        }
        if (method === "POST" && barePath === "/ftp/ssl/use-letsencrypt") {
            requirePermission("ftp:service");
            if (!ftp.ssl.letsencrypt_available) fail(400, "No Let's Encrypt certificate is available for the panel");
            ftp.ssl = {
                source: "letsencrypt", issuer: "Let's Encrypt",
                subject: "panel.example.com", not_after: isoDaysFromNow(60),
                letsencrypt_available: true,
            };
            logAudit("ftp.ssl.letsencrypt", "ftp_ssl", null, {source: "letsencrypt"});
            save();
            return {ok: true, ...ftpSslStatus()};
        }
        if (method === "DELETE" && barePath === "/ftp/ssl/custom") {
            requirePermission("ftp:service");
            if (ftp.ssl.source !== "custom") fail(400, "No custom certificate is in use");
            ftp.ssl = {
                source: "none", issuer: null, subject: null, not_after: null,
                letsencrypt_available: ftp.ssl.letsencrypt_available,
            };
            ftp.settings.ftps_enabled = false;
            ftp.settings.force_tls = false;
            logAudit("ftp.ssl.custom_delete", "ftp_ssl", null, {source: "none"});
            save();
            return {ok: true, ...ftpSslStatus()};
        }
    }

    // ---- File Manager (Reza, 2026-12-23) --------------------------------
    // Mock filesystem mirroring the /files contract: files:read
    // opens/list/info/content, files:create create/upload,
    // files:update edit/rename, files:delete, files:download.
    // Errors carry err.detail = {code, message, path} exactly like
    // the backend, so the page's code->i18n mapping is exercised.
    if (parts[0] === "files") {
        if (!db.files) db.files = seed().files;
        const filesState = db.files;
        const TEXT_EXTS = new Set(["txt", "html", "htm", "css", "js", "json", "xml", "md",
            "php", "py", "ini", "conf", "log", "csv", "svg", "yml", "yaml", "env", "sh"]);
        const SENSITIVE_NAMES = new Set([".env", ".htaccess", "wp-config.php"]);
        const failFiles = (status, code, message, path) =>
            fail(status, message, {code, message, ...(path ? {path} : {})});
        const publicRoot = (root) => ({
            id: root.id, kind: root.kind, label: root.label, path: root.path,
            writable: !!root.writable, public_base: root.public_base || null,
        });
        const findRoot = (id) => {
            const root = (filesState.roots || []).find((r) => r.id === id);
            if (!root) failFiles(404, "root_not_found", `Unknown root: ${id || ""}`);
            return root;
        };
        const cleanPath = (raw) => {
            const value = String(raw || "").replace(/^\/+|\/+$/g, "");
            if (!value) return "";
            const segments = value.split("/");
            if (segments.some((s) => !s || s === "." || s === "..")) {
                failFiles(400, "path_outside_root", `Path is outside the root: ${raw}`, String(raw || ""));
            }
            return segments.join("/");
        };
        const isEditable = (node) => {
            if (node.type !== "file") return false;
            const ext = String(node.name || "").split(".").pop().toLowerCase();
            return TEXT_EXTS.has(ext) && (node.size || 0) <= filesState.limits.max_edit_bytes;
        };
        const toEntry = (root, node, nodePath) => ({
            name: node.name,
            path: nodePath,
            type: node.type,
            size: node.type === "folder" ? 0 : (node.size || 0),
            modified_at: node.modified_at,
            permissions: node.permissions_text,
            permissions_text: node.permissions_text,
            is_symlink: node.type === "symlink",
            editable: isEditable(node),
            public_url: root.public_base && node.type === "file"
                ? root.public_base + nodePath.split("/").map(encodeURIComponent).join("/")
                : null,
        });
        // Resolve a path to {node, parentChildren, name}; "" is the
        // root itself (a synthetic folder node over root.children).
        const resolvePath = (root, rawPath) => {
            const clean = cleanPath(rawPath);
            if (!clean) {
                return {
                    node: {name: root.label, type: "folder", children: root.children,
                        modified_at: null, permissions_text: "rwxr-xr-x"},
                    parentChildren: null, name: "", path: "",
                };
            }
            const segments = clean.split("/");
            let children = root.children;
            let node = null;
            for (let i = 0; i < segments.length; i++) {
                node = (children || []).find((n) => n.name === segments[i]);
                if (!node) failFiles(404, "path_not_found", `Not found: ${clean}`, clean);
                if (i < segments.length - 1) {
                    if (node.type !== "folder") failFiles(400, "not_a_folder", `Not a folder: ${segments[i]}`, clean);
                    children = node.children || (node.children = []);
                }
            }
            return {node, parentChildren: children, name: segments[segments.length - 1], path: clean};
        };
        const validateName = (rawName) => {
            const name = String(rawName || "").trim();
            if (!name || name === "." || name === ".." || /[/\\]/.test(name)) {
                failFiles(400, "invalid_name", `Invalid name: ${rawName || ""}`, name);
            }
            if (SENSITIVE_NAMES.has(name.toLowerCase())) {
                failFiles(403, "sensitive_name", `Protected file name: ${name}`, name);
            }
            return name;
        };
        const nowIso = () => new Date().toISOString();
        const auditFile = (action, root, entryPath) =>
            logAudit(action, "file", `${root.id}:${entryPath}`, {root: root.id, path: entryPath});

        if (method === "GET" && barePath === "/files/roots") {
            requirePermission("files:read");
            return {roots: filesState.roots.map(publicRoot), limits: {...filesState.limits}};
        }
        if (method === "GET" && barePath === "/files/list") {
            requirePermission("files:read");
            const root = findRoot(query.get("root"));
            const {node, path: clean} = resolvePath(root, query.get("path"));
            if (node.type !== "folder") failFiles(400, "not_a_folder", `Not a folder: ${clean}`, clean);
            const q = (query.get("q") || "").trim().toLowerCase();
            let children = [...(node.children || [])];
            if (q) children = children.filter((n) => n.name.toLowerCase().includes(q));
            const sort = query.get("sort") || "name";
            const dir = query.get("order") === "desc" ? -1 : 1;
            children.sort((a, b) => {
                // Folders first, then the chosen key.
                const folderRank = (n) => (n.type === "folder" ? 0 : 1);
                if (folderRank(a) !== folderRank(b)) return folderRank(a) - folderRank(b);
                if (sort === "size") return ((a.size || 0) - (b.size || 0)) * dir;
                if (sort === "modified") return String(a.modified_at || "").localeCompare(String(b.modified_at || "")) * dir;
                return a.name.localeCompare(b.name) * dir;
            });
            const page = Math.max(1, Number(query.get("page")) || 1);
            const perPage = Math.max(1, Number(query.get("per_page")) || 50);
            const segments = clean ? clean.split("/") : [];
            return {
                root: publicRoot(root),
                path: clean,
                breadcrumb: segments.map((name, i) => ({name, path: segments.slice(0, i + 1).join("/")})),
                entries: children.slice((page - 1) * perPage, page * perPage)
                    .map((n) => toEntry(root, n, clean ? `${clean}/${n.name}` : n.name)),
                total: children.length, page, per_page: perPage,
            };
        }
        if (method === "GET" && barePath === "/files/info") {
            requirePermission("files:read");
            const root = findRoot(query.get("root"));
            const {node, path: clean} = resolvePath(root, query.get("path"));
            return {...toEntry(root, node, clean), owner: "www-data", group: "www-data"};
        }
        if (method === "GET" && barePath === "/files/content") {
            requirePermission("files:read");
            const root = findRoot(query.get("root"));
            const {node, path: clean} = resolvePath(root, query.get("path"));
            if (node.type !== "file") failFiles(400, "not_a_file", `Not a file: ${clean}`, clean);
            if (!isEditable(node)) failFiles(400, "not_text", `Not a text file: ${clean}`, clean);
            return {name: node.name, path: clean, content: node.content || "",
                size: node.size || 0, modified_at: node.modified_at};
        }
        if (method === "PUT" && barePath === "/files/content") {
            requirePermission("files:update");
            const root = findRoot(body && body.root);
            const {node, path: clean} = resolvePath(root, body && body.path);
            if (node.type !== "file") failFiles(400, "not_a_file", `Not a file: ${clean}`, clean);
            if (!isEditable(node)) failFiles(400, "not_text", `Not a text file: ${clean}`, clean);
            const content = String((body && body.content) || "");
            if (new Blob([content]).size > filesState.limits.max_edit_bytes) {
                failFiles(413, "file_too_large", `Content is larger than ${filesState.limits.max_edit_bytes} bytes`, clean);
            }
            node.content = content;
            node.size = new Blob([content]).size;
            node.modified_at = nowIso();
            auditFile("files.file.edit", root, clean);
            save();
            return toEntry(root, node, clean);
        }
        if (method === "POST" && (barePath === "/files/file" || barePath === "/files/folder")) {
            requirePermission("files:create");
            const isFolder = barePath === "/files/folder";
            const root = findRoot(body && body.root);
            const {node: parent, path: clean} = resolvePath(root, body && body.path);
            if (parent.type !== "folder") failFiles(400, "not_a_folder", `Not a folder: ${clean}`, clean);
            const name = validateName(body && body.name);
            const children = parent.children || (parent.children = []);
            if (children.some((n) => n.name === name)) {
                failFiles(409, "already_exists", `Already exists: ${name}`, clean ? `${clean}/${name}` : name);
            }
            const node = isFolder
                ? {name, type: "folder", size: 0, modified_at: nowIso(),
                   permissions_text: "rwxr-xr-x", children: []}
                : {name, type: "file", size: 0, modified_at: nowIso(),
                   permissions_text: "rw-r--r--", content: ""};
            children.push(node);
            const entryPath = clean ? `${clean}/${name}` : name;
            auditFile(isFolder ? "files.folder.create" : "files.file.create", root, entryPath);
            save();
            return toEntry(root, node, entryPath);
        }
        if (method === "POST" && barePath === "/files/upload") {
            requirePermission("files:create");
            const form = body;
            const root = findRoot(form && form.get ? form.get("root") : null);
            const {node: parent, path: clean} = resolvePath(root, form && form.get ? form.get("path") : "");
            if (parent.type !== "folder") failFiles(400, "not_a_folder", `Not a folder: ${clean}`, clean);
            const overwrite = form && form.get && String(form.get("overwrite")) === "true";
            const uploadedFiles = form && form.getAll ? form.getAll("files") : [];
            const children = parent.children || (parent.children = []);
            const uploaded = [];
            const errors = [];
            uploadedFiles.forEach((file, index) => {
                const name = String((file && file.name) || "").trim();
                const entryPath = clean ? `${clean}/${name}` : name;
                if (index >= filesState.limits.max_files_per_upload) {
                    errors.push({name, code: "file_too_large",
                        message: `More than ${filesState.limits.max_files_per_upload} files in one upload`});
                    return;
                }
                try {
                    validateName(name);
                } catch (err) {
                    errors.push({name, code: (err.detail && err.detail.code) || "invalid_name",
                        message: err.message});
                    return;
                }
                if ((file.size || 0) > filesState.limits.max_upload_bytes) {
                    errors.push({name, code: "file_too_large",
                        message: `${name} is larger than ${filesState.limits.max_upload_bytes} bytes`});
                    return;
                }
                const existing = children.find((n) => n.name === name);
                if (existing && !overwrite) {
                    errors.push({name, code: "already_exists", message: `Already exists: ${name}`});
                    return;
                }
                if (existing && existing.type === "folder") {
                    errors.push({name, code: "already_exists", message: `A folder already exists: ${name}`});
                    return;
                }
                const ext = name.split(".").pop().toLowerCase();
                const node = existing || {name, type: "file", permissions_text: "rw-r--r--"};
                node.type = "file";
                node.size = file.size || 0;
                node.modified_at = nowIso();
                // Demo metadata only: text uploads keep placeholder
                // content so edit/download visibly work afterwards.
                node.content = TEXT_EXTS.has(ext) ? `Uploaded in demo: ${name}\n` : undefined;
                if (!existing) children.push(node);
                uploaded.push(toEntry(root, node, entryPath));
                auditFile("files.file.upload", root, entryPath);
            });
            save();
            return {uploaded, errors};
        }
        if (method === "POST" && barePath === "/files/rename") {
            requirePermission("files:update");
            const root = findRoot(body && body.root);
            const {node, parentChildren, path: clean} = resolvePath(root, body && body.path);
            if (!parentChildren) failFiles(400, "invalid_name", "The root itself cannot be renamed", clean);
            const newName = validateName(body && body.new_name);
            if (parentChildren.some((n) => n !== node && n.name === newName)) {
                failFiles(409, "already_exists", `Already exists: ${newName}`, clean);
            }
            const parentPath = clean.split("/").slice(0, -1).join("/");
            node.name = newName;
            node.modified_at = nowIso();
            const entryPath = parentPath ? `${parentPath}/${newName}` : newName;
            auditFile("files.entry.rename", root, entryPath);
            save();
            return toEntry(root, node, entryPath);
        }
        if (method === "DELETE" && barePath === "/files/entry") {
            requirePermission("files:delete");
            const root = findRoot(query.get("root"));
            const {node, parentChildren, name, path: clean} = resolvePath(root, query.get("path"));
            if (!parentChildren) failFiles(400, "invalid_name", "The root itself cannot be deleted", clean);
            const recursive = query.get("recursive") === "true";
            if (node.type === "folder" && (node.children || []).length > 0 && !recursive) {
                failFiles(409, "folder_not_empty", `Folder is not empty: ${clean}`, clean);
            }
            const index = parentChildren.findIndex((n) => n.name === name);
            if (index >= 0) parentChildren.splice(index, 1);
            auditFile("files.entry.delete", root, clean);
            save();
            return {deleted: true, path: clean};
        }
        if (method === "GET" && barePath === "/files/download") {
            requirePermission("files:download");
            const root = findRoot(query.get("root"));
            const {node, path: clean} = resolvePath(root, query.get("path"));
            if (node.type !== "file") failFiles(400, "not_a_file", `Not a file: ${clean}`, clean);
            auditFile("files.file.download", root, clean);
            save();
            // api.js getBlob turns this into the downloaded Blob.
            return {blob: new Blob([node.content != null ? node.content : `Demo file: ${node.name}\n`],
                {type: "application/octet-stream"})};
        }
        fail(404, `Demo API has no route ${method} ${path}`);
    }

    // ---- SSL (SSL round) -------------------------------------------------
    // The panel's own HTTPS certificate. ssl:read opens the page,
    // ssl:apply requests / renews / uploads a certificate,
    // ssl:settings owns the toggles. The private key is accepted and
    // discarded — never stored, never returned, never audited.
    if (parts[0] === "ssl") {
        if (!db.ssl) db.ssl = seed().ssl;
        const ssl = db.ssl;
        const sslStatus = () => {
            const notAfter = ssl.not_after ? new Date(ssl.not_after).getTime() : null;
            const daysLeft = notAfter == null ? null
                : Math.floor((notAfter - Date.now()) / 86400000);
            return {
                domain: ssl.domain, sans: ssl.sans, issuer: ssl.issuer,
                not_before: ssl.not_before, not_after: ssl.not_after,
                days_left: daysLeft,
                expired: daysLeft != null && daysLeft < 0,
                type: ssl.type,
                auto_renew: !!ssl.auto_renew,
                force_https: !!ssl.force_https,
                hsts: !!ssl.hsts,
            };
        };
        const issueLetsEncrypt = () => {
            ssl.type = "letsencrypt";
            ssl.issuer = "Let's Encrypt";
            ssl.not_before = new Date().toISOString();
            ssl.not_after = isoDaysFromNow(90);
        };

        if (method === "GET" && barePath === "/ssl/status") {
            requirePermission("ssl:read");
            return sslStatus();
        }
        if (method === "POST" && barePath === "/ssl/letsencrypt") {
            requirePermission("ssl:apply");
            const email = body && body.email ? String(body.email).trim() : "";
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                fail(400, "Invalid email address");
            }
            issueLetsEncrypt();
            logAudit("ssl.letsencrypt", "ssl_certificate", ssl.domain,
                {domain: ssl.domain, type: "letsencrypt"});
            save();
            return {ok: true, ...sslStatus()};
        }
        if (method === "POST" && barePath === "/ssl/renew") {
            requirePermission("ssl:apply");
            if (ssl.type === "none") fail(400, "No certificate to renew");
            if (ssl.type === "letsencrypt") issueLetsEncrypt();
            else {
                ssl.not_before = new Date().toISOString();
                ssl.not_after = isoDaysFromNow(365);
            }
            logAudit("ssl.renew", "ssl_certificate", ssl.domain,
                {domain: ssl.domain, type: ssl.type});
            save();
            return {ok: true, ...sslStatus()};
        }
        if (method === "POST" && barePath === "/ssl/custom") {
            requirePermission("ssl:apply");
            const certPem = String((body && body.cert_pem) || "");
            const keyPem = String((body && body.key_pem) || "");
            const chainPem = String((body && body.chain_pem) || "");
            if (!certPem.includes("-----BEGIN CERTIFICATE-----")) {
                fail(400, "Invalid certificate PEM");
            }
            if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(keyPem)) {
                fail(400, "Invalid private key PEM");
            }
            if (chainPem.trim() && !chainPem.includes("-----BEGIN CERTIFICATE-----")) {
                fail(400, "Invalid certificate chain PEM");
            }
            ssl.type = "custom";
            ssl.issuer = "Custom CA (demo)";
            ssl.not_before = new Date().toISOString();
            ssl.not_after = isoDaysFromNow(365);
            logAudit("ssl.custom_upload", "ssl_certificate", ssl.domain,
                {domain: ssl.domain, type: "custom"});
            save();
            return {ok: true, ...sslStatus()};
        }
        if (method === "PUT" && barePath === "/ssl/settings") {
            requirePermission("ssl:settings");
            const before = {auto_renew: !!ssl.auto_renew, force_https: !!ssl.force_https, hsts: !!ssl.hsts};
            ssl.auto_renew = !!(body && body.auto_renew);
            ssl.force_https = !!(body && body.force_https);
            ssl.hsts = !!(body && body.hsts);
            logAudit("ssl.settings.update", "ssl_settings", null,
                {before, after: {auto_renew: ssl.auto_renew, force_https: ssl.force_https, hsts: ssl.hsts}});
            save();
            return {ok: true, ...sslStatus()};
        }
    }

    // ---- Finance (2026-12-15): orders/invoices/transactions/reports
    if (["orders", "invoices", "transactions", "financial-reports", "customer-services", "email-logs"].includes(parts[0])) {
        if (!Array.isArray(db.orders)) {
            const fresh = seed();
            for (const key of ["orders", "invoices", "transactions", "customerServices", "emailLogs",
                "nextOrderId", "nextInvoiceId", "nextTransactionId", "nextServiceId", "nextEmailLogId"]) {
                db[key] = fresh[key];
            }
        }
        const custName = (id) => {
            const c = (db.customers || []).find((x) => x.id === id);
            return c ? (c.company_name || c.full_name) : null;
        };
        const groupDiscount = (customerId) => {
            const c = (db.customers || []).find((x) => x.id === customerId);
            const g = c && (db.customer_groups || []).find((x) => x.id === c.group_id);
            return g ? Number(g.discount_percent || 0) : 0;
        };
        const resolveItems = (raw) => (raw || []).map((item, index) => {
            let product = null;
            let period = null;
            if (item.product_id) product = (db.products || []).find((p) => p.id === item.product_id);
            if (item.period_id && product) period = (product.periods || []).find((p) => p.id === item.period_id);
            return {
                id: index + 1,
                product_id: product ? product.id : (item.product_id || null),
                period_id: period ? period.id : (item.period_id || null),
                product_name: item.product_name || (product ? product.name : ""),
                period_label: item.period_label || (period ? (period.label || period.cycle) : null),
                cycle: period ? period.cycle : null,
                duration_days: period ? period.duration_days : null,
                quantity: Math.max(1, Number(item.quantity) || 1),
                unit_price: item.unit_price != null ? Number(item.unit_price) : (period ? period.price : 0),
                license_id: null, service_id: null,
            };
        });
        const withTotals = (row) => {
            const items = row.items.map((i) => ({...i, line_total: i.quantity * i.unit_price}));
            const subtotal = items.reduce((s, i) => s + i.line_total, 0);
            const discount = Math.round(subtotal * Number(row.discount_percent || 0) / 100);
            return {...row, items, subtotal, discount_amount: discount,
                total: subtotal - discount, customer_name: custName(row.customer_id)};
        };
        const paginate = (list) => {
            const skip = Number(query.get("skip") || 0);
            const limit = Number(query.get("limit") || 50);
            return list.slice(skip, skip + limit);
        };
        const markPaid = (order) => {
            if (order.payment_status === "paid") return order;
            order.payment_status = "paid";
            order.status = "paid";
            order.paid_at = new Date().toISOString();
            for (const item of order.items) {
                for (let n = 0; n < item.quantity; n += 1) {
                    const product = (db.products || []).find((p) => p.id === item.product_id);
                    let licenseKey = null;
                    if (product && (product.product_type || "license") === "license") {
                        const prefix = product.key_prefix || "LIC";
                        const length = product.license_key_length || 5;
                        licenseKey = `${prefix}-${Math.random().toString(36).slice(2, 2 + length).toUpperCase()}`;
                        if (item.license_id == null) item.license_id = db.nextServiceId;
                    }
                    const service = {
                        id: db.nextServiceId++, customer_id: order.customer_id,
                        order_id: order.id, product_id: item.product_id,
                        license_id: item.license_id, license_key: licenseKey,
                        name: item.product_name, period_label: item.period_label,
                        status: "active", starts_at: new Date().toISOString(),
                        expires_at: item.duration_days
                            ? new Date(Date.now() + item.duration_days * 86400000).toISOString() : null,
                        created_at: new Date().toISOString(),
                    };
                    db.customerServices.push(service);
                    if (item.service_id == null) item.service_id = service.id;
                }
            }
            return order;
        };

        if (parts[0] === "orders") {
            const collection = db.orders;
            if (method === "GET" && parts.length === 1) {
                requirePermission("orders:read");
                let list = [...collection].sort((a, b) => b.id - a.id);
                if (query.get("customer_id")) list = list.filter((r) => r.customer_id === Number(query.get("customer_id")));
                if (query.get("status")) list = list.filter((r) => r.status === query.get("status"));
                if (query.get("payment_status")) list = list.filter((r) => r.payment_status === query.get("payment_status"));
                if (query.get("search")) {
                    const term = query.get("search").toLowerCase();
                    list = list.filter((r) => JSON.stringify(r).toLowerCase().includes(term)
                        || String(custName(r.customer_id) || "").toLowerCase().includes(term));
                }
                return paginate(list).map(withTotals);
            }
            if (method === "POST" && parts.length === 1) {
                requirePermission("orders:create");
                const items = resolveItems(body && body.items);
                if (items.length === 0) fail(400, "سفارش باید حداقل یک قلم داشته باشد.");
                const row = {
                    id: db.nextOrderId++,
                    customer_id: body.customer_id, items,
                    discount_percent: body.discount_percent != null
                        ? Number(body.discount_percent) : groupDiscount(body.customer_id),
                    notes: body.notes || null, currency: db.settings.system_currency || "toman",
                    status: body.status || "pending",
                    payment_status: "unpaid", paid_at: null,
                    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
                };
                row.number = `ORD-${String(row.id).padStart(6, "0")}`;
                collection.push(row);
                if (["paid", "active", "completed"].includes(row.status)) markPaid(row);
                logAudit("order.create", "order", row.id, {});
                save();
                return withTotals(row);
            }
            const row = collection.find((r) => r.id === Number(parts[1]));
            if (!row) fail(404, "سفارش یافت نشد.");
            if (method === "GET" && parts.length === 2) {
                requirePermission("orders:read");
                return withTotals(row);
            }
            if (method === "PUT" && parts.length === 2) {
                requirePermission("orders:update");
                if (body && body.items) row.items = resolveItems(body.items);
                if (body && body.discount_percent != null) row.discount_percent = Number(body.discount_percent);
                if (body && "notes" in body) row.notes = body.notes;
                if (body && body.customer_id) row.customer_id = body.customer_id;
                row.updated_at = new Date().toISOString();
                if (body && body.status) {
                    if (["paid", "active", "completed"].includes(body.status)) markPaid(row);
                    row.status = body.status;
                }
                save();
                return withTotals(row);
            }
            if (method === "DELETE" && parts.length === 2) {
                requirePermission("orders:delete");
                const index = collection.indexOf(row);
                collection.splice(index, 1);
                save();
                return {message: "Deleted successfully"};
            }
            if (method === "POST" && parts[2] === "mark-paid") {
                requirePermission("orders:update");
                markPaid(row);
                save();
                return withTotals(row);
            }
            if (method === "POST" && parts[2] === "cancel") {
                requirePermission("orders:update");
                row.status = "cancelled";
                save();
                return withTotals(row);
            }
        }
        if (parts[0] === "customer-services" && method === "GET") {
            requirePermission("orders:read");
            let list = [...db.customerServices].sort((a, b) => b.id - a.id);
            if (query.get("customer_id")) list = list.filter((s) => s.customer_id === Number(query.get("customer_id")));
            if (query.get("status")) list = list.filter((s) => s.status === query.get("status"));
            return paginate(list);
        }
        if (parts[0] === "invoices") {
            const publicInvoice = (invoice) => ({...invoice, customer_name: custName(invoice.customer_id),
                order_number: invoice.order_id
                    ? ((db.orders.find((o) => o.id === invoice.order_id) || {}).number || null) : null});
            if (method === "GET" && parts.length === 1) {
                requirePermission("invoices:read");
                let list = [...db.invoices].sort((a, b) => b.id - a.id);
                if (query.get("kind")) list = list.filter((i) => i.kind === query.get("kind"));
                if (query.get("status")) list = list.filter((i) => i.status === query.get("status"));
                if (query.get("customer_id")) list = list.filter((i) => i.customer_id === Number(query.get("customer_id")));
                if (query.get("order_id")) list = list.filter((i) => i.order_id === Number(query.get("order_id")));
                if (query.get("search")) {
                    const term = query.get("search").toLowerCase();
                    list = list.filter((i) => i.serial.toLowerCase().includes(term)
                        || String(custName(i.customer_id) || "").toLowerCase().includes(term));
                }
                return paginate(list).map(publicInvoice);
            }
            if (method === "POST" && parts.length === 1) {
                requirePermission("invoices:create");
                const kind = (body && body.kind) || "general";
                const order = body && body.order_id
                    ? db.orders.find((o) => o.id === body.order_id) : null;
                const customerId = (body && body.customer_id) || (order && order.customer_id);
                const customer = (db.customers || []).find((c) => c.id === customerId);
                if (!customer) fail(404, "کاربر یافت نشد.");
                if (kind === "official") {
                    const group = (db.customer_groups || []).find((g) => g.id === customer.group_id);
                    // Any level OFF disables (global OR group OR user).
                    const allowed = db.settings.official_invoice_enabled !== "off"
                        && customer.official_invoice_allowed !== false
                        && (!group || group.official_invoice_allowed !== false);
                    if (!allowed) fail(403, "صدور فاکتور رسمی برای این کاربر غیرفعال است.");
                }
                const rawItems = body && body.items ? resolveItems(body.items)
                    : (order ? resolveItems(order.items) : []);
                if (!rawItems.length) fail(400, "فاکتور باید حداقل یک قلم داشته باشد.");
                const discountPercent = body && body.discount_percent != null
                    ? Number(body.discount_percent)
                    : (order ? order.discount_percent : groupDiscount(customerId));
                const subtotal = rawItems.reduce((s, i) => s + i.quantity * i.unit_price, 0);
                const discount = Math.round(subtotal * discountPercent / 100);
                const vatPercent = body && body.vat_percent != null ? Number(body.vat_percent)
                    : (kind === "official" ? Number(db.settings.vat_percent || 10) : 0);
                const vat = Math.round((subtotal - discount) * vatPercent / 100);
                const number = Math.max(0, ...db.invoices.filter((i) => i.kind === kind).map((i) => i.number)) + 1;
                const prefix = {proforma: "PF", general: "INV", official: "OFF"}[kind];
                const legal = customer.customer_type === "legal";
                const invoice = {
                    id: db.nextInvoiceId++, kind, number, serial: `${prefix}-${number}`,
                    order_id: order ? order.id : null, customer_id: customerId,
                    status: order && order.payment_status === "paid" && kind !== "proforma" ? "paid" : "unpaid",
                    subtotal, discount_amount: discount, vat_percent: vatPercent,
                    vat_amount: vat, total: subtotal - discount + vat,
                    currency: db.settings.system_currency || "toman",
                    seller: {
                        name: db.settings.seller_name || db.settings.site_name_fa || "",
                        economic_code: db.settings.seller_economic_code || "",
                        national_id: db.settings.seller_national_id || "",
                        register_number: db.settings.seller_register_number || "",
                        province: db.settings.seller_province || "",
                        county: db.settings.seller_county || "",
                        city: db.settings.seller_city || "",
                        address: db.settings.seller_address || "",
                        postal_code: db.settings.seller_postal_code || "",
                        phone: db.settings.seller_phone || "",
                    },
                    buyer: {
                        name: legal && customer.company_name ? customer.company_name : customer.full_name,
                        customer_type: customer.customer_type || "natural",
                        province: customer.province, county: customer.county,
                        city: customer.city, address: customer.address,
                        economic_code: legal ? customer.economic_code : null,
                        postal_code: customer.postal_code,
                        national_id: legal ? customer.legal_national_code : customer.national_code,
                        register_number: legal ? customer.company_register_number : null,
                        phone: customer.mobile, email: customer.email,
                    },
                    notes: (body && body.notes) || db.settings.invoice_notes || null,
                    validity_days: kind === "proforma"
                        ? Number((body && body.validity_days) || db.settings.proforma_validity_days || 7) : null,
                    due_date: null, paid_at: null, amount_in_words: "",
                    items: rawItems.map((i, index) => {
                        const line = i.quantity * i.unit_price;
                        const share = subtotal ? line / subtotal : 0;
                        const lineDiscount = Math.round(discount * share);
                        const lineVat = Math.round(vat * share);
                        return {id: index + 1,
                            description: i.product_name + (i.period_label ? ` — ${i.period_label}` : ""),
                            quantity: i.quantity, unit_price: i.unit_price,
                            discount_amount: lineDiscount, vat_amount: lineVat,
                            total: line - lineDiscount + lineVat, line_total: line};
                    }),
                    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
                };
                db.invoices.push(invoice);
                logAudit("invoice.create", "invoice", invoice.id, {serial: invoice.serial});
                save();
                return publicInvoice(invoice);
            }
            const invoice = db.invoices.find((i) => i.id === Number(parts[1]));
            if (!invoice) fail(404, "فاکتور یافت نشد.");
            if (method === "GET" && parts.length === 2) {
                requirePermission("invoices:read");
                return publicInvoice(invoice);
            }
            if (method === "PUT" && parts.length === 2) {
                requirePermission("invoices:update");
                if (body && body.status) {
                    invoice.status = body.status;
                    invoice.paid_at = body.status === "paid" ? new Date().toISOString() : null;
                }
                if (body && "notes" in body) invoice.notes = body.notes;
                save();
                return publicInvoice(invoice);
            }
            if (method === "DELETE" && parts.length === 2) {
                requirePermission("invoices:delete");
                db.invoices = db.invoices.filter((i) => i.id !== invoice.id);
                save();
                return {message: "Invoice deleted successfully"};
            }
            if (method === "POST" && parts[2] === "send-email") {
                requirePermission("invoices:update");
                const customer = (db.customers || []).find((c) => c.id === invoice.customer_id);
                if (!customer || !customer.email) fail(400, "برای این کاربر ایمیلی ثبت نشده است.");
                db.emailLogs.push({id: db.nextEmailLogId++, customer_id: customer.id,
                    recipient: customer.email, subject: `فاکتور ${invoice.serial}`,
                    body: "", status: "sent", error: null,
                    created_at: new Date().toISOString()});
                save();
                return {sent: true, error: null};
            }
            if (method === "GET" && parts[2] === "pdf") {
                requirePermission("invoices:read");
                fail(400, "دانلود PDF در نسخه نمایشی در دسترس نیست.");
            }
        }
        if (parts[0] === "transactions") {
            if (method === "GET" && parts.length === 1) {
                requirePermission("finance:read");
                let list = [...db.transactions].sort((a, b) => b.id - a.id);
                if (query.get("kind")) list = list.filter((t) => t.kind === query.get("kind"));
                if (query.get("customer_id")) list = list.filter((t) => t.customer_id === Number(query.get("customer_id")));
                if (query.get("order_id")) list = list.filter((t) => t.order_id === Number(query.get("order_id")));
                if (query.get("invoice_id")) list = list.filter((t) => t.invoice_id === Number(query.get("invoice_id")));
                if (query.get("search")) {
                    const term = query.get("search").toLowerCase();
                    list = list.filter((t) => JSON.stringify(t).toLowerCase().includes(term));
                }
                return paginate(list).map((t) => ({...t, customer_name: custName(t.customer_id)}));
            }
            if (method === "POST" && parts.length === 1) {
                requirePermission("finance:write");
                const tx = {id: db.nextTransactionId++, kind: body.kind,
                    amount: Number(body.amount) || 0,
                    currency: db.settings.system_currency || "toman",
                    customer_id: body.customer_id || null, order_id: body.order_id || null,
                    invoice_id: body.invoice_id || null, method: body.method || null,
                    reference: body.reference || null, description: body.description || null,
                    occurred_at: body.occurred_at || new Date().toISOString(),
                    created_at: new Date().toISOString()};
                db.transactions.push(tx);
                save();
                return {...tx, customer_name: custName(tx.customer_id)};
            }
            if (method === "DELETE" && parts.length === 2) {
                requirePermission("finance:write");
                db.transactions = db.transactions.filter((t) => t.id !== Number(parts[1]));
                save();
                return {message: "Transaction deleted successfully"};
            }
        }
        if (parts[0] === "financial-reports" && method === "GET") {
            requirePermission("reports:read");
            const granularity = query.get("granularity") || "month";
            const yearFilter = query.get("year") ? Number(query.get("year")) : null;
            const buckets = {};
            const jalaliOf = (iso) => {
                const d = new Date(iso);
                const partsFa = new Intl.DateTimeFormat("fa-IR-u-nu-latn", {
                    year: "numeric", month: "numeric", day: "numeric",
                }).formatToParts(d);
                const get = (type) => Number(partsFa.find((p) => p.type === type).value);
                return {jy: get("year"), jm: get("month"), jd: get("day")};
            };
            for (const order of db.orders.filter((o) => o.status !== "cancelled")) {
                const {jy, jm, jd} = jalaliOf(order.paid_at || order.created_at);
                if (yearFilter && jy !== yearFilter) continue;
                let key = `${jy}`;
                if (granularity === "quarter") key = `${jy} Q${Math.floor((jm - 1) / 3) + 1}`;
                else if (granularity === "month") key = `${jy}/${String(jm).padStart(2, "0")}`;
                else if (granularity === "week") key = `${jy} W${Math.ceil(((jm - 1) * 30 + jd) / 7)}`;
                else if (granularity === "day") key = `${jy}/${String(jm).padStart(2, "0")}/${String(jd).padStart(2, "0")}`;
                const total = withTotals(order).total;
                const bucket = buckets[key] || (buckets[key] = {key, year: jy, orders: 0,
                    paid_orders: 0, unpaid_orders: 0, revenue: 0, paid_amount: 0, unpaid_amount: 0});
                bucket.orders += 1;
                bucket.revenue += total;
                if (order.payment_status === "paid") { bucket.paid_orders += 1; bucket.paid_amount += total; }
                else { bucket.unpaid_orders += 1; bucket.unpaid_amount += total; }
            }
            const rows = Object.values(buckets).sort((a, b) => a.key.localeCompare(b.key));
            const txIncome = db.transactions.filter((t) => t.kind === "income")
                .reduce((s, t) => s + t.amount, 0);
            const txExpense = db.transactions.filter((t) => t.kind !== "income")
                .reduce((s, t) => s + t.amount, 0);
            return {granularity, year: yearFilter,
                currency: db.settings.system_currency || "toman", rows,
                totals: {orders: rows.reduce((s, r) => s + r.orders, 0),
                    paid_orders: rows.reduce((s, r) => s + r.paid_orders, 0),
                    unpaid_orders: rows.reduce((s, r) => s + r.unpaid_orders, 0),
                    revenue: rows.reduce((s, r) => s + r.revenue, 0),
                    paid_amount: rows.reduce((s, r) => s + r.paid_amount, 0),
                    unpaid_amount: rows.reduce((s, r) => s + r.unpaid_amount, 0),
                    transaction_income: txIncome, transaction_expense: txExpense},
                years: [...new Set(db.orders.map((o) => jalaliOf(o.paid_at || o.created_at).jy))].sort().reverse()};
        }
        if (parts[0] === "email-logs" && method === "GET") {
            requirePermission("customers:read");
            let list = [...db.emailLogs].sort((a, b) => b.id - a.id);
            if (query.get("customer_id")) list = list.filter((e) => e.customer_id === Number(query.get("customer_id")));
            return paginate(list);
        }
    }

    // ---- Customers (کاربران, Reza 2026-12-15) ---------------------------
    // Demo parity for /customers/*: CRUD + groups + filters, postal
    // + legal-identity lookups (Jibit gates; inactive company
    // registration rejected), mobile OTP (demo code 123456) then
    // Shahkar, email verification, password + TOTP provisioning.
    // Categorized permissions, default none (admin "*" passes).
    if (parts[0] === "customers") {
        if (!Array.isArray(db.customers)) { const fresh = seed(); db.customers = fresh.customers; db.customer_groups = fresh.customer_groups; db.nextCustomerId = fresh.nextCustomerId; db.nextCustomerGroupId = fresh.nextCustomerGroupId; }
        const publicCustomer = (c) => {
            const { _otp_code, _email_code, _email_token, _totp_secret, ...rest } = c;
            const group = (db.customer_groups || []).find((g) => g.id === c.group_id);
            let age = null;
            if (c.birth_date) {
                const birth = new Date(`${c.birth_date}T00:00:00`);
                const today = new Date();
                age = today.getFullYear() - birth.getFullYear();
                if (today.getMonth() < birth.getMonth() || (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())) age -= 1;
                if (age < 0) age = null;
            }
            return {customer_type: "natural", legal_national_code: null, economic_code: null, company_name: null, company_state: null, ...rest, age, group_name: group ? group.name : null};
        };
        const publicGroup = (g) => ({
            ...g,
            customers_count: db.customers.filter((c) => c.group_id === g.id).length,
        });
        const findCustomer = (id) => {
            const customer = db.customers.find((c) => c.id === Number(id));
            if (!customer) fail(404, "کاربر یافت نشد.");
            return customer;
        };
        const normalizeMobile = (value) => {
            if (value == null || !String(value).trim()) return null;
            let v = String(value).replace(/[\s-]/g, "").replace("+", "");
            if (v.startsWith("0098")) v = `0${v.slice(4)}`;
            else if (v.startsWith("98") && v.length === 12) v = `0${v.slice(2)}`;
            if (!/^09\d{9}$/.test(v)) fail(400, "شماره موبایل معتبر نیست.");
            return v;
        };
        const applyCustomerFields = (customer, data, creating) => {
            const fields = ["full_name", "father_name", "birth_date", "national_code", "status", "postal_code", "province", "county", "city", "village", "district", "street", "plaque", "floor", "address", "notes"];
            for (const field of fields) {
                if (field in data) customer[field] = data[field] === "" ? null : data[field];
            }
            if (creating && !(customer.full_name || "").trim()) fail(400, "نام و نام خانوادگی الزامی است.");
            if (customer.status && !["active", "inactive", "suspended"].includes(customer.status)) fail(400, "وضعیت کاربر معتبر نیست.");
            if ("group_id" in data) customer.group_id = data.group_id == null || data.group_id === "" ? null : Number(data.group_id);
            if ("permissions" in data && data.permissions) customer.permissions = {...data.permissions};
            if ("official_invoice_allowed" in data) customer.official_invoice_allowed = data.official_invoice_allowed;
            if ("email" in data) {
                const email = data.email ? String(data.email).trim().toLowerCase() : null;
                if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, "ایمیل معتبر نیست.");
                if (email !== customer.email) { customer.email = email; customer.email_verified = false; customer.email_verified_at = null; }
            }
            if ("mobile" in data) {
                const mobile = normalizeMobile(data.mobile);
                if (mobile !== customer.mobile) {
                    customer.mobile = mobile;
                    customer.mobile_verified = false;
                    customer.mobile_verified_at = null;
                    customer.shahkar_status = "not_checked";
                    customer.shahkar_matched = null;
                    customer.shahkar_checked_at = null;
                    customer.shahkar_message = null;
                }
            }
            if ("customer_type" in data && data.customer_type != null) {
                if (!["natural", "legal"].includes(data.customer_type)) fail(400, "نوع کاربر معتبر نیست.");
                customer.customer_type = data.customer_type;
            }
            if (!customer.customer_type) customer.customer_type = "natural";
            const companyFields = ["legal_national_code", "economic_code", "company_name", "company_register_number", "company_register_date", "company_registration_unit", "company_type", "company_state", "company_address", "company_total_stock", "company_signature_authority", "company_province", "company_city", "company_postal_code", "company_checked_at"];
            if (customer.customer_type === "legal") {
                const priorCode = customer.legal_national_code;
                const priorState = customer.company_state;
                const priorCheckedAt = customer.company_checked_at;
                for (const field of companyFields) {
                    // State + checked-at are lookup provenance, never
                    // taken from the request body (backend parity).
                    if (field === "company_state" || field === "company_checked_at") continue;
                    if (field in data) customer[field] = data[field] === "" ? null : data[field];
                }
                if (customer.legal_national_code) customer.legal_national_code = String(customer.legal_national_code).replace(/[\s-]/g, "");
                if (customer.economic_code) customer.economic_code = String(customer.economic_code).replace(/[\s-]/g, "");
                if (!customer.legal_national_code) fail(400, "شناسه ملی شرکت الزامی است.");
                if (!/^\d{11}$/.test(customer.legal_national_code)) fail(400, "شناسه ملی شرکت معتبر نیست.");
                if (!customer.economic_code) fail(400, "شناسه مالیاتی شرکت (کد اقتصادی) الزامی است.");
                if (!customer.company_name) fail(400, "نام شرکت الزامی است؛ ابتدا استعلام اطلاعات حقوقی را انجام دهید.");
                const lookups = (db.legal_lookups || []).filter((l) => l.code === customer.legal_national_code);
                const latest = lookups[lookups.length - 1];
                if (latest) {
                    customer.company_state = latest.state;
                    customer.company_checked_at = latest.checked_at;
                } else if (!creating && priorCode === customer.legal_national_code && priorCheckedAt && priorState) {
                    customer.company_state = priorState;
                    customer.company_checked_at = priorCheckedAt;
                } else {
                    fail(400, "برای این شرکت استعلام اطلاعات حقوقی ثبت نشده است؛ ابتدا استعلام را انجام دهید. وضعیت شرکت فقط از نتیجه استعلام ثبت می‌شود و دستی قابل ثبت نیست.");
                }
                if (!customer.company_state) fail(400, "وضعیت شرکت مشخص نیست؛ ابتدا استعلام اطلاعات حقوقی را انجام دهید.");
                if (String(customer.company_state).trim() !== "فعال") fail(400, `وضعیت شرکت «فعال» نیست (وضعیت فعلی: ${customer.company_state})؛ ثبت کاربر حقوقی برای شرکت غیرفعال ممکن نیست.`);
            } else {
                for (const field of companyFields) customer[field] = null;
            }
            for (const field of ["email", "mobile", "national_code", "legal_national_code", "economic_code"]) {
                if (customer[field] && db.customers.some((c) => c.id !== customer.id && c[field] === customer[field])) {
                    fail(409, "کاربری با این مشخصات از قبل وجود دارد.");
                }
            }
            customer.updated_at = new Date().toISOString();
        };

        if (method === "GET" && barePath === "/customers/groups") {
            requirePermission("customers:read");
            return db.customer_groups.map(publicGroup);
        }
        if (method === "POST" && barePath === "/customers/groups") {
            requirePermission("customers:create");
            const name = String((body && body.name) || "").trim();
            if (!name) fail(400, "نام گروه الزامی است.");
            if (db.customer_groups.some((g) => g.name === name)) fail(409, "گروهی با این نام از قبل وجود دارد.");
            const group = {id: db.nextCustomerGroupId++, name, description: (body && body.description) || null, discount_percent: Number((body && body.discount_percent) || 0), official_invoice_allowed: !body || body.official_invoice_allowed !== false, created_at: new Date().toISOString(), updated_at: new Date().toISOString()};
            db.customer_groups.push(group);
            logAudit("customer_group.create", "customer_group", group.id, {name});
            save();
            return publicGroup(group);
        }
        if (parts[1] === "groups" && parts[2]) {
            const group = db.customer_groups.find((g) => g.id === Number(parts[2]));
            if (!group) fail(404, "گروه یافت نشد.");
            if (method === "PUT") {
                requirePermission("customers:update");
                if (body && body.name != null) group.name = String(body.name).trim();
                if (body && "description" in body) group.description = body.description || null;
                if (body && body.discount_percent != null) group.discount_percent = Number(body.discount_percent);
                if (body && body.official_invoice_allowed != null) group.official_invoice_allowed = !!body.official_invoice_allowed;
                group.updated_at = new Date().toISOString();
                logAudit("customer_group.update", "customer_group", group.id, {name: group.name});
                save();
                return publicGroup(group);
            }
            if (method === "DELETE") {
                requirePermission("customers:delete");
                db.customers.forEach((c) => { if (c.group_id === group.id) c.group_id = null; });
                db.customer_groups = db.customer_groups.filter((g) => g.id !== group.id);
                logAudit("customer_group.delete", "customer_group", group.id, {name: group.name});
                save();
                return {message: "Customer group deleted successfully"};
            }
        }
        if (method === "POST" && barePath === "/customers/postal-lookup") {
            if (!userHasPermission("customers:create") && !userHasPermission("customers:update")) {
                fail(403, "Permission 'customers:create' or 'customers:update' required");
            }
            requirePermission("jibit:query");
            if (db.settings.feature_jibit_enabled === "off") {
                fail(403, "سیستم استعلام جیبیت غیرفعال است.", {code: "feature_disabled", feature: "jibit", message: "سیستم استعلام جیبیت غیرفعال است. مدیر اصلی می‌تواند آن را از تنظیمات ← امنیت فعال کند."});
            }
            const code = String((body && body.postal_code) || "").replace(/[\s-]/g, "");
            if (!/^\d{10}$/.test(code)) fail(400, "کدپستی باید ۱۰ رقم باشد.");
            logAudit("customer.postal_lookup", "customer", null, {});
            save();
            return {address: {
                postal_code: code, province: "تهران", county: "تهران",
                city: "تهران", village: null, district: "مرکزی",
                street: "خیابان ولیعصر", plaque: "۱۲", floor: "۳",
                address: "تهران، خیابان ولیعصر، پلاک ۱۲، طبقه ۳",
            }, track_id: "demo-postal"};
        }
        if (method === "POST" && barePath === "/customers/email/confirm-token") {
            requirePermission("customers:verify");
            const token = String((body && body.code) || "");
            const customer = db.customers.find((c) => c._email_token && c._email_token === token);
            if (!customer) fail(400, "لینک تأیید ایمیل معتبر نیست یا قبلاً استفاده شده است.");
            delete customer._email_code;
            delete customer._email_token;
            customer.email_verified = true;
            customer.email_verified_at = new Date().toISOString();
            logAudit("customer.email_verify", "customer", customer.id, {method: "token_link"});
            save();
            return {customer: publicCustomer(customer)};
        }
        if (method === "POST" && barePath === "/customers/legal-lookup") {
            if (!userHasPermission("customers:create") && !userHasPermission("customers:update")) {
                fail(403, "Permission 'customers:create' or 'customers:update' required");
            }
            requirePermission("jibit:query");
            if (db.settings.feature_jibit_enabled === "off") {
                fail(403, "سیستم استعلام جیبیت غیرفعال است.", {code: "feature_disabled", feature: "jibit", message: "سیستم استعلام جیبیت غیرفعال است. مدیر اصلی می‌تواند آن را از تنظیمات ← امنیت فعال کند."});
            }
            const code = String((body && body.legal_national_code) || "").replace(/[\s-]/g, "");
            if (!/^\d{11}$/.test(code)) fail(400, "شناسه ملی شرکت معتبر نیست.");
            if (!Array.isArray(db.legal_lookups)) db.legal_lookups = [];
            db.legal_lookups.push({code, state: "فعال", checked_at: new Date().toISOString()});
            logAudit("customer.legal_lookup", "customer", null, {});
            save();
            return {company: {
                legal_national_code: code, economic_code: "411234567890",
                company_name: "شرکت نمونه", company_register_number: "123456",
                company_register_date: "13900101",
                company_registration_unit: "اداره ثبت شرکت‌های تهران",
                company_type: "سهامی خاص", company_state: "فعال",
                company_address: "تهران، خیابان ولیعصر، پلاک ۱۲",
                company_total_stock: "1000000",
                company_signature_authority: "مدیرعامل",
                company_province: "تهران", company_city: "تهران",
                company_postal_code: "1234567890",
                company_checked_at: new Date().toISOString(),
            }, active: true, track_id: "demo-legal"};
        }
        if (method === "GET" && barePath === "/customers") {
            requirePermission("customers:read");
            let list = [...db.customers].sort((a, b) => b.id - a.id);
            const search = (query.get("search") || "").trim().toLowerCase();
            if (search) {
                list = list.filter((c) => [c.full_name, c.father_name, c.email, c.mobile, c.national_code, c.postal_code, c.company_name, c.legal_national_code, c.economic_code]
                    .some((v) => (v || "").toLowerCase().includes(search)));
            }
            if (query.get("customer_type")) list = list.filter((c) => (c.customer_type || "natural") === query.get("customer_type"));
            if (query.get("status")) list = list.filter((c) => c.status === query.get("status"));
            if (query.get("mobile_verified")) list = list.filter((c) => c.mobile_verified === (query.get("mobile_verified") === "true"));
            if (query.get("email_verified")) list = list.filter((c) => c.email_verified === (query.get("email_verified") === "true"));
            if (query.get("group_id")) list = list.filter((c) => c.group_id === Number(query.get("group_id")));
            return paginate(list.map(publicCustomer), query);
        }
        if (method === "POST" && barePath === "/customers") {
            requirePermission("customers:create");
            const customer = {
                id: db.nextCustomerId++, customer_type: "natural",
                legal_national_code: null, economic_code: null,
                company_name: null, company_state: null,
                full_name: "", father_name: null,
                birth_date: null, email: null, mobile: null,
                national_code: null, status: "active", group_id: null,
                postal_code: null, province: null, county: null, city: null,
                village: null, district: null, street: null, plaque: null,
                floor: null, address: null, permissions: {}, notes: null,
                has_password: false, totp_enabled: false,
                backup_codes_remaining: 0, mobile_verified: false,
                mobile_verified_at: null, shahkar_status: "not_checked",
                shahkar_matched: null, shahkar_checked_at: null,
                shahkar_message: null, email_verified: false,
                email_verified_at: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            applyCustomerFields(customer, body || {}, true);
            if (body && body.password) customer.has_password = true;
            db.customers.push(customer);
            logAudit("customer.create", "customer", customer.id, {full_name: customer.full_name});
            save();
            return publicCustomer(customer);
        }
        if (parts[1] && /^\d+$/.test(parts[1])) {
            const customer = findCustomer(parts[1]);
            if (method === "GET" && parts.length === 2) {
                requirePermission("customers:read");
                return publicCustomer(customer);
            }
            if (method === "PUT" && parts.length === 2) {
                requirePermission("customers:update");
                applyCustomerFields(customer, body || {}, false);
                logAudit("customer.update", "customer", customer.id, {full_name: customer.full_name, status: customer.status});
                save();
                return publicCustomer(customer);
            }
            if (method === "DELETE" && parts.length === 2) {
                requirePermission("customers:delete");
                db.customers = db.customers.filter((c) => c.id !== customer.id);
                logAudit("customer.delete", "customer", customer.id, {full_name: customer.full_name});
                save();
                return {message: "Customer deleted successfully"};
            }
            // Security + verification (customers:verify).
            if (method === "POST" && parts[2] === "password") {
                requirePermission("customers:verify");
                if (!body || !body.new_password || body.new_password.length < 8) fail(400, "رمز عبور باید دست‌کم ۸ نویسه باشد.");
                customer.has_password = true;
                logAudit("customer.password_change", "customer", customer.id, {});
                save();
                return publicCustomer(customer);
            }
            if (method === "POST" && parts[2] === "2fa" && parts[3] === "setup") {
                requirePermission("customers:verify");
                customer._totp_secret = "JBSWY3DPEHPK3PXP";
                customer.totp_enabled = false;
                customer.backup_codes_remaining = 0;
                logAudit("customer.2fa_setup", "customer", customer.id, {});
                save();
                return {
                    secret: customer._totp_secret,
                    otpauth_url: `otpauth://totp/LicenseManagerPro:${customer.email || customer.id}?secret=${customer._totp_secret}&issuer=LicenseManagerPro`,
                    qr_data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
                };
            }
            if (method === "POST" && parts[2] === "2fa" && parts[3] === "enable") {
                requirePermission("customers:verify");
                // Demo: any 6-digit code enables (no real TOTP in the mock).
                if (!body || !/^\d{6}$/.test(String(body.code || ""))) fail(400, "کد تأیید دومرحله‌ای درست نیست.");
                customer.totp_enabled = true;
                customer.backup_codes_remaining = 8;
                logAudit("customer.2fa_enable", "customer", customer.id, {});
                save();
                return {customer: publicCustomer(customer),
                        backup_codes: ["DEMO1234", "DEMO5678", "DEMO9012", "DEMO3456", "DEMO7890", "DEMO2345", "DEMO6789", "DEMO0123"]};
            }
            if (method === "POST" && parts[2] === "2fa" && parts[3] === "disable") {
                requirePermission("customers:verify");
                customer.totp_enabled = false;
                customer.backup_codes_remaining = 0;
                delete customer._totp_secret;
                logAudit("customer.2fa_disable", "customer", customer.id, {});
                save();
                return {customer: publicCustomer(customer)};
            }
            if (method === "POST" && parts[2] === "impersonate") {
                requirePermission("customers:read");
                logAudit("customer.impersonate", "customer", customer.id, {});
                save();
                return {message: "ناحیه کاربری مشتری هنوز فعال نشده است؛ این درخواست در تاریخچه فعالیت‌ها ثبت شد.", customer_id: customer.id};
            }
            if (method === "POST" && parts[2] === "mobile" && parts[3] === "send-otp") {
                requirePermission("customers:verify");
                if (!customer.mobile) fail(400, "برای این کاربر شماره موبایلی ثبت نشده است.");
                customer._otp_code = "123456";
                logAudit("customer.mobile_otp_send", "customer", customer.id, {});
                save();
                return {sent: true, expires_in: 300, resend_cooldown_seconds: 60, resends_remaining: 3};
            }
            if (method === "POST" && parts[2] === "mobile" && parts[3] === "confirm") {
                requirePermission("customers:verify");
                if (!customer._otp_code) fail(400, "کد تأییدی برای این کاربر ارسال نشده است.");
                if (String((body && body.code) || "") !== customer._otp_code) fail(400, "کد تأیید درست نیست.");
                delete customer._otp_code;
                customer.mobile_verified = true;
                customer.mobile_verified_at = new Date().toISOString();
                // Shahkar after the correct OTP (demo: matched when a
                // national code exists and Jibit is on + permitted).
                let shahkar;
                if (!customer.national_code) {
                    shahkar = {status: "unavailable", matched: null, message: "کدملی کاربر ثبت نشده است؛ استعلام شاهکار انجام نشد.", checked_at: new Date().toISOString()};
                } else if (db.settings.feature_jibit_enabled === "off" || !userHasPermission("jibit:query")) {
                    shahkar = {status: "unavailable", matched: null, message: "سیستم استعلام جیبیت غیرفعال است؛ استعلام شاهکار انجام نشد.", checked_at: new Date().toISOString()};
                } else {
                    shahkar = {status: "matched", matched: true, message: "کدملی و شماره موبایل با هم تطابق دارند (شاهکار).", checked_at: new Date().toISOString()};
                }
                customer.shahkar_status = shahkar.status;
                customer.shahkar_matched = shahkar.matched;
                customer.shahkar_checked_at = shahkar.checked_at;
                customer.shahkar_message = shahkar.message;
                logAudit("customer.mobile_verify", "customer", customer.id, {shahkar_status: shahkar.status, shahkar_matched: shahkar.matched});
                save();
                return {customer: publicCustomer(customer), shahkar};
            }
            if (method === "POST" && parts[2] === "email" && parts[3] === "send") {
                requirePermission("customers:verify");
                if (!customer.email) fail(400, "برای این کاربر ایمیلی ثبت نشده است.");
                customer._email_code = "123456";
                customer._email_token = `demo-email-token-${customer.id}`;
                logAudit("customer.email_verify_send", "customer", customer.id, {});
                save();
                return {sent: true, expires_in: 86400};
            }
            if (method === "POST" && parts[2] === "email" && parts[3] === "confirm") {
                requirePermission("customers:verify");
                if (!customer._email_code) fail(400, "ایمیل تأییدی برای این کاربر ارسال نشده است.");
                if (String((body && body.code) || "") !== customer._email_code) fail(400, "کد تأیید ایمیل درست نیست.");
                delete customer._email_code;
                customer.email_verified = true;
                customer.email_verified_at = new Date().toISOString();
                logAudit("customer.email_verify", "customer", customer.id, {method: "code"});
                save();
                return {customer: publicCustomer(customer)};
            }
            if (method === "POST" && parts[2] === "email" && parts[3] === "mark-verified") {
                requirePermission("customers:verify");
                if (!customer.email) fail(400, "برای این کاربر ایمیلی ثبت نشده است.");
                customer.email_verified = true;
                customer.email_verified_at = new Date().toISOString();
                logAudit("customer.email_verify", "customer", customer.id, {method: "manual"});
                save();
                return {customer: publicCustomer(customer)};
            }
        }
    }
    // ---- Magazine (مجله, 2026-12-16) -----------------------------------
    // Mirrors backend/routers/magazine.py: admin CRUD + moderation
    // (magazine:read/write/publish), public read of published+due
    // articles, moderated guest comments with math captcha +
    // honeypot, reactions/ratings/bookmarks/views by visitor id.
    if (parts[0] === "magazine" || (parts[0] === "public" && parts[1] === "magazine")) {
        if (!db.magazine) db.magazine = seedMagazine();
        const mag = db.magazine;
        const isPublic = parts[0] === "public";
        const rest = isPublic ? parts.slice(2) : parts.slice(1);
        const nowIso = () => new Date().toISOString();
        // Landing section editors (2026-12-17): mirrors
        // backend/routers/landing_content.py — draft/publish/reset
        // per section+lang, public serves published sections only.
        if (rest[0] === "landing") {
            const sections = ["header", "slider", "trust", "solutions",
                "stage", "quality", "testimonials", "faq", "footer"];
            if (!mag.landing) mag.landing = {};
            const entryFor = (section, lang) => {
                if (!mag.landing[section]) mag.landing[section] = {};
                if (!mag.landing[section][lang]) {
                    mag.landing[section][lang] = {published: null, draft: null};
                }
                return mag.landing[section][lang];
            };
            const strip = (value) => {
                if (Array.isArray(value)) return value.map(strip);
                if (value && typeof value === "object") {
                    return Object.fromEntries(Object.entries(value)
                        .filter(([k]) => !["updated_at", "updated_by"].includes(k))
                        .map(([k, v]) => [k, strip(v)]));
                }
                if (typeof value === "string") {
                    return value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
                }
                return value;
            };
            const safeLinks = (value) => {
                if (Array.isArray(value)) return value.map(safeLinks);
                if (value && typeof value === "object") {
                    const out = {};
                    for (const [k, v] of Object.entries(value)) {
                        out[k] = (k === "href" || k.endsWith("_href"))
                            && typeof v === "string"
                            && !/^(https?:\/\/|mailto:|tel:|\/(?![/\\])|#)/i.test(v.trim())
                            ? "#" : safeLinks(v);
                    }
                    return out;
                }
                return value;
            };
            const clean = () => ({
                ...safeLinks(strip(body || {})),
                updated_at: nowIso(), updated_by: currentUser().email,
            });
            if (isPublic) {
                const lang = rest[1];
                if (method !== "GET" || !["fa", "en"].includes(lang)) {
                    fail(404, "Landing section not found");
                }
                const out = {};
                for (const section of sections) {
                    const published = entryFor(section, lang).published;
                    out[section] = published
                        ? Object.fromEntries(Object.entries(published)
                            .filter(([k]) => k !== "updated_by"))
                        : null;
                }
                return {lang, sections: out};
            }
            const section = rest[1];
            const lang = rest[2];
            if (!sections.includes(section) || !["fa", "en"].includes(lang)) {
                fail(404, "Landing section not found");
            }
            const entry = entryFor(section, lang);
            const shape = () => ({
                section, lang, published: entry.published,
                draft: entry.draft, has_draft: entry.draft !== null,
            });
            if (method === "GET" && rest.length === 3) {
                requirePermission("magazine:read");
                return shape();
            }
            if (method === "PUT" && rest.length === 3) {
                requirePermission("magazine:write");
                entry.draft = clean();
                logAudit("magazine.landing_draft_save", "landing_section",
                    `${section}/${lang}`, {});
                save();
                return shape();
            }
            if (method === "POST" && rest[3] === "publish") {
                requirePermission("magazine:publish");
                let content = entry.draft;
                if (body && Object.keys(body).length) {
                    requirePermission("magazine:write");
                    content = clean();
                }
                if (!content) fail(400, "No draft to publish");
                entry.published = {...content, updated_at: nowIso(),
                    updated_by: currentUser().email};
                entry.draft = null;
                logAudit("magazine.landing_publish", "landing_section",
                    `${section}/${lang}`, {});
                save();
                return shape();
            }
            if (method === "POST" && rest[3] === "discard-draft") {
                requirePermission("magazine:write");
                entry.draft = null;
                logAudit("magazine.landing_draft_discard", "landing_section",
                    `${section}/${lang}`, {});
                save();
                return shape();
            }
            if (method === "POST" && rest[3] === "reset") {
                requirePermission("magazine:publish");
                entry.published = null;
                entry.draft = null;
                logAudit("magazine.landing_reset", "landing_section",
                    `${section}/${lang}`, {});
                save();
                return shape();
            }
            fail(404, `Demo API has no route ${method} ${path}`);
        }
        // Legal pages editor (2026-12-17): mirrors
        // backend/routers/legal.py — draft (magazine:write),
        // publish/reset (magazine:publish), public serves only the
        // published page; null = built-in seed copy.
        if (rest[0] === "legal") {
            const kind = rest[1];
            const lang = rest[2];
            if (!["privacy", "terms"].includes(kind)
                || !["fa", "en"].includes(lang)) {
                fail(404, "Legal page not found");
            }
            if (!mag.legal) mag.legal = {};
            if (!mag.legal[kind]) mag.legal[kind] = {};
            if (!mag.legal[kind][lang]) {
                mag.legal[kind][lang] = {published: null, draft: null};
            }
            const entry = mag.legal[kind][lang];
            const shape = () => ({
                kind, lang, published: entry.published,
                draft: entry.draft, has_draft: entry.draft !== null,
            });
            const cleanPage = () => ({
                title: String(body.title || "").replace(/<[^>]*>/g, "").trim().slice(0, 200),
                lead: String(body.lead || "").replace(/<[^>]*>/g, "").trim().slice(0, 2000),
                meta: String(body.meta || "").replace(/<[^>]*>/g, "").trim().slice(0, 500),
                highlights: (Array.isArray(body.highlights) ? body.highlights : [])
                    .slice(0, 3).map((pair) => [
                        String(pair?.[0] || "").replace(/<[^>]*>/g, "").trim(),
                        String(pair?.[1] || "").replace(/<[^>]*>/g, "").trim(),
                    ]),
                html: sanitizeLegalHtml(body.html || ""),
                updated_at: nowIso(),
                updated_by: currentUser().email,
            });
            if (isPublic) {
                if (method !== "GET") fail(404, `Demo API has no route ${method} ${path}`);
                const page = entry.published;
                return {
                    kind, lang,
                    page: page ? {
                        title: page.title, lead: page.lead, meta: page.meta,
                        highlights: page.highlights, html: page.html,
                        updated_at: page.updated_at,
                    } : null,
                };
            }
            if (method === "GET" && rest.length === 3) {
                requirePermission("magazine:read");
                return shape();
            }
            if (method === "PUT" && rest.length === 3) {
                requirePermission("magazine:write");
                const page = cleanPage();
                if (!page.title) fail(400, "Title is required");
                entry.draft = page;
                logAudit("magazine.legal_draft_save", "legal_page",
                    `${kind}/${lang}`, {title: page.title});
                save();
                return shape();
            }
            if (method === "POST" && rest[3] === "publish") {
                requirePermission("magazine:publish");
                let page = entry.draft;
                if (body && body.title) {
                    requirePermission("magazine:write");
                    page = cleanPage();
                }
                if (!page) fail(400, "No draft to publish");
                entry.published = {...page, updated_at: nowIso(),
                    updated_by: currentUser().email};
                entry.draft = null;
                logAudit("magazine.legal_publish", "legal_page",
                    `${kind}/${lang}`, {title: entry.published.title});
                save();
                return shape();
            }
            if (method === "POST" && rest[3] === "discard-draft") {
                requirePermission("magazine:write");
                entry.draft = null;
                logAudit("magazine.legal_draft_discard", "legal_page",
                    `${kind}/${lang}`, {});
                save();
                return shape();
            }
            if (method === "POST" && rest[3] === "reset") {
                requirePermission("magazine:publish");
                entry.published = null;
                entry.draft = null;
                logAudit("magazine.legal_reset", "legal_page",
                    `${kind}/${lang}`, {});
                save();
                return shape();
            }
            fail(404, `Demo API has no route ${method} ${path}`);
        }
        const slugifyMag = (value, fallback) => {
            const slug = String(value || "").trim().toLowerCase()
                .replace(/[^\p{L}\p{N}]+/gu, "-").replace(/-{2,}/g, "-")
                .replace(/^-+|-+$/g, "").slice(0, 300);
            return slug || fallback;
        };
        const uniqueMagSlug = (rows, base, excludeId) => {
            let slug = base; let counter = 2;
            while (rows.some((row) => row.slug === slug && row.id !== excludeId)) {
                slug = `${base}-${counter}`; counter += 1;
            }
            return slug;
        };
        const isPublicArticle = (a) =>
            (a.status === "published" || a.status === "scheduled")
            && a.published_at && a.published_at <= nowIso();
        const magCounts = (articleId) => {
            const ratings = mag.ratings.filter((r) => r.article_id === articleId);
            return {
                comment_count: mag.comments.filter(
                    (c) => c.article_id === articleId && c.status === "approved").length,
                like_count: mag.reactions.filter(
                    (r) => r.target_type === "article" && r.target_id === articleId && r.value === 1).length,
                dislike_count: mag.reactions.filter(
                    (r) => r.target_type === "article" && r.target_id === articleId && r.value === -1).length,
                rating_average: ratings.length
                    ? Math.round((ratings.reduce((s, r) => s + r.stars, 0) / ratings.length) * 10) / 10 : 0,
                rating_count: ratings.length,
                bookmark_count: mag.bookmarks.filter((b) => b.article_id === articleId).length,
            };
        };
        const serializeCategory = (c, publicOnly) => ({
            ...c,
            article_count: mag.articles.filter((a) => a.category_id === c.id
                && (!publicOnly || isPublicArticle(a))).length,
        });
        const serializeTag = (tag, publicOnly) => ({
            ...tag,
            article_count: mag.articles.filter((a) => (a.tag_ids || []).includes(tag.id)
                && (!publicOnly || isPublicArticle(a))).length,
        });
        const tocOf = (body) => {
            const used = new Set(); const toc = [];
            String(body || "").split("\n").forEach((line) => {
                const match = line.trim().match(/^(#{1,4})\s+(.+)$/);
                if (!match) return;
                const level = Math.min(4, Math.max(2, match[1].length));
                const text = match[2].trim();
                let id = slugifyMag(text, "section"); let counter = 2;
                while (used.has(id)) { id = `${slugifyMag(text, "section")}-${counter}`; counter += 1; }
                used.add(id);
                toc.push({id, text, level});
            });
            return toc;
        };
        const serializeArticle = (a, {admin = false, full = false} = {}) => {
            const estimate = estimateReadingTime(a.body || "", a.language || "fa");
            const category = mag.categories.find((c) => c.id === a.category_id) || null;
            const data = {
                id: a.id, title: a.title, slug: a.slug, excerpt: a.excerpt || "",
                language: a.language, status: a.status,
                is_featured: Boolean(a.is_featured),
                cover_url: a.cover_url || null, cover_alt: a.cover_alt || "",
                seo_title: a.seo_title || "", seo_description: a.seo_description || "",
                author_name: a.author_name || "",
                category: category ? serializeCategory(category, !admin) : null,
                tags: (a.tag_ids || []).map((id) => mag.tags.find((tag) => tag.id === id))
                    .filter(Boolean).map((tag) => serializeTag(tag, !admin)),
                word_count: estimate.words,
                reading_time_minutes: estimate.minutes,
                view_count: a.view_count || 0,
                published_at: a.published_at || null,
                created_at: a.created_at, updated_at: a.updated_at,
                ...magCounts(a.id),
            };
            if (full || admin) {
                data.body_html = renderMarkdownPreview(a.body || "");
                data.toc = tocOf(a.body || "");
            }
            if (admin) {
                data.body = a.body || "";
                data.author_id = a.author_id || null;
                data.category_id = a.category_id || null;
            }
            return data;
        };
        const pagedMag = (items, total) => {
            const page = Math.max(1, Number(query.get("page")) || 1);
            const pageSize = Math.min(100, Math.max(1, Number(query.get("page_size")) || 12));
            return {
                items: items.slice((page - 1) * pageSize, page * pageSize),
                total, page, page_size: pageSize,
                total_pages: total ? Math.max(1, Math.ceil(total / pageSize)) : 1,
            };
        };
        const applyArticle = (article) => {
            if (!["fa", "en"].includes(body.language || "fa")) fail(400, "language must be fa or en");
            if (!["draft", "published", "scheduled"].includes(body.status || "draft")) fail(400, "status must be draft, published or scheduled");
            if (body.cover_url && !(String(body.cover_url).startsWith("https://")
                    || String(body.cover_url).startsWith("data:image/"))) {
                fail(400, "Cover must be an uploaded image or an https URL");
            }
            if (body.cover_url && !String(body.cover_alt || "").trim()) {
                fail(400, "Cover alt text is required (SEO/accessibility)");
            }
            const tagIds = [...(body.tag_ids || [])];
            (body.new_tags || []).forEach((name) => {
                const clean = String(name || "").trim();
                if (!clean) return;
                const slug = slugifyMag(clean, "tag");
                let tag = mag.tags.find((row) => row.slug === slug);
                if (!tag) {
                    tag = {id: mag.nextTagId++, name: clean, slug,
                           created_at: nowIso(), updated_at: nowIso()};
                    mag.tags.push(tag);
                }
                if (!tagIds.includes(tag.id)) tagIds.push(tag.id);
            });
            let status = body.status || "draft";
            let publishedAt = body.published_at || null;
            if (status === "draft") publishedAt = null;
            else if (status === "published") {
                if (!publishedAt || publishedAt > nowIso()) publishedAt = nowIso();
            } else if (status === "scheduled") {
                if (!publishedAt) fail(400, "Scheduled articles need a publish date");
                if (publishedAt <= nowIso()) status = "published";
            }
            const me = currentUser();
            Object.assign(article, {
                title: String(body.title || "").trim(),
                slug: uniqueMagSlug(mag.articles,
                    slugifyMag(body.slug || body.title, "article"), article.id),
                body: body.body || "",
                excerpt: String(body.excerpt || "").trim()
                    || String(body.body || "").replace(/[#>*`]/g, " ").slice(0, 220),
                language: body.language || "fa", status,
                is_featured: Boolean(body.is_featured),
                cover_url: body.cover_url || null,
                cover_alt: String(body.cover_alt || "").trim(),
                seo_title: String(body.seo_title || "").trim(),
                seo_description: String(body.seo_description || "").trim(),
                category_id: body.category_id || null, tag_ids: tagIds,
                published_at: publishedAt,
                author_id: me.id,
                author_name: me.display_name || String(me.email || "").split("@")[0],
                updated_at: nowIso(),
            });
            return article;
        };

        if (!isPublic) {
            if (rest[0] === "articles" && method === "GET" && rest.length === 1) {
                requirePermission("magazine:read");
                let rows = [...mag.articles];
                if (query.get("status")) rows = rows.filter((a) => a.status === query.get("status"));
                if (query.get("category_id")) rows = rows.filter((a) => a.category_id === Number(query.get("category_id")));
                if (query.get("search")) {
                    const q = query.get("search").toLowerCase();
                    rows = rows.filter((a) => [a.title, a.excerpt, a.slug]
                        .some((f) => String(f || "").toLowerCase().includes(q)));
                }
                rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
                return pagedMag(rows.map((a) => serializeArticle(a, {admin: true})), rows.length);
            }
            if (rest[0] === "articles" && method === "POST" && rest.length === 1) {
                requirePermission("magazine:write");
                if ((body.status || "draft") !== "draft") requirePermission("magazine:publish");
                const article = applyArticle({
                    id: mag.nextArticleId++, view_count: 0,
                    created_at: nowIso(), updated_at: nowIso(),
                });
                mag.articles.push(article);
                logAudit("magazine.article_create", "magazine_article", article.id,
                         {slug: article.slug, status: article.status});
                save();
                return serializeArticle(article, {admin: true});
            }
            if (rest[0] === "articles" && rest[1]) {
                const article = mag.articles.find((a) => a.id === Number(rest[1]));
                if (!article) fail(404, "Article not found");
                if (method === "GET" && rest.length === 2) {
                    requirePermission("magazine:read");
                    return serializeArticle(article, {admin: true});
                }
                if (method === "PUT" && rest.length === 2) {
                    requirePermission("magazine:write");
                    if (article.status !== "draft" || (body.status || "draft") !== "draft") {
                        requirePermission("magazine:publish");
                    }
                    applyArticle(article);
                    logAudit("magazine.article_update", "magazine_article", article.id,
                             {slug: article.slug, status: article.status});
                    save();
                    return serializeArticle(article, {admin: true});
                }
                if (method === "DELETE" && rest.length === 2) {
                    requirePermission("magazine:write");
                    mag.articles = mag.articles.filter((a) => a.id !== article.id);
                    mag.comments = mag.comments.filter((c) => c.article_id !== article.id);
                    logAudit("magazine.article_delete", "magazine_article", article.id,
                             {slug: article.slug});
                    save();
                    return {message: "Article deleted successfully"};
                }
                if (method === "POST" && rest[2] === "publish") {
                    requirePermission("magazine:publish");
                    const when = (body && body.published_at) || nowIso();
                    article.published_at = when;
                    article.status = when > nowIso() ? "scheduled" : "published";
                    article.updated_at = nowIso();
                    logAudit("magazine.article_publish", "magazine_article", article.id,
                             {slug: article.slug, status: article.status});
                    save();
                    return serializeArticle(article, {admin: true});
                }
                if (method === "POST" && rest[2] === "unpublish") {
                    requirePermission("magazine:publish");
                    article.status = "draft";
                    article.published_at = null;
                    article.updated_at = nowIso();
                    logAudit("magazine.article_unpublish", "magazine_article", article.id,
                             {slug: article.slug});
                    save();
                    return serializeArticle(article, {admin: true});
                }
            }
            if (rest[0] === "categories") {
                if (method === "GET") {
                    requirePermission("magazine:read");
                    return [...mag.categories]
                        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
                        .map((c) => serializeCategory(c, false));
                }
                requirePermission("magazine:write");
                if (method === "POST") {
                    const category = {
                        id: mag.nextCategoryId++, name: String(body.name || "").trim(),
                        slug: uniqueMagSlug(mag.categories,
                            slugifyMag(body.slug || body.name, "category")),
                        description: String(body.description || "").trim() || null,
                        color: body.color || "#C1165E",
                        sort_order: Number(body.sort_order) || 0,
                        created_at: nowIso(), updated_at: nowIso(),
                    };
                    mag.categories.push(category);
                    logAudit("magazine.category_create", "magazine_category", category.id,
                             {slug: category.slug});
                    save();
                    return serializeCategory(category, false);
                }
                const category = mag.categories.find((c) => c.id === Number(rest[1]));
                if (!category) fail(404, "Category not found");
                if (method === "PUT") {
                    Object.assign(category, {
                        name: String(body.name || "").trim(),
                        slug: uniqueMagSlug(mag.categories,
                            slugifyMag(body.slug || body.name, "category"), category.id),
                        description: String(body.description || "").trim() || null,
                        color: body.color || "#C1165E",
                        sort_order: Number(body.sort_order) || 0,
                        updated_at: nowIso(),
                    });
                    logAudit("magazine.category_update", "magazine_category", category.id,
                             {slug: category.slug});
                    save();
                    return serializeCategory(category, false);
                }
                if (method === "DELETE") {
                    mag.articles.forEach((a) => {
                        if (a.category_id === category.id) a.category_id = null;
                    });
                    mag.categories = mag.categories.filter((c) => c.id !== category.id);
                    logAudit("magazine.category_delete", "magazine_category", category.id,
                             {slug: category.slug});
                    save();
                    return {message: "Category deleted successfully"};
                }
            }
            if (rest[0] === "tags") {
                if (method === "GET") {
                    requirePermission("magazine:read");
                    return mag.tags.map((tag) => serializeTag(tag, false));
                }
                requirePermission("magazine:write");
                if (method === "POST") {
                    const tag = {
                        id: mag.nextTagId++, name: String(body.name || "").trim(),
                        slug: uniqueMagSlug(mag.tags, slugifyMag(body.slug || body.name, "tag")),
                        created_at: nowIso(), updated_at: nowIso(),
                    };
                    mag.tags.push(tag);
                    logAudit("magazine.tag_create", "magazine_tag", tag.id, {slug: tag.slug});
                    save();
                    return serializeTag(tag, false);
                }
                const tag = mag.tags.find((row) => row.id === Number(rest[1]));
                if (!tag) fail(404, "Tag not found");
                if (method === "PUT") {
                    tag.name = String(body.name || "").trim();
                    tag.slug = uniqueMagSlug(mag.tags,
                        slugifyMag(body.slug || body.name, "tag"), tag.id);
                    tag.updated_at = nowIso();
                    logAudit("magazine.tag_update", "magazine_tag", tag.id, {slug: tag.slug});
                    save();
                    return serializeTag(tag, false);
                }
                if (method === "DELETE") {
                    mag.articles.forEach((a) => {
                        a.tag_ids = (a.tag_ids || []).filter((id) => id !== tag.id);
                    });
                    mag.tags = mag.tags.filter((row) => row.id !== tag.id);
                    logAudit("magazine.tag_delete", "magazine_tag", tag.id, {slug: tag.slug});
                    save();
                    return {message: "Tag deleted successfully"};
                }
            }
            if (rest[0] === "comments") {
                const serializeAdminComment = (c) => ({
                    ...c,
                    article_title: (mag.articles.find((a) => a.id === c.article_id) || {}).title || "",
                    like_count: mag.reactions.filter((r) => r.target_type === "comment"
                        && r.target_id === c.id && r.value === 1).length,
                    dislike_count: mag.reactions.filter((r) => r.target_type === "comment"
                        && r.target_id === c.id && r.value === -1).length,
                    replies: [],
                });
                if (method === "GET") {
                    requirePermission("magazine:read");
                    let rows = [...mag.comments];
                    if (query.get("status")) rows = rows.filter((c) => c.status === query.get("status"));
                    if (query.get("article_id")) rows = rows.filter((c) => c.article_id === Number(query.get("article_id")));
                    if (query.get("search")) {
                        const q = query.get("search").toLowerCase();
                        rows = rows.filter((c) => [c.author_name, c.author_email, c.body]
                            .some((f) => String(f || "").toLowerCase().includes(q)));
                    }
                    rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
                    return pagedMag(rows.map(serializeAdminComment), rows.length);
                }
                requirePermission("magazine:write");
                const comment = mag.comments.find((c) => c.id === Number(rest[1]));
                if (!comment) fail(404, "Comment not found");
                if (method === "POST" && rest[2] === "moderate") {
                    if (!["pending", "approved", "rejected", "spam"].includes(body.status)) {
                        fail(400, "status must be pending, approved, rejected or spam");
                    }
                    comment.status = body.status;
                    comment.moderated_by = currentUser().email;
                    comment.moderated_at = nowIso();
                    logAudit("magazine.comment_moderate", "magazine_comment", comment.id,
                             {status: body.status});
                    save();
                    return serializeAdminComment(comment);
                }
                if (method === "DELETE") {
                    mag.comments = mag.comments.filter(
                        (c) => c.id !== comment.id && c.parent_id !== comment.id);
                    logAudit("magazine.comment_delete", "magazine_comment", comment.id, {});
                    save();
                    return {message: "Comment deleted successfully"};
                }
            }
            if (rest[0] === "stats" && method === "GET") {
                requirePermission("magazine:read");
                const byStatus = {draft: 0, published: 0, scheduled: 0};
                mag.articles.forEach((a) => { byStatus[a.status] = (byStatus[a.status] || 0) + 1; });
                const comments = {pending: 0, approved: 0, rejected: 0, spam: 0};
                mag.comments.forEach((c) => { comments[c.status] = (comments[c.status] || 0) + 1; });
                return {
                    articles: byStatus, comments,
                    categories: mag.categories.length, tags: mag.tags.length,
                    views: mag.articles.reduce((s, a) => s + (a.view_count || 0), 0),
                };
            }
            fail(404, `Demo API has no route ${method} ${path}`);
        }

        // Public magazine.
        const publicArticle = (slug) => {
            const article = mag.articles.find((a) => a.slug === slug);
            if (!article || !isPublicArticle(article)) fail(404, "Article not found");
            return article;
        };
        if (rest[0] === "captcha" && method === "GET") {
            const a = 2 + Math.floor(Math.random() * 8);
            const b = 2 + Math.floor(Math.random() * 8);
            return {a, b, token: `demo-captcha-${a + b}`};
        }
        if (rest[0] === "categories" && method === "GET") {
            return [...mag.categories]
                .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
                .map((c) => serializeCategory(c, true));
        }
        if (rest[0] === "tags" && method === "GET") {
            return mag.tags.map((tag) => serializeTag(tag, true))
                .filter((tag) => tag.article_count > 0);
        }
        if (rest[0] === "articles" && method === "GET" && rest.length === 1) {
            let rows = mag.articles.filter(isPublicArticle);
            if (query.get("lang")) rows = rows.filter((a) => a.language === query.get("lang"));
            if (query.get("featured") === "true") rows = rows.filter((a) => a.is_featured);
            if (query.get("category")) {
                const category = mag.categories.find((c) => c.slug === query.get("category"));
                rows = category ? rows.filter((a) => a.category_id === category.id) : [];
            }
            if (query.get("tag")) {
                const tag = mag.tags.find((row) => row.slug === query.get("tag"));
                rows = tag ? rows.filter((a) => (a.tag_ids || []).includes(tag.id)) : [];
            }
            if (query.get("search")) {
                const q = query.get("search").toLowerCase();
                rows = rows.filter((a) => [a.title, a.excerpt, a.body]
                    .some((f) => String(f || "").toLowerCase().includes(q)));
            }
            const sort = query.get("sort") || "newest";
            rows.sort((a, b) => {
                if (sort === "popular") return (b.view_count || 0) - (a.view_count || 0);
                if (sort === "featured" && Boolean(a.is_featured) !== Boolean(b.is_featured)) {
                    return a.is_featured ? -1 : 1;
                }
                return String(b.published_at).localeCompare(String(a.published_at));
            });
            return pagedMag(rows.map((a) => serializeArticle(a)), rows.length);
        }
        if (rest[0] === "comments" && method === "POST" && rest[2] === "react") {
            const comment = mag.comments.find(
                (c) => c.id === Number(rest[1]) && c.status === "approved");
            if (!comment) fail(404, "Comment not found");
            const fp = String(body.visitor_id || "");
            mag.reactions = mag.reactions.filter((r) => !(r.target_type === "comment"
                && r.target_id === comment.id && r.fingerprint === fp));
            if (body.value === 1 || body.value === -1) {
                mag.reactions.push({id: mag.nextReactionId++, target_type: "comment",
                                    target_id: comment.id, fingerprint: fp, value: body.value});
            }
            save();
            return {
                my_reaction: body.value || 0,
                like_count: mag.reactions.filter((r) => r.target_type === "comment"
                    && r.target_id === comment.id && r.value === 1).length,
                dislike_count: mag.reactions.filter((r) => r.target_type === "comment"
                    && r.target_id === comment.id && r.value === -1).length,
            };
        }
        if (rest[0] === "articles" && rest[1]) {
            const article = publicArticle(decodeURIComponent(rest[1]));
            if (method === "GET" && rest.length === 2) {
                const fp = query.get("visitor_id") || "";
                const reaction = mag.reactions.find((r) => r.target_type === "article"
                    && r.target_id === article.id && r.fingerprint === fp);
                const rating = mag.ratings.find(
                    (r) => r.article_id === article.id && r.fingerprint === fp);
                return {
                    ...serializeArticle(article, {full: true}),
                    my_reaction: reaction ? reaction.value : 0,
                    my_rating: rating ? rating.stars : 0,
                    bookmarked: mag.bookmarks.some(
                        (b) => b.article_id === article.id && b.fingerprint === fp),
                };
            }
            if (method === "GET" && rest[2] === "related") {
                const limit = Math.min(12, Math.max(1, Number(query.get("limit")) || 3));
                const scored = mag.articles
                    .filter((a) => a.id !== article.id && a.language === article.language
                        && isPublicArticle(a))
                    .map((a) => ({
                        a,
                        score: (article.category_id && a.category_id === article.category_id ? 2 : 0)
                            + (a.tag_ids || []).filter((id) => (article.tag_ids || []).includes(id)).length
                            + (a.is_featured ? 1 : 0),
                    }))
                    .sort((x, y) => y.score - x.score
                        || String(y.a.published_at).localeCompare(String(x.a.published_at)));
                return scored.slice(0, limit).map(({a}) => serializeArticle(a));
            }
            if (rest[2] === "comments" && method === "GET") {
                const fp = query.get("visitor_id") || "";
                const rows = mag.comments
                    .filter((c) => c.article_id === article.id && c.status === "approved")
                    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
                const byId = {};
                rows.forEach((c) => {
                    const reaction = mag.reactions.find((r) => r.target_type === "comment"
                        && r.target_id === c.id && r.fingerprint === fp);
                    byId[c.id] = {
                        id: c.id, article_id: c.article_id, parent_id: c.parent_id,
                        author_name: c.author_name, body: c.body, status: c.status,
                        created_at: c.created_at,
                        like_count: mag.reactions.filter((r) => r.target_type === "comment"
                            && r.target_id === c.id && r.value === 1).length,
                        dislike_count: mag.reactions.filter((r) => r.target_type === "comment"
                            && r.target_id === c.id && r.value === -1).length,
                        my_reaction: reaction ? reaction.value : 0,
                        replies: [],
                    };
                });
                const roots = [];
                rows.forEach((c) => {
                    if (c.parent_id && byId[c.parent_id]) byId[c.parent_id].replies.push(byId[c.id]);
                    else roots.push(byId[c.id]);
                });
                return {items: roots, total: rows.length};
            }
            if (rest[2] === "comments" && method === "POST") {
                const expected = String(body.captcha_token || "").replace("demo-captcha-", "");
                const given = String(body.captcha_answer || "")
                    .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
                if (!expected || given !== expected) fail(400, "Captcha answer is incorrect");
                const cleanBody = String(body.body || "").replace(/<[^>]*>/g, " ").trim();
                if (!cleanBody) fail(400, "Comment is empty");
                let parentId = null;
                if (body.parent_id) {
                    const parent = mag.comments.find((c) => c.id === Number(body.parent_id)
                        && c.article_id === article.id && c.status === "approved");
                    if (!parent) fail(400, "Parent comment not found");
                    parentId = parent.parent_id || parent.id;
                }
                const linkCount = (cleanBody.match(/https?:\/\/|www\./gi) || []).length;
                const status = (String(body.website || "").trim() || linkCount > 2)
                    ? "spam" : "pending";
                mag.comments.push({
                    id: mag.nextCommentId++, article_id: article.id,
                    parent_id: parentId,
                    author_name: String(body.author_name || "").trim(),
                    author_email: String(body.author_email || "").trim().toLowerCase(),
                    body: cleanBody, status,
                    created_at: nowIso(), updated_at: nowIso(),
                });
                save();
                return {message: "Comment submitted for moderation", status: "pending"};
            }
            if (method === "POST" && rest[2] === "react") {
                const fp = String(body.visitor_id || "");
                mag.reactions = mag.reactions.filter((r) => !(r.target_type === "article"
                    && r.target_id === article.id && r.fingerprint === fp));
                if (body.value === 1 || body.value === -1) {
                    mag.reactions.push({id: mag.nextReactionId++, target_type: "article",
                                        target_id: article.id, fingerprint: fp, value: body.value});
                }
                save();
                return {my_reaction: body.value || 0, ...magCounts(article.id)};
            }
            if (method === "POST" && rest[2] === "rate") {
                const stars = Number(body.stars);
                if (!(stars >= 1 && stars <= 5)) fail(422, "stars must be 1-5");
                const fp = String(body.visitor_id || "");
                const existing = mag.ratings.find(
                    (r) => r.article_id === article.id && r.fingerprint === fp);
                if (existing) existing.stars = stars;
                else mag.ratings.push({id: mag.nextRatingId++, article_id: article.id,
                                       fingerprint: fp, stars});
                save();
                const counts = magCounts(article.id);
                return {my_rating: stars, rating_average: counts.rating_average,
                        rating_count: counts.rating_count};
            }
            if (method === "POST" && rest[2] === "bookmark") {
                const fp = String(body.visitor_id || "");
                mag.bookmarks = mag.bookmarks.filter(
                    (b) => !(b.article_id === article.id && b.fingerprint === fp));
                if (body.bookmarked) {
                    mag.bookmarks.push({id: mag.nextBookmarkId++,
                                        article_id: article.id, fingerprint: fp});
                }
                save();
                return {bookmarked: Boolean(body.bookmarked),
                        bookmark_count: magCounts(article.id).bookmark_count};
            }
            if (method === "POST" && rest[2] === "view") {
                const fp = String(body.visitor_id || "");
                const day = nowIso().slice(0, 10);
                const seen = mag.views.some((v) => v.article_id === article.id
                    && v.fingerprint === fp && v.view_day === day);
                if (!seen) {
                    mag.views.push({article_id: article.id, fingerprint: fp, view_day: day});
                    article.view_count = (article.view_count || 0) + 1;
                    save();
                }
                return {view_count: article.view_count, counted: !seen};
            }
        }
        fail(404, `Demo API has no route ${method} ${path}`);
    }

    // ---- Analytics + SEO (demo mock, clearly demo data) ---------------
    if (parts[0] === "public" && parts[1] === "analytics") {
        if (method === "GET" && parts[2] === "config") {
            return {
                ga_measurement_id: db.settings.ga_measurement_id || "",
                gtm_container_id: db.settings.gtm_container_id || "",
                consent_enabled: db.settings.ga_consent_enabled !== "off",
                ip_anonymize: db.settings.ga_ip_anonymize !== "off",
                clarity_project_id: db.settings.clarity_project_id || "",
                matomo_url: db.settings.matomo_url || "",
                matomo_site_id: db.settings.matomo_site_id || "",
            };
        }
        if (method === "POST" && parts[2] === "collect") return null;
    }
    if (parts[0] === "analytics") {
        const demoDays = Math.min(90, Math.max(1, Number(query.get("days")) || 28));
        const demoTrend = Array.from({length: demoDays}, (_, i) => {
            const date = new Date(Date.now() - (demoDays - 1 - i) * 86400000);
            const wave = 1 + 0.35 * Math.sin(i / 3.1);
            return {
                date: date.toISOString().slice(0, 10),
                pageviews: Math.round(420 * wave),
                bots: Math.round(64 * (1 + 0.3 * Math.cos(i / 2.3))),
                users: Math.round(310 * wave),
                sessions: Math.round(365 * wave),
            };
        });
        const analyticsCfg = () => ({
            ga_measurement_id: db.settings.ga_measurement_id || "",
            gtm_container_id: db.settings.gtm_container_id || "",
            ga_consent_enabled: db.settings.ga_consent_enabled !== "off",
            ga_ip_anonymize: db.settings.ga_ip_anonymize !== "off",
            retention_days: Number(db.settings.analytics_retention_days) || 90,
            gsc_site_url: db.settings.gsc_site_url || "https://example.com/",
            gsc_configured: true,
            gsc_key_masked: "dem***@demo.iam.gserviceaccount.com",
            ga4_property_id: db.settings.ga4_property_id || "123456789",
            ga4_configured: true,
            ga4_key_masked: "dem***@demo.iam.gserviceaccount.com",
            ai_bot_block_enabled: db.settings.ai_bot_block_enabled !== "off",
            clarity_project_id: db.settings.clarity_project_id || "",
            clarity_token_configured: !!db.settings.clarity_api_token,
            matomo_url: db.settings.matomo_url || "",
            matomo_site_id: db.settings.matomo_site_id || "",
            matomo_token_configured: !!db.settings.matomo_token,
            google_oauth_client_id: db.settings.google_oauth_client_id || "",
            google_oauth_secret_configured: !!db.settings.google_oauth_client_secret,
            google_oauth_connected: !!db.settings.google_oauth_connected,
            google_oauth_email_masked: db.settings.google_oauth_connected ? "dem***@example.com" : "",
            ai_crawlers_blocked: ["GPTBot", "ClaudeBot", "CCBot", "PerplexityBot"],
            ga4_setup: (() => {
                const prop = String(db.settings.ga4_property_id || "123456789");
                const missing = [];
                if (!/^\d{4,20}$/.test(prop.replace("properties/", ""))) missing.push("ga4_property_id");
                return {status: missing.length ? "missing_property_id" : "ready",
                        missing, property_id: prop, key_stored: true};
            })(),
        });
        if (method === "GET" && parts[1] === "summary") {
            requirePermission("analytics:read");
            const now = new Date().toISOString();
            return {
                days: demoDays,
                totals: {pageviews: 11840, unique_visitors: 8230, bot_visits: 1792, search_visits: 4210},
                trend: demoTrend,
                top_pages: [
                    {label: "/", count: 5210}, {label: "/magazine", count: 2980},
                    {label: "/magazine/article", count: 2140}, {label: "/#store", count: 1510},
                ],
                top_referrers: [
                    {label: "www.google.com", count: 3980}, {label: "www.bing.com", count: 230},
                    {label: "t.me", count: 640}, {label: "duckduckgo.com", count: 96},
                ],
                search_referrers: [
                    {label: "Google", count: 3980}, {label: "Bing", count: 230},
                    {label: "DuckDuckGo", count: 96},
                ],
                search_terms: [{label: "whmcs module", count: 12}],
                crawlers: [
                    {name: "Googlebot", visits: 1120, last_seen: now, pages: 148,
                     verified: 1098, unverified: 0, unknown: 22,
                     statuses: [{status: 200, count: 1104}, {status: 404, count: 16}],
                     top_pages: [{label: "/sitemap.xml", count: 210}]},
                    {name: "Bingbot", visits: 402, last_seen: now, pages: 96,
                     verified: 388, unverified: 2, unknown: 12,
                     statuses: [{status: 200, count: 402}], top_pages: []},
                    {name: "GPTBot", visits: 170, last_seen: now, pages: 61,
                     verified: 0, unverified: 0, unknown: 170,
                     statuses: [{status: 403, count: 170}], top_pages: []},
                    {name: "YandexBot", visits: 100, last_seen: now, pages: 44,
                     verified: 91, unverified: 0, unknown: 9,
                     statuses: [{status: 200, count: 98}, {status: 403, count: 2}], top_pages: []},
                ],
                recent_crawlers: [
                    {bot_name: "Googlebot", path: "/sitemap.xml", status: 200,
                     verified: true, ip: "66.249.66.1", created_at: now},
                    {bot_name: "GPTBot", path: "/magazine", status: 403,
                     verified: null, ip: "20.171.1.1", created_at: now},
                    {bot_name: "Bingbot", path: "/robots.txt", status: 200,
                     verified: true, ip: "157.55.39.1", created_at: now},
                ],
                access_log_configured: false,
            };
        }
        if (method === "GET" && parts[1] === "settings") {
            requirePermission("analytics:settings");
            return analyticsCfg();
        }
        if (method === "PUT" && parts[1] === "settings") {
            requirePermission("analytics:settings");
            const b = body || {};
            if (b.ga_measurement_id !== undefined) {
                const id = String(b.ga_measurement_id).trim().toUpperCase();
                if (id && !/^G-[A-Z0-9]{4,20}$/.test(id)) fail(400, "ga_measurement_id must look like G-XXXXXXXXXX");
                db.settings.ga_measurement_id = id;
            }
            if (b.gtm_container_id !== undefined) {
                const id = String(b.gtm_container_id).trim().toUpperCase();
                if (id && !/^GTM-[A-Z0-9]{4,20}$/.test(id)) fail(400, "gtm_container_id must look like GTM-XXXXXXX");
                db.settings.gtm_container_id = id;
            }
            if (b.ga_consent_enabled !== undefined) db.settings.ga_consent_enabled = b.ga_consent_enabled ? "on" : "off";
            if (b.ga_ip_anonymize !== undefined) db.settings.ga_ip_anonymize = b.ga_ip_anonymize ? "on" : "off";
            if (b.ai_bot_block_enabled !== undefined) db.settings.ai_bot_block_enabled = b.ai_bot_block_enabled ? "on" : "off";
            if (b.retention_days !== undefined) db.settings.analytics_retention_days = String(b.retention_days);
            let demoWarnings = null;
            if (b.ga4_property_id !== undefined) {
                const rawProp = String(b.ga4_property_id).trim();
                if (/^G-[A-Z0-9]{4,20}$/i.test(rawProp)) {
                    // G- in numeric field: move to measurement ID (backend parity).
                    if (!db.settings.ga_measurement_id) db.settings.ga_measurement_id = rawProp.toUpperCase();
                    demoWarnings = ["measurement_id_moved"];
                } else {
                    db.settings.ga4_property_id = rawProp.replace("properties/", "");
                }
            }
            if (b.gsc_site_url !== undefined) db.settings.gsc_site_url = b.gsc_site_url;
            if (b.clarity_project_id !== undefined) {
                const cid = extractClarityId(b.clarity_project_id);
                if (cid === null) fail(400, "clarity_project_id is not valid");
                db.settings.clarity_project_id = cid;
            }
            if (b.clarity_api_token) {
                db.settings.clarity_api_token =
                    b.clarity_api_token === "__CLEAR__" ? "" : b.clarity_api_token;
            }
            if (b.matomo_url !== undefined) db.settings.matomo_url = b.matomo_url;
            if (b.matomo_site_id !== undefined) db.settings.matomo_site_id = b.matomo_site_id;
            if (b.matomo_token) db.settings.matomo_token = "stored";
            if (b.google_oauth_client_id !== undefined) db.settings.google_oauth_client_id = b.google_oauth_client_id;
            if (b.google_oauth_client_secret) db.settings.google_oauth_client_secret = "stored";
            save();
            const cfgOut = analyticsCfg();
            if (demoWarnings) cfgOut.warnings = demoWarnings;
            return cfgOut;
        }
        if (method === "POST" && parts[1] === "oauth" && parts[2] === "start") {
            requirePermission("analytics:settings");
            return {auth_url: "https://accounts.google.com/o/oauth2/v2/auth?demo=1"};
        }
        if (method === "POST" && parts[1] === "oauth" && parts[2] === "callback") {
            requirePermission("analytics:settings");
            db.settings.google_oauth_connected = "on"; save();
            return {connected: true, email_masked: "dem***@example.com"};
        }
        if (method === "POST" && parts[1] === "oauth" && parts[2] === "disconnect") {
            requirePermission("analytics:settings");
            db.settings.google_oauth_connected = ""; save();
            return {connected: false};
        }
        if (parts[1] === "clarity" && parts[2] === "settings") {
            requirePermission("analytics:settings");
            if (method === "PUT") {
                const cid = extractClarityId((body || {}).clarity_project_id);
                if (cid === null) fail(400, "clarity_project_id is not valid");
                const rawToken = (body || {}).clarity_api_token;
                if (rawToken && rawToken !== "__CLEAR__"
                        && String(rawToken).trim().length < 20) {
                    fail(400, "clarity_api_token is not valid");
                }
                db.settings.clarity_project_id = cid;
                if (rawToken) {
                    db.settings.clarity_api_token =
                        rawToken === "__CLEAR__" ? "" : String(rawToken).trim();
                }
                save();
            }
            return {clarity_project_id: db.settings.clarity_project_id || "",
                    clarity_token_configured: !!db.settings.clarity_api_token};
        }
        if (parts[1] === "clarity" && parts[2] === "insights") {
            requirePermission("analytics:read");
            if (!db.settings.clarity_api_token) {
                return {configured: false, code: "missing_token",
                        days: 3, metrics: []};
            }
            // Clearly demo numbers (backend shape: metric groups).
            return {configured: true, code: "ok", days: 3, cached: true,
                fetched_at: new Date().toISOString(),
                metrics: [
                    {metricName: "Traffic", information: [{
                        totalSessionCount: "1842",
                        totalBotSessionCount: "213",
                        distantUserCount: "1290",
                        PagesPerSessionPercentage: 2.4}]},
                    {metricName: "PopularPages", information: [
                        {url: "https://example.com/", visitsCount: "920"},
                        {url: "https://example.com/magazine", visitsCount: "540"},
                        {url: "https://example.com/privacy-policy", visitsCount: "180"}]},
                    {metricName: "Device", information: [
                        {device: "Mobile", sessionsCount: "1210"},
                        {device: "Desktop", sessionsCount: "632"}]},
                    {metricName: "ReferrerURL", information: [
                        {referrerUrl: "https://www.google.com/", sessionsCount: "760"},
                        {referrerUrl: "https://t.me/", sessionsCount: "240"}]},
                    {metricName: "DeadClickCount", information: [
                        {count: "37"}]},
                    {metricName: "RageClickCount", information: [
                        {count: "5"}]},
                    {metricName: "ScrollDepth", information: [
                        {averageScrollDepth: "62"}]},
                ]};
        }
        if (parts[1] === "matomo" && parts[2] === "settings") {
            requirePermission("analytics:settings");
            if (method === "PUT") { const b = body || {};
                if (b.matomo_url !== undefined) db.settings.matomo_url = b.matomo_url;
                if (b.matomo_site_id !== undefined) db.settings.matomo_site_id = b.matomo_site_id;
                if (b.matomo_token) db.settings.matomo_token = "stored"; save(); }
            return {matomo_url: db.settings.matomo_url || "", matomo_site_id: db.settings.matomo_site_id || "",
                matomo_token_configured: !!db.settings.matomo_token};
        }
        if (method === "GET" && parts[1] === "trends" && parts[2] === "explore") {
            requirePermission("analytics:read");
            const geoParam = query.get("geo");
            const geo = geoParam === null ? "IR" : geoParam.toUpperCase();
            const lang = query.get("lang") === "en" ? "en" : "fa";
            const range = ["1h", "4h", "1d", "7d", "30d", "90d", "12m",
                "5y", "all"].includes(query.get("range"))
                ? query.get("range") : "1d";
            const exploreCategory = Number(query.get("category") || 0);
            const property = ["", "images", "news", "youtube", "froogle"]
                .includes(query.get("property") || "")
                ? query.get("property") || "" : "";
            let keywords = (query.get("keywords") || "").split("|")
                .map((k) => k.trim()).filter(Boolean);
            if (!keywords.length && query.get("keyword")) {
                keywords = [query.get("keyword")];
            }
            if (!keywords.length) {
                keywords = [lang === "fa" ? "قیمت طلا" : "gold price"];
            }
            keywords = [...new Map(keywords.map((k) =>
                [k.toLowerCase(), k])).values()].slice(0, 5);
            const hash = (str) => {
                let h = 2166136261;
                for (const ch of String(str)) {
                    h = Math.imul(h ^ ch.codePointAt(0), 16777619);
                }
                return Math.abs(h);
            };
            const counts = {"1h": 60, "4h": 48, "1d": 48, "7d": 56,
                "30d": 60, "90d": 52, "12m": 52, "5y": 60, all: 60};
            const steps = {"1h": 60e3, "4h": 5 * 60e3, "1d": 30 * 60e3,
                "7d": 3 * 3600e3, "30d": 12 * 3600e3, "90d": 86400e3,
                "12m": 7 * 86400e3, "5y": 30 * 86400e3, all: 120 * 86400e3};
            const count = counts[range];
            const nowMs = Date.now();
            const fmtDate = (ms, opts) => new Date(ms).toLocaleString(
                lang === "fa" ? "fa-IR" : "en-US", opts);
            const labelOpts = ["1h", "4h", "1d"].includes(range)
                ? {hour: "2-digit", minute: "2-digit"}
                : ["7d", "30d", "90d"].includes(range)
                    ? {day: "numeric", month: "short"}
                    : {month: "short", year: "numeric"};
            // Deterministic sample series per term; geo, range,
            // category and search type all shift the shape so every
            // Explore control visibly does something in the demo.
            const rawSeries = keywords.map((kw) => {
                const seed = hash(`${kw}|${geo}|${range}|${exploreCategory}|${property}`);
                const phase = (seed % 628) / 100;
                const freq = 4 + (seed % 7);
                const amp = 24 + (seed % 18);
                return Array.from({length: count}, (_, i) =>
                    50 + amp * Math.sin(i / freq + phase)
                    + (hash(`${kw}:${i}`) % 13) - 6);
            });
            const peak = Math.max(...rawSeries.flat(), 1);
            const seriesValues = rawSeries.map((values) =>
                values.map((v) => Math.max(1, Math.round((v / peak) * 100))));
            const timeline = Array.from({length: count}, (_, i) => {
                const ms = nowMs - (count - 1 - i) * steps[range];
                const values = seriesValues.map((values) => values[i]);
                return {time: Math.floor(ms / 1000),
                    label: fmtDate(ms, labelOpts),
                    full: fmtDate(ms, {...labelOpts, day: "numeric",
                        month: "short", year: "numeric"}),
                    value: values[0], values};
            });
            const averages = seriesValues.map((values) =>
                Math.round(values.reduce((a, b) => a + b, 0) / values.length));
            let regionNames;
            if (geo === "") {
                const byCode = Object.fromEntries(getCountries(lang)
                    .map((c) => [c.code, c.name]));
                regionNames = ["US", "IN", "GB", "DE", "BR", "JP", "TR", "IR"]
                    .map((code) => byCode[code]).filter(Boolean);
            } else {
                regionNames = getProvinces(geo, lang).slice(0, 8)
                    .map((province) => province.label);
                if (regionNames.length < 3) {
                    const country = getCountries(lang)
                        .find((c) => c.code === geo);
                    regionNames = [country?.name || geo,
                        lang === "fa" ? "سایر مناطق" : "Other regions"];
                }
            }
            const regions = regionNames.map((name, ri) => {
                const values = keywords.map((kw) => Math.max(3, Math.min(100,
                    Math.round(100 - ri * 9
                        + (hash(`${kw}|${name}|${geo}`) % 17) - 8))));
                return {name, value: values[0], values};
            });
            const fmtNum = (n) => new Intl.NumberFormat(
                lang === "fa" ? "fa-IR" : "en-US").format(n);
            const relatedFor = (kw) => (lang === "fa"
                ? [`${kw} امروز`, `${kw} چیست`, `آخرین خبر ${kw}`]
                : [`${kw} today`, `what is ${kw}`, `${kw} news`])
                .map((q, i) => ({query: q, value: [100, 64, 38][i],
                    formatted: fmtNum([100, 64, 38][i])}));
            const risingFor = (kw) => [
                {query: lang === "fa" ? `${kw} جدید` : `${kw} latest`,
                 value: 900,
                 formatted: lang === "fa" ? "افزایش ناگهانی" : "Breakout"},
                {query: lang === "fa" ? `${kw} فردا` : `${kw} tomorrow`,
                 value: 250, formatted: lang === "fa" ? "+۲۵۰٪" : "+250%"},
            ];
            const related_by_keyword = Object.fromEntries(
                keywords.map((kw) => [kw, relatedFor(kw)]));
            const rising_by_keyword = Object.fromEntries(
                keywords.map((kw) => [kw, risingFor(kw)]));
            return {keyword: keywords[0], keywords, geo, range,
                category: exploreCategory,
                explore_category: exploreCategory, property,
                timeline, error: null,
                series: keywords.map((kw, i) => ({keyword: kw,
                    values: seriesValues[i], average: averages[i]})),
                averages, regions,
                related: related_by_keyword[keywords[0]],
                rising: rising_by_keyword[keywords[0]],
                related_by_keyword, rising_by_keyword};
        }
        if (method === "GET" && parts[1] === "trends") {
            requirePermission("analytics:read");
            const geoParam = query.get("geo");
            const geo = geoParam === null ? "IR" : geoParam.toUpperCase();
            const hours = query.get("hours") === "24" ? 24 : 4;
            const activeOnly = query.get("active_only") === "true";
            const category = Number(query.get("category") || 0);
            const sort = query.get("sort") || "relevance";
            // Google's Trending-now list is per country; there is
            // no worldwide list (geo="" would default to the US),
            // so never invent worldwide rows. Explore above does
            // support worldwide and keeps working.
            if (geo === "") {
                return {geo, cached: false,
                    fetched_at: new Date().toISOString(),
                    error: "worldwide_trending_unsupported",
                    window_hours: hours, active_only: activeOnly,
                    category, sort, category_supported: false,
                    category_counts: {}, total: 0, pool_total: 0,
                    source: null, items: []};
            }
            const iranPool4 = [
                {title: "حداقل دستمزد", traffic_num: 5000, growth_percent: 1000, started_ago_minutes: 50, active: true, category_ids: [3, 9], breakdown: ["حداقل دستمزد ۱۴۰۵"], news: [{title: "خبر نمونه", url: "https://example.com", source: "نمونه"}]},
                {title: "قیمت طلا", traffic_num: 2000, growth_percent: 600, started_ago_minutes: 120, active: true, category_ids: [3], breakdown: ["قیمت طلا امروز"], news: []},
                {title: "فوتبال", traffic_num: 500, growth_percent: 400, started_ago_minutes: 180, active: false, category_ids: [17], breakdown: ["فوتبال ایران"], news: []},
                {title: "هواشناسی تهران", traffic_num: 10000, growth_percent: 200, started_ago_minutes: 30, active: true, category_ids: [20], breakdown: ["آب و هوا"], news: []},
            ];
            const iranPool24 = [...iranPool4,
                {title: "سریال نمونه", traffic_num: 20000, growth_percent: 900, started_ago_minutes: 900, active: false, category_ids: [4], breakdown: ["سریال"], news: []},
                {title: "گوشی جدید", traffic_num: 1000, growth_percent: 1500, started_ago_minutes: 1400, active: true, category_ids: [18], breakdown: ["گوشی"], news: []},
            ];
            // Sample pool for every country other than Iran
            // (Worldwide returns early above); traffic is scaled
            // per geo so switching country visibly changes the
            // list in the demo.
            const samplePool4 = [
                {title: "weather today", traffic_num: 50000, growth_percent: 300, started_ago_minutes: 40, active: true, category_ids: [20], breakdown: ["weather forecast"], news: [{title: "Sample news", url: "https://example.com", source: "Sample"}]},
                {title: "football", traffic_num: 20000, growth_percent: 800, started_ago_minutes: 90, active: true, category_ids: [17], breakdown: ["football results"], news: []},
                {title: "gold price", traffic_num: 10000, growth_percent: 500, started_ago_minutes: 150, active: true, category_ids: [3], breakdown: ["gold price today"], news: []},
                {title: "exchange rate", traffic_num: 5000, growth_percent: 250, started_ago_minutes: 200, active: false, category_ids: [3], breakdown: ["currency exchange"], news: []},
            ];
            const samplePool24 = [...samplePool4,
                {title: "new movie", traffic_num: 100000, growth_percent: 1200, started_ago_minutes: 800, active: false, category_ids: [4], breakdown: ["movie trailer"], news: []},
                {title: "new phone", traffic_num: 2000, growth_percent: 1500, started_ago_minutes: 1300, active: true, category_ids: [18], breakdown: ["phone release"], news: []},
            ];
            const hash = (str) => {
                let h = 2166136261;
                for (const ch of String(str)) {
                    h = Math.imul(h ^ ch.codePointAt(0), 16777619);
                }
                return Math.abs(h);
            };
            const basePool = geo === "IR"
                ? (hours === 24 ? iranPool24 : iranPool4)
                : (hours === 24 ? samplePool24 : samplePool4);
            const pool = basePool.map((x, i) => {
                const scaled = Math.max(100, Math.round(x.traffic_num
                    * (0.6 + (hash(`${geo}|${x.title}`) % 120) / 100)));
                return {...x, traffic_num: scaled,
                    traffic: scaled >= 1000
                        ? `${Math.round(scaled / 1000)}K+` : `${scaled}+`,
                    picture: "", rank: i + 1, relevance_rank: i + 1};
            });
            let items = pool.filter((x) =>
                (!activeOnly || x.active) &&
                (!category || x.category_ids.includes(category)));
            if (sort === "volume") items = [...items].sort((a, b) => b.traffic_num - a.traffic_num);
            if (sort === "growth") items = [...items].sort((a, b) => b.growth_percent - a.growth_percent);
            if (sort === "start") items = [...items].sort((a, b) => a.started_ago_minutes - b.started_ago_minutes);
            items = items.map((x, i) => ({...x, rank: i + 1}));
            const category_counts = {};
            pool.forEach((x) => x.category_ids.forEach((id) => {
                category_counts[id] = (category_counts[id] || 0) + 1; }));
            return {geo, cached: false, fetched_at: new Date().toISOString(),
                error: null, window_hours: hours, active_only: activeOnly,
                category, sort, category_supported: true, category_counts,
                total: items.length, pool_total: pool.length,
                source: `google-trends-realtime-${hours}h+rss`,
                items};
        }
        if (method === "GET" && parts[1] === "matomo") {
            requirePermission("analytics:read");
            return {configured: true, summary: {nb_visits: 4210, nb_uniq_visitors: 3100, nb_actions: 9800}};
        }
        if (method === "POST" && parts[1] === "purge") {
            requirePermission("analytics:settings");
            return {deleted: 0};
        }
        if (method === "GET" && parts[1] === "ga4" && parts[2] === "properties") {
            requirePermission("analytics:settings");
            return {auth_method: "oauth", selected_property_id: analyticsCfg().ga4_property_id,
                configured_measurement_id: db.settings.ga_measurement_id || "",
                properties: [{property_id: "123456789", display_name: "Demo property",
                    account_display_name: "Demo account", measurement_match: true,
                    streams: [{stream_id: "987654321", measurement_id: db.settings.ga_measurement_id || "G-DEMO12345", default_uri: "https://example.com"}]}]};
        }
        if (method === "POST" && parts[1] === "ga4" && parts[2] === "test") {
            requirePermission("analytics:settings");
            return {ok: true, property_id: analyticsCfg().ga4_property_id};
        }
        if (method === "GET" && parts[1] === "ga4" && parts[2] === "realtime") {
            requirePermission("analytics:read");
            return {
                configured: true, property_id: "123456789",
                active_users: 17, pageviews: 43,
                pages: [
                    {unifiedScreenName: "/", activeUsers: 9, screenPageViews: 21},
                    {unifiedScreenName: "/magazine", activeUsers: 5, screenPageViews: 13},
                ],
                devices: [
                    {deviceCategory: "mobile", activeUsers: 11},
                    {deviceCategory: "desktop", activeUsers: 6},
                ],
                countries: [{country: "Iran", activeUsers: 14}, {country: "Germany", activeUsers: 3}],
                by_minute: [],
            };
        }
        if (method === "GET" && parts[1] === "ga4" && parts[2] === "report") {
            requirePermission("analytics:read");
            const totals = {
                totalUsers: 8230, newUsers: 6110, sessions: 10240,
                screenPageViews: 28410, engagementRate: 0.62, bounceRate: 0.38,
                averageSessionDuration: 214, userEngagementDuration: 132,
                eventCount: 51230, keyEvents: 318, engagedSessions: 6350,
                sessionsPerUser: 1.24, screenPageViewsPerSession: 2.77,
            };
            const previous = Object.fromEntries(
                Object.entries(totals).map(([k, v]) => [k, Math.round(v * 0.88 * 100) / 100]));
            return {
                configured: true, property_id: "123456789", days: demoDays,
                start_date: demoTrend[0].date, end_date: demoTrend[demoTrend.length - 1].date,
                compare: query.get("compare") !== "false",
                totals, totals_previous: previous, trend: demoTrend,
                sources: [
                    {sessionSourceMedium: "google / organic", sessions: 5120, totalUsers: 4310, engagementRate: 0.66, keyEvents: 190},
                    {sessionSourceMedium: "(direct) / (none)", sessions: 2890, totalUsers: 2310, engagementRate: 0.58, keyEvents: 84},
                    {sessionSourceMedium: "telegram / referral", sessions: 1240, totalUsers: 980, engagementRate: 0.61, keyEvents: 31},
                ],
                campaigns: [{sessionCampaignName: "(organic)", sessions: 5120, keyEvents: 190}],
                new_vs_returning: [
                    {newVsReturning: "new", totalUsers: 6110, sessions: 6800, engagementRate: 0.59},
                    {newVsReturning: "returning", totalUsers: 2120, sessions: 3440, engagementRate: 0.71},
                ],
                top_pages: [
                    {pagePath: "/", screenPageViews: 12100, totalUsers: 6100, userEngagementDuration: 98},
                    {pagePath: "/magazine", screenPageViews: 6420, totalUsers: 3980, userEngagementDuration: 121},
                ],
                landing_pages: [
                    {landingPage: "/", sessions: 5980, engagementRate: 0.64, keyEvents: 210},
                    {landingPage: "/magazine", sessions: 2610, engagementRate: 0.6, keyEvents: 64},
                ],
                exit_pages: [
                    {pagePath: "/", exits: 4020, screenPageViews: 12100},
                    {pagePath: "/magazine", exits: 2210, screenPageViews: 6420},
                ],
                events: [
                    {eventName: "page_view", eventCount: 28410, keyEvents: 0, totalUsers: 8230},
                    {eventName: "session_start", eventCount: 10240, keyEvents: 0, totalUsers: 8230},
                    {eventName: "purchase", eventCount: 318, keyEvents: 318, totalUsers: 301},
                ],
                devices: [
                    {deviceCategory: "mobile", totalUsers: 5410, sessions: 6420, engagementRate: 0.59},
                    {deviceCategory: "desktop", totalUsers: 2620, sessions: 3560, engagementRate: 0.68},
                    {deviceCategory: "tablet", totalUsers: 200, sessions: 260, engagementRate: 0.55},
                ],
                browsers: [
                    {browser: "Chrome", totalUsers: 6120, sessions: 7610},
                    {browser: "Safari", totalUsers: 1180, sessions: 1420},
                ],
                operating_systems: [
                    {operatingSystem: "Android", totalUsers: 4980, sessions: 5890},
                    {operatingSystem: "Windows", totalUsers: 2210, sessions: 3010},
                    {operatingSystem: "iOS", totalUsers: 820, sessions: 1010},
                ],
                countries: [
                    {country: "Iran", totalUsers: 7210, sessions: 8980, engagementRate: 0.63},
                    {country: "Germany", totalUsers: 410, sessions: 520, engagementRate: 0.58},
                ],
                cities: [
                    {city: "Tehran", totalUsers: 3980, sessions: 5010},
                    {city: "Mashhad", totalUsers: 720, sessions: 890},
                ],
                demographics: [
                    {userAgeBracket: "25-34", userGender: "male", totalUsers: 2410},
                    {userAgeBracket: "25-34", userGender: "female", totalUsers: 1620},
                    {userAgeBracket: "35-44", userGender: "male", totalUsers: 1310},
                ],
            };
        }
        if (method === "GET" && parts[1] === "gsc" && parts[2] === "sites") {
            requirePermission("analytics:settings");
            return {
                sites: [
                    {site_url: "sc-domain:example.com", permission_level: "siteOwner"},
                    {site_url: "https://example.com/", permission_level: "siteOwner"},
                ],
                auth_method: "oauth",
                configured_site_url: db.settings.gsc_site_url || "https://example.com/",
            };
        }
        if (method === "GET" && parts[1] === "gsc") {
            requirePermission("analytics:read");
            // Diagnostic probe hook (demo chunk only): setting
            // localStorage lmp-demo-gsc-error=structured|string
            // makes the tab render that error shape, proving the
            // exact diagnostic reaches the page instead of the bare
            // «گزارش بارگذاری نشد» (Reza, 2026-12-16).
            const demoGscError = typeof localStorage !== "undefined"
                && localStorage.getItem("lmp-demo-gsc-error");
            if (demoGscError === "structured") {
                fail(502, "Error: 502", {
                    code: "upstream", http_status: 500,
                    google_message: "unexpected RuntimeError",
                });
            }
            if (demoGscError === "string") {
                fail(500, "Internal server error", "Internal server error");
            }
            return {
                configured: true, site_url: "https://example.com/",
                rows: [
                    {query: "whmcs module", clicks: 412, impressions: 5210, ctr: 0.079, position: 4.2},
                    {query: "license manager", clicks: 268, impressions: 3980, ctr: 0.067, position: 5.8},
                    {query: "ماژول whmcs", clicks: 190, impressions: 2410, ctr: 0.079, position: 3.9},
                ],
            };
        }
    }


    fail(404, `Demo API has no route ${method} ${path}`);
}
