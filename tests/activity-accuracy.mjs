// v0.1.2: host idle reminder must respect real session state (running / waiting for approval or user input),
// and conference_complete's partial semantics must be clearly documented in the tool schema.
import { createInstance, makeChecks } from './lib/harness.mjs'

process.env.WHALEMEETING_TIME_TICK_MS = '40'
process.env.WHALEMEETING_HOST_IDLE_MS = '150'
const h = await createInstance()
const { check, finish } = makeChecks()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const idleReminders = () => h.box['s-A'].steers.filter((t) => t.includes('主持人提醒')).length
try {
  const cfg = {
    title: '忙闲与 partial 说明测试', goal: '验证长任务运行中不误催活跃，结束后才提醒；检查 partial 工具说明', generalNotes: '',
    stages: [{ key: 's', name: '阶段', goal: '持续工作', hostSessionId: 's-A', members: ['s-A', 's-B'], specialRequirements: [] }],
    edges: [],
  }
  const c = await h.dev('create', { config: JSON.stringify(cfg) })
  check(c.ok === true, 'meeting created')
  const mid = c.meeting.id
  let st = await h.dev('start', { meeting: mid })
  check(st.ok === true && st.meeting?.state === 'ACTIVE', 'meeting started')
  h.box['s-A'].steers.length = 0

  // 1) Host is inside a long-running turn: real session state says running=true -> no "please be active" idle reminder.
  h.states['s-A'].running = true
  await sleep(320)
  check(idleReminders() === 0, 'host in a long-running turn is not falsely reminded to be active')

  // 2) Turn ends (running=false, no pending input): after the idle threshold, exactly a genuine idle reminder is sent.
  h.states['s-A'].running = false
  await sleep(360)
  const afterIdle = idleReminders()
  check(afterIdle >= 1, 'genuinely idle host receives the host-idle reminder after the threshold')

  // 3) Host waiting for user approval/input is still active, not idle: no additional reminder.
  h.states['s-A'].pendingInput = ['approval']
  await sleep(320)
  check(idleReminders() === afterIdle, 'host waiting for user approval/input is not falsely reminded to be active')
  h.states['s-A'].pendingInput = []

  // 4) Partial result semantics are explicit in the tool description/parameters.
  const tool = h.tools.get('conference_complete')
  const desc = `${tool?.description || ''}\n${tool?.parameters?.properties?.result?.description || ''}\n${tool?.parameters?.properties?.partialReason?.description || ''}`
  check(desc.includes('目标没有全部达成') || desc.includes('目标未全部达成'), 'conference_complete explains partial is for not-fully-achieved goals with usable partial results')
  check(desc.includes('partialReason') && (desc.includes('还差什么') || desc.includes('还缺什么')), 'conference_complete requires partialReason to state what is missing/why')
  check(desc.includes('不会暂停') || desc.includes('不暂停'), 'conference_complete explains partial continues to downstream without pausing')
  check(desc.includes('不要用 completed 掩盖') || desc.includes('不要写 completed 掩盖') || desc.includes('不要写 completed'), 'conference_complete warns against using completed to hide known gaps')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('activity-accuracy')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
