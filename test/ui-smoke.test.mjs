/**
 * Test UI GĐ B — nạp client.js bằng React GIẢ (không cần trình duyệt/build), render
 * MemoryPage / Detail / Icon với dữ liệu mẫu để bắt lỗi tham chiếu runtime + kiểm cấu trúc:
 * dropdown lọc/sort, ngày observed_at trên card, phân trang, ẩn nút ghi khi readOnly,
 * nút bỏ ghim, form sửa đủ trường, badge pending. KHÔNG đụng DSH_HOME/repo thật.
 *
 *   node test/ui-smoke.test.mjs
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

// ── React giả: hook-context cô lập từng component (như React thật) ──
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
check('nạp được client.js qua __ModuleLoader__', mod !== null)
const api = mod.factory((name) => { if (name === 'react') return React; throw new Error('require ngoài: ' + name) })

// ── DICTS vi/en đủ cặp khoá ──
const viBlock = /vi:\s*{([\s\S]*?)\n      },/.exec(src)
const enBlock = /en:\s*{([\s\S]*?)\n      }/.exec(src)
const keys = (b) => [...b[1].matchAll(/([a-z_0-9]+):\s*['"]/g)].map((m) => m[1])
const viK = new Set(keys(viBlock)); const enK = new Set(keys(enBlock))
check('DICTS vi/en không lệch khoá', [...viK].every((k) => enK.has(k)) && [...enK].every((k) => viK.has(k)), `thiếu en=${[...viK].filter((k) => !enK.has(k))} thiếu vi=${[...enK].filter((k) => !viK.has(k))}`)
for (const k of ['unpin', 'unpin_ok', 'sort_newest', 'sort_oldest', 'sort_confidence', 'type_all', 'scope_all', 'page_prev', 'page_next', 'readonly_note', 'field_type', 'field_scope', 'bad_confidence']) {
  check(`DICTS có khoá mới "${k}" (cả vi lẫn en)`, viK.has(k) && enK.has(k))
}

// ── apply() đăng ký slot ──
const registered = []
const ctx = {
  locale: { register: () => {}, bind: () => (k) => k },
  slots: { inject: (_n, fn) => fn(), register: (meta, comp) => { registered.push({ meta, comp }) } },
  uiWorkspace: {}
}
api.apply(ctx)
check('apply đăng ký đúng main + sidebar.panellist', registered.length === 2)
const pageComp = registered.find((r) => r.meta.name === 'main')?.comp
const iconComp = registered.find((r) => r.meta.name === 'sidebar.panellist')?.comp

const t = (k) => k
const rec = {
  id: 'mem_20261111_0001', statement: 'Record thử nghiệm', type: 'fact', scope: 'self',
  status: 'active', confidence: 0.8, pinned: true, observed_at: '2026-11-11T08:00:00.000Z',
  tags: ['a', 'b'], body: 'bối cảnh', source: { kind: 'user_statement', ref: 'session/01234567-89ab-cdef-0123-456789abcdef', at: '2026-11-11T08:00:00.000Z' },
  links: { supersedes: [{ id: 'mem_20261110_0001' }] }
}
const stats = { total: 120, vectors: 100, byStatus: { active: 118, pending_review: 2 }, byType: { fact: 100, preference: 20 }, byScope: { self: 90, 'project/acme': 30 }, readOnly: false }
const edges = [{ src: rec.id, dst: 'mem_20261110_0002', kind: 'related', note: 'thử' }]

function render (comp, props, queue) { hookCtx = { queue: queue ?? [], idx: 0 }; return comp(props) }
function flat (tree) {
  const out = []
  const walk = (n) => { if (!n || typeof n !== 'object') return; out.push(n); if (typeof n.type === 'function') { walk(expand(n.type, n.props)); return } (n.children ?? []).forEach(walk) }
  walk(tree)
  return out
}
const btn = (f, label) => f.some((n) => n.type === 'button' && n.children.includes(label))
// hook MemoryPage: tab,records,stats,filter,query,hits,viaHits,selected,detail,edges,toast,error,typeF,scopeF,sort,offset,total,(reason…)
const listQueue = (over = {}) => ['list', [rec], stats, 'active', '', null, [], null, null, [], '', '', '', '', 'pinned', 0, 120].map((v, i) => (i in over ? over[i] : v))

// ── danh sách ──
const listFlat = flat(render(pageComp, { t, openSession: null }, listQueue()))
check('danh sách: 3 dropdown lọc type/scope + sort', listFlat.filter((n) => n.type === 'select').length === 3, String(listFlat.filter((n) => n.type === 'select').length))
check('Meta hiện NGÀY observed_at trên card', listFlat.some((n) => n.type === 'span' && n.children.includes('2026-11-11')))
check('có thanh phân trang (prev/next) khi total > PAGE_SIZE', btn(listFlat, 'page_prev') && btn(listFlat, 'page_next'))

// ── readOnly: banner + ẩn nút ghi ──
const roFlat = flat(render(pageComp, { t, openSession: null }, listQueue({ 2: { ...stats, readOnly: true }, 7: rec.id, 8: rec, 9: edges })))
check('readOnly: hiện banner cảnh báo', roFlat.some((n) => n.type === 'div' && n.children.includes('readonly_note')))
for (const f of ['edit', 'emphasize', 'unpin', 'del', 'approve']) check(`readOnly: ẩn nút ghi "${f}"`, !btn(roFlat, f))

// ── Detail ──
const detailComp = flat(render(pageComp, { t, openSession: null }, listQueue({ 7: rec.id, 8: rec, 9: edges }))).find((n) => typeof n.type === 'function' && n.type.name === 'Detail')?.type
check('tìm thấy component Detail', typeof detailComp === 'function')
const dProps = { t, rec, edges, openSession: null, openRecord: () => {}, readOnly: false, onToast: () => {}, onError: () => {}, onChanged: () => {} }
// hook Detail: editing,draft,fields,confirming,audit,showAudit,copied
const dFlat = flat(render(detailComp, dProps, [false, rec.statement, { confidence: '0.8', scope: 'self', type: 'fact', tags: 'a, b' }, false, null, false, false]))
check('Detail: record đã ghim → hiện nút BỎ GHIM', btn(dFlat, 'unpin'))
check('Detail: record đã ghim → ẩn nút ghim lại', !btn(dFlat, 'emphasize'))
const eFlat = flat(render(detailComp, dProps, [true, rec.statement, { confidence: '0.8', scope: 'self', type: 'fact', tags: 'a, b' }, false, null, false, false]))
check('form sửa: đủ 3 input (confidence/scope/tags)', eFlat.filter((n) => n.type === 'input').length === 3, String(eFlat.filter((n) => n.type === 'input').length))
check('form sửa: có select type', eFlat.some((n) => n.type === 'select'))
check('form sửa: có textarea statement', eFlat.some((n) => n.type === 'textarea'))

// ── Icon badge ──
const iFlat = flat(render(iconComp, { size: 18, active: false }, [2]))
check('Icon: badge hiện số pending khi >0', iFlat.some((n) => n.type === 'span' && n.children.includes('2')))
const i0 = flat(render(iconComp, { size: 18, active: false }, [0]))
check('Icon: ẩn badge khi pending=0', !i0.some((n) => n.type === 'span' && n.props.title && String(n.props.title).includes('pending_review')))

console.log(`\nKẾT QUẢ ui-smoke: ${passed} OK / ${failed} FAIL`)
if (failed > 0) process.exitCode = 1