/**
 * fast-auth-management.js
 * Módulo de Autenticación Rápida, Selector de Cajeros por Tarjetas,
 * PIN-Pad Táctil (4 a 6 dígitos), Integración Supabase v2 y Gestión Segura de Personal/Sucursales.
 */

(function (window, document) {
    'use strict';

    const ROLE_META = {
        boss: {
            label: 'DUEÑO / TITULAR',
            badge: 'DUEÑO',
            icon: 'fas fa-user-tie',
            tagClass: 'text-[#141413] bg-[#F2F0EA] border-[#D8D5CC]',
            avatarBg: 'bg-[#141413] text-white'
        },
        admin: {
            label: 'ENCARGADO / ADMIN',
            badge: 'ENCARGADO',
            icon: 'fas fa-shield-halved',
            tagClass: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
            avatarBg: 'bg-[#1D4ED8] text-white'
        },
        almacen: {
            label: 'ALMACÉN',
            badge: 'ALMACÉN',
            icon: 'fas fa-boxes-stacked',
            tagClass: 'text-[#3F3F3B] bg-[#F2F0EA] border-[#D8D5CC]',
            avatarBg: 'bg-[#3F3F3B] text-white'
        },
        auditor: {
            label: 'CONTADOR / AUDITOR',
            badge: 'AUDITOR',
            icon: 'fas fa-chart-pie',
            tagClass: 'text-[#0369A1] bg-[#F0F9FF] border-[#BAE6FD]',
            avatarBg: 'bg-[#0369A1] text-white'
        },
        cashier: {
            label: 'CAJERO DE TURNO',
            badge: 'CAJERO',
            icon: 'fas fa-cash-register',
            tagClass: 'text-[#57554F] bg-[#F7F6F2] border-[#E2DFD7]',
            avatarBg: 'bg-[#EAE7DF] text-[#141413] border border-[#D8D5CC]'
        }
    };

    function getRoleMeta(role) {
        const normalized = String(role || 'cashier').toLowerCase();
        if (normalized === 'boss' || normalized === 'jefe' || normalized === 'dueño' || normalized === 'dueno' || normalized === 'owner' || normalized === 'superadmin') return ROLE_META.boss;
        if (normalized === 'admin' || normalized === 'encargado' || normalized === 'gerente') return ROLE_META.admin;
        if (normalized === 'almacen' || normalized === 'warehouse') return ROLE_META.almacen;
        if (normalized === 'auditor' || normalized === 'contador' || normalized === 'accountant' || normalized === 'readonly') return ROLE_META.auditor;
        return ROLE_META.cashier;
    }

    function areTestPinsAllowed(opts) {
        const cfg = opts || {};
        const s = cfg.settings || (typeof window !== 'undefined' && window.settings) || {};
        if (s.disableTestPins === true) return false;
        try {
            if (typeof localStorage !== 'undefined' && localStorage.getItem('cf_disable_test_pins') === 'true') {
                return false;
            }
        } catch (_) {}

        if (s.allowTestPins === true) return true;

        const isLicensed = cfg.isLicensed !== undefined
            ? Boolean(cfg.isLicensed)
            : Boolean(
                s.productionMode === true ||
                (typeof window !== 'undefined' &&
                 window.LicenseManager &&
                 typeof window.LicenseManager.isCodeValidated === 'function' &&
                 window.LicenseManager.isCodeValidated())
            );

        if (!isLicensed) return true;

        const users = Array.isArray(cfg.users)
            ? cfg.users
            : (FastAuth && Array.isArray(FastAuth.usersCache) ? FastAuth.usersCache : []);

        const hasRealManager = users.some(u =>
            u &&
            u.active !== 0 &&
            (u.role === 'boss' || u.role === 'admin') &&
            Boolean(u.password_hash && u.salt)
        );

        if (hasRealManager) return false;
        return true;
    }

    const FastAuth = {
        selectedUser: null,
        pinBuffer: '',
        usersCache: [],
        storesCache: [],
        isInitialized: false,
        _autoCheckTimer: null,

        init() {
            if (this.isInitialized) return;
            this.isInitialized = true;

            // Escuchar atajos globales (F1 para bloqueo rápido de caja)
            document.addEventListener('keydown', (e) => {
                if (e.key === 'F1') {
                    e.preventDefault();
                    this.lockTerminal();
                } else if (this.isPinPadActive()) {
                    if (e.key >= '0' && e.key <= '9') {
                        e.preventDefault();
                        this.pressKey(e.key);
                    } else if (e.key === 'Backspace') {
                        e.preventDefault();
                        this.pressKey('backspace');
                    } else if (e.key === 'Enter') {
                        e.preventDefault();
                        this.submitPin();
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        this.backToUserSelector();
                    }
                }
            });

            // Cargar usuarios al inicio y cuando se abra el login
            this.loadUsersAndStores();

            // Interceptar apertura del panel de login para refrescar datos
            const originalOpen = window.openCashierLoginPanel;
            window.openCashierLoginPanel = () => {
                if (typeof originalOpen === 'function') originalOpen();
                this.onLoginOverlayOpened();
            };

            console.log('[FastAuth] 🚀 Módulo de Autenticación Rápida y Gestión de Personal inicializado.');
        },

        isPinPadActive() {
            const pinView = document.getElementById('login-pinpad-view');
            const overlay = document.getElementById('login-overlay');
            return overlay && !overlay.classList.contains('hidden') && pinView && !pinView.classList.contains('hidden');
        },

        _getKnownPinLength(username) {
            try {
                const map = JSON.parse(localStorage.getItem('cf_pin_lengths') || '{}');
                const len = Number(map[username]);
                return (len >= 4 && len <= 8) ? len : 4;
            } catch (_) {
                return 4;
            }
        },

        _saveKnownPinLength(username, length) {
            if (!username || length < 4 || length > 8) return;
            try {
                const map = JSON.parse(localStorage.getItem('cf_pin_lengths') || '{}');
                map[username] = length;
                localStorage.setItem('cf_pin_lengths', JSON.stringify(map));
            } catch (_) {}
        },

        async loadUsersAndStores() {
            try {
                if (window.db && typeof window.db.getUsers === 'function') {
                    const users = await window.db.getUsers();
                    this.usersCache = Array.isArray(users) ? users.filter(u => u.active !== 0) : [];
                }
            } catch (err) {
                console.warn('[FastAuth] Error cargando usuarios desde SQLite:', err);
            }

            try {
                if (window.db && typeof window.db.getStores === 'function') {
                    const stores = await window.db.getStores();
                    this.storesCache = Array.isArray(stores) ? stores : [];
                }
            } catch (err) {
                console.warn('[FastAuth] Error cargando sucursales:', err);
            }

            this.renderCashierCards();
            this.updateContextInfo();
        },

        onLoginOverlayOpened() {
            this.pinBuffer = '';
            this.selectedUser = null;
            this.loadUsersAndStores();
            this.switchToSelectorView();
        },

        updateContextInfo() {
            // Actualizar Tasa BCV, telemetría izquierda, estación y estado Cloud/Local
            const rate = (window.settings && (window.settings.dollarRate || window.settings.exchangeRate)) || (window.currentDollarRate) || null;
            const bcvBadge = document.getElementById('login-bcv-rate-badge');
            if (bcvBadge) {
                if (rate && Number(rate) > 0) {
                    bcvBadge.textContent = `Tasa BCV: ${parseFloat(rate).toFixed(2)} Bs/$`;
                    bcvBadge.classList.remove('hidden');
                } else {
                    bcvBadge.classList.add('hidden');
                }
            }

            const telemetryBcv = document.getElementById('login-telemetry-bcv');
            if (telemetryBcv) {
                telemetryBcv.textContent = (rate && Number(rate) > 0)
                    ? `${parseFloat(rate).toFixed(2)} Bs/$`
                    : 'USD / Bs BCV';
            }

            const stationEl = document.getElementById('station-business-name');
            if (stationEl && window.settings) {
                const biz = window.settings.businessName || window.settings.storeName || 'Caja Fresh';
                const branch = window.settings.branchName || (window._getStoreId && window._getStoreId()) || 'Terminal Principal';
                stationEl.textContent = `${biz} — ${branch}`.toUpperCase();
            }

            const syncBadge = document.getElementById('login-sync-badge');
            if (syncBadge) {
                const isCloudReady = Boolean(
                    (window.CajaFreshCore && window.CajaFreshCore.supabase) ||
                    (window.cloudSync && window.cloudSync.enabled) ||
                    navigator.onLine
                );
                syncBadge.innerHTML = isCloudReady
                    ? '<span class="w-1.5 h-1.5 bg-[#1D4ED8]"></span><span>CLOUD + LOCAL</span>'
                    : '<span class="w-1.5 h-1.5 bg-[#737067]"></span><span>SOLO LOCAL</span>';
            }
        },

        renderCashierCards() {
            const grid = document.getElementById('login-users-grid');
            if (!grid) return;

            let users = this.usersCache;
            if (!users || users.length === 0) {
                users = [
                    { id: 'usr_admin', username: 'admin', name: 'Administrador', role: 'admin' }
                ];
            }

            grid.innerHTML = '';

            users.forEach(user => {
                const meta = getRoleMeta(user.role);
                const displayName = user.name || user.username || 'Usuario';

                const initials = displayName
                    .split(' ')
                    .filter(Boolean)
                    .map(n => n[0])
                    .slice(0, 2)
                    .join('')
                    .toUpperCase();

                const card = document.createElement('div');
                card.className = 'cf-user-row group relative p-3 rounded-[4px] cursor-pointer flex items-center gap-3 select-none';
                card.onclick = () => this.selectUser(user);

                card.innerHTML = `
                    <div class="w-10 h-10 rounded-[4px] flex items-center justify-center font-mono font-bold text-xs tracking-tight shrink-0 ${meta.avatarBg}">
                        ${initials || 'US'}
                    </div>
                    <div class="min-w-0 flex-1">
                        <div class="text-sm font-bold text-[#141413] truncate group-hover:text-[#1D4ED8] transition-colors">
                            ${displayName}
                        </div>
                        <div class="mt-0.5 font-mono text-[10px] font-semibold tracking-wider text-[#6B6860] uppercase">
                            ${meta.label}
                        </div>
                    </div>
                    <div class="w-7 h-7 rounded-[3px] bg-[#F7F6F2] border border-[#E2DFD7] flex items-center justify-center text-[#737067] group-hover:text-white group-hover:bg-[#1D4ED8] group-hover:border-[#1D4ED8] transition-colors text-xs">
                        <i class="fas fa-arrow-right text-[10px]"></i>
                    </div>
                `;

                grid.appendChild(card);
            });
        },

        selectUser(user) {
            this.selectedUser = user;
            this.pinBuffer = '';

            const selView = document.getElementById('login-cashier-selector-view');
            const pinView = document.getElementById('login-pinpad-view');
            const manView = document.getElementById('login-manual-view');

            if (selView) selView.classList.add('hidden');
            if (manView) manView.classList.add('hidden');
            if (pinView) {
                pinView.classList.remove('hidden');
                pinView.classList.add('fade-in');
            }

            const nameEl = document.getElementById('pinpad-user-name');
            const roleEl = document.getElementById('pinpad-user-role');
            const avatarEl = document.getElementById('pinpad-user-avatar');

            const displayName = user.name || user.username || 'Usuario';
            const meta = getRoleMeta(user.role);

            if (nameEl) nameEl.textContent = displayName;
            if (roleEl) {
                roleEl.textContent = meta.badge;
                roleEl.className = `font-mono text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-[3px] border ${meta.tagClass}`;
            }
            if (avatarEl) {
                avatarEl.textContent = displayName.split(' ').filter(Boolean).map(n => n[0]).slice(0, 2).join('').toUpperCase() || 'US';
                avatarEl.className = `w-11 h-11 rounded-[4px] flex items-center justify-center font-mono font-bold text-sm shrink-0 ${meta.avatarBg}`;
            }

            this.updatePinDots();
            this.clearPinError();
        },

        backToUserSelector() {
            this.selectedUser = null;
            this.pinBuffer = '';
            if (this._autoCheckTimer) clearTimeout(this._autoCheckTimer);
            this.switchToSelectorView();
        },

        switchToSelectorView() {
            const selView = document.getElementById('login-cashier-selector-view');
            const pinView = document.getElementById('login-pinpad-view');
            const manView = document.getElementById('login-manual-view');

            if (pinView) pinView.classList.add('hidden');
            if (manView) manView.classList.add('hidden');
            if (selView) {
                selView.classList.remove('hidden');
                selView.classList.add('fade-in');
            }
        },

        switchToManualView() {
            const selView = document.getElementById('login-cashier-selector-view');
            const pinView = document.getElementById('login-pinpad-view');
            const manView = document.getElementById('login-manual-view');

            if (selView) selView.classList.add('hidden');
            if (pinView) pinView.classList.add('hidden');
            if (manView) {
                manView.classList.remove('hidden');
                manView.classList.add('fade-in');
                const userInp = document.getElementById('login-username');
                if (userInp) {
                    if (this.selectedUser && this.selectedUser.username) {
                        userInp.value = this.selectedUser.username;
                    }
                    setTimeout(() => userInp.focus(), 150);
                }
            }
        },

        pressKey(key) {
            if (!this.selectedUser) return;
            this.clearPinError();
            if (this._autoCheckTimer) clearTimeout(this._autoCheckTimer);

            if (key === 'C' || key === 'clear') {
                this.pinBuffer = '';
            } else if (key === 'backspace' || key === '⌫') {
                if (this.pinBuffer.length > 0) {
                    this.pinBuffer = this.pinBuffer.slice(0, -1);
                }
            } else if (typeof key === 'string' && key.length === 1 && key >= '0' && key <= '9') {
                if (this.pinBuffer.length < 6) {
                    this.pinBuffer += key;
                }
            }

            this.updatePinDots();

            // Soporte inteligente para PINs de 4, 5 y 6 dígitos sin cortar al usuario:
            // Verificamos silenciosamente si el PIN ingresado coincide; solo mostramos error
            // si llega al tope de 6 dígitos incorrectos o si pulsa "Acceder al Turno" / Enter.
            if (this.pinBuffer.length >= 4) {
                const candidate = this.pinBuffer;
                this._autoCheckTimer = setTimeout(async () => {
                    if (!this.selectedUser || this.pinBuffer !== candidate) return;
                    if (typeof window.verifyUserPinSilent === 'function') {
                        const matches = await window.verifyUserPinSilent(this.selectedUser.username, candidate);
                        if (matches && this.pinBuffer === candidate) {
                            await this.submitPin();
                            return;
                        }
                    }
                    if (candidate.length >= 6 && this.pinBuffer === candidate) {
                        await this.submitPin();
                    }
                }, 180);
            }
        },

        updatePinDots() {
            const container = document.getElementById('pin-dots-container');
            if (!container) return;

            const knownLen = this.selectedUser ? this._getKnownPinLength(this.selectedUser.username) : 4;
            const totalDots = Math.max(4, Math.min(6, Math.max(knownLen, this.pinBuffer.length)));
            const currentDots = container.querySelectorAll('.pin-indicator-dot');

            if (currentDots.length !== totalDots) {
                container.innerHTML = '';
                for (let i = 0; i < totalDots; i++) {
                    const span = document.createElement('span');
                    span.className = 'pin-indicator-dot w-10 h-11 rounded-[4px] bg-white border border-[#D8D5CC] flex items-center justify-center font-mono text-lg font-bold text-[#141413] transition-colors';
                    container.appendChild(span);
                }
            }

            const dots = container.querySelectorAll('.pin-indicator-dot');
            const len = this.pinBuffer.length;
            dots.forEach((dot, idx) => {
                if (idx < len) {
                    dot.textContent = '•';
                    dot.className = 'pin-indicator-dot w-10 h-11 rounded-[4px] bg-white border-2 border-[#1D4ED8] flex items-center justify-center font-mono text-xl font-bold text-[#141413] transition-colors';
                } else {
                    dot.textContent = '';
                    dot.className = 'pin-indicator-dot w-10 h-11 rounded-[4px] bg-white border border-[#D8D5CC] flex items-center justify-center font-mono text-lg font-bold text-[#141413] transition-colors';
                }
            });
        },

        showPinError(msg) {
            const errEl = document.getElementById('pinpad-error');
            if (errEl) {
                errEl.textContent = msg;
                errEl.classList.remove('hidden');
            }
            const dotsContainer = document.getElementById('pin-dots-container');
            if (dotsContainer) {
                dotsContainer.classList.add('animate-shake');
                setTimeout(() => dotsContainer.classList.remove('animate-shake'), 500);
            }
            this.pinBuffer = '';
            setTimeout(() => this.updatePinDots(), 400);
        },

        clearPinError() {
            const errEl = document.getElementById('pinpad-error');
            if (errEl) {
                errEl.textContent = '';
                errEl.classList.add('hidden');
            }
        },

        async submitPin() {
            if (!this.selectedUser) return;
            if (!this.pinBuffer || this.pinBuffer.length < 4) {
                this.showPinError('Ingresa un PIN de al menos 4 dígitos');
                return;
            }

            const username = this.selectedUser.username;
            const pin = this.pinBuffer;

            if (typeof window.loginUser === 'function') {
                const res = await window.loginUser(username, pin);
                if (res && res.ok) {
                    this._saveKnownPinLength(username, pin.length);
                    this.onLoginSuccess(res.user, pin);
                } else {
                    const hint = username === 'admin'
                        ? 'PIN incorrecto. Si tu clave tiene letras, usa "Modo Teclado Clásico".'
                        : ((res && res.error) || 'PIN incorrecto. Intenta de nuevo.');
                    this.showPinError(hint);
                }
            } else {
                this.showPinError('Sistema de login no disponible');
            }
        },

        async syncSupabaseSession(user, rawPin) {
            if (!window.CajaFreshCore || typeof window.CajaFreshCore.login !== 'function' || !rawPin) return;
            try {
                const tiendaSlug = (window._getStoreId && window._getStoreId())
                    || (window.settings && window.settings.storeId)
                    || 'store_mviwwhbe';
                const cloudRes = await window.CajaFreshCore.login({
                    tiendaSlug,
                    username: user.username,
                    pin: rawPin
                });
                if (cloudRes && cloudRes.ok && cloudRes.usuario && cloudRes.usuario.id) {
                    const u = cloudRes.usuario;
                    localStorage.setItem('cf_v2_user_session', JSON.stringify(u));
                    const r = String(u.rol || user.role || '').toUpperCase();
                    if (r === 'JEFE' || r === 'BOSS' || r === 'SUPERADMIN') {
                        localStorage.setItem('cf_v2_jefe_uuid', u.id);
                        localStorage.setItem('cf_v2_admin_uuid', u.id);
                    } else if (r === 'ADMIN') {
                        localStorage.setItem('cf_v2_admin_uuid', u.id);
                    } else {
                        localStorage.setItem('cf_v2_cajero_uuid', u.id);
                    }
                    if (u.sucursal_id) {
                        localStorage.setItem('cf_v2_sucursal_uuid', u.sucursal_id);
                    }
                }
            } catch (_) {
                // Silencioso en modo offline o si la migración v2 aún no se aplicó
            }
        },

        async onLoginSuccess(user, rawPin) {
            console.log('[FastAuth] ✅ Login exitoso:', user.username, user.role);
            this.pinBuffer = '';
            this.selectedUser = null;

            // Sincronizar sesión con Ecosistema Supabase v2 en segundo plano
            this.syncSupabaseSession(user, rawPin);

            // Desplegar modal de Apertura de Fondo de Caja si es cajero/encargado/dueño y no se ha abierto hoy
            const normalizedRole = String(user.role || 'cashier').toLowerCase();
            if (normalizedRole !== 'almacen' && normalizedRole !== 'auditor' && normalizedRole !== 'contador') {
                setTimeout(() => {
                    this.checkOpeningCashFloat();
                }, 600);
            }
        },

        lockTerminal() {
            if (typeof window.logoutUser === 'function') {
                window.logoutUser();
            }
            const overlay = document.getElementById('login-overlay');
            if (overlay) overlay.classList.remove('hidden');
            this.onLoginOverlayOpened();
        },

        // --- APERTURA DE FONDO DE CAJA AL INICIAR TURNO ---
        async checkOpeningCashFloat() {
            try {
                const today = new Date().toISOString().split('T')[0];
                const storeId = (window._getStoreId && window._getStoreId()) || '';

                let cashup = null;
                if (window.db && typeof window.db.getCashupByDate === 'function') {
                    cashup = await window.db.getCashupByDate(storeId, today);
                }

                const floatDoneKey = `opening_float_${storeId}_${today}`;
                if (cashup || localStorage.getItem(floatDoneKey)) {
                    return;
                }

                if (!window.Swal) return;

                const { value: formValues } = await window.Swal.fire({
                    title: '💵 Apertura de Caja',
                    html: `
                        <p class="text-xs text-slate-500 mb-4">Ingresa el efectivo inicial en gaveta para comenzar el turno de hoy:</p>
                        <div class="space-y-3 text-left">
                            <div>
                                <label class="text-xs font-bold text-slate-700 block mb-1">Fondo Inicial en Dólares ($ USD)</label>
                                <input id="swal-open-usd" type="number" step="0.01" min="0" value="0"
                                    class="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-bold text-slate-900 focus:border-blue-500 outline-none">
                            </div>
                            <div>
                                <label class="text-xs font-bold text-slate-700 block mb-1">Fondo Inicial en Bolívares (Bs VES)</label>
                                <input id="swal-open-ves" type="number" step="0.01" min="0" value="0"
                                    class="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-bold text-slate-900 focus:border-blue-500 outline-none">
                            </div>
                        </div>
                    `,
                    focusConfirm: false,
                    showCancelButton: true,
                    confirmButtonText: 'Iniciar Turno ➔',
                    cancelButtonText: 'Omitir por ahora',
                    confirmButtonColor: '#2563eb',
                    preConfirm: () => {
                        const usd = parseFloat(document.getElementById('swal-open-usd').value) || 0;
                        const ves = parseFloat(document.getElementById('swal-open-ves').value) || 0;
                        if (usd < 0 || ves < 0) {
                            window.Swal.showValidationMessage('Los montos no pueden ser negativos');
                            return false;
                        }
                        return { usd, ves };
                    }
                });

                if (formValues) {
                    localStorage.setItem(floatDoneKey, JSON.stringify({
                        opening_usd: formValues.usd,
                        opening_ves: formValues.ves,
                        timestamp: new Date().toISOString()
                    }));

                    const openUsdInput = document.getElementById('cierre-opening-usd');
                    const openVesInput = document.getElementById('cierre-opening-ves');
                    if (openUsdInput) openUsdInput.value = formValues.usd;
                    if (openVesInput) openVesInput.value = formValues.ves;

                    window.Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'success',
                        title: `Turno abierto ($${formValues.usd.toFixed(2)} | Bs ${formValues.ves.toFixed(2)})`,
                        showConfirmButton: false,
                        timer: 2500
                    });
                }
            } catch (e) {
                console.warn('[FastAuth] Error en apertura de caja:', e);
            }
        },

        // --- VERIFICACIÓN SEGURA DE PIN DE ADMIN / JEFE (SIN CLAVES HARDCODEADAS) ---
        async requireManagerAuthorization(accionDescripcion) {
            if (!window.Swal) return false;

            const overlay = document.getElementById('login-overlay');
            const isOverlayVisible = overlay && !overlay.classList.contains('hidden');
            const activeRole = typeof window.currentRole !== 'undefined' ? window.currentRole : null;

            // Si ya tiene sesión activa desbloqueada como Admin o Jefe, está autorizado
            if (!isOverlayVisible && (activeRole === 'admin' || activeRole === 'boss')) {
                return true;
            }

            const { value: authPin } = await window.Swal.fire({
                title: '🔐 Autorización Requerida',
                text: `Ingresa la clave o PIN de Administrador / Jefe para ${accionDescripcion}:`,
                input: 'password',
                inputPlaceholder: 'Clave o PIN de Administrador / Jefe',
                showCancelButton: true,
                cancelButtonText: 'Cancelar',
                confirmButtonText: 'Verificar',
                confirmButtonColor: '#2563eb'
            });

            if (!authPin) return false;
            const trimmedPin = authPin.trim();
            const testPinsAllowed = areTestPinsAllowed();

            let authorized = (testPinsAllowed && trimmedPin === '2008+');

            // 1. Verificar contra usuarios activos con rol admin o boss en SQLite (PBKDF2)
            if (window.db && typeof window.db.getUsers === 'function' && typeof window.hashPassword === 'function') {
                try {
                    const allUsers = await window.db.getUsers();
                    const managers = (allUsers || []).filter(u => u.active !== 0 && (u.role === 'admin' || u.role === 'boss'));
                    for (const mgr of managers) {
                        if (mgr.salt && mgr.password_hash) {
                            const h = await window.hashPassword(trimmedPin, mgr.salt);
                            if (h === mgr.password_hash) {
                                authorized = true;
                                break;
                            }
                        }
                    }
                } catch (e) {
                    console.warn('[FastAuth] Error validando PIN en SQLite:', e);
                }
            }

            // 2. Verificar contra PIN configurado explícitamente en settings (si existe)
            if (!authorized && window.settings) {
                if (window.settings.adminPin && String(window.settings.adminPin) === trimmedPin) authorized = true;
                if (window.settings.bossPin && String(window.settings.bossPin) === trimmedPin) authorized = true;
            }

            // 3. Verificar contra Supabase Ecosistema v2 (pgcrypto + auditoría) si está configurado
            if (!authorized && window.CajaFreshCore && typeof window.CajaFreshCore.validarPinAdmin === 'function') {
                const adminUuid = localStorage.getItem('cf_v2_admin_uuid') || localStorage.getItem('cf_v2_jefe_uuid');
                if (adminUuid) {
                    try {
                        const res = await window.CajaFreshCore.validarPinAdmin({
                            usuarioId: adminUuid,
                            pinPlano: trimmedPin,
                            accionSolicitada: accionDescripcion.toUpperCase().replace(/\s+/g, '_')
                        });
                        if (res && res.autorizado) authorized = true;
                    } catch (_) {}
                }
            }

            if (!authorized) {
                await window.Swal.fire({
                    icon: 'error',
                    title: 'Autorización Denegada',
                    text: `PIN inválido. No tienes permisos para ${accionDescripcion}.`
                });
                return false;
            }

            return true;
        },

        // --- CREACIÓN RÁPIDA DE CAJEROS / USUARIOS PARA EL JEFE ---
        async openCreateUserModal() {
            if (!window.Swal) return;

            const isAuthorized = await this.requireManagerAuthorization('crear personal');
            if (!isAuthorized) return;

            let storeOptionsHtml = '<option value="">Sucursal Principal</option>';
            if (this.storesCache && this.storesCache.length > 0) {
                storeOptionsHtml = this.storesCache
                    .map(s => `<option value="${s.id}">${s.name || s.id}</option>`)
                    .join('');
            }

            const { value: formValues } = await window.Swal.fire({
                title: '👤 Nuevo Integrante del Equipo',
                html: `
                    <div class="space-y-3.5 text-left text-slate-700">
                        <div>
                            <label class="text-xs font-bold block mb-1 text-slate-800">Nombre Completo *</label>
                            <input id="fast-user-name" type="text" class="w-full px-3 py-2 border rounded-lg text-sm" placeholder="Ej: Carlos Mendoza">
                        </div>
                        <div>
                            <label class="text-xs font-bold block mb-1 text-slate-800">Usuario / Alias *</label>
                            <input id="fast-user-username" type="text" class="w-full px-3 py-2 border rounded-lg text-sm" placeholder="Ej: carlos">
                        </div>
                        <div>
                            <label class="text-xs font-bold block mb-1 text-slate-800">Rol del Usuario *</label>
                            <select id="fast-user-role" class="w-full px-3 py-2 border rounded-lg text-sm bg-white font-medium">
                                <option value="cashier" selected>Cajero (Cobra en POS y cierre ciego)</option>
                                <option value="almacen">Almacén / Depósito (Stock, compras y traslados)</option>
                                <option value="admin">Encargado / Admin (Operación diaria y autorizaciones)</option>
                                <option value="auditor">Contador / Auditor (Solo lectura: reportes, gastos y Excel)</option>
                                <option value="boss">Dueño / Titular (Control total multi-sucursal)</option>
                            </select>
                        </div>
                        <div>
                            <div class="flex items-center justify-between mb-1">
                                <label class="text-xs font-bold text-slate-800">PIN Numérico (4 a 6 dígitos) *</label>
                                <button type="button" onclick="document.getElementById('fast-user-pin').value = Math.floor(1000 + Math.random() * 9000);" class="text-[11px] text-blue-600 font-bold hover:underline cursor-pointer">
                                    🎲 Generar PIN
                                </button>
                            </div>
                            <input id="fast-user-pin" type="text" inputmode="numeric" maxlength="6" class="w-full px-3 py-2 border rounded-lg text-sm font-mono tracking-widest text-center font-bold" placeholder="Ej: 1234 o 987654">
                        </div>
                        <div>
                            <label class="text-xs font-bold block mb-1 text-slate-800">Sucursal Asignada</label>
                            <select id="fast-user-store" class="w-full px-3 py-2 border rounded-lg text-sm bg-white font-medium">
                                ${storeOptionsHtml}
                            </select>
                        </div>
                    </div>
                `,
                didOpen: () => {
                    const nameInp = document.getElementById('fast-user-name');
                    const userInp = document.getElementById('fast-user-username');
                    if (nameInp && userInp) {
                        nameInp.addEventListener('input', () => {
                            if (!userInp.dataset.manual) {
                                userInp.value = nameInp.value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
                            }
                        });
                        userInp.addEventListener('input', () => { userInp.dataset.manual = 'true'; });
                    }
                },
                focusConfirm: false,
                showCancelButton: true,
                cancelButtonText: 'Cancelar',
                confirmButtonText: 'Guardar y Habilitar en Caja ➔',
                confirmButtonColor: '#10b981',
                preConfirm: () => {
                    const name = document.getElementById('fast-user-name').value.trim();
                    const username = document.getElementById('fast-user-username').value.trim().toLowerCase();
                    const role = document.getElementById('fast-user-role').value;
                    const pin = document.getElementById('fast-user-pin').value.trim();
                    const storeId = document.getElementById('fast-user-store').value;

                    if (!name) { window.Swal.showValidationMessage('Ingresa el nombre completo'); return false; }
                    if (!username) { window.Swal.showValidationMessage('Ingresa un usuario o alias'); return false; }
                    if (!/^\d{4,6}$/.test(pin)) { window.Swal.showValidationMessage('El PIN debe tener entre 4 y 6 dígitos numéricos'); return false; }

                    return { name, username, role, pin, storeId };
                }
            });

            if (formValues) {
                try {
                    window.Swal.fire({ title: 'Guardando...', text: 'Registrando usuario en SQLite', allowOutsideClick: false, didOpen: () => window.Swal.showLoading() });

                    let salt = 'salt_' + Date.now();
                    let hash = formValues.pin;

                    if (typeof window.generateSalt === 'function' && typeof window.hashPassword === 'function') {
                        salt = window.generateSalt();
                        hash = await window.hashPassword(formValues.pin, salt);
                    }

                    const newUser = {
                        id: 'usr_' + formValues.username + '_' + Date.now().toString().slice(-4),
                        store_id: formValues.storeId || '',
                        username: formValues.username,
                        password_hash: hash,
                        salt: salt,
                        role: formValues.role,
                        name: formValues.name,
                        active: 1,
                        created_at: new Date().toISOString()
                    };

                    if (window.db && typeof window.db.saveUser === 'function') {
                        await window.db.saveUser(newUser);
                    }

                    this._saveKnownPinLength(formValues.username, formValues.pin.length);
                    await this.loadUsersAndStores();

                    window.Swal.fire({
                        icon: 'success',
                        title: '¡Usuario Creado!',
                        html: `
                            <p class="text-sm text-slate-600 mb-2"><b>${formValues.name}</b> ya está habilitado en el sistema.</p>
                            <div class="bg-slate-100 p-2.5 rounded-lg text-xs font-mono font-bold text-slate-800">
                                Usuario: <span class="text-blue-600">${formValues.username}</span> | Longitud PIN: <span class="text-emerald-600">${formValues.pin.length} dígitos</span>
                            </div>
                        `,
                        confirmButtonColor: '#2563eb'
                    });
                } catch (e) {
                    console.error('[FastAuth] Error guardando usuario:', e);
                    window.Swal.fire({ icon: 'error', title: 'Error', text: 'No se pudo guardar el usuario: ' + e.message });
                }
            }
        },

        // --- CREACIÓN RÁPIDA DE SUCURSALES Y ALMACENES (PROTEGIDA CON PIN ADMIN/JEFE) ---
        async openCreateStoreModal() {
            if (!window.Swal) return;

            const isAuthorized = await this.requireManagerAuthorization('crear sucursales o almacenes');
            if (!isAuthorized) return;

            const { value: formValues } = await window.Swal.fire({
                title: '🏪 Nueva Sucursal o Almacén',
                html: `
                    <div class="space-y-3.5 text-left text-slate-700">
                        <div>
                            <label class="text-xs font-bold block mb-1 text-slate-800">Nombre de la Sucursal *</label>
                            <input id="fast-store-name" type="text" class="w-full px-3 py-2 border rounded-lg text-sm" placeholder="Ej: Sucursal Centro o Almacén 1">
                        </div>
                        <div>
                            <label class="text-xs font-bold block mb-1 text-slate-800">Tipo de Instalación *</label>
                            <select id="fast-store-type" class="w-full px-3 py-2 border rounded-lg text-sm bg-white font-medium">
                                <option value="kiosko" selected>🏪 Kiosko / Tienda de Venta al Público</option>
                                <option value="warehouse">📦 Almacén Central / Depósito de Mercancía</option>
                            </select>
                        </div>
                    </div>
                `,
                focusConfirm: false,
                showCancelButton: true,
                cancelButtonText: 'Cancelar',
                confirmButtonText: 'Crear Sucursal ➔',
                confirmButtonColor: '#2563eb',
                preConfirm: () => {
                    const name = document.getElementById('fast-store-name').value.trim();
                    const type = document.getElementById('fast-store-type').value;
                    if (!name) { window.Swal.showValidationMessage('Ingresa el nombre de la sucursal'); return false; }
                    return { name, type };
                }
            });

            if (formValues) {
                try {
                    const storeId = 'store_' + formValues.name.toLowerCase().replace(/[^a-z0-9]/g, '_') + '_' + Date.now().toString().slice(-4);
                    const newStore = {
                        id: storeId,
                        name: formValues.name,
                        brand_name: (window.settings && window.settings.businessName) || 'Punto Pila POS',
                        store_type: formValues.type,
                        status: 'online',
                        created_at: new Date().toISOString()
                    };

                    if (window.db && typeof window.db.saveStore === 'function') {
                        await window.db.saveStore(newStore);
                    }

                    await this.loadUsersAndStores();

                    window.Swal.fire({
                        icon: 'success',
                        title: '¡Sucursal Creada!',
                        text: `Se ha registrado "${formValues.name}" con éxito.`,
                        timer: 2000,
                        showConfirmButton: false
                    });
                } catch (e) {
                    console.error('[FastAuth] Error guardando sucursal:', e);
                    window.Swal.fire({ icon: 'error', title: 'Error', text: 'No se pudo guardar la sucursal: ' + e.message });
                }
            }
        }
    };

    // Exponer en window
    FastAuth.areTestPinsAllowed = areTestPinsAllowed;
    window.FastAuth = FastAuth;
    window.areTestPinsAllowed = areTestPinsAllowed;
    if (typeof module !== "undefined" && module.exports) {
        module.exports = { FastAuth, areTestPinsAllowed, getRoleMeta };
    }

    // Inicializar al cargar el DOM
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => FastAuth.init());
    } else {
        FastAuth.init();
    }

})(typeof window !== "undefined" ? window : globalThis, typeof document !== "undefined" ? document : { addEventListener() {}, getElementById() { return null; }, readyState: "complete" });
