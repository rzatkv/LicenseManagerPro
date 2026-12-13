// LicenseManagerPro: kill-switch for the stale pre-v2.3 CRA service worker.
// Nothing in the app registers a worker; this file exists only so a browser
// that still has the old worker installed fetches it as an update and the
// old registration removes itself.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', () => {
  self.registration.unregister().then(() => self.clients.claim());
});
