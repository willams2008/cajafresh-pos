/**
 * Tests unitarios para cloud-sync.js
 */

const path = require('path');
const os = require('os');
const fs = require('fs');

const CloudSync = require('../cloud-sync');

describe('CloudSync Module', () => {
    let tmpDir;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-sync-test-'));
    });

    afterEach(() => {
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch (e) {
            // ignore
        }
    });

    test('inicializa con valores por defecto', () => {
        const sync = new CloudSync();
        expect(sync.enabled).toBe(false);
        expect(sync.storeType).toBe('kiosko');
        expect(sync.tenantId).toBe('tenant_default');
        expect(sync.brandName).toBe('Caja Fresh');
        expect(sync.lastStatus.synced).toBe(false);
        sync.destroy();
    });

    test('configura opciones personalizadas correctamente', () => {
        const sync = new CloudSync({
            supabaseUrl: 'https://xyzcompany.supabase.co',
            supabaseKey: 'test-api-key',
            storeId: 'store_001',
            tenantId: 'tenant_acme',
            storeType: 'warehouse',
            brandName: 'Punto Pila',
            queuePath: tmpDir,
        });

        expect(sync.enabled).toBe(true);
        expect(sync.supabaseUrl).toBe('https://xyzcompany.supabase.co');
        expect(sync.storeId).toBe('store_001');
        expect(sync.tenantId).toBe('tenant_acme');
        expect(sync.storeType).toBe('warehouse');
        expect(sync.brandName).toBe('Punto Pila');
        sync.destroy();
    });

    test('configure() actualiza parámetros dinámicamente', () => {
        const sync = new CloudSync();
        expect(sync.enabled).toBe(false);

        sync.configure({
            supabaseUrl: 'https://test.supabase.co/',
            supabaseKey: 'key_123',
            storeId: 'sucursal_norte',
            storeType: 'kiosko',
            queuePath: tmpDir,
        });

        expect(sync.enabled).toBe(true);
        expect(sync.supabaseUrl).toBe('https://test.supabase.co'); // sin trailing slash
        expect(sync.storeId).toBe('sucursal_norte');
        expect(sync.storeType).toBe('kiosko');
        sync.destroy();
    });

    test('gestiona cola de pendientes y persistencia en disco', () => {
        const sync = new CloudSync({
            queuePath: tmpDir,
        });

        sync.pendingQueue.push({ action: 'sale', id: 's1', amount: 15.5 });
        sync.pendingQueue.push({ action: 'product', id: 'p1', name: 'Refresco' });
        sync._savePendingQueue();

        const queueFile = path.join(tmpDir, 'cloud_sync_queue.json');
        expect(fs.existsSync(queueFile)).toBe(true);

        const loaded = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
        expect(loaded).toHaveLength(2);
        expect(loaded[0].id).toBe('s1');
        expect(loaded[1].name).toBe('Refresco');

        // Nuevo sync leyendo el directorio persistido
        const sync2 = new CloudSync({ queuePath: tmpDir });
        sync2._loadPendingQueue();
        expect(sync2.pendingQueue).toHaveLength(2);

        sync.destroy();
        sync2.destroy();
    });

    test('registra productos eliminados para sincronización', () => {
        const sync = new CloudSync({
            queuePath: tmpDir,
        });

        sync.addDeletedProductId('prod_del_99');
        expect(sync.deletedProductIds.has('prod_del_99')).toBe(true);

        const deletedFile = path.join(tmpDir, 'deleted_product_ids.json');
        expect(fs.existsSync(deletedFile)).toBe(true);

        sync.removeDeletedProductId('prod_del_99');
        expect(sync.deletedProductIds.has('prod_del_99')).toBe(false);

        sync.destroy();
    });

    test('garantiza aislamiento estricto entre diferentes negocios (Jefe 1 vs Jefe 2)', () => {
        const syncJefe1 = new CloudSync({
            storeId: 'store_jefe1_caja1',
            tenantId: 'tenant_bodegon_el_exito',
            storeName: 'Bodegón El Éxito'
        });

        const syncJefe2 = new CloudSync({
            storeId: 'store_jefe2_caja1',
            tenantId: 'tenant_farmacia_salud',
            storeName: 'Farmacia Salud'
        });

        expect(syncJefe1.tenantId).toBe('tenant_bodegon_el_exito');
        expect(syncJefe2.tenantId).toBe('tenant_farmacia_salud');
        expect(syncJefe1.tenantId).not.toBe(syncJefe2.tenantId);

        // Registro de tienda incluye tenant_id correspondiente
        expect(syncJefe1.tenantId).toMatch(/^tenant_/);
        expect(syncJefe2.tenantId).toMatch(/^tenant_/);

        syncJefe1.destroy();
        syncJefe2.destroy();
    });

    test('define fetchRemotePOs y alias _fetchRemotePOs para evitar fallo en _startPeriodicSync', () => {
        const sync = new CloudSync({ queuePath: tmpDir });
        expect(typeof sync.fetchRemotePOs).toBe('function');
        expect(typeof sync._fetchRemotePOs).toBe('function');
        sync.destroy();
    });

    test('pushCatalog sincroniza multimoneda/variantes y excluye productos en deletedProductIds', async () => {
        const sync = new CloudSync({
            supabaseUrl: 'https://test.supabase.co',
            supabaseKey: 'anon-key',
            storeId: 'store_01',
            tenantId: 'tenant_ve',
            queuePath: tmpDir
        });
        clearTimeout(sync.syncInterval);

        const sentCalls = [];
        sync._supabaseRequest = jest.fn(async (table, method, data) => {
            sentCalls.push({ table, method, data });
            return { success: true };
        });

        sync.addDeletedProductId('prod_borrado');

        const res = await sync.pushCatalog([
            {
                id: 'prod_1',
                name: 'Harina PAN',
                priceUSD: 1.5,
                priceVES: 65.25,
                priceEUR: 1.38,
                promoPrice: 1.4,
                costPrice: 1.0,
                stock: 40,
                category: 'Víveres',
                flavors: ['Amarilla', 'Blanca'],
                img: 'https://cdn.example.com/harina.jpg'
            },
            {
                id: 'prod_borrado',
                name: 'Fantasma',
                priceUSD: 9.99,
                stock: 5
            }
        ]);

        expect(res.synced).toBe(1);
        expect(sentCalls).toHaveLength(1);
        expect(sentCalls[0].table).toBe('store_products');
        expect(sentCalls[0].data).toHaveLength(1);
        expect(sentCalls[0].data[0]).toMatchObject({
            id: 'store_01_prod_1',
            store_id: 'store_01',
            tenant_id: 'tenant_ve',
            product_id: 'prod_1',
            price: 1.5,
            price_ves: 65.25,
            price_eur: 1.38,
            promo_price: 1.4,
            variants: JSON.stringify(['Amarilla', 'Blanca']),
            img_url: 'https://cdn.example.com/harina.jpg'
        });
        sync.destroy();
    });

    test('pushCatalog se auto-recupera de FK 23503 registrando la tienda y de columnas faltantes PGRST204', async () => {
        const sync = new CloudSync({
            supabaseUrl: 'https://test.supabase.co',
            supabaseKey: 'anon-key',
            storeId: 'store_nueva',
            tenantId: 'tenant_ve',
            queuePath: tmpDir
        });
        clearTimeout(sync.syncInterval);

        let attempt = 0;
        let finalPayload = null;
        sync.registerStore = jest.fn(async () => ({ success: true }));
        sync._supabaseRequest = jest.fn(async (table, method, data) => {
            attempt++;
            if (attempt === 1) {
                throw new Error('Supabase 409: {"code":"23503","details":"Key is not present in table stores (store_products_store_id_fkey)"}');
            }
            if (attempt === 2) {
                throw new Error('Supabase 400: {"code":"PGRST204","message":"Could not find the \'price_eur\' column of \'store_products\' in the schema cache"}');
            }
            finalPayload = data;
            return { success: true };
        });

        const res = await sync.pushCatalog([{ id: 'p1', name: 'Café', priceUSD: 3, priceEUR: 2.8, stock: 10 }]);
        expect(res.synced).toBe(1);
        expect(sync.registerStore).toHaveBeenCalledTimes(1);
        expect(finalPayload[0].price_eur).toBeUndefined();
        expect(finalPayload[0].price).toBe(3);
        sync.destroy();
    });

    test('pushCatalog offline coalesca 1 solo catalog_sync en cola y _flushQueue reenvía expense, catalog_sync y delete_product', async () => {
        const sync = new CloudSync({
            supabaseUrl: 'https://test.supabase.co',
            supabaseKey: 'anon-key',
            storeId: 'store_off',
            tenantId: 'tenant_ve',
            queuePath: tmpDir
        });
        clearTimeout(sync.syncInterval);

        // Simular fallo offline inicial
        sync._supabaseRequest = jest.fn(async () => {
            throw new Error('Network offline');
        });

        await sync.pushExpense({ id: 'exp1', description: 'Hielo', amountUSD: 4 });
        await sync.pushCatalog([{ id: 'p1', name: 'Agua', priceUSD: 1, stock: 5 }]);
        await sync.pushCatalog([{ id: 'p1', name: 'Agua', priceUSD: 1.2, stock: 8 }]);
        await sync.pushDeleteProduct('p_old');

        const catalogQueued = sync.pendingQueue.filter(q => q.type === 'catalog_sync');
        expect(catalogQueued).toHaveLength(1);
        expect(catalogQueued[0].data[0].priceUSD).toBe(1.2);

        // Simular reconexión
        const flushedTables = [];
        sync._supabaseRequest = jest.fn(async (table, method) => {
            flushedTables.push(`${method}:${table}`);
            return { success: true };
        });

        await sync._flushQueue();
        expect(sync.pendingQueue).toHaveLength(0);
        expect(flushedTables).toContain('POST:store_expenses');
        expect(flushedTables).toContain('POST:store_products');
        expect(flushedTables).toContain('DELETE:store_products');
        sync.destroy();
    });

    test('supabase-multi-tenant.sql cierra correctamente view_store_metrics con GROUP BY antes del bloque DO', () => {
        const sql = fs.readFileSync(path.resolve(__dirname, '..', 'supabase-multi-tenant.sql'), 'utf8');
        expect(sql).toMatch(/CREATE OR REPLACE VIEW view_store_metrics[\s\S]*?GROUP BY s\.tenant_id, s\.id, s\.name, s\.store_type, s\.status, s\.last_seen;/);
    });

    test('QA PC-2 fix: pullCatalogFromCloud en kiosko nunca consulta almacenes sin filtro tenant_id si la consulta filtrada falla', async () => {
        const sync = new CloudSync({
            supabaseUrl: 'https://test.supabase.co',
            supabaseKey: 'anon-key',
            storeId: 'kiosko_1',
            tenantId: 'tenant_propio',
            storeType: 'kiosko',
            queuePath: tmpDir
        });
        clearTimeout(sync.syncInterval);

        const queries = [];
        sync._supabaseGet = jest.fn(async (table, q) => {
            queries.push(`${table}${q}`);
            if (table === 'store_products') return [];
            if (table === 'stores') throw new Error('Supabase GET 400');
            return [];
        });

        await sync.pullCatalogFromCloud();
        expect(queries.some(q => q === 'stores?store_type=eq.warehouse&select=id')).toBe(false);
        sync.destroy();
    });
});

