/**
 * Suite mobile-cloud (Misión #2)
 * Valida RBAC de 5 roles en boss-multi/modules/auth-rbac.js, formateadores,
 * higiene de teléfonos personales y marca, paridad mobile/boss-multi -> landing/,
 * estado vacío y reconexión en mobile/app.js, guards RBAC en boss-multi/app.js
 * y datos estructurados JSON-LD de landing/index.html.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function loadBossModules() {
  const rbacCode = fs.readFileSync(path.join(ROOT, 'boss-multi', 'modules', 'auth-rbac.js'), 'utf8');
  const fmtCode = fs.readFileSync(path.join(ROOT, 'boss-multi', 'modules', 'formatters.js'), 'utf8');

  const sb = {
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    sessionStorage: {
      getItem: () => null,
    },
  };
  sb.window = sb;

  vm.createContext(sb);
  vm.runInContext(rbacCode, sb);
  vm.runInContext(fmtCode, sb);
  return { RBAC: sb.BossRBAC, Fmt: sb.BossFormatters };
}

function listFilesRelative(baseDir, skipPredicate = () => false) {
  const results = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      if (skipPredicate(rel, entry.isDirectory())) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else {
        results.push(rel);
      }
    }
  }
  walk(baseDir);
  return results.sort();
}

const TEXT_EXTS = new Set(['.js', '.html', '.css', '.json', '.md', '.txt']);

describe('Boss Multi — RBAC 5 roles y formateadores', () => {
  test('define exactamente los 5 roles: boss, admin, almacen, auditor, cashier', () => {
    const { RBAC } = loadBossModules();
    expect(Object.keys(RBAC.ROLE_PERMISSIONS).sort()).toEqual(
      ['admin', 'almacen', 'auditor', 'boss', 'cashier']
    );
    expect(Object.keys(RBAC.ROLE_META).sort()).toEqual(
      ['admin', 'almacen', 'auditor', 'boss', 'cashier']
    );
  });

  test('boss tiene acceso total (wildcard)', () => {
    const { RBAC } = loadBossModules();
    expect(RBAC.can('stores.manage', 'boss')).toBe(true);
    expect(RBAC.can('inventory.delete', 'boss')).toBe(true);
    expect(RBAC.can('expenses.write', 'boss')).toBe(true);
    expect(RBAC.can('cualquier.permiso', 'boss')).toBe(true);
  });

  test('auditor es estrictamente solo lectura (sin permisos mutantes)', () => {
    const { RBAC } = loadBossModules();
    expect(RBAC.can('panel.read', 'auditor')).toBe(true);
    expect(RBAC.can('audit.readonly', 'auditor')).toBe(true);
    expect(RBAC.can('inventory.write', 'auditor')).toBe(false);
    expect(RBAC.can('inventory.delete', 'auditor')).toBe(false);
    expect(RBAC.can('stores.manage', 'auditor')).toBe(false);
    expect(RBAC.can('expenses.write', 'auditor')).toBe(false);
    expect(RBAC.can('pos.sell', 'auditor')).toBe(false);
  });

  test('cashier solo tiene pos.sell y cajas.read', () => {
    const { RBAC } = loadBossModules();
    expect(RBAC.can('pos.sell', 'cashier')).toBe(true);
    expect(RBAC.can('cajas.read', 'cashier')).toBe(true);
    expect(RBAC.can('inventory.write', 'cashier')).toBe(false);
    expect(RBAC.can('stores.manage', 'cashier')).toBe(false);
    expect(RBAC.can('expenses.write', 'cashier')).toBe(false);
  });

  test('almacen gestiona inventario y transferencias pero no sucursales ni gastos', () => {
    const { RBAC } = loadBossModules();
    expect(RBAC.can('inventory.read', 'almacen')).toBe(true);
    expect(RBAC.can('inventory.write', 'almacen')).toBe(true);
    expect(RBAC.can('transfers.manage', 'almacen')).toBe(true);
    expect(RBAC.can('stores.manage', 'almacen')).toBe(false);
    expect(RBAC.can('expenses.write', 'almacen')).toBe(false);
  });

  test('admin tiene expenses.write y stores.manage', () => {
    const { RBAC } = loadBossModules();
    expect(RBAC.can('expenses.write', 'admin')).toBe(true);
    expect(RBAC.can('stores.manage', 'admin')).toBe(true);
  });

  test('normalizeRole mapea alias en español a los 5 roles canónicos', () => {
    const { RBAC } = loadBossModules();
    expect(RBAC.normalizeRole('contador')).toBe('auditor');
    expect(RBAC.normalizeRole('cajero')).toBe('cashier');
    expect(RBAC.normalizeRole('encargado')).toBe('admin');
    expect(RBAC.normalizeRole('deposito')).toBe('almacen');
    expect(RBAC.normalizeRole('dueño')).toBe('boss');
  });

  test('getMeta("auditor").label indica SOLO LECTURA', () => {
    const { RBAC } = loadBossModules();
    expect(RBAC.getMeta('auditor').label).toContain('SOLO LECTURA');
  });

  test('BossFormatters formatea USD/EUR y sanea HTML', () => {
    const { Fmt } = loadBossModules();
    expect(Fmt.fmtUSD(12.5)).toBe('$12.50');
    expect(Fmt.fmtEUR(9.1)).toBe('€9.10');
    const escaped = Fmt.escapeHtml('<a href="x">ok</a>');
    expect(escaped).not.toContain('<');
    expect(escaped).not.toContain('"');
    expect(escaped).toBe('&lt;a href=&quot;x&quot;&gt;ok&lt;/a&gt;');
  });
});

describe('Higiene de marca, privacidad, paridad y resiliencia Cloud', () => {
  test('no existen teléfonos/cédulas personales quemados en mobile/, boss-multi/ ni landing/', () => {
    const dirs = ['mobile', 'boss-multi', 'landing'];
    const forbidden = ['04142497920', '32447974'];
    const hits = [];

    for (const d of dirs) {
      const base = path.join(ROOT, d);
      const files = listFilesRelative(base, (rel) => {
        if (d === 'landing') {
          if (rel.startsWith('vendor/') || rel === 'vendor') return true;
          if (rel.startsWith('webfonts/') || rel === 'webfonts') return true;
          if (rel === 'shared/supabase.js') return true;
        }
        return false;
      });
      for (const rel of files) {
        const ext = path.extname(rel).toLowerCase();
        if (!TEXT_EXTS.has(ext)) continue;
        const content = fs.readFileSync(path.join(base, rel), 'utf8');
        for (const token of forbidden) {
          if (content.includes(token)) hits.push(`${d}/${rel}:${token}`);
        }
      }
    }

    expect(hits).toEqual([]);
  });

  test('marca pública actualizada a Caja Fresh (sin "Punto Pila" ni "El Arca")', () => {
    const re = /punto\s*pila|el\s+arca/i;
    const filesToCheck = [
      'landing/index.html',
      'landing/descargar.html',
      'download.html',
      'mobile/app.js',
      'boss-multi/app.js',
      'boss-multi/index.html',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect({ file: rel, match: re.test(content) }).toEqual({ file: rel, match: false });
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'mobile', 'manifest.json'), 'utf8'));
    expect(re.test(manifest.name)).toBe(false);
    expect(re.test(manifest.short_name)).toBe(false);
    expect(manifest.name).toBe('Caja Fresh POS');
    expect(manifest.short_name).toBe('Caja Fresh');

    const activation = fs.readFileSync(path.join(ROOT, 'activation.html'), 'utf8');
    const titleMatch = activation.match(/<title>([\s\S]*?)<\/title>/i);
    const h1Match = activation.match(/<h1>([\s\S]*?)<\/h1>/i);
    expect(titleMatch && re.test(titleMatch[1])).toBe(false);
    expect(h1Match && re.test(h1Match[1])).toBe(false);
  });

  test('paridad exacta de archivos entre mobile/↔landing/mobile/ y boss-multi/↔landing/jefe/', () => {
    const pairs = [
      ['mobile', 'landing/mobile'],
      ['boss-multi', 'landing/jefe'],
    ];

    for (const [srcRel, dstRel] of pairs) {
      const srcDir = path.join(ROOT, srcRel);
      const dstDir = path.join(ROOT, dstRel);
      const srcFiles = listFilesRelative(srcDir);
      const dstFiles = listFilesRelative(dstDir);
      expect(dstFiles).toEqual(srcFiles);

      for (const rel of srcFiles) {
        const srcPath = path.join(srcDir, rel);
        const dstPath = path.join(dstDir, rel);
        const ext = path.extname(rel).toLowerCase();
        if (TEXT_EXTS.has(ext)) {
          const a = fs.readFileSync(srcPath, 'utf8').replace(/\r\n/g, '\n');
          const b = fs.readFileSync(dstPath, 'utf8').replace(/\r\n/g, '\n');
          expect({ pair: `${srcRel}/${rel}`, equal: a === b }).toEqual({
            pair: `${srcRel}/${rel}`,
            equal: true,
          });
        } else {
          const a = fs.readFileSync(srcPath);
          const b = fs.readFileSync(dstPath);
          expect({ pair: `${srcRel}/${rel}`, equal: a.equals(b) }).toEqual({
            pair: `${srcRel}/${rel}`,
            equal: true,
          });
        }
      }
    }
  });

  test('mobile/app.js muestra estado vacío claro y escucha eventos online/offline', () => {
    const mobileApp = fs.readFileSync(path.join(ROOT, 'mobile', 'app.js'), 'utf8');
    expect(mobileApp).toContain('Catálogo sincronizándose con la caja principal');
    expect(mobileApp).toContain("'online'");
    expect(mobileApp).toContain("'offline'");
  });

  test('boss-multi/app.js protege deleteStore con stores.manage y gastos con expenses.write', () => {
    const bossApp = fs.readFileSync(path.join(ROOT, 'boss-multi', 'app.js'), 'utf8');
    expect(bossApp).toContain("can('stores.manage')");
    expect(bossApp).toContain("can('expenses.write')");
  });

  test('JSON-LD de landing/index.html es válido y declara Caja Fresh POS', () => {
    const html = fs.readFileSync(path.join(ROOT, 'landing', 'index.html'), 'utf8');
    const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i);
    expect(match).not.toBeNull();
    const jsonLd = JSON.parse(match[1]);
    expect(jsonLd['@type']).toBe('SoftwareApplication');
    expect(jsonLd.name).toBe('Caja Fresh POS');
    expect(jsonLd.publisher && jsonLd.publisher.name).toBe('Caja Fresh');
  });
});
