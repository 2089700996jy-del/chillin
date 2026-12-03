/**
 * Web UI bootstrap: Corbel-inspired minimalist workbench wired to shared core modules.
 */
import { APP_BUILD_LABEL } from '../js/version.js';
import { state } from '../js/state.js';
import { setHtml } from '../js/trusted-types.js';
import { escapeHtml, initAppTheme, getAppThemeMode, setAppThemeMode } from '../js/utils.js';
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
import { webUi, WEB_VIEW_TITLES } from './js/ui.js';

initAppTheme();

function shortSha(sha) {
    if (!sha) return '—';
    const s = String(sha);
    return s.length > 12 ? s.slice(0, 7) : s;
}

function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('zh-CN', { hour12: false });
}

function canAccessOps(user = state.authUser) {
    return Number(user?.id) === 1;
}

function computeOpsSummary(overview) {
    if (!overview) {
        const isPersonalMode = state.authUser && !canAccessOps(state.authUser);
        return {
            score: isPersonalMode ? 100 : '—',
            deltaLabel: isPersonalMode ? '正常' : '加载中',
            deltaTone: 'ok',
            consistencyLabel: isPersonalMode ? '已就绪' : '检查中',
            consistencyTone: 'ok',
            consistencyText: isPersonalMode ? '个人工作台运行正常' : '正在校验三端版本',
            avgLatencyMs: isPersonalMode ? '正常' : '—',
            taskCount: isPersonalMode ? (state.database?.length || 0) : 0,
            activeAlerts: 0,
            headline: isPersonalMode ? '个人工作台运行正常' : '正在同步运维状态…',
            summary: isPersonalMode
                ? `当前版本 ${APP_BUILD_LABEL}，云端数据与本地索引已同步就绪。`
                : '系统正在自动校验 Worker、Pages 与 D1 数据库运行态。',
            runtimeSha: isPersonalMode ? APP_BUILD_LABEL : '—',
            deploySha: '—',
            qaSha: '—',
        };
    }

    const c = overview.consistency || {};
    const r = overview.runtime || {};
    const dep = (overview.deployments && overview.deployments.latest) || null;
    const qa = (overview.qa && (overview.qa.latestRun || overview.qa.latest)) || null;
    const tasks = Array.isArray(overview.tasks) ? overview.tasks : [];
    const events = Array.isArray(overview.events) ? overview.events : [];

    const activeAlerts = events.filter((ev) => !ev.resolved_at).length;
    const failingTasks = tasks.filter((t) => Number(t.consecutive_failures || 0) > 0 || t.heartbeatStale).length;
    const isConsistent = String(c.status || '').toLowerCase() === 'consistent' || String(c.status || '').toLowerCase() === 'ok';

    let score = 100;
    if (!isConsistent) score -= 12;
    score -= Math.min(30, activeAlerts * 8 + failingTasks * 6);
    score = Math.max(40, score);

    const latencies = tasks.map((t) => Number(t.last_duration_ms || 0)).filter((n) => n > 0);
    const avgLatencyMs = latencies.length
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : 0;

    const healthy = isConsistent && activeAlerts === 0 && failingTasks === 0;
    return {
        score,
        deltaLabel: healthy ? '健康' : `-${100 - score}`,
        deltaTone: healthy ? 'ok' : (score >= 80 ? 'warn' : 'err'),
        consistencyLabel: isConsistent ? '一致' : (c.status || '异常'),
        consistencyTone: isConsistent ? 'ok' : 'warn',
        consistencyText: c.message || (isConsistent ? '三端版本一致' : '检测到版本差异'),
        avgLatencyMs: avgLatencyMs ? `${avgLatencyMs} ms` : '正常',
        taskCount: tasks.length,
        activeAlerts,
        headline: healthy ? '全部系统运行正常' : `发现 ${activeAlerts + failingTasks} 项待关注状态`,
        summary: healthy
            ? 'Worker、Pages 前端与 D1 数据库运行态一致，定时任务与备份巡检均处于正常区间。'
            : (c.message || '部分任务或版本一致性存在波动，建议展开下方详情核验。'),
        runtimeSha: shortSha(r.gitSha),
        deploySha: shortSha(dep && dep.chillin_sha),
        qaSha: shortSha(qa && qa.chillin_sha),
    };
}

