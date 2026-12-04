# 更新日志 (CHANGELOG)

> 本文件由 `npm run changelog` 从 git 提交历史自动生成，请勿手工编辑。
> 生成时间：2026-12-04T09:19:21.041Z · 提交数：628

## 2026-12-04

### ✨ 新功能

- add web bookmark clipping with adversarial hardening
- add wikilinks, feeds-to-note synthesis, and search/AI source links
- add prompts subtab to web bookmarks view
- auto-refresh ops status on focus and pending QA
- show QA and deploy status details in SHA panel
- add 14-day rhythm and memory walk to workbench
- redesign web workbench layout and simplify agent view
- **web**: bridge P2 weeklies/AI echo and P3 security/backup drawers
- **web**: bridge P0 ops/search and P1 garden/agent features

### 🐛 缺陷修复

- vertically center action-btns row in feeds compose bar
- ignore long-poll nearTimeout and align web UI grid
- locate ops attention directly, dedupe feed tags, and search tags in feeds
- stop flagging low-frequency cron heartbeatStale as ops failure
- hide noisy ops alerts from workbench home
- **sw**: bypass /web/ in PWA service worker and update stale SW
- **web**: resolve sessionInitPromise deadlock and settings flex overlap
- **web**: support bidirectional card toggles and smooth in-place SHA drawer
- **web**: polish ops transparency, toast, drafts, upload, and agent details

### 🔧 杂务

- restore previous web UI layout styling
- simplify web labels and clean browser tab title

## 2026-12-03

### ✨ 新功能

- **web**: separate Web UI from PWA and launch Corbel ops workbench

### 🐛 缺陷修复

- **web**: guard /api/ops/overview for non-admin users
- **web**: use parsed JSON response from apiRequest
- **web**: fix relative import paths for router and ui in web app
- **web**: always reveal auth or app screen on boot
- **ops**: resolve legacy qa:<repo>:latest alert fingerprint on latest QA completion
- **ops,ci**: guard QA alerts by latest run per workflow and decouple deploy-worker, ops-report, and notify-qa
- **ops,claw**: make ops alert persistence atomic in D1 batch, add poll lock fault matrix, and fail-fast CI ops reporting
- **ops,claw**: atomic ops-events idempotency, latestRun tracking, strict poll lock, and deploy-before-QA CI

### 📝 文档

- **cleanup**: remove archived docs and architecture report, align version bump to 7 anchors
- **ops**: sync PROGRESS and README with atomic QA alerts, decoupled CI, and test-repo coverage

## 2026-12-01

### 🐛 缺陷修复

- **sync**: detect same-second content changes in hasResourceListChanged

### ⚡ 性能优化

- **cron**: throttle ClawBot idle writes, add poll overlap lock, and tier maintenance schedules

### ♻️ 重构

- **ops**: restore staging D1 via in-memory sqlite and parameterized D1 HTTP API
- **ops**: remove BLOB SQL splitting workaround after cleaning redundant D1 files.data

### 🧪 测试

- **bot-claw**: pin nowMs in multi-account priority test to avoid minute-rotation flakiness

### 📝 文档

- **ops**: align module counts, tiered cron, and uptime probe with codebase

### 🔧 杂务

- **ops**: focus ops on daily health, 5xx/consistency tracking, Time Travel guard, and uptime probe
- **agents**: prune generic skills, add gemini-frontend-design, and unlock desktop UI in rules

## 2026-11-30

### ✨ 新功能

- **ops**: add ops telemetry, HMAC event receiver, runtime SHA, and desktop ops console

### 🐛 缺陷修复

- **ops**: support column-listed INSERT and hex BLOB chunking via unhex in staging-restore
- **ops**: split oversized single-row INSERTs into <=24KB UPDATE appends for D1 staging restore
- **ops**: drop memory_fts virtual table without touching FTS5 shadow tables in staging-restore
- **ops**: retry transient Cloudflare D1 7500 errors in queryD1Json
- **ops**: reduce staging-restore SQL chunk size to 64KB for D1 limit
- **ops**: chunk SQL execution in staging-restore to avoid D1 SQLITE_TOOBIG
- **ops**: also log wrangler stdout on --json D1 export failure
- **ops**: pass CLOUDFLARE_ACCOUNT_ID and surface wrangler stderr in D1 export
- **cron,rag**: pass scheduledMs to weather care and use dynamic last-week dates in rag test
- **bot**: fallback retry on stale context_token and persist push errors (v2.5.288)

### 🤖 持续集成

- **ops**: add weekly backup-verify and isolated staging-restore workflows

## 2026-11-27

### 🐛 缺陷修复

- **backup**: add D1 SQL preflight, persist-to support, and _cf_* export filter
- support --persist-to in restore scripts and reader tabindex
- **reader**: hide delete behind long-press and remove top-right resplit button (v2.5.287)
- **ui**: align sync-status breathing dot vertically with nav-right icons (v2.5.283)

## 2026-11-26

### 🐛 缺陷修复

- **a11y**: resolve bookmark, dark mode tab/badge, and nav-brand contrast issues
- offline-bar hidden pointer block, delete book 403, startup refresh cooldown, and WCAG contrast (v2.5.282)

### 🎨 样式

- **a11y**: raise dark mode inactive tab contrast to #AEAEB2
- **a11y**: brighten dark mode link/tab blue to #79C0FF

## 2026-11-25

### 🐛 缺陷修复

- block cross-account DELETE, improve light contrast, and gate init session refresh
- resolve BUG-007 sync render, BUG-006 PUT 500, BUG-002 401 init race, BUG-005 contrast (v2.5.281)
- **reader**: preserve punctuated chapter titles and prevent cloud update loop (v2.5.280)
- **frontend**: fix search PointerEvent, auth refresh race, PWA claim reload, bottom nav inert, upload lock, contrast and SVG (v2.5.279)
- **bot-reminders**: harden adversarial regex isolation, reschedule dedup, and pending-action guard (v2.5.278)
- **bot-reminders**: support natural-language cancel/reschedule, batch same-time delivery, and hide fired items in list (v2.5.277)
- **reader,pwa**: add cloud book update detection, resplit, and versioned lazy loading (v2.5.276)

## 2026-11-24

### 🐛 缺陷修复

- cascade expire approvals on updateGoal and guard paused startGoal v2.5.275
- agent state machine hardening and anti-zombie guards v2.5.274
- isolate deletion tombstones with compound resource-id keys (v2.5.273)
- **agent-goals,bot-claw**: resolve choice proposal deadlock, retryTask cron unblocking, and mutex memory leak (v2.5.272)
- **bot-claw**: introduce D1 inbox queue with user-level FIFO ordering (v2.5.271)
- **bot,reader,security**: 修复微信 ClawBot 毒丸死锁与并发、SSRF IPv6 绕过与阅读器跨端软删同步 (v2.5.270)
- **bot**: 修复晨报滑动容错窗、多轮RAG范围隔离与列表规整
- **weather**: 绑定正式Key ID (CGPNHGVCQP) 并修复预警路由与空数据假象

