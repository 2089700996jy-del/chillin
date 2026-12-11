import { moderateText } from '../ai/llm.js';
import { extractClawImageItems, downloadClawImage, storeClawImage, sniffImageMagic } from './bot-media.js';
import {
    saveChatTurn, savePendingMedia, readPendingMedia, parsePendingImageBatch,
    PENDING_CONFIRM_HINT, PENDING_IMAGE_BATCH_MAX_ITEMS
} from './bot-memory.js';

// ── Vision helpers (merged from bot-vision.js) ──
/**
 * Bot 看图（Vision）：快速识图 / 深度看图两种模式。
 *
 * 快速识图（默认）：一张图一句自然口语，最多 120 字；多图逐张看，尽量不拖慢回信。
 * 深度看图：用户带问题（表格、图表、截图、共同问题、对比、关系……）时，把所有图一起交给模型，
 * 让它先回答再给依据；没把握就说不确定，绝不编造。
 *
 * 安全边界不变：没有密钥、模型报错、超时、内容安全拦截一律返回空串——
 * 存图与回复绝不受影响；日志只记状态，不记图片正文。
 */


const VISION_TIMEOUT_MS = 8000;
const VISION_DEEP_TIMEOUT_MS = 20000;
const VISION_MAX_TOKENS = 120; // 单图快速描述 ≤40 字，留一倍余量即可：少生成一点就快一点
const VISION_DEEP_MAX_TOKENS = 1200;
const VISION_PROMPT = '你是用户的朋友，刚看到这张图。用一句自然口语的中文说出图里最具体的东西（谁或什么、在做什么、什么氛围），'
    + '像随口聊到那样；只说你看到的，别猜是谁的、别用「你家」「你的」这类归属说法；不要罗列，不要用「这张图」「画面中」这类话，是截图就点出是什么应用、在讲什么；不超过 40 字，只输出这一句。';
const VISION_DEEP_PROMPT = '你是用户的朋友，用户发来几张图并问了一个问题。先直接回答用户的问题，再给关键依据；'
    + '如果图里有表格，按行列读出关键数字和异常；如果是图表，说明趋势、对比和可能的异常；'
    + '如果是多张截图，指出它们的共同点、差异、前后关系或共同问题。'
    + '只依据图里能看到的，不确定就直说不确定，绝不编造数字、人名或结论；用中文口语，条理清楚，不要复述「这张图/画面中」，不超过 600 字。';
const MAX_DESC_CHARS = 120;
const MAX_FAST_MULTI_CHARS = 600;
const MAX_DEEP_CHARS = 1200;
const MAX_VISION_IMAGES = 6;

export const MAX_TOTAL_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB 多图总上限（防 Worker 128MB OOM）
export const MAX_SINGLE_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB 单图视觉上限

/** 多图总尺寸上限预算过滤：防多图转 Base64 内存膨胀突破 Worker 128MB 物理上限 */
export function filterImagesWithinBudget(images) {
    const list = (Array.isArray(images) ? images : [])
        .filter(image => image && image.bytes && image.mime)
        .slice(0, MAX_VISION_IMAGES);
    let totalBytes = 0;
    const kept = [];
    for (const img of list) {
        const size = img.bytes.byteLength || img.bytes.length || 0;
        if (size > MAX_SINGLE_IMAGE_BYTES) {
            console.warn(`[bot-vision] 单图过大 (${size} 字节 > ${MAX_SINGLE_IMAGE_BYTES})，跳过该图视觉转换`);
            continue;
        }
        if (totalBytes + size > MAX_TOTAL_IMAGE_BYTES) {
            console.warn(`[bot-vision] 多图总尺寸达到上限 (${totalBytes + size} 字节 > ${MAX_TOTAL_IMAGE_BYTES})，截断后续图片视觉分析`);
            break;
        }
        totalBytes += size;
        kept.push(img);
    }
    return kept;
}

/** 字节 → base64（分块 fromCharCode，避免大图撑爆调用栈） */
function bytesToBase64(bytes) {
    if (!bytes) return '';
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let bin = '';
    const CHUNK = 8192;
    for (let i = 0; i < u8.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
    }
    return btoa(bin);
}

