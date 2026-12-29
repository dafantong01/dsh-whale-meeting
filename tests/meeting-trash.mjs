// Whole-meeting soft delete to .meetingtrash + weekly-style retention cleanup.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInstance, makeChecks } from './lib/harness.mjs'

// Short retention / sweep for test only (read when index.js is first imported by the harness).
process.env.WHALEMEETING_TRASH_RETENTION_MS = '500'
process.env.WHALEMEETING_TRANSCRIPT_SWEEP_MS = '50'
process.env.WHALEMEETING_TRANSCRIPT_RETENTION_DAYS = 'never'

const h = await createInstance()
const { check, finish } = makeChecks()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const trashRoot = join(h.dir, '.meetingtrash')
const meetingDir = (id) => join(h.dir, 'meetings', id)

async function makeClosedMeeting(title) {
  const cfg = {
    title, goal: 'g',
    stages: [{ key: 'a', name: '阶段甲', goal: 'g', hostSessionId: 's-A', members: ['s-A', 's-B'] }],
    edges: [],
  }
  const c = await h.dev('create', { config: JSON.stringify(cfg) })
  if (!c.ok) throw new Error('create failed: ' + c.error)
  const mid = c.meeting.id
  const stg = c.meeting.stages[0].id
  const st = await h.dev('start', { meeting: mid })
  if (!st.ok) throw new Error('start failed: ' + st.error)
  const comp = await h.callTool('conference_complete', 's-A', { stageId: stg, result: 'completed', summary: '完成' })
  if (!(comp.ok && comp.json?.ok)) throw new Error('complete failed: ' + JSON.stringify(comp))
  return mid
}

try {
  // 1) Closed meeting appears in history and disk; whole-meeting delete moves its entire dir to .meetingtrash.
  const mid = await makeClosedMeeting('回收站测试会')
  const snap0 = await h.ui('snapshot')
  check(snap0.ok === true && snap0.history?.some((m) => m.id === mid), 'closed meeting appears in past-meeting history before delete')
  check(existsSync(join(meetingDir(mid), 'meta.json')) && existsSync(join(meetingDir(mid), 'minutes.md')) && existsSync(join(meetingDir(mid), 'transcript.jsonl')), 'closed meeting has meta/minutes/transcript on disk')

  const del = await h.ui('delete_meetings', { ids: [mid] })
  check(del.ok === true && Array.isArray(del.deleted) && del.deleted.includes(mid) && Array.isArray(del.failed) && del.failed.length === 0, 'delete_meetings reports the closed meeting soft-deleted')
  check(!existsSync(meetingDir(mid)), 'source meeting dir removed from meetings/')
  const trashEntries = existsSync(trashRoot) ? readdirSync(trashRoot) : []
  const movedName = trashEntries.find((n) => n.startsWith(mid + '__'))
  check(!!movedName && /__\d+$/.test(movedName), 'meeting dir moved to .meetingtrash with timestamp suffix')
  check(!!movedName && existsSync(join(trashRoot, movedName, 'meta.json')) && existsSync(join(trashRoot, movedName, 'minutes.md')) && existsSync(join(trashRoot, movedName, 'transcript.jsonl')), 'moved whole meeting keeps meta/minutes/transcript intact in trash')
  const snap1 = await h.ui('snapshot')
  check(snap1.ok === true && !snap1.history?.some((m) => m.id === mid), 'soft-deleted meeting disappears from past-meeting history')
  const afterMeetings = await h.dev('meetings')
  check(afterMeetings.ok === true && !afterMeetings.meetings.some((m) => m.id === mid), 'soft-deleted closed meeting removed from in-memory meetings list')

  // 2) Active meetings cannot be deleted; invalid ids are rejected without touching files.
  const activeCfg = {
    title: '活动会议不可删', goal: 'g',
    stages: [{ key: 'a', name: '阶段甲', goal: 'g', hostSessionId: 's-A', members: ['s-A', 's-B'] }],
    edges: [],
  }
  const ac = await h.dev('create', { config: JSON.stringify(activeCfg) })
  const activeId = ac.meeting.id
  const ast = await h.dev('start', { meeting: activeId })
  check(ac.ok === true && ast.ok === true && ast.meeting?.state === 'ACTIVE', 'active test meeting started')
  const delActive = await h.ui('delete_meetings', { ids: [activeId] })
  check(delActive.ok === true && delActive.deleted?.length === 0 && delActive.failed?.some((f) => f.id === activeId && /only CLOSED/.test(f.error || '')), 'active meeting refused with clear only-CLOSED error')
  check(existsSync(meetingDir(activeId)), 'active meeting dir remains on disk after refused delete')
  const delBad = await h.ui('delete_meetings', { ids: ['../meetings'] })
  check(delBad.ok === true && delBad.deleted?.length === 0 && delBad.failed?.some((f) => /invalid meeting id/.test(f.error || '')), 'invalid meeting id rejected')
  check(await h.dev('stop', { meeting: activeId }).then((r) => r.ok === true), 'active test meeting stopped/closed for subsequent tests')

  // 3) Weekly-style retention sweep removes expired trash entries automatically.
  check(existsSync(join(trashRoot, movedName)), 'trash entry still present before retention window expires')
  await sleep(1100)
  check(!existsSync(join(trashRoot, movedName)), 'trash entry automatically purged after retention window')
  check(existsSync(trashRoot), '.meetingtrash dir remains after sweep')

  // 4) Existing transcript-only deletion still works, and whole-meeting deletion works after transcript cleanup.
  const tr = await h.ui('delete_transcripts', { ids: [activeId] })
  check(tr.ok === true && tr.deleted?.includes(activeId), 'delete_transcripts still deletes transcript only')
  check(!existsSync(join(meetingDir(activeId), 'transcript.jsonl')) && existsSync(join(meetingDir(activeId), 'minutes.md')), 'transcript-only delete keeps minutes.md')
  const del2 = await h.ui('delete_meetings', { ids: [activeId] })
  check(del2.ok === true && del2.deleted?.includes(activeId), 'whole-meeting delete works for a meeting whose transcript was already cleaned')
  const moved2 = (existsSync(trashRoot) ? readdirSync(trashRoot) : []).find((n) => n.startsWith(activeId + '__'))
  check(!!moved2 && existsSync(join(trashRoot, moved2, 'minutes.md')) && existsSync(join(trashRoot, moved2, 'meta.json')), 'transcript-cleaned meeting still moves with minutes/meta intact')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('meeting-trash')
  h.dispose()
  h.removeData()
  process.exit(code || process.exitCode || 0)
}
