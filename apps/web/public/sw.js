/*
 * SeranDesk's service worker.
 *
 * One job: when a page cannot be loaded because the phone has no connection,
 * show a calm "You're offline" screen instead of the browser's error page.
 *
 * It deliberately caches nothing else. Bookings, bills and payments are only
 * ever read live from the API: a copy kept on the phone could be out of date,
 * and an out-of-date room list is how a room gets sold twice. API requests,
 * images and scripts are not touched at all - they go to the network exactly
 * as they would without this file.
 *
 * Bump VERSION when offline.html changes; the old cache is removed on the
 * next activation.
 */

const VERSION = 'seran-offline-v1';
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: 'reload' })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  // Only full page loads; everything else is left to the browser.
  if (request.mode !== 'navigate' || request.method !== 'GET') return;

  event.respondWith(
    fetch(request).catch(async () => {
      const cached = await caches.match(OFFLINE_URL);
      return (
        cached ||
        new Response('You are offline. Reconnect and try again.', {
          status: 503,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        })
      );
    }),
  );
});
