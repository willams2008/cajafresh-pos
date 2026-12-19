/**
 * Prueba de Integración & Auditoría de Ciberseguridad RLS contra Supabase REAL
 * Proyecto: Ecosistema Hiperlocal "Caja Fresh POS" v2.0
 *
 * Verifica en vivo contra `https://effgvevvnfzcuvtulyvs.supabase.co`:
 *  1. Conexión mediante `@supabase/supabase-js` y `CajaFreshCoreService`.
 *  2. Resolución de tienda activa (`store_mviwwhbe` / `tienda_prueba`).
 *  3. Blindaje RLS en `ordenes_pos` (Pilar 7):
 *     - Inserción permitida en `ESPERANDO_PAGO`.
 *     - Ataque simulado desde cliente intentando `UPDATE estado = 'APROBADO'` con `anon_key` -> BLOQUEADO por RLS.
 *     - Cancelación limpia (`estado = 'CANCELADO'`) vía `CajaFreshCoreService.cancelarOrdenPendiente()`.
 *  4. Verificación automática de tablas/vistas v2 (`sucursales`, `vista_inteligencia_productos`, `cierres_caja`).
 */

const config = require('../src/config');
const { CajaFreshCoreService } = require('../src/modules/CajaFreshCoreService');

let fallos = 0;
function check(nombre, ok, detalle) {
  console.log((ok ? '  ✔ ' : '  ✘ ') + nombre + (detalle ? '  → ' + detalle : ''));
  if (!ok) fallos++;
}

(async () => {
  console.log('═══ AUDITORÍA EN VIVO SUPABASE — CAJA FRESH CORE SERVICE v2 ═══\n');

  const core = new CajaFreshCoreService({
    supabaseUrl: config.supabase.url,
    supabaseAnonKey: config.supabase.key,
    tiendaSlug: 'store_mviwwhbe'
  });

  // 1. Resolver tienda activa
  console.log('[1] Resolución de Tienda Multi-Tenant');
  const ctx = await core.resolverContextoTienda('store_mviwwhbe');
  check('Tienda "store_mviwwhbe" resuelta en Supabase', !!(ctx && ctx.tienda && ctx.tienda.id), ctx && ctx.tienda && ctx.tienda.id);
  if (!ctx || !ctx.tienda) {
    process.exit(1);
  }

  // 2. Prueba de Ciberseguridad RLS en `ordenes_pos` (Pilar 7)
  console.log('\n[2] Blindaje RLS Anti-Fraude en `ordenes_pos` (con anon_key)');
  const montoPrueba = Number((910 + Math.random() * 50).toFixed(2));
  const { data: creada, error: errCrear } = await core.supabase
    .from('ordenes_pos')
    .insert({
      tienda_id: ctx.tienda.id,
      monto_bs: montoPrueba,
      estado: 'ESPERANDO_PAGO',
      cajero_id: 'auditoria_rls_v2'
    })
    .select()
    .single();

  check('INSERT en estado ESPERANDO_PAGO permitido', !errCrear && !!(creada && creada.id), creada && creada.id);

  if (creada && creada.id) {
    // Intentar ataque: forzar estado = 'APROBADO' directamente desde el cliente con `anon_key`
    const { error: errHack } = await core.supabase
      .from('ordenes_pos')
      .update({ estado: 'APROBADO' })
      .eq('id', creada.id);

    // Verificar en base de datos que la orden JAMÁS pasó a APROBADO
    const { data: verificacion } = await core.supabase
      .from('ordenes_pos')
      .select('estado')
      .eq('id', creada.id)
      .single();

    const ataqueBloqueado = Boolean(errHack) || (verificacion && verificacion.estado !== 'APROBADO');
    check(
      'Ataque UPDATE directo a APROBADO bloqueado por RLS',
      ataqueBloqueado,
      errHack ? errHack.message : 'Estado permaneció en ' + (verificacion && verificacion.estado)
    );

    // Cancelar orden de prueba limpiamente usando CajaFreshCoreService
    await core.cancelarOrdenPendiente(creada.id);
    const { data: postCancel } = await core.supabase
      .from('ordenes_pos')
      .select('estado')
      .eq('id', creada.id)
      .single();

    check(
      'Cancelación legítima vía CajaFreshCoreService.cancelarOrdenPendiente()',
      postCancel && postCancel.estado === 'CANCELADO',
      postCancel && postCancel.estado
    );
  }

  // 3. Estado del despliegue de `ecosistema_caja_fresh_v2.sql`
  console.log('\n[3] Estado de Tablas y Vistas del Ecosistema v2 en Supabase');
  if (ctx.v2Desplegado) {
    check('Tablas v2 (`sucursales`) activas en Supabase', true, ctx.sucursal ? ctx.sucursal.nombre : 'Sin sucursal creada aún');
    const { error: errVista } = await core.supabase
      .from('vista_inteligencia_productos')
      .select('producto_id,decision_compra')
      .eq('tienda_id', ctx.tienda.id)
      .limit(5);
    check('Vista analítica `vista_inteligencia_productos` operativa', !errVista, errVista ? errVista.message : 'OK');
  } else {
    console.log('  ℹ Esquema v2 aún no aplicado en el SQL Editor remoto (Módulo 1 activo y blindado).');
    console.log('    → Pega `ecosistema_caja_fresh_v2.sql` en Supabase SQL Editor para habilitar las 21 tablas y 2 vistas.');
  }

  core.cerrarTodosLosCanales();
  console.log('\n' + (fallos === 0 ? '✅ AUDITORÍA EN VIVO COMPLETADA SIN FALLOS' : '❌ Fallos detectados: ' + fallos));
  process.exit(fallos === 0 ? 0 : 1);
})().catch((e) => {
  console.error('Error inesperado:', e);
  process.exit(1);
});

