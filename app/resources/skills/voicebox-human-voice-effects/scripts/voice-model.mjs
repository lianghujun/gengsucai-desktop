const args = await readArgs();
const baseUrl = String(args.baseUrl || 'http://127.0.0.1:17493').replace(/\/+$/, '');
const action = String(args.action || 'status');
const model = String(args.model || 'qwen-voice-design-1.7B');

async function getJson(path) {
  const res = await fetch(baseUrl + path, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

async function postJson(path, body) {
  const res = await fetch(baseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function pick(data) {
  const rows = Array.isArray(data?.models) ? data.models : [];
  return rows.filter(item => String(item.model_name || '').toLowerCase().includes(model.toLowerCase())).map(item => ({
    model: item.model_name, engine: item.engine, downloaded: !!item.downloaded, loaded: !!item.loaded,
    sizeBytes: item.size_bytes ?? item.bytes ?? null, progress: item.progress ?? null
  }));
}

try {
  if (action === 'status') {
    console.log(JSON.stringify({ model, items: pick(await getJson('/models/status')) }, null, 1));
  } else if (action === 'download') {
    const started = await postJson('/models/download', { model_name: model });
    let progress = null;
    try { progress = await getJson(`/models/progress/${encodeURIComponent(model)}`); } catch {}
    console.log(JSON.stringify({
      model,
      accepted: started,
      progress,
      state: pick(await getJson('/models/status')),
      hint: '下载是异步的；稍后重复 action=status 直到 downloaded=true。'
    }, null, 1));
  } else {
    throw new Error(`未知 action：${action}（status / download）`);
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