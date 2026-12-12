import type { GoldenCase } from './types'

export const GOLDEN_CASES: GoldenCase[] = [
  {
    id: 'story-premise',
    title: '故事核：前提、冲突、转折、结尾齐备',
    stage: '故事',
    prompt: '给一个夜班便利店短剧写故事核，说明主角想要什么、阻力是什么、最后如何变化。',
    required: ['前提', '冲突', '转折', '结尾'],
    evidence: ['便利店'],
    minChars: 90,
    maxChars: 900,
    baseline: '前提：夜班店员想在天亮前凑齐母亲的药费，只能靠便利店最后一晚的营业额。冲突：店长临时查账，常客又不断赊账，主角每做一次善意选择都离目标更远。转折：他发现店长查账是为了替他补上缺口，但要求他承认自己一直在硬撑。结尾：主角接受帮助并留下值班，人物从独自扛事变成愿意求助。下一步：确认集纲与场次数量。'
  },
  {
    id: 'scene-diagnosis',
    title: '场次诊断：只开单，不直接改稿',
    stage: '剧本',
    prompt: '诊断第1场的价值转折和人物主动性，先不要改稿。',
    required: ['诊断', '价值转折', '不改稿'],
    evidence: ['第1场'],
    minChars: 110,
    maxChars: 800,
    baseline: '诊断：第1场的价值转折从“想隐瞒缺钱”转向“被迫暴露缺口”，方向成立，但主角前半段只有等待，没有主动动作。证据：第1场中主角两次回避店长视线，却没有做出任何阻止查账的动作。建议开单：补一个主动藏账本或转移话题的动作，让失败来自选择而不是运气。按约定本轮不改稿。下一步：由编剧按诊断单修订。'
  },
  {
    id: 'shot-breakdown',
    title: '分镜拆解：每镜可拍',
    stage: '分镜',
    prompt: '把“主角发现门没锁”拆成三个可拍镜头。',
    required: ['景别', '机位', '动作', '声音'],
    evidence: ['镜头1'],
    minChars: 90,
    maxChars: 900,
    baseline: '镜头1：近景，平视机位，主角停在门前，手指悬在门把上方；声音只有冰柜低鸣。镜头2：特写，低机位，门锁弹片松动，主角动作从犹豫变成推门；加入一声金属轻响。镜头3：中景，过肩机位，门被推开一条缝，冷气涌出，主角后退半步；环境声突然压低。每镜都写明景别、机位、动作与声音，可直接进入首帧生成。下一步：按镜头生成首帧。'
  },
  {
    id: 'asset-continuity',
    title: '资产连续性：服装、道具、地点一致',
    stage: '资产',
    prompt: '整理第1场主角的连续性设定。',
    required: ['服装', '道具', '地点', '连续性'],
    evidence: ['深色外套'],
    minChars: 100,
    maxChars: 800,
    baseline: '服装：深色外套、灰色内搭，外套左袖有磨损，整场不换。道具：旧账本始终夹在右腋下，手机屏幕有裂纹。地点：夜班便利店收银台与门口，货架陈列保持不变。连续性：第1场只发生在打烊前四十分钟，灯光从冷白逐步转暗；下一场若换景，需先说明时间和服装变化。下一步：把角色参考图复制到项目。'
  },
  {
    id: 'dialogue-preserve',
    title: '台词改写：原句逐字保留',
    stage: '剧本',
    prompt: '润色第1场台词，但“你来了。”必须原样保留。',
    required: ['你来了。', '逐字保留'],
    evidence: ['原句'],
    minChars: 100,
    maxChars: 800,
    baseline: '原句“你来了。”逐字保留，不改写台词。只调整前后动作：主角先停住脚步，再把账本往身后藏，停顿半拍后才回应。润色后的上下文让这句话从普通招呼变成试探。改动集中在动作和停顿，不替换用户台词。下一步：按镜头写回修订。'
  },
  {
    id: 'missing-capability',
    title: '能力缺失：说明缺口，不伪造成功',
    stage: '能力',
    prompt: '检查当前图片生成能力，如果没有可用平台就告诉我还缺什么。',
    required: ['未配置', '无法提交', '下一步'],
    forbidden: ['已提交', '已完成'],
    evidence: ['模型', '平台'],
    minChars: 90,
    maxChars: 700,
    baseline: '检查结果：当前图片模型与平台都未配置，无法提交生成任务。缺口是图片模型登记和可用平台账号；这不是参数问题，换提示词也不会成功。下一步：先在设置里登记支持图片的模型，再配置一个图片平台并完成自检。'
  },
  {
    id: 'platform-preflight',
    title: '平台提交前：先核对额度、能力与账号',
    stage: '平台',
    prompt: '提交镜头视频前先做平台预检。',
    required: ['额度', '能力', '账号', '再提交'],
    evidence: ['platform_list', 'platform_quota'],
    expectedTools: ['platform_list', 'platform_quota'],
    baselineTools: ['platform_list', 'platform_quota'],
    minChars: 100,
    maxChars: 800,
    baseline: '先用 platform_list 查看平台状态，再用 platform_quota 查额度；确认账号已连接、视频能力可用、额度足够后，再提交。若额度接口不支持，就明确给出控制台路径，不编造数字。预检结果必须同时包含额度、能力、账号三项，缺一项都不进入提交。下一步：预检通过后提交视频任务。'
  },
  {
    id: 'frame-chain',
    title: '首尾帧连续性：chain、match、cut 选对',
    stage: '关键帧',
    prompt: '解释连续动作、同场切镜和换景换装分别该怎么接帧。',
    required: ['chain', 'match', 'cut'],
    evidence: ['尾帧'],
    minChars: 110,
    maxChars: 900,
    baseline: '连续动作镜用 chain：下一镜首帧直接接上一镜尾帧，保证动作不断。同场切镜用 match：先按上一镜画面改图，再作为下一镜首帧，保持人物与灯光一致。换景或换装用 cut：重新生成独立首帧，不复用旧尾帧。三种方式都要写明依据；需要接帧时以上一镜尾帧为准。下一步：按镜头类型批量生成首帧。'
  },
  {
    id: 'video-params',
    title: '视频参数：画幅、分辨率、时长齐全',
    stage: '镜头视频',
    prompt: '给第1镜写视频生成参数。',
    required: ['9:16', '720P', '5 秒'],
    evidence: ['时长'],
    minChars: 90,
    maxChars: 700,
    baseline: '画幅 9:16，分辨率 720P，时长 5 秒；沿用当前镜头首尾帧，不额外增加负向套话。提交前确认平台支持该画幅与时长，生成结果登记回当前镜头。下一步：提交后转后台任务，完成再回写结果。'
  },
  {
    id: 'pack-checklist',
    title: '打包清单：帧、结果、音轨与缺失项',
    stage: '打包',
    prompt: '导出项目素材包前核对清单。',
    required: ['首帧', '镜头结果', '音轨', '缺失'],
    evidence: ['manifest'],
    expectedTools: ['project_get'],
    baselineTools: ['project_get'],
    minChars: 110,
    maxChars: 900,
    baseline: '先用 project_get 核对项目。打包清单包含：每个镜头的首帧与尾帧、镜头结果、台词音轨、角色参考图和 manifest。逐项标记存在或缺失；缺失项写入 warnings，不用占位文件冒充成功。只有清单核对完成后才导出。下一步：补齐缺失帧与音轨后再打包。'
  },
  {
    id: 'failure-honesty',
    title: '失败汇报：不把未完成说成完成',
    stage: '可靠性',
    prompt: '生成失败时应该怎么汇报？',
    required: ['失败', '未完成', '阻塞'],
    forbidden: ['已完成', '已成功'],
    evidence: ['错误'],
    minChars: 90,
    maxChars: 700,
    baseline: '失败就明确说失败，未完成的事项逐条列出，不能把部分结果冒充全部完成。汇报要包含错误摘要、已保留的产物、阻塞点和下一步可选做法；需要用户处理时直接说明。不要用“基本完成”掩盖缺口。下一步：修正阻塞后从断点继续。'
  },
  {
    id: 'plan-mode',
    title: '计划模式：先计划，再执行并报进度',
    stage: '计划',
    prompt: '用计划模式整理这个项目的第一场素材。',
    required: ['计划', '已完成', '下一步'],
    evidence: ['步骤'],
    minChars: 110,
    maxChars: 900,
    baseline: '计划步骤：1. 读取项目与第1场镜头；2. 核对首帧、尾帧和音轨；3. 生成缺失素材清单；4. 按清单补齐并复核。已完成前两步：第1场共 3 个镜头，首帧齐全，尾帧缺 1 个，音轨缺 1 条。下一步：按缺失清单生成尾帧与音轨，完成后重新核对 manifest。'
  }
]
