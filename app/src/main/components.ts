import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { unzipSync } from 'fflate'
import type {
  ComponentsReport, DetectedComponent, DownloadState, DownloadStatus, QualityTier, SettingsState, TierSelection, TierStatus
} from '../shared/types'

export const COMPONENT_VERSION = '2026.12.2'

interface DownloadItem {
  id: string
  label: string
  files: { url: string[]; sha256: string; size: number; name: string }[]
  kind: 'zip' | 'files'
  dest: string
}

const FFMPEG_URL = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-win64-lgpl-shared-8.1.zip'
const LLAMA_URL = 'https://github.com/ggml-org/llama.cpp/releases/download/b12867/llama-b12867-bin-win-vulkan-x64.zip'
const LLAMA_CUDA_URL = 'https://github.com/ggml-org/llama.cpp/releases/download/b12867/llama-b12867-bin-win-cuda-13.5-x64.zip'
const LLAMA_CUDART_URL = 'https://github.com/ggml-org/llama.cpp/releases/download/b12867/cudart-llama-bin-win-cuda-13.5-x64.zip'
const HF = 'https://huggingface.co/unsloth/Qwen3-VL-4B-Instruct-GGUF/resolve/main'
const HF_MIRROR = 'https://hf-mirror.com/unsloth/Qwen3-VL-4B-Instruct-GGUF/resolve/main'
const WHISPER_URL = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip'
const WHISPER_MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'
const WHISPER_MODEL_MIRROR = 'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'

function managedRoot(): string {
  return path.join(app.getPath('userData'), 'components')
}

export function engineRoot(settings: SettingsState): string {
  return settings.engineDir || path.join(managedRoot(), 'engines')
}

export function modelRoot(settings: SettingsState): string {
  return settings.modelDir || path.join(managedRoot(), 'models')
}

function managedEngineDir(settings: SettingsState): string {
  return path.join(managedRoot(), 'engines')
}

