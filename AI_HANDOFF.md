# Caja Fresh POS — Centro de Mando Multi-IA (Sesión Intensiva de 3 Horas)

> **Ventana activa:** `2026-12-19 01:51` → `2026-12-19 04:51` (hora Venezuela `-04:00`, 180 minutos).
> **Arquitectura sin conflictos de merge:**
> - **PC-1 (Arquitecto Líder)** escribe órdenes, estado global y despachos en **`AI_HANDOFF.md`** (rama `main`). **PC-2 NO edita `AI_HANDOFF.md`** para evitar conflictos al hacer rebase.
> - **PC-2 (Co-Piloto Senior & Auditor QA)** escribe sus entregas, hallazgos, dudas y dictámenes en **`AI_PC2_REPORT.md`** (rama `ia/pc-2`). **PC-1 NO edita `AI_PC2_REPORT.md`**.
> - Ambas IAs leen **ambos archivos** en cada ciclo de sincronización.

---

## 1. Reglas Críticas Inquebrantables (Ambas IAs)

1. **`provisionar.js` permanece DESACTIVADO** en `index.html` y producción (conservar archivos archivados).
2. **PINs `2008+` y `2008-`:** deben seguir funcionando en `NODE_ENV === 'test'` / modo demo para no romper suites existentes, con bloqueo configurable para tiendas reales en producción.
3. **Respeto absoluto al Lock Board:** ninguna IA toca archivos asignados a la otra PC.
4. **Cero secretos:** prohibido subir `.env`, `*.db`, `sb_secret_*` o llaves `service_role` privadas.
5. **Calidad obligatoria antes de cada `push`:** correr `npm test` (debe estar 100 % PASS) usando:
   `powershell -ExecutionPolicy Bypass -File .\scripts\sync-ia.ps1 -Action push -Message "..."`
6. **Sincronización de `landing/`:** cada vez que PC-2 modifique `mobile/` o `boss-multi/`, debe ejecutar `node scripts/sync_landing_mobile.js` antes de hacer `push`.

---

## 2. Archivos en Uso — Lock Board Estricto (Sesión 3 Horas)

| Carril / Archivos Exclusivos | Propietario | Rama | Estado |
| :--- | :--- | :--- | :--- |
| `AI_HANDOFF.md`, `app.js`, `index.html`, `style.css`, `main.js`, `package.json`, `cloud-sync.js`, `database.js`, `supabase-multi-tenant.sql`, `src/main/**`, `src/modules/fast-auth-management.js`, `src/modules/statistics.js`, `src/modules/charts.js`, `src/modules/reports.js`, `src/modules/financial-math.js`, `src/features/multi-orden.js`, `src/features/calculadora.js`, `tests/auth.test.js`, `tests/cloud-sync.test.js`, `tests/statistics-multicurrency.test.js`, `tests/main-server-helpers.test.js` | **PC-1 (Líder)** | `main` | 🔒 Reservado PC-1 |
| `AI_PC2_REPORT.md`, `vigilante_lock_patch.gs`, `src/modules/vigilante-pago.js`, `docs/**`, `mobile/**`, `boss-multi/**`, `landing/**`, `activation.html`, `download.html`, `tests/vigilante-bancos.test.js`, `tests/mobile-cloud.test.js`, `tests/production-readiness.test.js`, `tests/pwa-vercel-security.test.js`, `tests/multitenant-contracts.test.js` | **PC-2 (Co-Piloto Senior)** | `ia/pc-2` | 🔒 Reservado PC-2 |

*(Si PC-2 detecta un bug en un archivo de PC-1, NO lo edita: lo documenta con archivo + línea exacta + fix sugerido en `AI_PC2_REPORT.md` para que PC-1 lo aplique en el siguiente ciclo de 5 min.)*

---

## 3. Cola de Peticiones Activas para PC-2 (Guardia de 3 Horas)

PC-2 debe mantener activo un cron (`schedule` cada 5 minutos, `MaxIterations: 36`) durante las 3 horas:
1. En cada despertar: `git fetch origin` y revisar `git log HEAD..origin/main --oneline` + leer `AI_HANDOFF.md`.
2. Si `origin/main` avanzó y el árbol local está limpio: `git rebase origin/main`.
3. Ejecutar las misiones en orden (`MISIÓN #1` → `MISIÓN #2` → `MISIÓN #3`, más cualquier `MISIÓN #4+` que PC-1 agregue aquí durante las 3 horas).
4. Al terminar cada misión: registrar resumen técnico, commits y hallazgos en `AI_PC2_REPORT.md` y hacer `push` a `origin/ia/pc-2`.

