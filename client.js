window.__ModuleLoader__.load({
  id: 'dsh-whale-meeting',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useMemo } = React

    const MODE_LABEL = { standard: '标准', minimal: '极简', ptc: 'PTC', chat: '聊天', cordis: '创造' }
    const MODE_CAP = {
      standard: '有工具', minimal: '有工具', ptc: '有工具（run_code）', cordis: '有工具',
      chat: '无工具回传（proxy 约定结构）',
    }
    const capOf = (mode) => MODE_CAP[mode] || '有工具'
    // 阶段「特殊要求」：勾选项（id → 标签 / 会附在阶段 Agenda 里的固定说明）
    const SPECIAL_REQ_OPTIONS = [
      { id: 'subagents', label: '允许按需使用子代理', sentence: '本阶段各成员可按需使用子代理（subagent）来并行处理子任务。' },
      { id: 'cua', label: '允许按需使用 computer use', sentence: '本阶段各成员可按需使用 computer use；同一时刻最多只允许一个会话使用，使用前先告知其他成员。' },
      { id: 'writeFiles', label: '允许修改/写入工作区文件', sentence: '本阶段各成员可按需创建或修改工作区文件。' },
      { id: 'runCommands', label: '允许执行终端命令', sentence: '本阶段各成员可按需运行终端命令。' },
      { id: 'web', label: '允许联网检索', sentence: '本阶段各成员可按需使用 web_search / web_fetch 检索资料。' },
      { id: 'readOnly', label: '只读模式（不改文件、不执行写入）', sentence: '本阶段为只读评审：只讨论与查看，不修改文件、不运行会改变状态的命令。' },
    ]
    const SPECIAL_REQ_LOCKED = ['writeFiles', 'runCommands'] // 与 readOnly 互斥（选中 readOnly 时禁用/取消）
    function normalizeSpecialReqs(v) {
      const ids = Array.isArray(v) ? v.filter((id) => SPECIAL_REQ_OPTIONS.some((o) => o.id === id)) : []
      const uniq = Array.from(new Set(ids))
      if (uniq.includes('readOnly')) return uniq.filter((id) => !SPECIAL_REQ_LOCKED.includes(id))
      return uniq
    }
    function specialReqOf(id) { return SPECIAL_REQ_OPTIONS.find((o) => o.id === id) || null }
    function specialReqsText(v) {
      const ids = normalizeSpecialReqs(v)
      return ids.length ? ids.map((id) => (specialReqOf(id) ? specialReqOf(id).label : id)).join('；') : '（无）'
    }
    function specialReqsSentences(v) {
      const ids = normalizeSpecialReqs(v)
      return ids.length ? ids.map((id) => (specialReqOf(id) ? specialReqOf(id).sentence : id)).join('\n') : '（无）'
    }
    // ---------- 并行阶段成员规则（与 host 校验同口径；UI 实时提示/拦截） ----------
    function computeStageLevelsUi(stages, edges) {
      const byKey = new Map((stages || []).map((s) => [s.key, s]))
      const preds = new Map((stages || []).map((s) => [s.key, []]))
      for (const e of edges || []) if (byKey.has(e.from) && byKey.has(e.to)) preds.get(e.to).push(e.from)
      const levels = new Map()
      const visiting = new Set()
      const levelOf = (key) => {
        if (levels.has(key)) return levels.get(key)
        if (visiting.has(key)) throw new Error('阶段依赖成环')
        visiting.add(key)
        let lv = 1
        for (const p of preds.get(key) || []) lv = Math.max(lv, levelOf(p) + 1)
        visiting.delete(key)
        levels.set(key, lv)
        return lv
      }
      for (const s of stages || []) levelOf(s.key)
      return levels
    }
    function findParallelConflictsUi(stages, edges, candidates) {
      let levels
      try { levels = computeStageLevelsUi(stages, edges) } catch { return [] }
      const buckets = new Map()
      for (const st of stages || []) {
        const lv = levels.get(st.key)
        if (!buckets.has(lv)) buckets.set(lv, new Map())
        const bucket = buckets.get(lv)
        const host = st.hostSessionId && st.hostSessionId !== 'none' ? st.hostSessionId : null
        for (const m of st.members || []) {
          const sid = typeof m === 'string' ? m : m?.sessionId
          if (!sid) continue
          let rec = bucket.get(sid)
          if (!rec) { rec = { stages: [], ordinary: [] }; bucket.set(sid, rec) }
          rec.stages.push(st)
          if (host !== sid) rec.ordinary.push(st)
        }
      }
      const nameOf = (st, idx) => st.name || ('阶段 ' + (idx + 1))
      const candName = (sid) => {
        const c = (candidates || []).find((x) => x.sessionId === sid)
        return c ? c.title : shortSid(sid)
      }
      const out = []
      for (const level of [...buckets.keys()].sort((a, b) => a - b)) {
        for (const [sessionId, rec] of buckets.get(level)) {
          if (rec.stages.length < 2 || rec.ordinary.length === 0) continue
          out.push({
            level, sessionId, displayName: candName(sessionId),
            stageKeys: rec.stages.map((s) => s.key),
            stageNames: rec.stages.map((s) => nameOf(s, (stages || []).indexOf(s))),
            ordinaryStageNames: rec.ordinary.map((s) => nameOf(s, (stages || []).indexOf(s))),
            reason: rec.ordinary.length === rec.stages.length ? 'parallel-ordinary-member' : 'host-is-ordinary-elsewhere',
          })
        }
      }
      return out
    }
    function formatParallelConflictUi(c) {
      const stagesText = c.stageNames.map((n) => '「' + n + '」').join('、')
      if (c.reason === 'host-is-ordinary-elsewhere') {
        return '第 ' + c.level + ' 层并行阶段 ' + stagesText + ' 不能共用普通成员「' + c.displayName + '」：在「' + c.ordinaryStageNames.join('」「') + '」是普通成员；同层只有在这些阶段全部担任主持人才能共用，不同层级可以复用成员。'
      }
      return '第 ' + c.level + ' 层并行阶段 ' + stagesText + ' 不能共用普通成员「' + c.displayName + '」：同层只可共用主持人，不同层级可以复用成员。'
    }
    const DEFAULT_NORMS = [
      '涉及需要直接操作其他会话或宿主，或其它高风险操作前：先用 ask_user_question 工具问用户，征得同意，或由用户手动处理。',
      '同一时间最多只允许一个会话使用 computer use。',
      '若自己同工作区有多名成员参会：使用 computer use，或操作同一文件/端口/git 前，先发消息告知其他成员。',
      '各主会话之间平等对话，不分等级。',
      '需要用户回答、确认或授权时，优先使用 ask_user_question 工具；需要给用户留言、提交待阅时，使用 conference_send 的 to:"user"（进入用户待阅）。不要只在普通回复正文里向用户提问或等待用户切屏。',
    ]
    // =====================================================================
    // 数据适配层（真实 · host authenticated UI API，dev18+）
    // 同源 POST /whalemeeting/ui；auth:'required' 由浏览器同源 Cookie 自动携带，
    // 客户端不放 token。渲染只读 api.* 的同步缓存 getter（来自最近一次 snapshot），
    // 一切写操作都走异步 action，成功后 refresh 快照，不在本地改写对象。
    // =====================================================================
    const UI_API_URL = '/whalemeeting/ui'
    const SNAPSHOT_POLL_MS = 1500

    function createRealApi() {
      const listeners = new Set()
      let snapshot = null
      let lastError = null
      let connecting = true
      let loadSeq = 0
      let pollTimer = null
      let started = false
      const notify = () => { for (const fn of listeners) { try { fn() } catch (e) { /* ignore */ } } }

      async function post(action, params) {
        let res
        try {
          res = await fetch(UI_API_URL, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ action: action }, params || {})),
          })
        } catch (e) {
          return { ok: false, error: '网络错误：无法连接鲸鱼娘大会（' + String((e && e.message) || e) + '）', status: 0 }
        }
        let data = null
        try { data = await res.json() } catch (e) { data = null }
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: '没有权限访问鲸鱼娘大会（HTTP ' + res.status + '）——请确认已登录 DSH，并从本页面（同源）打开。', status: res.status }
        }
        if (!res.ok) {
          return { ok: false, error: (data && data.error) ? String(data.error) : ('请求失败（HTTP ' + res.status + '）'), status: res.status }
        }
        if (!data || data.ok !== true) {
          return { ok: false, error: (data && data.error) ? String(data.error) : '接口返回异常', status: res.status }
        }
        return { ok: true, data: data, status: res.status }
      }

      async function loadSnapshot() {
        const seq = ++loadSeq
        const r = await post('snapshot', {})
        if (seq !== loadSeq) return r.ok // 丢弃过期响应
        if (r.ok) { snapshot = r.data; lastError = null }
        else { lastError = r.error || '快照加载失败' }
        connecting = false
        notify()
        return r.ok
      }
      async function refresh() { return await loadSnapshot() }

      async function act(action, params) {
        const r = await post(action, params || {})
        if (r.ok) {
          await loadSnapshot()
          return { ok: true, data: r.data }
        }
        try { await loadSnapshot() } catch (e) { /* ignore */ }
        return { ok: false, error: r.error || '操作失败' }
      }

      function findMeeting(id) {
        if (!snapshot || !id) return null
        const live = (snapshot.meetings || []).find((m) => m.id === id)
        if (live) return live
        return (snapshot.history || []).find((m) => m.id === id) || null
      }

      const api = {
        // ---- 同步只读 getter（来自缓存 snapshot；无快照时返回安全空值）----
        getStatus() {
          return {
            loaded: !!snapshot, loading: connecting, error: lastError,
            version: snapshot ? snapshot.version : null, at: snapshot ? snapshot.now : null,
          }
        },
        getCandidates() { return (snapshot && snapshot.candidates) || { list: [], hiddenSubagents: 0 } },
        listMeetings() { return (snapshot && snapshot.history) || [] },
        getTranscriptRetention() { return (snapshot && snapshot.transcriptRetention) || null },
        listActiveMeetings() { return (snapshot && snapshot.meetings) || [] },
        getMeeting(id) { return findMeeting(id) },
        getActiveMeeting(id) { return id ? findMeeting(id) : ((snapshot && snapshot.meetings && snapshot.meetings[0]) || null) },
        getEvents() { return (snapshot && snapshot.events) || [] },
        getUserInbox(meetingId, stageId) {
          const m = findMeeting(meetingId)
          if (!m || !Array.isArray(m.userInbox)) return []
          return m.userInbox.filter((it) => it.stageId == null || it.stageId === stageId).slice().sort((a, b) => (a.ts || 0) - (b.ts || 0))
        },
        hasPending() {
          if (!snapshot) return false
          return (snapshot.meetings || []).some((m) => m.state === 'PAUSED' || (m.userInboxCount || 0) > 0 || !!m.settlementError)
        },
        pendingInboxSummary() {
          const list = []
          let total = 0
          for (const m of ((snapshot && snapshot.meetings) || [])) {
            const c = Number(m.userInboxCount) || 0
            if (c > 0) { total += c; list.push({ id: m.id, title: m.title || m.id, count: c, state: m.state }) }
          }
          return { total, meetings: list }
        },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },

        // ---- 刷新 / 轮询 ----
        refresh: refresh,
        startLive() {
          if (started) return () => {}
          started = true
          refresh()
          pollTimer = setInterval(() => {
            try { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return } catch (e) { /* ignore */ }
            refresh()
          }, SNAPSHOT_POLL_MS)
          return () => {
            started = false
            if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
          }
        },

        // ---- 异步 actions（统一返回 Promise<{ok:true,data}|{ok:false,error}>，不抛未捕获异常）----
        async createMeetingAndStart(draft) {
          const r = await post('create', draft)
          if (!r.ok) return { ok: false, error: r.error || '创建大会失败' }
          let meeting = r.data && r.data.meeting
          if (!meeting) { await loadSnapshot(); return { ok: false, error: '创建成功但未返回 meeting' } }
          // 只有 DRAFT 才能紧接着 start；PAUSED(lock_conflict) 不能 start（host 会 400），等自动提升。
          if (meeting.state === 'DRAFT') {
            const s = await post('start', { meeting: meeting.id })
            await loadSnapshot()
            if (!s.ok) return { ok: false, error: s.error || '启动大会失败', meeting: meeting }
            return { ok: true, meeting: (s.data && s.data.meeting) || meeting, data: s.data }
          }
          await loadSnapshot()
          return { ok: true, meeting: meeting, data: r.data }
        },
        async startMeeting(id) { return await act('start', { meeting: id }) },
        async pauseMeeting(id) { return await act('pause', { meeting: id }) },
        async resumeMeeting(id) { return await act('resume', { meeting: id }) },
        async stopMeeting(id) { return await act('stop', { meeting: id }) },
        async finishMeeting(id) { return await act('finish_meeting', { meeting: id }) },
        async reloadStage(id, stageId) { return await act('reload_stage', { meeting: id, stage: stageId }) },
        async skipStage(id, stageId) { return await act('skip_stage', { meeting: id, stage: stageId }) },
        async completeStage(id, stageId, payload) {
          return await act('complete', {
            meeting: id, stage: stageId,
            result: payload.result, summary: payload.summary, partialReason: payload.partialReason || '',
          })
        },
        async sendUserMessage(meetingId, stageId, payload) {
          return await act('send_user_message', {
            meeting: meetingId, stage: stageId,
            recipients: payload.recipients,
            visibility: payload.visibility, delivery: payload.delivery, body: payload.body,
          })
        },
        async replyUserInbox(meetingId, stageId, inboxId, opts) {
          return await act('reply_user_inbox', {
            meeting: meetingId, stage: stageId, inboxId: inboxId, body: opts.body, delivery: opts.delivery,
          })
        },
        async ackUserInbox(meetingId, stageId, inboxId) {
          return await act('ack_user_inbox', { meeting: meetingId, stage: stageId, inboxId: inboxId })
        },
        async setStageTimeLimit(meetingId, stageId, minutes) {
          return await act('set_stage_time_limit', { meeting: meetingId, stage: stageId, timeLimitMin: minutes })
        },
        async retryRecovery(meetingId) { return await act('retry_recovery', { meeting: meetingId }) },
        async deleteTranscripts(ids) { return await act('delete_transcripts', { ids: ids }) },
        async deleteMeetings(ids) { return await act('delete_meetings', { ids: ids }) },
      }
      return api
    }

    const api = createRealApi()

    // ------------------------------- 小工具 -------------------------------
    function fmtBytes(n) {
      if (!n && n !== 0) return '-'
      if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
      if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
      return String(n) + ' B'
    }
    function shortSid(s) {
      if (!s) return ''
      const t = String(s)
      return t.length > 26 ? t.slice(0, 14) + '…' + t.slice(-6) : t
    }
    function Pill(props) {
      return h('span', { className: 'wm-pill ' + (props.tone || '') }, props.children)
    }

    // ------------------------------- 弹窗组件 -------------------------------
    function Modal(props) {
      const onBackdrop = (e) => { if (e.target === e.currentTarget && props.onClose) props.onClose() }
      if (props.embedded) return h('div', null, props.children)
      return h('div', { className: 'wm-modal-backdrop', onMouseDown: onBackdrop },
        h('div', { className: 'wm-modal', style: props.width ? { width: 'min(' + props.width + 'px, 100%)' } : undefined },
          h('div', { className: 'wm-modal-head' },
            h('span', null, props.title),
            props.onClose ? h('button', { className: 'wm-btn small ghost', onClick: props.onClose, 'aria-label': '关闭' }, '✕') : null),
          h('div', { className: 'wm-modal-body' }, props.children),
          props.footer ? h('div', { className: 'wm-modal-foot' }, props.footer) : null))
    }

    function TextEditorModal(props) {
      const [text, setText] = useState(props.initial || '')
      return h(Modal, {
        title: props.title, onClose: props.onClose, width: 720,
        footer: [
          h('button', { key: 'c', className: 'wm-btn', onClick: props.onClose }, '取消'),
          h('button', { key: 's', className: 'wm-btn primary', onClick: () => props.onSave(text) }, '保存'),
        ],
      },
      props.hint ? h('p', { className: 'wm-hint', style: { marginTop: 0 } }, props.hint) : null,
      h('textarea', { className: 'wm-textarea wm-modal-text', value: text, placeholder: props.placeholder || '', onChange: (e) => setText(e.target.value) }))
    }

    // ------------------------------- 页签 1：新建大会 -------------------------------
    function emptyStage(key) {
      return { key, name: '', goal: '', generalNotes: '', hostSessionId: 'none', timeLimitMin: '', specialRequirements: [], members: [] }
    }

    const FLOW_CARD_W = 232
    const FLOW_CARD_H = 118
    const FLOW_PORT_SIZE = 7
    const FLOW_ROUTE_RADIUS = 12
    const FLOW_ROUTE_MIN_GAP = 30
    const FLOW_ROUTE_PORT_PAD = 14
    const FLOW_ROUTE_LANE_PAD = 10

    // Orthogonal polyline with rounded corners (SVG Q at every real turn).
    function roundedOrthogonalPath(points, radius) {
      const pts = []
      for (const p of points || []) {
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue
        const last = pts[pts.length - 1]
        if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) pts.push({ x: p.x, y: p.y })
      }
      if (!pts.length) return ''
      if (pts.length === 1) return 'M ' + pts[0].x.toFixed(2) + ' ' + pts[0].y.toFixed(2)
      const clean = []
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]
        const prev = clean[clean.length - 1]
        const next = pts[i + 1]
        if (prev && next) {
          const sameX = Math.abs(prev.x - p.x) < 0.01 && Math.abs(p.x - next.x) < 0.01
          const sameY = Math.abs(prev.y - p.y) < 0.01 && Math.abs(p.y - next.y) < 0.01
          if (sameX || sameY) continue
        }
        clean.push(p)
      }
      let d = 'M ' + clean[0].x.toFixed(2) + ' ' + clean[0].y.toFixed(2)
      for (let i = 1; i < clean.length - 1; i++) {
        const prev = clean[i - 1], cur = clean[i], next = clean[i + 1]
        const lenPrev = Math.hypot(prev.x - cur.x, prev.y - cur.y)
        const lenNext = Math.hypot(next.x - cur.x, next.y - cur.y)
        const r = Math.min(radius == null ? FLOW_ROUTE_RADIUS : radius, lenPrev / 2, lenNext / 2)
        if (r < 0.5) { d += ' L ' + cur.x.toFixed(2) + ' ' + cur.y.toFixed(2); continue }
        const ux = (prev.x - cur.x) / lenPrev, uy = (prev.y - cur.y) / lenPrev
        const vx = (next.x - cur.x) / lenNext, vy = (next.y - cur.y) / lenNext
        d += ' L ' + (cur.x + ux * r).toFixed(2) + ' ' + (cur.y + uy * r).toFixed(2)
        d += ' Q ' + cur.x.toFixed(2) + ' ' + cur.y.toFixed(2) + ' ' + (cur.x + vx * r).toFixed(2) + ' ' + (cur.y + vy * r).toFixed(2)
      }
      const last = clean[clean.length - 1]
      d += ' L ' + last.x.toFixed(2) + ' ' + last.y.toFixed(2)
      return d
    }

    // Orthogonal obstacle-avoiding router (inspired by drawio/libavoid wiring, implemented locally):
    // spreads each node-side's ports, then runs a bounded A* on a sparse orthogonal grid built from
    // inflated card obstacles and escape lanes. Parallel edges get overlap penalties; corners are rounded.
    function routeFlowEdges(nodes, edges, options) {
      const opts = options || {}
      const radius = opts.radius == null ? FLOW_ROUTE_RADIUS : opts.radius
      const minGap = opts.minGap == null ? FLOW_ROUTE_MIN_GAP : opts.minGap
      const portPad = opts.portPad == null ? FLOW_ROUTE_PORT_PAD : opts.portPad
      const layered = !!opts.layered
      const margin = opts.margin == null ? Math.min(10, Math.max(4, (minGap - 4) / 2)) : opts.margin
      const baseStub = opts.stub == null ? margin + 4 : opts.stub
      const bendCost = opts.bendCost == null ? 24 : opts.bendCost
      const overlapCost = opts.overlapCost == null ? 140 : opts.overlapCost
      const rawNodes = Array.isArray(nodes) ? nodes.filter((n) => n && n.id != null && Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.w) && Number.isFinite(n.h)) : []
      const rawEdges = Array.isArray(edges) ? edges : []
      // Stage keys are numeric in the real new-meeting UI while run-view ids are strings: normalize once.
      const byId = new Map(rawNodes.map((n) => [String(n.id), n]))
      const obstacles = rawNodes.map((n) => ({ x: n.x - margin, y: n.y - margin, w: n.w + 2 * margin, h: n.h + 2 * margin }))
      const pointInRect = (p, r) => p.x > r.x + 0.01 && p.x < r.x + r.w - 0.01 && p.y > r.y + 0.01 && p.y < r.y + r.h - 0.01
      // A segment is blocked only when it enters an inflated obstacle's interior; boundary travel is allowed.
      const segmentBlocked = (p, q, ignoreIds) => {
        const minX = Math.min(p.x, q.x), maxX = Math.max(p.x, q.x), minY = Math.min(p.y, q.y), maxY = Math.max(p.y, q.y)
        const horiz = Math.abs(p.y - q.y) < 0.01, vert = Math.abs(p.x - q.x) < 0.01
        if (!horiz && !vert) return true
        for (let i = 0; i < rawNodes.length; i++) {
          const n = rawNodes[i]
          if (ignoreIds && ignoreIds.has(n.id)) continue
          const r = obstacles[i]
          if (horiz) {
            if (p.y > r.y + 0.01 && p.y < r.y + r.h - 0.01 && maxX > r.x + 0.01 && minX < r.x + r.w - 0.01) return true
          } else if (p.x > r.x + 0.01 && p.x < r.x + r.w - 0.01 && maxY > r.y + 0.01 && minY < r.y + r.h - 0.01) return true
        }
        return false
      }
      const dedupeSorted = (arr) => Array.from(new Set(arr.map((v) => +Number(v).toFixed(3)))).filter(Number.isFinite).sort((a, b) => a - b)
      const expandCoords = (arr) => {
        const u = dedupeSorted(arr)
        const extra = []
        for (let i = 0; i < u.length - 1; i++) {
          const g = u[i + 1] - u[i]
          if (g > 12) extra.push((u[i] + u[i + 1]) / 2)
        }
        return dedupeSorted(u.concat(extra))
      }
      const sideEscape = (node, side, port, stub) => {
        if (side === 'left') return { x: node.x - stub, y: port.y }
        if (side === 'right') return { x: node.x + node.w + stub, y: port.y }
        if (side === 'top') return { x: port.x, y: node.y - stub }
        return { x: port.x, y: node.y + node.h + stub }
      }

      const items = []
      for (let i = 0; i < rawEdges.length; i++) {
        const e = rawEdges[i]
        if (!e) continue
        const a = byId.get(String(e.from)), b = byId.get(String(e.to))
        if (!a || !b) continue
        const dx = (b.x + b.w / 2) - (a.x + a.w / 2)
        const dy = (b.y + b.h / 2) - (a.y + a.h / 2)
        const canRight = b.x - (a.x + a.w) >= minGap
        const canLeft = a.x - (b.x + b.w) >= minGap
        const canDown = b.y - (a.y + a.h) >= minGap
        const canUp = a.y - (b.y + b.h) >= minGap
        let axis = 'h', fromSide = 'right', toSide = 'left', mode = 'standard'
        if (layered) {
          if (dx >= 0 && canRight) { axis = 'h'; fromSide = 'right'; toSide = 'left' }
          else if (dx < 0 && canLeft) { axis = 'h'; fromSide = 'left'; toSide = 'right' }
          else if (dy >= 0 && canDown) { axis = 'v'; fromSide = 'bottom'; toSide = 'top' }
          else if (dy < 0 && canUp) { axis = 'v'; fromSide = 'top'; toSide = 'bottom' }
          else { mode = 'external'; axis = dx >= 0 ? 'h' : 'h'; fromSide = dx >= 0 ? 'right' : 'left'; toSide = fromSide }
        } else if (Math.abs(dx) >= Math.abs(dy)) {
          if (dx >= 0 && canRight) { axis = 'h'; fromSide = 'right'; toSide = 'left' }
          else if (dx < 0 && canLeft) { axis = 'h'; fromSide = 'left'; toSide = 'right' }
          else if (dy >= 0 && canDown) { axis = 'v'; fromSide = 'bottom'; toSide = 'top' }
          else if (dy < 0 && canUp) { axis = 'v'; fromSide = 'top'; toSide = 'bottom' }
          else if (canRight) { axis = 'h'; fromSide = 'right'; toSide = 'left' }
          else if (canLeft) { axis = 'h'; fromSide = 'left'; toSide = 'right' }
          else if (canDown) { axis = 'v'; fromSide = 'bottom'; toSide = 'top' }
          else if (canUp) { axis = 'v'; fromSide = 'top'; toSide = 'bottom' }
          else { mode = 'external'; fromSide = dx >= 0 ? 'right' : 'left'; toSide = fromSide }
        } else {
          if (dy >= 0 && canDown) { axis = 'v'; fromSide = 'bottom'; toSide = 'top' }
          else if (dy < 0 && canUp) { axis = 'v'; fromSide = 'top'; toSide = 'bottom' }
          else if (dx >= 0 && canRight) { axis = 'h'; fromSide = 'right'; toSide = 'left' }
          else if (dx < 0 && canLeft) { axis = 'h'; fromSide = 'left'; toSide = 'right' }
          else if (canDown) { axis = 'v'; fromSide = 'bottom'; toSide = 'top' }
          else if (canUp) { axis = 'v'; fromSide = 'top'; toSide = 'bottom' }
          else if (canRight) { axis = 'h'; fromSide = 'right'; toSide = 'left' }
          else if (canLeft) { axis = 'h'; fromSide = 'left'; toSide = 'right' }
          else { mode = 'external'; axis = 'v'; fromSide = dy >= 0 ? 'bottom' : 'top'; toSide = fromSide }
        }
        items.push({ index: i, edge: e, a, b, axis, fromSide, toSide, mode, key: e.from + '->' + e.to + '|' + i })
      }

      // Distribute ports along each used side (single edge keeps the center slot, matching the card dot).
      const portPos = new Map()
      // Incoming and outgoing connections share the same side-slot pool, so a port never has two
      // edges leaving/arriving from the exact same point (which would overlap along the stub).
      const assignPorts = () => {
        const groups = new Map()
        for (const it of items) {
          for (const end of ['s', 'e']) {
            const isStart = end === 's'
            const node = isStart ? it.a : it.b
            const side = isStart ? it.fromSide : it.toSide
            const k = node.id + '|' + side
            if (!groups.has(k)) groups.set(k, [])
            groups.get(k).push({ it, isStart, other: isStart ? it.b : it.a })
          }
        }
        for (const [k, list] of groups) {
          const sep = k.lastIndexOf('|')
          const node = byId.get(k.slice(0, sep)), side = k.slice(sep + 1)
          const verticalSide = side === 'left' || side === 'right'
          const sorted = list.slice().sort((u, v) => {
            const nu = u.other, nv = v.other
            const cu = verticalSide ? nu.y + nu.h / 2 : nu.x + nu.w / 2
            const cv = verticalSide ? nv.y + nv.h / 2 : nv.x + nv.w / 2
            return cu - cv || u.it.key.localeCompare(v.it.key) || (u.isStart ? -1 : 1)
          })
          const span = verticalSide ? node.h : node.w
          const pad = Math.min(portPad, span / 4)
          sorted.forEach((entry, idx) => {
            const pos = pad + (idx + 1) * (span - 2 * pad) / (sorted.length + 1)
            const pt = verticalSide
              ? { x: side === 'left' ? node.x : node.x + node.w, y: node.y + pos }
              : { x: node.x + pos, y: side === 'top' ? node.y : node.y + node.h }
            portPos.set(entry.it.key + (entry.isStart ? '|s' : '|e'), pt)
          })
        }
      }
      assignPorts()

      // Base grid coordinates from inflated obstacle edges, centers and the gaps between them.
      const xsBase = [], ysBase = []
      if (rawNodes.length) {
        const minX = Math.min(...rawNodes.map((n) => n.x)), maxX = Math.max(...rawNodes.map((n) => n.x + n.w))
        const minY = Math.min(...rawNodes.map((n) => n.y)), maxY = Math.max(...rawNodes.map((n) => n.y + n.h))
        xsBase.push(minX - 32, maxX + 32)
        ysBase.push(minY - 32, maxY + 32)
        for (let i = 0; i < rawNodes.length; i++) {
          const n = rawNodes[i], r = obstacles[i]
          xsBase.push(r.x, r.x + r.w, n.x + n.w / 2)
          ysBase.push(r.y, r.y + r.h, n.y + n.h / 2)
        }
      }
      const baseXs = expandCoords(xsBase), baseYs = expandCoords(ysBase)
      const occupied = [] // { horiz, coord, min, max } segments already used by earlier routed edges
      const overlapCount = (a, b) => {
        const horiz = Math.abs(a.y - b.y) < 0.01
        if (!horiz && Math.abs(a.x - b.x) > 0.01) return 0
        let n = 0
        const coord = horiz ? a.y : a.x
        const lo = horiz ? Math.min(a.x, b.x) : Math.min(a.y, b.y)
        const hi = horiz ? Math.max(a.x, b.x) : Math.max(a.y, b.y)
        for (const s of occupied) {
          if (s.horiz !== horiz || Math.abs(s.coord - coord) > 0.75) continue
          if (Math.min(hi, s.max) - Math.max(lo, s.min) > 0.5) n++
        }
        return n
      }
      const remember = (pts) => {
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i]
          if (Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01) continue
          const horiz = Math.abs(a.y - b.y) < 0.01
          occupied.push(horiz
            ? { horiz: true, coord: a.y, min: Math.min(a.x, b.x), max: Math.max(a.x, b.x) }
            : { horiz: false, coord: a.x, min: Math.min(a.y, b.y), max: Math.max(a.y, b.y) })
        }
      }
      const gridRoute = (it) => {
        const esc1 = it.esc1, esc2 = it.esc2
        if (!esc1 || !esc2) return null
        const xs = dedupeSorted(baseXs.concat([esc1.x, esc2.x]))
        const ys = dedupeSorted(baseYs.concat([esc1.y, esc2.y]))
        const nxs = xs.length, nys = ys.length
        if (nxs < 2 || nys < 2 || nxs * nys > 7000) return null
        const findIdx = (arr, v) => { for (let i = 0; i < arr.length; i++) if (Math.abs(arr[i] - v) < 0.01) return i; return -1 }
        const sx = findIdx(xs, esc1.x), sy = findIdx(ys, esc1.y), tx = findIdx(xs, esc2.x), ty = findIdx(ys, esc2.y)
        if (sx < 0 || sy < 0 || tx < 0 || ty < 0) return null
        const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
        const startKey = sx + ',' + sy + ',4'
        const goalKey = tx + ',' + ty + ',*'
        const gScore = new Map([[startKey, 0]])
        const prev = new Map()
        const heap = []
        const push = (f, key) => {
          let i = heap.length
          heap.push({ f, key })
          while (i > 0) {
            const p = (i - 1) >> 1
            if (heap[p].f <= heap[i].f) break
            const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p
          }
        }
        const pop = () => {
          const top = heap[0], last = heap.pop()
          if (heap.length) {
            heap[0] = last
            let i = 0
            for (;;) {
              const l = i * 2 + 1, r = l + 1
              let m = i
              if (l < heap.length && heap[l].f < heap[m].f) m = l
              if (r < heap.length && heap[r].f < heap[m].f) m = r
              if (m === i) break
              const t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m
            }
          }
          return top
        }
        const h = (ix, iy) => Math.abs(xs[ix] - esc2.x) + Math.abs(ys[iy] - esc2.y)
        push(h(sx, sy), startKey)
        const alive = new Map([[startKey, { ix: sx, iy: sy, dir: 4 }]])
        let goal = null, expansions = 0
        while (heap.length && expansions < 14000) {
          const cur = pop()
          if (!cur) break
          const st = alive.get(cur.key)
          if (!st) continue
          if (st.ix === tx && st.iy === ty) { goal = cur.key; break }
          expansions++
          const cg = gScore.get(cur.key)
          for (let d = 0; d < 4; d++) {
            const nx = st.ix + dirs[d][0], ny = st.iy + dirs[d][1]
            if (nx < 0 || ny < 0 || nx >= nxs || ny >= nys) continue
            const fromPt = { x: xs[st.ix], y: ys[st.iy] }, toPt = { x: xs[nx], y: ys[ny] }
            if (segmentBlocked(fromPt, toPt, null)) continue
            const step = Math.abs(toPt.x - fromPt.x) + Math.abs(toPt.y - fromPt.y)
            if (step < 0.001) continue
            const turn = st.dir !== 4 && st.dir !== d ? bendCost : 0
            const overlap = overlapCount(fromPt, toPt)
            const ng = cg + step + turn + overlap * overlapCost
            const nkey = nx + ',' + ny + ',' + d
            if (ng + 0.001 >= (gScore.get(nkey) == null ? Infinity : gScore.get(nkey))) continue
            gScore.set(nkey, ng)
            alive.set(nkey, { ix: nx, iy: ny, dir: d })
            prev.set(nkey, cur.key)
            push(ng + h(nx, ny), nkey)
          }
        }
        if (!goal) return null
        const chain = []
        let k = goal
        while (k) {
          const st = alive.get(k)
          if (!st) return null
          chain.unshift({ x: xs[st.ix], y: ys[st.iy] })
          k = prev.get(k)
        }
        const points = [{ x: it.p1.x, y: it.p1.y }].concat(chain, [{ x: it.p2.x, y: it.p2.y }])
        return points
      }

      let fallbackCount = 0
      const fallbackPoints = (it) => {
        const dx = (it.b.x + it.b.w / 2) - (it.a.x + it.a.w / 2)
        const dy = (it.b.y + it.b.h / 2) - (it.a.y + it.a.h / 2)
        const horizontal = it.mode === 'external' ? it.axis === 'h' : Math.abs(dx) >= Math.abs(dy)
        const dir = horizontal ? (dx >= 0 ? 1 : -1) : (dy >= 0 ? 1 : -1)
        if (horizontal) {
          const right = dir > 0
          const x1 = right ? it.a.x + it.a.w : it.a.x
          const x2 = right ? it.b.x + it.b.w : it.b.x
          const y1 = it.a.y + it.a.h / 2, y2 = it.b.y + it.b.h / 2
          const outer = right ? Math.max(it.a.x + it.a.w, it.b.x + it.b.w) : Math.min(it.a.x, it.b.x)
          const lane = outer + dir * (24 + fallbackCount++ * 10)
          return [{ x: x1, y: y1 }, { x: lane, y: y1 }, { x: lane, y: y2 }, { x: x2, y: y2 }]
        }
        const down = dir > 0
        const x1 = it.a.x + it.a.w / 2, x2 = it.b.x + it.b.w / 2
        const y1 = down ? it.a.y + it.a.h : it.a.y
        const y2 = down ? it.b.y + it.b.h : it.b.y
        const outer = down ? Math.max(it.a.y + it.a.h, it.b.y + it.b.h) : Math.min(it.a.y, it.b.y)
        const lane = outer + dir * (24 + fallbackCount++ * 10)
        return [{ x: x1, y: y1 }, { x: x1, y: lane }, { x: x2, y: lane }, { x: x2, y: y2 }]
      }

      const out = new Array(rawEdges.length).fill(null)
      const stubCandidates = [baseStub, Math.max(5, Math.round(baseStub / 2)), 4].filter((v, i, a) => a.indexOf(v) === i)
      for (const it of items) {
        try {
          it.p1 = portPos.get(it.key + '|s')
          it.p2 = portPos.get(it.key + '|e')
          if (!it.p1 || !it.p2) continue
          let pts = null
          if (it.mode !== 'external') {
            for (const st of stubCandidates) {
              const esc1 = sideEscape(it.a, it.fromSide, it.p1, st)
              const esc2 = sideEscape(it.b, it.toSide, it.p2, st)
              if (rawNodes.some((n, i) => n.id !== it.a.id && pointInRect(esc1, obstacles[i]))) continue
              if (rawNodes.some((n, i) => n.id !== it.b.id && pointInRect(esc2, obstacles[i]))) continue
              if (segmentBlocked(it.p1, esc1, new Set([it.a.id])) || segmentBlocked(it.p2, esc2, new Set([it.b.id]))) continue
              it.esc1 = esc1; it.esc2 = esc2
              break
            }
            if (it.esc1 && it.esc2) pts = gridRoute(it)
          }
          if (!pts || pts.length < 2) pts = fallbackPoints(it)
          remember(pts)
          out[it.index] = {
            d: roundedOrthogonalPath(pts, radius),
            points: pts,
            axis: it.axis,
            fromSide: it.fromSide,
            toSide: it.toSide,
            mode: it.mode,
            lane: pts.length > 1 ? (it.axis === 'h' ? pts[1].x : pts[1].y) : 0,
          }
        } catch (e) {
          try {
            const pts = fallbackPoints(it)
            out[it.index] = { d: roundedOrthogonalPath(pts, radius), points: pts, axis: it.axis, fromSide: it.fromSide, toSide: it.toSide, mode: 'fallback', lane: 0 }
          } catch (e2) { out[it.index] = null }
        }
      }
      return out
    }
    // Excel 筛选式的成员下拉多选：紧凑触发按钮 + 悬浮下拉（搜索 / 全选当前结果 / 清空 / 勾选列表），不撑开页面布局。
    function MemberMultiSelect(props) {
      const candidates = props.candidates || []
      const selected = props.value || []
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [rect, setRect] = useState(null)
      const rootRef = useRef(null)
      const btnRef = useRef(null)
      const isSel = (sid) => selected.some((m) => m.sessionId === sid)
      const conflictHintFor = props.conflictHintFor || (() => '')
      useEffect(() => {
        if (!open) return
        const hasDoc = typeof document !== 'undefined' && document.addEventListener
        const hasWin = typeof window !== 'undefined' && window.addEventListener
        const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false) }
        const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
        const onResize = () => setOpen(false)
        if (hasDoc) { document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey) }
        if (hasWin) window.addEventListener('resize', onResize)
        return () => {
          if (hasDoc) { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
          if (hasWin) window.removeEventListener('resize', onResize)
        }
      }, [open])
      const toggleOpen = () => {
        if (open) { setOpen(false); return }
        const el = btnRef.current
        const vw = (typeof window !== 'undefined' && window.innerWidth) || 1200
        const r = (el && el.getBoundingClientRect) ? el.getBoundingClientRect() : { left: 40, top: 120, bottom: 154, width: 360 }
        setRect({ left: r.left, top: r.top, bottom: r.bottom, width: Math.max(340, Math.min(r.width, vw - 16)) })
        setQuery('')
        setOpen(true)
      }
      const emit = (next) => { if (props.onChange) props.onChange(next) }
      const toggleOne = (c) => {
        if (c.occupiedBy && !isSel(c.sessionId)) return
        emit(isSel(c.sessionId) ? selected.filter((m) => m.sessionId !== c.sessionId) : selected.concat([{ sessionId: c.sessionId, note: '' }]))
      }
      const q = query.trim().toLowerCase()
      const filtered = candidates.filter((c) => !q || [c.title, c.sessionId, c.mode, MODE_LABEL[c.mode] || '', c.occupiedBy || ''].some((x) => String(x || '').toLowerCase().includes(q)))
      const selectable = filtered.filter((c) => !(c.occupiedBy && !isSel(c.sessionId)))
      const allOn = selectable.length > 0 && selectable.every((c) => isSel(c.sessionId))
      const toggleAll = () => {
        if (allOn) emit(selected.filter((m) => !selectable.some((c) => c.sessionId === m.sessionId)))
        else emit(selected.concat(selectable.filter((c) => !isSel(c.sessionId)).map((c) => ({ sessionId: c.sessionId, note: '' }))))
      }
      const names = selected.map((m) => { const c = candidates.find((x) => x.sessionId === m.sessionId); return c ? c.title : shortSid(m.sessionId) })
      let menuStyle = null
      if (open && rect) {
        const vw = (typeof window !== 'undefined' && window.innerWidth) || 1200
        const vh = (typeof window !== 'undefined' && window.innerHeight) || 800
        const width = Math.max(rect.width, 360)
        const left = Math.max(8, Math.min(rect.left, vw - width - 8))
        const below = vh - rect.bottom - 12
        const above = rect.top - 12
        let top = rect.bottom + 4
        let maxH = Math.min(360, below)
        if (maxH < 180 && above > below) { maxH = Math.min(360, above); top = Math.max(8, rect.top - 4 - maxH) }
        else if (maxH < 120) { maxH = Math.max(160, Math.min(360, above)); top = Math.max(8, rect.top - 4 - maxH) }
        menuStyle = { left, top, width, maxHeight: maxH, display: 'flex', flexDirection: 'column' }
      }
      const menu = open && menuStyle ? h('div', { className: 'wm-ms-menu', style: menuStyle, role: 'listbox', 'aria-multiselectable': 'true' },
        h('input', { className: 'wm-ms-search', placeholder: '搜索会话标题 / sessionId / 模式…', value: query, onChange: (e) => setQuery(e.target.value), autoFocus: true }),
        h('div', { className: 'wm-ms-bar' },
          h('label', { style: { display: 'flex', alignItems: 'center', gap: 5, cursor: selectable.length ? 'pointer' : 'not-allowed', opacity: selectable.length ? 1 : 0.5 } },
            h('input', { type: 'checkbox', checked: allOn, disabled: selectable.length === 0, onChange: toggleAll }),
            h('span', null, allOn ? '取消全选当前结果' : '全选当前结果')),
          h('span', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '已选 ' + selected.length + ' / 可选 ' + selectable.length),
            h('button', { type: 'button', className: 'wm-btn small ghost', disabled: selected.length === 0, onClick: () => emit([]) }, '清空'))),
        h('div', { className: 'wm-ms-list' },
          filtered.length === 0
            ? h('div', { className: 'wm-empty', style: { margin: 0, padding: '12px 4px' } }, '没有匹配的会话。')
            : filtered.map((c) => {
              const sel = isSel(c.sessionId)
              const locked = !!c.occupiedBy && !sel
              const conflictHint = conflictHintFor(c.sessionId) || ''
              return h('label', { key: c.sessionId, className: 'wm-ms-opt' + (locked ? ' locked' : ''), style: { cursor: locked ? 'not-allowed' : 'pointer' }, title: [c.occupiedBy ? ('已被 ' + c.occupiedBy + ' 占用，不可选') : '', conflictHint].filter(Boolean).join('；') || (c.mode === 'chat' ? '聊天模式：无工具回传（proxy 约定结构）' : '') },
                h('input', { type: 'checkbox', checked: sel, disabled: locked, onChange: () => toggleOne(c), style: { marginTop: 2 } }),
                h('span', { className: 'wm-ms-main' },
                  h('span', null,
                    h('span', { style: { fontWeight: 500 } }, c.title),
                    h('span', { className: 'wm-mode', style: { marginLeft: 6 } }, '[' + (MODE_LABEL[c.mode] || c.mode) + '] ' + capOf(c.mode))),
                  h('span', { className: 'wm-hint', style: { marginTop: 0, wordBreak: 'break-all' } }, shortSid(c.sessionId)),
                  c.occupiedBy ? h('span', { className: 'wm-warn' }, '已被 ' + c.occupiedBy + ' 占用，不可选') : null,
                  conflictHint ? h('span', { className: 'wm-warn' }, '⚠ 同层并行冲突：' + conflictHint) : null))
            }))) : null
      return h('div', { ref: rootRef, style: { position: 'relative' } },
        h('button', { ref: btnRef, type: 'button', className: 'wm-input wm-ms-trigger', 'aria-expanded': open, 'aria-haspopup': 'listbox', onClick: toggleOpen },
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: selected.length ? undefined : 'var(--dsw-alias-label-secondary)' } },
            selected.length ? ('已选 ' + selected.length + ' 名：' + names.join('、')) : '请选择成员（可多选）'),
          h('span', { style: { flex: '0 0 auto', color: 'var(--dsw-alias-label-secondary)', fontSize: 11 } }, open ? '▲ 收起' : '▼ 展开')),
        menu)
    }

    function FlowStageEditModal(props) {
      const st = props.stage
      const cands = props.candidates
      const stageKey = props.stageKey || st.key
      const [modalError, setModalError] = useState('')
      const [f, setF] = useState(() => ({
        name: st.name || '', goal: st.goal || '', generalNotes: st.generalNotes || '',
        hostSessionId: st.hostSessionId || 'none', timeLimitMin: st.timeLimitMin || '',
        specialRequirements: normalizeSpecialReqs(st.specialRequirements),
        members: (st.members || []).map((m) => ({ sessionId: m.sessionId, note: m.note || '' })),
      }))
      const [memberMenuOpen, setMemberMenuOpen] = useState(false)
      const selectableMembers = cands
      const set = (patch) => setF((prev) => Object.assign({}, prev, patch))
      const normalizedHost = f.hostSessionId && f.hostSessionId !== 'none' ? f.hostSessionId : null
      const previewStages = (props.allStages || []).map((s) => s.key === stageKey
        ? Object.assign({}, s, { name: f.name, goal: f.goal, generalNotes: f.generalNotes, hostSessionId: normalizedHost, timeLimitMin: f.timeLimitMin, specialRequirements: f.specialRequirements, members: f.members })
        : s)
      const allConflicts = findParallelConflictsUi(previewStages, props.edges || [], cands)
      const myConflicts = allConflicts.filter((c) => c.stageKeys.includes(stageKey))
      const conflictHintFor = (sid) => {
        const selected = f.members.some((m) => m.sessionId === sid)
        if (selected) {
          const c = myConflicts.find((x) => x.sessionId === sid)
          return c ? formatParallelConflictUi(c) : ''
        }
        // Hypothetically add as ordinary member (unless the host is set to it below); warn, never silently change host.
        const trial = previewStages.map((s) => s.key === stageKey ? Object.assign({}, s, { members: f.members.concat([{ sessionId: sid, note: '' }]) }) : s)
        const cs = findParallelConflictsUi(trial, props.edges || [], cands).filter((c) => c.sessionId === sid && c.stageKeys.includes(stageKey))
        return cs.length ? formatParallelConflictUi(cs[0]) : ''
      }
      const saveStage = () => {
        const conflicts = findParallelConflictsUi(previewStages, props.edges || [], cands).filter((c) => c.stageKeys.includes(stageKey))
        if (conflicts.length) { setModalError('同层并行阶段成员冲突：' + conflicts.map(formatParallelConflictUi).join('；')); return }
        setModalError('')
        props.onSave(f)
      }
      const toggleMember = (sid) => {
        const cc = cands.find((x) => x.sessionId === sid)
        if (cc && cc.occupiedBy) return
        const has = f.members.some((m) => m.sessionId === sid)
        const members = has ? f.members.filter((m) => m.sessionId !== sid) : f.members.concat([{ sessionId: sid, note: '' }])
        const host = (has && f.hostSessionId === sid) ? 'none' : f.hostSessionId
        set({ members, host })
      }
      const setNote = (sid, note) => set({ members: f.members.map((m) => (m.sessionId === sid ? Object.assign({}, m, { note }) : m)) })
      const toggleSpecial = (id) => {
        const cur = normalizeSpecialReqs(f.specialRequirements)
        if (cur.includes(id)) { set({ specialRequirements: cur.filter((x) => x !== id) }); return }
        let next = cur.concat([id])
        if (id === 'readOnly') next = next.filter((x) => !SPECIAL_REQ_LOCKED.includes(x))
        set({ specialRequirements: normalizeSpecialReqs(next) })
      }
      const isSpecialLocked = (id) => f.specialRequirements.includes('readOnly') && SPECIAL_REQ_LOCKED.includes(id)
      return h(Modal, {
        title: '编辑阶段 · ' + (f.name || '（未命名）'), onClose: props.onClose, width: 760,
        footer: [
          h('button', { key: 'c', className: 'wm-btn', onClick: props.onClose }, '取消'),
          h('button', { key: 's', className: 'wm-btn primary', onClick: saveStage }, '保存阶段'),
        ],
      },
      modalError ? h('div', { className: 'wm-error' }, '⚠ ' + modalError) : null,
      myConflicts.length ? h('div', { className: 'wm-error', style: { marginTop: 0 } }, '⚠ ' + myConflicts.map(formatParallelConflictUi).join('；')) : null,
      h('div', { className: 'wm-row' }, h('div', { className: 'wm-row-label' }, '阶段名'), h('div', { className: 'wm-row-body' }, h('input', { className: 'wm-input', value: f.name, placeholder: '例如：方案评审', onChange: (e) => set({ name: e.target.value }) }))),
      h('div', { className: 'wm-row' }, h('div', { className: 'wm-row-label' }, '阶段目标'), h('div', { className: 'wm-row-body' }, h('textarea', { className: 'wm-textarea', rows: 2, value: f.goal, onChange: (e) => set({ goal: e.target.value }) }))),
      h('div', { className: 'wm-row' }, h('div', { className: 'wm-row-label' }, '阶段通用说明'), h('div', { className: 'wm-row-body' }, h('textarea', { className: 'wm-textarea', rows: 3, value: f.generalNotes, onChange: (e) => set({ generalNotes: e.target.value }) }))),
      h('div', { className: 'wm-row' }, h('div', { className: 'wm-row-label' }, '主持人'), h('div', { className: 'wm-row-body' }, h('select', { className: 'wm-select', value: f.hostSessionId, onChange: (e) => set({ hostSessionId: e.target.value }) },
        h('option', { value: 'none' }, '无主持人'), f.members.map((m) => { const c = candidateOfCache(cands, m.sessionId); return h('option', { key: m.sessionId, value: m.sessionId }, c ? c.title : m.sessionId) })))),
      h('div', { className: 'wm-row' }, h('div', { className: 'wm-row-label' }, '时限预算（分钟）'), h('div', { className: 'wm-row-body', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, h('input', { className: 'wm-input', style: { width: 140 }, type: 'number', min: 5, step: 5, value: f.timeLimitMin, placeholder: '如 15；不填=不限时', onChange: (e) => set({ timeLimitMin: e.target.value }) }), h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '按 5 分钟梯度：只接受 ≥5 且为 5 的整数倍（如 5、10、15…）；不填 = 不限时；填了运行视图才有时间条；到点只提醒主持人不自动结束。'))),
      h('div', { className: 'wm-row' }, h('div', { className: 'wm-row-label' }, '特殊要求'),
        h('div', { className: 'wm-row-body' },
          h('div', { className: 'wm-hint', style: { marginTop: 0, marginBottom: 6 } }, '勾选的项会以固定说明附在阶段 Agenda 里；不勾 = 无。要写别的要求请放进「阶段通用说明」。'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, SPECIAL_REQ_OPTIONS.map((o) => {
            const checked = f.specialRequirements.includes(o.id)
            const locked = isSpecialLocked(o.id)
            return h('label', { key: o.id, title: o.sentence, style: { display: 'flex', alignItems: 'flex-start', gap: 6, opacity: locked ? 0.45 : 1, cursor: locked ? 'not-allowed' : 'pointer' } },
              h('input', { type: 'checkbox', checked, disabled: locked, onChange: () => toggleSpecial(o.id) }),
              h('span', null,
                h('span', { style: { fontSize: 12.5, fontWeight: 500 } }, o.label),
                h('span', { className: 'wm-hint', style: { display: 'block', marginTop: 0 } }, o.sentence)))
          })),
          f.specialRequirements.includes('readOnly') ? h('div', { className: 'wm-hint' }, '已选「只读模式」：与它互斥的「允许修改/写入工作区文件」「允许执行终端命令」已禁用；取消只读后可再选。') : null)),
      h('div', { className: 'wm-row' }, h('div', { className: 'wm-row-label' }, '成员'), h('div', { className: 'wm-row-body' },
        h(MemberMultiSelect, {
          candidates: cands, value: f.members, conflictHintFor,
          onChange: (members) => {
            const host = (f.hostSessionId !== 'none' && !members.some((m) => m.sessionId === f.hostSessionId)) ? 'none' : f.hostSessionId
            set({ members, hostSessionId: host }); setModalError('')
          },
        }),
        h('div', { className: 'wm-hint', style: { marginTop: 2 } }, '点开下拉勾选成员，可搜索、全选当前结果或清空；已被其他大会占用的会话置灰并标注占用者，不可选。同层并行阶段只能共用主持人（同一会话须在这些阶段全部担任主持人），普通成员不得重复；不同层级可以复用成员。冲突时保存阶段会被拦截。'),
        f.members.map((m) => { const c = candidateOfCache(cands, m.sessionId); return h('div', { className: 'wm-member-row', key: m.sessionId }, h('div', { className: 'wm-member-name' }, c ? c.title : m.sessionId), h('textarea', { className: 'wm-textarea wm-note', rows: 1, value: m.note, placeholder: '分工备注（不限字数）', onChange: (e) => setNote(m.sessionId, e.target.value) })) })))
      )
    }

    function FlowModal(props) {
      const stages = props.stages
      const edges = props.edges
      const cands = props.candidates
      const [pos, setPos] = useState(() => {
        const p = {}
        stages.forEach((s, i) => { p[s.key] = { x: 38 + (i % 3) * 270, y: 38 + Math.floor(i / 3) * 156 } })
        return p
      })
      const [drag, setDrag] = useState(null)
      const [link, setLink] = useState(null)
      const [msg, setMsg] = useState('')
      const [editingKey, setEditingKey] = useState(null)
      const [view, setView] = useState({ zoom: 1, x: 0, y: 0 })
      const [pan, setPan] = useState(null)
      useEffect(() => {
        setPos((prev) => {
          let changed = false
          const n = Object.assign({}, prev)
          stages.forEach((s, i) => { if (!n[s.key]) { n[s.key] = { x: 38 + (i % 3) * 270, y: 38 + Math.floor(i / 3) * 156 }; changed = true } })
          return changed ? n : prev
        })
      }, [stages.length])

      const nm = (key) => { const s = stages.find((x) => x.key === key); return s ? (s.name || '（未命名）') : key }
      const canvasPoint = (e) => { const el = (e.currentTarget && e.currentTarget.closest) ? e.currentTarget.closest('.wm-flow-canvas') : null; const r = (el || e.currentTarget).getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.zoom, y: (e.clientY - r.top - view.y) / view.zoom } }
      const hasPath = (from, to) => {
        const seen = new Set(); const stack = [from]
        while (stack.length) {
          const cur = stack.pop()
          if (cur === to) return true
          if (seen.has(cur)) continue
          seen.add(cur)
          for (const ed of edges) if (ed.from === cur) stack.push(ed.to)
        }
        return false
      }
      const dupStage = (st) => {
        const key = 'copy-' + Date.now() + '-' + Math.floor(Math.random() * 900)
        const copy = Object.assign({}, st, { key, name: (st.name || '阶段') + ' 副本', members: (st.members || []).map((m) => ({ sessionId: m.sessionId, note: m.note || '' })) })
        props.setStages((prev) => prev.concat([copy]))
        const q = pos[st.key] || { x: 28, y: 28 }
        setPos((prev) => Object.assign({}, prev, { [key]: { x: q.x + 26, y: q.y + 26 } }))
        setMsg('已复制一张「' + (st.name || '阶段') + '」的相同卡片（无连线），拖动并连线即可使用。')
      }
      const delStage = (st) => {
        if (stages.length <= 1) { setMsg('至少保留一个阶段。'); return }
        props.setStages((prev) => prev.filter((x) => x.key !== st.key))
        props.setEdges((prev) => prev.filter((ed) => ed.from !== st.key && ed.to !== st.key))
        setPos((prev) => { const n = Object.assign({}, prev); delete n[st.key]; return n })
        setMsg('已删除阶段「' + (st.name || '未命名') + '」及其相连的连线。')
      }
      // Routing only depends on card positions / stages / edges — never on the dragging-link cursor.
      const flowLayout = useMemo(() => {
        const stageNodes = stages.map((s, i) => {
          const q = pos[s.key] || { x: 38 + (i % 3) * 270, y: 38 + Math.floor(i / 3) * 156 }
          return { id: s.key, x: q.x, y: q.y, w: FLOW_CARD_W, h: FLOW_CARD_H }
        })
        const stagePos = new Map(stageNodes.map((n) => [n.id, n]))
        const edgeRoutes = routeFlowEdges(stageNodes, edges)
        let maxX = 640, maxY = 360
        for (const n of stageNodes) { maxX = Math.max(maxX, n.x + n.w + 30); maxY = Math.max(maxY, n.y + n.h + 30) }
        return { stagePos, edgeRoutes, maxX, maxY }
      }, [stages, edges, pos])
      const { stagePos, edgeRoutes, maxX, maxY } = flowLayout

      const onCanvasMove = (e) => {
        if (pan) {
          setView((v) => Object.assign({}, v, { x: pan.ox + (e.clientX - pan.sx), y: pan.oy + (e.clientY - pan.sy) }))
          return
        }
        if (drag) {
          const nx = Math.max(2, drag.origX + (e.clientX - drag.startX) / view.zoom)
          const ny = Math.max(2, drag.origY + (e.clientY - drag.startY) / view.zoom)
          setPos((prev) => Object.assign({}, prev, { [drag.key]: { x: nx, y: ny } }))
        }
        if (link) { const p = canvasPoint(e); setLink({ from: link.from, side: link.side, sx: link.sx, sy: link.sy, x: p.x, y: p.y }) }
      }
      const onCanvasUp = (e) => {
        if (pan) { setPan(null); return }
        if (link) {
          const p = canvasPoint(e)
          const hit = stages.find((s) => { const q = pos[s.key] || { x: 0, y: 0 }; return p.x >= q.x && p.x <= q.x + FLOW_CARD_W && p.y >= q.y && p.y <= q.y + FLOW_CARD_H })
          if (hit && hit.key !== link.from) {
            if (edges.some((ed) => ed.from === link.from && ed.to === hit.key)) setMsg('这条连线已经存在：' + nm(link.from) + ' → ' + nm(hit.key))
            else if (hasPath(hit.key, link.from)) setMsg('不能连成环：' + nm(link.from) + ' → ' + nm(hit.key) + ' 会形成循环，连线已取消。')
            else { props.setEdges((prev) => prev.concat([{ from: link.from, to: hit.key }])); setMsg('已连线：' + nm(link.from) + ' → ' + nm(hit.key) + '（' + nm(hit.key) + ' 要等 ' + nm(link.from) + ' 完成后才能开始，并收到它的纪要）') }
          }
          setLink(null)
        }
        if (drag) setDrag(null)
      }
      const onCanvasDown = (e) => {
        if (e.button !== 0) return
        if (e.target && e.target.closest && e.target.closest('.wm-flow-card')) return
        setPan({ sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y })
      }
      const zoomBy = (dz) => setView((v) => Object.assign({}, v, { zoom: Math.max(0.4, Math.min(2, Math.round((v.zoom + dz) * 100) / 100)) }))
      const fitView = (e) => {
        const wrap = e.currentTarget.closest ? e.currentTarget.closest('.wm-flow-wrap') : null
        const cv = wrap ? wrap.querySelector('.wm-flow-canvas') : null
        const cw = cv ? cv.clientWidth : 800
        const ch = cv ? cv.clientHeight : 520
        let minX = Infinity, minY = Infinity, mx = -Infinity, my = -Infinity
        stages.forEach((s) => { const q = pos[s.key]; if (!q) return; minX = Math.min(minX, q.x); minY = Math.min(minY, q.y); mx = Math.max(mx, q.x + FLOW_CARD_W); my = Math.max(my, q.y + FLOW_CARD_H) })
        if (!isFinite(minX)) return
        const z = Math.max(0.4, Math.min(1.4, Math.min((cw - 50) / Math.max(1, mx - minX), (ch - 50) / Math.max(1, my - minY))))
        setView({ zoom: z, x: (cw - (mx - minX) * z) / 2 - minX * z, y: (ch - (my - minY) * z) / 2 - minY * z })
      }
      const portHalf = FLOW_PORT_SIZE / 2
      const ports = [
        { name: 'top', style: { left: FLOW_CARD_W / 2 - portHalf, top: -portHalf } },
        { name: 'right', style: { right: -portHalf, top: FLOW_CARD_H / 2 - portHalf } },
        { name: 'bottom', style: { left: FLOW_CARD_W / 2 - portHalf, bottom: -portHalf } },
        { name: 'left', style: { left: -portHalf, top: FLOW_CARD_H / 2 - portHalf } },
      ]
      let levelMap = new Map()
      try { levelMap = computeStageLevelsUi(stages, edges) } catch { /* cycle should be prevented by canvas */ }
      const parallelConflicts = findParallelConflictsUi(stages, edges, cands)
      return h('div', null,
        editingKey ? h(FlowStageEditModal, {
          stage: stages.find((s) => s.key === editingKey) || stages[0], candidates: cands,
          allStages: stages, edges, stageKey: editingKey,
          onClose: () => setEditingKey(null),
          onSave: (f) => { props.patchStage(editingKey, f); setEditingKey(null); setMsg('已保存阶段配置。') },
        }) : null,
        h(Modal, { title: '阶段流程 · 依赖与纪要流向（DAG）', onClose: props.onClose, width: 980, embedded: !!props.embedded,
          footer: [h('button', { key: 'c', className: 'wm-btn', onClick: props.onClose }, '完成')] },
          h('div', { className: 'wm-hint', style: { marginBottom: 4 } }, '拖卡片移动；从卡片四边的小圆点按住拖到另一个阶段上松手 → 连线。单向：方向只看起点→终点，与从哪个口拉出无关。会成环则连不上、线消失。点一下连线可删除它。'),
          h('div', { className: 'wm-hint', style: { marginBottom: 6 } }, '双击卡片编辑该阶段全部配置；右上角 ＋ 复制一张无连线的相同卡片；垃圾桶删除阶段（连同它的连线）。'),
          msg ? h('div', { className: 'wm-hint', style: { marginBottom: 6, color: 'var(--dsw-alias-state-warn-primary)' } }, msg) : null,
          parallelConflicts.length ? h('div', { className: 'wm-error', style: { marginBottom: 6, marginTop: 0 } }, '⚠ 同层并行成员冲突：' + parallelConflicts.map(formatParallelConflictUi).join('；')) : null,
          h('div', { className: 'wm-flow-wrap' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'wm-btn small', title: '缩小', onClick: () => zoomBy(-0.1) }, '－'),
              h('input', { type: 'range', min: 40, max: 200, step: 5, value: Math.round(view.zoom * 100), style: { width: 150 }, title: '缩放画布', onChange: (e) => setView((v) => Object.assign({}, v, { zoom: Math.max(0.4, Math.min(2, Number(e.target.value) / 100)) })) }),
              h('button', { type: 'button', className: 'wm-btn small', title: '放大', onClick: () => zoomBy(0.1) }, '＋'),
              h('span', { className: 'wm-hint', style: { marginTop: 0, minWidth: 40 } }, Math.round(view.zoom * 100) + '%'),
              h('button', { type: 'button', className: 'wm-btn small', onClick: () => setView({ zoom: 1, x: 0, y: 0 }) }, '100%'),
              h('button', { type: 'button', className: 'wm-btn small', onClick: fitView }, '适应画布'),
              h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '空白处按住拖动 = 平移画布；用滑杆 / ＋－ / 适应画布 缩放')),
            h('div', { className: 'wm-flow-canvas', style: { position: 'relative', width: '100%', height: 520, overflow: 'hidden', border: '1px dashed var(--dsw-alias-border-l2)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-2)', cursor: pan ? 'grabbing' : 'grab' },
              onMouseDown: onCanvasDown, onMouseMove: onCanvasMove, onMouseUp: onCanvasUp, onMouseLeave: () => { setDrag(null); setLink(null); setPan(null) } },
              h('div', { className: 'wm-flow-world', style: { position: 'absolute', left: 0, top: 0, width: maxX, height: maxY, transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.zoom + ')', transformOrigin: '0 0' } },
                h('svg', { width: maxX, height: maxY, style: { position: 'absolute', left: 0, top: 0, pointerEvents: 'none', zIndex: 2, overflow: 'visible' } },
              h('defs', null, h('marker', { id: 'wm-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' }, h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: 'var(--dsw-alias-brand-primary)' }))),
              edges.map((ed, i) => {
                const route = edgeRoutes[i]
                if (!route) return null
                return h('path', { key: i, d: route.d, fill: 'none', stroke: 'var(--dsw-alias-brand-primary)', strokeWidth: 1.4, strokeLinejoin: 'round', strokeLinecap: 'round', markerEnd: 'url(#wm-arrow)', style: { pointerEvents: 'stroke', cursor: 'pointer' }, onClick: () => { props.setEdges((prev) => prev.filter((x) => !(x.from === ed.from && x.to === ed.to))); setMsg('已删除连线：' + nm(ed.from) + ' → ' + nm(ed.to)) } })
              }),
              link && pos[link.from] ? h('line', { x1: link.sx != null ? link.sx : pos[link.from].x + FLOW_CARD_W / 2, y1: link.sy != null ? link.sy : pos[link.from].y + FLOW_CARD_H / 2, x2: link.x, y2: link.y, stroke: 'var(--dsw-alias-brand-primary)', strokeWidth: 1.3, strokeDasharray: '5 4', strokeLinecap: 'round', style: { pointerEvents: 'none' } }) : null),
            stages.map((s, i) => {
              const q = stagePos.get(s.key) || { x: 38 + (i % 3) * 270, y: 38 + Math.floor(i / 3) * 156 }
              const host = s.hostSessionId && s.hostSessionId !== 'none' ? ((candidateOfCache(cands, s.hostSessionId) || {}).title || s.hostSessionId) : '无主持人'
              return h('div', { key: s.key, className: 'wm-flow-card', style: { position: 'absolute', left: q.x, top: q.y, width: FLOW_CARD_W, height: FLOW_CARD_H, boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, padding: '8px 10px', cursor: 'move', userSelect: 'none', overflow: 'visible' },
                onMouseDown: (e) => { if (e.button !== 0) return; setDrag({ key: s.key, startX: e.clientX, startY: e.clientY, origX: q.x, origY: q.y }) },
                onDoubleClick: () => setEditingKey(s.key),
              },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                h('span', { style: { fontWeight: 600, fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 140 } }, s.name || ('阶段 ' + (i + 1))),
                h('span', { style: { display: 'flex', gap: 4, alignItems: 'center' } },
                  h('button', { type: 'button', title: '复制这个阶段（复制一张无连线的相同卡片）', onClick: (e) => { e.stopPropagation(); dupStage(s) }, onMouseDown: (e) => e.stopPropagation(), style: { width: 20, height: 20, borderRadius: '50%', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', cursor: 'pointer', fontSize: 12, lineHeight: 1, padding: 0 } }, '＋'),
                  h('button', { type: 'button', title: '删除阶段（连同与它相连的线）', onClick: (e) => { e.stopPropagation(); delStage(s) }, onMouseDown: (e) => e.stopPropagation(), style: { border: 'none', background: 'none', cursor: 'pointer', fontSize: 12, padding: 0 } }, '🗑'))),
              h('div', { style: { marginTop: 3, fontSize: 11.5, lineHeight: 1.35, color: 'var(--dsw-alias-label-secondary)', maxHeight: 32, overflow: 'hidden' } }, s.goal || '（未填阶段目标）'),
              h('div', { style: { marginTop: 2, fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, '主持人：' + host + ' · 第 ' + (levelMap.get(s.key) || '?') + ' 层'),
              ports.map((p) => h('div', { key: p.name, title: '按住拖到另一个阶段上松手即可连线（方向：本阶段 → 目标阶段）', onMouseDown: (e) => { e.stopPropagation(); e.preventDefault(); const pt = canvasPoint(e); const sx = p.name === 'left' ? q.x : p.name === 'right' ? q.x + FLOW_CARD_W : q.x + FLOW_CARD_W / 2; const sy = p.name === 'top' ? q.y : p.name === 'bottom' ? q.y + FLOW_CARD_H : q.y + FLOW_CARD_H / 2; setLink({ from: s.key, side: p.name, sx, sy, x: pt.x, y: pt.y }) }, onDoubleClick: (e) => e.stopPropagation(), style: Object.assign({ position: 'absolute', width: FLOW_PORT_SIZE, height: FLOW_PORT_SIZE, borderRadius: '50%', background: 'var(--dsw-alias-brand-primary)', border: '1.5px solid var(--dsw-alias-bg-layer-1)', boxSizing: 'border-box', cursor: 'crosshair', zIndex: 1, opacity: 0.9 }, p.style) }))
            ) })
              )
            )
          )
        )
      )
    }

    function NewMeetingTab(props) {
      const candData = api.getCandidates()
      const candidates = candData.list
      const [title, setTitle] = useState('')
      const [goal, setGoal] = useState('')
      const [generalNotes, setGeneralNotes] = useState('')
      const [enablePublicPool, setEnablePublicPool] = useState(false)
      const [enablePublicPoolReminder, setEnablePublicPoolReminder] = useState(false)
      const [reminderSec, setReminderSec] = useState('60')
      const [stages, setStages] = useState(() => [emptyStage(1)])
      const [nextKey, setNextKey] = useState(2)
      const [modal, setModal] = useState(null)
      const [error, setError] = useState('')
      const [edges, setEdges] = useState([])
      const [busy, setBusy] = useState(false)

      const patchStage = (key, patch) => setStages((prev) => prev.map((s) => (s.key === key ? Object.assign({}, s, patch) : s)))
      const addStage = () => { setStages((prev) => prev.concat([emptyStage(nextKey)])); setNextKey((k) => k + 1) }
      const removeStage = (key) => { setStages((prev) => prev.length <= 1 ? prev : prev.filter((s) => s.key !== key)); setEdges((prev) => prev.filter((e) => e.from !== key && e.to !== key)) }
      const parallelConflicts = findParallelConflictsUi(stages, edges, candidates)

      const toggleMember = (key, sid) => {
        const st = stages.find((x) => x.key === key)
        if (!st) return
        const has = st.members.some((m) => m.sessionId === sid)
        const members = has ? st.members.filter((m) => m.sessionId !== sid) : st.members.concat([{ sessionId: sid, note: '' }])
        const host = (has && st.hostSessionId === sid) ? 'none' : st.hostSessionId
        patchStage(key, { members, hostSessionId: host })
      }
      const setNote = (key, sid, note) => {
        const st = stages.find((x) => x.key === key)
        if (!st) return
        patchStage(key, { members: st.members.map((m) => (m.sessionId === sid ? Object.assign({}, m, { note }) : m)) })
      }
      const togglePublicPool = (checked) => {
        setEnablePublicPool(checked)
        if (!checked) setEnablePublicPoolReminder(false)
      }
      const togglePublicPoolReminder = (checked) => {
        if (!enablePublicPool) return
        setEnablePublicPoolReminder(checked)
      }

      const start = async () => {
        if (busy) return
        setError('')
        if (!title.trim()) return setError('请填写大会标题。')
        if (!goal.trim()) return setError('请填写整体目标。')
        if (enablePublicPool && enablePublicPoolReminder) {
          const rs = Number(reminderSec)
          if (!Number.isInteger(rs) || rs < 1 || rs > 3600) return setError('公开池提醒周期必须是 1–3600 的整数秒（默认 60）。')
        }
        for (let i = 0; i < stages.length; i++) {
          const s = stages[i]
          if (!s.goal.trim()) return setError('阶段 ' + (i + 1) + '：请填写阶段目标。')
          if (s.members.length === 0) return setError('阶段 ' + (i + 1) + '：至少选择 1 名成员。')
          if (s.timeLimitMin !== '' && s.timeLimitMin !== null && s.timeLimitMin !== undefined) {
            const tl = Number(s.timeLimitMin)
            if (!Number.isInteger(tl) || tl < 5 || tl % 5 !== 0) return setError('阶段 ' + (i + 1) + '：时限预算必须是 ≥5 且为 5 的倍数的整数分钟（如 5、10、15…），或留空表示不限时。')
          }
        }
        const pc = findParallelConflictsUi(stages, edges, candidates)
        if (pc.length) return setError('同层并行阶段成员冲突：' + pc.map(formatParallelConflictUi).join('；'))
        setBusy(true)
        try {
          const draft = {
            title: title.trim(), goal: goal.trim(), generalNotes,
            stages: stages.map((s) => ({
              key: s.key,
              name: s.name || '',
              goal: s.goal,
              generalNotes: s.generalNotes || '',
              hostSessionId: s.hostSessionId === 'none' ? null : (s.hostSessionId || null),
              timeLimitMin: s.timeLimitMin ? (Number(s.timeLimitMin) || null) : null,
              specialRequirements: normalizeSpecialReqs(s.specialRequirements),
              members: (s.members || []).map((m) => ({ sessionId: m.sessionId, note: m.note || '' })),
            })),
            edges: (edges || []).map((e) => ({ from: e.from, to: e.to })),
            enable_public_pool: enablePublicPool,
            enable_public_pool_reminder: enablePublicPool && enablePublicPoolReminder,
            public_reminder_interval_sec: enablePublicPool && enablePublicPoolReminder ? Number(reminderSec) : 60,
          }
          const r = await api.createMeetingAndStart(draft)
          if (!r || !r.ok) { setError((r && r.error) || '创建大会失败'); return }
          if (props.onStarted) props.onStarted(r.meeting && r.meeting.id)
          // 创建成功才复位（host 已接收）；失败保留表单与错误
          setTitle('')
          setGoal('')
          setGeneralNotes('')
          setEnablePublicPool(false)
          setEnablePublicPoolReminder(false)
          setReminderSec('60')
          setStages([emptyStage(1)])
          setNextKey(2)
          setEdges([])
          setError('')
        } catch (e) {
          setError(String((e && e.message) || e))
        } finally {
          setBusy(false)
        }
      }

      return h('div', null,
        modal ? h(TextEditorModal, {
          title: modal.title, hint: modal.hint, initial: modal.initial, placeholder: modal.placeholder,
          onClose: () => setModal(null),
          onSave: (v) => { modal.onSave(v); setModal(null) },
        }) : null,

        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-card-title' }, '大会信息'),
          h('div', { className: 'wm-row' },
            h('div', { className: 'wm-row-label' }, '大会标题'),
            h('div', { className: 'wm-row-body' }, h('input', { className: 'wm-input', value: title, placeholder: '例如：v0.1.0 方案评审', onChange: (e) => setTitle(e.target.value) }))),
          h('div', { className: 'wm-row' },
            h('div', { className: 'wm-row-label' }, '整体目标'),
            h('div', { className: 'wm-row-body' }, h('textarea', { className: 'wm-textarea', rows: 2, value: goal, placeholder: '这场大会要达成什么？', onChange: (e) => setGoal(e.target.value) }))),
          h('div', { className: 'wm-row' },
            h('div', { className: 'wm-row-label' }, '大会通用说明'),
            h('div', { className: 'wm-row-body' },
              h('div', { className: 'wm-preview' }, generalNotes || '（空）'),
              h('div', { style: { marginTop: 6 } }, h('button', { className: 'wm-btn small', onClick: () => setModal({ title: '编辑 · 大会通用说明', hint: '不限字数；会随 Conference Summary 发给每个成员（弹窗编辑）。', initial: generalNotes, onSave: setGeneralNotes }) }, '编辑')))),
          h('div', { className: 'wm-row' },
            h('div', { className: 'wm-row-label' }, '公开池'),
            h('div', { className: 'wm-row-body' },
              h('label', { title: 'enable_public_pool：关闭时只允许明确指定接收方的私密消息（可选本阶段全体收件人）；开启后才允许公开消息与公开池。', style: { display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: enablePublicPool, onChange: (e) => togglePublicPool(e.target.checked) }),
                h('span', { style: { fontSize: 12.5, fontWeight: 500 } }, '启用公开池'),
                h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '允许公开消息与公开池')),
              h('label', { title: 'enable_public_pool_reminder：仅启用公开池时可选；只发简短的新消息提示，不带正文；开启会增加 Token 消耗。', style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, cursor: enablePublicPool ? 'pointer' : 'not-allowed', opacity: enablePublicPool ? 1 : 0.45 } },
                h('input', { type: 'checkbox', checked: enablePublicPool && enablePublicPoolReminder, disabled: !enablePublicPool, onChange: (e) => togglePublicPoolReminder(e.target.checked) }),
                h('span', { style: { fontSize: 12.5, fontWeight: 500 } }, '公开池新消息提醒')),
              h('div', { className: 'wm-hint', style: { marginTop: 4 } }, '仅启用公开池时可选；只发简短的新消息提示，不带正文；开启会增加 Token 消耗。'),
              h('div', { className: 'wm-flex', style: { alignItems: 'center', gap: 8, marginTop: 6, opacity: enablePublicPool && enablePublicPoolReminder ? 1 : 0.5 } },
                h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '提醒周期（秒）'),
                h('input', { className: 'wm-input', type: 'number', min: 1, max: 3600, step: 1, style: { width: 96 }, value: reminderSec, disabled: !(enablePublicPool && enablePublicPoolReminder), onChange: (e) => setReminderSec(e.target.value) }),
                h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '默认 60 秒（1–3600 的整数；仅开启提醒时生效）'))))
        ),

        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-between', style: { marginBottom: 8 } },
            h('div', { className: 'wm-card-title', style: { margin: 0 } }, '阶段流程 · 在画布上搭流程'),
            h('div', { className: 'wm-flex' },
              h('button', { className: 'wm-btn small', onClick: addStage }, '＋ 添加阶段'))),
          h('div', { className: 'wm-hint', style: { marginBottom: 6 } }, '先在画布上摆好阶段卡片、连好线（方向和成环规则见画布内提示）；再双击小卡片打开「编辑阶段」弹窗，填阶段名/目标/主持人/成员/时限预算（分钟）/特殊要求。时限预算按 5 分钟梯度（≥5 且为 5 的倍数，如 5、10、15…）；不填=不限时；填了运行视图才会显示时间条。'),
          h(FlowModal, { stages, edges, setStages, setEdges, candidates, patchStage, embedded: true })
        ),
        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-card-title' }, '默认规范（所有大会自带，随 Summary 发出）'),
          h('ol', { className: 'wm-norms' }, DEFAULT_NORMS.map((n, i) => h('li', { key: i }, n)))),

        parallelConflicts.length ? h('div', { className: 'wm-error' }, '⚠ 同层并行阶段成员冲突：' + parallelConflicts.map(formatParallelConflictUi).join('；')) : null,
        error ? h('div', { className: 'wm-error' }, '⚠ ' + error) : null,
        h('div', { className: 'wm-flex', style: { marginTop: 4 } },
          h('button', { className: 'wm-btn primary', disabled: busy, onClick: start }, busy ? '正在创建…' : '创建并启动大会'),
          h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '提交到真实 host：创建后自动启动；若成员被其他大会占用，会进入等待队列（PAUSED · lock_conflict），等锁空闲自动开始。'))
      )
    }

    function candidateOfCache(candidates, sid) { return candidates.find((c) => c.sessionId === sid) }

    // ------------------------------- 页签 2：运行视图 -------------------------------
    const STAGE_STATE = {
      COMPLETED: { label: '已完成', tone: 'ok' }, ACTIVE: { label: '进行中', tone: 'warn' },
      NOT_STARTED: { label: '未开始', tone: 'idle' }, BLOCKED: { label: '受阻', tone: 'err' }, STOPPED: { label: '已停止（待处理）', tone: 'err' },
      SKIPPED: { label: '已跳过（未展开）', tone: 'idle' },
    }
    const MEMBER_STATE = {
      running: { label: '发言中', tone: 'brand' }, idle: { label: '空闲', tone: 'idle' },
      waiting_approval: { label: '等待授权', tone: 'warn' }, done: { label: '已结束', tone: 'idle' },
      waiting_user: { label: '等待用户输入', tone: 'warn' }, stale: { label: '会话不可用', tone: 'err' },
    }
    const MSG_STATE = {
      DELIVERED: { label: '已送达', tone: 'ok' }, QUEUED: { label: '排队中', tone: 'warn' },
      FAILED: { label: '失败', tone: 'err' }, CANCELLED: { label: '已取消', tone: 'idle' },
    }
    const ACK_LABEL = { UNCONFIRMED: '未确认', ACKNOWLEDGED: '已收', RESPONDED: '已回应', RESOLVED: '已处理' }
    const MEETING_STATE = { ACTIVE: { label: '进行中', tone: 'ok' }, PAUSED: { label: '已暂停', tone: 'warn' }, CLOSING: { label: '收尾中（CLOSING）', tone: 'warn' }, CLOSED: { label: '已结束', tone: 'idle' }, DRAFT: { label: '草稿', tone: 'idle' } }
    const STAGE_RESULTS = {
      completed: { label: '完成', tone: 'ok' }, partial: { label: '部分完成', tone: 'warn' },
      abandoned: { label: '放弃', tone: 'err' }, failed: { label: '失败', tone: 'err' }, blocked: { label: '受阻', tone: 'err' },
    }

    function SummaryFormModal(props) {
      const st = props.stage
      const [result, setResult] = useState('completed')
      const [output, setOutput] = useState('')
      const [paths, setPaths] = useState('')
      const [handoff, setHandoff] = useState('')
      const [partialWhy, setPartialWhy] = useState('')
      const [reason, setReason] = useState('')
      const [err, setErr] = useState('')
      const [busy, setBusy] = useState(false)
      const needReason = result === 'abandoned' || result === 'failed' || result === 'blocked'
      const submit = async () => {
        if (busy) return
        if (!output.trim()) return setErr('请填写产出总结。')
        if (result === 'partial' && !partialWhy.trim()) return setErr('「部分完成」必须填写：为什么是部分完成（向下一个阶段交接）。')
        if (needReason && !reason.trim()) return setErr('请填写原因。')
        if (!handoff.trim()) return setErr('请填写交接内容。')
        setErr('')
        setBusy(true)
        try {
          const r = await props.onSubmit({ result, output, paths, handoff, partialWhy, reason })
          if (r && r.ok === false) setErr(r.error || '提交阶段纪要失败')
        } catch (e) {
          setErr(String((e && e.message) || e))
        } finally { setBusy(false) }
      }
      return h(Modal, {
        title: '结束阶段 · 填写阶段纪要 · ' + st.title, onClose: props.onClose, width: 700,
        footer: [
          h('button', { key: 'c', className: 'wm-btn', disabled: busy, onClick: props.onClose }, '取消'),
          h('button', { key: 's', className: 'wm-btn primary', disabled: busy, onClick: submit }, busy ? '提交中…' : '提交阶段纪要'),
        ],
      },
      h('div', { className: 'wm-hint', style: { marginBottom: 8 } }, '有关键项或阻塞项未能在本阶段完成时，必须选「放弃」，不能选「部分完成」。「部分完成」只能用于目标大体达成、仍有非阻塞缺口的情况。'),
      h('div', null,
        h('label', { className: 'wm-label' }, '完成状态 *'),
        h('select', { className: 'wm-select', value: result, onChange: (e) => setResult(e.target.value) },
          Object.keys(STAGE_RESULTS).map((k) => h('option', { key: k, value: k }, STAGE_RESULTS[k].label + '（' + k + '）')))),
      h('div', null, h('label', { className: 'wm-label' }, '产出总结 *'), h('textarea', { className: 'wm-textarea', rows: 3, value: output, onChange: (e) => setOutput(e.target.value) })),
      h('div', null, h('label', { className: 'wm-label' }, '产出位置 / 路径（可选，每行一条）'), h('textarea', { className: 'wm-textarea', rows: 2, placeholder: '文件 / 目录 / 文档链接', value: paths, onChange: (e) => setPaths(e.target.value) })),
      h('div', null, h('label', { className: 'wm-label' }, '交接内容 *（给下一阶段的人交代什么）'), h('textarea', { className: 'wm-textarea', rows: 3, value: handoff, onChange: (e) => setHandoff(e.target.value) })),
      result === 'partial' ? h('div', null, h('label', { className: 'wm-label' }, '为什么是部分完成 *（向下一阶段交接）'), h('textarea', { className: 'wm-textarea', rows: 2, value: partialWhy, onChange: (e) => setPartialWhy(e.target.value) })) : null,
      needReason ? h('div', null, h('label', { className: 'wm-label' }, '原因 *'), h('textarea', { className: 'wm-textarea', rows: 2, value: reason, onChange: (e) => setReason(e.target.value) })) : null,
      err ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12.5, marginTop: 8 } }, '⚠ ' + err) : null)
    }

    // 用户 → 当前阶段会话：走插件转达（发送方标记为 user；queue=插件 inbox+门铃+conference_wait，interrupt=插件 steer 直接送达）
    function SendMessageModal(props) {
      const { meeting, stage, onClose } = props
      const poolEnabled = meeting.enable_public_pool === true
      const members = (stage.members || []).map((mm) => {
        const m = (meeting.members || []).find((x) => x.sessionId === mm.sessionId) || { sessionId: mm.sessionId, title: mm.sessionId, mode: 'standard' }
        return { sessionId: m.sessionId, title: m.title, mode: m.mode }
      }).filter((m) => m.sessionId !== 'user')
      const ids = members.map((m) => m.sessionId)
      const [recipients, setRecipients] = useState([])
      const [visibility, setVisibility] = useState('private')
      const [delivery, setDelivery] = useState('queue')
      const [body, setBody] = useState('')
      const [err, setErr] = useState('')
      const [busy, setBusy] = useState(false)
      const allChecked = ids.length > 0 && ids.every((id) => recipients.includes(id))
      const toggleAll = (checked) => setRecipients(checked ? ids.slice() : [])
      const toggleOne = (sid) => setRecipients((prev) => (prev.includes(sid) ? prev.filter((x) => x !== sid) : prev.concat([sid])))
      const submit = async () => {
        if (busy) return
        if (!recipients.length) return setErr('请至少选择 1 位接收人。')
        if (!body.trim()) return setErr('请填写消息内容。')
        setErr('')
        setBusy(true)
        try {
          const r = await api.sendUserMessage(meeting.id, stage.id, {
            recipients: members.filter((m) => recipients.includes(m.sessionId)).map((m) => m.sessionId),
            visibility: poolEnabled ? visibility : 'private', delivery: delivery, body: body.trim(),
          })
          if (!r || !r.ok) { setErr((r && r.error) || '发送失败'); return }
          onClose()
        } catch (e) {
          setErr(String((e && e.message) || e))
        } finally { setBusy(false) }
      }
      return h(Modal, {
        title: '发送消息 · 用户 → ' + stage.title, onClose, width: 640,
        footer: [
          h('button', { key: 'c', className: 'wm-btn', disabled: busy, onClick: onClose }, '取消'),
          h('button', { key: 's', className: 'wm-btn primary', disabled: busy, onClick: submit }, busy ? '发送中…' : '发送'),
        ],
      },
      h('div', { className: 'wm-hint', style: { marginTop: 0, marginBottom: 6 } }, '你（用户）经插件转达消息给当前阶段的会话（发送方标记为本机用户；排队走会议收件箱与门铃，插话走插件 steer）。不能发给自己（user 不可选）。'),
      h('div', { className: 'wm-label' }, '接收人（可多选）'),
      members.length === 0
        ? h('div', { className: 'wm-hint' }, '当前阶段没有可选的成员会话（user 不可选）。')
        : h('div', { className: 'wm-cands' },
          h('label', { className: 'wm-cand' + (allChecked ? ' selected' : '') },
            h('input', { type: 'checkbox', checked: allChecked, onChange: (e) => toggleAll(e.target.checked) }),
            h('span', { className: 'wm-cand-name' }, 'all'),
            h('span', { className: 'wm-mode' }, '本阶段全部 ' + members.length + ' 名成员')),
          members.map((m) => {
            const checked = recipients.includes(m.sessionId)
            return h('label', { key: m.sessionId, className: 'wm-cand' + (checked ? ' selected' : '') },
              h('input', { type: 'checkbox', checked, onChange: () => toggleOne(m.sessionId) }),
              h('span', { className: 'wm-cand-name' }, m.title),
              h('span', { className: 'wm-mode' }, '[' + (MODE_LABEL[m.mode] || m.mode) + '] ' + shortSid(m.sessionId)))
          })),
      h('div', { style: { marginTop: 10 } },
        h('div', { className: 'wm-label' }, '可见性'),
        h('label', { title: poolEnabled ? '' : '本会未启用公开池，仅可私密发送', style: { marginRight: 16, opacity: poolEnabled ? 1 : 0.45, cursor: poolEnabled ? 'pointer' : 'not-allowed' } },
          h('input', { type: 'radio', name: 'wm-send-vis', disabled: !poolEnabled, checked: poolEnabled && visibility === 'public', onChange: () => { if (poolEnabled) setVisibility('public') } }), ' 公开（本阶段）'),
        h('label', null,
          h('input', { type: 'radio', name: 'wm-send-vis', checked: visibility === 'private' || !poolEnabled, onChange: () => setVisibility('private') }), ' 私密'),
        !poolEnabled ? h('div', { className: 'wm-hint', style: { marginTop: 4 } }, '本会未启用公开池，仅可私密发送。') : null),
      h('div', { style: { marginTop: 8 } },
        h('div', { className: 'wm-label' }, '发送方式'),
        h('label', { style: { marginRight: 16 } },
            h('input', { type: 'radio', name: 'wm-send-del', checked: delivery === 'queue', onChange: () => setDelivery('queue') }), ' 排队发送（插件转达 · 对方 conference_wait 取回）'),
        h('label', null,
            h('input', { type: 'radio', name: 'wm-send-del', checked: delivery === 'interrupt', onChange: () => setDelivery('interrupt') }), ' 优先插话（插件转达 · 直接 steer 送入当前轮）'),
        h('div', { className: 'wm-hint', style: { marginTop: 4 } }, '两种都经鲸鱼娘大会插件转达，发送方标记为「用户」；排队消息等对方 conference_wait 取回才算送达，插话直接送达当前轮。')),
      h('div', { style: { marginTop: 8 } },
        h('div', { className: 'wm-label' }, '消息内容'),
        h('textarea', { className: 'wm-textarea', rows: 5, value: body, placeholder: '写给本阶段成员的话…', onChange: (e) => setBody(e.target.value) })),
      err ? h('div', { className: 'wm-error', style: { position: 'static', marginTop: 8 } }, '⚠ ' + err) : null)
    }

    // 用户待阅：发给用户的消息（来自当前阶段或本会）· 按时间升序 · 可答复
    function UserInboxModal(props) {
      const { meeting, stage, onClose } = props
      const items = api.getUserInbox(meeting.id, stage.id)
      const [editing, setEditing] = useState(null)
      const [draft, setDraft] = useState('')
      const [err, setErr] = useState('')
      const [busy, setBusy] = useState(false)
      const [acking, setAcking] = useState(null)
      const tail = (sid) => { const t = String(sid || ''); return t.length > 6 ? '…' + t.slice(-6) : t }
      const begin = (id) => { setEditing(id); setDraft(''); setErr('') }
      const cancel = () => { setEditing(null); setDraft(''); setErr('') }
      const send = async (it, delivery) => {
        if (busy) return
        if (!draft.trim()) { setErr('请填写答复内容。'); return }
        setErr('')
        setBusy(true)
        try {
          const r = await api.replyUserInbox(meeting.id, stage.id, it.id, { body: draft.trim(), delivery: delivery })
          if (!r || !r.ok) { setErr((r && r.error) || '答复发送失败'); return }
          setEditing(null)
          setDraft('')
        } catch (e) {
          setErr(String((e && e.message) || e))
        } finally { setBusy(false) }
      }
      const acknowledge = async (it) => {
        if (busy || acking) return
        setErr('')
        setAcking(it.id)
        try {
          const r = await api.ackUserInbox(meeting.id, stage.id, it.id)
          if (!r || !r.ok) { setErr((r && r.error) || '知悉回执发送失败'); return }
        } catch (e) {
          setErr(String((e && e.message) || e))
        } finally { setAcking(null) }
      }
      return h(Modal, {
        title: '用户待阅 · ' + stage.title + '（' + items.length + ' 条）', onClose, width: 720,
        footer: [h('button', { key: 'c', className: 'wm-btn', onClick: onClose }, '关闭')],
      },
      h('div', { className: 'wm-hint', style: { marginTop: 0, marginBottom: 8 } }, '发给用户的消息（来自本阶段或本会）· 按时间升序 · 点「已知悉」会以用户名义经插件转达给原发送方一条知悉回执（无需再用大会消息工具答复），并清除该条待阅；答复会发回原发送方并清除这一条待阅；取消只收起编辑。'),
      err ? h('div', { className: 'wm-error', style: { position: 'static', marginBottom: 8, marginTop: 0 } }, '⚠ ' + err) : null,
      items.length === 0 ? h('div', { className: 'wm-empty' }, '暂无待阅消息。') : h('div', { className: 'wm-stack' }, items.map((it) => {
        const isEditing = editing === it.id
        return h('div', { key: it.id, style: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 9, padding: '10px 12px', background: 'var(--dsw-alias-bg-layer-2)' } },
          h('div', { className: 'wm-between', style: { alignItems: 'flex-start', gap: 8 } },
            h('div', null,
              h('div', { style: { fontWeight: 600, fontSize: 12.5 } }, it.fromTitle, ' ', h('span', { className: 'wm-mode' }, tail(it.fromSessionId))),
              h('div', { className: 'wm-hint', style: { marginTop: 0 } }, new Date(it.ts).toLocaleString() + ' · ' + it.id)),
            h('div', { className: 'wm-flex' },
              h('span', { className: 'wm-pill ' + (it.visibility === 'public' ? '' : 'brand') }, it.visibility === 'public' ? '公开' : '私密'),
              h('button', { className: 'wm-btn small', disabled: busy || acking === it.id, title: '以用户名义告知原发送方已知悉这条消息（知悉回执；无需使用大会消息工具答复）', onClick: () => acknowledge(it) }, acking === it.id ? '发送中…' : '已知悉'),
              isEditing ? null : h('button', { className: 'wm-btn small', onClick: () => begin(it.id) }, '答复'))),
          h('div', { className: 'wm-pre', style: { marginTop: 6 } }, it.content),
          isEditing ? h('div', { style: { marginTop: 8 } },
            h('textarea', { className: 'wm-textarea', rows: 3, value: draft, placeholder: '答复 ' + it.fromTitle + ' …', onChange: (e) => setDraft(e.target.value) }),
            h('div', { className: 'wm-flex', style: { marginTop: 6 } },
              h('button', { className: 'wm-btn small', disabled: busy, onClick: () => send(it, 'queue') }, busy ? '发送中…' : '发送(排队)'),
              h('button', { className: 'wm-btn small primary', disabled: busy, onClick: () => send(it, 'interrupt') }, '发送(插话)'),
              h('button', { className: 'wm-btn small', disabled: busy, onClick: cancel }, '取消'))) : null)
      })))
    }

    function TimeLimitModal(props) {
      const { meeting, stage, onClose } = props
      const currentMin = stage.timeLimitMs ? Math.round(stage.timeLimitMs / 60000) : null
      const nowRef = meeting.pausedAt || Date.now()
      const elapsedMs = Math.max(0, nowRef - (stage.startedAt || nowRef))
      const [val, setVal] = useState(currentMin ? String(currentMin) : '')
      const [err, setErr] = useState('')
      const [busy, setBusy] = useState(false)
      const fmt = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') }
      const submit = async () => {
        if (busy) return
        setErr('')
        const raw = String(val).trim()
        const n = Number(raw)
        if (!raw || !Number.isInteger(n) || n < 5 || n % 5 !== 0) { setErr('时限预算必须是 ≥5 且为 5 的倍数的整数分钟（如 5、10、15…）。'); return }
        setBusy(true)
        try {
          const r = await api.setStageTimeLimit(meeting.id, stage.id, n)
          if (!r || !r.ok) { setErr((r && r.error) || '设置时限失败'); return }
          onClose()
        } catch (e) { setErr(String((e && e.message) || e)) } finally { setBusy(false) }
      }
      return h(Modal, {
        title: (currentMin ? '修改阶段时限' : '设置阶段时限') + ' · ' + stage.title, onClose, width: 580,
        footer: [
          h('button', { key: 'c', className: 'wm-btn', onClick: onClose }, '取消'),
          h('button', { key: 's', className: 'wm-btn primary', disabled: busy, onClick: submit }, busy ? '保存中…' : '保存时限'),
        ],
      },
      h('div', { className: 'wm-hint', style: { marginTop: 0, marginBottom: 8 } }, '当前阶段已消耗（活跃时间）：' + fmt(elapsedMs) + ' · 现有预算：' + (currentMin ? currentMin + ' 分钟' : '未设（不限时）')),
      h('div', null, h('label', { className: 'wm-label' }, '时限预算（分钟）· 按 5 分钟梯度，≥5 且为 5 的倍数'), h('input', { className: 'wm-input', type: 'number', min: 5, step: 5, value: val, placeholder: '如 15', onChange: (e) => { setVal(e.target.value); setErr('') } })),
      h('div', { className: 'wm-hint', style: { marginTop: 8 } }, '时限从阶段启动时间起算，已消耗的时间照常计入（暂停期间不计时）；可以填得比已消耗时间大，也可以小于/等于已消耗时间（那就算已超时）。'),
      h('div', { className: 'wm-hint', style: { marginTop: 4 } }, '之前因没设时限而错过的 10%、20%…档位不会补发；只会在设置之后新跨到的档位触发提醒（已超时则按超时逻辑继续，同样不补发旧档）。'),
      h('div', { className: 'wm-hint', style: { marginTop: 4 } }, '设置后大会仍保持暂停，点「继续」才恢复计时与提醒。'),
      err ? h('div', { className: 'wm-error', style: { position: 'static', marginTop: 8, marginBottom: 0 } }, '⚠ ' + err) : null)
    }

    function RunViewTab(props) {
      const [, setTick] = useState(0)
      const [confirmStop, setConfirmStop] = useState(false)
      const [viewStageId, setViewStageId] = useState(null)
      const [stageMinutes, setStageMinutes] = useState(null)
      const [allMsgsOpen, setAllMsgsOpen] = useState(false)
      const [sendOpen, setSendOpen] = useState(false)
      const [inboxOpen, setInboxOpen] = useState(false)
      const [fillStage, setFillStage] = useState(null)
      const [meetingId, setMeetingId] = useState(props && props.initialMeetingId ? props.initialMeetingId : null)
      const [acting, setActing] = useState(null)
      const [actionError, setActionError] = useState('')
      const [confirmFinish, setConfirmFinish] = useState(false)
      const [timeLimitOpen, setTimeLimitOpen] = useState(false)
      const flowRef = useRef(null)
      const [flowLines, setFlowLines] = useState([])
      useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 1000); return () => clearInterval(t) }, [])
      useEffect(() => { api.refresh() }, [])
      useEffect(() => {
        const measure = () => {
          const cont = flowRef.current
          if (!cont) return
          let edges = []
          try { edges = JSON.parse(cont.getAttribute('data-edges') || '[]') } catch (e) { edges = [] }
          const cr = cont.getBoundingClientRect()
          const rects = {}
          const nodes = cont.querySelectorAll('[data-stage-id]')
          for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i]
            const r = el.getBoundingClientRect()
            rects[el.getAttribute('data-stage-id')] = { x: r.left - cr.left + cont.scrollLeft, y: r.top - cr.top + cont.scrollTop, w: r.width, h: r.height }
          }
          const routeNodes = Object.keys(rects).map((id) => ({ id, x: rects[id].x, y: rects[id].y, w: rects[id].w, h: rects[id].h }))
          const lines = routeFlowEdges(routeNodes, edges, { layered: true, radius: 10, minGap: 24, portPad: 11 })
            .filter(Boolean).map((r) => r.d)
          setFlowLines((prev) => (prev.length === lines.length && prev.every((v, i) => v === lines[i]) ? prev : lines))
        }
        let raf = null
        if (typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(measure)
        else setTimeout(measure, 0)
        return () => { if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf) }
      })
      const liveMeetings = api.listActiveMeetings().filter((m) => m.state !== 'CLOSED')
      const chosenId = meetingId && liveMeetings.some((m) => m.id === meetingId) ? meetingId : (liveMeetings[0] && liveMeetings[0].id)
      const meeting = liveMeetings.find((m) => m.id === chosenId) || null
      if (!meeting) return h('div', { className: 'wm-empty' }, '当前没有进行中的大会。去「新建大会」创建一场吧。')

      const ms = MEETING_STATE[meeting.state] || { label: meeting.state, tone: 'idle' }
      const stages = meeting.stages || []
      const activeStage = stages.find((s) => s.state === 'ACTIVE')
      const viewStage = stages.find((s) => s.id === viewStageId) || activeStage || stages[0] || null
      const nameOf = (sid) => { const m = (meeting.members || []).find((x) => x.sessionId === sid); return m ? m.title : (shortSid(sid) || sid) }
      const msgs = meeting.messages || []
      // 运行视图消息队列：最新在上（host 按时间升序下发，这里按 ts 倒序并保持同毫秒的稳定顺序）。
      const stageMsgs = msgs
        .map((m, i) => ({ m, i }))
        .filter(({ m }) => viewStage && m.stageId === viewStage.id)
        .sort((a, b) => ((b.m.ts || 0) - (a.m.ts || 0)) || (b.i - a.i))
        .map(({ m }) => m)
      const MSG_LIMIT = 50
      const msgRow = (m) => {
        const msState = MSG_STATE[m.state] || { label: m.state, tone: 'idle' }
        return h('tr', { key: m.id },
          h('td', null, h('div', { className: 'wm-msg-preview', title: m.preview }, m.preview), h('div', { className: 'wm-hint', style: { marginTop: 0 } }, m.id)),
          h('td', null, m.from + ' → ' + m.to),
          h('td', null, h('span', { className: 'wm-pill ' + (m.visibility === 'public' ? '' : 'brand') }, m.visibility === 'public' ? '公开' : '私密')),
          h('td', null, h('span', { className: 'wm-pill ' + msState.tone }, msState.label)),
          h('td', null, ACK_LABEL[m.ack] || m.ack))
      }
      let pct = null
      let elapsedTxt = ''
      if (viewStage && viewStage.state === 'ACTIVE' && viewStage.timeLimitMs && viewStage.startedAt) {
        const clockNow = (meeting.state === 'PAUSED' && ['user', 'network_outage'].includes(meeting.pauseReason) && meeting.pausedAt) ? meeting.pausedAt : Date.now()
        const elapsed = Math.max(0, clockNow - viewStage.startedAt)
        pct = Math.max(0, Math.min(100, Math.round((elapsed / viewStage.timeLimitMs) * 100)))
        const totalSec = Math.max(0, Math.floor(elapsed / 1000))
        const limitSec = Math.floor(viewStage.timeLimitMs / 1000)
        const mins = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
        elapsedTxt = '已用 ' + mins(totalSec) + ' / ' + mins(limitSec)
      }
      const waiting = (meeting.members || []).filter((m) => m.status === 'waiting_approval')
      const waitingUser = (meeting.members || []).filter((m) => m.status === 'waiting_user')
      const edgeList = meeting.edges || []
      const depthOf = {}
      stages.forEach((s) => { depthOf[s.id] = 0 })
      for (let pass = 0; pass < stages.length; pass++) {
        for (const ed of edgeList) {
          if (depthOf[ed.from] !== undefined && depthOf[ed.to] !== undefined && depthOf[ed.to] < depthOf[ed.from] + 1) depthOf[ed.to] = depthOf[ed.from] + 1
        }
      }
      const layerGroups = {}
      stages.forEach((s) => { const d = depthOf[s.id] || 0; if (!layerGroups[d]) layerGroups[d] = []; layerGroups[d].push(s) })
      const layerKeys = Object.keys(layerGroups).map(Number).sort((a, b) => a - b)
      // 所有写操作都交给 host；成功后由 api refresh 快照，组件不本地改写 meeting/stage。
      const runAction = async (name, fn) => {
        if (acting) return { ok: false, error: '操作进行中，请稍候。' }
        setActionError('')
        setActing(name)
        try {
          const r = await fn()
          if (!r || !r.ok) {
            const msg = (r && r.error) || '操作失败'
            setActionError(msg)
            return { ok: false, error: msg }
          }
          return r
        } catch (e) {
          const msg = String((e && e.message) || e)
          setActionError(msg)
          return { ok: false, error: msg }
        } finally { setActing(null) }
      }
      const reloadStage = (st) => runAction('reload', () => api.reloadStage(meeting.id, st.id))
      const skipStage = (st) => runAction('skip', () => api.skipStage(meeting.id, st.id))
      const pausedStage = (meeting.state === 'PAUSED' && meeting.pauseReason === 'stage_result')
        ? (stages.find((s) => s.id === meeting.pauseStageId) || null) : null
      const lockWaiting = meeting.state === 'PAUSED' && meeting.pauseReason === 'lock_conflict'
      const pauseResultLabel = pausedStage ? ((STAGE_RESULTS[pausedStage.result] || {}).label || pausedStage.result || meeting.pauseResult || '') : (meeting.pauseResult || '')
      const canSendStage = !!(meeting.state === 'ACTIVE' && viewStage && viewStage.state === 'ACTIVE')
      const allStagesWrapped = stages.length > 0 && stages.every((s) => ['COMPLETED', 'SKIPPED', 'STOPPED'].includes(s.state))
      const pauseLabel = meeting.state === 'PAUSED'
        ? (lockWaiting ? '暂停：等待会话锁' : meeting.pauseReason === 'stage_result' ? '暂停：阶段结果待处理' : meeting.pauseReason === 'user' ? '暂停：用户' : meeting.pauseReason === 'network_outage' ? '暂停：网络中断自动暂停' : meeting.pauseReason === 'recovery_check' ? '暂停：恢复待检查' : '暂停：' + (meeting.pauseReason || '未知'))
        : null

      return h('div', null,
        waiting.length ? h('div', { className: 'wm-warnbox' },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, '⏳ 等待授权（WAITING_APPROVAL）'),
          waiting.map((m) => h('div', { key: m.sessionId, className: 'wm-hint', style: { marginTop: 2 } }, m.title + '（' + (MODE_LABEL[m.mode] || m.mode) + '）正在等用户批准：写文件 / computer use。插件不会代批。'))) : null,
        waitingUser.length ? h('div', { className: 'wm-warnbox' },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, '⏳ 等待用户输入（WAITING_USER）'),
          waitingUser.map((m) => h('div', { key: m.sessionId, className: 'wm-hint', style: { marginTop: 2 } }, m.title + '（' + (MODE_LABEL[m.mode] || m.mode) + '）正在等用户回答问题 / 输入信息。插件不会代答。'))) : null,
        fillStage ? h(SummaryFormModal, {
          stage: fillStage, onClose: () => setFillStage(null),
          onSubmit: async (vals) => {
            const st = fillStage
            const summary = '## 阶段纪要 — ' + st.title + '\n\n**完成状态**：' + (STAGE_RESULTS[vals.result] ? STAGE_RESULTS[vals.result].label : vals.result)
              + '\n\n**产出总结**\n' + vals.output + '\n\n**产出位置 / 路径**\n' + (vals.paths || '（未填）')
              + '\n\n**交接内容**\n' + vals.handoff
              + (vals.partialWhy ? '\n\n**为什么是部分完成**\n' + vals.partialWhy : '')
              + (vals.reason ? '\n\n**原因**\n' + vals.reason : '')
            const r = await api.completeStage(meeting.id, st.id, { result: vals.result, summary: summary, partialReason: vals.partialWhy || '' })
            if (!r || !r.ok) return { ok: false, error: (r && r.error) || '提交阶段纪要失败' }
            setActionError('')
            setFillStage(null)
            return { ok: true }
          },
        }) : null,
        stageMinutes ? h(Modal, {
          title: '阶段纪要 · ' + stageMinutes.title, onClose: () => setStageMinutes(null), width: 720,
          footer: [h('button', { key: 'c', className: 'wm-btn', onClick: () => setStageMinutes(null) }, '关闭')],
        }, h('div', { className: 'wm-pre', style: { maxHeight: '64vh', overflowY: 'auto', overflowX: 'auto', paddingRight: 8, whiteSpace: 'pre-wrap' } }, stageMinutes.text)) : null,
        allMsgsOpen ? h(Modal, {
          title: '全部消息 · ' + (viewStage ? viewStage.title : '') + '（' + stageMsgs.length + ' 条 · 最新在上）', onClose: () => setAllMsgsOpen(false), width: 920,
          footer: [h('button', { key: 'c', className: 'wm-btn', onClick: () => setAllMsgsOpen(false) }, '关闭')],
        }, h('div', { style: { maxHeight: '65vh', overflowY: 'auto', overflowX: 'auto', paddingRight: 4 } }, h('table', { className: 'wm-table' },
          h('thead', null, h('tr', null, ['消息', '发件 → 收件', '可见性', '投递状态', '回执'].map((t) => h('th', { key: t }, t)))),
          h('tbody', null, stageMsgs.map(msgRow))))) : null,
        sendOpen && viewStage ? h(SendMessageModal, { meeting, stage: viewStage, onClose: () => setSendOpen(false) }) : null,
        inboxOpen && viewStage ? h(UserInboxModal, { meeting, stage: viewStage, onClose: () => setInboxOpen(false) }) : null,
        confirmStop ? h(Modal, {
          title: '紧急停止大会？', onClose: () => setConfirmStop(false), width: 520,
          footer: [
            h('button', { key: 'c', className: 'wm-btn', disabled: acting === 'stop', onClick: () => setConfirmStop(false) }, '取消'),
            h('button', { key: 's', className: 'wm-btn danger', disabled: acting === 'stop', onClick: async () => { await runAction('stop', () => api.stopMeeting(meeting.id)); setConfirmStop(false) } }, acting === 'stop' ? '停止中…' : '紧急停止'),
          ],
        }, h('div', { className: 'wm-pre' }, '紧急停止会立即结束大会（不可撤销）：host 会把所有进行中的阶段标为 STOPPED / abandoned，把未开始阶段标为 SKIPPED，然后生成结算纪要、释放会话锁，并把大会写入往期。')) : null,
        timeLimitOpen && viewStage && viewStage.state === 'ACTIVE' ? h(TimeLimitModal, { meeting, stage: viewStage, onClose: () => setTimeLimitOpen(false) }) : null,
        confirmFinish ? h(Modal, {
          title: '收尾大会？', onClose: () => setConfirmFinish(false), width: 520,
          footer: [
            h('button', { key: 'c', className: 'wm-btn', disabled: acting === 'finish', onClick: () => setConfirmFinish(false) }, '取消'),
            h('button', { key: 's', className: 'wm-btn primary', disabled: acting === 'finish', onClick: async () => { await runAction('finish', () => api.finishMeeting(meeting.id)); setConfirmFinish(false) } }, acting === 'finish' ? '收尾中…' : '确认收尾'),
          ],
        }, h('div', { className: 'wm-pre' }, '所有阶段都已完成收尾，确认后将生成结算纪要、写入往期记录并释放会话锁（不可撤销）。')) : null,

        (viewStage && api.getUserInbox(meeting.id, viewStage.id).length > 0) ? h('div', { className: 'wm-inbox-banner', role: 'status', 'aria-live': 'polite' },
          h('div', null,
            h('div', { className: 'wm-inbox-title' }, '🔔 用户待阅：' + api.getUserInbox(meeting.id, viewStage.id).length + ' 条消息等你处理'),
            h('div', { className: 'wm-inbox-sub' }, '本阶段有会话发给你待阅消息；打开「用户待阅」查看并答复或「已知悉」。')),
          h('button', { className: 'wm-btn primary', onClick: () => setInboxOpen(true) }, '查看并处理用户待阅 →')) : null,

        actionError ? h('div', { className: 'wm-error', role: 'alert', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
          h('span', null, '⚠ 操作失败：' + actionError),
          h('button', { className: 'wm-btn small', onClick: () => setActionError('') }, '知道了')) : null,

        (meeting.state === 'PAUSED' && meeting.pauseReason === 'user') ? h('div', { className: 'wm-warnbox' },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, '⏸ 大会已暂停（用户）'),
          h('div', { className: 'wm-hint', style: { marginTop: 2 } }, '暂停期间：插件消息停运但不丢失——新发的会议消息进入收件箱积压、门铃暂不敲；时限/闲置提醒与计时都冻结。点「继续」后恢复计时并补送已积压的消息。')) : null,

        (meeting.state === 'PAUSED' && meeting.pauseReason === 'network_outage') ? h('div', { className: 'wm-warnbox' },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, '⏸ 网络长时间断线，已自动暂停（network_outage）'),
          h('div', { className: 'wm-hint', style: { marginTop: 2 } }, '所有进行中阶段的成员最近一次答复都失败，且没有任何会话仍在运行/重试，插件已自动暂停并冻结时限/闲置提醒与计时；inbox 消息保留、不敲铃。确认网络恢复后请点「继续」恢复（暂停期间不计时、不补发停机期间提醒）。')) : null,

        (meeting.state === 'PAUSED' && meeting.pauseReason === 'recovery_check') ? h('div', { className: 'wm-warnbox', style: { border: '1px solid var(--dsw-alias-state-error-primary)' } },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4, color: 'var(--dsw-alias-state-error-primary)' } }, '⚠ 恢复待检查（recovery_check）——不会自动续跑'),
          h('div', { className: 'wm-hint', style: { marginTop: 2 } }, '上次异常中断后恢复对账发现问题，大会保持暂停；不敲铃、不跑定时器、不发消息、不推进阶段。请检查下列问题后选择「重试恢复」或「紧急停止」释放锁。'),
          ...((meeting.recoveryIssues || []).map((it, i) => h('div', { key: i, className: 'wm-hint', style: { marginTop: 2 } }, '· ' + it))),
          h('div', { className: 'wm-flex', style: { marginTop: 6 } },
            h('button', { className: 'wm-btn small primary', disabled: !!acting, onClick: () => runAction('retry_recovery', () => api.retryRecovery(meeting.id)) }, acting === 'retry_recovery' ? '重试中…' : '重试恢复'),
            h('button', { className: 'wm-btn small danger', disabled: !!acting, onClick: () => setConfirmStop(true) }, '紧急停止'))) : null,

        lockWaiting ? h('div', { className: 'wm-warnbox' },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, '⏳ 等待会话锁（lock_conflict）' + (meeting.queuePosition ? ' · 队列第 ' + meeting.queuePosition + ' 位' : '')),
          h('div', { className: 'wm-hint', style: { marginTop: 2 } }, '部分成员的会话被其他大会占用，本会已暂停等待；等锁释放后 host 会自动提升为 ACTIVE 并继续。'),
          (meeting.lockConflicts || []).map((c) => { const holder = api.getMeeting(c.heldBy); return h('div', { key: c.sessionId + '|' + c.heldBy, className: 'wm-hint', style: { marginTop: 2 } }, nameOf(c.sessionId) + '（' + shortSid(c.sessionId) + '）← 被 ' + (holder ? '「' + holder.title + '」' : '') + ' 占用 · heldBy: ' + c.heldBy) }),
          h('div', { style: { marginTop: 6 } }, h('button', { className: 'wm-btn small', disabled: !!acting, onClick: () => runAction('stop', () => api.stopMeeting(meeting.id)) }, acting === 'stop' ? '取消中…' : '取消等待（停止大会）'))) : null,

        pausedStage ? h('div', { style: { border: '1px solid var(--dsw-alias-state-error-primary)', borderRadius: 9, padding: '10px 14px', marginBottom: 14, background: 'var(--dsw-alias-bg-layer-2)' } },
          h('div', { style: { fontWeight: 600, fontSize: 13, color: 'var(--dsw-alias-state-error-primary)' } }, '⏸ 自动暂停（stage_result）——阶段「' + pausedStage.title + '」结果为「' + pauseResultLabel + '」'),
          h('div', { className: 'wm-hint', style: { marginTop: 2 } }, '该阶段已 STOPPED，后续阶段暂不开始。请选择：重载（清空旧纪要并重试本阶段）/ 跳过（标为 SKIPPED，下游继续，原摘要清空）。只有所有阶段都结束收尾后，才可点收尾大会。'),
          h('div', { className: 'wm-flex', style: { marginTop: 6 } },
            h('button', { className: 'wm-btn primary', disabled: !!acting, onClick: () => reloadStage(pausedStage) }, acting === 'reload' ? '重载中…' : '重载阶段'),
            h('button', { className: 'wm-btn', disabled: !!acting, onClick: () => skipStage(pausedStage) }, acting === 'skip' ? '跳过中…' : '跳过阶段'),
            allStagesWrapped ? h('button', { className: 'wm-btn', disabled: !!acting, onClick: () => setConfirmFinish(true) }, '收尾大会') : null)) : null,

        liveMeetings.length > 1 ? h('div', { className: 'wm-flex', style: { marginBottom: 12 } },
          h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '大会页签：'),
          liveMeetings.map((m) => h('button', { key: m.id, className: 'wm-btn small' + (m.id === chosenId ? ' primary' : ''), onClick: () => { setMeetingId(m.id); setViewStageId(null) } }, m.title + (m.id === chosenId ? ' ✓' : '')))) : null,

        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-between' },
            h('div', null,
              h('h2', { style: { margin: 0, fontSize: 17 } }, meeting.title, ' ', h('span', { className: 'wm-pill ' + ms.tone }, ms.label), pauseLabel ? h('span', { className: 'wm-pill warn' }, pauseLabel) : null, meeting.enable_public_pool !== true ? h('span', { className: 'wm-pill' }, '本会未启用公开池') : null),
              h('div', { className: 'wm-hint' }, meeting.goal),
              h('div', { className: 'wm-hint' }, 'meetingId: ' + meeting.id + ' · 创建于 ' + new Date(meeting.createdAt || Date.now()).toLocaleString() + (meeting.startedAt ? ' · 开始于 ' + new Date(meeting.startedAt).toLocaleString() : ' · 尚未开始'))),
            h('div', { className: 'wm-flex' },
              meeting.state === 'DRAFT' ? h('button', { className: 'wm-btn primary', disabled: !!acting, onClick: () => runAction('start', () => api.startMeeting(meeting.id)) }, acting === 'start' ? '启动中…' : '启动大会') : null,
              meeting.state === 'ACTIVE' ? h('button', { className: 'wm-btn', disabled: !!acting, onClick: () => runAction('pause', () => api.pauseMeeting(meeting.id)) }, acting === 'pause' ? '暂停中…' : '暂停') : null,
              meeting.state === 'PAUSED' && ['user', 'network_outage'].includes(meeting.pauseReason) ? h('button', { className: 'wm-btn', disabled: !!acting, onClick: () => runAction('resume', () => api.resumeMeeting(meeting.id)) }, acting === 'resume' ? '继续中…' : '继续') : null,
              ((meeting.state === 'ACTIVE' || (meeting.state === 'PAUSED' && !lockWaiting)) && allStagesWrapped) ? h('button', { className: 'wm-btn', disabled: !!acting, onClick: () => setConfirmFinish(true) }, '收尾大会') : null,
              (meeting.state === 'ACTIVE' || meeting.state === 'DRAFT' || (meeting.state === 'PAUSED' && !lockWaiting)) ? h('button', { className: 'wm-btn danger', disabled: !!acting, onClick: () => setConfirmStop(true) }, '紧急停止') : null)),
        ),

        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-card-title' }, '阶段流程 / 并行关系 ', h('span', { className: 'wm-hint' }, '（列 = 层级；同列上下并列 = 可并行；箭头 = 完成后解锁 + 纪要给谁；点卡片切换该阶段查看）')),
          layerKeys.length ? h('div', { ref: flowRef, 'data-edges': JSON.stringify(edgeList), style: { position: 'relative', display: 'flex', gap: 38, alignItems: 'flex-start', overflowX: 'auto', padding: 38 } },
            h('svg', { style: { position: 'absolute', left: 0, top: 0, pointerEvents: 'none', zIndex: 3, overflow: 'visible' }, width: 1, height: 1 },
              h('defs', null, h('marker', { id: 'wm-run-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' }, h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: 'var(--dsw-alias-brand-primary)' }))),
              flowLines.map((d, i) => h('path', { key: i, d, fill: 'none', stroke: 'var(--dsw-alias-brand-primary)', strokeWidth: 1.15, strokeLinejoin: 'round', strokeLinecap: 'round', markerEnd: 'url(#wm-run-arrow)' }))),
            layerKeys.map((k, li) => h('div', { key: k, style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: 38, minWidth: 250, maxWidth: 290 } },
                layerGroups[k].map((st) => {
                  const ss = STAGE_STATE[st.state] || { label: st.state, tone: 'idle' }
                  const sel = viewStage && viewStage.id === st.id
                  const canSee = !!st.summary
                  return h('div', { key: st.id, 'data-stage-id': st.id, role: 'button', tabIndex: 0, onClick: () => setViewStageId(st.id), style: { position: 'relative', zIndex: 2, textAlign: 'left', cursor: 'pointer', border: '1px solid ' + (sel ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'), background: 'var(--dsw-alias-bg-layer-2)', borderRadius: 10, padding: '9px 11px', boxShadow: sel ? '0 0 0 1px var(--dsw-alias-brand-primary) inset' : 'none' } },
                    h('div', { className: 'wm-between', style: { gap: 4 } },
                      h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, '阶段 ' + (stages.indexOf(st) + 1) + ' · ' + st.title),
                      h('span', { className: 'wm-flex', style: { gap: 3 } },
                        st.result && st.result !== 'skipped' ? h('span', { className: 'wm-pill ' + ((STAGE_RESULTS[st.result] || {}).tone || 'idle') }, (STAGE_RESULTS[st.result] || {}).label || st.result) : null,
                        st.skipped ? h('span', { className: 'wm-pill warn' }, '已跳过') : null,
                        h('span', { className: 'wm-pill ' + ss.tone }, ss.label))),
                    h('div', { className: 'wm-hint', style: { marginTop: 4 } }, st.goal || '（未填目标）'),
                    h('div', { className: 'wm-hint' }, '层级 ' + (k + 1) + ' · ' + st.id + ' · ' + (st.hostSessionId ? '主持：' + nameOf(st.hostSessionId) : '无主持人') + ' · ' + (st.timeLimitMs ? Math.round(st.timeLimitMs / 60000) + ' 分钟' : '不限时')),
                    sel ? h('div', null,
                      h('div', { className: 'wm-hint' }, '阶段通用说明：' + (st.generalNotes || '（无）')),
                      h('div', { className: 'wm-hint' }, '特殊要求：' + specialReqsText(st.specialRequirements)),
                      h('div', { className: 'wm-hint' }, '成员：' + ((st.members || []).map((mm) => nameOf(mm.sessionId) + '：' + (mm.note || '—')).join('；') || '（无）'))) : null,
                    h('div', { style: { marginTop: 6 } },
                      h('button', { className: 'wm-btn small', disabled: !canSee, title: canSee ? '查看阶段纪要' : '该阶段暂无纪要', onClick: (e) => { e.stopPropagation(); setStageMinutes({ title: st.title, text: st.summary }) } }, '查看阶段纪要')))
                })),
              null)) ) : h('div', { className: 'wm-empty' }, '还没有阶段。'),
          h('div', { className: 'wm-hint', style: { marginTop: 6 } }, '连线：' + (edgeList.length ? edgeList.map((e) => { const a = stages.find((s) => s.id === e.from); const b = stages.find((s) => s.id === e.to); return (a ? a.title : e.from) + ' → ' + (b ? b.title : e.to) }).join('；') : '（无——所有阶段互相独立，可并行）'))),

        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-card-title' }, '当前阶段操作 / 时限'),
          viewStage && viewStage.state === 'ACTIVE' && meeting.state === 'ACTIVE' ? h('div', { style: { marginTop: 12, padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 9 } },
            h('div', { style: { fontWeight: 600, fontSize: 12.5, marginBottom: 4 } }, '本阶段操作 · ' + viewStage.title),
            viewStage.hostSessionId
              ? h('div', { className: 'wm-hint', style: { marginTop: 0 } }, '本阶段有主持人（' + nameOf(viewStage.hostSessionId) + '）——阶段结束由主持人在会话中调用工具发起并填写阶段纪要；用户可在此查看进度与纪要。')
              : h('div', null,
                h('div', { className: 'wm-hint', style: { marginTop: 0 } }, '本阶段无主持人——由你主持：填写阶段纪要并提交后会真实结束本阶段，host 按依赖自动推进下游 / 自动收尾。'),
                h('div', { className: 'wm-flex', style: { marginTop: 6 } },
                  h('button', { className: 'wm-btn primary', onClick: () => setFillStage(viewStage) }, '结束阶段并填写纪要'))),
          ) : viewStage ? h('div', { className: 'wm-hint', style: { marginTop: 8 } },
            viewStage.state !== 'ACTIVE'
              ? '该阶段不在进行中（' + (STAGE_STATE[viewStage.state] ? STAGE_STATE[viewStage.state].label : viewStage.state) + '）——「结束阶段」等操作只在进行中的阶段上可用。'
              : '大会当前状态为 ' + (MEETING_STATE[meeting.state] ? MEETING_STATE[meeting.state].label : meeting.state) + '——需先恢复大会为 ACTIVE 才能结束阶段。') : null,

          viewStage && viewStage.state === 'ACTIVE' ? h('div', { style: { marginTop: 12 } },
            h('div', { className: 'wm-between' },
              h('span', { className: 'wm-hint', style: { marginTop: 0 } },
                pct === null
                  ? '时限：未设（不限时）· 新建时双击阶段卡片在「编辑阶段 → 时限预算」里设；运行中可暂停后设置'
                  : '时限进度 ' + pct + '% · ' + elapsedTxt + (pct >= 100 ? ' · 已超时' : '') + (meeting.state === 'PAUSED' && ['user', 'network_outage'].includes(meeting.pauseReason) ? ' · 已暂停（计时冻结）' : '')),
              h('div', { className: 'wm-flex', style: { alignItems: 'center', gap: 8 } },
                meeting.state === 'PAUSED' && meeting.pauseReason === 'user' && viewStage.state === 'ACTIVE'
                  ? h('button', { className: 'wm-btn small', onClick: () => setTimeLimitOpen(true) }, viewStage.timeLimitMs ? '修改时限' : '设置时限')
                  : null,
                h('span', { className: 'wm-hint', style: { marginTop: 0 } }, pct === null ? '暂停后可设置时限' : '到点只提醒，不自动结束'))),
            pct === null ? null : h('div', { className: 'wm-bar', style: { marginTop: 6 } }, h('i', { style: { width: pct + '%' } }))) : viewStage ? h('div', { className: 'wm-hint', style: { marginTop: 12 } }, '时限：' + (viewStage.timeLimitMs ? Math.round(viewStage.timeLimitMs / 60000) + ' 分钟' : '不限时') + ' · 该阶段不在进行中，不显示时间条。') : null),

        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-card-title' }, '成员（本阶段' + (viewStage ? ' · ' + viewStage.title : '') + '）'),
          h('div', { style: { maxHeight: 260, overflowY: 'auto' } }, h('table', { className: 'wm-table' },
            h('thead', null, h('tr', null, ['成员', '模式', '角色', '状态'].map((t) => h('th', { key: t }, t)))),
            h('tbody', null, ((viewStage && viewStage.members) || []).map((mm) => {
              const m = (meeting.members || []).find((x) => x.sessionId === mm.sessionId) || { sessionId: mm.sessionId, title: nameOf(mm.sessionId), mode: 'standard', status: 'idle' }
              const st = MEMBER_STATE[m.status] || { label: m.status, tone: 'idle' }
              const isHost = !!viewStage && viewStage.hostSessionId === mm.sessionId
              return h('tr', { key: mm.sessionId },
                h('td', null, h('div', { style: { fontWeight: 500 } }, m.title), h('div', { className: 'wm-hint', style: { marginTop: 0 } }, shortSid(mm.sessionId) + (mm.note ? ' · 备注：' + mm.note : ''))),
                h('td', null, h('span', { className: 'wm-mode' }, MODE_LABEL[m.mode] || m.mode)),
                h('td', null, isHost ? h(Pill, { tone: 'brand' }, '主持人') : '成员'),
                h('td', null, h('span', { className: 'wm-pill ' + st.tone }, st.label)))
            }))))),

        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-between', style: { marginBottom: 10, alignItems: 'center' } },
            h('div', { className: 'wm-card-title', style: { margin: 0 } }, '消息队列 / 投递状态（本阶段' + (viewStage ? ' · ' + viewStage.title : '') + ' · 最新在上）'),
            h('div', { className: 'wm-flex' },
              h('button', { className: 'wm-btn small', disabled: !canSendStage, title: canSendStage ? '经插件转达给本阶段会话（发送方：用户）' : '仅进行中的大会与阶段可以发送消息', onClick: () => setSendOpen(true) }, '发送消息'),
              h('button', { className: 'wm-btn small', disabled: !viewStage, title: viewStage ? ('当前阶段/本会待阅 ' + api.getUserInbox(meeting.id, viewStage.id).length + ' 条') : '', onClick: () => setInboxOpen(true) }, '用户待阅'))),
          stageMsgs.length ? h('div', { style: { maxHeight: 320, overflowY: 'auto' } },
            h('table', { className: 'wm-table' },
              h('thead', null, h('tr', null, ['消息', '发件 → 收件', '可见性', '投递状态', '回执'].map((t) => h('th', { key: t }, t)))),
              h('tbody', null, stageMsgs.slice(0, MSG_LIMIT).map(msgRow))),
            stageMsgs.length > MSG_LIMIT ? h('div', { style: { paddingTop: 8, textAlign: 'center' } },
              h('button', { className: 'wm-btn', onClick: () => setAllMsgsOpen(true) }, '查看更多（共 ' + stageMsgs.length + ' 条，当前显示最新 ' + MSG_LIMIT + ' 条）')) : null
          ) : h('div', { className: 'wm-empty' }, '还没有消息。'))
      )
    }

    // ------------------------------- 页签 3：往期大会 -------------------------------
    function PastMeetingsTab() {
      const PAGE_SIZE = 20
      const meetings = api.listMeetings().slice().sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
      const retention = api.getTranscriptRetention()
      const [selected, setSelected] = useState(new Set())
      const [viewing, setViewing] = useState(null)
      const [confirm, setConfirm] = useState(null)
      const [meetingConfirm, setMeetingConfirm] = useState(null)
      const [page, setPage] = useState(0)
      const [busyDelete, setBusyDelete] = useState(false)
      const [deleteError, setDeleteError] = useState('')
      const [busyDeleteMeeting, setBusyDeleteMeeting] = useState(false)
      const [deleteMeetingError, setDeleteMeetingError] = useState('')
      const totalPages = Math.max(1, Math.ceil(meetings.length / PAGE_SIZE))
      const curPage = Math.min(page, totalPages - 1)
      const pageItems = meetings.slice(curPage * PAGE_SIZE, (curPage + 1) * PAGE_SIZE)
      const ids = pageItems.map((m) => m.id)
      const allSelected = ids.length > 0 && ids.every((id) => selected.has(id))
      const toggle = (id) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
      const toggleAll = () => setSelected((prev) => { const n = new Set(prev); if (allSelected) ids.forEach((id) => n.delete(id)); else ids.forEach((id) => n.add(id)); return n })
      const doDelete = async () => {
        if (!confirm || busyDelete) return
        setBusyDelete(true)
        setDeleteError('')
        try {
          const r = await api.deleteTranscripts(confirm.map((id) => id))
          if (!r || !r.ok) { setDeleteError((r && r.error) || '删除底账失败'); return }
          setSelected(new Set())
          setConfirm(null)
          setDeleteError('')
        } catch (e) {
          setDeleteError(String((e && e.message) || e))
        } finally { setBusyDelete(false) }
      }
      const doDeleteMeetings = async () => {
        if (!meetingConfirm || busyDeleteMeeting) return
        setBusyDeleteMeeting(true)
        setDeleteMeetingError('')
        try {
          const r = await api.deleteMeetings(meetingConfirm.map((id) => id))
          if (!r || !r.ok) { setDeleteMeetingError((r && r.error) || '删除会议失败'); return }
          const data = (r && r.data) || {}
          const deleted = Array.isArray(data.deleted) ? data.deleted : []
          const failed = Array.isArray(data.failed) ? data.failed : []
          if (deleted.length) {
            setSelected((prev) => { const n = new Set(prev); deleted.forEach((id) => n.delete(id)); return n })
          }
          if (failed.length) {
            setMeetingConfirm(failed.map((f) => f.id).filter(Boolean))
            setDeleteMeetingError('部分会议未能删除：' + failed.map((f) => (f.id || '') + '（' + (f.error || '未知错误') + '）').join('；'))
            return
          }
          setSelected(new Set())
          setMeetingConfirm(null)
          setDeleteMeetingError('')
        } catch (e) {
          setDeleteMeetingError(String((e && e.message) || e))
        } finally { setBusyDeleteMeeting(false) }
      }

      return h('div', null,
        viewing ? h(Modal, {
          title: '结算纪要 · ' + viewing.title, onClose: () => setViewing(null), width: 720,
          footer: [h('button', { key: 'c', className: 'wm-btn', onClick: () => setViewing(null) }, '关闭')],
        },
        h('div', { className: 'wm-kv' }, h('b', null, '大会 ID'), h('span', null, viewing.id), h('b', null, '时间'), h('span', null, new Date(viewing.startedAt).toLocaleString() + ' – ' + new Date(viewing.endedAt).toLocaleString())),
        h('div', { className: 'wm-kv' }, h('b', null, '结果'), h('span', null, viewing.result), h('b', null, '状态'), h('span', null, viewing.state || 'CLOSED')),
        h('div', { className: 'wm-pre', style: { marginTop: 12, maxHeight: '64vh', overflowY: 'auto', overflowX: 'auto', paddingRight: 8 } }, viewing.minutes || '（无纪要）'),
        h('div', { className: 'wm-kv', style: { marginTop: 14 } }, h('b', null, '全文底账'), h('span', null, viewing.transcript ? viewing.transcript.name + ' · ' + viewing.transcript.path + ' · ' + fmtBytes(viewing.transcript.sizeBytes) : '（底账已清理）'), viewing.transcript ? h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '（仅显示，不可点开）') : null)) : null,

        confirm ? h(Modal, {
          title: '删除所选 ' + confirm.length + ' 场大会的全文底账？', onClose: () => { if (!busyDelete) { setDeleteError(''); setConfirm(null) } }, width: 560,
          footer: [
            h('button', { key: 'c', className: 'wm-btn', disabled: busyDelete, onClick: () => { setDeleteError(''); setConfirm(null) } }, '取消'),
            h('button', { key: 'd', className: 'wm-btn danger', disabled: busyDelete, onClick: doDelete }, busyDelete ? '删除中…' : '删除底账'),
          ],
        }, h('div', { className: 'wm-pre' }, '仅删除以下大会的全文底账：\n' + confirm.map((id) => '· ' + id).join('\n') + '\n\n只删 transcript.jsonl；结算纪要（minutes.md）保留。删除不可恢复。'),
        deleteError ? h('div', { className: 'wm-error', style: { position: 'static', marginTop: 8 } }, '⚠ ' + deleteError) : null) : null,

        meetingConfirm ? h(Modal, {
          title: '删除所选 ' + meetingConfirm.length + ' 场大会？', onClose: () => { if (!busyDeleteMeeting) { setDeleteMeetingError(''); setMeetingConfirm(null) } }, width: 600,
          footer: [
            h('button', { key: 'c', className: 'wm-btn', disabled: busyDeleteMeeting, onClick: () => { setDeleteMeetingError(''); setMeetingConfirm(null) } }, '取消'),
            h('button', { key: 'd', className: 'wm-btn danger', disabled: busyDeleteMeeting, onClick: doDeleteMeetings }, busyDeleteMeeting ? '删除中…' : '确认删除'),
          ],
        }, h('div', { className: 'wm-pre' }, '将把以下大会的整条记录软删到隐藏目录 `.meetingtrash`：\n' + meetingConfirm.map((id) => { const m = meetings.find((x) => x.id === id); return '· ' + ((m && m.title) || id) + '（' + id + '）' }).join('\n') + '\n\n整条会议（minutes.md / meta.json / transcript.jsonl 等）会从「往期大会」消失。\n软删后保留 7 天，到期由插件启动/定时扫描自动清理；在自动清理前仍可在文件系统手动找回。\n请确认要删除这 ' + meetingConfirm.length + ' 场大会。'),
        deleteMeetingError ? h('div', { className: 'wm-error', style: { position: 'static', marginTop: 8 } }, '⚠ ' + deleteMeetingError) : null) : null,

        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-between', style: { marginBottom: 8 } },
            h('div', { className: 'wm-card-title', style: { margin: 0 } }, '往期大会'),
            h('div', { className: 'wm-flex' },
              h('button', { className: 'wm-btn', disabled: selected.size === 0, onClick: () => setConfirm(Array.from(selected)) }, '删除所选底账（' + selected.size + '）'),
              h('button', { className: 'wm-btn danger', disabled: selected.size === 0, title: '把选中会议的整条记录软删到 .meetingtrash', onClick: () => { setDeleteMeetingError(''); setConfirm(null); setMeetingConfirm(Array.from(selected)) } }, '删除所选会议（' + selected.size + '）'))),
          meetings.length === 0 ? h('div', { className: 'wm-empty' }, '还没有往期大会。') : h('table', { className: 'wm-table' },
            h('thead', null, h('tr', null,
              h('th', { style: { width: 30 } }, h('input', { type: 'checkbox', checked: allSelected, 'aria-label': '全选', onChange: toggleAll })),
              ['标题', '时间', '结果', '大小', '全文底账', ''].map((t, i) => h('th', { key: i }, t)))),
            h('tbody', null, pageItems.map((m) => h('tr', { key: m.id },
              h('td', null, h('input', { type: 'checkbox', checked: selected.has(m.id), 'aria-label': '选择 ' + m.title, onChange: () => toggle(m.id) })),
              h('td', null, h('div', { style: { fontWeight: 500 } }, m.title), h('div', { className: 'wm-hint', style: { marginTop: 0 } }, m.id)),
              h('td', null, new Date(m.startedAt).toLocaleString() + ' – ' + new Date(m.endedAt).toLocaleTimeString()),
              h('td', null, h('span', { className: 'wm-pill ' + (m.result === '已完成' ? 'ok' : m.result === '已停止' ? 'warn' : 'idle') }, m.result)),
              h('td', null, m.transcript ? fmtBytes(m.transcript.sizeBytes) : '—'),
              h('td', null,
                m.transcript ? h('div', { style: { fontSize: 11.5 } }, m.transcript.name) : h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' } }, '（底账已清理）'),
                m.transcript ? h('div', { className: 'wm-hint', style: { marginTop: 0, wordBreak: 'break-all' } }, m.transcript.path + ' · ' + fmtBytes(m.transcript.sizeBytes)) : null,
                m.transcript ? h('div', { className: 'wm-hint', style: { marginTop: 0 } }, '（仅显示，不可点开）') : null),
              h('td', null, h('button', { className: 'wm-btn small', onClick: () => setViewing(m) }, '查看纪要'))
            )))),
            meetings.length > 0 ? h('div', { className: 'wm-flex', style: { marginTop: 10, justifyContent: 'space-between' } },
              h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '第 ' + (curPage + 1) + ' / ' + totalPages + ' 页 · 共 ' + meetings.length + ' 条 · 每页 ' + PAGE_SIZE + ' 条 · 按发生时间倒序（最新在上）'),
              h('div', { className: 'wm-flex' },
                h('button', { className: 'wm-btn small', disabled: curPage <= 0, onClick: () => setPage(curPage - 1) }, '‹ 上一页'),
                h('button', { className: 'wm-btn small', disabled: curPage >= totalPages - 1, onClick: () => setPage(curPage + 1) }, '下一页 ›'))) : null
        ),
        h('div', { className: 'wm-hint' }, retention ? ('底账保留策略：' + (retention.mode === 'never' ? '不自动清理' : retention.mode === 'immediate' ? '会议 CLOSED 后立即自动清理' : 'CLOSED 后保留 ' + retention.days + ' 天，到期自动清理（启动/定时扫描过期项）') + ' · 当前底账总量 ' + fmtBytes(retention.totalBytes) + (retention.maxBytes > 0 ? ' / 上限 ' + fmtBytes(retention.maxBytes) : '')) : '底账保留策略未读取'),
        retention && retention.overLimit ? h('div', { className: 'wm-warnbox' }, '⚠ 全文底账总量已超过上限 ' + fmtBytes(retention.maxBytes) + '，请勾选清理；插件不会擅自删除纪要。') : null,
        h('div', { className: 'wm-hint' }, '提示：勾选后点「删除所选底账」——只删 transcript.jsonl，纪要 minutes.md 保留、大会记录保留；点「删除所选会议」——整条会议软删到隐藏目录 .meetingtrash，从往期列表消失，保留 7 天后由插件启动/定时扫描自动清理；自动清理前仍可在文件系统手动找回。')
      )
    }

    // ------------------------------- 页签 4：控制台 -------------------------------
    function ConsoleTab() {
      const events = api.getEvents()
      const meetings = api.listActiveMeetings().filter((m) => m.state !== 'CLOSED').map((m) => ({ id: m.id, title: m.title, state: m.state }))
      const [filter, setFilter] = useState(meetings.length ? meetings[0].id : null)
      const [paused, setPaused] = useState(false)
      const [frozenAt, setFrozenAt] = useState(0)
      if (!meetings.length) return h('div', { className: 'wm-empty' }, '当前没有进行中的大会。控制台只显示进行中的大会；已结束的请到「往期大会」查看。')
      const chosen = meetings.find((m) => m.id === filter) || meetings[0]
      const shownAll = events.filter((e) => e.meetingId === chosen.id)
      const shown = paused ? shownAll.slice(0, frozenAt) : shownAll
      const statsOf = (id) => {
        const list = events.filter((e) => e.meetingId === id)
        return { errors: list.filter((e) => e.kind === 'error').length, severe: list.filter((e) => e.kind === 'error' && e.severe).length, warns: list.filter((e) => e.kind === 'warn').length, total: list.length }
      }
      const fmtT = (ts) => { const d = new Date(ts); const p = (n) => String(n).padStart(2, '0'); return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) }
      const statusDot = (m) => {
        const st = statsOf(m.id)
        const bad = st.severe > 0
        return h('span', { title: bad ? '有严重错误' : '运行正常（无严重错误）', style: { display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: bad ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)', marginRight: 5 } })
      }
      const tab = (m) => h('button', { key: m.id, type: 'button', className: 'wm-btn small' + (m.id === chosen.id ? ' primary' : ''), title: m.id + ' · ' + m.title, onClick: () => { setFilter(m.id); setPaused(false) } }, statusDot(m), m.title)
      const statCard = (label, num, color) => h('div', { style: { minWidth: 92, padding: '6px 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)' } },
        h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } }, label),
        h('div', { style: { fontSize: 18, fontWeight: 700, color: color || 'var(--dsw-alias-label-primary)' } }, String(num)))
      const curStats = statsOf(chosen.id)
      return h('div', null,
        h('div', { className: 'wm-card' },
          h('div', { className: 'wm-between', style: { marginBottom: 8, alignItems: 'flex-start' } },
            h('div', null,
              h('div', { className: 'wm-card-title', style: { margin: 0 } }, '控制台 ', h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '进行中的大会 · 只读 · 实时事件流')),
              h('div', { className: 'wm-hint', style: { marginTop: 4 } }, 'meetingId：' + chosen.id + ' · ' + chosen.title + ' · ' + (MEETING_STATE[chosen.state] ? MEETING_STATE[chosen.state].label : chosen.state)),
              h('div', { className: 'wm-hint' }, '已结束的大会不在此显示；请到「往期大会」查看结算纪要。')),
            h('div', { className: 'wm-flex' },
              h('span', { className: 'wm-hint', style: { marginTop: 0 } }, h('span', { className: 'wm-dot' }), '实时'),
              h('button', { className: 'wm-btn small', onClick: () => { if (paused) { setPaused(false) } else { setFrozenAt(shownAll.length); setPaused(true) } } }, paused ? '继续滚动' : '暂停显示'))),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 } },
            h('span', { className: 'wm-hint', style: { marginTop: 0 } }, '大会页签：'),
            meetings.map(tab)),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
            statCard('错误', curStats.errors, curStats.errors ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)'),
            statCard('其中严重错误', curStats.severe, curStats.severe ? 'var(--dsw-alias-state-error-primary)' : undefined),
            statCard('警告', curStats.warns, curStats.warns ? 'var(--dsw-alias-state-warn-primary)' : undefined),
            statCard('事件总数', curStats.total)),
          h('div', { className: 'wm-hint', style: { margin: '-2px 0 6px' } }, '本会共 ' + shownAll.length + ' 条；显示最后 200 条。圆点：绿=运行正常（含轻微可恢复错误）；红=有严重错误。'),
          h('div', { className: 'wm-ev-scroll' },
            shown.length ? shown.slice(-200).map((e) => h('div', { className: 'wm-ev', key: e.id },
              h('span', { className: 'wm-ev-time' }, fmtT(e.ts)),
              h('span', { className: 'wm-ev-mid' }, e.meetingId),
              h('span', { className: 'wm-ev-stage' }, e.stageId || '—'),
              h('span', { className: 'wm-ev-type ' + (e.kind || '') }, e.type),
              h('span', { className: 'wm-ev-text' }, e.text))) : h('div', { className: 'wm-empty' }, '这场大会还没有事件。'))))
    }
    // ------------------------------- 图标与根组件 -------------------------------
    function IconWhale(props) {
      const s = (props && props.size) || 18
      return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M12 12.25c-1.5-3-4.5-4.5-8.75-4.75C4 11 7 13.5 10.5 13.75l.55 7.55h1.9l.55-7.55C17 13.5 20 11 20.75 7.5c-4.25.25-7.25 1.75-8.75 4.75', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    const TABS = [
      { id: 'new', label: '新建大会' },
      { id: 'run', label: '运行视图' },
      { id: 'past', label: '往期大会' },
      { id: 'console', label: '控制台' },
    ]

    function App() {
      const [tab, setTab] = useState('new')
      const [, force] = useState(0)
      const [retrying, setRetrying] = useState(false)
      const [runMeetingId, setRunMeetingId] = useState(null)
      useEffect(() => api.subscribe(() => force((x) => x + 1)), [])
      useEffect(() => { api.refresh() }, [])
      const status = api.getStatus()
      const loaded = status.loaded
      const retry = () => {
        if (retrying) return
        setRetrying(true)
        Promise.resolve(api.refresh()).then(() => setRetrying(false), () => setRetrying(false))
      }
      const ver = String(status.version || '0.1.4').replace(/^v/, '')
      const pendingInbox = api.pendingInboxSummary ? api.pendingInboxSummary() : { total: 0, meetings: [] }
      let body
      if (!loaded) {
        body = h('div', { className: 'wm-card' },
          status.error
            ? h('div', { className: 'wm-empty', style: { border: 'none' } },
              h('div', { style: { fontWeight: 600, fontSize: 14, marginBottom: 4 } }, '无法连接鲸鱼娘大会'),
              h('div', { className: 'wm-hint' }, status.error),
              h('button', { className: 'wm-btn primary', style: { marginTop: 12 }, disabled: retrying, onClick: retry }, retrying ? '正在重试…' : '重试'))
            : h('div', { className: 'wm-empty', style: { border: 'none' } }, '正在连接鲸鱼娘大会…'))
      } else if (tab === 'new') body = h(NewMeetingTab, { onStarted: (id) => { setRunMeetingId(id || null); setTab('run') } })
      else if (tab === 'run') body = h(RunViewTab, { initialMeetingId: runMeetingId })
      else if (tab === 'past') body = h(PastMeetingsTab)
      else if (tab === 'console') body = h(ConsoleTab)
      return h('div', { className: 'wm-root' },
        h('style', null, CSS),
        h('div', { className: 'wm-inner' },
          h('div', { className: 'wm-head' },
            h('div', null,
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                h('span', { style: { color: 'var(--dsw-alias-brand-primary)' } }, h(IconWhale, { size: 22 })),
                h('h1', { className: 'wm-h1' }, '鲸鱼娘大会'),
                h('span', { className: 'wm-tag' }, 'v' + ver + ' · 真数据')),
              h('div', { className: 'wm-sub' }, '真实数据 · 同源认证接口 /whalemeeting/ui · 自动同步（约 1.5 秒）· 客户端不放 token')),
            h('div', { className: 'wm-flex' },
              h('span', { className: 'wm-pill ' + (status.error ? 'warn' : (loaded ? 'ok' : '')) }, status.error ? '同步失败' : (loaded ? '实时连接' : '连接中…')),
              h('span', { className: 'wm-pill' }, 'DSH 0.3.0-rc.5'))),
          pendingInbox.total > 0 ? h('div', { className: 'wm-inbox-banner', role: 'status', 'aria-live': 'polite' },
            h('div', null,
              h('div', { className: 'wm-inbox-title' }, '🔔 用户待阅：' + pendingInbox.total + ' 条消息等你处理'),
              h('div', { className: 'wm-inbox-sub' }, '有会话通过大会向你发来待阅消息；点下面的按钮进入对应大会，查看并答复或「已知悉」。')),
            h('div', { className: 'wm-flex', style: { flexWrap: 'wrap', gap: 6 } }, pendingInbox.meetings.map((pm) =>
              h('button', { key: pm.id, className: 'wm-btn small primary', title: '进入「' + pm.title + '」运行视图处理 ' + pm.count + ' 条用户待阅', onClick: () => { setRunMeetingId(pm.id); setTab('run') } }, (pm.title || pm.id) + ' · ' + pm.count + ' 条 →')))) : null,
          h('div', { className: 'wm-tabs' }, TABS.map((t) => h('button', {
            key: t.id, className: 'wm-tab' + (tab === t.id ? ' on' : ''), onClick: () => setTab(t.id),
          }, t.label))),
          loaded && status.error ? h('div', { className: 'wm-error', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
            h('span', null, '同步失败（显示的是上次快照）：' + status.error),
            h('button', { className: 'wm-btn small', disabled: retrying, onClick: retry }, retrying ? '重试中…' : '重试')) : null,
          body)
      )
    }

    const CSS = [
      '.wm-root{height:100%;overflow:auto;box-sizing:border-box;padding:26px 30px 48px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13.5px;line-height:1.55}',
      '.wm-inner{max-width:1040px;margin:0 auto}',
      '.wm-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}',
      '.wm-inbox-banner{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:12px;padding:10px 14px;border-radius:10px;border:1px solid var(--dsw-alias-state-warn-primary);border-left:4px solid var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-bg-layer-1)}',
      '.wm-inbox-title{font-weight:700;font-size:13.5px;color:var(--dsw-alias-label-primary)}',
      '.wm-inbox-sub{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:2px}',
      '.wm-h1{margin:0;font-size:22px;font-weight:650;letter-spacing:.2px}',
      '.wm-sub{margin-top:6px;color:var(--dsw-alias-label-secondary);font-size:12.5px}',
      '.wm-tag{display:inline-block;font-size:11px;padding:2px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;color:var(--dsw-alias-label-secondary);margin-left:8px;vertical-align:middle}',
      '.wm-tabs{position:sticky;top:0;z-index:30;display:flex;gap:2px;border-bottom:1px solid var(--dsw-alias-border-l1);margin:18px 0 20px;background:var(--dsw-alias-bg-base)}',
      '.wm-tab{appearance:none;background:none;border:none;border-bottom:2px solid transparent;padding:9px 14px;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:13.5px;margin-bottom:-1px}',
      '.wm-tab:hover{color:var(--dsw-alias-label-primary)}',
      '.wm-tab.on{color:var(--dsw-alias-brand-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}',
      '.wm-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:16px 18px;margin-bottom:14px}',
      '.wm-card-title{font-size:14px;font-weight:600;margin:0 0 10px}',
      '.wm-muted{color:var(--dsw-alias-label-secondary);font-weight:400}',
      '.wm-hint{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:3px}',
      '.wm-label{display:block;font-size:12.5px;color:var(--dsw-alias-label-secondary);margin-bottom:5px;font-weight:500}',
      '.wm-input,.wm-select,.wm-textarea{width:100%;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:7px;padding:7px 10px;font:inherit;font-size:13.5px;outline:none}',
      '.wm-input:focus,.wm-textarea:focus,.wm-select:focus{border-color:var(--dsw-alias-brand-primary)}',
      '.wm-textarea{resize:vertical;line-height:1.5}',
      '.wm-row{display:flex;gap:12px;align-items:flex-start;padding:8px 0}',
      '.wm-row-label{flex:0 0 180px;font-size:12.5px;color:var(--dsw-alias-label-secondary);font-weight:500;padding-top:2px}',
      '.wm-row-body{flex:1;min-width:0}',
      '.wm-preview{background:var(--dsw-alias-bg-layer-2);border:1px dashed var(--dsw-alias-border-l2);border-radius:7px;padding:7px 10px;min-height:20px;white-space:pre-wrap;word-break:break-word;font-size:12.5px;max-height:96px;overflow:auto}',
      '.wm-btn{appearance:none;cursor:pointer;font:inherit;font-size:12.5px;border-radius:7px;padding:5px 12px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2)}',
      '.wm-btn:hover{background:var(--dsw-alias-bg-layer-1)}',
      '.wm-btn:disabled{opacity:.45;cursor:not-allowed}',
      '.wm-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff;font-weight:600}',
      '.wm-btn.danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
      '.wm-btn.small{padding:3px 9px;font-size:12px}',
      '.wm-btn.ghost{background:transparent;border-color:transparent}',
      '.wm-flex{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.wm-between{display:flex;justify-content:space-between;align-items:center;gap:10px}',
      '.wm-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}',
      '.wm-stack{display:flex;flex-direction:column;gap:10px}',
      '.wm-pill{display:inline-flex;align-items:center;font-size:11.5px;padding:1px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);line-height:1.6;white-space:nowrap;margin-right:4px}',
      '.wm-pill.brand{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.wm-pill.ok{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}',
      '.wm-pill.warn{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}',
      '.wm-pill.err{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
      '.wm-pill.idle{color:var(--dsw-alias-state-idle-primary);border-color:var(--dsw-alias-border-l2)}',
      '.wm-stage{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:12px 14px;margin-bottom:10px;background:var(--dsw-alias-bg-layer-2)}',
      '.wm-stage-no{font-weight:600;font-size:13px}',
      '.wm-cands{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px}',
      '.wm-cand{appearance:none;text-align:left;font:inherit;cursor:pointer;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:7px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.wm-cand:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.wm-cand.selected{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary) inset}',
      '.wm-cand.disabled{opacity:.55;cursor:not-allowed}',
      '.wm-cand-name{font-weight:500;font-size:12.5px}',
      '.wm-mode{font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.wm-warn{font-size:11px;color:var(--dsw-alias-state-warn-primary)}',
      '.wm-check{font-size:11px;color:var(--dsw-alias-brand-primary)}',
      '.wm-note{margin-top:6px;font-size:12.5px}',
      '.wm-member-row{padding:6px 0}',
      '.wm-member-name{font-size:12.5px;font-weight:500}',
      '.wm-ms-trigger{display:flex;justify-content:space-between;align-items:center;gap:8px;cursor:pointer;text-align:left}',
      '.wm-ms-trigger:hover{border-color:var(--dsw-alias-brand-primary)}',
      '.wm-ms-menu{position:fixed;z-index:1400;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:9px;box-shadow:0 10px 30px rgba(0,0,0,.25);padding:8px;box-sizing:border-box}',
      '.wm-ms-search{width:100%;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px 8px;font:inherit;font-size:12.5px;outline:none;margin-bottom:6px;flex:0 0 auto}',
      '.wm-ms-search:focus{border-color:var(--dsw-alias-brand-primary)}',
      '.wm-ms-bar{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:2px 2px 6px;border-bottom:1px solid var(--dsw-alias-border-l1);margin-bottom:4px;font-size:12px;flex:0 0 auto}',
      '.wm-ms-list{overflow-y:auto;overscroll-behavior:contain;flex:1 1 auto;min-height:0}',
      '.wm-ms-opt{display:flex;align-items:flex-start;gap:7px;padding:6px;border-radius:6px;font-size:12.5px}',
      '.wm-ms-opt:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.wm-ms-opt.locked{opacity:.55;cursor:not-allowed}',
      '.wm-ms-main{min-width:0;flex:1 1 auto;display:flex;flex-direction:column;gap:1px}',
      '.wm-norms{margin:0;padding-left:18px;font-size:12.5px}',
      '.wm-norms li{margin-bottom:4px}',
      '.wm-table{width:100%;border-collapse:collapse;font-size:12.5px}',
      '.wm-table th{text-align:left;font-weight:600;color:var(--dsw-alias-label-secondary);font-size:11.5px;padding:6px 7px;border-bottom:1px solid var(--dsw-alias-border-l1);white-space:nowrap}',
      '.wm-table td{padding:7px;border-bottom:1px solid var(--dsw-alias-border-l1);vertical-align:top}',
      '.wm-table tr:last-child td{border-bottom:none}',
      '.wm-msg-preview{max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.wm-empty{padding:26px 10px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px;border:1px dashed var(--dsw-alias-border-l2);border-radius:9px}',
      '.wm-bar{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}',
      '.wm-bar>i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary)}',
      '.wm-warnbox{position:sticky;top:44px;z-index:25;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:8px;padding:10px 12px;background:var(--dsw-alias-bg-layer-2);margin-bottom:12px;box-shadow:0 2px 10px rgba(0,0,0,.08)}',
      '.wm-ev{display:flex;gap:8px;align-items:baseline;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.8px;padding:4px 0;border-bottom:1px solid var(--dsw-alias-border-l1);white-space:pre-wrap;word-break:break-all}',
      '.wm-ev-time{flex:0 0 58px;color:var(--dsw-alias-label-secondary)}',
      '.wm-ev-mid{color:var(--dsw-alias-brand-primary)}',
      '.wm-ev-stage{color:var(--dsw-alias-label-secondary)}',
      '.wm-ev-type{font-weight:600}',
      '.wm-ev-type.stage{color:var(--dsw-alias-brand-primary)}',
      '.wm-ev-type.message{color:var(--dsw-alias-state-success-primary)}',
      '.wm-ev-type.error{color:var(--dsw-alias-state-error-primary)}',
      '.wm-ev-type.warn,.wm-ev-type.host{color:var(--dsw-alias-state-warn-primary)}',
      '.wm-ev-type.info{color:var(--dsw-alias-label-secondary)}',
      '.wm-ev-scroll{max-height:520px;overflow:auto}',
      '.wm-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-success-primary);margin-right:5px;animation:wmp 1.6s ease-in-out infinite}',
      '@keyframes wmp{0%,100%{opacity:1}50%{opacity:.25}}',
      '.wm-modal-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px}',
      '.wm-modal{background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.25);width:min(720px,100%);max-height:86vh;display:flex;flex-direction:column}',
      '.wm-modal-head{padding:14px 18px;border-bottom:1px solid var(--dsw-alias-border-l1);font-weight:600;font-size:14px;display:flex;justify-content:space-between;align-items:center}',
      '.wm-modal-body{padding:14px 18px;overflow:auto}',
      '.wm-modal-foot{padding:10px 18px;border-top:1px solid var(--dsw-alias-border-l1);display:flex;justify-content:flex-end;gap:8px}',
      '.wm-modal-text{min-height:260px;font-size:13px}',
      '.wm-pre{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.65}',
      '.wm-error{position:sticky;top:44px;z-index:25;color:var(--dsw-alias-state-error-primary);font-size:12.5px;margin-top:8px;padding:8px 12px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:8px;background:var(--dsw-alias-bg-layer-2);box-shadow:0 2px 10px rgba(0,0,0,.08)}',
      '.wm-kv{display:flex;gap:10px;font-size:12.5px;color:var(--dsw-alias-label-secondary);margin-top:4px;flex-wrap:wrap}',
      '.wm-kv b{color:var(--dsw-alias-label-primary);font-weight:600}',
    ].join('\n')

    function SidebarPendingDot() {
      const [, force] = useState(0)
      useEffect(() => api.subscribe(() => force((x) => x + 1)), [])
      if (!api.hasPending || !api.hasPending()) return null
      const summary = api.pendingInboxSummary ? api.pendingInboxSummary() : { total: 0 }
      const label = summary.total > 0 ? ('用户待阅 ' + summary.total + ' 条待处理') : '有待处理的信息'
      return h('span', { title: label, 'aria-label': label, role: 'status', style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 16, height: 16, lineHeight: '16px', padding: '0 4px', borderRadius: 999, background: 'var(--dsw-alias-state-error-primary)', color: '#fff', fontSize: 10, fontWeight: 700, marginLeft: 4, boxSizing: 'border-box', verticalAlign: 'middle' } }, summary.total > 0 ? String(summary.total > 99 ? '99+' : summary.total) : '!')
    }

    return {
      __flowRouting: {
        roundedOrthogonalPath,
        routeFlowEdges,
        FLOW_PORT_SIZE,
        FLOW_ROUTE_RADIUS,
      },
      inject: ['slots'],
      apply(ctx) {
        if (typeof ctx.effect === 'function') ctx.effect(() => api.startLive())
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'whalemeeting', order: 38,
          label: () => '鲸鱼娘大会',
        }, (p) => h(IconWhale, { size: (p && p.size) || 18 })))
        ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
          name: 'sidebar.panellist.trailing', id: 'whalemeeting',
        }, () => h(SidebarPendingDot)))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'whalemeeting',
        }, () => h(App)))
      },
    }
  },
})
