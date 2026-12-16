"use client";
// Public legal pages (2026-12-16): /privacy-policy and
// /terms-of-service. Original copy written for this site; structure
// follows common Iranian hosting/software legal pages (numbered
// sections, table of contents, last-updated date). The privacy page
// doubles as the Google OAuth verification privacy policy: it names
// the app, the domain, the Google scopes used and the contact route.
import React, {useEffect, useState} from "react";
import Link from "next/link";
import {ShieldCheck, FileText, CalendarDays, Headphones, ArrowLeft, ArrowRight} from "lucide-react";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import {get} from "../utils/api";
import {applySeo} from "../utils/magazine";
import {applyBranding, resolveLogoUrl, resolveSiteName, readBrandingCache, writeBrandingCache, brandingPayloadToCache} from "../utils/branding";
import ThemeToggle from "../components/ThemeToggle";
import LanguageMenu from "../components/LanguageMenu";
import AnalyticsGate from "../components/AnalyticsGate";
import PublicMotion from "../components/PublicMotion";
import "../styles/Landing.css";
import "../styles/Legal.css";

const UPDATED = {fa: "۲۵ آذر ۱۴۰۵", en: "December 16, 2026"};

const CONTENT = {
    privacy: {
        fa: {
            title: "حریم خصوصی",
            lead: "در این صفحه شفاف می‌گوییم چه اطلاعاتی را، چرا و تا چه زمانی نگه می‌داریم؛ با چه کسانی به اشتراک می‌گذاریم؛ و شما چه حقوقی روی اطلاعات‌تان دارید. اطلاعات شما را نمی‌فروشیم و برای تبلیغات به اشخاص ثالث نمی‌دهیم.",
            meta: "سیاست حریم خصوصی آقای WHMCS؛ داده‌های جمع‌آوری‌شده، کوکی‌ها، گوگل آنالیتیکس و تگ منیجر، حقوق شما و راه تماس.",
            highlights: [
                ["بدون فروش اطلاعات", "داده‌ی شما کالا نیست؛ فروخته یا اجاره داده نمی‌شود."],
                ["آمار فقط با رضایت", "آنالیتیکس و تگ منیجر فقط بعد از پذیرش شما فعال می‌شوند."],
                ["کنترل در دست شما", "دسترسی، اصلاح، خروجی و حذف اطلاعات با یک درخواست انجام می‌شود."],
            ],
            sections: [
                ["دامنه و مسئول داده", [
                    "این سیاست برای وب‌سایت mrwhmcs.ir و خدمات «آقای WHMCS» است؛ شامل فروشگاه و ویترین محصولات، مجله، حساب کاربری، سفارش و فاکتور، فعال‌سازی لایسنس و پشتیبانی. هر جا از «ما» گفته می‌شود منظور گرداننده‌ی همین وب‌سایت است و «شما» بازدیدکننده یا مشتری سایت هستید.",
                    "اگر برای سازمان یا شرکت خودتان خرید می‌کنید، اطلاعاتی که از همکاران‌تان وارد می‌کنید را با اجازه‌ی خودشان وارد کنید؛ مسئولیت صحت آن با شماست.",
                ]],
                ["چه اطلاعاتی جمع می‌کنیم", [
                    "اطلاعاتی که خودتان می‌دهید: نام و نام خانوادگی، نام پدر، تاریخ تولد، کد ملی یا شناسه‌ی ملی شرکت، کد اقتصادی، ایمیل، شماره‌ی موبایل، کد پستی و نشانی، و متن تیکت‌ها و دیدگاه‌های مجله. این‌ها فقط وقتی گرفته می‌شوند که برای ثبت‌نام، سفارش، احراز هویت یا پشتیبانی لازم باشند.",
                    "اطلاعات سفارش و لایسنس: محصول و دوره‌ی خرید، مبلغ و وضعیت پرداخت، شماره‌ی فاکتور، کلید لایسنس و برای قفل لایسنس، دامنه، آی‌پی یا مسیر نصب محصول شما.",
                    "اطلاعات فنی: نشانی آی‌پی، نوع مرورگر و دستگاه، صفحه‌های دیده‌شده و زمان بازدید، و گزارش‌های امنیتی و خطا. برای جلوگیری از سوءاستفاده، بازدید خزنده‌های موتور جستجو و ربات‌ها هم ثبت می‌شود.",
                ], ["رمز عبور هرگز به‌صورت خوانا ذخیره نمی‌شود.", "اطلاعات کارت بانکی نزد ما ذخیره نمی‌شود؛ پرداخت در درگاه پرداخت انجام می‌شود."]],
                ["چرا از اطلاعات استفاده می‌کنیم", [
                    "برای ساخت و نگه‌داری حساب، تحویل محصول و فعال‌سازی لایسنس، صدور فاکتور، پاسخ به تیکت و پشتیبانی، اطلاع‌رسانی تمدید و رویدادهای مهم حساب، جلوگیری از تقلب و سوءاستفاده، و بهبود کیفیت سایت و محصولات.",
                    "پیامک و ایمیل خدماتی مثل کد تأیید، یادآوری تمدید و پاسخ تیکت بخشی از خود خدمت است. پیام تبلیغاتی فقط با رضایت شما فرستاده می‌شود و هر وقت بخواهید متوقفش می‌کنیم.",
                ]],
                ["کوکی‌ها", [
                    "کوکی‌های ضروری برای ورود، امنیت و کارکرد درست سایت لازم‌اند و بدون آن‌ها بخش‌هایی از سایت کار نمی‌کند. کوکی‌های ترجیحی زبان و پوسته‌ی انتخابی شما را به یاد می‌سپارند.",
                    "کوکی‌های آماری فقط بعد از پذیرش شما در بنر رضایت فعال می‌شوند. اگر نپذیرید، هیچ اسکریپت آماری بارگذاری نمی‌شود و استفاده از سایت بدون محدودیت ادامه پیدا می‌کند. انتخاب‌تان را هر وقت خواستید از تنظیمات مرورگر می‌توانید تغییر دهید یا کوکی‌ها را پاک کنید.",
                ], ["ضروری: نشست ورود، امنیت و ضدتقلب.", "ترجیحی: زبان و حالت روشن یا تیره.", "آماری: فقط با رضایت؛ برای شناخت رفتار کلی بازدیدکنندگان."]],
                ["گوگل آنالیتیکس و تگ منیجر", [
                    "برای فهم اینکه کدام صفحه‌ها و محصولات برای بازدیدکنندگان مفیدترند، از Google Analytics و Google Tag Manager استفاده می‌کنیم؛ فقط روی صفحه‌های عمومی سایت و فقط بعد از رضایت شما. داده‌ای که به گوگل می‌رسد آماری است: صفحه‌های دیده‌شده، رویدادهایی مثل مشاهده‌ی محصول یا باز شدن مقاله و سؤال متداول، نوع دستگاه و کشور یا شهر تقریبی. نام، ایمیل، کد ملی و اطلاعات سفارش شما به گوگل فرستاده نمی‌شود.",
                    "اگر تگ منیجر فعال باشد، آنالیتیکس از همان مسیر بارگذاری می‌شود تا آمار دوبار شمرده نشود. استفاده‌ی گوگل از این داده‌ها تابع سیاست حریم خصوصی خود گوگل است.",
                ]],
                ["اتصال حساب گوگل و سرچ کنسول", [
                    "برای دیدن گزارش‌های آماری سایت در پنل مدیریت، مدیر سایت می‌تواند حساب گوگل خودش را با دسترسی فقط‌خواندنی به Google Analytics و Google Search Console وصل کند. این اتصال فقط داده‌ی آماری خود سایت ما را می‌خواند؛ به ایمیل، فایل‌ها یا اطلاعات شخصی هیچ کاربری دسترسی ندارد و چیزی را تغییر نمی‌دهد. توکن اتصال به‌صورت رمز‌شده روی سرور نگه داشته می‌شود و مدیر هر وقت بخواهد می‌تواند اتصال را قطع کند.",
                    "داده‌ای که از APIهای گوگل گرفته می‌شود فقط برای نمایش گزارش به مدیر همان سایت است، فروخته نمی‌شود و برای تبلیغات یا آموزش مدل به کار نمی‌رود.",
                ]],
                ["اشتراک‌گذاری با ارائه‌دهندگان خدمت", [
                    "اطلاعات فقط به اندازه‌ی لازم و برای انجام همان خدمت با ارائه‌دهندگان ما به اشتراک گذاشته می‌شود: درگاه پرداخت برای تسویه، سامانه‌ی پیامک برای کد تأیید و اطلاع‌رسانی، و سرویس‌های احراز هویت برای بررسی کد ملی، شاهکار و کد پستی وقتی خودتان آن بررسی را آغاز می‌کنید.",
                    "در صورت الزام قانونی یا دستور مرجع صالح، اطلاعات لازم در اختیار آن مرجع قرار می‌گیرد. جز این موارد، اطلاعات شما بدون رضایت‌تان به شخص دیگری داده نمی‌شود.",
                ]],
                ["امنیت اطلاعات", [
                    "ارتباط با سایت رمز‌شده است، دسترسی به داده‌ها بر اساس نقش و حداقل نیاز محدود می‌شود، کلیدها و توکن‌ها رمز‌شده نگه داشته می‌شوند و رویدادهای حساس ثبت و بازبینی می‌شوند. با این حال هیچ سامانه‌ای صددرصد بی‌خطر نیست؛ رمز قوی و یکتا و فعال‌کردن تأیید دومرحله‌ای حساب‌تان را امن‌تر می‌کند.",
                    "اگر برای پشتیبانی دسترسی موقت یا رمز عبور در اختیار ما گذاشتید، بعد از پایان کار حتماً آن را تغییر دهید و دسترسی را ببندید.",
                ]],
                ["مدت نگه‌داری", [
                    "اطلاعات حساب و سفارش تا وقتی حساب فعال است و برای انجام تعهدهای قانونی و مالی نگه داشته می‌شود. گزارش‌های فنی و امنیتی برای مدت محدود و متناسب با نیاز امنیتی نگه داشته و سپس حذف یا بی‌نام می‌شوند. وقتی دیگر نیازی به داده‌ای نباشد، حذفش می‌کنیم.",
                ]],
                ["حقوق شما", [
                    "می‌توانید از اطلاعات‌تان نسخه بخواهید، اصلاحشان کنید، خروجی بگیرید، برای حذفشان درخواست بدهید یا رضایت‌تان برای پردازش‌های اختیاری مثل آمار و پیام تبلیغاتی را پس بگیرید. درخواست را از راه تماس پایین همین صفحه بفرستید؛ برای جلوگیری از سوءاستفاده، اول هویت‌تان را بررسی می‌کنیم و در کوتاه‌ترین زمان ممکن پاسخ می‌دهیم.",
                    "حذف حساب، سوابق مالی و فاکتورهایی را که قانون نگه‌داری‌شان را لازم می‌داند از بین نمی‌برد؛ آن‌ها فقط برای همان تکلیف قانونی نگه داشته می‌شوند.",
                ]],
                ["کودکان", [
                    "خدمات ما برای کسب‌وکارها و افراد بزرگسال است و آگاهانه اطلاعات کودکان را جمع نمی‌کنیم. اگر متوجه شویم اطلاعاتی از کودک بدون اجازه‌ی سرپرست ثبت شده، حذفش می‌کنیم.",
                ]],
                ["تغییر این سیاست و تماس", [
                    "اگر این سیاست تغییر کند، نسخه‌ی تازه در همین صفحه منتشر و تاریخ «آخرین به‌روزرسانی» عوض می‌شود. تغییرهای مهم را از راه سایت یا پیام خدماتی اطلاع می‌دهیم.",
                    "برای هر پرسش یا درخواست درباره‌ی حریم خصوصی، از بخش «تماس با ما» در پایین صفحه‌ی اصلی یا سامانه‌ی تیکتینگ با ما در تماس باشید؛ نشانی سایت mrwhmcs.ir است.",
                ]],
            ],
        },
        en: {
            title: "Privacy Policy",
            lead: "This page explains, in plain terms, what information we collect, why, how long we keep it, who we share it with, and what rights you have over it. We do not sell your information or hand it to third parties for advertising.",
            meta: "Privacy policy for mrwhmcs.ir: data we collect, cookies, Google Analytics and Tag Manager, your rights, and how to contact us.",
            highlights: [
                ["Your data is not for sale", "It is never sold or rented to anyone."],
                ["Analytics only with consent", "Analytics and Tag Manager load only after you accept."],
                ["You stay in control", "Access, correction, export and deletion on request."],
            ],
            sections: [
                ["Scope and who is responsible", [
                    "This policy covers the mrwhmcs.ir website and its services: the product showcase, the magazine, customer accounts, orders and invoices, licence activation, and support. “We” means the operator of this website; “you” means a visitor or customer.",
                    "If you buy on behalf of a company, only enter colleagues’ details with their permission; you are responsible for their accuracy.",
                ]],
                ["What we collect", [
                    "Information you give us: name, father’s name, date of birth, national code or company national ID, economic code, email, mobile number, postal code and address, plus the text of support tickets and magazine comments. We only ask for these when registration, an order, identity verification or support requires them.",
                    "Order and licence information: the product and period purchased, amount and payment status, invoice number, licence key, and — for licence locking — your domain, IP address or install path.",
                    "Technical information: IP address, browser and device type, pages viewed and visit times, and security and error logs. Search-engine crawler and bot visits are also logged to prevent abuse.",
                ], ["Passwords are never stored in readable form.", "Card details are never stored by us; payment happens at the payment gateway."]],
                ["Why we use it", [
                    "To create and maintain your account, deliver products and activate licences, issue invoices, answer tickets, notify you about renewals and important account events, prevent fraud and abuse, and improve the site and our products.",
                    "Service messages such as verification codes, renewal reminders and ticket replies are part of the service itself. Marketing messages are sent only with your consent and stop whenever you ask.",
                ]],
                ["Cookies", [
                    "Essential cookies are required for sign-in, security and correct operation. Preference cookies remember your chosen language and theme.",
                    "Analytics cookies are enabled only after you accept them in the consent banner. If you decline, no analytics script loads and the site keeps working without restriction. You can change your choice or clear cookies in your browser settings at any time.",
                ], ["Essential: sign-in session, security, anti-fraud.", "Preference: language and light or dark mode.", "Analytics: consent only; aggregate visitor behaviour."]],
                ["Google Analytics and Tag Manager", [
                    "We use Google Analytics and Google Tag Manager to understand which pages and products help visitors most — only on public pages and only after your consent. What reaches Google is statistical: pages viewed, events such as viewing a product or opening an article or FAQ, device type, and approximate country or city. Your name, email, national code and order details are never sent to Google.",
                    "When Tag Manager is active, Analytics loads through it so visits are not counted twice. Google’s use of this data is governed by Google’s own privacy policy.",
                ]],
                ["Google account and Search Console connection", [
                    "To view site statistics inside the admin panel, the site administrator may connect their own Google account with read-only access to Google Analytics and Google Search Console. This connection only reads statistics about our own site; it cannot access anyone’s email, files or personal information, and it changes nothing. The connection token is stored encrypted on the server and the administrator can disconnect at any time.",
                    "Data obtained from Google APIs is used only to show reports to the administrator of this site. It is not sold and is not used for advertising or model training.",
                ]],
                ["Sharing with service providers", [
                    "Information is shared only as far as needed to deliver the service: the payment gateway for settlement, the SMS provider for verification codes and notifications, and identity-verification services for national-code, Shahkar and postal-code checks when you start such a check yourself.",
                    "Where the law or a competent authority requires it, the necessary information is provided to that authority. Otherwise, your information is not given to anyone without your consent.",
                ]],
                ["How we protect information", [
                    "Traffic to the site is encrypted, data access is limited by role and least need, keys and tokens are stored encrypted, and sensitive events are logged and reviewed. No system is completely risk-free, so a strong unique password and two-step verification make your account safer.",
                    "If you share temporary access or a password with support, change it and revoke the access as soon as the work is done.",
                ]],
                ["How long we keep it", [
                    "Account and order information is kept while the account is active and as required for legal and financial obligations. Technical and security logs are kept for a limited period proportionate to security needs, then deleted or anonymised. When data is no longer needed, we delete it.",
                ]],
                ["Your rights", [
                    "You may request a copy of your information, correct it, export it, ask for its deletion, or withdraw consent for optional processing such as analytics and marketing messages. Send your request through the contact route at the bottom of this page; we verify your identity first to prevent abuse and reply as soon as we can.",
                    "Deleting an account does not erase financial records and invoices the law requires us to keep; those are retained only for that legal duty.",
                ]],
                ["Children", [
                    "Our services are for businesses and adults, and we do not knowingly collect children’s information. If we learn that a child’s information was registered without a guardian’s permission, we delete it.",
                ]],
                ["Changes and contact", [
                    "If this policy changes, the new version is published on this page and the “last updated” date changes. Important changes are announced on the site or by service message.",
                    "For any privacy question or request, reach us through the contact section at the bottom of the home page or the ticket system. The site address is mrwhmcs.ir.",
                ]],
            ],
        },
    },
    terms: {
        fa: {
            title: "قوانین و شرایط استفاده",
            lead: "استفاده از این سایت و خرید از آن یعنی این قوانین را خوانده و پذیرفته‌اید. این متن قرارداد میان شما و «آقای WHMCS» است؛ روشن و بدون بند پنهان نوشته شده تا پیش از خرید دقیق بدانید چه می‌خرید و چه تعهدی دو طرف داریم.",
            meta: "قوانین و شرایط استفاده از mrwhmcs.ir؛ سفارش و تحویل، لایسنس، پشتیبانی، بازگشت وجه و مسئولیت‌ها.",
            highlights: [
                ["تحویل دیجیتال و سریع", "محصول دیجیتال پس از پرداخت موفق در حساب شما فعال می‌شود."],
                ["لایسنس روشن", "هر لایسنس برای همان دامنه و نشانی ثبت‌شده معتبر است."],
                ["پشتیبانی از راه تیکت", "همه‌ی درخواست‌های فنی در سامانه‌ی تیکتینگ پیگیری می‌شود."],
            ],
            sections: [
                ["پذیرش قوانین", [
                    "با ورود به سایت، ثبت‌نام یا ثبت سفارش، این قوانین و سیاست حریم خصوصی را می‌پذیرید. اگر با بخشی از آن موافق نیستید، از خدمات استفاده نکنید و پیش از خرید از ما بپرسید.",
                    "ممکن است قوانین به‌روز شود؛ نسخه‌ی منتشرشده در همین صفحه معتبر است و تاریخ آخرین به‌روزرسانی بالای صفحه دیده می‌شود. ادامه‌ی استفاده پس از تغییر یعنی پذیرش نسخه‌ی تازه؛ سفارش‌های قبلی تابع قوانین زمان خرید خودشان‌اند، مگر قانون خلافش را بگوید.",
                ]],
                ["خدمات ما", [
                    "ما ماژول و قالب WHMCS، راهکارهای سازمانی اتوماسیون فروش سرور و هاست و طراحی وب‌سایت ارائه می‌کنیم. مشخصات، دوره و قیمت هر محصول در صفحه‌ی همان محصول نوشته شده و همان ملاک سفارش است.",
                    "اگر عرضه یا به‌روزرسانی محصولی به دلیل فنی، امنیتی یا تغییر سیاست سازنده‌ی اصلی متوقف شود، ادامه‌ی آن الزام‌آور نیست و حقوق شما طبق بخش بازگشت وجه بررسی می‌شود.",
                ]],
                ["حساب کاربری و اطلاعات درست", [
                    "ثبت‌نام با اطلاعات واقعی و متعلق به خودتان انجام می‌شود. اطلاعات نادرست یا متعلق به دیگری می‌تواند تا احراز هویت، حساب را معلق کند.",
                    "نگه‌داری رمز عبور و امنیت حساب با شماست و فعالیت‌های انجام‌شده با حساب‌تان به شما منتسب می‌شود. واگذاری حساب به دیگری یا استفاده‌ی نامتعارف از آن مجاز نیست. اگر به سوءاستفاده از حسابتان مشکوک شدید، بی‌درنگ به ما خبر دهید.",
                ]],
                ["سفارش، پرداخت و تحویل", [
                    "قیمت‌ها با واحد پول درج‌شده در سایت است و مالیات و عوارض قانونی، اگر اعمال شود، در فاکتور مشخص می‌شود. سفارش وقتی قطعی است که پرداخت موفق ثبت شود.",
                    "محصولات دیجیتال پس از پرداخت موفق، خودکار در حساب شما فعال و قابل دریافت می‌شوند. برای خدمات سفارشی مثل طراحی وب‌سایت، زمان‌بندی و تحویل طبق توافق همان سفارش است.",
                    "پیش از خرید، سازگاری محصول با نسخه‌ی WHMCS و نیازتان را بررسی کنید؛ اگر مطمئن نیستید از مشاوره‌ی فروش بپرسید تا خرید اشتباه پیش نیاید.",
                ]],
                ["لایسنس استفاده", [
                    "خرید محصول یعنی اجازه‌ی استفاده از آن طبق دوره و شرایط همان محصول، نه مالکیت سورس یا حقوق معنوی آن. هر لایسنس برای دامنه، آی‌پی یا مسیر نصبی معتبر است که هنگام فعال‌سازی ثبت شده؛ جابه‌جایی آن با درخواست پشتیبانی و بررسی انجام می‌شود.",
                    "انتشار، فروش مجدد، اشتراک‌گذاری یا ارائه‌ی رایگان محصول، حذف نشانه‌های حقوق معنوی و استفاده از نسخه‌های نال یا کرک‌شده ممنوع است و می‌تواند به قطع لایسنس و پشتیبانی و مسدود شدن حساب بینجامد. نسخه‌های نال علاوه بر نقض حقوق، خطر امنیتی جدی برای سایت شما دارند.",
                ]],
                ["پشتیبانی و به‌روزرسانی", [
                    "مدت پشتیبانی و به‌روزرسانی هر محصول در صفحه‌ی همان محصول درج شده است. پشتیبانی فقط محصولات ارائه‌شده‌ی ما را پوشش می‌دهد و از راه سامانه‌ی تیکتینگ انجام می‌شود تا هیچ درخواستی گم نشود.",
                    "زمان پاسخ به حجم کاری و پیچیدگی موضوع بستگی دارد؛ درخواست‌های بحرانیِ ازکارافتادن خدمت در اولویت‌اند. آموزش نصب اسکریپت‌های دیگر، رفع اشکال کدهای شخص ثالث و مدیریت سرور شما جزو پشتیبانی محصول نیست، مگر در سفارش جداگانه توافق شده باشد.",
                    "پیش از هر به‌روزرسانی از سایت و پایگاه داده‌تان نسخه‌ی پشتیبان بگیرید؛ نگه‌داری پشتیبان از داده‌های شما بر عهده‌ی خودتان است.",
                ]],
                ["استفاده‌ی مجاز", [
                    "از خدمات برای کار خلاف قانون، نقض حقوق دیگران، ارسال هرزنامه، حمله یا اختلال در سامانه‌ها، دور زدن قفل لایسنس و جمع‌آوری خودکار محتوای سایت استفاده نکنید. کپی‌برداری از طراحی و مطالب سایت، از جمله با ربات‌های هوش مصنوعی و برای آموزش مدل، ممنوع است.",
                    "مسئولیت محتوای سایت و کسب‌وکار خودتان با شماست و باید با قوانین جاری کشور سازگار باشد.",
                ]],
                ["بازگشت وجه", [
                    "چون محصولات ما دیجیتال‌اند و بلافاصله پس از پرداخت تحویل و فعال می‌شوند، صرفِ تغییر نظر یا بی‌نیاز شدن پس از تحویل، مبنای بازگشت وجه نیست؛ به همین دلیل پیش از خرید از مشاوره استفاده کنید.",
                    "اگر اشکال فنی اساسی و اثبات‌شده‌ای در هسته‌ی محصول باشد و تیم فنی نتواند در زمان معقول رفعش کند، می‌توانید حداکثر تا ۷ روز تقویمی پس از خرید درخواست بازگشت وجه ثبت کنید؛ پس از بررسی و تأیید، مبلغ به همان مسیر پرداخت برگردانده و لایسنس غیرفعال می‌شود.",
                    "درخواست پس از مهلت بالا، محصولی که با نسخه‌ی ناسازگار یا محیط نامناسب استفاده شده، و خدمتی که طبق سفارش انجام و تحویل شده، مشمول بازگشت نیست. حقوق قانونی شما طبق قوانین حمایت از مصرف‌کننده در هر حال محفوظ است.",
                ]],
                ["تعلیق و پایان خدمت", [
                    "در صورت نقض این قوانین، پرداخت ناموفق یا برگشت وجه از مسیر بانکی، سوءاستفاده از لایسنس یا تهدید امنیتی، می‌توانیم خدمت یا حساب را موقت معلق یا برای همیشه قطع کنیم و موضوع را به شما اطلاع می‌دهیم، مگر اطلاع‌رسانی با قانون یا امنیت ناسازگار باشد.",
                    "با پایان دوره‌ی لایسنس، استفاده از محصول و دریافت به‌روزرسانی و پشتیبانی آن متوقف می‌شود مگر تمدید کنید. داده‌های شما طبق سیاست حریم خصوصی نگه داشته یا حذف می‌شود.",
                ]],
                ["دسترس‌پذیری و حدود مسئولیت", [
                    "برای پایداری سایت و خدمات تلاش می‌کنیم، اما قطعی‌های ناشی از زیرساخت، شبکه، ارائه‌دهندگان ثالث یا رویدادهای خارج از کنترل ممکن است رخ دهد و جبران خسارت غیرمستقیم مثل سود ازدست‌رفته بر عهده‌ی ما نیست.",
                    "مسئولیت ما در هر ادعا حداکثر به مبلغ پرداختی همان سفارش محدود است، مگر قانون مسئولیت بیشتری مقرر کرده باشد. هیچ بندی از این قوانین حقوق قانونی شما را از بین نمی‌برد.",
                ]],
                ["حریم خصوصی", [
                    "پردازش اطلاعات شما طبق سیاست حریم خصوصی همین سایت انجام می‌شود و بخشی از این قرارداد است. با پذیرش این قوانین، آن سیاست را هم پذیرفته‌اید.",
                ]],
                ["قانون حاکم و تماس", [
                    "این قرارداد تابع قوانین جمهوری اسلامی ایران است و اختلاف‌ها ابتدا با گفت‌وگو و از راه پشتیبانی حل می‌شود؛ در صورت نرسیدن به نتیجه، مراجع صالح قانونی رسیدگی می‌کنند.",
                    "برای پرسش درباره‌ی این قوانین، از بخش «تماس با ما» در پایین صفحه‌ی اصلی یا سامانه‌ی تیکتینگ با ما در تماس باشید؛ نشانی سایت mrwhmcs.ir است.",
                ]],
            ],
        },
        en: {
            title: "Terms of Service",
            lead: "Using this site and buying from it means you have read and accepted these terms. They are the agreement between you and us — written plainly, with no hidden clauses, so you know exactly what you are buying and what each side owes the other.",
            meta: "Terms of service for mrwhmcs.ir: orders and delivery, licences, support, refunds and responsibilities.",
            highlights: [
                ["Fast digital delivery", "Digital products activate in your account after successful payment."],
                ["Clear licensing", "Each licence is valid for the registered domain and address."],
                ["Support by ticket", "Every technical request is tracked in the ticket system."],
            ],
            sections: [
                ["Accepting these terms", [
                    "By visiting the site, registering or placing an order, you accept these terms and the privacy policy. If you disagree with any part, do not use the services and ask us before buying.",
                    "The terms may be updated; the version published on this page applies and the last-updated date is shown at the top. Continued use after a change means you accept the new version. Earlier orders remain under the terms in force when they were bought, unless the law says otherwise.",
                ]],
                ["Our services", [
                    "We provide WHMCS modules and templates, enterprise automation for server and hosting sales, and website design. Each product’s specification, period and price are stated on its own page and govern the order.",
                    "If a product is discontinued or stops receiving updates for technical, security or upstream-policy reasons, continuing it is not guaranteed and your rights are handled under the refunds section.",
                ]],
                ["Your account and accurate information", [
                    "Register with real information that belongs to you. False or borrowed details may suspend the account until identity is verified.",
                    "Keeping your password and account secure is your responsibility, and activity under your account is attributed to you. Handing your account to someone else or using it abnormally is not allowed. Tell us immediately if you suspect misuse.",
                ]],
                ["Orders, payment and delivery", [
                    "Prices are in the currency shown on the site; statutory taxes and duties, where they apply, are shown on the invoice. An order is final once successful payment is recorded.",
                    "Digital products activate automatically in your account after successful payment. Custom work such as website design follows the schedule agreed for that order.",
                    "Before buying, check the product fits your WHMCS version and needs; if unsure, ask sales consultation so you do not buy the wrong thing.",
                ]],
                ["Licence to use", [
                    "Buying a product grants permission to use it for its stated period and conditions — not ownership of its source or intellectual property. Each licence is valid for the domain, IP or install path registered at activation; moving it is done through a support request and review.",
                    "Publishing, reselling, sharing or giving away the product, removing copyright notices, and using nulled or cracked copies are prohibited and may end the licence, support and account. Nulled copies also carry serious security risk for your site.",
                ]],
                ["Support and updates", [
                    "Each product’s support and update period is stated on its page. Support covers only products we provide and runs through the ticket system so nothing gets lost.",
                    "Response time depends on workload and complexity; service-down emergencies come first. Teaching third-party scripts, fixing other people’s code and managing your server are not part of product support unless agreed in a separate order.",
                    "Back up your site and database before every update; keeping backups of your data is your responsibility.",
                ]],
                ["Acceptable use", [
                    "Do not use the services for unlawful activity, infringing others’ rights, spam, attacking or disrupting systems, bypassing licence locks, or automated scraping of the site. Copying the site’s design or content, including by AI bots and for model training, is prohibited.",
                    "You are responsible for your own site’s content and business, which must comply with the laws in force.",
                ]],
                ["Refunds", [
                    "Our products are digital and are delivered and activated immediately after payment, so a change of mind or no longer needing the product after delivery is not grounds for a refund. Please use the sales consultation before buying.",
                    "If there is a fundamental, proven technical defect in the product core that our team cannot fix within a reasonable time, you may request a refund within 7 calendar days of purchase. After review and approval, the amount returns through the original payment route and the licence is deactivated.",
                    "Requests after that period, products used with an incompatible version or unsuitable environment, and services performed and delivered as ordered are not refundable. Your statutory consumer rights are preserved in all cases.",
                ]],
                ["Suspension and ending the service", [
                    "For breach of these terms, failed or reversed payment, licence abuse or a security threat, we may suspend or permanently end the service or account and will inform you, unless informing you conflicts with the law or security.",
                    "When a licence period ends, use of the product and its updates and support stop unless you renew. Your data is kept or deleted under the privacy policy.",
                ]],
                ["Availability and limits of liability", [
                    "We work to keep the site and services stable, but outages caused by infrastructure, networks, third-party providers or events beyond our control can happen, and indirect losses such as lost profit are not our responsibility.",
                    "Our liability for any claim is limited to the amount paid for that order, unless the law imposes greater liability. Nothing in these terms removes your statutory rights.",
                ]],
                ["Privacy", [
                    "Your information is processed under this site’s privacy policy, which forms part of this agreement. Accepting these terms means accepting that policy too.",
                ]],
                ["Governing law and contact", [
                    "This agreement is governed by the laws of the Islamic Republic of Iran. Disputes are first addressed through discussion and support; if unresolved, the competent legal authorities decide.",
                    "For questions about these terms, reach us through the contact section at the bottom of the home page or the ticket system. The site address is mrwhmcs.ir.",
                ]],
            ],
        },
    },
};

