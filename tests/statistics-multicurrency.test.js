/**
 * Suite Unitaria Multimoneda, Analítica, Cuadre Físico vs Bancario, Multi-Orden y Calculadora
 */

const Statistics = require('../src/modules/statistics');
const Charts = require('../src/modules/charts');
const Reports = require('../src/modules/reports');
const MultiOrder = require('../src/features/multi-orden');
const POSCalculator = require('../src/features/calculadora');

describe('Statistics, Charts & Reports — Consistencia Multimoneda (USD / Bs / EUR)', () => {
    test('Statistics.computeMetrics excluye ventas anuladas (voided/cancelled) de ventas, utilidad y ranking', () => {
        const res = Statistics.computeMetrics({
            products: [
                { id: 'p1', name: 'Harina PAN', stock: 20, costPrice: 1.0, category: 'Víveres' }
            ],
            sales: [
                {
                    id: 's_ok',
                    status: 'paid',
                    totalUSD: 10,
                    totalVES: 450,
                    exchangeRate: 45,
                    method: 'pm-ves',
                    items: [{ id: 'p1', name: 'Harina PAN', qty: 5, unitPriceUSD: 2.0 }]
                },
                {
                    id: 's_void',
                    status: 'voided',
                    totalUSD: 200,
                    totalVES: 9000,
                    exchangeRate: 45,
                    method: 'cash-usd',
                    items: [{ id: 'p1', name: 'Harina PAN', qty: 100, unitPriceUSD: 2.0 }]
                }
            ],
            dailyHistory: [],
            expenses: [{ amountVES: 90 }], // 90 Bs / 45 = $2 USD
            settings: { exchangeRate: 45, euroRate: 50 }
        });

        expect(res.activeSalesCount).toBe(1);
        expect(res.daySales).toBeCloseTo(10, 2);
        expect(res.currDayProfit).toBeCloseTo(5, 2); // $10 - (5 * $1)
        expect(res.ranking[0].qty).toBe(5);
        expect(res.totalExpensesUSD).toBeCloseTo(2, 2);
        expect(res.methodTotals['pago-movil']).toBeCloseTo(450, 2);
        expect(res.methodTotals['cash-usd']).toBe(0);
    });

    test('Statistics.computeMetrics desempaca pagos mixtos (USD + Pago Móvil + EUR) y resuelve variantes por parentId', () => {
        const res = Statistics.computeMetrics({
            products: [
                { id: 'parent_1', name: 'Refresco 2L', stock: 12, costPrice: 1.2, category: 'Bebidas' }
            ],
            sales: [
                {
                    id: 's_mix',
                    status: 'paid',
                    totalUSD: 10,
                    totalVES: 450,
                    exchangeRate: 45,
                    method: 'mixed',
                    payments: [
                        { method: 'cash-usd', amountUSD: 4 },
                        { method: 'pm-ves', amountVES: 180 },
                        { method: 'cash-eur', amountEUR: 2 } // 2 EUR * 50 = 100 Bs
                    ],
                    items: [
                        { id: 'parent_1_cola', parentId: 'parent_1', name: 'Refresco 2L (Cola)', qty: 5, unitPriceUSD: 2.0 }
                    ]
                }
            ],
            dailyHistory: [{ date: '2026-12-18', salesUSD: 8, profitUSD: 3, exchangeRate: 0 }],
            expenses: [],
            settings: { exchangeRate: 0, euroRate: 50 } // exchangeRate 0 no debe producir NaN ni Infinity
        });

        expect(res.currDayProfit).toBeCloseTo(4.0, 2); // $10 - (5 * $1.2)
        expect(res.methodTotals['cash-usd']).toBeCloseTo(180, 2); // 4 * 45 (saleRate)
        expect(res.methodTotals['pago-movil']).toBeCloseTo(180, 2);
        expect(res.methodTotals['cash-eur']).toBeCloseTo(100, 2);
        expect(Number.isFinite(res.rateLossPercent)).toBe(true);
        expect(res.rateLossPercent).toBe(0);
    });

    test('Charts.extractPaymentChannelsVES expone los 6 canales venezolanos incluyendo Pago Móvil, EUR y Transferencia', () => {
        const ch = Charts.extractPaymentChannelsVES({
            'cash-usd': 100,
            'cash-ves': 250,
            'cash-eur': 80,
            'pm-ves': 900,
            'card-ves': 400,
            'transfer': 150
        });
        expect(ch.labels).toEqual(['Efec $', 'Efec Bs', 'Efec €', 'Pago Móvil', 'Punto Bs', 'Transf.']);
        expect(ch.values).toEqual([100, 250, 80, 900, 400, 150]);
    });

    test('Reports.showPaymentBreakdown y computeCashDifferences NO mezclan Pago Móvil ni Punto con efectivo físico Bs en gaveta', () => {
        const breakdown = Reports.showPaymentBreakdown([
            { status: 'paid', method: 'cash-ves', totalUSD: 10, totalVES: 450, exchangeRate: 45 },
            { status: 'paid', method: 'pm-ves', totalUSD: 50, totalVES: 2250, exchangeRate: 45 },
            { status: 'paid', method: 'card-ves', totalUSD: 30, totalVES: 1350, exchangeRate: 45 },
            { status: 'voided', method: 'cash-ves', totalUSD: 100, totalVES: 4500, exchangeRate: 45 }
        ], 45);

        expect(breakdown['cash-ves'].totalVES).toBe(450);
        expect(breakdown['pago-movil'].totalVES).toBe(2250);
        expect(breakdown['card-ves'].totalVES).toBe(1350);

        // Cajero tiene exactamente Bs 450 físicos en gaveta y Bs 1350 en vouchers de punto -> diferencia 0!
        const diffs = Reports.computeCashDifferences(breakdown, {
            cashUSD: 0,
            cashVES: 450,
            cardVES: 1350
        }, 45);

        expect(diffs.diffUSD).toBe(0);
        expect(diffs.diffVES).toBe(0);
        expect(diffs.diffCardVES).toBe(0);
    });

    test('MultiOrder._unitPriceUSD prioriza promoPrice activo sobre precio regular', () => {
        expect(MultiOrder._unitPriceUSD({ priceUSD: 5, promoPrice: 3.5 })).toBe(3.5);
        expect(MultiOrder._unitPriceUSD({ priceUSD: 5, promoPrice: 0 })).toBe(5);
        expect(MultiOrder._unitPriceUSD({ price: 4.25 })).toBe(4.25);
    });

    test('POSCalculator se recupera limpiamente tras división por cero ("Error") y convierte con tasa USD<->Bs', () => {
        POSCalculator.clear();
        POSCalculator.pressDigit(9);
        POSCalculator.pressOp('/');
        POSCalculator.pressDigit(0);
        POSCalculator.calculate();
        expect(POSCalculator.getDisplayValue()).toBe('Error');

        // Presionar operación o dígito después de Error no debe producir NaN
        POSCalculator.pressOp('+');
        POSCalculator.pressDigit(5);
        POSCalculator.calculate();
        expect(POSCalculator.getDisplayValue()).toBe('5');

        // Conversión directa a Bs con tasa 46.5
        POSCalculator.convertWithRate(46.5, 'usd-to-bs');
        expect(POSCalculator.getDisplayValue()).toBe('232.5');
        POSCalculator.convertWithRate(46.5, 'bs-to-usd');
        expect(POSCalculator.getDisplayValue()).toBe('5');
    });

    test('QA PC-2 fix: Statistics.computeMetrics soporta s.payments serializado como JSON string con alias usdAmount/vesAmount/eurAmount', () => {
        const res = Statistics.computeMetrics({
            products: [],
            sales: [
                {
                    id: 's_sql',
                    status: 'paid',
                    totalUSD: 15,
                    totalVES: 675,
                    exchangeRate: 45,
                    method: 'mixed',
                    payments: JSON.stringify([
                        { method: 'cash-usd', usdAmount: 5 },
                        { method: 'pago-movil', vesAmount: 450 }
                    ]),
                    items: []
                }
            ],
            dailyHistory: [],
            expenses: [],
            settings: { exchangeRate: 45, euroRate: 50 }
        });

        expect(res.methodTotals['cash-usd']).toBeCloseTo(225, 2);
        expect(res.methodTotals['pago-movil']).toBeCloseTo(450, 2);
    });
});
