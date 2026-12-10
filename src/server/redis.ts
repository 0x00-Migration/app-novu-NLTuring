// 随包 Redis：应用启动时把它拉起来，只监听 unix socket，不占 TCP 端口。
// 二进制放在项目的 bin/redis-server（acde.config.jsonc 的 backend.files 会把它带进包）。
import { spawn } from 'node:child_process'
import { existsSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { settings } from './config.js'
import { redisDataDir, cleanupRedisSocket } from './queue.js'

export const REDIS_SOCKET_NAME = 'novu-redis.sock'

export function redisBinaryPath() {
  const here = fileURLToPath(new URL('.', import.meta.url))
  return join(here, 'bin', 'redis-server')
}

// bin/redis-server 是 Linux x86-64 的 ELF。其它平台上有这个文件也起不来，
// 没必要去 spawn 一个必然失败的进程再等 3 秒；直接当作没有随包 Redis。
export const bundledRedisSupported = process.platform === 'linux' && process.arch === 'x64'

export function redisSocketPath() {
  const dir = process.env.ACDE_APP_SOCKETS
  if (!dir) return ''
  return join(dir, REDIS_SOCKET_NAME)
}

const state = {
  running: false,
  bundled: false,
  binary: '',
  socket: '',
  pid: 0,
  error: '',
}

let child = null

export async function startBundledRedis() {
  if (child) return state
  if (settings.redisUrl) {
    state.error = '已配置外部 Redis 地址，不启动随包的 Redis'
    return state
  }
  if (!bundledRedisSupported) {
    state.error = `随包 Redis 是 Linux x86-64 的二进制，当前是 ${process.platform}/${process.arch}，队列退到存储层`
    return state
  }
  const binary = redisBinaryPath()
  state.binary = binary
  if (!existsSync(binary)) {
    state.error = `随包 Redis 不存在（${binary}），队列退到存储层`
    return state
  }
  const socket = redisSocketPath()
  if (!socket) {
    state.error = '没有 ACDE_APP_SOCKETS，无法给 Redis 放 unix socket'
    return state
  }
  cleanupRedisSocket(socket)
  const args = [
    '--port', '0', // 不监听 TCP
    '--unixsocket', socket,
    '--dir', redisDataDir(),
    '--save', '', // 不做 RDB 快照
    '--appendonly', 'yes', // 用 AOF，排队中的任务重启后还在
    '--appendfsync', 'everysec',
    '--daemonize', 'no',
    '--loglevel', 'warning',
    '--protected-mode', 'no',
  ]
  try {
    // 在 Windows 上提交的文件没有执行位，构建出来的包里可能不可执行；
    // 这里补一次，失败就算了（下面 spawn 会报错并退到存储层队列）。
    try {
      chmodSync(binary, 0o755)
    } catch {}
    child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    state.error = `启动随包 Redis 失败：${String(error?.message || error).split('\n')[0]}`
    child = null
    return state
  }
  state.pid = child.pid ?? 0
  state.socket = socket
  state.bundled = true
  child.on('exit', (code) => {
    state.running = false
    state.error = `随包 Redis 已退出（${code}）`
    child = null
    cleanupRedisSocket(socket)
  })
  child.on('error', (error) => {
    state.running = false
    state.error = `随包 Redis 起不来：${String(error?.message || error).split('\n')[0]}`
    child = null
    cleanupRedisSocket(socket)
  })
  let output = ''
  const collect = (chunk) => {
    output += String(chunk)
    if (output.length > 4000) output = output.slice(-4000)
  }
  child.stdout?.on('data', collect)
  child.stderr?.on('data', collect)

  // 等 socket 出现，最多 3 秒；进程中途退出就立刻收手，不让启动卡在这。
  for (let i = 0; i < 30; i++) {
    if (existsSync(socket)) {
      state.running = true
      state.error = ''
      return state
    }
    if (!child) return state
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  state.running = false
  state.error = `随包 Redis 3 秒内没起来：${output.trim().split('\n').slice(-2).join(' / ') || '无输出'}`
  stopBundledRedis()
  return state
}

export function stopBundledRedis() {
  if (child) {
    try {
      child.kill('SIGTERM')
    } catch {}
    child = null
  }
  if (state.socket) cleanupRedisSocket(state.socket)
  state.running = false
}

export function redisStatus() {
  return { ...state }
}