## 2026-11-23

### 🐛 缺陷修复

- **reader**: 彻底移除启动阻塞式重构，解决书籍无法打开与大文本内存溢出，补全对抗性审查
- **reader**: 优化长篇分卷目录与章节标题解析，修复多端进度前后偏移
- **bot**: 修复微信 Markdown 单换行折叠问题，优化记录列表多行排版体验
- **bot**: 修复时段查询与结构词检索漏查问题，支持随手记等容器全量召回
- **sync**: 云端复活数据自动清除本地墓碑，解除移动端软删除过滤死锁
- **audit**: 移除敏感词扫描中的引流等正常词汇防误杀，彻底根治周记同步丢失与覆盖

## 2026-11-20

### 🐛 缺陷修复

- **bot**: 修复bot模块与草稿同步链路混沌审计缺陷并补全测试
- **upload,sync**: release preview objectURL on failure, align image format fallback, eliminate duplicate local writes, and optimize startup hydration comparison
- **reader**: ensure old reader db migration fails safely on read error and preserves legacy db

### ♻️ 重构

- **tests**: slim test suite by removing brittle baselines and consolidating fragmented assertions

### 📝 文档

- **rules**: convert line count and module count into soft constraints, and establish blast-radius-driven inspection depth

### 🎨 样式

- **tests**: format bot-claw test fixtures

## 2026-11-19

### 🐛 缺陷修复

- **media**: 提升图片上传上限至15MB并支持即时乐观封面预览
- **weeklies**: 修复移动端封面直传瞬态激活丢失与跨端周记同步渲染
- **weeklies**: 彻底修复移动端封面图上传点击无效与周记无图同步死锁 (v2.5.259)
- **sync**: 深度根治周记大图与ID注水死锁，支持Base64直传R2与黄点直点同步 (v2.5.257)
- **sync**: 自动升级周记模版ID并清除虚假冲突，彻底解开同步死锁 (v2.5.255)

### ♻️ 重构

- **bot**: heal fragmented twin modules and de-escalate architecture gates

## 2026-11-18

### 🐛 缺陷修复

- **sync**: 修复周记单条推送未刷新DOM与模版ID越权拦截导致的黄点滞留问题 (v2.5.254)

### ♻️ 重构

- **frontend**: 第三阶段重构完成：抽离bot-claw-ui模块并统一IndexedDB本地存储层
- **bot**: 第二阶段重构完成：抽离bot-agent-commands并重构6大领域命令分发表
- **arch**: 第一阶段重构完成：解除500行物理死线枷锁、清除运行时DDL并消除周记实体四重异名

## 2026-11-16

### 🐛 缺陷修复

- **ci**: 同步架构报告D1迁移事实、清理健康矩阵过期测试路径并规范双轨发布
- **ci**: 同步架构报告D1迁移事实、清理健康矩阵过期测试路径并为CI注入远端D1迁移预执行
- **bot**: 微信排版紧凑化收缩连续换行符消除气泡物理空行
- **bot**: 完整回滚用户自定义INFP对话人格并修复反思问答误触RAG导致无回复缺陷
- **bot**: 升级微信Bot对话人格与消除复杂慢问答异步丟包
- **bot**: 修复ClawBot微信重定向节点覆写与长轮询饥饿缺陷

## 2026-11-13

### 🐛 缺陷修复

- **bot**: 修复ClawBot二维码网页链接无法渲染为图片与移动端直达缺失
- **auth,weather**: 修复ClawBot扫码切台恢复与晨报查重D1幂等熔断
- **sync,reader**: 修复keepalive体积超限隐患与阅读器切回前台跨设备对齐
- **audit**: 修复全局静态契约扫描72处隐患并补齐移动端阅读器keepalive跨端同步
- **weather**: 修复城市解析误吞动词前缀与生活通用后缀漏洞
- **reader**: 修复多设备阅读进度未对齐与误覆盖云端进度问题

## 2026-11-12

### ✨ 新功能

- **ai**: 全链路打磨提示词与降级话术为安静克制 INFP 风格
- **bot**: 升级聊天人格为人设克制平缓的 INFP

### 🐛 缺陷修复

- **ui**: remove harsh focus outlines on seamless inputs and paper editor
- sync cancelReminder index with listReminders and allow completing fired reminders by keyword
- reminders only alert and do not write to quick_feeds

## 2026-11-11

### ✨ 新功能

- **weather**: 绑定用户开发者ID (Q9838E560C) 补全 JWT Payload iss (v2.5.243)
- **weather**: 绑定用户专属 API Host (kn359j8pjc.re.qweatherapi.com)
- **weather**: 绑定用户专属项目与凭据ID默认值容错 (v2.5.243)
- **weather**: 增强私钥与变量容错，新增天气诊断命令 (v2.5.243)
- **weather**: 支持 QWeather 专属 API Host 与商用域名双向回退容错
- **bot**: 接入和风天气 Ed25519 JWT 认证与 8:00 晨报智能关怀 (v2.5.243)
- **rag**: 完成第三阶段数字花园知识统一 (v2.5.241)
- **bot**: 完成第二阶段 AI 对话智能与认知升级 (v2.5.240)
- **bot**: 恢复 11月8日经典 UI 布局并上线个人记忆核心 (v2.5.239)

### 🐛 缺陷修复

- **security**: sanitize diagnose output, prevent turn saving, and pin qweather vars in wrangler.toml
- **weather**: idempotency deduplication, cache bounding, and credential cleanup
- **weather**: 遵循官方规范严格单一使用 X-QW-Api-Key Header (v2.5.244)
- **weather**: 补齐 Payload iss 并兼容 X-QW-Api-Key 请求头 (v2.5.244)
- **weather**: 严格遵循和风官方规范规范化 JWT Claims 并输出诊断 Token (v2.5.244)
- **weather**: 优化模块行数并输出接口原始错误提示 (v2.5.243)
- **weather**: 修复城市解析正则与微信Markdown排版错乱 (v2.5.243)
- **weather**: 增强天气表惰性创建守卫与异常防护
- **bot**: 修复主动关怀素材排重逻辑与跳过假性耗尽问题 (v2.5.242)

### ⏪ 回滚

- **ui**: 回退全站 UI 与布局至 11月8日状态 (v2.5.238)

## 2026-11-10

### 🐛 缺陷修复

- **pwa**: 修复切回前台冗余请求并为系统推送增加设备去重与固定Tag

### 🔧 杂务

- **skills**: 清理 function-testing、conservative-code-edits 与 konsta-ios-ui 冗余技能

