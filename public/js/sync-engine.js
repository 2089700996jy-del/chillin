/**
 * Pure sync engine: keepalive guard, cursors, tombstones, LWW merge, and conflict records (zero DOM).
 */
import { getEast8Time } from './utils.js';
import { state } from './state.js';
import { getLocalKey } from './auth.js';
/** W3C Fetch 规范对 keepalive 请求体严格限制 64 KiB；设定 60 KiB 作为安全阈值防止超限抛出 TypeError: Failed to fetch */
export const KEEPALIVE_MAX_BYTES = 60 * 1024;

export function isKeepalivePayloadSafe(bodyStr) {
    if (!bodyStr) return true;
    try {
        if (typeof Blob !== 'undefined') {
            return new Blob([bodyStr]).size < KEEPALIVE_MAX_BYTES;
        }
        if (typeof TextEncoder !== 'undefined') {
            return new TextEncoder().encode(bodyStr).length < KEEPALIVE_MAX_BYTES;
        }
        return bodyStr.length < KEEPALIVE_MAX_BYTES;
    } catch (_) {
        return false;
    }
}

/** Per-user incremental sync cursor (migrates legacy global keys once). */
export function getSyncCursor(resource) {
    const keyed = localStorage.getItem(getLocalKey(`sync_${resource}`));
    if (keyed) return keyed;
    const legacy = localStorage.getItem(`chillin_sync_${resource}`);
    if (legacy && state.authUser) {
        localStorage.setItem(getLocalKey(`sync_${resource}`), legacy);
        localStorage.removeItem(`chillin_sync_${resource}`);
        return legacy;
    }
    return null;
}

export function setSyncCursor(resource, value) {
    if (!value) return;
    localStorage.setItem(getLocalKey(`sync_${resource}`), value);
}

export function rescueAndConsolidateLocalData() {
    let rescuedFeeds = [];
    let rescuedNotes = [];
    let rescuedWeeklies = [];
    let rescuedBookmarks = [];
    let rescuedPrompts = [];

    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key) continue;
            if (key.includes('gardenFeeds')) {
                const items = readJsonValue(key);
                if (Array.isArray(items)) rescuedFeeds.push(...items);
            } else if (key.includes('gardenNotes')) {
                const items = readJsonValue(key);
                if (Array.isArray(items)) rescuedNotes.push(...items);
            } else if (key.includes('gardenData') || key.includes('gardenWeeklies')) {
                const items = readJsonValue(key);
                if (Array.isArray(items)) rescuedWeeklies.push(...items);
            } else if (key.includes('gardenBookmarks')) {
                const items = readJsonValue(key);
                if (Array.isArray(items)) rescuedBookmarks.push(...items);
            } else if (key.includes('gardenPrompts')) {
                const items = readJsonValue(key);
                if (Array.isArray(items)) rescuedPrompts.push(...items);
            }
        }
    } catch (e) { /* audit-ignore: intentional-fallback 遍历历史键读取失败安全降级 */ }

    const cleanList = (list, defaultIds) => {
        if (!Array.isArray(list)) return [];
        const unique = list.filter((item, index, self) =>
            item && item.id && self.findIndex(t => String(t.id) === String(item.id)) === index
        );
        if (unique.length > defaultIds.length) {
            return unique.filter(item => !defaultIds.includes(Number(item.id)));
        }
        return unique;
    };

    return {
        feeds: cleanList(rescuedFeeds, [1]),
        notes: cleanList(rescuedNotes, [101, 102]),
        weeklies: cleanList(rescuedWeeklies, [1]),
        bookmarks: cleanList(rescuedBookmarks, [201, 202, 203]),
        prompts: cleanList(rescuedPrompts, [301, 302, 303, 304])
    };
}

/** 安全读取 localStorage 中的 JSON 值 */
export function readJsonValue(key) {
    try {
        const raw = localStorage.getItem(key);
        return raw == null ? null : JSON.parse(raw);
    } catch (err) {
        console.warn('[sync] 本地数据解析失败，按空值降级:', key);
        return null;
    }
}

