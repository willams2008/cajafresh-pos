# Guía de Despliegue en Dominio Propio y Alta de Tiendas (Caja Fresh POS)

Esta guía cubre el despliegue de la carpeta pública `landing/` en **Vercel** con dominio propio, la generación de URLs y códigos QR por comercio para **`/mobile/`** (Catálogo Cliente + *Esquivar la Cola*) y **`/jefe/`** (App Jefe con 5 roles), y el checklist comercial de entrega a un cliente nuevo.

> **Regla de sincronización:** Antes de cada despliegue, ejecuta siempre:
> ```powershell
> node scripts/sync_landing_mobile.js
> ```
> Esto garantiza que `landing/mobile/`, `landing/jefe/`, `landing/shared/`, `landing/vendor/` y `landing/webfonts/` coincidan exactamente con las fuentes oficiales del repositorio.

---

## 1. Despliegue de `landing/` en Vercel

### Opción recomendada (Git conectado a Vercel)
1. En [vercel.com](https://vercel.com), crea un proyecto importando el repositorio `cajafresh-pos`.
2. Configura **Root Directory** en:
   ```text
   landing
   ```
3. **Framework Preset:** `Other` (sitio estático sin build step).
4. **Output Directory:** dejar vacío (sirve la raíz de `landing/`).
5. Pulsa **Deploy**. Vercel aplicará automáticamente `landing/vercel.json`:
   - `cleanUrls: true` (`/descargar`, `/conectar`).
   - Redirecciones permanentes `/boss` y `/boss/*` → `/jefe/`.
   - Cabeceras de seguridad HTTP (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`) y `Cache-Control: no-cache` en los Service Workers (`sw.js`).

### Conectar el dominio propio
1. En Vercel → **Settings → Domains**, agrega tu dominio raíz (ej. `<tu-dominio.com>`) y opcionalmente el wildcard `*.<tu-dominio.com>` si deseas subdominios por tienda.
2. En tu proveedor DNS crea:
   - Registro `A` para `@` → IP indicada por Vercel (`76.76.21.21` o la asignada en pantalla).
   - Registro `CNAME` para `www` (y `*` si usas subdominios) → `cname.vercel-dns.com`.
3. Espera emisión automática del certificado TLS/HTTPS y confirma en navegador:
   - `https://<tu-dominio>/` carga la landing editorial de **Caja Fresh POS**.
   - `https://<tu-dominio>/boss` redirige `308/301` hacia `/jefe/`.
   - `https://<tu-dominio>/mobile/` abre el catálogo móvil Cloud-First.

---

## 2. Formato de URLs y Códigos QR por Comercio

Cada comercio tiene un `store_slug` único en minúsculas (sin espacios, ej. `bodega_central` o `store_mviwwhbe`), el mismo configurado en Supabase (`stores.id` / `tiendas.slug`) y en el POS de escritorio.

### Catálogo Cliente (`/mobile/` — Esquivar la Cola `CF-XXXX`)
- **URL directa (universal, recomendada para QR impreso en mostrador y WhatsApp):**
  ```text
  https://<tu-dominio>/mobile/?store=<store_slug>
  ```
- **URL por subdominio (si habilitaste wildcard DNS `*.<tu-dominio>`):**
  ```text
  https://<store_slug>.<tu-dominio>/mobile/
  ```
- Al abrir la URL, `mobile/app.js` guarda `<store_slug>` en `localStorage` (`cf_tienda_id`) y carga tasa, marca y catálogo directo desde Supabase (`stores`, `store_snapshots`, `store_products`).
- El Service Worker (`mobile/sw.js`) aplica **Network-Only** a Supabase/APIs y **Network-First** a `app.js`/`index.html`, evitando precios o código desactualizados.

### App Jefe (`/jefe/` — Supervisión y 5 Roles RBAC)
- **URL de acceso:**
  ```text
  https://<tu-dominio>/jefe/
  ```
- Los 5 roles operativos (`boss`, `admin`, `almacen`, `auditor` solo lectura, `cashier`) se autentican con su PIN configurado sin exponer permisos mutantes a roles de consulta.

---

## 3. Verificación técnica post-despliegue (2 minutos)

1. Abre DevTools → **Network** en `https://<tu-dominio>/` y verifica en la respuesta principal:
   - `x-content-type-options: nosniff`
   - `x-frame-options: SAMEORIGIN`
   - `referrer-policy: strict-origin-when-cross-origin`
2. Abre `https://<tu-dominio>/mobile/?store=<store_slug>` y confirma:
   - En **Application → Service Workers**, está activo `caja-fresh-mobile-v3` (ninguna caché antigua `punto-pila-*`).
   - Al poner DevTools en modo **Offline**, la interfaz sigue cargando con el catálogo guardado y el aviso de reconexión; al volver a **Online**, recarga automáticamente desde Supabase.
3. Confirma en la consola de navegador que `/vendor/fontawesome.min.css`, `/vendor/tailwindcss.js` y `/shared/CajaFreshCoreService.js` responden `200 OK`.

---

## 4. Checklist de Entrega Comercial a un Cliente Nuevo

- [ ] **Alta Multi-Tenant:** crear `tenant_id` y `store_slug` únicos del cliente en Supabase (`stores` y `tiendas`) con `activo = true`.
- [ ] **Instalador POS Escritorio:** instalar **Caja Fresh POS** en la PC principal, activar licencia y confirmar conexión a Supabase (primer snapshot + catálogo sincronizado).
- [ ] **Seguridad de PINs:** crear al menos un usuario real `boss`/`admin` con PIN propio de 4–6 dígitos y activar `productionMode` / desactivar PINs de prueba `2008+` / `2008-`.
- [ ] **Vigilante Pago Móvil:** configurar filtro Gmail hacia `<usuario_vigilante>+<store_slug>@gmail.com` siguiendo `docs/GUIA_ACTIVACION_VIGILANTE_5MIN.md` y realizar prueba real de **Bs 1,00**.
- [ ] **QR Cliente y App Jefe:** generar el QR impreso apuntando a `https://<tu-dominio>/mobile/?store=<store_slug>` y entregar el acceso a `https://<tu-dominio>/jefe/` con el PIN del dueño/auditor.
- [ ] **Prueba de Cierre Z:** ejecutar una venta de prueba (efectivo + Pago Móvil), verificar anulación si aplica y validar un Corte Z ciego antes de entregar a producción.
