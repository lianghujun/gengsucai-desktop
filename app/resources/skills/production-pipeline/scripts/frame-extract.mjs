import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { exitJson, readArgs, resolveWorkspacePath } from './lib.mjs'

const args = await readArgs()
const videoRaw = String(args.video || '').trim()
const outputRaw = String(args.output || '').trim()
if (!outputRaw) exitJson({ ok: false, error: 'output 不能为空' }, 1)
if (!videoRaw) exitJson({ ok: false, error: 'video 不能为空' }, 1)
const video = resolveWorkspacePath(videoRaw)
const output = resolveWorkspacePath(outputRaw)
if (!fs.existsSync(video)) exitJson({ ok: false, error: `视频不存在：${video}` }, 1)
const ffmpeg = String(args.ffmpeg || process.env.FFMPEG_PATH || 'ffmpeg')
const at = args.at === 'first' ? 'first' : args.at === 'last' || args.at == null ? 'last' : 'time'
const seconds = Number(args.time) || 0

fs.mkdirSync(path.dirname(output), { recursive: true })
const command = []
if (at === 'last') command.push('-sseof', '-0.12')
else if (at === 'time') command.push('-ss', String(Math.max(0, seconds)))
command.push('-i', video, '-frames:v', '1', '-update', '1', '-y', output)
const result = spawnSync(ffmpeg, command, { windowsHide: true, encoding: 'utf8', timeout: 60000 })
const stderr = String(result.stderr || '')
if (result.status !== 0 || !fs.existsSync(output) || fs.statSync(output).size < 1024) {
  exitJson({
    ok: false,
    error: `抽帧失败（${ffmpeg}）。检查视频是否可解码，或把 FFmpeg 路径放到 args.ffmpeg。`,
    code: result.status,
    stderr: stderr.slice(-1200)
  }, 1)
}
exitJson({ ok: true, video, output, at, bytes: fs.statSync(output).size })