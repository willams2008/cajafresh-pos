/**
 * ============================================================================
 * VIGILANTE DE PAGO MÓVIL — CONEXIÓN CON EL POS Y LA APP MÓVIL
 * Módulo: src/modules/vigilante-pago.js
 *
 * Qué hace:
 *  1. POS (modal de cobro): al elegir "Pago Móvil" crea una orden en Supabase
 *     (ordenes_pos), la vigila y, cuando el Vigilante concilia el correo del
 *     banco, marca el pago como aprobado y (opcionalmente) cierra la venta.
 *  2. App móvil: cada pedido pagado por Pago Móvil se registra como orden y se
 *     marca "verificado" cuando el pago aparece. Usa los 4 dígitos que dio el
 *     cliente para reclamar el pago si la conciliación automática no lo ató.
 *
 * Diseño:
 *  - Sin dependencias: usa fetch contra la API REST de Supabase.
 *  - Degrada con gracia: si la tienda no existe en `tiendas`, o no hay
 *    internet, el cobro manual sigue funcionando igual que antes.
 *  - Consulta periódica (polling) en lugar de websockets: más simple y no
 *    requiere cargar supabase-js en el POS.
 * ============================================================================
 */
(function () {
    'use strict';
    if (window.Vigilante) return;

    const CFG = {
        url: 'https://effgvevvnfzcuvtulyvs.supabase.co',
        key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVmZmd2ZXZ2bmZ6Y3V2dHVseXZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY5NTg0MzgsImV4cCI6MjA5MjUzNDQzOH0.0WzyJcGCuGYfJAIE9g1Gxcm5G4thooHxDV0a4D5jMVk',
        appsScriptUrl: 'https://script.google.com/macros/s/AKfycbzD3GmOWdFlrLUzY61rsPayyLmQ46tmNWjUhBBbSw1sFgFBhMRjxsDsDcCHEnIJy-9dog/exec',
        pollMs: 2000,             // consulta de la orden en el POS
        mobilePollMs: 5000,       // consulta de pedidos móviles (menos frecuente)
        claimEveryMs: 10000,      // cada cuánto intenta reclamar por 4 dígitos
        maxWaitMs: 15 * 60 * 1000,        // espera máxima en el modal de cobro
        mobileMaxWaitMs: 6 * 60 * 60 * 1000, // espera máxima de un pedido móvil
        autoConfirm: true,        // cerrar la venta sola al aprobarse el pago
        autoConfirmDelayMs: 1200
    };

    // ─── Utilidades ──────────────────────────────────────────────────────────

    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

    function normalizarUltimos4(v) {
        const digits = String(v == null ? '' : v).replace(/\D/g, '');
        if (!digits) return null;
        return digits.slice(-4).padStart(4, '0');
    }

    function report(error, ctx) {
        try {
            if (window.Telemetry && typeof window.Telemetry.captureException === 'function') {
                window.Telemetry.captureException(error, 'vigilante', ctx || {});
            }
        } catch (e) { /* la telemetría nunca debe romper el cobro */ }
    }

    async function rest(path, opts) {
        const options = opts || {};
        const res = await fetch(CFG.url + '/rest/v1/' + path, {
            method: options.method || 'GET',
            body: options.body,
            headers: Object.assign({
                apikey: CFG.key,
                Authorization: 'Bearer ' + CFG.key,
                'Content-Type': 'application/json'
            }, options.headers || {})
        });
        const text = await res.text();
        if (!res.ok) throw new Error('Supabase HTTP ' + res.status + ': ' + text.slice(0, 300));
        return text ? JSON.parse(text) : null;
    }

    function getSlug() {
        try {
            const ft = window.FRESH_TENANT && window.FRESH_TENANT.storeId
                ? String(window.FRESH_TENANT.storeId).toLowerCase().trim()
                : '';
            if (ft && ft !== 'local_dev' && !/^\d+$/.test(ft)) {
                return ft;
            }
            const s = JSON.parse(localStorage.getItem('freshpos_settings') || '{}');
            return String(s.storeId || '').toLowerCase().trim();
        } catch (e) { return ''; }
    }

    // ─── Tienda (slug → id) ──────────────────────────────────────────────────

    const tiendaCache = { slug: null, id: null, missingUntil: 0 };

    async function resolveTiendaId() {
        const slug = getSlug();
        if (!slug) return null;
        if (tiendaCache.slug === slug) {
            if (tiendaCache.id) return tiendaCache.id;
            if (tiendaCache.missingUntil > Date.now()) return null;
        }
        const rows = await rest('tiendas?slug=eq.' + encodeURIComponent(slug) + '&activo=eq.true&select=id');
        tiendaCache.slug = slug;
        tiendaCache.id = rows && rows[0] ? rows[0].id : null;
        tiendaCache.missingUntil = tiendaCache.id ? 0 : Date.now() + 60000;
        return tiendaCache.id;
    }

    // ─── Operaciones sobre órdenes ───────────────────────────────────────────

    async function crearOrden(tiendaId, montoBs, cajeroId) {
        const rows = await rest('ordenes_pos', {
            method: 'POST',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
                tienda_id: tiendaId,
                monto_bs: round2(montoBs),
                estado: 'ESPERANDO_PAGO',
                cajero_id: cajeroId || null
            })
        });
        if (!rows || !rows[0]) throw new Error('Supabase no devolvió la orden creada');
        return rows[0];
    }

    // Solo cancela si sigue esperando pago; una orden aprobada no se toca.
    async function cancelar(ordenId) {
        try {
            await rest('ordenes_pos?id=eq.' + ordenId + '&estado=eq.ESPERANDO_PAGO', {
                method: 'PATCH',
                headers: { Prefer: 'return=minimal' },
                body: JSON.stringify({ estado: 'CANCELADO' })
            });
        } catch (e) { /* si falla, la orden caduca sola por ventana de 15 min */ }
    }

    async function reclamar(ordenId, ultimos4) {
        return rest('rpc/reclamar_pago_por_referencia', {
            method: 'POST',
            body: JSON.stringify({ p_orden_id: ordenId, p_ultimos_4: normalizarUltimos4(ultimos4) })
        });
    }

    function forzarEscaneo() {
        // Despierta al Apps Script sin esperar su temporizador de 1 minuto.
        return fetch(CFG.appsScriptUrl, { method: 'GET', mode: 'no-cors' })
            .then(function () { return true; })
            .catch(function (e) { report(e, { accion: 'forzarEscaneo' }); return false; });
    }

    /**
     * Vigila una orden hasta que se apruebe, se cancele, desaparezca o caduque.
     * Si se le pasa getRef(), intenta reclamar el pago por los 4 dígitos.
     * @returns {Function} stop()
     */
    function watch(ordenId, o) {
        const interval = o.interval || CFG.pollMs;
        const maxWait = o.maxWaitMs || CFG.maxWaitMs;
        const started = Date.now();
        let stopped = false, busy = false, lastClaim = 0, fails = 0, timer = null;

        function stop() {
            stopped = true;
            if (timer) clearInterval(timer);
        }

        async function tick() {
            if (stopped || busy) return;
            busy = true;
            try {
                const rows = await rest('ordenes_pos?id=eq.' + ordenId +
                    '&select=estado,referencia_ultimos_4,pago_id,approved_at');
                if (fails >= 3 && o.onHealth) o.onHealth(true);
                fails = 0;
                if (stopped) return;
                const row = rows && rows[0];
                if (!row) { stop(); if (o.onGone) o.onGone('missing'); return; }
                if (row.estado === 'APROBADO') { stop(); o.onApproved(row); return; }
                if (row.estado === 'CANCELADO') { stop(); if (o.onGone) o.onGone('cancelled'); return; }
                if (Date.now() - started > maxWait) { stop(); if (o.onGone) o.onGone('timeout'); return; }

                const ref = o.getRef ? String(o.getRef() || '').replace(/\D/g, '') : '';
                if (ref.length === 4 && Date.now() - lastClaim > CFG.claimEveryMs) {
                    lastClaim = Date.now();
                    try { await reclamar(ordenId, ref); } catch (e) { /* se reintenta en el próximo ciclo */ }
                }
            } catch (e) {
                fails++;
                if (fails === 3) {
                    report(e, { accion: 'watch', ordenId: ordenId });
                    if (o.onHealth) o.onHealth(false, e);
                }
            } finally {
                busy = false;
            }
        }

        timer = setInterval(tick, interval);
        tick();
        return stop;
    }

    // ─── Sonido de aprobación ────────────────────────────────────────────────

    let audioCtx = null;
    function sonidoExito() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();
            const now = audioCtx.currentTime;
            [[880, 'sine', 0, 0.4], [1760, 'triangle', 0.1, 0.6]].forEach(function (t) {
                const osc = audioCtx.createOscillator();
                const gain = audioCtx.createGain();
                osc.type = t[1];
                osc.frequency.setValueAtTime(t[0], now + t[2]);
                gain.gain.setValueAtTime(0.3, now + t[2]);
                gain.gain.exponentialRampToValueAtTime(0.001, now + t[3]);
                osc.connect(gain);
                gain.connect(audioCtx.destination);
                osc.start(now + t[2]);
                osc.stop(now + t[3]);
            });
        } catch (e) { /* el audio es opcional */ }
    }

    // ─── Pedidos de la app móvil ─────────────────────────────────────────────

    const mobileWatchers = new Map(); // order.id → { stop }

    function trackMobileOrder(order, onVerified) {
        if (!order || !order.id || mobileWatchers.has(order.id)) return;
        const placeholder = { stop: function () {} };
        mobileWatchers.set(order.id, placeholder);

        (async function () {
            try {
                let ordenId = order.vigilanteOrderId;
                if (!ordenId) {
                    const tiendaId = await resolveTiendaId();
                    const monto = round2(order.totalVES);
                    if (!tiendaId || !(monto > 0)) { mobileWatchers.delete(order.id); return; }
                    const row = await crearOrden(tiendaId, monto, 'movil:' + order.id);
                    ordenId = row.id;
                    order.vigilanteOrderId = ordenId;
                    if (typeof window.saveMobileData === 'function') window.saveMobileData();
                }
                placeholder.stop = watch(ordenId, {
                    interval: CFG.mobilePollMs,
                    maxWaitMs: CFG.mobileMaxWaitMs,
                    getRef: function () {
                        return (order.payment && order.payment.originRef) || order.reference || '';
                    },
                    onApproved: function (row) {
                        mobileWatchers.delete(order.id);
                        sonidoExito();
                        if (onVerified) onVerified(order, row);
                    },
                    onGone: function () { mobileWatchers.delete(order.id); }
                });
            } catch (e) {
                mobileWatchers.delete(order.id);
                report(e, { accion: 'trackMobileOrder', pedido: order.id });
            }
        })();
    }

    // Se llama al rechazar o facturar un pedido: libera la orden si seguía pendiente.
    function releaseMobileOrder(order) {
        if (!order) return;
        const w = mobileWatchers.get(order.id);
        if (w) { w.stop(); mobileWatchers.delete(order.id); }
        if (order.vigilanteOrderId && order.paymentStatus !== 'verified') {
            cancelar(order.vigilanteOrderId);
        }
    }

    // ─── Modal de cobro del POS ──────────────────────────────────────────────

    const PANEL_ID = 'vigilante-panel';
    const TEXTOS = {
        idle:        'Ingresa el monto para activar la detección bancaria.',
        connecting:  'Conectando con el servicio bancario…',
        waiting:     'Esperando confirmación bancaria en vivo…',
        verifying:   'Verificando referencia en el banco…',
        not_found:   'Pago aún no aparece en el banco.',
        approved:    '¡Pago detectado y confirmado exitosamente!',
        unavailable: 'Conciliación automática no configurada en esta tienda. Cobro manual.',
        error:       'Servicio bancario temporalmente inaccesible. Puedes cobrar manualmente.'
    };

    let cur = null;           // { ordenId, monto, stop, approved }
    let seq = 0;              // invalida creaciones en vuelo
    let creating = false;
    let creatingPromise = null;
    let lastAmt = null;
    let uiState = 'idle';
    let verifyToken = 0;
    let lastCheckedRef = '';

    function modalEl() { return document.getElementById('checkout-modal'); }
    function modalOpen() {
        const m = modalEl();
        return !!(m && m.classList.contains('modal-open'));
    }
    function activeMethod() {
        const t = document.querySelector('.payment-tab.active');
        return t ? t.getAttribute('data-method') : null;
    }
    function amountBs() {
        const el = document.getElementById('amount-received') || document.getElementById('payment-amount-input');
        const v = el ? String(el.value || '').replace(',', '.').trim() : '';
        return round2(parseFloat(v) || 0);
    }

    function ensureStyles() {
        if (document.getElementById('vigilante-styles')) return;
        const css = document.createElement('style');
        css.id = 'vigilante-styles';
        css.textContent =
            '#' + PANEL_ID + '{padding:10px 12px;border-radius:3px;transition:all .2s ease;border:1px solid #2E2E2B;background:#1A1A18}' +
            '#' + PANEL_ID + ' .vig-row{display:flex;align-items:center;justify-content:space-between;gap:10px}' +
            '#' + PANEL_ID + ' .vig-indicator{display:inline-flex;align-items:center;gap:8px;flex:1;min-width:0}' +
            '#' + PANEL_ID + ' .vig-dot{width:8px;height:8px;border-radius:50%;background:#6B6860;display:inline-block;transition:all .25s ease;flex-shrink:0}' +
            '#' + PANEL_ID + ' .vig-text{font-size:11.5px;font-weight:700;color:#F5F4F0;letter-spacing:0.01em}' +
            '#' + PANEL_ID + ' .vig-sub{font-size:10.5px;color:#8E8B82;margin-top:5px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}' +
            '#' + PANEL_ID + ' .vig-btn{font-size:10.5px;font-weight:700;padding:5px 10px;border-radius:2px;border:1px solid #383834;background:#141413;color:#E2DFD7;cursor:pointer;transition:all .15s ease;white-space:nowrap}' +
            '#' + PANEL_ID + ' .vig-btn:hover:not(:disabled){background:#1D4ED8;border-color:#1D4ED8;color:#fff}' +
            '#' + PANEL_ID + ' .vig-btn:disabled{opacity:0.5;cursor:not-allowed}' +
            '#' + PANEL_ID + '[data-state="idle"]{border-color:#2E2E2B;background:#1A1A18}' +
            '#' + PANEL_ID + '[data-state="idle"] .vig-dot{background:#6B6860}' +
            '#' + PANEL_ID + '[data-state="connecting"],#' + PANEL_ID + '[data-state="verifying"]{border-color:#1D4ED8;background:rgba(29,78,216,.12)}' +
            '#' + PANEL_ID + '[data-state="connecting"] .vig-dot,#' + PANEL_ID + '[data-state="verifying"] .vig-dot{background:#3B82F6;animation:vig-pulse 1s infinite ease-in-out}' +
            '#' + PANEL_ID + '[data-state="verifying"] .vig-text{color:#93C5FD}' +
            '#' + PANEL_ID + '[data-state="waiting"]{border-color:#B45309;background:rgba(245,158,11,.08)}' +
            '#' + PANEL_ID + '[data-state="waiting"] .vig-dot{background:#F59E0B;animation:vig-pulse 1.4s infinite ease-in-out}' +
            '#' + PANEL_ID + '[data-state="waiting"] .vig-text{color:#FBBF24}' +
            '#' + PANEL_ID + '[data-state="not_found"]{border-color:#D97706;background:rgba(217,119,6,.10)}' +
            '#' + PANEL_ID + '[data-state="not_found"] .vig-dot{background:#F59E0B}' +
            '#' + PANEL_ID + '[data-state="not_found"] .vig-text{color:#FCD34D}' +
            '#' + PANEL_ID + '[data-state="approved"]{border-color:#059669;background:rgba(16,185,129,.12)}' +
            '#' + PANEL_ID + '[data-state="approved"] .vig-dot{background:#10B981}' +
            '#' + PANEL_ID + '[data-state="approved"] .vig-text{color:#34D399}' +
            '#' + PANEL_ID + '[data-state="error"],#' + PANEL_ID + '[data-state="unavailable"]{border-color:#9F1239;background:rgba(244,63,94,.08)}' +
            '#' + PANEL_ID + '[data-state="error"] .vig-dot,#' + PANEL_ID + '[data-state="unavailable"] .vig-dot{background:#F43F5E}' +
            '#' + PANEL_ID + '[data-state="error"] .vig-text,#' + PANEL_ID + '[data-state="unavailable"] .vig-text{color:#FDA4AF}' +
            '@keyframes vig-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(1.2)}}';
        document.head.appendChild(css);
    }

    function ensurePanel() {
        let panel = document.getElementById(PANEL_ID);
        if (panel) return panel;
        const host = document.getElementById('pm-extra-fields');
        if (!host) return null;
        ensureStyles();
        panel = document.createElement('div');
        panel.id = PANEL_ID;
        panel.setAttribute('data-state', 'idle');
        panel.innerHTML =
            '<div class="vig-row">' +
              '<div class="vig-indicator">' +
                '<span class="vig-dot"></span>' +
                '<span class="vig-text"></span>' +
              '</div>' +
              '<button type="button" class="vig-btn" data-vig="scan">Verificar ahora</button>' +
            '</div>' +
            '<div class="vig-sub"></div>';
        host.insertBefore(panel, host.children[1] || null);
        panel.querySelector('[data-vig="scan"]').addEventListener('click', function () {
            const refInput = document.getElementById('pm-ref');
            const ref4 = refInput ? String(refInput.value || '').replace(/\D/g, '').slice(-4) : '';
            if (ref4.length === 4) {
                verificarReferenciaInmediata(ref4, true);
                return;
            }
            const scanBtn = panel.querySelector('[data-vig="scan"]');
            if (scanBtn) { scanBtn.disabled = true; scanBtn.textContent = 'Consultando…'; }
            forzarEscaneo().then(function () {
                setTimeout(function () {
                    if (scanBtn) { scanBtn.disabled = false; scanBtn.textContent = 'Verificar ahora'; }
                }, 3500);
            });
        });
        return panel;
    }

    function notifyCheckoutUI() {
        if (typeof window.refreshCheckoutValidation === 'function') {
            try { window.refreshCheckoutValidation(); } catch (_) {}
        }
    }

    function setState(name, extra) {
        uiState = name;
        const panel = ensurePanel();
        if (!panel) return;
        panel.setAttribute('data-state', name);
        const textEl = panel.querySelector('.vig-text');
        const sub = panel.querySelector('.vig-sub');
        const scan = panel.querySelector('[data-vig="scan"]');

        if (name === 'verifying' && extra && extra.ref) {
            textEl.textContent = 'Verificando referencia ****' + extra.ref + ' en el banco…';
        } else if (name === 'not_found' && extra && extra.ref) {
            textEl.textContent = 'Referencia ****' + extra.ref + ' aún no aparece en el banco';
        } else {
            textEl.textContent = TEXTOS[name] || '';
        }

        if (scan) {
            scan.disabled = false;
            scan.style.display = (name === 'waiting' || name === 'not_found') ? '' : 'none';
            scan.textContent = (name === 'not_found') ? 'Reintentar' : 'Verificar ahora';
        }

        if (name === 'waiting' && extra && extra.monto) {
            sub.textContent = 'Monto esperado: Bs ' + extra.monto.toFixed(2) + ' · escribe los 4 dígitos abajo.';
        } else if (name === 'verifying' && extra && extra.monto) {
            sub.textContent = 'Consultando correo bancario y Supabase por Bs ' + extra.monto.toFixed(2) + '…';
        } else if (name === 'not_found' && extra && extra.monto) {
            sub.textContent = 'Bs ' + extra.monto.toFixed(2) + ' no conciliado aún · revisa monto o cobra manual abajo.';
        } else if (name === 'approved' && extra && extra.ref) {
            sub.textContent = 'Conciliado con Referencia ****' + extra.ref;
        } else {
            sub.textContent = '';
        }
        notifyCheckoutUI();
    }

    function teardown(preserveVerify) {
        seq++;
        if (!preserveVerify) {
            verifyToken++;
            lastCheckedRef = '';
        }
        if (!cur) {
            if (!preserveVerify) uiState = 'idle';
            return;
        }
        const prev = cur;
        cur = null;
        if (!preserveVerify) uiState = 'idle';
        prev.stop();
        if (!prev.approved) cancelar(prev.ordenId);
    }

    function onPosApproved(row) {
        if (!cur) return;
        cur.approved = true;
        const ref = row.referencia_ultimos_4 || '';
        setState('approved', { ref: ref });
        sonidoExito();

        const refInput = document.getElementById('pm-ref');
        if (refInput && ref && refInput.value.replace(/\D/g, '') !== String(ref).replace(/\D/g, '')) {
            refInput.value = ref;
            refInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        notifyCheckoutUI();
        if (CFG.autoConfirm) {
            setTimeout(function () {
                if (!modalOpen() || activeMethod() !== 'pago-movil') return;
                const btn = document.getElementById('confirm-payment-btn');
                if (btn && !btn.disabled) btn.click();
            }, CFG.autoConfirmDelayMs);
        }
    }

    async function verificarReferenciaInmediata(ref4, forceRetry) {
        const cleanRef = String(ref4 || '').replace(/\D/g, '').slice(-4);
        if (cleanRef.length !== 4) return;
        if (!modalOpen() || activeMethod() !== 'pago-movil') return;
        if (cur && cur.approved) return;
        if (!forceRetry && cleanRef === lastCheckedRef && uiState === 'verifying') return;

        lastCheckedRef = cleanRef;
        const myVerifyToken = ++verifyToken;
        const amt = amountBs();
        if (!(amt > 0)) return;

        setState('verifying', { ref: cleanRef, monto: amt });

        try {
            // Asegurar orden creada en Supabase antes de reclamar (preservando el token actual)
            if (creatingPromise) {
                await creatingPromise;
            } else if (!cur || cur.monto !== amt) {
                await startForAmount(amt, true);
            }
            if (myVerifyToken !== verifyToken || !modalOpen() || activeMethod() !== 'pago-movil') return;
            if (!cur) return; // startForAmount ya dejó estado 'unavailable' o 'error'
            if (cur.approved) return;

            setState('verifying', { ref: cleanRef, monto: cur.monto });
            const res1 = await reclamar(cur.ordenId, cleanRef);
            if (myVerifyToken !== verifyToken || !modalOpen() || activeMethod() !== 'pago-movil') return;

            if (res1 && (res1.status === 'APROBADO' || res1.status === 'YA_APROBADA')) {
                onPosApproved({ referencia_ultimos_4: cleanRef, pago_id: res1.pago_id });
                return;
            }

            // No estaba en caché: despertar Apps Script para escanear Gmail y reintentar una vez
            await forzarEscaneo();
            await new Promise(function (r) { setTimeout(r, 2500); });
            if (myVerifyToken !== verifyToken || !modalOpen() || activeMethod() !== 'pago-movil') return;
            if (!cur || cur.approved) return;

            const currentInputDigits = String(document.getElementById('pm-ref')?.value || '').replace(/\D/g, '');
            if (currentInputDigits !== cleanRef) return;

            const res2 = await reclamar(cur.ordenId, cleanRef);
            if (myVerifyToken !== verifyToken || !modalOpen() || activeMethod() !== 'pago-movil') return;

            if (res2 && (res2.status === 'APROBADO' || res2.status === 'YA_APROBADA')) {
                onPosApproved({ referencia_ultimos_4: cleanRef, pago_id: res2.pago_id });
                return;
            }

            setState('not_found', { ref: cleanRef, monto: cur.monto });
        } catch (e) {
            report(e, { accion: 'verificarReferenciaInmediata', ref: cleanRef });
            if (myVerifyToken === verifyToken) setState('error');
        }
    }

    function startForAmount(monto, preserveVerify) {
        if (creatingPromise && lastAmt === monto) return creatingPromise;
        creating = true;
        const p = (async function () {
            teardown(Boolean(preserveVerify));
            const mySeq = seq;
            if (!preserveVerify && uiState !== 'verifying') setState('connecting');
            try {
                const tiendaId = await resolveTiendaId();
                if (mySeq !== seq) return;
                if (!tiendaId) { setState('unavailable'); return; }
                const orden = await crearOrden(tiendaId, monto, getCashier());
                if (mySeq !== seq) { cancelar(orden.id); return; }
                cur = { ordenId: orden.id, monto: monto, approved: false, stop: function () {} };
                cur.stop = watch(orden.id, {
                    getRef: function () {
                        const el = document.getElementById('pm-ref');
                        return el ? el.value : '';
                    },
                    onApproved: onPosApproved,
                    onHealth: function (ok) { if (cur && !cur.approved && uiState !== 'verifying' && uiState !== 'not_found') setState(ok ? 'waiting' : 'error', { monto: monto }); },
                    onGone: function (why) {
                        if (why === 'timeout' && cur) { cur.stop(); cur = null; setState('idle'); }
                    }
                });
                if (uiState !== 'verifying') setState('waiting', { monto: monto });
            } catch (e) {
                report(e, { accion: 'startForAmount', monto: monto });
                if (mySeq === seq) setState('error');
            } finally {
                creating = false;
                if (creatingPromise === p) creatingPromise = null;
            }
        })();
        creatingPromise = p;
        return p;
    }

    function getCashier() {
        try {
            const u = window.currentUser;
            return (u && (u.name || u.username)) || 'cajero';
        } catch (e) { return 'cajero'; }
    }

    // Revisa el estado del modal una vez por segundo. Más robusto que enganchar
    // cada evento (billetes rápidos, "exacto", cambios de pestaña, etc.).
    function loop() {
        if (!modalOpen() || activeMethod() !== 'pago-movil') {
            if (cur) teardown();
            lastAmt = null;
            return;
        }
        if (cur && cur.approved) return;

        const amt = amountBs();
        if (!(amt > 0)) {
            if (cur) teardown();
            setState('idle');
            lastAmt = amt;
            return;
        }
        if (cur && cur.monto === amt) { lastAmt = amt; return; }
        // Solo crea una orden nueva cuando el monto se estabilizó (evita una por tecla).
        if (amt === lastAmt && !creating) startForAmount(amt);
        lastAmt = amt;
    }

    function initPos() {
        if (!document.getElementById('checkout-modal')) return;
        setInterval(function () {
            try { loop(); } catch (e) { report(e, { accion: 'loop' }); }
        }, 800);

        // Disparo inmediato de verificación en el instante en que el cajero completa los 4 dígitos
        const pmRefInput = document.getElementById('pm-ref');
        if (pmRefInput) {
            pmRefInput.addEventListener('input', function () {
                if (!modalOpen() || activeMethod() !== 'pago-movil') return;
                if (cur && cur.approved) return;
                const digits = String(pmRefInput.value || '').replace(/\D/g, '');
                if (digits.length === 4) {
                    verificarReferenciaInmediata(digits, false);
                } else {
                    verifyToken++;
                    lastCheckedRef = '';
                    if (cur && !cur.approved && uiState === 'not_found') {
                        setState('waiting', { monto: cur.monto });
                    } else if (cur && !cur.approved && uiState === 'verifying') {
                        setState('waiting', { monto: cur.monto });
                    }
                }
            });
        }

        // Si el modal se cierra por cualquier vía, se libera la orden pendiente.
        const m = modalEl();
        if (m && typeof MutationObserver !== 'undefined') {
            new MutationObserver(function () {
                if (!modalOpen() && cur) teardown();
            }).observe(m, { attributes: true, attributeFilter: ['class'] });
        }
        window.addEventListener('beforeunload', function () { if (cur && !cur.approved) cancelar(cur.ordenId); });
    }

    // ─── API pública ─────────────────────────────────────────────────────────

    window.Vigilante = {
        config: CFG,
        normalizarUltimos4: normalizarUltimos4,
        resolveTiendaId: resolveTiendaId,
        crearOrden: crearOrden,
        cancelar: cancelar,
        reclamar: reclamar,
        watch: watch,
        forzarEscaneo: forzarEscaneo,
        verificarReferencia: verificarReferenciaInmediata,
        trackMobileOrder: trackMobileOrder,
        releaseMobileOrder: releaseMobileOrder,
        _state: function () { return { cur: cur, mobile: mobileWatchers.size, uiState: uiState }; }
    };

    if (typeof document !== 'undefined' && document.readyState !== 'loading') {
        initPos();
    } else if (typeof document !== 'undefined') {
        document.addEventListener('DOMContentLoaded', initPos);
    }

    // Reanuda el seguimiento de pedidos móviles que quedaron pendientes al reiniciar.
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('load', function () {
            setTimeout(function () {
                if (typeof window._vigilanteTrackAll === 'function') window._vigilanteTrackAll();
            }, 3000);
        });
    }
})();