function renderOpsView() {
    const overview = webUi.opsOverview;
    const s = computeOpsSummary(overview);
    const tasks = (overview && overview.tasks) || [];
    const events = (overview && overview.events) || [];
    const bv = overview && overview.backups && overview.backups.backupVerify;

    let subSectionHtml = '';
    if (webUi.opsSegment === 'workers') {
        const rows = tasks.length
            ? tasks.map((t) => `
                <div class="web-list-row">
                    <span><strong>${escapeHtml(t.display_name || t.task_key)}</strong> · ${escapeHtml(t.status || 'unknown')}</span>
                    <span class="web-list-meta">失败 ${escapeHtml(String(t.consecutive_failures || 0))} 次 · ${escapeHtml(String(t.last_duration_ms || 0))} ms</span>
                </div>
            `).join('')
            : '<div class="web-list-row"><span>暂无定时任务记录</span><span class="web-list-meta">—</span></div>';
        subSectionHtml = `<div class="web-card-surface">${rows}</div>`;
    } else if (webUi.opsSegment === 'backup') {
        const bvStatus = bv ? `${bv.status || 'unknown'} · ${fmtTime(bv.checked_at || bv.created_at)}` : '暂无校验记录';
        const evRows = events.length
            ? events.slice(0, 8).map((ev) => `
                <div class="web-list-row">
                    <span>${escapeHtml(ev.title || '运维事件')}</span>
                    <span class="web-list-meta">${ev.resolved_at ? '已恢复' : escapeHtml(ev.severity || 'warn')} · ${escapeHtml(fmtTime(ev.last_seen_at))}</span>
                </div>
            `).join('')
            : '<div class="web-list-row"><span>近期无异常聚合事件</span><span class="web-list-meta">正常</span></div>';
        subSectionHtml = `
            <div class="web-card-surface">
                <div class="web-list-row">
                    <span><strong>最近备份完整性校验</strong></span>
                    <span class="web-list-meta">${escapeHtml(bvStatus)}</span>
                </div>
                ${evRows}
            </div>
        `;
    }

    const syncTone = webUi.syncTone === 'error' ? 'error' : (webUi.syncTone === 'warn' ? 'warn' : 'ok');

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">运维工作台</h1>
            <button type="button" id="web-sync-badge" class="web-live-badge web-press">
                <span class="web-live-dot" data-tone="${escapeHtml(syncTone)}"></span>
                <span>${escapeHtml(webUi.syncMessage || '已同步')}</span>
            </button>
        </div>

        <div class="web-controls-row">
            <div class="web-seg-group" role="tablist" aria-label="运维视图切换">
                <button type="button" class="web-seg-btn ${webUi.opsSegment === 'overview' ? 'active' : ''}" data-ops-seg="overview">概览</button>
                <button type="button" class="web-seg-btn ${webUi.opsSegment === 'workers' ? 'active' : ''}" data-ops-seg="workers">Worker & Cron</button>
                <button type="button" class="web-seg-btn ${webUi.opsSegment === 'backup' ? 'active' : ''}" data-ops-seg="backup">备份与事件</button>
            </div>
            <span class="web-date-hint">${escapeHtml(APP_BUILD_LABEL)} · 自动巡检中</span>
            <div class="web-action-btns">
                <button type="button" id="web-ops-refresh" class="web-btn-outline web-press">立即核验</button>
                <button type="button" id="web-ops-sync" class="web-btn-obsidian web-press">同步花园</button>
            </div>
        </div>

        <div class="web-kpi-grid">
            <div class="web-kpi-card web-kpi-card--dark">
                <div class="web-kpi-head"><span>三端版本一致</span><span>SHA</span></div>
                <div class="web-kpi-mid">
                    <div>
                        <div class="web-kpi-val">${escapeHtml(s.consistencyLabel)}</div>
                        <div class="web-delta-row">
                            <span class="web-delta-pill ${escapeHtml(s.consistencyTone)}">${escapeHtml(s.runtimeSha)}</span>
                            <span>运行态</span>
                        </div>
                    </div>
                    <svg width="44" height="38" viewBox="0 0 44 38" aria-hidden="true">
                        <rect x="2" y="14" width="9" height="22" rx="4" fill="#3a3a40"/>
                        <rect x="16" y="9" width="9" height="27" rx="4" fill="#6b6b73"/>
                        <rect x="30" y="3" width="9" height="33" rx="4" fill="#ffffff"/>
                    </svg>
                </div>
                <button type="button" class="web-kpi-foot" data-toggle-sha><span>查看三端 SHA</span><span>→</span></button>
            </div>

            <div class="web-kpi-card web-kpi-card--white">
                <div class="web-kpi-head"><span>任务平均耗时</span><span>ms</span></div>
                <div class="web-kpi-mid">
                    <div>
                        <div class="web-kpi-val">${escapeHtml(String(s.avgLatencyMs))}</div>
                        <div class="web-delta-row">
                            <span class="web-delta-pill ok">边缘直连</span>
                        </div>
                    </div>
                    <svg width="62" height="34" viewBox="0 0 62 34" fill="none" aria-hidden="true">
                        <path d="M2 26 L16 22 L26 24 L38 13 L49 16 L59 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                        <circle cx="59" cy="7" r="3" fill="var(--surface-white)" stroke="currentColor" stroke-width="2"/>
                    </svg>
                </div>
                <button type="button" class="web-kpi-foot" data-jump-seg="workers"><span>查看定时任务</span><span>→</span></button>
            </div>

            <div class="web-kpi-card web-kpi-card--stone">
                <div class="web-kpi-head"><span>监控任务数</span><span>Cron</span></div>
                <div class="web-kpi-mid">
                    <div>
                        <div class="web-kpi-val">${escapeHtml(String(s.taskCount))}</div>
                        <div class="web-delta-row">
                            <span class="web-delta-pill ok">心跳巡检</span>
                        </div>
                    </div>
                    <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
                        <circle cx="22" cy="22" r="17" fill="none" stroke="rgba(20,20,22,0.12)" stroke-width="4"/>
                        <circle cx="22" cy="22" r="17" fill="none" stroke="currentColor" stroke-width="4" stroke-dasharray="107" stroke-dashoffset="10" stroke-linecap="round" transform="rotate(-90 22 22)"/>
                    </svg>
                </div>
                <button type="button" class="web-kpi-foot" data-jump-seg="workers"><span>查看任务列表</span><span>→</span></button>
            </div>

            <div class="web-kpi-card web-kpi-card--stone">
                <div class="web-kpi-head"><span>未处理告警</span><span>24h</span></div>
                <div class="web-kpi-mid">
                    <div>
                        <div class="web-kpi-val">${escapeHtml(String(s.activeAlerts))}</div>
                        <div class="web-delta-row">
                            <span class="web-delta-pill ${s.activeAlerts ? 'warn' : 'ok'}">${s.activeAlerts ? '待关注' : '静默正常'}</span>
                        </div>
                    </div>
                    <svg width="52" height="34" viewBox="0 0 52 34" aria-hidden="true">
                        <rect x="2" y="18" width="4" height="14" rx="2" fill="rgba(20,20,22,0.2)"/>
                        <rect x="9" y="12" width="4" height="20" rx="2" fill="rgba(20,20,22,0.3)"/>
                        <rect x="16" y="16" width="4" height="16" rx="2" fill="rgba(20,20,22,0.2)"/>
                        <rect x="23" y="8" width="4" height="24" rx="2" fill="rgba(20,20,22,0.45)"/>
                        <rect x="30" y="14" width="4" height="18" rx="2" fill="rgba(20,20,22,0.3)"/>
                        <rect x="37" y="5" width="4" height="27" rx="2" fill="rgba(20,20,22,0.6)"/>
                    </svg>
                </div>
                <button type="button" class="web-kpi-foot" data-jump-seg="backup"><span>查看事件记录</span><span>→</span></button>
            </div>
        </div>

        ${subSectionHtml}

        <div class="web-hero-panel">
            <div class="web-hero-main">
                <div class="web-gauge-wrap">
                    <svg width="248" height="130" viewBox="0 0 248 130" aria-hidden="true">
                        <path d="M 28 118 A 96 96 0 0 1 220 118" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="13" stroke-linecap="round"/>
                        <path d="M 28 118 A 96 96 0 0 1 212 82" fill="none" stroke="#ffffff" stroke-width="13" stroke-linecap="round"/>
                        <circle cx="212" cy="82" r="7" fill="#131315" stroke="#ffffff" stroke-width="3.5"/>
                    </svg>
                    <div class="web-gauge-center">
                        <div class="web-gauge-score">${escapeHtml(String(s.score))} <span class="web-delta-pill ${escapeHtml(s.deltaTone)}">${escapeHtml(s.deltaLabel)}</span></div>
                        <div class="web-gauge-sub">of 100 points</div>
                    </div>
                </div>
                <div class="web-hero-copy">
                    <h3>${escapeHtml(s.headline)}</h3>
                    <p>${escapeHtml(s.summary)}</p>
                    <button type="button" class="web-hero-link" data-toggle-sha>${webUi.shaOpen ? '收起三端 SHA 详情 ↑' : '展开三端 SHA 详情 →'}</button>
                </div>
            </div>
            <div class="web-disclosure ${webUi.shaOpen ? 'open' : ''}">
                <div class="web-disclosure-inner">
                    <div class="web-sha-grid">
                        <div class="web-sha-box">Worker 运行态<code>${escapeHtml(s.runtimeSha)}</code></div>
                        <div class="web-sha-box">Worker 部署记录<code>${escapeHtml(s.deploySha)}</code></div>
                        <div class="web-sha-box">跨仓 QA 测试<code>${escapeHtml(s.qaSha)}</code></div>
                    </div>
                </div>
            </div>
        </div>
    `;
}

function renderListView(title, items, mapTitle, mapMeta, emptyText) {
    const rows = items && items.length
        ? items.slice(0, 30).map((item) => `
            <div class="web-list-row">
                <span>${escapeHtml(mapTitle(item))}</span>
                <span class="web-list-meta">${escapeHtml(mapMeta(item))}</span>
            </div>
        `).join('')
        : `<div class="web-list-row"><span>${escapeHtml(emptyText)}</span><span class="web-list-meta">—</span></div>`;

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">${escapeHtml(title)}</h1>
            <button type="button" id="web-sync-badge" class="web-live-badge web-press">
                <span class="web-live-dot" data-tone="${escapeHtml(webUi.syncTone || 'ok')}"></span>
                <span>${escapeHtml(webUi.syncMessage || '已同步')}</span>
            </button>
        </div>
        <div class="web-card-surface">${rows}</div>
    `;
}

