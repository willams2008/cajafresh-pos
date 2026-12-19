/**
 * ============================================================================
 * PARCHE DE BLINDAJE DEL VIGILANTE — CONCURRENCIA Y HEADERS CRUDOS
 * Archivo: vigilante_lock_patch.gs
 * Proyecto: Ecosistema Hiperlocal "Caja Fresh POS" v2.0 (Google Apps Script)
 *
 * Qué resuelve este parche:
 *  1. `LockService.getScriptLock()` en `procesarBandejaEntrada()`:
 *     Impide condiciones de carrera cuando el trigger automático de 1 minuto
 *     coincide con un clic en "Verificar ahora" (`doGet`) desde el POS o la App Cliente,
 *     evitando doble procesamiento de hilos no leídos.
 *  2. Fallback profundo a `message.getRawContent()` en `extraerTiendaSlug(message)`:
 *     Reconstruye cabeceras plegadas (RFC 5322 header folding) y extrae el `+slug`
 *     incluso cuando Gmail/Workspace reescribe `To` y `Delivered-To` en reenvíos automáticos.
 * ============================================================================
 */

/**
 * Procesa la bandeja de entrada de Gmail de forma mutuamente excluyente (Mutex distribuido
 * a nivel de proyecto Apps Script) y concilia contra el tramo `monto_bs` de `ordenes_pos`
 * (incluyendo órdenes con Pagos Mixtos y pedidos "Esquivar la cola" de la App Cliente).
 */
function procesarBandejaEntrada() {
  const lock = LockService.getScriptLock();

  // Espera hasta 5000 ms para adquirir el candado; si otra instancia sigue escaneando, aborta limpiamente
  if (!lock.tryLock(5000)) {
    Logger.log("[VIGILANTE][LOCK] Escaneo en curso por otra ejecución (Cron/doGet). Se omite esta corrida.");
    return {
      success: true,
      skippedByLock: true,
      message: "Otro escaneo ya está procesando la bandeja de entrada"
    };
  }

  let procesados = 0;
  let conciliados = 0;

  try {
    const labelProcesado = getOrCreateLabel(CONFIG.LABEL_PROCESADO);
    const labelSinTienda = getOrCreateLabel(CONFIG.LABEL_NO_TENANT);

    const query = `is:unread -label:${CONFIG.LABEL_PROCESADO}`;
    const threads = GmailApp.search(query, 0, CONFIG.MAX_THREADS_PER_RUN || 15);

    Logger.log(`[VIGILANTE] Hilos pendientes por inspeccionar: ${threads.length}`);

    for (const thread of threads) {
      const messages = thread.getMessages();

      for (const message of messages) {
        if (!message.isUnread()) continue;

        const subject = message.getSubject() || "";
        const body = message.getPlainBody() || "";
        const sender = message.getFrom() || "";
        const date = message.getDate() || new Date();

        // A. Auto-aprobación de confirmación de reenvío de Gmail (Onboarding de tiendas)
        if (
          sender.toLowerCase().includes("forwarding-noreply@google.com") ||
          subject.toLowerCase().includes("confirmación de reenvío") ||
          subject.toLowerCase().includes("forwarding confirmation")
        ) {
          if (typeof gestionarConfirmacionReenvioGmail === "function") {
            gestionarConfirmacionReenvioGmail(message, body);
          } else {
            message.markRead();
          }
          continue;
        }

        // B. Resolver `tienda_slug` desde cabeceras estándar o fallback `getRawContent()`
        const tiendaSlug = extraerTiendaSlug(message);
        if (!tiendaSlug) {
          Logger.log(`[VIGILANTE][SIN_TIENDA] Asunto: "${subject}" | De: ${sender}`);
          thread.addLabel(labelSinTienda);
          message.markRead();
          continue;
        }

        // C. Extraer monto en Bs, banco y últimos 4 dígitos de la referencia bancaria
        const pagoData = extraerDatosPagoMovil(body, subject, sender);
        if (!pagoData || !pagoData.monto || !pagoData.ultimos4) {
          Logger.log(`[VIGILANTE][SKIP_FORMATO] Correo no bancario o incompleto en tienda "${tiendaSlug}"`);
          message.markRead();
          continue;
        }

        // D. Invocar RPC `procesar_pago_movil` en Supabase (dispara Trigger de inventario y código de retiro)
        const payloadRPC = {
          p_secret_key: CONFIG.VIGILANTE_SECRET_KEY,
          p_tienda_slug: tiendaSlug,
          p_banco: pagoData.banco,
          p_monto_bs: pagoData.monto,
          p_referencia_completa: pagoData.referenciaCompleta || null,
          p_ultimos_4: String(pagoData.ultimos4).trim(),
          p_telefono_origen: pagoData.telefono || null,
          p_fecha_correo: date.toISOString(),
          p_raw_payload: {
            message_id: message.getId(),
            asunto: subject,
            remitente: sender,
            fecha_correo: date.toISOString()
          }
        };

        const resultado = llamarSupabaseRPC("procesar_pago_movil", payloadRPC);
        procesados++;

        Logger.log(
          `[VIGILANTE][RPC] Tienda: ${tiendaSlug} | Monto Bs: ${pagoData.monto} | Ref4: ${pagoData.ultimos4} | Respuesta: ${JSON.stringify(resultado)}`
        );

        if (resultado && resultado.success) {
          if (resultado.status === "CONCILIADO_AUTOMATICO") {
            conciliados++;
          }
          thread.addLabel(labelProcesado);
          message.markRead();
        }
      }
    }

    return {
      success: true,
      skippedByLock: false,
      procesados: procesados,
      conciliados: conciliados
    };
  } catch (err) {
    Logger.log(`[VIGILANTE][ERROR_CRITICO] ${err && err.stack ? err.stack : err}`);
    throw err;
  } finally {
    // Liberar SIEMPRE el candado aunque ocurra excepción de red o cuota de Gmail
    lock.releaseLock();
  }
}

