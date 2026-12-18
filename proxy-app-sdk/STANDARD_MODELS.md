# 标准模型接入指南

适用于 SDK 0.2.3 本地候选版和支持相同协议的 Gateway。0.2.1 候选版只覆盖原有六项操作。`@ducking-mind/proxy-app-sdk@0.2.0` 不含 `createStandardModels`、3D 和图片变换路由。可按 [SDK 说明](README.md#标准模型)构建或安装本地包。先登录应用，再检查当前账号的模型目录和报价。

应用用 `standard_model` 表达所需能力，用 `operation` 表达具体操作。例如，`image@1` 可以用于生成图片，也可以用于抠图。想选定某个实现时再传 `selection`。无需在应用清单中逐个声明模型。

## 选择操作

| 用途 | 标准 ID 和操作 | SDK 提交时传入 | HTTP 提交路径 |
| --- | --- | --- | --- |
| 文生图 | `image@1` · `generation` | 提示词，不传素材 | `POST /v1/images/generations` |
| 编辑图片 | `image@1` · `edit` | 提示词和 `reference_image`。仅 GPU 为 1 张，兼容模式为 1–16 张 | `POST /v1/images/edits` |
| 自动抠图 | `image@1` · `cutout` | 1 张 `source_image`，可设 `return_mask`，不传提示词 | `POST /v1/images/transforms` |
| 4 倍超分 | `image@1` · `upscale` | 1 张 `source_image`，`scale` 为 4，不传提示词 | `POST /v1/images/transforms` |
| 图片分层 | `image@1` · `layer_decompose` | 1 张 `source_image`，可选 `layer_count` 为 2、3、4，默认 3 | `POST /v1/images/transforms` |
| 生成视频 | `video@1` · `generation` | 提示词，可选帧或普通参考素材 | `POST /v1/videos` |
| 视频超分 | `video@1` · `upscale` | 1 条 `source_video`，可选 `scale` 为 2、3、4，默认 2 | `POST /v1/videos` |
| 音乐生成 | `audio@1` · `music` | `output.audio_mode` 指定 `song` 或 `instrumental`，输出 MP3 | `POST /v1/music/generations` |
| 图片生成三维模型 | `model3d@1` · `generation` | 1 张 `reference_image`，不传提示词 | `POST /v1/models3d/generations` |

**兼容模式的图片。** 编辑素材为 PNG、JPEG 或 WebP，在 SDK 中合计不超过 10 MiB。生成和编辑可选 `format`（`png`、`jpeg`、`webp`）和 `count`。用 `size` 指定像素尺寸时，省略 `resolution_tier` 和 `aspect_ratio`。抠图和超分只输出 PNG。具体实现可能限制尺寸、张数和格式。

**视频。** 只传提示词可文生视频。帧模式提供一张 `first_frame`，可以再加一张 `last_frame`。普通参考模式使用 `reference_image`、`reference_video`、`reference_audio`，支持的组合由具体模型规定。两种模式不能混用。输出可选 `duration_s`、`resolution`、`aspect_ratio`、`audio`（`silent` 或 `generated`）和 `format`（`mp4` 或 `mov`）。

**三维。** 上传一张当前用户在当前应用下拥有的静态 PNG、JPEG 或 WebP，最大 20 MiB 和 16,777,216 像素。选择主体清晰、遮挡少的单物体图片。只接受平台资产 ID，不接收外链、多视图或提示词。输出为单个静态 GLB 2.0 网格，最长边归一化为 1，无贴图。背面由模型推断，不能据此确定实物尺寸或保证可直接打印。

**执行范围。** 3D 始终使用平台批准的原生 GPU 工作流。新增的图片分层、音乐生成和视频超分自动要求 `gpu_only`。其他旧操作省略执行限制时，所选版本可能使用外部 API。希望整套应用只调用合格 GPU 时，采用下面的客户端用法，并在 Gateway 的 `media.gpu_only_app_ids` 中填入该应用 ID。该设置接受逗号分隔的 ID 或表示全部应用的 `"*"`，默认留空以兼容现有应用。

**三维素材的可见范围。** 上传会将原图保存到当前应用。三维估价只使用素材数量和输出规格。确认生成后，接单的 GPU 节点会收到去除元数据的图片副本，能够看到图片内容。其他操作的接单节点也需要读取实际输入，请在提交前告知用户。

## 只使用 GPU 的应用

使用 `createStandardModels(app.api, { execution: 'gpu_only' })`，也可以在单次 `prepare` 中传入同名字段。合格的个人、合作方和平台 GPU 都可接单。平台 API 负责登录、估价和任务管理，严格任务不会转给第三方推理平台。四个标准的九项操作均有 GPU 映射，共八个具名产品。能否报价取决于当前授权、发布、校准和在线供给。0.2.3 新增的文生图和单图编辑需要匹配的网关和已验收发布。

以下五个函数只做准备。示例中的 `app` 已通过用户绑定的 App Session 登录。先展示 `prepared.quote` 的模型、费用、有效期和素材处理范围，用户确认后再保存幂等键并提交。每个函数代表一次独立任务。

```ts
import { createStandardModels, type createAppClient } from '@ducking-mind/proxy-app-sdk'

export function gpuExamples(app: ReturnType<typeof createAppClient>) {
  const models = createStandardModels(app.api, { execution: 'gpu_only' })
  return {
    generateImage: (prompt: string) => models.prepare({
      standard_model: 'image@1', operation: 'generation', prompt,
      output: { count: 1, size: '1024x1024', format: 'png' },
    }),
    editImage: (id: string, prompt: string) => models.prepare({
      standard_model: 'image@1', operation: 'edit', prompt,
      references: [{ role: 'reference_image', asset_id: id }],
      output: { count: 1, size: '1024x1024', format: 'png' },
    }),
    splitImage: (id: string) => models.prepare({
      standard_model: 'image@1', operation: 'layer_decompose',
      references: [{ role: 'source_image', asset_id: id }],
      output: { layer_count: 3, format: 'png' },
    }),
    upscaleVideo: (id: string) => models.prepare({
      standard_model: 'video@1', operation: 'upscale',
      references: [{ role: 'source_video', asset_id: id }],
      output: { scale: 2, format: 'mp4' },
    }),
    composeSong: (lyrics: string) => models.prepare({
      standard_model: 'audio@1', operation: 'music',
      output: { audio_mode: 'song', format: 'mp3' }, lyrics,
    }),
  }
}
```

- **图片分层**返回同画布、独立的 PNG 资产，按 `index` 从 0 开始由底往上叠放。缺层、重复或尺寸冲突时 SDK 不会将结果当作完整图层组。
- **视频超分**只接收当前应用的一条 MP4 资产，不传提示词、时长或音频生成开关。使用 `video-upscale` 的 GPU 工作流。源文件须能识别单一视频轨、尺寸和帧数，最多 4096 帧。输出单帧不超过 6400 万像素，宽高均不超过 32768。实际可执行规格由发布和节点决定。
- **音乐生成**使用 `minimax-music-3.0`。歌曲模式 `song` 需要歌词，提示词可选。纯音乐 `instrumental` 需要提示词且省略歌词。提示词上限 2000 个 Unicode 字符，歌词上限 3500 个。无需传 `is_instrumental`。仅提交时发送原文。已获授权的执行节点可读取任务所需的文本或素材。

### 严格模式的 HTTP 流程

1. 单图编辑、图片抠图、图片超分、图片分层和视频超分先检查原件。使用用户绑定的 App Session 调用 `GET /v1/media/assets/{id}?probe=source_image`，视频改为 `?probe=source_video`。文件须属于当前应用和当前用户，最大 20 MiB。接口返回 `id`、`type`、`probe_id`、`expires_at`，有效期 5 分钟。SDK 自动完成，不用自行签名。3D 仍按单张参考图计数，创建时读取并校验资产。
2. 估价使用 `execution: "gpu_only"`。在 `input_profile.source_image.probe_id` 或 `input_profile.source_video.probe_id` 填入真实预检凭证。音乐改传 `prompt_length_bucket` 和 `lyrics_length_bucket` 两个整数。空文本填 0，非空按 Unicode 码点数从 256 起向上取最小的 2 的幂，例如 257 个字符填 512。估价不传原文、原件、资产 ID 或 URL。
3. 仅在 `known: true`、金额和币种有效、`binding.execution` 为 `gpu_only`、`binding.proof` 存在且 `binding.expires_at` 未过期时展示可确认报价。严格报价当前使用 USD，确认额度是该笔任务的扣费上限，更低的账户限额保持有效。供给可能变化。旧网关没有确认字段时应停止，禁止删掉限制重试。
4. 用户确认后，向上表对应路径提交，使用原 App Session 和已保存的 `Idempotency-Key`。在创建 JSON 中传 `model`、`variant`、展开的 `binding.parameters`、`execution: "gpu_only"`、`standard_binding: binding.proof` 以及实际输入。不要持久化凭证或将其写入日志。图片变换的输入是 `[{"type":"asset_id","asset_id":"原图ID"}]`，视频超分是 `[{"type":"asset_id","role":"source_video","asset_id":"原视频ID"}]`，均填在 `input_references`。音乐直接添加提示词或歌词。每份确认最长 5 分钟，只能创建一笔任务。
5. 用户改动输入或收到 `409 requote_required` 时重新准备并确认。提交超时先按原键查单，凭证过期不影响查单。`invalid_standard_binding` 表示会话或报价无法验证，`source_probe_required` 表示需要相应预检凭证，`gpu_confirmation_unavailable` 表示网关无法签发确认。没有可用报价时不要提交。

### 仅 GPU 的文生图和单图编辑

两项操作都使用 `flux2-klein-4b`，分别选择 `text-to-image` 和 `image-to-image` 发布。提示词必填，最多 512 个 Unicode 码点。固定输出一张 1024 × 1024 的 RGB PNG。多图、蒙版、其他尺寸、格式或批量输出需要另行支持。没有可用发布就停止，不能自动去掉 `gpu_only`。

- **文生图**不带素材或预检凭证。使用[仅 GPU 估价示例](examples/standard-gpu-images.json)的 `image` 对象。确认后向 `POST /v1/images/generations` 提交提示词和报价绑定字段。
- **单图编辑**使用同一文件的 `edit` 对象。原图必须是当前用户在本应用下的一张静态 PNG、JPEG 或 WebP，最多 20 MiB 和 16,777,216 像素。按 `source_image` 预检，用返回的 `probe_id` 替换占位符。估价时角色计数为 `reference_image: 1`。SDK 根据 `references` 自动完成预检。接单节点可读取去除元数据、最长边不超过 1024 像素的私有副本和提示词，原件留在应用资产库。
- 两项都以 JSON 异步提交，成功受理返回 HTTP 202。直接照用 `binding.variant` 的原生发布 ID，不加 `wf@`。凭证、预签名链接和原图内容均不写入订单。查询 `GET /v1/images/tasks/{id}`，或用原幂等键恢复。完成时核对 `operation` 和 `data` 中唯一一项的 `asset_id`、`width`、`height`、`content_type`。

下面是确认后提交给 `POST /v1/images/edits` 的请求体。替换发布 ID、确认凭证和预检时使用的资产 ID，同时发送原 `Idempotency-Key`。文生图省略 `input_references` 并使用自己的报价。

```json
{
  "model": "flux2-klein-4b",
  "variant": "<binding.variant>",
  "execution": "gpu_only",
  "standard_binding": "<binding.proof>",
  "n": 1,
  "size": "1024x1024",
  "output_format": "png",
  "prompt": "把杯柄改为橙色，保留白色背景",
  "input_references": [
    { "type": "asset_id", "role": "reference_image", "asset_id": "<asset_id>" }
  ]
}
```

## 第一步，先估价

所有标准请求共用 `POST /v1/estimates`。SDK 的 `app.api.request` 已包含 `/v1` 前缀。下例只估价，不会创建任务或扣费。即使用支持 `/estimates` 的旧客户端，服务端也须已启用标准估价。

```ts
import type { createAppClient } from '@ducking-mind/proxy-app-sdk'

type Estimate = {
  known: boolean
  amount: number | null
  currency?: string
  reason_code?: string
  binding?: {
    standard_model: string
    operation: string
    model: string
    variant?: string
    parameters: Record<string, unknown>
  }
}

export async function quoteMesh(app: ReturnType<typeof createAppClient>) {
  const quote = await app.api.request<Estimate>('/estimates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      standard_model: 'model3d@1',
      operation: 'generation',
      reference_counts: { reference_image: 1 },
      output: { format: 'glb', representation: 'mesh', appearance: 'geometry' },
    }),
  })
  if (!quote.known || quote.amount == null || !Number.isFinite(quote.amount) ||
      quote.amount < 0 || !quote.currency?.trim() || !quote.binding?.variant ||
      quote.binding.standard_model !== 'model3d@1' ||
      quote.binding.model !== 'model3d-generation' || quote.binding.operation !== 'generation') {
    throw new Error(quote.reason_code || '暂时无法获得有效报价')
  }
  return quote
}
```

- [九组估价示例](examples/standard-estimates.json)按顺序覆盖上表。`layers` 和 `videoUpscale` 的 `probe_id` 是占位符，先按上述流程替换。每次只发送一个键对应的对象，例如 `examples.mesh`，不要发送整个文件。估价传素材角色及数量，不传提示词、素材 ID、文件或 URL。
- 按标准估价使用 `standard_model`、`operation`、`reference_counts`、`output` 和可选 `selection`。严格模式还可带 `execution` 与相应的 `input_profile`。按具名模型估价使用 `model`、`model_type`、`variant`、`parameters` 等字段。两种写法分开使用。
- HTTP 200 仍可能返回 `known: false` 和 `amount: null`，此时显示“暂时无法报价”。`known: true` 且有有效 `binding` 时，展示金额与币种。报价会变化，提交时仍会检查权限、价格和供给。
- `binding` 给出实际的 `model`、`variant`、`operation` 和 `parameters`。SDK 会把它转换为对应业务接口的请求。直接调用 HTTP 时，要按该接口展开 `parameters` 并添加实际输入，不能把估价请求体原样发送到创建接口。

### 如何确认接口可用

1. 先查当前账号的模型目录。目录列出规格与版本，供给可能随时变化。
2. `known: false` 时不提交。`no_compatible_implementation` 表示没有匹配实现，`supply_unavailable` 表示当前供给不足，`pricing_unavailable` 表示暂时无法报价。SDK 会在 `prepare` 阶段抛错，可读取错误的 `code`。
3. 收到 HTTP 403 时确认会话身份、资产归属和工作流访问权限。HTTP 409 `idempotency_conflict` 表示同一键已用于不同请求，先查原单。用户明确创建新任务时才使用新单号。

### 如何读懂报价

下面是一份兼容模式的 3D 估价成功响应。严格报价还应包含上文的执行范围、确认凭证和有效期，币种为 USD。金额、币种和发布版本仅用于展示字段。实际接入时读取响应，不要硬编码这些值。

```json
{
  "estimated": true,
  "known": true,
  "amount": 0.03,
  "currency": "CNY",
  "pricing_source": "platform_catalog",
  "billing_unit": "per_task",
  "units": 1,
  "unit_price": 0.03,
  "may_change": true,
  "binding": {
    "standard_model": "model3d@1",
    "model": "model3d-generation",
    "variant": "release-1",
    "operation": "generation",
    "parameters": { "representation": "mesh", "appearance": "geometry", "output_format": "glb" }
  }
}
```

如果没有符合条件的供给，可能收到下面的响应。此时没有可用于标准提交的 `binding`。如果收到 HTTP 400，先检查操作、素材角色、输出字段以及是否混用了两种估价参数。

```json
{
  "estimated": true,
  "known": false,
  "amount": null,
  "pricing_source": "unavailable",
  "may_change": true,
  "reason_code": "supply_unavailable"
}
```

当请求同时带有 `standard_model` 和顶层 `model` 时，网关会返回 HTTP 400。按标准估价时移除顶层 `model`、`model_type`、`variant` 和 `parameters`。需要指定实现时使用 `selection.targets`，输出规格写入 `output`。

```json
{
  "error": {
    "type": "media_error",
    "code": "invalid_request",
    "message": "standard_model cannot be combined with legacy estimate fields"
  }
}
```

### 如何指定实现

| 选择方式 | 行为 |
| --- | --- |
| 省略 `selection` 或使用 `auto` | 平台默认模型优先，同等优先级保留目录顺序 |
| `curated` | 按给出的 1–8 个目标的顺序选择首个匹配项 |
| `pinned` | 提供一个目标。需要固定版本时同时给出 `workflow_id` 或 `variant` |

每个目标都需填写 `model`。同一目标的 `workflow_id` 与 `variant` 互斥。前者使用工作流发布记录 ID。工作流能否执行还取决于发布状态、会话权限、是否需要加入和实时供给。网关只向选中的首个目标估价，报价失败不会自动换下一个目标。需要改选时，重新估价并再次请用户确认。

例如下面的 `selection` 片段将 3D 请求固定到一个平台发布版本。把 `release-1` 替换为 `GET /v1/models3d/models` 返回的发布 ID。若改用 `curated`，第一个匹配版本当前无法报价，即使第二个有空闲算力，网关也不会自动切换。改选后需重新估价。

```json
{
  "selection": {
    "mode": "pinned",
    "targets": [{ "model": "model3d-generation", "workflow_id": "release-1" }]
  }
}
```

## 第二步，确认后只提交一次

以下示例要求 SDK 已导出 `createStandardModels`。传入已登录的应用客户端、已上传图片的资产 ID 和一个稳定的业务单号。用 `uploadApplicationMediaAsset` 上传时，取返回值的 `id`。对同一笔业务始终使用同一个单号。

```ts
import { createStandardModels, uploadApplicationMediaAsset, type createAppClient } from '@ducking-mind/proxy-app-sdk'

type App = ReturnType<typeof createAppClient>
type Receipt = { key: string; task_id?: string }

// 文件来自用户选择器。上传前告知用户图片会保存在应用资产库中。
// 重试同一文件上传时复用 uploadKey。生成任务使用另一把幂等键。
export async function uploadMeshImage(app: App, file: File, uploadKey: string) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
      !file.size || file.size > 20 * 1024 ** 2) throw new Error('请检查图片格式和大小')
  const asset = await uploadApplicationMediaAsset<{ id: string }>(app.api, {
    file, idempotencyKey: uploadKey,
  })
  return asset.id
}

export async function prepareMesh(app: App, imageId: string, orderId: string) {
  const calls = createStandardModels(app.api)
  const slot = 'mesh/' + orderId
  const prepared = await calls.prepare({
    standard_model: 'model3d@1',
    references: [{ role: 'reference_image', asset_id: imageId }],
    output: { format: 'glb', representation: 'mesh', appearance: 'geometry' },
  })
  return {
    quote: prepared.quote,
    // 展示费用与图片处理范围后，只在用户点击确认时调用。
    async confirm() {
      const key = crypto.randomUUID()
      // 记录已存在时停止提交，改用下面的 readMesh 查询原单。
      const saved = await app.storage.set(slot, { key }, { expectedRevision: 0 })
      if (!saved.success || !saved.revision) throw new Error('请先核对业务记录')
      const task = await prepared.submit(key)
      await app.storage.set(slot, { key, task_id: task.task_id }, { expectedRevision: saved.revision })
      return task
    },
  }
}

export async function readMesh(app: App, orderId: string) {
  const calls = createStandardModels(app.api)
  const receipt = await app.storage.get<Receipt>('mesh/' + orderId)
  if (!receipt) throw new Error('未找到当前应用的业务记录')
  return receipt.task_id
    ? calls.read({ standard_model: 'model3d@1', task_id: receipt.task_id })
    : calls.recover('model3d@1', receipt.key)
}
```

如果已有当前用户在本应用内的图片资产，可直接将其 ID 传给 `prepareMesh`。首次上传时，先用 `uploadMeshImage` 取得资产 ID。上传、估价、确认分开进行，只有 `confirm()` 会创建生成任务。若另一个页面已为同一单号写入记录，条件写入将返回 `APP_STORAGE_CONFLICT`，此时用 `readMesh` 查询原单。

### 使用 HTTP 提交时的字段对应关系

以下演示兼容模式。使用严格报价时还需在 JSON 内加入 `execution: "gpu_only"` 和 `standard_binding: binding.proof`。用户确认后向 `POST /v1/models3d/generations` 发送下列结构。请求头需要 `Authorization: Bearer <App Session>`、`Content-Type: application/json` 与已保存的 `Idempotency-Key`。将示例版本替换为实际的 `binding.variant`，将示例资产替换为本次上传所得的 ID。该接口会创建可能计费的任务。

```json
{
  "model": "model3d-generation",
  "variant": "release-1",
  "representation": "mesh",
  "appearance": "geometry",
  "output_format": "glb",
  "input_references": [
    { "type": "asset_id", "role": "reference_image", "asset_id": "asset-1" }
  ]
}
```

## 第三步，查询结果或恢复原单

| 情况 | 操作 |
| --- | --- |
| 准备阶段无报价 | `prepare` 会抛错，不创建任务。检查 `code`，提示修改参数、权限或稍后重试 |
| 提交后超时或回执丢失 | 先按保存的原键执行 `recover`。暂时查不到时保留原记录继续核实，避免换新键重复提交 |
| 任务处理中 | 用 `read` 间隔查询，退出页面时停止轮询 |
| 用户取消 | 视频、音乐和 3D 可调用 `calls.cancel(task)`。3D 仅在排队且 `can_cancel` 为 true 时取消。若返回 `media_task_not_cancellable`，查询原任务确认结果。图片不支持取消 |
| 已完成 | 使用 `task.assets` 内的持久资产 ID。3D 可调用 `await calls.downloadMesh(task)` 获取已核对大小与 SHA-256 的二进制数据 |
| 已失败、已取消或已过期 | 停止轮询，展示结果。若用户明确创建新任务，重新估价并使用新业务单号 |

### 直接调用 HTTP 时的查询路径

| 用途 | 图片 | 视频 | 音乐 | 三维 |
| --- | --- | --- | --- | --- |
| 模型目录 GET | `/v1/images/models` | `/v1/videos/models` | `/v1/music/models` | `/v1/models3d/models` |
| 任务查询 GET | `/v1/images/tasks/{id}` | `/v1/videos/{id}` | `/v1/music/tasks/{id}` | `/v1/models3d/tasks/{id}` |
| 原键恢复 GET | `/v1/images/by-idempotency-key/{key}` | `/v1/videos/by-idempotency-key/{key}` | `/v1/music/by-idempotency-key/{key}` | `/v1/models3d/by-idempotency-key/{key}` |
| 取消 DELETE | 不支持 | `/v1/videos/{id}` | `/v1/music/tasks/{id}` | `/v1/models3d/tasks/{id}` |

目录和普通估价可使用有效的 API Key 或 App Session，严格估价需要用户绑定的 App Session。具体权限以服务端为准。3D 任务的创建、查单、恢复、取消都要求绑定当前用户的 App Session，创建时须带 `Idempotency-Key`。使用应用内图片资产做变换也需要 App Session。下载时通过 `GET /v1/media/assets/{id}` 取得新的临时地址。

## 可嵌入的 3D 示例

在已登录的浏览器应用内传入容器和 `app`。组件使用 `gpu_only` 严格报价，显示费用上限和有效期。过期后可复用已上传的图片重新估价。它还可以恢复任务、手动或自动旋转预览、下载 GLB，以及在本机导出当前视角的 2048 × 2048 透明 PNG。截图使用已校验的网格，不会新建任务或重复计费。挂载时使用稳定的存储键，离开页面或切换账号时调用返回的清理函数。预览需要 WebGL 2，无法预览时仍可下载已校验的模型。

```ts
import { mountModel3D } from '@ducking-mind/proxy-app-sdk/examples/model3d'
import type { createAppClient } from '@ducking-mind/proxy-app-sdk'

export function attachViewer(container: HTMLElement, app: ReturnType<typeof createAppClient>) {
  return mountModel3D(container, app, 'model3d.current')
}
```

[组件源码](examples/model3d/studio.js)与[查看器](examples/model3d/viewer.js)随包分发。完成回执的 `metadata.closed_surface` 和 `metadata.mesh_components` 分别表示封闭性检查结果和连通分量数。下载时 SDK 会重新获取短期 URL，复核文件大小、SHA-256 和 GLB 头。请保存资产 ID，避免持久化临时链接。

离线三维工作室仅随完整 Wring 源码提供，SDK 安装包不含 Python 工具和权重。它可用本机 GPU 生成带贴图的 GLB、轻量模型、Blender 渲染图和转台视频。运行 `python3 -B app/proxy-app-sdk/examples/model3d/render.py --help` 查看参数。该工具需要另行预置 Wring、GPU 依赖和相应权重，运行时不调用第三方生成平台。在线 `model3d@1` 继续返回无贴图的静态 GLB。

## 其他能力选哪个接口

文本使用 Responses、Chat Completions 或 Messages。音色设计使用 `POST /v1/voice-design/generations`。`audio@1` 的标准估价只接受 `music`。目前没有 `text@1` 标准估价。
