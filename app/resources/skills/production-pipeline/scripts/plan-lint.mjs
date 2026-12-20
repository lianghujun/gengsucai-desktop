import fs from 'node:fs';
import path from 'node:path';
import { RESOLUTIONS, normalizeResolution, updateRunState } from './lib.mjs';
import { isPlainObject, normalizeCamera, normalizeShotState, normalizeStage, sceneConflicts, stageLint } from './stage.mjs';

const args = await readArgs();

function wavSeconds(fp) {
  try {
    const b = fs.readFileSync(fp);
    if (b.toString('ascii', 0, 4) !== 'RIFF') return null;
    let off = 12;
    let fmt = null;
    while (off + 8 <= b.length) {
      const id = b.toString('ascii', off, off + 4);
      const size = b.readUInt32LE(off + 4);
      if (id === 'fmt ') fmt = { ch: b.readUInt16LE(off + 10), rate: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
      if (id === 'data') return fmt ? size / (fmt.rate * fmt.ch * (fmt.bits / 8)) : null;
      off += 8 + size + (size % 2);
    }
  } catch {}
  return null;
}

function countChars(text) {
  return String(text || '').replace(/[\s，。！？、；：“”‘’（）…—·,.!?;:'"()\-]/g, '').length;
}

// 未配音时的台词估算，与技能「剧本创作」的 references/methods/07-shot-duration.md 的系数一致。
function pauseSeconds(text) {
  const value = String(text || '');
  const short = (value.match(/[，、；：,;:]/g) || []).length;
  const long = (value.match(/[。！？…—.!?]/g) || []).length;
  return short * 0.2 + long * 0.3;
}

let plan = args.plan;
if (!plan) {
  const planPath = path.resolve(args.planPath || 'production.json');
  if (!fs.existsSync(planPath)) {
    console.log(JSON.stringify({ ok: false, errors: [`计划不存在：${planPath}`], warnings: [] }));
    process.exit(1);
  }
  plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
}

const anyStage = (plan.episodes || []).some(episode => (episode?.scenes || []).some(scene => normalizeStage(scene?.stage)));

const errors = [];
const warnings = [];
const cast = new Map();
const keys = new Set();
const stats = { episodes: 0, scenes: 0, shots: 0, lines: 0, totalDurationSec: 0, highCostShots: 0 };
const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'];
const PRODUCTION_COSTS = ['low', 'medium', 'high'];
const PRODUCTION_FLAGS = ['crowd', 'vfx', 'stunt', 'aerial', 'special-equipment', 'location-change', 'animal', 'child'];
const CONTINUITY = ['cut', 'chain', 'match'];
const CAST_KINDS = ['character', 'prop', 'scene'];

function shotCastIds(shot) {
  const ids = new Set();
  const add = value => {
    const id = String(value || '').replace(/^cast:/, '').trim();
    if (id && cast.get(id)?.kind === 'character') ids.add(id);
  };
  for (const line of shot.dialogue || []) add(line?.castId);
  for (const action of shot.actions || []) add(action?.castId);
  for (const action of shot.direction?.actions || []) add(action?.castId);
  for (const ref of shot.video?.references || []) if (String(ref?.kind || '') === 'cast') add(ref.castId);
  for (const key of Object.keys(shot.state?.start || {})) add(key);
  return [...ids];
}

if (plan.version !== 1) errors.push('version 必须为 1');
if (plan.aspectRatio && !ASPECTS.includes(String(plan.aspectRatio))) errors.push(`画幅不受支持：${plan.aspectRatio}`);
if (plan.resolution && !RESOLUTIONS.includes(normalizeResolution(String(plan.resolution), ''))) errors.push(`分辨率不受支持：${plan.resolution}`);
if (!Array.isArray(plan.cast) || !plan.cast.length) errors.push('cast 不能为空');
for (const item of plan.cast || []) {
  const id = String(item.id || '');
  if (!id) { errors.push('cast 存在空 id'); continue; }
  if (cast.has(id)) errors.push(`cast id 重复：${id}`);
  const kind = item.kind || (String(id).startsWith('s') ? 'scene' : 'character');
  if (!CAST_KINDS.includes(kind)) errors.push(`角色 ${id} 的 kind 不受支持：${kind}`);
  if (item.voiceSpec != null && (typeof item.voiceSpec !== 'object' || Array.isArray(item.voiceSpec))) {
    errors.push(`角色 ${item.name || id} 的 voiceSpec 必须是对象`);
  }
  cast.set(id, { ...item, kind });
}

const shotKeys = [];
const dialogueIds = new Map();
let previousShot = null;
let previousScene = null;

for (const episode of plan.episodes || []) {
  stats.episodes += 1;
  checkKey(episode.key, 'episode');
  for (const scene of episode.scenes || []) {
    stats.scenes += 1;
    checkKey(scene.key, 'scene');
    const sceneRef = scene.sceneCastId;
    if (sceneRef && !cast.has(sceneRef)) errors.push(`场次 ${scene.key} 的 sceneCastId 未定义：${sceneRef}`);
    if (sceneRef && cast.get(sceneRef)?.kind !== 'scene') errors.push(`sceneCastId 必须指向 kind=scene 的角色：${sceneRef}`);
    const tempo = String(scene.tempo || '');
    if (tempo && !['fast', 'medium', 'slow'].includes(tempo)) errors.push(`场次 ${scene.key} 的 tempo 只能是 fast/medium/slow`);
    if (!String(scene.tone || '').trim()) warnings.push(`场次 ${scene.key} 缺少 tone；先写清这场的热度、情绪与画面能量，再排分镜`);
    if (!tempo) warnings.push(`场次 ${scene.key} 缺少 tempo；快/中/慢决定镜头长度与切点`);
    const directing = scene.directing;
    if (directing == null) {
      warnings.push(`场次 ${scene.key} 缺少 directing；补 intent/approach/rejected 与 hooks.image/hooks.sound`);
    } else if (typeof directing !== 'object' || Array.isArray(directing)) {
      errors.push(`场次 ${scene.key} 的 directing 必须是对象`);
    } else {
      const invalid = [];
      for (const field of ['intent', 'approach', 'rejected']) {
        const value = directing[field];
        if (typeof value !== 'string' || !value.trim()) invalid.push(field);
      }
      const hooks = directing.hooks;
      if (hooks == null || typeof hooks !== 'object' || Array.isArray(hooks)) {
        errors.push(`场次 ${scene.key} 的 directing.hooks 必须是对象`);
      } else {
        for (const field of ['image', 'sound']) {
          const value = hooks[field];
          if (typeof value !== 'string' || !value.trim()) invalid.push(`hooks.${field}`);
        }
      }
      if (invalid.length) errors.push(`场次 ${scene.key} 的 directing 字段缺失、为空或类型错误：${invalid.join('、')}`);
    }
    if (scene.look != null && (typeof scene.look !== 'object' || Array.isArray(scene.look))) errors.push(`场次 ${scene.key} 的 look 必须是对象`);
    if (scene.look && typeof scene.look === 'object') {
      const missing = ['palette', 'keyLight'].filter(key => !String(scene.look[key] || '').trim());
      if (missing.length) warnings.push(`场次 ${scene.key} 的 look 缺少 ${missing.join('/')}；先定主色与主光再拆镜`);
      const recommended = ['fill', 'colorTemp', 'contrast', 'grade'].filter(key => !String(scene.look[key] || '').trim());
      if (recommended.length) warnings.push(`场次 ${scene.key} 的 look 没写 ${recommended.join('/')}；补光比、色温、对比与调色方向`);
    }
    if (scene.sound != null && (typeof scene.sound !== 'object' || Array.isArray(scene.sound))) errors.push(`场次 ${scene.key} 的 sound 必须是对象`);
    if (scene.sound && typeof scene.sound === 'object') {
      const cues = Array.isArray(scene.sound.cues) ? scene.sound.cues : [];
      for (const cue of cues) {
        if (!String(cue?.id || '').trim()) warnings.push(`场次 ${scene.key} 有声音提示缺少编号；按 S01、S02 编号`);
        if (!String(cue?.sound || '').trim()) warnings.push(`场次 ${scene.key} 的声点 ${cue?.id || '?'} 缺少声音描述`);
        if (!cue?.trigger || typeof cue.trigger !== 'object') warnings.push(`场次 ${scene.key} 的声点 ${cue?.id || '?'} 缺少可核对触发点`);
      }
    }
    if (scene.wardrobe != null && (typeof scene.wardrobe !== 'object' || Array.isArray(scene.wardrobe))) errors.push(`场次 ${scene.key} 的 wardrobe 必须是对象（castId 到本场服装）`);
    if (scene.space != null && (typeof scene.space !== 'object' || Array.isArray(scene.space))) errors.push(`场次 ${scene.key} 的 space 必须是对象`);
    const stage = normalizeStage(scene.stage);
    if (scene.stage != null && !stage) errors.push(`场次 ${scene.key} 的 stage 无效；至少写 entities/landmarks/axis/light 之一并保证坐标合法`);
    if (anyStage && !stage) errors.push(`场次 ${scene.key} 缺少舞台 stage；先定坐标、地标、轴线与主光，再写镜头 camera/state`);
    if (stage) {
      if (!stage.axis) errors.push(`场次 ${scene.key} 的 stage 缺少轴线 axis`);
      if (!stage.light) errors.push(`场次 ${scene.key} 的 stage 缺少主光 light`);
      if (!stage.entities.length) errors.push(`场次 ${scene.key} 的 stage 缺少角色初始坐标 entities`);
    }
    const sceneShots = Array.isArray(scene.shots) ? scene.shots : [];
    if (sceneShots.length && (!String(scene.entry || '').trim() || !String(scene.exit || '').trim())) {
      warnings.push(`场次 ${scene.key} 缺少 entry/exit；写清从哪一拍进、哪一拍出，晚进早出`);
    }
    for (let shotIndex = 0; shotIndex < sceneShots.length; shotIndex += 1) {
      const shot = sceneShots[shotIndex];
      stats.shots += 1;
      checkKey(shot.key, 'shot');
      shotKeys.push(shot.key);
      const camera = normalizeCamera(shot.camera);
      const shotState = normalizeShotState(shot.state);
      if (anyStage || stage) {
        if (!camera) errors.push(`镜头 ${shot.key} 缺少 camera（机位坐标、aim、height、axisSide）`);
        else {
          if (!camera.aim) errors.push(`镜头 ${shot.key} 的 camera 缺少 aim（对准角色/地标或 yaw）`);
          if (stage?.axis && !camera.axisSide) errors.push(`镜头 ${shot.key} 的 camera 缺少 axisSide（按 stage.axis 标 A/B 侧）`);
        }
        if (!isPlainObject(shot.state) || !isPlainObject(shot.state.start) || !isPlainObject(shot.state.end)) {
          errors.push(`镜头 ${shot.key} 缺少 state.start/state.end；每镜写全首末帧状态`);
        } else if (!shotState) {
          errors.push(`镜头 ${shot.key} 的 state 无效；start/end 写 {角色引用:{at:{x,y},facing,h}}`);
        }
      }
      const rawProps = isPlainObject(shot.state?.props) ? shot.state.props : null;
      if (shot.state?.props != null && !isPlainObject(shot.state.props)) {
        errors.push(`镜头 ${shot.key} 的 state.props 必须是对象（道具引用到起止状态）`);
      }
      if (rawProps) {
        for (const [rawKey, entry] of Object.entries(rawProps)) {
          const propId = String(rawKey).replace(/^cast:/, '').trim();
          const role = cast.get(propId);
          if (!role) errors.push(`镜头 ${shot.key} 的 state.props 引用未定义角色：${rawKey}`);
          else if (role.kind !== 'prop') errors.push(`镜头 ${shot.key} 的 state.props 必须指向 kind=prop 的角色：${rawKey}`);
          if (isPlainObject(entry)) {
            for (const field of ['holder', 'holderEnd']) {
              const holderId = String(entry[field] || '').replace(/^cast:/, '').trim();
              if (!holderId) continue;
              const holderRole = cast.get(holderId);
              if (!holderRole) errors.push(`镜头 ${shot.key} 的道具 ${rawKey} ${field} 引用未定义角色：${entry[field]}`);
              else if (holderRole.kind !== 'character') errors.push(`镜头 ${shot.key} 的道具 ${rawKey} ${field} 必须指向人物：${entry[field]}`);
            }
          }
        }
      }
      const seconds = Number(shot.durationSec);
      if (!Number.isFinite(seconds) || seconds < 2) errors.push(`镜头 ${shot.key} 时长必须 ≥2 秒（生成通道最短档）`);
      if (seconds > 15) errors.push(`镜头 ${shot.key} 时长 ${seconds}s 超过单镜上限 15s，请拆镜`);
      stats.totalDurationSec += Number.isFinite(seconds) ? seconds : 0;

      const dialogueLines = (Array.isArray(shot.dialogue) ? shot.dialogue : []).filter(line => String(line?.text || '').trim());
      const hasDurationBasis = Number(shot.actionSec) > 0 || Boolean(String(shot.durationNote || '').trim());
      let speechEndSec = 0;
      const mergedSec = wavSeconds(path.resolve('audio', shot.key, `${shot.key}.wav`));
      if (mergedSec) speechEndSec = mergedSec;
      else if (dialogueLines.length) {
        for (const line of dialogueLines) {
          const one = wavSeconds(path.resolve('audio', shot.key, `${line.id}.wav`));
          if (one) speechEndSec = Math.max(speechEndSec, (Number(line.startMs) || 0) / 1000 + one);
        }
      }
      if (speechEndSec > 0 && Number.isFinite(seconds)) {
        const need = speechEndSec + 0.3;
        if (need - seconds > 2) errors.push(`镜头 ${shot.key} 配音需要 ${need.toFixed(2)}s，现设 ${seconds}s 会切掉尾音；按 WAV 加长到 ≥${need.toFixed(2)}s`);
        else if (need - seconds > 0.3) warnings.push(`镜头 ${shot.key} 配音需要 ${need.toFixed(2)}s，现设 ${seconds}s 偏短，可能切尾音`);
        else if (seconds - need > 2 && !hasDurationBasis) warnings.push(`镜头 ${shot.key} 现设 ${seconds}s，比配音 ${need.toFixed(2)}s 空出 ${(seconds - need).toFixed(1)}s；补 actionSec/durationNote 或收紧时长`);
      } else if (dialogueLines.length && Number.isFinite(seconds)) {
        // 未配音：按台词内容估算，防止先写长秒数再让画面去填。
        const chars = dialogueLines.reduce((sum, line) => sum + countChars(line.text), 0);
        const pauses = dialogueLines.reduce((sum, line) => sum + pauseSeconds(line.text), 0);
        const need = Math.max(0.6 + chars / 4.3 + pauses, Number(shot.actionSec) || 0);
        const pad = seconds - need;
        const noted = Boolean(String(shot.durationNote || '').trim());
        if (pad > 1.5 && !noted) errors.push(`镜头 ${shot.key} 现设 ${seconds}s，台词按 ${chars} 字只需 ${need.toFixed(2)}s，多出 ${pad.toFixed(1)}s；收紧时长，或写 actionSec/durationNote 说明动作需要`);
        else if (pad > 0.8) warnings.push(`镜头 ${shot.key} 现设 ${seconds}s，台词估算只需 ${need.toFixed(2)}s，多出 ${pad.toFixed(1)}s；${noted ? '已写 durationNote，确认总和可独立算出秒数' : '确认画面有动作支撑，否则收紧'}`);
        else if (pad < -0.5) warnings.push(`镜头 ${shot.key} 台词估算需要 ${need.toFixed(2)}s，现设 ${seconds}s 偏短，可能切尾音；配音后用 WAV 复核`);
      }
      if (!dialogueLines.length && seconds > 4 && !hasDurationBasis) {
        warnings.push(`镜头 ${shot.key} 无台词却写了 ${seconds}s，且没有 actionSec/durationNote；补一句可核对的时长依据`);
      }

      const continuity = shot.continuity ? String(shot.continuity) : 'cut';
      if (!CONTINUITY.includes(continuity)) errors.push(`镜头 ${shot.key} continuity 不受支持：${continuity}`);
      if (continuity === 'chain') {
        if (!previousShot) errors.push(`镜头 ${shot.key} 是连镜，但前面没有镜头；请改用 cut 或 match`);
        else if (previousShot.sceneKey !== scene.key) warnings.push(`镜头 ${shot.key} 的连镜跨越场次，确认是有意的匹配剪辑`);
      }
      if (shot.chainFrom && (!shotKeys.includes(String(shot.chainFrom)) || String(shot.chainFrom) === String(shot.key))) {
        errors.push(`镜头 ${shot.key} 的 chainFrom 必须指向更早的镜头：${shot.chainFrom}`);
      }
      if (shot.firstFrame != null || shot.lastFrame != null) {
        warnings.push(`镜头 ${shot.key} 仍带已废弃的 firstFrame/lastFrame 预生成设定；首尾帧改为结果自动截取，重跑 plan-build 生成 frames`);
      }
      if (shot.frames != null) {
        if (typeof shot.frames !== 'object' || Array.isArray(shot.frames)) errors.push(`镜头 ${shot.key} 的 frames 必须是对象`);
        else for (const [slot, label] of [['first', '首'], ['last', '尾']]) {
          if (shot.frames[slot] != null && !String(shot.frames[slot]).trim()) errors.push(`镜头 ${shot.key} ${label}帧路径为空`);
        }
      }

      const production = shot.production;
      if (production != null) {
        if (typeof production !== 'object' || Array.isArray(production)) {
          errors.push(`镜头 ${shot.key} 的 production 必须是对象`);
        } else {
          if (production.cost != null && !PRODUCTION_COSTS.includes(String(production.cost))) {
            errors.push(`镜头 ${shot.key} 的 production.cost 只能是 ${PRODUCTION_COSTS.join('/')}`);
          }
          if (production.flags != null) {
            if (!Array.isArray(production.flags)) errors.push(`镜头 ${shot.key} 的 production.flags 必须是数组`);
            else for (const flag of production.flags) {
              if (!PRODUCTION_FLAGS.includes(String(flag))) errors.push(`镜头 ${shot.key} 的 production.flags 含未知标记：${flag}`);
            }
          }
          if (production.cost === 'high' && !String(production.note || '').trim()) {
            warnings.push(`镜头 ${shot.key} 标为高成本，但没有 production.note 说明叙事理由`);
          }
        }
      }
      if (production?.cost === 'high') stats.highCostShots += 1;
      for (const field of ['lens', 'composition']) {
        if (shot[field] != null && typeof shot[field] !== 'string') errors.push(`镜头 ${shot.key} 的 ${field} 必须是字符串`);
      }
      if (shot.negatives != null && typeof shot.negatives !== 'string' && !Array.isArray(shot.negatives)) {
        errors.push(`镜头 ${shot.key} 的 negatives 必须是字符串或数组`);
      }

      const timedLines = [];
      for (const line of shot.dialogue || []) {
        stats.lines += 1;
        const lineId = String(line.id || '');
        if (!lineId) errors.push(`镜头 ${shot.key} 有台词缺 id；请用 <shotKey>-<序号>`);
        else if (dialogueIds.has(lineId)) errors.push(`台词 id 重复：${lineId}（镜头 ${dialogueIds.get(lineId)} 与 ${shot.key}）`);
        else dialogueIds.set(lineId, shot.key);
        const role = cast.get(String(line.castId || ''));
        if (!role) errors.push(`台词 ${line.id || '?'} 的角色未定义：${line.castId}`);
        else if (role.kind !== 'character') errors.push(`台词 ${line.id || '?'} 的 castId 不是人物：${line.castId}`);
        if (!String(line.text || '').trim()) errors.push(`台词 ${line.id || '?'} 文本为空`);
        const startMs = line.startMs == null ? null : Number(line.startMs);
        if (startMs != null) {
          if (!Number.isFinite(startMs) || startMs < 0) errors.push(`台词 ${line.id || '?'} 的 startMs 必须是非负毫秒`);
          else if (Number.isFinite(seconds) && startMs / 1000 >= seconds) errors.push(`台词 ${line.id || '?'} 的起点 ${startMs}ms 超过镜头 ${seconds}s`);
        }
        const wavSec = wavSeconds(path.resolve('audio', shot.key, `${line.id}.wav`));
        timedLines.push({ id: lineId, start: startMs == null ? null : startMs / 1000, sec: wavSec });
      }
      if ((shot.dialogue || []).length && (shot.dialogue || []).every(line => line.startMs == null)) {
        warnings.push(`镜头 ${shot.key} 的台词没有 startMs；后配模式无法把声音对齐到开口时刻`);
      }
      if (timedLines.length > 1 && timedLines.every(line => Number.isFinite(line.start) && Number.isFinite(line.sec))) {
        const sorted = [...timedLines].sort((a, b) => a.start - b.start);
        for (let i = 1; i < sorted.length; i += 1) {
          if (sorted[i].start < sorted[i - 1].start + sorted[i - 1].sec) warnings.push(`镜头 ${shot.key} 的台词 ${sorted[i].id || '?'} 与上一句时间重叠；按开口顺序重排 startMs`);
        }
      }
      if ((shot.dialogue || []).length && !String(shot.screenplay || '').trim()) {
        errors.push(`镜头 ${shot.key} 缺少 screenplay；应用镜头剧本将没有台词`);
      }

      const castIds = shotCastIds(shot);
      const needsSpace = castIds.length >= 2 || ((shot.dialogue || []).length > 0 && castIds.length > 0);
      const strictSpatial = anyStage || !!stage;
      if (strictSpatial && castIds.length) {
        if (!String(shot.startState || '').trim()) errors.push(`镜头 ${shot.key} 缺少 startState；写清人物与持物起手状态`);
        if (!String(shot.endState || '').trim()) errors.push(`镜头 ${shot.key} 缺少 endState；写清人物与持物落定状态`);
        const hasAction = String(shot.action || '').trim() || (shot.actions || []).some(item => String(item?.action || '').trim());
        if (!hasAction) errors.push(`镜头 ${shot.key} 缺少 action/actions；写清本镜可见动作`);
      }
      if (needsSpace) {
        const missing = [];
        if (!String(shot.blocking || '').trim()) missing.push('blocking 站位');
        if (!String(shot.eyeline || '').trim()) missing.push('eyeline 视线');
        if (!String(shot.facing || '').trim()) missing.push('facing 朝向');
        if (missing.length) {
          const message = `镜头 ${shot.key} 有对话或多人入画，但没有 ${missing.join('、')}`;
          if (strictSpatial) errors.push(message);
          else warnings.push(message);
        }
      } else if (strictSpatial && !String(shot.blocking || '').trim() && castIds.length) {
        warnings.push(`镜头 ${shot.key} 没有 blocking 站位；补人物在画面中的位置`);
      }

      if (!shot.video?.prompt || !String(shot.video.prompt).trim()) errors.push(`镜头 ${shot.key} 缺少 video.prompt`);
      for (const ref of shot.video?.references || []) {
        if (ref.kind === 'frame') {
          if (!String(ref.path || ref.file || ref.shotKey || '').trim()) errors.push(`镜头 ${shot.key} 的 frame 参考缺少 path 或 shotKey`);
          else if (ref.shotKey && (!shotKeys.includes(String(ref.shotKey)) || String(ref.shotKey) === String(shot.key))) errors.push(`镜头 ${shot.key} 的 frame 参考必须指向更早的镜头：${ref.shotKey}`);
          continue;
        }
        const role = cast.get(String(ref.castId || ''));
        if (!role) errors.push(`镜头 ${shot.key} 参考角色未定义：${ref.castId}`);
        else if (ref.kind === 'scene' && role.kind !== 'scene') errors.push(`镜头 ${shot.key} 场景参考指向非场景：${ref.castId}`);
        else if ((ref.kind === 'cast' || ref.kind === 'prop') && role.kind === 'scene') errors.push(`镜头 ${shot.key} 人物/道具参考指向场景：${ref.castId}`);
      }
      previousShot = { key: shot.key, sceneKey: scene.key };
    }
    previousScene = scene;
  }
}

if (dialogueIds.size && !String(plan.script || '').trim()) errors.push('整体剧本 script 为空；台词必须写进剧本');

for (const [group, expected] of [['characters', 'character'], ['props', 'prop'], ['scenes', 'scene']]) {
  for (const need of plan.imageNeeds?.[group] || []) {
    const role = cast.get(String(need.castId || ''));
    if (!role) errors.push(`imageNeeds.${group} 未定义角色：${need.castId}`);
    else if (role.kind !== expected) errors.push(`imageNeeds.${group} 角色类型不匹配：${need.castId}`);
    if (group === 'characters' && Array.isArray(need.views) && need.views.length) {
      checkCharacterViews(need);
    } else if (!String(need.sheetPrompt || need.establishingPrompt || need.views?.[0]?.prompt || '').trim()) {
      warnings.push(`imageNeeds.${group}.${need.castId} 没有提示词`);
    }
  }
}

const stageNames = Object.fromEntries([...cast.values()].map(item => [String(item.id || ''), String(item.name || item.id || '')]));
for (const episode of plan.episodes || []) {
  for (const scene of episode?.scenes || []) {
    for (const conflict of sceneConflicts(scene, stageNames)) errors.push(conflict.text);
  }
}
for (const message of stageLint(plan, stageNames)) {
  if (!errors.includes(message)) warnings.push(message);
}

if (!shotKeys.length) errors.push('没有任何镜头');

if (args.writeState !== false && errors.length === 0) updateRunState({ stage: 'plan-linted', ['lint:last']: 'plan-lint' });
console.log(JSON.stringify({ ok: errors.length === 0, errors, warnings, stats }, null, 1));
if (errors.length) process.exit(1);

function checkKey(key, label) {
  const value = String(key || '');
  if (!value) errors.push(`${label} 缺少 key`);
  else if (keys.has(value)) errors.push(`key 重复：${value}`);
  keys.add(value);
}

function checkCharacterViews(need) {
  const expected = { head: null, front: 'head', side: 'front', back: 'front' };
  const views = new Map((need.views || []).map(item => [String(item.view || ''), item]));
  for (const [view, dependsOn] of Object.entries(expected)) {
    const item = views.get(view);
    if (!item) { errors.push(`imageNeeds.characters.${need.castId} 缺少 ${view} 视图`); continue; }
    if (!String(item.prompt || '').trim()) errors.push(`imageNeeds.characters.${need.castId}.${view} 没有提示词`);
    const actual = String(item.dependsOn || '');
    if ((dependsOn || '') !== actual) {
      errors.push(`imageNeeds.characters.${need.castId}.${view} 的参考顺序应为 ${dependsOn || '无依赖'}，当前为 ${actual || '无依赖'}`);
    }
  }
}

async function readArgs() {
  process.stdin.setEncoding('utf8');
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}
