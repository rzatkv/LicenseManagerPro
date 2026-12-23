"use client";
import React, {useState, useEffect, useRef, useLayoutEffect, useCallback} from "react";
import Link from "next/link";
import {usePathname} from "next/navigation";
import {useLanguage} from "../i18n";
import {useTheme} from "../theme";
import {getCurrentUser, hasPermission} from "../utils/auth";
import {get, put} from "../utils/api";
import NotificationsBell from "./NotificationsBell";
import CalendarPopover from "./CalendarPopover";
import GlobalSearch from "./GlobalSearch";
import ThemeToggle from "./ThemeToggle";
import {useDismissOnOutsideOrEscape} from "../utils/useDismiss";
import {applyBranding, resolveLogoUrl, resolveSiteName, BRANDING_CHANGED_EVENT, DEFAULT_LOGO_URL, readBrandingCache, writeBrandingCache, brandingPayloadToCache} from "../utils/branding";
import LanguageMenu from "./LanguageMenu";
import ProfileMenu from "./ProfileMenu";
import {DEMO_MODE} from "../config";
import {
  LayoutDashboard, Package, Users, Settings as SettingsIcon,
  Info, Ban, BellRing, ChevronDown, Puzzle, CalendarDays,
  ChevronsLeft, ChevronsRight, ShieldAlert, MessageSquareText, Fingerprint,
  Boxes, Layers3, ClipboardList, LibraryBig, Newspaper, FileLock2, Scale,
  KeyRound, ShieldUser, Blocks, Braces, Radar, ChartNoAxesCombined, ScanEye,
  ChartPie, Flame, Landmark, ReceiptText, FileChartColumn, WalletCards,
  UserCog, ContactRound, Headset, Ticket, Building2, Gauge, MonitorCog,
  BrickWall, Waypoints, DatabaseZap, SquareTerminal, Clock3, FolderSync,
  BadgeCheck, History, PanelTop, GalleryHorizontalEnd, HeartHandshake,
  Workflow, Route, ShieldCheck, Quote, CircleHelp, PanelBottom,
  FolderTree,
} from "lucide-react";
import "./Layout.css";

/* Single icon source (v3.0.4): lucide-react, 18px outline icons. The
   hand-rolled inline SVGs these replace drew the same shapes. */
const ICONS = {
  dashboard: <LayoutDashboard size={18} />,
  notifications: <BellRing size={18} />,
  productsGroup: <Boxes size={18} />,
  products: <Package size={18} />,
  groups: <Layers3 size={18} />,
  orders: <ClipboardList size={18} />,
  magazineGroup: <LibraryBig size={18} />,
  magazine: <Newspaper size={18} />,
  privacy: <FileLock2 size={18} />,
  terms: <Scale size={18} />,
  landingHeader: <PanelTop size={18} />,
  landingSlider: <GalleryHorizontalEnd size={18} />,
  landingTrust: <HeartHandshake size={18} />,
  landingSolutions: <Workflow size={18} />,
  landingStage: <Route size={18} />,
  landingQuality: <ShieldCheck size={18} />,
  landingTestimonials: <Quote size={18} />,
  landingFaq: <CircleHelp size={18} />,
  landingFooter: <PanelBottom size={18} />,
  access: <KeyRound size={18} />,
  users: <Users size={18} />,
  roles: <ShieldUser size={18} />,
  blacklist: <Ban size={18} />,
  resources: <Blocks size={18} />,
  docs: <Braces size={18} />,
  seo: <Radar size={18} />,
  analytics: <ChartNoAxesCombined size={18} />,
  clarity: <ScanEye size={18} />,
  matomo: <ChartPie size={18} />,
  trends: <Flame size={18} />,
  addons: <Puzzle size={18} />,
  calendarEvents: <CalendarDays size={18} />,
  ippanel: <MessageSquareText size={18} />,
  jibit: <Fingerprint size={18} />,
  files: <FolderTree size={18} />,
  finance: <Landmark size={18} />,
  invoices: <ReceiptText size={18} />,
  reports: <FileChartColumn size={18} />,
  transactions: <WalletCards size={18} />,
  userManagement: <UserCog size={18} />,
  customers: <ContactRound size={18} />,
  support: <Headset size={18} />,
  tickets: <Ticket size={18} />,
  departments: <Building2 size={18} />,
  control: <Gauge size={18} />,
  monitor: <MonitorCog size={18} />,
  waf: <ShieldAlert size={18} />,
  cron: <Clock3 size={18} />,
  ftp: <FolderSync size={18} />,
  ssl: <BadgeCheck size={18} />,
  firewall: <BrickWall size={18} />,
  network: <Waypoints size={18} />,
  database: <DatabaseZap size={18} />,
  terminal: <SquareTerminal size={18} />,
  settings: <SettingsIcon size={18} />,
  audit: <History size={18} />,
  about: <Info size={18} />,
};

