// Chillin API Worker — Main Entrypoint & Router
import {
    isAllowedOrigin,
    applySecurityHeaders,
    withCors,
    jsonResponse,
    oversizedRequestResponse
} from './src/core/security.js';

import {
    authenticate,
    handleRegister,
    handleLogin,
    handleLogout,
    handleLogoutAll,
    handleChangePassword,
    handleRefreshSession,
    handleListSessions,
    handleRevokeSession,
    handleMe,
    handlePushSubscribe
} from './src/core/auth.js';

import {
    handleAiChat
} from './src/ai/ai.js';

import {
    handleUpload,
    handleFileView,
} from './src/garden/garden-media.js';

import {
    handleListReaderBooks,
    handlePutReaderBook,
    handleGetReaderBook,
    handleDeleteReaderBook,
} from './src/garden/garden-books.js';

import {
    handleGardenResourceApi,
    handleClipBookmark
} from './src/garden/garden-resources.js';

import {
    handleSyncPull,
    handleSyncBatch,
    handleHeatmap,
    handleBackupEmail
} from './src/garden/garden-sync.js';

import {
    handleEchoGenerate,
    handleGetEchoCards,
    handleDeleteEchoCard,
    handleAiReview,
    handleAuditScan
} from './src/garden/garden-echo.js';
import { handleInsightThreads, handleInsightReminder } from './src/garden/insights.js';
import { handleExport } from './src/garden/garden-export.js';
import { handleAgentGoalApi } from './src/agent/agent-goals.js';
import { handleClawApi } from './src/bot/bot-claw.js';
import { handleBotProfileApi } from './src/bot/bot-memory.js';
import { handleBotPreferencesApi } from './src/bot/bot-preferences.js';
import { handleBotOutreachApi } from './src/bot/bot-outreach.js';
import { runScheduled } from './src/core/maintenance.js';
import { handleInternalOpsEvent, handleOpsApi, handleHealthCheck } from './src/ops/ops.js';
import { recordOpsEvent } from './src/ops/ops-tasks.js';

/** Keep in sync with js/version.js — used by PWA update probe (bypasses Pages CDN). */
const APP_VERSION = '2.5.314';

/** 网关兜底上限：比最大的合法请求（书籍上传 20MB）再宽一点，超了直接 413 */
const MAX_REQUEST_BYTES = 21 * 1024 * 1024;

