// Makes the website work like an app: it opens fast, keeps working when the signal drops, and can be installed.
// It never touches the staff console, any /api call, or a person's invoice or tracking page (so nothing private is kept on a shared phone), and pages always come from the network first so people
// never see an out-of-date price list or form.
const VERSION = 'v26';
const STATIC = 'static-' + VERSION, PAGES = 'pages-' + VERSION;
const SHELL = ['/offline.html', '/assets/logo-icon.png', '/assets/icon-192.png', '/assets/fonts/geist-latin.woff2', '/assets/fonts/atkinson-next-latin.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(STATIC).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => ![STATIC, PAGES].includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// A page the server redirected (for example /offline.html to /offline) cannot be handed back to the browser as it is.
const plain = (res) => (res && res.redirected ? res.blob().then((b) => new Response(b, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })) : res);

const skip = (url) => url.origin !== location.origin || /^\/(api|admin|functions|migrations|docs|tests|invoice|track)\b/.test(url.pathname) || url.pathname === '/sw.js';

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (skip(url)) return;

  // Pages: network first, then the last copy we saw, then the offline page.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(PAGES).then((c) => c.put(req, copy)); } return res; })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('/offline.html')).then(plain)));
    return;
  }
  // Pictures and fonts: from the phone if we have them, otherwise fetch and keep.
  if (/\.(webp|png|jpg|jpeg|svg|woff2)$/.test(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(STATIC).then((c) => c.put(req, copy)); } return res; })));
    return;
  }
  // Styles and scripts: network first so updates arrive at once, cached copy when offline.
  if (/\.(css|js|webmanifest)$/.test(url.pathname)) {
    e.respondWith(fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(STATIC).then((c) => c.put(req, copy)); } return res; }).catch(() => caches.match(req)));
  }
});

// ---- Phone alerts for staff (new cases). The alert itself is empty; this asks the console for counts only,
// so no name or health detail ever travels through the push service.
self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let title = 'MEDs Staff', body = 'A new care request is waiting. Open the console.', urgent = false;
    try {
      const r = await fetch('/api/admin/push/summary', { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        if (j.new > 0) body = j.new === 1 ? '1 new case is waiting.' : `${j.new} new cases are waiting.`;
        if (j.emergencies > 0) { title = 'Possible emergency'; body += ` ${j.emergencies} flagged as a possible emergency.`; urgent = true; }
      }
    } catch (e) { /* offline or signed out: keep the general line */ }
    await self.registration.showNotification(title, { body, icon: '/assets/icon-192.png', badge: '/assets/icon-192.png', tag: 'new-case', renotify: true, requireInteraction: urgent, data: { url: '/admin/#/cases' } });
  })());
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/admin/#/cases';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = wins.find((w) => new URL(w.url).pathname.startsWith('/admin'));
    if (open) { await open.focus(); try { await open.navigate(url); } catch (e) {} return; }
    await self.clients.openWindow(url);
  })());
});
