# 验证与发布

从目标应用实际使用的依赖和脚本着手。已有 `test`、`typecheck`、`pack` 脚本时优先复用。目标是应用包且没有 `pack` 脚本时，在应用目录运行 `proxy-app pack`。该命令重新执行构建和验证并输出 ZIP 路径、应用 ID、版本和 SHA-256。用 `unzip -Z1 <zip>` 查看包内路径，按改动抽查对应文件。

从已有技能开发的应用，还需用源技能样例核对最终交付物及关键分支。具体对照方法见[用原技能验收](skill-to-app.md#用原技能验收)。

| 改动 | 检查 |
| --- | --- |
| 前端、SDK 或 KV | 构建页面并验证改动触发的正常、失败和恢复路径。涉及登录或缓存时按[登录与换号验收](auth-and-login.md#按错误恢复)覆盖相关入口及账号隔离，涉及并发写入时检查 revision 冲突和旧记录读取。[应用 API 参考](../../../../docs/API_REFERENCE.md) |
| manifest 或一次性函数 | 检查 ZIP 根的 `index.html`、`manifest.json` 和相对前端资源路径。含函数时同时检查模块及相对依赖。用 `functions.request.routes` 的已声明路径验证响应或 SSE，路由有改动时验证未声明路径的拒绝。覆盖实际 QuickJS 入口时经 Gateway 调用。[请求函数契约](../../../../proxy-app-sdk/README.md#无状态应用运行时契约) |
| 任务函数或客户端恢复流程 | 验证提交后返回任务 ID、刷新可恢复、同键同输入返回原任务、同键不同输入冲突、取消及失败终态处理。改到副作用或重试时，覆盖一次重复尝试。应用的轮询应在终态及账号切换时停止。[任务调用与恢复](../../../../docs/APP_DEVELOPMENT.md#从-sdk-调用) |
| MCP 能力 | 查看发布 `manifest.agent` 和 `agent/` 资源，确认工具目录、schema、示例与注册实现一致。写工具应要求 `idempotency_key`，涉及文档或节点时按契约带 `expected_revision`。在对应目标的宿主里验证就绪、真实调用和处理器注销。调用结果不确定时读取实际状态后再决定是否复用原键重试。[写能力约束](../../../../docs/APP_DEVELOPMENT.md#写能力的约束) |

## 框架改动的现有测试

下列命令从本项目根目录运行。应用功能开发通常用目标应用自己的脚本。

| 改动层 | 命令 |
| --- | --- |
| CLI 草稿登记、运行时源码或 MCP 打包契约 | `node --test cli/runtime-sources.test.mjs cli/local-dev-relay.test.mjs cli/agent-contract.test.mjs` |
| SDK 登录、会话交接与 Vite 适配器 | `npm --prefix proxy-app-sdk test`。验证业务请求附带会话、401 重试与宿主路由时，构建 SDK 后运行 `node --test cli/sdk-http.test.mjs cli/sdk-bridge.test.mjs cli/sdk-server-auth.test.mjs`。 |
| 示例应用的任务调用与恢复行为 | `npm --prefix apps/pelican test` |

完整工作区可在相邻的 `apps/canvas/` 目录运行 `npm run test:e2e:auth`。这个浏览器测试使用本地 Portal/Gateway 测试服务，覆盖缺失交接后点击登录，以及已有会话刷新时直接进入工作区。用 `node --test tests/canvas-session.test.ts tests/gateway-session.test.ts tests/platform-status.test.ts` 核对换票归属、版本与错误分类。目标应用的真实平台验收还需在其实际入口完成登录并读取一项业务数据。

## 平台版本

执行平台操作前核对目标环境、应用 ID 和版本。`upload` 保存不可变候选包，在「我的应用 → 管理版本 → 测试版本」打开候选验证。首次 `publish` 提交开放申请，已开放应用的 `publish` 切换线上版本。显式选择旧版本的 `publish --version` 使用已有包。修改已上传包应升级版本，同版本冲突时先核对远端候选包和本地构建。[发布与回滚](../../../../docs/APP_LIFECYCLE.md)

交付时注明验证的是本地构建、真实会话与 Gateway、宿主桥接，还是平台候选版本。若缺少权限或环境，报告具体未验证的环节和已有证据。
