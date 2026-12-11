# 架构与技术栈规范 (Architecture & Stack Rule)

> 本规范约束 Chillin 项目的前后端系统架构、技术选型边界与子域分工。聚焦**职责边界与架构红线**，不将易变的内部实现细节硬编码为教条。

---

## 1. 前端技术栈策略（轻量原生优先）

1. **默认原生直开**：
   * 前端默认采用 **HTML5 + Vanilla CSS + 原生 ES Modules (ESM)**，浏览器直接执行、所写即所得。
   * **工具引入分级**：
     * ✅ **允许按需引入轻量工具**：对研发或质量有明确帮助的零运行时负担工具（如 `jsconfig.json` + `tsc --noEmit` 静态类型检查、审计与发布脚本等）；
     * 💬 **大型工具/框架先商讨**：如未来某端确需引入打包器（Vite/Webpack 等）、视图框架（React/Vue 等）或 CSS 预处理器（Tailwind/Sass 等），**不得擅自引入，先向开发者说明收益与维护代价并征得同意**。
2. **安全自托管与体积意识**：
   * 第三方客户端安全库（如 DOMPurify 3.1.7）必须**自托管**于 `public/vendor/`，**严禁依赖第三方 CDN**（CSP `script-src` 仅放行 `'self'` 与内联脚本 sha256 白名单）；
   * **体积预算**：`public/` 下 JS 合计 gzip ≤ 265 KB、PWA CSS 合计 gzip ≤ 58 KB、Web CSS 合计 gzip ≤ 12 KB，由 `tests/architecture.test.mjs` 守护；重型视图样式（`public/css/reader.css`、`agent-goals.css`、`ops.css`）由 `feature-loader.js` 按路由注入。
3. **双端形态隔离**：
   * 移动端 PWA（`public/`：`app.js` + `public/js/` + `public/css/`）与桌面端 Web（`public/web/`：`app.js` + `js/views/`）UI 完全独立演进；共享底层能力（`state.js`、`api.js`、`sync-engine.js`、`wikilinks.js` 等）改动时同步验证双端。

---

## 2. 后端 Worker 模块化架构（单 Worker + 6 大子域）

后端运行在 **Cloudflare Workers (ESM)**，入口为 `workers/api.js`；结构化数据存 **Cloudflare D1 (SQLite)**，图片二进制、阅读器书籍正文与备份快照存 **Cloudflare R2**（桶 `chillin-media`）。

### 2.1 网关职责纯洁（废除机械行数红线）
* [`workers/api.js`](../../workers/api.js) 只做路由分发、CORS 预检、鉴权闸门与定时触发入口；
* **以职责为准，不以行数硬卡**：严禁在网关中直接编写业务 SQL 或直调外部大模型；不再设置 300 行硬红线，一切以功能清晰与后续迭代顺手为主。

### 2.2 六大业务子域总览（`workers/src/`）

业务逻辑按子域目录收拢，鼓励高内聚就地闭环，严禁为了压低单文件行数把完整业务硬拆为碎片：

| 子域目录 | 核心模块入口 | 领域职责 |
| :--- | :--- | :--- |
| `workers/src/core/` | [`workers/src/core/security.js`](../../workers/src/core/security.js)、[`workers/src/core/auth.js`](../../workers/src/core/auth.js)、[`workers/src/core/audit.js`](../../workers/src/core/audit.js)、[`workers/src/core/maintenance.js`](../../workers/src/core/maintenance.js) | 安全防线（PBKDF2/CORS/限流/魔数嗅探）、双轨会话与鉴权、UGC 审计、分钟级/小时级 Cron 编排与软预算守卫。 |
| `workers/src/garden/` | [`workers/src/garden/garden-resources.js`](../../workers/src/garden/garden-resources.js)、[`workers/src/garden/garden-sync.js`](../../workers/src/garden/garden-sync.js)、[`workers/src/garden/garden-media.js`](../../workers/src/garden/garden-media.js)、[`workers/src/garden/garden-books.js`](../../workers/src/garden/garden-books.js) 等 | 数字花园五大资产 CRUD 与网页剪藏、增量拉取/批量同步、R2 媒体与云书库、导出/备份邮件、回响卡片与长期线索聚类（`insights.js`）。 |
| `workers/src/ai/` | [`workers/src/ai/ai.js`](../../workers/src/ai/ai.js)、[`workers/src/ai/rag.js`](../../workers/src/ai/rag.js)、`ai-runtime.js`、`ai-tools.js`、`llm.js` 等 | Echo AI 问答编排、只读 Agent Function Calling 循环、FTS5+关联召回 RAG 引擎与 DeepSeek/Workers AI 适配。 |
| `workers/src/agent/` | [`workers/src/agent/agent-goals.js`](../../workers/src/agent/agent-goals.js)、`agent-executor.js`、`agent-approvals.js`、`agent-scheduler.js`、`agent-web.js` 等 | 自主目标拆解与状态机、每分钟后台租约续跑、写入/外发审批收件箱、只读联网检索与检查点重规划。 |
| `workers/src/bot/` | [`workers/src/bot/bot-claw.js`](../../workers/src/bot/bot-claw.js)、[`workers/src/bot/bot-commands.js`](../../workers/src/bot/bot-commands.js)、`bot-image-flow.js`、`bot-reminders.js`、`bot-weather.js` 等 | 微信 ClawBot（iLink 协议）长轮询、chat-first 对话编排、多图识图与待存批次、管家写入、定点提醒、主动关怀、健康打卡、和风天气与联网检索。 |
| `workers/src/ops/` | [`workers/src/ops/ops.js`](../../workers/src/ops/ops.js)、[`workers/src/ops/ops-tasks.js`](../../workers/src/ops/ops-tasks.js) | 跨仓 HMAC 运维事件接收、三元 SHA 一致性校验、Cron 15 分钟心跳节流、P95 耗时与失败率聚合。 |

---

## 3. 数据库与灾难恢复边界 (D1 + R2)

1. **迁移一致性**：表结构变动必须在 `migrations/` 下按顺序新增 `.sql` 迁移文件，禁止在运行时代码中执行破坏性无记录 DDL。
2. **边缘查询并发**：多表独立读取优先使用 `Promise.all` 并发执行，避免串行放大 RTT。
3. **完整备份与恢复顺序**：
   * 完整备份（`npm run backup:full`）必须同时覆盖 D1 SQL 与 R2 对象（因 D1 含 FTS5 虚表，走 `scripts/d1-export.mjs` 导出真实表，恢复时由迁移触发器重建 `memory_fts`）；
   * 恢复前必须通过 `npm run backup:verify` 校验 size 与 SHA-256；远端恢复顺序固定为 **R2 → D1**（`npm run restore:full -- <dir> --yes`）；
   * R2 二进制需定期复制到离线介质或异地桶。