function renderCurrentView(view = webUi.currentView) {
    const root = document.getElementById('web-content');
    if (!root) return;

    if (view === 'ops') {
        setHtml(root, renderOpsView());
        bindOpsViewHandlers();
        return;
    }

    if (view === 'notes') {
        setHtml(root, renderListView('知识笔记', state.notesDatabase, (n) => n.title || '未命名笔记', (n) => n.updated_at || n.date || '', '暂无笔记'));
    } else if (view === 'feeds') {
        setHtml(root, renderListView('随手记', state.feedsDatabase, (f) => (f.content || '').slice(0, 90) || '随手记', (f) => f.created_at || '', '暂无随手记'));
    } else if (view === 'bookmarks') {
        setHtml(root, renderListView('灵感收藏', state.bookmarksDatabase, (b) => b.title || b.url || '未命名收藏', (b) => b.url || '', '暂无收藏'));
    } else {
        setHtml(root, renderListView(WEB_VIEW_TITLES[view] || 'Agent 协同', state.database, (w) => w.title || '周记', (w) => w.date || '', '数据已就绪'));
    }

    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
    });
}

function bindOpsViewHandlers() {
    document.querySelectorAll('[data-ops-seg]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.opsSegment = btn.getAttribute('data-ops-seg') || 'overview';
            renderCurrentView('ops');
        });
    });

    document.querySelectorAll('[data-jump-seg]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.opsSegment = btn.getAttribute('data-jump-seg') || 'overview';
            renderCurrentView('ops');
        });
    });

    document.querySelectorAll('[data-toggle-sha]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.shaOpen = !webUi.shaOpen;
            renderCurrentView('ops');
        });
    });

    document.getElementById('web-ops-refresh')?.addEventListener('click', () => {
        fetchOpsOverview();
    });

    const syncTrigger = () => syncFromApi(true).catch(() => {});
    document.getElementById('web-ops-sync')?.addEventListener('click', syncTrigger);
    document.getElementById('web-sync-badge')?.addEventListener('click', syncTrigger);
}

