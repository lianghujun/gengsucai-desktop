export function shotPathText(episodeNumber: number, sceneNumber: number, shotNumber: number): string {
  const parts: string[] = []
  if (episodeNumber > 0) parts.push(`第 ${episodeNumber} 集`)
  if (sceneNumber > 0) parts.push(`第 ${sceneNumber} 场`)
  if (shotNumber > 0) parts.push(`第 ${shotNumber} 镜`)
  return parts.join(' · ')
}