/**
 * 是否值得走深度看图。只做确定性关键词判断，不额外调模型：
 * 「分析/表格/图表/截图/共同/关系/对比/解释…」直接深度；普通问句带图也深度；
 * 「快速/简单/大概」明确要求快时仍走快速。
 */
export function isDeepVisionQuestion(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    if (/^(?:快速|简单|大概|粗略)(?:看|说|描述|讲)/.test(s)) return false;
    if (/(仔细|认真|深入|深度|分析|解读|解释|读懂|读一下|看一下|看看|对比|比较|区别|差异|共同|关系|关联|表格|图表|数据|截图|总结|梳理|问题|哪里|为什么|怎么|如何|哪张|这几张|这些图|图中|图里)/.test(s)) return true;
    return /[?？]/.test(s) && /(图|照片|截图|这张|这几张)/.test(s);
}

function buildContent(images, prompt) {
    const budgeted = filterImagesWithinBudget(images);
    const content = [{ type: 'text', text: prompt }];
    budgeted.forEach((image, i) => {
        if (budgeted.length > 1) content.push({ type: 'text', text: '第' + (i + 1) + '张：' });
        content.push({
            type: 'image_url',
            image_url: { url: 'data:' + image.mime + ';base64,' + bytesToBase64(image.bytes) }
        });
    });
    return content;
}

/**
 * 看图统一入口。
 * @param {object} env
 * @param {Array<{bytes: Uint8Array, mime: string}>} images
 * @param {{mode?: 'fast'|'deep', question?: string, fetchImpl?: Function, timeoutMs?: number}} options
 * @returns {Promise<string>} 失败一律空串
 */
export async function analyzeClawImages(env, images, options = {}) {
    const list = filterImagesWithinBudget(images);
    if (!list.length) return '';
    const apiKey = (env && (env.VISION_API_KEY || env.LLM_API_KEY)) || '';
    if (!apiKey) return '';
    const question = String(options.question || '').trim();
    const deep = options.mode === 'deep' || isDeepVisionQuestion(question);
    // 快速多图：逐张并行看，回信最多等最慢的一张；深度多图：一次带上全部图，模型能比较关系。
    if (!deep && list.length > 1) {
        const parts = await Promise.all(list.map(image => analyzeClawImages(env, [image], {
            mode: 'fast',
            fetchImpl: options.fetchImpl
        })));
        return parts.filter(Boolean).map((part, i) => (i + 1) + '. ' + part).join('\n').slice(0, MAX_FAST_MULTI_CHARS);
    }
    const base = String((env && (env.VISION_API_BASE || env.LLM_API_BASE)) || 'https://api.deepseek.com/v1').replace(/\/$/, '');
    const model = String((env && env.VISION_MODEL) || 'deepseek-flash');
    const timeout = Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : (Number(env && env.VISION_TIMEOUT_MS) > 0 ? Number(env.VISION_TIMEOUT_MS) : (deep ? VISION_DEEP_TIMEOUT_MS : VISION_TIMEOUT_MS));
    const signal = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(timeout) : undefined;
    const prompt = deep
        ? VISION_DEEP_PROMPT + (question ? '\n用户的问题：' + question : '')
        : VISION_PROMPT;
    const maxChars = deep ? MAX_DEEP_CHARS : (list.length > 1 ? MAX_FAST_MULTI_CHARS : MAX_DESC_CHARS);
    try {
        const res = await (options.fetchImpl || fetch)(base + '/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
            body: JSON.stringify({
                model,
                temperature: deep ? 0.3 : 0.2,
                // 看图不思考：thinking 会拖慢超时窗口，也会让 temperature 失效
                thinking: { type: 'disabled' },
                max_tokens: deep ? VISION_DEEP_MAX_TOKENS : (list.length > 1 ? VISION_MAX_TOKENS * list.length : VISION_MAX_TOKENS),
                messages: [{ role: 'user', content: buildContent(list, prompt) }]
            }),
            signal
        });
        if (!res || !res.ok) {
            console.warn('[bot-vision] 图片分析失败 status=' + ((res && res.status) || 0));
            return '';
        }
        const data = await res.json();
        const raw = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        const text = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
        if (!text) return '';
        const verdict = moderateText(text, env);
        if (!verdict.ok) {
            console.warn('[bot-vision] 图片分析未通过内容安全检查，已丢弃');
            return '';
        }
        return verdict.text;
    } catch (err) {
        console.warn('[bot-vision] 图片分析异常: ' + (err && err.message));
        return '';
    }
}

