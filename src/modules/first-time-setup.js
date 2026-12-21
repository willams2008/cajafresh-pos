/**
 * src/modules/first-time-setup.js
 * Módulo Integral de Configuración por Primera Vez (Onboarding Conectado Sin Fallas)
 *
 * Conecta en un solo flujo atómico de 6 pasos:
 *   1. Identidad Multi-Tenant (companyName, branchName, storeType, storeId, tenantId sin colisiones)
 *   2. Seguridad RBAC (Dueño `boss` PBKDF2-SHA256 + Cajero opcional + bloqueo de PINs demo y admin:1234)
 *   3. Monedas y Catálogo Inicial (USD/Bs, EUR/Bs, categorías y limpieza opcional de productos demo)
 *   4. Cobros y Automatización (Pago Móvil VE, WhatsApp Corte Z y alias Vigilante Gmail `+storeId`)
 *   5. Conexión Atómica + Diagnóstico Pre-Vuelo en Vivo (5 semáforos verificados)
 *   6. Kit de Puesta en Marcha (QRs en vivo para `/mobile/?store=` y `/jefe/?tenant=`, hoja imprimible y auto-login)
 */
(function (root) {
    'use strict';

    const RESERVED_STORE_IDS = new Set([
        'mi_tienda', 'default', 'store_default', 'global', 'test', 'demo', 'tienda', 'admin', 'null', 'undefined'
    ]);

    const RESERVED_TENANT_IDS = new Set([
        'tenant_default', 'default', 'global', 'test', 'demo', 'null', 'undefined'
    ]);

    const WEAK_PINS = new Set([
        '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
        '1234', '12345', '123456', '654321', '4321', '2008', '00000', '000000'
    ]);

    const VE_BANKS = [
        'Banesco (0134)',
        'Banco de Venezuela (0102)',
        'Mercantil (0105)',
        'BBVA Provincial (0108)',
        'BNC - Nacional de Crédito (0191)',
        'Bancamiga (0172)',
        'Bancaribe (0114)',
        'Banco Exterior (0115)',
        'Venezolano de Crédito (0104)',
        'Banplus (0174)',
        'Banco Plaza (0138)',
        'BFC Fondo Común (0151)'
    ];

    const DEFAULT_CATEGORIES = [
        'Víveres', 'Bebidas', 'Charcutería', 'Panadería',
        'Comida', 'Snacks', 'Licores', 'Farmacia',
        'Limpieza', 'Ferretería', 'Tecnología', 'General'
    ];

    const DEFAULT_PUBLIC_DOMAIN = 'https://puntopila.emprende.ve';

    // =========================================================================
    // 1. UTILIDADES PURAS DE NORMALIZACIÓN Y VALIDACIÓN
    // =========================================================================

    function stripDiacritics(str) {
        return String(str || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');
    }

    function slugifyIdentifier(raw, maxLen) {
        const limit = Number(maxLen) > 0 ? Number(maxLen) : 36;
        const clean = stripDiacritics(raw)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .replace(/_+/g, '_');
        return clean.slice(0, limit).replace(/_+$/g, '');
    }

    function deriveStoreId(companyName, branchName) {
        const base = slugifyIdentifier(companyName, 28);
        if (!base) return '';
        const branchSlug = slugifyIdentifier(branchName, 14);
        let candidate = base;
        if (branchSlug && branchSlug !== 'sede_principal' && branchSlug !== 'principal' && branchSlug !== 'caja_principal' && !base.includes(branchSlug)) {
            candidate = slugifyIdentifier(base + '_' + branchSlug, 38);
        }
        if (RESERVED_STORE_IDS.has(candidate) || candidate.length < 3) {
            const suffix = String(Date.now()).slice(-4);
            candidate = slugifyIdentifier((candidate || 'comercio') + '_' + suffix, 38);
        }
        return candidate;
    }

    function deriveTenantId(companyNameOrSlug) {
        let base = slugifyIdentifier(companyNameOrSlug, 32);
        if (base.startsWith('tenant_')) {
            base = base.slice(7);
        }
        if (!base || base.length < 3) return '';
        let candidate = 'tenant_' + base;
        if (RESERVED_TENANT_IDS.has(candidate)) {
            candidate = candidate + '_' + String(Date.now()).slice(-4);
        }
        return candidate;
    }

    function normalizePhoneVE(raw) {
        const digits = String(raw || '').replace(/\D/g, '');
        if (!digits) return { valid: false, local: '', intl: '', error: 'Teléfono vacío' };

        let national = '';
        if (digits.startsWith('58') && digits.length === 12) {
            national = '0' + digits.slice(2);
        } else if (digits.startsWith('0') && digits.length === 11) {
            national = digits;
        } else if (!digits.startsWith('0') && digits.length === 10) {
            national = '0' + digits;
        } else {
            return {
                valid: false,
                local: digits,
                intl: digits,
                error: 'El teléfono debe tener 11 dígitos (ej. 04141234567)'
            };
        }

        if (!/^0(412|414|424|416|426|2\d{2})\d{7}$/.test(national)) {
            return {
                valid: false,
                local: national,
                intl: '58' + national.slice(1),
                error: 'Prefijo inválido. Usa operadora venezolana (0412, 0414, 0424, 0416, 0426 o 02XX)'
            };
        }

        return {
            valid: true,
            local: national,
            intl: '58' + national.slice(1),
            error: ''
        };
    }

    function normalizeDocumentVE(raw) {
        const clean = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
        if (!clean) return { valid: false, formatted: '', error: 'Cédula o RIF requerido' };

        const match = clean.match(/^([VJEGPC])[-.]?(\d{5,10})$/);
        if (match) {
            return { valid: true, formatted: `${match[1]}-${match[2]}`, error: '' };
        }
        if (/^\d{6,9}$/.test(clean)) {
            return { valid: true, formatted: `V-${clean}`, error: '' };
        }
        return {
            valid: false,
            formatted: clean,
            error: 'Formato inválido. Usa V-12345678 o J-123456789'
        };
    }

    function buildVigilanteAlias(baseEmail, storeId) {
        const email = String(baseEmail || '').trim().toLowerCase();
        const sid = slugifyIdentifier(storeId, 40);
        if (!email || !email.includes('@') || !sid) return '';
        const parts = email.split('@');
        if (parts.length !== 2 || !parts[0] || !parts[1]) return '';
        const localBase = parts[0].split('+')[0];
        if (!localBase) return '';
        return `${localBase}+${sid}@${parts[1]}`;
    }

    function extractCloudflareToken(rawInput) {
        const str = String(rawInput || '').trim();
        if (!str) return '';
        const match = str.match(/(eyJh[A-Za-z0-9+/=_-]{20,})/);
        return match ? match[1] : '';
    }

    function normalizePublicDomain(raw) {
        let d = String(raw || '').trim();
        if (!d) return '';
        if (!/^https?:\/\//i.test(d)) {
            d = 'https://' + d;
        }
        return d.replace(/\/+$/, '');
    }

    function validateStep(step, state) {
        const s = state || {};

        if (step === 1) {
            const company = String(s.companyName || '').trim();
            if (company.length < 2) {
                return { ok: false, error: 'Escribe el nombre comercial de tu negocio (mínimo 2 caracteres).' };
            }
            const branch = String(s.branchName || '').trim();
            if (branch.length < 2) {
                return { ok: false, error: 'Indica el nombre de esta sede o caja (ej. Sede Principal).' };
            }
            const storeId = slugifyIdentifier(s.storeId, 40);
            if (!storeId || storeId.length < 3 || !/^[a-z0-9_]+$/.test(storeId)) {
                return { ok: false, error: 'El ID de sucursal debe tener al menos 3 caracteres (solo letras minúsculas, números y guion bajo).' };
            }
            if (RESERVED_STORE_IDS.has(storeId)) {
                return { ok: false, error: `El ID "${storeId}" es genérico y causaría colisiones en la nube. Usa el nombre real de tu comercio.` };
            }
            const tenantId = slugifyIdentifier(s.tenantId, 48);
            if (!tenantId || tenantId.length < 5 || !tenantId.startsWith('tenant_')) {
                return { ok: false, error: 'El ID de Empresa (Tenant) debe iniciar con "tenant_" (ej. tenant_mi_comercio).' };
            }
            if (RESERVED_TENANT_IDS.has(tenantId)) {
                return { ok: false, error: 'No se permite usar "tenant_default" en producción. Usa el identificador único de tu negocio.' };
            }
            if (s.storeType !== 'kiosko' && s.storeType !== 'warehouse') {
                return { ok: false, error: 'Selecciona el tipo de instalación (Tienda/Caja o Almacén).' };
            }
            return { ok: true };
        }

        if (step === 2) {
            const bossName = String(s.bossName || '').trim();
            if (bossName.length < 2) {
                return { ok: false, error: 'Ingresa el nombre del Dueño o Titular.' };
            }
            const bossUser = slugifyIdentifier(s.bossUsername || 'dueno', 24);
            if (!bossUser || bossUser.length < 3) {
                return { ok: false, error: 'El usuario del Dueño debe tener al menos 3 caracteres.' };
            }
            const pin = String(s.bossPin || '').trim();
            if (!/^\d{4,6}$/.test(pin)) {
                return { ok: false, error: 'El PIN del Dueño debe tener entre 4 y 6 dígitos numéricos.' };
            }
            if (WEAK_PINS.has(pin)) {
                return { ok: false, error: `El PIN "${pin}" es demasiado predecible o de fábrica. Elige una combinación segura.` };
            }
            if (pin !== String(s.bossPinConfirm || '').trim()) {
                return { ok: false, error: 'La confirmación del PIN del Dueño no coincide.' };
            }

            if (s.createCashier) {
                const cName = String(s.cashierName || '').trim();
                if (cName.length < 2) {
                    return { ok: false, error: 'Ingresa el nombre del primer Cajero (o desmarca la opción).' };
                }
                const cUser = slugifyIdentifier(s.cashierUsername || 'caja1', 24);
                if (!cUser || cUser === bossUser) {
                    return { ok: false, error: 'El usuario del Cajero debe ser distinto al usuario del Dueño.' };
                }
                const cPin = String(s.cashierPin || '').trim();
                if (!/^\d{4,6}$/.test(cPin)) {
                    return { ok: false, error: 'El PIN del Cajero debe tener entre 4 y 6 dígitos numéricos.' };
                }
                if (cPin === pin) {
                    return { ok: false, error: 'Por seguridad, el PIN del Cajero no puede ser igual al PIN del Dueño.' };
                }
                if (cPin === '2008') {
                    return { ok: false, error: 'No uses 2008 como PIN de cajero en producción.' };
                }
            }
            return { ok: true };
        }

        if (step === 3) {
            const usd = parseFloat(s.exchangeRate);
            const eur = parseFloat(s.euroRate);
            if (!Number.isFinite(usd) || usd <= 0) {
                return { ok: false, error: 'Ingresa una tasa USD / Bs válida mayor a 0.' };
            }
            if (!Number.isFinite(eur) || eur <= 0) {
                return { ok: false, error: 'Ingresa una tasa EUR / Bs válida mayor a 0.' };
            }
            const cats = Array.isArray(s.categories) ? s.categories.filter(Boolean) : [];
            if (cats.length === 0) {
                return { ok: false, error: 'Selecciona al menos una categoría inicial para tu catálogo.' };
            }
            return { ok: true };
        }

        if (step === 4) {
            if (!String(s.pmBank || '').trim()) {
                return { ok: false, error: 'Selecciona el banco receptor de Pago Móvil.' };
            }
            const pmPhoneCheck = normalizePhoneVE(s.pmPhone);
            if (!pmPhoneCheck.valid) {
                return { ok: false, error: `Teléfono Pago Móvil: ${pmPhoneCheck.error}.` };
            }
            const docCheck = normalizeDocumentVE(s.pmCi);
            if (!docCheck.valid) {
                return { ok: false, error: `Cédula / RIF Pago Móvil: ${docCheck.error}.` };
            }
            const bossPhoneRaw = String(s.bossPhone || '').trim();
            if (bossPhoneRaw) {
                const waCheck = normalizePhoneVE(bossPhoneRaw);
                if (!waCheck.valid) {
                    return { ok: false, error: `WhatsApp Corte Z: ${waCheck.error}.` };
                }
            }
            const vigEmail = String(s.vigilanteBaseEmail || '').trim();
            if (vigEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(vigEmail)) {
                return { ok: false, error: 'El correo del Vigilante no tiene un formato válido (ej. micorreo@gmail.com).' };
            }
            return { ok: true };
        }

        return { ok: true };
    }

    // =========================================================================
    // 2. CRIPTOGRAFÍA PBKDF2-SHA256 COMPATIBLE (RENDERER + NODE/JEST)
    // =========================================================================

    async function derivePbkdf2(pin, existingSaltHex, customCryptoDeps) {
        const deps = customCryptoDeps || {};
        if (typeof deps.generateSalt === 'function' && typeof deps.hashPassword === 'function') {
            const salt = existingSaltHex || deps.generateSalt();
            const hash = await deps.hashPassword(String(pin), salt);
            return { salt, hash };
        }

        if (typeof root.generateSalt === 'function' && typeof root.hashPassword === 'function') {
            const salt = existingSaltHex || root.generateSalt();
            const hash = await root.hashPassword(String(pin), salt);
            return { salt, hash };
        }

        // Fallback Node crypto (entorno de tests / Electron con nodeIntegration o preload)
        if (typeof require === 'function') {
            try {
                const nodeCrypto = require('crypto');
                const salt = existingSaltHex || nodeCrypto.randomBytes(16).toString('hex');
                const hash = nodeCrypto
                    .pbkdf2Sync(String(pin), Buffer.from(salt, 'hex'), 10000, 32, 'sha256')
                    .toString('hex');
                return { salt, hash };
            } catch (_) {}
        }

        // Fallback WebCrypto directo
        if (typeof crypto !== 'undefined' && crypto.subtle) {
            const saltBytes = new Uint8Array(16);
            let salt = existingSaltHex;
            if (!salt) {
                crypto.getRandomValues(saltBytes);
                salt = Array.from(saltBytes).map(b => b.toString(16).padStart(2, '0')).join('');
            }
            const rawSalt = new Uint8Array(salt.length / 2);
            for (let i = 0; i < rawSalt.length; i++) {
                rawSalt[i] = parseInt(salt.substr(i * 2, 2), 16);
            }
            const enc = new TextEncoder();
            const km = await crypto.subtle.importKey('raw', enc.encode(String(pin)), { name: 'PBKDF2' }, false, ['deriveBits']);
            const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: rawSalt, iterations: 10000, hash: 'SHA-256' }, km, 256);
            const hash = Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, '0')).join('');
            return { salt, hash };
        }

        throw new Error('Motor criptográfico PBKDF2 no disponible');
    }

    // =========================================================================
    // 3. ORQUESTADOR ATÓMICO + DIAGNÓSTICO PRE-VUELO (5 SEMÁFOROS)
    // =========================================================================

    async function applyAndVerify(rawState, injectedDeps) {
        for (let step = 1; step <= 4; step++) {
            const v = validateStep(step, rawState);
            if (!v.ok) {
                return {
                    ok: false,
                    failedStep: step,
                    error: v.error,
                    checks: []
                };
            }
        }

        const deps = Object.assign({
            storage: typeof localStorage !== 'undefined' ? localStorage : null,
            doc: typeof document !== 'undefined' ? document : null,
            db: root.db || (root.electronAPI && root.electronAPI.db) || null,
            electronAPI: root.electronAPI || null,
            cloudSync: root.cloudSync || null,
            fastAuth: root.FastAuth || null,
            getSettingsRef: () => (typeof settings !== 'undefined' ? settings : (root.settings || {})),
            saveSettingsFn: typeof saveSettings === 'function' ? saveSettings : (typeof root.saveSettings === 'function' ? root.saveSettings : null),
            migrateLegacyFn: typeof migrateLegacyToTenant === 'function' ? migrateLegacyToTenant : (typeof root.migrateLegacyToTenant === 'function' ? root.migrateLegacyToTenant : null),
            renderStoreBadgeFn: typeof renderStoreIdentityWidget === 'function' ? renderStoreIdentityWidget : (typeof root.renderStoreIdentityWidget === 'function' ? root.renderStoreIdentityWidget : null),
            setCategoriesFn: (cats) => {
                if (typeof categories !== 'undefined' && Array.isArray(categories)) {
                    categories.length = 0;
                    cats.forEach(c => categories.push(c));
                }
                if (typeof saveCategories === 'function') saveCategories();
                if (typeof root.renderCategoryOptions === 'function') root.renderCategoryOptions();
            },
            purgeDemoProductsFn: typeof root.purgeDemoProducts === 'function' ? root.purgeDemoProducts : null,
            syncProductsToMobileFn: typeof syncProductsToMobile === 'function' ? syncProductsToMobile : (typeof root.syncProductsToMobile === 'function' ? root.syncProductsToMobile : null),
            generateSalt: root.generateSalt,
            hashPassword: root.hashPassword
        }, injectedDeps || {});

        const companyName = String(rawState.companyName).trim();
        const branchName = String(rawState.branchName).trim();
        const storeId = slugifyIdentifier(rawState.storeId, 40);
        const tenantId = slugifyIdentifier(rawState.tenantId, 48);
        const storeType = rawState.storeType === 'warehouse' ? 'warehouse' : 'kiosko';

        const bossName = String(rawState.bossName).trim();
        const bossUsername = slugifyIdentifier(rawState.bossUsername || 'dueno', 24);
        const bossPin = String(rawState.bossPin).trim();
        const productionMode = rawState.productionMode !== false;

        const exchangeRate = Number(parseFloat(rawState.exchangeRate).toFixed(2));
        const euroRate = Number(parseFloat(rawState.euroRate).toFixed(2));
        const chosenCategories = Array.from(new Set((rawState.categories || []).map(c => String(c).trim()).filter(Boolean)));

        const pmBank = String(rawState.pmBank).trim();
        const pmPhoneNorm = normalizePhoneVE(rawState.pmPhone);
        const pmDocNorm = normalizeDocumentVE(rawState.pmCi);
        const waNorm = String(rawState.bossPhone || '').trim()
            ? normalizePhoneVE(rawState.bossPhone)
            : pmPhoneNorm;

        const vigilanteBaseEmail = String(rawState.vigilanteBaseEmail || '').trim().toLowerCase();
        const vigilanteAliasEmail = vigilanteBaseEmail ? buildVigilanteAlias(vigilanteBaseEmail, storeId) : '';
        const cloudflareToken = extractCloudflareToken(rawState.cloudflareToken || '');
        const rawDomInput = String(rawState.cloudflareDomain || rawState.publicDomain || '').trim();
        const normalizedDomainUrl = normalizePublicDomain(rawDomInput);
        const cloudflareHostname = normalizedDomainUrl ? normalizedDomainUrl.replace(/^https?:\/\//i, '').split('/')[0] : '';
        const publicDomain = normalizedDomainUrl || (root.lastRemoteUrl ? String(root.lastRemoteUrl).replace(/\/+$/, '') : DEFAULT_PUBLIC_DOMAIN);

        const checks = [];

        // ---------------------------------------------------------------------
        // CHECK 1: IDENTIDAD MULTI-TENANT, TASAS Y DOM DE CONFIGURACIÓN
        // ---------------------------------------------------------------------
        try {
            const doc = deps.doc;
            // CRÍTICO: Actualizar inputs de tasas ANTES de saveSettings() para que saveSettings no pise con el valor viejo del DOM
            if (doc && typeof doc.getElementById === 'function') {
                const setVal = (id, val) => {
                    const el = doc.getElementById(id);
                    if (el) el.value = val;
                };
                const setText = (id, val) => {
                    const el = doc.getElementById(id);
                    if (el) el.textContent = val;
                };

                setVal('exchange-rate-input', exchangeRate);
                setVal('euro-rate-input', euroRate);
                setVal('settings-app-name', companyName);
                setVal('settings-company-name', companyName);
                setVal('settings-company-footer', `${companyName} | ${branchName}`);
                setVal('settings-mobile-title', companyName.toUpperCase());
                setVal('settings-pm-bank', pmBank);
                setVal('settings-pm-phone', pmPhoneNorm.local);
                setVal('settings-pm-ci', pmDocNorm.formatted);
                setVal('settings-order-wa', waNorm.intl);
                setVal('boss-phone-input', waNorm.intl);
                setVal('admin-pin-config', bossPin);
                setText('store-id-display', storeId);
                setText('branch-name-display', `${branchName} (${tenantId})`);
                setText('preview-company-name', companyName);
                setText('preview-company-footer', `${companyName} | ${branchName}`);
                setText('branding-ticket-name', companyName);

                const h1 = doc.getElementById('main-brand-logo');
                if (h1) h1.textContent = companyName;
            }

            const sRef = deps.getSettingsRef();
            Object.assign(sRef, {
                companyName,
                businessName: companyName,
                appName: companyName,
                storeName: branchName,
                brandName: companyName,
                branchName,
                companyFooter: `${companyName} | ${branchName}`,
                mobileTitle: companyName.toUpperCase(),
                storeId,
                tenantId,
                storeType,
                exchangeRate,
                euroRate,
                pmBank,
                bankName: pmBank,
                pmPhone: pmPhoneNorm.local,
                pmCi: pmDocNorm.formatted,
                rif: pmDocNorm.formatted,
                bossPhone: waNorm.intl,
                whatsappNumber: waNorm.intl,
                orderWhatsApp: waNorm.intl,
                bossName,
                bossUsername,
                bossPin,
                adminPin: bossPin,
                productionMode,
                disableTestPins: productionMode,
                allowTestPins: !productionMode,
                vigilanteBaseEmail,
                vigilanteAliasEmail,
                publicDomain: rawDomInput ? normalizedDomainUrl : '',
                cloudflareDomain: cloudflareHostname || sRef.cloudflareDomain || '',
                cloudflareToken: cloudflareToken || sRef.cloudflareToken || '',
                setupCompletedAt: new Date().toISOString()
            });
            root.settings = sRef;

            if (deps.storage) {
                deps.storage.setItem('freshpos_settings', JSON.stringify(sRef));
                deps.storage.setItem('business_name', companyName);
                deps.storage.setItem('boss_name', bossName);
                deps.storage.setItem('boss_phone', waNorm.intl);
                deps.storage.setItem('cf_tienda_id', storeId);
                deps.storage.setItem('boss_tenant_id', tenantId);
            }

            if (typeof deps.migrateLegacyFn === 'function') {
                deps.migrateLegacyFn();
            }
            if (typeof deps.setCategoriesFn === 'function') {
                deps.setCategoriesFn(chosenCategories);
            } else if (deps.storage) {
                deps.storage.setItem(`freshpos_categories_${storeId}`, JSON.stringify(chosenCategories));
            }

            let purgedCount = 0;
            if (rawState.purgeDemos && typeof deps.purgeDemoProductsFn === 'function') {
                try {
                    purgedCount = (await deps.purgeDemoProductsFn(true)) || 0;
                } catch (_) {}
            }

            if (typeof deps.saveSettingsFn === 'function') {
                deps.saveSettingsFn(false);
            }
            if (typeof deps.renderStoreBadgeFn === 'function') {
                deps.renderStoreBadgeFn();
            }
            if (typeof root.setStoreType === 'function') {
                try { root.setStoreType(storeType); } catch (_) {}
            }

            checks.push({
                id: 'identity',
                status: 'ok',
                title: 'Identidad Multi-Tenant y Monedas',
                detail: `${companyName} · Sede "${branchName}" (${storeId} / ${tenantId}) · USD ${exchangeRate} Bs · EUR ${euroRate} Bs${purgedCount > 0 ? ` · ${purgedCount} demos limpiados` : ''}`
            });
        } catch (err) {
            checks.push({
                id: 'identity',
                status: 'error',
                title: 'Identidad Multi-Tenant y Monedas',
                detail: err.message || 'Error guardando configuración base'
            });
        }

        // ---------------------------------------------------------------------
        // CHECK 2: SQLITE LOCAL (SUCURSAL + DUEÑO PBKDF2 + CAJERO + CIERRE 1234)
        // ---------------------------------------------------------------------
        let createdBossUser = null;
        let createdCashierUser = null;
        let deactivatedDefaultAdmin = false;

        try {
            if (!deps.db) {
                throw new Error('Puente SQLite (window.db) no disponible en este entorno');
            }

            if (typeof deps.db.saveStore === 'function') {
                await deps.db.saveStore({
                    id: storeId,
                    name: branchName,
                    brand_name: companyName,
                    store_type: storeType,
                    tenant_id: tenantId,
                    status: 'online',
                    created_at: new Date().toISOString()
                });
            }

            if (typeof deps.db.migrateOrphanData === 'function') {
                try { await deps.db.migrateOrphanData(storeId); } catch (_) {}
            }

            const existingUsers = typeof deps.db.getUsers === 'function'
                ? ((await deps.db.getUsers()) || [])
                : [];

            // Crear o actualizar usuario Dueño (rol: boss)
            const prevBoss = existingUsers.find(u => u && String(u.username || '').toLowerCase() === bossUsername);
            const bossCrypto = await derivePbkdf2(bossPin, null, deps);
            createdBossUser = {
                id: (prevBoss && prevBoss.id) || `usr_${bossUsername}_${Date.now().toString().slice(-4)}`,
                store_id: storeId,
                username: bossUsername,
                password_hash: bossCrypto.hash,
                salt: bossCrypto.salt,
                role: 'boss',
                name: bossName,
                active: 1,
                created_at: (prevBoss && prevBoss.created_at) || new Date().toISOString()
            };

            if (typeof deps.db.saveUser === 'function') {
                await deps.db.saveUser(createdBossUser);
            }

            // Crear o actualizar primer Cajero opcional
            if (rawState.createCashier) {
                const cashierUsername = slugifyIdentifier(rawState.cashierUsername || 'caja1', 24);
                const cashierName = String(rawState.cashierName).trim();
                const cashierPin = String(rawState.cashierPin).trim();
                const prevCashier = existingUsers.find(u => u && String(u.username || '').toLowerCase() === cashierUsername);
                const cashierCrypto = await derivePbkdf2(cashierPin, null, deps);
                createdCashierUser = {
                    id: (prevCashier && prevCashier.id) || `usr_${cashierUsername}_${Date.now().toString().slice(-4)}`,
                    store_id: storeId,
                    username: cashierUsername,
                    password_hash: cashierCrypto.hash,
                    salt: cashierCrypto.salt,
                    role: 'cashier',
                    name: cashierName,
                    active: 1,
                    created_at: (prevCashier && prevCashier.created_at) || new Date().toISOString()
                };
                if (typeof deps.db.saveUser === 'function') {
                    await deps.db.saveUser(createdCashierUser);
                }
            }

            // Desactivar cuenta de fábrica `admin` si todavía conserva el PIN '1234'
            if (productionMode && bossUsername !== 'admin') {
                const factoryAdmin = existingUsers.find(u => u && u.username === 'admin' && u.active !== 0 && u.salt && u.password_hash);
                if (factoryAdmin) {
                    const test1234 = await derivePbkdf2('1234', factoryAdmin.salt, deps);
                    if (test1234.hash === factoryAdmin.password_hash) {
                        if (typeof deps.db.saveUser === 'function') {
                            await deps.db.saveUser(Object.assign({}, factoryAdmin, { active: 0 }));
                            deactivatedDefaultAdmin = true;
                        }
                    }
                }
            }

            // Registrar longitud de PIN en FastAuth para auto-submit fluido en las tarjetas de login
            if (deps.fastAuth && typeof deps.fastAuth._saveKnownPinLength === 'function') {
                deps.fastAuth._saveKnownPinLength(bossUsername, bossPin.length);
                if (createdCashierUser) {
                    deps.fastAuth._saveKnownPinLength(createdCashierUser.username, String(rawState.cashierPin).trim().length);
                }
            } else if (deps.storage) {
                try {
                    const map = JSON.parse(deps.storage.getItem('fast_auth_pin_lengths') || '{}');
                    map[bossUsername] = bossPin.length;
                    if (createdCashierUser) map[createdCashierUser.username] = String(rawState.cashierPin).trim().length;
                    deps.storage.setItem('fast_auth_pin_lengths', JSON.stringify(map));
                } catch (_) {}
            }

            if (deps.fastAuth && typeof deps.fastAuth.loadUsersAndStores === 'function') {
                await deps.fastAuth.loadUsersAndStores();
            }

            checks.push({
                id: 'sqlite_auth',
                status: 'ok',
                title: 'SQLite + Seguridad PBKDF2-SHA256',
                detail: `Titular "${bossName}" (@${bossUsername})${createdCashierUser ? ` + Cajero "${createdCashierUser.name}" (@${createdCashierUser.username})` : ''}${productionMode ? ' · PINs demo bloqueados' : ''}${deactivatedDefaultAdmin ? ' · admin:1234 desactivado' : ''}`
            });
        } catch (err) {
            checks.push({
                id: 'sqlite_auth',
                status: 'warn',
                title: 'SQLite + Seguridad PBKDF2-SHA256',
                detail: err.message || 'No se pudo verificar SQLite en este entorno'
            });
        }

        // ---------------------------------------------------------------------
        // CHECK 3: PROCESO PRINCIPAL ELECTRON (settings.json + boss_pin.json)
        // ---------------------------------------------------------------------
        try {
            if (deps.electronAPI && typeof deps.electronAPI.saveData === 'function') {
                let prevDiskSettings = {};
                if (typeof deps.electronAPI.loadData === 'function') {
                    const loaded = await deps.electronAPI.loadData({ filename: 'settings.json' });
                    if (loaded && loaded.success && loaded.data && typeof loaded.data === 'object') {
                        prevDiskSettings = loaded.data;
                    }
                }
                const mergedDiskSettings = Object.assign({}, prevDiskSettings, deps.getSettingsRef());
                const sRes = await deps.electronAPI.saveData({
                    filename: 'settings.json',
                    data: mergedDiskSettings
                });
                const pRes = await deps.electronAPI.saveData({
                    filename: 'boss_pin.json',
                    data: {
                        pin: bossPin,
                        bossName,
                        bossUsername,
                        updatedAt: new Date().toISOString()
                    }
                });

                if ((sRes && sRes.success === false) || (pRes && pRes.success === false)) {
                    throw new Error((sRes && sRes.error) || (pRes && pRes.error) || 'Error escribiendo archivos en userData');
                }

                checks.push({
                    id: 'main_ipc',
                    status: 'ok',
                    title: 'Servidor Local y App Jefe (/api/boss & /api/mobile)',
                    detail: 'settings.json y boss_pin.json sincronizados en caliente sin reiniciar'
                });
            } else {
                checks.push({
                    id: 'main_ipc',
                    status: 'warn',
                    title: 'Servidor Local Electron',
                    detail: 'Modo navegador/test (sin IPC saveData); persistido en almacenamiento local'
                });
            }
        } catch (err) {
            checks.push({
                id: 'main_ipc',
                status: 'error',
                title: 'Servidor Local y App Jefe',
                detail: err.message || 'Fallo al sincronizar settings.json'
            });
        }

        // ---------------------------------------------------------------------
        // CHECK 4: CANALES DE COBRO, WHATSAPP CORTE Z Y VIGILANTE
        // ---------------------------------------------------------------------
        checks.push({
            id: 'payments',
            status: 'ok',
            title: 'Pasarela Pago Móvil, Corte Z y Vigilante',
            detail: `${pmBank} · ${pmPhoneNorm.local} · ${pmDocNorm.formatted} · WhatsApp +${waNorm.intl}${vigilanteAliasEmail ? ` · Alias ${vigilanteAliasEmail}` : ''}`
        });

        // ---------------------------------------------------------------------
        // CHECK 5: NUBE SUPABASE MULTI-SUCURSAL (cloudSync.configure)
        // ---------------------------------------------------------------------
        try {
            if (deps.cloudSync && typeof deps.cloudSync.configure === 'function') {
                const cfgRes = await deps.cloudSync.configure({
                    storeId,
                    tenantId,
                    storeName: branchName,
                    brandName: companyName,
                    storeType,
                    exchangeRate,
                    euroRate,
                    pmBank,
                    pmPhone: pmPhoneNorm.local,
                    pmCi: pmDocNorm.formatted,
                    whatsappNumber: waNorm.intl,
                    bossPhone: waNorm.intl,
                    bossName,
                    productionMode,
                    disableTestPins: productionMode,
                    vigilanteAliasEmail,
                    ...(cloudflareHostname ? { cloudflareDomain: cloudflareHostname } : {}),
                    ...(cloudflareToken ? { cloudflareToken } : {})
                });

                if (cfgRes && cfgRes.success === false) {
                    throw new Error(cfgRes.error || 'Error configurando CloudSync');
                }

                let cloudStatus = null;
                if (typeof deps.cloudSync.getStatus === 'function') {
                    try { cloudStatus = await deps.cloudSync.getStatus(); } catch (_) {}
                }

                if (typeof deps.syncProductsToMobileFn === 'function') {
                    try { deps.syncProductsToMobileFn(); } catch (_) {}
                }

                const isEnabled = !cloudStatus || cloudStatus.enabled !== false;
                checks.push({
                    id: 'cloud_sync',
                    status: isEnabled ? 'ok' : 'warn',
                    title: 'Sincronización Nube Supabase',
                    detail: isEnabled
                        ? `Tienda "${storeId}" registrada bajo "${tenantId}" (${storeType === 'warehouse' ? 'Almacén' : 'Tienda/Kiosko'})`
                        : 'Guardado localmente · La cola Offline-First sincronizará apenas haya internet'
                });
            } else {
                checks.push({
                    id: 'cloud_sync',
                    status: 'warn',
                    title: 'Sincronización Nube Supabase',
                    detail: 'Módulo CloudSync no activo en esta sesión; operando 100% Offline-First'
                });
            }
        } catch (err) {
            checks.push({
                id: 'cloud_sync',
                status: 'warn',
                title: 'Sincronización Nube Supabase',
                detail: `Modo Offline-First activo (${err.message || 'sin conexión temporal'})`
            });
        }

        // Resolver mejor URL viva para los QRs (evita entregar un QR con Error 1033 de Cloudflare)
        const liveQuickTunnel = root.lastRemoteUrl ? String(root.lastRemoteUrl).replace(/\/+$/, '') : '';
        let effectiveOrigin = (!cloudflareToken && !rawState.publicDomain && liveQuickTunnel)
            ? liveQuickTunnel
            : publicDomain;
        let qrFallbackNotice = '';

        // Si el usuario escribió un dominio Cloudflare sin pegar Token y hay túnel rápido activo en memoria, evitar Error 1033 incluso sin IPC
        if (rawDomInput && !cloudflareToken && liveQuickTunnel) {
            effectiveOrigin = liveQuickTunnel;
            qrFallbackNotice = `Para activar tu dominio fijo (${normalizedDomainUrl}) falta pegar su Token (eyJh...) de Cloudflare Tunnel. Mientras tanto, tus 2 QRs usan el enlace de internet activo (${liveQuickTunnel}).`;
        }

        if (deps.electronAPI && typeof deps.electronAPI.getConnectionDiagnostics === 'function') {
            try {
                const probeTarget = rawDomInput ? normalizedDomainUrl : '';
                const diag = await deps.electronAPI.getConnectionDiagnostics(probeTarget);
                if (diag) {
                    const liveAlt = (diag.tunnelUrl || liveQuickTunnel || diag.localOrigin || '').replace(/\/+$/, '');
                    if (!probeTarget && liveAlt) {
                        effectiveOrigin = liveAlt;
                        qrFallbackNotice = '';
                    } else if (probeTarget && diag.domainCheck) {
                        if (diag.domainCheck.reachable && !diag.domainCheck.isCloudflare1033) {
                            effectiveOrigin = normalizedDomainUrl;
                            qrFallbackNotice = '';
                        } else if (liveAlt) {
                            effectiveOrigin = liveAlt;
                            qrFallbackNotice = diag.domainCheck.isCloudflare1033
                                ? `Tu dominio ${probeTarget} devolvió Error 1033 en Cloudflare porque falta su Token (eyJh...) en esta PC. Se generaron tus QRs con el enlace de internet activo (${liveAlt}).`
                                : `Tu dominio ${probeTarget} no respondió ahora. Se generaron tus QRs con el enlace activo (${liveAlt}).`;
                        }
                    }
                }
            } catch (_) {}
        }

        const hasHardError = checks.some(c => c.status === 'error');
        const urls = {
            mobileClientUrl: `${effectiveOrigin}/mobile/?store=${encodeURIComponent(storeId)}`,
            bossAppUrl: `${effectiveOrigin}/jefe/?tenant=${encodeURIComponent(tenantId)}&store=${encodeURIComponent(storeId)}`,
            vigilanteAliasEmail
        };

        // Refrescar inmediatamente la vista de Conexiones (#view-server) con los nuevos links multi-tenant
        try {
            if (root.ConnectionsHub && typeof root.ConnectionsHub.refresh === 'function') {
                await root.ConnectionsHub.refresh(false);
            } else if (typeof root.renderServerQRs === 'function') {
                root.renderServerQRs();
            }
        } catch (_) {}

        return {
            ok: !hasHardError,
            storeId,
            tenantId,
            storeType,
            companyName,
            branchName,
            bossUser: createdBossUser,
            cashierUser: createdCashierUser,
            deactivatedDefaultAdmin,
            checks,
            urls,
            effectiveOrigin,
            qrFallbackNotice
        };
    }

    // =========================================================================
    // 4. CONTROLADOR DE UI EDITORIAL BICOLOR EN 6 PASOS (#setup-wizard)
    // =========================================================================

    const FirstTimeSetup = {
        currentStep: 1,
        totalSteps: 6,
        storeIdManuallyEdited: false,
        tenantIdManuallyEdited: false,
        lastVerificationResult: null,
        state: {
            companyName: '',
            branchName: 'Sede Principal',
            storeType: 'kiosko',
            isExistingTenant: false,
            storeId: '',
            tenantId: '',
            bossName: '',
            bossUsername: 'dueno',
            bossPin: '',
            bossPinConfirm: '',
            productionMode: true,
            createCashier: false,
            cashierName: 'Caja 1',
            cashierUsername: 'caja1',
            cashierPin: '',
            exchangeRate: 70.00,
            euroRate: 76.00,
            categories: ['Víveres', 'Bebidas', 'Charcutería', 'Limpieza', 'General'],
            purgeDemos: true,
            pmBank: 'Banesco (0134)',
            pmPhone: '',
            pmCi: '',
            bossPhone: '',
            vigilanteBaseEmail: '',
            publicDomain: '',
            cloudflareDomain: '',
            cloudflareToken: ''
        },

        hydrateFromCurrentSettings() {
            const s = (typeof settings !== 'undefined' && settings) ? settings : (root.settings || {});
            const existingCompany = (s.companyName && s.companyName !== 'Caja Fresh POS' && s.companyName !== 'Caja Fresh')
                ? s.companyName
                : '';

            if (existingCompany) this.state.companyName = existingCompany;
            if (s.branchName) this.state.branchName = s.branchName;
            if (s.storeType === 'warehouse' || s.storeType === 'kiosko') this.state.storeType = s.storeType;

            if (s.storeId && !RESERVED_STORE_IDS.has(s.storeId)) {
                this.state.storeId = s.storeId;
                this.storeIdManuallyEdited = true;
            } else if (this.state.companyName) {
                this.state.storeId = deriveStoreId(this.state.companyName, this.state.branchName);
            }

            if (s.tenantId && !RESERVED_TENANT_IDS.has(s.tenantId)) {
                this.state.tenantId = s.tenantId;
                this.tenantIdManuallyEdited = true;
            } else if (this.state.companyName) {
                this.state.tenantId = deriveTenantId(this.state.companyName);
            }

            if (Number(s.exchangeRate) > 0) this.state.exchangeRate = Number(s.exchangeRate);
            if (Number(s.euroRate) > 0) this.state.euroRate = Number(s.euroRate);
            if (s.pmBank) this.state.pmBank = s.pmBank;
            if (s.pmPhone) this.state.pmPhone = s.pmPhone;
            if (s.pmCi) this.state.pmCi = s.pmCi;
            if (s.bossPhone) this.state.bossPhone = s.bossPhone;
            if (s.bossName) this.state.bossName = s.bossName;
            if (s.bossUsername) this.state.bossUsername = s.bossUsername;
            if (s.vigilanteBaseEmail) this.state.vigilanteBaseEmail = s.vigilanteBaseEmail;
            if (s.cloudflareDomain) this.state.cloudflareDomain = s.cloudflareDomain;
            if (s.cloudflareToken) this.state.cloudflareToken = s.cloudflareToken;
            if (s.publicDomain && s.cloudflareToken) this.state.publicDomain = s.publicDomain;

            if (typeof categories !== 'undefined' && Array.isArray(categories) && categories.length > 0) {
                this.state.categories = Array.from(new Set(categories));
            }
        },

        mountShell() {
            if (typeof document === 'undefined') return null;
            const modal = document.getElementById('setup-wizard');
            if (!modal) return null;

            modal.innerHTML = `
                <div class="bg-[#FFFFFF] text-[#141413] rounded-[10px] shadow-2xl w-full max-w-2xl mx-4 overflow-hidden border border-[#D8D5CC] flex flex-col max-h-[92vh]">
                    <!-- Barra superior de progreso -->
                    <div class="h-1.5 bg-[#EAE7DF] w-full">
                        <div id="fts-progress-bar" class="h-full bg-[#1D4ED8] transition-all duration-300" style="width:16.6%"></div>
                    </div>

                    <!-- Encabezado Editorial -->
                    <div class="px-6 py-4 bg-[#F7F6F2] border-b border-[#E2DFD7] flex items-center justify-between shrink-0">
                        <div>
                            <div class="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[#6B6860]" id="fts-step-kicker">PASO 1 DE 6 · PUESTA EN MARCHA</div>
                            <h2 class="text-base font-extrabold text-[#141413] tracking-tight mt-0.5" id="fts-step-title">Identidad del Comercio y Sucursal</h2>
                        </div>
                        <button type="button" id="fts-close-btn"
                            class="px-2.5 py-1.5 rounded-[6px] border border-[#D8D5CC] bg-white hover:bg-[#EAE7DF] text-[11px] font-bold text-[#57554F] transition-colors cursor-pointer">
                            Posponer ✕
                        </button>
                    </div>

                    <!-- Riel de 6 pasos -->
                    <div class="px-6 py-2.5 bg-white border-b border-[#EAE7DF] grid grid-cols-6 gap-1.5 shrink-0 text-[10px] font-bold" id="fts-step-rail"></div>

                    <!-- Alerta de validación inline -->
                    <div id="fts-error-banner" class="hidden mx-6 mt-4 px-3.5 py-2.5 rounded-[6px] bg-[#FEF2F2] border border-[#FECACA] text-[#991B1B] text-xs font-semibold flex items-center gap-2 shrink-0">
                        <i class="fas fa-circle-exclamation shrink-0"></i>
                        <span id="fts-error-text"></span>
                    </div>

                    <!-- Cuerpo desplazable del paso actual -->
                    <div id="fts-body" class="p-6 overflow-y-auto flex-1 space-y-4"></div>

                    <!-- Pie de navegación -->
                    <div id="fts-footer" class="px-6 py-4 bg-[#F7F6F2] border-t border-[#E2DFD7] flex items-center justify-between gap-3 shrink-0"></div>
                </div>
            `;

            const closeBtn = document.getElementById('fts-close-btn');
            if (closeBtn) {
                closeBtn.onclick = () => this.dismiss();
            }
            modal.dataset.ftsMounted = 'true';
            return modal;
        },

        open(startStep) {
            if (typeof document === 'undefined') return;
            this.hydrateFromCurrentSettings();
            const modal = this.mountShell();
            if (!modal) return;
            this.currentStep = Number(startStep) >= 1 && Number(startStep) <= 6 ? Number(startStep) : 1;
            modal.classList.remove('hidden');
            this.render();
        },

        dismiss() {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('freshpos_wizard_done', 'true');
            }
            const modal = typeof document !== 'undefined' ? document.getElementById('setup-wizard') : null;
            if (modal) modal.classList.add('hidden');
        },

        showError(msg) {
            const banner = typeof document !== 'undefined' ? document.getElementById('fts-error-banner') : null;
            const text = typeof document !== 'undefined' ? document.getElementById('fts-error-text') : null;
            if (!banner || !text) return;
            if (!msg) {
                banner.classList.add('hidden');
                text.textContent = '';
            } else {
                text.textContent = msg;
                banner.classList.remove('hidden');
            }
        },

        collectCurrentStepInputs() {
            if (typeof document === 'undefined') return;
            const val = (id) => {
                const el = document.getElementById(id);
                return el ? el.value : undefined;
            };
            const checked = (id) => {
                const el = document.getElementById(id);
                return el ? !!el.checked : undefined;
            };

            if (this.currentStep === 1) {
                const c = val('fts-company');
                const b = val('fts-branch');
                const sid = val('fts-store-id');
                const tid = val('fts-tenant-id');
                if (c !== undefined) this.state.companyName = c;
                if (b !== undefined) this.state.branchName = b;
                if (sid !== undefined) this.state.storeId = slugifyIdentifier(sid, 40);
                if (tid !== undefined) this.state.tenantId = slugifyIdentifier(tid, 48);
            } else if (this.currentStep === 2) {
                const bn = val('fts-boss-name');
                const bu = val('fts-boss-user');
                const bp = val('fts-boss-pin');
                const bpc = val('fts-boss-pin-confirm');
                const pm = checked('fts-prod-mode');
                const cc = checked('fts-create-cashier');
                if (bn !== undefined) this.state.bossName = bn;
                if (bu !== undefined) this.state.bossUsername = slugifyIdentifier(bu, 24);
                if (bp !== undefined) this.state.bossPin = bp.replace(/\D/g, '');
                if (bpc !== undefined) this.state.bossPinConfirm = bpc.replace(/\D/g, '');
                if (pm !== undefined) this.state.productionMode = pm;
                if (cc !== undefined) this.state.createCashier = cc;
                if (this.state.createCashier) {
                    const cn = val('fts-cashier-name');
                    const cu = val('fts-cashier-user');
                    const cp = val('fts-cashier-pin');
                    if (cn !== undefined) this.state.cashierName = cn;
                    if (cu !== undefined) this.state.cashierUsername = slugifyIdentifier(cu, 24);
                    if (cp !== undefined) this.state.cashierPin = cp.replace(/\D/g, '');
                }
            } else if (this.currentStep === 3) {
                const usd = val('fts-usd-rate');
                const eur = val('fts-eur-rate');
                const pd = checked('fts-purge-demos');
                if (usd !== undefined) this.state.exchangeRate = usd;
                if (eur !== undefined) this.state.euroRate = eur;
                if (pd !== undefined) this.state.purgeDemos = pd;
                const catChecks = document.querySelectorAll('.fts-cat-checkbox:checked');
                if (catChecks && catChecks.length >= 0) {
                    const selected = Array.from(catChecks).map(el => el.value).filter(Boolean);
                    if (selected.length > 0 || document.querySelectorAll('.fts-cat-checkbox').length > 0) {
                        this.state.categories = selected;
                    }
                }
            } else if (this.currentStep === 4) {
                const bank = val('fts-pm-bank');
                const phone = val('fts-pm-phone');
                const ci = val('fts-pm-ci');
                const wa = val('fts-boss-wa');
                const vig = val('fts-vigilante-email');
                const dom = val('fts-public-domain');
                const cfTok = val('fts-cf-token');
                if (bank !== undefined) this.state.pmBank = bank;
                if (phone !== undefined) this.state.pmPhone = phone;
                if (ci !== undefined) this.state.pmCi = ci;
                if (wa !== undefined) this.state.bossPhone = wa;
                if (vig !== undefined) this.state.vigilanteBaseEmail = vig;
                if (dom !== undefined) {
                    this.state.publicDomain = dom;
                    this.state.cloudflareDomain = dom;
                }
                if (cfTok !== undefined) this.state.cloudflareToken = cfTok;
            }
        },

        async next() {
            this.collectCurrentStepInputs();
            this.showError('');

            if (this.currentStep <= 4) {
                const check = validateStep(this.currentStep, this.state);
                if (!check.ok) {
                    this.showError(check.error);
                    return false;
                }
            }

            if (this.currentStep === 4) {
                this.currentStep = 5;
                this.render();
                await this.runVerificationFlow();
                return true;
            }

            if (this.currentStep < this.totalSteps) {
                this.currentStep++;
                this.render();
            }
            return true;
        },

        back() {
            this.collectCurrentStepInputs();
            this.showError('');
            if (this.currentStep > 1) {
                this.currentStep--;
                this.render();
            }
        },

        async runVerificationFlow() {
            const body = typeof document !== 'undefined' ? document.getElementById('fts-body') : null;
            const nextBtn = typeof document !== 'undefined' ? document.getElementById('fts-next-btn') : null;
            if (nextBtn) {
                nextBtn.disabled = true;
                nextBtn.textContent = 'Verificando conexiones...';
            }
            if (body) {
                body.innerHTML = `
                    <div class="p-6 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[8px] text-center space-y-2">
                        <div class="w-10 h-10 rounded-[6px] bg-[#141413] text-white flex items-center justify-center mx-auto">
                            <i class="fas fa-rotate fa-spin"></i>
                        </div>
                        <p class="text-sm font-extrabold text-[#141413]">Conectando SQLite, Seguridad PBKDF2, Servidor Móvil y Supabase...</p>
                        <p class="text-xs text-[#6B6860]">Ejecutando diagnóstico pre-vuelo de 5 subsistemas.</p>
                    </div>
                `;
            }

            const result = await applyAndVerify(this.state);
            this.lastVerificationResult = result;
            this.render();
            return result;
        },

        async finishAndEnterPOS() {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('freshpos_wizard_done', 'true');
            }
            const modal = typeof document !== 'undefined' ? document.getElementById('setup-wizard') : null;
            if (modal) modal.classList.add('hidden');

            const bossWizard = typeof document !== 'undefined' ? document.getElementById('boss-wizard-overlay') : null;
            if (bossWizard) {
                bossWizard.classList.add('hidden');
                bossWizard.classList.remove('flex');
            }

            // Auto-iniciar sesión como el Dueño recién configurado
            if (typeof loginUser === 'function' && this.state.bossUsername && this.state.bossPin) {
                try {
                    await loginUser(this.state.bossUsername, this.state.bossPin);
                } catch (_) {}
            } else if (typeof root.loginUser === 'function' && this.state.bossUsername && this.state.bossPin) {
                try {
                    await root.loginUser(this.state.bossUsername, this.state.bossPin);
                } catch (_) {}
            }

            if (typeof renderProducts === 'function') renderProducts();
            if (typeof renderInventory === 'function') renderInventory();

            if (typeof localStorage !== 'undefined' && !localStorage.getItem('freshpos_master_tour_done') && root.Swal) {
                root.Swal.fire({
                    title: 'Terminal conectada y lista',
                    text: '¿Deseas hacer el recorrido guiado de 1 minuto para ubicar Cobro, Inventario, Clientes y Cierre Z?',
                    icon: 'success',
                    showCancelButton: true,
                    confirmButtonText: 'Iniciar Recorrido (1 min)',
                    cancelButtonText: 'Ir directo a vender',
                    confirmButtonColor: '#1D4ED8'
                }).then((res) => {
                    if (res && res.isConfirmed && typeof root.startMasterTour === 'function') {
                        root.startMasterTour();
                    }
                });
            }
        },

        render() {
            if (typeof document === 'undefined') return;
            const bar = document.getElementById('fts-progress-bar');
            const kicker = document.getElementById('fts-step-kicker');
            const titleEl = document.getElementById('fts-step-title');
            const rail = document.getElementById('fts-step-rail');
            const body = document.getElementById('fts-body');
            const footer = document.getElementById('fts-footer');
            if (!body || !footer) return;

            const stepMeta = [
                { num: 1, short: '1. Negocio', title: 'Identidad del Comercio y Sucursal' },
                { num: 2, short: '2. Seguridad', title: 'Cuenta del Dueño y Control de Acceso' },
                { num: 3, short: '3. Monedas', title: 'Tasas USD / EUR y Catálogo Inicial' },
                { num: 4, short: '4. Cobros', title: 'Pago Móvil, WhatsApp Corte Z y Vigilante' },
                { num: 5, short: '5. Chequeo', title: 'Diagnóstico Pre-Vuelo de Conexión' },
                { num: 6, short: '6. Kit QR', title: 'Kit de Puesta en Marcha y Códigos QR' }
            ];

            const current = stepMeta[this.currentStep - 1] || stepMeta[0];
            if (bar) bar.style.width = `${Math.round((this.currentStep / this.totalSteps) * 100)}%`;
            if (kicker) kicker.textContent = `PASO ${this.currentStep} DE ${this.totalSteps} · PUESTA EN MARCHA`;
            if (titleEl) titleEl.textContent = current.title;

            if (rail) {
                rail.innerHTML = stepMeta.map(m => {
                    const isActive = m.num === this.currentStep;
                    const isDone = m.num < this.currentStep;
                    const cls = isActive
                        ? 'bg-[#141413] text-[#F7F6F2] border-[#141413]'
                        : isDone
                            ? 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]'
                            : 'bg-[#F7F6F2] text-[#8E8B82] border-[#E2DFD7]';
                    return `<div class="px-2 py-1.5 rounded-[4px] border text-center truncate ${cls}">${isDone ? '✓ ' : ''}${m.short}</div>`;
                }).join('');
            }

            if (this.currentStep === 1) this.renderStep1(body, footer);
            else if (this.currentStep === 2) this.renderStep2(body, footer);
            else if (this.currentStep === 3) this.renderStep3(body, footer);
            else if (this.currentStep === 4) this.renderStep4(body, footer);
            else if (this.currentStep === 5) this.renderStep5(body, footer);
            else if (this.currentStep === 6) this.renderStep6(body, footer);
        },

        renderStep1(body, footer) {
            const s = this.state;
            body.innerHTML = `
                <p class="text-xs text-[#57554F] leading-relaxed">
                    Define la identidad única de tu negocio. Esto aísla tus ventas, inventario y cierres en la nube para que nunca se mezclen con otra tienda.
                </p>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">Nombre Comercial *</label>
                        <input id="fts-company" type="text" value="${escapeAttr(s.companyName)}" placeholder="Ej: Panadería Las Delicias"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 text-sm font-bold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">Nombre de esta Sede / Caja *</label>
                        <input id="fts-branch" type="text" value="${escapeAttr(s.branchName)}" placeholder="Ej: Sede Principal o Caja 1"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 text-sm font-bold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>
                </div>

                <div>
                    <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1.5">Función de esta Computadora *</label>
                    <div class="grid grid-cols-2 gap-3">
                        <button type="button" id="fts-type-kiosko"
                            class="p-3 rounded-[6px] border text-left transition-colors cursor-pointer ${s.storeType === 'kiosko' ? 'bg-[#141413] text-[#F7F6F2] border-[#141413]' : 'bg-[#F7F6F2] text-[#141413] border-[#D8D5CC] hover:bg-[#EAE7DF]'}">
                            <div class="text-xs font-extrabold flex items-center justify-between">
                                <span>Tienda / Punto de Venta</span>
                                <i class="fas fa-cash-register"></i>
                            </div>
                            <p class="text-[11px] mt-1 ${s.storeType === 'kiosko' ? 'text-[#D8D5CC]' : 'text-[#6B6860]'}">Cobra al público, imprime tickets y recibe pedidos móviles.</p>
                        </button>
                        <button type="button" id="fts-type-warehouse"
                            class="p-3 rounded-[6px] border text-left transition-colors cursor-pointer ${s.storeType === 'warehouse' ? 'bg-[#141413] text-[#F7F6F2] border-[#141413]' : 'bg-[#F7F6F2] text-[#141413] border-[#D8D5CC] hover:bg-[#EAE7DF]'}">
                            <div class="text-xs font-extrabold flex items-center justify-between">
                                <span>Almacén / Depósito Central</span>
                                <i class="fas fa-boxes-stacked"></i>
                            </div>
                            <p class="text-[11px] mt-1 ${s.storeType === 'warehouse' ? 'text-[#D8D5CC]' : 'text-[#6B6860]'}">Recibe mercancía mayorista y abastece a tus tiendas.</p>
                        </button>
                    </div>
                </div>

                <div class="p-3.5 bg-[#F7F6F2] border border-[#E2DFD7] rounded-[8px] space-y-3">
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-mono text-[10px] font-bold uppercase tracking-wider text-[#57554F]">Identificadores de Nube (Auto-generados)</span>
                        <label class="flex items-center gap-1.5 text-[11px] font-bold text-[#1D4ED8] cursor-pointer">
                            <input type="checkbox" id="fts-existing-tenant" ${s.isExistingTenant ? 'checked' : ''} class="accent-[#1D4ED8]">
                            <span>Es sucursal adicional de un negocio ya creado</span>
                        </label>
                    </div>

                    <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                            <label class="block text-[10px] font-bold text-[#57554F] mb-1">ID Único de esta Sucursal (store_id)</label>
                            <input id="fts-store-id" type="text" value="${escapeAttr(s.storeId)}" placeholder="ej: panaderia_delicias"
                                class="w-full bg-white border border-[#D8D5CC] rounded-[6px] py-2 px-2.5 font-mono text-xs font-bold text-[#141413] focus:border-[#1D4ED8] outline-none">
                        </div>
                        <div>
                            <label class="block text-[10px] font-bold text-[#57554F] mb-1">${s.isExistingTenant ? 'Pega el Tenant ID de tu Casa Matriz *' : 'ID de Grupo Empresarial (tenant_id)'}</label>
                            <input id="fts-tenant-id" type="text" value="${escapeAttr(s.tenantId)}" placeholder="ej: tenant_panaderia_delicias"
                                class="w-full bg-white border ${s.isExistingTenant ? 'border-[#1D4ED8]' : 'border-[#D8D5CC]'} rounded-[6px] py-2 px-2.5 font-mono text-xs font-bold text-[#141413] focus:border-[#1D4ED8] outline-none">
                        </div>
                    </div>
                </div>
            `;

            footer.innerHTML = `
                <span class="text-[11px] text-[#6B6860] font-medium">Aislamiento multi-sucursal activo</span>
                <button type="button" id="fts-next-btn"
                    class="px-5 py-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-bold rounded-[6px] text-xs uppercase tracking-wider transition-colors cursor-pointer">
                    Continuar a Seguridad <i class="fas fa-arrow-right ml-1.5"></i>
                </button>
            `;

            const compEl = document.getElementById('fts-company');
            const branchEl = document.getElementById('fts-branch');
            const sidEl = document.getElementById('fts-store-id');
            const tidEl = document.getElementById('fts-tenant-id');
            const existCheck = document.getElementById('fts-existing-tenant');

            const syncSlugs = () => {
                const c = compEl ? compEl.value : '';
                const b = branchEl ? branchEl.value : '';
                if (!this.storeIdManuallyEdited && sidEl) {
                    const nextSid = deriveStoreId(c, b);
                    sidEl.value = nextSid;
                    this.state.storeId = nextSid;
                }
                if (!this.tenantIdManuallyEdited && !this.state.isExistingTenant && tidEl) {
                    const nextTid = deriveTenantId(c);
                    tidEl.value = nextTid;
                    this.state.tenantId = nextTid;
                }
            };

            if (compEl) compEl.addEventListener('input', syncSlugs);
            if (branchEl) branchEl.addEventListener('input', syncSlugs);
            if (sidEl) {
                sidEl.addEventListener('input', () => {
                    this.storeIdManuallyEdited = true;
                });
            }
            if (tidEl) {
                tidEl.addEventListener('input', () => {
                    this.tenantIdManuallyEdited = true;
                });
            }
            if (existCheck) {
                existCheck.addEventListener('change', () => {
                    this.collectCurrentStepInputs();
                    this.state.isExistingTenant = existCheck.checked;
                    if (existCheck.checked) this.tenantIdManuallyEdited = true;
                    this.render();
                });
            }

            const btnK = document.getElementById('fts-type-kiosko');
            const btnW = document.getElementById('fts-type-warehouse');
            if (btnK) btnK.onclick = () => { this.collectCurrentStepInputs(); this.state.storeType = 'kiosko'; this.render(); };
            if (btnW) btnW.onclick = () => { this.collectCurrentStepInputs(); this.state.storeType = 'warehouse'; this.render(); };

            const nextBtn = document.getElementById('fts-next-btn');
            if (nextBtn) nextBtn.onclick = () => this.next();
        },

        renderStep2(body, footer) {
            const s = this.state;
            body.innerHTML = `
                <p class="text-xs text-[#57554F] leading-relaxed">
                    Crea la cuenta cifrada (PBKDF2-SHA256) del <b>Dueño</b>. Este mismo PIN te dará acceso total en la caja y en la <b>App Jefe (/jefe/)</b> desde tu teléfono.
                </p>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">Nombre del Dueño / Titular *</label>
                        <input id="fts-boss-name" type="text" value="${escapeAttr(s.bossName)}" placeholder="Ej: Carlos Rodríguez"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 text-sm font-bold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">Usuario de Acceso *</label>
                        <input id="fts-boss-user" type="text" value="${escapeAttr(s.bossUsername)}" placeholder="dueno"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-sm font-bold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">PIN Secreto Dueño (4 a 6 dígitos) *</label>
                        <input id="fts-boss-pin" type="password" inputmode="numeric" maxlength="6" value="${escapeAttr(s.bossPin)}" placeholder="••••"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-base tracking-[0.3em] text-center font-extrabold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">Confirmar PIN Dueño *</label>
                        <input id="fts-boss-pin-confirm" type="password" inputmode="numeric" maxlength="6" value="${escapeAttr(s.bossPinConfirm)}" placeholder="••••"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-base tracking-[0.3em] text-center font-extrabold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>
                </div>

                <div class="p-3.5 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[8px] space-y-3">
                    <label class="flex items-start gap-2.5 cursor-pointer">
                        <input type="checkbox" id="fts-prod-mode" ${s.productionMode ? 'checked' : ''} class="accent-[#1D4ED8] mt-0.5 w-4 h-4">
                        <div>
                            <span class="text-xs font-extrabold text-[#141413] block">Activar Candado Comercial de Producción (Recomendado)</span>
                            <span class="text-[11px] text-[#6B6860]">Bloquea los PINs de demostración (2008+ / 2008-) y desactiva el usuario de fábrica admin:1234.</span>
                        </div>
                    </label>

                    <div class="border-t border-[#E2DFD7] pt-3">
                        <label class="flex items-center gap-2.5 cursor-pointer">
                            <input type="checkbox" id="fts-create-cashier" ${s.createCashier ? 'checked' : ''} class="accent-[#1D4ED8] w-4 h-4">
                            <span class="text-xs font-extrabold text-[#141413]">Crear también mi primer usuario Cajero (solo ventas y cierre ciego)</span>
                        </label>
                    </div>

                    ${s.createCashier ? `
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1">
                        <div>
                            <label class="block text-[10px] font-bold text-[#57554F] mb-1">Nombre Cajero *</label>
                            <input id="fts-cashier-name" type="text" value="${escapeAttr(s.cashierName)}" placeholder="Caja 1"
                                class="w-full bg-white border border-[#D8D5CC] rounded-[6px] py-2 px-2.5 text-xs font-bold text-[#141413] outline-none">
                        </div>
                        <div>
                            <label class="block text-[10px] font-bold text-[#57554F] mb-1">Usuario *</label>
                            <input id="fts-cashier-user" type="text" value="${escapeAttr(s.cashierUsername)}" placeholder="caja1"
                                class="w-full bg-white border border-[#D8D5CC] rounded-[6px] py-2 px-2.5 font-mono text-xs font-bold text-[#141413] outline-none">
                        </div>
                        <div>
                            <label class="block text-[10px] font-bold text-[#57554F] mb-1">PIN Cajero (4-6 díg.) *</label>
                            <input id="fts-cashier-pin" type="password" inputmode="numeric" maxlength="6" value="${escapeAttr(s.cashierPin)}" placeholder="••••"
                                class="w-full bg-white border border-[#D8D5CC] rounded-[6px] py-2 px-2.5 font-mono text-xs tracking-widest text-center font-extrabold text-[#141413] outline-none">
                        </div>
                    </div>
                    ` : ''}
                </div>
            `;

            footer.innerHTML = `
                <button type="button" id="fts-back-btn"
                    class="px-4 py-2.5 border border-[#D8D5CC] bg-white hover:bg-[#EAE7DF] text-[#141413] font-bold rounded-[6px] text-xs cursor-pointer">
                    <i class="fas fa-arrow-left mr-1"></i> Atrás
                </button>
                <button type="button" id="fts-next-btn"
                    class="px-5 py-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-bold rounded-[6px] text-xs uppercase tracking-wider transition-colors cursor-pointer">
                    Continuar a Monedas <i class="fas fa-arrow-right ml-1.5"></i>
                </button>
            `;

            const cc = document.getElementById('fts-create-cashier');
            if (cc) {
                cc.addEventListener('change', () => {
                    this.collectCurrentStepInputs();
                    this.render();
                });
            }
            document.getElementById('fts-back-btn').onclick = () => this.back();
            document.getElementById('fts-next-btn').onclick = () => this.next();
        },

        renderStep3(body, footer) {
            const s = this.state;
            const allCats = Array.from(new Set([...DEFAULT_CATEGORIES, ...(s.categories || [])]));

            body.innerHTML = `
                <p class="text-xs text-[#57554F] leading-relaxed">
                    Configura las tasas multimoneda iniciales (podrás sincronizarlas con BCV o ajustarlas desde la barra superior en cualquier momento).
                </p>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div class="p-3.5 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[8px]">
                        <div class="flex items-center justify-between mb-1.5">
                            <label class="text-[10px] font-bold uppercase tracking-wider text-[#57554F]">Tasa Dólar (1 USD → Bs) *</label>
                            <button type="button" id="fts-fetch-bcv-btn" class="text-[10px] font-extrabold text-[#1D4ED8] hover:underline cursor-pointer">
                                <i class="fas fa-arrows-rotate mr-0.5"></i> Consultar BCV
                            </button>
                        </div>
                        <input id="fts-usd-rate" type="number" step="0.01" min="0.01" value="${escapeAttr(s.exchangeRate)}"
                            class="w-full bg-white border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-lg font-extrabold text-[#141413] focus:border-[#1D4ED8] outline-none">
                    </div>

                    <div class="p-3.5 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[8px]">
                        <div class="flex items-center justify-between mb-1.5">
                            <label class="text-[10px] font-bold uppercase tracking-wider text-[#57554F]">Tasa Euro (1 EUR → Bs) *</label>
                            <span class="font-mono text-[10px] text-[#6B6860]">Multimoneda activa</span>
                        </div>
                        <input id="fts-eur-rate" type="number" step="0.01" min="0.01" value="${escapeAttr(s.euroRate)}"
                            class="w-full bg-white border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-lg font-extrabold text-[#141413] focus:border-[#1D4ED8] outline-none">
                    </div>
                </div>

                <div>
                    <div class="flex items-center justify-between mb-2">
                        <label class="text-[10px] font-bold uppercase tracking-wider text-[#57554F]">Categorías Iniciales del Catálogo *</label>
                        <div class="flex gap-1.5">
                            <input id="fts-custom-cat" type="text" placeholder="Añadir otra..."
                                class="bg-[#F7F6F2] border border-[#D8D5CC] rounded-[4px] px-2 py-1 text-[11px] font-semibold text-[#141413] outline-none w-32">
                            <button type="button" id="fts-add-cat-btn"
                                class="px-2.5 py-1 bg-[#141413] text-white rounded-[4px] text-[10px] font-bold uppercase cursor-pointer">
                                + Añadir
                            </button>
                        </div>
                    </div>
                    <div class="grid grid-cols-3 md:grid-cols-4 gap-2">
                        ${allCats.map(cat => {
                            const isChecked = (s.categories || []).includes(cat);
                            return `
                                <label class="flex items-center gap-2 p-2 rounded-[6px] border border-[#E2DFD7] bg-[#F7F6F2] has-[:checked]:bg-[#EFF6FF] has-[:checked]:border-[#1D4ED8] cursor-pointer text-xs font-bold text-[#141413]">
                                    <input type="checkbox" value="${escapeAttr(cat)}" ${isChecked ? 'checked' : ''} class="fts-cat-checkbox accent-[#1D4ED8]">
                                    <span class="truncate">${escapeHtml(cat)}</span>
                                </label>
                            `;
                        }).join('')}
                    </div>
                </div>

                <label class="flex items-center gap-2.5 p-3 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] cursor-pointer">
                    <input type="checkbox" id="fts-purge-demos" ${s.purgeDemos ? 'checked' : ''} class="accent-[#1D4ED8] w-4 h-4">
                    <div>
                        <span class="text-xs font-extrabold text-[#141413] block">Empezar con inventario limpio (eliminar productos de demostración)</span>
                        <span class="text-[11px] text-[#6B6860]">Desmárcalo solo si quieres hacer ventas de prueba con productos ficticios antes de cargar los tuyos.</span>
                    </div>
                </label>
            `;

            footer.innerHTML = `
                <button type="button" id="fts-back-btn"
                    class="px-4 py-2.5 border border-[#D8D5CC] bg-white hover:bg-[#EAE7DF] text-[#141413] font-bold rounded-[6px] text-xs cursor-pointer">
                    <i class="fas fa-arrow-left mr-1"></i> Atrás
                </button>
                <button type="button" id="fts-next-btn"
                    class="px-5 py-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-bold rounded-[6px] text-xs uppercase tracking-wider transition-colors cursor-pointer">
                    Continuar a Cobros <i class="fas fa-arrow-right ml-1.5"></i>
                </button>
            `;

            const addCatBtn = document.getElementById('fts-add-cat-btn');
            const customCatInp = document.getElementById('fts-custom-cat');
            if (addCatBtn && customCatInp) {
                addCatBtn.onclick = () => {
                    const newCat = customCatInp.value.trim();
                    if (!newCat) return;
                    this.collectCurrentStepInputs();
                    if (!this.state.categories.includes(newCat)) {
                        this.state.categories.push(newCat);
                    }
                    this.render();
                };
            }

            const bcvBtn = document.getElementById('fts-fetch-bcv-btn');
            if (bcvBtn) {
                bcvBtn.onclick = async () => {
                    bcvBtn.textContent = 'Consultando...';
                    try {
                        if (typeof fetchDailyRate === 'function') {
                            await fetchDailyRate(true);
                        } else if (typeof root.fetchDailyRate === 'function') {
                            await root.fetchDailyRate(true);
                        }
                        const sRef = (typeof settings !== 'undefined' && settings) ? settings : (root.settings || {});
                        if (Number(sRef.exchangeRate) > 0) {
                            this.state.exchangeRate = Number(sRef.exchangeRate);
                            this.state.euroRate = Number(sRef.euroRate) > 0
                                ? Number(sRef.euroRate)
                                : Number((Number(sRef.exchangeRate) * 1.09).toFixed(2));
                            this.render();
                            return;
                        }
                    } catch (_) {}
                    bcvBtn.textContent = 'Sin red (usa manual)';
                };
            }

            document.getElementById('fts-back-btn').onclick = () => this.back();
            document.getElementById('fts-next-btn').onclick = () => this.next();
        },

        renderStep4(body, footer) {
            const s = this.state;
            const aliasPreview = buildVigilanteAlias(s.vigilanteBaseEmail, s.storeId);

            body.innerHTML = `
                <p class="text-xs text-[#57554F] leading-relaxed">
                    Estos datos se muestran automáticamente en el <b>Terminal de Cobro (F2)</b> y en la <b>App Cliente (/mobile/)</b> para evitar errores al recibir transferencias o Pago Móvil.
                </p>

                <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">Banco Pago Móvil *</label>
                        <select id="fts-pm-bank"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-2.5 text-xs font-bold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                            ${VE_BANKS.map(b => `<option value="${escapeAttr(b)}" ${s.pmBank === b ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">Teléfono Pago Móvil *</label>
                        <input id="fts-pm-phone" type="text" value="${escapeAttr(s.pmPhone)}" placeholder="04141234567"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-xs font-bold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] font-bold uppercase tracking-wider text-[#57554F] mb-1">Cédula o RIF Titular *</label>
                        <input id="fts-pm-ci" type="text" value="${escapeAttr(s.pmCi)}" placeholder="V-12345678 o J-123456789"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-xs font-bold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                        <div class="flex items-center justify-between mb-1">
                            <label class="text-[10px] font-bold uppercase tracking-wider text-[#57554F]">WhatsApp Dueño (Reporte Corte Z)</label>
                            <button type="button" id="fts-copy-pm-phone" class="text-[10px] font-bold text-[#1D4ED8] hover:underline cursor-pointer">
                                Usar mismo de Pago Móvil
                            </button>
                        </div>
                        <input id="fts-boss-wa" type="text" value="${escapeAttr(s.bossPhone)}" placeholder="04141234567 (se normaliza a 58...)"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-xs font-bold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                    </div>

                    <div>
                        <div class="flex items-center justify-between mb-1">
                            <label class="text-[10px] font-bold uppercase tracking-wider text-[#57554F]">Gmail Vigilante Pago Móvil (Opcional)</label>
                            <span class="font-mono text-[10px] text-[#1D4ED8] font-bold">+${escapeHtml(s.storeId || 'sucursal')}</span>
                        </div>
                        <input id="fts-vigilante-email" type="email" value="${escapeAttr(s.vigilanteBaseEmail)}" placeholder="Ej: vigilante.pagos@gmail.com"
                            class="w-full bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] py-2.5 px-3 font-mono text-xs font-semibold text-[#141413] focus:border-[#1D4ED8] focus:bg-white outline-none">
                        <div id="fts-vigilante-preview" class="text-[10px] text-[#57554F] font-mono mt-1 ${aliasPreview ? '' : 'hidden'}">
                            Alias: <strong class="text-[#141413]" id="fts-vigilante-alias-val">${escapeHtml(aliasPreview)}</strong>
                        </div>
                    </div>
                </div>

                <div class="p-3.5 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[8px] space-y-2.5">
                    <div class="flex items-center justify-between">
                        <span class="font-mono text-[10px] font-bold uppercase tracking-wider text-[#141413]">Cloudflare Tunnel · Dominio Fijo (Opcional)</span>
                        <span class="text-[10px] text-[#6B6860] font-semibold">Vacío = Túnel Rápido Automático sin Error 1033</span>
                    </div>
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        <div>
                            <label class="block text-[10px] font-bold text-[#57554F] mb-1">Dominio / Subdominio en Cloudflare</label>
                            <input id="fts-public-domain" type="text" value="${escapeAttr(s.cloudflareDomain || s.publicDomain)}" placeholder="Ej: puntopila.emprende.ve"
                                class="w-full bg-white border border-[#D8D5CC] rounded-[6px] py-2 px-2.5 font-mono text-xs font-bold text-[#141413] focus:border-[#1D4ED8] outline-none">
                        </div>
                        <div>
                            <label class="block text-[10px] font-bold text-[#57554F] mb-1">Token del Túnel (eyJh...)</label>
                            <input id="fts-cf-token" type="password" value="${escapeAttr(s.cloudflareToken)}" placeholder="Pega token o comando cloudflared"
                                class="w-full bg-white border border-[#D8D5CC] rounded-[6px] py-2 px-2.5 font-mono text-xs font-bold text-[#141413] focus:border-[#1D4ED8] outline-none">
                        </div>
                    </div>
                </div>
            `;

            footer.innerHTML = `
                <button type="button" id="fts-back-btn"
                    class="px-4 py-2.5 border border-[#D8D5CC] bg-white hover:bg-[#EAE7DF] text-[#141413] font-bold rounded-[6px] text-xs cursor-pointer">
                    <i class="fas fa-arrow-left mr-1"></i> Atrás
                </button>
                <button type="button" id="fts-next-btn"
                    class="px-5 py-2.5 bg-[#141413] hover:bg-[#1D4ED8] text-white font-bold rounded-[6px] text-xs uppercase tracking-wider transition-colors cursor-pointer">
                    <i class="fas fa-plug-circle-check mr-1.5"></i> Conectar Todo y Verificar
                </button>
            `;

            const copyPmBtn = document.getElementById('fts-copy-pm-phone');
            if (copyPmBtn) {
                copyPmBtn.onclick = () => {
                    const pmVal = document.getElementById('fts-pm-phone')?.value || '';
                    const waEl = document.getElementById('fts-boss-wa');
                    if (waEl && pmVal) waEl.value = pmVal;
                };
            }

            const vigInp = document.getElementById('fts-vigilante-email');
            if (vigInp) {
                vigInp.addEventListener('input', () => {
                    const previewBox = document.getElementById('fts-vigilante-preview');
                    const aliasVal = document.getElementById('fts-vigilante-alias-val');
                    const alias = buildVigilanteAlias(vigInp.value, this.state.storeId);
                    if (previewBox && aliasVal) {
                        aliasVal.textContent = alias;
                        previewBox.classList.toggle('hidden', !alias);
                    }
                });
            }

            document.getElementById('fts-back-btn').onclick = () => this.back();
            document.getElementById('fts-next-btn').onclick = () => this.next();
        },

        renderStep5(body, footer) {
            const res = this.lastVerificationResult;
            if (!res) {
                body.innerHTML = `<div class="p-6 text-center text-xs text-[#6B6860]">Iniciando verificación...</div>`;
                footer.innerHTML = '';
                return;
            }

            const badgeFor = (status) => {
                if (status === 'ok') return '<span class="px-2 py-0.5 rounded-[4px] bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46] font-mono text-[10px] font-bold uppercase">CONECTADO</span>';
                if (status === 'warn') return '<span class="px-2 py-0.5 rounded-[4px] bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] font-mono text-[10px] font-bold uppercase">OFFLINE READY</span>';
                return '<span class="px-2 py-0.5 rounded-[4px] bg-[#FEF2F2] border border-[#FECACA] text-[#991B1B] font-mono text-[10px] font-bold uppercase">REVISAR</span>';
            };

            body.innerHTML = `
                <div class="p-3.5 rounded-[8px] border ${res.ok ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]' : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'} flex items-center justify-between">
                    <div class="text-xs font-extrabold">
                        ${res.ok
                            ? 'Todos los módulos internos, usuarios cifrados y canales de sincronización quedaron enlazados.'
                            : (res.error || 'Uno de los módulos reportó un error. Revisa el detalle abajo.')}
                    </div>
                    <button type="button" id="fts-rerun-btn" class="px-2.5 py-1 bg-white border border-[#D8D5CC] rounded-[4px] text-[10px] font-bold text-[#141413] cursor-pointer shrink-0 ml-2">
                        Re-verificar
                    </button>
                </div>

                <div class="space-y-2.5">
                    ${(res.checks || []).map(c => `
                        <div class="p-3 bg-[#F7F6F2] border border-[#E2DFD7] rounded-[6px] flex items-start justify-between gap-3">
                            <div class="min-w-0">
                                <div class="text-xs font-extrabold text-[#141413]">${escapeHtml(c.title)}</div>
                                <div class="text-[11px] text-[#57554F] mt-0.5 break-words">${escapeHtml(c.detail)}</div>
                            </div>
                            <div class="shrink-0">${badgeFor(c.status)}</div>
                        </div>
                    `).join('')}
                </div>
            `;

            footer.innerHTML = `
                <button type="button" id="fts-back-btn"
                    class="px-4 py-2.5 border border-[#D8D5CC] bg-white hover:bg-[#EAE7DF] text-[#141413] font-bold rounded-[6px] text-xs cursor-pointer">
                    <i class="fas fa-arrow-left mr-1"></i> Corregir Datos
                </button>
                <button type="button" id="fts-next-btn" ${res.ok ? '' : 'disabled'}
                    class="px-5 py-2.5 ${res.ok ? 'bg-[#1D4ED8] hover:bg-[#1E40AF]' : 'bg-[#A3A098]'} text-white font-bold rounded-[6px] text-xs uppercase tracking-wider transition-colors cursor-pointer">
                    Ver Kit de QRs y Abrir Caja <i class="fas fa-qrcode ml-1.5"></i>
                </button>
            `;

            const rerun = document.getElementById('fts-rerun-btn');
            if (rerun) rerun.onclick = () => this.runVerificationFlow();
            document.getElementById('fts-back-btn').onclick = () => this.back();
            document.getElementById('fts-next-btn').onclick = () => {
                if (!res.ok) return;
                this.currentStep = 6;
                this.render();
            };
        },

        renderStep6(body, footer) {
            const liveHubUrls = (root.ConnectionsHub && root.ConnectionsHub.activeUrls) ? root.ConnectionsHub.activeUrls : null;
            const fallbackBase = liveHubUrls
                ? liveHubUrls.baseOrigin
                : (normalizePublicDomain(this.state.cloudflareDomain || this.state.publicDomain) || (root.lastRemoteUrl ? String(root.lastRemoteUrl).replace(/\/+$/, '') : 'http://localhost:3000'));
            const res = this.lastVerificationResult || {
                storeId: this.state.storeId,
                tenantId: this.state.tenantId,
                companyName: this.state.companyName,
                branchName: this.state.branchName,
                qrFallbackNotice: '',
                urls: {
                    mobileClientUrl: `${fallbackBase}/mobile/?store=${encodeURIComponent(this.state.storeId)}`,
                    bossAppUrl: `${fallbackBase}/jefe/?tenant=${encodeURIComponent(this.state.tenantId)}&store=${encodeURIComponent(this.state.storeId)}`,
                    vigilanteAliasEmail: buildVigilanteAlias(this.state.vigilanteBaseEmail, this.state.storeId)
                }
            };

            body.innerHTML = `
                ${res.qrFallbackNotice ? `
                <div class="p-3 rounded-[6px] bg-[#FFFBEB] border border-[#F59E0B] text-[#78350F] text-[11px] font-semibold leading-relaxed">
                    <i class="fas fa-triangle-exclamation mr-1 text-[#D97706]"></i> ${escapeHtml(res.qrFallbackNotice)}
                </div>
                ` : ''}
                <div class="p-3.5 bg-[#141413] text-[#F7F6F2] rounded-[8px] flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <div class="font-mono text-[10px] uppercase tracking-wider text-[#A3A098]">CREDENCIAL TITULAR ACTIVA</div>
                        <div class="text-xs font-bold mt-0.5">
                            Negocio: <span class="text-white">${escapeHtml(res.companyName)}</span> · Usuario: <span class="font-mono text-[#93C5FD]">@${escapeHtml(this.state.bossUsername)}</span> · PIN: <span class="font-mono">${'•'.repeat((this.state.bossPin || '0000').length)}</span>
                        </div>
                    </div>
                    <button type="button" id="fts-print-kit-btn"
                        class="px-3 py-1.5 bg-[#F7F6F2] hover:bg-white text-[#141413] rounded-[4px] text-[11px] font-extrabold cursor-pointer">
                        <i class="fas fa-print mr-1"></i> Imprimir QRs
                    </button>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <!-- QR App Cliente -->
                    <div class="p-4 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[8px] flex flex-col items-center text-center">
                        <span class="font-mono text-[10px] font-bold uppercase tracking-wider text-[#1D4ED8] mb-1">MOSTRADOR · ESQUIVAR LA COLA</span>
                        <h4 class="text-xs font-extrabold text-[#141413] mb-2">App Cliente (/mobile/)</h4>
                        <div id="fts-qr-mobile" class="p-2.5 bg-white border border-[#E2DFD7] rounded-[6px] mb-2.5 min-h-[132px] min-w-[132px] flex items-center justify-center"></div>
                        <input readonly value="${escapeAttr(res.urls.mobileClientUrl)}" id="fts-url-mobile"
                            class="w-full bg-white border border-[#D8D5CC] rounded-[4px] px-2 py-1 font-mono text-[10px] text-[#57554F] mb-2">
                        <button type="button" data-copy-target="fts-url-mobile"
                            class="fts-copy-btn w-full py-1.5 bg-white hover:bg-[#EAE7DF] border border-[#D8D5CC] rounded-[4px] text-[11px] font-bold text-[#141413] cursor-pointer">
                            <i class="fas fa-copy mr-1"></i> Copiar enlace Cliente
                        </button>
                    </div>

                    <!-- QR App Jefe -->
                    <div class="p-4 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[8px] flex flex-col items-center text-center">
                        <span class="font-mono text-[10px] font-bold uppercase tracking-wider text-[#141413] mb-1">SOLO USO DEL DUEÑO</span>
                        <h4 class="text-xs font-extrabold text-[#141413] mb-2">App Jefe (/jefe/ · Tu mismo PIN)</h4>
                        <div id="fts-qr-boss" class="p-2.5 bg-white border border-[#E2DFD7] rounded-[6px] mb-2.5 min-h-[132px] min-w-[132px] flex items-center justify-center"></div>
                        <input readonly value="${escapeAttr(res.urls.bossAppUrl)}" id="fts-url-boss"
                            class="w-full bg-white border border-[#D8D5CC] rounded-[4px] px-2 py-1 font-mono text-[10px] text-[#57554F] mb-2">
                        <button type="button" data-copy-target="fts-url-boss"
                            class="fts-copy-btn w-full py-1.5 bg-white hover:bg-[#EAE7DF] border border-[#D8D5CC] rounded-[4px] text-[11px] font-bold text-[#141413] cursor-pointer">
                            <i class="fas fa-copy mr-1"></i> Copiar enlace Jefe
                        </button>
                    </div>
                </div>

                ${res.urls.vigilanteAliasEmail ? `
                <div class="p-3 bg-[#EFF6FF] border border-[#BFDBFE] rounded-[6px] flex items-center justify-between gap-2">
                    <div class="min-w-0">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-[#1E40AF]">Alias Vigilante de Pago Móvil para tu Banco</div>
                        <div class="font-mono text-xs font-extrabold text-[#141413] truncate" id="fts-final-vigilante">${escapeHtml(res.urls.vigilanteAliasEmail)}</div>
                    </div>
                    <button type="button" id="fts-copy-vigilante"
                        class="px-3 py-1.5 bg-white border border-[#BFDBFE] rounded-[4px] text-[11px] font-bold text-[#1D4ED8] shrink-0 cursor-pointer">
                        Copiar Alias
                    </button>
                </div>
                ` : ''}
            `;

            footer.innerHTML = `
                <button type="button" id="fts-back-btn"
                    class="px-4 py-2.5 border border-[#D8D5CC] bg-white hover:bg-[#EAE7DF] text-[#141413] font-bold rounded-[6px] text-xs cursor-pointer">
                    <i class="fas fa-arrow-left mr-1"></i> Ver Chequeo
                </button>
                <button type="button" id="fts-finish-btn"
                    class="px-6 py-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-extrabold rounded-[6px] text-xs uppercase tracking-wider transition-colors cursor-pointer">
                    <i class="fas fa-cash-register mr-1.5"></i> Abrir Caja como Dueño
                </button>
            `;

            // Renderizar QRs con vendor/qrcode.min.js (soporta qrcode@1.5.1 toDataURL/toCanvas y constructores legacy)
            const renderQrBox = (containerId, textUrl) => {
                const box = document.getElementById(containerId);
                if (!box) return;
                box.innerHTML = '';
                if (root.QRCode && typeof root.QRCode.toDataURL === 'function') {
                    root.QRCode.toDataURL(textUrl, {
                        width: 132,
                        margin: 1,
                        color: { dark: '#141413', light: '#FFFFFF' }
                    }, (err, dataUrl) => {
                        if (!err && dataUrl) {
                            const img = document.createElement('img');
                            img.src = dataUrl;
                            img.alt = 'QR';
                            img.className = 'w-28 h-28 object-contain';
                            box.innerHTML = '';
                            box.appendChild(img);
                        } else {
                            box.innerHTML = `<span class="font-mono text-[10px] text-[#6B6860] break-all p-2">${escapeHtml(textUrl)}</span>`;
                        }
                    });
                    return;
                }
                if (typeof root.QRCode === 'function') {
                    try {
                        new root.QRCode(box, {
                            text: textUrl,
                            width: 116,
                            height: 116,
                            colorDark: '#141413',
                            colorLight: '#FFFFFF'
                        });
                        return;
                    } catch (_) {}
                }
                box.innerHTML = `<span class="font-mono text-[10px] text-[#6B6860] break-all p-2">${escapeHtml(textUrl)}</span>`;
            };

            renderQrBox('fts-qr-mobile', res.urls.mobileClientUrl);
            renderQrBox('fts-qr-boss', res.urls.bossAppUrl);

            document.querySelectorAll('.fts-copy-btn').forEach(btn => {
                btn.onclick = () => {
                    const targetId = btn.getAttribute('data-copy-target');
                    const inp = document.getElementById(targetId);
                    if (inp && navigator.clipboard) {
                        navigator.clipboard.writeText(inp.value).catch(() => {});
                        const orig = btn.innerHTML;
                        btn.textContent = '✓ Enlace copiado';
                        setTimeout(() => { btn.innerHTML = orig; }, 1600);
                    }
                };
            });

            const copyVig = document.getElementById('fts-copy-vigilante');
            if (copyVig) {
                copyVig.onclick = () => {
                    if (navigator.clipboard) {
                        navigator.clipboard.writeText(res.urls.vigilanteAliasEmail).catch(() => {});
                        copyVig.textContent = '✓ Copiado';
                        setTimeout(() => { copyVig.textContent = 'Copiar Alias'; }, 1600);
                    }
                };
            }

            const printKitBtn = document.getElementById('fts-print-kit-btn');
            if (printKitBtn) {
                printKitBtn.onclick = () => this.printCounterQrSheet(res);
            }

            document.getElementById('fts-back-btn').onclick = () => this.back();
            document.getElementById('fts-finish-btn').onclick = () => this.finishAndEnterPOS();
        },

        printCounterQrSheet(res) {
            if (typeof window === 'undefined' || typeof window.open !== 'function') return;
            const mobileCanvas = document.querySelector('#fts-qr-mobile canvas') || document.getElementById('qr-mobile');
            const mobileImg = document.querySelector('#fts-qr-mobile img');
            const qrSrc = (mobileCanvas && mobileCanvas.toDataURL)
                ? mobileCanvas.toDataURL('image/png')
                : (mobileImg ? mobileImg.src : '');

            const w = window.open('', '_blank', 'width=520,height=680');
            if (!w) return;
            w.document.write(`
                <!DOCTYPE html>
                <html lang="es">
                <head>
                    <meta charset="UTF-8">
                    <title>QR Mostrador - ${escapeHtml(res.companyName)}</title>
                    <style>
                        body { font-family: system-ui, -apple-system, sans-serif; background: #fff; color: #141413; text-align: center; padding: 32px; }
                        .card { border: 2px solid #141413; border-radius: 10px; padding: 28px; max-width: 380px; margin: 0 auto; }
                        .kicker { font-family: monospace; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: #1D4ED8; font-weight: 700; }
                        h1 { font-size: 24px; margin: 8px 0 4px; }
                        p { font-size: 13px; color: #57554F; margin: 0 0 18px; }
                        img { width: 220px; height: 220px; margin: 8px auto 16px; display: block; }
                        .pm { background: #F7F6F2; border: 1px solid #D8D5CC; border-radius: 6px; padding: 10px; font-family: monospace; font-size: 12px; margin-top: 12px; }
                    </style>
                </head>
                <body>
                    <div class="card">
                        <div class="kicker">COMPRA SIN FILA · PAGO MÓVIL AUTOMÁTICO</div>
                        <h1>${escapeHtml(res.companyName)}</h1>
                        <p>Escanea para ver el catálogo en vivo, pagar y retirar con tu código <b>CF-XXXX</b></p>
                        ${qrSrc ? `<img src="${qrSrc}" alt="QR Tienda">` : ''}
                        <div class="pm">
                            <b>Pago Móvil:</b> ${escapeHtml(this.state.pmBank)}<br>
                            <b>Tel:</b> ${escapeHtml(normalizePhoneVE(this.state.pmPhone).local)} · <b>RIF/CI:</b> ${escapeHtml(normalizeDocumentVE(this.state.pmCi).formatted)}
                        </div>
                    </div>
                    <script>window.onload = function(){ setTimeout(function(){ window.print(); }, 250); };<\/script>
                </body>
                </html>
            `);
            w.document.close();
        }
    };

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function escapeAttr(str) {
        return escapeHtml(str);
    }

    // =========================================================================
    // 5. INTEGRACIÓN TRANSPARENTE CON HOOKS EXISTENTES DEL POS
    // =========================================================================

    root.FirstTimeSetup = FirstTimeSetup;
    root.openFirstTimeSetup = function (step) {
        FirstTimeSetup.open(step || 1);
    };

    // Reemplaza limpiamente los hooks legacy de app.js sin tocar las 15,400 líneas de app.js
    root.showSetupWizard = function () {
        FirstTimeSetup.open(1);
    };
    root.wizardNext = function () {
        return FirstTimeSetup.next();
    };
    root.wizardBack = function () {
        return FirstTimeSetup.back();
    };
    root.wizardFinish = function () {
        return FirstTimeSetup.finishAndEnterPOS();
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            FirstTimeSetup,
            RESERVED_STORE_IDS,
            RESERVED_TENANT_IDS,
            WEAK_PINS,
            VE_BANKS,
            DEFAULT_CATEGORIES,
            slugifyIdentifier,
            deriveStoreId,
            deriveTenantId,
            normalizePhoneVE,
            normalizeDocumentVE,
            buildVigilanteAlias,
            normalizePublicDomain,
            validateStep,
            derivePbkdf2,
            applyAndVerify
        };
    }
})(typeof window !== 'undefined' ? window : globalThis);
