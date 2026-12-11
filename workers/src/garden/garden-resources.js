/**
 * Garden Resource CRUD
 * Create / read / update / soft-delete for weeklies, notes, bookmarks, prompts and quick feeds.
 */
import {
    jsonResponse,
    readJsonCapped,
    isValidRecordId
} from '../core/security.js';
import {
    extractTagsFromContent,
    formatWeekly,
    formatNote,
    formatBookmark,
    formatPrompt,
    formatFeed,
    isOwnedRecord,
    isSoftDeletedRecord
} from './garden-shared.js';
import { runWebTool } from '../agent/agent-web.js';
import { callCustomLlm } from '../ai/llm.js';

/**
 * 统一软删除归属校验：禁止跨账号返回 200 伪成功，不存在返回 404，跨账号返回 403。
 */
async function softDeleteOwnedRecord(db, table, id, userId) {
    if (!isValidRecordId(id)) return jsonResponse({ error: '无效的记录 ID' }, 400);
    const existing = await db.prepare(`SELECT user_id, IFNULL(is_deleted, 0) AS is_deleted FROM ${table} WHERE id = ?1`).bind(id).first();
    if (!existing) return jsonResponse({ error: '记录不存在' }, 404);
    if (Number(existing.user_id) !== Number(userId)) return jsonResponse({ error: '无权操作该记录' }, 403);
    if (Number(existing.is_deleted) === 0) {
        await db.prepare(`UPDATE ${table} SET is_deleted = 1, updated_at = datetime('now', '+8 hours') WHERE id = ?1 AND user_id = ?2`).bind(id, userId).run();
    }
    return jsonResponse({ success: true }, 200);
}

// 资源 CRUD 的请求体上限：正常一份周记（含批注）远小于此
const MAX_CRUD_BODY_BYTES = 512 * 1024;
// 阅读进度只是几个数字与短标题，给个很小的上限
const MAX_PROGRESS_BODY_BYTES = 8 * 1024;

export async function handleGetWeeklies(url, db, userId) {
    const since = url.searchParams.get('since');
    let result;
    if (since) {
        result = await db.prepare('SELECT * FROM weeklies WHERE user_id = ?1 AND updated_at > ?2 ORDER BY id DESC').bind(userId, since).all();
    } else {
        result = await db.prepare('SELECT * FROM weeklies WHERE user_id = ?1 AND is_deleted = 0 ORDER BY id DESC').bind(userId).all();
    }
    return jsonResponse(result.results.map(formatWeekly), 200);
}

