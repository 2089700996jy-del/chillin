/**
 * Personal Workbench & on-demand Ops Inspection view for /web/.
 */
import { APP_BUILD_LABEL } from '../../js/version.js';
import { state } from '../../js/state.js';
import { escapeHtml, getEast8Time, showToast } from '../../js/utils.js';
import {
    apiRequest,
    apiSyncFeed,
    computeBackupGuardStatus,
    downloadBackupZip,
    saveFeedsDatabase,
    stampLocalUpdate,
    syncFromApi,
} from '../../js/api.js';
import { webUi } from './ui.js';

export function canAccessOps(user = state.authUser) {
    return Number(user?.id) === 1;
}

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

let opsFetchPromise = null;
let lastOpsFetchAt = 0;
let opsPollTimer = null;
let opsPollAttempts = 0;

function clearOpsPoll() {
    if (opsPollTimer) {
        clearTimeout(opsPollTimer);
        opsPollTimer = null;
    }
}

export function maybeAutoRefreshOps(onUpdated) {
    if (!canAccessOps(state.authUser)) return;
    if (!state.authToken && !state.cookieSession) return;
    if (Date.now() - lastOpsFetchAt < 20000) return;
    fetchOpsOverview(onUpdated);
}

export async function fetchOpsOverview(onUpdated) {
    if (!canAccessOps(state.authUser)) {
        clearOpsPoll();
        webUi.opsOverview = null;
        webUi.opsTaskRuns = null;
        webUi.opsError = null;
        if (typeof onUpdated === 'function') onUpdated();
        return;
    }
    if (opsFetchPromise) return opsFetchPromise;
    clearOpsPoll();
    opsFetchPromise = (async () => {
        try {
            const [overview, runsResp] = await Promise.all([
                apiRequest('/api/ops/overview'),
                apiRequest('/api/ops/task-runs?includeHeartbeat=0&limit=20').catch(() => null),
            ]);
            lastOpsFetchAt = Date.now();
            webUi.opsOverview = overview;
            webUi.opsTaskRuns = (runsResp && Array.isArray(runsResp.runs)) ? runsResp.runs : [];
            webUi.opsError = null;

            const qa = overview && overview.qa && (overview.qa.latestRun || overview.qa.latest);
            const cStatus = String(overview?.consistency?.status || '').toLowerCase();
            const isPending = (qa && qa.status && qa.status !== 'completed') || (cStatus === 'warning' && (!qa || qa.status !== 'completed'));
            if (isPending && opsPollAttempts < 15) {
                opsPollAttempts += 1;
                opsPollTimer = setTimeout(() => {
                    if (webUi.currentView === 'ops' && document.visibilityState !== 'hidden') {
                        fetchOpsOverview(onUpdated);
                    }
                }, 20000);
            } else {
                opsPollAttempts = 0;
            }
        } catch (err) {
            webUi.opsError = err?.message || '获取运维状态失败';
        } finally {
            opsFetchPromise = null;
        }
        if (typeof onUpdated === 'function') onUpdated();
    })();
    return opsFetchPromise;
}

