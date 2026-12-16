/* Branded static error pages (Reza 2026-12-16): every HTTP error gets
   its own themed scene — e.g. 404 is the robotic Mr WHMCS searching
   space for something that is not there. Fully self-contained (inline
   CSS/SVG/JS, no external requests) so pages render even when the
   backend is down, and carry no server/OS/version traces.
   Run: node scripts/generate-error-pages.js */
const fs = require('fs');
const path = require('path');
/* Vazirmatn embedded (400+700 woff2 base64 from src/fonts) so error
   pages render Persian correctly with zero network, backend down. */
const FONT_CSS = fs.readFileSync(path.join(__dirname, '..', 'src', 'fonts', 'vazirmatn.css'), 'utf8')
  .split('\n').filter(l => /font-weight: (400|700)/.test(l)).join('\n');
/* ESET-level robot renders (Reza 2026-12-16): original Mr WHMCS —
   smooth white armor, glowing red circuit musculature, red top hat,
   gold license key. Embedded base64 webp, zero network. */
const POSES = {};
for (const pose of ['search','guard','maintenance','waiting']) {
  POSES[pose] = 'data:image/webp;base64,' + fs.readFileSync(
    path.join(__dirname, '..', 'src', 'assets', 'error-robot', pose + '.webp')).toString('base64');
}
const SCENE_POSE = { robot:'search', blackhole:'search', bridge:'search', scroll:'search',
  shield:'guard', key:'guard', sign:'guard', crate:'guard',
  maintenance:'maintenance', gear:'maintenance', tangle:'maintenance',
  hourglass:'waiting', queue:'waiting', satellite:'waiting' };
const BADGE = {
  robot:'<circle cx="26" cy="26" r="14"/><path d="M37 37 L50 50"/>',
  shield:'<path d="M32 8 L52 16 V32 Q52 48 32 56 Q12 48 12 32 V16Z"/><path d="M22 22 L42 42 M42 22 L22 42"/>',
  key:'<circle cx="24" cy="24" r="13"/><path d="M34 34 L52 52 M44 44 L52 36"/>',
  maintenance:'<path d="M42 10 a13 13 0 1 0 12 16 L30 50 a6 6 0 0 1 -8 -8 L40 24 a13 13 0 0 0 2 -14Z"/>',
  gear:'<circle cx="32" cy="32" r="10"/><path d="M32 8 v10 M32 46 v10 M8 32 h10 M46 32 h10 M15 15 l7 7 M42 42 l7 7 M49 15 l-7 7 M22 42 l-7 7"/>',
  hourglass:'<path d="M18 10 h28 M18 54 h28 M22 10 Q22 26 32 32 Q42 26 42 10 M22 54 Q22 38 32 32 Q42 38 42 54"/>',
  queue:'<circle cx="20" cy="24" r="9"/><circle cx="44" cy="24" r="9"/><path d="M8 52 Q20 38 32 52 M32 52 Q44 38 56 52"/>',
  blackhole:'<circle cx="32" cy="32" r="11"/><ellipse cx="32" cy="34" rx="26" ry="9"/>',
  crate:'<path d="M12 24 L32 14 L52 24 V44 L32 54 L12 44Z"/><path d="M12 24 L32 34 L52 24 M32 34 V54"/>',
  scroll:'<path d="M18 12 h34 v40 H18Z"/><path d="M26 24 h18 M26 34 h18 M26 44 h10"/>',
  sign:'<path d="M14 18 h30 l10 10 -10 10 H14Z"/><path d="M50 42 H20 L10 52 l10 10 h30Z" transform="translate(0,-8)"/>',
  tangle:'<path d="M14 32 Q14 14 32 14 Q50 14 50 32 Q50 50 32 50 Q20 50 22 38 Q24 28 36 30"/>',
  bridge:'<path d="M8 46 Q32 24 56 46"/><path d="M20 38 v10 M32 32 v14 M44 38 v10"/>',
  satellite:'<rect x="24" y="24" width="16" height="16" rx="3"/><path d="M24 28 L8 20 v16 l16-4 M40 28 l16-8 v16 l-16-4"/>',
};
const ERRORS = {
  400: { fa: ['درخواست نامعتبر', 'درخواستی که فرستادید برای ما قابل فهم نبود. نشانی را بررسی کنید و دوباره تلاش کنید.'],
         en: ['Bad Request', 'The request could not be understood. Check the address and try again.'], scene: 'tangle' },
  401: { fa: ['نیاز به ورود', 'برای دیدن این بخش باید وارد حساب خود شوید.'],
         en: ['Sign-in Required', 'You need to sign in to view this area.'], scene: 'key' },
  403: { fa: ['دسترسی ممنوع', 'اجازه‌ی دسترسی به این بخش را ندارید. اگر فکر می‌کنید اشتباهی رخ داده، با پشتیبانی در تماس باشید.'],
         en: ['Access Forbidden', 'You do not have permission to access this area. If you believe this is a mistake, contact support.'], scene: 'shield' },
  404: { fa: ['پیدا نشد', 'همه‌ی فضا را گشتیم؛ صفحه‌ای که دنبالش هستید اینجا نیست. شاید نشانی جابه‌جا شده باشد.'],
         en: ['Not Found', 'We searched the whole space; the page you are looking for is not here. It may have moved.'], scene: 'robot' },
  405: { fa: ['روش مجاز نیست', 'این کار با این روش انجام نمی‌شود. از صفحه‌ی اصلی مسیر درست را انتخاب کنید.'],
         en: ['Method Not Allowed', 'This action cannot be done this way. Choose the right path from the home page.'], scene: 'sign' },
  408: { fa: ['زمان درخواست تمام شد', 'درخواست شما بیش از حد طول کشید. اتصال را بررسی کنید و دوباره تلاش کنید.'],
         en: ['Request Timeout', 'Your request took too long. Check your connection and try again.'], scene: 'hourglass' },
  410: { fa: ['برای همیشه حذف شده', 'این صفحه برای همیشه از سایت حذف شده و دیگر برنمی‌گردد.'],
         en: ['Gone Forever', 'This page has been permanently removed and will not return.'], scene: 'blackhole' },
  413: { fa: ['حجم درخواست زیاد است', 'فایل یا داده‌ای که فرستادید بیش از حد مجاز بزرگ است. حجم آن را کمتر کنید.'],
         en: ['Payload Too Large', 'The file or data you sent is larger than allowed. Please reduce its size.'], scene: 'crate' },
  414: { fa: ['نشانی بیش از حد طولانی است', 'نشانی‌ای که وارد کردید بیش از حد طولانی است. آن را کوتاه‌تر کنید.'],
         en: ['Address Too Long', 'The address you entered is too long. Please shorten it.'], scene: 'scroll' },
  429: { fa: ['درخواست‌های زیاد', 'در زمان کوتاهی درخواست‌های زیادی فرستاده‌اید. چند لحظه صبر کنید و دوباره تلاش کنید.'],
         en: ['Too Many Requests', 'You have sent too many requests in a short time. Wait a moment and try again.'], scene: 'queue' },
  500: { fa: ['خطای داخلی', 'مشکلی در سمت ما پیش آمد. تیم ما در حال بررسی است؛ چند لحظه دیگر دوباره تلاش کنید.'],
         en: ['Internal Error', 'Something went wrong on our side. We are looking into it; please try again shortly.'], scene: 'gear' },
  502: { fa: ['پاسخ نامعتبر از سرور', 'سرور پاسخ درستی نداد. چند لحظه دیگر دوباره تلاش کنید.'],
         en: ['Bad Gateway', 'The server returned an invalid response. Please try again shortly.'], scene: 'bridge' },
  503: { fa: ['سرویس موقتاً در دسترس نیست', 'سایت برای تعمیرات یا به‌روزرسانی موقتاً در دسترس نیست. به‌زودی برمی‌گردیم.'],
         en: ['Service Unavailable', 'The site is temporarily down for maintenance or updates. We will be back soon.'], scene: 'maintenance' },
  504: { fa: ['پاسخ سرور دیر شد', 'سرور در زمان مقرر پاسخ نداد. چند لحظه دیگر دوباره تلاش کنید.'],
         en: ['Gateway Timeout', 'The server did not respond in time. Please try again shortly.'], scene: 'satellite' },
};

