// 总管 AI 的入口：应用在 acde.config.jsonc 里声明的每个 action，都在这里注册处理函数。
// 动作直接走同一套后端接口，所以 AI 做的和人在界面上做的等价。
import { actions } from 'acde:actions'
import { api, setToken } from './api.js'

// 后端接口要 token；动作里登录/注册成功后把 token 存起来，后续动作才有效。
let current = null // 当前登录用户（动作之间共享，不依赖页面是否已渲染）

function fail(code, message) {
  return { error: { code, message } }
}

function needUser() {
  if (!current) return fail('unauthenticated', '还没有登录，先调用 register 或 login')
  return null
}

function pickWorkflow(workflows, args) {
  if (args.workflowId) return workflows.find((w) => w._id === args.workflowId)
  if (args.workflowName) return workflows.find((w) => w.name === args.workflowName)
  if (workflows.length === 1) return workflows[0]
  return null
}

const handlers = {
  async register(args) {
    const answer = await api.register({
      email: String(args.email ?? ''),
      password: String(args.password ?? ''),
      name: String(args.name ?? ''),
    })
    setToken(answer.token)
    current = answer.user
    return { ok: true, output: { user: answer.user } }
  },

  async login(args) {
    const answer = await api.login({
      email: String(args.email ?? ''),
      password: String(args.password ?? ''),
    })
    setToken(answer.token)
    current = answer.user
    return { ok: true, output: { user: answer.user } }
  },

  async logout() {
    await api.logout()
    setToken('')
    current = null
    return { ok: true, output: { loggedOut: true } }
  },

  async 'list-workflows'() {
    const denied = needUser()
    if (denied) return denied
    const answer = await api.workflows()
    return { ok: true, output: { workflows: answer.workflows } }
  },

  async 'create-workflow'(args) {
    const denied = needUser()
    if (denied) return denied
    const steps = Array.isArray(args.steps) ? args.steps : []
    if (!steps.some((step) => (step.channel ?? 'inApp') === 'inApp')) {
      return fail('invalid_input', '至少需要一个 channel 为 inApp 的步骤，否则收件箱收不到')
    }
    const answer = await api.createWorkflow({
      name: String(args.name ?? ''),
      description: String(args.description ?? ''),
      trigger: args.trigger ?? { type: 'all' },
      steps,
    })
    return { ok: true, output: { workflow: answer.workflow } }
  },

  async 'trigger-workflow'(args) {
    const denied = needUser()
    if (denied) return denied
    const list = await api.workflows()
    const workflow = pickWorkflow(list.workflows ?? [], args)
    if (!workflow) {
      return fail('not_found', '找不到工作流：给出 workflowId 或 workflowName')
    }
    const answer = await api.trigger(workflow._id, {
      payload: args.payload ?? {},
      toSelf: args.toSelf === true,
    })
    let delivered
    if (args.waitForDelivery) {
      // 等 worker 投递完再回话，最多 5 秒。
      const deadline = Date.now() + 5000
      const before = (await api.inbox()).messages.length
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        if ((await api.inbox()).messages.length > before) break
      }
      delivered = (await api.inbox()).messages.length - before
    }
    return {
      ok: true,
      output: {
        workflow: { _id: workflow._id, name: workflow.name },
        triggered: answer.triggered,
        queued: answer.queued,
        delayed: answer.delayed,
        skipped: answer.skipped,
        skippedDetail: answer.skippedDetail,
        ...(delivered === undefined ? {} : { delivered }),
      },
    }
  },

  async 'read-inbox'(args) {
    const denied = needUser()
    if (denied) return denied
    const answer = await api.inbox(args.subscriberId)
    const messages = args.unreadOnly ? (answer.messages ?? []).filter((m) => !m.read) : (answer.messages ?? [])
    return { ok: true, output: { subscriberId: answer.subscriberId, unread: answer.unread, messages } }
  },

  async 'list-subscribers'() {
    const denied = needUser()
    if (denied) return denied
    const answer = await api.subscribers()
    return { ok: true, output: { subscribers: answer.subscribers } }
  },

  async 'set-preferences'(args) {
    const denied = needUser()
    if (denied) return denied
    const subscriberId = args.subscriberId || current.subscriberId
    const answer = await api.savePreferences(subscriberId, args.preferences ?? {})
    return { ok: true, output: { subscriber: answer.subscriber } }
  },

  async status() {
    const denied = needUser()
    if (denied) return denied
    return { ok: true, output: await api.status() }
  },
}

const registered = new Map()

// 页面一加载就注册：登录页上也能调用 register / login。
export function installActions(onAuthChange) {
  if (!actions) return
  for (const [name, handler] of Object.entries(handlers)) {
    if (registered.has(name)) continue
    const off = actions.handle(name, async (args, call) => {
      try {
        const result = await handler(args ?? {})
        if (result?.ok && (name === 'register' || name === 'login' || name === 'logout')) {
          await onAuthChange?.(current)
        }
        return result
      } catch (error) {
        return fail('failed', String(error?.message || error).split('\n')[0])
      }
    })
    registered.set(name, off)
  }
}

export function setCurrentUser(user) {
  current = user
}

export function getCurrentUser() {
  return current
}
