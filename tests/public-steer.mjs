// Public-pool reminder must use the soft-steer queue (native steer at agent/turn-stopping), never the user followup queue.
import { createInstance, makeChecks } from './lib/harness.mjs'

const h = await createInstance()
const { check, finish } = makeChecks()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const publicReminderCount = (sid) => h.box[sid].steers.filter((t) => t.includes('公开池有')).length
const publicFollowupCount = (sid) => h.box[sid].followups.filter((t) => t.includes('公开池有')).length
try {
  const cfg = {
    title: '公开池软提醒测试', goal: '验证公开池提醒走 soft-steer 队列', generalNotes: '',
    enable_public_pool: true, enable_public_pool_reminder: true, public_reminder_interval_sec: 1,
    stages: [{ key: 's', name: '讨论', goal: '讨论', hostSessionId: 's-A', members: ['s-A', 's-B'], specialRequirements: [] }],
    edges: [],
  }
  const c = await h.dev('create', { config: JSON.stringify(cfg) })
  check(c.ok === true && c.meeting?.enable_public_pool === true && c.meeting?.enable_public_pool_reminder === true, 'meeting created with public pool + reminder enabled')
  const mid = c.meeting.id, sid = c.meeting.stages[0].id
  let st = await h.dev('start', { meeting: mid }); check(st.ok === true && st.meeting?.state === 'ACTIVE', 'meeting started')
  h.box['s-A'].steers.length = 0; h.box['s-B'].steers.length = 0

  // 1) Both members idle: next tick should deliver reminder via steer; no followup/user-queue copy.
  let pub = await h.callTool('conference_send', 's-B', { stageId: sid, to: 'all', visibility: 'public', body: '公开消息一号' })
  check(pub.ok === true && pub.json?.ok === true, 'B sends public message')
  await sleep(1300)
  check(publicReminderCount('s-A') >= 1 && publicReminderCount('s-B') >= 1, 'idle members receive public-pool reminder through steer channel')
  check(publicFollowupCount('s-A') === 0 && publicFollowupCount('s-B') === 0, 'public-pool reminder never enters followup user queue')
  const firstA = publicReminderCount('s-A'), firstB = publicReminderCount('s-B')
  await sleep(1200)
  check(publicReminderCount('s-A') === firstA && publicReminderCount('s-B') === firstB, 'cursor advanced; same reminder is not duplicated on later ticks')

  // 2) Busy member: reminder is queued (not steered mid-turn), then drained by native steer at agent/turn-stopping.
  h.emit('session/event', { id: 's-A' }, { type: 'turn/start' })
  pub = await h.callTool('conference_send', 's-B', { stageId: sid, to: 'all', visibility: 'public', body: '公开消息二号' })
  check(pub.ok === true && pub.json?.ok === true, 'B sends second public message while A is busy')
  await sleep(1300)
  check(publicReminderCount('s-A') === firstA, 'busy A does not get an immediate steer mid-turn; reminder stays queued')
  check(publicReminderCount('s-B') >= firstB + 1, 'idle B gets the second reminder through steer')
  check(publicFollowupCount('s-A') === 0 && publicFollowupCount('s-B') === 0, 'second reminder also never enters followup user queue')
  h.emit('agent/turn-stopping', { agent: h.box['s-A'].agent, turn: 1 })
  await sleep(30)
  check(publicReminderCount('s-A') === firstA + 1, 'queued reminder drains via native steer at agent/turn-stopping')
  check(publicFollowupCount('s-A') === 0, 'drained reminder still not in followup user queue')

  // 3) Busy queue dedupes: without turn-stopping, extra ticks/new messages do not flood duplicate steers; one drain sends one reminder.
  h.emit('session/event', { id: 's-A' }, { type: 'turn/start' })
  await h.callTool('conference_send', 's-B', { stageId: sid, to: 'all', visibility: 'public', body: '公开消息三号' })
  await sleep(1300)
  await h.callTool('conference_send', 's-B', { stageId: sid, to: 'all', visibility: 'public', body: '公开消息四号' })
  await sleep(200)
  check(publicReminderCount('s-A') === firstA + 1, 'while busy, A still has no new steer after more public messages')
  h.emit('agent/turn-stopping', { agent: h.box['s-A'].agent, turn: 2 })
  await sleep(30)
  check(publicReminderCount('s-A') === firstA + 2, 'one turn-stopping drains one queued reminder via steer')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('public-steer')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
