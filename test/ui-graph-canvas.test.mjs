/**
 * Test Graph ĐỘNG (canvas + force simulation) — nạp client.js bằng React GIẢ +
 * canvas/DOM/RAF mock (graph-mock.mjs), KHÔNG trình duyệt, KHÔNG package ngoài.
 *
 * Kiểm: lực hội tụ (alpha giảm về 0 rồi DỪNG RAF), hit-test grid đúng node,
 * drag/zoom/pan (mouse + touch + pinch), hover KHÔNG setState React (vá lag),
 * render canvas gọi đúng (arc/line/dash/label), theme resolve, destroy sạch,
 * và hiệu năng với ~394 node (thang thật của anh Minh).
 *
 *   node test/ui-graph-canvas.test.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeCanvas, makeEl, installGraphMocks, createReactMock } from './graph-mock.mjs'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const here = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')

// ── nạp client.js với React giả (ref ổn định) ──
const RM = createReactMock()
const mocks = installGraphMocks({ dpr: 2 })
let mod = null
globalThis.window.__ModuleLoader__ = { load: (m) => { mod = m } }
new Function(src)()
check('nạp được client.js qua __ModuleLoader__', mod !== null)
const api = mod.factory((name) => { if (name === 'react') return RM.React; throw new Error('require ngoài: ' + name) })

// ── fetch mock ──
const calls = []
const j = (obj) => ({ ok: true, status: 200, json: async () => obj })
const gnodes = Array.from({ length: 30 }, (_, i) => ({
  id: `mem_202611${String(i + 1).padStart(2, '0')}_0001`, type: 'fact',
  scope: ['self', 'project/acme', 'life/nha'][i % 3], confidence: 0.5 + (i % 5) * 0.1,
  status: i === 29 ? 'superseded' : 'active', active: i !== 29,
  pinned: i === 0, label: `Node thử nghiệm số ${i} với nhãn rất dài để kiểm tra cắt chữ`, degree: 1
}))
const graphData = {
  nodes: gnodes,
  edges: gnodes.slice(1).map((n, i) => ({ src: gnodes[i].id, dst: n.id, kind: i === 5 ? 'contradicts' : 'related', note: null })),
  groups: ['life/nha', 'project/acme', 'self'],
  stats: { nodes: 30, edges: 29, hidden_edges: 0, isolated: 0, by_kind: { related: 28, contradicts: 1 } }
}
globalThis.fetch = async (url) => {
  const u = String(url); calls.push(u)
  if (u.startsWith('/api/memory/graph')) return j(graphData)
  if (u.startsWith('/api/memory/stats')) return j({ total: 30, vectors: 30, byStatus: { active: 29 }, byType: {}, byScope: {}, readOnly: false })
  if (u.startsWith('/api/memory/records')) return j({ records: [], total: 0 })
  return j({})
}

const registered = []
const ctx = {
  locale: { register: () => {}, bind: () => (k) => k },
  slots: { inject: (_n, fn) => fn(), register: (meta, comp) => { registered.push({ meta, comp }) } },
  uiWorkspace: {}
}
api.apply(ctx)
const pageComp = registered.find((r) => r.meta.name === 'main')?.comp
const t = (k) => k
const opened = []
// tìm GraphTab không expand (tránh chạy hook thừa)
const listQueue = ['graph', [], { total: 30, vectors: 30, byStatus: {}, byType: {}, byScope: {}, readOnly: false }, 'active', '', null, [], null, null, [], '', '', '', '', 'pinned', 0, 30, '', false, null, '', false, { statement: '', type: 'fact', scope: 'self', confidence: '0.5', tags: '', pinned: false }, false]
const pageTree = RM.render(pageComp, { t, openSession: null }, listQueue).tree
const graphComp = RM.findComp(pageTree, 'GraphTab')
check('tìm thấy component GraphTab', typeof graphComp === 'function')

/** Dựng GraphTab + chạy effect → engine gắn vào canvas. Mỗi lần gọi là engine mới. */
function setupGraph (data, opts = {}) {
  mocks.rafQueue.length = 0
  opened.length = 0
  const canvas = makeCanvas()
  const wrap = makeEl('div')
  wrap.getBoundingClientRect = () => ({ left: 0, top: 0, width: opts.w ?? 900, height: opts.h ?? 620 })
  const queue = [data, false, opts.query ?? '']
  const r = RM.render(graphComp, { t, onOpen: (id) => opened.push(id), onError: () => {} }, queue)
  queue[3].current = canvas   // canvasRef
  queue[4].current = wrap     // wrapRef
  const cleanups = r.effects.map((fn) => fn())
  return { canvas, wrap, engine: canvas.__graph, queue, sets: r.sets, cleanups, tree: r.tree }
}
const noEvt = { preventDefault () {}, stopPropagation () {} }
const settle = (engine) => { for (let i = 0; i < 400 && engine.alpha > 0; i++) engine.tick() }

