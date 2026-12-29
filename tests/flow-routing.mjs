// v0.1.4-dev.5: obstacle-avoiding rounded orthogonal flow arrows (config + run views), ports, preview, bounded A*.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import { makeChecks } from './lib/harness.mjs'

const { check, finish } = makeChecks()
const __dirname = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(__dirname, '..', 'client.js'), 'utf8')
let loaded = null
const sandbox = { window: { __ModuleLoader__: { load(mod) { loaded = mod } } }, console, Math, Number, String, Array, Map, Set, JSON, Object, Boolean, Date, isFinite }
const finite = (d) => typeof d === 'string' && d.length > 0 && !/NaN|Infinity|undefined/.test(d)
const hasOrthogonal = (r) => r.points.every((p, i) => i === 0 || Math.abs(p.x - r.points[i - 1].x) < 0.01 || Math.abs(p.y - r.points[i - 1].y) < 0.01)
const segmentsOf = (r) => r.points.slice(1).map((b, i) => ({ a: r.points[i], b }))
const crossesInterior = (seg, n) => {
  const eps = 0.05, a = seg.a, b = seg.b
  if (Math.abs(a.y - b.y) < 0.01) return a.y > n.y + eps && a.y < n.y + n.h - eps && Math.max(a.x, b.x) > n.x + eps && Math.min(a.x, b.x) < n.x + n.w - eps
  if (Math.abs(a.x - b.x) < 0.01) return a.x > n.x + eps && a.x < n.x + n.w - eps && Math.max(a.y, b.y) > n.y + eps && Math.min(a.y, b.y) < n.y + n.h - eps
  return true
}
const verifyAvoidsCards = (routes, nodes, edges) => routes.every((r, i) => r && segmentsOf(r).every((seg) => nodes.every((n) => n.id === edges[i].from || n.id === edges[i].to || !crossesInterior(seg, n))))
const collinearOverlap = (r1, r2) => {
  for (const s of segmentsOf(r1)) for (const t of segmentsOf(r2)) {
    const h1 = Math.abs(s.a.y - s.b.y) < 0.01, h2 = Math.abs(t.a.y - t.b.y) < 0.01
    if (h1 !== h2) continue
    if (h1) {
      if (Math.abs(s.a.y - t.a.y) > 0.5) continue
      if (Math.min(Math.max(s.a.x, s.b.x), Math.max(t.a.x, t.b.x)) - Math.max(Math.min(s.a.x, s.b.x), Math.min(t.a.x, t.b.x)) > 0.5) return true
    } else {
      if (Math.abs(s.a.x - t.a.x) > 0.5) continue
      if (Math.min(Math.max(s.a.y, s.b.y), Math.max(t.a.y, t.b.y)) - Math.max(Math.min(s.a.y, s.b.y), Math.min(t.a.y, t.b.y)) > 0.5) return true
    }
  }
  return false
}
const noOverlapPairs = (routes) => { for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) if (collinearOverlap(routes[i], routes[j])) return false; return true }

