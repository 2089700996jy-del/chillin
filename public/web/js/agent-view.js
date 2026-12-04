/**
 * P1 Agent Collaboration view for /web/: Goals, Approvals Inbox, and ClawBot outreach status.
 */
import { apiRequest, syncFromApi } from '../../js/api.js';
import { escapeHtml } from '../../js/utils.js';
import { webUi } from './ui.js';

let agentFetching = null;
export async function fetchAgentData(onUpdated) {
    if (agentFetching) return agentFetching;
    agentFetching = (async () => {
        try {
            const [goalsRes, approvalsRes, clawRes, outreachRes] = await Promise.all([
                apiRequest('/api/agent/goals', { timeout: 20000 }).catch(() => ({ goals: [] })),
                apiRequest('/api/agent/approvals?limit=20', { timeout: 20000 }).catch(() => ({ approvals: [] })),
                apiRequest('/api/bot/claw/status', { timeout: 15000 }).catch(() => null),
                apiRequest('/api/bot/outreach', { timeout: 15000 }).catch(() => null),
            ]);
            webUi.agentGoals = Array.isArray(goalsRes?.goals) ? goalsRes.goals : [];
            webUi.agentApprovals = Array.isArray(approvalsRes?.approvals) ? approvalsRes.approvals : [];
            webUi.clawStatus = clawRes;
            webUi.outreachStatus = outreachRes;
        } finally {
            agentFetching = null;
        }
        if (typeof onUpdated === 'function') onUpdated();
    })();
    return agentFetching;
}

