/**
 * Statistics Module
 * Renderizado de KPIs y analíticas del negocio (Dashboard de Rendimientos)
 * con soporte multimoneda (USD / Bs / EUR), pagos mixtos y exclusión de anuladas.
 */

(function (root) {
    'use strict';

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function isActiveSale(sale) {
        if (!sale || typeof sale !== 'object') return false;
        if (sale.voided === true || sale.cancelled === true) return false;
        const st = String(sale.status || '').toLowerCase();
        return st !== 'voided' && st !== 'void' && st !== 'cancelled' && st !== 'canceled' && st !== 'anulada';
    }

    function normalizePaymentMethod(method) {
        const m = String(method || 'other').toLowerCase().trim();
        if (m === 'cash-usd' || m === 'usd' || m === 'efectivo_usd') return 'cash-usd';
        if (m === 'cash-ves' || m === 'ves' || m === 'bs' || m === 'efectivo_bs') return 'cash-ves';
        if (m === 'cash-eur' || m === 'eur' || m === 'efectivo_eur') return 'cash-eur';
        if (m === 'card-ves' || m === 'card' || m === 'punto' || m === 'pos' || m === 'punto_bs') return 'card-ves';
        if (m === 'pago-movil' || m === 'pm-ves' || m === 'pagomovil' || m === 'pago_movil') return 'pago-movil';
        if (m === 'transfer-ves' || m === 'transfer' || m === 'transferencia') return 'transfer-ves';
        if (m === 'credito' || m === 'credit' || m === 'fiado') return 'credito';
        return m || 'other';
    }

    function computeMetrics(input) {
        const cfg = input || {};
        const products = Array.isArray(cfg.products) ? cfg.products : [];
        const rawSales = Array.isArray(cfg.sales) ? cfg.sales : [];
        const sales = rawSales.filter(isActiveSale);
        const dailyHistory = Array.isArray(cfg.dailyHistory) ? cfg.dailyHistory : [];
        const expenses = Array.isArray(cfg.expenses) ? cfg.expenses : [];
        const settings = cfg.settings || {};

        const exchangeRate = Number(settings.exchangeRate || settings.dollarRate) > 0
            ? Number(settings.exchangeRate || settings.dollarRate)
            : 1;
        const euroRate = Number(settings.euroRate) > 0
            ? Number(settings.euroRate)
            : exchangeRate;

        // 1. Valor de inventario a costo
        const inventoryValue = products.reduce(
            (acc, p) => acc + ((Number(p && p.stock) || 0) * (Number(p && (p.costPrice ?? p.cost)) || 0)),
            0
        );

        // 2. Utilidad histórica + día actual (excluyendo ventas anuladas)
        const totalProfitHistory = dailyHistory.reduce((acc, d) => acc + (Number(d && d.profitUSD) || 0), 0);

        let currDayProfit = 0;
        let daySales = 0;
        const prodStats = {};
        const catTotals = {};
        const methodTotals = {
            'cash-usd': 0,
            'cash-ves': 0,
            'cash-eur': 0,
            'pago-movil': 0,
            'card-ves': 0,
            'transfer-ves': 0,
            'credito': 0
        };

        sales.forEach(s => {
            const saleRate = Number(s.exchangeRate) > 0 ? Number(s.exchangeRate) : exchangeRate;
            let saleUSD = Number(s.totalUSD ?? s.total_usd ?? s.total) || 0;
            if (saleUSD === 0 && Number(s.totalVES) > 0 && saleRate > 0) {
                saleUSD = Number(s.totalVES) / saleRate;
            }
            const saleVES = Number(s.totalVES) > 0 ? Number(s.totalVES) : (saleUSD * saleRate);
            daySales += saleUSD;

            let saleCost = Number(s.totalCostUSD) || 0;
            if (saleCost === 0 && Array.isArray(s.items)) {
                saleCost = s.items.reduce((accItem, item) => {
                    const prod = products.find(p => p.id === item.id || p.id === item.parentId);
                    return accItem + ((Number(prod && (prod.costPrice ?? prod.cost)) || 0) * (Number(item.qty) || 0));
                }, 0);
            }
            currDayProfit += (saleUSD - saleCost);

            // Desglose por método en VES (desempaca pagos mixtos en array o JSON string y soporta alias)
            let parsedPayments = s.payments;
            if (typeof parsedPayments === 'string') {
                try { parsedPayments = JSON.parse(parsedPayments); } catch (_) { parsedPayments = null; }
            }
            if (Array.isArray(parsedPayments) && parsedPayments.length > 0) {
                parsedPayments.forEach(part => {
                    if (!part) return;
                    const norm = normalizePaymentMethod(part.method);
                    let partVES = Number(part.vesAmount ?? part.amountVES) || 0;
                    const partEUR = Number(part.eurAmount ?? part.amountEUR) || 0;
                    const partUSD = Number(part.usdAmount ?? part.amountUSD ?? part.amount) || 0;
                    if (partVES === 0) {
                        if (partEUR > 0) {
                            partVES = partEUR * euroRate;
                        } else if (partUSD > 0) {
                            partVES = partUSD * saleRate;
                        }
                    }
                    methodTotals[norm] = (methodTotals[norm] || 0) + partVES;
                });
            } else {
                const norm = normalizePaymentMethod(s.method);
                methodTotals[norm] = (methodTotals[norm] || 0) + saleVES;
            }

            if (!Array.isArray(s.items)) return;
            s.items.forEach(i => {
                const key = i.parentId || i.id || i.name || 'item';
                const prod = products.find(p => p.id === i.id || p.id === i.parentId);
                const cost = Number(i.costPrice ?? (prod && (prod.costPrice ?? prod.cost))) || 0;
                const itemPriceUSD = Number(i.unitPriceUSD ?? i.priceUSD ?? i.price) || 0;
                const itemQty = Number(i.qty) || 0;

                if (!prodStats[key]) {
                    prodStats[key] = { id: key, name: (prod && prod.name) || i.name || 'Producto', qty: 0, profit: 0, cost: cost };
                }
                prodStats[key].qty += itemQty;
                prodStats[key].profit += (itemPriceUSD - cost) * itemQty;
                prodStats[key].cost = cost;

                const catName = i.category || (prod && prod.category) || 'General';
                const itemVES = Number(i.unitPriceVES) > 0
                    ? (Number(i.unitPriceVES) * itemQty)
                    : (itemPriceUSD * saleRate * itemQty);
                catTotals[catName] = (catTotals[catName] || 0) + itemVES;
            });
        });

        const totalSalesHistory = dailyHistory.reduce((acc, d) => acc + (Number(d && d.salesUSD) || 0), 0);
        const totalSalesAll = totalSalesHistory + daySales;
        const totalProfitAll = totalProfitHistory + currDayProfit;
        const avgMargin = totalSalesAll > 0 ? (totalProfitAll / totalSalesAll) * 100 : 0;

        const ranking = Object.values(prodStats)
            .sort((a, b) => b.profit - a.profit)
            .slice(0, 5);

        const totalExpensesUSD = expenses.reduce((acc, e) => {
            if (Number(e && e.amountUSD) > 0) return acc + Number(e.amountUSD);
            if (Number(e && e.amountEUR) > 0) return acc + (Number(e.amountEUR) * (euroRate / exchangeRate));
            if (Number(e && e.amountVES) > 0) return acc + (Number(e.amountVES) / exchangeRate);
            return acc;
        }, 0);

        const avgMarginRate = (!Number.isFinite(avgMargin) || avgMargin <= 0) ? 0.3 : (avgMargin / 100);
        const breakEvenSales = totalExpensesUSD / (avgMarginRate > 0 ? avgMarginRate : 0.01);
        const bePercent = breakEvenSales > 0 ? Math.min(100, (daySales / breakEvenSales) * 100) : 100;

        const daysInMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
        const history7 = dailyHistory.slice(-7);
        const totalRecentSales = history7.reduce((acc, d) => acc + (Number(d && d.salesUSD) || 0), 0) + daySales;
        const daysCount = (history7.length + (daySales > 0 ? 1 : 0)) || 1;
        const avgDailySales = totalRecentSales / daysCount;
        const projectedSales = (Number.isFinite(avgDailySales) ? avgDailySales : 0) * daysInMonth;

        const avgDailyItemsCost = history7.length
            ? history7.reduce((acc, d) => acc + ((Number(d.salesUSD) || 0) - (Number(d.profitUSD) || 0)), 0) / history7.length
            : (daySales * 0.7);
        const runwayDays = avgDailyItemsCost > 0 ? (inventoryValue / avgDailyItemsCost) : (inventoryValue > 0 ? 999 : 0);

        const lastSnapshot = dailyHistory.length > 0 ? dailyHistory[dailyHistory.length - 1] : null;
        const currentRate = Number(settings.exchangeRate || settings.dollarRate) || 0;
        const prevRate = lastSnapshot && Number(lastSnapshot.exchangeRate) > 0 ? Number(lastSnapshot.exchangeRate) : currentRate;
        const rateDiff = currentRate > 0 ? (currentRate - prevRate) : 0;
        const rateLossPercent = (currentRate > 0 && rateDiff > 0) ? ((rateDiff / currentRate) * 100) : 0;

        return {
            activeSalesCount: sales.length,
            inventoryValue,
            totalProfitHistory,
            currDayProfit,
            totalProfitAll,
            daySales,
            totalSalesAll,
            avgMargin: Number.isFinite(avgMargin) ? avgMargin : 0,
            ranking,
            prodStats,
            catTotals,
            methodTotals,
            totalExpensesUSD,
            breakEvenSales,
            bePercent: Number.isFinite(bePercent) ? bePercent : 0,
            avgDailySales,
            projectedSales,
            runwayDays,
            rateDiff,
            rateLossPercent
        };
    }

    function sendBusinessAlert(message) {
        if (typeof localStorage === 'undefined' || typeof window === 'undefined') return;
        const rawPhone = localStorage.getItem('boss_phone') || (window.settings && window.settings.bossPhone) || '';
        const phone = window.normalizeVEPhone ? window.normalizeVEPhone(rawPhone) : rawPhone;
        if (!phone) return;

        if (window.electronAPI && window.electronAPI.sendWhatsAppBackground) {
            window.electronAPI.sendWhatsAppBackground(phone, message)
                .then(() => console.log('[BI-ALERT] Notificación enviada'))
                .catch(err => console.error('[BI-ALERT] Error enviando notification', err));
        }
    }

    function renderAnalytics() {
        if (typeof document === 'undefined' || typeof window === 'undefined') return null;

        const products = window.products || [];
        const sales = window.sales || [];
        const dailyHistory = window.dailyHistory || [];
        const expenses = window.expenses || [];
        const settings = window.settings || {};
        const formatUSD = window.formatUSD || (val => '$' + Number(val || 0).toFixed(2));

        const m = computeMetrics({ products, sales, dailyHistory, expenses, settings });

        const valEl = document.getElementById('ana-inventory-value');
        if (valEl) valEl.textContent = formatUSD(m.inventoryValue);

        const profEl = document.getElementById('ana-total-profit');
        if (profEl) profEl.textContent = formatUSD(m.totalProfitAll);

        const margEl = document.getElementById('ana-average-margin');
        if (margEl) margEl.textContent = m.avgMargin.toFixed(1) + '%';

        const rankingBody = document.getElementById('ana-top-products-body');
        if (rankingBody) {
            rankingBody.innerHTML = m.ranking.length ? m.ranking.map(p => {
                const unitProfit = p.qty > 0 ? p.profit / p.qty : 0;
                const unitCost = p.cost;
                const margin = (unitProfit + unitCost) > 0 ? (unitProfit / (unitProfit + unitCost)) * 100 : 0;
                const safeMargin = Number.isFinite(margin) ? margin.toFixed(0) : '0';

                return `
                    <tr>
                        <td class="py-4 px-8 font-bold text-slate-700">${escapeHtml(p.name)}</td>
                        <td class="py-4 px-8 text-center font-medium text-slate-500">${p.qty}</td>
                        <td class="py-4 px-8 text-center"><span class="px-2 py-0.5 bg-emerald-50 text-emerald-600 rounded font-bold">${safeMargin}%</span></td>
                        <td class="py-4 px-8 text-right font-black text-slate-800">${formatUSD(p.profit || 0)}</td>
                    </tr>
                `;
            }).join('') : '<tr><td colspan="4" class="py-10 text-center text-slate-400 italic">No hay ventas registradas aún hoy</td></tr>';
        }

        if (window.Charts && window.Charts.renderAnalyticsCharts) {
            window.Charts.renderAnalyticsCharts(m.currDayProfit);
        }

        if (window.Charts && window.Charts.renderInternalCharts) {
            const catSrc = window._lastCatTotals && Object.keys(window._lastCatTotals).length > 0
                ? window._lastCatTotals
                : m.catTotals;
            const methodSrc = window._lastMethodTotals && Object.keys(window._lastMethodTotals).length > 0
                ? window._lastMethodTotals
                : m.methodTotals;
            window.Charts.renderInternalCharts(catSrc, methodSrc);
        }

        const beStatusEl = document.getElementById('ana-be-status');
        const bePercentEl = document.getElementById('ana-be-percent');
        const beBarEl = document.getElementById('ana-be-bar');

        if (beStatusEl) {
            if (m.totalExpensesUSD === 0) {
                beStatusEl.textContent = 'Registra gastos para calcular el punto de equilibrio';
                beStatusEl.classList.remove('text-emerald-600');
            } else if (m.daySales >= m.breakEvenSales) {
                beStatusEl.textContent = '¡Meta Alcanzada! (Ganancia neta)';
                beStatusEl.classList.add('text-emerald-600');
            } else {
                beStatusEl.textContent = `Faltan ${formatUSD(m.breakEvenSales - m.daySales)} para ser rentable hoy`;
                beStatusEl.classList.remove('text-emerald-600');
            }
        }

        const displayPercent = m.totalExpensesUSD === 0 ? 0 : m.bePercent;
        if (bePercentEl) bePercentEl.textContent = displayPercent.toFixed(0) + '%';
        if (beBarEl) beBarEl.style.width = displayPercent + '%';

        const alertKey = `be_alert_${new Date().toLocaleDateString()}`;
        if (m.totalExpensesUSD > 0 && m.daySales >= m.breakEvenSales && !localStorage.getItem(alertKey)) {
            sendBusinessAlert(`💰 *META ALCANZADA*: Hoy has superado el punto de equilibrio administrativo.\n*Ventas*: ${formatUSD(m.daySales)}\n*Status*: Operando en ganancia neta.`);
            localStorage.setItem(alertKey, 'sent');
        }

        const projEl = document.getElementById('ana-projection-value');
        if (projEl) projEl.textContent = formatUSD(m.projectedSales);

        const insightsContainer = document.getElementById('ana-insights-container');
        if (insightsContainer) {
            let insightsHTML = '';

            const slowMovers = products
                .filter(p => (Number(p.stock) || 0) > 0 && !m.prodStats[p.id])
                .sort((a, b) => ((Number(b.stock) || 0) * (Number(b.costPrice) || 0)) - ((Number(a.stock) || 0) * (Number(a.costPrice) || 0)))
                .slice(0, 2);
            const totalDeadValue = slowMovers.reduce((acc, p) => acc + ((Number(p.stock) || 0) * (Number(p.costPrice) || 0)), 0);

            if (slowMovers.length > 0 && totalDeadValue > 0) {
                insightsHTML += `
                    <div class="flex gap-4 animate-fadeIn">
                        <div class="w-10 h-10 shrink-0 bg-rose-500/20 rounded-xl flex items-center justify-center text-rose-400">
                            <i class="fas fa-exclamation-triangle"></i>
                        </div>
                        <div>
                            <p class="text-xs font-bold text-rose-300 mb-1">Capital Muerto Detectado</p>
                            <p class="text-[10px] text-slate-400 leading-relaxed">
                                Tienes <b>${formatUSD(totalDeadValue)}</b> atrapados en stock que no se mueve hoy.
                                Específicamente: ${slowMovers.map(p => `<b>${escapeHtml(p.name)}</b> (x${Number(p.stock) || 0})`).join(' y ')}.
                            </p>
                        </div>
                    </div>
                `;
            }

            if (m.totalExpensesUSD > 0 && m.currDayProfit > 0) {
                const expenseRatio = (m.totalExpensesUSD / m.currDayProfit) * 100;
                if (expenseRatio > 50) {
                    insightsHTML += `
                        <div class="flex gap-4 animate-fadeIn">
                            <div class="w-10 h-10 shrink-0 bg-amber-500/20 rounded-xl flex items-center justify-center text-amber-400">
                                <i class="fas fa-wallet"></i>
                            </div>
                            <div>
                                <p class="text-xs font-bold text-amber-300 mb-1">Alerta de Gastos</p>
                                <p class="text-[10px] text-slate-400 leading-relaxed">
                                    Los gastos de hoy (<b>${formatUSD(m.totalExpensesUSD)}</b>) consumen el <b>${expenseRatio.toFixed(0)}%</b> de tu utilidad.
                                    Considera optimizar costos operativos.
                                </p>
                            </div>
                        </div>
                    `;
                }
            }

            if (m.daySales > m.avgDailySales * 1.05) {
                const growthDiff = m.daySales - m.avgDailySales;
                insightsHTML += `
                    <div class="flex gap-4 animate-fadeIn">
                        <div class="w-10 h-10 shrink-0 bg-emerald-500/20 rounded-xl flex items-center justify-center text-emerald-400">
                            <i class="fas fa-rocket"></i>
                        </div>
                        <div>
                            <p class="text-xs font-bold text-emerald-300 mb-1">Crecimiento Detectado</p>
                            <p class="text-[10px] text-slate-400 leading-relaxed">
                                ¡Gran jornada! Estás vendiendo <b>${formatUSD(growthDiff)}</b> más que tu promedio diario habitual.
                            </p>
                        </div>
                    </div>
                `;
            }

            insightsContainer.innerHTML = insightsHTML || '<p class="text-xs text-slate-500 italic text-center">Analizando datos... No hay alertas críticas hoy.</p>';
        }

        const replenishEl = document.getElementById('ana-replenish-advice');
        if (replenishEl) {
            const safeReinvest = Math.max(0, m.currDayProfit * 0.7);
            replenishEl.textContent = `Puedes reinvertir hasta ${formatUSD(safeReinvest)} en mercancía manteniendo el flujo de caja estable.`;
        }

        const runwayEl = document.getElementById('ana-inventory-runway');
        if (runwayEl) {
            runwayEl.textContent = `${m.runwayDays.toFixed(0)} días de stock`;
            runwayEl.className = m.runwayDays < 5
                ? 'px-2 py-0.5 bg-rose-50 text-rose-700 text-[10px] font-black rounded-lg border border-rose-100 animate-pulse'
                : 'px-2 py-0.5 bg-brand-50 text-brand-700 text-[10px] font-black rounded-lg border border-brand-100';
        }

        const lastSnapshot = dailyHistory[dailyHistory.length - 1];
        const resEl = document.getElementById('ana-rate-resilience');
        if (resEl && lastSnapshot) {
            resEl.classList.remove('hidden');
            if (m.rateDiff > 0.5 && m.rateLossPercent > 0) {
                resEl.textContent = 'ALERTA TASA 📉';
                resEl.className = 'text-[9px] font-black uppercase tracking-tighter px-1.5 py-0.5 rounded-md border bg-rose-500 text-white border-rose-600 animate-bounce';

                if (insightsContainer) {
                    insightsContainer.innerHTML += `
                        <div class="flex gap-4 animate-fadeIn">
                            <div class="w-10 h-10 shrink-0 bg-rose-500/10 rounded-xl flex items-center justify-center text-rose-500">
                                <i class="fas fa-chart-line"></i>
                            </div>
                            <div>
                                <p class="text-xs font-bold text-rose-300 mb-1">Riesgo de Reposición</p>
                                <p class="text-[10px] text-slate-400 leading-relaxed">La tasa subió un ${m.rateLossPercent.toFixed(1)}%. Tu utilidad real es menor a la nominal. Revisa precios de costo.</p>
                            </div>
                        </div>
                    `;
                }
            } else {
                resEl.textContent = 'TASA ESTABLE 📈';
                resEl.className = 'text-[9px] font-black uppercase tracking-tighter px-1.5 py-0.5 rounded-md border bg-emerald-500/20 text-emerald-400 border-emerald-500/30';
            }
        }

        if (m.runwayDays < 3 && m.inventoryValue > 0 && insightsContainer) {
            insightsContainer.innerHTML += `
                <div class="flex gap-4 animate-fadeIn">
                    <div class="w-10 h-10 shrink-0 bg-brand-500/20 rounded-xl flex items-center justify-center text-brand-400">
                        <i class="fas fa-truck-loading"></i>
                    </div>
                    <div>
                        <p class="text-xs font-bold text-brand-300 mb-1">Reabastecimiento Crítico</p>
                        <p class="text-[10px] text-slate-400 leading-relaxed">Tu inventario se agotará en menos de 3 días al ritmo actual de ventas.</p>
                    </div>
                </div>
            `;
        }

        return m;
    }

    const api = {
        renderAnalytics,
        computeMetrics,
        isActiveSale,
        normalizePaymentMethod
    };

    if (root) root.Statistics = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
