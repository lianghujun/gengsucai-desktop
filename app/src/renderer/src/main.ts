import { createApp } from 'vue'
import './storageMigration'
import App from './App.vue'
import './styles.css'
import './linear-theme.css'
import { api } from './ipc'

function logRendererFailure(scope: string, message: string, data?: Record<string, unknown>): void {
  try {
    Promise.resolve(api.logWrite('error', scope, String(message || '').slice(0, 500), data)).catch(() => {})
  } catch {}
}

const app = createApp(App)
app.config.errorHandler = (error, _instance, info) => {
  const err = error as any
  console.error('[vue error]', error)
  logRendererFailure('vue', String(err?.message || error), { info, stack: String(err?.stack || '').slice(0, 3000) })
}
window.addEventListener('error', event => {
  const err = event.error as any
  logRendererFailure('window', String(event.message || '脚本错误'), {
    source: String(event.filename || '').slice(0, 300),
    line: event.lineno,
    column: event.colno,
    stack: String(err?.stack || '').slice(0, 3000)
  })
})
window.addEventListener('unhandledrejection', event => {
  const reason = event.reason as any
  logRendererFailure('promise', String(reason?.message || reason || '未处理的 Promise 拒绝'), {
    stack: String(reason?.stack || '').slice(0, 3000)
  })
})
app.mount('#app')