function getSyncedIds() {
    try {
        return readJsonValue(getLocalKey('gardenSyncedIds')) || [];
    } catch (e) { return []; }
}

export function addSyncedIds(ids) {
    if (!Array.isArray(ids)) return;
    const current = getSyncedIds();
    let changed = false;
    for (const id of ids) {
        const str = String(id);
        if (str && !current.includes(str)) {
            current.push(str);
            changed = true;
        }
    }
    if (changed) {
        localStorage.setItem(getLocalKey('gardenSyncedIds'), JSON.stringify(current));
    }
}

export function tombstoneKey(resource, id) {
    if (id == null) return '';
    const str = String(id);
    if (!resource || str.startsWith(resource + ':')) return str;
    return `${resource}:${str}`;
}

export function getDeletedIds() {
    try {
        return readJsonValue(getLocalKey('gardenDeletedIds')) || [];
    } catch (e) { return []; }
}

export function getPendingDeletedItems() {
    try {
        return readJsonValue(getLocalKey('gardenPendingDeleted')) || [];
    } catch (_) { return []; }
}

export function addPendingDeletedItem(resource, id) {
    if (!resource || id == null) return;
    const current = getPendingDeletedItems();
    const strId = String(id);
    if (!current.some((e) => e.resource === resource && String(e.id) === strId)) {
        current.push({ resource, id });
        localStorage.setItem(getLocalKey('gardenPendingDeleted'), JSON.stringify(current));
    }
}

export function removePendingDeletedItem(resource, id) {
    if (!resource || id == null) return;
    const current = getPendingDeletedItems();
    const strId = String(id);
    const next = current.filter((e) => !(e.resource === resource && String(e.id) === strId));
    if (next.length !== current.length) {
        localStorage.setItem(getLocalKey('gardenPendingDeleted'), JSON.stringify(next));
    }
}

export function isTombstoned(id, resource = null, tombstones = null, pendingItems = null) {
    if (id == null) return false;
    const strId = String(id);
    const deletedList = tombstones || getDeletedIds();
    const compound = resource ? `${resource}:${strId}` : null;

    if (compound && deletedList.includes(compound)) {
        return true;
    }

    const pending = pendingItems || getPendingDeletedItems();
    if (resource && pending.some((e) => e.resource === resource && String(e.id) === strId)) {
        return true;
    }

    if (deletedList.includes(strId)) {
        if (resource && pending.some((e) => e.resource && e.resource !== resource && String(e.id) === strId)) {
            return false;
        }
        return true;
    }

    return false;
}

export function addDeletedId(id, resource = null) {
    if (!id) return;
    const current = getDeletedIds();
    const str = String(id);
    const key = resource ? `${resource}:${str}` : str;
    let changed = false;
    if (!current.includes(key)) {
        current.push(key);
        changed = true;
    }
    if (resource && current.includes(str)) {
        const idx = current.indexOf(str);
        current.splice(idx, 1);
        changed = true;
    }
    if (changed) {
        localStorage.setItem(getLocalKey('gardenDeletedIds'), JSON.stringify(current));
    }
    if (resource) {
        addPendingDeletedItem(resource, id);
    }
}

export function removeDeletedId(id, resource = null) {
    if (!id) return;
    const current = getDeletedIds();
    const str = String(id);
    const compound = resource ? `${resource}:${str}` : null;
    const next = current.filter((entry) => {
        const s = String(entry);
        if (compound && s === compound) return false;
        if (resource && s === `${resource}:${str}`) return false;
        if (!resource && s === str) return false;
        if (resource && s === str) {
            const pending = getPendingDeletedItems();
            const belongsToOther = pending.some((e) => e.resource && e.resource !== resource && String(e.id) === str);
            if (!belongsToOther) return false;
        }
        return true;
    });
    if (next.length !== current.length) {
        localStorage.setItem(getLocalKey('gardenDeletedIds'), JSON.stringify(next));
    }
    if (resource) {
        removePendingDeletedItem(resource, id);
    }
}

