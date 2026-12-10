// 工作流：列表 + 新建/编辑表单（名称、订阅规则、步骤）。
import { api } from '../api.js'
import { t } from '../i18n.js'
import { el, toast, pageHead, field, empty } from '../dom.js'

function blankStep(channel = 'inApp') {
  return { id: crypto.randomUUID().slice(0, 8), channel, subject: '', template: '', delayMinutes: 0 }
}

function stepEditor(step, channels, onRemove, onChange) {
  const subject = el('input', { type: 'text', value: step.subject ?? '', oninput: () => (step.subject = subject.value) })
  const template = el('textarea', {
    value: step.template ?? '',
    required: 'required',
    oninput: () => (step.template = template.value),
  })
  const delay = el('input', {
    type: 'number',
    min: '0',
    value: String(step.delayMinutes ?? 0),
    oninput: () => (step.delayMinutes = Number(delay.value) || 0),
  })
  const channel = el(
    'select',
    { onchange: () => (step.channel = channel.value) },
    ...channels.map((c) => el('option', { value: c.id, selected: c.id === step.channel }, t(`channel.${c.id}`))),
  )
  channel.value = step.channel
  const node = el(
    'div',
    { class: 'step' },
    el(
      'div',
      { class: 'step-head' },
      el('strong', {}, t('wf.step.channel')),
      el('button', { type: 'button', class: 'link', onclick: onRemove }, t('wf.remove')),
    ),
    el(
      'div',
      { class: 'grid two' },
      field(t('wf.step.channel'), channel),
      field(t('wf.step.delay'), delay),
    ),
    el('div', { class: 'grid', style: 'margin-top:10px' }, field(t('wf.step.subject'), subject)),
    el(
      'div',
      { class: 'grid', style: 'margin-top:10px' },
      field(t('wf.step.template'), template, t('wf.step.template.hint')),
    ),
  )
  onChange?.(node)
  return node
}

function editor(workflow, ctx, onDone) {
  const channels = ctx.state.channels
  const model = {
    name: workflow?.name ?? '',
    description: workflow?.description ?? '',
    active: workflow?.active !== false,
    trigger: { type: workflow?.trigger?.type ?? 'all', topic: workflow?.trigger?.topic ?? '', subscriberIds: workflow?.trigger?.subscriberIds ?? [] },
    steps: workflow?.steps?.length ? workflow.steps.map((s) => ({ ...s })) : [blankStep()],
  }

  const name = el('input', { type: 'text', required: 'required', value: model.name, oninput: () => (model.name = name.value) })
  const description = el('input', { type: 'text', value: model.description, oninput: () => (model.description = description.value) })
  const active = el('input', { type: 'checkbox', checked: model.active, onchange: () => (model.active = active.checked) })

  const topic = el('input', {
    type: 'text',
    value: model.trigger.topic,
    oninput: () => (model.trigger.topic = topic.value),
  })
  const selected = el(
    'select',
    { multiple: 'multiple', size: '4', onchange: () => (model.trigger.subscriberIds = [...selected.selectedOptions].map((o) => o.value)) },
    ...ctx.subscribers.map((s) =>
      el('option', { value: s.subscriberId, selected: model.trigger.subscriberIds.includes(s.subscriberId) }, s.subscriberId),
    ),
  )

  const triggerType = el(
    'select',
    {
      onchange: () => {
        model.trigger.type = triggerType.value
        topicWrap.hidden = triggerType.value !== 'topic'
        listWrap.hidden = triggerType.value !== 'list'
      },
    },
    ...['all', 'topic', 'list'].map((type) => el('option', { value: type }, t(`wf.trigger.${type}`))),
  )
  triggerType.value = model.trigger.type
  const topicWrap = field(t('wf.topic'), topic)
  const listWrap = field(t('wf.trigger.list'), selected)
  topicWrap.hidden = model.trigger.type !== 'topic'
  listWrap.hidden = model.trigger.type !== 'list'

  const stepsHost = el('div')
  const drawSteps = () => {
    stepsHost.replaceChildren(
      ...model.steps.map((step, index) =>
        stepEditor(
          step,
          channels,
          () => {
            model.steps.splice(index, 1)
            drawSteps()
          },
        ),
      ),
    )
  }
  drawSteps()

  const error = el('p', { class: 'error', role: 'alert' })
  const save = el('button', { type: 'submit', class: 'primary' }, t('wf.save'))

  const form = el(
    'form',
    {
      class: 'card',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        save.disabled = true
        try {
          const payload = {
            name: model.name.trim(),
            description: model.description.trim(),
            active: model.active,
            trigger: model.trigger,
            steps: model.steps,
          }
          if (workflow?._id) await api.updateWorkflow(workflow._id, payload)
          else await api.createWorkflow(payload)
          toast(t('wf.save'), 'good')
          onDone()
        } catch (err) {
          error.textContent = err.message
        } finally {
          save.disabled = false
        }
      },
    },
    el('h2', {}, workflow?._id ? t('wf.edit') : t('wf.new')),
    el('div', { class: 'grid two' }, field(t('wf.name'), name), field(t('wf.description'), description)),
    el(
      'div',
      { class: 'grid two', style: 'margin-top:14px' },
      field(t('wf.trigger'), triggerType),
      el('label', { class: 'switch' }, active, t('wf.active')),
    ),
    el('div', { class: 'grid', style: 'margin-top:14px' }, topicWrap, listWrap),
    el('h3', {}, t('wf.steps')),
    el('p', { class: 'hint' }, t('wf.inAppOnly')),
    stepsHost,
    el(
      'div',
      { class: 'actions' },
      save,
      el(
        'button',
        {
          type: 'button',
          class: 'ghost',
          onclick: () => {
            model.steps.push(blankStep())
            drawSteps()
          },
        },
        t('wf.addStep'),
      ),
      el('button', { type: 'button', class: 'ghost', onclick: onDone }, t('wf.cancel')),
    ),
    error,
  )
  return form
}

