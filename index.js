// 鲸鱼娘大会（dsh-whale-meeting）— host plugin 0.1.0.
// Multi-meeting + session locks + multi-stage DAG + stage result enum (completed/partial/abandoned/failed/blocked)
// + auto-pause on abnormal stage result + reload/skip/finish actions + settlement files.
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { mkdirSync, writeFileSync, appendFileSync, rmSync, renameSync, readdirSync, readFileSync, existsSync, statSync, openSync, fsyncSync, closeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'whalemeeting'
export const inject = ['tools', 'agents', 'webServer', 'sessionController']

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN_VERSION = '0.1.5'
const DATA_ROOT = process.env.WHALEMEETING_DATA_DIR || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'whalemeeting-data')
const DEV_TOKEN = randomBytes(18).toString('hex')
const MAX_MESSAGES_PER_WAIT = 5
const PUBLIC_REMINDER_INTERVAL_MS = Math.max(50, Number(process.env.WHALEMEETING_REMINDER_INTERVAL_MS) || 60000)
const TRANSCRIPT_RETENTION_RAW = String(process.env.WHALEMEETING_TRANSCRIPT_RETENTION_DAYS ?? '').trim().toLowerCase()
const TRANSCRIPT_RETENTION_MODE = ['never', 'off', 'false', '0'].includes(TRANSCRIPT_RETENTION_RAW) ? 'never'
  : (['immediate', 'now', '0s'].includes(TRANSCRIPT_RETENTION_RAW) ? 'immediate' : 'days')
const TRANSCRIPT_RETENTION_DAYS = (() => {
  const n = Number(TRANSCRIPT_RETENTION_RAW)
  return (TRANSCRIPT_RETENTION_RAW === '' || !Number.isFinite(n) || n <= 0) ? 7 : n
})()
const TRANSCRIPT_RETENTION_MS = TRANSCRIPT_RETENTION_MODE === 'never' ? null : (TRANSCRIPT_RETENTION_MODE === 'immediate' ? 0 : Math.round(TRANSCRIPT_RETENTION_DAYS * 86400000))
const _transcriptMaxRaw = process.env.WHALEMEETING_TRANSCRIPT_MAX_MB
const _transcriptMaxNum = Number(_transcriptMaxRaw)
const TRANSCRIPT_MAX_MB = (_transcriptMaxRaw === undefined || String(_transcriptMaxRaw).trim() === '' || !Number.isFinite(_transcriptMaxNum) || _transcriptMaxNum < 0) ? 200 : _transcriptMaxNum
const TRANSCRIPT_MAX_BYTES = Math.round(TRANSCRIPT_MAX_MB * 1024 * 1024)
const TRANSCRIPT_SWEEP_INTERVAL_MS = Math.max(50, Number(process.env.WHALEMEETING_TRANSCRIPT_SWEEP_MS) || 3600000)
// Whole-meeting soft delete: keep trashed meeting dirs for a week, then purge on sweep/startup.
const TRASH_RETENTION_MS = Math.max(50, Number(process.env.WHALEMEETING_TRASH_RETENTION_MS) || 7 * 24 * 60 * 60 * 1000)
const MEETING_TRASH_DIR = join(DATA_ROOT, '.meetingtrash')
const TIME_TICK_MS = Math.max(20, Number(process.env.WHALEMEETING_TIME_TICK_MS) || 5000)
const TIME_MIN_GAP_MS = Math.max(0, Number(process.env.WHALEMEETING_TIME_MIN_GAP_MS) || 5 * 60 * 1000)
const HOST_IDLE_MS = Math.max(20, Number(process.env.WHALEMEETING_HOST_IDLE_MS) || 5 * 60 * 1000)
const INTERJECT_TIMEOUT_MS = Math.max(20, Number(process.env.WHALEMEETING_INTERJECT_TIMEOUT_MS) || 180000)
const INTERJECT_COOLDOWN_MS = Math.max(0, process.env.WHALEMEETING_INTERJECT_COOLDOWN_MS !== undefined ? Number(process.env.WHALEMEETING_INTERJECT_COOLDOWN_MS) : 60000)
const INTERJECT_MAX_RETRIES = 2
const isValidTimeLimitMin = (v) => Number.isInteger(v) && v >= 5 && v % 5 === 0
const STAGE_RESULTS = ['completed', 'partial', 'abandoned', 'failed', 'blocked']
const CHECKPOINT_SCHEMA_VERSION = 1
// 默认规范：所有大会自带，随阶段 Conference Summary 发出，并写入结算纪要大会概况。
const DEFAULT_NORMS = [
  '涉及需要直接操作其他会话或宿主，或其它高风险操作前：先用 ask_user_question 工具问用户，征得同意，或由用户手动处理。',
  '同一时间最多只允许一个会话使用 computer use。',
  '若自己同工作区有多名成员参会：使用 computer use，或操作同一文件/端口/git 前，先发消息告知其他成员。',
  '各主会话之间平等对话，不分等级。',
  '需要用户回答、确认或授权时，优先使用 ask_user_question 工具；需要给用户留言、提交待阅时，使用 conference_send 的 to:"user"（进入用户待阅）。不要只在普通回复正文里向用户提问或等待用户切屏。',
]
const CHECKPOINT_HEARTBEAT_MS = Math.max(50, Number(process.env.WHALEMEETING_HEARTBEAT_MS) || 30000)
const NETWORK_FAILURE_CODES = new Set(['TRANSPORT', 'STREAM_CLOSED', 'TIMEOUT', 'RATE_LIMIT', 'SERVER'])
const SPECIAL_REQUIREMENTS = [
  { id: 'subagents', label: '允许按需使用子代理', sentence: '本阶段各成员可按需使用子代理（subagent）来并行处理子任务。' },
  { id: 'cua', label: '允许按需使用 computer use', sentence: '本阶段各成员可按需使用 computer use；同一时刻最多只允许一个会话使用，使用前先告知其他成员。' },
  { id: 'writeFiles', label: '允许修改/写入工作区文件', sentence: '本阶段各成员可按需创建或修改工作区文件。' },
  { id: 'runCommands', label: '允许执行终端命令', sentence: '本阶段各成员可按需运行终端命令。' },
  { id: 'web', label: '允许联网检索', sentence: '本阶段各成员可按需使用 web_search / web_fetch 检索资料。' },
  { id: 'readOnly', label: '只读模式（不改文件、不执行写入）', sentence: '本阶段为只读评审：只讨论与查看，不修改文件、不运行会改变状态的命令。' },
]
const SPECIAL_READONLY_EXCLUDES = ['writeFiles', 'runCommands']
const SPECIAL_PRESETS = new Set(['minimal', 'ptc', 'chat'])

function normalizeSpecialRequirements(input) {
  const raw = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(',') : [])
  const wanted = new Set(raw.map((x) => String(x).trim()).filter(Boolean))
  const out = SPECIAL_REQUIREMENTS.map((o) => o.id).filter((id) => wanted.has(id))
  return out.includes('readOnly') ? out.filter((id) => !SPECIAL_READONLY_EXCLUDES.includes(id)) : out
}
function shortSid(sid) {
  const s = String(sid ?? '')
  return s.length > 8 ? '…' + s.slice(-6) : s
}

// ---------- parallel-stage membership rules (V1.4 / TC-44) ----------
// Level = earliest possible wave: roots are level 1; any other stage is
// 1 + max(level of its direct predecessors). Same-level stages are parallel.
export function computeStageLevels(stages, edges) {
  const byId = new Map((stages || []).map((s) => [s.id, s]))
  const preds = new Map((stages || []).map((s) => [s.id, []]))
  for (const e of edges || []) {
    if (byId.has(e.from) && byId.has(e.to)) preds.get(e.to).push(e.from)
  }
  const levels = new Map()
  const visiting = new Set()
  const levelOf = (id) => {
    if (levels.has(id)) return levels.get(id)
    if (visiting.has(id)) throw new Error('阶段依赖成环，无法计算层级')
    visiting.add(id)
    let lv = 1
    for (const pid of preds.get(id) || []) lv = Math.max(lv, levelOf(pid) + 1)
    visiting.delete(id)
    levels.set(id, lv)
    return lv
  }
  for (const s of stages || []) levelOf(s.id)
  return levels
}

// Only a session that hosts EVERY same-level stage it appears in may be shared
// across those parallel stages. Any occurrence as an ordinary member makes the
// session a duplicate ordinary member (including host-in-one + member-in-another).
// Stages on different levels may reuse the same session freely.
export function findParallelMemberConflicts(stages, edges, titles = {}) {
  const levels = computeStageLevels(stages, edges)
  const buckets = new Map() // level -> Map<sessionId, { stages:[], ordinary:[] }>
  for (const st of stages || []) {
    const lv = levels.get(st.id)
    if (!buckets.has(lv)) buckets.set(lv, new Map())
    const bucket = buckets.get(lv)
    for (const mem of st.members || []) {
      const sid = typeof mem === 'string' ? mem : mem?.sessionId
      if (!sid) continue
      let rec = bucket.get(sid)
      if (!rec) { rec = { stages: [], ordinary: [] }; bucket.set(sid, rec) }
      rec.stages.push(st)
      if (st.hostSessionId !== sid) rec.ordinary.push(st)
    }
  }
  const conflicts = []
  for (const level of [...buckets.keys()].sort((a, b) => a - b)) {
    for (const [sessionId, rec] of buckets.get(level)) {
      if (rec.stages.length < 2 || rec.ordinary.length === 0) continue
      conflicts.push({
        level, sessionId,
        displayName: (titles && titles[sessionId]) || '',
        stageIds: rec.stages.map((x) => x.id),
        stageNames: rec.stages.map((x) => x.name || x.goal || x.key || x.id),
        ordinaryStageIds: rec.ordinary.map((x) => x.id),
        ordinaryStageNames: rec.ordinary.map((x) => x.name || x.goal || x.key || x.id),
        reason: rec.ordinary.length === rec.stages.length ? 'parallel-ordinary-member' : 'host-is-ordinary-elsewhere',
      })
    }
  }
  return conflicts
}

export function formatParallelConflictError(conflicts) {
  return (conflicts || []).map((c) => {
    const stagesText = c.stageNames.map((n) => `「${n}」`).join('、')
    const name = c.displayName || shortSid(c.sessionId)
    let roleText = '是普通成员'
    if (c.reason === 'host-is-ordinary-elsewhere') roleText = `在${c.ordinaryStageNames.map((n) => `「${n}」`).join('、')}是普通成员`
    return `同层级（第 ${c.level} 层）并行阶段 ${stagesText} 不能共用普通成员「${name}」（${c.sessionId}）：该会话${roleText}；同一会话只有在这些同层阶段全部担任主持人时才能共用，不同层级可以复用成员`
  }).join('；')
}

function fmtTime(t) {
  if (!t) return '—'
  try { return new Date(t).toLocaleString('zh-CN', { hour12: false }) } catch { return String(t) }
}
const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
}
function sidOf(agent) {
  return agent?.session?.header?.id ?? agent?.session?.id ?? null
}

