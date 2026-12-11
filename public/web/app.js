/**
 * Web UI bootstrap: Corbel-inspired minimalist workbench wired to shared core modules.
 */
import { APP_BUILD_LABEL } from '../js/version.js';
import { state } from '../js/state.js';
import { setHtml } from '../js/trusted-types.js';
import { initAppTheme, getAppThemeMode, setAppThemeMode } from '../js/utils.js';
import {
    apiRequest,
    bindApiHooks,
    checkAuth,
    loadLocalData,
    logout,
    restoreCookieSession,
    setSessionInitPromise,
    startAutoSyncEngine,
    syncFromApi,
} from '../js/api.js';
import { initWebRouter } from './js/router.js';
import { webUi } from './js/ui.js';
import { canAccessOps, fetchOpsOverview, maybeAutoRefreshOps, renderOpsView, bindOpsViewHandlers } from './js/ops-view.js';
import { bindCommandPalette } from './js/cmd-palette.js';
import {
    renderFeedsView,
    bindFeedsHandlers,
    renderNotesView,
    bindNotesHandlers,
    renderBookmarksView,
    bindBookmarksHandlers,
    renderWeekliesView,
    bindWeekliesHandlers,
} from './js/garden-views.js';
import { fetchAgentData, renderAgentView, bindAgentHandlers } from './js/agent-view.js';
import { bindAiDrawer } from './js/ai-drawer.js';
import { bindSettingsDrawer } from './js/settings-drawer.js';

initAppTheme();

let lastRenderedView = null;

function renderCurrentView(view = webUi.currentView) {
    const root = document.getElementById('web-content');
    if (!root) return;

    const viewChanged = view !== lastRenderedView;
    lastRenderedView = view;

    document.querySelectorAll('[data-dock-view]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-dock-view') === view);
    });

    if (viewChanged) {
        root.classList.remove('is-entering');
        void root.offsetWidth;
        root.classList.add('is-entering');
    }

    if (view === 'ops') {
        if (webUi.opsOverview && canAccessOps(state.authUser)) {
            maybeAutoRefreshOps(() => {
                if (webUi.currentView === 'ops') renderCurrentView('ops');
            });
        }
        setHtml(root, renderOpsView());
        bindOpsViewHandlers(renderCurrentView);
        return;
    }
    if (view === 'feeds') {
        setHtml(root, renderFeedsView());
        bindFeedsHandlers(renderCurrentView);
        return;
    }
    if (view === 'notes') {
        setHtml(root, renderNotesView());
        bindNotesHandlers(renderCurrentView);
        return;
    }
    if (view === 'bookmarks') {
        setHtml(root, renderBookmarksView());
        bindBookmarksHandlers(renderCurrentView);
        return;
    }
    if (view === 'weeklies') {
        setHtml(root, renderWeekliesView());
        bindWeekliesHandlers(renderCurrentView);
        return;
    }
    if (view === 'agent') {
        if (webUi.agentGoals === null && (state.authToken || state.cookieSession)) {
            fetchAgentData(() => {
                if (webUi.currentView === 'agent') renderCurrentView('agent');
            });
        }
        setHtml(root, renderAgentView());
        bindAgentHandlers(renderCurrentView);
    }
}

function updateAuthScreens({ authenticated, user }) {
    const authScreen = document.getElementById('web-auth-screen');
    const appScreen = document.getElementById('web-app-screen');
    const initialsEl = document.getElementById('web-user-initials');

    if (authScreen) authScreen.classList.toggle('is-hidden', !!authenticated);
    if (appScreen) appScreen.classList.toggle('is-hidden', !authenticated);

    if (initialsEl && user?.username) {
        initialsEl.textContent = String(user.username).slice(0, 2).toUpperCase();
    }
    if (authenticated && canAccessOps(user) && !webUi.opsOverview) {
        fetchOpsOverview(() => {
            if (webUi.currentView === 'ops') renderCurrentView('ops');
        });
    }
}

function bindWebAuthForm() {
    const form = document.getElementById('web-auth-form');
    const errWrap = document.getElementById('web-auth-err-wrap');
    const errEl = document.getElementById('web-auth-error');
    const pwInput = document.getElementById('web-auth-password');

    document.getElementById('web-toggle-pw')?.addEventListener('click', () => {
        if (pwInput) pwInput.type = pwInput.type === 'password' ? 'text' : 'password';
    });

    if (!form) return;
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = document.getElementById('web-auth-username')?.value.trim() || '';
        const password = pwInput?.value.trim() || '';
        const submitBtn = document.getElementById('web-auth-submit');

        if (errWrap) errWrap.classList.remove('open');
        if (!username || !password) {
            if (errEl) errEl.textContent = '请输入账号和密码';
            if (errWrap) errWrap.classList.add('open');
            form.classList.remove('web-shake');
            void form.offsetWidth;
            form.classList.add('web-shake');
            return;
        }

        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = '正在校验会话…';
        }
        try {
            const data = await apiRequest('/api/auth/login', {
                method: 'POST',
                body: JSON.stringify({ username, password }),
            });
            if (data?.token) {
                state.authToken = data.token;
                localStorage.setItem('chillin_token', data.token);
            }
            if (data?.user) {
                state.authUser = data.user;
                localStorage.setItem('chillin_user', JSON.stringify(data.user));
            }
            state.cookieSession = true;
            checkAuth();
            await syncFromApi(true);
            await fetchOpsOverview(() => {
                if (webUi.currentView === 'ops') renderCurrentView('ops');
            });
        } catch (err) {
            if (errEl) errEl.textContent = err?.message || '登录失败';
            if (errWrap) errWrap.classList.add('open');
            form.classList.remove('web-shake');
            void form.offsetWidth;
            form.classList.add('web-shake');
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = '进入工作台';
            }
        }
    });
}