const UI = {
    fa: {updated: "آخرین به‌روزرسانی", toc: "فهرست این صفحه", other: "صفحه‌ی مرتبط", contact: "سؤالی دارید؟ از بخش تماس صفحه‌ی اصلی یا تیکتینگ بپرسید.", home: "خانه", store: "فروشگاه", magazine: "مجله", faq: "سوالات متداول", privacy: "حریم خصوصی", terms: "قوانین و شرایط استفاده", rights: "همه‌ی حقوق محفوظ است."},
    en: {updated: "Last updated", toc: "On this page", other: "Related page", contact: "Questions? Ask through the contact section on the home page or the ticket system.", home: "Home", store: "Store", magazine: "Magazine", faq: "FAQ", privacy: "Privacy Policy", terms: "Terms of Service", rights: "All rights reserved."},
};

function useBranding() {
    const {lang} = useLanguage();
    const {resolved} = useTheme();
    const isDark = resolved === "dark";
    const [siteName, setSiteName] = useState(() => readBrandingCache()?.siteName || "License Manager Pro");
    const [siteNameFa, setSiteNameFa] = useState(() => readBrandingCache()?.siteNameFa || "");
    const [siteNameEn, setSiteNameEn] = useState(() => readBrandingCache()?.siteNameEn || "");
    const [logoUrl, setLogoUrl] = useState(() => readBrandingCache()?.logoUrl || "./logo.svg");
    const [logoUrlLight, setLogoUrlLight] = useState(() => readBrandingCache()?.logoUrlLight || "");
    const [logoUrlDark, setLogoUrlDark] = useState(() => readBrandingCache()?.logoUrlDark || "");
    const [siteMetaDescription, setSiteMetaDescription] = useState(() => readBrandingCache()?.siteMetaDescription || "");
    const [brandingTick, setBrandingTick] = useState(0);
    useEffect(() => {
        let cancelled = false;
        get("/auth/branding").then((data) => {
            if (cancelled || !data) return;
            if (data.site_name !== undefined) setSiteName(data.site_name || "");
            if (data.site_name_fa !== undefined) setSiteNameFa(data.site_name_fa || "");
            if (data.site_name_en !== undefined) setSiteNameEn(data.site_name_en || "");
            if (data.logo_url !== undefined) setLogoUrl(data.logo_url || "");
            if (data.logo_url_light !== undefined) setLogoUrlLight(data.logo_url_light || "");
            if (data.logo_url_dark !== undefined) setLogoUrlDark(data.logo_url_dark || "");
            if (data.site_meta_description !== undefined) setSiteMetaDescription(data.site_meta_description || "");
            writeBrandingCache(brandingPayloadToCache(data));
            setBrandingTick((n) => n + 1);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, []);
    useEffect(() => {
        applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}, isDark, lang);
    }, [siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription, isDark, lang]);
    const rawLogo = resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark);
    const base = process.env.NEXT_PUBLIC_BASE_PATH || "";
    return {
        displayName: resolveSiteName({siteName, siteNameFa, siteNameEn}, lang),
        logo: rawLogo.startsWith("./") ? `${base}/${rawLogo.slice(2)}` : rawLogo,
        brandingTick,
    };
}

