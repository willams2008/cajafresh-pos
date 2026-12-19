/**
 * ============================================================================
 * GUARDIÁN DE TELEMETRÍA Y CAJA NEGRA — CAJA FRESH POS
 * Módulo: src/modules/telemetry.js
 * 
 * Propósito:
 * 1. Blindar la interfaz: Que un error inesperado NUNCA congele la pantalla del cajero.
 * 2. Auto-reportar a Supabase: Envía archivo, línea, módulo y contexto a 'incidentes_pos'.
 * 3. Resiliencia Offline: Si se cae internet, almacena en cola local y envía al reconectar.
 * ============================================================================
 */

(function () {
    const SUPABASE_URL = "https://effgvevvnfzcuvtulyvs.supabase.co";
    const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVmZmd2ZXZ2bmZ6Y3V2dHVseXZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY5NTg0MzgsImV4cCI6MjA5MjUzNDQzOH0.0WzyJcGCuGYfJAIE9g1Gxcm5G4thooHxDV0a4D5jMVk";
    const QUEUE_KEY = "cf_telemetry_offline_queue";
    const DEDUPE_TIME_MS = 60000; // Evita enviar el mismo error en bucle en menos de 1 min

    const recentErrors = new Map();

    window.Telemetry = {
        /**
         * Obtiene el identificador o slug de la tienda configurada
         */
        getStoreSlug: function () {
            try {
                if (window.settings && window.settings.storeId) return window.settings.storeId;
                const saved = localStorage.getItem("store_id") || localStorage.getItem("selected_store_id");
                if (saved) return saved;
            } catch (e) {}
            return "tienda_local";
        },

        /**
         * Captura manualmente una excepción controlada (ej: fallo de impresora)
         */
        captureException: function (error, modulo, contexto) {
            this.report({
                modulo: modulo || "general",
                error_mensaje: error ? (error.message || String(error)) : "Error desconocido",
                stack_trace: error ? (error.stack || "") : "",
                contexto: contexto || {}
            });
        },

        /**
         * Núcleo de reporte: Deduplica y envía a Supabase (o encola si no hay red)
         */
        report: function (data) {
            const errorKey = `${data.modulo}:${data.error_mensaje}:${data.stack_trace ? data.stack_trace.substring(0, 80) : ''}`;
            const now = Date.now();
            
            // Deduplicación contra bucles infinitos
            if (recentErrors.has(errorKey) && (now - recentErrors.get(errorKey)) < DEDUPE_TIME_MS) {
                return;
            }
            recentErrors.set(errorKey, now);

            const payload = {
                tienda_slug: this.getStoreSlug(),
                modulo: data.modulo || "interfaz",
                error_mensaje: (data.error_mensaje || "").substring(0, 1000),
                stack_trace: (data.stack_trace || "").substring(0, 4000),
                contexto: {
                    ...(data.contexto || {}),
                    url: window.location.href,
                    usuario: (window.currentUser && window.currentUser.name) || "cajero",
                    userAgent: navigator.userAgent,
                    timestamp: new Date().toISOString()
                },
                estado: "PENDIENTE"
            };

            console.warn(`[TELEMETRÍA] 🛡️ Registrando incidente en módulo [${payload.modulo}]:`, payload.error_mensaje);

            if (!navigator.onLine) {
                this.enqueueOffline(payload);
                return;
            }

            fetch(`${SUPABASE_URL}/rest/v1/incidentes_pos`, {
                method: "POST",
                headers: {
                    "apikey": SUPABASE_KEY,
                    "Authorization": `Bearer ${SUPABASE_KEY}`,
                    "Content-Type": "application/json",
                    "Prefer": "return=minimal"
                },
                body: JSON.stringify(payload)
            }).catch((err) => {
                console.error("[TELEMETRÍA] Fallo envío a nube, encolando offline:", err);
                this.enqueueOffline(payload);
            });
        },

        /**
         * Encola incidentes en localStorage si no hay internet
         */
        enqueueOffline: function (payload) {
            try {
                const queue = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
                if (queue.length > 50) queue.shift(); // Límite de 50 eventos
                queue.push(payload);
                localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
            } catch (e) {}
        },

        /**
         * Drena y envía incidentes pendientes cuando vuelve la conexión
         */
        drainOfflineQueue: function () {
            if (!navigator.onLine) return;
            try {
                const queue = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
                if (queue.length === 0) return;

                console.log(`[TELEMETRÍA] 📡 Reenviando ${queue.length} incidentes acumulados offline...`);
                
                fetch(`${SUPABASE_URL}/rest/v1/incidentes_pos`, {
                    method: "POST",
                    headers: {
                        "apikey": SUPABASE_KEY,
                        "Authorization": `Bearer ${SUPABASE_KEY}`,
                        "Content-Type": "application/json",
                        "Prefer": "return=minimal"
                    },
                    body: JSON.stringify(queue)
                }).then((res) => {
                    if (res.ok) {
                        localStorage.removeItem(QUEUE_KEY);
                        console.log("[TELEMETRÍA] ✅ Cola offline sincronizada con éxito");
                    }
                }).catch(() => {});
            } catch (e) {}
        },

        /**
         * Aviso sutil en pantalla para el cajero (sin asustar ni bloquear la venta)
         */
        showGracefulNotice: function (msg) {
            try {
                if (window.Swal && typeof window.Swal.fire === "function") {
                    const Toast = window.Swal.mixin({
                        toast: true,
                        position: 'top-end',
                        showConfirmButton: false,
                        timer: 3500,
                        timerProgressBar: true
                    });
                    Toast.fire({
                        icon: 'info',
                        title: msg || 'Aviso del sistema: reporte enviado a soporte.'
                    });
                }
            } catch (e) {}
        }
    };

    // ─── 1. GUARDIÁN GLOBAL DE EXCEPCIONES EN VENTANA ───
    window.onerror = function (message, source, lineno, colno, error) {
        window.Telemetry.report({
            modulo: "interfaz_ui",
            error_mensaje: String(message),
            stack_trace: error && error.stack ? error.stack : `at ${source}:${lineno}:${colno}`,
            contexto: { source, lineno, colno }
        });

        window.Telemetry.showGracefulNotice("Aviso técnico: Se registró una observación sin interrumpir el turno.");
        return true; // Evita que el navegador detenga el script
    };

    // ─── 2. GUARDIÁN DE PROMESAS ASÍNCRONAS NO CAPTURADAS ───
    window.addEventListener("unhandledrejection", function (event) {
        const reason = event.reason;
        window.Telemetry.report({
            modulo: "async_promise",
            error_mensaje: reason ? (reason.message || String(reason)) : "Promesa asíncrona rechazada",
            stack_trace: reason && reason.stack ? reason.stack : "",
            contexto: { type: "unhandledrejection" }
        });

        event.preventDefault(); // Previene congelamiento visual
    });

    // ─── 3. RECONEXIÓN AUTOMÁTICA DE INTERNET ───
    window.addEventListener("online", function () {
        window.Telemetry.drainOfflineQueue();
    });

    // Intentar drenar cola al inicio
    setTimeout(function () {
        window.Telemetry.drainOfflineQueue();
    }, 5000);

    console.log("[TELEMETRÍA] 🛡️ Guardián de excepciones activo y monitoreando el POS.");
})();
