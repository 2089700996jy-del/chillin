/** Security module: PBKDF2 crypto, CORS, headers, shared rate limiting, and input validation. */

/**
 * Cryptographic & Password Security Utilities for Chillin Worker
 * Includes PBKDF2 hashing, constant-time string comparison, and password rules.
 */

// 密码哈希：PBKDF2-SHA256（随机盐 16 字节 + 10 万次迭代）
// Cloudflare Workers 的 WebCrypto 对 PBKDF2 有硬上限：超过 100000 次会抛
// NotSupportedError（"iteration counts above 100000 are not supported"）。
// 因此 100000 是边缘运行时能执行的最高迭代数；旧版 60 万次配置会让登录成功后的
// 透明升级路径直接 500，v2.5.194 起统一为 10 万次。旧哈希（低于当前值）仍会在
// 登录成功时透明升级。
export const PBKDF2_ITERATIONS = 100000;
export const PBKDF2_MAX_ITERATIONS = 100000;

export async function hashPassword(password, iterations = PBKDF2_ITERATIONS) {
    const encoder = new TextEncoder();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: salt, iterations: iterations, hash: 'SHA-256' },
        keyMaterial, 256
    );
    const toHex = (buf) => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    return `pbkdf2$${iterations}$${toHex(salt)}$${toHex(bits)}`;
}

// 校验密码；兼容旧的 64 位 hex 无盐 SHA-256，并返回是否需要透明升级
export async function verifyPassword(password, stored) {
    const encoder = new TextEncoder();
    const toHex = (buf) => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');

    if (!stored || typeof stored !== 'string') {
        return { valid: false, upgrade: false };
    }

    if (!stored.startsWith('pbkdf2$')) {
        const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(password));
        const legacy = toHex(hashBuffer);
        const ok = timingSafeEqualStr(legacy, stored);
        return { valid: ok, upgrade: ok };
    }

    const parts = stored.split('$');
    const iter = parseInt(parts[1], 10);
    const saltHex = parts[2] || '';
    const expected = parts[3] || '';

    const saltPairs = saltHex.match(/.{2}/g);
    if (!Number.isFinite(iter) || iter < 1 || !saltPairs || !expected) {
        return { valid: false, upgrade: false };
    }
    // 旧版可能写入过 60 万次哈希；边缘 WebCrypto 无法计算。返回无效而不是抛错，
    // 至少让接口保持 401，不会把整个登录打成 500。
    if (iter > PBKDF2_MAX_ITERATIONS) {
        return { valid: false, upgrade: false };
    }
    const salt = new Uint8Array(saltPairs.map(h => parseInt(h, 16)));
    const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' },
        keyMaterial, 256
    );
    const valid = timingSafeEqualStr(toHex(bits), expected);
    // 迭代次数低于当前标准的旧哈希：登录成功后就地升级，用户无感
    return { valid, upgrade: valid && iter < PBKDF2_ITERATIONS };
}

export function validatePassword(password) {
    if (!password || password.length < 8) return '密码至少 8 位';
    if (password.length > 128) return '密码过长';
    if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
        return '密码需同时包含字母和数字';
    }
    return null;
}

export function timingSafeEqualStr(a, b) {
    const enc = new TextEncoder();
    const ba = enc.encode(String(a || ''));
    const bb = enc.encode(String(b || ''));
    const len = Math.max(ba.length, bb.length);
    let out = ba.length ^ bb.length;
    for (let i = 0; i < len; i++) {
        out |= (ba[i] || 0) ^ (bb[i] || 0);
    }
    return out === 0;
}

/**
 * Network Security, Headers, CORS, Rate Limiting & Input Validation for Chillin Worker.
 */

// CORS 白名单：仅允许本站及本地调试域名跨域访问，防止流量被第三方站点盗用
export const ALLOWED_ORIGINS = new Set([
    'https://chillin-bfc.pages.dev',
    'https://chillin-api.2089700996jy.workers.dev',
    'http://localhost:8080',
    'http://localhost:3000',
    'http://127.0.0.1:8080',
    'http://127.0.0.1:3000',
    // Capacitor 原生壳（WebView）来源：安卓 http/https 与 iOS capacitor 自定义协议
    'http://localhost',
    'https://localhost',
    'capacitor://localhost',
    'ionic://localhost'
]);

