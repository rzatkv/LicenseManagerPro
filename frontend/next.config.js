// Next.js config — LicenseManagerPro (CRA → Next.js 16.5.1 migration,
// 2026-12-13). Static export only: the panel serves the build from a
// directory (live: its own root; demo: GitHub Pages subpath), no Node
// server runs in production, and the FastAPI backend stays the only
// server. Two builds from one codebase, selected by env:
//
//   live: NEXT_PUBLIC_API_URL=https://<panel>/api next build
//   demo: NEXT_PUBLIC_DEMO_MODE=true NEXT_PUBLIC_BASE_PATH=/LicenseManagerPro next build
//
// basePath is baked at build time, so one build cannot serve both.
//
// trailingSlash: false (decided 2026-12-13, see below). The OAuth
// redirect URI registered in the Google/GitHub apps is
// https://<panel>/auth/callback (no trailing slash) — since the
// admin move (2026-12-15) that legacy route redirects to
// /admin/auth/callback; trailingSlash: true would move it to
// /auth/callback/ and require re-registering both OAuth apps.
// GitHub Pages serves /admin/dashboard.html for a
// /admin/dashboard request, and the live nginx uses
// `try_files $uri $uri.html $uri/ /index.html`, so extensionless
// deep links and hard refreshes work without trailing slashes.
const isDemo = process.env.NEXT_PUBLIC_DEMO_MODE === "true";
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || (isDemo ? "/LicenseManagerPro" : "");

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",
  ...(basePath ? {basePath, assetPrefix: `${basePath}/`} : {}),
  trailingSlash: false,
  images: {unoptimized: true},
  // Fingerprinting (2026-12-13): no `X-Powered-By: Next.js` header.
  // Inert for the static export (no Next server runs — nginx/GitHub
  // Pages serve plain files), but correct if anyone ever runs
  // `next start` against this config. The shell itself carries no
  // generator meta either (see src/app/layout.js). What cannot be
  // hidden — /_next/ asset paths and React markers inside the JS
  // bundles — is inherent to a Next.js app and is not chased.
  poweredByHeader: false,
  // Audit E#5 (2026-12-13): the demo mock (demo users, demo API-key
  // secrets, the demo password) is loaded through dynamic import(),
  // so the bundler still emitted its ~144 KB chunk into EVERY build
  // — including the live production build, which never runs it. A
  // dynamic import alone cannot keep a module out of the output; the
  // import has to sit in a branch the bundler can prove dead. An
  // unset NEXT_PUBLIC_DEMO_MODE is NOT inlined as a literal, so
  // `DEMO_MODE` stayed a runtime value and the branches survived.
  // `env` below pins the default to "false", which Next inlines as a
  // literal — `DEMO_MODE` folds to false, the demo-only branches
  // (and their dynamic imports) are eliminated, and no demoData
  // chunk or demo secret reaches out/. A real shell value wins over
  // this default (demo builds run with NEXT_PUBLIC_DEMO_MODE=true),
  // so demo builds keep the mock and work exactly as before.
  // NOTE: a `webpack` IgnorePlugin would do the same job, but
  // Next.js 16 builds with Turbopack by default and rejects a
  // `webpack` key outright — switching the whole build to
  // `--webpack` just for this was not worth changing the verified
  // builder. The `env` default achieves the same exclusion under
  // Turbopack.
  // NOTE (2026-12-14, proven by local demo probe): a hard-coded
  // "false" here OVERRIDES the shell value in Next 16/Turbopack
  // inlining, so demo builds shipped DEMO_MODE=false and the demo
  // login fetched the live API. Pass the shell value through; the
  // "false" default only applies when the shell did not set it.
  env: {
    NEXT_PUBLIC_DEMO_MODE: process.env.NEXT_PUBLIC_DEMO_MODE || "false",
  },
  // Audit E#5, second half (2026-12-13): the `env` default + the
  // direct env checks at the import sites fold the demo branches
  // dead in production builds — but Turbopack still EMITTED the
  // orphaned demoData chunk (created at module-graph time, never
  // garbage-collected after DCE removed the import calls), so the
  // secrets still sat in out/. The alias below is the actual
  // guarantee: in a non-demo build every demoData request resolves
  // to nothing (alias `false` = ignored module, the Turbopack
  // equivalent of webpack's IgnorePlugin), so no demoData chunk is
  // emitted at all. Both specifier forms are listed (utils/ use
  // "./demoData", views/ use "../utils/demoData"). Demo builds set
  // no alias and keep the mock. Production never resolves the
  // ignored import: every call site is behind a dead demo branch.
  ...(!isDemo
    ? {
        turbopack: {
          resolveAlias: {
            "./demoData": false,
            "../utils/demoData": false,
            // Terminal round: the demo mock shell
            // (views/terminalDemoShell.js) is imported only behind
            // the demo branch in views/Terminal.js — alias it away
            // in live builds for the same orphan-chunk reason.
            "./terminalDemoShell": false,
          },
        },
      }
    : {}),
};

module.exports = nextConfig;
