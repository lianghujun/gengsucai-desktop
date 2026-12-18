<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api } from '../ipc'

interface ParsedLut {
  size: number
  domainMin: [number, number, number]
  domainMax: [number, number, number]
  data: Uint8Array
}

const props = defineProps<{
  video?: HTMLVideoElement | null
  image?: HTMLImageElement | null
  projectId: number
  lut: string
  fill?: boolean
}>()

const emit = defineEmits<{ (e: 'failed', message: string): void }>()

const lutCache = new Map<string, ParsedLut>()
const canvas = ref<HTMLCanvasElement | null>(null)

let gl: WebGL2RenderingContext | null = null
let program: WebGLProgram | null = null
let videoTex: WebGLTexture | null = null
let lutTex: WebGLTexture | null = null
let locVideo: WebGLUniformLocation | null = null
let locLut: WebGLUniformLocation | null = null
let locUse: WebGLUniformLocation | null = null
let locMin: WebGLUniformLocation | null = null
let locMax: WebGLUniformLocation | null = null
let lutSize = 0
let lutReady = false
let domainMin: [number, number, number] = [0, 0, 0]
let domainMax: [number, number, number] = [1, 1, 1]
let disposed = false
let failed = false
let generation = 0
let frameHandle = 0
let rafHandle = 0
let boundVideo: HTMLVideoElement | null = null
let boundImage: HTMLImageElement | null = null
let resizeObserver: ResizeObserver | null = null

function fail(message: string): void {
  if (disposed || failed) return
  failed = true
  emit('failed', message)
}