// 判断来源是否被允许：白名单 + 任意 localhost 来源（原生壳 WebView 的 scheme/端口可能变化）
export function isAllowedOrigin(origin) {
    if (!origin) return false;
    if (ALLOWED_ORIGINS.has(origin)) return true;
    try {
        const hostname = new URL(origin).hostname;
        // 仅放行本机调试 / 原生壳；不再放行任意 *.pages.dev / *.workers.dev
        return hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost');
    } catch {
        return false;
    }
}

export const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
};

export function applySecurityHeaders(headers) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
        if (!headers.has(k)) headers.set(k, v);
    }
    return headers;
}

export function withCors(response, request) {
    const origin = request.headers.get('Origin');
    const headers = new Headers(response.headers);
    if (origin && isAllowedOrigin(origin)) {
        // 允许携带 HttpOnly 会话 Cookie 的跨域请求（精确回显来源，绝不能与 * 同用）
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Credentials', 'true');
        headers.set('Vary', 'Origin');
    } else if (!origin) {
        headers.set('Access-Control-Allow-Origin', '*');
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function corsResponse(body, status) {
    const headers = applySecurityHeaders(new Headers({
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Credentials': 'true',
        'Content-Type': 'application/json',
        // 接口返回的都是私人数据（含导出、设备列表），任何中间层都不许缓存
        'Cache-Control': 'no-store'
    }));
    if (!body) return new Response(null, { status, headers });
    return new Response(JSON.stringify(body), { status, headers });
}

export function jsonResponse(body, status = 200, extraHeaders = null) {
    const res = corsResponse(body, status);
    if (extraHeaders && typeof extraHeaders === 'object') {
        const headers = new Headers(res.headers);
        for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    return res;
}

export function sseResponse(stream, request) {
    const origin = request.headers.get('Origin');
    const headers = new Headers({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    applySecurityHeaders(headers);
    if (!origin || isAllowedOrigin(origin)) {
        headers.set('Access-Control-Allow-Origin', origin || '*');
        headers.set('Vary', 'Origin');
    }
    return new Response(stream, { headers });
}

// ==================== 限流：内存快速桶 + D1 跨实例共享计数 ====================
export const rateLimitBuckets = new Map();

export function getClientIp(request, env) {
    // 反代（Pages Function）会把原 IP 放在自定义头里并附上共享密钥；
    // 只有密钥匹配（恒定时间比较）才采信，直连 Worker 无法伪造头部绕过限流。
    const proxiedIp = request.headers.get('X-Chillin-Client-IP');
    if (proxiedIp) {
        const token = request.headers.get('X-Chillin-Proxy-Token') || '';
        const secret = env && env.PROXY_SHARED_SECRET;
        if (secret && token && timingSafeEqualStr(token, secret)) return proxiedIp.trim();
    }
    const cfIp = request.headers.get('CF-Connecting-IP');
    if (cfIp && cfIp.trim()) return cfIp.trim();
    // 回退：取 X-Forwarded-For 的最后一段（由最近的边缘节点追加，最接近真实客户端；
    // 首段是客户端可伪造的，不能作为限流依据）
    const chain = (request.headers.get('X-Forwarded-For') || '')
        .split(',').map((part) => part.trim()).filter(Boolean);
    return chain.length ? chain[chain.length - 1] : 'unknown';
}

/**
 * 跨实例限流：内存桶负责同 isolate 的快速拒绝，D1 计数负责跨边缘节点的一致性。
 * D1 异常时降级为内存桶结果（可用性优先，与旧行为一致）。
 */
export async function checkRateLimitShared(db, key, limit, windowMs) {
    const local = checkRateLimit(key, limit, windowMs);
    if (!local.ok) return local;
    if (!db) return local;

    const now = Date.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    try {
        const row = await db.prepare(
            `INSERT INTO rate_limits (bucket_key, window_start, count) VALUES (?1, ?2, 1)
             ON CONFLICT(bucket_key, window_start) DO UPDATE SET count = count + 1
             RETURNING count`
        ).bind(key, windowStart).first();
        const count = row && row.count != null ? Number(row.count) : 1;
        if (count > limit) {
            return { ok: false, retryAfter: Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000)) };
        }
        return { ok: true };
    } catch (err) {
        console.warn('[rate-limit] shared counter unavailable, using isolate bucket', err);
        return local;
    }
}

/** 定时清理过期限流行（保留 1 天窗口足够所有限流策略回看） */
export async function cleanupRateLimits(db, keepMs = 24 * 60 * 60 * 1000) {
    const res = await db.prepare('DELETE FROM rate_limits WHERE window_start < ?1')
        .bind(Date.now() - keepMs).run();
    return res.meta?.changes || 0;
}

export function checkRateLimit(key, limit, windowMs) {
    const now = Date.now();
    // 偶发清理过期桶，避免 Map 无限增长
    if (rateLimitBuckets.size > 5000) {
        for (const [k, v] of rateLimitBuckets) {
            if (now > v.resetAt) rateLimitBuckets.delete(k);
        }
    }
    let bucket = rateLimitBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
        bucket = { count: 0, resetAt: now + windowMs };
        rateLimitBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > limit) {
        return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
    }
    return { ok: true };
}

export function rateLimitedResponse(retryAfter, tip) {
    const res = jsonResponse({
        error: tip || '请求过于频繁，请稍后再试',
        code: 'RATE_LIMITED',
        retryAfter: retryAfter || 60
    }, 429);
    const headers = new Headers(res.headers);
    headers.set('Retry-After', String(retryAfter || 60));
    return new Response(res.body, { status: 429, headers });
}

/**
 * 读取文本请求体并强制字节上限。
 *
 * 为什么需要：直接 `await request.text()` 会把整个体积先读进内存，之后再拿
 * text.length 判断已经晚了——超大请求早就把内存吃掉了。这里先看 Content-Length
 * 快速拒绝，再按流累计字节，超限立刻 cancel，从「读取过程」本身就设上限。
 *
 * 返回 { ok: true, text, bytes } 或 { ok: false, tooLarge: true, bytes }。
 * 注：v2.5.98 曾删掉一个同名的 SSRF 辅助函数（当时无业务调用方）；这次按真实需求
 * 重新引入，调用方为书籍上传、批量同步与 AI 问答。
 */
export async function readTextCapped(request, maxBytes) {
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new TypeError('maxBytes must be a positive number');

    const declared = Number(request.headers.get('Content-Length') || 0);
    if (declared && declared > maxBytes) return { ok: false, tooLarge: true, bytes: declared };

    // 没有可读流（空体或已被消费）：退化为一次性读取，仍按字节数判断
    if (!request.body) {
        const text = await request.text();
        const bytes = new TextEncoder().encode(text).length;
        return bytes > maxBytes ? { ok: false, tooLarge: true, bytes } : { ok: true, text, bytes };
    }

    const reader = request.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            // 立刻停止接收剩余字节，别把超大请求读完
            try { await reader.cancel(); } catch (_) { /* audit-ignore: intentional-fallback 取消读取超限请求流异常忽略 */ }
            return { ok: false, tooLarge: true, bytes: total };
        }
        chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
    return { ok: true, text: new TextDecoder('utf-8').decode(merged), bytes: total };
}

/**
 * 读取 JSON 请求体并限长。
 * 返回 { ok: true, value } 或 { ok: false, status, error }，调用方直接回 jsonResponse。
 * 与 readTextCapped 一样，超限在读取过程中就中止，不会先把超大 JSON 读进内存。
 */
export async function readJsonCapped(request, maxBytes) {
    const raw = await readTextCapped(request, maxBytes);
    if (!raw.ok) return { ok: false, status: 413, error: '请求内容过大' };
    try {
        return { ok: true, value: JSON.parse(raw.text || '{}') };
    } catch (_) {
        return { ok: false, status: 400, error: '请求格式错误' };
    }
}

/**
 * 网关级兜底：声明长度就超限的请求直接拒绝，连路由都不进。
 * 各处理器仍有各自更细的上限；这一层是为了「新加的入口忘了设上限」时也不至于被撑爆。
 */
export function oversizedRequestResponse(request, maxBytes) {
    const declared = Number(request.headers.get('Content-Length') || 0);
    if (declared > maxBytes) return jsonResponse({ error: '请求体过大' }, 413);
    return null;
}

export function sniffImageMime(bytes) {
    if (!bytes || bytes.length < 12) return null;
    // JPEG
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    // PNG
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    // GIF
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
    // WEBP: RIFF....WEBP
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
        return 'image/webp';
    }
    return null;
}

export function isValidRecordId(id) {
    if (id == null || id === '') return true;
    const n = Number(id);
    return Number.isSafeInteger(n) && n > 0;
}