// ── 1. cấu trúc: canvas thay SVG, contract giữ nguyên ──
const g0 = setupGraph(graphData)
check('GraphTab render canvas (không còn SVG viewBox)', RM.flat(g0.tree).some((n) => n.type === 'canvas') && !RM.flat(g0.tree).some((n) => n.type === 'svg' && n.props.viewBox))
const canvasNode = RM.flat(g0.tree).find((n) => n.type === 'canvas')
check('canvas touchAction none (không cuộn trang khi kéo)', canvasNode.props.style?.touchAction === 'none')
check('engine gắn vào canvas.__graph sau effect', g0.engine != null && Array.isArray(g0.engine.nodes))
check('engine nhận đủ node/edge từ API (giữ contract /graph)', g0.engine.nodes.length === 30 && g0.engine.edges.length === 29)
check('node giữ trường contract id/scope/type/confidence/status', g0.engine.nodes[0].id === gnodes[0].id && g0.engine.nodes[0].scope === gnodes[0].scope && g0.engine.nodes[0].confidence === gnodes[0].confidence && g0.engine.nodes[0].status === 'active')
check('ResizeObserver observe khung wrap', mocks.roInstances.some((ro) => ro.el === g0.wrap))
check('canvas đủ listener mouse/touch/wheel', ['mousedown', 'mousemove', 'mouseleave', 'wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel'].every((k) => (g0.canvas._listeners[k] ?? []).length > 0))
// edge đầu缺失 bị lọc
const badEdge = { nodes: gnodes.slice(0, 3), edges: [{ src: gnodes[0].id, dst: 'mem_missing', kind: 'related' }], groups: ['self'], stats: {} }
const gBad = setupGraph(badEdge)
check('cạnh trỏ node thiếu bị lọc (không vẽ được)', gBad.engine.edges.length === 0)

// ── 2. resize responsive + DPR ──
const ro = mocks.roInstances.find((r) => r.el === g0.wrap)
ro.trigger(400, 300)
check('resize theo khung đo → backing store nhân DPR (400×300 @2x)', g0.canvas.width === 800 && g0.canvas.height === 600 && g0.engine.w === 400 && g0.engine.h === 300)
ro.trigger(100, 100)
check('khung quá nhỏ kẹp sàn 320×300', g0.engine.w === 320 && g0.engine.h === 300)