function manifest(settings: SettingsState): DownloadItem[] {
  const engines = engineRoot(settings)
  const models = modelRoot(settings)
  return [
    {
      id: 'ffmpeg',
      label: '媒体工具 FFmpeg（LGPL）',
      kind: 'zip',
      dest: path.join(engines, 'ffmpeg-n8.1'),
      files: [{ url: [FFMPEG_URL], sha256: '7f94eabdb39b346b705bd10a1f72c4327a7c7c026cbd5c20a2b0f019a30b5f59', size: 81579969, name: 'ffmpeg.zip' }]
    },
    {
      id: 'llama-vulkan',
      label: '推理引擎 llama.cpp Vulkan',
      kind: 'zip',
      dest: path.join(engines, 'llama-b12867-vulkan'),
      files: [{ url: [LLAMA_URL], sha256: '509ce0b050be2ff70b8b119596609f2a537a3e3a0c60b5a2a34929443c55c37f', size: 39438523, name: 'llama-vulkan.zip' }]
    },
    {
      id: 'llama-cuda',
      label: '推理引擎 llama.cpp CUDA 13.5',
      kind: 'zip',
      dest: path.join(engines, 'llama-b12867-cuda'),
      files: [
        { url: [LLAMA_CUDART_URL], sha256: 'c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba', size: 426314199, name: 'cudart.zip' },
        { url: [LLAMA_CUDA_URL], sha256: '326f15ced3ec7f9e25fec8ebfc0181d31cc9d688f5475b730cf5f6378490288a', size: 232588944, name: 'llama-cuda.zip' }
      ]
    },
    {
      id: 'model-4b',
      label: '视觉模型 Qwen3-VL-4B（标准）',
      kind: 'files',
      dest: path.join(models, 'qwen3vl-4b'),
      files: [
        {
          url: [`${HF_MIRROR}/Qwen3-VL-4B-Instruct-Q4_K_M.gguf`, `${HF}/Qwen3-VL-4B-Instruct-Q4_K_M.gguf`],
          sha256: 'd4dcd426bfba75752a312b266b80fec8136fbaca13c62d93b7ac41fa67f0492b',
          size: 2497282336,
          name: 'Qwen3-VL-4B-Instruct-Q4_K_M.gguf'
        },
        {
          url: [`${HF_MIRROR}/mmproj-F16.gguf`, `${HF}/mmproj-F16.gguf`],
          sha256: '1b9f4e92f0fbda14d7d7b58baed86039b8a980fe503d9d6a9393f25c0028f1fc',
          size: 836180640,
          name: 'mmproj-Qwen3VL-4B-Instruct-F16.gguf'
        }
      ]
    },
    {
      id: 'model-2b',
      label: '视觉模型 Qwen3-VL-2B（极速）',
      kind: 'files',
      dest: path.join(models, 'qwen3vl-2b'),
      files: [
        {
          url: [
            'https://hf-mirror.com/unsloth/Qwen3-VL-2B-Instruct-GGUF/resolve/main/Qwen3-VL-2B-Instruct-Q4_K_M.gguf',
            'https://huggingface.co/unsloth/Qwen3-VL-2B-Instruct-GGUF/resolve/main/Qwen3-VL-2B-Instruct-Q4_K_M.gguf'
          ],
          sha256: '858fcf2a39dc73b26dd86592cb0a5f949b59d1edb365d1dea98e46b02e955e56',
          size: 1107410624,
          name: 'Qwen3-VL-2B-Instruct-Q4_K_M.gguf'
        },
        {
          url: [
            'https://hf-mirror.com/unsloth/Qwen3-VL-2B-Instruct-GGUF/resolve/main/mmproj-F16.gguf',
            'https://huggingface.co/unsloth/Qwen3-VL-2B-Instruct-GGUF/resolve/main/mmproj-F16.gguf'
          ],
          sha256: 'cd5a851d3928697fa1bd76d459d2cc409b6cf40c9d9682b2f5c8e7c6a9f9630f',
          size: 819395232,
          name: 'mmproj-Qwen3VL-2B-Instruct-F16.gguf'
        }
      ]
    },
    {
      id: 'model-8b',
      label: '视觉模型 Qwen3-VL-8B（精细）',
      kind: 'files',
      dest: path.join(models, 'qwen3vl-8b'),
      files: [
        {
          url: [
            'https://hf-mirror.com/unsloth/Qwen3-VL-8B-Instruct-GGUF/resolve/main/Qwen3-VL-8B-Instruct-Q4_K_M.gguf',
            'https://huggingface.co/unsloth/Qwen3-VL-8B-Instruct-GGUF/resolve/main/Qwen3-VL-8B-Instruct-Q4_K_M.gguf'
          ],
          sha256: '108e7ff92b78eefd3db4741885104acba514255c11b617d3c7b197a5f46efe89',
          size: 5027785568,
          name: 'Qwen3-VL-8B-Instruct-Q4_K_M.gguf'
        },
        {
          url: [
            'https://hf-mirror.com/unsloth/Qwen3-VL-8B-Instruct-GGUF/resolve/main/mmproj-F16.gguf',
            'https://huggingface.co/unsloth/Qwen3-VL-8B-Instruct-GGUF/resolve/main/mmproj-F16.gguf'
          ],
          sha256: 'd406d03ebabefdef86a2c86bf0c1b65f9e046f7a81c218f25de4931b46a07fc4',
          size: 1159030336,
          name: 'mmproj-Qwen3VL-8B-Instruct-F16.gguf'
        }
      ]
    },
    {
      id: 'model-30b',
      label: '视觉模型 Qwen3-VL-30B-A3B（超精细）',
      kind: 'files',
      dest: path.join(models, 'qwen3vl-30b'),
      files: [
        {
          url: [
            'https://hf-mirror.com/unsloth/Qwen3-VL-30B-A3B-Instruct-GGUF/resolve/main/Qwen3-VL-30B-A3B-Instruct-Q4_K_M.gguf',
            'https://huggingface.co/unsloth/Qwen3-VL-30B-A3B-Instruct-GGUF/resolve/main/Qwen3-VL-30B-A3B-Instruct-Q4_K_M.gguf'
          ],
          sha256: '7ea0a652b4bda1c1911a93a79a7cd98b92011dfea078e87328285294b2b4ab44',
          size: 18556688096,
          name: 'Qwen3-VL-30B-A3B-Instruct-Q4_K_M.gguf'
        },
        {
          url: [
            'https://hf-mirror.com/unsloth/Qwen3-VL-30B-A3B-Instruct-GGUF/resolve/main/mmproj-F16.gguf',
            'https://huggingface.co/unsloth/Qwen3-VL-30B-A3B-Instruct-GGUF/resolve/main/mmproj-F16.gguf'
          ],
          sha256: '9f248089357599a08a23af40cb5ce0030de14a2e119b7ef57f66cb339bd20819',
          size: 1083500224,
          name: 'mmproj-Qwen3VL-30B-A3B-Instruct-F16.gguf'
        }
      ]
    },
    {
      id: 'whisper',
      label: '语音识别引擎 whisper.cpp',
      kind: 'zip',
      dest: path.join(engines, 'whisper-b5907'),
      files: [{ url: [WHISPER_URL], sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b', size: 9168428, name: 'whisper.zip' }]
    },
    {
      id: 'whisper-base',
      label: '语音识别模型 whisper base（极速）',
      kind: 'files',
      dest: path.join(models, 'whisper-base'),
      files: [{
        url: [WHISPER_MODEL_MIRROR.replace('ggml-small.bin', 'ggml-base.bin'), WHISPER_MODEL_URL.replace('ggml-small.bin', 'ggml-base.bin')],
        sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
        size: 147951465,
        name: 'ggml-base.bin'
      }]
    },
    {
      id: 'whisper-small',
      label: '语音识别模型 whisper small（中文）',
      kind: 'files',
      dest: path.join(models, 'whisper-small'),
      files: [{
        url: [WHISPER_MODEL_MIRROR, WHISPER_MODEL_URL],
        sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b',
        size: 487601967,
        name: 'ggml-small.bin'
      }]
    },
    {
      id: 'whisper-medium',
      label: '语音识别模型 whisper medium（精细）',
      kind: 'files',
      dest: path.join(models, 'whisper-medium'),
      files: [{
        url: [WHISPER_MODEL_MIRROR.replace('ggml-small.bin', 'ggml-medium.bin'), WHISPER_MODEL_URL.replace('ggml-small.bin', 'ggml-medium.bin')],
        sha256: '6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208',
        size: 1533763059,
        name: 'ggml-medium.bin'
      }]
    },
    {
      id: 'whisper-large-v3',
      label: '语音识别模型 whisper large-v3（超精细）',
      kind: 'files',
      dest: path.join(models, 'whisper-large-v3'),
      files: [{
        url: [WHISPER_MODEL_MIRROR.replace('ggml-small.bin', 'ggml-large-v3.bin'), WHISPER_MODEL_URL.replace('ggml-small.bin', 'ggml-large-v3.bin')],
        sha256: '64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2',
        size: 3095033483,
        name: 'ggml-large-v3.bin'
      }]
    }
  ]
}

export function downloadCatalog(settings: SettingsState): Omit<DownloadState, 'received' | 'speed' | 'error'>[] {
  return manifest(settings).map(m => ({
    id: m.id,
    label: m.label,
    status: 'idle' as DownloadStatus,
    total: m.files.reduce((n, f) => n + f.size, 0),
    dest: m.dest
  }))
}

function findInPath(name: string): string | null {
  const exts = process.platform === 'win32' ? ['.exe', ''] : ['']
  const dirs = (process.env.PATH || '').split(path.delimiter).map(d => d.replace(/^"|"$/g, '')).filter(Boolean)
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext)
      try { if (fs.statSync(p).isFile()) return p } catch {}
    }
  }
  return null
}

function walkFiles(root: string, maxDepth: number, filter: (name: string) => boolean, out: string[], depth = 0): void {
  if (depth > maxDepth) return
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    const p = path.join(root, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      walkFiles(p, maxDepth, filter, out, depth + 1)
    } else if (filter(e.name)) {
      out.push(p)
    }
  }
}

