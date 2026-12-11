/**
 * Garden Sync & Stats
 * Single-RTT aggregated pull, delta batch push and the activity heatmap.
 */
import { jsonResponse, isValidRecordId, readTextCapped, readJsonCapped } from '../core/security.js';
import { extractTagsFromContent, formatWeekly, formatNote, formatBookmark, formatPrompt, formatFeed, fetchSoftDeletedIdSet, fetchOwnedRows, fetchUpdatedAtMap } from './garden-shared.js';
import {
    handleBackupEmail,
    isBackupRecipientAllowed,
    sanitizeBackupFilename,
    escapeHtml,
    MAX_BACKUP_BODY_BYTES,
    BACKUP_EMAIL_MAX_PER_HOUR,
    MAX_BACKUP_FILENAME_LENGTH
} from './garden-backup-mail.js';

export {
    handleBackupEmail,
    isBackupRecipientAllowed,
    sanitizeBackupFilename,
    escapeHtml,
    MAX_BACKUP_BODY_BYTES,
    BACKUP_EMAIL_MAX_PER_HOUR,
    MAX_BACKUP_FILENAME_LENGTH
};

export const D1_BATCH_MAX_SIZE = 100;

/**
 * 将 D1 批处理 SQL 语句切片执行，确保单批不超过 100 条硬性上限
 */
export async function executeStatementsInChunks(db, statements, chunkSize = D1_BATCH_MAX_SIZE) {
    if (!statements || statements.length === 0) return [];
    const results = [];
    for (let i = 0; i < statements.length; i += chunkSize) {
        const chunk = statements.slice(i, i + chunkSize);
        const chunkRes = await db.batch(chunk);
        if (Array.isArray(chunkRes)) results.push(...chunkRes);
    }
    return results;
}

const SYNC_PULL_PAGE_MAX = 200;
const SYNC_PULL_RESOURCES = [
    { key: 'weeklies', table: 'weeklies', cursor: 'cursor_weeklies', format: formatWeekly },
    { key: 'notes', table: 'notes', cursor: 'cursor_notes', format: formatNote },
    { key: 'bookmarks', table: 'bookmarks', cursor: 'cursor_bookmarks', format: formatBookmark },
    { key: 'prompts', table: 'prompts', cursor: 'cursor_prompts', format: formatPrompt },
    { key: 'feeds', table: 'quick_feeds', cursor: 'cursor_feeds', format: formatFeed },
];

function parsePullPageSize(url) {
    const raw = url.searchParams.get('page_size');
    if (raw == null || raw === '') return 0;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? Math.min(n, SYNC_PULL_PAGE_MAX) : 0;
}

