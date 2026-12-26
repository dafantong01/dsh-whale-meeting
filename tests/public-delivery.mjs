// v0.1.2: public-visible messages still directly reach their direct recipients (inbox + doorbell + conference_wait),
// are also shared in the public pool, and direct recipients get no duplicate unread/public reminder.
import { createInstance, makeChecks } from './lib/harness.mjs'

const h = await createInstance()
const { check, finish } = makeChecks()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const nudges = (sid) => h.box[sid].steers.filter((t) => t.includes('公开池有')).length
try {
  const cfg = {
    title: '公开消息直投测试', goal: '验证公开消息直接投递给直接收件人且在公开池共享', generalNotes: '',
    enable_public_pool: true, enable_public_pool_reminder: true, public_reminder_interval_sec: 3600,
    stages: [{ key: 's', name: '讨论', goal: '讨论', hostSessionId: 's-A', members: ['s-A', 's-B', 's-C'], specialRequirements: [] }],
    edges: [],
  }
  const c = await h.dev('create', { config: JSON.stringify(cfg) })
  check(c.ok === true && c.meeting?.enable_public_pool === true, 'meeting created with public pool')
  const mid = c.meeting.id, sid = c.meeting.stages[0].id
  let st = await h.dev('start', { meeting: mid }); check(st.ok === true && st.meeting?.state === 'ACTIVE', 'meeting started')
  for (const k of Object.keys(h.box)) { h.box[k].steers.length = 0; h.box[k].followups.length = 0; h.box[k].msgs.length = 0 }

  // 1) to:"all" with visibility omitted defaults public when pool enabled; BOTH direct recipients A and C get it directly.
  let pub = await h.callTool('conference_send', 's-B', { stageId: sid, to: 'all', body: '默认公开讨论一号' })
  check(pub.ok === true && pub.json?.ok === true && pub.json?.visibility === 'public', 'to:"all" without visibility defaults to public when public pool enabled')
  await sleep(60)
  let aw = await h.callTool('conference_wait', 's-A')
  check(aw.ok === true && aw.json?.messages?.some((m) => m.body === '默认公开讨论一号' && m.visibility === 'public'), 'direct recipient A gets the public message directly via conference_wait')
  let cw = await h.callTool('conference_wait', 's-C')
  check(cw.ok === true && cw.json?.messages?.some((m) => m.body === '默认公开讨论一号' && m.visibility === 'public'), 'direct recipient C gets the public message directly via conference_wait')
  check(h.box['s-A'].followups.some((t) => t.includes('有给你的新消息')) && h.box['s-C'].followups.some((t) => t.includes('有给你的新消息')), 'direct recipients A and C are woken by normal doorbells')
  check(nudges('s-A') === 0 && nudges('s-B') === 0 && nudges('s-C') === 0, 'no member gets a redundant public-pool nudge for a message delivered directly to all')
  let au = await h.callTool('conference_public', 's-A', { stageId: sid, mode: 'unread' })
  let cu = await h.callTool('conference_public', 's-C', { stageId: sid, mode: 'unread' })
  check(au.ok === true && au.json?.messages?.length === 0 && cu.ok === true && cu.json?.messages?.length === 0, 'direct recipients have no duplicate unread entries for the directly delivered public message')
  let latest = await h.callTool('conference_public', 's-A', { stageId: sid, mode: 'latest' })
  check(latest.ok === true && latest.json?.messages?.some((m) => m.body === '默认公开讨论一号'), 'the same public message is visible in the public pool for everyone')

  // 2) Explicit private to all stays private: direct wait only, not in public pool.
  let priv = await h.callTool('conference_send', 's-B', { stageId: sid, to: 'all', visibility: 'private', body: '私下确认二号' })
  check(priv.ok === true && priv.json?.ok === true && priv.json?.visibility === 'private', 'explicit private to:"all" stays private')
  aw = await h.callTool('conference_wait', 's-A')
  check(aw.ok === true && aw.json?.messages?.some((m) => m.body === '私下确认二号'), 'private message reaches direct recipient A via wait')
  latest = await h.callTool('conference_public', 's-A', { stageId: sid, mode: 'latest' })
  check(latest.ok === true && !latest.json.messages.some((m) => m.body === '私下确认二号'), 'explicit private message is not leaked into public pool')

  // 3) Public message addressed only to C: C gets direct delivery; non-direct A gets a soft nudge; no duplicate for C.
  h.box['s-C'].followups.length = 0
  h.states['s-C'].running = true
  h.emit('session/event', { id: 's-C' }, { type: 'turn/start' })
  const beforeA = nudges('s-A')
  let pc = await h.callTool('conference_send', 's-B', { stageId: sid, to: 's-C', visibility: 'public', body: '忙时公开直投三号' })
  check(pc.ok === true && pc.json?.visibility === 'public', 'B sends public message directly to busy C')
  await sleep(150)
  check(nudges('s-A') >= beforeA + 1, 'non-direct viewer A gets one soft nudge for the public message to C')
  check(nudges('s-C') === 0, 'direct recipient C gets no public-pool nudge')
  check(!h.box['s-C'].followups.some((t) => t.includes('有给你的新消息')), 'busy C is not rung while still running')
  // C was busy: message is queued in its inbox; after its turn ends the doorbell replays and direct delivery completes.
  h.states['s-C'].running = false
  h.emit('session/event', { id: 's-C' }, { type: 'turn/end' })
  await sleep(450)
  check(h.box['s-C'].followups.some((t) => t.includes('有给你的新消息')), 'after C turn ends, armed doorbell replays and C is woken')
  cw = await h.callTool('conference_wait', 's-C')
  check(cw.ok === true && cw.json?.messages?.some((m) => m.body === '忙时公开直投三号' && m.visibility === 'public'), 'busy direct recipient C later gets the full public message directly via conference_wait (no pool lookup needed)')
  cu = await h.callTool('conference_public', 's-C', { stageId: sid, mode: 'unread' })
  check(cu.ok === true && cu.json?.messages?.length === 0, 'direct recipient C has no duplicate unread for the directly delivered public message')
  aw = await h.callTool('conference_public', 's-A', { stageId: sid, mode: 'unread' })
  check(aw.ok === true && aw.json?.messages?.some((m) => m.body === '忙时公开直投三号'), 'non-direct A can still read the message from the public pool once')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('public-delivery')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
