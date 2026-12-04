/**
 * P1/P2 Digital Garden views for /web/: Feeds, Notes, Bookmarks, Weeklies
 * with search filtering, draft protection, Ctrl+S save, R2 image upload/paste, and [[wikilink]] jump.
 */
import { state } from '../../js/state.js';
import { escapeHtml, getChineseDate, getEast8Time, markdownToHtml, showToast } from '../../js/utils.js';
import {
    addDeletedId,
    apiSyncBookmark,
    apiSyncFeed,
    apiSyncNote,
    apiSyncPrompt,
    apiSyncWeekly,
    saveBookmarksDatabase,
    saveDatabase,
    saveFeedsDatabase,
    saveNotesDatabase,
    savePromptsDatabase,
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

async function handleImageUpload(file, targetEl, triggerBtn, onAfterInsert) {
    if (!file || !targetEl) return;
    try {
        const { uploadSingleImage } = await import('../../js/upload.js');
        await uploadSingleImage(file, { targetInput: targetEl, mode: 'markdown', btn: triggerBtn || null });
        if (typeof onAfterInsert === 'function') onAfterInsert();
    } catch (err) {
        showToast(err?.message || '图片上传失败', 'error');
    }
}

function bindImagePasteAndPick({ textareaId, fileInputId, btnId, onInserted }) {
    const ta = document.getElementById(textareaId);
    const fileIn = document.getElementById(fileInputId);
    const btn = document.getElementById(btnId);

    btn?.addEventListener('click', () => fileIn?.click());
    fileIn?.addEventListener('change', () => {
        const f = fileIn.files && fileIn.files[0];
        if (f) handleImageUpload(f, ta, btn, onInserted);
        fileIn.value = '';
    });
    ta?.addEventListener('paste', (e) => {
        const items = e.clipboardData?.items || [];
        for (const item of items) {
            if (item.type && item.type.startsWith('image/')) {
                const file = item.getAsFile();
                if (file) {
                    e.preventDefault();
                    handleImageUpload(file, ta, btn, onInserted);
                    break;
                }
            }
        }
    });
}

function bindWikilinkClicks(container, onRender) {
    if (!container) return;
    container.addEventListener('click', (e) => {
        const pill = e.target.closest('.wikilink-pill, [data-wikilink]');
        if (!pill) return;
        e.preventDefault();
        const targetTitle = (pill.getAttribute('data-target') || pill.getAttribute('data-wikilink') || pill.textContent || '').trim();
        if (!targetTitle) return;
        const hit = (state.notesDatabase || []).find(
            (n) => String(n.title || '').trim().toLowerCase() === targetTitle.toLowerCase()
        );
        if (hit) {
            webUi.creatingNote = false;
            webUi.selectedNoteId = String(hit.id);
            webUi.notePreview = false;
            window.location.hash = '#/notes';
            if (webUi.currentView === 'notes') onRender('notes');
        } else {
            showToast(`未找到笔记「${targetTitle}」`, 'info');
        }
    });
}

/* ==================== 随手记 Feeds ==================== */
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

/* ==================== 知识笔记 Notes ==================== */
const NOTE_DRAFT_KEY = 'chillin_web_note_draft';

function readDraft(key) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch { return null; }
}

function saveDraft(key, payload) {
    try { localStorage.setItem(key, JSON.stringify(payload)); } catch { /* ignore */ }
}

