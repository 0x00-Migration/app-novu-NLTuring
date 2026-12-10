// 小的 DOM 工具：创建元素、提示条、时间格式化。
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null) continue
    if (key === 'class') node.className = value
    else if (key === 'style' && typeof value === 'string') node.setAttribute('style', value)
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
    else if (key.startsWith('aria-') || key.startsWith('data-')) node.setAttribute(key, value === true ? '' : String(value))
    else if (key in node && typeof value !== 'object') node[key] = value
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

export function toast(message, kind = 'good') {
  const host = document.querySelector('#toasts')
  if (!host) return
  const node = el('div', { class: `toast ${kind}`, role: 'status' }, message)
  host.append(node)
  setTimeout(() => node.remove(), 4200)
}

export function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return new Intl.DateTimeFormat(navigator.language || 'zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}

export function pageHead(title, subtitle, ...actions) {
  return el(
    'header',
    { class: 'page-head' },
    el('div', {}, el('h1', {}, title), subtitle ? el('p', {}, subtitle) : null),
    actions.length ? el('div', { class: 'row' }, ...actions) : null,
  )
}

export function field(label, input, hint) {
  const wrap = el('label', { class: 'field' }, el('span', {}, label), input)
  if (hint) wrap.append(el('small', { class: 'hint' }, hint))
  return wrap
}

export function empty(message) {
  return el('p', { class: 'empty' }, message)
}
