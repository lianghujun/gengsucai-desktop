import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveWorkspacePath, TTS_LINES_LIMITS } from './lib.mjs';

const args = await readArgs();
const baseUrl = String(args.baseUrl || 'http://127.0.0.1:17493').replace(/\/+$/, '');
const outRoot = path.resolve(args.outDir || 'audio');
const overwrite = args.overwrite === true;
const budgetMs = Math.max(30000, Math.min(290000, Number(args.budgetMs) || 270000));
const perLineMs = Math.max(20000, Math.min(240000, Number(args.perLineTimeoutMs) || 220000));
const inputLines = Array.isArray(args.lines) ? args.lines : [];
const lines = inputLines.slice(0, TTS_LINES_LIMITS.maxLines);
const inputWarnings = inputLines.length > lines.length
  ? [`lines 共 ${inputLines.length} 行，单次最多处理 ${TTS_LINES_LIMITS.maxLines} 行；已只处理前 ${lines.length} 行，其余请分批再调用`]
  : [];
const audioMap = args.audio && typeof args.audio === 'object' ? args.audio : null;
const profileMap = args.profiles && typeof args.profiles === 'object' ? args.profiles : {};
const combineByShot = args.combineByShot !== false;
const gapMs = Math.max(0, Math.min(2000, Number(args.gapMs) || 250));
const shotDurations = args.shotDurations && typeof args.shotDurations === 'object' ? args.shotDurations : {};

if (!lines.length) {
  console.log(JSON.stringify({ error: 'lines 为空', done: [], pending: [], failed: [] }));
  process.exit(1);
}

const duplicates = [];
const seenIds = new Map();
for (const line of lines) {
  const id = String(line.id || '').trim();
  if (!id) continue;
  if (seenIds.has(id)) duplicates.push({ id, shots: [seenIds.get(id), String(line.shotKey || '')] });
  else seenIds.set(id, String(line.shotKey || ''));
}
const missingShot = lines.filter(line => !String(line.shotKey || '').trim()).map(line => String(line.id || '?'));
if (duplicates.length || (combineByShot && missingShot.length)) {
  console.log(JSON.stringify({
    error: duplicateMessage(duplicates, missingShot),
    duplicates,
    missingShotKey: missingShot,
    done: [],
    pending: [],
    failed: []
  }, null, 1));
  process.exit(1);
}

const started = Date.now();
const deadline = started + budgetMs;
const done = [];
const pending = [];
const failed = [];

fs.mkdirSync(outRoot, { recursive: true });
const cachePath = path.join(outRoot, '.tts-cache.json');
const cache = fs.existsSync(cachePath) ? safeJson(fs.readFileSync(cachePath, 'utf8'), {}) : {};

try {
  let byName = new Map();
  let knownIds = new Set();
  if (!audioMap) {
    const profiles = await (await fetch(baseUrl + '/profiles', { signal: AbortSignal.timeout(8000) })).json();
    byName = new Map((Array.isArray(profiles) ? profiles : []).map(p => [String(p.name).toLowerCase(), p.id]));
    knownIds = new Set((Array.isArray(profiles) ? profiles : []).map(p => p.id));
  }

  for (let index = 0; index < lines.length; index += 1) {
    if (Date.now() > deadline - 5000) {
      pending.push(...lines.slice(index).map(line => line.id));
      break;
    }
    const line = lines[index];
    const id = String(line.id || '').trim();
    const text = String(line.text || '').trim();
    const castId = String(line.castId || '').trim();
    if (!id || !text) { failed.push({ id, castId, error: '缺少 id 或 text' }); continue; }

    const shotKey = safeSegment(line.shotKey || 'lines');
    const target = path.join(outRoot, shotKey, `${safeSegment(id)}.wav`);
    if (audioMap) {
      const source = String(audioMap[id] || '').trim();
      if (!source) { failed.push({ id, castId, error: '缺少已生成音频（audio 映射里没有这个 id）' }); continue; }
      const file = resolveWorkspacePath(source, { mustExist: true });
      if (!file) { failed.push({ id, castId, error: `音频不存在：${source}` }); continue; }
      const buf = fs.readFileSync(file);
      if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') { failed.push({ id, castId, error: `收集模式只接受 WAV：${source}` }); continue; }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (path.resolve(target) !== file) fs.writeFileSync(target, buf);
      done.push({ path: target, bytes: buf.length, durationSec: wavDuration(buf), profileId: null, engine: 'external', id, castId, skipped: false });
      continue;
    }

    let profile = line.profile || profileMap[castId];
    profile = profile == null ? '' : String(profile).trim();
    if (!profile) { failed.push({ id, castId, error: `角色 ${castId || '?'} 没有声音绑定` }); continue; }
    if (!knownIds.has(profile)) {
      const byId = byName.get(profile.toLowerCase());
      if (byId) profile = byId;
      else { failed.push({ id, castId, error: `档案不存在：${profile}` }); continue; }
    }

    const language = String(line.language || args.language || 'zh');
    const instruct = line.instruct == null ? '' : String(line.instruct).trim();
    const seed = Number.isFinite(Number(line.seed)) ? Number(line.seed) : null;
    const cacheKey = crypto.createHash('sha1').update([text, profile, language, instruct, seed ?? '', line.shotKey || 'lines'].join('\u0001')).digest('hex');

    if (!overwrite && cache[cacheKey] && fs.existsSync(cache[cacheKey].path)) {
      done.push({ ...cache[cacheKey], id, castId, skipped: true });
      continue;
    }

    try {
      const body = { text, profile_id: profile, language };
      if (instruct) body.instruct = instruct;
      if (seed != null) body.seed = seed;
      const remaining = Math.max(15000, deadline - Date.now());
      const res = await fetch(baseUrl + '/generate/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Math.min(perLineMs, remaining))
      });
      if (!res.ok) {
        failed.push({ id, castId, error: `生成 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` });
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = target + '.tmp';
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
      const durationSec = wavDuration(buf);
      const entry = { path: target, bytes: buf.length, durationSec, profileId: profile, engine: null };
      cache[cacheKey] = entry;
      fs.writeFileSync(cachePath, JSON.stringify(cache, null, 1));
      done.push({ ...entry, id, castId, skipped: false });
    } catch (error) {
      failed.push({ id, castId, error: error.message });
    }
  }
} catch (error) {
  console.log(JSON.stringify({ error: `本机声音服务不可用（可先用其它语音能力生成音频，再用 audio 映射重跑）：${error.message}`, done, pending, failed }));
  process.exit(1);
}

