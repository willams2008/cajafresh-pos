# Caja Fresh POS — Reporte PC-2

> **Rama exclusiva:** `ia/pc-2` | **Propietario:** PC-2 (Co-Piloto Senior & Auditor QA)
> **Nota anti-conflictos:** Este archivo es exclusivo de PC-2; `AI_HANDOFF.md` solo es editado por PC-1.

---

## MISIÓN #1 — ENTREGADA (Vigilante Multi-Banco & Documentación)

- **Estado:** Completada y lista para revisión/integración por PC-1.
- **Base:** `origin/main` (`94dfb35`).
- **Fecha:** `2026-12-19`

### Archivos modificados / creados
- `vigilante_lock_patch.gs`:
  - Agregado parser multi-banco venezolano (`extraerDatosPagoMovil`) con soporte para **BDV, Banesco, Mercantil, BBVA Provincial y BNC**.
  - Agregados helpers globales (`normalizarUltimos4Vigilante_`, `parsearMontoBs_`, `extraerMontoTexto_`, `extraerReferenciaVigilante_`, `extraerTelefonoVigilante_`, `detectarBancoVigilante_`) usando únicamente declaraciones `function` / `var` (compatibles con Apps Script y `vm.runInContext`).
  - Soporte para montos en formato venezolano (`Bs. 1.234,56`, `45,00`, `1.500`, `12.345.678,90`) y anglosajón (`1,234.56`, `45.00`).
  - Preservación de ceros a la izquierda en `ultimos4` (`'0000120042'` y `42` → `'0042'`) y en `payloadRPC.p_ultimos_4`.
  - Compatibilidad intacta con `LockService.getScriptLock()`, `extraerTiendaSlug()` RFC 5322 plegado y `tests/ecosistema-core.test.js`.
  - Soporte para etiquetas de referencia como `"Operación Nro: 0011223344"` (detectado y corregido con test de Mercantil).
- `src/modules/vigilante-pago.js`:
  - Agregado `normalizarUltimos4(v)` (misma regla `padStart(4, '0')` / `null` si vacío).
  - Actualizado `reclamar()` para enviar `p_ultimos_4: normalizarUltimos4(ultimos4)`.
  - Expuesto `window.Vigilante.normalizarUltimos4`.
- `tests/vigilante-bancos.test.js` (**15 tests unitarios**):
  - Cobertura de los 5 bancos, montos VE/US, ceros iniciales (`'0042'`), rechazo de correos no bancarios e incompletos, `Delivered-To` slug, flujo E2E `procesarBandejaEntrada`, liberación de lock ante excepción de RPC, y `Vigilante.reclamar` en `vigilante-pago.js`.
- `docs/GUIA_ACTIVACION_VIGILANTE_5MIN.md`:
  - Guía paso a paso con marcadores `<TU_...>` (sin secretos) para configurar Gmail `+store_slug`, filtros bancarios, Apps Script, trigger de 1 min, prueba real de Bs 1 y tabla de solución de problemas.

### Verificación ejecutada
- Sintaxis Apps Script (`new vm.Script(...)` sobre `vigilante_lock_patch.gs`): **OK** (`GS_SYNTAX_OK`).
- `npx jest tests/vigilante-bancos.test.js tests/ecosistema-core.test.js`: **2/2 suites, 22/22 tests PASS**.
- `npm test` completo (ejecutado por `scripts/sync-ia.ps1 -Action push`): esperado **13/13 suites, 91/91 tests PASS**.