const VERTEX = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D uVideo;
uniform sampler3D uLut;
uniform bool uUseLut;
uniform vec3 uDomainMin;
uniform vec3 uDomainMax;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec3 color = texture(uVideo, vUv).rgb;
  if (uUseLut) {
    vec3 n = clamp((color - uDomainMin) / max(uDomainMax - uDomainMin, vec3(0.00001)), 0.0, 1.0);
    float size = float(textureSize(uLut, 0).x);
    vec3 coord = (n * (size - 1.0) + 0.5) / size;
    color = texture(uLut, coord).rgb;
  }
  outColor = vec4(color, 1.0);
}
`

function compile(type: number, source: string): WebGLShader | null {
  if (!gl) return null
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || '着色器编译失败'
    gl.deleteShader(shader)
    fail(log)
    return null
  }
  return shader
}

function initGl(): boolean {
  if (failed) return false
  const element = canvas.value
  if (!element) return false
  gl = element.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, desynchronized: true })
  if (!gl) {
    fail('当前环境不支持 WebGL2')
    return false
  }
  const vertex = compile(gl.VERTEX_SHADER, VERTEX)
  const fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT)
  if (!vertex || !fragment) return false
  program = gl.createProgram()
  if (!program) return false
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    fail(gl.getProgramInfoLog(program) || '着色器链接失败')
    return false
  }
  locVideo = gl.getUniformLocation(program, 'uVideo')
  locLut = gl.getUniformLocation(program, 'uLut')
  locUse = gl.getUniformLocation(program, 'uUseLut')
  locMin = gl.getUniformLocation(program, 'uDomainMin')
  locMax = gl.getUniformLocation(program, 'uDomainMax')
  videoTex = gl.createTexture()
  lutTex = gl.createTexture()
  if (!videoTex || !lutTex) return false
  gl.bindTexture(gl.TEXTURE_2D, videoTex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.bindTexture(gl.TEXTURE_3D, lutTex)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)
  element.addEventListener('webglcontextlost', onContextLost)
  return true
}

function onContextLost(event: Event): void {
  event.preventDefault()
  fail('GPU 上下文丢失，已切回普通预览')
}

function parseCube(text: string): ParsedLut {
  let size = 0
  const min: [number, number, number] = [0, 0, 0]
  const max: [number, number, number] = [1, 1, 1]
  const values: number[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('TITLE')) continue
    if (line.startsWith('LUT_1D_SIZE')) throw new Error('暂不支持 1D LUT，请使用 3D .cube')
    if (line.startsWith('LUT_3D_SIZE')) {
      size = Number(line.split(/\s+/)[1])
      continue
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const parts = line.split(/\s+/).slice(1).map(Number)
      if (parts.length >= 3 && parts.every(Number.isFinite)) min.splice(0, 3, parts[0], parts[1], parts[2])
      continue
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const parts = line.split(/\s+/).slice(1).map(Number)
      if (parts.length >= 3 && parts.every(Number.isFinite)) max.splice(0, 3, parts[0], parts[1], parts[2])
      continue
    }
    const parts = line.split(/\s+/).map(Number)
    if (parts.every(Number.isFinite)) values.push(...parts)
  }
  if (!Number.isInteger(size) || size < 2 || size > 128) throw new Error('LUT 尺寸无效')
  const count = size * size * size
  if (values.length < count * 3) throw new Error('LUT 数据不完整')
  const data = new Uint8Array(count * 4)
  for (let index = 0; index < count; index += 1) {
    const offset = index * 3
    data[index * 4] = Math.round(Math.max(0, Math.min(1, values[offset])) * 255)
    data[index * 4 + 1] = Math.round(Math.max(0, Math.min(1, values[offset + 1])) * 255)
    data[index * 4 + 2] = Math.round(Math.max(0, Math.min(1, values[offset + 2])) * 255)
    data[index * 4 + 3] = 255
  }
  return { size, domainMin: min, domainMax: max, data }
}

function uploadLut(parsed: ParsedLut): void {
  if (!gl || !lutTex) return
  gl.bindTexture(gl.TEXTURE_3D, lutTex)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, parsed.size, parsed.size, parsed.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, parsed.data)
  lutSize = parsed.size
  domainMin = parsed.domainMin
  domainMax = parsed.domainMax
  lutReady = true
}

async function loadLut(): Promise<void> {
  const current = ++generation
  lutReady = false
  if (!props.lut) return
  const key = `${props.projectId}:${props.lut}`
  try {
    let parsed = lutCache.get(key)
    if (!parsed) {
      const text = await api.aiEditLutText(props.projectId, props.lut)
      parsed = parseCube(String(text || ''))
      lutCache.set(key, parsed)
      while (lutCache.size > 8) {
        const oldest = lutCache.keys().next().value
        if (oldest === undefined || oldest === key) break
        lutCache.delete(oldest)
      }
    }
    if (disposed || current !== generation) return
    uploadLut(parsed)
    draw()
  } catch (error: any) {
    if (current !== generation) return
    fail(String(error?.message || error || 'LUT 读取失败'))
  }
}

function draw(): void {
  if (disposed || failed || !gl || !program || !videoTex || !lutTex) return
  const video = props.video
  const image = props.image
  const useVideo = !!video && video.readyState >= 2 && !!video.videoWidth && !!video.videoHeight
  const useImage = !!image && image.complete && !!image.naturalWidth && !!image.naturalHeight
  const source: TexImageSource | null = useVideo ? video : useImage ? image : null
  const sourceWidth = useVideo ? video!.videoWidth : useImage ? image!.naturalWidth : 0
  const sourceHeight = useVideo ? video!.videoHeight : useImage ? image!.naturalHeight : 0
  if (!source || !sourceWidth || !sourceHeight) return
  const element = canvas.value
  if (!element) return
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1))
  const boxWidth = Math.max(2, Math.round(element.clientWidth * dpr))
  const boxHeight = Math.max(2, Math.round(element.clientHeight * dpr))
  if (element.width !== boxWidth || element.height !== boxHeight) {
    element.width = boxWidth
    element.height = boxHeight
  }
  const fit = props.fill ? Math.max(boxWidth / sourceWidth, boxHeight / sourceHeight) : Math.min(boxWidth / sourceWidth, boxHeight / sourceHeight)
  const drawWidth = Math.max(1, Math.round(sourceWidth * fit))
  const drawHeight = Math.max(1, Math.round(sourceHeight * fit))
  gl.viewport(Math.floor((boxWidth - drawWidth) / 2), Math.floor((boxHeight - drawHeight) / 2), drawWidth, drawHeight)
  gl.clearColor(11 / 255, 12 / 255, 14 / 255, 1)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
  gl.bindTexture(gl.TEXTURE_2D, videoTex)
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  } catch {
    return
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.useProgram(program)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, videoTex)
  gl.uniform1i(locVideo, 0)
  gl.activeTexture(gl.TEXTURE1)
  gl.bindTexture(gl.TEXTURE_3D, lutTex)
  gl.uniform1i(locLut, 1)
  gl.uniform1i(locUse, lutReady && lutSize > 0 ? 1 : 0)
  gl.uniform3f(locMin, domainMin[0], domainMin[1], domainMin[2])
  gl.uniform3f(locMax, domainMax[0], domainMax[1], domainMax[2])
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

function detachSource(): void {
  const video = boundVideo
  if (video) {
    video.removeEventListener('seeked', draw)
    video.removeEventListener('loadeddata', draw)
    video.removeEventListener('loadedmetadata', draw)
    video.removeEventListener('play', draw)
    const anyVideo = video as HTMLVideoElement & { cancelVideoFrameCallback?: (handle: number) => void }
    if (frameHandle && typeof anyVideo.cancelVideoFrameCallback === 'function') anyVideo.cancelVideoFrameCallback(frameHandle)
  }
  boundImage?.removeEventListener('load', draw)
  frameHandle = 0
  if (rafHandle) cancelAnimationFrame(rafHandle)
  rafHandle = 0
  boundVideo = null
  boundImage = null
}

function attachSource(video: HTMLVideoElement | null | undefined, image: HTMLImageElement | null | undefined): void {
  detachSource()
  if (image) {
    boundImage = image
    image.addEventListener('load', draw)
  }
  if (!video) {
    draw()
    return
  }
  boundVideo = video
  video.addEventListener('seeked', draw)
  video.addEventListener('loadeddata', draw)
  video.addEventListener('loadedmetadata', draw)
  video.addEventListener('play', draw)
  const anyVideo = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (callback: () => void) => number
    cancelVideoFrameCallback?: (handle: number) => void
  }
  if (typeof anyVideo.requestVideoFrameCallback === 'function') {
    const step = (): void => {
      if (disposed || boundVideo !== video) return
      draw()
      frameHandle = anyVideo.requestVideoFrameCallback!(step)
    }
    frameHandle = anyVideo.requestVideoFrameCallback(step)
  } else {
    const loop = (): void => {
      if (disposed || boundVideo !== video) return
      draw()
      rafHandle = requestAnimationFrame(loop)
    }
    rafHandle = requestAnimationFrame(loop)
  }
  draw()
}

function release(): void {
  detachSource()
  if (gl) {
    if (videoTex) gl.deleteTexture(videoTex)
    if (lutTex) gl.deleteTexture(lutTex)
    if (program) gl.deleteProgram(program)
    const lose = gl.getExtension('WEBGL_lose_context')
    lose?.loseContext()
  }
  gl = null
  program = null
  videoTex = null
  lutTex = null
}

onMounted(() => {
  if (!initGl()) return
  if (canvas.value) {
    resizeObserver = new ResizeObserver(() => draw())
    resizeObserver.observe(canvas.value)
  }
  attachSource(props.video, props.image)
  void loadLut()
})

watch([() => props.video, () => props.image], ([video, image]) => { attachSource(video, image) })
watch([() => props.lut, () => props.projectId], () => { void loadLut() })
watch(() => props.fill, () => { draw() })

onBeforeUnmount(() => {
  disposed = true
  generation += 1
  resizeObserver?.disconnect()
  resizeObserver = null
  canvas.value?.removeEventListener('webglcontextlost', onContextLost)
  release()
})
</script>

<template>
  <canvas ref="canvas" class="asm-gpu-canvas" aria-hidden="true"></canvas>
</template>
