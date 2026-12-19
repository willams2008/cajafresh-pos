/**
 * Suite PWA / Service Worker & Seguridad Vercel (Misión #4 — PC-2)
 * Verifica cabeceras HTTP de seguridad y redirecciones en landing/vercel.json,
 * estrategias Network-Only (Supabase/API), Network-First (app.js/index.html) y
 * Cache-First (/vendor/, /webfonts/) en mobile/sw.js, paridad con landing/mobile/sw.js
 * y documentación de despliegue.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const VERCEL_PATH = path.join(ROOT, 'landing', 'vercel.json');
const MOBILE_SW_PATH = path.join(ROOT, 'mobile', 'sw.js');
const LANDING_SW_PATH = path.join(ROOT, 'landing', 'mobile', 'sw.js');
const DEPLOY_DOC_PATH = path.join(ROOT, 'docs', 'GUIA_DESPLIEGUE_DOMINIO_Y_TIENDAS.md');

function loadServiceWorkerHarness(opts = {}) {
  const code = fs.readFileSync(MOBILE_SW_PATH, 'utf8');
  const listeners = {};
  const cacheStore = new Map(Object.entries(opts.initialCache || {}));
  const putCalls = [];

  const cacheObj = {
    addAll: jest.fn(async () => {}),
    put: jest.fn(async (req, res) => {
      const key = typeof req === 'string' ? req : req.url;
      putCalls.push(key);
      cacheStore.set(key, res);
    }),
  };

  const fetchMock = opts.fetchMock || jest.fn(async (req) => ({
    ok: true,
    status: 200,
    source: 'network',
    url: req.url,
    clone() {
      return { ...this, cloned: true };
    },
  }));

  const sandbox = {
    URL,
    console,
    Response: class FakeResponse {
      constructor(body, init = {}) {
        this.body = body;
        this.status = init.status || 200;
        this.statusText = init.statusText || 'OK';
        this.ok = this.status >= 200 && this.status < 300;
      }
      clone() {
        return new FakeResponse(this.body, { status: this.status, statusText: this.statusText });
      }
    },
    caches: {
      open: jest.fn(async () => cacheObj),
      keys: jest.fn(async () => ['punto-pila-v2', 'caja-fresh-mobile-v3']),
      delete: jest.fn(async () => true),
      match: jest.fn(async (req) => {
        const key = typeof req === 'string' ? req : req.url;
        return cacheStore.get(key) || null;
      }),
    },
    fetch: fetchMock,
    self: {
      addEventListener: (name, fn) => {
        listeners[name] = fn;
      },
      skipWaiting: jest.fn(),
      clients: { claim: jest.fn() },
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  function dispatchFetch(url, extra = {}) {
    let respondedWith = null;
    const event = {
      request: {
        url,
        method: extra.method || 'GET',
        mode: extra.mode || 'cors',
      },
      respondWith: (promise) => {
        respondedWith = promise;
      },
    };
    listeners.fetch(event);
    return { intercepted: respondedWith !== null, promise: respondedWith };
  }

  return { listeners, dispatchFetch, fetchMock, cacheStore, putCalls, caches: sandbox.caches };
}

describe('Seguridad HTTP y Rutas — landing/vercel.json', () => {
  test('declara cabeceras X-Content-Type-Options, X-Frame-Options y Referrer-Policy en /(.*)', () => {
    const cfg = JSON.parse(fs.readFileSync(VERCEL_PATH, 'utf8'));
    expect(Array.isArray(cfg.headers)).toBe(true);
    const globalRule = cfg.headers.find((h) => h.source === '/(.*)');
    expect(globalRule).toBeDefined();

    const headerMap = Object.fromEntries(globalRule.headers.map((h) => [h.key, h.value]));
    expect(headerMap['X-Content-Type-Options']).toBe('nosniff');
    expect(headerMap['X-Frame-Options']).toBe('SAMEORIGIN');
    expect(headerMap['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
  });

  test('deshabilita caché HTTP prolongada sobre /(mobile|jefe)/sw.js', () => {
    const cfg = JSON.parse(fs.readFileSync(VERCEL_PATH, 'utf8'));
    const swRule = cfg.headers.find((h) => h.source.includes('sw.js'));
    expect(swRule).toBeDefined();
    const cc = swRule.headers.find((h) => h.key === 'Cache-Control');
    expect(cc && cc.value).toContain('no-cache');
  });

  test('conserva redirecciones /boss -> /jefe/ y rewrites de /mobile y /jefe', () => {
    const cfg = JSON.parse(fs.readFileSync(VERCEL_PATH, 'utf8'));
    expect(cfg.redirects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: '/boss', destination: '/jefe/' }),
        expect.objectContaining({ source: '/boss/:path*', destination: '/jefe/:path*' }),
      ])
    );
    expect(cfg.rewrites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: '/mobile', destination: '/mobile/index.html' }),
        expect.objectContaining({ source: '/jefe/(.*)', destination: '/jefe/$1' }),
      ])
    );
  });
});

describe('Blindaje Service Worker — mobile/sw.js', () => {
  test('compila sin errores, usa caché Caja Fresh y elimina referencias a punto-pila', () => {
    const code = fs.readFileSync(MOBILE_SW_PATH, 'utf8');
    expect(() => new vm.Script(code, { filename: 'mobile/sw.js' })).not.toThrow();
    expect(code).toContain('caja-fresh-mobile-v3');
    expect(code).not.toMatch(/CACHE_NAME\s*=\s*['"]punto-pila/i);
  });

  test('excluye Supabase REST, /api/ y socket.io (Network-Only, sin interceptar ni cachear)', () => {
    const { dispatchFetch } = loadServiceWorkerHarness();
    const bypassedUrls = [
      'https://effgvevvnfzcuvtulyvs.supabase.co/rest/v1/store_products?store_id=eq.demo',
      'https://effgvevvnfzcuvtulyvs.supabase.co/auth/v1/token',
      'https://tienda.ejemplo.com/api/mobile/config',
      'https://tienda.ejemplo.com/socket.io/?EIO=4',
    ];
    for (const u of bypassedUrls) {
      const res = dispatchFetch(u);
      expect({ url: u, intercepted: res.intercepted }).toEqual({ url: u, intercepted: false });
    }
    const postRes = dispatchFetch('https://tienda.ejemplo.com/mobile/app.js', { method: 'POST' });
    expect(postRes.intercepted).toBe(false);
  });

  test('aplica Network-First para app.js e index.html (prefiere red sobre caché vieja)', async () => {
    const staleCached = { ok: true, status: 200, source: 'stale-cache' };
    const { dispatchFetch, fetchMock, putCalls } = loadServiceWorkerHarness({
      initialCache: {
        'https://tienda.ejemplo.com/mobile/app.js': staleCached,
      },
    });

    const { intercepted, promise } = dispatchFetch('https://tienda.ejemplo.com/mobile/app.js');
    expect(intercepted).toBe(true);
    const response = await promise;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.source).toBe('network');
    expect(putCalls).toContain('https://tienda.ejemplo.com/mobile/app.js');
  });

  test('sirve fallback desde caché para app.js cuando no hay red (offline)', async () => {
    const cachedApp = { ok: true, status: 200, source: 'offline-cache' };
    const { dispatchFetch } = loadServiceWorkerHarness({
      initialCache: {
        'https://tienda.ejemplo.com/mobile/app.js': cachedApp,
      },
      fetchMock: jest.fn(async () => {
        throw new Error('Network offline');
      }),
    });

    const { promise } = dispatchFetch('https://tienda.ejemplo.com/mobile/app.js');
    const response = await promise;
    expect(response).toBe(cachedApp);
  });

  test('aplica Cache-First para /vendor/ y /webfonts/ cuando ya existen en caché', async () => {
    const cachedVendor = { ok: true, status: 200, source: 'vendor-cache' };
    const { dispatchFetch, fetchMock } = loadServiceWorkerHarness({
      initialCache: {
        'https://tienda.ejemplo.com/vendor/tailwindcss.js': cachedVendor,
      },
    });

    const { intercepted, promise } = dispatchFetch('https://tienda.ejemplo.com/vendor/tailwindcss.js');
    expect(intercepted).toBe(true);
    const response = await promise;
    expect(response).toBe(cachedVendor);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('paridad exacta entre mobile/sw.js y landing/mobile/sw.js', () => {
    const a = fs.readFileSync(MOBILE_SW_PATH, 'utf8').replace(/\r\n/g, '\n');
    const b = fs.readFileSync(LANDING_SW_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(b).toBe(a);
  });

  test('docs/GUIA_DESPLIEGUE_DOMINIO_Y_TIENDAS.md existe, cubre Vercel/QR/checklist y no expone secretos', () => {
    const doc = fs.readFileSync(DEPLOY_DOC_PATH, 'utf8');
    const secretRegex = new RegExp('sb_' + 'secret_[A-Za-z0-9_-]{8,}');
    expect(doc).toContain('Vercel');
    expect(doc).toContain('/mobile/?store=');
    expect(doc).toContain('/jefe/');
    expect(doc).toContain('Checklist');
    expect(doc).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./);
    expect(doc).not.toMatch(secretRegex);
  });
});
