// v0.1.4-dev.3: conference_history read-only lookup — attended only, keyword/month filters, fixed page size 5, paths only.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInstance, makeChecks } from './lib/harness.mjs'

const h = await createInstance({ sessionIds: ['s-A', 's-B', 's-C', 's-D'] })
const { check, finish } = makeChecks()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startMeeting(title, members) {
  const cfg = {
    title, goal: 'g',
    stages: [{ key: 'a', name: '阶段甲', goal: 'g', hostSessionId: members[0], members }],
    edges: [],
  }
  const c = await h.dev('create', { config: JSON.stringify(cfg) })
  if (!c.ok) throw new Error('create failed: ' + c.error)
  const st = await h.dev('start', { meeting: c.meeting.id })
  if (!st.ok) throw new Error('start failed: ' + st.error)
  return { id: c.meeting.id, stageId: c.meeting.stages[0].id }
}
async function closeMeeting(x, host, summary = '完成') {
  const r = await h.callTool('conference_complete', host, { stageId: x.stageId, result: 'completed', summary })
  if (!(r.ok && r.json?.ok)) throw new Error('complete failed: ' + JSON.stringify(r))
}
const idsOf = (res) => (res.json?.meetings || []).map((m) => m.id)
const monthOf = (ms) => {
  const d = new Date(Number(ms))
  return String(d.getFullYear()) + '-' + String(d.getMonth() + 1).padStart(2, '0')
}