## 2026-11-09

### ✨ 新功能

- **layout**: 铺满宽屏工作台消除右侧留白，顶栏增加深色/浅色一键切换按钮 (v2.5.236)
- **ui**: 落地 Linear / Apple Notes 视觉重构 (v2.5.234) - 拔除光晕光斑、收拢10px发丝边框与全站极简排版
- **ui**: 全站极简纯净化重构，对标 Linear 与 Apple Notes 四简原则
- **notes**: deliver desktop split-view workstation (v2.5.226)

### 🐛 缺陷修复

- **ui**: 收敛宽屏选择器消除全站串扰，隔离双链边框并增加深浅外观自适应图标

### 🤖 持续集成

- 接入 Cloudflare Worker 自动化部署流水线 (deploy-worker)

### 🎨 样式

- **notes**: 落地 Apple Notes 极简纯净双栏，移除横线信纸与蓝色选中框 (v2.5.235)

## 2026-11-07

### ✨ 新功能

- **pwa**: lock page zoom on mobile
- **pwa**: guard against deploying frontend ahead of worker

### 🐛 缺陷修复

- **ui**: theme-aware AI trace cards, nav username and wikilink borders
- **reader**: keep iOS PWA reader background on paper color
- **reader**: drop app glow in reader mode to remove paper seam
- **reader**: make reader theme colors self-contained
- **ui**: 消除随想输入框软键盘聚焦生硬边框，增加国内 DoH 节点兜底

### 🎨 样式

- **feeds**: soften composer divider in dark theme

## 2026-11-06

### 📝 文档

- add phase-by-phase implementation and operation manual in archive

## 2026-11-04

### ✨ 新功能

- **ui**: deliver desktop left sidebar workstation & 3-column agent cockpit (v2.5.225)
- **daily-routine**: deliver silky smooth daily todo, instant capture, low-noise bot feedback, and today loop (v2.5.224)
- **agent**: P0 稳定性与日常闭环打通 (待办/提醒防重, 游标防丢, 聊天待办打通, Web操作栏) v2.5.223
- **agent**: 落地 Autoloop 四大核心机制（指令隔离防注入、自主休眠唤醒、排队事件消抖合并、选择题表单审批）

## 2026-11-03

### ✨ 新功能

- **agent**: 细化全局看板五维指标区分单目标上限，加固双栈DNS安全测试
- **agent**: 彻底消除任务重规划序号竞争，上线全局多目标协同看板与真实状态槽位
- **agent**: 实现 Super-Agent Router+多Worker并发架构、监督矩阵面板与代读信任边界加固
- **agent**: 融入 Personal Agent 画像与 Super-Agent 蒸馏成果看板
- **agent**: 增强联网安全边界与可观测性面板
- **ux**: 按需加载、同步状态提示、标签直达、Zen阅读与双链拓扑图

### 🐛 缺陷修复

- **agent**: 彻底修复 Cloudflare 运行时 DNS 兼容性（DoH+resolve4/6 双栈）与并发任务重规划竞争
- **agent**: 接入生产级真实 DNS 解析与 Rebinding 防护
- **pwa**: 消除版本更新重载后的二次弹窗
- **security**: 修复 agent-web SSRF 漏洞与统一架构文档模块数

## 2026-11-02

### ✨ 新功能

- **bot**: 优化排版、自动开始与目标级自动发送
- **agent**: 联网工具、Bot 发送审批与阻塞暂停
- **agent**: 检查点重规划与目标预算
- **agent**: Agent 主动写入提案与目标编辑取消
- **bot**: 接入目标 Agent 与完成通知
- **agent**: 增加追加笔记受控写入
- **agent**: 增加跨目标审批收件箱
- **agent**: 关闭页面后自动续跑目标
- **agent**: 扩展阶段3只读工具
- **agent**: 完成阶段2目标与任务系统

### 🐛 缺陷修复

- **bot**: 修复主动发送 context_token 与防连点
- **agent**: 失败阻塞目标可直接重规划剩余
- **agent**: 拦截阻塞继续并强制发送审批
- **agent**: 限制联网抓取体积
- **push**: 按设备去重推送订阅
- **agent**: 过期审批可重新发起

### 📝 文档

- 补充 Node 22.5 本地开发要求
- 更新 v2.5.195 CHANGELOG
- 记录 0038 已应用与 v2.5.195 发布

### 🔧 杂务

- **tooling**: 收口 Node 22.5 基线

## 2026-10-30

### ✨ 新功能

- **insights**: turn recurring threads into next steps
- **sync**: add edit conflict protection with recoverable snapshots
- **backup**: 完整 D1+R2 灾难恢复清单、校验与一键恢复
- **bot**: 多图快速识图与深度看图
- **bot**: 增加独立交流偏好与反馈确认
- **bot**: 管家支持列表编辑删除并确认软删
- **bot**: 管家可收藏与保存提示词
- 长期记忆全历史召回与关联扩展

### 🐛 缺陷修复

- **auth**: cap PBKDF2 iterations at Workers limit
- **ui**: regroup account security settings
- **insights**: filter generic pronoun topics
- **sync**: normalize conflict signatures for legacy field aliases

### 🧪 测试

- 覆盖两字中文记忆召回

### 📝 文档

- **architecture**: sync frontend gzip budget
- **bot**: 说明管家列表上限与确认流程
- **bot**: 补充管家管理能力说明
- 同步长期记忆模块计数

### 🎨 样式

- **account**: keep primary action at 44px
- **insights**: align dismiss action with card buttons

### 🔧 杂务

- 清理死导入与空实现

## 2026-10-29

### ✨ 新功能

- **bot**: 文字与识图切到 deepseek-flash 并关闭 thinking

### 🐛 缺陷修复

- **bot**: 聊天失败改自然兜底，修正旧人设注释
- **pwa**: 同一次更新只保留一条提示，去掉 banner+toast 重复
- **home**: 收紧移动端顶部留白，让 Chillin 标题上移
- **home**: 窄屏思考轨迹头部按钮收回一行，去掉右侧空白

### 🧪 测试

- **pwa**: 守住同一次更新只出现一条提示

## 2026-10-28

### ✨ 新功能

- **bot**: 主动关怀改为朋友口吻，去掉伴侣称呼
- **bot**: 聊天改为自然朋友式交流，去掉默认共情与固定篇幅
- **ui**: 移动底栏滚动智能收起，向上滚动恢复
- **sync**: 聚合拉取支持游标分页与周记分批渲染
- **timeline**: 周记与随手记支持按年/月筛选

### 🐛 缺陷修复

- **claw**: 补齐扫码重定向与异常终态恢复
- **reminder**: 追问改为 10 分钟并按退避重试
- **echo**: AI 回响来源在筛选/分页后先扩窗再定位
- **push**: 订阅同步失败不再静默，提供重试入口