/* ---- shared SVG defs: shaded, realistic-leaning gradients ---- */
const DEFS = `<defs>
<radialGradient id="suit" cx="35%" cy="30%"><stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#dbe4f0"/><stop offset="1" stop-color="#93a5bd"/></radialGradient>
<radialGradient id="visor" cx="32%" cy="26%"><stop offset="0" stop-color="#bfe9ff"/><stop offset=".35" stop-color="#2b6cb0"/><stop offset=".75" stop-color="#102a4c"/><stop offset="1" stop-color="#050d1d"/></radialGradient>
<radialGradient id="planet" cx="32%" cy="28%"><stop offset="0" stop-color="#fda4af"/><stop offset=".45" stop-color="#e11d48"/><stop offset="1" stop-color="#6d0a24"/></radialGradient>
<radialGradient id="planet2" cx="32%" cy="28%"><stop offset="0" stop-color="#99f6e4"/><stop offset=".5" stop-color="#0d9488"/><stop offset="1" stop-color="#042f2e"/></radialGradient>
<linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f8fafc"/><stop offset=".45" stop-color="#94a3b8"/><stop offset=".7" stop-color="#e2e8f0"/><stop offset="1" stop-color="#64748b"/></linearGradient>
<linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset=".5" stop-color="#f59e0b"/><stop offset="1" stop-color="#92400e"/></linearGradient>
<linearGradient id="redg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fca5a5"/><stop offset=".5" stop-color="#dc2626"/><stop offset="1" stop-color="#7f1d1d"/></linearGradient>
<radialGradient id="glow" cx="50%" cy="50%"><stop offset="0" stop-color="#fff7cc" stop-opacity=".95"/><stop offset=".5" stop-color="#facc15" stop-opacity=".45"/><stop offset="1" stop-color="#facc15" stop-opacity="0"/></radialGradient>
<radialGradient id="hole" cx="50%" cy="50%"><stop offset="0" stop-color="#000"/><stop offset=".62" stop-color="#0b0620"/><stop offset=".8" stop-color="#7c3aed"/><stop offset="1" stop-color="#ec4899" stop-opacity="0"/></radialGradient>
<linearGradient id="chrome" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5b6b82"/><stop offset=".18" stop-color="#eef4fb"/><stop offset=".38" stop-color="#8ea3bc"/><stop offset=".58" stop-color="#ffffff"/><stop offset=".78" stop-color="#71849d"/><stop offset="1" stop-color="#334155"/></linearGradient>
<linearGradient id="navyMetal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b5b86"/><stop offset=".35" stop-color="#122a4a"/><stop offset=".65" stop-color="#274b76"/><stop offset="1" stop-color="#060f22"/></linearGradient>
<linearGradient id="hatRed" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7f1d1d"/><stop offset=".22" stop-color="#ef4444"/><stop offset=".45" stop-color="#fecaca"/><stop offset=".62" stop-color="#dc2626"/><stop offset="1" stop-color="#450a0a"/></linearGradient>
<radialGradient id="eye" cx="35%" cy="30%"><stop offset="0" stop-color="#fff"/><stop offset=".35" stop-color="#7dd3fc"/><stop offset="1" stop-color="#0369a1"/></radialGradient>
<filter id="soft" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="7"/></filter>
<filter id="ds" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="14" stdDeviation="12" flood-color="#000" flood-opacity=".45"/></filter>
</defs>`;

