/**
 * ============================================================================
 * EXTENSIÓN APP CLIENTE (`/mobile`) — "ESQUIVAR LA COLA" (CF-XXXX) & RESERVA 5 MIN
 * Archivo: mobile/ecosistema-mobile.js (Diseño Editorial Bicolor)
 * ============================================================================
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.CajaFreshCoreService) return;

  const SUPABASE_URL = 'https://effgvevvnfzcuvtulyvs.supabase.co';
  const SUPABASE_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVmZmd2ZXZ2bmZ6Y3V2dHVseXZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY5NTg0MzgsImV4cCI6MjA5MjUzNDQzOH0.0WzyJcGCuGYfJAIE9g1Gxcm5G4thooHxDV0a4D5jMVk';

  function resolverTiendaSlugInicial() {
    try {
      const q = new URLSearchParams(window.location.search || '').get('store');
      const clean = q ? q.toLowerCase().trim().replace(/[^a-z0-9_]/g, '') : '';
      if (clean && clean !== 'mi_tienda') {
        try { if (typeof localStorage !== 'undefined') localStorage.setItem('cf_tienda_id', clean); } catch (_) {}
        return clean;
      }
    } catch (_) {}
    try {
      if (typeof localStorage !== 'undefined') {
        const stored = localStorage.getItem('cf_tienda_id') || localStorage.getItem('pos_business_id');
        if (stored && stored.trim()) return stored.toLowerCase().trim();
      }
    } catch (_) {}
    return 'store_mviwwhbe';
  }

  function escaparHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  window.esCodigoRetiroValido = function (codigo) {
    return /^CF-\d{4}$/.test(String(codigo || '').trim().toUpperCase());
  };

  const core = new window.CajaFreshCoreService({
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: SUPABASE_KEY,
    tiendaSlug: resolverTiendaSlugInicial()
  });
  window.CajaFreshClienteCore = core;

  function mejorarCheckoutSkipTheLine() {
    const pickupBtn = document.querySelector('.delivery-type-btn[data-type="pickup"] span');
    if (pickupBtn) {
      pickupBtn.textContent = 'Esquivar la Cola';
    }

    const pmDetails = document.getElementById('pago-movil-details');
    if (pmDetails && !document.getElementById('cf-skip-line-info')) {
      const info = document.createElement('div');
      info.id = 'cf-skip-line-info';
      info.className = 'bg-[#F7F6F2] border border-[#D8D5CC] rounded-lg p-3 text-[11px] text-[#141413] font-medium leading-relaxed';
      info.innerHTML =
        '<strong style="color:#1D4ED8;text-transform:uppercase;font-size:10px;letter-spacing:0.06em;">Reserva 5 min · Retiro Rápido:</strong> Al verificar tu Pago Móvil recibirás en pantalla tu código <strong>CF-XXXX</strong> para retirar sin hacer fila.';
      pmDetails.appendChild(info);
    }
  }

  window.mostrarCodigoRetiroRapido = function (codigoRetiro) {
    if (!codigoRetiro) return;
    const codigoSeguro = escaparHtml(String(codigoRetiro).trim().toUpperCase());
    let modal = document.getElementById('cf-pickup-code-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'cf-pickup-code-modal';
      modal.style.cssText =
        'position:fixed;inset:0;z-index:120;background:rgba(20,20,19,.82);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:20px;';
      document.body.appendChild(modal);
    }
    modal.innerHTML =
      '<div style="background:#FFFFFF;border:1px solid #DFDDD4;border-radius:16px;padding:24px;max-width:340px;width:100%;text-align:center;box-shadow:0 20px 44px rgba(20,20,19,.32)">' +
      '<div style="font-size:10px;font-weight:800;color:#1D4ED8;text-transform:uppercase;letter-spacing:0.12em">Pago Verificado · Pase de Retiro</div>' +
      '<div style="font-size:30px;font-weight:900;font-family:monospace;color:#141413;margin:14px 0;padding:14px;border-radius:10px;background:#F7F6F2;border:1.5px solid #141413;letter-spacing:0.06em">' +
      codigoSeguro +
      '</div>' +
      '<p style="font-size:12px;color:#57554F;margin-bottom:18px;line-height:1.45">Muestra este código en el mostrador de entrega rápida sin hacer la fila de caja.</p>' +
      '<button type="button" onclick="document.getElementById(\'cf-pickup-code-modal\').remove()" style="width:100%;padding:12px;border-radius:10px;background:#141413;color:#F7F6F2;font-weight:800;font-size:12px;text-transform:uppercase;letter-spacing:0.05em;border:none;cursor:pointer">Listo</button>' +
      '</div>';
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mejorarCheckoutSkipTheLine);
  } else {
    mejorarCheckoutSkipTheLine();
  }
})();
