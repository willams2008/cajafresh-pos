/**
 * ============================================================================
 * EXTENSIÓN APP JEFE (`/boss`) — MOTOR "¿SEGUIR PIDIENDO O NO?" & CIERRES CIEGOS
 * Archivo: boss/ecosistema-boss.js
 * ============================================================================
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.CajaFreshCoreService) return;

  const SUPABASE_URL = 'https://effgvevvnfzcuvtulyvs.supabase.co';
  const SUPABASE_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVmZmd2ZXZ2bmZ6Y3V2dHVseXZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY5NTg0MzgsImV4cCI6MjA5MjUzNDQzOH0.0WzyJcGCuGYfJAIE9g1Gxcm5G4thooHxDV0a4D5jMVk';

  const core = new window.CajaFreshCoreService({
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: SUPABASE_KEY,
    tiendaSlug: (typeof localStorage !== 'undefined' && (localStorage.getItem('cf_tienda_id') || localStorage.getItem('pos_business_id'))) || 'store_mviwwhbe'
  });
  window.CajaFreshBossCore = core;

  function inyectarVistaInteligenciaJefe() {
    const appEl = document.getElementById('app');
    const navEl = document.querySelector('.bottom-nav');
    if (!appEl || !navEl || document.getElementById('view-inteligencia')) return;

    const view = document.createElement('div');
    view.id = 'view-inteligencia';
    view.className = 'view';
    view.innerHTML =
      '<div class="section">' +
      '<div class="section-hdr"><i class="fas fa-brain"></i><h3>¿Seguir pidiendo o no? (30d)</h3></div>' +
      '<div id="boss-intel-list"><div class="empty"><i class="fas fa-chart-line"></i>Sincronizando algoritmo con Supabase…</div></div>' +
      '</div>' +
      '<div class="section">' +
      '<div class="section-hdr"><i class="fas fa-user-shield"></i><h3>Cierres Ciegos en Vivo</h3></div>' +
      '<div id="boss-blind-cashups"><div class="empty">Esperando cortes de caja ciegos…</div></div>' +
      '</div>';
    appEl.insertBefore(view, navEl);

    const tab = document.createElement('div');
    tab.className = 'nav-tab';
    tab.setAttribute('data-view', 'inteligencia');
    tab.innerHTML = '<i class="fas fa-brain"></i><span>IA Compras</span>';
    tab.addEventListener('click', () => {
      document.querySelectorAll('.nav-tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
      tab.classList.add('active');
      view.classList.add('active');
      cargarDatosInteligencia();
    });
    navEl.appendChild(tab);
  }

  async function cargarDatosInteligencia() {
    const intelEl = document.getElementById('boss-intel-list');
    if (!intelEl) return;

    try {
      const slug = (typeof localStorage !== 'undefined' && (localStorage.getItem('cf_tienda_id') || localStorage.getItem('pos_business_id'))) || 'store_mviwwhbe';
      const ctx = await core.resolverContextoTienda(slug);
      if (!ctx || !ctx.tienda || !ctx.v2Desplegado) {
        intelEl.innerHTML =
          '<div class="empty">Ejecuta ecosistema_caja_fresh_v2.sql en Supabase para activar la vista analítica.</div>';
        return;
      }

      core.escucharCierresCajaJefeRealtime({
        tiendaId: ctx.tienda.id,
        onNuevoCierre: (cierre) => {
          const box = document.getElementById('boss-blind-cashups');
          if (!box) return;
          const badgeColor =
            cierre.estado_arqueo === 'FALTANTE'
              ? '#ef4444'
              : cierre.estado_arqueo === 'SOBRANTE'
              ? '#fbbf24'
              : '#34d399';
          box.innerHTML =
            '<div class="sale-row">' +
            '<div class="sale-info">' +
            '<div class="sale-ticket">Arqueo: <span style="color:' +
            badgeColor +
            '">' +
            cierre.estado_arqueo +
            '</span></div>' +
            '<div class="sale-meta">Declarado USD: $' +
            Number(cierre.declarado_efectivo_usd || 0).toFixed(2) +
            ' · Esperado: $' +
            Number(cierre.esperado_efectivo_usd || 0).toFixed(2) +
            '</div>' +
            '</div>' +
            '<div class="sale-amount" style="color:' +
            badgeColor +
            '">Dif: $' +
            Number(cierre.descuadre_usd || 0).toFixed(2) +
            '</div>' +
            '</div>';
        }
      });

      const items = await core.consultarDecisionCompraProductos({ tiendaId: ctx.tienda.id });
      if (!items || items.length === 0) {
        intelEl.innerHTML = '<div class="empty">Sin movimientos de productos en los últimos 30 días.</div>';
        return;
      }

      intelEl.innerHTML = items
        .map((p) => {
          const tagClass =
            p.decision_compra === 'SEGUIR_PIDIENDO_ESTRELLA'
              ? 'm-cash-usd'
              : p.decision_compra === 'REVISAR_MARGEN_O_PROVEEDOR'
              ? 'm-credit'
              : 'm-pm';
          return (
            '<div class="sale-row">' +
            '<div class="sale-info">' +
            '<div class="sale-ticket">' +
            p.producto_nombre +
            '</div>' +
            '<div class="sale-meta">' +
            p.despachador_empresa +
            ' · 30d: ' +
            p.unidades_vendidas_30d +
            ' uds · Utilidad: $' +
            Number(p.utilidad_neta_30d_usd || 0).toFixed(2) +
            '</div>' +
            '</div>' +
            '<div class="sale-amount"><span class="method-tag ' +
            tagClass +
            '">' +
            p.decision_compra.replace(/_/g, ' ') +
            '</span></div>' +
            '</div>'
          );
        })
        .join('');
    } catch (e) {
      intelEl.innerHTML = '<div class="empty">Modo local activo (' + e.message + ')</div>';
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inyectarVistaInteligenciaJefe);
  } else {
    inyectarVistaInteligenciaJefe();
  }
})();