### ⚡ 性能优化

- **web**: reader/upload/prompts 路由级懒加载 + 模块 SW stale-while-revalidate
- **web**: 回滚 12 个模块预加载，只预热 app.js 入口
- **web**: 预加载 12 个首屏关键模块并加依赖图门禁
- **claw**: 慢消息转 waitUntil 后台处理并主动回推

### 🧪 测试

- **bot**: 守住无主题短句不注入最近记忆

### 🎨 样式

- **ui**: 移动底栏改为悬浮胶囊 dock

## 2026-10-27

### ✨ 新功能

- **bot**: add in-app ClawBot QR bind/unbind card
- **perf**: debounce search and paginate notes (v2.5.162)
- **media**: expire image access tokens
- **security**: add password change, full export and hardening

### 🐛 缺陷修复

- **a11y**: authenticated pages and reader themes (v2.5.161)
- **a11y**: contrast and focus audit (v2.5.160)

### 🧪 测试

- stabilize UTC CI and bundle Worker once on Node 22

### 🔧 杂务

- **release**: 2.5.159
- **release**: 2.5.159 roll back expiring media tokens

### 📎 其他

- Revert "feat(media): expire image access tokens"

## 2026-10-25

### ✨ 新功能

- **bot**: record a day of health from one message
- **ui**: use filled tab glyphs and unblock theme colors

### ⚡ 性能优化

- **lists**: compact short feeds and cut offscreen layout

## 2026-10-24

### ✨ 新功能

- **bot**: make web answers concrete with need_content and date anchors
- **bot**: give web sources only when the user asks
- **bot**: search the web with the DeepSeek Search API instead of Jina

### 🐛 缺陷修复

- **ui**: make the bottom nav share the top bar glass material
- **ui**: make the nav bars share the page background
- **bot**: widen the web gate and plan better search queries
- **bot**: count only real search egress against the daily limit
- **bot**: make the web search fast and honest

## 2026-10-23

### ✨ 新功能

- **bot**: give the wechat bot point-in-time reminders and sourced web search

### ♻️ 重构

- **css**: drop 66 !important overrides after a computed-style audit and tokenize 403 hex colors

## 2026-10-22

### ✨ 新功能

- **bot**: put the episode detail on the link card instead of its duration
- **bot**: let a keyed reader service fetch Xiaoyuzhou when the edge is blocked

### 🐛 缺陷修复

- **bot**: clear stale poll errors and stop the bot denying its own abilities
- **bot**: keep the link card cover when the reader answers with JSON

### 📝 文档

- prune PROGRESS into an archive, fix stale rules and single-source the report version

### 🔧 杂务

- **release**: bump to 2.5.142 after the skills prune
- **skills**: drop the vendored Cloudflare mirrors and record how to re-pull them

## 2026-10-21

### ✨ 新功能

- **bot**: parse Xiaoyuzhou pages from their embedded NEXT_DATA
- **bot**: turn a hand-written link title into a real link card
- **bot**: preview Xiaoyuzhou links and only save them on confirmation
- **bot**: read images with a vision model and fold the description into the feed

### 🐛 缺陷修复

- **bot**: treat quoted record commands as commands and never fake a save
- **bot**: read podcast pages without a bogus duration and answer http links
- **bot**: drop the caption prefix and stop guessing ownership
- **bot**: make the image caption read like a friend, not a label
- **bot**: describe chat images and only save them on confirmation
- **bot**: decrypt WeChat media with AES-128-ECB
- **bot**: probe every WeChat image url spelling and log each response shape
- **bot**: unwrap the wrapped photo key and log the response head
- **bot**: try every WeChat photo url and key pair before giving up
- **bot**: decrypt WeChat photos with the hex aeskey

### ⚡ 性能优化

- **bot**: retry transient poll errors and caption images in parallel

## 2026-10-20

### ✨ 新功能

- **bot**: record WeChat photos into the garden as image feeds
- **ui**: add an app-level dark theme with a manual switch
- **bot**: keep the companion's own outreach in chat memory
- **bot**: attach record sources only when asked
- **bot**: time follow-ups from the conversation
- **bot**: let the companion follow up after a chat
- **bot**: let the companion reach out on its own schedule
- **bot**: expose the companion profile in-app with edit and forget
- **bot**: make ClawBot chat-first with a private companion memory
- **bot**: add the WeChat ClawBot iLink integration and drop the WeChat Work path

### 🐛 缺陷修复

- **ui**: make links and grey text readable in the dark theme
- **bot**: unify source labels to one date format
- **test**: wrap table whitelist test in integration wrapper for node 20 compatibility

### ♻️ 重构

- **ui**: tokenize the z-index layering, spell out transitions and merge the bottom nav

### 📝 文档

- **report**: align the architecture report with v2.5.107, SW v154 and the ClawBot milestone

### 🎨 样式

- **ui**: give the first screen a soft glow and a calmer rhythm
- **ui**: converge on one accent color and borderless soft-shadow surfaces

## 2026-10-19

### 📝 文档

- reconcile the repo-slimming report, version anchors and the 0023 migration notes

## 2026-10-18

### 🐛 缺陷修复

- **ui**: give chips a 44pt touch area and record the HIG rule
- **data**: unify created_at on CST and land the P0-P3 hardening batch

## 2026-10-17

### ✨ 新功能

- **reader**: backfill local-only books to the cloud bookshelf
- **reader**: two-way progress merge, offline queue and timestamp-guarded writes

### 🐛 缺陷修复

- **security**: cap every JSON entry point and write the SW cache before responding
- **api**: cap request bodies before parsing and report the real cloud sync result

### 📝 文档

- **progress**: record the docs-consistency gate and the rule completion round
- **rules**: make doc sync a machine-checked rule and complete the module matrix
- **readme**: fix the broken _headers link and complete the test-suite table
- **readme**: align the feature list, module counts, storage model and log prefixes with the R2 architecture

## 2026-10-16

### ✨ 新功能

- **storage**: move image blobs and reader books to R2 with D1 metadata

### 🐛 缺陷修复

- **sync**: close cursor gaps and refresh memory candidates

### 📝 文档

- **progress**: record the browser-level R2 upload and cloud-bookshelf verification

## 2026-10-15

### ✨ 新功能

- **feeds**: let users complete unresolved link titles by hand

### 🐛 缺陷修复

- **feeds**: stop enrichment from giving up forever and from storing placeholder titles
- **sync**: preserve edited guest mock items and harden date parsing and vapid conversion
- **core**: resolve reader utf8 mojibake, evergreen topic dates, and guest sync data pollution
- **media**: harden xiaoyuzhou link parsing and never give up after one failed enrich
- **media**: support podcast rss auto-discovery audio player and resilient link parsing

