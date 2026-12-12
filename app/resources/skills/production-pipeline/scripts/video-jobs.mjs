import fs from 'node:fs';
import path from 'node:path';
import { normalizeResolution, requirePlanGate, shortHash } from './lib.mjs';

const args = await readArgs();
const planPath = path.resolve(args.planPath || 'production.json');
let plan = args.plan;
if (!plan) {
  plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
}
requirePlanGate(planPath, plan);

const assets = args.assets || {};
const characters = assets.characters || {};
const props = assets.props || {};
const scenes = assets.scenes || {};
const frames = assets.frames || {};
const videoJobs = args.videoJobs && typeof args.videoJobs === 'object' ? args.videoJobs : {};
const outlineIds = args.outlineIds || {};
const castNames = new Map((plan.cast || []).map(item => [String(item.id || ''), String(item.name || item.id || '')]));
const quality = ['light', 'medium', 'high', 'max'].includes(args.quality) ? args.quality : 'light';
const resolution = normalizeResolution(args.resolution || plan.resolution);
const audioMode = args.audioMode === 'native' || args.audioMode === 'post'
  ? args.audioMode
  : args.nativeAudio === true ? 'native' : 'post';
const includeDialogue = args.includeDialogue === true || (audioMode === 'native' && args.includeDialogue !== false);
const includeMusic = args.includeMusic === true || (audioMode === 'native' && args.includeMusic !== false);
const jobs = [];
const warnings = [];
const speakerIndex = new Map();
let speakerCursor = 0;
let previousKey = null;

for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) {
    for (const shot of scene.shots || []) {
      const shotKey = shot.key;
      const seconds = Math.min(60, Math.max(3, Number(shot.durationSec) || 5));
      let description = visualPrompt(shot.video?.prompt) || [grammarOf(shot), shot.action].filter(Boolean).join('\n').trim();
      if (!description) { warnings.push(`${shotKey} 没有视频提示词，已跳过`); previousKey = shotKey; continue; }
      const spatial = [
        shot.blocking ? `站位：${shot.blocking}` : '',
        shot.facing ? `朝向：${shot.facing}` : '',
        shot.eyeline ? `视线：${shot.eyeline}` : '',
        shot.interaction ? `互动：${shot.interaction}` : ''
      ].filter(Boolean).join('；');
      if (spatial && !description.includes(spatial)) description += `\n${spatial}`;
      const wardrobe = scene?.wardrobe && typeof scene.wardrobe === 'object'
        ? Object.entries(scene.wardrobe).filter(([, value]) => String(value || '').trim()).map(([castId, value]) => `${castNames.get(castId) || castId}：${String(value).trim()}`).join('；')
        : '';
      if (wardrobe && !description.includes('本场服装')) description += `\n本场服装（不得增删层次）：${wardrobe}`;

      const speakingCastIds = Array.from(new Set((Array.isArray(shot.dialogue) ? shot.dialogue : [])
        .filter(line => String(line.text || '').trim())
        .map(line => String(line.castId || '').trim())
        .filter(Boolean)));
      if (includeDialogue && Array.isArray(shot.dialogue)) {
        const starts = shot.dialogue.map(line => Number(line.startMs)).filter(value => Number.isFinite(value) && value >= 0)
        if (starts.length) {
          const first = Math.min(...starts) / 1000;
          if (!description.includes('台词时机')) description += `\n台词时机：人物在 ${first.toFixed(1)}s 开口，台词按顺序说完`;
        }
      }
      const parts = [
        `integrated_multimodal_description: ${description}`,
        `overall_soundscape: ${String(plan.audio?.ambient || shot.foley || 'quiet room tone')}`,
        `non_diegetic_music: ${includeMusic && plan.audio?.music ? String(plan.audio.music) : 'none'}`
      ];
      if (includeDialogue && Array.isArray(shot.dialogue)) {
        for (const line of shot.dialogue) {
          const text = String(line.text || '').trim();
          if (!text) continue;
          const castId = String(line.castId || '');
          if (!speakerIndex.has(castId)) speakerIndex.set(castId, `S${speakerCursor++ + 1}`);
          parts.push(`(${speakerIndex.get(castId)}) <d>[Chinese] ${text}</d>`);
        }
      }

      const media = {};
      const frame = frames[shotKey] || {};
      const first = firstSource(shot, frame, frames, videoJobs, previousKey);
      if (first && audioMode === 'native') {
        if (first.path) {
          warnings.push(`${shotKey} 原生带声模式不使用首尾帧控制；首帧改作参考图`);
        } else {
          warnings.push(`${shotKey} 原生带声模式不能用 from_job 作首帧；请先用 frame-extract 导出上一镜尾帧，或把项目切到后配模式`);
        }
      } else if (first) {
        media.first = first;
      }
      if (frame.last) {
        if (audioMode === 'native') warnings.push(`${shotKey} 原生带声模式不使用尾帧控制，已跳过尾帧`);
        else media.last = typeof frame.last === 'object' ? frame.last : { path: path.resolve(frame.last) };
      } else if (shot.lastFrame) warnings.push(`${shotKey} 计划了尾帧但没有已导出路径`);

      const references = [];
      const seen = new Set();
      const view = viewForShot(shot);
      if (first && audioMode === 'native' && first.path) {
        const abs = path.resolve(first.path);
        seen.add(abs);
        references.push({ path: abs, role: 'continuity' });
      }
      for (const ref of shot.video?.references || []) {
        const castId = String(ref.castId || '');
        if (ref.kind === 'scene' && media.first) continue;
        const file = ref.kind === 'scene' ? plainAsset(scenes[castId])
          : ref.kind === 'prop' ? plainAsset(props[castId])
          : characterPath(characters[castId], view);
        if (!file) { warnings.push(`${shotKey} 缺少 ${ref.kind}:${castId} 的参考图`); continue; }
        const abs = path.resolve(file);
        if (seen.has(abs)) continue;
        seen.add(abs);
        references.push({ path: abs });
      }
      if (references.length) media.references = references;

      const payload = {
        prompt: parts.join('\n'),
        aspect: plan.aspectRatio || '16:9',
        resolution,
        seconds,
        quality,
        wait: 25,
        label: shotKey,
        metadata: { shotKey, project: plan.title || '', audioMode }
      };
      if (Object.keys(media).length) payload.media = media;
      payload.ref = `gs-${shortHash(JSON.stringify({ shotKey, prompt: payload.prompt, aspect: payload.aspect, resolution, seconds, audioMode, first: media.first || null }))}`;

      jobs.push({
        shotKey,
        outlineId: outlineIds[shotKey] ?? shot.outlineId ?? null,
        sceneKey: scene.key,
        episodeKey: episode.key,
        continuity: shot.continuity || 'cut',
        chainFrom: media.first?.from_job ? (shot.chainFrom || previousKey) : null,
        audioMode,
        referenceAudioCastIds: audioMode === 'native' ? speakingCastIds : [],
        args: payload
      });
      previousKey = shotKey;
    }
  }
}