// ── 3. mô phỏng lực: hội tụ + dừng RAF ──
const gSim = setupGraph(graphData)
check('alpha khởi đầu = 1', gSim.engine.alpha === 1)
let mono = true; let prev = gSim.engine.alpha
for (let i = 0; i < 400 && gSim.engine.alpha > 0; i++) { gSim.engine.tick(); if (gSim.engine.alpha > prev + 1e-9) mono = false; prev = gSim.engine.alpha }
check('tick: alpha giảm đơn điệu về 0 (hội tụ)', mono && gSim.engine.alpha === 0)
check('grid không gian được dùng (repulsion + hit-test)', gSim.engine.grid instanceof Map && gSim.engine.grid.size > 0)
check('vị trí hữu hạn, không NaN sau hội tụ', gSim.engine.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)))
let minD = Infinity
for (let i = 0; i < gSim.engine.nodes.length; i++) for (let k = i + 1; k < gSim.engine.nodes.length; k++) { const a = gSim.engine.nodes[i]; const b = gSim.engine.nodes[k]; minD = Math.min(minD, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)) }
check('repulsion tách node không chồng khít (minDist > 1)', minD > 1, String(minD))
let sumL = 0
for (const e of gSim.engine.edges) { const a = gSim.engine.byId.get(e.src); const b = gSim.engine.byId.get(e.dst); sumL += Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) }
const avgL = sumL / gSim.engine.edges.length
check('spring: chiều dài cạnh trung bình quanh mức nghỉ (40–220)', avgL > 40 && avgL < 220, String(avgL))
// RAF dừng khi lắng
const gRaf = setupGraph(graphData)
gRaf.engine.rotateOn = false
const frames = mocks.flushRaf()
check('mô phỏng lắng → DỪNG RAF (idle không đốt CPU)', gRaf.engine.alpha === 0 && mocks.rafQueue.length === 0 && frames > 10, `frames=${frames}`)
const beforeCalls = gRaf.canvas.ctx.calls.length
gRaf.engine.requestDraw()
check('idle: requestDraw vẽ đúng 1 frame rồi dừng', mocks.rafQueue.length === 1 && mocks.stepRaf() && mocks.rafQueue.length === 0 && gRaf.canvas.ctx.calls.length > beforeCalls)

// ── 4. hit-test grid ──
const gHit = setupGraph(graphData)
const n5 = gHit.engine.nodes[5]
const s5 = gHit.engine.toScreen(n5)
check('hit-test đúng node dưới con trỏ', gHit.engine.hitTest(s5.x, s5.y)?.id === n5.id)
check('hit-test vùng trống → null', gHit.engine.hitTest(-9999, -9999) === null)
// dung sai 4px: dời 1 node ra xa cô lập rồi test mép
const iso = gHit.engine.nodes[10]
iso.x = 5000; iso.y = 5000; gHit.engine.rebuildGrid()
const si = gHit.engine.toScreen(iso)
const rPx = gHit.engine.screenRadius(iso)
check('hit-test có dung sai ~4px ngoài bán kính', gHit.engine.hitTest(si.x + rPx + 2, si.y)?.id === iso.id)
check('hit-test ngoài dung sai → null', gHit.engine.hitTest(si.x + rPx + 30, si.y) === null)

// ── 5. HOVER không setState React (MẤU CHỐT vá lag) ──
const gHov = setupGraph(graphData)
const baseSets = gHov.sets.length
const n3 = gHov.engine.nodes[3]
const s3 = gHov.engine.toScreen(n3)
for (let i = 0; i < 60; i++) gHov.canvas.dispatch('mousemove', { clientX: s3.x + (i % 5), clientY: s3.y + (i % 3) })
check('hover: 60 lần chuột nhích KHÔNG setState React', gHov.sets.length === baseSets, `sets=${gHov.sets.length}`)
check('hover đúng node → engine.hover cập nhật', gHov.engine.hover === n3.id)
check('hover → card overlay hiện (display block)', gHov.engine.card.style.display === 'block')
check('card hiện đúng statement + scope/type/confidence', gHov.engine.cardSt.textContent === n3.label && gHov.engine.cardMeta.textContent.includes(n3.scope) && gHov.engine.cardMeta.textContent.includes('confidence') && gHov.engine.cardMeta.textContent.includes(String(n3.confidence)))
check('card có nút Mở ký ức (graph_open)', gHov.engine.cardBtn.textContent === 'graph_open')
// không churn DOM khi vẫn trong 1 node
gHov.engine.cardSt.textContent = 'SENTINEL'
for (let i = 0; i < 20; i++) gHov.canvas.dispatch('mousemove', { clientX: s3.x + (i % 3), clientY: s3.y })
check('hover trong cùng node: KHÔNG dựng lại card (không churn DOM)', gHov.engine.cardSt.textContent === 'SENTINEL')
// card nằm trong wrap (overlay absolute, không đổi layout)
check('card là con của wrap (overlay, không nằm trong flow)', gHov.wrap.children.includes(gHov.engine.card))
gHov.canvas.dispatch('mouseleave', {})
check('mouseleave → hover null + card ẩn', gHov.engine.hover === null && gHov.engine.card.style.display === 'none')
// hover sang node khác → card đổi nội dung
const n7 = gHov.engine.nodes[7]; const s7 = gHov.engine.toScreen(n7)
gHov.canvas.dispatch('mousemove', { clientX: s7.x, clientY: s7.y })
check('hover sang node khác → card đổi đúng node', gHov.engine.hover === n7.id && gHov.engine.cardSt.textContent === n7.label)

