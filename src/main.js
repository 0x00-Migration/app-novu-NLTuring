// 页面骨架：登录页 + 五个页面（收件箱 / 工作流 / 测试触发 / 订阅者 / 设置）。
// 没有框架，纯 DOM；每个页面模块导出 render(ctx)，自己负责取数和交互。
import { api, getToken, setToken } from './api.js'
import { t, translate } from './i18n.js'
import { el, toast, formatTime } from './dom.js'
import { installActions, setCurrentUser } from './agent-actions.js'
import { renderInbox, stopInbox } from './pages/inbox.js'
import { renderWorkflows } from './pages/workflows.js'
import { renderTest } from './pages/test.js'
import { renderSubscribers } from './pages/subscribers.js'
import { renderSettings } from './pages/settings.js'

const app = document.querySelector('#app')

const PAGES = [
  { id: 'inbox', render: renderInbox },
  { id: 'workflows', render: renderWorkflows },
  { id: 'test', render: renderTest },
  { id: 'subscribers', render: renderSubscribers },
  { id: 'settings', render: renderSettings },
]

const state = {
  user: null,
  subscriber: null,
  channels: [],
  page: 'inbox',
  unread: 0,
  live: false,
}

export { state }

// ---- 登录页 ----
function renderAuth(mode = 'login') {
  stopInbox()
  app.replaceChildren()
  app.setAttribute('aria-busy', 'false')
  const form = el('form', { class: 'grid' })
  const email = el('input', { type: 'email', name: 'email', required: 'required', autocomplete: 'username' })
  const password = el('input', {
    type: 'password',
    name: 'password',
    required: 'required',
    minlength: '6',
    autocomplete: mode === 'login' ? 'current-password' : 'new-password',
  })
  const name = el('input', { type: 'text', name: 'name', autocomplete: 'name' })
  const error = el('p', { class: 'error', role: 'alert' })
  const submit = el('button', { type: 'submit', class: 'primary' })

  const field = (label, input, hint) => {
    const wrap = el('label', { class: 'field' }, el('span', {}, label), input)
    if (hint) wrap.append(el('small', { class: 'hint' }, hint))
    return wrap
  }

  const build = (nextMode) => {
    mode = nextMode
    error.textContent = ''
    form.replaceChildren(
      field(t('auth.email'), email),
      ...(mode === 'register' ? [field(t('auth.name'), name, t('common.optional'))] : []),
      field(t('auth.password'), password, mode === 'register' ? t('auth.password.hint') : ''),
      submit,
      error,
    )
    submit.textContent = t(mode === 'login' ? 'auth.submit.login' : 'auth.submit.register')
    for (const tab of tabs.children) tab.setAttribute('aria-selected', String(tab.dataset.mode === mode))
    name.required = false
  }

  const tabs = el(
    'div',
    { class: 'tabs', role: 'tablist' },
    ...['login', 'register'].map((m) =>
      el('button', { type: 'button', role: 'tab', 'data-mode': m, onclick: () => build(m) }, t(`auth.tab.${m}`)),
    ),
  )

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    error.textContent = ''
    submit.disabled = true
    try {
      const payload = { email: email.value.trim(), password: password.value }
      if (mode === 'register') payload.name = name.value.trim()
      const answer = mode === 'login' ? await api.login(payload) : await api.register(payload)
      setToken(answer.token)
      await enter()
    } catch (err) {
      error.textContent = err.message
    } finally {
      submit.disabled = false
    }
  })

  const card = el(
    'div',
    { class: 'card' },
    el('h1', {}, t('auth.title')),
    el('p', { class: 'hint' }, t('auth.subtitle')),
    tabs,
    form,
  )
  build(mode)
  app.append(el('div', { class: 'auth' }, card))
  email.focus()
}

// ---- 主界面 ----
let mainEl = null
let navEl = null
let unreadEl = null
let liveEl = null

function renderShell() {
  app.replaceChildren()
  app.setAttribute('aria-busy', 'false')

  navEl = el('nav', { class: 'nav' })
  unreadEl = el('span', { class: 'badge', hidden: 'hidden' })
  liveEl = el('p', { class: 'hint' })
  mainEl = el('main', { class: 'main' })

  const items = PAGES.map((page) => {
    const button = el('button', { type: 'button', onclick: () => go(page.id) }, t(`nav.${page.id}`))
    if (page.id === 'inbox') button.append(unreadEl)
    navEl.append(button)
    return { id: page.id, button }
  })

  const side = el(
    'aside',
    { class: 'side' },
    el('div', { class: 'brand' }, el('img', { src: './icon.svg', alt: '' }), t('app.name')),
    navEl,
    el(
      'div',
      { class: 'side-foot' },
      liveEl,
      el('p', { class: 'who' }, el('strong', {}, state.user.name || state.user.email), ` · ${state.user.email}`),
      el('button', { type: 'button', class: 'ghost', onclick: logout }, t('nav.logout')),
    ),
  )

  app.append(el('div', { class: 'shell' }, side, mainEl))
  shellItems = items
}

let shellItems = []

export function setUnread(count) {
  state.unread = count
  if (!unreadEl) return
  unreadEl.textContent = String(count)
  unreadEl.hidden = count === 0
}

export function setLive(live) {
  state.live = live
  if (!liveEl) return
  liveEl.textContent = live ? t('inbox.live') : t('inbox.offline')
  liveEl.className = live ? 'hint ok' : 'hint warn'
}

async function go(pageId) {
  const page = PAGES.find((p) => p.id === pageId)
  if (!page || !mainEl) return
  stopInbox()
  state.page = pageId
  for (const item of shellItems) {
    if (item.id === pageId) item.button.setAttribute('aria-current', 'page')
    else item.button.removeAttribute('aria-current')
  }
  mainEl.replaceChildren(el('p', { class: 'muted' }, t('common.loading')))
  try {
    const view = await page.render({ main: mainEl, state, setUnread, setLive, go })
    if (view) mainEl.replaceChildren(...(Array.isArray(view) ? view : [view]))
  } catch (error) {
    mainEl.replaceChildren(
      el(
        'div',
        { class: 'card' },
        el('h2', {}, t('common.error')),
        el('p', { class: 'error' }, error.message),
        el('button', { type: 'button', class: 'ghost', onclick: () => go(pageId) }, t('common.retry')),
      ),
    )
  }
}

async function logout() {
  try {
    await api.logout()
  } catch {}
  setToken('')
  state.user = null
  state.subscriber = null
  renderAuth()
}

async function enter() {
  try {
    const me = await api.me()
    state.user = me.user
    state.subscriber = me.subscriber
    state.channels = me.channels
    setCurrentUser(me.user)
  } catch {
    setToken('')
    setCurrentUser(null)
    renderAuth()
    return
  }
  renderShell()
  await go('inbox')
}

async function boot() {
  translate()
  // 先注册总管 AI 的动作：登录页上也要能调用 register / login。
  installActions(async (user) => {
    if (!user) {
      state.user = null
      state.subscriber = null
      renderAuth()
      return
    }
    await enter()
  })
  if (!getToken()) {
    renderAuth()
    return
  }
  await enter()
}

boot().catch((error) => {
  console.error(error)
  app.replaceChildren(el('p', { class: 'boot error' }, error.message))
})

export { formatTime, toast }
