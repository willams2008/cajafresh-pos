/**
 * ============================================================================
 * PUENTE UI POS — ECOSISTEMA HIPERLOCAL "CAJA FRESH POS" v2.0
 * Archivo: src/modules/ecosistema-pos-ui.js
 *
 * Conecta `CajaFreshCoreService` directamente con la interfaz del POS:
 *  1. Inicializa `window.CajaFreshCore` contra Supabase y resuelve tienda/sucursal.
 *  2. Activa el **Cierre de Caja Ciego (Anti-Robo Hormiga)** en `#cierre-modal`
 *     ocultando montos esperados y diferencias al rol Cajero, permitiendo desbloqueo
 *     con PIN de Admin (`pgcrypto`) y enviando el arqueo ciego a la App Jefe.
 *  3. Monta el **Centro Ecosistema v2** (Preparación Skip-the-Line `CF-XXXX`,
 *     Almacén/Despachadores y Motor "¿Seguir pidiendo o no?").
 * ============================================================================
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.CajaFreshEcosistemaUI) return;

  const DEFAULT_SUPABASE_URL = 'https://effgvevvnfzcuvtulyvs.supabase.co';
  const DEFAULT_SUPABASE_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVmZmd2ZXZ2bmZ6Y3V2dHVseXZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY5NTg0MzgsImV4cCI6MjA5MjUzNDQzOH0.0WzyJcGCuGYfJAIE9g1Gxcm5G4thooHxDV0a4D5jMVk';

  function obtenerSlugTiendaActual() {
    try {
      if (window.FRESH_TENANT && window.FRESH_TENANT.storeId) {
        return String(window.FRESH_TENANT.storeId).toLowerCase().trim();
      }
      const raw = localStorage.getItem('freshpos_settings');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.storeId) return String(parsed.storeId).toLowerCase().trim();
      }
    } catch (e) {}
    return 'store_mviwwhbe';
  }

  function esRolCajero() {
    const u = window.currentUser;
    if (!u) return false;
    const r = String(u.role || u.rol || '').toLowerCase();
    return r === 'cashier' || r === 'cajero';
  }

  const state = {
    core: null,
    tienda: null,
    sucursal: null,
    v2Activo: false,
    modoCiegoDesbloqueadoPorAdmin: false,
    colaPreparacion: [],
    tabActiva: 'preparacion',
    stopRealtimePreparacion: null
  };

  // ─── 1. Inicializar Servicio Core ──────────────────────────────────────────

  async function inicializarCore() {
    if (!window.CajaFreshCoreService) return;

    const slug = obtenerSlugTiendaActual();
    state.core = new window.CajaFreshCoreService({
      supabaseUrl: (window.Vigilante && window.Vigilante.config && window.Vigilante.config.url) || DEFAULT_SUPABASE_URL,
      supabaseAnonKey: (window.Vigilante && window.Vigilante.config && window.Vigilante.config.key) || DEFAULT_SUPABASE_KEY,
      tiendaSlug: slug
    });
    window.CajaFreshCore = state.core;

    try {
      const ctx = await state.core.resolverContextoTienda(slug);
      if (ctx && ctx.tienda) {
        state.tienda = ctx.tienda;
        state.sucursal = ctx.sucursal;
        state.v2Activo = Boolean(ctx.v2Desplegado && ctx.sucursal);
        actualizarIndicadorFab();

        if (state.v2Activo && state.sucursal) {
          cargarColaPreparacionInicial();
          suscribirColaPreparacionRealtime();
        }
      }
    } catch (e) {
      /* Degradación elegante si no hay red o migración v2 pendiente */
    }
  }

  // ─── 2. Cierre de Caja "Ciego" (Anti-Robo Hormiga) en `#cierre-modal` ──────

  const SELECTORES_ESPERADOS_CIERRE = [
    '#cierre-total-general',
    '#cierre-total-general-ves',
    '#cierre-usd-amount',
    '#cierre-ves-amount',
    '#cierre-card-amount',
    '#cierre-pm-amount',
    '#cierre-transfer-amount',
    '#cierre-eur-amount'
  ];

  function aplicarMascaraCierreCiego() {
    const modal = document.getElementById('cierre-modal');
    if (!modal || modal.classList.contains('hidden')) return;

    const debeOcultar = esRolCajero() && !state.modoCiegoDesbloqueadoPorAdmin;
    let banner = document.getElementById('cf-blind-cashup-banner');

    if (!banner) {
      const host = modal.querySelector('.lg\\:col-span-7');
      if (host) {
        banner = document.createElement('div');
        banner.id = 'cf-blind-cashup-banner';
        banner.className =
          'rounded-2xl p-3.5 border border-amber-500/40 bg-amber-950/30 text-amber-200 flex items-center justify-between gap-3 text-xs';
        banner.innerHTML =
          '<div class="flex items-center gap-2.5">' +
          '<i class="fas fa-eye-slash text-amber-400 text-base"></i>' +
          '<div>' +
          '<div class="font-black uppercase tracking-wider text-[11px] text-amber-300">Modo Cierre Ciego Activo (Anti-Robo Hormiga)</div>' +
          '<div class="text-[11px] text-slate-300">Declara el efectivo y lote de punto contados físicamente. El cuadre real se envía directo a la App Jefe.</div>' +
          '</div>' +
          '</div>' +
          '<button type="button" id="cf-btn-unlock-blind" class="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-bold text-[11px] whitespace-nowrap cursor-pointer">PIN Admin</button>';
        host.insertBefore(banner, host.firstChild);
        banner.querySelector('#cf-btn-unlock-blind').addEventListener('click', solicitarDesbloqueoPinCierre);
      }
    }

    if (banner) {
      banner.style.display = debeOcultar ? 'flex' : 'none';
    }

    SELECTORES_ESPERADOS_CIERRE.forEach((sel) => {
      const el = document.querySelector(sel);
      if (!el) return;
      if (debeOcultar) {
        el.style.filter = 'blur(9px)';
        el.style.userSelect = 'none';
        el.setAttribute('title', 'Oculto en Cierre Ciego');
      } else {
        el.style.filter = '';
        el.style.userSelect = '';
        el.removeAttribute('title');
      }
    });

    const diffBox = document.getElementById('cierre-diff-container');
    if (diffBox && debeOcultar) {
      diffBox.classList.add('hidden');
    }
  }

  async function solicitarDesbloqueoPinCierre() {
    const pin = window.prompt('Ingresa el PIN de seguridad de ADMIN o JEFE para visualizar montos esperados:');
    if (!pin) return;

    const adminUuid = localStorage.getItem('cf_v2_admin_uuid');
    if (state.core && state.v2Activo && adminUuid) {
      try {
        const res = await state.core.validarPinAdmin({
          usuarioId: adminUuid,
          pinPlano: pin,
          accion: 'DESBLOQUEAR_VISTA_CIERRE_CIEGO',
          entidad: 'cierres_caja',
          sucursalId: state.sucursal ? state.sucursal.id : null
        });
        if (res && res.autorizado) {
          state.modoCiegoDesbloqueadoPorAdmin = true;
          aplicarMascaraCierreCiego();
          return;
        }
        window.alert('PIN rechazado por auditoría de seguridad.');
        return;
      } catch (e) {
        window.alert('Error verificando PIN en nube: ' + e.message);
        return;
      }
    }

    // Fallback contra usuarios locales con rol admin si aún no se configuró UUID v2
    if (window.db && typeof window.db.getUsers === 'function') {
      try {
        const users = await window.db.getUsers();
        const match = (users || []).find(
          (u) => (u.role === 'admin' || u.role === 'jefe') && String(u.pin || u.password || '') === String(pin).trim()
        );
        if (match) {
          state.modoCiegoDesbloqueadoPorAdmin = true;
          aplicarMascaraCierreCiego();
          return;
        }
      } catch (e) {}
    }
    window.alert('PIN administrativo inválido.');
  }

  function interceptarCierreCajaFinal() {
    const modal = document.getElementById('cierre-modal');
    if (modal && typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => {
        if (modal.classList.contains('hidden')) {
          state.modoCiegoDesbloqueadoPorAdmin = false;
        } else {
          setTimeout(aplicarMascaraCierreCiego, 60);
        }
      }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    }

    // Envolver `calcularCuadre` para mantener oculto `#cierre-diff-container` en modo ciego
    if (typeof window.calcularCuadre === 'function' && !window.calcularCuadre._cfWrapped) {
      const origCuadre = window.calcularCuadre;
      const wrappedCuadre = function () {
        const r = origCuadre.apply(this, arguments);
        aplicarMascaraCierreCiego();
        return r;
      };
      wrappedCuadre._cfWrapped = true;
      window.calcularCuadre = wrappedCuadre;
    }

    // Envolver `confirmFinalCierre` para sincronizar también `ejecutarCierreCajaCiego` en Supabase
    if (typeof window.confirmFinalCierre === 'function' && !window.confirmFinalCierre._cfWrapped) {
      const origConfirm = window.confirmFinalCierre;
      const wrappedConfirm = async function () {
        const usdTxt = (document.getElementById('cierre-usd-total-counted') || {}).textContent || '0';
        const vesTxt = (document.getElementById('cierre-ves-total-counted') || {}).textContent || '0';
        const cardVal = (document.getElementById('cierre-count-card') || {}).value || '0';

        const declaradoUsd = parseFloat(usdTxt.replace(/[^0-9.-]/g, '')) || 0;
        const declaradoBs = parseFloat(vesTxt.replace(/[^0-9.-]/g, '')) || 0;
        const declaradoPuntoBs = parseFloat(cardVal) || 0;

        const cajeroUuid =
          (window.currentUser && window.currentUser.supabase_uuid) || localStorage.getItem('cf_v2_cajero_uuid');

        if (state.core && state.v2Activo && state.tienda && state.sucursal && cajeroUuid) {
          try {
            await state.core.ejecutarCierreCajaCiego({
              tiendaId: state.tienda.id,
              sucursalId: state.sucursal.id,
              cajeroId: cajeroUuid,
              declaradoEfectivoUsd: declaradoUsd,
              declaradoEfectivoBs: declaradoBs,
              declaradoPuntoBs: declaradoPuntoBs
            });
          } catch (err) {
            console.warn('[CajaFreshCore] Cierre ciego local continúa; nube reportó:', err.message);
          }
        }

        return origConfirm.apply(this, arguments);
      };
      wrappedConfirm._cfWrapped = true;
      window.confirmFinalCierre = wrappedConfirm;
    }
  }

  // ─── 3. Pantalla Preparación Skip-the-Line & Hub Almacén / Finanzas ────────

  async function cargarColaPreparacionInicial() {
    if (!state.core || !state.tienda || !state.sucursal) return;
    try {
      const { data } = await state.core.supabase
        .from('cola_preparacion_tienda')
        .select('*')
        .eq('tienda_id', state.tienda.id)
        .eq('sucursal_id', state.sucursal.id)
        .order('created_at', { ascending: false })
        .limit(20);
      if (Array.isArray(data)) {
        state.colaPreparacion = data.filter((p) => p.estado !== 'ENTREGADO');
        actualizarIndicadorFab();
        renderizarContenidoModal();
      }
    } catch (e) {}
  }

  function suscribirColaPreparacionRealtime() {
    if (!state.core || !state.tienda || !state.sucursal) return;
    if (state.stopRealtimePreparacion) state.stopRealtimePreparacion();

    state.stopRealtimePreparacion = state.core.escucharPantallaPreparacionTienda({
      tiendaId: state.tienda.id,
      sucursalId: state.sucursal.id,
      onNuevoPedidoPreparacion: (nuevo) => {
        state.colaPreparacion.unshift(nuevo);
        actualizarIndicadorFab();
        renderizarContenidoModal();
      },
      onActualizacionPedido: (act) => {
        const idx = state.colaPreparacion.findIndex((x) => x.id === act.id);
        if (act.estado === 'ENTREGADO') {
          if (idx >= 0) state.colaPreparacion.splice(idx, 1);
        } else if (idx >= 0) {
          state.colaPreparacion[idx] = act;
        }
        actualizarIndicadorFab();
        renderizarContenidoModal();
      }
    });
  }

  function montarHubEcosistema() {
    if (document.getElementById('cf-ecosistema-fab')) return;

    const fab = document.createElement('button');
    fab.id = 'cf-ecosistema-fab';
    fab.type = 'button';
    fab.title = 'Ecosistema Hiperlocal v2: Retiro Sin Cola, Almacén e Inteligencia';
    fab.style.cssText =
      'position:fixed;bottom:16px;left:16px;z-index:80;display:flex;align-items:center;gap:8px;padding:9px 14px;border-radius:999px;background:#0f172a;color:#f8fafc;border:1px solid #334155;font-size:12px;font-weight:800;cursor:pointer;box-shadow:0 10px 25px rgba(0,0,0,.35);';
    fab.innerHTML =
      '<span id="cf-eco-dot" style="width:8px;height:8px;border-radius:50%;background:#64748b;display:inline-block"></span>' +
      '<span>Ecosistema v2</span>' +
      '<span id="cf-eco-badge" style="display:none;background:#10b981;color:#022c22;padding:1px 7px;border-radius:999px;font-size:10px;font-weight:900">0</span>';
    fab.addEventListener('click', abrirModalEcosistema);
    document.body.appendChild(fab);

    const modal = document.createElement('div');
    modal.id = 'cf-ecosistema-modal';
    modal.style.cssText =
      'position:fixed;inset:0;z-index:990;background:rgba(2,6,23,.82);backdrop-filter:blur(6px);display:none;align-items:center;justify-content:center;padding:16px;';
    modal.innerHTML =
      '<div style="background:#0f172a;border:1px solid #1e293b;border-radius:20px;width:100%;max-width:780px;max-height:86vh;display:flex;flex-direction:column;color:#f1f5f9;overflow:hidden;box-shadow:0 25px 50px rgba(0,0,0,.55)">' +
      '<div style="padding:16px 20px;border-bottom:1px solid #1e293b;display:flex;align-items:center;justify-content:space-between">' +
      '<div>' +
      '<div style="font-size:15px;font-weight:900">Núcleo Hiperlocal Caja Fresh v2</div>' +
      '<div id="cf-eco-subtitle" style="font-size:11px;color:#94a3b8">Conectando con Supabase…</div>' +
      '</div>' +
      '<button type="button" id="cf-eco-close" style="width:32px;height:32px;border-radius:10px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;cursor:pointer;font-weight:900">✕</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px;padding:10px 20px;background:#090d16;border-bottom:1px solid #1e293b">' +
      '<button type="button" data-cftab="preparacion" class="cf-tab-btn" style="padding:7px 12px;border-radius:10px;font-size:11px;font-weight:800;border:1px solid #3b82f6;background:#1d4ed8;color:#fff;cursor:pointer">⚡ Skip-the-Line / Delivery</button>' +
      '<button type="button" data-cftab="almacen" class="cf-tab-btn" style="padding:7px 12px;border-radius:10px;font-size:11px;font-weight:800;border:1px solid #334155;background:#1e293b;color:#cbd5e1;cursor:pointer">📦 Almacén & Despachadores</button>' +
      '<button type="button" data-cftab="inteligencia" class="cf-tab-btn" style="padding:7px 12px;border-radius:10px;font-size:11px;font-weight:800;border:1px solid #334155;background:#1e293b;color:#cbd5e1;cursor:pointer">🧠 ¿Seguir pidiendo o no?</button>' +
      '</div>' +
      '<div id="cf-eco-body" style="padding:18px 20px;overflow-y:auto;flex:1;font-size:12px"></div>' +
      '</div>';
    document.body.appendChild(modal);

    modal.querySelector('#cf-eco-close').addEventListener('click', () => {
      modal.style.display = 'none';
    });
    modal.querySelectorAll('.cf-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tabActiva = btn.getAttribute('data-cftab');
        modal.querySelectorAll('.cf-tab-btn').forEach((b) => {
          const active = b.getAttribute('data-cftab') === state.tabActiva;
          b.style.background = active ? '#1d4ed8' : '#1e293b';
          b.style.borderColor = active ? '#3b82f6' : '#334155';
          b.style.color = active ? '#fff' : '#cbd5e1';
        });
        renderizarContenidoModal();
      });
    });

    actualizarIndicadorFab();
  }

  function actualizarIndicadorFab() {
    const dot = document.getElementById('cf-eco-dot');
    const badge = document.getElementById('cf-eco-badge');
    const sub = document.getElementById('cf-eco-subtitle');
    if (dot) {
      dot.style.background = state.v2Activo ? '#10b981' : state.tienda ? '#f59e0b' : '#64748b';
    }
    if (badge) {
      const n = state.colaPreparacion.length;
      badge.style.display = n > 0 ? 'inline-block' : 'none';
      badge.textContent = String(n);
    }
    if (sub) {
      if (state.v2Activo && state.tienda && state.sucursal) {
        sub.textContent =
          'Tienda: ' + state.tienda.nombre + ' · Sucursal: ' + state.sucursal.nombre + ' · Realtime Activo';
      } else if (state.tienda) {
        sub.textContent =
          'Tienda conectada (' + state.tienda.slug + ') · Ejecuta ecosistema_caja_fresh_v2.sql en Supabase para activar tablas v2.';
      } else {
        sub.textContent = 'Modo local activo · Configura storeId en Ajustes para conectar a Supabase.';
      }
    }
  }

  function abrirModalEcosistema() {
    const modal = document.getElementById('cf-ecosistema-modal');
    if (!modal) return;
    modal.style.display = 'flex';
    renderizarContenidoModal();
  }

  function renderizarContenidoModal() {
    const body = document.getElementById('cf-eco-body');
    if (!body) return;

    if (!state.v2Activo) {
      body.innerHTML =
        '<div style="padding:18px;border-radius:14px;background:#1e293b;border:1px solid #334155;line-height:1.6">' +
        '<div style="font-weight:900;color:#fbbf24;margin-bottom:6px">⚠️ Esquema v2 pendiente por aplicar en Supabase</div>' +
        '<p style="color:#cbd5e1">El Módulo 1 (Vigilante de Pago Móvil) está operativo, pero las tablas de Sucursales, Almacén, Cierre Ciego y Vistas de Finanzas aún no existen en la base remota.</p>' +
        '<p style="color:#94a3b8;margin-top:8px">Copia y ejecuta <code>ecosistema_caja_fresh_v2.sql</code> en el SQL Editor de Supabase y recarga el POS para activar todas las vistas en tiempo real.</p>' +
        '</div>';
      return;
    }

    if (state.tabActiva === 'preparacion') {
      if (state.colaPreparacion.length === 0) {
        body.innerHTML =
          '<div style="text-align:center;padding:36px;color:#64748b">Sin pedidos pendientes de Retiro Rápido (CF-XXXX) ni Delivery en este momento.</div>';
        return;
      }
      body.innerHTML = state.colaPreparacion
        .map(
          (p) =>
            '<div style="padding:14px;border-radius:14px;background:#1e293b;border:1px solid #334155;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;gap:12px">' +
            '<div>' +
            '<span style="font-family:monospace;font-size:15px;font-weight:900;color:#34d399;margin-right:8px">' +
            (p.codigo_retiro || 'CF-0000') +
            '</span>' +
            '<span style="font-size:10px;padding:2px 8px;border-radius:999px;background:#0f172a;color:#93c5fd;font-weight:800">' +
            p.canal +
            ' · ' +
            p.estado +
            '</span>' +
            '<div style="color:#cbd5e1;margin-top:6px">' +
            (Array.isArray(p.items_resumen)
              ? p.items_resumen.map((i) => i.cantidad + 'x ' + i.nombre).join(', ')
              : '') +
            '</div>' +
            (p.direccion_delivery
              ? '<div style="color:#94a3b8;font-size:11px;margin-top:3px">📍 ' + p.direccion_delivery + '</div>'
              : '') +
            '</div>' +
            '<div style="display:flex;gap:6px">' +
            '<button type="button" data-ord="' +
            p.orden_id +
            '" data-est="LISTO_RETIRO" class="cf-prep-act" style="padding:6px 10px;border-radius:8px;background:#2563eb;color:#fff;border:none;font-size:11px;font-weight:800;cursor:pointer">Listo</button>' +
            '<button type="button" data-ord="' +
            p.orden_id +
            '" data-est="ENTREGADO" class="cf-prep-act" style="padding:6px 10px;border-radius:8px;background:#059669;color:#fff;border:none;font-size:11px;font-weight:800;cursor:pointer">Entregado</button>' +
            '</div>' +
            '</div>'
        )
        .join('');

      body.querySelectorAll('.cf-prep-act').forEach((b) => {
        b.addEventListener('click', async () => {
          const opId = localStorage.getItem('cf_v2_cajero_uuid') || localStorage.getItem('cf_v2_admin_uuid');
          if (!opId) {
            window.alert('Configura tu UUID de operador en usuarios_pos (cf_v2_cajero_uuid).');
            return;
          }
          await state.core.actualizarEstadoPreparacionPedido({
            operadorId: opId,
            tiendaId: state.tienda.id,
            ordenId: b.getAttribute('data-ord'),
            nuevoEstado: b.getAttribute('data-est')
          });
          cargarColaPreparacionInicial();
        });
      });
      return;
    }

    if (state.tabActiva === 'almacen') {
      body.innerHTML =
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">' +
        '<div style="padding:14px;border-radius:14px;background:#1e293b;border:1px solid #334155">' +
        '<div style="font-weight:900;margin-bottom:8px;color:#93c5fd">Registrar Despachador</div>' +
        '<input id="cf-desp-emp" placeholder="Empresa proveedora" style="width:100%;margin-bottom:6px;padding:8px;border-radius:8px;background:#0f172a;border:1px solid #334155;color:#fff"/>' +
        '<input id="cf-desp-tel" placeholder="Teléfono contacto" style="width:100%;margin-bottom:6px;padding:8px;border-radius:8px;background:#0f172a;border:1px solid #334155;color:#fff"/>' +
        '<input id="cf-desp-marcas" placeholder="Marcas (separadas por coma)" style="width:100%;margin-bottom:8px;padding:8px;border-radius:8px;background:#0f172a;border:1px solid #334155;color:#fff"/>' +
        '<button type="button" id="cf-btn-save-desp" style="width:100%;padding:8px;border-radius:8px;background:#2563eb;color:#fff;font-weight:800;border:none;cursor:pointer">Guardar Proveedor</button>' +
        '</div>' +
        '<div style="padding:14px;border-radius:14px;background:#1e293b;border:1px solid #334155">' +
        '<div style="font-weight:900;margin-bottom:8px;color:#34d399">Salida a Sucursal (Requiere PIN Admin)</div>' +
        '<input id="cf-sal-alm" placeholder="UUID Almacén origen" style="width:100%;margin-bottom:6px;padding:8px;border-radius:8px;background:#0f172a;border:1px solid #334155;color:#fff"/>' +
        '<input id="cf-sal-prod" placeholder="UUID Producto" style="width:100%;margin-bottom:6px;padding:8px;border-radius:8px;background:#0f172a;border:1px solid #334155;color:#fff"/>' +
        '<input id="cf-sal-cant" type="number" step="0.01" placeholder="Cantidad a transferir" style="width:100%;margin-bottom:6px;padding:8px;border-radius:8px;background:#0f172a;border:1px solid #334155;color:#fff"/>' +
        '<input id="cf-sal-pin" type="password" placeholder="PIN Seguridad Admin" style="width:100%;margin-bottom:8px;padding:8px;border-radius:8px;background:#0f172a;border:1px solid #f59e0b;color:#fff"/>' +
        '<button type="button" id="cf-btn-sal-suc" style="width:100%;padding:8px;border-radius:8px;background:#059669;color:#fff;font-weight:800;border:none;cursor:pointer">Autorizar con PIN y Transferir</button>' +
        '</div>' +
        '</div>';

      body.querySelector('#cf-btn-save-desp').addEventListener('click', async () => {
        const opId = localStorage.getItem('cf_v2_almacen_uuid') || localStorage.getItem('cf_v2_admin_uuid');
        if (!opId) return window.alert('Configura cf_v2_admin_uuid o cf_v2_almacen_uuid.');
        const res = await state.core.registrarDespachador({
          operadorId: opId,
          tiendaId: state.tienda.id,
          empresa: document.getElementById('cf-desp-emp').value,
          telefono: document.getElementById('cf-desp-tel').value,
          marcas: document
            .getElementById('cf-desp-marcas')
            .value.split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        });
        window.alert(res && res.success ? 'Despachador registrado: ' + res.despachador_id : JSON.stringify(res));
      });

      body.querySelector('#cf-btn-sal-suc').addEventListener('click', async () => {
        const adminId = localStorage.getItem('cf_v2_admin_uuid');
        if (!adminId) return window.alert('Configura cf_v2_admin_uuid del Administrador.');
        const res = await state.core.autorizarSalidaAlmacenASucursal({
          usuarioAlmacenId: localStorage.getItem('cf_v2_almacen_uuid') || adminId,
          adminId: adminId,
          pinAdmin: document.getElementById('cf-sal-pin').value,
          tiendaId: state.tienda.id,
          almacenId: document.getElementById('cf-sal-alm').value.trim(),
          sucursalDestinoId: state.sucursal.id,
          productoId: document.getElementById('cf-sal-prod').value.trim(),
          cantidad: Number(document.getElementById('cf-sal-cant').value)
        });
        window.alert(res && res.success ? 'Transferencia autorizada y aplicada en Kardex.' : JSON.stringify(res));
      });
      return;
    }

    if (state.tabActiva === 'inteligencia') {
      body.innerHTML =
        '<div style="display:flex;gap:8px;margin-bottom:14px">' +
        '<input id="cf-fin-pin" type="password" placeholder="Ingresa PIN de JEFE o ADMIN para consultar Finanzas" style="flex:1;padding:9px 12px;border-radius:10px;background:#1e293b;border:1px solid #334155;color:#fff"/>' +
        '<button type="button" id="cf-btn-load-fin" style="padding:9px 16px;border-radius:10px;background:#2563eb;color:#fff;font-weight:800;border:none;cursor:pointer">Consultar Algoritmo</button>' +
        '</div>' +
        '<div id="cf-fin-results" style="color:#94a3b8">Protegido con validación criptográfica pgcrypto + auditoría.</div>';

      body.querySelector('#cf-btn-load-fin').addEventListener('click', async () => {
        const out = document.getElementById('cf-fin-results');
        const userId = localStorage.getItem('cf_v2_jefe_uuid') || localStorage.getItem('cf_v2_admin_uuid');
        if (!userId) {
          out.innerHTML = '<span style="color:#f87171">Configura cf_v2_jefe_uuid o cf_v2_admin_uuid primero.</span>';
          return;
        }
        out.textContent = 'Ejecutando vista_inteligencia_productos…';
        try {
          const data = await state.core.consultarTableroFinanzasJefe({
            usuarioId: userId,
            pinPlano: document.getElementById('cf-fin-pin').value,
            tiendaId: state.tienda.id
          });
          if (!data || !data.success) {
            out.innerHTML = '<span style="color:#f87171">Acceso denegado: ' + ((data && data.error) || 'PIN inválido') + '</span>';
            return;
          }
          const prods = data.inteligencia_productos || [];
          if (prods.length === 0) {
            out.textContent = 'Sin productos analizados todavía.';
            return;
          }
          out.innerHTML = prods
            .map((item) => {
              const color =
                item.decision_compra === 'SEGUIR_PIDIENDO_ESTRELLA'
                  ? '#34d399'
                  : item.decision_compra === 'REVISAR_MARGEN_O_PROVEEDOR'
                  ? '#fbbf24'
                  : '#f87171';
              return (
                '<div style="padding:10px 12px;border-radius:10px;background:#1e293b;border:1px solid #334155;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center">' +
                '<div>' +
                '<div style="font-weight:800;color:#f8fafc">' +
                item.producto_nombre +
                ' <span style="color:#64748b;font-size:11px">(' +
                item.despachador_empresa +
                ')</span></div>' +
                '<div style="font-size:11px;color:#94a3b8">Vendidos 30d: ' +
                item.unidades_vendidas_30d +
                ' · Utilidad 30d: $' +
                Number(item.utilidad_neta_30d_usd || 0).toFixed(2) +
                ' · Rotación/día: ' +
                item.velocidad_rotacion_diaria +
                '</div>' +
                '</div>' +
                '<span style="font-size:10px;font-weight:900;padding:4px 8px;border-radius:8px;background:#0f172a;color:' +
                color +
                '">' +
                item.decision_compra +
                '</span>' +
                '</div>'
              );
            })
            .join('');
        } catch (err) {
          out.innerHTML = '<span style="color:#f87171">' + err.message + '</span>';
        }
      });
    }
  }

  function iniciar() {
    montarHubEcosistema();
    interceptarCierreCajaFinal();
    inicializarCore();
  }

  window.CajaFreshEcosistemaUI = {
    state,
    inicializarCore,
    aplicarMascaraCierreCiego,
    abrirModalEcosistema
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciar);
  } else {
    iniciar();
  }
})();

