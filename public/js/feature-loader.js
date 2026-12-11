/**
 * Route-level lazy loader for below-the-fold feature modules.
 *
 * Why not static imports in app.js: the entry used to pull reader (13.6KB gzip),
 * prompts and upload before the first screen even painted. They are now fetched
 * on the route/interaction that actually needs them, and the SW precaches every
 * chunk so the lazy path still works offline.
 *
 * The promise is cached (not the module value) so two quick navigations cannot
 * run init twice; a failed import drops the cache entry and can be retried.
 */
import { APP_VERSION } from './version.js';

const versionQuery = APP_VERSION ? `?v=${encodeURIComponent(APP_VERSION)}` : '';

const FEATURE_STYLES = {
    reader: `/css/reader.css${versionQuery}`,
    prompts: `/css/prompts.css${versionQuery}`,
    'agent-goals': `/css/agent-goals.css${versionQuery}`,
    ops: `/css/ops.css${versionQuery}`,
    'account-security': `/css/account-security.css${versionQuery}`,
};

const loadedStyles = new Set();

function ensureFeatureStyle(name) {
    const href = FEATURE_STYLES[name];
    if (!href || loadedStyles.has(name) || typeof document === 'undefined') return Promise.resolve();
    const existing = document.querySelector(`link[data-feature-style="${name}"]`);
    if (existing) {
        if (existing.dataset && existing.dataset.styleLoaded === '1') {
            loadedStyles.add(name);
            return Promise.resolve();
        }
        // 清理上次未完成或失败残留的标签，确保重试可重新拉取样式表
        existing.remove();
    }
    return new Promise((resolve) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.setAttribute('data-feature-style', name);
        let settled = false;
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (ok) {
                if (link.dataset) link.dataset.styleLoaded = '1';
                loadedStyles.add(name);
            } else {
                link.remove();
            }
            resolve();
        };
        const timer = setTimeout(() => finish(false), 8000);
        link.onload = () => finish(true);
        link.onerror = () => finish(false);
        document.head.appendChild(link);
    });
}

const LOADERS = {
    reader: () => import(`./reader.js${versionQuery}`).then((m) => m.initReader),
    prompts: () => import(`./prompts.js${versionQuery}`).then((m) => m.initPrompts),
    upload: () => import(`./upload.js${versionQuery}`).then((m) => m.initUpload),
    'agent-goals': () => import(`./agent-goals.js${versionQuery}`).then((m) => m.initAgentGoals),
    ops: () => import(`./ops.js${versionQuery}`).then((m) => m.initOps),
    'account-security': () => import(`./account-security.js${versionQuery}`).then((m) => m.initAccountSecurity),
};

const pending = new Map();
const ready = new Set();

export function isFeatureReady(name) {
    return ready.has(name);
}

export function loadFeature(name) {
    const loader = LOADERS[name];
    if (!loader) return Promise.reject(new Error('Unknown feature: ' + name));
    if (ready.has(name)) return Promise.resolve();
    if (!pending.has(name)) {
        const task = Promise.all([ensureFeatureStyle(name), Promise.resolve().then(loader)])
            .then(([, init]) => {
                const result = init();
                return result && typeof result.then === 'function' ? result : undefined;
            })
            .then(() => { ready.add(name); })
            .catch((err) => {
                pending.delete(name);
                throw err;
            });
        pending.set(name, task);
    }
    return pending.get(name);
}
