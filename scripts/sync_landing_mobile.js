/**
 * scripts/sync_landing_mobile.js
 * Sincroniza boss-multi -> landing/jefe, mobile -> landing/mobile,
 * shared/ (CajaFreshCoreService.js + supabase.js), vendor/ y webfonts/
 * para que la carpeta landing/ funcione 24/7 en dominio propio (Vercel/Netlify).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LANDING = path.join(ROOT, 'landing');

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function copyDirClean(src, dest) {
    if (!fs.existsSync(src)) {
        throw new Error(`No existe origen: ${src}`);
    }
    if (fs.existsSync(dest)) {
        fs.rmSync(dest, { recursive: true, force: true });
    }
    ensureDir(dest);
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            copyDirClean(srcPath, destPath);
        } else {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

function copyFile(src, dest) {
    if (!fs.existsSync(src)) {
        throw new Error(`No existe archivo: ${src}`);
    }
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
}

function main() {
    if (!fs.existsSync(LANDING)) {
        throw new Error(`Directorio landing no encontrado en ${LANDING}`);
    }

    // 1. Apps móviles oficiales
    copyDirClean(path.join(ROOT, 'boss-multi'), path.join(LANDING, 'jefe'));
    copyDirClean(path.join(ROOT, 'mobile'), path.join(LANDING, 'mobile'));

    // Eliminar copia obsoleta si existiera
    const legacyBoss = path.join(LANDING, 'boss');
    if (fs.existsSync(legacyBoss)) {
        fs.rmSync(legacyBoss, { recursive: true, force: true });
    }

    // 2. Shared scripts (/shared/CajaFreshCoreService.js + /shared/supabase.js)
    const sharedDest = path.join(LANDING, 'shared');
    ensureDir(sharedDest);
    copyFile(
        path.join(ROOT, 'src', 'modules', 'CajaFreshCoreService.js'),
        path.join(sharedDest, 'CajaFreshCoreService.js')
    );
    const supaUmd = path.join(ROOT, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js');
    if (fs.existsSync(supaUmd)) {
        copyFile(supaUmd, path.join(sharedDest, 'supabase.js'));
    }

    // 3. Assets locales (/vendor + /webfonts)
    const vendorDest = path.join(LANDING, 'vendor');
    ensureDir(vendorDest);
    copyFile(path.join(ROOT, 'vendor', 'fontawesome.min.css'), path.join(vendorDest, 'fontawesome.min.css'));
    copyFile(path.join(ROOT, 'vendor', 'tailwindcss.js'), path.join(vendorDest, 'tailwindcss.js'));
    copyDirClean(path.join(ROOT, 'webfonts'), path.join(LANDING, 'webfonts'));

    console.log('[sync_landing_mobile] landing/jefe, landing/mobile, landing/shared, landing/vendor y landing/webfonts sincronizados.');
}

main();