export async function handlePostWeekly(request, db, userId) {
    const parsed = await readJsonCapped(request, MAX_CRUD_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    if (body.id != null && !isValidRecordId(body.id)) return jsonResponse({ error: '无效的记录 ID' }, 400);
    if (!(await isOwnedRecord(db, 'weeklies', body.id, userId))) return jsonResponse({ error: '无权操作该记录' }, 403);
    if (body.id && await isSoftDeletedRecord(db, 'weeklies', body.id, userId)) {
        return jsonResponse({ error: '记录已删除，无法覆盖', skipped: true }, 409);
    }
    const weeklyData = body.weeklyData ? JSON.stringify(body.weeklyData) : null;
    const annotations = body.annotations ? JSON.stringify(body.annotations) : '[]';
    let row;
    if (body.id) {
        await db.prepare(
            `INSERT INTO weeklies (id, category, title, summary, date, cover, weekly_data, content, annotations, user_id, created_at, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0)
             ON CONFLICT(id) DO UPDATE SET category=excluded.category, title=excluded.title, summary=excluded.summary, date=excluded.date, cover=excluded.cover, weekly_data=excluded.weekly_data, content=excluded.content, annotations=excluded.annotations, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
        ).bind(body.id, body.category || '🌸', body.title || '', body.summary || '', body.date || '', body.cover || body.cover_image || '', weeklyData, body.content || '', annotations, userId).run();
        row = await db.prepare('SELECT * FROM weeklies WHERE id = ?1 AND user_id = ?2').bind(body.id, userId).first();
    } else {
        row = await db.prepare(
            `INSERT INTO weeklies (category, title, summary, date, cover, weekly_data, content, annotations, user_id, created_at, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0) RETURNING *`
        ).bind(body.category || '🌸', body.title || '', body.summary || '', body.date || '', body.cover || body.cover_image || '', weeklyData, body.content || '', annotations, userId).first();
    }
    return jsonResponse(formatWeekly(row), 201);
}

export async function handlePutWeekly(id, request, db, userId) {
    if (!(await isOwnedRecord(db, 'weeklies', id, userId))) return jsonResponse({ error: '无权操作该记录' }, 403);
    const parsed = await readJsonCapped(request, MAX_CRUD_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    const weeklyData = body.weeklyData ? JSON.stringify(body.weeklyData) : null;
    const annotations = body.annotations ? JSON.stringify(body.annotations) : '[]';
    await db.prepare(
        `UPDATE weeklies SET category=?1, title=?2, summary=?3, date=?4, cover=?5, weekly_data=?6, content=?7, annotations=?8, updated_at=datetime('now', '+8 hours')
         WHERE id=?9 AND user_id=?10 AND IFNULL(is_deleted, 0) = 0`
    ).bind(body.category || '🌸', body.title || '', body.summary || '', body.date || '', body.cover || body.cover_image || '', weeklyData, body.content || '', annotations, id, userId).run();
    const row = await db.prepare('SELECT * FROM weeklies WHERE id = ?1 AND user_id = ?2').bind(id, userId).first();
    if (!row) return jsonResponse({ error: '记录不存在' }, 404);
    if (Number(row.is_deleted) === 1) return jsonResponse({ error: '记录已删除，无法覆盖', skipped: true }, 409);
    return jsonResponse(formatWeekly(row), 200);
}

export async function handleDeleteWeekly(id, db, userId) {
    return softDeleteOwnedRecord(db, 'weeklies', id, userId);
}

// ── Notes Handlers ──

export async function handleGetNotes(url, db, userId) {
    const since = url.searchParams.get('since');
    let result;
    if (since) {
        result = await db.prepare('SELECT * FROM notes WHERE user_id = ?1 AND updated_at > ?2 ORDER BY id DESC').bind(userId, since).all();
    } else {
        result = await db.prepare('SELECT * FROM notes WHERE user_id = ?1 AND is_deleted = 0 ORDER BY id DESC').bind(userId).all();
    }
    return jsonResponse(result.results.map(formatNote), 200);
}

export async function handlePostNote(request, db, userId) {
    const parsed = await readJsonCapped(request, MAX_CRUD_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    if (body.id != null && !isValidRecordId(body.id)) return jsonResponse({ error: '无效的记录 ID' }, 400);
    if (!(await isOwnedRecord(db, 'notes', body.id, userId))) return jsonResponse({ error: '无权操作该记录' }, 403);
    if (body.id && await isSoftDeletedRecord(db, 'notes', body.id, userId)) {
        return jsonResponse({ error: '记录已删除，无法覆盖', skipped: true }, 409);
    }
    const annotations = body.annotations ? JSON.stringify(body.annotations) : '[]';
    let row;
    if (body.id) {
        await db.prepare(
            `INSERT INTO notes (id, title, content, date, annotations, user_id, created_at, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title, content=excluded.content, date=excluded.date, annotations=excluded.annotations, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
        ).bind(body.id, body.title, body.content || '', body.date, annotations, userId).run();
        row = await db.prepare('SELECT * FROM notes WHERE id = ?1 AND user_id = ?2').bind(body.id, userId).first();
    } else {
        row = await db.prepare(
            `INSERT INTO notes (title, content, date, annotations, user_id, created_at, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0) RETURNING *`
        ).bind(body.title, body.content || '', body.date, annotations, userId).first();
    }
    return jsonResponse(formatNote(row), 201);
}

export async function handlePutNote(id, request, db, userId) {
    if (!(await isOwnedRecord(db, 'notes', id, userId))) return jsonResponse({ error: '无权操作该记录' }, 403);
    const parsed = await readJsonCapped(request, MAX_CRUD_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    const annotations = body.annotations ? JSON.stringify(body.annotations) : '[]';
    await db.prepare(
        `UPDATE notes SET title=?1, content=?2, date=?3, annotations=?4, updated_at=datetime('now', '+8 hours') WHERE id=?5 AND user_id=?6 AND IFNULL(is_deleted, 0) = 0`
    ).bind(body.title, body.content || '', body.date, annotations, id, userId).run();
    const row = await db.prepare('SELECT * FROM notes WHERE id = ?1 AND user_id = ?2').bind(id, userId).first();
    if (!row) return jsonResponse({ error: '记录不存在' }, 404);
    if (Number(row.is_deleted) === 1) return jsonResponse({ error: '记录已删除，无法覆盖', skipped: true }, 409);
    return jsonResponse(formatNote(row), 200);
}

export async function handleDeleteNote(id, db, userId) {
    return softDeleteOwnedRecord(db, 'notes', id, userId);
}

// ── Bookmarks Handlers ──

export async function handleGetBookmarks(url, db, userId) {
    const since = url.searchParams.get('since');
    let result;
    if (since) {
        result = await db.prepare('SELECT * FROM bookmarks WHERE user_id = ?1 AND updated_at > ?2 ORDER BY id DESC').bind(userId, since).all();
    } else {
        result = await db.prepare('SELECT * FROM bookmarks WHERE user_id = ?1 AND is_deleted = 0 ORDER BY id DESC').bind(userId).all();
    }
    return jsonResponse((result.results || []).map(formatBookmark), 200);
}

export async function handlePostBookmark(request, db, userId) {
    const parsed = await readJsonCapped(request, MAX_CRUD_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    if (body.id != null && !isValidRecordId(body.id)) return jsonResponse({ error: '无效的记录 ID' }, 400);
    if (!(await isOwnedRecord(db, 'bookmarks', body.id, userId))) return jsonResponse({ error: '无权操作该记录' }, 403);
    if (body.id && await isSoftDeletedRecord(db, 'bookmarks', body.id, userId)) {
        return jsonResponse({ error: '记录已删除，无法覆盖', skipped: true }, 409);
    }
    const image = body.image || body.img || null;
    const description = body.desc || body.description || '';
    let row;
    if (body.id) {
        await db.prepare(
            `INSERT INTO bookmarks (id, type, title, url, description, image, user_id, created_at, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0)
             ON CONFLICT(id) DO UPDATE SET type=excluded.type, title=excluded.title, url=excluded.url, description=excluded.description, image=excluded.image, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
        ).bind(body.id, body.type, body.title, body.url, description, image, userId).run();
        row = await db.prepare('SELECT * FROM bookmarks WHERE id = ?1 AND user_id = ?2').bind(body.id, userId).first();
    } else {
        row = await db.prepare(
            `INSERT INTO bookmarks (type, title, url, description, image, user_id, created_at, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0) RETURNING *`
        ).bind(body.type, body.title, body.url, description, image, userId).first();
    }
    return jsonResponse(formatBookmark(row), 201);
}

export async function handleDeleteBookmark(id, db, userId) {
    return softDeleteOwnedRecord(db, 'bookmarks', id, userId);
}

// ── Prompts Handlers ──

export async function handleGetPrompts(url, db, userId) {
    const since = url.searchParams.get('since');
    const project = url.searchParams.get('project');
    const scene = url.searchParams.get('scene');
    let query = 'SELECT * FROM prompts WHERE user_id = ?1';
    const params = [userId];

    if (since) {
        query += ' AND updated_at > ?2 ORDER BY is_pinned DESC, id DESC';
        params.push(since);
    } else {
        query += ' AND is_deleted = 0';
        if (project && project !== 'all') {
            params.push(project);
            query += ` AND project = ?${params.length}`;
        }
        if (scene && scene !== 'all') {
            params.push(scene);
            query += ` AND scene = ?${params.length}`;
        }
        query += ' ORDER BY is_pinned DESC, id DESC';
    }
    const result = await db.prepare(query).bind(...params).all();
    return jsonResponse((result.results || []).map(formatPrompt), 200);
}

export async function handlePostPrompt(request, db, userId) {
    const parsed = await readJsonCapped(request, MAX_CRUD_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    if (body.id != null && !isValidRecordId(body.id)) return jsonResponse({ error: '无效的记录 ID' }, 400);
    if (!(await isOwnedRecord(db, 'prompts', body.id, userId))) return jsonResponse({ error: '无权操作该记录' }, 403);
    if (body.id && await isSoftDeletedRecord(db, 'prompts', body.id, userId)) {
        return jsonResponse({ error: '记录已删除，无法覆盖', skipped: true }, 409);
    }
    const title = (body.title || '').trim();
    if (!title) return jsonResponse({ error: '提示词标题不能为空' }, 400);
    const content = (body.content || '').trim();
    if (!content) return jsonResponse({ error: '提示词正文不能为空' }, 400);
    const project = (body.project || '通用').trim();
    const scene = (body.scene || '开发').trim();
    const description = (body.description || body.desc || '').trim();
    const tags = (body.tags || '').trim();
    const isPinned = body.is_pinned ? 1 : 0;

    let row;
    if (body.id) {
        await db.prepare(
            `INSERT INTO prompts (id, title, project, scene, content, description, tags, is_pinned, user_id, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, datetime('now', '+8 hours'), 0)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title, project=excluded.project, scene=excluded.scene, content=excluded.content, description=excluded.description, tags=excluded.tags, is_pinned=excluded.is_pinned, updated_at=excluded.updated_at, is_deleted=excluded.is_deleted WHERE user_id = excluded.user_id`
        ).bind(body.id, title, project, scene, content, description, tags, isPinned, userId).run();
        row = await db.prepare('SELECT * FROM prompts WHERE id = ?1 AND user_id = ?2').bind(body.id, userId).first();
    } else {
        row = await db.prepare(
            `INSERT INTO prompts (title, project, scene, content, description, tags, is_pinned, user_id, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, datetime('now', '+8 hours'), 0) RETURNING *`
        ).bind(title, project, scene, content, description, tags, isPinned, userId).first();
    }
    return jsonResponse(formatPrompt(row), 201);
}

export async function handleDeletePrompt(id, db, userId) {
    return softDeleteOwnedRecord(db, 'prompts', id, userId);
}

// ── Feeds Handlers ──

export async function handleGetFeeds(url, db, userId) {
    const since = url.searchParams.get('since');
    let result;
    if (since) {
        result = await db.prepare('SELECT * FROM quick_feeds WHERE user_id = ?1 AND updated_at > ?2 ORDER BY id DESC').bind(userId, since).all();
    } else {
        result = await db.prepare('SELECT * FROM quick_feeds WHERE user_id = ?1 AND is_deleted = 0 ORDER BY id DESC').bind(userId).all();
    }
    return jsonResponse((result.results || []).map(formatFeed), 200);
}

export async function handlePostFeed(request, db, userId) {
    const parsed = await readJsonCapped(request, MAX_CRUD_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    if (body.id != null && !isValidRecordId(body.id)) return jsonResponse({ error: '无效的记录 ID' }, 400);
    if (!(await isOwnedRecord(db, 'quick_feeds', body.id, userId))) return jsonResponse({ error: '无权操作该记录' }, 403);
    if (body.id && await isSoftDeletedRecord(db, 'quick_feeds', body.id, userId)) {
        return jsonResponse({ error: '记录已删除，无法覆盖', skipped: true }, 409);
    }
    const content = body.content || '';
    const type = body.type || (content.match(/^https?:\/\//i) ? 'link' : 'text');
    const mediaUrl = body.media_url || body.mediaUrl || null;
    const summary = body.summary || null;
    let tags = body.tags || [];
    if (!tags || tags.length === 0) tags = extractTagsFromContent(content);
    const tagsJson = JSON.stringify(tags);

    let res;
    if (body.id) {
        await db.prepare(
            `INSERT OR REPLACE INTO quick_feeds (id, user_id, content, type, media_url, summary, tags, created_at, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, COALESCE(?8, datetime('now', '+8 hours')), datetime('now', '+8 hours'), 0)`
        ).bind(body.id, userId, content, type, mediaUrl, summary, tagsJson, body.created_at || null).run();
        res = await db.prepare('SELECT * FROM quick_feeds WHERE id = ?1 AND user_id = ?2').bind(body.id, userId).first();
    } else {
        res = await db.prepare(
            `INSERT INTO quick_feeds (user_id, content, type, media_url, summary, tags, created_at, updated_at, is_deleted)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now', '+8 hours'), datetime('now', '+8 hours'), 0) RETURNING *`
        ).bind(userId, content, type, mediaUrl, summary, tagsJson).first();
    }
    return jsonResponse(formatFeed(res), 201);
}

export async function handlePutFeed(id, request, db, userId) {
    if (!(await isOwnedRecord(db, 'quick_feeds', id, userId))) return jsonResponse({ error: '无权操作该记录' }, 403);
    const parsed = await readJsonCapped(request, MAX_CRUD_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    const content = body.content || '';
    const type = body.type || 'text';
    const mediaUrl = body.media_url || body.mediaUrl || null;
    const summary = body.summary || null;
    const tags = body.tags || extractTagsFromContent(content);
    const tagsJson = JSON.stringify(tags);
    await db.prepare(
        `UPDATE quick_feeds SET content=?1, type=?2, media_url=?3, summary=?4, tags=?5, updated_at=datetime('now', '+8 hours') WHERE id=?6 AND user_id=?7 AND IFNULL(is_deleted, 0) = 0`
    ).bind(content, type, mediaUrl, summary, tagsJson, id, userId).run();
    const row = await db.prepare('SELECT * FROM quick_feeds WHERE id = ?1 AND user_id = ?2').bind(id, userId).first();
    if (!row) return jsonResponse({ error: '记录不存在' }, 404);
    if (Number(row.is_deleted) === 1) return jsonResponse({ error: '记录已删除，无法覆盖', skipped: true }, 409);
    return jsonResponse(formatFeed(row), 200);
}

export async function handleDeleteFeed(id, db, userId) {
    return softDeleteOwnedRecord(db, 'quick_feeds', id, userId);
}

// ── Reader Reading Progress (Sync) ──

export async function handleGetReaderProgress(db, userId) {
    const res = await db.prepare(
        'SELECT book_key, book_title, chapter_index, chapter_title, scroll_percentage, client_ts, updated_at FROM reader_progress WHERE user_id = ?1 ORDER BY updated_at DESC'
    ).bind(userId).all();
    return jsonResponse(res.results || [], 200);
}

export async function handlePostReaderProgress(request, db, userId) {
    const parsed = await readJsonCapped(request, MAX_PROGRESS_BODY_BYTES);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    const bookKey = (body.book_key || body.bookKey || '').trim();
    const bookTitle = (body.book_title || body.bookTitle || '').trim();
    if (!bookKey || !bookTitle) {
        return jsonResponse({ error: 'Missing book_key or book_title' }, 400);
    }
    const chapterIndex = Number.isInteger(body.chapter_index) ? body.chapter_index : Number(body.chapterIndex || 0);
    const chapterTitle = String(body.chapter_title || body.chapterTitle || '');
    const scrollPercentage = Math.min(100, Math.max(0, Math.round(Number(body.scroll_percentage ?? body.scrollPct ?? 0))));

    // P4 写入保护：客户端带上本地时间戳 client_ts；没带（未升级的旧前端）就按服务器当前时间算，
    // 保持「后到者胜」的老行为，避免旧设备完全写不进来。
    const rawTs = Number(body.client_ts ?? body.clientTs);
    const clientTs = Number.isSafeInteger(rawTs) && rawTs > 0 ? rawTs : Date.now();

    const result = await db.prepare(
        `INSERT INTO reader_progress (user_id, book_key, book_title, chapter_index, chapter_title, scroll_percentage, client_ts, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now', '+8 hours'))
         ON CONFLICT(user_id, book_key) DO UPDATE SET
            book_title = excluded.book_title,
            chapter_index = excluded.chapter_index,
            chapter_title = excluded.chapter_title,
            scroll_percentage = excluded.scroll_percentage,
            client_ts = excluded.client_ts,
            updated_at = datetime('now', '+8 hours')
         WHERE excluded.client_ts >= reader_progress.client_ts`
    ).bind(userId, bookKey, bookTitle, chapterIndex, chapterTitle, scrollPercentage, clientTs).run();

    // changes = 0 说明本次写入比库里那条更旧、被保护规则拒绝（离线队列补推旧进度时会命中）
    const applied = Number((result && result.meta && result.meta.changes) || 0) > 0;
    return jsonResponse({
        success: true,
        applied,
        book_key: bookKey,
        chapter_index: chapterIndex,
        scroll_percentage: scrollPercentage,
        client_ts: clientTs
    }, 200);
}

/**
 * 集中路由调度：承接周记、笔记、收藏、提示词、随手记与阅读进度的 18 条 CRUD 路由。
 * 下沉到本模块后，workers/api.js 网关无需散落匹配，可直接腾出约 50 行空间。
 */
export async function handleGardenResourceApi(path, method, request, url, db, userId) {
    if (path === '/api/weeklies') {
        if (method === 'GET') return handleGetWeeklies(url, db, userId);
        if (method === 'POST') return handlePostWeekly(request, db, userId);
    }
    const weeklyMatch = path.match(/^\/api\/weeklies\/(\d+)$/);
    if (weeklyMatch) {
        const id = parseInt(weeklyMatch[1], 10);
        if (method === 'PUT') return handlePutWeekly(id, request, db, userId);
        if (method === 'DELETE') return handleDeleteWeekly(id, db, userId);
    }

    if (path === '/api/notes') {
        if (method === 'GET') return handleGetNotes(url, db, userId);
        if (method === 'POST') return handlePostNote(request, db, userId);
    }
    const noteMatch = path.match(/^\/api\/notes\/(\d+)$/);
    if (noteMatch) {
        const id = parseInt(noteMatch[1], 10);
        if (method === 'PUT') return handlePutNote(id, request, db, userId);
        if (method === 'DELETE') return handleDeleteNote(id, db, userId);
    }

    if (path === '/api/bookmarks') {
        if (method === 'GET') return handleGetBookmarks(url, db, userId);
        if (method === 'POST') return handlePostBookmark(request, db, userId);
    }
    const bmMatch = path.match(/^\/api\/bookmarks\/(\d+)$/);
    if (bmMatch && method === 'DELETE') return handleDeleteBookmark(parseInt(bmMatch[1], 10), db, userId);

    if (path === '/api/prompts') {
        if (method === 'GET') return handleGetPrompts(url, db, userId);
        if (method === 'POST') return handlePostPrompt(request, db, userId);
    }
    const promptMatch = path.match(/^\/api\/prompts\/(\d+)$/);
    if (promptMatch && method === 'DELETE') return handleDeletePrompt(parseInt(promptMatch[1], 10), db, userId);

    if (path === '/api/feeds') {
        if (method === 'GET') return handleGetFeeds(url, db, userId);
        if (method === 'POST') return handlePostFeed(request, db, userId);
    }
    const feedMatch = path.match(/^\/api\/feeds\/(\d+)$/);
    if (feedMatch) {
        const id = parseInt(feedMatch[1], 10);
        if (method === 'PUT') return handlePutFeed(id, request, db, userId);
        if (method === 'DELETE') return handleDeleteFeed(id, db, userId);
    }

    if (path === '/api/reader/progress') {
        if (method === 'GET') return handleGetReaderProgress(db, userId);
        if (method === 'POST') return handlePostReaderProgress(request, db, userId);
    }

    return null;
}

/**
 * 网页剪藏：安全抓取公开 https 网页正文并用 LLM 提炼为 Markdown 笔记草稿（不直接写库，交由前端入库同步）。
 */
export async function handleClipBookmark(request, env, deps = {}) {
    const parsed = await readJsonCapped(request, 8192);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, parsed.status);
    const body = parsed.value;
    if (!body || typeof body !== 'object') return jsonResponse({ error: '无效的请求体' }, 400);
    const rawUrl = String(body.url || '').trim();
    const safeTitle = String(body.title || '').replace(/[\r\n\[\]()]/g, ' ').trim().slice(0, 120);
    if (!rawUrl) return jsonResponse({ error: '缺少网页链接' }, 400);

    const fetched = await runWebTool(env, 'fetch_url', { url: rawUrl }, deps);
    if (!fetched || !fetched.ok) {
        return jsonResponse({ error: fetched?.error?.message || '网页抓取失败' }, 400);
    }

    const finalUrl = String(fetched.data?.url || rawUrl);
    const displayTitle = safeTitle || finalUrl;
    const clippedRaw = String(fetched.data?.content || '').trim();
    const cleanExcerpt = clippedRaw
        .replace(/^\[网页外部内容[\s\S]*?\n/, '')
        .replace(/\[\/网页外部内容\]\s*$/, '')
        .trim();

    let noteBody = `> 来源：[${displayTitle}](${finalUrl})\n\n${cleanExcerpt.slice(0, 2200)}`;
    try {
        const sysPrompt = '你是个人知识库整理助手。请根据提供的网页正文内容，提炼成结构清晰的中文 Markdown 笔记（包含：1. 一句话核心结论；2. 3~5 条关键要点；3. 可选延伸思考/标签建议）。只输出 Markdown 正文，不要客套。';
        const userPrompt = `标题：${displayTitle}\n链接：${finalUrl}\n\n网页正文：\n${cleanExcerpt.slice(0, 3600)}`;
        const summary = await callCustomLlm(env, sysPrompt, userPrompt);
        if (summary && String(summary).trim()) {
            noteBody = `> 来源：[${displayTitle}](${finalUrl})\n\n${String(summary).trim()}`;
        }
    } catch (err) {
        console.warn('[bookmarks] clip LLM summary fallback to raw excerpt:', err && err.message);
    }

    return jsonResponse({
        ok: true,
        title: displayTitle,
        url: finalUrl,
        content: noteBody,
    });
}