// ── 6. kéo node (mouse) + hâm alpha ──
const gDrag = setupGraph(graphData)
settle(gDrag.engine)
const nd = gDrag.engine.nodes[5]; const sd = gDrag.engine.toScreen(nd)
gDrag.canvas.dispatch('mousedown', { button: 0, clientX: sd.x, clientY: sd.y, preventDefault () {} })
check('kéo node: hâm lại alpha ≥ 0.3', gDrag.engine.alpha >= 0.3 && gDrag.engine.alphaTarget === 0.3)
mocks.win.dispatch('mousemove', { clientX: sd.x + 60, clientY: sd.y + 40 })
const wd = gDrag.engine.toWorld({ x: sd.x + 60, y: sd.y + 40 }, nd)
check('kéo node: vị trí bám con trỏ', Math.abs(nd.x - wd.x) < 1e-6 && Math.abs(nd.y - wd.y) < 1e-6)
mocks.win.dispatch('mouseup', { clientX: sd.x + 60, clientY: sd.y + 40 })
check('thả node: bỏ ghim fx/fy + alphaTarget về 0 (nguội dần)', nd.fx === null && nd.fy === null && gDrag.engine.alphaTarget === 0)

// ── 7. pan nền (mouse) ──
const gPan = setupGraph(graphData)
const cx0 = gPan.engine.cam.x; const cy0 = gPan.engine.cam.y
const nx0 = gPan.engine.nodes[0].x
gPan.canvas.dispatch('mousedown', { button: 2, clientX: 5, clientY: 5, preventDefault () {} })
mocks.win.dispatch('mousemove', { clientX: 45, clientY: 45 })
check('pan nền: camera đúng delta (40,40)', gPan.engine.cam.x === cx0 + 40 && gPan.engine.cam.y === cy0 + 40)
check('pan nền: node KHÔNG di chuyển', gPan.engine.nodes[0].x === nx0)
mocks.win.dispatch('mouseup', { clientX: 45, clientY: 45 })

// ── 8. click chuột mở record + suppress sau kéo ──
const gClick = setupGraph(graphData)
const nc = gClick.engine.nodes[3]; const sc = gClick.engine.toScreen(nc)
gClick.canvas.dispatch('mousedown', { button: 0, clientX: sc.x, clientY: sc.y, preventDefault () {} })
mocks.win.dispatch('mouseup', { clientX: sc.x, clientY: sc.y })
check('mouse click node (không kéo) → onOpen đúng id', opened.length === 1 && opened[0] === nc.id, JSON.stringify(opened))
// kéo xong → click nối tiếp bị chặn
const gSup = setupGraph(graphData)
const ns = gSup.engine.nodes[5]; const ss = gSup.engine.toScreen(ns)
gSup.canvas.dispatch('mousedown', { button: 0, clientX: ss.x, clientY: ss.y, preventDefault () {} })
mocks.win.dispatch('mousemove', { clientX: ss.x + 80, clientY: ss.y + 80 })
mocks.win.dispatch('mouseup', { clientX: ss.x + 80, clientY: ss.y + 80 })
opened.length = 0
const ns2 = gSup.engine.nodes[8]; const ss2 = gSup.engine.toScreen(ns2)
gSup.canvas.dispatch('mousedown', { button: 0, clientX: ss2.x, clientY: ss2.y, preventDefault () {} })
mocks.win.dispatch('mouseup', { clientX: ss2.x, clientY: ss2.y })
check('click ngay sau kéo → KHÔNG mở nhầm (suppress 350ms)', opened.length === 0, JSON.stringify(opened))

