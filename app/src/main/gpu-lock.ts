let generationActive = false

export function isGenerationActive(): boolean {
  return generationActive
}

export function setGenerationActive(active: boolean): void {
  generationActive = active
}