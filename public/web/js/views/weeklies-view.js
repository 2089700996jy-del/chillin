/**
 * Weeklies view for /web/: list, Markdown editor/preview, local drafts, and image upload.
 */
import { state } from '../../../js/state.js';
import { escapeHtml, getChineseDate, markdownToHtml, showToast } from '../../../js/utils.js';
import {
    addDeletedId,
    apiSyncWeekly,
    saveDatabase,
    stampLocalUpdate,
    syncFromApi,
} from '../../../js/api.js';
import { webUi } from '../ui.js';
import {
    WEEKLY_DRAFT_KEY,
    bindImagePasteAndPick,
    bindTwoStepDelete,
    bindWikilinkClicks,
    clearDraft,
    readDraft,
    saveDraft,
    syncBadgeHtml,
} from './shared.js';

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