function computeOpsSummary(overview) {
    if (!overview) {
        return {
            ready: false,
            consistencyLabel: '检查中',
            isConsistent: true,
            taskCount: 0,
            attentionItems: [],
            runtimeSha: '—',
            deploySha: '—',
            qaSha: '—',
            consistencyMessage: '',
            qaDetail: '',
            qaRunUrl: '',
            deployDetail: '',
        };
    }

    const c = overview.consistency || {};
    const r = overview.runtime || {};
    const dep = (overview.deployments && overview.deployments.latest) || null;
    const qa = (overview.qa && (overview.qa.latestRun || overview.qa.latest)) || null;
    const tasks = Array.isArray(overview.tasks) ? overview.tasks : [];
    const events = Array.isArray(overview.events) ? overview.events : [];

    const cRaw = String(c.status || '').toLowerCase();
    const isConsistent = cRaw === 'consistent' || cRaw === 'ok';
    const consistencyLabel = isConsistent ? '一致' : (cRaw === 'warning' || cRaw === 'degraded' ? '需关注' : '异常');

    const attentionItems = [];
    if (!isConsistent) {
        attentionItems.push({
            label: c.message || '三端 SHA、部署或 QA 尚未全部一致',
            seg: 'sha',
            cta: '核对 SHA',
        });
    }
    const failingTasks = tasks.filter((t) => {
        const st = String(t.status || '').toLowerCase();
        const isLongPoll = t.task_key === 'bot_claw_poll';
        return Number(t.consecutive_failures || 0) > 0 || st === 'failed' || st === 'error' || (!isLongPoll && t.nearTimeout);
    });
    for (const t of failingTasks) {
        const reason = t.nearTimeout ? '接近超时' : `连续失败 ${t.consecutive_failures || 1} 次`;
        attentionItems.push({
            label: `${t.display_name || t.task_key} · ${reason}`,
            seg: 'workers',
            cta: '查看任务',
        });
    }
    const unresolvedEvents = events.filter((ev) => !ev.resolved_at);
    for (const ev of unresolvedEvents) {
        attentionItems.push({
            label: ev.title || '未恢复告警事件',
            seg: 'backup',
            cta: '查看事件',
        });
    }

    const qaConclusion = qa ? (qa.conclusion || qa.status || '') : '';
    const qaCounts = qa && (qa.passed_count != null || qa.failed_count != null)
        ? `通过 ${qa.passed_count ?? 0} / 失败 ${qa.failed_count ?? 0}`
        : '';
    const qaDetail = qa
        ? [qaConclusion, qaCounts, qa.summary].filter(Boolean).join(' · ')
        : '';
    const qaRunUrl = qa && /^https:\/\//i.test(String(qa.run_url || '')) ? String(qa.run_url) : '';
    const deployDetail = dep ? (dep.conclusion || '') : '';

    return {
        ready: true,
        consistencyLabel,
        isConsistent,
        taskCount: tasks.length,
        attentionItems,
        runtimeSha: shortSha(r.gitSha),
        deploySha: shortSha(dep && dep.chillin_sha),
        qaSha: shortSha(qa && qa.chillin_sha),
        consistencyMessage: c.message || '',
        qaDetail,
        qaRunUrl,
        deployDetail,
    };
}

function collectAllItems() {
    const items = [];
    const toTs = (item) => {
        const raw = item.updated_at || item.created_at || item.date;
        const parsed = raw ? Date.parse(String(raw).replace(' ', 'T')) : NaN;
        return Number.isFinite(parsed) ? parsed : (Number(item.id) || 0);
    };
    const toLabelTime = (item) => {
        const raw = item.updated_at || item.created_at || item.date || '';
        return String(raw).slice(0, 16) || '最近';
    };

    for (const n of state.notesDatabase || []) {
        const text = (n.content || '').replace(/\s+/g, ' ').trim();
        items.push({
            type: '笔记',
            title: n.title || '无标题笔记',
            excerpt: text.slice(0, 120) || n.title || '无标题笔记',
            ts: toTs(n),
            time: toLabelTime(n),
            view: 'notes',
            id: n.id,
        });
    }
    for (const f of state.feedsDatabase || []) {
        const text = (f.content || '').replace(/\s+/g, ' ').trim();
        items.push({
            type: '随手记',
            title: text.slice(0, 48) || '空白随手记',
            excerpt: text.slice(0, 140) || '空白随手记',
            ts: toTs(f),
            time: toLabelTime(f),
            view: 'feeds',
            id: f.id,
        });
    }
    for (const w of state.database || []) {
        const text = (w.content || '').replace(/\s+/g, ' ').trim();
        items.push({
            type: '周记',
            title: w.title || `第 ${w.week || ''} 周周记`,
            excerpt: text.slice(0, 120) || w.title || '周记',
            ts: toTs(w),
            time: toLabelTime(w),
            view: 'weeklies',
            id: w.id,
        });
    }
    for (const b of state.bookmarksDatabase || []) {
        items.push({
            type: '收藏',
            title: b.title || b.url || '未命名收藏',
            excerpt: b.note || b.title || b.url || '收藏',
            ts: toTs(b),
            time: toLabelTime(b),
            view: 'bookmarks',
            id: b.id,
        });
    }

    items.sort((a, b) => b.ts - a.ts);
    return items;
}