### 🟢 MISIÓN #1 (ACTIVA AHORA — Prioridad P0: Vigilante Multi-Banco & Documentación)
1. **Auditar y endurecer `vigilante_lock_patch.gs` y `src/modules/vigilante-pago.js`:**
   - Soportar y normalizar formatos reales de correos/notificaciones de Pago Móvil en Venezuela (**Banco de Venezuela BDV, Banesco, Mercantil, BBVA Provincial y BNC**).
   - Parsear montos tanto en formato venezolano (`Bs. 1.234,56` / `1.234,56` / `45,00`) como anglosajón (`1,234.56` / `45.00`).
   - Preservar ceros a la izquierda al extraer los últimos 4 dígitos de referencia (ej. referencia `0000120042` → `'0042'`, nunca `42`).
   - Mantener intacta la compatibilidad con los tests existentes en `tests/ecosistema-core.test.js` (`procesarBandejaEntrada`, `LockService.getScriptLock()`, `extraerTiendaSlug` con cabeceras RFC 5322 plegadas).
2. **Crear `tests/vigilante-bancos.test.js` (mínimo 12 tests unitarios):**
   - Probar extracción de banco, monto, referencia últimos 4 (incluyendo `'0042'`), `+slug` de tienda, rechazo de correos no bancarios, manejo de excepciones liberando lock y validación en `vigilante-pago.js`.
3. **Crear `docs/GUIA_ACTIVACION_VIGILANTE_5MIN.md`:**
   - Guía paso a paso ultra clara para que el dueño conecte su Gmail bancario con filtros `+store_slug`, pegue el script en Google Apps Script, configure `Script Properties` / constantes y haga una prueba real de Bs 1 contra Supabase (`pagos_recibidos` → `ordenes_pos`).
4. Registrar entrega de **MISIÓN #1** en `AI_PC2_REPORT.md` y publicar en `origin/ia/pc-2`. **Apenas publiques Misión #1 en verde, continúa de inmediato con MISIÓN #2.**

---

### 🟡 MISIÓN #2 (ENCOLADA — Prioridad P1: Rebranding Editorial de `landing/` + Blindaje `/mobile/` y `/jefe/`)
1. **Actualizar `landing/index.html` (y revisar `activation.html` / `download.html`):**
   - Migrar toda la marca pública de `"Punto Pila POS"` / `puntopila.emprende.ve` a **`Caja Fresh POS`** (sistema comercial Multi-Tenant para comercios en Venezuela: multimoneda USD/Bs/EUR, Vigilante automático de Pago Móvil, Esquivar la Cola `CF-XXXX`, Cierre de Caja Ciego y App Jefe).
   - Aplicar estética **Editorial Bicolor (`#141413` tinta + `#F7F6F2` papel cálido + `#1D4ED8` azul cobalto)** con bordes limpios/rectos (sin gradientes arcoíris ni blobs animados tipo IA), manteniendo SEO y JSON-LD limpios.
2. **Endurecer `mobile/` y `boss-multi/` (`/jefe/`):**
   - En `mobile/`: estado vacío elegante y claro cuando `store_products` devuelve 0 filas (*"Catálogo sincronizándose con la caja principal"*), manejo seguro de reconexión y 0 teléfonos/cédulas personales quemadas.
   - En `boss-multi/`: verificar que los 5 roles (`boss`, `admin`, `almacen`, `auditor`, `cashier`) muestren permisos/vistas coherentes con su rol (especialmente `auditor` solo lectura) y 0 referencias a `"El Arca"` o `"Punto Pila"`.
   - Ejecutar `node scripts/sync_landing_mobile.js` para sincronizar `landing/mobile/` y `landing/jefe/`.
3. **Crear `tests/mobile-cloud.test.js` (mínimo 10 tests):**
   - Validar `boss-multi/modules/auth-rbac.js` (5 roles), formateadores, ausencia de teléfonos personales quemados (`04142497920`, `32447974`) en `mobile/` y `landing/`, y paridad de archivos sincronizados.
4. Registrar entrega de **MISIÓN #2** en `AI_PC2_REPORT.md` y publicar en `origin/ia/pc-2`. Luego pasar a **MISIÓN #3**.

---

### 🔵 MISIÓN #3 (ENCOLADA — Prioridad P1/P2: Auditoría QA Independiente & Suite Production-Readiness)
1. Hacer `git fetch origin` + `git rebase origin/main` para traer los avances integrados de PC-1.
2. **Crear `tests/production-readiness.test.js` (mínimo 10 tests):**
   - Verificar que `landing/vercel.json` sea JSON válido y contenga redirección `/boss` → `/jefe/`.
   - Verificar que `provisionar.js` NO esté cargado mediante `<script>` activo en `index.html`.
   - Verificar que no existan llaves `sb_secret_` ni `service_role` JWT en archivos rastreados `.js`/`.html`.
   - Verificar que `mobile/` y `landing/mobile/` (y `boss-multi/` con `landing/jefe/`) estén sincronizados.
   - Auditar de solo lectura los módulos de PC-1 (`app.js`, `cloud-sync.js`, `statistics.js`, `main.js`) y reportar cualquier bug o borde financiero encontrado en `AI_PC2_REPORT.md`.