export function apply(ctx) {
  const tools = ctx.tools
  const agents = ctx.agents
  const webServer = ctx.webServer
  if (!tools || !agents || !webServer) return
  try { mkdirSync(DATA_ROOT, { recursive: true }); writeFileSync(join(DATA_ROOT, 'dev-token.txt'), DEV_TOKEN, 'utf8') } catch { /* ignore */ }

  const S = {
    meetings: new Map(),  // meetingId -> meeting
    locks: new Map(),     // sessionId -> meetingId (held until CLOSED)
    handles: new Map(),
    busy: new Set(),
    armed: new Set(),
    turnText: new Map(),
    timers: new Map(),    // meetingId -> public-pool reminder setInterval handle
    timeTimers: new Map(), // meetingId -> time-limit / host-idle reminder setInterval handle
    softSteerQueue: new Map(), // sessionId -> queued plugin reminders (drained via native steer at turn-stopping)
    waitQueue: [],        // meetingIds in FIFO order for PAUSED(lock_conflict) meetings
    recoveryDone: false,
    recoveryReport: null,
    cleanupTimers: new Map(),
    cleanupReport: null,
    trashCleanupReport: null,
  }
  let recoveryPromise = null
  const uid = (prefix) => `${prefix}-${randomUUID().slice(0, 8)}`
  const meetingDir = (id) => join(DATA_ROOT, 'meetings', id)
  function ensureDir(dir) { try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ } }

  // ---------- meeting helpers ----------
  function allMemberIds(m) {
    const seen = new Set()
    for (const st of m.stages) for (const mem of st.members) seen.add(mem.sessionId)
    return [...seen]
  }
  const memberOfStage = (stage, sid) => stage?.members?.find((x) => x.sessionId === sid)
  function memberAnywhere(m, sid) {
    for (const st of m.stages) { const mem = memberOfStage(st, sid); if (mem) return { stage: st, mem } }
    return null
  }
  function stageById(m, id) { return m.stages.find((s) => s.id === id) || null }
  function predecessors(m, sid) { return m.edges.filter((e) => e.to === sid).map((e) => stageById(m, e.from)).filter(Boolean) }
  function doneForGating(st) { return st.state === 'COMPLETED' || st.state === 'SKIPPED' }
  function displayNameOf(m, sid) {
    if (sid === 'user') return '用户'
    const title = (m.titles && m.titles[sid]) || shortSid(sid)
    const same = allMemberIds(m).filter((x) => ((m.titles && m.titles[x]) || shortSid(x)) === title)
    return same.length > 1 ? `${title}（${shortSid(sid)}）` : title
  }
  function fromEnvelope(m, stage, sid) {
    return { sessionId: sid, displayName: displayNameOf(m, sid), role: stage?.hostSessionId === sid ? 'host' : 'member' }
  }

  function meetingOf(sid) {
    const mid = S.locks.get(sid)
    return mid ? (S.meetings.get(mid) || null) : null
  }
  function findMeetingForSession(sid) {
    let found = null
    for (const m of S.meetings.values()) {
      if (allMemberIds(m).includes(sid)) { found = m; if (m.state !== 'CLOSED') return m }
    }
    return found
  }

  // ---------- logs / view / persistence ----------
  function log(m, obj) {
    const ev = { at: new Date().toISOString(), ...obj }
    m.transcript.push(ev)
    try { appendFileSync(join(meetingDir(m.id), 'transcript.jsonl'), JSON.stringify(ev) + '\n', 'utf8') } catch { /* ignore */ }
    return ev
  }
  function saveState(m) {
    try {
      if (m.state === 'CLOSED' || m.state === 'CLOSING') return
      ensureDir(meetingDir(m.id))
      const dir = meetingDir(m.id)
      const cur = join(dir, 'state.json')
      const prev = join(dir, 'state.prev.json')
      // Keep the previous valid checkpoint as a fallback generation.
      try {
        if (existsSync(cur)) {
          const oldText = readFileSync(cur, 'utf8')
          try { JSON.parse(oldText); writeFileAtomic(prev, oldText) } catch { /* do not overwrite good prev with corrupt cur */ }
        }
      } catch { /* ignore */ }
      writeFileAtomic(cur, JSON.stringify(meetingSnapshot(m), null, 2))
    } catch { /* ignore */ }
  }
  function writeFileAtomic(file, data) {
    ensureDir(dirname(file))
    const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`
    writeFileSync(tmp, data, 'utf8')
    try { const fd = openSync(tmp, 'r+'); try { fsyncSync(fd) } finally { closeSync(fd) } } catch { /* fsync best effort */ }
    renameSync(tmp, file)
  }
  function lockConflictsOf(m) {
    return allMemberIds(m).filter((sid) => {
      const holder = S.locks.get(sid)
      return holder && holder !== m.id
    }).map((sid) => ({ sessionId: sid, heldBy: S.locks.get(sid) }))
  }
  function viewStage(st) {
    return {
      id: st.id, key: st.key ?? null, name: st.name || '', goal: st.goal, generalNotes: st.generalNotes || '',
      hostSessionId: st.hostSessionId || null, timeLimitMin: st.timeLimitMin ?? null,
      specialRequirements: Array.isArray(st.specialRequirements) ? st.specialRequirements.slice() : [],
      members: (st.members || []).map((x) => ({ sessionId: x.sessionId, note: x.note || '', mode: x.mode || '', proxy: !!x.proxy })),
      state: st.state, result: st.result || null, summary: st.summary || '', partialReason: st.partialReason || '',
      startedAt: st.startedAt || null, endedAt: st.endedAt || null, attempts: st.attempts || 0,
      skipped: !!st.skipped, skippedAt: st.skippedAt || null, skippedFromResult: st.skippedFromResult || null,
      announced: !!st.announcedNonce && st.announcedNonce === st.nonce,
    }
  }
  // External/API view: explicit allowlist. Never expose message bodies, inbox, tracks, nonces, mode probes or proxy dedupe state.
  function meetingView(m) {
    if (!m) return null
    const view = {
      id: m.id, title: m.title, goal: m.goal, generalNotes: m.generalNotes || '',
      state: m.state, pauseReason: m.pauseReason || null, pauseStageId: m.pauseStageId || null, pauseResult: m.pauseResult || null,
      createdAt: m.createdAt || null, startedAt: m.startedAt || null, closedAt: m.closedAt || null,
      finishedByUser: !!m.finishedByUser, stoppedByUser: !!m.stoppedByUser, pausedAt: m.pausedAt || null,
      recoveryIssues: Array.isArray(m.recoveryIssues) ? m.recoveryIssues.slice() : [],
      enable_public_pool: !!m.enable_public_pool, enable_public_pool_reminder: !!m.enable_public_pool_reminder,
      publicReminderIntervalMs: Number(m.publicReminderIntervalMs) || PUBLIC_REMINDER_INTERVAL_MS,
      stages: (m.stages || []).map(viewStage), edges: (m.edges || []).map((e) => ({ from: e.from, to: e.to })),
      unread: Object.fromEntries(Object.entries(m.inbox || {}).map(([k, v]) => [k, v.length])),
      userInboxCount: (m.userInbox || []).length, publicPoolCount: (m.publicPool || []).length,
      settlementError: m.settlementError || null, minutesFile: m.minutesFile ? 'minutes.md' : null,
    }
    if (m.state === 'PAUSED' && m.pauseReason === 'lock_conflict') {
      view.lockConflicts = lockConflictsOf(m)
      const pos = S.waitQueue.indexOf(m.id)
      view.queuePosition = pos >= 0 ? pos + 1 : null
    } else {
      view.lockConflicts = []
      view.queuePosition = null
    }
    return view
  }
  // Full recovery checkpoint for state.json (not written per event; see saveState call sites = operation boundaries).
  // Contains the runtime state needed to restore the meeting without replaying transcript events.
  function meetingSnapshot(m) {
    return {
      schemaVersion: CHECKPOINT_SCHEMA_VERSION, kind: 'whalemeeting-checkpoint', savedAt: Date.now(),
      id: m.id, title: m.title, goal: m.goal, generalNotes: m.generalNotes || '', state: m.state,
      pauseReason: m.pauseReason || null, pauseStageId: m.pauseStageId || null, pauseResult: m.pauseResult || null,
      createdAt: m.createdAt || null, startedAt: m.startedAt || null, closedAt: m.closedAt || null,
      finishedByUser: !!m.finishedByUser, stoppedByUser: !!m.stoppedByUser, pausedAt: m.pausedAt || null,
      enable_public_pool: !!m.enable_public_pool, enable_public_pool_reminder: !!m.enable_public_pool_reminder,
      publicReminderIntervalMs: Number(m.publicReminderIntervalMs) || PUBLIC_REMINDER_INTERVAL_MS,
      generation: m.generation || 0, settlementError: m.settlementError || null, minutesFile: m.minutesFile ? 'minutes.md' : null,
      lockConflicts: m.lockConflicts || [], titles: m.titles || {}, queuedAt: m.queuedAt || null,
      last_seen_public_message_id: m.last_seen_public_message_id || {}, publicReminderPos: m.publicReminderPos || {},
      interjectState: m.interjectState || {}, proxySeen: m.proxySeen || {}, publicSeenByStage: m.publicSeenByStage || {},
      summarySent: m.summarySent || {},
      recoveryIssues: Array.isArray(m.recoveryIssues) ? m.recoveryIssues.slice() : [],
      networkHealth: m.networkHealth || {},
      stages: (m.stages || []).map((st) => ({
        ...st,
        specialRequirements: Array.isArray(st.specialRequirements) ? st.specialRequirements.slice() : [],
        members: (st.members || []).map((mem) => ({ ...mem })),
        reminder: st.reminder ? { ...st.reminder } : st.reminder,
      })),
      edges: (m.edges || []).map((e) => ({ from: e.from, to: e.to })),
      messages: m.messages || {}, inbox: m.inbox || {}, userInbox: m.userInbox || [], publicPool: m.publicPool || [],
    }
  }
  function releaseLocks(m) {
    S.waitQueue = S.waitQueue.filter((id) => id !== m.id)
    for (const sid of allMemberIds(m)) {
      if (S.locks.get(sid) === m.id) S.locks.delete(sid)
      S.armed.delete(sid)
      S.turnText.delete(sid)
    }
    m.lockConflicts = []
  }
  function specTextOf(stage) {
    const ids = normalizeSpecialRequirements(stage.specialRequirements)
    return ids.length ? ids.map((id) => (SPECIAL_REQUIREMENTS.find((o) => o.id === id) || {}).sentence).filter(Boolean).join('；') : '（无）'
  }
  function buildClosingMinutes(m) {
    const finished = m.stages.filter((s) => ['COMPLETED', 'SKIPPED', 'STOPPED'].includes(s.state))
      .sort((a, b) => ((a.endedAt || a.skippedAt || 0) - (b.endedAt || b.skippedAt || 0)))
    const notDone = m.stages.filter((s) => !['COMPLETED', 'SKIPPED', 'STOPPED'].includes(s.state))
    const lines = []
    lines.push(`# ${m.title}`, '')
    lines.push('## 大会概况')
    lines.push(`- 大会 ID：${m.id}`)
    lines.push(`- 整体目标：${m.goal}`)
    lines.push(`- 开始时间：${fmtTime(m.startedAt || m.createdAt)}`)
    lines.push(`- 结束时间：${fmtTime(m.closedAt)}`)
    lines.push(`- 大会通用说明：${m.generalNotes || '（无）'}`)
    lines.push('- 默认规范（所有大会自带）：')
    for (let i = 0; i < DEFAULT_NORMS.length; i++) lines.push(`  ${i + 1}. ${DEFAULT_NORMS[i]}`)
    lines.push('')
    lines.push('## 阶段纪要')
    if (finished.length === 0) lines.push('（无）')
    let n = 0
    for (const st of finished) {
      n += 1
      const status = st.skipped ? `skipped（跳过${st.skippedFromResult ? '；原结果：' + st.skippedFromResult : ''}）` : (st.result || st.state)
      const endT = st.endedAt || st.skippedAt
      lines.push('')
    lines.push(`### ${n}. ${st.name || st.key || ('阶段 ' + n)}`)
      lines.push(`- 阶段 ID：${st.id}`)
      lines.push(`- 完成状态：${status}`)
      lines.push(`- 开始时间：${fmtTime(st.startedAt)}`)
      lines.push(`- 结束时间：${fmtTime(endT)}`)
      lines.push(`- 阶段目标：${st.goal || '（无）'}`)
      lines.push(`- 阶段通用说明：${st.generalNotes || '（无）'}`)
      lines.push(`- 特殊要求：${specTextOf(st)}`)
      lines.push(`- 主持人：${st.hostSessionId ? `${displayNameOf(m, st.hostSessionId)}（${st.hostSessionId}）` : '无'}`)
      lines.push(`- 阶段成员：${st.members.map((x) => `${displayNameOf(m, x.sessionId)}（${x.sessionId}）`).join('、')}`)
      if (st.partialReason) lines.push(`- 为什么部分完成：${st.partialReason}`)
      lines.push('')
      lines.push('#### 阶段纪要原文')
      lines.push('')
      lines.push(st.summary || (st.skipped ? '（阶段被跳过，无阶段纪要）' : '（无）'))
      lines.push('')
    }
    lines.push('')
    lines.push('## 未展开 / 未完成阶段')
    if (notDone.length === 0) lines.push('（无）')
    for (const st of notDone) lines.push(`- ${st.name || st.key || '阶段'}（${st.id}）：${st.state}`)
    lines.push('')
    lines.push('## 收尾说明')
    lines.push('- 本纪要由插件在阶段全部结束/用户收尾后自动转录编排生成（不生成结论、分歧或待办）。')
    if (m.finishedByUser) lines.push('- 本次大会由用户提前收尾；未开始的阶段标为 skipped。')
    if (m.stoppedByUser) lines.push('- 本次大会由用户终止。')
    lines.push('')
    return lines.join('\n')
  }
  function meetingCard(m) {
    return {
      id: m.id, title: m.title, goal: m.goal, state: m.state,
      createdAt: m.createdAt, startedAt: m.startedAt || null, closedAt: m.closedAt || null,
      members: allMemberIds(m).map((sid) => ({ sessionId: sid, title: (m.titles && m.titles[sid]) || '' })),
      stages: m.stages.map((st) => ({
        id: st.id, key: st.key || null, name: st.name || '', goal: st.goal, state: st.state,
        result: st.result || null, skipped: !!st.skipped, skippedFromResult: st.skippedFromResult || null,
        startedAt: st.startedAt || null, endedAt: st.endedAt || null, skippedAt: st.skippedAt || null,
        summary: st.summary || '', partialReason: st.partialReason || '',
      })),
      edges: m.edges,
      minutesFile: 'minutes.md',
    }
  }
  function stopReminder(m) {
    const t = S.timers.get(m.id)
    if (t) { try { clearInterval(t) } catch { /* ignore */ } S.timers.delete(m.id) }
  }
  function hasQueuedSoftSteer(sid, key) {
    const q = S.softSteerQueue.get(sid)
    return !!(q && q.some((x) => x.key === key))
  }
  function enqueueSoftSteer(sid, key, text, payload = {}) {
    if (!sid || !text || hasQueuedSoftSteer(sid, key)) return false
    const q = S.softSteerQueue.get(sid) || []
    q.push({ key, text, payload })
    S.softSteerQueue.set(sid, q.slice(0, 20))
    return true
  }
  async function drainSoftSteer(sid, agentArg) {
    if (!sid) return false
    const q = S.softSteerQueue.get(sid)
    if (!q || q.length === 0) return false
    let a = agentArg
    if (!a) {
      try { a = await ensureAgent(sid) } catch { return false }
    }
    if (!a) return false
    while (q.length) {
      const item = q.shift()
      if (!q.length) S.softSteerQueue.delete(sid)
      try { if (item.payload?.stillValid && !item.payload.stillValid()) continue } catch { continue }
      let text = item.text
      let payload = item.payload
      if (payload && typeof payload.refresh === 'function') {
        let fresh = null
        try { fresh = payload.refresh() } catch { fresh = null }
        if (!fresh) continue // stale reminder (already read / no longer relevant): drop without steering
        text = fresh.text
        payload = { ...payload, ...fresh }
      }
      try {
        a.steer(msgText(text))
        try { payload?.onSuccess?.() } catch { /* ignore */ }
        return true
      } catch (err) {
        q.unshift(item); S.softSteerQueue.set(sid, q)
        try {
          const mm = item.payload?.meetingId ? S.meetings.get(item.payload.meetingId) : null
          if (mm) log(mm, { type: 'soft-steer-error', to: sid, key: item.key, error: String(err?.message || err) })
        } catch { /* ignore */ }
        return false
      }
    }
    return false
  }
  function stageNoticeText(m, st, { started = [], closing = false } = {}) {
    const name = st.name || st.goal || st.id
    const resultLine = st.state === 'SKIPPED'
      ? `已跳过（${st.result || 'skipped'}${st.skippedFromResult ? '；原结果：' + st.skippedFromResult : ''}）`
      : `${st.state === 'COMPLETED' ? '已完成' : (st.state === 'STOPPED' ? '已停止' : st.state)}（${st.result || st.state}）`
      + (st.partialReason ? '；原因：' + st.partialReason : '')
    let tail
    if (m.state === 'CLOSED') {
      tail = '本阶段收尾后大会已全部结束并生成结算纪要，可在「往期大会」查看。你不需要继续等待本阶段或大会消息，请结束本轮。'
    } else if (m.state === 'PAUSED') {
      tail = m.pauseReason === 'stage_result'
        ? '阶段结果异常，大会已暂停等待用户处理（重载/跳过/收尾）。请结束本轮，等待后续通知。'
        : '大会已暂停，等待用户处理；请结束本轮。'
    } else if (closing) {
      tail = '本阶段收尾后大会已全部结束并生成结算纪要，可在「往期大会」查看。你不需要继续等待本阶段或大会消息，请结束本轮。'
    } else if (started && started.length) {
      const startedTxt = started.map((id) => { const s = stageById(m, id); return s ? `「${s.name || s.goal || id}」（${id}）` : id }).join('、')
      tail = `下游阶段即将开启：${startedTxt}。若你属于下游阶段，稍后会收到新的 Agenda；否则请结束本轮，无需继续等待本阶段消息。`
    } else {
      tail = '大会仍在进行中；若你属于进行中的阶段，请按该阶段 Agenda 继续协作；否则请结束本轮。'
    }
    return [
      `【鲸鱼娘大会·阶段收尾】阶段「${name}」（${st.id}）已收尾。`,
      `结果：${resultLine}`,
      '阶段纪要原文：',
      st.summary || '（无阶段纪要）',
      '后续：' + tail,
    ].join('\n')
  }
  function planStageAdvance(m) {
    const started = []
    for (const st of m.stages) {
      if (st.state !== 'NOT_STARTED') continue
      if (predecessors(m, st.id).every((p) => doneForGating(p))) started.push(st.id)
    }
    const closing = started.length === 0 && !m.stages.some((s) => s.state === 'ACTIVE' || s.state === 'NOT_STARTED' || s.state === 'STOPPED')
    return { started, closing }
  }
  async function notifyStageConclusion(m, st, { started = [], closing = false } = {}) {
    // Deliver stage-closing minutes via native steer BEFORE any downstream Agenda is sent,
    // so an overlapping member always sees the closing notice first (never "new stage starts" then "old stage ended").
    try {
      const text = stageNoticeText(m, st, { started, closing })
      for (const mem of st.members || []) {
        const sid = mem.sessionId
        try {
          const a = await ensureAgent(sid)
          a.steer(msgText(text))
          log(m, { type: 'stage-notice', stageId: st.id, to: sid, result: st.result || st.state, delivery: 'steer-before-next-stage' })
        } catch (err) {
          try { log(m, { type: 'stage-notice-error', stageId: st.id, to: sid, error: String(err?.message || err) }) } catch { /* ignore */ }
        }
      }
    } catch { /* notification failures must never break stage closing */ }
  }
  function clipDigestText(value, max = 800) {
    const s = String(value ?? '').replace(/\r\n/g, '\n').trim()
    const chars = [...s]
    return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : s
  }
  function isProxyActiveMember(m, sid) {
    try { return !!(m && Array.isArray(m.stages) && m.stages.some((st) => st.state === 'ACTIVE' && memberOfStage(st, sid)?.proxy)) } catch { return false }
  }
  // Mark a public message as already handled for a direct recipient (or its sender): it was delivered directly,
  // so it must not reappear as "new" in unread or trigger a public-pool reminder.
  function markPublicHandled(m, stageId, sid, message) {
    if (!m || !message || !sid || sid === 'user') return
    if (!m.last_seen_public_message_id) m.last_seen_public_message_id = {}
    if (!m.publicReminderPos) m.publicReminderPos = {}
    const key = `${sid}|${stageId}`
    const all = m.publicPool.filter((x) => x.stageId === stageId)
    const msgIdx = all.findIndex((x) => x.id === message.id)
    if (msgIdx >= 0) {
      const seenId = m.last_seen_public_message_id[key] || ''
      const seenIdx = seenId ? all.findIndex((x) => x.id === seenId) : -1
      if (msgIdx > seenIdx) m.last_seen_public_message_id[key] = message.id
    }
    const globalIdx = m.publicPool.findIndex((x) => x.id === message.id)
    if (globalIdx >= 0) m.publicReminderPos[key] = Math.max(Number(m.publicReminderPos[key]) || 0, globalIdx + 1)
  }
  // Build a public-pool plan for one session from the SAME unread cursor used by conference_public.
  // Standard members get a body-less count nudge; proxy (special-mode, no toolless read) members get a digest with message bodies.
  function buildPublicReminderPlan(m, sid) {
    if (!m || m.state !== 'ACTIVE' || !m.enable_public_pool || !Array.isArray(m.publicPool) || m.publicPool.length === 0) return null
    if (!m.publicReminderPos) m.publicReminderPos = {}
    if (!m.last_seen_public_message_id) m.last_seen_public_message_id = {}
    const coveredLength = m.publicPool.length
    const sidStages = m.stages.filter((st) => st.state === 'ACTIVE' && memberOfStage(st, sid))
    if (sidStages.length === 0) return null
    const pendingStages = []
    let total = 0
    for (const st of sidStages) {
      const key = `${sid}|${st.id}`
      const seenId = m.last_seen_public_message_id[key] || ''
      const seenGlobalIdx = seenId ? m.publicPool.findIndex((x) => x.id === seenId) : -1
      const pos = Number.isInteger(m.publicReminderPos[key]) ? m.publicReminderPos[key] : 0
      const start = Math.max(pos, seenGlobalIdx + 1)
      const fresh = m.publicPool.slice(start).filter((x) => x.stageId === st.id)
      if (fresh.length > 0) {
        pendingStages.push({ st, key, count: fresh.length, fresh })
        total += fresh.length
      } else {
        m.publicReminderPos[key] = coveredLength
      }
    }
    if (total === 0) return null
    const proxyMember = sidStages.some((st) => memberOfStage(st, sid)?.proxy)
    const first = pendingStages[0]
    let text
    if (proxyMember) {
      const chunks = []
      for (const x of pendingStages) {
        const stName = x.st.name || x.st.goal || x.st.id
        chunks.push(`【阶段「${stName}」公开池新增 ${x.count} 条】`)
        for (const msg of x.fresh.slice(-20)) {
          const fromName = msg.from?.displayName || msg.from?.sessionId || '未知'
          chunks.push(`— ${fromName}：${clipDigestText(msg.body)}`)
        }
        if (x.fresh.length > 20) chunks.push(`（更早的 ${x.fresh.length - 20} 条未列出）`)
      }
      text = `【鲸鱼娘大会·公开池摘要】你的模式（特殊模式）无法主动读取公开池，以下是新增公开消息：\n${chunks.join('\n')}\n——如需回复，请按阶段公告的 whalemeeting-proxy-v1 格式写进回复正文；本摘要已包含正文，无需调用会议工具。`
    } else {
      const stagesTxt = pendingStages.map((x) => `${x.st.goal || x.st.name || x.st.id}（${x.count} 条）`).join('、')
      text = `【鲸鱼娘大会】公开池有 ${total} 条新消息（阶段：${stagesTxt}）。是否查看由你决定；可调用 conference_public 查看（stageId=${first.st.id}${pendingStages.length > 1 ? '；其他阶段分别传对应 stageId' : ''}）。此提示不附带正文。`
    }
    return {
      text, total, pendingStages, first, coveredLength,
      onSuccess: () => {
        const mm = S.meetings.get(m.id)
        if (!mm || mm.state !== 'ACTIVE') return
        if (proxyMember) {
          // The digest itself contains the message bodies; treat those messages as read/seen for this proxy member.
          if (!mm.last_seen_public_message_id) mm.last_seen_public_message_id = {}
          for (const x of pendingStages) {
            const newest = x.fresh[x.fresh.length - 1]
            if (!newest) continue
            const allStage = mm.publicPool.filter((it) => it.stageId === x.st.id)
            const curSeen = mm.last_seen_public_message_id[x.key] || ''
            const curIdx = curSeen ? allStage.findIndex((it) => it.id === curSeen) : -1
            const newIdx = allStage.findIndex((it) => it.id === newest.id)
            if (newIdx > curIdx) mm.last_seen_public_message_id[x.key] = newest.id
          }
        }
        for (const x of pendingStages) mm.publicReminderPos[x.key] = Math.max(Number(mm.publicReminderPos[x.key]) || 0, coveredLength)
        log(mm, { type: proxyMember ? 'public-digest' : 'public-reminder', to: sid, count: total, stageId: first.st.id, stageIds: pendingStages.map((x) => x.st.id) })
        saveState(mm)
      },
    }
  }
  async function publicReminderTick(meetingId) {
    const m = S.meetings.get(meetingId)
    if (!m || m.state !== 'ACTIVE' || !m.enable_public_pool) return
    if (!Array.isArray(m.publicPool) || m.publicPool.length === 0) return
    const activeStages = m.stages.filter((s) => s.state === 'ACTIVE')
    const memberIds = new Set()
    for (const st of activeStages) for (const mem of st.members) memberIds.add(mem.sessionId)
    for (const sid of memberIds) {
      const proxyMember = isProxyActiveMember(m, sid)
      if (!m.enable_public_pool_reminder && !proxyMember) continue
      const softKey = `public:${meetingId}`
      if (hasQueuedSoftSteer(sid, softKey)) continue
      const plan = buildPublicReminderPlan(m, sid)
      if (!plan) continue
      const gate = () => {
        const mm = S.meetings.get(meetingId)
        if (!mm || mm.state !== 'ACTIVE' || !mm.enable_public_pool) return false
        return !!(mm.enable_public_pool_reminder || isProxyActiveMember(mm, sid))
      }
      const queued = enqueueSoftSteer(sid, softKey, plan.text, {
        meetingId,
        stillValid: gate,
        refresh: () => { const mm = S.meetings.get(meetingId); if (!mm || !gate()) return null; return buildPublicReminderPlan(mm, sid) },
        onSuccess: plan.onSuccess,
      })
      if (!queued) continue
      if (!(await syncSessionBusy(sid))) {
        try { await drainSoftSteer(sid) } catch { /* keep queued; turn-stopping or next tick retries */ }
      }
    }
    saveState(m)
  }
  function startReminder(m) {
    stopReminder(m)
    if (!m.enable_public_pool || !m.enable_public_pool_reminder) return
    const intervalMs = Math.max(50, Number(m.publicReminderIntervalMs) || PUBLIC_REMINDER_INTERVAL_MS)
    const timer = setInterval(() => { void publicReminderTick(m.id).catch(() => {}) }, intervalMs)
    if (timer && typeof timer.unref === 'function') timer.unref()
    S.timers.set(m.id, timer)
  }
  function fmtDur(ms) {
    const s = Math.max(0, Math.round(ms / 1000))
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  }
  async function timeReminderTick(mid) {
    const m = S.meetings.get(mid)
    if (!m || m.state !== 'ACTIVE') return
    const now = Date.now()
    let changed = false
    for (const st of m.stages) {
      if (st.state !== 'ACTIVE' || !st.hostSessionId || !st.startedAt) continue
      if (!st.reminder) st.reminder = { lastSentAt: 0, lastBand: 0, idleRemindedAt: 0 }
      const rs = st.reminder
      const limitMin = Number(st.timeLimitMin)
      const stageName = st.goal || st.name || st.id
      const steerHost = async (text, kind, extra) => {
        const a = await ensureAgent(st.hostSessionId)
        a.steer(msgText(text))
        log(m, { type: kind, stageId: st.id, to: st.hostSessionId, ...(extra || {}) })
      }
      if (Number.isFinite(limitMin) && limitMin > 0) {
        const limitMs = limitMin * 60000
        const elapsed = Math.max(0, now - st.startedAt)
        const ratio = elapsed / limitMs
        const band = Math.floor(ratio * 10) / 10
        if (band >= 0.1 && band > (rs.lastBand || 0) && (rs.lastSentAt === 0 || now - rs.lastSentAt >= TIME_MIN_GAP_MS)) {
          const pct = Math.max(0, Math.floor(ratio * 100))
          const text = ratio >= 1
            ? `【鲸鱼娘大会·时限提醒】阶段「${stageName}」时限已用完（时限进度 ${pct}%，已用 ${fmtDur(elapsed)} / ${fmtDur(limitMs)}，超时 ${fmtDur(elapsed - limitMs)}）。请检查目标差距，判断是否满足基本目标并可收尾；如未完成，请继续执行并考虑调整方法、分工或使用子代理加快进度。时限到达不会自动结束阶段。`
            : `【鲸鱼娘大会·时限提醒】阶段「${stageName}」的时限进度到了 ${pct}%（已用 ${fmtDur(elapsed)} / ${fmtDur(limitMs)}）。请留意本阶段剩余时间，检查当前进展、与目标的差距、是否需要催办/调整方法或分工、是否已达到完成条件。时限到达不会自动结束阶段。`
          try {
            await steerHost(text, 'time-reminder', { band, ratio })
            rs.lastBand = band
            rs.lastSentAt = Date.now()
            changed = true
          } catch (e) {
            log(m, { type: 'time-reminder-error', stageId: st.id, error: String(e?.message || e) })
            // leave lastBand / lastSentAt untouched: retry on the next tick
          }
        }
      }
      // Idle reminder is independent of the time limit: it only cares whether the host has been inactive.
      {
        let lastAct = st.hostLastActivityAt || st.startedAt
        // Accuracy: a host inside a long-running turn (or waiting for user approval/input) is NOT idle,
        // even if it has not called a meeting tool for HOST_IDLE_MS. Real host state wins over meeting-tool activity.
        if (st.hostSessionId && st.state === 'ACTIVE') {
          const hs = await getHostSessionState(st.hostSessionId)
          const hp = Array.isArray(hs?.pendingInput) ? hs.pendingInput : []
          const hostActive = hs ? (hs.running === true || hp.length > 0) : S.busy.has(st.hostSessionId)
          if (hostActive) {
            st.hostLastActivityAt = now
            lastAct = now
            if (rs.idleRemindedAt) rs.idleRemindedAt = 0
            changed = true
          }
        }
        if (now - lastAct >= HOST_IDLE_MS && (!rs.idleRemindedAt || rs.idleRemindedAt < lastAct)) {
          const mins = Math.max(1, Math.round(HOST_IDLE_MS / 60000))
          const text = `【鲸鱼娘大会·主持人提醒】阶段「${stageName}」的主持人已超过 ${mins} 分钟没有实际活动。请活跃起来：查看阶段当前状态、各成员的状态，以及近期几轮的公开池动态，了解情况后继续推进。`
          try {
            await steerHost(text, 'host-idle-reminder', { idleMs: now - lastAct })
            rs.idleRemindedAt = now
            changed = true
          } catch (e) {
            log(m, { type: 'time-reminder-error', stageId: st.id, error: String(e?.message || e) })
            // leave idleRemindedAt untouched: retry on the next tick
          }
        }
      }
    }
    if (changed) saveState(m)
  }
  function stopTimeTimer(m) {
    const t = S.timeTimers.get(m.id)
    if (t) { try { clearInterval(t) } catch { /* ignore */ } S.timeTimers.delete(m.id) }
  }
  function startTimeTimer(m) {
    stopTimeTimer(m)
    const timer = setInterval(() => { void timeReminderTick(m.id).catch(() => {}) }, TIME_TICK_MS)
    if (timer && typeof timer.unref === 'function') timer.unref()
    S.timeTimers.set(m.id, timer)
  }
  async function getHostSessionState(sid) {
    try {
      const sc = ctx.sessionController || (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined)
      if (!sc || typeof sc.state !== 'function') return null
      const st = await sc.state({ sessionId: sid }, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(1200) : undefined)
      return st && typeof st === 'object' ? st : null
    } catch { return null }
  }
  // Best-effort real state refresh: a session is considered busy if its host state says running or it is waiting
  // for approval/user input (it cannot process a normal next-turn delivery right now). Falls back to event-tracked S.busy.
  async function syncSessionBusy(sid) {
    const st = await getHostSessionState(sid)
    if (!st) return S.busy.has(sid)
    const pending = Array.isArray(st.pendingInput) ? st.pendingInput : []
    if (pending.length > 0 || st.running === true) S.busy.add(sid)
    else if (st.running === false) S.busy.delete(sid)
    return S.busy.has(sid)
  }
  // Stricter: for interjection the target must actually be running a turn (not merely waiting for user/approval).
  async function isActuallyRunningTurn(sid) {
    const st = await getHostSessionState(sid)
    if (st) {
      const pending = Array.isArray(st.pendingInput) ? st.pendingInput : []
      if (pending.length > 0) return false
      if (typeof st.running === 'boolean') return st.running
    }
    return S.busy.has(sid)
  }
  function proxyInboundText(m, stage, message) {
    const fromName = message.from?.displayName || message.from?.sessionId || '未知'
    const vis = message.visibility === 'public' ? '公开（同时写入公开池，所有阶段成员可见）' : '私密（仅直接收件人）'
    return [
      '【鲸鱼娘大会·会议消息】',
      `阶段：${stage.name || stage.goal || stage.id}（${stage.id}）`,
      `来自：${fromName}`,
      `可见性：${vis}`,
      '正文：',
      message.body,
      '',
      '（你是特殊模式成员，本条已直接送达，不需要调用 conference_wait；回复请按本阶段公告的格式，在回复正文里写一个 whalemeeting-proxy-v1 代码块，v/meetingId/stageId/senderId/nonce 保持公告值。）',
    ].join('\n')
  }
  async function deliverProxyInbound(m, stage, message, toSid) {
    try {
      const a = await ensureAgent(toSid)
      a.followup(msgText(proxyInboundText(m, stage, message)))
      if (!message.tracks) message.tracks = {}
      if (!message.tracks[toSid]) message.tracks[toSid] = {}
      if (!message.tracks[toSid].deliveredAt) message.tracks[toSid].deliveredAt = Date.now()
      log(m, { type: 'proxy-inbound', to: toSid, stageId: stage.id, messageId: message.id, visibility: message.visibility })
      return true
    } catch (e) {
      log(m, { type: 'proxy-inbound-error', to: toSid, stageId: stage.id, messageId: message.id, error: String(e?.message || e) })
      return false
    }
  }
  function noteHostActivity(sid) {
    try {
      const m = meetingOf(sid)
      if (!m || m.state !== 'ACTIVE') return
      for (const st of m.stages) {
        if (st.state === 'ACTIVE' && st.hostSessionId === sid) {
          st.hostLastActivityAt = Date.now()
          if (st.reminder) st.reminder.idleRemindedAt = 0
        }
      }
    } catch { /* ignore */ }
  }
  // Network outage detection: only when ALL members of ACTIVE stages ended their latest turn with a connectivity-class error,
  // and no member is still running/retrying. Any running/retrying/success/neutral outcome prevents auto-pause.
  function observeTurnEndHealth(sid, event) {
    const m = meetingOf(sid)
    if (!m || m.state !== 'ACTIVE' || !allMemberIds(m).includes(sid)) return
    if (!m.networkHealth) m.networkHealth = {}
    const reason = event?.data?.reason || {}
    const kind = String(reason.kind || 'unknown')
    if (kind === 'error') {
      const code = String(reason.error?.code || 'UNKNOWN')
      const st = NETWORK_FAILURE_CODES.has(code) ? 'failed' : 'error_other'
      m.networkHealth[sid] = { state: st, code, at: Date.now() }
      log(m, { type: 'network-outcome', sessionId: sid, state: st, code })
    } else {
      m.networkHealth[sid] = { state: (kind === 'completed' || kind === 'max-tokens') ? 'ok' : 'neutral', reason: kind, at: Date.now() }
    }
    maybePauseForNetworkOutage(m)
  }
  function maybePauseForNetworkOutage(m) {
    if (!m || m.state !== 'ACTIVE') return
    const activeSids = new Set()
    for (const st of m.stages) if (st.state === 'ACTIVE') for (const mem of st.members || []) activeSids.add(mem.sessionId)
    if (activeSids.size === 0) return
    for (const sid of activeSids) {
      if (S.busy.has(sid)) return
      const h = m.networkHealth && m.networkHealth[sid]
      if (!h || h.state !== 'failed') return
    }
    m.generation = (m.generation || 0) + 1
    m.pausedAt = Date.now()
    for (const st of m.stages) if (st.state === 'ACTIVE') for (const mem of st.members || []) if ((m.inbox[mem.sessionId] || []).length > 0) S.armed.add(mem.sessionId)
    m.state = 'PAUSED'; m.pauseReason = 'network_outage'; m.pauseStageId = null; m.pauseResult = null
    log(m, { type: 'auto-pause-network', reason: 'all-active-members-reply-failed', members: [...activeSids], failures: [...activeSids].map((sid) => ({ sessionId: sid, code: (m.networkHealth[sid] && m.networkHealth[sid].code) || null })) })
    saveState(m)
  }
  async function beginMeeting(m) {
    const gen = (m.generation = (m.generation || 0) + 1)
    m.state = 'ACTIVE'
    m.pauseReason = null
    m.pauseStageId = null
    m.pauseResult = null
    m.startedAt = m.startedAt || Date.now()
    log(m, { type: 'meeting-start', stageIds: m.stages.filter((s) => predecessors(m, s.id).length === 0).map((s) => s.id) })
    const results = []
    const prepared = []
    for (const st of m.stages) {
      if (m.state !== 'ACTIVE' || (m.generation || 0) !== gen) return results
      if (predecessors(m, st.id).length === 0) {
        const p = await prepareStage(m, st)
        if (p) prepared.push(p)
      }
    }
    if (m.state !== 'ACTIVE' || (m.generation || 0) !== gen) return results
    if (prepared.length) results.push(...await announcePreparedStages(m, prepared))
    if (m.state !== 'ACTIVE' || (m.generation || 0) !== gen) return results
    startReminder(m)
    startTimeTimer(m)
    saveState(m)
    return results
  }
  async function promoteWaiting() {
    while (S.waitQueue.length > 0) {
      const headId = S.waitQueue[0]
      const m = S.meetings.get(headId)
      if (!m || m.state === 'CLOSED' || m.state === 'CLOSING' || m.pauseReason !== 'lock_conflict') {
        S.waitQueue.shift()
        continue
      }
      const conflicts = lockConflictsOf(m)
      m.lockConflicts = conflicts
      if (conflicts.length > 0) { saveState(m); return }
      S.waitQueue.shift()
      m.queuedAt = null
      for (const sid of allMemberIds(m)) {
        if (!S.locks.has(sid)) S.locks.set(sid, m.id)
      }
      m.lockConflicts = []
      log(m, { type: 'lock-promoted', meetingId: m.id })
      await beginMeeting(m)
      // continue with the next waiting meeting in FIFO order while the head is acquirable
    }
  }
  async function finalizeMeeting(m) {
    m.generation = (m.generation || 0) + 1
    stopReminder(m)
    stopTimeTimer(m)
    m.state = 'CLOSING'
    log(m, { type: 'closing' })
    ensureDir(meetingDir(m.id))
    m.closedAt = Date.now()
    const file = join(meetingDir(m.id), 'minutes.md')
    try {
      m.state = 'CLOSED'
      const minutes = buildClosingMinutes(m)
      writeFileAtomic(file, minutes)
      m.minutesFile = file
      writeFileAtomic(join(meetingDir(m.id), 'meta.json'), JSON.stringify(meetingCard(m), null, 2))
      m.settlementError = null
      log(m, { type: 'closed', minutes: file })
    } catch (e) {
      m.settlementError = String(e?.message || e)
      try { log(m, { type: 'settlement-error', error: m.settlementError }) } catch { /* ignore */ }
    } finally {
      m.state = 'CLOSED'
      releaseLocks(m)
      saveState(m)
      try { rmSync(join(meetingDir(m.id), 'state.json'), { force: true }) } catch { /* ignore */ }
      try { rmSync(join(meetingDir(m.id), 'state.prev.json'), { force: true }) } catch { /* ignore */ }
      try { await promoteWaiting() } catch { /* ignore promotion failure */ }
    }
    if (!m.settlementError) scheduleTranscriptCleanup(m.id)
    return m.settlementError ? null : file
  }

  // ---------- startup recovery (dev28a): full checkpoint cache + dual-slot fallback ----------
  function readTranscriptForRecovery(dir) {
    const p = join(dir, 'transcript.jsonl')
    if (!existsSync(p)) return []
    const out = []
    try {
      const text = readFileSync(p, 'utf8')
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue
        try { const ev = JSON.parse(line); if (ev && typeof ev === 'object') out.push(ev) } catch { /* ignore torn/invalid line */ }
      }
    } catch { /* ignore */ }
    return out
  }
  function normalizeRecoveredMeeting(m, expectedId) {
    const issues = []
    if (!m || typeof m !== 'object') return ['invalid-snapshot']
    if (m.id !== expectedId) issues.push('id-mismatch')
    if (!['DRAFT', 'ACTIVE', 'PAUSED'].includes(m.state)) issues.push('unexpected-state:' + String(m.state))
    for (const k of ['messages', 'inbox', 'titles', 'interjectState', 'publicReminderPos', 'last_seen_public_message_id', 'proxySeen', 'publicSeenByStage', 'networkHealth', 'summarySent']) {
      if (!m[k] || typeof m[k] !== 'object' || Array.isArray(m[k])) {
        if (k === 'messages' || k === 'inbox') issues.push('missing-' + k)
        m[k] = {}
      }
    }
    for (const k of ['stages', 'edges', 'userInbox', 'publicPool']) {
      if (!Array.isArray(m[k])) { m[k] = []; issues.push('missing-' + k) }
    }
    if (!Array.isArray(m.transcript)) m.transcript = []
    if (!Array.isArray(m.recoveryIssues)) m.recoveryIssues = []
    for (const st of m.stages) {
      if (!st || typeof st !== 'object') { issues.push('bad-stage'); continue }
      if (!Array.isArray(st.members)) st.members = []
      if (!st.reminder || typeof st.reminder !== 'object') st.reminder = { lastSentAt: 0, lastBand: 0, idleRemindedAt: 0 }
      if (!Array.isArray(st.specialRequirements)) st.specialRequirements = []
    }
    if (!Array.isArray(m.edges)) m.edges = []
    if (m.state === 'PAUSED' && m.pauseReason === 'user' && !Number.isFinite(m.pausedAt)) issues.push('missing-pausedAt')
    if (m.state === 'ACTIVE' && !m.stages.some((s) => s && s.state === 'ACTIVE')) issues.push('no-active-stage')
    // Validate message references before re-linking them to the canonical message objects.
    for (const [sid, list] of Object.entries(m.inbox)) {
      if (!Array.isArray(list)) { issues.push('bad-inbox:' + sid); m.inbox[sid] = []; continue }
      for (const msg of list) if (!msg || !msg.id || !m.messages[msg.id]) issues.push('inbox-unknown-message:' + String(msg && msg.id))
    }
    for (const it of m.userInbox) if (!it || !it.id || !m.messages[it.id]) issues.push('userInbox-unknown-message:' + String(it && it.id))
    for (const it of m.publicPool) if (!it || !it.id || !m.messages[it.id]) issues.push('publicPool-unknown-message:' + String(it && it.id))
    // JSON serialization separates shared references; re-link inbox/userInbox/publicPool entries to the same message objects.
    const canon = (x) => (x && x.id && m.messages[x.id]) ? m.messages[x.id] : x
    for (const sid of Object.keys(m.inbox)) m.inbox[sid] = (m.inbox[sid] || []).map(canon)
    m.userInbox = (m.userInbox || []).map(canon)
    m.publicPool = (m.publicPool || []).map(canon)
    return Array.from(new Set(issues))
  }
  async function recoverFromDisk() {
    if (S.recoveryDone) return
    const report = { at: new Date().toISOString(), restored: [], legacySkipped: [], errors: [], issues: [] }
    S.recoveryReport = report
    try {
      const root = join(DATA_ROOT, 'meetings')
      if (!existsSync(root)) { S.recoveryDone = true; return }
      const dirNames = []
      try { for (const d of readdirSync(root, { withFileTypes: true })) if (d.isDirectory()) dirNames.push(d.name) } catch { /* ignore */ }
      // Host actual state: session existence + running.
      let sessions = null; let sessionErr = null
      try {
        const sc = ctx.sessionController || (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined)
        if (!sc || typeof sc.list !== 'function') throw new Error('sessionController.list unavailable')
        const res = await sc.list({}, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined)
        const arr = res && Array.isArray(res.items) ? res.items : (Array.isArray(res) ? res : [])
        sessions = new Map()
        for (const it of arr) if (it && it.sessionId) sessions.set(it.sessionId, it)
      } catch (e) { sessionErr = String(e?.message || e) }
      const loaded = []
      for (const dirId of dirNames) {
        const dir = join(root, dirId)
        let meta = null
        try { const mp = join(dir, 'meta.json'); if (existsSync(mp)) meta = JSON.parse(readFileSync(mp, 'utf8')) } catch { /* invalid meta treated as no meta */ }
        if (meta && meta.state === 'CLOSED') continue // history only
        const curP = join(dir, 'state.json'); const prevP = join(dir, 'state.prev.json')
        if (!existsSync(curP) && !existsSync(prevP)) continue
        let snap = null; let from = null; let sawLegacy = false; let lastErr = null
        for (const [p, tag] of [[curP, 'state.json'], [prevP, 'state.prev.json']]) {
          if (!existsSync(p)) continue
          try {
            const obj = JSON.parse(readFileSync(p, 'utf8'))
            if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('not an object')
            if (obj.schemaVersion !== CHECKPOINT_SCHEMA_VERSION) { sawLegacy = true; lastErr = 'schemaVersion=' + obj.schemaVersion; continue }
            snap = obj; from = tag; break
          } catch (e) { lastErr = String(e?.message || e) }
        }
        if (!snap) {
          if (sawLegacy) report.legacySkipped.push(dirId)
          else report.errors.push({ id: dirId, error: 'no valid checkpoint: ' + (lastErr || 'unknown') })
          continue
        }
        let m
        try { m = snap } catch { continue }
        if (S.meetings.has(m.id)) continue // created/loaded concurrently after plugin start; never overwrite live state
        const savedAt = Number(snap.savedAt) || null
        m.transcript = readTranscriptForRecovery(dir)
        let issues = normalizeRecoveredMeeting(m, dirId)
        if (sessionErr) issues.push('session-list-failed:' + sessionErr)
        else if (sessions) for (const sid of allMemberIds(m)) if (!sessions.has(sid)) issues.push('missing-session:' + sid)
        loaded.push({ m, from, issues, savedAt })
      }
      // A lock_conflict waiting meeting legitimately lists sessions held by other meetings; only non-waiting
      // meetings are lock owners. Duplicate membership among owners is abnormal -> recovery_check (no winner picked).
      const isWaitingRec = (m) => m.state === 'PAUSED' && m.pauseReason === 'lock_conflict'
      const holders = new Map()
      for (const x of loaded) if (!isWaitingRec(x.m)) for (const sid of allMemberIds(x.m)) {
        if (!holders.has(sid)) holders.set(sid, [])
        holders.get(sid).push(x.m.id)
      }
      for (const x of loaded) {
        if (isWaitingRec(x.m)) continue
        for (const sid of allMemberIds(x.m)) if ((holders.get(sid) || []).length > 1) x.issues.push('duplicate-session:' + sid)
      }
      for (const x of loaded) {
        const m = x.m
        x.issues = Array.from(new Set(x.issues || []))
        x.wasWaiting = isWaitingRec(m)
        if (x.issues.length) {
          m._recoveryOriginal = { state: m.state, pauseReason: m.pauseReason ?? null, pauseStageId: m.pauseStageId ?? null, pauseResult: m.pauseResult ?? null, pausedAt: m.pausedAt ?? null }
          m._recoverySavedAt = x.savedAt || null
          m.state = 'PAUSED'; m.pauseReason = 'recovery_check'; m.pauseStageId = null; m.pauseResult = null; m.pausedAt = null
          m.recoveryIssues = x.issues
          report.issues.push({ id: m.id, issues: x.issues, from: x.from })
        } else {
          m.recoveryIssues = []
        }
        S.meetings.set(m.id, m)
      }
      // Rebuild locks: owners first (skip contested duplicates), then waiting meetings keep only their partial locks.
      for (const x of loaded) {
        if (x.wasWaiting) continue
        for (const sid of allMemberIds(x.m)) {
          if ((holders.get(sid) || []).length > 1) continue
          if (!S.locks.has(sid)) S.locks.set(sid, x.m.id)
        }
      }
      for (const x of loaded) {
        if (!x.wasWaiting) continue
        for (const sid of allMemberIds(x.m)) if (!S.locks.has(sid)) S.locks.set(sid, x.m.id)
      }
      // Rebuild FIFO wait queue from persisted queuedAt (only recovery_check-free lock_conflict meetings).
      S.waitQueue = loaded
        .filter((x) => !x.issues.length && x.m.state === 'PAUSED' && x.m.pauseReason === 'lock_conflict')
        .sort((a, b) => (Number(a.m.queuedAt) || Number(a.m.createdAt) || 0) - (Number(b.m.queuedAt) || Number(b.m.createdAt) || 0))
        .map((x) => x.m.id)
      for (const x of loaded) if (x.m.state === 'PAUSED' && x.m.pauseReason === 'lock_conflict') x.m.lockConflicts = lockConflictsOf(x.m)
      // Seed S.busy from host running flag for member sessions (best effort; turn/end events keep it fresh).
      if (sessions) for (const x of loaded) for (const sid of allMemberIds(x.m)) {
        const it = sessions.get(sid)
        if (it && it.running === true) S.busy.add(sid)
      }
      // Arm unread inboxes (ACTIVE + user-paused/network-paused if later added) so resume/recovery re-rings once.
      for (const x of loaded) {
        if (x.issues.length) continue
        const m = x.m
        if (m.state === 'ACTIVE' || (m.state === 'PAUSED' && ['user', 'network_outage'].includes(m.pauseReason))) {
          for (const sid of allMemberIds(m)) if ((m.inbox[sid] || []).length > 0) S.armed.add(sid)
        }
      }
      const now = Date.now()
      for (const x of loaded) {
        const m = x.m
        if (x.issues.length) {
          log(m, { type: 'recovery-check', issues: m.recoveryIssues, from: x.from })
          const issueRec = report.issues.find((z) => z.id === m.id)
          if (issueRec) issueRec.logged = true
          continue
        }
        if (m.state === 'ACTIVE') {
          const savedAt = Number.isFinite(x.savedAt) ? x.savedAt : now
          const downMs = Math.max(0, now - savedAt)
          for (const st of m.stages) {
            if (st.state !== 'ACTIVE') continue
            if (st.startedAt) st.startedAt += downMs
            if (st.hostLastActivityAt) st.hostLastActivityAt += downMs
            if (st.reminder && st.reminder.lastSentAt) st.reminder.lastSentAt += downMs
          }
          m.generation = (m.generation || 0) + 1
          log(m, { type: 'recovery-restored', from: x.from, recoveredState: 'ACTIVE', downMs })
          // ACTIVE stages whose announcement never completed get a fresh attempt/Agenda once; announced ones are not re-sent.
          for (const st of m.stages) {
            if (st.state === 'ACTIVE' && !(st.announcedNonce && st.announcedNonce === st.nonce)) {
              try { await startStage(m, st) } catch (e) { report.errors.push({ id: m.id, error: 'reannounce: ' + String(e?.message || e) }) }
            }
          }
          if (m.state === 'ACTIVE') { startReminder(m); startTimeTimer(m) }
          saveState(m)
        } else {
          log(m, { type: 'recovery-restored', from: x.from, recoveredState: m.state, pauseReason: m.pauseReason || null, downMs: 0 })
          saveState(m)
        }
        report.restored.push({ id: m.id, state: m.state, pauseReason: m.pauseReason || null, from: x.from })
      }
      try { await promoteWaiting() } catch (e) { report.errors.push({ error: 'promoteWaiting: ' + String(e?.message || e) }) }
      try { await replayArmedDoorbells() } catch (e) { report.errors.push({ error: 'replayArmedDoorbells: ' + String(e?.message || e) }) }
    } catch (e) {
      report.errors.push({ error: String(e && e.stack ? e.stack : e) })
    } finally {
      try { pruneExpiredTranscripts('startup') } catch { /* ignore */ }
      try { pruneExpiredMeetingTrash('startup') } catch { /* ignore */ }
      report.doneAt = new Date().toISOString()
      S.recoveryDone = true
    }
  }

  // ---------- host adapters ----------
  function msgText(text) { return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'whalemeeting' } } }
  function plainText(text) { return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } }
  async function ensureAgent(sid) {
    const a = typeof agents.get === 'function' ? agents.get(sid) : undefined
    if (a) return a
    const sc = ctx.sessionController || (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined)
    // DSH's public sessionController exposes resolveAgent(sessionId) -> { agent } | { error };
    // it resumes through the controller with agentOptions + preset composition.setup, so tools survive.
    if (sc && typeof sc.resolveAgent === 'function') {
      const r = await sc.resolveAgent(sid)
      if (r && r.agent) return r.agent
      if (r && r.error) {
        const err = r.error
        throw err instanceof Error ? err : new Error(String(err?.message || err))
      }
      if (r && r.ctx) return r
      throw new Error('sessionController.resolveAgent returned no agent')
    }
    // Legacy / test double fallback: resume() on some older surfaces returned the agent directly.
    if (sc && typeof sc.resume === 'function') {
      const r = await sc.resume(sid)
      return r && r.agent ? r.agent : r
    }
    // Last resort only. Bare agents.resume skips preset setup (cold sessions lose standard tools).
    const h = await agents.resume({ resumeSessionId: sid })
    S.handles.set(sid, h)
    return h.agent
  }
  async function titleOfAgent(agent) {
    try {
      const svc = (typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined) || ctx.sessionTitle
      if (svc && typeof svc.get === 'function' && agent?.session) {
        const snap = svc.get(agent.session)
        if (snap && typeof snap.title === 'string' && snap.title) return snap.title
      }
    } catch { /* ignore */ }
    return ''
  }
  async function probePreset(agent) {
    const info = {}
    try {
      const reg = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined
      info.hasReg = !!reg
      info.hasComposed = typeof reg?.composedPreset
      info.hasAgentCtx = !!agent?.ctx
      info.header = agent?.session?.header?.agentPreset ?? null
      try {
        if (reg && typeof reg.presetForSession === 'function' && agent?.session) info.sessionPreset = reg.presetForSession(agent.session) ?? null
      } catch (e) { info.sessionPresetErr = String(e?.message || e).slice(0, 160) }
      try {
        if (reg && typeof reg.composedPreset === 'function' && agent?.ctx) info.composed = reg.composedPreset(agent.ctx) ?? null
      } catch (e) { info.composedErr = String(e?.message || e).slice(0, 160) }
      try {
        const reg2 = agent?.ctx?.get?.('agentPresets')
        info.r2 = !!reg2
        if (reg2 && typeof reg2.composedPreset === 'function' && agent?.ctx) info.composed2 = reg2.composedPreset(agent.ctx) ?? null
      } catch (e) { info.r2Err = String(e?.message || e).slice(0, 160) }
      try {
        if (reg && typeof reg.remoteComposedPreset === 'function') info.remote = await reg.remoteComposedPreset(agent)
      } catch (e) { info.remoteErr = String(e?.message || e).slice(0, 160) }
    } catch (e) { info.err = String(e?.message || e).slice(0, 160) }
    return info
  }

  // ---------- messaging ----------