function runCmd(cmd: string, args: string[], timeoutMs = 10000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    let done = false
    let stdout = ''
    let stderr = ''
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => {
      if (!done) { done = true; try { child.kill() } catch {}; resolve({ code: null, stdout, stderr: stderr + '\n[timeout]' }) }
    }, timeoutMs)
    child.stdout?.on('data', d => { stdout += String(d) })
    child.stderr?.on('data', d => { stderr += String(d) })
    child.on('error', err => {
      if (done) return
      done = true; clearTimeout(timer); resolve({ code: null, stdout, stderr: stderr + String(err) })
    })
    child.on('close', code => {
      if (done) return
      done = true; clearTimeout(timer); resolve({ code, stdout, stderr })
    })
  })
}

function fileSize(p: string | null): number | null {
  if (!p) return null
  try { return fs.statSync(p).size } catch { return null }
}

const GGUF_TYPE = {
  UINT8: 0, INT8: 1, UINT16: 2, INT16: 3, UINT32: 4, INT32: 5, FLOAT32: 6, BOOL: 7,
  STRING: 8, ARRAY: 9, UINT64: 10, INT64: 11, FLOAT64: 12
}

const QUANT_BY_FILE_TYPE: Record<number, string> = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M',
  13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K'
}

export interface GgufMeta {
  architecture: string | null
  name: string | null
  fileType: number | null
  quant: string | null
  hasVision: boolean
  blockCount: number | null
  ok: boolean
}

class Reader {
  private off = 0
  constructor(private buf: Buffer) {}
  get offset(): number { return this.off }
  skip(n: number): void { this.off += n }
  u32(): number { const v = this.buf.readUInt32LE(this.off); this.off += 4; return v }
  i32(): number { const v = this.buf.readInt32LE(this.off); this.off += 4; return v }
  u64(): bigint { const v = this.buf.readBigUInt64LE(this.off); this.off += 8; return v }
  f32(): number { const v = this.buf.readFloatLE(this.off); this.off += 4; return v }
  f64(): number { const v = this.buf.readDoubleLE(this.off); this.off += 8; return v }
  str(): string {
    const len = Number(this.u64())
    if (len < 0 || this.off + len > this.buf.length) throw new Error('gguf string out of range')
    const s = this.buf.toString('utf8', this.off, this.off + len)
    this.off += len
    return s
  }
  v(type: number): string | number | boolean | string[] {
    switch (type) {
      case GGUF_TYPE.UINT8: { const x = this.buf.readUInt8(this.off); this.off += 1; return x }
      case GGUF_TYPE.INT8: { const x = this.buf.readInt8(this.off); this.off += 1; return x }
      case GGUF_TYPE.UINT16: { const x = this.buf.readUInt16LE(this.off); this.off += 2; return x }
      case GGUF_TYPE.INT16: { const x = this.buf.readInt16LE(this.off); this.off += 2; return x }
      case GGUF_TYPE.UINT32: return this.u32()
      case GGUF_TYPE.INT32: return this.i32()
      case GGUF_TYPE.FLOAT32: return this.f32()
      case GGUF_TYPE.BOOL: { const x = this.buf.readUInt8(this.off) !== 0; this.off += 1; return x }
      case GGUF_TYPE.STRING: return this.str()
      case GGUF_TYPE.UINT64: return Number(this.u64())
      case GGUF_TYPE.INT64: { const x = this.buf.readBigInt64LE(this.off); this.off += 8; return Number(x) }
      case GGUF_TYPE.FLOAT64: return this.f64()
      case GGUF_TYPE.ARRAY: {
        const at = this.u32()
        const n = Number(this.u64())
        const keep: string[] = []
        for (let i = 0; i < n; i++) {
          const item = this.v(at)
          if (keep.length < 8 && typeof item === 'string') keep.push(item)
        }
        return keep
      }
      default: throw new Error('unknown gguf value type ' + type)
    }
  }
}

export function readGgufMeta(file: string): GgufMeta {
  const out: GgufMeta = { architecture: null, name: null, fileType: null, quant: null, hasVision: false, blockCount: null, ok: false }
  let fd = -1
  try {
    const st = fs.statSync(file)
    const size = Math.min(st.size, 12 * 1024 * 1024)
    const buf = Buffer.alloc(size)
    fd = fs.openSync(file, 'r')
    fs.readSync(fd, buf, 0, size, 0)
    if (buf.toString('latin1', 0, 4) !== 'GGUF') return out
    const r = new Reader(buf)
    r.skip(4)
    const ver = r.u32()
    if (ver < 2 || ver > 3) return out
    r.u64()
    const kvCount = Number(r.u64())
    let vision = false
    for (let i = 0; i < kvCount; i++) {
      const key = r.str()
      const type = r.u32()
      let val: string | number | boolean | string[]
      try { val = r.v(type) } catch { break }
      if (key === 'general.architecture' && typeof val === 'string') out.architecture = val
      if (key === 'general.name' && typeof val === 'string') out.name = val
      if (key === 'general.file_type' && typeof val === 'number') out.fileType = val
      if (key.endsWith('.block_count') && typeof val === 'number') out.blockCount = val
      if (/vision|mmproj|clip/i.test(key)) {
        if (val === true || (typeof val === 'string' && val) || (Array.isArray(val) && val.length)) vision = true
      }
    }
    out.hasVision = vision
    out.quant = out.fileType != null ? (QUANT_BY_FILE_TYPE[out.fileType] || 'FT' + out.fileType) : null
    const base = path.basename(file)
    if (!out.quant) {
      const m = /(Q\d(?:_[A-Z0-9]+)+|F16|BF16|F32|Q8_0)/i.exec(base)
      if (m) out.quant = m[1].toUpperCase()
    }
    out.ok = !!out.architecture
    return out
  } catch {
    return out
  } finally {
    if (fd >= 0) { try { fs.closeSync(fd) } catch {} }
  }
}

