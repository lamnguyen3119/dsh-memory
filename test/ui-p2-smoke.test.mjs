/**
 * Test UI GĐ D (P2) — nạp client.js bằng React GIẢ (không trình duyệt/build), kiểm:
 * form capture render + submit đúng route, tìm kiếm live debounce 300ms (đồng hồ thật),
 * toast degraded qua DICTS, nút/form tạo cạnh + đề xuất thay thế trong Detail,
 * graph touch handler (pan/pinch/tap), viewBox responsive, nhãn node chọn/hover khi >25,
 * panel báo cáo (report + digest preview + stats), DICTS vi/en đủ khoá mới.
 * KHÔNG đụng DSH_HOME/repo thật — fetch là mock.
 *
 *   node test/ui-p2-smoke.test.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeCanvas, makeEl, installGraphMocks } from './graph-mock.mjs'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const here = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

// ── React giả: hook theo vị trí + GHI LẠI setter/effect để kiểm hành vi ──
let hookCtx = { queue: [], idx: 0, sets: [], effects: [] }
function expand (type, props) {
  const saved = hookCtx
  hookCtx = { queue: [], idx: 0, sets: [], effects: [] }
  try { return type(props ?? {}) } finally { hookCtx = saved }
}
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true) }),
  useState: (init) => {
    const i = hookCtx.idx
    const v = i < hookCtx.queue.length ? hookCtx.queue[i] : (typeof init === 'function' ? init() : init)
    hookCtx.idx += 1
    return [v, (nv) => { hookCtx.sets.push({ idx: i, value: nv }) }]
  },
  useEffect: (fn) => { hookCtx.effects.push(fn) },
  useCallback: (fn) => fn,
  useRef: () => ({ current: null })
}
let mod = null
globalThis.window = { __ModuleLoader__: { load: (m) => { mod = m } } }
new Function(src)()
check('nạp được client.js qua __ModuleLoader__', mod !== null)
const api = mod.factory((name) => { if (name === 'react') return React; throw new Error('require ngoài: ' + name) })

// ── DICTS: đủ cặp khoá + khoá mới P2 + hết chuỗi tiếng Anh thô ──
const viBlock = /vi:\s*{([\s\S]*?)\n      },/.exec(src)
const enBlock = /en:\s*{([\s\S]*?)\n      }/.exec(src)
const keys = (b) => [...b[1].matchAll(/([a-z_0-9]+):\s*['"]/g)].map((m) => m[1])
const viK = new Set(keys(viBlock)); const enK = new Set(keys(enBlock))
check('DICTS vi/en không lệch khoá', [...viK].every((k) => enK.has(k)) && [...enK].every((k) => viK.has(k)), `thiếu en=${[...viK].filter((k) => !enK.has(k))} thiếu vi=${[...enK].filter((k) => !viK.has(k))}`)
const newKeys = ['capture_new', 'capture_title', 'capture_statement', 'capture_submit', 'capture_ok', 'capture_pinned', 'capture_failed', 'link_new', 'link_title', 'link_target', 'link_pick', 'link_target_ph', 'link_kind', 'link_note', 'link_submit', 'link_ok', 'link_bad_target', 'supersede_new', 'supersede_title', 'supersede_reason', 'supersede_submit', 'supersede_ok', 'supersede_bad', 'degraded_embed', 'degraded_rerank', 'del_ok', 'tab_report', 'report_title', 'report_empty', 'report_history', 'report_digest', 'report_digest_empty', 'report_stats', 'report_when', 'report_mode', 'report_decayed', 'report_views', 'report_swept', 'report_pending', 'report_autocap', 'report_dream', 'report_outbox', 'report_laptop', 'report_laptop_warn', 'graph_open']
check(`DICTS đủ ${newKeys.length} khoá mới P2 (cả vi lẫn en)`, newKeys.every((k) => viK.has(k) && enK.has(k)), newKeys.filter((k) => !viK.has(k) || !enK.has(k)).join(','))
check('hết chuỗi toast degraded tiếng Anh thô', !src.includes("' degraded:"))
check('badge không còn hậu tố tiếng Anh " pending"', !src.includes("badgePending, ' pending'"))
check('debounce 300ms hiện diện trong source', /setTimeout\(\(\) => \{ doSearch\(query\) \}, 300\)/.test(src))

// ── apply() đăng ký slot ──
const registered = []
const ctx = {
  locale: { register: () => {}, bind: () => (k) => k },
  slots: { inject: (_n, fn) => fn(), register: (meta, comp) => { registered.push({ meta, comp }) } },
  uiWorkspace: {}
}
api.apply(ctx)
const pageComp = registered.find((r) => r.meta.name === 'main')?.comp
check('apply đăng ký main', typeof pageComp === 'function')

// ── fetch mock ──
const calls = []
const j = (obj) => ({ ok: true, status: 200, json: async () => obj })
const rec = {
  id: 'mem_20261111_0001', statement: 'Record thử nghiệm', type: 'fact', scope: 'self',
  status: 'active', confidence: 0.8, pinned: true, observed_at: '2026-11-11T08:00:00.000Z',
  tags: ['a', 'b'], body: 'bối cảnh', source: { kind: 'user_statement', ref: 'session/test', at: '2026-11-11T08:00:00.000Z' }, links: {}
}
const otherRec = { ...rec, id: 'mem_20261110_0002', statement: 'Record đích để nối cạnh', pinned: false }
const stats = { total: 120, vectors: 100, byStatus: { active: 118, pending_review: 2 }, byType: { fact: 100 }, byScope: { self: 90 }, readOnly: false }
const reportData = {
  report: { when: '2026-11-11T15:22:26.484Z', mode: 'nightly', records: 394, by_status: { active: 386, superseded: 8 }, decayed: 0, views_changed: 6, swept_gop: 0, swept_xoa: 0, dream: 5, outbox: 0, autocap: 0, pending_duyet: 10, pending_gop: 1, pending_nhap: 0, pending_giu: 0, laptop_idle_days: 11 },
  history: ['2026-11-10T20:30:00.000Z nightly records=390', '2026-11-11T15:22:26.484Z nightly records=394'],
  digest: '# MEMORY — digest thử\n- record thử nghiệm',
  stats: { total: 394, vectors: 380, byStatus: { active: 386, superseded: 8 }, byType: { fact: 300 }, byScope: { self: 200 } },
  readOnly: false
}
const gnodes = Array.from({ length: 30 }, (_, i) => ({
  id: `mem_202611${String(i + 1).padStart(2, '0')}_0001`, type: 'fact',
  scope: ['self', 'project/acme', 'life/nha'][i % 3], confidence: 0.5, status: 'active', active: true,
  pinned: i === 0, label: `Node thử nghiệm số ${i} với nhãn rất dài để kiểm tra cắt chữ`, degree: 1
}))
const graphData = {
  nodes: gnodes,
  edges: gnodes.slice(1).map((n, i) => ({ src: gnodes[i].id, dst: n.id, kind: 'related', note: null })),
  groups: ['life/nha', 'project/acme', 'self'],
  stats: { nodes: 30, edges: 29, hidden_edges: 0, isolated: 0, by_kind: { related: 29 } }
}
globalThis.fetch = async (url, opts) => {
  const u = String(url)
  calls.push({ url: u, opts })
  if (u.startsWith('/api/memory/records')) return j({ records: [rec, otherRec], total: 2 })
  if (u.startsWith('/api/memory/stats')) return j(stats)
  if (u.startsWith('/api/memory/search')) return j({ hits: [rec], via: [], degraded: { embed: true } })
  if (u.startsWith('/api/memory/report')) return j(reportData)
  if (u.startsWith('/api/memory/graph')) return j(graphData)
  if (u.startsWith('/api/memory/capture')) return j({ created: [{ id: 'mem_20261112_0001' }], failed: [] })
  if (u.startsWith('/api/memory/link')) return j({ created: { a: rec.id, b: otherRec.id, kind: 'supports' } })
  if (u.startsWith('/api/memory/supersede')) return j({ proposed: { id: 'mem_20261112_0002', status: 'pending_review' } })
  return j({})
}

const t = (k) => k
function render (comp, props, queue) {
  hookCtx = { queue: queue ?? [], idx: 0, sets: [], effects: [] }
  const tree = comp(props)
  return { tree, ctx: hookCtx }
}
function flat (tree) {
  const out = []
  const walk = (n) => { if (!n || typeof n !== 'object') return; out.push(n); if (typeof n.type === 'function') { walk(expand(n.type, n.props)); return } (n.children ?? []).forEach(walk) }
  walk(tree)
  return out
}
const btn = (f, label) => f.some((n) => n.type === 'button' && n.children.includes(label))
// hook MemoryPage: tab,records,stats,filter,query,hits,viaHits,selected,detail,edges,toast,error,
//                  typeF,scopeF,sort,offset,total,reasonQ,reasonBusy,reasonOut,reasonErr,capOpen,capForm,capBusy
const listQueue = (over = {}) => ['list', [rec], stats, 'active', '', null, [], null, null, [], '', '', '', '', 'pinned', 0, 120, '', false, null, '', false, { statement: '', type: 'fact', scope: 'self', confidence: '0.5', tags: '', pinned: false }, false].map((v, i) => (i in over ? over[i] : v))
const noEvt = { preventDefault () {}, stopPropagation () {} }

// ── 1. tab bar đủ 3 tab ──
const listFlat = flat(render(pageComp, { t, openSession: null }, listQueue()).tree)
check('tab bar có đủ list/graph/report', btn(listFlat, 'tab_list') && btn(listFlat, 'tab_graph') && btn(listFlat, 'tab_report'))
check('toolbar có nút mở form capture', btn(listFlat, 'capture_new'))
check('form capture ĐÓNG mặc định (không textarea)', !listFlat.some((n) => n.type === 'textarea'))

// ── 2. form capture render + submit ──
const cap = render(pageComp, { t, openSession: null }, listQueue({ 21: true }))
const capFlat = flat(cap.tree)
check('capture mở: có textarea statement', capFlat.some((n) => n.type === 'textarea'))
check('capture mở: 4 select (3 lọc + 1 type của form)', capFlat.filter((n) => n.type === 'select').length === 4, String(capFlat.filter((n) => n.type === 'select').length))
check('capture mở: có checkbox pinned', capFlat.some((n) => n.type === 'input' && n.props.type === 'checkbox'))
check('capture mở: có ô confidence type=number', capFlat.some((n) => n.type === 'input' && n.props.type === 'number'))
check('capture mở: nút ghi + huỷ', btn(capFlat, 'capture_submit') && btn(capFlat, 'cancel'))
const capFormNode = capFlat.find((n) => n.type === 'form' && (n.children ?? []).some((c) => c && c.type === 'textarea'))
check('tìm thấy form capture', capFormNode !== undefined)
calls.length = 0
const capFilled = render(pageComp, { t, openSession: null }, listQueue({ 21: true, 22: { statement: 'Ký ức mới từ UI', type: 'preference', scope: 'self', confidence: '0.6', tags: 'a, b', pinned: false } }))
const capForm2 = flat(capFilled.tree).find((n) => n.type === 'form' && (n.children ?? []).some((c) => c && c.type === 'textarea'))
await capForm2.props.onSubmit(noEvt)
await sleep(20)
const capCall = calls.find((c) => c.url.startsWith('/api/memory/capture'))
check('capture submit: POST đúng route', capCall !== undefined && capCall.opts?.method === 'POST', JSON.stringify(calls.map((c) => c.url)))
const capBody = capCall ? JSON.parse(capCall.opts.body) : {}
check('capture submit: body đủ statement/type/confidence/tags', capBody.statements?.[0]?.statement === 'Ký ức mới từ UI' && capBody.statements[0].type === 'preference' && capBody.statements[0].confidence === 0.6 && JSON.stringify(capBody.statements[0].tags) === JSON.stringify(['a', 'b']), JSON.stringify(capBody))
check('capture submit: KHÔNG gửi proposed/internal', capBody.statements[0].proposed === undefined && capBody.internal === undefined)
check('capture submit: toast capture_ok + đóng form', capFilled.ctx.sets.some((s) => s.idx === 10 && s.value === 'capture_ok') && capFilled.ctx.sets.some((s) => s.idx === 21 && s.value === false))
// confidence sai → chặn tại chỗ, không gọi route
calls.length = 0
const capBad = render(pageComp, { t, openSession: null }, listQueue({ 21: true, 22: { statement: 'Ký ức mới từ UI', type: 'fact', scope: 'self', confidence: '1.5', tags: '', pinned: false } }))
await flat(capBad.tree).find((n) => n.type === 'form' && (n.children ?? []).some((c) => c && c.type === 'textarea')).props.onSubmit(noEvt)
check('capture: confidence ngoài 0–1 → báo lỗi, không POST', !calls.some((c) => c.url.startsWith('/api/memory/capture')) && capBad.ctx.sets.some((s) => s.idx === 11 && s.value === 'bad_confidence'))
// readOnly: ẩn nút + form kể cả khi capOpen=true
const roCap = flat(render(pageComp, { t, openSession: null }, listQueue({ 2: { ...stats, readOnly: true }, 21: true })).tree)
check('readOnly: ẩn nút capture_new', !btn(roCap, 'capture_new'))
check('readOnly: không render form capture', !btn(roCap, 'capture_submit') && !roCap.some((n) => n.type === 'textarea'))

// ── 3. tìm kiếm LIVE debounce 300ms (đồng hồ thật) ──
calls.length = 0
const live = render(pageComp, { t, openSession: null }, listQueue({ 4: 'cà phê' }))
const cleanups = live.ctx.effects.map((fn) => fn())
await sleep(120)
check('debounce: CHƯA gọi search trước 300ms', !calls.some((c) => c.url.startsWith('/api/memory/search')))
await sleep(320)
const searchCalls = calls.filter((c) => c.url.startsWith('/api/memory/search'))
check('debounce: gọi search MỘT lần sau ~300ms', searchCalls.length === 1, String(searchCalls.length))
check('debounce: query tiếng Việt encode đúng', searchCalls[0]?.url.includes(encodeURIComponent('cà phê')), searchCalls[0]?.url)
await sleep(30)
check('toast degraded dùng khoá DICTS (degraded_embed)', live.ctx.sets.some((s) => s.idx === 10 && s.value === 'degraded_embed'), JSON.stringify(live.ctx.sets.filter((s) => s.idx === 10)))
check('kết quả search vào hits (giữ 3 tầng + via)', live.ctx.sets.some((s) => s.idx === 5 && Array.isArray(s.value) && s.value.length === 1) && live.ctx.sets.some((s) => s.idx === 6 && Array.isArray(s.value)))
const nBefore = calls.filter((c) => c.url.startsWith('/api/memory/search')).length
cleanups.forEach((c) => { if (typeof c === 'function') c() })
await sleep(350)
check('debounce: cleanup huỷ timer (không tìm thêm)', calls.filter((c) => c.url.startsWith('/api/memory/search')).length === nBefore)
// ô trống → xoá kết quả, về danh sách
const empty = render(pageComp, { t, openSession: null }, listQueue({ 4: '', 5: [rec], 6: [{ id: 'x' }] }))
empty.ctx.effects.forEach((fn) => fn())
check('query rỗng: xoá hits + viaHits', empty.ctx.sets.some((s) => s.idx === 5 && s.value === null) && empty.ctx.sets.some((s) => s.idx === 6 && Array.isArray(s.value) && s.value.length === 0))

// ── 4. Detail: nút + form tạo cạnh, đề xuất thay thế ──
const detailComp = flat(render(pageComp, { t, openSession: null }, listQueue({ 7: rec.id, 8: rec, 9: [] })).tree).find((n) => typeof n.type === 'function' && n.type.name === 'Detail')?.type
check('tìm thấy component Detail', typeof detailComp === 'function')
const toasts = []; const errs = []
const dProps = { t, rec, edges: [], openSession: null, openRecord: () => {}, readOnly: false, onToast: (m) => toasts.push(m), onError: (m) => errs.push(m), onChanged: () => {} }
// hook Detail: editing,draft,fields,confirming,audit,showAudit,copied,linkOpen,linkForm,linkTargets,supOpen,supForm
const dQueue = (over = {}) => [false, rec.statement, { confidence: '0.8', scope: 'self', type: 'fact', tags: 'a, b' }, false, null, false, false, false, { target: '', kind: 'related', note: '' }, [], false, { statement: '', reason: '' }].map((v, i) => (i in over ? over[i] : v))
const dFlat = flat(render(detailComp, dProps, dQueue()).tree)
check('Detail: có nút Tạo cạnh + Đề xuất thay thế', btn(dFlat, 'link_new') && btn(dFlat, 'supersede_new'))
const linkFlat = flat(render(detailComp, dProps, dQueue({ 7: true, 9: [otherRec] })).tree)
check('link form: 2 select (đích + loại cạnh)', linkFlat.filter((n) => n.type === 'select').length === 2, String(linkFlat.filter((n) => n.type === 'select').length))
check('link form: dropdown đích chứa record khác', linkFlat.some((n) => n.type === 'option' && n.props.value === otherRec.id))
check('link form: đủ 4 loại cạnh', ['related', 'supports', 'contradicts', 'insight_from'].every((k) => linkFlat.some((n) => n.type === 'option' && n.props.value === k)))
check('link form: nút tạo + huỷ', btn(linkFlat, 'link_submit') && btn(linkFlat, 'cancel'))
calls.length = 0; toasts.length = 0
const linkFilled = render(detailComp, dProps, dQueue({ 7: true, 8: { target: otherRec.id, kind: 'supports', note: 'vì sao nối' }, 9: [otherRec] }))
await flat(linkFilled.tree).find((n) => n.type === 'form').props.onSubmit(noEvt)
const linkCall = calls.find((c) => c.url.startsWith('/api/memory/link'))
const linkBody = linkCall ? JSON.parse(linkCall.opts.body) : {}
check('link submit: POST /link đúng a/b/kind/note', linkBody.a === rec.id && linkBody.b === otherRec.id && linkBody.kind === 'supports' && linkBody.note === 'vì sao nối', JSON.stringify(linkBody))
check('link submit: toast link_ok', toasts.includes('link_ok'))
errs.length = 0; calls.length = 0
const linkBad = render(detailComp, dProps, dQueue({ 7: true, 8: { target: '', kind: 'related', note: '' } }))
await flat(linkBad.tree).find((n) => n.type === 'form').props.onSubmit(noEvt)
check('link: chưa chọn đích → lỗi link_bad_target, không POST', errs.includes('link_bad_target') && !calls.some((c) => c.url.startsWith('/api/memory/link')))
errs.length = 0; calls.length = 0
const linkSelf = render(detailComp, dProps, dQueue({ 7: true, 8: { target: rec.id, kind: 'related', note: '' } }))
await flat(linkSelf.tree).find((n) => n.type === 'form').props.onSubmit(noEvt)
check('link: đích = chính nó → chặn', errs.includes('link_bad_target') && calls.length === 0)
// supersede
const supFlat = flat(render(detailComp, dProps, dQueue({ 10: true, 11: { statement: rec.statement, reason: '' } })).tree)
check('supersede form: textarea + ô lý do + nút gửi', supFlat.some((n) => n.type === 'textarea') && btn(supFlat, 'supersede_submit'))
calls.length = 0; toasts.length = 0
const supFilled = render(detailComp, dProps, dQueue({ 10: true, 11: { statement: 'Bản thay thế đúng hơn', reason: 'bản cũ lỗi thời' } }))
await flat(supFilled.tree).find((n) => n.type === 'form').props.onSubmit(noEvt)
const supCall = calls.find((c) => c.url.startsWith('/api/memory/supersede'))
const supBody = supCall ? JSON.parse(supCall.opts.body) : {}
check('supersede submit: POST đúng old_id/statement/reason', supBody.old_id === rec.id && supBody.statement === 'Bản thay thế đúng hơn' && supBody.reason === 'bản cũ lỗi thời', JSON.stringify(supBody))
check('supersede submit: toast supersede_ok', toasts.includes('supersede_ok'))
errs.length = 0; calls.length = 0
const supBad = render(detailComp, dProps, dQueue({ 10: true, 11: { statement: 'Bản mới', reason: '' } }))
await flat(supBad.tree).find((n) => n.type === 'form').props.onSubmit(noEvt)
check('supersede: thiếu lý do → supersede_bad, không POST', errs.includes('supersede_bad') && !calls.some((c) => c.url.startsWith('/api/memory/supersede')))
// readOnly: ẩn cả nút lẫn form
const roDetail = flat(render(detailComp, { ...dProps, readOnly: true }, dQueue({ 7: true, 10: true })).tree)
check('readOnly Detail: ẩn nút link_new/supersede_new', !btn(roDetail, 'link_new') && !btn(roDetail, 'supersede_new'))
check('readOnly Detail: không render form link/supersede', !btn(roDetail, 'link_submit') && !btn(roDetail, 'supersede_submit'))

// ── 5. Graph ĐỘNG: canvas + lực + tương tác (mock canvas/DOM/RAF, không SVG) ──
const graphComp = flat(render(pageComp, { t, openSession: null }, listQueue({ 0: 'graph' })).tree).find((n) => typeof n.type === 'function' && n.type.name === 'GraphTab')?.type
check('tìm thấy component GraphTab', typeof graphComp === 'function')
const opened = []
const gProps = { t, onOpen: (id) => opened.push(id), onError: () => {} }
// Cài mock canvas/DOM/RAF + tạm đổi useRef để nắm ref canvas/wrap (engine cần ref thật).
const gMocks = installGraphMocks({ dpr: 2 })
const origUseRef = React.useRef
let refSlots = []
React.useRef = (init) => { const r = { current: init ?? null }; refSlots.push(r); return r }
function gSetup () {
  gMocks.rafQueue.length = 0
  opened.length = 0
  refSlots = []
  const canvas = makeCanvas()
  const wrap = makeEl('div')
  const r = render(graphComp, gProps, [graphData, false, ''])
  refSlots[0].current = canvas   // canvasRef
  refSlots[1].current = wrap     // wrapRef
  const cleanups = r.ctx.effects.map((fn) => fn())
  return { engine: canvas.__graph, canvas, wrap, sets: r.ctx.sets, tree: r.tree, cleanups }
}
const g0 = gSetup()
const gFlat = flat(g0.tree)
const canvasNode = gFlat.find((n) => n.type === 'canvas')
check('graph: render canvas thay SVG (không còn viewBox)', canvasNode !== undefined && !gFlat.some((n) => n.type === 'svg' && n.props.viewBox))
check('graph: touchAction none (không cuộn trang khi kéo)', canvasNode.props.style?.touchAction === 'none')
check('graph: engine gắn canvas.__graph + đủ node/edge (contract /graph)', g0.engine != null && g0.engine.nodes.length === 30 && g0.engine.edges.length === 29)
const gRo = gMocks.roInstances.find((ro) => ro.el === g0.wrap)
gRo.trigger(400, 300)
check('graph: ResizeObserver đo khung → backing store 400×300 @2x', g0.canvas.width === 800 && g0.canvas.height === 600)
gRo.trigger(100, 100)
check('graph: khung quá nhỏ kẹp sàn 320×300', g0.engine.w === 320 && g0.engine.h === 300)
check('graph: đủ listener mouse/touch/wheel trên canvas', ['mousedown', 'mousemove', 'wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel'].every((k) => (g0.canvas._listeners[k] ?? []).length > 0))
// nhãn: 30 node zoom xa → không nhãn đại trà; hover → hiện nhãn cắt 26
const gLab = gSetup()
gMocks.flushRaf()
check('graph >25 node: zoom xa không hover/chọn → không nhãn', gLab.canvas.ctx.calls.filter((c) => c[0] === 'fillText').length === 0)
const nl = gLab.engine.nodes[3]; const sl = gLab.engine.toScreen(nl)
gLab.canvas.dispatch('mousemove', { clientX: sl.x, clientY: sl.y })
gLab.engine.draw()
const hoverTexts = gLab.canvas.ctx.calls.filter((c) => c[0] === 'fillText').map((c) => c[1])
check('graph: hover → hiện đúng 1 nhãn', hoverTexts.length === 1, JSON.stringify(hoverTexts))
check('graph: nhãn cắt 26 ký tự + …', hoverTexts[0] === nl.label.slice(0, 26) + '…', hoverTexts[0])
// chạm chọn node → picked + card + nút mở
const gPick = gSetup()
const npick = gPick.engine.nodes[5]; const spick = gPick.engine.toScreen(npick)
gPick.canvas.dispatch('touchstart', { touches: [{ clientX: spick.x, clientY: spick.y }], preventDefault () {} })
gPick.canvas.dispatch('touchend', { touches: [] })
gPick.engine.draw()
check('graph: chạm chọn → picked + hiện nhãn', gPick.engine.picked === npick.id && gPick.canvas.ctx.calls.some((c) => c[0] === 'fillText'))
check('graph: card thông tin + nút mở (graph_open)', gPick.engine.card.style.display === 'block' && gPick.engine.cardBtn.textContent === 'graph_open')
// touch 1 ngón nền: orbit 3D (15/11 — pan touch là 2 ngón)
const gPan = gSetup()
const pyaw0 = gPan.engine.orbit.yaw
gPan.canvas.dispatch('touchstart', { touches: [{ clientX: 10, clientY: 20 }], preventDefault () {} })
gPan.canvas.dispatch('touchmove', { touches: [{ clientX: 50, clientY: 60 }], preventDefault () {} })
check('touch 1 ngón nền: orbit yaw đổi (3D)', gPan.engine.orbit.yaw !== pyaw0)
gPan.canvas.dispatch('touchend', { touches: [] })
opened.length = 0
const npan = gPan.engine.nodes[0]; const span = gPan.engine.toScreen(npan)
gPan.canvas.dispatch('touchstart', { touches: [{ clientX: span.x, clientY: span.y }], preventDefault () {} })
gPan.canvas.dispatch('touchend', { touches: [] })
check('touch pan xong: tap nối tiếp KHÔNG mở/chọn nhầm', opened.length === 0 && gPan.engine.picked === null)
// pinch 2 ngón: zoom ×2
const gPinch = gSetup()
const kp0 = gPinch.engine.cam.k
gPinch.canvas.dispatch('touchstart', { touches: [{ clientX: 0, clientY: 0 }, { clientX: 100, clientY: 0 }], preventDefault () {} })
gPinch.canvas.dispatch('touchmove', { touches: [{ clientX: 0, clientY: 0 }, { clientX: 200, clientY: 0 }], preventDefault () {} })
check('touch pinch: zoom ×2 (khoảng cách 100→200)', Math.abs(gPinch.engine.cam.k - kp0 * 2) < 1e-9, `${gPinch.engine.cam.k} vs ${kp0 * 2}`)
gPinch.canvas.dispatch('touchend', { touches: [] })
// tap node: picked thay vì mở trang
const gTap = gSetup()
const ntap = gTap.engine.nodes[0]; const stap = gTap.engine.toScreen(ntap)
gTap.canvas.dispatch('touchstart', { touches: [{ clientX: stap.x, clientY: stap.y }], preventDefault () {} })
gTap.canvas.dispatch('touchend', { touches: [] })
check('touch tap: chọn node (picked) thay vì mở trang', opened.length === 0 && gTap.engine.picked === ntap.id)
// click chuột thường: vẫn mở record như cũ (không phá hành vi GĐ trước)
const gMouse = gSetup()
opened.length = 0
const nm = gMouse.engine.nodes[0]; const sm = gMouse.engine.toScreen(nm)
gMouse.canvas.dispatch('mousedown', { button: 0, clientX: sm.x, clientY: sm.y, preventDefault () {} })
gMocks.win.dispatch('mouseup', { clientX: sm.x, clientY: sm.y })
check('mouse click: vẫn mở record như cũ', opened.length === 1 && opened[0] === nm.id, JSON.stringify(opened))
React.useRef = origUseRef

// ── 6. Panel báo cáo ──
const reportComp = flat(render(pageComp, { t, openSession: null }, listQueue({ 0: 'report' })).tree).find((n) => typeof n.type === 'function' && n.type.name === 'ReportTab')?.type
check('tìm thấy component ReportTab (tab report của trang)', typeof reportComp === 'function')
const rProps = { t, stats, onError: () => {} }
const rFlat = flat(render(reportComp, rProps, [reportData, false]).tree)
check('report: tiêu đề consolidation gần nhất', rFlat.some((n) => n.children.includes('report_title')))
check('report: hiện when/mode của dòng cuối', rFlat.some((n) => n.children.includes('2026-11-11T15:22:26.484Z')) && rFlat.some((n) => n.children.includes('nightly')))
check('report: metric records=394 + pending 10/1/0/0', rFlat.some((n) => n.children.includes('394')) && rFlat.some((n) => n.children.includes('10 / 1 / 0 / 0')))
check('report: laptop idle 11 ngày → cảnh báo', rFlat.some((n) => n.children.includes('report_laptop_warn')))
check('report: history 2 dòng trong pre', rFlat.some((n) => n.type === 'pre' && String(n.children[0]).includes('records=390') && String(n.children[0]).includes('records=394')))
check('report: digest preview đúng nội dung', rFlat.some((n) => n.type === 'pre' && String(n.children[0]).includes('# MEMORY — digest thử')))
check('report: mục stats (byStatus/byType/byScope)', rFlat.some((n) => n.children.includes('report_stats')) && rFlat.some((n) => typeof n.children[0] === 'string' && n.children[0].includes('active: 386')))
const rEmpty = flat(render(reportComp, rProps, [{ report: null, history: [], digest: null, stats: {} }, false]).tree)
check('report trống: hiện report_empty + report_digest_empty', rEmpty.some((n) => n.children.includes('report_empty')) && rEmpty.some((n) => n.children.includes('report_digest_empty')))
calls.length = 0
const rLoad = render(reportComp, rProps, [])
check('report: chưa tải → loading', flat(rLoad.tree).some((n) => n.children.includes('loading')))
rLoad.ctx.effects.forEach((fn) => fn())
await sleep(20)
check('report: effect gọi GET /api/memory/report', calls.some((c) => c.url.startsWith('/api/memory/report')))

console.log(`\nKẾT QUẢ ui-p2-smoke: ${passed} OK / ${failed} FAIL`)
if (failed > 0) process.exitCode = 1