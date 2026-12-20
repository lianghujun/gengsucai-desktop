import fs from 'node:fs';
import path from 'node:path';
import { flattenShots, exitJson, normalizeResolution, requirePlanGate, resolveWorkspacePath, shortHash } from './lib.mjs';
import { chooseStart, normalizeContinuityForShot } from './continuity.mjs';
import { promptGateProblems, scriptAuditGate } from './gates.mjs';
import { projectShot } from './stage.mjs';
import { adaptPromptDocument, isBusinessPrompt, normalizePromptProfile, resolvePromptTags, tagSyntaxForPromptProfile, validateVideoPrompt } from './video-prompt.mjs';
import { collectRequiredReferences, referencePlaceholderProblems } from './prompt-refs.mjs';

const args = await readArgs();
const planPath = path.resolve(args.planPath || 'production.json');
let plan = args.plan;
if (!plan) {
  plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
}
requirePlanGate(planPath, plan);
const scriptGate = scriptAuditGate(plan, args.scriptAuditPath);
if (!scriptGate.ok) exitJson({ ok: false, error: `剧本诊断未通过，不能生成视频：${scriptGate.messages.join('；')}`, gate: scriptGate }, 1);

const assets = args.assets || {};
const characters = assets.characters || {};
const props = assets.props || {};
const scenes = assets.scenes || {};
const REQUIRED_CAST_VIEWS = ['head', 'front', 'side', 'back'];
const MAX_REFERENCES = 12;
const frames = assets.frames && typeof assets.frames === 'object' ? { ...assets.frames } : {};
for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) {
    for (const shot of scene.shots || []) {
      const key = String(shot.key || '');
      if (!key) continue;
      const entry = frames[key] && typeof frames[key] === 'object' ? frames[key] : {};
      const explicitLast = existingFramePath(entry.last);
      const plannedLast = existingFramePath(shot.frames?.last);
      const last = explicitLast || plannedLast || entry.last || shot.frames?.last;
      if (last) frames[key] = { ...entry, last };
    }
  }
}
const outlineIds = args.outlineIds || {};
const requestedShotKeys = new Set((Array.isArray(args.shotKeys) ? args.shotKeys : []).map(value => String(value || '').trim()).filter(Boolean));
const targetShotKeys = flattenShots(plan)
  .filter(({ shot }) => !requestedShotKeys.size || requestedShotKeys.has(String(shot.key)) || requestedShotKeys.has(String(shot.outlineId)))
  .map(({ key }) => key)
  .filter(Boolean);
const promptProblems = promptGateProblems(plan, { shotKeys: targetShotKeys, gatePath: args.promptGatePath });
if (promptProblems.length) {
  exitJson({ ok: false, error: `提示词未通过质量门，不能生成视频：${promptProblems.join('；')}`, gates: { prompt: promptProblems } }, 1);
}
const matchedShotKeys = new Set();
const referenceAudioWithFrames = args.referenceAudioWithFrames === true;
const referenceAudioWithFramesKnown = typeof args.referenceAudioWithFrames === 'boolean';
let warnedReferenceAudioCapability = false;
const castNames = new Map((plan.cast || []).map(item => [String(item.id || ''), String(item.name || item.id || '')]));
const characterCastNames = new Map((plan.cast || []).filter(item => String(item.kind || '') === 'character').map(item => [String(item.id || ''), String(item.name || item.id || '')]));
const quality = ['light', 'medium', 'high', 'max'].includes(args.quality) ? args.quality : 'light';
const resolution = normalizeResolution(args.resolution || plan.resolution);
const planAudioMode = plan.audioMode === 'native' || plan.audioMode === 'post' ? plan.audioMode : '';
const argAudioMode = args.audioMode === 'native' || args.audioMode === 'post'
  ? args.audioMode
  : args.nativeAudio === true ? 'native' : '';
const audioMode = planAudioMode || argAudioMode || 'post';
const promptProfile = normalizePromptProfile(plan.promptProfile, 'generic');
const jobs = [];
const blocked = [];
const warnings = [];
let previousKey = null;