const stars = Array.from({ length: 46 }, (_, i) => {
  const x = (i * 137.5) % 640, y = (i * 89.3) % 400, r = (i % 3) * 0.7 + 0.8;
  return `<circle class="star" style="animation-delay:${(i % 9) * 0.4}s" cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r}"/>`;
}).join('');

/* Robotic Mr WHMCS (Reza 2026-12-16): red top hat, chrome robot body,
   glossy visor face, articulated joints, server/license chest emblem.
   Layered gradients + specular highlights + contact shadow for a
   shaded, realistic-leaning 3D look in a self-contained SVG. */
function robotMrWhmcs(pose) {
  const arm = pose === 'search'
    ? `<path d="M388 202 Q448 176 484 132" stroke="url(#chrome)" stroke-width="30" fill="none" stroke-linecap="round"/>
       <circle cx="450" cy="168" r="17" fill="url(#metal)" stroke="#64748b"/><circle cx="450" cy="168" r="7" fill="#dc2626"/>
       <circle cx="490" cy="126" r="16" fill="url(#chrome)" stroke="#64748b"/>
       <path d="M490 126 l24 -18 M490 126 l28 -4 M490 126 l18 16" stroke="url(#chrome)" stroke-width="9" stroke-linecap="round"/>
       <g transform="rotate(-38 516 100)"><rect x="500" y="84" width="32" height="38" rx="8" fill="url(#navyMetal)" stroke="#93c5fd"/><rect x="505" y="72" width="22" height="16" rx="5" fill="url(#gold)"/><circle cx="516" cy="103" r="6" fill="#facc15"/></g>
       <path d="M520 72 L624 2 L646 64 L534 100 Z" fill="url(#glow)" opacity=".85"/>`
    : `<path d="M388 202 Q442 230 450 276" stroke="url(#chrome)" stroke-width="30" fill="none" stroke-linecap="round"/>
       <circle cx="432" cy="232" r="16" fill="url(#metal)" stroke="#64748b"/><circle cx="432" cy="232" r="6" fill="#dc2626"/>
       <circle cx="452" cy="284" r="16" fill="url(#chrome)" stroke="#64748b"/>
       <path d="M452 284 l20 14 M452 284 l24 2 M452 284 l14 20" stroke="url(#chrome)" stroke-width="8" stroke-linecap="round"/>`;
  return `<g class="floaty" filter="url(#ds)">
  <ellipse cx="330" cy="402" rx="132" ry="17" fill="#000" opacity=".42" filter="url(#soft)"/>
  <path d="M252 322 Q150 378 82 332 Q28 296 58 236" stroke="#94a3b8" stroke-width="5" fill="none" stroke-dasharray="10 7" opacity=".7"/>
  <!-- legs: segmented chrome with knee joints and boots -->
  <path d="M296 292 Q282 336 250 368" stroke="url(#chrome)" stroke-width="34" fill="none" stroke-linecap="round"/>
  <path d="M360 294 Q390 336 430 350" stroke="url(#chrome)" stroke-width="34" fill="none" stroke-linecap="round"/>
  <circle cx="276" cy="330" r="16" fill="url(#metal)" stroke="#64748b"/><circle cx="276" cy="330" r="6" fill="#0ea5e9"/>
  <circle cx="394" cy="326" r="16" fill="url(#metal)" stroke="#64748b"/><circle cx="394" cy="326" r="6" fill="#0ea5e9"/>
  <path d="M214 382 q34 -18 62 -4 q8 16 -12 20 h-44 q-16 -4 -6 -16Z" fill="url(#navyMetal)"/>
  <path d="M414 352 q36 -10 58 8 q2 16 -18 16 h-38 q-14 -8 -2 -24Z" fill="url(#navyMetal)"/>
  <!-- torso: navy suit shell, chrome belly, WHMCS chest emblem -->
  <path d="M266 176 Q266 138 330 138 Q394 138 396 200 Q398 262 374 302 Q330 324 288 300 Q262 244 266 176Z" fill="url(#navyMetal)"/>
  <path d="M282 162 Q300 146 330 146 Q318 210 322 300 Q292 292 280 258 Q272 206 282 162Z" fill="#fff" opacity=".16"/>
  <path d="M330 150 L306 196 L330 214 L354 196Z" fill="#f8fafc"/>
  <path d="M330 168 l-15 20 15 12 15 -12Z" fill="url(#redg)"/>
  <rect x="294" y="218" width="74" height="58" rx="14" fill="url(#chrome)" stroke="#475569"/>
  <rect x="304" y="228" width="54" height="15" rx="5" fill="#0f2a4a"/>
  <circle cx="314" cy="235" r="4" fill="#22c55e"/><circle cx="328" cy="235" r="4" fill="#facc15"/><circle cx="342" cy="235" r="4" fill="#38bdf8"/>
  <g stroke="#334155" stroke-width="4" stroke-linecap="round"><path d="M306 256 h50 M306 266 h34"/></g>
  <circle cx="350" cy="264" r="8" fill="url(#gold)" stroke="#92400e"/><path d="M350 264 h14 M360 264 v7" stroke="#92400e" stroke-width="4" stroke-linecap="round"/>
  <!-- left arm -->
  <path d="M274 200 Q226 220 216 268" stroke="url(#chrome)" stroke-width="30" fill="none" stroke-linecap="round"/>
  <circle cx="238" cy="230" r="16" fill="url(#metal)" stroke="#64748b"/><circle cx="238" cy="230" r="6" fill="#dc2626"/>
  <circle cx="214" cy="278" r="16" fill="url(#chrome)" stroke="#64748b"/>
  <path d="M214 278 l-20 12 M214 278 l-24 -2 M214 278 l-12 20" stroke="url(#chrome)" stroke-width="8" stroke-linecap="round"/>
  ${arm}
  <!-- neck rings -->
  <rect x="306" y="128" width="50" height="10" rx="5" fill="url(#chrome)"/><rect x="310" y="140" width="42" height="8" rx="4" fill="#64748b"/>
  <!-- head: chrome dome, glossy visor, glowing eyes, ear discs, antenna -->
  <circle cx="262" cy="104" r="17" fill="url(#metal)" stroke="#64748b"/><circle cx="262" cy="104" r="7" fill="#dc2626"/>
  <circle cx="398" cy="104" r="17" fill="url(#metal)" stroke="#64748b"/><circle cx="398" cy="104" r="7" fill="#dc2626"/>
  <path d="M264 108 Q264 42 330 42 Q396 42 396 108 Q396 150 362 158 Q330 164 298 158 Q264 150 264 108Z" fill="url(#chrome)"/>
  <path d="M282 62 Q306 46 342 50 Q310 58 292 84Z" fill="#fff" opacity=".85"/>
  <path d="M278 96 Q278 66 330 66 Q382 66 382 96 Q382 132 348 140 Q330 144 312 140 Q278 132 278 96Z" fill="url(#visor)"/>
  <circle cx="308" cy="102" r="10" fill="url(#eye)"/><circle cx="352" cy="102" r="10" fill="url(#eye)"/>
  <circle cx="305" cy="98" r="3.4" fill="#fff"/><circle cx="349" cy="98" r="3.4" fill="#fff"/>
  <path d="M312 126 Q330 136 348 126" stroke="#7dd3fc" stroke-width="5" fill="none" stroke-linecap="round"/>
  <path d="M292 78 Q316 62 352 68 Q322 76 304 94Z" fill="#fff" opacity=".8"/>
  <circle cx="366" cy="86" r="2.6" fill="#fff"/><circle cx="296" cy="122" r="2" fill="#fff" opacity=".85"/>
  <!-- red top hat: Mr WHMCS signature -->
  <ellipse cx="330" cy="48" rx="76" ry="15" fill="url(#hatRed)"/>
  <path d="M284 48 L292 -22 Q330 -34 368 -22 L376 48 Q330 60 284 48Z" fill="url(#hatRed)"/>
  <path d="M296 42 L302 -18 Q314 -24 326 -25 L322 48 Q306 48 296 42Z" fill="#fff" opacity=".38"/>
  <path d="M286 34 Q330 46 374 34 L376 48 Q330 60 284 48Z" fill="#111827"/>
  <rect x="316" y="32" width="28" height="15" rx="4" fill="url(#gold)"/>
  </g>`;
}