/**
 * Extrae el identificador `slug` multi-tenant del alias `+slug` del correo receptor.
 * Revisa primero cabeceras directas de entrega/reenvío y aplica fallback a `message.getRawContent()`
 * desplegando líneas plegadas RFC 5322 (`\r\n ` / `\r\n\t`) para no perder alias en reenvíos anidados.
 *
 * @param {GoogleAppsScript.Gmail.GmailMessage} message
 * @returns {string|null} Slug normalizado en minúsculas o `null` si no existe
 */
function extraerTiendaSlug(message) {
  // Soporta tanto el usuario base configurado (ej. vigilante.mipos+slug@gmail.com)
  // como cualquier alias +slug@gmail.com / +slug@googlemail.com / dominio corporativo
  const baseUserEscaped =
    typeof CONFIG !== "undefined" && CONFIG.BASE_GMAIL_USER
      ? CONFIG.BASE_GMAIL_USER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      : null;

  const regexEspecifico = baseUserEscaped
    ? new RegExp(`${baseUserEscaped}\\+([a-zA-Z0-9_\\-]+)@[a-zA-Z0-9.\\-]+`, "i")
    : null;
  const regexGeneralPlus = /\+([a-zA-Z0-9_\-]+)@(?:gmail\.com|googlemail\.com|[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/i;

  const candidatosHeader = [
    safeGetHeader_(message, "Delivered-To"),
    safeGetHeader_(message, "X-Forwarded-To"),
    safeGetHeader_(message, "X-Original-To"),
    safeGetHeader_(message, "Envelope-To"),
    safeGetHeader_(message, "Resent-To"),
    message.getTo ? message.getTo() : "",
    safeGetHeader_(message, "To"),
    message.getCc ? message.getCc() : ""
  ];

  // 1. Búsqueda prioritaria sobre cabeceras parseadas por Gmail
  for (const valorHeader of candidatosHeader) {
    if (!valorHeader) continue;

    if (regexEspecifico) {
      const mEsp = valorHeader.match(regexEspecifico);
      if (mEsp && mEsp[1]) return mEsp[1].toLowerCase().trim();
    }

    const mGen = valorHeader.match(regexGeneralPlus);
    if (mGen && mGen[1]) return mGen[1].toLowerCase().trim();
  }

  // 2. Fallback infalible sobre `message.getRawContent()` (cabeceras RFC 5322 crudas)
  try {
    const rawCompleto = message.getRawContent();
    if (rawCompleto) {
      // Aislar bloque de cabeceras (antes de la primera línea en blanco doble) o primeros 12 KB
      const finHeadersIdx = rawCompleto.search(/\r?\n\r?\n/);
      const bloqueHeadersCrudo =
        finHeadersIdx > 0
          ? rawCompleto.substring(0, Math.min(finHeadersIdx, 12288))
          : rawCompleto.substring(0, 12288);

      // Desplegar cabeceras multilínea plegadas (RFC 5322 unfolding)
      const headersDesplegados = bloqueHeadersCrudo.replace(/\r?\n[ \t]+/g, " ");

      if (regexEspecifico) {
        const rawMatchEsp = headersDesplegados.match(regexEspecifico);
        if (rawMatchEsp && rawMatchEsp[1]) {
          return rawMatchEsp[1].toLowerCase().trim();
        }
      }

      // Buscar también en cláusulas `for <alias+slug@gmail.com>` dentro de cabeceras `Received:`
      const receivedForRegex = /\bfor\s+<?[^>\s+]*\+([a-zA-Z0-9_\-]+)@[a-zA-Z0-9.\-]+>?/i;
      const receivedMatch = headersDesplegados.match(receivedForRegex);
      if (receivedMatch && receivedMatch[1]) {
        return receivedMatch[1].toLowerCase().trim();
      }

      const rawMatchGen = headersDesplegados.match(regexGeneralPlus);
      if (rawMatchGen && rawMatchGen[1]) {
        return rawMatchGen[1].toLowerCase().trim();
      }
    }
  } catch (rawErr) {
    Logger.log(`[VIGILANTE][WARN_RAW_CONTENT] Falló lectura de getRawContent(): ${rawErr}`);
  }

  return null;
}

/**
 * Lectura segura de cabeceras individuales sin lanzar excepción si el header no existe en la API de Gmail.
 * @private
 */
function safeGetHeader_(message, headerName) {
  try {
    return message.getHeader(headerName) || "";
  } catch (e) {
    return "";
  }
}