### ♻️ 重构

- **security**: delete the SSRF helpers that only tests still used
- drop the outbound link enrichment feature end to end
- **media**: remove the xiaoyuzhou-specific link parsing pipeline
- **feeds**: remove audio preview player from link cards

### 📝 文档

- **progress**: record the link-enrichment removal, the SSRF cleanup and the report sync

### 🔧 杂务

- **repo**: prune dead skill references, drop the over-broad *.txt ignore and sync the 26-module docs
- **skills**: retain r2 and core cloudflare references while pruning enterprise bloat
- **skills**: vendor conservative-code-edits, function-testing and the Cloudflare skill pack
- **repo**: remove dead audioUrl binding and block releases on unapplied D1 migrations

### ⏪ 回滚

- **media**: roll the xiaoyuzhou link enrichment work back to v2.5.90
- **feeds**: remove the manual link-title completion UI

### 📎 其他

- Reapply "chore(skills): vendor conservative-code-edits, function-testing and the Cloudflare skill pack"
- Revert "chore(skills): vendor conservative-code-edits, function-testing and the Cloudflare skill pack"

## 2026-10-14

### ✨ 新功能

- **feeds**: 支持原生播客 RSS/Atom 解析与卡片内音频试听组件

### 🐛 缺陷修复

- **spark**: 优化时光胶囊随手记展示逻辑，修复URL断句伪标题与重复渲染

### 🎨 样式

- **ui**: 统一全站视觉设计对齐至 Apple HIG 与 Konsta iOS 规范

## 2026-10-13

### 🐛 缺陷修复

- **editor**: 优化编辑页边框并支持正文图片渲染与实时缩略图

### ⚡ 性能优化

- **auth**: 消除 PWA 启动时登录页闪烁并支持乐观离线会话

## 2026-10-12

### 📝 文档

- update architecture report to v2.5.81 across evergreen topics, wikilinks, idb storage, and backup guard

## 2026-10-06

### ✨ 新功能

- **backup**: 新增定期备份守卫支持周期设置状态徽章与系统级提醒
- **push**: 重构账号与安全中的系统通知卡片，增加实时状态徽章与测试通知验证
- **spark**: 将今日偶想与心绪换日时间调整为每日凌晨04:00
- **spark**: 增加午夜跨天与后台切回自动感知，确保今日偶想与时光留痕实时更新

### 🐛 缺陷修复

- **sync**: 修复 D1 批处理 100 条切片与增量同步途中竞态脏标记丢失
- **push**: 优化通知发送通道使用动态tag与renotify并消除ready等待延迟
- **push**: 优化测试通知发送通道，增加超时保护、双通道兜底与按钮状态反馈
- **topics**: 实现所有专栏全览 Sheet 与层级返回，修复全部按钮交互

### 🎨 样式

- **push**: 移除通知右侧多余图标采用透明占位保持纯净
- **push**: 简化通知标题为Chillin并优化排版布局

### 🔧 杂务

- **skills**: 引入 systematic-debugging 系统化根因排错技能
- **skills**: 添加全套开发辅助与灵感构思技能矩阵
- **skills**: 添加 pwa-offline-engine 与 garden-rag-llm 开发技能
- **skills**: 添加 cf-worker-d1 边缘架构开发技能

## 2026-10-05

### ✨ 新功能

- **garden**: 引入常青主题资产台（Evergreen Topic Shelves）与生长阶段沉淀系统
- **garden**: 每日心绪打卡、轻启发提问、时光偶遇与本周精神切片
- **storage**: IndexedDB 异步大容量接管与离线感知增强
- **backup**: 引入 IndexedDB 异步大容量存储与一键全量备份导出（ZIP + Resend 邮件直发）

### 🐛 缺陷修复

- **auth**: 兼容历史会话标识吊销并完善系统推送通知交互反馈
- **pwa**: 适配 TrustedScriptURL 解决 SW 注册受阻并解耦版本探针

### 🎨 样式

- **topics**: 重构常青专栏 UI，去除假主题与 AI 感指标，修正真实字数算法
- **ui**: 采用 Konsta iOS HIG 标准重构心绪打卡与偶想卡片（去 AI 感）
- **ui**: 整体去 AI 化重构，全面落地 Apple HIG 与 Konsta iOS 视觉规范
- **ui**: 根据 Konsta iOS 规范重构账号安全弹窗，消除顶部白线并升级无边框胶囊关闭按钮
- **auth**: 登录卡片垂直居中并移除冗余副标题
- **auth**: 基于 Konsta iOS HIG 完全重构登录页去除 AI 模板痕迹
- **auth**: 重构登录页为 Konsta iOS 纯粹纸感风格并移除深色模式

## 2026-10-04

### ✨ 新功能

- **auth**: overhaul login page with Apple HIG glassmorphism, brand emblem, and password toggle

### 🐛 缺陷修复

- **garden**: 完善 D1 自增 ID 生成、访客提示词同步与前端静态门禁
- **sync**: preserve 2s auto-hide logic and attribute stripping on sync completion
- **sync**: restore permanent status light in navbar with breathing pulse and click-to-sync
- **reader**: eliminate excessive blank space at bottom of reader view
- **ui**: resolve transparent confirm dialog bug and upgrade to Apple HIG alert modal
- **ui**: eliminate harsh focus borders, outlines, and blue halos across all modules
- **feeds**: remove voice capture and eliminate aggressive card/tab focus borders
- **feeds**: pre-request mic permission and elevate mobile toasts above bottom nav
- **ui**: remove welcome toast and align mobile navbar icons flush right
- **ui**: resolve navbar scroll jump and reader mode layout collisions

### ♻️ 重构

- **auth**: remove AI-slop visual tropes, adopt tranquil human minimalism

## 2026-10-03

### ✨ 新功能

- complete phases 1-5 (reader progress sync, voice capture, bi-directional wikilinks, security decoupling, and css debt cleanup)

### 🐛 缺陷修复

- resolve reader progress api parsing, modal dismissal, voice capture duplication and wikilink edge cases

### 🎨 样式

- **ui**: polish reader typography modal contrast, wikilinks pills and dark/eyecare themes

## 2026-10-02

### ✨ 新功能

- **pwa**: add a favicon and precache the iOS 180px icon (v2.5.48)
- **ops**: add a public /api/health probe and document observability
- **ops**: add a ship pipeline that cannot bypass the quality gates
- **upload**: real progress, one-tap retry, and push permission on user gesture
- **a11y**: in-app dialogs, modal semantics with focus trap, focus-visible rings and a skip link
- **auth**: sliding sessions, token rotation and a login-device manager
- **ops**: add a rotated D1 backup script and document restore

### 🐛 缺陷修复

