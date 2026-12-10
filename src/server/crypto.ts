// 口令哈希。Novu 上游用 bcrypt（原生模块），这里按 Dopame 的要求换成纯 JS 的 bcryptjs。
import bcrypt from 'bcryptjs'

const ROUNDS = 10

export function hashPassword(plain) {
  return bcrypt.hashSync(String(plain), ROUNDS)
}

export function verifyPassword(plain, hash) {
  try {
    return bcrypt.compareSync(String(plain), String(hash))
  } catch {
    return false
  }
}

export function newId() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 24)
}

export function newToken() {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}