/** 看一眼图片，给一句中文描述；拿不到描述就返回空串（调用方照常存图）。 */
export async function describeClawImageContent(env, bytes, mime, fetchImpl = fetch) {
    if (!bytes || (bytes.byteLength || bytes.length || 0) > MAX_SINGLE_IMAGE_BYTES) return '';
    return analyzeClawImages(env, [{ bytes, mime }], { mode: 'fast', fetchImpl });
}

// ── Multi-image orchestration ──
/**
 * 微信多图编排：一条消息多张图、连续图片批次、深度看图问答。
 *
 * 和 bot-media.js 的分工：
 *   bot-media 只管「拿到图」——识别 item、下载、解密、魔数嗅探、写 R2；
 *   本模块只管「怎么理解、怎么回、怎么暂存」——快速/深度两种模式、多图合并、待存批次。
 *
 * 默认快速识图：一张图一句短描述；多图逐张并行看，回信只等最慢的一张。
 * 用户带问题（表格/图表/截图/共同问题/对比/关系）时才走深度看图，把所有图一起交给模型。
 * 所有图片仍只暂存：回「记录」才写进随手记，未确认前绝不落业务表。
 */


const MAX_CAPTION_CHARS = 2000;
const MAX_IMAGES = PENDING_IMAGE_BATCH_MAX_ITEMS;
const DEFAULT_CONTENT = '来自微信的图片';
const MAX_BATCH_CONTENT_CHARS = 2400;

function clip(text, max) {
    const s = String(text == null ? '' : text).trim();
    return s.length > max ? s.slice(0, max) + '…' : s;
}