export async function renderWorkflows(ctx) {
  const host = el('div')
  const answer = await api.workflows()
  const subscribers = await api.subscribers()
  ctx.subscribers = subscribers.subscribers ?? []
  let workflows = answer.workflows ?? []

  const drawList = () => {
    host.replaceChildren(
      ...(workflows.length
        ? workflows.map((workflow) =>
            el(
              'div',
              { class: 'item' },
              el(
                'div',
                { class: 'item-head' },
                el('span', { class: 'item-title' }, workflow.name),
                el('time', { datetime: workflow.createdAt }, formatCreated(workflow.createdAt)),
              ),
              workflow.description ? el('p', { class: 'item-body' }, workflow.description) : null,
              el(
                'div',
                { class: 'item-foot' },
                el(
                  'span',
                  { class: `tag ${workflow.active === false ? 'off' : 'on'}` },
                  t(workflow.active === false ? 'wf.inactive' : 'wf.active'),
                ),
                el('span', { class: 'tag' }, t('wf.count', { count: (workflow.steps ?? []).length })),
                el(
                  'span',
                  { class: 'tag' },
                  t(`wf.trigger.${workflow.trigger?.type ?? 'all'}`),
                ),
                el('button', { type: 'button', class: 'link', onclick: () => openEditor(workflow) }, t('wf.edit')),
                el(
                  'button',
                  {
                    type: 'button',
                    class: 'link',
                    onclick: async () => {
                      if (!confirm(t('wf.delete.confirm', { name: workflow.name }))) return
                      try {
                        await api.deleteWorkflow(workflow._id)
                        workflows = workflows.filter((w) => w._id !== workflow._id)
                        drawList()
                      } catch (error) {
                        toast(error.message, 'bad')
                      }
                    },
                  },
                  t('wf.delete'),
                ),
              ),
              el(
                'ul',
                { class: 'list', style: 'margin-top:10px' },
                ...(workflow.steps ?? []).map((step) =>
                  el(
                    'li',
                    { class: 'item' },
                    el('div', { class: 'item-head' }, el('span', { class: 'item-title' }, t(`channel.${step.channel}`))),
                    el('p', { class: 'item-body' }, step.template),
                  ),
                ),
              ),
            ),
          )
        : [empty(t('wf.empty'))]),
    )
  }

  const openEditor = (workflow) => {
    host.replaceChildren(editor(workflow, ctx, reload))
  }

  const reload = async () => {
    const fresh = await api.workflows()
    workflows = fresh.workflows ?? []
    drawList()
  }

  drawList()

  return [
    pageHead(
      t('wf.title'),
      t('wf.subtitle'),
      el('button', { type: 'button', class: 'primary', onclick: () => openEditor(null) }, t('wf.new')),
    ),
    host,
  ]
}

function formatCreated(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(navigator.language || 'zh-CN', { dateStyle: 'medium' }).format(date)
}
