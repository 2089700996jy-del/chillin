/**
 * Bookmarks & Prompts view for /web/: web links, bookmark clipping to notes, and prompt templates.
 */
import { state } from '../../../js/state.js';
import { escapeHtml, getChineseDate, showToast } from '../../../js/utils.js';
import {
    addDeletedId,
    apiRequest,
    apiSyncBookmark,
    apiSyncPrompt,
    saveBookmarksDatabase,
    savePromptsDatabase,
    stampLocalUpdate,
    syncFromApi,
} from '../../../js/api.js';
import { webUi } from '../ui.js';
import {
    bindTwoStepDelete,
    persistAndSyncNote,
    safeHref,
    syncBadgeHtml,
} from './shared.js';

const inFlightClipIds = new Set();

export function renderBookmarksView() {
    const tab = webUi.bookmarkTab === 'prompts' ? 'prompts' : 'links';
    const allLinks = state.bookmarksDatabase || [];
    const allPrompts = state.promptsDatabase || [];

    const tabsHtml = `
        <div class="web-seg-group" role="tablist" aria-label="收藏分类">
            <button type="button" class="web-seg-btn ${tab === 'links' ? 'active' : ''}" data-bm-tab="links">网址 (${escapeHtml(String(allLinks.length))})</button>
            <button type="button" class="web-seg-btn ${tab === 'prompts' ? 'active' : ''}" data-bm-tab="prompts">提示词 (${escapeHtml(String(allPrompts.length))})</button>
        </div>
    `;

    if (tab === 'prompts') {
        const pq = webUi.promptQuery.trim().toLowerCase();
        const prompts = pq
            ? allPrompts.filter((p) =>
                (p.title || '').toLowerCase().includes(pq)
                || (p.content || '').toLowerCase().includes(pq)
                || (p.project || '').toLowerCase().includes(pq)
                || (p.scene || '').toLowerCase().includes(pq)
                || (p.tags || '').toLowerCase().includes(pq))
            : allPrompts;

        const promptRows = prompts.length
            ? prompts.slice(0, 60).map((p) => `
                <div class="web-list-row" style="align-items:flex-start;">
                    <div class="web-bookmark-main" style="flex:1;min-width:0;">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                            <strong>${escapeHtml(p.title || '未命名提示词')}</strong>
                            <span class="web-kbd">${escapeHtml(p.scene || '通用')}</span>
                            ${p.project ? `<span class="web-list-meta">${escapeHtml(p.project)}</span>` : ''}
                        </div>
                        <span class="web-list-meta" style="white-space:pre-wrap;word-break:break-word;margin-top:4px;">${escapeHtml((p.content || '').slice(0, 220))}${(p.content || '').length > 220 ? '…' : ''}</span>
                    </div>
                    <div class="web-action-btns">
                        <button type="button" class="web-btn-inline-pill web-press" data-copy-prompt data-id="${escapeHtml(String(p.id))}">复制</button>
                        <button type="button" class="web-btn-inline-danger web-press" data-del-prompt data-id="${escapeHtml(String(p.id))}">删除</button>
                    </div>
                </div>
            `).join('')
            : `<div class="web-list-row"><span>${pq ? '没有匹配的提示词' : '暂无提示词，在上方添加一条常用 Prompt 吧'}</span><span class="web-list-meta">—</span></div>`;

        return `
            <div class="web-title-row">
                <div class="web-action-btns">
                    <h1 class="web-page-title">收藏</h1>
                    ${tabsHtml}
                </div>
                <div class="web-action-btns">
                    <input id="web-prompt-filter" class="web-input-sm web-filter-input" type="search" value="${escapeHtml(webUi.promptQuery)}" placeholder="筛选提示词…" aria-label="筛选提示词">
                    ${syncBadgeHtml()}
                </div>
            </div>

            <form id="web-prompt-form" class="web-card-surface web-compose-box">
                <div class="web-bm-compose">
                    <input id="web-prompt-title" class="web-input-sm" type="text" required placeholder="提示词标题" aria-label="提示词标题">
                    <input id="web-prompt-project" class="web-input-sm" type="text" placeholder="项目（可选，默认通用）" aria-label="所属项目">
                    <select id="web-prompt-scene" class="web-input-sm" aria-label="场景">
                        <option value="通用">通用</option>
                        <option value="开发">开发</option>
                        <option value="写作">写作</option>
                        <option value="润色">润色</option>
                        <option value="推演">推演</option>
                        <option value="翻译">翻译</option>
                        <option value="角色">角色</option>
                    </select>
                </div>
                <textarea id="web-prompt-content" class="web-textarea" rows="3" required placeholder="输入提示词正文（支持 {{变量}} 占位）…" aria-label="提示词正文"></textarea>
                <div class="web-compose-actions">
                    <span class="web-list-meta">${escapeHtml(String(prompts.length))} 条提示词</span>
                    <button type="submit" class="web-btn-obsidian web-press">添加提示词</button>
                </div>
            </form>

            <div class="web-card-surface">${promptRows}</div>
        `;
    }

    const q = webUi.bookmarkQuery.trim().toLowerCase();
    const bookmarks = q
        ? allLinks.filter((b) => (b.title || '').toLowerCase().includes(q) || (b.url || '').toLowerCase().includes(q) || (b.desc || b.description || '').toLowerCase().includes(q))
        : allLinks;

    const rows = bookmarks.length
        ? bookmarks.slice(0, 60).map((b) => {
            const href = safeHref(b.url);
            const sub = b.url || b.desc || b.description || '';
            return `
                <div class="web-list-row">
                    <div class="web-bookmark-main">
                        ${href
                            ? `<a class="web-bookmark-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.title || b.url)}</a>`
                            : `<span>${escapeHtml(b.title || b.url || '未命名收藏')}</span>`}
                        ${sub ? `<span class="web-list-meta">${escapeHtml(sub)}</span>` : ''}
                    </div>
                    <div class="web-action-btns">
                        ${href ? `<button type="button" class="web-btn-inline-pill web-press" data-clip-bm data-id="${escapeHtml(String(b.id))}" ${inFlightClipIds.has(String(b.id)) ? 'disabled' : ''}>${inFlightClipIds.has(String(b.id)) ? '剪藏中…' : '剪藏为笔记'}</button>` : ''}
                        <button type="button" class="web-btn-inline-danger web-press" data-del-bm data-id="${escapeHtml(String(b.id))}">删除</button>
                    </div>
                </div>
            `;
        }).join('')
        : '<div class="web-list-row"><span>暂无收藏</span><span class="web-list-meta">—</span></div>';

    return `
        <div class="web-title-row">
            <div class="web-action-btns">
                <h1 class="web-page-title">收藏</h1>
                ${tabsHtml}
            </div>
            <div class="web-action-btns">
                <input id="web-bm-filter" class="web-input-sm web-filter-input" type="search" value="${escapeHtml(webUi.bookmarkQuery)}" placeholder="筛选收藏…" aria-label="筛选收藏">
                ${syncBadgeHtml()}
            </div>
        </div>

        <form id="web-bm-form" class="web-card-surface web-bm-compose">
            <input id="web-bm-title" class="web-input-sm" type="text" placeholder="标题" aria-label="收藏标题">
            <input id="web-bm-url" class="web-input-sm" type="url" required placeholder="https://..." aria-label="收藏链接">
            <button type="submit" class="web-btn-obsidian web-press">添加收藏</button>
        </form>

        <div class="web-card-surface">${rows}</div>
    `;
}

export function bindBookmarksHandlers(onRender) {
    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
    });

    document.querySelectorAll('[data-bm-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.bookmarkTab = btn.getAttribute('data-bm-tab') || 'links';
            onRender('bookmarks');
        });
    });

    const filterEl = document.getElementById('web-bm-filter');
    filterEl?.addEventListener('input', () => {
        const pos = filterEl.selectionStart;
        webUi.bookmarkQuery = filterEl.value;
        onRender('bookmarks');
        const next = document.getElementById('web-bm-filter');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });

    const promptFilterEl = document.getElementById('web-prompt-filter');
    promptFilterEl?.addEventListener('input', () => {
        const pos = promptFilterEl.selectionStart;
        webUi.promptQuery = promptFilterEl.value;
        onRender('bookmarks');
        const next = document.getElementById('web-prompt-filter');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });

    document.getElementById('web-bm-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = document.getElementById('web-bm-title')?.value.trim() || '';
        const url = document.getElementById('web-bm-url')?.value.trim() || '';
        if (!url) return;
        const item = {
            id: Date.now(),
            title: title || url,
            url,
            category: 'web',
            date: getChineseDate(),
        };
        stampLocalUpdate(item);
        state.bookmarksDatabase.unshift(item);
        saveBookmarksDatabase();
        onRender('bookmarks');
        showToast('已添加到收藏', 'success');
        apiSyncBookmark(item, 'POST').catch(() => {});
    });

    document.getElementById('web-prompt-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = document.getElementById('web-prompt-title')?.value.trim() || '';
        const project = document.getElementById('web-prompt-project')?.value.trim() || '通用';
        const scene = document.getElementById('web-prompt-scene')?.value || '通用';
        const content = document.getElementById('web-prompt-content')?.value.trim() || '';
        if (!title || !content) return;
        const item = {
            id: Date.now(),
            title,
            project,
            scene,
            content,
            description: '',
            tags: '',
            is_pinned: 0,
        };
        stampLocalUpdate(item);
        state.promptsDatabase = state.promptsDatabase || [];
        state.promptsDatabase.unshift(item);
        savePromptsDatabase();
        onRender('bookmarks');
        showToast('已添加提示词', 'success');
        apiSyncPrompt(item, 'POST').catch(() => {});
    });

    document.querySelectorAll('[data-copy-prompt]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-id');
            const hit = (state.promptsDatabase || []).find((p) => String(p.id) === String(id));
            if (!hit?.content) return;
            try {
                await navigator.clipboard.writeText(hit.content);
                showToast('已复制提示词内容', 'success');
            } catch {
                showToast('复制失败，请手动选中复制', 'warn');
            }
        });
    });

    document.querySelectorAll('[data-clip-bm]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const id = String(btn.getAttribute('data-id') || '');
            if (!id || inFlightClipIds.has(id)) return;
            const bm = (state.bookmarksDatabase || []).find((b) => String(b.id) === id);
            if (!bm?.url) return;

            inFlightClipIds.add(id);
            btn.disabled = true;
            btn.textContent = '剪藏中…';
            try {
                const res = await apiRequest('/api/bookmarks/clip', {
                    method: 'POST',
                    body: JSON.stringify({ url: bm.url, title: bm.title || '' }),
                });
                const existing = (state.notesDatabase || []).find(
                    (n) => n && (n.source_url === bm.url || String(n.content || '').includes(`](${bm.url})`))
                );
                const isEdit = !!existing;
                const note = {
                    id: isEdit ? existing.id : Date.now(),
                    title: res?.title || bm.title || bm.url,
                    content: res?.content || `> 来源：[${bm.title || bm.url}](${bm.url})`,
                    date: isEdit ? existing.date : getChineseDate(),
                    annotations: existing?.annotations || [],
                    source_url: bm.url,
                };
                webUi.creatingNote = false;
                webUi.selectedNoteId = String(note.id);
                webUi.notePreview = false;
                await persistAndSyncNote(note, isEdit);
                window.location.hash = '#/notes';
            } catch (err) {
                showToast(err?.message || '网页剪藏失败', 'error');
            } finally {
                inFlightClipIds.delete(id);
                if (btn.isConnected) {
                    btn.disabled = false;
                    btn.textContent = '剪藏为笔记';
                }
            }
        });
    });

    bindTwoStepDelete('[data-del-bm]', async (id) => {
        if (!id) return;
        addDeletedId(id, 'bookmarks');
        state.bookmarksDatabase = (state.bookmarksDatabase || []).filter((b) => String(b.id) !== String(id));
        saveBookmarksDatabase();
        onRender('bookmarks');
        showToast('已删除收藏', 'info');
        apiSyncBookmark({ id }, 'DELETE').catch(() => {});
    });

    bindTwoStepDelete('[data-del-prompt]', async (id) => {
        if (!id) return;
        addDeletedId(id, 'prompts');
        state.promptsDatabase = (state.promptsDatabase || []).filter((p) => String(p.id) !== String(id));
        savePromptsDatabase();
        onRender('bookmarks');
        showToast('已删除提示词', 'info');
        apiSyncPrompt({ id }, 'DELETE').catch(() => {});
    });
}
