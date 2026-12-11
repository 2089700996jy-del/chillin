# Chillin 数字花园

> 一个**零构建**的个人「数字花园」：把随手记、周记、笔记、收藏、提示词、TXT 阅读与 AI 记忆回响收在一处，结构化数据存在自己的 Cloudflare D1 里，图片与书库文件存在 Cloudflare R2 里。

* 线上前端（Cloudflare Pages）：<https://chillin-bfc.pages.dev>
* 线上后端（Cloudflare Worker）：<https://chillin-api.2089700996jy.workers.dev>

## 功能一览

| 模块 | 你能做什么 |
| :--- | :--- |
| 🫧 随手记 | 1 秒记录想法；**含链接的随手记只渲染链接卡片**（v2.5.97 起不再抓取标题 / 封面 / 平台徽标）；支持图片附件；全屏图片灯箱；连续记录徽章与贡献热力图；支持按年/月筛选（离线全量保留） |
| 📓 周记 | 模块化卡片（烟火日常、音乐影音微件）、时序追加批注；支持按年/月筛选（离线全量保留） |
| 📝 笔记 | 长文撰写、草稿自动暂存与崩溃恢复、批注讨论流 |
| 🔖 收藏 | 网页 / 图片卡片，一键回跳原站 |
| 🧩 提示词库 | `{{变量}}` 模板参数化、填参预览、一键复制或直发 AI |
| 📖 阅读器 | TXT 导入自动分章（GBK / UTF-8）、章节树、三档主题；**云端书库**（v2.5.100）：正文存 R2，换设备打开书架即可下载续读；**进度双向同步**（v2.5.101）：打开时双向合并、断网进度排队补推、服务端按时间戳拒绝过期写入；**本机书架补传**（v2.5.102）：早年导入、云端还没有的书会自动重组正文补推到 R2（每次会话最多 3 本） |
| 🧠 AI 记忆回响 | 基于个人历史的全域 RAG 检索 + **只读 Agent 工具循环**（花园概览 / 最近记录 / 关键词检索 / 读取单条 / 周记 / 随手记 / 收藏 / 提示词 / 混合检索 / 长期线索），多轮代词继承、流式回答、工具轨迹可见、引用卡片一键回跳原文 |
| 🎯 目标执行 | 把长期目标拆成最多 8 个有依赖的任务，逐任务推进并持久化进度；**关闭页面后后台每分钟续跑一个任务**；支持暂停/继续/重试与租约回收；「保存为笔记 / 追加到已有笔记」走审批，Agent 任务可使用只读 web_search/fetch_url 查外部事实；创建目标后自动生成计划并开始执行，可勾选完成后自动发送 Bot（仍留审批记录）；也可主动提交保存/追加/发 Bot 提案但仍需审批；任务后检查点结果不足时只重规划剩余任务；单目标默认 48 次工具 / 30 分钟预算；暂停后可编辑目标或取消；有阻塞任务时“继续”会被拦截并引导重新规划；目标要求 Bot 发送但未审批时自动创建发送审批；**跨目标待审批集中收件箱**可一次处理；微信 Bot 也能建目标、看进度、排队继续、暂停与审批；目标按钮显示待审批数量；系统通知按设备去重；Bot 文本发送前自动把 Markdown 转成微信可读纯文本 |
| 🌱 长期线索 | 跨月份反复出现的念头会被聚成「正在生长的线索」：每条都带原文短句与日期，可一键写成带下一步 checklist 的笔记、设明晚 20:00 的微信提醒，或先放下 30 天；同一批线索也会进入 Bot 主动关怀，让它能说「你之前也想过这个，要不要继续」 |
| 🤖 微信 ClawBot | 设置弹层内直接扫码绑定/解绑（二维码有效期以微信服务端状态为准；扫码后轮询确认，重定向与已绑定/配对码等异常有明确提示；图片/链接/模型等慢处理交给 `ctx.waitUntil` 后台完成并主动回推）；绑定后可在微信里记事、收藏、存提示词、看列表（最近 10 条）、改/删（先预览或确认，删除只软删）、记交流偏好（反馈先确认）、发多图（默认逐张快速识图，问表格/图表/多图共同问题时深度看图）、提问、设提醒、健康打卡、建目标/看进度/排队继续/暂停、集中审批保存与追加笔记，主动关怀可随时关；聊天提示词按语境自然回应，不默认共情或给建议，主动关怀同用朋友口吻；文字与识图统一走 `deepseek-flash`，显式关闭 thinking |
| 🔍 命令面板 | `⌘K` / `Ctrl+K` 呼出：快捷指令 + 跨模块检索 + 关键词高亮 + 全键盘导航 |
| 📶 PWA | 全部前端模块（31 个 `js/` 模块 + `app.js`）离线预缓存、断网降级、重连自动补偿同步、版本热更新通知；**v2.5.165** 聚合拉取支持 keyset 游标分页（每页 100 条，逐页合并后仍保留全量离线缓存）；v2.5.166 推送订阅同步失败显式提示并可重试；v2.5.167 AI 回响来源在筛选/分页后可先扩窗再定位；**v2.5.190 同步冲突保护**：每记录保存云端基线，离线双端改同一条时进入冲突中心，可选保留本地/保留云端/手动合并，旧版本先存档可恢复；**v2.5.233 整页缩放锁定**：viewport 声明 + iOS 私有 `gesture*` 事件，双指放大不再缩放整页 |

