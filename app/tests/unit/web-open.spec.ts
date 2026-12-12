import { test, expect } from '@playwright/test'
import { htmlToText, openWebPage } from '../../src/main/agent/web-open'

test('@suite-fast web-open：提取正文并拦截本机与内网地址', async () => {
  const page = htmlToText('<html><head><title>A &amp; B</title><style>.x{}</style></head><body><h1>标题</h1><p>第一段&nbsp;文字</p><script>bad()</script><ul><li>条目</li></ul></body></html>')
  expect(page.title).toBe('A & B')
  expect(page.text).toContain('第一段 文字')
  expect(page.text).toContain('- 条目')
  expect(page.text).not.toContain('bad()')
  expect(page.text).not.toContain('A & B')

  const signal = new AbortController().signal
  await expect(openWebPage('http://127.0.0.1:8080/', signal)).rejects.toThrow('不允许访问本机或内网地址')
  await expect(openWebPage('http://192.168.1.1/', signal)).rejects.toThrow('不允许访问本机或内网地址')
  await expect(openWebPage('file:///C:/Windows/win.ini', signal)).rejects.toThrow('只支持 http/https')
})
