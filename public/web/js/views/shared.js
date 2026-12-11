/**
 * Shared helpers for /web/ Digital Garden views (Feeds, Notes, Bookmarks, Weeklies).
 */
import { state } from '../../../js/state.js';
import { escapeHtml, showToast } from '../../../js/utils.js';
import {
    apiSyncNote,
    saveNotesDatabase,
    stampLocalUpdate,
} from '../../../js/api.js';
import { webUi } from '../ui.js';

export const NOTE_DRAFT_KEY = 'chillin_web_note_draft';
export const WEEKLY_DRAFT_KEY = 'chillin_web_weekly_draft';

export function syncBadgeHtml() {
    const tone = webUi.syncTone === 'error' ? 'error' : (webUi.syncTone === 'warn' ? 'warn' : 'ok');
    return `
        <button type="button" id="web-sync-badge" class="web-live-badge web-press">
            <span class="web-live-dot" data-tone="${escapeHtml(tone)}"></span>
            <span>${escapeHtml(webUi.syncMessage || '已同步')}</span>
        </button>
    `;
}

export function safeHref(url) {
    const s = String(url || '').trim();
    return /^https?:\/\//i.test(s) ? s : '';
}

export function bindTwoStepDelete(selector, onConfirm) {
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
        const { uploadSingleImage } = await import('../../../js/upload.js');
        await uploadSingleImage(file, { targetInput: targetEl, mode: 'markdown', btn: triggerBtn || null });
        if (typeof onAfterInsert === 'function') onAfterInsert();
    } catch (err) {
        showToast(err?.message || '图片上传失败', 'error');
    }
}

export function bindImagePasteAndPick({ textareaId, fileInputId, btnId, onInserted }) {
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

export function bindWikilinkClicks(container, onRender) {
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

export async function persistAndSyncNote(note, isEdit) {
    stampLocalUpdate(note);
    state.notesDatabase = state.notesDatabase || [];
    if (isEdit) {
        const idx = state.notesDatabase.findIndex((n) => String(n.id) === String(note.id));
        if (idx !== -1) state.notesDatabase[idx] = note;
        else state.notesDatabase.push(note);
    } else {
        state.notesDatabase.push(note);
    }
    saveNotesDatabase();

    const syncRes = await apiSyncNote(note, isEdit ? 'PUT' : 'POST');
    const hasConflict = Boolean(syncRes?.conflicts?.some((c) => String(c.id) === String(note.id)));
    const cloudSynced = Boolean(
        syncRes
        && !hasConflict
        && Array.isArray(syncRes.updated)
        && syncRes.updated.some((u) => String(u.id) === String(note.id))
    );
    if (cloudSynced) {
        showToast(isEdit ? '笔记已保存并同步' : '已保存并同步云端', 'success');
    } else if (hasConflict) {
        showToast('已保存本地，存在云端冲突待处理', 'warn');
    } else {
        showToast('已保存本地，云端同步失败（将自动重试）', 'warn');
    }
    return cloudSynced;
}

export function readDraft(key) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch { return null; }
}

export function saveDraft(key, payload) {
    try { localStorage.setItem(key, JSON.stringify(payload)); } catch { /* audit-ignore: intentional-fallback 隐私模式或空间不足时不阻断编辑 */ }
}

export function clearDraft(key) {
    try { localStorage.removeItem(key); } catch { /* audit-ignore: intentional-fallback 隐私模式清理失败可忽略 */ }
}