async function validateFfmpeg(dir: string, source: DetectedComponent['source']): Promise<DetectedComponent[]> {
  const out: DetectedComponent[] = []
  const ffmpeg = path.join(dir, 'ffmpeg.exe')
  const ffprobe = path.join(dir, 'ffprobe.exe')
  if (!fs.existsSync(ffmpeg)) return out
  const ver = await runCmd(ffmpeg, ['-version'], 8000)
  const filters = await runCmd(ffmpeg, ['-hide_banner', '-filters'], 8000)
  const probeVer = fs.existsSync(ffprobe) ? await runCmd(ffprobe, ['-version'], 8000) : null
  const issues: string[] = []
  if (ver.code === null || !/ffmpeg version/i.test(ver.stdout + ver.stderr)) issues.push('无法执行 ffmpeg -version')
  for (const f of ['scdet', 'select', 'scale', 'metadata', 'silencedetect']) {
    if (!new RegExp('\\b' + f + '\\b').test(filters.stdout + filters.stderr)) issues.push('缺少滤镜 ' + f)
  }
  if (!probeVer || probeVer.code === null) issues.push('缺少可执行的 ffprobe')
  const version = (/ffmpeg version ([^\s]+)/i.exec(ver.stdout + ver.stderr) || [])[1] || null
  out.push({
    id: 'ffmpeg:' + path.dirname(ffmpeg),
    kind: 'ffmpeg',
    label: 'FFmpeg ' + (version || '未知版本'),
    path: dir,
    version,
    source,
    sizeBytes: (fileSize(ffmpeg) || 0) + (fileSize(ffprobe) || 0),
    valid: issues.length === 0,
    issues,
    detail: { ffmpeg, ffprobe, license: /--enable-gpl/.test(ver.stdout + ver.stderr) ? 'GPL' : 'LGPL/未标注' }
  })
  return out
}

async function validateLlama(file: string, source: DetectedComponent['source']): Promise<DetectedComponent | null> {
  if (!fs.existsSync(file)) return null
  const ver = await runCmd(file, ['--version'], 8000)
  const text = ver.stdout + ver.stderr
  const version = (/(?:version:|llama-server[^\n]*?)\s*([0-9][\w.\-]+)/i.exec(text) || [])[1] || null
  const help = await runCmd(file, ['--help'], 8000)
  const helpText = help.stdout + help.stderr
  const issues: string[] = []
  const launchFailed = ver.code === null || ver.code !== 0 || !text.trim()
  if (launchFailed) issues.push('无法启动（可能缺少运行库）')
  if (!helpText.trim()) issues.push('无法读取 --help')
  else {
    if (!/--mmproj/.test(helpText)) issues.push('版本不支持 --mmproj（无法读图）')
    if (!/--jinja/.test(helpText)) issues.push('版本不支持 --jinja（模板可能异常）')
  }
  return {
    id: 'llama:' + file,
    kind: 'llama',
    label: 'llama-server ' + (version || '未知版本'),
    path: file,
    version,
    source,
    sizeBytes: fileSize(file),
    valid: issues.length === 0,
    issues,
    detail: { backend: /cuda/i.test(file) ? 'CUDA' : /vulkan/i.test(file) ? 'Vulkan' : 'CPU' }
  }
}

async function validateWhisper(file: string, source: DetectedComponent['source']): Promise<DetectedComponent | null> {
  if (!fs.existsSync(file)) return null
  const help = await runCmd(file, ['-h'], 8000)
  const text = help.stdout + help.stderr
  if (!/whisper/i.test(text) && !/whisper/i.test(path.basename(file))) return null
  const issues: string[] = []
  if (!/Whisper|usage:/i.test(text)) issues.push('无法执行 whisper-cli -h')
  if (!/\-m\b/.test(text)) issues.push('缺少 -m 模型参数')
  if (!/\-f\b/.test(text)) issues.push('缺少 -f 音频参数')
  const version = (/(?:whisper\.cpp|version)\D*([0-9][\w.\-]+)/i.exec(text) || [])[1] || null
  return {
    id: 'whisper:' + file,
    kind: 'whisper',
    label: 'whisper.cpp ' + (version || path.basename(file)),
    path: file,
    version,
    source,
    sizeBytes: fileSize(file),
    valid: issues.length === 0,
    issues,
    detail: { backend: /cuda/i.test(file) ? 'CUDA' : /blas/i.test(file) ? 'BLAS' : 'CPU' }
  }
}

function collectDirs(settings: SettingsState): { dir: string; source: DetectedComponent['source'] }[] {
  const out: { dir: string; source: DetectedComponent['source'] }[] = []
  const add = (d: string | null | undefined, source: DetectedComponent['source']) => {
    if (!d) return
    const p = path.resolve(d)
    if (!out.some(x => x.dir.toLowerCase() === p.toLowerCase())) out.push({ dir: p, source })
  }
  add(settings.ffmpegDir, 'custom')
  add(settings.engineDir, 'custom')
  add(settings.modelDir, 'custom')
  add(managedEngineDir(settings), 'managed')
  add(modelRoot(settings), 'managed')
  for (const d of settings.extraDirs || []) add(d, 'custom')
  add(path.join(os.homedir(), '.lmstudio', 'extensions', 'backends'), 'system')
  add(path.join(os.homedir(), '.lmstudio', 'models'), 'system')
  add(path.join(os.homedir(), '.cache', 'llama.cpp'), 'system')
  return out
}

function addCandidates(files: string[], file: string, source: DetectedComponent['source']): void {
  if (files.some(f => f.toLowerCase() === file.toLowerCase())) return
  files.push(file)
}

let scanCache: { key: string; at: number; report: ComponentsReport } | null = null

export function invalidateComponentCache(): void {
  scanCache = null
}

