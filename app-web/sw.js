// SmartList: guarda o app no aparelho para abrir sem internet.
const VERSAO = 'smartlist-v5';
const BASE = ['/', '/index.html', '/manifest.json', '/icons/apple-touch-icon.png', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSAO).then(c => c.addAll(BASE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Banco de dados do Firebase: nunca passa pelo cache daqui (ele tem o próprio).
  if (url.hostname.endsWith('googleapis.com')) return;

  // Página: tenta a internet primeiro para pegar a versão nova; sem internet, usa a guardada.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req)
      .then(r => { const c = r.clone(); caches.open(VERSAO).then(k => k.put('/index.html', c)); return r; })
      .catch(() => caches.match('/index.html')));
    return;
  }

  // Ícones, fontes e bibliotecas: usa o guardado e atualiza por trás.
  const proprio = url.origin === location.origin;
  const externo = ['www.gstatic.com', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname);
  if (!proprio && !externo) return;
  e.respondWith(caches.match(req).then(salvo => {
    const rede = fetch(req).then(r => {
      if (r && (r.ok || r.type === 'opaque')) { const c = r.clone(); caches.open(VERSAO).then(k => k.put(req, c)); }
      return r;
    }).catch(() => salvo);
    return salvo || rede;
  }));
});

// Notificações: a função do Firebase manda {data:{title,body,url}} e aqui vira o aviso no celular.
self.addEventListener('push', e => {
  let d = {};
  try { const j = e.data ? e.data.json() : {}; d = j.data || j.notification || j; } catch (_) {}
  e.waitUntil(self.registration.showNotification(d.title || 'SmartList', {
    body: d.body || 'Novo lançamento na casa.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: d.tag || undefined,
    data: { url: d.url || '/' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    const w = ws.find(c => new URL(c.url).origin === location.origin);
    if (w) { w.focus(); return w.navigate ? w.navigate(url) : null; }
    return self.clients.openWindow(url);
  }));
});
