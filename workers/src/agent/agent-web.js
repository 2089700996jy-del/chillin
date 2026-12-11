/**
 * 目标 Agent 的只读联网工具：web_search / fetch_url。
 *
 * 边界与安全准则：
 * - 只读，不写库、不发送消息；
 * - fetch_url 只接受公开 https 地址，拒绝 localhost / 私网 / 裸 IP 字面量；
 * - 拦截 DNS rebinding：域名解析为私有网段或环回地址时坚决拒绝；
 * - 严格重定向校验：每一跳重定向均必须重新执行 URL 安全准入与 DNS 检查；
 * - 响应体大小防护：前置 Content-Length 拦截与流式 256 KiB 上限截断，防范内存 OOM 与 Zip/HTML 炸弹；
 * - 统一超时保护：全局 AbortController 严格控制 15 秒总执行预算并及时释放底层连接。
 */
import { runWebSearch } from '../bot/bot-web.js';
import { readerEndpoint } from '../bot/bot-links.js';
import dns from 'node:dns/promises';

const FETCH_TIMEOUT_MS = 15000;
const FETCH_MAX_CHARS = 12000;
const MAX_CONTENT_LENGTH = 5 * 1024 * 1024; // 5 MB 响应头前置拦截上限
const MAX_RESPONSE_BYTES = 256 * 1024;      // 256 KiB 实际读取最大字节数
const SEARCH_RESULTS = 6;
const MAX_REDIRECTS = 3;

export const WEB_AGENT_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'web_search',
            description: '只读联网检索。用于查询新闻、赛事、价格、最新事件等外部事实；返回标题、链接和摘要。',
            parameters: {
                type: 'object',
                properties: { query: { type: 'string', minLength: 1, maxLength: 200 } },
                required: ['query'],
                additionalProperties: false
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'fetch_url',
            description: '只读打开一个公开 https 网页并返回正文。必须先用 web_search 或其他来源拿到 URL。',
            parameters: {
                type: 'object',
                properties: { url: { type: 'string', minLength: 8, maxLength: 2000 } },
                required: ['url'],
                additionalProperties: false
            }
        }
    }
];

/**
 * 私网、环回、链路本地、云元数据及特殊保留网段正则。
 * 覆盖：
 * - 0.0.0.0/8 (当前网络)
 * - 10.0.0.0/8 (RFC 1918 私网)
 * - 127.0.0.0/8 (环回)
 * - 169.254.0.0/16 (链路本地 / 云元数据 169.254.169.254)
 * - 172.16.0.0/12 (RFC 1918: 172.16 - 172.31)
 * - 192.168.0.0/16 (RFC 1918)
 * - 100.64.0.0/10 (CGNAT: 100.64 - 100.127)
 * - 192.0.0.0/24, 192.0.2.0/24 (保留 / TEST-NET-1)
 * - 198.18.0.0/15 (基准测试)
 * - 198.51.100.0/24 (TEST-NET-2)
 * - 203.0.113.0/24 (TEST-NET-3)
 * 支持识别标准点分及子域名伪装（如 127.0.0.1.nip.io、foo.10.0.0.1.xip.io 等）
 */
const PRIVATE_HOST_RE = /(^|\.)(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|192\.0\.[02]|198\.1[89]|198\.51\.100|203\.0\.113)\./;

function isPrivateIpv4Parts(a, b, c, d) {
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
    if (a === 192 && b === 0) return true; // 192.0.0.0/24, 192.0.2.0/24
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a === 198 && b === 51) return true; // 198.51.100.0/24
    if (a === 203 && b === 0) return true; // 203.0.113.0/24
    if (a >= 224) return true; // 224.0.0.0/4 多播及 240.0.0.0/4 保留
    return false;
}

