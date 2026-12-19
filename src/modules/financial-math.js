/**
 * src/modules/financial-math.js
 * Motor matemático financiero determinista para Caja Fresh POS:
 * - Redondeo monetario exacto (2 decimales sin deriva IEEE-754)
 * - Conversión cruzada USD <-> Bs (VES) <-> EUR
 * - Cálculo de Corte Z / Cierre de Caja (excluyendo ventas anuladas,
 *   desempacando pagos mixtos y convirtiendo USD/EUR/VES consistentemente)
 * - Cálculo de diferencias de arqueo físico vs esperado
 */

(function (root) {
    'use strict';

    function roundMoney(value) {
        const n = Number(value);
        if (!Number.isFinite(n)) return 0;
        return Math.round((n + Number.EPSILON) * 100) / 100;
    }

    function isActiveSale(sale) {
        if (!sale || typeof sale !== 'object') return false;
        if (sale.voided === true || sale.cancelled === true) return false;
        const st = String(sale.status || '').toLowerCase().trim();
        return st !== 'voided' && st !== 'void' && st !== 'cancelled' && st !== 'canceled' && st !== 'anulada';
    }

    function normalizeMethod(method) {
        const m = String(method || '').toLowerCase().trim();
        if (m === 'cash-usd' || m === 'usd' || m === 'efectivo_usd') return 'cash-usd';
        if (m === 'cash-ves' || m === 'ves' || m === 'bs' || m === 'efectivo_bs') return 'cash-ves';
        if (m === 'cash-eur' || m === 'eur' || m === 'efectivo_eur') return 'cash-eur';
        if (m === 'card-ves' || m === 'card' || m === 'punto' || m === 'pos' || m === 'punto_bs') return 'card-ves';
        if (m === 'pago-movil' || m === 'pm-ves' || m === 'pagomovil' || m === 'pago_movil') return 'pago-movil';
        if (m === 'transfer' || m === 'transfer-ves' || m === 'transferencia') return 'transfer';
        if (m === 'credito' || m === 'crédito' || m === 'credit' || m === 'fiado') return 'credito';
        return m;
    }

    function resolveRates(settings) {
        const s = settings || {};
        const er = Number(s.exchangeRate || s.dollarRate) > 0 ? Number(s.exchangeRate || s.dollarRate) : 36.5;
        const eurRate = Number(s.euroRate) > 0 ? Number(s.euroRate) : er;
        return { exchangeRate: er, euroRate: eurRate };
    }

    function convertCurrency(amount, fromCurrency, toCurrency, settings) {
        const val = Number(amount);
        if (!Number.isFinite(val) || val === 0) return 0;
        const from = String(fromCurrency || 'USD').toUpperCase();
        const to = String(toCurrency || 'USD').toUpperCase();
        if (from === to) return roundMoney(val);

        const { exchangeRate: er, euroRate: eur } = resolveRates(settings);
        let inVES = 0;
        if (from === 'VES' || from === 'BS') inVES = val;
        else if (from === 'EUR') inVES = val * eur;
        else inVES = val * er; // USD

        if (to === 'VES' || to === 'BS') return roundMoney(inVES);
        if (to === 'EUR') return roundMoney(inVES / eur);
        return roundMoney(inVES / er); // USD
    }

    function calcCierreTotals(salesList, settings) {
        const sales = Array.isArray(salesList) ? salesList : [];
        const { exchangeRate: er, euroRate } = resolveRates(settings);

        let usd = 0;
        let ves = 0;
        let eur = 0;
        let card = 0;
        let pm = 0;
        let transfer = 0;
        let txCount = 0;
        let creditTotalUSD = 0;

        sales.forEach(s => {
            if (!isActiveSale(s)) return;
            const saleRate = Number(s.exchangeRate) > 0 ? Number(s.exchangeRate) : er;
            const saleEurRate = Number(s.euroRate) > 0 ? Number(s.euroRate) : euroRate;

            if (s.payments) {
                try {
                    const payments = typeof s.payments === 'string' ? JSON.parse(s.payments) : s.payments;
                    if (Array.isArray(payments) && payments.length > 0) {
                        txCount++;
                        let totalPaidUSD = 0;

                        payments.forEach(p => {
                            if (!p) return;
                            const m = normalizeMethod(p.method);
                            const rawUSD = Number(p.usdAmount ?? p.amountUSD ?? 0) || 0;
                            const rawVES = Number(p.vesAmount ?? p.amountVES ?? 0) || 0;
                            const rawEUR = Number(p.eurAmount ?? p.amountEUR ?? 0) || 0;

                            const pUSD = rawUSD > 0
                                ? rawUSD
                                : (rawEUR > 0 ? (rawEUR * saleEurRate) / saleRate : (rawVES > 0 ? rawVES / saleRate : 0));
                            const pVES = rawVES > 0
                                ? rawVES
                                : (rawEUR > 0 ? rawEUR * saleEurRate : pUSD * saleRate);
                            const pEUR = rawEUR > 0
                                ? rawEUR
                                : (pVES > 0 ? pVES / saleEurRate : 0);

                            if (m === 'credito') {
                                creditTotalUSD += pUSD;
                                return;
                            }

                            totalPaidUSD += pUSD;

                            if (m === 'cash-usd') usd += pUSD;
                            else if (m === 'cash-ves') ves += pVES;
                            else if (m === 'cash-eur') eur += pEUR;
                            else if (m === 'card-ves') card += pVES;
                            else if (m === 'pago-movil') pm += pVES;
                            else if (m === 'transfer') transfer += pVES;
                        });

                        if (String(s.status || '').toLowerCase() === 'pending') {
                            const remainingUSD = Math.max(0, (Number(s.totalUSD ?? s.total_usd ?? s.total) || 0) - totalPaidUSD);
                            creditTotalUSD += remainingUSD;
                        }
                        return;
                    }
                } catch (_) {}
            }

            const normMethod = normalizeMethod(s.method);
            if (String(s.status || '').toLowerCase() === 'pending' || normMethod === 'credito') {
                creditTotalUSD += Number(s.totalUSD ?? s.total_usd ?? s.total) || 0;
                return;
            }

            txCount++;
            const sUSD = Number(s.totalUSD ?? s.total_usd ?? s.total) || 0;
            const sVES = Number(s.totalVES) || (sUSD * saleRate);
            const sEUR = Number(s.totalEUR) || (sVES / saleEurRate);

            if (normMethod === 'cash-usd') usd += sUSD;
            else if (normMethod === 'cash-ves') ves += sVES;
            else if (normMethod === 'cash-eur') eur += sEUR;
            else if (normMethod === 'card-ves') card += sVES;
            else if (normMethod === 'pago-movil') pm += sVES;
            else if (normMethod === 'transfer') transfer += sVES;
        });

        const eurInVES = eur * euroRate;
        const eurInUSD = eurInVES / er;
        const totalUSD = roundMoney(usd + ((ves + card + pm + transfer) / er) + eurInUSD);
        const totalVES = roundMoney((usd * er) + ves + card + pm + transfer + eurInVES);

        return {
            usd: roundMoney(usd),
            ves: roundMoney(ves),
            eur: roundMoney(eur),
            card: roundMoney(card),
            pm: roundMoney(pm),
            transfer: roundMoney(transfer),
            creditTotalUSD: roundMoney(creditTotalUSD),
            totalUSD,
            totalVES,
            txCount
        };
    }

    function calcCashCountDifferences(totals, counted) {
        const t = totals || {};
        const c = counted || {};
        return {
            diffUSD: roundMoney((Number(c.usd) || 0) - (Number(t.usd) || 0)),
            diffVES: roundMoney((Number(c.ves) || 0) - (Number(t.ves) || 0)),
            diffPM: roundMoney((Number(c.pm) || 0) - (Number(t.pm) || 0)),
            diffCard: roundMoney((Number(c.card) || 0) - (Number(t.card) || 0))
        };
    }

    const api = {
        roundMoney,
        isActiveSale,
        normalizeMethod,
        resolveRates,
        convertCurrency,
        calcCierreTotals,
        calcCashCountDifferences
    };

    if (root) root.FinancialMath = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
