// 订阅者：列表 + 渠道偏好开关（关掉某渠道后，该渠道不再生成通知）。
import { api } from '../api.js'
import { t } from '../i18n.js'
import { el, toast, pageHead, field, empty } from '../dom.js'

function subscriberCard(subscriber, ctx, onChange) {
  const channels = ctx.state.channels
  const model = { ...subscriber.preferences }
  const switches = channels.map((channel) => {
    const input = el('input', {
      type: 'checkbox',
      checked: model[channel.id] !== false,
      onchange: () => (model[channel.id] = input.checked),
    })
    return el('label', { class: 'switch' }, input, t(`channel.${channel.id}`))
  })

  const save = el(
    'button',
    {
      type: 'button',
      class: 'primary',
      onclick: async () => {
        save.disabled = true
        try {
          const answer = await api.savePreferences(subscriber.subscriberId, model)
          toast(t('sub.saved'), 'good')
          onChange(answer.subscriber)
        } catch (error) {
          toast(error.message, 'bad')
        } finally {
          save.disabled = false
        }
      },
    },
    t('sub.save'),
  )

  const isSelf = subscriber.subscriberId === ctx.state.subscriber.subscriberId

  return el(
    'div',
    { class: 'item', dataset: { id: subscriber.subscriberId } },
    el(
      'div',
      { class: 'item-head' },
      el(
        'span',
        { class: 'item-title' },
        subscriber.subscriberId,
        isSelf ? el('span', { class: 'tag', style: 'margin-left:8px' }, t('sub.self')) : null,
      ),
      el('span', { class: 'hint' }, [subscriber.firstName, subscriber.lastName].filter(Boolean).join(' ') || subscriber.email || ''),
    ),
    subscriber.topics?.length
      ? el('p', { class: 'item-foot' }, ...subscriber.topics.map((topic) => el('span', { class: 'tag' }, topic)))
      : null,
    el('h3', {}, t('sub.preferences')),
    el('div', { class: 'grid two' }, ...switches),
    el(
      'div',
      { class: 'actions' },
      save,
      isSelf
        ? null
        : el(
            'button',
            {
              type: 'button',
              class: 'danger',
              onclick: async () => {
                if (!confirm(t('sub.delete.confirm', { id: subscriber.subscriberId }))) return
                try {
                  await api.deleteSubscriber(subscriber.subscriberId)
                  onChange(null)
                } catch (error) {
                  toast(error.message, 'bad')
                }
              },
            },
            t('sub.delete'),
          ),
    ),
  )
}

function addForm(ctx, onDone) {
  const id = el('input', { type: 'text', required: 'required' })
  const firstName = el('input', { type: 'text' })
  const lastName = el('input', { type: 'text' })
  const email = el('input', { type: 'email' })
  const topics = el('input', { type: 'text' })
  const error = el('p', { class: 'error', role: 'alert' })
  const save = el('button', { type: 'submit', class: 'primary' }, t('sub.add'))

  return el(
    'form',
    {
      class: 'card',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        save.disabled = true
        try {
          await api.createSubscriber({
            subscriberId: id.value.trim(),
            firstName: firstName.value.trim(),
            lastName: lastName.value.trim(),
            email: email.value.trim(),
            topics: topics.value.split(',').map((s) => s.trim()).filter(Boolean),
          })
          toast(t('sub.add'), 'good')
          onDone()
        } catch (err) {
          error.textContent = err.message
        } finally {
          save.disabled = false
        }
      },
    },
    el('h2', {}, t('sub.add')),
    el(
      'div',
      { class: 'grid two' },
      field(t('sub.id'), id),
      field(t('sub.email'), email, t('common.optional')),
      field(t('sub.firstName'), firstName, t('common.optional')),
      field(t('sub.lastName'), lastName, t('common.optional')),
    ),
    el('div', { class: 'grid', style: 'margin-top:14px' }, field(t('sub.topics'), topics, t('common.optional'))),
    el('div', { class: 'actions' }, save, el('button', { type: 'button', class: 'ghost', onclick: onDone }, t('wf.cancel'))),
    error,
  )
}

export async function renderSubscribers(ctx) {
  const answer = await api.subscribers()
  let subscribers = answer.subscribers ?? []
  const host = el('div')

  const draw = () => {
    host.replaceChildren(
      ...(subscribers.length
        ? subscribers.map((subscriber) =>
            subscriberCard(subscriber, ctx, (updated) => {
              if (!updated) subscribers = subscribers.filter((s) => s.subscriberId !== subscriber.subscriberId)
              else subscribers = subscribers.map((s) => (s.subscriberId === updated.subscriberId ? updated : s))
              draw()
            }),
          )
        : [empty(t('sub.empty'))]),
    )
  }

  const reload = async () => {
    const fresh = await api.subscribers()
    subscribers = fresh.subscribers ?? []
    draw()
  }

  const openAdd = () => host.replaceChildren(addForm(ctx, reload))
  draw()

  return [
    pageHead(
      t('sub.title'),
      t('sub.subtitle'),
      el('button', { type: 'button', class: 'primary', onclick: openAdd }, t('sub.add')),
    ),
    el('p', { class: 'hint' }, t('sub.pref.hint')),
    host,
  ]
}
