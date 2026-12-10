// 四条验收项的端到端测试：在真实运行时里走一遍注册 → 建工作流 → 触发 → 收件箱 → 改偏好。
// 每个测试都有独立的会话，互不干扰。
import { test, expect } from 'acdev/test'

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`

async function register(app, email, name = 'E2E') {
  await app.getByRole('tab', { name: 'Register' }).click()
  await app.getByRole('textbox', { name: 'Email' }).fill(email)
  await app.getByRole('textbox', { name: /Name/ }).fill(name)
  await app.getByRole('textbox', { name: /Password/ }).fill('secret123')
  await app.getByRole('button', { name: 'Register and sign in' }).click()
  await expect(app.getByRole('heading', { name: 'Inbox' })).toBeVisible()
}

async function createWorkflow(app, name) {
  await app.getByRole('button', { name: 'Workflows' }).click()
  await app.getByRole('button', { name: 'New workflow' }).click()
  // name 用精确匹配：模板输入框的提示里也带 name 这个词。
  await app.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await app.getByRole('textbox', { name: 'Subject', exact: true }).fill('新功能上线')
  await app
    .getByRole('textbox', { name: /Content template/ })
    .fill('你好 {{subscriber.firstName}}，{{feature}} 已上线')
  await app.getByRole('button', { name: 'Save' }).click()
  await expect(app.getByText(name)).toBeVisible()
}

async function trigger(app, payload) {
  await app.getByRole('button', { name: 'Test trigger' }).click()
  await app.getByRole('textbox', { name: /Payload/ }).fill(JSON.stringify(payload))
  // exact：侧栏的「Test trigger」也会匹配到「Trigger」。
  await app.getByRole('button', { name: 'Trigger', exact: true }).click()
}

test('注册后进入收件箱，实时连接建立', async ({ app }) => {
  await register(app!, `e2e-${stamp()}@test.com`)
  await expect(app!.getByText('Live connection established')).toBeVisible()
  await expect(app!.getByText('The inbox is empty.')).toBeVisible()
})

test('建一个站内信工作流，列表里能看到', async ({ app }) => {
  await register(app!, `e2e-${stamp()}@test.com`)
  const name = `工作流 ${stamp()}`
  await createWorkflow(app!, name)
  await expect(app!.getByText('In-app')).toBeVisible()
  await expect(app!.getByText('你好 {{subscriber.firstName}}，{{feature}} 已上线')).toBeVisible()
})

test('从测试页触发，收件箱实时收到，模板变量已替换', async ({ app }) => {
  await register(app!, `e2e-${stamp()}@test.com`, '林夏')
  await createWorkflow(app!, `触发 ${stamp()}`)

  await trigger(app!, { feature: '实时通知' })
  await expect(app!.getByText(/jobs queued/)).toBeVisible()

  // 不刷新页面，消息自己出现在收件箱。
  await app!.getByRole('button', { name: /Inbox/ }).click()
  await expect(app!.getByText('你好 林夏，实时通知 已上线')).toBeVisible()
  await expect(app!.getByText('1 unread')).toBeVisible()
})

test('改订阅者偏好后不再收到', async ({ app }) => {
  await register(app!, `e2e-${stamp()}@test.com`)
  const name = `偏好 ${stamp()}`
  await createWorkflow(app!, name)

  // 先确认能收到。
  await trigger(app!, { feature: '第一次' })
  await app!.getByRole('button', { name: /Inbox/ }).click()
  await expect(app!.getByText('你好 E2E，第一次 已上线')).toBeVisible()

  // 关掉站内信偏好。
  // 同一轮测试里数据会累积，订阅者可能不止一个：用 filter 按「you」标记只取自己的卡片。
  // （locator(selector, { hasText }) 的第二个参数会被忽略，必须用 filter。）
  await app!.getByRole('button', { name: 'Subscribers' }).click()
  const self = app!.locator('.item').filter({ hasText: 'you' })
  await self.getByRole('checkbox', { name: 'In-app' }).uncheck()
  await self.getByRole('button', { name: 'Save' }).click()
  await expect(app!.getByText('Preferences saved')).toBeVisible()

  // 再触发：被偏好挡掉。
  await trigger(app!, { feature: '第二次' })
  await expect(app!.getByText(/blocked by subscriber preferences/)).toBeVisible()

  await app!.getByRole('button', { name: /Inbox/ }).click()
  await expect(app!.getByText('你好 E2E，第二次 已上线')).not.toBeVisible()
  await expect(app!.getByText('你好 E2E，第一次 已上线')).toBeVisible()
})

test('设置页如实显示当前运行级别', async ({ app }) => {
  await register(app!, `e2e-${stamp()}@test.com`)
  await app!.getByRole('button', { name: 'Settings' }).click()
  await expect(app!.getByRole('heading', { name: 'Runtime status' })).toBeVisible()
  // 存储和队列都至少给出一行状态，不隐瞒降级。
  await expect(app!.getByText('Data store')).toBeVisible()
  await expect(app!.getByText('Job queue')).toBeVisible()
  await expect(app!.getByText('Worker')).toBeVisible()
})
