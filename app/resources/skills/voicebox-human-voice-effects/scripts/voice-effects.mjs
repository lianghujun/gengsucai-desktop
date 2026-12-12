const args = await readArgs();
const baseUrl = String(args.baseUrl || 'http://127.0.0.1:17493').replace(/\/+$/, '');
const action = String(args.action || 'list');

async function getJson(path) {
  const res = await fetch(baseUrl + path, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

async function sendJson(path, method, body) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function findProfile(profiles, ref) {
  const value = String(ref || '').trim();
  if (!value) return null;
  return profiles.find(item => item.id === value) || profiles.find(item => String(item.name).toLowerCase() === value.toLowerCase()) || null;
}

function chainOf(presets, args) {
  if (Array.isArray(args.chain)) return args.chain;
  const name = String(args.preset || '').trim();
  if (!name) return null;
  const preset = presets.find(item => item.id === name) || presets.find(item => String(item.name).toLowerCase() === name.toLowerCase());
  return preset ? preset.effects_chain : null;
}

function validate(chain, available) {
  if (!Array.isArray(chain) || !chain.length) throw new Error('效果链不能为空');
  const registry = new Map((available.effects || []).map(item => [item.type, item]));
  for (const [index, effect] of chain.entries()) {
    const type = String(effect?.type || '');
    const def = registry.get(type);
    if (!def) throw new Error(`第 ${index + 1} 项效果类型未知：${type}`);
    if (effect.enabled === false) continue;
    for (const [key, value] of Object.entries(effect.params || {})) {
      const rule = def.params?.[key];
      if (!rule) throw new Error(`${type} 没有参数 ${key}`);
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${type}.${key} 必须是数字`);
      if (value < rule.min || value > rule.max) {
        throw new Error(`${type}.${key} 超出范围 ${rule.min}–${rule.max}（当前 ${value}）`);
      }
    }
  }
}

try {
  const [available, presets, profiles] = await Promise.all([
    getJson('/effects/available'),
    getJson('/effects/presets'),
    getJson('/profiles')
  ]);

  if (action === 'list') {
    console.log(JSON.stringify({
      effects: (available.effects || []).map(item => ({ type: item.type, label: item.label, params: item.params })),
      presets: (Array.isArray(presets) ? presets : []).map(item => ({ name: item.name, isBuiltin: item.is_builtin, chain: item.effects_chain }))
    }, null, 1));
  } else if (action === 'apply') {
    const profile = findProfile(Array.isArray(profiles) ? profiles : [], args.profile);
    if (!profile) throw new Error(`档案不存在：${args.profile}`);
    const chain = chainOf(Array.isArray(presets) ? presets : [], args);
    if (!chain) throw new Error('需要 preset 或 chain');
    validate(chain, available);
    const updated = await sendJson(`/profiles/${profile.id}/effects`, 'PUT', { effects_chain: chain });
    console.log(JSON.stringify({
      action, profile: { id: updated.id, name: updated.name }, effect: args.preset || '自定义链', chain: updated.effects_chain
    }, null, 1));
  } else if (action === 'create') {
    const name = String(args.name || '').trim();
    const chain = chainOf(Array.isArray(presets) ? presets : [], args);
    if (!name) throw new Error('create 需要 name');
    if (!chain) throw new Error('create 需要 chain（或 preset 复制）');
    validate(chain, available);
    const created = await sendJson('/effects/presets', 'POST', {
      name,
      description: args.description == null ? null : String(args.description),
      effects_chain: chain
    });
    let applied = null;
    if (args.profile) {
      const profile = findProfile(Array.isArray(profiles) ? profiles : [], args.profile);
      if (!profile) throw new Error(`预设已建，但档案不存在：${args.profile}`);
      applied = await sendJson(`/profiles/${profile.id}/effects`, 'PUT', { effects_chain: created.effects_chain });
    }
    console.log(JSON.stringify({
      action, preset: { id: created.id, name: created.name, chain: created.effects_chain },
      applied: applied ? { id: applied.id, name: applied.name } : null
    }, null, 1));
  } else {
    throw new Error(`未知 action：${action}（list / apply / create）`);
  }
} catch (error) {
  console.log(JSON.stringify({ error: error.message }));
  process.exitCode = 1;
}

async function readArgs() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}