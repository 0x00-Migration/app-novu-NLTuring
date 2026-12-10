// 后端接口的薄封装：统一带 token、统一把错误变成可显示的文字。
const TOKEN_KEY = 'novu.token'

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {}
}

async function request(method, path, body) {
  const token = getToken()
  const response = await fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { error: text }
  }
  if (!response.ok) {
    const error = new Error(data?.error || `请求失败（${response.status}）`)
    error.status = response.status
    throw error
  }
  return data
}

export const api = {
  register: (payload) => request('POST', '/api/auth/register', payload),
  login: (payload) => request('POST', '/api/auth/login', payload),
  logout: () => request('POST', '/api/auth/logout'),
  me: () => request('GET', '/api/auth/me'),

  workflows: () => request('GET', '/api/workflows'),
  createWorkflow: (payload) => request('POST', '/api/workflows', payload),
  updateWorkflow: (id, payload) => request('PUT', `/api/workflows/${encodeURIComponent(id)}`, payload),
  deleteWorkflow: (id) => request('DELETE', `/api/workflows/${encodeURIComponent(id)}`),
  trigger: (id, payload) => request('POST', `/api/workflows/${encodeURIComponent(id)}/trigger`, payload),

  subscribers: () => request('GET', '/api/subscribers'),
  createSubscriber: (payload) => request('POST', '/api/subscribers', payload),
  updateSubscriber: (id, payload) => request('PUT', `/api/subscribers/${encodeURIComponent(id)}`, payload),
  savePreferences: (id, preferences) =>
    request('PUT', `/api/subscribers/${encodeURIComponent(id)}/preferences`, preferences),
  deleteSubscriber: (id) => request('DELETE', `/api/subscribers/${encodeURIComponent(id)}`),

  inbox: (subscriberId) =>
    request('GET', `/api/inbox${subscriberId ? `?subscriberId=${encodeURIComponent(subscriberId)}` : ''}`),
  markRead: (id) => request('POST', `/api/messages/${encodeURIComponent(id)}/read`),
  markAllRead: (subscriberId) =>
    request('POST', `/api/inbox/read-all${subscriberId ? `?subscriberId=${encodeURIComponent(subscriberId)}` : ''}`),
  deleteMessage: (id) => request('DELETE', `/api/messages/${encodeURIComponent(id)}`),
  deliveries: () => request('GET', '/api/deliveries'),
  jobs: () => request('GET', '/api/jobs'),

  status: () => request('GET', '/api/status'),
  settings: () => request('GET', '/api/settings'),
  saveSettings: (payload) => request('PUT', '/api/settings', payload),
  testConnection: (payload) => request('POST', '/api/settings/test', payload),
}