export function parseIpv6Words(ip) {
    if (typeof ip !== 'string') return null;
    let s = ip.trim().toLowerCase();
    if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
    const zoneIdx = s.indexOf('%');
    if (zoneIdx !== -1) s = s.slice(0, zoneIdx);
    if (!s.includes(':')) return null;

    let ipv4Words = null;
    const lastColon = s.lastIndexOf(':');
    const tail = s.slice(lastColon + 1);
    if (/^\d+(\.\d+){3}$/.test(tail)) {
        const parts = tail.split('.').map(Number);
        if (parts.some((p) => p < 0 || p > 255 || isNaN(p))) return null;
        ipv4Words = [((parts[0] << 8) | parts[1]), ((parts[2] << 8) | parts[3])];
        s = s.slice(0, lastColon) + ':0:0';
    }

    const doubleColon = s.indexOf('::');
    if (doubleColon !== -1) {
        if (s.indexOf('::', doubleColon + 2) !== -1) return null;
        const left = doubleColon === 0 ? [] : s.slice(0, doubleColon).split(':');
        const right = doubleColon === s.length - 2 ? [] : s.slice(doubleColon + 2).split(':');
        const needed = 8 - (left.length + right.length);
        if (needed < 0) return null;
        const middle = new Array(needed).fill('0');
        const allParts = [...left, ...middle, ...right];
        if (allParts.length !== 8) return null;
        const words = allParts.map((p) => {
            if (!/^[0-9a-f]{1,4}$/i.test(p)) return -1;
            return parseInt(p, 16);
        });
        if (words.some((w) => w < 0 || w > 0xffff || isNaN(w))) return null;
        if (ipv4Words) {
            words[6] = ipv4Words[0];
            words[7] = ipv4Words[1];
        }
        return words;
    } else {
        const parts = s.split(':');
        if (parts.length !== 8) return null;
        const words = parts.map((p) => {
            if (!/^[0-9a-f]{1,4}$/i.test(p)) return -1;
            return parseInt(p, 16);
        });
        if (words.some((w) => w < 0 || w > 0xffff || isNaN(w))) return null;
        if (ipv4Words) {
            words[6] = ipv4Words[0];
            words[7] = ipv4Words[1];
        }
        return words;
    }
}

export function isPrivateOrReservedIp(ip) {
    if (!ip || typeof ip !== 'string') return true;
    const s = ip.trim().toLowerCase();
    // IPv4 判定
    if (/^\d+(\.\d+){3}$/.test(s)) {
        const parts = s.split('.').map(Number);
        if (parts.some((p) => p < 0 || p > 255 || isNaN(p))) return true;
        return isPrivateIpv4Parts(parts[0], parts[1], parts[2], parts[3]);
    }
    // IPv6 判定（深度规范化解析 128 位，杜绝前导零/未压缩环回/混合点分等变体绕过）
    if (s.includes(':')) {
        const words = parseIpv6Words(s);
        if (!words) return true; // 无法解析的畸形 IPv6 一律按危险 IP 拦截

        const [w0, w1, w2, w3, w4, w5, w6, w7] = words;

        // 1. 未指定地址 ::/128
        if (words.every((w) => w === 0)) return true;

        // 2. 环回地址 ::1/128 (覆盖 0:0:0:0:0:0:0:1、::0001 等全展开形态)
        if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 1) return true;

        // 3. IPv4-Mapped ::ffff:0:0/96 (覆盖点分 ::ffff:127.0.0.1 与十六进制 ::ffff:7f00:1 / 全展开形态)
        if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
            return isPrivateIpv4Parts(w6 >> 8, w6 & 0xff, w7 >> 8, w7 & 0xff);
        }

        // 4. IPv4-Compatible ::/96 (RFC 4291)
        if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && (w6 !== 0 || w7 > 1)) {
            return isPrivateIpv4Parts(w6 >> 8, w6 & 0xff, w7 >> 8, w7 & 0xff);
        }

        // 5. NAT64 Well-Known Prefix 64:ff9b::/96 (RFC 6052) 与 Local-Use 64:ff9b:1::/48 (RFC 8215)
        if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
            return isPrivateIpv4Parts(w6 >> 8, w6 & 0xff, w7 >> 8, w7 & 0xff);
        }
        if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0x0001) return true;

        // 6. 唯一本地地址 ULA fc00::/7 (fc00:: ~ fdff::)
        if ((w0 & 0xfe00) === 0xfc00) return true;

        // 7. 链路本地单播 Link-Local fe80::/10 (fe80:: ~ febf::)
        if ((w0 & 0xffc0) === 0xfe80) return true;

        // 8. 站点本地单播 Site-Local fec0::/10 (fec0:: ~ feff::, RFC 3879 废弃但保留)
        if ((w0 & 0xffc0) === 0xfec0) return true;

        // 9. 组播 Multicast ff00::/8
        if ((w0 & 0xff00) === 0xff00) return true;

        // 10. 丢弃前缀 Discard Prefix 100::/64 (RFC 6666)
        if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;

        // 11. 文档专用前缀 2001:db8::/32 (RFC 3849)
        if (w0 === 0x2001 && w1 === 0x0db8) return true;

        // 12. 基准测试前缀 2001:2::/48 (RFC 5180)
        if (w0 === 0x2001 && w1 === 0x0002) return true;

        // 13. 6to4 2002::/16 (RFC 3056)、Teredo 2001::/32 (RFC 4380) 与 ORCHID 2001:10::/28
        if (w0 === 0x2002) {
            return isPrivateIpv4Parts(w1 >> 8, w1 & 0xff, w2 >> 8, w2 & 0xff);
        }
        if (w0 === 0x2001 && (w1 === 0x0000 || (w1 & 0xfff0) === 0x0010 || (w1 & 0xfff0) === 0x0020)) {
            return true;
        }

        return false;
    }
    return true;
}

