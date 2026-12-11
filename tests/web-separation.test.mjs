import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function runRedirect({
    pathname = '/',
    search = '',
    hash = '#/home',
    userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
    platform = 'Win32',
    maxTouchPoints = 0,
    standalone = false,
    navigatorStandalone = false,
    uaDataMobile = false,
} = {}) {
    const code = await fs.readFile(path.join(root, 'public', 'js', 'device-redirect.js'), 'utf8');
    let redirectedTo = null;
    const sandbox = {
        window: {
            location: {
                pathname,
                search,
                hash,
                replace(url) { redirectedTo = url; },
            },
            matchMedia(q) {
                return { matches: q === '(display-mode: standalone)' ? standalone : false };
            },
            navigator: {
                standalone: navigatorStandalone,
            },
        },
        navigator: {
            userAgent,
            platform,
            maxTouchPoints,
            userAgentData: { mobile: uaDataMobile },
        },
    };
    vm.runInNewContext(code, sandbox);
    return redirectedTo;
}

test('Web Separation - desktop non-PWA browser on / redirects to /web/ preserving hash and search', async () => {
    const dest = await runRedirect({ pathname: '/', search: '?foo=1', hash: '#/notes' });
    assert.equal(dest, '/web/?foo=1#/notes');
});

test('Web Separation - mobile, iPadOS desktop-mode, standalone PWA, and mode=pwa stay on /', async () => {
    assert.equal(await runRedirect({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
    }), null);
    assert.equal(await runRedirect({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        platform: 'MacIntel',
        maxTouchPoints: 5,
    }), null);
    assert.equal(await runRedirect({ standalone: true }), null);
    assert.equal(await runRedirect({ navigatorStandalone: true }), null);
    assert.equal(await runRedirect({ search: '?mode=pwa' }), null);
    assert.equal(await runRedirect({ pathname: '/web/' }), null);
});

test('Web Separation - /web/ shell is isolated from PWA CSS and obeys CSP + Trusted Types', async () => {
    const html = await fs.readFile(path.join(root, 'public', 'web', 'index.html'), 'utf8');
    assert.doesNotMatch(html, /href=["']\/?style\.css/, '/web/index.html must not load PWA root style.css');
    assert.match(html, /href="\/web\/style\.css\?v=/, '/web/index.html must load /web/style.css');
    assert.match(html, /src="\/web\/app\.js\?v=/, '/web/index.html must load /web/app.js');

    const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
        .filter((m) => !/\bsrc\s*=/.test(m[1]));
    assert.equal(inlineScripts.length, 0, '/web/index.html should avoid inline scripts to stay CSP-clean');

    const appJs = await fs.readFile(path.join(root, 'public', 'web', 'app.js'), 'utf8');
    assert.doesNotMatch(appJs, /\.innerHTML\s*=/, '/web/app.js must use setHtml() instead of raw innerHTML');
    assert.match(appJs, /setHtml\(/, '/web/app.js should render via setHtml()');
    assert.doesNotMatch(appJs, /ok\s*\|\|\s*checkAuth\(\)/, '/web/app.js must never short-circuit checkAuth() after restoreCookieSession');
    assert.match(appJs, /const sessionPromise = restoreCookieSession\(\)/, '/web/app.js must pass only restoreCookieSession() to setSessionInitPromise to avoid apiRequest deadlock');

    const opsViewJs = await fs.readFile(path.join(root, 'public', 'web', 'js', 'ops-view.js'), 'utf8');
    assert.match(opsViewJs, /canAccessOps/, '/web/js/ops-view.js must guard /api/ops/overview for non-admin users to avoid 403');

    // Verify every relative import in public/web/ (including nested views/) resolves to an existing file
    const webFiles = [path.join(root, 'public', 'web', 'app.js')];
    const walkWebJs = async (dir) => {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) await walkWebJs(full);
            else if (entry.name.endsWith('.js')) webFiles.push(full);
        }
    };
    await walkWebJs(path.join(root, 'public', 'web', 'js'));
    for (const file of webFiles) {
        const src = await fs.readFile(file, 'utf8');
        for (const m of src.matchAll(/(?:import|export)\s+(?:[\s\S]*?)\s+from\s+['"](\.[^'"]+)['"]/g)) {
            const target = path.resolve(path.dirname(file), m[1].split('?')[0]);
            await assert.doesNotReject(fs.access(target), `Missing import target ${m[1]} in ${path.relative(root, file)}`);
        }
        for (const m of src.matchAll(/(?:import|export)\s*\{([^}]+)\}\s*from\s+['"](\.[^'"]+)['"]/g)) {
            const target = path.resolve(path.dirname(file), m[2].split('?')[0]);
            const targetSrc = await fs.readFile(target, 'utf8');
            for (const spec of m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean)) {
                const hasExport = new RegExp(
                    `export\\s+(?:async\\s+)?(?:function|const|let|var)\\s+${spec}\\b|export\\s*\\{[^}]*\\b${spec}\\b`
                ).test(targetSrc);
                assert.ok(hasExport, `Missing named export "${spec}" in ${path.relative(root, target)} imported by ${path.relative(root, file)}`);
            }
        }
    }
});
