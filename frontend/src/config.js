// Base URL of the backend API.
// Override with NEXT_PUBLIC_API_URL (e.g. in a .env file in frontend/).
export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000/api";

// Demo mode: when the app is built with NEXT_PUBLIC_DEMO_MODE=true, the
// frontend answers every API call from the in-browser mock in
// utils/demoData.js instead of calling a backend (used by the
// GitHub Pages demo). Normal builds are unaffected.
export const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === "true";

// Deployment base path (Next.js basePath). Empty on the live panel
// (served from its own root); "/LicenseManagerPro" on the GitHub
// Pages demo. branding.js absolutizes "./"-relative logo URLs
// against this, and socialAuth.js builds the OAuth redirect URI
// from it. Build-time only — a single build cannot serve both.
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";
