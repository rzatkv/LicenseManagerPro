import {DEMO_MODE} from "../config";
// v3.0.5: single version constant (frontend/src/version.js) — the demo
// and the real app can never disagree about the version again.
import {APP_VERSION} from "../version";
// v3.0.36: the all-true animation-parts default, shared with the
// provider and AppBackdrop — the demo seed stores it verbatim so a
// fresh demo DB has every part on, like the real backend default.
import {DEFAULT_ANIMATION_PARTS} from "../animationSettings";

/**
 * Demo backend: an in-browser mock of the real FastAPI API (v2.3).
 *
 * Active only when the app is built with REACT_APP_DEMO_MODE=true
 * (the GitHub Pages demo). Data lives in localStorage so creates and
 * deletes survive a page reload, and a "Reset demo data" is available
 * via resetDemoData(). Nothing here ever talks to a server.
 */

export {DEMO_MODE};

const STORAGE_KEY = "lmp-demo-db-v35";
// Demo 2FA (v2.3): the demo secret is DEMO2FASECRET and the only accepted
// code is 123456 — the Profile page says so. Module scope so the login
// handler (which runs before the 2FA section) can use DEMO_2FA_CODE.
const DEMO_2FA_SECRET = "DEMO2FASECRET";
const DEMO_2FA_CODE = "123456";
const GITHUB_RELEASE_BASE = "https://github.com/rzatkv/LicenseManagerPro/releases/download";
// v3.0.6: panel news — seeded items mirror the repo-root news.json
// (same ids, titles, bodies and dates). GET /news in the mock returns
// these; the Dashboard in demo mode tries the live file from
// raw.githubusercontent.com first and falls back to these when offline.
const NEWS_ITEMS = [
    {id: "v339-release", title: {en: "LicenseManagerPro v3.0.39 is out", fa: "نسخه ۳٫۰٫۳۹ لایسنس منیجر پرو منتشر شد"}, body: {en: "Telegram-style active sessions, on both sides: your Profile now lists every device signed in to your account — device, platform, IP, location, login and last-active time — with the current one marked 'This device', and you can end any session, or all the others at once (ending the current one signs you out). Admins get a new Sessions page with every user's sessions, a filter by user, and the power to end any session or all of one user's sessions; every termination is audit-logged. Sessions are stored server-side by token hash only — never the raw token — and the location is never guessed: it stays empty when it cannot be determined.", fa: "نشست‌های فعال به سبک تلگرام، در هر دو سمت: پروفایل شما حالا همه دستگاه‌هایی را که به حساب شما وارد شده‌اند نشان می‌دهد — دستگاه، سیستم‌عامل، آی‌پی، مکان، زمان ورود و آخرین فعالیت — با علامت «این دستگاه» روی نشست جاری، و می‌توانید هر نشست را یا همه نشست‌های دیگر را یک‌جا پایان دهید (پایان‌دادن به نشست جاری شما را خارج می‌کند). مدیران هم صفحه جدید نشست‌ها را دارند با همه نشست‌های کاربران، فیلتر بر اساس کاربر و امکان پایان‌دادن به هر نشست یا همه نشست‌های یک کاربر؛ هر پایان‌دادن در سوابق حسابرسی ثبت می‌شود. نشست‌ها فقط با هش توکن روی سرور ذخیره می‌شوند — هرگز خود توکن — و مکان هرگز حدس زده نمی‌شود: وقتی مشخص نباشد خالی می‌ماند."}, date: "2026-12-06", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v338-release", title: {en: "LicenseManagerPro v3.0.38 is out", fa: "نسخه ۳٫۰٫۳۸ لایسنس منیجر پرو منتشر شد"}, body: {en: "Two fixes from the v3.0.37 live check: the viewer and support consoles are now completely clean — the panel no longer calls admin-only endpoints for roles that cannot use them, and permission denials stay silent instead of logging errors; and license keys are now hidden from viewers everywhere, not just in the license list — notification messages and the audit log mask keys for viewers too, while admin, manager and support still see the full keys. Also: the demo mock now mirrors the real backend's permissions exactly.", fa: "دو رفع از بررسی زنده نسخه ۳٫۰٫۳۷: کنسول بیننده و پشتیبان حالا کاملاً تمیز است — پنل دیگر درخواست‌های مخصوص ادمین را برای نقش‌هایی که به آن‌ها دسترسی ندارند نمی‌فرستد و رد دسترسی‌ها بی‌صدا می‌ماند به‌جای ثبت خطا؛ و کلیدهای لایسنس حالا همه‌جا از بیننده پنهان‌اند، نه فقط در فهرست لایسنس‌ها — پیام‌های اعلان و سوابق حسابرسی هم برای بیننده کلیدها را می‌پوشانند، در حالی که ادمین، مدیر و پشتیبان همچنان کلید کامل را می‌بینند. همچنین: دموی نمایشی حالا دقیقاً رفتار مجوزهای سامانه واقعی را تکرار می‌کند."}, date: "2026-12-04", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v337-release", title: {en: "LicenseManagerPro v3.0.37 is out", fa: "نسخه ۳٫۰٫۳۷ لایسنس منیجر پرو منتشر شد"}, body: {en: "Eleven open issues fixed in one round: dashboard widget move buttons now follow the real grid layout instead of list position, the v3.0.19 news item shows real Persian text instead of literal escape codes, the news widget shows a loading state instead of flashing empty, the login page loads correctly when the panel is served under a subpath, the social login panel fits narrow phones, the header avatar falls back to initials when its image fails, chart controls now sit inside their chart cards, the dashboard title stays readable on dark nights, clouds look like real cumulus and mountains read as layered ridges, and the Calendar Events edit flow is verified end to end. Also new: only the viewer role is hidden from license keys — admin, manager and support still see them, so support can resolve customer issues.", fa: "یازده مشکل باز در یک نسخه رفع شد: دکمه‌های جابه‌جایی ویجت‌های داشبورد حالا طبق چیدمان واقعی جدول عمل می‌کنند نه موقعیت در فهرست، خبر نسخه ۳٫۰٫۱۹ با حروف واقعی فارسی نمایش داده می‌شود به‌جای کدهای اسکیپ، ویجت اخبار هنگام بارگذاری حالت بارگذاری نشان می‌دهد به‌جای خالی چشمک زدن، صفحه ورود وقتی پنل زیر یک زیرمسیر سرو می‌شود درست بارگذاری می‌شود، پنل ورود اجتماعی در گوشی‌های باریک جا می‌شود، آواتار سربرگ هنگام خرابی تصویر به حروف اول نام برمی‌گردد، کنترل‌های نمودار حالا داخل کارت نمودار خودشان‌اند، تیتر داشبورد در شب‌های تیره خوانا می‌ماند، ابرها شبیه کومولوس واقعی‌اند و کوه‌ها مثل رشته‌کوه‌های لایه‌ای دیده می‌شوند، و ویرایش رویدادهای تقویم از ابتدا تا انتها بررسی شد. همچنین: فقط نقش بیننده کلیدهای لایسنس را نمی‌بیند — بقیه نقش‌ها مثل قبل می‌بینند تا پشتیبانی بتواند مشکلات مشتری را حل کند."}, date: "2026-12-04", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v336-release", title: {en: "LicenseManagerPro v3.0.36 is out", fa: "نسخه ۳٫۰٫۳۶ لایسنس منیجر پرو منتشر شد"}, body: {en: "Every part of the background animation can now be turned on or off, per admin, in a new Settings > Animation tab: the seasonal scene, tree sway, aurora, clouds, sun, moon and stars, snow, rain, falling leaves and petals, wind streaks, the seasonal marks on cards and buttons, the living marks that slide off and land again, and the login page orbs and rotating headline. Everything stays on by default, and a change applies immediately — no save button, no reload. Phones also get a lighter scene now: fewer snowflakes, raindrops, leaves and petals, two clouds instead of four, and no wind streaks, so the animation stays smooth on small screens.", fa: "حالا هر بخش از انیمیشن پس‌زمینه را می‌توان برای هر مدیر جداگانه روشن یا خاموش کرد، در تب جدید تنظیمات > انیمیشن: صحنه فصلی، تاب خوردن درخت‌ها، شفق قطبی، ابرها، خورشید و ماه و ستاره‌ها، برف، باران، برگ‌ها و گلبرگ‌های ریزان، رگه‌های باد، نشان‌های فصلی روی کارت‌ها و دکمه‌ها، نشان‌های زنده‌ای که سر می‌خورند و دوباره می‌نشینند، و گوی‌ها و تیتر چرخان صفحه ورود. همه بخش‌ها به‌صورت پیش‌فرض روشن‌اند و تغییر بلافاصله اعمال می‌شود — بدون دکمه ذخیره و بدون بارگذاری دوباره. گوشی‌ها هم حالا صحنه سبک‌تری دارند: دانه‌های برف و قطره‌های باران و برگ‌ها و گلبرگ‌های کمتر، دو ابر به‌جای چهار ابر و بدون رگه باد، تا انیمیشن روی صفحه‌های کوچک روان بماند."}, date: "2026-12-04", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v335-release", title: {en: "LicenseManagerPro v3.0.35 is out", fa: "نسخه ۳٫۰٫۳۵ لایسنس منیجر پرو منتشر شد"}, body: {en: "Every date field now opens a calendar picker with a Shamsi, Gregorian and Hijri switch, default Shamsi: the calendar-events date, the IPPanel birth date, and the IPPanel send time (date picker plus a time field). Whatever you pick is still stored as a Gregorian date, exactly as before. And every date shown in the panel now follows your own new Display calendar setting in Settings > General — Shamsi, Gregorian or Hijri — instead of the old site-wide calendar; the header calendar popover shares the same setting, so it can never disagree with the rest of the panel.", fa: "همه فیلدهای تاریخ حالا یک تقویم باز می‌کنند با امکان جابه‌جایی بین شمسی، میلادی و قمری، پیش‌فرض شمسی: تاریخ رویدادهای تقویم، تاریخ تولد در آی‌پی‌پنل و زمان ارسال (تقویم تاریخ به‌همراه فیلد ساعت). هر چیزی که انتخاب کنید هنوز مثل قبل به‌صورت تاریخ میلادی ذخیره می‌شود. و همه تاریخ‌های نمایش داده‌شده در پنل حالا از تنظیم جدید «تقویم نمایشی» خودتان در تنظیمات > عمومی پیروی می‌کنند — شمسی، میلادی یا قمری — به‌جای تقویم سراسری قدیمی سایت؛ تقویم بالای صفحه هم همان تنظیم را دارد، پس هیچ‌وقت با بقیه پنل اختلاف ندارد."}, date: "2026-12-03", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v334-release", title: {en: "LicenseManagerPro v3.0.34 is out", fa: "نسخه ۳٫۰٫۳۴ لایسنس منیجر پرو منتشر شد"}, body: {en: "Faster aurora, from your live check of v3.0.33. The aurora moved, but too slowly: on a desktop screen two screenshots 12 seconds apart showed the bands in almost the same places. Now the curtains sweep about twice as fast and are narrower, with real dark gaps between them, so 12 seconds of motion is obvious — the bands clearly change position and shape in green, teal and blue, still only at night. Nothing else in the scene changed: the clouds, trees, sun and everything else stay as they were.", fa: "شفق سریع‌تر، از بررسی زنده شما روی ۳٫۰٫۳۳. شفق حرکت می‌کرد ولی خیلی کند بود: روی صفحه دسکتاپ دو عکس با ۱۲ ثانیه فاصله نوارها را تقریباً سر جایشان نشان می‌داد. حالا پرده‌ها حدود دو برابر سریع‌تر جابه‌جا می‌شوند و باریک‌ترند، با فاصله‌های تیره واقعی بینشان، پس حرکت ۱۲ ثانیه‌ای واضح است — نوارها به‌روشنی جای و شکلشان را با رنگ‌های سبز و فیروزه‌ای و آبی عوض می‌کنند، هنوز فقط شب. بقیه صحنه تغییری نکرده: ابرها، درخت‌ها، خورشید و بقیه چیزها همان‌طور که بودند مانده‌اند."}, date: "2026-12-03", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v333-release", title: {en: "LicenseManagerPro v3.0.33 is out", fa: "نسخه ۳٫۰٫۳۳ لایسنس منیجر پرو منتشر شد"}, body: {en: "Fixes for the scene, from your live check of v3.0.32. The aurora finally moves the way you can see it: the curtains sweep widely across the night sky in green, teal and blue, their hems rise and fall, they brighten and fade, and their colour drifts — two screenshots seconds apart now show a clearly different sky. And the aurora only appears at night now, as it should; the day, sunrise and sunset skies are clear of it. The clouds are real cumulus now: tall tiered puffs with a towering dome, sunlit tops and shaded undersides, not flat pills. The tree trunks curve more visibly too, and the far mountains have taller summits and deeper saddles instead of a row of similar triangles.", fa: "اصلاح‌های صحنه، از بررسی زنده شما روی ۳٫۰٫۳۲. شفق قطبی بالاخره جوری حرکت می‌کند که دیده می‌شود: پرده‌ها در آسمان شب با رنگ‌های سبز و فیروزه‌ای و آبی به‌طور گسترده جابه‌جا می‌شوند، لبه‌هایشان بالا و پایین می‌روند، روشن و کم‌نور می‌شوند و رنگشان جابه‌جا می‌شود — پس دو عکس با چند ثانیه فاصله آسمان کاملاً متفاوتی نشان می‌دهند. و شفق حالا فقط شب دیده می‌شود، همان‌طور که باید باشد؛ آسمان روز و طلوع و غروب از آن خالی است. ابرها هم حالا ابرهای واقعی پف‌دارند: توده‌های لایه‌لایه با گنبدی بلند، بالای روشن و زیر سایه‌دار، نه قرص‌های تخت. تنه درخت‌ها هم خمیدگی‌شان بیشتر دیده می‌شود و کوه‌های دور قله‌های بلندتر و دره‌های عمیق‌تری دارند، به‌جای ردیفی از مثلث‌های شبیه هم."}, date: "2026-12-03", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v332-release", title: {en: "LicenseManagerPro v3.0.32 is out", fa: "نسخه ۳٫۰٫۳۲ لایسنس منیجر پرو منتشر شد"}, body: {en: "Fixes for the scene, from your live check of v3.0.31. The colourful background animation is now flowing curtains, not straight stripes: tall drapes with wavy hems and moving folds that billow and drift, so two screenshots seconds apart show a clearly different sky. The trees look closer to your reference image now: trunks taper and curve with root flares and bark texture instead of straight poles, canopies are layered maple leaves right out to a leafy edge instead of one smooth blob, and the mountains are ridged rock with stronger light and shadow faces. The clouds are puffy cumulus with soft irregular edges, not flat pills. The sunrise and sunset sun sits further in from the corner now, with clear margin all round, and the login headline stays readable on the night sky in the light theme. The user card shows the creation date in your language now, not the raw timestamp. And the trees sway gently now, as one piece bending with the live wind, instead of sliding and coming apart.", fa: "اصلاح‌های صحنه، از بررسی زنده شما روی ۳٫۰٫۳۱. انیمیشن رنگی پس‌زمینه حالا پرده‌هایی روان است، نه نوارهای مستقیم: پرده‌های بلند با لبه‌های موج‌دار و چین‌هایی که جابه‌جا می‌شوند و موج می‌زنند، پس دو عکس با چند ثانیه فاصله آسمان کاملاً متفاوتی نشان می‌دهند. درخت‌ها حالا به عکس مرجع شما نزدیک‌ترند: تنه‌ها باریک و خمیده‌اند، با ریشه‌های پهن در پایین و بافت پوست درخت، به‌جای میله‌های مستقیم؛ تاج‌ها لایه‌لایه برگ افرایند تا لبه‌ای برگی، به‌جای یک توده صاف؛ و کوه‌ها سنگ‌های خط‌الراس‌دار با سایه و روشن قوی‌ترند. ابرها پف‌دار و طبیعی‌اند با لبه‌های نرم و نامنظم، نه قرص‌های تخت. خورشید طلوع و غروب حالا با فاصله از گوشه می‌نشیند و دور آن فضای خالی است، و تیتر صفحه ورود در تم روشن روی آسمان شب خوانا می‌ماند. کارت کاربر هم حالا تاریخ ایجاد را به زبان شما نشان می‌دهد، نه زمان خام. و درخت‌ها حالا آرام و یکپارچه با باد زنده خم می‌شوند، به‌جای اینکه سُر بخورند و از هم جدا شوند."}, date: "2026-12-03", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v331-release", title: {en: "LicenseManagerPro v3.0.31 is out", fa: "نسخه ۳٫۰٫۳۱ لایسنس منیجر پرو منتشر شد"}, body: {en: "Two things from your live check of v3.0.30. First, the deployed demo itself: it was serving the wrong build, so sign-in failed for every demo account and the login logo broke — the correct demo build is deployed now and sign-in works again. Second, the scene: the colourful ribbons now drift visibly instead of sitting still, the tree canopies are made of bigger maple leaves with veins you can actually see, the trunks are warmer and curve more naturally, and the mountains have stronger light and shadow faces so the ranges read as separate ridges. In IPPanel, the account section is now just Documents — the login and my-info cards are gone — and the section navigator is a tab row; on small screens the tabs that don't fit sit behind a down-arrow that opens them as a list.", fa: "دو مورد از بررسی زنده شما روی ۳٫۰٫۳۰. اول، خود دمو: بیلد اشتباه روی دمو نصب شده بود، پس ورود با همه حساب‌های دمو ناموفق بود و لوگوی صفحه ورود خراب می‌شد — حالا بیلد درست دمو نصب شده و ورود دوباره کار می‌کند. دوم، صحنه: نوارهای رنگی حالا به‌وضوح حرکت می‌کنند و ثابت نمی‌مانند، تاج درخت‌ها از برگ‌های افرای بزرگ‌تر با رگبرگ‌هایی ساخته شده که واقعاً دیده می‌شوند، تنه‌ها گرم‌ترند و طبیعی‌تر خم می‌شوند، و کوه‌ها سایه و روشن قوی‌تری دارند تا خط‌الراس‌ها جدا از هم دیده شوند. در آی‌پی‌پنل، بخش حساب کاربری حالا فقط مدارک است — کارت‌های ورود و اطلاعات من حذف شدند — و ناوبری بخش‌ها یک نوار تب است؛ در صفحه‌های کوچک، تب‌هایی که جا نمی‌شوند پشت یک فلش رو به پایین قرار می‌گیرند که آن‌ها را به‌صورت لیست باز می‌کند."}, date: "2026-12-03", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v330-release", title: {en: "LicenseManagerPro v3.0.30 is out", fa: "نسخه ۳٫۰٫۳۰ لایسنس منیجر پرو منتشر شد"}, body: {en: "Fixes for the seasonal scene, from your live check of v3.0.29. The trees finally sway visibly: the sway now runs at a constant speed instead of easing in and out, so the tree stands in a clearly different pose in screenshots seconds apart — the identical-frames problem is gone. The colourful background animation is now distinct drifting ribbons, not a static wash, and the ribbons visibly move. The small leaf on buttons is a real lobed maple leaf now — an orange blade with dark veins and a stem you can actually see. The sunrise and sunset clouds no longer carry pale discs that looked like extra suns — there is exactly one sun per phase. The mountains are layered ridges now, with a darker foreground ridge, and the login page's rotating headline no longer prints two slides over each other.", fa: "اصلاح‌های صحنه فصلی، از بررسی زنده شما روی ۳٫۰٫۲۹. درخت‌ها بالاخره به‌وضوح تاب می‌خورند: تاب خوردن حالا با سرعت ثابت انجام می‌شود، به‌جای اینکه آهسته شروع و تمام شود، پس درخت در عکس‌هایی با چند ثانیه فاصله در حالت کاملاً متفاوتی می‌ایستد — مشکل قاب‌های یکسان رفع شد. انیمیشن رنگی پس‌زمینه حالا نوارهای مشخص و در حال حرکت است، نه یک لکه ثابت، و نوارها به‌وضوح جابه‌جا می‌شوند. برگ کوچک روی دکمه‌ها حالا یک برگ افرای واقعی با لبه‌های نوک‌تیز است — یک برگ نارنجی با رگبرگ‌های تیره و ساقه‌ای که واقعاً دیده می‌شود. ابرهای طلوع و غروب دیگر قرص‌های کمرنگی که شبیه خورشیدهای اضافه بودند ندارند — در هر حالت دقیقاً یک خورشید هست. کوه‌ها حالا خط‌الراس‌های لایه‌لایه‌اند، با یک خط‌الراس تیره در جلو، و تیتر چرخان صفحه ورود دیگر دو اسلاید را روی هم چاپ نمی‌کند."}, date: "2026-12-03", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v329-release", title: {en: "LicenseManagerPro v3.0.29 is out", fa: "نسخه ۳٫۰٫۲۹ لایسنس منیجر پرو منتشر شد"}, body: {en: "Fixes for the seasonal scene, from your live check of v3.0.28 — plus the colourful background animation is back. The day sun now shines even when it is raining (dimmed through the rain, never hidden), and at sunrise and sunset it sits genuinely low on the horizon, above the page, instead of high at the top. Leaves finally fall in the rain too — visible lobed maple leaves drifting down across the scene alongside the rain — and the leaves on the quick-access buttons are alive again: the cycle now covers those buttons, so a settled leaf slides off and a new one lands. The colourful background animation is back, layered with the seasonal scene the way AutoDS keeps it: soft brand-colour blobs drifting slowly behind the cards, in the season's colours. The trees look closer to your reference image now: canopies made of individual red, orange and yellow maple leaves instead of one smooth wash, darker branches forking out of the foliage, mountains with rock faces, and a puddle at the bottom of the scene mirroring the sky and the trees with floating leaves. Clouds show in every weather now — bright on sunny days, grey-blue in rain — so the sky is never a flat gradient. And the button leaves are bigger, with visible veins and a stem. The light theme is fixed too: one tap on the theme button now flips the whole page between light and dark, instead of changing only the label.", fa: "اصلاح‌های صحنه فصلی، از بررسی زنده شما روی ۳٫۰٫۲۸ — به‌علاوه بازگشت انیمیشن رنگی پس‌زمینه. خورشید روز حالا حتی وقتی باران می‌بارد می‌تابد (از میان باران کم‌نور، نه پنهان)، و موقع طلوع و غروب واقعاً پایین در افق می‌نشیند، بالای صفحه، به‌جای اینکه بالا در مرکز باشد. برگ‌ها بالاخره در باران هم می‌ریزند — برگ‌های افرای قابل‌مشاهده که در کنار باران روی صحنه پایین می‌آیند — و برگ‌های روی دکمه‌های دسترسی سریع دوباره زنده‌اند: چرخه حالا آن دکمه‌ها را هم شامل می‌شود، پس برگ نشسته سر می‌خورد و می‌افتد و برگ تازه‌ای می‌نشیند. انیمیشن رنگی پس‌زمینه برگشته، لایه‌لایه با صحنه فصلی، همان‌طور که AutoDS آن را نگه می‌دارد: لکه‌های نرم رنگ برند که به‌آرامی پشت کارت‌ها حرکت می‌کنند، با رنگ‌های فصل. درخت‌ها حالا به عکس مرجع شما نزدیک‌ترند: تاج‌هایی از برگ‌های افرای قرمز و نارنجی و زرد به‌جای یک سطح صاف، شاخه‌های تیره‌تر که از میان برگ‌ها شاخه می‌شوند، کوه‌هایی با سطوح سنگی، و یک برکه کوچک در پایین صحنه که آسمان و درخت‌ها را با برگ‌های شناور بازتاب می‌دهد. ابرها حالا در هر هوایی دیده می‌شوند — در روزهای آفتابی روشن، در باران خاکستری‌آبی — پس آسمان دیگر یک گرادیان صاف نیست. و برگ‌های روی دکمه‌ها بزرگ‌تر شده‌اند با رگبرگ‌ها و ساقه‌ای دیده‌شونده. تم روشن هم درست شد: یک ضربه روی دکمه تم حالا کل صفحه را بین روشن و تیره جابه‌جا می‌کند، به‌جای اینکه فقط برچسب عوض شود."}, date: "2026-12-03", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v328-release", title: {en: "LicenseManagerPro v3.0.28 is out", fa: "نسخه ۳٫۰٫۲۸ لایسنس منیجر پرو منتشر شد"}, body: {en: "Fixes for the seasonal scene, from your live check of v3.0.27: the trees now sway on rhythms that never repeat within minutes, so two screenshots seconds apart finally show different poses \\u2014 and the whole tree is visible now, canopy tops and branches included, instead of being sliced off at the top. The small mark on buttons and cards is a real lobed maple leaf now, not a five-pointed star. The leaves on buttons are alive and easier to see: the cycle runs faster, moves two or three marks at a time, prefers the buttons you can actually see, and now covers the sidebar links too. At sunrise and sunset the low sun finally shows \\u2014 a distinct orange disc at the same spot the moon sits at night \\u2014 even when it is raining (dimmed, not hidden). And the trees and mountains look more like real ones: canopies with varied leaf tones and stronger light and shade, thicker warm-brown branches that fork at the tip, and mountains with jagged rock ridgelines and visible gullies. Plus a hidden check tool: add ?tod=night, ?tod=day, ?tod=sunrise or ?tod=sunset to the address (before the #) to show any time of day at any hour, so the night, day, sunrise and sunset scenes can all be checked whenever you like.", fa: "اصلاح‌های صحنه فصلی، از بررسی زنده شما روی ۳٫۰٫۲۷: درخت‌ها حالا با ریتم‌هایی تاب می‌خورند که در چند دقیقه تکرار نمی‌شوند، پس دو عکس با چند ثانیه فاصله بالاخره حالت‌های متفاوتی نشان می‌دهند \\u2014 و کل درخت حالا دیده می‌شود، با تاج و شاخه‌ها، به‌جای اینکه از بالا بریده شود. علامت کوچک روی دکمه‌ها و کارت‌ها حالا یک برگ افرای واقعی با لبه‌های نوک‌تیز است، نه یک ستاره پنج‌پر. برگ‌های روی دکمه‌ها زنده‌اند و راحت‌تر دیده می‌شوند: چرخه سریع‌تر شده، هر بار دو یا سه علامت را جابه‌جا می‌کند، دکمه‌هایی را ترجیح می‌دهد که واقعاً دیده می‌شوند و حالا لینک‌های سایدبار را هم شامل می‌شود. موقع طلوع و غروب خورشید بالاخره خورشید پایین دیده می‌شود \\u2014 یک قرص نارنجی مشخص در همان جایی که ماه شب‌ها می‌نشیند \\u2014 حتی وقتی باران می‌بارد (کم‌نور، نه پنهان). و درخت‌ها و کوه‌ها بیشتر شبیه واقعی‌اند: تاج‌هایی با رنگ‌های متنوع برگ و نور و سایه قوی‌تر، شاخه‌های ضخیم قهوه‌ای گرم که در نوک شاخه می‌شوند، و کوه‌هایی با خط‌الراس‌های سنگی ناهموار و شیارهای دیده‌شونده. و یک ابزار پنهان برای بررسی: با افزودن ?tod=night یا ?tod=day یا ?tod=sunrise یا ?tod=sunset به آدرس (قبل از #) هر ساعت از شبانه‌روز را می‌شود نشان داد، پس صحنه‌های شب، روز، طلوع و غروب را هر وقت که بخواهید می‌شود بررسی کرد."}, date: "2026-12-03", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v327-release", title: {en: "LicenseManagerPro v3.0.27 is out", fa: "نسخه ۳٫۰٫۲۷ لایسنس منیجر پرو منتشر شد"}, body: {en: "The seasonal scene now follows the day and night: the moon and stars come out at night, the sun shines by day, and at sunrise and sunset the sun sits low on the horizon under a warm orange sky \u2014 computed from the real sunrise and sunset for your city, in every season, in both light and dark themes. The falling leaves are real fallen autumn leaves now \u2014 lobed maple-like leaves with veins and short stems, like 🍂 \u2014 and the small leaf marks on buttons and cards match them. Everything in the scene is drawn to look real now: the trees have natural irregular canopies with visible branches and bend in the wind instead of sliding, the mountains are hazy layered ranges with rock gullies, the clouds are puffy cumulus, and the moon shows its craters. And the leaves on buttons are alive: one slides off a button and falls away, and a new one lands there a little later, at random times on different buttons. And adding an event from the header calendar now opens a centred popup, like the Calendar Events page, instead of a form inside the calendar panel.", fa: "صحنه فصلی حالا شب و روز را دنبال می‌کند: شب‌ها ماه و ستاره‌ها بیرون می‌آیند، روزها خورشید می‌تابد، و موقع طلوع و غروب خورشید پایینِ افق زیر یک آسمان گرم نارنجی می‌نشیند \u2014 بر اساس طلوع و غروب واقعی شهر شما محاسبه می‌شود، در همه فصل‌ها و در هر دو تم روشن و تیره. برگ‌های در حال ریزش حالا برگ‌های پاییزی واقعی‌اند \u2014 برگ‌های افرا با چند لبهٔ نوک‌تیز، رگبرگ و ساقه کوتاه، مثل 🍂 \u2014 و علامت‌های کوچک برگ روی دکمه‌ها و کارت‌ها هم همان شکل‌اند. همه‌چیز در صحنه حالا طوری کشیده شده که واقعی به نظر برسد: درخت‌ها تاج نامنظم طبیعی با شاخه‌های دیده‌شونده دارند و در باد خم می‌شوند به‌جای اینکه سُر بخورند، کوه‌ها رشته‌های لایه‌لایه با مه و شیارهای سنگی‌اند، ابرها پف‌دار و طبیعی‌اند، و ماه دهانه‌هایش را نشان می‌دهد. و برگ‌های روی دکمه‌ها زنده‌اند: یکی از روی دکمه سر می‌خورد و می‌افتد و کمی بعد یک برگ تازه همان‌جا می‌نشیند، در زمان‌های تصادفی روی دکمه‌های مختلف. و افزودن رویداد از تقویم هدر حالا یک پنجرهٔ وسط صفحه باز می‌کند، مثل صفحهٔ رویدادهای تقویم، به‌جای فرم داخل پنجرهٔ تقویم."}, date: "2026-12-02", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v326-release", title: {en: "LicenseManagerPro v3.0.26 is out", fa: "نسخه ۳٫۰٫۲۶ لایسنس منیجر پرو منتشر شد"}, body: {en: "Fixes for the seasonal scene, from your live check of v3.0.25: the scene finally moves the way it should \u2014 trees sway, clouds drift and leaves fall visibly within seconds, on the login page and every inner page. The moon now shows at night, and the rain and snow follow the live weather for your city: the Settings connection test used to report one condition while the scene showed another, because the test answer was fixed and never read the live weather \u2014 both now read the same live Open-Meteo data, and a failed live fetch no longer invents weather or wipes the last good condition. Falling leaves pause while it rains or snows, the trees and mountains are drawn more naturally, and the seasonal scene now shows behind the login form too. The /admins address no longer opens a blank page \u2014 it takes you to User Management instead.", fa: "اصلاح‌های صحنه فصلی، از بررسی زنده شما روی ۳٫۰٫۲۵: صحنه بالاخره همان‌طور که باید حرکت می‌کند \u2014 درخت‌ها تاب می‌خورند، ابرها حرکت می‌کنند و برگ‌ها در چند ثانیه به‌وضوح می‌ریزند، در صفحه ورود و همه صفحه‌های داخلی. ماه حالا شب‌ها دیده می‌شود و باران و برف از آب‌وهوای زنده شهر شما پیروی می‌کنند: تست اتصال در تنظیمات قبلاً یک وضعیت را گزارش می‌داد و صحنه وضعیت دیگری نشان می‌داد، چون جواب تست ثابت بود و هرگز آب‌وهوای زنده را نمی‌خواند \u2014 حالا هر دو همان داده زنده Open-Meteo را می‌خوانند و اگر خواندن زنده ناموفق باشد دیگر آب‌وهوا ساخته نمی‌شود و آخرین وضعیت درست هم پاک نمی‌شود. برگ‌های در حال ریزش موقع باران یا برف متوقف می‌شوند، درخت‌ها و کوه‌ها طبیعی‌تر کشیده شده‌اند و صحنه فصلی حالا پشت فرم ورود هم دیده می‌شود. آدرس /admins دیگر صفحه خالی باز نمی‌کند \u2014 به‌جای آن به مدیریت کاربران می‌رود."}, date: "2026-12-02", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v325-release", title: {en: "LicenseManagerPro v3.0.25 is out", fa: "نسخه ۳٫۰٫۲۵ لایسنس منیجر پرو منتشر شد"}, body: {en: "The panel background is now a living seasonal scene: snow-covered trees and snowmen in winter, yellow and red leaves in autumn, fruit-bearing trees in summer and blossoming trees in spring, with mountains behind them \u2014 and the scene follows the season where you are. Live weather joins in too: snow falls when it snows, rain when it rains, clouds drift when it is cloudy and the sun shines when it is sunny, with the wind blowing the particles along. Each admin picks their own city in Profile \u2014 country, then province, then city, no typing \u2014 or lets the panel default set by the main admin in Settings decide; the main admin can also choose the weather provider, the free Open-Meteo service or OpenWeatherMap or WeatherAPI with their own key, and test the connection from Settings. The background stays purely decorative: it never covers buttons or text, and it switches off when you prefer reduced motion. Try it in the live demo: https://rzatkv.github.io/LicenseManagerPro/", fa: "پس‌زمینه پنل حالا یک صحنه زنده فصلی است: درختان پوشیده از برف و آدم‌برفی‌ها در زمستان، برگ‌های زرد و قرمز در پاییز، درختان میوه‌دار در تابستان و درختان شکوفه‌دار در بهار، با کوه‌هایی در پس‌زمینه — و صحنه فصلِ جایی را دنبال می‌کند که شما هستید. آب‌وهوای زنده هم همراه است: وقتی برف می‌بارد برف می‌بارد، وقتی باران می‌بارد باران می‌بارد، ابرها وقتی ابری است حرکت می‌کنند و وقتی آفتابی است خورشید می‌تابد، و باد ذره‌ها را با خودش می‌برد. هر مدیر شهر خودش را در پروفایل انتخاب می‌کند — اول کشور، بعد استان، بعد شهر، بدون تایپ — یا شهر پیش‌فرضی که مدیر اصلی در تنظیمات تعیین کرده اعمال می‌شود؛ مدیر اصلی می‌تواند سرویس آب‌وهوا را هم انتخاب کند، سرویس رایگان Open-Meteo یا OpenWeatherMap یا WeatherAPI با کلید خودشان، و اتصال را از تنظیمات تست کند. پس‌زمینه کاملاً تزئینی می‌ماند: هرگز دکمه‌ها یا متن را نمی‌پوشاند و اگر کاهش حرکت را ترجیح می‌دهید خاموش می‌شود. در دموی زنده امتحان کنید: https://rzatkv.github.io/LicenseManagerPro/"}, date: "2026-12-02", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v324-release", title: {en: "LicenseManagerPro v3.0.24 is out", fa: "نسخه ۳٫۰٫۲۴ لایسنس منیجر پرو منتشر شد"}, body: {en: "One fix for the Calendar Events page: it showed a 'Not Found' error at the top on the real server. The page called the events API at /api/v1/calendar-events, but the server only serves /api/calendar-events \u2014 so every list, add, edit and delete call came back 404. The calls now use the correct path, so the page loads and your events save on the server too, not just in the demo.", fa: "یک اصلاح برای صفحه رویدادهای تقویم: روی سرور واقعی بالای صفحه خطای «یافت نشد» نشان می‌داد. صفحه رویدادها را از مسیر /api/v1/calendar-events صدا می‌زد، ولی سرور فقط /api/calendar-events را دارد \u2014 پس همه فراخوانی‌های فهرست، افزودن، ویرایش و حذف با خطای ۴۰۴ برمی‌گشتند. فراخوانی‌ها حالا مسیر درست را استفاده می‌کنند، پس صفحه بارگذاری می‌شود و رویدادهای شما روی سرور هم ذخیره می‌شوند، نه فقط در دمو."}, date: "2026-12-02", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v323-release", title: {en: "LicenseManagerPro v3.0.23 is out", fa: "نسخه ۳٫۰٫۲۳ لایسنس منیجر پرو منتشر شد"}, body: {en: "The header calendar finally fits your phone: the popover is compact now, so the date converter sits within reach without scrolling \u2014 and the converter itself is three separate year, month and day fields with a Convert button, accepting Persian digits too. The month grid shows the previous and next months' days instead of blank cells, and tapping one jumps to that month. You can also add your own events to any day: they show as a dot on the day and in the day's occasions, and the new Calendar Events page under the Add-ons menu lists, edits and deletes them. IPPanel moved into the same Add-ons menu. Logos can be SVG files now, in all three logo uploads.", fa: "تقویم هدر بالاخره در گوشی جا می‌شود: پنجره جمع‌وجورتر شده، پس مبدل تاریخ بدون اسکرول در دسترس است \u2014 و خود مبدل هم سه فیلد جداگانهٔ سال، ماه و روز با دکمهٔ تبدیل شده که اعداد فارسی را هم می‌پذیرد. گرید ماه روزهای ماه قبل و بعد را به‌جای سلول‌های خالی نشان می‌دهد و با ضربه‌زدن به آن‌ها به همان ماه می‌روید. می‌توانید برای هر روز رویداد خودتان را هم اضافه کنید: به‌صورت نقطه روی آن روز و در مناسبت‌های روز نشان داده می‌شود، و صفحهٔ جدید «رویدادهای تقویم» در منوی افزونه آن‌ها را فهرست، ویرایش و حذف می‌کند. آی‌پی‌پنل هم به همان منوی افزونه منتقل شد. لوگوها حالا می‌توانند فایل SVG باشند، در هر سه آپلود لوگو."}, date: "2026-12-02", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v322-release", title: {en: "LicenseManagerPro v3.0.22 is out", fa: "نسخه ۳٫۰٫۲۲ لایسنس منیجر پرو منتشر شد"}, body: {en: "One fix from your report: the dashboard no longer leaves a wide empty gap you cannot fill. The widget grid placed widgets row by row and never backfilled the cell a wide widget left empty, so a medium widget left a whole column empty in its row \u2014 and dragging could only reorder the list, never drop a widget into that empty cell; dragging toward the gap moved the widget to the end instead. The grid now packs densely, so every empty cell is filled automatically, and an empty chart keeps its full height instead of collapsing to a dash, so rows stay even.", fa: "یک اصلاح از گزارش شما: داشبورد دیگر فاصلهٔ خالی بزرگی که نمی‌شود پرش کرد باقی نمی‌گذارد. گرید ویجت‌ها ویجت‌ها را ردیف‌به‌ردیف می‌چید و سلول خالیِ مانده از یک ویجت عریض را هرگز پر نمی‌کرد، پس یک ویجت متوسط یک ستون کامل را در ردیفش خالی می‌گذاشت \u2014 و کشیدن هم فقط ترتیب فهرست را عوض می‌کرد و هرگز نمی‌توانست ویجت را داخل آن سلول خالی بیندازد؛ کشیدن به سمت فاصلهٔ خالی ویجت را به انتها می‌برد. حالا گرید به‌صورت فشرده می‌چیند، پس هر سلول خالی خودکار پر می‌شود، و نمودار خالی هم به‌جای جمع‌شدن به یک خط تیره ارتفاع کاملش را حفظ می‌کند، پس ردیف‌ها یکدست می‌مانند."}, date: "2026-12-02", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v321-release", title: {en: "LicenseManagerPro v3.0.21 is out", fa: "نسخه ۳٫۰٫۲۱ لایسنس منیجر پرو منتشر شد"}, body: {en: "One fix from your report: the saved theme now survives logout and login. Setting a theme right after a page loaded could still be overwritten by the saved preferences arriving a moment later \u2014 the change looked applied, then the page snapped back to the default, and the overwritten value was even saved back to the server, so the next login opened with the default theme too. A change made while the saved preferences are still loading now wins over the server copy, and it is pushed to the server as soon as the load finishes \u2014 so the theme you pick is the theme you get after logging in again, on the login page as well.", fa: "یک اصلاح از گزارش شما: تم ذخیره‌شده حالا بعد از خروج و ورود دوباره می‌ماند. تنظیم تم درست بعد از بازشدن صفحه گاهی با رسیدن تنظیمات ذخیره‌شدهٔ سرور بازنویسی می‌شد \u2014 تغییر اعمال‌شده به نظر می‌رسید، بعد صفحه به تم پیش‌فرض برمی‌گشت و مقدار بازنویسی‌شده حتی دوباره روی سرور ذخیره می‌شد، پس ورود بعدی هم با تم پیش‌فرض باز می‌شد. حالا تغییری که موقع بارگذاری تنظیمات ذخیره‌شده انجام می‌شود بر نسخهٔ سرور پیروز می‌شود و به‌محض کامل‌شدن بارگذاری به سرور فرستاده می‌شود، پس تمی که انتخاب می‌کنید همان تمی است که بعد از ورود دوباره می‌بینید \u2014 در صفحهٔ ورود هم."}, date: "2026-12-01", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v320-release", title: {en: "LicenseManagerPro v3.0.20 is out", fa: "نسخه ۳٫۰٫۲۰ لایسنس منیجر پرو منتشر شد"}, body: {en: "Five fixes for things you reported from your phone and the live server. The header calendar's date converter is reachable on phones now: the popover was sized against the full viewport, so with the keyboard open the converter sat behind it and the panel could not be scrolled \u2014 it now clamps to the visible viewport, scrolls with touch, and keeps the focused converter field in view. The panel name is yours to set: Settings → General has a Persian and an English name \u2014 the Persian name shows only in Persian UI, the English name in every other language \u2014 stored on the server for every admin, driving the header brand, login page, About page and browser title. Dashboard widgets finally drag where you want them: the old HTML5 drag never fired on a fast drag and could not scroll mid-drag, so stacking widgets in your order was impossible \u2014 dragging is now pointer-based for mouse, touch and pen, with auto-scroll while you drag, an insertion line showing exactly where the widget will land, and the arrangement saved per admin. The theme no longer changes on its own: a change made before the server's saved preferences finished loading was overwritten by the stale server theme, and a change saved while the server was unreachable was lost on the next load \u2014 your change now always wins over the server copy. And logos upload as files now: saving the dark/light logo failed with 'logo_url_light must be at most 200000 characters' because the logo was stored as a giant base64 string \u2014 logos are uploaded as files, downscaled to at most 192px, and only a short path is stored; a logo already stored as a data URL is converted to a file automatically the next time you save Settings.", fa: "پنج اصلاح برای مواردی که از تلفن و سرور زنده گزارش کردید. مبدل تاریخ تقویم هدر حالا در گوشی‌ها در دسترس است: پنجرهٔ تقویم به اندازهٔ کل ویوپورت ساخته شده بود، پس با بازشدن صفحه‌کلید مبدل پشت آن می‌ماند و پنجره قابل اسکرول نبود \u2014 حالا به اندازهٔ ویوپورت قابل‌مشاهده محدود می‌شود، با لمس اسکرول می‌شود و فیلد مبدل را در دید نگه می‌دارد. نام پنل را خودتان می‌توانید تنظیم کنید: تنظیمات ← عمومی حالا یک نام فارسی و یک نام انگلیسی دارد \u2014 نام فارسی فقط در رابط فارسی نشان داده می‌شود و نام انگلیسی در همهٔ زبان‌های دیگر \u2014 روی سرور ذخیره می‌شود، برای همهٔ مدیران اعمال می‌شود و نام هدر، صفحهٔ ورود، صفحهٔ درباره و عنوان مرورگر را تعیین می‌کند. ویجت‌های داشبورد بالاخره همان‌جایی می‌روند که می‌خواهید: کشیدن قدیمی HTML5 در کشیدن سریع اصلاً شروع نمی‌شد و وسط کشیدن صفحه را اسکرول نمی‌کرد، پس چیدن ویجت‌ها به ترتیب دلخواه ممکن نبود \u2014 کشیدن حالا مبتنی بر اشاره‌گر است (ماوس، لمس و قلم)، وسط کشیدن صفحه خودکار اسکرول می‌شود، یک خط نشان می‌دهد ویجت دقیقاً کجا می‌نشیند، و چیدمان برای هر مدیر ذخیره می‌شود. تم دیگر خودبه‌خود عوض نمی‌شود: تغییری که پیش از کامل‌شدن بارگذاری تنظیمات ذخیره‌شدهٔ سرور انجام می‌شد، با تم قدیمی سرور بازنویسی می‌شد، و تغییری که موقع در دسترس‌نبودن سرور ذخیره می‌شد در بارگذاری بعدی از دست می‌رفت \u2014 حالا تغییر شما همیشه بر نسخهٔ سرور پیروز می‌شود. و لوگوها حالا به‌صورت فایل بارگذاری می‌شوند: ذخیرهٔ لوگوی تیره/روشن با خطای «logo_url_light must be at most 200000 characters» ناموفق بود، چون لوگو به‌صورت یک رشتهٔ base64 غول‌پیکر ذخیره می‌شد \u2014 لوگوها حالا به‌صورت فایل بارگذاری می‌شوند، حداکثر تا ۱۹۲ پیکسل کوچک می‌شوند و فقط یک مسیر کوتاه ذخیره می‌شود؛ لوگوی از پیش ذخیره‌شده به‌صورت data URL هم در ذخیرهٔ بعدی تنظیمات خودکار به فایل تبدیل می‌شود."}, date: "2026-12-01", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v319-release", title: {en: "LicenseManagerPro v3.0.19 is out", fa: "نسخه ۳٫۰٫۱۹ لایسنس منیجر پرو منتشر شد"}, body: {en: "One correction from your report: the Profile page is two columns on desktop again \u2014 the v3.0.18 single column was a misreading; you wanted two columns on larger screens, with Connected accounts sitting directly under Two-factor authentication. The columns are now placed explicitly, so on desktop the first column holds the profile card above change password, and the second holds Two-factor authentication above Connected accounts. On phones everything still stacks in one column in the same order. The background animation is visibly moving now too: the v3.0.18 backdrop moved on paper but the live demo's pixels barely changed, so the blobs are sharper, brighter, faster and travel further \u2014 on the login page and every inner page \u2014 proven by comparing screenshots seconds apart. Collapsed dashboard widgets fold properly now too: the grid used to stretch every block in a row to the tallest one, so a folded widget stayed tall and the quick-access block kept empty space below its buttons \u2014 blocks now end right after their own content. Dashboard lists stay the same height now too: news shows the first 2 items and every other list shows 5 rows, the rest scrolling inside the widget \u2014 the widget never grows as items are added \u2014 and the counts are admin settings in Settings \u2192 Widget settings. News is also fetched fresh from the news file on every load now, never from a cache, so a new release shows immediately. The login page also shows your saved theme from the first paint now: the theme used to live only in the app code, so until it loaded the login page showed the default theme \u2014 a tiny script now applies your saved theme before anything paints, so the login page opens in your theme immediately. There is also a header calendar now: a calendar button next to the bell opens a small dropdown with the current month, Jalali / Gregorian / Hijri switching (default Jalali, remembered per admin), occasions for the selected day in Persian and English, a date converter that jumps the grid to the converted date, and a back-to-today button \u2014 everything bundled inside the app and fully offline, so it keeps working with no internet at all. Change password is a popup now too: the Profile page shows a gradient Change password card in the same place, and tapping it opens the same form in a modal \u2014 backdrop, Escape and \u00d7 close it, and focus stays inside while it is open.", fa: "یک اصلاح از گزارش شما: صفحه پروفایل در دسکتاپ دوباره دو ستونه شد \u2014 تک‌ستونه‌شدن در ۳٫۰٫۱۸ برداشت اشتباه بود؛ شما دو ستون در صفحه‌های بزرگ‌تر می‌خواستید و فقط می‌خواستید «حساب‌های متصل» دقیقاً زیر «احراز هویت دو مرحله‌ای» باشد. ستون‌ها حالا صریح جانمایی شده‌اند، پس در دسکتاپ ستون اول کارت پروفایل را بالای تغییر رمز عبور دارد و ستون دوم احراز هویت دو مرحله‌ای را بالای حساب‌های متصل. در گوشی همه‌چیز مثل قبل در یک ستون و به همان ترتیب زیر هم می‌آید. انیمیشن پس‌زمینه هم حالا واقعاً حرکت می‌کند: پس‌زمینه ۳٫۰٫۱۸ روی کاغذ حرکت می‌کرد ولی پیکسل‌های دموی زنده تقریباً هیچ تغییری نمی‌کردند، پس لکه‌ها تیزتر، روشن‌تر، سریع‌تر شدند و بیشتر حرکت می‌کنند \u2014 در صفحه ورود و همه صفحه‌های داخلی \u2014 و با مقایسه اسکرین‌شات‌هایی با چند ثانیه فاصله ثابت شده است. ویجت‌های جمع‌شده داشبورد هم حالا درست تا می‌شوند: گرید قبلاً همه بلاک‌های یک ردیف را به اندازه بلندترین‌شان می‌کشید، پس ویجت جمع‌شده بلند می‌ماند و بلاک دسترسی سریع زیر دکمه‌هایش فضای خالی داشت \u2014 حالا هر بلاک درست بعد از محتوای خودش تمام می‌شود. فهرست‌های داشبورد هم حالا ارتفاع ثابتی دارند: اخبار ۲ مورد اول و هر فهرست دیگر ۵ ردیف را نشان می‌دهند و بقیه داخل ویجت اسکرول می‌شوند \u2014 ویجت هرگز با اضافه‌شدن موردها بلند نمی‌شود \u2014 و تعدادها تنظیمات مدیر هستند در تنظیمات ← تنظیمات ویجت‌ها. اخبار هم حالا در هر بارگذاری تازه از فایل اخبار خوانده می‌شود، هرگز از کش، پس نسخه جدید بلافاصله دیده می‌شود. صفحه ورود هم حالا تم ذخیره‌شده شما را از همان اولین نقاشی نشان می‌دهد: تم قبلاً فقط داخل کد برنامه بود، پس تا وقتی برنامه بارگذاری می‌شد صفحه ورود تم پیش‌فرض را نشان می‌داد \u2014 حالا یک اسکریپت کوچک تم ذخیره‌شده شما را پیش از هر نقاشی اعمال می‌کند، پس صفحه ورود بلافاصله با تم شما باز می‌شود. یک تقویم در هدر هم اضافه شد: دکمه تقویم کنار زنگوله یک پنجره کوچک باز می‌کند با ماه جاری، تغییر شمسی / میلادی / قمری (پیش‌فرض شمسی، برای هر مدیر ذخیره می‌شود)، مناسبت‌های روز انتخاب‌شده به فارسی و انگلیسی، مبدل تاریخ که گرید را به تاریخ تبدیل‌شده می‌برد، و دکمه بازگشت به امروز \u2014 همه‌چیز داخل برنامه است و کاملاً آفلاین کار می‌کند، پس بدون اینترنت هم کار می‌کند. تغییر رمز عبور هم حالا پنجره است: صفحه پروفایل در همان جا یک کارت گرادیانی «تغییر رمز عبور» نشان می‌دهد و با ضربه‌زدن همان فرم در یک پنجره باز می‌شود — با پس‌زمینه، Escape و × بسته می‌شود."}, date: "2026-11-30", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v318-release", title: {en: "LicenseManagerPro v3.0.18 is out", fa: "نسخه ۳٫۰٫۱۸ لایسنس منیجر پرو منتشر شد"}, body: {en: "Five fixes from your reports: on the Profile page, Connected accounts now sits directly under Two-factor authentication at every screen size — the two-column layout used to drop it under the profile card on desktop. The login page's social panel got a fresh look — a gradient heading and taller brand buttons with a hover lift. And the animated background is finally visible: the aurora blobs are brighter, bigger and twice as fast, and the login orbs drift visibly too. Settings now lets you upload a separate logo for the light theme and the dark theme \u2014 one upload used to set the same logo everywhere. The login page now follows branding changes live: rename the site or swap the logo in Settings and an already-open login page updates its name, logo, tab title and favicon without a reload — and a fresh login shows the new branding too. Reduced motion still freezes everything.", fa: "پنج اصلاح از گزارش‌های شما: در صفحه پروفایل، «حساب‌های متصل» حالا در همه اندازه‌های صفحه دقیقاً زیر «احراز هویت دو مرحله‌ای» است — چیدمان دو ستونه قبلاً آن را در دسکتاپ زیر کارت پروفایل می‌انداخت. باکس ورود با شبکه‌های اجتماعی هم ظاهر تازه‌ای گرفت — سربرگ گرادیانی و دکمه‌های برند بلندتر با افکت شناور شدن هنگام هاور. و انیمیشن پس‌زمینه بالاخره دیده می‌شود: لکه‌های شفق قطبی روشن‌تر، بزرگ‌تر و دو برابر سریع‌تر شده‌اند و گوی‌های صفحه ورود هم به‌وضوح حرکت می‌کنند. در تنظیمات حالا می‌توانید برای تم روشن و تم تیره لوگوی جداگانه آپلود کنید \u2014 قبلاً یک آپلود همان لوگو را همه‌جا می‌گذاشت. صفحه ورود حالا تغییرات هویت بصری را زنده دنبال می‌کند: نام سایت یا لوگو را در تنظیمات عوض کنید و صفحه ورودِ باز، نام، لوگو، عنوان تب و فاوآیکون را بدون ریلود به‌روز می‌کند — و ورود تازه هم هویت جدید را نشان می‌دهد. کاهش حرکت همچنان همه‌چیز را متوقف می‌کند."}, date: "2026-11-30", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
    {id: "v317-release", title: {en: "LicenseManagerPro v3.0.17 is out", fa: "نسخه ۳٫۰٫۱۷ لایسنس منیجر پرو منتشر شد"}, body: {en: "Forgot your password? The reset form is now a popup over the login page instead of a form that grows the page — the login page keeps its height, and the emailed reset link still works exactly as before. And every page now has a subtle animated backdrop: soft aurora blobs drifting behind the glass cards, switched off automatically when you prefer reduced motion.", fa: "رمز عبور را فراموش کرده‌اید؟ فرم بازنشانی حالا به‌جای فرمی که صفحه را بزرگ می‌کرد، یک پنجره بازشونده روی صفحه ورود است — صفحه ورود همان ارتفاع را حفظ می‌کند و لینک بازنشانی ایمیلی دقیقاً مثل قبل کار می‌کند. و حالا همه صفحه‌ها یک پس‌زمینه متحرک ملایم دارند: لکه‌های نرم شفق قطبی که پشت کارت‌های شیشه‌ای آرام حرکت می‌کنند، و اگر کاهش حرکت را ترجیح می‌دهید به‌صورت خودکار خاموش می‌شوند."}, date: "2026-11-30", link: "https://github.com/rzatkv/LicenseManagerPro/releases"},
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
// One module per platform (v2.3): the Downloads page links DIRECTLY to
// the GitHub release asset, so the module version always matches the
// installed app version (version parity).
const MODULES = [
    {id: "whmcs", name: "WHMCS Module", version: APP_VERSION, description: "WHMCS server module: provisions, suspends, renews and terminates licenses from WHMCS."},
    {id: "woocommerce", name: "WooCommerce Plugin", version: APP_VERSION, description: "WordPress plugin: creates a license when a WooCommerce order completes and shows the key to the customer."},
    {id: "wordpress", name: "WordPress Plugin", version: APP_VERSION, description: "WordPress plugin (no WooCommerce): license minting on demand, a shortcode and a My Licenses page."},
    {id: "joomla", name: "Joomla Component", version: APP_VERSION, description: "Joomla component: admin configuration and license actions via the API."},
    {id: "prestashop", name: "PrestaShop Module", version: APP_VERSION, description: "PrestaShop module: mints a license when an order reaches a paid status."},
    {id: "magento", name: "Magento Module", version: APP_VERSION, description: "Magento 2 module: mints a license when an order is paid, with admin configuration."},
    {id: "opencart", name: "OpenCart Extension", version: APP_VERSION, description: "OpenCart extension: admin settings and license minting on order completion."},
    {id: "shopware", name: "Shopware Plugin", version: APP_VERSION, description: "Shopware 6 plugin: mints a license when an order is placed/paid."},
    {id: "drupal", name: "Drupal Module", version: APP_VERSION, description: "Drupal module: settings form and a /user/licenses page for customers."},
    {id: "odoo", name: "Odoo Module", version: APP_VERSION, description: "Odoo module: license model, portal page and minting on sale order confirmation."},
];
const ACCESS_RIGHTS = [
    "create_license",
    "edit_license",
    "delete_license",
    "get_license_info",
    "renew_license",
    "remove_access",
    "add_access",
    "change_access_key",
    "create_temporary_access_key",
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

const isoHoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
const isoMinutesAgo = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();

// Active sessions (v3.0.39): the demo's signed-in devices. `current`
// marks the session the demo user is browsing in — the mock returns
// it as is_current, and terminating it logs the user out, exactly
// like the real backend. One current session per demo user, so a
// login switch keeps the "this device" badge truthful. Location is
// null when unknown (the UI then shows the IP only, never a fake
// place). No tokens are stored here — the API never returns them.
function seedSessions() {
    const chromeWindows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const safariIPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
    const firefoxLinux = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
    const chromeAndroid = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    const edgeWindows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    const safariMac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_2) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
    return [
        {id: 1, user_id: 1, user_agent: chromeWindows, ip: "185.10.20.30", location: "Tehran, Iran", created_at: isoDaysAgo(2), last_active_at: isoMinutesAgo(5), current: true},
        {id: 2, user_id: 1, user_agent: safariIPhone, ip: "5.160.40.12", location: "Tehran, Iran", created_at: isoDaysAgo(5), last_active_at: isoHoursAgo(2), current: false},
        {id: 3, user_id: 1, user_agent: firefoxLinux, ip: "91.98.22.7", location: null, created_at: isoDaysAgo(12), last_active_at: isoDaysAgo(1), current: false},
        {id: 4, user_id: 1, user_agent: chromeAndroid, ip: "185.10.20.31", location: null, created_at: isoDaysAgo(20), last_active_at: isoDaysAgo(3), current: false},
        {id: 5, user_id: 2, user_agent: chromeWindows, ip: "78.38.90.4", location: "Isfahan, Iran", created_at: isoDaysAgo(1), last_active_at: isoMinutesAgo(30), current: true},
        {id: 6, user_id: 2, user_agent: edgeWindows, ip: "78.38.90.5", location: null, created_at: isoDaysAgo(8), last_active_at: isoDaysAgo(6), current: false},
        {id: 7, user_id: 3, user_agent: safariMac, ip: "94.182.11.90", location: "Shiraz, Iran", created_at: isoDaysAgo(3), last_active_at: isoHoursAgo(4), current: true},
        {id: 8, user_id: 4, user_agent: chromeAndroid, ip: "2.189.44.15", location: null, created_at: isoDaysAgo(6), last_active_at: isoDaysAgo(2), current: true},
    ];
}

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

function seed() {
    const now = new Date().toISOString();
    const productGroups = [
        {id: 1, name: "Server Tools", slug: "server-tools", description: "Control panels and server software.", color: "#7B6CFF", sort_order: 0, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
        {id: 2, name: "Business Apps", slug: "business-apps", description: "CRM, helpdesk and office tools.", color: "#C1165E", sort_order: 1, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
    ];
    const products = [
        {id: 1, name: "CloudPanel Pro", slug: "cloudpanel-pro", description: "Server control panel with license management.", status: "active", billing_cycles: ["monthly", "quarterly", "annual", "lifetime"], webhook_url: "https://example.com/hooks/lmp", webhook_events: ["license.created", "license.renewed", "license.expiring"], webhook_secret: "whsec_demo_cloudpanel", group_id: 1, key_prefix: "CPN", key_segments: 4, key_segment_length: 4, max_reissues: 3, security_overrides: null, notes: "Flagship product — priority support.", created_at: isoDaysAgo(30), updated_at: isoDaysAgo(2)},
        {id: 2, name: "CRM Suite", slug: "crm-suite", description: "Customer relationship management suite.", status: "active", billing_cycles: ["monthly", "semiannual", "annual"], webhook_url: null, webhook_events: [], webhook_secret: null, group_id: 2, key_prefix: null, key_segments: 4, key_segment_length: 4, max_reissues: 0, security_overrides: null, notes: null, created_at: isoDaysAgo(20), updated_at: isoDaysAgo(5)},
        {id: 3, name: "HelpDesk", slug: "helpdesk", description: "Support ticket system for small teams.", status: "active", billing_cycles: ["monthly", "annual", "biennial"], webhook_url: null, webhook_events: [], webhook_secret: null, group_id: 1, key_prefix: "HDK", key_segments: 3, key_segment_length: 4, max_reissues: 1, security_overrides: null, notes: null, created_at: isoDaysAgo(12), updated_at: isoDaysAgo(1)},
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
        // Active sessions (v3.0.39) — see seedSessions() above.
        sessions: seedSessions(),
        nextSessionId: 9,
        // v3.0.16: demo passwords (change/forgot password rotate
        // them). Only the admin has one stored (demo1234); other
        // demo users accept any password, as before.
        demoPasswords: {1: "demo1234"},
        demoResetToken: null,
        // Built-in roles (v2.3): same permission sets as the backend seed.
        roles: [
            {id: 1, name: "Admin", slug: "admin", description: "Full access to everything.", permissions: ["*"], is_builtin: true, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
            {id: 2, name: "Manager", slug: "manager", description: "Everything except managing users and roles.", permissions: ["products:write", "licenses:create", "licenses:renew", "licenses:write", "licenses:delete", "api_keys:create", "api_keys:write", "languages:write", "settings:write", "system:check-expiring", "audit:read", "downloads:read", "security:license-locking", "security:captcha", "sms:write", "email:write", "telegram:write", "system:update-check", "dashboard:read"], is_builtin: true, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
            {id: 3, name: "Support", slug: "support", description: "Read everything; create/renew licenses and API keys.", permissions: ["licenses:create", "licenses:renew", "api_keys:create", "downloads:read", "dashboard:read"], is_builtin: true, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
            {id: 4, name: "Viewer", slug: "viewer", description: "Read-only.", permissions: ["downloads:read", "dashboard:read"], is_builtin: true, created_at: isoDaysAgo(30), updated_at: isoDaysAgo(30)},
        ],
        // Per-user preferences (v2.3): theme + dashboard layout.
        // v3.0.35: the demo admin's display calendar (calendar_system,
        // jalali | gregorian | hijri, default jalali) — the same key
        // the real backend stores per admin; the header popover, the
        // date-field picker and Settings > General all read it.
        // v3.0.36: the demo admin's animation parts (animation_parts,
        // one bool per part, all true by default) — the same key the
        // real backend stores per admin; AppBackdrop, the login page
        // and Settings > Animation all read it.
        preferences: {1: {calendar_system: "jalali", animation_parts: {...DEFAULT_ANIMATION_PARTS}}},
        // Global license-security config (v2.3): the strict default.
        licenseSecurity: {strictness: "strict", enforce_domain_lock: true, enforce_ip_lock: true, enforce_install_path_lock: true, enforce_activation_limit: true, missing_lock_behavior: "deny"},
        // Weather config (v3.0.25, seasonal background): default city
        // Tehran, free provider, no keys stored (keys are booleans
        // only — the values are never kept in the demo DB).
        weatherConfig: defaultWeatherConfig(),
        products,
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
        apiKeys: [
            // v2.3: `key` is the display prefix only; the secret lives in
            // `_secret` (never sent to the page except once, at creation,
            // as `plain_key`) — mirroring the hashed backend storage.
            {id: 1, key: "lmp_demo_A1b", _secret: "lmp_demo_A1b2C3d4E5f6G7h8", scopes: [], require_signed_requests: false, access_rights: ["create_license", "get_license_info", "renew_license"], expires_at: isoDaysFromNow(90), associated_ip: null, associated_domain: null, associated_directory: null, single_use: false, consumed: false, created_at: isoDaysAgo(30)},
            {id: 2, key: "lmp_demo_X9y", _secret: "lmp_demo_X9y8Z7w6V5u4T3s2", scopes: [], require_signed_requests: false, access_rights: ["get_license_info"], expires_at: null, associated_ip: null, associated_domain: null, associated_directory: null, single_use: true, consumed: false, created_at: isoDaysAgo(12)},
            {id: 3, key: "lmp_demo_M4n", _secret: "lmp_demo_M4n5B6v7C8x9Z0a1", scopes: ["module"], require_signed_requests: false, access_rights: ["create_license", "edit_license", "delete_license", "get_license_info", "renew_license"], expires_at: isoDaysFromNow(90), associated_ip: null, associated_domain: "example.com", associated_directory: null, single_use: false, consumed: false, created_at: isoDaysAgo(5)},
        ],
        languages: [
            {code: "en", name: "English", builtin: true, translations: {}},
            {code: "fa", name: "فارسی", builtin: true, translations: {}},
            {code: "de", name: "Deutsch (sample)", builtin: false, translations: {
                "common.appName": "License Manager Pro",
                "nav.dashboard": "Dashboard",
                "nav.products": "Produkte",
                "nav.licenses": "Lizenzen",
                "nav.apiKeys": "API-Schlüssel",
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
            daily_request_limit: "100",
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
            // v3.0.39 (animation scope): global by default — one shared
            // parts dict for everyone; per-admin mode keeps each
            // admin's own parts (stored per user, see GET
            // /users/me/preferences below).
            animation_scope: "global",
            animation_parts_global: JSON.stringify({...DEFAULT_ANIMATION_PARTS}),
            twofa_sms_pattern: "",
            twofa_sms_pattern_var: "",
            // v3.0.16: brute-force limits (main-admin-only).
            bruteforce_max_attempts: "5",
            bruteforce_ban_minutes: "15",
            system_encoding: "utf-8",
            product_notes_enabled: "on",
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
        },
        product_groups: productGroups,
        notifications: [
            {id: 1, user_id: null, title: "Welcome to v3.0.13", message: "The login page fits on phones without scrolling now — the login box sits higher on short screens.", type: "info", link: "/downloads", is_read: false, created_at: isoDaysAgo(1)},
            {id: 2, user_id: null, title: "License expiring soon", message: "License LIC-XXXX-XXXX-XXXX (HelpDesk) expires in 15 days.", type: "warning", link: "/licenses", is_read: false, created_at: isoDaysAgo(1)},
            {id: 3, user_id: null, title: "License created", message: "A new CRM Suite license was created for sales@example.com.", type: "success", link: "/licenses", is_read: true, created_at: isoDaysAgo(2)},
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
        ],
        nextLicenseId: 9,
        nextApiKeyId: 4,
        nextUserId: 5,
        nextProductId: 4,
        nextDeliveryId: 3,
        nextAuditLogId: 17,
        nextGroupId: 3,
        nextNotificationId: 4,
        nextBlacklistId: 1,
        nextActivationId: 2,
        nextRoleId: 5,
        nextCalendarEventId: 1,
        // v3.0.23: custom calendar events (GET/POST/PUT/DELETE
        // /calendar-events). Seeded empty; created events persist in
        // the demo DB (localStorage) across reloads, like everything
        // else in this mock.
        // v3.0.14: per-user linked social accounts (demo: single user).
        socialLinks: {telegram_linked: false, google_linked: false, github_linked: false},
        // v3.0.14: IPPanel demo state — patterns, phonebooks, tickets,
        // drafts, outbox/inbox, numbers, users, packages. The mock
        // routes below read/write these; the demo DB persists them.
        ippanel: {
            patterns: [
                {code: "lic-new", title: "License created", description: "Sent when a license is created", message: "License {license_key} for {product_name} is ready. Expires {expiry_date}.", variable: ["license_key", "product_name", "expiry_date"], is_share: false, state: "approved", type: "normal", created_at: isoDaysAgo(10)},
                {code: "twofa-code", title: "2FA code", description: "Two-factor login code", message: "Your verification code is {code}.", variable: ["code"], is_share: false, state: "approved", type: "normal", created_at: isoDaysAgo(20)},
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
                {id: 1, subject: "Sender number not delivering", category_id: 2, description: "Messages from +9810001234 arrive late.", status: "open", created_at: isoDaysAgo(3), interactions: [{id: 1, author: "support", description: "We are checking the route.", created_at: isoDaysAgo(2)}]},
                {id: 2, subject: "Invoice question", category_id: 1, description: "Please send the latest invoice.", status: "answered", created_at: isoDaysAgo(6), interactions: []},
            ],
            draftGroups: [
                {id: 1, title: "Promotions"},
                {id: 2, title: "Reminders"},
            ],
            drafts: [
                {id: 1, draft_group_id: 1, message: "Special offer: 20% off CloudPanel Pro this week!", created_at: isoDaysAgo(4)},
                {id: 2, draft_group_id: 2, message: "Your license expires in 3 days — renew now.", created_at: isoDaysAgo(2)},
            ],
            outbox: [
                {id: 101, bulk_id: "demo-bulk-1", from_number: "+9810001234", message: "License LIC-DEMO-1234 for CloudPanel Pro is ready.", recipients: ["+989121234567", "+989352221100"], status: "sent", created_at: isoDaysAgo(1)},
                {id: 102, bulk_id: "demo-bulk-2", from_number: "+9810001234", message: "Your verification code is 123456.", recipients: ["+989121234567"], status: "delivered", created_at: isoDaysAgo(2)},
            ],
            inbox: [
                {id: 1, from_number: "+989121234567", to_number: "+9810001234", message: "STOP", received_at: isoDaysAgo(1)},
                {id: 2, from_number: "+989352221100", to_number: "+9810001234", message: "Thanks, got it.", received_at: isoDaysAgo(3)},
            ],
            numbers: [
                {id: 1, number: "+9810001234", assigned_to: null, send: true, gets: true},
                {id: 2, number: "+9810005678", assigned_to: "demo", send: true, gets: false},
            ],
            users: [
                {id: 1, user_name: "demo", name_family: "Demo User", mobile_number: "+989121234567", email: "demo@demo.com", company: "Demo Co", status: "active", created_at: isoDaysAgo(30)},
            ],
            documents: [
                {id: 1, title: "National ID card", status: "approved"},
                {id: 2, title: "Business licence", status: "pending"},
            ],
            packages: [
                {id: 1, name: "Starter", sms_count: 1000, price: 1200000, currency: "rial"},
                {id: 2, name: "Business", sms_count: 10000, price: 10000000, currency: "rial"},
            ],
            nextPatternSeq: 3,
            nextPhonebookId: 3,
            nextContactId: 5,
            nextOptionId: 4,
            nextTicketId: 3,
            nextInteractionId: 2,
            nextDraftGroupId: 3,
            nextDraftId: 3,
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
                if (!parsed.notifications) { parsed.notifications = fresh.notifications; parsed.nextNotificationId = fresh.nextNotificationId; }
                if (!parsed.blacklist) { parsed.blacklist = []; parsed.nextBlacklistId = 1; }
                // v3.0.23: backfill the calendar-events collection for
                // demo DBs saved before v3.0.23.
                if (!parsed.calendarEvents) { parsed.calendarEvents = []; parsed.nextCalendarEventId = 1; }
                // v3.0.39: backfill the active-sessions collection for
                // demo DBs saved before v3.0.39.
                if (!parsed.sessions) { parsed.sessions = fresh.sessions; parsed.nextSessionId = fresh.nextSessionId; }
                if (!parsed.activations) { parsed.activations = []; parsed.nextActivationId = 1; }
                // v2.3 collections: backfill when a pre-v2.3 DB is loaded.
                if (!parsed.roles) { parsed.roles = fresh.roles; parsed.nextRoleId = fresh.nextRoleId; }
                if (!parsed.preferences) parsed.preferences = {};
                if (!parsed.licenseSecurity) parsed.licenseSecurity = fresh.licenseSecurity;
                // v3.0.25: backfill the weather config for demo DBs
                // saved before v3.0.25.
                if (!parsed.weatherConfig) parsed.weatherConfig = fresh.weatherConfig;
                if (parsed.users.length && !parsed.users[0].role_id) {
                    parsed.users.forEach((u, i) => {
                        u.role_id = i + 1;
                        u.display_name = u.display_name || null;
                        u.avatar_url = u.avatar_url || null;
                        u.totp_enabled = u.totp_enabled || false;
                        u.last_login_at = u.last_login_at || null;
                    });
                }
                if (parsed.apiKeys && parsed.apiKeys.length && parsed.apiKeys[0]._secret === undefined) {
                    parsed.apiKeys.forEach((k) => {
                        k._secret = k.key;
                        k.key = String(k.key).slice(0, 12);
                        k.scopes = k.scopes || [];
                        k.require_signed_requests = k.require_signed_requests || false;
                    });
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
                for (const key of ["google_client_id", "google_client_secret", "github_client_id", "github_client_secret"]) {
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

function fail(status, message) {
    const error = new Error(message);
    error.status = status;
    throw error;
}

function currentUser() {
    return db.users.find((u) => u.id === db.currentUserId) || db.users[0];
}

// Public form of an API key: prefix only, never the secret (mirrors the
// v2.3 backend). The secret is returned once, at creation/rotation, as
// `plain_key` on that response only.
function publicApiKey(k, plainKey) {
    const { _secret, ...rest } = k;
    return {...rest, plain_key: plainKey || null};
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

// v3.0.38 (Item 1): permission check mirroring the real backend's
// require_permission() — the demo roles carry the same permission
// sets as the backend seed (db.roles), so a mock endpoint guarded by
// a permission behaves exactly like the real route for every role,
// builtin or custom. Admin ("*") passes everything.
function requirePermission(permission) {
    const user = currentUser();
    const role = (db.roles || []).find((r) => r.slug === user.role);
    const perms = (role && role.permissions) || [];
    if (!perms.includes("*") && !perms.includes(permission)) {
        fail(403, `Role '${user.role}' is not allowed to perform this action`);
    }
}

// M8 (v3.0.37, user decision 2026-12-04): admin, manager AND support
// see full license keys; ONLY the viewer role (بیننده) must not see
// them. Mirrors the real backend (serialize_license(hide_key=True)):
// the key is stripped to null here, in the demo "API" layer, so a
// viewer never receives a key to render, copy or search for.
function hideLicenseKeyForViewer(license) {
    return currentUser().role === "viewer" ? {...license, key: null} : license;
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
const EDITABLE_SETTINGS = ["site_name", "site_name_fa", "site_name_en", "logo_url", "logo_url_light", "logo_url_dark", "widget_news_visible", "widget_list_rows", "daily_request_limit", "panel_domain", "maintenance_mode", "maintenance_message", "date_calendar", "strip_4byte", "twofa_channel", "twofa_sms_pattern", "twofa_sms_pattern_var", "bruteforce_max_attempts", "bruteforce_ban_minutes", "system_encoding", "product_notes_enabled", "google_client_id", "google_client_secret", "github_client_id", "github_client_secret", "animation_scope", "animation_parts_global"];
const SYSTEM_MANAGED_SETTINGS = ["app_version", "latest_version", "last_updated", "license_security", "captcha_config", "sms_config", "email_config", "telegram_config", "notification_channels", "notification_texts", "sms_ippanel_patterns", "weather_provider", "weather_default_city"];

function validateSettingValue(key, value) {
    if (key === "panel_domain") {
        if (value && !isValidHostname(value)) fail(400, "panel_domain must be a valid hostname, e.g. panel.example.com");
    } else if (key === "daily_request_limit") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 1000000) fail(400, "daily_request_limit must be between 1 and 1000000");
    } else if (key === "maintenance_mode") {
        if (value !== "on" && value !== "off") fail(400, "maintenance_mode must be 'on' or 'off'");
    } else if (key === "maintenance_message") {
        if (String(value).length > 500) fail(400, "maintenance_message must be at most 500 characters");
    } else if (key === "site_name" || key === "site_name_fa" || key === "site_name_en") {
        if (!String(value).trim() || String(value).length > 100) fail(400, `${key} must be 1-100 characters`);
    } else if (key === "logo_url" || key === "logo_url_light" || key === "logo_url_dark") {
        // A logo may be an uploaded image stored as a data URL (the
        // Settings page downscales it to ~10-30KB); the old 500-char cap
        // rejected every real logo the UI itself produced.
        if (String(value).length > 200000) fail(400, `${key} must be at most 200000 characters`);
    } else if (key === "date_calendar") {
        if (!["gregorian", "jalali", "hijri"].includes(value)) fail(400, "date_calendar must be gregorian, jalali or hijri");
    } else if (key === "strip_4byte" || key === "product_notes_enabled") {
        if (value !== "on" && value !== "off") fail(400, `${key} must be 'on' or 'off'`);
    } else if (key === "twofa_channel") {
        if (!["totp", "email", "sms"].includes(value)) fail(400, "twofa_channel must be totp, email or sms");
    } else if (key === "animation_scope") {
        // v3.0.39: the animation scope is a system setting — global
        // (one shared parts dict for everyone) or per_admin (each
        // admin's own parts); anything else is a 400.
        if (value !== "global" && value !== "per_admin") fail(400, "animation_scope must be 'global' or 'per_admin'");
    } else if (key === "animation_parts_global") {
        // v3.0.39: the shared parts dict is stored as a JSON string
        // (system-setting values are strings) — same rules as the
        // per-admin animation_parts preference: a JSON object, known
        // keys only, bool values only.
        let parsed = null;
        try { parsed = JSON.parse(String(value)); } catch (e) { parsed = null; }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail(400, "animation_parts_global must be a JSON object");
        const known = ["scene", "sway", "aurora", "clouds", "sunMoon", "snow", "rain", "leaves", "petals", "wind", "accents", "accentCycle", "loginOrbs", "loginHero"];
        for (const [k, flag] of Object.entries(parsed)) {
            if (!known.includes(k)) fail(400, `unknown animation part: ${k}`);
            if (typeof flag !== "boolean") fail(400, `animation_parts_global.${k} must be a boolean`);
        }
    } else if (key === "twofa_sms_pattern") {
        if (String(value).length > 100) fail(400, "twofa_sms_pattern must be at most 100 characters");
    } else if (key === "twofa_sms_pattern_var") {
        // Blank is allowed and means "code" (mirrors the backend).
        if (value && !/^[A-Za-z0-9_]{1,64}$/.test(String(value))) fail(400, "twofa_sms_pattern_var must be blank or 1-64 letters, digits or underscores");
    } else if (key === "bruteforce_max_attempts") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 100) fail(400, "bruteforce_max_attempts must be between 1 and 100");
    } else if (key === "bruteforce_ban_minutes") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 1440) fail(400, "bruteforce_ban_minutes must be between 1 and 1440");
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

// ---- Weather config (v3.0.25, seasonal background) --------------------
// Default (shared contract): Tehran, free provider, no keys. Keys are
// stored as booleans only, never values.
function defaultWeatherConfig() {
    return {
        provider: "open-meteo",
        default_city: {name: "Tehran", country: "Iran", countryCode: "IR", latitude: 35.6892, longitude: 51.3890},
        keysConfigured: {openweathermap: false, weatherapi: false},
    };
}

// WMO weather code -> the condition word the test/current endpoints
// return. Mirrors backend/services/weather.py exactly (same sets, same
// vocabulary 'sunny' | 'cloudy' | 'rain' | 'snow' | 'storm'; unknown
// codes return null, never an invented condition).
function openMeteoCondition(code) {
    const c = Number(code);
    if (c === 0) return "sunny";
    if (c === 1 || c === 2 || c === 3 || c === 45 || c === 48) return "cloudy";
    if (c === 51 || c === 53 || c === 55 || c === 56 || c === 57 || c === 61 || c === 63 || c === 65 || c === 66 || c === 67 || c === 80 || c === 81 || c === 82) return "rain";
    if (c === 71 || c === 73 || c === 75 || c === 77 || c === 85 || c === 86) return "snow";
    if (c === 95 || c === 96 || c === 99) return "storm";
    return null;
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
const DEFAULT_NOTIFY_TEXT = {sms: "{title}: {message}", telegram: "{title}\n{message}"};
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
    if (body && typeof body === "object" && db.settings.strip_4byte !== "off") {
        body = strip4byteDeep(body);
    }

    // ---- Auth -------------------------------------------------------------
    if (method === "POST" && barePath === "/auth/login") {
        // v3.0 CAPTCHA: verified before the password is checked (when on).
        if (!verifyLoginCaptcha(body)) fail(400, "Captcha verification failed");
        const match = db.users.find((u) => u.email === (body && body.email));
        // v3.0.16: the demo admin has a stored password (demo1234,
        // rotated by change/forgot password); other demo users
        // accept any password, as before. A login call that carries
        // no password at all (internal user-switching) is not checked.
        const demoPw = match && db.demoPasswords && db.demoPasswords[match.id];
        if (match && demoPw && body.password !== undefined && body.password !== demoPw) fail(401, "Invalid email or password");
        db.currentUserId = match ? match.id : 1;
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
    const demoPasswordOf = (userId) => (db.demoPasswords && db.demoPasswords[userId]) || "demo1234";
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
        };
    }
    if (method === "GET" && barePath === "/auth/social-links") {
        return {...demoSocialLinks()};
    }
    if (method === "POST" && barePath === "/auth/telegram") {
        if (!demoSocialLinks().telegram_linked) fail(404, "No Telegram account is linked to this user. Link it from your Profile first.");
        db.currentUserId = 1;
        save();
        return {access_token: "demo-token", token_type: "bearer"};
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
            return {access_token: "demo-token", token_type: "bearer"};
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
    // +989000000000 works too). The code IS the demo 2FA code, returned
    // as demo_code so the login page can show it — demo only, never in
    // production. Unknown numbers 404, like the real backend.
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
    if (method === "POST" && barePath === "/auth/phone/request-code") {
        const phone = normalizeDemoPhone(body && body.phone);
        if (!demoPhoneKnown(phone)) fail(404, "No account with this phone number");
        save();
        return {sent: true, destination: maskDemoPhone(phone), demo_code: DEMO_2FA_CODE};
    }
    if (method === "POST" && barePath === "/auth/phone/verify") {
        const phone = normalizeDemoPhone(body && body.phone);
        if (!demoPhoneKnown(phone)) fail(404, "No account with this phone number");
        if (!body || String(body.code).trim() !== DEMO_2FA_CODE) fail(401, "Invalid verification code");
        db.currentUserId = 1;
        save();
        return {access_token: "demo-token", token_type: "bearer"};
    }

    if (method === "GET" && barePath === "/users/me") {
        return {...currentUser()};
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
        const active = db.licenses.filter((l) => effectiveStatus(l) === "active").length;
        return {
            apiKeysCount: db.apiKeys.length,
            usersCount: db.users.length,
            activeLicenses: active,
            inactiveLicenses: db.licenses.length - active,
        };
    }
    if (method === "GET" && barePath === "/dashboard/license-trend") {
        const days = Math.min(90, Math.max(1, Number(query.get("days")) || 14));
        const points = [];
        const today = new Date();
        for (let i = days - 1; i >= 0; i--) {
            const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
            const next = new Date(d);
            next.setDate(next.getDate() + 1);
            const count = db.licenses.filter((l) => {
                const c = new Date(l.created_at);
                return c >= d && c < next;
            }).length;
            points.push({date: d.toISOString().slice(0, 10), count});
        }
        return {points};
    }
    if (method === "GET" && barePath === "/dashboard/activations-trend") {
        const days = Math.min(90, Math.max(1, Number(query.get("days")) || 14));
        const points = [];
        const today = new Date();
        for (let i = days - 1; i >= 0; i--) {
            const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
            const next = new Date(d);
            next.setDate(next.getDate() + 1);
            const count = (db.activations || []).filter((a) => {
                const c = new Date(a.created_at);
                return c >= d && c < next;
            }).length;
            points.push({date: d.toISOString().slice(0, 10), count});
        }
        return {points};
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
            let list = db.products.map((p) => ({
                ...p,
                license_count: db.licenses.filter((l) => l.product_id === p.id).length,
            }));
            const groupId = query.get("group_id");
            if (groupId != null) list = list.filter((p) => String(p.group_id) === String(groupId));
            const slug = query.get("slug");
            if (slug != null) list = list.filter((p) => p.slug === slug);
            return paginate(list, query);
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(ADMIN_MANAGER);
            if (!body || !body.name) fail(400, "Product name is required");
            // v3.0: notes are rejected while the notes feature is disabled.
            if (body.notes && db.settings.product_notes_enabled === "off") {
                fail(400, "Product & license notes are disabled in Settings → General");
            }
            const cycles = (body.billing_cycles || []).filter((c) => BILLING_CYCLES.includes(c));
            const created = {
                id: db.nextProductId++,
                name: body.name,
                slug: body.slug || body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
                description: body.description || null,
                status: body.status || "active",
                billing_cycles: cycles,
                webhook_url: body.webhook_url || null,
                webhook_events: (body.webhook_events || []).filter((e) => WEBHOOK_EVENTS.includes(e)),
                webhook_secret: body.webhook_secret || null,
                group_id: body.group_id != null ? Number(body.group_id) : null,
                key_prefix: body.key_prefix || null,
                key_segments: Number(body.key_segments) || 4,
                key_segment_length: Number(body.key_segment_length) || 4,
                max_reissues: Number(body.max_reissues) || 0,
                notes: body.notes || null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            db.products.push(created);
            logAudit("product.create", "product", created.id, {name: created.name});
            save();
            return {...created, license_count: 0};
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
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            const id = Number(parts[1]);
            const product = db.products.find((p) => p.id === id);
            if (!product) fail(404, "Product not found");
            if (method === "GET") {
                return {...product, license_count: db.licenses.filter((l) => l.product_id === id).length};
            }
            if (method === "PUT") {
                requireRole(ADMIN_MANAGER);
                if (body && body.notes && db.settings.product_notes_enabled === "off") {
                    fail(400, "Product & license notes are disabled in Settings → General");
                }
                Object.assign(product, body || {}, {updated_at: new Date().toISOString()});
                if (body && body.billing_cycles) {
                    product.billing_cycles = body.billing_cycles.filter((c) => BILLING_CYCLES.includes(c));
                }
                logAudit("product.update", "product", id, {name: product.name});
                save();
                return {...product, license_count: db.licenses.filter((l) => l.product_id === id).length};
            }
            if (method === "DELETE") {
                requireRole(ADMIN_MANAGER);
                if (db.licenses.some((l) => l.product_id === id)) {
                    fail(400, "Cannot delete product: licenses still reference this product");
                }
                db.products = db.products.filter((p) => p.id !== id);
                logAudit("product.delete", "product", id, {name: product.name});
                save();
                return {message: "Product deleted"};
            }
        }
    }

    // ---- Product groups -----------------------------------------------------
    if (parts[0] === "product-groups") {
        if (method === "GET" && parts.length === 1) {
            return paginate([...db.product_groups].sort((a, b) => (a.sort_order - b.sort_order) || a.id - b.id), query);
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
            return {...created};
        }
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            const id = Number(parts[1]);
            const group = db.product_groups.find((g) => g.id === id);
            if (!group) fail(404, "Product group not found");
            if (method === "GET") return {...group};
            if (method === "PUT") {
                requireRole(ADMIN_MANAGER);
                if (body && body.slug && body.slug !== group.slug && db.product_groups.some((g) => g.slug === body.slug)) {
                    fail(400, "Group slug already exists");
                }
                Object.assign(group, body || {}, {updated_at: new Date().toISOString()});
                save();
                return {...group};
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

    // ---- Downloads ----------------------------------------------------------
    // Direct GitHub release asset links (v2.3): the module version always
    // matches the installed app version (version parity).
    if (parts[0] === "downloads") {
        if (method === "GET" && parts.length === 1) {
            const version = db.settings.app_version || APP_VERSION;
            return MODULES.map((m) => ({
                ...m,
                download_url: `${GITHUB_RELEASE_BASE}/v${version}/licensemanagerpro-${m.id}-${version}.zip`,
                updated_at: db.settings.last_updated,
            }));
        }
        if (method === "GET" && parts.length === 2 && parts[1] === "versions") {
            const out = {};
            for (const m of MODULES) {
                out[m.id] = {local: m.version, latest: m.version, update_available: false};
            }
            return out;
        }
        if (method === "GET" && parts.length === 2) {
            // The in-browser mock cannot build a ZIP; the Downloads page
            // links to the GitHub release asset in demo mode instead.
            fail(404, "Download available in the self-hosted app");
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

    // ---- Licenses -----------------------------------------------------------
    if (parts[0] === "licenses") {
        if (method === "GET" && parts.length === 1) {
            const filter = query.get("filter") || "all";
            const productFilter = query.get("product");
            const now = new Date();
            const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const startOfWeek = new Date(startOfToday);
            startOfWeek.setDate(startOfWeek.getDate() - 6);
            const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
            let list = db.licenses.map(withEffectiveStatus);
            if (productFilter) list = list.filter((l) => String(l.product_id) === String(productFilter));
            if (filter === "active") list = list.filter((l) => l.status === "active");
            if (filter === "inactive") list = list.filter((l) => l.status !== "active");
            if (filter === "daily") list = list.filter((l) => new Date(l.created_at) >= startOfToday);
            if (filter === "weekly") list = list.filter((l) => new Date(l.created_at) >= startOfWeek);
            if (filter === "monthly") list = list.filter((l) => new Date(l.created_at) >= startOfMonth);
            // M8 (v3.0.37): viewer gets no keys, server-side (demo layer).
            list = list.map(hideLicenseKeyForViewer);
            return paginate(list, query);
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(ADMIN_MANAGER_SUPPORT);
            // v3.0: notes are rejected while the notes feature is disabled.
            if (body && body.notes && db.settings.product_notes_enabled === "off") {
                fail(400, "Product & license notes are disabled in Settings → General");
            }
            const productId = body && body.product_id ? Number(body.product_id) : null;
            let product = null;
            let expiresAt = null;
            let cycle = (body && body.billing_cycle) || null;
            if (productId) {
                product = db.products.find((p) => p.id === productId);
                if (!product) fail(400, "Product not found");
                if (cycle && !BILLING_CYCLES.includes(cycle)) {
                    fail(422, `Unknown billing cycle: ${cycle}`);
                }
                if (!cycle) fail(400, "billing_cycle is required when product_id is given");
                // Billing-cycle sync (v2.3): a cycle the product does not
                // list yet is ADDED to the product, and the license expiry
                // follows the cycle the module sent.
                if (!product.billing_cycles.includes(cycle)) {
                    product.billing_cycles = [...product.billing_cycles, cycle];
                }
                expiresAt = expiryForCycle(cycle, new Date());
            } else {
                if (!body || !body.product) fail(400, "Product name is required");
                const days = Number(body.expires_in_days) || 365;
                expiresAt = isoDaysFromNow(days);
            }
            const created = {
                id: db.nextLicenseId++,
                key: (body && body.key) || randomLicenseKey(product),
                product: product ? product.name : body.product,
                product_id: productId,
                billing_cycle: cycle,
                owner_email: (body && body.owner_email) || null,
                status: "active",
                expires_at: expiresAt,
                max_activations: Number(body && body.max_activations) || 1,
                activations: 0,
                allowed_domains: splitList(body && body.allowed_domains),
                allowed_ips: splitList(body && body.allowed_ips),
                install_path: (body && body.install_path) || null,
                reissue_count: 0,
                notes: (body && body.notes) || null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            };
            db.licenses.unshift(created);
            logAudit("license.create", "license", created.id, {product: created.product, owner_email: created.owner_email});
            // v3.0.7: pass the same context the backend sends, so the
            // editable SMS/Telegram texts (and pattern params) render
            // the real values in the demo too.
            notifyEvent("license_created", "License created", `License ${created.key} (${created.product}) was created.`, "success", "/licenses", {license_key: created.key, product_name: created.product, expiry_date: created.expires_at, user_email: created.owner_email});
            if (product && product.webhook_url) recordDelivery(product.id, "license.created", product.webhook_url);
            save();
            return {...created};
        }
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            const id = Number(parts[1]);
            const license = db.licenses.find((l) => l.id === id);
            if (!license) fail(404, "License not found");
            if (method === "GET") return hideLicenseKeyForViewer(withEffectiveStatus(license));
            if (method === "PUT") {
                requireRole(ADMIN_MANAGER_SUPPORT);
                if (body && body.notes && db.settings.product_notes_enabled === "off") {
                    fail(400, "Product & license notes are disabled in Settings → General");
                }
                const updates = {...(body || {})};
                if (updates.allowed_domains !== undefined) updates.allowed_domains = splitList(updates.allowed_domains);
                if (updates.allowed_ips !== undefined) updates.allowed_ips = splitList(updates.allowed_ips);
                Object.assign(license, updates, {updated_at: new Date().toISOString()});
                logAudit("license.update", "license", id, {product: license.product});
                save();
                return withEffectiveStatus(license);
            }
            if (method === "DELETE") {
                requireRole(ADMIN_MANAGER);
                db.licenses = db.licenses.filter((l) => l.id !== id);
                logAudit("license.delete", "license", id, {product: license.product});
                save();
                return {message: "License deleted"};
            }
        }
        if (method === "POST" && parts.length === 3 && parts[2] === "renew" && /^\d+$/.test(parts[1])) {
            requireRole(ADMIN_MANAGER_SUPPORT);
            const id = Number(parts[1]);
            const license = db.licenses.find((l) => l.id === id);
            if (!license) fail(404, "License not found");
            const base = license.expires_at && new Date(license.expires_at) > new Date()
                ? new Date(license.expires_at)
                : new Date();
            // Billing-cycle switch (v2.3 sync): ?billing_cycle=... or the
            // body's billing_cycle — expiry follows that cycle and the
            // product gains it when missing.
            const newCycle = query.get("billing_cycle") || (body && body.billing_cycle) || null;
            if (newCycle) {
                if (!BILLING_CYCLES.includes(newCycle)) fail(422, `Unknown billing cycle: ${newCycle}`);
                const product = license.product_id ? db.products.find((p) => p.id === license.product_id) : null;
                if (product && !product.billing_cycles.includes(newCycle)) {
                    product.billing_cycles = [...product.billing_cycles, newCycle];
                }
                const months = CYCLE_MONTHS[newCycle];
                if (months == null) fail(400, "Lifetime licenses do not expire and cannot be renewed");
                license.billing_cycle = newCycle;
                license.expires_at = addMonths(base, months).toISOString();
                license.status = "active";
                license.updated_at = new Date().toISOString();
                logAudit("license.renew", "license", id, {billing_cycle: newCycle});
                save();
                return withEffectiveStatus(license);
            }
            if (body && body.extend_days != null) {
                base.setDate(base.getDate() + Number(body.extend_days));
            } else if (license.billing_cycle) {
                const months = CYCLE_MONTHS[license.billing_cycle];
                if (months == null) fail(400, "Lifetime licenses do not expire and cannot be renewed");
                license.expires_at = addMonths(base, months).toISOString();
                license.status = "active";
                license.updated_at = new Date().toISOString();
                logAudit("license.renew", "license", id, {billing_cycle: license.billing_cycle});
                save();
                return withEffectiveStatus(license);
            } else {
                base.setDate(base.getDate() + 365);
            }
            license.expires_at = base.toISOString();
            license.status = "active";
            license.updated_at = new Date().toISOString();
            logAudit("license.renew", "license", id, {billing_cycle: license.billing_cycle});
            save();
            return withEffectiveStatus(license);
        }
        if (method === "POST" && parts.length === 3 && parts[2] === "reissue" && /^\d+$/.test(parts[1])) {
            requireRole(ADMIN_MANAGER_SUPPORT);
            const id = Number(parts[1]);
            const license = db.licenses.find((l) => l.id === id);
            if (!license) fail(404, "License not found");
            const product = license.product_id ? db.products.find((p) => p.id === license.product_id) : null;
            const maxReissues = product ? (product.max_reissues || 0) : 0;
            if ((license.reissue_count || 0) >= maxReissues) {
                fail(400, "This license has reached its maximum number of reissues");
            }
            license.key = randomLicenseKey(product);
            license.reissue_count = (license.reissue_count || 0) + 1;
            license.updated_at = new Date().toISOString();
            logAudit("license.reissue", "license", id, {product: license.product});
            notifyEvent("license_reissued", "License reissued", `License ${license.key} (${license.product}) was reissued.`, "info", "/licenses");
            save();
            return withEffectiveStatus(license);
        }
        if (parts.length === 3 && parts[2] === "activations" && /^\d+$/.test(parts[1])) {
            const licenseId = Number(parts[1]);
            const license = db.licenses.find((l) => l.id === licenseId);
            if (!license) fail(404, "License not found");
            if (method === "GET") {
                return (db.activations || []).filter((a) => a.license_id === licenseId);
            }
            if (method === "POST") {
                requireRole(ADMIN_MANAGER_SUPPORT);
                const fp = body && body.fingerprint;
                if (!fp) fail(400, "fingerprint is required");
                const existing = (db.activations || []).find((a) => a.license_id === licenseId && a.fingerprint === fp);
                if (existing) return {...existing};
                const count = (db.activations || []).filter((a) => a.license_id === licenseId).length;
                if (count >= (license.max_activations || 1)) fail(400, "Maximum activations reached for this license");
                const created = {
                    id: db.nextActivationId++,
                    license_id: licenseId,
                    fingerprint: fp,
                    label: (body && body.label) || null,
                    created_at: new Date().toISOString(),
                };
                db.activations.push(created);
                license.activations = count + 1;
                save();
                return {...created};
            }
        }
        if (method === "DELETE" && parts.length === 4 && parts[2] === "activations" && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[3])) {
            requireRole(ADMIN_MANAGER_SUPPORT);
            const licenseId = Number(parts[1]);
            const activationId = Number(parts[3]);
            const found = (db.activations || []).find((a) => a.id === activationId && a.license_id === licenseId);
            if (!found) fail(404, "Activation not found");
            db.activations = db.activations.filter((a) => a.id !== activationId);
            const license = db.licenses.find((l) => l.id === licenseId);
            if (license) license.activations = Math.max(0, (license.activations || 1) - 1);
            save();
            return {message: "Activation removed"};
        }
        if (method === "POST" && parts.length === 2 && parts[1] === "validate") {
            const found = db.licenses.find((l) => l.key === (body && body.key));
            if (!found) return {valid: false, detail: "License key not found", reason: "License key not found", license: null};
            if (isBlacklisted(body && body.ip, body && body.domain)) {
                return {valid: false, detail: "blocked: blacklisted", reason: "blocked: blacklisted", license: publicLicense(found)};
            }
            const failWith = (reason) => {
                const product = found.product_id ? db.products.find((p) => p.id === found.product_id) : null;
                if (product && product.webhook_url) recordDelivery(product.id, "license.validated_failed", product.webhook_url);
                save();
                return {valid: false, detail: reason, reason, license: publicLicense(found)};
            };
            const status = effectiveStatus(found);
            if (status !== "active") return failWith(`License is ${status}`);
            if (body && body.domain && found.allowed_domains && found.allowed_domains.length && !found.allowed_domains.includes(body.domain)) {
                return failWith(`Domain ${body.domain} is not allowed for this license`);
            }
            if (body && body.ip && found.allowed_ips && found.allowed_ips.length && !found.allowed_ips.includes(body.ip)) {
                return failWith(`IP ${body.ip} is not allowed for this license`);
            }
            if (body && body.install_path && found.install_path && found.install_path !== body.install_path) {
                return failWith(`Install path ${body.install_path} does not match this license`);
            }
            return {valid: true, detail: "License is valid", reason: "License is valid", license: publicLicense(found)};
        }
    }

    // ---- API keys -----------------------------------------------------------
    if (parts[0] === "api-keys") {
        if (method === "GET" && parts.length === 1) {
            const paged = paginate(db.apiKeys.map((k) => publicApiKey(k)), query);
            if (Array.isArray(paged)) return {api_keys: paged};
            return {api_keys: paged.items, total: paged.total};
        }
        if (method === "GET" && parts.length === 2 && parts[1] === "check-access") {
            const domain = query.get("domain");
            if (isBlacklisted(null, domain)) {
                fail(403, "blocked: blacklisted");
            }
            return {valid: true, access_rights: ["get_license_info"], message: "Demo key is valid"};
        }
        if (method === "POST" && parts.length === 1) {
            requireRole(ADMIN_MANAGER_SUPPORT);
            const rights = (body && body.access_rights) || [];
            for (const right of rights) {
                if (!ACCESS_RIGHTS.includes(right)) fail(400, `Invalid access right: ${right}`);
            }
            const scopes = (body && body.scopes) || [];
            if (scopes.includes("module")) {
                const days = body && body.expires_in_days != null ? Number(body.expires_in_days) : 90;
                if (![30, 90, 180, 365].includes(days)) {
                    fail(400, "Module keys expire in one of 30/90/180/365 days");
                }
            }
            const secret = (body && body.key) || `lmp_${randomToken(32)}`;
            if (db.apiKeys.some((k) => k._secret === secret)) fail(400, "API Key already exists");
            const created = {
                id: db.nextApiKeyId++,
                key: secret.slice(0, 12),
                _secret: secret,
                scopes,
                require_signed_requests: !!(body && body.require_signed_requests),
                access_rights: rights.length ? rights : (scopes.includes("module") ? ["create_license", "edit_license", "delete_license", "get_license_info", "renew_license"] : rights),
                expires_at: body && body.expires_in_days ? isoDaysFromNow(Number(body.expires_in_days)) : (scopes.includes("module") ? isoDaysFromNow(90) : null),
                associated_ip: (body && body.associated_ip) || null,
                associated_domain: (body && body.associated_domain) || null,
                associated_directory: (body && body.associated_directory) || null,
                single_use: !!(body && body.single_use),
                consumed: false,
                created_at: new Date().toISOString(),
            };
            db.apiKeys.unshift(created);
            logAudit("api_key.create", "api_key", created.id, {access_rights: created.access_rights});
            save();
            // The secret is shown ONCE, at creation.
            return publicApiKey(created, secret);
        }
        if (method === "POST" && parts.length === 3 && parts[2] === "rotate" && /^\d+$/.test(parts[1])) {
            requireRole(ADMIN_MANAGER);
            const id = Number(parts[1]);
            const key = db.apiKeys.find((k) => k.id === id);
            if (!key) fail(404, "API Key not found");
            const secret = `lmp_${randomToken(32)}`;
            key._secret = secret;
            key.key = secret.slice(0, 12);
            key.consumed = false;
            logAudit("api_key.rotate", "api_key", id, null);
            save();
            return publicApiKey(key, secret);
        }
        if (parts.length === 2 && /^\d+$/.test(parts[1])) {
            const id = Number(parts[1]);
            const key = db.apiKeys.find((k) => k.id === id);
            if (!key) fail(404, "API Key not found");
            if (method === "GET") return publicApiKey(key);
            if (method === "PUT") {
                requireRole(ADMIN_MANAGER_SUPPORT);
                if (body && body.access_rights) {
                    for (const right of body.access_rights) {
                        if (!ACCESS_RIGHTS.includes(right)) fail(400, `Invalid access right: ${right}`);
                    }
                    key.access_rights = body.access_rights;
                }
                if (body && body.scopes) key.scopes = body.scopes;
                if (body && body.require_signed_requests !== undefined) key.require_signed_requests = !!body.require_signed_requests;
                if (body && body.expires_in_days != null) key.expires_at = isoDaysFromNow(Number(body.expires_in_days));
                for (const field of ["associated_ip", "associated_domain", "associated_directory", "single_use"]) {
                    if (body && body[field] !== undefined) key[field] = body[field];
                }
                logAudit("api_key.update", "api_key", id, null);
                save();
                return publicApiKey(key);
            }
            if (method === "DELETE") {
                requireRole(ADMIN_MANAGER);
                db.apiKeys = db.apiKeys.filter((k) => k.id !== id);
                logAudit("api_key.delete", "api_key", id, null);
                save();
                return {message: "API Key deleted"};
            }
        }
    }

    // ---- Users --------------------------------------------------------------
    // v3.0.39 (animation scope): merge a stored (possibly partial,
    // possibly malformed) global parts dict over the all-true
    // defaults — the same merge the frontend provider applies.
    // Kept local (not imported from animationSettings.js) because
    // check-demo.js resolves only DEFAULT_ANIMATION_PARTS from there.
    function resolveGlobalAnimationParts(stored) {
        const merged = {...DEFAULT_ANIMATION_PARTS};
        if (stored && typeof stored === "object" && !Array.isArray(stored)) {
            for (const [k, flag] of Object.entries(stored)) {
                if (k in merged && typeof flag === "boolean") merged[k] = flag;
            }
        }
        return merged;
    }

    // v3.0.39: the GET /users/me/preferences shape — the stored
    // rows plus the synthesized "animation_scope" + effective
    // "animation_parts" (see below). The PUT return keeps echoing
    // the stored rows (pre-existing contract, asserted by
    // check-demo); only GET synthesizes the effective set.
    function effectivePreferences(me) {
        const prefs = {...(db.preferences[me.id] || {})};
        // v3.0.35: same legacy alias as the backend — a stored
        // "calendar" row (pre-v3.0.35 popover) reads back as
        // "calendar_system" when the new key was never stored.
        if (prefs.calendar_system === undefined && ["jalali", "gregorian", "hijri"].includes(prefs.calendar)) {
            prefs.calendar_system = prefs.calendar;
        }
        // v3.0.39: same synthesis as the backend — "animation_scope"
        // + the EFFECTIVE "animation_parts": global mode reads the
        // shared system store, per_admin mode the user's own stored
        // parts (all on when never stored). The stored personal
        // parts are never deleted, so flipping back to per_admin
        // restores them.
        const scope = db.settings.animation_scope === "per_admin" ? "per_admin" : "global";
        prefs.animation_scope = scope;
        if (scope === "global") {
            let globalParts = null;
            try { globalParts = JSON.parse(db.settings.animation_parts_global || "null"); } catch (e) {}
            prefs.animation_parts = resolveGlobalAnimationParts(globalParts);
        } else if (prefs.animation_parts === undefined) {
            prefs.animation_parts = {...DEFAULT_ANIMATION_PARTS};
        }
        return prefs;
    }

    if (parts[0] === "users") {
        if (method === "PUT" && parts.length === 2 && parts[1] === "me") {
            const me = currentUser();
            if (body && body.display_name !== undefined) me.display_name = body.display_name || null;
            // v3.0: phone number for SMS 2FA codes / SMS notifications.
            if (body && body.phone !== undefined) me.phone = (body.phone || "").trim() || null;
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
                return {preferences: effectivePreferences(me)};
            }
            if (method === "PUT") {
                // v3.0.35: same validation as the backend — the
                // calendar system is a plain string, jalali |
                // gregorian | hijri; anything else is a 400.
                if (body.key === "calendar_system" || body.key === "calendar") {
                    if (!["jalali", "gregorian", "hijri"].includes(body.value)) fail(400, "calendar_system must be jalali, gregorian or hijri");
                }
                // v3.0.36: same validation as the backend — the
                // animation parts are a flat dict, known keys only,
                // bool values only; anything else is a 400.
                if (body.key === "animation_parts") {
                    const known = ["scene", "sway", "aurora", "clouds", "sunMoon", "snow", "rain", "leaves", "petals", "wind", "accents", "accentCycle", "loginOrbs", "loginHero"];
                    const v = body.value;
                    if (!v || typeof v !== "object" || Array.isArray(v)) fail(400, "animation_parts must be an object");
                    for (const [k, flag] of Object.entries(v)) {
                        if (!known.includes(k)) fail(400, `unknown animation part: ${k}`);
                        if (typeof flag !== "boolean") fail(400, `animation_parts.${k} must be a boolean`);
                    }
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
            notifyEvent("user_created", "User created", `User ${created.email} (${created.role}) was created.`, "info", "/users", {user_email: created.email, role: created.role});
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
        if (!q) return {licenses: [], products: [], users: []};
        const matches = (s) => (s || "").toLowerCase().includes(q);
        const licenses = db.licenses
            .filter((l) => matches(l.key) || matches(l.product) || matches(l.owner_email))
            .slice(0, 5)
            // M8 (v3.0.37): the search title is the license key — a
            // viewer sees the product name instead, never the key.
            .map((l) => ({type: "license", id: l.id, title: currentUser().role === "viewer" ? l.product : l.key, subtitle: l.product, link: "/licenses"}));
        const products = db.products
            .filter((p) => matches(p.name) || matches(p.slug))
            .slice(0, 5)
            .map((p) => ({type: "product", id: p.id, title: p.name, subtitle: p.slug, link: "/products"}));
        const users = (currentUser().role === "admin" || currentUser().role === "manager")
            ? db.users.filter((u) => matches(u.email)).slice(0, 5).map((u) => ({type: "user", id: u.id, title: u.email, subtitle: u.role, link: "/users"}))
            : [];
        return {licenses, products, users};
    }

    // ---- Roles (v2.3) -------------------------------------------------------
    if (parts[0] === "roles") {
        if (method === "GET" && parts.length === 2 && parts[1] === "permissions") {
            // Same shape as the real backend (GET /roles/permissions returns
            // a bare array, response_model=list[str]): the Roles page reads
            // it with Array.isArray, and a wrapped {permissions: [...]}
            // object silently produced an empty checklist (v2.3.1 defect).
            return ["api_keys:create", "api_keys:write", "audit:delete", "audit:read", "blacklist:write", "dashboard:read", "downloads:read", "email:write", "languages:write", "licenses:create", "licenses:delete", "licenses:renew", "licenses:write", "notifications:write", "products:write", "roles:write", "security:captcha", "security:license-locking", "security:twofa-model", "settings:write", "sms:read", "sms:write", "system:check-expiring", "system:update", "system:update-check", "telegram:write", "users:write"];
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
        if (body && String(body.code).trim() === DEMO_2FA_CODE) {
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
    const CONFIG_ROUTES = ["sms-config", "email-config", "telegram-config", "notification-channels", "notification-texts", "notification-patterns", "weather-config", "weather-current"];
    if (parts[0] === "settings" && !CONFIG_ROUTES.includes(parts[1])) {
        if (method === "GET" && parts.length === 1) {
            // v3.0.16: the raw OAuth secrets never leave the API (like
            // the JSON configs above) — only the boolean *_configured
            // flags, mirroring the backend list endpoint.
            const {captcha_config: _hidden, sms_config: _sms, email_config: _email, telegram_config: _tg, google_client_secret: _gsec, github_client_secret: _ghsec, ...rest} = db.settings;
            return {...rest, google_client_secret_configured: Boolean(_gsec), github_client_secret_configured: Boolean(_ghsec)};
        }
        if (parts.length === 2) {
            const key = decodeURIComponent(parts[1]);
            if (key === "captcha_config") fail(404, "Setting not found");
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
                // v3.0.39: the animation scope + the shared global parts
                // are main-admin-only too (same pattern).
                if (["twofa_channel", "twofa_sms_pattern", "twofa_sms_pattern_var", "bruteforce_max_attempts", "bruteforce_ban_minutes", "animation_scope", "animation_parts_global"].includes(key) && currentUser().role !== "admin") fail(403, "Only the main admin can change this setting");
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

    // ---- Weather config + current weather (v3.0.25) ---------------------
    // Mirrors the real backend contract exactly:
    // GET /settings/weather-config -> {provider, default_city, keysConfigured:{openweathermap, weatherapi}}
    // PUT /settings/weather-config {provider?, default_city?, api_key_openweathermap?, api_key_weatherapi?}
    //   (empty-string key = keep existing; a non-empty key only flips
    //   keysConfigured true — the value itself is NEVER stored)
    // POST /settings/weather-config/test {} -> {ok, provider, condition, temperatureC, windSpeedKmh, windDirectionDeg}
    //   or {ok:false, provider, error:'invalid_key'|'unreachable'|'no_key'|'unknown'}
    // GET /settings/weather-current -> live Open-Meteo read for the
    //   effective city (query latitude/longitude win, else the default
    //   city, else Tehran). Backend parity (services/weather.py):
    //   the test endpoint and the current endpoint MUST agree — both
    //   read live Open-Meteo for open-meteo, so a test that says snow
    //   while the scene shows leaves is impossible. v3.0.26 fix: the
    //   test used to return a hard-coded canned "snow, -2°C" and the
    //   current endpoint used to return the same canned snow on ANY
    //   fetch failure (labelled source 'live'), so the two endpoints
    //   disagreed with live weather and with each other whenever live
    //   Tehran was not snow. Now a failed live fetch is reported
    //   honestly — test: {ok:false, error:'unreachable'}; current:
    //   {condition:null, source:'season-only'} — and the hook keeps
    //   the last known condition and retries promptly instead of
    //   painting invented snow. The canned snow survives ONLY as the
    //   demo simulation for KEYED providers (the demo never stores
    //   key values, so it cannot really call OpenWeatherMap /
    //   WeatherAPI). The mock does NOT import weather.js
    //   (check-demo.js loads this file via `new Function` and only
    //   stubs the config/version imports) — the tiny fetch below is
    //   inline, shared by both endpoints.
    const WEATHER_CANNED = {ok: true, condition: "snow", temperatureC: -2, windSpeedKmh: 12, windDirectionDeg: 290};
    // One live Open-Meteo read, shared by the test and current
    // endpoints so they can never disagree. Returns {status: "live",
    // condition, temperatureC, windSpeedKmh, windDirectionDeg} — with
    // condition null for an unmapped WMO code (backend parity: never
    // invent a condition) — or {status: "failed"} on any fetch
    // failure (offline, non-2xx, timeout, malformed payload).
    async function fetchOpenMeteoLive(latitude, longitude) {
        if (typeof fetch !== "function") return {status: "failed"};
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
            const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code,wind_speed_10m,wind_direction_10m`, {signal: controller.signal});
            if (!res || !res.ok) return {status: "failed"};
            const data = await res.json();
            const cur = data && data.current;
            if (!cur || typeof cur.temperature_2m !== "number") return {status: "failed"};
            return {
                status: "live",
                condition: openMeteoCondition(cur.weather_code),
                temperatureC: cur.temperature_2m,
                windSpeedKmh: cur.wind_speed_10m ?? null,
                windDirectionDeg: cur.wind_direction_10m ?? null,
            };
        } catch (e) {
            return {status: "failed"};
        } finally {
            clearTimeout(timer);
        }
    }
    const weatherCfg = () => {
        if (!db.weatherConfig) db.weatherConfig = defaultWeatherConfig();
        return db.weatherConfig;
    };
    const publicWeatherConfig = () => {
        const cfg = weatherCfg();
        return {
            provider: cfg.provider || "open-meteo",
            default_city: cfg.default_city ? {...cfg.default_city} : null,
            keysConfigured: {...(cfg.keysConfigured || {openweathermap: false, weatherapi: false})},
        };
    };
    if (parts[0] === "settings" && parts[1] === "weather-config") {
        if (method === "GET" && parts.length === 2) {
            return publicWeatherConfig();
        }
        if (method === "PUT" && parts.length === 2) {
            requireRole(ADMIN_MANAGER);
            const patch = body || {};
            const cfg = weatherCfg();
            if (patch.provider != null) {
                if (!["open-meteo", "openweathermap", "weatherapi"].includes(patch.provider)) fail(400, "provider must be open-meteo, openweathermap or weatherapi");
                cfg.provider = patch.provider;
            }
            if (patch.default_city !== undefined) {
                if (patch.default_city !== null) {
                    const c = patch.default_city;
                    if (!c || !c.name || typeof c.latitude !== "number" || typeof c.longitude !== "number") fail(400, "default_city must be a location {name, country, countryCode, latitude, longitude} or null");
                }
                cfg.default_city = patch.default_city ? {...patch.default_city} : null;
            }
            // Keys are write-only booleans: a non-empty value marks the
            // provider configured; the value itself is never stored.
            if (typeof patch.api_key_openweathermap === "string" && patch.api_key_openweathermap !== "") cfg.keysConfigured.openweathermap = true;
            if (typeof patch.api_key_weatherapi === "string" && patch.api_key_weatherapi !== "") cfg.keysConfigured.weatherapi = true;
            logAudit("setting.update", "setting", "weather_config", {provider: cfg.provider});
            save();
            return publicWeatherConfig();
        }
        if (method === "POST" && parts.length === 3 && parts[2] === "test") {
            requireRole(ADMIN_MANAGER);
            const cfg = weatherCfg();
            const provider = cfg.provider || "open-meteo";
            if (provider === "open-meteo") {
                // Live, like the real backend (test_weather_config calls
                // fetch_weather directly): the test reads the default
                // city from the same live provider the scene uses, so
                // the two can never disagree. A failed live read is
                // reported as unreachable, never faked as snow.
                const city = cfg.default_city || defaultWeatherConfig().default_city;
                const live = await fetchOpenMeteoLive(city.latitude, city.longitude);
                if (live.status !== "live") return {ok: false, provider, error: "unreachable"};
                return {ok: true, provider, condition: live.condition, temperatureC: live.temperatureC, windSpeedKmh: live.windSpeedKmh, windDirectionDeg: live.windDirectionDeg};
            }
            if (!cfg.keysConfigured[provider]) return {ok: false, provider, error: "no_key"};
            // Keyed provider with a key configured: the demo never
            // stores key values, so it cannot really call the
            // provider — the canned snow stands in as the demo
            // simulation (same as before; check-demo asserts it).
            return {...WEATHER_CANNED, provider};
        }
    }
    if (method === "GET" && parts[0] === "settings" && parts[1] === "weather-current") {
        const cfg = weatherCfg();
        const city = cfg.default_city || defaultWeatherConfig().default_city;
        const latitude = Number(query.get("latitude") || city.latitude);
        const longitude = Number(query.get("longitude") || city.longitude);
        const live = await fetchOpenMeteoLive(latitude, longitude);
        if (live.status !== "live") {
            // Backend parity (resolve_weather): every provider down
            // means season-only, never invented weather. The hook
            // keeps the last known condition and retries in 60s, so
            // a blip does not blank the scene to leaves either.
            return {ok: true, condition: null, temperatureC: null, windSpeedKmh: null, windDirectionDeg: null, source: "season-only"};
        }
        // An unmapped WMO code means "no condition", not an invented
        // one (backend parity) — source stays 'live', condition null,
        // and the hook renders season-only for it.
        return {
            ok: true,
            condition: live.condition,
            temperatureC: live.temperatureC,
            windSpeedKmh: live.windSpeedKmh,
            windDirectionDeg: live.windDirectionDeg,
            source: "live",
        };
    }

    // ---- Active sessions (v3.0.39, Telegram-style Devices) ----------
    // Mirrors the real backend contract exactly: /sessions/me returns
    // the caller's own sessions with is_current on the browsing one
    // (current first); /sessions/admin is admin-only and carries the
    // owner's name/email per row. Terminating the current session
    // removes it — the frontend then logs the user out. All deletes
    // answer {deleted: count} (single deletes: 1). The mock keeps the
    // collection in the demo DB, so a terminated session stays gone
    // across reloads until the demo data is reset.
    const demoSessions = () => {
        if (!db.sessions) { const fresh = seed(); db.sessions = fresh.sessions; db.nextSessionId = fresh.nextSessionId; }
        return db.sessions;
    };
    const mySessionView = (s) => ({id: s.id, user_agent: s.user_agent, ip: s.ip, location: s.location, created_at: s.created_at, last_active_at: s.last_active_at, is_current: !!s.current});
    const adminSessionView = (s) => {
        const u = db.users.find((x) => x.id === s.user_id) || {};
        return {id: s.id, user_id: s.user_id, user_email: u.email || "", user_name: u.display_name || u.email || "", user_agent: s.user_agent, ip: s.ip, location: s.location, created_at: s.created_at, last_active_at: s.last_active_at};
    };
    if (parts[0] === "sessions" && parts[1] === "me" && method === "GET" && parts.length === 2) {
        const me = currentUser();
        const list = demoSessions()
            .filter((s) => s.user_id === me.id)
            .map(mySessionView)
            .sort((a, b) => (b.is_current - a.is_current) || (new Date(b.last_active_at) - new Date(a.last_active_at)));
        return {sessions: list};
    }
    if (parts[0] === "sessions" && parts[1] === "me" && method === "DELETE" && parts.length === 3 && parts[2] === "others") {
        const me = currentUser();
        const before = demoSessions().length;
        db.sessions = demoSessions().filter((s) => !(s.user_id === me.id && !s.current));
        const deleted = before - db.sessions.length;
        save();
        return {deleted};
    }
    if (parts[0] === "sessions" && parts[1] === "me" && method === "DELETE" && parts.length === 3) {
        const me = currentUser();
        const id = Number(parts[2]);
        const found = demoSessions().find((s) => s.id === id && s.user_id === me.id);
        if (!found) fail(404, `Session ${id} not found`);
        db.sessions = demoSessions().filter((s) => s.id !== id);
        save();
        return {deleted: 1};
    }
    if (parts[0] === "sessions" && parts[1] === "admin" && method === "GET" && parts.length === 2) {
        requireRole(["admin"]);
        const q = (query.get("search") || "").trim().toLowerCase();
        let list = demoSessions().map(adminSessionView);
        if (q) {
            list = list.filter((s) => (s.user_email || "").toLowerCase().includes(q) || (s.user_name || "").toLowerCase().includes(q));
        }
        list.sort((a, b) => new Date(b.last_active_at) - new Date(a.last_active_at));
        return {sessions: list};
    }
    if (parts[0] === "sessions" && parts[1] === "admin" && parts[2] === "user" && method === "DELETE" && parts.length === 4) {
        requireRole(["admin"]);
        const userId = Number(parts[3]);
        const before = demoSessions().length;
        db.sessions = demoSessions().filter((s) => s.user_id !== userId);
        const deleted = before - db.sessions.length;
        if (!deleted) fail(404, `No sessions found for user ${userId}`);
        save();
        return {deleted};
    }
    if (parts[0] === "sessions" && parts[1] === "admin" && method === "DELETE" && parts.length === 3) {
        requireRole(["admin"]);
        const id = Number(parts[2]);
        const before = demoSessions().length;
        db.sessions = demoSessions().filter((s) => s.id !== id);
        if (db.sessions.length === before) fail(404, `Session ${id} not found`);
        save();
        return {deleted: 1};
    }

    // ---- Audit logs ---------------------------------------------------------
    if (parts[0] === "audit-logs" && method === "GET" && parts.length === 1) {
        requireRole(ADMIN_MANAGER);
        const entity = query.get("entity");
        const actor = query.get("actor");
        const channel = query.get("channel");
        let list = [...(db.audit_logs || [])];
        if (entity) list = list.filter((l) => l.entity === entity);
        if (actor) list = list.filter((l) => (l.actor_email || "").toLowerCase().includes(actor.toLowerCase()));
        if (channel) {
            const prefixes = {email: "notify.email_", sms: "notify.sms_", telegram: "notify.telegram_", twofa: "twofa.", system: "service_status."};
            if (!(channel in prefixes)) fail(400, `Unknown channel: ${channel}`);
            list = list.filter((l) => (l.action || "").startsWith(prefixes[channel]));
        }
        // M8 remainder (v3.0.38): mirror the backend — a viewer-role
        // caller who reaches this endpoint gets key fields nulled and
        // free text redacted in the details (the gate above 403s the
        // builtin viewer today; this is the stripping itself).
        list = list.map((l) => ({...l, details: redactLicenseKeysFromDetails(l.details)}));
        return paginate(list, query);
    }
    // v3.0: single delete + clear-all (admin only).
    if (parts[0] === "audit-logs" && method === "DELETE" && parts.length === 2) {
        requireRole(["admin"]);
        const id = Number(parts[1]);
        const before = (db.audit_logs || []).length;
        db.audit_logs = (db.audit_logs || []).filter((l) => l.id !== id);
        if (db.audit_logs.length === before) fail(404, `Audit log ${id} not found`);
        save();
        return {message: `Activity history entry ${id} deleted successfully`};
    }
    if (parts[0] === "audit-logs" && method === "DELETE" && parts.length === 1) {
        requireRole(["admin"]);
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
    // network, so nothing is really probed). v3.0.38 (Item 1): guarded
    // by dashboard:read like the real backend (every builtin role
    // holds it) - the old requireRole(["admin"]) denied viewer,
    // support and manager here while the real route allows them, so
    // the dashboard logged a console error for those roles on every visit.
    if (method === "GET" && barePath === "/system/service-status") {
        requirePermission("dashboard:read");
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
    // /api/sms/test. v3.0.38 (Item 1): guarded by sms:read like the
    // real backend — only the admin holds it among the builtin roles.
    if (method === "GET" && barePath === "/sms/balance") {
        requirePermission("sms:read");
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
    // aggregated from the demo audit-log channel stream. v3.0.38
    // (Item 1): guarded by dashboard:read like the real backend
    // (every builtin role holds it) — see /system/service-status.
    if (method === "GET" && barePath === "/system/sending-stats") {
        requirePermission("dashboard:read");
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
        const IP_PROVINCES = [{id: 1, title: "Tehran"}, {id: 2, title: "Isfahan"}, {id: 3, title: "Fars"}, {id: 4, title: "Khorasan Razavi"}, {id: 5, title: "East Azerbaijan"}];
        const IP_COUNTIES = {1: [{id: 11, title: "Tehran"}, {id: 12, title: "Shemiranat"}], 2: [{id: 21, title: "Isfahan"}, {id: 22, title: "Kashan"}], 3: [{id: 31, title: "Shiraz"}], 4: [{id: 41, title: "Mashhad"}], 5: [{id: 51, title: "Tabriz"}]};
        const IP_CITIES = {11: [{id: 111, title: "Tehran"}, {id: 112, title: "Karaj"}], 12: [{id: 121, title: "Shemiran"}], 21: [{id: 211, title: "Isfahan"}], 22: [{id: 221, title: "Kashan"}], 31: [{id: 311, title: "Shiraz"}], 41: [{id: 411, title: "Mashhad"}], 51: [{id: 511, title: "Tabriz"}]};
        const IP_GENDERS = [{id: 1, title: "Male"}, {id: 2, title: "Female"}];
        const IP_JOB_CATEGORIES = [{id: 1, title: "IT & Software"}, {id: 2, title: "Healthcare"}, {id: 3, title: "Education"}];
        const IP_JOB_SUB = {1: [{id: 11, title: "Developer"}, {id: 12, title: "DevOps"}], 2: [{id: 21, title: "Doctor"}, {id: 22, title: "Nurse"}], 3: [{id: 31, title: "Teacher"}]};
        const rest = parts.slice(1);


        // Send lookups.
        if (method === "GET" && barePath === "/ippanel/send/provinces") return IP_PROVINCES;
        if (method === "GET" && barePath === "/ippanel/send/counties") return IP_COUNTIES[Number(query.get("province_id"))] || [];
        if (method === "GET" && barePath === "/ippanel/send/cities") return IP_CITIES[Number(query.get("county_id"))] || [];
        if (method === "GET" && barePath === "/ippanel/send/genders") return IP_GENDERS;
        if (method === "GET" && barePath === "/ippanel/send/v2/counts") {
            const provinceId = Number(query.get("province_id"));
            if (!provinceId) fail(400, "province_id is required");
            return {province_id: provinceId, from_age: query.get("from_age"), to_age: query.get("to_age"), county_id: query.get("county_id"), city_id: query.get("city_id"), gender: query.get("gender"), pre: query.get("pre"), count: 12345};
        }
        if (method === "GET" && barePath === "/ippanel/send/v2/provinces") return IP_PROVINCES;
        if (method === "GET" && barePath === "/ippanel/send/v2/counties") return IP_COUNTIES[Number(query.get("province_id"))] || [];
        if (method === "GET" && barePath === "/ippanel/send/v2/cities") return IP_CITIES[Number(query.get("county_id"))] || [];
        if (method === "GET" && barePath === "/ippanel/send/jobs/number-count") {
            if (!query.get("main_category_id")) fail(400, "main_category_id is required");
            return {main_category_id: Number(query.get("main_category_id")), sub_category_id: query.get("sub_category_id"), count: 987};
        }
        if (method === "GET" && barePath === "/ippanel/send/jobs/categories") return IP_JOB_CATEGORIES;
        if (method === "GET" && barePath === "/ippanel/send/jobs/sub-categories") return IP_JOB_SUB[Number(query.get("main_category_id"))] || [];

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

        // Patterns.
        if (method === "POST" && barePath === "/ippanel/patterns") {
            const st = ipState();
            if (!body || !body.description || !body.message) fail(400, "description and message are required");
            const pattern = {code: `demo-${st.nextPatternSeq++}`, description: body.description, is_share: !!body.is_share, message: body.message, variable: body.variable || [], title: body.title || null, website: body.website || null, state: "pending", type: "normal", created_at: new Date().toISOString()};
            st.patterns.unshift(pattern);
            save();
            return pattern;
        }
        if (method === "GET" && barePath === "/ippanel/patterns") {
            let list = [...ipState().patterns];
            if (query.get("code")) list = list.filter((p) => p.code === query.get("code"));
            if (query.get("title")) list = list.filter((p) => (p.title || "").includes(query.get("title")));
            if (query.get("is_share") != null) list = list.filter((p) => String(p.is_share) === query.get("is_share"));
            if (query.get("state")) list = list.filter((p) => p.state === query.get("state"));
            if (query.get("type")) list = list.filter((p) => p.type === query.get("type"));
            return ipPage(list, query.get("page"), query.get("per_page"));
        }
        if (rest[0] === "patterns" && rest[1]) {
            const st = ipState();
            const code = decodeURIComponent(rest[1]);
            const row = st.patterns.find((p) => p.code === code);
            if (method === "GET") {
                if (!row) fail(404, "Pattern not found");
                return row;
            }
            if (method === "PUT") {
                if (!row) fail(404, "Pattern not found");
                Object.assign(row, body || {});
                save();
                return row;
            }
            if (method === "DELETE") {
                if (!row) fail(404, "Pattern not found");
                st.patterns = st.patterns.filter((p) => p.code !== code);
                save();
                return {deleted: true, code};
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
            row.assigned_to = body.target_user || (body.target_user_id != null ? String(body.target_user_id) : row.assigned_to);
            if (body.send != null) row.send = !!body.send;
            if (body.gets != null) row.gets = !!body.gets;
            save();
            return {assigned: true, number: row.number, assigned_to: row.assigned_to};
        }
        if (method === "POST" && barePath === "/ippanel/numbers/unassign") {
            const st = ipState();
            const row = st.numbers.find((n) => (body.number_id != null && n.id === Number(body.number_id)) || (body.number && n.number === body.number));
            if (!row) fail(404, "Number not found");
            row.assigned_to = null;
            save();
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
            return {uploaded: true, document_id: Number(body.document_id), files: body.file_names || []};
        }
        if (method === "POST" && barePath === "/ippanel/users/documents/remove") {
            const st = ipState();
            if (!body || body.document_id == null) fail(400, "document_id is required");
            st.documents = st.documents.filter((d) => d.id !== Number(body.document_id));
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
            const ticket = {id: st.nextTicketId++, subject: body.subject, category_id: Number(body.category_id), description: body.description, sms_notification: body.sms_notification || null, status: "open", created_at: new Date().toISOString(), interactions: []};
            st.tickets.unshift(ticket);
            save();
            return ticket;
        }
        if (method === "GET" && barePath === "/ippanel/tickets") {
            return ipPage([...ipState().tickets], query.get("page"), query.get("per_page"));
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
            const interaction = {id: st.nextInteractionId++, author: "admin", description: body.description, created_at: new Date().toISOString()};
            ticket.interactions.push(interaction);
            if (ticket.status === "open") ticket.status = "answered";
            save();
            return ticket;
        }

        // Drafts.
        if (method === "POST" && barePath === "/ippanel/drafts/groups") {
            const st = ipState();
            if (!body || !body.title) fail(400, "title is required");
            const group = {id: st.nextDraftGroupId++, title: body.title};
            st.draftGroups.unshift(group);
            save();
            return group;
        }
        if (method === "GET" && barePath === "/ippanel/drafts/groups") {
            return [...ipState().draftGroups];
        }
        if (method === "PUT" && barePath === "/ippanel/drafts/groups") {
            const st = ipState();
            const group = st.draftGroups.find((g) => g.id === Number(body && body.draft_group_id));
            if (!group) fail(404, "Draft group not found");
            group.title = body.title;
            save();
            return group;
        }
        if (method === "POST" && barePath === "/ippanel/drafts/groups/delete") {
            const st = ipState();
            const id = Number(body && body.draft_group_id);
            st.draftGroups = st.draftGroups.filter((g) => g.id !== id);
            st.drafts = st.drafts.filter((d) => d.draft_group_id !== id);
            save();
            return {deleted: true, draft_group_id: id};
        }
        if (method === "POST" && barePath === "/ippanel/drafts") {
            const st = ipState();
            if (!body || body.draft_group_id == null || !body.message) fail(400, "draft_group_id and message are required");
            const draft = {id: st.nextDraftId++, draft_group_id: Number(body.draft_group_id), message: body.message, created_at: new Date().toISOString()};
            st.drafts.unshift(draft);
            save();
            return draft;
        }
        if (method === "GET" && barePath === "/ippanel/drafts") {
            let list = [...ipState().drafts];
            if (query.get("draft_group_id")) list = list.filter((d) => d.draft_group_id === Number(query.get("draft_group_id")));
            return ipPage(list, query.get("page"), query.get("per_page"));
        }
        if (method === "PUT" && barePath === "/ippanel/drafts") {
            const st = ipState();
            const draft = st.drafts.find((d) => d.id === Number(body && body.draft_id));
            if (!draft) fail(404, "Draft not found");
            draft.message = body.message;
            save();
            return draft;
        }
        if (method === "POST" && barePath === "/ippanel/drafts/delete") {
            const st = ipState();
            const ids = new Set(((body && body.draft_ids) || []).map(Number));
            const before = st.drafts.length;
            st.drafts = st.drafts.filter((d) => !ids.has(d.id));
            save();
            return {deleted: before - st.drafts.length};
        }

        fail(404, `Demo API has no route ${method} ${path}`);
    }

    fail(404, `Demo API has no route ${method} ${path}`);
}
