/**
 * src/modules/connections-hub.js
 * Módulo Simple de Conexión — Solo 2 QRs (Clientes + Jefe) para Cualquier Internet
 *
 * Reglas de diseño pedidas por el usuario:
 *  - CERO saturación visual: únicamente los 2 códigos QR reales (1. Clientes, 2. Jefe).
 *  - 100% Internet (funciona con datos móviles 4G/LTE o cualquier red externa).
 *  - Respaldo local discreto únicamente debajo del panel del Jefe.
 *  - Si `puntopila.emprende.ve` no tiene aún su Token Cloudflare (`eyJh...`) pegado en esta PC,
 *    NUNCA genera un QR roto con Error 1033: usa automáticamente el túnel de internet activo
 *    (`*.trycloudflare.com`) hasta que el dueño pegue su Token en la barra superior.
 */
(function (root) {
    'use strict';

    function cleanOrigin(rawUrl) {
        const str = String(rawUrl || '').trim();
        if (!str) return '';
        const withProto = /^https?:\/\//i.test(str) ? str : `https://${str}`;
        return withProto.replace(/\/+$/, '');
    }

    /**
     * Extrae intacto un token Base64 estándar de Cloudflare Tunnel (`eyJh...`)
     * preservando `+`, `/` y `=` incluso si se pega el comando completo `cloudflared service install ...`.
     */
    function extractCloudflareToken(rawInput) {
        const str = String(rawInput || '').trim();
        if (!str) return '';
        const match = str.match(/(eyJh[A-Za-z0-9+/=_-]{20,})/);
        return match ? match[1] : '';
    }

    function normalizeCloudflareHostname(rawInput, defaultZone) {
        const zone = String(defaultZone || 'puntopila.emprende.ve').toLowerCase().trim();
        let val = String(rawInput || '').trim().toLowerCase();
        if (!val) return '';

        if (val.includes('://')) {
            try {
                val = new URL(val).hostname;
            } catch (_) {
                val = val.replace(/^https?:\/\//, '');
            }
        }
        val = val.split('/')[0].replace(/^www\./, '').replace(/\.+$/, '');
        val = val.replace(/[^a-z0-9.-]/g, '');
        if (!val) return '';

        if (val.includes('.')) {
            return val;
        }
        return `${val}.${zone}`;
    }

    function resolveDiscoveryTopic(storeId) {
        const sid = String(storeId || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
        if (sid && sid !== 'demo_store' && sid !== 'mi_tienda' && sid !== 'default') {
            return `puntopila_pos_${sid}`;
        }
        return 'cajafresh_pos_v2_778899_remote';
    }

    function buildMultiTenantUrls(baseOrigin, storeId, tenantId) {
        const base = cleanOrigin(baseOrigin) || 'http://localhost:3000';
        const sid = String(storeId || '').trim();
        const tid = String(tenantId || '').trim();

        const mobileQuery = sid ? `?store=${encodeURIComponent(sid)}` : '';
        const jefeParams = [];
        if (tid) jefeParams.push(`tenant=${encodeURIComponent(tid)}`);
        if (sid) jefeParams.push(`store=${encodeURIComponent(sid)}`);
        const jefeQuery = jefeParams.length > 0 ? `?${jefeParams.join('&')}` : '';

        return {
            baseOrigin: base,
            mobileUrl: `${base}/mobile/${mobileQuery}`,
            jefeUrl: `${base}/jefe/${jefeQuery}`,
            downloadUrl: `${base}/download`,
            conectarUrl: `${base}/conectar${mobileQuery}`,
            discoveryTopic: resolveDiscoveryTopic(sid)
        };
    }

    /**
     * Selecciona siempre una URL de INTERNET funcional:
     * - Si el dominio propio (`puntopila.emprende.ve`) tiene token activo (o fue verificado HTTP 200), lo usa.
     * - Si NO tiene token Cloudflare cargado en la PC (o dio Error 1033), usa automáticamente el túnel
     *   de internet `tunnelUrl` (`https://*.trycloudflare.com`) para que funcione desde cualquier 4G sin Error 1033.
     */
    function selectActiveQrOrigin(opts) {
        const o = opts || {};
        const mode = o.mode || 'auto';
        const tunnelUrl = cleanOrigin(o.tunnelUrl);
        const localOrigin = cleanOrigin(o.localOrigin);
        const publicDomain = cleanOrigin(o.publicDomain);
        const hasCfToken = !!o.hasCfToken;
        const domainCheck = o.domainCheck || null;

        const explicitlyHealthy = !!(publicDomain && domainCheck && domainCheck.reachable === true && !domainCheck.isCloudflare1033);
        const domainHas1033 = !!(publicDomain && domainCheck && domainCheck.isCloudflare1033);
        const missingTokenForDomain = !!(publicDomain && !hasCfToken && !explicitlyHealthy);

        if (mode === 'tunnel' && tunnelUrl) {
            return { origin: tunnelUrl, source: 'tunnel', label: 'Internet Global Activo', fallbackReason: '' };
        }
        if (mode === 'local' && localOrigin) {
            return { origin: localOrigin, source: 'local', label: 'Red Local', fallbackReason: '' };
        }
        if (mode === 'domain' && publicDomain && (hasCfToken || explicitlyHealthy) && !domainHas1033) {
            return { origin: publicDomain, source: 'domain', label: 'Dominio NIC.VE Activo', fallbackReason: '' };
        }

        // Modo AUTO: priorizar Dominio NIC.VE SOLO si está vivo o tiene su Token Cloudflare cargado sin 1033
        if (publicDomain && (explicitlyHealthy || (hasCfToken && !domainCheck))) {
            return {
                origin: publicDomain,
                source: 'domain',
                label: 'Dominio Propio Activo',
                fallbackReason: ''
            };
        }

        const reason = (domainHas1033 || missingTokenForDomain)
            ? `Para usar tu dominio fijo (${publicDomain}) sin Error 1033 falta pegar abajo el Token (eyJh...) de tu túnel en Cloudflare. Mientras tanto, estos 2 QRs ya funcionan en cualquier internet con enlace automático.`
            : '';

        if (tunnelUrl) {
            return {
                origin: tunnelUrl,
                source: 'tunnel',
                label: 'Internet Global Automático',
                fallbackReason: reason
            };
        }

        if (localOrigin) {
            return {
                origin: localOrigin,
                source: 'local',
                label: 'Red Local (esperando túnel de internet...)',
                fallbackReason: reason
            };
        }

        return {
            origin: 'http://localhost:3000',
            source: 'fallback',
            label: 'Iniciando enlace...',
            fallbackReason: reason
        };
    }

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    const ConnectionsHub = {
        mounted: false,
        lastDiag: null,
        lastWhatsappQr: '',
        lastWhatsappState: { status: 'starting', message: 'Verificando...' },
        localOrigin: '',
        tunnelUrl: '',
        activeUrls: null,

        getCurrentSettings() {
            if (typeof settings !== 'undefined' && settings && typeof settings === 'object') {
                return settings;
            }
            if (root.settings && typeof root.settings === 'object') {
                return root.settings;
            }
            try {
                if (typeof localStorage !== 'undefined') {
                    return JSON.parse(localStorage.getItem('freshpos_settings') || '{}');
                }
            } catch (_) {}
            return {};
        },

        mountShell() {
            if (typeof document === 'undefined') return false;
            const section = document.getElementById('view-server');
            if (!section) return false;
            if (section.dataset.connectionsHubMounted === 'v2_simple') {
                this.mounted = true;
                return true;
            }

            section.innerHTML = `
                <header class="bg-white px-8 py-5 border-b border-[#E2DFD7] flex flex-wrap items-center justify-between gap-3 shrink-0">
                    <div>
                        <div class="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[#6B6860]">ACCESO POR INTERNET 24/7 · CAJA FRESH</div>
                        <h2 class="text-xl font-extrabold text-[#141413] tracking-tight mt-0.5">Tus 2 Códigos QR (Clientes y Jefe)</h2>
                    </div>
                    <div class="flex items-center gap-2">
                        <span id="ch-status-pill" class="px-3 py-1.5 rounded-[6px] bg-[#ECFDF5] border border-[#A7F3D0] font-mono text-[11px] font-bold text-[#065F46]">
                            Verificando dominio...
                        </span>
                        <button type="button" id="ch-btn-refresh"
                            class="px-3 py-1.5 rounded-[6px] bg-[#F7F6F2] hover:bg-[#EAE7DF] border border-[#D8D5CC] text-xs font-bold text-[#141413] cursor-pointer">
                            <i class="fas fa-rotate mr-1"></i> Verificar
                        </button>
                        <button type="button" id="ch-btn-wa-modal"
                            class="px-3 py-1.5 rounded-[6px] bg-[#F7F6F2] hover:bg-[#EAE7DF] border border-[#D8D5CC] text-xs font-bold text-[#141413] cursor-pointer">
                            <i class="fab fa-whatsapp text-emerald-600 mr-1"></i> WhatsApp Corte Z
                        </button>
                    </div>
                </header>

                <div class="flex-1 overflow-y-auto p-6 md:p-8 bg-[#F7F6F2] custom-scrollbar">
                    <div class="max-w-4xl mx-auto space-y-5">

                        <!-- Estado del dominio NIC.VE (24/7 con Cloudflare Pages — funciona incluso con la PC apagada) -->
                        <div class="bg-white border border-[#D8D5CC] rounded-[10px] p-4 flex flex-wrap items-center justify-between gap-3">
                            <div class="max-w-xl">
                                <div class="text-xs font-extrabold text-[#141413]" id="ch-domain-heading">
                                    Dominio NIC.VE: puntopila.emprende.ve (24/7 sin encender la PC)
                                </div>
                                <p class="text-[11px] text-[#57554F] mt-0.5" id="ch-domain-subtext">
                                    Cuando subes la carpeta landing/ a Cloudflare Pages en tu dominio, ambos QRs abren 24/7 con datos de Supabase aunque la caja esté apagada.
                                </p>
                            </div>
                            <button type="button" id="ch-toggle-domain-box"
                                class="px-3 py-1.5 rounded-[6px] bg-[#F7F6F2] hover:bg-[#EAE7DF] border border-[#D8D5CC] text-[11px] font-bold text-[#141413] cursor-pointer">
                                Opciones de Dominio
                            </button>

                            <div id="ch-domain-form" class="hidden w-full grid grid-cols-1 md:grid-cols-12 gap-2 pt-3 border-t border-[#EAE7DF]">
                                <input id="ch-inline-domain" type="text" placeholder="puntopila.emprende.ve"
                                    class="md:col-span-5 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] px-3 py-2 font-mono text-xs font-bold text-[#141413] outline-none focus:border-[#1D4ED8]">
                                <input id="ch-inline-token" type="password" placeholder="Token CF (opcional — solo si usas túnel directo a la PC)"
                                    class="md:col-span-4 bg-[#F7F6F2] border border-[#D8D5CC] rounded-[6px] px-3 py-2 font-mono text-xs text-[#141413] outline-none focus:border-[#1D4ED8]">
                                <button type="button" id="ch-inline-save-btn"
                                    class="md:col-span-3 py-2 px-3 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-[6px] text-xs font-extrabold cursor-pointer">
                                    Guardar Dominio
                                </button>
                            </div>
                        </div>

                        <!-- ÚNICAMENTE LOS 2 QRs QUE SON: 1. CLIENTES y 2. JEFE -->
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-6">

                            <!-- QR 1: CLIENTES -->
                            <div class="bg-white border border-[#D8D5CC] rounded-[10px] p-6 flex flex-col items-center text-center">
                                <span class="font-mono text-[10px] font-bold uppercase tracking-wider text-[#1D4ED8] mb-1">1 · MOSTRADOR Y CLIENTES (CUALQUIER INTERNET)</span>
                                <h3 class="text-lg font-extrabold text-[#141413]">Catálogo y Pedidos</h3>
                                <p class="text-xs text-[#6B6860] mt-0.5 mb-4">Para que tus clientes vean precios, paguen por Pago Móvil y retiren con código <b>CF-XXXX</b>.</p>

                                <div class="p-3.5 bg-[#F7F6F2] border border-[#E2DFD7] rounded-[8px] mb-4">
                                    <canvas id="qr-mobile" class="w-44 h-44 block bg-white p-1.5 rounded-[4px]"></canvas>
                                </div>

                                <div class="w-full p-2.5 bg-[#F7F6F2] border border-[#E2DFD7] rounded-[6px] mb-3">
                                    <p id="link-mobile-display" onclick="window.openCurrentLink('permanent')"
                                        class="font-mono text-[11px] font-bold text-[#141413] break-all cursor-pointer hover:text-[#1D4ED8]" title="Clic para abrir">
                                        Conectando...
                                    </p>
                                </div>

                                <div class="w-full grid grid-cols-3 gap-2">
                                    <button type="button" onclick="window.openCurrentLink('permanent')"
                                        class="py-2.5 px-3 bg-[#141413] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-bold cursor-pointer">
                                        Abrir
                                    </button>
                                    <button type="button" id="ch-copy-mobile"
                                        class="py-2.5 px-3 bg-[#F7F6F2] hover:bg-[#EAE7DF] border border-[#D8D5CC] text-[#141413] rounded-[6px] text-xs font-bold cursor-pointer">
                                        Copiar
                                    </button>
                                    <button type="button" id="ch-print-poster"
                                        class="py-2.5 px-3 bg-[#EFF6FF] hover:bg-[#DBEAFE] border border-[#BFDBFE] text-[#1D4ED8] rounded-[6px] text-xs font-extrabold cursor-pointer">
                                        Imprimir
                                    </button>
                                </div>
                            </div>

                            <!-- QR 2: JEFE -->
                            <div class="bg-white border border-[#D8D5CC] rounded-[10px] p-6 flex flex-col items-center text-center">
                                <span class="font-mono text-[10px] font-bold uppercase tracking-wider text-[#141413] mb-1">2 · USO EXCLUSIVO DEL DUEÑO (CUALQUIER INTERNET)</span>
                                <h3 class="text-lg font-extrabold text-[#141413]">Panel del Jefe</h3>
                                <p class="text-xs text-[#6B6860] mt-0.5 mb-4">Supervisa ventas en vivo, cierres de caja, inventario y tasas desde tu celular con tu PIN.</p>

                                <div class="p-3.5 bg-[#F7F6F2] border border-[#E2DFD7] rounded-[8px] mb-4">
                                    <canvas id="qr-jefe" class="w-44 h-44 block bg-white p-1.5 rounded-[4px]"></canvas>
                                </div>

                                <div class="w-full p-2.5 bg-[#F7F6F2] border border-[#E2DFD7] rounded-[6px] mb-3">
                                    <p id="link-jefe-display" onclick="window.openCurrentLink('jefe')"
                                        class="font-mono text-[11px] font-bold text-[#141413] break-all cursor-pointer hover:text-[#1D4ED8]" title="Clic para abrir">
                                        Conectando...
                                    </p>
                                </div>

                                <div class="w-full grid grid-cols-2 gap-2">
                                    <button type="button" onclick="window.openCurrentLink('jefe')"
                                        class="py-2.5 px-3 bg-[#141413] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-bold cursor-pointer">
                                        Abrir Panel
                                    </button>
                                    <button type="button" id="ch-copy-jefe"
                                        class="py-2.5 px-3 bg-[#F7F6F2] hover:bg-[#EAE7DF] border border-[#D8D5CC] text-[#141413] rounded-[6px] text-xs font-bold cursor-pointer">
                                        Copiar Link
                                    </button>
                                </div>

                                <!-- Único respaldo local discreto solo para el Jefe -->
                                <div class="w-full mt-3 pt-2.5 border-t border-[#EAE7DF] flex items-center justify-between text-[11px] text-[#6B6860]">
                                    <span class="truncate">Si falla el internet local: <code id="ch-jefe-local-url" class="font-mono font-bold text-[#141413]">http://localhost:3000/jefe/</code></span>
                                    <button type="button" id="ch-copy-jefe-local" class="ml-2 text-[#1D4ED8] font-bold hover:underline shrink-0 cursor-pointer">Copiar</button>
                                </div>
                            </div>

                        </div>

                    </div>
                </div>

                <!-- Contenedor oculto de compatibilidad para IDs legacy de app.js (nunca visibles en pantalla) -->
                <div style="display:none !important" aria-hidden="true">
                    <canvas id="qr-download"></canvas>
                    <img id="permanent-qr-display" alt="">
                    <img id="server-qr-display" alt="">
                    <img id="remote-qr-display" alt="">
                    <img id="download-qr-display" alt="">
                    <span id="server-ip-display"></span>
                    <span id="link-download-display"></span>
                    <span id="app-version-display"></span>
                    <div id="tunnel-password-container"><span id="tunnel-password-display"></span></div>
                </div>
            `;

            section.dataset.connectionsHubMounted = 'v2_simple';
            this.mounted = true;
            this.bindEvents();
            return true;
        },

        bindEvents() {
            const byId = (id) => document.getElementById(id);

            const refreshBtn = byId('ch-btn-refresh');
            if (refreshBtn) refreshBtn.onclick = () => this.refresh(true);

            const waBtn = byId('ch-btn-wa-modal');
            if (waBtn) waBtn.onclick = () => this.openWhatsAppPairingModal();

            const toggleDom = byId('ch-toggle-domain-box');
            const formDom = byId('ch-domain-form');
            if (toggleDom && formDom) {
                toggleDom.onclick = () => {
                    formDom.classList.toggle('hidden');
                };
            }

            const saveInlineBtn = byId('ch-inline-save-btn');
            if (saveInlineBtn) {
                saveInlineBtn.onclick = async () => {
                    const rawDom = (byId('ch-inline-domain')?.value || 'puntopila.emprende.ve').trim();
                    const rawTok = (byId('ch-inline-token')?.value || '').trim();
                    const cleanHost = normalizeCloudflareHostname(rawDom || 'puntopila.emprende.ve');
                    const cleanTok = extractCloudflareToken(rawTok);

                    if (rawTok && !cleanTok) {
                        if (root.Swal) {
                            root.Swal.fire({
                                icon: 'warning',
                                title: 'Token inválido',
                                text: 'El token de Cloudflare Tunnel debe empezar por "eyJh...". Si usas Cloudflare Pages (24/7 sin PC encendida), deja el campo de Token vacío.'
                            });
                        }
                        return;
                    }

                    saveInlineBtn.textContent = 'Verificando...';
                    const s = this.getCurrentSettings();
                    s.cloudflareDomain = cleanHost;
                    s.cloudflareToken = cleanTok;
                    s.publicDomain = `https://${cleanHost}`;
                    root.settings = s;

                    if (typeof localStorage !== 'undefined') {
                        localStorage.setItem('freshpos_settings', JSON.stringify(s));
                    }
                    if (root.cloudSync && typeof root.cloudSync.configure === 'function') {
                        await root.cloudSync.configure(s);
                    } else if (root.electronAPI && typeof root.electronAPI.saveData === 'function') {
                        await root.electronAPI.saveData({ filename: 'settings.json', data: s });
                        if (cleanTok && root.electronAPI.restartTunnels) root.electronAPI.restartTunnels();
                    }

                    setTimeout(async () => {
                        saveInlineBtn.textContent = 'Guardar Dominio';
                        await this.refresh(true);
                    }, cleanTok ? 6000 : 1200);
                    this.renderFromState();
                };
            }

            const copyHelper = (btnId, getText) => {
                const btn = byId(btnId);
                if (!btn) return;
                btn.onclick = () => {
                    const txt = getText();
                    if (txt && navigator.clipboard) {
                        navigator.clipboard.writeText(txt).catch(() => {});
                        const orig = btn.textContent;
                        btn.textContent = '✓ Copiado';
                        setTimeout(() => { btn.textContent = orig; }, 1400);
                    }
                };
            };

            copyHelper('ch-copy-mobile', () => (this.activeUrls && this.activeUrls.mobileUrl) || '');
            copyHelper('ch-copy-jefe', () => (this.activeUrls && this.activeUrls.jefeUrl) || '');
            copyHelper('ch-copy-jefe-local', () => byId('ch-jefe-local-url')?.textContent || '');

            const printBtn = byId('ch-print-poster');
            if (printBtn) {
                printBtn.onclick = () => {
                    if (root.FirstTimeSetup && typeof root.FirstTimeSetup.printCounterQrSheet === 'function') {
                        const s = this.getCurrentSettings();
                        root.FirstTimeSetup.state.pmBank = s.pmBank || root.FirstTimeSetup.state.pmBank;
                        root.FirstTimeSetup.state.pmPhone = s.pmPhone || root.FirstTimeSetup.state.pmPhone;
                        root.FirstTimeSetup.state.pmCi = s.pmCi || root.FirstTimeSetup.state.pmCi;
                        root.FirstTimeSetup.printCounterQrSheet({
                            companyName: s.companyName || s.brandName || 'Caja Fresh POS',
                            urls: this.activeUrls || {}
                        });
                    }
                };
            }
        },

        drawQrOnCanvas(canvasId, urlText) {
            if (typeof document === 'undefined' || !urlText) return;
            const canvas = document.getElementById(canvasId);
            if (!canvas) return;

            if (typeof root.QRCode !== 'undefined' && typeof root.QRCode.toCanvas === 'function') {
                root.QRCode.toCanvas(canvas, urlText, {
                    width: 176,
                    margin: 1,
                    color: { dark: '#141413', light: '#FFFFFF' }
                }, () => {});
            }
        },

        async refresh(forceProbe) {
            this.mountShell();
            const s = this.getCurrentSettings();
            // Siempre sondear el dominio propio (Cloudflare Pages responde HTTP 200 incluso SIN Token y SIN PC encendida)
            const domainCandidate = s.publicDomain || s.cloudflareDomain || 'https://puntopila.emprende.ve';

            if (root.electronAPI && typeof root.electronAPI.getConnectionDiagnostics === 'function') {
                try {
                    const diag = await root.electronAPI.getConnectionDiagnostics(forceProbe !== false ? domainCandidate : '');
                    if (diag) {
                        this.lastDiag = diag;
                        if (diag.localOrigin) this.localOrigin = diag.localOrigin;
                        if (diag.tunnelUrl) {
                            this.tunnelUrl = diag.tunnelUrl;
                            root.lastRemoteUrl = diag.tunnelUrl;
                        }
                        if (diag.whatsapp && diag.whatsapp.status) {
                            this.lastWhatsappState = diag.whatsapp.status;
                            if (diag.whatsapp.status.qr) this.lastWhatsappQr = diag.whatsapp.status.qr;
                        }
                    }
                } catch (_) {}
            }

            if (!this.tunnelUrl && root.lastRemoteUrl) {
                this.tunnelUrl = root.lastRemoteUrl;
            }
            this.renderFromState();
            return this.activeUrls;
        },

        renderFromState() {
            if (typeof document === 'undefined') return;
            this.mountShell();

            const s = this.getCurrentSettings();
            const diag = this.lastDiag || {};
            const storeId = s.storeId || diag.storeId || '';
            const tenantId = s.tenantId || diag.tenantId || '';
            const cleanToken = extractCloudflareToken(s.cloudflareToken || '');
            const hasCfToken = !!(cleanToken || diag.hasCfToken);
            const configuredDomain = s.cloudflareDomain || s.publicDomain || diag.cloudflareDomain || '';

            const selection = selectActiveQrOrigin({
                mode: 'auto',
                tunnelUrl: this.tunnelUrl || diag.tunnelUrl || root.lastRemoteUrl || '',
                localOrigin: this.localOrigin || diag.localOrigin || '',
                publicDomain: configuredDomain,
                hasCfToken,
                domainCheck: diag.domainCheck || null
            });

            const urls = buildMultiTenantUrls(selection.origin, storeId, tenantId);
            this.activeUrls = urls;

            const setText = (id, val) => {
                const el = document.getElementById(id);
                if (el) el.textContent = val;
            };

            // Píldora superior de estado
            const pill = document.getElementById('ch-status-pill');
            if (pill) {
                if (selection.source === 'domain') {
                    pill.className = 'px-3 py-1.5 rounded-[6px] bg-[#ECFDF5] border border-[#A7F3D0] font-mono text-[11px] font-bold text-[#065F46]';
                    pill.textContent = `● Dominio Activo: ${selection.origin.replace(/^https?:\/\//, '')}`;
                } else if (selection.source === 'tunnel') {
                    pill.className = 'px-3 py-1.5 rounded-[6px] bg-[#ECFDF5] border border-[#A7F3D0] font-mono text-[11px] font-bold text-[#065F46]';
                    pill.textContent = '● Internet Global Activo (4G / WiFi)';
                } else {
                    pill.className = 'px-3 py-1.5 rounded-[6px] bg-[#FFFBEB] border border-[#FDE68A] font-mono text-[11px] font-bold text-[#92400E]';
                    pill.textContent = '● Iniciando enlace de internet...';
                }
            }

            // Barra de Dominio NIC.VE
            const domInput = document.getElementById('ch-inline-domain');
            const tokInput = document.getElementById('ch-inline-token');
            const domForm = document.getElementById('ch-domain-form');
            const domHead = document.getElementById('ch-domain-heading');
            const domSub = document.getElementById('ch-domain-subtext');

            if (domInput && !domInput.value) {
                domInput.value = normalizeCloudflareHostname(configuredDomain || 'puntopila.emprende.ve');
            }
            if (tokInput && !tokInput.value && cleanToken) {
                tokInput.value = cleanToken;
            }

            if (selection.source === 'domain') {
                if (domHead) domHead.textContent = `Dominio NIC.VE Activo 24/7: ${selection.origin.replace(/^https?:\/\//, '')}`;
                if (domSub) domSub.textContent = 'Funciona con cualquier internet y sigue disponible aunque apagues la computadora de la caja.';
                if (domForm && !domForm.dataset.userToggled) {
                    domForm.classList.add('hidden');
                    domForm.dataset.userToggled = '1';
                }
            } else {
                if (domHead) domHead.textContent = 'Tu dominio puntopila.emprende.ve aún no está en Cloudflare Pages (Error 1033)';
                if (domSub) {
                    domSub.textContent =
                        'Cuando subas la carpeta landing/ a Cloudflare Pages, ambos QRs usarán puntopila.emprende.ve 24/7 aunque apagues la PC. Mientras tanto, ya funcionan con el enlace automático de abajo.';
                }
            }

            // Actualizar los 2 QRs únicos (Clientes y Jefe)
            setText('link-mobile-display', urls.mobileUrl);
            setText('link-jefe-display', urls.jefeUrl);
            this.drawQrOnCanvas('qr-mobile', urls.mobileUrl);
            this.drawQrOnCanvas('qr-jefe', urls.jefeUrl);

            // Respaldo local discreto SOLO para el Jefe
            const wifiBase = this.localOrigin || diag.localOrigin || 'http://localhost:3000';
            const jefeLocalUrl = buildMultiTenantUrls(wifiBase, storeId, tenantId).jefeUrl;
            setText('ch-jefe-local-url', jefeLocalUrl);
            setText('server-ip-display', buildMultiTenantUrls(wifiBase, storeId, tenantId).mobileUrl);

            const dot = document.getElementById('server-status-dot');
            if (dot) {
                dot.classList.remove('bg-slate-300');
                dot.classList.add('bg-emerald-500');
            }
        },

        async openWhatsAppPairingModal() {
            if (!root.Swal) return;
            if (root.electronAPI && typeof root.electronAPI.getWhatsAppStatus === 'function') {
                try {
                    const st = await root.electronAPI.getWhatsAppStatus();
                    if (st) {
                        this.lastWhatsappState = st;
                        if (st.qr) this.lastWhatsappQr = st.qr;
                    }
                } catch (_) {}
            }

            const isReady = this.lastWhatsappState && this.lastWhatsappState.status === 'ready';
            root.Swal.fire({
                title: isReady ? 'WhatsApp Conectado' : 'Vincular WhatsApp para Corte Z',
                width: '400px',
                showCancelButton: true,
                confirmButtonColor: isReady ? '#DC2626' : '#1D4ED8',
                confirmButtonText: isReady ? 'Desvincular' : 'Recargar QR',
                cancelButtonText: 'Cerrar',
                html: isReady
                    ? `<p class="text-xs text-[#065F46] font-semibold">WhatsApp está vinculado y listo para enviar el Cierre Z al Dueño.</p>`
                    : (this.lastWhatsappQr
                        ? `<div class="space-y-2 text-center">
                               <p class="text-xs text-[#57554F]">Escanea desde WhatsApp → <b>Dispositivos vinculados</b>:</p>
                               <img src="${this.lastWhatsappQr}" alt="QR WhatsApp" class="w-52 h-52 mx-auto border border-[#D8D5CC] rounded-[8px] p-2 bg-white">
                           </div>`
                        : `<p class="text-xs text-[#57554F]">Preparando motor de WhatsApp... espera unos segundos y toca Recargar QR.</p>`)
            }).then(async (res) => {
                if (!res.isConfirmed) return;
                if (isReady && root.electronAPI && typeof root.electronAPI.logoutWhatsApp === 'function') {
                    await root.electronAPI.logoutWhatsApp();
                    this.lastWhatsappQr = '';
                    this.refresh(false);
                } else {
                    this.openWhatsAppPairingModal();
                }
            });
        },

        saveSettingsPanelCloudflareTunnel() {
            if (typeof document === 'undefined') return;
            const domInp = document.getElementById('settings-cf-domain');
            const tokInp = document.getElementById('settings-cf-token');
            if (!domInp || !tokInp) return;

            const cleanHost = normalizeCloudflareHostname(domInp.value);
            const rawTok = tokInp.value.trim();
            const cleanTok = extractCloudflareToken(rawTok);

            if (rawTok && !cleanTok) {
                if (root.Swal) {
                    root.Swal.fire({
                        icon: 'warning',
                        title: 'Token de Cloudflare inválido',
                        text: 'Pega el token que empieza con "eyJh..." o el comando completo de Cloudflare Tunnel.'
                    });
                }
                return;
            }

            domInp.value = cleanHost;
            tokInp.value = cleanTok;

            const s = this.getCurrentSettings();
            s.cloudflareDomain = cleanHost;
            s.cloudflareToken = cleanTok;
            s.publicDomain = cleanTok && cleanHost ? `https://${cleanHost}` : '';
            root.settings = s;
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('freshpos_settings', JSON.stringify(s));
            }
            if (root.cloudSync && typeof root.cloudSync.configure === 'function') {
                root.cloudSync.configure(s);
            } else if (root.electronAPI && typeof root.electronAPI.saveData === 'function') {
                root.electronAPI.saveData({ filename: 'settings.json', data: s }).then(() => {
                    if (root.electronAPI.restartTunnels) root.electronAPI.restartTunnels();
                });
            }

            if (root.Swal) {
                root.Swal.fire({
                    toast: true,
                    position: 'top-end',
                    icon: 'success',
                    title: cleanTok ? `Activando dominio ${cleanHost}...` : 'Enlace automático activo',
                    timer: 4000,
                    showConfirmButton: false
                });
            }
            setTimeout(() => this.refresh(true), 6200);
        },

        init() {
            if (typeof document !== 'undefined') {
                this.mountShell();
            }

            root.renderServerQRs = (customUrl) => {
                if (customUrl) {
                    this.tunnelUrl = cleanOrigin(customUrl);
                    root.lastRemoteUrl = this.tunnelUrl;
                }
                this.renderFromState();
            };

            root.openCurrentLink = (type) => {
                if (!this.activeUrls) this.renderFromState();
                const u = this.activeUrls || buildMultiTenantUrls(root.lastRemoteUrl || this.localOrigin || 'http://localhost:3000', '', '');
                let target = u.mobileUrl;
                if (type === 'jefe') target = u.jefeUrl;
                else if (type === 'download') target = u.downloadUrl;
                else if (type === 'local') target = buildMultiTenantUrls(this.localOrigin || 'http://localhost:3000', this.getCurrentSettings().storeId, this.getCurrentSettings().tenantId).jefeUrl;
                if (target && typeof root.open === 'function') root.open(target, '_blank');
            };

            root.shareLink = (type) => {
                if (!this.activeUrls) this.renderFromState();
                const s = this.getCurrentSettings();
                const u = this.activeUrls || buildMultiTenantUrls(root.lastRemoteUrl || this.localOrigin || 'http://localhost:3000', s.storeId, s.tenantId);
                const url = type === 'jefe' ? u.jefeUrl : u.mobileUrl;
                if (navigator.clipboard && url) {
                    navigator.clipboard.writeText(url).catch(() => {});
                }
                const waUrl = `https://wa.me/${s.bossPhone || ''}?text=${encodeURIComponent(url)}`;
                if (typeof root.open === 'function') root.open(waUrl, '_blank');
            };

            root.openCloudConfig = () => {
                if (typeof root.switchView === 'function') root.switchView('view-server');
                const formDom = typeof document !== 'undefined' ? document.getElementById('ch-domain-form') : null;
                if (formDom) formDom.classList.remove('hidden');
            };

            root.saveCloudflareTunnel = () => this.saveSettingsPanelCloudflareTunnel();

            if (root.electronAPI) {
                if (typeof root.electronAPI.onServerInfo === 'function') {
                    root.electronAPI.onServerInfo((info) => {
                        if (info && info.ip) {
                            this.localOrigin = `http://${info.ip}:${info.port || 3000}`;
                            this.renderFromState();
                        }
                    });
                }
                if (typeof root.electronAPI.onTunnelInfo === 'function') {
                    root.electronAPI.onTunnelInfo((info) => {
                        if (info && info.localIP) {
                            this.localOrigin = `http://${info.localIP}:${info.port || 3000}`;
                        }
                        if (info && info.url) {
                            this.tunnelUrl = cleanOrigin(info.url);
                            root.lastRemoteUrl = this.tunnelUrl;
                        }
                        this.renderFromState();
                    });
                }
                if (typeof root.electronAPI.onWhatsAppQR === 'function') {
                    root.electronAPI.onWhatsAppQR((qrDataUrl) => {
                        this.lastWhatsappQr = qrDataUrl || '';
                        this.lastWhatsappState = { status: 'qr', qr: qrDataUrl };
                    });
                }
                if (typeof root.electronAPI.onWhatsAppStatus === 'function') {
                    root.electronAPI.onWhatsAppStatus((st) => {
                        if (st) {
                            this.lastWhatsappState = st;
                            if (st.qr) this.lastWhatsappQr = st.qr;
                            if (st.status === 'ready') this.lastWhatsappQr = '';
                        }
                    });
                }
                if (typeof root.electronAPI.requestTunnelInfo === 'function') {
                    root.electronAPI.requestTunnelInfo();
                }
            }

            if (typeof root.switchView === 'function' && !root.switchView._chWrapped) {
                const origSwitch = root.switchView;
                const wrapped = (viewId) => {
                    const res = origSwitch(viewId);
                    if (viewId === 'view-server') {
                        this.refresh(true);
                    }
                    return res;
                };
                wrapped._chWrapped = true;
                root.switchView = wrapped;
            }

            setTimeout(() => this.refresh(true), 700);
        }
    };

    root.ConnectionsHub = ConnectionsHub;

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => ConnectionsHub.init());
        } else {
            ConnectionsHub.init();
        }
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            ConnectionsHub,
            cleanOrigin,
            extractCloudflareToken,
            normalizeCloudflareHostname,
            resolveDiscoveryTopic,
            buildMultiTenantUrls,
            selectActiveQrOrigin
        };
    }
})(typeof window !== 'undefined' ? window : globalThis);
