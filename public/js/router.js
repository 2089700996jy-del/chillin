/** Hash router: view switching, history stack, mobile bottom nav. */
import { state } from './state.js';
import { ui } from './ui.js';
import { actions } from './actions.js';
import { openSecurityModal } from './auth.js';
import { applyAppTheme } from './utils.js';
import { loadFeature } from './feature-loader.js';

const warnLazy = (name) => (err) => console.error('[lazy] ' + name + ' failed', err);

export function initRouter() {
    const views = document.querySelectorAll('.view-section');
    const navItems = document.querySelectorAll('.nav-item, .mobile-tab-item');
    const btnBack = document.getElementById('btn-back');
    const navMenu = document.getElementById('nav-menu');
    const fabBtn = document.getElementById('btn-create-new');
    const mobileBottomNav = document.getElementById('mobile-bottom-nav');

    const MAIN_VIEWS = new Set(['home', 'feeds', 'notes', 'bookmarks', 'reader', 'agent', 'ops']);

    const buildHashForView = (viewId) => {
    if (viewId === 'article' && ui.currentArticleId != null) return `#/article/${ui.currentArticleId}`;
    if (viewId === 'editor') {
        const id = document.getElementById('edit-id')?.value;
        return id ? `#/editor/${id}` : '#/editor';
    }
    if (viewId === 'note-editor') {
        const id = ui.currentNoteId || document.getElementById('edit-note-id')?.value;
        return id ? `#/note-editor/${id}` : '#/note-editor';
    }
    if (viewId === 'bookmark-editor') return '#/bookmark-editor';
    if (viewId === 'prompt-editor') return '#/prompt-editor';
    if (viewId === 'reader-book') return '#/reader-book';
    if (viewId === 'ai') return '#/ai';
    if (viewId === 'agent') return '#/agent';
    if (viewId === 'ops') return '#/ops';
    return `#/${viewId || 'home'}`;
};

const parseHashRoute = (hash = location.hash) => {
    const raw = String(hash || '').replace(/^#\/?/, '').trim();
    if (!raw) return { view: 'home' };
    const [view, id] = raw.split('/');
    return { view: view || 'home', id: id || null };
};

const applyRoute = (route) => {
    if (!route || !route.view) return;
    if (route.view === 'ai') {
        const modal = document.getElementById('ai-chat-modal');
        if (modal) modal.classList.add('show');
        ui.aiModalInHistory = true;
        loadFeature('agent-goals').catch(warnLazy('agent-goals'));
        return;
    }
    const modal = document.getElementById('ai-chat-modal');
    if (modal) modal.classList.remove('show');
    ui.aiModalInHistory = false;

    if (route.view === 'article' && route.id) {
        const item = state.database.find(d => String(d.id) === String(route.id));
        if (item) {
            actions.openArticle(item, { skipHistory: true });
            return;
        }
        switchView('home', { skipHistory: true });
        return;
    }
    if (route.view === 'editor') {
        loadFeature('upload').catch(warnLazy('upload'));
        actions.openWeeklyEditor(route.id ? Number(route.id) || route.id : null, { skipHistory: true });
        return;
    }
    if (route.view === 'note-editor') {
        loadFeature('upload').catch(warnLazy('upload'));
        actions.openNoteEditor(route.id ? Number(route.id) || route.id : null, { skipHistory: true });
        return;
    }
    if (route.view === 'bookmark-editor') {
        switchView('bookmark-editor', { skipHistory: true });
        return;
    }
    if (route.view === 'prompt-editor') {
        loadFeature('prompts')
            .then(() => switchView('prompt-editor', { skipHistory: true }))
            .catch((err) => { warnLazy('prompts')(err); switchView('bookmarks', { skipHistory: true }); });
        return;
    }
    if (route.view === 'reader-book') {
        loadFeature('reader')
            .then(() => {
                if ((document.querySelector('.view-section.active')?.id || '') !== 'view-reader-book') switchView('reader', { skipHistory: true });
                else switchView('reader-book', { skipHistory: true });
            })
            .catch(warnLazy('reader'));
        return;
    }
    if (route.view === 'settings') {
        openSecurityModal();
        if (typeof location !== 'undefined' && location.hash.includes('focus=backup')) {
            setTimeout(() => {
                document.getElementById('backup-section-card')?.scrollIntoView({ behavior: 'smooth' });
            }, 120);
        }
        return;
    }
    if (MAIN_VIEWS.has(route.view)) {
        if (route.view === 'reader') {
            loadFeature('reader')
                .then(() => switchView('reader', { skipHistory: true }))
                .catch((err) => { warnLazy('reader')(err); switchView('reader', { skipHistory: true }); });
        } else if (route.view === 'bookmarks') {
            loadFeature('prompts')
                .then(() => switchView('bookmarks', { skipHistory: true }))
                .catch((err) => { warnLazy('prompts')(err); switchView('bookmarks', { skipHistory: true }); });
        } else if (route.view === 'agent') {
            loadFeature('agent-goals')
                .then(() => switchView('agent', { skipHistory: true }))
                .catch((err) => { warnLazy('agent-goals')(err); switchView('agent', { skipHistory: true }); });
        } else if (route.view === 'ops') {
            loadFeature('ops')
                .then(() => switchView('ops', { skipHistory: true }))
                .catch((err) => { warnLazy('ops')(err); switchView('ops', { skipHistory: true }); });
        } else {
            switchView(route.view, { skipHistory: true });
        }
        return;
    }
    switchView('home', { skipHistory: true });
};

const switchView = (targetViewId, opts = {}) => {
    targetViewId = String(targetViewId || '').replace(/^view-/, '');
    const { skipHistory = false, replaceHistory = false } = opts;
    const targetEl = document.getElementById(`view-${targetViewId}`);
    if (!targetEl) return;

    const prevActiveId = document.querySelector('.view-section.active')?.id || '';
    if (prevActiveId === 'view-reader-book' && targetViewId !== 'reader-book') {
        actions.clearReaderSession?.();
        document.getElementById('view-reader-book')?.classList.remove('zen-mode');
    }

    views.forEach(view => view.classList.remove('active'));
    targetEl.classList.add('active');
    
    if (MAIN_VIEWS.has(targetViewId)) {
        ui.currentActiveNavView = targetViewId;
        navItems.forEach(item => { item.classList.remove('active'); item.removeAttribute('aria-current'); });
        const activeNavs = document.querySelectorAll(`.nav-item[data-view="${targetViewId}"], .mobile-tab-item[data-view="${targetViewId}"]`);
        activeNavs.forEach(nav => { nav.classList.add('active'); nav.setAttribute('aria-current', 'page'); });
        // Always leave reader chrome when on a main tab (fixes swipe-back theme leak)
        document.body.classList.remove('dark-reader-body', 'eyecare-reader-body', 'in-reader-book');
        document.documentElement.classList.remove('dark-reader-body', 'eyecare-reader-body', 'in-reader-book');
        const readerLayout = document.querySelector('.reader-layout');
        if (readerLayout) readerLayout.classList.remove('dark-reader', 'eyecare-reader');
        // 回到应用级外观（批次 A）：不要固定刷成浅色，深色主题下会闪状态栏
        applyAppTheme();
        if (targetViewId === 'reader') {
            loadFeature('reader')
                .then(() => setTimeout(() => actions.renderBookshelf?.(), 100))
                .catch(warnLazy('reader'));
        } else if (targetViewId === 'notes') {
            actions.renderNotes?.();
        } else if (targetViewId === 'bookmarks') {
            actions.renderBookmarks?.();
            loadFeature('prompts').catch(warnLazy('prompts'));
        } else if (targetViewId === 'feeds') {
            actions.renderFeeds();
        } else if (targetViewId === 'home') {
            actions.renderCards?.();
            actions.renderHeatmap();
        } else if (targetViewId === 'agent') {
            loadFeature('agent-goals')
                .then(() => actions.renderAgentCockpit?.())
                .catch(warnLazy('agent-goals'));
        } else if (targetViewId === 'ops') {
            loadFeature('ops')
                .then(() => actions.renderOpsConsole?.())
                .catch(warnLazy('ops'));
        }
    }

    const mainApp = document.querySelector('.notion-app');
    if (mainApp) {
        if (targetViewId === 'agent' || targetViewId === 'ops') mainApp.classList.add('wide-workspace');
        else mainApp.classList.remove('wide-workspace');
    }

    if (targetViewId === 'editor' || targetViewId === 'note-editor') {
        loadFeature('upload').catch(warnLazy('upload'));
    }

    // Update FAB label
    const fabLabel = document.getElementById('fab-label');
    const fabLabels = { home: '记录新片段', feeds: '记录随手记', notes: '记录新笔记', bookmarks: '收藏新链接', reader: '导入新书', agent: '创建新目标' };
    if (fabLabel && fabLabels[targetViewId]) fabLabel.textContent = fabLabels[targetViewId];
    // 无障碍：可见文本之外的按钮也要能被读屏叫出准确动作
    if (fabBtn && fabLabels[targetViewId]) fabBtn.setAttribute('aria-label', fabLabels[targetViewId]);

    if (targetViewId === 'article' || targetViewId === 'editor' || targetViewId === 'note-editor' || targetViewId === 'bookmark-editor' || targetViewId === 'prompt-editor' || targetViewId === 'reader-book') {
        navMenu.style.display = 'none';
        btnBack.style.display = 'inline-flex';
        fabBtn.classList.add('hidden');
        fabBtn.style.display = 'none';
        if (mobileBottomNav) {
            mobileBottomNav.style.display = 'none';
            mobileBottomNav.classList.add('hidden');
            mobileBottomNav.classList.remove('scroll-hidden');
            mobileBottomNav.removeAttribute('inert');
        }
        document.body.classList.add('hide-bottom-nav');
    } else {
        navMenu.style.display = '';
        btnBack.style.display = 'none';
        if (mobileBottomNav) {
            mobileBottomNav.style.display = '';
            mobileBottomNav.classList.remove('hidden', 'scroll-hidden');
            mobileBottomNav.removeAttribute('inert');
        }
        document.body.classList.remove('hide-bottom-nav');

        // 随手记与 Agent 操作台/系统运维页面已有页内交互，隐藏右下角悬浮 + 按钮
        if (targetViewId === 'feeds' || targetViewId === 'agent' || targetViewId === 'ops') {
            fabBtn.classList.add('hidden');
            fabBtn.style.display = 'none';
        } else {
            fabBtn.classList.remove('hidden');
            fabBtn.style.display = '';
        }
    }

    if (targetViewId === 'reader-book') {
        document.body.classList.add('in-reader-book');
        document.documentElement.classList.add('in-reader-book');
    } else {
        document.body.classList.remove('in-reader-book');
        document.documentElement.classList.remove('in-reader-book');
    }

    window.scrollTo(0, 0);

    if (!skipHistory && !ui.historyNavLock) {
        const hash = buildHashForView(targetViewId);
        const histState = { view: targetViewId, articleId: ui.currentArticleId, noteId: ui.currentNoteId };
        if (replaceHistory || !location.hash) {
            history.replaceState(histState, '', hash);
        } else if (location.hash !== hash) {
            history.pushState(histState, '', hash);
        } else {
            history.replaceState(histState, '', hash);
        }
    }
};

const goBackOrHome = () => {
    document.body.classList.remove('dark-reader-body', 'eyecare-reader-body');
    const finish = () => {
        if (window.history.length > 1 && location.hash && !MAIN_VIEWS.has(parseHashRoute().view)) {
            history.back();
            return;
        }
        switchView(ui.currentActiveNavView);
        ui.currentArticleId = null;
        ui.currentNoteId = null;
    };
    const activeView = document.querySelector('.view-section.active');
    if (activeView && activeView.id === 'view-editor') {
        actions.handleExitWeeklyEditor(finish);
    } else if (activeView && activeView.id === 'view-note-editor') {
        if (actions.handleExitNoteEditor) {
            actions.handleExitNoteEditor(finish);
        } else {
            finish();
        }
    } else {
        finish();
    }
};

navItems.forEach(item => {
    item.addEventListener('click', (e) => {
        e.preventDefault();
        const targetEl = e.currentTarget || e.target.closest('[data-view]');
        const view = targetEl ? targetEl.dataset.view : null;
        if (view) switchView(view);
    });
});

btnBack.addEventListener('click', () => {
    const activeView = document.querySelector('.view-section.active');
    if (activeView && activeView.id === 'view-reader-book') {
        window.closeReaderBook?.();
        return;
    }
    goBackOrHome();
});

window.addEventListener('popstate', (e) => {
    const intended = (e.state && e.state.view)
        ? { view: e.state.view, id: e.state.articleId || e.state.noteId || null }
        : parseHashRoute();

    const applyIntended = () => {
        ui.historyNavLock = true;
        try {
            applyRoute(intended);
            let hash = '#/home';
            if (intended.view === 'ai') hash = '#/ai';
            else if (intended.id) hash = `#/${intended.view}/${intended.id}`;
            else hash = `#/${intended.view || 'home'}`;
            history.replaceState(
                { view: intended.view, articleId: intended.id, noteId: intended.id },
                '',
                hash
            );
        } finally {
            ui.historyNavLock = false;
        }
    };

    const activeView = document.querySelector('.view-section.active');
    if (activeView && activeView.id === 'view-editor' && actions.hasUnsavedChanges()) {
        // 先顶回编辑页 hash，避免取消确认后 URL 已离开编辑器
        history.pushState({ view: 'editor', articleId: ui.currentArticleId }, '', buildHashForView('editor'));
        actions.handleExitWeeklyEditor(applyIntended);
        return;
    }
    if (activeView && activeView.id === 'view-note-editor' && actions.hasUnsavedNoteChanges && actions.hasUnsavedNoteChanges()) {
        history.pushState({ view: 'note-editor', noteId: ui.currentNoteId }, '', buildHashForView('note-editor'));
        if (actions.handleExitNoteEditor) {
            actions.handleExitNoteEditor(applyIntended);
        } else {
            applyIntended();
        }
        return;
    }
    applyIntended();
});

fabBtn.addEventListener('click', () => {
    if (ui.currentActiveNavView === 'home') actions.openWeeklyEditor(null);
    else if (ui.currentActiveNavView === 'notes') actions.openNoteEditor(null);
    else if (ui.currentActiveNavView === 'bookmarks') {
        const isPromptsActive = document.querySelector('.segment-btn.active[data-subtab="prompts"]');
        if (isPromptsActive) {
            loadFeature('prompts')
                .then(() => actions.openPromptEditor?.())
                .catch(warnLazy('prompts'));
        } else {
            actions.openBookmarkEditor?.();
        }
    }
    else if (ui.currentActiveNavView === 'reader') document.getElementById('book-file-input').click();
});



    actions.switchView = switchView;
    actions.applyRoute = applyRoute;
    actions.parseHashRoute = parseHashRoute;

    return { switchView, applyRoute, parseHashRoute, goBackOrHome, buildHashForView };
}
