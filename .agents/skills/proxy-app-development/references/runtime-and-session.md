# Runtime 与会话

## 身份和执行环境

- `app.api.*` 使用相对于 Session `gateway_url` 的路径，例如 `/app-runtime/request`。`gateway_url` 已含 `/v1`。CLI 管理凭证用于平台应用操作，浏览器通过 Portal 获取 App Session。鉴权归属由会话推导，函数从 `context.user` 等可信字段获取身份。[应用 API 参考](../../../../docs/API_REFERENCE.md)
- 用户本地草稿、缓存、提交中的幂等键和任务 ID 要按 `accountScope` 分区。账号切换时停止旧账号的轮询和同步，再加载新分区。会话刷新后仍用已有操作记录恢复。调整持久化字段时，保留旧记录读取和未完成任务恢复所需的数据。
- `proxy-app dev` 启动时用创建者授权登记草稿，开发用户仍通过 Portal 获取会话。默认开发链路可以使用远程平台。整套本地联调时让 `PROXY_PORTAL_URL`、`PROXY_API_BASE_URL`、`PROXY_PLATFORM_GATEWAY_URL` 和 Runtime Host 回调指向同一环境。[本地调试](../../../../docs/APP_DEVELOPMENT.md#本地调试)
- `createAppRuntimeDevPlugin()` 在 Vite 进程加载一次性 handler，本地 `context.user` 缺省。两种函数可经 Gateway 进入真实 QuickJS 环境，持久任务始终走 Gateway。`backend.type: "container"` 是 Docker 本地联调入口。可发布的服务端逻辑使用 `functions`。[Vite 适配器](../../../../proxy-app-sdk/src/vite-runtime.ts)

## 函数源码与任务恢复

- 检查 manifest 的 `entry` 与根目录 `runtime/`、发布构建的 `dist/runtime/` 是否对应。TypeScript 项目应在启动 `dev` 前和发布构建时分别生成 JavaScript 模块。相对 ESM 依赖需随入口产出，外部库先打包并确认兼容 QuickJS。服务端业务通过 `context.platform.request()` 使用获准的 Gateway API。[函数构建示例](../../../../docs/APP_DEVELOPMENT.md#编写入口与构建产物)
- 修改函数源码后重启 `dev` 重新登记。未上传的开发草稿可更新，同版本之后派发的任务可能读到新代码。需要复现固定版本时用独立版本。修改已上传版本先递增 `manifest.version`。[开发草稿与版本](../../../../cli/README.md#应用服务端运行时)
- 提交前为新的用户操作保存幂等键和原始输入。超时用同一键、同一 `name` 和 `payload` 重试，拿到任务 ID 后按 ID 查询。提交去重受用户、应用和版本约束。切换线上版本后，优先用已有任务 ID 在同用户同应用的新版会话中查询或取消。
- 按至少一次执行设计任务副作用。用 `task.idempotencyKey` 派生各步骤的稳定业务键，并在下游支持时传递。持久保存已创建的下游任务 ID，恢复时查询现有状态。请求取消后继续读取 Gateway 终态，已发生的外部副作用需要业务自行处理。区分 App Runtime task ID、下游媒体任务 ID 以及各自的取消语义。[SDK 任务调用与恢复](../../../../docs/APP_DEVELOPMENT.md#从-sdk-调用)

## 从症状定位

| 症状 | 优先核对 |
| --- | --- |
| CLI 在 Vite 启动前失败 | 检查创建者账户、manifest 标识、目标环境和本地函数文件。`APP_LOCAL_MANIFEST_CONFLICT` 时核对远端同版本是否已有候选包及 manifest/模块是否一致。[CLI 开发中继](../../../../cli/local-dev-relay.mjs) |
| 页面能打开，业务调用 401/403 | 按[登录与鉴权](auth-and-login.md#按错误恢复)区分登录失效、权限拒绝和版本不符。`APP_RUNTIME_SESSION_REQUIRED` 时核对是否使用绑定用户和应用的 App Session。 |
| 任务以 `APP_SESSION_EXPIRED` 失败 | 确认原任务终态，重新登录后按 ID 读取任务并核对已有副作用，再决定是否发起新操作。[SDK 任务调用与恢复](../../../../docs/APP_DEVELOPMENT.md#从-sdk-调用) |
| `APP_RUNTIME_FUNCTION_UNAVAILABLE` | 核对会话绑定版本、草稿创建者、manifest 是否声明该函数、版本源码中是否存在对应 `entry`。[开发调试与版本核对](../../../../docs/APP_DEVELOPMENT.md#本地调试) |
| `APP_RUNTIME_ROUTE_DENIED` 或 `APP_RUNTIME_LOAD_FAILED` | 路由错误先区分外层 Gateway 请求、envelope 的 `/api/` 路径和函数内的 `context.platform.request()`。加载错误查 ESM 导出、相对依赖、实际打包源码和沙箱支持的 API。[函数入口与构建产物](../../../../docs/APP_DEVELOPMENT.md#编写入口与构建产物) |
| `202` 后一直排队或进度迟迟无变化 | 保存 `request_id`、task ID、版本和错误码，区分业务 `progress` 与 `runtime` 心跳。先查 Gateway 的派发、租约和 Session，再查 Runtime Host 的容量、健康和平台回调。结合任务状态决定恢复方式。[任务调试](../../../../docs/APP_DEVELOPMENT.md#本地调试) |
| `TASK_IDEMPOTENCY_CONFLICT` | 找到该键原来对应的操作，比较 `name` 和规范化后的 JSON payload。恢复原操作用原参数，确认为新操作才生成新键。[任务提交与幂等键](../../../../docs/APP_DEVELOPMENT.md#从-sdk-调用) |
