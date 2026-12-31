// Cold-wake regression: idle member sessions must resume through sessionController.resolveAgent
// (preset composition), never through bare agents.resume which drops standard preset tools.
import { createInstance, makeChecks } from './lib/harness.mjs'

const { check, finish } = makeChecks()
let h = null
try {
  h = await createInstance({ sessionIds: ['s-A', 's-B', 's-C'], cold: ['s-A', 's-B', 's-C'] })
  const cfg = {
    title: '冷唤醒测试', goal: 'g',
    stages: [{ key: 'a', name: '阶段甲', goal: 'g', hostSessionId: 's-A', members: ['s-A', 's-B'] }],
    edges: [],
  }
  const c = await h.dev('create', { config: JSON.stringify(cfg) })
  check(c.ok === true && !!c.meeting?.id, 'cold member meeting created')
  const st = await h.dev('start', { meeting: c.meeting.id })
  check(st.ok === true, 'cold member meeting started')
  check(h.resolveCalls.includes('s-A') && h.resolveCalls.includes('s-B'), 'cold host/member woken via sessionController.resolveAgent')
  check(h.bareResumeCalls.length === 0, 'no bare agents.resume fallback used for cold wake')
  check((h.box['s-A'].steers || []).some((t) => t.includes('Conference Summary')), 'resolved host received Conference Summary')
  check((h.box['s-B'].steers || []).some((t) => t.includes('Stage Agenda')), 'resolved member received Stage Agenda')
  check(h.bareResumeCalls.length === 0, 'still no bare agents.resume after announcements')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('cold-wake')
  if (h) { h.dispose(); h.removeData() }
  process.exit(code || process.exitCode || 0)
}
