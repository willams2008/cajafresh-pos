/**
 * boss-multi/modules/api-client.js
 * Capa unificada de acceso a Supabase y detección LAN vs Cloud (Dominio Custom).
 */
(function (window) {
    'use strict';

    const DEFAULT_URL = 'https://effgvevvnfzcuvtulyvs.supabase.co';
    const DEFAULT_KEY =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVmZmd2ZXZ2bmZ6Y3V2dHVseXZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY5NTg0MzgsImV4cCI6MjA5MjUzNDQzOH0.0WzyJcGCuGYfJAIE9g1Gxcm5G4thooHxDV0a4D5jMVk';

    window.BossAPI = {
        getCredentials() {
            return {
                supabaseUrl: localStorage.getItem('sb_url') || DEFAULT_URL,
                supabaseKey: localStorage.getItem('sb_key') || DEFAULT_KEY,
                tenantId: localStorage.getItem('boss_tenant_id') || 'tenant_default'
            };
        },

        async supaFetch(table, query = '', timeoutMs = 10000) {
            const { supabaseUrl, supabaseKey } = this.getCredentials();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const res = await fetch(`${supabaseUrl}/rest/v1/${table}${query}`, {
                    headers: {
                        apikey: supabaseKey,
                        Authorization: `Bearer ${supabaseKey}`
                    },
                    signal: controller.signal
                });
                clearTimeout(timer);
                if (!res.ok) {
                    if (res.status === 400 && query.includes('tenant_id')) {
                        const cleanQ = query
                            .replace(/or=\(tenant_id\.eq\.[^,]+,tenant_id\.is\.null\)&?/, '')
                            .replace(/tenant_id=eq\.[^&]+&?/, '')
                            .replace(/\?&/, '?')
                            .replace(/\?$/, '');
                        return this.supaFetch(table, cleanQ, timeoutMs);
                    }
                    return [];
                }
                return await res.json();
            } catch (err) {
                clearTimeout(timer);
                console.warn('[BossAPI] supaFetch error:', err.message);
                return [];
            }
        }
    };
})(window);