export async function scanComponents(settings: SettingsState, force = false): Promise<ComponentsReport> {
  const key = JSON.stringify([settings.ffmpegDir, settings.engineDir, settings.modelDir, settings.extraDirs, settings.ffmpegPath, settings.llamaPath, settings.modelPath, settings.mmprojPath, settings.whisperPath, settings.asrModelPath, settings.serviceUrl, settings.quality])
  if (!force && scanCache && scanCache.key === key && Date.now() - scanCache.at < 60000) return scanCache.report
  const dirs = collectDirs(settings)
  const ffmpegFiles: string[] = []
  const llamaFiles: string[] = []
  const whisperFiles: string[] = []
  const asrFiles: string[] = []
  const ggufFiles: string[] = []

  const pathFfmpeg = findInPath('ffmpeg')
  if (pathFfmpeg) addCandidates(ffmpegFiles, pathFfmpeg, 'system')
  const pathLlama = findInPath('llama-server')
  if (pathLlama) addCandidates(llamaFiles, pathLlama, 'system')
  const pathWhisper = findInPath('whisper-cli')
  if (pathWhisper) addCandidates(whisperFiles, pathWhisper, 'system')
  for (const d of dirs) {
    const found: string[] = []
    walkFiles(d.dir, 6, n => /^ffmpeg\.exe$/i.test(n), found)
    found.forEach(f => addCandidates(ffmpegFiles, f, d.source))
    const lfound: string[] = []
    walkFiles(d.dir, 6, n => /^llama-server\.exe$/i.test(n), lfound)
    lfound.forEach(f => addCandidates(llamaFiles, f, d.source))
    const wfound: string[] = []
    walkFiles(d.dir, 6, n => /^(whisper-cli|main)\.exe$/i.test(n), wfound)
    wfound.forEach(f => addCandidates(whisperFiles, f, d.source))
    const afound: string[] = []
    walkFiles(d.dir, 6, n => /^ggml-(tiny|base|small|medium|large).*\.bin$/i.test(n), afound)
    afound.forEach(f => { if (!asrFiles.includes(f)) asrFiles.push(f) })
    const gfound: string[] = []
    walkFiles(d.dir, 6, n => /\.gguf$/i.test(n), gfound)
    gfound.forEach(f => { if (!ggufFiles.includes(f)) ggufFiles.push(f) })
  }
  if (settings.ffmpegPath && fs.existsSync(settings.ffmpegPath)) addCandidates(ffmpegFiles, settings.ffmpegPath, 'custom')
  if (settings.llamaPath && fs.existsSync(settings.llamaPath)) addCandidates(llamaFiles, settings.llamaPath, 'custom')
  if (settings.whisperPath && fs.existsSync(settings.whisperPath)) addCandidates(whisperFiles, settings.whisperPath, 'custom')
  if (settings.asrModelPath && fs.existsSync(settings.asrModelPath)) { if (!asrFiles.includes(settings.asrModelPath)) asrFiles.push(settings.asrModelPath) }

  const ffmpegList: DetectedComponent[] = []
  const seenF = new Set<string>()
  for (const f of ffmpegFiles) {
    const dir = path.dirname(f)
    if (seenF.has(dir.toLowerCase())) continue
    seenF.add(dir.toLowerCase())
    const src = f === settings.ffmpegPath ? 'custom' : (f.startsWith(managedRoot()) ? 'managed' : (pathFfmpeg && f === pathFfmpeg ? 'system' : 'custom'))
    ffmpegList.push(...await validateFfmpeg(dir, src))
  }
  if (settings.ffmpegPath) {
    const pinned = ffmpegList.find(c => c.detail.ffmpeg === settings.ffmpegPath)
    if (pinned) pinned.source = 'custom'
  }

  const llamaList: DetectedComponent[] = []
  const seenL = new Set<string>()
  for (const f of llamaFiles) {
    const key = f.toLowerCase()
    if (seenL.has(key)) continue
    seenL.add(key)
    const src = f === settings.llamaPath ? 'custom' : (f.startsWith(managedRoot()) ? 'managed' : 'system')
    const c = await validateLlama(f, src)
    if (c) llamaList.push(c)
  }

  const whisperList: DetectedComponent[] = []
  const seenW = new Set<string>()
  for (const f of whisperFiles) {
    const key = f.toLowerCase()
    if (seenW.has(key)) continue
    seenW.add(key)
    const c = await validateWhisper(f, f === settings.whisperPath ? 'custom' : (f.startsWith(managedRoot()) ? 'managed' : 'system'))
    if (c) whisperList.push(c)
  }
  const asrModels: DetectedComponent[] = asrFiles.map(f => {
    const size = fileSize(f)
    const name = path.basename(f).replace(/^ggml-|\.bin$/gi, '')
    return {
      id: 'asr:' + f,
      kind: 'asr' as const,
      label: 'Whisper 模型 ' + name,
      path: f,
      version: name,
      source: f === settings.asrModelPath ? 'custom' as const : (f.startsWith(managedRoot()) ? 'managed' as const : 'system' as const),
      sizeBytes: size,
      valid: (size || 0) > 10 * 1024 * 1024,
      issues: (size || 0) > 10 * 1024 * 1024 ? [] : ['文件过小，可能不是完整模型'],
      detail: { name }
    }
  })

  const modelMap = new Map<string, string[]>()
  for (const f of ggufFiles) {
    const dir = path.dirname(f)
    const arr = modelMap.get(dir) || []
    arr.push(f)
    modelMap.set(dir, arr)
  }
  const models: DetectedComponent[] = []
  for (const [dir, files] of modelMap) {
    const metas = files.map(f => ({ file: f, meta: readGgufMeta(f) }))
    const isMmproj = (f: string) => /mmproj|vision/i.test(path.basename(f))
    const probes = metas.filter(x => isMmproj(x.file))
    const mains = metas.filter(x => !isMmproj(x.file))
    for (const main of mains) {
      const arch = (main.meta.architecture || '').toLowerCase()
      const name = path.basename(main.file).replace(/\.gguf$/i, '')
      const isQwenVl = /qwen.*vl|qwen3vl|qwen2vl/.test(arch + ' ' + name)
      if (!isQwenVl) continue
      const candidates = probes.filter(p => path.dirname(p.file).toLowerCase() === dir.toLowerCase())
      const mm = candidates.find(p => /F16|BF16/i.test(path.basename(p.file))) || candidates[0]
      const issues: string[] = []
      if (!isQwenVl) issues.push('不是 Qwen-VL 架构（' + (main.meta.architecture || '未知') + '）')
      if (!mm) issues.push('未找到配套视觉编码器 mmproj')
      models.push({
        id: 'model:' + main.file,
        kind: 'model',
        label: name + (main.meta.quant ? ' · ' + main.meta.quant : ''),
        path: main.file,
        version: main.meta.quant,
        source: main.file.startsWith(managedRoot()) ? 'managed' : 'custom',
        sizeBytes: (fileSize(main.file) || 0) + (mm ? fileSize(mm.file) || 0 : 0),
        valid: issues.length === 0,
        issues,
        detail: {
          architecture: main.meta.architecture,
          quant: main.meta.quant,
          mmproj: mm ? mm.file : null,
          dir
        }
      })
    }
  }

  for (const [id, dir] of Object.entries(settings.tierSources || {})) {
    if (!TIER_MODEL_LABEL[id] && !id.startsWith('whisper-')) continue
    if (!fs.existsSync(dir)) continue
    const files: string[] = []
    walkFiles(dir, 2, n => /\.(gguf|bin)$/i.test(n), files)
    if (TIER_MODEL_LABEL[id]) {
      const isMmproj = (f: string) => /mmproj|vision/i.test(path.basename(f))
      const mains = files.filter(f => /\.gguf$/i.test(f) && !isMmproj(f))
      const mainsMeta = mains.map(f => ({ file: f, meta: readGgufMeta(f) }))
      const main = mainsMeta.find(x => /qwen.*vl|qwen3vl/i.test(String(x.meta.architecture || '') + ' ' + path.basename(x.file))) || mainsMeta[0]
      if (!main || models.some(m => m.path === main.file)) continue
      const probes = files.filter(f => isMmproj(f))
      const mm = probes.find(p => /F16|BF16/i.test(path.basename(p))) || probes[0]
      const issues: string[] = []
      if (!mm) issues.push('未找到配套视觉编码器 mmproj')
      models.push({
        id: 'override:' + id,
        kind: 'model',
        label: `${TIER_MODEL_LABEL[id]} · 自定义${main.meta.quant ? ' · ' + main.meta.quant : ''}`,
        path: main.file,
        version: main.meta.quant,
        source: 'custom',
        sizeBytes: (fileSize(main.file) || 0) + (mm ? fileSize(mm) || 0 : 0),
        valid: issues.length === 0,
        issues,
        detail: { architecture: main.meta.architecture, quant: main.meta.quant, mmproj: mm || null, dir }
      })
    } else {
      const bin = files.find(f => /ggml-.*\.bin$/i.test(path.basename(f)))
      if (!bin || asrModels.some(m => m.path === bin)) continue
      const name = path.basename(bin).replace(/^ggml-|\.bin$/gi, '')
      const size = fileSize(bin)
      asrModels.push({
        id: 'override:' + id,
        kind: 'asr',
        label: 'Whisper 模型 ' + name,
        path: bin,
        version: name,
        source: 'custom',
        sizeBytes: size,
        valid: (size || 0) > 10 * 1024 * 1024,
        issues: (size || 0) > 10 * 1024 * 1024 ? [] : ['文件过小，可能不是完整模型'],
        detail: { name }
      })
    }
  }

  const services: DetectedComponent[] = []
  const urls = [settings.serviceUrl, 'http://127.0.0.1:1234', 'http://127.0.0.1:8080', 'http://127.0.0.1:11434']
    .filter((x): x is string => !!x)
  for (const url of [...new Set(urls)]) {
    try {
      const res = await fetch(url.replace(/\/$/, '') + '/v1/models', { signal: AbortSignal.timeout(1000) })
      if (!res.ok) continue
      const j: any = await res.json().catch(() => null)
      const ids: string[] = (j && Array.isArray(j.data) ? j.data : []).map((m: any) => String(m.id || m.model || '')).filter(Boolean)
      services.push({
        id: 'service:' + url,
        kind: 'service',
        label: '本地兼容服务 ' + (ids[0] || url),
        path: url,
        version: null,
        source: 'external',
        sizeBytes: null,
        valid: true,
        issues: [],
        detail: { url, models: ids.join(', '), count: ids.length }
      })
    } catch {}
  }

  const active = pickActive(settings, ffmpegList, llamaList, whisperList, models, asrModels, services)
  const effectiveM = active.model ? models.find(c => c.path === active.model) || null : null
  const effectiveA = active.asrModel ? asrModels.find(c => c.path === active.asrModel) || null : null
  const report: ComponentsReport = {
    ffmpeg: ffmpegList,
    llama: llamaList,
    models,
    whisper: whisperList,
    asrModels,
    services,
    tiers: {
      vision: tierSelection(settings.quality, models, visionTierOf, c => c.label, effectiveM),
      individual: tierSelection(settings.individualQuality, models, visionTierOf, c => c.label,
        (() => { const sorted = [...models].filter(c => c.valid).sort((a, b) => scoreModel(b, settings.individualQuality) - scoreModel(a, settings.individualQuality)); const tierM = sorted.find(c => visionTierOf(c) === settings.individualQuality); return models.find(c => c.path === settings.modelPath) || tierM || sorted[0] || null })()),
      asr: tierSelection(settings.asrTier, asrModels, asrTierOf, c => String(c.version || c.label), effectiveA)
    },
    active,
    scannedAt: new Date().toISOString()
  }
  scanCache = { key, at: Date.now(), report }
  return report
}

