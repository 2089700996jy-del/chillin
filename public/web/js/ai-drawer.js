/**
 * P2 AI Memory Echo right-side slide-over drawer for /web/ with Copy / Save to Note / Save to Feed actions.
 */
import { state } from '../../js/state.js';
import { setHtml } from '../../js/trusted-types.js';
import { escapeHtml, getChineseDate, getEast8Time, markdownToHtml, showToast } from '../../js/utils.js';
import {
    apiSyncFeed,
    apiSyncNote,
    fetchWithFallback,
    saveFeedsDatabase,
    saveNotesDatabase,
    stampLocalUpdate,
} from '../../js/api.js';
import { webUi } from './ui.js';

function isMatchableTitle(title) {
    if (!title || title.length < 2) return false;
    // 纯 ASCII 短词（如 "a"、"go"、"AI"）要求至少 3 个字符，避免大面积误匹配
    if (/^[\x00-\x7F]+$/.test(title) && title.length < 3) return false;
    return true;
}

function findRelatedSources(text) {
    const hay = String(text || '').toLowerCase();
    if (!hay) return [];
    const sources = [];
    for (const n of state.notesDatabase || []) {
        const title = String(n.title || '').trim();
        if (isMatchableTitle(title) && hay.includes(title.toLowerCase())) {
            sources.push({ type: 'note', id: n.id, label: `笔记 · ${title}` });
            if (sources.length >= 4) return sources;
        }
    }
    for (const w of state.database || []) {
        const title = String(w.title || '').trim();
        if (isMatchableTitle(title) && hay.includes(title.toLowerCase())) {
            sources.push({ type: 'weekly', id: w.id, label: `周记 · ${title}` });
            if (sources.length >= 4) return sources;
        }
    }
    return sources;
}

function navigateFromAi(targetView) {
    document.getElementById('web-ai-close')?.click();
    const targetHash = `#/${targetView}`;
    if (window.location.hash === targetHash) {
        window.dispatchEvent(new HashChangeEvent('hashchange'));
    } else {
        window.location.hash = targetHash;
    }
}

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

    setHtml(listEl, webUi.aiHistory.map((m, idx) => {
        const sources = m.role === 'assistant' && !m.pending && m.content
            ? findRelatedSources(m.content)
            : [];
        const sourcesHtml = sources.length
            ? `<div class="web-ai-actions">${sources.map((s) => `<button type="button" class="web-tag-pill web-press" data-ai-src="${escapeHtml(s.type)}" data-src-id="${escapeHtml(String(s.id))}">${escapeHtml(s.label)} →</button>`).join('')}</div>`
            : '';
        const actionsHtml = m.role === 'assistant' && !m.pending && m.content
            ? `
                <div class="web-ai-actions">
                    <button type="button" class="web-btn-inline-pill web-press" data-ai-copy="${idx}">复制</button>
                    <button type="button" class="web-btn-inline-pill web-press" data-ai-note="${idx}">存为笔记</button>
                    <button type="button" class="web-btn-inline-pill web-press" data-ai-feed="${idx}">存为随手记</button>
                </div>
            `
            : '';
        return `
            <div class="web-ai-msg ${m.role === 'user' ? 'is-user' : 'is-bot'}">
                <div class="web-ai-bubble">${m.role === 'user' ? escapeHtml(m.content) : markdownToHtml(m.content || '…')}</div>
                ${sourcesHtml}
                ${actionsHtml}
            </div>
        `;
    }).join(''));

    listEl.querySelectorAll('.wikilink-pill, [data-wikilink]').forEach((pill) => {
        pill.addEventListener('click', (e) => {
            e.preventDefault();
            const target = (pill.getAttribute('data-target') || pill.getAttribute('data-wikilink') || pill.textContent || '').trim().toLowerCase();
            const hit = (state.notesDatabase || []).find((n) => String(n.title || '').trim().toLowerCase() === target);
            if (hit) {
                webUi.creatingNote = false;
                webUi.selectedNoteId = String(hit.id);
                navigateFromAi('notes');
            } else {
                showToast(`未找到笔记「${target}」`, 'info');
            }
        });
    });

    listEl.querySelectorAll('[data-ai-src]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const type = btn.getAttribute('data-ai-src');
            const id = btn.getAttribute('data-src-id');
            if (type === 'note' && id) {
                webUi.creatingNote = false;
                webUi.selectedNoteId = id;
                navigateFromAi('notes');
            } else if (type === 'weekly' && id) {
                webUi.creatingWeekly = false;
                webUi.selectedWeeklyId = id;
                navigateFromAi('weeklies');
            }
        });
    });

    listEl.querySelectorAll('[data-ai-copy]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const msg = webUi.aiHistory[Number(btn.getAttribute('data-ai-copy'))];
            if (!msg?.content) return;
            try {
                await navigator.clipboard.writeText(msg.content);
                showToast('已复制到剪贴板', 'success');
            } catch {
                showToast('复制失败', 'warn');
            }
        });
    });

    listEl.querySelectorAll('[data-ai-note]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const msg = webUi.aiHistory[Number(btn.getAttribute('data-ai-note'))];
            if (!msg?.content) return;
            const title = msg.content.trim().split('\n')[0].replace(/^[#*\s-]+/, '').slice(0, 32) || 'AI 记忆切片';
            const note = { id: Date.now(), title, content: msg.content, date: getChineseDate(), annotations: [] };
            stampLocalUpdate(note);
            state.notesDatabase.push(note);
            saveNotesDatabase();
            showToast('已存为笔记', 'success');
            apiSyncNote(note, 'POST').catch(() => {});
        });
    });

    listEl.querySelectorAll('[data-ai-feed]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const msg = webUi.aiHistory[Number(btn.getAttribute('data-ai-feed'))];
            if (!msg?.content) return;
            const feed = { id: Date.now(), content: msg.content, type: 'text', media_url: null, summary: null, tags: [], created_at: getEast8Time().slice(0, 16) };
            stampLocalUpdate(feed);
            state.feedsDatabase.unshift(feed);
            saveFeedsDatabase();
            showToast('已存入随手记', 'success');
            apiSyncFeed(feed, 'POST').catch(() => {});
        });
    });

    listEl.scrollTop = listEl.scrollHeight;
}

async function sendAiQuestion(question, listEl, submitBtn) {
    const history = webUi.aiHistory.slice(-6).map((m) => ({ role: m.role, content: m.content }));
    webUi.aiHistory.push({ role: 'user', content: question });
    const botMsg = { role: 'assistant', content: '思考中…', pending: true };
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
        botMsg.pending = false;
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
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && drawer.classList.contains('open')) close();
    });

    form?.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = input?.value.trim() || '';
        if (!q) return;
        input.value = '';
        sendAiQuestion(q, listEl, submitBtn);
    });
}
