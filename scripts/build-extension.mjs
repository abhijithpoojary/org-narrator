// Builds the Org Narrator Chrome extension into extension/dist (load it with "Load unpacked").
//
// The screens are the same Lightning web components as the Salesforce app (force-app/.../lwc),
// compiled with the open-source LWC compiler. Their "@salesforce/apex/Class.method" imports are
// pointed at extension/src/api, which reads the same data with the user's own browser session.
// The engine is the same ApexNarrator.js the app ships as a static resource.
import { rollup } from 'rollup';
import lwc from '@lwc/rollup-plugin';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { recolor } from '../extension/theme/recolor.mjs';

const root = path.resolve('.');
const LWC_DIR = path.join(root, 'force-app/main/default/lwc');
const EXT = path.join(root, 'extension');
const OUT = path.join(EXT, 'dist');
const COMPONENTS = ['orgNarrator', 'orgNarratorField', 'orgNarratorGuide', 'orgNarratorUnusedFields'];
const API_ENTRY = path.join(EXT, 'src/api/index.js').replace(/\\/g, '/');

// Words that only fit the Salesforce app (the scan there is Batch Apex that keeps running on its own).
const TEXT_CHANGES = {
    'orgNarratorUnusedFields.html': [
        ['Scanning in the background…', 'Scanning…'],
        ['You can leave this page: the scan keeps running, and the results are here when you come back.',
            'Keep this tab open while it runs (you can use other tabs). The results are saved in this browser for next time.'],
        ['The scan runs in the background, as you:', 'The scan runs in this tab, as you:']
    ]
};

/** "@salesforce/apex/X.m" -> the extension's stand-in; "@salesforce/resourceUrl/X" -> a plain URL. */
function salesforceModules() {
    const PREFIX = '\0sf:';
    return {
        name: 'org-narrator-salesforce-modules',
        resolveId(id) {
            if (id.startsWith('@salesforce/')) return PREFIX + id;
            return null;
        },
        load(id) {
            if (!id.startsWith(PREFIX)) return null;
            const spec = id.slice(PREFIX.length);
            if (spec.startsWith('@salesforce/apex/')) {
                const method = spec.slice('@salesforce/apex/'.length);
                return `import { apexMethod } from ${JSON.stringify(API_ENTRY)};\nexport default apexMethod(${JSON.stringify(method)});\n`;
            }
            if (spec.startsWith('@salesforce/resourceUrl/')) {
                return `export default ${JSON.stringify(spec.slice('@salesforce/resourceUrl/'.length) + '.js')};\n`;
            }
            throw new Error(`The extension has no stand-in for ${spec}`);
        }
    };
}

/** The LWC engine reads process.env.NODE_ENV, which a browser page doesn't have. */
function productionMode() {
    return {
        name: 'org-narrator-production-mode',
        transform(code) {
            return code.includes('process.env.NODE_ENV')
                ? { code: code.split('process.env.NODE_ENV').join('"production"'), map: null }
                : null;
        }
    };
}

/**
 * The extension's own light look ("paper and ink"): the app's dark colours are recoloured, then
 * extension/theme/<component>.css is added after them. The Salesforce app keeps its dark theme.
 */
function lightTheme() {
    return {
        name: 'org-narrator-light-theme',
        transform(code, id) {
            const file = id.split('?')[0];
            if (!file.endsWith('.css')) return null;
            const name = path.basename(file, '.css');
            if (!COMPONENTS.includes(name) || !path.resolve(file).startsWith(LWC_DIR)) return null;
            const layer = path.join(EXT, 'theme', `${name}.css`);
            const tokens = readFileSync(path.join(EXT, 'theme', '_tokens.css'), 'utf8');
            const extra = tokens + '\n' + (existsSync(layer) ? readFileSync(layer, 'utf8') : '');
            return { code: `${recolor(code)}\n\n/* ===== Extension theme layer ===== */\n${extra}`, map: null };
        }
    };
}

function textChanges() {
    return {
        name: 'org-narrator-text-changes',
        transform(code, id) {
            const file = path.basename(id.split('?')[0]);
            const changes = TEXT_CHANGES[file];
            if (!changes) return null;
            let out = code;
            for (const [from, to] of changes) {
                if (!out.includes(from)) throw new Error(`${file}: text to change not found: "${from}"`);
                out = out.split(from).join(to);
            }
            return { code: out, map: null };
        }
    };
}

// 1. Engine (same build as the static resource)
execSync('node scripts/build-engine.mjs', { stdio: 'inherit' });

// 2. Screens
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const bundle = await rollup({
    input: path.join(EXT, 'src/main.js'),
    plugins: [
        salesforceModules(),
        textChanges(),
        lightTheme(),
        productionMode(),
        lwc({
            rootDir: path.join(EXT, 'src/modules'),
            modules: [
                ...COMPONENTS.map((c) => ({ name: `c/${c}`, path: path.join(LWC_DIR, c, `${c}.js`) })),
                { dir: path.join(EXT, 'src/modules') }
            ],
            exclude: ['**/extension/src/api/**', '**/extension/src/sf.js'],
            disableSyntheticShadowSupport: true
        })
    ],
    onwarn(warning, warn) {
        if (warning.code === 'CIRCULAR_DEPENDENCY') return;
        warn(warning);
    }
});
await bundle.write({ file: path.join(OUT, 'app.js'), format: 'esm' });
await bundle.close();

// 3. Static files
for (const f of ['manifest.json', 'app.html', 'app.css', 'background.js', 'icons']) {
    const from = path.join(EXT, 'static', f);
    if (existsSync(from)) cpSync(from, path.join(OUT, f), { recursive: true });
}
cpSync(path.join(root, 'force-app/main/default/staticresources/ApexNarrator.js'), path.join(OUT, 'ApexNarrator.js'));
cpSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(OUT, 'THIRD_PARTY_NOTICES.md'));

const manifest = JSON.parse(readFileSync(path.join(OUT, 'manifest.json'), 'utf8'));
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
if (version) {
    manifest.version = version;
    writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
}
console.log(`Built the extension in ${path.relative(root, OUT)} (version ${manifest.version}). Load it in chrome://extensions with "Load unpacked".`);
