// HTTP 接口：认证、工作流、订阅者、收件箱、状态与设置。
import { store } from './store.js'
import { queue, connectQueue, queueStatus, eventBus } from './queue.js'
import { redisStatus } from './redis.js'
import { addClient, connectedCount } from './realtime.js'
import { newId, newToken, hashPassword, verifyPassword } from './crypto.js'
import { DEFAULT_PREFERENCE, CHANNELS, planJobs, selectSubscribers } from './engine.js'
import { settings, saveSettings } from './config.js'

export const runtime = {
  workerMode: 'starting', // child | in-process | starting
  workerPid: 0,
  workerError: '',
  startedAt: new Date().toISOString(),
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

const fail = (message, status = 400) => json({ error: message }, status)

async function body(request) {
  try {
    return await request.json()
  } catch {
    return {}
  }
}

function publicUser(user) {
  return { id: user._id, email: user.email, name: user.name, subscriberId: user.subscriberId }
}

function publicSubscriber(subscriber) {
  return {
    subscriberId: subscriber.subscriberId,
    email: subscriber.email ?? '',
    firstName: subscriber.firstName ?? '',
    lastName: subscriber.lastName ?? '',
    topics: subscriber.topics ?? [],
    preferences: { ...DEFAULT_PREFERENCE, ...(subscriber.preferences ?? {}) },
    createdAt: subscriber.createdAt,
  }
}

async function authenticate(request) {
  const header = request.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) return null
  const session = await store.collection('sessions').findOne({ token })
  if (!session) return null
  const user = await store.collection('users').findOne({ _id: session.userId })
  return user ?? null
}

async function ensureSubscriber(user) {
  const subscribers = store.collection('subscribers')
  let subscriber = await subscribers.findOne({ subscriberId: user.subscriberId })
  if (!subscriber) {
    subscriber = {
      _id: newId(),
      subscriberId: user.subscriberId,
      email: user.email,
      firstName: user.name ?? '',
      lastName: '',
      topics: [],
      preferences: { ...DEFAULT_PREFERENCE },
      createdAt: new Date().toISOString(),
    }
    await subscribers.insert(subscriber)
  }
  return subscriber
}

async function createSession(user) {
  const token = newToken()
  await store.collection('sessions').insert({
    _id: newId(),
    token,
    userId: user._id,
    createdAt: new Date().toISOString(),
  })
  return token
}

function cleanPreferences(input) {
  const preferences = { ...DEFAULT_PREFERENCE }
  for (const channel of CHANNELS) {
    if (typeof input?.[channel.id] === 'boolean') preferences[channel.id] = input[channel.id]
  }
  return preferences
}

function cleanSteps(input) {
  if (!Array.isArray(input)) return []
  return input
    .filter((step) => step && typeof step === 'object')
    .map((step) => ({
      id: String(step.id ?? newId()),
      channel: CHANNELS.some((c) => c.id === step.channel) ? step.channel : 'inApp',
      template: String(step.template ?? ''),
      subject: String(step.subject ?? ''),
      delayMinutes: Math.max(0, Number(step.delayMinutes ?? 0) || 0),
    }))
    .filter((step) => step.template.length > 0)
}

function cleanTrigger(input, fallbackSubscriberIds = []) {
  const type = ['all', 'topic', 'list'].includes(input?.type) ? input.type : 'all'
  if (type === 'topic') return { type, topic: String(input.topic ?? '').trim() }
  if (type === 'list') {
    const ids = Array.isArray(input.subscriberIds) ? input.subscriberIds.map(String) : fallbackSubscriberIds
    return { type, subscriberIds: ids }
  }
  return { type: 'all' }
}

function cleanTopics(input) {
  if (!Array.isArray(input)) return []
  return [...new Set(input.map((topic) => String(topic).trim()).filter(Boolean))]
}