export function toUpdatedTs(value) {
    if (value == null || value === '') return 0;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const raw = String(value).trim();
    if (!raw) return 0;
    if (/^\d+$/.test(raw)) return Number(raw);
    let s = raw.includes('T') ? raw : raw.replace(' ', 'T');
    if (!/[zZ]|[+\-]\d{2}:?\d{2}$/.test(s)) s += '+08:00';
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : 0;
}

/**
 * Overlap the saved cursor by one second so writes sharing D1's second-precision
 * timestamp are returned again; mergeDataLists safely deduplicates those rows.
 */
export function getIncrementalSyncCursor(value) {
    const timestamp = toUpdatedTs(value);
    if (!timestamp) return value;
    const east8 = new Date(timestamp - 1000 + 8 * 60 * 60 * 1000);
    const pad = (part) => String(part).padStart(2, '0');
    return `${east8.getUTCFullYear()}-${pad(east8.getUTCMonth() + 1)}-${pad(east8.getUTCDate())} ${pad(east8.getUTCHours())}:${pad(east8.getUTCMinutes())}:${pad(east8.getUTCSeconds())}`;
}
export function stampLocalUpdate(item) {
    if (!item || typeof item !== 'object') return item;
    item.updated_at = getEast8Time();
    item._dirty = true;
    item._rev = (typeof item._rev === 'number' ? item._rev : 0) + 1;
    return item;
}

export function stripClientSyncFlags(item) {
    if (!item || typeof item !== 'object') return item;
    const copy = { ...item };
    delete copy._dirty;
    delete copy._rev;
    return copy;
}

/** 记录本次推送中每条记录的 ID 及其对应的 updated_at 时间戳（毫秒）与本地修定号 */
export function makePushedTimestampMap(items) {
    const map = new Map();
    if (!Array.isArray(items)) return map;
    for (const item of items) {
        if (item && item.id != null) {
            map.set(String(item.id), {
                ts: toUpdatedTs(item.updated_at),
                rev: typeof item._rev === 'number' ? item._rev : undefined
            });
        }
    }
    return map;
}

/** 安全清除脏标记：仅清除更新时间戳不超过本次推送快照且在途期间未被修改的记录 */
export function clearPushedDirtyFlags(list, pushedMap) {
    if (!Array.isArray(list) || !pushedMap) return false;
    let changed = false;
    for (const item of list) {
        if (!item || item.id == null || !item._dirty) continue;
        const entry = pushedMap.get(String(item.id));
        if (entry !== undefined) {
            const pushedTs = (typeof entry === 'object' && entry !== null) ? entry.ts : entry;
            const pushedRev = (typeof entry === 'object' && entry !== null) ? entry.rev : undefined;
            const currentTs = toUpdatedTs(item.updated_at);
            const currentRev = item._rev;

            let isModifiedInFlight = false;
            if (pushedRev !== undefined && currentRev !== undefined) {
                isModifiedInFlight = currentRev > pushedRev;
            } else {
                isModifiedInFlight = currentTs > pushedTs;
            }

            if (!isModifiedInFlight) {
                item._dirty = false;
                changed = true;
            }
        }
    }
    return changed;
}

// ── 同步冲突保护：base 记录上次成功同步的云端版本，冲突时不覆盖本地 ──
const SYNC_BASES_KEY = 'gardenSyncBases';
const SYNC_CONFLICT_KEY = 'gardenSyncConflicts';
const SYNC_HISTORY_KEY = 'gardenSyncHistory';
const SYNC_CONFLICT_MAX = 30;
const SYNC_HISTORY_MAX = 30;
export const RESOURCE_LABELS = { weeklies: '周记', notes: '笔记', bookmarks: '收藏', prompts: '提示词', feeds: '随手记' };
const RESOURCE_FIELDS = {
    weeklies: ['category', 'title', 'summary', 'date', 'cover', 'weeklyData', 'content', 'annotations'],
    notes: ['title', 'content', 'date', 'annotations'],
    bookmarks: ['type', 'title', 'url', 'description', 'image'],
    prompts: ['title', 'project', 'scene', 'content', 'description', 'tags', 'is_pinned'],
    feeds: ['content', 'type', 'media_url', 'summary', 'tags']
};

