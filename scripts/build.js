// @ts-check
const fs = require('fs');
const path = require('path');

const srcDir = path.resolve(__dirname, '..');
const destDir = path.resolve(srcDir, 'www');

// List of files/directories to copy
const assetsToCopy = [
    'index.html',
    'pedido.html',
    'qr-mesa.html',
    // Verificación y descarga pública de facturas (casalucenzo.com/factura).
    'factura',
    // Registro de clientes para la clave del wifi (casalucenzo.com/wifi).
    'wifi',
    'sistema',
    'manifest.json',
    'sw.js',
    'css',
    'js',
    'img',
    // Digital Asset Links del APK Android (android/): sin esto Chrome abre la
    // app con barra de URL en vez de a pantalla completa.
    '.well-known'
];

console.log('🧹 Cleaning www folder...');
if (fs.existsSync(destDir)) {
    fs.rmSync(destDir, { recursive: true, force: true });
}
fs.mkdirSync(destDir);

console.log('📦 Copying assets to www...');
assetsToCopy.forEach(asset => {
    const srcPath = path.join(srcDir, asset);
    const destPath = path.join(destDir, asset);

    if (fs.existsSync(srcPath)) {
        fs.cpSync(srcPath, destPath, { recursive: true });
        console.log(`  Copied: ${asset}`);
    } else {
        console.warn(`  Warning: Asset ${asset} not found!`);
    }
});

// Single version source: inject package.json version into www/ (footer, About
// dialog, ?v= cache-bust, sw.js APP_VERSION -- all via the __APP_VERSION__ token).
const { injectVersion } = require('./inject-version');
const { minifyCss } = require('./minify-css');
const { minifyJs } = require('./minify-js');
const { bundleSistemaAssets } = require('./bundle-assets');
const { resolveHtmlPartialsFile } = require('./html-partials');
const sistemaIndexPath = path.join(destDir, 'sistema', 'index.html');
if (fs.existsSync(sistemaIndexPath)) {
    fs.writeFileSync(sistemaIndexPath, resolveHtmlPartialsFile(sistemaIndexPath), 'utf8');
}
const sistemaPartialsDir = path.join(destDir, 'sistema', 'partials');
if (fs.existsSync(sistemaPartialsDir)) {
    fs.rmSync(sistemaPartialsDir, { recursive: true, force: true });
}
const appVersion = require('../package.json').version;
injectVersion(destDir, appVersion);
console.log(`🏷️  Versión ${appVersion} inyectada en www/`);

// Minificar CSS generado en www/css/ sin tocar los archivos fuente.
const cssBuildDir = path.join(destDir, 'css');
if (fs.existsSync(cssBuildDir)) {
    let cssBefore = 0;
    let cssAfter = 0;
    for (const file of fs.readdirSync(cssBuildDir)) {
        if (!file.endsWith('.css')) continue;
        const p = path.join(cssBuildDir, file);
        const raw = fs.readFileSync(p, 'utf8');
        const min = minifyCss(raw);
        cssBefore += Buffer.byteLength(raw, 'utf8');
        cssAfter += Buffer.byteLength(min, 'utf8');
        fs.writeFileSync(p, min, 'utf8');
    }
    if (cssBefore > 0) {
        const pct = Math.round((1 - cssAfter / cssBefore) * 100);
        console.log(`🗜️  CSS minificado en www/css/: ${(cssBefore / 1024).toFixed(1)} KB → ${(cssAfter / 1024).toFixed(1)} KB (-${pct}%)`);
    }
}

