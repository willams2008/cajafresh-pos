/**
 * tests/first-time-setup.test.js
 * Pruebas unitarias y de integración extremo-a-extremo del módulo de
 * Configuración por Primera Vez (src/modules/first-time-setup.js).
 */
'use strict';

const crypto = require('crypto');
const {
    slugifyIdentifier,
    deriveStoreId,
    deriveTenantId,
    normalizePhoneVE,
    normalizeDocumentVE,
    buildVigilanteAlias,
    validateStep,
    derivePbkdf2,
    applyAndVerify
} = require('../src/modules/first-time-setup');
const { createBossAuthController } = require('../src/main/boss-auth');
const { areTestPinsAllowed } = require('../src/modules/fast-auth-management');

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        dump: () => Object.fromEntries(map.entries())
    };
}

describe('First-Time Setup — Normalización, Validación y Flujo Conectado', () => {
    test('genera storeId y tenantId limpios sin acentos ni colisiones reservadas', () => {
        expect(slugifyIdentifier('Panadería Las Delicias Ñoño!')).toBe('panaderia_las_delicias_nono');
        expect(deriveStoreId('Panadería Catia', 'Sede Principal')).toBe('panaderia_catia');
        expect(deriveStoreId('Panadería Catia', 'Sucursal Sabana Grande')).toBe('panaderia_catia_sucursal_saban');
        expect(deriveTenantId('Panadería Catia')).toBe('tenant_panaderia_catia');

        // Evita colisión si alguien nombra su tienda "Mi Tienda" o "Default"
        const nonColliding = deriveStoreId('Mi Tienda', 'Principal');
        expect(nonColliding).not.toBe('mi_tienda');
        expect(nonColliding.startsWith('mi_tienda_')).toBe(true);
    });

    test('Paso 1 rechaza storeId / tenantId genéricos (mi_tienda, tenant_default) y permite multi-sucursal', () => {
        const collidingStore = validateStep(1, {
            companyName: 'Abasto Norte',
            branchName: 'Caja 1',
            storeType: 'kiosko',
            storeId: 'mi_tienda',
            tenantId: 'tenant_abasto_norte'
        });
        expect(collidingStore.ok).toBe(false);
        expect(collidingStore.error).toMatch(/colisiones/i);

        const collidingTenant = validateStep(1, {
            companyName: 'Abasto Norte',
            branchName: 'Caja 1',
            storeType: 'kiosko',
            storeId: 'abasto_norte',
            tenantId: 'tenant_default'
        });
        expect(collidingTenant.ok).toBe(false);

        const validWarehouseBranch = validateStep(1, {
            companyName: 'Grupo Los Andes',
            branchName: 'Galpón Central',
            storeType: 'warehouse',
            storeId: 'grupo_andes_galpon',
            tenantId: 'tenant_grupo_los_andes'
        });
        expect(validWarehouseBranch.ok).toBe(true);
    });

    test('Paso 2 bloquea PINs débiles/demo (0000, 1234, 2008) y colisión Dueño === Cajero', () => {
        expect(validateStep(2, {
            bossName: 'María',
            bossUsername: 'dueno',
            bossPin: '1234',
            bossPinConfirm: '1234'
        }).ok).toBe(false);

        expect(validateStep(2, {
            bossName: 'María',
            bossUsername: 'dueno',
            bossPin: '2008',
            bossPinConfirm: '2008'
        }).ok).toBe(false);

        expect(validateStep(2, {
            bossName: 'María',
            bossUsername: 'dueno',
            bossPin: '849201',
            bossPinConfirm: '849201',
            createCashier: true,
            cashierName: 'Caja 1',
            cashierUsername: 'caja1',
            cashierPin: '849201'
        }).ok).toBe(false);

        expect(validateStep(2, {
            bossName: 'María',
            bossUsername: 'dueno',
            bossPin: '849201',
            bossPinConfirm: '849201',
            createCashier: true,
            cashierName: 'Caja 1',
            cashierUsername: 'caja1',
            cashierPin: '5927'
        }).ok).toBe(true);
    });

    test('normaliza teléfonos venezolanos, RIF/Cédula y alias multi-tienda del Vigilante Gmail', () => {
        const ph1 = normalizePhoneVE('0414-555.66.77');
        expect(ph1).toEqual({ valid: true, local: '04145556677', intl: '584145556677', error: '' });

        const ph2 = normalizePhoneVE('+58 424 9876543');
        expect(ph2).toEqual({ valid: true, local: '04249876543', intl: '584249876543', error: '' });

        expect(normalizePhoneVE('09991234567').valid).toBe(false);

        expect(normalizeDocumentVE('j401234567')).toEqual({ valid: true, formatted: 'J-401234567', error: '' });
        expect(normalizeDocumentVE('19888777')).toEqual({ valid: true, formatted: 'V-19888777', error: '' });

        expect(buildVigilanteAlias('Vigilante.CajaFresh+viejo@gmail.com', 'Panadería_Catia'))
            .toBe('vigilante.cajafresh+panaderia_catia@gmail.com');
    });

    test('applyAndVerify conecta atómicamente DOM, SQLite PBKDF2, boss-auth (/jefe/), CloudSync y desactiva admin:1234', async () => {
        const storage = createMemoryStorage();
        const domInputs = {
            'exchange-rate-input': { value: '480.00' }, // valor viejo en DOM que antes pisaba la tasa del wizard
            'euro-rate-input': { value: '510.00' },
            'settings-company-name': { value: '' },
            'settings-pm-bank': { value: '' },
            'settings-pm-phone': { value: '' },
            'settings-pm-ci': { value: '' },
            'store-id-display': { textContent: '' }
        };
        const mockDoc = {
            getElementById: (id) => domInputs[id] || null
        };

        // Sembrar usuario de fábrica admin:1234 (como hace ensureAdminUser al arrancar por primera vez)
        const factorySalt = crypto.randomBytes(16).toString('hex');
        const factoryHash = await derivePbkdf2('1234', factorySalt);
        const sqliteUsers = [
            {
                id: 'usr_factory_admin',
                username: 'admin',
                salt: factorySalt,
                password_hash: factoryHash.hash,
                role: 'admin',
                name: 'Administrador',
                active: 1
            }
        ];
        const sqliteStores = [];
        const savedDiskFiles = {};
        let configuredCloudPayload = null;
        let demosPurged = false;

        const settingsRef = { exchangeRate: 480, euroRate: 510 };
        // Simula exactamente el comportamiento de saveSettings() en app.js:2831 que lee #exchange-rate-input
        const saveSettingsFn = () => {
            const domUsd = parseFloat(domInputs['exchange-rate-input'].value);
            const domEur = parseFloat(domInputs['euro-rate-input'].value);
            if (domUsd > 0) settingsRef.exchangeRate = domUsd;
            if (domEur > 0) settingsRef.euroRate = domEur;
            storage.setItem('freshpos_settings', JSON.stringify(settingsRef));
        };

        const mockDb = {
            saveStore: jest.fn(async (st) => { sqliteStores.push(st); }),
            migrateOrphanData: jest.fn(async () => {}),
            getUsers: jest.fn(async () => sqliteUsers.map(u => ({ ...u }))),
            saveUser: jest.fn(async (usr) => {
                const idx = sqliteUsers.findIndex(u => u.username === usr.username);
                if (idx >= 0) sqliteUsers[idx] = { ...sqliteUsers[idx], ...usr };
                else sqliteUsers.push({ ...usr });
            })
        };

        const mockElectronAPI = {
            loadData: jest.fn(async () => ({ success: true, data: { legacyKey: 'keep_me' } })),
            saveData: jest.fn(async ({ filename, data }) => {
                savedDiskFiles[filename] = data;
                return { success: true };
            })
        };

        const mockCloudSync = {
            configure: jest.fn(async (cfg) => {
                configuredCloudPayload = cfg;
                return { success: true };
            }),
            getStatus: jest.fn(async () => ({ enabled: true, storeId: 'charcuteria_montalban' }))
        };

        const result = await applyAndVerify({
            companyName: 'Charcutería Montalbán',
            branchName: 'Caja Principal',
            storeType: 'kiosko',
            storeId: 'charcuteria_montalban',
            tenantId: 'tenant_charcuteria_montalban',
            bossName: 'Luis Gómez',
            bossUsername: 'luis',
            bossPin: '739184',
            bossPinConfirm: '739184',
            productionMode: true,
            createCashier: true,
            cashierName: 'Ana Caja 1',
            cashierUsername: 'ana',
            cashierPin: '4829',
            exchangeRate: 78.45,
            euroRate: 85.20,
            categories: ['Charcutería', 'Lácteos', 'Víveres'],
            purgeDemos: true,
            pmBank: 'Mercantil (0105)',
            pmPhone: '0412-9998877',
            pmCi: 'J412223334',
            bossPhone: '0414-7776655',
            vigilanteBaseEmail: 'pagos.vigilante@gmail.com',
            publicDomain: 'puntopila.emprende.ve/'
        }, {
            storage,
            doc: mockDoc,
            db: mockDb,
            electronAPI: mockElectronAPI,
            cloudSync: mockCloudSync,
            getSettingsRef: () => settingsRef,
            saveSettingsFn,
            purgeDemoProductsFn: async () => { demosPurged = true; return 10; }
        });

        expect(result.ok).toBe(true);
        expect(result.checks).toHaveLength(5);
        expect(result.checks.every(c => c.status === 'ok')).toBe(true);
        expect(demosPurged).toBe(true);

        // 1. Tasa NO fue pisada por el 480.00 viejo del DOM
        expect(settingsRef.exchangeRate).toBe(78.45);
        expect(settingsRef.euroRate).toBe(85.20);

        // 2. Sucursal guardada con tenant_id en SQLite
        expect(sqliteStores).toHaveLength(1);
        expect(sqliteStores[0]).toMatchObject({
            id: 'charcuteria_montalban',
            store_type: 'kiosko',
            tenant_id: 'tenant_charcuteria_montalban'
        });

        // 3. Usuario admin:1234 desactivado y usuarios boss + cashier activos con PBKDF2
        expect(result.deactivatedDefaultAdmin).toBe(true);
        const adminRow = sqliteUsers.find(u => u.username === 'admin');
        const bossRow = sqliteUsers.find(u => u.username === 'luis');
        const cashierRow = sqliteUsers.find(u => u.username === 'ana');
        expect(adminRow.active).toBe(0);
        expect(bossRow.role).toBe('boss');
        expect(cashierRow.role).toBe('cashier');

        // 4. Prueba cruzada REAL contra boss-auth.js (/api/boss/auth) y FastAuth (areTestPinsAllowed)
        expect(areTestPinsAllowed({ settings: settingsRef, usersCache: sqliteUsers })).toBe(false);

        const bossAuth = createBossAuthController({
            getPersistentSettings: () => savedDiskFiles['settings.json'],
            dbApi: { getUsers: async () => sqliteUsers },
            bossPinPath: '/virtual/boss_pin.json',
            fsModule: {
                readFileSync: () => JSON.stringify(savedDiskFiles['boss_pin.json'])
            }
        });

        // PIN real de 6 dígitos del Dueño entra en /jefe/
        const loginOk = await bossAuth.authenticatePin('739184', '192.168.1.50');
        expect(loginOk.body.success).toBe(true);
        expect(loginOk.body.role).toBe('boss');

        // PIN de prueba 2008+ y PIN fábrica 1234 quedan bloqueados en producción
        const testPinTry = await bossAuth.authenticatePin('2008+', '192.168.1.51');
        expect(testPinTry.body.success).toBe(false);

        const factoryPinTry = await bossAuth.authenticatePin('1234', '192.168.1.52');
        expect(factoryPinTry.body.success).toBe(false);

        // 5. CloudSync y URLs QR generadas limpiamente
        expect(configuredCloudPayload).toMatchObject({
            storeId: 'charcuteria_montalban',
            tenantId: 'tenant_charcuteria_montalban',
            pmBank: 'Mercantil (0105)',
            pmPhone: '04129998877',
            pmCi: 'J-412223334',
            whatsappNumber: '584147776655',
            productionMode: true
        });
        expect(result.urls).toEqual({
            mobileClientUrl: 'https://puntopila.emprende.ve/mobile/?store=charcuteria_montalban',
            bossAppUrl: 'https://puntopila.emprende.ve/jefe/?tenant=tenant_charcuteria_montalban&store=charcuteria_montalban',
            vigilanteAliasEmail: 'pagos.vigilante+charcuteria_montalban@gmail.com'
        });
    });

    test('applyAndVerify soporta arranque Offline-First sin internet sin abortar la puesta en marcha', async () => {
        const result = await applyAndVerify({
            companyName: 'Bodega El Valle',
            branchName: 'Principal',
            storeType: 'kiosko',
            storeId: 'bodega_el_valle',
            tenantId: 'tenant_bodega_el_valle',
            bossName: 'Pedro',
            bossUsername: 'pedro',
            bossPin: '5913',
            bossPinConfirm: '5913',
            productionMode: true,
            exchangeRate: 75.00,
            euroRate: 81.00,
            categories: ['Víveres'],
            pmBank: 'Banco de Venezuela (0102)',
            pmPhone: '04161234567',
            pmCi: 'V14555666'
        }, {
            storage: createMemoryStorage(),
            db: {
                saveStore: async () => {},
                getUsers: async () => [],
                saveUser: async () => {}
            },
            cloudSync: {
                configure: async () => { throw new Error('ENOTFOUND internet offline'); }
            },
            getSettingsRef: () => ({})
        });

        expect(result.ok).toBe(true);
        const cloudCheck = result.checks.find(c => c.id === 'cloud_sync');
        expect(cloudCheck.status).toBe('warn');
        expect(cloudCheck.detail).toMatch(/Offline-First/i);
    });
});
