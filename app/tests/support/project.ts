import type { Page } from 'playwright'

export async function firstImageSource(page: Page): Promise<any> {
  return page.evaluate(() => (window as any).api.aiSources().then((list: any[]) => {
    const index = list.findIndex((item: any) => item.kind === 'image')
    return { source: list[index], index }
  }))
}

export async function createImageProject(page: Page, name: string, extraShots = 0): Promise<{ projectId: number; outlineIds: number[] }> {
  return page.evaluate(async ({ name, extraShots }) => {
    const api = (window as any).api
    const image = (await api.aiSources()).find((item: any) => item.kind === 'image')
    const created = await api.aiCreate({ name, assetIds: [image.id] })
    const projectId = created.project.id
    let outline = await api.aiOutline(projectId)
    const sceneId = outline.nodes.find((node: any) => node.kind === 'scene')?.id ?? null
    if (extraShots > 0 && sceneId != null) {
      outline = await api.aiOutlineApply(projectId, {
        nodes: Array.from({ length: extraShots }, (_, index) => ({ parentId: sceneId, kind: 'shot', sort: 10 + index, title: `补位镜头${index + 1}`, sourceKind: 'planned' }))
      })
    }
    return { projectId, outlineIds: outline.shots.map((shot: any) => shot.outlineId) }
  }, { name, extraShots })
}
