/**
 * P1/P2 Agent Collaboration view for /web/: Goals with expandable subtasks + retry,
 * Approvals Inbox, and conflict-safe ClawBot QR binding / unbinding.
 */
import { apiRequest, syncFromApi } from '../../js/api.js';
import { escapeHtml, showToast } from '../../js/utils.js';
import { webUi } from './ui.js';

let agentFetching = null;
let clawPollTimer = null;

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

function renderSubtasksHtml(goalId) {
    if (String(webUi.expandedGoalId) !== String(goalId)) return '';
    const detail = webUi.expandedGoalDetail;
    const tasks = (detail && Array.isArray(detail.tasks)) ? detail.tasks : [];
    if (!tasks.length) {
        return '<div class="web-subtask-box"><div class="web-list-meta">暂无子任务明细（可点击「推进」生成计划）</div></div>';
    }
    return `
        <div class="web-subtask-box">
            ${tasks.map((t, idx) => {
                const st = String(t.status || 'pending').toLowerCase();
                const failed = st === 'failed' || st === 'error';
                return `
                    <div class="web-subtask-row">
                        <div>
                            <span>${idx + 1}. ${escapeHtml(t.title || t.step_name || '子任务')}</span>
                            ${t.error_message ? `<div class="web-list-meta" style="color:var(--err-fg);">${escapeHtml(t.error_message)}</div>` : ''}
                        </div>
                        <div class="web-action-btns">
                            <span class="web-delta-pill ${failed ? 'err' : (st === 'completed' || st === 'done' ? 'ok' : 'warn')}">${escapeHtml(st)}</span>
                            ${failed ? `<button type="button" class="web-btn-outline web-press" data-retry-task="${escapeHtml(String(t.id))}" data-goal-id="${escapeHtml(String(goalId))}">重试</button>` : ''}
                        </div>
                    </div>
                `;
            }).join('')}
        </div>
    `;
}

