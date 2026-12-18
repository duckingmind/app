// Offline viewer for Wring's two GLB layouts. Never resolve URLs or extensions.
function readMesh(bytes) {
  const bad = () => { throw new Error('Expected a Wring GLB 2.0 mesh with embedded data') }
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 32 || bytes.byteLength > 64 * 1024 * 1024) bad()
  const view = new DataView(bytes)
  const u32 = i => view.getUint32(i, true)
  const header = u32(12), offset = 28 + header
  if (u32(0) !== 0x46546c67 || u32(4) !== 2 || u32(8) !== bytes.byteLength ||
      u32(16) !== 0x4e4f534a || header > 16384 || header % 4 || offset >= bytes.byteLength ||
      u32(offset - 4) !== 0x004e4942 || u32(offset - 8) !== bytes.byteLength - offset) bad()
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes, 20, header)),
    (key, value) => ['uri', 'extensions', 'extensionsRequired', 'extensionsUsed', 'sparse'].includes(key) ? bad() : value)
  const n = doc.accessors?.[0]?.count, m = doc.accessors?.[2]?.count
  const textured = doc.accessors?.length === 4
  const prim = doc.meshes?.[0]?.primitives?.[0], views = doc.bufferViews
  if (doc.asset?.version !== '2.0' || doc.asset?.generator !== 'Wring' || doc.meshes?.length !== 1 ||
      doc.meshes[0].primitives?.length !== 1 || prim.mode !== 4 || prim.indices !== 2 ||
      prim.attributes?.POSITION !== 0 || prim.attributes?.NORMAL !== 1 ||
      !Number.isInteger(n) || n < 3 || n > (textured ? 1000000 : 800000) ||
      !Number.isInteger(m) || m < 3 || m > 3000000 || m % 3 ||
      !Array.isArray(doc.accessors) || doc.accessors.length !== (textured ? 4 : 3) ||
      doc.accessors.some((a, i) => a.bufferView !== i || (a.byteOffset ?? 0) !== 0 ||
        a.count !== (i === 2 ? m : n) || a.componentType !== (i === 2 ? 5125 : 5126) ||
        a.type !== ['VEC3', 'VEC3', 'SCALAR', 'VEC2'][i]) ||
      doc.buffers?.length !== 1 || !Array.isArray(views) || views.length !== (textured ? 5 : 3)) bad()
  const lengths = [n * 12, n * 12, m * 4]
  if (textured) lengths.push(n * 8, views[4].byteLength)
  let cursor = 0
  for (const [i, v] of views.entries()) {
    if (v.buffer !== 0 || v.byteOffset !== cursor || v.byteStride !== undefined ||
        !Number.isInteger(v.byteLength) || v.byteLength < 1 || v.byteLength !== lengths[i]) bad()
    cursor += v.byteLength
  }
  if (cursor !== doc.buffers[0].byteLength || Math.ceil(cursor / 4) * 4 !== bytes.byteLength - offset) bad()
  const position = new Float32Array(bytes, offset, n * 3)
  const normal = new Float32Array(bytes, offset + n * 12, n * 3)
  const index = new Uint32Array(bytes, offset + n * 24, m)
  if (index.some(i => i >= n) || position.some(v => !Number.isFinite(v) || Math.abs(v) > 0.501) ||
      normal.some(v => !Number.isFinite(v) || Math.abs(v) > 1.001)) bad()
  if (!textured) {
    if (doc.images || doc.textures || doc.materials || prim.attributes.TEXCOORD_0 !== undefined) bad()
    return { position, normal, index }
  }
  const pbr = doc.materials?.[0]?.pbrMetallicRoughness
  const roughness = pbr?.roughnessFactor, metallic = pbr?.metallicFactor
  if (prim.attributes.TEXCOORD_0 !== 3 || prim.material !== 0 || doc.images?.length !== 1 ||
      doc.images[0].bufferView !== 4 || doc.images[0].mimeType !== 'image/png' ||
      doc.textures?.length !== 1 || doc.textures[0].source !== 0 || doc.materials?.length !== 1 ||
      pbr?.baseColorTexture?.index !== 0 || ![roughness, metallic].every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
      lengths[4] < 45 || lengths[4] > 50 * 1024 * 1024) bad()
  const uv = new Float32Array(bytes, offset + views[3].byteOffset, n * 2)
  if (uv.some(v => !Number.isFinite(v) || v < 0 || v > 1)) bad()
  const start = offset + views[4].byteOffset, end = start + lengths[4]
  const be = i => view.getUint32(i)
  const resolution = be(start + 16)
  if (be(start) !== 0x89504e47 || be(start + 4) !== 0x0d0a1a0a ||
      be(start + 8) !== 13 || be(start + 12) !== 0x49484452 ||
      ![512, 1024, 2048, 4096].includes(resolution) || be(start + 20) !== resolution ||
      be(start + 24) !== 0x08020000 || view.getUint8(start + 28) !== 0 ||
      be(end - 12) !== 0 || be(end - 8) !== 0x49454e44 || be(end - 4) !== 0xae426082) bad()
  // Only plain RGB data chunks are emitted. Reject animation and auxiliary payloads.
  let chunk = start + 33
  while (chunk < end - 12) {
    if (chunk + 12 > end - 12 || be(chunk + 4) !== 0x49444154) bad()
    chunk += 12 + be(chunk)
  }
  if (chunk !== end - 12 || chunk === start + 33) bad()
  return { position, normal, index, uv, png: new Uint8Array(bytes, start, lengths[4]), resolution, roughness, metallic }
}