function toModelMessage(msg) {
  return {
    stageId: msg.stageId,
    from: { sessionId: msg.from.sessionId, displayName: msg.from.displayName, role: msg.from.role },
    recipients: msg.recipients.map((r) => ({ sessionId: r.sessionId, displayName: r.displayName })),
    visibility: msg.visibility,
    ...(msg.threadId ? { threadId: msg.threadId } : {}),
    body: msg.body,
  }
}
async function dispatchSend(m, { fromId, stageIdRaw, rawTo, bodyRaw, visibilityRaw, via, threadIdRaw }) {
    if (!m) throw new Error('当前没有进行中的大会（或阶段未开始）。')
    if (!(m.state === 'ACTIVE' || (m.state === 'PAUSED' && m.pauseReason === 'user'))) throw new Error(`当前大会状态为 ${m.state}，不能发送会议消息。`)
    const stageId = String(stageIdRaw ?? '').trim()
    if (!stageId) throw new Error('stageId 不能为空：请填当前阶段 ID（见阶段公告的 Stage Agenda）。')
    const stage = stageById(m, stageId)
    if (!stage || stage.state !== 'ACTIVE') throw new Error(`阶段 ${stageId} 不是当前进行中的阶段。`)
    if (!fromId || !memberOfStage(stage, fromId)) throw new Error(`你不是阶段 ${stageId} 的成员，不能在该阶段发会议消息。`)
    let rawList
    if (typeof rawTo === 'string') rawList = [rawTo]
    else if (Array.isArray(rawTo)) rawList = rawTo
    else throw new Error("to 只能填单个 sessionId、sessionId 数组，或字符串 'all' / 'user'。")
    if (rawList.some((x) => typeof x !== 'string')) throw new Error('to 数组里的每一项都必须是 sessionId 字符串。')
    const pick = rawList.map((x) => x.trim()).filter(Boolean)
    if (pick.length === 0) throw new Error('to 不能为空。')
    const special = pick.filter((x) => x === 'all' || x === 'user')
    if (special.length > 0) {
      if (pick.length > 1) throw new Error("to 填 'all' 或 'user' 时不能同时再填其他值（也不能把 all 和 user 写在一起）。")
    } else {
      const invalid = pick.filter((sid) => !memberOfStage(stage, sid))
      if (invalid.length > 0) throw new Error(`阶段 ${stageId} 中没有成员 ${invalid.join('、')}`)
    }
    const uniq = [...new Set(pick)]
    // Default discussion channel: when the public pool is enabled, "to: all" without explicit visibility is public.
    const defaultVisibility = (visibilityRaw === undefined && uniq[0] === 'all' && m.enable_public_pool) ? 'public' : 'private'
    const visibility = visibilityRaw === undefined ? defaultVisibility : visibilityRaw
    if (visibility !== 'private' && visibility !== 'public') throw new Error("visibility 只能填 'private' 或 'public'。")
    if (visibility === 'public' && !m.enable_public_pool) throw new Error('本会未启用公开池（enable_public_pool=false），不允许发送 public 消息；请改用 private 并明确指定接收方。')
    const body = String(bodyRaw ?? '')
    if (!body.trim()) throw new Error('body 不能为空。')
    let threadId
    if (threadIdRaw !== undefined && threadIdRaw !== null && String(threadIdRaw).trim() !== '') {
      if (typeof threadIdRaw !== 'string') throw new Error('threadId 必须是字符串。')
      threadId = threadIdRaw.trim()
      if (threadId.length > 200) throw new Error('threadId 过长（最多 200 字符）。')
    }
    const from = fromEnvelope(m, stage, fromId)
    let targetKind = 'sessions'
    let recipients
    if (uniq[0] === 'all') {
      targetKind = 'all'
      recipients = stage.members.filter((x) => x.sessionId !== fromId).map((x) => ({ sessionId: x.sessionId, displayName: displayNameOf(m, x.sessionId) }))
      if (recipients.length === 0) throw new Error('本阶段没有其他会话可作为收件人（all 不包含你自己与 user）。')
    } else if (uniq[0] === 'user') {
      targetKind = 'user'
      recipients = [{ sessionId: 'user', displayName: '用户' }]
    } else {
      recipients = uniq.map((sid) => ({ sessionId: sid, displayName: displayNameOf(m, sid) }))
    }
    const message = { id: uid('msg'), meetingId: m.id, stageId, attempt: stage.attempts || 0, from, recipients, visibility, body, sentAt: Date.now(), via: via || 'tool', ...(threadId ? { threadId } : {}) }
    if (m.state === 'ACTIVE' && fromId === stage.hostSessionId) {
      stage.hostLastActivityAt = Date.now()
      if (stage.reminder) stage.reminder.idleRemindedAt = 0
    }
    if (!m.messages) m.messages = {}
    m.messages[message.id] = message
    markRespondedByActivity(m, stage, fromId)
    log(m, { type: 'message', message })
    if (visibility === 'public') {
      // Public messages are shared in the public pool AND delivered directly to every direct recipient.
      // Direct recipients (and the sender) are marked as already handled so they never get a duplicate unread/reminder.
      m.publicPool.push(message)
      markPublicHandled(m, stageId, fromId, message)
      for (const rcpt of recipients) markPublicHandled(m, stageId, rcpt.sessionId, message)
    }
    if (targetKind === 'user') {
      if (!message.tracks) message.tracks = {}
      if (!message.tracks.user) message.tracks.user = { deliveredAt: Date.now() }
      m.userInbox.push(message)
      log(m, { type: 'user-inbox', messageId: message.id })
      saveState(m)
      return { message, stageId, recipients, visibility, targetKind, doorbell: null }
    }
    const proxyIds = new Set(recipients.filter((rcpt) => memberOfStage(stage, rcpt.sessionId)?.proxy).map((rcpt) => rcpt.sessionId))
    const standardRecipients = recipients.filter((rcpt) => !proxyIds.has(rcpt.sessionId))
    for (const rcpt of standardRecipients) {
      if (!Array.isArray(m.inbox[rcpt.sessionId])) m.inbox[rcpt.sessionId] = []
      m.inbox[rcpt.sessionId].push(message)
    }
    for (const rcpt of recipients) {
      if (proxyIds.has(rcpt.sessionId)) await deliverProxyInbound(m, stage, message, rcpt.sessionId)
    }
    const doorbell = {}
    for (const rcpt of standardRecipients) {
      const to = rcpt.sessionId
      const stillUnread = (m.inbox[to] || []).some((x) => x.id === message.id)
      if (!stillUnread) {
        doorbell[to] = 'skipped-already-read'
        log(m, { type: 'doorbell-skip', to, messageId: message.id, reason: 'already-read' })
        continue
      }
      if (m.state !== 'ACTIVE') {
        // Meeting paused: keep the message in the plugin inbox, defer the doorbell until resume.
        S.armed.add(to); doorbell[to] = 'deferred-paused'
        log(m, { type: 'doorbell-deferred', to, messageId: message.id, reason: 'meeting-paused' })
        continue
      }
      if (await syncSessionBusy(to)) {
        S.armed.add(to); doorbell[to] = 'armed'
        log(m, { type: 'doorbell-armed', to, messageId: message.id })
        continue
      }
      const r = await ringDoorbell(to, { messageId: message.id })
      doorbell[to] = r.ok ? (r.skipped ? 'skipped-already-read' : 'ok') : ('error: ' + (r.error || r.state || ''))
    }
    saveState(m)
    if (visibility === 'public' && m.enable_public_pool) {
      // Non-direct standard viewers may get a soft count reminder (if enabled); proxy viewers always get a body digest.
      try { void publicReminderTick(m.id).catch(() => {}) } catch { /* ignore */ }
    }
    return { message, stageId, recipients, visibility, targetKind, doorbell }
  }
  // Doorbell is only cleared after the followup was actually accepted by the host. If the target is busy,
  // or the meeting is not ACTIVE (paused etc), the armed flag stays and replayArmedDoorbells() retries later.
  async function ringDoorbell(sid, extra = {}) {
    const m = meetingOf(sid)
    if (!m) { S.armed.delete(sid); return { ok: true, skipped: true } }
    if (m.state !== 'ACTIVE') return { ok: false, state: m.state }
    if ((m.inbox[sid] || []).length === 0) {
      S.armed.delete(sid)
      log(m, { type: 'doorbell-skip', to: sid, reason: extra.reason || 'already-read' })
      return { ok: true, skipped: true }
    }
    try {
      const a = await ensureAgent(sid)
      const mm = meetingOf(sid)
      if (!mm || mm.state !== 'ACTIVE') return { ok: false, state: mm ? mm.state : 'none' }
      if ((mm.inbox[sid] || []).length === 0) {
        S.armed.delete(sid)
        log(mm, { type: 'doorbell-skip', to: sid, reason: extra.reason || 'already-read' })
        return { ok: true, skipped: true }
      }
      if (await syncSessionBusy(sid)) {
        S.armed.add(sid)
        return { ok: false, state: 'busy' }
      }
      a.followup(msgText('【鲸鱼娘大会】有给你的新消息，请调用 conference_wait 查收。'))
      S.armed.delete(sid)
      log(mm, { type: 'doorbell', to: sid, ...extra })
      return { ok: true }
    } catch (e) {
      S.armed.add(sid)
      const mm = meetingOf(sid)
      if (mm) log(mm, { type: 'doorbell-error', to: sid, error: String(e?.message || e), ...extra })
      return { ok: false, error: String(e?.message || e) }
    }
  }
  async function replayArmedDoorbells() {
    for (const sid of [...S.armed]) {
      if (await syncSessionBusy(sid)) continue
      const m = meetingOf(sid)
      if (!m) { S.armed.delete(sid); continue }
      if (m.state !== 'ACTIVE') continue
      await ringDoorbell(sid, { replay: true, reason: 'replay-after-resume' })
    }
  }

  // ---------- interject (催办插话) ----------
  function markRespondedByActivity(m, stage, fromId) {
    if (!m.messages) return
    const now = Date.now()
    for (const msg of Object.values(m.messages)) {
      if (!msg || msg.stageId !== stage.id) continue
      if (msg.from.sessionId === fromId) continue
      if (!msg.recipients.some((r) => r.sessionId === fromId)) continue
      const tr = msg.tracks && msg.tracks[fromId]
      if (tr && tr.deliveredAt && !tr.respondedAt) tr.respondedAt = now
    }
  }
  function findWaitingGroup(m, stage, fromId, toId) {
    const list = []
    for (const msg of Object.values(m.messages || {})) {
      if (!msg || msg.stageId !== stage.id) continue
      if ((msg.attempt ?? 0) !== (stage.attempts || 0)) continue
      if (msg.from.sessionId !== fromId) continue
      if (!msg.recipients.some((r) => r.sessionId === toId)) continue
      const tr = msg.tracks && msg.tracks[toId]
      if (!tr || !tr.deliveredAt || tr.respondedAt) continue
      list.push({ msg, deliveredAt: tr.deliveredAt })
    }
    list.sort((a, b) => a.deliveredAt - b.deliveredAt)
    return list.length ? { latest: list[list.length - 1], count: list.length } : null
  }
  function interjectError(code, message) {
    const e = new Error(message)
    e.code = code
    return e
  }
  async function dispatchInterject(m, { fromId, stageIdRaw, rawTo, bodyRaw, via }) {
    if (!m) throw interjectError('INTERJECT_NOT_ALLOWED', '当前没有进行中的大会（或阶段未开始）。')
    if (m.state !== 'ACTIVE') throw interjectError('INTERJECT_NOT_ALLOWED', `当前大会状态为 ${m.state}，不能插话。`)
    const stageId = String(stageIdRaw ?? '').trim()
    if (!stageId) throw interjectError('INTERJECT_NOT_ALLOWED', 'stageId 不能为空。')
    const stage = stageById(m, stageId)
    if (!stage || stage.state !== 'ACTIVE') throw interjectError('INTERJECT_NOT_ALLOWED', `阶段 ${stageId} 不是当前进行中的阶段。`)
    if (!fromId || !memberOfStage(stage, fromId)) throw interjectError('INTERJECT_NOT_ALLOWED', `你不是阶段 ${stageId} 的成员。`)
    if (typeof rawTo !== 'string') throw interjectError('INTERJECT_NOT_ALLOWED', '插话的 to 只能填单个明确的本阶段 sessionId（不能是数组、all 或 user）。')
    const toId = rawTo.trim()
    if (!toId || toId === 'all' || toId === 'user') throw interjectError('INTERJECT_NOT_ALLOWED', '插话的 to 只能填单个明确的本阶段 sessionId（不能是数组、all 或 user）。')
    if (toId === fromId) throw interjectError('INTERJECT_NOT_ALLOWED', '不能给自己插话。')
    if (!memberOfStage(stage, toId)) throw interjectError('INTERJECT_NOT_ALLOWED', `阶段 ${stageId} 中没有成员 ${toId}。`)
    const body = String(bodyRaw ?? '')
    if (!body.trim()) throw interjectError('INTERJECT_NOT_ALLOWED', '插话内容（body）不能为空。')
    const group = findWaitingGroup(m, stage, fromId, toId)
    if (!group) throw interjectError('INTERJECT_NO_WAITING', '没有已取走且仍在等回复的消息可催办（对方可能还没 conference_wait 取走，或已经回应）。')
    const now = Date.now()
    const elapsed = now - group.latest.deliveredAt
    if (elapsed < INTERJECT_TIMEOUT_MS) {
      const remain = Math.ceil((INTERJECT_TIMEOUT_MS - elapsed) / 1000)
      throw interjectError('INTERJECT_NOT_TIMED_OUT', `对方已取走你的消息但还没超时（还差 ${remain} 秒，超时阈值 ${Math.round(INTERJECT_TIMEOUT_MS / 1000)} 秒）。`)
    }
    if (!(await isActuallyRunningTurn(toId))) throw interjectError('INTERJECT_NOT_RUNNING', '对方当前没有在运行中的轮次；请直接发普通消息，稍后对方运行中时再催办。')
    if (!m.interjectState) m.interjectState = {}
    const pairKey = `${fromId}>${toId}`
    const st = m.interjectState[pairKey] || (m.interjectState[pairKey] = { lastSuccessAt: 0, failedAttempts: 0, groupKey: '' })
    const groupKey = `${stage.id}:${group.latest.msg.id}`
    if (st.groupKey !== groupKey) { st.groupKey = groupKey; st.failedAttempts = 0 }
    if (st.lastSuccessAt && now - st.lastSuccessAt < INTERJECT_COOLDOWN_MS) {
      const remain = Math.ceil((INTERJECT_COOLDOWN_MS - (now - st.lastSuccessAt)) / 1000)
      throw interjectError('INTERJECT_COOLDOWN', `插话冷却中（对同一目标还需等待 ${remain} 秒）。`)
    }
    if ((st.failedAttempts || 0) > INTERJECT_MAX_RETRIES) throw interjectError('INTERJECT_RETRY_EXHAUSTED', '之前插话连续失败，重试次数已用完（最多再重试 2 次）。')
    const role = stage.hostSessionId === fromId ? '主持人' : '成员'
    const text = `【鲸鱼娘大会·插话】来自「${displayNameOf(m, fromId)}」（${fromId}，${role}）的插话（阶段「${stage.name || stage.goal || stage.id}」，${stage.id}）：\n${body}\n——以上是对方直接插给你的内容，已随本条消息送达，不需要调用 conference_wait 获取。`
    try {
      const a = await ensureAgent(toId)
      a.steer(msgText(text))
    } catch (e) {
      st.failedAttempts = (st.failedAttempts || 0) + 1
      log(m, { type: 'interject-failed', from: fromId, to: toId, stageId: stage.id, via: via || 'tool', failedAttempts: st.failedAttempts, error: String(e?.message || e) })
      saveState(m)
      const left = Math.max(0, (INTERJECT_MAX_RETRIES + 1) - st.failedAttempts)
      throw interjectError('INTERJECT_DELIVERY_FAILED', `原生插话发送失败：${String(e?.message || e)}；未记冷却，剩余重试次数 ${left}。`)
    }
    st.lastSuccessAt = Date.now()
    st.failedAttempts = 0
    markRespondedByActivity(m, stage, fromId)
    log(m, { type: 'interject', from: fromId, to: toId, stageId: stage.id, via: via || 'tool', body })
    saveState(m)
    return { ok: true, interjected: true, stageId: stage.id, to: { sessionId: toId, displayName: displayNameOf(m, toId) } }
  }

  // ---------- proxy text channel ----------
  function proxyInstruction(m, stage, mem) {
    const example = JSON.stringify({
      v: 1, meetingId: m.id, stageId: stage.id, senderId: mem.sessionId, nonce: stage.nonce || '',
      to: '收件方 sessionId，或 sessionId 数组，或 all，或 user', visibility: 'private', interject: false, body: '这里写消息正文（双引号等按 JSON 转义）',
    })
    return [
      '',
      '【特殊模式会话 · 无工具回传说明】',
      `- 你属于特殊模式会话（${mem.mode || 'special'}）：如果会议工具（conference_send 等）可用，就用工具；如果工具不可用，就按下面的格式把要发送的消息写进回复正文，并结束当前轮。`,
      '- 插件会在轮次结束后扫描并采集你这一轮里每一条完整的这种格式的消息，按你写好的信息发给对应接收方；一轮可以写多条（每条一个完整的格式区块）。正文里没有这个格式的内容，插件不会读、也不会代发。',
      '- 收消息：你不需要调用 conference_wait；别人发给你的私密/公开消息会以「【鲸鱼娘大会·会议消息】」直接注入到你的窗口（优先给你这一份）。公开池里新增的公开消息若你没有直接被点名，也会以「【鲸鱼娘大会·公开池摘要】」把新增正文直接推给你。收到后按需继续处理，回复仍用下面的格式区块。',
      '- 格式：唯一标记的代码块，开头一行是 ```whalemeeting-proxy-v1，紧接一行 JSON 对象，再以 ``` 收尾。模板如下（把 to、body 改成你要的内容；v、meetingId、stageId、senderId、nonce 必须保持本公告给的值）：',
      '```whalemeeting-proxy-v1', example, '```',
      "- 字段：v 固定为 1；meetingId / stageId / senderId / nonce 必须与本公告一致；to 可填单个 sessionId、sessionId 数组、\"all\"（本阶段除你自己和 user 外全部会话）或 \"user\"（主用户）；填 all 或 user 时不能再带其他值，两者也互斥；显式 sessionId 必须是本阶段成员。visibility 可选 \"private\" 或 \"public\"；不填时若 to=\"all\" 且大会开启公开池则默认 public（公开池共享，同时直接注入给直接收件人），否则默认 private；public 仅当大会开启公开池时可用。body 是消息正文。可选 threadId（字符串，最多 200 字符）：给消息打线程标签，公开池 mode=thread 可按它读取。可选 interject（布尔，默认 false）：填 true 表示插话催办——此时 to 只能是单个明确的本阶段 sessionId（不能是数组、all 或 user），要求你之前发给对方的消息已被取走且超过 180 秒未回应、对方当前正在运行一个 turn、且你→对方不在 60 秒冷却内；成功时插件直接把「来自你的插话」和上述 body 内容送进对方当前轮次（对方不需要再 conference_wait）；失败时插件回给你一条小回执说明原因，插话失败不记冷却、最多可再重试 2 次。",
      ...(mem.sessionId === stage.hostSessionId ? [
        '- 你是本阶段主持人：如果 conference_complete 工具不可用，也可以用同样的 whalemeeting-proxy-v1 代码块写一条“阶段收尾区块”（把 to、body 换成 complete:true、result、summary）：',
        '```whalemeeting-proxy-v1', JSON.stringify({ v: 1, meetingId: m.id, stageId: stage.id, senderId: mem.sessionId, nonce: stage.nonce || '', complete: true, result: 'completed', summary: '这里写阶段纪要正文（必填，非空）…', partialReason: '仅 result=partial 时必填' }), '```',
        '- 收尾区块：complete 必须为 true；result 默认 completed，可选 partial/abandoned/failed/blocked；summary 必填非空；result=partial 时 partialReason 必填（目标没全达成但有可交接部分成果选 partial，写清还差什么、为什么、下游需注意什么；completed 仅用于目标全部达成并已验证；有缺口别写 completed，有部分成果别直接判 abandoned/failed）。效果与 conference_complete 相同：completed/partial 自动推进下游或自动收尾大会；异常结果让阶段 STOPPED、大会自动暂停等待用户处理。只有本阶段主持人可提交。',
      ] : []),
      '- 格式错、字段错不会发送，插件会给你回一条小回执说明哪里不对。',
    ].join('\n')
  }
  function assistantTextOf(event) {
    try {
      const content = event?.data?.message?.content
      if (!Array.isArray(content)) return ''
      return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
    } catch { return '' }
  }
  function extractProxyBlocks(text) {
    const re = /^[ \t]*```whalemeeting-proxy-v1[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/gm
    const out = []
    for (const mt of String(text || '').matchAll(re)) out.push(mt[1])
    return out
  }
  function proxyReceipt(m, sid, code, detail) {
    log(m, { type: 'proxy-receipt', to: sid, code, detail })
    setTimeout(() => {
      void (async () => {
        try {
          const mm = meetingOf(sid)
          if (!mm || mm.state !== 'ACTIVE') return
          const a = await ensureAgent(sid)
          a.followup(msgText(`【鲸鱼娘大会·回执】${JSON.stringify({ code, detail })}`))
        } catch (e) {
          const mm = S.meetings.get(m.id)
          if (mm) log(mm, { type: 'proxy-receipt-error', to: sid, error: String(e?.message || e) })
        }
      })()
    }, 300)
  }
  async function processProxyTurn(sid) {
    const buf = S.turnText.get(sid)
    S.turnText.delete(sid)
    if (!buf || !buf.length) return
    const m = meetingOf(sid)
    if (!m || !(m.state === 'ACTIVE' || (m.state === 'PAUSED' && m.pauseReason === 'user'))) return
    const proxyStages = m.stages.filter((st) => st.state === 'ACTIVE' && memberOfStage(st, sid)?.proxy)
    if (proxyStages.length === 0) return // standard-only writers are ignored, not proxied
    const blocks = extractProxyBlocks(buf.map((x) => x.text).join('\n'))
    if (!blocks.length) return
    log(m, { type: 'proxy-scan', from: sid, blocks: blocks.length })
    let index = 0
    for (const raw of blocks) {
      index += 1
      let data
      try { data = JSON.parse(String(raw).trim()) } catch (e) {
        const detail = `第 ${index} 条 JSON 解析失败：${String(e?.message || e)}`
        log(m, { type: 'proxy-rejected', from: sid, index, error: detail })
        proxyReceipt(m, sid, 'INVALID_PARAM', detail)
        continue
      }
      try {
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('区块里必须是 JSON 对象')
        if (data.v !== 1) throw new Error('v 必须为 1')
        if (data.meetingId !== m.id) throw new Error('meetingId 与当前大会不一致')
        const st = stageById(m, data.stageId)
        if (!st || st.state !== 'ACTIVE') throw new Error('stageId 与当前进行中阶段不一致')
        if (!memberOfStage(st, sid)?.proxy) throw new Error('你不属于这个阶段或无工具回传资格')
        if (data.senderId !== sid) throw new Error('senderId 与你的 sessionId 不一致')
        if (data.nonce !== st.nonce) throw new Error('nonce 与当前阶段不一致')
        if (data.interject !== undefined && typeof data.interject !== 'boolean') throw new Error('interject 必须是 true 或 false')
        if (data.complete !== undefined && typeof data.complete !== 'boolean') throw new Error('complete 必须是 true 或 false')
        const blockKey = `${sid}|${st.id}|${createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16)}`
        if (!m.proxySeen) m.proxySeen = {}
        if (m.proxySeen[blockKey]) {
          log(m, { type: 'proxy-duplicate', from: sid, index, stageId: st.id })
          continue
        }
        if (data.complete === true) {
          if (st.hostSessionId !== sid) throw new Error('只有本阶段主持人可以提交阶段收尾')
          const result = data.result === undefined || data.result === null || String(data.result).trim() === '' ? 'completed' : String(data.result).trim()
          if (!STAGE_RESULTS.includes(result)) throw new Error('result 只能是 ' + STAGE_RESULTS.join('/'))
          const summary = data.summary === undefined || data.summary === null ? '' : String(data.summary)
          if (!summary.trim()) throw new Error('summary（阶段纪要）不能为空')
          const partialReason = data.partialReason !== undefined ? String(data.partialReason) : (data.reason !== undefined ? String(data.reason) : '')
          if (result === 'partial' && !partialReason.trim()) throw new Error('result=partial 时必须填 partialReason')
          await completeStageCore(m, st, { result, summary, partialReason, via: 'proxy' })
          m.proxySeen[blockKey] = Date.now()
          if (m.state !== 'CLOSED') saveState(m)
          log(m, { type: 'proxy-completed', from: sid, index, stageId: st.id, result })
          break
        }
        if (data.interject === true) {
          const res = await dispatchInterject(m, { fromId: sid, stageIdRaw: data.stageId, rawTo: data.to, bodyRaw: data.body, via: 'proxy' })
          log(m, { type: 'proxy-interjected', from: sid, index, stageId: st.id, to: res.to.sessionId })
        } else {
          const res = await dispatchSend(m, { fromId: sid, stageIdRaw: data.stageId, rawTo: data.to, bodyRaw: data.body, visibilityRaw: data.visibility, via: 'proxy', threadIdRaw: data.threadId })
          log(m, { type: 'proxy-sent', from: sid, index, stageId: st.id, to: res.recipients.map((r) => r.displayName), visibility: res.visibility })
        }
        m.proxySeen[blockKey] = Date.now()
      } catch (e) {
        const detail = `第 ${index} 条未发送：${String(e?.message || e)}`
        log(m, { type: 'proxy-rejected', from: sid, index, error: detail })
        const code = e?.code && String(e.code).startsWith('INTERJECT_') ? 'INTERJECT_DENIED' : 'INVALID_PARAM'
        proxyReceipt(m, sid, code, detail)
      }
    }
  }

  // ---------- stage lifecycle ----------
  function buildConferenceSummaryLines(m) {
    return [
      '【鲸鱼娘大会 · 阶段开始】',
      'Conference Summary',
      `- 大会标题：${m.title}`,
      `- 整体目标：${m.goal}`,
      ...(m.generalNotes ? [`- 大会通用说明：${m.generalNotes}`] : []),
      '- 默认规范（所有大会自带）：',
      ...DEFAULT_NORMS.map((n, i) => `  ${i + 1}. ${n}`),
    ]
  }

  function buildStageAgendaLines(m, stage) {
    const specialIds = normalizeSpecialRequirements(stage.specialRequirements)
    const specialLines = specialIds.length
      ? ['- 特殊要求：', ...specialIds.map((id) => `  · ${SPECIAL_REQUIREMENTS.find((o) => o.id === id).sentence}`)]
      : ['- 特殊要求：无']
    const hostLine = stage.hostSessionId ? `${displayNameOf(m, stage.hostSessionId)}（${stage.hostSessionId}）` : '无（由用户判断阶段结束）'
    const memberLines = stage.members.map((x) => `  · ${displayNameOf(m, x.sessionId)}（${x.sessionId}）[${x.mode || '?'}]${x.sessionId === stage.hostSessionId ? '【主持人】' : ''}`)
    const preds = predecessors(m, stage.id)
    const predLines = []
    for (const p of preds) {
      if (p.state === 'SKIPPED') {
        predLines.push(`- 前驱阶段「${p.goal || p.name}」（${p.id}）被跳过，无阶段纪要。`)
      } else if (p.summary) {
        predLines.push(`- 来自直接前驱阶段「${p.goal || p.name}」（${p.id}，结果：${p.result || 'completed'}）的阶段纪要原文：`, '', p.summary, '')
      } else {
        predLines.push(`- 直接前驱阶段「${p.goal || p.name}」（${p.id}）没有阶段纪要原文。`)
      }
    }
    return [
      'Stage Agenda',
      `- 阶段 ID：${stage.id}`,
      `- 本阶段 nonce：${stage.nonce || '（尚未生成）'}`,
      `- 当前阶段目标：${stage.goal || '（未填写）'}`,
      ...(stage.generalNotes ? [`- 阶段通用说明：${stage.generalNotes}`] : []),
      `- 主持人：${hostLine}`,
      '- 成员：',
      ...memberLines,
      ...specialLines,
      ...(preds.length ? ['', '直接前驱阶段纪要：', ...predLines] : []),
      ...(m.enable_public_pool
        ? ['- 会议工具：conference_send 发消息 / conference_wait 收消息 / conference_status 看状态 / conference_history 只读查你参会的往期大会纪要路径 / conference_public 读公开池（本会已开启公开池；多阶段并行时读公开池要带 stageId）。']
        : ['- 会议工具：conference_send 发消息（本会未开启公开池：只能用 private 并明确指定接收方，不允许 public）/ conference_wait 收消息 / conference_status 看状态 / conference_history 只读查你参会的往期大会纪要路径；conference_public 不可用。']),
      '- 用户沟通：需要用户回答、确认或授权时，优先使用 ask_user_question 工具；需要给用户留言或提交待阅（不要求马上回答）时，用 conference_send 的 to:"user"（进入用户待阅，会在鲸鱼娘大会面板顶部醒目提示，用户可答复或已知悉）。不要只在普通回复正文里向用户提问或等待用户切屏。',
      ...(stage.hostSessionId
        ? ['- 主持人收尾：当本阶段目标已达成或需要结束时，由本阶段主持人调用 conference_complete 提交阶段结果与阶段纪要（result 默认 completed，可选 partial/abandoned/failed/blocked；summary 必填且非空，partial 还必须填 partialReason：目标未全达成但有可交接的部分成果就用 partial，并在 partialReason 写清还差什么/为什么/下游需注意什么；不要用 completed 掩盖已知缺口，也不要把有部分成果的直接判 abandoned/failed）。completed/partial 会把阶段标为 COMPLETED，并自动开启下游阶段或自动完成大会收尾；abandoned/failed/blocked 会把阶段标为 STOPPED，大会自动暂停等待用户处理。只有本阶段主持人可调用；其他成员不要调用。']
        : ['- 本阶段没有主持人：阶段收尾与阶段纪要将由用户在 UI 填写；成员不要调用 conference_complete。']),
      '- 收到 conference_wait 的“暂无新消息”就结束本轮，不要连着重复调用；有新消息时插件会用新的 turn 叫醒你。',
    ]
  }

  // Initialize stage state, probe member modes, and prepare (not yet send) its announcement.
  async function prepareStage(m, stage) {
    stage.state = 'ACTIVE'
    stage.startedAt = Date.now()
    stage.endedAt = null
    stage.nonce = uid('n')
    stage.result = null
    stage.summary = ''
    stage.partialReason = ''
    stage.skipped = false
    stage.skippedAt = null
    stage.skippedFromResult = null
    stage.attempts = (stage.attempts || 0) + 1
    stage.announcedNonce = null
    stage.reminder = { lastSentAt: 0, lastBand: 0, idleRemindedAt: 0 }
    stage.hostLastActivityAt = Date.now()
    const gen = m.generation || 0
    const myNonce = stage.nonce
    const live = () => m.state === 'ACTIVE' && (m.generation || 0) === gen && stage.state === 'ACTIVE' && stage.nonce === myNonce
    const agentsBySid = new Map()
    for (const mem of stage.members) {
      try {
        const a = await ensureAgent(mem.sessionId)
        agentsBySid.set(mem.sessionId, a)
        const info = await probePreset(a)
        mem.modeDebug = info
        mem.mode = info.sessionPreset || info.composed || info.composed2 || info.remote || info.header || ''
        mem.proxy = SPECIAL_PRESETS.has(mem.mode)
      } catch (e) {
        mem.proxy = false
        log(m, { type: 'mode-probe-error', stageId: stage.id, sessionId: mem.sessionId, error: String(e?.message || e) })
      }
    }
    if (!live()) return null
    return { stage, gen, nonce: myNonce, agentsBySid, live }
  }

  // Deliver a batch of prepared stages. A host shared by multiple stages in the same
  // meeting receives the fixed Conference Summary at most once; every stage's own
  // Stage Agenda (stageId/nonce/preds/proxy instructions) is always delivered.
  async function announcePreparedStages(m, preparedList) {
    const list = (preparedList || []).filter((p) => p && p.live && p.live())
    if (!list.length) return []
    if (!m.summarySent || typeof m.summarySent !== 'object' || Array.isArray(m.summarySent)) m.summarySent = {}
    const hostStageCount = new Map()
    for (const st of m.stages || []) {
      if (!st || !st.hostSessionId) continue
      hostStageCount.set(st.hostSessionId, (hostStageCount.get(st.hostSessionId) || 0) + 1)
    }
    // Group by session in deterministic stage/member order.
    const groups = new Map()
    for (const p of list) {
      for (const mem of p.stage.members || []) {
        if (!groups.has(mem.sessionId)) groups.set(mem.sessionId, [])
        groups.get(mem.sessionId).push({ p, mem })
      }
    }
    const results = []
    const perStageResults = new Map(list.map((p) => [p.stage.id, []]))
    const pushResult = (p, res) => {
      results.push(res)
      const arr = perStageResults.get(p.stage.id)
      if (arr) arr.push(res)
    }
    for (const [sid, rawItems] of groups) {
      const items = rawItems.filter((it) => it.p.live && it.p.live())
      if (!items.length) continue
      const isSharedHost = (hostStageCount.get(sid) || 0) >= 2
      const includeSummary = !(isSharedHost && m.summarySent[sid])
      const blocks = []
      if (includeSummary) blocks.push(buildConferenceSummaryLines(m).join('\n'))
      else blocks.push('【鲸鱼娘大会 · 阶段开始】\n本会开场 Summary 同前条（内容不变，不再重复）；以下是本阶段 Agenda。')
      for (const it of items) {
        const agendaText = buildStageAgendaLines(m, it.p.stage).join('\n') + (it.mem.proxy ? '\n' + proxyInstruction(m, it.p.stage, it.mem) : '')
        blocks.push(agendaText)
      }
      const text = items.length === 1 ? blocks.join('\n\n') : blocks.join('\n\n────────\n\n')
      try {
        const a = items[0].p.agentsBySid.get(sid) || await ensureAgent(sid)
        if (!items.every((it) => it.p.live && it.p.live())) continue
        a.steer(msgText(text))
        for (const it of items) {
          const res = { stageId: it.p.stage.id, sessionId: sid, sent: true, mode: it.mem.mode || '', proxy: !!it.mem.proxy }
          pushResult(it.p, res)
        }
        if (isSharedHost && includeSummary) m.summarySent[sid] = Date.now()
      } catch (e) {
        for (const it of items) {
          const res = { stageId: it.p.stage.id, sessionId: sid, sent: false, error: String(e?.message || e) }
          pushResult(it.p, res)
        }
      }
    }
    for (const p of list) {
      if (!p.live || !p.live()) continue
      p.stage.announcedNonce = p.nonce
      log(m, { type: 'stage-start', stageId: p.stage.id, nonce: p.stage.nonce, attempt: p.stage.attempts })
      log(m, { type: 'stage-announcement', stageId: p.stage.id, results: perStageResults.get(p.stage.id) || [] })
    }
    saveState(m)
    return results
  }

  // Single-stage entry point (initial roots / resume / recovery / reload all use this too).
  async function startStage(m, stage) {
    const prepared = await prepareStage(m, stage)
    if (!prepared) return []
    return await announcePreparedStages(m, [prepared])
  }

  async function completeStageCore(m, st, { result, summary, partialReason, via }) {
    st.endedAt = Date.now(); st.summary = summary; st.partialReason = partialReason || ''; st.result = result
    if (result === 'completed' || result === 'partial') {
      st.state = 'COMPLETED'
      log(m, { type: 'stage-complete', stageId: st.id, result, ...(via ? { via } : {}) })
      const plan = planStageAdvance(m)
      await notifyStageConclusion(m, st, plan)
      const started = await advanceMeeting(m)
      if (m.state !== 'CLOSED') saveState(m)
      return { kind: 'advanced', started }
    }
    st.state = 'STOPPED'
    m.state = 'PAUSED'; m.pauseReason = 'stage_result'; m.pauseStageId = st.id; m.pauseResult = result
    log(m, { type: 'stage-complete', stageId: st.id, result, ...(via ? { via } : {}) })
    log(m, { type: 'auto-pause', stageId: st.id, result })
    saveState(m)
    await notifyStageConclusion(m, st)
    return { kind: 'paused' }
  }

  async function advanceMeeting(m) {
    const gen = m.generation || 0
    const started = []
    const prepared = []
    for (const st of m.stages) {
      if (m.state !== 'ACTIVE' || (m.generation || 0) !== gen) break
      if (st.state !== 'NOT_STARTED') continue
      const preds = predecessors(m, st.id)
      if (preds.every((p) => doneForGating(p))) {
        const p = await prepareStage(m, st)
        if (m.state !== 'ACTIVE' || (m.generation || 0) !== gen) break
        if (p) prepared.push(p)
        started.push(st.id)
      }
    }
    if (prepared.length && m.state === 'ACTIVE' && (m.generation || 0) === gen) {
      await announcePreparedStages(m, prepared)
    }
    if (m.state !== 'ACTIVE' || (m.generation || 0) !== gen) return started
    const pending = m.stages.some((s) => s.state === 'ACTIVE' || s.state === 'NOT_STARTED' || s.state === 'STOPPED')
    if (!pending) await finalizeMeeting(m)
    return started
  }

  // ---------- tools ----------
  const disposers = []
  function reg(def) { disposers.push(tools.register(def)) }

  reg({
    name: 'conference_send',
    description: '在鲸鱼娘大会里发一条会议消息。收件人必须是本阶段成员（或特殊值 all / user）。你的身份取自本次工具调用的会话。需要用户回答、确认或授权时优先使用 ask_user_question 工具；需要给用户留言、请用户稍后处理或等用户回复而不急于当场回答时，用 to:"user" 发成用户待阅（会进入主用户待阅并在鲸鱼娘大会面板顶部醒目提示，用户可答复或已知悉），不要只在普通回复正文里向用户提问/留言让用户切屏找。本会开启公开池时，to:"all" 不填 visibility 默认 public（所有成员看同一份公开讨论，不再拆成各自私聊）；指定具体会话默认 private。public 消息会直接投递给直接收件人（进其收件箱并由门铃唤醒），同时在公开池共享，直接收件人无需再去公开池找。',
    parameters: {
      type: 'object',
      properties: {
        stageId: { type: 'string', description: '必填。当前阶段的 ID（见阶段公告的 Stage Agenda）；消息所属阶段，也用于成员校验。' },
        to: {
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
          description: "必填。收件人。可填：单个 sessionId；sessionId 字符串数组（可多个，自动去重）；字符串 all 表示本阶段内除你自己和 user 之外的所有会话；字符串 user 表示主用户（进入用户待阅，用户可在鲸鱼娘大会面板顶部醒目提示/待阅弹窗里查看、答复或已知悉）。需要用户回答/确认/授权时优先用 ask_user_question 工具，不要只在普通回复正文里向用户提问；需要给用户留言或请用户稍后处理时用 to:\"user\"。填 all 或 user 时不能再带其他值，all 与 user 也不能同时写。显式填的每个 sessionId 必须属于本阶段，否则报错且不发送。",
        },
        body: { type: 'string', description: '必填。消息正文。' },
        visibility: { type: 'string', enum: ['private', 'public'], description: "可选。本会开启公开池时：to:'all' 不填 visibility 默认 public；发给具体会话默认 private。public 仅在本会开启公开池（enable_public_pool=true）时可用：既写入本阶段公开池供所有成员读取，也直接投递给直接收件人（进收件箱并由门铃唤醒，conference_wait 可直接取到）；直接收件人不会再被公开未读/提醒重复计数。未开启公开池时填 public 会被拒绝。" },
        threadId: { type: 'string', description: '可选。线程标签（字符串，最多 200 字符）；公开池 mode=thread 可按它读取同线程消息。' },
        interject: { type: 'boolean', description: '可选。默认 false（普通消息，走排队）。填 true 时改为插话催办：to 只能是单个明确的本阶段 sessionId（不能数组/all/user）；要求你之前发给对方的消息已被对方 conference_wait 取走且超过 180 秒未回应、对方当前正在运行一个 turn、同一「你→对方」不在 60 秒冷却内。成功时直接把「来自你的插话内容」用插件消息送进对方当前轮次，不需要对方再调 conference_wait；不满足会返回错误说明原因。插话失败不记冷却，最多可再重试 2 次。' },
      },
      required: ['stageId', 'to', 'body'],
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      const fromId = sidOf(exec.agent)
      const m = meetingOf(fromId)
      if (!m) throw new Error('你不是任何进行中的大会成员，不能发会议消息。')
      if (args?.interject === true) {
        const res = await dispatchInterject(m, { fromId, stageIdRaw: args?.stageId, rawTo: args?.to, bodyRaw: args?.body, via: 'tool' })
        return JSON.stringify({ ok: true, interjected: true, stageId: res.stageId, to: res.to })
      }
      const res = await dispatchSend(m, { fromId, stageIdRaw: args?.stageId, rawTo: args?.to, bodyRaw: args?.body, visibilityRaw: args?.visibility, via: 'tool', threadIdRaw: args?.threadId })
      return JSON.stringify({
        ok: true, stageId: res.stageId, recipients: res.recipients.map((r) => r.displayName), visibility: res.visibility,
        ...(res.doorbell ? { doorbell: res.doorbell } : {}),
      })
    },
  })

  reg({
    name: 'conference_wait',
    description: '取回直接发给你的会议消息（最多 5 条，包含你所在进行中阶段的全部消息）。每条含 stageId、from{sessionId,displayName,role}、recipients[{sessionId,displayName}]、visibility、body。没有消息会立刻返回“暂无新消息”——此时请结束本轮，不要重复调用；有新消息时插件会用新的 turn 叫醒你。',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: '可选。1–5 的整数，默认 5：本次最多取回几条。' } },
      required: [],
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      if (recoveryPromise) await recoveryPromise
      const sid = sidOf(exec.agent)
      const m = meetingOf(sid)
      if (!m) {
        const recent = sid ? findMeetingForSession(sid) : null
        if (recent && recent.state === 'CLOSED') {
          const unread = (recent.inbox && recent.inbox[sid] || []).length
          return JSON.stringify({
            messages: [], closed: true, meetingId: recent.id, title: recent.title, unread,
            note: `当前没有进行中的大会；你参与的大会「${recent.title ?? recent.id}」已结束（CLOSED）。无需继续调用 conference_wait，请结束本轮；纪要可在往期查看${unread ? `；关闭时还有 ${unread} 条消息未取回，内容已记录在 transcript/纪要中` : ''}。`,
          })
        }
        return JSON.stringify({ messages: [], noActiveMeeting: true, note: '当前没有进行中的大会；无需调用 conference_wait，请结束本轮。' })
      }
      if (!allMemberIds(m).includes(sid)) throw new Error('你不是这场大会的成员。')
      if (m.state === 'PAUSED') return JSON.stringify({ messages: [], note: '大会当前已暂停；已排队的消息会在用户继续后送达。请结束本轮，不要重复调用。' })
      if (m.state !== 'ACTIVE') throw new Error(`当前大会状态为 ${m.state}，不能取会议消息。`)
      let list = m.inbox[sid] || []
      const fresh = list.filter((msg) => {
        const st = stageById(m, msg.stageId)
        return !st || (msg.attempt ?? 0) === (st.attempts || 0)
      })
      if (fresh.length !== list.length) { m.inbox[sid] = fresh; list = fresh }
      if (list.length === 0) return JSON.stringify({ messages: [], note: '暂无新消息。请结束本轮，不要重复调用；有新消息时插件会用新的 turn 叫醒你。' })
      let limit = args?.limit === undefined ? MAX_MESSAGES_PER_WAIT : Number(args.limit)
      if (!Number.isFinite(limit)) limit = MAX_MESSAGES_PER_WAIT
      limit = Math.min(Math.max(Math.floor(limit), 1), MAX_MESSAGES_PER_WAIT)
      const batch = list.splice(0, limit)
      const now = Date.now()
      for (const msg of batch) {
        if (msg.visibility === 'public') markPublicHandled(m, msg.stageId, sid, msg)
        if (!msg.tracks) msg.tracks = {}
        const tr = msg.tracks[sid] || (msg.tracks[sid] = {})
        if (!tr.deliveredAt) tr.deliveredAt = now
      }
      log(m, { type: 'delivered', sessionId: sid, messageIds: batch.map((x) => x.id), remaining: list.length })
      saveState(m)
      return JSON.stringify({ messages: batch.map(toModelMessage), remaining: list.length })
    },
  })

  reg({
    name: 'conference_public',
    description: '读取当前阶段的公开池（公开可见的会议消息）。仅当大会开启公开池（enable_public_pool=true）且为本阶段成员时可调用。mode：latest（默认，最新 limit 条；带 nextCursor 可向前翻更旧页）/ unread（按你的会话 last_seen 游标读未读，最早未读在前）/ thread（按 threadId 读该线程，从旧到新）/ range（按时间范围读，从旧到新）；unread/thread/range 用 nextCursor 读下一页。每条含 stageId、from{...}、recipients[{...}]、visibility、body；带线程标签的消息还含 threadId。返回 {stageId,mode,messages,total,hasMore,nextCursor,...}；读取后按你的会话推进 last_seen 游标（取本批在池中最新的一条，不回退），不强制从游标阅读。',
    parameters: {
      type: 'object',
      properties: {
        stageId: { type: 'string', description: '可选。要读公开池的阶段 ID；当你在多个阶段同时进行中时必须填，只属于一个进行中阶段时可省略。' },
        mode: { type: 'string', enum: ['latest', 'unread', 'thread', 'range'], description: '可选，默认 latest。latest=最新 limit 条（cursor 翻更旧页）；unread=你还没看过的公开消息（按 last_seen 游标，从旧到新）；thread=指定 threadId 的消息（从旧到新）；range=from 到 to 时间范围内的消息（从旧到新）。' },
        limit: { type: 'number', description: '可选。1–20 的整数，默认 20：每页最多多少条。' },
        cursor: { type: 'string', description: '可选。上一次返回的 nextCursor；必须与本次 stageId、mode 一致。latest 用它读更旧页；unread/thread/range 用它读下一页。第一次读不要传。' },
        threadId: { type: 'string', description: 'mode=thread 时必填：要查看的线程标签（与消息里的 threadId 对应）。' },
        from: { anyOf: [{ type: 'string' }, { type: 'number' }], description: 'mode=range 时必填：起始时间（含），ISO 8601 时间字符串或 Unix 毫秒时间戳。' },
        to: { anyOf: [{ type: 'string' }, { type: 'number' }], description: '可选。mode=range 的结束时间（含），ISO 8601 时间字符串或 Unix 毫秒时间戳；不填=到现在。' },
      },
      required: [],
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      if (recoveryPromise) await recoveryPromise
      const sid = sidOf(exec.agent)
      const m = meetingOf(sid)
      if (!m) throw new Error('你不是任何进行中的大会成员。')
      if (m.state !== 'ACTIVE') throw new Error(`当前大会状态为 ${m.state}，不能读公开池。`)
      if (!m.enable_public_pool) throw new Error('本会未启用公开池（enable_public_pool=false）。')
      const activeMine = m.stages.filter((st) => st.state === 'ACTIVE' && memberOfStage(st, sid))
      let st = null
      if (args?.stageId !== undefined && String(args.stageId).trim()) {
        st = activeMine.find((x) => x.id === String(args.stageId).trim()) || null
        if (!st) throw new Error(`阶段 ${args.stageId} 不是你在进行中的阶段。`)
      } else {
        if (activeMine.length === 0) throw new Error('你不在任何进行中的阶段。')
        if (activeMine.length > 1) throw new Error('你在多个进行中的阶段，请填 stageId 指定要读哪个阶段的公开池。')
        st = activeMine[0]
      }
      let limit = args?.limit === undefined ? 20 : Number(args.limit)
      if (!Number.isFinite(limit)) limit = 20
      limit = Math.min(Math.max(Math.floor(limit), 1), 20)
      const mode = args?.mode === undefined || args?.mode === null || String(args.mode).trim() === '' ? 'latest' : String(args.mode).trim()
      if (!['latest', 'unread', 'thread', 'range'].includes(mode)) throw new Error('mode 只能是 latest / unread / thread / range。')
      const all = m.publicPool.filter((x) => x.stageId === st.id)
      const key = `${sid}|${st.id}`
      const decodeTime = (raw, field) => {
        if (typeof raw === 'number' && Number.isFinite(raw)) return raw
        if (typeof raw === 'string' && raw.trim()) {
          const trimmed = raw.trim()
          if (/^\d+$/.test(trimmed)) return Number(trimmed)
          const t = Date.parse(trimmed)
          if (Number.isFinite(t)) return t
        }
        throw new Error(`${field} 必须是合法的 ISO 8601 时间字符串或 Unix 毫秒时间戳。`)
      }
      let decodedCursor = null
      if (args?.cursor !== undefined && args?.cursor !== null && String(args.cursor).trim() !== '') {
        try {
          const j = JSON.parse(Buffer.from(String(args.cursor).trim(), 'base64url').toString('utf8'))
          if (!j || j.v !== 1 || j.stageId !== st.id || j.mode !== mode || typeof j.anchorId !== 'string') throw new Error('bad cursor')
          decodedCursor = j
        } catch { throw new Error('cursor 无效或与本次 stageId/mode 不匹配；请不传 cursor 从头查询。') }
      }
      let filtered = all
      let threadId = null
      let fromMs = null
      let toMs = null
      if (mode === 'thread') {
        threadId = args?.threadId === undefined || args?.threadId === null ? '' : String(args.threadId).trim()
        if (!threadId) throw new Error('mode=thread 时必须填 threadId。')
        filtered = all.filter((x) => x.threadId === threadId)
      } else if (mode === 'range') {
        if (args?.from === undefined || args?.from === null || String(args.from).trim() === '') throw new Error('mode=range 时必须填 from。')
        fromMs = decodeTime(args.from, 'from')
        toMs = args?.to === undefined || args?.to === null || String(args.to).trim() === '' ? null : decodeTime(args.to, 'to')
        if (toMs !== null && toMs < fromMs) throw new Error('to 不能早于 from。')
        filtered = all.filter((x) => Number(x.sentAt) >= fromMs && (toMs === null || Number(x.sentAt) <= toMs))
      }
      let batch = []
      let hasMore = false
      let total = 0
      if (mode === 'latest') {
        total = all.length
        if (decodedCursor) {
          const idx = all.findIndex((x) => x.id === decodedCursor.anchorId)
          if (idx < 0) throw new Error('cursor 指向的消息已不在当前公开池；请不传 cursor 从头查询。')
          const older = all.slice(0, idx)
          batch = older.slice(-limit)
          hasMore = older.length > limit
        } else {
          batch = all.slice(-limit)
          hasMore = all.length > limit
        }
      } else {
        let pool = mode === 'unread' ? all : filtered
        let start = 0
        if (decodedCursor) {
          const idx = pool.findIndex((x) => x.id === decodedCursor.anchorId)
          if (idx < 0) throw new Error('cursor 指向的消息已不在当前查询结果中；请不传 cursor 从头查询。')
          start = idx + 1
        } else if (mode === 'unread') {
          const seenId = m.last_seen_public_message_id && m.last_seen_public_message_id[key]
          const seenIdx = seenId ? all.findIndex((x) => x.id === seenId) : -1
          start = seenIdx + 1
        }
        const candidates = pool.slice(start)
        total = candidates.length
        batch = candidates.slice(0, limit)
        hasMore = candidates.length > limit
      }
      let nextCursor = null
      if (hasMore && batch.length > 0) {
        const anchorId = mode === 'latest' ? batch[0].id : batch[batch.length - 1].id
        nextCursor = Buffer.from(JSON.stringify({ v: 1, stageId: st.id, mode, anchorId }), 'utf8').toString('base64url')
      }
      if (batch.length > 0) {
        if (!m.last_seen_public_message_id) m.last_seen_public_message_id = {}
        let newest = batch[0]
        let newestIdx = all.findIndex((x) => x.id === newest.id)
        for (const msg of batch) {
          const i = all.findIndex((x) => x.id === msg.id)
          if (i > newestIdx) { newestIdx = i; newest = msg }
        }
        const seenId = m.last_seen_public_message_id[key] || ''
        const seenIdx = seenId ? all.findIndex((x) => x.id === seenId) : -1
        if (newestIdx > seenIdx) m.last_seen_public_message_id[key] = newest.id
        if (!m.publicReminderPos) m.publicReminderPos = {}
        const newestGlobalIdx = m.publicPool.findIndex((x) => x.id === newest.id)
        const prevPos = Number.isInteger(m.publicReminderPos[key]) ? m.publicReminderPos[key] : 0
        m.publicReminderPos[key] = Math.max(prevPos, newestGlobalIdx + 1)
        saveState(m)
      }
      return JSON.stringify({
        stageId: st.id, mode, messages: batch.map(toModelMessage), total, hasMore, nextCursor,
        ...(mode === 'thread' ? { threadId } : {}),
        ...(mode === 'unread' ? { unreadCount: total } : {}),
        ...(mode === 'range' ? { fromMs, toMs } : {}),
      })
    },
  })

  reg({
    name: 'conference_complete',
    description: '阶段主持人专用：提交阶段纪要（summary）与阶段结果，正式收尾当前阶段。先判断该用哪个结果：① completed：阶段目标全部达成、要求的交付物已完成并核对过；② partial：目标没有全部达成，但已有可用的部分成果、应交接给下游/用户（必须填 partialReason：还差什么、为什么没完成、下游要注意什么）；partial 与 completed 一样会把阶段标为 COMPLETED 并自动开启下游或自动完成大会收尾，不会暂停；③ abandoned/failed/blocked：阶段无法继续或结果不可用（阶段 STOPPED，大会自动暂停 stage_result，等用户在 UI 重载/跳过/收尾）。有已知缺口不要写 completed 掩盖，有可交接的部分成果也不要直接判 abandoned/failed。summary 必填，写清已完成内容与交付物/路径、未完成与原因、给下游的交接。只有本阶段主持人可调用；非主持人或没有主持人的阶段不能由成员收尾。',
    parameters: {
      type: 'object',
      properties: {
        stageId: { type: 'string', description: '可选。要收尾的阶段 ID；你只在唯一进行中的阶段担任主持人时可省略；同时在多个进行中的阶段担任主持人时必须填。' },
        result: { type: 'string', enum: STAGE_RESULTS, description: '可选，默认 completed。completed=目标全部达成并已验证；partial=目标未全部达成但已有可用/可交接的部分成果（必须填 partialReason；阶段 COMPLETED 并继续下游，不暂停）；abandoned/failed/blocked=阶段无法继续或结果不可用（阶段 STOPPED，大会暂停等待用户处理）。不要用 completed 掩盖已知缺口，也不要把有部分成果的直接选 failed/abandoned。' },
        summary: { type: 'string', description: '必填。阶段纪要正文（非空）：写清已完成情况、交付物及路径、验证结果、遗留缺口及原因、给下游阶段的交接信息。result=partial 时也要写清已完成的部分与未完成的部分。' },
        partialReason: { type: 'string', description: '仅 result=partial 时必填：为什么只是部分完成——明确还缺什么、为什么没完成、已交付的部分是否可用、下游或用户接下来要补什么。全部完成时不要填；选 partial 不填会被拒绝。' },
      },
      required: ['summary'],
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      if (recoveryPromise) await recoveryPromise
      const sid = sidOf(exec.agent)
      const m = meetingOf(sid)
      if (!m) throw new Error('你不是任何进行中的大会成员。')
      if (m.state !== 'ACTIVE') throw new Error(`当前大会状态为 ${m.state}，不能提交阶段收尾。`)
      const hostedActive = m.stages.filter((st) => st.state === 'ACTIVE' && st.hostSessionId === sid)
      let st = null
      const stageIdRaw = args?.stageId !== undefined && args?.stageId !== null ? String(args.stageId).trim() : ''
      if (stageIdRaw) {
        st = stageById(m, stageIdRaw)
        if (!st) throw new Error(`找不到阶段 ${stageIdRaw}。`)
        if (st.state !== 'ACTIVE') throw new Error(`阶段 ${stageIdRaw} 当前不是进行中状态（${st.state}），不能收尾。`)
        if (st.hostSessionId !== sid) throw new Error(st.hostSessionId ? '只有本阶段主持人可以调用 conference_complete 提交阶段收尾与纪要。' : '本阶段没有主持人：阶段收尾与纪要请由用户在 UI 填写；成员不能调用 conference_complete。')
      } else {
        if (hostedActive.length === 0) {
          const inActiveHostless = m.stages.some((x) => x.state === 'ACTIVE' && memberOfStage(x, sid) && !x.hostSessionId)
          if (inActiveHostless) throw new Error('本阶段没有主持人：阶段收尾与纪要请由用户在 UI 填写；成员不能调用 conference_complete。')
          const inActive = m.stages.some((x) => x.state === 'ACTIVE' && memberOfStage(x, sid))
          if (inActive) throw new Error('你不是进行中阶段的主持人，不能调用 conference_complete（只有主持人可提交阶段收尾与纪要）。')
          throw new Error('你不是任何进行中阶段的主持人。')
        }
        if (hostedActive.length > 1) throw new Error('你在多个进行中的阶段担任主持人，请填 stageId 指定要收尾哪个阶段：' + hostedActive.map((x) => x.id).join(', '))
        st = hostedActive[0]
      }
      const result = args?.result === undefined || args?.result === null || String(args.result).trim() === '' ? 'completed' : String(args.result).trim()
      if (!STAGE_RESULTS.includes(result)) throw new Error('result 只能是 ' + STAGE_RESULTS.join('/'))
      const summary = args?.summary === undefined || args?.summary === null ? '' : String(args.summary)
      if (!summary.trim()) throw new Error('summary（阶段纪要）不能为空。')
      const partialReason = args?.partialReason !== undefined ? String(args.partialReason) : (args?.reason !== undefined ? String(args.reason) : '')
      if (result === 'partial' && !partialReason.trim()) throw new Error('result=partial 时必须填 partialReason（为什么部分完成）。')
      const core = await completeStageCore(m, st, { result, summary, partialReason, via: 'tool' })
      if (core.kind === 'advanced') {
        return JSON.stringify({ ok: true, stageId: st.id, result, stageState: st.state, meetingState: m.state, startedStages: core.started, message: m.state === 'CLOSED' ? '阶段已收尾并已自动完成大会收尾（生成纪要并写入往期）。' : '阶段已收尾；下游阶段已按依赖自动启动。' })
      }
      return JSON.stringify({ ok: true, stageId: st.id, result, stageState: st.state, meetingState: m.state, actionRequired: '异常结果：阶段已 STOPPED，大会已暂停（stage_result）。等待用户在 UI 选择重载 / 跳过 / 收尾。', message: '阶段结果已提交，大会已自动暂停等待用户处理；无需再发消息，结束本轮即可。' })
    },
  })

  reg({
    name: 'conference_status',
    description: '查看当前鲸鱼娘大会的状态：标题、各阶段状态、成员、你是谁、你还有几条未读消息。',
    parameters: { type: 'object', properties: {}, required: [] },
    output: TEXT_OUTPUT,
    execute: async (_args, exec) => {
      if (recoveryPromise) await recoveryPromise
      const sid = sidOf(exec.agent)
      let m = sid ? meetingOf(sid) : null
      if (sid && (!m || !allMemberIds(m).includes(sid))) {
        m = null
        for (const cand of S.meetings.values()) {
          if (cand.state !== 'CLOSED' && allMemberIds(cand).includes(sid)) { m = cand; break }
        }
      }
      if (!m) return JSON.stringify({ meeting: null })
      const roles = []
      const ids = sid ? allMemberIds(m) : []
      for (const st of m.stages) {
        if (sid && memberOfStage(st, sid)) roles.push({ stageId: st.id, role: st.hostSessionId === sid ? 'host' : 'member' })
      }
      return JSON.stringify({
        id: m.id, title: m.title, state: m.state, pauseReason: m.pauseReason || null,
        stages: m.stages.map((st) => ({
          id: st.id, goal: st.goal, state: st.state, result: st.result || null,
          hostSessionId: st.hostSessionId || null,
          members: st.members.map((x) => ({ sessionId: x.sessionId, displayName: displayNameOf(m, x.sessionId), mode: x.mode || null })),
        })),
        edges: m.edges,
        you: sid ? { sessionId: sid, isMember: ids.includes(sid), roles } : null,
        unread: ids.includes(sid) ? (m.inbox[sid] || []).length : 0,
      })
    },
  })

  // Read-only past-meeting lookup: list only meetings this caller attended, with minutes file paths (never minutes body).
  reg({
    name: 'conference_history',
    description: '只读查询：列出你本人有参会的已结束大会（最终纪要已生成、未被用户删除）及各自 minutes.md 文件的绝对路径。只返回列表与路径，不返回纪要正文。可选 keyword（匹配标题和纪要正文，不区分大小写）、month（YYYY-MM 本地年月）、page（页码，从1开始，默认1）；始终分页返回，每页最多 5 条，先过滤/按结束时间倒序再分页。请自行用文件读取工具打开 minutesPath 查看。',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '可选关键词；不区分大小写，匹配大会标题与最终纪要 minutes.md 正文' },
        month: { type: 'string', description: '可选年月，格式 YYYY-MM；按大会结束时间的本地年月过滤' },
        page: { type: 'integer', minimum: 1, description: '可选页码，从 1 开始，默认 1；每页最多 5 条' },
      },
      required: [],
    },
    output: TEXT_OUTPUT,
    execute: async (_args, exec) => {
      if (recoveryPromise) await recoveryPromise
      const sid = sidOf(exec.agent)
      if (!sid) return JSON.stringify({ ok: false, meetings: [], error: '无法识别当前会话' })
      const args = _args && typeof _args === 'object' ? _args : {}
      let page = 1
      if (args.page !== undefined && args.page !== null && String(args.page).trim() !== '') {
        const pn = Number(args.page)
        if (!Number.isInteger(pn) || pn < 1) return JSON.stringify({ ok: false, error: 'page 必须是 ≥1 的整数（默认 1）', meetings: [] })
        page = pn
      }
      let keyword = ''
      if (args.keyword !== undefined && args.keyword !== null) {
        if (typeof args.keyword !== 'string') return JSON.stringify({ ok: false, error: 'keyword 必须是字符串', meetings: [] })
        keyword = args.keyword.trim().toLowerCase()
      }
      let month = ''
      if (args.month !== undefined && args.month !== null && String(args.month).trim() !== '') {
        const mv = String(args.month).trim()
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mv)) return JSON.stringify({ ok: false, error: 'month 格式必须为 YYYY-MM', meetings: [] })
        month = mv
      }
      const PAGE_SIZE = 5
      const emptyResult = () => JSON.stringify({
        ok: true, page, pageSize: PAGE_SIZE, total: 0, totalPages: 0, hasMore: false, meetings: [],
        note: '仅返回你本人有参会的已结束大会（未被用户删除）的最终纪要路径；不返回正文。请用文件读取工具打开 minutesPath 查看。当前没有符合条件的记录。',
      })
      const root = join(DATA_ROOT, 'meetings')
      let names = []
      try { names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) } catch { return emptyResult() }
      const all = []
      for (const name of names) {
        if (!/^[a-zA-Z0-9_-]+$/.test(name)) continue
        try {
          const dir = join(root, name)
          const metaPath = join(dir, 'meta.json')
          const minutesPath = join(dir, 'minutes.md')
          if (!existsSync(metaPath) || !existsSync(minutesPath)) continue
          const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
          if (meta && meta.state && meta.state !== 'CLOSED') continue
          const sidOfMember = (m) => (typeof m === 'string' ? m : m && m.sessionId)
          let attended = Array.isArray(meta?.members) && meta.members.some((m) => sidOfMember(m) === sid)
          if (!attended && Array.isArray(meta?.stages)) {
            attended = meta.stages.some((st) => st && (st.hostSessionId === sid || (Array.isArray(st.members) && st.members.some((m) => sidOfMember(m) === sid))))
          }
          if (!attended) continue
          const title = meta.title || '(未命名大会)'
          const closedAt = meta.closedAt || meta.endedAt || null
          let minutesText = ''
          if (keyword) minutesText = readFileSync(minutesPath, 'utf8')
          all.push({
            item: { id: meta.id || name, title, closedAt, minutesPath },
            minutesText,
          })
        } catch { /* skip unreadable history entry */ }
      }
      all.sort((a, b) => (Number(b.item.closedAt) || 0) - (Number(a.item.closedAt) || 0))
      const localMonth = (ms) => {
        const d = new Date(Number(ms))
        return String(d.getFullYear()) + '-' + String(d.getMonth() + 1).padStart(2, '0')
      }
      let filtered = all
      if (keyword) filtered = filtered.filter((x) => (x.item.title + '\n' + x.minutesText).toLowerCase().includes(keyword))
      if (month) filtered = filtered.filter((x) => x.item.closedAt !== null && Number.isFinite(Number(x.item.closedAt)) && localMonth(x.item.closedAt) === month)
      const total = filtered.length
      const totalPages = Math.ceil(total / PAGE_SIZE)
      const start = (page - 1) * PAGE_SIZE
      const pageItems = filtered.slice(start, start + PAGE_SIZE).map((x) => x.item)
      const hasMore = page * PAGE_SIZE < total
      return JSON.stringify({
        ok: true,
        page,
        pageSize: PAGE_SIZE,
        total,
        totalPages,
        hasMore,
        meetings: pageItems,
        note: '仅返回你本人有参会的已结束大会（未被用户删除）的最终纪要路径；不返回正文。请用文件读取工具打开 minutesPath 查看。' + (pageItems.length === 0 ? ' 当前页没有结果；可调整 page / keyword / month。' : ''),
      })
    },
  })

  // ---------- private dev route (POST JSON + per-process random token in header) ----------
  async function readJsonBody(req, limit = 1_000_000) {
    if (req && req.body !== undefined) {
      if (typeof req.body === 'string') return req.body.trim() ? JSON.parse(req.body) : {}
      if (req.body && typeof req.body === 'object') return req.body
    }
    if (req && typeof req[Symbol.asyncIterator] === 'function') {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += b.length
        if (size > limit) throw new Error('payload too large')
        chunks.push(b)
      }
      const text = Buffer.concat(chunks).toString('utf8')
      return text.trim() ? JSON.parse(text) : {}
    }
    return {}
  }
  const devApiHandler = async (req, res) => {
      const send = (status, obj) => {
        res.statusCode = status
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(obj))
      }
      try {
        if (String(req.method || '').toUpperCase() !== 'POST') return send(405, { ok: false, error: 'method not allowed: use POST JSON' })
        if (String(req.headers?.['x-whalemeeting-token'] || '') !== DEV_TOKEN) return send(403, { ok: false, error: 'forbidden' })
        if (recoveryPromise) await recoveryPromise
        let body
        try { body = await readJsonBody(req) } catch (e) { return send(400, { ok: false, error: 'invalid JSON body: ' + String(e?.message || e) }) }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return send(400, { ok: false, error: 'JSON body must be an object' })
        const action = String(body.do || body.action || '')
        const q = (k) => {
          const v = body[k]
          if (v === undefined || v === null) return ''
          return typeof v === 'object' ? JSON.stringify(v) : String(v)
        }
        const meetingParam = q('meeting') || q('meetingId') || ''
        const resolve = () => {
          if (meetingParam) return S.meetings.get(meetingParam) || null
          const list = [...S.meetings.values()]
          if (list.length === 1) return list[0]
          const open = list.filter((m) => m.state !== 'CLOSED')
          if (open.length === 1) return open[0]
          return list.length ? list[list.length - 1] : null
        }
        if (action === 'ping') return send(200, { ok: true, plugin: 'whalemeeting', version: PLUGIN_VERSION, at: new Date().toISOString(), meetings: S.meetings.size })
        if (action === 'recovery_report') return send(200, { ok: true, done: !!S.recoveryDone, report: S.recoveryReport || null })
        if (action === 'retry_recovery') {
          try { return send(200, await handleRetryRecovery(body)) } catch (e) { return send(400, { ok: false, error: String(e?.message || e) }) }
        }
        if (action === 'debug_state') {
          const m = resolve()
          if (!m) return send(400, { ok: false, error: 'no meeting' })
          // Dev-only diagnostic (private token required): internal runtime fields, never transcript/inbox contents.
          const { transcript, ...rest } = m
          return send(200, { ok: true, meeting: JSON.parse(JSON.stringify(rest)) })
        }
        if (action === 'debug_sessions') {
          try {
            const sc = ctx.sessionController || (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined)
            const res = await sc.list({}, AbortSignal.timeout(4000))
            return send(200, { ok: true, sessions: res })
          } catch (e) { return send(500, { ok: false, error: String(e?.message || e) }) }
        }
        if (action === 'meetings') return send(200, { ok: true, meetings: [...S.meetings.values()].map(meetingView), locks: Object.fromEntries(S.locks), waitQueue: [...S.waitQueue] })
        if (action === 'state') {
          const m = resolve()
          if (!m) return send(200, { ok: true, meeting: null, meetings: [] })
          return send(200, { ok: true, meeting: meetingView(m), unread: meetingView(m).unread, userInbox: m.userInbox, publicPool: m.publicPool, meetings: [...S.meetings.values()].map(meetingView) })
        }
        if (action === 'transcript') {
          const m = resolve()
          return send(200, { ok: true, transcript: m ? m.transcript : [] })
        }
        if (action === 'create') {
          let cfg
          if (q('config')) {
            try { cfg = JSON.parse(q('config')) } catch (e) { return send(400, { ok: false, error: 'invalid config JSON: ' + String(e?.message || e) }) }
          } else {
            const ms = (q('members') || '').split(',').map((s) => s.trim()).filter(Boolean)
            cfg = {
              title: q('title') || '未命名大会', goal: q('goal') || '', generalNotes: q('generalNotes') || '',
              stages: [{ key: 's1', goal: q('stageGoal') || '讨论', generalNotes: q('stageNotes') || '', hostSessionId: q('host') || null, members: ms, specialRequirements: q('specialRequirements') || q('special') || '' }],
              edges: [],
            }
          }
          if (!cfg || typeof cfg !== 'object') return send(400, { ok: false, error: 'config must be an object' })
          const stagesIn = Array.isArray(cfg.stages) ? cfg.stages : []
          if (stagesIn.length === 0) return send(400, { ok: false, error: '至少需要一个阶段' })
          const keyMap = new Map()
          const stages = []
          for (let i = 0; i < stagesIn.length; i++) {
            const s = stagesIn[i] || {}
            const key = s.key !== undefined ? String(s.key) : String(i)
            if (keyMap.has(key)) return send(400, { ok: false, error: '重复的阶段 key：' + key })
            const rawMembers = Array.isArray(s.members) ? s.members : []
            const memIds = []
            for (const it of rawMembers) {
              const sid = typeof it === 'string' ? it : (it && typeof it === 'object' ? it.sessionId : null)
              const note = it && typeof it === 'object' ? String(it.note || '') : ''
              if (!sid || typeof sid !== 'string') return send(400, { ok: false, error: '阶段成员格式错误（要 sessionId 字符串或 {sessionId,note}）' })
              if (memIds.includes(sid)) return send(400, { ok: false, error: `阶段 ${key} 成员重复：` + sid })
              memIds.push(sid)
            }
            if (memIds.length === 0) return send(400, { ok: false, error: `阶段 ${key} 至少要有 1 个成员` })
            const host = s.hostSessionId || s.host || null
            if (host && !memIds.includes(host)) return send(400, { ok: false, error: `阶段 ${key} 的主持人必须是该阶段成员` })
            const tlRaw = s.timeLimitMin !== undefined ? s.timeLimitMin : (s.timeLimitMinutes !== undefined ? s.timeLimitMinutes : s.timeLimit)
            const tlNum = Number(tlRaw)
            const tlUnset = tlRaw === undefined || tlRaw === null || String(tlRaw).trim() === ''
            if (!tlUnset && !isValidTimeLimitMin(tlNum)) return send(400, { ok: false, error: `阶段 ${key} 的时限预算必须是 ≥5 且为 5 的倍数的整数分钟（如 5、10、15…），或留空表示不限时` })
            const timeLimitMin = tlUnset ? null : tlNum
            const st = {
              id: uid('stg'), key, name: s.name || '',
              goal: s.goal || s.name || '讨论', generalNotes: s.generalNotes || '',
              hostSessionId: host,
              timeLimitMin,
              specialRequirements: normalizeSpecialRequirements(s.specialRequirements || ''),
              members: rawMembers.map((it) => ({ sessionId: typeof it === 'string' ? it : it.sessionId, note: typeof it === 'object' && it ? String(it.note || '') : '', mode: '', proxy: false })),
              state: 'NOT_STARTED', result: null, summary: '', partialReason: '', startedAt: null, endedAt: null, nonce: null,
              attempts: 0, skipped: false, skippedAt: null, skippedFromResult: null,
              reminder: { lastSentAt: 0, lastBand: 0, idleRemindedAt: 0 }, hostLastActivityAt: null,
            }
            keyMap.set(key, st.id)
            stages.push(st)
          }
          const edgesRaw = Array.isArray(cfg.edges) ? cfg.edges : []
          const edges = []
          for (const e of edgesRaw) {
            let a, b
            if (Array.isArray(e)) { a = e[0]; b = e[1] } else if (e && typeof e === 'object') { a = e.from; b = e.to } else if (typeof e === 'string' && e.includes('->')) { const p = e.split('->'); a = p[0]; b = p[1] }
            if (a === undefined || b === undefined) return send(400, { ok: false, error: 'edges 项格式应为 [fromKey,toKey] 或 {from,to}' })
            const fa = keyMap.get(String(a)), tb = keyMap.get(String(b))
            if (!fa || !tb) return send(400, { ok: false, error: `edge 引用了不存在的阶段：${a} -> ${b}` })
            if (fa === tb) return send(400, { ok: false, error: '阶段不能依赖自己' })
            if (!edges.some((x) => x.from === fa && x.to === tb)) edges.push({ from: fa, to: tb })
          }
          // cycle check (Kahn)
          {
            const indeg = new Map(stages.map((s) => [s.id, 0]))
            const adj = new Map(stages.map((s) => [s.id, []]))
            for (const e of edges) { adj.get(e.from).push(e.to); indeg.set(e.to, indeg.get(e.to) + 1) }
            const queue = stages.filter((s) => indeg.get(s.id) === 0).map((s) => s.id)
            let seen = 0
            while (queue.length) {
              const cur = queue.shift(); seen += 1
              for (const nx of adj.get(cur)) { indeg.set(nx, indeg.get(nx) - 1); if (indeg.get(nx) === 0) queue.push(nx) }
            }
            if (seen !== stages.length) return send(400, { ok: false, error: '阶段依赖成环，拒绝创建' })
          }
          // V1.4 / TC-44: validate parallel-stage membership before any session/lock side effects.
          {
            let parallelConflicts = []
            try { parallelConflicts = findParallelMemberConflicts(stages, edges) } catch (e) { return send(400, { ok: false, error: String(e?.message || e) }) }
            if (parallelConflicts.length) return send(400, { ok: false, error: formatParallelConflictError(parallelConflicts), conflicts: parallelConflicts })
          }
          const allIds = [...new Set(stages.flatMap((s) => s.members.map((x) => x.sessionId)))]
          const titles = {}
          for (const sid of allIds) {
            let t = ''
            try { const a = await ensureAgent(sid); t = await titleOfAgent(a) } catch { /* ignore */ }
            titles[sid] = t || ''
          }
          const boolOf = (v) => v === true || v === 1 || ['1', 'true', 'on', 'yes'].includes(String(v ?? '').toLowerCase())
          const poolOn = cfg.enable_public_pool !== undefined ? boolOf(cfg.enable_public_pool) : boolOf(q('enable_public_pool') || q('enablePublicPool'))
          let reminderOn = cfg.enable_public_pool_reminder !== undefined ? boolOf(cfg.enable_public_pool_reminder) : boolOf(q('enable_public_pool_reminder') || q('enablePublicPoolReminder'))
          if (!poolOn) reminderOn = false
          const reminderSecRaw = cfg.public_reminder_interval_sec !== undefined ? cfg.public_reminder_interval_sec : (cfg.publicReminderIntervalSec !== undefined ? cfg.publicReminderIntervalSec : (q('public_reminder_interval_sec') || q('publicReminderIntervalSec')))
          let publicReminderIntervalMs = PUBLIC_REMINDER_INTERVAL_MS
          if (reminderSecRaw !== undefined && reminderSecRaw !== null && String(reminderSecRaw).trim() !== '') {
            const sec = Number(reminderSecRaw)
            if (!Number.isInteger(sec) || sec < 1 || sec > 3600) return send(400, { ok: false, error: 'public_reminder_interval_sec 必须是 1–3600 的整数秒（默认 60）' })
            publicReminderIntervalMs = sec * 1000
          }
          const conflicts = allIds.filter((sid) => S.locks.has(sid)).map((sid) => ({ sessionId: sid, heldBy: S.locks.get(sid) }))
          const waiting = conflicts.length > 0
      const lastQueuedAt = S.waitQueue.reduce((mx, id) => Math.max(mx, Number(S.meetings.get(id)?.queuedAt) || 0), 0)
      const queuedAtValue = waiting ? Math.max(Date.now(), lastQueuedAt + 1) : null
      const m = {
            id: uid('mtg'), title: cfg.title || '未命名大会', goal: cfg.goal || '', generalNotes: cfg.generalNotes || '',
            state: waiting ? 'PAUSED' : 'DRAFT', pauseReason: waiting ? 'lock_conflict' : null, pauseStageId: null, pauseResult: null,
        lockConflicts: conflicts,
        createdAt: Date.now(), startedAt: null, closedAt: null, finishedByUser: false, stoppedByUser: false,
        pausedAt: null, queuedAt: queuedAtValue, recoveryIssues: [], networkHealth: {},
        enable_public_pool: poolOn, enable_public_pool_reminder: reminderOn, publicReminderIntervalMs,
        last_seen_public_message_id: {}, publicReminderPos: {},
        messages: {}, interjectState: {}, proxySeen: {}, publicSeenByStage: {},
        summarySent: {},
        stages, edges, titles, inbox: {}, publicPool: [], userInbox: [], transcript: [], generation: 0,
      }
      for (const sid of allIds) { if (!S.locks.has(sid)) S.locks.set(sid, m.id) }
      if (waiting) S.waitQueue.push(m.id)
          S.meetings.set(m.id, m)
          ensureDir(meetingDir(m.id))
          log(m, { type: 'created', meetingId: m.id })
          if (waiting) log(m, { type: 'lock-wait', conflicts, queuePosition: S.waitQueue.length })
          saveState(m)
          return send(200, { ok: true, meeting: meetingView(m) })
        }
        if (action === 'start') {
          const m = resolve()
          if (!m) return send(400, { ok: false, error: 'no meeting' })
          if (m.state === 'PAUSED' && m.pauseReason === 'lock_conflict') return send(400, { ok: false, error: 'state=PAUSED(lock_conflict)：正在等待被占用的会话锁，轮到时自动开始' })
          if (m.state !== 'DRAFT') return send(400, { ok: false, error: 'state=' + m.state })
          // Defensive re-check for restored legacy drafts that may bypass current create validation.
          {
            let parallelConflicts = []
            try { parallelConflicts = findParallelMemberConflicts(m.stages || [], m.edges || [], m.titles || {}) } catch (e) { return send(400, { ok: false, error: String(e?.message || e) }) }
            if (parallelConflicts.length) return send(400, { ok: false, error: formatParallelConflictError(parallelConflicts), conflicts: parallelConflicts })
          }
          const results = await beginMeeting(m)
          return send(200, { ok: true, meeting: meetingView(m), results })
        }
        if (action === 'pause' || action === 'resume') {
          const m = resolve()
          if (!m) return send(400, { ok: false, error: 'no meeting' })
          if (action === 'pause') {
            if (m.state !== 'ACTIVE') return send(400, { ok: false, error: 'state=' + m.state })
            m.generation = (m.generation || 0) + 1
            m.pausedAt = Date.now()
            const unreadSids = new Set()
            for (const st of m.stages) {
              if (st.state !== 'ACTIVE') continue
              for (const mem of st.members || []) if ((m.inbox[mem.sessionId] || []).length > 0) unreadSids.add(mem.sessionId)
            }
            for (const sid of unreadSids) {
              S.armed.add(sid)
              log(m, { type: 'doorbell-deferred', to: sid, reason: 'meeting-paused' })
            }
            m.state = 'PAUSED'; m.pauseReason = 'user'; m.pauseStageId = null; m.pauseResult = null
          } else {
            if (m.state !== 'PAUSED' || !['user', 'network_outage'].includes(m.pauseReason)) return send(400, { ok: false, error: 'pauseReason=' + (m.pauseReason || m.state) })
            m.generation = (m.generation || 0) + 1
            const pausedMs = m.pausedAt ? Math.max(0, Date.now() - m.pausedAt) : 0
            for (const st of m.stages) {
              if (st.state !== 'ACTIVE') continue
              if (st.startedAt) st.startedAt += pausedMs
              if (st.hostLastActivityAt) st.hostLastActivityAt += pausedMs
              if (st.reminder && st.reminder.lastSentAt) st.reminder.lastSentAt += pausedMs
            }
            m.pausedAt = null
            m.networkHealth = {}
            m.state = 'ACTIVE'; m.pauseReason = null
            const gen = m.generation
            // Stages whose in-flight announcement was cancelled by the pause get a fresh attempt on resume.
            for (const st of m.stages) {
              if (m.state !== 'ACTIVE' || (m.generation || 0) !== gen) break
              if (st.state === 'ACTIVE' && st.announcedNonce !== st.nonce) await startStage(m, st)
            }
            if (m.state === 'ACTIVE' && (m.generation || 0) === gen) {
              startReminder(m)
              startTimeTimer(m)
              await replayArmedDoorbells()
              saveState(m)
            }
          }
          log(m, { type: action })
          saveState(m)
          return send(200, { ok: true, meeting: meetingView(m) })
        }
        if (action === 'complete') {
          const m = resolve()
          if (!m) return send(400, { ok: false, error: 'no meeting' })
          if (m.state !== 'ACTIVE') return send(400, { ok: false, error: 'state=' + m.state })
          let st = null
          const stageParam = q('stage') || q('stageId') || ''
          if (stageParam) st = stageById(m, stageParam)
          else {
            const act = m.stages.filter((s) => s.state === 'ACTIVE')
            if (act.length === 1) st = act[0]
            else if (act.length > 1) return send(400, { ok: false, error: '有多个进行中阶段，请填 stage 指定' })
          }
          if (!st) return send(400, { ok: false, error: '找不到阶段或未指定' })
          if (st.state !== 'ACTIVE') return send(400, { ok: false, error: 'stage state=' + st.state })
          const result = q('result') || 'completed'
          if (!STAGE_RESULTS.includes(result)) return send(400, { ok: false, error: 'result 只能是 ' + STAGE_RESULTS.join('/') })
          const summary = q('summary') || ''
          if (!summary.trim()) return send(400, { ok: false, error: 'summary（阶段纪要）不能为空' })
          const partialReason = q('partialReason') || q('reason') || ''
          if (result === 'partial' && !partialReason.trim()) return send(400, { ok: false, error: 'result=partial 时 partialReason（为什么部分完成）不能为空' })
          const core = await completeStageCore(m, st, { result, summary, partialReason, via: 'ui' })
          if (core.kind === 'advanced') return send(200, { ok: true, meeting: meetingView(m), started: core.started })
          return send(200, { ok: true, meeting: meetingView(m), actionRequired: true })
        }
        if (action === 'reload_stage' || action === 'skip_stage' || action === 'finish_meeting') {
          const m = resolve()
          if (!m) return send(400, { ok: false, error: 'no meeting' })
          if (action === 'finish_meeting') {
            if (m.state === 'CLOSED' || m.state === 'CLOSING') return send(400, { ok: false, error: 'state=' + m.state })
            m.generation = (m.generation || 0) + 1
            const closedByFinish = []
            for (const st of m.stages) {
              if (st.state === 'NOT_STARTED') { st.state = 'SKIPPED'; st.skipped = true; st.skippedAt = Date.now(); st.result = 'skipped' }
              else if (st.state === 'ACTIVE') { st.state = 'STOPPED'; st.endedAt = Date.now(); st.result = 'abandoned'; st.summary = st.summary || '（用户提前收尾，无阶段纪要）'; closedByFinish.push(st) }
            }
            m.pauseReason = null; m.pauseStageId = null; m.pauseResult = null
            m.finishedByUser = true
            log(m, { type: 'finish-meeting' })
            const file = await finalizeMeeting(m)
            for (const st of closedByFinish) await notifyStageConclusion(m, st)
            return send(200, { ok: true, meeting: meetingView(m), file })
          }
          if (m.state !== 'PAUSED' || m.pauseReason !== 'stage_result') return send(400, { ok: false, error: 'not paused for stage result' })
          const targetId = q('stage') || q('stageId') || m.pauseStageId
          const st = stageById(m, targetId)
          if (!st) return send(400, { ok: false, error: 'stage not found' })
          if (st.state !== 'STOPPED') return send(400, { ok: false, error: 'stage state=' + st.state })
          if (action === 'reload_stage') {
            m.generation = (m.generation || 0) + 1
            // The old attempt's pending inbox items / public messages must not leak into the new attempt.
            for (const k of Object.keys(m.inbox || {})) {
              m.inbox[k] = (m.inbox[k] || []).filter((msg) => msg.stageId !== st.id)
            }
            if (Array.isArray(m.publicPool)) m.publicPool = m.publicPool.filter((msg) => msg.stageId !== st.id)
            m.interjectState = {}
            if (m.publicSeenByStage) {
              for (const k of Object.keys(m.publicSeenByStage)) if (String(k).startsWith(st.id + '|')) delete m.publicSeenByStage[k]
            }
            st.state = 'NOT_STARTED'; st.result = null; st.summary = ''; st.partialReason = ''; st.endedAt = null; st.nonce = null
            m.state = 'ACTIVE'; m.pauseReason = null; m.pauseStageId = null; m.pauseResult = null
            log(m, { type: 'stage-reload', stageId: st.id })
            const results = await startStage(m, st)
            saveState(m)
            return send(200, { ok: true, meeting: meetingView(m), results })
          }
          // skip_stage
          m.generation = (m.generation || 0) + 1
          st.skipped = true; st.skippedAt = Date.now(); st.skippedFromResult = st.result; st.result = 'skipped'; st.state = 'SKIPPED'
          st.summary = ''; st.partialReason = ''
          m.state = 'ACTIVE'; m.pauseReason = null; m.pauseStageId = null; m.pauseResult = null
          log(m, { type: 'stage-skipped', stageId: st.id, fromResult: st.skippedFromResult })
          const plan = planStageAdvance(m)
          await notifyStageConclusion(m, st, plan)
          const started = await advanceMeeting(m)
          if (m.state !== 'CLOSED') saveState(m)
          return send(200, { ok: true, meeting: meetingView(m), started })
        }
        if (action === 'stop') {
          const m = resolve()
          if (!m) return send(400, { ok: false, error: 'no meeting' })
          if (m.state === 'CLOSED' || m.state === 'CLOSING') return send(400, { ok: false, error: 'state=' + m.state })
          m.generation = (m.generation || 0) + 1
          const summary = q('summary') || ''
          const closedByStop = []
          for (const st of m.stages) {
            if (st.state === 'NOT_STARTED') { st.state = 'SKIPPED'; st.skipped = true; st.skippedAt = Date.now(); st.result = 'skipped' }
            else if (st.state === 'ACTIVE') { st.state = 'STOPPED'; st.endedAt = Date.now(); st.result = 'abandoned'; st.summary = summary || '（用户终止，无阶段纪要）'; closedByStop.push(st) }
          }
          m.pauseReason = null; m.pauseStageId = null; m.pauseResult = null
          m.stoppedByUser = true
          log(m, { type: 'stopped' })
          const file = await finalizeMeeting(m)
          for (const st of closedByStop) await notifyStageConclusion(m, st)
          return send(200, { ok: true, meeting: meetingView(m), file })
        }
        return send(404, { ok: false, error: 'unknown action' })
      } catch (e) {
        return send(500, { ok: false, error: String((e && e.stack) || e) })
      }
  }
  const routeDispose = webServer.register({ kind: 'exact', path: '/whalemeeting/api', auth: 'anonymous', handler: devApiHandler })
  disposers.push(routeDispose)
  async function callDev(action, params = {}) {
    let out = ''
    const res = { statusCode: 0, setHeader() {}, end(s) { out += s } }
    await devApiHandler({ method: 'POST', headers: { 'x-whalemeeting-token': DEV_TOKEN }, body: { do: action, ...params } }, res)
    try { return JSON.parse(out) } catch { return { ok: false, error: out || ('dev status ' + res.statusCode) } }
  }

  // ---------- authenticated UI API (same-origin, auth:'required', JSON POST) ----------
  function uiMessageRow(msg, m) {
    const from = msg.from || {}
    const fromName = from.sessionId === 'user' ? '用户' : (from.displayName || displayNameOf(m, from.sessionId))
    const rc = msg.recipients || []
    const to = rc.map((r) => r.sessionId === 'user' ? '用户' : (r.displayName || displayNameOf(m, r.sessionId))).join('、') || '—'
    const tracks = msg.tracks ? Object.values(msg.tracks) : []
    let state = msg.uiState || (tracks.some((t) => t && t.deliveredAt) ? 'DELIVERED' : 'QUEUED')
    let ack = 'UNCONFIRMED'
    if (tracks.some((t) => t && t.respondedAt)) ack = 'RESPONDED'
    else if (tracks.some((t) => t && t.deliveredAt)) ack = 'ACKNOWLEDGED'
    return {
      id: msg.id, stageId: msg.stageId || '', from: fromName, to, toSessionId: rc.map((r) => r.sessionId).join(','),
      visibility: msg.visibility || 'private', preview: msg.body || '', body: msg.body || '', state, ack,
      fromUser: from.sessionId === 'user', ts: msg.sentAt || 0, attempt: msg.attempt || 0,
    }
  }
  function uiMeetingOf(m) {
    const base = meetingView(m)
    const titles = m.titles || {}
    const memMap = new Map()
    for (const st of m.stages || []) {
      for (const mem of st.members || []) {
        if (!memMap.has(mem.sessionId)) memMap.set(mem.sessionId, { sessionId: mem.sessionId, title: titles[mem.sessionId] || shortSid(mem.sessionId), mode: mem.mode || 'standard', role: 'member', status: 'idle' })
        const cur = memMap.get(mem.sessionId)
        if (mem.mode) cur.mode = mem.mode
        if (st.hostSessionId === mem.sessionId) cur.role = 'host'
      }
    }
    const stages = (m.stages || []).map((st) => ({ ...viewStage(st), title: st.name || st.goal || '阶段', timeLimitMs: st.timeLimitMin ? Math.round(st.timeLimitMin * 60000) : null }))
    const messages = Object.values(m.messages || {}).sort((a, b) => (a.sentAt || 0) - (b.sentAt || 0)).map((msg) => uiMessageRow(msg, m))
    const userInbox = (m.userInbox || []).slice().sort((a, b) => (a.sentAt || 0) - (b.sentAt || 0)).map((msg) => ({
      id: msg.id, stageId: msg.stageId || null, fromTitle: msg.from?.displayName || displayNameOf(m, msg.from?.sessionId), fromSessionId: msg.from?.sessionId || '',
      ts: msg.sentAt || 0, visibility: msg.visibility || 'private', content: msg.body || '', body: msg.body || '',
    }))
    return { ...base, stages, members: [...memMap.values()], messages, userInbox, endedAt: m.closedAt || null }
  }
  function uiEventOf(m, ev, idx) {
    const type = String(ev.type || 'event')
    const msg = ev.message
    let text = ''
    if (type === 'message' && msg) {
      const fromName = msg.from?.displayName || msg.from?.sessionId || '?'
      const toNames = (msg.recipients || []).map((r) => r.displayName || r.sessionId).join('、') || '—'
      const body = String(msg.body || '').replace(/\s+/g, ' ').slice(0, 120)
      text = `${fromName} → ${toNames} [${msg.visibility === 'public' ? '公开' : '私密'}] ${body}`
    } else if (type === 'user-message' && ev.message) {
      const mm = ev.message
      text = `用户 → ${(mm.recipients || []).map((r) => r.displayName || r.sessionId).join('、')} [${mm.delivery === 'steer' ? '插话' : '排队'}] ${String(mm.body || '').replace(/\s+/g, ' ').slice(0, 120)}`
    } else if (type === 'stage-start') text = `阶段启动 ${ev.stageId || ''}（第 ${ev.attempt || 1} 次）`
    else if (type === 'stage-announcement') text = `阶段公告 ${ev.stageId || ''}：成功 ${(ev.results || []).filter((x) => x.sent).length}/${(ev.results || []).length}`
    else if (type === 'delivered') text = `送达 ${ev.sessionId || ''}：${(ev.messageIds || []).length} 条，剩余 ${ev.remaining ?? 0}`
    else if (type === 'doorbell' || type === 'doorbell-armed' || type === 'doorbell-skip') text = `${type} → ${ev.to || ''}${ev.reason ? '（' + ev.reason + '）' : ''}`
    else if (type === 'stage-complete') text = `阶段 ${ev.stageId || ''} 结果：${ev.result || ''}`
    else if (type === 'auto-pause') text = `自动暂停：阶段 ${ev.stageId || ''} 返回 ${ev.result || ''}`
    else if (type === 'stage-reload') text = `用户重载阶段 ${ev.stageId || ''}`
    else if (type === 'stage-skipped') text = `用户跳过阶段 ${ev.stageId || ''}（原结果 ${ev.fromResult || ''}）`
    else if (type === 'closing') text = '进入收尾（CLOSING）'
    else if (type === 'closed') text = '已关闭并生成结算纪要'
    else if (type === 'meeting-start') text = '大会启动：' + (ev.stageIds || []).join('、')
    else if (type === 'lock-wait') text = `锁冲突，进入等待队列：${(ev.conflicts || []).map((c) => c.sessionId + '←' + c.heldBy).join('、')}`
    else if (type === 'lock-promoted') text = '等待的锁已凑齐，大会自动启动'
    else if (type === 'stopped') text = '用户紧急停止大会'
    else if (type === 'finish-meeting') text = '用户提前收尾大会'
    else if (type === 'public-reminder') text = `公开池提醒 → ${ev.to || ''}：${ev.count} 条`
    else if (type === 'time-reminder') text = `时限提醒 → 主持人：档位 ${ev.band ?? ''}（${Math.round((ev.ratio || 0) * 100)}%）`
    else if (type === 'host-idle-reminder') text = `主持人闲置提醒 → 主持人（闲置 ${Math.round((ev.idleMs || 0) / 1000)}s）`
    else if (type === 'interject') text = `插话 ${ev.from || ''} → ${ev.to || ''}`
    else if (type === 'interject-failed') text = `插话失败 ${ev.from || ''} → ${ev.to || ''}：${ev.error || ''}`
    else if (type === 'proxy-sent') text = `proxy 发送 ${ev.from || ''} → ${(ev.to || []).join('、')} [${ev.visibility || ''}]`
    else if (type === 'proxy-interjected') text = `proxy 插话 ${ev.from || ''} → ${ev.to || ''}`
    else {
      const parts = []
      for (const k of ['to', 'sessionId', 'stageId', 'from', 'error', 'reason', 'code', 'count', 'index', 'via']) if (ev[k] !== undefined && typeof ev[k] !== 'object') parts.push(`${k}=${ev[k]}`)
      text = type + (parts.length ? ' · ' + parts.join(' ') : '')
    }
    const errorLike = /error|reject|failed|invalid/i.test(type)
    const warnLike = /auto-pause|skipped|pause|stopped|finish|settlement|locked?|duplicate|skip/i.test(type)
    return {
      id: `${m.id}-ev-${idx}`, ts: Date.parse(ev.at) || Date.now(), meetingId: m.id, stageId: ev.stageId || (ev.message && ev.message.stageId) || null,
      kind: errorLike ? 'error' : (warnLike ? 'warn' : 'info'), severe: type === 'settlement-error' || type === 'doorbell-error' || type === 'proxy-error', type, text,
    }
  }
  function uiHistoryFromDisk() {
    const root = join(DATA_ROOT, 'meetings')
    const out = []
    let names = []
    try { names = readdirSync(root) } catch { return out }
    for (const name of names) {
      try {
        const dir = join(root, name)
        const metaPath = join(dir, 'meta.json')
        if (!existsSync(metaPath)) continue
        const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
        if (meta.state && meta.state !== 'CLOSED') continue
        const mf = join(dir, 'minutes.md')
        const tf = join(dir, 'transcript.jsonl')
        const minutes = existsSync(mf) ? readFileSync(mf, 'utf8') : ''
        const tSize = existsSync(tf) ? statSync(tf).size : 0
        const mSize = existsSync(mf) ? statSync(mf).size : 0
        const metaSize = statSync(metaPath).size
        out.push({
          id: meta.id || name, title: meta.title || '(未命名大会)', goal: meta.goal || '', state: meta.state || 'CLOSED',
        createdAt: meta.createdAt || null, startedAt: meta.startedAt || meta.createdAt || null, endedAt: meta.closedAt || statSync(metaPath).mtimeMs || null,
        closedAt: meta.closedAt || null,
          result: (meta.stoppedByUser || meta.finishedByUser) ? '已停止' : '已完成',
          sizeBytes: tSize + mSize + metaSize,
          enable_public_pool: meta.enable_public_pool === true, enable_public_pool_reminder: meta.enable_public_pool_reminder === true,
          transcript: existsSync(tf) ? { name: 'transcript.jsonl', path: 'meetings/' + name + '/transcript.jsonl', sizeBytes: tSize } : null,
          minutes,
        })
      } catch { /* skip unreadable history entry */ }
    }
    out.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
    return out
  }
  async function uiCandidates() {
    let items = []
    try {
      const sc = ctx.sessionController || (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined)
      const res = await sc.list({}, AbortSignal.timeout(4000))
      items = Array.isArray(res?.items) ? res.items : []
    } catch { items = [] }
    let hidden = 0
    let hiddenBlank = 0
    const list = []
    for (const it of items) {
      if (it.origin === 'subagent') { hidden += 1; continue }
      if (it.blank === true) { hiddenBlank += 1; continue }
      const sid = it.sessionId
      if (!sid) continue
      const vals = it.projections?.values || {}
      const pv = vals.title ?? vals.sessionTitle ?? vals.agentTitle
      const title = (typeof pv === 'string' ? pv : (pv && typeof pv === 'object' ? (pv.title || '') : '')) || it.title || shortSid(sid)
      let mode = it.agentPreset || vals.agentPreset || ''
      if (!mode && vals.preset) mode = typeof vals.preset === 'string' ? vals.preset : (vals.preset.id || vals.preset.name || '')
      const holder = S.locks.get(sid)
      let occupiedBy = null
      if (holder) {
        const hm = S.meetings.get(holder)
        let htitle = hm ? hm.title : ''
        if (!htitle) { try { htitle = JSON.parse(readFileSync(join(DATA_ROOT, 'meetings', holder, 'meta.json'), 'utf8')).title || '' } catch { /* ignore */ } }
        occupiedBy = '「' + (htitle || holder) + '」'
      }
      list.push({ sessionId: sid, title, mode: mode || 'standard', occupiedBy })
    }
    return { list, hiddenSubagents: hidden, hiddenBlank }
  }
  async function applyMemberStatuses(meetings) {
    const sids = new Set()
    for (const m of meetings) for (const mm of m.members || []) if (mm.sessionId) sids.add(mm.sessionId)
    if (sids.size === 0) return
    const sc = ctx.sessionController || (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined)
    if (!sc) return
    let listMap = null
    try {
      const res = typeof sc.list === 'function' ? await sc.list({}, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(2000) : undefined) : null
      const arr = res && Array.isArray(res.items) ? res.items : (Array.isArray(res) ? res : [])
      listMap = new Map(arr.map((it) => [it.sessionId, it]))
    } catch { listMap = null }
    const stateMap = new Map()
    if (sc && typeof sc.state === 'function') {
      await Promise.all([...sids].map(async (sid) => {
        try {
          const st = await sc.state({ sessionId: sid }, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(1500) : undefined)
          if (st && typeof st === 'object') stateMap.set(sid, st)
        } catch { /* state unavailable/not found; fall back below */ }
      }))
    }
    for (const m of meetings) {
      const closed = m.state === 'CLOSED'
      for (const mm of m.members || []) {
        if (closed) { mm.status = 'done'; mm.pendingInput = []; continue }
        if (!mm.sessionId) { mm.status = 'stale'; mm.pendingInput = []; continue }
        const item = listMap ? listMap.get(mm.sessionId) : null
        if (listMap && !item) { mm.status = 'stale'; mm.pendingInput = []; mm.statusReason = 'session-not-found'; continue }
        const st = stateMap.get(mm.sessionId) || null
        const pending = Array.isArray(st?.pendingInput) ? st.pendingInput.slice() : []
        const running = st && typeof st.running === 'boolean' ? st.running : !!(item && item.running === true)
        let status = 'idle'
        if (pending.includes('approval')) status = 'waiting_approval'
        else if (pending.length > 0) status = 'waiting_user'
        else if (running) status = 'running'
        mm.status = status
        mm.pendingInput = pending
        delete mm.statusReason
      }
    }
  }
  async function uiSnapshot() {
    const candidates = await uiCandidates()
    const meetings = []
    const events = []
    for (const m of S.meetings.values()) {
      meetings.push(uiMeetingOf(m))
      const start = Math.max(0, (m.transcript || []).length - 600)
      for (let i = start; i < (m.transcript || []).length; i++) events.push(uiEventOf(m, m.transcript[i], i))
    }
    await applyMemberStatuses(meetings)
    events.sort((a, b) => a.ts - b.ts)
    const history = uiHistoryFromDisk()
    const transcriptBytes = history.reduce((sum, h) => sum + (h.transcript ? h.transcript.sizeBytes : 0), 0)
    const transcriptRetention = {
      mode: TRANSCRIPT_RETENTION_MODE, days: TRANSCRIPT_RETENTION_MODE === 'days' ? TRANSCRIPT_RETENTION_DAYS : null,
      maxBytes: TRANSCRIPT_MAX_BYTES, totalBytes: transcriptBytes,
      overLimit: TRANSCRIPT_MAX_BYTES > 0 && transcriptBytes > TRANSCRIPT_MAX_BYTES,
      lastCleanup: S.cleanupReport || null,
    }
    return { ok: true, version: PLUGIN_VERSION, now: Date.now(), candidates, meetings, history, events, locks: Object.fromEntries(S.locks), waitQueue: [...S.waitQueue], transcriptRetention }
  }
  function userTextMessage(text) { return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } }
  // UI 用户消息走插件转达：发送方标记为 user，与会议工具消息共用 inbox/门铃/conference_wait 与 tracks 状态。
  // queue: 进收件人 inbox + 插件门铃 → 对方 conference_wait 取回时写 deliveredAt；interrupt: 插件 steer 直接送达并写 deliveredAt。
  // 送达后对方在阶段内发任何消息 → markRespondedByActivity 写 respondedAt。
  async function sendUserNative(m, stage, toSid, body, visibility, delivery) {
    if (!memberOfStage(stage, toSid)) throw new Error(`阶段 ${stage.id} 中没有成员 ${toSid}`)
    const stageTitle = stage.name || stage.goal || stage.id
    const message = {
      id: uid('msg'), meetingId: m.id, stageId: stage.id, attempt: stage.attempts || 0,
      from: { sessionId: 'user', displayName: '用户', role: 'user' },
      recipients: [{ sessionId: toSid, displayName: displayNameOf(m, toSid) }],
      visibility, body, sentAt: Date.now(), via: 'ui-user', fromUser: true, delivery, tracks: {},
    }
    if (!m.messages) m.messages = {}
    m.messages[message.id] = message
    log(m, { type: 'message', message })
    if (visibility === 'public') {
      m.publicPool.push(message)
      markPublicHandled(m, stage.id, toSid, message)
    }
    if (memberOfStage(stage, toSid)?.proxy) {
      await deliverProxyInbound(m, stage, message, toSid)
      saveState(m)
      if (visibility === 'public' && m.enable_public_pool) { try { void publicReminderTick(m.id).catch(() => {}) } catch { /* ignore */ } }
      return message
    }
    try {
      const a = await ensureAgent(toSid)
      if (delivery === 'steer') {
        const text = `【鲸鱼娘大会·插话】来自本机用户 的插话（阶段「${stageTitle}」，${stage.id}）：\n${body}\n——以上是用户直接插给你的内容，已随本条消息送达，不需要调用 conference_wait 获取。`
        a.steer(msgText(text))
        message.tracks[toSid] = { deliveredAt: Date.now() }
        log(m, { type: 'user-interject', messageId: message.id, from: 'user', to: toSid, stageId: stage.id })
      } else {
        if (!Array.isArray(m.inbox[toSid])) m.inbox[toSid] = []
        if (!m.inbox[toSid].some((x) => x.id === message.id)) m.inbox[toSid].push(message)
        if (await syncSessionBusy(toSid)) {
          S.armed.add(toSid)
          log(m, { type: 'doorbell-armed', to: toSid, messageId: message.id })
        } else {
          try {
            a.followup(msgText('【鲸鱼娘大会】有给你的新消息，请调用 conference_wait 查收。'))
            S.armed.delete(toSid)
            log(m, { type: 'doorbell', to: toSid, messageId: message.id })
          } catch (e) {
            S.armed.add(toSid)
            log(m, { type: 'doorbell-error', to: toSid, messageId: message.id, error: String(e?.message || e) })
          }
        }
      }
    } catch (e) {
      message.uiState = 'FAILED'
      message.error = String(e?.message || e)
      log(m, { type: 'user-message-error', messageId: message.id, to: toSid, error: message.error })
      saveState(m)
      throw new Error('发送给 ' + displayNameOf(m, toSid) + ' 失败：' + message.error)
    }
    saveState(m)
    if (visibility === 'public' && m.enable_public_pool) { try { void publicReminderTick(m.id).catch(() => {}) } catch { /* ignore */ } }
    return message
  }
  async function handleSendUserMessage(body) {
    const m = S.meetings.get(String(body.meeting || body.meetingId || ''))
    if (!m) throw new Error('meeting not found')
    if (m.state !== 'ACTIVE') throw new Error(`当前大会状态为 ${m.state}，不能发送消息。`)
    const stage = stageById(m, String(body.stage || body.stageId || ''))
    if (!stage || stage.state !== 'ACTIVE') throw new Error('阶段不是进行中。')
    let ids = []
    const raw = body.recipients
    if (raw === 'all') ids = stage.members.map((x) => x.sessionId)
    else if (typeof raw === 'string') ids = [raw]
    else if (Array.isArray(raw)) ids = raw.map((x) => typeof x === 'string' ? x : (x && x.sessionId))
    ids = [...new Set(ids.filter((id) => id && id !== 'user'))]
    if (!ids.length) throw new Error('请至少选择 1 位接收人。')
    for (const id of ids) if (!memberOfStage(stage, id)) throw new Error(`阶段 ${stage.id} 中没有成员 ${id}`)
    const visibility = body.visibility === 'public' ? 'public' : 'private'
    if (visibility === 'public' && !m.enable_public_pool) throw new Error('本会未启用公开池，仅可私密发送。')
    const delivery = (body.delivery === 'steer' || body.delivery === 'interrupt') ? 'steer' : 'queue'
    const text = String(body.body ?? '')
    if (!text.trim()) throw new Error('请填写消息内容。')
    const sent = []
    for (const id of ids) sent.push(await sendUserNative(m, stage, id, text, visibility, delivery))
    return { ok: true, sent: sent.map((x) => x.id) }
  }
  async function handleReplyUserInbox(body) {
    const m = S.meetings.get(String(body.meeting || body.meetingId || ''))
    if (!m) throw new Error('meeting not found')
    if (m.state !== 'ACTIVE') throw new Error(`当前大会状态为 ${m.state}，不能答复待阅。`)
    const idx = (m.userInbox || []).findIndex((x) => x.id === body.inboxId)
    if (idx < 0) throw new Error('该待阅不存在或已被回复。')
    const item = m.userInbox[idx]
    const stage = stageById(m, item.stageId || body.stage || body.stageId || '')
    if (!stage || stage.state !== 'ACTIVE') throw new Error('原待阅所属阶段不在进行中，无法答复。')
    const toSid = item.from && item.from.sessionId
    const visibility = (item.visibility === 'public' && m.enable_public_pool) ? 'public' : 'private'
    const delivery = (body.delivery === 'steer' || body.delivery === 'interrupt') ? 'steer' : 'queue'
    const text = String(body.body ?? '')
    if (!text.trim()) throw new Error('请填写答复内容。')
    const msg = await sendUserNative(m, stage, toSid, text, visibility, delivery)
    const now = Date.now()
    if (!item.tracks) item.tracks = {}
    const utr = item.tracks.user || (item.tracks.user = {})
    if (!utr.deliveredAt) utr.deliveredAt = item.sentAt || now
    utr.respondedAt = now
    m.userInbox.splice(idx, 1)
    log(m, { type: 'user-inbox-replied', inboxId: item.id, replyId: msg.id, to: toSid })
    saveState(m)
    return { ok: true, messageId: msg.id }
  }
  async function handleAckUserInbox(body) {
    const m = S.meetings.get(String(body.meeting || body.meetingId || ''))
    if (!m) throw new Error('meeting not found')
    if (m.state !== 'ACTIVE') throw new Error(`当前大会状态为 ${m.state}，不能处理待阅。`)
    const idx = (m.userInbox || []).findIndex((x) => x.id === body.inboxId)
    if (idx < 0) throw new Error('该待阅不存在或已被处理。')
    const item = m.userInbox[idx]
    const stage = stageById(m, item.stageId || body.stage || body.stageId || '')
    if (!stage || stage.state !== 'ACTIVE') throw new Error('原待阅所属阶段不在进行中，无法发送知悉回执。')
    const toSid = item.from && item.from.sessionId
    if (!toSid || toSid === 'user' || !memberOfStage(stage, toSid)) throw new Error('原发送方不在该阶段。')
    const flat = String(item.body || '').replace(/\s+/g, ' ').trim()
    const chars = Array.from(flat)
    const preview = chars.length > 40 ? chars.slice(0, 40).join('') + '…' : flat
    const quoted = preview ? `「${preview}」` : ''
    const text = `用户已知悉你发来的消息${quoted}。无需使用大会消息工具答复本条。`
    const msg = await sendUserNative(m, stage, toSid, text, 'private', 'queue')
    const now = Date.now()
    if (!item.tracks) item.tracks = {}
    const utr = item.tracks.user || (item.tracks.user = {})
    if (!utr.deliveredAt) utr.deliveredAt = item.sentAt || now
    utr.respondedAt = now
    utr.acknowledgedAt = now
    item.acknowledgedAt = now
    m.userInbox.splice(idx, 1)
    log(m, { type: 'user-inbox-acknowledged', inboxId: item.id, ackMessageId: msg.id, to: toSid })
    saveState(m)
    return { ok: true, messageId: msg.id }
  }
  async function handleRetryRecovery(body) {
    const m = S.meetings.get(String(body.meeting || body.meetingId || ''))
    if (!m) throw new Error('meeting not found')
    if (!(m.state === 'PAUSED' && m.pauseReason === 'recovery_check')) throw new Error('该大会当前不是恢复待检查状态。')
    const orig = m._recoveryOriginal
    if (!orig) throw new Error('缺少待检查前的状态记录，无法重试；请紧急停止。')
    const issues = []
    let sessions = null
    try {
      const sc = ctx.sessionController || (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined)
      if (!sc || typeof sc.list !== 'function') throw new Error('sessionController.list unavailable')
      const res = await sc.list({}, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined)
      const arr = res && Array.isArray(res.items) ? res.items : (Array.isArray(res) ? res : [])
      sessions = new Map(arr.map((it) => [it.sessionId, it]))
    } catch (e) { issues.push('session-list-failed:' + String(e?.message || e)) }
    if (sessions) for (const sid of allMemberIds(m)) if (!sessions.has(sid)) issues.push('missing-session:' + sid)
    if (orig.state !== 'PAUSED' || orig.pauseReason !== 'lock_conflict') {
      for (const sid of allMemberIds(m)) {
        for (const other of S.meetings.values()) {
          if (other.id === m.id || other.state === 'CLOSED' || other.state === 'CLOSING') continue
          if (other.state === 'PAUSED' && other.pauseReason === 'lock_conflict') continue
          if (allMemberIds(other).includes(sid)) issues.push('duplicate-session:' + sid)
        }
      }
    }
    if (issues.length) {
      const transient = (x) => x.startsWith('missing-session:') || x.startsWith('session-list-failed:') || x.startsWith('duplicate-session:')
      m.recoveryIssues = Array.from(new Set([...(m.recoveryIssues || []).filter((x) => !transient(x)), ...issues]))
      throw new Error('仍无法对账：' + Array.from(new Set(issues)).join('；'))
    }
    m.state = orig.state; m.pauseReason = orig.pauseReason; m.pauseStageId = orig.pauseStageId; m.pauseResult = orig.pauseResult; m.pausedAt = orig.pausedAt
    m.recoveryIssues = []
    delete m._recoveryOriginal
    for (const sid of allMemberIds(m)) if (!S.locks.has(sid)) S.locks.set(sid, m.id)
    if (m.state === 'ACTIVE') {
      const now = Date.now()
      const downMs = Math.max(0, now - (Number(m._recoverySavedAt) || now))
      for (const st of m.stages) if (st.state === 'ACTIVE') {
        if (st.startedAt) st.startedAt += downMs
        if (st.hostLastActivityAt) st.hostLastActivityAt += downMs
        if (st.reminder && st.reminder.lastSentAt) st.reminder.lastSentAt += downMs
      }
      m.generation = (m.generation || 0) + 1
      log(m, { type: 'recovery-restored', from: 'state.json', recoveredState: 'ACTIVE', downMs, retried: true })
      for (const st of m.stages) if (st.state === 'ACTIVE' && !(st.announcedNonce && st.announcedNonce === st.nonce)) { try { await startStage(m, st) } catch { /* ignore */ } }
      if (m.state === 'ACTIVE') { startReminder(m); startTimeTimer(m) }
      for (const sid of allMemberIds(m)) if ((m.inbox[sid] || []).length > 0) S.armed.add(sid)
    } else if (m.state === 'PAUSED' && m.pauseReason === 'lock_conflict') {
      m.lockConflicts = lockConflictsOf(m)
      if (!S.waitQueue.includes(m.id)) {
        S.waitQueue.push(m.id)
        S.waitQueue.sort((a, b) => (Number(S.meetings.get(a)?.queuedAt) || 0) - (Number(S.meetings.get(b)?.queuedAt) || 0))
      }
      log(m, { type: 'recovery-restored', from: 'state.json', recoveredState: m.state, pauseReason: m.pauseReason, downMs: 0, retried: true })
    } else {
      log(m, { type: 'recovery-restored', from: 'state.json', recoveredState: m.state, pauseReason: m.pauseReason || null, downMs: 0, retried: true })
    }
    delete m._recoverySavedAt
    saveState(m)
    try { await promoteWaiting() } catch { /* ignore */ }
    try { await replayArmedDoorbells() } catch { /* ignore */ }
    return { ok: true, meetingId: m.id, state: m.state, pauseReason: m.pauseReason || null }
  }
  async function handleSetStageTimeLimit(body) {
    const m = S.meetings.get(String(body.meeting || body.meetingId || ''))
    if (!m) throw new Error('meeting not found')
    if (!(m.state === 'PAUSED' && m.pauseReason === 'user')) throw new Error('只能在用户暂停大会时设置阶段时限（请先点暂停）。')
    const st = stageById(m, String(body.stage || body.stageId || ''))
    if (!st) throw new Error('stage not found')
    if (st.state !== 'ACTIVE') throw new Error('只能给进行中的阶段设置时限。')
    const raw = body.timeLimitMin !== undefined ? body.timeLimitMin : body.timeLimit
    const v = Number(raw)
    if (!isValidTimeLimitMin(v)) throw new Error('时限预算必须是 ≥5 且为 5 的倍数的整数分钟（如 5、10、15…）。')
    const prev = st.timeLimitMin ?? null
    st.timeLimitMin = v
    if (!st.reminder) st.reminder = { lastSentAt: 0, lastBand: 0, idleRemindedAt: 0 }
    const now = m.pausedAt || Date.now()
    const elapsedMs = Math.max(0, now - (st.startedAt || now))
    const limitMs = v * 60000
    const ratio = elapsedMs / limitMs
    const band = Math.max(0, Math.floor(ratio * 10 + 1e-9) / 10)
    // Align the reminder cursor to the current band: missed bands before this point are intentionally NOT sent later.
    st.reminder.lastBand = band
    log(m, { type: 'stage-time-limit-set', stageId: st.id, previousTimeLimitMin: prev, timeLimitMin: v, elapsedMs, ratio, band })
    saveState(m)
    return { ok: true, stageId: st.id, timeLimitMin: v, previousTimeLimitMin: prev, elapsedMs, limitMs, ratio, band }
  }
  function deleteTranscriptForMeeting(id, reason) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) return false
    const dir = join(DATA_ROOT, 'meetings', id)
    const metaPath = join(dir, 'meta.json')
    if (!existsSync(metaPath)) return false
    let meta
    try { meta = JSON.parse(readFileSync(metaPath, 'utf8')) } catch { return false }
    if (meta.state && meta.state !== 'CLOSED') return false
    const live = S.meetings.get(id)
    if (live && live.state !== 'CLOSED') return false
    const tp = join(dir, 'transcript.jsonl')
    if (!existsSync(tp)) return false
    try { rmSync(tp, { force: true }) } catch { return false }
    return true
  }
  function scheduleTranscriptCleanup(id) {
    if (TRANSCRIPT_RETENTION_MS === null) return
    if (TRANSCRIPT_RETENTION_MS > 2147483000) return // rely on periodic sweep for very long retention
    try {
      const old = S.cleanupTimers.get(id)
      if (old) { try { clearTimeout(old) } catch { /* ignore */ } S.cleanupTimers.delete(id) }
      const delay = TRANSCRIPT_RETENTION_MS === 0 ? 0 : TRANSCRIPT_RETENTION_MS + 50
      const timer = setTimeout(() => {
        S.cleanupTimers.delete(id)
        if (disposed) return
        const ok = deleteTranscriptForMeeting(id, TRANSCRIPT_RETENTION_MODE === 'immediate' ? 'immediate-after-close' : 'retention-expired')
        if (ok) S.cleanupReport = { at: new Date().toISOString(), reason: 'timer', deleted: [id] }
      }, delay)
      if (timer && typeof timer.unref === 'function') timer.unref()
      S.cleanupTimers.set(id, timer)
    } catch { /* ignore */ }
  }
  function pruneExpiredTranscripts(reason) {
    const res = { at: new Date().toISOString(), reason: reason || 'sweep', deleted: [], checked: 0 }
    if (TRANSCRIPT_RETENTION_MS === null) { S.cleanupReport = res; return res }
    const root = join(DATA_ROOT, 'meetings')
    if (!existsSync(root)) { S.cleanupReport = res; return res }
    let dirs = []
    try { dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) } catch { S.cleanupReport = res; return res }
    const now = Date.now()
    for (const id of dirs) {
      try {
        const dir = join(root, id)
        const mp = join(dir, 'meta.json'); const tp = join(dir, 'transcript.jsonl')
        if (!existsSync(mp) || !existsSync(tp)) continue
        const meta = JSON.parse(readFileSync(mp, 'utf8'))
        if (meta.state && meta.state !== 'CLOSED') continue
        const live = S.meetings.get(id)
        if (live && live.state !== 'CLOSED') continue
        res.checked += 1
        const closedAt = Number(meta.closedAt || meta.endedAt || 0) || statSync(mp).mtimeMs || 0
        if (TRANSCRIPT_RETENTION_MS === 0 || now - closedAt >= TRANSCRIPT_RETENTION_MS) {
          if (deleteTranscriptForMeeting(id, reason || 'sweep')) res.deleted.push(id)
        }
      } catch { /* skip unreadable history entry */ }
    }
    S.cleanupReport = res
    return res
  }
  function handleDeleteTranscripts(body) {
    const ids = Array.isArray(body.ids) ? body.ids : []
    const deleted = []
    for (const id of ids) {
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) continue
      const dir = join(DATA_ROOT, 'meetings', id)
      const metaPath = join(dir, 'meta.json')
      if (!existsSync(metaPath)) continue
      let meta
      try { meta = JSON.parse(readFileSync(metaPath, 'utf8')) } catch { continue }
      const live = S.meetings.get(id)
      if (live && live.state !== 'CLOSED') continue
      if (meta.state && meta.state !== 'CLOSED') continue
      const tp = join(dir, 'transcript.jsonl')
      if (existsSync(tp)) { rmSync(tp, { force: true }); deleted.push(id) }
    }
    return { ok: true, deleted }
  }
  // Purge whole-meeting soft-deleted entries from DATA_ROOT/.meetingtrash after the retention window.
  function pruneExpiredMeetingTrash(reason) {
    const res = { at: new Date().toISOString(), reason: reason || 'sweep', deleted: [], checked: 0, errors: [] }
    if (!existsSync(MEETING_TRASH_DIR)) { S.trashCleanupReport = res; return res }
    let entries = []
    try { entries = readdirSync(MEETING_TRASH_DIR, { withFileTypes: true }) } catch (e) {
      res.errors.push(String(e?.message || e))
      S.trashCleanupReport = res
      return res
    }
    const now = Date.now()
    for (const ent of entries) {
      const name = ent.name
      if (name.startsWith('.')) continue
      const full = join(MEETING_TRASH_DIR, name)
      try {
        res.checked += 1
        const mt = /__(\d+)$/.exec(name)
        let when = mt ? Number(mt[1]) : null
        if (when === null || !Number.isFinite(when)) {
          try { when = statSync(full).mtimeMs } catch { when = null }
        }
        if (when !== null && now - when >= TRASH_RETENTION_MS) {
          rmSync(full, { recursive: true, force: true })
          res.deleted.push(name)
        }
      } catch (e) { res.errors.push({ name, error: String(e?.message || e) }) }
    }
    S.trashCleanupReport = res
    return res
  }
  function handleDeleteMeetings(body) {
    const ids = Array.isArray(body.ids) ? body.ids : []
    const deleted = []
    const failed = []
    const seen = new Set()
    for (const rawId of ids) {
      if (typeof rawId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(rawId)) { failed.push({ id: String(rawId), error: 'invalid meeting id' }); continue }
      if (seen.has(rawId)) continue
      seen.add(rawId)
      const dir = join(DATA_ROOT, 'meetings', rawId)
      const metaPath = join(dir, 'meta.json')
      const liveNow = S.meetings.get(rawId)
      if (liveNow && liveNow.state !== 'CLOSED') {
        failed.push({ id: rawId, error: 'only CLOSED meetings can be deleted' })
        continue
      }
      if (!existsSync(metaPath)) { failed.push({ id: rawId, error: 'meeting not found' }); continue }
      let meta
      try { meta = JSON.parse(readFileSync(metaPath, 'utf8')) } catch { failed.push({ id: rawId, error: 'meta unreadable' }); continue }
      const live = S.meetings.get(rawId)
      if ((live && live.state !== 'CLOSED') || (meta.state && meta.state !== 'CLOSED')) {
        failed.push({ id: rawId, error: 'only CLOSED meetings can be deleted' })
        continue
      }
      try {
        mkdirSync(MEETING_TRASH_DIR, { recursive: true })
        let stamp = Date.now()
        let dest = join(MEETING_TRASH_DIR, `${rawId}__${stamp}`)
        while (existsSync(dest)) { stamp += 1; dest = join(MEETING_TRASH_DIR, `${rawId}__${stamp}`) }
        renameSync(dir, dest)
        if (live && live.state === 'CLOSED') S.meetings.delete(rawId)
        const ct = S.cleanupTimers.get(rawId)
        if (ct) { try { clearTimeout(ct) } catch { /* ignore */ } S.cleanupTimers.delete(rawId) }
        deleted.push(rawId)
      } catch (e) { failed.push({ id: rawId, error: String(e?.message || e) }) }
    }
    return { ok: true, deleted, failed }
  }
  async function handleUiAction(body) {
    if (recoveryPromise) await recoveryPromise
    const action = String(body.action || body.do || '')
    if (action === 'snapshot') return await uiSnapshot()
    if (action === 'create') {
      const cfg = body.config !== undefined ? body.config : {
        title: body.title, goal: body.goal, generalNotes: body.generalNotes, stages: body.stages, edges: body.edges,
        enable_public_pool: body.enable_public_pool, enable_public_pool_reminder: body.enable_public_pool_reminder,
      }
      return await callDev('create', { config: cfg })
    }
    if (['start', 'pause', 'resume', 'complete', 'reload_stage', 'skip_stage', 'finish_meeting', 'stop'].includes(action)) return await callDev(action, body)
    if (action === 'send_user_message') return await handleSendUserMessage(body)
    if (action === 'reply_user_inbox') return await handleReplyUserInbox(body)
    if (action === 'ack_user_inbox') return await handleAckUserInbox(body)
    if (action === 'set_stage_time_limit') return await handleSetStageTimeLimit(body)
    if (action === 'retry_recovery') return await handleRetryRecovery(body)
    if (action === 'delete_transcripts') return handleDeleteTranscripts(body)
    if (action === 'delete_meetings') return handleDeleteMeetings(body)
    if (action === 'debug_sessions') {
      try { const sc = ctx.sessionController || (typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined); const res = await sc.list({}, AbortSignal.timeout(4000)); return { ok: true, sessions: res } } catch (e) { return { ok: false, error: String(e?.message || e) } }
    }
    return { ok: false, error: 'unknown UI action: ' + action }
  }
  const uiRouteDispose = webServer.register({
    kind: 'exact', path: '/whalemeeting/ui', auth: 'required',
    handler: async (req, res, peer) => {
      const send = (status, obj) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(obj)) }
      try {
        if (String(req.method || '').toUpperCase() !== 'POST') return send(405, { ok: false, error: 'method not allowed' })
        const ct = String(req.headers?.['content-type'] || '').toLowerCase()
        if (!ct.includes('application/json')) return send(415, { ok: false, error: 'content-type must be application/json' })
        if (!peer || peer.principal?.kind !== 'owner') return send(403, { ok: false, error: 'forbidden' })
        const origin = req.headers?.origin
        const host = req.headers?.host
        if (origin && host) { try { if (new URL(origin).host !== host) return send(403, { ok: false, error: 'cross-origin forbidden' }) } catch { return send(403, { ok: false, error: 'bad origin' }) } }
        let body
        try { body = await readJsonBody(req) } catch (e) { return send(400, { ok: false, error: 'invalid JSON body: ' + String(e?.message || e) }) }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return send(400, { ok: false, error: 'JSON body must be an object' })
        const result = await handleUiAction(body)
        return send(result && result.ok === false ? 400 : 200, result)
      } catch (e) {
        return send(500, { ok: false, error: String((e && e.message) || e) })
      }
    },
  })
  disposers.push(uiRouteDispose)

  // ---------- session events ----------
  const offSessionEvent = ctx.on('session/event', (session, event) => {
    try {
      const sid = session?.id
      if (!sid) return
      if (event?.type === 'turn/start') {
        S.busy.add(sid); S.turnText.delete(sid); noteHostActivity(sid)
        try {
          const m = meetingOf(sid)
          if (m && m.state === 'ACTIVE' && allMemberIds(m).includes(sid)) {
            if (!m.networkHealth) m.networkHealth = {}
            m.networkHealth[sid] = { state: 'running', at: Date.now() }
          }
        } catch { /* ignore */ }
        return
      }
      if (event?.type === 'llm/retry' || event?.type === 'llm/retry-started') {
        // Scheduled/started retry is not a reply failure yet: never auto-pause while a session is retrying.
        try {
          const m = meetingOf(sid)
          if (m && m.state === 'ACTIVE' && allMemberIds(m).includes(sid)) {
            if (!m.networkHealth) m.networkHealth = {}
            m.networkHealth[sid] = { state: 'retrying', retry: event?.data?.retry ?? null, code: event?.data?.failure?.code || null, at: Date.now() }
          }
        } catch { /* ignore */ }
        return
      }
      if (event?.type === 'assistant/message') {
        try {
          const m = meetingOf(sid)
          const proxyMember = m && (m.state === 'ACTIVE' || (m.state === 'PAUSED' && m.pauseReason === 'user')) && m.stages.some((st) => st.state === 'ACTIVE' && memberOfStage(st, sid)?.proxy)
          if (proxyMember) {
            const t = assistantTextOf(event)
            if (t) {
              const arr = S.turnText.get(sid) || []
              const at = arr.findIndex((x) => x.seq === event.seq)
              if (at >= 0) arr[at] = { seq: event.seq, text: t }
              else arr.push({ seq: event.seq, text: t })
              S.turnText.set(sid, arr)
            }
          }
        } catch { /* ignore */ }
        return
      }
      if (event?.type !== 'turn/end') return
      S.busy.delete(sid)
      noteHostActivity(sid)
      try { observeTurnEndHealth(sid, event) } catch { /* ignore */ }
      void (async () => {
        try { await processProxyTurn(sid) } catch (e) {
          const m = meetingOf(sid)
          if (m) log(m, { type: 'proxy-error', sessionId: sid, error: String(e?.message || e) })
        }
      })()
      if (!S.armed.has(sid)) return
      const m = meetingOf(sid)
      if (!m) { S.armed.delete(sid); return }
      if (m.state !== 'ACTIVE') return // keep armed: resume / promotion replays it
      const unread = m.inbox[sid] || []
      if (unread.length === 0) { S.armed.delete(sid); log(m, { type: 'doorbell-skip', to: sid, reason: 'already-read-at-turn-end' }); return }
      setTimeout(() => { void ringDoorbell(sid, { afterTurnEnd: true }) }, 300)
    } catch { /* ignore */ }
  })
  disposers.push(offSessionEvent)
  const offTurnStopping = ctx.on('agent/turn-stopping', ({ agent } = {}) => {
    try {
      const sid = sidOf(agent)
      if (!sid || !agent) return
      void drainSoftSteer(sid, agent)
    } catch { /* ignore */ }
  })
  disposers.push(offTurnStopping)

  let disposed = false
  let heartbeatTimer = null
  let cleanupSweepTimer = null
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      disposed = true
      if (heartbeatTimer) { try { clearInterval(heartbeatTimer) } catch { /* ignore */ } heartbeatTimer = null }
      if (cleanupSweepTimer) { try { clearInterval(cleanupSweepTimer) } catch { /* ignore */ } cleanupSweepTimer = null }
      for (const t of S.cleanupTimers.values()) { try { clearTimeout(t) } catch { /* ignore */ } }
      S.cleanupTimers.clear()
      for (const d of disposers) { try { d?.() } catch { /* ignore */ } }
      for (const t of S.timers.values()) { try { clearInterval(t) } catch { /* ignore */ } }
      S.timers.clear()
      for (const t of S.timeTimers.values()) { try { clearInterval(t) } catch { /* ignore */ } }
      S.timeTimers.clear()
      S.softSteerQueue.clear()
      for (const h of S.handles.values()) { try { void h.dispose?.() } catch { /* ignore */ } }
    })
  }
  // Periodic checkpoint heartbeat keeps savedAt fresh for long quiet ACTIVE periods (not per event).
  heartbeatTimer = setInterval(() => {
    if (disposed || !S.recoveryDone) return
    for (const m of S.meetings.values()) {
      if (m.state === 'ACTIVE') { try { saveState(m) } catch { /* ignore */ } }
    }
  }, CHECKPOINT_HEARTBEAT_MS)
  try { if (heartbeatTimer && typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref() } catch { /* ignore */ }
  // Periodic transcript retention sweep (startup sweep runs after recovery).
  cleanupSweepTimer = setInterval(() => {
    if (disposed || !S.recoveryDone) return
    try { pruneExpiredTranscripts('sweep') } catch { /* ignore */ }
    try { pruneExpiredMeetingTrash('sweep') } catch { /* ignore */ }
  }, TRANSCRIPT_SWEEP_INTERVAL_MS)
  try { if (cleanupSweepTimer && typeof cleanupSweepTimer.unref === 'function') cleanupSweepTimer.unref() } catch { /* ignore */ }
  // Async startup recovery after tools/routes/listener are registered; handlers await this promise before acting.
  recoveryPromise = new Promise((resolve) => {
    setTimeout(() => {
      if (disposed) { resolve(); return }
      recoverFromDisk().then(() => resolve(), (e) => {
        S.recoveryReport = { at: new Date().toISOString(), restored: [], legacySkipped: [], errors: [{ error: String(e && e.stack ? e.stack : e) }], issues: [] }
        S.recoveryDone = true
        resolve()
      })
    }, 0)
  })
}