function clearDraft(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export function renderNotesView() {
    const allNotes = [...(state.notesDatabase || [])].sort((a, b) => Number(b.id) - Number(a.id));
    const q = webUi.noteQuery.trim().toLowerCase();
    const notes = q
        ? allNotes.filter((n) => (n.title || '').toLowerCase().includes(q) || (n.content || '').toLowerCase().includes(q))
        : allNotes;

    let activeNote = allNotes.find((n) => String(n.id) === String(webUi.selectedNoteId)) || null;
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
        : '<div class="web-list-meta" style="padding:12px;">没有匹配的笔记</div>';

    const draft = readDraft(NOTE_DRAFT_KEY);
    const useDraft = draft && String(draft.id || '') === String(webUi.creatingNote ? 'new' : (activeNote?.id || ''));
    const titleVal = useDraft ? draft.title : (webUi.creatingNote ? '' : (activeNote?.title || ''));
    const contentVal = useDraft ? draft.content : (webUi.creatingNote ? '' : (activeNote?.content || ''));
    const previewHtml = markdownToHtml(contentVal || '*暂无正文*');

    return `
        <div class="web-title-row">
            <h1 class="web-page-title">笔记</h1>
            <div class="web-action-btns">
                ${syncBadgeHtml()}
                <button type="button" id="web-note-new" class="web-btn-obsidian web-press">新建笔记</button>
            </div>
        </div>

        <div class="web-notes-workbench">
            <div class="web-card-surface web-notes-list-pane">
                <input id="web-note-filter" class="web-input-sm" style="margin-bottom:8px;" type="search" value="${escapeHtml(webUi.noteQuery)}" placeholder="筛选笔记…" aria-label="筛选笔记">
                ${listHtml}
            </div>

            <div class="web-card-surface web-notes-editor-pane">
                <div class="web-editor-toolbar">
                    <div class="web-seg-group" role="tablist" aria-label="编辑与预览切换">
                        <button type="button" class="web-seg-btn ${!webUi.notePreview ? 'active' : ''}" data-note-mode="edit">编辑</button>
                        <button type="button" class="web-seg-btn ${webUi.notePreview ? 'active' : ''}" data-note-mode="preview">预览</button>
                    </div>
                    <div class="web-action-btns">
                        <span id="web-note-dirty-pill" class="web-list-meta ${webUi.noteDirty || useDraft ? '' : 'hidden'}">未保存草稿</span>
                        <input id="web-note-file" type="file" accept="image/*" hidden>
                        <button type="button" id="web-note-upload" class="web-btn-outline web-press">插图</button>
                        ${activeNote && !webUi.creatingNote
                            ? `<button type="button" class="web-btn-inline-danger web-press" data-del-note data-id="${escapeHtml(String(activeNote.id))}">删除</button>`
                            : ''}
                        <button type="button" id="web-note-save" class="web-btn-obsidian web-press">保存</button>
                    </div>
                </div>

                <input id="web-note-title" class="web-note-title-input" type="text" value="${escapeHtml(titleVal)}" placeholder="输入笔记标题…" aria-label="笔记标题">

                ${webUi.notePreview
                    ? `<div id="web-note-preview-box" class="web-markdown-preview">${previewHtml}</div>`
                    : `<textarea id="web-note-content" class="web-note-textarea" placeholder="支持 Markdown、粘贴图片、[[双向链接]] 与 Ctrl/Cmd+S 保存…" aria-label="笔记正文">${escapeHtml(contentVal)}</textarea>`
                }
            </div>
        </div>
    `;
}

export function bindNotesHandlers(onRender) {
    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
    });

    const filterEl = document.getElementById('web-note-filter');
    filterEl?.addEventListener('input', () => {
        const pos = filterEl.selectionStart;
        webUi.noteQuery = filterEl.value;
        onRender('notes');
        const next = document.getElementById('web-note-filter');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });

    const markDirty = () => {
        webUi.noteDirty = true;
        document.getElementById('web-note-dirty-pill')?.classList.remove('hidden');
        const id = webUi.creatingNote ? 'new' : (webUi.selectedNoteId || '');
        const title = document.getElementById('web-note-title')?.value || '';
        const content = document.getElementById('web-note-content')?.value || '';
        saveDraft(NOTE_DRAFT_KEY, { id, title, content });
    };

    document.getElementById('web-note-title')?.addEventListener('input', markDirty);
    document.getElementById('web-note-content')?.addEventListener('input', markDirty);

    bindImagePasteAndPick({
        textareaId: 'web-note-content',
        fileInputId: 'web-note-file',
        btnId: 'web-note-upload',
        onInserted: markDirty,
    });

    bindWikilinkClicks(document.getElementById('web-note-preview-box'), onRender);

    const notifyDraftSavedIfDirty = () => {
        if (webUi.noteDirty) showToast('草稿已自动暂存本地', 'info');
    };

    document.getElementById('web-note-new')?.addEventListener('click', () => {
        notifyDraftSavedIfDirty();
        webUi.noteDirty = false;
        webUi.creatingNote = true;
        webUi.notePreview = false;
        onRender('notes');
        setTimeout(() => document.getElementById('web-note-title')?.focus(), 20);
    });

    document.querySelectorAll('[data-select-note]').forEach((btn) => {
        btn.addEventListener('click', () => {
            notifyDraftSavedIfDirty();
            webUi.noteDirty = false;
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
    const doSave = async () => {
        const title = document.getElementById('web-note-title')?.value.trim() || '';
        const contentEl = document.getElementById('web-note-content');
        const existing = !webUi.creatingNote
            ? (state.notesDatabase || []).find((n) => String(n.id) === String(webUi.selectedNoteId))
            : null;
        const draft = readDraft(NOTE_DRAFT_KEY);
        const content = contentEl ? contentEl.value : (draft?.content ?? existing?.content ?? '');
        if (!title && !content.trim()) return;

        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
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
        webUi.noteDirty = false;
        clearDraft(NOTE_DRAFT_KEY);
        webUi.creatingNote = false;
        webUi.selectedNoteId = String(nextNote.id);
        saveNotesDatabase();
        showToast('笔记已保存', 'success');
        try {
            await apiSyncNote(nextNote, isEdit ? 'PUT' : 'POST');
        } catch {
            showToast('云端同步失败，已暂存本地', 'warn');
        }
        onRender('notes');
    };

    saveBtn?.addEventListener('click', doSave);
    document.getElementById('web-note-content')?.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            doSave();
        }
    });

    bindTwoStepDelete('[data-del-note]', async (id) => {
        if (!id) return;
        addDeletedId(id, 'notes');
        state.notesDatabase = (state.notesDatabase || []).filter((n) => String(n.id) !== String(id));
        webUi.selectedNoteId = null;
        webUi.noteDirty = false;
        clearDraft(NOTE_DRAFT_KEY);
        saveNotesDatabase();
        onRender('notes');
        showToast('已删除笔记', 'info');
        apiSyncNote({ id }, 'DELETE').catch(() => {});
    });
}