const shots = combineByShot ? combineShots(done, lines, gapMs, shotDurations) : [];
const budget = shots.map(shot => {
  const expected = Number(shotDurations[shot.shotKey]);
  const audioSec = Number(shot.speechEndSec ?? shot.durationSec) || 0;
  if (!Number.isFinite(expected) || expected <= 0 || !audioSec) return { shotKey: shot.shotKey, audioSec, shotSec: expected || null, overBySec: null };
  return { shotKey: shot.shotKey, audioSec, shotSec: expected, overBySec: Math.max(0, Math.round((audioSec - expected) * 100) / 100) };
}).filter(item => item.overBySec != null);
const warnings = [...inputWarnings, ...budget.filter(item => item.overBySec > 0.25).map(item => `${item.shotKey} 台词轨 ${item.audioSec.toFixed(2)}s 超过镜头 ${item.shotSec}s（超 ${item.overBySec.toFixed(2)}s）；请拆镜、删字或确认视频末帧补足`)];
console.log(JSON.stringify({ done, shots, budget, warnings, pending, failed, elapsedMs: Date.now() - started }, null, 1));
if (failed.length) process.exit(1);

function duplicateMessage(duplicates, missingShot) {
  const parts = [];
  if (duplicates.length) {
    const ids = [...new Set(duplicates.map(item => item.id))].join('、');
    parts.push(`台词 id 重复：${ids}。每条台词 id 必须全局唯一，请用 <shotKey>-<序号>（如 E1S1K1-1）。`);
  }
  if (missingShot.length) parts.push(`有 ${missingShot.length} 行缺少 shotKey（${missingShot.slice(0, 1).join('、')}）。合并轨按镜头分目录，必须提供 shotKey。`);
  return parts.join(' ');
}