function bindSafeLogout() {
    const btn = document.getElementById('web-user-btn');
    const initialsEl = document.getElementById('web-user-initials');
    if (!btn || !initialsEl) return;
    let armed = false;
    let timer = null;

    btn.addEventListener('click', () => {
        if (!armed) {
            armed = true;
            initialsEl.textContent = '确认退出？';
            btn.classList.add('armed');
            clearTimeout(timer);
            timer = setTimeout(() => {
                armed = false;
                btn.classList.remove('armed');
                initialsEl.textContent = (state.authUser?.username || 'AD').slice(0, 2).toUpperCase();
            }, 2200);
            return;
        }
        clearTimeout(timer);
        armed = false;
        btn.classList.remove('armed');
        logout();
    });
}

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-app-version]').forEach((el) => {
        el.textContent = APP_BUILD_LABEL;
    });

    // 若浏览器此前注册过 PWA Service Worker，触发一次后台更新以清掉旧缓存规则
    if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistration) {
        navigator.serviceWorker.getRegistration('/').then((reg) => reg?.update()).catch(() => {});
    }

    bindApiHooks({
        onRefresh: () => renderCurrentView(),
        onAuthChange: updateAuthScreens,
        onSyncStatus: ({ message, tone }) => {
            const cleanMsg = (message || '').trim();
            webUi.syncMessage = cleanMsg || '已同步';
            if (!cleanMsg) {
                webUi.syncTone = 'ok';
            } else if (tone === 'error') {
                webUi.syncTone = 'error';
            } else if (tone === 'warn' || cleanMsg.includes('同步中') || cleanMsg.includes('正在')) {
                webUi.syncTone = 'warn';
            } else {
                webUi.syncTone = 'ok';
            }
            const badge = document.getElementById('web-sync-badge');
            if (!badge) return;
            const dot = badge.querySelector('.web-live-dot');
            const label = badge.querySelector('span:last-child');
            if (dot) dot.setAttribute('data-tone', webUi.syncTone);
            if (label) label.textContent = webUi.syncMessage;
        },
    });

    bindWebAuthForm();
    bindSafeLogout();
    bindAiDrawer();
    bindSettingsDrawer();
    bindCommandPalette({
        onRefreshOps: () => fetchOpsOverview(() => renderCurrentView('ops')),
        onRender: renderCurrentView,
    });
    initWebRouter((view) => renderCurrentView(view));

    document.getElementById('web-theme-toggle')?.addEventListener('click', () => {
        const next = getAppThemeMode() === 'dark' ? 'light' : 'dark';
        setAppThemeMode(next);
    });

    document.getElementById('web-dock-sync')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        if (btn?.classList.contains('is-syncing')) return;
        btn?.classList.add('is-syncing');
        try {
            await Promise.allSettled([
                syncFromApi(true),
                fetchOpsOverview(() => {
                    if (webUi.currentView === 'ops') renderCurrentView('ops');
                }),
            ]);
        } finally {
            btn?.classList.remove('is-syncing');
        }
    });

    document.querySelector('[data-dock-view="ops"]')?.addEventListener('click', () => {
        window.location.hash = '#/ops';
    });

    checkAuth({ skipInboxRefresh: true });

    // 注意：setSessionInitPromise 只能包裹 restoreCookieSession() 本身，
    // 绝不能包裹 syncFromApi/fetchOpsOverview，否则 apiRequest 等待 sessionInitPromise 会死锁。
    const sessionPromise = restoreCookieSession().catch(() => false);
    setSessionInitPromise(sessionPromise);

    sessionPromise.then(async (ok) => {
        try {
            await loadLocalData();
        } catch (err) {
            console.warn('[web] loadLocalData failed:', err);
        }
        renderCurrentView();
        const authenticated = checkAuth() || ok;
        if (authenticated) {
            updateAuthScreens({ authenticated: true, user: state.authUser });
            await syncFromApi(false).catch(() => {});
            await fetchOpsOverview(() => {
                if (webUi.currentView === 'ops') renderCurrentView('ops');
            });
            startAutoSyncEngine();
        }
        return ok;
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && webUi.currentView === 'ops') {
            maybeAutoRefreshOps(() => {
                if (webUi.currentView === 'ops') renderCurrentView('ops');
            });
        }
    });
});