async function router(path, method, request, env, ctx) {
    const db = env.DB;
    const url = new URL(request.url);

    // ==================== 公开路由（无需登录） ====================
    if (path === '/api/app-version' && method === 'GET') {
        return jsonResponse(
            { version: APP_VERSION, build: `v${APP_VERSION}` },
            200,
            { 'Cache-Control': 'no-store, no-cache, must-revalidate', 'CDN-Cache-Control': 'no-store' }
        );
    }

    // 健康检查：供 uptime 监控 / 手动排查使用（默认快检 D1；?deep=1 额外校验核心表与 R2 可达性）
    if (path === '/api/health' && method === 'GET') {
        return handleHealthCheck(url, env, db, APP_VERSION);
    }

    if (path === '/api/push/subscribe' && method === 'POST') {
        return handlePushSubscribe(request, db);
    }

    if (path === '/api/auth/register' && method === 'POST') {
        return handleRegister(request, env, db);
    }

    if (path === '/api/auth/login' && method === 'POST') {
        return handleLogin(request, env, db);
    }

    if (path.startsWith('/api/file/') && method === 'GET') {
        const fileId = path.replace('/api/file/', '');
        return handleFileView(fileId, request, env, db, authenticate);
    }

    // 内部跨仓/CLI 运维事件回传（在普通会话鉴权之外单独执行严格 HMAC-SHA256 验签与防重放）
    if (path === '/api/internal/ops-events' && method === 'POST') {
        return handleInternalOpsEvent(request, env, db);
    }

    // ==================== 鉴权闸门（以下路由全量要求登录） ====================
    const userId = await authenticate(request, db);
    if (!userId) {
        return jsonResponse({ error: '未登录或登录已过期' }, 401);
    }

    // Agent 目标与任务：目标 CRUD、计划、逐任务执行、审批
    if (path.startsWith('/api/agent/')) return handleAgentGoalApi(request, env, url, db, userId);

    // 微信 ClawBot（iLink）绑定与扫码：私人操作，挂在登录态之后
    if (path.startsWith('/api/bot/claw')) return handleClawApi(request, env, url, db, userId);

    // 「关于我」个人档案：应用内查看/编辑/遗忘，同一份记忆的第二个入口
    if (path.startsWith('/api/bot/profile')) return handleBotProfileApi(request, env, url, db, userId);
    // Bot 交流偏好：与事实档案分开，只影响表达方式
    if (path.startsWith('/api/bot/preferences')) return handleBotPreferencesApi(request, env, url, db, userId);
    // 主动关怀：应用内开关「偶尔主动想起你」，与微信里一句话开关共用同一份状态
    if (path.startsWith('/api/bot/outreach')) return handleBotOutreachApi(request, env, url, db, userId);

    // 系统运维总览与任务运行明细（仅运维授权用户可读）
    if (path.startsWith('/api/ops/')) return handleOpsApi(path, method, url, env, db, userId, APP_VERSION);

    // ── 账号与文件 ──
    if (path === '/api/upload' && method === 'POST') return handleUpload(request, env, db, userId);
    if (path === '/api/auth/logout' && method === 'POST') return handleLogout(request, db);
    if (path === '/api/auth/logout-all' && method === 'POST') return handleLogoutAll(request, db, userId);
    if (path === '/api/auth/refresh' && method === 'POST') return handleRefreshSession(request, env, db, userId);
    if (path === '/api/auth/password' && method === 'POST') return handleChangePassword(request, db, userId);
    if (path === '/api/auth/sessions' && method === 'GET') return handleListSessions(request, db, userId);
    const sessionMatch = path.match(/^\/api\/auth\/sessions\/([0-9a-zA-Z_-]{16,128})$/);
    if (sessionMatch && method === 'DELETE') return handleRevokeSession(request, db, userId, sessionMatch[1]);
    if (path === '/api/auth/me' && method === 'GET') return handleMe(db, userId);

    // ── 花园资产 CRUD 统一路由（周记、笔记、收藏、提示词、随手记、阅读进度下沉至模块处理） ──
    const gardenRes = await handleGardenResourceApi(path, method, request, url, db, userId);
    if (gardenRes) return gardenRes;
    if (path === '/api/bookmarks/clip' && method === 'POST') return handleClipBookmark(request, env);

    // ── 阅读器书库云同步 (Reader Books) ── 正文存 R2，D1 只存书目
    if (path === '/api/reader/books' && method === 'GET') return handleListReaderBooks(db, userId, url);
    if (path === '/api/reader/books' && method === 'POST') return handlePutReaderBook(request, env, db, userId);
    const readerBookMatch = path.match(/^\/api\/reader\/books\/(.+)$/);
    if (readerBookMatch && method === 'GET') return handleGetReaderBook(readerBookMatch[1], env, db, userId);
    if (readerBookMatch && method === 'DELETE') return handleDeleteReaderBook(readerBookMatch[1], env, db, userId);

    // ── 增量同步与批处理 (Sync) ──
    if (path === '/api/sync/pull' && method === 'GET') return handleSyncPull(url, db, userId);
    if (path === '/api/sync/batch' && method === 'POST') return handleSyncBatch(request, db, userId);

    // ── 服务端全量导出（补充客户端拿不到的 D1 数据） ──
    if (path === '/api/export' && method === 'GET') return handleExport(db, userId);

    // ── 统计 ──
    if (path === '/api/stats/heatmap' && method === 'GET') return handleHeatmap(db, userId);

    // ── AI 记忆回响问答 (Chat & RAG) ── 实现在 src/ai.js
    if (path === '/api/ai/chat' && method === 'POST') return handleAiChat(request, env, db, userId);

    // ── AI 回顾与回响卡片 ──
    if (path === '/api/ai/review' && method === 'POST') return handleAiReview(env, db, userId);
    // ── 长期线索 → 行动（计划笔记 / 微信提醒） ──
    if (path === '/api/insights/threads' && method === 'GET') return handleInsightThreads(url, db, userId);
    if (path === '/api/reminders' && method === 'POST') return handleInsightReminder(request, db, userId);
    if (path === '/api/echo/generate' && method === 'POST') return handleEchoGenerate(request, env, ctx, db, userId);
    if (path === '/api/echo/cards' && method === 'GET') return handleGetEchoCards(db, userId);
    const echoCardMatch = path.match(/^\/api\/echo\/cards\/(\d+)$/);
    if (echoCardMatch && method === 'DELETE') return handleDeleteEchoCard(parseInt(echoCardMatch[1]), db, userId);

    // ── 审计扫描 ──
    if (path === '/api/audit/scan' && method === 'POST') return handleAuditScan(db, userId);

    // ── 全量数据备份邮件直发 ──
    if (path === '/api/backup/email' && method === 'POST') return handleBackupEmail(request, env, userId, db);

    return jsonResponse({ error: 'Not found' }, 404);
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const path = url.pathname;
        const method = request.method;

        // CORS 预检
        if (method === 'OPTIONS') {
            const origin = request.headers.get('Origin');
            const headers = applySecurityHeaders(new Headers({
                'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type, Authorization',
                'Access-Control-Allow-Credentials': 'true'
            }));
            if (isAllowedOrigin(origin)) {
                headers.set('Access-Control-Allow-Origin', origin);
                headers.set('Vary', 'Origin');
            }
            return new Response(null, { status: 204, headers });
        }

        // 声明长度明显超限：不进路由、不读请求体，直接拒绝
        const tooLarge = oversizedRequestResponse(request, MAX_REQUEST_BYTES);
        if (tooLarge) return withCors(tooLarge, request);

        try {
            const res = await router(path, method, request, env, ctx);
            if (res && res.status >= 500 && path !== '/api/health' && ctx && typeof ctx.waitUntil === 'function') {
                ctx.waitUntil(recordOpsEvent(env.DB, {
                    source: 'api',
                    severity: 'error',
                    fingerprint: `api:${method}:${path}:${res.status}`,
                    title: `API ${res.status} 异常 (${method} ${path})`,
                    summary: `HTTP ${res.status} on ${method} ${path}`
                }));
            }
            return withCors(res, request);
        } catch (err) {
            console.error('[api] unhandled error:', err);
            if (ctx && typeof ctx.waitUntil === 'function') {
                ctx.waitUntil(recordOpsEvent(env.DB, {
                    source: 'api',
                    severity: 'critical',
                    fingerprint: `api:unhandled:${method}:${path}`,
                    title: `Worker 未捕获异常 (${method} ${path})`,
                    summary: err && err.message ? err.message : String(err)
                }));
            }
            return withCors(jsonResponse({ error: '服务器内部错误' }, 500), request);
        }
    },

    // 定时任务：编排在 workers/src/maintenance.js —— 每分钟那条只跑 ClawBot 长轮询，
    // 每小时那条才跑 UGC 扫描与各类清理，避免每分钟触发把小时任务带着跑 60 遍。
    async scheduled(event, env, ctx) {
        await runScheduled(env, event, undefined, ctx);
    }
};
