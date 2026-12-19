/**
 * Charts Module
 * Renderizado de gráficas de Analytics e Internas (soporte completo multimoneda y canales VE).
 */

(function (root) {
    'use strict';

    let chartCategory = null;
    let chartPayment = null;
    let anaTrendChart = null;
    let anaEfficiencyChart = null;

    function isActiveSale(s) {
        if (!s || s.voided === true || s.cancelled === true) return false;
        const st = String(s.status || '').toLowerCase();
        return st !== 'voided' && st !== 'void' && st !== 'cancelled' && st !== 'canceled' && st !== 'anulada';
    }

    function extractPaymentChannelsVES(methodTotals) {
        const mt = methodTotals || {};
        const pick = (keys) => keys.reduce((acc, k) => acc + (Number(mt[k]) || 0), 0);
        return {
            labels: ['Efec $', 'Efec Bs', 'Efec €', 'Pago Móvil', 'Punto Bs', 'Transf.'],
            values: [
                pick(['cash-usd', 'usd', 'efectivo_usd']),
                pick(['cash-ves', 'ves', 'bs', 'efectivo_bs']),
                pick(['cash-eur', 'eur', 'efectivo_eur']),
                pick(['pago-movil', 'pm-ves', 'pagomovil', 'pago_movil']),
                pick(['card-ves', 'card', 'punto', 'punto_bs']),
                pick(['transfer-ves', 'transfer', 'transferencia'])
            ]
        };
    }

    function renderAnalyticsCharts(dayProfitToday) {
        if (typeof document === 'undefined' || typeof Chart === 'undefined') return;
        const canvasTrend = document.getElementById('ana-chart-trend');
        const canvasEff = document.getElementById('ana-chart-efficiency');
        if (!canvasTrend || !canvasEff) return;

        const ctxTrend = canvasTrend.getContext('2d');
        const ctxEff = canvasEff.getContext('2d');

        if (anaTrendChart) anaTrendChart.destroy();
        if (anaEfficiencyChart) anaEfficiencyChart.destroy();

        const historyLast = (root.dailyHistory || []).slice(-6);
        const labels = historyLast.map(d => new Date(d.date).toLocaleDateString('es-VE', { day: '2-digit', month: 'short' }));
        labels.push('Hoy');

        const salesData = historyLast.map(d => Number(d.salesUSD) || 0);
        const currentSales = (root.sales || [])
            .filter(isActiveSale)
            .reduce((acc, s) => acc + (Number(s.totalUSD ?? s.total_usd ?? s.total) || 0), 0);
        salesData.push(currentSales);

        const profitData = historyLast.map(d => Number(d.profitUSD) || 0);
        profitData.push(Number(dayProfitToday) || 0);

        anaTrendChart = new Chart(ctxTrend, {
            type: 'line',
            data: {
                labels,
                datasets: [
                    { label: 'Ventas USD', data: salesData, borderColor: '#1D4ED8', backgroundColor: '#1D4ED820', fill: true, tension: 0.35 },
                    { label: 'Utilidad USD', data: profitData, borderColor: '#10b981', backgroundColor: '#10b98120', fill: true, tension: 0.35 }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: 'top', labels: { font: { weight: 'bold' } } } },
                scales: { y: { beginAtZero: true }, x: { grid: { display: false } } }
            }
        });

        const totalExpensesUSD = (root.expenses || []).reduce((acc, e) => acc + (Number(e.amountUSD) || 0), 0);
        const netProfit = Math.max(0, (Number(dayProfitToday) || 0) - totalExpensesUSD);

        const elProfit = document.getElementById('ana-eff-profit-val');
        const elExpense = document.getElementById('ana-eff-expense-val');
        if (elProfit) elProfit.textContent = `$${netProfit.toFixed(2)}`;
        if (elExpense) elExpense.textContent = `$${totalExpensesUSD.toFixed(2)}`;

        anaEfficiencyChart = new Chart(ctxEff, {
            type: 'doughnut',
            data: {
                labels: ['Ganancia Neta', 'Gastos'],
                datasets: [{
                    data: [netProfit, totalExpensesUSD],
                    backgroundColor: ['#10b981', '#dc2626'],
                    borderWidth: 0
                }]
            },
            options: { cutout: '70%', responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } } } }
        });
    }

    function renderInternalCharts(catTotals, methodTotals) {
        if (typeof document === 'undefined' || typeof Chart === 'undefined') return;
        const canvasCat = document.getElementById('view-chart-category');
        const canvasPay = document.getElementById('view-chart-payment');
        if (!canvasCat || !canvasPay) return;

        const ctxCat = canvasCat.getContext('2d');
        const ctxPay = canvasPay.getContext('2d');

        if (chartCategory) chartCategory.destroy();
        if (chartPayment) chartPayment.destroy();

        const categories = Object.keys(catTotals || {});
        if (categories.length > 0) {
            chartCategory = new Chart(ctxCat, {
                type: 'doughnut',
                data: {
                    labels: categories,
                    datasets: [{
                        data: Object.values(catTotals),
                        backgroundColor: ['#1D4ED8', '#10b981', '#d97706', '#dc2626', '#141413', '#0284c7', '#4b5563'],
                        borderWidth: 0
                    }]
                },
                options: {
                    cutout: '65%',
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { weight: 'bold' } } } }
                }
            });
        }

        const channels = extractPaymentChannelsVES(methodTotals);
        chartPayment = new Chart(ctxPay, {
            type: 'bar',
            data: {
                labels: channels.labels,
                datasets: [{
                    label: 'Ventas (VES)',
                    data: channels.values,
                    backgroundColor: ['#10b981', '#1D4ED8', '#0284c7', '#141413', '#4b5563', '#d97706'],
                    borderRadius: 4
                }]
            },
            options: {
                responsive: true,
                plugins: { legend: { display: false } },
                scales: {
                    y: { beginAtZero: true, grid: { display: false } },
                    x: { grid: { display: false } }
                }
            }
        });
    }

    const api = {
        renderAnalyticsCharts,
        renderInternalCharts,
        extractPaymentChannelsVES
    };

    if (root) root.Charts = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