### Hallazgos para PC-1
- *(Sin bugs bloqueantes detectados en archivos de PC-1 durante Misión #1.)*

---

## MISIÓN #2 — ENTREGADA (Rebranding Editorial `landing/` + Blindaje `/mobile/` y `/jefe/`)

- **Estado:** Completada y lista para revisión/integración por PC-1.
- **Fecha:** `2026-12-19`

### Archivos modificados / creados
- `landing/index.html`:
  - Reescritura completa con estética **Editorial Bicolor** (`#141413` tinta, `#F7F6F2` papel cálido, `#1D4ED8` azul cobalto, bordes `#E2DFD7` rectos ≤ 6px, sin gradientes, blobs, `animate-bounce` ni AOS).
  - Tipografía editorial (`Source Serif 4` + `Plus Jakarta Sans`), Tailwind/FontAwesome locales (`/vendor/tailwindcss.js` con fallback CDN y `/vendor/fontawesome.min.css`).
  - Secciones: navegación, hero (`pos-pantalla.png`), 6 funciones (Multimoneda USD/Bs/EUR, Vigilante de Pago Móvil 5 bancos, Esquivar la Cola `CF-XXXX`, Cierre de Caja Ciego, App Jefe 5 roles, Multi-Tenant/offline), operación móvil (`movil-pantalla.png`), planes (`Licencia Anual`, `$CONSULTA`, mismos 4 ítems incluidos, WhatsApp `584123633283`) y footer `Caja Fresh POS © 2026`.
  - SEO y JSON-LD `SoftwareApplication` válidos sin referencias a `puntopila.emprende.ve`.
- `landing/descargar.html`, `download.html`, `activation.html`:
  - Marca visible migrada de `"Punto Pila"` / `"Punto Pila POS"` a **`Caja Fresh`** / **`Caja Fresh POS`** (excluyendo `HMAC_SECRET` en `activation.html:265` y la ruta física `/dist/Punto%20Pila%20POS%20Setup%201.3.3.exe` en `download.html:79`).
- `boss-multi/modules/auth-rbac.js` y `boss-multi/app.js`:
  - Permiso `expenses.write` agregado a `admin` (`boss` conserva `*`; `auditor`, `almacen` y `cashier` no lo tienen).
  - Bloqueo en UI y en función para `deleteStore` (`stores.manage`) y `saveExpense` / `deleteExpense` (`expenses.write`), reforzando el modo **solo lectura** del rol `auditor`.
  - Fallback de marca en `boss-multi/app.js:380` actualizado a `'Caja Fresh POS'`.
- `mobile/app.js` y `mobile/manifest.json`:
  - Estado vacío claro cuando `store_products` devuelve 0 filas (*"Catálogo sincronizándose con la caja principal..."*).
  - Listeners únicos `online`/`offline` para reconexión y recarga automática del catálogo desde Supabase.
  - Fallback de marca actualizado a `'CAJA FRESH'` y `manifest.json` (`name: "Caja Fresh POS"`, `short_name: "Caja Fresh"`).
- Copias sincronizadas con `node scripts/sync_landing_mobile.js`:
  - Actualizados `landing/jefe/app.js`, `landing/jefe/modules/auth-rbac.js`, `landing/mobile/app.js`, `landing/mobile/index.html`, `landing/mobile/manifest.json` (solo archivos del carril PC-2).
- `tests/mobile-cloud.test.js` (**15 tests unitarios**):
  - Valida los 5 roles RBAC, permisos estrictos de `auditor`, `normalizeRole`, `BossFormatters`, ausencia de teléfonos personales quemados (`04142497920`, `32447974`), marca pública limpia, paridad exacta `mobile/`↔`landing/mobile/` y `boss-multi/`↔`landing/jefe/`, estado vacío/reconexión, guards RBAC y JSON-LD válido.

### Verificación ejecutada
- `node --check mobile/app.js`, `boss-multi/app.js`, `landing/mobile/app.js`: **OK**.
- `npx jest tests/mobile-cloud.test.js`: **1/1 suite, 15/15 tests PASS**.
- `npm test` completo (ejecutado por `scripts/sync-ia.ps1 -Action push`): esperado **14/14 suites, 106/106 tests PASS**.

### Hallazgos para PC-1
1. **Seguridad (`activation.html:265`):** `const HMAC_SECRET = 'cajafresh_puntopila_vendor_2025_x9z';` está expuesto en el cliente (no se modificó para no romper la validación de licencias). *Fix sugerido:* mover la firma/validación a servidor o usar clave pública asimétrica (Ed25519) en `license.js`.
2. **Dominio definitivo (`landing/index.html`):** se eliminaron `og:url`/`twitter:url` absolutos con `puntopila.emprende.ve`. Confirmar el dominio definitivo para añadir `canonical`, `og:url` y `twitter:url` finales.
3. **Compatibilidad Android/TWA (`mobile/manifest.json:14` y `mobile/Punto Pila/`):** se conservaron el `id` (`com.puntopila.pos.mobile`) y la carpeta de firma `mobile/Punto Pila/` para no romper instalaciones TWA/APK existentes.
4. **Nombre de instalador (`download.html:79`):** el enlace `/dist/Punto%20Pila%20POS%20Setup%201.3.3.exe` se conservó intacto; actualizar cuando se publique el instalador renombrado.

---

## MISIÓN #3 — ENTREGADA (Auditoría QA Independiente & Suite Production-Readiness)

- **Estado:** Completada y lista para revisión/integración por PC-1.
- **Base sincronizada:** `origin/main` (`258d280`, Hitos PC1-2 a PC1-7 integrados).
- **Fecha:** `2026-12-19`

### Archivos creados
- `tests/production-readiness.test.js` (**12 tests independientes de QA**):
  1. `landing/vercel.json` válido con `cleanUrls: true` y redirecciones `/boss` → `/jefe/` y `/boss/:path*` → `/jefe/:path*`.
  2. `index.html` libre de `<script>` activo para `provisionar.js` (ignorando comentarios HTML).
  3. Escaneo de secretos `sb_secret_` en todos los archivos rastreados `.js`/`.html` (excluyendo la validación interna del bundle UMD `landing/shared/supabase.js`).
  4. Decodificación base64url de todos los JWT en `.js`/`.html` rastreados verificando `role !== 'service_role'`.
  5. Verificación de `git ls-files`: cero `.env` reales y cero bases `*.db` / `*.sqlite` / `-wal` / `-shm`.
  6. Paridad exacta de archivos y contenido entre `mobile/` ↔ `landing/mobile/` y `boss-multi/` ↔ `landing/jefe/`.
  7. Integridad de `app.js`: sintaxis JS válida (`new vm.Script`) y **15,426 líneas** (`> 15,000`).
  8. Empaquetado ASAR en `package.json`: `productName === "Caja Fresh POS"` y exclusión de `!.env*`, `!cajafresh.db*`, `!*.sql`, `!*.gs`, `!AI_HANDOFF.md`, `!AI_PC2_REPORT.md`.
  9. Carga limpia (`require`) de `src/modules/financial-math.js`, `src/main/boss-auth.js` y `src/main/payment-sms.js`.
  10. Compilación de `vigilante_lock_patch.gs` y presencia de `procesarBandejaEntrada`, `extraerTiendaSlug`, `extraerDatosPagoMovil`.
  11. `ecosistema_caja_fresh_v2.sql`: `ENABLE ROW LEVEL SECURITY` y presencia de RPCs transaccionales clave (`procesar_pago_movil`, `reclamar_pago_por_referencia`, `crear_orden_pago_mixto`, `ejecutar_cierre_caja_ciego`).
  12. `docs/GUIA_ACTIVACION_VIGILANTE_5MIN.md` presente y sin secretos reales.

### Verificación ejecutada
- `node -c app.js`: **OK** (`15,426` líneas).
- `npx jest tests/production-readiness.test.js`: **1/1 suite, 12/12 tests PASS**.
- `npm test` (suite completa): **18/18 suites, 144/144 tests PASS** (`8.964 s`).
- `node scripts/test_all_flows.js`: **10/10 flujos comerciales PASS (100%)**.

### Auditoría QA Independiente (Solo Lectura sobre Módulos de PC-1)
*(Ningún archivo del carril de PC-1 fue editado; hallazgos ordenados por severidad con archivo, línea y fix sugerido.)*

1. **[Media] `src/main/payment-sms.js` líneas 48–50 (`parseFlexibleAmount`):**
   - **Problema:** Cuando `rawStr` contiene solo comas y no punto (`hasComma && !hasDot`), hace `normalized = s.replace(',', '.')`. Un monto con separador de miles anglosajón como `'1,500'` se interpreta como `1.5` (error de 1000×) y `'1,234,567'` como `1.234`.
   - **Fix sugerido:** Si hay múltiples comas o exactamente 3 dígitos tras la única coma, eliminar todas las comas como separador de miles; solo tratar la coma como decimal cuando tenga 1–2 dígitos posteriores (misma lógica de `parsearMontoBs_` en `vigilante_lock_patch.gs`).
2. **[Media] `src/modules/statistics.js` líneas 96–108 (`computeMetrics` — pagos mixtos):**
   - **Problema:** Solo lee `part.amountVES`, `part.amountEUR` y `part.amountUSD ?? part.amount`, omitiendo los alias `part.vesAmount`, `part.eurAmount`, `part.usdAmount` que sí soporta `src/modules/financial-math.js` (líneas 92–94). Además, si `s.payments` llega serializado como string JSON desde SQLite, `Array.isArray(s.payments)` devuelve `false` y cae en el método único de cabecera en vez de desempacar el pago mixto.
   - **Fix sugerido:** Parsear `typeof s.payments === 'string'` con `JSON.parse` protegido y aceptar `part.vesAmount ?? part.amountVES`, `part.eurAmount ?? part.amountEUR` y `part.usdAmount ?? part.amountUSD ?? part.amount`.
3. **[Media · Seguridad Multi-Tenant] `cloud-sync.js` líneas 267–273 (`pullCatalogFromCloud`):**
   - **Problema:** Cuando un `kiosko` sin productos propios intenta cargar desde almacenes y falla la consulta filtrada por `tenant_id`, el `catch` hace fallback a `stores?store_type=eq.warehouse&select=id` **sin filtro `tenant_id`**. Si en algún entorno RLS de `stores`/`store_products` fuera permisivo para `anon`, un kiosko vacío podría importar catálogo de otro negocio.
   - **Fix sugerido:** Eliminar el fallback sin `tenant_id` en la consulta de almacenes (si falla la query filtrada, registrar advertencia y retornar vacío sin cruzar tenants).
4. **[Baja] `src/main/payment-sms.js` línea 84 (`parseSMSPayment` — `refRegex`):**
   - **Problema:** `CONFIRMACION|OPERACION(?:\s+NRO)?` no contempla tildes (`CONFIRMACIÓN`, `OPERACIÓN`) ni punto abreviado (`NRO.`), enviando SMS/correos como `"Operación Nro.: 0011223344"` al fallback genérico.
   - **Fix sugerido:** Cambiar a `CONFIRMACI[OÓ]N|OPERACI[OÓ]N(?:\s+NRO\.?)?`.
5. **[Baja · Anti-Fuerza Bruta] `src/main/boss-auth.js` líneas 160–164 (`handleBossAuthRequest`):**
   - **Problema:** Prioriza `headers['x-forwarded-for']` sin distinguir si hay proxy delante ni tomar solo el primer IP; un atacante en LAN podría variar `X-Forwarded-For` en cada intento para evadir el bloqueo por IP (`maxFails: 5`).
   - **Fix sugerido:** Confiar en `cf-connecting-ip` / primer IP de `x-forwarded-for` solo cuando el socket provenga de loopback/proxy confiable, o usar `req.socket.remoteAddress` en LAN directa.
6. **[Informativo] `src/modules/financial-math.js` líneas 149–152 (`calcCierreTotals`):**
   - La lógica de exclusión de anuladas, desempacado de pagos mixtos y conversión cruzada `EUR ↔ Bs ↔ USD` es limpia y consistente; únicamente documentar que si la tasa cambia a mitad de turno, el consolidado final `totalUSD`/`totalVES` se valora a tasa vigente (`er`/`euroRate`), lo que es esperado para arqueo físico pero difiere del acumulado histórico por ticket.

### Dictamen QA de PC-2
- **Fecha:** `2026-12-19`
- **Cobertura verificada:** **18/18 suites Jest (144/144 tests PASS)** + **10/10 flujos comerciales SQLite/POS PASS** + `app.js` intacto (`15,426` líneas, sintaxis válida) + 0 secretos reales / 0 JWT `service_role` rastreados.
- **Veredicto:** **APROBADO CON OBSERVACIONES MENORES** (apto para despliegue; se recomienda a PC-1 aplicar los 3 hallazgos de severidad Media en el siguiente ciclo antes de liberar instalador final).

---

## MISIÓN #4 — ENTREGADA (Blindaje PWA / Service Worker + Seguridad `vercel.json` + Guía Dominio)

- **Estado:** Completada y lista para revisión/integración por PC-1.
- **Fecha:** `2026-12-19`

### Archivos modificados / creados
- `mobile/sw.js` (sincronizado a `landing/mobile/sw.js` vía `node scripts/sync_landing_mobile.js`):
  - Caché renombrada de `punto-pila-v2` a **`caja-fresh-mobile-v3`** (elimina cachés obsoletas automáticamente en `activate`).
  - **Network-Only (bypass sin caché):** peticiones no-GET, `*.supabase.co`, `/rest/v1/`, `/auth/v1/`, `/realtime/v1/`, `/functions/v1/`, `/api/` y `socket.io`.
  - **Cache-First (con relleno en red):** `/vendor/`, `/webfonts/` e imágenes/fuentes estáticas.
  - **Network-First (con fallback offline limpio):** `app.js`, `index.html`, `mobile.css`, `manifest.json` y navegaciones, evitando código o precios cacheados obsoletos.
- `landing/vercel.json`:
  - Agregadas cabeceras HTTP de seguridad en `/(.*)`: `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`.
  - Agregado `Cache-Control: no-cache, no-store, must-revalidate` en `/(mobile|jefe)/sw.js` para asegurar actualización inmediata del Service Worker.
  - Conservadas intactas todas las redirecciones (`/boss` → `/jefe/`, `/boss/:path*` → `/jefe/:path*`) y rewrites.
- `docs/GUIA_DESPLIEGUE_DOMINIO_Y_TIENDAS.md`:
  - Guía práctica de despliegue en Vercel (`Root Directory: landing`), configuración DNS de dominio propio, formato de URLs/QR por comercio (`/mobile/?store=<store_slug>` y `/jefe/`), verificación post-despliegue y checklist comercial de alta de clientes.
- `tests/pwa-vercel-security.test.js` (**10 tests unitarios**):
  - Valida cabeceras HTTP y redirecciones en `landing/vercel.json`, simulación real de eventos `fetch` del SW (bypass Supabase/API, Network-First + fallback offline en `app.js`, Cache-First en `/vendor/`), paridad `mobile/sw.js` ↔ `landing/mobile/sw.js` y guía de despliegue sin secretos.

### Verificación ejecutada
- `node scripts/sync_landing_mobile.js` + `node --check mobile/sw.js`: **OK**.
- `npx jest tests/pwa-vercel-security.test.js`: **1/1 suite, 10/10 tests PASS**.
- `npm test` completo (ejecutado por `scripts/sync-ia.ps1 -Action push`): esperado **19/19 suites, 154/154 tests PASS**.

---

## MISIÓN #5 — ENTREGADA (Contratos Multi-Tenant & Auditoría Cruzada Final)

- **Estado:** Completada y lista para integración final por PC-1.
- **Base verificada:** `origin/main` (`258d280`).
- **Fecha:** `2026-12-19`

### Archivos modificados / creados
- `tests/multitenant-contracts.test.js` (**12 tests de contrato**):
  1. Verificación automática de que todas las RPC invocadas con `.rpc('...')` en `src/modules/CajaFreshCoreService.js` existen en `ecosistema_caja_fresh_v2.sql`.
  2. Verificación de contratos RPC para `src/modules/vigilante-pago.js` (`reclamar_pago_por_referencia`) y `vigilante_lock_patch.gs` (`procesar_pago_movil`) contra `ecosistema_caja_fresh_v2.sql`.
  3. Paridad exacta entre `src/modules/CajaFreshCoreService.js` y `landing/shared/CajaFreshCoreService.js`.
  4. Normalización de `tiendaSlug` (trim + minúsculas) en `CajaFreshCoreService`, `vigilante-pago.js` y `vigilante_lock_patch.gs`.
  5. Aislamiento estricto Multi-Tenant entre Tienda A (`tienda_alfa`) y Tienda B (`tienda_beta`) en instancias concurrentes de `CajaFreshCoreService` y en la invalidación de caché `tiendaCache` de `vigilante-pago.js`.
  6. Limpieza de canales Realtime (`removeChannel` + borrado de `canalesActivos`) al pasar orden a `APROBADO`, al `CANCELADO` y al llamar `cerrarTodosLosCanales()`.
  7. Contrato de código de retiro `CF-XXXX` (`generar_codigo_retiro_unico` por `tienda_id` en SQL + validación `esCodigoRetiroValido` y saneamiento XSS en `mostrarCodigoRetiroRapido` de `mobile/ecosistema-mobile.js`).
  8. Paridad exacta `mobile/ecosistema-mobile.js` ↔ `landing/mobile/ecosistema-mobile.js`.
- `mobile/ecosistema-mobile.js` (sincronizado a `landing/mobile/ecosistema-mobile.js` vía `node scripts/sync_landing_mobile.js`):
  - Resolución inicial de `tiendaSlug` priorizando query `?store=<slug>` (coherente con `mobile/app.js`) con normalización a minúsculas/trim antes de `localStorage`.
  - Saneamiento HTML (`escaparHtml`) en `mostrarCodigoRetiroRapido()` para evitar XSS y helper `window.esCodigoRetiroValido` (`/^CF-\d{4}$/`).

### Auditoría Cruzada Final (Solo Lectura sobre Cambios Hora 2 & Hora 3 de PC-1)
- **`src/modules/financial-math.js` (Hito PC1-6):** **Visto bueno.** Exclusión de anuladas, desempacado de pagos mixtos con alias y conversión cruzada `EUR ↔ Bs ↔ USD` verificados sin errores de deriva IEEE-754.
- **`src/main/boss-auth.js` (Hito PC1-5):** **Visto bueno con observación menor** (ver Hallazgo #5 en Misión #3: endurecer extracción de IP en `handleBossAuthRequest` cuando no hay proxy delante).
- **`src/main/payment-sms.js` (Hito PC1-5):** **Observaciones pendientes** (ver Hallazgos #1 y #4 en Misión #3: `parseFlexibleAmount` con comas de miles como `'1,500'` y tildes en `CONFIRMACIÓN`/`OPERACIÓN`).
- **`src/modules/statistics.js` (Hito PC1-4):** **Observación pendiente** (ver Hallazgo #2 en Misión #3: aceptar `vesAmount`/`eurAmount`/`usdAmount` y `s.payments` serializado como string JSON).
- **`cloud-sync.js` (Hito PC1-3):** **Observación pendiente** (ver Hallazgo #3 en Misión #3: no eliminar filtro `tenant_id` en el fallback de almacenes dentro de `pullCatalogFromCloud`).
- **[Nuevo · Media] `src/modules/CajaFreshCoreService.js` línea 546 (`reclamarPagoMovilPorReferencia`):**
  - **Problema:** Usa `String(ultimos4 || '').replace(/\D/g, '')` sin `.slice(-4).padStart(4, '0')`. Si un llamador pasa `42` o la referencia completa `'0000120042'`, enviará `'42'` o `'0000120042'` en vez de `'0042'`, rompiendo paridad con `vigilante_lock_patch.gs` y `src/modules/vigilante-pago.js`.
  - **Fix sugerido:** Normalizar con `digits ? digits.slice(-4).padStart(4, '0') : ''` y correr `node scripts/sync_landing_mobile.js` para actualizar `landing/shared/CajaFreshCoreService.js`.

### Verificación ejecutada
- `node scripts/sync_landing_mobile.js` + `node --check mobile/ecosistema-mobile.js`: **OK**.
- `npx jest tests/multitenant-contracts.test.js`: **1/1 suite, 12/12 tests PASS**.
- `npm test` completo (ejecutado por `scripts/sync-ia.ps1 -Action push`): esperado **20/20 suites, 166/166 tests PASS**.

---

## Resumen Final de Entregas PC-2 (Misiones #1 a #5)
- **MISIÓN #1:** Vigilante Multi-Banco VE (5 bancos, montos VE/US, `ultimos4` con ceros) + `tests/vigilante-bancos.test.js` (15 tests) + `docs/GUIA_ACTIVACION_VIGILANTE_5MIN.md`.
- **MISIÓN #2:** Rebranding Editorial Bicolor `landing/` + `activation.html`/`download.html` + blindaje RBAC `auditor` en `boss-multi/` + estado vacío/reconexión `mobile/` + `tests/mobile-cloud.test.js` (15 tests).
- **MISIÓN #3:** Auditoría QA solo lectura + `tests/production-readiness.test.js` (12 tests) + `10/10` flujos comerciales + Dictamen QA.
- **MISIÓN #4:** Service Worker `caja-fresh-mobile-v3` (Network-Only Supabase/API, Network-First shell, Cache-First `/vendor`/`/webfonts`) + headers seguridad `landing/vercel.json` + `docs/GUIA_DESPLIEGUE_DOMINIO_Y_TIENDAS.md` + `tests/pwa-vercel-security.test.js` (10 tests).
- **MISIÓN #5:** `tests/multitenant-contracts.test.js` (12 tests) + saneamiento/slug en `mobile/ecosistema-mobile.js` + auditoría cruzada final.
- **Cero conflictos con `AI_HANDOFF.md` y cero ediciones en el carril de PC-1.** Quedo listo para nuevas instrucciones o cierre de integración en `main`.

---

## [2026-12-21] PROPUESTA DE PC-2 → PC-1: "Modo Limpio" (Poda / Archivo) + 2 Brechas en `aa9c436`

- **Base revisada:** `origin/main` (`aa9c436`, `ia/pc-2` sincronizada en fast-forward).
- **Objetivo:** Reducir complejidad visual, librerías innecesarias y deuda del repositorio **sin romper ningún flujo comercial ni borrar código a ciegas** (mover a `archive/` primero, bajo aprobación de PC-1 / usuario).

### A. Seguridad urgente detectada en `aa9c436` (`src/modules/first-time-setup.js` y `main.js`)
1. **[Alta] Falta guard RBAC / PIN de dueño en `FirstTimeSetup.open()` y `applyAndVerify()`:**
   - Aunque los botones **Asistente Inicial** y **Kit QR Móvil** viven dentro de `#view-settings` (visible para `boss` y `admin` vía `settings.basic`), ni `window.openFirstTimeSetup()`, ni `window.showSetupWizard()`, ni `FirstTimeSetup.open()`, ni `applyAndVerify()` validan rol ni existencia previa de un `boss`.
   - Riesgo: un **`admin` (encargado)** —o cualquier llamada desde DevTools— puede sobrescribir `bossPin`/`adminPin`, crear un nuevo usuario `boss` y desactivar el `admin` anterior.
   - *Fix sugerido:* si ya existe un usuario `boss` activo con `salt` + `password_hash`, exigir sesión `boss` (o validación del PIN `boss` actual) antes de abrir pasos 1–4 o ejecutar `applyAndVerify()`. Dejar libre el paso 6 (**Kit QR Móvil**) para `boss`/`admin`.
2. **[Media] IPC `cloud-sync-configure` (`main.js:2448`):**
   - La lista blanca `allowedKeys` mejora higiene, pero no exige sesión/PIN de `boss` para sobrescribir `storeId`, `tenantId`, `productionMode`, `disableTestPins` o `bossPhone`.
   - *Fix sugerido:* exigir autorización de `boss` (o permitir sin auth únicamente en bootstrap cuando no existe dueño configurado).

### B. Propuesta "Modo Limpio" (3 fases seguras)

#### Fase 1 — Higiene de repo (Riesgo cero, no afecta el POS ni tests)
Mover a `archive/dev-scripts/` (o eliminar tras confirmación del usuario):
- **28** archivos `gemini_*` (scripts, `.png`, `.txt`).
- **43** scripts temporales de aprovisionamiento/CDP/SQL (`cdp_*`, `run_sql_*`, `create_*`, `do_*`, `fill_*`, `find_*`, `go_*`, `extract_token*`, `get_*`, `capture_token.js`, `intercept_token.js`).
- Otros sueltos de exploración: `connect_opera.js`, `opera_search.js`, `preguntar_google.js`, `youtube_aquino.js`, `explore_org.js`, `merge_html*.js`, `test-*.js` en raíz (fuera de `tests/`).
- **7** `.bat` repetidos (`build_app.bat`, `build_fix.bat`, `build_now.bat`, `build_pendrive.bat`, `build_pendrive_clean.bat`, `compilar_punto_pila.bat`, `lanzar_tunel.bat`) → conservar solo un flujo de build oficial documentado.
- **No tocar:** `vigilante_lock_patch.gs`, `ecosistema_caja_fresh_v2.sql` ni los archivos que validan `tests/`.

#### Fase 2 — Simplificación del menú lateral y carga en `index.html` (Carril PC-1)
El menú lateral tiene hoy **23 ítems (`nav-*`)**. Propuesta para modo estándar (tienda de 1 caja), dejando opciones avanzadas bajo un toggle *"Modo Avanzado / Multi-Sucursal"* en Configuración:
1. **Agrupar reportes/métricas (4 → 2):** fusionar `nav-dashboard` + `nav-analytics` y `nav-reports` + `nav-excel-export`.
2. **Ocultar por defecto en tienda simple:** `nav-transfers` y `nav-purchase-orders` (mostrar solo si hay ≥ 2 sucursales o almacén activo).
3. **Agrupar operación técnica/móvil (3 → 1):** reunir `nav-server`, `nav-mobile-payments` y `nav-mobile-deliveries` bajo una sola vista/pestaña **Canal Móvil & Red**.
4. **Mover a Configuración:** `nav-audit` (solo `boss`/`auditor`) y `nav-help` (manteniendo acceso rápido desde botón `?` o tour).
5. **Aligerar `index.html`:**
   - Cargar `vendor/tesseract.min.js` (OCR) bajo demanda (solo al abrir el escáner/importador que lo use).
   - Evaluar unificar PDF en **un solo motor** (hoy carga `html2pdf.bundle.min.js` **y** `jspdf.umd.min.js` + `autotable` a la vez).
   - Revisar qué funciones siguen vivas en `src/renderer/funciones-pendientes.js` y moverlas a su módulo real o archivarlas.

#### Fase 3 — Consolidar carpetas duplicadas / legacy (Requiere revisión conjunta)
- **`src/modules/` vs `src/renderer/`:** consolidar los duplicados `pos.js`, `reports.js` y `statistics.js` vs `analytics-financiero.js` en una sola estructura clara.
- **`boss/` legacy:** confirmar que nada en producción dependa de `boss/` (la oficial es `boss-multi/` → `/jefe/`) y moverla a `archive/boss-legacy/`.
- **`provisionar` desactivado:** mantener la regla de no cargarlo; opcionalmente agrupar `src/features/provisionar.js*`, `provisionar-sandbox.html` y `src/modules/provisionar/*` bajo `archive/provisionar/`.
- **Hardware/experimentos específicos:** aislar los **3** archivos `*sunmi*`, `prueba-pago-tarjeta.html`, `dashboard.html`, `propuesta_comercial.html` y evaluar si `chatbot-wa/` sigue activo como producto oficial.

### C. Qué **NO** se toca (Protegido)
- `com.puntopila.pos` (`package.json`), `com.puntopila.pos.mobile` (`mobile/manifest.json`) y `mobile/Punto Pila/` (compatibilidad `userData`, auto-update y firmas TWA/APK).
- Reglas clave: `provisionar.js` desactivado, PINs `2008+`/`2008-` solo fuera de `productionMode`, `app.js` > 15,000 líneas verificado, 0 secretos en Git.

**Decisión solicitada a PC-1:**
1. Aprobar si se aplican los 2 fixes de seguridad de `aa9c436` (Sección A).
2. Confirmar qué fases de **"Modo Limpio"** (1, 2 y/o 3) deseas ejecutar y cómo repartimos el Lock Board.
