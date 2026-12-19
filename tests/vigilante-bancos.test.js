/**
 * Suite unitaria del Vigilante Multi-Banco (Apps Script + Módulo POS)
 * Valida parseo para BDV, Banesco, Mercantil, BBVA Provincial y BNC,
 * formatos de monto VE/US, preservación de ceros iniciales en ref4,
 * concurrencia (LockService) y normalización en vigilante-pago.js.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const GS_PATH = path.join(ROOT, 'vigilante_lock_patch.gs');
const POS_MODULE_PATH = path.join(ROOT, 'src', 'modules', 'vigilante-pago.js');

function loadGs(overrides = {}) {
  const gsCode = fs.readFileSync(GS_PATH, 'utf8');
  let lockReleased = false;
  let tryLockResult = true;

  const sandbox = {
    CONFIG: {
      BASE_GMAIL_USER: 'vigilante.mipos',
      LABEL_PROCESADO: 'PROCESADO_POS',
      LABEL_NO_TENANT: 'VIGILANTE_SIN_TIENDA',
      VIGILANTE_SECRET_KEY: 'sec_test_placeholder',
      MAX_THREADS_PER_RUN: 15,
    },
    Logger: { log: () => {} },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => tryLockResult,
        releaseLock: () => {
          lockReleased = true;
        },
      }),
    },
    GmailApp: {
      search: () => [],
    },
    getOrCreateLabel: (n) => ({ name: n }),
    llamarSupabaseRPC: () => ({ success: true, status: 'CONCILIADO_AUTOMATICO' }),
    ...overrides,
  };

  vm.createContext(sandbox);
  vm.runInContext(gsCode, sandbox);

  return {
    sandbox,
    setTryLock: (val) => {
      tryLockResult = val;
    },
    isLockReleased: () => lockReleased,
  };
}

function makeFakeMessage(opts = {}) {
  const headers = opts.headers || {};
  let unread = opts.unread !== false;
  return {
    getId: () => opts.id || 'msg-001',
    getSubject: () => opts.subject || '',
    getPlainBody: () => opts.body || '',
    getFrom: () => opts.from || '',
    getTo: () => opts.to || '',
    getCc: () => opts.cc || '',
    getDate: () => opts.date || new Date('2026-12-19T12:00:00.000Z'),
    getHeader: (name) => headers[name] || '',
    getRawContent: () => opts.raw || '',
    isUnread: () => unread,
    markRead: () => {
      unread = false;
    },
  };
}

function loadVigilantePos(fetchMock) {
  const code = fs.readFileSync(POS_MODULE_PATH, 'utf8');
  const store = { freshpos_settings: JSON.stringify({ storeId: 'tienda_demo' }) };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: fetchMock,
    URL,
    Event: class {},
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
  return sandbox.Vigilante;
}

describe('Vigilante Multi-Banco (vigilante_lock_patch.gs)', () => {
  test('detecta y extrae Pago Móvil de Banco de Venezuela (BDV)', () => {
    const { sandbox } = loadGs();
    const res = sandbox.extraerDatosPagoMovil(
      'Recibiste un Pago Móvil BDV por Bs. 1.234,56 desde el 0414-555-1234. Número de referencia: 0000120042.',
      'Notificación BDVenLínea Pago Móvil',
      'notificaciones@bancodevenezuela.com'
    );
    expect(res).toEqual({
      banco: 'BDV',
      monto: 1234.56,
      referenciaCompleta: '0000120042',
      ultimos4: '0042',
      telefono: '04145551234',
    });
  });

  test('detecta y extrae Pago Móvil de Banesco', () => {
    const { sandbox } = loadGs();
    const res = sandbox.extraerDatosPagoMovil(
      'Estimado cliente, recibió un pago móvil por Bs 450,75. Teléfono emisor: +58 412 333 9876. Referencia: 987654321.',
      'Banesco Pago Móvil - Abono recibido',
      'alertas@banesco.com'
    );
    expect(res).toEqual({
      banco: 'BANESCO',
      monto: 450.75,
      referenciaCompleta: '987654321',
      ultimos4: '4321',
      telefono: '04123339876',
    });
  });

  test('detecta y extrae Pago Móvil de Mercantil', () => {
    const { sandbox } = loadGs();
    const res = sandbox.extraerDatosPagoMovil(
      'Tpago recibido. Monto: VES 2,345.50. Operación Nro: 0011223344. Desde 0424-777-8899.',
      'Mercantil en Línea - Tpago',
      'noreply@mercantilbanco.com'
    );
    expect(res).toEqual({
      banco: 'MERCANTIL',
      monto: 2345.5,
      referenciaCompleta: '0011223344',
      ultimos4: '3344',
      telefono: '04247778899',
    });
  });

  test('detecta y extrae Pago Móvil de BBVA Provincial', () => {
    const { sandbox } = loadGs();
    const res = sandbox.extraerDatosPagoMovil(
      'Has recibido un Dinero Rápido por Bs.S 89,00. Ref. #55667788. Tel: 0416 123 4567.',
      'BBVA Provincial - Alerta de ingreso',
      'alertas@provincial.com'
    );
    expect(res).toEqual({
      banco: 'PROVINCIAL',
      monto: 89,
      referenciaCompleta: '55667788',
      ultimos4: '7788',
      telefono: '04161234567',
    });
  });

  test('detecta y extrae Pago Móvil de BNC', () => {
    const { sandbox } = loadGs();
    const res = sandbox.extraerDatosPagoMovil(
      'Banco Nacional de Crédito informa pago móvil recibido por monto de 15.000,25 Bs. Nro. operación: 0000009001. Origen 04269876543.',
      'BNCenLínea - Notificación',
      'notificaciones@bnc.com.ve'
    );
    expect(res).toEqual({
      banco: 'BNC',
      monto: 15000.25,
      referenciaCompleta: '0000009001',
      ultimos4: '9001',
      telefono: '04269876543',
    });
  });

  test('parsearMontoBs_ soporta formato venezolano Bs. 1.234,56 y miles grandes', () => {
    const { sandbox } = loadGs();
    expect(sandbox.parsearMontoBs_('Bs. 1.234,56')).toBe(1234.56);
    expect(sandbox.parsearMontoBs_('1.234,56')).toBe(1234.56);
    expect(sandbox.parsearMontoBs_('12.345.678,90')).toBe(12345678.9);
    expect(sandbox.parsearMontoBs_('1.500')).toBe(1500);
  });

  test('parsearMontoBs_ soporta formato anglosajón 1,234.56', () => {
    const { sandbox } = loadGs();
    expect(sandbox.parsearMontoBs_('1,234.56')).toBe(1234.56);
    expect(sandbox.parsearMontoBs_('1,000,500.75')).toBe(1000500.75);
  });

  test('parsearMontoBs_ soporta montos simples con coma o punto decimal (45,00 y 45.00)', () => {
    const { sandbox } = loadGs();
    expect(sandbox.parsearMontoBs_('45,00')).toBe(45);
    expect(sandbox.parsearMontoBs_('45.00')).toBe(45);
    expect(sandbox.parsearMontoBs_('0')).toBeNull();
    expect(sandbox.parsearMontoBs_('abc')).toBeNull();
  });

  test('preserva ceros a la izquierda en ultimos4 (0000120042 y número 42 -> "0042")', () => {
    const { sandbox } = loadGs();
    expect(sandbox.normalizarUltimos4Vigilante_('0000120042')).toBe('0042');
    expect(sandbox.normalizarUltimos4Vigilante_(42)).toBe('0042');
    expect(sandbox.normalizarUltimos4Vigilante_('1234567')).toBe('4567');
    expect(sandbox.normalizarUltimos4Vigilante_('')).toBeNull();

    const parsed = sandbox.extraerDatosPagoMovil(
      'Pago móvil recibido Bs 100,00 Ref: 0000120042',
      'Banesco',
      'alertas@banesco.com'
    );
    expect(parsed.ultimos4).toBe('0042');
    expect(typeof parsed.ultimos4).toBe('string');
  });

  test('rechaza correos no bancarios devolviendo null', () => {
    const { sandbox } = loadGs();
    const res = sandbox.extraerDatosPagoMovil(
      'Aprovecha nuestra oferta de Bs. 500,00. Ref: 12345678.',
      'Newsletter semanal de ofertas',
      'marketing@tienda-externa.com'
    );
    expect(res).toBeNull();
  });

  test('rechaza correos bancarios incompletos sin referencia o sin monto', () => {
    const { sandbox } = loadGs();
    expect(
      sandbox.extraerDatosPagoMovil(
        'Recibiste un Pago Móvil por Bs. 250,00.',
        'Banesco notificación',
        'alertas@banesco.com'
      )
    ).toBeNull();
    expect(
      sandbox.extraerDatosPagoMovil(
        'Consulta de saldo. Referencia: 12345678.',
        'BDV alerta',
        'notificaciones@bancodevenezuela.com'
      )
    ).toBeNull();
  });

  test('extraerTiendaSlug obtiene slug desde cabecera Delivered-To', () => {
    const { sandbox } = loadGs();
    const msg = makeFakeMessage({
      headers: { 'Delivered-To': 'vigilante.mipos+tienda_norte@gmail.com' },
    });
    expect(sandbox.extraerTiendaSlug(msg)).toBe('tienda_norte');
  });

  test('procesarBandejaEntrada concilia extremo a extremo y envía p_ultimos_4 como "0042"', () => {
    const rpcSpy = jest.fn(() => ({ success: true, status: 'CONCILIADO_AUTOMATICO' }));
    const labelsAdded = [];
    const msg = makeFakeMessage({
      id: 'msg-bdv-42',
      subject: 'Notificación BDV Pago Móvil',
      body: 'Recibiste Bs. 1.234,56. Referencia: 0000120042. Desde 0414-000-1122.',
      from: 'notificaciones@bancodevenezuela.com',
      headers: { 'Delivered-To': 'vigilante.mipos+tienda_norte@gmail.com' },
    });
    const fakeThread = {
      getMessages: () => [msg],
      addLabel: (lbl) => labelsAdded.push(lbl.name),
    };

    const { sandbox, isLockReleased } = loadGs({
      GmailApp: { search: () => [fakeThread] },
      llamarSupabaseRPC: rpcSpy,
    });

    const out = sandbox.procesarBandejaEntrada();
    expect(out).toEqual({
      success: true,
      skippedByLock: false,
      procesados: 1,
      conciliados: 1,
    });
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    const [fnName, payload] = rpcSpy.mock.calls[0];
    expect(fnName).toBe('procesar_pago_movil');
    expect(payload.p_tienda_slug).toBe('tienda_norte');
    expect(payload.p_banco).toBe('BDV');
    expect(payload.p_monto_bs).toBe(1234.56);
    expect(payload.p_ultimos_4).toBe('0042');
    expect(payload.p_referencia_completa).toBe('0000120042');
    expect(labelsAdded).toContain('PROCESADO_POS');
    expect(msg.isUnread()).toBe(false);
    expect(isLockReleased()).toBe(true);
  });

  test('procesarBandejaEntrada libera el lock cuando llamarSupabaseRPC lanza excepción', () => {
    const msg = makeFakeMessage({
      subject: 'Banesco Pago Móvil',
      body: 'Monto Bs. 100,00 Referencia: 0000120042',
      from: 'alertas@banesco.com',
      headers: { 'Delivered-To': 'vigilante.mipos+mi_tienda@gmail.com' },
    });
    const fakeThread = {
      getMessages: () => [msg],
      addLabel: () => {},
    };

    const { sandbox, isLockReleased } = loadGs({
      GmailApp: { search: () => [fakeThread] },
      llamarSupabaseRPC: () => {
        throw new Error('Timeout Supabase 504');
      },
    });

    expect(() => sandbox.procesarBandejaEntrada()).toThrow('Timeout Supabase 504');
    expect(isLockReleased()).toBe(true);
  });
});

describe('Vigilante POS (src/modules/vigilante-pago.js)', () => {
  test('normalizarUltimos4 preserva ceros a la izquierda y reclamar envía p_ultimos_4 normalizado', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ status: 'APROBADO', pago_id: 'p1' }),
    }));
    const V = loadVigilantePos(fetchMock);

    expect(V.normalizarUltimos4('0000120042')).toBe('0042');
    expect(V.normalizarUltimos4(42)).toBe('0042');
    expect(V.normalizarUltimos4('123456')).toBe('3456');
    expect(V.normalizarUltimos4('')).toBeNull();

    await V.reclamar('ord-1', 42);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/rest/v1/rpc/reclamar_pago_por_referencia');
    expect(JSON.parse(options.body)).toEqual({
      p_orden_id: 'ord-1',
      p_ultimos_4: '0042',
    });
  });
});
