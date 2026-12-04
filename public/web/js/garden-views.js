/**
 * P1 Digital Garden views for /web/: Feeds (quick capture + delete),
 * Notes (two-column editor + Markdown/wikilink preview + delete), Bookmarks CRUD.
 */
import { state } from '../../js/state.js';
import { escapeHtml, getChineseDate, getEast8Time, markdownToHtml } from '../../js/utils.js';
import {
    addDeletedId,
    apiSyncBookmark,
    apiSyncFeed,
    apiSyncNote,
    apiSyncWeekly,
    saveBookmarksDatabase,
    saveDatabase,
    saveFeedsDatabase,
    saveNotesDatabase,
    stampLocalUpdate,
    syncFromApi,
} from '../../js/api.js';
import { webUi } from './ui.js';

function syncBadgeHtml() {
    const tone = webUi.syncTone === 'error' ? 'error' : (webUi.syncTone === 'warn' ? 'warn' : 'ok');
    return `
        <button type="button" id="web-sync-badge" class="web-live-badge web-press">
            <span class="web-live-dot" data-tone="${escapeHtml(tone)}"></span>
            <span>${escapeHtml(webUi.syncMessage || '已同步')}</span>
        </button>
    `;
}

function safeHref(url) {
    const s = String(url || '').trim();
    return /^https?:\/\//i.test(s) ? s : '';
}

function bindTwoStepDelete(selector, onConfirm) {
    document.querySelectorAll(selector).forEach((btn) => {
        let armed = false;
        let timer = null;
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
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
            armed = false;
            onConfirm(btn.getAttribute('data-id'));
        });
    });
}

/* ==================== 随手记 Feeds ==================== */
export function renderFeedsView() {
    const feeds = state.feedsDatabase || [];
    const rows = feeds.length
        ? feeds.slice(0, 50).map((f) => `
            <div class="web-feed-item">
                <div class="web-feed-body">${escapeHtml(f.content || '')}</div>
                <div class="web-feed-foot">
                    <span class="web-list-meta">${escapeHtml(f.created_at || f.updated_at || '')}</span>
                    <button type="button" class="web-btn-inline-danger web-press" data-del-feed data-id="${escapeHtml(String(f.id))}">删除</button>
                </div>
            </div>
        `).join('')
        : '<div class="web-list-row"><span>暂无随手记，在上方输入一条想法吧</span><span class="web-list-meta">—</span></div>';

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">随手记</h1>
            ${syncBadgeHtml()}
        </div>

        <form id="web-feed-form" class="web-card-surface web-compose-box">
            <textarea id="web-feed-input" class="web-textarea" rows="2" placeholder="记下此刻的想法…（支持 #标签，Ctrl/Cmd + Enter 发送）" aria-label="随手记内容"></textarea>
            <div class="web-compose-actions">
                <span class="web-list-meta">${escapeHtml(String(feeds.length))} 条记录</span>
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
        try {
            await apiSyncFeed(newFeed, 'POST');
        } catch (err) {
            console.warn('[web/feeds] sync failed:', err);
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
        apiSyncFeed({ id }, 'DELETE').catch(() => {});
    });
}

