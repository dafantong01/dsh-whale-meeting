// Checkpoint recovery: simulate crash/reload by disposing first instance (no close) and applying a new instance on the same data dir.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInstance, makeChecks } from './lib/harness.mjs'

const { check, finish } = makeChecks()
let h1 = null
let h2 = null
try {
  h1 = await createInstance()
  const dataDir = h1.dir
  const cfg = {
    title: '恢复测试大会', goal: '验证检查点重启恢复', generalNotes: '恢复测试',
    stages: [{ key: 's', name: '恢复阶段', goal: 'g', hostSessionId: 's-A', members: ['s-A', 's-B'], specialRequirements: [] }],
    edges: [],
  }
  const c = await h1.dev('create', { config: JSON.stringify(cfg) })
  check(c.ok === true && c.meeting?.state === 'DRAFT', 'create DRAFT before simulated crash')
  const mid = c.meeting.id, sid = c.meeting.stages[0].id
  const st = await h1.dev('start', { meeting: mid })
  check(st.ok === true && st.meeting?.state === 'ACTIVE', 'start ACTIVE before simulated crash')
  let send = await h1.callTool('conference_send', 's-B', { stageId: sid, to: 's-A', body: '恢复后应保留的消息' })
  check(send.ok === true && send.json?.ok === true, 'B sends message before simulated crash')
  const stateFile = join(dataDir, 'meetings', mid, 'state.json')
  check(existsSync(stateFile), 'checkpoint state.json exists after operations')
  const stateJson = JSON.parse(readFileSync(stateFile, 'utf8'))
  check(stateJson.state === 'ACTIVE' && Array.isArray(stateJson.stages) && stateJson.stages[0].state === 'ACTIVE', 'checkpoint records ACTIVE meeting and stage')
  // Simulate crash: dispose timers/listeners without closing or saving anything further; keep data dir.
  h1.dispose()
  h1 = null

  // New plugin instance on same data dir -> startup recovery from checkpoint.
  h2 = await createInstance({ dataDir })
  const report = await h2.dev('recovery_report')
  check(report.ok === true, 'new instance recovery_report ok')
  let meetings = await h2.dev('meetings')
  let m = meetings.meetings?.find((x) => x.id === mid)
  check(m?.state === 'ACTIVE', 'meeting restored as ACTIVE after simulated restart')
  check(m?.stages?.[0]?.state === 'ACTIVE', 'stage restored as ACTIVE after simulated restart')
  check(meetings.locks && meetings.locks['s-A'] === mid && meetings.locks['s-B'] === mid, 'session locks rebuilt for both members after restart')
  check(h2.box['s-A'].msgs.some((t) => t.includes('恢复测试大会') && t.includes('【鲸鱼娘大会 · 阶段开始】')) === false, 'already-announced stage Agenda is not announced again on recovery')
  let wait = await h2.callTool('conference_wait', 's-A')
  check(wait.ok === true && wait.json?.messages?.length === 1 && wait.json.messages[0].body === '恢复后应保留的消息', 'inbox message preserved across simulated restart')
  let comp = await h2.callTool('conference_complete', 's-A', { stageId: sid, result: 'completed', summary: '恢复后正常收尾' })
  check(comp.ok === true && comp.json?.meetingState === 'CLOSED', 'restored meeting can be completed normally')
  const minutes = readFileSync(join(dataDir, 'meetings', mid, 'minutes.md'), 'utf8')
  check(minutes.includes('恢复后正常收尾'), 'minutes written after restored meeting completes')
  h2.dispose()
  h2.removeData()
  h2 = null
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  if (h1) { h1.dispose(); h1.removeData() }
  if (h2) { h2.dispose(); h2.removeData() }
  const code = finish('recovery-restart')
  process.exit(code || process.exitCode || 0)
}
