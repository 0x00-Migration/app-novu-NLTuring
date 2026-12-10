// 设置：运行状态（存储 / 队列 / Redis / worker / 实时）与连接配置。
import { api } from '../api.js'
import { t } from '../i18n.js'
import { el, toast, pageHead, field } from '../dom.js'

function tag(text, kind = '') {
  return el('span', { class: `tag ${kind}` }, text)
}

function statusCard(status) {
  const storeText =
    status.store.kind === 'mongo' ? t('set.store.mongo') : t('set.store.file')
  const queueText = status.queue.kind === 'redis' ? t('set.queue.redis') : t('set.queue.store')
  const workerText =
    status.worker.mode === 'child'
      ? t('set.worker.child')
      : status.worker.mode === 'in-process'
        ? t('set.worker.inprocess')
        : t('set.worker.starting')

  return el(
    'div',
    { class: 'card' },
    el('h2', {}, t('set.status')),
    el(
      'dl',
      { class: 'kv' },
      el('dt', {}, t('set.store')),
      el('dd', {}, tag(storeText, status.store.kind === 'mongo' ? 'on' : 'off'), status.store.reason ? ` ${status.store.reason}` : ''),
      el('dt', {}, t('set.queue')),
      el('dd', {}, tag(queueText, status.queue.kind === 'redis' ? 'on' : 'off'), status.queue.reason ? ` ${status.queue.reason}` : ''),
      el('dt', {}, t('set.redis')),
      el('dd', {}, tag(status.redis.running ? t('set.redis.running') : t('set.redis.stopped'), status.redis.running ? 'on' : 'off'), status.redis.error ? ` ${status.redis.error}` : ''),
      el('dt', {}, t('set.worker')),
      el('dd', {}, tag(workerText, status.worker.mode === 'child' ? 'on' : 'off'), status.worker.pid ? ` pid ${status.worker.pid}` : '', status.worker.error ? ` ${status.worker.error}` : ''),
      el('dt', {}, t('set.realtime')),
      el('dd', {}, tag(status.realtime.transport, 'on'), ` · ${status.realtime.clients} 连接`),
    ),
  )
}

export async function renderSettings() {
  const host = el('div')
  let status = await api.status()
  const settings = await api.settings()

  const mongoUrl = el('input', { type: 'text', value: settings.settings.mongoUrl })
  const mongoDb = el('input', { type: 'text', value: settings.settings.mongoDb })
  const redisUrl = el('input', { type: 'text', value: settings.settings.redisUrl, placeholder: 'redis://127.0.0.1:6379' })
  const message = el('p', { class: 'hint', role: 'status' })
  const save = el('button', { type: 'submit', class: 'primary' }, t('set.save'))
  const test = el('button', { type: 'button', class: 'ghost' }, t('set.test'))

  const refresh = async () => {
    status = await api.status()
    host.replaceChildren(statusCard(status))
  }

  test.addEventListener('click', async () => {
    test.disabled = true
    test.textContent = t('set.testing')
    try {
      const answer = await api.testConnection({ mongoUrl: mongoUrl.value.trim(), mongoDb: mongoDb.value.trim() })
      message.textContent = answer.message
      message.className = answer.ok ? 'hint ok' : 'hint error'
    } catch (error) {
      message.textContent = error.message
      message.className = 'hint error'
    } finally {
      test.disabled = false
      test.textContent = t('set.test')
    }
  })

  const form = el(
    'form',
    {
      class: 'card',
      onsubmit: async (event) => {
        event.preventDefault()
        save.disabled = true
        try {
          await api.saveSettings({
            mongoUrl: mongoUrl.value.trim(),
            mongoDb: mongoDb.value.trim(),
            redisUrl: redisUrl.value.trim(),
          })
          toast(t('set.saved'), 'good')
          await refresh()
        } catch (error) {
          toast(error.message, 'bad')
        } finally {
          save.disabled = false
        }
      },
    },
    el('h2', {}, t('set.mongo')),
    el('p', { class: 'hint' }, t('set.mongo.hint')),
    el('div', { class: 'grid two' }, field(t('set.mongo'), mongoUrl), field(t('set.mongoDb'), mongoDb)),
    el('div', { class: 'grid', style: 'margin-top:14px' }, field(t('set.redisUrl'), redisUrl)),
    el('div', { class: 'actions' }, save, test, el('button', { type: 'button', class: 'ghost', onclick: refresh }, t('set.refresh'))),
    message,
  )

  host.replaceChildren(statusCard(status))

  return [pageHead(t('set.title'), t('set.subtitle')), host, form]
}
