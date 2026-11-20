# 把技能接入平台账号

迁移源技能时，逐项确认谁在执行操作。文件解析、排版和下载若都在本机完成，可以直接使用。模型、媒体、云端 KV 和应用函数使用当前用户的 App Session。源技能依赖第三方账号时，确认新 App 有对应服务的授权入口和可调用接口。平台登录只覆盖平台授予的能力。

## 不同入口如何取得会话

| 用户从哪里进入 | 谁完成登录与交接 | App 的接法 |
| --- | --- | --- |
| Portal 打开的网页，`direct` | Portal 为当前用户和目标版本申请 App Session，在同源标签页交接后打开应用。 | 启动时复用已有会话。会话缺失或到期时，在用户点击后调用 `app.auth.login()`。发布版弹窗要求页面与 `portalURL` 同源，并有确定的应用版本。独立资源域名上的页面应引导用户从 Portal 入口打开。 |
| `proxy-app dev` 启动的网页，`local` | CLI 用创建者授权登记草稿并取得预览授权。浏览器用实际登录 Portal 的账号换取该草稿版本的 App Session。 | 沿用脚手架的 `localAppVersion` 和 `VITE_PROXY_PORTAL_URL`。SDK 的登录按钮打开 Portal，业务请求经本地 `/v1` 代理访问 Gateway。可以用不同于创建者的账号验证归属。 |
| 受信任的桌面宿主，`electron` | 宿主持有凭证，通过桥接处理登录、状态查询和业务请求。 | 宿主接管登录时，引导用户回宿主完成后重新检查；独立桌面应用按桥接能力调用 `app.auth.login()`。用会话的 `account_scope` 选择数据分区。 |

新 App 从脚手架的 `createAppClient(manifest.id, …)` 起步，保留 `appVersion` 和 `localAppVersion`。让入口、编辑器、保存和任务模块复用同一个客户端。若开发态也运行在桌面，先识别可信宿主桥接，再用开发模式选择 `local`。当前 SDK 在普通 `direct` 网页上的 `loginMode` 和 `recoveryMode` 也会返回 `host`；判断“返回宿主登录”还需确认确有宿主桥接。[CLI 脚手架](../../../../cli/templates/app/src/main.ts) · [SDK 登录实现](../../../../proxy-app-sdk/src/index.ts)

## 接入页面和业务操作

