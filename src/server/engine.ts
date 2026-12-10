// 通知引擎：把一次触发展开成若干条投递任务，每条任务按订阅者的偏好决定发不发。
// worker 进程和 API 进程共用这一份代码。
import { newId } from './crypto.js'

export const DEFAULT_PREFERENCE = {
  inApp: true,
  email: true,
  sms: false,
  push: false,
}

export const CHANNELS = [
  { id: 'inApp', label: '站内信' },
  { id: 'email', label: '邮件' },
  { id: 'sms', label: '短信' },
  { id: 'push', label: '推送' },
]

// 模板变量：{{name}} 这样的占位符，用触发时带的数据替换。
export function render(template, payload = {}) {
  return String(template ?? '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (all, key) => {
    const value = key.split('.').reduce((acc, part) => (acc == null ? acc : acc[part]), payload)
    return value == null ? all : String(value)
  })
}

// 找出这次触发要通知的订阅者：按工作流的订阅规则匹配。
export function selectSubscribers(workflow, allSubscribers, payload) {
  const rule = workflow.trigger?.subscribers ?? { type: 'all' }
  if (rule.type === 'list') {
    const ids = new Set(rule.subscriberIds ?? [])
    return allSubscribers.filter((s) => ids.has(s.subscriberId))
  }
  if (rule.type === 'topic') {
    const topic = String(rule.topic ?? '').trim()
    if (!topic) return []
    return allSubscribers.filter((s) => Array.isArray(s.topics) && s.topics.includes(topic))
  }
  return allSubscribers
}

// 把一次触发变成待办任务。返回 { jobs, skipped }，skipped 记下被偏好挡掉的。
export function planJobs(workflow, subscribers, payload, now = new Date()) {
  const jobs = []
  const skipped = []
  for (const subscriber of subscribers) {
    const preferences = { ...DEFAULT_PREFERENCE, ...(subscriber.preferences ?? {}) }
    for (const step of workflow.steps ?? []) {
      const channel = step.channel ?? 'inApp'
      if (preferences[channel] === false) {
        skipped.push({ subscriberId: subscriber.subscriberId, channel })
        continue
      }
      jobs.push({
        _id: newId(),
        workflowId: workflow._id,
        workflowName: workflow.name,
        stepId: step.id ?? channel,
        channel,
        subscriberId: subscriber.subscriberId,
        environmentId: workflow.environmentId,
        payload,
        content: render(step.template, { ...payload, subscriber }),
        subject: render(step.subject ?? workflow.name, { ...payload, subscriber }),
        status: 'pending',
        attempts: 0,
        runAt: new Date(now.getTime() + Number(step.delayMinutes ?? 0) * 60_000).toISOString(),
        createdAt: now.toISOString(),
      })
    }
  }
  return { jobs, skipped }
}

// 执行一条任务：站内信落库并生成消息，其他渠道只记一条投递记录。
export function deliver(job, subscriber, now = new Date()) {
  const base = {
    _id: newId(),
    jobId: job._id,
    environmentId: job.environmentId,
    subscriberId: job.subscriberId,
    workflowId: job.workflowId,
    workflowName: job.workflowName,
    channel: job.channel,
    subject: job.subject,
    content: job.content,
    payload: job.payload,
    createdAt: now.toISOString(),
    read: false,
  }
  if (job.channel === 'inApp') return { message: base, delivery: null }
  return {
    message: null,
    delivery: {
      _id: newId(),
      jobId: job._id,
      channel: job.channel,
      subscriberId: job.subscriberId,
      environmentId: job.environmentId,
      workflowName: job.workflowName,
      subject: job.subject,
      content: job.content,
      createdAt: now.toISOString(),
    },
  }
}