function toLocalDayKey(ts) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function computeRhythm14Days(allItems) {
    const countsByDay = new Map();
    for (const item of allItems) {
        const key = toLocalDayKey(item.ts);
        if (key) countsByDay.set(key, (countsByDay.get(key) || 0) + 1);
    }

    const days = [];
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    for (let i = 13; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 86400000);
        const key = toLocalDayKey(d.getTime());
        days.push({
            key,
            label: `${d.getMonth() + 1}/${d.getDate()}`,
            count: countsByDay.get(key) || 0,
        });
    }

    const maxCount = Math.max(1, ...days.map((d) => d.count));
    const weekTotal = days.slice(7).reduce((sum, d) => sum + d.count, 0);
    const activeDays = days.filter((d) => d.count > 0).length;

    const tagCounts = new Map();
    for (const f of state.feedsDatabase || []) {
        for (const t of f.tags || []) {
            const clean = String(t || '').replace(/^#+/, '').trim();
            if (clean) tagCounts.set(clean, (tagCounts.get(clean) || 0) + 1);
        }
    }
    const topTags = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([tag, count]) => ({ tag, count }));

    return { days, maxCount, weekTotal, activeDays, topTags };
}

function pickMemoryWalkItem(allItems) {
    if (!allItems.length) return null;
    const sevenDaysAgo = Date.now() - 7 * 86400000;
    const older = allItems.filter((item) => item.ts > 0 && item.ts < sevenDaysAgo);
    const pool = older.length ? older : allItems;
    const dayIdx = Math.floor(Date.now() / 86400000);
    const idx = Math.abs(dayIdx + (webUi.memorySeed || 0)) % pool.length;
    return pool[idx];
}

