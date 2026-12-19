/**
 * Service Worker — Caja Fresh POS (App Móvil Cliente)
 * Estrategias:
 *  - Network-Only (sin caché): Supabase, /api/, socket.io y métodos != GET
 *  - Network-First (con fallback offline): HTML, app.js, ecosistema-mobile.js, CSS, manifest y /shared/
 *  - Cache-First (con relleno en red): /vendor/, /webfonts/ e íconos/imágenes estáticas
 */

const CACHE_NAME = 'caja-fresh-mobile-v3';
const ASSETS_TO_CACHE = [
    './',
    './index.html',
    './app.js',
    './mobile.css',
    './manifest.json',
    '/vendor/fontawesome.min.css',
    '/vendor/tailwindcss.js'
];

function isBypassRequest(request, url) {
    if (request.method !== 'GET') return true;
    const host = (url.hostname || '').toLowerCase();
    const path = url.pathname || '';
    if (host.endsWith('.supabase.co') || host === 'supabase.co') return true;
    if (
        path.includes('socket.io') ||
        path.startsWith('/api/') ||
        path.includes('/rest/v1/') ||
        path.includes('/auth/v1/') ||
        path.includes('/realtime/v1/') ||
        path.includes('/functions/v1/')
    ) {
        return true;
    }
    return false;
}

function isStaticVendorAsset(url) {
    const path = url.pathname || '';
    return (
        path.startsWith('/vendor/') ||
        path.startsWith('/webfonts/') ||
        /\.(?:woff2?|ttf|eot|png|jpe?g|webp|svg|ico)$/i.test(path)
    );
}

// Install: precache core shell and local vendor assets
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(ASSETS_TO_CACHE).catch((err) => {
                console.warn('[SW] Some assets failed to precache:', err);
            });
        })
    );
    self.skipWaiting();
});

// Activate: purge legacy caches (including punto-pila-v*)
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) => {
            return Promise.all(
                cacheNames
                    .filter((name) => name !== CACHE_NAME)
                    .map((name) => caches.delete(name))
            );
        })
    );
    self.clients.claim();
});

// Fetch: bypass APIs/Supabase, Cache-First for /vendor & /webfonts, Network-First for app code & HTML
self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // 1. Nunca cachear APIs, Supabase ni websockets
    if (isBypassRequest(event.request, url)) {
        return;
    }

    // 2. Cache-First para activos estáticos (/vendor/, /webfonts/, íconos/imágenes)
    if (isStaticVendorAsset(url)) {
        event.respondWith(
            caches.match(event.request).then((cached) => {
                if (cached) return cached;
                return fetch(event.request)
                    .then((response) => {
                        if (response && response.ok) {
                            const clone = response.clone();
                            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
                        }
                        return response;
                    })
                    .catch(() => new Response('', { status: 404, statusText: 'Not Found' }));
            })
        );
        return;
    }

    // 3. Network-First para app.js, index.html, CSS y datos de shell (evita código/precios obsoletos)
    event.respondWith(
        fetch(event.request)
            .then((response) => {
                if (response && response.ok) {
                    const clone = response.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
                }
                return response;
            })
            .catch(() => {
                return caches.match(event.request).then((cached) => {
                    if (cached) return cached;
                    if (event.request.mode === 'navigate') {
                        return caches.match('./index.html').then((navCache) => {
                            return (
                                navCache ||
                                new Response('Sin conexión', {
                                    status: 503,
                                    statusText: 'Service Unavailable'
                                })
                            );
                        });
                    }
                    return new Response('', { status: 404, statusText: 'Not Found' });
                });
            })
    );
});
