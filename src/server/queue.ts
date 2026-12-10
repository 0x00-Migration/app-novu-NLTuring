// 任务队列：优先 Redis（随包启动，或用户配的地址），连不上时退到存储层上的队列。
// 队列只传任务 id，真正的数据在存储层里，worker 取到 id 后自己读。
// 退路必须跨进程可用（API 和 worker 是两个进程），所以不用进程内队列，用存储层的 jobs 集合。
import { createClient } from 'redis'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { settings, APP_DATA } from './config.js'

export const QUEUE_KEY = 'novu:jobs'
export const EVENTS_CHANNEL = 'novu:events'

// ---- Redis 队列 ----
class RedisQueue {
  kind = 'redis'
  reason = ''
  lastError = ''

  // target 要么是 { url }（用户配的 redis:// 地址），要么是 { path }（随包 Redis 的 unix socket）。
  // 不用 unix:// URL：Windows 上的 socket 路径不是 POSIX 绝对路径，客户端的 URL 解析会拒绝。
  constructor(target) {
    this.url = target.url ?? ''
    this.path = target.path ?? ''
    this.label = target.url ? target.url.replace(/:[^:@/]*@/, ':***@') : this.path
    this.client = createClient({
      ...(target.url ? { url: target.url } : {}),
      socket: {
        ...(target.url ? {} : { path: target.path }),
        connectTimeout: 1500,
        // 只试一次：连不上就交给调用方换下一个候选，不要在后台无限重连。
        reconnectStrategy: false,
      },
    })
    this.client.on('error', (error) => {
      this.lastError = String(error?.message || error)
    })
  }

  // 连不上会抛错；用硬超时兜底，免得一个候选卡住整个启动。
  async connect(timeoutMs = 2500) {
    let timer
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`连接超时（${timeoutMs}ms）`)), timeoutMs)
    })
    try {
      await Promise.race([this.client.connect(), guard])
      await Promise.race([this.client.ping(), guard])
      return this
    } finally {
      clearTimeout(timer)
    }
  }

  async push(id) {
    await this.client.lPush(QUEUE_KEY, id)
  }

  async pop(timeoutMs) {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000))
    const answer = await this.client.brPop(QUEUE_KEY, seconds)
    return answer ? answer.element : null
  }

  async publish(event) {
    await this.client.publish(EVENTS_CHANNEL, JSON.stringify(event))
  }

  async subscribe(handler) {
    const subscriber = this.client.duplicate()
    subscriber.on('error', () => {})
    await subscriber.connect()
    await subscriber.subscribe(EVENTS_CHANNEL, (raw) => {
      try {
        handler(JSON.parse(raw))
      } catch {}
    })
    return () => subscriber.destroy()
  }

  async size() {
    return this.client.lLen(QUEUE_KEY)
  }

  async close() {
    await this.client.destroy().catch(() => {})
  }
}

// ---- 存储层队列（Redis 不可用时的退路，跨进程可用） ----
class StoreQueue {
  kind = 'store'
  reason = ''
  url = ''

  constructor(store) {
    this.store = store
    this.handlers = new Set()
  }

  // 入队：任务本身已经由触发接口写进 jobs 集合了，这里只把它标成待取。
  // 不能 insert：那样会和任务文档重复，同一个 _id 出现两条，延迟任务会被重复调度。
  async push(id) {
    await this.store.collection('jobs').update({ _id: id }, { $set: { status: 'queued' } })
  }

  // 取一条待办：先找一条 queued 的，改成 running。取不到就等一会儿再看。
  async pop(timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const jobs = await this.store.collection('jobs').find(
        { status: 'queued' },
        { sort: { createdAt: 1 }, limit: 10 },
      )
      for (const job of jobs) {
        const claimed = await this.store.collection('jobs').update(
          { _id: job._id, status: 'queued' },
          { $set: { status: 'running', claimedAt: new Date().toISOString() } },
        )
        if (claimed) return job._id
      }
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    return null
  }

  async publish(event) {
    for (const handler of this.handlers) handler(event)
  }

  async subscribe(handler) {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  async size() {
    return this.store.collection('jobs').count({ status: 'queued' })
  }

  async close() {}
}

let backend = null

function candidates() {
  const list = []
  if (settings.redisUrl) list.push({ url: settings.redisUrl })
  // 随包启动的 Redis：走 unix socket（放在应用自己的 socket 目录里，不占端口）。
  const sockets = process.env.ACDE_APP_SOCKETS
  if (sockets) list.push({ path: join(sockets, 'novu-redis.sock') })
  list.push({ url: `redis://127.0.0.1:${process.env.NOVU_REDIS_PORT || 6379}` })
  return list
}

export const queue = {
  get kind() {
    return backend?.kind ?? 'none'
  },
  get reason() {
    return backend?.reason ?? ''
  },
  get url() {
    return backend?.url ?? ''
  },
  push: (id) => backend.push(id),
  pop: (timeoutMs) => backend.pop(timeoutMs),
  publish: (event) => backend.publish(event),
  subscribe: (handler) => backend.subscribe(handler),
  size: () => backend.size(),
  close: () => backend.close(),
}

export async function connectQueue(store) {
  if (backend?.kind === 'redis') return 'redis'
  const tried = []
  for (const target of candidates()) {
    let candidate
    try {
      candidate = new RedisQueue(target)
      await candidate.connect()
      backend = candidate
      console.log(`[queue] Redis 已连接：${candidate.label}`)
      return 'redis'
    } catch (error) {
      const label = target.url ? target.url.replace(/:[^:@/]*@/, ':***@') : target.path
      tried.push(`${label}：${String(error?.message || error).split('\n')[0]}`)
      await candidate?.close().catch(() => {})
    }
  }
  backend = new StoreQueue(store)
  backend.reason = tried.join('；')
  console.log(`[queue] Redis 不可用（${backend.reason}），改用存储层队列`)
  return 'store'
}

export async function queueStatus() {
  return {
    kind: backend?.kind ?? 'none',
    reason: backend?.reason ?? '',
    url: backend?.kind === 'redis' ? backend.url : '',
    pending: backend ? await backend.size() : 0,
  }
}

// worker 进程和 API 进程之间的事件总线：Redis 可用时走 pub/sub，
// 否则 API 进程轮询存储层（见 realtime.ts）。
export const eventBus = {
  handlers: new Set(),
  async start() {
    if (backend?.kind === 'redis') {
      await backend.subscribe((event) => {
        for (const handler of this.handlers) handler(event)
      })
    }
  },
  on(handler) {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  },
  async emit(event) {
    if (backend) await backend.publish(event)
  },
}

// ---- 随包 Redis 的启动（只由 API 进程做） ----
export function redisDataDir() {
  const dir = join(APP_DATA, 'redis')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function cleanupRedisSocket(path) {
  try {
    rmSync(path, { force: true })
  } catch {}
}
