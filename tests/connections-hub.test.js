/**
 * tests/connections-hub.test.js
 * Pruebas unitarias e integrales del Centro de Conexiones Unificado
 * (Cloudflare Tunnel Base64 tokens, normalización de dominio, failover Error 1033 y QRs Multi-Tenant).
 */
'use strict';

const {
    ConnectionsHub,
    extractCloudflareToken,
    normalizeCloudflareHostname,
    resolveDiscoveryTopic,
    buildMultiTenantUrls,
    selectActiveQrOrigin
} = require('../src/modules/connections-hub');
const { applyAndVerify } = require('../src/modules/first-time-setup');

describe('ConnectionsHub — Cloudflare Tunnel, Base64 Token y QRs Multi-Tenant Dinámicos', () => {
    test('extractCloudflareToken preserva +, / y = en tokens Base64 reales y comandos cloudflared', () => {
        const realStyleBase64Token = 'eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJhYmNkZWYtMTIzNCIsInMiOiJYWVorL2FiY2RlZjEyMzQ1Njc4OTA9PSJ9==';

        expect(extractCloudflareToken(realStyleBase64Token)).toBe(realStyleBase64Token);
        expect(extractCloudflareToken(`cloudflared.exe service install ${realStyleBase64Token}`)).toBe(realStyleBase64Token);
        expect(extractCloudflareToken(`sudo cloudflared tunnel run --token ${realStyleBase64Token} --no-autoupdate`)).toBe(realStyleBase64Token);
        expect(extractCloudflareToken('https://puntopila.emprende.ve')).toBe('');
    });

    test('normalizeCloudflareHostname no duplica puntopila.puntopila.emprende.ve y expande subdominios cortos', () => {
        expect(normalizeCloudflareHostname('puntopila.emprende.ve')).toBe('puntopila.emprende.ve');
        expect(normalizeCloudflareHostname('https://puntopila.emprende.ve/mobile')).toBe('puntopila.emprende.ve');
        expect(normalizeCloudflareHostname('panaderia')).toBe('panaderia.puntopila.emprende.ve');
        expect(normalizeCloudflareHostname('sede2.puntopila.emprende.ve')).toBe('sede2.puntopila.emprende.ve');
    });

    test('detecta Cloudflare Error 1033 (HTTP 530) y hace failover automático al túnel activo', () => {
        const res = selectActiveQrOrigin({
            mode: 'auto',
            publicDomain: 'https://puntopila.emprende.ve',
            tunnelUrl: 'https://essay-mar-substance-convenient.trycloudflare.com',
            localOrigin: 'http://192.168.168.101:3000',
            domainCheck: {
                checkedUrl: 'https://puntopila.emprende.ve',
                reachable: false,
                statusCode: 530,
                isCloudflare1033: true,
                error: 'Cloudflare Error 1033'
            }
        });

        expect(res.source).toBe('tunnel');
        expect(res.origin).toBe('https://essay-mar-substance-convenient.trycloudflare.com');
        expect(res.fallbackReason).toMatch(/Error 1033/i);
        expect(res.fallbackReason).not.toMatch(/Vercel/i);
    });

    test('hace failover a WiFi Local si el dominio da Error 1033 y aún no hay túnel 4G', () => {
        const res = selectActiveQrOrigin({
            mode: 'auto',
            publicDomain: 'https://puntopila.emprende.ve',
            tunnelUrl: '',
            localOrigin: 'http://192.168.168.101:3000',
            domainCheck: {
                checkedUrl: 'https://puntopila.emprende.ve',
                reachable: false,
                statusCode: 530,
                isCloudflare1033: true
            }
        });

        expect(res.source).toBe('local');
        expect(res.origin).toBe('http://192.168.168.101:3000');
    });

    test('evita Error 1033 incluso sin IPC (antes de reiniciar Electron) cuando falta el Token Cloudflare', () => {
        const res = selectActiveQrOrigin({
            mode: 'auto',
            publicDomain: 'https://puntopila.emprende.ve',
            hasCfToken: false,
            tunnelUrl: 'https://essay-mar-substance-convenient.trycloudflare.com',
            localOrigin: 'http://192.168.168.101:3000',
            domainCheck: null
        });

        expect(res.source).toBe('tunnel');
        expect(res.origin).toBe('https://essay-mar-substance-convenient.trycloudflare.com');
        expect(res.fallbackReason).toMatch(/Token/i);
    });

    test('usa el dominio propio Cloudflare cuando tiene Token activo o responde sano (sin Error 1033)', () => {
        const res = selectActiveQrOrigin({
            mode: 'auto',
            publicDomain: 'https://puntopila.emprende.ve',
            tunnelUrl: 'https://puntopila.emprende.ve',
            localOrigin: 'http://192.168.1.10:3000',
            domainCheck: {
                checkedUrl: 'https://puntopila.emprende.ve',
                reachable: true,
                statusCode: 200,
                isCloudflare1033: false
            }
        });

        expect(res.source).toBe('domain');
        expect(res.origin).toBe('https://puntopila.emprende.ve');
        expect(res.fallbackReason).toBe('');
    });

    test('buildMultiTenantUrls y resolveDiscoveryTopic unifican parámetros ?store= y ?tenant=', () => {
        const urls = buildMultiTenantUrls(
            'https://essay-mar-substance-convenient.trycloudflare.com/',
            'panaderia_prueba1',
            'tenant_panaderia_prueba1'
        );

        expect(urls.mobileUrl).toBe('https://essay-mar-substance-convenient.trycloudflare.com/mobile/?store=panaderia_prueba1');
        expect(urls.jefeUrl).toBe('https://essay-mar-substance-convenient.trycloudflare.com/jefe/?tenant=tenant_panaderia_prueba1&store=panaderia_prueba1');
        expect(urls.downloadUrl).toBe('https://essay-mar-substance-convenient.trycloudflare.com/download');
        expect(urls.conectarUrl).toBe('https://essay-mar-substance-convenient.trycloudflare.com/conectar?store=panaderia_prueba1');
        expect(urls.discoveryTopic).toBe('puntopila_pos_panaderia_prueba1');

        expect(resolveDiscoveryTopic('mi_tienda')).toBe('cajafresh_pos_v2_778899_remote');
        expect(resolveDiscoveryTopic('demo_store')).toBe('cajafresh_pos_v2_778899_remote');
    });

    test('FirstTimeSetup.applyAndVerify envía cloudflareToken Base64 intacto y usa túnel rápido cuando no hay token', async () => {
        const refreshSpy = jest.spyOn(ConnectionsHub, 'refresh').mockResolvedValue(null);
        let receivedCloudCfg = null;
        const sampleToken = 'eyJhIjoiOTg3NjU0IiwidCI6InR1bm5lbC1pZCIsInMiOiJzZWNyZXQrL3ZhbHVlPT0ifQ==';

        const resWithToken = await applyAndVerify({
            companyName: 'Panadería Prueba 1',
            branchName: 'Caja Principal',
            storeType: 'kiosko',
            storeId: 'panaderia_prueba1',
            tenantId: 'tenant_panaderia_prueba1',
            bossName: 'Dueño Prueba',
            bossUsername: 'dueno',
            bossPin: '6482',
            bossPinConfirm: '6482',
            productionMode: true,
            exchangeRate: 78.50,
            euroRate: 85.00,
            categories: ['Panadería'],
            pmBank: 'Banesco (0134)',
            pmPhone: '04141234567',
            pmCi: 'J-401112223',
            cloudflareDomain: 'puntopila.emprende.ve',
            cloudflareToken: `cloudflared.exe service install ${sampleToken}`
        }, {
            storage: { getItem: () => null, setItem: () => {} },
            db: { saveStore: async () => {}, getUsers: async () => [], saveUser: async () => {} },
            electronAPI: {
                loadData: async () => ({ success: true, data: {} }),
                saveData: async () => ({ success: true })
            },
            cloudSync: {
                configure: async (cfg) => { receivedCloudCfg = cfg; return { success: true }; },
                getStatus: async () => ({ enabled: true })
            },
            getSettingsRef: () => ({})
        });

        expect(resWithToken.ok).toBe(true);
        expect(receivedCloudCfg.cloudflareDomain).toBe('puntopila.emprende.ve');
        expect(receivedCloudCfg.cloudflareToken).toBe(sampleToken);
        expect(refreshSpy).toHaveBeenCalled();

        // Caso sin dominio propio configurado: usa automáticamente el Túnel Rápido Activo sin tocar puntopila.emprende.ve
        const resQuickTunnel = await applyAndVerify({
            companyName: 'Bodega Rápida',
            branchName: 'Caja 1',
            storeType: 'kiosko',
            storeId: 'bodega_rapida',
            tenantId: 'tenant_bodega_rapida',
            bossName: 'Carlos',
            bossUsername: 'carlos',
            bossPin: '7531',
            bossPinConfirm: '7531',
            productionMode: true,
            exchangeRate: 78.50,
            euroRate: 85.00,
            categories: ['Víveres'],
            pmBank: 'Banesco (0134)',
            pmPhone: '04141234567',
            pmCi: 'V-18222333'
        }, {
            storage: { getItem: () => null, setItem: () => {} },
            db: { saveStore: async () => {}, getUsers: async () => [], saveUser: async () => {} },
            electronAPI: {
                loadData: async () => ({ success: true, data: {} }),
                saveData: async () => ({ success: true }),
                getConnectionDiagnostics: async () => ({
                    localOrigin: 'http://192.168.168.101:3000',
                    tunnelUrl: 'https://essay-mar-substance-convenient.trycloudflare.com',
                    domainCheck: null
                })
            },
            cloudSync: {
                configure: async () => ({ success: true }),
                getStatus: async () => ({ enabled: true })
            },
            getSettingsRef: () => ({})
        });

        expect(resQuickTunnel.ok).toBe(true);
        expect(resQuickTunnel.urls.mobileClientUrl).toBe('https://essay-mar-substance-convenient.trycloudflare.com/mobile/?store=bodega_rapida');
        expect(resQuickTunnel.qrFallbackNotice).toBe('');

        refreshSpy.mockRestore();
    });
});