export function safePublicUrl(raw) {
    let u;
    try { u = new URL(String(raw || '')); } catch (_) { return ''; }
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    if (u.port && u.port !== '443') return '';
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host) return '';
    if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host.endsWith('.lan') ||
        host.endsWith('.home.arpa') ||
        host.endsWith('.corp')
    ) return '';
    if (host.startsWith('[') || host.includes(':')) return '';
    // IPv4 字面量检测（标准点分十进制与纯整数），拒绝所有裸 IP 访问
    if (/^\d+(\.\d+){3}$/.test(host) || /^\d+$/.test(host)) return '';
    // 私有/保留网段深度拦截（包含伪装为子域名的 nip.io / xip.io 等）
    if (PRIVATE_HOST_RE.test(host)) return '';
    return u.toString();
}

const DOH_PROVIDERS = [
    (h, t) => `https://1.1.1.1/dns-query?name=${encodeURIComponent(h)}&type=${t}`,
    (h, t) => `https://dns.alidns.com/resolve?name=${encodeURIComponent(h)}&type=${t}`,
    (h, t) => `https://doh.pub/dns-query?name=${encodeURIComponent(h)}&type=${t}`
];

async function dohResolve(host, fetchImpl = fetch, parentSignal = undefined) {
    for (const provider of DOH_PROVIDERS) {
        try {
            const perReq = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(2500) : undefined;
            const sig = (parentSignal && perReq && typeof AbortSignal.any === 'function')
                ? AbortSignal.any([parentSignal, perReq])
                : (parentSignal || perReq);
            const results = await Promise.allSettled(['A', 'AAAA'].map(async (type) => {
                const res = await fetchImpl(provider(host, type), {
                    headers: { accept: 'application/dns-json' },
                    signal: sig
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return { type, data: await res.json() };
            }));
            const okList = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
            if (!okList.length) continue;
            const addrs = [];
            for (const { type, data } of okList) {
                const answers = Array.isArray(data?.Answer) ? data.Answer : [];
                for (const a of answers) {
                    if (((type === 'A' && a.type === 1) || (type === 'AAAA' && a.type === 28)) && a.data) {
                        addrs.push(a.data);
                    }
                }
            }
            return addrs;
        } catch (_) { /* audit-ignore: intentional-fallback DoH 请求异常继续尝试其他端点 */ }
    }
    return [];
}

/**
 * 生产默认 DNS 解析器：在无需外部注入时，由底层运行时执行真实域名解析（A / AAAA）。
 * 兼容性保证：
 * - Cloudflare Workers 不支持 dns.lookup()（抛出 Not implemented），但支持 dns.resolve4() 与 dns.resolve6()；
 * - A 与 AAAA 必须双栈全量检测，任一结果命中保留/私有 IP 即拒绝；
 * - 若底层不支持 node:dns、抛出 Not implemented 或处于本地代理 Fake-IP (198.18.0.0/15) 环境，无缝回落至 Cloudflare DoH (1.1.1.1) 原生 fetch。
 */
async function defaultLookup(host, deps = {}) {
    const fetchImpl = (deps && deps.fetchImpl) || fetch;
    const dnsModule = (deps && deps.dns) !== undefined ? deps.dns : dns;
    const addrs = [];
    let resolve4Failed = false;
    let resolve6Failed = false;
    let notImplemented = false;

    if (dnsModule && typeof dnsModule.resolve4 === 'function') {
        try {
            const v4 = await dnsModule.resolve4(host);
            if (Array.isArray(v4)) addrs.push(...v4);
        } catch (err) {
            resolve4Failed = true;
            if (String(err && err.message).includes('Not implemented')) notImplemented = true;
        }
    } else {
        resolve4Failed = true;
    }

    if (dnsModule && typeof dnsModule.resolve6 === 'function' && !notImplemented) {
        try {
            const v6 = await dnsModule.resolve6(host);
            if (Array.isArray(v6)) addrs.push(...v6);
        } catch (err) {
            resolve6Failed = true;
            if (String(err && err.message).includes('Not implemented')) notImplemented = true;
        }
    } else {
        resolve6Failed = true;
    }

    // 若本地系统解析器返回了 TUN 虚拟 Fake-IP (198.18.0.0/15) 或未命中，回落到 1.1.1.1 原生 DoH 获取真实公网记录
    const hasFakeIp = addrs.some((ip) => {
        if (!ip || typeof ip !== 'string') return false;
        const p = ip.split('.').map(Number);
        return p[0] === 198 && (p[1] === 18 || p[1] === 19);
    });

    if (hasFakeIp || notImplemented || (resolve4Failed && resolve6Failed) || addrs.length === 0) {
        try {
            const dohAddrs = await dohResolve(host, fetchImpl, deps && deps.signal);
            if (dohAddrs.length > 0) return dohAddrs;
        } catch (_) { /* audit-ignore: intentional-fallback DoH 兜底解析失败，抛出统一错误 */ }
    }

    if (addrs.length > 0 && !hasFakeIp) return addrs;

    throw new Error('DNS_RESOLVE_FAILED: 无法解析域名');
}

/**
 * DNS Rebinding 深度检查：解析域名对应 IP 并拦截私有/环回地址。
 * 若无自定义 lookup，坚决调用生产默认 defaultLookup 解析，禁止盲目放行。
 */
export async function verifyHostDns(host, deps = {}) {
    const h = String(host || '').toLowerCase().replace(/\.$/, '');
    if (!h) return false;

    const lookupFn = (deps && typeof deps.lookup === 'function')
        ? deps.lookup
        : ((target) => defaultLookup(target, deps));
    try {
        const addrs = await lookupFn(h);
        const list = Array.isArray(addrs) ? addrs : [addrs];
        if (!list.length) return false;
        for (const entry of list) {
            const ip = typeof entry === 'string' ? entry : (entry && entry.address);
            if (!ip || isPrivateOrReservedIp(ip)) {
                return false;
            }
        }
        return true;
    } catch {
        return false;
    }
}

export function distillWebText(text, maxChars = 3600) {
    const raw = String(text || '').replace(/\s+/g, ' ').trim();
    if (raw.length <= maxChars) return raw;
    const headLen = Math.floor(maxChars * 0.65);
    const tailLen = Math.floor(maxChars * 0.30);
    return raw.slice(0, headLen) + '\n\n[...篇幅较长，中间细节自动蒸馏收缩以保护执行上下文，保留核心主干与结论...]\n\n' + raw.slice(-tailLen);
}

/**
 * 指令与外部数据安全隔离：将来自外部不可信公网的网页或数据打上隔离标签，
 * 并转义闭合标签防逃逸，防御 Prompt Injection。
 */
export function wrapUntrustedContent(content, source = 'web', origin = '') {
    const raw = String(content || '');
    const safe = raw.replace(/<\/untrusted_external_content>/gi, '<\\/untrusted_external_content>');
    const originAttr = origin ? ` origin="${origin.replace(/["<>]/g, '')}"` : '';
    return `<untrusted_external_content source="${source}"${originAttr}>\n${safe}\n</untrusted_external_content>`;
}

async function readPageText(res) {
    if (!res) return '';
    const contentLength = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : 0);
    if (contentLength && contentLength > MAX_CONTENT_LENGTH) {
        throw new Error('BODY_TOO_LARGE: 响应体超过允许上限 (5MB)');
    }
    let text = '';
    if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let bytes = 0;
        try {
            while (bytes < MAX_RESPONSE_BYTES) {
                const { done, value } = await reader.read();
                if (done) break;
                const take = Math.min(value.length, MAX_RESPONSE_BYTES - bytes);
                bytes += take;
                text += decoder.decode(value.subarray(0, take), { stream: true });
                if (bytes >= MAX_RESPONSE_BYTES) break;
            }
        } finally {
            try { await reader.cancel(); } catch (_) { /* audit-ignore: intentional-fallback 读取器取消异常安全忽略 */ }
        }
    } else if (typeof res.text === 'function') {
        const fullText = await res.text();
        text = fullText.slice(0, FETCH_MAX_CHARS * 2);
    }
    return String(text || '').replace(/\s+/g, ' ').trim().slice(0, FETCH_MAX_CHARS);
}