## 技术栈

* **前端**：原生 HTML5 + Vanilla CSS + 原生 ES Modules（**无打包器、无视图框架**），首屏无框架开销；只预热入口 `app.js`，reader/upload/prompts/agent-goals 按路由动态 `import()`；模块 SW 走 stale-while-revalidate
* **后端**：Cloudflare Workers（`workers/api.js` 为纯路由网关，业务逻辑下沉 `workers/src/`）
* **数据**：**Cloudflare D1**（SQLite，45 个迁移 0001–0045，全部查询参数化绑定）存结构化数据；**Cloudflare R2**（桶 `chillin-media`）存图片二进制、阅读器书籍正文与 D1 备份快照，D1 只保留元数据
* **反向代理**：Cloudflare Pages Functions（`functions/api/[[path]].js`）把 `/api/*` 同源转发到 Worker
* **依赖**：运行时**零第三方请求**（DOMPurify 自托管于 `public/vendor/`），构建期仅 `wrangler` 与 `web-push`

## 目录结构

```
public/             Cloudflare Pages 的**发布目录**（build output directory，仓库其余内容不会被发布）
  index.html        单页容器（11 个视图 + 10 个弹层）
  app.js            启动装配：模块初始化、会话恢复、在线/离线
  style.css         全部样式（设计令牌 + Inset Grouped + 主题 + 骨架屏；单一强调色、无边框柔和阴影材质、首屏柔光渐变与留白节奏、悬浮胶囊底栏与滚动智能收起、窄屏思考轨迹头部单行收纳、移动端顶部留白收紧、PWA 更新提示去重、应用级深色主题）
  sw.js             Service Worker（预缓存全部模块，绝不把 JS 降级为 HTML）
  manifest.json     PWA 清单      _headers  安全响应头（CSP / HSTS …）      version.json  版本探测
  js/               31 个 ES 模块（auth / bot-claw-ui / ops / sync / feeds / insights / feature-loader / … / trusted-types）
  icons/            PWA 图标（180 / 192 / 512）
  vendor/           自托管第三方运行时（DOMPurify 3.1.7，字节与官方发布一致，见测试校验）
workers/api.js      网关路由、CORS、鉴权闸门、定时任务
workers/src/        48 个领域模块（security / security-network / security-crypto / auth /
                    garden-shared / garden-resources / garden-sync / garden-backup-mail / garden-media / garden-books /
                    garden-export / garden-echo / insights / rag / rag-index / llm / ai / ai-tools / agent-tools-expanded / ai-runtime / agent-store / agent-executor / agent-lifecycle / agent-scheduler / agent-goals / agent-approvals / agent-checkpoint / agent-web / audit / bot-commands / bot-garden / bot-agent-commands / bot-butler / bot-preferences /
                    bot-claw / bot-memory / bot-health / bot-outreach / bot-reminders /
                    bot-web / bot-weather / bot-media / bot-image-flow / bot-vision / bot-links /
                    ops / ops-tasks / maintenance）
migrations/         D1 迁移 0001–0045（含会话令牌哈希与元数据、共享限流、审计保留索引、阅读进度同步与写入保护、图片元数据/R2 搬迁、阅读器云端书库、created_at 东八区口径统一、微信 ClawBot 绑定表、Bot 对话上下文与「关于我」档案、Bot 主动关怀开关与发送审计、图片待存确认位、待存卡片元数据、Bot 定点提醒状态机、联网检索缓存、quick_feeds 时间默认值东八区重建、健康打卡每日一行 health_daily、Bot 提醒追问状态机与退避重试、长期记忆 FTS5 索引与关联召回、Bot 管家待确认动作、Bot 交流偏好、多图待存批次、Agent 目标/任务/运行/步骤/审批、Agent 单目标预算、Push 设备去重、Bot 最近入站 context_token、目标级 Bot 自动发送授权、天气每日记录与晨间关怀、微信 ClawBot 入站消息队列、系统运维与跨仓联动事件表）
tests/              Node 原生单测（node:test，零第三方测试框架）
functions/          Pages Functions 反向代理（**必须位于仓库根**，不能放进发布目录）
.agents/rules/      开发规约（架构 / UI / PWA 同步 / 安全 / 工程流程）
```

