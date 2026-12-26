import fs from 'node:fs'
import path from 'node:path'

export function copyVoiceToDir(src: string, name: string, dir: string): { path: string; bytes: number } {
  if (!fs.existsSync(src)) throw new Error('音色参考音频文件不存在')
  fs.mkdirSync(dir, { recursive: true })
  const ext = path.extname(src) || '.wav'
  const stem = String(name || '音色参考').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 80) || '音色参考'
  const base = `${stem}-音色参考`
  let target = path.join(dir, `${base}${ext}`)
  let n = 1
  while (fs.existsSync(target)) target = path.join(dir, `${base} (${++n})${ext}`)
  fs.copyFileSync(src, target)
  return { path: target, bytes: fs.statSync(target).size }
}
