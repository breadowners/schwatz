// Automatic caching covers only the interface. Travel downloads are explicit
// and managed separately by travel-store.js; never cache recordings or keys.
const CACHE = 'schwatz-shell-v31';
const TRAVEL = ['/travel.html', '/travel.js?v=23', '/travel-store.js?v=21', '/travel.css?v=23'];
const SHELL = ['/', '/style.css?v=31', '/app.js?v=31', '/daily-practice.js?v=22', '/practice-park.svg', '/listening-ui.js?v=25', '/bread-character.js?v=21', '/text-pages.js?v=21', '/audio-upload.js?v=29', '/breadowners.png', '/icon.svg', '/manifest.webmanifest', ...TRAVEL];
self.addEventListener('install', event => { event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL.map(path => new Request(path, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', event => { event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('schwatz-shell-') && key !== CACHE).map(key => caches.delete(key))))); self.clients.claim(); });
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !SHELL.includes(url.pathname + url.search)) return;
  event.respondWith(fetch(event.request, { cache: 'no-cache' }).then(response => { if (response.ok) { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(event.request, copy)); } return response; }).catch(() => caches.match(event.request)));
});