function encodePullCursor(payload) {
    return btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodePullCursor(raw) {
    if (raw === 'done') return { done: true };
    if (typeof raw !== 'string' || raw.length > 512) return null;
    try {
        const b64 = String(raw).replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        const value = JSON.parse(atob(padded));
        return value && typeof value === 'object' ? value : null;
    } catch (_) {
        return null;
    }
}

async function pullResourcePage(db, userId, spec, since, cursorRaw, pageSize) {
    const cursor = cursorRaw ? decodePullCursor(cursorRaw) : null;
    if (cursorRaw && !cursor) throw new Error('invalid cursor');
    if (cursor && cursor.done) return { rows: [], next: null };

    if (!pageSize) {
        const sql = since
            ? 'SELECT * FROM ' + spec.table + ' WHERE user_id = ?1 AND updated_at > ?2 ORDER BY id DESC'
            : 'SELECT * FROM ' + spec.table + ' WHERE user_id = ?1 AND is_deleted = 0 ORDER BY id DESC';
        const stmt = since ? db.prepare(sql).bind(userId, since) : db.prepare(sql).bind(userId);
        return { rows: (await stmt.all()).results || [], next: null };
    }

    if (since) {
        if (cursor && cursor.m !== 'i') throw new Error('cursor mode mismatch');
        if (cursor && (!isValidRecordId(cursor.id) || typeof cursor.u !== 'string')) throw new Error('invalid cursor');
        const base = 'SELECT * FROM ' + spec.table + ' WHERE user_id = ?1 AND updated_at > ?2';
        const sql = cursor
            ? base + ' AND (updated_at > ?3 OR (updated_at = ?3 AND id > ?4)) ORDER BY updated_at ASC, id ASC LIMIT ?5'
            : base + ' ORDER BY updated_at ASC, id ASC LIMIT ?3';
        const stmt = cursor
            ? db.prepare(sql).bind(userId, since, cursor.u, cursor.id, pageSize)
            : db.prepare(sql).bind(userId, since, pageSize);
        const rows = (await stmt.all()).results || [];
        const last = rows[rows.length - 1];
        return {
            rows,
            next: rows.length === pageSize && last
                ? encodePullCursor({ m: 'i', u: last.updated_at, id: last.id })
                : null,
        };
    }

    if (cursor && cursor.m !== 'f') throw new Error('cursor mode mismatch');
    if (cursor && !isValidRecordId(cursor.id)) throw new Error('invalid cursor');
    const base = 'SELECT * FROM ' + spec.table + ' WHERE user_id = ?1 AND is_deleted = 0';
    const sql = cursor
        ? base + ' AND id < ?2 ORDER BY id DESC LIMIT ?3'
        : base + ' ORDER BY id DESC LIMIT ?2';
    const stmt = cursor ? db.prepare(sql).bind(userId, cursor.id, pageSize) : db.prepare(sql).bind(userId, pageSize);
    const rows = (await stmt.all()).results || [];
    const last = rows[rows.length - 1];
    return {
        rows,
        next: rows.length === pageSize && last
            ? encodePullCursor({ m: 'f', id: last.id })
            : null,
    };
}

export async function handleSyncPull(url, db, userId) {
    const pageSize = parsePullPageSize(url);
    const since = url.searchParams.get('since');
    const body = {};
    const next = {};
    let invalidCursor = false;

    await Promise.all(SYNC_PULL_RESOURCES.map(async (spec) => {
        const resourceSince = url.searchParams.get('since_' + spec.key) || since;
        try {
            const page = await pullResourcePage(
                db,
                userId,
                spec,
                resourceSince,
                url.searchParams.get(spec.cursor),
                pageSize
            );
            body[spec.key] = page.rows.map(spec.format);
            if (pageSize) next[spec.key] = page.next;
        } catch (_) {
            invalidCursor = true;
        }
    }));

    if (invalidCursor) return jsonResponse({ error: '同步游标无效' }, 400);
    if (pageSize) body.next = next;
    return jsonResponse(body, 200);
}

// ── Batch Sync (Push) ──

// 批量推送的防护上限：正常一份周记/笔记的增量远小于这些值
const MAX_SYNC_BODY_BYTES = 4 * 1024 * 1024;   // 单次请求体 4MB
const MAX_SYNC_RECORDS = 200;                  // 每种资源单次最多 200 条
const MAX_SYNC_RECORD_CHARS = 500 * 1024;      // 单条记录序列化后 500KB

function safeJsonEqual(a, b) {
    if (a === b) return true;
    const isBlank = (val) => val == null || val === '' || val === '[]' || (Array.isArray(val) && val.length === 0);
    if (isBlank(a) && isBlank(b)) return true;
    try {
        const objA = typeof a === 'string' ? JSON.parse(a) : a;
        const objB = typeof b === 'string' ? JSON.parse(b) : b;
        if (isBlank(objA) && isBlank(objB)) return true;
        return JSON.stringify(objA) === JSON.stringify(objB);
    } catch (_) {
        return String(a || '').trim() === String(b || '').trim();
    }
}

export function isRecordContentIdentical(resource, item, dbRow) {
    if (!item || !dbRow) return false;
    if (resource === 'weeklies') {
        return (item.category || '🌸') === (dbRow.category || '🌸') &&
            (item.title || '') === (dbRow.title || '') &&
            (item.summary || '') === (dbRow.summary || '') &&
            (item.date || '') === (dbRow.date || '') &&
            (item.cover || item.cover_image || '') === (dbRow.cover || '') &&
            (item.content || '') === (dbRow.content || '') &&
            safeJsonEqual(item.weeklyData || item.weekly_data, dbRow.weekly_data) &&
            safeJsonEqual(item.annotations, dbRow.annotations);
    }
    if (resource === 'notes') {
        return (item.title || '').trim() === (dbRow.title || '').trim() &&
            (item.content || '').trim() === (dbRow.content || '').trim() &&
            (item.date || '') === (dbRow.date || '') &&
            safeJsonEqual(item.annotations, dbRow.annotations);
    }
    if (resource === 'bookmarks') {
        const itemDesc = item.desc || item.description || '';
        const rowDesc = dbRow.description || dbRow.desc || '';
        return (item.type || '🌐 网站') === (dbRow.type || '🌐 网站') &&
            (item.title || '') === (dbRow.title || '') &&
            (item.url || '') === (dbRow.url || '') &&
            itemDesc === rowDesc &&
            (item.image || item.img || '') === (dbRow.image || '');
    }
    if (resource === 'feeds') {
        return (item.content || '').trim() === (dbRow.content || '').trim() &&
            (item.type || '') === (dbRow.type || '') &&
            (item.media_url || item.mediaUrl || '') === (dbRow.media_url || '') &&
            (item.summary || '') === (dbRow.summary || '') &&
            safeJsonEqual(item.tags, dbRow.tags);
    }
    if (resource === 'prompts') {
        return (item.title || '').trim() === (dbRow.title || '').trim() &&
            (item.content || '').trim() === (dbRow.content || '').trim() &&
            (item.project || '通用').trim() === (dbRow.project || '通用').trim() &&
            (item.scene || '开发').trim() === (dbRow.scene || '开发').trim() &&
            (item.description || item.desc || '').trim() === (dbRow.description || '').trim() &&
            (item.tags || '').trim() === (dbRow.tags || '').trim() &&
            (item.is_pinned ? 1 : 0) === (dbRow.is_pinned ? 1 : 0);
    }
    return false;
}

export async function handleSyncBatch(request, db, userId) {
    // 先限长读取再解析：避免把超大 JSON 整个读进内存后再遍历
    const raw = await readTextCapped(request, MAX_SYNC_BODY_BYTES);
    if (!raw.ok) return jsonResponse({ error: '同步数据过大，请分批推送' }, 413);

    let body;
    try {
        body = JSON.parse(raw.text || '{}');
    } catch (_) {
        return jsonResponse({ error: '请求格式错误' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return jsonResponse({ error: '请求格式错误' }, 400);
    }

    const weeklies = Array.isArray(body.weeklies) ? body.weeklies : [];
    const notes = Array.isArray(body.notes) ? body.notes : [];
    const bookmarks = Array.isArray(body.bookmarks) ? body.bookmarks : [];
    const feeds = Array.isArray(body.feeds) ? body.feeds : [];
    const prompts = Array.isArray(body.prompts) ? body.prompts : [];

    // 条数与单条体积上限：防住「一次推十万条」或「一条塞 100MB 正文」
    for (const [name, items] of Object.entries({ weeklies, notes, bookmarks, feeds, prompts })) {
        if (items.length > MAX_SYNC_RECORDS) {
            return jsonResponse({ error: name + ' 单次最多 ' + MAX_SYNC_RECORDS + ' 条，请分批推送' }, 413);
        }
        for (const item of items) {
            if (!item) continue;
            const itemLen = JSON.stringify(item).length;
            if (itemLen > MAX_SYNC_RECORD_CHARS) {
                console.warn(`[sync-batch] record too large: resource=${name}, id=${item?.id}, size=${Math.round(itemLen / 1024)}KB, limit=500KB`);
                return jsonResponse({ error: name + ' 中存在单条记录体积过大（上限 500KB）' }, 413);
            }
        }
    }

    const statements = [];
    const conflicts = [];
    const conflictSeen = new Set();
    const pushedIds = { weeklies: [], notes: [], bookmarks: [], feeds: [], prompts: [] };

    // 处理离线软删除墓碑批量同步上报
    const deletedEntries = [];
    if (Array.isArray(body.deleted)) {
        for (const d of body.deleted) {
            if (d && d.resource && d.id != null) {
                deletedEntries.push({ resource: d.resource, id: d.id });
            }
        }
    } else if (body.deleted && typeof body.deleted === 'object') {
        for (const [res, ids] of Object.entries(body.deleted)) {
            if (Array.isArray(ids)) {
                for (const id of ids) {
                    if (id != null) deletedEntries.push({ resource: res, id });
                }
            }
        }
    }

    const confirmedDeleted = [];
    for (const entry of deletedEntries) {
        const table = {
            weeklies: 'weeklies',
            notes: 'notes',
            bookmarks: 'bookmarks',
            prompts: 'prompts',
            feeds: 'quick_feeds'
        }[entry.resource];
        if (table && isValidRecordId(entry.id)) {
            statements.push(
                db.prepare(`UPDATE ${table} SET is_deleted = 1, updated_at = datetime('now', '+8 hours') WHERE id = ?1 AND user_id = ?2`)
                    .bind(entry.id, userId)
            );
            confirmedDeleted.push({ resource: entry.resource, id: entry.id });
        }
    }

    // 归属校验、当前 updated_at 与墓碑校验并发执行；currentRows 用于乐观锁：
    // 客户端带上 base_updated_at，服务端发现云端已变则拒绝覆盖。
    const [ownedWeeklies, ownedNotes, ownedBookmarks, ownedFeeds, ownedPrompts] = await Promise.all([
        fetchOwnedRows(db, 'weeklies', userId, weeklies),
        fetchOwnedRows(db, 'notes', userId, notes),
        fetchOwnedRows(db, 'bookmarks', userId, bookmarks),
        fetchOwnedRows(db, 'quick_feeds', userId, feeds),
        fetchOwnedRows(db, 'prompts', userId, prompts)
    ]);
    const allowedWeeklies = ownedWeeklies.allowed;
    const allowedNotes = ownedNotes.allowed;
    const allowedBookmarks = ownedBookmarks.allowed;
    const allowedFeeds = ownedFeeds.allowed;
    const allowedPrompts = ownedPrompts.allowed;

    const checkConflict = async (resource, item, currentRows, formatter, tableName) => {
        if (!item || item.id == null || item.force_sync) return false;
        const current = currentRows.get(Number(item.id));
        if (!current || Number(current.is_deleted) === 1 || !item.base_updated_at) return false;
        if (String(current.updated_at) === String(item.base_updated_at)) return false;

        // 回读完整快照，检测是否为切片重试或网络抖动导致的幂等重推（内容指纹一致）
        let full = current;
        try {
            full = await db.prepare('SELECT * FROM ' + tableName + ' WHERE id = ?1').bind(item.id).first() || current;
        } catch (_) { /* audit-ignore: intentional-fallback 回读完整冲突快照异常使用已有的轻量行 */ }

        if (isRecordContentIdentical(resource, item, full)) {
            // 库中关键内容与客户端待推数据完全一致（上一切片写入后的幂等重推），平滑放行，避免误报假冲突
            return false;
        }

        const key = resource + ":" + item.id;
        if (!conflictSeen.has(key)) {
            conflictSeen.add(key);
            conflicts.push({ resource, id: item.id, cloud: formatter(full) });
        }
        return true;
    };
    const [deletedWeeklies, deletedNotes, deletedBookmarks, deletedFeeds, deletedPrompts] = await Promise.all([
        fetchSoftDeletedIdSet(db, 'weeklies', userId, weeklies),
        fetchSoftDeletedIdSet(db, 'notes', userId, notes),
        fetchSoftDeletedIdSet(db, 'bookmarks', userId, bookmarks),
        fetchSoftDeletedIdSet(db, 'quick_feeds', userId, feeds),
        fetchSoftDeletedIdSet(db, 'prompts', userId, prompts)
    ]);

    for (const item of weeklies) {
        if (item.id != null && !isValidRecordId(item.id)) continue;
        if (item.id != null && !allowedWeeklies.has(item.id)) {
            // Defense for mock ID 1: if user is not user 1, reassign a unique timestamp id
            if (Number(item.id) === 1) {
                item.id = Date.now() * 1000 + Math.floor(Math.random() * 1000);
                allowedWeeklies.add(item.id);
            } else {
                continue;
            }
        }
        if (item.id != null && deletedWeeklies.has(Number(item.id))) {
            const hasContent = (item.title && item.title.trim()) || (item.content && item.content.trim());
            if (Number(item.id) === 1 && hasContent) {
                item.id = Date.now() * 1000 + Math.floor(Math.random() * 1000);
                allowedWeeklies.add(item.id);
            } else if (item.force_sync && hasContent) {
                // 用户显式强制同步携带真实内容的周记：解除软删除墓碑防线并恢复落库
            } else {
                continue;
            }
        }
        if (await checkConflict('weeklies', item, ownedWeeklies.current, formatWeekly, 'weeklies')) continue;
        pushedIds.weeklies.push(item.id);
        const weeklyData = item.weekly_data || (item.weeklyData ? JSON.stringify(item.weeklyData) : null);
        const annotations = Array.isArray(item.annotations) ? JSON.stringify(item.annotations) : (typeof item.annotations === 'string' ? item.annotations : '[]');
        statements.push(
            db.prepare(
                `INSERT INTO weeklies (id, category, title, summary, date, cover, weekly_data, content, annotations, user_id, created_at, updated_at, is_deleted)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0)
                 ON CONFLICT(id) DO UPDATE SET category=excluded.category, title=excluded.title, summary=excluded.summary, date=excluded.date, cover=excluded.cover, weekly_data=excluded.weekly_data, content=excluded.content, annotations=excluded.annotations, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
            ).bind(item.id ?? null, item.category || '🌸', item.title || '', item.summary || '', item.date || '', item.cover || item.cover_image || '', weeklyData, item.content || '', annotations, userId)
        );
    }

    for (const item of notes) {
        if (item.id != null && !isValidRecordId(item.id)) continue;
        if (item.id != null && !allowedNotes.has(item.id)) continue;
        if (item.id != null && deletedNotes.has(Number(item.id))) continue;
        if (await checkConflict('notes', item, ownedNotes.current, formatNote, 'notes')) continue;
        pushedIds.notes.push(item.id);
        const annotations = Array.isArray(item.annotations) ? JSON.stringify(item.annotations) : (typeof item.annotations === 'string' ? item.annotations : '[]');
        statements.push(
            db.prepare(
                `INSERT INTO notes (id, title, content, date, annotations, user_id, created_at, updated_at, is_deleted)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0)
                 ON CONFLICT(id) DO UPDATE SET title=excluded.title, content=excluded.content, date=excluded.date, annotations=excluded.annotations, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
            ).bind(item.id ?? null, item.title || '', item.content || '', item.date || '', annotations, userId)
        );
    }

    for (const item of bookmarks) {
        if (item.id != null && !isValidRecordId(item.id)) continue;
        if (item.id != null && !allowedBookmarks.has(item.id)) continue;
        if (item.id != null && deletedBookmarks.has(Number(item.id))) continue;
        if (await checkConflict('bookmarks', item, ownedBookmarks.current, formatBookmark, 'bookmarks')) continue;
        pushedIds.bookmarks.push(item.id);
        const image = item.image || item.img || null;
        const description = item.desc || item.description || '';
        statements.push(
            db.prepare(
                `INSERT INTO bookmarks (id, type, title, url, description, image, user_id, created_at, updated_at, is_deleted)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0)
                 ON CONFLICT(id) DO UPDATE SET type=excluded.type, title=excluded.title, url=excluded.url, description=excluded.description, image=excluded.image, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
            ).bind(item.id ?? null, item.type || '🌐 网站', item.title || '', item.url || '', description, image, userId)
        );
    }

    for (const item of feeds) {
        if (item.id != null && !isValidRecordId(item.id)) continue;
        if (item.id != null && !allowedFeeds.has(item.id)) continue;
        if (item.id != null && deletedFeeds.has(Number(item.id))) continue;
        if (await checkConflict('feeds', item, ownedFeeds.current, formatFeed, 'quick_feeds')) continue;
        if (item.id) pushedIds.feeds.push(item.id);
        const content = item.content || '';
        const type = item.type || (content.match(/^https?:\/\//i) ? 'link' : 'text');
        const mediaUrl = item.media_url || item.mediaUrl || null;
        const summary = item.summary || null;
        let tags = item.tags || [];
        if (!tags || tags.length === 0) tags = extractTagsFromContent(content);
        const tagsJson = JSON.stringify(tags);

        if (item.id) {
            statements.push(
                db.prepare(
                    `INSERT INTO quick_feeds (id, user_id, content, type, media_url, summary, tags, created_at, updated_at, is_deleted)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, COALESCE(?8, datetime('now', '+8 hours')), datetime('now', '+8 hours'), 0)
                     ON CONFLICT(id) DO UPDATE SET content=excluded.content, type=excluded.type, media_url=excluded.media_url, summary=excluded.summary, tags=excluded.tags, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
                ).bind(item.id, userId, content, type, mediaUrl, summary, tagsJson, item.created_at || null)
            );
        } else {
            statements.push(
                db.prepare(
                    `INSERT INTO quick_feeds (user_id, content, type, media_url, summary, tags, created_at, updated_at, is_deleted)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0)`
                ).bind(userId, content, type, mediaUrl, summary, tagsJson)
            );
        }
    }

    for (const item of prompts) {
        if (item.id != null && !isValidRecordId(item.id)) continue;
        if (item.id != null && !allowedPrompts.has(item.id)) continue;
        if (item.id != null && deletedPrompts.has(Number(item.id))) continue;
        if (await checkConflict('prompts', item, ownedPrompts.current, formatPrompt, 'prompts')) continue;
        const title = (item.title || '').trim();
        const content = (item.content || '').trim();
        if (!title || !content) continue;
        const project = (item.project || '通用').trim();
        const scene = (item.scene || '开发').trim();
        const description = (item.description || item.desc || '').trim();
        pushedIds.prompts.push(item.id);
        const tags = (item.tags || '').trim();
        const isPinned = item.is_pinned ? 1 : 0;
        statements.push(
            db.prepare(
                `INSERT INTO prompts (id, title, project, scene, content, description, tags, is_pinned, user_id, updated_at, is_deleted)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, datetime('now', '+8 hours'), 0)
                 ON CONFLICT(id) DO UPDATE SET title=excluded.title, project=excluded.project, scene=excluded.scene, content=excluded.content, description=excluded.description, tags=excluded.tags, is_pinned=excluded.is_pinned, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
            ).bind(item.id, title, project, scene, content, description, tags, isPinned, userId)
        );
    }
    if (statements.length > 0) {
        await executeStatementsInChunks(db, statements);
    }

    // 回读服务端真实 updated_at，客户端用它作为下一次乐观锁基线，避免本地时钟与服务端不一致。
    const updated = [];
    await Promise.all([
        fetchUpdatedAtMap(db, 'weeklies', userId, pushedIds.weeklies).then(map => map.forEach((ts, id) => updated.push({ resource: 'weeklies', id, updated_at: ts }))),
        fetchUpdatedAtMap(db, 'notes', userId, pushedIds.notes).then(map => map.forEach((ts, id) => updated.push({ resource: 'notes', id, updated_at: ts }))),
        fetchUpdatedAtMap(db, 'bookmarks', userId, pushedIds.bookmarks).then(map => map.forEach((ts, id) => updated.push({ resource: 'bookmarks', id, updated_at: ts }))),
        fetchUpdatedAtMap(db, 'quick_feeds', userId, pushedIds.feeds).then(map => map.forEach((ts, id) => updated.push({ resource: 'feeds', id, updated_at: ts }))),
        fetchUpdatedAtMap(db, 'prompts', userId, pushedIds.prompts).then(map => map.forEach((ts, id) => updated.push({ resource: 'prompts', id, updated_at: ts })))
    ]);
    return jsonResponse({
        success: true,
        count: statements.length,
        updated,
        deleted: confirmedDeleted,
        conflicts: conflicts.slice(0, 10),
        conflictCount: conflicts.length
    }, 200);
}

// ── Heatmap & Export ──

export async function handleHeatmap(db, userId) {
    const result = await db.prepare(`
        SELECT date_str, COUNT(*) as count FROM (
            SELECT substr(COALESCE(created_at, date, updated_at), 1, 10) as date_str FROM weeklies WHERE user_id = ?1 AND IFNULL(is_deleted, 0) = 0
            UNION ALL
            SELECT substr(COALESCE(created_at, date, updated_at), 1, 10) as date_str FROM notes WHERE user_id = ?1 AND IFNULL(is_deleted, 0) = 0
            UNION ALL
            SELECT substr(COALESCE(created_at, updated_at), 1, 10) as date_str FROM bookmarks WHERE user_id = ?1 AND IFNULL(is_deleted, 0) = 0
            UNION ALL
            SELECT substr(COALESCE(created_at, updated_at), 1, 10) as date_str FROM quick_feeds WHERE user_id = ?1 AND IFNULL(is_deleted, 0) = 0
            UNION ALL
            SELECT substr(COALESCE(created_at, updated_at), 1, 10) as date_str FROM prompts WHERE user_id = ?1 AND IFNULL(is_deleted, 0) = 0
        ) WHERE date_str IS NOT NULL AND date_str != '' GROUP BY date_str ORDER BY date_str ASC
    `).bind(userId).all();
    return jsonResponse(result.results || [], 200);
}

// ── 全量数据备份邮件直发已下沉至 ./garden-backup-mail.js，保持统一重导出 ──