- **pwa**: ship a real multi-size favicon instead of a 16px-only one (v2.5.49)
- **security**: enforce Trusted Types instead of observing them (v2.5.47)
- **audit**: give audit_log and ugc_quarantine a 180-day retention policy
- **worker**: cap outbound link-parse bodies and add a Microlink privacy switch
- **csp**: add object-src/frame-src none, upgrade-insecure-requests and drop dead font allowances
- **sync**: never drop or duplicate records that lack a client id
- **security**: forward the real client IP through the Pages proxy behind a shared secret (v2.5.43)

### ⚡ 性能优化

- **upload**: re-encode images to WebP with a JPEG fallback
- **pwa**: self-host DOMPurify and drop the only third-party script origin

### ♻️ 重构

- **security**: route every HTML sink through one Trusted Types choke point (v2.5.46)
- **worker**: split the 999-line garden module into five focused modules
- **worker**: extract the AI chat route so the gateway fits the 300-line red line

### 🧪 测试

- **security**: prove setHtml takes the Trusted Types path and degrades without it
- **worker**: add SQLite-backed integration tests for CRUD and sessions
- **pwa**: guard the service worker precache list and the no-HTML-fallback rule

### 🤖 持续集成

- **workflow**: enforce the double 100% gate on push and pull requests

### 📝 文档

- **report**: refresh the architecture report to v2.5.49 across security, testing and the publish surface
- **readme**: record the remote Pages project settings the repository cannot express
- describe the public/ publishing layout across README, rules and PROGRESS
- sync version, migration and test-count references to v2.5.45
- **ops**: evaluate repository history slimming and generate a CHANGELOG
- sync the architecture report and progress log to v2.5.43

### 🎨 样式

- **css**: introduce spacing/radius/motion design tokens and document the migration policy

### 🔧 杂务

- **pages**: remove the duplicated site copies from the repository root (phase 3b/3)
- **pages**: point tooling and tests at public/ and guard the Pages layout (phase 3a/3)
- **pages**: stage the site assets under public/ for the output-directory migration (phase 1/3)
- **repo**: remove the stale APK and archive the one-off icon generator
- **repo**: archive the vendored Konsta UI snapshot outside the repository
- **repo**: drop the stale preview-ios.html ignore rule and clear the wrangler cache
- **ops**: regenerate the CHANGELOG inside ship and declare the Node engine
- **release**: bump to v2.5.44 and log the engineering/UX batch
- **deps**: update wrangler to 4.145 and move the compatibility date to 2026-10-01
- **repo**: add .dev.vars example and an explicit all-rights-reserved LICENSE

## 2026-10-01

### ✨ 新功能

- **ui**: skeleton screens, load-more pagination, reduced-motion support and system theme default
- **auth**: issue HttpOnly cookie sessions with logout-all while keeping Bearer compatibility

### 🐛 缺陷修复

- **auth**: add an account-scoped login lockout because the proxy masks client IPs (v2.5.42)
- **pwa**: compute CSP hashes from LF bytes and pin LF checkouts (v2.5.41 hotfix)
- **security**: rate limit through a D1-backed shared counter instead of an isolate-local map
- **security**: drop 'unsafe-inline' from script-src by delegating every inline handler
- **security**: store session tokens as SHA-256 hashes with transparent legacy upgrade
- **security**: add HSTS to Pages and Worker responses plus a deny-all CSP for API replies
- **security**: close IPv6 and FQDN-dot SSRF bypasses in the URL guard
- **feeds**: move Microlink link enrichment to the Worker where CSP cannot block it
- **build**: realign all six version anchors and drive badges from APP_BUILD_LABEL (v2.5.38)
- **build**: use node --test auto-discovery instead of directory argument

### ⚡ 性能优化

- **upload**: reject oversized payloads before buffering the request body

### 📝 文档

- update product and technical architecture report to reflect v2.5.37 achievements

### 🔧 杂务

- **release**: bump to v2.5.40 and document the leftover security-debt batch
- **release**: bump to v2.5.39 and log the security/UX hardening batch
- **repo**: untrack the vendored Konsta UI snapshot and write a real README

## 2026-09-30

### ✨ 新功能

- **ui**: direction 2 desktop widescreen workspace edge-to-edge navbar and de-ai prompt cards v2.5.34
- **ui**: phase 3 mobile tab item flex sizing and dark mode parity v2.5.33
- **ui**: phase 3 dark and eyecare theme component parity with snappy view transition v2.5.32
- **ui**: phase 2 mobile ergonomics, lightbox gallery and heatmap streak badge v2.5.31
- **ui**: phase 1 de-ai aesthetics overhaul, svg iconography, and collapsible echo cards

### 🐛 缺陷修复

- **reader**: fix back button flex layout from inline block to inline-flex row with optical alignment (v2.5.37)
- **ui**: perfectly balance back chevron geometry and optical center alignment v2.5.36
- **ui**: optimize back button in reader mode and hide desktop brand on mobile v2.5.35
- **test**: use tests/ directory in test script

## 2026-09-23

### ✨ 新功能

- **reader**: merge reader toolbar into top navbar with subtle low-opacity icons and bump to v2.5.27
- **reader**: replace emoji icons with sleek vector SVGs and remove toolbar borders and shadows
- **ui**: apply konsta ios mobile polish to navbar, reader, prompts filter and fab
- **core**: optimize sync, modularize worker, upgrade rag, cmd+k palette and sw offline resilience

### 🐛 缺陷修复

- **ui**: eliminate static hairline navbar border when idle and add dynamic top loading shimmer
- **pwa**: harden cache headers, bypass version.json in sw, add ignoreSearch and probe timeouts

### ♻️ 重构

- **rules**: consolidate testing and workflow into engineering-workflow.md

### 📝 文档

- remove outdated 777 initial exploration memo
- **rules**: establish modular rules library and AGENTS.md specification
- add product manager evaluation and architecture report

### 🎨 样式

- **reader**: full-bleed immersive reader redesign, fix bottom text clipping and sticky hover buttons (v2.5.29)

### 🔧 杂务

- **release**: bump version to 2.5.26 and sw cache to chillin-v73 to trigger pwa update

## 2026-09-14

### ✨ 新功能

- **ui**: remove technical vs life category separation across home gallery, cards, and weekly editor (v2.5.25)

## 2026-09-13

### ✨ 新功能

- **ui**: eliminate navbar lines, remove button shadows, upgrade top and bottom icons to SF Symbols vector style (v2.5.21)
- **ui**: complete system-wide Konsta iOS HIG mobile design overhaul (v2.5.20)
- **ui**: apply Konsta iOS HIG mobile design system and skill (v2.5.19)

### 🐛 缺陷修复

- **interaction**: disable all haptic vibrations, eliminate top edge subpixel leak line (v2.5.22)

### 🎨 样式

