import fs from 'node:fs';
import path from 'node:path';
import { RESOLUTIONS, normalizeResolution, updateRunState } from './lib.mjs';

const args = await readArgs();
let plan = args.plan;
if (!plan) {
  const planPath = path.resolve(args.planPath || 'production.json');
  if (!fs.existsSync(planPath)) {
    console.log(JSON.stringify({ ok: false, errors: [`计划不存在：${planPath}`], warnings: [] }));
    process.exit(1);
  }
  plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
}

const errors = [];
const warnings = [];
const cast = new Map();
const keys = new Set();
const stats = { episodes: 0, scenes: 0, shots: 0, lines: 0, totalDurationSec: 0, highCostShots: 0 };
const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'];
const PRODUCTION_COSTS = ['low', 'medium', 'high'];
const PRODUCTION_FLAGS = ['crowd', 'vfx', 'stunt', 'aerial', 'special-equipment', 'location-change', 'animal', 'child'];
const COST_HINT = /(爆炸|特效|CGI|航拍|无人机|群演|打斗|追车|水下|火焰|洪水|地震|雪崩|动物|婴儿)/;


if (plan.version !== 1) errors.push('version 必须为 1');
if (plan.aspectRatio && !ASPECTS.includes(String(plan.aspectRatio))) errors.push(`画幅不受支持：${plan.aspectRatio}`);
if (plan.resolution && !RESOLUTIONS.includes(normalizeResolution(String(plan.resolution), ''))) errors.push(`分辨率不受支持：${plan.resolution}`);
if (!Array.isArray(plan.cast) || !plan.cast.length) errors.push('cast 不能为空');
for (const item of plan.cast || []) {
  const id = String(item.id || '');
  if (!id) { errors.push('cast 存在空 id'); continue; }
  if (cast.has(id)) errors.push(`cast id 重复：${id}`);
  const kind = item.kind || (String(id).startsWith('s') ? 'scene' : 'character');
  cast.set(id, { ...item, kind });
}