export function renderAgentView() {
    const goals = webUi.agentGoals || [];
    const approvals = (webUi.agentApprovals || []).filter((a) => a.status === 'pending' || !a.status);
    const activeGoals = goals.filter((g) => ['running', 'active', 'planned', 'draft'].includes(String(g.status || '').toLowerCase()));
    const clawBound = !!(webUi.clawStatus && webUi.clawStatus.bound);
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
            const expanded = String(webUi.expandedGoalId) === String(g.id);
            return `
                <div class="web-goal-block">
                    <div class="web-list-row">
                        <button type="button" class="web-goal-title-btn" data-expand-goal="${escapeHtml(String(g.id))}">
                            <strong>${expanded ? '▾' : '▸'} ${escapeHtml(g.title || '未命名目标')}</strong>
                            <span class="web-list-meta">状态: ${escapeHtml(st)} · 进度 ${escapeHtml(String(g.completed_tasks ?? 0))}/${escapeHtml(String(g.total_tasks ?? 0))}</span>
                        </button>
                        <div class="web-action-btns">
                            ${canPause ? `<button type="button" class="web-btn-outline web-press" data-goal-act="pause" data-id="${escapeHtml(String(g.id))}">暂停</button>` : ''}
                            ${canResume ? `<button type="button" class="web-btn-outline web-press" data-goal-act="${st === 'paused' ? 'continue' : 'start'}" data-id="${escapeHtml(String(g.id))}">推进</button>` : ''}
                            <button type="button" class="web-btn-inline-danger web-press" data-del-goal data-id="${escapeHtml(String(g.id))}">删除</button>
                        </div>
                    </div>
                    ${renderSubtasksHtml(g.id)}
                </div>
            `;
        }).join('')
        : '<div class="web-list-row"><span>暂无 Agent 目标</span><span class="web-list-meta">可在上方新建</span></div>';

    const qrBox = !clawBound && webUi.clawQr
        ? `
            <div class="web-card-surface web-claw-qr-box">
                <img src="${escapeHtml(webUi.clawQr.url)}" alt="微信 ClawBot 绑定二维码" class="web-claw-qr-img">
                <div>
                    <div class="web-section-head" style="margin-bottom:4px;">请用微信扫码确认绑定</div>
                    <div class="web-list-meta">${escapeHtml(webUi.clawQr.note || '扫码后会自动同步到当前账号')}</div>
                    <button type="button" id="web-claw-cancel" class="web-btn-outline web-press" style="margin-top:10px;">取消扫码</button>
                </div>
            </div>
        `
        : '';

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
                <div class="web-kpi-head">
                    <span>微信 ClawBot</span>
                    <button type="button" id="web-outreach-toggle" class="web-btn-inline-pill web-press">主动关怀: ${outreachEnabled ? '开' : '关'}</button>
                </div>
                <div class="web-kpi-mid">
                    <div class="web-kpi-val">${clawBound ? '已绑定' : '未绑定'}</div>
                    ${clawBound
                        ? '<button type="button" id="web-claw-unbind" class="web-btn-inline-danger web-press">解绑</button>'
                        : '<button type="button" id="web-claw-bind" class="web-btn-obsidian web-press">扫码绑定</button>'
                    }
                </div>
            </div>
        </div>

        ${qrBox}

        <form id="web-agent-form" class="web-card-surface web-bm-compose">
            <input id="web-agent-title" class="web-input-sm" type="text" required placeholder="输入新目标（例如：整理本周笔记并生成摘要）…" aria-label="新目标标题">
            <button type="submit" id="web-agent-submit" class="web-btn-obsidian web-press">创建目标</button>
        </form>

        <div class="web-card-surface">
            <div class="web-section-head"><span>待审批队列</span></div>
            ${approvalRows}
        </div>

        <div class="web-card-surface">
            <div class="web-section-head"><span>协同目标列表（点击目标展开子任务）</span></div>
            ${goalRows}
        </div>
    `;
}

function stopClawPoll() {
    if (clawPollTimer) {
        clearInterval(clawPollTimer);
        clawPollTimer = null;
    }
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
            showToast(`主动关怀已${next ? '开启' : '关闭'}`, 'success');
            onRender('agent');
        } catch (err) {
            showToast(err?.message || '设置失败', 'error');
        }
    });

    document.getElementById('web-claw-bind')?.addEventListener('click', async () => {
        stopClawPoll();
        try {
            const qr = await apiRequest('/api/bot/claw/qrcode', { method: 'POST' });
            const url = String(qr?.url || '');
            if (!/^(https:\/\/|data:image\/)/i.test(url)) throw new Error('二维码地址无效');
            webUi.clawQr = { url, note: '等待微信扫码…' };
            onRender('agent');

            clawPollTimer = setInterval(async () => {
                if (webUi.currentView !== 'agent' || !webUi.clawQr) {
                    stopClawPoll();
                    return;
                }
                try {
                    const st = await apiRequest('/api/bot/claw/check', { method: 'POST' });
                    if (st && st.bound) {
                        stopClawPoll();
                        webUi.clawQr = null;
                        webUi.clawStatus = st;
                        showToast('微信 ClawBot 绑定成功', 'success');
                        onRender('agent');
                    } else if (st && st.status === 'scaned') {
                        webUi.clawQr.note = '已扫码，请在手机上确认';
                        onRender('agent');
                    } else if (st && (st.status === 'expired' || st.status === 'error' || st.status === 'binded_redirect')) {
                        stopClawPoll();
                        webUi.clawQr = null;
                        showToast(st.message || '扫码未完成，请重试', 'warn');
                        onRender('agent');
                    }
                } catch { /* ignore transient poll error */ }
            }, 2200);
        } catch (err) {
            showToast(err?.message || '生成二维码失败', 'error');
        }
    });

    document.getElementById('web-claw-cancel')?.addEventListener('click', () => {
        stopClawPoll();
        webUi.clawQr = null;
        onRender('agent');
    });

    const unbindBtn = document.getElementById('web-claw-unbind');
    if (unbindBtn) {
        let armed = false;
        let t = null;
        unbindBtn.addEventListener('click', async () => {
            if (!armed) {
                armed = true;
                unbindBtn.textContent = '确认解绑？';
                unbindBtn.classList.add('is-armed');
                clearTimeout(t);
                t = setTimeout(() => { armed = false; unbindBtn.textContent = '解绑'; unbindBtn.classList.remove('is-armed'); }, 2200);
                return;
            }
            clearTimeout(t);
            try {
                webUi.clawStatus = await apiRequest('/api/bot/claw', { method: 'DELETE' });
                showToast('已解绑微信 ClawBot', 'info');
                onRender('agent');
            } catch (err) {
                showToast(err?.message || '解绑失败', 'error');
            }
        });
    }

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
            showToast('目标已创建', 'success');
            await fetchAgentData(() => onRender('agent'));
        } catch (err) {
            showToast(err?.message || '创建目标失败', 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '创建目标'; }
        }
    });

    document.querySelectorAll('[data-expand-goal]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const gid = btn.getAttribute('data-expand-goal');
            if (!gid) return;
            if (String(webUi.expandedGoalId) === String(gid)) {
                webUi.expandedGoalId = null;
                webUi.expandedGoalDetail = null;
                onRender('agent');
                return;
            }
            webUi.expandedGoalId = gid;
            webUi.expandedGoalDetail = null;
            try {
                webUi.expandedGoalDetail = await apiRequest(`/api/agent/goals/${gid}`, { timeout: 20000 });
            } catch { /* ignore */ }
            onRender('agent');
        });
    });

    document.querySelectorAll('[data-retry-task]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const tid = btn.getAttribute('data-retry-task');
            const gid = btn.getAttribute('data-goal-id');
            if (!tid || !gid) return;
            btn.disabled = true;
            try {
                webUi.expandedGoalDetail = await apiRequest(`/api/agent/goals/${gid}/tasks/${tid}/retry`, { method: 'POST', timeout: 30000 });
                showToast('子任务已重新排队', 'success');
                onRender('agent');
            } catch (err) {
                showToast(err?.message || '重试失败', 'error');
                btn.disabled = false;
            }
        });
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
                showToast(decision === 'approve' ? '已同意执行' : '已拒绝', 'success');
                await fetchAgentData(() => onRender('agent'));
            } catch (err) {
                showToast(err?.message || '审批操作失败', 'error');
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
                showToast(err?.message || '操作失败', 'error');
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
            showToast('目标已删除', 'info');
            await fetchAgentData(() => onRender('agent'));
        });
    });
}
