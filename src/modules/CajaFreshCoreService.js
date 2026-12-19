/**
 * ============================================================================
 * CAPA DE SERVICIOS CORE UNIVERSAL (NODE / ELECTRON / WEB / PWA)
 * Archivo: src/modules/CajaFreshCoreService.js
 * Proyecto: Ecosistema Hiperlocal "Caja Fresh POS" v2.0
 *
 * Compatible con:
 *  - Node.js / Jest (`require('./CajaFreshCoreService')`)
 *  - Electron POS (`index.html`), App Jefe (`/boss`) y App Cliente (`/mobile`)
 *  - Soporta `@supabase/supabase-js` nativo + cliente REST/RPC ligero de respaldo
 * ============================================================================
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    let supabaseLib = null;
    try {
      supabaseLib = require('@supabase/supabase-js');
    } catch (e) {
      supabaseLib = null;
    }
    const exported = factory(supabaseLib);
    module.exports = exported;
  } else {
    const exported = factory(root.supabase || null);
    root.CajaFreshCoreService = exported.CajaFreshCoreService;
    root.crearClienteLigeroSupabase = exported.crearClienteLigeroSupabase;
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this, function (supabaseLib) {
  'use strict';

  /**
   * Cliente REST/RPC mínimo compatible con la interfaz de `@supabase/supabase-js`
   * para garantizar degradación elegante si el bundle UMD de Supabase aún no cargó.
   */
  function crearClienteLigeroSupabase(supabaseUrl, supabaseKey) {
    const baseUrl = String(supabaseUrl).replace(/\/+$/, '') + '/rest/v1';
    const headers = {
      apikey: supabaseKey,
      Authorization: 'Bearer ' + supabaseKey,
      'Content-Type': 'application/json'
    };

    return {
      async rpc(fnName, params) {
        try {
          const res = await fetch(baseUrl + '/rpc/' + encodeURIComponent(fnName), {
            method: 'POST',
            headers,
            body: JSON.stringify(params || {})
          });
          const txt = await res.text();
          const parsed = txt ? JSON.parse(txt) : null;
          if (!res.ok) {
            return { data: null, error: { message: (parsed && parsed.message) || txt || ('HTTP ' + res.status), status: res.status } };
          }
          return { data: parsed, error: null };
        } catch (err) {
          return { data: null, error: { message: err.message || String(err) } };
        }
      },
      from(table) {
        const state = {
          table,
          method: 'GET',
          selectCols: '*',
          filters: [],
          orderExpr: null,
          limitVal: null,
          body: null
        };

        const builder = {
          select(cols) {
            state.selectCols = cols || '*';
            return builder;
          },
          eq(col, val) {
            state.filters.push(encodeURIComponent(col) + '=eq.' + encodeURIComponent(val));
            return builder;
          },
          gt(col, val) {
            state.filters.push(encodeURIComponent(col) + '=gt.' + encodeURIComponent(val));
            return builder;
          },
          order(col, opts) {
            const dir = opts && opts.ascending === false ? 'desc' : 'asc';
            state.orderExpr = 'order=' + encodeURIComponent(col) + '.' + dir;
            return builder;
          },
          limit(n) {
            state.limitVal = 'limit=' + Number(n);
            return builder;
          },
          update(payload) {
            state.method = 'PATCH';
            state.body = payload;
            return builder;
          },
          insert(payload) {
            state.method = 'POST';
            state.body = payload;
            return builder;
          },
          then(resolve, reject) {
            const qs = [];
            if (state.method === 'GET') {
              qs.push('select=' + encodeURIComponent(state.selectCols.replace(/\s+/g, '')));
            }
            qs.push(...state.filters);
            if (state.orderExpr) qs.push(state.orderExpr);
            if (state.limitVal) qs.push(state.limitVal);

            const url = baseUrl + '/' + encodeURIComponent(state.table) + (qs.length ? '?' + qs.join('&') : '');
            const reqHeaders = Object.assign({}, headers);
            if (state.method !== 'GET') reqHeaders.Prefer = 'return=representation';

            return fetch(url, {
              method: state.method,
              headers: reqHeaders,
              body: state.body ? JSON.stringify(state.body) : undefined
            })
              .then(async (res) => {
                const txt = await res.text();
                const parsed = txt ? JSON.parse(txt) : null;
                if (!res.ok) {
                  return { data: null, error: { message: (parsed && parsed.message) || txt || ('HTTP ' + res.status), code: parsed && parsed.code } };
                }
                return { data: parsed, error: null };
              })
              .catch((err) => ({ data: null, error: { message: err.message || String(err) } }))
              .then(resolve, reject);
          }
        };

        return builder;
      },
      channel(name) {
        const ch = {
          name,
          on() { return ch; },
          subscribe(cb) { if (typeof cb === 'function') cb('FALLBACK_POLLING'); return ch; }
        };
        return ch;
      },
      removeChannel() {}
    };
  }

  class CajaFreshCoreService {
    /**
     * @param {Object} config
     * @param {string} config.supabaseUrl
     * @param {string} config.supabaseAnonKey
     * @param {string} [config.appsScriptUrl]
     * @param {string} [config.tiendaSlug]
     * @param {Object} [config.supabaseClient] Cliente inyectado opcional (útil para tests unitarios)
     */
    constructor(config) {
      if (!config || (!config.supabaseClient && (!config.supabaseUrl || !config.supabaseAnonKey))) {
        throw new Error('[CajaFreshCoreService] Se requieren supabaseUrl y supabaseAnonKey.');
      }

      this.supabaseUrl = config.supabaseUrl || '';
      this.supabaseAnonKey = config.supabaseAnonKey || '';
      this.appsScriptUrl =
        config.appsScriptUrl ||
        'https://script.google.com/macros/s/AKfycbzD3GmOWdFlrLUzY61rsPayyLmQ46tmNWjUhBBbSw1sFgFBhMRjxsDsDcCHEnIJy-9dog/exec';

      if (config.supabaseClient) {
        this.supabase = config.supabaseClient;
      } else if (supabaseLib && typeof supabaseLib.createClient === 'function') {
        this.supabase = supabaseLib.createClient(this.supabaseUrl, this.supabaseAnonKey, {
          realtime: { params: { eventsPerSecond: 15 } }
        });
      } else {
        this.supabase = crearClienteLigeroSupabase(this.supabaseUrl, this.supabaseAnonKey);
      }

      this.tiendaSlug = config.tiendaSlug || null;
      this.sesionActual = null;
      this.canalesActivos = new Map();
      this.audioContext = null;
    }

    reproducirSonidoConfirmacion() {
      try {
        if (typeof window === 'undefined') return;
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!this.audioContext) this.audioContext = new AudioCtx();

        const ctx = this.audioContext;
        if (ctx.state === 'suspended') ctx.resume();
        const now = ctx.currentTime;

        [
          { freq: 880, type: 'sine', offset: 0, dur: 0.35 },
          { freq: 1318.5, type: 'triangle', offset: 0.09, dur: 0.45 },
          { freq: 1760, type: 'triangle', offset: 0.18, dur: 0.55 }
        ].forEach((n) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = n.type;
          osc.frequency.setValueAtTime(n.freq, now + n.offset);
          gain.gain.setValueAtTime(0.25, now + n.offset);
          gain.gain.exponentialRampToValueAtTime(0.001, now + n.offset + n.dur);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + n.offset);
          osc.stop(now + n.offset + n.dur);
        });
      } catch (e) {
        /* audio opcional */
      }
    }

    redondear2(valor) {
      return Math.round((Number(valor || 0) + Number.EPSILON) * 100) / 100;
    }

    cerrarCanalRealtime(claveCanal) {
      const previo = this.canalesActivos.get(claveCanal);
      if (previo) {
        this.supabase.removeChannel(previo);
        this.canalesActivos.delete(claveCanal);
      }
    }

    cerrarTodosLosCanales() {
      for (const [clave, canal] of this.canalesActivos.entries()) {
        this.supabase.removeChannel(canal);
        this.canalesActivos.delete(clave);
      }
    }

    // ─── 0. Resolución de Tienda y Sucursal Activa ───────────────────────────

    async resolverContextoTienda(slug) {
      const targetSlug = String(slug || this.tiendaSlug || '').toLowerCase().trim();
      if (!targetSlug) return null;

      const { data: tiendas, error: errT } = await this.supabase
        .from('tiendas')
        .select('*')
        .eq('slug', targetSlug)
        .eq('activo', true)
        .limit(1);

      if (errT || !tiendas || !tiendas[0]) return null;
      const tienda = tiendas[0];

      let sucursalPrincipal = null;
      const { data: sucursales, error: errS } = await this.supabase
        .from('sucursales')
        .select('*')
        .eq('tienda_id', tienda.id)
        .eq('activa', true)
        .order('es_principal', { ascending: false })
        .limit(1);

      if (!errS && Array.isArray(sucursales) && sucursales[0]) {
        sucursalPrincipal = sucursales[0];
      }

      return {
        tienda,
        sucursal: sucursalPrincipal,
        v2Desplegado: !errS
      };
    }

    // ─── 1. Login, PIN Admin (`pgcrypto`), Usuarios y Licencias Vitalicias ──

    async login({ tiendaSlug, username, credencial }) {
      const slugEfectivo = tiendaSlug !== undefined ? tiendaSlug : this.tiendaSlug;
      const { data, error } = await this.supabase.rpc('login_usuario_ecosistema', {
        p_tienda_slug: slugEfectivo || '',
        p_username: String(username || '').trim(),
        p_credencial: String(credencial || '')
      });

      if (error) throw new Error('Error de conexión en login: ' + error.message);
      if (!data || !data.success) {
        return {
          success: false,
          error: (data && data.error) || 'CREDENCIALES_INVALIDAS',
          detalle: data
        };
      }

      this.sesionActual = {
        usuario: data.usuario,
        tasaActiva: Number(data.tasa_activa || 1)
      };

      return {
        success: true,
        usuario: data.usuario,
        tasaActiva: this.sesionActual.tasaActiva
      };
    }

    async validarPinAdmin({
      usuarioId,
      pinPlano,
      accion,
      entidad = null,
      entidadId = null,
      sucursalId = null,
      metadata = {}
    }) {
      const { data, error } = await this.supabase.rpc('validar_pin_seguridad_admin', {
        p_usuario_id: usuarioId,
        p_pin_plano: String(pinPlano || '').trim(),
        p_accion: accion,
        p_entidad: entidad,
        p_entidad_id: entidadId,
        p_sucursal_id: sucursalId,
        p_metadata: metadata
      });

      if (error) throw new Error('Fallo validando PIN de seguridad: ' + error.message);
      return data;
    }

    async gestionarUsuarioConPin({
      autorizadorId,
      pinAutorizador,
      tiendaId,
      username,
      nombreCompleto,
      rol,
      passwordPlano = null,
      pinNuevoPlano = null,
      sucursalId = null,
      almacenId = null,
      email = null,
      telefono = null,
      usuarioEditarId = null
    }) {
      const { data, error } = await this.supabase.rpc('gestionar_usuario_con_pin', {
        p_autorizador_id: autorizadorId,
        p_pin_autorizador: String(pinAutorizador || '').trim(),
        p_tienda_id: tiendaId,
        p_username: username,
        p_nombre_completo: nombreCompleto,
        p_rol: rol,
        p_password_plano: passwordPlano,
        p_pin_nuevo_plano: pinNuevoPlano,
        p_sucursal_id: sucursalId,
        p_almacen_id: almacenId,
        p_email: email,
        p_telefono: telefono,
        p_usuario_editar_id: usuarioEditarId
      });

      if (error) throw new Error('Error gestionando usuario: ' + error.message);
      return data;
    }

    async crearTicketSoporte({
      usuarioId,
      tiendaId,
      sucursalId = null,
      asunto,
      descripcion,
      categoria = 'TECNICO',
      prioridad = 'MEDIA'
    }) {
      const { data, error } = await this.supabase.rpc('crear_ticket_soporte_pos', {
        p_usuario_id: usuarioId,
        p_tienda_id: tiendaId,
        p_sucursal_id: sucursalId,
        p_asunto: asunto,
        p_descripcion: descripcion,
        p_categoria: categoria,
        p_prioridad: prioridad
      });

      if (error) throw new Error('No se pudo registrar el ticket de soporte: ' + error.message);
      return data;
    }

    async gestionarLicenciaVitalicia({
      superadminId,
      pinSuperadmin,
      tiendaId,
      licenciaActiva,
      motivo = null
    }) {
      const { data, error } = await this.supabase.rpc('superadmin_gestionar_licencia_vitalicia', {
        p_superadmin_id: superadminId,
        p_pin_superadmin: String(pinSuperadmin || '').trim(),
        p_tienda_id: tiendaId,
        p_licencia_activa: Boolean(licenciaActiva),
        p_motivo: motivo
      });

      if (error) throw new Error('Error gestionando licencia vitalicia: ' + error.message);
      return data;
    }

    // ─── 2. Tasa BCV y Configuración Cambiaria ───────────────────────────────

    async obtenerTasaActiva(tiendaId) {
      const { data, error } = await this.supabase.rpc('obtener_tasa_activa', {
        p_tienda_id: tiendaId
      });
      if (error) throw new Error('Error consultando tasa activa: ' + error.message);
      const tasa = Number(data || 1);
      if (this.sesionActual) this.sesionActual.tasaActiva = tasa;
      return tasa;
    }

    async configurarTasaCambioConPin({
      usuarioId,
      pinPlano,
      tiendaId,
      tasaBcv,
      tasaPersonalizada = null,
      usarPersonalizada = false
    }) {
      const { data, error } = await this.supabase.rpc('configurar_tasa_cambio_tienda', {
        p_usuario_id: usuarioId,
        p_pin_plano: String(pinPlano || '').trim(),
        p_tienda_id: tiendaId,
        p_tasa_bcv: Number(tasaBcv),
        p_tasa_personalizada: tasaPersonalizada !== null ? Number(tasaPersonalizada) : null,
        p_usar_personalizada: Boolean(usarPersonalizada)
      });

      if (error) throw new Error('Error actualizando tasa de cambio: ' + error.message);
      if (data && data.success && this.sesionActual) {
        this.sesionActual.tasaActiva = Number(data.tasa_calculo);
      }
      return data;
    }

    // ─── 3. Orden con Pago Mixto + Reserva Stock 5 Min + Vigilante ───────────

    async crearOrdenConPagoMixto({
      tiendaId,
      sucursalId,
      canal = 'POS_CAJA',
      items,
      pagos,
      usuarioCajeroId = null,
      clienteId = null,
      metodoVuelto = 'NINGUNO',
      vueltoUsd = 0,
      vueltoBs = 0,
      referenciaVuelto = null,
      telefonoVuelto = null,
      direccionDelivery = null,
      notasCliente = null,
      onPagoMovilAprobado = null,
      onCambioEstado = null
    }) {
      const { data, error } = await this.supabase.rpc('crear_orden_pago_mixto', {
        p_tienda_id: tiendaId,
        p_sucursal_id: sucursalId,
        p_canal: canal,
        p_items: items,
        p_pagos: pagos,
        p_usuario_cajero_id: usuarioCajeroId,
        p_cliente_id: clienteId,
        p_metodo_vuelto: metodoVuelto,
        p_vuelto_usd: this.redondear2(vueltoUsd),
        p_vuelto_bs: this.redondear2(vueltoBs),
        p_referencia_vuelto: referenciaVuelto,
        p_telefono_vuelto: telefonoVuelto,
        p_direccion_delivery: direccionDelivery,
        p_notas_cliente: notasCliente
      });

      if (error) throw new Error('Error al procesar la orden mixta: ' + error.message);
      if (!data || !data.success) throw new Error((data && data.error) || 'No se pudo crear la orden.');

      if (data.estado === 'APROBADO') {
        this.reproducirSonidoConfirmacion();
        if (typeof onPagoMovilAprobado === 'function') onPagoMovilAprobado(data);
        return data;
      }

      if (
        data.estado === 'ESPERANDO_PAGO' &&
        Number(data.monto_bs_vigilante) > 0 &&
        (typeof onPagoMovilAprobado === 'function' || typeof onCambioEstado === 'function')
      ) {
        this.monitorearOrdenVigilanteRealtime({
          ordenId: data.orden_id,
          onApproved: onPagoMovilAprobado,
          onStatusChange: onCambioEstado
        });
      }

      return data;
    }

    monitorearOrdenVigilanteRealtime({ ordenId, onApproved, onStatusChange }) {
      const claveCanal = 'orden-vigilante-' + ordenId;
      this.cerrarCanalRealtime(claveCanal);

      const canal = this.supabase
        .channel(claveCanal)
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'ordenes_pos',
            filter: 'id=eq.' + ordenId
          },
          (payload) => {
            const ordenActualizada = payload.new;
            if (typeof onStatusChange === 'function') onStatusChange(ordenActualizada);

            if (ordenActualizada && ordenActualizada.estado === 'APROBADO') {
              this.reproducirSonidoConfirmacion();
              if (typeof onApproved === 'function') {
                onApproved({
                  ordenId: ordenActualizada.id,
                  estado: ordenActualizada.estado,
                  pagoId: ordenActualizada.pago_id,
                  referenciaUltimos4: ordenActualizada.referencia_ultimos_4,
                  codigoRetiro: ordenActualizada.codigo_retiro,
                  estadoEntrega: ordenActualizada.estado_entrega,
                  approvedAt: ordenActualizada.approved_at
                });
              }
              this.cerrarCanalRealtime(claveCanal);
            } else if (ordenActualizada && ordenActualizada.estado === 'CANCELADO') {
              this.cerrarCanalRealtime(claveCanal);
            }
          }
        )
        .subscribe();

      this.canalesActivos.set(claveCanal, canal);
      return () => this.cerrarCanalRealtime(claveCanal);
    }

    async reclamarPagoMovilPorReferencia({ ordenId, ultimos4 }) {
      const digits = String(ultimos4 ?? '').replace(/\D/g, '');
      const normalizedLast4 = digits ? digits.slice(-4).padStart(4, '0') : '';
      const { data, error } = await this.supabase.rpc('reclamar_pago_por_referencia', {
        p_orden_id: ordenId,
        p_ultimos_4: normalizedLast4
      });

      if (error) throw new Error('Error reclamando pago por referencia: ' + error.message);
      if (data && (data.status === 'APROBADO' || data.status === 'YA_APROBADA')) {
        this.reproducirSonidoConfirmacion();
      }
      return data;
    }

    async forzarEscaneoVigilante() {
      if (!this.appsScriptUrl) return { success: false, error: 'URL_APPS_SCRIPT_NO_CONFIGURADA' };
      try {
        await fetch(this.appsScriptUrl, { method: 'GET', mode: 'no-cors' });
        return { success: true, timestamp: new Date().toISOString() };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    async cancelarOrdenPendiente(ordenId) {
      this.cerrarCanalRealtime('orden-vigilante-' + ordenId);
      const { error } = await this.supabase
        .from('ordenes_pos')
        .update({ estado: 'CANCELADO' })
        .eq('id', ordenId)
        .eq('estado', 'ESPERANDO_PAGO');

      if (error) throw new Error('No se pudo cancelar la orden pendiente: ' + error.message);
      return { success: true, ordenId, estado: 'CANCELADO' };
    }

    async liberarReservasExpiradas(sucursalId = null) {
      const { data, error } = await this.supabase.rpc('liberar_reservas_expiradas', {
        p_sucursal_id: sucursalId
      });
      if (error) throw new Error('Error liberando reservas expiradas: ' + error.message);
      return { success: true, reservasLiberadas: Number(data || 0) };
    }

    // ─── 4. Operaciones de Almacén, Productos Polimórficos y Despachadores ──

    async registrarDespachador({
      operadorId,
      tiendaId,
      empresa,
      rif = null,
      contactoNombre = null,
      telefono = null,
      email = null,
      direccion = null,
      marcas = []
    }) {
      const { data, error } = await this.supabase.rpc('registrar_despachador', {
        p_operador_id: operadorId,
        p_tienda_id: tiendaId,
        p_empresa: empresa,
        p_rif: rif,
        p_contacto_nombre: contactoNombre,
        p_telefono: telefono,
        p_email: email,
        p_direccion: direccion,
        p_marcas: Array.isArray(marcas) ? marcas : []
      });

      if (error) throw new Error('Error registrando despachador: ' + error.message);
      return data;
    }

    async listarDespachadores({ operadorId, tiendaId }) {
      const { data, error } = await this.supabase.rpc('listar_despachadores_tienda', {
        p_operador_id: operadorId,
        p_tienda_id: tiendaId
      });
      if (error) throw new Error('Error consultando despachadores: ' + error.message);
      return data;
    }

    async crearProductoPolimorfico({
      operadorId,
      tiendaId,
      nombre,
      costoUsd,
      precioVentaUsd,
      codigoBarras = null,
      marca = null,
      categoria = 'GENERAL',
      tipoProducto = 'ESTANDAR',
      despachadorId = null,
      caracteristicas = {},
      imagenUrl = null,
      disponibleAppCliente = true
    }) {
      const atributosNormalizados = Object.assign(
        {
          color: null,
          forma: null,
          dimensiones: null,
          talla: null,
          peso: null,
          unidades: 1
        },
        caracteristicas || {}
      );

      const { data, error } = await this.supabase.rpc('crear_producto_polimorfico', {
        p_operador_id: operadorId,
        p_tienda_id: tiendaId,
        p_nombre: nombre,
        p_costo_usd: Number(costoUsd),
        p_precio_venta_usd: Number(precioVentaUsd),
        p_codigo_barras: codigoBarras,
        p_marca: marca,
        p_categoria: categoria,
        p_tipo_producto: tipoProducto,
        p_despachador_id: despachadorId,
        p_caracteristicas: atributosNormalizados,
        p_imagen_url: imagenUrl,
        p_disponible_app_cliente: Boolean(disponibleAppCliente)
      });

      if (error) throw new Error('Error creando producto polimórfico: ' + error.message);
      return data;
    }

    async registrarEntradaMercanciaAlmacen({
      usuarioAlmacenId,
      tiendaId,
      almacenId,
      despachadorId,
      productoId,
      cantidad,
      costoUnitarioUsd,
      marcaLote = null,
      numeroFacturaGuia = null,
      observaciones = null
    }) {
      const { data, error } = await this.supabase.rpc('registrar_entrada_mercancia_almacen', {
        p_usuario_almacen_id: usuarioAlmacenId,
        p_tienda_id: tiendaId,
        p_almacen_id: almacenId,
        p_despachador_id: despachadorId,
        p_producto_id: productoId,
        p_cantidad: Number(cantidad),
        p_costo_unitario_usd: Number(costoUnitarioUsd),
        p_marca_lote: marcaLote,
        p_numero_factura_guia: numeroFacturaGuia,
        p_observaciones: observaciones
      });

      if (error) throw new Error('Error registrando entrada en almacén: ' + error.message);
      return data;
    }

    async autorizarSalidaAlmacenASucursal({
      usuarioAlmacenId,
      adminId,
      pinAdmin,
      tiendaId,
      almacenId,
      sucursalDestinoId,
      productoId,
      cantidad,
      observaciones = null
    }) {
      const { data, error } = await this.supabase.rpc('autorizar_salida_almacen_con_pin', {
        p_usuario_almacen_id: usuarioAlmacenId,
        p_admin_id: adminId,
        p_pin_admin: String(pinAdmin || '').trim(),
        p_tienda_id: tiendaId,
        p_almacen_id: almacenId,
        p_sucursal_destino_id: sucursalDestinoId,
        p_producto_id: productoId,
        p_cantidad: Number(cantidad),
        p_observaciones: observaciones
      });

      if (error) throw new Error('Error en salida de almacén a sucursal: ' + error.message);
      return data;
    }

    async editarStockOPrecioConPin({
      adminId,
      pinAdmin,
      tiendaId,
      sucursalId,
      productoId,
      nuevoPrecioUsd = null,
      nuevoCostoUsd = null,
      nuevoStockDisponible = null,
      motivo = 'Ajuste autorizado con PIN de Admin'
    }) {
      const { data, error } = await this.supabase.rpc('editar_stock_precio_con_pin', {
        p_admin_id: adminId,
        p_pin_admin: String(pinAdmin || '').trim(),
        p_tienda_id: tiendaId,
        p_sucursal_id: sucursalId,
        p_producto_id: productoId,
        p_nuevo_precio_usd: nuevoPrecioUsd !== null ? Number(nuevoPrecioUsd) : null,
        p_nuevo_costo_usd: nuevoCostoUsd !== null ? Number(nuevoCostoUsd) : null,
        p_nuevo_stock_disponible: nuevoStockDisponible !== null ? Number(nuevoStockDisponible) : null,
        p_motivo: motivo
      });

      if (error) throw new Error('Error editando stock/precio con PIN: ' + error.message);
      return data;
    }

    // ─── 5. Cierre de Caja Ciego (Cajero) y Alertas Realtime (App Jefe) ──────

    async ejecutarCierreCajaCiego({
      tiendaId,
      sucursalId,
      cajeroId,
      declaradoEfectivoUsd,
      declaradoEfectivoBs,
      declaradoPuntoBs,
      fondoAperturaUsd = 0,
      fondoAperturaBs = 0,
      turnoInicio = null,
      observacionesCajero = null
    }) {
      const { data, error } = await this.supabase.rpc('ejecutar_cierre_caja_ciego', {
        p_tienda_id: tiendaId,
        p_sucursal_id: sucursalId,
        p_cajero_id: cajeroId,
        p_declarado_efectivo_usd: this.redondear2(declaradoEfectivoUsd),
        p_declarado_efectivo_bs: this.redondear2(declaradoEfectivoBs),
        p_declarado_punto_bs: this.redondear2(declaradoPuntoBs),
        p_fondo_apertura_usd: this.redondear2(fondoAperturaUsd),
        p_fondo_apertura_bs: this.redondear2(fondoAperturaBs),
        p_turno_inicio: turnoInicio,
        p_observaciones_cajero: observacionesCajero
      });

      if (error) throw new Error('Error ejecutando cierre de caja ciego: ' + error.message);
      return data;
    }

    escucharCierresCajaJefeRealtime({ tiendaId, onNuevoCierre }) {
      const claveCanal = 'cierres-jefe-' + tiendaId;
      this.cerrarCanalRealtime(claveCanal);

      const canal = this.supabase
        .channel(claveCanal)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'cierres_caja',
            filter: 'tienda_id=eq.' + tiendaId
          },
          (payload) => {
            this.reproducirSonidoConfirmacion();
            if (typeof onNuevoCierre === 'function') onNuevoCierre(payload.new);
          }
        )
        .subscribe();

      this.canalesActivos.set(claveCanal, canal);
      return () => this.cerrarCanalRealtime(claveCanal);
    }

    // ─── 6. Finanzas e Inteligencia ("¿Seguir pidiendo o no?") ───────────────

    async consultarTableroFinanzasJefe({ usuarioId, pinPlano, tiendaId }) {
      const { data, error } = await this.supabase.rpc('consultar_inteligencia_jefe', {
        p_usuario_id: usuarioId,
        p_pin_plano: String(pinPlano || '').trim(),
        p_tienda_id: tiendaId
      });
      if (error) throw new Error('Error consultando inteligencia financiera: ' + error.message);
      return data;
    }

    async consultarDecisionCompraProductos({ tiendaId, decisionFiltro = null }) {
      let query = this.supabase
        .from('vista_inteligencia_productos')
        .select('*')
        .eq('tienda_id', tiendaId)
        .order('utilidad_neta_30d_usd', { ascending: false });

      if (decisionFiltro) query = query.eq('decision_compra', decisionFiltro);

      const { data, error } = await query;
      if (error) throw new Error('Error leyendo vista_inteligencia_productos: ' + error.message);
      return data;
    }

    async consultarEvaluacionSucursalesYCajeros(tiendaId) {
      const { data, error } = await this.supabase
        .from('vista_evaluacion_sucursales_cajeros')
        .select('*')
        .eq('tienda_id', tiendaId)
        .order('ganancia_neta_usd', { ascending: false });

      if (error) throw new Error('Error leyendo vista_evaluacion_sucursales_cajeros: ' + error.message);
      return data;
    }

    // ─── 7. App Cliente ("Esquivar la cola / Skip the Line" & Delivery) ──────

    async obtenerCatalogoAppCliente({ tiendaId, sucursalId }) {
      await this.liberarReservasExpiradas(sucursalId);
      const tasa = await this.obtenerTasaActiva(tiendaId);

      const { data, error } = await this.supabase
        .from('inventario_sucursal')
        .select(
          'stock_disponible,stock_reservado,productos!inner(id,codigo_barras,nombre,descripcion,marca,categoria,tipo_producto,precio_venta_usd,caracteristicas,imagen_url,disponible_app_cliente,activo)'
        )
        .eq('tienda_id', tiendaId)
        .eq('sucursal_id', sucursalId)
        .gt('stock_disponible', 0)
        .eq('productos.activo', true)
        .eq('productos.disponible_app_cliente', true);

      if (error) throw new Error('Error cargando catálogo de la sucursal: ' + error.message);

      return (data || []).map((row) => ({
        productoId: row.productos.id,
        codigoBarras: row.productos.codigo_barras,
        nombre: row.productos.nombre,
        descripcion: row.productos.descripcion,
        marca: row.productos.marca,
        categoria: row.productos.categoria,
        tipoProducto: row.productos.tipo_producto,
        caracteristicas: row.productos.caracteristicas,
        imagenUrl: row.productos.imagen_url,
        stockDisponible: Number(row.stock_disponible),
        precioUsd: Number(row.productos.precio_venta_usd),
        precioBs: this.redondear2(Number(row.productos.precio_venta_usd) * tasa),
        tasaAplicada: tasa
      }));
    }

    async crearPedidoSkipTheLineODelivery({
      tiendaId,
      sucursalId,
      clienteId,
      modalidad = 'RETIRO_SIN_COLA',
      items,
      usarSaldoFavorUsd = 0,
      montoPagoMovilBs = 0,
      metodoVuelto = 'SALDO_FAVOR_CLIENTE',
      vueltoUsd = 0,
      vueltoBs = 0,
      direccionDelivery = null,
      notasCliente = null,
      onPedidoAprobadoConCodigo = null,
      onCambioEstado = null
    }) {
      const canal = modalidad === 'DELIVERY' ? 'APP_DELIVERY' : 'APP_RETIRO_SIN_COLA';
      const pagos = [];

      if (Number(usarSaldoFavorUsd) > 0) {
        pagos.push({
          metodo_pago: 'SALDO_FAVOR_CLIENTE',
          moneda: 'USD',
          monto: this.redondear2(usarSaldoFavorUsd)
        });
      }

      if (Number(montoPagoMovilBs) > 0) {
        pagos.push({
          metodo_pago: 'PAGO_MOVIL',
          moneda: 'BS',
          monto: this.redondear2(montoPagoMovilBs)
        });
      }

      return this.crearOrdenConPagoMixto({
        tiendaId,
        sucursalId,
        canal,
        items,
        pagos,
        usuarioCajeroId: null,
        clienteId,
        metodoVuelto,
        vueltoUsd,
        vueltoBs,
        direccionDelivery,
        notasCliente,
        onPagoMovilAprobado: onPedidoAprobadoConCodigo,
        onCambioEstado
      });
    }

    escucharPantallaPreparacionTienda({
      tiendaId,
      sucursalId,
      onNuevoPedidoPreparacion,
      onActualizacionPedido
    }) {
      const claveCanal = 'pantalla-preparacion-' + sucursalId;
      this.cerrarCanalRealtime(claveCanal);

      const canal = this.supabase
        .channel(claveCanal)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'cola_preparacion_tienda',
            filter: 'sucursal_id=eq.' + sucursalId
          },
          (payload) => {
            if (payload.new && payload.new.tienda_id !== tiendaId) return;

            if (payload.eventType === 'INSERT') {
              this.reproducirSonidoConfirmacion();
              if (typeof onNuevoPedidoPreparacion === 'function') {
                onNuevoPedidoPreparacion(payload.new);
              }
            } else if (payload.eventType === 'UPDATE') {
              if (typeof onActualizacionPedido === 'function') {
                onActualizacionPedido(payload.new);
              }
            }
          }
        )
        .subscribe();

      this.canalesActivos.set(claveCanal, canal);
      return () => this.cerrarCanalRealtime(claveCanal);
    }

    async actualizarEstadoPreparacionPedido({ operadorId, tiendaId, ordenId, nuevoEstado }) {
      const { data, error } = await this.supabase.rpc('actualizar_estado_preparacion_orden', {
        p_operador_id: operadorId,
        p_tienda_id: tiendaId,
        p_orden_id: ordenId,
        p_nuevo_estado: nuevoEstado
      });
      if (error) throw new Error('Error actualizando estado de preparación: ' + error.message);
      return data;
    }
  }

  return {
    CajaFreshCoreService,
    crearClienteLigeroSupabase
  };
});