// Per-deployment branding (BRAND env var), same pattern as SUPABASE_URL: this codebase now serves more than one business off the
// same Vercel project family, and "Casa Lucenzo" was hardcoded into the
// logo files and into several user-facing strings. img/brands/<BRAND>/
// holds that tenant's logo.jpg/logo-192.png/logo-512.png plus a brand.json
// with the display text; when unset, nothing here runs and Casa Lucenzo's
// own default assets/strings ship untouched.
const brand = process.env.BRAND;
if (brand) {
    // EL PUÑO: js/el-puno.js solo ofrece "dejar el menú de El Puño" si el
    // deploy es el de El Puño (su propia base), nunca en el de Casa Lucenzo.
    const sistemaForBrand = path.join(destDir, 'sistema', 'index.html');
    if (fs.existsSync(sistemaForBrand)) {
        const brandHtml = fs.readFileSync(sistemaForBrand, 'utf8')
            .replace('<head>', `<head>\n    <script>window.APP_BRAND = ${JSON.stringify(brand)};</script>`);
        fs.writeFileSync(sistemaForBrand, brandHtml, 'utf8');
    }
    const brandDir = path.join(srcDir, 'img', 'brands', brand);
    if (fs.existsSync(brandDir)) {
        for (const f of fs.readdirSync(brandDir)) {
            if (f === 'brand.json') continue;
            fs.copyFileSync(path.join(brandDir, f), path.join(destDir, 'img', f));
        }

        const brandMetaPath = path.join(brandDir, 'brand.json');
        if (fs.existsSync(brandMetaPath)) {
            const meta = JSON.parse(fs.readFileSync(brandMetaPath, 'utf8'));

            const manifestPath = path.join(destDir, 'manifest.json');
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            manifest.name = `Sistema de Stock Fácil - ${meta.displayName}`;
            manifest.short_name = meta.shortName || manifest.short_name;
            manifest.description = meta.description || manifest.description;
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

            // "Casa Lucenzo" (and the "Casa Luccenzo" typo, and an all-caps
            // "CASA LUCENZO" heading on the login screen) shows up as
            // user-facing copy across the HTML shell AND the JS modules --
            // WhatsApp message templates, generated report titles, the AI
            // agent's system prompt. It's never used as a code identifier
            // (always has a literal space), so a blanket case-insensitive
            // replace across every shipped file is safe. Two passes preserve
            // the found casing style rather than collapsing everything to
            // one case (the login heading specifically wants upper-case).
            const jsDir = path.join(destDir, 'js');
            const jsFiles = fs.existsSync(jsDir)
                ? fs.readdirSync(jsDir, { recursive: true })
                    .map(f => String(f))
                    .filter(f => f.endsWith('.js') && !f.split(path.sep).includes('vendor'))
                    .map(f => path.join('js', f))
                : [];
            const textFiles = [
                'index.html',
                'pedido.html',
                'qr-mesa.html',
                path.join('factura', 'index.html'),
                path.join('wifi', 'index.html'),
                path.join('sistema', 'index.html'),
                path.join('sistema', 'centro-control.html'),
                ...jsFiles
            ];
            for (const rel of textFiles) {
                const p = path.join(destDir, rel);
                if (!fs.existsSync(p)) continue;
                let content = fs.readFileSync(p, 'utf8');
                content = content.replace(/CASA LUC{1,2}ENZO/g, meta.displayName.toUpperCase());
                content = content.replace(/Casa Luc{1,2}enzo/g, meta.displayName);
                fs.writeFileSync(p, content, 'utf8');
            }

            // Optional: some tenants only run the POS internally and have no
            // use for the public landing page (online menu/ordering) --
            // redirect "/" straight to "/sistema/" instead of leaving it as
            // dead weight. A client-side redirect (not a vercel.json rule)
            // because vercel.json is shared across every tenant's deploy;
            // this stays scoped to brand.json like everything else here.
            // EL PUÑO: "homePath" manda TODO el dominio de la marca a esa ruta
            // (p. ej. "/el-puno/", la demo para la familia): "/", "/sistema/",
            // "/admin" y el ícono instalado del teléfono (start_url del manifest).
            // Así nadie ve el sistema completo ni el login viejo por accidente.
            // Para volver al sistema normal en ese dominio: quitar "homePath"
            // de img/brands/<BRAND>/brand.json.
            const homePath = typeof meta.homePath === 'string' && /^\/[\w-]+\/$/.test(meta.homePath) ? meta.homePath : null;
            if (homePath) {
                const homeRe = `^${homePath.slice(0, -1).replace(/[-/]/g, '\\$&')}(\\/|$)`;
                const sistemaRedirect = `<script>if(!new RegExp(${JSON.stringify(homeRe)}).test(location.pathname))location.replace(${JSON.stringify(homePath)});</script>`;
                const sistemaHtml = fs.readFileSync(sistemaForBrand, 'utf8')
                    .replace('<head>', `<head>\n    ${sistemaRedirect}`);
                fs.writeFileSync(sistemaForBrand, sistemaHtml, 'utf8');
                manifest.start_url = homePath;
                manifest.scope = '/';
                fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
                console.log(`↪️  /sistema/ y el ícono instalado van a ${homePath}`);
            }
            const homeTarget = homePath || '/sistema/';
            if (meta.redirectHomeToSistema || homePath) {
                const indexPath = path.join(destDir, 'index.html');
                if (fs.existsSync(indexPath)) {
                    let indexContent = fs.readFileSync(indexPath, 'utf8');
                    const redirectScript = `<script>location.replace(${JSON.stringify(homeTarget)});</script>`;
                    indexContent = indexContent.replace('<head>', `<head>\n    ${redirectScript}`);
                    fs.writeFileSync(indexPath, indexContent, 'utf8');
                    console.log(`↪️  index.html redirige a ${homeTarget}`);
                }
            }

            console.log(`🎨 Branding "${brand}" aplicado (${meta.displayName})`);
        } else {
            console.log(`🎨 Branding "${brand}" aplicado (solo imágenes, sin brand.json)`);
        }
    } else {
        console.warn(`⚠️ BRAND="${brand}" definido pero img/brands/${brand}/ no existe -- se usa el branding por defecto.`);
    }
}