function combineShots(items, source, gap, durations) {
  const byShot = new Map();
  const doneById = new Map(items.map(item => [String(item.id || ''), item]));
  for (const line of source) {
    const shotKey = safeSegment(line.shotKey || 'lines');
    if (!byShot.has(shotKey)) byShot.set(shotKey, []);
    byShot.get(shotKey).push(line);
  }
  const out = [];
  for (const [shotKey, lines] of byShot) {
    const entries = [];
    const missing = [];
    for (const line of lines) {
      const item = doneById.get(String(line.id || ''));
      if (!item) { missing.push(String(line.id || '?')); continue; }
      entries.push({ line, item });
    }
    if (missing.length) {
      out.push({ shotKey, error: `该镜头有 ${missing.length} 行台词未完成，未合并`, lineCount: entries.length, combined: false });
      continue;
    }
    if (!entries.length) continue;
    const shotWarnings = [];
    const single = entries.length === 1 ? entries[0] : null;
    const startMs = lineStart(single ? single.line : null);
    if (single && !(startMs > 0)) {
      const durationSec = wavDuration(fs.readFileSync(single.item.path));
      out.push({ shotKey, path: single.item.path, lineCount: 1, durationSec, speechEndSec: round2(durationSec), combined: false, castIds: [single.line.castId].map(String).filter(Boolean), warnings: shotWarnings });
      continue;
    }
    try {
      const timeline = buildTimeline(entries, gap, shotWarnings);
      const target = path.join(outRoot, shotKey, `${shotKey}.wav`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target + '.tmp', timeline.buffer);
      fs.renameSync(target + '.tmp', target);
      out.push({
        shotKey,
        path: target,
        lineCount: entries.length,
        durationSec: round2(timeline.durationMs / 1000),
        speechEndSec: round2(timeline.speechEndMs / 1000),
        combined: true,
        castIds: [...new Set(entries.map(entry => String(entry.line.castId || '').trim()).filter(Boolean))],
        warnings: shotWarnings
      });
    } catch (error) {
      out.push({ shotKey, error: error.message, lineCount: entries.length, combined: false });
    }
  }
  return out;
}

function lineStart(line) {
  if (!line) return null;
  const value = Number(line.startMs);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function buildTimeline(entries, gap, warnings) {
  const parts = entries.map(entry => ({ entry, pcm: parsePcm(fs.readFileSync(entry.item.path)) }));
  const first = parts[0].pcm;
  for (const part of parts.slice(1)) {
    if (part.pcm.sampleRate !== first.sampleRate || part.pcm.channels !== first.channels || part.pcm.bits !== first.bits) {
      throw new Error('WAV 采样率/声道/位深不一致，无法合并');
    }
  }
  if (first.bits !== 16) throw new Error('只有 16bit PCM 支持合并');
  const frameBytes = first.channels * 2;
  const bytesPerMs = first.sampleRate * frameBytes / 1000;
  const chunks = [];
  let prevEndMs = 0;
  let speechEndMs = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const { entry, pcm } = parts[index];
    const durationMs = Math.round(pcm.data.length / bytesPerMs);
    const explicit = lineStart(entry.line);
    const minStartMs = index === 0 ? 0 : prevEndMs;
    let start = explicit == null ? (index === 0 ? 0 : prevEndMs + gap) : explicit;
    if (start < minStartMs - 10) {
      warnings.push(`台词 ${entry.line.id || '?'} 的 startMs ${explicit} 与上一句重叠；已顺延到 ${Math.round(minStartMs)}ms`);
      start = minStartMs;
    } else if (explicit != null && index > 0 && gap > 0 && start < prevEndMs + gap - 10) {
      warnings.push(`台词 ${entry.line.id || '?'} 与上一句只隔 ${Math.max(0, Math.round(start - prevEndMs))}ms，少于句间静音 ${gap}ms；按 startMs 保留`);
    }
    const silenceMs = Math.max(0, Math.round(start - prevEndMs));
    if (silenceMs > 0) chunks.push(Buffer.alloc(Math.round(silenceMs * bytesPerMs)));
    chunks.push(pcm.data);
    prevEndMs = start + durationMs;
    speechEndMs = prevEndMs;
  }
  const data = Buffer.concat(chunks);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(first.channels, 22);
  header.writeUInt32LE(first.sampleRate, 24);
  header.writeUInt32LE(first.sampleRate * frameBytes, 28);
  header.writeUInt16LE(frameBytes, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return { buffer: Buffer.concat([header, data]), durationMs: speechEndMs, speechEndMs };
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

function parsePcm(buf) {
  const channels = buf.readUInt16LE(22) || 1;
  const sampleRate = buf.readUInt32LE(24) || 24000;
  const bits = buf.readUInt16LE(34) || 16;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (chunk === 'data') return { channels, sampleRate, bits, data: buf.subarray(offset + 8, offset + 8 + size) };
    offset += 8 + size + (size % 2);
  }
  throw new Error('WAV 缺少 data 块');
}

function wavDuration(buf) {
  if (buf.length < 44) return 0;
  const channels = buf.readUInt16LE(22) || 1;
  const sampleRate = buf.readUInt32LE(24) || 24000;
  const bits = buf.readUInt16LE(34) || 16;
  const bytesPerSample = Math.max(1, (bits / 8) * channels);
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunk = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (chunk === 'data') return size / bytesPerSample / sampleRate;
    offset += 8 + size + (size % 2);
  }
  return Math.max(0, (buf.length - 44) / bytesPerSample / sampleRate);
}

function safeSegment(value) {
  return String(value).replace(/[^\w.-]+/g, '_').slice(0, 80) || 'item';
}

function safeJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

async function readArgs() {
  process.stdin.setEncoding('utf8');
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}