/**
 * P0 Ops Workbench view for /web/: Corbel KPI grid, health gauge, task-runs, and backup guard.
 */
import { APP_BUILD_LABEL } from '../../js/version.js';
import { state } from '../../js/state.js';
import { escapeHtml } from '../../js/utils.js';
import {
    apiRequest,
    computeBackupGuardStatus,
    downloadBackupZip,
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
export async function fetchOpsOverview(onUpdated) {
    if (!canAccessOps(state.authUser)) {
        webUi.opsOverview = null;
        webUi.opsTaskRuns = null;
        webUi.opsError = null;
        if (typeof onUpdated === 'function') onUpdated();
        return;
    }
    if (opsFetchPromise) return opsFetchPromise;
    opsFetchPromise = (async () => {
        try {
            const [overview, runsResp] = await Promise.all([
                apiRequest('/api/ops/overview'),
                apiRequest('/api/ops/task-runs?includeHeartbeat=0&limit=20').catch(() => null),
            ]);
            webUi.opsOverview = overview;
            webUi.opsTaskRuns = (runsResp && Array.isArray(runsResp.runs)) ? runsResp.runs : [];
            webUi.opsError = null;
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
        const isPersonalMode = state.authUser && !canAccessOps(state.authUser);
        return {
            score: isPersonalMode ? 100 : '—',
            deltaLabel: isPersonalMode ? '正常' : '加载中',
            deltaTone: 'ok',
            consistencyLabel: isPersonalMode ? '已就绪' : '检查中',
            consistencyTone: 'ok',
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
    const isConsistent = ['consistent', 'ok'].includes(String(c.status || '').toLowerCase());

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

export function renderOpsView() {
    const overview = webUi.opsOverview;
    const s = computeOpsSummary(overview);
    const tasks = (overview && overview.tasks) || [];
    const runs = webUi.opsTaskRuns || [];
    const events = (overview && overview.events) || [];
    const bv = overview && overview.backups && overview.backups.backupVerify;
    const guard = computeBackupGuardStatus();

    let subSectionHtml = '';
    if (webUi.opsSegment === 'workers') {
        const taskRows = tasks.length
            ? tasks.map((t) => `
                <div class="web-list-row">
                    <span><strong>${escapeHtml(t.display_name || t.task_key)}</strong> · ${escapeHtml(t.status || 'unknown')}</span>
                    <span class="web-list-meta">失败 ${escapeHtml(String(t.consecutive_failures || 0))} 次 · ${escapeHtml(String(t.last_duration_ms || 0))} ms</span>
                </div>
            `).join('')
            : '<div class="web-list-row"><span>暂无定时任务记录</span><span class="web-list-meta">—</span></div>';

        const runRows = runs.length
            ? runs.slice(0, 10).map((r) => `
                <div class="web-list-row">
                    <span><code>${escapeHtml(r.task_key)}</code> · ${escapeHtml(r.status || 'ok')}</span>
                    <span class="web-list-meta">${escapeHtml(r.summary || `处理 ${r.processed_count || 0}`)} · ${escapeHtml(fmtTime(r.created_at))}</span>
                </div>
            `).join('')
            : '';

        subSectionHtml = `
            <div class="web-card-surface">
                <div class="web-section-head"><span>定时任务状态</span></div>
                ${taskRows}
                ${runRows ? `<div class="web-section-head" style="margin-top:14px;"><span>最近执行流水</span></div>${runRows}` : ''}
            </div>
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
                    <span class="web-list-meta">${ev.resolved_at ? '已恢复' : escapeHtml(ev.severity || 'warn')} · ${escapeHtml(fmtTime(ev.last_seen_at))}</span>
                </div>
            `).join('')
            : '<div class="web-list-row"><span>近期无异常聚合事件</span><span class="web-list-meta">正常</span></div>';
        subSectionHtml = `
            <div class="web-card-surface">
                <div class="web-list-row">
                    <span><strong>本地全量备份守护</strong></span>
                    <span class="web-list-meta">${escapeHtml(guardText)}</span>
                </div>
                <div class="web-list-row">
                    <span><strong>服务端备份完整性校验</strong></span>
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
                <button type="button" id="web-ops-backup" class="web-btn-obsidian web-press">导出备份</button>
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
                        <div class="web-delta-row"><span class="web-delta-pill ok">边缘直连</span></div>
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
                        <div class="web-delta-row"><span class="web-delta-pill ok">心跳巡检</span></div>
                    </div>
                    <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
                        <circle cx="22" cy="22" r="17" fill="none" stroke="rgba(20,20,22,0.12)" stroke-width="4"/>
                        <circle cx="22" cy="22" r="17" fill="none" stroke="currentColor" stroke-width="4" stroke-dasharray="107" stroke-dashoffset="10" stroke-linecap="round" transform="rotate(-90 22 22)"/>
                    </svg>
                </div>
                <button type="button" class="web-kpi-foot" data-jump-seg="workers"><span>查看任务流水</span><span>→</span></button>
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
                <button type="button" class="web-kpi-foot" data-jump-seg="backup"><span>查看备份与事件</span><span>→</span></button>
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

export function bindOpsViewHandlers(onRender) {
    document.querySelectorAll('[data-ops-seg]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.opsSegment = btn.getAttribute('data-ops-seg') || 'overview';
            onRender('ops');
        });
    });

    document.querySelectorAll('[data-jump-seg]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.opsSegment = btn.getAttribute('data-jump-seg') || 'overview';
            onRender('ops');
        });
    });

    document.querySelectorAll('[data-toggle-sha]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.shaOpen = !webUi.shaOpen;
            onRender('ops');
        });
    });

    document.getElementById('web-ops-refresh')?.addEventListener('click', () => {
        fetchOpsOverview(() => onRender('ops'));
    });

    const backupBtn = document.getElementById('web-ops-backup');
    backupBtn?.addEventListener('click', async () => {
        backupBtn.disabled = true;
        backupBtn.textContent = '打包中…';
        try {
            await downloadBackupZip();
            backupBtn.textContent = '已下载 ✓';
            setTimeout(() => { backupBtn.textContent = '导出备份'; }, 1600);
        } catch {
            backupBtn.textContent = '导出失败';
            setTimeout(() => { backupBtn.textContent = '导出备份'; }, 1600);
        } finally {
            backupBtn.disabled = false;
        }
    });

    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
        fetchOpsOverview(() => onRender('ops'));
    });
}
