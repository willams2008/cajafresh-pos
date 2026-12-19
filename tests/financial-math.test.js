/**
 * Suite Unitaria para Motor Matemático Financiero (src/modules/financial-math.js)
 */

const FinancialMath = require('../src/modules/financial-math');

describe('src/modules/financial-math.js — Corte Z, Conversión Multimoneda y Arqueo', () => {
    const settings = { exchangeRate: 45, euroRate: 50 };

    test('excluye ventas anuladas (voided/cancelled) del Corte Z', () => {
        const totals = FinancialMath.calcCierreTotals([
            { id: '1', status: 'paid', method: 'cash-usd', totalUSD: 25, totalVES: 1125 },
            { id: '2', status: 'voided', method: 'cash-usd', totalUSD: 100, totalVES: 4500 },
            { id: '3', voided: true, method: 'pago-movil', totalUSD: 40, totalVES: 1800 }
        ], settings);

        expect(totals.txCount).toBe(1);
        expect(totals.usd).toBe(25);
        expect(totals.pm).toBe(0);
        expect(totals.totalUSD).toBe(25);
        expect(totals.totalVES).toBe(1125); // Incluye USD convertido a Bs (25 * 45)
    });

    test('incluye USD convertido en totalVES y EUR convertido por tasa cruzada (euroRate / exchangeRate) en totalUSD', () => {
        const totals = FinancialMath.calcCierreTotals([
            { id: '1', status: 'paid', method: 'cash-usd', totalUSD: 10, totalVES: 450 },
            { id: '2', status: 'paid', method: 'cash-eur', totalEUR: 9, totalVES: 450 } // 9 EUR * 50 = 450 Bs = $10 USD
        ], settings);

        expect(totals.usd).toBe(10);
        expect(totals.eur).toBe(9);
        expect(totals.totalVES).toBe(900); // (10 * 45) + (9 * 50)
        expect(totals.totalUSD).toBe(20);  // 10 + (450 / 45)
    });

    test('soporta alias de pagos mixtos (amountUSD/usdAmount, pm-ves/pago-movil, transfer-ves/transfer) y créditos parciales', () => {
        const totals = FinancialMath.calcCierreTotals([
            {
                id: 'mix1',
                status: 'pending',
                totalUSD: 30,
                payments: [
                    { method: 'cash-usd', amountUSD: 10 },
                    { method: 'pm-ves', amountVES: 450 } // $10
                ]
            },
            {
                id: 'tr1',
                status: 'paid',
                method: 'transfer-ves',
                totalUSD: 5,
                totalVES: 225
            }
        ], settings);

        expect(totals.txCount).toBe(2);
        expect(totals.usd).toBe(10);
        expect(totals.pm).toBe(450);
        expect(totals.transfer).toBe(225);
        expect(totals.creditTotalUSD).toBe(10); // $30 - ($10 + $10)
    });

    test('convertCurrency convierte con precisión entre USD, VES y EUR en cualquier dirección', () => {
        expect(FinancialMath.convertCurrency(10, 'USD', 'VES', settings)).toBe(450);
        expect(FinancialMath.convertCurrency(450, 'VES', 'EUR', settings)).toBe(9);
        expect(FinancialMath.convertCurrency(9, 'EUR', 'USD', settings)).toBe(10);
        expect(FinancialMath.roundMoney(0.1 + 0.2)).toBe(0.3);
    });

    test('calcCashCountDifferences calcula sobrantes y faltantes exactos por canal', () => {
        const diffs = FinancialMath.calcCashCountDifferences(
            { usd: 50, ves: 900, pm: 1800, card: 450 },
            { usd: 48.5, ves: 910, pm: 1800, card: 450 }
        );
        expect(diffs).toEqual({
            diffUSD: -1.5,
            diffVES: 10,
            diffPM: 0,
            diffCard: 0
        });
    });

    test('package.json define productName Caja Fresh POS y excluye archivos internos/dev del empaquetado ASAR', () => {
        const pkg = require('../package.json');
        expect(pkg.build.productName).toBe('Caja Fresh POS');
        expect(pkg.author).toBe('Caja Fresh');
        expect(pkg.build.files).toEqual(expect.arrayContaining([
            '!AI_HANDOFF.md',
            '!AI_PC2_REPORT.md',
            '!*.sql',
            '!*.gs',
            '!tests/**/*',
            '!.env*'
        ]));
    });
});
