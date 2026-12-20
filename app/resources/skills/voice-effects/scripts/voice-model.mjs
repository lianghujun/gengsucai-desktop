import { getJson, readArgs, sendJson, voiceBaseUrl } from './common.mjs';

const args = await readArgs();
const baseUrl = voiceBaseUrl(args);
const action = String(args.action || 'status');
const model = String(args.model || 'qwen-voice-design-1.7B');

function pick(data) {
  const rows = Array.isArray(data?.models) ? data.models : [];
  return rows.filter(item => String(item.model_name || '').toLowerCase().includes(model.toLowerCase())).map(item => ({
    model: item.model_name, engine: item.engine, downloaded: !!item.downloaded, loaded: !!item.loaded,
    sizeBytes: item.size_bytes ?? item.bytes ?? null, progress: item.progress ?? null
  }));
}

try {
  if (action === 'status') {
    console.log(JSON.stringify({ model, items: pick(await getJson(baseUrl, '/models/status', 10000)) }, null, 1));
  } else if (action === 'download') {
    const started = await sendJson(baseUrl, '/models/download', 'POST', { model_name: model });
    let progress = null;
    try { progress = await getJson(baseUrl, `/models/progress/${encodeURIComponent(model)}`, 10000); } catch {}
    console.log(JSON.stringify({
      model,
      accepted: started,
      progress,
      state: pick(await getJson(baseUrl, '/models/status', 10000)),
      hint: '下载是异步的；稍后重复 action=status 直到 downloaded=true。'
    }, null, 1));
  } else {
    throw new Error(`未知 action：${action}（status / download）`);
  }
} catch (error) {
  console.log(JSON.stringify({ error: error.message }));
  process.exitCode = 1;
}