1. **打开页面。** 在受保护工作区挂载之前调用一次 `await app.platform.createSession()`，将返回的 `account_scope` 交给工作区。已有完整交接记录时直接进行首个业务读取，由 Gateway 验证凭证。需要实时核对身份时，例如用户点击“重新检查登录”，可调用 `app.auth.status()`。在启动时紧接着调用它可能多发一次 `/profile`，并行创建另一个客户端还可能让会话轮换与首个文档读取相撞。仍未取得分区时，先保留本机草稿并暂停云同步。
2. **点击登录。** 让 `app.auth.login()` 成为用户点击后的第一个异步调用，保留浏览器打开弹窗的用户手势。交接及一次性 state 校验交由 SDK。成功后调用 `app.platform.createSession()` 取得分区，再恢复当前操作。取消或弹窗被拦截时保留输入和登录按钮。需要重新选账号时用 `app.auth.login({ forceLogin: true })`。登录进行中合并并发的失效提示，避免多个弹窗或旧请求覆盖最新登录结果。
3. **发起受保护操作。** 使用 `app.api.*`、`app.storage.*` 或相应的工作区接口。SDK 在网页侧把 App Session 附到会话指定的 Gateway，桌面侧将请求交给宿主。Gateway 按用户、应用、版本和实际路由权限鉴权。函数从 `context.user` 读取可信身份。`manifest.apis` 描述功能，增加条目不会获得调用权限。网页通过 Portal 收集登录信息。独立桌面若使用宿主支持的邮箱登录，密码仅在本次提交时传给桥接，成功、取消或切换入口后清空。[应用 API 参考](../../../../docs/API_REFERENCE.md#会话与错误)
4. **退出或换号。** 网页的 `await app.auth.logout()` 清除当前客户端会话及其当前存储键，Portal 登录仍然有效。同一应用可有多个交接标识，退出后要验证刷新时的实际状态。按 `accountScope` 隔离草稿、缓存、幂等键和任务 ID。退出、换号或确定授权失效时停止旧分区的同步与轮询，丢弃迟到响应。确认新分区后才读写数据。`APP_ACCOUNT_SCOPE_UNAVAILABLE` 时保留原草稿并暂停同步，避免回退到公共键。

发布页提供 `refreshAppSession` 时，把刷新前的分区与换票结果比较。Canvas 检测到两个有效分区不同时，先通知工作区暂停同步，再以 `APP_ACCOUNT_CHANGED` 中断当前请求。应用登录成功并接纳新分区后才恢复操作。Canvas 和 Pelican 自行派发的 `proxy-app:session-ended` 属于应用内部约定；在目标应用里把恢复逻辑接到其登录、退出和实际请求失败路径。[SDK 登录实现](../../../../proxy-app-sdk/src/index.ts) · [Pelican 会话处理](../../../../apps/pelican/src/App.tsx)

## 按错误恢复

| 看到的结果 | 应用如何处理 |
| --- | --- |
| `authenticated: false`、`APP_LOGIN_REQUIRED`、启动时 `APP_SESSION_UNAVAILABLE`，或会话已过期 | 展示对应入口的登录操作。用户登录并回到同一分区后可继续读取数据。 |
| `APP_LOGIN_POPUP_BLOCKED`、`APP_LOGIN_CANCELLED` 或 `APP_LOGIN_UNAVAILABLE` | 分别提示允许弹窗、再次点击，或核对 Portal 同源入口与 manifest 版本。本地还要核对 `proxy-app dev` 和目标 Portal 环境。 |
| 同源换票返回 `DEVICE_TOKEN_INVALID`，或换票服务暂时不可用 | 前者提示用户点击登录。网络错误、非 JSON 响应或服务故障保留草稿并提供重试；保留 HTTP 状态、服务端业务码和请求编号供诊断。 |
| `APP_TARGET_VERSION_CHANGED` 或 `APP_DEVELOPMENT_VERSION_NOT_FOUND` | 发布页从 Portal 重新打开目标版本，本地核对 manifest 后重新登记草稿。保留账号和错误回执，便于定位版本问题。 |
| 权限拒绝、会话撤销或应用停用 | 看 `AppSdkError.code`、`authReason` 和 `requestId`。撤销应重新确认授权，权限不足或应用停用应显示对应原因并停止自动重试。网络、代理及单项资源加载错误提供单独重试。 |
| 写入超时或会话变化时请求已发出 | SDK 在执行前过期或请求使用的凭证已被并发替换时有一次受限重试。业务结果不明时先按原任务 ID 或幂等记录查询，确认账户一致后再恢复写入。[任务恢复](runtime-and-session.md#函数源码与任务恢复) |

验收时按目标入口覆盖已有会话、缺失会话后点击登录、取消及重新登录。涉及持久数据时，让 A 账号创建草稿或提交任务，再切到 B，检查 B 看不到 A 的内容，A 的迟到结果也不会写入 B。用一次权限拒绝或断网确认页面给出正确动作。框架已有的模拟回归见[网页登录测试](../../../../proxy-app-sdk/tests/auth-login.test.ts)和 [Gateway 请求测试](../../../../cli/sdk-http.test.mjs)。

## 分区切换的实现次序

切换前将未同步编辑留在原账户的本机分区，停止延迟保存、轮询以及仍会更新界面的请求。对于 SDK 未提供取消信号的 KV 写入，在写入结束前暂缓本应用发起的登录切换，保留原分区的幂等键与预期版本。每个异步任务应捕获启动时的分区和一次会话标识；请求发出前和结果写入前都要检查。后续登录回到同一账户时，新会话也应丢弃上次已取消操作的回包。网络断开属于状态未知，不能据此把旧草稿写成访客数据。

登录完成后重新查询身份，再加载新账户的 KV、图片缓存和模型偏好。访客草稿的迁移标记绑定目标账户，确认保存成功后清理源记录。退出后若提供本机模式，应明确其作用范围，并在下一次显式登录后恢复正常身份检查。模型接口的错误分类与验收见[模型接口对接](model-integration.md)。

## 登录入口联调

- **开发预览**。记录实际页面的 origin、`manifest.id` 和 `manifest.version`。`proxy-app dev` 登记草稿后为子 Vite 进程注入 `PROXY_APP_DEV_SESSION_ID`、`PROXY_APP_DEV_SESSION_VERSION`、预览授权及配套 Portal/Gateway 地址。Vite 热更新会读到新 manifest，已签发的授权仍绑定启动时的版本。同源 `GET /__proxy-app/auth/grant` 返回 JSON 仅说明有授权，还须对齐两个版本。遇到旧授权时，停止该应用占用目标端口的开发进程，用 `npm run dev -- --port <原端口>` 重新登记，并确认重新打开的是该地址。单独运行 Vite 适合本机界面预览。排查时仅记录版本、端口、HTTP 状态、错误码和请求编号。[CLI 开发命令](../../../../cli/README.md)
- **发布网页**。Portal 可以交接当前标签页会话。支持免重复登录或会话续期的页面可像 Canvas 一样为 SDK 的 `direct` 运行时提供 `refreshAppSession`。回调只向同源 `POST /api/market/apps/{manifest.id}/sessions` 发送 `{expected_version: manifest.version}`，使用 `credentials: 'same-origin'`、`cache: 'no-store'`、`redirect: 'error'`。校验返回的应用身份（ID、slug 或已声明别名）、版本和会话结构，由 SDK 验证 Gateway 地址。换号时中断旧操作。设备授权缺失时让用户点击 SDK 登录。在 `local` 使用 CLI 预览授权，在 Electron 交给宿主。[SDK 实现](../../../../proxy-app-sdk/src/index.ts)
- **独立桌面**。按可信桥接及宿主能力选择 SDK 登录。Canvas 识别到 `window.proxyApp.agent.target === 'desktop'` 且登录由子应用发起时，提供邮箱和密码表单，调用 `app.auth.login({ email, password })`；有 OAuth 或由工作室代理登录的宿主可沿用宿主流程。网页始终由 Portal 处理交互登录。登录后重新取得账户分区，再读取用户资料和业务目录。
- **交接记录**。SDK 可读取当前标签页的交接记录。兼容旧标识或版本时，在初始化客户端前核对记录归属和 `app_version`。只清理确定属于本应用且版本过时的记录，保留其他应用的标签页会话。令牌只交给 SDK，避免进入 URL、持久化草稿、日志或诊断截图。
- **证据**。已有有效交接时，刷新可进入工作区且不会因探测登录额外调用 `/profile`。缺少交接且设备授权失效时，受保护工作区保持关闭；用户点击完成登录后，首个业务请求才到 Gateway。资料展示本身可以读取 `/profile`。用实际应用区分这两类请求。[平台接口接入](platform-integration.md) · [验证与发布](verification.md)
