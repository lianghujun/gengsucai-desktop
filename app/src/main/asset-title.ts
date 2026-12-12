const SCENE_TOKEN = '(?:(?:春|夏|秋|冬)(?:季|天|日)?|(?:晴|雨|雪|雾|阴)(?:天|日|景|夜)?)'
const SCENE_SUFFIX = new RegExp(`(?:\\s*[·•\\-—_/|:：,，]\\s*|\\s+)?[（(【\\[]?${SCENE_TOKEN}[）)】\\]]?\\s*$`, 'u')

function stripSceneSuffix(title: string): string {
  let current = title
  for (let i = 0; i < 3; i++) {
    const match = current.match(SCENE_SUFFIX)
    if (!match || match.index === 0) break
    const next = current.slice(0, match.index).trim().replace(/[·•\-—_/|:：,，\s]+$/u, '')
    if (!next) break
    current = next
  }
  return current
}

export function normalizeSceneTitle(title: string): string {
  let current = stripSceneSuffix(String(title || '').trim())
  const file = current.match(/^(.*?)(\.[A-Za-z0-9]{1,6})$/u)
  if (file) {
    const name = stripSceneSuffix(file[1])
    if (name !== file[1]) current = name + file[2]
  }
  return current
}

export function hasSceneSuffix(title: string): boolean {
  return normalizeSceneTitle(title) !== String(title || '').trim()
}