- **editor**: redesign weekly editor into Konsta iOS Inset Grouped layout with collapsible widgets and fix mobile nav collision (v2.5.24)
- **ui**: remove trailing dots from all module titles and brand headers (v2.5.23)

## 2026-09-12

### ✨ 新功能

- **prompts**: integrate prompt library into bookmarks with dual-filter, variable filler, and ai pipeline (v2.5.17)
- modernize focus-visible A11y, sanitize proxy errors, add SRI, archive docs, and release v2.5.15

### 🐛 缺陷修复

- **ui**: remove redundant new prompt button and polish prompts library mobile layout (v2.5.18)
- **reader**: lock viewport and contain overscroll to prevent bottom pull blank gap (v2.5.16)
- **security**: remove inline onclick handlers, enforce safe ID types, and release v2.5.14

## 2026-09-03

### ⚡ 性能优化

- **pwa**: reduce foreground sync and version poll for battery

## 2026-09-02

### ♻️ 重构

- safe cleanup — split auth/sync and remove dead code

### 🔧 杂务

- remove Capacitor Android app and www sync mirror
- add version bump script and release v2.5.12

## 2026-09-01

### ✨ 新功能

- **ui**: show sync status as traffic-light dot without text
- **pwa**: add force refresh to clear SW cache and load latest
- **ai**: retrieve relevant memories with lightweight RAG before answering

### 🐛 缺陷修复

- **auth**: harden PWA login with Worker fallback and safer init
- **pwa**: faster update detection without relying on proxy CDN
- soft-delete safety, per-user sync cursors, and PWA module cache
- restore login strings and harden soft-delete sync

### ♻️ 重构

- dedupe sync helpers and fix feeds save import

### 🔧 杂务

- align D1 migrations and clarify login error messages

## 2026-08-31

### ✨ 新功能

- **core**: implement incremental sync with soft deletions
- make AI echo cards horizontal scroll to save vertical space; perf: limit feed and bookmark list rendering to 100 items
- bypass Bilibili WAF using native API for rich link parser and fix unclosed scope bug

### 🐛 缺陷修复

- **time**: force East 8 (UTC+8) for all project timestamps in DB and frontend
- **api**: fix url reference error in worker router causing 500 on sync
- move Microlink fallback to client-side to completely bypass Cloudflare Worker IP rate limit
- increase API timeouts for Microlink to 15s to bypass WAF timeouts
- change NEXT_DATA regex from [^<]+ to [\s\S]+? to support HTML inside JSON
- link parsing failed when URL was followed by Chinese text, added timeouts to worker fetches

### 🎨 样式

- redesign rich link card to seamlessly integrate into feed card based on user screenshot

### 🔧 杂务

- bump version to 2.5.0 for incremental sync release
- remove test files
- bump version to v2.4.23
- safe bump version to v2.4.22 without encoding corruption

## 2026-08-25

### 🐛 缺陷修复

- Android bottom color band and restore gray theme-color
- restore login styles after CSS encoding corruption
- clean reader chrome and stop dark theme leaking on exit
- harden auth UX, search jumps, and empty states

### 🎨 样式

- deepen iOS look and fix Android bottom color band
- adopt iOS HIG system blue theme and system fonts

### 🔧 杂务

- stop tracking preview-ios.html

### 📎 其他

- remove module page descriptions for a cleaner layout

## 2026-08-24

### 🐛 缺陷修复

- override iOS PWA specific reader mode theme styles
- sync iOS PWA theme-color with reader mode background

### 🔧 杂务

- bump version to 2.4.9 to force PWA update

## 2026-08-21

### 🐛 缺陷修复

- respect iOS PWA safe areas for notch and home bar

## 2026-08-19

### ✨ 新功能

- show build version badge in page footer corner

### 🐛 缺陷修复

- check PWA updates on focus and auto-reload
- bump js/version.js label to v2.4.2
- make version badge visible above PWA bottom nav

### ♻️ 重构

- extract reader, feeds, echo-ai, search, and upload modules
- extract router, weeklies, notes, bookmarks modules
- extract auth/sync into js/state.js and js/api.js
- extract shared helpers into js/utils.js ES module

### 🎨 样式

- compact bookmarks list and match status bar to white
- show version at end of page content instead of overlay
- pin version label to bottom edge and soften opacity

### 🔧 杂务

- remove unused reader import CSS remnants
- remove unrelated repo junk and refresh PROGRESS.md

### 📎 其他

- route all search through global search only
- fix bookmark desc mapping and add updated_at for sync
- fix security and sync regressions after push feature

## 2026-08-18

### ✨ 新功能

- remove swipe to edit feature from bookmarks
- add pwa push notifications
- tag filter, direct image upload, and bookmark swipe to edit
- tier 1 features - bookmark edit, global search, echo links, multi-turn AI, and UX polish

### 🐛 缺陷修复

- reference error causing blank feeds
- app.js reference error and add mouse support for swipe
- auto-generate access tokens for legacy files and redirect img tags to token URL
- convert form to div, use type=button to prevent native refresh, register doLogin globally
- remove syntax error closing brace at line 1822 in app.js and bump PWA cache to v5
- add 401 retry safeguard and D1 replication lag retry to prevent login reset
- bump PWA SW cache to v3 with no-cache headers and auto update detection
- execute syncFromApi immediately on page load and login without waiting on guest merge
- enhance login form feedback, button type, and error toasts

### ⚡ 性能优化

- optimize AI chat speed with parallel DB queries and compact prompt context

### 🔧 杂务

- bump version to 2.0.6

### 📎 其他

- redesign echo card and remove tag filter
- remove edit button from bookmark cards
- improve sync, history, heatmap, and AI echo cards
- harden security: rate limits, file ownership, UGC quarantine, CSP

## 2026-08-17

### ✨ 新功能

- 数据库索引优化、Session自动清理与AI对话SSE流式响应

## 2026-08-16

### 📎 其他

- 收紧 AI 气泡排版间距
- 修复 AI 气泡间隔过大：移除 white-space pre-wrap
- AI 助手预设欢迎语改用结构化排版
- AI 回复 Markdown 渲染：修复 * # 符号外露与排版
- 去除导出按钮、修复回响卡片生成卡住、新增删除回响卡片
- 补充进度记录：图片修复与 PWA 使用决定
- 修复原生壳图片不显示：/api 相对路径转绝对地址
- 修复原生壳登录网络失败：API 走 Pages 代理 + CORS 放宽 localhost 来源
- 安卓构建修复：绕过非 ASCII 路径检查、放宽 Gradle 下载超时
- Capacitor 安卓工程 + 白底黑字 chillin 图标 + 后端 CORS 适配原生壳
- PWA 增强：iOS 全屏安装 meta、manifest 可安装性字段
- 安全修复：审计扫描限本人、链接解析需鉴权、文件访问令牌、防跨用户ID覆盖、移除死路由

