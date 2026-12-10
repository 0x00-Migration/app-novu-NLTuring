# Novu · 通知中心（Dopame OS 迁移版）

把开源项目 [Novu](https://github.com/novuhq/novu)（★ 40k+，MIT）迁移到 Dopame OS 的版本。

原项目是一个通知基础设施平台，功能面很宽。本迁移版按项目卡的范围实现**站内信通知**这条主线：
注册登录 → 建通知工作流 → 触发后收件箱实时收到 → 改订阅者偏好后不再收到。

## 与原项目的关系

| | 原项目 Novu | 本迁移版 |
|---|---|---|
| 形态 | pnpm monorepo：NestJS API + 多个 worker + React 控制台 + 独立的 WebSocket 服务 | 单个 Dopame 应用：一个 Bun 后端同时拉起 api / worker / ws，前端是单个页面 |
| 存储 | MongoDB（必需） | MongoDB 优先；连不上自动退到本地文件存储 |
| 队列 | Redis + BullMQ（必需） | 随包 Redis 优先；连不上自动退到存储层队列 |
| 口令哈希 | `bcrypt`（原生模块） | `bcryptjs`（纯 JS，Dopame 的 acdev 不接受原生模块） |
| 企业版 | `enterprise/packages` 下为专有许可 | **未使用任何企业版代码** |
| 界面 | React + Mantine | 纯 DOM，无框架 |

许可证：原项目 `enterprise/packages` 之外的部分为 MIT（Copyright (c) 2019 Noti-fire Apps Ltd.）。
本仓库的改动部分按同样的 MIT 许可公开，见 [LICENSE](./LICENSE)。

## 核心功能（对应项目卡四条验收项）

1. **注册登录** —— 邮箱 + 密码（bcryptjs 哈希），会话存在服务端。
2. **建一个站内信通知工作流** —— 工作流由订阅规则（所有订阅者 / 按主题 / 指定订阅者）和若干步骤组成，
   每个步骤选渠道、写标题和内容模板。
3. **从测试页触发，收件箱实时收到** —— 「测试触发」页带一段 JSON 触发工作流，
   worker 投递后收件箱通过 WebSocket 实时出现新消息（WS 不可用时退回 SSE，再退回轮询）。
4. **改订阅者偏好后不再收到** —— 「订阅者」页可以逐个渠道开关偏好，
   关掉后触发时该渠道不再生成任务，触发结果里会写明被挡掉几条。

### 模板变量

内容模板里可以用 `{{变量名}}` 引用触发数据，用 `{{subscriber.firstName}}` 引用订阅者字段。
例如模板 `你好 {{subscriber.firstName}}，{{plan}} 套餐已上线新功能：{{feature}}`，
配合触发数据 `{"plan":"pro","feature":"实时通知"}`，收到的消息是
「你好 林夏，pro 套餐已上线新功能：实时通知」。

## 新功能（原项目没有的）

原项目必须连 MongoDB 和 Redis 才能跑，也没有面向 Dopame 的能力声明。本迁移版加了下面四项，
每一项都能单独验证：

| 新功能 | 原项目 | 本迁移版 | 怎么验证 |
|---|---|---|---|
| 1. 没有外部依赖也能跑 | 必须 MongoDB + Redis，缺一个就起不来 | 存储、队列、实时推送各有退路，缺任何一个都照常完成四条验收项 | 不装 MongoDB、不放 `bin/redis-server` 直接启动，走一遍四条验收项（`acdev test` 跑的就是这一级） |
| 2. 运行级别自省 | 没有 | 「设置」页如实显示存储 / 队列 / Redis / worker / 实时各在哪一级，以及降级的具体原因 | 打开「设置」页，看「运行状态」 |
| 3. 总管 AI 可调用的动作 | 只有 HTTP API，没有 Dopame 的 actions | 声明 10 个动作，覆盖四条验收项 | `acdev action novu <动作>`，见[下文](#总管-ai-可以调用的动作) |
| 4. 随包 Redis 自动拉起 | Redis 要自己部署 | `bin/redis-server` 随包，启动时自动拉起，只监听 unix socket，不占 TCP 端口 | 在 Linux 上启动后看「设置」页的 Redis 是否显示「运行中」 |

验证状态：1、2、3 已在 Windows 的 acdev 运行时里验证过；4 只验证到打包这一层
（`acdev build` 的产物里有这个二进制、git 里带执行位），Linux 上的实际运行还没验证。

## 运行架构

```
┌─────────────────────────── 一个 Dopame 应用 ───────────────────────────┐
│                                                                        │
│  窗口（index.html + src/）                                              │
│    │ fetch('/api/…')            WebSocket /ws  ·  SSE /api/events      │
│    ▼                                                                   │
│  后端 server.ts（同一个 bundle）                                        │
│    ├─ api      HTTP 接口：认证 / 工作流 / 订阅者 / 收件箱 / 状态         │
│    ├─ ws       实时推送：按 subscriberId 扇出                           │
│    └─ worker   子进程（`bun server.js --worker`），从队列取任务投递      │
│                                                                        │
│  队列：Redis（随包，unix socket）→ 存储层 jobs 集合                     │
│  存储：MongoDB（现场安装）→ 本地 JSON 文件                              │
└────────────────────────────────────────────────────────────────────────┘
```

后端**不监听 TCP 端口**：`acdev` 把 `listen()` 换成了 unix socket，
页面用同源的 `/api/…` 或 `localhost:<端口>` 都能访问到自己的后端。

## 依赖与降级

应用启动时按下面的顺序尝试，任何一环连不上都会退到下一级，**功能不受影响**，
当前实际用的是哪一级在「设置」页如实显示。

| 组件 | 首选 | 退路 | 怎么配 |
|---|---|---|---|
| 数据存储 | MongoDB | 本地 JSON 文件（`$ACDE_APP_DATA/data/`） | 设置页填地址，或环境变量 `NOVU_MONGO_URL` / `NOVU_MONGO_DB` |
| 任务队列 | 随包 Redis（unix socket） | 存储层上的 `jobs` 集合 | 随包已带；也可在设置页填外部 Redis 地址 / `NOVU_REDIS_URL` |
| 实时推送 | WebSocket | SSE → 轮询存储层 | 自动 |
| Worker | 独立子进程 | API 进程内 | 自动 |

**MongoDB 需要现场安装。** 没启动时应用会用本地文件存储并照常工作，
设置页会显示「本地文件（MongoDB 未启动）」和具体的连接错误。
默认地址 `mongodb://127.0.0.1:27017`，可在设置页改，也可以先点「测试连接」。

**Redis 随包带上。** `bin/redis-server` 已在仓库里（Redis 6.2.14，Linux x86_64，
BSD-3-Clause，来源与校验和见 `bin/README.md`），构建时由 `backend.files` 带进包，
应用启动时自动拉起并只监听 unix socket，不占 TCP 端口。它只依赖 glibc 基础库
（最高 GLIBC 2.14），不需要 OpenSSL、systemd 或 jemalloc。

在 Windows / macOS 上应用会跳过它（那是 Linux 二进制），队列走存储层，照常工作。

## 安装与使用

```bash
bun install          # 依赖：bcryptjs、mongodb、redis
acdev check          # 检查配置
acdev build          # 构建到 .acde/
acdev dev            # 在 acdev 运行时里跑，改代码自动刷新
acdev test           # 跑 e2e 测试（需要 Bun）
```

在 Dopame OS 上只要装构建出的应用就能启动，不需要另外装任何东西。

界面语言跟随系统语言（`navigator.language`），中文系统显示中文，其余显示英文。
下面的步骤按英文界面写，中文界面是同一位置的对应文案。

### 走一遍四条验收项

1. 打开应用 → 「Register」注册一个账号（密码至少 6 位），注册后自动登录进收件箱。
2. 左侧「Workflows」→「New workflow」：
   - Name 填 `上线通知`
   - Subscription rule 选 `All subscribers`
   - 步骤的 Channel 选 `In-app`，Subject 填 `新功能上线`，
     Content template 填 `你好 {{subscriber.firstName}}，{{plan}} 套餐已上线新功能：{{feature}}`
   - 点「Save」
3. 左侧「Test trigger」：Payload 填 `{"plan":"pro","feature":"实时通知"}`，点「Trigger」。
   结果显示 `triggered=1 queued=1 skipped=0`。
4. 左侧「Inbox」：立刻看到「你好 林夏，pro 套餐已上线新功能：实时通知」，
   左侧栏底部提示「Live connection established」。
5. 左侧「Subscribers」：找到标了 `you` 的卡片，**取消勾选「In-app」**，点「Save」。
6. 再回到「Test trigger」点一次「Trigger」：结果显示
   `No jobs queued (1 blocked by subscriber preferences)`，收件箱不再有新消息。

### 自动化测试

`e2e/novu.e2e.ts` 里有 5 个测试，每个测试拿一个全新的隔离会话，在真实运行时里走上面的流程：

| 测试 | 验证什么 |
|---|---|
| 注册后进入收件箱，实时连接建立 | 注册登录 + WebSocket 连通 |
| 建一个站内信工作流，列表里能看到 | 验收项 2 |
| 从测试页触发，收件箱实时收到，模板变量已替换 | 验收项 3（不刷新页面） |
| 改订阅者偏好后不再收到 | 验收项 4（先确认能收到，再关掉，再触发被挡掉） |
| 设置页如实显示当前运行级别 | 存储 / 队列 / worker 状态可见 |

`acdev test` 在 Windows 上 5 个全部通过。

### 每条核心功能的验证步骤

| 验收项 | 怎么验 | 期望 |
|---|---|---|
| 注册登录 | 注册页填邮箱、密码 → 提交 | 进入收件箱，侧栏显示邮箱 |
| 建站内信工作流 | 工作流页新建，步骤渠道选站内信 → 保存 | 列表里出现该工作流和它的步骤 |
| 测试页触发后实时收到 | 测试触发页选该工作流 → 触发 → 看收件箱 | 无需刷新，消息自己出现，模板变量已替换 |
| 改偏好后不再收到 | 订阅者页关掉站内信 → 保存 → 再触发 | 触发结果 `skipped=1`，收件箱没有新消息 |

## 总管 AI 可以调用的动作

应用在 `acde.config.jsonc` 的 `actions` 里声明了 10 个动作，页面一加载就注册处理函数
（`src/agent-actions.js`），所以**登录页上也能调用 `register` / `login`**。
动作走的是和界面同一套后端接口，AI 做的和人在界面上做的等价。

| 动作 | 作用 | 对应验收项 |
|---|---|---|
| `register` | 注册并登录 | 注册登录 |
| `login` / `logout` | 登录 / 退出 | 注册登录 |
| `list-workflows` | 列出工作流 | — |
| `create-workflow` | 新建工作流（必须含 `inApp` 步骤，否则拒绝） | 建站内信工作流 |
| `trigger-workflow` | 触发工作流；`waitForDelivery` 会等投递完再返回 `delivered` | 测试页触发 |
| `read-inbox` | 读收件箱，可只读未读 | 收件箱实时收到 |
| `list-subscribers` | 列出订阅者和渠道偏好 | — |
| `set-preferences` | 改渠道偏好 | 改偏好后不再收到 |
| `status` | 运行状态：存储 / 队列 / Redis / worker / 实时各在哪一级 | — |

用 `acdev action` 可以像总管 AI 那样调用：

```bash
acdev action novu register '{"email":"ai@test.com","password":"secret123","name":"AI"}'
acdev action novu create-workflow '{"name":"上线通知","trigger":{"type":"all"},
  "steps":[{"channel":"inApp","subject":"新功能上线","template":"你好 {{subscriber.firstName}}，{{feature}} 已上线"}]}'
acdev action novu trigger-workflow '{"workflowName":"上线通知","payload":{"feature":"实时通知"},"toSelf":true,"waitForDelivery":true}'
acdev action novu read-inbox '{}'
acdev action novu set-preferences '{"preferences":{"inApp":false}}'
acdev action novu trigger-workflow '{"workflowName":"上线通知","payload":{},"toSelf":true}'
# 最后一次触发返回 triggered=0 skipped=1，收件箱没有新消息
```

## 目录结构

```
server.ts                应用入口：api + ws + worker 子进程
src/server/
  config.ts              运行配置（环境变量 > settings.json）
  store.ts               数据层：MongoDB / 本地文件，跨进程安全写入
  queue.ts               队列：Redis / 存储层；事件总线
  redis.ts               随包 Redis 的启动与停止
  engine.ts              通知引擎：模板渲染、订阅匹配、偏好过滤
  worker.ts              任务处理、延迟调度、启动恢复
  realtime.ts            WebSocket / SSE 扇出与轮询兜底
  http.ts                HTTP 接口与路由
  crypto.ts              口令哈希（bcryptjs）、id 与 token
src/
  main.js                页面骨架：登录页 + 五个页面
  agent-actions.js       总管 AI 动作的处理函数
  api.js                 后端接口封装
  dom.js                 DOM 小工具
  i18n.js, locales/      中英文案
  pages/                 inbox / workflows / test / subscribers / settings
  styles.css
bin/                     随包的原生程序（redis-server 放这里）
```

## 已知问题与差异

- **只实现了站内信主线。** 邮件、短信、推送三种渠道在界面上可以选、偏好可以关，
  但触发后只记录一条投递记录（`deliveries` 集合），不真正外发——原项目这些渠道要连外部服务商并自带密钥。
- **没有原项目的多环境、集成、模板管理、翻译、digest 等功能。** 超出项目卡范围，未迁移。
- **前端是重写的，不是原项目的 React 控制台。** 原控制台依赖的一批库在 acde 运行时里不可用
  （例如 CDN 模块、Service Worker），所以按同样的信息结构重新实现。
- **本地文件存储没有索引和事务**，数据量很大时（十万条以上）会变慢；正式使用建议启动 MongoDB。
- **worker 是独立子进程，**但和 API 共用同一份存储实现；Redis 不可用时两边通过存储层队列协作，
  取任务靠存储层的「认领」标记避免重复处理。
- **Redis 随包路径只在 Linux 上生效，而 Linux 上的实际运行还没验证过。**
  `bin/redis-server` 是 Linux x86_64 的 ELF，在 Windows / macOS 上应用会跳过它，
  队列退到存储层（5 个 e2e 测试跑的就是这一级）。Linux 上走 Redis 的那一级
  （启动随包进程、连 unix socket、worker 从 Redis 取任务）需要在 Dopame OS 里实测确认。
- **e2e 测试只在 Windows 上跑过。** `acdev test` 需要 Bun 和 GPU（无 GPU 的 Linux CI 要装
  `mesa-vulkan-drivers` 走 lavapipe 软件渲染），Dopame OS 上的验证是手工做的，没有自动化。
- **界面文案有中英两套**，语言跟随系统语言，没有做语言切换开关。

## 使用的 AI 工具

本迁移由 AI 编码助手（ZCode）辅助完成：阅读 acdev 文档与 SDK 类型、编写后端与前端代码、
在 acdev 运行时里实测四条验收功能、编写并运行 e2e 测试。代码由人工审阅后提交。

## 署名

- 原项目 [novuhq/novu](https://github.com/novuhq/novu)，Copyright (c) 2019 Noti-fire Apps Ltd.，MIT 许可。
- 本迁移版未使用原项目 `enterprise/packages` 下的任何代码（那部分是 Novu 专有许可）。
