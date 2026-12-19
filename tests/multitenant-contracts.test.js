/**
 * Suite de Contratos Multi-Tenant & Ecosistema (Misión #5 — PC-2)
 * Verifica contratos cruzados entre CajaFreshCoreService.js (solo lectura),
 * vigilante-pago.js, vigilante_lock_patch.gs, mobile/ecosistema-mobile.js
 * y ecosistema_caja_fresh_v2.sql: existencia de RPCs, normalización de slugs,
 * aislamiento entre tiendas A/B, limpieza de canales Realtime y formato CF-XXXX.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { CajaFreshCoreService } = require('../src/modules/CajaFreshCoreService');

const ROOT = path.resolve(__dirname, '..');
const CORE_PATH = path.join(ROOT, 'src', 'modules', 'CajaFreshCoreService.js');
const LANDING_CORE_PATH = path.join(ROOT, 'landing', 'shared', 'CajaFreshCoreService.js');
const VIGILANTE_POS_PATH = path.join(ROOT, 'src', 'modules', 'vigilante-pago.js');
const VIGILANTE_GS_PATH = path.join(ROOT, 'vigilante_lock_patch.gs');
const MOBILE_ECO_PATH = path.join(ROOT, 'mobile', 'ecosistema-mobile.js');
const LANDING_MOBILE_ECO_PATH = path.join(ROOT, 'landing', 'mobile', 'ecosistema-mobile.js');
const SQL_PATH = path.join(ROOT, 'ecosistema_caja_fresh_v2.sql');

function createMockSupabaseForTenants(tenantsBySlug) {
  const queries = [];
  const channelCallbacks = new Map();
  const removedChannels = [];

  return {
    queries,
    channelCallbacks,
    removedChannels,
    from(table) {
      const filters = {};
      const builder = {
        select() {
          return builder;
        },
        eq(col, val) {
          filters[col] = val;
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        then(resolve) {
          queries.push({ table, filters: { ...filters } });
          if (table === 'tiendas') {
            const found = tenantsBySlug[filters.slug];
            return Promise.resolve({ data: found ? [found.tienda] : [], error: null }).then(resolve);
          }
          if (table === 'sucursales') {
            const match = Object.values(tenantsBySlug).find((t) => t.tienda.id === filters.tienda_id);
            return Promise.resolve({
              data: match && match.sucursal ? [match.sucursal] : [],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return builder;
    },
    channel(name) {
      const ch = {
        name,
        on(_type, _filter, cb) {
          channelCallbacks.set(name, cb);
          return ch;
        },
        subscribe() {
          return ch;
        },
      };
      return ch;
    },
    removeChannel(ch) {
      removedChannels.push(ch && ch.name ? ch.name : ch);
    },
    rpc: jest.fn(async () => ({ data: { success: true }, error: null })),
  };
}

function loadVigilantePosSandbox(fetchMock, initialStoreId = '') {
  const code = fs.readFileSync(VIGILANTE_POS_PATH, 'utf8');
  const store = { freshpos_settings: JSON.stringify({ storeId: initialStoreId }) };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: fetchMock,
    URL,
    Event: class {},
    FRESH_TENANT: initialStoreId ? { storeId: initialStoreId } : {},
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
    },
    document: {
      readyState: 'complete',
      getElementById: () => null,
      querySelector: () => null,
      addEventListener() {},
      head: { appendChild() {} },
      createElement: () => ({ setAttribute() {}, appendChild() {} }),
    },
    navigator: { onLine: true },
    MutationObserver: undefined,
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => {};
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox;
}

describe('Contratos RPC entre Cliente/POS/Vigilante y ecosistema_caja_fresh_v2.sql', () => {
  test('todas las RPC invocadas en CajaFreshCoreService.js están definidas en ecosistema_caja_fresh_v2.sql', () => {
    const coreCode = fs.readFileSync(CORE_PATH, 'utf8');
    const sql = fs.readFileSync(SQL_PATH, 'utf8');
    const rpcNames = new Set();
    const re = /\.rpc\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
    let m;
    while ((m = re.exec(coreCode)) !== null) {
      rpcNames.add(m[1]);
    }
    expect(rpcNames.size).toBeGreaterThanOrEqual(15);

    const missing = [...rpcNames].filter(
      (fn) => !new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+(?:public\\.)?${fn}\\s*\\(`, 'i').test(sql)
    );
    expect(missing).toEqual([]);
  });

  test('las RPC invocadas por vigilante-pago.js y vigilante_lock_patch.gs existen en ecosistema_caja_fresh_v2.sql', () => {
    const posCode = fs.readFileSync(VIGILANTE_POS_PATH, 'utf8');
    const gsCode = fs.readFileSync(VIGILANTE_GS_PATH, 'utf8');
    const sql = fs.readFileSync(SQL_PATH, 'utf8');

    expect(posCode).toContain('rpc/reclamar_pago_por_referencia');
    expect(gsCode).toContain('llamarSupabaseRPC("procesar_pago_movil"');
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+reclamar_pago_por_referencia\s*\(/i);
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+procesar_pago_movil\s*\(/i);
  });

  test('src/modules/CajaFreshCoreService.js y landing/shared/CajaFreshCoreService.js están sincronizados', () => {
    const a = fs.readFileSync(CORE_PATH, 'utf8').replace(/\r\n/g, '\n');
    const b = fs.readFileSync(LANDING_CORE_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(b).toBe(a);
  });
});

describe('Normalización de tiendaSlug y Aislamiento Multi-Tenant (Tienda A vs Tienda B)', () => {
  test('CajaFreshCoreService.resolverContextoTienda normaliza slug con espacios y mayúsculas', async () => {
    const mockSb = createMockSupabaseForTenants({
      tienda_norte: {
        tienda: { id: 'uuid-norte', slug: 'tienda_norte', nombre: 'Tienda Norte' },
        sucursal: { id: 'suc-norte-1', tienda_id: 'uuid-norte', es_principal: true },
      },
    });
    const svc = new CajaFreshCoreService({ supabaseClient: mockSb, tiendaSlug: '  Tienda_Norte  ' });
    const ctx = await svc.resolverContextoTienda();
    expect(ctx.tienda.id).toBe('uuid-norte');
    expect(mockSb.queries[0]).toEqual({
      table: 'tiendas',
      filters: { slug: 'tienda_norte', activo: true },
    });
  });

  test('vigilante-pago.js normaliza storeId a minúsculas/trim al resolver tienda_id', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify([{ id: 'uuid-centro' }]),
    }));
    const sb = loadVigilantePosSandbox(fetchMock, '  Sucursal_Centro  ');
    const id = await sb.Vigilante.resolveTiendaId();
    expect(id).toBe('uuid-centro');
    expect(fetchMock.mock.calls[0][0]).toContain('tiendas?slug=eq.sucursal_centro&activo=eq.true');
  });

  test('vigilante_lock_patch.gs normaliza alias +Slug con mayúsculas a minúsculas', () => {
    const gsCode = fs.readFileSync(VIGILANTE_GS_PATH, 'utf8');
    const sb = { CONFIG: { BASE_GMAIL_USER: 'vigilante.mipos' }, Logger: { log: () => {} } };
    vm.createContext(sb);
    vm.runInContext(gsCode, sb);

    const slug = sb.extraerTiendaSlug({
      getHeader: (h) => (h === 'Delivered-To' ? 'vigilante.mipos+Bodega_Sur@gmail.com' : ''),
      getTo: () => '',
      getCc: () => '',
      getRawContent: () => '',
    });
    expect(slug).toBe('bodega_sur');
  });

  test('aislamiento estricto en CajaFreshCoreService entre Tienda A y Tienda B', async () => {
    const tenants = {
      tienda_alfa: {
        tienda: { id: 'uuid-alfa', slug: 'tienda_alfa' },
        sucursal: { id: 'suc-alfa', tienda_id: 'uuid-alfa' },
      },
      tienda_beta: {
        tienda: { id: 'uuid-beta', slug: 'tienda_beta' },
        sucursal: { id: 'suc-beta', tienda_id: 'uuid-beta' },
      },
    };
    const sbA = createMockSupabaseForTenants(tenants);
    const sbB = createMockSupabaseForTenants(tenants);
    const coreA = new CajaFreshCoreService({ supabaseClient: sbA, tiendaSlug: 'tienda_alfa' });
    const coreB = new CajaFreshCoreService({ supabaseClient: sbB, tiendaSlug: 'tienda_beta' });

    const [ctxA, ctxB] = await Promise.all([
      coreA.resolverContextoTienda(),
      coreB.resolverContextoTienda(),
    ]);
    expect(ctxA.tienda.id).toBe('uuid-alfa');
    expect(ctxA.sucursal.id).toBe('suc-alfa');
    expect(ctxB.tienda.id).toBe('uuid-beta');
    expect(ctxB.sucursal.id).toBe('suc-beta');
    expect(sbA.queries.every((q) => q.filters.slug !== 'tienda_beta' && q.filters.tienda_id !== 'uuid-beta')).toBe(true);
    expect(sbB.queries.every((q) => q.filters.slug !== 'tienda_alfa' && q.filters.tienda_id !== 'uuid-alfa')).toBe(true);
  });

  test('aislamiento en vigilante-pago.js: cambiar de Tienda A a Tienda B invalida caché de tienda', async () => {
    const fetchMock = jest.fn(async (url) => {
      if (url.includes('slug=eq.tienda_alfa')) {
        return { ok: true, text: async () => JSON.stringify([{ id: 'uuid-alfa' }]) };
      }
      if (url.includes('slug=eq.tienda_beta')) {
        return { ok: true, text: async () => JSON.stringify([{ id: 'uuid-beta' }]) };
      }
      return { ok: true, text: async () => '[]' };
    });

    const sb = loadVigilantePosSandbox(fetchMock, 'tienda_alfa');
    expect(await sb.Vigilante.resolveTiendaId()).toBe('uuid-alfa');

    sb.FRESH_TENANT.storeId = 'tienda_beta';
    expect(await sb.Vigilante.resolveTiendaId()).toBe('uuid-beta');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('Limpieza de Canales Realtime y Contrato de Código CF-XXXX', () => {
  test('monitorearOrdenVigilanteRealtime entrega CF-XXXX y limpia canal al pasar a APROBADO', () => {
    const mockSb = createMockSupabaseForTenants({});
    const svc = new CajaFreshCoreService({ supabaseClient: mockSb, tiendaSlug: 'tienda_alfa' });
    const onApproved = jest.fn();

    svc.monitorearOrdenVigilanteRealtime({ ordenId: 'ord-100', onApproved });
    expect(svc.canalesActivos.has('orden-vigilante-ord-100')).toBe(true);

    const listener = mockSb.channelCallbacks.get('orden-vigilante-ord-100');
    listener({
      new: {
        id: 'ord-100',
        estado: 'APROBADO',
        pago_id: 'pago-99',
        referencia_ultimos_4: '0042',
        codigo_retiro: 'CF-8492',
        estado_entrega: 'EN_PREPARACION',
        approved_at: '2026-12-19T12:00:00Z',
      },
    });

    expect(onApproved).toHaveBeenCalledWith(
      expect.objectContaining({
        ordenId: 'ord-100',
        referenciaUltimos4: '0042',
        codigoRetiro: 'CF-8492',
      })
    );
    expect(svc.canalesActivos.size).toBe(0);
    expect(mockSb.removedChannels).toContain('orden-vigilante-ord-100');
  });

  test('monitorearOrdenVigilanteRealtime limpia canal al CANCELADO y con cerrarTodosLosCanales()', () => {
    const mockSb = createMockSupabaseForTenants({});
    const svc = new CajaFreshCoreService({ supabaseClient: mockSb, tiendaSlug: 'tienda_alfa' });

    svc.monitorearOrdenVigilanteRealtime({ ordenId: 'ord-cancel' });
    mockSb.channelCallbacks.get('orden-vigilante-ord-cancel')({
      new: { id: 'ord-cancel', estado: 'CANCELADO' },
    });
    expect(svc.canalesActivos.has('orden-vigilante-ord-cancel')).toBe(false);
    expect(mockSb.removedChannels).toContain('orden-vigilante-ord-cancel');

    svc.monitorearOrdenVigilanteRealtime({ ordenId: 'ord-a' });
    svc.monitorearOrdenVigilanteRealtime({ ordenId: 'ord-b' });
    expect(svc.canalesActivos.size).toBe(2);
    svc.cerrarTodosLosCanales();
    expect(svc.canalesActivos.size).toBe(0);
    expect(mockSb.removedChannels).toEqual(
      expect.arrayContaining(['orden-vigilante-ord-a', 'orden-vigilante-ord-b'])
    );
  });

  test('ecosistema_caja_fresh_v2.sql genera CF-XXXX por tienda y mobile/ecosistema-mobile.js valida y sanea el código', () => {
    const sql = fs.readFileSync(SQL_PATH, 'utf8');
    expect(sql).toMatch(/v_codigo\s*:=\s*'CF-'\s*\|\|\s*lpad\(/i);
    expect(sql).toContain('WHERE tienda_id = p_tienda_id');

    const code = fs.readFileSync(MOBILE_ECO_PATH, 'utf8');
    const createdModal = { id: '', style: { cssText: '' }, innerHTML: '' };
    const sb = {
      URLSearchParams,
      location: { search: '?store=Tienda_Este' },
      localStorage: { getItem: () => null },
      CajaFreshCoreService: class FakeCore {
        constructor(cfg) {
          this.cfg = cfg;
        }
      },
      document: {
        readyState: 'complete',
        querySelector: () => null,
        getElementById: (id) => (id === 'cf-pickup-code-modal' && createdModal.id ? createdModal : null),
        createElement: () => createdModal,
        body: { appendChild: () => {} },
      },
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(code, sb);

    expect(sb.CajaFreshClienteCore.cfg.tiendaSlug).toBe('tienda_este');
    expect(sb.esCodigoRetiroValido('CF-8492')).toBe(true);
    expect(sb.esCodigoRetiroValido('cf-0001')).toBe(true);
    expect(sb.esCodigoRetiroValido('CF-12')).toBe(false);
    expect(sb.esCodigoRetiroValido('<script>alert(1)</script>')).toBe(false);

    sb.mostrarCodigoRetiroRapido('<img src=x onerror=alert(1)>');
    expect(createdModal.innerHTML).not.toContain('<img');
    expect(createdModal.innerHTML).toContain('&lt;IMG');
  });

  test('paridad exacta entre mobile/ecosistema-mobile.js y landing/mobile/ecosistema-mobile.js', () => {
    const a = fs.readFileSync(MOBILE_ECO_PATH, 'utf8').replace(/\r\n/g, '\n');
    const b = fs.readFileSync(LANDING_MOBILE_ECO_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(b).toBe(a);
  });
});