// ---- 路由 ----
const routes = [
  ['GET', '/api/health', async () => json({ ok: true, at: new Date().toISOString() })],

  ['POST', '/api/auth/register', async (request) => {
    const input = await body(request)
    const email = String(input.email ?? '').trim().toLowerCase()
    const password = String(input.password ?? '')
    const name = String(input.name ?? '').trim() || email.split('@')[0]
    if (!email.includes('@')) return fail('请填写有效的邮箱')
    if (password.length < 6) return fail('密码至少 6 位')
    if (await store.collection('users').findOne({ email })) return fail('这个邮箱已经注册过', 409)
    const user = {
      _id: newId(),
      email,
      name,
      passwordHash: hashPassword(password),
      subscriberId: newId(),
      createdAt: new Date().toISOString(),
    }
    await store.collection('users').insert(user)
    await ensureSubscriber(user)
    return json({ token: await createSession(user), user: publicUser(user) }, 201)
  }],

  ['POST', '/api/auth/login', async (request) => {
    const input = await body(request)
    const email = String(input.email ?? '').trim().toLowerCase()
    const user = await store.collection('users').findOne({ email })
    if (!user || !verifyPassword(String(input.password ?? ''), user.passwordHash)) {
      return fail('邮箱或密码不对', 401)
    }
    await ensureSubscriber(user)
    return json({ token: await createSession(user), user: publicUser(user) })
  }],

  ['POST', '/api/auth/logout', async (request) => {
    const header = request.headers.get('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    if (token) await store.collection('sessions').remove({ token })
    return json({ ok: true })
  }],

  ['GET', '/api/auth/me', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const subscriber = await ensureSubscriber(user)
    return json({ user: publicUser(user), subscriber: publicSubscriber(subscriber), channels: CHANNELS })
  }],

  // ---- 工作流 ----
  ['GET', '/api/workflows', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const workflows = await store.collection('workflows').find({}, { sort: { createdAt: -1 } })
    return json({ workflows })
  }],

  ['POST', '/api/workflows', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const input = await body(request)
    const name = String(input.name ?? '').trim()
    const steps = cleanSteps(input.steps)
    if (!name) return fail('请填写工作流名称')
    if (!steps.length) return fail('至少需要一个步骤，并且要有内容')
    const workflow = {
      _id: newId(),
      name,
      description: String(input.description ?? '').trim(),
      trigger: cleanTrigger(input.trigger),
      steps,
      active: input.active !== false,
      environmentId: 'default',
      createdAt: new Date().toISOString(),
    }
    await store.collection('workflows').insert(workflow)
    return json({ workflow }, 201)
  }],

  ['PUT', '/api/workflows/:id', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const existing = await store.collection('workflows').findOne({ _id: params.id })
    if (!existing) return fail('工作流不存在', 404)
    const input = await body(request)
    const patch = {}
    if (typeof input.name === 'string' && input.name.trim()) patch.name = input.name.trim()
    if (typeof input.description === 'string') patch.description = input.description.trim()
    if (input.steps !== undefined) {
      const steps = cleanSteps(input.steps)
      if (!steps.length) return fail('至少需要一个步骤，并且要有内容')
      patch.steps = steps
    }
    if (input.trigger !== undefined) patch.trigger = cleanTrigger(input.trigger)
    if (typeof input.active === 'boolean') patch.active = input.active
    await store.collection('workflows').update({ _id: params.id }, { $set: patch })
    return json({ workflow: await store.collection('workflows').findOne({ _id: params.id }) })
  }],

  ['DELETE', '/api/workflows/:id', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    await store.collection('workflows').remove({ _id: params.id })
    return json({ ok: true })
  }],

  // 触发：从测试页发一次事件。返回排了多少任务、被偏好挡掉多少。
  ['POST', '/api/workflows/:id/trigger', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const workflow = await store.collection('workflows').findOne({ _id: params.id })
    if (!workflow) return fail('工作流不存在', 404)
    if (workflow.active === false) return fail('这个工作流已停用')
    const input = await body(request)
    const payload = input.payload && typeof input.payload === 'object' ? input.payload : {}
    let subscribers = await store.collection('subscribers').find({})
    if (input.toSelf) {
      // 测试页的「只发给自己」：直接对准当前登录用户的订阅者。
      subscribers = subscribers.filter((s) => s.subscriberId === user.subscriberId)
    } else {
      subscribers = selectSubscribers(workflow, subscribers, payload)
    }
    const { jobs, skipped } = planJobs(workflow, subscribers, payload)
    const jobsCollection = store.collection('jobs')
    const now = Date.now()
    const due = []
    for (const job of jobs) {
      await jobsCollection.insert(job)
      if (new Date(job.runAt).getTime() <= now + 1000) due.push(job._id)
    }
    for (const id of due) await queue.push(id)
    return json({
      triggered: jobs.length,
      queued: due.length,
      delayed: jobs.length - due.length,
      skipped: skipped.length,
      skippedDetail: skipped,
      subscribers: subscribers.map((s) => s.subscriberId),
      payload,
    })
  }],

  // ---- 订阅者 ----
  ['GET', '/api/subscribers', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const subscribers = await store.collection('subscribers').find({}, { sort: { createdAt: 1 } })
    return json({ subscribers: subscribers.map(publicSubscriber), channels: CHANNELS })
  }],

  ['POST', '/api/subscribers', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const input = await body(request)
    const subscriberId = String(input.subscriberId ?? '').trim()
    if (!subscriberId) return fail('请填写订阅者标识')
    if (await store.collection('subscribers').findOne({ subscriberId })) return fail('这个订阅者已存在', 409)
    const subscriber = {
      _id: newId(),
      subscriberId,
      email: String(input.email ?? '').trim(),
      firstName: String(input.firstName ?? '').trim(),
      lastName: String(input.lastName ?? '').trim(),
      topics: cleanTopics(input.topics),
      preferences: cleanPreferences(input.preferences),
      createdAt: new Date().toISOString(),
    }
    await store.collection('subscribers').insert(subscriber)
    return json({ subscriber: publicSubscriber(subscriber) }, 201)
  }],

  ['PUT', '/api/subscribers/:id', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const existing = await store.collection('subscribers').findOne({ subscriberId: params.id })
    if (!existing) return fail('订阅者不存在', 404)
    const input = await body(request)
    const patch = {}
    if (typeof input.email === 'string') patch.email = input.email.trim()
    if (typeof input.firstName === 'string') patch.firstName = input.firstName.trim()
    if (typeof input.lastName === 'string') patch.lastName = input.lastName.trim()
    if (input.topics !== undefined) patch.topics = cleanTopics(input.topics)
    if (input.preferences !== undefined) {
      patch.preferences = { ...DEFAULT_PREFERENCE, ...(existing.preferences ?? {}), ...cleanPreferences(input.preferences) }
    }
    await store.collection('subscribers').update({ subscriberId: params.id }, { $set: patch })
    return json({ subscriber: publicSubscriber(await store.collection('subscribers').findOne({ subscriberId: params.id })) })
  }],

  ['PUT', '/api/subscribers/:id/preferences', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const existing = await store.collection('subscribers').findOne({ subscriberId: params.id })
    if (!existing) return fail('订阅者不存在', 404)
    const preferences = { ...DEFAULT_PREFERENCE, ...(existing.preferences ?? {}), ...cleanPreferences(await body(request)) }
    await store.collection('subscribers').update({ subscriberId: params.id }, { $set: { preferences } })
    return json({ subscriber: publicSubscriber(await store.collection('subscribers').findOne({ subscriberId: params.id })) })
  }],

  ['DELETE', '/api/subscribers/:id', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    if (params.id === user.subscriberId) return fail('不能删除自己的订阅者')
    await store.collection('subscribers').remove({ subscriberId: params.id })
    return json({ ok: true })
  }],

  // ---- 收件箱 ----
  ['GET', '/api/inbox', async (request, params, url) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const subscriberId = url.searchParams.get('subscriberId') || user.subscriberId
    const unreadOnly = url.searchParams.get('unread') === '1'
    const filter = { subscriberId }
    if (unreadOnly) filter.read = false
    const all = await store.collection('messages').find(filter, { sort: { createdAt: -1 }, limit: 200 })
    const unread = all.filter((m) => !m.read).length
    return json({ subscriberId, messages: all, unread })
  }],

  ['POST', '/api/messages/:id/read', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    await store.collection('messages').update({ _id: params.id }, { $set: { read: true, readAt: new Date().toISOString() } })
    return json({ ok: true })
  }],

  ['POST', '/api/inbox/read-all', async (request, params, url) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const subscriberId = url.searchParams.get('subscriberId') || user.subscriberId
    const unread = await store.collection('messages').find({ subscriberId, read: false }, { limit: 500 })
    for (const message of unread) {
      await store.collection('messages').update({ _id: message._id }, { $set: { read: true, readAt: new Date().toISOString() } })
    }
    return json({ ok: true, count: unread.length })
  }],

  ['DELETE', '/api/messages/:id', async (request, params) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    await store.collection('messages').remove({ _id: params.id })
    return json({ ok: true })
  }],

  ['GET', '/api/deliveries', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const deliveries = await store.collection('deliveries').find({}, { sort: { createdAt: -1 }, limit: 100 })
    return json({ deliveries })
  }],

  ['GET', '/api/jobs', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const jobs = await store.collection('jobs').find({}, { sort: { createdAt: -1 }, limit: 100 })
    return json({ jobs })
  }],

  // ---- 状态与设置 ----
  ['GET', '/api/status', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    return json({
      store: await store.status(),
      queue: await queueStatus(),
      redis: redisStatus(),
      worker: { mode: runtime.workerMode, pid: runtime.workerPid, error: runtime.workerError },
      realtime: { clients: connectedCount(), transport: 'WebSocket + SSE' },
      startedAt: runtime.startedAt,
      channels: CHANNELS,
    })
  }],

  ['GET', '/api/settings', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    return json({ settings: { mongoUrl: settings.mongoUrl, mongoDb: settings.mongoDb, redisUrl: settings.redisUrl } })
  }],

  ['PUT', '/api/settings', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const input = await body(request)
    const patch = {}
    if (typeof input.mongoUrl === 'string' && input.mongoUrl.trim()) patch.mongoUrl = input.mongoUrl.trim()
    if (typeof input.mongoDb === 'string' && input.mongoDb.trim()) patch.mongoDb = input.mongoDb.trim()
    if (typeof input.redisUrl === 'string') patch.redisUrl = input.redisUrl.trim()
    saveSettings(patch)
    const kind = await store.reconnect()
    await connectQueue(store)
    return json({ settings: { mongoUrl: settings.mongoUrl, mongoDb: settings.mongoDb, redisUrl: settings.redisUrl }, store: kind })
  }],

  ['POST', '/api/settings/test', async (request) => {
    const user = await authenticate(request)
    if (!user) return fail('未登录', 401)
    const input = await body(request)
    const url = String(input.mongoUrl ?? settings.mongoUrl).trim()
    const { MongoClient } = await import('mongodb')
    const client = new MongoClient(url, { serverSelectionTimeoutMS: 2000, connectTimeoutMS: 2000 })
    try {
      await client.connect()
      await client.db(String(input.mongoDb ?? settings.mongoDb)).command({ ping: 1 })
      return json({ ok: true, message: '连接成功' })
    } catch (error) {
      return json({ ok: false, message: String(error?.message || error).split('\n')[0] }, 200)
    } finally {
      await client.close().catch(() => {})
    }
  }],
]

