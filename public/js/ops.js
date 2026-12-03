/**
 * 桌面 Web 端系统运维面板（仅桌面端展示，不影响移动端）。
 * 展示：三端 SHA 一致性、定时任务状态与故障聚合、QA 测试历史、Worker 部署历史、
 * 真实备份校验与恢复演练（模拟数据）严格区分。
 */
import { apiRequest } from './api.js';
import { escapeHtml, showToast } from './utils.js';
import { setHtml } from './trusted-types.js';
import { actions } from './actions.js';

let initialized = false;
let includeHeartbeat = false;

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

function badgeClass(status) {
    const s = String(status || '').toLowerCase();
    if (s === 'ok' || s === 'consistent' || s === 'success') return 'ops-pill--ok';
    if (s === 'degraded' || s === 'warning' || s === 'incomplete' || s === 'partial_failure' || s === 'started' || s === 'not_verified') {
        return 'ops-pill--warn';
    }
    if (s === 'failed' || s === 'failure' || s === 'mismatch' || s === 'error' || s === 'critical') return 'ops-pill--err';
    return 'ops-pill--muted';
}

function safeUrl(url) {
    const s = String(url || '').trim();
    return /^https:\/\//i.test(s) ? s : '';
}

function formatQaStatusText(qa) {
    if (!qa) return '尚未接入 QA 事件';
    const raw = String(qa.conclusion || qa.status || '').toLowerCase();
    const label = raw === 'started'
        ? '执行中 (started)'
        : (raw === 'cancelled' ? '已取消 (cancelled)' : (qa.conclusion || qa.status));
    return `${label} · ${fmtTime(qa.completed_at || qa.started_at)}`;
}

function renderConsistencyBanner(data) {
    const c = data.consistency || {};
    const r = data.runtime || {};
    const qa = (data.qa && (data.qa.latestRun || data.qa.latest)) || null;
    const qaSuccess = (data.qa && data.qa.latestSuccessfulRun) || null;
    const dep = (data.deployments && data.deployments.latest) || null;

    return `
        <div class="ops-card ops-consistency-card">
            <div class="ops-card-head">
                <div>
                    <h3 class="ops-card-title">版本一致性与运行态</h3>
                    <p class="ops-card-desc">${escapeHtml(c.message || '等待数据')}</p>
                </div>
                <span class="ops-pill ${badgeClass(c.status)}">${escapeHtml(c.status || 'unknown')}</span>
            </div>
            <div class="ops-sha-grid">
                <div class="ops-sha-box">
                    <span class="ops-sha-label">Worker 实际运行 SHA</span>
                    <code class="ops-sha-code" title="${escapeHtml(r.gitSha || '')}">${escapeHtml(r.gitSha || 'unknown')}</code>
                    <span class="ops-sha-meta">APP_VERSION: ${escapeHtml(r.appVersion || '—')} · 部署于 ${escapeHtml(fmtTime(r.deployedAt))}</span>
                </div>
                <div class="ops-sha-box">
                    <span class="ops-sha-label">Worker 部署记录 SHA</span>
                    <code class="ops-sha-code" title="${escapeHtml((dep && dep.chillin_sha) || '')}">${escapeHtml((dep && dep.chillin_sha) || '暂无部署记录')}</code>
                    <span class="ops-sha-meta">${dep ? `${escapeHtml(dep.conclusion)} · ${escapeHtml(fmtTime(dep.completed_at))}` : '尚未接入部署事件'}</span>
                </div>
                <div class="ops-sha-box">
                    <span class="ops-sha-label">跨仓 QA 测试 SHA</span>
                    <code class="ops-sha-code" title="${escapeHtml((qa && qa.chillin_sha) || '')}">${escapeHtml((qa && qa.chillin_sha) || '暂无 QA 记录')}</code>
                    <span class="ops-sha-meta">${escapeHtml(formatQaStatusText(qa))}${qaSuccess && (!qa || qaSuccess.id !== qa.id) ? ` · 最近成功: ${escapeHtml(shortSha(qaSuccess.chillin_sha))}` : ''}</span>
                </div>
            </div>
        </div>
    `;
}