for (const episode of plan.episodes || []) {
  for (const scene of episode.scenes || []) {
    let shotIndexInScene = 0;
    let chainRun = 0;
    for (const shot of scene.shots || []) {
      const shotKey = shot.key;
      const continuity = normalizeContinuityForShot(shot, shotIndexInScene);
      const shotIndex = shotIndexInScene;
      shotIndexInScene += 1;
      const wantedKey = String(shotKey);
      const wantedId = String(shot.outlineId);
      const wanted = !requestedShotKeys.size || requestedShotKeys.has(wantedKey) || requestedShotKeys.has(wantedId);
      if (requestedShotKeys.has(wantedKey)) matchedShotKeys.add(wantedKey);
      if (requestedShotKeys.has(wantedId)) matchedShotKeys.add(wantedId);
      if (!wanted) {
        chainRun = continuity === 'chain' ? chainRun + 1 : 0;
        previousKey = shotKey;
        continue;
      }
      const seconds = Math.min(15, Math.max(2, Number(shot.durationSec) || 5));
      const finalPrompt = String(shot.video?.prompt || '').trim();
      if (!finalPrompt) { warnings.push(`${shotKey} 没有视频提示词，已跳过`); previousKey = shotKey; continue; }
      const dialogueTexts = (Array.isArray(shot.dialogue) ? shot.dialogue : [])
        .map(line => String(line.text || '').trim())
        .filter(Boolean);
      if (audioMode === 'native' && !dialogueTexts.length) warnings.push(`${shotKey} native 模式没有台词；环境声与是否保留背景人声由 plan.audio/shot.foley 与提示词决定`);
      if (planAudioMode && argAudioMode && planAudioMode !== argAudioMode) {
        warnings.push(`${shotKey} 项目已设置 audioMode=${planAudioMode}，忽略传入的 audioMode=${argAudioMode}`);
      }

      const speakingCastIds = Array.from(new Set((Array.isArray(shot.dialogue) ? shot.dialogue : [])
        .filter(line => String(line.text || '').trim())
        .map(line => String(line.castId || '').trim())
        .filter(Boolean)));
      const voiceBindings = audioMode === 'native'
        ? speakingCastIds.map((castId, index) => ({
            castId,
            name: castNames.get(castId) || castId,
            audioIndex: index + 1,
            tag: `<Audio ${index + 1}>`
          }))
        : [];

      const media = {};
      const references = [];
      const referenceInfos = [];
      const seen = new Set();
      const view = viewForShot(shot);
      const businessPrompt = isBusinessPrompt(finalPrompt);
      const strictRefs = promptProfile === 'freevideo-h3' || businessPrompt;
      const requiredRefs = strictRefs
        ? collectRequiredReferences(plan, scene, shot, { promptProfile, audioMode, shotIndex })
        : [];
      const requiredCastIds = strictRefs
        ? requiredRefs.filter(item => item.role === 'cast').map(item => String(item.castId || '')).filter(Boolean)
        : null;
      const requiredPropIds = strictRefs
        ? new Set(requiredRefs.filter(item => item.role === 'prop').map(item => String(item.castId || '')).filter(Boolean))
        : null;
      const fromKey = String(shot.chainFrom || previousKey || '');
      const previousLast = existingFramePath(frames[fromKey]?.last);
      const usesReferenceAudio = audioMode === 'native' && speakingCastIds.length > 0;
      if (continuity === 'chain' && previousLast && usesReferenceAudio && !referenceAudioWithFramesKnown && !warnedReferenceAudioCapability) {
        warnings.push('未传 referenceAudioWithFrames，已按 false 处理（音色参考不与首帧同用）；先 media_route_list 查通道 capabilities，再按实际值传入');
        warnedReferenceAudioCapability = true;
      }
      const start = chooseStart({
        continuity,
        previousLast,
        audioMode,
        referenceAudio: usesReferenceAudio,
        referenceAudioWithFrames,
        fromKey,
        chainCompounded: continuity === 'chain' && chainRun >= 1
      });
      chainRun = start.mode === 'chain-first' ? chainRun + 1 : 0;
      const missing = [];

      const addRef = (file, label, kind = 'ref', refView = '', target = '', spokenName = '') => {
        const abs = plainPath(file);
        if (!abs || seen.has(abs)) return;
        if (references.length >= MAX_REFERENCES) {
          warnings.push(`${shotKey} 参考图超过 ${MAX_REFERENCES} 张，已丢弃「${label}」（优先级：场景 > 主要角色 > 次要角色 > 道具）`);
          return;
        }
        if (!fs.existsSync(abs)) {
          warnings.push(`${shotKey} 参考文件不存在：${abs}`);
          return;
        }
        seen.add(abs);
        const role = kind === 'scene' ? 'scene' : kind === 'cast' ? 'identity' : kind === 'prop' ? 'prop' : kind === 'frame' ? 'continuity' : 'reference';
        references.push({ path: abs, kind: 'image', role, ...(target ? { target } : {}), ...(label ? { name: label } : {}) });
        referenceInfos.push({ name: spokenName || label, label, kind, view: kind === 'cast' ? refView : '' });
      };

      // 背景图与人物参考是视频生成的硬输入；首帧只是连续性手段，不能替代它们。
      const sceneFile = sceneReference(scene, shot);
      const sceneCastId = String(scene?.sceneCastId || (shot.video?.references || []).find(ref => String(ref?.kind || '') === 'scene' && ref?.castId)?.castId || '');
      const sceneName = castNames.get(sceneCastId) || '场景空间与陈设';
      if (sceneFile) addRef(sceneFile, '场景空间与陈设', 'scene', '', sceneCastId, sceneName);
      else missing.push(`缺少场景定场图（${scene?.key || '?'}）`);

      const projection = scene?.stage ? projectShot(scene, shot, Object.fromEntries(castNames), shotIndex) : null;
      const visibleCastIds = projection?.camera && projection?.state
        ? new Set((projection.visible || []).filter(row => String(row.ref || '').startsWith('cast:')).map(row => String(row.ref).slice(5)))
        : null;
      const castIds = strictRefs ? requiredCastIds : collectCastIds(shot, characterCastNames, { visibleIds: visibleCastIds });
      for (const castId of castIds) {
        const entry = characters[castId];
        const missingViews = missingCharacterViews(entry);
        if (missingViews.length) {
          missing.push(`角色「${castNames.get(castId) || castId}」四视图不齐（缺 ${missingViews.join('、')}）`);
          continue;
        }
        const file = characterPath(entry, view);
        if (file && fs.existsSync(plainPath(file))) addRef(file, `人物「${castNames.get(castId) || castId}」`, 'cast', view, castId, castNames.get(castId) || castId);
        else missing.push(`缺少人物参考图（${castNames.get(castId) || castId}）`);
      }
      const propIds = strictRefs
        ? [...requiredPropIds]
        : (shot.video?.references || []).filter(ref => String(ref?.kind || '') === 'prop').map(ref => String(ref.castId || '')).filter(Boolean);
      for (const castId of propIds) {
        const file = plainAsset(props[castId]);
        if (file && fs.existsSync(plainPath(file))) addRef(file, `道具「${castNames.get(castId) || castId}」`, 'prop', '', castId, castNames.get(castId) || castId);
        else warnings.push(`${shotKey} 缺少道具参考图：${castNames.get(castId) || castId}`);
      }
      for (const ref of shot.video?.references || []) {
        if (String(ref?.kind || '') !== 'frame') continue;
        const entry = ref.shotKey ? frames[String(ref.shotKey)] : null;
        const picked = ref.frame === 'first' ? entry?.first : entry?.last;
        const file = existingFramePath(picked) || existingFramePath(ref.path || ref.file);
        if (file) addRef(file, `画面参考「${ref.shotKey || '帧'}」`, 'frame', '', String(ref.shotKey || ''));
        else warnings.push(`${shotKey} 缺少帧参考：${ref.shotKey || ref.path || ref.file || '未写来源'}`);
      }

      if (start.firstPath) {
        media.first = { path: start.firstPath };
      }
      if (start.referencePreviousLast && previousLast) {
        addRef(previousLast, '上一镜尾帧（空间锚点）', 'frame', '', fromKey);
      }
      const keyframeSource = Array.isArray(shot.keyframes)
        ? shot.keyframes
        : (Array.isArray(assets.keyframes?.[shotKey]) ? assets.keyframes[shotKey] : []);
      const middle = keyframeSource
        .map(item => {
          const atMs = Number(item?.tsMs ?? item?.atMs);
          const file = existingFramePath(item?.path || item?.file || item?.rel);
          return file && Number.isFinite(atMs) && atMs > 0 ? { path: file, at: atMs / 1000 } : null;
        })
        .filter(Boolean);
      if (keyframeSource.length) {
        const kfFirst = start.firstPath || existingFramePath(shot.frames?.first) || existingFramePath(frames[shotKey]?.first);
        const kfLast = existingFramePath(shot.frames?.last) || existingFramePath(frames[shotKey]?.last);
        if (middle.length && kfFirst && kfLast) {
          if (!media.first) media.first = { path: kfFirst };
          media.last = { path: kfLast };
          media.middle = middle;
        } else {
          warnings.push(`${shotKey} 已忽略关键帧：中途关键帧需要同时有首帧和尾帧及时间点（当前${!kfFirst ? '缺首帧' : !kfLast ? '缺尾帧' : '时间点无效'}）`);
        }
      }
      if (start.mode === 'chain-new' || start.mode === 'match-new') {
        warnings.push(`${shotKey} ${start.reason}`);
      }
      if (start.mode === 'chain-reference' && /连续接龙/.test(start.reason)) {
        warnings.push(`${shotKey} ${start.reason}`);
      }
      if (references.length) media.references = references;

      if (strictRefs) {
        const refProblems = referencePlaceholderProblems(finalPrompt, requiredRefs, { cast: plan.cast || [], dialogueLines: shot.dialogue || [] });
        if (refProblems.mode === 'doc') {
          for (const item of refProblems.missing) missing.push(`缺少必写标签 ${item}`);
          for (const item of refProblems.unknown) missing.push(`标签 ${item} 没有对应的实际参考绑定`);
          for (const reason of refProblems.broken || []) missing.push(`标签失效：${reason}`);
        } else {
          for (const placeholder of refProblems.missing) missing.push(`缺少参考占位 ${placeholder}`);
          for (const placeholder of refProblems.unknown) missing.push(`占位 ${placeholder} 没有对应的实际参考绑定`);
        }
      }
      if (missing.length) {
        blocked.push({ shotKey, continuity, startMode: start.mode, missing });
        warnings.push(`${shotKey} 已阻断：${missing.join('；')}。视频生成必须带角色参考图和背景图，${businessPrompt ? '并按 [必写标签] 在业务提示词里引用' : '并按参考占位同名写在终稿里'}。`);
        previousKey = shotKey;
        continue;
      }
      const startIndex = 1 + (media.first ? 1 : 0) + (media.last ? 1 : 0);
      const adapted = businessPrompt
        ? adaptPromptDocument(finalPrompt, {
            profile: promptProfile,
            audioMode,
            cast: plan.cast || [],
            dialogueLines: shot.dialogue || [],
            refs: referenceInfos,
            audioBindings: voiceBindings,
            tagSyntax: tagSyntaxForPromptProfile(promptProfile),
            startIndex
          })
        : resolvePromptTags(finalPrompt, {
            refs: referenceInfos,
            audioBindings: voiceBindings,
            tagSyntax: tagSyntaxForPromptProfile(promptProfile),
            startIndex
          });
      const prompt = adapted.prompt;
      const validation = validateVideoPrompt(prompt, {
        profile: promptProfile,
        audioMode,
        dialogueLines: shot.dialogue || [],
        requireAudioMode: true
      });
      const promptIssues = [...adapted.errors, ...validation.errors];
      if (promptIssues.length) {
        const reasons = [...new Set(promptIssues)];
        blocked.push({ shotKey, continuity, startMode: start.mode, missing: reasons });
        warnings.push(`${shotKey} 提示词未通过终稿校验：${reasons.join('；')}`);
        previousKey = shotKey;
        continue;
      }
      for (const warning of [...adapted.warnings, ...validation.warnings]) {
        if (warning) warnings.push(`${shotKey} ${warning}`);
      }

      const payload = {
        prompt,
        aspect: plan.aspectRatio || '16:9',
        resolution,
        seconds,
        quality,
        wait: 25,
        label: shotKey,
        metadata: { shotKey, project: plan.title || '', audioMode, startMode: start.mode }
      };
      if (audioMode === 'native' && speakingCastIds.length) payload.referenceAudioCastIds = speakingCastIds;
      if (Object.keys(media).length) payload.media = media;
      payload.ref = `gs-${shortHash(JSON.stringify({ shotKey, prompt: payload.prompt, aspect: payload.aspect, resolution, seconds, audioMode, startMode: start.mode, first: media.first || null, refs: audioMode === 'native' ? speakingCastIds : [] }))}`;

      jobs.push({
        shotKey,
        outlineId: outlineIds[shotKey] ?? shot.outlineId ?? null,
        sceneKey: scene.key,
        episodeKey: episode.key,
        continuity,
        startMode: start.mode,
        startReason: start.reason,
        chainFrom: start.mode === 'chain-first' ? fromKey : null,
        audioMode,
        referenceAudioCastIds: audioMode === 'native' ? speakingCastIds : [],
        voiceBindings,
        args: payload
      });
      previousKey = shotKey;
    }
  }
}