// Keep downloads subject to the same layout checks when WebGL is unavailable.
export function inspectMeshGeometry(bytes) {
  const { png, position, index } = readMesh(bytes)
  if (png) throw new Error('Expected a geometry-only Wring mesh')
  return { vertices: position.length / 3, triangles: index.length / 3 }
}

// Verify a textured receipt even when the device cannot create a WebGL context.
// This view points into the original GLB. It excludes alignment padding.
export function inspectMeshTexture(bytes) {
  const { png, resolution, position, index } = readMesh(bytes)
  if (!png) throw new Error('Expected an embedded Wring texture')
  return { png, textureSize: resolution, vertices: position.length / 3, triangles: index.length / 3 }
}

export function createMeshViewer(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true })
  if (!gl) throw new Error('WebGL 2 is required')
  const program = gl.createProgram()
  function addShader(type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  addShader(gl.VERTEX_SHADER, `#version 300 es
    layout(location=0) in vec3 position;
    layout(location=1) in vec3 normal;
    layout(location=2) in vec2 uv;
    out vec2 texcoord;
    uniform vec2 angle;
    uniform vec2 scale;
    out vec3 N;
    out vec3 P;
    void main() {
      vec2 s = sin(angle), c = cos(angle);
      mat3 y = mat3(c.x,0.,-s.x, 0.,1.,0., s.x,0.,c.x);
      mat3 x = mat3(1.,0.,0., 0.,c.y,s.y, 0.,-s.y,c.y);
      texcoord = uv;
      N = x*y*normal;
      P = x*y*position;
      float w = 1. - P.z * 0.26;
      gl_Position = vec4(P.xy * scale, -P.z * 0.8, w);
    }`)
  addShader(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    in vec3 N;
    in vec3 P;
    in vec2 texcoord;
    uniform sampler2D baseColor;
    uniform bool useTexture;
    uniform vec2 material;
    out vec4 color;
    void main(){
      vec3 n = normalize(N);
      vec3 light = normalize(vec3(-.65,.94,.62));
      vec3 eye = normalize(vec3(0.,0.,3.85)-P);
      if (useTexture) {
        // The sRGB texture is decoded to linear color by WebGL.
        vec3 base = texture(baseColor, texcoord).rgb;
        float roughness = material.x, metallic = material.y;
        float diffuse = .52 + .54 * max(0., dot(n, light)) + .16 * max(0., n.x);
        float rim = .055 * pow(1. - max(0., dot(eye, n)), 3.);
        float shine = pow(max(0., dot(n, normalize(eye+light))), mix(110., 6., roughness));
        vec3 lit = base * diffuse * (1. - .45 * metallic)
          + mix(vec3(.12), base, metallic) * shine * (1. - .65 * roughness) + vec3(rim);
        color = vec4(pow(lit, vec3(1. / 2.2)), 1.);
        return;
      }
      vec3 key = vec3(.78,.85,.92)*(.15+.67*max(0.,dot(n,light)));
      float fill = .18 * max(0.,dot(n,normalize(vec3(.9,.1,.65))));
      float edge = .22*pow(1.-max(0.,dot(eye,n)),3.);
      float spec = .16*pow(max(0.,dot(n,normalize(eye+light))),34.);
      color=vec4(pow(key + vec3(.6,.75,.9)*fill + vec3(spec+edge),vec3(.68)),1.);
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
  gl.useProgram(program)
  const angles = gl.getUniformLocation(program, 'angle'), scale = gl.getUniformLocation(program, 'scale')
  const buffers = Array.from({ length: 4 }, () => gl.createBuffer())
  const textureMode = gl.getUniformLocation(program, 'useTexture')
  const factors = gl.getUniformLocation(program, 'material')
  let texture, textured = false, color = true, revision = 0, disposed = false
  function upload(image) {
    const next = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, next)
    if (image) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255,255,255,255]))
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.generateMipmap(gl.TEXTURE_2D)
    if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) {
      gl.deleteTexture(next)
      gl.bindTexture(gl.TEXTURE_2D, texture || null)
      throw new Error('Could not upload mesh texture')
    }
    if (texture) gl.deleteTexture(texture)
    texture = next
  }
  gl.enable(gl.DEPTH_TEST)
  gl.enable(gl.CULL_FACE)
  const events = new AbortController()
  let yaw = 0, pitch = 0, zoom = 1, size = 0, orbitRadius = 1, orbitHeight = 1
  const pointers = new Map()
  let frame, lastTick
  function setAutoRotate(active) {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    if (!active || disposed) return
    lastTick = performance.now()
    function tick(now) {
      if (disposed || frame === undefined) return
      rotate(Math.max(0, Math.min(60, now - lastTick)) * .00045, 0)
      lastTick = now
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }
  function draw() {
    const ratio = Math.min(devicePixelRatio || 1, 2)
    render(Math.max(1, Math.round(canvas.clientWidth * ratio)), Math.max(1, Math.round(canvas.clientHeight * ratio)))
  }
  function render(width, height) {
    if (disposed) return
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    if (!size) return
    // Fit the entire orbit at the home elevation. Keep scale constant
    // while rotating, and use the extra horizontal space of a wide canvas.
    const k = .84 * zoom * Math.min(width / orbitRadius, height / orbitHeight)
    gl.uniform1i(textureMode, textured && color ? 1 : 0)
    gl.uniform2f(angles, yaw, pitch)
    gl.uniform2f(scale, k / width, k / height)
    gl.drawElements(gl.TRIANGLES, size, gl.UNSIGNED_INT, 0)
  }
  const observer = new ResizeObserver(draw)
  observer.observe(canvas)
  const on = (type, fn) => canvas.addEventListener(type, fn, { signal: events.signal, passive: false })
  function reset() { yaw = -.18; pitch = .22; zoom = 1; draw() }
  function rotate(dx, dy) { yaw += dx; pitch = Math.max(-1.56, Math.min(1.56, pitch + dy)); draw() }
  function magnify(factor) { zoom = Math.max(.3, Math.min(4, zoom * factor)); draw() }
  const distance = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
  on('pointerdown', e => {
    if (pointers.size >= 2) return
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, e)
  })
  on('pointermove', e => {
    const previous = pointers.get(e.pointerId)
    if (!previous) return
    pointers.set(e.pointerId, e)
    if (pointers.size === 1) {
      rotate((e.clientX - previous.clientX) * .009, (e.clientY - previous.clientY) * .009)
    } else {
      const other = [...pointers.values()].find(p => p.pointerId !== e.pointerId)
      const before = distance(previous, other), after = distance(e, other)
      if (before > 2 && after > 2) magnify(after / before)
    }
  })
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    on(event, e => pointers.delete(e.pointerId))
  }
  on('wheel', e => { e.preventDefault(); magnify(Math.exp(-e.deltaY * .001)) })
  on('dblclick', reset)
  on('keydown', e => {
    const step = { ArrowLeft: [-.15, 0], ArrowRight: [.15, 0], ArrowUp: [0, -.15], ArrowDown: [0, .15] }[e.key]
    if (step) { e.preventDefault(); rotate(...step) }
    if (e.key === '+' || e.key === '=') magnify(1.2)
    if (e.key === '-') magnify(1 / 1.2)
    if (e.key === 'Home') reset()
  })
  function install({ position, normal, index, uv, roughness, metallic }, image) {
    if (disposed) throw new Error('Viewer closed')
    upload(image)
    textured = !!image
    color = true
    gl.uniform2f(factors, roughness ?? .5, metallic ?? 0)
    for (const [i, array] of [position, normal, uv].entries()) {
      if (!array) {
        gl.disableVertexAttribArray(i)
        continue
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[i])
      gl.bufferData(gl.ARRAY_BUFFER, array, gl.STATIC_DRAW)
      gl.enableVertexAttribArray(i)
      gl.vertexAttribPointer(i, i === 2 ? 2 : 3, gl.FLOAT, false, 0, 0)
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[3])
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW)
    size = index.length
    orbitRadius = orbitHeight = .01
    for (let i = 0; i < position.length; i += 3) {
      const radius = Math.hypot(position[i], position[i + 2])
      const y = Math.abs(position[i + 1])
      const depth = .26 * (radius * Math.cos(.22) + y * Math.sin(.22))
      orbitRadius = Math.max(orbitRadius, radius / Math.sqrt(1 - depth * depth))
      orbitHeight = Math.max(orbitHeight, (y * Math.cos(.22) + radius * Math.sin(.22)) / (1 - depth))
    }
    reset()
    return { vertices: position.length / 3, triangles: size / 3 }
  }
  return {
    // Retain the synchronous contract for model3d@1, which has no textures.
    setMesh(bytes) {
      revision++
      const mesh = readMesh(bytes)
      if (mesh.png) throw new Error('Use loadMesh to decode the embedded texture')
      return install(mesh)
    },
    async loadMesh(bytes, signal) {
      const seq = ++revision
      const mesh = readMesh(bytes)
      let bitmap
      try {
        if (mesh.png) {
          if (mesh.resolution > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('Texture too large')
          bitmap = await createImageBitmap(new Blob([mesh.png], { type: 'image/png' }),
            { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
          if (bitmap.width !== mesh.resolution || bitmap.height !== mesh.resolution) throw new Error('Invalid PNG')
        }
        if (disposed || signal?.aborted || seq !== revision) throw new DOMException('Superseded', 'AbortError')
        return { ...install(mesh, bitmap), textureSize: mesh.resolution || 0 }
      } finally {
        bitmap?.close()
      }
    },
    setMode(mode) {
      if (!['color', 'clay'].includes(mode)) throw new Error('Invalid display mode')
      color = mode === 'color'
      draw()
    },
    async snapshot(side = 2048) {
      if (!size || disposed || gl.isContextLost() || ![512, 1024, 2048, 4096].includes(side)) {
        throw new Error('Cannot export this view')
      }
      // Capture the current camera on a transparent square, then restore
      // the interactive viewport before the browser paints the next frame.
      try {
        render(side, side)
        if (gl.drawingBufferWidth !== side || gl.drawingBufferHeight !== side) throw new Error('Canvas too large')
        return new Promise((resolve, reject) => canvas.toBlob(
          blob => blob ? resolve(blob) : reject(new Error('PNG failed')), 'image/png'))
      } finally {
        draw()
      }
    },
    reset, rotate, magnify, setAutoRotate,
    destroy() {
      setAutoRotate(false)
      disposed = true
      revision++
      events.abort()
      pointers.clear()
      observer.disconnect()
      if (texture) gl.deleteTexture(texture)
      for (const buffer of buffers) gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
    },
  }
}