function renderTasksSection(data) {
    const tasks = data.tasks || [];
    const events = data.events || [];
    const rows = tasks.length
        ? tasks.map((t) => `
            <tr>
                <td><strong>${escapeHtml(t.display_name || t.task_key)}</strong><br><span class="ops-muted">${escapeHtml(t.task_key)}</span></td>
                <td><span class="ops-pill ${badgeClass(t.status)}">${escapeHtml(t.status)}</span>${t.heartbeatStale ? ' <span class="ops-pill ops-pill--warn">心跳延迟</span>' : ''}${t.nearTimeout ? ' <span class="ops-pill ops-pill--warn">接近超时</span>' : ''}</td>
                <td>${escapeHtml(fmtTime(t.last_heartbeat_at))}</td>
                <td>${escapeHtml(fmtTime(t.last_success_at))}</td>
                <td>${t.consecutive_failures ? `<strong class="ops-err-text">${escapeHtml(String(t.consecutive_failures))} 次</strong> (${escapeHtml(fmtTime(t.last_failure_at))})` : '0'}</td>
                <td>${escapeHtml(String(t.last_duration_ms || 0))} ms</td>
            </tr>
        `).join('')
        : '<tr><td colspan="6" class="ops-empty">暂无定时任务状态记录（将在 Cron 触发或首次心跳后出现）</td></tr>';

    const eventRows = events.length
        ? events.map((ev) => `
            <div class="ops-event-item ${ev.resolved_at ? 'is-resolved' : ''}">
                <div class="ops-event-top">
                    <span class="ops-pill ${badgeClass(ev.resolved_at ? 'ok' : ev.severity)}">${ev.resolved_at ? '已恢复' : escapeHtml(ev.severity)}</span>
                    <strong>${escapeHtml(ev.title)}</strong>
                    <span class="ops-muted">累计 ${escapeHtml(String(ev.occurrence_count || 1))} 次 · 最近 ${escapeHtml(fmtTime(ev.last_seen_at))}</span>
                </div>
                ${ev.summary ? `<div class="ops-event-summary">${escapeHtml(ev.summary)}</div>` : ''}
            </div>
        `).join('')
        : '<div class="ops-empty">当前无活跃或近期异常事件</div>';

    return `
        <div class="ops-grid-2">
            <div class="ops-card">
                <div class="ops-card-head">
                    <h3 class="ops-card-title">定时任务当前状态</h3>
                    <span class="ops-muted">心跳间隔 ${Math.round((data.heartbeatIntervalMs || 900000) / 60000)} 分钟</span>
                </div>
                <div class="ops-table-wrap">
                    <table class="ops-table">
                        <thead><tr><th>任务</th><th>状态</th><th>最后心跳</th><th>最后成功</th><th>连续失败</th><th>耗时</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>
            <div class="ops-card">
                <div class="ops-card-head">
                    <h3 class="ops-card-title">故障指纹聚合事件</h3>
                    <span class="ops-muted">同因连续失败自动去重</span>
                </div>
                <div class="ops-event-list">${eventRows}</div>
            </div>
        </div>
    `;
}

function renderTaskRunsSection(runs) {
    const rows = (runs || []).length
        ? runs.map((r) => `
            <tr>
                <td>${escapeHtml(fmtTime(r.created_at))}</td>
                <td><code>${escapeHtml(r.task_key)}</code></td>
                <td><span class="ops-pill ${badgeClass(r.status)}">${escapeHtml(r.run_kind)} / ${escapeHtml(r.status)}</span></td>
                <td>处理 ${escapeHtml(String(r.processed_count || 0))} · 送达 ${escapeHtml(String(r.delivered_count || 0))} · 失败 ${escapeHtml(String(r.failed_count || 0))}</td>
                <td>${escapeHtml(r.summary || '—')}</td>
            </tr>
        `).join('')
        : '<tr><td colspan="5" class="ops-empty">暂无有实际业务处理或异常的任务记录（空轮询已自动过滤）</td></tr>';

    return `
        <div class="ops-card">
            <div class="ops-card-head">
                <h3 class="ops-card-title">定时任务有效执行历史</h3>
                <label class="ops-toggle">
                    <input type="checkbox" id="ops-toggle-heartbeat" ${includeHeartbeat ? 'checked' : ''}>
                    <span>包含心跳记录</span>
                </label>
            </div>
            <div class="ops-table-wrap">
                <table class="ops-table">
                    <thead><tr><th>时间</th><th>任务</th><th>类型/结论</th><th>计数（处理/送达/失败）</th><th>摘要</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        </div>
    `;
}

function renderUsageAndProtection(data) {
    const u = data.usage || null;
    const bv = data.backups && data.backups.backupVerify;
    const mb = u ? (u.filesBytes / (1024 * 1024)).toFixed(2) : '—';
    return `
        <div class="ops-card">
            <div class="ops-card-head">
                <h3 class="ops-card-title">资产用量与数据保护</h3>
                <span class="ops-pill ops-pill--ok">D1 Time Travel (30 天)</span>
            </div>
            <div class="ops-sha-grid">
                <div class="ops-sha-box">
                    <span class="ops-sha-label">D1 核心资产</span>
                    <span class="ops-sha-code">${u ? `周记 ${u.weeklies} · 笔记 ${u.notes} · 随手记 ${u.feeds}` : '暂无统计'}</span>
                    <span class="ops-sha-meta">今日 Agent 运行 ${u ? u.agentRunsToday : 0} 次 · 迁移前自动记录 Time Travel 锚点</span>
                </div>
                <div class="ops-sha-box">
                    <span class="ops-sha-label">R2 媒体与书库（chillin-media）</span>
                    <span class="ops-sha-code">${u ? `${u.files} 个文件 (${mb} MB) · ${u.books} 本书` : '暂无统计'}</span>
                    <span class="ops-sha-meta">个人上传图片（uploads/）为核心不可替代资产</span>
                </div>
                <div class="ops-sha-box">
                    <span class="ops-sha-label">最近本地备份校验（按需）</span>
                    <span class="ops-pill ${badgeClass(bv ? bv.status : 'muted')}">${bv ? escapeHtml(bv.status) : '按需执行'}</span>
                    <span class="ops-sha-meta">${bv ? `${escapeHtml(bv.backup_id || '')} · ${escapeHtml(fmtTime(bv.completed_at))}` : 'D1 已启用 30 天时间点恢复；高风险变更可用 npm run backup:full'}</span>
                </div>
            </div>
        </div>
    `;
}

