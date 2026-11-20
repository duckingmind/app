---
name: proxy-app-development
description: 将已有技能开发成可交互的 duckingmind 应用，或创建、修改和排查平台应用。适用于接入 Portal 登录、App Session、Gateway 模型与媒体接口，以及 SDK、QuickJS、MCP、打包和预览。
---

# duckingmind 应用开发

## 把已有技能做成 App

给出技能路径即可开始，例如 `$proxy-app-development 把 ./skills/meeting-notes 开发成 duckingmind 应用，让用户上传会议记录并下载行动项。`

1. 定位源技能和目标应用。读取源 `SKILL.md`，沿所选工作流找到实际使用的规则、示例、脚本、模板及外部工具。只有技能名时先查仓库及可用技能目录。来源有歧义或缺少影响交付的资源时，说明具体缺哪一项。
2. 用原技能的一个代表性输入，从头走到用户应拿到的结果。把每个分支的输入、处理规则、依赖、输出和验收依据对应起来，按用户指定的范围实施。已有目标 App 时先对照现有功能，保留其项目数据与兼容入口。
3. 为每一步选择执行方式。规则与模板可在本地执行，模型判断用 SDK，持久编排用任务函数。把输入、补充信息、执行、编辑或导出接到同一条业务链路。逐类迁移方法和可套用的对照表见[技能转 App 开发流程](references/skill-to-app.md)。
4. 请求开发时完成实现和验证。用原技能样例从页面走到最终交付物，覆盖该技能最重要的分支或失败条件。说明哪些能力已经验证、哪些仍依赖外部服务，以及检查过的包或预览入口。

## 定位项目

以本项目根目录为起点，CLI 在 `cli/`，SDK 在 `proxy-app-sdk/`，示例应用在 `apps/`。按用户指定的路径或 manifest 的 `id` 定位目标应用，确认其 `package.json`、构建配置和 lockfile。示例的 npm workspace 配置见[项目清单](../../../package.json)。修改已有应用时沿用其 SDK 初始化、包管理命令和数据结构，从调用链判断问题出在应用、SDK、Gateway 还是宿主。

新应用用 `proxy-app init <app-dir> --name "<name>"`。接入真实平台时，新应用用 `create` 取得应用 ID，已有平台应用沿用公开 slug 或稳定 `app_...` ID。CLI、依赖、开发授权和发布命令见[应用开发指南](../../../docs/APP_DEVELOPMENT.md)和 [CLI 参考](../../../cli/README.md)。

## 选择执行方式

| 需求 | 实现入口 |
| --- | --- |
| 界面、用户 KV、模型调用或单次媒体任务 | `createAppClient()` + `app.api.*` 或 `app.storage.*`。优先复用 Gateway 已有的媒体任务协议。[应用 API 参考](../../../docs/API_REFERENCE.md) |
| 一次请求内的校验、聚合或编排 | `functions.request` 声明 `/api/` 路由，ESM 入口导出 `handler`。[请求函数示例](../../../docs/APP_DEVELOPMENT.md#编写入口与构建产物) |
| 跨步骤长任务、批处理、业务进度或取消 | `functions.task` 默认导出 `{ handle }`。Gateway 持有任务状态和租约，Runtime Host 执行单次尝试。[Pelican 函数](../../../apps/pelican/runtime/task.mjs) |
| 让 Codex 操作应用窗口或文档 | `src/agent-tools.mjs` 在同一注册调用中声明 schema 和 handler。CLI 生成 `manifest.agent`，从 `agent/` 打包业务指南和示例，私有宿主桥接负责 MCP 调用。[MCP 能力接入](../../../docs/APP_DEVELOPMENT.md#添加-mcp-能力) |

## 接入登录与平台接口

先标出哪些操作可在本机完成、哪些需要平台账户、哪些依赖第三方授权。接入平台的功能共用一个 SDK 客户端。从用户实际打开的入口取得 App Session，确认账户分区后再加载数据；登录验收要走到该功能的首个 Gateway 请求。

- 实现登录、刷新、退出或换号时，按入口选择 Portal 交接、本地预览授权或桌面宿主，并处理旧分区尚未完成的写入。[平台登录与鉴权](references/auth-and-login.md)
- 接入账户资料、KV、模型目录、媒体任务或资产时，按 Canvas 的调用方式选择 SDK 方法、请求路径和恢复标识。[平台接口接入](references/platform-integration.md)
- 做图文理解或结构化生成时，核对输入模态、请求格式和输出校验。持久服务端编排按任务函数契约恢复。[模型接口对接](references/model-integration.md) · [Runtime 与会话](references/runtime-and-session.md)

## 验证和交付

- 先运行目标应用的相关测试和构建。涉及 manifest、函数、MCP 或交付 ZIP 时，按[验证与发布](references/verification.md)检查实际产物。`dev` 从根目录 `runtime/` 登记源码，`pack` 从 `dist/runtime/` 收包。
- 根据改动范围验证对应的运行入口。Vite 可以检查网页和一次性函数适配，实际 QuickJS、任务租约和重试通过 Gateway 链路验证。MCP 注册、就绪与调用通过支持对应目标的宿主验证。
- 本地 `pack` 可独立完成。联调时，`dev` 会登记开发草稿。平台交付时，`upload` 保存候选，`publish` 提交首次开放申请或切换线上版本。按交付目标执行对应阶段，报告实际验证到的层级和目标版本。[应用开放与版本管理](../../../docs/APP_LIFECYCLE.md)
