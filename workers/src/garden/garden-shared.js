/**
 * Garden Shared Helpers
 * Row formatters, ownership / soft-delete checks and the lazy schema guard.
 *
 * @typedef {Object} D1RowBase
 * @property {number|string} id
 * @property {number} [user_id]
 * @property {string|null} [created_at]
 * @property {string|null} [updated_at]
 * @property {number} [is_deleted]
 *
 * @typedef {D1RowBase & { category?: string, title?: string, summary?: string, date?: string, cover?: string|null, weekly_data?: string|null, content?: string|null, annotations?: string|null }} GardenWeeklyRow
 * @typedef {D1RowBase & { title?: string, content?: string, date?: string, source_url?: string|null, annotations?: string|null }} GardenNoteRow
 * @typedef {D1RowBase & { type?: string, title?: string, url?: string, desc?: string, description?: string, image?: string|null }} GardenBookmarkRow
 * @typedef {D1RowBase & { title?: string, project?: string, scene?: string, content?: string, description?: string, tags?: string, is_pinned?: number }} GardenPromptRow
 * @typedef {D1RowBase & { content?: string, type?: string, media_url?: string|null, summary?: string|null, tags?: string|string[] }} GardenFeedRow
 */
/** @param {string} text @returns {string[]} */
export function extractTagsFromContent(text) {
    const tags = [];
    if (/代码|bug|api|js|css|html|react|vue|node|worker|git|python|算法|开发/i.test(text)) tags.push('#技术');
    if (/生活|咖啡|电影|音乐|小说|美食|游记|运动|散步|秋天|猫|狗/i.test(text)) tags.push('#生活');
    if (/读书|笔记|文章|极客|思考|播客|想法|灵感/i.test(text)) tags.push('#灵感');
    if (tags.length === 0) tags.push('#随手记');
    return tags;
}

export function formatWeekly(row) {
    if (!row) return null;
    return {
        id: row.id,
        category: row.category,
        title: row.title,
        summary: row.summary,
        date: row.date,
        cover: row.cover || null,
        weeklyData: row.weekly_data ? JSON.parse(row.weekly_data) : null,
        content: row.content || null,
        annotations: row.annotations ? JSON.parse(row.annotations) : [],
        created_at: row.created_at || null,
        updated_at: row.updated_at || null,
        is_deleted: row.is_deleted === 1
    };
}

export function formatNote(row) {
    if (!row) return null;
    return {
        ...row,
        annotations: row.annotations ? JSON.parse(row.annotations) : [],
        is_deleted: row.is_deleted === 1
    };
}

export function formatBookmark(row) {
    if (!row) return null;
    const desc = row.description || row.desc || '';
    return {
        id: row.id,
        type: row.type,
        title: row.title,
        url: row.url,
        desc,
        description: desc,
        image: row.image || null,
        user_id: row.user_id,
        created_at: row.created_at || null,
        updated_at: row.updated_at || null,
        is_deleted: row.is_deleted === 1
    };
}

export function formatPrompt(row) {
    if (!row) return null;
    return {
        id: row.id,
        title: row.title,
        project: row.project || '通用',
        scene: row.scene || '开发',
        content: row.content || '',
        description: row.description || '',
        tags: row.tags || '',
        is_pinned: row.is_pinned === 1 ? 1 : 0,
        user_id: row.user_id,
        created_at: row.created_at || null,
        updated_at: row.updated_at || null,
        is_deleted: row.is_deleted === 1
    };
}

export function formatFeed(row) {
    if (!row) return null;
    let tags = [];
    if (Array.isArray(row.tags)) tags = row.tags;
    else if (typeof row.tags === 'string' && row.tags) {
        try { tags = JSON.parse(row.tags); } catch { tags = []; }
    }
    return {
        id: row.id,
        content: row.content,
        type: row.type,
        media_url: row.media_url || null,
        summary: row.summary || null,
        tags,
        user_id: row.user_id,
        created_at: row.created_at || null,
        updated_at: row.updated_at || null,
        is_deleted: row.is_deleted === 1
    };
}

/**
 * 允许被插值进 SQL 的表名白名单。
 * SQL 标识符不能用绑定参数，所以这里 fail-closed：未知表名直接抛错，
 * 避免将来有人把请求里的字符串当表名传进来（那就是注入）。
 */