/* ==================== 知识笔记 Notes ==================== */
export function renderNotesView() {
    const notes = [...(state.notesDatabase || [])].sort((a, b) => Number(b.id) - Number(a.id));
    let activeNote = notes.find((n) => String(n.id) === String(webUi.selectedNoteId)) || null;
    if (!activeNote && !webUi.creatingNote && notes.length) {
        activeNote = notes[0];
        webUi.selectedNoteId = String(activeNote.id);
    }

    const listHtml = notes.length
        ? notes.map((n) => {
            const active = activeNote && String(n.id) === String(activeNote.id) && !webUi.creatingNote;
            return `
                <button type="button" class="web-note-nav-item ${active ? 'active' : ''}" data-select-note="${escapeHtml(String(n.id))}">
                    <span class="web-note-nav-title">${escapeHtml(n.title || '无标题笔记')}</span>
                    <span class="web-list-meta">${escapeHtml(n.date || n.updated_at || '')}</span>
                </button>
            `;
        }).join('')
        : '<div class="web-list-meta" style="padding:12px;">暂无笔记</div>';

    const titleVal = webUi.creatingNote ? '' : (activeNote?.title || '');
    const contentVal = webUi.creatingNote ? '' : (activeNote?.content || '');
    const previewHtml = markdownToHtml(contentVal || '*暂无正文*');

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">知识笔记</h1>
            <div class="web-action-btns">
                ${syncBadgeHtml()}
                <button type="button" id="web-note-new" class="web-btn-obsidian web-press">新建笔记</button>
            </div>
        </div>

        <div class="web-notes-workbench">
            <div class="web-card-surface web-notes-list-pane">${listHtml}</div>

            <div class="web-card-surface web-notes-editor-pane">
                <div class="web-editor-toolbar">
                    <div class="web-seg-group" role="tablist" aria-label="编辑与预览切换">
                        <button type="button" class="web-seg-btn ${!webUi.notePreview ? 'active' : ''}" data-note-mode="edit">编辑</button>
                        <button type="button" class="web-seg-btn ${webUi.notePreview ? 'active' : ''}" data-note-mode="preview">预览</button>
                    </div>
                    <div class="web-action-btns">
                        ${activeNote && !webUi.creatingNote
                            ? `<button type="button" class="web-btn-inline-danger web-press" data-del-note data-id="${escapeHtml(String(activeNote.id))}">删除</button>`
                            : ''}
                        <button type="button" id="web-note-save" class="web-btn-obsidian web-press">保存</button>
                    </div>
                </div>

                <input id="web-note-title" class="web-note-title-input" type="text" value="${escapeHtml(titleVal)}" placeholder="输入笔记标题…" aria-label="笔记标题">

                ${webUi.notePreview
                    ? `<div class="web-markdown-preview">${previewHtml}</div>`
                    : `<textarea id="web-note-content" class="web-note-textarea" placeholder="支持 Markdown 与 [[双向链接]]…" aria-label="笔记正文">${escapeHtml(contentVal)}</textarea>`
                }
            </div>
        </div>
    `;
}

export function bindNotesHandlers(onRender) {
    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
    });

    document.getElementById('web-note-new')?.addEventListener('click', () => {
        webUi.creatingNote = true;
        webUi.notePreview = false;
        onRender('notes');
        setTimeout(() => document.getElementById('web-note-title')?.focus(), 20);
    });

    document.querySelectorAll('[data-select-note]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.creatingNote = false;
            webUi.selectedNoteId = btn.getAttribute('data-select-note');
            onRender('notes');
        });
    });

    document.querySelectorAll('[data-note-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.notePreview = btn.getAttribute('data-note-mode') === 'preview';
            onRender('notes');
        });
    });

    const saveBtn = document.getElementById('web-note-save');
    saveBtn?.addEventListener('click', async () => {
        const title = document.getElementById('web-note-title')?.value.trim() || '';
        const contentEl = document.getElementById('web-note-content');
        const existing = !webUi.creatingNote
            ? (state.notesDatabase || []).find((n) => String(n.id) === String(webUi.selectedNoteId))
            : null;
        const content = contentEl ? contentEl.value : (existing?.content || '');
        if (!title && !content.trim()) return;

        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
        const isEdit = !!existing;
        const nextNote = {
            id: isEdit ? existing.id : Date.now(),
            title: title || '无标题笔记',
            content,
            date: existing ? existing.date : getChineseDate(),
            annotations: existing?.annotations || [],
        };
        stampLocalUpdate(nextNote);
        if (isEdit) {
            const idx = state.notesDatabase.findIndex((n) => String(n.id) === String(existing.id));
            if (idx !== -1) state.notesDatabase[idx] = nextNote;
        } else {
            state.notesDatabase.push(nextNote);
        }
        webUi.creatingNote = false;
        webUi.selectedNoteId = String(nextNote.id);
        saveNotesDatabase();
        try {
            await apiSyncNote(nextNote, isEdit ? 'PUT' : 'POST');
        } catch (err) {
            console.warn('[web/notes] sync failed:', err);
        }
        onRender('notes');
    });

    bindTwoStepDelete('[data-del-note]', async (id) => {
        if (!id) return;
        addDeletedId(id, 'notes');
        state.notesDatabase = (state.notesDatabase || []).filter((n) => String(n.id) !== String(id));
        webUi.selectedNoteId = null;
        saveNotesDatabase();
        onRender('notes');
        apiSyncNote({ id }, 'DELETE').catch(() => {});
    });
}

/* ==================== 灵感收藏 Bookmarks ==================== */
export function renderBookmarksView() {
    const bookmarks = state.bookmarksDatabase || [];
    const rows = bookmarks.length
        ? bookmarks.slice(0, 50).map((b) => {
            const href = safeHref(b.url);
            return `
                <div class="web-list-row">
                    <div class="web-bookmark-main">
                        ${href
                            ? `<a class="web-bookmark-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.title || b.url)}</a>`
                            : `<span>${escapeHtml(b.title || b.url || '未命名收藏')}</span>`}
                        <span class="web-list-meta">${escapeHtml(b.url || '')}</span>
                    </div>
                    <button type="button" class="web-btn-inline-danger web-press" data-del-bm data-id="${escapeHtml(String(b.id))}">删除</button>
                </div>
            `;
        }).join('')
        : '<div class="web-list-row"><span>暂无灵感收藏</span><span class="web-list-meta">—</span></div>';

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">灵感收藏</h1>
            ${syncBadgeHtml()}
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
        apiSyncBookmark(item, 'POST').catch(() => {});
    });

    bindTwoStepDelete('[data-del-bm]', async (id) => {
        if (!id) return;
        addDeletedId(id, 'bookmarks');
        state.bookmarksDatabase = (state.bookmarksDatabase || []).filter((b) => String(b.id) !== String(id));
        saveBookmarksDatabase();
        onRender('bookmarks');
        apiSyncBookmark({ id }, 'DELETE').catch(() => {});
    });
}

/* ==================== 周记 Weeklies ==================== */
export function renderWeekliesView() {
    const weeklies = [...(state.database || [])].sort((a, b) => Number(b.id) - Number(a.id));
    let active = weeklies.find((w) => String(w.id) === String(webUi.selectedWeeklyId)) || null;
    if (!active && !webUi.creatingWeekly && weeklies.length) {
        active = weeklies[0];
        webUi.selectedWeeklyId = String(active.id);
    }

    const listHtml = weeklies.length
        ? weeklies.map((w) => {
            const isSel = active && String(w.id) === String(active.id) && !webUi.creatingWeekly;
            return `
                <button type="button" class="web-note-nav-item ${isSel ? 'active' : ''}" data-select-weekly="${escapeHtml(String(w.id))}">
                    <span class="web-note-nav-title">${escapeHtml(w.title || '未命名周记')}</span>
                    <span class="web-list-meta">${escapeHtml(w.date || w.updated_at || '')}</span>
                </button>
            `;
        }).join('')
        : '<div class="web-list-meta" style="padding:12px;">暂无周记</div>';

    const titleVal = webUi.creatingWeekly ? '' : (active?.title || '');
    const contentVal = webUi.creatingWeekly ? '' : (active?.content || active?.summary || '');
    const previewHtml = markdownToHtml(contentVal || '*暂无正文*');

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">周记</h1>
            <div class="web-action-btns">
                ${syncBadgeHtml()}
                <button type="button" id="web-weekly-new" class="web-btn-obsidian web-press">新建周记</button>
            </div>
        </div>

        <div class="web-notes-workbench">
            <div class="web-card-surface web-notes-list-pane">${listHtml}</div>
            <div class="web-card-surface web-notes-editor-pane">
                <div class="web-editor-toolbar">
                    <div class="web-seg-group" role="tablist" aria-label="周记编辑与预览切换">
                        <button type="button" class="web-seg-btn ${!webUi.weeklyPreview ? 'active' : ''}" data-weekly-mode="edit">编辑</button>
                        <button type="button" class="web-seg-btn ${webUi.weeklyPreview ? 'active' : ''}" data-weekly-mode="preview">预览</button>
                    </div>
                    <div class="web-action-btns">
                        ${active && !webUi.creatingWeekly
                            ? `<button type="button" class="web-btn-inline-danger web-press" data-del-weekly data-id="${escapeHtml(String(active.id))}">删除</button>`
                            : ''}
                        <button type="button" id="web-weekly-save" class="web-btn-obsidian web-press">保存</button>
                    </div>
                </div>
                <input id="web-weekly-title" class="web-note-title-input" type="text" value="${escapeHtml(titleVal)}" placeholder="输入周记标题…" aria-label="周记标题">
                ${webUi.weeklyPreview
                    ? `<div class="web-markdown-preview">${previewHtml}</div>`
                    : `<textarea id="web-weekly-content" class="web-note-textarea" placeholder="记录本周思考与复盘（支持 Markdown）…" aria-label="周记正文">${escapeHtml(contentVal)}</textarea>`
                }
            </div>
        </div>
    `;
}

