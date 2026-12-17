/* Mapa de Campo v2 — service worker.
   Guarda o aplicativo e as bibliotecas locais para funcionar offline depois
   do primeiro carregamento com internet. Os blocos de satélite/ruas ficam
   num cache separado (mapa-tiles-v1), que NÃO é apagado nas atualizações
   do app. Dados do usuário (PDF, talhões, marcadores) ficam no IndexedDB. */
'use strict';

const CACHE = 'mapa-de-campo-v3';
const TILE_CACHE = 'mapa-tiles-v1';
const APP_SHELL = [
  '.',
  'index.html',
  'style.css',
  'app.js',
  'v2.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'vendor/leaflet.css',
  'vendor/leaflet.js',
  'vendor/images/layers.png',
  'vendor/images/layers-2x.png',
  'vendor/images/marker-icon.png',
  'vendor/images/marker-icon-2x.png',
  'vendor/images/marker-shadow.png',
  'vendor/pdf.min.js',
  'vendor/pdf.worker.min.js',
  'vendor/pdf-lib.min.js'
];
const TILE_HOSTS = ['server.arcgisonline.com', 'tile.openstreetmap.org'];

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
    await Promise.all(names
      .filter((n) => n.startsWith('mapa-de-campo-') && n !== CACHE)
      .map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  /* Blocos de satélite/ruas: cache primeiro (offline), rede como reserva. */
  if (TILE_HOSTS.includes(url.hostname)) {
    event.respondWith((async () => {
      const cache = await caches.open(TILE_CACHE);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      const fresh = await fetch(req);
      if (fresh && (fresh.ok || fresh.type === 'opaque')) {
        cache.put(req, fresh.clone());
      }
      return fresh;
    })());
    return;
  }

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

  /* App e bibliotecas locais: rede primeiro para atualizar, cache offline. */
  event.respondWith((async () => {
    try {
      const fresh = await fetch(req);
      if (fresh && fresh.ok) {
        const cache = await caches.open(CACHE);
        cache.put(req, fresh.clone());
      }
      return fresh;
    } catch (e) {
      const cached = await caches.match(req, { ignoreSearch: true });
      if (cached) return cached;
      throw e;
    }
  })());
});
