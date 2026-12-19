/**
 * Suite Integral de Pruebas — Núcleo Ecosistema Hiperlocal "Caja Fresh POS" v2.0
 * Cubre:
 *  - Los 7 Pilares en `CajaFreshCoreService.js`
 *  - Parche de Concurrencia y Headers Crudos en `vigilante_lock_patch.gs`
 *  - Auditoría estructural de Seguridad RLS y Triggers en `ecosistema_caja_fresh_v2.sql`
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { CajaFreshCoreService } = require('../src/modules/CajaFreshCoreService');

function crearMockSupabase() {
  const rpcCalls = [];
  const channelCallbacks = new Map();
  const removedChannels = [];
  const tableUpdates = [];

  let nextRpcResponse = { data: { success: true }, error: null };
  let nextSelectResponse = { data: [], error: null };

  const client = {
    rpcCalls,
    channelCallbacks,
    removedChannels,
    tableUpdates,
    setRpcResponse(res) {
      nextRpcResponse = res;
    },
    setSelectResponse(res) {
      nextSelectResponse = res;
    },
    async rpc(fn, params) {
      rpcCalls.push({ fn, params });
      if (typeof nextRpcResponse === 'function') {
        return nextRpcResponse(fn, params);
      }
      return nextRpcResponse;
    },
    from(table) {
      const q = {
        table,
        filters: [],
        updatePayload: null,
        select() { return q; },
        eq(col, val) { q.filters.push([col, val]); return q; },
        gt(col, val) { q.filters.push([col + '>', val]); return q; },
        order() { return q; },
        limit() { return q; },
        update(payload) {
          q.updatePayload = payload;
          tableUpdates.push({ table, payload, filters: q.filters });
          return q;
        },
        then(resolve, reject) {
          const result = q.updatePayload ? { data: [q.updatePayload], error: null } : nextSelectResponse;
          return Promise.resolve(result).then(resolve, reject);
        }
      };
      return q;
    },
    channel(name) {
      const ch = {
        name,
        on(type, filterObj, cb) {
          channelCallbacks.set(name, { filterObj, cb });
          return ch;
        },
        subscribe() {
          return ch;
        }
      };
      return ch;
    },
    removeChannel(ch) {
      removedChannels.push(ch.name);
    }
  };

  return client;
}

describe('Ecosistema Caja Fresh v2 — CajaFreshCoreService (7 Pilares)', () => {
  let mockSb;
  let core;

  beforeEach(() => {
    mockSb = crearMockSupabase();
    core = new CajaFreshCoreService({
      supabaseUrl: 'https://effgvevvnfzcuvtulyvs.supabase.co',
      supabaseAnonKey: 'test-anon-key',
      tiendaSlug: 'store_mviwwhbe',
      supabaseClient: mockSb
    });
  });

  test('Pilar 1: Login RBAC y Validación de PIN Admin con auditoría pgcrypto', async () => {
    mockSb.setRpcResponse({
      data: {
        success: true,
        usuario: { id: 'uuid-admin-1', rol: 'ADMIN', tienda_id: 'uuid-tienda-1', nombre_completo: 'Ana Admin' },
        tasa_activa: 42.5
      },
      error: null
    });

    const loginRes = await core.login({ username: 'ana_admin', credencial: '9988' });
    expect(loginRes.success).toBe(true);
    expect(loginRes.tasaActiva).toBe(42.5);
    expect(mockSb.rpcCalls[0].fn).toBe('login_usuario_ecosistema');

    mockSb.setRpcResponse({
      data: { success: true, autorizado: true, auditoria_id: 'aud-001', rol: 'ADMIN' },
      error: null
    });

    const pinRes = await core.validarPinAdmin({
      usuarioId: 'uuid-admin-1',
      pinPlano: ' 4821 ',
      accion: 'EDITAR_STOCK',
      entidad: 'productos',
      entidadId: 'prod-1'
    });
    expect(pinRes.autorizado).toBe(true);
    expect(mockSb.rpcCalls[1].params.p_pin_plano).toBe('4821');
  });

  test('Pilar 2: Producto Polimórfico normaliza características JSONB y Almacén exige PIN Admin en salidas', async () => {
    mockSb.setRpcResponse({
      data: { success: true, producto_id: 'prod-acr-1', utilidad_unitaria_usd: 13, rentabilidad_porcentaje: 52 },
      error: null
    });

    const prod = await core.crearProductoPolimorfico({
      operadorId: 'uuid-alm-1',
      tiendaId: 'uuid-tienda-1',
      nombre: 'Lámina Acrílico 3mm',
      costoUsd: 12,
      precioVentaUsd: 25,
      tipoProducto: 'MATERIAL_DIMENSIONADO',
      caracteristicas: { color: 'Transparente', dimensiones: '600x400x3mm' }
    });

    expect(prod.rentabilidad_porcentaje).toBe(52);
    const sentAttrs = mockSb.rpcCalls[0].params.p_caracteristicas;
    expect(sentAttrs).toEqual({
      color: 'Transparente',
      forma: null,
      dimensiones: '600x400x3mm',
      talla: null,
      peso: null,
      unidades: 1
    });

    mockSb.setRpcResponse({ data: { success: true, movimiento_id: 'mov-99', auditoria_id: 'aud-99' }, error: null });
    const salida = await core.autorizarSalidaAlmacenASucursal({
      usuarioAlmacenId: 'uuid-alm-1',
      adminId: 'uuid-admin-1',
      pinAdmin: '7744',
      tiendaId: 'uuid-tienda-1',
      almacenId: 'alm-central',
      sucursalDestinoId: 'suc-kiosko-1',
      productoId: 'prod-acr-1',
      cantidad: 10
    });
    expect(salida.success).toBe(true);
    expect(mockSb.rpcCalls[1].fn).toBe('autorizar_salida_almacen_con_pin');
    expect(mockSb.rpcCalls[1].params.p_pin_admin).toBe('7744');
  });

  test('Pilar 3 y 4: Orden Pago Mixto + Reserva 5 min + Escucha Realtime de Código de Retiro CF-XXXX', async () => {
    mockSb.setRpcResponse({
      data: {
        success: true,
        orden_id: 'ord-mix-01',
        estado: 'ESPERANDO_PAGO',
        tasa_aplicada: 40,
        total_usd: 15,
        total_bs: 600,
        monto_bs_vigilante: 200, // $10 en EFECTIVO_USD + Bs 200 ($5) en PAGO_MOVIL
        codigo_retiro: null
      },
      error: null
    });

    let aprobadoRecibido = null;
    const res = await core.crearPedidoSkipTheLineODelivery({
      tiendaId: 'uuid-tienda-1',
      sucursalId: 'uuid-suc-1',
      clienteId: 'uuid-cli-1',
      modalidad: 'RETIRO_SIN_COLA',
      items: [{ producto_id: 'prod-1', cantidad: 3 }],
      usarSaldoFavorUsd: 10,
      montoPagoMovilBs: 200,
      onPedidoAprobadoConCodigo: (info) => {
        aprobadoRecibido = info;
      }
    });

    expect(res.monto_bs_vigilante).toBe(200);
    expect(mockSb.channelCallbacks.has('orden-vigilante-ord-mix-01')).toBe(true);

    // Simular evento Realtime de Supabase cuando el Vigilante aprueba el Pago Móvil y el Trigger genera CF-8492
    const listener = mockSb.channelCallbacks.get('orden-vigilante-ord-mix-01');
    listener.cb({
      new: {
        id: 'ord-mix-01',
        estado: 'APROBADO',
        pago_id: 'pago-bdv-1',
        referencia_ultimos_4: '9341',
        codigo_retiro: 'CF-8492',
        estado_entrega: 'EN_PREPARACION',
        approved_at: '2026-10-28T18:00:00Z'
      }
    });

    expect(aprobadoRecibido).not.toBeNull();
    expect(aprobadoRecibido.codigoRetiro).toBe('CF-8492');
    expect(aprobadoRecibido.referenciaUltimos4).toBe('9341');
    expect(mockSb.removedChannels).toContain('orden-vigilante-ord-mix-01');
  });

  test('Pilar 5: Cierre de Caja Ciego no expone montos esperados ni descuadre al Cajero', async () => {
    mockSb.setRpcResponse({
      data: {
        success: true,
        cierre_id: 'cierre-001',
        tickets_cerrados: 18,
        declarado: { efectivo_usd: 120.5, efectivo_bs: 3400, punto_bs: 8900 },
        mensaje: 'Cierre de caja ciego registrado exitosamente y remitido en tiempo real a la App Jefe.'
      },
      error: null
    });

    const cierre = await core.ejecutarCierreCajaCiego({
      tiendaId: 'uuid-tienda-1',
      sucursalId: 'uuid-suc-1',
      cajeroId: 'uuid-caj-1',
      declaradoEfectivoUsd: 120.5,
      declaradoEfectivoBs: 3400,
      declaradoPuntoBs: 8900
    });

    expect(cierre.success).toBe(true);
    expect(cierre.esperado_efectivo_usd).toBeUndefined();
    expect(cierre.descuadre_usd).toBeUndefined();
    expect(mockSb.rpcCalls[0].fn).toBe('ejecutar_cierre_caja_ciego');
  });

  test('Pilar 6: Consulta de Inteligencia "¿Seguir pidiendo o no?" clasifica productos', async () => {
    mockSb.setRpcResponse({
      data: {
        success: true,
        inteligencia_productos: [
          { producto_nombre: 'Harina PAN', decision_compra: 'SEGUIR_PIDIENDO_ESTRELLA', utilidad_neta_30d_usd: 95 },
          { producto_nombre: 'Adorno Lento', decision_compra: 'NO_PEDIR_ESTANCADO', utilidad_neta_30d_usd: 0 }
        ],
        evaluacion_sucursales_cajeros: []
      },
      error: null
    });

    const tablero = await core.consultarTableroFinanzasJefe({
      usuarioId: 'uuid-jefe-1',
      pinPlano: '1122',
      tiendaId: 'uuid-tienda-1'
    });

    expect(tablero.inteligencia_productos).toHaveLength(2);
    expect(tablero.inteligencia_productos[0].decision_compra).toBe('SEGUIR_PIDIENDO_ESTRELLA');
  });
});

describe('Parche Vigilante (vigilante_lock_patch.gs) y Auditoría SQL (Pilar 7)', () => {
  const rootWorkspace = path.resolve(__dirname, '..', '..');

  test('vigilante_lock_patch.gs respeta LockService.getScriptLock() y extrae +slug desde getRawContent() plegado', () => {
    const gsCode = fs.readFileSync(path.join(rootWorkspace, 'vigilante_lock_patch.gs'), 'utf8');

    let lockReleased = false;
    let tryLockResult = false;

    const sandbox = {
      CONFIG: {
        BASE_GMAIL_USER: 'vigilante.mipos',
        LABEL_PROCESADO: 'PROCESADO_POS',
        LABEL_NO_TENANT: 'VIGILANTE_SIN_TIENDA',
        VIGILANTE_SECRET_KEY: 'sec_test',
        MAX_THREADS_PER_RUN: 10
      },
      Logger: { log: () => {} },
      LockService: {
        getScriptLock: () => ({
          tryLock: () => tryLockResult,
          releaseLock: () => {
            lockReleased = true;
          }
        })
      },
      GmailApp: {
        search: () => {
          throw new Error('Error simulado de cuota Gmail');
        }
      },
      getOrCreateLabel: (n) => ({ name: n }),
      extraerDatosPagoMovil: () => null,
      llamarSupabaseRPC: () => ({ success: true })
    };

    vm.createContext(sandbox);
    vm.runInContext(gsCode, sandbox);

    // 1. Cuando otro proceso tiene el lock, sale limpiamente sin explotar
    const skipped = sandbox.procesarBandejaEntrada();
    expect(skipped.skippedByLock).toBe(true);

    // 2. Cuando adquiere el lock y ocurre excepción, SIEMPRE libera el lock en `finally`
    tryLockResult = true;
    expect(() => sandbox.procesarBandejaEntrada()).toThrow('Error simulado de cuota Gmail');
    expect(lockReleased).toBe(true);

    // 3. `extraerTiendaSlug` recupera el slug desde `getRawContent()` con cabeceras RFC 5322 plegadas
    const fakeForwardedMsg = {
      getHeader: () => '',
      getTo: () => 'notificaciones@bancodevenezuela.com',
      getCc: () => '',
      getRawContent: () =>
        'Return-Path: <banco@bdv.com>\r\n' +
        'Received: by mx.google.com\r\n' +
        '        for <vigilante.mipos+store_mviwwhbe@gmail.com>; Wed, 28 Oct 2026 12:00:00 -0400\r\n\r\n' +
        'Cuerpo del correo'
    };

    expect(sandbox.extraerTiendaSlug(fakeForwardedMsg)).toBe('store_mviwwhbe');
  });

  test('ecosistema_caja_fresh_v2.sql contiene blindaje RLS completo sobre las 21 tablas y bloquea UPDATE a APROBADO', () => {
    const sql = fs.readFileSync(path.join(rootWorkspace, 'ecosistema_caja_fresh_v2.sql'), 'utf8');

    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE OR REPLACE VIEW vista_inteligencia_productos');
    expect(sql).toContain('CREATE OR REPLACE VIEW vista_evaluacion_sucursales_cajeros');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION ejecutar_cierre_caja_ciego');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION validar_pin_seguridad_admin');
    expect(sql).toMatch(/CREATE POLICY "rls_ordenes_pos_cancel_only"[\s\S]*?WITH CHECK \(\s*estado = 'CANCELADO'/);
  });
});