export function renderAgentView() {
    const goals = webUi.agentGoals || [];
    const approvals = (webUi.agentApprovals || []).filter((a) => a.status === 'pending' || !a.status);
    const activeGoals = goals.filter((g) => ['running', 'active', 'planned', 'draft'].includes(String(g.status || '').toLowerCase()));
    const clawBound = !!(webUi.clawStatus && (webUi.clawStatus.bound || webUi.clawStatus.status === 'bound' || webUi.clawStatus.connected));
    const outreachEnabled = !!(webUi.outreachStatus && webUi.outreachStatus.enabled);

    const approvalRows = approvals.length
        ? approvals.map((a) => `
            <div class="web-list-row">
                <div>
                    <div><strong>${escapeHtml(a.title || a.action_type || '待审批操作')}</strong></div>
                    <div class="web-list-meta">${escapeHtml((a.summary || a.payload_preview || '').slice(0, 120))}</div>
                </div>
                <div class="web-action-btns">
                    <button type="button" class="web-btn-outline web-press" data-approval-act="reject" data-id="${escapeHtml(String(a.id))}">拒绝</button>
                    <button type="button" class="web-btn-obsidian web-press" data-approval-act="approve" data-id="${escapeHtml(String(a.id))}">同意</button>
                </div>
            </div>
        `).join('')
        : '<div class="web-list-row"><span>当前没有待审批的写入操作</span><span class="web-list-meta">已清空</span></div>';

    const goalRows = goals.length
        ? goals.slice(0, 20).map((g) => {
            const st = String(g.status || 'draft').toLowerCase();
            const canResume = st === 'paused' || st === 'planned' || st === 'draft';
            const canPause = st === 'running' || st === 'active';
            return `
                <div class="web-list-row">
                    <div>
                        <div><strong>${escapeHtml(g.title || '未命名目标')}</strong></div>
                        <div class="web-list-meta">状态: ${escapeHtml(st)} · 进度 ${escapeHtml(String(g.completed_tasks ?? 0))}/${escapeHtml(String(g.total_tasks ?? 0))}</div>
                    </div>
                    <div class="web-action-btns">
                        ${canPause ? `<button type="button" class="web-btn-outline web-press" data-goal-act="pause" data-id="${escapeHtml(String(g.id))}">暂停</button>` : ''}
                        ${canResume ? `<button type="button" class="web-btn-outline web-press" data-goal-act="${st === 'paused' ? 'continue' : 'start'}" data-id="${escapeHtml(String(g.id))}">推进</button>` : ''}
                        <button type="button" class="web-btn-inline-danger web-press" data-del-goal data-id="${escapeHtml(String(g.id))}">删除</button>
                    </div>
                </div>
            `;
        }).join('')
        : '<div class="web-list-row"><span>暂无 Agent 目标</span><span class="web-list-meta">可在上方新建</span></div>';

    const tone = webUi.syncTone === 'error' ? 'error' : (webUi.syncTone === 'warn' ? 'warn' : 'ok');

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">Agent 协同</h1>
            <button type="button" id="web-sync-badge" class="web-live-badge web-press">
                <span class="web-live-dot" data-tone="${escapeHtml(tone)}"></span>
                <span>${escapeHtml(webUi.syncMessage || '已同步')}</span>
            </button>
        </div>

        <div class="web-kpi-grid web-kpi-grid--3">
            <div class="web-kpi-card web-kpi-card--dark">
                <div class="web-kpi-head"><span>进行中目标</span><span>Goals</span></div>
                <div class="web-kpi-mid">
                    <div class="web-kpi-val">${escapeHtml(String(activeGoals.length))}</div>
                    <span class="web-delta-pill ok">共 ${escapeHtml(String(goals.length))} 项</span>
                </div>
            </div>
            <div class="web-kpi-card web-kpi-card--white">
                <div class="web-kpi-head"><span>待审批写入</span><span>Inbox</span></div>
                <div class="web-kpi-mid">
                    <div class="web-kpi-val">${escapeHtml(String(approvals.length))}</div>
                    <span class="web-delta-pill ${approvals.length ? 'warn' : 'ok'}">${approvals.length ? '待确认' : '已清空'}</span>
                </div>
            </div>
            <div class="web-kpi-card web-kpi-card--stone">
                <div class="web-kpi-head"><span>微信 ClawBot</span><span>Bot</span></div>
                <div class="web-kpi-mid">
                    <div class="web-kpi-val">${clawBound ? '已绑定' : '未绑定'}</div>
                    <button type="button" id="web-outreach-toggle" class="web-btn-outline web-press">主动关怀: ${outreachEnabled ? '开' : '关'}</button>
                </div>
            </div>
        </div>

        <form id="web-agent-form" class="web-card-surface web-bm-compose">
            <input id="web-agent-title" class="web-input-sm" type="text" required placeholder="输入新目标（例如：整理本周笔记并生成摘要）…" aria-label="新目标标题">
            <button type="submit" id="web-agent-submit" class="web-btn-obsidian web-press">创建目标</button>
        </form>

        <div class="web-card-surface">
            <div class="web-section-head"><span>待审批队列</span></div>
            ${approvalRows}
        </div>

        <div class="web-card-surface">
            <div class="web-section-head"><span>协同目标列表</span></div>
            ${goalRows}
        </div>
    `;
}

export function bindAgentHandlers(onRender) {
    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
        fetchAgentData(() => onRender('agent'));
    });

    document.getElementById('web-outreach-toggle')?.addEventListener('click', async () => {
        const next = !(webUi.outreachStatus && webUi.outreachStatus.enabled);
        try {
            webUi.outreachStatus = await apiRequest('/api/bot/outreach', {
                method: 'POST',
                body: JSON.stringify({ enabled: next }),
            });
            onRender('agent');
        } catch (err) {
            console.warn('[web/agent] outreach toggle failed:', err);
        }
    });

    const form = document.getElementById('web-agent-form');
    form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = document.getElementById('web-agent-title');
        const btn = document.getElementById('web-agent-submit');
        const title = input?.value.trim() || '';
        if (!title) return;
        if (btn) { btn.disabled = true; btn.textContent = '创建中…'; }
        try {
            await apiRequest('/api/agent/goals', {
                method: 'POST',
                body: JSON.stringify({ title, description: '', auto_send: true }),
                timeout: 30000,
            });
            if (input) input.value = '';
            await fetchAgentData(() => onRender('agent'));
        } catch (err) {
            console.warn('[web/agent] create failed:', err);
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '创建目标'; }
        }
    });

    document.querySelectorAll('[data-approval-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-id');
            const decision = btn.getAttribute('data-approval-act');
            if (!id || !decision) return;
            btn.disabled = true;
            try {
                await apiRequest(`/api/agent/approvals/${id}`, {
                    method: 'POST',
                    body: JSON.stringify({ decision }),
                    timeout: 30000,
                });
                await fetchAgentData(() => onRender('agent'));
            } catch (err) {
                console.warn('[web/agent] approval failed:', err);
                btn.disabled = false;
            }
        });
    });

    document.querySelectorAll('[data-goal-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-id');
            const act = btn.getAttribute('data-goal-act');
            if (!id || !act) return;
            btn.disabled = true;
            try {
                await apiRequest(`/api/agent/goals/${id}/${act}`, { method: 'POST', timeout: 65000 });
                await fetchAgentData(() => onRender('agent'));
            } catch (err) {
                console.warn('[web/agent] goal action failed:', err);
                btn.disabled = false;
            }
        });
    });

    document.querySelectorAll('[data-del-goal]').forEach((btn) => {
        let armed = false;
        let timer = null;
        btn.addEventListener('click', async () => {
            if (!armed) {
                armed = true;
                btn.textContent = '确认删除？';
                btn.classList.add('is-armed');
                clearTimeout(timer);
                timer = setTimeout(() => {
                    armed = false;
                    btn.textContent = '删除';
                    btn.classList.remove('is-armed');
                }, 2200);
                return;
            }
            clearTimeout(timer);
            const id = btn.getAttribute('data-id');
            if (!id) return;
            await apiRequest(`/api/agent/goals/${id}`, { method: 'DELETE' }).catch(() => {});
            await fetchAgentData(() => onRender('agent'));
        });
    });
}