console.log(JSON.stringify({ jobs, warnings, total: jobs.length }, null, 1));

function visualPrompt(value) {
  const text = String(value || '')
  if (!text.trim()) return ''
  return text.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^(备注|目的|轴线|起手|落点|反应|转场|调度)[：:]/.test(line))
    .join('\n')
    .trim()
}

function grammarOf(shot) {
  return [
    shot.coverage ? `景别/职能：${shot.coverage}` : '',
    shot.startState ? `起手：${shot.startState}` : '',
    shot.endState ? `落点：${shot.endState}` : '',
    shot.reaction ? `反应：${shot.reaction}` : ''
  ].filter(Boolean).join('；');
}

function viewForShot(shot) {
  const text = [shot.shotSize, shot.camera, shot.movement, shot.coverage, shot.screenplay, shot.video?.prompt, shot.title]
    .filter(Boolean).join(' ');
  if (/背面|背身|后脑|背影|正后方/.test(text)) return 'back';
  if (/侧面|侧身|侧脸|侧拍|侧角|过肩|反打/.test(text)) return 'side';
  if (/特写|近景|中近|头部|面部|脸部/.test(text)) return 'head';
  return 'front';
}

function characterPath(entry, view) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  if (typeof entry !== 'object') return '';
  const order = [view, 'front', 'head', 'side', 'back'];
  for (const key of order) {
    const value = entry[key];
    const file = typeof value === 'string' ? value : value && typeof value === 'object' ? String(value.path || value.file || '') : '';
    if (file) return file.trim();
  }
  return String(entry.path || entry.file || '').trim();
}

function plainAsset(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  if (typeof entry === 'object') return String(entry.path || entry.file || '').trim();
  return '';
}

function firstSource(shot, frame, allFrames, jobs, previousKey) {
  const shotKey = shot.key;
  if (frame.first) {
    if (shot.continuity === 'chain') warnings.push(`${shotKey} 是连镜但已有显式首帧，优先使用该首帧`);
    if (typeof frame.first === 'object') return frame.first;
    return { path: path.resolve(frame.first) };
  }
  if (shot.continuity === 'chain') {
    const fromKey = shot.chainFrom || previousKey;
    const jobId = normalizeJobId(jobs[fromKey]);
    if (jobId) return { from_job: jobId, frame: 'last' };
    const previousLast = allFrames[fromKey]?.last;
    if (previousLast) return typeof previousLast === 'object' ? previousLast : { path: path.resolve(previousLast) };
    warnings.push(`${shotKey} 连镜缺少上一镜（${fromKey || '无'}）的视频任务或尾帧；将退回独立首帧，连续性无保证`);
    if (shot.firstFrame?.existing) warnings.push(`${shotKey} 首帧是素材库相对路径（${shot.firstFrame.existing}），可先导出上一镜尾帧到工作区并写入 assets.frames.${fromKey}.last`);
    return null;
  }
  if (shot.firstFrame?.existing) {
    warnings.push(`${shotKey} 首帧是素材库相对路径（${shot.firstFrame.existing}），需先导出到工作区并写入 assets.frames.${shotKey}.first`);
  }
  if (shot.firstFrame) warnings.push(`${shotKey} 计划了首帧但还没有导出路径`);
  return null;
}

function normalizeJobId(value) {
  if (!value) return null;
  if (typeof value === 'string') return /^j[0-9a-f]{12}$/.test(value) ? value : null;
  const id = String(value.id || value.jobId || value.job || '');
  return /^j[0-9a-f]{12}$/.test(id) ? id : null;
}

async function readArgs() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}