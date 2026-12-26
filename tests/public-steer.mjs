// v0.1.2: public-pool nudges only go to non-direct viewers, via the soft-steer queue; never into the user followup queue.
// Direct recipients get a direct copy (inbox/doorbell) and are not nudged again. Stale queued nudges are dropped after read.
import { createInstance, makeChecks } from './lib/harness.mjs'

const h = await createInstance()
const { check, finish } = makeChecks()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const nudgeCount = (sid) => h.box[sid].steers.filter((t) => t.includes('公开池有')).length
const nudgeFollowupCount = (sid) => h.box[sid].followups.filter((t) => t.includes('公开池有')).length
try {
  const cfg = {
    title: '公开池软提醒测试', goal: '验证非直接收件人的公开池软提醒', generalNotes: '',
    enable_public_pool: true, enable_public_pool_reminder: true, public_reminder_interval_sec: 3600,
    stages: [{ key: 's', name: '讨论', goal: '讨论', hostSessionId: 's-A', members: ['s-A', 's-B', 's-C'], specialRequirements: [] }],
    edges: [],
  }
  const c = await h.dev('create', { config: JSON.stringify(cfg) })
  check(c.ok === true && c.meeting?.enable_public_pool === true && c.meeting?.enable_public_pool_reminder === true, 'meeting created with public pool + reminder enabled')
  const mid = c.meeting.id, sid = c.meeting.stages[0].id
  let st = await h.dev('start', { meeting: mid }); check(st.ok === true && st.meeting?.state === 'ACTIVE', 'meeting started')
  for (const k of Object.keys(h.box)) { h.box[k].steers.length = 0; h.box[k].followups.length = 0; h.box[k].msgs.length = 0 }

  // 1) B sends public only to C (direct recipient). C gets a direct doorbell/inbox copy; A (non-direct viewer) gets a soft nudge.
  let pub = await h.callTool('conference_send', 's-B', { stageId: sid, to: 's-C', visibility: 'public', body: '公开消息一号' })
  check(pub.ok === true && pub.json?.ok === true && pub.json?.visibility === 'public', 'B sends a public message addressed to C')
  await sleep(120)
  check(nudgeCount('s-A') >= 1 && h.box['s-A'].steers.some((t) => t.includes('公开池有 1 条新消息')), 'non-direct viewer A gets a soft steer nudge (count 1)')
  check(nudgeCount('s-B') === 0 && nudgeCount('s-C') === 0, 'sender B and direct recipient C get no redundant public-pool nudge')
  check(h.box['s-C'].followups.some((t) => t.includes('有给你的新消息')) || h.box['s-C'].followups.some((t) => t.includes('公开消息一号')), 'direct recipient C is woken by the normal doorbell (direct delivery)')
  let cw = await h.callTool('conference_wait', 's-C')
  check(cw.ok === true && cw.json?.messages?.some((m) => m.body === '公开消息一号' && m.visibility === 'public'), 'direct recipient C gets the public message directly from conference_wait')
  let aw = await h.callTool('conference_wait', 's-A')
  check(aw.ok === true && !(aw.json?.messages || []).some((m) => m.body === '公开消息一号'), 'non-direct A does not get a private copy')
  check(nudgeFollowupCount('s-A') === 0 && nudgeFollowupCount('s-B') === 0 && nudgeFollowupCount('s-C') === 0, 'public nudges never use followup user queue')
  let cu = await h.callTool('conference_public', 's-C', { stageId: sid, mode: 'unread' })
  check(cu.ok === true && cu.json?.messages?.length === 0, 'direct recipient C has no duplicate unread after direct delivery')
  let au = await h.callTool('conference_public', 's-A', { stageId: sid, mode: 'unread' })
  check(au.ok === true && au.json?.messages?.length === 1 && au.json.messages[0].body === '公开消息一号', 'non-direct A reads the message via unread once')

  // 2) Busy A: nudge queues until turn-stopping, then drains via steer (one message); direct C still gets delivery.
  h.states['s-A'].running = true
  h.emit('session/event', { id: 's-A' }, { type: 'turn/start' })
  const beforeA = nudgeCount('s-A')
  await h.callTool('conference_send', 's-B', { stageId: sid, to: 's-C', visibility: 'public', body: '公开消息二号' })
  await sleep(120)
  check(nudgeCount('s-A') === beforeA, 'busy A gets no immediate steer while the nudge is queued')
  h.emit('agent/turn-stopping', { agent: h.box['s-A'].agent, turn: 1 })
  await sleep(40)
  check(nudgeCount('s-A') === beforeA + 1, 'queued nudge drains via native steer at agent/turn-stopping')
  check(nudgeCount('s-C') === 0, 'direct C still receives no public-pool nudge')
  cw = await h.callTool('conference_wait', 's-C')
  check(cw.ok === true && cw.json?.messages?.some((m) => m.body === '公开消息二号'), 'direct C receives the second public message directly')
  // cleanup busy
  h.states['s-A'].running = false
  h.emit('session/event', { id: 's-A' }, { type: 'turn/end' })

  // 3) Busy A gets a queued nudge, then reads the messages before turn-stopping -> stale nudge must be dropped, not steered.
  h.states['s-A'].running = true
  h.emit('session/event', { id: 's-A' }, { type: 'turn/start' })
  const beforeStale = nudgeCount('s-A')
  await h.callTool('conference_send', 's-B', { stageId: sid, to: 's-C', visibility: 'public', body: '公开消息三号' })
  await sleep(120)
  check(nudgeCount('s-A') === beforeStale, 'busy A nudge queued for third message')
  aw = await h.callTool('conference_public', 's-A', { stageId: sid, mode: 'unread' })
  check(aw.ok === true && aw.json?.messages?.some((m) => m.body === '公开消息三号'), 'A reads third public message before draining its queued nudge')
  h.emit('agent/turn-stopping', { agent: h.box['s-A'].agent, turn: 2 })
  await sleep(50)
  check(nudgeCount('s-A') === beforeStale, 'stale nudge is dropped after read (no false "new message" steer)')
  aw = await h.callTool('conference_public', 's-A', { stageId: sid, mode: 'unread' })
  check(aw.ok === true && aw.json?.messages?.length === 0, 'unread is empty after stale nudge drop')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('public-steer')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