let opsFetchPromise = null;
async function fetchOpsOverview() {
    if (!canAccessOps(state.authUser)) {
        webUi.opsOverview = null;
        webUi.opsError = null;
        if (webUi.currentView === 'ops') renderCurrentView('ops');
        return;
    }
    if (opsFetchPromise) return opsFetchPromise;
    opsFetchPromise = (async () => {
        try {
            webUi.opsOverview = await apiRequest('/api/ops/overview');
            webUi.opsError = null;
        } catch (err) {
            webUi.opsError = err?.message || '获取运维状态失败';
        } finally {
            opsFetchPromise = null;
        }
        if (webUi.currentView === 'ops') renderCurrentView('ops');
    })();
    return opsFetchPromise;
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
    if (authenticated && !webUi.opsOverview) {
        fetchOpsOverview();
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
            await fetchOpsOverview();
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

function bindCommandPalette() {
    const backdrop = document.getElementById('web-cmd-backdrop');
    const input = document.getElementById('web-cmd-input');
    if (!backdrop || !input) return;

    const open = () => {
        backdrop.classList.add('open');
        backdrop.setAttribute('aria-hidden', 'false');
        setTimeout(() => input.focus(), 40);
    };
    const close = () => {
        backdrop.classList.remove('open');
        backdrop.setAttribute('aria-hidden', 'true');
        input.value = '';
    };

    document.getElementById('web-dock-cmd')?.addEventListener('click', open);
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) close();
    });

    window.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            if (backdrop.classList.contains('open')) close();
            else open();
        } else if (e.key === 'Escape' && backdrop.classList.contains('open')) {
            close();
        }
    });

    document.querySelectorAll('[data-cmd]').forEach((item) => {
        item.addEventListener('click', () => {
            const cmd = item.getAttribute('data-cmd') || '';
            if (cmd.startsWith('view:')) {
                window.location.hash = `#/${cmd.slice(5)}`;
            } else if (cmd === 'sync') {
                syncFromApi(true).catch(() => {});
                fetchOpsOverview();
            } else if (cmd === 'theme') {
                const next = getAppThemeMode() === 'dark' ? 'light' : 'dark';
                setAppThemeMode(next);
            }
            close();
        });
    });
}

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-app-version]').forEach((el) => {
        el.textContent = APP_BUILD_LABEL;
    });
    document.title = `Chillin · ${APP_BUILD_LABEL}`;

    bindApiHooks({
        onRefresh: () => renderCurrentView(),
        onAuthChange: updateAuthScreens,
        onSyncStatus: ({ message, tone }) => {
            webUi.syncMessage = message || '已同步';
            webUi.syncTone = tone || 'ok';
            const badge = document.getElementById('web-sync-badge');
            if (badge) renderCurrentView();
        },
    });

    bindWebAuthForm();
    bindSafeLogout();
    bindCommandPalette();
    initWebRouter((view) => renderCurrentView(view));

    document.getElementById('web-theme-toggle')?.addEventListener('click', () => {
        const next = getAppThemeMode() === 'dark' ? 'light' : 'dark';
        setAppThemeMode(next);
    });

    document.getElementById('web-dock-sync')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
        fetchOpsOverview();
    });

    document.querySelector('[data-dock-view="ops"]')?.addEventListener('click', () => {
        window.location.hash = '#/ops';
    });

    // 立即按本地缓存状态显现对应界面，避免等待网络请求时出现空白页
    checkAuth({ skipInboxRefresh: true });

    const sessionPromise = restoreCookieSession()
        .catch(() => false)
        .then(async (ok) => {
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
                await fetchOpsOverview();
                startAutoSyncEngine();
            }
            return ok;
        });
    setSessionInitPromise(sessionPromise);
});
