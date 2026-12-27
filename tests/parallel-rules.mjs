// v0.1.3: parallel-stage membership rules (V1.4 / TC-44).
// Covers level calculation, create validation, shared-host merged announcements, and legacy snapshot compatibility.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInstance, makeChecks } from './lib/harness.mjs'

const h = await createInstance({ sessionIds: ['s-A', 's-B', 's-C', 's-D'] })
let legacy = null
// Import after the harness sets WHALEMEETING_DATA_DIR (index.js captures DATA_ROOT at module load).
const { computeStageLevels } = await import('../index.js')
const { check, finish } = makeChecks()
try {
  // 1) Level = 1 + max(predecessor level), roots = 1.
  {
    const stages = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id }))
    const lv1 = computeStageLevels(stages, [
      { from: 'a', to: 'd' }, { from: 'b', to: 'e' }, { from: 'c', to: 'f' },
      { from: 'd', to: 'e' }, { from: 'e', to: 'f' },
    ])
    check(lv1.get('a') === 1 && lv1.get('b') === 1 && lv1.get('c') === 1, 'screenshot-like DAG: 1/2/3 roots are level 1')
    check(lv1.get('d') === 2 && lv1.get('e') === 3 && lv1.get('f') === 4, 'screenshot-like DAG: 4=level2, 5=level3, 6=level4')
    const lv2 = computeStageLevels(stages.slice(0, 3), [
      { from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'c' },
    ])
    check(lv2.get('a') === 1 && lv2.get('b') === 2 && lv2.get('c') === 3, 'A->B, A->C, B->C: A=1, B=2, C=3 (longest path)')
  }

  // 2) Same-level parallel ordinary member duplication is rejected (server hard validation).
  {
    const cfg = {
      title: '并行普通成员重复', goal: 'g',
      stages: [
        { key: 'a', name: '阶段甲', hostSessionId: 's-A', members: ['s-A', 's-B'] },
        { key: 'b', name: '阶段乙', hostSessionId: 's-C', members: ['s-C', 's-B'] },
      ],
      edges: [],
    }
    const r = await h.dev('create', { config: JSON.stringify(cfg) })
    check(r.ok === false && r.status === 400, 'same-level duplicate ordinary member rejected with 400')
    check(/第 1 层/.test(r.error || '') && /阶段甲/.test(r.error || '') && /阶段乙/.test(r.error || '') && /s-B/.test(r.error || ''), 'conflict error names level, stages and member')
    check(Array.isArray(r.conflicts) && r.conflicts.length === 1 && r.conflicts[0].sessionId === 's-B' && r.conflicts[0].reason === 'parallel-ordinary-member', 'conflict details carry level/session/reason')
  }

  // 3) Host in one + ordinary member in another same-level parallel stage is rejected (strict rule).
  {
    const cfg = {
      title: '主持人混普通成员', goal: 'g',
      stages: [
        { key: 'a', name: '阶段甲', hostSessionId: 's-A', members: ['s-A', 's-B'] },
        { key: 'b', name: '阶段乙', hostSessionId: 's-C', members: ['s-C', 's-A'] },
      ],
      edges: [],
    }
    const r = await h.dev('create', { config: JSON.stringify(cfg) })
    check(r.ok === false && r.status === 400, 'same-level host-in-one + ordinary-member-in-another rejected')
    check(Array.isArray(r.conflicts) && r.conflicts.some((c) => c.sessionId === 's-A' && c.reason === 'host-is-ordinary-elsewhere'), 'mixed-role conflict reports host-is-ordinary-elsewhere')
  }

  // 4) No meeting/lock created by rejected requests.
  {
    const all = await h.dev('meetings')
    check(all.ok === true && all.meetings.length === 0, 'rejected parallel conflicts did not create any meeting')
    check(all.locks && Object.keys(all.locks).length === 0, 'rejected parallel conflicts did not take any session lock')
  }

  // 5) Same-level shared host is allowed (host of both roots).
  {
    const cfg = {
      title: '同层共用主持人', goal: 'g',
      stages: [
        { key: 'a', name: '阶段甲', hostSessionId: 's-A', members: ['s-A', 's-B'] },
        { key: 'b', name: '阶段乙', hostSessionId: 's-A', members: ['s-A', 's-C'] },
      ],
      edges: [],
    }
    const r = await h.dev('create', { config: JSON.stringify(cfg) })
    check(r.ok === true && r.meeting?.state === 'DRAFT', 'same-level shared host allowed at create')
    if (r.ok) await h.dev('stop', { meeting: r.meeting.id })
  }

  // 6) Different-level reuse is allowed (same ordinary member in predecessor and successor).
  {
    const cfg = {
      title: '不同层级复用', goal: 'g',
      stages: [
        { key: 'a', name: '前期', hostSessionId: 's-A', members: ['s-A', 's-B'] },
        { key: 'b', name: '后期', hostSessionId: 's-C', members: ['s-C', 's-B'] },
      ],
      edges: [{ from: 'a', to: 'b' }],
    }
    const r = await h.dev('create', { config: JSON.stringify(cfg) })
    check(r.ok === true && r.meeting?.state === 'DRAFT', 'different-level reuse of same ordinary member allowed')
    if (r.ok) await h.dev('stop', { meeting: r.meeting.id })
  }

  // 7) DAG level example with 3 stages: A->B,A->C,B->C; duplicate at level 2 rejected, reuse at different levels allowed.
  {
    const dup = {
      title: '三层关系-并行重复', goal: 'g',
      stages: [
        { key: 'a', name: 'A', hostSessionId: 's-A', members: ['s-A'] },
        { key: 'b', name: 'B', hostSessionId: 's-B', members: ['s-B', 's-C'] },
        { key: 'c', name: 'C', hostSessionId: 's-C', members: ['s-C', 's-D'] },
      ],
      edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'c' }],
    }
    const rdup = await h.dev('create', { config: JSON.stringify(dup) })
    check(rdup.ok === true, 'A->B, A->C, B->C with ordinary members reused across different levels allowed (B host s-B, C host s-C, distinct ordinary members)')
    if (rdup.ok) await h.dev('stop', { meeting: rdup.meeting.id })
    const sameLevelDup = JSON.parse(JSON.stringify(dup))
    sameLevelDup.edges = [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }] // B and C both level 2 (parallel)
    sameLevelDup.stages[1].members = ['s-B', 's-D']
    sameLevelDup.stages[2].members = ['s-C', 's-D']
    const rs = await h.dev('create', { config: JSON.stringify(sameLevelDup) })
    check(rs.ok === false && rs.conflicts?.some((c) => c.sessionId === 's-D' && c.level === 2), 'same session ordinary in two level-2 parallel stages rejected (A->B, A->C)')
  }

  // 8) Same-level shared host: one Conference Summary + each stage's own Stage Agenda.
  {
    for (const k of Object.keys(h.box)) { h.box[k].msgs.length = 0; h.box[k].steers.length = 0; h.box[k].followups.length = 0 }
    const cfg = {
      title: '同层共用主持人公告', goal: 'g',
      stages: [
        { key: 'a', name: '阶段甲', goal: '甲目标', hostSessionId: 's-A', members: ['s-A', 's-B'] },
        { key: 'b', name: '阶段乙', goal: '乙目标', hostSessionId: 's-A', members: ['s-A', 's-C'] },
      ],
      edges: [],
    }
    const r = await h.dev('create', { config: JSON.stringify(cfg) })
    check(r.ok === true, 'shared host meeting created')
    const mid = r.meeting.id
    const [a, b] = r.meeting.stages.map((s) => s.id)
    const start = await h.dev('start', { meeting: mid })
    check(start.ok === true && start.meeting?.state === 'ACTIVE', 'shared host meeting started')
    const hostAnn = h.box['s-A'].steers.filter((t) => t.includes('【鲸鱼娘大会 · 阶段开始】'))
    check(hostAnn.length === 1, 'shared host receives exactly one announcement steer for both parallel stages')
    const hostText = hostAnn[0] || ''
    check((hostText.match(/Conference Summary/g) || []).length === 1, 'shared host receives Conference Summary exactly once')
    check((hostText.match(/Stage Agenda/g) || []).length === 2, 'shared host receives two Stage Agenda blocks')
    check(hostText.includes(a) && hostText.includes(b), 'shared host announcement names both stage ids')
    const tr = (await h.dev('transcript', { meeting: mid })).transcript || []
    const starts = tr.filter((e) => e.type === 'stage-start' && [a, b].includes(e.stageId))
    check(starts.length === 2 && starts.every((e) => e.nonce && hostText.includes(e.nonce)), 'shared host announcement carries each stage nonce')
    const annB = h.box['s-B'].steers.filter((t) => t.includes('【鲸鱼娘大会 · 阶段开始】'))
    const annC = h.box['s-C'].steers.filter((t) => t.includes('【鲸鱼娘大会 · 阶段开始】'))
    check(annB.length === 1 && annB[0].includes(a) && !annB[0].includes(b), 'ordinary member B gets only its own stage A announcement')
    check(annC.length === 1 && annC[0].includes(b) && !annC[0].includes(a), 'ordinary member C gets only its own stage B announcement')
    check((annB[0]?.match(/Conference Summary/g) || []).length === 1 && (annC[0]?.match(/Conference Summary/g) || []).length === 1, 'ordinary members still get Summary+Agenda for their own stage')

    // Per-stage routing with one shared host.
    let sendA = await h.callTool('conference_send', 's-A', { stageId: a, to: 's-B', body: '只发给甲阶段成员' })
    let sendB = await h.callTool('conference_send', 's-A', { stageId: b, to: 's-C', body: '只发给乙阶段成员' })
    check(sendA.ok === true && sendB.ok === true, 'shared host can send to each stage separately by stageId')
    let wB = await h.callTool('conference_wait', 's-B')
    let wC = await h.callTool('conference_wait', 's-C')
    check(wB.json?.messages?.length === 1 && wB.json.messages[0].stageId === a && wB.json.messages[0].body === '只发给甲阶段成员', 'member B receives only stage A message')
    check(wC.json?.messages?.length === 1 && wC.json.messages[0].stageId === b && wC.json.messages[0].body === '只发给乙阶段成员', 'member C receives only stage B message')
    let ca = await h.callTool('conference_complete', 's-A', { stageId: a, result: 'completed', summary: '甲完成' })
    let cb = await h.callTool('conference_complete', 's-A', { stageId: b, result: 'completed', summary: '乙完成' })
    check(ca.ok === true && cb.ok === true && cb.json?.meetingState === 'CLOSED', 'shared host can complete both parallel stages -> CLOSED')
  }

  // 9) Same-level shared host that starts later (two branches, level-2 C then level-2 D):
  //    Summary sent once to s-A for the meeting; the later stage only adds its own Agenda.
  {
    for (const k of Object.keys(h.box)) { h.box[k].msgs.length = 0; h.box[k].steers.length = 0; h.box[k].followups.length = 0 }
    const cfg = {
      title: '同层后续追加公告', goal: 'g',
      stages: [
        { key: 'a', name: '根甲', goal: '根甲目标', hostSessionId: 's-D', members: ['s-D', 's-B'] },
        { key: 'b', name: '根乙', goal: '根乙目标', hostSessionId: 's-D', members: ['s-D', 's-C'] },
        { key: 'c', name: '后甲', goal: '后甲目标', hostSessionId: 's-A', members: ['s-A', 's-B'] },
        { key: 'd', name: '后乙', goal: '后乙目标', hostSessionId: 's-A', members: ['s-A', 's-C'] },
      ],
      edges: [{ from: 'a', to: 'c' }, { from: 'b', to: 'd' }],
    }
    const r = await h.dev('create', { config: JSON.stringify(cfg) })
    check(r.ok === true, 'two-branch shared-host meeting created')
    const mid = r.meeting.id
    const ids = Object.fromEntries(r.meeting.stages.map((s) => [s.key, s.id]))
    const start = await h.dev('start', { meeting: mid })
    check(start.ok === true && start.meeting?.state === 'ACTIVE', 'two-branch meeting started (roots A/B ACTIVE)')
    const rootHostAnn = h.box['s-D'].steers.filter((t) => t.includes('【鲸鱼娘大会 · 阶段开始】'))
    check(rootHostAnn.length === 1 && (rootHostAnn[0].match(/Conference Summary/g) || []).length === 1 && (rootHostAnn[0].match(/Stage Agenda/g) || []).length === 2, 'root shared host gets one message with one Summary + two Agendas')
    let compA = await h.callTool('conference_complete', 's-D', { stageId: ids.a, result: 'completed', summary: '根甲完成' })
    check(compA.ok === true && h.box['s-A'].steers.some((t) => t.includes('【鲸鱼娘大会 · 阶段开始】') && t.includes(ids.c)), 'after root A completes, level-2 C starts and s-A gets announcement')
    const sAFirst = h.box['s-A'].steers.filter((t) => t.includes('【鲸鱼娘大会 · 阶段开始】'))
    check(sAFirst.length === 1 && (sAFirst[0].match(/Conference Summary/g) || []).length === 1 && sAFirst[0].includes(ids.c) && !sAFirst[0].includes(ids.d), 'first later-start shared-host stage C includes Summary+Agenda C only')
    let compB = await h.callTool('conference_complete', 's-D', { stageId: ids.b, result: 'completed', summary: '根乙完成' })
    check(compB.ok === true, 'root B can complete afterwards')
    const sAAll = h.box['s-A'].steers.filter((t) => t.includes('【鲸鱼娘大会 · 阶段开始】'))
    check(sAAll.length === 2 && sAAll.every((t) => t.includes(ids.c) || t.includes(ids.d)), 's-A gets exactly two announcement steers (C then D)')
    check((sAAll.join('\n').match(/Conference Summary/g) || []).length === 1, 'shared host s-A receives Conference Summary full text only once across level-2 C and D')
    check(sAAll[1].includes(ids.d) && !sAAll[1].includes(ids.c) && !sAAll[1].includes('Conference Summary'), 'later same-level stage D announcement adds only its Agenda (no repeated Summary)')
    let cc = await h.callTool('conference_complete', 's-A', { stageId: ids.c, result: 'completed', summary: 'C完成' })
    let cd = await h.callTool('conference_complete', 's-A', { stageId: ids.d, result: 'completed', summary: 'D完成' })
    check(cc.ok === true && cd.ok === true && cd.json?.meetingState === 'CLOSED', 'both level-2 shared-host stages complete -> CLOSED')
  }

  // 10) Legacy snapshot without summarySent still recovers ACTIVE and normalizes the field.
  {
    const cfg = {
      title: '旧状态兼容', goal: 'g',
      stages: [{ key: 'a', name: '阶段甲', goal: '甲目标', hostSessionId: 's-A', members: ['s-A', 's-B'] }],
      edges: [],
    }
    const r = await h.dev('create', { config: JSON.stringify(cfg) })
    const mid = r.meeting?.id
    const start = await h.dev('start', { meeting: mid })
    check(r.ok === true && start.ok === true && start.meeting?.state === 'ACTIVE', 'legacy-compat meeting started')
    const stFile = join(h.dir, 'meetings', mid, 'state.json')
    h.dispose()
    const snap = JSON.parse(readFileSync(stFile, 'utf8'))
    delete snap.summarySent
    writeFileSync(stFile, JSON.stringify(snap), 'utf8')
    legacy = await createInstance({ dataDir: h.dir })
    const rep = await legacy.dev('recovery_report')
    check(rep.ok === true && Array.isArray(rep.report?.errors) && rep.report.errors.length === 0, 'recovery from old snapshot without summarySent has no errors')
    const dbg = await legacy.dev('debug_state', { meeting: mid })
    check(dbg.ok === true && dbg.meeting?.state === 'ACTIVE', 'old ACTIVE meeting restored')
    check(dbg.meeting?.summarySent && typeof dbg.meeting.summarySent === 'object' && !Array.isArray(dbg.meeting.summarySent), 'missing summarySent normalized to object')
    await legacy.dev('stop', { meeting: mid })
    legacy.dispose()
    legacy = null
  }
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('parallel-rules')
  if (legacy) legacy.dispose()
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
