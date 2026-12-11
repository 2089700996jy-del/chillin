/** Pure TXT reader core: decoding, chapter parsing, progress & cloud book merge logic (zero DOM). */
/**
 * 文本解码：优先严格尝试 UTF-8，遇到非法字节时平滑降级至 GBK
 */
export function decodeBuffer(buf) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch (_) { /* audit-ignore: intentional-fallback UTF-8 严格解码失败，尝试 GBK */ }
    try {
        const text = new TextDecoder('gbk').decode(buf);
        if ((text.match(/[\u4e00-\u9fa5]/g) || []).length > 0) return text;
    } catch (_) { /* audit-ignore: intentional-fallback GBK 解码失败，最终降级有损 UTF-8 */ }
    return new TextDecoder('utf-8', { fatal: false }).decode(buf);
}

/**
 * 把本机已存的章节重组成一份可用于补传的正文。
 *
 * 背景：导入时原文没有被保留（只存了切好章的正文），所以早年导入的书要补传到云端，
 * 只能按「章名 + 该章正文」拼回去。每章开头保留章名行，保证换设备下载后仍能被
 * 阅读器识别成同样多的章节。
 */
export function rebuildBookText(chapters) {
    if (!Array.isArray(chapters) || !chapters.length) return '';
    const sorted = chapters
        .slice()
        .sort((a, b) => ((a && a.index) || 0) - ((b && b.index) || 0));
    const result = sorted
        .map((ch, idx, arr) => {
            const title = ch && ch.title ? String(ch.title).trim() : '';
            const body = ch && ch.content ? String(ch.content) : '';
            let prefix = '';
            if (ch && ch.volumeTitle) {
                const isFirstOfVolume = !arr.slice(0, idx).some(other => other && other.volumeTitle === ch.volumeTitle);
                if (isFirstOfVolume && !title.includes(ch.volumeTitle)) {
                    prefix = ch.volumeTitle + '\n';
                }
            }
            return prefix + (title ? title + '\n' + body : body);
        })
        .join('\n');
    return result.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/** 解析云端或本地时间（支持毫秒时间戳、YYYY-MM-DD HH:MM:SS 东八区时间、ISO 时间） */
export function parseReaderTimestampMs(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : 0;
    const str = String(raw == null ? '' : raw).trim();
    if (!str) return 0;
    if (/^\d+$/.test(str)) {
        const num = Number(str);
        return Number.isFinite(num) && num > 0 ? num : 0;
    }
    const cstMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
    if (cstMatch) {
        return Date.UTC(+cstMatch[1], +cstMatch[2] - 1, +cstMatch[3], +cstMatch[4] - 8, +cstMatch[5], +cstMatch[6]);
    }
    const parsed = Date.parse(str);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** 云端进度行的写入时间（毫秒）：新行用 client_ts，历史行退化解析东八区的 updated_at */
export function cloudProgressTs(row) {
    const ts = Number(row && row.client_ts);
    if (Number.isFinite(ts) && ts > 0) return ts;
    return parseReaderTimestampMs(row && row.updated_at);
}

/** 判断是否应当采纳云端进度 */
export function shouldAcceptCloudProgress(local, cloud) {
    if (!cloud) return false;
    const localIdx = Number(local ? local.chapterIdx : 0) || 0;
    const localPct = Number(local ? local.scrollPct : 0) || 0;
    const localTs = Number((local && local.timestamp) || 0);
    const remoteIdx = Number(cloud.chapter_index || 0);
    const remotePct = Number(cloud.scroll_percentage || 0);
    const remoteTs = cloudProgressTs(cloud);

    const isFreshLocal = !local || !localTs;
    if (isFreshLocal) {
        // 本机未读过或无时间戳：只要云端有进度即采纳
        return remoteIdx > 0 || remotePct > 0;
    }

    const remoteAhead = remoteIdx > localIdx
        || (remoteIdx === localIdx && remotePct > localPct + 5);

    // 云端时间戳比本地更新：采纳
    if (remoteTs > localTs) return true;

    // 老数据无 client_ts (remoteTs === 0)，按「绝不往回带」原则，位置更靠前才采纳
    if (remoteTs === 0 && remoteAhead) return true;

    // 时间戳相等或微小时间差内，位置更靠前者胜
    if (remoteTs >= localTs && remoteAhead) return true;

    return false;
}

/** 判断是否应当将本地进度回推至云端 */
export function shouldPushLocalProgress(local, cloud) {
    if (!local) return false;
    const localIdx = Number(local.chapterIdx || 0);
    const localPct = Number(local.scrollPct || 0);
    const localTs = Number(local.timestamp || 0);
    if (!localTs) return false;
    if (!cloud) return true;

    const remoteIdx = Number(cloud.chapter_index || 0);
    const remotePct = Number(cloud.scroll_percentage || 0);
    const remoteTs = cloudProgressTs(cloud);

    // 本地时间戳严格更新：回推云端（无论是向后阅读还是向前翻看）
    if (localTs > remoteTs) return true;

    // 时间戳相等或无远端时间戳时，位置更靠前者胜
    const localAhead = localIdx > remoteIdx
        || (localIdx === remoteIdx && localPct > remotePct + 5);
    if (localTs >= remoteTs && localAhead) return true;

    return false;
}

/** 根据章节标题与保底索引，智能对齐章节索引（防止不同分卷/版本章节号偏移几页） */
export function findChapterIndexByTitle(chapterMetas, cloudChapterTitle, fallbackIndex) {
    if (!chapterMetas || !chapterMetas.length) return 0;
    const numFallback = Number(fallbackIndex);
    const validFallback = (!isNaN(numFallback) && numFallback >= 0)
        ? Math.min(Math.floor(numFallback), chapterMetas.length - 1)
        : 0;

    if (!cloudChapterTitle || typeof cloudChapterTitle !== 'string') {
        return validFallback;
    }
    const cleanCloudTitle = cloudChapterTitle.trim();
    if (!cleanCloudTitle) return validFallback;

    // 1. 严格全名匹配
    const exact = chapterMetas.findIndex(ch => ch && ch.title && ch.title.trim() === cleanCloudTitle);
    if (exact !== -1) return exact;

    // 2. 忽略空白与常见中括号/符号匹配
    const simplify = (str) => (str || '').replace(/[\s《》【】\[\]（）()第章节回卷部集篇：:·-]/g, '');
    const simpleCloud = simplify(cleanCloudTitle);
    if (simpleCloud.length >= 2) {
        const simpleMatch = chapterMetas.findIndex(ch => simplify(ch && ch.title) === simpleCloud);
        if (simpleMatch !== -1) return simpleMatch;
    }

    // 3. 保底使用有效索引（安全夹紧在 0 ~ chapterMetas.length - 1 之间）
    return validFallback;
}

/** 根据书籍信息在云端进度列表中匹配对应记录（支持精确 bookKey 与书名模糊对齐） */
export function findCloudProgressForBook(cloudList, book) {
    if (!Array.isArray(cloudList) || !cloudList.length || !book) return null;
    const exactKey = book.bookKey || `${(book.title || '').trim().toLowerCase()}::${book.totalChapters || 0}`;
    const match = cloudList.find(p => p.book_key === exactKey);
    if (match) return match;

    const bookTitle = (book.title || '').trim().toLowerCase();
    if (!bookTitle) return null;

    return cloudList.find(p => {
        if (p.book_title && p.book_title.trim().toLowerCase() === bookTitle) return true;
        if (p.book_key) {
            const idx = p.book_key.indexOf('::');
            const pTitle = idx > -1 ? p.book_key.slice(0, idx).trim().toLowerCase() : p.book_key.trim().toLowerCase();
            return pTitle === bookTitle;
        }
        return false;
    }) || null;
}

/** 为本地书籍匹配云端书目：优先精确匹配 book_key，其次按书名匹配最新一条（支持修改后总章数变化） */
export function findMatchingCloudBook(localBook, cloudList) {
    if (!localBook || !Array.isArray(cloudList) || !cloudList.length) return null;
    const active = cloudList.filter((cb) => cb && !cb.is_deleted);
    if (!active.length) return null;

    const exactKey = localBook.bookKey || `${(localBook.title || '').trim().toLowerCase()}::${localBook.totalChapters || 0}`;
    const exact = active.find((cb) => cb.book_key === exactKey);
    if (exact) return exact;

    const normTitle = (t) => String(t || '').trim().toLowerCase().replace(/^[《「『]+|[》」』]+$/g, '');
    const localTitle = normTitle(localBook.title);
    if (!localTitle) return null;

    const candidates = active.filter((cb) => normTitle(cb.title) === localTitle);
    if (!candidates.length) return null;
    candidates.sort((a, b) => parseReaderTimestampMs(b.updated_at) - parseReaderTimestampMs(a.updated_at));
    return candidates[0];
}

/** 比对云端书目的 updated_at / size / total_chapters，判断云端是否存在更新版本 */
export function isCloudBookNewer(localBook, cloudBook) {
    if (!localBook || !cloudBook || cloudBook.is_deleted) return false;

    const remoteSize = Number(cloudBook.size || 0);
    const localSize = Number(localBook.cloudSize || 0);
    if (remoteSize > 0 && localSize > 0 && remoteSize !== localSize) {
        return true;
    }

    const remoteTs = parseReaderTimestampMs(cloudBook.updated_at);
    const localCloudTs = parseReaderTimestampMs(localBook.cloudUpdatedAt);
    const remoteChapters = Number(cloudBook.total_chapters || 0);
    const localChapters = Number(localBook.totalChapters || 0);
    const syncedCloudChapters = Number(localBook.syncedCloudChapters || 0);

    if (localCloudTs > 0) {
        if (remoteTs > localCloudTs) return true;
        // 已拉取过该时间点/大小一致的云端快照：即使新版切章规则算出的本地章数与历史 D1 元数据不同，也不再循环提示更新
        if (remoteTs > 0 && remoteTs <= localCloudTs && syncedCloudChapters > 0 && syncedCloudChapters === remoteChapters) {
            return false;
        }
        if (remoteChapters > 0 && localChapters > 0 && remoteChapters !== localChapters) {
            return true;
        }
        return false;
    }

    if (remoteChapters > 0 && localChapters > 0 && remoteChapters !== localChapters) {
        return true;
    }

    // 历史本地副本尚未记录 cloudUpdatedAt/cloudSize：若云端更新时间明显晚于本地创建时间（>60秒），判定云端有更新
    const localCreated = parseReaderTimestampMs(localBook.createdAt);
    if (remoteTs > 0 && localCreated > 0 && remoteTs > localCreated + 60000) {
        return true;
    }

    return false;
}

/** 替换本地书籍或重新切章后，按原章节标题对齐并迁移阅读进度 */
export function computeMigratedProgress(oldProgress, oldChapters, newChapters) {
    if (!oldProgress || !Array.isArray(newChapters) || !newChapters.length) return null;
    const oldIdx = Math.max(0, Math.floor(Number(oldProgress.chapterIdx) || 0));
    const oldCh = Array.isArray(oldChapters) ? oldChapters[oldIdx] : null;
    const oldTitle = (oldCh && oldCh.title) ? String(oldCh.title) : '';
    const nextIdx = findChapterIndexByTitle(newChapters, oldTitle, oldIdx);
    return {
        chapterIdx: nextIdx,
        scrollPct: Number(oldProgress.scrollPct) || 0,
        timestamp: Number(oldProgress.timestamp) || Date.now()
    };
}

// ── Parser ──
export const reVolume = /^(?:【\s*)?(?:第[一二三四五六七八九十百千万零\d\s]+[卷部]|卷[一二三四五六七八九十\d\s]+|分卷[一二三四五六七八九十\d\s]*)(?:\s*】)?(?:\s*[:：\s]\s*([^\n]{0,40}))?$/i;
export const reChapter = /^(?:【\s*)?(?:第[一二三四五六七八九十百千万零\d\s]+[章节回折集篇]|Chapter\s*\d+|CHAPTER\s*\d+)(?:\s*】)?(?:\s+[^\n]*)?$/i;
export const reSpecial = /^(?:【\s*)?(?:序章|序言|引子|楔子|尾声|后记|番外\s*[^\n]*|番外篇\s*[^\n]*|终章|结语)(?:\s*】)?(?:\s+[^\n]*)?$/i;
// 只用句号、分号排除整段正文；保留章节标题里常见的引号、问号、叹号、括号、逗号、破折号等
export const prosePunctuation = /[。；]/;

export function parseChapters(text) {
    if (!text || typeof text !== 'string') return [];
    // 统一换行符为 LF，避免 CRLF/LF 混合导致跨端 charPos 偏移计算不准
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');

    const markers = [];
    let currentVolume = null;
    let volumeIndex = -1;
    let detectedVolumes = 0;
    let charPos = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        const lineLen = lines[i].length + (i < lines.length - 1 ? 1 : 0);

        if (!line) {
            charPos += lineLen;
            continue;
        }

        // 排除正文段落（含句末/分句标点或单行过长）
        const isProse = prosePunctuation.test(line) || line.length > 50;

        if (!isProse) {
            if (reVolume.test(line)) {
                volumeIndex++;
                detectedVolumes++;
                currentVolume = {
                    title: line,
                    volumeIndex: volumeIndex,
                    charStart: charPos
                };
                charPos += lineLen;
                continue;
            }

            if (reChapter.test(line) || reSpecial.test(line)) {
                markers.push({
                    lineIdx: i,
                    charStart: charPos,
                    title: line,
                    volumeTitle: currentVolume ? currentVolume.title : '',
                    volumeIndex: currentVolume ? currentVolume.volumeIndex : -1,
                    volumeStart: (currentVolume && currentVolume.volumeIndex === volumeIndex) ? currentVolume.charStart : null
                });
                charPos += lineLen;
                continue;
            }
        }

        charPos += lineLen;
    }

    if (!markers.length) {
        return [{
            title: '全文',
            groupIndex: 0,
            groupTitle: '全文',
            volumeTitle: '',
            charStart: 0,
            charEnd: normalized.length
        }];
    }

    const hasMultiVolumes = detectedVolumes >= 2;
    const chapters = [];

    // 若第一章/卷之前存在前言或作者说明，单独切为序幕章节，避免正文首段丢失
    const firstEffectiveStart = (markers[0].volumeStart !== null && markers[0].volumeStart !== undefined)
        ? markers[0].volumeStart
        : markers[0].charStart;

    if (firstEffectiveStart > 0) {
        const preambleText = normalized.slice(0, firstEffectiveStart).trim();
        if (preambleText.length > 20) {
            chapters.push({
                title: '前言 / 序幕',
                volumeTitle: '',
                groupIndex: 0,
                groupTitle: hasMultiVolumes ? '序幕' : '第 1 - 100 章',
                charStart: 0,
                charEnd: firstEffectiveStart
            });
        }
    }

    for (let i = 0; i < markers.length; i++) {
        const m = markers[i];
        const nextM = markers[i + 1];
        let charEnd;
        if (nextM) {
            // 如果下一章进入了新分卷，上一章在此分卷起始处结束，防止分卷标题漏进上一章末尾
            if (nextM.volumeStart !== null && nextM.volumeStart !== undefined && nextM.volumeIndex !== m.volumeIndex) {
                charEnd = nextM.volumeStart;
            } else {
                charEnd = nextM.charStart;
            }
        } else {
            charEnd = normalized.length;
        }

        let groupIdx;
        let groupTitle;

        if (hasMultiVolumes && m.volumeIndex >= 0) {
            groupIdx = m.volumeIndex;
            groupTitle = m.volumeTitle;
        } else {
            const batchIdx = chapters.length;
            groupIdx = Math.floor(batchIdx / 100);
            const startNum = groupIdx * 100 + 1;
            const endNum = startNum + 99;
            groupTitle = `第 ${startNum} - ${endNum} 章`;
        }

        chapters.push({
            title: m.title,
            volumeTitle: m.volumeTitle,
            groupIndex: groupIdx,
            groupTitle: groupTitle,
            charStart: m.charStart,
            charEnd: charEnd
        });
    }

    return chapters;
}

let lastRawText = null;
let lastNormalizedText = null;

export function extractChapterContent(text, ch) {
    if (!text || !ch) return '';
    let src = text;
    if (text === lastRawText) {
        src = lastNormalizedText;
    } else if (text === lastNormalizedText) {
        src = text;
    } else if (text.indexOf('\r') !== -1) {
        lastRawText = text;
        lastNormalizedText = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        src = lastNormalizedText;
    } else {
        lastNormalizedText = text;
        src = text;
    }

    let content = src.slice(ch.charStart, ch.charEnd);
    content = content.replace(/[\r\n]+$/, '');
    const firstLineEnd = content.indexOf('\n');
    if (firstLineEnd > -1) {
        let firstLine = content.slice(0, firstLineEnd);
        if (firstLine.endsWith('\r')) firstLine = firstLine.slice(0, -1);
        if (firstLine.trim() === ch.title) {
            content = content.slice(firstLineEnd + 1);
        }
    }
    content = content.replace(/^[\r\n]+/, '').replace(/[\r\n]+$/, '');
    return content;
}
