// v0.1.2: full-meeting proxy tests for all three special modes: minimal, PTC, and chat.
// Covers: mode detection + proxy instruction, no-tool outbound (send/complete), inbound direct delivery,
// public-pool digest for non-direct proxy viewers, dedupe, and invalid-block receipts.
import { createInstance, makeChecks } from './lib/harness.mjs'

process.env.WHALEMEETING_INTERJECT_TIMEOUT_MS = '20'
process.env.WHALEMEETING_INTERJECT_COOLDOWN_MS = '0'
const modes = { 's-B': 'minimal', 's-C': 'ptc', 's-D': 'chat' }
const h = await createInstance({ sessionIds: ['s-A', 's-B', 's-C', 's-D'], presets: modes })
const { check, finish } = makeChecks()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const block = (data) => '```whalemeeting-proxy-v1\n' + JSON.stringify(data) + '\n```'
const agendaOf = (sid, stageId) => h.box[sid].steers.slice().reverse().find((t) => t.includes('【鲸鱼娘大会 · 阶段开始】') && t.includes('阶段 ID：' + stageId) && t.includes('【特殊模式会话 · 无工具回传说明】')) || ''
const nonceOf = (text) => { const m = text.match(/"nonce":"([^"]+)"/); return m ? m[1] : '' }
async function emitAssistant(sid, seq, text, waitMs = 90) {
  h.emit('session/event', { id: sid }, { type: 'assistant/message', seq, data: { message: { content: [{ type: 'text', text }] } } })
  h.emit('session/event', { id: sid }, { type: 'turn/end' })
  await sleep(waitMs)
}
try {
  const cfg = {
    title: '三特殊模式 proxy 完整大会测试', goal: '验证 minimal / ptc / chat 的无工具回传、收消息与 chat 主持人收尾', generalNotes: '',
    enable_public_pool: true, enable_public_pool_reminder: true, public_reminder_interval_sec: 3600,
    stages: [
      { key: 's1', name: '阶段一：意见汇总', goal: '标准主持人主持，三特殊成员参与', hostSessionId: 's-A', members: ['s-A', 's-B', 's-C', 's-D'], specialRequirements: [] },
      { key: 's2', name: '阶段二：聊天主持人收尾', goal: '由 chat 模式成员用 proxy 提交阶段收尾', hostSessionId: 's-D', members: ['s-A', 's-D'], specialRequirements: [] },
    ],
    edges: [{ from: 's1', to: 's2' }],
  }
  const c = await h.dev('create', { config: JSON.stringify(cfg) })
  check(c.ok === true && c.meeting?.state === 'DRAFT', 'meeting created')
  const mid = c.meeting.id, s1 = c.meeting.stages[0].id, s2 = c.meeting.stages[1].id
  let st = await h.dev('start', { meeting: mid })
  check(st.ok === true && st.meeting?.state === 'ACTIVE', 'meeting started')

  // 1) Mode probing: minimal / ptc / chat are marked proxy and get the proxy instruction; standard host does not.
  const agendaA = h.box['s-A'].steers.find((t) => t.includes('阶段 ID：' + s1)) || ''
  check(!agendaA.includes('特殊模式会话 · 无工具回传说明'), 'standard host A gets no proxy instruction')
  const agendaB = agendaOf('s-B', s1), agendaC = agendaOf('s-C', s1), agendaD = agendaOf('s-D', s1)
  check(agendaB.includes('minimal') && agendaC.includes('ptc') && agendaD.includes('chat'), 'minimal, ptc and chat members are each detected and receive proxy instructions with their mode')
  check(agendaB.includes('whalemeeting-proxy-v1') && agendaC.includes('whalemeeting-proxy-v1') && agendaD.includes('whalemeeting-proxy-v1'), 'all three special-mode Agendas include the proxy block format')
  check(agendaB.includes('你不需要调用 conference_wait') && agendaB.includes('公开池摘要'), 'proxy instruction explains inbound direct delivery and public digest (no conference_wait needed)')
  const nB = nonceOf(agendaB), nC = nonceOf(agendaC), nD = nonceOf(agendaD)
  check(!!nB && !!nC && !!nD && nB === nC && nB === nD, 'stage nonce present in all three proxy instructions')

  // 2) All three modes send messages through plain assistant text (no tool calls) -> standard host receives them via proxy.
  await emitAssistant('s-B', 11, '好的，下面是我的意见：\n' + block({ v: 1, meetingId: mid, stageId: s1, senderId: 's-B', nonce: nB, to: 's-A', body: 'minimal 通过 proxy 发送的意见' }))
  await emitAssistant('s-C', 12, block({ v: 1, meetingId: mid, stageId: s1, senderId: 's-C', nonce: nC, to: 's-A', body: 'ptc 通过 proxy 发送的意见' }))
  await emitAssistant('s-D', 13, block({ v: 1, meetingId: mid, stageId: s1, senderId: 's-D', nonce: nD, to: 's-A', body: 'chat 通过 proxy 发送的意见' }))
  let aw = await h.callTool('conference_wait', 's-A', { limit: 5 })
  const got = aw.ok && Array.isArray(aw.json?.messages) ? aw.json.messages : []
  check(got.some((m) => m.from?.sessionId === 's-B' && m.body === 'minimal 通过 proxy 发送的意见'), 'minimal proxy message arrives at standard A via conference_wait')
  check(got.some((m) => m.from?.sessionId === 's-C' && m.body === 'ptc 通过 proxy 发送的意见'), 'ptc proxy message arrives at standard A via conference_wait')
  check(got.some((m) => m.from?.sessionId === 's-D' && m.body === 'chat 通过 proxy 发送的意见'), 'chat proxy message arrives at standard A via conference_wait')
  check(got.filter((m) => ['minimal 通过 proxy 发送的意见', 'ptc 通过 proxy 发送的意见', 'chat 通过 proxy 发送的意见'].includes(m.body)).length === 3, 'each proxy message is sent exactly once')

  // 3) Duplicate block in a later turn is deduped; an invalid block receives a small receipt.
  await emitAssistant('s-B', 14, block({ v: 1, meetingId: mid, stageId: s1, senderId: 's-B', nonce: nB, to: 's-A', body: 'minimal 通过 proxy 发送的意见' }))
  aw = await h.callTool('conference_wait', 's-A')
  check(aw.ok === true && !(aw.json?.messages || []).some((m) => m.body === 'minimal 通过 proxy 发送的意见'), 'duplicate proxy block is ignored (dedupe)')
  await emitAssistant('s-C', 15, block({ v: 1, meetingId: mid, stageId: s1, senderId: 's-C', nonce: 'wrong-nonce', to: 's-A', body: '不应发送的错误 nonce' }), 20)
  await sleep(380)
  check(h.box['s-C'].followups.some((t) => t.includes('【鲸鱼娘大会·回执】') && t.includes('nonce')), 'invalid proxy block is rejected and member C gets a receipt')
  aw = await h.callTool('conference_wait', 's-A')
  check(aw.ok === true && !(aw.json?.messages || []).some((m) => m.body === '不应发送的错误 nonce'), 'invalid proxy block is not delivered')

  // 4) Inbound direct delivery to proxy members: private to minimal B, public directly to ptc C, private to chat D.
  let toB = await h.callTool('conference_send', 's-A', { stageId: s1, to: 's-B', body: '给 minimal 的私信' })
  check(toB.ok === true && toB.json?.ok === true && toB.json?.visibility === 'private', 'standard A sends private message to minimal B')
  await sleep(60)
  check(h.box['s-B'].followups.some((t) => t.includes('【鲸鱼娘大会·会议消息】') && t.includes('给 minimal 的私信')), 'minimal B receives private message directly as injected content (no conference_wait tool needed)')
  let bw = await h.callTool('conference_wait', 's-B')
  check(bw.ok === true && !(bw.json?.messages || []).some((m) => m.body === '给 minimal 的私信'), 'minimal B message is not double-queued in normal inbox/wait')
  let toC = await h.callTool('conference_send', 's-A', { stageId: s1, to: 's-C', visibility: 'public', body: '给 ptc 的公开消息正文' })
  check(toC.ok === true && toC.json?.ok === true && toC.json?.visibility === 'public', 'standard A sends public message directly to ptc C')
  await sleep(160)
  check(h.box['s-C'].followups.some((t) => t.includes('【鲸鱼娘大会·会议消息】') && t.includes('给 ptc 的公开消息正文')), 'direct proxy recipient C gets the public message directly as injected content')
  check(h.box['s-B'].steers.some((t) => t.includes('【鲸鱼娘大会·公开池摘要】') && t.includes('给 ptc 的公开消息正文')) && h.box['s-D'].steers.some((t) => t.includes('【鲸鱼娘大会·公开池摘要】') && t.includes('给 ptc 的公开消息正文')), 'non-direct proxy viewers minimal B and chat D get public-pool content digest, not a useless "call conference_public" nudge')
  check(!h.box['s-C'].steers.some((t) => t.includes('给 ptc 的公开消息正文')), 'direct proxy recipient C gets no duplicate digest')
  let toD = await h.callTool('conference_send', 's-A', { stageId: s1, to: 's-D', body: '给 chat 的私信' })
  check(toD.ok === true && toD.json?.ok === true, 'standard A sends private message to chat D')
  await sleep(60)
  check(h.box['s-D'].followups.some((t) => t.includes('【鲸鱼娘大会·会议消息】') && t.includes('给 chat 的私信')), 'chat D receives private message directly as injected content')
  let du = await h.callTool('conference_public', 's-D', { stageId: s1, mode: 'unread' })
  check(du.ok === true && du.json?.messages?.length === 0, 'proxy chat D public digest advances its unread cursor (no duplicate unread after digest)')

  // 4b) Proxy interject: minimal B sent a normal message to ptc C (already delivered directly), C is now actually running
  // a turn and has not replied -> B can interject via a proxy block; the target receives the interjection via steer.
  await emitAssistant('s-B', 21, block({ v: 1, meetingId: mid, stageId: s1, senderId: 's-B', nonce: nB, to: 's-C', body: '请回答我的问题（等待中）' }))
  check(h.box['s-C'].followups.some((t) => t.includes('请回答我的问题（等待中）')), 'ptc C receives B normal proxy message directly')
  await sleep(30)
  h.states['s-C'].running = true
  h.emit('session/event', { id: 's-C' }, { type: 'turn/start' })
  await emitAssistant('s-B', 22, block({ v: 1, meetingId: mid, stageId: s1, senderId: 's-B', nonce: nB, to: 's-C', interject: true, body: '请尽快回答（proxy 插话）' }), 100)
  check(h.box['s-C'].steers.some((t) => t.includes('请尽快回答（proxy 插话）')), 'proxy interject reaches actually-running target C via steer')
  h.states['s-C'].running = false
  h.emit('session/event', { id: 's-C' }, { type: 'turn/end' })
  await sleep(80)

  // 5) Standard host completes stage 1 -> chat member D becomes host of stage 2; chat D completes stage 2 via proxy block -> CLOSED.
  let comp1 = await h.callTool('conference_complete', 's-A', { stageId: s1, summary: '阶段一完成：三特殊模式均已通过 proxy 发言并直接收到消息。', result: 'completed' })
  check(comp1.ok === true && comp1.json?.ok === true && comp1.json?.meetingState === 'ACTIVE' && comp1.json?.startedStages?.includes(s2), 'standard host completes stage 1, stage 2 starts with chat host D')
  const agendaD2 = agendaOf('s-D', s2)
  const nD2 = nonceOf(agendaD2)
  check(!!agendaD2 && !!nD2 && agendaD2.includes('只有本阶段主持人') && agendaD2.includes('complete:true'), 'chat host D receives stage 2 Agenda with host completion proxy block instructions')
  await emitAssistant('s-D', 16, '作为本阶段主持人，我提交阶段收尾：\n' + block({ v: 1, meetingId: mid, stageId: s2, senderId: 's-D', nonce: nD2, complete: true, result: 'completed', summary: '聊天模式主持人阶段二完成：proxy 收尾成功，交接完毕。' }), 160)
  let state = await h.dev('state', { meeting: mid })
  const m = state.meeting || {}
  const st2 = (m.stages || []).find((x) => x.id === s2) || {}
  check(m.state === 'CLOSED', 'meeting is CLOSED after chat host D submits proxy completion')
  check(st2.state === 'COMPLETED' && st2.result === 'completed' && String(st2.summary || '').includes('聊天模式主持人阶段二完成'), 'stage 2 minutes are recorded from the chat mode proxy completion')
  let closedNotice = h.box['s-D'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('聊天模式主持人阶段二完成')) || h.box['s-A'].steers.some((t) => t.includes('【鲸鱼娘大会·阶段收尾】') && t.includes('聊天模式主持人阶段二完成'))
  check(closedNotice, 'stage-closing notice is delivered after proxy completion as well')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('proxy-modes')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