/**
 * 直连拉取：手动跟随重定向，并在每一跳对目标地址执行 safePublicUrl 与 verifyHostDns 安全准入校验。
 */
async function fetchDirect(initialUrl, deps = {}) {
    const fetchImpl = deps.fetchImpl || fetch;
    const signal = deps.signal;
    let currentUrl = initialUrl;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const safe = safePublicUrl(currentUrl);
        if (!safe) throw new Error('REDIRECT_BLOCKED: 重定向目标地址不安全');
        currentUrl = safe;

        const host = new URL(currentUrl).hostname;
        if (!(await verifyHostDns(host, deps))) {
            throw new Error('DNS_REBINDING_BLOCKED: 域名解析为私有或保留 IP 地址');
        }

        const res = await fetchImpl(currentUrl, {
            method: 'GET',
            redirect: 'manual',
            headers: { Accept: 'text/html, text/plain;q=0.9', 'User-Agent': 'ChillinAgent/1.0' },
            signal
        });

        if ([301, 302, 303, 307, 308].includes(res.status)) {
            const location = (res.headers && typeof res.headers.get === 'function')
                ? res.headers.get('location')
                : (res.headers && (res.headers.location || res.headers.Location || ''));
            if (!location) throw new Error('REDIRECT_MISSING_LOCATION: 重定向缺少 Location 标头');
            try {
                currentUrl = new URL(location, currentUrl).toString();
            } catch {
                throw new Error('REDIRECT_INVALID_URL: 重定向目标 URL 非法');
            }
            continue;
        }

        if (!res.ok) throw new Error('HTTP ' + res.status);
        const ctype = (res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : '') || '';
        const mime = String(ctype).split(';')[0].trim().toLowerCase();
        if (mime && !mime.startsWith('text/') && !mime.includes('json') && !mime.includes('xml') && !mime.includes('xhtml')) {
            throw new Error('UNSUPPORTED_CONTENT_TYPE: 仅支持抓取文本或网页内容');
        }
        return readPageText(res);
    }
    throw new Error('TOO_MANY_REDIRECTS: 超过最大重定向次数');
}