## 本地开发

> 需要 Node.js ≥ 22.5（`npm test` 的 `pretest` 会硬拦旧版本）。

前端是纯静态资源，任意静态服务器即可预览：

```bash
npx serve public                                       # 或 python -m http.server 8080 -d public
```

后端本地调试（需要 Wrangler 与本地 D1）：

```bash
npm install
npx wrangler d1 migrations apply DB --local
npx wrangler dev
```

> API 地址由 `public/js/config.js` 的 `resolveApiBase()` 决定：优先同源 `/api`，不可用时回退到 Worker 域名。

## 部署

```bash
# 0) R2 对象存储（首次部署必须：图片二进制、阅读器书籍正文与备份快照都放这里）
npx wrangler r2 bucket create chillin-media

# 1) 远端数据库迁移
npx wrangler d1 migrations apply DB --remote

# 2) 密钥（不要写入仓库）
npx wrangler secret put LLM_API_KEY        # DeepSeek 密钥；缺失时回退内置规则回复
npx wrangler secret put VISION_API_KEY     # 可选：识图密钥；缺省回落 LLM_API_KEY
npx wrangler secret put VAPID_PRIVATE_KEY  # Web Push 私钥
npx wrangler secret put RESEND_API_KEY     # 可选：备份邮件直发（缺失时前端自动降级为本地下载）
# 可选：BACKUP_EMAIL_ALLOWLIST="me@example.com,backup@example.com"（逗号分隔，不配则不限收件人）

# 3) 发布后端
npx wrangler deploy

# 4) 发布前端：推送到 main，由 Cloudflare Pages 构建静态资源
git push origin main
```

`wrangler.toml` 中 `ALLOW_REGISTRATION = "false"` 表示**注册默认关闭**（个人实例）；需要开放注册时改为 `"true"`。

> **升级顺序**：R2 建桶 → D1 迁移 → `npx wrangler deploy` → 推送前端。把二进制搬出 D1 是一次性维护动作，可随时执行（未搬迁的历史行仍从 D1 BLOB 读取，无需停机）：

```bash
node scripts/migrate-files-to-r2.mjs --dry-run    # 预演：列出待搬迁图片与目标对象键
node scripts/migrate-files-to-r2.mjs             # 实际搬迁并回填 r2_key/size
node scripts/migrate-files-to-r2.mjs --clear-data # 确认无误后清空 D1 里的 BLOB，彻底瘦身
```