const shotKeys = [];
const dialogueChecks = [];
const dialogueIds = new Map();
const CONTINUITY = ['cut', 'chain', 'match'];
let previousShot = null;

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
    if (scene.look && typeof scene.look !== 'object') errors.push(`场次 ${scene.key} 的 look 必须是对象`);
    if (scene.wardrobe && typeof scene.wardrobe !== 'object') errors.push(`场次 ${scene.key} 的 wardrobe 必须是对象（castId 到本场服装）`);
    if (scene.space && typeof scene.space !== 'object') errors.push(`场次 ${scene.key} 的 space 必须是对象`);
    const sceneShots = Array.isArray(scene.shots) ? scene.shots : [];
    if (sceneShots.length >= 3) {
      const durations = sceneShots.map(item => Number(item.durationSec)).filter(value => Number.isFinite(value) && value > 0);
      if (durations.length >= 3 && Math.max(...durations) - Math.min(...durations) < 0.5) {
        warnings.push(`场次 ${scene.key} 的镜头时长几乎平均分配；按台词量、动作与节拍重新分配，不要每镜同长`);
      }
      const average = durations.reduce((acc, value) => acc + value, 0) / (durations.length || 1);
      if (tempo === 'fast' && average > 6) warnings.push(`场次 ${scene.key} 标为快节奏，但平均镜头 ${average.toFixed(1)}s；短切或拆分动作`);
      if (tempo === 'slow' && average < 3) warnings.push(`场次 ${scene.key} 标为慢节奏，但平均镜头 ${average.toFixed(1)}s；给停顿与呼吸留时长`);
    }
    if (Number(scene.targetDurationSec) > 0 && sceneShots.length) {
      const sum = sceneShots.reduce((acc, item) => acc + (Number(item.durationSec) || 0), 0);
      const target = Number(scene.targetDurationSec);
      if (Math.abs(sum - target) > Math.max(1, target * 0.12)) warnings.push(`场次 ${scene.key} 镜头合计 ${sum.toFixed(1)}s，与目标 ${target}s 偏差过大`);
    }
    const seenPeople = new Set();
    let previousPeople = null;
    for (let shotIndex = 0; shotIndex < sceneShots.length; shotIndex += 1) {
      const shot = sceneShots[shotIndex];
      stats.shots += 1;
      checkKey(shot.key, 'shot');
      shotKeys.push(shot.key);
      const seconds = Number(shot.durationSec);
      if (!Number.isFinite(seconds) || seconds < 3) errors.push(`镜头 ${shot.key} 时长必须 ≥3 秒`);
      if (seconds > 15) errors.push(`镜头 ${shot.key} 时长 ${seconds}s 超过单镜上限 15s，请拆镜`);
      else if (seconds > 12) warnings.push(`镜头 ${shot.key} ${seconds}s 偏长，动作要能撑住`);
      stats.totalDurationSec += Number.isFinite(seconds) ? seconds : 0;

      const continuity = shot.continuity ? String(shot.continuity) : 'cut';
      if (!CONTINUITY.includes(continuity)) errors.push(`镜头 ${shot.key} continuity 不受支持：${continuity}`);
      if (continuity === 'chain') {
        if (!previousShot) errors.push(`镜头 ${shot.key} 是连镜，但前面没有镜头；请改用独立首帧`);
        else if (previousShot.sceneKey !== scene.key) warnings.push(`镜头 ${shot.key} 的连镜跨越场次，确认是有意的匹配剪辑`);
        if (shot.firstFrame?.people?.length) warnings.push(`镜头 ${shot.key} 是连镜，但首帧仍写了 people；生成时会优先沿用上一镜尾帧，请确认是否需要重建站位`);
      }
      if (shot.chainFrom && (!shotKeys.includes(String(shot.chainFrom)) || String(shot.chainFrom) === String(shot.key))) errors.push(`镜头 ${shot.key} 的 chainFrom 必须指向更早的镜头：${shot.chainFrom}`);
      if (shot.firstFrame?.people && shot.firstFrame.people.length > 3) errors.push(`镜头 ${shot.key} 首帧人物 ${shot.firstFrame.people.length} 人，超过单图人物建议上限 3 人`);
      if (shot.firstFrame?.existing && !String(shot.firstFrame.existing).trim()) errors.push(`镜头 ${shot.key} 首帧 existing 为空`);
      if (shot.lastFrame?.existing && !String(shot.lastFrame.existing).trim()) errors.push(`镜头 ${shot.key} 尾帧 existing 为空`);
      const hasFirst = !!shot.firstFrame?.existing || !!shot.firstFrame?.people?.length || !!shot.firstFrame?.images?.length || continuity === 'chain' || (continuity === 'match' && !!String(shot.firstFrame?.prompt || '').trim());
      if (!hasFirst) errors.push(`镜头 ${shot.key} 缺少 firstFrame；连镜可省略，但必须标 continuity=chain`);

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
      const productionText = `${shot.screenplay || ''} ${shot.video?.prompt || ''}`;
      if (!production?.cost && COST_HINT.test(productionText)) {
        warnings.push(`镜头 ${shot.key} 画面可能涉及高成本元素，补 production.cost/flags 与 note，再决定是否拆镜或简化`);
      }
      if (production?.cost === 'high') stats.highCostShots += 1;

      for (const line of shot.dialogue || []) {
        stats.lines += 1;
        dialogueChecks.push({ id: String(line.id || ''), text: String(line.text || ''), castId: String(line.castId || '') });
        const lineId = String(line.id || '');
        if (!lineId) errors.push(`镜头 ${shot.key} 有台词缺 id；请用 <shotKey>-<序号>`);
        else if (dialogueIds.has(lineId)) errors.push(`台词 id 重复：${lineId}（镜头 ${dialogueIds.get(lineId)} 与 ${shot.key}）；改用 <shotKey>-<序号>`);
        else dialogueIds.set(lineId, shot.key);
        const role = cast.get(String(line.castId || ''));
        if (!role) errors.push(`台词 ${line.id || '?'} 的角色未定义：${line.castId}`);
        else if (role.kind !== 'character') errors.push(`台词 ${line.id || '?'} 的 castId 不是人物：${line.castId}`);
        const chars = countChars(String(line.text || ''));
        if (!chars) errors.push(`台词 ${line.id || '?'} 文本为空`);
        const startMs = line.startMs == null ? null : Number(line.startMs);
        if (startMs != null) {
          if (!Number.isFinite(startMs) || startMs < 0) errors.push(`台词 ${line.id || '?'} 的 startMs 必须是非负毫秒`);
          else if (Number.isFinite(seconds) && startMs / 1000 >= seconds) errors.push(`台词 ${line.id || '?'} 的起点 ${startMs}ms 超过镜头 ${seconds}s`);
          else if (Number.isFinite(seconds) && startMs / 1000 + chars / 4.4 > seconds + 0.3) warnings.push(`台词 ${line.id || '?'} 从 ${round1(startMs / 1000)}s 起，剩余时长可能不够 ${chars} 字`);
        }
        const needed = chars / 4.4;
        if (Number.isFinite(seconds) && needed > seconds * 1.3 + 1) {
          errors.push(`台词 ${line.id || '?'} 约需 ${needed.toFixed(1)}s，超出镜头 ${seconds}s；拆镜或删字`);
        } else if (Number.isFinite(seconds) && needed > seconds * 1.05) {
          warnings.push(`台词 ${line.id || '?'} 约需 ${needed.toFixed(1)}s，接近镜头 ${seconds}s 上限`);
        }
      }
      const dialogueList = Array.isArray(shot.dialogue) ? shot.dialogue : [];
      if (dialogueList.length && dialogueList.every(line => line.startMs == null)) {
        warnings.push(`镜头 ${shot.key} 的台词没有 startMs；后配模式无法把声音对齐到开口时刻`);
      }

      const screenplay = String(shot.screenplay || '').replace(/\s+/g, '')
      const shotDialogue = Array.isArray(shot.dialogue) ? shot.dialogue : []
      if (shotDialogue.length && !screenplay) errors.push(`镜头 ${shot.key} 缺少 screenplay；应用镜头剧本将没有台词`)
      for (const line of shotDialogue) {
        const needle = String(line.text || '').replace(/\s+/g, '')
        if (needle && !screenplay.includes(needle)) errors.push(`镜头 ${shot.key} 的 screenplay 缺少台词 ${line.id || '?'}`)
        const roleName = String(cast.get(String(line.castId || ''))?.name || '').replace(/\s+/g, '')
        if (roleName && !screenplay.replace(/\*/g, '').includes(`${roleName}：`)) {
          errors.push(`镜头 ${shot.key} 的 screenplay 说话人「${roleName}」未按 cast 全名出现`)
        }
      }

      for (const person of shot.firstFrame?.people || []) {
        const role = cast.get(String(person.castId || ''));
        if (!role) errors.push(`镜头 ${shot.key} 首帧人物未定义：${person.castId}`);
        else if (role.kind !== 'character') errors.push(`镜头 ${shot.key} 首帧人物不是 character：${person.castId}`);
        for (const [field, min, max] of [['x', 0, 1], ['height', 0.05, 1], ['feet', 0, 1]]) {
          const value = Number(person[field]);
          if (!Number.isFinite(value) || value < min || value > max) errors.push(`镜头 ${shot.key} 首帧人物 ${person.castId} 的 ${field} 必须在 ${min}–${max}`);
        }
        if (person.framing && !['full', 'half'].includes(String(person.framing))) errors.push(`镜头 ${shot.key} 首帧 framing 不受支持：${person.framing}`);
        if (person.facing && !['left', 'right'].includes(String(person.facing))) errors.push(`镜头 ${shot.key} 首帧 facing 不受支持：${person.facing}`);
      }
      const people = shot.firstFrame?.people || [];
      const needsSpace = people.length >= 2 || (shotDialogue.length > 0 && people.length > 0);
      if (needsSpace && !String(shot.blocking || '').trim()) warnings.push(`镜头 ${shot.key} 有对话或多人入画，但没有 blocking 站位；空间关系会在切换中崩掉`);
      if (needsSpace && !String(shot.eyeline || '').trim()) warnings.push(`镜头 ${shot.key} 有对话或多人入画，但没有 eyeline 视线；补谁看谁`);
      const sceneAxis = String(scene.space?.axis || '').trim();
      if (axisKey(sceneAxis) && shot.axis && axisKey(shot.axis) !== axisKey(sceneAxis) && !String(shot.axisChangeReason || '').trim()) {
        warnings.push(`镜头 ${shot.key} 轴线「${shot.axis}」与场次主轴线「${sceneAxis}」不同；补 axisChangeReason 或在同一侧拍`);
      }
      const present = new Set((Array.isArray(scene.space?.present) ? scene.space.present : []).map(String));
      for (const person of people) {
        const id = String(person.castId || '');
        if (!id) continue;
        if (shotIndex > 0 && !seenPeople.has(id) && shot.entrance !== true && !present.has(id)) {
          warnings.push(`镜头 ${shot.key} 新出现角色 ${cast.get(id)?.name || id}；补入口动作或标 entrance:true，不能凭空出现`);
        }
        seenPeople.add(id);
      }
      if (previousPeople && people.length >= 2) {
        const shared = people.map(person => String(person.castId || '')).filter(id => previousPeople.ids.includes(id));
        if (shared.length >= 2 && continuity !== 'cut') {
          const order = (list) => list.filter(person => shared.includes(String(person.castId || '')) && Number.isFinite(Number(person.x)))
            .sort((a, b) => Number(a.x) - Number(b.x)).map(person => String(person.castId || '')).join('>');
          const before = order(previousPeople.people);
          const after = order(people);
          if (before && after && before !== after) warnings.push(`镜头 ${shot.key} 中 ${shared.length} 人的左右位置相对上一镜翻转；保持同一轴线与站位，跳轴要写理由`);
        }
      }
      if (people.length) previousPeople = { ids: people.map(person => String(person.castId || '')), people };
      if (!shot.video?.prompt || !String(shot.video.prompt).trim()) errors.push(`镜头 ${shot.key} 缺少 video.prompt`);
      for (const ref of shot.video?.references || []) {
        const role = cast.get(String(ref.castId || ''));
        if (!role) errors.push(`镜头 ${shot.key} 参考角色未定义：${ref.castId}`);
        else if (ref.kind === 'scene' && role.kind !== 'scene') errors.push(`镜头 ${shot.key} 场景参考指向非场景：${ref.castId}`);
        else if ((ref.kind === 'cast' || ref.kind === 'prop') && role.kind === 'scene') errors.push(`镜头 ${shot.key} 人物/道具参考指向场景：${ref.castId}`);
      }
      previousShot = { key: shot.key, sceneKey: scene.key, hasLast: !!(shot.lastFrame?.existing || shot.lastFrame?.prompt) };
    }
  }
}

