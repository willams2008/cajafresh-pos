# Guía de Activación del Vigilante de Pago Móvil (5 Minutos)

Esta guía te permite conectar tu correo bancario en Venezuela al **Vigilante de Pago Móvil** de **Caja Fresh POS** usando Gmail + Google Apps Script + Supabase, para conciliar automáticamente pagos de **Banco de Venezuela (BDV), Banesco, Mercantil, BBVA Provincial y BNC**.

> **Seguridad:** Nunca pegues tu `VIGILANTE_SECRET_KEY` ni llaves privadas en GitHub, capturas o documentos públicos. Usa siempre los marcadores `<TU_...>` indicados abajo dentro de tu proyecto de Google Apps Script.

---

## 1. Requisitos previos

- Una cuenta Gmail exclusiva para el Vigilante (ejemplo: `vigilante.mipos@gmail.com`).
- El correo Gmail donde recibes las notificaciones de Pago Móvil de tus bancos.
- El `store_slug` (identificador único en minúsculas) de tu tienda registrado en la tabla `tiendas` de Supabase (ejemplo: `mi_tienda`).
- Acceso a la URL de tu proyecto Supabase y a tu clave `VIGILANTE_SECRET_KEY`.

---

## 2. Preparar el alias `+store_slug`

El Vigilante identifica automáticamente a qué tienda pertenece cada pago gracias al alias `+` de Gmail:

```text
<usuario_vigilante>+<store_slug>@gmail.com
```

**Ejemplo:**
- Correo base del Vigilante: `vigilante.mipos@gmail.com`
- Tienda `mi_tienda`: `vigilante.mipos+mi_tienda@gmail.com`
- Tienda `sucursal_centro`: `vigilante.mipos+sucursal_centro@gmail.com`

No necesitas crear cuentas nuevas: Gmail entrega automáticamente todos los alias `+slug` en la misma bandeja y `extraerTiendaSlug()` lee incluso cabeceras RFC 5322 plegadas en reenvíos automáticos.

---

## 3. Configurar reenvío automático y filtros en el Gmail del dueño

1. En el **Gmail bancario del dueño**, ve a **Configuración → Ver todos los ajustes → Reenvío y correo POP/IMAP**.
2. Haz clic en **Añadir una dirección de reenvío** y escribe tu alias con `+store_slug`:
   ```text
   vigilante.mipos+<store_slug>@gmail.com
   ```
3. Gmail enviará un correo de confirmación al Vigilante. Si tienes activa la función `gestionarConfirmacionReenvioGmail` en el proyecto Apps Script, se aprueba automáticamente; de lo contrario, abre el correo en la cuenta del Vigilante y pulsa el enlace de confirmación.
4. En **Filtros y direcciones bloqueadas → Crear un nuevo filtro**, coloca en **De**:
   ```text
   bancodevenezuela.com OR banesco.com OR mercantilbanco.com OR provincial.com OR bnc.com.ve
   ```
5. Pulsa **Crear filtro**, marca **Reenviar a:** y elige `vigilante.mipos+<store_slug>@gmail.com`. Guarda el filtro.

> **Tip:** Evita reenviar correos personales o newsletters para no gastar cuota diaria de Gmail Apps Script.

---

## 4. Configurar Google Apps Script

