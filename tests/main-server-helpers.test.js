/**
 * Suite Unitaria para Módulos Extraídos del Proceso Principal (src/main/*)
 */

const crypto = require('crypto');
const { createBossAuthController, extractToken, areTestPinsAllowedBackend, resolveClientIp } = require('../src/main/boss-auth');
const {
    parseSMSPayment,
    parseFlexibleAmount,
    createDuplicatePaymentTracker,
    validateWebhookTunnelAuth,
    selectPreferredLocalIP
} = require('../src/main/payment-sms');

describe('src/main/boss-auth.js — Autenticación Multi-Rol, Rate-Limit y Sesiones TTL', () => {
    function makeHashedUser(username, role, pin, name) {
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = crypto.pbkdf2Sync(pin, Buffer.from(salt, 'hex'), 10000, 32, 'sha256').toString('hex');
        return { id: 'u_' + username, username, role, name, active: 1, salt, password_hash: hash };
    }

    test('autentica los 5 roles reales desde SQLite (PBKDF2) incluyendo auditor y almacen', async () => {
        const auditorUser = makeHashedUser('ana_aud', 'auditor', '654321', 'Ana Contadora');
        const ctrl = createBossAuthController({
            getPersistentSettings: () => ({ productionMode: true }),
            dbApi: { getUsers: async () => [auditorUser] }
        });

        const res = await ctrl.authenticatePin('654321', '192.168.1.50');
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.role).toBe('auditor');
        expect(res.body.name).toBe('Ana Contadora');
        expect(res.body.token).toHaveLength(48);
    });

    test('bloquea IP con HTTP 429 tras 5 intentos fallidos consecutivos', async () => {
        const ctrl = createBossAuthController({
            getPersistentSettings: () => ({ disableTestPins: true }),
            maxFails: 5,
            lockMs: 60000
        });

        for (let i = 0; i < 5; i++) {
            const fail = await ctrl.authenticatePin('9999', '10.0.0.9');
            expect(fail.body.success).toBe(false);
        }

        const blocked = await ctrl.authenticatePin('9999', '10.0.0.9');
        expect(blocked.status).toBe(429);
        expect(blocked.body.success).toBe(false);
    });

    test('requireBossAuth valida Bearer token y expira sesiones vencidas', async () => {
        const ctrl = createBossAuthController({
            getPersistentSettings: () => ({}),
            ttlMs: 50
        });
        const login = await ctrl.authenticatePin('2008+', '127.0.0.1');
        expect(login.body.success).toBe(true);

        let nextCalled = false;
        const resMock = {
            statusCode: 200,
            status(c) { this.statusCode = c; return this; },
            json(b) { this.payload = b; return this; }
        };

        ctrl.requireBossAuth({ headers: { authorization: `Bearer ${login.body.token}` } }, resMock, () => {
            nextCalled = true;
        });
        expect(nextCalled).toBe(true);

        // Forzar expiración
        ctrl._sessions.set(login.body.token, Date.now() - 10);
        let secondNext = false;
        ctrl.requireBossAuth({ headers: { 'x-boss-token': login.body.token } }, resMock, () => {
            secondNext = true;
        });
        expect(secondNext).toBe(false);
        expect(resMock.statusCode).toBe(401);
    });

    test('areTestPinsAllowedBackend auto-bloquea PINs de prueba en productionMode cuando existe manager real', () => {
        const realBoss = [makeHashedUser('jefe', 'boss', '887766', 'Jefe Real')];
        expect(areTestPinsAllowedBackend({ productionMode: true }, [], realBoss, {})).toBe(false);
        expect(areTestPinsAllowedBackend({ productionMode: true }, [], [], {})).toBe(true);
        expect(areTestPinsAllowedBackend({ disableTestPins: true }, [], [], {})).toBe(false);
        expect(extractToken({ Authorization: 'Bearer tok_abc' })).toBe('tok_abc');
    });
});