try {
  vm.runInNewContext(src, sandbox, { filename: 'client.js' })
  const reactStub = { createElement: () => null, useState: () => [], useEffect: () => {}, useRef: () => ({ current: null }), useMemo: (f) => f() }
  const mod = loaded.factory((name) => { if (name === 'react') return reactStub; throw new Error('unexpected require ' + name) })
  const { roundedOrthogonalPath, routeFlowEdges, FLOW_PORT_SIZE } = mod.__flowRouting

  // 1) Rounded orthogonal SVG path formatter.
  const d = roundedOrthogonalPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 200, y: 60 }], 12)
  check(finite(d) && d.startsWith('M 0.00 0.00') && d.endsWith('L 200.00 60.00'), 'rounded path starts at first point and ends at target point')
  check(d.includes(' Q ') && !/[Cc]/.test(d), 'corners use quadratic arcs, not cubic bezier')
  check(roundedOrthogonalPath([{ x: 0, y: 0 }, { x: 100, y: 0 }], 12) === 'M 0.00 0.00 L 100.00 0.00', 'straight orthogonal path collapses to a simple line')

  // 2) Free layout: fan-out/fan-in edges take distinct ports, avoid cards, never overlap each other.
  const nodes = [
    { id: 'A', x: 0, y: 0, w: 232, h: 118 }, { id: 'B', x: 320, y: 0, w: 232, h: 118 },
    { id: 'C', x: 320, y: 200, w: 232, h: 118 }, { id: 'D', x: 0, y: 200, w: 232, h: 118 },
  ]
  const edges = [{ from: 'A', to: 'B' }, { from: 'A', to: 'C' }, { from: 'B', to: 'D' }, { from: 'C', to: 'D' }]
  const routes = routeFlowEdges(nodes, edges)
  check(routes.length === 4 && routes.every((r) => r && finite(r.d) && hasOrthogonal(r)), 'all free-layout edges produce finite orthogonal paths')
  check(routes.every((r) => r.mode === 'standard') && routes.some((r) => r.d.includes(' Q ')), 'routes are routed and bends have rounded corners (straight aligned edges stay straight)')
  check(verifyAvoidsCards(routes, nodes, edges), 'free-layout routes never cut through non-endpoint cards')
  check(noOverlapPairs(routes), 'free-layout fan-out/fan-in edges do not overlap along collinear segments')
  const [ab, ac, bd, cd] = routes
  check(Math.abs(ab.points[0].y - ac.points[0].y) > 1, 'two outgoing edges from A start at distinct ports on its right side')
  check(Math.abs(ab.points[ab.points.length - 1].x - 320) < 0.01 && Math.abs(ac.points[ac.points.length - 1].x - 320) < 0.01, 'fan-out arrows end on target left borders')
  check(Math.abs(bd.points[bd.points.length - 1].y - cd.points[cd.points.length - 1].y) > 1, 'two incoming edges into D end at distinct ports on its right side')

  // 3) Real obstacle avoidance: a card in the direct corridor forces a detour around it.
  const blockedNodes = [{ id: 'A', x: 0, y: 0, w: 232, h: 118 }, { id: 'B', x: 650, y: 0, w: 232, h: 118 }, { id: 'M', x: 300, y: 0, w: 232, h: 118 }]
  const blockedEdge = [{ from: 'A', to: 'B' }]
  const blockedRoutes = routeFlowEdges(blockedNodes, blockedEdge)
  const br = blockedRoutes[0]
  check(!!br && finite(br.d) && hasOrthogonal(br), 'corridor with a middle card still produces a finite orthogonal route')
  check(verifyAvoidsCards(blockedRoutes, blockedNodes, blockedEdge), 'route detours so no segment enters the middle card')
  check(br.points.some((p) => p.y < 0 || p.y > 118), 'detour actually leaves the direct horizontal corridor')
  check(br.d.includes(' Q '), 'detour corners stay rounded')

  // 4) Overlapping/no-gap nodes fall back to a finite external route without NaN or throwing.
  const overlap = routeFlowEdges([{ id: 'X', x: 0, y: 0, w: 232, h: 118 }, { id: 'Y', x: 200, y: 30, w: 232, h: 118 }], [{ from: 'X', to: 'Y' }])
  check(overlap.length === 1 && overlap[0] && finite(overlap[0].d) && hasOrthogonal(overlap[0]) && overlap[0].mode === 'external', 'overlapping nodes use a finite external lane route')
  check(overlap[0].points.some((p) => p.x >= 200 + 232 + 16), 'external fallback lane clears both card right borders')

  // 4b) Regression: the real new-meeting UI numbers its stage keys (1, 2, 3...), not strings.
  // Before this fix, port-group lookups converted the numeric id to a string and crashed with
  // "Cannot read properties of undefined (reading 'h')" the moment the first edge was connected.
  const numNodes = [{ id: 1, x: 38, y: 38, w: 232, h: 118 }, { id: 2, x: 308, y: 38, w: 232, h: 118 }, { id: 3, x: 578, y: 38, w: 232, h: 118 }]
  const numEdges = [{ from: 1, to: 2 }, { from: 1, to: 3 }, { from: 2, to: 3 }]
  let numRoutes = [], numErr = null
  try { numRoutes = routeFlowEdges(numNodes, numEdges) } catch (e) { numErr = e }
  check(!numErr, 'numeric stage keys (real new-meeting UI) never throw in routeFlowEdges')
  check(numRoutes.length === 3 && numRoutes.every((r) => r && finite(r.d) && hasOrthogonal(r) && r.mode === 'standard'), 'numeric stage keys produce three valid routes')
  check(verifyAvoidsCards(numRoutes, numNodes, numEdges) && noOverlapPairs(numRoutes), 'numeric-key routes avoid cards and do not overlap')

  // 5) Layered (run view) layout: right-to-left ports, distinct lanes, avoid cards, no collinear overlap.
  const runNodes = [{ id: 'A', x: 38, y: 38, w: 270, h: 120 }, { id: 'B', x: 38, y: 197, w: 270, h: 120 }, { id: 'C', x: 346, y: 38, w: 270, h: 120 }, { id: 'D', x: 346, y: 197, w: 270, h: 120 }]
  const runEdges = [{ from: 'A', to: 'C' }, { from: 'A', to: 'D' }, { from: 'B', to: 'D' }]
  const runRoutes = routeFlowEdges(runNodes, runEdges, { layered: true, radius: 10, minGap: 24, portPad: 11 })
  check(runRoutes.length === 3 && runRoutes.every((r) => r && finite(r.d) && hasOrthogonal(r) && r.axis === 'h' && r.mode === 'standard'), 'layered routes are finite horizontal orthogonal paths')
  check(verifyAvoidsCards(runRoutes, runNodes, runEdges), 'layered routes never cut through non-endpoint cards')
  check(noOverlapPairs(runRoutes), 'layered fan-out/fan-in edges do not overlap along collinear segments')
  const [rac, rad, rbd] = runRoutes
  check(rac.points[0].x === 308 && rac.points[rac.points.length - 1].x === 346, 'layered arrows go from source right border to target left border')
  check(Math.abs(rac.points[0].y - rad.points[0].y) > 1, 'layered fan-out uses distinct ports on source right side')
  check(Math.abs(rad.points[rad.points.length - 1].y - rbd.points[rbd.points.length - 1].y) > 1, 'layered fan-in uses distinct target ports')
  check(runRoutes.every((r) => r.d.includes(' Q ')), 'layered routes keep rounded corners')

  // 6) Preview line starts at the pressed port, not the card center; routes are memoized (not recomputed per mousemove).
  check(FLOW_PORT_SIZE === 7, 'interface port size is 7px')
  check(/const flowLayout = useMemo\(\(\) => \{/.test(src), 'config routing is memoized on stages/edges/pos')
  check(/side: p\.name, sx, sy, x: pt\.x, y: pt\.y/.test(src), 'port mousedown records the pressed port side and anchor')
  check(/x1: link\.sx != null \? link\.sx :/.test(src) && /y1: link\.sy != null \? link\.sy :/.test(src), 'drag preview line starts from the recorded port anchor')
  check(!/link && pos\[link\.from\] \? h\('line', \{ x1: pos\[link\.from\]\.x \+ FLOW_CARD_W \/ 2/.test(src), 'old card-center preview origin removed')

  // 7) Bounded A* router; old cubic helper is gone; both views use routeFlowEdges; edge SVG above cards/ports.
  check(/expansions < 14000/.test(src) && /const gridRoute = \(it\) =>/.test(src), 'A* routing is bounded and isolated in gridRoute')
  check(/const edgeRoutes = routeFlowEdges\(stageNodes, edges\)/.test(src), 'config FlowModal calls routeFlowEdges')
  check(/const lines = routeFlowEdges\(routeNodes, edges, \{ layered: true/.test(src), 'run view calls routeFlowEdges in layered mode')
  check(!/const curve = \(g\)|C ' \+ \(g\.x1/.test(src), 'old cubic edge helper removed')
  check(/const portHalf = FLOW_PORT_SIZE \/ 2/.test(src) && /width: FLOW_PORT_SIZE, height: FLOW_PORT_SIZE/.test(src), 'four port dots use FLOW_PORT_SIZE positions and size')
  check(/zIndex: 2, overflow: 'visible' \} \},[\s\S]{0,160}h\('defs', null, h\('marker', \{ id: 'wm-arrow'/.test(src), 'config edge SVG is layered above cards/ports')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('flow-routing')
  process.exit(code || process.exitCode || 0)
}