// Perform environment variable placeholder injection for production www/ build
const supabaseBuildFile = path.join(destDir, 'js', 'supabase.js');
// The Sentry init + __SENTRY_DSN__ placeholder lives in the internal POS app
// (sistema/index.html), not the public landing page (index.html).
const indexBuildFile = path.join(destDir, 'sistema', 'index.html');

// Previously this hard-failed the whole deploy (process.exit(1)) when any of
// these three were missing on Vercel (VERCEL=1 is set for every Vercel build,
// Preview included, not just Production -- so "isProduction" was misleading).
// That's unnecessarily fragile: the runtime code already falls back cleanly
// when a placeholder is left unreplaced (js/supabase.js keeps the hardcoded
// prod URL/key; the Sentry init below has its own mock-DSN fallback), so a
// missing env var here should degrade gracefully, not take down every deploy
// on every branch until someone notices and fixes it in the Vercel dashboard.
if (!process.env.SUPABASE_ANON_KEY || !process.env.SUPABASE_URL || !process.env.SENTRY_DSN) {
    console.warn('⚠️ SUPABASE_ANON_KEY, SUPABASE_URL, or SENTRY_DSN not set for this deployment -- continuing with fallback values.');
}

if (fs.existsSync(supabaseBuildFile)) {
    const envUrl = process.env.SUPABASE_URL;
    const envKey = process.env.SUPABASE_ANON_KEY;

    if (envUrl && envKey) {
        let content = fs.readFileSync(supabaseBuildFile, 'utf8');
        content = content.replace('__SUPABASE_URL__', envUrl);
        content = content.replace('__SUPABASE_ANON_KEY__', envKey);
        fs.writeFileSync(supabaseBuildFile, content, 'utf8');
        console.log('🔒 Environment variables injected into www/js/supabase.js');
    } else {
        console.warn('⚠️ SUPABASE_URL/SUPABASE_ANON_KEY not set — leaving placeholders unreplaced (app will run in local-only mode).');
    }
}

