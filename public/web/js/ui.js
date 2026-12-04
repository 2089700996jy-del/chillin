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
    noteDirty: false,
    noteQuery: '',
    selectedWeeklyId: null,
    creatingWeekly: false,
    weeklyPreview: false,
    weeklyDirty: false,
    weeklyQuery: '',
    feedQuery: '',
    bookmarkQuery: '',
    recentFilter: 'all',
    memorySeed: 0,
    agentGoals: null,
    agentApprovals: null,
    expandedGoalId: null,
    expandedGoalDetail: null,
    clawStatus: null,
    clawQr: null,
    outreachStatus: null,
    aiHistory: [],
    syncMessage: '已同步',
    syncTone: 'ok',
};

export const WEB_VIEW_TITLES = {
    ops: '运维工作台',
    agent: 'Agent 协同',
    weeklies: '周记',
    notes: '知识笔记',
    feeds: '随手记',
    bookmarks: '灵感收藏',
};