/* ==================== 收藏 Bookmarks & Prompts ==================== */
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
                    <button type="button" class="web-btn-inline-danger web-press" data-del-bm data-id="${escapeHtml(String(b.id))}">删除</button>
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

/* ==================== 周记 Weeklies ==================== */
const WEEKLY_DRAFT_KEY = 'chillin_web_weekly_draft';

export function renderWeekliesView() {
    const allWeeklies = [...(state.database || [])].sort((a, b) => Number(b.id) - Number(a.id));
    const q = webUi.weeklyQuery.trim().toLowerCase();
    const weeklies = q
        ? allWeeklies.filter((w) => (w.title || '').toLowerCase().includes(q) || (w.content || w.summary || '').toLowerCase().includes(q))
        : allWeeklies;

    let active = allWeeklies.find((w) => String(w.id) === String(webUi.selectedWeeklyId)) || null;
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
        : '<div class="web-list-meta" style="padding:12px;">没有匹配的周记</div>';

    const draft = readDraft(WEEKLY_DRAFT_KEY);
    const useDraft = draft && String(draft.id || '') === String(webUi.creatingWeekly ? 'new' : (active?.id || ''));
    const titleVal = useDraft ? draft.title : (webUi.creatingWeekly ? '' : (active?.title || ''));
    const contentVal = useDraft ? draft.content : (webUi.creatingWeekly ? '' : (active?.content || active?.summary || ''));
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
            <div class="web-card-surface web-notes-list-pane">
                <input id="web-weekly-filter" class="web-input-sm" style="margin-bottom:8px;" type="search" value="${escapeHtml(webUi.weeklyQuery)}" placeholder="筛选周记…" aria-label="筛选周记">
                ${listHtml}
            </div>
            <div class="web-card-surface web-notes-editor-pane">
                <div class="web-editor-toolbar">
                    <div class="web-seg-group" role="tablist" aria-label="周记编辑与预览切换">
                        <button type="button" class="web-seg-btn ${!webUi.weeklyPreview ? 'active' : ''}" data-weekly-mode="edit">编辑</button>
                        <button type="button" class="web-seg-btn ${webUi.weeklyPreview ? 'active' : ''}" data-weekly-mode="preview">预览</button>
                    </div>
                    <div class="web-action-btns">
                        <span id="web-weekly-dirty-pill" class="web-list-meta ${webUi.weeklyDirty || useDraft ? '' : 'hidden'}">未保存草稿</span>
                        <input id="web-weekly-file" type="file" accept="image/*" hidden>
                        <button type="button" id="web-weekly-upload" class="web-btn-outline web-press">插图</button>
                        ${active && !webUi.creatingWeekly
                            ? `<button type="button" class="web-btn-inline-danger web-press" data-del-weekly data-id="${escapeHtml(String(active.id))}">删除</button>`
                            : ''}
                        <button type="button" id="web-weekly-save" class="web-btn-obsidian web-press">保存</button>
                    </div>
                </div>
                <input id="web-weekly-title" class="web-note-title-input" type="text" value="${escapeHtml(titleVal)}" placeholder="输入周记标题…" aria-label="周记标题">
                ${webUi.weeklyPreview
                    ? `<div id="web-weekly-preview-box" class="web-markdown-preview">${previewHtml}</div>`
                    : `<textarea id="web-weekly-content" class="web-note-textarea" placeholder="记录本周思考与复盘（支持 Markdown、粘贴图片、Ctrl/Cmd+S 保存）…" aria-label="周记正文">${escapeHtml(contentVal)}</textarea>`
                }
            </div>
        </div>
    `;
}

export function bindWeekliesHandlers(onRender) {
    document.getElementById('web-sync-badge')?.addEventListener('click', () => {
        syncFromApi(true).catch(() => {});
    });

    const filterEl = document.getElementById('web-weekly-filter');
    filterEl?.addEventListener('input', () => {
        const pos = filterEl.selectionStart;
        webUi.weeklyQuery = filterEl.value;
        onRender('weeklies');
        const next = document.getElementById('web-weekly-filter');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });

    const markDirty = () => {
        webUi.weeklyDirty = true;
        document.getElementById('web-weekly-dirty-pill')?.classList.remove('hidden');
        const id = webUi.creatingWeekly ? 'new' : (webUi.selectedWeeklyId || '');
        const title = document.getElementById('web-weekly-title')?.value || '';
        const content = document.getElementById('web-weekly-content')?.value || '';
        saveDraft(WEEKLY_DRAFT_KEY, { id, title, content });
    };

    document.getElementById('web-weekly-title')?.addEventListener('input', markDirty);
    document.getElementById('web-weekly-content')?.addEventListener('input', markDirty);

    bindImagePasteAndPick({
        textareaId: 'web-weekly-content',
        fileInputId: 'web-weekly-file',
        btnId: 'web-weekly-upload',
        onInserted: markDirty,
    });

    bindWikilinkClicks(document.getElementById('web-weekly-preview-box'), onRender);

    const notifyDraftSavedIfDirty = () => {
        if (webUi.weeklyDirty) showToast('周记草稿已自动暂存本地', 'info');
    };

    document.getElementById('web-weekly-new')?.addEventListener('click', () => {
        notifyDraftSavedIfDirty();
        webUi.weeklyDirty = false;
        webUi.creatingWeekly = true;
        webUi.weeklyPreview = false;
        onRender('weeklies');
        setTimeout(() => document.getElementById('web-weekly-title')?.focus(), 20);
    });
    document.querySelectorAll('[data-select-weekly]').forEach((btn) => {
        btn.addEventListener('click', () => {
            notifyDraftSavedIfDirty();
            webUi.weeklyDirty = false;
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
    const doSave = async () => {
        const title = document.getElementById('web-weekly-title')?.value.trim() || '';
        const contentEl = document.getElementById('web-weekly-content');
        const existing = !webUi.creatingWeekly
            ? (state.database || []).find((w) => String(w.id) === String(webUi.selectedWeeklyId))
            : null;
        const draft = readDraft(WEEKLY_DRAFT_KEY);
        const content = contentEl ? contentEl.value : (draft?.content ?? existing?.content ?? '');
        if (!title && !content.trim()) return;

        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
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
        webUi.weeklyDirty = false;
        clearDraft(WEEKLY_DRAFT_KEY);
        webUi.creatingWeekly = false;
        webUi.selectedWeeklyId = String(nextWeekly.id);
        saveDatabase();
        showToast('周记已保存', 'success');
        try {
            await apiSyncWeekly(nextWeekly, isEdit ? 'PUT' : 'POST');
        } catch {
            showToast('云端同步失败，已暂存本地', 'warn');
        }
        onRender('weeklies');
    };

    saveBtn?.addEventListener('click', doSave);
    document.getElementById('web-weekly-content')?.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            doSave();
        }
    });

    bindTwoStepDelete('[data-del-weekly]', async (id) => {
        if (!id) return;
        addDeletedId(id, 'weeklies');
        state.database = (state.database || []).filter((w) => String(w.id) !== String(id));
        webUi.selectedWeeklyId = null;
        webUi.weeklyDirty = false;
        clearDraft(WEEKLY_DRAFT_KEY);
        saveDatabase();
        onRender('weeklies');
        showToast('已删除周记', 'info');
        apiSyncWeekly({ id }, 'DELETE').catch(() => {});
    });
}