const TIER_ORDER: QualityTier[] = ['fast', 'standard', 'fine', 'ultra']
const TIER_MODEL_LABEL: Record<string, string> = {
  'model-2b': 'Qwen3-VL-2B',
  'model-4b': 'Qwen3-VL-4B',
  'model-8b': 'Qwen3-VL-8B',
  'model-30b': 'Qwen3-VL-30B-A3B'
}

function visionTierOf(c: DetectedComponent): QualityTier | null {
  const label = (c.label + ' ' + String(c.detail.quant || '') + ' ' + String(c.detail.architecture || '')).toLowerCase()
  if (/30b|32b/.test(label)) return 'ultra'
  if (/\b8b\b/.test(label)) return 'fine'
  if (/\b4b\b/.test(label)) return 'standard'
  if (/\b2b\b/.test(label)) return 'fast'
  return null
}

function asrTierOf(c: DetectedComponent): QualityTier | null {
  const label = (String(c.version || '') + ' ' + c.label).toLowerCase()
  if (/large/.test(label)) return 'ultra'
  if (/medium/.test(label)) return 'fine'
  if (/small/.test(label)) return 'standard'
  if (/base|tiny/.test(label)) return 'fast'
  return null
}

function tierSelection(
  selected: QualityTier,
  list: DetectedComponent[],
  tierOf: (c: DetectedComponent) => QualityTier | null,
  modelOf: (c: DetectedComponent) => string,
  effective: DetectedComponent | null
): TierSelection {
  const valid = list.filter(c => c.valid).sort((a, b) => Number(b.id.startsWith('override:')) - Number(a.id.startsWith('override:')))
  const tiers: TierStatus[] = TIER_ORDER.map(tier => {
    const hit = valid.find(c => tierOf(c) === tier) || null
    return { tier, model: hit ? modelOf(hit) : null, path: hit?.path ?? null, installed: !!hit }
  })
  return {
    selected,
    effective: effective ? modelOf(effective) : null,
    fallback: !!effective && tierOf(effective) !== selected,
    tiers,
    path: effective?.path ?? null,
    mmprojPath: effective ? String(effective.detail.mmproj || '') || null : null
  }
}

