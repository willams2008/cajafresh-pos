/**
 * boss-multi/modules/formatters.js
 * Utilidades compartidas de formato de moneda y saneamiento HTML.
 */
(function (window) {
    'use strict';

    window.BossFormatters = {
        fmtUSD(n) {
            return '$' + Number(n || 0).toFixed(2);
        },
        fmtVES(n) {
            return 'Bs ' + Math.round(n || 0).toLocaleString('es-VE');
        },
        fmtEUR(n) {
            return '€' + Number(n || 0).toFixed(2);
        },
        escapeHtml(str) {
            return String(str || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
        },
        todayISO() {
            return new Date().toISOString().split('T')[0];
        }
    };
})(window);