export function bindWeekliesHandlers(onRender) {
    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
    });
    document.getElementById('web-weekly-new')?.addEventListener('click', () => {
        webUi.creatingWeekly = true;
        webUi.weeklyPreview = false;
        onRender('weeklies');
        setTimeout(() => document.getElementById('web-weekly-title')?.focus(), 20);
    });
    document.querySelectorAll('[data-select-weekly]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.creatingWeekly = false;
            webUi.selectedWeeklyId = btn.getAttribute('data-select-weekly');
            onRender('weeklies');
        });
    });
    document.querySelectorAll('[data-weekly-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            webUi.weeklyPreview = btn.getAttribute('data-weekly-mode') === 'preview';
            onRender('weeklies');
        });
    });

    const saveBtn = document.getElementById('web-weekly-save');
    saveBtn?.addEventListener('click', async () => {
        const title = document.getElementById('web-weekly-title')?.value.trim() || '';
        const contentEl = document.getElementById('web-weekly-content');
        const existing = !webUi.creatingWeekly
            ? (state.database || []).find((w) => String(w.id) === String(webUi.selectedWeeklyId))
            : null;
        const content = contentEl ? contentEl.value : (existing?.content || '');
        if (!title && !content.trim()) return;

        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
        const isEdit = !!existing;
        const nextWeekly = {
            ...(existing || {}),
            id: isEdit ? existing.id : Date.now(),
            title: title || '未命名周记',
            content,
            summary: content.slice(0, 120),
            date: existing ? existing.date : getChineseDate(),
        };
        stampLocalUpdate(nextWeekly);
        if (isEdit) {
            const idx = state.database.findIndex((w) => String(w.id) === String(existing.id));
            if (idx !== -1) state.database[idx] = nextWeekly;
        } else {
            state.database.push(nextWeekly);
        }
        webUi.creatingWeekly = false;
        webUi.selectedWeeklyId = String(nextWeekly.id);
        saveDatabase();
        try {
            await apiSyncWeekly(nextWeekly, isEdit ? 'PUT' : 'POST');
        } catch (err) {
            console.warn('[web/weeklies] sync failed:', err);
        }
        onRender('weeklies');
    });

    bindTwoStepDelete('[data-del-weekly]', async (id) => {
        if (!id) return;
        addDeletedId(id, 'weeklies');
        state.database = (state.database || []).filter((w) => String(w.id) !== String(id));
        webUi.selectedWeeklyId = null;
        saveDatabase();
        onRender('weeklies');
        apiSyncWeekly({ id }, 'DELETE').catch(() => {});
    });
}
