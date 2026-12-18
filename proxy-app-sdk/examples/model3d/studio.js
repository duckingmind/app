// Import from the built SDK here. In a published app use '@ducking-mind/proxy-app-sdk'.
import { createStandardModels, uploadApplicationMediaAsset } from '../../dist/index.js'
import { createMeshViewer } from './viewer.js'

const standard = 'model3d@1'
const terminal = new Set(['completed', 'cancelled', 'failed', 'expired'])
const messages = {
  queued: '等待合格 GPU', pending: '任务已创建', processing: '正在生成三维网格',
  in_progress: '正在生成三维网格', running: '正在生成三维网格',
  cancel_pending: '正在确认取消', unknown: '正在核对执行结果，请勿重复提交', cancelled: '任务已取消', failed: '任务失败',
  expired: '任务已过期', completed: '正在校验 GLB',
}

/** Mount inside a signed-in Wring app. The caller owns the App Session.
 * Only the submission key and task ID are persisted, both scoped to this user.
 * A failed POST is recovered by key and is never retried automatically.
 */
export function mountModel3D(root, app, slot = 'model3d.current') {
  const host = document.createElement('section')
  root.append(host)
  const ui = host.attachShadow({ mode: 'open' })
  ui.innerHTML = `
  <style>
    :host{display:block;color:#173c32;font:15px/1.55 system-ui,sans-serif}
    *{box-sizing:border-box} [hidden]{display:none!important}
    article{display:grid;grid-template-columns:minmax(0,1fr) minmax(260px,330px);background:white;border:1px solid #d8e2dd;border-radius:18px;overflow:hidden}
    .stage{display:grid;min-height:420px;background:radial-gradient(ellipse,#fbfcfa,#e0eae5);position:relative;align-items:center}
    canvas{width:100%;height:100%;position:absolute;inset:0;cursor:grab;touch-action:none}
    #photo{max-height:340px;width:88%;margin:auto;object-fit:contain}
    h2,p{margin:0}small,#empty{color:#60796e}#empty{justify-self:center}
    aside{display:flex;flex-direction:column;gap:15px;padding:24px;overflow-wrap:anywhere}
    label,button,a{display:block;text-align:center;padding:10px 14px;font:inherit;background:#e8f0ec;color:inherit;border:none;text-decoration:none;border-radius:9px;cursor:pointer}
    button:disabled{opacity:.55;cursor:progress}#submit,#download{background:#14593f;color:white;font-weight:600}
    #status{min-height:48px;font-variant-numeric:tabular-nums} #status[role=alert]{color:#99361c}
    .tools{position:absolute;bottom:12px;left:50%;transform:translateX(-50%);display:flex;gap:3px;background:#fffffff2;padding:4px;border:1px solid #d8e2dd;border-radius:12px;box-shadow:0 4px 15px #173c3210}
    .tools button{font-size:14px;padding:7px 10px;white-space:nowrap;background:transparent}
    .tools button:hover,.tools button[aria-pressed=true]{background:#e8f0ec}
    .stage canvas{height:calc(100% - 56px)}
    @media(max-width:680px){article{grid-template-columns:1fr}.stage{min-height:320px}aside{padding:18px;gap:12px}#photo{max-height:285px}}
  </style>
  <article><div class="stage">
    <canvas hidden tabindex="0" aria-label="拖动旋转，滚轮缩放，双击复位"></canvas>
    <div id="empty">在这里预览参考图与三维网格</div><img id="photo" hidden alt="选中的参考图">
    <div id="tools" class="tools" hidden>
      <button id="spin" aria-pressed="false">自动旋转</button>
      <button hidden id="reset">复位视角</button>
    </div>
  </div>
  <aside>
    <h2>单图生成 3D</h2>
    <small>选择单个物体的 PNG、JPEG 或 WebP 图片，最大 20 MiB。透明或纯色背景效果更好。</small>
    <label id="picker">选择图片<input hidden type="file" accept="image/png,image/jpeg,image/webp"></label>
    <small>估价前会将图片保存到当前应用。确认后，获授权的个人、合作方或平台 GPU 只会收到去除元数据的图片副本。仅排队时可取消。输出为无贴图的静态 GLB，背面由模型推断。</small>
    <p id="status" role="status" aria-live="polite"></p>
    <button hidden id="prepare">上传并估价</button><button hidden id="submit"></button>
    <button hidden id="refresh">查询原任务</button><button hidden id="cancel">取消任务</button>
    <a hidden id="download" download="mesh.glb">下载 GLB</a>
    <button hidden id="snapshot" title="浏览器本地导出当前视角的透明方图">导出透明 PNG · 2K</button>
    <button hidden id="again">生成另一个模型</button>
  </aside></article>`
  const el = id => ui.getElementById(id)
  const file = ui.querySelector('input')
  const canvas = ui.querySelector('canvas')
  const calls = createStandardModels(app.api, { execution: 'gpu_only' })
  const controller = new AbortController()
  const { signal } = controller
  let photoURL, meshURL, chosen, prepared, record, task, viewer, timer, busy = false, missing = false
  let rotating = false
  let quoteTimer
  function discardQuote() {
    clearTimeout(quoteTimer)
    prepared = undefined
  }
  function quoteExpired() {
    discardQuote()
    el('prepare').textContent = '重新估价'
    status('报价已失效，请重新估价并确认。已上传的图片可继续使用。', true)
    controls()
  }
  function spin(active) {
    rotating = active
    viewer?.setAutoRotate(active)
    el('spin').setAttribute('aria-pressed', String(active))
    el('spin').textContent = active ? '暂停旋转' : '自动旋转'
  }
  function status(text, error = false) {
    el('status').setAttribute('role', error ? 'alert' : 'status')
    el('status').textContent = text
  }
  function controls() {
    const done = terminal.has(task?.status)
    el('picker').hidden = !!record || busy
    el('prepare').hidden = !chosen || !!prepared || !!record
    el('submit').hidden = !prepared || !!record
    el('refresh').hidden = !record || (done && (task.status !== 'completed' || !!meshURL))
    el('cancel').hidden = !task?.can_cancel || done || missing
    el('again').hidden = !done && !missing
    el('again').textContent = missing ? '再次核对并清除本地记录' : '生成另一个模型'
    el('download').hidden = !meshURL
    for (const b of ui.querySelectorAll('button:not(#reset)')) b.disabled = busy
  }
  async function work(action) {
    if (busy || signal.aborted) return
    busy = true
    clearTimeout(timer)
    controls()
    try { await action() } catch (error) {
      if (signal.aborted) return
      if (error?.code === 'APP_STORAGE_CONFLICT') {
        status('此记录已在其他页面修改。请重新打开当前应用，核对最新任务。', true)
        return
      }
      const hint = typeof error?.code === 'string' && /^[\w.-]+$/.test(error.code) ? '（' + error.code + '）' : ''
      status((record ? '未能确认结果，请查询原任务。' : '操作未完成，请检查图片、登录状态和 GPU 供给。') + hint, true)
    } finally { busy = false; controls() }
  }
  // A second tab can finish this order and start another in the same slot.
  // Never replace or delete a different order with a late receipt.
  async function currentEntry() {
    const entry = await app.storage.getEntry(slot)
    if (!entry?.value || entry.value.key !== record.key || !Number.isSafeInteger(entry.revision) || entry.revision < 1) {
      throw Object.assign(new Error('Order changed'), { code: 'APP_STORAGE_CONFLICT' })
    }
    return entry
  }
  async function receive(next) {
    if (signal.aborted) return
    missing = false
    task = next
    if (record.task_id !== task.task_id) {
      const entry = await currentEntry()
      if (signal.aborted) return
      if (entry.value.task_id && entry.value.task_id !== task.task_id) {
        throw Object.assign(new Error('Order changed'), { code: 'APP_STORAGE_CONFLICT' })
      }
      const updated = { ...record, task_id: task.task_id }
      if (entry.value.task_id !== task.task_id) {
        await app.storage.set(slot, updated, { expectedRevision: entry.revision })
      }
      record = updated
    }
    status(messages[task.status] || '等待任务进一步确认')
    if (task.status === 'completed') {
      const bytes = await calls.downloadMesh(task, signal)
      if (signal.aborted) return
      meshURL = URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' }))
      el('download').href = meshURL
      try {
        viewer ||= createMeshViewer(canvas)
        canvas.hidden = false
        const stats = viewer.setMesh(bytes)
        el('empty').hidden = el('photo').hidden = true
        el('tools').hidden = el('reset').hidden = el('snapshot').hidden = false
        status('生成完成 · ' + stats.vertices.toLocaleString() + ' 顶点 · ' + stats.triangles.toLocaleString() + ' 面')
      } catch {
        canvas.hidden = true
        status('模型已校验，可下载。当前设备无法启动 WebGL 预览。')
      }
    } else if (!terminal.has(task.status)) {
      timer = setTimeout(() => work(refresh), 3500)
    }
  }
  async function refresh() {
    let next
    try {
      next = record.task_id
        ? await calls.read({ standard_model: standard, task_id: record.task_id }, signal)
        : await calls.recover(standard, record.key, signal)
    } catch (error) {
      if (signal.aborted || error?.status !== 404 ||
          !['model3d_task_not_found', 'media_resource_not_found'].includes(error.code)) throw error
      missing = true
      status('当前账号下查不到原任务。可稍后重查。清除本地记录不会取消已提交的任务。', true)
      return
    }
    await receive(next)
  }
  function releaseURLs() {
    spin(false)
    el('tools').hidden = el('reset').hidden = el('snapshot').hidden = true
    if (photoURL) URL.revokeObjectURL(photoURL)
    if (meshURL) URL.revokeObjectURL(meshURL)
    meshURL = photoURL = undefined
    el('photo').removeAttribute('src')
    el('download').removeAttribute('href')
  }
  file.onchange = () => work(async () => {
    const image = file.files?.[0]
    file.value = ''
    if (!image) return
    discardQuote()
    chosen = undefined
    el('prepare').textContent = '上传并估价'
    releaseURLs()
    el('photo').hidden = true
    el('empty').hidden = false
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type) || !image.size || image.size > 20 * 1024 ** 2) {
      status('请选择 20 MiB 以内的 PNG、JPEG 或 WebP 图片。', true)
      return
    }
    const info = await createImageBitmap(image)
    const pixels = info.width * info.height
    info.close()
    if (pixels > 16777216) { status('图片超过 16,777,216 像素，请先缩小。', true); return }
    if (signal.aborted) return
    chosen = { file: image, idempotencyKey: crypto.randomUUID(), signal }
    el('photo').src = photoURL = URL.createObjectURL(image)
    el('empty').hidden = true
    el('photo').hidden = false
    status('图片已选好，等待上传。')
  })
  el('prepare').onclick = () => work(async () => {
    if (!chosen || record) return
    status(chosen.assetId ? '正在重新估价' : '正在上传参考图并查询估价')
    if (!chosen.assetId) {
      const asset = await uploadApplicationMediaAsset(app.api, chosen)
      if (signal.aborted) return
      chosen.assetId = asset.id
      el('prepare').textContent = '重新估价'
    }
    prepared = await calls.prepare({
      standard_model: standard, references: [{ role: 'reference_image', asset_id: chosen.assetId }],
    }, signal)
    if (signal.aborted) return
    const { amount, currency, binding } = prepared.quote
    const expires = new Date(binding.expires_at)
    quoteTimer = setTimeout(quoteExpired, Math.max(0, expires.getTime() - Date.now()))
    status('本次费用上限为 ' + amount + ' ' + currency + '，报价有效至 ' + expires.toLocaleTimeString() + '。按实际用量结算。')
    el('submit').textContent = '确认费用并生成'
  })
  el('submit').onclick = () => work(async () => {
    if (!prepared || record) return
    // Background tabs can wake after the timer should have fired.
    if (Date.now() >= Date.parse(prepared.quote.binding.expires_at)) return quoteExpired()
    const state = { key: crypto.randomUUID() }
    const order = prepared
    try {
      const saved = await app.storage.set(slot, state, { expectedRevision: 0 })
      if (!saved?.success || !saved.revision) throw new Error('Cannot save order')
    } catch (error) {
      if (signal.aborted || error?.code !== 'APP_STORAGE_CONFLICT') throw error
      // Another tab already owns this slot. Recover its order, never submit ours.
      record = await app.storage.get(slot)
      if (!record || signal.aborted) throw error
      discardQuote()
      releaseURLs()
      el('photo').hidden = true
      el('empty').hidden = false
      return refresh()
    }
    discardQuote()
    record = state
    if (signal.aborted) return
    status('已保存提交标识，正在创建任务')
    let created
    try {
      created = await order.submit(record.key, signal)
    } catch (error) {
      // Only a definitive pre-admission rejection releases this slot. A
      // timeout or lost reply always keeps its original key for recovery.
      if (signal.aborted || error?.code !== 'requote_required') throw error
      const entry = await currentEntry()
      if (signal.aborted || entry.value.task_id) throw error
      const removed = await app.storage.delete(slot, { expectedRevision: entry.revision })
      if (!removed?.success) throw new Error('Cannot clear expired order')
      if (signal.aborted) return
      record = undefined
      return quoteExpired()
    }
    await receive(created)
  })
  el('refresh').onclick = () => work(refresh)
  el('cancel').onclick = () => work(async () => {
    try { await receive(await calls.cancel(task, signal)) } catch (error) {
      if (signal.aborted) return
      // A GPU may have accepted the lease since the last poll.
      if (error?.code !== 'media_task_not_cancellable') throw error
      await refresh()
    }
  })
  canvas.addEventListener('pointerdown', () => spin(false), { signal })
  el('reset').onclick = () => { spin(false); viewer?.reset() }
  el('spin').onclick = () => spin(!rotating)
  el('snapshot').onclick = async () => {
    const current = meshURL
    if (!current || !viewer || signal.aborted) return
    el('snapshot').disabled = true
    try {
      const image = await viewer.snapshot()
      if (signal.aborted || current !== meshURL) return
      const link = document.createElement('a')
      link.href = URL.createObjectURL(image)
      link.download = 'mesh-2048.png'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    } catch {
      if (!signal.aborted && current === meshURL) status('当前设备无法导出 2K 图片，仍可下载 GLB。', true)
    } finally {
      if (!signal.aborted) el('snapshot').disabled = busy
    }
  }
  el('again').onclick = () => work(async () => {
    // Recheck immediately before abandoning a key. Never discard it on a network failure.
    if (missing) {
      await refresh()
      if (!missing || signal.aborted) return
    }
    const entry = await currentEntry()
    if (signal.aborted) return
    await app.storage.delete(slot, { expectedRevision: entry.revision })
    missing = false
    task = record = prepared = chosen = undefined
    releaseURLs()
    el('reset').hidden = canvas.hidden = el('photo').hidden = true
    el('empty').hidden = false
    status('请选择下一张图片。')
  })
  work(async () => {
    record = await app.storage.get(slot)
    if (record) await refresh()
    else status('等待选择参考图')
  })
  return () => {
    controller.abort()
    discardQuote()
    clearTimeout(timer)
    viewer?.destroy()
    releaseURLs()
    host.remove()
  }
}
