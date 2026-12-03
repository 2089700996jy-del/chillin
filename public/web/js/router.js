/**
 * Web UI hash router: defaults to #/ops (Ops Workbench as home).
 */
import { webUi, WEB_VIEW_TITLES } from './ui.js';

const VALID_VIEWS = new Set(Object.keys(WEB_VIEW_TITLES));

export function parseWebHash(hash = window.location.hash) {
    const raw = String(hash || '').replace(/^#\/?/, '').trim();
    if (!raw || raw === 'home') return 'ops';
    const [view] = raw.split('/');
    return VALID_VIEWS.has(view) ? view : 'ops';
}

export function initWebRouter(onRouteChange) {
    const apply = () => {
        const view = parseWebHash(window.location.hash);
        webUi.currentView = view;

        document.querySelectorAll('#web-nav .web-top-pill').forEach((item) => {
            const active = item.getAttribute('data-view') === view;
            item.classList.toggle('active', active);
            if (active) item.setAttribute('aria-current', 'page');
            else item.removeAttribute('aria-current');
        });

        if (typeof onRouteChange === 'function') onRouteChange(view);
    };

    window.addEventListener('hashchange', apply);
    if (!window.location.hash || window.location.hash === '#/home') {
        history.replaceState(null, '', '#/ops');
    }
    apply();
    return apply;
}
