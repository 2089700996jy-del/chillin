/**
 * Notes workbench view for /web/: list, Markdown editor/preview, drafts, [[wikilinks]] and local graph.
 */
import { state } from '../../../js/state.js';
import { escapeHtml, getChineseDate, markdownToHtml, showToast } from '../../../js/utils.js';
import {
    addDeletedId,
    apiSyncNote,
    saveNotesDatabase,
    syncFromApi,
} from '../../../js/api.js';
import {
    extractWikilinks,
    findBacklinks,
    renderLocalGraph,
    setupWikilinkAutocomplete,
} from '../../../js/wikilinks.js';
import { webUi } from '../ui.js';
import {
    NOTE_DRAFT_KEY,
    bindImagePasteAndPick,
    bindTwoStepDelete,
    bindWikilinkClicks,
    clearDraft,
    persistAndSyncNote,
    readDraft,
    saveDraft,
    syncBadgeHtml,
} from './shared.js';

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
    const outgoing = extractWikilinks(contentVal || '');
    const backlinks = titleVal ? findBacklinks(titleVal, webUi.creatingNote ? null : activeNote?.id, 'note') : [];

    const outgoingHtml = outgoing.length
        ? `<div class="web-links-strip"><span class="web-list-meta">出链:</span>${outgoing.map((t) => `<button type="button" class="wikilink-pill" data-wikilink="${escapeHtml(t)}">[[${escapeHtml(t)}]]</button>`).join('')}</div>`
        : '';

    const backlinksHtml = backlinks.length
        ? `
            <div class="web-backlinks-list">
                <div class="web-list-meta" style="margin-bottom:4px;">反向引用 (${backlinks.length})</div>
                ${backlinks.map((bl) => {
                    const label = bl.type === 'weekly' ? '周记' : (bl.type === 'feed' ? '随手记' : '笔记');
                    return `
                        <button type="button" class="web-backlink-item web-press" data-jump-source="${escapeHtml(bl.type)}" data-source-id="${escapeHtml(String(bl.id))}" data-source-title="${escapeHtml(bl.title || '')}">
                            <div class="web-recent-main">
                                <span class="web-kbd">${escapeHtml(label)}</span>
                                <strong>${escapeHtml(bl.title || '无标题')}</strong>
                            </div>
                            <span class="web-list-meta">${escapeHtml(bl.snippet || bl.date || '')}</span>
                        </button>
                    `;
                }).join('')}
            </div>
        `
        : '';

    const linksPanelHtml = (outgoing.length || backlinks.length)
        ? `
            <div class="web-note-links-panel">
                ${outgoingHtml}
                ${backlinksHtml}
                <canvas id="web-note-graph" class="web-note-graph" width="520" height="185" aria-label="笔记局部关系图"></canvas>
            </div>
        `
        : '';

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
                    : `<textarea id="web-note-content" class="web-note-textarea" placeholder="支持 Markdown、粘贴图片、输入 [[ 插入双链与 Ctrl/Cmd+S 保存…" aria-label="笔记正文">${escapeHtml(contentVal)}</textarea>`
                }

                <div class="web-editor-foot">
                    <span id="web-note-word-count" class="web-list-meta">${escapeHtml(String(contentVal.length))} 字 · 出链 ${escapeHtml(String(outgoing.length))} · 反链 ${escapeHtml(String(backlinks.length))}</span>
                    <span class="web-list-meta">输入 <code>[[</code> 关联其他笔记</span>
                </div>
                ${linksPanelHtml}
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
        const wcEl = document.getElementById('web-note-word-count');
        if (wcEl) wcEl.textContent = `${content.length} 字 · 编辑中`;
        saveDraft(NOTE_DRAFT_KEY, { id, title, content });
    };

    const noteContentEl = document.getElementById('web-note-content');
    document.getElementById('web-note-title')?.addEventListener('input', markDirty);
    noteContentEl?.addEventListener('input', markDirty);
    setupWikilinkAutocomplete(noteContentEl);

    bindImagePasteAndPick({
        textareaId: 'web-note-content',
        fileInputId: 'web-note-file',
        btnId: 'web-note-upload',
        onInserted: markDirty,
    });

    bindWikilinkClicks(document.getElementById('web-note-preview-box'), onRender);
    bindWikilinkClicks(document.querySelector('.web-note-links-panel'), onRender);

    document.querySelectorAll('[data-jump-source]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const type = btn.getAttribute('data-jump-source');
            const id = btn.getAttribute('data-source-id');
            if (type === 'note' && id) {
                webUi.creatingNote = false;
                webUi.selectedNoteId = id;
                onRender('notes');
            } else if (type === 'weekly' && id) {
                webUi.creatingWeekly = false;
                webUi.selectedWeeklyId = id;
                window.location.hash = '#/weeklies';
            } else if (type === 'feed') {
                const title = document.getElementById('web-note-title')?.value.trim() || '';
                if (title) webUi.feedQuery = `[[${title}]]`;
                window.location.hash = '#/feeds';
            }
        });
    });

    const graphCanvas = document.getElementById('web-note-graph');
    if (graphCanvas) {
        const titleVal = document.getElementById('web-note-title')?.value.trim() || '';
        const contentVal = noteContentEl?.value ?? (document.getElementById('web-note-preview-box')?.textContent || '');
        const outgoing = extractWikilinks(contentVal || '');
        const backlinks = titleVal ? findBacklinks(titleVal, webUi.creatingNote ? null : webUi.selectedNoteId, 'note') : [];
        if (titleVal || outgoing.length || backlinks.length) {
            renderLocalGraph(graphCanvas, titleVal || '当前笔记', 'note', backlinks, outgoing);
        }
    }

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
        if (existing?.source_url) nextNote.source_url = existing.source_url;
        webUi.noteDirty = false;
        clearDraft(NOTE_DRAFT_KEY);
        webUi.creatingNote = false;
        webUi.selectedNoteId = String(nextNote.id);
        await persistAndSyncNote(nextNote, isEdit);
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
