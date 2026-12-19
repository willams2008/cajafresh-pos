/**
 * Suite QA Production-Readiness (Misión #3 — PC-2)
 * Verificación independiente de seguridad, despliegue Vercel, integridad de app.js,
 * desactivación de provisionar.js, paridad móvil, empaquetado ASAR y contratos SQL/GS.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEXT_EXTS = new Set(['.js', '.html', '.css', '.json', '.md', '.txt']);

function getTrackedFiles() {
  const out = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8' });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function listFilesRelative(baseDir) {
  const results = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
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

function decodeJwtPayload(jwt) {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  try {
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch (_) {
    return null;
  }
}

describe('Production Readiness — Despliegue, Seguridad y Empaquetado', () => {
  test('landing/vercel.json es JSON válido con cleanUrls y redirecciones /boss -> /jefe/', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'landing', 'vercel.json'), 'utf8');
    const cfg = JSON.parse(raw);
    expect(cfg.cleanUrls).toBe(true);
    expect(Array.isArray(cfg.redirects)).toBe(true);
    const bossRedirect = cfg.redirects.find(
      (r) => r.source === '/boss' && r.destination === '/jefe/'
    );
    const bossWildcard = cfg.redirects.find(
      (r) => r.source === '/boss/:path*' && r.destination === '/jefe/:path*'
    );
    expect(bossRedirect).toBeDefined();
    expect(bossWildcard).toBeDefined();
  });

  test('index.html NO carga provisionar.js en ningún <script> activo', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
    const activeScriptMatch = withoutComments.match(/<script\b[^>]*provisionar\.js[^>]*>/i);
    expect(activeScriptMatch).toBeNull();
  });

  test('no existen llaves secretas de Supabase reales en archivos rastreados .js/.html', () => {
    const tracked = getTrackedFiles().filter((f) => /\.(js|html)$/i.test(f));
    const secretPrefix = 'sb_' + 'secret_';
    const secretTokenRegex = new RegExp(secretPrefix + '[A-Za-z0-9_-]{8,}');
    const hits = [];

    for (const rel of tracked) {
      const full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) continue;
      const content = fs.readFileSync(full, 'utf8');
      if (secretTokenRegex.test(content)) {
        hits.push(`${rel}:secret_token`);
      }
      const isVendorBundle =
        rel === 'landing/shared/supabase.js' ||
        rel.startsWith('vendor/') ||
        rel.startsWith('landing/vendor/');
      if (!isVendorBundle && content.includes(secretPrefix)) {
        if (!rel.startsWith('tests/')) {
          hits.push(`${rel}:secret_literal`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  test('ningún JWT en archivos rastreados .js/.html tiene rol service_role', () => {
    const tracked = getTrackedFiles().filter((f) => /\.(js|html)$/i.test(f));
    const jwtRegex = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
    const leaks = [];

    for (const rel of tracked) {
      const full = path.join(ROOT, rel);
      if (!fs.existsSync(full)) continue;
      const content = fs.readFileSync(full, 'utf8');
      const matches = content.match(jwtRegex);
      if (!matches) continue;
      for (const jwt of matches) {
        const payload = decodeJwtPayload(jwt);
        if (payload && String(payload.role || '').toLowerCase() === 'service_role') {
          leaks.push(rel);
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  test('no hay archivos sensibles (.env reales ni bases *.db/*.sqlite) rastreados en Git', () => {
    const tracked = getTrackedFiles();
    const forbidden = tracked.filter((rel) => {
      if (/(^|\/)\.env(\..+)?$/i.test(rel)) {
        return !/(^|\/)\.env\.(example|sample|template)$/i.test(rel);
      }
      return /\.(db|sqlite|db-wal|db-shm|db-journal)$/i.test(rel);
    });
    expect(forbidden).toEqual([]);
  });

  test('paridad íntegra entre mobile/↔landing/mobile/ y boss-multi/↔landing/jefe/', () => {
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
        const aPath = path.join(srcDir, rel);
        const bPath = path.join(dstDir, rel);
        if (TEXT_EXTS.has(path.extname(rel).toLowerCase())) {
          const a = fs.readFileSync(aPath, 'utf8').replace(/\r\n/g, '\n');
          const b = fs.readFileSync(bPath, 'utf8').replace(/\r\n/g, '\n');
          expect({ file: `${srcRel}/${rel}`, equal: a === b }).toEqual({
            file: `${srcRel}/${rel}`,
            equal: true,
          });
        } else {
          expect(fs.readFileSync(aPath).equals(fs.readFileSync(bPath))).toBe(true);
        }
      }
    }
  });

  test('app.js tiene sintaxis JS válida y conserva más de 15,000 líneas', () => {
    const code = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    const lineCount = code.split(/\r?\n/).length;
    expect(lineCount).toBeGreaterThan(15000);
    expect(() => new vm.Script(code, { filename: 'app.js' })).not.toThrow();
  });

  test('package.json declara productName "Caja Fresh POS" y excluye archivos sensibles/internos del ASAR', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.build.productName).toBe('Caja Fresh POS');
    const files = pkg.build.files || [];
    expect(files).toContain('!.env*');
    expect(files).toContain('!cajafresh.db*');
    expect(files).toContain('!*.sql');
    expect(files).toContain('!*.gs');
    expect(files).toContain('!AI_HANDOFF.md');
    expect(files).toContain('!AI_PC2_REPORT.md');
  });

  test('módulos core de PC-1 (financial-math, boss-auth, payment-sms) cargan limpiamente', () => {
    const finMath = require(path.join(ROOT, 'src', 'modules', 'financial-math.js'));
    const bossAuth = require(path.join(ROOT, 'src', 'main', 'boss-auth.js'));
    const paySms = require(path.join(ROOT, 'src', 'main', 'payment-sms.js'));

    expect(typeof finMath.calcCierreTotals).toBe('function');
    expect(typeof finMath.convertCurrency).toBe('function');
    expect(typeof bossAuth.createBossAuthController).toBe('function');
    expect(typeof paySms.parseSMSPayment).toBe('function');
  });

  test('vigilante_lock_patch.gs compila y expone procesarBandejaEntrada, extraerTiendaSlug y extraerDatosPagoMovil', () => {
    const gsCode = fs.readFileSync(path.join(ROOT, 'vigilante_lock_patch.gs'), 'utf8');
    expect(() => new vm.Script(gsCode, { filename: 'vigilante_lock_patch.gs' })).not.toThrow();
    const sb = {};
    vm.createContext(sb);
    vm.runInContext(gsCode, sb);
    expect(typeof sb.procesarBandejaEntrada).toBe('function');
    expect(typeof sb.extraerTiendaSlug).toBe('function');
    expect(typeof sb.extraerDatosPagoMovil).toBe('function');
  });

  test('ecosistema_caja_fresh_v2.sql habilita RLS y define las RPCs transaccionales clave', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'ecosistema_caja_fresh_v2.sql'), 'utf8');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION procesar_pago_movil(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION reclamar_pago_por_referencia(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION crear_orden_pago_mixto(');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION ejecutar_cierre_caja_ciego(');
  });

  test('docs/GUIA_ACTIVACION_VIGILANTE_5MIN.md existe y no contiene secretos reales', () => {
    const doc = fs.readFileSync(
      path.join(ROOT, 'docs', 'GUIA_ACTIVACION_VIGILANTE_5MIN.md'),
      'utf8'
    );
    const secretRegex = new RegExp('sb_' + 'secret_[A-Za-z0-9_-]{8,}');
    expect(doc).toContain('Vigilante');
    expect(doc).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./);
    expect(doc).not.toMatch(secretRegex);
  });
});