function scoreModel(c: DetectedComponent, quality: QualityTier): number {
  const label = (c.label + ' ' + String(c.detail.quant || '') + ' ' + String(c.detail.architecture || '')).toLowerCase()
  let score = 0
  if (quality === 'fast') score += /2b/.test(label) ? 100 : /4b/.test(label) ? 40 : 0
  else if (quality === 'fine') score += /8b/.test(label) ? 100 : /4b/.test(label) ? 40 : 0
  else if (quality === 'ultra') score += /30b|32b/.test(label) ? 130 : /8b/.test(label) ? 100 : /4b/.test(label) ? 60 : /2b/.test(label) ? 30 : 0
  else score += /4b/.test(label) ? 100 : /8b/.test(label) ? 30 : /2b/.test(label) ? 20 : 0
  if (/q4_k_m/.test(label)) score += 8
  if (c.valid) score += 30
  if (c.id.startsWith('override:')) score += 200
  return score
}

function llamaScore(c: DetectedComponent): number {
  const b = String(c.detail.backend || '')
  let s = b === 'CUDA' ? 100 : b === 'Vulkan' ? 70 : 10
  if (c.path && c.path.startsWith(managedRoot())) s += 5
  if (!c.valid) s -= 1000
  return s
}

export function pickActive(
  settings: SettingsState,
  ffmpeg: DetectedComponent[],
  llama: DetectedComponent[],
  whisper: DetectedComponent[],
  models: DetectedComponent[],
  asrModels: DetectedComponent[],
  services: DetectedComponent[]
): ComponentsReport['active'] {
  const validFf = ffmpeg.filter(c => c.valid)
  const chosenFf = validFf.find(c => String(c.detail.ffmpeg) === settings.ffmpegPath) || validFf[0] || null
  const validL = llama.filter(c => c.valid)
  const chosenL = validL.find(c => c.path === settings.llamaPath) || validL.sort((a, b) => llamaScore(b) - llamaScore(a))[0] || null
  const validM = models.filter(c => c.valid)
  const sortedM = [...validM].sort((a, b) => scoreModel(b, settings.quality) - scoreModel(a, settings.quality))
  const tierM = sortedM.find(c => visionTierOf(c) === settings.quality) || null
  const chosenM = validM.find(c => c.path === settings.modelPath) || tierM || sortedM[0] || null
  const service = settings.serviceUrl
    ? (services.find(s => s.path === settings.serviceUrl) || null)
    : null
  const validW = whisper.filter(c => c.valid)
  const chosenW = validW.find(c => c.path === settings.whisperPath) || validW[0] || null
  const validA = asrModels.filter(c => c.valid)
  const asrScore = (c: DetectedComponent) => {
    const n = String(c.version || '').toLowerCase()
    return (/medium/.test(n) ? 40 : /small/.test(n) ? 30 : /base/.test(n) ? 20 : 10) + (c.id.startsWith('override:') ? 100 : 0)
  }
  const sortedA = [...validA].sort((a, b) => asrScore(b) - asrScore(a))
  const tierA = sortedA.find(c => asrTierOf(c) === settings.asrTier) || null
  const chosenA = validA.find(c => c.path === settings.asrModelPath) || tierA || sortedA[0] || null
  return {
    ffmpeg: chosenFf ? String(chosenFf.detail.ffmpeg) : null,
    ffprobe: chosenFf ? String(chosenFf.detail.ffprobe) : null,
    llama: chosenL ? chosenL.path : null,
    model: chosenM ? chosenM.path : null,
    mmproj: chosenM ? (chosenM.detail.mmproj as string | null) : null,
    whisper: chosenW ? chosenW.path : null,
    asrModel: chosenA ? chosenA.path : null,
    serviceUrl: service ? service.path : null
  }
}

// ---------- downloads ----------

const downloadStates = new Map<string, DownloadState>()
const downloadJobs = new Map<string, { controller: AbortController }>()

export function getDownloadStates(settings: SettingsState): DownloadState[] {
  return downloadCatalog(settings).map(c => {
    const live = downloadStates.get(c.id)
    if (live) return { ...c, ...live }
    const installed = fs.existsSync(c.dest || '')
    return { ...c, status: installed ? 'done' : 'idle', received: installed ? c.total : 0, speed: 0, error: null }
  })
}

type Emit = (states: DownloadState[]) => void

function setState(id: string, patch: Partial<DownloadState>): void {
  const prev = downloadStates.get(id)
  if (!prev) return
  downloadStates.set(id, { ...prev, ...patch })
}