for (const key of requestedShotKeys) {
  if (![...matchedShotKeys].some(matched => matched === key)) warnings.push(`shotKeys 中的镜头不存在：${key}`);
}
console.log(JSON.stringify({ jobs, blocked, warnings, total: jobs.length }, null, 1));

function viewForShot(shot) {
  const explicit = String(shot.video?.referenceView || '').trim();
  if (['head', 'front', 'side', 'back'].includes(explicit)) return explicit;
  const size = `${shot.coverage || ''} ${shot.shotSize || ''} ${shot.video?.shotSize || ''}`;
  return /特写|近景|中近景/.test(size) ? 'head' : 'front';
}

function sceneReference(scene, shot) {
  const sceneId = String(scene?.sceneCastId || '');
  if (sceneId) {
    const file = plainAsset(scenes[sceneId]);
    if (file && fs.existsSync(plainPath(file))) return file;
  }
  for (const ref of shot.video?.references || []) {
    if (String(ref.kind || '') !== 'scene') continue;
    const file = plainAsset(scenes[String(ref.castId || '')]);
    if (file && fs.existsSync(plainPath(file))) return file;
  }
  return '';
}

function collectFieldMentionCastIds(shot, castNameMap = new Map()) {
  const out = new Set();
  const scan = value => {
    if (value == null) return;
    const raw = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (!raw) return;
    for (const [id, name] of castNameMap) {
      if (name && raw.includes(name)) out.add(id);
    }
  };
  for (const key of ['blocking', 'facing', 'eyeline', 'interaction', 'action', 'startState', 'endState', 'reaction', 'dialogueAction']) {
    scan(shot?.[key]);
  }
  for (const action of shot?.actions || []) {
    if (action?.castId && castNameMap.has(String(action.castId))) out.add(String(action.castId));
    scan(action?.action);
  }
  for (const action of shot?.direction?.actions || []) {
    if (action?.castId && castNameMap.has(String(action.castId))) out.add(String(action.castId));
    scan(action?.action);
  }
  for (const line of shot?.dialogue || []) {
    if (line?.castId && castNameMap.has(String(line.castId))) out.add(String(line.castId));
    scan(line?.speaker);
  }
  return out;
}

