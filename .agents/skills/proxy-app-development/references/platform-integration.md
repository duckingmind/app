# 从 App Session 到平台业务请求

先选一个能证明目标功能可用的操作。图片应用可读取图片模型目录，云文档可读取当前用户的文档条目。获得 `account_scope` 后，用同一个客户端发起这个请求。完整交接的发布页可以直接访问 Gateway；缺少会话时由登录入口恢复。[平台登录与鉴权](auth-and-login.md)

## 选择接口

| 用户操作 | 实现与验收 |
| --- | --- |
| 显示当前账户 | 用 `app.user.getProfile()` 取资料。资料接口成功只证明该次资料读取成功，模型权限要用实际模型目录或调用验证。 |
| 打开和保存个人文档 | 用 `app.storage.getEntry(key)` 读取正文和 revision。成功读取返回 `null` 才能按新记录处理；网络或权限失败时保留本地草稿、暂停自动覆盖。保存用 `app.storage.set(key, value, { expectedRevision, idempotencyKey })`，新增用 revision 0，更新用读到的 revision。需要正文和索引一起提交时用 `batch`。[KV 契约](../../../../docs/API_REFERENCE.md#通用应用-kv-存储) |
| 列出能用的模型 | 按功能用 `app.api.request(path)` 读取目录。语言模型用 `/models`，图片、视频、音乐、音色设计分别用 `/images/models`、`/videos/models`、`/music/models`、`/voice-design/models`。按目标协议解析条目，区分成功但为空、结构异常和请求失败。[模型选择与输出校验](model-integration.md) |
| 生成媒体并在刷新后继续 | 以图片为例，文生图提交到 `/images/generations`，参考图编辑用 `/images/edits`。提交前在当前账户保存操作的幂等键，取得任务 ID 后按 `/images/tasks/{id}` 查询；已发出但未收到 ID 时，按 `/images/by-idempotency-key/{key}` 核对。视频的任务读取是 `/videos/{id}`。每类媒体使用自己的提交、查询与终态协议。[媒体契约](../../../../docs/API_REFERENCE.md#模型与媒体请求) |
| 保存文件并再次打开 | 用 SDK 导出的 `uploadApplicationMediaAsset(app.api, { file, idempotencyKey })`。SDK 负责申请上传、向签名地址发送字节和确认完成；对象存储请求只使用上传授权。保存返回的资产 ID，再次预览时通过 `/media/assets/{id}` 读取新的短期地址。任务 ID 用于查进度，资产 ID 用于读文件。[上传实现](../../../../proxy-app-sdk/src/media-assets.ts) |
| 调用应用自己的服务端函数 | 用 `app.api.request('/app-runtime/request', …)`，外层为 POST，正文的 `path`、`method`、`body` 对应 manifest 声明的业务路由。Canvas 的云目录使用 `/api/canvas/library/list`；新应用填自己的路径。长任务另走任务接口。[Runtime 与会话](runtime-and-session.md) |

传给 `app.api.request` 的路径从业务资源开始，例如 `/images/models`。开发预览由 Vite 把 `/v1` 转给 Gateway，发布网页以会话返回的 `gateway_url` 为根，桌面走宿主桥接。让 SDK 附加鉴权。把 Portal 同源换票请求留在登录模块，业务模块无需接触 Cookie、开发者 token 或自行拼接 Gateway 域名。[SDK 与地址职责](../../../../docs/API_REFERENCE.md#地址职责)

## 部分失败与恢复

Canvas 用 `Promise.allSettled` 并行读取独立的数据。新应用只加载本功能需要的项。例如，资料失败但图片目录成功时，保留模型选择，允许单独重试资料；文档读取失败时保留草稿，等取到云端版本后再同步。任一请求明确返回会话失效时，把事件交给同一个登录入口，暂停该分区的云读写。恢复时检查结果是否仍属于当前分区和本次操作，再更新界面。诊断保留操作名、状态码、业务码和请求编号。

## 在本地代码中查证

完整工作区的 Canvas 源码位于与 `app/` 并列的 `apps/canvas/`；独立检出应用开发仓库时，可使用上面的 SDK 和 API 参考。下列路径相对 Canvas 根目录。

| 要核对的行为 | 源码入口 |
| --- | --- |
| 客户端初始化、标签页交接和同源换票 | `src/platform-client.ts`、`src/gateway-session.ts`、`src/canvas-session.ts` |
| 登录按钮、接纳账户分区、换号后暂停旧操作 | `src/PlatformGate.tsx` 的 `check`、`login`、`admit`，以及 `src/local-storage-scope.ts` |
| 资料、媒体目录和文档各自的加载状态 | `src/App.tsx` 的 `refreshPlatform`，以及 `src/platform-status.ts` |
| 保存冲突、图片任务恢复、稳定资产 ID | `src/document-storage.ts`、`src/generation.ts`、`src/platform-asset-library.ts` |
