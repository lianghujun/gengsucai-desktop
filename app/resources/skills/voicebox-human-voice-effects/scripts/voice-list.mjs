const args = await readArgs();
const baseUrl = String(args.baseUrl || 'http://127.0.0.1:17493').replace(/\/+$/, '');
const wantLang = args.all ? null : String(args.language || 'zh');

function summarizeEffects(chain) {
  if (!Array.isArray(chain) || chain.length === 0) return '原声';
  const labels = {
    pitch_shift: '音高', chorus: '合唱/镶边', reverb: '混响', delay: '延迟',
    compressor: '压缩', gain: '增益', highpass: '高通', lowpass: '低通'
  };
  return chain.filter(item => item && item.enabled !== false).map(item => {
    const p = item.params || {};
    const label = labels[item.type] || item.type;
    if (item.type === 'pitch_shift') return `${label}${p.semitones > 0 ? '+' : ''}${p.semitones}`;
    if (item.type === 'gain') return `${label}${p.gain_db > 0 ? '+' : ''}${p.gain_db}dB`;
    if (item.type === 'highpass' || item.type === 'lowpass') return `${label}${Math.round(p.cutoff_frequency_hz || 0)}Hz`;
    return label;
  }).join(' · ') || '原声';
}

const KNOWN_ACCENTS = {
  dylan: '京腔（北京口音）',
  eric: '成都口音',
  uncle_fu: '标准普通话',
  vivian: '标准普通话',
  serena: '标准普通话'
};

function accentOf(presetId, name) {
  for (const key of [presetId, name]) {
    const found = KNOWN_ACCENTS[String(key || '').trim().toLowerCase()];
    if (found) return found;
  }
  return '未标注';
}

async function getJson(path) {
  const res = await fetch(baseUrl + path, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

try {
  const health = await getJson('/health');
  const voiceList = await getJson('/v1/audio/voices');
  let profiles = [];
  try { profiles = await getJson('/profiles'); } catch {}
  const byId = new Map((Array.isArray(profiles) ? profiles : []).map(p => [p.id, p]));

  const saved = (voiceList.data || []).filter(v => v.source === 'profile').map(v => {
    const full = byId.get(v.id);
    const chain = full?.effects_chain || [];
    return {
      id: v.id,
      name: v.name,
      engine: v.engine || full?.preset_engine || full?.default_engine || '',
      voiceType: full?.voice_type || v.kind || 'preset',
      language: v.language || full?.language || '',
      description: full?.description || '',
      effect: summarizeEffects(chain),
      samples: full?.sample_count ?? 0
    };
  }).filter(v => !wantLang || v.language === wantLang);

  const presets = (voiceList.data || []).filter(v => v.source === 'engine').map(v => {
    const [engine, presetId] = String(v.id).split(':');
    return {
      id: v.id,
      engine,
      presetId,
      name: v.name,
      language: v.language || '',
      gender: v.gender || '',
      accent: accentOf(presetId, v.name),
      kind: 'engine'
    };
  }).filter(v => !wantLang || v.language === wantLang);

  console.log(JSON.stringify({
    voicebox: { baseUrl, version: health.version || null },
    saved,
    presets,
    hint: '这是本机声音工作台的可选适配：音色绑定只能用 saved 里的档案 id；presets 需先另存为档案才能绑定。主要角色优先用声音设计生成定制音色，不要直接套预设；presets 的 accent 为“未标注”时先试听，带地域口音（京腔、成都口音）的只在角色明确需要时使用，未指定口音按标准普通话。没有该服务时可改用其它语音能力。'
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ error: `本机声音工作台不可用：${error.message}。需要的话先启动 Voicebox；也可以改用其它语音能力。` }));
  process.exitCode = 1;
}

async function readArgs() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}