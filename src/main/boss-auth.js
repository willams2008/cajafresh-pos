/**
 * src/main/boss-auth.js
 * Controlador modular de autenticación, sesiones TTL, bloqueo anti-fuerza bruta por IP
 * y verificación PBKDF2-SHA256 de 5 roles para /api/boss/* y /jefe/.
 */

'use strict';

const crypto = require('crypto');
const fsDefault = require('fs');

function extractToken(headers) {
    const h = headers || {};
    const auth = String(h['authorization'] || h['Authorization'] || '');
    if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
    return String(h['x-boss-token'] || h['X-Boss-Token'] || '').trim();
}

function areTestPinsAllowedBackend(userSettings, configuredPins, activeUsers, envObj) {
    const env = envObj || process.env || {};
    if (env.DISABLE_TEST_PINS === 'true') return false;
    if (userSettings && userSettings.disableTestPins === true) return false;
    if (userSettings && userSettings.allowTestPins === true) return true;

    const pins = Array.isArray(configuredPins) ? configuredPins : [];
    const users = Array.isArray(activeUsers) ? activeUsers : [];
    const hasRealManager =
        pins.length > 0 ||
        users.some(u => u && (u.role === 'boss' || u.role === 'admin') && u.salt && u.password_hash);

    if (userSettings && userSettings.productionMode === true && hasRealManager) {
        return false;
    }
    return true;
}

function createBossAuthController(options = {}) {
    const getPersistentSettings = options.getPersistentSettings || (() => ({}));
    const dbApi = options.dbApi || null;
    const bossPinPath = options.bossPinPath || '';
    const fsMod = options.fsModule || fsDefault;
    const ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : 8 * 60 * 60 * 1000;
    const maxFails = Number(options.maxFails) > 0 ? Number(options.maxFails) : 5;
    const lockMs = Number(options.lockMs) > 0 ? Number(options.lockMs) : 5 * 60 * 1000;

    const bossSessions = new Map(); // token -> expiresAt
    const bossAuthFails = new Map(); // ip -> { count, until }

    function requireBossAuth(req, res, next) {
        const token = extractToken(req && req.headers);
        const exp = token ? bossSessions.get(token) : null;
        if (!exp || exp < Date.now()) {
            if (token) bossSessions.delete(token);
            return res.status(401).json({ success: false, error: 'No autorizado' });
        }
        next();
    }

    async function authenticatePin(rawPin, clientIp = 'unknown') {
        const now = Date.now();
        const fails = bossAuthFails.get(clientIp);
        if (fails && fails.until > now) {
            return {
                status: 429,
                body: { success: false, error: 'Demasiados intentos. Espera unos minutos.' }
            };
        }

        const candidatePin = rawPin !== undefined && rawPin !== null ? String(rawPin).trim() : '';
        if (!candidatePin) {
            return { status: 200, body: { success: false } };
        }

        let storedPin = null;
        if (bossPinPath) {
            try {
                const data = JSON.parse(fsMod.readFileSync(bossPinPath, 'utf8'));
                if (data && data.pin && String(data.pin).trim()) {
                    storedPin = String(data.pin).trim();
                }
            } catch (_) {}
        }

        const userSettings = getPersistentSettings() || {};
        const configuredPins = [storedPin, userSettings.bossPin, userSettings.adminPin, process.env.BOSS_PIN]
            .filter(p => p !== undefined && p !== null && String(p).trim().length >= 4)
            .map(p => String(p).trim());

        let isValid = configuredPins.includes(candidatePin);
        let resolvedUser = isValid
            ? { role: 'boss', name: userSettings.bossName || 'Titular', username: 'boss' }
            : null;
        let activeUsers = [];

        if (dbApi && typeof dbApi.getUsers === 'function') {
            try {
                const dbUsers = await dbApi.getUsers();
                activeUsers = (dbUsers || []).filter(u => u && u.active !== 0);
                if (!isValid) {
                    for (const usr of activeUsers) {
                        if (usr.salt && usr.password_hash) {
                            const derived = crypto.pbkdf2Sync(
                                candidatePin,
                                Buffer.from(usr.salt, 'hex'),
                                10000,
                                32,
                                'sha256'
                            ).toString('hex');
                            if (derived === usr.password_hash) {
                                isValid = true;
                                resolvedUser = {
                                    role: usr.role || 'cashier',
                                    name: usr.name || usr.username || 'Operador',
                                    username: usr.username || 'operador'
                                };
                                break;
                            }
                        }
                    }
                }
            } catch (err) {
                console.warn('[BossAuth] Error validando contra SQLite:', err.message);
            }
        }

        const allowTestPins = areTestPinsAllowedBackend(userSettings, configuredPins, activeUsers);
        if (!isValid && allowTestPins && (candidatePin === '2008+' || candidatePin === '2008')) {
            isValid = true;
            resolvedUser = { role: 'boss', name: 'Dueño Pruebas', username: 'boss' };
        } else if (!isValid && allowTestPins && candidatePin === '2008-') {
            isValid = true;
            resolvedUser = { role: 'cashier', name: 'Cajero Pruebas', username: 'cajero' };
        }

        if (isValid) {
            bossAuthFails.delete(clientIp);
            const token = crypto.randomBytes(24).toString('hex');
            bossSessions.set(token, now + ttlMs);
            return {
                status: 200,
                body: {
                    success: true,
                    token,
                    role: resolvedUser ? resolvedUser.role : 'boss',
                    name: resolvedUser ? resolvedUser.name : 'Titular',
                    username: resolvedUser ? resolvedUser.username : 'boss'
                }
            };
        }

        const count = (fails ? fails.count : 0) + 1;
        bossAuthFails.set(clientIp, {
            count: count >= maxFails ? 0 : count,
            until: count >= maxFails ? now + lockMs : 0
        });
        return { status: 200, body: { success: false } };
    }

    async function handleBossAuthRequest(req, res) {
        const ip = resolveClientIp(req);
        const pin = req && req.body ? req.body.pin : undefined;
        const outcome = await authenticatePin(pin, ip);
        if (outcome.status !== 200) {
            return res.status(outcome.status).json(outcome.body);
        }
        return res.json(outcome.body);
    }

    return {
        requireBossAuth,
        handleBossAuthRequest,
        authenticatePin,
        _sessions: bossSessions,
        _fails: bossAuthFails
    };
}

function resolveClientIp(req) {
    const headers = (req && req.headers) || {};
    const remote = String((req && req.socket && req.socket.remoteAddress) || '').trim();
    const isLoopbackProxy =
        !remote ||
        remote === '127.0.0.1' ||
        remote === '::1' ||
        remote === '::ffff:127.0.0.1';

    if (isLoopbackProxy) {
        if (headers['cf-connecting-ip']) return String(headers['cf-connecting-ip']).trim();
        if (headers['x-forwarded-for']) {
            return String(headers['x-forwarded-for']).split(',')[0].trim() || remote || 'unknown';
        }
    }
    return remote || 'unknown';
}

module.exports = {
    createBossAuthController,
    extractToken,
    areTestPinsAllowedBackend,
    resolveClientIp
};
