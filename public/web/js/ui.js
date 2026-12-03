/**
 * Web UI navigation & ops state (isolated from PWA ui.js).
 */
export const webUi = {
    currentView: 'ops',
    opsSegment: 'overview',
    shaOpen: false,
    opsOverview: null,
    opsError: null,
    syncMessage: '就绪',
    syncTone: 'info',
};

export const WEB_VIEW_TITLES = {
    ops: '运维工作台',
    agent: 'Agent 协同',
    notes: '知识笔记',
    feeds: '随手记',
    bookmarks: '灵感收藏',
};
