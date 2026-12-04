/**
 * Web UI navigation, ops, garden & agent state (isolated from PWA ui.js).
 */
export const webUi = {
    currentView: 'ops',
    opsSegment: 'overview',
    shaOpen: false,
    opsOverview: null,
    opsTaskRuns: null,
    opsError: null,
    selectedNoteId: null,
    creatingNote: false,
    notePreview: false,
    selectedWeeklyId: null,
    creatingWeekly: false,
    weeklyPreview: false,
    agentGoals: null,
    agentApprovals: null,
    clawStatus: null,
    outreachStatus: null,
    aiHistory: [],
    syncMessage: '就绪',
    syncTone: 'info',
};

export const WEB_VIEW_TITLES = {
    ops: '运维工作台',
    agent: 'Agent 协同',
    weeklies: '周记',
    notes: '知识笔记',
    feeds: '随手记',
    bookmarks: '灵感收藏',
};