// ── 9. wheel zoom + neo điểm ──
const gZoom = setupGraph(graphData)
const k0 = gZoom.engine.cam.k
const p = { x: 300, y: 200 }
const w0 = gZoom.engine.toWorld(p)
gZoom.canvas.dispatch('wheel', { deltaY: -100, clientX: p.x, clientY: p.y, preventDefault () {} })
const w1 = gZoom.engine.toWorld(p)
check('wheel zoom: k tăng', gZoom.engine.cam.k > k0)
check('wheel zoom: neo điểm dưới con trỏ (world bất biến)', Math.abs(w0.x - w1.x) < 1e-6 && Math.abs(w0.y - w1.y) < 1e-6)
for (let i = 0; i < 40; i++) gZoom.canvas.dispatch('wheel', { deltaY: -100, clientX: p.x, clientY: p.y, preventDefault () {} })
check('wheel zoom kẹp trần 4', gZoom.engine.cam.k === 4)
for (let i = 0; i < 80; i++) gZoom.canvas.dispatch('wheel', { deltaY: 100, clientX: p.x, clientY: p.y, preventDefault () {} })
check('wheel zoom kẹp sàn 0.2', gZoom.engine.cam.k === 0.2)

// ── 10. touch: kéo node / tap / pinch / pan / bỏ chọn ──
const gTouch = setupGraph(graphData)
const nt = gTouch.engine.nodes[4]; const st = gTouch.engine.toScreen(nt)
gTouch.canvas.dispatch('touchstart', { touches: [{ clientX: st.x, clientY: st.y }], preventDefault () {} })
gTouch.canvas.dispatch('touchmove', { touches: [{ clientX: st.x + 50, clientY: st.y + 30 }], preventDefault () {} })
const wt = gTouch.engine.toWorld({ x: st.x + 50, y: st.y + 30 }, nt)
check('touch 1 ngón kéo node → bám con trỏ', Math.abs(nt.x - wt.x) < 1e-6 && Math.abs(nt.y - wt.y) < 1e-6)
gTouch.canvas.dispatch('touchend', { touches: [] })
// tap node → picked + card, không rời trang
const gTap = setupGraph(graphData)
const np = gTap.engine.nodes[6]; const sp = gTap.engine.toScreen(np)
gTap.canvas.dispatch('touchstart', { touches: [{ clientX: sp.x, clientY: sp.y }], preventDefault () {} })
gTap.canvas.dispatch('touchend', { touches: [] })
check('touch tap node → picked + card, KHÔNG onOpen', gTap.engine.picked === np.id && opened.length === 0 && gTap.engine.card.style.display === 'block')
// pinch ×2
const gPinch = setupGraph(graphData)
const kp0 = gPinch.engine.cam.k
gPinch.canvas.dispatch('touchstart', { touches: [{ clientX: 400, clientY: 300 }, { clientX: 500, clientY: 300 }], preventDefault () {} })
gPinch.canvas.dispatch('touchmove', { touches: [{ clientX: 350, clientY: 300 }, { clientX: 550, clientY: 300 }], preventDefault () {} })
check('touch pinch 2 ngón → zoom ×2', Math.abs(gPinch.engine.cam.k - kp0 * 2) < 1e-6, `${gPinch.engine.cam.k} vs ${kp0 * 2}`)
gPinch.canvas.dispatch('touchend', { touches: [] })
// pan nền 1 ngón
const gTPan = setupGraph(graphData)
const yaw0 = gTPan.engine.orbit.yaw
gTPan.canvas.dispatch('touchstart', { touches: [{ clientX: 10, clientY: 20 }], preventDefault () {} })
gTPan.canvas.dispatch('touchmove', { touches: [{ clientX: 50, clientY: 60 }], preventDefault () {} })
check('touch 1 ngón nền → orbit yaw đổi (3D)', gTPan.engine.orbit.yaw !== yaw0)
gTPan.canvas.dispatch('touchend', { touches: [] })
// pan xong tap nối tiếp không mở nhầm
opened.length = 0
const np2 = gTPan.engine.nodes[2]; const sp2 = gTPan.engine.toScreen(np2)
gTPan.canvas.dispatch('touchstart', { touches: [{ clientX: sp2.x, clientY: sp2.y }], preventDefault () {} })
gTPan.canvas.dispatch('touchend', { touches: [] })
check('touch pan xong: tap nối tiếp KHÔNG chọn/mở nhầm', gTPan.engine.picked === null && opened.length === 0)
// chạm nền bỏ chọn
const gClear = setupGraph(graphData)
const ncl = gClear.engine.nodes[6]; const scl = gClear.engine.toScreen(ncl)
gClear.canvas.dispatch('touchstart', { touches: [{ clientX: scl.x, clientY: scl.y }], preventDefault () {} })
gClear.canvas.dispatch('touchend', { touches: [] })
gClear.canvas.dispatch('touchstart', { touches: [{ clientX: 5, clientY: 5 }], preventDefault () {} })
gClear.canvas.dispatch('touchend', { touches: [] })
check('chạm nền → bỏ node đang chọn', gClear.engine.picked === null && gClear.engine.card.style.display === 'none')

