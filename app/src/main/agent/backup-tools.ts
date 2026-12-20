import type { DbBackupKind, DbBackupState } from '../../shared/types'
import type { ToolSpec } from './tools'
import { obj } from './tool-helpers'

const BACKUP_KIND_LABELS: Record<DbBackupKind, string> = { auto: '自动快照', manual: '手动备份', 'pre-restore': '恢复前备份' }

function formatBackupTime(mtime: number): string {
  const date = new Date(mtime)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function backupView(state: DbBackupState) {
  return {
    total: state.items.length,
    items: state.items.map(item => ({
      scope: item.scope,
      scopeLabel: item.scopeLabel,
      kind: item.kind,
      kindLabel: BACKUP_KIND_LABELS[item.kind] || item.kind,
      size: item.size,
      createdAt: new Date(item.mtime).toISOString()
    }))
  }
}

function backupSummary(state: DbBackupState): string {
  if (!state.items.length) return '尚无数据库备份。'
  const latest = state.items[0]
  return `共有 ${state.items.length} 份数据库备份；最近：${latest.scopeLabel} · ${BACKUP_KIND_LABELS[latest.kind] || latest.kind} · ${formatBackupTime(latest.mtime)}。`
}

export const BACKUP_TOOLS: ToolSpec[] = [
  {
    name: 'db_backup_list',
    description: '查看素材库与制片工作台的数据库备份列表（自动快照、手动备份、恢复前备份），返回范围、类型、大小与时间；只读，不暴露本机路径。需要恢复备份时让用户到设置 → 数据位置人工操作。',
    permission: 'read',
    inputSchema: obj({}),
    async run(ctx) {
      if (!ctx.dbBackup) throw new Error('数据库备份服务未就绪')
      const state = ctx.dbBackup.list()
      return { summary: backupSummary(state), data: backupView(state) }
    }
  },
  {
    name: 'db_backup_create',
    description: '立即为素材库与制片工作台创建一份手动数据库备份，写入各库的 backup/ 目录；只写备份文件，不修改业务数据。恢复备份会替换当前库，只在设置 → 数据位置人工操作，不提供 Agent 工具。',
    permission: 'write',
    inputSchema: obj({}),
    async run(ctx) {
      if (!ctx.dbBackup) throw new Error('数据库备份服务未就绪')
      const state = ctx.dbBackup.create()
      return { summary: `已创建手动数据库备份。${backupSummary(state)}`, data: backupView(state) }
    }
  }
]