/**
 * 第三方读取服务代理：仅在网络连接异常或被源站封禁时作为尽力而为的退路。
 * 信任边界严格防护：
 * 1. 原始目标 URL 必须在本地先通过 safePublicUrl 与 verifyHostDns 真实解析校验，严禁将私网/内网目标提交给代读；
 * 2. 读取服务自身基址必须通过 safePublicUrl 与 verifyHostDns 校验，严禁代读服务被劫持到内网；
 * 3. 响应同样受 256 KiB 流式截断与超时约束。
 */
async function fetchViaReader(env, url, deps = {}) {
    const key = String((env && env.LINK_READER_API_KEY) || '').trim();
    if (!key) throw new Error('未配置读取服务');

    // 信任边界 1：本地预检原始目标安全与 DNS 解析
    const safeTarget = safePublicUrl(url);
    if (!safeTarget) throw new Error('TARGET_URL_INVALID: 原始目标地址不安全');
    const targetHost = new URL(safeTarget).hostname;
    if (!(await verifyHostDns(targetHost, deps))) {
        throw new Error('DNS_REBINDING_BLOCKED: 原始目标域名解析为私有或保留 IP 地址');
    }

    // 信任边界 2：读取服务基址安全校验与 DNS 检查
    const baseUrl = String((env && env.LINK_READER_URL) || 'https://r.jina.ai').trim();
    if (!safePublicUrl(baseUrl)) throw new Error('读取服务地址非法或指向私有网段');
    const baseHost = new URL(baseUrl).hostname;
    if (!(await verifyHostDns(baseHost, deps))) {
        throw new Error('READER_SERVICE_BLOCKED: 读取服务域名解析为私有或保留 IP 地址');
    }

    const endpoint = readerEndpoint(baseUrl, safeTarget);
    if (!endpoint || !safePublicUrl(endpoint.split('?')[0])) throw new Error('读取服务地址非法');

    const fetchImpl = deps.fetchImpl || fetch;
    const signal = deps.signal;
    const res = await fetchImpl(endpoint, {
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: 'text/plain', Authorization: 'Bearer ' + key, 'x-api-key': key, 'User-Agent': 'ChillinAgent/1.0' },
        signal
    });
    if (!res.ok) throw new Error('读取服务 HTTP ' + res.status);
    return readPageText(res);
}