if (fs.existsSync(indexBuildFile)) {
    let indexContent = fs.readFileSync(indexBuildFile, 'utf8');
    const sentryDsn = process.env.SENTRY_DSN;

    // `__SENTRY_DSN__` appears three times in that file: in a comment, in the
    // assignment, and in the fallback comparison. Neither naive form works:
    //
    //   .replace()    -- substitutes only the FIRST occurrence, which is the
    //                    COMMENT. The real `var sentryDsn` kept the placeholder,
    //                    so setting SENTRY_DSN in Vercel did nothing at all,
    //                    while the build still printed "injected".
    //   .replaceAll() -- also rewrites the comparison, so the guard becomes
    //                    `if (dsn === dsn)`, which is always true and clobbers
    //                    the injected value with the hardcoded fallback.
    //
    // Anchoring on the whole assignment statement hits exactly one place and
    // leaves the comparison intact, so the fallback keeps working when unset.
    const SENTRY_ASSIGNMENT = "var sentryDsn = '__SENTRY_DSN__';";
    if (sentryDsn) {
        if (!indexContent.includes(SENTRY_ASSIGNMENT)) {
            // Fail loudly: a silent no-op here is how this broke the first time.
            console.error(`❌ SENTRY_DSN is set but the anchor was not found in ${indexBuildFile}. Did the Sentry init in sistema/index.html change? Leaving the file untouched.`);
        } else {
            indexContent = indexContent.replace(SENTRY_ASSIGNMENT, `var sentryDsn = '${sentryDsn}';`);
            fs.writeFileSync(indexBuildFile, indexContent, 'utf8');
            console.log('🛡️ SENTRY_DSN injected into www/sistema/index.html');
        }
    } else {
        // Deliberately NOT substituting a placeholder DSN here. This used to
        // fall back to 'https://mock-sentry-dsn@o0.ingest.sentry.io/0', which
        // would initialise Sentry against a project that does not exist --
        // error reporting silently dead, exactly when you need it most. Left
        // unreplaced, the page's own `if (sentryDsn === '__SENTRY_DSN__')`
        // branch takes over and uses the real hardcoded DSN.
        console.warn('⚠️ SENTRY_DSN not set -- leaving the placeholder so the page falls back to its hardcoded DSN.');
    }
}

// Empaquetar CSS + JS de /sistema/ con hash por contenido (56 -> 3 requests locales)
// y actualizar el precache de www/sw.js (después de versión, BRAND y env vars).
const bundleResult = bundleSistemaAssets(destDir, appVersion);
console.log(
    `📦 Bundle POS generado: ${bundleResult.cssBundleFile} (${(bundleResult.cssBytes / 1024).toFixed(1)} KB) + ` +
    `${bundleResult.jsBundleFile} (${(bundleResult.jsBytes / 1024).toFixed(1)} KB, ${bundleResult.bundledScriptsCount} scripts)`
);

// Minificar JS generado en www/ (después de inyectar versión, BRAND y env vars).
// minifyIdentifiers: false preserva los nombres globales de scripts clásicos.
const jsFilesToMinify = [];
const jsBuildDir = path.join(destDir, 'js');
if (fs.existsSync(jsBuildDir)) {
    for (const rel of fs.readdirSync(jsBuildDir, { recursive: true })) {
        const relStr = String(rel);
        if (!relStr.endsWith('.js')) continue;
        const parts = relStr.split(path.sep);
        if (parts.includes('vendor')) continue;
        if (path.normalize(relStr) === path.join('app', 'index.js')) continue;
        if (path.basename(relStr) === bundleResult.jsBundleFile) continue;
        jsFilesToMinify.push(path.join(jsBuildDir, relStr));
    }
}
const swBuildFile = path.join(destDir, 'sw.js');
if (fs.existsSync(swBuildFile)) jsFilesToMinify.push(swBuildFile);

let jsBefore = 0;
let jsAfter = 0;
for (const filePath of jsFilesToMinify) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const min = minifyJs(raw, path.relative(destDir, filePath));
    jsBefore += Buffer.byteLength(raw, 'utf8');
    jsAfter += Buffer.byteLength(min, 'utf8');
    fs.writeFileSync(filePath, min, 'utf8');
}
if (jsBefore > 0) {
    const pct = Math.round((1 - jsAfter / jsBefore) * 100);
    console.log(`🗜️  JS minificado en www/: ${(jsBefore / 1024).toFixed(1)} KB → ${(jsAfter / 1024).toFixed(1)} KB (-${pct}%)`);
}

console.log('✨ Build completed successfully! All assets are ready in www/ folder.');