### Pages 项目设置（远端状态，不在本仓库里）

| 设置 | 值 | 说明 |
| :--- | :--- | :--- |
| Build command | 空 | 无构建步骤，直接发布静态文件 |
| **Build output directory** | **§public§** | 仓库其余内容（§workers/§、§migrations/§、§tests/§、§.agents/§、文档等）**不会被发布** |
| Root directory | 空 | 仓库根；§functions/§ 必须留在根目录，不能放进 §public/§ |

> ⚠️ 本仓库**故意不在 §wrangler.toml§ 里写 §pages_build_output_dir§**：该文件是 Worker 配置（含 §main§ 与 D1 绑定），同一个文件无法同时作为 Pages 配置，混写会让 §wrangler§ 报错。改这项设置请走 Dashboard → Settings → Builds & deployments，或 §PATCH /accounts/{account_id}/pages/projects/chillin§ 的 §build_config.destination_dir§。

> 历史背景：迁移前发布目录为空 → Pages 发布整个仓库根，导致 §/workers/src/core/security.js§、§/migrations/*.sql§、§/tests/*§、§/AGENTS.md§ 等**可被公开下载**（无密钥泄露，因为 §.dev.vars§ / §backups/§ 从未入库）。现已改为只发布 §public/§。

> ⚠️ **升级顺序**：涉及后端接口或会话机制的改动，务必先 `npx wrangler deploy` 再推送前端，避免前端调用旧版 Worker。顺序写反时前端自己也救不了自己，所以 `public/js/pwa-update.js` 启动时会比对 Worker 的 `/api/app-version`：一旦发现自己比后端新，就弹一次「后端还停在 vX，请先 npx wrangler deploy」的提示（同一个旧版本每会话只提示一次，本地预览不触发）。

## 数据备份与恢复

数据分布在两处：**D1 存结构化数据**，**R2 存图片二进制 / 书籍正文 / 备份快照**。日常轻量快照仍可用 [scripts/backup-d1.mjs](scripts/backup-d1.mjs)，但真正的灾难恢复请用完整备份（**D1 + R2 二进制 + 校验清单**）：

```bash
npm run backup:full                    # D1 SQL + R2 每个对象 → backups/full-<UTC>/
npm run backup:full -- --no-r2         # 只导 D1 和清单，不下载 R2（会标记为不完整）
npm run backup:full -- --no-upload     # 不把 D1/清单副本推到 R2
npm run backup:verify -- backups/full-<UTC>   # 校验 D1 gzip、每个 R2 对象 size + SHA-256
npm run backup:drill                   # 独立临时目录里的本地恢复演练（按需手动执行）
```

* 完整备份目录含 `manifest.json`、`chillin-d1.sql.gz`、`r2/uploads/...`、`r2/books/...`；清单逐个记录 R2 key、size、SHA-256、MIME 与 D1 迁移版本。
* **D1 已含 FTS5**，`wrangler d1 export` 会直接报 “cannot export databases with virtual tables”；备份脚本改为从 `sqlite_master` 取 schema、只对真实表导数据，恢复时由 0034 的触发器重建 `memory_fts`。
* R2 二进制只在本地完整备份目录里；请定期把 `backups/full-*` 复制到**离线介质或另一个桶/账号**——源桶整体丢失时，只有这份目录能救命。R2 里的历史备份快照不重复打包，避免自我引用。
* `backups/` 已写入 `.gitignore`，**绝不会被提交**（含密码哈希、图片与书籍正文）。
* 一键恢复：`npm run restore:full -- backups/full-<UTC> --local`（本地演练）或 `-- --yes`（远端生产，先恢复 R2，再清空旧业务表并导入 D1；`--no-reset` 可保留旧表，`--dry-run` 只校验）。旧的 D1-only 恢复仍可用：`npm run restore -- backups/chillin-d1-<时间戳>.sql.gz --yes`。
* 日常 D1 回退优先利用 Cloudflare D1 **Time Travel**；外部可用性由 `.github/workflows/uptime-probe.yml` 每 30 分钟独立探测 Pages 首页与 Worker `/api/health?deep=1`。

## 可观测性

* `GET /api/health` —— 返回 `{ ok, version, time }`（附加 `?deep=1` 时额外探测 D1 与 R2 读写并返回 `dbOk` / `r2Ok`）；数据库探测失败时返回 503，可直接接 Uptime 监控；
* `npx wrangler tail` —— 实时查看线上 Worker 日志；
* 关键日志前缀：`[audit]`（违规扫描）、`[session]`（过期清理）、`[rate-limit]`（共享计数降级）、`[health]`（DB 探测失败）、`[upload]`、`[r2]`（备份快照保留清理）、`[reader-books]`（书库对象回收失败）。

## 质量门禁

提交前必须全部通过（详见 [`.agents/rules/engineering-workflow.md`](.agents/rules/engineering-workflow.md)）：

```bash
npm test                        # 单测 + 集成测试，必须 0 失败
npx wrangler deploy --dry-run   # 边缘预打包演练，必须 Exit Code 0
npm run ship -- --message "fix(x): ..." --push   # 一键：门禁 → 迁移校验 → 版本联动 → 校验提交信息 → 提交推送
```

> **文档同步按影响范围分级（软约束）**：改代码根据影响范围（L1 局部微调 / L2 领域演进 / L3 重大变更）分级决定检查与同步深度（杜绝无意义改写），核心测试与单一事实源由 [`tests/docs.test.mjs`](tests/docs.test.mjs) 自动化校验，详见 [`.agents/rules/engineering-workflow.md`](.agents/rules/engineering-workflow.md) §5。

> `npm run ship` 还会**校验远端 D1 迁移**：只要 `migrations/` 里存在未应用的迁移就直接中断发布。这一步必须有，因为本地测试会用 `fake-d1` 执行**全部**迁移，永远测不出「迁移没应用」这种漂移（`0019_reader_progress.sql` 曾因此漏应用 12 天，线上接口一直报 `no such table`）。离线或缺少凭据时仅告警放行，不会卡死发布。

### 测试布局

| 文件 | 覆盖范围 |
| :--- | :--- |
| [`tests/security.test.mjs`](tests/security.test.mjs) | 密码/令牌哈希、CSP 哈希与第三方域、共享限流与降级、代理 IP 取信、响应限长、**接口默认 no-store** |
| [`tests/sync.test.mjs`](tests/sync.test.mjs) | 时间格式解析、LWW 兜底合并、冲突指纹与冲突保留、脏数据选择与 id 补全 |
| [`tests/rag.test.mjs`](tests/rag.test.mjs) | 分词、停用词、时间范围解析、打分 |
| [`tests/agent.test.mjs`](tests/agent.test.mjs) | **只读 Agent 工具层**：工具契约与 JSON Schema 校验、未注册/越权参数拒绝、跨用户与软删隔离、最近时间窗、工具引用；Runtime 的多步调用、重复调用熔断、模型异常降级与收口（真实 SQLite 用例覆盖 D1 查询） |
| [`tests/agent-goals.test.mjs`](tests/agent-goals.test.mjs) | **Agent 目标与任务**：计划 JSON 校验（最多 8 个任务、依赖只认前序）、目标 CRUD 与跨用户隔离、逐任务执行与关闭页面后继续、不重复执行、失败重试耗尽、暂停拒绝推进、`save_note` 审批幂等/拒绝/跨用户隔离；后台 cron 每次只推进一个任务、租约防重复认领、暂停不抢跑、过期租约回收、跨目标审批收件箱按用户隔离且不返回全文、追加笔记审批校验归属且只追加一次；Agent 写入提案只落审批、同意后才写、校验归属；暂停后编辑重置计划、取消停止剩余任务；检查点只重规划未完成任务且保留已完成结果；BLOCKED 结果会暂停目标且继续被拦截、可重新规划剩余；自动发送勾选后完成时自动创建并同意发送审批；Bot Markdown 转纯文本；要求 Bot 发送时自动创建审批、未审批不完成；预算耗尽停止执行；10 个固定 Agent 评测目标；联网工具拒绝私网地址；发 Bot 审批未绑定/失败不假装成功；Bot 目标命令只排队不执行、审批命令复用收件箱 |
| [`tests/search.test.mjs`](tests/search.test.mjs) | 关键词高亮与 HTML 转义 |
| [`tests/sw.test.mjs`](tests/sw.test.mjs) | 预缓存清单完整性、modulepreload 路径/依赖图门禁、模块 SWR、模块请求绝不回退 index.html |
| [`tests/pwa-update.test.mjs`](tests/pwa-update.test.mjs) | 同一次更新只留一条 banner、自动刷新不叠 toast（最小 DOM/SW/定时器桩直接跑 `initPwaUpdates()`） |
| [`tests/architecture.test.mjs`](tests/architecture.test.mjs) | 网关 300 行红线、子域模块 500 行上限、网关无 SQL、健康检查公开、前端首屏体积预算 |
| [`tests/garden.test.mjs`](tests/garden.test.mjs) | 资源 CRUD、跨用户归属、软删墓碑、批量同步、**乐观锁冲突拒绝与 force_sync**、keyset 游标分页、热力图（真实 SQLite） |
| [`tests/auth.test.mjs`](tests/auth.test.mjs) | 会话哈希落库、刷新轮换、设备列表、单设备/全端退出、**改密校验旧密码并只保留当前会话**、Push 订阅按 device_id 去重且不同设备各留一条（真实 SQLite） |
| [`tests/media.test.mjs`](tests/media.test.mjs) | 图片字节入 R2、Range/206 下发、令牌拒绝、历史 D1 BLOB 兼容、无绑定兜底写入、备份保留策略 |
| [`tests/books.test.mjs`](tests/books.test.mjs) | 书目元数据 + R2 正文、跨用户隔离、同指纹 upsert、软删回收对象、删书连带清进度 |
| [`tests/router.test.mjs`](tests/router.test.mjs) | 网关级接线：书库 CRUD、图片上传与令牌下发、未知子路径 404（走真实会话 Cookie） |
| [`tests/backup.test.mjs`](tests/backup.test.mjs) | crc32 校验、ZIP 结构、备份打包内容、**服务端导出并入与离线降级**、Resend 邮件降级、**备份邮件限流/收件人白名单/文件名净化**、备份守卫状态机、**完整 D1+R2 清单的 size/SHA-256 校验与路径穿越防护** |
| [`tests/evergreen.test.mjs`](tests/evergreen.test.mjs) | 中英混排词数统计、主题标签合法性、时间跨度解析、目录页生命周期 |
| [`tests/reader.test.mjs`](tests/reader.test.mjs) | TXT 解码（UTF-8 优先、GBK 兜底）、阅读进度写入保护（更旧写入被拒）、百分比夹紧与跨用户隔离 |
| [`tests/wikilinks.test.mjs`](tests/wikilinks.test.mjs) | `[[wiki]]` 解析与别名、XSS 防护、反向链接与摘要、Markdown 图片/链接渲染 |
| [`tests/ops.test.mjs`](tests/ops.test.mjs) | 系统运维：Cron 心跳节流与故障去重、HMAC 分源验签与 `payload_sha256` 幂等、`db.batch()` 原子告警与 QA 乱序防护、`latestRun` 分离、ClawBot 锁故障隔离、三元 SHA 一致性与 Backup Verify CLI |
| [`tests/css.test.mjs`](tests/css.test.mjs) | 样式卫生：死动画、重复/空声明块、静默失效的 `var()`、`!important` 棘轮、过渡属性白名单、层级令牌、模糊层与单组件定义块棘轮、深色主题层与灰度分量令牌、深色下会失明的 Tailwind 色阶与链接色令牌、**亮/暗 24 组对比度实算（WCAG AA）与键盘焦点可见门禁** |
| [`tests/a11y.test.mjs`](tests/a11y.test.mjs) | 静态外壳可访问性：表单控件的可访问名称、重复 id、img alt、外观主题控件的可访问名称与首帧主题应用、**toast live region 与错误 alert 角色** |
| [`tests/bot-claw.test.mjs`](tests/bot-claw.test.mjs) | 微信 ClawBot（iLink 协议）：请求头与 uint32 识别码、二维码/确认/解绑生命周期、扫码重定向主机切换与 binded_redirect/need_verifycode 异常终态、长轮询游标持久化与排重、`ctx.waitUntil` 后台处理慢消息、**默认只聊天、不写花园**（仅保留短期上下文）、显式「记录：…」才写入随手记、模型失败时自然兜底且不推销记录、关于我档案的记住/遗忘、**应用内档案接口的增改查删与跨用户隔离**、**来源脚注按需触发（默认不附「依据：」，联网答案默认也不带「来源：」）**、来源标签统一成「[类型] YYYY-MM-DD」、脏 baseurl 拒绝与失败只记错误、**微信发图落成带图随手记（`item.type=2` 识别 → 明文魔数 → **AES-128-ECB + PKCS7** 解密（`aeskey` 32 位 hex，另兼容 `media.aes_key` 与「hex 再 base64」中间层，CBC 两种 IV 兜底），直链与带授权参数的地址都试，图取不到就如实告知且不落库）** |
| [`tests/insights.test.mjs`](tests/insights.test.mjs) | 长期线索：显式标签与中文词组抽取、跨月且 ≥14 天才成线、同日重复/无共同主题不硬凑、证据带日期、Bot 候选复用、180 天用户隔离、线索转微信提醒落库（真实 SQLite） |
| [`tests/bot-health.test.mjs`](tests/bot-health.test.mjs) | 健康打卡：一句话解析出步数/睡眠/中高强度/静息心率/体重（斤折半、千分位）、越界值点名不写库、只认显式格式不劫持聊天、一天一行 UPSERT 只覆盖本次字段、日期一律东八区、汇总只统计真的记过该字段的天（真实 SQLite） |
| [`tests/bot-outreach.test.mjs`](tests/bot-outreach.test.mjs) | Bot 主动关怀：东八区时窗与当天唯一开口时刻、每天至多一次、刚聊完 30 分钟内不插嘴、6 小时内聊过时把最近对话当背景、只用 3 天前旧素材、随机频率闸门、模型 SKIP 否决权、内容安全、发送失败与开关接口、**主动消息写进对话记忆（带出处）**（真实 SQLite） |
| [`tests/bot-reminders.test.mjs`](tests/bot-reminders.test.mjs) | 定点提醒：中文数字与相对/绝对时刻解析、越界与「已经过去」一律反问不猜、只软删的取消、到点必达与 10 分钟只追问一次（慢任务 2 小时）、追问失败退避重试与次数上限、超 2 小时不补发、发送失败退回 pending、同一分钟幂等（真实 SQLite） |
| [`tests/bot-web.test.mjs`](tests/bot-web.test.mjs) | 联网检索：三档分流闸门（花园线索强制回本地）、上游 DeepSeek/Jina 双形态 JSON 与 markdown 解析去重、`need_content` 正文优先于 summary、相对时间并成具体日期（东八区）、半截 JSON 一律不当来源、失败分类与文案、6 小时缓存与每人每天 100 次上限（命中缓存不扣额度）与每分钟 2 次突发闸、合成死线退化与出处按需（真实 SQLite）；v2.5.150 起先做 4s 死线的检索词规划（`planWebQueries`）再多条并行检索（最多 3 条、按 `rerank_score` 去重排序、部分失败不影响整体）；上游适配层统一在 `workers/src/bot/bot-web.js` |
| [`tests/bot-weather.test.mjs`](tests/bot-weather.test.mjs) | 和风天气：Ed25519 JWT 与 API Key 双模认证、24h 逐小时极温与降水区间提取、昨日温差与昼夜温差计算、8:00 晨间关怀「无事不扰」静默门禁、白天随手查（真实 SQLite） |
| [`tests/web-separation.test.mjs`](tests/web-separation.test.mjs) | Web/PWA 隔离：桌面端 `/` 自动分流 `/web/`、移动端与 standalone PWA 留守 `/`、`/web/` 样式隔离与 CSP/Trusted Types 合规 |
| [`tests/knowledge-base.test.mjs`](tests/knowledge-base.test.mjs) | 个人知识库：网页剪藏接口 SSRF 拦截、标题链接注入清洗与无 LLM 摘要兜底 |
| [`tests/docs.test.mjs`](tests/docs.test.mjs) | **文档一致性门禁**：README 的模块数 / 迁移范围 / 测试套件数必须等于磁盘真实数量、架构规约模块表必须覆盖全部 `workers/src/*.js`、各文档版本号必须一致 |

> 标注「真实 SQLite」的用例用 `node:sqlite`（Node ≥ 22.5）在内存库里**依次执行 migrations/**，因此同时验证了「处理函数 → SQL → 数据库结构」的一致性；CI 与本地发布统一以 Node ≥ 22.5 为基线，不再保留 Node 20 兼容矩阵。

发布时用脚本联动 **7 处**版本号（`package.json`、`public/version.json`、`public/js/version.js`、`public/sw.js`、`public/index.html`、`workers/api.js`、`PROGRESS.md`），**不要手改单个文件**：

```bash
npm run bump          # patch +1，同时递增 Service Worker 缓存版本
npm run bump:minor
```

## 安全要点

* **密码**：PBKDF2-SHA256，10 万次迭代（Cloudflare Workers WebCrypto 硬上限；60 万次会导致边缘登录/注册 500）+ 每用户 16 字节随机盐；旧哈希在登录成功后就地升级；登录后可自助改密（先验旧密码，成功后只保留当前会话、其它设备立即失效）
* **会话**：`HttpOnly` + `SameSite=Lax`（HTTPS 附带 `Secure`）Cookie，同时兼容旧版 `Bearer` 令牌；**数据库只保存令牌的 SHA-256 摘要**；支持「全部退出」
* **限流**：内存桶快速拒绝 + D1 跨实例共享计数（登录 / 注册 / 上传 / AI 问答 / 改密 / 导出 / 备份邮件 3 封每小时），D1 异常时自动降级不阻断业务
* **输入**：SQL 全参数化、富文本 DOMPurify 白名单清洗、图片二进制魔数嗅探；**所有 JSON 入口都经 `readJsonCapped` 限长**（书籍 20MB、备份邮件 12MB、批量同步 4MB + 每种资源 200 条 + 单条 200KB、资源 CRUD 512KB、阅读进度 8KB、账号接口 8KB、AI 问答 256KB + 问题 ≤4000 字 + 历史 ≤20 条），网关另有一道 **21MB 声明长度兜底**（新入口忘了设上限也不会被撑爆）——超限在**读取过程中**就中止，不会先把超大请求读进内存
* **响应头**：CSP（`script-src` 已去除 `'unsafe-inline'`，内联脚本用 sha256 白名单，且**不再放行任何第三方脚本域**——DOMPurify 已自托管到 `vendor/`）、HSTS、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`，见 [`public/_headers`](public/_headers) 与 `workers/src/core/security.js`
* **HTML 注入收口**：全站 `innerHTML` 写入统一经过 [`public/js/trusted-types.js`](public/js/trusted-types.js) 的 `setHtml()`（Trusted Types 策略 `chillin#html`，测试会拦截绕过行为）；CSP **已强制启用** `require-trusted-types-for 'script'`，绕过 `setHtml()` 的赋值会被浏览器直接拒绝

## 开发规约

本仓库以 [`.agents/rules/`](.agents/rules) 为最高开发规约，其中五条底线：**零构建**、Worker 网关保持精简、**离线绝不把 JS 降级为 HTML**、同步只推 `_dirty` 差异、提交前双卡点全部通过。

## 许可

当前为**保留所有权利（All rights reserved）**，详见 [LICENSE](LICENSE)；如需开放使用请把该文件替换为 MIT / Apache-2.0 等许可证全文。