## 2026-08-15

### 📎 其他

- 修复 sw.js Content-Type（Service Worker 注册需要 JS 类型）
- 新增 PWA(manifest+SW+图标) 与 AI 本周回顾
- 安全升级：密码 PBKDF2(透明升级)、Session 7天、一键导出备份、文件防爬取、.gitignore 排除 txt
- 合规加固：CORS 白名单、外链黑名单、AI 输出过滤、UGC 审计(cron)、referrer 防泄露
- 移除公开的 X-API-Key 鉴权层，改为仅靠 Bearer token 用户鉴权
- 安全加固：link/parse 防 SSRF、正文 XSS 清洗、DeepSeek 密钥收敛到后端、上传与文件响应加固

## 2026-08-14

### 📎 其他

- Fix verification file: remove trailing newline
- Add verification file for site restoration

## 2026-08-12

### 📎 其他

- Ensure robust multi-platform link parsing fallback

## 2026-08-11

### ✨ 新功能

- **sync**: implement Seamless Auto-Sync Engine with 6s background polling, zero-DOM-flicker diffing, and focus/online triggers

### 🐛 缺陷修复

- **sync**: implement Tombstones and Synced ID tracking for multi-device deletion synchronization

### 🎨 样式

- **navbar**: remove redundant backup and manual sync buttons for clean automated UX

### 📎 其他

- Support auto-parsing domain URLs without https:// prefix
- Fix mobile AI chat submit button visibility and Enter key submission
- Disable mobile auto-zoom and floating zoom bar
- Hide raw blue link text above rich link preview cards
- Add Microlink API fallback for reliable metadata and cover image fetching
- Use Googlebot user agent fallback in worker to parse Xiaoyuzhou links
- Allow unauthenticated link parsing with API key so guest link previews work
- Fix image referrer policy for Xiaoyuzhou cover artwork
- Add MindBack style rich link cards with cover image, description, and platform pill
- Fix 403 Forbidden link preview bug

## 2026-08-10

### 🐛 缺陷修复

- **auth**: call checkAuth() on page initialization to automatically hide login overlay for logged in users
- **auth**: fix mobile login Failed to fetch with same-origin Pages proxy and fetchWithFallback dual-endpoint retry
- **sync**: implement rescueAndConsolidateLocalData to recover all mobile local storage keys and ensure phone primary data is never lost
- **sync**: implement smart bi-directional union merge in syncFromApi to prevent local data wipe and auto upload missing local items
- **sync**: implement batch sync endpoint and increase fetch timeout to fix mobile network abort issue
- **sync**: fix multi-device sync, feeds ID matching, API_BASE fallback, and manual sync UI

### 🎨 样式

- **ui**: hide FAB button on feeds page and remove tap highlight rectangle overlays across all mobile buttons
- **auth**: hide top and bottom navigation bars on login screen

## 2026-08-09

### ✨ 新功能

- Add MindBack Echo features with DeepSeek AI integration

### 🐛 缺陷修复

- Hide bottom nav and FAB button when soft keyboard is open, and align send button to right
- Fix mobile scroll transform offset on top navbar and improve bottom tab bar touch target

### 🎨 样式

- Redesign mobile navigation bar into bottom tab bar

### 📎 其他

- Hide mobile bottom nav bar during book reading view

## 2026-08-07

### ✨ 新功能

- Include compressed MP3 (18.48MB) under Cloudflare 25MB limit
- Add Podcast feature with audio player and persistent mini-player

### 🐛 缺陷修复

- Add .cloudflareignore to bypass 25MB limit on Cloudflare Pages

### ⏪ 回滚

- Remove podcast feature and untrack mp3 file

## 2026-08-06

### 🔒 安全加固

- remove deployment batch files from repository and add to .gitignore

## 2026-08-03

### ✨ 新功能

- 收藏功能优化 — 分类标签改为芯片选择 + 支持封面图片
- 夜间模式整页变黑 + 新增护眼浅绿模式
- 新增微信导入、粘贴文本等多种导入方式
- 新增📚阅读功能 - TXT小说阅读器

### 🐛 缺陷修复

- 添加图片预览弹窗CSS，之前漏掉了导致弹窗不显示
- 收藏卡片添加overflow:hidden防止图片溢出
- 图片预览改用弹窗避免浏览器拦截 + 修复退出阅读时重复渲染
- 无链接但有图片的收藏卡片，点击可在新标签页查看原图
- 收藏链接字段改为选填，无链接时不跳转
- 修复四个问题
- 夜间模式顶部导航栏适配 + 去掉无效的字号按钮
- 修复章节截取偏移bug并优化侧边栏目录UI

### 📎 其他

- 简化为仅文件选择，导入功能移至右下角紫色加号

## 2026-07-02

### ✨ 新功能

- add weekly draft autosave and restore feature

## 2026-06-30

### 📎 其他

- Style: optimize backup and logout buttons into beautiful capsules
- Feat: Add annotations / timelines support to homepage weekly recaps
- Feat: Add annotations and timelines support to simple notes
- Style: implement Pinterest masonry layout for gallery view to avoid card stretching and row gaps
- Style: Fix grid card stretch by adding align-items start and revert cover to object-fit cover
- Style: Change homepage card cover to use object-fit contain and auto height to display full image without cropping
- Style: Optimize card cover height and remove max-height on article covers to display full images
- Fix: convert D1 select BLOB array output back to Uint8Array for image serving
- Fix: Migrate upload & file endpoints from Telegraph to D1 self-hosted database
- Fix: Add client-side image compression to bypass Telegraph 5MB limit and HEIC compatibility

## 2026-06-26

### 📎 其他

- Rewrite deployment script to be encoding-safe without non-ASCII characters
- Update deployment script to use npx -y wrangler to prevent hanging
- Configure API key validation and disable public registration by default
- Implement live global search and filtering for weeklies, notes, and bookmarks
- Add self-hosted image upload feature using Pages Function and Telegraph proxy
- Redesign mobile UI with floating glassmorphic navbar and premium bento style
- Fix API not configured error by removing empty API_BASE checks
- Add backup button and merge guest data on login
- Use Cloudflare Pages Functions to proxy API requests and delete redirects
- Fix mobile login failed to fetch via pages redirect

## 2026-05-12

### 📎 其他

- Auto update: add auth and multi-account

## 2026-05-08

### 📎 其他

- 修复页面加载时内容空白 — 先渲染本地缓存再后台同步 API
- 修复 XSS 安全漏洞和取消新建周记时的路由错误
- 修复 API 请求无超时导致手机端空白 — 加 5 秒 AbortController 超时
- 添加 Cloudflare D1 + Worker API 后端，支持多设备数据同步
- 清理测试文件
- test
- Add files via upload
- Initial commit
