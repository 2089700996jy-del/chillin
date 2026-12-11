# Chillin 数字花园：全局开发规约总纲 (AGENTS.md)

> 本文档是 **Chillin 数字花园** 项目的全局最高开发宪法。无论是人类开发者还是 AI 协作助手，在阅读、编写、重构或调试本项目代码时，**必须无条件严格遵守**以下总纲原则。
>
> 深入的技术细节、实现标准与边界定义，已模块化拆分至 [`.agents/rules/`](.agents/rules/) 专项目标库中。

---

## 细分领域专项规则库索引 (.agents/rules/)

进行特定业务域的开发时，必须对照执行对应的细分规范：

| 领域模块 | 规约文件 | 核心管控要点 |
| :--- | :--- | :--- |
| 🏗️ **系统架构与技术栈** | [`architecture.md`](.agents/rules/architecture.md) | **轻量原生优先**（HTML5+CSS+ESM，允许轻量开发期工具，大型工具/框架先商讨再引入）；后端 Worker 网关**职责纯洁**（仅路由/CORS/鉴权/调度，严禁写业务 SQL 与大模型直调，废除机械行数红线）与 **6 大子域高内聚组织**；D1 迁移版本控制与 R2 对象存储边界。 |
| 🎨 **UI 美学与交互标准** | [`ui-style.md`](.agents/rules/ui-style.md) | **双端视觉隔离**（移动端严格遵循 Apple HIG Inset Grouped + 44pt 触控热区 + WCAG AA；桌面 `/web/` 自由演进）；Apple Spring 触感反馈；**Cmd+K 命令面板**；软键盘躲避；外链媒体兜底。 |
| 📶 **PWA 离线与增量同步** | [`pwa-offline-sync.md`](.agents/rules/pwa-offline-sync.md) | **Service Worker 离线防崩白屏生命线**（严禁 JS 降级为 HTML）；核心模块与按需样式全量预缓存；单次 RTT 聚合拉取；**Delta Push 脏数据差异推送**；编辑冲突保护；切后台草稿防丢与重连自动同步。 |
| 🛡️ **数据安全与防御式编程** | [`security.md`](.agents/rules/security.md) | **PBKDF2 强哈希**（10 万次+动态盐，Cloudflare Workers 硬上限；旧哈希登录时就地升级）；`timingSafeEqualStr` 恒定时间防时序攻击；图片二进制魔数严格嗅探；服务端出站抓取（`bot-links` / `agent-web` / 网页剪藏）SSRF 防护；DOMPurify 白名单清洗与 Trusted Types 强制收口。 |
| 🧪 **工程质量与交付工作流** | [`engineering-workflow.md`](.agents/rules/engineering-workflow.md) | **Node 22.5+ 原生零依赖单测套件**（`npm test` 100% 通过卡点）；Wrangler 边缘预打包演练；`npm run bump` **7 点版本号联动对齐**；**文档同步按影响范围分级**（L1 局部微调 / L2 领域演进 / L3 重大变更，详见 §5）；Conventional Commits 语义化提交。 |

---

## 七大核心底线 (Golden Rules)

1. **轻量原生优先与审慎引入工具底线**：前端默认保持原生 HTML5 + CSS + ES Modules 直开与极简运行时；对项目有帮助的轻量开发期工具（如 `tsc --noEmit`、审计/发布脚本等）可以按需引入；如确需引入大型打包器或视图框架（Vite / Webpack / React / Vue / Tailwind 等），**严禁擅自引入，必须先向开发者说明收益与代价并征得同意**。
2. **Worker 网关职责纯洁与高内聚底线**：[`workers/api.js`](workers/api.js) 只负责路由分发、CORS 预检、鉴权闸门与定时触发入口，**严禁在网关中直接编写业务 SQL 或直调外部大模型**；不再死卡物理行数红线，业务逻辑按 6 大子域高内聚自然演进，不为凑轻便而硬拆碎片。
3. **离线白屏零容忍底线**：修改 `public/sw.js` 严禁将 JS 脚本请求错误降级回退至 `/index.html`，并保持全部前端模块与按需 CSS 的离线预缓存完整。
4. **脏数据精准推送底线**：批量同步必须基于 `_dirty: true` 进行精准差异推送，禁止无脑推送全量数据污染数据库全局修改时间戳。
5. **双 100% 验证卡点底线**：代码提交前必须在终端通过 `npm test`（零失败通过）；涉及后端 Worker 或配置改动时必须同时通过 `npx wrangler deploy --dry-run`（Exit Code 0）。
6. **按影响范围分级交付底线**：根据任务影响范围（L1 局部微调 / L2 领域演进 / L3 重大变更）决定检查深度与记账范畴，保持相关单测 100% 通过，杜绝形式主义与机械改写多份文档。
7. **双端 UI 独立与共同功能联动底线**：移动端 PWA（`public/`）与桌面端 Web（`public/web/`）UI 保持完全独立演进、不强行合并 UI 层；但凡修改双方共享的数据结构、同步协议或共同能力（随手记/笔记/周记/收藏剪藏/提示词/双链/AI 回响/Agent 目标），交付前必须同步核查双端入口均可正常更新与使用。
