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
// https://<panel>/auth/callback (no trailing slash); trailingSlash:
// true would move it to /auth/callback/ and require re-registering
// both OAuth apps. GitHub Pages serves /dashboard.html for a
// /dashboard request, and the live nginx uses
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
};

module.exports = nextConfig;