async function downloadFile(
  url: string,
  dest: string,
  sha256: string,
  expectedSize: number,
  onProgress: (received: number, speed: number) => void,
  signal: AbortSignal
): Promise<void> {
  const part = dest + '.part'
  let start = 0
  try { start = fs.statSync(part).size } catch {}
  if (start >= expectedSize && expectedSize > 0) {
    await verifySha(part, sha256)
    fs.renameSync(part, dest)
    onProgress(expectedSize, 0)
    return
  }
  const headers: Record<string, string> = {}
  if (start > 0) headers.Range = `bytes=${start}-`
  const inner = new AbortController()
  const onOuter = () => inner.abort()
  signal.addEventListener('abort', onOuter, { once: true })
  let idle = setTimeout(() => inner.abort(), 60000)
  const bump = () => { clearTimeout(idle); idle = setTimeout(() => inner.abort(), 60000) }
  let res: Response
  try {
    res = await fetch(url, { headers, signal: inner.signal, redirect: 'follow' })
  } catch (e: any) {
    clearTimeout(idle); signal.removeEventListener('abort', onOuter)
    if (signal.aborted) throw new Error('已取消')
    throw new Error('连接失败或停滞：' + (e?.message || ''))
  }
  if (!res.ok && res.status !== 206) { clearTimeout(idle); signal.removeEventListener('abort', onOuter); throw new Error('HTTP ' + res.status) }
  const total = expectedSize || Number(res.headers.get('content-length') || 0) + start
  const out = fs.createWriteStream(part, { flags: start > 0 && res.status === 206 ? 'a' : 'w' })
  let received = res.status === 206 ? start : 0
  let last = Date.now()
  let lastBytes = received
  const reader = res.body?.getReader()
  if (!reader) { clearTimeout(idle); signal.removeEventListener('abort', onOuter); throw new Error('no response body') }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (signal.aborted || inner.signal.aborted) throw new Error(signal.aborted ? '已取消' : '下载停滞，切换备用地址')
      out.write(Buffer.from(value))
      received += value.length
      bump()
      const now = Date.now()
      if (now - last > 300) {
        const speed = (received - lastBytes) / ((now - last) / 1000)
        onProgress(received, speed)
        last = now
        lastBytes = received
      }
    }
  } finally {
    clearTimeout(idle)
    signal.removeEventListener('abort', onOuter)
  }
  await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => err ? reject(err) : resolve()))
  if (total && received < total) throw new Error(`下载不完整（${received}/${total}）`)
  try {
    await verifySha(part, sha256)
  } catch (e) {
    try { fs.rmSync(part, { force: true }) } catch {}
    throw e
  }
  fs.renameSync(part, dest)
  onProgress(received, 0)
}

function verifySha(file: string, expected: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    const s = fs.createReadStream(file)
    s.on('data', d => h.update(d))
    s.on('end', () => {
      const got = h.digest('hex')
      if (expected && got !== expected) reject(new Error('校验失败：' + got.slice(0, 12)))
      else resolve()
    })
    s.on('error', reject)
  })
}

function extractZip(file: string, dest: string): void {
  const buf = fs.readFileSync(file)
  const entries = unzipSync(new Uint8Array(buf))
  fs.mkdirSync(dest, { recursive: true })
  for (const [name, data] of Object.entries(entries)) {
    if (name.endsWith('/')) continue
    const target = path.resolve(dest, name)
    if (!target.startsWith(path.resolve(dest) + path.sep)) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, Buffer.from(data))
  }
}

export async function startDownload(settings: SettingsState, id: string, emit: Emit): Promise<void> {
  const item = manifest(settings).find(x => x.id === id)
  if (!item) throw new Error('未知组件')
  if (downloadJobs.has(id)) throw new Error('该组件正在下载')
  const state: DownloadState = {
    id, label: item.label, status: 'queued', received: 0, speed: 0, error: null,
    total: item.files.reduce((n, f) => n + f.size, 0), dest: item.dest
  }
  downloadStates.set(id, state)
  emit(getDownloadStates(settings))
  const controller = new AbortController()
  downloadJobs.set(id, { controller })

  try {
    const tmp = path.join(managedRoot(), '.downloads', id)
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.mkdirSync(tmp, { recursive: true })
    let receivedBase = 0
    setState(id, { status: 'downloading' })
    for (const f of item.files) {
      const target = path.join(tmp, f.name)
      let lastEmitted = 0
      await downloadFile(f.url[0], target, f.sha256, f.size, (received, speed) => {
        const now = Date.now()
        if (now - lastEmitted > 300) {
          lastEmitted = now
          setState(id, { received: receivedBase + received, speed })
          emit(getDownloadStates(settings))
        }
      }, controller.signal).catch(async (err: any) => {
        // 依次尝试备用地址
        for (const alt of f.url.slice(1)) {
          if (controller.signal.aborted) throw err
          setState(id, { error: null })
          let ok = false
          for (let attempt = 0; attempt < 2 && !ok; attempt++) {
            try {
              await downloadFile(alt, target, f.sha256, f.size, (received, speed) => {
                setState(id, { received: receivedBase + received, speed })
                emit(getDownloadStates(settings))
              }, controller.signal)
              ok = true
            } catch (e2: any) {
              if (attempt === 1) throw e2
            }
          }
          if (ok) return
        }
        throw err
      })
      receivedBase += f.size
    }
    setState(id, { status: 'verifying', received: state.total, speed: 0 })
    emit(getDownloadStates(settings))
    setState(id, { status: 'installing' })
    emit(getDownloadStates(settings))
    if (item.kind === 'zip') {
      // 多 zip 合并解压到同一目录
      for (const f of item.files) {
        const z = path.join(tmp, f.name)
        extractZip(z, item.dest)
      }
    } else {
      fs.mkdirSync(item.dest, { recursive: true })
      for (const f of item.files) {
        fs.copyFileSync(path.join(tmp, f.name), path.join(item.dest, f.name))
      }
    }
    setState(id, { status: 'done', speed: 0 })
    scanCache = null
    try {
      fs.mkdirSync(managedRoot(), { recursive: true })
      fs.writeFileSync(path.join(managedRoot(), 'LICENSES.txt'), licenseNotes().join('\n') + '\n', 'utf8')
    } catch {}
    emit(getDownloadStates(settings))
  } catch (err: any) {
    setState(id, { status: 'error', error: err?.message || '下载失败', speed: 0 })
    emit(getDownloadStates(settings))
    throw err
  } finally {
    downloadJobs.delete(id)
  }
}

export function cancelDownload(settings: SettingsState, id: string): boolean {
  const job = downloadJobs.get(id)
  if (!job) return false
  job.controller.abort()
  setState(id, { status: 'error', error: '已取消' })
  downloadJobs.delete(id)
  return true
}

export function licenseNotes(): string[] {
  return [
    'FFmpeg：LGPL v2.1+ 构建，独立进程调用，未静态链接进主程序。',
    'llama.cpp：MIT。',
    'Qwen3-VL：Apache-2.0（以模型卡 LICENSE 为准）。',
    'whisper.cpp：MIT；Whisper 模型权重：MIT。',
    'fflate：MIT。'
  ]
}