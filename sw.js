/* Mapa de Campo — service worker.
   Guarda o aplicativo e as bibliotecas de leitura de PDF para funcionar
   offline depois do primeiro carregamento com internet. Nenhum dado do
   usuário passa por aqui: o PDF importado, marcadores e trilhas ficam
   no IndexedDB do aparelho. */
'use strict';

const CACHE = 'mapa-de-campo-v2';
const APP_SHELL = [
  '.',
  'index.html',
  'style.css',
  'app.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'vendor/pdf.min.js',
  'vendor/pdf.worker.min.js',
  'vendor/pdf-lib.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(APP_SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  /* Navegação: tenta a rede e cai para o app guardado quando offline. */
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(CACHE);
        cache.put('index.html', fresh.clone());
        return fresh;
      } catch (e) {
        const cached = await caches.match('index.html', { ignoreSearch: true });
        if (cached) return cached;
        throw e;
      }
    })());
    return;
  }

  const isSameOrigin = url.origin === self.location.origin;
  if (!isSameOrigin) return;

  /* App e bibliotecas locais: cache primeiro, rede como reserva (e atualiza o cache). */
  event.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: isSameOrigin });
    if (cached) return cached;
    const fresh = await fetch(req);
    if (fresh && (fresh.ok || fresh.type === 'opaque')) {
      const cache = await caches.open(CACHE);
      cache.put(req, fresh.clone());
    }
    return fresh;
  })());
});
