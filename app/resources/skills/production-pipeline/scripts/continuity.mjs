// 镜头连续性承接的唯一判定：产线脚本 video-jobs 与内置工具 media_generate 共用，改规则只改这里。

export function normalizeContinuity(value) {
  const text = String(value || '').trim().toLowerCase();
  if (text === 'chain' || /连镜|连续/.test(text)) return 'chain';
  if (text === 'match' || /同场|匹配|改图/.test(text)) return 'match';
  return 'cut';
}

export function normalizeContinuityForShot(shot, indexInScene) {
  const raw = String(shot?.continuity || '').trim();
  if (raw) return normalizeContinuity(raw);
  return Number(indexInScene) > 0 ? 'match' : 'cut';
}

// start：chain 优先用上一镜尾帧作首帧；只有原生带声且通道声明 referenceAudioWithFrames=false 时，首帧与参考音频冲突，降为参考图；match 只作空间参考。
// 返回 { mode, firstPath, referencePreviousLast, reason }，调用方各自映射到自己的参数形态。
export function chooseStart({ continuity, previousLast, audioMode, referenceAudio = false, referenceAudioWithFrames = false, fromKey }) {
  const framesConflict = continuity === 'chain' && previousLast && audioMode === 'native' && referenceAudio && referenceAudioWithFrames !== true;
  if (continuity === 'chain' && previousLast && !framesConflict) {
    return { mode: 'chain-first', firstPath: previousLast, referencePreviousLast: false, reason: `接上一镜 ${fromKey} 的尾帧` };
  }
  if (framesConflict) {
    return { mode: 'chain-reference', firstPath: null, referencePreviousLast: true, reason: `当前通道音色参考不能与首帧同用；上一镜 ${fromKey} 的尾帧改作参考` };
  }
  if (continuity === 'chain') {
    return { mode: 'chain-new', firstPath: null, referencePreviousLast: false, reason: '上一镜尾帧未抽取' };
  }
  if (continuity === 'match' && previousLast) {
    return { mode: 'match-reference', firstPath: null, referencePreviousLast: true, reason: '同场切镜，上一镜尾帧做参考' };
  }
  if (continuity === 'match') {
    return { mode: 'match-new', firstPath: null, referencePreviousLast: false, reason: '同场切镜但上一镜尾帧缺失' };
  }
  return { mode: 'new-shot', firstPath: null, referencePreviousLast: false, reason: '新场面，按剧本和参考图生成' };
}
