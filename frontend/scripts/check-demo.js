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
// v3.0.36: demoData imports the shared all-true animation-parts
// default — resolve it from animationSettings.js (single source of
// truth) instead of hard-coding it here.
const animSrc = fs.readFileSync(path.join(__dirname, "..", "src", "animationSettings.js"), "utf8");
const animKeysMatch = animSrc.match(/ANIMATION_PART_KEYS = \[([\s\S]*?)\];/);
const animKeys = animKeysMatch ? [...animKeysMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
const animDefaults = Object.fromEntries(animKeys.map((k) => [k, true]));
src = src.replace(/^import \{DEFAULT_ANIMATION_PARTS\} from "\.\.\/animationSettings";.*$/m, `const DEFAULT_ANIMATION_PARTS = ${JSON.stringify(animDefaults)};`);
src = src.replace(/^export \{DEMO_MODE\};.*$/m, "");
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

  // 1. Seed versions bumped to 3.0.39
  const settings = await mockRequest("GET", "/settings");
  check("seed app_version is 3.0.39", settings.app_version === "3.0.39", JSON.stringify(settings.app_version));
  check("seed latest_version is 3.0.39", settings.latest_version === "3.0.39", JSON.stringify(settings.latest_version));
  check("seed branding settings present", settings.site_name === "License Manager Pro" && settings.logo_url === "./logo.svg", JSON.stringify(settings.site_name));
  // v3.0.20: the per-language names are NOT seeded (mirroring the
  // backend) — the branding endpoint falls back to the custom legacy
  // name, else the per-language defaults.
  check("seed carries no per-language panel names (backend parity)", settings.site_name_fa === undefined && settings.site_name_en === undefined, JSON.stringify({fa: settings.site_name_fa, en: settings.site_name_en}));
  const seedBranding = await mockRequest("GET", "/auth/branding");
  check("public branding serves both per-language names", seedBranding.site_name_fa === "لایسنس منیجر پرو" && seedBranding.site_name_en === "LicenseManagerPro" && seedBranding.site_name === "License Manager Pro", JSON.stringify(seedBranding));

  // 1b. v3.0.6: "/api/..." callers must hit the bare-path routes — the
  // router used to compare the raw path, so GET /api/captcha/config
  // 404'd on every login-page load ("Demo API has no route"). The public
  // config must return type/model and never the secret key.
  const pubCaptcha = await mockRequest("GET", "/api/captcha/config");
  check("GET /api/captcha/config routes (bare-path fix) + no secret", pubCaptcha && typeof pubCaptcha.type === "string" && typeof pubCaptcha.model === "string" && !("secret_key" in pubCaptcha), JSON.stringify(pubCaptcha));
  const pubCaptchaBare = await mockRequest("GET", "/captcha/config");
  check("GET /captcha/config (bare) agrees", pubCaptchaBare && pubCaptchaBare.type === pubCaptcha.type && pubCaptchaBare.model === pubCaptcha.model, JSON.stringify(pubCaptchaBare));

  // 2. Seed counts kept: 3 products / 8 licenses / 4 role users
  const productsAll = await mockRequest("GET", "/products");
  check("seed has 3 products", Array.isArray(productsAll) && productsAll.length === 3, JSON.stringify(productsAll && productsAll.length));
  const licensesAll = await mockRequest("GET", "/licenses?filter=all");
  check("seed has 8 licenses", Array.isArray(licensesAll) && licensesAll.length === 8, JSON.stringify(licensesAll && licensesAll.length));
  const usersAll = await mockRequest("GET", "/users");
  check("seed has 4 users", Array.isArray(usersAll) && usersAll.length === 4, JSON.stringify(usersAll && usersAll.length));

  // 3. Pagination: products first page
  const p1 = await mockRequest("GET", "/products?skip=0&limit=2");
  check("products page 1: 2 items, total 3", p1.items && p1.items.length === 2 && p1.total === 3, JSON.stringify(p1));
  // 4. Pagination: products second page
  const p2 = await mockRequest("GET", "/products?skip=2&limit=2");
  check("products page 2: 1 item, total 3", p2.items && p2.items.length === 1 && p2.total === 3, JSON.stringify(p2));
  // 5. Pagination: licenses full page
  const l1 = await mockRequest("GET", "/licenses?filter=all&skip=0&limit=10");
  check("licenses page 1: 8 items, total 8", l1.items && l1.items.length === 8 && l1.total === 8, JSON.stringify(l1 && l1.total));
  // 6. Pagination: licenses second slice
  const l2 = await mockRequest("GET", "/licenses?filter=all&skip=5&limit=5");
  check("licenses skip=5 limit=5: 3 items, total 8", l2.items && l2.items.length === 3 && l2.total === 8, JSON.stringify(l2 && l2.items && l2.items.length));
  // 7. Pagination: api-keys shape
  const k1 = await mockRequest("GET", "/api-keys?skip=0&limit=2");
  check("api-keys page 1: 2 keys, total 3", k1.api_keys && k1.api_keys.length === 2 && k1.total === 3, JSON.stringify(k1));
  // 8. Pagination: users
  const u1 = await mockRequest("GET", "/users?skip=0&limit=10");
  check("users page 1: 4 items, total 4", u1.items && u1.items.length === 4 && u1.total === 4, JSON.stringify(u1 && u1.total));

  // 9. Audit logs seeded with the full contract shape: 5 legacy rows +
  // 11 per-channel send rows (v3.0 per-channel logs), 16 total.
  const a1 = await mockRequest("GET", "/audit-logs?skip=0&limit=10");
  const row = a1.items && a1.items[0];
  const shapeOk = row && ["id", "actor_email", "action", "entity", "entity_id", "details", "created_at"].every((f) => f in row);
  const allShapeOk = (a1.items || []).every((r) => ["id", "actor_email", "action", "entity", "entity_id", "details", "created_at"].every((f) => f in r));
  check("audit logs seeded (16 rows: 5 legacy + 11 channel) with contract fields", a1.items && a1.items.length === 10 && a1.total === 16 && shapeOk && allShapeOk, JSON.stringify(a1 && a1.total));
  // 9b. Channel filter separates the streams (v3.0 per-channel logs).
  const aEmail = await mockRequest("GET", "/audit-logs?channel=email&skip=0&limit=50");
  check("audit logs channel=email returns only email rows", aEmail.items && aEmail.items.length > 0 && aEmail.items.every((r) => (r.action || "").startsWith("notify.email_")), JSON.stringify(aEmail && aEmail.total));
  const aSms = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=50");
  check("audit logs channel=sms returns only sms rows", aSms.items && aSms.items.length > 0 && aSms.items.every((r) => (r.action || "").startsWith("notify.sms_")), JSON.stringify(aSms && aSms.total));
  // 10. Audit logs: entity filter
  const aLic = await mockRequest("GET", "/audit-logs?entity=license&skip=0&limit=10");
  check("audit logs entity=license filters", aLic.items && aLic.items.length > 0 && aLic.items.every((r) => r.entity === "license"), JSON.stringify(aLic && aLic.total));
  // 11. Audit logs: actor filter
  const aMgr = await mockRequest("GET", "/audit-logs?actor=manager@demo.com&skip=0&limit=10");
  check("audit logs actor filter matches", aMgr.items && aMgr.items.length === 1 && aMgr.items[0].actor_email === "manager@demo.com", JSON.stringify(aMgr && aMgr.total));

  // 12. Mutation appends product.create
  const before = (await mockRequest("GET", "/audit-logs?skip=0&limit=1")).total;
  const createdProduct = await mockRequest("POST", "/products", {name: "AuditTest", billing_cycles: ["monthly"]});
  const afterCreate = await mockRequest("GET", "/audit-logs?skip=0&limit=1");
  check("product create appends audit row", afterCreate.total === before + 1 && afterCreate.items[0].action === "product.create" && afterCreate.items[0].entity_id === createdProduct.id, JSON.stringify(afterCreate.items && afterCreate.items[0]));

  // 13. Mutation appends license.create — the notify() path appends
  // notify.email_sent rows AFTER the license.create row, so the create row
  // is no longer the newest; it must still be present, and the notify row
  // for the event must exist too.
  const createdLicense = await mockRequest("POST", "/licenses", {product_id: 1, billing_cycle: "annual", owner_email: "audit@example.com"});
  const afterLic = await mockRequest("GET", "/audit-logs?skip=0&limit=5");
  const licRow = (afterLic.items || []).find((r) => r.action === "license.create" && r.entity_id === createdLicense.id);
  const licNotify = (afterLic.items || []).find((r) => r.action === "notify.email_sent" && r.details && r.details.event === "license_created");
  check("license create appends audit row", !!licRow, JSON.stringify(afterLic.items && afterLic.items[0]));
  check("license create triggers email notify row", !!licNotify, JSON.stringify(afterLic.items && afterLic.items.map((r) => r.action)));

  // 14. Mutation appends license.delete
  await mockRequest("DELETE", `/licenses/${createdLicense.id}`);
  const afterDel = await mockRequest("GET", "/audit-logs?skip=0&limit=1");
  check("license delete appends audit row", afterDel.items[0].action === "license.delete" && afterDel.items[0].entity_id === createdLicense.id, JSON.stringify(afterDel.items && afterDel.items[0]));

  // 15. Mutation appends setting.update
  await mockRequest("PUT", "/settings/daily_request_limit", {value: "200"});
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

  // 17. Backward compat: no skip/limit -> plain array
  const licPlain = await mockRequest("GET", "/licenses?filter=all");
  check("licenses without pagination still returns a plain array", Array.isArray(licPlain), typeof licPlain);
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

  // 20. v2.2: 14-day trend (estimated MRR removed in v3.0.0 — not a
  // financial system, so the summary carries counts only).
  const summary = await mockRequest("GET", "/dashboard/summary");
  check("dashboard summary has counts, no estimated_mrr", typeof summary.activeLicenses === "number" && typeof summary.inactiveLicenses === "number" && !("estimated_mrr" in summary), JSON.stringify(summary));
  const trend = await mockRequest("GET", "/dashboard/license-trend?days=14");
  check("license trend returns 14 points summing to 5", trend.points && trend.points.length === 14 && trend.points.reduce((a, p) => a + p.count, 0) === 5, JSON.stringify(trend.points && trend.points.reduce((a, p) => a + p.count, 0)));

  // 21. v2.2: notifications seeded (3) + license/user creates appended two
  // more in checks 13 and 16, so 5 total / 4 unread at this point.
  const notes = await mockRequest("GET", "/notifications?limit=10");
  check("notifications seeded + appended (5 total, 4 unread)", notes.total === 5 && notes.unread === 4, JSON.stringify(notes.total));
  await mockRequest("POST", "/licenses", {product_id: 1, billing_cycle: "annual"});
  const notes2 = await mockRequest("GET", "/notifications?limit=10");
  check("license create appends a notification", notes2.total === 6 && notes2.unread === 5, JSON.stringify(notes2.total));
  const readAll = await mockRequest("POST", "/notifications/read-all", {});
  check("read-all marks all read", readAll.message === "5 notification(s) marked as read", JSON.stringify(readAll.message));

  // 22. v2.2: blacklist blocks validate, CIDR included
  await mockRequest("POST", "/blacklist", {type: "ip", value: "203.0.213.0/24", reason: "demo"});
  const licList = await mockRequest("GET", "/licenses?filter=all");
  const blocked = await mockRequest("POST", "/licenses/validate", {key: licList[0].key, ip: "203.0.213.99"});
  check("blacklisted CIDR IP fails validation", blocked.valid === false && blocked.detail === "blocked: blacklisted", JSON.stringify(blocked));
  const clean = await mockRequest("POST", "/licenses/validate", {key: licList[0].key, ip: "198.51.100.7"});
  check("clean IP still validates", clean.valid === true, JSON.stringify(clean.valid));
  const bl = await mockRequest("GET", "/blacklist?type=ip");
  check("blacklist list returns the entry", Array.isArray(bl) && bl.length === 1, JSON.stringify(bl && bl.length));

  // 23. v2.3: downloads + versions (10 modules, direct GitHub release URLs)
  const downloads = await mockRequest("GET", "/downloads");
  check("downloads lists all 10 modules", Array.isArray(downloads) && downloads.length === 10 && downloads.some((d) => d.id === "whmcs") && downloads.some((d) => d.id === "odoo"), JSON.stringify(downloads && downloads.length));
  const whmcsDl = downloads.find((d) => d.id === "whmcs");
  check("download URL is the direct GitHub release asset for v3.0.39", whmcsDl.download_url === "https://github.com/rzatkv/LicenseManagerPro/releases/download/v3.0.39/licensemanagerpro-whmcs-3.0.39.zip", whmcsDl.download_url);
  const versions = await mockRequest("GET", "/downloads/versions");
  check("downloads versions returns all 10 modules at 3.0.39", versions.whmcs && versions.whmcs.local === "3.0.39" && versions.odoo && versions.odoo.latest === "3.0.39", JSON.stringify(versions.whmcs));

  // 24. v2.3: update-check (demo is up to date) + staged update shape
  const upd = await mockRequest("GET", "/system/update-check");
  check("update-check reports up to date in demo", upd.update_available === false && upd.current_version === "3.0.39", JSON.stringify(upd));
  const staged = await mockRequest("POST", "/system/update", {});
  check("update returns staged shape", staged.staged === true && staged.next_step === "bash scripts/update.sh", JSON.stringify(staged));

  // 25. v2.2: reissue + activations (product 3 has max_reissues 1)
  const lic3 = (await mockRequest("GET", "/licenses?filter=all")).find((l) => l.product_id === 3);
  const oldKey = lic3.key;
  const reissued = await mockRequest("POST", `/licenses/${lic3.id}/reissue`, {});
  check("reissue replaces the key and bumps reissue_count", reissued.key !== oldKey && reissued.reissue_count === 1, JSON.stringify(reissued.reissue_count));
  let reissueBlocked = false;
  try { await mockRequest("POST", `/licenses/${lic3.id}/reissue`, {}); } catch (e) { reissueBlocked = e.status === 400; }
  check("second reissue is blocked by max_reissues=1", reissueBlocked);
  const act = await mockRequest("POST", `/licenses/${lic3.id}/activations`, {fingerprint: "fp-check-demo-1", label: "demo-box"});
  check("activation created", act && act.fingerprint === "fp-check-demo-1", JSON.stringify(act && act.fingerprint));
  const acts = await mockRequest("GET", `/licenses/${lic3.id}/activations`);
  check("activations list returns the record", Array.isArray(acts) && acts.length >= 1, JSON.stringify(acts && acts.length));
  await mockRequest("DELETE", `/licenses/${lic3.id}/activations/${act.id}`);
  const actsAfter = await mockRequest("GET", `/licenses/${lic3.id}/activations`);
  check("activation delete frees the slot", Array.isArray(actsAfter) && !actsAfter.some((a) => a.id === act.id), JSON.stringify(actsAfter && actsAfter.length));

  // 26. v2.3: global search
  const searchProducts = await mockRequest("GET", "/search?q=cloudpanel");
  check("search finds the CloudPanel product", searchProducts.products && searchProducts.products.length === 1 && searchProducts.products[0].title === "CloudPanel Pro", JSON.stringify(searchProducts.products));
  const searchEmpty = await mockRequest("GET", "/search?q=");
  check("empty search returns empty groups", searchEmpty.licenses.length === 0 && searchEmpty.products.length === 0 && searchEmpty.users.length === 0, JSON.stringify(searchEmpty));
  const searchLic = await mockRequest("GET", "/search?q=cpn-");
  check("search finds licenses by key prefix", searchLic.licenses.length >= 1 && searchLic.licenses[0].type === "license", JSON.stringify(searchLic.licenses.length));

  // 27. v2.3: roles CRUD + delete guards
  const roles = await mockRequest("GET", "/roles");
  check("roles seed has the 4 built-ins", Array.isArray(roles) && roles.length === 4 && roles.every((r) => r.is_builtin), JSON.stringify(roles && roles.length));
  const perms = await mockRequest("GET", "/roles/permissions");
  check("permissions list includes roles:write", Array.isArray(perms) && perms.includes("roles:write"), JSON.stringify(perms));
  let builtinDelBlocked = false;
  try { await mockRequest("DELETE", "/roles/1"); } catch (e) { builtinDelBlocked = e.status === 400; }
  check("built-in role cannot be deleted", builtinDelBlocked);
  const customRole = await mockRequest("POST", "/roles", {name: "Auditor", permissions: ["audit:read", "downloads:read"]});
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

  // 30. v2.3: API keys are prefix-only; create/rotate show the secret once
  const keys = await mockRequest("GET", "/api-keys?skip=0&limit=10");
  check("api-keys list exposes prefix only (no full secret)", keys.api_keys.every((k) => k.key.length === 12 && !("_secret" in k) && k.plain_key === null), JSON.stringify(keys.api_keys.map((k) => k.key)));
  const moduleKey = await mockRequest("POST", "/api-keys", {scopes: ["module"], expires_in_days: 30, access_rights: ["create_license"]});
  check("module key created with plain_key shown once", moduleKey.plain_key && moduleKey.plain_key.startsWith("lmp_") && moduleKey.key === moduleKey.plain_key.slice(0, 12), JSON.stringify(moduleKey.key));
  let badExpiryRejected = false;
  try { await mockRequest("POST", "/api-keys", {scopes: ["module"], expires_in_days: 45}); } catch (e) { badExpiryRejected = e.status === 400; }
  check("module key with a non-allowed expiry is rejected", badExpiryRejected);
  const rotated = await mockRequest("POST", `/api-keys/${moduleKey.id}/rotate`, {});
  check("rotation returns a new secret once", rotated.plain_key && rotated.plain_key !== moduleKey.plain_key && rotated.key === rotated.plain_key.slice(0, 12), JSON.stringify(rotated.key));
  await mockRequest("DELETE", `/api-keys/${moduleKey.id}`);

  // 31. v2.3: billing-cycle sync on create + renew; unknown cycle 422
  const syncLic = await mockRequest("POST", "/licenses", {product_id: 2, billing_cycle: "biennial", owner_email: "sync@example.com"});
  check("license created with a synced cycle follows it", syncLic && syncLic.billing_cycle === "biennial" && syncLic.expires_at !== null, JSON.stringify(syncLic && syncLic.billing_cycle));
  const syncedProduct = (await mockRequest("GET", "/products?slug=crm-suite"))[0];
  check("product gains the synced cycle", syncedProduct.billing_cycles.includes("biennial"), JSON.stringify(syncedProduct.billing_cycles));
  let unknownCycleRejected = false;
  try { await mockRequest("POST", "/licenses", {product_id: 2, billing_cycle: "triennial"}); } catch (e) { unknownCycleRejected = e.status === 422; }
  check("unknown billing cycle is rejected with 422", unknownCycleRejected);
  const renewed = await mockRequest("POST", `/licenses/${syncLic.id}/renew?billing_cycle=quarterly`, {});
  check("renew with a new cycle follows it and syncs the product", renewed.billing_cycle === "quarterly", JSON.stringify(renewed.billing_cycle));
  const syncedProduct2 = (await mockRequest("GET", "/products?slug=crm-suite"))[0];
  check("product gains the renewed cycle too", syncedProduct2.billing_cycles.includes("quarterly"), JSON.stringify(syncedProduct2.billing_cycles));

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
  // v3.0.36: per-admin animation parts (animation_parts) — the
  // backdrop, the login page and Settings > Animation share it.
  // v3.0.39 (animation scope): the seeded scope is "global", so the
  // GET returns the shared global parts, NOT the personal stored
  // dict — a personal PUT is stored but hidden until the scope
  // flips to per_admin, and a global PUT changes what everyone
  // sees. Both configs survive a scope flip.
  const animSeed = await mockRequest("GET", "/users/me/preferences");
  check("animation scope seeds global", animSeed.preferences && animSeed.preferences.animation_scope === "global", JSON.stringify(animSeed.preferences && animSeed.preferences.animation_scope));
  check("animation_parts seeds all 14 parts on", animSeed.preferences && animSeed.preferences.animation_parts && Object.keys(animSeed.preferences.animation_parts).length === 14 && Object.values(animSeed.preferences.animation_parts).every((v) => v === true), JSON.stringify(animSeed.preferences && animSeed.preferences.animation_parts));
  const animSaved = await mockRequest("PUT", "/users/me/preferences", {key: "animation_parts", value: {snow: false, aurora: false}});
  check("animation_parts PUT persists a partial dict", animSaved.preferences && animSaved.preferences.animation_parts && animSaved.preferences.animation_parts.snow === false && animSaved.preferences.animation_parts.aurora === false, JSON.stringify(animSaved.preferences));
  const animReadGlobal = await mockRequest("GET", "/users/me/preferences");
  check("animation_parts personal PUT is hidden in global mode", animReadGlobal.preferences && animReadGlobal.preferences.animation_parts && animReadGlobal.preferences.animation_parts.snow === true && animReadGlobal.preferences.animation_parts.aurora === true, JSON.stringify(animReadGlobal.preferences));
  const globalSaved = await mockRequest("PUT", "/settings/animation_parts_global", {key: "animation_parts_global", value: JSON.stringify({snow: false})});
  check("animation_parts_global PUT stores the shared set", globalSaved && globalSaved.value && JSON.parse(globalSaved.value).snow === false, JSON.stringify(globalSaved && globalSaved.value));
  const animReadGlobal2 = await mockRequest("GET", "/users/me/preferences");
  check("animation_parts_global PUT is reflected in the effective GET", animReadGlobal2.preferences && animReadGlobal2.preferences.animation_parts && animReadGlobal2.preferences.animation_parts.snow === false && animReadGlobal2.preferences.animation_parts.aurora === true, JSON.stringify(animReadGlobal2.preferences));
  const scopeSaved = await mockRequest("PUT", "/settings/animation_scope", {key: "animation_scope", value: "per_admin"});
  check("animation_scope PUT flips to per_admin", scopeSaved && scopeSaved.value === "per_admin", JSON.stringify(scopeSaved && scopeSaved.value));
  const animRead = await mockRequest("GET", "/users/me/preferences");
  check("animation_parts round-trips in per_admin mode", animRead.preferences && animRead.preferences.animation_parts && animRead.preferences.animation_parts.snow === false && animRead.preferences.animation_parts.aurora === false, JSON.stringify(animRead.preferences));
  let animBadKey = false;
  try { await mockRequest("PUT", "/users/me/preferences", {key: "animation_parts", value: {fog: true}}); } catch (e) { animBadKey = e.status === 400; }
  check("animation_parts PUT rejects an unknown key", animBadKey);
  let animBadValue = false;
  try { await mockRequest("PUT", "/users/me/preferences", {key: "animation_parts", value: {snow: "off"}}); } catch (e) { animBadValue = e.status === 400; }
  check("animation_parts PUT rejects a non-bool value", animBadValue);
  let scopeBad = false;
  try { await mockRequest("PUT", "/settings/animation_scope", {key: "animation_scope", value: "everyone"}); } catch (e) { scopeBad = e.status === 400; }
  check("animation_scope PUT rejects an unknown scope", scopeBad);
  // Flip back to global: the global set (snow off, aurora on) is
  // restored and the personal dict (aurora off) is hidden again;
  // flip once more to per_admin and the personal values come back —
  // both configs are preserved across flips.
  await mockRequest("PUT", "/settings/animation_scope", {key: "animation_scope", value: "global"});
  const animBackGlobal = await mockRequest("GET", "/users/me/preferences");
  check("flipping back to global restores the global set", animBackGlobal.preferences && animBackGlobal.preferences.animation_scope === "global" && animBackGlobal.preferences.animation_parts.snow === false && animBackGlobal.preferences.animation_parts.aurora === true, JSON.stringify(animBackGlobal.preferences));
  await mockRequest("PUT", "/settings/animation_scope", {key: "animation_scope", value: "per_admin"});
  const animBackPersonal = await mockRequest("GET", "/users/me/preferences");
  check("flipping to per_admin again restores the personal set", animBackPersonal.preferences && animBackPersonal.preferences.animation_parts.snow === false && animBackPersonal.preferences.animation_parts.aurora === false, JSON.stringify(animBackPersonal.preferences));
  // Restore the seeded state for the checks that follow: personal
  // parts all on, global parts all on, scope global.
  await mockRequest("PUT", "/users/me/preferences", {key: "animation_parts", value: animDefaults});
  await mockRequest("PUT", "/settings/animation_parts_global", {key: "animation_parts_global", value: JSON.stringify(animDefaults)});
  await mockRequest("PUT", "/settings/animation_scope", {key: "animation_scope", value: "global"});
  const actTrend = await mockRequest("GET", "/dashboard/activations-trend?days=14");
  check("activations trend returns 14 points", actTrend.points && actTrend.points.length === 14, JSON.stringify(actTrend.points && actTrend.points.length));
  const whStats = await mockRequest("GET", "/dashboard/webhook-stats");
  // Seeded with 2 deliveries; license creates in earlier checks append
  // more, so assert the running total and the 100% success rate.
  check("webhook stats track all deliveries with 100% success", whStats.total >= 2 && whStats.success === whStats.total && whStats.success_rate === 100 && whStats.by_event["license.created"].total >= 1, JSON.stringify(whStats));

  // 33. v3.0.23: panel news — the mock mirrors the repo-root news.json.
  const news = await mockRequest("GET", "/news");
  check("news returns the 37 seeded items", Array.isArray(news.items) && news.items.length === 37, JSON.stringify(news.items && news.items.length));
  check("news first item is the v3.0.39 release note, both languages", news.items[0].id === "v339-release" && news.items[0].title.en.includes("3.0.39") && news.items[0].title.fa.length > 0 && news.items[0].body.en.length > 0 && news.items[0].body.fa.length > 0, JSON.stringify(news.items[0] && news.items[0].id));

  // 34. v3.0.7: editable notification texts + IPPanel pattern codes.
  const texts0 = await mockRequest("GET", "/settings/notification-texts");
  check("notification texts default to the hardcoded output", texts0.license_created.sms === "{title}: {message}" && texts0.license_created.telegram === "{title}\n{message}" && Object.keys(texts0).length === 8, JSON.stringify(texts0.license_created));
  const texts1 = await mockRequest("PUT", "/settings/notification-texts", {license_created: {sms: "Key {license_key} for {product_name} — {title}"}});
  check("edited notification text persists", texts1.license_created.sms === "Key {license_key} for {product_name} — {title}" && texts1.license_created.telegram === "{title}\n{message}", JSON.stringify(texts1.license_created));
  let badTextRejected = false;
  try { await mockRequest("PUT", "/settings/notification-texts", {no_such_event: {sms: "x"}}); } catch (e) { badTextRejected = e.status === 400; }
  check("notification texts reject an unknown event", badTextRejected);
  // Edited text is actually used: enable SMS for license_created and
  // create a license — the demo audit row must carry the rendered text.
  await mockRequest("PUT", "/settings/notification-channels", {license_created: {email: true, sms: true, telegram: false}});
  const textLic = await mockRequest("POST", "/licenses", {product_id: 1, billing_cycle: "annual", owner_email: "text@example.com"});
  const smsRows = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=5");
  const smsRow = (smsRows.items || []).find((r) => r.action === "notify.sms_sent" && r.details && r.details.event === "license_created");
  check("edited SMS text is sent (demo log carries the rendered text)", !!smsRow && smsRow.details.text === `Key ${textLic.key} for ${textLic.product} — License created` && smsRow.details.mode === "webservice", JSON.stringify(smsRow && smsRow.details));
  // Patterns: defaults empty, PUT persists, unknown event rejected.
  const pats0 = await mockRequest("GET", "/settings/notification-patterns");
  check("ippanel patterns default to empty", Object.values(pats0).every((v) => v === "") && Object.keys(pats0).length === 8, JSON.stringify(pats0));
  const pats1 = await mockRequest("PUT", "/settings/notification-patterns", {license_created: "lic-new"});
  check("pattern code persists", pats1.license_created === "lic-new" && pats1.user_created === "", JSON.stringify(pats1));
  let badPatternRejected = false;
  try { await mockRequest("PUT", "/settings/notification-patterns", {no_such_event: "x"}); } catch (e) { badPatternRejected = e.status === 400; }
  check("pattern codes reject an unknown event", badPatternRejected);
  // Pattern path: activate IPPanel, create another license — the demo
  // audit row must record mode=pattern with the code + params.
  await mockRequest("PUT", "/settings/sms-config", {active_provider: "ippanel", providers: {ippanel: {api_key: "demo-key", sender: "+9810001234"}}});
  const patLic = await mockRequest("POST", "/licenses", {product_id: 1, billing_cycle: "annual", owner_email: "pattern@example.com"});
  const smsRows2 = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=5");
  const patRow = (smsRows2.items || []).find((r) => r.action === "notify.sms_sent" && r.details && r.details.event === "license_created" && r.details.mode === "pattern");
  check("pattern code sends via pattern (demo log records mode + code + params)", !!patRow && patRow.details.pattern_code === "lic-new" && patRow.details.params && patRow.details.params.license_key === patLic.key && patRow.details.params.product_name === patLic.product, JSON.stringify(patRow && patRow.details));
  // Test-send exercises the pattern path for the tested event.
  const patTest = await mockRequest("POST", "/sms/test", {to: "+989121234567", event: "license_created"});
  check("sms test with a pattern event reports mode=pattern", patTest.sent === true && patTest.mode === "pattern" && patTest.event === "license_created", JSON.stringify(patTest));
  const freeTest = await mockRequest("POST", "/sms/test", {to: "+989121234567", event: "user_created"});
  check("sms test without a pattern reports mode=webservice", freeTest.sent === true && freeTest.mode === "webservice" && freeTest.event === "user_created", JSON.stringify(freeTest));

  // 35. v3.0.9: notification template variables — %var% aliases,
  // %client% derivation, unknown placeholders stay literal (demo mock
  // mirrors the backend shared renderer). The pattern code for
  // license_created is cleared first so the sends take the free-text
  // path again.
  await mockRequest("PUT", "/settings/notification-patterns", {license_created: ""});
  await mockRequest("PUT", "/settings/notification-texts", {license_created: {sms: "%client% عزیز: %license%"}});
  const varLic = await mockRequest("POST", "/licenses", {product_id: 1, billing_cycle: "annual", owner_email: "ali.rezaei@example.com"});
  const varRows = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=5");
  const varRow = (varRows.items || []).find((r) => r.action === "notify.sms_sent" && r.details && r.details.event === "license_created" && r.details.text === `ali.rezaei عزیز: ${varLic.key}`);
  check("SMS %client%/%license% render from the owner email", !!varRow && varRow.details.mode === "webservice", JSON.stringify(varRow && varRow.details));
  await mockRequest("PUT", "/settings/notification-texts", {license_created: {sms: "Hi {nope} %nope% {{nope}}"}});
  await mockRequest("POST", "/licenses", {product_id: 1, billing_cycle: "annual", owner_email: "lit@example.com"});
  const litRows = await mockRequest("GET", "/audit-logs?channel=sms&skip=0&limit=5");
  const litRow = (litRows.items || []).find((r) => r.action === "notify.sms_sent" && r.details && r.details.event === "license_created" && r.details.text === "Hi {nope} %nope% {{nope}}");
  check("unknown placeholders stay literal in all three syntaxes", !!litRow && litRow.details.mode === "webservice", JSON.stringify(litRow && litRow.details));

  // 36. v3.0.15: IPPanel demo mocks — the full /api/ippanel/* surface.
  const ipPatterns = await mockRequest("GET", "/ippanel/patterns?page=1&per_page=10");
  check("ippanel patterns seeded (2)", ipPatterns.items && ipPatterns.items.length === 2 && ipPatterns.total === 2 && ipPatterns.items[0].code === "lic-new", JSON.stringify(ipPatterns && ipPatterns.total));
  const newPattern = await mockRequest("POST", "/ippanel/patterns", {description: "Demo pattern", message: "Hi {code}", variable: ["code"]});
  check("ippanel pattern create returns a code", newPattern && typeof newPattern.code === "string" && newPattern.state === "pending", JSON.stringify(newPattern && newPattern.code));
  const gotPattern = await mockRequest("GET", `/ippanel/patterns/${newPattern.code}`);
  check("ippanel pattern get by code", gotPattern && gotPattern.code === newPattern.code, JSON.stringify(gotPattern && gotPattern.code));
  const updPattern = await mockRequest("PUT", `/ippanel/patterns/${newPattern.code}`, {description: "Demo pattern v2"});
  check("ippanel pattern update persists", updPattern && updPattern.description === "Demo pattern v2", JSON.stringify(updPattern && updPattern.description));
  const delPattern = await mockRequest("DELETE", `/ippanel/patterns/${newPattern.code}`);
  check("ippanel pattern delete works", delPattern && delPattern.deleted === true, JSON.stringify(delPattern));
  let pattern404 = false;
  try { await mockRequest("GET", `/ippanel/patterns/${newPattern.code}`); } catch (e) { pattern404 = e.status === 404; }
  check("deleted ippanel pattern 404s", pattern404);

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
  const provinces = await mockRequest("GET", "/ippanel/send/provinces");
  check("ippanel provinces lookup returns 5", Array.isArray(provinces) && provinces.length === 5, JSON.stringify(provinces && provinces.length));
  const counties = await mockRequest("GET", "/ippanel/send/counties?province_id=1");
  check("ippanel counties lookup follows province", Array.isArray(counties) && counties.length === 2, JSON.stringify(counties && counties.length));
  const v2counts = await mockRequest("GET", "/ippanel/send/v2/counts?province_id=1");
  check("ippanel v2 counts returns a count", v2counts && typeof v2counts.count === "number", JSON.stringify(v2counts));
  const jobCats = await mockRequest("GET", "/ippanel/send/jobs/categories");
  check("ippanel job categories seeded (3)", Array.isArray(jobCats) && jobCats.length === 3, JSON.stringify(jobCats && jobCats.length));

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
  const assigned = await mockRequest("POST", "/ippanel/numbers/assign", {number: "+9810001234", target_user: "demo", send: true, gets: true});
  check("ippanel number assign works", assigned && assigned.assigned === true && assigned.assigned_to === "demo", JSON.stringify(assigned));
  const unassigned = await mockRequest("POST", "/ippanel/numbers/unassign", {number: "+9810001234"});
  check("ippanel number unassign works", unassigned && unassigned.unassigned === true, JSON.stringify(unassigned));

  const exists = await mockRequest("POST", "/ippanel/users/check-exist", {user_name: "demo"});
  check("ippanel check-exist finds the demo user", exists && exists.exists === true, JSON.stringify(exists));
  const notExists = await mockRequest("POST", "/ippanel/users/check-exist", {user_name: "nobody"});
  check("ippanel check-exist reports a free name", notExists && notExists.exists === false, JSON.stringify(notExists));
  const shown = await mockRequest("GET", "/ippanel/users/show?user_id=1");
  check("ippanel show user returns the demo user", shown && shown.user_name === "demo", JSON.stringify(shown && shown.user_name));
  const tree = await mockRequest("GET", "/ippanel/users/parents-tree?user_id=1");
  check("ippanel parents tree returns the root parent", tree && Array.isArray(tree.parents) && tree.parents[0].user_name === "root", JSON.stringify(tree));
  const docs = await mockRequest("GET", "/ippanel/users/documents");
  check("ippanel documents seeded (2)", Array.isArray(docs) && docs.length === 2, JSON.stringify(docs && docs.length));
  const newUser = await mockRequest("POST", "/ippanel/users", {user_name: "demo2", password: "secret123", national_code: "0012345678", mobile_number: "+989120000000", birth_date: "1990-01-01", acl_id: 1});
  check("ippanel user create works", newUser && newUser.user_name === "demo2" && !("password" in newUser), JSON.stringify(newUser && newUser.id));
  const updUser = await mockRequest("PUT", "/ippanel/users", {user_id: newUser.id, company: "Demo Co 2"});
  check("ippanel user update persists", updUser && updUser.company === "Demo Co 2", JSON.stringify(updUser && updUser.company));

  const pkgs = await mockRequest("GET", "/ippanel/packages?page=1&per_page=10");
  check("ippanel packages seeded (2)", pkgs.items && pkgs.items.length === 2 && pkgs.items[0].name === "Starter", JSON.stringify(pkgs && pkgs.total));

  // The account-auth + tariff routes are deleted: the mock must 404 them,
  // while show + documents keep working (Users "show user" still needs it).
  let deletedAuthGone = false;
  try { await mockRequest("POST", "/ippanel/auth/login", {username: "demo", password: "secret"}); } catch (e) { deletedAuthGone = e.status === 404; }
  check("ippanel deleted auth route is gone (404)", deletedAuthGone);
  let deletedTariffGone = false;
  try { await mockRequest("GET", "/ippanel/users/tariff"); } catch (e) { deletedTariffGone = e.status === 404; }
  check("ippanel deleted tariff route is gone (404)", deletedTariffGone);
  // Tab strip + documents-only section (no dropdown, no auth/my-info cards).
  const ippanelSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "Ippanel.js"), "utf8");
  const ippanelCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Ippanel.css"), "utf8");
  check("ippanel tab strip replaces the dropdown (overflow chevron, active tab kept visible)",
    ippanelSrc.includes("IppanelTabStrip") && !ippanelSrc.includes('from "../components/TabDropdown"') && ippanelSrc.includes("ChevronDown") && ippanelSrc.includes("ippanel-tab-overflow") && ippanelSrc.includes("hiddenIds") && ippanelCss.includes(".ippanel-tab {") && ippanelCss.includes("flex-shrink: 0"));
  check("ippanel account section is documents-only (no auth/my-info/tariff)",
    ippanelSrc.includes("DocumentsSection") && !ippanelSrc.includes("AccountSection") && !ippanelSrc.includes("/ippanel/auth/") && !ippanelSrc.includes("/ippanel/users/tariff") && !ippanelSrc.includes("ippanel.myInfo") && !ippanelSrc.includes("ippanel.section.account") && ippanelSrc.includes('id: "documents"'));

  const ticket = await mockRequest("POST", "/ippanel/tickets", {subject: "Demo ticket", category_id: 1, description: "Demo issue"});
  check("ippanel ticket create works", ticket && ticket.status === "open", JSON.stringify(ticket && ticket.id));
  const tickets = await mockRequest("GET", "/ippanel/tickets?page=1&per_page=10");
  check("ippanel tickets list the new ticket first", tickets.items && tickets.items[0].id === ticket.id && tickets.total === 3, JSON.stringify(tickets && tickets.total));
  const shownTicket = await mockRequest("GET", `/ippanel/tickets/show?ticket_id=${ticket.id}`);
  check("ippanel ticket show works", shownTicket && shownTicket.subject === "Demo ticket", JSON.stringify(shownTicket && shownTicket.id));
  const replied = await mockRequest("POST", "/ippanel/tickets/interaction", {ticket_id: ticket.id, description: "We are on it."});
  check("ippanel ticket reply appends an interaction", replied && replied.interactions.length === 1 && replied.status === "answered", JSON.stringify(replied && replied.interactions));

  const group = await mockRequest("POST", "/ippanel/drafts/groups", {title: "Demo group"});
  check("ippanel draft group create works", group && group.title === "Demo group", JSON.stringify(group && group.id));
  const draft = await mockRequest("POST", "/ippanel/drafts", {draft_group_id: group.id, message: "Demo draft text"});
  check("ippanel draft create works", draft && draft.message === "Demo draft text", JSON.stringify(draft && draft.id));
  const drafts = await mockRequest("GET", `/ippanel/drafts?draft_group_id=${group.id}`);
  check("ippanel drafts list per group", drafts.items && drafts.items.length === 1, JSON.stringify(drafts && drafts.total));
  const updDraft = await mockRequest("PUT", "/ippanel/drafts", {draft_id: draft.id, message: "Demo draft v2"});
  check("ippanel draft update persists", updDraft && updDraft.message === "Demo draft v2", JSON.stringify(updDraft && updDraft.message));
  await mockRequest("POST", "/ippanel/drafts/delete", {draft_ids: [draft.id]});
  const draftsAfter = await mockRequest("GET", `/ippanel/drafts?draft_group_id=${group.id}`);
  check("ippanel draft delete works", draftsAfter.total === 0, JSON.stringify(draftsAfter && draftsAfter.total));
  await mockRequest("POST", "/ippanel/drafts/groups/delete", {draft_group_id: group.id});
  const groupsAfter = await mockRequest("GET", "/ippanel/drafts/groups");
  check("ippanel draft group delete works", Array.isArray(groupsAfter) && groupsAfter.length === 2, JSON.stringify(groupsAfter && groupsAfter.length));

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

  // v3.0.17: forgot password is a popup, not an inline form, and the
  // animated backdrop is mounted app-wide. Static source checks — the
  // modal behaviour itself is covered by the Playwright script
  // (verify-v317.cjs), which drives the real demo build.
  const loginSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "Login.js"), "utf8");
  check("Login renders the forgot form in the shared Modal", loginSrc.includes('from "../components/Modal"') && loginSrc.includes("<Modal open={showForgot}"));
  check("Login has no inline forgot-password block", !loginSrc.includes("{showForgot &&"));
  check("forgot popup closes and resets its form", loginSrc.includes("closeForgotModal") && loginSrc.includes("onClose={closeForgotModal}"));
  const appSrc = fs.readFileSync(path.join(__dirname, "..", "src", "App.js"), "utf8");
  check("App mounts the animated backdrop", appSrc.includes('from "./components/AppBackdrop"') && appSrc.includes("<AppBackdrop />"));
  const backdropCss = fs.readFileSync(path.join(__dirname, "..", "src", "components", "AppBackdrop.css"), "utf8");
  // v3.0.25: every backdrop keyframe must animate transform/opacity
  // only. Keyframe blocks are extracted by brace counting — a range
  // slice would also catch the element rules between keyframes, which
  // legitimately set top/left/width/height for positioning.
  const keyframeBlock = (css, name) => {
    const start = css.indexOf(`@keyframes ${name}`);
    if (start === -1) return null;
    const open = css.indexOf("{", start);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") { depth--; if (depth === 0) return css.slice(start, i + 1); }
    }
    return null;
  };
  // v3.0.27: sun-pulse (DOM sun) is back — the moon/sun live in the
  // top band as DOM elements now (the SVG-strip attempt sat behind
  // the widgets) — and lowsun-pulse is gone with the SVG low sun.
  // The rule is transform/opacity ONLY, so an opacity-only keyframe
  // (star-twinkle) passes too.
  const backdropKeyframes = ["scene-sway", "sun-spin", "sun-pulse", "star-twinkle", "cloud-drift", "particle-fall", "snow-sway", "leaf-tumble", "rain-fall", "wind-blow", "aurora-sweep-1", "aurora-sweep-2", "aurora-sweep-3", "aurora-sweep-4", "aurora-billow-1", "aurora-billow-2", "aurora-billow-3", "aurora-billow-4"];
  const keyframesTransformOnly = backdropKeyframes.every((name) => {
    const block = keyframeBlock(backdropCss, name);
    return !!block && (block.includes("transform:") || block.includes("opacity:")) && !/left\s*:|top\s*:|width\s*:|height\s*:/.test(block);
  });
  check("backdrop keyframes animate transform only", keyframesTransformOnly);
  // v3.0.32 (user 2026-12-03 16:36): tree sway is ONE rotation about
  // the trunk base — no translate, or the planted base slides and
  // the canopy shears off the trunk. The trunk/canopy keyframes are
  // gone with the two-group bend; the amplitude lives in --sway-deg.
  const swayBlock = keyframeBlock(backdropCss, "scene-sway");
  check("tree sway is rotation-only, no translate (v3.0.32)", !!swayBlock && swayBlock.includes("rotate(") && !/translate/.test(swayBlock) && swayBlock.includes("--sway-deg"));
  check("tree sway amplitude follows live wind (v3.0.32)", (() => { const ab = fs.readFileSync(path.join(__dirname, "..", "src", "components", "AppBackdrop.js"), "utf8"); return ab.includes("--sway-deg") && ab.includes("parseWindOverride") && ab.includes("windSpeedKmh"); })());
  check("backdrop disables itself under prefers-reduced-motion", backdropCss.includes("@media (prefers-reduced-motion: reduce)") && backdropCss.includes("animation: none"));
  // v3.0.19: the dashboard slide carousel must also stop auto-advancing
  // under reduced motion — its 5s JS rotation changed pixels even with
  // the CSS animations frozen, which the pixel probe rightly fails.
  const dashSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "Dashboard.js"), "utf8");
  check("dashboard carousel does not auto-advance under prefers-reduced-motion", dashSrc.includes('window.matchMedia("(prefers-reduced-motion: reduce)").matches') && dashSrc.includes("setSlide((s) => (s + 1) % slides.length)"));
  const loginCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Login.css"), "utf8");
  check("forgot popup has its own form styles", loginCss.includes(".forgot-modal-body"));

  // v3.0.17 (follow-up #5): the social buttons live in their own panel
  // beside the login form on wide screens — not stacked inside the form.
  check("social buttons live in a .social-panel sibling of the form", loginSrc.includes('<div className="social-panel glass-card login-anim">') && !loginSrc.includes("social-login"));
  check("social panel is a glass card beside the form on wide screens", loginCss.includes(".social-panel") && loginCss.includes("width: 250px") && loginCss.includes("@media (min-width: 1200px)") && loginCss.includes("max-width: 1180px"));
  check("social panel stacks below the form on phones", loginCss.includes(".social-panel { width: 340px;"));

  // v3.0.17 (follow-up #6): Connected accounts sits directly below
  // 2FA on the Profile page, before Change password.
  const profileSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "Profile.js"), "utf8");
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

  // v3.0.19: dashboard blocks must not stretch — the grid used to
  // stretch every block in a row to the tallest one, so collapsed
  // widgets stayed tall and the actions block kept empty space below
  // its buttons. align-items: start ends each block after its own
  // content; the live heights (1280 + 360) are covered by
  // verify-v319.cjs.
  const dashboardCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Dashboard.css"), "utf8");
  check("dashboard grid does not stretch blocks (align-items: start)", dashboardCss.includes(".charts-row") && dashboardCss.includes("align-items: start"));
  check("collapsed sections lose the header bottom margin", dashboardCss.includes(".dashboard-block.widget-collapsed .block-head") && dashboardCss.includes("margin-bottom: 0"));
  // v3.0.19: news is read FRESH on every dashboard load — the GitHub
  // API contents route first (the reliable fresh route on the user's
  // network, where raw.githubusercontent.com is cached by path),
  // cache: "no-store" so the browser never serves a stored copy, the
  // raw route as fallback. The live behaviour (a stubbed fresh item
  // shows without a hard refresh) is covered by verify-v319.cjs.
  const dashboardSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "Dashboard.js"), "utf8");
  const apiAt = dashboardSrc.indexOf("api.github.com/repos/rzatkv/LicenseManagerPro/contents/news.json");
  const rawAt = dashboardSrc.indexOf("raw.githubusercontent.com/rzatkv/LicenseManagerPro/main/news.json");
  check("dashboard fetches news from the GitHub API route first, raw route as fallback", apiAt > 0 && rawAt > apiAt);
  check("dashboard news fetch uses cache no-store", dashboardSrc.includes('cache: "no-store"'));
  check("dashboard news fetch sends the raw Accept header to the API route", dashboardSrc.includes('Accept: "application/vnd.github.raw"'));
  check("dashboard caps lists by measured rows (applyListCaps)", dashboardSrc.includes("applyListCaps") && dashboardSrc.includes("widgetNewsVisible") && dashboardSrc.includes("widgetListRows"));
  check("dashboard no longer truncates the recent lists", !dashboardSrc.includes("recentCount") && !dashboardSrc.includes(".slice(0, recentCount)"));
  check("news list and table wraps scroll once capped", dashboardCss.includes(".news-list") && dashboardCss.includes("overflow-y: auto") && dashboardCss.includes(".table-wrap"));
  const settingsPageSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "Settings.js"), "utf8");
  check("Settings has a Widget settings tab", settingsPageSrc.includes('"widgets"') && settingsPageSrc.includes('tab === "widgets"') && settingsPageSrc.includes("handleSaveWidgets"));

  // v3.0.19 (defect #2): the social panel was restyled — gradient top
  // bar + gradient heading, wider card, taller buttons with a hover
  // lift and a visible focus ring, brand shadows per provider.
  const socialCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "SocialButtons.css"), "utf8");
  check("social panel has a gradient accent bar and gradient heading", loginCss.includes(".social-panel::before") && loginCss.includes("background: var(--accent-gradient)") && loginCss.includes("-webkit-background-clip: text"));
  check("social buttons are taller with a hover lift + focus ring", loginCss.includes("min-height: 48px") && loginCss.includes("translateY(-2px)") && loginCss.includes("outline: 2px solid var(--accent)"));
  check("brand buttons carry their own shadows", socialCss.includes("box-shadow: 0 6px 18px rgba(34, 158, 217, 0.35)") && socialCss.includes("box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35)"));

  // v3.0.34: the parent's v3.0.33 live check proved the desktop 12s
  // pair STILL static (bands in the same places, only shimmer) even
  // with a ±18vw sweep: 18–28vw bands tiled the sky with no dark
  // gaps, so a band sliding into its neighbour's slot reads as the
  // same stripe pattern. Fix: periods 19/25/31/37s (~2x faster),
  // amplitude ±24vw (±22vw blob 4), bands narrowed to 16/14/18/13vw
  // with real dark navy gaps between them — every band travels
  // 25–60vw of path in any 12s window and clearly leaves its slot.
  // Billow, colours and the night gate are untouched. Viewed-pair
  // proof (12s + 30s, both widths) is covered by the Playwright
  // season probe (probe-season-scene.cjs).
  const backdropJs = fs.readFileSync(path.join(__dirname, "..", "src", "components", "AppBackdrop.js"), "utf8");
  check("backdrop renders the seasonal scene + flowing aurora curtains inside it", backdropJs.includes("SeasonScene") && backdropJs.includes("useSeasonWeather") && backdropJs.includes("backdrop-aurora") && backdropJs.includes("aurora-blob-4") && backdropCss.includes(".aurora-blob") && backdropCss.includes("@keyframes aurora-sweep-1") && backdropCss.includes("@keyframes aurora-billow-1"));
  check("aurora renders only at night (isNight gate) and only when its animation part is on", backdropJs.includes("{isNight && parts.aurora && (") && backdropJs.includes("backdrop-aurora"));
  check("aurora sweep is fast and wide (19/25/31/37s, ±24vw) so 12s of motion is obvious", backdropCss.includes("translate3d(-24vw, 0, 0)") && backdropCss.includes("19s linear infinite") && backdropCss.includes("25s linear infinite") && backdropCss.includes("31s linear infinite") && backdropCss.includes("37s linear infinite"));
  check("aurora bands are narrow with real dark gaps between them (<=18vw wide)", backdropCss.includes("width: 16vw") && backdropCss.includes("width: 14vw") && backdropCss.includes("width: 18vw") && backdropCss.includes("width: 13vw"));
  check("aurora billow changes hem + opacity + hue, not just position", backdropCss.includes("aurora-billow-1") && backdropCss.includes("hue-rotate(-18deg)") && backdropCss.includes("hue-rotate(28deg)") && backdropCss.includes("background-position: 260px 0, 0 0"));
  check("aurora colours are green/teal/blue, not orange/red", backdropCss.includes("#34D399") && backdropCss.includes("#2DD4BF") && backdropCss.includes("#38BDF8") && !backdropCss.includes("#F97316"));
  check("clouds are tiered cumulus (dome peak inside the box, puffs fade before the edges, shaded underside), not a flat slab", (() => { const m = backdropCss.match(/\.backdrop-cloud \{[^}]*\}/); return !!m && m[0].includes("width: 230px") && m[0].includes("height: 132px") && m[0].includes("--dome-x") && m[0].includes("ellipse 64px 50px") && m[0].includes("ellipse 100px 22px") && !m[0].includes("linear-gradient"); })());
  check("backdrop has visible weather particles (48 snow / 36 rain desktop, capped on phones)", backdropJs.includes("length: isPhone ? 24 : 48") && backdropJs.includes("length: isPhone ? 24 : 36") && backdropJs.includes("length: isPhone ? 16 : 20") && backdropJs.includes("length: isPhone ? 12 : 16") && backdropJs.includes("length: isPhone ? 2 : 4") && backdropJs.includes("length: isPhone ? 0 : 6") && backdropCss.includes("@keyframes particle-fall"));
  check("backdrop scene has mountains + natural trees + snowmen", backdropJs.includes("mountains") && backdropJs.includes("TREE_SHAPES") && backdropJs.includes("Snowman"));
  check("login orbs drift visibly (200px, 10-12s)", loginCss.includes("translate3d(200px, -130px, 0)") && loginCss.includes("11s ease-in-out") && loginCss.includes("12s ease-in-out") && loginCss.includes("10s ease-in-out"));

  // v3.0.29 (live check 09:02): day sun in rain, low sun above the
  // content, leaves falling in rain, cycle on the quick-access
  // links, clouds in every condition, puddle, leaf-cluster canopy.
  const seasonAccentCss = fs.readFileSync(path.join(__dirname, "..", "src", "components", "SeasonAccent.css"), "utf8");
  const themeJs = fs.readFileSync(path.join(__dirname, "..", "src", "theme.js"), "utf8");
  check("day sun shows in rain, dimmed — not only when sunny", backdropJs.includes('(dayPart === "day" || isDawn || isDusk) && condition !== "storm"') && backdropJs.includes("backdrop-sun-dim") && backdropCss.includes(".backdrop-sun-dim"));
  check("low sun renders above the content, low on the horizon, clear of the edge", backdropJs.includes("backdrop-sun-low-ontop") && backdropCss.includes(".backdrop-sun-low-ontop") && backdropCss.includes("right: 110px") && backdropCss.includes("bottom: 130px"));
  check("falling leaves/petals fall in rain too (no precip gate)", backdropJs.includes('const showLeaves = season === "autumn";') && backdropJs.includes('const showPetals = season === "spring";'));
  check("button-leaf cycle covers the quick-access <a> links", backdropJs.includes("a.action-btn[data-accent-slot]"));
  check("clouds render in every condition", backdropJs.includes("const showClouds = true;") && backdropCss.includes(".backdrop-clouds-rain"));
  check("scene has a puddle with reflections + floating leaves", backdropJs.includes("scene-puddle") && backdropJs.includes("puddle-grad"));
  check("canopy is a leaf-cluster mosaic, not a smooth wash", backdropJs.includes("canopyLeaves") && backdropJs.includes("CANOPY_LEAF_TONES"));
  check("button accents are bigger with visible veins + stem", seasonAccentCss.includes("width: 22px") && seasonAccentCss.includes("stroke-width='1.5'") && seasonAccentCss.includes("stroke-width='2'"));
  check("theme applies synchronously + quick toggle is light/dark", themeJs.includes("applyThemeDom") && themeJs.includes('resolve(cur.mode) === "dark" ? "light" : "dark"') && themeJs.includes("theme-switching") && !themeJs.includes('classList.add("theme-animating")') && !themeJs.includes('classList.remove("theme-animating")'));

  // v3.0.19 (defect #2, follow-up): the login top controls (language +
  // theme buttons) are pinned to the PHYSICAL top-left corner. The old
  // inset-inline-end flipped with the page direction, so the buttons sat
  // top-left in Persian and top-right in English; the user corrected
  // that they belong top-left in both languages. The live positions
  // (identical in fa and en, 1280 + 360) are covered by verify-v318.cjs.
  const topControls = loginCss.match(/\.login-top-controls \{[^}]*\}/);
  check("login top controls are pinned to physical top-left", !!topControls && topControls[0].includes("left: 16px") && !topControls[0].includes("inset-inline-end"), topControls ? topControls[0] : "rule not found");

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
  check("branding util applies title + favicon in one call", brandingSrc.includes("applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark} = {}, isDark, lang)"));
  const layoutSrc = fs.readFileSync(path.join(__dirname, "..", "src", "components", "Layout.js"), "utf8");
  check("Layout reads branding from the public endpoint", layoutSrc.includes('get("/auth/branding")'));
  check("Layout keeps the tab title + favicon in sync with the branding", layoutSrc.includes("applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark}, isDark, lang)") && layoutSrc.includes("BRANDING_CHANGED_EVENT"));
  check("Layout updates the sidebar brand on a branding event", layoutSrc.includes("addEventListener(BRANDING_CHANGED_EVENT") && layoutSrc.includes("setSiteName(detail.siteName || \"\")") && layoutSrc.includes("setLogoUrl(detail.logoUrl || \"\")"));
  check("Login reads branding from the public endpoint, not /settings", loginSrc.includes('get("/auth/branding")') && !loginSrc.includes('get("/settings")'));
  check("Login keeps the tab title + favicon in sync with the branding", loginSrc.includes("applyBranding({siteName, siteNameFa, siteNameEn, logoUrl, logoUrlLight, logoUrlDark}, isDark, lang)"));
  // v3.0.19 (login branding live): the login page subscribes to the
  // branding event AND refetches on focus/visibilitychange, so a
  // change made in Settings (same window) or in another tab reaches
  // an already-open login page without a reload.
  check("Login subscribes to lmp:branding-changed and updates its name + logos", loginSrc.includes("BRANDING_CHANGED_EVENT") && loginSrc.includes("addEventListener(BRANDING_CHANGED_EVENT, onBrandingChanged)") && loginSrc.includes('if (detail.siteName !== undefined) setSiteName(detail.siteName || "")') && loginSrc.includes('if (detail.logoUrlDark !== undefined) setLogoUrlDark(detail.logoUrlDark || "")'));
  check("Login refetches branding on focus + visibilitychange", loginSrc.includes('addEventListener("focus", refetch)') && loginSrc.includes('addEventListener("visibilitychange", onVisibility)') && loginSrc.includes('document.visibilityState === "visible"'));
  check("Login branding fetch is shared between mount and refetch", loginSrc.includes("const fetchBranding = useCallback") && loginSrc.includes("useEffect(() => fetchBranding(), [fetchBranding])"));
  const settingsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "Settings.js"), "utf8");
  check("Settings broadcasts the new name right after a general save", settingsSrc.includes("notifyBrandingChanged({siteNameFa: nextGeneral.site_name_fa.trim(), siteNameEn: nextGeneral.site_name_en.trim()"));
  check("Settings broadcasts the new logo right after a general save", settingsSrc.includes("logoUrl: nextGeneral.logo_url"));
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
  check("Settings migrates stored data URLs to files on save (atob, not fetch — CSP blocks fetch(data:))", settingsSrc.includes('startsWith("data:image/")') && settingsSrc.includes("dataUrlToBlob(nextGeneral[field])") && settingsSrc.includes("await uploadLogoFile(field, blob)"));
  check("Settings skips a failed logo field and saves the rest with a clear message", settingsSrc.includes("failedLogoFields") && settingsSrc.includes('toast.error(t("settings.logoUploadFailed"))') && settingsSrc.includes("if (failedLogoFields.has(key)) continue"));
  check("demo mode keeps data URLs (static hosting cannot serve uploads)", settingsSrc.includes("if (DEMO_MODE)") && settingsSrc.includes("reader.readAsDataURL(resized)"));
  check("each logo field shows its own preview thumb", settingsSrc.includes("branding-logo-thumb-light") && settingsSrc.includes("branding-logo-thumb-dark") && settingsSrc.includes('className="branding-logo-thumb"'));
  const settingsCss = fs.readFileSync(path.join(__dirname, "..", "src", "styles", "Settings.css"), "utf8");
  check("light/dark preview thumbs sit on theme-colored chips", settingsCss.includes(".branding-logo-thumb-light") && settingsCss.includes("background: #f4f4f5") && settingsCss.includes(".branding-logo-thumb-dark") && settingsCss.includes("background: #18181b"));
  const translationsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "i18n", "translations.js"), "utf8");
  check("per-theme upload buttons have fa + en labels", translationsSrc.includes('"branding.uploadLogoLight": "Upload light logo"') && translationsSrc.includes('"branding.uploadLogoDark": "Upload dark logo"') && translationsSrc.includes('"branding.uploadLogoLight": "بارگذاری لوگوی روشن"') && translationsSrc.includes('"branding.uploadLogoDark": "بارگذاری لوگوی تیره"'));
  check("Settings reset still restores the default logo and clears light/dark", settingsSrc.includes('logo_url: "./logo.svg", logo_url_light: "", logo_url_dark: ""'));
  const indexHtml = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  check("index.html still ships the default title for the first paint", indexHtml.includes("<title>License Manager Pro</title>"));
  check("index.html still ships the default favicon for the first paint", indexHtml.includes('rel="icon"') && indexHtml.includes('href="./logo.svg"'));
  // v3.0.19 (first-paint theme): the login page must show the saved theme
  // from the first paint, not the default until the bundle loads. A tiny
  // synchronous script runs first in <head> and applies the cached theme
  // from the same localStorage keys theme.js uses.
  const themeInitSrc = fs.readFileSync(path.join(__dirname, "..", "public", "theme-init.js"), "utf8");
  check("pre-paint theme script loads first in <head>", indexHtml.includes('<script src="./theme-init.js"></script>') && indexHtml.indexOf('<script src="./theme-init.js"></script>') < indexHtml.indexOf("<meta charset"));
  check("pre-paint theme script reads the saved mode + preset from localStorage", themeInitSrc.includes('localStorage.getItem("lmp-theme")') && themeInitSrc.includes('localStorage.getItem("lmp-theme-preset")'));
  check("pre-paint theme script resolves auto via prefers-color-scheme", themeInitSrc.includes('matchMedia("(prefers-color-scheme: dark)")'));
  check("pre-paint theme script sets dataset.theme + dataset.preset before paint", themeInitSrc.includes("document.documentElement.dataset.theme") && themeInitSrc.includes("document.documentElement.dataset.preset"));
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
  check("Layout + Login + About pick the logo matching the active theme", layoutSrc.includes("resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark)") && loginSrc.includes("resolveLogoUrl({logoUrl, logoUrlLight, logoUrlDark}, isDark)") && fs.readFileSync(path.join(__dirname, "..", "src", "pages", "About.js"), "utf8").includes("resolveLogoUrl(branding, isDark)"));
  check("Settings shows light + dark logo fields with the fallback hint", settingsSrc.includes("branding.logoUrlLight") && settingsSrc.includes("branding.logoUrlDark") && settingsSrc.includes("branding.logoFallbackHint"));
  // v3.0.17 (theme persistence): every real-mode login path completes
  // through Login.js finishLogin, which must broadcast the auth-change
  // event like utils/auth login() does — without it the per-admin theme
  // never loads after a real login and falls back to the default.
  const authUtilSrc = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "auth.js"), "utf8");
  check("auth util exports notifyAuthChange for the login flow", authUtilSrc.includes("export function notifyAuthChange()"));
  check("finishLogin broadcasts the auth-change event before navigating", loginSrc.includes("notifyAuthChange();") && loginSrc.includes("navigate(\"/dashboard\")"));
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
  // Add-ons menu + SVG logos.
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
  check("calendar events page is routed at /calendar-events", appSrc.includes('path="/calendar-events"') && appSrc.includes("CalendarEvents"));
  check("Add-ons group holds calendar events + IPPanel, no top-level IPPanel link", layoutSrc.includes('id: "addons"') && layoutSrc.includes('to: "/calendar-events"') && layoutSrc.includes('t("nav.groupAddons")') && !layoutSrc.includes('to="/ippanel"'));
  const svgAccepts = (settingsPageSrc.match(/accept="image\/png,image\/jpeg,image\/webp,image\/svg\+xml"/g) || []).length;
  check("all three logo inputs accept SVG", svgAccepts === 3, `found ${svgAccepts}`);
  check("logo type check accepts SVG markup", settingsPageSrc.includes('file.type === "image/svg+xml"') && settingsPageSrc.includes('head.startsWith("<svg")'));
  check("v3.0.23 i18n keys exist in en + fa", translationsSrc.includes('"nav.groupAddons": "Add-ons"') && translationsSrc.includes('"nav.groupAddons": "افزونه‌ها"') && translationsSrc.includes('"calendar.converterYear": "Year"') && translationsSrc.includes('"calendar.converterYear": "سال"') && translationsSrc.includes('"calendar.addEvent": "Add event"') && translationsSrc.includes('"calendar.addEvent": "افزودن رویداد"') && translationsSrc.includes('"calendar.eventsTitle": "Calendar Events"') && translationsSrc.includes('"calendar.eventsTitle": "رویدادهای تقویم"'));
  check("frontend version is 3.0.39 everywhere it is asserted", APP_VERSION_VALUE === "3.0.39");

  // v3.0.35: universal 3-system date picker — integration wiring.
  const calendarSystemSrc = fs.readFileSync(path.join(__dirname, "..", "src", "calendarSystem.js"), "utf8");
  const calendarEventsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "CalendarEvents.js"), "utf8");
  const licenseListSrc = fs.readFileSync(path.join(__dirname, "..", "src", "pages", "LicenseList.js"), "utf8");
  check("Settings has a Display calendar section with all three options", settingsPageSrc.includes("DisplayCalendarSection") && settingsPageSrc.includes('data-testid="display-calendar-section"') && settingsPageSrc.includes("display-calendar-${s}") && settingsPageSrc.includes('["jalali", "gregorian", "hijri"]'));
  check("displayCalendar i18n keys exist in en + fa", translationsSrc.includes('"displayCalendar": "Display calendar"') && translationsSrc.includes('"displayCalendar": "تقویم نمایشی"') && translationsSrc.includes('"displayCalendarHint": "Your own display calendar') && translationsSrc.includes('"displayCalendarHint": "تقویم نمایشی خودتان'));
  check("calendar-system provider reads server calendar_system with the lmp.calendar.system fallback", calendarSystemSrc.includes('get("/users/me/preferences")') && calendarSystemSrc.includes('put("/users/me/preferences", {key: "calendar_system"') && calendarSystemSrc.includes("lmp.calendar.system"));
  check("calendar events page wires the DatePicker with the display system", calendarEventsSrc.includes('testId="calendar-events-date"') && calendarEventsSrc.includes("initialSystem={calendarSystem}") && !calendarEventsSrc.includes('type="date"'));
  check("IPPanel wires the DatePicker for birth date and send time", ippanelSrc.includes('testId="ippanel-birth-date"') && ippanelSrc.includes('testId="ippanel-send-date"') && ippanelSrc.includes('data-testid="ippanel-send-time"') && !ippanelSrc.includes('type="datetime-local"') && !ippanelSrc.includes('type="date"'));
  check("license list renders dates in the display system", licenseListSrc.includes("formatDateInSystem(license.created_at, calendarSystem, lang)") && licenseListSrc.includes("formatDateInSystem(editing.expires_at, calendarSystem, lang)") && !licenseListSrc.includes("formatDate("));

  // v3.0.36: animation settings — per-admin animation_parts.
  const animationSettingsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "animationSettings.js"), "utf8");
  const backdropSrc = fs.readFileSync(path.join(__dirname, "..", "src", "components", "AppBackdrop.js"), "utf8");
  check("animation provider reads server animation_parts with the lmp.animation.parts fallback", animationSettingsSrc.includes('get("/users/me/preferences")') && animationSettingsSrc.includes('put("/users/me/preferences", {key: ANIMATION_PARTS_KEY') && animationSettingsSrc.includes("lmp.animation.parts") && animationSettingsSrc.includes("DEFAULT_ANIMATION_PARTS"));
  check("Settings has an Animation tab with one toggle per part, no save button", settingsPageSrc.includes('"animation"') && settingsPageSrc.includes('tab === "animation"') && settingsPageSrc.includes("AnimationSettingsSection") && settingsPageSrc.includes('data-testid="animation-settings-section"') && settingsPageSrc.includes("ANIMATION_PART_KEYS"));
  check("animation i18n keys exist in en + fa", translationsSrc.includes('"settings.tabs.animation": "Animation"') && translationsSrc.includes('"settings.tabs.animation": "انیمیشن"') && translationsSrc.includes('"settings.animation.title": "Animation"') && translationsSrc.includes('"settings.animation.title": "انیمیشن"') && translationsSrc.includes('"settings.animation.scene": "Seasonal scene"') && translationsSrc.includes('"settings.animation.scene": "صحنه فصلی"'));
  check("AppBackdrop gates every part on its animation flag", backdropSrc.includes("parts.aurora") && backdropSrc.includes("parts.clouds") && backdropSrc.includes("parts.sunMoon") && backdropSrc.includes("parts.scene") && backdropSrc.includes("parts.snow") && backdropSrc.includes("parts.rain") && backdropSrc.includes("parts.leaves") && backdropSrc.includes("parts.petals") && backdropSrc.includes("parts.wind") && backdropSrc.includes("parts.sway") && backdropSrc.includes("parts.accents") && backdropSrc.includes("parts.accentCycle"));
  check("Login gates its orbs and hero rotation on the animation flags", loginSrc.includes("animationParts.loginOrbs") && loginSrc.includes("animationParts.loginHero"));
  check("App wires the AnimationSettingsProvider around the backdrop", appSrc.includes("AnimationSettingsProvider") && appSrc.includes("<AppBackdrop />"));

  // 36. v3.0.25: seasonal/weather background — weather-config mock,
  // test-connection results, weather-current, and the per-admin
  // weather_location preference round-trip. v3.0.26: the open-meteo
  // test is LIVE (same provider read as weather-current), so the two
  // must agree; only keyed providers keep the canned simulation.
  const seedWeather = await mockRequest("GET", "/settings/weather-config");
  check("weather-config seeds Tehran + open-meteo + no keys", seedWeather && seedWeather.provider === "open-meteo" && seedWeather.default_city && seedWeather.default_city.name === "Tehran" && seedWeather.default_city.latitude === 35.6892 && seedWeather.default_city.longitude === 51.3890 && seedWeather.keysConfigured && seedWeather.keysConfigured.openweathermap === false && seedWeather.keysConfigured.weatherapi === false, JSON.stringify(seedWeather));
  const london = {name: "London", country: "United Kingdom", countryCode: "GB", latitude: 51.5074, longitude: -0.1278};
  const weatherPut = await mockRequest("PUT", "/settings/weather-config", {provider: "weatherapi", default_city: london});
  check("weather-config PUT updates provider + default city", weatherPut && weatherPut.provider === "weatherapi" && weatherPut.default_city && weatherPut.default_city.name === "London" && weatherPut.default_city.latitude === 51.5074, JSON.stringify(weatherPut));
  let badProvider = false;
  try { await mockRequest("PUT", "/settings/weather-config", {provider: "bogus"}); } catch (e) { badProvider = e.status === 400; }
  check("weather-config PUT rejects an unknown provider", badProvider);
  const weatherKeyPut = await mockRequest("PUT", "/settings/weather-config", {api_key_weatherapi: "secret-key-123"});
  check("weather-config PUT with a key marks it configured", weatherKeyPut && weatherKeyPut.keysConfigured && weatherKeyPut.keysConfigured.weatherapi === true, JSON.stringify(weatherKeyPut && weatherKeyPut.keysConfigured));
  const weatherAfterKey = await mockRequest("GET", "/settings/weather-config");
  check("weather-config never stores the key value itself", weatherAfterKey && !JSON.stringify(weatherAfterKey).includes("secret-key-123"), JSON.stringify(weatherAfterKey));
  const weatherKeyKept = await mockRequest("PUT", "/settings/weather-config", {api_key_weatherapi: ""});
  check("weather-config PUT with an empty key keeps the configured flag", weatherKeyKept && weatherKeyKept.keysConfigured && weatherKeyKept.keysConfigured.weatherapi === true, JSON.stringify(weatherKeyKept && weatherKeyKept.keysConfigured));
  const weatherTestKeyed = await mockRequest("POST", "/settings/weather-config/test", {});
  check("weather test with a configured key returns the canned snow result", weatherTestKeyed && weatherTestKeyed.ok === true && weatherTestKeyed.condition === "snow" && weatherTestKeyed.temperatureC === -2 && weatherTestKeyed.windSpeedKmh === 12 && weatherTestKeyed.windDirectionDeg === 290, JSON.stringify(weatherTestKeyed));
  await mockRequest("PUT", "/settings/weather-config", {provider: "openweathermap"});
  const weatherTestNoKey = await mockRequest("POST", "/settings/weather-config/test", {});
  check("weather test for a keyed provider without a key returns no_key", weatherTestNoKey && weatherTestNoKey.ok === false && weatherTestNoKey.error === "no_key", JSON.stringify(weatherTestNoKey));
  await mockRequest("PUT", "/settings/weather-config", {provider: "open-meteo"});
  const weatherTestFree = await mockRequest("POST", "/settings/weather-config/test", {});
  const weatherCurrent = await mockRequest("GET", "/settings/weather-current");
  // v3.0.26 (defect (c)): the test and the scene MUST agree — both
  // read live Open-Meteo for the default city (London at this point
  // in the sequence). Online both return the same live condition;
  // offline the test reports unreachable and current is season-only
  // (condition null). The two live reads are ~1s apart inside one
  // 15-minute Open-Meteo bucket, so a mismatch here is a real
  // disagreement, not sampling noise.
  const weatherAgreeOnline = weatherTestFree && weatherTestFree.ok === true && weatherCurrent && weatherCurrent.source === "live" && weatherTestFree.condition === weatherCurrent.condition && typeof weatherTestFree.temperatureC === "number";
  const weatherAgreeOffline = weatherTestFree && weatherTestFree.ok === false && weatherTestFree.error === "unreachable" && weatherCurrent && weatherCurrent.condition === null && weatherCurrent.source === "season-only";
  check("weather test (open-meteo) agrees with weather-current (both live, or both honestly failed)", weatherAgreeOnline || weatherAgreeOffline, JSON.stringify({test: weatherTestFree, current: weatherCurrent}));
  check("weather-current returns the live shape (or season-only when the live fetch fails)", weatherCurrent && weatherCurrent.ok === true && (weatherCurrent.source === "live" ? (typeof weatherCurrent.condition === "string" || weatherCurrent.condition === null) && typeof weatherCurrent.temperatureC === "number" && typeof weatherCurrent.windSpeedKmh === "number" && typeof weatherCurrent.windDirectionDeg === "number" : weatherCurrent.source === "season-only" && weatherCurrent.condition === null), JSON.stringify(weatherCurrent));
  const weatherPrefSaved = await mockRequest("PUT", "/users/me/preferences", {key: "weather_location", value: london});
  check("preferences weather_location saves", weatherPrefSaved && weatherPrefSaved.preferences && weatherPrefSaved.preferences.weather_location && weatherPrefSaved.preferences.weather_location.name === "London", JSON.stringify(weatherPrefSaved && weatherPrefSaved.preferences));
  const weatherPrefRead = await mockRequest("GET", "/users/me/preferences");
  check("preferences weather_location round-trips on GET", weatherPrefRead && weatherPrefRead.preferences && weatherPrefRead.preferences.weather_location && weatherPrefRead.preferences.weather_location.latitude === 51.5074, JSON.stringify(weatherPrefRead && weatherPrefRead.preferences));
  const weatherPrefCleared = await mockRequest("PUT", "/users/me/preferences", {key: "weather_location", value: null});
  check("preferences weather_location clears back to null", weatherPrefCleared && weatherPrefCleared.preferences && weatherPrefCleared.preferences.weather_location === null, JSON.stringify(weatherPrefCleared && weatherPrefCleared.preferences));
  // Restore the seeded weather config (the key flag stays set — the
  // API has no key-clear path, same as the real backend).
  await mockRequest("PUT", "/settings/weather-config", {provider: "open-meteo", default_city: {name: "Tehran", country: "Iran", countryCode: "IR", latitude: 35.6892, longitude: 51.3890}});
  check("Settings has a main-admin-only weather tab wired to the typed endpoint", settingsPageSrc.includes('"weather"') && settingsPageSrc.includes('tab === "weather"') && settingsPageSrc.includes('get("/settings/weather-config")') && settingsPageSrc.includes('put("/settings/weather-config"') && settingsPageSrc.includes('post("/settings/weather-config/test"') && settingsPageSrc.includes("CityPicker"));
  check("Profile has a weather location section on the preference key", profileSrc.includes('put("/users/me/preferences", {key: "weather_location"') && profileSrc.includes("CityPicker") && profileSrc.includes("profile.weather.effectiveMine"));
  check("demo mock does not import weather.js (check-demo stub scope)", !src.includes("utils/weather"));
  check("v3.0.25 weather i18n keys exist in en + fa", translationsSrc.includes('"settings.tabs.weather": "Weather"') && translationsSrc.includes('"settings.tabs.weather": "آب‌وهوا"') && translationsSrc.includes('"settings.weather.testSuccess": "Connection works: {condition}, {temperature}°C in {city}."') && translationsSrc.includes('"profile.weather.title": "Weather location"') && translationsSrc.includes('"profile.weather.title": "موقعیت آب‌وهوا"') && translationsSrc.includes('"profile.weather.effectiveTehran": "Using Tehran (no city set anywhere)"') && translationsSrc.includes('"profile.weather.effectiveTehran": "تهران استفاده می‌شود (هیچ شهری تنظیم نشده است)"'));
  // 36b. v3.0.25 cascade redesign: three dropdowns, no free text.
  const pickerSrc = fs.readFileSync(path.join(__dirname, "..", "src", "components", "CityPicker.js"), "utf8");
  const pickerSelects = (pickerSrc.match(/<select\s/g) || []).length;
  check("CityPicker is three cascading <select> dropdowns, no text input", pickerSelects === 3 && !pickerSrc.includes("<input") && !pickerSrc.includes("searchCities") && !pickerSrc.includes("COMMON_CITIES") && pickerSrc.includes("getCountries") && pickerSrc.includes("getProvinces") && pickerSrc.includes("getCities") && pickerSrc.includes("findLocation"), `selects=${pickerSelects}`);
  check("CityPicker labels come from the cascade i18n keys", pickerSrc.includes('`${prefix}.country`') && pickerSrc.includes('`${prefix}.selectCountry`') && pickerSrc.includes('`${prefix}.selectProvince`') && pickerSrc.includes('`${prefix}.selectCity`'));
  check("cascade + detect i18n keys exist in en + fa, old search keys gone", translationsSrc.includes('"profile.weather.country": "Country"') && translationsSrc.includes('"profile.weather.country": "کشور"') && translationsSrc.includes('"profile.weather.selectCity": "Select a city"') && translationsSrc.includes('"profile.weather.selectCity": "شهر را انتخاب کنید"') && translationsSrc.includes('"settings.weather.country": "Country"') && translationsSrc.includes('"settings.weather.country": "کشور"') && translationsSrc.includes('"settings.weather.selectProvince": "Select a province / state"') && translationsSrc.includes('"settings.weather.selectProvince": "استان را انتخاب کنید"') && translationsSrc.includes('"profile.weather.detect": "Detect my location"') && translationsSrc.includes('"profile.weather.detect": "تشخیص خودکار موقعیت"') && translationsSrc.includes('"profile.weather.detectPermissionDenied": "Location permission was denied.') && translationsSrc.includes('"profile.weather.detectLookupFailed": "Your location was found, but its city could not be identified.') && !translationsSrc.includes("profile.weather.searchPlaceholder") && !translationsSrc.includes("profile.weather.noResults") && !translationsSrc.includes("profile.weather.commonCities") && !translationsSrc.includes("profile.weather.location"));
  // 36c. Bundled location dataset: load locations.js the same way
  // demoData is loaded (strip ESM, evaluate) and exercise it.
  let locationsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "locations.js"), "utf8");
  locationsSrc = locationsSrc.replace(/^export const /gm, "const ");
  locationsSrc = locationsSrc.replace(/^export async function /gm, "async function ");
  locationsSrc = locationsSrc.replace(/^export function /gm, "function ");
  const locationsLoad = new Function(`${locationsSrc}\nreturn {COUNTRIES, TEHRAN_LOCATION, getCountries, getProvinces, getCities, findLocation, findNearestCity, matchDetectedLocation};`);
  const loc = locationsLoad();
  let locProvinces = 0, locCities = 0, locBadCoords = 0;
  for (const c of loc.COUNTRIES) for (const p of c.provinces) { locProvinces++; for (const city of p.cities) { locCities++; if (typeof city.latitude !== "number" || typeof city.longitude !== "number" || city.latitude < -90 || city.latitude > 90 || city.longitude < -180 || city.longitude > 180) locBadCoords++; } }
  const locIran = loc.COUNTRIES.find((c) => c.code === "IR");
  check("locations dataset: 193 countries, Iran 31 provinces, all coords in bounds", loc.COUNTRIES.length === 193 && locIran && locIran.provinces.length === 31 && locBadCoords === 0, `countries=${loc.COUNTRIES.length} provinces=${locProvinces} cities=${locCities} badCoords=${locBadCoords}`);
  const locTehran = loc.findLocation({name: "Tehran", country: "Iran", countryCode: "IR", latitude: 35.6892, longitude: 51.389});
  check("Tehran seed resolves to Iran -> Tehran Province -> Tehran", !!locTehran && locTehran.province === "Tehran" && locTehran.name === "Tehran" && locTehran.latitude === 35.6892, JSON.stringify(locTehran));
  check("capital-only country cascades country -> capital", JSON.stringify(loc.getProvinces("AF", "en")) === JSON.stringify([{key: "Afghanistan", label: "Afghanistan"}]) && JSON.stringify(loc.getCities("AF", "Afghanistan", "en").map((c) => c.key)) === JSON.stringify(["Kabul"]));
  const locLondon = loc.matchDetectedLocation({countryCode: "GB", state: "England", cityNames: ["City of Westminster"]}, 51.5074, -0.1278);
  check("reverse-geocode match falls back to nearest city (London)", !!locLondon && locLondon.name === "London" && locLondon.province === "England", JSON.stringify(locLondon));
  check("reverse-geocode match fails cleanly far from every city", loc.matchDetectedLocation({countryCode: "XX", state: "", cityNames: []}, 0, -150) === null);
  // 36d. GPS auto-detect: Profile only, on tap, distinct failures.
  check("Profile has the GPS detect button (geolocation guard + reverse-geocode + save)", profileSrc.includes('typeof navigator === "undefined"') && profileSrc.includes('"geolocation" in navigator') && profileSrc.includes("getCurrentPosition") && profileSrc.includes("reverseGeocode") && profileSrc.includes("matchDetectedLocation") && profileSrc.includes("handleDetectWeatherLocation") && profileSrc.includes('t("profile.weather.detect")') && profileSrc.includes('t("profile.weather.detectPermissionDenied")') && profileSrc.includes('t("profile.weather.detectUnavailable")') && profileSrc.includes('t("profile.weather.detectTimeout")') && profileSrc.includes('t("profile.weather.detectLookupFailed")') && profileSrc.includes("handleSaveWeather(loc)"));
  check("Settings stays dropdowns-only (no GPS detect)", !settingsPageSrc.includes("geolocation") && !settingsPageSrc.includes("reverseGeocode") && !settingsPageSrc.includes("profile.weather.detect") && settingsPageSrc.includes('ns="settings.weather"'));

  console.log(`\n${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error("check-demo crashed:", err);
  process.exit(1);
});
