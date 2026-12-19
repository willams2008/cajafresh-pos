/**
 * Tests unitarios para Autenticación, Roles (RBAC), PINs 4-6 dígitos y Blindaje Zero-Trust
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

describe('Auth & Role Permissions (Zero-Trust + RBAC Ecosistema v2)', () => {
    const ADMIN_PIN = '32447974';

    function verifyAdminPIN(inputPin) {
        if (!inputPin || typeof inputPin !== 'string') return false;
        return inputPin.trim() === ADMIN_PIN;
    }

    const ROLE_PERMISSIONS = {
        boss: ['*'],
        admin: ['pos', 'reports', 'settings', 'inventory', 'inventory.write', 'inventory.delete', 'warehouse', 'cashup', 'void_sale', 'modify_price', 'manage_users', 'clients.delete'],
        almacen: ['inventory', 'inventory.write', 'warehouse', 'transfers', 'suppliers'],
        auditor: ['reports', 'reports.read', 'reports.profits', 'reports.export', 'inventory.read', 'expenses.read'],
        cajero: ['pos', 'cashup'],
        cashier: ['pos', 'cashup'],
    };

    function hasPermission(role, action) {
        const perms = ROLE_PERMISSIONS[role] || [];
        return perms.includes('*') || perms.includes(action);
    }

    test('valida PIN de administrador correctamente', () => {
        expect(verifyAdminPIN('32447974')).toBe(true);
        expect(verifyAdminPIN(' 32447974 ')).toBe(true);
        expect(verifyAdminPIN('1234')).toBe(false);
        expect(verifyAdminPIN('')).toBe(false);
        expect(verifyAdminPIN(null)).toBe(false);
    });

    test('restringe acciones críticas para rol cajero y habilita rol almacen', () => {
        expect(hasPermission('cajero', 'pos')).toBe(true);
        expect(hasPermission('cajero', 'cashup')).toBe(true);
        expect(hasPermission('cajero', 'void_sale')).toBe(false);
        expect(hasPermission('cajero', 'modify_price')).toBe(false);
        expect(hasPermission('cajero', 'settings')).toBe(false);

        expect(hasPermission('almacen', 'warehouse')).toBe(true);
        expect(hasPermission('almacen', 'inventory')).toBe(true);
        expect(hasPermission('almacen', 'settings')).toBe(false);
        expect(hasPermission('almacen', 'void_sale')).toBe(false);
    });

    test('permite todas las acciones para rol admin y boss', () => {
        expect(hasPermission('admin', 'pos')).toBe(true);
        expect(hasPermission('admin', 'void_sale')).toBe(true);
        expect(hasPermission('admin', 'modify_price')).toBe(true);
        expect(hasPermission('admin', 'settings')).toBe(true);
        expect(hasPermission('boss', 'manage_stores')).toBe(true);
        expect(hasPermission('boss', 'manage_users')).toBe(true);
    });

    test('valida creacion rapida de usuario (nombre, alias, PIN numerico 4 a 6 digitos, incluyendo almacen)', () => {
        function validateUserCreation(user) {
            if (!user.name || !user.name.trim()) return { ok: false, error: 'Nombre requerido' };
            if (!user.username || !user.username.trim()) return { ok: false, error: 'Usuario requerido' };
            if (!user.pin || !/^\d{4,6}$/.test(user.pin.trim())) return { ok: false, error: 'PIN numerico 4 a 6 digitos' };
            if (!['cashier', 'seller', 'almacen', 'auditor', 'admin', 'boss'].includes(user.role)) return { ok: false, error: 'Rol invalido' };
            return { ok: true };
        }

        expect(validateUserCreation({ name: 'Carlos', username: 'carlos', pin: '1234', role: 'cashier' }).ok).toBe(true);
        expect(validateUserCreation({ name: 'Maria', username: 'maria', pin: '987654', role: 'admin' }).ok).toBe(true);
        expect(validateUserCreation({ name: 'Pedro', username: 'pedro', pin: '45678', role: 'almacen' }).ok).toBe(true);
        expect(validateUserCreation({ name: 'Ana', username: 'ana', pin: '24680', role: 'auditor' }).ok).toBe(true);
        expect(validateUserCreation({ name: '', username: 'carlos', pin: '1234', role: 'cashier' }).ok).toBe(false);
        expect(validateUserCreation({ name: 'Carlos', username: '', pin: '1234', role: 'cashier' }).ok).toBe(false);
        expect(validateUserCreation({ name: 'Carlos', username: 'carlos', pin: '12', role: 'cashier' }).ok).toBe(false);
        expect(validateUserCreation({ name: 'Carlos', username: 'carlos', pin: 'abcd', role: 'cashier' }).ok).toBe(false);
        expect(validateUserCreation({ name: 'Carlos', username: 'carlos', pin: '1234', role: 'hacker' }).ok).toBe(false);
    });

    test('soporta PINs de 4, 5 y 6 digitos con PBKDF2 sin cortar en el 4to digito', () => {
        const salt = crypto.randomBytes(16).toString('hex');
        const pin6 = '987654';
        const hash6 = crypto.pbkdf2Sync(pin6, Buffer.from(salt, 'hex'), 10000, 32, 'sha256').toString('hex');

        function silentVerify(candidate) {
            if (!candidate || candidate.length < 4) return false;
            const h = crypto.pbkdf2Sync(candidate, Buffer.from(salt, 'hex'), 10000, 32, 'sha256').toString('hex');
            return h === hash6;
        }

        // Al digitar el 4to y 5to número NO coincide aún (no borra buffer), y al 6to coincide exacto
        expect(silentVerify('9876')).toBe(false);
        expect(silentVerify('98765')).toBe(false);
        expect(silentVerify('987654')).toBe(true);
    });

    test('mantiene activos los pines rapidos de prueba (2008+ Admin y 2008- Cajero) con flag disableTestPins opcional', () => {
        const rootDir = path.resolve(__dirname, '..');
        const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');
        const fastAuthJs = fs.readFileSync(path.join(rootDir, 'src', 'modules', 'fast-auth-management.js'), 'utf8');

        expect(appJs.includes('2008+')).toBe(true);
        expect(appJs.includes('2008-')).toBe(true);
        expect(appJs.includes('disableTestPins')).toBe(true);
        expect(fastAuthJs.includes('2008+')).toBe(true);
    });

    test('valida apertura de fondo de caja (opening float)', () => {
        function validateOpeningFloat(usd, ves) {
            const u = parseFloat(usd);
            const v = parseFloat(ves);
            if (isNaN(u) || u < 0) return false;
            if (isNaN(v) || v < 0) return false;
            return true;
        }

        expect(validateOpeningFloat(50, 1000)).toBe(true);
        expect(validateOpeningFloat(0, 0)).toBe(true);
        expect(validateOpeningFloat(-10, 500)).toBe(false);
        expect(validateOpeningFloat('abc', 500)).toBe(false);
    });

    test('define 5 roles limpios con motor can() incluyendo Contador/Auditor solo lectura y sin bloquear a boss ni almacen', () => {
        const rootDir = path.resolve(__dirname, '..');
        const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');
        const fastAuthJs = fs.readFileSync(path.join(rootDir, 'src', 'modules', 'fast-auth-management.js'), 'utf8');

        expect(appJs.includes('window.ROLE_PERMISSIONS')).toBe(true);
        expect(appJs.includes('window.can = function')).toBe(true);
        expect(fastAuthJs.includes('auditor:')).toBe(true);

        expect(hasPermission('auditor', 'reports.read')).toBe(true);
        expect(hasPermission('auditor', 'reports.export')).toBe(true);
        expect(hasPermission('auditor', 'pos')).toBe(false);
        expect(hasPermission('auditor', 'inventory.write')).toBe(false);

        expect(hasPermission('boss', 'inventory.clear_all')).toBe(true);
        expect(hasPermission('boss', 'inventory.delete')).toBe(true);
        expect(hasPermission('admin', 'inventory.delete')).toBe(true);
        expect(hasPermission('admin', 'inventory.clear_all')).toBe(false);
        expect(hasPermission('almacen', 'inventory.write')).toBe(true);
        expect(hasPermission('almacen', 'inventory.delete')).toBe(false);
    });

    test('areTestPinsAllowed bloquea automaticamente 2008+/2008- en produccion licenciada cuando ya existe manager real PBKDF2', () => {
        const { areTestPinsAllowed } = require('../src/modules/fast-auth-management');
        const realBoss = [{ id: 'u1', role: 'boss', active: 1, salt: 'abcd', password_hash: 'ef1234' }];
        const cashierOnly = [{ id: 'u2', role: 'cashier', active: 1, salt: 'abcd', password_hash: 'ef5678' }];

        // 1. Entorno dev/test sin licencia comercial -> permitido
        expect(areTestPinsAllowed({ isLicensed: false, users: realBoss, settings: {} })).toBe(true);

        // 2. Tienda licenciada en bootstrap inicial (aún sin dueño/admin PBKDF2 creado) -> permitido para no bloquear setup
        expect(areTestPinsAllowed({ isLicensed: true, users: [], settings: {} })).toBe(true);
        expect(areTestPinsAllowed({ isLicensed: true, users: cashierOnly, settings: {} })).toBe(true);

        // 3. Tienda licenciada con dueño/admin real ya creado -> bloqueado automáticamente en producción
        expect(areTestPinsAllowed({ isLicensed: true, users: realBoss, settings: {} })).toBe(false);

        // 4. Flag explícito disableTestPins siempre bloquea incluso sin licencia
        expect(areTestPinsAllowed({ isLicensed: false, users: [], settings: { disableTestPins: true } })).toBe(false);

        // 5. Override explícito allowTestPins habilitado por el dueño para diagnóstico puntual
        expect(areTestPinsAllowed({ isLicensed: true, users: realBoss, settings: { allowTestPins: true } })).toBe(true);
    });
});
