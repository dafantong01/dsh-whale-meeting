// Session exclusive locks + partial acquisition + strict FIFO waiting queue promotion.
import { createInstance, makeChecks } from './lib/harness.mjs'

const h = await createInstance()
const { check, finish } = makeChecks()
const cfg = (title, host, members) => ({ title, goal: 'lock fifo test', generalNotes: '', stages: [{ key: 's', name: '唯一阶段', goal: 'g', hostSessionId: host, members, specialRequirements: [] }], edges: [] })
const meetingById = async (id) => { const r = await h.dev('meetings'); return r.meetings?.find((m) => m.id === id) }
try {
  // M1 holds s-A.
  let r1 = await h.dev('create', { config: JSON.stringify(cfg('锁测试 M1', 's-A', ['s-A'])) })
  check(r1.ok === true && r1.meeting?.state === 'DRAFT', 'M1 created DRAFT')
  const m1 = r1.meeting.id
  let s = await h.dev('start', { meeting: m1 })
  check(s.ok === true && s.meeting?.state === 'ACTIVE', 'M1 started ACTIVE (holds s-A)')

  // M2 needs s-A (held by M1) + s-B (free): partial acquisition, PAUSED lock_conflict, queue position 1.
  let r2 = await h.dev('create', { config: JSON.stringify(cfg('锁测试 M2', 's-B', ['s-A', 's-B'])) })
  check(r2.ok === true && r2.meeting?.state === 'PAUSED' && r2.meeting?.pauseReason === 'lock_conflict', 'M2 created PAUSED(lock_conflict) because s-A is busy')
  check(r2.meeting?.queuePosition === 1, 'M2 queue position = 1')
  const m2 = r2.meeting.id
  let r2state = await meetingById(m2)
  check(r2state?.state === 'PAUSED', 'M2 listed as PAUSED before M1 closes')

  // M3 needs s-B, which is now held by waiting M2: joins queue behind M2 (strict FIFO), queue position 2.
  let r3 = await h.dev('create', { config: JSON.stringify(cfg('锁测试 M3', 's-B', ['s-B'])) })
  check(r3.ok === true && r3.meeting?.state === 'PAUSED' && r3.meeting?.pauseReason === 'lock_conflict', 'M3 created PAUSED(lock_conflict) because s-B is partially held by M2')
  check(r3.meeting?.queuePosition === 2, 'M3 queue position = 2 (behind M2)')
  const m3 = r3.meeting.id

  // M1 host closes -> releases s-A -> FIFO promotes M2 to ACTIVE, M3 still waits.
  const st1 = r1.meeting.stages[0].id
  const c1 = await h.callTool('conference_complete', 's-A', { stageId: st1, result: 'completed', summary: 'M1 完成' })
  check(c1.ok === true && c1.json?.meetingState === 'CLOSED', 'M1 host completes -> M1 CLOSED')
  let m2after = await meetingById(m2)
  let m3after = await meetingById(m3)
  check(m2after?.state === 'ACTIVE', 'M2 promoted to ACTIVE automatically after M1 releases s-A')
  check(m3after?.state === 'PAUSED' && m3after?.pauseReason === 'lock_conflict', 'M3 remains PAUSED behind promoted M2')
  check(h.box['s-B'].msgs.some((t) => t.includes('锁测试 M2') && t.includes('【鲸鱼娘大会 · 阶段开始】')), 'M2 Agenda delivered to s-B on automatic promotion')
  check(h.box['s-B'].msgs.some((t) => t.includes('锁测试 M3') && t.includes('【鲸鱼娘大会 · 阶段开始】')) === false, 'M3 not announced before its turn')

  // M2 host (s-B) closes -> releases s-A/s-B -> M3 promoted to ACTIVE.
  const st2 = r2.meeting.stages[0].id
  const c2 = await h.callTool('conference_complete', 's-B', { stageId: st2, result: 'completed', summary: 'M2 完成' })
  check(c2.ok === true && c2.json?.meetingState === 'CLOSED', 'M2 host completes -> M2 CLOSED')
  let m3final = await meetingById(m3)
  check(m3final?.state === 'ACTIVE', 'M3 promoted to ACTIVE after M2 closes')
  check(h.box['s-B'].msgs.some((t) => t.includes('锁测试 M3') && t.includes('【鲸鱼娘大会 · 阶段开始】')), 'M3 Agenda delivered on automatic promotion')
  const st3 = r3.meeting.stages[0].id
  const c3 = await h.callTool('conference_complete', 's-B', { stageId: st3, result: 'completed', summary: 'M3 完成' })
  check(c3.ok === true && c3.json?.meetingState === 'CLOSED', 'M3 completes -> CLOSED')
  let r = await h.dev('meetings')
  check(Object.keys(r.locks || {}).length === 0 && (r.waitQueue || []).length === 0, 'locks and waitQueue empty after all meetings close')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('lock-fifo')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
