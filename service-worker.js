// Kill-switch: unregister any stale service worker (e.g. from the old CRA demo) and take control.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', () => {
  self.registration.unregister().then(() => self.clients.claim());
});