function renderAdminInspector(s, overview, guard) {
    const tasks = (overview && overview.tasks) || [];
    const runs = webUi.opsTaskRuns || [];
    const events = (overview && overview.events) || [];
    const bv = overview && overview.backups && overview.backups.backupVerify;

    let bodyHtml = '';
    if (webUi.opsSegment === 'workers') {
        const taskRows = tasks.length
            ? tasks.map((t) => `
                <div class="web-list-row">
                    <span><strong>${escapeHtml(t.display_name || t.task_key)}</strong> · ${escapeHtml(t.status || 'unknown')}</span>
                    <span class="web-list-meta">失败 ${escapeHtml(String(t.consecutive_failures || 0))} 次 · ${escapeHtml(String(t.last_duration_ms || 0))} ms${t.p95DurationMs != null ? ` (P95 ${escapeHtml(String(t.p95DurationMs))} ms)` : ''}</span>
                </div>
            `).join('')
            : '<div class="web-list-row"><span>暂无定时任务记录</span><span class="web-list-meta">—</span></div>';

        const runRows = runs.length
            ? runs.slice(0, 8).map((r) => `
                <div class="web-list-row">
                    <span><code>${escapeHtml(r.task_key)}</code> · ${escapeHtml(r.status || 'ok')}</span>
                    <span class="web-list-meta">${escapeHtml(r.summary || `处理 ${r.processed_count || 0}`)} · ${escapeHtml(fmtTime(r.created_at))}</span>
                </div>
            `).join('')
            : '';

        bodyHtml = `
            <div class="web-section-head"><span>定时任务状态</span></div>
            ${taskRows}
            ${runRows ? `<div class="web-section-head" style="margin-top:12px;"><span>最近执行流水</span></div>${runRows}` : ''}
        `;
    } else if (webUi.opsSegment === 'backup') {
        const bvStatus = bv ? `${bv.status || 'unknown'} · ${fmtTime(bv.checked_at || bv.created_at)}` : '暂无服务端校验记录';
        const guardText = guard.hasBackup
            ? `距上次本地导出 ${guard.daysSince ?? 0} 天（阈值 ${guard.intervalDays} 天）`
            : '尚未在当前浏览器导出过备份';
        const evRows = events.length
            ? events.slice(0, 8).map((ev) => `
                <div class="web-list-row">
                    <span>${escapeHtml(ev.title || '运维事件')}</span>
                    <span class="web-list-meta">${ev.resolved_at ? '已恢复' : escapeHtml(ev.severity || '需关注')} · ${escapeHtml(fmtTime(ev.last_seen_at))}</span>
                </div>
            `).join('')
            : '<div class="web-list-row"><span>近期无异常聚合事件</span><span class="web-list-meta">正常</span></div>';

        bodyHtml = `
            <div class="web-list-row">
                <span><strong>本地全量备份守护</strong></span>
                <span class="web-list-meta">${escapeHtml(guardText)}</span>
            </div>
            <div class="web-list-row">
                <span><strong>服务端备份完整性校验</strong></span>
                <span class="web-list-meta">${escapeHtml(bvStatus)}</span>
            </div>
            ${evRows}
        `;
    }

    const attentionBlock = s.attentionItems.length
        ? `
            <div style="border-top:1px solid var(--border);padding-top:10px;">
                <div class="web-section-head"><span>当前待关注 (${s.attentionItems.length})</span></div>
                ${s.attentionItems.map((item) => `
                    <div class="web-list-row">
                        <span>${escapeHtml(item.label)}</span>
                        <button type="button" class="web-btn-inline-pill web-press" data-attention-target="${escapeHtml(item.seg)}">${escapeHtml(item.cta)} →</button>
                    </div>
                `).join('')}
            </div>
        `
        : '';

    return `
        <div class="web-card-surface" style="display:flex;flex-direction:column;gap:12px;">
            <div class="web-controls-row" style="margin:0;">
                <div class="web-seg-group" role="tablist" aria-label="运维明细切换">
                    <button type="button" class="web-seg-btn ${webUi.opsSegment === 'workers' ? 'active' : ''}" data-ops-seg="workers">Worker & Cron</button>
                    <button type="button" class="web-seg-btn ${webUi.opsSegment === 'backup' ? 'active' : ''}" data-ops-seg="backup">备份与事件</button>
                </div>
                <div class="web-action-btns">
                    <button type="button" class="web-btn-outline web-press" data-toggle-sha>三端 SHA: ${escapeHtml(s.consistencyLabel)} ${webUi.shaOpen ? '↑' : '→'}</button>
                    <button type="button" id="web-ops-refresh" class="web-btn-outline web-press">立即核验</button>
                    <button type="button" class="web-btn-outline web-press" data-ops-seg="overview">收起</button>
                </div>
            </div>
            ${attentionBlock}
            <div id="web-sha-disclosure" class="web-disclosure ${webUi.shaOpen ? 'open' : ''}">
                <div class="web-disclosure-inner">
                    <div class="web-sha-grid">
                        <div class="web-sha-box">Worker 运行态<code>${escapeHtml(s.runtimeSha)}</code></div>
                        <div class="web-sha-box">Worker 部署记录${s.deployDetail ? ` (${escapeHtml(s.deployDetail)})` : ''}<code>${escapeHtml(s.deploySha)}</code></div>
                        <div class="web-sha-box">跨仓 QA 测试<code>${escapeHtml(s.qaSha)}</code></div>
                    </div>
                    ${(s.consistencyMessage || s.qaDetail) ? `
                        <div class="web-list-row" style="margin-top:8px;">
                            <span class="web-list-meta">${escapeHtml(s.consistencyMessage)}${s.qaDetail ? ` · QA: ${escapeHtml(s.qaDetail)}` : ''}</span>
                            ${s.qaRunUrl ? `<a class="web-btn-inline-pill" href="${escapeHtml(s.qaRunUrl)}" target="_blank" rel="noopener noreferrer">查看 QA 报告 ↗</a>` : ''}
                        </div>
                    ` : ''}
                </div>
            </div>
            ${bodyHtml}
        </div>
    `;
}

