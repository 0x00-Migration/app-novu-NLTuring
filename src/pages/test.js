// 测试触发：选一个工作流，带一段 JSON 数据触发一次，并显示排入了多少任务。
import { api } from '../api.js'
import { t } from '../i18n.js'
import { el, toast, pageHead, field, empty } from '../dom.js'

const SAMPLE = {
  name: 'Demo',
  plan: 'pro',
}

export async function renderTest({ state }) {
  const answer = await api.workflows()
  const workflows = (answer.workflows ?? []).filter((w) => w.active !== false)

  if (!workflows.length) {
    return [pageHead(t('test.title'), t('test.subtitle')), el('div', { class: 'card' }, empty(t('test.noWorkflow')))]
  }

  const select = el(
    'select',
    {},
    ...workflows.map((w) => el('option', { value: w._id }, `${w.name}（${t(`wf.trigger.${w.trigger?.type ?? 'all'}`)}）`)),
  )
  const payload = el('textarea', { spellcheck: 'false' }, JSON.stringify(SAMPLE, null, 2))
  const toSelf = el('input', { type: 'checkbox', checked: true })
  const result = el('div', { class: 'result', hidden: 'hidden' })
  const error = el('p', { class: 'error', role: 'alert' })
  const send = el('button', { type: 'submit', class: 'primary' }, t('test.send'))

  const form = el(
    'form',
    {
      class: 'card',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        let data
        try {
          data = JSON.parse(payload.value || '{}')
        } catch {
          error.textContent = t('test.payload.invalid')
          return
        }
        send.disabled = true
        try {
          const answer2 = await api.trigger(select.value, { payload: data, toSelf: toSelf.checked })
          const lines = [
            answer2.queued || answer2.triggered
              ? t('test.sent', { queued: answer2.queued ?? 0, skipped: answer2.skipped ?? 0 })
              : t('test.none', { skipped: answer2.skipped ?? 0 }),
            `${t('test.result')}：triggered=${answer2.triggered} queued=${answer2.queued} delayed=${answer2.delayed} skipped=${answer2.skipped}`,
          ]
          if (answer2.skippedDetail?.length) {
            lines.push(
              ...answer2.skippedDetail.map(
                (item) => `  · ${item.subscriberId}：${t(`channel.${item.channel}`)} ${t('sub.pref.hint')}`,
              ),
            )
          }
          result.textContent = lines.join('\n')
          result.hidden = false
          toast(lines[0], answer2.triggered ? 'good' : 'bad')
        } catch (err) {
          error.textContent = err.message
        } finally {
          send.disabled = false
        }
      },
    },
    el('h2', {}, t('test.title')),
    el('div', { class: 'grid' }, field(t('test.workflow'), select)),
    el('div', { class: 'grid', style: 'margin-top:14px' }, field(t('test.payload'), payload)),
    el('div', { class: 'row', style: 'margin-top:12px' }, el('label', { class: 'switch' }, toSelf, t('test.toSelf'))),
    el('div', { class: 'actions' }, send),
    error,
    result,
  )

  return [pageHead(t('test.title'), t('test.subtitle')), form]
}
