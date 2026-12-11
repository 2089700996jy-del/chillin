/**
 * Feeds view for /web/: quick capture, filtering, image upload, and feeds-to-note synthesis.
 */
import { state } from '../../../js/state.js';
import { escapeHtml, getEast8Time, markdownToHtml, showToast } from '../../../js/utils.js';
import {
    addDeletedId,
    apiSyncFeed,
    fetchWithFallback,
    saveFeedsDatabase,
    stampLocalUpdate,
    syncFromApi,
} from '../../../js/api.js';
import { webUi } from '../ui.js';
import {
    NOTE_DRAFT_KEY,
    bindImagePasteAndPick,
    bindTwoStepDelete,
    saveDraft,
    syncBadgeHtml,
} from './shared.js';

export function renderFeedsView() {
    const allFeeds = state.feedsDatabase || [];
    const q = webUi.feedQuery.trim().toLowerCase();
    const qTag = q.replace(/^#+/, '');
    const feeds = q
        ? allFeeds.filter((f) => {
            const hitText = String(f.content || '').toLowerCase().includes(q)
                || (qTag && String(f.content || '').toLowerCase().includes(qTag));
            const hitTag = Array.isArray(f.tags) && qTag
                && f.tags.some((t) => String(t || '').replace(/^#+/, '').toLowerCase().includes(qTag));
            return hitText || hitTag;
        })
        : allFeeds;

    const rows = feeds.length
        ? feeds.slice(0, 60).map((f) => `
            <div class="web-feed-item">
                <div class="web-feed-body">${markdownToHtml(f.content || '')}</div>
                <div class="web-feed-foot">
                    <span class="web-list-meta">${escapeHtml(f.created_at || f.updated_at || '')}</span>
                    <button type="button" class="web-btn-inline-danger web-press" data-del-feed data-id="${escapeHtml(String(f.id))}">删除</button>
                </div>
            </div>
        `).join('')
        : `<div class="web-list-row"><span>${q ? '没有匹配的随手记' : '暂无随手记，在上方输入一条想法吧'}</span><span class="web-list-meta">—</span></div>`;

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">随手记</h1>
            <div class="web-action-btns">
                <input id="web-feed-filter" class="web-input-sm web-filter-input" type="search" value="${escapeHtml(webUi.feedQuery)}" placeholder="过滤随手记…" aria-label="过滤随手记">
                ${syncBadgeHtml()}
            </div>
        </div>

        <form id="web-feed-form" class="web-card-surface web-compose-box">
            <textarea id="web-feed-input" class="web-textarea" rows="2" placeholder="记下此刻的想法…（支持 #标签、粘贴图片，Ctrl/Cmd + Enter 发送）" aria-label="随手记内容"></textarea>
            <input id="web-feed-file" type="file" accept="image/*" hidden>
            <div class="web-compose-actions">
                <div class="web-action-btns">
                    <button type="button" id="web-feed-upload" class="web-btn-outline web-press">插入图片</button>
                    <span class="web-list-meta">${escapeHtml(String(feeds.length))} 条记录</span>
                    ${feeds.length ? `<button type="button" id="web-feeds-to-note" class="web-btn-inline-pill web-press" title="把当前列表前 15 条随手记整理成笔记草稿">整理成笔记</button>` : ''}
                </div>
                <button type="submit" id="web-feed-submit" class="web-btn-obsidian web-press">发送随手记</button>
            </div>
        </form>

        <div class="web-card-surface web-feed-list">${rows}</div>
    `;
}

export function bindFeedsHandlers(onRender) {
    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
    });

    document.getElementById('web-feeds-to-note')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const allFeeds = state.feedsDatabase || [];
        const q = webUi.feedQuery.trim().toLowerCase();
        const qTag = q.replace(/^#+/, '');
        const matched = (q
            ? allFeeds.filter((f) => {
                const hitText = String(f.content || '').toLowerCase().includes(q)
                    || (qTag && String(f.content || '').toLowerCase().includes(qTag));
                const hitTag = Array.isArray(f.tags) && qTag
                    && f.tags.some((t) => String(t || '').replace(/^#+/, '').toLowerCase().includes(qTag));
                return hitText || hitTag;
            })
            : allFeeds).slice(0, 15);
        if (!matched.length) return;
        if (webUi.noteDirty && typeof window !== 'undefined' && !window.confirm('当前笔记有未保存草稿，确定要覆盖并生成新草稿吗？')) {
            return;
        }

        btn.disabled = true;
        btn.textContent = '整理中…';
        const topic = webUi.feedQuery.trim() || '近期随手记';
        const bullets = matched.map((f) => `- [${f.created_at || ''}] ${String(f.content || '').trim()}`).join('\n');
        const noteTitles = (state.notesDatabase || []).map((n) => n.title).filter(Boolean).slice(0, 20).join('、');

        let draftContent = `## ${topic} 梳理\n\n${bullets}`;
        try {
            const headers = { 'Content-Type': 'application/json' };
            if (state.authToken) headers['Authorization'] = `Bearer ${state.authToken}`;
            const prompt = `请把以下关于「${topic}」的随手记碎片整理成一篇结构清晰的 Markdown 笔记草稿（包含要点小标题、核心结论；若与已有笔记「${noteTitles}」相关，可用 [[笔记标题]] 标注双链）。只输出 Markdown 正文：\n\n${bullets}`;
            const res = await fetchWithFallback('/api/ai/chat', {
                method: 'POST',
                headers,
                body: JSON.stringify({ question: prompt, stream: false, history: [] }),
            });
            if (res.ok) {
                const data = await res.json().catch(() => null);
                const reply = data?.reply || data?.answer || '';
                if (reply.trim()) draftContent = reply.trim();
            }
        } catch { /* audit-ignore: intentional-fallback 离线或 AI 不可用时回退到本地清单草稿 */ }

        const draftTitle = `${topic.replace(/^#+/, '')} 笔记整理`;
        saveDraft(NOTE_DRAFT_KEY, { id: 'new', title: draftTitle, content: draftContent });
        webUi.creatingNote = true;
        webUi.noteDirty = true;
        webUi.notePreview = false;
        showToast('已生成笔记草稿，请在编辑器微调后保存', 'success');
        window.location.hash = '#/notes';
    });

    const filterEl = document.getElementById('web-feed-filter');
    filterEl?.addEventListener('input', () => {
        const pos = filterEl.selectionStart;
        webUi.feedQuery = filterEl.value;
        onRender('feeds');
        const next = document.getElementById('web-feed-filter');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });

    bindImagePasteAndPick({
        textareaId: 'web-feed-input',
        fileInputId: 'web-feed-file',
        btnId: 'web-feed-upload',
    });

    const form = document.getElementById('web-feed-form');
    const input = document.getElementById('web-feed-input');
    const submitBtn = document.getElementById('web-feed-submit');

    const submitFeed = async () => {
        const content = input?.value.trim() || '';
        if (!content) return;
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '发送中…'; }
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
        state.feedsDatabase.unshift(newFeed);
        saveFeedsDatabase();
        onRender('feeds');
        showToast('随手记已保存', 'success');
        try {
            await apiSyncFeed(newFeed, 'POST');
        } catch (err) {
            showToast('云端同步失败，已暂存本地', 'warn');
        }
    };

    form?.addEventListener('submit', (e) => {
        e.preventDefault();
        submitFeed();
    });

    input?.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            submitFeed();
        }
    });

    bindTwoStepDelete('[data-del-feed]', async (id) => {
        if (!id) return;
        addDeletedId(id, 'feeds');
        state.feedsDatabase = (state.feedsDatabase || []).filter((f) => String(f.id) !== String(id));
        saveFeedsDatabase();
        onRender('feeds');
        showToast('已删除随手记', 'info');
        apiSyncFeed({ id }, 'DELETE').catch(() => {});
    });
}
