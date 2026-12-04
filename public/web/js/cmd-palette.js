/**
 * P0 Command Palette (⌘K / Ctrl+K): real search across notes, feeds, bookmarks, weeklies + quick actions.
 */
import { state } from '../../js/state.js';
import { setHtml } from '../../js/trusted-types.js';
import { escapeHtml, getAppThemeMode, setAppThemeMode } from '../../js/utils.js';
import { downloadBackupZip, syncFromApi } from '../../js/api.js';
import { webUi } from './ui.js';

const STATIC_COMMANDS = [
    { id: 'view:ops', label: '前往 · 运维工作台', kbd: '1' },
    { id: 'view:agent', label: '前往 · Agent 协同', kbd: '2' },
    { id: 'view:weeklies', label: '前往 · 周记', kbd: '3' },
    { id: 'view:notes', label: '前往 · 笔记', kbd: '4' },
    { id: 'view:feeds', label: '前往 · 随手记', kbd: '5' },
    { id: 'view:bookmarks', label: '前往 · 收藏', kbd: '6' },
    { id: 'sync', label: '立即同步云端与运维数据', kbd: 'S' },
    { id: 'backup', label: '导出全量备份 (ZIP)', kbd: 'B' },
    { id: 'theme', label: '切换浅色 / 深色外观', kbd: 'T' },
];

function searchGardenItems(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const qTag = q.replace(/^#+/, '');
    const hits = [];

    for (const n of state.notesDatabase || []) {
        const title = n.title || '无标题笔记';
        const content = n.content || '';
        if (title.toLowerCase().includes(q) || content.toLowerCase().includes(q)) {
            hits.push({ id: `note:${n.id}`, label: `笔记 · ${title}`, kbd: '笔记' });
            if (hits.length >= 6) break;
        }
    }
    for (const f of state.feedsDatabase || []) {
        const text = f.content || '';
        const hitText = text.toLowerCase().includes(q) || (qTag && text.toLowerCase().includes(qTag));
        const hitTag = Array.isArray(f.tags) && qTag && f.tags.some((t) => String(t || '').replace(/^#+/, '').toLowerCase().includes(qTag));
        if (hitText || hitTag) {
            hits.push({ id: `feed:${f.id}`, label: `随手记 · ${text.slice(0, 42)}`, kbd: '随手记' });
            if (hits.length >= 10) break;
        }
    }
    for (const b of state.bookmarksDatabase || []) {
        const title = b.title || b.url || '';
        if (title.toLowerCase().includes(q) || (b.url || '').toLowerCase().includes(q) || (b.desc || '').toLowerCase().includes(q)) {
            hits.push({ id: `bookmark:${b.id}`, label: `收藏 · ${title.slice(0, 42)}`, kbd: '收藏' });
            if (hits.length >= 14) break;
        }
    }
    for (const p of state.promptsDatabase || []) {
        const title = p.title || '未命名提示词';
        const content = p.content || '';
        if (title.toLowerCase().includes(q) || content.toLowerCase().includes(q) || (p.scene || '').toLowerCase().includes(q)) {
            hits.push({ id: `prompt:${p.id}`, label: `提示词 · ${title.slice(0, 42)}`, kbd: '提示词' });
            if (hits.length >= 17) break;
        }
    }
    for (const w of state.database || []) {
        const title = w.title || '未命名周记';
        const content = w.content || w.summary || '';
        if (title.toLowerCase().includes(q) || content.toLowerCase().includes(q)) {
            hits.push({ id: `weekly:${w.id}`, label: `周记 · ${title}`, kbd: '周记' });
            if (hits.length >= 20) break;
        }
    }
    return hits;
}

export function bindCommandPalette({ onRefreshOps, onRender }) {
    const backdrop = document.getElementById('web-cmd-backdrop');
    const input = document.getElementById('web-cmd-input');
    const listEl = backdrop?.querySelector('.web-cmd-list');
    if (!backdrop || !input || !listEl) return;

    const execute = (cmd) => {
        if (cmd.startsWith('view:')) {
            window.location.hash = `#/${cmd.slice(5)}`;
        } else if (cmd.startsWith('note:')) {
            webUi.selectedNoteId = cmd.slice(5);
            window.location.hash = '#/notes';
            if (webUi.currentView === 'notes') onRender('notes');
        } else if (cmd.startsWith('weekly:')) {
            webUi.selectedWeeklyId = cmd.slice(7);
            window.location.hash = '#/weeklies';
            if (webUi.currentView === 'weeklies') onRender('weeklies');
        } else if (cmd.startsWith('feed:')) {
            if (input.value.trim()) webUi.feedQuery = input.value.trim();
            window.location.hash = '#/feeds';
            if (webUi.currentView === 'feeds') onRender('feeds');
        } else if (cmd.startsWith('bookmark:')) {
            webUi.bookmarkTab = 'links';
            window.location.hash = '#/bookmarks';
            if (webUi.currentView === 'bookmarks') onRender('bookmarks');
        } else if (cmd.startsWith('prompt:')) {
            webUi.bookmarkTab = 'prompts';
            if (input.value.trim()) webUi.promptQuery = input.value.trim();
            window.location.hash = '#/bookmarks';
            if (webUi.currentView === 'bookmarks') onRender('bookmarks');
        } else if (cmd === 'sync') {
            syncFromApi(true).catch(() => {});
            onRefreshOps?.();
        } else if (cmd === 'backup') {
            downloadBackupZip().catch(() => {});
        } else if (cmd === 'theme') {
            const next = getAppThemeMode() === 'dark' ? 'light' : 'dark';
            setAppThemeMode(next);
        }
        close();
    };

    const renderResults = () => {
        const q = input.value.trim().toLowerCase();
        const cmdHits = STATIC_COMMANDS.filter((c) => !q || c.label.toLowerCase().includes(q));
        const dataHits = searchGardenItems(q);
        const all = [...dataHits, ...cmdHits];

        setHtml(listEl, all.length
            ? all.map((item) => `
                <button type="button" class="web-cmd-item" data-cmd="${escapeHtml(item.id)}">
                    <span>${escapeHtml(item.label)}</span>
                    <span class="web-kbd">${escapeHtml(item.kbd)}</span>
                </button>
            `).join('')
            : '<div class="web-cmd-empty">未找到匹配内容</div>'
        );

        listEl.querySelectorAll('[data-cmd]').forEach((btn) => {
            btn.addEventListener('click', () => execute(btn.getAttribute('data-cmd') || ''));
        });
    };

    const open = () => {
        renderResults();
        backdrop.classList.add('open');
        backdrop.setAttribute('aria-hidden', 'false');
        setTimeout(() => input.focus(), 40);
    };

    const close = () => {
        backdrop.classList.remove('open');
        backdrop.setAttribute('aria-hidden', 'true');
        input.value = '';
    };

    input.addEventListener('input', renderResults);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            const first = listEl.querySelector('[data-cmd]');
            if (first) {
                e.preventDefault();
                execute(first.getAttribute('data-cmd') || '');
            }
        }
    });

    document.getElementById('web-dock-cmd')?.addEventListener('click', open);
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) close();
    });

    window.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            if (backdrop.classList.contains('open')) close();
            else open();
        } else if (e.key === 'Escape' && backdrop.classList.contains('open')) {
            close();
        }
    });
}