export const OWNED_TABLES = new Set(['weeklies', 'notes', 'bookmarks', 'prompts', 'quick_feeds']);

export async function isOwnedRecord(db, table, id, userId) {
    if (!OWNED_TABLES.has(table)) throw new Error('isOwnedRecord: unknown table ' + table);
    if (id == null || id === '') return true;
    const n = Number(id);
    if (!Number.isSafeInteger(n) || n <= 0) return false;
    const existing = await db.prepare(`SELECT user_id FROM ${table} WHERE id = ?1`).bind(n).first();
    if (!existing) return true;
    return Number(existing.user_id) === Number(userId);
}

export async function isSoftDeletedRecord(db, table, id, userId) {
    if (id == null || id === '') return false;
    const n = Number(id);
    if (!Number.isSafeInteger(n) || n <= 0) return false;
    const row = await db.prepare(
        `SELECT is_deleted FROM ${table} WHERE id = ?1 AND user_id = ?2`
    ).bind(n, userId).first();
    return !!(row && Number(row.is_deleted) === 1);
}

export async function fetchSoftDeletedIdSet(db, tableName, userId, items) {
    const ids = items.map(i => i.id).filter(id => id != null && id !== '');
    if (ids.length === 0) return new Set();
    const result = new Set();
    const CHUNK_SIZE = 80;
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const chunkIds = ids.slice(i, i + CHUNK_SIZE);
        const placeholders = chunkIds.map((_, idx) => `?${idx + 2}`).join(',');
        const res = await db.prepare(
            `SELECT id FROM ${tableName} WHERE user_id = ?1 AND IFNULL(is_deleted, 0) = 1 AND id IN (${placeholders})`
        ).bind(userId, ...chunkIds).all();
        for (const r of (res.results || [])) {
            result.add(Number(r.id));
        }
    }
    return result;
}

/**
 * 同步乐观锁：一次查出这批记录当前归属与 updated_at，避免逐条查询。
 * 返回 { allowed, current }：allowed 用于归属校验，current 用于冲突检测。
 */
export async function fetchOwnedRows(db, tableName, userId, items) {
    if (!OWNED_TABLES.has(tableName)) throw new Error('fetchOwnedRows: unknown table ' + tableName);
    const ids = items.map(i => i.id).filter(id => id != null && id !== '');
    const allowed = new Set();
    const current = new Map();
    if (ids.length === 0) return { allowed, current };
    const CHUNK_SIZE = 80;
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const chunkIds = ids.slice(i, i + CHUNK_SIZE);
        const placeholders = chunkIds.map((_, idx) => '?' + (idx + 1)).join(',');
        const res = await db.prepare(
            'SELECT id, user_id, updated_at, is_deleted FROM ' + tableName + ' WHERE id IN (' + placeholders + ')'
        ).bind(...chunkIds).all();
        for (const row of (res.results || [])) {
            if (!current.has(Number(row.id))) current.set(Number(row.id), row);
        }
    }
    // 按调用方传入的 ID 类型回填 allowed：字符串 id 不能因为数据库回读成数字而被判成越权。
    for (const id of ids) {
        const row = current.get(Number(id));
        if (!row || Number(row.user_id) === Number(userId)) allowed.add(id);
    }
    return { allowed, current };
}

/** 批量写入后回读 updated_at，客户端据此更新同步基线。 */
export async function fetchUpdatedAtMap(db, tableName, userId, ids) {
    if (!OWNED_TABLES.has(tableName)) throw new Error('fetchUpdatedAtMap: unknown table ' + tableName);
    const valid = ids.filter(id => id != null && id !== '');
    const map = new Map();
    const CHUNK_SIZE = 80;
    for (let i = 0; i < valid.length; i += CHUNK_SIZE) {
        const chunkIds = valid.slice(i, i + CHUNK_SIZE);
        const placeholders = chunkIds.map((_, idx) => '?' + (idx + 2)).join(',');
        const res = await db.prepare(
            'SELECT id, updated_at FROM ' + tableName + ' WHERE user_id = ?1 AND id IN (' + placeholders + ')'
        ).bind(userId, ...chunkIds).all();
        for (const row of (res.results || [])) map.set(Number(row.id), row.updated_at);
    }
    return map;
}