// ── 11. render canvas gọi đúng ──
const gDraw = setupGraph(graphData)
mocks.flushRaf()
const dc = gDraw.canvas.ctx.calls
check('render: vẽ node bằng arc + fill', dc.filter((c) => c[0] === 'arc').length >= 25 && dc.some((c) => c[0] === 'fill'))
check('render: vẽ cạnh bằng moveTo + lineTo + stroke', dc.some((c) => c[0] === 'moveTo') && dc.some((c) => c[0] === 'lineTo') && dc.some((c) => c[0] === 'stroke'))
check('render: cạnh contradicts nét đứt [4,3]', dc.some((c) => c[0] === 'setLineDash' && Array.isArray(c[1]) && c[1][0] === 4 && c[1][1] === 3))
check('render: node inactive vẽ mờ (globalAlpha 0.35)', dc.some((c) => c[0] === 'globalAlpha' && Math.abs(c[1] - 0.35) < 1e-9))
check('render: nền phủ kín khung (fillRect)', dc.some((c) => c[0] === 'fillRect'))
// nhãn: 30 node zoom xa → không nhãn đại trà
const gLab = setupGraph(graphData)
mocks.flushRaf()
check('nhãn: >25 node + zoom xa → không fillText khi không hover', gLab.canvas.ctx.calls.filter((c) => c[0] === 'fillText').length === 0)
const nl = gLab.engine.nodes[3]; const sl = gLab.engine.toScreen(nl)
gLab.canvas.dispatch('mousemove', { clientX: sl.x, clientY: sl.y })
gLab.engine.draw()
const labelTexts = gLab.canvas.ctx.calls.filter((c) => c[0] === 'fillText').map((c) => c[1])
check('nhãn: hover → hiện đúng 1 nhãn', labelTexts.length === 1, JSON.stringify(labelTexts))
check('nhãn: cắt 26 ký tự + …', labelTexts[0] === nl.label.slice(0, 26) + '…', labelTexts[0])
gLab.engine.cam.k = 1.5
gLab.canvas.ctx.calls.length = 0
gLab.engine.draw()
check('nhãn: zoom gần (k≥0.9) → hiện nhãn đại trà', gLab.canvas.ctx.calls.filter((c) => c[0] === 'fillText').length > 1)

