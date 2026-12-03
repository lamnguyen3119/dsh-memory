/**
 * Test smoke KHUNG REDESIGN "Chòm sao ký ức" (12/11) — nạp client.js bằng React GIẢ,
 * kiểm vỏ mới .mem-root + design system + 4 tab (Danh sách/Graph/Hồ sơ/Báo cáo) +
 * ProfileTab render không lỗi + readOnly ẩn nút ghi. KHÔNG đụng DSH_HOME/repo thật.
 *   node test/ui-redesign-smoke.test.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

const here = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

// ── React giả (như ui-smoke) ──
let hookCtx = { queue: [], idx: 0 }
function expand (type, props) {
  const saved = hookCtx
  hookCtx = { queue: [], idx: 0 }
  try { return type(props ?? {}) } finally { hookCtx = saved }
}
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true) }),
  useState: (init) => {
    const v = hookCtx.idx < hookCtx.queue.length ? hookCtx.queue[hookCtx.idx] : (typeof init === 'function' ? init() : init)
    hookCtx.idx += 1
    return [v, () => {}]
  },
  useEffect: () => {},
  useCallback: (fn) => fn,
  useRef: () => ({ current: null })
}
let mod = null
globalThis.window = { __ModuleLoader__: { load: (m) => { mod = m } } }
new Function(src)()
check('nạp được client.js', mod !== null)
const api = mod.factory((name) => { if (name === 'react') return React; throw new Error('require ngoài: ' + name) })

// ── design system hiện diện trong source ──
check('CSS .mem-root + accent synapse', src.includes('.mem-root{--mem-synapse:#14b8a6'))
check('CSS scrollbar riêng (webkit + firefox)', src.includes('::-webkit-scrollbar-thumb') && src.includes('scrollbar-width:thin'))
check('CSS tôn trọng prefers-reduced-motion', src.includes('prefers-reduced-motion'))
check('CSS dùng token DSH (bg-layer-1 + label-primary)', src.includes('--dsw-alias-bg-layer-1') && src.includes('--dsw-alias-label-primary'))
check('badge tint color-mix', src.includes('color-mix(in srgb'))

// ── DICTS đủ khoá tab + hồ sơ, vi/en cân ──
const viBlock = /vi:\s*{([\s\S]*?)\n      },/.exec(src)
const enBlock = /en:\s*{([\s\S]*?)\n      }/.exec(src)
const keys = (b) => [...b[1].matchAll(/([a-z_0-9]+):\s*['"]/g)].map((m) => m[1])
const viK = new Set(keys(viBlock)); const enK = new Set(keys(enBlock))
check('DICTS vi/en không lệch khoá', [...viK].every((k) => enK.has(k)) && [...enK].every((k) => viK.has(k)), `thiếu en=${[...viK].filter((k) => !enK.has(k))} thiếu vi=${[...enK].filter((k) => !viK.has(k))}`)
for (const k of ['tab_list', 'tab_graph', 'tab_profile', 'tab_report', 'profile_name', 'profile_guess', 'profile_refresh', 'profile_no_data', 'profile_empty']) {
  check(`DICTS có khoá "${k}" cả vi/en`, viK.has(k) && enK.has(k))
}

// ── apply + render khung ──
const registered = []
const ctx = {
  locale: { register: () => {}, bind: () => (k) => k },
  slots: { inject: (_n, fn) => fn(), register: (meta, comp) => { registered.push({ meta, comp }) } },
  uiWorkspace: {}
}
api.apply(ctx)
const pageComp = registered.find((r) => r.meta.name === 'main')?.comp
check('đăng ký slot main', pageComp !== undefined)

const t = (k) => k
const rec = { id: 'mem_20261111_0001', statement: 'Record thử', type: 'fact', scope: 'self', status: 'active', confidence: 0.8, pinned: true, observed_at: '2026-11-11T08:00:00.000Z', tags: [], body: '', source: { kind: 'user_statement', ref: 'session/x', at: '2026-11-11T08:00:00.000Z' }, links: {} }
const stats = { total: 120, vectors: 100, byStatus: { active: 118, pending_review: 2 }, byType: { fact: 100 }, byScope: { self: 90 }, readOnly: false }
function render (comp, props, queue) { hookCtx = { queue: queue ?? [], idx: 0 }; return comp(props) }
function flat (tree) {
  const out = []
  const walk = (n) => { if (!n || typeof n !== 'object') return; out.push(n); if (typeof n.type === 'function') { walk(expand(n.type, n.props)); return } (n.children ?? []).forEach(walk) }
  walk(tree)
  return out
}
const listQueue = (tab = 'list', over = {}) => [tab, [rec], stats, 'active', '', null, [], null, null, [], '', '', '', '', 'pinned', 0, 120].map((v, i) => (i in over ? over[i] : v))
const hasClass = (f, cls) => f.some((n) => typeof n.props?.className === 'string' && n.props.className.split(/\s+/).includes(cls))
const btn = (f, label) => f.some((n) => n.type === 'button' && n.children.includes(label))

// ── tab Danh sách: vỏ .mem-root + 4 tab + style tag ──
const listFlat = flat(render(pageComp, { t, openSession: null }, listQueue('list')))
check('khung .mem-root hiện diện', hasClass(listFlat, 'mem-root'))
check('design system tiêm qua ensureStyles vào document.head', src.includes('function ensureStyles') && src.includes("document.createElement('style')") && src.includes('document.head.appendChild'))
check('đủ 4 tab Danh sách/Graph/Hồ sơ/Báo cáo', ['tab_list', 'tab_graph', 'tab_profile', 'tab_report'].every((k) => btn(listFlat, k)))
check('header có nút Thêm ký ức', btn(listFlat, 'add_memory') || listFlat.some((n) => n.type === 'button' && /add|capture|Thêm/i.test(String(n.children))))

// ── tab Hồ sơ: ProfileTab render không lỗi (trạng thái chờ dữ liệu) ──
let profileOk = true
let profileFlat = []
try { profileFlat = flat(render(pageComp, { t, openSession: null }, listQueue('profile'))) } catch (e) { profileOk = false; console.log('  lỗi render profile:', e.message) }
check('tab Hồ sơ render không crash', profileOk)
check('ProfileTab hiện khung chờ/dữ liệu (mem-empty hoặc mem-hero)', hasClass(profileFlat, 'mem-empty') || hasClass(profileFlat, 'mem-hero'))

// ── tab Báo cáo render không lỗi ──
let reportOk = true
try { flat(render(pageComp, { t, openSession: null }, listQueue('report'))) } catch (e) { reportOk = false; console.log('  lỗi render report:', e.message) }
check('tab Báo cáo render không crash', reportOk)

// ── readOnly: ẩn nút ghi ở danh sách ──
const roStats = { ...stats, readOnly: true }
const roFlat = flat(render(pageComp, { t, openSession: null }, listQueue('list', { 2: roStats })))
check('readOnly: không còn nút Thêm ký ức', !btn(roFlat, 'add_memory'))
check('readOnly: hiện banner chỉ-đọc', hasClass(roFlat, 'mem-ro') || roFlat.some((n) => n.type === 'div' && n.children.includes('readonly_note')))

console.log(`\nKẾT QUẢ redesign-smoke: ${passed} OK / ${failed} FAIL`)
if (failed > 0) process.exitCode = 1