const scriptText = String(plan.script || '').replace(/\s+/g, '');
const scriptPlain = scriptText.replace(/\*/g, '');
if (dialogueChecks.length && !scriptText) errors.push('整体剧本 script 为空；台词必须写进剧本');
for (const line of dialogueChecks) {
  const needle = line.text.replace(/\s+/g, '');
  if (needle && !scriptText.includes(needle)) errors.push(`台词 ${line.id || '?'} 未逐字出现在整体剧本`);
  const roleName = String(cast.get(line.castId)?.name || '').replace(/\s+/g, '');
  if (roleName && !scriptPlain.includes(`${roleName}：`)) {
    errors.push(`台词 ${line.id || '?'} 的说话人「${roleName}」未按 cast 名称出现在整体剧本（不得用简称）`);
  }
}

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

const target = Number(plan.targetDurationSec || 0);
if (target && Math.abs(stats.totalDurationSec - target) > Math.max(5, target * 0.25)) {
  warnings.push(`镜头总时长 ${stats.totalDurationSec}s 与目标 ${target}s 差距较大`);
}
if (stats.shots && stats.shots > 80) warnings.push(`镜头 ${stats.shots} 个，单轮执行可能过久，建议分批`);
if (!shotKeys.length) errors.push('没有任何镜头');

if (args.writeState !== false && errors.length === 0) updateRunState({ stage: 'plan-linted', ['lint:last']: 'plan-lint' })
console.log(JSON.stringify({ ok: errors.length === 0, errors, warnings, stats }, null, 1));
if (errors.length) process.exit(1);

function checkKey(key, label) {
  const value = String(key || '');
  if (!value) errors.push(`${label} 缺少 key`);
  else if (keys.has(value)) errors.push(`key 重复：${value}`);
  keys.add(value);
}

function countChars(text) {
  return text.replace(/[\s，。！？、；：“”‘’（）…—·,.!?;:'"()\-]/g, '').length;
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

function axisKey(value) {
  return String(value || '').split(/[：:，,；;·\s]/)[0].trim();
}

function round1(value) {
  return Math.round(Number(value) * 10) / 10;
}

async function readArgs() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}