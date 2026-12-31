// Static UI-policy checks: keep the original sticky banners, make stage_result sticky too, and
// do not add any cross-tab pause banner to the App shell.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { makeChecks } from './lib/harness.mjs'

const { check, finish } = makeChecks()
const __dirname = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(__dirname, '..', 'client.js'), 'utf8')
try {
  check(/\.wm-warnbox\{position:sticky;top:44px;z-index:25;/.test(src), 'wm-warnbox is sticky floating style')
  check(/meeting\.state === 'PAUSED' && meeting\.pauseReason === 'network_outage'\) \? h\('div', \{ className: 'wm-warnbox'/.test(src), 'network_outage auto-pause keeps sticky alert banner')
  check(/meeting\.state === 'PAUSED' && meeting\.pauseReason === 'recovery_check'\) \? h\('div', \{ className: 'wm-warnbox'/.test(src), 'recovery_check abnormal pause keeps sticky alert banner')
  check(/pausedStage \? h\('div', \{ className: 'wm-warnbox', style: \{ border: '1px solid var\(--dsw-alias-state-error-primary\)' \} \}/.test(src), 'stage_result abnormal pause now uses sticky wm-warnbox')
  check(/lockWaiting \? h\('div', \{ className: 'wm-warnbox'/.test(src), 'lock_conflict blocking pause keeps sticky banner')
  check(/const waiting = \(meeting\.members \|\| \[\]\)\.filter\(\(m\) => m\.status === 'waiting_approval'\)/.test(src) && /waiting\.length \? h\('div', \{ className: 'wm-warnbox' \}/.test(src) && /WAITING_APPROVAL/.test(src), 'original waiting_approval sticky banner is preserved')
  check(/const waitingUser = \(meeting\.members \|\| \[\]\)\.filter\(\(m\) => m\.status === 'waiting_user'\)/.test(src) && /waitingUser\.length \? h\('div', \{ className: 'wm-warnbox' \}/.test(src) && /WAITING_USER/.test(src), 'original waiting_user sticky banner is preserved')
  check(/meeting\.pauseReason === 'user'\) \? h\('div', \{ className: 'wm-warnbox'/.test(src) && /大会已暂停（用户）/.test(src), 'original manual user pause warning banner is preserved')
  check(/waiting_approval: \{ label: '等待授权'/.test(src) && /waiting_user: \{ label: '等待用户输入'/.test(src), 'member status labels remain available for member table')
  // Banner stays inside RunViewTab (not added to App top-level header/tabs).
  const appStart = src.indexOf('function App()')
  const appHead = appStart >= 0 ? src.slice(appStart) : ''
  check(appHead && !/pauseReason === 'network_outage'|pauseReason === 'recovery_check'|pauseReason === 'stage_result'/.test(appHead), 'no cross-tab pause banner added to App shell')
  check(!/wm-pause-banner|globalPauseBanner/.test(src), 'no new cross-tab global pause banner machinery added')
} catch (e) {
  console.error('EXCEPTION', e)
  process.exitCode = 1
} finally {
  const code = finish('ui-banners')
  process.exit(code || process.exitCode || 0)
}