export function renderOpsView() {
    const isAdmin = canAccessOps(state.authUser);
    const overview = webUi.opsOverview;
    const s = computeOpsSummary(overview);
    const guard = computeBackupGuardStatus();

    const syncTone = webUi.syncTone === 'error' ? 'error' : (webUi.syncTone === 'warn' ? 'warn' : 'ok');

    const feedsCount = state.feedsDatabase?.length || 0;
    const notesCount = state.notesDatabase?.length || 0;
    const weekliesCount = state.database?.length || 0;
    const bookmarksCount = state.bookmarksDatabase?.length || 0;

    let guardBadgeHtml = `<span class="web-delta-pill ok">同步正常</span>`;
    if (isAdmin) {
        const hasIssue = s.attentionItems.length > 0;
        const badgeLabel = !s.ready
            ? '巡检中 ▾'
            : (hasIssue ? `${s.attentionItems.length} 项待关注 ▾` : `${s.taskCount} 项巡检正常 ▾`);
        guardBadgeHtml = `
            <button type="button" id="web-toggle-ops-drawer" class="web-delta-pill ${hasIssue ? 'warn' : 'ok'} web-press" style="border:none;cursor:pointer;">
                ${escapeHtml(badgeLabel)}
            </button>
        `;
    }

    const guardDaysText = guard.hasBackup
        ? `距上次导出 ${guard.daysSince ?? 0} 天`
        : '尚未导出备份';

    const showInspector = isAdmin && (webUi.opsSegment !== 'overview' || webUi.shaOpen);
    const inspectorHtml = showInspector ? renderAdminInspector(s, overview, guard) : '';

    const allItems = collectAllItems();
    const filter = webUi.recentFilter || 'all';
    const filteredItems = filter === 'all' ? allItems : allItems.filter((item) => item.view === filter);
    const recent = filteredItems.slice(0, 8);
    const recentHtml = recent.length
        ? recent.map((item) => `
            <button type="button" class="web-recent-row web-press" data-jump-view="${escapeHtml(item.view)}" data-item-id="${escapeHtml(String(item.id))}">
                <div class="web-recent-main">
                    <span class="web-kbd">${escapeHtml(item.type)}</span>
                    <span class="web-recent-title">${escapeHtml(item.title)}</span>
                </div>
                <span class="web-list-meta">${escapeHtml(item.time)}</span>
            </button>
        `).join('')
        : '<div class="web-list-row"><span>当前分类暂无记录</span><span class="web-list-meta">—</span></div>';

    const rhythm = computeRhythm14Days(allItems);
    const barsHtml = rhythm.days.map((d) => {
        const pct = d.count ? Math.max(18, Math.round((d.count / rhythm.maxCount) * 100)) : 10;
        const title = `${d.label} · ${d.count} 条`;
        return `<div class="web-rhythm-col" title="${escapeHtml(title)}"><div class="web-rhythm-bar ${d.count ? 'is-active' : ''}" style="height:${pct}%;"></div></div>`;
    }).join('');
    const tagsHtml = rhythm.topTags.length
        ? `<div class="web-tag-row">${rhythm.topTags.map((t) => `<button type="button" class="web-tag-pill web-press" data-tag-jump="${escapeHtml(t.tag)}">#${escapeHtml(t.tag)} · ${escapeHtml(String(t.count))}</button>`).join('')}</div>`
        : '';

    const memory = pickMemoryWalkItem(allItems);
    const memoryHtml = memory
        ? `
            <div class="web-section-head">
                <span>记忆漫步</span>
                <button type="button" id="web-memory-next" class="web-btn-inline-pill web-press">换一条 ↻</button>
            </div>
            <p class="web-memory-quote">${escapeHtml(memory.excerpt)}</p>
            <div class="web-wb-foot" style="margin-top:0;">
                <span class="web-list-meta">${escapeHtml(memory.type)} · ${escapeHtml(memory.time)}</span>
                <button type="button" class="web-btn-inline-pill web-press" data-jump-view="${escapeHtml(memory.view)}" data-item-id="${escapeHtml(String(memory.id))}">打开查看 →</button>
            </div>
        `
        : `
            <div class="web-section-head"><span>记忆漫步</span></div>
            <div class="web-list-row"><span>写下几条随手记或笔记后，这里会定期带你重温旧灵感</span></div>
        `;

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">个人工作台</h1>
            <div class="web-action-btns">
                <button type="button" id="web-sync-badge" class="web-live-badge web-press">
                    <span class="web-live-dot" data-tone="${escapeHtml(syncTone)}"></span>
                    <span>${escapeHtml(webUi.syncMessage || '已同步')}</span>
                </button>
                <button type="button" class="web-btn-outline web-press" data-jump-view="weeklies">写本周周记 →</button>
            </div>
        </div>

        <div class="web-wb-grid">
            <div class="web-wb-card web-wb-card--dark">
                <svg class="web-capture-orbit" width="126" height="126" viewBox="0 0 126 126" fill="none" aria-hidden="true">
                    <circle cx="63" cy="63" r="46" stroke="white" stroke-width="1.5"/>
                    <circle cx="63" cy="63" r="28" stroke="white" stroke-width="1" stroke-dasharray="4 4"/>
                </svg>
                <div class="web-kpi-head"><span>快速捕捉</span><span>随手记</span></div>
                <form id="web-quick-feed-form" class="web-capture-form">
                    <input id="web-quick-feed-input" class="web-capture-input" type="text" placeholder="记一句此刻的想法，回车保存…" aria-label="快速随手记">
                    <div class="web-capture-foot">
                        <span>自动同步至云端</span>
                        <button type="submit" id="web-quick-feed-submit" class="web-btn-white web-press">保存</button>
                    </div>
                </form>
            </div>

            <div class="web-wb-card web-wb-card--white">
                <div class="web-kpi-head"><span>我的记录</span><span>点击直达</span></div>
                <div class="web-kb-grid">
                    <button type="button" class="web-kb-tile web-press" data-jump-view="feeds">
                        <div class="web-kb-num">${escapeHtml(String(feedsCount))}</div>
                        <div class="web-kb-lbl">随手记</div>
                    </button>
                    <button type="button" class="web-kb-tile web-press" data-jump-view="notes">
                        <div class="web-kb-num">${escapeHtml(String(notesCount))}</div>
                        <div class="web-kb-lbl">笔记</div>
                    </button>
                    <button type="button" class="web-kb-tile web-press" data-jump-view="weeklies">
                        <div class="web-kb-num">${escapeHtml(String(weekliesCount))}</div>
                        <div class="web-kb-lbl">周记</div>
                    </button>
                    <button type="button" class="web-kb-tile web-press" data-jump-view="bookmarks">
                        <div class="web-kb-num">${escapeHtml(String(bookmarksCount))}</div>
                        <div class="web-kb-lbl">收藏</div>
                    </button>
                </div>
            </div>

            <div class="web-wb-card web-wb-card--stone">
                <div class="web-kpi-head">
                    <span>守护与巡检</span>
                    ${guardBadgeHtml}
                </div>
                <div>
                    <div class="web-guard-val">${escapeHtml(guardDaysText)}</div>
                    <div class="web-guard-sub">本地 ZIP 守护${guard.overdue ? '已超期（建议导出）' : '正常'} · ${escapeHtml(APP_BUILD_LABEL)}</div>
                </div>
                <div class="web-wb-foot">
                    <button type="button" id="web-ops-backup" class="web-btn-obsidian web-press">导出备份</button>
                    <span class="web-list-meta">${isAdmin ? '管理员巡检' : '个人模式'}</span>
                </div>
            </div>
        </div>

        ${inspectorHtml}

        <div class="web-wb-lower">
            <div class="web-card-surface">
                <div class="web-section-head">
                    <span>最近更新</span>
                    <div class="web-mini-tabs" role="tablist" aria-label="最近更新筛选">
                        <button type="button" class="web-mini-tab ${filter === 'all' ? 'active' : ''}" data-recent-filter="all">全部</button>
                        <button type="button" class="web-mini-tab ${filter === 'feeds' ? 'active' : ''}" data-recent-filter="feeds">随手记</button>
                        <button type="button" class="web-mini-tab ${filter === 'notes' ? 'active' : ''}" data-recent-filter="notes">笔记</button>
                        <button type="button" class="web-mini-tab ${filter === 'weeklies' ? 'active' : ''}" data-recent-filter="weeklies">周记</button>
                    </div>
                </div>
                ${recentHtml}
            </div>

            <div class="web-wb-side">
                <div class="web-card-surface">
                    <div class="web-section-head">
                        <span>近 14 天记录节奏</span>
                        <span class="web-list-meta">本周 ${escapeHtml(String(rhythm.weekTotal))} 条 · 活跃 ${escapeHtml(String(rhythm.activeDays))} 天</span>
                    </div>
                    <div class="web-rhythm-bars" aria-label="近 14 天活跃度柱状图">${barsHtml}</div>
                    ${tagsHtml}
                </div>

                <div class="web-card-surface">
                    ${memoryHtml}
                </div>
            </div>
        </div>
    `;
}

export function bindOpsViewHandlers(onRender) {
    document.getElementById('web-toggle-ops-drawer')?.addEventListener('click', () => {
        if (webUi.opsSegment !== 'overview') {
            webUi.opsSegment = 'overview';
            webUi.shaOpen = false;
        } else {
            const first = computeOpsSummary(webUi.opsOverview).attentionItems[0];
            if (first?.seg === 'sha') {
                webUi.opsSegment = 'workers';
                webUi.shaOpen = true;
            } else if (first?.seg === 'backup') {
                webUi.opsSegment = 'backup';
            } else {
                webUi.opsSegment = 'workers';
            }
        }
        onRender('ops');
    });

    document.querySelectorAll('[data-attention-target]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const target = btn.getAttribute('data-attention-target');
            if (target === 'sha') {
                webUi.shaOpen = true;
                if (webUi.opsSegment === 'overview') webUi.opsSegment = 'workers';
            } else if (target) {
                webUi.opsSegment = target;
            }
            onRender('ops');
        });
    });

    document.querySelectorAll('[data-ops-seg]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.opsSegment = btn.getAttribute('data-ops-seg') || 'overview';
            if (webUi.opsSegment === 'overview') webUi.shaOpen = false;
            onRender('ops');
        });
    });

    document.querySelectorAll('[data-toggle-sha]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.shaOpen = !webUi.shaOpen;
            if (webUi.shaOpen && webUi.opsSegment === 'overview') webUi.opsSegment = 'workers';
            onRender('ops');
        });
    });

    const triggerBackup = async (btn) => {
        if (!btn) return;
        btn.disabled = true;
        btn.textContent = '打包中…';
        try {
            await downloadBackupZip();
            btn.textContent = '已下载 ✓';
            showToast('全量备份 ZIP 已生成并开始下载', 'success');
            setTimeout(() => { btn.textContent = '导出备份'; }, 1600);
        } catch {
            btn.textContent = '导出失败';
            showToast('备份导出失败，请稍后重试', 'error');
            setTimeout(() => { btn.textContent = '导出备份'; }, 1600);
        } finally {
            btn.disabled = false;
        }
    };

    document.getElementById('web-ops-backup')?.addEventListener('click', (e) => triggerBackup(e.currentTarget));

    document.getElementById('web-ops-refresh')?.addEventListener('click', async () => {
        await fetchOpsOverview(() => onRender('ops'));
        showToast('已完成运维状态核验', 'ok');
    });

    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
        fetchOpsOverview(() => onRender('ops'));
    });

    document.querySelectorAll('[data-recent-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.recentFilter = btn.getAttribute('data-recent-filter') || 'all';
            onRender('ops');
        });
    });

    document.querySelectorAll('[data-tag-jump]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const tag = btn.getAttribute('data-tag-jump');
            if (!tag) return;
            webUi.feedQuery = `#${tag}`;
            window.location.hash = '#/feeds';
        });
    });

    document.getElementById('web-memory-next')?.addEventListener('click', () => {
        webUi.memorySeed = (webUi.memorySeed || 0) + 1;
        onRender('ops');
    });

    document.querySelectorAll('[data-jump-view]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const view = btn.getAttribute('data-jump-view');
            const itemId = btn.getAttribute('data-item-id');
            if (view === 'notes' && itemId) webUi.selectedNoteId = itemId;
            if (view === 'weeklies' && itemId) webUi.selectedWeeklyId = itemId;
            if (view) window.location.hash = `#/${view}`;
        });
    });

    const quickForm = document.getElementById('web-quick-feed-form');
    const quickInput = document.getElementById('web-quick-feed-input');
    const quickBtn = document.getElementById('web-quick-feed-submit');
    quickForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const content = quickInput?.value.trim() || '';
        if (!content) return;
        if (quickBtn) { quickBtn.disabled = true; quickBtn.textContent = '保存中…'; }
        const tags = (content.match(/#([\w\u4e00-\u9fa5\-_]+)/g) || []).map((t) => t.slice(1));
        const newFeed = {
            id: Date.now(),
            content,
            type: /^https?:\/\//i.test(content) ? 'link' : 'text',
            media_url: null,
            summary: null,
            tags,
            created_at: getEast8Time().slice(0, 16),
        };
        stampLocalUpdate(newFeed);
        state.feedsDatabase = state.feedsDatabase || [];
        state.feedsDatabase.unshift(newFeed);
        saveFeedsDatabase();
        onRender('ops');
        showToast('随手记已保存', 'success');
        try {
            await apiSyncFeed(newFeed, 'POST');
        } catch {
            showToast('云端同步失败，已暂存本地', 'warn');
        }
    });
}