1. Entra a [script.google.com](https://script.google.com) con la cuenta Gmail del Vigilante y abre (o crea) el proyecto del Vigilante.
2. Copia el contenido completo de **`vigilante_lock_patch.gs`** en un archivo del proyecto (por ejemplo, `VigilanteLockPatch.gs`).
3. En **Configuración del proyecto → Propiedades del script** (o en tu objeto `CONFIG` principal del proyecto), define:

| Propiedad / Constante | Valor de ejemplo | Descripción |
| :--- | :--- | :--- |
| `BASE_GMAIL_USER` | `vigilante.mipos` | Usuario sin `@gmail.com` de la cuenta Vigilante |
| `LABEL_PROCESADO` | `PROCESADO_POS` | Etiqueta aplicada a correos conciliados |
| `LABEL_NO_TENANT` | `VIGILANTE_SIN_TIENDA` | Etiqueta aplicada si no se encontró alias `+slug` |
| `MAX_THREADS_PER_RUN` | `15` | Hilos máximos procesados por ejecución |
| `SUPABASE_URL` | `https://<TU_PROYECTO>.supabase.co` | URL del proyecto Supabase |
| `VIGILANTE_SECRET_KEY` | `<TU_SECRET_VIGILANTE>` | Clave secreta que valida la RPC `procesar_pago_movil` |

4. Asegúrate de que tu archivo principal conserve `getOrCreateLabel(nombre)` y `llamarSupabaseRPC(nombreRpc, payload)`. El parche `vigilante_lock_patch.gs` ya incluye:
   - `procesarBandejaEntrada()` con `LockService.getScriptLock()` (evita doble procesamiento entre cron y `doGet`).
   - `extraerTiendaSlug(message)` con fallback a `getRawContent()` desplegado.
   - `extraerDatosPagoMovil(body, subject, sender)` multi-banco (BDV, Banesco, Mercantil, BBVA Provincial, BNC) preservando ceros a la izquierda en `ultimos4`.

---

## 5. Activar el activador (Trigger) de 1 minuto

1. En Google Apps Script, ve al icono de **Activadores** (reloj a la izquierda).
2. Pulsa **Añadir activador** con esta configuración:
   - Función que se ejecutará: `procesarBandejaEntrada`
   - Fuente del evento: **Basado en el tiempo**
   - Tipo de activador: **Temporizador por minutos**
   - Intervalo: **Cada minuto**
3. Guarda y concede los permisos de Gmail y red cuando Google lo solicite.

---

## 6. Prueba real de Bs 1 contra Supabase

1. Abre **Caja Fresh POS** con tu tienda configurada (`storeId` = `<store_slug>`).
2. Inicia un cobro por **Pago Móvil** de **Bs 1,00** (esto crea la orden `ESPERANDO_PAGO` en `ordenes_pos`).
3. Realiza un Pago Móvil real de **Bs 1,00** desde cualquiera de los 5 bancos hacia tu cuenta receptora.
4. Espera hasta 60 segundos (o pulsa **Verificar ahora** en el panel del Vigilante).
5. Verifica en Supabase:
   - Tabla **`pagos_recibidos`**: debe aparecer la fila con `banco`, `monto_bs = 1`, `ultimos_4` (4 dígitos con ceros si aplica, ej. `0042`) y tu `tienda_id`.
   - Tabla **`ordenes_pos`**: la orden de Bs 1,00 debe pasar a estado **`APROBADO`**.
6. En el POS, la venta debe mostrar el aviso de pago aprobado y emitir sonido de éxito.

---

## 7. Solución de problemas

| Síntoma | Causa probable | Qué revisar / solución |
| :--- | :--- | :--- |
| El correo recibe la etiqueta **`VIGILANTE_SIN_TIENDA`** | El reenvío llegó sin alias `+store_slug` en cabeceras ni en `Received: for <...>`. | Verifica que el filtro reenvíe exactamente a `vigilante.mipos+<store_slug>@gmail.com` y que `BASE_GMAIL_USER` coincida con tu usuario sin `@gmail.com`. |
| Log dice **`Correo no bancario o incompleto`** | No se detectó banco soportado, falta monto en Bs o falta referencia de al menos 4 dígitos. | Revisa el asunto y cuerpo plano (`getPlainBody()`) del banco; verifica que el remitente o el texto incluyan el nombre del banco y el número de referencia. |
| Log dice **`[LOCK] Escaneo en curso`** (`skippedByLock: true`) | Coincidió el trigger de 1 minuto con un clic manual en *Verificar ahora*. | Es comportamiento normal: el candado evita doble conciliación y la siguiente corrida procesará cualquier correo pendiente. |
| La referencia empieza por cero y no hace match (ej. `0000120042`) | El cajero o una versión antigua recortó los ceros y envió `42` en vez de `'0042'`. | Confirma que tanto Apps Script como `src/modules/vigilante-pago.js` usen la versión actual con `normalizarUltimos4` (`padStart(4, '0')`). |
| La orden no aparece aprobada en el POS aunque sí llegó el correo | `storeId` local distinto del `slug` en `tiendas`, o `VIGILANTE_SECRET_KEY` incorrecta en Apps Script. | Revisa la pestaña **Ejecuciones** en Apps Script para ver la respuesta JSON de `procesar_pago_movil` y confirma que `tiendas.slug` esté activo (`activo = true`). |