// ── 12. tìm kiếm + recenter ──
const gSearch = setupGraph(graphData, { query: '' })
gSearch.engine.setQuery('số 5')
check('setQuery: matched đúng node khớp', gSearch.engine.matched instanceof Set && [...gSearch.engine.matched].some((id) => id === gnodes[5].id))
gSearch.canvas.ctx.calls.length = 0
gSearch.engine.draw()
check('tìm kiếm: node không khớp vẽ mờ (globalAlpha 0.12)', gSearch.canvas.ctx.calls.some((c) => c[0] === 'globalAlpha' && Math.abs(c[1] - 0.12) < 1e-9))
gSearch.engine.setQuery('')
check('setQuery rỗng → bỏ matched', gSearch.engine.matched === null)
const gRec = setupGraph(graphData)
gRec.engine.cam.x = 9999; gRec.engine.cam.y = 9999; gRec.engine.cam.k = 3
gRec.engine.recenter()
check('recenter: đưa camera về giữa (khớp fit)', Math.abs(gRec.engine.cam.x) < 500 && Math.abs(gRec.engine.cam.y) < 500 && gRec.engine.cam.k <= 1)

// ── 13. theme resolve + MutationObserver ──
check('màu theme resolve fallback (không còn var())', !g0.engine.colors.bg.startsWith('var(') && !g0.engine.colors.kind.related.startsWith('var(') && g0.engine.colors.scope.length === 8)
const gTheme = setupGraph(graphData)
const themeMo = mocks.moInstances[mocks.moInstances.length - 1]
mocks.vars['--dsw-alias-bg-layer-1'] = '#ffffff'
mocks.vars['--dsw-alias-brand-primary'] = '#123456'
themeMo.trigger()
check('theme: getComputedStyle có giá trị → dùng màu thật', gTheme.engine.colors.bg === '#ffffff' && gTheme.engine.scopeColor.get('life/nha') === '#123456')
mocks.vars['--dsw-alias-bg-layer-1'] = '#000000'
themeMo.trigger()
check('theme đổi (MutationObserver) → resolve lại màu', gTheme.engine.colors.bg === '#000000')
delete mocks.vars['--dsw-alias-bg-layer-1']
delete mocks.vars['--dsw-alias-brand-primary']

// ── 14. destroy sạch ──
const gDes = setupGraph(graphData)
const desEngine = gDes.engine
const desRo = mocks.roInstances.find((r) => r.el === gDes.wrap)
mocks.flushRaf()
gDes.cleanups[1]()   // cleanup của effect dựng engine
check('destroy: gỡ sạch listener canvas', Object.values(gDes.canvas._listeners).every((a) => a.length === 0))
check('destroy: gỡ listener window (drag)', !desEngine._winAttached)
check('destroy: card removed khỏi wrap', !gDes.wrap.children.includes(desEngine.card))
check('destroy: cancel RAF + disconnect ResizeObserver', mocks.rafQueue.length === 0 && desRo.disconnected === true)
check('destroy: xoá canvas.__graph', gDes.canvas.__graph === undefined)
check('destroy: engine.destroyed = true (frame sau không vẽ)', desEngine.destroyed === true)