function renderCiAndBackups(data) {
    const qaList = (data.qa && data.qa.history) || [];
    const depList = (data.deployments && data.deployments.history) || [];

    const qaRows = qaList.length
        ? qaList.map((q) => {
            const url = safeUrl(q.run_url);
            return `<tr>
                <td><code>${escapeHtml(shortSha(q.chillin_sha))}</code></td>
                <td><span class="ops-pill ${badgeClass(q.conclusion || q.status)}">${escapeHtml(q.conclusion || q.status)}</span></td>
                <td>#${escapeHtml(String(q.run_id))} (第 ${escapeHtml(String(q.run_attempt || 1))} 次)</td>
                <td>${escapeHtml(q.summary || '—')}</td>
                <td>${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">查看</a>` : '—'}</td>
            </tr>`;
        }).join('')
        : '<tr><td colspan="5" class="ops-empty">暂无跨仓 QA 记录</td></tr>';

    const depRows = depList.length
        ? depList.map((d) => {
            const url = safeUrl(d.run_url);
            return `<tr>
                <td><code>${escapeHtml(shortSha(d.chillin_sha))}</code> (${escapeHtml(d.app_version)})</td>
                <td><span class="ops-pill ${badgeClass(d.conclusion)}">${escapeHtml(d.conclusion)}</span></td>
                <td>${escapeHtml(fmtTime(d.completed_at))}</td>
                <td>${escapeHtml(d.summary || '—')}</td>
                <td>${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">查看</a>` : '—'}</td>
            </tr>`;
        }).join('')
        : '<tr><td colspan="5" class="ops-empty">暂无 Worker 部署记录</td></tr>';

    return `
        ${renderUsageAndProtection(data)}
        <div class="ops-grid-2">
            <div class="ops-card">
                <div class="ops-card-head"><h3 class="ops-card-title">跨仓 QA 测试历史</h3></div>
                <div class="ops-table-wrap">
                    <table class="ops-table">
                        <thead><tr><th>Chillin SHA</th><th>结论</th><th>Run</th><th>摘要</th><th>链接</th></tr></thead>
                        <tbody>${qaRows}</tbody>
                    </table>
                </div>
            </div>
            <div class="ops-card">
                <div class="ops-card-head"><h3 class="ops-card-title">Worker 部署历史</h3></div>
                <div class="ops-table-wrap">
                    <table class="ops-table">
                        <thead><tr><th>SHA / 版本</th><th>结论</th><th>完成时间</th><th>摘要</th><th>链接</th></tr></thead>
                        <tbody>${depRows}</tbody>
                    </table>
                </div>
            </div>
        </div>
    `;
}

export async function renderOpsConsole() {
    const root = document.getElementById('ops-console-root');
    if (!root) return;
    setHtml(root, '<div class="ops-loading">正在加载运维数据…</div>');
    try {
        const overview = await apiRequest('/api/ops/overview');
        let runs = overview.recentTaskRuns || [];
        if (includeHeartbeat) {
            const runsResp = await apiRequest('/api/ops/task-runs?includeHeartbeat=1&limit=30');
            runs = (runsResp && runsResp.runs) || runs;
        }
        setHtml(root, `
            ${renderConsistencyBanner(overview)}
            ${renderTasksSection(overview)}
            ${renderTaskRunsSection(runs)}
            ${renderCiAndBackups(overview)}
        `);

        const toggle = document.getElementById('ops-toggle-heartbeat');
        if (toggle) {
            toggle.addEventListener('change', () => {
                includeHeartbeat = Boolean(toggle.checked);
                renderOpsConsole();
            });
        }
    } catch (err) {
        const msg = err && err.message ? err.message : '加载失败';
        setHtml(root, `<div class="ops-card"><p class="ops-err-text">无法加载运维面板：${escapeHtml(msg)}</p></div>`);
        showToast(msg, 'error');
    }
}

export function initOps() {
    if (initialized) return;
    initialized = true;
    actions.renderOpsConsole = renderOpsConsole;
    document.getElementById('ops-refresh-btn')?.addEventListener('click', () => {
        renderOpsConsole();
    });
}
