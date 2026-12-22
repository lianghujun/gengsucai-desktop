// 镜头自动参考角色顺序的唯一实现：界面图片参考与提交终稿共用，顺序为场景 > 人物 > 道具。
function promptCastRoleIds(cast, shot) {
  const text = String(shot?.positivePrompt || '')
  if (!text) return []
  const roles = (Array.isArray(cast) ? cast : [])
    .filter(role => role && role.kind !== 'scene' && role.kind !== 'prop' && role.name)
    .map(role => ({ id: String(role.id || ''), name: String(role.name) }))
    .filter(role => role.id)
    .sort((a, b) => b.name.length - a.name.length)
  const hits = []
  for (const role of roles) {
    const index = text.indexOf(role.name)
    if (index >= 0 && !hits.some(hit => hit.id === role.id)) hits.push({ id: role.id, index })
  }
  return hits.sort((a, b) => a.index - b.index).map(hit => hit.id)
}

export function shotReferenceRoleIds(cast, shot) {
  const roleIds = []
  const addId = value => {
    const id = String(value ?? '').trim()
    if (id && !roleIds.includes(id)) roleIds.push(id)
  }
  for (const ref of Array.isArray(shot?.refs) ? shot.refs : []) {
    if (ref?.kind === 'cast' && ref.id) addId(ref.id)
  }
  for (const line of Array.isArray(shot?.dialogueLines) ? shot.dialogueLines : []) {
    if (line?.castId) addId(line.castId)
  }
  for (const id of promptCastRoleIds(cast, shot)) addId(id)
  return roleIds
}

export function orderedShotReferenceRoles(cast, shot, sceneRoleId = '') {
  const roleList = Array.isArray(cast) ? cast : []
  const scenes = []
  const characters = []
  const props = []
  const seen = new Set()
  const push = (bucket, role) => {
    if (!role) return
    const id = String(role.id ?? '')
    if (!id || seen.has(id)) return
    seen.add(id)
    bucket.push(role)
  }
  if (sceneRoleId) push(scenes, roleList.find(role => String(role.id) === String(sceneRoleId)))
  for (const id of shotReferenceRoleIds(roleList, shot)) {
    const role = roleList.find(item => String(item.id) === String(id))
    if (!role) continue
    if (role.kind === 'scene') push(scenes, role)
    else if (role.kind === 'prop') push(props, role)
    else push(characters, role)
  }
  return [...scenes, ...characters, ...props]
}
