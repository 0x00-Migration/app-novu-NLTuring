// 任务处理：把队列里的任务取出来投递。
// 同一个 bundle 用 --worker 角色起成独立子进程；起不来时也能在 API 进程里跑。
import { deliver } from './engine.js'

export async function processJob(store, id, emit) {
  const jobs = store.collection('jobs')
  const job = await jobs.findOne({ _id: id })
  if (!job || job.status === 'done' || job.status === 'failed') return
  await jobs.update({ _id: id }, { $set: { status: 'running', attempts: (job.attempts ?? 0) + 1 } })
  try {
    const subscriber = await store.collection('subscribers').findOne({ subscriberId: job.subscriberId })
    if (!subscriber) {
      await jobs.update({ _id: id }, { $set: { status: 'failed', error: '订阅者不存在' } })
      return
    }
    const result = deliver(job, subscriber)
    if (result.message) {
      await store.collection('messages').insert(result.message)
      await emit({ type: 'message', subscriberId: result.message.subscriberId, message: result.message })
    }
    if (result.delivery) await store.collection('deliveries').insert(result.delivery)
    await jobs.update({ _id: id }, { $set: { status: 'done', finishedAt: new Date().toISOString(), error: '' } })
  } catch (error) {
    await jobs.update(
      { _id: id },
      { $set: { status: 'failed', error: String(error?.message || error).split('\n')[0] } },
    )
  }
}

// 延迟步骤：到点的任务排进队列。
export async function scheduleDue(store, queue) {
  const now = new Date().toISOString()
  const due = await store.collection('jobs').find({ status: 'pending', runAt: { $lte: now } }, { limit: 50 })
  for (const job of due) await queue.push(job._id)
  return due.length
}

// 启动时把上次没做完的任务（pending / running）恢复成待调度。
export async function recoverStale(store) {
  const stale = await store.collection('jobs').find({ status: { $in: ['pending', 'running'] } }, { limit: 200 })
  for (const job of stale) {
    if (job.status === 'running') await store.collection('jobs').update({ _id: job._id }, { $set: { status: 'pending' } })
  }
  return stale.length
}

// 不断从队列取任务处理。stop() 返回 true 时退出循环。
export async function runWorker({ store, queue, emit, stop }) {
  let idle = 0
  while (!stop()) {
    try {
      const moved = await scheduleDue(store, queue)
      if (moved) idle = 0
    } catch {}
    let id = null
    try {
      id = await queue.pop(idle > 2 ? 1000 : 2000)
    } catch (error) {
      console.log(`[worker] 取任务失败：${String(error?.message || error).split('\n')[0]}`)
      await new Promise((resolve) => setTimeout(resolve, 500))
      continue
    }
    if (!id) {
      idle++
      continue
    }
    idle = 0
    await processJob(store, id, emit)
  }
}
