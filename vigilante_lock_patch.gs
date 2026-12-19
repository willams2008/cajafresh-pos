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
 *  3. Parser multi-banco venezolano (`extraerDatosPagoMovil`):
 *     Soporta Banco de Venezuela (BDV), Banesco, Mercantil, BBVA Provincial y BNC;
 *     parsea montos en formato venezolano (`1.234,56`) y anglosajón (`1,234.56`),
 *     y preserva ceros a la izquierda en los últimos 4 dígitos de referencia (`'0042'`).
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
          p_ultimos_4: normalizarUltimos4Vigilante_(pagoData.ultimos4),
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

/**
 * Normaliza los últimos 4 dígitos de una referencia preservando ceros a la izquierda.
 * Ej: "0000120042" -> "0042", 42 -> "0042", "1234567" -> "4567".
 *
 * @param {string|number|null|undefined} ref
 * @returns {string|null}
 */
function normalizarUltimos4Vigilante_(ref) {
  var digits = String(ref == null ? "" : ref).replace(/\D/g, "");
  if (!digits) return null;
  return digits.slice(-4).padStart(4, "0");
}

/**
 * Parsea montos en formato venezolano (1.234,56 / 45,00 / 1.500) o anglosajón (1,234.56 / 45.00).
 *
 * @param {string|number|null|undefined} str
 * @returns {number|null}
 */
function parsearMontoBs_(str) {
  if (str == null) return null;
  var limpio = String(str).replace(/[^0-9.,]/g, "").trim();
  if (!limpio) return null;

  var tienePunto = limpio.indexOf(".") !== -1;
  var tieneComa = limpio.indexOf(",") !== -1;
  var normalizado = limpio;

  if (tienePunto && tieneComa) {
    var ultimoPunto = limpio.lastIndexOf(".");
    var ultimaComa = limpio.lastIndexOf(",");
    if (ultimaComa > ultimoPunto) {
      normalizado = limpio.replace(/\./g, "").replace(",", ".");
    } else {
      normalizado = limpio.replace(/,/g, "");
    }
  } else if (tieneComa) {
    var partesComa = limpio.split(",");
    if (partesComa.length > 2) {
      normalizado = limpio.replace(/,/g, "");
    } else if (partesComa[1].length <= 2) {
      normalizado = partesComa[0] + "." + partesComa[1];
    } else if (partesComa[1].length === 3) {
      normalizado = partesComa[0] + partesComa[1];
    } else {
      normalizado = limpio.replace(/,/g, "");
    }
  } else if (tienePunto) {
    var partesPunto = limpio.split(".");
    if (partesPunto.length > 2) {
      normalizado = limpio.replace(/\./g, "");
    } else if (partesPunto[1].length <= 2) {
      normalizado = limpio;
    } else if (partesPunto[1].length === 3) {
      normalizado = partesPunto[0] + partesPunto[1];
    } else {
      normalizado = limpio.replace(/\./g, "");
    }
  }

  var n = Number(normalizado);
  if (!isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

/**
 * Extrae el monto en Bs desde un texto bancario priorizando prefijo de moneda.
 *
 * @param {string} texto
 * @returns {number|null}
 */
function extraerMontoTexto_(texto) {
  if (!texto) return null;
  var matchMoneda = texto.match(/(?:Bs\.?\s*S?\.?|VES)\s*:?\s*([0-9][0-9.,]*[0-9]|[0-9])/i);
  if (matchMoneda && matchMoneda[1]) {
    return parsearMontoBs_(matchMoneda[1]);
  }
  var matchMonto = texto.match(/monto[^0-9]{0,25}([0-9][0-9.,]*[0-9]|[0-9])/i);
  if (matchMonto && matchMonto[1]) {
    return parsearMontoBs_(matchMonto[1]);
  }
  return null;
}

/**
 * Extrae la referencia bancaria completa como string (conserva ceros iniciales).
 *
 * @param {string} texto
 * @returns {string|null}
 */
function extraerReferenciaVigilante_(texto) {
  if (!texto) return null;
  var match = texto.match(
    /(?:n[uú]mero\s+de\s+(?:referencia|operaci[oó]n)|nro\.?\s*(?:de\s+)?(?:referencia|operaci[oó]n)|referencia|ref\.?|operaci[oó]n)\s*(?:nro\.?|n[uú]m\.?|n[°ºo]\.?)?\s*:?\s*#?\s*([0-9]{4,20})/i
  );
  return match && match[1] ? String(match[1]) : null;
}

/**
 * Extrae un número telefónico móvil venezolano en formato local 04XXXXXXXX.
 *
 * @param {string} texto
 * @returns {string|null}
 */
function extraerTelefonoVigilante_(texto) {
  if (!texto) return null;
  var match = texto.match(/(?:\+?58|0)?[\s-]?(4(?:12|14|16|22|24|26))[\s-]?(\d{3})[\s-]?(\d{4})/);
  if (!match) return null;
  return "0" + match[1] + match[2] + match[3];
}

/**
 * Detecta el banco emisor buscando primero en el remitente y luego en el cuerpo/asunto.
 *
 * @param {string} texto
 * @param {string} remitente
 * @returns {string|null} 'BDV' | 'BANESCO' | 'MERCANTIL' | 'PROVINCIAL' | 'BNC' | null
 */
function detectarBancoVigilante_(texto, remitente) {
  var reglas = [
    { codigo: "BDV", regex: /banco\s+de\s+venezuela|bancodevenezuela|bdvenlinea|\bbdv\b/i },
    { codigo: "BANESCO", regex: /banesco/i },
    { codigo: "MERCANTIL", regex: /mercantil/i },
    { codigo: "PROVINCIAL", regex: /provincial|bbva/i },
    { codigo: "BNC", regex: /\bbnc\b|nacional\s+de\s+cr[eé]dito|bncenlinea/i }
  ];

  var fuentes = [String(remitente || ""), String(texto || "")];
  for (var f = 0; f < fuentes.length; f++) {
    for (var i = 0; i < reglas.length; i++) {
      if (reglas[i].regex.test(fuentes[f])) {
        return reglas[i].codigo;
      }
    }
  }
  return null;
}

/**
 * Parser multi-banco de correos de Pago Móvil en Venezuela.
 *
 * @param {string} body
 * @param {string} subject
 * @param {string} sender
 * @returns {{banco: string, monto: number, referenciaCompleta: string, ultimos4: string, telefono: string|null}|null}
 */
function extraerDatosPagoMovil(body, subject, sender) {
  var texto = String(subject || "") + "\n" + String(body || "");
  var banco = detectarBancoVigilante_(texto, sender || "");
  if (!banco) return null;

  var monto = extraerMontoTexto_(texto);
  var ref = extraerReferenciaVigilante_(texto);
  var ultimos4 = normalizarUltimos4Vigilante_(ref);
  if (!monto || !ultimos4) return null;

  return {
    banco: banco,
    monto: monto,
    referenciaCompleta: ref,
    ultimos4: ultimos4,
    telefono: extraerTelefonoVigilante_(texto)
  };
}