const SCENES = {
  robot: `${robotMrWhmcs('search')}
    <circle cx="96" cy="92" r="42" fill="url(#planet2)"/><ellipse cx="96" cy="98" rx="74" ry="16" fill="none" stroke="#5eead4" stroke-width="7" opacity=".65" transform="rotate(-14 96 98)"/>
    <circle cx="566" cy="318" r="30" fill="url(#planet)"/>
    <g class="floaty2"><circle cx="540" cy="150" r="34" fill="none" stroke="url(#gold)" stroke-width="10"/><path d="M564 176 L606 218" stroke="url(#gold)" stroke-width="16" stroke-linecap="round"/></g>
    <text x="520" y="92" class="qmark">؟</text>`,
  shield: `${robotMrWhmcs('stand')}
    <g class="floaty2"><path d="M500 84 L580 112 V196 Q580 268 500 306 Q420 268 420 196 V112Z" fill="url(#redg)" stroke="#fecaca" stroke-width="5"/>
    <path d="M500 108 L556 128 V194 Q556 248 500 278 Q444 248 444 194 V128Z" fill="#991b1b" opacity=".55"/>
    <path d="M468 196 L492 220 L538 164" stroke="#fff" stroke-width="15" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity=".28"/>
    <path d="M462 158 L538 234 M538 158 L462 234" stroke="#fff" stroke-width="17" stroke-linecap="round"/></g>
    <circle cx="96" cy="318" r="34" fill="url(#planet)"/>`,
  key: `${robotMrWhmcs('stand')}
    <g class="floaty2"><circle cx="500" cy="150" r="52" fill="none" stroke="url(#gold)" stroke-width="20"/>
    <path d="M540 188 L606 254" stroke="url(#gold)" stroke-width="22" stroke-linecap="round"/>
    <path d="M578 226 L606 198 M600 248 L632 216" stroke="url(#gold)" stroke-width="17" stroke-linecap="round"/></g>
    <rect x="452" y="300" width="104" height="76" rx="16" fill="url(#metal)"/><path d="M472 300 v-24 a32 32 0 0 1 64 0 v24" fill="none" stroke="url(#metal)" stroke-width="15"/>
    <circle cx="504" cy="332" r="11" fill="#0f2a4a"/><rect x="498" y="332" width="12" height="24" rx="5" fill="#0f2a4a"/>`,
  maintenance: `${robotMrWhmcs('stand')}
    <g class="floaty2"><path d="M470 250 L540 118 L610 250Z" fill="url(#gold)" stroke="#fff7cc" stroke-width="4"/>
    <path d="M512 196 h56 M540 150 v58" stroke="#78350f" stroke-width="15" stroke-linecap="round"/>
    <rect x="452" y="250" width="176" height="20" rx="9" fill="#334155"/></g>
    <g class="spin-slow"><path d="M118 96 l14 30 32 4 -24 22 7 32 -29 -17 -29 17 7 -32 -24 -22 32 -4Z" fill="url(#metal)"/><circle cx="118" cy="140" r="17" fill="#0f2a4a"/></g>`,
  gear: `${robotMrWhmcs('stand')}
    <g class="spin-slow"><g fill="url(#metal)">${Array.from({length:8},(_,i)=>`<rect x="492" y="66" width="26" height="46" rx="8" transform="rotate(${i*45} 505 170)"/>`).join('')}<circle cx="505" cy="170" r="76"/></g><circle cx="505" cy="170" r="34" fill="#0f2a4a"/><path d="M470 118 L512 162 L492 196 L540 232" stroke="#facc15" stroke-width="7" fill="none" stroke-linejoin="round"/></g>
    <circle cx="104" cy="320" r="30" fill="url(#planet2)"/>`,
  hourglass: `${robotMrWhmcs('stand')}
    <g class="floaty2"><path d="M452 84 h116 M452 316 h116" stroke="url(#gold)" stroke-width="16" stroke-linecap="round"/>
    <path d="M468 92 Q468 168 510 196 Q552 168 552 92Z M468 308 Q468 232 510 204 Q552 232 552 308Z" fill="#bae6fd" opacity=".4" stroke="#e0f2fe" stroke-width="4"/>
    <path d="M482 292 Q510 252 538 292Z" fill="#f59e0b"/><path d="M510 196 v52" stroke="#f59e0b" stroke-width="5" stroke-dasharray="4 7"/></g>`,
  queue: `${robotMrWhmcs('stand')}
    ${[0,1,2].map(i=>`<g class="floaty2" style="animation-delay:${i*.5}s"><circle cx="${470+i*62}" cy="${150+i*52}" r="30" fill="url(#chrome)"/><ellipse cx="${470+i*62}" cy="${152+i*52}" rx="21" ry="19" fill="url(#visor)"/><circle cx="${462+i*62}" cy="${150+i*52}" r="4" fill="url(#eye)"/><circle cx="${478+i*62}" cy="${150+i*52}" r="4" fill="url(#eye)"/><ellipse cx="${470+i*62}" cy="${124+i*52}" rx="30" ry="7" fill="url(#hatRed)"/><path d="M${452+i*62} ${124+i*52} l4 -26 q14 -6 28 0 l4 26 q-18 6 -36 0Z" fill="url(#hatRed)"/></g>`).join('')}
    <path d="M440 320 h176" stroke="#facc15" stroke-width="8" stroke-linecap="round" stroke-dasharray="16 12"/>`,
  blackhole: `${robotMrWhmcs('search')}
    <g class="spin-slow"><circle cx="512" cy="180" r="86" fill="url(#hole)"/><ellipse cx="512" cy="190" rx="138" ry="30" fill="none" stroke="#f472b6" stroke-width="10" opacity=".75" transform="rotate(-12 512 190)"/><ellipse cx="512" cy="190" rx="112" ry="22" fill="none" stroke="#facc15" stroke-width="6" opacity=".8" transform="rotate(-12 512 190)"/></g>`,
  crate: `${robotMrWhmcs('stand')}
    <g class="floaty2"><path d="M448 220 L540 176 L624 220 V322 L540 366 L448 322Z" fill="#b45309"/><path d="M448 220 L540 264 L624 220 M540 264 V366" stroke="#78350f" stroke-width="8" fill="none"/><path d="M448 220 L540 176 L624 220 L540 264Z" fill="#d97706"/></g>
    <path d="M470 150 Q540 104 606 150" stroke="#f87171" stroke-width="9" fill="none" stroke-linecap="round"/><path d="M592 128 l16 24 -28 4Z" fill="#f87171"/>`,
  scroll: `${robotMrWhmcs('stand')}
    <g class="floaty2"><path d="M448 108 Q540 78 616 108 V300 Q540 272 448 300Z" fill="#fef3c7"/><path d="M476 150 h112 M476 188 h112 M476 226 h76" stroke="#b45309" stroke-width="9" stroke-linecap="round" opacity=".65"/><ellipse cx="448" cy="204" rx="17" ry="98" fill="url(#gold)"/></g>`,
  sign: `${robotMrWhmcs('stand')}
    <g class="floaty2"><rect x="500" y="190" width="18" height="150" rx="8" fill="url(#metal)"/>
    <path d="M428 108 h150 l34 34 -34 34 H428Z" fill="url(#redg)"/><path d="M592 196 H442 l-34 34 34 34 h150Z" fill="url(#metal)"/>
    <path d="M462 142 h104 M556 230 H452" stroke="#fff" stroke-width="12" stroke-linecap="round"/></g>`,
  tangle: `${robotMrWhmcs('stand')}
    <g class="floaty2" fill="none" stroke-width="13" stroke-linecap="round"><path d="M448 140 Q540 84 596 156 Q648 224 556 252 Q464 280 452 204 Q442 140 530 138" stroke="#38bdf8"/><path d="M462 282 Q548 330 612 268" stroke="#f472b6"/><path d="M486 96 Q560 170 500 300" stroke="#facc15"/></g>`,
  bridge: `${robotMrWhmcs('search')}
    <path d="M404 318 Q512 238 628 318" stroke="url(#metal)" stroke-width="20" fill="none"/><path d="M478 282 l34 40 M548 272 l-26 46" stroke="#f87171" stroke-width="10" stroke-linecap="round"/>
    <circle cx="560" cy="128" r="40" fill="url(#planet)"/><circle cx="112" cy="96" r="28" fill="url(#planet2)"/>`,
  satellite: `${robotMrWhmcs('stand')}
    <g class="floaty2"><rect x="492" y="150" width="66" height="86" rx="14" fill="url(#metal)"/><circle cx="525" cy="182" r="16" fill="#0ea5e9"/>
    <path d="M492 178 L414 146 V226 L492 206 M558 178 L636 146 V226 L558 206" fill="#1d4ed8" stroke="#93c5fd" stroke-width="4"/>
    <path d="M525 150 Q486 96 428 92" stroke="#e2e8f0" stroke-width="6" fill="none"/><circle cx="424" cy="92" r="9" fill="#f87171" class="blink"/></g>
    <path d="M452 300 Q525 262 600 300" stroke="#facc15" stroke-width="7" fill="none" stroke-dasharray="5 12" stroke-linecap="round"/>`,
};

