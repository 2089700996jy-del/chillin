/**
 * P2 AI Memory Echo right-side slide-over drawer for /web/.
 */
import { state } from '../../js/state.js';
import { setHtml } from '../../js/trusted-types.js';
import { escapeHtml, markdownToHtml } from '../../js/utils.js';
import { fetchWithFallback } from '../../js/api.js';
import { webUi } from './ui.js';

function renderMessages(listEl) {
    if (!listEl) return;
    if (!webUi.aiHistory.length) {
        setHtml(listEl, `
            <div class="web-ai-empty">
                <p>向记忆库提问，或总结近期的笔记与周记。</p>
                <div class="web-ai-prompts">
                    <button type="button" class="web-btn-outline web-press" data-ai-suggest="总结我最近的笔记重点">总结近期笔记</button>
                    <button type="button" class="web-btn-outline web-press" data-ai-suggest="我最近在关注哪些主题？">近期关注主题</button>
                </div>
            </div>
        `);
        listEl.querySelectorAll('[data-ai-suggest]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const input = document.getElementById('web-ai-input');
                if (input) {
                    input.value = btn.getAttribute('data-ai-suggest') || '';
                    document.getElementById('web-ai-form')?.requestSubmit();
                }
            });
        });
        return;
    }

    setHtml(listEl, webUi.aiHistory.map((m) => `
        <div class="web-ai-msg ${m.role === 'user' ? 'is-user' : 'is-bot'}">
            <div class="web-ai-bubble">${m.role === 'user' ? escapeHtml(m.content) : markdownToHtml(m.content || '…')}</div>
        </div>
    `).join(''));
    listEl.scrollTop = listEl.scrollHeight;
}

async function sendAiQuestion(question, listEl, submitBtn) {
    const history = webUi.aiHistory.slice(-6).map((m) => ({ role: m.role, content: m.content }));
    webUi.aiHistory.push({ role: 'user', content: question });
    const botMsg = { role: 'assistant', content: '思考中…' };
    webUi.aiHistory.push(botMsg);
    renderMessages(listEl);

    if (submitBtn) submitBtn.disabled = true;
    try {
        const headers = { 'Content-Type': 'application/json' };
        if (state.authToken) headers['Authorization'] = `Bearer ${state.authToken}`;
        const res = await fetchWithFallback('/api/ai/chat', {
            method: 'POST',
            headers,
            body: JSON.stringify({ question, stream: true, history }),
        });

        if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData?.error || `请求失败 (${res.status})`);
        }

        const ctype = res.headers.get('content-type') || '';
        if (ctype.includes('text/event-stream') && res.body) {
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';
            let full = '';
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() || '';
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed.startsWith('data:')) continue;
                    const payload = trimmed.slice(5).trim();
                    if (!payload || payload === '[DONE]') continue;
                    try {
                        const obj = JSON.parse(payload);
                        const chunk = obj.delta ?? obj.token ?? obj.content ?? obj.reply ?? '';
                        if (chunk) {
                            full += chunk;
                            botMsg.content = full;
                            renderMessages(listEl);
                        }
                    } catch { /* ignore non-JSON SSE heartbeat */ }
                }
            }
            if (!full) botMsg.content = '未收到有效回复。';
        } else {
            const data = await res.json();
            botMsg.content = data?.reply || data?.answer || '未收到有效回复。';
        }
    } catch (err) {
        botMsg.content = `请求失败：${err?.message || '请稍后再试'}`;
    } finally {
        if (submitBtn) submitBtn.disabled = false;
        renderMessages(listEl);
    }
}

export function bindAiDrawer() {
    const drawer = document.getElementById('web-ai-drawer');
    const listEl = document.getElementById('web-ai-messages');
    const form = document.getElementById('web-ai-form');
    const input = document.getElementById('web-ai-input');
    const submitBtn = document.getElementById('web-ai-submit');
    if (!drawer) return;

    const open = () => {
        renderMessages(listEl);
        drawer.classList.add('open');
        drawer.setAttribute('aria-hidden', 'false');
        setTimeout(() => input?.focus(), 60);
    };
    const close = () => {
        drawer.classList.remove('open');
        drawer.setAttribute('aria-hidden', 'true');
    };

    document.getElementById('web-dock-ai')?.addEventListener('click', open);
    document.getElementById('web-ai-close')?.addEventListener('click', close);
    drawer.addEventListener('click', (e) => {
        if (e.target === drawer) close();
    });

    form?.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = input?.value.trim() || '';
        if (!q) return;
        input.value = '';
        sendAiQuestion(q, listEl, submitBtn);
    });
}
