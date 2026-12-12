export function integerDeviceZoom(scale: number): number {
  const value = Number.isFinite(scale) && scale > 0 ? scale : 1
  return Math.max(1, Math.round(value)) / value
}