function page(code, e) {
  const faDigits = String(code).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noai, noimageai">
<title>${e.fa[0]} | آقای WHMCS</title>
<script>(function(){var m='auto';try{m=localStorage.getItem('lmp-theme')||m}catch(e){}
if(m!=='light'&&m!=='dark'&&m!=='auto'){var c=document.cookie.match(/(?:^|; )lmp-theme=(light|dark|auto)/);m=c?c[1]:'auto'}
var r=m==='auto'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):m;
document.documentElement.dataset.theme=r;document.documentElement.dataset.themeMode=m})()</script>
<style>
${FONT_CSS}
:root{color-scheme:dark;--ink:#fff;--muted:rgba(255,255,255,.86);--card:linear-gradient(155deg,rgba(255,255,255,.13),rgba(255,255,255,.05));--line:rgba(255,255,255,.22);--chip:rgba(255,255,255,.12);--chip-line:rgba(255,255,255,.35);--shadow:0 34px 90px rgba(0,0,0,.5);--code-a:#fff;--page:radial-gradient(900px 520px at 82% -10%,#7c2d5e 0,transparent 55%),radial-gradient(800px 520px at 8% 108%,#0f766e66 0,transparent 55%),linear-gradient(150deg,#0a1730,#101c33 52%,#1b1035)}
html[data-theme="light"]{color-scheme:light;--ink:#0b1b4d;--muted:#454b6e;--card:linear-gradient(155deg,rgba(255,255,255,.88),rgba(255,255,255,.62));--line:rgba(11,27,77,.14);--chip:rgba(255,255,255,.72);--chip-line:rgba(11,27,77,.2);--shadow:0 34px 90px rgba(80,60,160,.2);--code-a:#0b1b4d;--page:radial-gradient(900px 520px at 82% -10%,#ffd7ec 0,transparent 55%),radial-gradient(800px 520px at 8% 108%,#b9f3e8 0,transparent 55%),linear-gradient(150deg,#f6f6fb,#eef2ff 52%,#fdf2f8)}
*{box-sizing:border-box}body{margin:0;min-height:100vh;font-family:'Vazirmatn',Tahoma,Arial,sans-serif;font-weight:400;color:var(--ink);overflow-x:hidden;background:var(--page)}
.wrap{min-height:100vh;display:grid;place-items:center;padding:28px 18px}
.card{width:min(1060px,100%);display:grid;grid-template-columns:1.05fr .95fr;gap:8px;align-items:center;
background:var(--card);border:1px solid var(--line);
border-radius:30px;padding:34px;backdrop-filter:blur(14px);box-shadow:var(--shadow)}
.scene{perspective:1100px}
.artwrap{position:relative;height:min(74vh,660px);border-radius:24px;overflow:hidden;transform-style:preserve-3d;transition:transform .35s ease;box-shadow:0 30px 70px rgba(0,0,0,.55),inset 0 0 0 1px rgba(255,255,255,.18)}
.robot{width:100%;height:100%;object-fit:cover;object-position:center 18%;display:block;animation:breath 7s ease-in-out infinite}
@keyframes breath{0%,100%{transform:scale(1.02) translateY(0)}50%{transform:scale(1.06) translateY(-8px)}}
.shade{position:absolute;inset:0;background:linear-gradient(180deg,transparent 55%,rgba(5,10,24,.72)),radial-gradient(420px 300px at 50% 108%,rgba(220,38,38,.35),transparent 65%)}
.badge{position:absolute;top:18px;inset-inline-start:18px;width:74px;height:74px;border-radius:22px;display:grid;place-items:center;background:linear-gradient(150deg,rgba(220,38,38,.85),rgba(127,29,29,.75));border:1px solid rgba(255,255,255,.4);backdrop-filter:blur(10px);box-shadow:0 18px 38px rgba(220,38,38,.45);animation:fl 5s ease-in-out infinite}
.badge svg{width:44px;height:44px}
.ring{position:absolute;inset:auto -70px -110px auto;width:220px;height:220px;border-radius:50%;border:1.5px solid rgba(248,113,113,.22)}
.star{fill:#fff;animation:tw 2.6s ease-in-out infinite alternate}@keyframes tw{from{opacity:.25}to{opacity:1}}
.floaty{animation:fl 5.5s ease-in-out infinite}@keyframes fl{0%,100%{transform:translateY(0) rotate(-1deg)}50%{transform:translateY(-16px) rotate(1.4deg)}}
.floaty2{animation:fl 6.5s ease-in-out infinite reverse}
.spin-slow{transform-origin:505px 180px;animation:sp 26s linear infinite}@keyframes sp{to{transform:rotate(360deg)}}
.blink{animation:tw .8s steps(2) infinite}.qmark{font-size:64px;font-weight:900;fill:#facc15;animation:fl 3s ease-in-out infinite}
.code{font-family:'Vazirmatn',Tahoma,sans-serif;font-size:clamp(72px,11vw,124px);font-weight:900;line-height:.95;margin:0;
background:linear-gradient(120deg,var(--code-a),#fda4af 45%,#dc2626 75%,#f59e0b);-webkit-background-clip:text;background-clip:text;color:transparent;
filter:drop-shadow(0 14px 26px rgba(220,38,38,.35))}
h1{font-size:clamp(26px,4vw,40px);margin:14px 0 12px;font-weight:900}
p{color:var(--muted);line-height:2;font-size:17px;margin:0 0 26px}
.btns{display:flex;gap:12px;flex-wrap:wrap}
a.btn{display:inline-block;text-decoration:none;font-weight:800;border-radius:14px;padding:13px 26px;transition:transform .2s}
a.btn:hover{transform:translateY(-2px)}.home{background:linear-gradient(120deg,#dc2626,#e11d63);color:#fff;box-shadow:0 14px 30px rgba(220,38,38,.4)}
.support{background:var(--chip);color:var(--ink);border:1px solid var(--chip-line)}
.lang{position:fixed;top:16px;inset-inline-end:16px;display:flex;gap:6px;z-index:5;flex-wrap:wrap;justify-content:flex-end}
.lang button{background:var(--chip);color:var(--ink);border:1px solid var(--chip-line);border-radius:999px;
padding:7px 16px;font:inherit;font-weight:700;cursor:pointer;backdrop-filter:blur(10px)}.lang button.on{background:#dc2626;border-color:#dc2626;color:#fff}
.themebar{display:flex;gap:6px}
.brand{font-weight:900;opacity:.92;margin-bottom:18px}.brand b{color:#f87171}
@media(max-width:820px){.lang button{padding:6px 10px;font-size:13px}.card{grid-template-columns:1fr;padding:24px 20px;text-align:center}.btns{justify-content:center}.scene{order:-1}.artwrap{height:min(58vh,520px)}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>
</head>
<body>
<div class="lang"><span class="themebar" role="group" aria-label="Theme"><button id="th-light" onclick="setTheme('light')">روشن</button><button id="th-auto" onclick="setTheme('auto')">خودکار</button><button id="th-dark" onclick="setTheme('dark')">تیره</button></span><button id="bfa" class="on" onclick="setLang('fa')">فارسی</button><button id="ben" onclick="setLang('en')">English</button></div>
<div class="wrap"><main class="card">
<section>
<div class="brand">آقای <b>WHMCS</b></div>
<p class="code" id="code">${faDigits}</p>
<h1 id="title">${e.fa[0]}</h1>
<p id="desc">${e.fa[1]}</p>
<div class="btns"><a class="btn home" id="home" href="/">بازگشت به صفحه‌ی اصلی</a>
<a class="btn support" id="support" href="/#contact">تماس با پشتیبانی</a></div>
</section>
<section class="scene" aria-hidden="true"><div class="artwrap" id="art"><img class="robot" src="${POSES[SCENE_POSE[e.scene]]}" alt=""><div class="shade"></div><div class="badge"><svg viewBox="0 0 64 64" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">${BADGE[e.scene]}</svg></div><div class="ring"></div></div></section>
</main></div>
<script>
var T={fa:{code:"${faDigits}",title:${JSON.stringify(e.fa[0])},desc:${JSON.stringify(e.fa[1])},home:"بازگشت به صفحه‌ی اصلی",support:"تماس با پشتیبانی",dir:"rtl",th:["روشن","خودکار","تیره"]},
en:{code:"${code}",title:${JSON.stringify(e.en[0])},desc:${JSON.stringify(e.en[1])},home:"Back to home page",support:"Contact support",dir:"ltr",th:["Light","Auto","Dark"]}};
function setLang(l){var t=T[l];document.documentElement.lang=l;document.documentElement.dir=t.dir;
document.getElementById('code').textContent=t.code;document.getElementById('title').textContent=t.title;
document.getElementById('desc').textContent=t.desc;document.getElementById('home').textContent=t.home;
document.getElementById('support').textContent=t.support;document.title=t.title+" | آقای WHMCS";
document.getElementById('bfa').className=l==='fa'?'on':'';document.getElementById('ben').className=l==='en'?'on':'';
['light','auto','dark'].forEach(function(m,i){document.getElementById('th-'+m).textContent=t.th[i]});
try{localStorage.setItem('lmp-lang',l)}catch(e){}}
var mq=matchMedia('(prefers-color-scheme: dark)');
function applyTheme(m){var r=m==='auto'?(mq.matches?'dark':'light'):m;
document.documentElement.dataset.theme=r;document.documentElement.dataset.themeMode=m;
['light','auto','dark'].forEach(function(x){document.getElementById('th-'+x).className=x===m?'on':''})}
function setTheme(m){applyTheme(m);try{localStorage.setItem('lmp-theme',m)}catch(e){}
document.cookie='lmp-theme='+m+'; path=/; max-age=31536000; SameSite=Lax'}
applyTheme(document.documentElement.dataset.themeMode||'auto');
if(mq.addEventListener)mq.addEventListener('change',function(){
if(document.documentElement.dataset.themeMode==='auto')applyTheme('auto')});
try{if(localStorage.getItem('lmp-lang')==='en')setLang('en')}catch(e){}
var art=document.getElementById('art');
addEventListener('pointermove',function(ev){var x=ev.clientX/innerWidth-.5,y=ev.clientY/innerHeight-.5;
art.style.transform='rotateY('+(x*14)+'deg) rotateX('+(-y*10)+'deg) translate('+(x*10)+'px,'+(y*8)+'px)'});
</script>
</body>
</html>
`;
}

const outDir = path.join(__dirname, '..', 'public', 'errors');
fs.mkdirSync(outDir, { recursive: true });
for (const [code, e] of Object.entries(ERRORS)) {
  fs.writeFileSync(path.join(outDir, `${code}.html`), page(Number(code), e));
}
/* Generic fallback keeps the 404 scene; nginx maps every code to its own. */
fs.writeFileSync(path.join(__dirname, '..', 'public', 'lmp-error.html'), page(404, ERRORS[404]));
console.log('error pages:', Object.keys(ERRORS).join(' '));
