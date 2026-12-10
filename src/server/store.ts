// 数据层：优先 MongoDB（现场安装、地址可配置），连不上时退到本地 JSON 文件，
// 这样没装 MongoDB 的机器上应用照样能用，页面会标明当前用的是哪一种。
import { MongoClient } from 'mongodb'
import { readFileSync, writeFileSync, mkdirSync, renameSync, openSync, closeSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { settings, APP_DATA } from './config.js'

export const COLLECTIONS = ['users', 'sessions', 'subscribers', 'workflows', 'messages', 'deliveries', 'jobs']

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function matches(doc, filter) {
  for (const [key, want] of Object.entries(filter || {})) {
    const got = doc[key]
    if (want && typeof want === 'object' && !Array.isArray(want)) {
      if ('$in' in want && !want.$in.includes(got)) return false
      if ('$ne' in want && want.$ne === got) return false
      if ('$gt' in want && !(got > want.$gt)) return false
      if ('$gte' in want && !(got >= want.$gte)) return false
      if ('$lt' in want && !(got < want.$lt)) return false
      if ('$lte' in want && !(got <= want.$lte)) return false
      continue
    }
    if (Array.isArray(got)) {
      if (!got.includes(want)) return false
    } else if (got !== want) return false
  }
  return true
}

function project(doc, fields) {
  if (!fields) return doc
  const out = {}
  for (const key of Object.keys(fields)) if (fields[key]) out[key] = doc[key]
  return { _id: doc._id, ...out }
}

function compare(a, b) {
  if (a === b) return 0
  return a < b ? -1 : 1
}

// ---- 本地文件存储（降级用） ----
// API 进程和 worker 进程都会读写同一批文件：每次操作前重新读盘，写入时用锁文件串行化，
// 落盘走「临时文件 + 改名」，读者不会看到写了一半的文件。
class FileCollection {
  constructor(name) {
    this.name = name
    this.path = join(APP_DATA, 'data', `${name}.json`)
    this.docs = []
  }

  load() {
    try {
      this.docs = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch {
      this.docs = []
    }
  }

  persist() {
    mkdirSync(join(APP_DATA, 'data'), { recursive: true })
    const tmp = `${this.path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(this.docs))
    renameSync(tmp, this.path)
  }

  // 读：先看盘上的最新内容。
  read(filter = {}, options = {}) {
    this.load()
    let rows = this.docs.filter((doc) => matches(doc, filter)).map(clone)
    if (options.sort) {
      const [key, dir] = Object.entries(options.sort)[0]
      rows.sort((a, b) => compare(a[key], b[key]) * (dir < 0 ? -1 : 1))
    }
    if (options.skip) rows = rows.slice(options.skip)
    if (options.limit) rows = rows.slice(0, options.limit)
    if (options.fields) rows = rows.map((doc) => project(doc, options.fields))
    return rows
  }

  // 写：拿锁 → 重新读盘 → 改 → 落盘 → 放锁。
  write(mutate) {
    const lock = `${this.path}.lock`
    mkdirSync(join(APP_DATA, 'data'), { recursive: true })
    for (let attempt = 0; attempt < 100; attempt++) {
      let fd
      try {
        fd = openSync(lock, 'wx')
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        sleep(20)
        continue
      }
      try {
        this.load()
        const result = mutate(this.docs)
        if (result?.changed !== false) this.persist()
        return result?.value ?? 0
      } finally {
        closeSync(fd)
        try {
          unlinkSync(lock)
        } catch {}
      }
    }
    throw new Error(`本地存储忙（${this.name}），稍后再试`)
  }

  find(filter, options) {
    return this.read(filter, options)
  }

  findOne(filter, options) {
    return this.read(filter, { ...options, limit: 1 })[0] ?? null
  }

  count(filter = {}) {
    return this.read(filter).length
  }

  insert(doc) {
    const row = clone(doc)
    this.write((docs) => {
      docs.push(row)
      return { value: clone(row) }
    })
    return clone(row)
  }

  insertMany(list) {
    const rows = list.map(clone)
    this.write((docs) => {
      docs.push(...rows)
      return { value: clone(rows) }
    })
    return clone(rows)
  }

  update(filter, patch) {
    return this.write((docs) => {
      const row = docs.find((doc) => matches(doc, filter))
      if (!row) return { value: 0, changed: false }
      for (const [key, value] of Object.entries(patch)) {
        if (key === '$set') Object.assign(row, clone(value))
        else if (!key.startsWith('$')) row[key] = clone(value)
      }
      return { value: 1 }
    })
  }

  remove(filter) {
    return this.write((docs) => {
      const kept = docs.filter((doc) => !matches(doc, filter))
      const removed = docs.length - kept.length
      docs.length = 0
      docs.push(...kept)
      return { value: removed, changed: removed > 0 }
    })
  }

  ensureIndexes() {}
}

// ---- MongoDB 存储 ----
class MongoCollection {
  constructor(collection) {
    this.collection = collection
  }

  async find(filter = {}, options = {}) {
    let cursor = this.collection.find(filter, options.fields ? { projection: options.fields } : {})
    if (options.sort) cursor = cursor.sort(options.sort)
    if (options.skip) cursor = cursor.skip(options.skip)
    if (options.limit) cursor = cursor.limit(options.limit)
    return cursor.toArray()
  }

  async findOne(filter = {}, options = {}) {
    return this.collection.findOne(filter, options.fields ? { projection: options.fields } : {})
  }

  async count(filter = {}) {
    return this.collection.countDocuments(filter)
  }

  async insert(doc) {
    await this.collection.insertOne(doc)
    return doc
  }

  async insertMany(docs) {
    if (docs.length) await this.collection.insertMany(docs)
    return docs
  }

  async update(filter, patch) {
    const res = await this.collection.updateOne(filter, patch)
    return res.matchedCount
  }

  async remove(filter) {
    const res = await this.collection.deleteMany(filter)
    return res.deletedCount
  }

  async ensureIndexes() {
    const name = this.collection.collectionName
    if (name === 'users') await this.collection.createIndex({ email: 1 }, { unique: true })
    if (name === 'subscribers') await this.collection.createIndex({ subscriberId: 1 }, { unique: true })
    if (name === 'messages') await this.collection.createIndex({ subscriberId: 1, createdAt: -1 })
    if (name === 'jobs') await this.collection.createIndex({ status: 1, runAt: 1 })
  }
}

// 统一的门面：两种实现的方法都是异步的，调用方一视同仁。
class Store {
  kind = 'file'
  reason = '尚未连接'
  client = null
  db = null
  file = {}

  constructor() {
    for (const name of COLLECTIONS) this.file[name] = new FileCollection(name)
  }

  collection(name) {
    if (!COLLECTIONS.includes(name)) throw new Error(`未知的集合 ${name}`)
    return this.kind === 'mongo' ? new MongoCollection(this.db.collection(name)) : this.file[name]
  }

  async connect() {
    if (this.kind === 'mongo') return 'mongo'
    const client = new MongoClient(settings.mongoUrl, {
      serverSelectionTimeoutMS: 1500,
      connectTimeoutMS: 1500,
    })
    try {
      await client.connect()
      const db = client.db(settings.mongoDb)
      await db.command({ ping: 1 })
      this.client = client
      this.db = db
      this.kind = 'mongo'
      this.reason = ''
      for (const name of COLLECTIONS) await new MongoCollection(db.collection(name)).ensureIndexes()
      console.log(`[store] MongoDB 已连接：${settings.mongoUrl}/${settings.mongoDb}`)
    } catch (error) {
      this.reason = String(error?.message || error).split('\n')[0]
      await client.close().catch(() => {})
      if (!this.reported) {
        this.reported = true
        console.log(`[store] MongoDB 不可用（${this.reason}），改用本地文件存储`)
      }
    }
    return this.kind
  }

  // 改过地址后重新连接：先断开，再按新地址连一次。
  async reconnect() {
    if (this.client) {
      await this.client.close().catch(() => {})
      this.client = null
      this.db = null
    }
    this.kind = 'file'
    this.reason = '尚未连接'
    this.reported = false
    return this.connect()
  }

  // 后台重试：只有本地还没写过数据时才自动切过去，免得用户看到数据「消失」。
  startRetry(intervalMs = 20_000) {
    if (this.retryTimer) return
    this.retryTimer = setInterval(async () => {
      if (this.kind === 'mongo') return
      try {
        const empty = await this.isEmpty()
        if (!empty) return
        await this.connect()
      } catch {}
    }, intervalMs)
    this.retryTimer.unref?.()
  }

  async isEmpty() {
    for (const name of COLLECTIONS) {
      if (await this.file[name].count({})) return false
    }
    return true
  }

  async status() {
    return {
      kind: this.kind,
      reason: this.reason,
      url: settings.mongoUrl,
      database: settings.mongoDb,
      counts: {
        subscribers: await this.collection('subscribers').count({}),
        workflows: await this.collection('workflows').count({}),
        messages: await this.collection('messages').count({}),
      },
    }
  }
}

export const store = new Store()