/** Mobile bottom nav (v2.3, ≤1024px only): the five most-used sections.
 * Permission-gated items (customers/tickets) follow the same rule as
 * the sidebar: hidden without the :read key; the main admin (role
 * "admin", "*" server-side) always sees all five. */
const BOTTOM_NAV = [
  {to: "/admin/dashboard", labelKey: "nav.dashboard", icon: ICONS.dashboard},
  {to: "/admin/products", labelKey: "nav.products", icon: ICONS.products},
  {to: "/admin/customers", labelKey: "nav.customers", icon: ICONS.customers, permission: "customers:read"},
  {to: "/admin/tickets", labelKey: "nav.tickets", icon: ICONS.tickets, permission: "tickets:read"},
  {to: "/admin/settings", labelKey: "nav.settings", icon: ICONS.settings},
];

function Layout({children}) {
  const {t, lang, fetchLanguages} = useLanguage();
  const {resolved} = useTheme();
  const isDark = resolved === "dark";
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Per-language display names (v3.0.20): the fa name shows only in
  // Persian, the en name in every other language (resolveSiteName).
  // siteName is the legacy single name (fallback for installs that
  // never set the per-language names).
  // No-branding-flash (Next.js migration, 2026-12-13): state seeds
  // from the localStorage cache, so the sidebar brand is correct on
  // the first paint; without a cache the brand block stays neutral
  // (brandingReady false) until the fetch settles.
  const [siteName, setSiteName] = useState(() => readBrandingCache()?.siteName || "License Manager Pro");
  const [siteNameFa, setSiteNameFa] = useState(() => readBrandingCache()?.siteNameFa || "");
  const [siteNameEn, setSiteNameEn] = useState(() => readBrandingCache()?.siteNameEn || "");
  const displayName = resolveSiteName({siteName, siteNameFa, siteNameEn}, lang);
  const [logoUrl, setLogoUrl] = useState(() => readBrandingCache()?.logoUrl || "./logo.svg");
  const [logoUrlLight, setLogoUrlLight] = useState(() => readBrandingCache()?.logoUrlLight || "");
  const [logoUrlDark, setLogoUrlDark] = useState(() => readBrandingCache()?.logoUrlDark || "");
  const [siteMetaDescription, setSiteMetaDescription] = useState(() => readBrandingCache()?.siteMetaDescription || "");
  const [brandingReady, setBrandingReady] = useState(() => readBrandingCache() !== null);
  // Addon feature switches (Settings -> Security, main admin): when
  // IPPanel/Jibit is OFF its Addons menu item disappears for everyone
  // (incl. the main admin). Seeded from a localStorage cache for the
  // first paint, refreshed from GET /settings/features, and updated
  // live when Settings toggles one (lmp-features-changed event).
  const [features, setFeatures] = useState(() => {
    try {
      const cached = JSON.parse(localStorage.getItem("lmp-features") || "null");
      if (cached && typeof cached === "object") {
        return {ippanel: cached.ippanel !== false, jibit: cached.jibit !== false};
      }
    } catch (e) {}
    return {ippanel: true, jibit: true};
  });
  useEffect(() => {
    let cancelled = false;
    const apply = (data) => {
      if (!data || typeof data !== "object") return;
      const next = {ippanel: data.ippanel !== false, jibit: data.jibit !== false};
      if (!cancelled) setFeatures(next);
      try { localStorage.setItem("lmp-features", JSON.stringify(next)); } catch (e) {}
    };
    get("/settings/features").then(apply).catch(() => {});
    const onChanged = (event) => apply(event && event.detail);
    window.addEventListener("lmp-features-changed", onChanged);
    return () => { cancelled = true; window.removeEventListener("lmp-features-changed", onChanged); };
  }, []);
  const pathname = usePathname();
  const user = getCurrentUser();
  const role = user && user.role ? user.role : "viewer";

  // Desktop sidebar collapse (v3.0.40): per-admin, same pattern as the
  // per-admin theme (theme.js) and dashboard layout (Dashboard.js) — a
  // per-user localStorage key for the fast first paint, the server
  // preference as the source of truth across devices and logins. The
  // legacy browser-global key is retired: one admin's choice leaked
  // into the next admin on the same browser. Server key "sidebar",
  // value {collapsed: bool}; no backend change needed (PUT
  // /users/me/preferences stores arbitrary keys, validating only
  // "theme" and "calendar_system").
  const SIDEBAR_KEY_PREFIX = "lmp-sidebar-collapsed";
  const LEGACY_SIDEBAR_KEY = "lmp-sidebar-collapsed";
  const sidebarKeyFor = (userId) => (userId != null ? `${SIDEBAR_KEY_PREFIX}-${userId}` : LEGACY_SIDEBAR_KEY);
  const normalizeSidebar = (value) => {
    if (value && typeof value === "object") return value.collapsed === true;
    if (typeof value === "boolean") return value;
    return null;
  };
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      const u = getCurrentUser();
      return localStorage.getItem(sidebarKeyFor(u && u.id)) === "true";
    } catch (e) { return false; }
  });
  const sidebarKeyRef = useRef(sidebarKeyFor(user && user.id));
  const sidebarServerReadyRef = useRef(false);
  const syncSidebarFromServer = useCallback(async () => {
    const u = getCurrentUser();
    const key = sidebarKeyFor(u && u.id);
    sidebarKeyRef.current = key;
    sidebarServerReadyRef.current = false;
    if (!u || u.id == null) {
      setSidebarCollapsed(false);
      sidebarServerReadyRef.current = true;
      return;
    }
    // Migrate a legacy browser-global value once, then drop it so a
    // second admin on this browser never inherits it.
    try {
      if (localStorage.getItem(key) === null) {
        const legacy = localStorage.getItem(LEGACY_SIDEBAR_KEY);
        if (legacy === "true" || legacy === "false") localStorage.setItem(key, legacy);
      }
      localStorage.removeItem(LEGACY_SIDEBAR_KEY);
    } catch (e) {}
    try { setSidebarCollapsed(localStorage.getItem(key) === "true"); } catch (e) {}
    try {
      const data = await get("/users/me/preferences");
      const saved = normalizeSidebar(data && data.preferences && data.preferences.sidebar);
      if (saved !== null) setSidebarCollapsed(saved);
    } catch (e) {
      // Offline / backend down: keep the local cache.
    }
    sidebarServerReadyRef.current = true;
  }, []);
  useEffect(() => {
    syncSidebarFromServer();
    window.addEventListener("lmp-auth-change", syncSidebarFromServer);
    return () => window.removeEventListener("lmp-auth-change", syncSidebarFromServer);
  }, [syncSidebarFromServer]);

  // Persist every collapse change (local per-user key + backend,
  // fire-and-forget). The backend PUT stays silent until the server
  // value for this user has loaded (see sidebarServerReadyRef), so the
  // initial default never overwrites the stored preference.
  useEffect(() => {
    try { localStorage.setItem(sidebarKeyRef.current, sidebarCollapsed ? "true" : "false"); } catch (e) {}
    if (sidebarServerReadyRef.current && getCurrentUser() && getCurrentUser().id != null) {
      put("/users/me/preferences", {key: "sidebar", value: {collapsed: sidebarCollapsed}}).catch(() => {});
    }
  }, [sidebarCollapsed]);

  // Branding (site_name / logo_url) comes from the public branding
  // endpoint — ONE shared source for the login page and the sidebar
  // (v3.0.17: GET /settings needs auth, so the login page could
  // never see a custom name/logo). The cache seeds the first paint;
  // the fetch refreshes it (and the pre-paint cache) afterwards.
  useEffect(() => {
    let cancelled = false;
    get("/auth/branding")
      .then((data) => {
        if (cancelled || !data) return;
        if (data.site_name !== undefined) setSiteName(data.site_name || "");
        if (data.site_name_fa !== undefined) setSiteNameFa(data.site_name_fa || "");
        if (data.site_name_en !== undefined) setSiteNameEn(data.site_name_en || "");
        if (data.logo_url !== undefined) setLogoUrl(data.logo_url || "");
        if (data.logo_url_light !== undefined) setLogoUrlLight(data.logo_url_light || "");
        if (data.logo_url_dark !== undefined) setLogoUrlDark(data.logo_url_dark || "");
        if (data.site_meta_description !== undefined) setSiteMetaDescription(data.site_meta_description || "");
        writeBrandingCache(brandingPayloadToCache(data), {replace: true});
        setBrandingReady(true);
      })
      .catch(() => { setBrandingReady(true); });
    return () => { cancelled = true; };
  }, []);

  // The date-calendar choice (v3.0) still comes from the authed
  // settings API, so dates render in the admin's chosen calendar on
  // every device.
  useEffect(() => {
    let cancelled = false;
    get("/settings")
      .then((data) => {
        if (cancelled || !data) return;
        if (data.date_calendar) {
          try { localStorage.setItem("lmp-calendar", data.date_calendar); } catch (e) {}
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // v3.0.17: the tab title + favicon follow the site name / logo
  // (the cached values render on the first paint; the fetch refreshes
  // them). The favicon follows the active theme's logo and switches
  // with it. The title follows the per-language display name
  // (v3.0.20), so switching the UI language re-titles the tab too.
  // The meta description follows the site_meta_description setting.
  useEffect(() => {
    applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}, isDark, lang);
  }, [siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription, isDark, lang]);

  // A Settings save broadcasts the new branding immediately — update
  // the sidebar brand, logo and tab title without a reload.
  useEffect(() => {
    const onBrandingChanged = (event) => {
      const detail = (event && event.detail) || {};
      if (detail.siteName !== undefined) setSiteName(detail.siteName || "");
      if (detail.siteNameFa !== undefined) setSiteNameFa(detail.siteNameFa || "");
      if (detail.siteNameEn !== undefined) setSiteNameEn(detail.siteNameEn || "");
      if (detail.logoUrl !== undefined) setLogoUrl(detail.logoUrl || "");
      if (detail.logoUrlLight !== undefined) setLogoUrlLight(detail.logoUrlLight || "");
      if (detail.logoUrlDark !== undefined) setLogoUrlDark(detail.logoUrlDark || "");
      if (detail.siteMetaDescription !== undefined) setSiteMetaDescription(detail.siteMetaDescription || "");
      writeBrandingCache({
        siteName: detail.siteName, siteNameFa: detail.siteNameFa,
        siteNameEn: detail.siteNameEn, logoUrl: detail.logoUrl,
        logoUrlLight: detail.logoUrlLight, logoUrlDark: detail.logoUrlDark,
        siteMetaDescription: detail.siteMetaDescription,
      });
      setBrandingReady(true);
    };
    window.addEventListener(BRANDING_CHANGED_EVENT, onBrandingChanged);
    return () => window.removeEventListener(BRANDING_CHANGED_EVENT, onBrandingChanged);
  }, []);

  // Escape closes the mobile drawer (listener only while it is open).
  // v3.0.6: shared dismiss hook (Escape-only here — outside taps are
  // handled by the content-area click below).
  useDismissOnOutsideOrEscape([], () => setSidebarOpen(false), {enabled: sidebarOpen, outsideClick: false});

  // Custom languages (if any) are merged into the i18n dictionaries here
  // so nav labels and page strings use them; the language picker itself
  // lives in Settings.
  useEffect(() => {
    fetchLanguages();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Users, Roles and Blacklist are admin-only (their APIs are admin-only);
  // Activity History is admin/manager (audit-logs API: 403 else).
  const canManageUsers = role === "admin";
  const canManage = role === "admin" || role === "manager";

  /* Hierarchical menu (v3.0.4, extended v3.0.5, regrouped v3.0.6): EVERY
     sidebar item lives in an accordion group — except Settings, which
     is a top-level link (it is the one configuration area, a different
     kind of thing from every group, so a group of one would be
     dishonest). A group parent only toggles its sub-menu (it does not
     navigate). Grouping rationale (v3.0.6 — ask "what IS this?" per
     item): Overview = the read-only monitoring/info pages (Dashboard,
     Notifications, Activity History, About); Licenses = the license
     domain; Access = access control; Resources = the take-away
     integration resources (module ZIPs + API docs) — Downloads is
     distribution, not management, and API Docs is documentation, not a
     setting. Notifications is an alert inbox, not management; Activity
     History is a record of what happened, not a setting. */
  const [openGroups, setOpenGroups] = useState({});
  const GROUPS = [
    {id: "products", label: t("nav.groupProducts"), icon: ICONS.productsGroup, routes: ["/admin/products", "/admin/product-groups", "/admin/orders"], items: [
      {to: "/admin/products", label: t("nav.products"), icon: ICONS.products, show: true},
      {to: "/admin/product-groups", label: t("nav.productGroups"), icon: ICONS.groups, show: true},
      {to: "/admin/orders", label: t("nav.orders"), icon: ICONS.orders, show: hasPermission("orders:read")},
    ]},
    // Magazine group: magazine + its legal pages (privacy / terms).
    // Customers moved out to the user-management group below Finance.
    {id: "magazine", label: t("nav.magazine"), icon: ICONS.magazineGroup, routes: ["/admin/magazine", "/admin/magazine/privacy", "/admin/magazine/terms", "/admin/magazine/header", "/admin/magazine/slider", "/admin/magazine/trust", "/admin/magazine/solutions", "/admin/magazine/stage", "/admin/magazine/quality", "/admin/magazine/testimonials", "/admin/magazine/faq", "/admin/magazine/footer"], items: [
      {to: "/admin/magazine", label: t("nav.magazine"), icon: ICONS.magazine, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/header", label: t("nav.landingHeader"), icon: ICONS.landingHeader, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/slider", label: t("nav.landingSlider"), icon: ICONS.landingSlider, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/trust", label: t("nav.landingTrust"), icon: ICONS.landingTrust, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/solutions", label: t("nav.landingSolutions"), icon: ICONS.landingSolutions, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/stage", label: t("nav.landingStage"), icon: ICONS.landingStage, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/quality", label: t("nav.landingQuality"), icon: ICONS.landingQuality, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/testimonials", label: t("nav.landingTestimonials"), icon: ICONS.landingTestimonials, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/faq", label: t("nav.landingFaq"), icon: ICONS.landingFaq, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/footer", label: t("nav.landingFooter"), icon: ICONS.landingFooter, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/privacy", label: t("nav.magazinePrivacy"), icon: ICONS.privacy, show: hasPermission("magazine:read")},
      {to: "/admin/magazine/terms", label: t("nav.magazineTerms"), icon: ICONS.terms, show: hasPermission("magazine:read")},
    ]},
    {id: "access", label: t("nav.groupAccess"), icon: ICONS.access, routes: ["/admin/users", "/admin/roles", "/admin/blacklist"], items: [
      {to: "/admin/users", label: t("nav.users"), icon: ICONS.users, show: canManageUsers},
      {to: "/admin/roles", label: t("nav.roles"), icon: ICONS.roles, show: canManageUsers},
      {to: "/admin/blacklist", label: t("nav.blacklist"), icon: ICONS.blacklist, show: canManageUsers},
    ]},
    {id: "resources", label: t("nav.groupResources"), icon: ICONS.resources, routes: ["/admin/docs"], items: [
      {to: "/admin/docs", label: t("nav.apiDocs"), icon: ICONS.docs, show: true},
    ]},
    // SEO Center (Reza, 2026-12-16): GA + Clarity + Matomo, above Add-ons.
    {id: "seoCenter", label: t("nav.groupSeoCenter"), icon: ICONS.seo, routes: ["/admin/analytics", "/admin/clarity", "/admin/matomo", "/admin/trends"], items: [
      {to: "/admin/analytics", label: t("nav.analytics"), icon: ICONS.analytics, show: hasPermission("analytics:read")},
      {to: "/admin/clarity", label: t("nav.clarity"), icon: ICONS.clarity, show: hasPermission("analytics:read")},
      {to: "/admin/matomo", label: t("nav.matomo"), icon: ICONS.matomo, show: hasPermission("analytics:read")},
      {to: "/admin/trends", label: t("nav.trends"), icon: ICONS.trends, show: hasPermission("analytics:read")},
    ]},
    // v3.0.23: Add-ons — the add-on style pages: the custom calendar
    // events settings page, and IPPanel (moved here from the top-level
    // nav; the /ippanel route and page are unchanged).
    {id: "addons", label: t("nav.groupAddons"), icon: ICONS.addons, routes: ["/admin/calendar-events", "/admin/ippanel", "/admin/jibit", "/admin/files"], items: [
      {to: "/admin/calendar-events", label: t("nav.calendarEvents"), icon: ICONS.calendarEvents, show: true},
      {to: "/admin/ippanel", label: t("nav.ippanel"), icon: ICONS.ippanel, show: canManage && features.ippanel},
      {to: "/admin/jibit", label: t("nav.jibit"), icon: ICONS.jibit, show: hasPermission("jibit:read") && features.jibit},
      // File Manager (Reza, 2026-12-23): place files in any project,
      // incl. the website root (domain verification files).
      {to: "/admin/files", label: t("nav.files"), icon: ICONS.files, show: hasPermission("files:read")},
    ]},
    // Finance (2026-12-15): orders/invoices/transactions/reports.
    {id: "finance", label: t("nav.groupFinance"), icon: ICONS.finance, routes: ["/admin/invoices", "/admin/financial-reports", "/admin/transactions"], items: [
      {to: "/admin/invoices", label: t("nav.invoices"), icon: ICONS.invoices, show: hasPermission("invoices:read")},
      {to: "/admin/financial-reports", label: t("nav.financialReports"), icon: ICONS.reports, show: hasPermission("reports:read")},
      {to: "/admin/transactions", label: t("nav.transactions"), icon: ICONS.transactions, show: hasPermission("finance:read")},
    ]},
    // User management (below Finance): customers, moved out of the
    // Magazine group; route and permission unchanged.
    {id: "userManagement", label: t("nav.groupUserManagement"), icon: ICONS.userManagement, routes: ["/admin/customers"], items: [
      {to: "/admin/customers", label: t("nav.customers"), icon: ICONS.customers, show: hasPermission("customers:read")},
    ]},
    // Support (tickets round, 2026-12-15): tickets + departments,
    // permission-gated (default none; the main admin grants per role).
    {id: "support", label: t("nav.groupSupport"), icon: ICONS.support, routes: ["/admin/tickets", "/admin/departments"], items: [
      {to: "/admin/tickets", label: t("nav.tickets"), icon: ICONS.tickets, show: hasPermission("tickets:read")},
      {to: "/admin/departments", label: t("nav.departments"), icon: ICONS.departments, show: hasPermission("departments:read") || hasPermission("tickets:read")},
    ]},
    // Control Center (Reza, 2026-12-14): server-management pages in
    // their own dropdown directly above Settings.
    {id: "control", label: t("nav.groupControl"), icon: ICONS.control, routes: ["/admin/monitor", "/admin/waf", "/admin/cron", "/admin/ftp", "/admin/ssl", "/admin/firewall", "/admin/network", "/admin/database", "/admin/terminal"], items: [
      {to: "/admin/monitor", label: t("nav.monitor"), icon: ICONS.monitor, show: hasPermission("monitor:read")},
      {to: "/admin/waf", label: t("nav.waf"), icon: ICONS.waf, show: hasPermission("waf:read")},
      {to: "/admin/cron", label: t("nav.cron"), icon: ICONS.cron, show: hasPermission("cron:read")},
      {to: "/admin/ftp", label: t("nav.ftp"), icon: ICONS.ftp, show: hasPermission("ftp:read")},
      {to: "/admin/ssl", label: t("nav.ssl"), icon: ICONS.ssl, show: hasPermission("ssl:read")},
      {to: "/admin/firewall", label: t("nav.firewall"), icon: ICONS.firewall, show: hasPermission("firewall:read")},
      {to: "/admin/network", label: t("nav.network"), icon: ICONS.network, show: hasPermission("network:read")},
      {to: "/admin/database", label: t("nav.database"), icon: ICONS.database, show: hasPermission("database:read")},
      {to: "/admin/terminal", label: t("nav.terminal"), icon: ICONS.terminal, show: hasPermission("terminal:use")},
    ]},
  ];
  const groupActive = (group) => group.routes.includes(pathname) || group.routes.some((r) => pathname.startsWith(`${r}/`));
  const isGroupOpen = (id, active) => (openGroups[id] !== undefined ? openGroups[id] : active);
  // The active page's group stays open when navigating to it (e.g. via
  // a deep link, the bottom nav or global search).
  useEffect(() => {
    const active = GROUPS.find((g) => groupActive(g));
    if (active) setOpenGroups((g) => (g[active.id] ? g : {...g, [active.id]: true}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  const toggleGroup = (id, active) =>
    setOpenGroups((g) => ({...g, [id]: !(g[id] !== undefined ? g[id] : active)}));
  const renderGroup = (id, label, icon, items, active) => {
    const visible = items.filter((i) => i.show);
    if (visible.length === 0) return null;
    const open = isGroupOpen(id, active);
    // Collapsed rail: no room for the sub-menu — clicking a group
    // parent expands the sidebar and opens the group instead of
    // toggling it in place (toggling a hidden menu would look dead).
    // The title tooltip names the group while its label is hidden.
    const handleGroupClick = () => {
      if (sidebarCollapsed) {
        setSidebarCollapsed(false);
        setOpenGroups((g) => ({...g, [id]: true}));
      } else {
        toggleGroup(id, active);
      }
    };
    return (
      <div key={id} className="layout-nav-group">
        <button
          type="button"
          className={`layout-nav-group-btn${open ? " open" : ""}${active ? " active-group" : ""}`}
          aria-expanded={open}
          title={sidebarCollapsed ? label : undefined}
          onClick={handleGroupClick}
        >
          <span className="layout-nav-icon">{icon}</span>
          <span>{label}</span>
          <ChevronDown size={16} className="layout-nav-chevron" />
        </button>
        {open && (
          <div className="layout-nav-submenu">
            {visible.map((item) => (
              <Link key={item.to} href={item.to} className={`layout-nav-link layout-nav-sublink${pathname === item.to ? " active" : ""}`} onClick={() => setSidebarOpen(false)}>
                <span className="layout-nav-icon">{item.icon}</span>
                <span>{item.label}</span>
              </Link>
            ))}
          </div>
        )}
      </div>
    );
  };

  // Telegram-style bottom nav (v3.0.5): a sliding pill highlights the
  // active item. Measured with getBoundingClientRect (direction-safe in
  // RTL — offsetLeft is not), re-measured on navigation, language
  // change and resize; the pill animates with a CSS transition.
  const bottomNavRef = useRef(null);
  const [navPill, setNavPill] = useState({left: 0, width: 0, visible: false});
  useLayoutEffect(() => {
    const measure = () => {
      const nav = bottomNavRef.current;
      if (!nav) return;
      const active = nav.querySelector(".layout-bottomnav-link.active");
      if (!active) { setNavPill((v) => (v.visible ? {...v, visible: false} : v)); return; }
      const navRect = nav.getBoundingClientRect();
      const rect = active.getBoundingClientRect();
      setNavPill({left: rect.left - navRect.left + 6, width: Math.max(0, rect.width - 12), visible: true});
    };
    measure();
    const timer = setTimeout(measure, 300); // after fonts settle
    window.addEventListener("resize", measure);
    return () => { clearTimeout(timer); window.removeEventListener("resize", measure); };
  }, [pathname, lang]);

  return (
    <div className={`layout${sidebarCollapsed ? " layout-collapsed" : ""}`}>
      <aside className={`layout-sidebar ${sidebarOpen ? "open" : ""}`}>
        <button className="layout-sidebar-close" aria-label={t("common.close")} onClick={() => setSidebarOpen(false)}>
          ×
        </button>
        <div className={`layout-brand${brandingReady ? "" : " layout-brand--pending"}`}>
          {/* onError fallback (v3.0.27): if the theme's logo URL fails
              to decode (live check: a 34×34 header image failed in
              light theme only), fall back to the default logo instead
              of a broken image. The guard prevents an error loop if
              the default itself fails. */}
          <img src={resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark)} alt="" onError={(e) => { if (!e.currentTarget.src.endsWith("logo.svg")) e.currentTarget.src = DEFAULT_LOGO_URL; }} />
          <span>{displayName}</span>
        </div>
        <nav>
          {/* Dashboard + Notifications are plain top-level links, no
              group (Reza, 2026-12-14: «نمای کلی» group removed). */}
          <Link href="/admin/dashboard" className={`layout-nav-link${pathname === "/admin/dashboard" ? " active" : ""}`} title={sidebarCollapsed ? t("nav.dashboard") : undefined} onClick={() => setSidebarOpen(false)}>
            <span className="layout-nav-icon">{ICONS.dashboard}</span>
            <span>{t("nav.dashboard")}</span>
          </Link>
          <Link href="/admin/notifications" className={`layout-nav-link${pathname === "/admin/notifications" ? " active" : ""}`} title={sidebarCollapsed ? t("nav.notifications") : undefined} onClick={() => setSidebarOpen(false)}>
            <span className="layout-nav-icon">{ICONS.notifications}</span>
            <span>{t("nav.notifications")}</span>
          </Link>
          {/* Menu restructure: orders in products, magazine legal pages under magazine, invoices+reports in finance, customers in user management below finance, tickets in support. */}
          {GROUPS.map((group) => renderGroup(group.id, group.label, group.icon, group.items, groupActive(group)))}
          {/* Settings is a top-level link, not a group (v3.0.6): it is
              the one configuration area, a different kind of thing from
              every group. IPPanel used to sit next to it; v3.0.23 moved
              it into the Add-ons group. Activity History and About sit
              under Settings (Reza, 2026-12-14). */}
          <Link href="/admin/settings" className={`layout-nav-link${pathname === "/admin/settings" ? " active" : ""}`} title={sidebarCollapsed ? t("nav.settings") : undefined} onClick={() => setSidebarOpen(false)}>
            <span className="layout-nav-icon">{ICONS.settings}</span>
            <span>{t("nav.settings")}</span>
          </Link>
          {canManage && (
            <Link href="/admin/audit-logs" className={`layout-nav-link${pathname === "/admin/audit-logs" ? " active" : ""}`} title={sidebarCollapsed ? t("nav.auditLogs") : undefined} onClick={() => setSidebarOpen(false)}>
              <span className="layout-nav-icon">{ICONS.audit}</span>
              <span>{t("nav.auditLogs")}</span>
            </Link>
          )}
          <Link href="/admin/about" className={`layout-nav-link${pathname === "/admin/about" ? " active" : ""}`} title={sidebarCollapsed ? t("nav.about") : undefined} onClick={() => setSidebarOpen(false)}>
            <span className="layout-nav-icon">{ICONS.about}</span>
            <span>{t("nav.about")}</span>
          </Link>
        </nav>
      </aside>
      <div
        className="layout-main"
        onClick={(e) => {
          // Belt-and-braces for the drawer: any tap on the content area
          // (not on the hamburger that just opened it) closes the drawer,
          // even if some element above the backdrop swallowed the tap.
          if (sidebarOpen && !e.target.closest(".layout-hamburger")) setSidebarOpen(false);
        }}
      >
        <header className="layout-topbar">
          {/* Desktop collapse toggle (v3.0.40): same slot as the mobile
              hamburger, but the opposite breakpoint — visible only
              above 1024px, where the sidebar is docked. The chevron
              points toward the sidebar edge to collapse (right in RTL,
              left in LTR) and toward the content to expand. The mobile
              hamburger below stays the drawer toggle. */}
          <button
            className="layout-collapse-toggle"
            type="button"
            aria-label={sidebarCollapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")}
            title={sidebarCollapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar")}
            aria-expanded={!sidebarCollapsed}
            onClick={() => setSidebarCollapsed((v) => !v)}
          >
            {sidebarCollapsed
              ? (lang === "fa" ? <ChevronsLeft size={18} /> : <ChevronsRight size={18} />)
              : (lang === "fa" ? <ChevronsRight size={18} /> : <ChevronsLeft size={18} />)}
          </button>
          <button className="layout-hamburger" aria-label={t("nav.menu")} onClick={() => setSidebarOpen((v) => !v)}>
            <span /><span /><span />
          </button>
          <div className="layout-search">
            <GlobalSearch />
          </div>
          <div className="layout-topbar-right">
            {DEMO_MODE && <span className="layout-demo-badge">{t("common.demo")}</span>}
            <NotificationsBell />
            {/* v3.0.19: calendar popover sits right after the bell in the
              DOM, so in RTL (fa) it is physically LEFT of the bell as
              the user asked; in LTR (en) the same DOM order puts it
              physically right of the bell — one DOM position cannot be
              physically left in both directions. */}
            <CalendarPopover />
            <ThemeToggle />
            <LanguageMenu />
            <ProfileMenu />
          </div>
        </header>
        <main className="layout-content">
          <div key={pathname} className="page-enter">
            {children}
          </div>
        </main>
      </div>
      <nav className="layout-bottomnav" aria-label={t("nav.menu")} ref={bottomNavRef}>
        {navPill.visible && (
          <span className="layout-bottomnav-indicator" aria-hidden="true" style={{transform: `translateX(${navPill.left}px)`, width: navPill.width}} />
        )}
        {BOTTOM_NAV.filter((item) => !item.permission || hasPermission(item.permission)).map((item) => (
          <Link key={item.to} href={item.to} className={`layout-bottomnav-link${pathname === item.to ? " active" : ""}`}>
            <span className="layout-bottomnav-icon">{item.icon}</span>
            <span className="layout-bottomnav-label">{t(item.labelKey)}</span>
          </Link>
        ))}
      </nav>
      {/* Rendered last in the DOM (after .layout-main) and only while open:
          nothing in the normal flow paints above it, and removing it on
          close leaves no invisible layer that could block taps afterwards.
          z-index 200 sits above the topbar (50) and the page, below the
          sidebar (210) and any modal (900). */}
      {sidebarOpen && (
        <div
          className="layout-backdrop"
          role="button"
          aria-label={t("common.close")}
          tabIndex={0}
          onClick={() => setSidebarOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") setSidebarOpen(false);
          }}
        />
      )}
    </div>
  );
}

export default Layout;
