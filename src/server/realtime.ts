// 实时推送：页面通过 WebSocket（或 SSE）订阅某个订阅者的收件箱。
// Redis 可用时 worker 发的事件走 pub/sub；不可用时 API 进程轮询存储层，两条路都往这里汇。
import { eventBus } from './queue.js'

const clients = new Map() // subscriberId -> Set<client>
const seen = new Set() // 已经推过的消息 id，避免 pub/sub 和轮询重复推送
const seenOrder = []
let poller = null
let lastSeen = ''

function remember(id) {
  seen.add(id)
  seenOrder.push(id)
  if (seenOrder.length > 500) seen.delete(seenOrder.shift())
}

function fanout(event) {
  if (event?.type === 'message' && event.message?._id) {
    if (seen.has(event.message._id)) return
    remember(event.message._id)
  }
  const targets = clients.get(event.subscriberId)
  if (!targets) return
  for (const client of targets) {
    try {
      client.send(event)
    } catch {}
  }
}

// client 只需要一个 send(payload)。返回取消订阅的函数。
export function addClient(subscriberId, client) {
  if (!clients.has(subscriberId)) clients.set(subscriberId, new Set())
  clients.get(subscriberId).add(client)
  try {
    client.send({ type: 'ready', subscriberId })
  } catch {}
  return () => {
    const targets = clients.get(subscriberId)
    if (!targets) return
    targets.delete(client)
    if (!targets.size) clients.delete(subscriberId)
  }
}

export function connectedCount() {
  let total = 0
  for (const set of clients.values()) total += set.size
  return total
}

// 轮询兜底：每隔一会儿看看存储层里有没有新的站内信。
// 消息按 createdAt 递增，记住最后一条就能只取增量。
export function startPolling(store, intervalMs = 500) {
  if (poller) return
  const tick = async () => {
    try {
      const latest = await store.collection('messages').find({}, { sort: { createdAt: -1 }, limit: 1 })
      const newest = latest[0]
      if (!newest) return
      if (!lastSeen) {
        lastSeen = newest.createdAt
        return
      }
      if (newest.createdAt <= lastSeen) return
      const fresh = await store.collection('messages').find(
        { createdAt: { $gt: lastSeen } },
        { sort: { createdAt: 1 }, limit: 100 },
      )
      for (const message of fresh) fanout({ type: 'message', subscriberId: message.subscriberId, message })
      lastSeen = newest.createdAt
    } catch {}
  }
  poller = setInterval(tick, intervalMs)
  poller.unref?.()
}

export async function startRealtime(store) {
  eventBus.on(fanout)
  await eventBus.start()
  startPolling(store)
}