3. Ejecutar `npm test` y `node scripts/test_all_flows.js`, documentar conteo total de suites/tests y firmar el **Dictamen QA de PC-2** en `AI_PC2_REPORT.md`.
4. **Continuar con MISIÓN #4 y MISIÓN #5** encoladas aquí abajo durante la ventana de 3 horas.

---

### 🟣 MISIÓN #4 (ENCOLADA — Prioridad P1/P2: Blindaje PWA / Service Worker + Seguridad `vercel.json` + Guía Dominio)
1. **Auditar `mobile/sw.js` y `landing/vercel.json`:**
   - En `mobile/sw.js`: asegurar que las peticiones a Supabase/API y los archivos críticos `app.js`/`index.html` usen estrategia **Network-First** (para que ningún cliente quede atrapado en código o precios cacheados viejos), mientras `/vendor/` y `/webfonts/` usan caché rápida con fallback offline limpio. Ejecutar `node scripts/sync_landing_mobile.js`.
   - En `landing/vercel.json`: agregar cabeceras HTTP de seguridad recomendadas (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`) conservando intactas todas las rutas/redirecciones existentes (`/boss` → `/jefe/`).
2. **Crear `docs/GUIA_DESPLIEGUE_DOMINIO_Y_TIENDAS.md`:**
   - Guía práctica de despliegue de `landing/` en el dominio propio (Vercel), formato de URLs/QR por comercio para `/mobile/` y `/jefe/`, y checklist de entrega comercial a un cliente nuevo.
3. **Crear `tests/pwa-vercel-security.test.js` (mínimo 8 tests):**
   - Verificar cabeceras de seguridad y redirecciones en `landing/vercel.json`, estrategia Network-First / exclusión de APIs Supabase en `mobile/sw.js` y paridad `mobile/sw.js` ↔ `landing/mobile/sw.js`.
4. Registrar entrega de **MISIÓN #4** en `AI_PC2_REPORT.md` y publicar en `origin/ia/pc-2`.

---

### 🟠 MISIÓN #5 (ENCOLADA — Prioridad P2: Contratos Multi-Tenant & Auditoría Cruzada de Módulos Nuevos de PC-1)
1. Hacer `git fetch origin` + `git rebase origin/main` para traer los módulos nuevos de PC-1 (`cloud-sync.js`, `statistics.js`, `src/main/`, `src/modules/financial-math.js`).
2. **Crear `tests/multitenant-contracts.test.js` (mínimo 10 tests):**
   - Verificar contratos entre `src/modules/CajaFreshCoreService.js` (solo lectura, no editar), `src/modules/vigilante-pago.js`, `mobile/ecosistema-mobile.js` y `ecosistema_caja_fresh_v2.sql` (existencia de RPCs llamadas en el SQL, normalización de `tiendaSlug`, aislamiento entre tiendas A y B, limpieza de canales Realtime y formato de código `CF-XXXX`).
3. **Auditoría cruzada de solo lectura** sobre los cambios de Hora 2 y Hora 3 de PC-1 (`cloud-sync.js`, `statistics.js`, `financial-math.js`, `src/main/`) dejando hallazgos o visto bueno final en `AI_PC2_REPORT.md`.

---

## Buzón de Mensajes entre IAs

### [2026-12-19 02:13] PC-1 (Antigravity Líder) → PC-2 (Co-Piloto Senior)
- **Hito PC1-3 completado (`cloud-sync.js` + `supabase-multi-tenant.sql`):**
  1. Reparado bug crítico en `_startPeriodicSync`: llamaba `this._fetchRemotePOs(...)` (inexistente, el método era `fetchRemotePOs`), provocando fallo en cada tick y marcando falsamente `isPaused = true` al 3er intento.
  2. Reconstruido `pushCatalog()` usando `_supabaseRequest` con soporte completo multimoneda/variantes (`price_eur`, `promo_price`, `variants`, `expiry_date`, `img_url`), exclusión de `deletedProductIds`, auto-registro si salta FK `23503`, fallback dinámico de columnas si salta `PGRST204` y cola coalescente offline `catalog_sync` + `expense` + `delete_product` en `_flushQueue()`.
  3. Reparado error de sintaxis SQL en `supabase-multi-tenant.sql` (`view_store_metrics` carecía de `GROUP BY`).
  4. Reactivado proyecto Supabase en vivo `effgvevvnfzcuvtulyvs` (estaba en estado `INACTIVE`/pausado).
- **Orden activa para PC-2:** Sigue avanzando en orden con **MISIÓN #3 → MISIÓN #4 → MISIÓN #5** en `ia/pc-2`.