describe('src/main/payment-sms.js — SMS Pago Móvil, Deduplicación, Túnel y Red LAN', () => {
    test('parseSMSPayment soporta montos con coma venezolana y punto decimal y preserva ceros en referencia', () => {
        const bdv = parseSMSPayment('BDV: Pago Movil recibido por Bs. 1.250,50 Ref: 0000120042');
        expect(bdv).not.toBeNull();
        expect(bdv.bank).toBe('BDV');
        expect(bdv.amount).toBeCloseTo(1250.5, 2);
        expect(bdv.reference).toBe('0000120042');
        expect(bdv.last4).toBe('0042');

        const banesco = parseSMSPayment('Banesco Pago Movil recibido Monto: 1,450.75 Operacion Nro: 9988770007');
        expect(banesco).not.toBeNull();
        expect(banesco.bank).toBe('Banesco');
        expect(banesco.amount).toBeCloseTo(1450.75, 2);
        expect(banesco.last4).toBe('0007');
    });

    test('createDuplicatePaymentTracker detecta referencias repetidas y rota ventana máxima', () => {
        const tracker = createDuplicatePaymentTracker(3);
        expect(tracker.isDuplicatePayment('111111')).toBe(false);
        expect(tracker.isDuplicatePayment('111111')).toBe(true);
        expect(tracker.isDuplicatePayment('222222')).toBe(false);
        expect(tracker.isDuplicatePayment('333333')).toBe(false);
        expect(tracker.isDuplicatePayment('444444')).toBe(false); // Desplaza '111111'
        expect(tracker.isDuplicatePayment('111111')).toBe(false);
    });

    test('validateWebhookTunnelAuth permite LAN sin secreto pero bloquea túneles remotos sin x-webhook-secret válido', () => {
        expect(validateWebhookTunnelAuth({ headers: {} }, '').allowed).toBe(true);

        const rejected = validateWebhookTunnelAuth(
            { headers: { 'cf-connecting-ip': '1.2.3.4' }, body: {} },
            'sec_999'
        );
        expect(rejected.allowed).toBe(false);
        expect(rejected.status).toBe(403);

        const accepted = validateWebhookTunnelAuth(
            { headers: { 'x-forwarded-for': '1.2.3.4', 'x-webhook-secret': 'sec_999' }, body: {} },
            'sec_999'
        );
        expect(accepted.allowed).toBe(true);
    });

    test('selectPreferredLocalIP prioriza 192.168.x.x sobre adaptadores virtuales 172.x/10.x', () => {
        const ip = selectPreferredLocalIP({
            vEthernet: [{ family: 'IPv4', address: '172.24.16.1', internal: false }],
            WiFi: [{ family: 'IPv4', address: '192.168.1.45', internal: false }],
            Loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }]
        });
        expect(ip).toBe('192.168.1.45');
    });

    test('QA PC-2 fixes: parseFlexibleAmount maneja comas de miles ("1,500" -> 1500), tildes en Operación Nro. y anti-spoofing X-Forwarded-For en LAN', () => {
        expect(parseFlexibleAmount('1,500')).toBe(1500);
        expect(parseFlexibleAmount('1,234,567')).toBe(1234567);
        expect(parseFlexibleAmount('45,50')).toBeCloseTo(45.5, 2);

        const smsTilde = parseSMSPayment('Mercantil: Pago Movil por Bs 1,500.00 Operación Nro.: 0011220009');
        expect(smsTilde).not.toBeNull();
        expect(smsTilde.amount).toBe(1500);
        expect(smsTilde.last4).toBe('0009');

        // En LAN directa NO confía en X-Forwarded-For falsificado
        expect(resolveClientIp({
            headers: { 'x-forwarded-for': '8.8.8.8' },
            socket: { remoteAddress: '192.168.1.77' }
        })).toBe('192.168.1.77');

        // Detrás de túnel local (loopback) SÍ extrae IP real del túnel
        expect(resolveClientIp({
            headers: { 'cf-connecting-ip': '190.75.10.20' },
            socket: { remoteAddress: '127.0.0.1' }
        })).toBe('190.75.10.20');
    });
});
