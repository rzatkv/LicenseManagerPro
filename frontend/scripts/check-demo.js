#!/usr/bin/env node
/**
 * Demo-mock checks — plain node, no dependencies.
 * Loads frontend/src/utils/demoData.js (stripping its ESM import/export
 * syntax), stubs localStorage, and exercises the v2.1 demo flows:
 * pagination shape, audit-log seeding/filtering/appending, and the
 * backward-compatible plain-array responses.
 *
 * Usage: node scripts/check-demo.js   (or: npm run check-demo)
 */
const fs = require("fs");
const path = require("path");

// ---- minimal localStorage stub (demoData persists its DB there) ----
const store = {};
global.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
};

// ---- load demoData.js as a plain script ----
let src = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "demoData.js"), "utf8");
src = src.replace(/^import \{DEMO_MODE\} from "\.\.\/config";.*$/m, "const DEMO_MODE = true;");
// v3.0.5: demoData imports the shared version constant — resolve it from
// version.js (single source of truth) instead of hard-coding it here.
const versionSrc = fs.readFileSync(path.join(__dirname, "..", "src", "version.js"), "utf8");
const versionMatch = versionSrc.match(/APP_VERSION = "([^"]+)"/);
const APP_VERSION_VALUE = versionMatch ? versionMatch[1] : "unknown";
src = src.replace(/^import \{APP_VERSION\} from "\.\.\/version";.*$/m, `const APP_VERSION = ${JSON.stringify(APP_VERSION_VALUE)};`);
src = src.replace(/^export \{DEMO_MODE\};.*$/m, "");
// Trends country/compare round: demoData imports the country/province
// lists — resolve them from locations.js the same way.
let locationsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "locations.js"), "utf8");
locationsSrc = locationsSrc.replace(/^"use client";.*$/m, "")
  .replace(/^export const /gm, "const ")
  .replace(/^export async function /gm, "async function ")
  .replace(/^export function /gm, "function ");
globalThis.__lmpLocations = new Function(
  `${locationsSrc}\nreturn {getCountries, getProvinces};`)();
src = src.replace(/^import \{getCountries, getProvinces\} from "\.\/locations";.*$/m,
  "const {getCountries, getProvinces} = globalThis.__lmpLocations;");
// Magazine round: demoData imports the reading-time/preview helpers —
// stub them here (the real ones live in src/utils/magazine.js).
src = src.replace(/^import \{estimateReadingTime, renderMarkdownPreview\} from "\.\/magazine";.*$/m,
  "const estimateReadingTime = (body, language) => { const words = String(body || '').split(/\\s+/).filter(Boolean).length; return {words, minutes: Math.max(1, Math.ceil(words / (language === 'en' ? 220 : 180)))}; }; const renderMarkdownPreview = (md) => String(md || '');");
// Legal editor round: demoData imports the HTML sanitizer — stub it
// here (the real one lives in src/utils/legal.js).
src = src.replace(/^import \{sanitizeLegalHtml\} from "\.\/legal";.*$/m,
  "const sanitizeLegalHtml = (html) => String(html || '').replace(/<script[\\s\\S]*?<\\/script>/gi, '');");
src = src.replace(/^export const /gm, "const ");
src = src.replace(/^export async function /gm, "async function ");
src = src.replace(/^export function /gm, "function ");
const load = new Function(`${src}\nreturn {mockRequest, resetDemoData};`);
const {mockRequest, resetDemoData} = load();

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

