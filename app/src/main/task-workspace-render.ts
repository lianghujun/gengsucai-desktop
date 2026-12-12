import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow, session } from 'electron'

const PARTITION = 'task-workspace-render'
let blocked = false

function blockExternalRequests(): void {
  if (blocked) return
  blocked = true
  session.fromPartition(PARTITION).webRequest.onBeforeRequest((details, callback) => {
    const url = details.url
    const local = url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:')
    callback({ cancel: !local })
  })
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export interface RenderOptions {
  width: number
  height: number
  timeoutMs?: number
}

export async function renderTaskWorkspaceHtml(htmlFile: string, outFile: string, options: RenderOptions): Promise<{ width: number; height: number; bytes: number }> {
  const width = Math.max(320, Math.min(3840, Math.round(options.width) || 1280))
  const height = Math.max(240, Math.min(3840, Math.round(options.height) || 720))
  const timeoutMs = Math.max(2000, Math.min(60000, Math.round(options.timeoutMs || 20000)))
  blockExternalRequests()
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    webPreferences: {
      partition: PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false
    }
  })
  const timer = setTimeout(() => { try { win.destroy() } catch {} }, timeoutMs)
  try {
    await win.loadFile(path.resolve(htmlFile))
    await Promise.race([
      win.webContents.executeJavaScript('document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true').catch(() => true),
      delay(1500)
    ])
    await Promise.race([
      win.webContents.executeJavaScript(`Promise.all(Array.from(document.images).map(img => img.complete ? true : new Promise(resolve => {
        img.addEventListener('load', () => resolve(true), { once: true })
        img.addEventListener('error', () => resolve(true), { once: true })
      }))).then(() => true)`).catch(() => true),
      delay(3000)
    ])
    await delay(120)
    const image = await win.webContents.capturePage()
    const size = image.getSize()
    const buffer = image.toPNG()
    if (!buffer.length) throw new Error('渲染结果为空')
    fs.mkdirSync(path.dirname(outFile), { recursive: true })
    fs.writeFileSync(outFile, buffer)
    return { width: size.width, height: size.height, bytes: buffer.length }
  } finally {
    clearTimeout(timer)
    try { win.destroy() } catch {}
  }
}
