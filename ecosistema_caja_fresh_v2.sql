-- ============================================================================
-- NÚCLEO COMPLETO DEL ECOSISTEMA HIPERLOCAL "CAJA FRESH POS" v2.0
-- Plataforma: Supabase (PostgreSQL 15+ + pgcrypto + Realtime + RLS + RPCs)
-- Integración 100% compatible e idempotente con Módulo 1 (Vigilante Pago Móvil):
--   tiendas, ordenes_pos, pagos_recibidos, vigilante_config
-- ============================================================================

BEGIN;

-- ============================================================================
-- 0. EXTENSIONES REQUERIDAS
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- PILAR 1: MULTI-SUCURSAL, ALMACENES, LICENCIAS VITALICIAS Y RBAC CON PIN
-- ============================================================================

-- 1.1 Asegurar tablas base del Módulo 1 (por si se ejecuta en entorno limpio)
CREATE TABLE IF NOT EXISTS vigilante_config (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL,
    descripcion TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO vigilante_config (clave, valor, descripcion)
VALUES (
    'VIGILANTE_SECRET_KEY',
    'cf_vigilante_sec_' || encode(gen_random_bytes(16), 'hex'),
    'Clave de autenticación para RPC de Apps Script'
)
ON CONFLICT (clave) DO NOTHING;

CREATE TABLE IF NOT EXISTS tiendas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug TEXT UNIQUE NOT NULL,
    nombre TEXT NOT NULL,
    email_contacto TEXT,
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Expansión idempotente de `tiendas` (Licencias Vitalicias sin mensualidad)
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS licencia_activa BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS tipo_licencia TEXT NOT NULL DEFAULT 'VITALICIA';
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS licencia_activada_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS licencia_suspendida_motivo TEXT;
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS propietario_nombre TEXT;
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS telefono_contacto TEXT;
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS rif TEXT;
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE tiendas ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_tiendas_slug ON tiendas(slug);
CREATE INDEX IF NOT EXISTS idx_tiendas_licencia ON tiendas(licencia_activa, activo);

-- 1.2 Tabla: SUCURSALES (Puntos físicos de venta de cada tienda)
CREATE TABLE IF NOT EXISTS sucursales (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    codigo TEXT NOT NULL,
    nombre TEXT NOT NULL,
    direccion TEXT,
    telefono TEXT,
    latitud NUMERIC(10,7),
    longitud NUMERIC(10,7),
    es_principal BOOLEAN NOT NULL DEFAULT FALSE,
    permite_delivery BOOLEAN NOT NULL DEFAULT TRUE,
    permite_retiro_sin_cola BOOLEAN NOT NULL DEFAULT TRUE,
    costo_delivery_usd NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (costo_delivery_usd >= 0),
    activa BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_sucursal_tienda_codigo UNIQUE (tienda_id, codigo)
);

CREATE INDEX IF NOT EXISTS idx_sucursales_tienda ON sucursales(tienda_id, activa);

-- 1.3 Tabla: ALMACENES (Centros de recepción de mercancía y despacho interno)
CREATE TABLE IF NOT EXISTS almacenes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID REFERENCES sucursales(id) ON DELETE SET NULL,
    codigo TEXT NOT NULL,
    nombre TEXT NOT NULL,
    ubicacion TEXT,
    es_central BOOLEAN NOT NULL DEFAULT TRUE,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_almacen_tienda_codigo UNIQUE (tienda_id, codigo)
);

CREATE INDEX IF NOT EXISTS idx_almacenes_tienda ON almacenes(tienda_id, activo);

