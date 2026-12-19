/**
 * Master Styles — Sistema Editorial Bicolor unificado para extensiones POS:
 * Dashboard, notificaciones, barra de atajos, modo oscuro carbón y arqueos.
 * Paleta: Carbón Mate (#141413) · Blanco Hueso (#F7F6F2) · Cobalto (#1D4ED8)
 */

(function() {
    if (document.getElementById('master-ext-styles')) return;

    var css = document.createElement('style');
    css.id = 'master-ext-styles';
    css.textContent = `

        /* ── DASHBOARD EDITORIAL ── */
        .dash-greeting {
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            margin-bottom: 24px;
            flex-wrap: wrap;
            gap: 12px;
        }
        .dash-greeting-title {
            font-size: 24px;
            font-weight: 800;
            color: #141413;
            letter-spacing: -0.02em;
            margin: 0;
        }
        .dark .dash-greeting-title { color: #F5F4F0; }
        .dash-greeting-subtitle {
            font-size: 13px;
            color: #6B6860;
            margin-top: 2px;
            font-weight: 500;
            text-transform: capitalize;
        }
        .dark .dash-greeting-subtitle { color: #A3A098; }
        .dash-actions { display: flex; gap: 8px; flex-wrap: wrap; }
        .dash-btn {
            padding: 9px 16px;
            border-radius: 8px;
            border: 1px solid transparent;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer;
            transition: background-color 0.14s ease, border-color 0.14s ease;
            display: flex;
            align-items: center;
            gap: 6px;
        }
        .dash-btn-primary {
            background: #1D4ED8;
            border-color: #1E40AF;
            color: #FFFFFF;
        }
        .dash-btn-primary:hover { background: #1E40AF; }
        .dash-btn-secondary {
            background: #FFFFFF;
            color: #141413;
            border: 1px solid #D8D5CC;
        }
        .dark .dash-btn-secondary {
            background: #1C1C1A;
            color: #E2DFD7;
            border-color: #2E2E2B;
        }
        .dash-btn-secondary:hover { background: #F2F0EA; }
        .dark .dash-btn-secondary:hover { background: #262623; }

        .dash-kpis {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
            gap: 12px;
            margin-bottom: 24px;
        }
        .dash-kpi {
            background: #FFFFFF;
            border-radius: 12px;
            padding: 16px 18px;
            display: flex;
            align-items: center;
            gap: 14px;
            box-shadow: 0 1px 2px rgba(20, 20, 19, 0.04);
            border: 1px solid #E2DFD7;
            transition: border-color 0.15s ease;
        }
        .dash-kpi:hover { border-color: #B8B4A8; }
        .dark .dash-kpi { background: #1C1C1A; border-color: #2E2E2B; }
        .dash-kpi-icon {
            width: 42px;
            height: 42px;
            border-radius: 8px;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 17px;
            flex-shrink: 0;
        }
        .dash-kpi-sales .dash-kpi-icon { background: #EFF6FF; color: #1D4ED8; border: 1px solid #DBEAFE; }
        .dash-kpi-ves .dash-kpi-icon { background: #FFFBEB; color: #B45309; border: 1px solid #FDE68A; }
        .dash-kpi-profit .dash-kpi-icon { background: #ECFDF5; color: #059669; border: 1px solid #A7F3D0; }
        .dash-kpi-tickets .dash-kpi-icon { background: #F2F0EA; color: #141413; border: 1px solid #D8D5CC; }
        .dark .dash-kpi-tickets .dash-kpi-icon { background: #262623; color: #F5F4F0; border-color: #383834; }
        .dash-kpi-value {
            display: block;
            font-size: 20px;
            font-weight: 800;
            color: #141413;
            line-height: 1.2;
            font-variant-numeric: tabular-nums;
        }
        .dark .dash-kpi-value { color: #F5F4F0; }
        .dash-kpi-label {
            display: block;
            font-size: 10px;
            font-weight: 700;
            color: #6B6860;
            text-transform: uppercase;
            letter-spacing: 0.06em;
            margin-top: 2px;
        }
        .dark .dash-kpi-label { color: #A3A098; }

        .dash-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 16px;
            margin-bottom: 24px;
        }
        @media (max-width: 768px) { .dash-grid { grid-template-columns: 1fr; } }
        .dash-section {
            background: #FFFFFF;
            border-radius: 12px;
            border: 1px solid #E2DFD7;
            overflow: hidden;
            box-shadow: 0 1px 2px rgba(20, 20, 19, 0.04);
        }
        .dark .dash-section { background: #1C1C1A; border-color: #2E2E2B; }
        .dash-section-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 13px 18px;
            border-bottom: 1px solid #EAE7DF;
            background: #FBFBF9;
        }
        .dark .dash-section-header { border-color: #292926; background: #181816; }
        .dash-section-header h3 {
            font-size: 11px;
            font-weight: 800;
            color: #141413;
            text-transform: uppercase;
            letter-spacing: 0.08em;
            margin: 0;
        }
        .dark .dash-section-header h3 { color: #E2DFD7; }
        .dash-section-header h3 i { margin-right: 6px; color: #1D4ED8; }
        .dash-section-badge {
            font-size: 10px;
            font-weight: 700;
            color: #1D4ED8;
            background: #EFF6FF;
            border: 1px solid #BFDBFE;
            padding: 2px 9px;
            border-radius: 6px;
        }
        .dash-section-body { padding: 12px 18px; max-height: 320px; overflow-y: auto; }
        .dash-empty {
            text-align: center;
            padding: 24px 0;
            color: #8E8B82;
            font-size: 13px;
        }

        .dash-sale-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 9px 0;
            border-bottom: 1px solid #F2F0EA;
            gap: 8px;
        }
        .dark .dash-sale-row { border-color: #262623; }
        .dash-sale-row:last-child { border-bottom: none; }
        .dash-sale-left { display: flex; align-items: center; gap: 8px; }
        .dash-sale-ticket { font-weight: 800; font-size: 13px; color: #1D4ED8; font-family: monospace; }
        .dash-sale-time { font-size: 10px; color: #8E8B82; font-family: monospace; }
        .dash-sale-center { flex: 1; }
        .dash-sale-client { font-size: 12px; color: #3F3F3B; font-weight: 600; }
        .dark .dash-sale-client { color: #E2DFD7; }
        .dash-sale-right { text-align: right; }
        .dash-sale-amount { display: block; font-size: 14px; font-weight: 800; color: #059669; font-variant-numeric: tabular-nums; }
        .dash-sale-method { font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; }
        .dash-method-cash-usd { color: #059669; }
        .dash-method-cash-ves { color: #1D4ED8; }
        .dash-method-card-ves { color: #3F3F3B; }
        .dark .dash-method-card-ves { color: #A3A098; }
        .dash-method-pago-movil { color: #0284C7; }

        .dash-alert {
            display: flex;
            align-items: center;
            gap: 12px;
            padding: 10px 14px;
            border-radius: 8px;
            margin-bottom: 8px;
            border: 1px solid #E2DFD7;
        }
        .dash-alert:last-child { margin-bottom: 0; }
        .dash-alert-icon { font-size: 15px; width: 26px; text-align: center; }
        .dash-alert-body { flex: 1; }
        .dash-alert-title { font-size: 12px; font-weight: 700; }
        .dash-alert-text { font-size: 11px; margin-top: 2px; line-height: 1.4; }
        .dash-alert-action {
            background: none;
            border: 1px solid currentColor;
            border-radius: 6px;
            padding: 4px 10px;
            font-size: 10px;
            font-weight: 700;
            cursor: pointer;
            white-space: nowrap;
        }
        .dash-alert-action:hover { opacity: 0.8; }
        .dash-calc-section { margin-top: 8px; }

        /* ── SHORTCUTS HINT (Mechanical Keycaps) ── */
        .pos-shortcuts-hint {
            margin: 0 16px;
        }
        .shortcuts-bar {
            display: flex;
            gap: 12px;
            padding: 6px 12px;
            background: #FFFFFF;
            border-radius: 8px;
            border: 1px solid #E2DFD7;
            flex-wrap: wrap;
        }
        .dark .shortcuts-bar { background: #1C1C1A; border-color: #2E2E2B; }
        .shortcut-item {
            font-size: 10px;
            color: #57554F;
            display: flex;
            align-items: center;
            gap: 4px;
        }
        .dark .shortcut-item { color: #A3A098; }
        .shortcut-item kbd {
            background: #F7F6F2;
            padding: 1px 6px;
            border-radius: 4px;
            font-size: 10px;
            font-weight: 700;
            color: #141413;
            font-family: monospace;
            border: 1px solid #D8D5CC;
            box-shadow: 0 1px 0 #C5C1B6;
        }
        .dark .shortcut-item kbd { background: #262623; color: #F5F4F0; border-color: #383834; box-shadow: none; }

        /* ── NOTIFICATIONS ── */
        .notif-badge {
            position: fixed;
            bottom: 30px;
            right: 30px;
            width: 42px;
            height: 42px;
            border-radius: 10px;
            background: #141413;
            border: 1px solid #2E2E2B;
            color: #F7F6F2;
            font-size: 13px;
            font-weight: 800;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            box-shadow: 0 6px 18px rgba(20, 20, 19, 0.25);
            z-index: 1000;
            transition: all 0.15s;
        }
        .notif-badge:hover { border-color: #1D4ED8; }

        .notif-quick-btn {
            background: #FFFFFF;
            border: 1px solid #D8D5CC;
            border-radius: 8px;
            padding: 7px 13px;
            cursor: pointer;
            font-size: 13px;
            color: #141413;
            display: flex;
            align-items: center;
            gap: 6px;
            transition: all 0.14s;
            position: relative;
        }
        .dark .notif-quick-btn { background: #1C1C1A; border-color: #2E2E2B; color: #E2DFD7; }
        .notif-quick-btn:hover { background: #141413; color: #FFFFFF; border-color: #141413; }
        .dark .notif-quick-btn:hover { background: #1D4ED8; border-color: #1D4ED8; }
        .notif-quick-count {
            position: absolute;
            top: -4px;
            right: -4px;
            background: #DC2626;
            color: white;
            font-size: 9px;
            font-weight: 800;
            padding: 2px 6px;
            border-radius: 999px;
            min-width: 16px;
            text-align: center;
        }

        .notif-panel {
            position: fixed;
            bottom: 84px;
            right: 30px;
            width: 380px;
            max-height: 500px;
            background: #FFFFFF;
            border-radius: 12px;
            box-shadow: 0 16px 40px rgba(20, 20, 19, 0.18);
            z-index: 1001;
            overflow: hidden;
            display: flex;
            flex-direction: column;
            border: 1px solid #DFDDD4;
        }
        .dark .notif-panel { background: #1C1C1A; border-color: #2E2E2B; }
        .notif-panel.hidden { display: none; }
        .notif-panel-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 12px 16px;
            border-bottom: 1px solid #EAE7DF;
            background: #F7F6F2;
        }
        .dark .notif-panel-header { border-color: #292926; background: #141413; }
        .notif-panel-title { font-size: 13px; font-weight: 800; color: #141413; }
        .dark .notif-panel-title { color: #F5F4F0; }
        .notif-panel-title i { margin-right: 6px; color: #1D4ED8; }
        .notif-panel-close {
            background: none;
            border: none;
            font-size: 16px;
            color: #8E8B82;
            cursor: pointer;
        }
        .notif-panel-body {
            overflow-y: auto;
            padding: 12px 16px;
            max-height: 400px;
        }
        .notif-empty { text-align: center; color: #8E8B82; font-size: 12px; padding: 24px 0; }
        .notif-item {
            display: flex;
            gap: 10px;
            padding: 10px 12px;
            border-radius: 8px;
            margin-bottom: 6px;
            border: 1px solid #EAE7DF;
            border-left: 3px solid;
        }
        .dark .notif-item { border-color: #292926; }
        .notif-item-icon { font-size: 14px; width: 24px; text-align: center; padding-top: 2px; }
        .notif-item-body { flex: 1; min-width: 0; }
        .notif-item-title { font-size: 11px; font-weight: 700; }
        .notif-item-text { font-size: 10px; color: #57554F; margin-top: 1px; }
        .dark .notif-item-text { color: #A3A098; }
        .notif-item-time { font-size: 9px; color: #8E8B82; margin-top: 2px; font-family: monospace; }
        .notif-item-action {
            background: none;
            border: none;
            font-size: 13px;
            color: #1D4ED8;
            cursor: pointer;
            padding: 4px;
            align-self: flex-start;
        }

        /* ── DARK MODE FIXES (Charcoal Editorial) ── */
        .dark .dash-section-body::-webkit-scrollbar-track { background: #141413; }
        .dark .dash-section-body::-webkit-scrollbar-thumb { background: #383834; }
        .dark .rec-container { color: #F5F4F0; }
        .dark .swal2-title { color: #F5F4F0 !important; }
        .dark .swal2-html-container { color: #A3A098 !important; }
        .dark .swal2-input { background: #141413 !important; color: #F5F4F0 !important; border-color: #2E2E2B !important; }

        /* ── ANULAR VENTA: botón en tabla de reportes ── */
        .report-void-btn {
            color: #DC2626;
            background: #FEF2F2;
            padding: 6px 10px;
            border-radius: 6px;
            border: 1px solid #FECACA;
            font-size: 11px;
            font-weight: 700;
            cursor: pointer;
            transition: background-color 0.14s;
            display: inline-flex;
            align-items: center;
            gap: 4px;
        }
        .report-void-btn:hover {
            background: #FEE2E2;
        }
    `;

    document.head.appendChild(css);
})();