export default function Legal({kind}) {
    const {lang} = useLanguage();
    const {displayName, logo, brandingTick} = useBranding();
    const page = CONTENT[kind][lang] || CONTENT[kind].fa;
    const ui = UI[lang] || UI.fa;
    const path = kind === "privacy" ? "/privacy-policy" : "/terms-of-service";
    const otherPath = kind === "privacy" ? "/terms-of-service" : "/privacy-policy";
    const otherTitle = kind === "privacy" ? ui.terms : ui.privacy;
    const Icon = kind === "privacy" ? ShieldCheck : FileText;
    const Arrow = lang === "fa" ? ArrowLeft : ArrowRight;
    const num = (n) => String(n).replace(/\d/g, (d) => (lang === "fa" ? "۰۱۲۳۴۵۶۷۸۹"[d] : d));

    useEffect(() => applySeo({
        title: `${page.title} | ${displayName}`,
        description: page.meta,
        canonicalPath: path,
        image: logo,
        lang,
        jsonLd: [{
            "@context": "https://schema.org",
            "@type": "WebPage",
            name: page.title,
            description: page.meta,
            inLanguage: lang === "fa" ? "fa-IR" : "en",
            dateModified: "2026-12-16",
            isPartOf: {"@type": "WebSite", name: displayName, url: "https://mrwhmcs.ir/"},
        }],
    }), [page, displayName, logo, lang, path, brandingTick]);

    return (
        <div className="cl legal">
            <PublicMotion />
            <AnalyticsGate />
            <header className="cl-header">
                <div className="cl-wrap cl-header-row">
                    <Link className="cl-brand" href="/" aria-label={displayName}>
                        <img src={logo} alt="" className="cl-logo" />
                        <span className="cl-brand-name">{displayName}</span>
                    </Link>
                    <div className="cl-header-tools">
                        <ThemeToggle />
                        <LanguageMenu />
                    </div>
                    <Link className="cl-consult" href="/#contact">
                        <span className="cl-consult-icon"><Headphones size={25} strokeWidth={2.25} aria-hidden="true" /></span>
                        <span><strong>{ui.contact.split("؟")[0].split("?")[0]}</strong></span>
                    </Link>
                </div>
                <nav className="cl-menu">
                    <div className="cl-wrap cl-menu-row">
                        <Link href="/">{ui.home}</Link>
                        <Link href="/#store">{ui.store}</Link>
                        <Link href="/magazine">{ui.magazine}</Link>
                        <Link href="/#faq">{ui.faq}</Link>
                    </div>
                </nav>
            </header>

            <section className="legal-hero">
                <div className="cl-wrap">
                    <span className="legal-hero-icon"><Icon size={30} aria-hidden="true" /></span>
                    <h1>{page.title}</h1>
                    <p>{page.lead}</p>
                    <span className="legal-updated">
                        <CalendarDays size={16} aria-hidden="true" />
                        {ui.updated}: <time dateTime="2026-12-16">{UPDATED[lang] || UPDATED.fa}</time>
                    </span>
                </div>
            </section>

            <main className="cl-wrap legal-main">
                <div className="legal-highlights">
                    {page.highlights.map(([title, text]) => (
                        <article key={title} className="legal-highlight">
                            <h2>{title}</h2>
                            <p>{text}</p>
                        </article>
                    ))}
                </div>

                <div className="legal-layout">
                    <aside className="legal-toc" aria-label={ui.toc}>
                        <h2>{ui.toc}</h2>
                        <ol>
                            {page.sections.map(([title], i) => (
                                <li key={title}>
                                    <a href={`#section-${i + 1}`}>
                                        <span>{num(i + 1)}</span>{title}
                                    </a>
                                </li>
                            ))}
                        </ol>
                        <div className="legal-related">
                            <span>{ui.other}</span>
                            <Link href={otherPath}>{otherTitle} <Arrow size={15} aria-hidden="true" /></Link>
                        </div>
                    </aside>

                    <article className="legal-body">
                        {page.sections.map(([title, paragraphs, bullets], i) => (
                            <section key={title} id={`section-${i + 1}`} className="legal-section">
                                <h2><span className="legal-section-num">{num(i + 1)}</span>{title}</h2>
                                {paragraphs.map((text) => <p key={text.slice(0, 40)}>{text}</p>)}
                                {bullets && (
                                    <ul>
                                        {bullets.map((item) => <li key={item}>{item}</li>)}
                                    </ul>
                                )}
                            </section>
                        ))}
                        <div className="legal-contact">
                            <Headphones size={22} aria-hidden="true" />
                            <p>{ui.contact}</p>
                            <Link href="/#contact" className="cl-btn">{ui.home} <Arrow size={15} aria-hidden="true" /></Link>
                        </div>
                    </article>
                </div>
            </main>

            <footer className="legal-footer">
                <div className="cl-wrap legal-footer-row">
                    <span>© {displayName} — {ui.rights}</span>
                    <nav aria-label={ui.toc}>
                        <Link href="/privacy-policy">{ui.privacy}</Link>
                        <Link href="/terms-of-service">{ui.terms}</Link>
                        <Link href="/magazine">{ui.magazine}</Link>
                    </nav>
                </div>
            </footer>
        </div>
    );
}
