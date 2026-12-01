# 技能来源说明（SOURCES）

本目录仅保留**本项目高价值领域技能**（5 个项目自研 + 1 个桌面 Web 端设计技能，共 6 个）；通用方法论技能与冗余样式快照已全部移出仓库，避免过度约束模型推理与审美。

## 当前保留技能（6 个）

- **移动端与底层基建（5 个自研）**：`apple-interaction-craft`（仅限移动端 / iOS PWA）/ `cf-worker-d1` / `chillin-ship-guardian` / `garden-rag-llm` / `pwa-offline-engine`
- **桌面 Web 端设计（1 个引入）**：`gemini-frontend-design`（来源：`google-gemini/demolab`，仅用于桌面 Web 端 UI 改版与设计参考；注意遵守本仓 CSP，不引入外部 CDN 字体）

## 已移出仓库：通用方法论与冗余技能

1. **`brainstorm-challenger` / `systematic-debugging` / `tdd-regression-guard` / `garden-spark-ideator`（已移出）**：通用反问、排查、TDD 流程与发散技能，容易增加不必要的流程约束，由模型原生能力与 `engineering-workflow.md` 自动化测试卡点覆盖。
2. **`function-testing` / `conservative-code-edits` / `konsta-ios-ui` / 通用 Cloudflare 技能（已移出）**：冗余第三方快照，已由 `.agents/rules/` 与全局能力原生覆盖。
