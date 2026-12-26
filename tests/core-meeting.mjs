// Core meeting flow + default norms + post-close conference_wait regression.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInstance, makeChecks } from './lib/harness.mjs'

const h = await createInstance()
const { check, finish } = makeChecks()
try {
  // 1. No meeting yet: friendly noActiveMeeting, no throw.
  let r = await h.callTool('conference_wait', 's-A')
  check(r.ok, 'wait with no active meeting does not throw')
  check(r.json?.noActiveMeeting === true && r.json?.messages?.length === 0 && /当前没有进行中的大会/.test(r.json?.note || ''), 'wait with no active meeting returns friendly noActiveMeeting note')

  // 2. Create a 2-stage DAG: stage logo hosted by s-A -> stage release hosted by s-B.
  const cfg = {
    title: '测试大会：两阶段交流', goal: '验证核心会议流程', generalNotes: '这是自定义大会说明。',
    enable_public_pool: false, enable_public_pool_reminder: false,
    stages: [
      { key: 'logo', name: '阶段一：主讲', goal: '讲清流程', generalNotes: '阶段一说明', hostSessionId: 's-A', members: ['s-A', 's-B'], specialRequirements: [] },
      { key: 'release', name: '阶段二：收尾', goal: '教会发版', generalNotes: '阶段二说明', hostSessionId: 's-B', members: ['s-A', 's-B'], specialRequirements: [] },
    ],
    edges: [{ from: 'logo', to: 'release' }],
  }
  let c = await h.dev('create', { config: JSON.stringify(cfg) })
  check(c.ok === true && c.meeting?.state === 'DRAFT', 'create returns DRAFT meeting')
  const mid = c.meeting.id
  const [s1, s2] = c.meeting.stages.map((s) => s.id)
  let st = await h.dev('start', { meeting: mid })
  check(st.ok === true && st.meeting?.state === 'ACTIVE', 'start activates meeting')

  // 3. Stage 1 Agenda/Summary content: norms (all four) + custom notes + host/member roles.
  const annA = h.box['s-A'].msgs.find((t) => t.includes('【鲸鱼娘大会 · 阶段开始】')) || ''
  const annB = h.box['s-B'].msgs.find((t) => t.includes('【鲸鱼娘大会 · 阶段开始】')) || ''
  check(!!annA && !!annB, 'stage Agenda delivered to both members')
  check(annA.includes(cfg.title) && annA.includes(cfg.goal), 'Agenda includes title and goal')
  check(annA.includes('这是自定义大会说明。') && annA.includes('阶段一说明'), 'Agenda includes meeting and stage generalNotes')
  check(annA.includes('- 默认规范（所有大会自带）：'), 'Agenda includes default norms block')
  check(annA.includes('1. 涉及需要直接操作其他会话或宿主') && annA.includes('2. 同一时间最多只允许一个会话使用 computer use。') && annA.includes('3. 若自己同工作区有多名成员参会'), 'Agenda includes default rules 1-3')
  check(annA.includes('4. 各主会话之间平等对话，不分等级。'), 'Agenda includes rule 4: equality among main sessions')
  check(annA.includes('5. 需要用户回答、确认或授权时，优先使用 ask_user_question 工具') && annA.includes('conference_send 的 to:"user"'), 'Agenda includes rule 5: ask_user_question and conference_send to user')
  check(annA.includes(s1) && annA.includes('主持人'), 'Agenda includes stage id and host label')

  // 4. Private send/wait between members.
  let send = await h.callTool('conference_send', 's-B', { stageId: s1, to: 's-A', body: '你好，我是成员 B，收到请回复。' })
  check(send.ok === true && send.json?.ok === true && send.json?.recipients?.length === 1, 'member B can send private message to member A')
  let wait = await h.callTool('conference_wait', 's-A')
  check(wait.ok === true && wait.json?.messages?.length === 1 && wait.json.messages[0].body === '你好，我是成员 B，收到请回复。' && wait.json.messages[0].from.sessionId === 's-B', 'member A receives message via conference_wait with from envelope')
  let waitAgain = await h.callTool('conference_wait', 's-A')
  check(waitAgain.ok === true && waitAgain.json?.messages?.length === 0 && /暂无新消息/.test(waitAgain.json?.note || ''), 'empty wait returns friendly note')
  let pubOff = await h.callTool('conference_send', 's-B', { stageId: s1, to: 's-A', body: 'x', visibility: 'public' })
  check(pubOff.ok === false, 'public message rejected when public pool is off')

  // Non-host cannot complete stage. Member B is not host of stage 1.
  let badComplete = await h.callTool('conference_complete', 's-B', { stageId: s1, summary: '不应成功' })
  check(badComplete.ok === false, 'non-host cannot complete stage')

  // 5. Host completes stage 1 -> stage 2 starts automatically, predecessor summary attached to stage 2 Agenda.
  h.box['s-B'].msgs.length = 0
  let comp1 = await h.callTool('conference_complete', 's-A', { stageId: s1, result: 'completed', summary: '阶段一完成：已讲清流程。' })
  check(comp1.ok === true && comp1.json?.ok === true && comp1.json?.stageState === 'COMPLETED' && comp1.json?.meetingState === 'ACTIVE', 'host completes stage 1; meeting stays ACTIVE')
  check(Array.isArray(comp1.json?.startedStages) && comp1.json.startedStages.includes(s2), 'completing stage 1 automatically starts stage 2')
  check(h.box['s-A'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('阶段一完成：已讲清流程。')) && h.box['s-B'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('阶段一完成：已讲清流程。')), 'all stage 1 members (host and member B) receive the stage-closing minutes via soft steer')
  check(h.box['s-B'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('下游阶段即将开启') && t.includes('阶段二：收尾')), 'stage-closing notice tells members which downstream stage is about to start')
  {
    const seq = h.box['s-B'].steers
    const close1Idx = seq.findIndex((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('阶段一完成：已讲清流程。'))
    const agenda2Idx = seq.findIndex((t) => t.includes('【鲸鱼娘大会 · 阶段开始】') && t.includes(s2))
    check(close1Idx >= 0 && agenda2Idx >= 0 && close1Idx < agenda2Idx, 'overlapping member B receives stage 1 closing notice before stage 2 Agenda (no start-before-end inversion)')
  }
  let status = await h.callTool('conference_status', 's-A')
  check(status.ok === true && status.json?.state === 'ACTIVE', 'conference_status shows ACTIVE meeting')
  const ann2 = h.box['s-B'].msgs.find((t) => t.includes('【鲸鱼娘大会 · 阶段开始】')) || ''
  check(ann2.includes(s2) && ann2.includes('阶段一完成：已讲清流程。'), 'stage 2 Agenda includes predecessor stage summary')
  check(ann2.includes('4. 各主会话之间平等对话，不分等级。'), 'stage 2 Agenda also includes default norms rule 4')

  // 6. Stage 2 hosted by B; A sends a question, B receives and completes -> CLOSED with settlement.
  let q = await h.callTool('conference_send', 's-A', { stageId: s2, to: 's-B', body: '请问正式发版前要做什么？' })
  check(q.ok === true && q.json?.ok === true, 'member A can send message in stage 2')
  let bw = await h.callTool('conference_wait', 's-B')
  check(bw.ok === true && bw.json?.messages?.some((m) => m.body === '请问正式发版前要做什么？'), 'host B receives A message in stage 2')
  let closingNote = await h.callTool('conference_send', 's-B', { stageId: s2, to: 's-A', body: '收尾时留给 A 的未读留言' })
  check(closingNote.ok === true && closingNote.json?.ok === true, 'host B can send a closing message to A (left unread before close)')
  let comp2 = await h.callTool('conference_complete', 's-B', { stageId: s2, result: 'completed', summary: '阶段二完成：已讲清发版流程。' })
  check(comp2.ok === true && comp2.json?.ok === true && comp2.json?.stageState === 'COMPLETED' && comp2.json?.meetingState === 'CLOSED', 'host B completes stage 2 -> meeting CLOSED')
  check(h.box['s-A'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('阶段二完成：已讲清发版流程。') && t.includes('大会已全部结束')) && h.box['s-B'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('阶段二完成：已讲清发版流程。') && t.includes('大会已全部结束')), 'final stage closing notice informs all its members that the meeting closed and minutes are ready')
  check(h.box['s-A'].followups.filter((t) => t.includes('【鲸鱼娘大会·阶段收尾】')).length === 0 && h.box['s-B'].followups.filter((t) => t.includes('【鲸鱼娘大会·阶段收尾】')).length === 0, 'stage-closing notices use steer queue, never followup user queue')

  // 7. Settlement files: minutes includes both stage summaries + default norms (rule 4 exactly once); meta CLOSED.
  const dir = join(h.dir, 'meetings', mid)
  check(existsSync(join(dir, 'minutes.md')) && existsSync(join(dir, 'meta.json')) && existsSync(join(dir, 'transcript.jsonl')), 'CLOSED meeting writes minutes.md/meta.json/transcript.jsonl')
  const minutes = readFileSync(join(dir, 'minutes.md'), 'utf8')
  check(minutes.includes('### 1. 阶段一：主讲') && minutes.includes('### 2. 阶段二：收尾') && !minutes.includes('### 1. 讲清流程'), 'minutes stage headings use stage name (not the goal paragraph)')
  check((minutes.match(/阶段一：主讲/g) || []).length === 1 && (minutes.match(/- 阶段目标：讲清流程/g) || []).length === 1, 'stage name and stage goal each appear once (goal only in its own field)')
  check(minutes.includes('- 阶段目标：讲清流程') && minutes.includes('- 阶段目标：教会发版'), 'minutes lists each stage goal only in its own field')
  check(minutes.includes('阶段一完成：已讲清流程。') && minutes.includes('阶段二完成：已讲清发版流程。'), 'minutes includes both stage summaries')
  check(minutes.includes('- 默认规范（所有大会自带）：') && minutes.includes('4. 各主会话之间平等对话，不分等级。'), 'minutes includes default norms with equality rule')
  check(minutes.includes('5. 需要用户回答、确认或授权时，优先使用 ask_user_question 工具'), 'minutes includes rule 5: user communication tools')
  check((minutes.match(/各主会话之间平等对话，不分等级。/g) || []).length === 1, 'equality rule appears exactly once in minutes')
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
  check(meta.state === 'CLOSED' && meta.stages.every((s) => s.state === 'COMPLETED' && s.result === 'completed'), 'meta.json records CLOSED and both stages COMPLETED')

  // 8. Post-close wait: friendly closed note (with unread count) instead of throwing.
  let post = await h.callTool('conference_wait', 's-A')
  check(post.ok === true, 'post-close conference_wait does not throw')
  check(post.json?.closed === true && post.json?.meetingId === mid && post.json?.unread === 1 && /已结束（CLOSED）/.test(post.json?.note || '') && /1 条消息未取回/.test(post.json?.note || ''), 'post-close wait returns friendly closed note with unread count')
  let postAgain = await h.callTool('conference_wait', 's-A')
  check(postAgain.ok === true && postAgain.json?.closed === true && /无需继续调用 conference_wait/.test(postAgain.json?.note || ''), 'repeated post-close wait stays friendly')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('core-meeting')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