try {
  // Seven closed meetings attended by s-A and s-B. Meeting 4 has a special keyword only in its minutes body.
  const meetings = []
  for (let i = 1; i <= 7; i++) {
    const x = await startMeeting('往期测试-' + i, ['s-A', 's-B'])
    await closeMeeting(x, 's-A', i === 4 ? '阶段完成，补充关键词 ZETA-纪要关键词。' : '完成')
    meetings.push(x)
    await sleep(6)
  }
  // Give meeting 1 a controlled old closedAt so month filtering is tested without relying on the wall clock.
  const oldMs = Date.parse('2001-02-03T12:00:00Z')
  const oldMonth = monthOf(oldMs)
  const m1MetaPath = join(h.dir, 'meetings', meetings[0].id, 'meta.json')
  const m1Meta = JSON.parse(readFileSync(m1MetaPath, 'utf8'))
  m1Meta.closedAt = oldMs
  writeFileSync(m1MetaPath, JSON.stringify(m1Meta, null, 2))
  const currentMonth = monthOf(JSON.parse(readFileSync(join(h.dir, 'meetings', meetings[6].id, 'meta.json'), 'utf8')).closedAt)

  // Active meeting attended by s-A and s-C must not be listed yet.
  const active = await startMeeting('进行中的会', ['s-A', 's-C'])

  // 1) No params still paginated: page 1, pageSize 5, total 7, newest first, active excluded.
  const a = await h.callTool('conference_history', 's-A')
  check(a.ok === true && a.json?.ok === true, 'conference_history returns ok JSON for a member')
  check(a.json.page === 1 && a.json.pageSize === 5 && a.json.total === 7 && a.json.totalPages === 2 && a.json.hasMore === true, 'no-param call defaults to page 1 with pageSize 5/total/totalPages/hasMore')
  check(a.json.meetings.length === 5 && JSON.stringify(idsOf(a)) === JSON.stringify([meetings[6].id, meetings[5].id, meetings[4].id, meetings[3].id, meetings[2].id]), 'page 1 has 5 newest attended closed meetings in descending order; active excluded')
  check(!idsOf(a).includes(active.id), 'active meeting is not listed')
  check((await h.callTool('conference_history', 's-B')).json.total === 7 && idsOf(await h.callTool('conference_history', 's-B')).length === 5, 's-B also sees its own 7 attended meetings')

  // 2) Page 2 returns the remaining 2; page 3 is empty but well-formed.
  const p2 = await h.callTool('conference_history', 's-A', { page: 2 })
  check(p2.ok === true && p2.json.page === 2 && p2.json.meetings.length === 2 && JSON.stringify(idsOf(p2)) === JSON.stringify([meetings[1].id, meetings[0].id]) && p2.json.hasMore === false && p2.json.total === 7 && p2.json.totalPages === 2, 'page 2 returns remaining 2 meetings and hasMore=false')
  const p3 = await h.callTool('conference_history', 's-A', { page: 3 })
  check(p3.ok === true && p3.json.page === 3 && p3.json.meetings.length === 0 && p3.json.hasMore === false && p3.json.total === 7 && p3.json.totalPages === 2 && p3.json.note.includes('当前页没有结果'), 'page beyond last returns empty list with stable metadata/note')

  // 3) Result shape: only metadata + absolute path, never the minutes body.
  const item = a.json.meetings[0]
  check(JSON.stringify(Object.keys(item).sort()) === JSON.stringify(['closedAt', 'id', 'minutesPath', 'title']), 'history item has only id/title/closedAt/minutesPath')
  check(item.title === '往期测试-7' && item.minutesPath === join(h.dir, 'meetings', item.id, 'minutes.md') && existsSync(item.minutesPath), 'item carries title and existing absolute minutesPath')
  const raw = JSON.stringify(a.json)
  check(!raw.includes('## 阶段纪要') && !raw.includes('# 往期测试') && raw.includes('minutesPath') && a.json.note.includes('不返回正文'), 'history response embeds paths/note only, not minutes body')
  const minutesText = readFileSync(item.minutesPath, 'utf8')
  check(minutesText.includes('# 往期测试-7') && minutesText.includes('阶段纪要'), 'session can read minutes from the returned path')

  // 4) Keyword search: title, minutes body, case-insensitive, no match, still paginated.
  const kwTitle = await h.callTool('conference_history', 's-A', { keyword: '往期测试-3' })
  check(kwTitle.json.total === 1 && kwTitle.json.meetings.length === 1 && idsOf(kwTitle)[0] === meetings[2].id && kwTitle.json.page === 1 && kwTitle.json.pageSize === 5 && kwTitle.json.hasMore === false, 'keyword matches title and returns one result')
  const kwBody = await h.callTool('conference_history', 's-A', { keyword: 'zeta' })
  check(kwBody.json.total === 1 && kwBody.json.meetings.length === 1 && idsOf(kwBody)[0] === meetings[3].id && kwBody.json.meetings[0].title === '往期测试-4', 'keyword matches minutes body case-insensitively')
  const kwNone = await h.callTool('conference_history', 's-A', { keyword: '没有这个关键词XYZ' })
  check(kwNone.ok === true && kwNone.json.total === 0 && kwNone.json.totalPages === 0 && kwNone.json.hasMore === false && kwNone.json.meetings.length === 0 && kwNone.json.page === 1, 'keyword with no match returns an empty well-formed page')
  const kwPage = await h.callTool('conference_history', 's-A', { keyword: '往期测试', page: 2 })
  check(kwPage.json.total === 7 && kwPage.json.page === 2 && kwPage.json.meetings.length === 2 && kwPage.json.hasMore === false, 'keyword results are paginated at 5 per page')

  // 5) Month filter (local YYYY-MM from closedAt) and combined keyword+month.
  const mOld = await h.callTool('conference_history', 's-A', { month: oldMonth })
  check(mOld.json.total === 1 && mOld.json.meetings.length === 1 && idsOf(mOld)[0] === meetings[0].id && mOld.json.page === 1, 'month filter returns only the meeting in the requested local month')
  const mNow = await h.callTool('conference_history', 's-A', { month: currentMonth })
  check(mNow.json.total === 6 && mNow.json.meetings.length === 5 && mNow.json.hasMore === true && mNow.json.totalPages === 2 && !idsOf(mNow).includes(meetings[0].id) && !idsOf(mNow).includes(active.id), 'current month returns remaining 6, paginated 5 per page; old-month and active meetings excluded')
  const combined = await h.callTool('conference_history', 's-A', { keyword: 'zeta', month: currentMonth })
  check(combined.json.total === 1 && idsOf(combined)[0] === meetings[3].id, 'keyword + month filters combine')
  const combinedNone = await h.callTool('conference_history', 's-A', { keyword: 'zeta', month: oldMonth })
  check(combinedNone.json.total === 0 && combinedNone.json.meetings.length === 0, 'keyword + month with no overlap returns empty')

  // 6) Invalid parameters are explicit errors, not silent fallbacks.
  for (const bad of [{ page: 0 }, { page: 1.5 }, { page: 'abc' }]) {
    const r = await h.callTool('conference_history', 's-A', bad)
    check(r.ok === true && r.json?.ok === false && /page/.test(r.json.error || ''), 'invalid page ' + JSON.stringify(bad) + ' rejected with clear error')
  }
  for (const bad of [{ month: '2026-13' }, { month: '2026-1' }, { month: 'nope' }]) {
    const r = await h.callTool('conference_history', 's-A', bad)
    check(r.ok === true && r.json?.ok === false && /month/.test(r.json.error || ''), 'invalid month ' + JSON.stringify(bad) + ' rejected with clear error')
  }
  const badKw = await h.callTool('conference_history', 's-A', { keyword: 123 })
  check(badKw.ok === true && badKw.json?.ok === false && /keyword/.test(badKw.json.error || ''), 'non-string keyword rejected with clear error')

  // 7) Isolation: s-C only attended the active meeting; s-D attended none.
  const c0 = await h.callTool('conference_history', 's-C')
  const d0 = await h.callTool('conference_history', 's-D')
  check(c0.ok === true && c0.json.total === 0 && c0.json.meetings.length === 0 && c0.json.page === 1 && c0.json.pageSize === 5, 's-C sees no closed history yet (only its active meeting)')
  check(d0.ok === true && d0.json.total === 0 && d0.json.meetings.length === 0 && d0.json.note.includes('不返回正文'), 'unattended s-D gets an empty list with guidance note')

  // 8) Closing the active meeting makes it visible to its attendees; still not to non-attendees.
  const closeActive = await h.callTool('conference_complete', 's-A', { stageId: active.stageId, result: 'completed', summary: '完成' })
  check(closeActive.ok === true && closeActive.json?.ok === true, 'active meeting closed for test')
  const acA = await h.callTool('conference_history', 's-A', { keyword: '进行中的会' })
  const acB = await h.callTool('conference_history', 's-B', { keyword: '进行中的会' })
  const acC = await h.callTool('conference_history', 's-C', { keyword: '进行中的会' })
  check(idsOf(acA).includes(active.id) && idsOf(acC).includes(active.id) && acB.json.total === 0, 'newly closed meeting visible only to s-A/s-C, not s-B')

  // 9) Transcript cleanup keeps history; whole-meeting soft delete hides it from history.
  const tr = await h.ui('delete_transcripts', { ids: [meetings[1].id] })
  check(tr.ok === true && tr.deleted?.includes(meetings[1].id), 'transcript-only cleanup succeeded')
  const stillM2 = await h.callTool('conference_history', 's-A', { keyword: '往期测试-2' })
  check(stillM2.json.total === 1 && idsOf(stillM2)[0] === meetings[1].id, 'transcript-only cleanup keeps meeting in conference_history')
  const del = await h.ui('delete_meetings', { ids: [meetings[6].id] })
  check(del.ok === true && del.deleted?.includes(meetings[6].id), 'm7 soft-deleted to .meetingtrash')
  const afterDel = await h.callTool('conference_history', 's-A', { keyword: '往期测试-7' })
  check(afterDel.ok === true && afterDel.json.total === 0 && afterDel.json.meetings.length === 0, 'soft-deleted meeting no longer appears in conference_history')
  const totalAfter = await h.callTool('conference_history', 's-A')
  check(totalAfter.json.total === 7 && totalAfter.json.meetings.length === 5, 'total after soft delete reflects remaining 7 attended closed meetings')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('history-tool')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
