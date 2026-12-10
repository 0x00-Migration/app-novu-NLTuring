// 收件箱：列出站内信，并通过 WebSocket 实时接收新消息（连不上时退回 SSE）。
import { api } from '../api.js'
import { t } from '../i18n.js'
import { el, toast, formatTime, pageHead, empty } from '../dom.js'

let socket = null
let source = null
let retry = null
let onMessage = null
let onLive = null

function closeTransport() {
  if (socket) {
    socket.onclose = null
    socket.onerror = null
    socket.close()
    socket = null
  }
  if (source) {
    source.close()
    source = null
  }
  if (retry) {
    clearTimeout(retry)
    retry = null
  }
}

export function stopInbox() {
  closeTransport()
  onMessage = null
  onLive = null
}

function handle(event) {
  if (event?.type === 'message' && onMessage) onMessage(event.message)
  if (event?.type === 'ready' && onLive) onLive(true)
}

// 先试 WebSocket；失败后退到 SSE；两条都不通就定时重试。
function connect(subscriberId) {
  closeTransport()
  const useSse = () => {
    try {
      source = new EventSource(`/api/events?subscriberId=${encodeURIComponent(subscriberId)}`)
      source.onmessage = (message) => {
        try {
          handle(JSON.parse(message.data))
        } catch {}
      }
      source.onopen = () => onLive?.(true)
      source.onerror = () => {
        onLive?.(false)
        closeTransport()
        retry = setTimeout(() => connect(subscriberId), 2000)
      }
    } catch {
      onLive?.(false)
      retry = setTimeout(() => connect(subscriberId), 2000)
    }
  }

  try {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    socket = new WebSocket(`${scheme}://${location.host}/ws?subscriberId=${encodeURIComponent(subscriberId)}`)
    socket.onmessage = (message) => {
      try {
        handle(JSON.parse(message.data))
      } catch {}
    }
    socket.onopen = () => onLive?.(true)
    socket.onclose = () => {
      onLive?.(false)
      socket = null
      // WebSocket 断了：先试 SSE，再整体重连。
      useSse()
    }
    socket.onerror = () => {
      socket?.close()
    }
  } catch {
    useSse()
  }
}

export async function renderInbox({ state, setUnread, setLive }) {
  const subscriberId = state.subscriber.subscriberId
  const list = el('ul', { class: 'list' })
  const summary = el('p', { class: 'hint' })

  const markAll = el(
    'button',
    {
      type: 'button',
      class: 'ghost',
      onclick: async () => {
        try {
          await api.markAllRead(subscriberId)
          for (const item of list.children) item.classList.remove('unread')
          await refresh()
        } catch (error) {
          toast(error.message, 'bad')
        }
      },
    },
    t('inbox.markAll'),
  )

  function draw(message) {
    const item = el(
      'li',
      { class: `item${message.read ? '' : ' unread'}`, dataset: { id: message._id } },
      el(
        'div',
        { class: 'item-head' },
        el('span', { class: 'item-title' }, message.subject || message.workflowName || t('app.name')),
        el('time', { datetime: message.createdAt }, formatTime(message.createdAt)),
      ),
      el('p', { class: 'item-body' }, message.content),
      el(
        'div',
        { class: 'item-foot' },
        el('span', { class: 'tag' }, t('inbox.from', { name: message.workflowName || t('app.name') })),
        message.read
          ? null
          : el(
              'button',
              {
                type: 'button',
                class: 'link',
                onclick: async () => {
                  try {
                    await api.markRead(message._id)
                    item.classList.remove('unread')
                    await refresh()
                  } catch (error) {
                    toast(error.message, 'bad')
                  }
                },
              },
              t('inbox.markRead'),
            ),
        el(
          'button',
          {
            type: 'button',
            class: 'link',
            onclick: async () => {
              try {
                await api.deleteMessage(message._id)
                item.remove()
                await refresh()
              } catch (error) {
                toast(error.message, 'bad')
              }
            },
          },
          t('inbox.delete'),
        ),
      ),
    )
    return item
  }

  async function refresh() {
    const answer = await api.inbox(subscriberId)
    const messages = answer.messages ?? []
    list.replaceChildren(...messages.map(draw))
    if (!messages.length) list.replaceChildren(el('li', {}, empty(t('inbox.empty'))))
    summary.textContent = answer.unread ? t('inbox.unread', { count: answer.unread }) : ''
    setUnread(answer.unread ?? 0)
    return answer
  }

  await refresh()

  onMessage = async (message) => {
    if (!message || message.subscriberId !== subscriberId) return
    const existing = list.querySelector(`[data-id="${message._id}"]`)
    if (existing) return
    if (list.querySelector('.empty')) list.replaceChildren()
    list.prepend(draw(message))
    toast(message.subject || message.workflowName || t('app.name'), 'good')
    try {
      const answer = await api.inbox(subscriberId)
      setUnread(answer.unread ?? 0)
      summary.textContent = answer.unread ? t('inbox.unread', { count: answer.unread }) : ''
    } catch {}
  }
  onLive = (live) => setLive(live)
  connect(subscriberId)

  return [
    pageHead(t('inbox.title'), t('inbox.subtitle'), markAll),
    el('div', { class: 'card' }, summary, list),
  ]
}
