// Abnormal stage completion, skip_stage and finish_meeting must each inform all members of the closed stage(s) via soft steer.
import { createInstance, makeChecks } from './lib/harness.mjs'

const h = await createInstance()
const { check, finish } = makeChecks()
const cfg = (title) => ({ title, goal: '阶段收尾告知测试', generalNotes: '', stages: [{ key: 's', name: '唯一阶段', goal: '做点事', hostSessionId: 's-A', members: ['s-A', 's-B'], specialRequirements: [] }], edges: [] })
const noticeCount = (sid, text) => h.box[sid].steers.filter((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes(text)).length
try {
  // 1) Abnormal result (failed): stage STOPPED, meeting PAUSED(stage_result); both A and B must receive the summary + pause explanation.
  let c = await h.dev('create', { config: JSON.stringify(cfg('异常收尾告知')) }); check(c.ok, 'abnormal test meeting created'); const m1 = c.meeting.id, s1 = c.meeting.stages[0].id
  await h.dev('start', { meeting: m1 })
  let r = await h.callTool('conference_complete', 's-A', { stageId: s1, result: 'failed', summary: '失败的阶段纪要：接口不可用', partialReason: '' })
  check(r.ok === true && r.json?.stageState === 'STOPPED' && r.json?.meetingState === 'PAUSED', 'failed result stops stage and pauses meeting')
  check(noticeCount('s-A', '失败的阶段纪要：接口不可用') === 1 && noticeCount('s-B', '失败的阶段纪要：接口不可用') === 1, 'both stage members receive abnormal stage-closing summary via steer')
  check(h.box['s-B'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('阶段结果异常') && t.includes('等待用户处理')), 'abnormal notice explains meeting is paused waiting for user')
  check(h.box['s-A'].followups.filter((t) => t.includes('【鲸鱼娘大会·阶段收尾】')).length === 0 && h.box['s-B'].followups.filter((t) => t.includes('【鲸鱼娘大会·阶段收尾】')).length === 0, 'abnormal notice never uses followup user queue')

  // 2) skip_stage after abnormal stop: members are informed that it was skipped and meeting closed.
  let skip = await h.dev('skip_stage', { meeting: m1, stage: s1 })
  check(skip.ok === true && skip.meeting?.state === 'CLOSED', 'skip_stage closes meeting (no remaining stages)')
  check(noticeCount('s-A', '已跳过') === 1 && noticeCount('s-B', '已跳过') === 1, 'skipping a stage notifies both members it was skipped')
  check(h.box['s-B'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('已跳过') && t.includes('大会已全部结束')), 'skipped notice tells members the meeting is fully closed')

  // 3) finish_meeting: active stages are stopped with a summary; both members receive it via steer.
  c = await h.dev('create', { config: JSON.stringify(cfg('提前收尾告知')) }); check(c.ok, 'finish test meeting created'); const m2 = c.meeting.id
  await h.dev('start', { meeting: m2 })
  let fin = await h.dev('finish_meeting', { meeting: m2 })
  check(fin.ok === true && fin.meeting?.state === 'CLOSED', 'finish_meeting closes meeting')
  check(noticeCount('s-A', '用户提前收尾，无阶段纪要') === 1 && noticeCount('s-B', '用户提前收尾，无阶段纪要') === 1, 'finish_meeting notifies all active stage members with the closing summary')
  check(h.box['s-A'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('已停止') && t.includes('大会已全部结束')), 'finish notice explains active stage stopped and meeting closed')

  // 4) skip_stage also closes a stage and starts the next one: overlapping member must see the skip/closing notice before the next Agenda.
  const twoStage = {
    title: '跳过收尾顺序测试', goal: '验证跳过时收尾通知先于下阶段 Agenda', generalNotes: '',
    stages: [
      { key: 'a', name: '跳过的阶段', goal: '做 A', hostSessionId: 's-A', members: ['s-A', 's-B'], specialRequirements: [] },
      { key: 'b', name: '后续阶段', goal: '做 B', hostSessionId: 's-B', members: ['s-A', 's-B'], specialRequirements: [] },
    ],
    edges: [{ from: 'a', to: 'b' }],
  }
  c = await h.dev('create', { config: JSON.stringify(twoStage) }); check(c.ok, 'two-stage skip-order meeting created'); const m3 = c.meeting.id
  const sA = c.meeting.stages[0].id, sB = c.meeting.stages[1].id
  await h.dev('start', { meeting: m3 })
  const bStart = h.box['s-B'].steers.length
  r = await h.callTool('conference_complete', 's-A', { stageId: sA, result: 'failed', summary: '阶段 A 未能完成' })
  check(r.ok === true && r.json?.meetingState === 'PAUSED', 'two-stage: failed A pauses meeting before skip')
  skip = await h.dev('skip_stage', { meeting: m3, stage: sA })
  check(skip.ok === true && skip.meeting?.state === 'ACTIVE' && Array.isArray(skip.started) && skip.started.includes(sB), 'two-stage: skip A starts downstream stage B')
  {
    const seqB = h.box['s-B'].steers.slice(bStart)
    const closeIdx = seqB.findIndex((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('已跳过') && t.includes(sA))
    const nextAgendaIdx = seqB.findIndex((t) => t.includes('【鲸鱼娘大会 · 阶段开始】') && t.includes(sB))
    check(closeIdx >= 0 && nextAgendaIdx >= 0 && closeIdx < nextAgendaIdx, 'two-stage skip: overlapping B receives skip/closing notice before stage B Agenda')
  }
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('stage-notices')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