function collectCastIds(shot, castNameMap = new Map(), context = {}) {
  const ids = new Set();
  const add = value => {
    const id = String(value || '').trim();
    if (id) ids.add(id);
  };
  const visibleIds = context.visibleIds instanceof Set ? context.visibleIds : null;
  const fieldMentions = collectFieldMentionCastIds(shot, castNameMap);
  for (const line of shot.dialogue || []) add(line.castId);
  for (const action of shot.actions || []) add(action.castId);
  for (const action of shot.direction?.actions || []) add(action.castId);
  for (const key of Object.keys(shot.state?.start || {})) {
    const id = String(key).replace(/^cast:/, '');
    if (!castNameMap.has(id)) continue;
    if (visibleIds && !visibleIds.has(id)) continue;
    if (fieldMentions.size && !fieldMentions.has(id)) continue;
    add(id);
  }
  for (const ref of shot.video?.references || []) {
    if (String(ref.kind || '') === 'cast') add(ref.castId);
  }
  for (const id of fieldMentions) {
    if (castNameMap.has(id)) add(id);
  }
  return [...ids];
}

function characterViewFile(entry, view) {
  if (!entry || typeof entry !== 'object') return '';
  const value = entry[view];
  return typeof value === 'string'
    ? value.trim()
    : value && typeof value === 'object' ? String(value.path || value.file || '').trim() : '';
}

function missingCharacterViews(entry) {
  return REQUIRED_CAST_VIEWS.filter(view => !characterViewFile(entry, view));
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

function plainPath(value) {
  if (value && typeof value === 'object') return plainPath(value.path || value.file || '');
  const raw = String(value || '').trim();
  return raw ? resolveWorkspacePath(raw) : '';
}

function existingFramePath(value) {
  const abs = plainPath(value);
  return abs && fs.existsSync(abs) ? abs : '';
}

async function readArgs() {
  process.stdin.setEncoding('utf8');
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}