// ── 15. thang thật ~394 node: hội tụ + hiệu năng + hover 0 setState ──
function bigData (n) {
  const scopes = ['self', 'project/acme', 'life/nha', 'person/le', 'knowledge/ie', 'project/dsh', 'life/suc-khoe', 'person/ba']
  const nodes = Array.from({ length: n }, (_, i) => ({
    id: `mem_2026${String(i).padStart(4, '0')}_0001`, type: 'fact', scope: scopes[i % scopes.length],
    confidence: 0.5, status: 'active', active: true, pinned: i % 50 === 0,
    label: `Ký ức thử nghiệm số ${i} — nhãn dài để kiểm tra cắt chữ và hiệu năng`, degree: 0
  }))
  const edges = []
  for (let i = 1; i < n; i++) { const jj = Math.floor((i - 1) / 2); edges.push({ src: nodes[jj].id, dst: nodes[i].id, kind: i % 7 === 0 ? 'contradicts' : 'related', note: null }); nodes[i].degree++; nodes[jj].degree++ }
  for (let i = 0; i < n; i += 5) { const jj = (i * 37 + 11) % n; if (jj !== i) { edges.push({ src: nodes[i].id, dst: nodes[jj].id, kind: 'supports', note: null }); nodes[i].degree++; nodes[jj].degree++ } }
  return { nodes, edges, groups: scopes, stats: { nodes: n, edges: edges.length, hidden_edges: 0, isolated: 0, by_kind: {} } }
}
const big = bigData(394)
const gBig = setupGraph(big)
check('394 node: engine nhận đủ (thang thật)', gBig.engine.nodes.length === 394 && gBig.engine.edges.length === big.edges.length)
const t0 = performance.now()
for (let i = 0; i < 300; i++) gBig.engine.tick()
const dt = performance.now() - t0
check('394 node: hội tụ alpha về 0 sau 300 tick', gBig.engine.alpha === 0)
check('394 node: vị trí hữu hạn, không NaN', gBig.engine.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)))
check('394 node: tick nhanh (<50ms/tick trung bình — grid tối ưu)', dt / 300 < 50, `${(dt / 300).toFixed(2)}ms/tick`)
const bigSets = gBig.sets.length
const nb = gBig.engine.nodes[100]; const sb = gBig.engine.toScreen(nb)
for (let i = 0; i < 80; i++) gBig.canvas.dispatch('mousemove', { clientX: sb.x + (i % 7), clientY: sb.y + (i % 5) })
check('394 node: hover vẫn 0 setState React (vá lag thang thật)', gBig.sets.length === bigSets)
gBig.canvas.ctx.calls.length = 0
gBig.engine.draw()
check('394 node: render canvas vẽ đủ node trong khung', gBig.canvas.ctx.calls.filter((c) => c[0] === 'arc').length > 100)

// ── 16. fetch effect gọi đúng route ──
calls.length = 0
const gFetch = setupGraph(graphData)
await sleep(20)
check('effect gọi GET /api/memory/graph (giữ contract)', calls.some((u) => u.startsWith('/api/memory/graph')))

// ── 17. 3D (15/11): projection round-trip + z hữu hạn + trục + idle spin ──
const g3 = setupGraph(graphData)
settle(g3.engine)
const n3d = g3.engine.nodes[4]
const pr3 = g3.engine.project(n3d)
const w3 = g3.engine.toWorld({ x: pr3.sx, y: pr3.sy }, n3d)
check('3D: projection round-trip sai số < 1e-6', Math.abs(w3.x - n3d.x) < 1e-6 && Math.abs(w3.y - n3d.y) < 1e-6 && Math.abs(w3.z - n3d.z) < 1e-6, JSON.stringify(w3))
check('3D: mọi node có z hữu hạn', g3.engine.nodes.every((n) => Number.isFinite(n.z)))
const axCalls0 = g3.canvas.ctx.calls.length
const axState = g3.engine.toggleAxes()
g3.engine.draw()
check('3D: toggleAxes tắt trục + vẽ lại', axState === false && g3.engine.axesOn === false && g3.canvas.ctx.calls.length > axCalls0)
g3.engine.rotateOn = true; g3.engine.lastInteract = 0; g3.engine.alpha = 0
mocks.rafQueue.length = 0
g3.engine.raf = null
g3.engine.requestDraw(); mocks.stepRaf()
check('3D: idle spin (rotateOn) lên lịch frame kế', mocks.rafQueue.length === 1)
const yawBefore = g3.engine.orbit.yaw
mocks.stepRaf()
check('3D: idle spin đổi yaw thật', g3.engine.orbit.yaw !== yawBefore)
g3.engine.rotateOn = false

console.log(`\nKẾT QUẢ ui-graph-canvas: ${passed} OK / ${failed} FAIL`)
if (failed > 0) process.exitCode = 1