function stableStringify(value) {
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
    }
    return JSON.stringify(value === undefined ? null : value);
}

function fnv1a(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
}

/** 只对用户可编辑字段做稳定指纹，忽略 _dirty/updated_at 等同步噪音。 */
function signatureValue(resource, item, field) {
    if (resource === 'bookmarks' && field === 'description') return item.description ?? item.desc ?? '';
    if (resource === 'feeds' && field === 'media_url') return item.media_url ?? item.mediaUrl ?? '';
    if (field === 'is_pinned') return item.is_pinned ? 1 : 0;
    if (field === 'cover' || field === 'image') return item[field] || '';
    return item[field] === undefined ? null : item[field];
}
export function syncSignature(resource, item) {
    if (!item) return '';
    const fields = RESOURCE_FIELDS[resource] || [];
    const text = fields.map((field) => JSON.stringify(field) + ':' + stableStringify(signatureValue(resource, item, field))).join('|');
    return fnv1a(text) + ':' + text.length;
}

let syncBasesCache = null;
let syncBasesCacheKey = '';
function syncBasesStore() {
    const key = getLocalKey(SYNC_BASES_KEY);
    if (syncBasesCache === null || syncBasesCacheKey !== key) {
        syncBasesCacheKey = key;
        try { syncBasesCache = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (_) { syncBasesCache = {}; }
    }
    return syncBasesCache;
}
function persistSyncBases() {
    try { localStorage.setItem(syncBasesCacheKey || getLocalKey(SYNC_BASES_KEY), JSON.stringify(syncBasesStore())); } catch (_) { /* audit-ignore: intentional-fallback 隐私模式或存储超限忽略 */ }
}
function syncBaseKey(resource, id) { return resource + ':' + String(id); }
export function getSyncBase(resource, id) {
    if (id == null) return null;
    return syncBasesStore()[syncBaseKey(resource, id)] || null;
}
function writeSyncBase(resource, item, updatedAt) {
    if (!item || item.id == null) return false;
    const ts = updatedAt || item.updated_at || item.updatedAt || null;
    if (!ts) return false;
    syncBasesStore()[syncBaseKey(resource, item.id)] = { updated_at: ts, signature: syncSignature(resource, item) };
    return true;
}
export function rememberSyncBase(resource, item, updatedAt) {
    if (writeSyncBase(resource, item, updatedAt)) persistSyncBases();
}
export function forgetSyncBase(resource, id) {
    const bases = syncBasesStore();
    const key = syncBaseKey(resource, id);
    if (bases[key]) { delete bases[key]; persistSyncBases(); }
}
function rememberCloudBases(resource, apiList, protectKeys) {
    if (!Array.isArray(apiList) || !resource) return;
    let changed = false;
    for (const item of apiList) {
        if (!item || item.id == null || item.is_deleted) continue;
        if (protectKeys && protectKeys.has(String(item.id))) continue;
        if (writeSyncBase(resource, item)) changed = true;
    }
    if (changed) persistSyncBases();
}

function readStoredList(key) {
    try {
        const value = JSON.parse(localStorage.getItem(getLocalKey(key)) || '[]');
        return Array.isArray(value) ? value : [];
    } catch (_) { return []; }
}
const SYNC_STORAGE_MAX_CHARS = 1500000;
function saveStoredList(key, list, max) {
    const copy = list.slice(0, max);
    let text = JSON.stringify(copy);
    // 冲突快照含完整正文，不能让 localStorage 一次写入直接撞配额；超限时丢最旧的快照。
    while (text.length > SYNC_STORAGE_MAX_CHARS && copy.length > 1) {
        copy.pop();
        text = JSON.stringify(copy);
    }
    try { localStorage.setItem(getLocalKey(key), text); } catch (_) { /* audit-ignore: intentional-fallback 配额极端超限降级 */ }
}

export function getSyncConflicts() { return readStoredList(SYNC_CONFLICT_KEY); }
export function getSyncHistory() { return readStoredList(SYNC_HISTORY_KEY); }

let onConflictsChanged = null;
export function setSyncConflictsChangeHandler(fn) {
    onConflictsChanged = typeof fn === 'function' ? fn : null;
}

export function conflictIdentity(conflict) { return conflict.resource + ':' + String(conflict.id); }
function persistSyncConflicts(list) { saveStoredList(SYNC_CONFLICT_KEY, list, SYNC_CONFLICT_MAX); onConflictsChanged?.(); }
export function archiveConflictSnapshot(conflict, choice, keep) {
    if (!conflict) return;
    const history = readStoredList(SYNC_HISTORY_KEY);
    history.unshift({
        at: getEast8Time(), resource: conflict.resource, id: conflict.id,
        label: RESOURCE_LABELS[conflict.resource] || conflict.resource,
        choice, version: keep || null
    });
    saveStoredList(SYNC_HISTORY_KEY, history, SYNC_HISTORY_MAX);
}
export function addSyncConflict(resource, local, cloud) {
    if (!local || local.id == null) return;
    const list = getSyncConflicts();
    const key = conflictIdentity({ resource, id: local.id });
    const next = list.filter((entry) => conflictIdentity(entry) !== key);
    next.unshift({ resource, id: local.id, local, cloud, detectedAt: getEast8Time() });
    persistSyncConflicts(next);
}
export function removeSyncConflict(resource, id) {
    persistSyncConflicts(getSyncConflicts().filter((entry) => conflictIdentity(entry) !== resource + ':' + String(id)));
}

export function mergeDataLists(localList, apiList, options = {}) {
    if (!Array.isArray(localList)) localList = [];
    if (!Array.isArray(apiList)) apiList = [];
    const protectKeys = options?.protectKeys || new Set();
    const resource = typeof options === 'string' ? options : (options?.resource || '');

    const pendingItems = getPendingDeletedItems();
    const tombstones = getDeletedIds();
    const isDeleted = (id) => isTombstoned(id, resource, tombstones, pendingItems);
    const map = new Map();

    for (const item of apiList) {
        if (item && item.id != null && !isDeleted(item.id)) {
            map.set(String(item.id), item);
        }
    }

    for (const item of localList) {
        if (!item || item.id == null || isDeleted(item.id)) continue;
        const key = String(item.id);
        if (!map.has(key)) {
            map.set(key, item);
            continue;
        }
        const cloud = map.get(key);
        if (protectKeys.has(key)) { map.set(key, item); continue; }
        const localTs = toUpdatedTs(item.updated_at || item.updatedAt);
        const cloudTs = toUpdatedTs(cloud.updated_at || cloud.updatedAt);
        if (localTs > cloudTs || (localTs === cloudTs && item._dirty)) {
            map.set(key, item);
        }
    }

    return Array.from(map.values()).sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
}

export function processApiSyncResult(localList, apiData, isIncremental = false, resource = '') {
    if (!Array.isArray(apiData)) return { merged: localList || [], needsUpload: false, conflicts: 0 };
    const syncedIds = getSyncedIds();
    const validApiData = apiData.filter(item => !item.is_deleted);
    const allCloudMap = new Map(apiData.filter((item) => item && item.id != null).map((item) => [String(item.id), item]));
    const protectKeys = new Set();
    const localMap = new Map((localList || []).filter((item) => item && item.id != null).map((item) => [String(item.id), item]));
    let conflicts = 0;

    // 云端已变 + 本地有未推送改动 = 冲突；此时本地版本优先保留，绝不静默覆盖。
    if (resource) {
        for (const [key, local] of localMap) {
            if (!local._dirty) continue;
            const cloud = allCloudMap.get(key);
            if (!cloud) continue;
            // 初始占位模版保护：云端仍是未修改的默认模版时，本地的任何编辑属于用户创作，绝非并发冲突
            if (resource === 'weeklies' && Number(key) === 1 && (cloud.title === '2023-W42: 记忆切片' || !cloud.title)) {
                continue;
            }
            if (resource === 'notes' && (Number(key) === 101 || Number(key) === 102) && (cloud.title === '下周购物清单' || cloud.title === '零碎灵感')) {
                continue;
            }
            if (cloud.is_deleted) {
                removeDeletedId(local.id, resource);
                protectKeys.add(key);
                addSyncConflict(resource, local, cloud);
                conflicts++;
                continue;
            }
            const base = getSyncBase(resource, local.id);
            const localSig = syncSignature(resource, local);
            const cloudSig = syncSignature(resource, cloud);
            if (localSig === cloudSig) {
                // 内容其实相同（例如两端做了同样修改），直接采纳云端时间作为新基线。
                rememberSyncBase(resource, cloud);
                continue;
            }
            const cloudChanged = base
                ? (String(cloud.updated_at || cloud.updatedAt) !== String(base.updated_at) || cloudSig !== base.signature)
                : true; // 没有基线时，只要两边内容不同就保守判冲突，宁可多问一次也不静默覆盖
            if (cloudChanged) {
                protectKeys.add(key);
                addSyncConflict(resource, local, cloud);
                conflicts++;
            }
        }
    }

    const apiIds = apiData.map(item => String(item.id));
    if (!isIncremental) {
        addSyncedIds(apiIds);
    } else {
        const newSynced = new Set([...syncedIds, ...apiIds]);
        addSyncedIds(Array.from(newSynced));
    }

    // Soft-delete tombstones from cloud → remember locally so we don't re-upload.
    // 本地仍有未推送改动时不吞掉它：冲突条目会先把它保留在冲突中心。
    for (const item of apiData) {
        if (item && item.is_deleted && item.id != null && !protectKeys.has(String(item.id))) {
            addDeletedId(item.id, resource);
        }
    }

    // 云端确认存活的数据（validApiData），只要不是本地正在排队待删（pendingDeleted），必须清理本地残留的墓碑标记
    const pendingDeletedSet = new Set(getPendingDeletedItems().filter(e => !resource || e.resource === resource).map(e => String(e.id)));
    for (const item of validApiData) {
        if (item && item.id != null && !pendingDeletedSet.has(String(item.id))) {
            removeDeletedId(item.id, resource);
        }
    }

    const tombstones = getDeletedIds();
    const pendingItems = getPendingDeletedItems();

    const activeLocal = (localList || []).filter(item => {
        if (!item || item.id == null) return false;
        const strId = String(item.id);
        if (isTombstoned(strId, resource, tombstones, pendingItems)) return false;
        const cloudItem = apiData.find(a => String(a.id) === strId);
        if (cloudItem && cloudItem.is_deleted && !protectKeys.has(strId)) return false;
        if (item._dirty) return true;
        if (!isIncremental && syncedIds.includes(strId) && !apiIds.includes(strId)) return false;
        return true;
    });

    const merged = mergeDataLists(activeLocal, validApiData, { protectKeys, resource });
    if (resource) rememberCloudBases(resource, validApiData, protectKeys);

    const needsUpload = activeLocal.some(item => {
        if (!item._dirty || protectKeys.has(String(item.id))) return false;
        const cloud = validApiData.find(a => String(a.id) === String(item.id));
        if (!cloud) return true;
        return toUpdatedTs(item.updated_at) >= toUpdatedTs(cloud.updated_at);
    });

    return { merged, needsUpload, conflicts };
}
