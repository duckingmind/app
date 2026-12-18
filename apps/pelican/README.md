# Pelican Probe

Pelican Probe 通过 Gateway 持久任务生成 HTML/SVG 动画，并把结果写入应用共享画廊。

## 任务链路

浏览器通过 Proxy App SDK 的 `/v1/app-runtime/tasks` 提交、查询和取消任务。提交请求只等 Gateway 持久化任务并返回 task ID；模型调用在此之后由 Runtime Host 执行。前端状态轮询与提交分离，只负责显示进度和取回已保存结果。正式环境使用已发布版本，本地开发使用登记到草稿版本的 `functions.task` 源码；CLI 开发者授权只产生该应用/版本的本地预览许可，应用用户仍用自己的 Portal 账户获得自己的 App Session。任务函数通过 Gateway 调用模型和共享存储接口。

任务函数最多执行两次，以便恢复一次瞬时失败；任务重试会复用原任务幂等键。上游若已处理请求但响应在传输中丢失，第二次执行仍可能产生重复模型调用或费用，是否去重取决于上游是否支持该幂等键。当前应用版本为 `0.3.8`；本地开发需重启 CLI 重新登记草稿版本，生产环境需发布此版本。

开发和生产使用同一条任务链路。Vite 只负责提供页面并把浏览器请求代理到 Gateway，不执行任务。CLI 在本地开发登记时发送 `runtime/task.mjs` 到平台并保存到对应草稿版本；构建产物中的同一文件会随应用 ZIP 上传。

## 任务恢复与共享画廊

Gateway 接受任务后，即使关闭页面也会继续执行。浏览器按账户保存任务编号和待确认的提交参数。应用确认账户身份后才会恢复任务，旧版记录只迁移给匹配的用户。

- 已取得任务编号时，页面自动恢复跟踪，正常情况下约每 1.2 秒查询一次。
- 未收到提交回执时，模型和思考强度保持锁定。重新打开页面不会自动提交。点击“继续确认原任务”会沿用原参数和请求编号，由 Gateway 判断是否已经受理。
- 所有用户都能查看共享画廊。生成操作不等待画廊加载，模型、账户和画廊可单独重试。

共享 KV 的 `pelican/results/{taskId}` 保存作品。任务完成后会尝试写入 `pelican/recent/{反向时间}/{taskId}` 索引。画廊每页读取最多 9 条作品正文，有索引的作品优先按时间倒序展示。未建立索引的旧作品按存储键分页，在每页内按时间倒序显示。索引写入失败不会导致已保存的作品重新生成。

## 生产环境登录与启动

Pelican 的生产入口由应用静态资源路由直接返回 `index.html`，不依赖平台应用启动页完成登录或权限判断。页面先读取当前标签页的 App Session；没有有效会话时，Pelican 使用同源 HttpOnly 设备授权向 `/api/market/apps/pelican/sessions` 换取绑定 Pelican、当前发布版本和所选工作区的 Gateway App Session。设备授权过期后，用户可在 Pelican 内打开 Portal 登录弹窗，Portal 完成账户登录并把 Pelican 专属会话交回当前标签页。Cookie 留在 Portal，应用只得到自己的 App Session。

换票接口只接受同源 JSON POST，并在服务端根据 URL 中的应用身份解析当前已发布版本；请求体不能选择 `app_id`、用户或工作区。短期 App Session 过期后 Pelican 自动换票；若设备授权失效，则在应用内显示重新登录操作。账户切换会暂停当前账户的数据同步和任务跟踪，并保留待恢复任务状态；重新登录后按服务端账户身份恢复或隔离状态。临时会话接口故障可重试，应用权限或版本问题单独提示。Gateway 任务、模型请求、用户资料和共享画廊仍由 App Session 授权，并继续通过 Gateway 执行。

## 本地开发

从仓库根目录运行 `npm ci` 和 `npm --prefix proxy-app-sdk run build`，随后进入 `apps/pelican`。应用和 Vite 配置均使用 SDK 包的公开导出。

运行 `npm run dev` 启动 `proxy-app dev`。CLI 只完成开发者授权和应用登记；页面通过 Portal 登录弹窗获取绑定本地草稿版本的 App Session，Vite 只把 `/v1` 业务请求代理到配置的 Gateway。CLI 和 Vite 不保存用户会话。要使用本地 Gateway：

```sh
PROXY_PLATFORM_GATEWAY_URL=http://127.0.0.1:9002/v1 npm run dev
```

App Session 必须由目标 Gateway 环境签发，并绑定对应应用版本。使用本地平台时，CLI 的平台服务也应指向同一环境，例如：

```sh
PROXY_PLATFORM_URL=http://127.0.0.1:9004 \
PROXY_PLATFORM_GATEWAY_URL=http://127.0.0.1:9002/v1 \
npm run dev
```

如果 API 与 Portal 使用不同地址，可分别设置 `PROXY_API_BASE_URL` 和 `PROXY_PORTAL_URL`。使用其他环境签发的 Session 访问本地 Gateway，可能返回 `credential_invalid`。

本地运行 `proxy-app dev` 时，CLI 会在启动 Vite 前把本地 `runtime/task.mjs` 登记到应用创建者的草稿版本，并生成仅限该应用/版本的短期本地预览许可；修改该文件后重启 CLI 更新草稿。应用用户可以用自己的 Portal 账户登录本地预览，AST 的用户归属、工作区、配额和画廊权限仍是该用户自己的。预览许可不能换取其他应用或版本的会话。若提交任务返回 `APP_RUNTIME_FUNCTION_UNAVAILABLE`，请检查 Admin 与 Gateway 是否访问了包含该应用版本和函数源码的同一套数据，以及 App Session 的版本是否匹配。Runtime Host 只有在 Gateway 实际派发任务后才会记录 invocation 日志。

联调时可在浏览器 Network 面板确认任务请求发往 `/v1/app-runtime/tasks`；成功提交会返回 task ID，Runtime Host 应出现对应 invocation 日志。模型或共享存储调用失败时，在 Runtime Host 按 task ID 和 `task_attempt` 查找 `runtime.platform.request.failed`，再用该记录的 `gateway_request_id` 搜索 Gateway 日志。Runtime 默认记录 HTTP 状态、公开错误码和耗时，不记录请求/响应正文、提示词或凭证。

模型响应时间较长时，页面仍会轮询 Gateway 保存的任务状态；Runtime 接受任务后先上报一次初始运行态，随后每 30 秒上报运行阶段和心跳。任务卡会区分等待 Runtime Worker、等待 Gateway/模型响应、读取响应内容、Worker 未响应和心跳过期；心跳过期只表示状态流中断，不等于模型已失败。Pelican 的 Runtime 时限为 35 分钟，以覆盖 Gateway 单次 15 分钟响应等待及一次受限节点切换；任务时限到达前由 Gateway 负责决定路由结果，浏览器不等待模型 HTTP 请求。

## 开发命令

```sh
npm install
npm run dev
```

`npm run dev:server` 只启动 Vite，不会生成本地 App Session。使用 `npm run dev` 让 CLI 完成开发者登记后，应用仍通过 Portal 登录获取用户会话；生产环境使用相同的 Portal Cookie 换票流程。
