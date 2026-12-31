// Shared offline test harness for dsh-whale-meeting host tests.
// No DSH process, no network, no GUI: simulates ctx/tools/sessionController against a temp data dir.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let applyPlugin = null

export async function createInstance({ dataDir = null, sessionIds = ['s-A', 's-B', 's-C'], presets = {}, states = {}, cold = [], resolveErrors = {} } = {}) {
  const dir = dataDir || mkdtempSync(join(tmpdir(), 'wm-test-'))
  process.env.WHALEMEETING_DATA_DIR = dir
  if (!applyPlugin) {
    const mod = await import('../../index.js')
    applyPlugin = mod.apply
  }
  const routes = new Map()
  const tools = new Map()
  const cleanups = []
  const eventHandlers = new Map()
  const box = {}
  const warm = new Set(sessionIds.filter((sid) => !cold.includes(sid)))
  const resolveCalls = []
  const bareResumeCalls = []
  for (const sid of sessionIds) {
    const cell = { msgs: [], steers: [], followups: [] }
    cell.agent = {
      session: { id: sid, header: { id: sid, agentPreset: presets[sid] || 'standard' } },
      ctx: { preset: presets[sid] || 'standard' },
      steer(m) { const t = contentText(m); cell.steers.push(t); cell.msgs.push(t) },
      followup(m) { const t = contentText(m); cell.followups.push(t); cell.msgs.push(t) },
    }
    box[sid] = cell
  }
  const stateOf = (sid) => ({ running: false, pendingInput: [], ...(states[sid] || {}) })
  for (const sid of sessionIds) if (!states[sid]) states[sid] = {}
  const ctx = {
    tools: { register(d) { tools.set(d.name, d); return () => { tools.delete(d.name) } } },
    agents: {
      get: (sid) => warm.has(sid) ? box[sid]?.agent : undefined,
      async resume(opts) {
        const sid = opts?.resumeSessionId || opts?.sessionId || ''
        bareResumeCalls.push(sid)
        warm.add(sid)
        return { agent: box[sid]?.agent }
      },
    },
    sessionController: {
      async list() { return { items: sessionIds.map((sid) => ({ sessionId: sid, running: !!stateOf(sid).running, blank: false, agentPreset: presets[sid] || 'standard', projections: { values: { title: sid } } })) } },
      async state({ sessionId }) { const s = stateOf(sessionId); return { running: !!s.running, pendingInput: Array.isArray(s.pendingInput) ? s.pendingInput.slice() : [] } },
      async resolveAgent(sid) {
        resolveCalls.push(sid)
        if (resolveErrors[sid]) return { error: resolveErrors[sid] }
        if (!box[sid]) return { error: new Error('session not found: ' + sid) }
        warm.add(sid)
        return { agent: box[sid].agent }
      },
    },
    webServer: { register(d) { routes.set(d.path, d); return () => { routes.delete(d.path) } } },
    get(n) {
      if (n === 'agentPresets') return { presetForSession: (session) => presets[session?.id] || 'standard' }
      if (n === 'sessionTitle') return { get: (s) => ({ title: s.id }) }
      return undefined
    },
    on(event, fn) { const arr = eventHandlers.get(event) || []; arr.push(fn); eventHandlers.set(event, arr); return () => { const a = eventHandlers.get(event) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) } },
    effect(fn) { const c = fn(); if (typeof c === 'function') cleanups.push(c) },
  }
  applyPlugin(ctx)
  async function raw(route, req, p) {
    let out = ''
    const res = { statusCode: 0, setHeader() {}, end(s) { out += s } }
    await route.handler(req, res, p)
    let parsed = null
    try { parsed = JSON.parse(out) } catch {}
    return { status: res.statusCode, ...(parsed || {}), raw: out }
  }
  const token = readFileSync(join(dir, 'dev-token.txt'), 'utf8')
  const dev = async (action, params = {}) => await raw(routes.get('/whalemeeting/api'), { method: 'POST', headers: { 'x-whalemeeting-token': token }, body: { do: action, ...params } }, undefined)
  const ui = async (action, params = {}) => await raw(routes.get('/whalemeeting/ui'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: { action, ...params } }, { principal: { kind: 'owner' } })
  async function callTool(name, sid, args = {}) {
    try {
      const raw = await tools.get(name).execute(args, { agent: box[sid].agent })
      return { ok: true, raw, json: JSON.parse(raw) }
    } catch (e) {
      return { ok: false, error: String(e?.message || e) }
    }
  }
  await dev('recovery_report')
  function dispose() {
    for (const c of cleanups) { try { c() } catch {} }
    cleanups.length = 0
  }
  function removeData() { try { rmSync(dir, { recursive: true, force: true }) } catch {} }
  function emit(event, ...args) { for (const fn of [...(eventHandlers.get(event) || [])]) { try { fn(...args) } catch {} } }
  return { dir, routes, tools, box, dev, ui, raw, callTool, dispose, removeData, emit, sessionIds, states, resolveCalls, bareResumeCalls }
}

function contentText(m) {
  if (!m) return ''
  if (typeof m.content === 'string') return m.content
  if (Array.isArray(m.content)) return m.content.map((x) => x?.text || '').join('\n')
  return ''
}

export function makeChecks() {
  let failed = 0
  const check = (cond, msg) => { if (cond) console.log('ok  ', msg); else { failed++; console.error('FAIL', msg) } }
  const finish = (name) => { console.log((failed ? 'FAILED ' : 'PASSED ') + name + (failed ? ' (' + failed + ' failed)' : '')); return failed ? 1 : 0 }
  return { check, finish }
}