-- 1.4 Tabla: USUARIOS_POS (6 Roles Jerárquicos + Billetera Cliente + PIN pgcrypto)
CREATE TABLE IF NOT EXISTS usuarios_pos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    auth_user_id UUID UNIQUE, -- Enlace opcional con Supabase Auth (auth.users)
    tienda_id UUID REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID REFERENCES sucursales(id) ON DELETE SET NULL,
    almacen_id UUID REFERENCES almacenes(id) ON DELETE SET NULL,
    username TEXT NOT NULL,
    nombre_completo TEXT NOT NULL,
    email TEXT,
    telefono TEXT,
    cedula_rif TEXT,
    direccion_habitual TEXT,
    rol TEXT NOT NULL CHECK (rol IN ('SUPERADMIN', 'JEFE', 'ADMIN', 'CAJERO', 'ALMACEN', 'CLIENTE')),
    password_hash TEXT, -- Hash bcrypt generado con crypt(pass, gen_salt('bf'))
    pin_hash TEXT,      -- Hash bcrypt del PIN de seguridad (ADMIN / JEFE / CAJERO / SUPERADMIN)
    saldo_favor_usd NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (saldo_favor_usd >= 0),
    intentos_pin_fallidos INT NOT NULL DEFAULT 0,
    bloqueado_hasta TIMESTAMPTZ,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    ultimo_acceso_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_tienda_requerida_salvo_superadmin CHECK (
        rol = 'SUPERADMIN' OR tienda_id IS NOT NULL
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_usuarios_pos_tienda_username
ON usuarios_pos (COALESCE(tienda_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(username));

CREATE INDEX IF NOT EXISTS idx_usuarios_pos_tienda_rol ON usuarios_pos(tienda_id, rol, activo);
CREATE INDEX IF NOT EXISTS idx_usuarios_pos_auth_uid ON usuarios_pos(auth_user_id);

-- 1.5 Tabla: AUDITORIA_SEGURIDAD (Registro inmutable de PINs y acciones críticas)
CREATE TABLE IF NOT EXISTS auditoria_seguridad (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID REFERENCES sucursales(id) ON DELETE SET NULL,
    usuario_id UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    rol_usuario TEXT,
    accion TEXT NOT NULL,
    entidad TEXT,
    entidad_id UUID,
    autorizado BOOLEAN NOT NULL,
    motivo TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auditoria_tienda_fecha ON auditoria_seguridad(tienda_id, created_at DESC);

-- 1.6 Tabla: TICKETS_SOPORTE (Bandeja directa hacia SUPERADMIN)
CREATE TABLE IF NOT EXISTS tickets_soporte (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID REFERENCES sucursales(id) ON DELETE SET NULL,
    creado_por UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    asunto TEXT NOT NULL,
    descripcion TEXT NOT NULL,
    categoria TEXT NOT NULL DEFAULT 'TECNICO' CHECK (categoria IN ('TECNICO', 'PAGOS_VIGILANTE', 'INVENTARIO', 'LICENCIA', 'OTRO')),
    prioridad TEXT NOT NULL DEFAULT 'MEDIA' CHECK (prioridad IN ('BAJA', 'MEDIA', 'ALTA', 'CRITICA')),
    estado TEXT NOT NULL DEFAULT 'ABIERTO' CHECK (estado IN ('ABIERTO', 'EN_REVISION', 'RESUELTO', 'CERRADO')),
    respuesta_superadmin TEXT,
    atendido_por UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tickets_soporte_estado ON tickets_soporte(estado, prioridad, created_at DESC);

-- ============================================================================
-- PILAR 2: PRODUCTOS POLIMÓRFICOS, INVENTARIO POR SUCURSAL Y DESPACHADORES
-- ============================================================================

-- 2.1 Tabla: DESPACHADORES (Proveedores con métricas históricas automáticas)
CREATE TABLE IF NOT EXISTS despachadores (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    empresa TEXT NOT NULL,
    rif TEXT,
    contacto_nombre TEXT,
    telefono TEXT,
    email TEXT,
    direccion TEXT,
    marcas_distribuidas TEXT[] NOT NULL DEFAULT '{}',
    unidades_historicas_suministradas NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (unidades_historicas_suministradas >= 0),
    inversion_historica_usd NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (inversion_historica_usd >= 0),
    total_entregas INT NOT NULL DEFAULT 0 CHECK (total_entregas >= 0),
    ultima_entrega_at TIMESTAMPTZ,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_despachadores_tienda ON despachadores(tienda_id, activo);

-- 2.2 Tabla: PRODUCTOS (Polimórficos con rentabilidad generada y características JSONB)
CREATE TABLE IF NOT EXISTS productos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    despachador_id UUID REFERENCES despachadores(id) ON DELETE SET NULL,
    codigo_barras TEXT,
    sku TEXT,
    nombre TEXT NOT NULL,
    descripcion TEXT,
    marca TEXT,
    categoria TEXT NOT NULL DEFAULT 'GENERAL',
    tipo_producto TEXT NOT NULL DEFAULT 'ESTANDAR' CHECK (
        tipo_producto IN ('ESTANDAR', 'PESABLE', 'GRANEL', 'TEXTIL_CALZADO', 'MATERIAL_DIMENSIONADO', 'COMBO', 'SERVICIO')
    ),
    costo_usd NUMERIC(15,4) NOT NULL DEFAULT 0 CHECK (costo_usd >= 0),
    precio_venta_usd NUMERIC(15,4) NOT NULL DEFAULT 0 CHECK (precio_venta_usd >= 0),
    utilidad_unitaria_usd NUMERIC(15,4) GENERATED ALWAYS AS (precio_venta_usd - costo_usd) STORED,
    rentabilidad_porcentaje NUMERIC(8,2) GENERATED ALWAYS AS (
        CASE
            WHEN precio_venta_usd > 0 THEN ROUND(((precio_venta_usd - costo_usd) / precio_venta_usd) * 100.0, 2)
            ELSE 0
        END
    ) STORED,
    exento_iva BOOLEAN NOT NULL DEFAULT FALSE,
    -- Atributos polimórficos flexibles: { color, forma, dimensiones, talla, peso, unidades }
    caracteristicas JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(caracteristicas) = 'object'),
    imagen_url TEXT,
    disponible_app_cliente BOOLEAN NOT NULL DEFAULT TRUE,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_productos_tienda_barras
ON productos(tienda_id, codigo_barras)
WHERE codigo_barras IS NOT NULL AND codigo_barras <> '';

CREATE INDEX IF NOT EXISTS idx_productos_tienda_cat ON productos(tienda_id, categoria, activo);
CREATE INDEX IF NOT EXISTS idx_productos_caracteristicas_gin ON productos USING GIN (caracteristicas);

-- 2.3 Tabla: INVENTARIO_ALMACEN (Existencias en bodega antes de pasar a sucursal)
CREATE TABLE IF NOT EXISTS inventario_almacen (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    almacen_id UUID NOT NULL REFERENCES almacenes(id) ON DELETE CASCADE,
    producto_id UUID NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    stock_actual NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (stock_actual >= 0),
    ubicacion_estante TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_inventario_almacen_prod UNIQUE (almacen_id, producto_id)
);

-- 2.4 Tabla: INVENTARIO_SUCURSAL (Stock disponible + Stock reservado 5 min App Cliente)
CREATE TABLE IF NOT EXISTS inventario_sucursal (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID NOT NULL REFERENCES sucursales(id) ON DELETE CASCADE,
    producto_id UUID NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    stock_disponible NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (stock_disponible >= 0),
    stock_reservado NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (stock_reservado >= 0),
    stock_minimo NUMERIC(15,3) NOT NULL DEFAULT 5 CHECK (stock_minimo >= 0),
    ultima_entrada_at TIMESTAMPTZ,
    ultima_venta_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_inventario_sucursal_prod UNIQUE (sucursal_id, producto_id)
);

CREATE INDEX IF NOT EXISTS idx_inv_sucursal_lookup ON inventario_sucursal(tienda_id, sucursal_id, producto_id);

-- 2.5 Tabla: MOVIMIENTOS_ALMACEN (Entradas de despachadores y salidas autorizadas a sucursal)
CREATE TABLE IF NOT EXISTS movimientos_almacen (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    almacen_id UUID NOT NULL REFERENCES almacenes(id) ON DELETE CASCADE,
    producto_id UUID NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    tipo_movimiento TEXT NOT NULL CHECK (
        tipo_movimiento IN ('ENTRADA_DESPACHADOR', 'SALIDA_A_SUCURSAL', 'AJUSTE_POSITIVO', 'AJUSTE_NEGATIVO')
    ),
    despachador_id UUID REFERENCES despachadores(id) ON DELETE SET NULL,
    sucursal_destino_id UUID REFERENCES sucursales(id) ON DELETE SET NULL,
    cantidad NUMERIC(15,3) NOT NULL CHECK (cantidad > 0),
    costo_unitario_usd NUMERIC(15,4) NOT NULL DEFAULT 0 CHECK (costo_unitario_usd >= 0),
    marca_lote TEXT,
    numero_factura_guia TEXT,
    usuario_almacen_id UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    autorizado_por_admin_id UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    auditoria_id UUID REFERENCES auditoria_seguridad(id) ON DELETE SET NULL,
    observaciones TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_entrada_requiere_despachador CHECK (
        tipo_movimiento <> 'ENTRADA_DESPACHADOR' OR despachador_id IS NOT NULL
    ),
    CONSTRAINT chk_salida_requiere_sucursal_y_admin CHECK (
        tipo_movimiento <> 'SALIDA_A_SUCURSAL' OR (sucursal_destino_id IS NOT NULL AND autorizado_por_admin_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_mov_almacen_tienda ON movimientos_almacen(tienda_id, almacen_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mov_almacen_prod_desp ON movimientos_almacen(producto_id, despachador_id);

-- ============================================================================
-- PILAR 3: TASA BCV, PAGOS MIXTOS Y VUELTO / SALDO A FAVOR
-- ============================================================================

-- 3.1 Tabla: TASAS_CAMBIO (BCV oficial + personalizada opcional por tienda)
CREATE TABLE IF NOT EXISTS tasas_cambio (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID REFERENCES tiendas(id) ON DELETE CASCADE, -- NULL = Tasa BCV referencial global
    fecha_vigencia DATE NOT NULL DEFAULT CURRENT_DATE,
    tasa_bcv NUMERIC(15,4) NOT NULL CHECK (tasa_bcv > 0),
    tasa_personalizada NUMERIC(15,4) CHECK (tasa_personalizada IS NULL OR tasa_personalizada > 0),
    usar_personalizada BOOLEAN NOT NULL DEFAULT FALSE,
    tasa_calculo NUMERIC(15,4) GENERATED ALWAYS AS (
        CASE
            WHEN usar_personalizada AND tasa_personalizada IS NOT NULL THEN tasa_personalizada
            ELSE tasa_bcv
        END
    ) STORED,
    actualizado_por UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    activa BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tasas_cambio_unica_dia
ON tasas_cambio (COALESCE(tienda_id, '00000000-0000-0000-0000-000000000000'::uuid), fecha_vigencia);

-- Función helper para obtener la tasa activa de una tienda (o fallback global BCV)
CREATE OR REPLACE FUNCTION obtener_tasa_activa(p_tienda_id UUID)
RETURNS NUMERIC(15,4)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_tasa NUMERIC(15,4);
BEGIN
    SELECT tasa_calculo INTO v_tasa
    FROM tasas_cambio
    WHERE tienda_id = p_tienda_id AND activa = TRUE
    ORDER BY fecha_vigencia DESC, updated_at DESC
    LIMIT 1;

    IF v_tasa IS NULL THEN
        SELECT tasa_calculo INTO v_tasa
        FROM tasas_cambio
        WHERE tienda_id IS NULL AND activa = TRUE
        ORDER BY fecha_vigencia DESC, updated_at DESC
        LIMIT 1;
    END IF;

    RETURN COALESCE(v_tasa, 1.0000);
END;
$$;

-- 3.2 Asegurar y expandir `ordenes_pos` y `pagos_recibidos` (Módulo 1)
CREATE TABLE IF NOT EXISTS ordenes_pos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    monto_bs NUMERIC(15,2) NOT NULL DEFAULT 0,
    estado TEXT NOT NULL CHECK (estado IN ('ESPERANDO_PAGO', 'APROBADO', 'CANCELADO')) DEFAULT 'ESPERANDO_PAGO',
    pago_id UUID,
    referencia_ultimos_4 TEXT,
    cajero_id TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    approved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS pagos_recibidos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    banco_origen TEXT NOT NULL,
    monto_bs NUMERIC(15,2) NOT NULL CHECK (monto_bs > 0),
    referencia_completa TEXT,
    ultimos_4 TEXT NOT NULL,
    telefono_origen TEXT,
    fecha_correo TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    estado TEXT NOT NULL CHECK (estado IN ('DISPONIBLE', 'USADO', 'REQUIERE_REF')) DEFAULT 'DISPONIBLE',
    orden_id UUID REFERENCES ordenes_pos(id) ON DELETE SET NULL,
    raw_payload JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Relajar restricción monto_bs > 0 a monto_bs >= 0 en ordenes_pos para soportar órdenes 100% Efectivo USD / Punto
-- donde el saldo asignado al Vigilante de Pago Móvil (monto_bs) es 0.00
DO $$
DECLARE
    v_conname TEXT;
BEGIN
    FOR v_conname IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        WHERE t.relname = 'ordenes_pos'
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%monto_bs%'
    LOOP
        EXECUTE format('ALTER TABLE ordenes_pos DROP CONSTRAINT IF EXISTS %I', v_conname);
    END LOOP;

    ALTER TABLE ordenes_pos
        ADD CONSTRAINT chk_ordenes_pos_monto_bs_nonneg CHECK (monto_bs >= 0);
END $$;

-- Expansión idempotente de `ordenes_pos` para Pagos Mixtos, Vuelto, Skip-the-Line y Cierre Ciego
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS intentos_reclamo INT NOT NULL DEFAULT 0;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS sucursal_id UUID REFERENCES sucursales(id) ON DELETE SET NULL;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS usuario_cajero_id UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS cliente_id UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS canal TEXT NOT NULL DEFAULT 'POS_CAJA';
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS tasa_cambio_aplicada NUMERIC(15,4) NOT NULL DEFAULT 1;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS subtotal_usd NUMERIC(15,2) NOT NULL DEFAULT 0;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS costo_delivery_usd NUMERIC(15,2) NOT NULL DEFAULT 0;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS total_usd NUMERIC(15,2) NOT NULL DEFAULT 0;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS total_bs NUMERIC(15,2) NOT NULL DEFAULT 0;
-- Nota: `monto_bs` se conserva como el monto EXACTO en Bs esperado por el Vigilante para PAGO_MOVIL
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS vuelto_usd NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (vuelto_usd >= 0);
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS vuelto_bs NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (vuelto_bs >= 0);
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS metodo_vuelto TEXT DEFAULT 'NINGUNO';
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS referencia_vuelto TEXT;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS telefono_vuelto TEXT;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS codigo_retiro TEXT;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS estado_entrega TEXT NOT NULL DEFAULT 'ENTREGADO_CAJA';
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS direccion_delivery TEXT;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS notas_cliente TEXT;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS inventario_descontado BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ordenes_pos ADD COLUMN IF NOT EXISTS cierre_caja_id UUID;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ordenes_pos_canal') THEN
        ALTER TABLE ordenes_pos ADD CONSTRAINT chk_ordenes_pos_canal
        CHECK (canal IN ('POS_CAJA', 'APP_RETIRO_SIN_COLA', 'APP_DELIVERY'));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ordenes_pos_metodo_vuelto') THEN
        ALTER TABLE ordenes_pos ADD CONSTRAINT chk_ordenes_pos_metodo_vuelto
        CHECK (metodo_vuelto IN ('NINGUNO', 'EFECTIVO_USD', 'EFECTIVO_BS', 'PAGO_MOVIL_SALIENTE', 'SALDO_FAVOR_CLIENTE'));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ordenes_pos_estado_entrega') THEN
        ALTER TABLE ordenes_pos ADD CONSTRAINT chk_ordenes_pos_estado_entrega
        CHECK (estado_entrega IN ('ENTREGADO_CAJA', 'ESPERANDO_PAGO', 'EN_PREPARACION', 'LISTO_RETIRO', 'EN_RUTA_DELIVERY', 'COMPLETADO', 'CANCELADO'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_ordenes_pos_sucursal_cajero ON ordenes_pos(tienda_id, sucursal_id, usuario_cajero_id, estado, cierre_caja_id);
CREATE INDEX IF NOT EXISTS idx_ordenes_pos_codigo_retiro ON ordenes_pos(tienda_id, codigo_retiro) WHERE codigo_retiro IS NOT NULL;

-- 3.3 Tabla: PAGOS_ORDEN (Desglose de Pagos Mixtos por Orden)
CREATE TABLE IF NOT EXISTS pagos_orden (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    orden_id UUID NOT NULL REFERENCES ordenes_pos(id) ON DELETE CASCADE,
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    metodo_pago TEXT NOT NULL CHECK (
        metodo_pago IN ('EFECTIVO_USD', 'EFECTIVO_BS', 'PAGO_MOVIL', 'PUNTO_VENTA', 'ZELLE', 'TRANSFERENCIA_BS', 'SALDO_FAVOR_CLIENTE')
    ),
    moneda TEXT NOT NULL CHECK (moneda IN ('USD', 'BS')),
    monto_original NUMERIC(15,2) NOT NULL CHECK (monto_original > 0),
    tasa_cambio NUMERIC(15,4) NOT NULL CHECK (tasa_cambio > 0),
    monto_equivalente_usd NUMERIC(15,2) NOT NULL CHECK (monto_equivalente_usd >= 0),
    monto_equivalente_bs NUMERIC(15,2) NOT NULL CHECK (monto_equivalente_bs >= 0),
    referencia TEXT,
    pago_recibido_id UUID REFERENCES pagos_recibidos(id) ON DELETE SET NULL,
    estado TEXT NOT NULL DEFAULT 'CONFIRMADO' CHECK (estado IN ('PENDIENTE', 'CONFIRMADO', 'ANULADO')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pagos_orden_lookup ON pagos_orden(orden_id, metodo_pago, estado);

-- ============================================================================
-- PILAR 4: AUTOMATIZACIÓN DEL CICLO DE COMPRA (ITEMS, RESERVAS, KARDEX, TRIGGERS)
-- ============================================================================

-- 4.1 Tabla: ORDEN_ITEMS
CREATE TABLE IF NOT EXISTS orden_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    orden_id UUID NOT NULL REFERENCES ordenes_pos(id) ON DELETE CASCADE,
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    producto_id UUID NOT NULL REFERENCES productos(id) ON DELETE RESTRICT,
    despachador_id UUID REFERENCES despachadores(id) ON DELETE SET NULL,
    cantidad NUMERIC(15,3) NOT NULL CHECK (cantidad > 0),
    costo_unitario_usd NUMERIC(15,4) NOT NULL DEFAULT 0 CHECK (costo_unitario_usd >= 0),
    precio_unitario_usd NUMERIC(15,4) NOT NULL CHECK (precio_unitario_usd >= 0),
    subtotal_usd NUMERIC(15,2) GENERATED ALWAYS AS (ROUND(cantidad * precio_unitario_usd, 2)) STORED,
    utilidad_neta_usd NUMERIC(15,2) GENERATED ALWAYS AS (ROUND(cantidad * (precio_unitario_usd - costo_unitario_usd), 2)) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orden_items_orden ON orden_items(orden_id);
CREATE INDEX IF NOT EXISTS idx_orden_items_producto_fecha ON orden_items(producto_id, created_at DESC);

-- 4.2 Tabla: RESERVAS_STOCK (Congelamiento temporal de 5 minutos en App Cliente)
CREATE TABLE IF NOT EXISTS reservas_stock (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID NOT NULL REFERENCES sucursales(id) ON DELETE CASCADE,
    orden_id UUID NOT NULL REFERENCES ordenes_pos(id) ON DELETE CASCADE,
    producto_id UUID NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    cliente_id UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    cantidad NUMERIC(15,3) NOT NULL CHECK (cantidad > 0),
    estado TEXT NOT NULL DEFAULT 'ACTIVA' CHECK (estado IN ('ACTIVA', 'CONSUMIDA', 'LIBERADA', 'EXPIRADA')),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '5 minutes'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reservas_stock_activas ON reservas_stock(sucursal_id, estado, expires_at);
CREATE INDEX IF NOT EXISTS idx_reservas_stock_orden ON reservas_stock(orden_id, estado);

-- 4.3 Tabla: KARDEX_INVENTARIO (Historial auditable de entradas y salidas en sucursal)
CREATE TABLE IF NOT EXISTS kardex_inventario (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID NOT NULL REFERENCES sucursales(id) ON DELETE CASCADE,
    producto_id UUID NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    orden_id UUID REFERENCES ordenes_pos(id) ON DELETE SET NULL,
    movimiento_almacen_id UUID REFERENCES movimientos_almacen(id) ON DELETE SET NULL,
    usuario_id UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    tipo_operacion TEXT NOT NULL CHECK (
        tipo_operacion IN ('VENTA_POS', 'VENTA_APP_RETIRO', 'VENTA_APP_DELIVERY', 'RECEPCION_ALMACEN', 'AJUSTE_ADMIN', 'REVERSO_CANCELACION')
    ),
    cantidad NUMERIC(15,3) NOT NULL,
    stock_antes NUMERIC(15,3) NOT NULL,
    stock_despues NUMERIC(15,3) NOT NULL,
    costo_unitario_usd NUMERIC(15,4) DEFAULT 0,
    precio_unitario_usd NUMERIC(15,4) DEFAULT 0,
    detalle TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kardex_sucursal_fecha ON kardex_inventario(tienda_id, sucursal_id, created_at DESC);

-- 4.4 Tabla: COLA_PREPARACION_TIENDA (Realtime para pantalla de despacho Skip-the-Line / Delivery)
CREATE TABLE IF NOT EXISTS cola_preparacion_tienda (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID REFERENCES sucursales(id) ON DELETE CASCADE,
    orden_id UUID NOT NULL UNIQUE REFERENCES ordenes_pos(id) ON DELETE CASCADE,
    cliente_id UUID REFERENCES usuarios_pos(id) ON DELETE SET NULL,
    canal TEXT NOT NULL CHECK (canal IN ('APP_RETIRO_SIN_COLA', 'APP_DELIVERY')),
    codigo_retiro TEXT NOT NULL,
    estado TEXT NOT NULL DEFAULT 'EN_PREPARACION' CHECK (
        estado IN ('EN_PREPARACION', 'LISTO_RETIRO', 'EN_RUTA_DELIVERY', 'ENTREGADO')
    ),
    direccion_delivery TEXT,
    notas_cliente TEXT,
    items_resumen JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cola_prep_sucursal_estado ON cola_preparacion_tienda(tienda_id, sucursal_id, estado, created_at ASC);

-- ============================================================================
-- PILAR 5: CIERRE DE CAJA "CIEGO" (TABLA Y ENLACE)
-- ============================================================================

CREATE TABLE IF NOT EXISTS cierres_caja (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tienda_id UUID NOT NULL REFERENCES tiendas(id) ON DELETE CASCADE,
    sucursal_id UUID NOT NULL REFERENCES sucursales(id) ON DELETE CASCADE,
    cajero_id UUID NOT NULL REFERENCES usuarios_pos(id) ON DELETE RESTRICT,
    turno_inicio TIMESTAMPTZ NOT NULL,
    turno_fin TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    tasa_referencia_cierre NUMERIC(15,4) NOT NULL DEFAULT 1,
    fondo_apertura_usd NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (fondo_apertura_usd >= 0),
    fondo_apertura_bs NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (fondo_apertura_bs >= 0),
    -- Montos declarados a ciegas por el cajero:
    declarado_efectivo_usd NUMERIC(15,2) NOT NULL CHECK (declarado_efectivo_usd >= 0),
    declarado_efectivo_bs NUMERIC(15,2) NOT NULL CHECK (declarado_efectivo_bs >= 0),
    declarado_punto_bs NUMERIC(15,2) NOT NULL CHECK (declarado_punto_bs >= 0),
    -- Montos calculados por el motor SQL (visibles solo en App Jefe / Admin):
    esperado_efectivo_usd NUMERIC(15,2) NOT NULL DEFAULT 0,
    esperado_efectivo_bs NUMERIC(15,2) NOT NULL DEFAULT 0,
    esperado_punto_bs NUMERIC(15,2) NOT NULL DEFAULT 0,
    recaudado_pago_movil_bs NUMERIC(15,2) NOT NULL DEFAULT 0,
    recaudado_zelle_usd NUMERIC(15,2) NOT NULL DEFAULT 0,
    recaudado_transferencia_bs NUMERIC(15,2) NOT NULL DEFAULT 0,
    descuadre_efectivo_usd NUMERIC(15,2) NOT NULL DEFAULT 0,
    descuadre_efectivo_bs NUMERIC(15,2) NOT NULL DEFAULT 0,
    descuadre_punto_bs NUMERIC(15,2) NOT NULL DEFAULT 0,
    descuadre_usd NUMERIC(15,2) NOT NULL DEFAULT 0,
    descuadre_bs NUMERIC(15,2) NOT NULL DEFAULT 0,
    tickets_procesados INT NOT NULL DEFAULT 0,
    ventas_totales_usd NUMERIC(15,2) NOT NULL DEFAULT 0,
    estado_arqueo TEXT NOT NULL DEFAULT 'CUADRADO' CHECK (
        estado_arqueo IN ('CUADRADO', 'FALTANTE', 'SOBRANTE', 'AUDITADO_JEFE')
    ),
    observaciones_cajero TEXT,
    observaciones_jefe TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ordenes_pos_cierre_caja') THEN
        ALTER TABLE ordenes_pos
        ADD CONSTRAINT fk_ordenes_pos_cierre_caja
        FOREIGN KEY (cierre_caja_id) REFERENCES cierres_caja(id) ON DELETE SET NULL;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cierres_caja_tienda_fecha ON cierres_caja(tienda_id, sucursal_id, created_at DESC);

-- ============================================================================
-- TRIGGERS DE ALMACÉN, RESERVAS DE 5 MINUTOS Y CICLO POST-APROBACIÓN
-- ============================================================================

-- T1. Trigger de Movimientos de Almacén (Actualiza inventario_almacen, despachadores e inventario_sucursal)
CREATE OR REPLACE FUNCTION fn_procesar_movimiento_almacen()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_stock_alm NUMERIC(15,3);
    v_stock_suc_antes NUMERIC(15,3);
BEGIN
    IF NEW.tipo_movimiento = 'ENTRADA_DESPACHADOR' THEN
        -- 1. Incrementar stock en el almacén receptor
        INSERT INTO inventario_almacen (tienda_id, almacen_id, producto_id, stock_actual, updated_at)
        VALUES (NEW.tienda_id, NEW.almacen_id, NEW.producto_id, NEW.cantidad, NOW())
        ON CONFLICT (almacen_id, producto_id)
        DO UPDATE SET
            stock_actual = inventario_almacen.stock_actual + EXCLUDED.stock_actual,
            updated_at = NOW();

        -- 2. Actualizar métricas históricas del despachador y marcas distribuidas
        UPDATE despachadores
        SET unidades_historicas_suministradas = unidades_historicas_suministradas + NEW.cantidad,
            inversion_historica_usd = inversion_historica_usd + ROUND(NEW.cantidad * NEW.costo_unitario_usd, 2),
            total_entregas = total_entregas + 1,
            ultima_entrega_at = NOW(),
            marcas_distribuidas = CASE
                WHEN NEW.marca_lote IS NOT NULL AND trim(NEW.marca_lote) <> ''
                     AND NOT (marcas_distribuidas @> ARRAY[trim(NEW.marca_lote)])
                THEN array_append(marcas_distribuidas, trim(NEW.marca_lote))
                ELSE marcas_distribuidas
            END,
            updated_at = NOW()
        WHERE id = NEW.despachador_id;

        -- 3. Actualizar costo de reposición y despachador preferido en el producto
        UPDATE productos
        SET costo_usd = CASE WHEN NEW.costo_unitario_usd > 0 THEN NEW.costo_unitario_usd ELSE costo_usd END,
            despachador_id = COALESCE(NEW.despachador_id, despachador_id),
            marca = COALESCE(NULLIF(trim(NEW.marca_lote), ''), marca),
            updated_at = NOW()
        WHERE id = NEW.producto_id;

    ELSIF NEW.tipo_movimiento = 'SALIDA_A_SUCURSAL' THEN
        -- 1. Bloquear y descontar del almacén origen
        SELECT stock_actual INTO v_stock_alm
        FROM inventario_almacen
        WHERE almacen_id = NEW.almacen_id AND producto_id = NEW.producto_id
        FOR UPDATE;

        IF COALESCE(v_stock_alm, 0) < NEW.cantidad THEN
            RAISE EXCEPTION 'Stock insuficiente en almacén (% disponible, % solicitado)', COALESCE(v_stock_alm, 0), NEW.cantidad;
        END IF;

        UPDATE inventario_almacen
        SET stock_actual = stock_actual - NEW.cantidad,
            updated_at = NOW()
        WHERE almacen_id = NEW.almacen_id AND producto_id = NEW.producto_id;

        -- 2. Sumar a inventario_sucursal destino y dejar rastro en kardex
        SELECT stock_disponible INTO v_stock_suc_antes
        FROM inventario_sucursal
        WHERE sucursal_id = NEW.sucursal_destino_id AND producto_id = NEW.producto_id
        FOR UPDATE;

        v_stock_suc_antes := COALESCE(v_stock_suc_antes, 0);

        INSERT INTO inventario_sucursal (
            tienda_id, sucursal_id, producto_id, stock_disponible, ultima_entrada_at, updated_at
        ) VALUES (
            NEW.tienda_id, NEW.sucursal_destino_id, NEW.producto_id, NEW.cantidad, NOW(), NOW()
        )
        ON CONFLICT (sucursal_id, producto_id)
        DO UPDATE SET
            stock_disponible = inventario_sucursal.stock_disponible + EXCLUDED.stock_disponible,
            ultima_entrada_at = NOW(),
            updated_at = NOW();

        INSERT INTO kardex_inventario (
            tienda_id, sucursal_id, producto_id, movimiento_almacen_id, usuario_id,
            tipo_operacion, cantidad, stock_antes, stock_despues, costo_unitario_usd,
            detalle
        ) VALUES (
            NEW.tienda_id, NEW.sucursal_destino_id, NEW.producto_id, NEW.id, NEW.autorizado_por_admin_id,
            'RECEPCION_ALMACEN', NEW.cantidad, v_stock_suc_antes, v_stock_suc_antes + NEW.cantidad,
            NEW.costo_unitario_usd, 'Transferencia desde almacén autorizada con PIN'
        );

    ELSIF NEW.tipo_movimiento = 'AJUSTE_POSITIVO' THEN
        INSERT INTO inventario_almacen (tienda_id, almacen_id, producto_id, stock_actual, updated_at)
        VALUES (NEW.tienda_id, NEW.almacen_id, NEW.producto_id, NEW.cantidad, NOW())
        ON CONFLICT (almacen_id, producto_id)
        DO UPDATE SET stock_actual = inventario_almacen.stock_actual + EXCLUDED.stock_actual, updated_at = NOW();

    ELSIF NEW.tipo_movimiento = 'AJUSTE_NEGATIVO' THEN
        SELECT stock_actual INTO v_stock_alm
        FROM inventario_almacen
        WHERE almacen_id = NEW.almacen_id AND producto_id = NEW.producto_id
        FOR UPDATE;

        IF COALESCE(v_stock_alm, 0) < NEW.cantidad THEN
            RAISE EXCEPTION 'Stock insuficiente en almacén para ajuste negativo';
        END IF;

        UPDATE inventario_almacen
        SET stock_actual = stock_actual - NEW.cantidad, updated_at = NOW()
        WHERE almacen_id = NEW.almacen_id AND producto_id = NEW.producto_id;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_movimiento_almacen ON movimientos_almacen;
CREATE TRIGGER trg_movimiento_almacen
AFTER INSERT ON movimientos_almacen
FOR EACH ROW
EXECUTE FUNCTION fn_procesar_movimiento_almacen();

-- T2. Función para liberar reservas de stock expiradas (> 5 minutos)
CREATE OR REPLACE FUNCTION liberar_reservas_expiradas(p_sucursal_id UUID DEFAULT NULL)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    r RECORD;
    v_liberadas INT := 0;
BEGIN
    FOR r IN
        SELECT id, orden_id, sucursal_id, producto_id, cantidad
        FROM reservas_stock
        WHERE estado = 'ACTIVA'
          AND expires_at <= NOW()
          AND (p_sucursal_id IS NULL OR sucursal_id = p_sucursal_id)
        FOR UPDATE SKIP LOCKED
    LOOP
        UPDATE inventario_sucursal
        SET stock_reservado = GREATEST(0, stock_reservado - r.cantidad),
            stock_disponible = stock_disponible + r.cantidad,
            updated_at = NOW()
        WHERE sucursal_id = r.sucursal_id AND producto_id = r.producto_id;

        UPDATE reservas_stock
        SET estado = 'EXPIRADA'
        WHERE id = r.id;

        -- Si la orden seguía esperando pago tras expirar su reserva, se marca cancelada
        UPDATE ordenes_pos
        SET estado = 'CANCELADO',
            estado_entrega = 'CANCELADO'
        WHERE id = r.orden_id AND estado = 'ESPERANDO_PAGO';

        v_liberadas := v_liberadas + 1;
    END LOOP;

    RETURN v_liberadas;
END;
$$;

-- T3. Generador de código corto de retiro sin colisiones (ej. CF-8492)
CREATE OR REPLACE FUNCTION generar_codigo_retiro_unico(p_tienda_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_codigo TEXT;
    v_existe BOOLEAN;
    v_intentos INT := 0;
BEGIN
    LOOP
        v_intentos := v_intentos + 1;
        v_codigo := 'CF-' || lpad((floor(random() * 9000) + 1000)::INT::TEXT, 4, '0');

        SELECT EXISTS (
            SELECT 1 FROM ordenes_pos
            WHERE tienda_id = p_tienda_id
              AND codigo_retiro = v_codigo
              AND estado_entrega NOT IN ('COMPLETADO', 'CANCELADO', 'ENTREGADO_CAJA')
        ) INTO v_existe;

        EXIT WHEN NOT v_existe OR v_intentos > 25;
    END LOOP;

    RETURN v_codigo;
END;
$$;

-- T4. Trigger BEFORE INSERT/UPDATE en `ordenes_pos`: asigna `codigo_retiro` y `approved_at` antes de emitir Realtime
CREATE OR REPLACE FUNCTION fn_before_estado_orden_pos()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.estado = 'APROBADO' AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'APROBADO') THEN
        NEW.approved_at := COALESCE(NEW.approved_at, NOW());

        IF NEW.canal IN ('APP_RETIRO_SIN_COLA', 'APP_DELIVERY') THEN
            IF NEW.codigo_retiro IS NULL OR trim(NEW.codigo_retiro) = '' THEN
                NEW.codigo_retiro := generar_codigo_retiro_unico(NEW.tienda_id);
            END IF;
            NEW.estado_entrega := 'EN_PREPARACION';
        ELSE
            NEW.estado_entrega := 'ENTREGADO_CAJA';
        END IF;
    ELSIF NEW.estado = 'CANCELADO' AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'CANCELADO') THEN
        NEW.estado_entrega := 'CANCELADO';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_before_estado_orden_pos ON ordenes_pos;
CREATE TRIGGER trg_before_estado_orden_pos
BEFORE INSERT OR UPDATE OF estado ON ordenes_pos
FOR EACH ROW
EXECUTE FUNCTION fn_before_estado_orden_pos();

-- T5. Trigger Atómico AFTER INSERT/UPDATE en `ordenes_pos`: Descuenta inventario, Kardex, Vuelto/Saldo y Pantalla Preparación
CREATE OR REPLACE FUNCTION fn_after_estado_orden_pos()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_item RECORD;
    v_inv RECORD;
    v_reserva RECORD;
    v_sucursal_efectiva UUID;
    v_tipo_kardex TEXT;
    v_usado_saldo_favor NUMERIC(15,2);
    v_resumen_items JSONB;
BEGIN
    -- ========================================================================
    -- CASO 1: ORDEN RECIÉN APROBADA -> Descuento atómico, Kardex y Preparación
    -- ========================================================================
    IF NEW.estado = 'APROBADO'
       AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'APROBADO')
       AND NEW.inventario_descontado = FALSE THEN

        -- Resolver sucursal efectiva (si la orden fue creada por un módulo legado sin sucursal_id, usar la principal)
        v_sucursal_efectiva := NEW.sucursal_id;
        IF v_sucursal_efectiva IS NULL THEN
            SELECT id INTO v_sucursal_efectiva
            FROM sucursales
            WHERE tienda_id = NEW.tienda_id AND activa = TRUE
            ORDER BY es_principal DESC, created_at ASC
            LIMIT 1;
        END IF;

        v_tipo_kardex := CASE NEW.canal
            WHEN 'APP_RETIRO_SIN_COLA' THEN 'VENTA_APP_RETIRO'
            WHEN 'APP_DELIVERY' THEN 'VENTA_APP_DELIVERY'
            ELSE 'VENTA_POS'
        END;

        -- 1. Descontar cada ítem de `orden_items` en `inventario_sucursal` y registrar en `kardex_inventario`
        IF v_sucursal_efectiva IS NOT NULL THEN
            FOR v_item IN
                SELECT oi.id, oi.producto_id, oi.cantidad, oi.costo_unitario_usd, oi.precio_unitario_usd, p.nombre AS producto_nombre
                FROM orden_items oi
                JOIN productos p ON p.id = oi.producto_id
                WHERE oi.orden_id = NEW.id
            LOOP
                -- Verificar si existe reserva activa congelada para este ítem
                SELECT id, cantidad INTO v_reserva
                FROM reservas_stock
                WHERE orden_id = NEW.id
                  AND producto_id = v_item.producto_id
                  AND estado = 'ACTIVA'
                FOR UPDATE;

                SELECT id, stock_disponible, stock_reservado INTO v_inv
                FROM inventario_sucursal
                WHERE sucursal_id = v_sucursal_efectiva
                  AND producto_id = v_item.producto_id
                FOR UPDATE;

                IF v_inv.id IS NULL THEN
                    RAISE EXCEPTION 'El producto % no posee registro de inventario en la sucursal', v_item.producto_nombre;
                END IF;

                IF v_reserva.id IS NOT NULL THEN
                    -- Consumir del stock_reservado que ya había sido apartado
                    UPDATE inventario_sucursal
                    SET stock_reservado = GREATEST(0, stock_reservado - v_reserva.cantidad),
                        stock_disponible = stock_disponible - GREATEST(0, v_item.cantidad - v_reserva.cantidad),
                        ultima_venta_at = NOW(),
                        updated_at = NOW()
                    WHERE id = v_inv.id;

                    UPDATE reservas_stock
                    SET estado = 'CONSUMIDA'
                    WHERE id = v_reserva.id;

                    INSERT INTO kardex_inventario (
                        tienda_id, sucursal_id, producto_id, orden_id, usuario_id,
                        tipo_operacion, cantidad, stock_antes, stock_despues,
                        costo_unitario_usd, precio_unitario_usd, detalle
                    ) VALUES (
                        NEW.tienda_id, v_sucursal_efectiva, v_item.producto_id, NEW.id,
                        COALESCE(NEW.usuario_cajero_id, NEW.cliente_id),
                        v_tipo_kardex, -v_item.cantidad,
                        (v_inv.stock_disponible + v_reserva.cantidad),
                        v_inv.stock_disponible - GREATEST(0, v_item.cantidad - v_reserva.cantidad),
                        v_item.costo_unitario_usd, v_item.precio_unitario_usd,
                        'Salida automática por orden aprobada (reserva consumida)'
                    );
                ELSE
                    -- Descuento directo sobre stock_disponible (venta directa en caja)
                    IF v_inv.stock_disponible < v_item.cantidad THEN
                        RAISE EXCEPTION 'Stock insuficiente para % (disponible: %, requerido: %)',
                            v_item.producto_nombre, v_inv.stock_disponible, v_item.cantidad;
                    END IF;

                    UPDATE inventario_sucursal
                    SET stock_disponible = stock_disponible - v_item.cantidad,
                        ultima_venta_at = NOW(),
                        updated_at = NOW()
                    WHERE id = v_inv.id;

                    INSERT INTO kardex_inventario (
                        tienda_id, sucursal_id, producto_id, orden_id, usuario_id,
                        tipo_operacion, cantidad, stock_antes, stock_despues,
                        costo_unitario_usd, precio_unitario_usd, detalle
                    ) VALUES (
                        NEW.tienda_id, v_sucursal_efectiva, v_item.producto_id, NEW.id,
                        COALESCE(NEW.usuario_cajero_id, NEW.cliente_id),
                        v_tipo_kardex, -v_item.cantidad,
                        v_inv.stock_disponible,
                        v_inv.stock_disponible - v_item.cantidad,
                        v_item.costo_unitario_usd, v_item.precio_unitario_usd,
                        'Salida automática por orden aprobada en POS'
                    );
                END IF;
            END LOOP;
        END IF;

        -- 2. Confirmar pagos pendientes en `pagos_orden` (ej. tramo PAGO_MOVIL conciliado por Vigilante)
        UPDATE pagos_orden
        SET estado = 'CONFIRMADO',
            pago_recibido_id = COALESCE(pago_recibido_id, NEW.pago_id),
            referencia = COALESCE(referencia, NEW.referencia_ultimos_4)
        WHERE orden_id = NEW.id AND estado = 'PENDIENTE';

        -- 3. Descontar saldo a favor usado y/o acreditar vuelto como saldo a favor del cliente
        IF NEW.cliente_id IS NOT NULL THEN
            SELECT COALESCE(SUM(monto_equivalente_usd), 0) INTO v_usado_saldo_favor
            FROM pagos_orden
            WHERE orden_id = NEW.id
              AND metodo_pago = 'SALDO_FAVOR_CLIENTE'
              AND estado = 'CONFIRMADO';

            IF v_usado_saldo_favor > 0 THEN
                UPDATE usuarios_pos
                SET saldo_favor_usd = saldo_favor_usd - v_usado_saldo_favor,
                    updated_at = NOW()
                WHERE id = NEW.cliente_id AND saldo_favor_usd >= v_usado_saldo_favor;

                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Saldo a favor insuficiente en billetera del cliente';
                END IF;
            END IF;

            IF NEW.metodo_vuelto = 'SALDO_FAVOR_CLIENTE' AND NEW.vuelto_usd > 0 THEN
                UPDATE usuarios_pos
                SET saldo_favor_usd = saldo_favor_usd + NEW.vuelto_usd,
                    updated_at = NOW()
                WHERE id = NEW.cliente_id;
            END IF;
        END IF;

        -- 4. Si viene de App Cliente (Skip-the-Line o Delivery), encolar y notificar a pantalla de preparación
        IF NEW.canal IN ('APP_RETIRO_SIN_COLA', 'APP_DELIVERY') THEN
            SELECT COALESCE(
                jsonb_agg(
                    jsonb_build_object(
                        'producto_id', oi.producto_id,
                        'nombre', p.nombre,
                        'marca', p.marca,
                        'cantidad', oi.cantidad,
                        'caracteristicas', p.caracteristicas
                    )
                ),
                '[]'::jsonb
            ) INTO v_resumen_items
            FROM orden_items oi
            JOIN productos p ON p.id = oi.producto_id
            WHERE oi.orden_id = NEW.id;

            INSERT INTO cola_preparacion_tienda (
                tienda_id, sucursal_id, orden_id, cliente_id, canal,
                codigo_retiro, estado, direccion_delivery, notas_cliente, items_resumen
            ) VALUES (
                NEW.tienda_id, v_sucursal_efectiva, NEW.id, NEW.cliente_id, NEW.canal,
                NEW.codigo_retiro, 'EN_PREPARACION', NEW.direccion_delivery, NEW.notas_cliente, v_resumen_items
            )
            ON CONFLICT (orden_id) DO NOTHING;

            PERFORM pg_notify(
                'preparacion_tienda',
                jsonb_build_object(
                    'tienda_id', NEW.tienda_id,
                    'sucursal_id', v_sucursal_efectiva,
                    'orden_id', NEW.id,
                    'canal', NEW.canal,
                    'codigo_retiro', NEW.codigo_retiro
                )::TEXT
            );
        END IF;

        -- Marcar flag de idempotencia sin recursión infinita
        UPDATE ordenes_pos
        SET inventario_descontado = TRUE
        WHERE id = NEW.id AND inventario_descontado = FALSE;

    -- ========================================================================
    -- CASO 2: ORDEN CANCELADA -> Devolver reservas congeladas a stock disponible
    -- ========================================================================
    ELSIF NEW.estado = 'CANCELADO' AND (TG_OP = 'UPDATE' AND OLD.estado = 'ESPERANDO_PAGO') THEN
        FOR v_reserva IN
            SELECT id, sucursal_id, producto_id, cantidad
            FROM reservas_stock
            WHERE orden_id = NEW.id AND estado = 'ACTIVA'
            FOR UPDATE
        LOOP
            UPDATE inventario_sucursal
            SET stock_reservado = GREATEST(0, stock_reservado - v_reserva.cantidad),
                stock_disponible = stock_disponible + v_reserva.cantidad,
                updated_at = NOW()
            WHERE sucursal_id = v_reserva.sucursal_id AND producto_id = v_reserva.producto_id;

            UPDATE reservas_stock
            SET estado = 'LIBERADA'
            WHERE id = v_reserva.id;
        END LOOP;

        UPDATE pagos_orden
        SET estado = 'ANULADO'
        WHERE orden_id = NEW.id AND estado = 'PENDIENTE';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_after_estado_orden_pos ON ordenes_pos;
CREATE TRIGGER trg_after_estado_orden_pos
AFTER INSERT OR UPDATE OF estado ON ordenes_pos
FOR EACH ROW
EXECUTE FUNCTION fn_after_estado_orden_pos();

-- ============================================================================
-- RPCs DE SEGURIDAD, PIN DE ADMIN, ORDEN MIXTA, ALMACÉN Y CIERRE CIEGO
-- ============================================================================

-- RPC 1: Validar PIN de Seguridad de ADMIN / JEFE / SUPERADMIN con `pgcrypto` y Auditoría
CREATE OR REPLACE FUNCTION validar_pin_seguridad_admin(
    p_usuario_id UUID,
    p_pin_plano TEXT,
    p_accion TEXT,
    p_entidad TEXT DEFAULT NULL,
    p_entidad_id UUID DEFAULT NULL,
    p_sucursal_id UUID DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user RECORD;
    v_pin_ok BOOLEAN := FALSE;
    v_audit_id UUID;
BEGIN
    SELECT * INTO v_user
    FROM usuarios_pos
    WHERE id = p_usuario_id
    FOR UPDATE;

    IF v_user.id IS NULL OR NOT v_user.activo THEN
        INSERT INTO auditoria_seguridad (usuario_id, accion, entidad, entidad_id, autorizado, motivo, metadata)
        VALUES (p_usuario_id, p_accion, p_entidad, p_entidad_id, FALSE, 'USUARIO_INEXISTENTE_O_INACTIVO', p_metadata)
        RETURNING id INTO v_audit_id;

        RETURN jsonb_build_object('success', false, 'autorizado', false, 'error', 'USUARIO_INACTIVO', 'auditoria_id', v_audit_id);
    END IF;

    -- Verificar licencia vitalicia activa de su tienda (salvo SUPERADMIN)
    IF v_user.rol <> 'SUPERADMIN' THEN
        IF NOT EXISTS (SELECT 1 FROM tiendas WHERE id = v_user.tienda_id AND activo = TRUE AND licencia_activa = TRUE) THEN
            INSERT INTO auditoria_seguridad (tienda_id, sucursal_id, usuario_id, rol_usuario, accion, entidad, entidad_id, autorizado, motivo, metadata)
            VALUES (v_user.tienda_id, COALESCE(p_sucursal_id, v_user.sucursal_id), v_user.id, v_user.rol, p_accion, p_entidad, p_entidad_id, FALSE, 'LICENCIA_TIENDA_SUSPENDIDA', p_metadata)
            RETURNING id INTO v_audit_id;

            RETURN jsonb_build_object('success', false, 'autorizado', false, 'error', 'LICENCIA_SUSPENDIDA', 'auditoria_id', v_audit_id);
        END IF;
    END IF;

    -- Validar jerarquía RBAC para acciones administrativas
    IF v_user.rol NOT IN ('ADMIN', 'JEFE', 'SUPERADMIN') THEN
        INSERT INTO auditoria_seguridad (tienda_id, sucursal_id, usuario_id, rol_usuario, accion, entidad, entidad_id, autorizado, motivo, metadata)
        VALUES (v_user.tienda_id, COALESCE(p_sucursal_id, v_user.sucursal_id), v_user.id, v_user.rol, p_accion, p_entidad, p_entidad_id, FALSE, 'ROL_SIN_PRIVILEGIOS', p_metadata)
        RETURNING id INTO v_audit_id;

        RETURN jsonb_build_object('success', false, 'autorizado', false, 'error', 'ROL_NO_AUTORIZADO', 'auditoria_id', v_audit_id);
    END IF;

    -- Bloqueo temporal anti-fuerza bruta sobre PIN
    IF v_user.bloqueado_hasta IS NOT NULL AND v_user.bloqueado_hasta > NOW() THEN
        INSERT INTO auditoria_seguridad (tienda_id, sucursal_id, usuario_id, rol_usuario, accion, entidad, entidad_id, autorizado, motivo, metadata)
        VALUES (v_user.tienda_id, COALESCE(p_sucursal_id, v_user.sucursal_id), v_user.id, v_user.rol, p_accion, p_entidad, p_entidad_id, FALSE, 'PIN_BLOQUEADO_TEMPORALMENTE', p_metadata)
        RETURNING id INTO v_audit_id;

        RETURN jsonb_build_object('success', false, 'autorizado', false, 'error', 'PIN_BLOQUEADO_TEMPORALMENTE', 'bloqueado_hasta', v_user.bloqueado_hasta);
    END IF;

    IF v_user.pin_hash IS NOT NULL AND p_pin_plano IS NOT NULL AND length(trim(p_pin_plano)) >= 4 THEN
        v_pin_ok := (v_user.pin_hash = crypt(trim(p_pin_plano), v_user.pin_hash));
    END IF;

    IF NOT v_pin_ok THEN
        UPDATE usuarios_pos
        SET intentos_pin_fallidos = intentos_pin_fallidos + 1,
            bloqueado_hasta = CASE WHEN intentos_pin_fallidos + 1 >= 5 THEN NOW() + INTERVAL '10 minutes' ELSE NULL END,
            updated_at = NOW()
        WHERE id = v_user.id;

        INSERT INTO auditoria_seguridad (tienda_id, sucursal_id, usuario_id, rol_usuario, accion, entidad, entidad_id, autorizado, motivo, metadata)
        VALUES (v_user.tienda_id, COALESCE(p_sucursal_id, v_user.sucursal_id), v_user.id, v_user.rol, p_accion, p_entidad, p_entidad_id, FALSE, 'PIN_INCORRECTO', p_metadata)
        RETURNING id INTO v_audit_id;

        RETURN jsonb_build_object('success', false, 'autorizado', false, 'error', 'PIN_INCORRECTO', 'auditoria_id', v_audit_id);
    END IF;

    -- PIN válido: resetear contador de fallos y dejar constancia en auditoria_seguridad
    UPDATE usuarios_pos
    SET intentos_pin_fallidos = 0,
        bloqueado_hasta = NULL,
        ultimo_acceso_at = NOW()
    WHERE id = v_user.id;

    INSERT INTO auditoria_seguridad (tienda_id, sucursal_id, usuario_id, rol_usuario, accion, entidad, entidad_id, autorizado, motivo, metadata)
    VALUES (v_user.tienda_id, COALESCE(p_sucursal_id, v_user.sucursal_id), v_user.id, v_user.rol, p_accion, p_entidad, p_entidad_id, TRUE, 'PIN_VALIDADO_OK', p_metadata)
    RETURNING id INTO v_audit_id;

    RETURN jsonb_build_object(
        'success', true,
        'autorizado', true,
        'auditoria_id', v_audit_id,
        'usuario_id', v_user.id,
        'rol', v_user.rol,
        'tienda_id', v_user.tienda_id
    );
END;
$$;

-- RPC 2: Login de Usuario POS / Almacén / Jefe / Cliente (con validación de licencia vitalicia)
CREATE OR REPLACE FUNCTION login_usuario_ecosistema(
    p_tienda_slug TEXT,
    p_username TEXT,
    p_credencial TEXT -- Password o PIN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_tienda RECORD;
    v_user RECORD;
    v_ok BOOLEAN := FALSE;
BEGIN
    IF p_tienda_slug IS NOT NULL AND trim(p_tienda_slug) <> '' THEN
        SELECT * INTO v_tienda
        FROM tiendas
        WHERE slug = lower(trim(p_tienda_slug));

        IF v_tienda.id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'TIENDA_NO_EXISTE');
        END IF;

        IF NOT v_tienda.activo OR NOT v_tienda.licencia_activa THEN
            RETURN jsonb_build_object('success', false, 'error', 'LICENCIA_TIENDA_INACTIVA', 'motivo', v_tienda.licencia_suspendida_motivo);
        END IF;

        SELECT * INTO v_user
        FROM usuarios_pos
        WHERE tienda_id = v_tienda.id
          AND lower(username) = lower(trim(p_username))
          AND activo = TRUE;
    ELSE
        -- Búsqueda para SUPERADMIN global
        SELECT * INTO v_user
        FROM usuarios_pos
        WHERE rol = 'SUPERADMIN'
          AND lower(username) = lower(trim(p_username))
          AND activo = TRUE;
    END IF;

    IF v_user.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'CREDENCIALES_INVALIDAS');
    END IF;

    IF v_user.bloqueado_hasta IS NOT NULL AND v_user.bloqueado_hasta > NOW() THEN
        RETURN jsonb_build_object('success', false, 'error', 'USUARIO_BLOQUEADO_TEMPORALMENTE', 'bloqueado_hasta', v_user.bloqueado_hasta);
    END IF;

    IF v_user.password_hash IS NOT NULL AND v_user.password_hash = crypt(p_credencial, v_user.password_hash) THEN
        v_ok := TRUE;
    ELSIF v_user.pin_hash IS NOT NULL AND v_user.pin_hash = crypt(p_credencial, v_user.pin_hash) THEN
        v_ok := TRUE;
    END IF;

    IF NOT v_ok THEN
        UPDATE usuarios_pos
        SET intentos_pin_fallidos = intentos_pin_fallidos + 1,
            bloqueado_hasta = CASE WHEN intentos_pin_fallidos + 1 >= 5 THEN NOW() + INTERVAL '10 minutes' ELSE NULL END
        WHERE id = v_user.id;
        RETURN jsonb_build_object('success', false, 'error', 'CREDENCIALES_INVALIDAS');
    END IF;

    UPDATE usuarios_pos
    SET intentos_pin_fallidos = 0,
        bloqueado_hasta = NULL,
        ultimo_acceso_at = NOW()
    WHERE id = v_user.id;

    RETURN jsonb_build_object(
        'success', true,
        'usuario', jsonb_build_object(
            'id', v_user.id,
            'tienda_id', v_user.tienda_id,
            'sucursal_id', v_user.sucursal_id,
            'almacen_id', v_user.almacen_id,
            'username', v_user.username,
            'nombre_completo', v_user.nombre_completo,
            'rol', v_user.rol,
            'saldo_favor_usd', v_user.saldo_favor_usd
        ),
        'tasa_activa', CASE WHEN v_user.tienda_id IS NOT NULL THEN obtener_tasa_activa(v_user.tienda_id) ELSE 1 END
    );
END;
$$;

-- RPC 3: Crear o Editar Usuario con validación de PIN de ADMIN / JEFE
CREATE OR REPLACE FUNCTION gestionar_usuario_con_pin(
    p_autorizador_id UUID,
    p_pin_autorizador TEXT,
    p_tienda_id UUID,
    p_username TEXT,
    p_nombre_completo TEXT,
    p_rol TEXT,
    p_password_plano TEXT DEFAULT NULL,
    p_pin_nuevo_plano TEXT DEFAULT NULL,
    p_sucursal_id UUID DEFAULT NULL,
    p_almacen_id UUID DEFAULT NULL,
    p_email TEXT DEFAULT NULL,
    p_telefono TEXT DEFAULT NULL,
    p_usuario_editar_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_val JSONB;
    v_autorizador RECORD;
    v_target_id UUID;
BEGIN
    v_val := validar_pin_seguridad_admin(
        p_autorizador_id, p_pin_autorizador,
        CASE WHEN p_usuario_editar_id IS NULL THEN 'CREAR_USUARIO_POS' ELSE 'EDITAR_USUARIO_POS' END,
        'usuarios_pos', p_usuario_editar_id, p_sucursal_id,
        jsonb_build_object('username_objetivo', p_username, 'rol_objetivo', p_rol)
    );

    IF NOT COALESCE((v_val->>'autorizado')::BOOLEAN, FALSE) THEN
        RETURN v_val;
    END IF;

    SELECT * INTO v_autorizador FROM usuarios_pos WHERE id = p_autorizador_id;

    -- Un ADMIN no puede escalar privilegios creando un JEFE o SUPERADMIN ni operar otra tienda
    IF v_autorizador.rol = 'ADMIN' AND (p_rol IN ('JEFE', 'SUPERADMIN') OR v_autorizador.tienda_id <> p_tienda_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'ESCALACION_DE_PRIVILEGIOS_DENEGADA');
    END IF;

    IF v_autorizador.rol = 'JEFE' AND (p_rol = 'SUPERADMIN' OR v_autorizador.tienda_id <> p_tienda_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'OPERACION_FUERA_DE_TIENDA');
    END IF;

    IF p_usuario_editar_id IS NULL THEN
        INSERT INTO usuarios_pos (
            tienda_id, sucursal_id, almacen_id, username, nombre_completo, email, telefono, rol,
            password_hash, pin_hash
        ) VALUES (
            p_tienda_id, p_sucursal_id, p_almacen_id, lower(trim(p_username)), trim(p_nombre_completo),
            p_email, p_telefono, p_rol,
            CASE WHEN p_password_plano IS NOT NULL AND p_password_plano <> '' THEN crypt(p_password_plano, gen_salt('bf', 10)) ELSE NULL END,
            CASE WHEN p_pin_nuevo_plano IS NOT NULL AND p_pin_nuevo_plano <> '' THEN crypt(trim(p_pin_nuevo_plano), gen_salt('bf', 10)) ELSE NULL END
        )
        RETURNING id INTO v_target_id;
    ELSE
        UPDATE usuarios_pos
        SET sucursal_id = COALESCE(p_sucursal_id, sucursal_id),
            almacen_id = COALESCE(p_almacen_id, almacen_id),
            nombre_completo = COALESCE(NULLIF(trim(p_nombre_completo), ''), nombre_completo),
            email = COALESCE(p_email, email),
            telefono = COALESCE(p_telefono, telefono),
            rol = COALESCE(p_rol, rol),
            password_hash = CASE WHEN p_password_plano IS NOT NULL AND p_password_plano <> '' THEN crypt(p_password_plano, gen_salt('bf', 10)) ELSE password_hash END,
            pin_hash = CASE WHEN p_pin_nuevo_plano IS NOT NULL AND p_pin_nuevo_plano <> '' THEN crypt(trim(p_pin_nuevo_plano), gen_salt('bf', 10)) ELSE pin_hash END,
            updated_at = NOW()
        WHERE id = p_usuario_editar_id AND tienda_id = p_tienda_id
        RETURNING id INTO v_target_id;
    END IF;

    RETURN jsonb_build_object('success', true, 'usuario_id', v_target_id, 'auditoria_id', v_val->>'auditoria_id');
END;
$$;

-- RPC 4: Control Global de Licencias Vitalicias por SUPERADMIN
CREATE OR REPLACE FUNCTION superadmin_gestionar_licencia_vitalicia(
    p_superadmin_id UUID,
    p_pin_superadmin TEXT,
    p_tienda_id UUID,
    p_licencia_activa BOOLEAN,
    p_motivo TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_val JSONB;
    v_rol TEXT;
BEGIN
    SELECT rol INTO v_rol FROM usuarios_pos WHERE id = p_superadmin_id;
    IF v_rol IS DISTINCT FROM 'SUPERADMIN' THEN
        RETURN jsonb_build_object('success', false, 'error', 'SOLO_SUPERADMIN');
    END IF;

    v_val := validar_pin_seguridad_admin(
        p_superadmin_id, p_pin_superadmin, 'GESTIONAR_LICENCIA_VITALICIA',
        'tiendas', p_tienda_id, NULL,
        jsonb_build_object('licencia_activa', p_licencia_activa, 'motivo', p_motivo)
    );

    IF NOT COALESCE((v_val->>'autorizado')::BOOLEAN, FALSE) THEN
        RETURN v_val;
    END IF;

    UPDATE tiendas
    SET licencia_activa = p_licencia_activa,
        activo = p_licencia_activa,
        licencia_suspendida_motivo = CASE WHEN p_licencia_activa THEN NULL ELSE p_motivo END,
        updated_at = NOW()
    WHERE id = p_tienda_id;

    RETURN jsonb_build_object('success', true, 'tienda_id', p_tienda_id, 'licencia_activa', p_licencia_activa);
END;
$$;

-- RPC 5: Edición Crítica de Precio/Stock en Sucursal Autorizada con PIN de ADMIN
CREATE OR REPLACE FUNCTION editar_stock_precio_con_pin(
    p_admin_id UUID,
    p_pin_admin TEXT,
    p_tienda_id UUID,
    p_sucursal_id UUID,
    p_producto_id UUID,
    p_nuevo_precio_usd NUMERIC DEFAULT NULL,
    p_nuevo_costo_usd NUMERIC DEFAULT NULL,
    p_nuevo_stock_disponible NUMERIC DEFAULT NULL,
    p_motivo TEXT DEFAULT 'Ajuste administrativo con PIN'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_val JSONB;
    v_stock_anterior NUMERIC(15,3) := 0;
BEGIN
    v_val := validar_pin_seguridad_admin(
        p_admin_id, p_pin_admin, 'EDITAR_STOCK_O_PRECIO',
        'productos', p_producto_id, p_sucursal_id,
        jsonb_build_object(
            'nuevo_precio_usd', p_nuevo_precio_usd,
            'nuevo_costo_usd', p_nuevo_costo_usd,
            'nuevo_stock_disponible', p_nuevo_stock_disponible,
            'motivo', p_motivo
        )
    );

    IF NOT COALESCE((v_val->>'autorizado')::BOOLEAN, FALSE) THEN
        RETURN v_val;
    END IF;

    IF p_nuevo_precio_usd IS NOT NULL OR p_nuevo_costo_usd IS NOT NULL THEN
        UPDATE productos
        SET precio_venta_usd = COALESCE(p_nuevo_precio_usd, precio_venta_usd),
            costo_usd = COALESCE(p_nuevo_costo_usd, costo_usd),
            updated_at = NOW()
        WHERE id = p_producto_id AND tienda_id = p_tienda_id;
    END IF;

    IF p_nuevo_stock_disponible IS NOT NULL THEN
        SELECT COALESCE(stock_disponible, 0) INTO v_stock_anterior
        FROM inventario_sucursal
        WHERE sucursal_id = p_sucursal_id AND producto_id = p_producto_id
        FOR UPDATE;

        INSERT INTO inventario_sucursal (tienda_id, sucursal_id, producto_id, stock_disponible, updated_at)
        VALUES (p_tienda_id, p_sucursal_id, p_producto_id, p_nuevo_stock_disponible, NOW())
        ON CONFLICT (sucursal_id, producto_id)
        DO UPDATE SET stock_disponible = EXCLUDED.stock_disponible, updated_at = NOW();

        INSERT INTO kardex_inventario (
            tienda_id, sucursal_id, producto_id, usuario_id, tipo_operacion,
            cantidad, stock_antes, stock_despues, detalle
        ) VALUES (
            p_tienda_id, p_sucursal_id, p_producto_id, p_admin_id, 'AJUSTE_ADMIN',
            (p_nuevo_stock_disponible - v_stock_anterior), v_stock_anterior, p_nuevo_stock_disponible, p_motivo
        );
    END IF;

    RETURN jsonb_build_object('success', true, 'auditoria_id', v_val->>'auditoria_id');
END;
$$;

-- RPC 6: Autorizar Salida / Transferencia de Almacén hacia Sucursal con PIN de ADMIN
CREATE OR REPLACE FUNCTION autorizar_salida_almacen_con_pin(
    p_usuario_almacen_id UUID,
    p_admin_id UUID,
    p_pin_admin TEXT,
    p_tienda_id UUID,
    p_almacen_id UUID,
    p_sucursal_destino_id UUID,
    p_producto_id UUID,
    p_cantidad NUMERIC,
    p_observaciones TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_val JSONB;
    v_costo NUMERIC(15,4);
    v_mov_id UUID;
BEGIN
    v_val := validar_pin_seguridad_admin(
        p_admin_id, p_pin_admin, 'AUTORIZAR_SALIDA_ALMACEN',
        'almacenes', p_almacen_id, p_sucursal_destino_id,
        jsonb_build_object('producto_id', p_producto_id, 'cantidad', p_cantidad)
    );

    IF NOT COALESCE((v_val->>'autorizado')::BOOLEAN, FALSE) THEN
        RETURN v_val;
    END IF;

    SELECT costo_usd INTO v_costo FROM productos WHERE id = p_producto_id AND tienda_id = p_tienda_id;

    INSERT INTO movimientos_almacen (
        tienda_id, almacen_id, producto_id, tipo_movimiento, sucursal_destino_id,
        cantidad, costo_unitario_usd, usuario_almacen_id, autorizado_por_admin_id,
        auditoria_id, observaciones
    ) VALUES (
        p_tienda_id, p_almacen_id, p_producto_id, 'SALIDA_A_SUCURSAL', p_sucursal_destino_id,
        p_cantidad, COALESCE(v_costo, 0), p_usuario_almacen_id, p_admin_id,
        (v_val->>'auditoria_id')::UUID, p_observaciones
    )
    RETURNING id INTO v_mov_id;

    RETURN jsonb_build_object(
        'success', true,
        'movimiento_id', v_mov_id,
        'auditoria_id', v_val->>'auditoria_id'
    );
END;
$$;

-- RPC 7: Crear Orden Completa con Pago Mixto + Reserva 5 Min + Enlace Exacto al Vigilante
CREATE OR REPLACE FUNCTION crear_orden_pago_mixto(
    p_tienda_id UUID,
    p_sucursal_id UUID,
    p_canal TEXT, -- 'POS_CAJA' | 'APP_RETIRO_SIN_COLA' | 'APP_DELIVERY'
    p_items JSONB, -- [{ "producto_id": "...", "cantidad": 2 }]
    p_pagos JSONB, -- [{ "metodo_pago": "EFECTIVO_USD", "moneda": "USD", "monto": 10 }, { "metodo_pago": "PAGO_MOVIL", "moneda": "BS", "monto": 250.50 }]
    p_usuario_cajero_id UUID DEFAULT NULL,
    p_cliente_id UUID DEFAULT NULL,
    p_metodo_vuelto TEXT DEFAULT 'NINGUNO',
    p_vuelto_usd NUMERIC DEFAULT 0,
    p_vuelto_bs NUMERIC DEFAULT 0,
    p_referencia_vuelto TEXT DEFAULT NULL,
    p_telefono_vuelto TEXT DEFAULT NULL,
    p_direccion_delivery TEXT DEFAULT NULL,
    p_notas_cliente TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_tasa NUMERIC(15,4);
    v_subtotal_usd NUMERIC(15,2) := 0;
    v_delivery_usd NUMERIC(15,2) := 0;
    v_total_usd NUMERIC(15,2) := 0;
    v_total_bs NUMERIC(15,2) := 0;
    v_pagado_usd NUMERIC(15,2) := 0;
    v_monto_pago_movil_bs NUMERIC(15,2) := 0;
    v_requiere_vigilante BOOLEAN := FALSE;
    v_congelar_stock BOOLEAN := FALSE;
    v_orden_id UUID;
    v_orden_final RECORD;
    v_item JSONB;
    v_pago JSONB;
    v_prod RECORD;
    v_inv RECORD;
    v_cant NUMERIC(15,3);
    v_monto_pago NUMERIC(15,2);
    v_eq_usd NUMERIC(15,2);
    v_eq_bs NUMERIC(15,2);
    v_saldo_cliente NUMERIC(15,2);
BEGIN
    -- 1. Liberar reservas vencidas (> 5 minutos) antes de verificar disponibilidad
    PERFORM liberar_reservas_expiradas(p_sucursal_id);

    -- 2. Validar licencia activa de la tienda
    IF NOT EXISTS (SELECT 1 FROM tiendas WHERE id = p_tienda_id AND activo = TRUE AND licencia_activa = TRUE) THEN
        RETURN jsonb_build_object('success', false, 'error', 'TIENDA_SIN_LICENCIA_ACTIVA');
    END IF;

    IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'ORDEN_SIN_PRODUCTOS');
    END IF;

    -- 3. Obtener tasa BCV / personalizada vigente
    v_tasa := obtener_tasa_activa(p_tienda_id);

    IF p_canal = 'APP_DELIVERY' THEN
        SELECT COALESCE(costo_delivery_usd, 0) INTO v_delivery_usd
        FROM sucursales WHERE id = p_sucursal_id AND tienda_id = p_tienda_id;
    END IF;

    -- 4. Pre-calcular subtotal_usd y bloquear filas de inventario_sucursal
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_cant := (v_item->>'cantidad')::NUMERIC;
        IF v_cant IS NULL OR v_cant <= 0 THEN
            RAISE EXCEPTION 'Cantidad inválida en ítem de orden';
        END IF;

        SELECT * INTO v_prod
        FROM productos
        WHERE id = (v_item->>'producto_id')::UUID
          AND tienda_id = p_tienda_id
          AND activo = TRUE;

        IF v_prod.id IS NULL THEN
            RAISE EXCEPTION 'Producto % no encontrado o inactivo', (v_item->>'producto_id');
        END IF;

        SELECT * INTO v_inv
        FROM inventario_sucursal
        WHERE sucursal_id = p_sucursal_id AND producto_id = v_prod.id
        FOR UPDATE;

        IF v_inv.id IS NULL OR v_inv.stock_disponible < v_cant THEN
            RAISE EXCEPTION 'Stock insuficiente para "%" (disponible: %, requerido: %)',
                v_prod.nombre, COALESCE(v_inv.stock_disponible, 0), v_cant;
        END IF;

        v_subtotal_usd := v_subtotal_usd + ROUND(v_cant * v_prod.precio_venta_usd, 2);
    END LOOP;

    v_total_usd := ROUND(v_subtotal_usd + v_delivery_usd, 2);
    v_total_bs := ROUND(v_total_usd * v_tasa, 2);

    -- 5. Analizar tramos del Pago Mixto y aislar el monto exacto en Bs asignado a PAGO_MOVIL
    FOR v_pago IN SELECT * FROM jsonb_array_elements(p_pagos)
    LOOP
        v_monto_pago := ROUND((v_pago->>'monto')::NUMERIC, 2);
        IF v_monto_pago <= 0 THEN
            RAISE EXCEPTION 'El monto de cada método de pago debe ser mayor a cero';
        END IF;

        IF upper(v_pago->>'moneda') = 'USD' THEN
            v_eq_usd := v_monto_pago;
            v_eq_bs := ROUND(v_monto_pago * v_tasa, 2);
        ELSE
            v_eq_bs := v_monto_pago;
            v_eq_usd := ROUND(v_monto_pago / v_tasa, 2);
        END IF;

        IF (v_pago->>'metodo_pago') = 'PAGO_MOVIL' THEN
            v_monto_pago_movil_bs := ROUND(v_monto_pago_movil_bs + v_eq_bs, 2);
            v_requiere_vigilante := TRUE;
        ELSIF (v_pago->>'metodo_pago') = 'SALDO_FAVOR_CLIENTE' THEN
            IF p_cliente_id IS NULL THEN
                RAISE EXCEPTION 'Se requiere cliente autenticado para pagar con saldo a favor';
            END IF;
            SELECT saldo_favor_usd INTO v_saldo_cliente FROM usuarios_pos WHERE id = p_cliente_id;
            IF COALESCE(v_saldo_cliente, 0) < v_eq_usd THEN
                RAISE EXCEPTION 'Saldo a favor insuficiente (disponible: $%, requerido: $%)', COALESCE(v_saldo_cliente, 0), v_eq_usd;
            END IF;
        END IF;

        v_pagado_usd := ROUND(v_pagado_usd + v_eq_usd, 2);
    END LOOP;

    -- Tolerancia de redondeo cambiario de $0.03 USD
    IF (v_pagado_usd + 0.03) < v_total_usd THEN
        RAISE EXCEPTION 'Pago insuficiente: total orden $% USD, suma de pagos $% USD', v_total_usd, v_pagado_usd;
    END IF;

    -- Si la orden espera conciliación bancaria (o viene de App Cliente esperando pago), congelamos stock 5 min
    v_congelar_stock := v_requiere_vigilante;

    -- 6. Insertar cabecera en `ordenes_pos` EN ESTADO INICIAL 'ESPERANDO_PAGO'
    -- (`monto_bs` guarda exactamente el saldo en Bs que debe conciliar el Vigilante)
    INSERT INTO ordenes_pos (
        tienda_id, sucursal_id, usuario_cajero_id, cliente_id, cajero_id,
        canal, tasa_cambio_aplicada, subtotal_usd, costo_delivery_usd,
        total_usd, total_bs, monto_bs,
        vuelto_usd, vuelto_bs, metodo_vuelto, referencia_vuelto, telefono_vuelto,
        direccion_delivery, notas_cliente, estado, estado_entrega
    ) VALUES (
        p_tienda_id, p_sucursal_id, p_usuario_cajero_id, p_cliente_id,
        COALESCE(p_usuario_cajero_id::TEXT, 'app_cliente'),
        p_canal, v_tasa, v_subtotal_usd, v_delivery_usd,
        v_total_usd, v_total_bs, v_monto_pago_movil_bs,
        ROUND(COALESCE(p_vuelto_usd, 0), 2), ROUND(COALESCE(p_vuelto_bs, 0), 2),
        COALESCE(p_metodo_vuelto, 'NINGUNO'), p_referencia_vuelto, p_telefono_vuelto,
        p_direccion_delivery, p_notas_cliente,
        'ESPERANDO_PAGO', 'ESPERANDO_PAGO'
    )
    RETURNING id INTO v_orden_id;

    -- 7. Insertar `orden_items` y (si espera Pago Móvil) congelar reserva por 5 minutos
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_cant := (v_item->>'cantidad')::NUMERIC;
        SELECT * INTO v_prod FROM productos WHERE id = (v_item->>'producto_id')::UUID;

        INSERT INTO orden_items (
            orden_id, tienda_id, producto_id, despachador_id,
            cantidad, costo_unitario_usd, precio_unitario_usd
        ) VALUES (
            v_orden_id, p_tienda_id, v_prod.id, v_prod.despachador_id,
            v_cant, v_prod.costo_usd, v_prod.precio_venta_usd
        );

        IF v_congelar_stock THEN
            UPDATE inventario_sucursal
            SET stock_disponible = stock_disponible - v_cant,
                stock_reservado = stock_reservado + v_cant,
                updated_at = NOW()
            WHERE sucursal_id = p_sucursal_id AND producto_id = v_prod.id;

            INSERT INTO reservas_stock (
                tienda_id, sucursal_id, orden_id, producto_id, cliente_id, cantidad, estado, expires_at
            ) VALUES (
                p_tienda_id, p_sucursal_id, v_orden_id, v_prod.id, p_cliente_id, v_cant, 'ACTIVA', NOW() + INTERVAL '5 minutes'
            );
        END IF;
    END LOOP;

    -- 8. Insertar desglose en `pagos_orden`
    FOR v_pago IN SELECT * FROM jsonb_array_elements(p_pagos)
    LOOP
        v_monto_pago := ROUND((v_pago->>'monto')::NUMERIC, 2);
        IF upper(v_pago->>'moneda') = 'USD' THEN
            v_eq_usd := v_monto_pago;
            v_eq_bs := ROUND(v_monto_pago * v_tasa, 2);
        ELSE
            v_eq_bs := v_monto_pago;
            v_eq_usd := ROUND(v_monto_pago / v_tasa, 2);
        END IF;

        INSERT INTO pagos_orden (
            orden_id, tienda_id, metodo_pago, moneda, monto_original,
            tasa_cambio, monto_equivalente_usd, monto_equivalente_bs,
            referencia, estado
        ) VALUES (
            v_orden_id, p_tienda_id, (v_pago->>'metodo_pago'), upper(v_pago->>'moneda'), v_monto_pago,
            v_tasa, v_eq_usd, v_eq_bs,
            v_pago->>'referencia',
            CASE WHEN (v_pago->>'metodo_pago') = 'PAGO_MOVIL' THEN 'PENDIENTE' ELSE 'CONFIRMADO' END
        );
    END LOOP;

    -- 9. Si NO requiere esperar al Vigilante (ej. efectivo / punto en caja), aprobar en el acto
    --    Esto dispara automáticamente los Triggers `trg_before_estado_orden_pos` y `trg_after_estado_orden_pos`
    IF NOT v_requiere_vigilante THEN
        IF p_canal IN ('APP_RETIRO_SIN_COLA', 'APP_DELIVERY') AND p_usuario_cajero_id IS NULL THEN
            -- En App Cliente sin cajero, solo SALDO_FAVOR_CLIENTE cubre el 100% sin Vigilante
            IF EXISTS (
                SELECT 1 FROM pagos_orden
                WHERE orden_id = v_orden_id AND metodo_pago <> 'SALDO_FAVOR_CLIENTE'
            ) THEN
                RAISE EXCEPTION 'Los pedidos desde la App Cliente requieren Pago Móvil verificado o Saldo a Favor';
            END IF;
        END IF;

        UPDATE ordenes_pos
        SET estado = 'APROBADO',
            approved_at = NOW()
        WHERE id = v_orden_id;
    END IF;

    SELECT * INTO v_orden_final FROM ordenes_pos WHERE id = v_orden_id;

    RETURN jsonb_build_object(
        'success', true,
        'orden_id', v_orden_final.id,
        'estado', v_orden_final.estado,
        'tasa_aplicada', v_orden_final.tasa_cambio_aplicada,
        'total_usd', v_orden_final.total_usd,
        'total_bs', v_orden_final.total_bs,
        'monto_bs_vigilante', v_orden_final.monto_bs,
        'codigo_retiro', v_orden_final.codigo_retiro,
        'reserva_expira_en', CASE WHEN v_congelar_stock THEN (NOW() + INTERVAL '5 minutes') ELSE NULL END
    );
END;
$$;

-- RPC 8 y 9: Actualizar `procesar_pago_movil` y `reclamar_pago_por_referencia` (Compatibilidad Total + Pagos Mixtos + Licencia)
CREATE OR REPLACE FUNCTION procesar_pago_movil(
    p_secret_key TEXT,
    p_tienda_slug TEXT,
    p_banco TEXT,
    p_monto_bs NUMERIC,
    p_referencia_completa TEXT,
    p_ultimos_4 TEXT,
    p_telefono_origen TEXT DEFAULT NULL,
    p_fecha_correo TIMESTAMPTZ DEFAULT NOW(),
    p_raw_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_secret_valido TEXT;
    v_tienda_id UUID;
    v_pago_id UUID;
    v_ordenes_candidatas UUID[];
    v_orden_id_a_aprobar UUID;
    v_cantidad_candidatas INT;
BEGIN
    SELECT valor INTO v_secret_valido FROM vigilante_config WHERE clave = 'VIGILANTE_SECRET_KEY';
    IF v_secret_valido IS NULL OR p_secret_key <> v_secret_valido THEN
        RETURN jsonb_build_object('success', false, 'error', 'UNAUTHORIZED_SECRET_KEY', 'status', 'RECHAZADO');
    END IF;

    SELECT id INTO v_tienda_id
    FROM tiendas
    WHERE slug = lower(trim(p_tienda_slug))
      AND activo = TRUE
      AND licencia_activa = TRUE;

    IF v_tienda_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'TIENDA_NO_ENCONTRADA_O_SIN_LICENCIA', 'slug', p_tienda_slug, 'status', 'RECHAZADO');
    END IF;

    INSERT INTO pagos_recibidos (
        tienda_id, banco_origen, monto_bs, referencia_completa,
        ultimos_4, telefono_origen, fecha_correo, estado, raw_payload
    ) VALUES (
        v_tienda_id, trim(p_banco), p_monto_bs, nullif(trim(p_referencia_completa), ''),
        trim(p_ultimos_4), nullif(trim(p_telefono_origen), ''), coalesce(p_fecha_correo, now()),
        'DISPONIBLE', p_raw_payload
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_pago_id;

    IF v_pago_id IS NULL THEN
        RETURN jsonb_build_object('success', true, 'status', 'DUPLICADO', 'message', 'El pago ya se encontraba registrado');
    END IF;

    -- Conciliar contra órdenes cuyo tramo PAGO_MOVIL (`ordenes_pos.monto_bs`) coincida exactamente
    SELECT coalesce(array_agg(id), ARRAY[]::UUID[])
    INTO v_ordenes_candidatas
    FROM (
        SELECT id FROM ordenes_pos
        WHERE tienda_id = v_tienda_id
          AND estado = 'ESPERANDO_PAGO'
          AND monto_bs > 0
          AND monto_bs = p_monto_bs
          AND created_at >= (NOW() - INTERVAL '15 minutes')
        ORDER BY created_at ASC
        FOR UPDATE SKIP LOCKED
    ) sub;

    v_cantidad_candidatas := coalesce(array_length(v_ordenes_candidatas, 1), 0);

    IF v_cantidad_candidatas = 1 THEN
        v_orden_id_a_aprobar := v_ordenes_candidatas[1];

        -- Este UPDATE dispara automáticamente el Trigger Atómico Post-Aprobación (Pilar 4)
        UPDATE ordenes_pos
        SET estado = 'APROBADO',
            pago_id = v_pago_id,
            referencia_ultimos_4 = p_ultimos_4,
            approved_at = NOW()
        WHERE id = v_orden_id_a_aprobar;

        UPDATE pagos_recibidos
        SET estado = 'USADO',
            orden_id = v_orden_id_a_aprobar
        WHERE id = v_pago_id;

        RETURN jsonb_build_object(
            'success', true,
            'status', 'CONCILIADO_AUTOMATICO',
            'orden_id', v_orden_id_a_aprobar,
            'pago_id', v_pago_id,
            'monto_bs', p_monto_bs,
            'ultimos_4', p_ultimos_4
        );
    ELSE
        RETURN jsonb_build_object(
            'success', true,
            'status', 'DISPONIBLE_REQUIERE_REF',
            'pago_id', v_pago_id,
            'coincidencias_abiertas', v_cantidad_candidatas,
            'monto_bs', p_monto_bs,
            'ultimos_4', p_ultimos_4
        );
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION reclamar_pago_por_referencia(
    p_orden_id UUID,
    p_ultimos_4 TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_orden RECORD;
    v_pago_id UUID;
    v_clean_4 TEXT;
    v_max_intentos CONSTANT INT := 5;
BEGIN
    v_clean_4 := regexp_replace(COALESCE(p_ultimos_4, ''), '\D', '', 'g');
    IF length(v_clean_4) <> 4 THEN
        RETURN jsonb_build_object('success', false, 'status', 'FORMATO_INVALIDO', 'mensaje', 'Debe indicar exactamente 4 dígitos');
    END IF;

    SELECT id, tienda_id, monto_bs, estado, pago_id, intentos_reclamo, codigo_retiro
    INTO v_orden
    FROM ordenes_pos
    WHERE id = p_orden_id
    FOR UPDATE;

    IF v_orden.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'status', 'ORDEN_NO_EXISTE');
    END IF;

    IF v_orden.estado = 'APROBADO' THEN
        RETURN jsonb_build_object('success', true, 'status', 'YA_APROBADA', 'pago_id', v_orden.pago_id, 'codigo_retiro', v_orden.codigo_retiro);
    END IF;

    IF v_orden.estado <> 'ESPERANDO_PAGO' OR v_orden.monto_bs <= 0 THEN
        RETURN jsonb_build_object('success', false, 'status', 'ESTADO_INVALIDO', 'estado', v_orden.estado);
    END IF;

    IF COALESCE(v_orden.intentos_reclamo, 0) >= v_max_intentos THEN
        RETURN jsonb_build_object('success', false, 'status', 'BLOQUEADO_POR_INTENTOS', 'mensaje', 'Límite de intentos alcanzado por seguridad.');
    END IF;

    UPDATE ordenes_pos
    SET intentos_reclamo = COALESCE(intentos_reclamo, 0) + 1
    WHERE id = v_orden.id;

    SELECT id INTO v_pago_id
    FROM pagos_recibidos
    WHERE tienda_id = v_orden.tienda_id
      AND estado = 'DISPONIBLE'
      AND monto_bs = v_orden.monto_bs
      AND ultimos_4 = v_clean_4
      AND fecha_correo >= (NOW() - INTERVAL '24 hours')
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_pago_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'status', 'NO_ENCONTRADO',
            'intentos_restantes', v_max_intentos - (COALESCE(v_orden.intentos_reclamo, 0) + 1)
        );
    END IF;

    -- Dispara Trigger Post-Aprobación (descuento de stock, kardex, código de retiro y Realtime)
    UPDATE ordenes_pos
    SET estado = 'APROBADO',
        pago_id = v_pago_id,
        referencia_ultimos_4 = v_clean_4,
        approved_at = NOW()
    WHERE id = v_orden.id
    RETURNING codigo_retiro INTO v_orden.codigo_retiro;

    UPDATE pagos_recibidos
    SET estado = 'USADO',
        orden_id = v_orden.id
    WHERE id = v_pago_id;

    RETURN jsonb_build_object(
        'success', true,
        'status', 'APROBADO',
        'orden_id', v_orden.id,
        'pago_id', v_pago_id,
        'codigo_retiro', v_orden.codigo_retiro
    );
END;
$$;

-- RPC 10: CIERRE DE CAJA CIEGO (Anti-Robo Hormiga — Pilar 5)
CREATE OR REPLACE FUNCTION ejecutar_cierre_caja_ciego(
    p_tienda_id UUID,
    p_sucursal_id UUID,
    p_cajero_id UUID,
    p_declarado_efectivo_usd NUMERIC,
    p_declarado_efectivo_bs NUMERIC,
    p_declarado_punto_bs NUMERIC,
    p_fondo_apertura_usd NUMERIC DEFAULT 0,
    p_fondo_apertura_bs NUMERIC DEFAULT 0,
    p_turno_inicio TIMESTAMPTZ DEFAULT NULL,
    p_observaciones_cajero TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_cajero RECORD;
    v_tasa NUMERIC(15,4);
    v_inicio_real TIMESTAMPTZ;
    v_cobros_ef_usd NUMERIC(15,2) := 0;
    v_cobros_ef_bs NUMERIC(15,2) := 0;
    v_cobros_punto_bs NUMERIC(15,2) := 0;
    v_cobros_pm_bs NUMERIC(15,2) := 0;
    v_cobros_zelle_usd NUMERIC(15,2) := 0;
    v_cobros_transf_bs NUMERIC(15,2) := 0;
    v_vueltos_ef_usd NUMERIC(15,2) := 0;
    v_vueltos_ef_bs NUMERIC(15,2) := 0;
    v_esperado_ef_usd NUMERIC(15,2);
    v_esperado_ef_bs NUMERIC(15,2);
    v_esperado_punto_bs NUMERIC(15,2);
    v_diff_ef_usd NUMERIC(15,2);
    v_diff_ef_bs NUMERIC(15,2);
    v_diff_punto_bs NUMERIC(15,2);
    v_descuadre_usd NUMERIC(15,2);
    v_descuadre_bs NUMERIC(15,2);
    v_tickets INT := 0;
    v_ventas_usd NUMERIC(15,2) := 0;
    v_estado_arqueo TEXT;
    v_cierre_id UUID;
BEGIN
    SELECT * INTO v_cajero
    FROM usuarios_pos
    WHERE id = p_cajero_id AND tienda_id = p_tienda_id AND activo = TRUE;

    IF v_cajero.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'CAJERO_INVALIDO');
    END IF;

    v_tasa := obtener_tasa_activa(p_tienda_id);
    v_inicio_real := COALESCE(p_turno_inicio, CURRENT_DATE::TIMESTAMPTZ);

    -- Calcular cobros por método de todas las órdenes aprobadas y aún no cerradas del cajero en la sucursal
    SELECT
        COALESCE(SUM(CASE WHEN po.metodo_pago = 'EFECTIVO_USD' THEN po.monto_original ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN po.metodo_pago = 'EFECTIVO_BS' THEN po.monto_original ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN po.metodo_pago = 'PUNTO_VENTA' THEN po.monto_original ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN po.metodo_pago = 'PAGO_MOVIL' THEN po.monto_original ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN po.metodo_pago = 'ZELLE' THEN po.monto_original ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN po.metodo_pago = 'TRANSFERENCIA_BS' THEN po.monto_original ELSE 0 END), 0)
    INTO
        v_cobros_ef_usd, v_cobros_ef_bs, v_cobros_punto_bs,
        v_cobros_pm_bs, v_cobros_zelle_usd, v_cobros_transf_bs
    FROM ordenes_pos o
    JOIN pagos_orden po ON po.orden_id = o.id AND po.estado = 'CONFIRMADO'
    WHERE o.tienda_id = p_tienda_id
      AND o.sucursal_id = p_sucursal_id
      AND o.usuario_cajero_id = p_cajero_id
      AND o.estado = 'APROBADO'
      AND o.cierre_caja_id IS NULL
      AND o.approved_at >= v_inicio_real;

    -- Calcular vueltos entregados físicamente en caja, cantidad de tickets y total vendido
    SELECT
        COUNT(*),
        COALESCE(SUM(o.total_usd), 0),
        COALESCE(SUM(CASE WHEN o.metodo_vuelto = 'EFECTIVO_USD' THEN o.vuelto_usd ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN o.metodo_vuelto = 'EFECTIVO_BS' THEN o.vuelto_bs ELSE 0 END), 0)
    INTO
        v_tickets, v_ventas_usd, v_vueltos_ef_usd, v_vueltos_ef_bs
    FROM ordenes_pos o
    WHERE o.tienda_id = p_tienda_id
      AND o.sucursal_id = p_sucursal_id
      AND o.usuario_cajero_id = p_cajero_id
      AND o.estado = 'APROBADO'
      AND o.cierre_caja_id IS NULL
      AND o.approved_at >= v_inicio_real;

    v_esperado_ef_usd := ROUND(COALESCE(p_fondo_apertura_usd, 0) + v_cobros_ef_usd - v_vueltos_ef_usd, 2);
    v_esperado_ef_bs  := ROUND(COALESCE(p_fondo_apertura_bs, 0) + v_cobros_ef_bs - v_vueltos_ef_bs, 2);
    v_esperado_punto_bs := ROUND(v_cobros_punto_bs, 2);

    v_diff_ef_usd   := ROUND(p_declarado_efectivo_usd - v_esperado_ef_usd, 2);
    v_diff_ef_bs    := ROUND(p_declarado_efectivo_bs - v_esperado_ef_bs, 2);
    v_diff_punto_bs := ROUND(p_declarado_punto_bs - v_esperado_punto_bs, 2);

    -- Descuadres totales por moneda (declarado - esperado)
    v_descuadre_usd := v_diff_ef_usd;
    v_descuadre_bs  := ROUND(v_diff_ef_bs + v_diff_punto_bs, 2);

    IF (v_diff_ef_usd + ROUND(v_descuadre_bs / v_tasa, 2)) < -0.50 THEN
        v_estado_arqueo := 'FALTANTE';
    ELSIF (v_diff_ef_usd + ROUND(v_descuadre_bs / v_tasa, 2)) > 0.50 THEN
        v_estado_arqueo := 'SOBRANTE';
    ELSE
        v_estado_arqueo := 'CUADRADO';
    END IF;

    -- Insertar registro completo (la tabla `cierres_caja` emite evento Realtime directo a la App Jefe)
    INSERT INTO cierres_caja (
        tienda_id, sucursal_id, cajero_id, turno_inicio, turno_fin,
        tasa_referencia_cierre, fondo_apertura_usd, fondo_apertura_bs,
        declarado_efectivo_usd, declarado_efectivo_bs, declarado_punto_bs,
        esperado_efectivo_usd, esperado_efectivo_bs, esperado_punto_bs,
        recaudado_pago_movil_bs, recaudado_zelle_usd, recaudado_transferencia_bs,
        descuadre_efectivo_usd, descuadre_efectivo_bs, descuadre_punto_bs,
        descuadre_usd, descuadre_bs, tickets_procesados, ventas_totales_usd,
        estado_arqueo, observaciones_cajero
    ) VALUES (
        p_tienda_id, p_sucursal_id, p_cajero_id, v_inicio_real, NOW(),
        v_tasa, COALESCE(p_fondo_apertura_usd, 0), COALESCE(p_fondo_apertura_bs, 0),
        ROUND(p_declarado_efectivo_usd, 2), ROUND(p_declarado_efectivo_bs, 2), ROUND(p_declarado_punto_bs, 2),
        v_esperado_ef_usd, v_esperado_ef_bs, v_esperado_punto_bs,
        v_cobros_pm_bs, v_cobros_zelle_usd, v_cobros_transf_bs,
        v_diff_ef_usd, v_diff_ef_bs, v_diff_punto_bs,
        v_descuadre_usd, v_descuadre_bs, v_tickets, v_ventas_usd,
        v_estado_arqueo, p_observaciones_cajero
    )
    RETURNING id INTO v_cierre_id;

    -- Sellar todas las órdenes incluidas en este corte de caja
    UPDATE ordenes_pos
    SET cierre_caja_id = v_cierre_id
    WHERE tienda_id = p_tienda_id
      AND sucursal_id = p_sucursal_id
      AND usuario_cajero_id = p_cajero_id
      AND estado = 'APROBADO'
      AND cierre_caja_id IS NULL
      AND approved_at >= v_inicio_real;

    PERFORM pg_notify(
        'cierre_caja_jefe',
        jsonb_build_object(
            'cierre_id', v_cierre_id,
            'tienda_id', p_tienda_id,
            'sucursal_id', p_sucursal_id,
            'cajero_id', p_cajero_id,
            'estado_arqueo', v_estado_arqueo,
            'descuadre_usd', v_descuadre_usd,
            'descuadre_bs', v_descuadre_bs
        )::TEXT
    );

    -- BLINDAJE ANTI-ROBO HORMIGA: Al cajero NUNCA se le devuelven los montos esperados ni el descuadre
    RETURN jsonb_build_object(
        'success', true,
        'cierre_id', v_cierre_id,
        'fecha_cierre', NOW(),
        'tickets_cerrados', v_tickets,
        'declarado', jsonb_build_object(
            'efectivo_usd', ROUND(p_declarado_efectivo_usd, 2),
            'efectivo_bs', ROUND(p_declarado_efectivo_bs, 2),
            'punto_bs', ROUND(p_declarado_punto_bs, 2)
        ),
        'mensaje', 'Cierre de caja ciego registrado exitosamente y remitido en tiempo real a la App Jefe.'
    );
END;
$$;

-- RPC 10B: Operaciones Seguras de Almacén, Despachadores, Productos, Tasa BCV y Preparación
CREATE OR REPLACE FUNCTION registrar_despachador(
    p_operador_id UUID,
    p_tienda_id UUID,
    p_empresa TEXT,
    p_rif TEXT DEFAULT NULL,
    p_contacto_nombre TEXT DEFAULT NULL,
    p_telefono TEXT DEFAULT NULL,
    p_email TEXT DEFAULT NULL,
    p_direccion TEXT DEFAULT NULL,
    p_marcas TEXT[] DEFAULT '{}'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_op RECORD;
    v_desp_id UUID;
BEGIN
    SELECT * INTO v_op FROM usuarios_pos WHERE id = p_operador_id AND activo = TRUE;
    IF v_op.id IS NULL OR (v_op.rol <> 'SUPERADMIN' AND (v_op.tienda_id <> p_tienda_id OR v_op.rol NOT IN ('ALMACEN', 'ADMIN', 'JEFE'))) THEN
        RETURN jsonb_build_object('success', false, 'error', 'NO_AUTORIZADO_ALMACEN');
    END IF;

    INSERT INTO despachadores (
        tienda_id, empresa, rif, contacto_nombre, telefono, email, direccion, marcas_distribuidas
    ) VALUES (
        p_tienda_id, trim(p_empresa), p_rif, p_contacto_nombre, p_telefono, p_email, p_direccion, COALESCE(p_marcas, '{}')
    )
    RETURNING id INTO v_desp_id;

    RETURN jsonb_build_object('success', true, 'despachador_id', v_desp_id);
END;
$$;

CREATE OR REPLACE FUNCTION crear_producto_polimorfico(
    p_operador_id UUID,
    p_tienda_id UUID,
    p_nombre TEXT,
    p_costo_usd NUMERIC,
    p_precio_venta_usd NUMERIC,
    p_codigo_barras TEXT DEFAULT NULL,
    p_marca TEXT DEFAULT NULL,
    p_categoria TEXT DEFAULT 'GENERAL',
    p_tipo_producto TEXT DEFAULT 'ESTANDAR',
    p_despachador_id UUID DEFAULT NULL,
    p_caracteristicas JSONB DEFAULT '{}'::jsonb,
    p_imagen_url TEXT DEFAULT NULL,
    p_disponible_app_cliente BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_op RECORD;
    v_prod RECORD;
BEGIN
    SELECT * INTO v_op FROM usuarios_pos WHERE id = p_operador_id AND activo = TRUE;
    IF v_op.id IS NULL OR (v_op.rol <> 'SUPERADMIN' AND (v_op.tienda_id <> p_tienda_id OR v_op.rol NOT IN ('ALMACEN', 'ADMIN', 'JEFE'))) THEN
        RETURN jsonb_build_object('success', false, 'error', 'NO_AUTORIZADO_CREAR_PRODUCTO');
    END IF;

    INSERT INTO productos (
        tienda_id, despachador_id, codigo_barras, nombre, marca, categoria,
        tipo_producto, costo_usd, precio_venta_usd, caracteristicas,
        imagen_url, disponible_app_cliente
    ) VALUES (
        p_tienda_id, p_despachador_id, NULLIF(trim(p_codigo_barras), ''), trim(p_nombre),
        p_marca, COALESCE(p_categoria, 'GENERAL'), COALESCE(p_tipo_producto, 'ESTANDAR'),
        p_costo_usd, p_precio_venta_usd, COALESCE(p_caracteristicas, '{}'::jsonb),
        p_imagen_url, COALESCE(p_disponible_app_cliente, TRUE)
    )
    RETURNING * INTO v_prod;

    RETURN jsonb_build_object(
        'success', true,
        'producto_id', v_prod.id,
        'utilidad_unitaria_usd', v_prod.utilidad_unitaria_usd,
        'rentabilidad_porcentaje', v_prod.rentabilidad_porcentaje
    );
END;
$$;

CREATE OR REPLACE FUNCTION registrar_entrada_mercancia_almacen(
    p_usuario_almacen_id UUID,
    p_tienda_id UUID,
    p_almacen_id UUID,
    p_despachador_id UUID,
    p_producto_id UUID,
    p_cantidad NUMERIC,
    p_costo_unitario_usd NUMERIC,
    p_marca_lote TEXT DEFAULT NULL,
    p_numero_factura_guia TEXT DEFAULT NULL,
    p_observaciones TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_op RECORD;
    v_mov_id UUID;
BEGIN
    SELECT * INTO v_op FROM usuarios_pos WHERE id = p_usuario_almacen_id AND activo = TRUE;
    IF v_op.id IS NULL OR (v_op.rol <> 'SUPERADMIN' AND (v_op.tienda_id <> p_tienda_id OR v_op.rol NOT IN ('ALMACEN', 'ADMIN', 'JEFE'))) THEN
        RETURN jsonb_build_object('success', false, 'error', 'ROL_NO_AUTORIZADO_ALMACEN');
    END IF;

    INSERT INTO movimientos_almacen (
        tienda_id, almacen_id, producto_id, tipo_movimiento, despachador_id,
        cantidad, costo_unitario_usd, marca_lote, numero_factura_guia,
        usuario_almacen_id, observaciones
    ) VALUES (
        p_tienda_id, p_almacen_id, p_producto_id, 'ENTRADA_DESPACHADOR', p_despachador_id,
        p_cantidad, p_costo_unitario_usd, p_marca_lote, p_numero_factura_guia,
        p_usuario_almacen_id, p_observaciones
    )
    RETURNING id INTO v_mov_id;

    RETURN jsonb_build_object('success', true, 'movimiento_id', v_mov_id);
END;
$$;

CREATE OR REPLACE FUNCTION configurar_tasa_cambio_tienda(
    p_usuario_id UUID,
    p_pin_plano TEXT,
    p_tienda_id UUID,
    p_tasa_bcv NUMERIC,
    p_tasa_personalizada NUMERIC DEFAULT NULL,
    p_usar_personalizada BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_val JSONB;
    v_row RECORD;
BEGIN
    v_val := validar_pin_seguridad_admin(
        p_usuario_id, p_pin_plano, 'ACTUALIZAR_TASA_CAMBIO',
        'tasas_cambio', NULL, NULL,
        jsonb_build_object('tasa_bcv', p_tasa_bcv, 'tasa_personalizada', p_tasa_personalizada, 'usar_personalizada', p_usar_personalizada)
    );

    IF NOT COALESCE((v_val->>'autorizado')::BOOLEAN, FALSE) THEN
        RETURN v_val;
    END IF;

    UPDATE tasas_cambio
    SET tasa_bcv = p_tasa_bcv,
        tasa_personalizada = p_tasa_personalizada,
        usar_personalizada = COALESCE(p_usar_personalizada, FALSE),
        actualizado_por = p_usuario_id,
        activa = TRUE,
        updated_at = NOW()
    WHERE COALESCE(tienda_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE(p_tienda_id, '00000000-0000-0000-0000-000000000000'::uuid)
      AND fecha_vigencia = CURRENT_DATE
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
        INSERT INTO tasas_cambio (
            tienda_id, fecha_vigencia, tasa_bcv, tasa_personalizada, usar_personalizada, actualizado_por, activa, updated_at
        ) VALUES (
            p_tienda_id, CURRENT_DATE, p_tasa_bcv, p_tasa_personalizada, COALESCE(p_usar_personalizada, FALSE), p_usuario_id, TRUE, NOW()
        )
        RETURNING * INTO v_row;
    END IF;

    RETURN jsonb_build_object('success', true, 'tasa_calculo', v_row.tasa_calculo, 'fecha_vigencia', v_row.fecha_vigencia);
END;
$$;

CREATE OR REPLACE FUNCTION actualizar_estado_preparacion_orden(
    p_operador_id UUID,
    p_tienda_id UUID,
    p_orden_id UUID,
    p_nuevo_estado TEXT -- 'EN_PREPARACION' | 'LISTO_RETIRO' | 'EN_RUTA_DELIVERY' | 'ENTREGADO'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_op RECORD;
BEGIN
    SELECT * INTO v_op FROM usuarios_pos WHERE id = p_operador_id AND activo = TRUE;
    IF v_op.id IS NULL OR (v_op.rol <> 'SUPERADMIN' AND (v_op.tienda_id <> p_tienda_id OR v_op.rol NOT IN ('CAJERO', 'ADMIN', 'JEFE'))) THEN
        RETURN jsonb_build_object('success', false, 'error', 'NO_AUTORIZADO_PREPARACION');
    END IF;

    UPDATE cola_preparacion_tienda
    SET estado = p_nuevo_estado,
        updated_at = NOW()
    WHERE orden_id = p_orden_id AND tienda_id = p_tienda_id;

    UPDATE ordenes_pos
    SET estado_entrega = CASE WHEN p_nuevo_estado = 'ENTREGADO' THEN 'COMPLETADO' ELSE p_nuevo_estado END
    WHERE id = p_orden_id AND tienda_id = p_tienda_id;

    RETURN jsonb_build_object('success', true, 'orden_id', p_orden_id, 'estado', p_nuevo_estado);
END;
$$;

CREATE OR REPLACE FUNCTION crear_ticket_soporte_pos(
    p_usuario_id UUID,
    p_tienda_id UUID,
    p_sucursal_id UUID,
    p_asunto TEXT,
    p_descripcion TEXT,
    p_categoria TEXT DEFAULT 'TECNICO',
    p_prioridad TEXT DEFAULT 'MEDIA'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_op RECORD;
    v_ticket_id UUID;
BEGIN
    SELECT * INTO v_op FROM usuarios_pos WHERE id = p_usuario_id AND tienda_id = p_tienda_id AND activo = TRUE;
    IF v_op.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'USUARIO_NO_VALIDO');
    END IF;

    INSERT INTO tickets_soporte (
        tienda_id, sucursal_id, creado_por, asunto, descripcion, categoria, prioridad
    ) VALUES (
        p_tienda_id, p_sucursal_id, p_usuario_id, trim(p_asunto), trim(p_descripcion), p_categoria, p_prioridad
    )
    RETURNING id INTO v_ticket_id;

    RETURN jsonb_build_object('success', true, 'ticket_id', v_ticket_id);
END;
$$;

CREATE OR REPLACE FUNCTION listar_despachadores_tienda(
    p_operador_id UUID,
    p_tienda_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_op RECORD;
    v_lista JSONB;
BEGIN
    SELECT * INTO v_op FROM usuarios_pos WHERE id = p_operador_id AND activo = TRUE;
    IF v_op.id IS NULL OR (v_op.rol <> 'SUPERADMIN' AND (v_op.tienda_id <> p_tienda_id OR v_op.rol NOT IN ('ALMACEN', 'ADMIN', 'JEFE'))) THEN
        RETURN jsonb_build_object('success', false, 'error', 'NO_AUTORIZADO_ALMACEN');
    END IF;

    SELECT COALESCE(jsonb_agg(row_to_json(d) ORDER BY d.empresa ASC), '[]'::jsonb)
    INTO v_lista
    FROM despachadores d
    WHERE d.tienda_id = p_tienda_id AND d.activo = TRUE;

    RETURN jsonb_build_object('success', true, 'despachadores', v_lista);
END;
$$;

-- ============================================================================
-- PILAR 6: MOTOR DE FINANZAS E INTELIGENCIA ("¿SEGUIR PIDIENDO O NO?")
-- ============================================================================

-- 6.1 VISTA 1: `vista_inteligencia_productos` (Algoritmo "¿Seguir pidiendo o no?")
CREATE OR REPLACE VIEW vista_inteligencia_productos
WITH (security_invoker = true)
AS
WITH suministros_despachador AS (
    SELECT
        ma.tienda_id,
        ma.producto_id,
        ma.despachador_id,
        SUM(ma.cantidad) AS unidades_traidas_despachador,
        MAX(ma.created_at) AS ultima_recepcion_at
    FROM movimientos_almacen ma
    WHERE ma.tipo_movimiento = 'ENTRADA_DESPACHADOR'
    GROUP BY ma.tienda_id, ma.producto_id, ma.despachador_id
),
ventas_producto AS (
    SELECT
        oi.tienda_id,
        oi.producto_id,
        COALESCE(SUM(CASE WHEN o.approved_at >= (NOW() - INTERVAL '30 days') THEN oi.cantidad ELSE 0 END), 0) AS vendidos_30d,
        COALESCE(SUM(CASE WHEN o.approved_at >= (NOW() - INTERVAL '30 days') THEN oi.utilidad_neta_usd ELSE 0 END), 0) AS utilidad_real_30d_usd,
        MAX(o.approved_at) AS ultima_venta_at
    FROM orden_items oi
    JOIN ordenes_pos o ON o.id = oi.orden_id
    WHERE o.estado = 'APROBADO'
    GROUP BY oi.tienda_id, oi.producto_id
),
stock_consolidado AS (
    SELECT
        tienda_id,
        producto_id,
        COALESCE(SUM(stock_disponible + stock_reservado), 0) AS stock_sucursales_total
    FROM inventario_sucursal
    GROUP BY tienda_id, producto_id
)
SELECT
    p.tienda_id,
    p.id AS producto_id,
    p.codigo_barras,
    p.nombre AS producto_nombre,
    p.marca,
    p.categoria,
    p.tipo_producto,
    p.caracteristicas,
    d.id AS despachador_id,
    COALESCE(d.empresa, 'SIN DESPACHADOR ASIGNADO') AS despachador_empresa,
    d.telefono AS despachador_telefono,
    p.costo_usd,
    p.precio_venta_usd,
    p.utilidad_unitaria_usd,
    p.rentabilidad_porcentaje,
    COALESCE(sd.unidades_traidas_despachador, 0) AS unidades_totales_traidas,
    COALESCE(sc.stock_sucursales_total, 0) AS stock_actual_sucursales,
    ROUND(COALESCE(sc.stock_sucursales_total, 0) * p.costo_usd, 2) AS capital_congelado_usd,
    COALESCE(vp.vendidos_30d, 0) AS unidades_vendidas_30d,
    ROUND((p.precio_venta_usd - p.costo_usd) * COALESCE(vp.vendidos_30d, 0), 2) AS utilidad_neta_30d_usd,
    ROUND(COALESCE(vp.vendidos_30d, 0) / 30.0, 3) AS velocidad_rotacion_diaria,
    CASE
        WHEN vp.ultima_venta_at IS NOT NULL THEN EXTRACT(DAY FROM (NOW() - vp.ultima_venta_at))::INT
        ELSE EXTRACT(DAY FROM (NOW() - p.created_at))::INT
    END AS dias_desde_ultima_venta,
    vp.ultima_venta_at,
    -- Algoritmo de Decisión Ejecutiva "¿Seguir pidiendo o no?"
    CASE
        WHEN (COALESCE(vp.vendidos_30d, 0) / 30.0) >= 0.50 AND p.rentabilidad_porcentaje >= 20.0
            THEN 'SEGUIR_PIDIENDO_ESTRELLA'
        WHEN (COALESCE(vp.vendidos_30d, 0) / 30.0) >= 0.50 AND p.rentabilidad_porcentaje < 20.0
            THEN 'REVISAR_MARGEN_O_PROVEEDOR'
        ELSE 'NO_PEDIR_ESTANCADO'
    END AS decision_compra
FROM productos p
LEFT JOIN despachadores d ON d.id = p.despachador_id
LEFT JOIN suministros_despachador sd
       ON sd.tienda_id = p.tienda_id
      AND sd.producto_id = p.id
      AND (sd.despachador_id = p.despachador_id OR p.despachador_id IS NULL)
LEFT JOIN ventas_producto vp ON vp.tienda_id = p.tienda_id AND vp.producto_id = p.id
LEFT JOIN stock_consolidado sc ON sc.tienda_id = p.tienda_id AND sc.producto_id = p.id
WHERE p.activo = TRUE;

-- 6.2 VISTA 2: `vista_evaluacion_sucursales_cajeros`
CREATE OR REPLACE VIEW vista_evaluacion_sucursales_cajeros
WITH (security_invoker = true)
AS
WITH utilidad_por_orden AS (
    SELECT
        orden_id,
        COALESCE(SUM(utilidad_neta_usd), 0) AS ganancia_orden_usd
    FROM orden_items
    GROUP BY orden_id
),
metricas_ventas AS (
    SELECT
        o.tienda_id,
        o.sucursal_id,
        o.usuario_cajero_id AS cajero_id,
        COUNT(o.id) AS tickets_atendidos,
        COALESCE(SUM(o.total_usd), 0) AS ventas_totales_usd,
        COALESCE(SUM(o.total_bs), 0) AS ventas_totales_bs,
        COALESCE(SUM(uo.ganancia_orden_usd), 0) AS ganancia_neta_usd,
        MAX(o.approved_at) AS ultima_venta_at
    FROM ordenes_pos o
    LEFT JOIN utilidad_por_orden uo ON uo.orden_id = o.id
    WHERE o.estado = 'APROBADO'
    GROUP BY o.tienda_id, o.sucursal_id, o.usuario_cajero_id
),
metricas_cierres AS (
    SELECT
        cc.tienda_id,
        cc.sucursal_id,
        cc.cajero_id,
        COUNT(cc.id) AS total_cierres,
        SUM(CASE WHEN cc.estado_arqueo IN ('CUADRADO', 'AUDITADO_JEFE') THEN 1 ELSE 0 END) AS cierres_exactos,
        SUM(CASE WHEN cc.estado_arqueo = 'FALTANTE' THEN 1 ELSE 0 END) AS cierres_con_faltante,
        COALESCE(SUM(cc.descuadre_usd), 0) AS descuadre_acumulado_usd,
        COALESCE(SUM(cc.descuadre_bs), 0) AS descuadre_acumulado_bs
    FROM cierres_caja cc
    GROUP BY cc.tienda_id, cc.sucursal_id, cc.cajero_id
)
SELECT
    s.tienda_id,
    s.id AS sucursal_id,
    s.nombre AS sucursal_nombre,
    u.id AS cajero_id,
    COALESCE(u.nombre_completo, 'VENTAS AUTOMÁTICAS APP') AS cajero_nombre,
    COALESCE(u.rol, 'APP_CLIENTE') AS cajero_rol,
    COALESCE(mv.tickets_atendidos, 0) AS tickets_atendidos,
    ROUND(COALESCE(mv.ventas_totales_usd, 0), 2) AS ventas_totales_usd,
    ROUND(COALESCE(mv.ventas_totales_bs, 0), 2) AS ventas_totales_bs,
    ROUND(COALESCE(mv.ganancia_neta_usd, 0), 2) AS ganancia_neta_usd,
    CASE
        WHEN COALESCE(mv.tickets_atendidos, 0) > 0
            THEN ROUND(mv.ventas_totales_usd / mv.tickets_atendidos, 2)
        ELSE 0
    END AS ticket_promedio_usd,
    COALESCE(mc.total_cierres, 0) AS total_cierres_ejecutados,
    COALESCE(mc.cierres_exactos, 0) AS cierres_exactos,
    COALESCE(mc.cierres_con_faltante, 0) AS cierres_con_faltante,
    ROUND(COALESCE(mc.descuadre_acumulado_usd, 0), 2) AS descuadre_acumulado_usd,
    ROUND(COALESCE(mc.descuadre_acumulado_bs, 0), 2) AS descuadre_acumulado_bs,
    CASE
        WHEN COALESCE(mc.total_cierres, 0) > 0
            THEN ROUND((mc.cierres_exactos::NUMERIC / mc.total_cierres::NUMERIC) * 100.0, 2)
        ELSE 100.00
    END AS exactitud_cierres_porcentaje,
    mv.ultima_venta_at
FROM sucursales s
LEFT JOIN metricas_ventas mv ON mv.tienda_id = s.tienda_id AND mv.sucursal_id = s.id
LEFT JOIN usuarios_pos u ON u.id = mv.cajero_id
LEFT JOIN metricas_cierres mc
       ON mc.tienda_id = s.tienda_id
      AND mc.sucursal_id = s.id
      AND mc.cajero_id = u.id;

-- RPC 11: Consulta Segura de Inteligencia y Finanzas para App Jefe / Admin (con validación de PIN/Rol)
CREATE OR REPLACE FUNCTION consultar_inteligencia_jefe(
    p_usuario_id UUID,
    p_pin_plano TEXT,
    p_tienda_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_val JSONB;
    v_productos JSONB;
    v_sucursales JSONB;
    v_cierres JSONB;
BEGIN
    v_val := validar_pin_seguridad_admin(
        p_usuario_id, p_pin_plano, 'CONSULTAR_FINANZAS_INTELIGENCIA',
        'tiendas', p_tienda_id, NULL, '{}'::jsonb
    );

    IF NOT COALESCE((v_val->>'autorizado')::BOOLEAN, FALSE) THEN
        RETURN v_val;
    END IF;

    IF (v_val->>'rol') <> 'SUPERADMIN' AND (v_val->>'tienda_id')::UUID IS DISTINCT FROM p_tienda_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'AISLAMIENTO_MULTI_TENANT_DENEGADO');
    END IF;

    SELECT COALESCE(jsonb_agg(row_to_json(vip)), '[]'::jsonb)
    INTO v_productos
    FROM vista_inteligencia_productos vip
    WHERE vip.tienda_id = p_tienda_id;

    SELECT COALESCE(jsonb_agg(row_to_json(ves)), '[]'::jsonb)
    INTO v_sucursales
    FROM vista_evaluacion_sucursales_cajeros ves
    WHERE ves.tienda_id = p_tienda_id;

    SELECT COALESCE(jsonb_agg(row_to_json(cc)), '[]'::jsonb)
    INTO v_cierres
    FROM (
        SELECT c.*, u.nombre_completo AS nombre_cajero, s.nombre AS nombre_sucursal
        FROM cierres_caja c
        JOIN usuarios_pos u ON u.id = c.cajero_id
        JOIN sucursales s ON s.id = c.sucursal_id
        WHERE c.tienda_id = p_tienda_id
        ORDER BY c.created_at DESC
        LIMIT 50
    ) cc;

    RETURN jsonb_build_object(
        'success', true,
        'inteligencia_productos', v_productos,
        'evaluacion_sucursales_cajeros', v_sucursales,
        'ultimos_cierres_ciegos', v_cierres
    );
END;
$$;

-- ============================================================================
-- PILAR 7: CIBERSEGURIDAD ESTRICTA (BLINDAJE RLS MULTI-TENANT Y REALTIME)
-- ============================================================================

-- 7.1 Funciones auxiliares de contexto JWT para RLS por `tienda_id` y `rol`
CREATE OR REPLACE FUNCTION public.ctx_tienda_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT COALESCE(
        NULLIF(auth.jwt() -> 'app_metadata' ->> 'tienda_id', '')::UUID,
        (SELECT u.tienda_id FROM public.usuarios_pos u WHERE u.auth_user_id = auth.uid() AND u.activo = TRUE LIMIT 1)
    );
$$;

CREATE OR REPLACE FUNCTION public.ctx_rol()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT COALESCE(
        NULLIF(auth.jwt() -> 'app_metadata' ->> 'rol', ''),
        (SELECT u.rol FROM public.usuarios_pos u WHERE u.auth_user_id = auth.uid() AND u.activo = TRUE LIMIT 1),
        'ANON'
    );
$$;

-- 7.2 Configuración de Supabase Realtime (Ordenes, Cola Preparación y Cierres para App Jefe)
ALTER TABLE ordenes_pos REPLICA IDENTITY FULL;
ALTER TABLE cola_preparacion_tienda REPLICA IDENTITY FULL;
ALTER TABLE cierres_caja REPLICA IDENTITY FULL;

DO $$
DECLARE
    v_tbl TEXT;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY['ordenes_pos', 'cola_preparacion_tienda', 'cierres_caja', 'inventario_sucursal']
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime' AND tablename = v_tbl
        ) THEN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE %I', v_tbl);
        END IF;
    END LOOP;
END $$;

-- 7.3 Habilitar RLS en TODAS las tablas del ecosistema
ALTER TABLE vigilante_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE tiendas ENABLE ROW LEVEL SECURITY;
ALTER TABLE sucursales ENABLE ROW LEVEL SECURITY;
ALTER TABLE almacenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE usuarios_pos ENABLE ROW LEVEL SECURITY;
ALTER TABLE auditoria_seguridad ENABLE ROW LEVEL SECURITY;
ALTER TABLE tickets_soporte ENABLE ROW LEVEL SECURITY;
ALTER TABLE despachadores ENABLE ROW LEVEL SECURITY;
ALTER TABLE productos ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventario_almacen ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventario_sucursal ENABLE ROW LEVEL SECURITY;
ALTER TABLE movimientos_almacen ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasas_cambio ENABLE ROW LEVEL SECURITY;
ALTER TABLE ordenes_pos ENABLE ROW LEVEL SECURITY;
ALTER TABLE pagos_orden ENABLE ROW LEVEL SECURITY;
ALTER TABLE pagos_recibidos ENABLE ROW LEVEL SECURITY;
ALTER TABLE orden_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservas_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE kardex_inventario ENABLE ROW LEVEL SECURITY;
ALTER TABLE cola_preparacion_tienda ENABLE ROW LEVEL SECURITY;
ALTER TABLE cierres_caja ENABLE ROW LEVEL SECURITY;

-- 7.4 Políticas Blindadas en `ordenes_pos` (PROHIBIDO UPDATE a 'APROBADO' desde navegador/anon)
DROP POLICY IF EXISTS "Lectura de ordenes_pos para POS" ON ordenes_pos;
DROP POLICY IF EXISTS "Permitir lectura publica a ordenes_pos para Realtime" ON ordenes_pos;
DROP POLICY IF EXISTS "Crear ordenes solo en espera" ON ordenes_pos;
DROP POLICY IF EXISTS "Permitir insercion y actualizacion de ordenes_pos" ON ordenes_pos;
DROP POLICY IF EXISTS "Solo permitir cancelar orden desde cliente" ON ordenes_pos;
DROP POLICY IF EXISTS "rls_ordenes_pos_select" ON ordenes_pos;
DROP POLICY IF EXISTS "rls_ordenes_pos_insert" ON ordenes_pos;
DROP POLICY IF EXISTS "rls_ordenes_pos_cancel_only" ON ordenes_pos;

-- SELECT: Permite monitoreo de órdenes de tiendas activas (o aislamiento JWT cuando está autenticado)
CREATE POLICY "rls_ordenes_pos_select"
ON ordenes_pos FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (public.ctx_tienda_id() IS NOT NULL AND tienda_id = public.ctx_tienda_id())
    OR (
        public.ctx_tienda_id() IS NULL
        AND EXISTS (SELECT 1 FROM tiendas t WHERE t.id = ordenes_pos.tienda_id AND t.activo = TRUE AND t.licencia_activa = TRUE)
    )
);

-- INSERT: El cliente con `anon_key` JAMÁS puede insertar una orden aprobada ni con inventario_descontado = true
CREATE POLICY "rls_ordenes_pos_insert"
ON ordenes_pos FOR INSERT
WITH CHECK (
    estado = 'ESPERANDO_PAGO'
    AND inventario_descontado = FALSE
    AND codigo_retiro IS NULL
    AND approved_at IS NULL
    AND EXISTS (SELECT 1 FROM tiendas t WHERE t.id = ordenes_pos.tienda_id AND t.activo = TRUE AND t.licencia_activa = TRUE)
    AND (public.ctx_tienda_id() IS NULL OR tienda_id = public.ctx_tienda_id())
);

-- UPDATE: El cliente jamás puede pasar a 'APROBADO'; únicamente puede pasar de 'ESPERANDO_PAGO' a 'CANCELADO'
CREATE POLICY "rls_ordenes_pos_cancel_only"
ON ordenes_pos FOR UPDATE
USING (
    estado = 'ESPERANDO_PAGO'
    AND (public.ctx_tienda_id() IS NULL OR tienda_id = public.ctx_tienda_id())
)
WITH CHECK (
    estado = 'CANCELADO'
    AND approved_at IS NULL
);

-- 7.5 Políticas de Aislamiento Estricto por `tienda_id` en el resto de tablas
DROP POLICY IF EXISTS "Permitir lectura a tiendas" ON tiendas;
DROP POLICY IF EXISTS "rls_tiendas_select" ON tiendas;
CREATE POLICY "rls_tiendas_select"
ON tiendas FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (activo = TRUE AND licencia_activa = TRUE AND (public.ctx_tienda_id() IS NULL OR id = public.ctx_tienda_id()))
);

DROP POLICY IF EXISTS "rls_sucursales_select" ON sucursales;
CREATE POLICY "rls_sucursales_select"
ON sucursales FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (activa = TRUE AND (public.ctx_tienda_id() IS NULL OR tienda_id = public.ctx_tienda_id()))
);

DROP POLICY IF EXISTS "rls_tasas_select" ON tasas_cambio;
CREATE POLICY "rls_tasas_select"
ON tasas_cambio FOR SELECT
USING (
    tienda_id IS NULL
    OR public.ctx_rol() = 'SUPERADMIN'
    OR public.ctx_tienda_id() IS NULL
    OR tienda_id = public.ctx_tienda_id()
);

DROP POLICY IF EXISTS "rls_tasas_write_jefe_admin" ON tasas_cambio;
CREATE POLICY "rls_tasas_write_jefe_admin"
ON tasas_cambio FOR ALL
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN'))
)
WITH CHECK (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN'))
);

-- Catálogo e inventario de sucursal: visibles para clientes de esa tienda, editables solo vía RPC/Admin de la tienda
DROP POLICY IF EXISTS "rls_productos_select" ON productos;
CREATE POLICY "rls_productos_select"
ON productos FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (activo = TRUE AND (public.ctx_tienda_id() IS NULL OR tienda_id = public.ctx_tienda_id()))
);

DROP POLICY IF EXISTS "rls_productos_manage" ON productos;
CREATE POLICY "rls_productos_manage"
ON productos FOR ALL
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN'))
)
WITH CHECK (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN'))
);

DROP POLICY IF EXISTS "rls_inv_sucursal_select" ON inventario_sucursal;
CREATE POLICY "rls_inv_sucursal_select"
ON inventario_sucursal FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR public.ctx_tienda_id() IS NULL
    OR tienda_id = public.ctx_tienda_id()
);

-- Tablas internas estrictamente aisladas por `tienda_id` autenticado (o vía funciones SECURITY DEFINER)
DROP POLICY IF EXISTS "rls_almacenes_tenant" ON almacenes;
CREATE POLICY "rls_almacenes_tenant" ON almacenes FOR ALL
USING (public.ctx_rol() = 'SUPERADMIN' OR tienda_id = public.ctx_tienda_id())
WITH CHECK (public.ctx_rol() = 'SUPERADMIN' OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN')));

DROP POLICY IF EXISTS "rls_despachadores_tenant" ON despachadores;
CREATE POLICY "rls_despachadores_tenant" ON despachadores FOR ALL
USING (public.ctx_rol() = 'SUPERADMIN' OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN')))
WITH CHECK (public.ctx_rol() = 'SUPERADMIN' OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN')));

DROP POLICY IF EXISTS "rls_inv_almacen_tenant" ON inventario_almacen;
CREATE POLICY "rls_inv_almacen_tenant" ON inventario_almacen FOR SELECT
USING (public.ctx_rol() = 'SUPERADMIN' OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN')));

DROP POLICY IF EXISTS "rls_mov_almacen_tenant" ON movimientos_almacen;
CREATE POLICY "rls_mov_almacen_tenant" ON movimientos_almacen FOR ALL
USING (public.ctx_rol() = 'SUPERADMIN' OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN')))
WITH CHECK (public.ctx_rol() = 'SUPERADMIN' OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN')));

DROP POLICY IF EXISTS "rls_usuarios_pos_tenant" ON usuarios_pos;
CREATE POLICY "rls_usuarios_pos_tenant" ON usuarios_pos FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR auth_user_id = auth.uid()
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN'))
);

DROP POLICY IF EXISTS "rls_auditoria_jefe" ON auditoria_seguridad;
CREATE POLICY "rls_auditoria_jefe" ON auditoria_seguridad FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN'))
);

DROP POLICY IF EXISTS "rls_tickets_soporte_tenant" ON tickets_soporte;
CREATE POLICY "rls_tickets_soporte_tenant" ON tickets_soporte FOR ALL
USING (public.ctx_rol() = 'SUPERADMIN' OR tienda_id = public.ctx_tienda_id())
WITH CHECK (public.ctx_rol() = 'SUPERADMIN' OR tienda_id = public.ctx_tienda_id());

DROP POLICY IF EXISTS "rls_orden_items_tenant" ON orden_items;
CREATE POLICY "rls_orden_items_tenant" ON orden_items FOR SELECT
USING (public.ctx_rol() = 'SUPERADMIN' OR tienda_id = public.ctx_tienda_id());

DROP POLICY IF EXISTS "rls_pagos_orden_tenant" ON pagos_orden;
CREATE POLICY "rls_pagos_orden_tenant" ON pagos_orden FOR SELECT
USING (public.ctx_rol() = 'SUPERADMIN' OR tienda_id = public.ctx_tienda_id());

DROP POLICY IF EXISTS "rls_pagos_recibidos_jefe" ON pagos_recibidos;
CREATE POLICY "rls_pagos_recibidos_jefe" ON pagos_recibidos FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN'))
);

DROP POLICY IF EXISTS "rls_kardex_tenant" ON kardex_inventario;
CREATE POLICY "rls_kardex_tenant" ON kardex_inventario FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'ALMACEN'))
);

DROP POLICY IF EXISTS "rls_cola_preparacion_tenant" ON cola_preparacion_tienda;
CREATE POLICY "rls_cola_preparacion_tenant" ON cola_preparacion_tienda FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR public.ctx_tienda_id() IS NULL
    OR tienda_id = public.ctx_tienda_id()
);

DROP POLICY IF EXISTS "rls_cola_preparacion_update_staff" ON cola_preparacion_tienda;
CREATE POLICY "rls_cola_preparacion_update_staff" ON cola_preparacion_tienda FOR UPDATE
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'CAJERO'))
)
WITH CHECK (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() IN ('JEFE', 'ADMIN', 'CAJERO'))
);

-- BLINDAJE ANTI-ROBO HORMIGA EN `cierres_caja`: Solo JEFE y SUPERADMIN pueden leer los montos esperados y descuadres
DROP POLICY IF EXISTS "rls_cierres_caja_solo_jefe" ON cierres_caja;
CREATE POLICY "rls_cierres_caja_solo_jefe" ON cierres_caja FOR SELECT
USING (
    public.ctx_rol() = 'SUPERADMIN'
    OR (tienda_id = public.ctx_tienda_id() AND public.ctx_rol() = 'JEFE')
);

-- Revocar ejecución anónima directa sobre RPCs sensibles o exclusivas del backend
REVOKE ALL ON FUNCTION procesar_pago_movil(TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT, TIMESTAMPTZ, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION procesar_pago_movil(TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT, TIMESTAMPTZ, JSONB) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION reclamar_pago_por_referencia(UUID, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION crear_orden_pago_mixto(UUID, UUID, TEXT, JSONB, JSONB, UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION ejecutar_cierre_caja_ciego(UUID, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TIMESTAMPTZ, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION validar_pin_seguridad_admin(UUID, TEXT, TEXT, TEXT, UUID, UUID, JSONB) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION login_usuario_ecosistema(TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION gestionar_usuario_con_pin(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, TEXT, UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION editar_stock_precio_con_pin(UUID, TEXT, UUID, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION autorizar_salida_almacen_con_pin(UUID, UUID, TEXT, UUID, UUID, UUID, UUID, NUMERIC, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION consultar_inteligencia_jefe(UUID, TEXT, UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION registrar_despachador(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[]) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION crear_producto_polimorfico(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT, UUID, JSONB, TEXT, BOOLEAN) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION registrar_entrada_mercancia_almacen(UUID, UUID, UUID, UUID, UUID, NUMERIC, NUMERIC, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION configurar_tasa_cambio_tienda(UUID, TEXT, UUID, NUMERIC, NUMERIC, BOOLEAN) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION actualizar_estado_preparacion_orden(UUID, UUID, UUID, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION crear_ticket_soporte_pos(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION obtener_tasa_activa(UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION liberar_reservas_expiradas(UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION listar_despachadores_tienda(UUID, UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION superadmin_gestionar_licencia_vitalicia(UUID, TEXT, UUID, BOOLEAN, TEXT) TO authenticated, service_role;

COMMIT;