function fileIdFromSrc(src) {
    const m = /\/api\/file\/([^/?#]+)/.exec(String(src || ''));
    return m ? m[1] : '';
}

function uniqueCaption(caption, prior) {
    const next = String(caption || '').trim();
    const old = String(prior || '').trim();
    if (!next) return old;
    if (!old || next === old) return next;
    return old + '\n' + next;
}

function buildBatchContent(caption, items) {
    const cap = String(caption || '').trim();
    if (items.length === 1) {
        return [cap, items[0].desc].filter(Boolean).join('\n\n') || DEFAULT_CONTENT;
    }
    const lines = items.map((item, i) => '第' + (i + 1) + '张：' + (item.desc || '这次没看清'));
    return clip([cap, lines.join('\n')].filter(Boolean).join('\n\n'), MAX_BATCH_CONTENT_CHARS);
}

function mergeBatch(prior, current, caption) {
    const seen = new Set();
    const items = [];
    for (const item of [...(prior.items || []), ...current]) {
        if (!item || !item.url) continue;
        const key = item.fileId || item.url;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(item);
    }
    return {
        caption: uniqueCaption(caption, prior.caption),
        items: items.slice(-MAX_IMAGES)
    };
}

function looksImageFollowUp(text) {
    const s = String(text || '').trim();
    if (!s || s.length > 500) return false;
    if (!/(这几张|这两张|这些图|这张图|那几张|那张图|上一张|两张|前面|刚才|截图|图片|照片|图里|图中|表格|图表)/.test(s)) return false;
    return /[?？]|什么|为什么|怎么|如何|哪里|共同|问题|分析|解释|对比|区别|关系|总结|表格|图表|数据|呢|吗/.test(s);
}

/** 从已上传的 /api/file 地址找回图片字节：优先进 R2，旧数据回退 D1 BLOB。 */
export async function loadStoredImage(env, db, userId, fileId) {
    if (!db || !userId || !fileId) return null;
    try {
        const row = await db.prepare('SELECT mime_type, r2_key, data FROM files WHERE id = ?1 AND user_id = ?2')
            .bind(String(fileId), Number(userId)).first();
        if (!row) return null;
        let bytes = null;
        if (row.r2_key && env && env.MEDIA && typeof env.MEDIA.get === 'function') {
            const obj = await env.MEDIA.get(row.r2_key);
            if (obj && typeof obj.arrayBuffer === 'function') bytes = new Uint8Array(await obj.arrayBuffer());
        }
        if (!bytes && row.data != null) {
            const raw = row.data;
            bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
        }
        if (!bytes || !bytes.byteLength) return null;
        const mime = sniffImageMagic(bytes) || String(row.mime_type || '');
        return mime ? { bytes, mime } : null;
    } catch (err) {
        console.warn('[bot-image] 取回已存图片失败: ' + (err && err.message));
        return null;
    }
}

/** 统一解析「这批图」：优先 media_urls，旧行只有 media_url 时退化成单张。 */
export async function readPendingImages(db, userId) {
    const pending = await readPendingMedia(db, userId);
    if (!pending || pending.summary) return null;
    let batch = parsePendingImageBatch(pending.media_urls);
    if (!batch.items.length && pending.media_url) {
        batch = {
            caption: '',
            items: [{ url: pending.media_url, fileId: fileIdFromSrc(pending.media_url), mime: '', desc: clip(pending.content, 1200) }]
        };
    }
    return batch.items.length ? batch : null;
}

/** 快速多图的回信：逐张编号；单图保持原来「一句话 + 记录提示」的口气。 */
function fastReply(descs) {
    const clean = descs.map(d => String(d || '').trim()).filter(Boolean);
    if (!clean.length) return '图片我收好了，这次没能看清里面是什么。' + PENDING_CONFIRM_HINT;
    if (clean.length === 1) return clean[0] + PENDING_CONFIRM_HINT;
    return '收到 ' + clean.length + ' 张：\n\n' + clean.map((d, i) => (i + 1) + '. ' + d).join('\n') + PENDING_CONFIRM_HINT;
}

/**
 * 图片消息入口。返回给用户的回复；没有图片 item 时返回空串（调用方按普通消息继续）。
 * 多图/连续图都先合进同一个待存批次；未确认前只进 R2 与 bot_pending_media。
 */
export async function handleClawImageMessage(env, db, userId, msg, caption, fetchImpl = fetch) {
    const allItems = extractClawImageItems(msg);
    if (!allItems.length) return '';
    const imageItems = allItems.slice(0, MAX_IMAGES);
    const skipped = allItems.length - imageItems.length;
    const text = clip(caption, MAX_CAPTION_CHARS);
    const downloads = await Promise.all(imageItems.map(async (item) => {
        try { return await downloadClawImage(item, fetchImpl); } catch (err) { return { ok: false, note: 'exception' }; }
    }));
    const usable = downloads
        .map((download, index) => ({ download, index }))
        .filter(entry => entry.download && entry.download.ok);
    if (!usable.length) {
        console.warn('[bot-media] 图片下载失败 count=' + imageItems.length + ' notes=' + downloads.map(d => d && d.note).join(','));
        return imageItems.length > 1
            ? '这几张图我暂时拿不到原图，你换个方式再发一次试试？'
            : '这张图我暂时拿不到原图，你换个方式再发一次试试？';
    }
    const prior = await readPendingImages(db, userId);
    const priorBatch = prior || { caption: '', items: [] };
    const deep = isDeepVisionQuestion(text);
    const refersToBatch = /(这几张|这些图|刚才|前面|上面|几张|上一张|连起来)/.test(text);
    let analysisImages = usable.map(entry => ({ bytes: entry.download.bytes, mime: entry.download.mime }));
    if (deep && refersToBatch && priorBatch.items.length) {
        const old = await Promise.all(priorBatch.items.map(item => loadStoredImage(env, db, userId, item.fileId)));
        const loaded = old.filter(Boolean);
        if (loaded.length) analysisImages = [...loaded, ...analysisImages].slice(-MAX_IMAGES);
    }

    // 多图总视觉内存预算门禁（防 Worker 128MB 物理上限 OOM）：超过 10MB 或单图 >5MB 截断看图描述
    let totalVisionBytes = 0;
    const visionEligible = usable.map(entry => {
        const size = (entry.download && entry.download.bytes && (entry.download.bytes.byteLength || entry.download.bytes.length)) || 0;
        if (size > MAX_SINGLE_IMAGE_BYTES) return false;
        if (totalVisionBytes + size > MAX_TOTAL_IMAGE_BYTES) return false;
        totalVisionBytes += size;
        return true;
    });

    // 存图与看图并行：回信只等较慢的那个；看图失败只是没有描述，绝不阻塞暂存。
    const [stored, analysis] = await Promise.all([
        Promise.all(usable.map(entry => storeClawImage(env, db, userId, entry.download.bytes, entry.download.mime))),
        deep
            ? analyzeClawImages(env, analysisImages, { mode: 'deep', question: text, fetchImpl })
            : Promise.all(usable.map((entry, idx) => visionEligible[idx]
                ? describeClawImageContent(env, entry.download.bytes, entry.download.mime, fetchImpl)
                : Promise.resolve('')))
    ]);
    const unread = imageItems.length - usable.length;
    const current = [];
    let deepDescAssigned = false;
    usable.forEach((entry, i) => {
        const src = stored[i];
        if (!src) return;
        let desc = '';
        if (deep) {
            if (!deepDescAssigned && analysis) { desc = String(analysis); deepDescAssigned = true; }
        } else {
            desc = String((analysis && analysis[i]) || '');
        }
        current.push({
            url: src,
            fileId: fileIdFromSrc(src),
            mime: entry.download.mime,
            desc
        });
    });
    if (!current.length) return '图片收到了，但没存住，稍后再发一次试试？';
    const batch = mergeBatch(priorBatch, current, text);
    const content = buildBatchContent(batch.caption, batch.items);
    const saved = await savePendingMedia(db, userId, batch.items[0].url, content, null, batch);
    if (!saved) return '图片收到了，但没能暂存，稍后再发一次试试？';

    const replaceNotice = (saved && saved.replaced === 'link') ? '（已替换先前待存的链接卡片）\n\n' : '';
    let reply = deep
        ? (analysis
            ? String(analysis) + PENDING_CONFIRM_HINT
            : '我仔细看了这几张，这次没能看清关键内容。' + PENDING_CONFIRM_HINT)
        : fastReply(analysis);
    if (replaceNotice) reply = replaceNotice + reply;
    const notes = [];
    if (skipped) notes.push('一条消息最多看 ' + MAX_IMAGES + ' 张，后面 ' + skipped + ' 张没看');
    if (unread) notes.push('有 ' + unread + ' 张没拿到原图');
    if (notes.length) reply += '\n\n（' + notes.join('；') + '）';
    console.log('[bot-image] 已暂存 userId=' + userId + ' current=' + current.length
        + ' total=' + batch.items.length + ' deep=' + deep + ' descLen=' + String(analysis || '').length);
    await saveChatTurn(db, userId, 'user', text ? '[图片] ' + text : '[图片]');
    await saveChatTurn(db, userId, 'assistant', reply);
    return reply;
}

/**
 * 连续图片后的文字追问：「这几张截图里面有什么共同的问题？」
 * 只有有待存图片、且问句确实指向图片时才拦截；否则返回 null，交给普通聊天/RAG。
 */
export async function maybeClawImageFollowUp(env, db, userId, text, fetchImpl = fetch) {
    const question = String(text || '').trim();
    if (!looksImageFollowUp(question)) return null;
    const batch = await readPendingImages(db, userId);
    if (!batch) return null;
    const loaded = (await Promise.all(batch.items.map(item => loadStoredImage(env, db, userId, item.fileId))))
        .filter(Boolean);
    if (!loaded.length) return null;
    const answer = await analyzeClawImages(env, loaded, { mode: 'deep', question, fetchImpl });
    if (!answer) return '这几张图我暂时没看清。你可以把问题说得更具体，或者再发一次图。';
    return answer + PENDING_CONFIRM_HINT;
}