function match(method, pathname) {
  for (const [routeMethod, pattern, handler] of routes) {
    if (routeMethod !== method) continue
    if (pattern === pathname) return { handler, params: {} }
    const wanted = pattern.split('/')
    const got = pathname.split('/')
    if (wanted.length !== got.length) continue
    const params = {}
    let ok = true
    for (let i = 0; i < wanted.length; i++) {
      if (wanted[i].startsWith(':')) params[wanted[i].slice(1)] = decodeURIComponent(got[i])
      else if (wanted[i] !== got[i]) {
        ok = false
        break
      }
    }
    if (ok) return { handler, params }
  }
  return null
}

// SSE：WebSocket 不可用时的备用实时通道。
function sse(request, url) {
  const subscriberId = url.searchParams.get('subscriberId') ?? ''
  if (!subscriberId) return fail('缺少 subscriberId')
  const encoder = new TextEncoder()
  let close = () => {}
  const stream = new ReadableStream({
    start(controller) {
      const send = (payload) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
      const remove = addClient(subscriberId, { send })
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': ping\n\n'))
        } catch {}
      }, 15_000)
      close = () => {
        clearInterval(heartbeat)
        remove()
        try {
          controller.close()
        } catch {}
      }
      request.signal?.addEventListener('abort', close)
    },
    cancel() {
      close()
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    },
  })
}

export async function handleRequest(request, server) {
  const url = new URL(request.url)
  const pathname = url.pathname

  if (pathname === '/api/events') return sse(request, url)

  if (pathname === '/ws') {
    const subscriberId = url.searchParams.get('subscriberId') ?? ''
    if (!subscriberId) return fail('缺少 subscriberId')
    const ok = server.upgrade(request, { data: { subscriberId } })
    return ok ? undefined : fail('WebSocket 升级失败', 400)
  }

  if (pathname.startsWith('/api/')) {
    const found = match(request.method, pathname)
    if (!found) return fail('接口不存在', 404)
    try {
      return await found.handler(request, found.params, url)
    } catch (error) {
      console.error(`[api] ${request.method} ${pathname}:`, error)
      return fail(String(error?.message || error).split('\n')[0], 500)
    }
  }

  // 其他路径交给运行时提供的静态文件（index.html 等）。
  return undefined
}

export function websocketHandlers() {
  return {
    open(socket) {
      const { subscriberId } = socket.data
      socket.unsubscribe = addClient(subscriberId, {
        send: (payload) => socket.send(JSON.stringify(payload)),
      })
    },
    message() {},
    close(socket) {
      socket.unsubscribe?.()
    },
  }
}

export { eventBus }