export async function runWebTool(env, name, args = {}, deps = {}) {
    const tool = String(name || '');
    try {
        if (tool === 'web_search') {
            const query = String(args.query || '').trim();
            if (!query) return { ok: false, tool, error: { code: 'INVALID_ARGUMENTS', message: 'query 不能为空' }, citations: [] };
            const result = await runWebSearch(env, query, deps.fetchImpl || fetch, query);
            if (!result || !result.ok) {
                return { ok: false, tool, error: { code: 'SEARCH_FAILED', message: '联网检索失败：' + (result && result.reason || 'unknown') }, citations: [] };
            }
            const results = result.sources.slice(0, SEARCH_RESULTS).map((item) => ({
                title: item.title, url: item.url, snippet: item.snippet, date: item.date, site: item.site
            }));
            return {
                ok: true, tool,
                data: { query, results },
                citations: results.map((item) => ({ type: '网页', id: item.url, title: item.title, snippet: item.snippet, date: item.date })),
                truncated: result.sources.length > SEARCH_RESULTS
            };
        }
        if (tool === 'fetch_url') {
            const url = safePublicUrl(args.url);
            if (!url) return { ok: false, tool, error: { code: 'INVALID_URL', message: '只允许公开 https 网页地址' }, citations: [] };

            // 统一超时控制：AbortController 在 15s 后准时中断 socket 与流
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            let timer;
            if (controller) {
                timer = setTimeout(() => {
                    try { controller.abort(new Error('WEB_TIMEOUT')); } catch (_) { /* audit-ignore: intentional-fallback 控制器超时终止异常忽略 */ }
                }, FETCH_TIMEOUT_MS);
            }

            const toolDeps = {
                ...deps,
                signal: controller ? controller.signal : undefined
            };

            let text = '';
            try {
                try {
                    text = await fetchDirect(url, toolDeps);
                } catch (err) {
                    const msg = (err && err.message) || '';
                    // 安全与边界违规：DNS 重绑定、恶意重定向、报文超限或主动安全拦截，严禁降级到第三方读取服务
                    if (
                        msg.startsWith('REDIRECT_') ||
                        msg.startsWith('DNS_REBINDING_') ||
                        msg.startsWith('BODY_TOO_LARGE') ||
                        msg.startsWith('TOO_MANY_REDIRECTS') ||
                        msg.startsWith('UNSUPPORTED_CONTENT_TYPE')
                    ) {
                        return {
                            ok: false,
                            tool,
                            error: {
                                code: msg.startsWith('BODY_TOO_LARGE') ? 'BODY_TOO_LARGE' : 'INVALID_URL',
                                message: msg.startsWith('DNS_REBINDING_') ? '域名解析为私有地址，已被安全拦截' :
                                    msg.startsWith('REDIRECT_BLOCKED') ? '重定向目标地址不安全，已被安全拦截' :
                                        msg.startsWith('BODY_TOO_LARGE') ? '页面内容过大，超出处理上限' :
                                            msg.startsWith('UNSUPPORTED_CONTENT_TYPE') ? '仅支持抓取文本或网页内容' :
                                                '抓取安全检查失败：' + msg
                            },
                            citations: []
                        };
                    }
                    if (msg.includes('WEB_TIMEOUT') || (err && err.name === 'AbortError')) {
                        return { ok: false, tool, error: { code: 'TIMEOUT', message: '网页请求超时' }, citations: [] };
                    }
                    // 网络阻断或 403/429 时，尝试使用第三方读取服务代读
                    text = await fetchViaReader(env, url, toolDeps);
                }
            } finally {
                if (timer) clearTimeout(timer);
            }

            const distilled = distillWebText(text, 3600);
            const content = wrapUntrustedContent(distilled, 'fetch_url', url);
            return {
                ok: true, tool,
                data: { url, content, original_length: text.length, length: content.length },
                citations: [{ type: '网页', id: url, title: url, snippet: text.slice(0, 200) }],
                truncated: text.length > distilled.length
            };
        }
        return { ok: false, tool, error: { code: 'UNKNOWN_TOOL', message: '未注册的联网工具' }, citations: [] };
    } catch (err) {
        if (err && (err.message === 'WEB_TIMEOUT' || err.name === 'AbortError')) {
            return { ok: false, tool, error: { code: 'TIMEOUT', message: '网页请求超时' }, citations: [] };
        }
        return { ok: false, tool, error: { code: 'WEB_FAILED', message: '联网工具失败：' + (err && err.message || 'unknown') }, citations: [] };
    }
}
