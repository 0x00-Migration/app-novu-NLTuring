// 运行配置：环境变量优先，其次写到数据目录的 settings.json（页面里改的会存这里）。
import { join } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'

export const APP_DATA = process.env.ACDE_APP_DATA || process.cwd()
export const SETTINGS_FILE = join(APP_DATA, 'settings.json')

const DEFAULTS = {
  mongoUrl: 'mongodb://127.0.0.1:27017',
  mongoDb: 'novu',
  redisUrl: '', // 空 = 用随包启动的 Redis
  preferBundledRedis: true,
}

export function loadSettings() {
  let saved = {}
  try {
    saved = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
  } catch {}
  return {
    ...DEFAULTS,
    ...saved,
    mongoUrl: process.env.NOVU_MONGO_URL || saved.mongoUrl || DEFAULTS.mongoUrl,
    mongoDb: process.env.NOVU_MONGO_DB || saved.mongoDb || DEFAULTS.mongoDb,
    redisUrl: process.env.NOVU_REDIS_URL || saved.redisUrl || DEFAULTS.redisUrl,
  }
}

// 进程内共用的一份；改设置时原地更新，store / queue 下次连接就读到新值。
export const settings = loadSettings()

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch }
  mkdirSync(APP_DATA, { recursive: true })
  writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2))
  Object.assign(settings, next)
  return next
}
