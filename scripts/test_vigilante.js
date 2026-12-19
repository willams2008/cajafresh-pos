/**
 * Prueba de integración del Vigilante contra Supabase REAL.
 *
 * Carga src/modules/vigilante-pago.js con un "window" simulado y recorre los
 * dos caminos de conciliación que usa el POS y la app móvil:
 *   1. Orden primero → llega el pago → se aprueba sola (CONCILIADO_AUTOMATICO).
 *   2. Pago primero  → luego llega el pedido con 4 dígitos → se reclama.
 *
 * Uso:   VIGILANTE_SECRET_KEY=<clave> node scripts/test_vigilante.js [slug_tienda]
 * La clave no se guarda en el repositorio: se pasa por variable de entorno.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SECRET = process.env.VIGILANTE_SECRET_KEY;
const SLUG = process.argv[2] || 'tienda_prueba';
if (!SECRET) {
    console.error('Falta VIGILANTE_SECRET_KEY en el entorno.');
    process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Entorno de navegador mínimo ──────────────────────────────────────────────
const store = { freshpos_settings: JSON.stringify({ storeId: SLUG }) };
const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, fetch,
    URL, Event: class {},
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    document: {
        readyState: 'complete',
        getElementById: () => null,
        querySelector: () => null,
        addEventListener() {},
        head: { appendChild() {} },
        createElement: () => ({ setAttribute() {}, appendChild() {} })
    },
    navigator: { onLine: true },
    MutationObserver: undefined
};
sandbox.window = sandbox;
sandbox.addEventListener = () => {};
vm.createContext(sandbox);
vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'vigilante-pago.js'), 'utf8'),
    sandbox
);
const V = sandbox.Vigilante;
if (!V) { console.error('El módulo no expuso window.Vigilante'); process.exit(1); }

// El monto exacto se hace único por ejecución para no chocar con datos previos.
const base = 400 + Math.floor(Math.random() * 500);
const stamp = Date.now().toString().slice(-8);

async function rpcPago(monto, ref) {
    const res = await fetch(V.config.url + '/rest/v1/rpc/procesar_pago_movil', {
        method: 'POST',
        headers: { apikey: V.config.key, Authorization: 'Bearer ' + V.config.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            p_secret_key: SECRET, p_tienda_slug: SLUG, p_banco: 'TEST',
            p_monto_bs: monto, p_referencia_completa: ref, p_ultimos_4: ref.slice(-4),
            p_telefono_origen: null, p_fecha_correo: new Date().toISOString(), p_raw_payload: { test: true }
        })
    });
    return res.json();
}

function esperarAprobacion(order, ms) {
    return new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), ms);
        V.trackMobileOrder(order, () => { clearTimeout(t); resolve(true); });
    });
}

let fallos = 0;
function check(nombre, ok, extra) {
    console.log((ok ? '  ✔ ' : '  ✘ ') + nombre + (extra ? '  → ' + extra : ''));
    if (!ok) fallos++;
}

(async () => {
    console.log('═══ PRUEBA DE INTEGRACIÓN DEL VIGILANTE (Supabase real) ═══');
    V.config.mobilePollMs = 700;
    V.config.claimEveryMs = 1000;

    console.log('\n[0] Resolver tienda "' + SLUG + '"');
    const tiendaId = await V.resolveTiendaId();
    check('La tienda existe en Supabase', !!tiendaId, tiendaId);
    if (!tiendaId) process.exit(1);

    console.log('\n[1] Orden primero → llega el pago → aprobación automática');
    const m1 = base + 0.11;
    const o1 = { id: 'test_a_' + stamp, totalVES: m1, payment: { originRef: '' } };
    const aprobada1 = esperarAprobacion(o1, 15000);
    await sleep(1500); // deja que se cree la orden
    check('Se creó la orden en Supabase', !!o1.vigilanteOrderId, o1.vigilanteOrderId);
    const r1 = await rpcPago(m1, 'T1' + stamp);
    check('El pago se concilió con la orden', r1.status === 'CONCILIADO_AUTOMATICO', r1.status);
    check('El POS detectó la aprobación', await aprobada1);

    console.log('\n[2] Pago primero → pedido con 4 dígitos → reclamo');
    const m2 = base + 0.22;
    const ref2 = 'T2' + stamp;
    const r2 = await rpcPago(m2, ref2);
    check('El pago quedó disponible (sin orden abierta)', r2.status === 'DISPONIBLE_REQUIERE_REF', r2.status);
    const o2 = { id: 'test_b_' + stamp, totalVES: m2, payment: { originRef: ref2.slice(-4) } };
    check('El pedido móvil se aprobó reclamando los 4 dígitos', await esperarAprobacion(o2, 15000));

    console.log('\n[3] Liberar un pedido pendiente cancela su orden');
    const o3 = { id: 'test_c_' + stamp, totalVES: base + 0.33, payment: { originRef: '' }, paymentStatus: 'pending' };
    V.trackMobileOrder(o3, () => {});
    await sleep(1500);
    V.releaseMobileOrder(o3);
    await sleep(1200);
    const rows = await (await fetch(V.config.url + '/rest/v1/ordenes_pos?id=eq.' + o3.vigilanteOrderId + '&select=estado', {
        headers: { apikey: V.config.key, Authorization: 'Bearer ' + V.config.key }
    })).json();
    check('La orden quedó CANCELADO', rows[0] && rows[0].estado === 'CANCELADO', rows[0] && rows[0].estado);

    console.log('\n[4] Tienda inexistente se desactiva sin romper nada');
    store.freshpos_settings = JSON.stringify({ storeId: 'tienda_que_no_existe_' + stamp });
    const id404 = await V.resolveTiendaId();
    check('Devuelve null (el cobro manual sigue funcionando)', id404 === null);

    console.log('\n' + (fallos === 0 ? '✅ TODO OK' : '❌ ' + fallos + ' comprobación(es) fallaron'));
    process.exit(fallos === 0 ? 0 : 1);
})().catch((e) => { console.error('Error inesperado:', e); process.exit(1); });
