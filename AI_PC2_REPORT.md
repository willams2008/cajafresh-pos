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

## MISIÓN #5 — EN CURSO (Contratos Multi-Tenant & Auditoría Cruzada)
- Iniciando inmediatamente tras publicar Misión #4.