(async () => {
  console.log("Demo mock checks (v3.0 flows):");
  resetDemoData();

  // 1. Seed versions bumped to 3.0.16
  const settings = await mockRequest("GET", "/settings");
  check("seed app_version is 3.0.16", settings.app_version === "3.0.16", JSON.stringify(settings.app_version));
  check("seed latest_version is 3.0.16", settings.latest_version === "3.0.16", JSON.stringify(settings.latest_version));
  check("seed branding settings present", settings.site_name === "License Manager Pro" && settings.logo_url === "./logo.svg", JSON.stringify(settings.site_name));
  // v3.0.20: the per-language names are NOT seeded (mirroring the
  // backend) — the branding endpoint falls back to the custom legacy
  // name, else the per-language defaults.
  check("seed carries no per-language panel names (backend parity)", settings.site_name_fa === undefined && settings.site_name_en === undefined, JSON.stringify({fa: settings.site_name_fa, en: settings.site_name_en}));
  // NOTE: the login-SMS settings checks live at the end of this
  // file — their PUTs append audit rows, and the audit-log seed
  // check above asserts an exact total of 36.
  const seedBranding = await mockRequest("GET", "/auth/branding");
  check("public branding serves both per-language names", seedBranding.site_name_fa === "لایسنس منیجر پرو" && seedBranding.site_name_en === "LicenseManagerPro" && seedBranding.site_name === "License Manager Pro", JSON.stringify(seedBranding));
  // Meta description (Next.js migration, 2026-12-13): served by the
  // public branding endpoint; the factory default on a fresh seed.
  check("public branding serves the default meta description", seedBranding.site_meta_description === "License Manager Pro - product license verification and admin panel", JSON.stringify(seedBranding.site_meta_description));
  let metaTooLong = false;
  try { await mockRequest("PUT", "/settings/site_meta_description", {key: "site_meta_description", value: "x".repeat(161)}); } catch (e) { metaTooLong = e.status === 400; }
  check("demo rejects a meta description over 160 chars", metaTooLong);

  // 1b. v3.0.6: "/api/..." callers must hit the bare-path routes — the
  // router used to compare the raw path, so GET /api/captcha/config
  // 404'd on every login-page load ("Demo API has no route"). The public
  // config must return type/model and never the secret key.
  const pubCaptcha = await mockRequest("GET", "/api/captcha/config");
  check("GET /api/captcha/config routes (bare-path fix) + no secret", pubCaptcha && typeof pubCaptcha.type === "string" && typeof pubCaptcha.model === "string" && !("secret_key" in pubCaptcha), JSON.stringify(pubCaptcha));
  const pubCaptchaBare = await mockRequest("GET", "/captcha/config");
  check("GET /captcha/config (bare) agrees", pubCaptchaBare && pubCaptchaBare.type === pubCaptcha.type && pubCaptchaBare.model === pubCaptcha.model, JSON.stringify(pubCaptchaBare));

  // 2. Seed counts kept: 3 products / 4 role users. License records
  // stay seeded for verification, but there is no license list route.
  const productsAll = await mockRequest("GET", "/products");
  check("seed has 3 products", Array.isArray(productsAll) && productsAll.length === 3, JSON.stringify(productsAll && productsAll.length));
  const usersAll = await mockRequest("GET", "/users");
  check("seed has 4 users", Array.isArray(usersAll) && usersAll.length === 4, JSON.stringify(usersAll && usersAll.length));

  // 3. Pagination: products first page
  const p1 = await mockRequest("GET", "/products?skip=0&limit=2");
  check("products page 1: 2 items, total 3", p1.items && p1.items.length === 2 && p1.total === 3, JSON.stringify(p1));
  // 4. Pagination: products second page
  const p2 = await mockRequest("GET", "/products?skip=2&limit=2");
  check("products page 2: 1 item, total 3", p2.items && p2.items.length === 1 && p2.total === 3, JSON.stringify(p2));
  // 5-7. Deleted routes (2026-12-15): license CRUD, API keys and
  // downloads are gone from the demo mock exactly as from the backend.
  for (const [method, path] of [["GET", "/licenses"], ["POST", "/licenses"], ["GET", "/api-keys"], ["POST", "/api-keys"], ["GET", "/api-keys/check-access"], ["GET", "/downloads"], ["GET", "/downloads/versions"], ["GET", "/dashboard/license-trend"]]) {
    let gone = false;
    try { await mockRequest(method, path, {}); } catch (e) { gone = e.status === 404; }
    check(`${method} ${path} is gone (404)`, gone);
  }
  // 8. Pagination: users
  const u1 = await mockRequest("GET", "/users?skip=0&limit=10");
  check("users page 1: 4 items, total 4", u1.items && u1.items.length === 4 && u1.total === 4, JSON.stringify(u1 && u1.total));

  // 9. Audit logs seeded with the full contract shape: 5 legacy rows +
  // 11 per-channel send rows (v3.0 per-channel logs) + 17 scoped
  // firewall/network/database rows (audit-logs round) + 3 scoped
  // terminal rows (terminal round) + 4 scoped ftp rows (FTP round)
  // + 2 scoped ssl rows (SSL round) + 2 scoped jibit rows
  // (Jibit round) + 4 scoped files rows (File Manager round),
  // 48 total.
  const a1 = await mockRequest("GET", "/audit-logs?skip=0&limit=10");
  const row = a1.items && a1.items[0];
  const shapeOk = row && ["id", "actor_email", "action", "entity", "entity_id", "details", "created_at"].every((f) => f in row);
  const allShapeOk = (a1.items || []).every((r) => ["id", "actor_email", "action", "entity", "entity_id", "details", "created_at"].every((f) => f in r));
  check("audit logs seeded (48 rows: 5 legacy + 11 channel + 32 scoped) with contract fields", a1.items && a1.items.length === 10 && a1.total === 48 && shapeOk && allShapeOk, JSON.stringify(a1 && a1.total));
  // 9b. Channel filter separates the streams (v3.0 per-channel logs).
  const aEmail = await mockRequest("GET", "/audit-logs?channel=email&skip=0&limit=50");
  check("audit logs channel=email returns only email rows", aEmail.items && aEmail.items.length > 0 && aEmail.items.every((r) => (r.action || "").startsWith("notify.email_")), JSON.stringify(aEmail && aEmail.total));
  const aSms = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=50");
  check("audit logs channel=sms returns only sms rows", aSms.items && aSms.items.length > 0 && aSms.items.every((r) => (r.action || "").startsWith("notify.sms_")), JSON.stringify(aSms && aSms.total));
  // 10. Audit logs: entity filter
  const aLic = await mockRequest("GET", "/audit-logs?entity=license&skip=0&limit=10");
  check("audit logs entity=license filters", aLic.items && aLic.items.length > 0 && aLic.items.every((r) => r.entity === "license"), JSON.stringify(aLic && aLic.total));
  // 11. Audit logs: actor filter (1 legacy + 2 scoped firewall rows +
  // 1 scoped terminal row + 1 ftp settings row + 1 ssl settings row +
  // 1 files delete row).
  const aMgr = await mockRequest("GET", "/audit-logs?actor=manager@demo.com&skip=0&limit=10");
  check("audit logs actor filter matches", aMgr.items && aMgr.items.length === 7 && aMgr.items.every((r) => r.actor_email === "manager@demo.com"), JSON.stringify(aMgr && aMgr.total));

  // 12. Mutation appends product.create
  const before = (await mockRequest("GET", "/audit-logs?skip=0&limit=1")).total;
  const createdProduct = await mockRequest("POST", "/products", {name: "AuditTest", billing_cycles: ["monthly"]});
  const afterCreate = await mockRequest("GET", "/audit-logs?skip=0&limit=1");
  check("product create appends audit row", afterCreate.total === before + 1 && afterCreate.items[0].action === "product.create" && afterCreate.items[0].entity_id === createdProduct.id, JSON.stringify(afterCreate.items && afterCreate.items[0]));

  // 13-15. Settings mutation appends setting.update
  await mockRequest("PUT", "/settings/panel_domain", {value: "panel.example.com"});
  const afterSet = await mockRequest("GET", "/audit-logs?skip=0&limit=1");
  check("settings change appends audit row", afterSet.items[0].action === "setting.update" && afterSet.items[0].entity === "setting", JSON.stringify(afterSet.items && afterSet.items[0]));

  // 16. User create + role_change + delete append audit rows — same
  // notify-after-create ordering as licenses (see 13).
  const createdUser = await mockRequest("POST", "/users", {email: "audituser@example.com", password: "password123", role: "viewer"});
  const afterUser = await mockRequest("GET", "/audit-logs?skip=0&limit=5");
  const userRow = (afterUser.items || []).find((r) => r.action === "user.create" && r.entity_id === createdUser.id);
  check("user create appends audit row", !!userRow, JSON.stringify(afterUser.items && afterUser.items[0]));
  await mockRequest("PUT", `/users/${createdUser.id}`, {role: "support"});
  const afterRole = await mockRequest("GET", "/audit-logs?skip=0&limit=1");
  check("user role change appends user.role_change row", afterRole.items[0].action === "user.role_change", JSON.stringify(afterRole.items && afterRole.items[0]));
  await mockRequest("DELETE", `/users/${createdUser.id}`);
  const afterUserDel = await mockRequest("GET", "/audit-logs?skip=0&limit=1");
  check("user delete appends audit row", afterUserDel.items[0].action === "user.delete", JSON.stringify(afterUserDel.items && afterUserDel.items[0]));

  // 16b. Scoped audit streams (audit-logs round): one stream per addon
  // page, with the new filters + summary + permission gating. Runs
  // before test 18 switches the user to viewer.
  const isoDay = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
  const fw = await mockRequest("GET", "/audit-logs?scope=firewall&skip=0&limit=50");
  check("scope=firewall returns only firewall rows (6)", fw.total === 6 && fw.items.every((r) => (r.action || "").startsWith("firewall.")), JSON.stringify(fw && fw.total));
  const nw = await mockRequest("GET", "/audit-logs?scope=network&skip=0&limit=50");
  check("scope=network returns only network rows (5)", nw.total === 5 && nw.items.every((r) => (r.action || "").startsWith("network.")), JSON.stringify(nw && nw.total));
  const dbLogs = await mockRequest("GET", "/audit-logs?scope=database&skip=0&limit=50");
  check("scope=database returns only database rows (6)", dbLogs.total === 6 && dbLogs.items.every((r) => (r.action || "").startsWith("database.")), JSON.stringify(dbLogs && dbLogs.total));
  const fwQ = await mockRequest("GET", "/audit-logs?scope=firewall&q=2222&skip=0&limit=50");
  check("scoped q searches details (port 2222)", fwQ.total === 1 && fwQ.items[0].action === "firewall.rule.update", JSON.stringify(fwQ && fwQ.total));
  const fwAct = await mockRequest("GET", "/audit-logs?scope=firewall&action=firewall.rule.create&skip=0&limit=50");
  check("scoped action filter is exact", fwAct.total === 2 && fwAct.items.every((r) => r.action === "firewall.rule.create"), JSON.stringify(fwAct && fwAct.total));
  const fwFail = await mockRequest("GET", "/audit-logs?scope=firewall&result=failure&skip=0&limit=50");
  check("scoped result=failure returns only failures", fwFail.total === 1 && fwFail.items[0].action === "firewall.defaults.update", JSON.stringify(fwFail && fwFail.total));
  const fwDay = await mockRequest("GET", `/audit-logs?scope=firewall&from_date=${isoDay(2)}&to_date=${isoDay(2)}&skip=0&limit=50`);
  check("scoped from/to date range is day-exact", fwDay.total === 1 && fwDay.items[0].id === 19, JSON.stringify(fwDay && fwDay.total));
  const nwTarget = await mockRequest("GET", "/audit-logs?scope=network&entity_id=eth0&skip=0&limit=50");
  check("scoped entity_id filter matches", nwTarget.total === 2 && nwTarget.items.every((r) => String(r.entity_id).includes("eth0")), JSON.stringify(nwTarget && nwTarget.total));
  // Security (Reza 2026-12-13): the log tab must never render a secret
  // carried in a details payload — field-name redaction to Hidden/پنهان
  // in the summary, the before/after table and the pretty-printed JSON.
  const pageAuditSrc = fs.readFileSync(path.join(__dirname, "..", "src", "components", "PageAuditLogs.js"), "utf8");
  check("log tab redacts secrets from details (password/token/key)", pageAuditSrc.includes("SECRET_FIELD_NAMES") && pageAuditSrc.includes('"password"') && pageAuditSrc.includes('"token"') && pageAuditSrc.includes('t("common.keyHidden")') && pageAuditSrc.includes("redactSecrets"), JSON.stringify(pageAuditSrc.includes("SECRET_FIELD_NAMES")));
  const secretRow = (dbLogs.items || []).find((r) => r.id === 33);
  check("seed carries a secret-bearing row for the redaction path", !!secretRow && secretRow.details && secretRow.details.after && secretRow.details.after.password === "s3cr3t-must-never-render", JSON.stringify(secretRow && secretRow.details));
  const fwSummary = await mockRequest("GET", "/audit-logs/summary?scope=firewall");
  const sumAdmin = (fwSummary.by_admin || []).find((r) => r.actor === "demo@demo.com");
  const sumAction = (fwSummary.by_action || []).find((r) => r.action === "firewall.rule.create");
  const sumDays = (fwSummary.by_day || []).reduce((s, r) => s + r.count, 0);
  check("scoped summary aggregates (total/by_admin/by_action/by_day)", fwSummary.total === 6 && sumAdmin && sumAdmin.count === 3 && sumAction && sumAction.count === 2 && sumDays === 6, JSON.stringify(fwSummary));
  const meAdmin = await mockRequest("GET", "/users/me");
  check("demo admin /users/me carries permissions incl. *", Array.isArray(meAdmin.permissions) && meAdmin.permissions.includes("*"), JSON.stringify(meAdmin && meAdmin.permissions));
  const permCatalog = await mockRequest("GET", "/roles/permissions");
  check("permissions catalog lists the addon view keys + terminal:use", ["firewall:read", "network:read", "database:read", "terminal:use"].every((k) => permCatalog.includes(k)), JSON.stringify(permCatalog && permCatalog.length));
  // Non-privileged role: manager holds no page view key and no
  // audit:delete, so the scoped stream 403s for both read and delete.
  await mockRequest("POST", "/auth/login", {email: "manager@demo.com"});
  let mgrScoped403 = false;
  try { await mockRequest("GET", "/audit-logs?scope=firewall&skip=0&limit=10"); } catch (e) { mgrScoped403 = e.status === 403; }
  check("manager without firewall:read gets 403 on scoped logs", mgrScoped403);
  let mgrDelete403 = false;
  try { await mockRequest("DELETE", "/audit-logs/17?scope=firewall"); } catch (e) { mgrDelete403 = e.status === 403; }
  check("manager without audit:delete gets 403 on scoped delete", mgrDelete403);
  // Back as admin: cross-scope delete 404s, single scoped delete
  // removes only that row, scoped purge removes only that page.
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});
  let crossScope404 = false;
  try { await mockRequest("DELETE", "/audit-logs/28?scope=firewall"); } catch (e) { crossScope404 = e.status === 404; }
  check("scoped delete of another page's row 404s", crossScope404);
  await mockRequest("DELETE", "/audit-logs/17?scope=firewall");
  const fwAfterDel = await mockRequest("GET", "/audit-logs?scope=firewall&skip=0&limit=50");
  const nwAfterDel = await mockRequest("GET", "/audit-logs?scope=network&skip=0&limit=50");
  check("scoped single delete removes only that row", fwAfterDel.total === 5 && nwAfterDel.total === 5, JSON.stringify({fw: fwAfterDel.total, nw: nwAfterDel.total}));
  const purgeRes = await mockRequest("DELETE", "/audit-logs?scope=network");
  const nwAfterPurge = await mockRequest("GET", "/audit-logs?scope=network&skip=0&limit=50");
  const fwAfterPurge = await mockRequest("GET", "/audit-logs?scope=firewall&skip=0&limit=50");
  const dbAfterPurge = await mockRequest("GET", "/audit-logs?scope=database&skip=0&limit=50");
  check("scoped purge clears only that page", purgeRes.deleted === 5 && nwAfterPurge.total === 0 && fwAfterPurge.total === 5 && dbAfterPurge.total === 6, JSON.stringify({deleted: purgeRes.deleted, nw: nwAfterPurge.total, fw: fwAfterPurge.total, db: dbAfterPurge.total}));

  // 17. Backward compat: no skip/limit -> plain array
  const prodPlain = await mockRequest("GET", "/products");
  check("products without pagination still returns a plain array", Array.isArray(prodPlain), typeof prodPlain);

  // 18. Demo login still maps the 4 seeded emails to their roles
  await mockRequest("POST", "/auth/login", {email: "viewer@demo.com"});
  const me = await mockRequest("GET", "/users/me");
  check("demo login maps viewer@demo.com to viewer role", me.email === "viewer@demo.com" && me.role === "viewer", JSON.stringify(me));

  // 19. v2.2: product groups seeded + group filter + delete guard
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});
  const groups = await mockRequest("GET", "/product-groups");
  check("seed has 2 product groups", Array.isArray(groups) && groups.length === 2, JSON.stringify(groups && groups.length));
  const grouped = await mockRequest("GET", "/products?group_id=1");
  check("products group_id=1 returns 2 products", Array.isArray(grouped) && grouped.length === 2, JSON.stringify(grouped && grouped.length));
  const slugged = await mockRequest("GET", "/products?slug=cloudpanel-pro");
  check("products slug lookup returns CloudPanel Pro", Array.isArray(slugged) && slugged.length === 1 && slugged[0].name === "CloudPanel Pro", JSON.stringify(slugged && slugged.length));
  let guardHit = false;
  try { await mockRequest("DELETE", "/product-groups/1"); } catch (e) { guardHit = e.status === 400; }
  check("deleting a group with products is rejected (400)", guardHit);
  const newGroup = await mockRequest("POST", "/product-groups", {name: "Test Group"});
  check("product group create works", newGroup && newGroup.slug === "test-group", JSON.stringify(newGroup && newGroup.slug));
  await mockRequest("DELETE", `/product-groups/${newGroup.id}`);
  check("empty product group deletes", true);

  // 20. Dashboard summary: product/user counts only.
  const summary = await mockRequest("GET", "/dashboard/summary");
  check("dashboard summary has product/user counts only", typeof summary.productsCount === "number" && typeof summary.usersCount === "number" && !("activeLicenses" in summary) && !("apiKeysCount" in summary), JSON.stringify(summary));

  // 21. Notifications seeded (3) + the user create in check 16 appended
  // one more, so 4 total / 3 unread at this point.
  const notes = await mockRequest("GET", "/notifications?limit=10");
  check("notifications seeded + appended (4 total, 3 unread)", notes.total === 4 && notes.unread === 3, JSON.stringify(notes.total));
  const readAll = await mockRequest("POST", "/notifications/read-all", {});
  check("read-all marks all read", readAll.message === "3 notification(s) marked as read", JSON.stringify(readAll.message));

  // 22. v2.2: blacklist blocks validate, CIDR included
  await mockRequest("POST", "/blacklist", {type: "ip", value: "203.0.213.0/24", reason: "demo"});
  const blocked = await mockRequest("POST", "/licenses/validate", {key: "LIC-XXXX-XXXX-XXXX", ip: "203.0.213.99"});
  check("blacklisted CIDR IP fails validation", blocked.valid === false && blocked.detail === "blocked: blacklisted" && blocked.license === null, JSON.stringify(blocked));
  const clean = await mockRequest("POST", "/licenses/validate", {key: "LIC-XXXX-XXXX-XXXX", ip: "198.51.100.7"});
  check("clean IP reaches the license check (unknown key)", clean.valid === false && clean.detail === "License key not found" && clean.license === null && clean.grace === false && Array.isArray(clean.warnings), JSON.stringify(clean));
  const bl = await mockRequest("GET", "/blacklist?type=ip");
  check("blacklist list returns the entry", Array.isArray(bl) && bl.length === 1, JSON.stringify(bl && bl.length));

  // 24. v2.3: update-check (demo is up to date) + staged update shape
  const upd = await mockRequest("GET", "/system/update-check");
  check("update-check reports up to date in demo", upd.update_available === false && upd.current_version === "3.0.16", JSON.stringify(upd));
  const staged = await mockRequest("POST", "/system/update", {});
  check("update returns staged shape", staged.staged === true && staged.next_step === "bash scripts/update.sh", JSON.stringify(staged));

  // 26. v2.3: global search
  const searchProducts = await mockRequest("GET", "/search?q=cloudpanel");
  check("search finds the CloudPanel product", searchProducts.products && searchProducts.products.length === 1 && searchProducts.products[0].title === "CloudPanel Pro", JSON.stringify(searchProducts.products));
  const searchEmpty = await mockRequest("GET", "/search?q=");
  check("empty search returns empty groups", !("licenses" in searchEmpty) && searchEmpty.products.length === 0 && searchEmpty.users.length === 0, JSON.stringify(searchEmpty));
  // 27. v2.3: roles CRUD + delete guards
  const roles = await mockRequest("GET", "/roles");
  check("roles seed has the 4 built-ins", Array.isArray(roles) && roles.length === 4 && roles.every((r) => r.is_builtin), JSON.stringify(roles && roles.length));
  const perms = await mockRequest("GET", "/roles/permissions");
  check("permissions list has no deleted permissions", Array.isArray(perms) && perms.includes("roles:write") && !perms.some((x) => x.startsWith("licenses:") || x.startsWith("api_keys:") || x.startsWith("downloads:")), JSON.stringify(perms));
  let builtinDelBlocked = false;
  try { await mockRequest("DELETE", "/roles/1"); } catch (e) { builtinDelBlocked = e.status === 400; }
  check("built-in role cannot be deleted", builtinDelBlocked);
  const customRole = await mockRequest("POST", "/roles", {name: "Auditor", permissions: ["audit:read", "dashboard:read"]});
  check("custom role created with slug", customRole && customRole.slug === "auditor" && customRole.is_builtin === false, JSON.stringify(customRole && customRole.slug));
  const tempUser = await mockRequest("POST", "/users", {email: "auditor@example.com", password: "password123", role_id: customRole.id});
  check("user created with a custom role_id", tempUser && tempUser.role_id === customRole.id && tempUser.role === "auditor", JSON.stringify(tempUser && tempUser.role));
  let assignedDelBlocked = false;
  try { await mockRequest("DELETE", `/roles/${customRole.id}`); } catch (e) { assignedDelBlocked = e.status === 400; }
  check("role assigned to a user cannot be deleted", assignedDelBlocked);
  await mockRequest("PUT", `/users/${tempUser.id}`, {role: "viewer"});
  await mockRequest("DELETE", `/users/${tempUser.id}`);
  const roleDeleted = await mockRequest("DELETE", `/roles/${customRole.id}`);
  check("role deletes once unassigned", roleDeleted && roleDeleted.message === "Role deleted", JSON.stringify(roleDeleted));

  // 28. v2.3: 2FA demo flow (code 123456)
  const status0 = await mockRequest("GET", "/auth/2fa/status");
  check("2FA starts disabled", status0.enabled === false, JSON.stringify(status0));
  const setup = await mockRequest("POST", "/auth/2fa/setup", {});
  check("2FA setup returns the demo secret", setup.secret === "DEMO2FASECRET" && setup.otpauth_url.includes("DEMO2FASECRET"), JSON.stringify(setup.secret));
  let wrongCodeRejected = false;
  try { await mockRequest("POST", "/auth/2fa/verify", {code: "000000"}); } catch (e) { wrongCodeRejected = e.status === 400; }
  check("wrong 2FA code is rejected", wrongCodeRejected);
  const enabled = await mockRequest("POST", "/auth/2fa/verify", {code: "123456"});
  check("correct demo code enables 2FA with backup codes", Array.isArray(enabled.backup_codes) && enabled.backup_codes.length === 8, JSON.stringify(enabled.backup_codes && enabled.backup_codes.length));
  const status1 = await mockRequest("GET", "/auth/2fa/status");
  check("2FA status reports enabled", status1.enabled === true, JSON.stringify(status1));
  // 28b. v3.0.16: regenerate backup codes (demo code confirms; a
  // backup code must not — the old set is replaced by a fresh set).
  let wrongRegenRejected = false;
  try { await mockRequest("POST", "/auth/2fa/regenerate", {code: "000000"}); } catch (e) { wrongRegenRejected = e.status === 400; }
  check("regenerate with a wrong code is rejected", wrongRegenRejected);
  let backupRegenRejected = false;
  try { await mockRequest("POST", "/auth/2fa/regenerate", {code: enabled.backup_codes[0]}); } catch (e) { backupRegenRejected = e.status === 400; }
  check("regenerate with a backup code is rejected", backupRegenRejected);
  const regen = await mockRequest("POST", "/auth/2fa/regenerate", {code: "123456"});
  check("regenerate returns a fresh set of 8 codes", Array.isArray(regen.backup_codes) && regen.backup_codes.length === 8 && regen.backup_codes.every((c) => !enabled.backup_codes.includes(c)), JSON.stringify(regen.backup_codes));
  let wrongDisableRejected = false;
  try { await mockRequest("POST", "/auth/2fa/disable", {code: "000000"}); } catch (e) { wrongDisableRejected = e.status === 400; }
  check("disable with a wrong code is rejected", wrongDisableRejected);
  const disabled = await mockRequest("POST", "/auth/2fa/disable", {code: "123456"});
  check("disable with the demo code works", disabled && disabled.message.includes("disabled"), JSON.stringify(disabled));

  // 29. v2.3: license-security config
  const sec0 = await mockRequest("GET", "/settings/license-security");
  check("license security defaults to strict", sec0.strictness === "strict" && sec0.enforce_domain_lock === true, JSON.stringify(sec0.strictness));
  const sec1 = await mockRequest("PUT", "/settings/license-security", {strictness: "lenient", missing_lock_behavior: "allow"});
  check("license security accepts a partial update (merge)", sec1.strictness === "lenient" && sec1.missing_lock_behavior === "allow" && sec1.enforce_domain_lock === true, JSON.stringify(sec1));
  let badStrictnessRejected = false;
  try { await mockRequest("PUT", "/settings/license-security", {strictness: "chaos"}); } catch (e) { badStrictnessRejected = e.status === 400; }
  check("invalid strictness is rejected", badStrictnessRejected);
  await mockRequest("PUT", "/settings/license-security", {strictness: "strict", missing_lock_behavior: "deny"});

  // 32. v2.3: per-user preferences + dashboard extras
  const prefsSaved = await mockRequest("PUT", "/users/me/preferences", {key: "theme", value: {preset: "ocean"}});
  check("preferences saved", prefsSaved.preferences && prefsSaved.preferences.theme && prefsSaved.preferences.theme.preset === "ocean", JSON.stringify(prefsSaved.preferences));
  const prefsRead = await mockRequest("GET", "/users/me/preferences");
  check("preferences round-trip", prefsRead.preferences && prefsRead.preferences.theme.preset === "ocean", JSON.stringify(prefsRead.preferences));
  // v3.0.35: per-admin display calendar (calendar_system) — the
  // Settings > General control, the popover and the picker share it.
  const calSeed = await mockRequest("GET", "/users/me/preferences");
  check("calendar_system seeds jalali", calSeed.preferences && calSeed.preferences.calendar_system === "jalali", JSON.stringify(calSeed.preferences));
  const calSaved = await mockRequest("PUT", "/users/me/preferences", {key: "calendar_system", value: "gregorian"});
  check("calendar_system PUT persists gregorian", calSaved.preferences && calSaved.preferences.calendar_system === "gregorian", JSON.stringify(calSaved.preferences));
  const calRead = await mockRequest("GET", "/users/me/preferences");
  check("calendar_system round-trips", calRead.preferences && calRead.preferences.calendar_system === "gregorian", JSON.stringify(calRead.preferences));
  let calBad = false;
  try { await mockRequest("PUT", "/users/me/preferences", {key: "calendar_system", value: "shamsi"}); } catch (e) { calBad = e.status === 400; }
  check("calendar_system PUT rejects an unknown system", calBad);
  await mockRequest("PUT", "/users/me/preferences", {key: "calendar_system", value: "jalali"});
  const whStats = await mockRequest("GET", "/dashboard/webhook-stats");
  // Seeded with 2 deliveries; license creates in earlier checks append
  // more, so assert the running total and the 100% success rate.
  check("webhook stats track all deliveries with 100% success", whStats.total >= 2 && whStats.success === whStats.total && whStats.success_rate === 100 && whStats.by_event["license.created"].total >= 1, JSON.stringify(whStats));

  // 33. v3.0.16: panel news — the mock mirrors the repo-root news.json.
  const news = await mockRequest("GET", "/news");
  check("news returns the 14 seeded items", Array.isArray(news.items) && news.items.length === 14, JSON.stringify(news.items && news.items.length));
  check("news first item is the v3.0.16 release note, both languages", news.items[0].id === "v316-release" && news.items[0].title.en.includes("3.0.16") && news.items[0].title.fa.length > 0 && news.items[0].body.en.length > 0 && news.items[0].body.fa.length > 0, JSON.stringify(news.items[0] && news.items[0].id));

  // 34. v3.0.7: editable notification texts + IPPanel pattern codes.
  const texts0 = await mockRequest("GET", "/settings/notification-texts");
  check("notification texts default to the hardcoded output", texts0.license_created.sms === "%title%: %message%" && texts0.license_created.telegram === "%title%\n%message%" && Object.keys(texts0).length === 8, JSON.stringify(texts0.license_created));
  const texts1 = await mockRequest("PUT", "/settings/notification-texts", {license_created: {sms: "Key %license% for %product% — %title%"}, user_created: {sms: "Account %user_email% — %title%"}});
  check("edited notification text persists", texts1.license_created.sms === "Key %license% for %product% — %title%" && texts1.license_created.telegram === "%title%\n%message%", JSON.stringify(texts1.license_created));
  let badTextRejected = false;
  try { await mockRequest("PUT", "/settings/notification-texts", {no_such_event: {sms: "x"}}); } catch (e) { badTextRejected = e.status === 400; }
  check("notification texts reject an unknown event", badTextRejected);
  // Edited text is actually used: enable SMS for license_created and
  // create a license — the demo audit row must carry the rendered text.
  await mockRequest("PUT", "/settings/notification-channels", {user_created: {email: true, sms: true, telegram: false}});
  const textUser = await mockRequest("POST", "/users", {email: "text@example.com", password: "password123", role: "viewer"});
  const smsRows = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=5");
  const smsRow = (smsRows.items || []).find((r) => r.action === "notify.sms_sent" && r.details && r.details.event === "user_created");
  check("edited SMS text is sent (demo log carries the rendered text)", !!smsRow && smsRow.details.text === `Account ${textUser.email} — User created` && smsRow.details.mode === "webservice", JSON.stringify(smsRow && smsRow.details));
  // Patterns: defaults empty, PUT persists, unknown event rejected.
  const pats0 = await mockRequest("GET", "/settings/notification-patterns");
  check("ippanel patterns default to empty", Object.values(pats0).every((v) => v === "") && Object.keys(pats0).length === 8, JSON.stringify(pats0));
  const pats1 = await mockRequest("PUT", "/settings/notification-patterns", {license_created: "lic-new", user_created: "lic-new"});
  check("pattern code persists", pats1.license_created === "lic-new" && pats1.user_created === "lic-new", JSON.stringify(pats1));
  let badPatternRejected = false;
  try { await mockRequest("PUT", "/settings/notification-patterns", {no_such_event: "x"}); } catch (e) { badPatternRejected = e.status === 400; }
  check("pattern codes reject an unknown event", badPatternRejected);
  // Pattern path: activate IPPanel, create another license — the demo
  // audit row must record mode=pattern with the code + params.
  await mockRequest("PUT", "/settings/sms-config", {active_provider: "ippanel", providers: {ippanel: {api_key: "demo-key", sender: "+9810001234"}}});
  const patUser = await mockRequest("POST", "/users", {email: "pattern@example.com", password: "password123", role: "viewer"});
  const smsRows2 = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=5");
  const patRow = (smsRows2.items || []).find((r) => r.action === "notify.sms_sent" && r.details && r.details.event === "user_created" && r.details.mode === "pattern");
  check("pattern code sends via pattern (demo log records mode + code + params)", !!patRow && patRow.details.pattern_code === "lic-new" && patRow.details.params && patRow.details.params.user_email === patUser.email, JSON.stringify(patRow && patRow.details));
  // Test-send exercises the pattern path for the tested event.
  const patTest = await mockRequest("POST", "/sms/test", {to: "+989121234567", event: "license_created"});
  check("sms test with a pattern event reports mode=pattern", patTest.sent === true && patTest.mode === "pattern" && patTest.event === "license_created", JSON.stringify(patTest));
  const freeTest = await mockRequest("POST", "/sms/test", {to: "+989121234567", event: "license_expired"});
  check("sms test without a pattern reports mode=webservice", freeTest.sent === true && freeTest.mode === "webservice" && freeTest.event === "license_expired", JSON.stringify(freeTest));
  // Email test-send: the test_email template is listed, editable, and
  // the test endpoint is honest in demo — sent:false + not_configured
  // with no SMTP host (the demo seeds none, and no real email is ever
  // sent), sent:true once an SMTP host is saved; a bad address 400s.
  const emailCfg0 = await mockRequest("GET", "/settings/email-config");
  check("email config lists the test_email template (%var% Persian defaults)", emailCfg0.templates && emailCfg0.templates.test_email && emailCfg0.templates.test_email.subject.includes("%site_name%") && emailCfg0.templates.test_email.body.includes("%client%") && emailCfg0.templates.test_email.body.includes("%license%") && emailCfg0.templates.test_email.body.includes("%code%"), JSON.stringify(emailCfg0.templates && emailCfg0.templates.test_email));
  const emailTest0 = await mockRequest("POST", "/settings/email-config/test", {to: "admin@example.com"});
  check("email test without SMTP reports sent:false + not_configured (demo)", emailTest0.sent === false && emailTest0.error === "not_configured" && emailTest0.demo === true, JSON.stringify(emailTest0));
  let emailTestBad = false;
  try { await mockRequest("POST", "/settings/email-config/test", {to: "not-an-email"}); } catch (e) { emailTestBad = e.status === 400; }
  check("email test rejects a bad address", emailTestBad);
  await mockRequest("PUT", "/settings/email-config", {smtp_host: "smtp.demo.local"});
  const emailTest1 = await mockRequest("POST", "/settings/email-config/test", {to: "admin@example.com"});
  check("email test with SMTP configured reports sent:true (demo, mocked)", emailTest1.sent === true && emailTest1.demo === true, JSON.stringify(emailTest1));
  const emailRows = await mockRequest("GET", "/audit-logs?channel=email&skip=0&limit=50");
  const emailTestRow = (emailRows.items || []).find((r) => r.action === "notify.email_sent" && r.details && r.details.event === "email_test");
  check("email test writes a notify.email_sent audit row (event email_test)", !!emailTestRow && emailTestRow.details.to === "admin@example.com", JSON.stringify(emailTestRow && emailTestRow.details));
  const emailCfg1 = await mockRequest("PUT", "/settings/email-config", {templates: {test_email: {subject: "CUSTOM %site_name%", body: "CUSTOM %code%"}}});
  check("test_email template edit persists", emailCfg1.templates.test_email.subject === "CUSTOM %site_name%" && emailCfg1.templates.test_email.body === "CUSTOM %code%", JSON.stringify(emailCfg1.templates.test_email));
  await mockRequest("PUT", "/settings/email-config", {reset_templates: true});

  // 35. v3.0.9: notification template variables — %var% aliases,
  // %client% derivation, unknown placeholders stay literal (demo mock
  // mirrors the backend shared renderer). The pattern code for
  // license_created is cleared first so the sends take the free-text
  // path again.
  await mockRequest("PUT", "/settings/notification-patterns", {license_created: "", user_created: ""});
  await mockRequest("PUT", "/settings/notification-texts", {user_created: {sms: "%client% عزیز: %user_email%"}});
  await mockRequest("POST", "/users", {email: "ali.rezaei@example.com", password: "password123", role: "viewer"});
  const varRows = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=5");
  const varRow = (varRows.items || []).find((r) => r.action === "notify.sms_sent" && r.details && r.details.event === "user_created" && r.details.text === "ali.rezaei عزیز: ali.rezaei@example.com");
  check("SMS %client%/%user_email% render from the user email", !!varRow && varRow.details.mode === "webservice", JSON.stringify(varRow && varRow.details));
  await mockRequest("PUT", "/settings/notification-texts", {user_created: {sms: "Hi {nope} %nope% {{nope}}"}});
  await mockRequest("POST", "/users", {email: "lit@example.com", password: "password123", role: "viewer"});
  const litRows = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=5");
  const litRow = (litRows.items || []).find((r) => r.action === "notify.sms_sent" && r.details && r.details.event === "user_created" && r.details.text === "Hi {nope} %nope% {{nope}}");
  check("unknown placeholders stay literal in all three syntaxes", !!litRow && litRow.details.mode === "webservice", JSON.stringify(litRow && litRow.details));

  // 36. v3.0.15: IPPanel demo mocks — the full /api/ippanel/* surface.
  // Patterns are Edge-shaped (docs/pattern/list-pattern.md): the
  // seeded rows cover all three states, and create/update speak the
  // short write names while reads return pattern_* fields.
  const ipPatterns = await mockRequest("GET", "/ippanel/patterns?page=1&per_page=10");
  check("ippanel patterns seeded (3, one per state)", ipPatterns.items && ipPatterns.items.length === 3 && ipPatterns.total === 3 && ipPatterns.items[0].pattern_code === "lic-new" && ipPatterns.items.map((p) => p.pattern_status).sort().join(",") === "active,inactive,pending", JSON.stringify(ipPatterns && ipPatterns.items.map((p) => [p.pattern_code, p.pattern_status])));
  check("ippanel seeded patterns carry the panel's own Persian status label + object variables", ipPatterns.items.every((p) => p.pattern_status_fa && Array.isArray(p.variable) && p.variable.every((v) => v.name && v.type)), JSON.stringify(ipPatterns.items.map((p) => [p.pattern_code, p.pattern_status_fa])));
  const newPattern = await mockRequest("POST", "/ippanel/patterns", {description: "Demo pattern", message: "Hi %code%", variable: ["code"]});
  check("ippanel pattern create returns an Edge-shaped pending row", newPattern && typeof newPattern.pattern_code === "string" && newPattern.pattern_status === "pending" && newPattern.pattern_message === "Hi %code%" && newPattern.variable[0].name === "code" && newPattern.variable[0].type === "string", JSON.stringify(newPattern && [newPattern.pattern_code, newPattern.pattern_status]));
  const gotPattern = await mockRequest("GET", `/ippanel/patterns/${newPattern.pattern_code}`);
  check("ippanel pattern get by code", gotPattern && gotPattern.pattern_code === newPattern.pattern_code, JSON.stringify(gotPattern && gotPattern.pattern_code));
  const updPattern = await mockRequest("PUT", `/ippanel/patterns/${newPattern.pattern_code}`, {description: "Demo pattern v2"});
  check("ippanel pattern update maps the short name and re-pends", updPattern && updPattern.pattern_description === "Demo pattern v2" && updPattern.pattern_status === "pending", JSON.stringify(updPattern && updPattern.pattern_description));
  const delPattern = await mockRequest("DELETE", `/ippanel/patterns/${newPattern.pattern_code}`);
  check("ippanel pattern delete works", delPattern && delPattern.deleted === true, JSON.stringify(delPattern));
  let pattern404 = false;
  try { await mockRequest("GET", `/ippanel/patterns/${newPattern.pattern_code}`); } catch (e) { pattern404 = e.status === 404; }
  check("deleted ippanel pattern 404s", pattern404);
  // Static source checks for the patterns tab — the rendered badges +
  // popup are covered by the Playwright probe.
  const patternSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Ippanel.js"), "utf8");
  check("patterns table reads the Edge pattern_* fields, not the short names", patternSrc.includes("patternStatusInfo(p, t)") && patternSrc.includes("patternCode(p)") && patternSrc.includes("pattern_status_fa"), "pattern accessors");
  check("patterns status maps active/pending/inactive to Persian labels with badge tones", patternSrc.includes("patternStatusActive") && patternSrc.includes("patternStatusPending") && patternSrc.includes("patternStatusInactive") && patternSrc.includes("badge-success") && patternSrc.includes("badge-danger"), "status mapping");
  check("pattern view popup is a categorized detail view, not a raw JSON dump", patternSrc.includes("PatternDetails") && patternSrc.includes("ippanel-pattern-details") && patternSrc.includes("patternAdminComment") && patternSrc.includes("patternRejectReason") && !/viewing && \(\s*<Modal[^>]*>\s*<ResultBox data=\{viewing\}/.test(patternSrc), "PatternDetails, no ResultBox for viewing");
  check("pattern details shows message variables as chips", patternSrc.includes("patternMessageVars") && patternSrc.includes("ippanel-pattern-chip"), "variable chips");
  const patternCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Ippanel.css"), "utf8");
  check("pattern details styles exist (layout + message + chips + reject)", patternCss.includes(".ippanel-pattern-details") && patternCss.includes(".ippanel-pattern-message") && patternCss.includes(".ippanel-pattern-chip") && patternCss.includes(".ippanel-pattern-reject"), "pattern styles");

  const sent = await mockRequest("POST", "/ippanel/send", {sending_type: "webservice", from_number: "+9810001234", message: "Hello demo", params: {recipients: ["+989121234567"]}});
  check("ippanel webservice send returns outbox ids + bulk", sent && Array.isArray(sent.message_outbox_ids) && sent.message_outbox_ids.length === 1 && typeof sent.bulk_id === "string", JSON.stringify(sent));
  const price = await mockRequest("POST", "/ippanel/send/calculate-price", {number: "+989121234567", message: "Hello"});
  check("ippanel price calculator returns parts + prices", price && price.parts === 1 && price.mci_price === 120 && price.other_price === 150, JSON.stringify(price));
  const outbox = await mockRequest("POST", "/ippanel/reports/outbox", {page: 1, limit: 10});
  check("ippanel outbox lists the sent message first", outbox.items && outbox.items[0].id === sent.message_outbox_ids[0] && outbox.total === 3, JSON.stringify(outbox && outbox.total));
  const byId = await mockRequest("GET", `/ippanel/reports/outbox/by-id?messages_outbox_id=${sent.message_outbox_ids[0]}`);
  check("ippanel outbox by-id returns the message", byId && byId.id === sent.message_outbox_ids[0], JSON.stringify(byId && byId.id));
  const stats = await mockRequest("GET", `/ippanel/reports/bulk-stats?bulk_id=${sent.bulk_id}`);
  check("ippanel bulk stats add up", stats && stats.total === 1 && stats.sent + stats.delivered === 1, JSON.stringify(stats));
  const recips = await mockRequest("GET", `/ippanel/reports/recipients?bulk_id=${sent.bulk_id}&page=1&per_page=10`);
  check("ippanel recipients list the number", recips.items && recips.items.length === 1 && recips.items[0].number === "+989121234567", JSON.stringify(recips.items));
  const cancelled = await mockRequest("POST", "/ippanel/send/cancel", {message_outbox_id: sent.message_outbox_ids[0]});
  check("ippanel cancel marks the message cancelled", cancelled && cancelled.cancelled === true, JSON.stringify(cancelled));
  const inbox = await mockRequest("POST", "/ippanel/inbox", {page: 1, per_page: 10});
  check("ippanel inbox seeded (2)", inbox.items && inbox.items.length === 2 && inbox.total === 2, JSON.stringify(inbox && inbox.total));

  const books = await mockRequest("GET", "/ippanel/phonebooks?page=1&per_page=10");
  check("ippanel phonebooks seeded (2) with counts", books.items && books.items.length === 2 && books.items[0].numbers_count === 3, JSON.stringify(books.items && books.items[0]));
  const newBook = await mockRequest("POST", "/ippanel/phonebooks", {title: "Demo list"});
  check("ippanel phonebook create works", newBook && newBook.title === "Demo list", JSON.stringify(newBook && newBook.id));
  const added = await mockRequest("POST", "/ippanel/phonebooks/numbers/add-list", {list: [{number: "+989129999999", phonebook_id: newBook.id, name: "Demo Contact"}]});
  check("ippanel contact add works", added && added.added === 1, JSON.stringify(added));
  const contacts = await mockRequest("GET", `/ippanel/phonebooks/numbers?phonebook_id=${newBook.id}&page=1&per_page=10`);
  check("ippanel contacts list the new number", contacts.items && contacts.items.length === 1 && contacts.items[0].number === "+989129999999", JSON.stringify(contacts.items));
  const contactId = contacts.items[0].id;
  const updContact = await mockRequest("PUT", `/ippanel/phonebooks/numbers/${contactId}`, {number: "+989129999999", phonebook_id: newBook.id, name: "Demo Contact 2"});
  check("ippanel contact update persists", updContact && updContact.name === "Demo Contact 2", JSON.stringify(updContact && updContact.name));
  const exported = await mockRequest("GET", `/ippanel/phonebooks/${newBook.id}/export`);
  check("ippanel phonebook export lists its contacts", exported.items && exported.items.length === 1, JSON.stringify(exported && exported.total));
  const sample = await mockRequest("GET", `/ippanel/phonebooks/${newBook.id}/import/sample`);
  check("ippanel import sample returns headers", sample && Array.isArray(sample.headers) && sample.headers.includes("number"), JSON.stringify(sample));
  const imported = await mockRequest("POST", `/ippanel/phonebooks/${newBook.id}/import`, {file_names: ["demo.csv"]});
  check("ippanel import adds demo contacts", imported && imported.imported === 2, JSON.stringify(imported));
  const opt = await mockRequest("POST", "/ippanel/phonebooks/options", {type: "city", title: "Karaj"});
  check("ippanel option create works", opt && opt.title === "Karaj", JSON.stringify(opt && opt.id));
  const opts = await mockRequest("GET", "/ippanel/phonebooks/options?type=city&page=1&per_page=10");
  check("ippanel options filter by type", opts.items && opts.items.length === 3 && opts.items.every((o) => o.type === "city"), JSON.stringify(opts && opts.total));
  await mockRequest("POST", "/ippanel/phonebooks/options/delete-list", {listOptions: [opt.id]});
  const optsAfter = await mockRequest("GET", "/ippanel/phonebooks/options?type=city&page=1&per_page=10");
  check("ippanel option delete-list works", optsAfter.total === 2, JSON.stringify(optsAfter && optsAfter.total));
  await mockRequest("POST", "/ippanel/phonebooks/numbers/delete-list", {listNumbers: [contactId]});
  await mockRequest("POST", "/ippanel/phonebooks/delete-list", {listPhonebooks: [newBook.id]});
  const booksAfter = await mockRequest("GET", "/ippanel/phonebooks?page=1&per_page=10");
  check("ippanel phonebook delete-list works", booksAfter.total === 2, JSON.stringify(booksAfter && booksAfter.total));

  const numbers = await mockRequest("GET", "/ippanel/numbers?page=1&per_page=10");
  check("ippanel numbers seeded (2)", numbers.items && numbers.items.length === 2, JSON.stringify(numbers && numbers.total));
  // Numbers rows are Edge-shaped (docs/numbers/list-numbers.md): gets
  // is the only access value; no send, no assigned_to — the old seeds
  // invented both, so the demo looked right while live showed "-".
  check("ippanel seeded numbers are Edge-shaped (gets only, no send/assigned_to)", numbers.items && numbers.items.every((n) => (n.gets === 0 || n.gets === 1) && n.operator_id != null && !("send" in n) && !("assigned_to" in n)), JSON.stringify(numbers.items));
  const assigned = await mockRequest("POST", "/ippanel/numbers/assign", {number: "+9810001234", target_user: "demo", send: true, gets: true});
  check("ippanel number assign works without inventing an assignee", assigned && assigned.assigned === true && !("assigned_to" in assigned), JSON.stringify(assigned));
  const unassigned = await mockRequest("POST", "/ippanel/numbers/unassign", {number: "+9810001234"});
  check("ippanel number unassign works", unassigned && unassigned.unassigned === true, JSON.stringify(unassigned));
  const numbersAfter = await mockRequest("GET", "/ippanel/numbers?page=1&per_page=10");
  check("ippanel numbers stay Edge-shaped after assign (no send/assigned_to stored)", numbersAfter.items && numbersAfter.items.every((n) => !("send" in n) && !("assigned_to" in n)) && numbersAfter.items[0].gets === 1, JSON.stringify(numbersAfter.items));

  const exists = await mockRequest("POST", "/ippanel/users/check-exist", {user_name: "demo"});
  check("ippanel check-exist finds the demo user", exists && exists.exists === true, JSON.stringify(exists));
  const notExists = await mockRequest("POST", "/ippanel/users/check-exist", {user_name: "nobody"});
  check("ippanel check-exist reports a free name", notExists && notExists.exists === false, JSON.stringify(notExists));
  const shown = await mockRequest("GET", "/ippanel/users/show?user_id=1");
  check("ippanel show user returns the demo user", shown && shown.user_name === "demo", JSON.stringify(shown && shown.user_name));
  const tree = await mockRequest("GET", "/ippanel/users/parents-tree?user_id=1");
  check("ippanel parents tree returns the root parent", tree && Array.isArray(tree.parents) && tree.parents[0].user_name === "root", JSON.stringify(tree));
  const docs = await mockRequest("GET", "/ippanel/users/documents");
  check("ippanel documents seeded (3)", Array.isArray(docs) && docs.length === 3, JSON.stringify(docs && docs.length));
  // Documents rows are Edge-shaped document types
  // (docs/user/documents/list-document.md): user_document null = not
  // submitted; an object = submitted with status + files. No
  // top-level status — the old seeds invented one.
  check("ippanel seeded documents are Edge-shaped (user_document, no status)", Array.isArray(docs) && docs.every((d) => "user_document" in d && !("status" in d)) && docs[0].user_document === null && docs[1].user_document && docs[1].user_document.status === "approved" && Array.isArray(docs[1].user_document.files) && docs[1].user_document.files[0].address && docs[2].user_document && docs[2].user_document.status === "pending", JSON.stringify(docs.map((d) => [d.id, d.user_document && d.user_document.status])));
  const uploadedDoc = await mockRequest("POST", "/ippanel/users/documents/upload", {document_id: 1, file_names: ["id.png"]});
  check("ippanel document upload marks the type submitted (pending)", uploadedDoc && uploadedDoc.uploaded === true, JSON.stringify(uploadedDoc));
  const docsAfterUpload = await mockRequest("GET", "/ippanel/users/documents");
  check("ippanel uploaded document shows pending in the list", Array.isArray(docsAfterUpload) && docsAfterUpload.find((d) => d.id === 1) && docsAfterUpload.find((d) => d.id === 1).user_document && docsAfterUpload.find((d) => d.id === 1).user_document.status === "pending", JSON.stringify(docsAfterUpload.find((d) => d.id === 1)));
  const removedDoc = await mockRequest("POST", "/ippanel/users/documents/remove", {document_id: 1});
  check("ippanel document remove clears the submitted file, not the type", removedDoc && removedDoc.removed === true, JSON.stringify(removedDoc));
  const docsAfterRemove = await mockRequest("GET", "/ippanel/users/documents");
  check("ippanel removed document stays listed with user_document null", Array.isArray(docsAfterRemove) && docsAfterRemove.length === 3 && docsAfterRemove.find((d) => d.id === 1) && docsAfterRemove.find((d) => d.id === 1).user_document === null, JSON.stringify(docsAfterRemove.length));
  const newUser = await mockRequest("POST", "/ippanel/users", {user_name: "demo2", password: "secret123", national_code: "0012345678", mobile_number: "+989120000000", birth_date: "1990-01-01", acl_id: 1});
  check("ippanel user create works", newUser && newUser.user_name === "demo2" && !("password" in newUser), JSON.stringify(newUser && newUser.id));
  const updUser = await mockRequest("PUT", "/ippanel/users", {user_id: newUser.id, company: "Demo Co 2"});
  check("ippanel user update persists", updUser && updUser.company === "Demo Co 2", JSON.stringify(updUser && updUser.company));

  const pkgs = await mockRequest("GET", "/ippanel/packages?page=1&per_page=10");
  check("ippanel packages seeded (2)", pkgs.items && pkgs.items.length === 2 && pkgs.items[0].name === "Starter", JSON.stringify(pkgs && pkgs.total));

  const ticket = await mockRequest("POST", "/ippanel/tickets", {subject: "Demo ticket", category_id: 103, description: "Demo issue"});
  check("ippanel ticket create works with a sub-category id", ticket && ticket.status === "open" && ticket.category && ticket.category.id === 103 && ticket.category.name === "ارسال به بلک لیست", JSON.stringify(ticket && ticket.category));
  check("ippanel ticket create returns an Edge-shaped waiting state", ticket && ticket.state && ticket.state.id === 2, JSON.stringify(ticket && ticket.state));
  const tickets = await mockRequest("GET", "/ippanel/tickets?page=1&per_page=10");
  check("ippanel tickets list the new ticket first", tickets.items && tickets.items[0].id === ticket.id && tickets.total === 4, JSON.stringify(tickets && tickets.total));
  const shownTicket = await mockRequest("GET", `/ippanel/tickets/show?ticket_id=${ticket.id}`);
  check("ippanel ticket show works", shownTicket && shownTicket.subject === "Demo ticket", JSON.stringify(shownTicket && shownTicket.id));
  let emptySubjectFailed = false;
  try {
    await mockRequest("POST", "/ippanel/tickets", {category_id: 103, description: "No subject"});
  } catch (e) {
    emptySubjectFailed = e && e.status === 400;
  }
  check("ippanel ticket create without subject fails 400", emptySubjectFailed);
  const replied = await mockRequest("POST", "/ippanel/tickets/interaction", {ticket_id: ticket.id, description: "We are on it."});
  check("ippanel ticket reply appends an interaction", replied && replied.interactions.length === 1 && replied.status === "answered", JSON.stringify(replied && replied.interactions));
  // Ticket details popup data (2026-12-12): the restyled details modal
  // needs the Edge show shape — state object, sub-category, updated_at
  // and the ticket owner — plus own-vs-support author data on
  // interactions (agent_id === user_id means the owner's own reply).
  const firstSeeded = tickets.items.find((tk) => tk.id === 1);
  check("ippanel seeded ticket carries state object + sub-category + updated_at + owner", firstSeeded && firstSeeded.state && firstSeeded.state.id === 3 && firstSeeded.sub_category && firstSeeded.sub_category.id === 105 && firstSeeded.updated_at && firstSeeded.user && firstSeeded.user.uname === "rzatkv", JSON.stringify(firstSeeded && {state: firstSeeded.state, sub: firstSeeded.sub_category, user: firstSeeded.user}));
  check("ippanel seeded support interaction carries agent fields", firstSeeded && firstSeeded.interactions.length === 2 && firstSeeded.interactions[0].agent_id !== firstSeeded.user_id && (firstSeeded.interactions[0].agent_username || firstSeeded.interactions[0].username), JSON.stringify(firstSeeded && firstSeeded.interactions[0]));
  // Interaction timestamps (2026-12-12): live rows show no time — the
  // docs example carries `created_at` but live rows evidently do not.
  // interactionTime reads `created_at` first, then Edge's unix-seconds
  // `time` (the inbox/outbox-report convention, same conversion as
  // patternCreatedAt), and renders through formatDateTimeInSystem, so
  // both shapes show Shamsi times. The second seeded reply pins the
  // `time`-only shape: no created_at, unix seconds only.
  check("ippanel seeded second reply carries a time-only timestamp (unix seconds, no created_at)", firstSeeded && firstSeeded.interactions[1] && firstSeeded.interactions[1].time && !firstSeeded.interactions[1].created_at && Number.isFinite(Number(firstSeeded.interactions[1].time)), JSON.stringify(firstSeeded && firstSeeded.interactions[1]));
  const shownSeeded = await mockRequest("GET", "/ippanel/tickets/show?ticket_id=1");
  check("ippanel ticket show returns state + sub-category + owner", shownSeeded && shownSeeded.state && shownSeeded.state.name === "replied" && shownSeeded.sub_category && shownSeeded.sub_category.title === "ارسال دکل LBS" && shownSeeded.user && shownSeeded.user.uname === "rzatkv", JSON.stringify(shownSeeded && shownSeeded.sub_category));
  check("ippanel ticket reply is the owner's own message (agent_id === user_id)", replied && replied.interactions.length === 1 && replied.interactions[0].agent_id === replied.user_id && replied.interactions[0].agent_username === "rzatkv" && replied.updated_at, JSON.stringify(replied && replied.interactions[0]));
  // Static source checks for the restyled details modal — the rendered
  // layout itself is covered by the Playwright probe.
  const ticketDetailsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Ippanel.js"), "utf8");
  check("ticket details modal uses the IPPanel two-column layout", ticketDetailsSrc.includes("ippanel-ticket-details") && ticketDetailsSrc.includes("ippanel-ticket-side") && ticketDetailsSrc.includes("ippanel-chat-bubble") && ticketDetailsSrc.includes("ippanel-replybar"), "details/side/chat/replybar classes");
  check("ticket details modal distinguishes own vs support replies", ticketDetailsSrc.includes("isOwnInteraction") && ticketDetailsSrc.includes("agent_id"), "isOwnInteraction");
  check("ticket details modal has the reply bar (placeholder + paperclip + send)", ticketDetailsSrc.includes("ippanel.replyPlaceholder") && ticketDetailsSrc.includes("Paperclip") && ticketDetailsSrc.includes("ippanel.send"), "reply bar");
  check("ticket details modal shows sub-category only when known", ticketDetailsSrc.includes("ticketSubCategoryName(viewing, categories)"), "sub-category lookup");
  // Ticket status mapping (2026-12-12): Edge state_ids 1-5 (docs/ticket/
  // list-ticket.md) render as Persian labels with badge tones in the
  // list AND the details popup — the old ticketStateName showed the raw
  // English name. The seeded rows cover ids 2 and 3; id 3's name is the
  // docs-verified "replied", not "answered". Live 2026-12-12: Edge also
  // returned the undocumented state name "forward_for_more_review" with
  // no documented state_id (IPPanel's own page renders it as «ارجاع به
  // واحد مربوطه») — the id-5 branch maps that name explicitly, and the
  // seeded ticket id 3 pins the name-only shape.
  check("tickets table + details use ticketStatusInfo with Persian labels for all five Edge states", ticketDetailsSrc.includes("ticketStatusInfo(tk, t)") && ticketDetailsSrc.includes("ticketStatusInfo(viewing, t)") && ticketDetailsSrc.includes("ticketStatusWaitingResponse") && ticketDetailsSrc.includes("ticketStatusWaitingSupport") && ticketDetailsSrc.includes("ticketStatusAnswered") && ticketDetailsSrc.includes("ticketStatusClosed") && ticketDetailsSrc.includes("ticketStatusForwarded") && ticketDetailsSrc.includes("forward_for_more_review") && !ticketDetailsSrc.includes("ticketStateName"), "ticket status mapping");
  // Interaction timestamps (2026-12-12): live rows show no time — the
  // docs example carries `created_at` but live rows evidently do not.
  // interactionTime reads `created_at` first, then Edge's unix-seconds
  // `time` (the inbox/outbox-report convention, same conversion as
  // patternCreatedAt), and renders through formatDateTimeInSystem, so
  // both shapes show Shamsi times.
  check("ticket conversation renders times via interactionTime (created_at, then unix-seconds time)", ticketDetailsSrc.includes("interactionTime(it)") && ticketDetailsSrc.includes("it.created_at") && ticketDetailsSrc.includes("Number(it.time) * 1000") && ticketDetailsSrc.includes("formatDateTimeInSystem(ts, calendarSystem, lang)"), "interactionTime");
  check("ippanel seeded tickets carry Edge-shaped state objects (id 3 is 'replied')", firstSeeded && firstSeeded.state && firstSeeded.state.id === 3 && firstSeeded.state.name === "replied" && tickets.items.find((tk) => tk.id === 2) && tickets.items.find((tk) => tk.id === 2).state && tickets.items.find((tk) => tk.id === 2).state.id === 2, JSON.stringify(tickets.items.map((tk) => [tk.id, tk.state])));
  const forwardedSeeded = tickets.items.find((tk) => tk.id === 3);
  check("ippanel seeded forwarded ticket carries the live forward_for_more_review state name with no id", forwardedSeeded && forwardedSeeded.state && forwardedSeeded.state.name === "forward_for_more_review" && forwardedSeeded.state.id == null && forwardedSeeded.state_id == null, JSON.stringify(forwardedSeeded && forwardedSeeded.state));
  const shownForwarded = await mockRequest("GET", "/ippanel/tickets/show?ticket_id=3");
  check("ippanel ticket show returns the forward_for_more_review state for the forwarded seed", shownForwarded && shownForwarded.state && shownForwarded.state.name === "forward_for_more_review", JSON.stringify(shownForwarded && shownForwarded.state));
  const ticketDetailsCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Ippanel.css"), "utf8");
  check("ticket details styles exist (layout + own bubbles + reply bar)", ticketDetailsCss.includes(".ippanel-ticket-details") && ticketDetailsCss.includes(".ippanel-chat-bubble.own") && ticketDetailsCss.includes(".ippanel-replybar"), "details styles");
  // Reply-bar paperclip (2026-12-12): the icon was invisible because
  // `.btn-ghost` (same specificity, later in the bundle) overrode the
  // attach button's `padding: 0` with `10px 18px`, squeezing the SVG
  // to 0px wide. The fix beats .btn-ghost on specificity
  // (`.ippanel-replybar button.ippanel-replybar-attach`), keeps the
  // 36px circle, and pins the icon at 18px with flex 0 0 auto + an
  // explicit var(--text) color in both themes.
  check("reply-bar attach button beats .btn-ghost on specificity (paperclip keeps its 36px circle)", ticketDetailsCss.includes(".ippanel-replybar button.ippanel-replybar-attach") && ticketDetailsCss.includes(".ippanel-replybar button.ippanel-replybar-attach svg") && ticketDetailsCss.includes("flex: 0 0 auto; width: 18px; height: 18px; color: var(--text)"), "attach button CSS");
  // Documents + sender numbers (2026-12-12): Edge-shaped rows render
  // real Persian statuses — documents derive theirs from
  // user_document, numbers from gets (send/assignee stay "unknown"
  // because Edge's list endpoint returns neither). The document
  // popup shows the submitted image, viewport-constrained, with the
  // download link under the image.
  check("documents table + popup use documentStatusInfo with Persian labels", ticketDetailsSrc.includes("documentStatusInfo(d, t)") && ticketDetailsSrc.includes("documentStatusInfo(viewing, t)") && ticketDetailsSrc.includes("documentStatusNotSubmitted") && ticketDetailsSrc.includes("documentStatusApproved") && ticketDetailsSrc.includes("documentStatusPending") && ticketDetailsSrc.includes("documentStatusRejected") && ticketDetailsSrc.includes("user_document"), "document status mapping");
  check("documents popup shows the image with a download link under it", ticketDetailsSrc.includes("ippanel-doc-image") && ticketDetailsSrc.includes("documentFileUrls(viewing)") && ticketDetailsSrc.includes("isImageUrl") && ticketDetailsSrc.includes("ippanel.download") && ticketDetailsSrc.includes("ippanel.viewDocument"), "document popup image + download");
  check("document image is viewport-constrained in CSS (max-height 60vh)", ticketDetailsCss.includes(".ippanel-doc-image img") && ticketDetailsCss.includes("max-height: min(60vh, 560px)") && ticketDetailsCss.includes("max-width: 100%"), "doc image CSS");
  check("numbers table uses numberAccessInfo with Persian labels (no raw n.send/n.assigned_to)", ticketDetailsSrc.includes("numberAccessInfo(n.send") && ticketDetailsSrc.includes("numberAccessInfo(n.gets") && ticketDetailsSrc.includes("numberAccessActive") && ticketDetailsSrc.includes("numberAccessInactive") && ticketDetailsSrc.includes("numberAccessUnknown") && !ticketDetailsSrc.includes("n.assigned_to ||") && !ticketDetailsSrc.includes('n.send ? "✓"'), "number access mapping");
  check("demo mock never invents assigned_to on numbers", !fs.readFileSync(path.join(__dirname, "..", "src", "utils", "demoData.js"), "utf8").includes("assigned_to"), "no assigned_to in demo mock");
  const categories = await mockRequest("GET", "/ippanel/tickets/categories");
  const ticketTree = Array.isArray(categories) ? categories : categories.categories;
  const faqCategories = (categories && Array.isArray(categories.faq_categories)) ? categories.faq_categories : [];
  const categoryNames = Array.isArray(ticketTree) ? ticketTree.flatMap((c) => [c.name, ...((c.sub_categories || []).map((s) => s.name))]) : [];
  check("ippanel ticket categories are two-level with Reza's 7 subjects as sub-categories and carry FAQ categories", Array.isArray(ticketTree) && ticketTree.length === 7 && ["ارسال به بلک لیست", "ارسال دکل LBS", "مالی", "ویرایش اطلاعات", "مشکلات سامانه", "فنی", "عدم ارسال"].every((n) => categoryNames.includes(n)) && ticketTree.find((c) => c.name === "مالی") && ticketTree.find((c) => c.name === "مشکل در ارسال").sub_categories.length === 2 && faqCategories.length === 3, JSON.stringify(categories));

  // v3.0.15: sms-config is IPPanel-only now.
  const smsCfg = await mockRequest("GET", "/settings/sms-config");
  check("sms-config is ippanel-only with the demo key configured", smsCfg && Object.keys(smsCfg.providers).length === 1 && smsCfg.providers.ippanel.configured === true && smsCfg.providers.ippanel.sender === "+9810001234", JSON.stringify(smsCfg));
  let removedProviderRejected = false;
  try { await mockRequest("PUT", "/settings/sms-config", {providers: {kavenegar: {api_key: "x"}}}); } catch (e) { removedProviderRejected = e.status === 400; }
  check("sms-config rejects a removed provider", removedProviderRejected);

  // v3.0.16: change / forgot / reset password + brute-force settings.
  let wrongCurrentRejected = false;
  try { await mockRequest("POST", "/auth/change-password", {current_password: "not-the-password", new_password: "newpass1234"}); } catch (e) { wrongCurrentRejected = e.status === 401; }
  check("change-password with a wrong current password is rejected", wrongCurrentRejected);
  let shortNewRejected = false;
  try { await mockRequest("POST", "/auth/change-password", {current_password: "demo1234", new_password: "short"}); } catch (e) { shortNewRejected = e.status === 400; }
  check("change-password with a short new password is rejected", shortNewRejected);
  const changed = await mockRequest("POST", "/auth/change-password", {current_password: "demo1234", new_password: "changed1234"});
  check("change-password succeeds", changed && changed.message === "Password changed", JSON.stringify(changed));
  let oldPwRejected = false;
  try { await mockRequest("POST", "/auth/login", {email: "demo@demo.com", password: "demo1234"}); } catch (e) { oldPwRejected = e.status === 401; }
  check("login with the old password fails after a change", oldPwRejected);
  const loginNew = await mockRequest("POST", "/auth/login", {email: "demo@demo.com", password: "changed1234"});
  check("login with the new password works after a change", loginNew && !!loginNew.access_token, JSON.stringify(loginNew && !!loginNew.access_token));
  const forgotUnknown = await mockRequest("POST", "/auth/forgot-password", {email: "nobody@example.com"});
  check("forgot-password for an unknown email answers 200 with no token", forgotUnknown && !forgotUnknown.demo_token, JSON.stringify(forgotUnknown));
  const forgot = await mockRequest("POST", "/auth/forgot-password", {email: "demo@demo.com"});
  check("forgot-password returns the demo token", forgot && forgot.demo_token === "DEMO-RESET-TOKEN", JSON.stringify(forgot && forgot.demo_token));
  let badTokenRejected = false;
  try { await mockRequest("POST", "/auth/reset-password", {token: "bogus", new_password: "reset12345"}); } catch (e) { badTokenRejected = e.status === 400; }
  check("reset-password with a bad token is rejected", badTokenRejected);
  const reset = await mockRequest("POST", "/auth/reset-password", {token: "DEMO-RESET-TOKEN", new_password: "reset12345"});
  check("reset-password with the demo token works", reset && reset.message === "Password reset", JSON.stringify(reset));
  let reuseRejected = false;
  try { await mockRequest("POST", "/auth/reset-password", {token: "DEMO-RESET-TOKEN", new_password: "reset12345"}); } catch (e) { reuseRejected = e.status === 400; }
  check("reset token is single-use", reuseRejected);
  const loginReset = await mockRequest("POST", "/auth/login", {email: "demo@demo.com", password: "reset12345"});
  check("login with the reset password works", loginReset && !!loginReset.access_token, JSON.stringify(loginReset && !!loginReset.access_token));
  const bf0 = await mockRequest("GET", "/settings");
  check("brute-force defaults are 5 attempts / 15 minutes", bf0.bruteforce_max_attempts === "5" && bf0.bruteforce_ban_minutes === "15", JSON.stringify([bf0.bruteforce_max_attempts, bf0.bruteforce_ban_minutes]));
  let badAttemptsRejected = false;
  try { await mockRequest("PUT", "/settings/bruteforce_max_attempts", {key: "bruteforce_max_attempts", value: "0"}); } catch (e) { badAttemptsRejected = e.status === 400; }
  check("bruteforce_max_attempts outside 1-100 is rejected", badAttemptsRejected);
  const bf1 = await mockRequest("PUT", "/settings/bruteforce_ban_minutes", {key: "bruteforce_ban_minutes", value: "30"});
  check("bruteforce_ban_minutes saves", bf1 && bf1.value === "30", JSON.stringify(bf1));
  // v3.0.19: widget list caps are admin settings (Settings -> Widget
  // settings) — news 2 items, lists 5 rows by default; the Dashboard
  // reads them on mount and caps the lists by measured row height.
  // The live behaviour (set 3/4, reload, measure) is covered by
  // verify-v319.cjs; these checks pin the API contract here.
  const wg0 = await mockRequest("GET", "/settings");
  check("widget list-cap defaults are 2 news items / 5 rows", wg0.widget_news_visible === "2" && wg0.widget_list_rows === "5", JSON.stringify([wg0.widget_news_visible, wg0.widget_list_rows]));
  let badNewsRejected = false;
  try { await mockRequest("PUT", "/settings/widget_news_visible", {key: "widget_news_visible", value: "0"}); } catch (e) { badNewsRejected = e.status === 400; }
  check("widget_news_visible outside 1-10 is rejected", badNewsRejected);
  let badRowsRejected = false;
  try { await mockRequest("PUT", "/settings/widget_list_rows", {key: "widget_list_rows", value: "21"}); } catch (e) { badRowsRejected = e.status === 400; }
  check("widget_list_rows outside 1-20 is rejected", badRowsRejected);
  const wg1 = await mockRequest("PUT", "/settings/widget_news_visible", {key: "widget_news_visible", value: "3"});
  const wg2 = await mockRequest("PUT", "/settings/widget_list_rows", {key: "widget_list_rows", value: "4"});
  check("widget list caps save (3 news / 4 rows)", wg1 && wg1.value === "3" && wg2 && wg2.value === "4", JSON.stringify([wg1 && wg1.value, wg2 && wg2.value]));
  await mockRequest("PUT", "/settings/widget_news_visible", {key: "widget_news_visible", value: "2"});
  await mockRequest("PUT", "/settings/widget_list_rows", {key: "widget_list_rows", value: "5"});
  const wg3 = await mockRequest("GET", "/settings");
  check("widget list caps restore to the defaults", wg3.widget_news_visible === "2" && wg3.widget_list_rows === "5", JSON.stringify([wg3.widget_news_visible, wg3.widget_list_rows]));
  // v3.0.16: OAuth secret fields show dots only when a secret is stored.
  const oa0 = await mockRequest("GET", "/settings");
  check("oauth secret flags are false with nothing stored", oa0.google_client_secret_configured === false && oa0.github_client_secret_configured === false, JSON.stringify([oa0.google_client_secret_configured, oa0.github_client_secret_configured]));
  check("oauth raw secrets are never in GET /settings", !("google_client_secret" in oa0) && !("github_client_secret" in oa0));
  await mockRequest("PUT", "/settings/google_client_secret", {key: "google_client_secret", value: "demo-google-secret"});
  await mockRequest("PUT", "/settings/github_client_secret", {key: "github_client_secret", value: "demo-github-secret"});
  const oa1 = await mockRequest("GET", "/settings");
  check("oauth secret flags are true after a secret is saved", oa1.google_client_secret_configured === true && oa1.github_client_secret_configured === true, JSON.stringify([oa1.google_client_secret_configured, oa1.github_client_secret_configured]));
  check("saved oauth secrets are not returned by GET /settings", !JSON.stringify(oa1).includes("demo-google-secret") && !JSON.stringify(oa1).includes("demo-github-secret"));
  let oaGet404 = false;
  try { await mockRequest("GET", "/settings/google_client_secret"); } catch (e) { oaGet404 = e.status === 404; }
  check("single-key GET of an oauth secret 404s", oaGet404);
  const banned = await mockRequest("GET", "/system/banned-ips");
  check("banned-ips list is empty in the demo", banned && Array.isArray(banned.banned) && banned.banned.length === 0, JSON.stringify(banned));
  let unban404 = false;
  try { await mockRequest("DELETE", "/system/banned-ips/1.2.3.4"); } catch (e) { unban404 = e.status === 404; }
  check("unban of a non-banned IP 404s", unban404);


  // v3.0.17: forgot password is a popup, not an inline form.
  // Static source checks — the modal behaviour itself is covered
  // by the Playwright script (verify-v317.cjs), which drives the
  // real demo build.
  const loginSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Login.js"), "utf8");
  check("Login renders the forgot form in the shared Modal", loginSrc.includes('from "../components/Modal"') && loginSrc.includes("<Modal open={showForgot}"));
  check("Login has no inline forgot-password block", !loginSrc.includes("{showForgot &&"));
  check("forgot popup closes and resets its form", loginSrc.includes("closeForgotModal") && loginSrc.includes("onClose={closeForgotModal}"));
  // Next.js migration (2026-12-13): routes live in src/app/ now —
  // the calendar-events route file re-exports the page component.
  const appSrc = fs.readFileSync(path.join(__dirname, "..", "src", "app", "admin", "(protected)", "calendar-events", "page.js"), "utf8");
  const loginCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Login.css"), "utf8");
  check("forgot popup has its own form styles", loginCss.includes(".forgot-modal-body"));
  // v3.0.17 (follow-up #5): the social buttons live in their own panel
  // beside the login form on wide screens — not stacked inside the form.
  check("social buttons live in a .social-panel sibling of the form", loginSrc.includes('<div className="social-panel glass-card login-anim">') && !loginSrc.includes("social-login"));
  check("social panel is a glass card beside the form on wide screens", loginCss.includes(".social-panel") && loginCss.includes("width: 250px") && loginCss.includes("@media (min-width: 1200px)") && loginCss.includes("max-width: 1180px"));
  check("social panel stacks below the form on phones", loginCss.includes(".social-panel { width: 340px;"));

  // v3.0.17 (follow-up #6): Connected accounts sits directly below
  // 2FA on the Profile page, before Change password.
  const profileSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Profile.js"), "utf8");
  const profileCol1 = profileSrc.indexOf('<div className="profile-col">');
  const profileCol2 = profileSrc.indexOf('<div className="profile-col">', profileCol1 + 1);
  const profileAt = profileSrc.indexOf('aria-label={t("profile.title")}');
  const twoFaAt = profileSrc.indexOf('aria-label={t("profile.twoFactor")}');
  const connectedAt = profileSrc.indexOf('aria-label={t("profile.connectedAccounts")}');
  const changePwAt = profileSrc.indexOf('aria-label={t("profile.changePassword")}');
  check("Profile has two independent column stacks", profileCol1 > 0 && profileCol2 > profileCol1);
  check("Profile column 1 holds profile + change password", profileAt > profileCol1 && changePwAt > profileAt && changePwAt < profileCol2);
  check("Profile column 2 holds 2FA over connected accounts", twoFaAt > profileCol2 && connectedAt > twoFaAt);
  const profileCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Profile.css"), "utf8");
  check("Profile cards use the tighter 16px gap", profileCss.includes("gap: 16px"));

  // v3.0.19: the two columns are INDEPENDENT stacks (the first attempt
  // used grid-template-areas, but grid rows share their height across
  // columns — Connected started only after the TALL Profile card ended,
  // a ~500px gap below 2FA instead of 16px). Each column is its own
  // flex column with a 16px gap; on phones the wrappers vanish
  // (display: contents) and the cards take explicit orders so the
  // single column still reads profile, 2FA, Connected, password.
  // The live behaviour (measured element positions at 1280 + 360) is
  // covered by verify-v319.cjs.
  check("Profile columns are independent flex stacks, not shared grid rows", profileCss.includes(".profile-col") && profileCss.includes("flex-direction: column") && !profileCss.includes("grid-template-areas:"));
  check("Profile phone column restores profile -> 2FA -> connected -> password via order", profileCss.includes("display: contents") && profileCss.includes("order: 4") && profileCss.includes("order: 2") && profileCss.includes("order: 3"));
  check("Profile two-column grid only at desktop widths (900px)", profileCss.includes("@media (min-width: 900px)") && profileCss.includes("max-width: 1080px"));

  // v3.0.19 (follow-up 10): the change-password card is a gradient
  // trigger, not an inline form — the form lives in a portaled modal.
  // The trigger keeps the change-password grid cell (column 1, row 2)
  // and the modal reuses the shared <Modal> (backdrop + Escape + ×).
  check("Profile change-password cell is a gradient trigger button", profileSrc.includes('className="glass-card profile-card profile-password-trigger"') && profileSrc.includes("onClick={() => setPwOpen(true)}"));
  check("Profile change-password trigger carries the site gradient accent", profileCss.includes(".profile-password-trigger::before") && profileCss.includes("background: var(--accent-gradient)"));
  check("Profile change-password form opens in a portaled modal", profileSrc.includes("<Modal open={pwOpen} title={t(\"profile.changePassword\")} onClose={closePwModal}>"));
  check("Profile change-password form is unchanged inside the modal (same fields + submit)", profileSrc.includes('id="profile-current-password"') && profileSrc.includes('id="profile-new-password"') && profileSrc.includes('id="profile-confirm-password"') && profileSrc.includes("onClick={handleChangePassword}"));
  const dashboardCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Dashboard.css"), "utf8");
  // 403 root fix (2026-12-12): the browser NEVER calls api.github.com
  // — the old API-first news route burned the anonymous 60/hour quota
  // the server's repair/update checks share. Demo mode reads the raw
  // route only (quota-free); the live panel reads GET /news from its
  // own backend. The live behaviour (a stubbed fresh item shows
  // without a hard refresh) is covered by verify-v319.cjs.
  const dashboardSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Dashboard.js"), "utf8");
  check("dashboard never calls api.github.com from the browser", !dashboardSrc.includes("api.github.com"));
  check("dashboard fetches news from the raw route in demo mode", dashboardSrc.includes("raw.githubusercontent.com/rzatkv/LicenseManagerPro/main/news.json"));
  check("dashboard news fetch uses cache no-store", dashboardSrc.includes('cache: "no-store"'));
  check("dashboard news falls back to the backend /news endpoint", dashboardSrc.includes('get("/news")'));
  check("dashboard caps lists by measured rows (applyListCaps)", dashboardSrc.includes("applyListCaps") && dashboardSrc.includes("widgetNewsVisible") && dashboardSrc.includes("widgetListRows"));
  check("dashboard no longer truncates the recent lists", !dashboardSrc.includes("recentCount") && !dashboardSrc.includes(".slice(0, recentCount)"));
  check("news list and table wraps scroll once capped", dashboardCss.includes(".news-list") && dashboardCss.includes("overflow-y: auto") && dashboardCss.includes(".table-wrap"));
  const settingsPageSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Settings.js"), "utf8");
  check("Settings has a Widget settings tab", settingsPageSrc.includes('"widgets"') && settingsPageSrc.includes('tab === "widgets"') && settingsPageSrc.includes("handleSaveWidgets"));
  // v3.0.19 (defect #2): the social panel was restyled — gradient top
  // bar + gradient heading, wider card, taller buttons with a hover
  // lift and a visible focus ring, brand shadows per provider.
  const socialCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "SocialButtons.css"), "utf8");
  check("social panel has a gradient accent bar and gradient heading", loginCss.includes(".social-panel::before") && loginCss.includes("background: var(--accent-gradient)") && loginCss.includes("-webkit-background-clip: text"));
  check("social buttons are taller with a hover lift + focus ring", loginCss.includes("min-height: 48px") && loginCss.includes("translateY(-2px)") && loginCss.includes("outline: 2px solid var(--accent)"));
  check("brand buttons carry their own shadows", socialCss.includes("box-shadow: 0 6px 18px rgba(34, 158, 217, 0.35)") && socialCss.includes("box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35)"));
  const themeJs = fs.readFileSync(path.join(__dirname, "..", "src", "theme.js"), "utf8");
  check("theme applies synchronously + quick toggle is light/dark/auto", themeJs.includes("applyThemeDom") && themeJs.includes('const THEME_MODES = ["light", "dark", "auto"]') && themeJs.includes('cur.mode === "light" ? "dark" : cur.mode === "dark" ? "auto" : "light"') && themeJs.includes("theme-switching") && !themeJs.includes('classList.add("theme-animating")') && !themeJs.includes('classList.remove("theme-animating")'));
  // v3.0.17 (site-name fix): the tab title follows site_name, and a
  // Settings save broadcasts the new name immediately (no reload).
  // The live behaviour is covered by verify-v317.cjs.
  // v3.0.20: the name is per-language — Persian only in fa, English
  // in every other language (resolveSiteName); the live behaviour is
  // covered by probe-panel-name.cjs.
  const brandingSrc = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "branding.js"), "utf8");
  check("branding util applies the site name to document.title", brandingSrc.includes("document.title") && brandingSrc.includes('DEFAULT_SITE_NAME = "License Manager Pro"'));
  check("branding util resolves the per-language name (fa only in fa)", brandingSrc.includes("resolveSiteName") && brandingSrc.includes('lang === "fa"') && brandingSrc.includes('DEFAULT_SITE_NAME_FA = "لایسنس منیجر پرو"') && brandingSrc.includes('DEFAULT_SITE_NAME_EN = "LicenseManagerPro"'));
  check("branding util broadcasts changes via a window event", brandingSrc.includes("BRANDING_CHANGED_EVENT") && brandingSrc.includes("CustomEvent") && brandingSrc.includes("notifyBrandingChanged"));
  // v3.0.17 (logo fix): the favicon follows logo_url, and ONE shared
  // public endpoint (GET /auth/branding) drives title + favicon +
  // logos on both pages — the login page can no longer use the
  // authed /settings for branding.
  check("branding util applies the logo URL to the favicon link", brandingSrc.includes("applyLogoUrl") && brandingSrc.includes("link[rel~='icon']") && brandingSrc.includes('DEFAULT_LOGO_URL = "./logo.svg"'));
  check("branding util falls back to the default favicon on a bad logo", brandingSrc.includes("brandingFallback") && brandingSrc.includes("link.href = absolutizeLogoUrl(DEFAULT_LOGO_URL)"));
  check("branding util applies title + favicon in one call", brandingSrc.includes("applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription} = {}, isDark, lang)"));
  // No-branding-flash (Next.js migration, 2026-12-13): branding is
  // cached in localStorage, applied pre-paint by a synchronous head
  // script, and the brand blocks stay neutral until it is known —
  // the factory default is never rendered as the configuration.
  check("branding util caches branding in localStorage", brandingSrc.includes('BRANDING_CACHE_KEY = "lmp-branding"') && brandingSrc.includes("readBrandingCache") && brandingSrc.includes("writeBrandingCache"));
  check("branding util applies the meta description at runtime", brandingSrc.includes("applyMetaDescription") && brandingSrc.includes('meta[name="description"]') && brandingSrc.includes("DEFAULT_META_DESCRIPTION"));
  const brandingInitSrc = fs.readFileSync(path.join(__dirname, "..", "public", "branding-init.js"), "utf8");
  check("pre-paint branding script applies the cached title + meta + favicon", brandingInitSrc.includes('localStorage.getItem("lmp-branding")') && brandingInitSrc.includes("document.title") && brandingInitSrc.includes('meta[name="description"]') && brandingInitSrc.includes("link[rel~='icon']"));
  check("Login seeds branding from the cache and gates the brand blocks", loginSrc.includes("readBrandingCache()") && loginSrc.includes("brandingReady") && loginSrc.includes("login-logo--pending"));
  check("Layout seeds branding from the cache and gates the sidebar brand", fs.readFileSync(path.join(__dirname, "..", "src", "components", "Layout.js"), "utf8").includes("readBrandingCache()") && fs.readFileSync(path.join(__dirname, "..", "src", "components", "Layout.js"), "utf8").includes("brandingReady") && fs.readFileSync(path.join(__dirname, "..", "src", "components", "Layout.js"), "utf8").includes("layout-brand--pending"));
  const layoutSrc = fs.readFileSync(path.join(__dirname, "..", "src", "components", "Layout.js"), "utf8");
  check("Layout reads branding from the public endpoint", layoutSrc.includes('get("/auth/branding")'));
  check("menu: Jibit sits in Add-ons next to IPPanel, permission+feature gated",
        layoutSrc.includes('routes: ["/admin/calendar-events", "/admin/ippanel", "/admin/jibit", "/admin/files"]') &&
        layoutSrc.indexOf('to: "/admin/ippanel"') < layoutSrc.indexOf('to: "/admin/jibit"') &&
        layoutSrc.includes('hasPermission("jibit:read") && features.jibit') &&
        layoutSrc.includes("canManage && features.ippanel") &&
        layoutSrc.includes('get("/settings/features")'));
  check("Layout keeps the tab title + favicon in sync with the branding", layoutSrc.includes("applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}, isDark, lang)") && layoutSrc.includes("BRANDING_CHANGED_EVENT"));
  check("Layout updates the sidebar brand on a branding event", layoutSrc.includes("addEventListener(BRANDING_CHANGED_EVENT") && layoutSrc.includes("setSiteName(detail.siteName || \"\")") && layoutSrc.includes("setLogoUrl(detail.logoUrl || \"\")"));
  check("Login reads branding from the public endpoint, not /settings", loginSrc.includes('get("/auth/branding")') && !loginSrc.includes('get("/settings")'));
  check("Login keeps the tab title + favicon in sync with the branding", loginSrc.includes("applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark, siteMetaDescription}, isDark, lang)"));
  // v3.0.19 (login branding live): the login page subscribes to the
  // branding event AND refetches on focus/visibilitychange, so a
  // change made in Settings (same window) or in another tab reaches
  // an already-open login page without a reload.
  check("Login subscribes to lmp:branding-changed and updates its name + logos", loginSrc.includes("BRANDING_CHANGED_EVENT") && loginSrc.includes("addEventListener(BRANDING_CHANGED_EVENT, onBrandingChanged)") && loginSrc.includes('if (detail.siteName !== undefined) setSiteName(detail.siteName || "")') && loginSrc.includes('if (detail.logoUrlDark !== undefined) setLogoUrlDark(detail.logoUrlDark || "")'));
  check("Login refetches branding on focus + visibilitychange", loginSrc.includes('addEventListener("focus", refetch)') && loginSrc.includes('addEventListener("visibilitychange", onVisibility)') && loginSrc.includes('document.visibilityState === "visible"'));
  check("Login branding fetch is shared between mount and refetch", loginSrc.includes("const fetchBranding = useCallback") && loginSrc.includes("useEffect(() => fetchBranding(), [fetchBranding])"));
  const settingsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Settings.js"), "utf8");
  check("Settings Security holds Jibit keys + both feature toggles",
        settingsSrc.includes('"session", "jibit", "ippanel"') &&
        settingsSrc.includes('popup === "security-jibit"') &&
        settingsSrc.includes('popup === "security-ippanel"') &&
        settingsSrc.includes('handleToggleFeature("jibit"') &&
        settingsSrc.includes('handleToggleFeature("ippanel"') &&
        settingsSrc.includes('put("/jibit/settings"'));
  check("Settings broadcasts the new name right after a general save", settingsSrc.includes("notifyBrandingChanged({siteNameFa: nextBranding.site_name_fa.trim(), siteNameEn: nextBranding.site_name_en.trim()"));
  check("Settings broadcasts the new logo right after a general save", settingsSrc.includes("logoUrl: nextBranding.logo_url"));
  // v3.0.19 (per-theme logo upload): each logo field has its own
  // upload button, and each upload writes ONLY to its own field —
  // the old handler wrote the same data URL into all three.
  check("Settings has one upload button per logo field", settingsSrc.includes('handleLogoUpload("logo_url")') && settingsSrc.includes('handleLogoUpload("logo_url_light")') && settingsSrc.includes('handleLogoUpload("logo_url_dark")'));
  check("logo upload writes only to its own field", settingsSrc.includes("const handleLogoUpload = (field) => async (e) =>") && settingsSrc.includes("[field]: dataUrl") && !settingsSrc.includes("logo_url: dataUrl, logo_url_light: dataUrl, logo_url_dark: dataUrl"));
  // v3.0.20 (item 5, logo-as-file): logos are stored as FILES, never
  // as base64 data URLs — a detailed logo used to exceed the 200000
  // char cap and fail the General save. The upload endpoint stores
  // the file (Pillow downscale, content-hash name) and only the short
  // path is saved; the Settings save uploads pending logos and
  // migrates stored data URLs BEFORE the settings PUTs, and aborts
  // with a clear message on failure instead of the raw backend error.
  // The client downscale must use window.Image: this module imports
  // {Image} from lucide-react, which shadowed the DOM global, so
  // `new Image()` threw and every upload silently fell back to the
  // ORIGINAL file as a data URL — the actual root cause.
  const settingsRouterSrc = fs.readFileSync(path.join(__dirname, "..", "..", "backend", "routers", "settings.py"), "utf8");
  const logoServiceSrc = fs.readFileSync(path.join(__dirname, "..", "..", "backend", "services", "logo_upload.py"), "utf8");
  check("backend has a logo file-upload endpoint (admin only)", settingsRouterSrc.includes('@router.post("/logo/{field}"') && settingsRouterSrc.includes('require_permission("settings:write")') && settingsRouterSrc.includes("logo_upload_service.store_logo"));
  check("backend serves stored logos publicly (login page needs them)", settingsRouterSrc.includes('@router.get("/logo/file/{name}"') && settingsRouterSrc.includes("logo_upload_service.logo_file_path"));
  check("logo service downscales with Pillow and hash-names files", logoServiceSrc.includes("LOGO_MAX_DIMENSION = 192") && logoServiceSrc.includes("hashlib.sha256") && logoServiceSrc.includes("LOGO_URL_PREFIX = \"/api/settings/logo/file/\""));
  check("logo service rejects non-raster files and oversized uploads", logoServiceSrc.includes("LOGO_MAX_BYTES = 2 * 1024 * 1024") && logoServiceSrc.includes("Logo must be a PNG, JPEG, WebP or SVG image") && logoServiceSrc.includes("Logo is too large (max 2 MB)"));
  check("logo file serving is traversal-safe", logoServiceSrc.includes("_NAME_RE = re.compile") && logoServiceSrc.includes("startswith(LOGO_DIR + os.sep)"));
  check("logo downscale uses window.Image, not the shadowed lucide import", settingsSrc.includes("new window.Image()") && !settingsSrc.includes("const img = new Image();"));
  check("Settings uploads pending logos as files before the settings PUTs", settingsSrc.includes("await uploadLogoFile(field, pending)") && settingsSrc.includes("postForm(`/settings/logo/${field}`") && settingsSrc.includes("pendingLogosRef.current[field] = resized"));
  check("Settings migrates stored data URLs to files on save (atob, not fetch — CSP blocks fetch(data:))", settingsSrc.includes('startsWith("data:image/")') && settingsSrc.includes("dataUrlToBlob(nextBranding[field])") && settingsSrc.includes("await uploadLogoFile(field, blob)"));
  check("Settings skips a failed logo field and saves the rest with a clear message", settingsSrc.includes("failedLogoFields") && settingsSrc.includes('toast.error(t("settings.logoUploadFailed"))') && settingsSrc.includes("if (failedLogoFields.has(key)) continue"));
  check("demo mode keeps data URLs (static hosting cannot serve uploads)", settingsSrc.includes("if (DEMO_MODE)") && settingsSrc.includes("reader.readAsDataURL(resized)"));
  check("each logo field shows its own preview thumb", settingsSrc.includes("branding-logo-thumb-light") && settingsSrc.includes("branding-logo-thumb-dark") && settingsSrc.includes('className="branding-logo-thumb"'));
  const settingsCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Settings.css"), "utf8");
  check("light/dark preview thumbs sit on theme-colored chips", settingsCss.includes(".branding-logo-thumb-light") && settingsCss.includes("background: #f4f4f5") && settingsCss.includes(".branding-logo-thumb-dark") && settingsCss.includes("background: #18181b"));
  const translationsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "i18n", "translations.js"), "utf8");
  check("per-theme upload buttons have fa + en labels", translationsSrc.includes('"branding.uploadLogoLight": "Upload light logo"') && translationsSrc.includes('"branding.uploadLogoDark": "Upload dark logo"') && translationsSrc.includes('"branding.uploadLogoLight": "بارگذاری لوگوی روشن"') && translationsSrc.includes('"branding.uploadLogoDark": "بارگذاری لوگوی تیره"'));
  check("Settings reset still restores the default logo and clears light/dark", settingsSrc.includes('logo_url: "./logo.svg", logo_url_light: "", logo_url_dark: ""'));
  // Next.js migration (2026-12-13): the shell is src/app/layout.js
  // now — public/index.html is gone. The root layout ships the
  // default title + favicon for the first paint, and the two
  // synchronous pre-paint scripts (branding first, then theme) run
  // before anything paints.
  const layoutSrcFile = fs.readFileSync(path.join(__dirname, "..", "src", "app", "layout.js"), "utf8");
  check("root layout still ships the default title for the first paint", layoutSrcFile.includes("<title>License Manager Pro</title>"));
  check("root layout still ships the default favicon for the first paint", layoutSrcFile.includes('rel="icon"') && layoutSrcFile.includes("/logo.svg"));
  check("pre-paint branding + theme scripts load in <head> before paint", layoutSrcFile.includes("branding-init.js") && layoutSrcFile.includes("theme-init.js") && layoutSrcFile.indexOf("branding-init.js") < layoutSrcFile.indexOf("theme-init.js") && layoutSrcFile.indexOf("theme-init.js") < layoutSrcFile.indexOf('<meta name="viewport"'));
  // v3.0.19 (first-paint theme): the login page must show the saved theme
  // from the first paint, not the default until the bundle loads. A tiny
  // synchronous script runs first in <head> and applies the cached theme
  // from the same localStorage keys theme.js uses.
  const themeInitSrc = fs.readFileSync(path.join(__dirname, "..", "public", "theme-init.js"), "utf8");
  check("pre-paint theme script reads the saved mode + preset from localStorage", themeInitSrc.includes('localStorage.getItem("lmp-theme")') && themeInitSrc.includes('localStorage.getItem("lmp-theme-preset")'));
  check("pre-paint theme script resolves auto via prefers-color-scheme", themeInitSrc.includes('matchMedia("(prefers-color-scheme: dark)")'));
  check("pre-paint theme script sets dataset.theme + dataset.preset before paint", themeInitSrc.includes("document.documentElement.dataset.theme") && themeInitSrc.includes("document.documentElement.dataset.preset"));
  // Fingerprinting (2026-12-13): the shell carries no
  // generator/framework-identifying meta tags — no `generator`
  // meta, no versioned framework markers in the HTML. What cannot
  // be hidden (/_next/ asset paths, React markers in the JS) is
  // inherent to a Next.js app and is NOT chased.
  check("shell emits no generator/framework meta tags", !/name="generator"/i.test(layoutSrcFile) && !/next\.js/i.test(layoutSrcFile.replace(/Next\.js migration/g, "")));
  const authRouterSrc = fs.readFileSync(path.join(__dirname, "..", "..", "backend", "routers", "auth.py"), "utf8");
  check("backend exposes a public branding endpoint", authRouterSrc.includes('@router.get("/branding"') && authRouterSrc.includes("response_model=BrandingResponse") && authRouterSrc.includes("def branding(db: Session = Depends(get_db))"));
  check("branding endpoint returns site_name + logo_url with defaults", authRouterSrc.includes('get_setting_default(db, "site_name", "License Manager Pro")') && authRouterSrc.includes('get_setting_default(db, "logo_url", "./logo.svg")'));
  // v3.0.20: the endpoint also returns the per-language names with
  // the user's own defaults (fa «لایسنس منیجر پرو», en
  // «LicenseManagerPro») and falls back to a custom legacy name.
  check("branding endpoint returns per-language names with defaults", authRouterSrc.includes('site_name_fa') && authRouterSrc.includes('site_name_en') && authRouterSrc.includes('custom_legacy or "لایسنس منیجر پرو"') && authRouterSrc.includes('custom_legacy or "LicenseManagerPro"'));
  const brandingMock = await mockRequest("GET", "/auth/branding");
  check("demo mock answers GET /auth/branding with the defaults", brandingMock && brandingMock.site_name === "License Manager Pro" && brandingMock.logo_url === "./logo.svg", JSON.stringify(brandingMock));
  check("demo mock branding serves the per-language defaults", brandingMock && brandingMock.site_name_fa === "لایسنس منیجر پرو" && brandingMock.site_name_en === "LicenseManagerPro", JSON.stringify(brandingMock));
  // v3.0.17 (dual logos): one logo per theme. The resolver chain is
  // theme-specific -> other theme -> legacy logo_url -> default, and
  // blank counts as unset — so the per-theme defaults must be EMPTY
  // (seeding "./logo.svg" would make the shared logo unreachable).
  check("branding util resolves the theme-matching logo with fallback", brandingSrc.includes("resolveLogoUrl") && brandingSrc.includes("specific || other || legacy || DEFAULT_LOGO_URL"));
  const dbSrc = fs.readFileSync(path.join(__dirname, "..", "..", "backend", "database.py"), "utf8");
  const schemasSrc = fs.readFileSync(path.join(__dirname, "..", "..", "backend", "schemas.py"), "utf8");
  check("backend seeds the per-theme logos empty, not to the default logo", dbSrc.includes('"logo_url_light": ""') && dbSrc.includes('"logo_url_dark": ""'));
  check("branding response defaults the per-theme logos to empty", schemasSrc.includes('logo_url_light: str = ""') && schemasSrc.includes('logo_url_dark: str = ""'));
  check("branding endpoint defaults the per-theme logos to empty", authRouterSrc.includes('get_setting_default(db, "logo_url_light", "")') && authRouterSrc.includes('get_setting_default(db, "logo_url_dark", "")'));
  check("demo mock branding defaults the per-theme logos to empty", brandingMock && brandingMock.logo_url_light === "" && brandingMock.logo_url_dark === "", JSON.stringify(brandingMock));
  const themeSrc = fs.readFileSync(path.join(__dirname, "..", "src", "theme.js"), "utf8");
  check("Layout + Login + About pick the logo matching the active theme", layoutSrc.includes("resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark)") && loginSrc.includes("resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark)") && fs.readFileSync(path.join(__dirname, "..", "src", "views", "About.js"), "utf8").includes("resolveLogoUrl(branding, isDark)"));
  check("Settings shows light + dark logo fields with the fallback hint", settingsSrc.includes("branding.logoUrlLight") && settingsSrc.includes("branding.logoUrlDark") && settingsSrc.includes("branding.logoFallbackHint"));
  // v3.0.17 (theme persistence): every real-mode login path completes
  // through Login.js finishLogin, which must broadcast the auth-change
  // event like utils/auth login() does — without it the per-admin theme
  // never loads after a real login and falls back to the default.
  const authUtilSrc = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "auth.js"), "utf8");
  check("auth util exports notifyAuthChange for the login flow", authUtilSrc.includes("export function notifyAuthChange()"));
  check("finishLogin broadcasts the auth-change event before navigating", loginSrc.includes("notifyAuthChange();") && loginSrc.includes("router.push(consumeReturnPath())"));
  check("logout no longer forces the default theme (login page keeps the cached theme)", !themeSrc.includes('setModeState("auto")') && !themeSrc.includes('setPresetState("default")'));
  check("theme provider still loads the per-admin theme from the backend", themeSrc.includes('get("/users/me/preferences")') && themeSrc.includes("sanitizeTheme"));
  let brandingPutOk = false;
  try {
    await mockRequest("PUT", "/settings/site_name", {key: "site_name", value: "Acme Panel"});
    await mockRequest("PUT", "/settings/logo_url", {key: "logo_url", value: "data:image/png;base64,AAAA"});
    brandingPutOk = true;
  } catch (e) { brandingPutOk = false; }
  check("demo mock accepts PUT site_name + logo_url", brandingPutOk);
  const brandingMockCustom = await mockRequest("GET", "/auth/branding");
  check("demo mock branding follows saved site_name + logo_url", brandingMockCustom && brandingMockCustom.site_name === "Acme Panel" && brandingMockCustom.logo_url === "data:image/png;base64,AAAA", JSON.stringify(brandingMockCustom));
  // v3.0.20: a custom legacy name is the fallback for both languages
  // until the per-language names are set.
  check("demo mock branding falls back to the custom legacy name per language", brandingMockCustom && brandingMockCustom.site_name_fa === "Acme Panel" && brandingMockCustom.site_name_en === "Acme Panel", JSON.stringify(brandingMockCustom));
  let panelNamePutOk = false;
  try {
    await mockRequest("PUT", "/settings/site_name_fa", {key: "site_name_fa", value: "پنل فارسی"});
    await mockRequest("PUT", "/settings/site_name_en", {key: "site_name_en", value: "Persian Panel"});
    panelNamePutOk = true;
  } catch (e) { panelNamePutOk = false; }
  check("demo mock accepts PUT site_name_fa + site_name_en", panelNamePutOk);
  const brandingMockNames = await mockRequest("GET", "/auth/branding");
  check("demo mock branding follows the saved per-language names", brandingMockNames && brandingMockNames.site_name_fa === "پنل فارسی" && brandingMockNames.site_name_en === "Persian Panel", JSON.stringify(brandingMockNames));
  let dualLogoPutOk = false;
  try {
    await mockRequest("PUT", "/settings/logo_url_light", {key: "logo_url_light", value: "data:image/png;base64,BBBB"});
    await mockRequest("PUT", "/settings/logo_url_dark", {key: "logo_url_dark", value: "data:image/png;base64,CCCC"});
    dualLogoPutOk = true;
  } catch (e) { dualLogoPutOk = false; }
  check("demo mock accepts PUT logo_url_light + logo_url_dark", dualLogoPutOk);
  const brandingMockDual = await mockRequest("GET", "/auth/branding");
  check("demo mock branding returns both per-theme logos", brandingMockDual && brandingMockDual.logo_url_light === "data:image/png;base64,BBBB" && brandingMockDual.logo_url_dark === "data:image/png;base64,CCCC", JSON.stringify(brandingMockDual));
  // v3.0.19 (mock cross-tab sync): the mock keeps its DB in memory,
  // so without a reload an already-open tab serves stale branding
  // forever no matter how often it refetches. A storage event from
  // another tab's save must reload the in-memory copy.
  check("demo mock reloads its in-memory DB on a cross-tab storage event", src.includes('window.addEventListener("storage"') && src.includes("if (e.key === STORAGE_KEY) db = loadDb();"));
  // v3.0.19 (header calendar popover, follow-ups 5-8): the button sits
  // in the header right after the bell; the conversion lib is bundled
  // and offline; the oracle proves the conversions against Intl.
  const calendarLibSrc = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "calendar.js"), "utf8");
  const calendarOccSrc = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "calendarOccasions.js"), "utf8");
  const calendarCompSrc = fs.readFileSync(path.join(__dirname, "..", "src", "components", "CalendarPopover.js"), "utf8");
  const useDismissSrc = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "useDismiss.js"), "utf8");
  check("calendar button sits in the header right after the bell", layoutSrc.includes("<NotificationsBell />") && layoutSrc.includes("<CalendarPopover />") && layoutSrc.indexOf("<CalendarPopover />") > layoutSrc.indexOf("<NotificationsBell />"));
  check("calendar popover is registered as a dropdown layer", useDismissSrc.includes(".calendar-panel"));
  check("calendar lib has no fetch/XHR/HTTP (fully offline)", !calendarLibSrc.includes("fetch(") && !calendarLibSrc.includes("XMLHttpRequest") && !calendarOccSrc.includes("fetch(") && !calendarOccSrc.includes("XMLHttpRequest"));
  check("calendar occasions cover Jalali + Hijri + Gregorian tables", calendarOccSrc.includes("JALALI_OCCASIONS") && calendarOccSrc.includes("HIJRI_OCCASIONS") && calendarOccSrc.includes("GREGORIAN_OCCASIONS"));
  check("calendar popover has system switcher + converter + back-to-today", calendarCompSrc.includes("calendar.system.") && calendarCompSrc.includes("calendar.converter") && calendarCompSrc.includes("backToToday") && calendarCompSrc.includes("doConvert"));
  check("calendar popover shares the per-admin calendar_system via the provider", calendarCompSrc.includes("useCalendarSystem") && calendarCompSrc.includes("setCalendarSystem(next)"));
  check("calendar i18n keys exist (title, systems, months, converter, back-to-today)", translationsSrc.includes('"calendar.title": "Calendar"') && translationsSrc.includes('"calendar.title": "تقویم"') && translationsSrc.includes('"calendar.backToToday": "Back to today"') && translationsSrc.includes('"calendar.backToToday": "بازگشت به امروز"') && translationsSrc.includes('"calendar.month.jalali.9": "Azar"') && translationsSrc.includes('"calendar.month.jalali.9": "آذر"') && translationsSrc.includes('"calendar.occasion.ashura": "Ashura"') && translationsSrc.includes('"calendar.occasion.ashura": "عاشورا"'));
  let calendarOracleOk = false;
  try {
    require("child_process").execSync("node check-calendar-offline.mjs", {cwd: path.join(__dirname), stdio: "pipe"});
    calendarOracleOk = true;
  } catch (e) { calendarOracleOk = false; }
  check("calendar offline oracle passes (conversions vs Intl, 2016-2036)", calendarOracleOk);

  // 35. v3.0.23: custom calendar events (mock CRUD) + popover fixes +
  const evCreated = await mockRequest("POST", "/calendar-events", {date: "2026-12-05", title: "Dentist", description: "Extraction"});
  check("calendar event POST creates with id + date + title", evCreated && evCreated.id && evCreated.date === "2026-12-05" && evCreated.title === "Dentist", JSON.stringify(evCreated));
  const evList = await mockRequest("GET", "/calendar-events?from=2026-12-01&to=2026-12-31");
  check("calendar events GET range returns the created event", Array.isArray(evList) && evList.some((e) => e.id === evCreated.id), JSON.stringify(evList && evList.length));
  const evOutside = await mockRequest("GET", "/calendar-events?from=2027-01-01&to=2027-01-31");
  check("calendar events GET range excludes out-of-range events", Array.isArray(evOutside) && !evOutside.some((e) => e.id === evCreated.id), JSON.stringify(evOutside && evOutside.length));
  const evUpdated = await mockRequest("PUT", `/calendar-events/${evCreated.id}`, {title: "Dentist (moved)"});
  check("calendar event PUT updates the title", evUpdated && evUpdated.id === evCreated.id && evUpdated.title === "Dentist (moved)", JSON.stringify(evUpdated));
  let evBadTitle = false;
  try { await mockRequest("POST", "/calendar-events", {date: "2026-12-05", title: "  "}); } catch (e) { evBadTitle = e.status === 400; }
  check("calendar event POST rejects an empty title", evBadTitle);
  let evBadDate = false;
  try { await mockRequest("POST", "/calendar-events", {date: "05/12/2026", title: "x"}); } catch (e) { evBadDate = e.status === 400; }
  check("calendar event POST rejects a non-ISO date", evBadDate);
  let evMissing = false;
  try { await mockRequest("PUT", "/calendar-events/999999", {title: "x"}); } catch (e) { evMissing = e.status === 404; }
  check("calendar event PUT 404s on an unknown id", evMissing);
  await mockRequest("DELETE", `/calendar-events/${evCreated.id}`);
  const evAfterDelete = await mockRequest("GET", "/calendar-events?from=2026-12-01&to=2026-12-31");
  check("calendar event DELETE removes the event", Array.isArray(evAfterDelete) && !evAfterDelete.some((e) => e.id === evCreated.id), JSON.stringify(evAfterDelete && evAfterDelete.length));
  check("calendar popover uses a three-field converter with Persian digits", calendarCompSrc.includes("convYear") && calendarCompSrc.includes("convMonth") && calendarCompSrc.includes("convDay") && calendarCompSrc.includes("normalizeDigits(convYear") && calendarCompSrc.includes("calendar-convert"));
  check("calendar popover shows clickable out-of-month days", calendarCompSrc.includes("out-month") && calendarCompSrc.includes("selectCell") && !calendarCompSrc.includes("calendar-cell-blank"));
  check("calendar popover clamps max-height to the visual viewport, floor 240", calendarCompSrc.includes("Math.max(240, viewH - (top - viewTop) - 8)"));
  check("calendar popover anchors the system switch on the selected day", calendarCompSrc.includes("setView(fromJdn(next, selectedJdn))"));
  check("calendar popover wires custom-event CRUD to /calendar-events", calendarCompSrc.includes('get(`/calendar-events?from=') && calendarCompSrc.includes('post("/calendar-events"') && calendarCompSrc.includes("put(`/calendar-events/") && calendarCompSrc.includes("del(`/calendar-events/"));
  check("calendar events page is routed at /admin/calendar-events", appSrc.includes("CalendarEvents") && appSrc.includes('from "../../../../views/CalendarEvents"'));
  check("Add-ons group holds Calendar Events + IPPanel (IPPanel not a top-level link)", layoutSrc.includes('id: "addons"') && layoutSrc.includes('t("nav.groupAddons")') && layoutSrc.includes('to: "/admin/calendar-events"') && layoutSrc.includes('to: "/admin/ippanel"') && !layoutSrc.includes('<Link href="/admin/ippanel"'));
  check("menu: no Overview group; Dashboard+Notifications top-level; Control Center holds firewall/network/database/terminal", !layoutSrc.includes('id: "overview"') && layoutSrc.includes('<Link href="/admin/dashboard"') && layoutSrc.includes('<Link href="/admin/notifications"') && layoutSrc.includes('id: "control"') && layoutSrc.includes('t("nav.groupControl")') && translationsSrc.includes('"nav.groupControl": "Control Center"') && translationsSrc.includes('"nav.groupControl": "مرکز کنترل"'));
  const svgAccepts = (settingsPageSrc.match(/accept="image\/png,image\/jpeg,image\/webp,image\/svg\+xml"/g) || []).length;
  check("all three logo inputs accept SVG", svgAccepts === 3, `found ${svgAccepts}`);
  check("logo type check accepts SVG markup", settingsPageSrc.includes('file.type === "image/svg+xml"') && settingsPageSrc.includes('head.startsWith("<svg")'));
  check("v3.0.23 i18n keys exist in en + fa", translationsSrc.includes('"calendar.converterYear": "Year"') && translationsSrc.includes('"calendar.converterYear": "سال"') && translationsSrc.includes('"calendar.addEvent": "Add event"') && translationsSrc.includes('"calendar.addEvent": "افزودن رویداد"') && translationsSrc.includes('"calendar.eventsTitle": "Calendar Events"') && translationsSrc.includes('"calendar.eventsTitle": "رویدادهای تقویم"') && translationsSrc.includes('"nav.groupAddons": "Add-ons"') && translationsSrc.includes('"nav.groupAddons": "افزونه‌ها"') && translationsSrc.includes('"nav.calendarEvents": "Calendar Events"') && translationsSrc.includes('"nav.calendarEvents": "رویدادهای تقویم"'));
  check("frontend version is 3.0.16 everywhere it is asserted", APP_VERSION_VALUE === "3.0.16");
  const ippanelSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Ippanel.js"), "utf8");
  // v3.0.35: universal 3-system date picker — integration wiring.
  const calendarSystemSrc = fs.readFileSync(path.join(__dirname, "..", "src", "calendarSystem.js"), "utf8");
  const calendarEventsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "CalendarEvents.js"), "utf8");
  check("Settings has a Display calendar section with all three options", settingsPageSrc.includes("DisplayCalendarSection") && settingsPageSrc.includes('data-testid="display-calendar-section"') && settingsPageSrc.includes("display-calendar-${s}") && settingsPageSrc.includes('["jalali", "gregorian", "hijri"]'));
  check("displayCalendar i18n keys exist in en + fa", translationsSrc.includes('"displayCalendar": "Display calendar"') && translationsSrc.includes('"displayCalendar": "تقویم نمایشی"') && translationsSrc.includes('"displayCalendarHint": "Your own display calendar') && translationsSrc.includes('"displayCalendarHint": "تقویم نمایشی خودتان'));
  check("calendar-system provider reads server calendar_system with the lmp.calendar.system fallback", calendarSystemSrc.includes('get("/users/me/preferences")') && calendarSystemSrc.includes('put("/users/me/preferences", {key: "calendar_system"') && calendarSystemSrc.includes("lmp.calendar.system"));
  check("calendar events page wires the DatePicker with the display system", calendarEventsSrc.includes('testId="calendar-events-date"') && calendarEventsSrc.includes("initialSystem={calendarSystem}") && !calendarEventsSrc.includes('type="date"'));
  check("IPPanel wires the DatePicker for birth date and send time", ippanelSrc.includes('testId="ippanel-birth-date"') && ippanelSrc.includes('testId="ippanel-send-date"') && ippanelSrc.includes('data-testid="ippanel-send-time"') && !ippanelSrc.includes('type="datetime-local"') && !ippanelSrc.includes('type="date"'));
  check("menu has no licenses/downloads/api-keys items", !layoutSrc.includes("/admin/licenses") && !layoutSrc.includes("/admin/downloads") && !layoutSrc.includes("/admin/api-keys"));

  // Login SMS settings (phone login) — at the end on purpose: the
  // PUTs below append audit rows, and the audit-log seed check
  // above asserts an exact total of 16. Seeded Persian default
  // text, empty pattern/var; a text without %code% is rejected.
  check("seed login_sms_text is the Persian default", settings.login_sms_text === "کد ورود شما: %code%", JSON.stringify(settings.login_sms_text));
  check("seed login_sms_pattern/var empty", settings.login_sms_pattern === "" && settings.login_sms_pattern_var === "", JSON.stringify({p: settings.login_sms_pattern, v: settings.login_sms_pattern_var}));
  let loginTextRejected = false;
  try { await mockRequest("PUT", "/settings/login_sms_text", {value: "کد ورود شما"}); } catch (e) { loginTextRejected = e.status === 400; }
  check("login_sms_text without %code% rejected", loginTextRejected);
  await mockRequest("PUT", "/settings/login_sms_text", {value: "کد ورود: %code%"});
  const loginText = await mockRequest("GET", "/settings/login_sms_text");
  check("login_sms_text saves with %code%", loginText.value === "کد ورود: %code%", JSON.stringify(loginText.value));
  await mockRequest("PUT", "/settings/login_sms_pattern", {value: "login-pat"});
  const loginPat = await mockRequest("GET", "/settings/login_sms_pattern");
  check("login_sms_pattern saves", loginPat.value === "login-pat", JSON.stringify(loginPat.value));
  // Restore the seed values.
  await mockRequest("PUT", "/settings/login_sms_text", {value: "کد ورود شما: %code%"});
  await mockRequest("PUT", "/settings/login_sms_pattern", {value: ""});

  // Web terminal (terminal round) — at the end on purpose: the
  // verify/settings calls below append audit rows. Demo gate:
  // password = the demo account password (demo1234 on a fresh seed;
  // the change/reset-password checks above rotated it to
  // reset12345), TOTP = 123456.
  const termCfg = await mockRequest("GET", "/terminal/config");
  check("terminal config defaults to the password gate", termCfg.gate_mode === "password", JSON.stringify(termCfg));
  let termWrongPw = false;
  try { await mockRequest("POST", "/terminal/verify", {password: "wrong"}); } catch (e) { termWrongPw = e.status === 401; }
  check("terminal verify rejects a wrong password (401)", termWrongPw);
  const termTicket = await mockRequest("POST", "/terminal/verify", {password: "reset12345"});
  check("terminal verify trades the account password for a ticket", !!termTicket.ticket && termTicket.expires_in === 60, JSON.stringify(termTicket));
  const termLogs = await mockRequest("GET", "/audit-logs?scope=terminal&skip=0&limit=50");
  check("scope=terminal returns only terminal rows (seed 3 + verify rows)", termLogs.total >= 5 && termLogs.items.every((r) => (r.action || "").startsWith("terminal.")), JSON.stringify(termLogs && termLogs.total));
  await mockRequest("PUT", "/settings/terminal_gate_mode", {key: "terminal_gate_mode", value: "totp"});
  const termCfgTotp = await mockRequest("GET", "/terminal/config");
  check("terminal gate mode saves as totp", termCfgTotp.gate_mode === "totp", JSON.stringify(termCfgTotp));
  let termWrongCode = false;
  try { await mockRequest("POST", "/terminal/verify", {code: "000000"}); } catch (e) { termWrongCode = e.status === 401; }
  check("terminal verify rejects a wrong TOTP code (401)", termWrongCode);
  const termTicket2 = await mockRequest("POST", "/terminal/verify", {code: "123456"});
  check("terminal verify trades the demo TOTP code for a ticket", !!termTicket2.ticket, JSON.stringify(termTicket2));
  let termGateInvalid = false;
  try { await mockRequest("PUT", "/settings/terminal_gate_mode", {key: "terminal_gate_mode", value: "sms"}); } catch (e) { termGateInvalid = e.status === 400; }
  check("terminal_gate_mode rejects unknown modes (400)", termGateInvalid);
  let termBlockedInvalid = false;
  try { await mockRequest("PUT", "/settings/terminal_blocked_commands", {key: "terminal_blocked_commands", value: "rm,reboot"}); } catch (e) { termBlockedInvalid = e.status === 400; }
  check("terminal_blocked_commands rejects a non-JSON list (400)", termBlockedInvalid);
  await mockRequest("PUT", "/settings/terminal_blocked_commands", {key: "terminal_blocked_commands", value: JSON.stringify(["rm", "reboot", "shutdown", "poweroff"])});
  const termBlocked = await mockRequest("GET", "/settings/terminal_blocked_commands");
  check("terminal_blocked_commands saves a JSON list", JSON.parse(termBlocked.value).includes("poweroff"), JSON.stringify(termBlocked));
  // Restore the seed values.
  await mockRequest("PUT", "/settings/terminal_gate_mode", {key: "terminal_gate_mode", value: "password"});
  await mockRequest("PUT", "/settings/terminal_blocked_commands", {key: "terminal_blocked_commands", value: JSON.stringify(["rm", "reboot", "shutdown"])});

  // System Monitor (monitor round) — at the very end on purpose: the
  // clear check empties the demo series. Source guards first (route,
  // menu-first-in-Control-Center, i18n), then the mock contract.
  const monitorPageSrc = fs.readFileSync(path.join(__dirname, "..", "src", "app", "admin", "(protected)", "monitor", "page.js"), "utf8");
  const monitorViewSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Monitor.js"), "utf8");
  check("monitor route is PermissionRoute monitor:read", monitorPageSrc.includes('permission="monitor:read"') && monitorPageSrc.includes('from "../../../../views/Monitor"'));
  check("menu: System Monitor is the first Control Center item", layoutSrc.indexOf('to: "/admin/monitor"') !== -1 && layoutSrc.indexOf('to: "/admin/monitor"') < layoutSrc.indexOf('to: "/admin/firewall"') && layoutSrc.includes('routes: ["/admin/monitor", "/admin/waf", "/admin/cron", "/admin/ftp", "/admin/ssl", "/admin/firewall"') && layoutSrc.includes('hasPermission("monitor:read")') && layoutSrc.includes('t("nav.monitor")') && layoutSrc.includes("Activity"));
  check("monitor i18n keys exist in en + fa", translationsSrc.includes('"nav.monitor": "System Monitor"') && translationsSrc.includes('"nav.monitor": "مانیتورینگ سیستم"') && translationsSrc.includes('"roles.perm.monitorRead": "View system monitor"') && translationsSrc.includes('"roles.perm.monitorRead": "مشاهده مانیتورینگ سیستم"') && translationsSrc.includes('"monitor.loadAverage": "Load Average"') && translationsSrc.includes('"monitor.loadAverage": "میانگین بار"') && translationsSrc.includes('"monitor.daysToSave": "Days to save"') && translationsSrc.includes('"monitor.daysToSave": "روزهای نگهداری داده"'));
  check("monitor view wires the four endpoints and never imports demoData", monitorViewSrc.includes('get("/monitor/status")') && monitorViewSrc.includes("/monitor/history?from=") && monitorViewSrc.includes('put("/monitor/settings"') && monitorViewSrc.includes('post("/monitor/clear"') && !monitorViewSrc.includes("demoData"));
  const monPermCatalog = await mockRequest("GET", "/roles/permissions");
  check("permissions catalog lists monitor:read", monPermCatalog.includes("monitor:read"), JSON.stringify(monPermCatalog && monPermCatalog.length));
  const monStatus = await mockRequest("GET", "/monitor/status");
  check("monitor status shape (enabled/retention/size/count/interfaces/latest)", monStatus.enabled === true && monStatus.retention_days === 30 && monStatus.data_size_bytes > 0 && monStatus.sample_count > 0 && JSON.stringify(monStatus.interfaces) === JSON.stringify(["eth0", "eth1"]) && monStatus.latest && typeof monStatus.latest.cpu_percent === "number" && monStatus.latest.network.eth0 && typeof monStatus.latest.network.eth0.down_kbps === "number", JSON.stringify(monStatus && {enabled: monStatus.enabled, retention_days: monStatus.retention_days, sample_count: monStatus.sample_count}));
  const monNow = Math.floor(Date.now() / 1000);
  const monHist = await mockRequest("GET", `/monitor/history?from=${monNow - 3600}&to=${monNow}`);
  const monPoint = monHist.points && monHist.points[monHist.points.length - 1];
  check("monitor history returns 1-minute points with the contract fields", Array.isArray(monHist.points) && monHist.points.length >= 59 && monHist.points.length <= 61 && JSON.stringify(monHist.interfaces) === JSON.stringify(["eth0", "eth1"]) && ["ts", "load1", "load5", "load15", "cpu_percent", "memory_percent", "swap_percent", "disk_read_kbps", "disk_write_kbps", "disk_read_iops", "disk_write_iops"].every((f) => typeof monPoint[f] === "number") && typeof monPoint.network.eth1.up_kbps === "number", JSON.stringify(monHist.points && monHist.points.length));
  const monHistAgain = await mockRequest("GET", `/monitor/history?from=${monNow - 3600}&to=${monNow}`);
  check("monitor history is deterministic for the same range", JSON.stringify(monHistAgain.points) === JSON.stringify(monHist.points));
  let monBadRange = false;
  try { await mockRequest("GET", "/monitor/history?from=200&to=100"); } catch (e) { monBadRange = e.status === 400; }
  check("monitor history rejects to <= from (400)", monBadRange);
  const monRet = await mockRequest("PUT", "/monitor/settings", {retention_days: 7});
  check("monitor retention saves and returns the status shape", monRet.retention_days === 7 && monRet.sample_count <= 7 * 1440, JSON.stringify(monRet && monRet.retention_days));
  let monBadRetention = false;
  try { await mockRequest("PUT", "/monitor/settings", {retention_days: 0}); } catch (e) { monBadRetention = e.status === 400; }
  check("monitor retention rejects 0 (400)", monBadRetention);
  const monOff = await mockRequest("PUT", "/monitor/settings", {enabled: false});
  check("monitor toggle off saves", monOff.enabled === false, JSON.stringify(monOff && monOff.enabled));
  const monOn = await mockRequest("PUT", "/monitor/settings", {enabled: true, retention_days: 30});
  check("monitor toggle on + retention restore saves", monOn.enabled === true && monOn.retention_days === 30, JSON.stringify(monOn && {enabled: monOn.enabled, retention_days: monOn.retention_days}));
  // Manager holds no monitor:read and is not the main admin.
  await mockRequest("POST", "/auth/login", {email: "manager@demo.com"});
  let monMgr403 = false;
  try { await mockRequest("GET", "/monitor/status"); } catch (e) { monMgr403 = e.status === 403; }
  check("manager without monitor:read gets 403 on monitor status", monMgr403);
  let monMgrSettings403 = false;
  try { await mockRequest("PUT", "/monitor/settings", {enabled: false}); } catch (e) { monMgrSettings403 = e.status === 403; }
  check("manager cannot change monitor settings (403)", monMgrSettings403);
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});
  const monCleared = await mockRequest("POST", "/monitor/clear", {});
  check("monitor clear reports the cleared sample count", monCleared.cleared > 0, JSON.stringify(monCleared));
  const monAfterClear = await mockRequest("GET", "/monitor/status");
  check("monitor status is empty right after clear", monAfterClear.sample_count === 0 && monAfterClear.data_size_bytes === 0 && monAfterClear.latest === null, JSON.stringify(monAfterClear && {sample_count: monAfterClear.sample_count, latest: monAfterClear.latest}));
  const monHistAfterClear = await mockRequest("GET", `/monitor/history?from=${monNow - 3600}&to=${Math.floor(Date.now() / 1000)}`);
  check("monitor history is empty right after clear", Array.isArray(monHistAfterClear.points) && monHistAfterClear.points.length === 0, JSON.stringify(monHistAfterClear.points && monHistAfterClear.points.length));

  // WAF (waf round) — source guards (route, menu after monitor, i18n),
  // then the full mock contract: status/settings, lists CRUD +
  // import/export/clear, region, traffic, custom (+copy), blockade,
  // overview/realtime/attack-map/report, simulate, config round-trip.
  const wafPageSrc = fs.readFileSync(path.join(__dirname, "..", "src", "app", "admin", "(protected)", "waf", "page.js"), "utf8");
  const wafViewSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Waf.js"), "utf8");
  check("waf route is PermissionRoute waf:read", wafPageSrc.includes('permission="waf:read"') && wafPageSrc.includes('from "../../../../views/Waf"'));
  check("menu: WAF sits after System Monitor in Control Center", layoutSrc.indexOf('to: "/admin/monitor"') !== -1 && layoutSrc.indexOf('to: "/admin/monitor"') < layoutSrc.indexOf('to: "/admin/waf"') && layoutSrc.indexOf('to: "/admin/waf"') < layoutSrc.indexOf('to: "/admin/firewall"') && layoutSrc.includes('routes: ["/admin/monitor", "/admin/waf", "/admin/cron", "/admin/ftp", "/admin/ssl", "/admin/firewall"') && layoutSrc.includes('hasPermission("waf:read")') && layoutSrc.includes('t("nav.waf")'));
  check("waf i18n keys exist in en + fa", translationsSrc.includes('"nav.waf": "WAF"') && translationsSrc.includes('"roles.perm.wafRead": "View WAF"') && translationsSrc.includes('"roles.perm.wafRead": "مشاهده WAF"') && translationsSrc.includes('"waf.tabOverview": "Overview"') && translationsSrc.includes('"waf.tabOverview": "نمای کلی"') && translationsSrc.includes('"waf.tabAttackMap": "Attack Map"') && translationsSrc.includes('"waf.tabAttackMap": "نقشه حمله"') && translationsSrc.includes('"waf.tabGlobal": "سراسری"'));
  check("waf view wires status/settings and never imports demoData", wafViewSrc.includes('get("/waf/status")') && wafViewSrc.includes('put("/waf/settings"') && !wafViewSrc.includes("demoData"));
  const wafPermCatalog = await mockRequest("GET", "/roles/permissions");
  check("permissions catalog lists waf:read", wafPermCatalog.includes("waf:read"));
  const wafStatus = await mockRequest("GET", "/waf/status");
  check("waf status shape (enabled/geoip/log/interceptions/settings)", wafStatus.enabled === true && wafStatus.geoip_available === true && wafStatus.log_available === true && wafStatus.interceptions_total > 0 && wafStatus.requests_today > 0 && wafStatus.settings && wafStatus.settings.cc_rate_per_sec === 20 && wafStatus.settings.threat_categories.sqli === true, JSON.stringify(wafStatus && {enabled: wafStatus.enabled, interceptions_today: wafStatus.interceptions_today}));
  const wafSettings = await mockRequest("PUT", "/waf/settings", {cc_rate_per_sec: 25, sensitive_words: ["casino"]});
  check("waf settings update returns settings + apply ok", wafSettings.settings.cc_rate_per_sec === 25 && wafSettings.settings.sensitive_words.includes("casino") && wafSettings.apply.ok === true);
  await mockRequest("PUT", "/waf/settings", {cc_rate_per_sec: 20, sensitive_words: []});
  check("waf challenge status shape (stats + feeds)", wafStatus.challenge && wafStatus.challenge.stats.challenged_today > 0 && wafStatus.challenge.stats.passed_total > 0 && Array.isArray(wafStatus.challenge.feeds) && wafStatus.challenge.feeds.length === 4 && wafStatus.challenge.feeds.every((f) => f.name && f.available === true && f.entries > 0 && f.updated_at > 0), JSON.stringify(wafStatus.challenge));
  const wafChallenge = {...wafStatus.settings.challenge, cookie_hours: 48, sources: {...wafStatus.settings.challenge.sources, tor: false}};
  const wafChallengeSaved = await mockRequest("PUT", "/waf/settings", {challenge: wafChallenge});
  check("waf challenge settings persist nested object", wafChallengeSaved.settings.challenge.cookie_hours === 48 && wafChallengeSaved.settings.challenge.sources.tor === false && wafChallengeSaved.settings.challenge.sources.threat_feeds === true && wafChallengeSaved.apply.ok === true);
  await mockRequest("PUT", "/waf/settings", {challenge: wafStatus.settings.challenge});
  check("waf threat feeds carry last_attempt_at/last_error + next_update_at (daily 08:00)", !!wafStatus.next_update_at && !Number.isNaN(Date.parse(wafStatus.next_update_at)) && !!wafStatus.challenge.next_update_at && !Number.isNaN(Date.parse(wafStatus.challenge.next_update_at)), JSON.stringify(wafStatus.next_update_at));
  check("waf threat feed attempts simulated (Tor downloaded, no error)", wafStatus.challenge.feeds.every((f) => f.last_attempt_at && !Number.isNaN(Date.parse(f.last_attempt_at)) && f.last_error === null) && wafStatus.challenge.feeds.some((f) => f.name === "tor" && f.available === true), JSON.stringify(wafStatus.challenge.feeds));
  const wafFeedsUpdated = await mockRequest("POST", "/waf/threat-feeds/update", {});
  check("waf threat-feeds update-now mock succeeds with feeds + next_update_at", wafFeedsUpdated.ok === true && Array.isArray(wafFeedsUpdated.feeds) && wafFeedsUpdated.feeds.length === 4 && wafFeedsUpdated.feeds.every((f) => f.available === true && f.last_error === null && f.last_attempt_at) && !!wafFeedsUpdated.next_update_at, JSON.stringify(wafFeedsUpdated));
  const wafStatusAfterFeedUpdate = await mockRequest("GET", "/waf/status");
  check("waf status reflects manual feed update attempt", wafStatusAfterFeedUpdate.challenge.feeds.every((f) => Math.abs(Date.parse(f.last_attempt_at) - Date.now()) < 60000), JSON.stringify(wafStatusAfterFeedUpdate.challenge.feeds));
  const wafLists = await mockRequest("GET", "/waf/lists/ip-blacklist");
  check("waf ip-blacklist seeds entries", Array.isArray(wafLists.items) && wafLists.items.length >= 2 && wafLists.items[0].value && "end_value" in wafLists.items[0]);
  const wafAdded = await mockRequest("POST", "/waf/lists/ip-blacklist", {value: "203.0.113.99", remarks: "check-demo"});
  check("waf list add returns item + apply", wafAdded.item.value === "203.0.113.99" && wafAdded.apply.ok === true);
  let wafBadIp = false;
  try { await mockRequest("POST", "/waf/lists/ip-blacklist", {value: "not-an-ip!!"}); } catch (e) { wafBadIp = e.status === 400; }
  check("waf list add rejects an invalid IP (400)", wafBadIp);
  const wafImported = await mockRequest("POST", "/waf/lists/ua-blacklist/import", {text: "evilbot\nsqlmap\n"});
  check("waf list import counts added/skipped", wafImported.added === 1 && wafImported.skipped === 1, JSON.stringify(wafImported));
  const wafExported = await mockRequest("GET", "/waf/lists/ua-blacklist/export");
  check("waf list export returns text lines", typeof wafExported.text === "string" && wafExported.text.includes("evilbot"));
  const wafDeleted = await mockRequest("DELETE", `/waf/lists/ip-blacklist/${wafAdded.item.id}`);
  check("waf list delete ok", wafDeleted.ok === true && wafDeleted.apply.ok === true);
  const wafCleared = await mockRequest("POST", "/waf/lists/url-blacklist/clear", {});
  const wafUrlBlack = await mockRequest("GET", "/waf/lists/url-blacklist");
  check("waf list clear empties the list", wafCleared.ok === true && wafUrlBlack.items.length === 0);
  const wafCountries = await mockRequest("GET", "/waf/countries");
  check("waf countries list has code+name rows", wafCountries.items.length > 200 && wafCountries.items.some((c) => c.code === "IR" && c.name));
  const wafRegionAdd = await mockRequest("POST", "/waf/region", {country_code: "FR", status_code: 403, action: "intercept"});
  check("waf region add", wafRegionAdd.item.country_code === "FR" && wafRegionAdd.apply.ok === true);
  const wafRegionPut = await mockRequest("PUT", `/waf/region/${wafRegionAdd.item.id}`, {enabled: false, status_code: 404});
  check("waf region update", wafRegionPut.item.enabled === false && wafRegionPut.item.status_code === 404);
  const wafRegionDel = await mockRequest("DELETE", `/waf/region/${wafRegionAdd.item.id}`);
  check("waf region delete", wafRegionDel.ok === true);
  const wafTrafficAdd = await mockRequest("POST", "/waf/traffic", {name: "check_rule", url_pattern: "/api/", rate_per_sec: 15, action_status: 503});
  check("waf traffic add", wafTrafficAdd.item.name === "check_rule" && wafTrafficAdd.item.hits === 0);
  const wafTrafficPut = await mockRequest("PUT", `/waf/traffic/${wafTrafficAdd.item.id}`, {enabled: false});
  check("waf traffic toggle", wafTrafficPut.item.enabled === false);
  const wafTrafficDel = await mockRequest("DELETE", `/waf/traffic/${wafTrafficAdd.item.id}`);
  check("waf traffic delete", wafTrafficDel.ok === true);
  const wafCustomAdd = await mockRequest("POST", "/waf/custom", {name: "check_custom", action_status: 403, conditions: [{field: "header", operator: "contains", value: "evil", header_name: "X-Test"}]});
  check("waf custom add with header condition", wafCustomAdd.item.conditions[0].header_name === "X-Test");
  const wafCustomCopy = await mockRequest("POST", `/waf/custom/${wafCustomAdd.item.id}/copy`, {});
  check("waf custom copy", wafCustomCopy.item.name === "check_custom_copy" && wafCustomCopy.item.id !== wafCustomAdd.item.id);
  await mockRequest("DELETE", `/waf/custom/${wafCustomCopy.item.id}`);
  const wafCustomDel = await mockRequest("DELETE", `/waf/custom/${wafCustomAdd.item.id}`);
  check("waf custom delete", wafCustomDel.ok === true);
  const wafBlockade = await mockRequest("GET", "/waf/blockade?type=interception&date=all&page=1&per_page=10");
  check("waf blockade page shape", wafBlockade.items.length === 10 && wafBlockade.total > 100 && wafBlockade.items[0].ip && wafBlockade.items[0].reason && typeof wafBlockade.items[0].time === "number", JSON.stringify(wafBlockade && wafBlockade.total));
  const wafBlockadeIp = await mockRequest("GET", "/waf/blockade?type=ip_block&date=today&page=1&per_page=5");
  check("waf blockade ip_block filter", wafBlockadeIp.items.every((r) => ["ip_blacklist", "cc", "traffic"].includes(r.reason)));
  const wafBlockIp = await mockRequest("POST", "/waf/blockade/block-ip", {ip: "203.0.113.7"});
  const wafIpBlackAfter = await mockRequest("GET", "/waf/lists/ip-blacklist");
  check("waf blockade block-ip lands in the blacklist", wafBlockIp.ok === true && wafIpBlackAfter.items.some((i) => i.value === "203.0.113.7"));
  const wafWhiteUrl = await mockRequest("POST", "/waf/blockade/white-url", {url: "/api/tags"});
  check("waf blockade white-url ok", wafWhiteUrl.ok === true && wafWhiteUrl.apply.ok === true);
  const wafOverview = await mockRequest("GET", "/waf/overview?date=today");
  check("waf overview shape (trend/hourly/clients/status/ranking)", wafOverview.requests > 0 && wafOverview.malicious > 0 && wafOverview.trend.length === 48 && wafOverview.hourly_traffic.length === 24 && wafOverview.clients.length > 0 && wafOverview.status_codes.length > 0 && wafOverview.blocked_ranking.length > 0 && typeof wafOverview.requests_prev === "number");
  const wafRealtime = await mockRequest("GET", "/waf/realtime");
  check("waf realtime series (30 buckets each)", wafRealtime.qps.length === 30 && wafRealtime.traffic_kbps.length === 30 && wafRealtime.latency_ms.length === 30 && typeof wafRealtime.qps[0].v === "number");
  const wafAttack = await mockRequest("GET", "/waf/attack-map");
  check("waf attack-map shape (countries/attackers/totals/7d/types)", wafAttack.countries.length > 0 && wafAttack.top_attackers.length > 0 && wafAttack.top_attackers.length <= 20 && wafAttack.totals.total_blocks > 0 && wafAttack.blocked_7d.length === 7 && wafAttack.block_types.length > 0 && typeof wafAttack.qps_now === "number");
  const wafReport = await mockRequest("GET", "/waf/report?date=today");
  check("waf report shape (ip/uri/types/leaderboard + ratio)", wafReport.ip_report.length > 0 && wafReport.uri_report.length > 0 && wafReport.types.length > 0 && wafReport.leaderboard.length > 0 && wafReport.ip_report[0].ratio > 0 && wafReport.ip_report[0].ratio <= 1);
  const wafSimulate = await mockRequest("POST", "/waf/simulate", {});
  check("waf simulate blocks attacks and passes normal requests", wafSimulate.results.length >= 5 && wafSimulate.results.some((r) => r.blocked && r.reason === "sqli") && wafSimulate.results.some((r) => !r.blocked));
  const wafConfig = await mockRequest("GET", "/waf/export-config");
  check("waf export-config shape", wafConfig.config && wafConfig.config.settings && wafConfig.config.lists && Array.isArray(wafConfig.config.region));
  const wafImportConfig = await mockRequest("POST", "/waf/import-config", {config: wafConfig.config});
  check("waf import-config round-trip", wafImportConfig.ok === true && wafImportConfig.apply.ok === true);
  const wafRestore = await mockRequest("POST", "/waf/restore-defaults", {});
  const wafAfterRestore = await mockRequest("GET", "/waf/lists/url-blacklist");
  check("waf restore-defaults reseeds lists", wafRestore.ok === true && wafAfterRestore.items.length >= 2);
  // Manager holds no waf:read and is not the main admin.
  await mockRequest("POST", "/auth/login", {email: "manager@demo.com"});
  let wafMgr403 = false;
  try { await mockRequest("GET", "/waf/status"); } catch (e) { wafMgr403 = e.status === 403; }
  check("manager without waf:read gets 403 on waf status", wafMgr403);
  let wafMgrSettings403 = false;
  try { await mockRequest("PUT", "/waf/settings", {enabled: false}); } catch (e) { wafMgrSettings403 = e.status === 403; }
  check("manager cannot change waf settings (403)", wafMgrSettings403);
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});
  const wafClearLog = await mockRequest("POST", "/waf/blockade/clear-log", {});
  const wafBlockadeAfterClear = await mockRequest("GET", "/waf/blockade?type=interception&date=all&page=1&per_page=10");
  check("waf clear-log empties the blockade records", wafClearLog.ok === true && wafBlockadeAfterClear.total === 0, JSON.stringify(wafBlockadeAfterClear && wafBlockadeAfterClear.total));

  // Cron (cron round) — source guards (route, menu after WAF, i18n),
  // then the full mock contract: tasks CRUD + toggle + execute, logs,
  // schedule, script library, validation, manager 403s.
  const cronPageSrc = fs.readFileSync(path.join(__dirname, "..", "src", "app", "admin", "(protected)", "cron", "page.js"), "utf8");
  const cronViewSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "Cron.js"), "utf8");
  const cronTasksSrc = fs.readFileSync(path.join(__dirname, "..", "src", "views", "cron", "Tasks.js"), "utf8");
  check("cron route is PermissionRoute cron:read", cronPageSrc.includes('permission="cron:read"') && cronPageSrc.includes('from "../../../../views/Cron"'));
  check("menu: Cron sits after WAF in Control Center", layoutSrc.indexOf('to: "/admin/waf"') !== -1 && layoutSrc.indexOf('to: "/admin/waf"') < layoutSrc.indexOf('to: "/admin/cron"') && layoutSrc.indexOf('to: "/admin/cron"') < layoutSrc.indexOf('to: "/admin/firewall"') && layoutSrc.includes('routes: ["/admin/monitor", "/admin/waf", "/admin/cron", "/admin/ftp", "/admin/ssl", "/admin/firewall"') && layoutSrc.includes('hasPermission("cron:read")') && layoutSrc.includes('t("nav.cron")') && layoutSrc.includes("Clock"));
  check("cron i18n keys exist in en + fa", translationsSrc.includes('"nav.cron": "Cron"') && translationsSrc.includes('"nav.cron": "کرون"') && translationsSrc.includes('"roles.perm.cronRead": "View cron tasks"') && translationsSrc.includes('"roles.perm.cronRead": "مشاهده تسک‌های کرون"') && translationsSrc.includes('"cron.tabTasks": "Cron Tasks"') && translationsSrc.includes('"cron.tabTasks": "تسک‌های کرون"') && translationsSrc.includes('"cron.tabScheduling": "زمان‌بندی تسک"') && translationsSrc.includes('"cron.tabScripts": "کتابخانه اسکریپت"') && translationsSrc.includes('"cron.summary.daily": "هر روز ساعت {time}"'));
  check("cron views wire the endpoints and never import demoData", cronTasksSrc.includes('get("/cron/tasks")') && cronTasksSrc.includes('post("/cron/tasks"') && cronTasksSrc.includes("/toggle") && cronTasksSrc.includes("/execute") && cronTasksSrc.includes("/logs") && !cronViewSrc.includes("demoData") && !cronTasksSrc.includes("demoData"));
  const cronPermCatalog = await mockRequest("GET", "/roles/permissions");
  check("permissions catalog lists cron:read", cronPermCatalog.includes("cron:read"));
  const cronTasks = await mockRequest("GET", "/cron/tasks");
  check("cron tasks seed covers every type with cycle + next_run_at", Array.isArray(cronTasks.tasks) && cronTasks.tasks.length >= 5 && ["shell", "backup_database", "backup_directory", "access_url", "cut_log"].every((type) => cronTasks.tasks.some((task) => task.type === type)) && cronTasks.tasks.filter((task) => task.enabled).every((task) => task.next_run_at && task.cycle && task.cycle.kind) && cronTasks.tasks.some((task) => !task.enabled && task.next_run_at === null), JSON.stringify(cronTasks.tasks && cronTasks.tasks.length));
  const cronCreated = await mockRequest("POST", "/cron/tasks", {name: "check-demo task", type: "shell", enabled: true, cycle: {kind: "minutes", interval: 10, minute: null, hour: null, day_of_week: null, day_of_month: null}, execute_user: "lmp", script: "echo hi"});
  check("cron task create returns task + crontab_synced", cronCreated.task.name === "check-demo task" && cronCreated.crontab_synced === true && cronCreated.task.next_run_at, JSON.stringify(cronCreated.task && cronCreated.task.id));
  const cronDanger = await mockRequest("POST", "/cron/tasks", {name: "danger task", type: "shell", enabled: true, cycle: {kind: "daily", interval: null, minute: 0, hour: 4, day_of_week: null, day_of_month: null}, execute_user: "root", script: "shutdown -h now"});
  check("cron dangerous script warns but still saves", Array.isArray(cronDanger.warnings) && cronDanger.warnings.length === 1 && cronDanger.task.id, JSON.stringify(cronDanger.warnings));
  await mockRequest("DELETE", `/cron/tasks/${cronDanger.task.id}`);
  let cronBadCycle = false;
  try { await mockRequest("POST", "/cron/tasks", {name: "bad", type: "shell", cycle: {kind: "daily", minute: 99, hour: 1}, execute_user: "root", script: "echo"}); } catch (e) { cronBadCycle = e.status === 400; }
  check("cron task create rejects minute 99 (400)", cronBadCycle);
  let cronBadType = false;
  try { await mockRequest("POST", "/cron/tasks", {name: "bad", type: "nope", cycle: {kind: "daily", minute: 0, hour: 1}, execute_user: "root"}); } catch (e) { cronBadType = e.status === 400; }
  check("cron task create rejects unknown type (400)", cronBadType);
  const cronUpdated = await mockRequest("PUT", `/cron/tasks/${cronCreated.task.id}`, {name: "check-demo task v2", type: "access_url", enabled: true, cycle: {kind: "hourly", interval: null, minute: 15, hour: null, day_of_week: null, day_of_month: null}, execute_user: "lmp", url: "https://example.com/health", user_agent: "check-demo"});
  check("cron task update switches type + cycle", cronUpdated.task.name === "check-demo task v2" && cronUpdated.task.type === "access_url" && cronUpdated.task.cycle.kind === "hourly");
  const cronToggled = await mockRequest("POST", `/cron/tasks/${cronCreated.task.id}/toggle`, {enabled: false});
  check("cron toggle off clears next_run_at", cronToggled.task.enabled === false && cronToggled.task.next_run_at === null);
  await mockRequest("POST", `/cron/tasks/${cronCreated.task.id}/toggle`, {enabled: true});
  const cronExecuted = await mockRequest("POST", `/cron/tasks/${cronCreated.task.id}/execute`, {});
  check("cron execute starts", cronExecuted.ok === true && cronExecuted.started === true);
  const cronLogs = await mockRequest("GET", `/cron/tasks/${cronCreated.task.id}/logs`);
  check("cron execute lands a manual success log", cronLogs.logs.length >= 1 && cronLogs.logs[0].trigger === "manual" && cronLogs.logs[0].status === "success" && cronLogs.logs[0].exit_code === 0 && typeof cronLogs.logs[0].output_tail === "string", JSON.stringify(cronLogs.logs && cronLogs.logs[0]));
  const cronAfterExec = await mockRequest("GET", "/cron/tasks");
  const cronExecTask = cronAfterExec.tasks.find((task) => task.id === cronCreated.task.id);
  check("cron execute stamps last_run_at + last_status", !!cronExecTask.last_run_at && cronExecTask.last_status === "success");
  const cronClearedLogs = await mockRequest("DELETE", `/cron/tasks/${cronCreated.task.id}/logs`);
  const cronLogsAfterClear = await mockRequest("GET", `/cron/tasks/${cronCreated.task.id}/logs`);
  check("cron log clear empties the history", cronClearedLogs.ok === true && cronLogsAfterClear.logs.length === 0);
  const cronSchedule = await mockRequest("GET", "/cron/schedule");
  check("cron schedule lists enabled tasks soonest first", Array.isArray(cronSchedule.upcoming) && cronSchedule.upcoming.length >= 5 && cronSchedule.upcoming.every((row, i, rows) => i === 0 || rows[i - 1].next_run_at <= row.next_run_at) && cronSchedule.upcoming[0].task_id && cronSchedule.upcoming[0].name && cronSchedule.upcoming[0].type, JSON.stringify(cronSchedule.upcoming && cronSchedule.upcoming.length));
  const cronScripts = await mockRequest("GET", "/cron/scripts");
  check("cron script library seeds scripts", Array.isArray(cronScripts.scripts) && cronScripts.scripts.length >= 3 && cronScripts.scripts[0].content);
  const cronScriptCreated = await mockRequest("POST", "/cron/scripts", {name: "check script", description: "from check-demo", content: "echo check"});
  check("cron script create", cronScriptCreated.script.name === "check script" && cronScriptCreated.script.id);
  const cronScriptUpdated = await mockRequest("PUT", `/cron/scripts/${cronScriptCreated.script.id}`, {name: "check script v2", description: null, content: "echo check v2"});
  check("cron script update", cronScriptUpdated.script.name === "check script v2" && cronScriptUpdated.script.content === "echo check v2");
  const cronScriptDeleted = await mockRequest("DELETE", `/cron/scripts/${cronScriptCreated.script.id}`);
  check("cron script delete", cronScriptDeleted.ok === true);
  const cronDeleted = await mockRequest("DELETE", `/cron/tasks/${cronCreated.task.id}`);
  check("cron task delete ok + crontab_synced", cronDeleted.ok === true && cronDeleted.crontab_synced === true);
  let cronMissing404 = false;
  try { await mockRequest("GET", "/cron/tasks/999999/logs"); } catch (e) { cronMissing404 = e.status === 404; }
  check("cron logs for a missing task 404", cronMissing404);
  // Manager holds no cron:read and is not the main admin.
  await mockRequest("POST", "/auth/login", {email: "manager@demo.com"});
  let cronMgr403 = false;
  try { await mockRequest("GET", "/cron/tasks"); } catch (e) { cronMgr403 = e.status === 403; }
  check("manager without cron:read gets 403 on cron tasks", cronMgr403);
  let cronMgrCreate403 = false;
  try { await mockRequest("POST", "/cron/tasks", {name: "x", type: "shell", cycle: {kind: "daily", minute: 0, hour: 1}, execute_user: "root", script: "echo"}); } catch (e) { cronMgrCreate403 = e.status === 403; }
  check("manager cannot create cron tasks (403)", cronMgrCreate403);
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});

  // ---- FTP + FTPS (FTP round) -------------------------------------------
  const ftpStatus = await mockRequest("GET", "/ftp/status");
  check("ftp status running with accounts", ftpStatus.running === true && ftpStatus.accounts_count >= 3);
  const ftpAccounts = await mockRequest("GET", "/ftp/accounts");
  check("ftp accounts seeded", Array.isArray(ftpAccounts.accounts) && ftpAccounts.accounts.length >= 3);
  const ftpCreated = await mockRequest("POST", "/ftp/accounts", {username: "checkftp", password: "check-password-1", home_dir: null, quota_mb: 100, bandwidth_kbps: null, enabled: true});
  check("ftp account create + default home", ftpCreated.account.username === "checkftp" && ftpCreated.account.home_dir === "/home/ftp/checkftp");
  let ftpDup400 = false;
  try { await mockRequest("POST", "/ftp/accounts", {username: "checkftp", password: "check-password-1"}); } catch (e) { ftpDup400 = e.status === 400; }
  check("ftp duplicate username 400", ftpDup400);
  const ftpUpdated = await mockRequest("PUT", "/ftp/accounts/checkftp", {home_dir: "/home/ftp/checkftp", quota_mb: null, bandwidth_kbps: 256, enabled: false});
  check("ftp account update", ftpUpdated.account.quota_mb === null && ftpUpdated.account.enabled === false);
  const ftpPw = await mockRequest("POST", "/ftp/accounts/checkftp/password", {password: "new-password-2"});
  check("ftp password reset ok, no password echoed", ftpPw.ok === true && !JSON.stringify(ftpPw).includes("new-password-2"));
  const ftpStopped = await mockRequest("POST", "/ftp/service/stop", {});
  check("ftp service stop", ftpStopped.running === false);
  const ftpStarted = await mockRequest("POST", "/ftp/service/start", {});
  check("ftp service start", ftpStarted.running === true);
  const ftpSettings = await mockRequest("PUT", "/ftp/settings", {port: 21, passive_min_port: 39000, passive_max_port: 40000, max_clients: 50, ftps_enabled: true, force_tls: true});
  check("ftp settings save incl. FTPS", ftpSettings.settings.force_tls === true);
  const ftpSsl = await mockRequest("GET", "/ftp/ssl");
  check("ftp ssl letsencrypt status", ftpSsl.source === "letsencrypt" && ftpSsl.enabled === true && ftpSsl.days_left > 0 && ftpSsl.expired === false);
  let ftpSslBad400 = false;
  try { await mockRequest("POST", "/ftp/ssl/custom", {cert_pem: "nope", key_pem: "nope"}); } catch (e) { ftpSslBad400 = e.status === 400; }
  check("ftp ssl custom invalid PEM 400", ftpSslBad400);
  const ftpSslCustom = await mockRequest("POST", "/ftp/ssl/custom", {cert_pem: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----", key_pem: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----"});
  check("ftp ssl custom upload", ftpSslCustom.source === "custom" && !JSON.stringify(ftpSslCustom).includes("PRIVATE KEY"));
  const ftpSslDeleted = await mockRequest("DELETE", "/ftp/ssl/custom");
  check("ftp ssl custom delete clears FTPS", ftpSslDeleted.source === "none" && ftpSslDeleted.enabled === false);
  const ftpSslLe = await mockRequest("POST", "/ftp/ssl/use-letsencrypt", {});
  check("ftp ssl back to letsencrypt", ftpSslLe.source === "letsencrypt");
  const ftpLogs = await mockRequest("GET", "/ftp/logs?page=1&per_page=2&search=shopfiles");
  check("ftp logs paged + searched", ftpLogs.total >= 2 && ftpLogs.items.length === 2);
  const ftpAudit = await mockRequest("GET", "/audit-logs?scope=ftp&skip=0&limit=5");
  check("ftp audit scope rows", ftpAudit.total >= 4 && ftpAudit.items.every((l) => l.action.startsWith("ftp.")));
  const ftpDeleted = await mockRequest("DELETE", "/ftp/accounts/checkftp");
  check("ftp account delete", ftpDeleted.ok === true);
  const permList = await mockRequest("GET", "/roles/permissions");
  const permArr = Array.isArray(permList) ? permList : permList.permissions;
  check("ftp+ssl permissions catalogued", ["ftp:read", "ftp:create", "ftp:update", "ftp:delete", "ftp:service", "ftp:logs", "ssl:read", "ssl:apply", "ssl:settings"].every((p) => permArr.includes(p)));

  // ---- SSL (SSL round) ----------------------------------------------------
  const sslStatus = await mockRequest("GET", "/ssl/status");
  check("ssl status letsencrypt, future expiry", sslStatus.type === "letsencrypt" && sslStatus.days_left > 0 && sslStatus.expired === false && sslStatus.domain);
  const sslSettings = await mockRequest("PUT", "/ssl/settings", {auto_renew: true, force_https: true, hsts: true});
  check("ssl settings toggles", sslSettings.hsts === true && sslSettings.force_https === true);
  let sslBad400 = false;
  try { await mockRequest("POST", "/ssl/custom", {cert_pem: "nope", key_pem: "nope"}); } catch (e) { sslBad400 = e.status === 400; }
  check("ssl custom invalid PEM 400", sslBad400);
  const sslCustom = await mockRequest("POST", "/ssl/custom", {cert_pem: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----", key_pem: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----", chain_pem: null});
  check("ssl custom upload, key never echoed", sslCustom.type === "custom" && !JSON.stringify(sslCustom).includes("PRIVATE KEY"));
  const sslRenewed = await mockRequest("POST", "/ssl/renew", {});
  check("ssl renew", sslRenewed.ok === true && sslRenewed.days_left > 300);
  const sslLe = await mockRequest("POST", "/ssl/letsencrypt", {email: "admin@example.com"});
  check("ssl letsencrypt request", sslLe.type === "letsencrypt" && sslLe.days_left > 80);
  const sslAudit = await mockRequest("GET", "/audit-logs?scope=ssl&skip=0&limit=5");
  check("ssl audit scope rows", sslAudit.total >= 2 && sslAudit.items.every((l) => l.action.startsWith("ssl.")));
  // Manager holds neither ftp:read nor ssl:read.
  await mockRequest("POST", "/auth/login", {email: "manager@demo.com"});
  let ftpMgr403 = false;
  try { await mockRequest("GET", "/ftp/status"); } catch (e) { ftpMgr403 = e.status === 403; }
  check("manager without ftp:read gets 403", ftpMgr403);
  let sslMgr403 = false;
  try { await mockRequest("GET", "/ssl/status"); } catch (e) { sslMgr403 = e.status === 403; }
  check("manager without ssl:read gets 403", sslMgr403);
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});

  // ---- File Manager (مدیریت فایل round) -----------------------------------
  const fileRoots = await mockRequest("GET", "/files/roots");
  check("files roots include site root with public base",
        fileRoots.roots.some((r) => r.kind === "site" && r.public_base === "/") &&
        fileRoots.limits.max_upload_bytes > 0);
  const verifyFile = await mockRequest("POST", "/files/file",
        {root: "site", path: "", name: "27112110.txt"});
  check("files verification file created empty in site root",
        verifyFile.size === 0 && verifyFile.public_url === "/27112110.txt");
  const siteList = await mockRequest("GET", "/files/list?root=site&path=&page=1&per_page=50");
  check("files site root lists the verification file",
        siteList.entries.some((e) => e.name === "27112110.txt" && e.public_url === "/27112110.txt"));
  let sensitiveBlocked = false;
  try {
    await mockRequest("POST", "/files/file", {root: "site", path: "", name: ".env"});
  } catch (e) { sensitiveBlocked = !!(e.detail && e.detail.code === "sensitive_name"); }
  check("files sensitive name blocked in site root", sensitiveBlocked);
  const filesAudit = await mockRequest("GET", "/audit-logs?scope=files&skip=0&limit=10");
  check("files audit scope rows",
        filesAudit.total >= 4 && filesAudit.items.every((l) => l.action.startsWith("files.")));

  // ---- Jibit inquiry + feature switches (Jibit round) ---------------------
  const features0 = await mockRequest("GET", "/settings/features");
  check("features default on (ippanel + jibit)", features0.ippanel === true && features0.jibit === true);
  const jibitCfg = await mockRequest("GET", "/jibit/settings");
  check("jibit settings configured + masked, no raw keys",
        jibitCfg.configured === true && jibitCfg.enabled === true &&
        !JSON.stringify(jibitCfg).includes("demo-jibit-secret-key") &&
        !JSON.stringify(jibitCfg).includes("demo-jibit-api-key"));
  const jibitTest = await mockRequest("POST", "/jibit/settings/test", {});
  check("jibit connection test ok with balances", jibitTest.ok === true && jibitTest.balances.length === 2);
  const jibitBalances = await mockRequest("GET", "/jibit/balances");
  check("jibit balances PRF/POF", jibitBalances.balances.some((b) => b.balanceType === "PRF") && jibitBalances.balances.some((b) => b.balanceType === "POF"));
  const jibitUsage = await mockRequest("GET", "/jibit/reports/daily?yearMonthDay=040915");
  check("jibit daily usage report", jibitUsage.report[0].services.length >= 3);
  const jibitOps = {
    "identity.info": {nationalCode: "0012345678", birthDate: "13600331"},
    "identity.legal": {nationalCode: "14012463917"},
    "matching.nationalcode_mobile": {nationalCode: "0012345678", mobileNumber: "09123456789"},
    "postal.address": {code: "1234567890"},
  };
  let jibitOpsOk = 0;
  for (const [operation, params] of Object.entries(jibitOps)) {
    const r = await mockRequest("POST", "/jibit/query", {operation, params});
    if (r.operation === operation && r.result && r.track_id) jibitOpsOk += 1;
  }
  check("jibit only the 4 kept inquiry operations answer", jibitOpsOk === 4, String(jibitOpsOk));
  let jibitRemovedRejected = false;
  try { await mockRequest("POST", "/jibit/query", {operation: "cards.info", params: {number: "6037991234567890"}}); }
  catch (e) { jibitRemovedRejected = e.status === 400 && e.detail && e.detail.code === "invalid.operation"; }
  check("jibit removed operation rejected", jibitRemovedRejected);
  let jibitLegalGarbage = false;
  try { await mockRequest("POST", "/jibit/query", {operation: "identity.legal", params: {nationalCode: "14012463918"}}); }
  catch (e) { jibitLegalGarbage = e.status === 400; }
  check("jibit 11-digit legal id bad check digit rejected", jibitLegalGarbage);
  let jibitNameParam = false;
  try { await mockRequest("POST", "/jibit/query", {operation: "identity.info", params: {nationalCode: "0012345678", birthDate: "13600331", firstName: "علی"}}); }
  catch (e) { jibitNameParam = e.status === 400; }
  check("jibit identity name param rejected (deleted)", jibitNameParam);
  // Performed-inquiries history: seeded rows + the 4 queries above
  // (+1 rejected) were recorded; full values, no masking (Reza).
  const jibitHistory = await mockRequest("GET", "/jibit/history?per_page=5&page=1");
  check("jibit history lists performed inquiries paginated",
        jibitHistory.total >= 9 && jibitHistory.items.length === 5 &&
        jibitHistory.pages >= 2 && jibitHistory.admins.includes("demo@demo.com") &&
        !("result" in jibitHistory.items[0]));
  check("jibit history inputs full, not masked",
        JSON.stringify(jibitHistory).includes("0012345678") &&
        !JSON.stringify(jibitHistory).includes("••••"));
  const jibitHistoryFail = await mockRequest("GET", "/jibit/history?status=failure");
  check("jibit history failure filter",
        jibitHistoryFail.total >= 1 &&
        jibitHistoryFail.items.every((h) => h.status === "failure"));
  const jibitHistoryOp = await mockRequest("GET", "/jibit/history?operation=postal.address");
  check("jibit history operation filter",
        jibitHistoryOp.total >= 2 &&
        jibitHistoryOp.items.every((h) => h.operation === "postal.address"));
  const jibitHistoryDetail = await mockRequest(
      "GET", `/jibit/history/${jibitHistoryOp.items[0].id}`);
  check("jibit history detail full snapshot, not masked",
        jibitHistoryDetail.result &&
        JSON.stringify(jibitHistoryDetail).includes("1234567890") &&
        !JSON.stringify(jibitHistoryDetail).includes("••••"));
  // History edit (note only) + delete + delete-all (Reza 2026-12-15).
  const jibitNote = await mockRequest(
      "PATCH", `/jibit/history/${jibitHistoryDetail.id}`,
      {note: "یادداشت آزمایشی"});
  check("jibit history note edit", jibitNote.note === "یادداشت آزمایشی");
  const jibitNoteSearch = await mockRequest(
      "GET", "/jibit/history?search=" + encodeURIComponent("آزمایشی"));
  check("jibit history search finds note", jibitNoteSearch.total === 1);
  let jibitEditRecordRejected = false;
  try { await mockRequest("PATCH", `/jibit/history/${jibitHistoryDetail.id}`,
        {inputs: {code: "9999999999"}}); }
  catch (e) { jibitEditRecordRejected = e.status === 400; }
  check("jibit history record itself not editable", jibitEditRecordRejected);
  const jibitDeleted = await mockRequest(
      "DELETE", `/jibit/history/${jibitHistoryDetail.id}`);
  check("jibit history delete one", jibitDeleted.deleted === 1);
  let jibitDeletedGone = false;
  try { await mockRequest("GET", `/jibit/history/${jibitHistoryDetail.id}`); }
  catch (e) { jibitDeletedGone = e.status === 404; }
  check("jibit history deleted row gone", jibitDeletedGone);
  const jibitAudit = await mockRequest("GET", "/audit-logs?scope=jibit&skip=0&limit=5");
  check("jibit audit scope rows", jibitAudit.total >= 2 && jibitAudit.items.every((l) => l.action.startsWith("jibit.")));
  check("jibit permissions catalogued", ["jibit:read", "jibit:query"].every((p) => permArr.includes(p)));
  // Feature off: APIs refuse feature_disabled, settings stay reachable.
  await mockRequest("PUT", "/settings/features/jibit", {enabled: false});
  let jibitOff403 = false;
  try { await mockRequest("GET", "/jibit/balances"); } catch (e) { jibitOff403 = e.status === 403 && e.detail && e.detail.code === "feature_disabled"; }
  check("jibit off blocks balances 403 feature_disabled", jibitOff403);
  let jibitQueryOff403 = false;
  try { await mockRequest("POST", "/jibit/query", {operation: "postal.address", params: {code: "1234567890"}}); } catch (e) { jibitQueryOff403 = e.status === 403 && e.detail && e.detail.code === "feature_disabled"; }
  check("jibit off blocks query 403 feature_disabled", jibitQueryOff403);
  let jibitHistoryOff403 = false;
  try { await mockRequest("GET", "/jibit/history"); } catch (e) { jibitHistoryOff403 = e.status === 403 && e.detail && e.detail.code === "feature_disabled"; }
  check("jibit off blocks history 403 feature_disabled", jibitHistoryOff403);
  const jibitCfgOff = await mockRequest("GET", "/jibit/settings");
  check("jibit settings reachable while off, keys retained", jibitCfgOff.configured === true && jibitCfgOff.enabled === false);
  await mockRequest("PUT", "/settings/features/jibit", {enabled: true});
  const jibitBack = await mockRequest("GET", "/jibit/balances");
  check("jibit re-enabled restores balances", jibitBack.balances.length === 2);
  const jibitDeleteAll = await mockRequest("DELETE", "/jibit/history");
  const jibitHistoryAfterClear = await mockRequest("GET", "/jibit/history");
  check("jibit history delete all (main admin)",
        jibitDeleteAll.deleted >= 1 && jibitHistoryAfterClear.total === 0);
  // IPPanel off: addon APIs refuse, internal SMS balance does not.
  await mockRequest("PUT", "/settings/features/ippanel", {enabled: false});
  let ipOff403 = false;
  try { await mockRequest("GET", "/ippanel/numbers"); } catch (e) { ipOff403 = e.status === 403 && e.detail && e.detail.code === "feature_disabled"; }
  check("ippanel off blocks addon API 403 feature_disabled", ipOff403);
  const smsBalanceOff = await mockRequest("GET", "/sms/balance");
  check("ippanel off does not gate internal sms balance", smsBalanceOff && typeof smsBalanceOff === "object");
  await mockRequest("PUT", "/settings/features/ippanel", {enabled: true});
  // Non-main-admin cannot toggle.
  await mockRequest("POST", "/auth/login", {email: "manager@demo.com"});
  let toggleMgr403 = false;
  try { await mockRequest("PUT", "/settings/features/jibit", {enabled: false}); } catch (e) { toggleMgr403 = e.status === 403; }
  check("manager cannot toggle features", toggleMgr403);
  let jibitMgr403 = false;
  try { await mockRequest("GET", "/jibit/balances"); } catch (e) { jibitMgr403 = e.status === 403; }
  check("manager without jibit:read gets 403", jibitMgr403);
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});

  // Products round (2026-12-15): type/locks/periods/files/currency.
  const priced = await mockRequest("GET", "/products?has_periods=true");
  check("products has_periods filter", priced.length >= 2 && priced.every((p) => p.period_count > 0 && p.periods.length > 0), JSON.stringify(priced.map((p) => p.name)));
  const searched = await mockRequest("GET", "/products?search=cloudpanel");
  check("products text search", searched.length === 1 && searched[0].product_type === "license", JSON.stringify(searched.map((p) => p.name)));
  const newPeriod = await mockRequest("POST", "/products/3/periods", {cycle: "custom", duration_days: 45, price: 70000});
  check("product period create (custom days)", newPeriod.cycle === "custom" && newPeriod.duration_days === 45 && newPeriod.price === 70000, JSON.stringify(newPeriod));
  const periodList = await mockRequest("GET", "/products/3/periods");
  check("product period list", periodList.some((row) => row.id === newPeriod.id));
  await mockRequest("DELETE", `/products/3/periods/${newPeriod.id}`);
  const seedFiles = await mockRequest("GET", "/products/1/files");
  check("product version files seeded", seedFiles.length >= 1 && seedFiles[0].version_label === "1.2.0", JSON.stringify(seedFiles));
  const newFile = await mockRequest("POST", "/products/3/files", {version_label: "2.0.0", filename: "helpdesk-2.0.0.zip", size_bytes: 1024});
  check("product version file upload (metadata)", newFile.original_filename === "helpdesk-2.0.0.zip" && newFile.size_bytes === 1024, JSON.stringify(newFile));
  await mockRequest("DELETE", `/products/3/files/${newFile.id}`);
  let badFile400 = false;
  try { await mockRequest("POST", "/products/3/files", {version_label: "x", filename: "shell.php", size_bytes: 1}); } catch (e) { badFile400 = e.status === 400; }
  check("product version file rejects script types", badFile400);
  await mockRequest("PUT", "/settings/system_currency", {value: "rial"});
  const currencyNow = await mockRequest("GET", "/settings/system_currency");
  check("system currency setting", currencyNow.value === "rial", JSON.stringify(currencyNow));
  await mockRequest("PUT", "/settings/system_currency", {value: "toman"});
  // Manager (no products:pricing/files by default) sees no prices/files.
  await mockRequest("POST", "/auth/login", {email: "manager@demo.com"});
  const mgrProducts = await mockRequest("GET", "/products");
  check("manager sees period counts but no prices", mgrProducts.every((p) => p.periods.length === 0) && mgrProducts.some((p) => p.period_count > 0));
  let mgrFiles403 = false;
  try { await mockRequest("GET", "/products/1/files"); } catch (e) { mgrFiles403 = e.status === 403; }
  check("manager without products:files gets 403", mgrFiles403);
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});
  // ---- Customers (کاربران round) ------------------------------------------
  const custList = await mockRequest("GET", "/customers?skip=0&limit=10");
  check("customers seeded (4) with age + group name", custList.total === 4 && custList.items.length === 4 && custList.items.some((c) => c.age > 0) && custList.items.some((c) => c.group_name === "ویژه"), JSON.stringify(custList && custList.total));
  const custSearch = await mockRequest("GET", "/customers?search=" + encodeURIComponent("سارا"));
  check("customers search filters", custSearch.length === 1 && custSearch[0].full_name === "سارا محمدی");
  const custFilter = await mockRequest("GET", "/customers?status=suspended&mobile_verified=true");
  check("customers status+verified filters", custFilter.length === 1 && custFilter[0].shahkar_status === "not_matched");
  const custGroups = await mockRequest("GET", "/customers/groups");
  check("customer groups seeded with counts", custGroups.length === 2 && custGroups[0].customers_count >= 1);
  const custCreated = await mockRequest("POST", "/customers", {full_name: "کاربر آزمایشی", email: "check@example.com", mobile: "09123334444", national_code: "0499370899", permissions: {portal_login: true}});
  check("customer create", custCreated.id > 4 && custCreated.permissions.portal_login === true && custCreated.mobile_verified === false);
  let custDup409 = false;
  try { await mockRequest("POST", "/customers", {full_name: "تکراری", email: "check@example.com"}); } catch (e) { custDup409 = e.status === 409; }
  check("customer duplicate email 409", custDup409);
  const custUpdated = await mockRequest("PUT", `/customers/${custCreated.id}`, {status: "inactive", father_name: "پدر"});
  check("customer update", custUpdated.status === "inactive" && custUpdated.father_name === "پدر");
  const custPostal = await mockRequest("POST", "/customers/postal-lookup", {postal_code: "1234567890"});
  check("customer postal lookup maps address", custPostal.address.province === "تهران" && custPostal.address.plaque === "۱۲");
  await mockRequest("POST", `/customers/${custCreated.id}/mobile/send-otp`, {});
  let custOtpBad = false;
  try { await mockRequest("POST", `/customers/${custCreated.id}/mobile/confirm`, {code: "000000"}); } catch (e) { custOtpBad = e.status === 400; }
  check("customer OTP wrong code 400", custOtpBad);
  const custOtpOk = await mockRequest("POST", `/customers/${custCreated.id}/mobile/confirm`, {code: "123456"});
  check("customer OTP confirm + Shahkar matched", custOtpOk.customer.mobile_verified === true && custOtpOk.shahkar.status === "matched");
  await mockRequest("POST", `/customers/${custCreated.id}/email/send`, {});
  const custEmailOk = await mockRequest("POST", `/customers/${custCreated.id}/email/confirm`, {code: "123456"});
  check("customer email confirm", custEmailOk.customer.email_verified === true);
  const custPw = await mockRequest("POST", `/customers/${custCreated.id}/password`, {new_password: "new-password-1"});
  check("customer password change, never echoed", custPw.has_password === true && !JSON.stringify(custPw).includes("new-password-1"));
  const custTotp = await mockRequest("POST", `/customers/${custCreated.id}/2fa/setup`, {});
  check("customer 2FA setup secret + QR", !!custTotp.secret && custTotp.qr_data_url.startsWith("data:image/png"));
  const custTotpOn = await mockRequest("POST", `/customers/${custCreated.id}/2fa/enable`, {code: "123456"});
  check("customer 2FA enable + backup codes", custTotpOn.customer.totp_enabled === true && custTotpOn.backup_codes.length === 8);
  const custTotpOff = await mockRequest("POST", `/customers/${custCreated.id}/2fa/disable`, {});
  check("customer 2FA disable", custTotpOff.customer.totp_enabled === false);
  check("customers permissions catalogued", ["customers:read", "customers:create", "customers:update", "customers:delete", "customers:verify"].every((perm) => permArr.includes(perm)));
  const custSettings = await mockRequest("GET", "/settings");
  check("customer SMS settings seeded", custSettings.customer_sms_text.includes("%code%"));
  const custEmailCfg = await mockRequest("GET", "/settings/email-config");
  check("customer email template present", !!custEmailCfg.templates.customer_email_verification);
  const custDeleted = await mockRequest("DELETE", `/customers/${custCreated.id}`);
  check("customer delete", custDeleted.message.includes("deleted"));
  const custLegalList = await mockRequest("GET", "/customers?customer_type=legal");
  check("customers legal type filter + company seed", custLegalList.length === 1 && custLegalList[0].company_name === "شرکت نمونه" && custLegalList[0].company_state === "فعال");
  const custLegalLookup = await mockRequest("POST", "/customers/legal-lookup", {legal_national_code: "10300000001"});
  check("customer legal lookup maps company", custLegalLookup.active === true && custLegalLookup.company.company_name === "شرکت نمونه" && custLegalLookup.company.economic_code === "411234567890");
  // Provenance: without a recorded lookup a legal create is
  // rejected even with a hand-typed «فعال» state; after a lookup the
  // state comes from the lookup (a hand-typed «منحل شده» is ignored).
  let custLegalNoLookup = false;
  try {
    await mockRequest("POST", "/customers", {full_name: "نماینده", customer_type: "legal", legal_national_code: "10300000002", economic_code: "411234567892", company_name: "شرکت بدون استعلام", company_state: "فعال"});
  } catch (e) { custLegalNoLookup = e.status === 400 && e.message.includes("استعلام"); }
  check("customer legal create without lookup rejected", custLegalNoLookup);
  const custLegalCreated = await mockRequest("POST", "/customers", {full_name: "نماینده شرکت", customer_type: "legal", legal_national_code: "10300000001", economic_code: "411234567891", company_name: "شرکت آزمایشی", company_state: "منحل شده"});
  check("customer legal create state from lookup, not body", custLegalCreated.customer_type === "legal" && custLegalCreated.company_name === "شرکت آزمایشی" && custLegalCreated.company_state === "فعال" && !!custLegalCreated.company_checked_at);
  await mockRequest("DELETE", `/customers/${custLegalCreated.id}`);
  // Manager holds no customers:* permission (default none).
  await mockRequest("POST", "/auth/login", {email: "manager@demo.com"});
  let custMgr403 = false;
  try { await mockRequest("GET", "/customers"); } catch (e) { custMgr403 = e.status === 403; }
  check("manager without customers:read gets 403", custMgr403);

  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});
  // Tickets round: departments + tickets CRUD/thread/stats/permissions.
  const depts = await mockRequest("GET", "/departments");
  check("departments seeded bilingual with counts", depts.length === 3 && depts[0].name_fa && depts[0].ticket_count === 2, JSON.stringify(depts.length));
  const activeDepts = await mockRequest("GET", "/departments?active_only=true");
  check("active departments filter", activeDepts.length === 2);
  const ticketStats = await mockRequest("GET", "/tickets/stats");
  check("ticket stats", ticketStats.total === 3 && ticketStats.open === 1 && ticketStats.unread === 1 && ticketStats.urgent_open === 1, JSON.stringify(ticketStats));
  const ticketList = await mockRequest("GET", "/tickets?skip=0&limit=100&status=open");
  check("ticket list filter + pagination shape", ticketList.total === 1 && ticketList.items[0].id === 1);
  const newTicket = await mockRequest("POST", "/tickets", {subject: "Demo ticket", message: "Hello", customer_name: "Demo Customer", department_id: 1});
  check("ticket create defaults to department priority", newTicket.priority === "high" && newTicket.messages.length === 1, JSON.stringify(newTicket.priority));
  const note = await mockRequest("POST", `/tickets/${newTicket.id}/messages`, {body: "internal", is_internal_note: true, notify_sms: true});
  check("internal note has no notification", note.is_internal_note === true && note.notification_status === null);
  const reply = await mockRequest("POST", `/tickets/${newTicket.id}/messages`, {body: "answer", notify_email: true});
  check("reply notify without contact recorded", reply.notification_status === "email:no_contact", JSON.stringify(reply.notification_status));
  const afterReply = await mockRequest("GET", `/tickets/${newTicket.id}`);
  check("reply moves ticket to answered", afterReply.status === "answered" && afterReply.messages.length === 3);
  const att = await mockRequest("POST", `/tickets/${newTicket.id}/attachments`, {filename: "note.txt", size_bytes: 10, message_id: reply.id});
  check("demo attachment metadata stored", att.filename === "note.txt" && att.message_id === reply.id);
  let badAtt = false;
  try { await mockRequest("POST", `/tickets/${newTicket.id}/attachments`, {filename: "evil.svg", size_bytes: 10}); } catch (e) { badAtt = e.status === 400; }
  check("demo attachment type rejected", badAtt);
  await mockRequest("PUT", `/tickets/${newTicket.id}`, {status: "closed"});
  let closedReply = false;
  try { await mockRequest("POST", `/tickets/${newTicket.id}/messages`, {body: "late"}); } catch (e) { closedReply = e.status === 400; }
  check("closed ticket reply rejected", closedReply);
  await mockRequest("DELETE", `/tickets/${newTicket.id}`);
  let deptGuard = false;
  try { await mockRequest("DELETE", "/departments/1"); } catch (e) { deptGuard = e.status === 400; }
  check("department with tickets delete guard", deptGuard);
  check("ticket permissions catalogued", ["tickets:read", "tickets:create", "tickets:reply", "tickets:update", "tickets:delete", "departments:read", "departments:write", "departments:delete"].every((p) => permArr.includes(p)));
  await mockRequest("POST", "/auth/login", {email: "viewer@demo.com"});
  let viewerTickets403 = false;
  try { await mockRequest("GET", "/tickets"); } catch (e) { viewerTickets403 = e.status === 403; }
  check("viewer without tickets:read gets 403", viewerTickets403);
  await mockRequest("POST", "/auth/login", {email: "demo@demo.com"});

  // Finance round: orders/invoices/transactions/reports.
  const finOrders = await mockRequest("GET", "/orders?skip=0&limit=50");
  check("finance orders seeded with totals", finOrders.length >= 2 && finOrders.some((o) => o.total === 135000), JSON.stringify(finOrders.map((o) => o.total)));
  const finOrder = await mockRequest("POST", "/orders", {customer_id: 1, items: [{product_name: "خدمت", quantity: 1, unit_price: 100000}]});
  check("finance direct order group discount", finOrder.status === "pending" && finOrder.total === 90000, JSON.stringify(finOrder.total));
  const finPaid = await mockRequest("POST", `/orders/${finOrder.id}/mark-paid`);
  check("finance order mark paid", finPaid.payment_status === "paid");
  const finServices = await mockRequest("GET", "/customer-services?customer_id=1");
  check("finance services provisioned", finServices.length >= 2, JSON.stringify(finServices.length));
  const finInvoice = await mockRequest("POST", "/invoices", {order_id: finOrder.id, kind: "official"});
  check("finance official invoice VAT", finInvoice.vat_amount === 9000 && finInvoice.total === 99000, JSON.stringify(finInvoice));
  const finTx = await mockRequest("POST", "/transactions", {kind: "income", amount: 99000, customer_id: 1, order_id: finOrder.id});
  check("finance transaction created", finTx.amount === 99000);
  const finReport = await mockRequest("GET", "/financial-reports?granularity=month");
  check("finance shamsi report", finReport.totals.paid_amount >= 99000 && finReport.rows.length >= 1, JSON.stringify(finReport.totals));
  check("finance permissions catalogued", ["orders:read", "invoices:create", "finance:write", "reports:read"].every((p) => permArr.includes(p)));

  // Clarity round: snippet paste extracts the ID, public config
  // carries it (configured state), junk is rejected, clearing works.
  const claritySnippet = '<script type="text/javascript">'
    + '(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};'
    + 't=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;'
    + 'y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})'
    + '(window, document, "clarity", "script", "abcd1234ef");</script>';
  const claritySaved = await mockRequest("PUT", "/analytics/clarity/settings",
    {clarity_project_id: claritySnippet});
  check("clarity snippet extracts project id",
    claritySaved.clarity_project_id === "abcd1234ef",
    JSON.stringify(claritySaved));
  const clarityCfg = await mockRequest("GET", "/public/analytics/config");
  check("clarity public config carries saved id",
    clarityCfg.clarity_project_id === "abcd1234ef",
    JSON.stringify(clarityCfg.clarity_project_id));
  let clarityBad = false;
  try {
    await mockRequest("PUT", "/analytics/clarity/settings",
      {clarity_project_id: "not a clarity id!"});
  } catch (e) { clarityBad = e.status === 400; }
  check("clarity junk rejected", clarityBad);
  const clarityCleared = await mockRequest("PUT", "/analytics/clarity/settings",
    {clarity_project_id: ""});
  check("clarity clearing turns it off",
    clarityCleared.clarity_project_id === "");
  check("clarity demo token seeded configured",
    clarityCleared.clarity_token_configured === true);
  const clarityInsights = await mockRequest("GET",
    "/analytics/clarity/insights?days=3");
  check("clarity demo insights show metrics",
    clarityInsights.code === "ok"
    && clarityInsights.metrics.some((m) => m.metricName === "Traffic")
    && clarityInsights.metrics.some((m) => m.metricName === "PopularPages"),
    JSON.stringify(clarityInsights.code));
  const clarityTokenCleared = await mockRequest("PUT",
    "/analytics/clarity/settings",
    {clarity_project_id: "", clarity_api_token: "__CLEAR__"});
  check("clarity token clearing works",
    clarityTokenCleared.clarity_token_configured === false);
  const clarityNoToken = await mockRequest("GET",
    "/analytics/clarity/insights?days=3");
  check("clarity insights missing-token state",
    clarityNoToken.code === "missing_token");

  console.log(`\n${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("check-demo crashed:", err);
  process.exit(1);
});
