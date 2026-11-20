# duckingmind 应用开发指南

从 `proxy-app init` 创建 Web 应用，使用 SDK 接入平台能力，再按业务需要添加服务端函数或 MCP 工具。前端、服务端函数和宿主集成可以随同一个应用版本发布。

## 创建并启动应用

CLI 需要 Node.js 22.18 或更高版本。先按 [CLI 安装说明](../cli/README.md#安装)准备命令，并在需要创建平台应用时配置[管理凭证](../cli/README.md#应用管理与发布)。

```bash
proxy-app init apps/my-app --name "我的应用"
cd apps/my-app
npm install
proxy-app create
npm run dev
```

起始模板在开发预览和生产构建时都从 `manifest.name` 读取浏览器标题和首页名称。

已有平台应用可将 `manifest.id` 设为其公开 slug 或稳定 `app_...` ID，安装项目依赖后直接运行 `npm run dev`。新应用的 `create` 会把平台分配的 ID 写回 manifest。`dev` 先完成创建者授权和草稿登记，再通过 `dev:server` 启动 Vite；应用用户在浏览器中通过 Portal 获取 App Session。这两次授权分别用于开发管理和业务数据访问。

`init` 生成 Web 应用，预置 `read_metadata` 能力并声明 `web`、`desktop` 兼容目标。主要文件如下。

```text
my-app/
├── manifest.json          # 应用标识、版本和展示信息
├── index.html             # Web 入口
├── vite.config.ts         # Vite 构建、开发会话和 Gateway 代理
├── src/agent-tools.mjs    # Agent 元数据、注册实现和运行时共用代码
├── src/agent-tools.d.mts  # 能力模块的 TypeScript 类型
├── src/main.ts            # SDK 初始化和处理器注册
├── agent/guide.md         # 应用工作规则
├── agent/workflow.md      # 多步调用流程
├── agent/examples.json    # 经过 schema 校验的调用示例
└── README.md
```

生成的 `src/main.ts` 已接入 `createAppClient(manifest.id, ...)`。模型和媒体用 `app.api.request()` 或 `app.api.stream()`，用户数据用 `app.storage.*`。需要持久化浏览器草稿或缓存时，按 `app.auth.status()` 返回的 `accountScope` 分区。网页启动时可复用 Portal 交接的会话。需要登录时，在用户点击后调用 `app.auth.login()`，桌面由宿主处理同一调用。三个运行入口的契约见[会话与错误](API_REFERENCE.md#会话与错误)。

清单也无需填写 `apis`、`permissions`、`backend`、`pricing`：默认使用平台 Gateway，公开数据接口由
平台签发的 App Session 或 API Key scope、账户权益和路由策略控制，应用默认可使用公开 KV。已有应用
可以保留 `apis` 作为能力目录元数据，但它不会额外收窄 Gateway 授权。

## 选择业务执行方式

| 业务需求 | 接入方式 | 执行位置 |
| --- | --- | --- |
| 界面交互、KV、直接调用模型或媒体 API | Web 页面 + App SDK | Portal 托管页面，SDK 使用 App Session 调用 Gateway |
| 在一次 HTTP 请求内完成校验、聚合或短业务编排 | `functions.request` | Gateway 转发至 Runtime Host 的单次 QuickJS 沙箱 |
| 批处理、长时间编排、进度查询、重试和取消 | `functions.task` | Gateway 持久化并调度任务，Runtime Host 为每次尝试创建独立沙箱 |
| 让 Codex 操作应用界面或文档 | `src/agent-tools.mjs` | 私有主应用通过 MCP 和宿主桥接调用子应用注册的处理器 |

浏览器托管入口统一为包根目录的 `index.html`。SDK 的 `local` 和 `direct` 选择客户端的会话接入方式。服务端函数由 manifest 的 `functions` 声明，桌面宿主兼容由能力的 `targets` 表达。

单次图片或视频生成可直接使用 Gateway 已有的媒体任务接口。需要跨步骤聚合、统一业务进度或执行应用自己的重试流程时，再增加应用任务函数。

## 接入服务端 Runtime

按需求把示例中一种或两种 `functions` 声明合入现有 `manifest.json`。每种函数最多声明一个入口。请求通过 `request.routes` 声明的 `/api/` 路径区分，任务可在 `handle` 中按 `task.name` 区分业务操作。`task.concurrency` 控制同一应用版本同时运行的任务，`max_attempts` 控制业务执行的尝试上限，`timeout_ms` 是单次请求或尝试的执行时限。

```json
{
  "functions": {
    "request": {
      "entry": "runtime/handler.mjs",
      "routes": ["/api/my-app/echo"],
      "timeout_ms": 30000
    },
    "task": {
      "entry": "runtime/task.mjs",
      "concurrency": 4,
      "max_attempts": 3,
      "timeout_ms": 60000
    }
  }
}
```

### 编写入口与构建产物

`runtime/handler.mjs` 导出 `handler(request, context)`，并返回 `Response`。

```js
export async function handler(request, context) {
  const { text } = await request.json()
  return Response.json({ text, version: context.appVersion })
}
```

`runtime/task.mjs` 默认导出带 `handle(task, context)` 的对象，返回可序列化的业务结果。

```js
export default {
  async handle(task, context) {
    await context.reportProgress({ percent: 50, message: '正在处理' })
    return { text: task.payload.text, attempt: task.attempt }
  },
}
```

无状态 QuickJS 沙箱提供受限 Web API、平台验证后的身份和取消信号。通过 `context.platform.request('/models')` 等调用允许的 Gateway 路由，通过平台 KV 等接口持久化数据。函数模块使用 `runtime/` 下的相对 ESM 导入，外部依赖须在构建阶段打包且兼容 QuickJS。平台能力范围见 [SDK 函数契约](../proxy-app-sdk/README.md#无状态应用运行时契约)。

`proxy-app dev` 从项目根目录 `runtime/` 读取 `.js`/`.mjs` 模块，`proxy-app pack` 则从构建产物 `dist/runtime/` 收包。上面的纯 JavaScript 示例可在 `package.json` 的 `scripts.build` 中追加复制步骤。

```json
{
  "build": "npm run typecheck && vite build && node -e \"require('node:fs').cpSync('runtime', 'dist/runtime', { recursive: true })\""
}
```

使用 TypeScript 时，`functions.*.source` 可指向 `src/` 下的源码用于 CLI 校验。项目需要在启动 `dev` 前生成声明的 JavaScript 入口，并在发布构建中将其写入 `dist/` 下的同一相对路径。构建结果应包含入口及其相对依赖，服务端模块放在 `runtime/` 下，由 Admin 从 ZIP 提取为私有版本源码。

### 从 SDK 调用

示例中的 `app` 是 `createAppClient()` 返回的客户端。SDK 路径相对于 Session 的 `/v1` 基址。请求函数的 envelope `path` 匹配 manifest 的路由声明，返回 SSE 时使用 `app.api.stream()`。

```ts
const echo = await app.api.request('/app-runtime/request', {
  method: 'POST',
  body: JSON.stringify({
    path: '/api/my-app/echo',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { text: 'hello' },
  }),
})
```

为每次新操作生成并持久保存一个 `operationKey`，例如使用 `crypto.randomUUID()`。同一次操作超时重试时复用该键及相同 `name`、`payload`。提交返回 `202` 和任务 ID，应用保存 ID，用查询接口读取进度与结果。

```ts
const { task } = await app.api.request<{ task: { id: string } }>('/app-runtime/tasks', {
  method: 'POST',
  body: JSON.stringify({ name: 'echo', payload: { text: 'hello' }, idempotency_key: operationKey }),
})
const taskPath = `/app-runtime/tasks/${encodeURIComponent(task.id)}`
const snapshot = await app.api.request(taskPath)
// 用户请求取消时调用 app.api.request(`${taskPath}/cancel`, { method: 'POST' })
```

前端持续查询 `queued`、`running`，收到 `succeeded`、`failed` 或 `canceled` 后停止。Gateway 使用至少一次执行语义，外部副作用成功后仍可能重跑同一任务。对支持去重的下游写操作传递基于 `task.idempotencyKey` 的稳定键，多个写步骤各用稳定的不同后缀。提交时的 App Session 过期可能使排队任务失败；终态记录及提交幂等键的保留期为七天。已上传版本的任务按提交版本执行，切换线上版本后，同一用户在同一 App 下仍可按任务 ID 查询或取消。

### 本地调试

| 验证场景 | 入口 | 行为 |
| --- | --- | --- |
| 日常开发和云端一致性验证 | `npm run dev` 后调用 Gateway `/v1/app-runtime/*` | CLI 在启动时登记两种函数的源码，Gateway 调用同环境的 Runtime Host，私有草稿仅对创建者开放 |
| 快速调试一次性 `request` 的 UI | Vite `createAppRuntimeDevPlugin()` + 本地 `/api/*` | 在 Vite 进程中加载 handler，`context.user` 缺省。验证真实身份、权限和 QuickJS 兼容性时使用 Gateway 路径 |
| 本机联调平台部署 | 本地 Portal、Admin API、Gateway、Runtime Host | 平台组件使用同一环境的身份和数据配置。CLI 设置 `PROXY_PORTAL_URL`、`PROXY_API_BASE_URL` 和 `PROXY_PLATFORM_GATEWAY_URL` |

任务函数始终由 Gateway 调度。修改 `runtime/` 后重新生成需要编译的模块，再重启 `proxy-app dev` 更新本地开发草稿。该草稿尚未上传 ZIP，同版本后续派发的任务会读取更新后的源码；需要固定测试代码时使用另一个版本。修改已上传或已发布的版本时先递增 `manifest.version`。`backend.type: "container"` 是独立的 Docker 本地兼容方案，云端应用函数使用 `functions`。

如果函数不可用，先核对浏览器的应用版本、平台环境、创建者会话和 `entry`。如果请求返回 `APP_RUNTIME_ROUTE_DENIED`，检查 envelope 的 `path` 和 manifest 路由。查询中长时间没有业务 `progress` 时同时查看 `runtime` 运行态；记录任务 ID 与 `request_id` 便于定位。

## 添加 MCP 能力

`src/agent-tools.mjs` 是源码侧的 MCP 注册入口。构建时 CLI 执行 `registerAgentTools` 收集目录，运行时 SDK 用同一条 `registry.register(declaration, handler)` 路径绑定处理器。主应用读取构建生成的能力目录和 `agent/` 指南，在应用启动前即可展示工具和 API 参考。应用源码通过注册函数提供契约，发布包由 CLI 填充 `manifest.agent`。

在 `src/agent-tools.mjs` 导出 Agent 元数据和 `registerAgentTools`。在注册调用中显式填写 `access`、`input_schema`、`output_schema`，并在运行模式提供 handler。该模块是项目代码，会在本地构建时加载，应保持不依赖浏览器状态或凭据：

```js
export const agentMetadata = {
  namespace: 'notes',
  targets: ['web', 'desktop'],
  contract_version: '1.0.0',
  summary: '读取和编辑文档。',
  keywords: ['notes', '文档'],
  guide: { entry: 'agent/guide.md' },
  examples: 'agent/examples.json',
}

export function registerAgentTools(registry, app) {
  const collectOnly = app === undefined
  const unregister = registry.register({
    name: 'read_document',
    description: '读取当前文档摘要。',
    access: 'read',
    idempotent: true,
    targets: ['web', 'desktop'],
    input_schema: {
      type: 'object',
      properties: { document_id: { type: 'string' } },
      required: ['document_id'],
      additionalProperties: false,
    },
    output_schema: {
      type: 'object',
      properties: { id: { type: 'string' }, text: { type: 'string' } },
      required: ['id', 'text'],
      additionalProperties: false,
    },
  }, collectOnly ? undefined : async (input, context) => {
    context.signal.throwIfAborted()
    return app.editor.readDocument(input.document_id)
  })
  return typeof unregister === 'function' ? [unregister] : []
}
```

应用运行时把同一个函数接到 SDK registry；构建时不传第二个参数，CLI 会用 collector 收集声明：

```ts
const unregister = registerAgentTools({
  register: (declaration, handler) => agent.register(declaration, handler!),
}, { editor })

agent.setStatus({ state: 'ready' }, { scope: 'editor', priority: 10 })
await agent.ready()
```

处理器挂载、登录或文档加载完成后再注册；组件卸载时调用返回的注销函数。

### 迁移已有应用

已发布应用包仍可使用旧版 manifest 契约；迁移仅影响源码校验、构建和后续发布。把旧 `manifest.agent` 中的元数据（`namespace`、`targets`、`contract_version`、`summary`、`keywords`、`guide`、`examples`）移到 `src/agent-tools.mjs` 的 `agentMetadata`，把每项 Schema 与真实处理器合并到 `registerAgentTools` 的注册调用。旧的 `enabled` 和 `entry` 不需要迁移：模块存在时由构建生成启用的发布契约，入口按约定固定为 `src/agent-tools.mjs`。最后删除源码 manifest 中的整个 `agent` 字段，再运行 `proxy-app validate` 和 `proxy-app pack`。独立 `capabilities` 数组会被 CLI 拒绝。

## 写能力的约束

写能力必须在输入 schema 中要求字符串类型的 `idempotency_key`。涉及文档或节点时，同时要求 `expected_revision`，先读取最新状态再提交。超时、断连或进程退出后不要自动重放写入，先读取实际状态；确认同一操作仍需重试时，复用原幂等键和完全相同的参数。

业务前置条件通过 `agent.setStatus()` 表达：

| 状态 | 调用方行为 |
| --- | --- |
| `loading` | 等待应用完成初始化 |
| `auth_required` | 引导用户在主应用或应用内登录 |
| `no_document` | 先列出、打开或创建文档 |
| `ready` | 查询能力可用性后调用 |
| `busy` | 等待当前保存或写操作完成 |
| `error` | 按 `reason`、`retryable` 和 `nextAction` 恢复 |

## Web 与私有桌面宿主兼容目标

新应用由 Portal 以同源顶层页面启动。Portal 用 HttpOnly 设备 Cookie 换取绑定应用和版本的 App Session，再交给当前标签页；应用访问用户资料、KV 和 Gateway 时携带该短期 bearer Session。设备 Cookie 不会暴露给应用代码。
`proxy-app init` 生成的源码在开发环境选择 `local`。manifest 不声明 runtime，入口统一为根目录的 `index.html`。

应用级 `agent.targets` 和能力级 `targets` 只能使用 `web`、`desktop`。这里的 `desktop` 是面向私有平台宿主的兼容目标；宿主源码、Electron 实现和发布流程不在公开仓库中。两种模式共用能力名、schema、授权和错误协议：

- `web`：主应用从云端加载 `index.html`，通过受控 Web Bridge 注册处理器。
- `desktop`：私有主应用下载并校验桌面包，在其受控运行时中注册处理器。

普通浏览器页面没有主应用 Bridge，SDK 会继续运行应用界面，但能力不会发布给 Codex。双目标应用可通过平台提供的桌面入口选择运行模式；公开 CLI 不构建或发布桌面安装包。

## 验证和发布

```bash
proxy-app validate
proxy-app pack -o dist/my-app.zip
```

`validate` 会加载代码能力模块，检查 manifest、目标、Schema、指南路径和示例，并比对已生成的发布契约；`pack` 会重新构建后再校验并输出 ZIP 和 SHA-256。构建前后会重新读取能力模块及依赖，代码契约在构建期间改变时拒绝打包。发布 manifest 自动写入 `contract_source: "code"` 和已校验的 Agent 元数据与能力清单。应用上传后，主应用在安装时只读取生成数据，不执行能力源代码，并再次校验包身份和摘要。

确认 ZIP 包根有 `index.html` 和 `manifest.json`；应用声明函数时，另检查 `runtime/` 中的入口和依赖。使用 `proxy-app upload` 保存候选版本，在 Portal「我的应用 → 管理版本 → 测试版本」验证该包的页面和业务调用。首次开放前设置按调用抽成，再用 `proxy-app publish` 提交开放申请；已开放应用用该命令显式切换线上版本。可用 `proxy-app status` 核对本地版本、线上版本与审核状态。详细步骤和历史版本回滚见[应用开放与版本管理](APP_LIFECYCLE.md)。
