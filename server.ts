// 应用入口：一个进程同时拉起 api、worker、ws 三部分（项目卡要求）。
// 同一个 bundle 用 --worker 角色起成独立子进程当 worker；子进程起不来就退回在 API 进程里跑。
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { store } from './src/server/store.js'
import { queue, connectQueue, eventBus } from './src/server/queue.js'
import { startBundledRedis, stopBundledRedis } from './src/server/redis.js'
import { startRealtime } from './src/server/realtime.js'
import { runWorker, recoverStale } from './src/server/worker.js'
import { handleRequest, websocketHandlers, runtime } from './src/server/http.js'

const IS_WORKER = process.argv.includes('--worker')
const PORT = Number(process.env.PORT ?? 3000)

let stopping = false

async function startApi() {
  await store.connect()
  store.startRetry()

  // 先试随包 Redis，再连队列；两者都连不上就退到存储层，功能不受影响。
  const redis = await startBundledRedis()
  if (!redis.running && redis.error) console.log(`[redis] ${redis.error}`)
  await connectQueue(store)
  await startRealtime(store)

  const recovered = await recoverStale(store)
  if (recovered) console.log(`[worker] 恢复了 ${recovered} 条未完成的任务`)

  startWorker()

  if (typeof Bun === 'undefined') {
    // Dopame 上跑的是 Bun；这里给 Node.js 一个明确的报错，而不是静默不起服务。
    throw new Error('后端需要 Bun 运行时（acdev 会自动提供）')
  }

  const server = Bun.serve({
    port: PORT,
    idleTimeout: 60,
    fetch: (request, srv) => handleRequest(request, srv),
    websocket: websocketHandlers(),
  })

  // 退出时把随包 Redis 一起收掉。
  const shutdown = () => {
    stopping = true
    stopBundledRedis()
    process.exit(0)
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)

  console.log(`[api] 已启动：store=${store.kind} queue=${queue.kind} worker=${runtime.workerMode}`)
  return server
}

function startWorker() {
  const self = fileURLToPath(import.meta.url)
  const child = spawn(process.execPath, [self, '--worker'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  })
  runtime.workerPid = child.pid ?? 0
  let settled = false
  let output = ''
  child.stdout?.on('data', (chunk) => {
    const text = String(chunk)
    output += text
    if (output.length > 4000) output = output.slice(-4000)
    process.stdout.write(`[worker#${child.pid}] ${text}`)
  })
  child.stderr?.on('data', (chunk) => {
    const text = String(chunk)
    output += text
    process.stderr.write(`[worker#${child.pid}] ${text}`)
  })
  child.on('error', (error) => {
    if (settled) return
    settled = true
    runtime.workerError = String(error?.message || error).split('\n')[0]
    fallbackWorker()
  })
  child.on('exit', (code) => {
    if (stopping || settled) return
    settled = true
    runtime.workerError = `worker 子进程退出（${code}）：${output.trim().split('\n').slice(-1)[0] ?? ''}`
    fallbackWorker()
  })
  // 子进程要能连上队列和存储层才算数；几秒内没报错就认它。
  setTimeout(() => {
    if (settled) return
    settled = true
    if (child.exitCode === null && child.pid) runtime.workerMode = 'child'
    else fallbackWorker()
  }, 1500)
}

function fallbackWorker() {
  if (runtime.workerMode === 'in-process') return
  runtime.workerMode = 'in-process'
  console.log(`[worker] 退回 API 进程内运行（${runtime.workerError}）`)
  runWorker({ store, queue, emit: (event) => eventBus.emit(event), stop: () => stopping }).catch((error) =>
    console.error('[worker] 进程内 worker 出错：', error),
  )
}

async function startWorkerProcess() {
  await store.connect()
  await connectQueue(store)
  console.log(`[worker] 已启动 pid=${process.pid} store=${store.kind} queue=${queue.kind}`)
  await runWorker({ store, queue, emit: (event) => eventBus.emit(event), stop: () => stopping })
}

const main = IS_WORKER ? startWorkerProcess() : startApi()
main.catch((error) => {
  console.error('[startup]', error)
  process.exit(1)
})
