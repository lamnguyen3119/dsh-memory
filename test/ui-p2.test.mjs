/**
 * Test GĐ D — UI P2, đường API mới: POST /capture (chung impl memory_capture,
 * KHÔNG truyền internal → source user_statement, whitelist chặn proposed),
 * POST /supersede (impl.proposeSupersede), GET /report (consolidation.log dòng cuối
 * + digest preview + stats), và /link hiện có. Máy chỉ-đọc: reg() chặn mọi route ghi
 * mới (403), GET /report vẫn đọc được. Chạy trong DSH_HOME tạm — KHÔNG đụng dữ liệu thật.
 *
 *   node test/ui-p2.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-uip2-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'

const { configureMemory, ensureRepo, listRecords, readRecord, writeRecordAndCommit, readDigest, OPS } = await import('../lib/store.js')
const { createIndexer } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')
const { registerMemoryRoutes } = await import('../lib/web.js')

configureMemory({ repoPath: REPO, readOnly: false })
await ensureRepo()
const offline = { embed: async () => { throw new Error('offline') }, rerank: async () => { throw new Error('offline') } }
const indexer = createIndexer(offline)
const tools = createMemoryTools(null, indexer, offline)

/** seed 3 record active (ghi thẳng store, git thật — theo mẫu ui-p1) */
const seed = [
  { id: 'mem_20260101_0001', type: 'fact', scope: 'self', statement: 'Record A để nối cạnh', confidence: 0.5, observed_at: '2026-01-01T08:00:00.000Z', status: 'active' },
  { id: 'mem_20260102_0001', type: 'preference', scope: 'self', statement: 'Record B để nối cạnh', confidence: 0.9, observed_at: '2026-01-02T08:00:00.000Z', status: 'active' },
  { id: 'mem_20260103_0001', type: 'fact', scope: 'project/acme', statement: 'Record C sẽ bị đề xuất thay thế', confidence: 0.6, observed_at: '2026-01-03T08:00:00.000Z', status: 'active' }
]
for (const r of seed) {
  await writeRecordAndCommit({ ...r, tags: [], source: { kind: 'user_statement', ref: 'session/test', at: r.observed_at }, body: '' }, `test: seed ${r.id}`)
}
await indexer.rebuild(await listRecords())
check('seed: index đủ 3 record', indexer.listMeta({ include_inactive: true }).length === 3)

function collectRoutes () {
  const map = new Map()
  const ctx = { connection: { fetch: { register: (r) => { map.set(`${r.path}|${(r.methods ?? []).join(',')}`, r); return () => {} } } } }
  return { map, ctx }
}
const w = collectRoutes()
registerMemoryRoutes(w.ctx, tools, indexer, { readDigest })
const postRoute = async (name, body) => {
  const res = await w.map.get(`/api/memory/${name}|POST`).fetch(new Request(`http://local/api/memory/${name}`, { method: 'POST', body: JSON.stringify(body) }))
  return { status: res.status, body: await res.json() }
}
const getRoute = async (name) => {
  const res = await w.map.get(`/api/memory/${name}|GET`).fetch(new Request(`http://local/api/memory/${name}`))
  return { status: res.status, body: await res.json() }
}

/** ── 1. route mới đăng ký đủ, đúng method ── */
check('route POST /api/memory/capture đã đăng ký', w.map.has('/api/memory/capture|POST'))
check('route POST /api/memory/supersede đã đăng ký', w.map.has('/api/memory/supersede|POST'))
check('route GET /api/memory/report đã đăng ký', w.map.has('/api/memory/report|GET'))

/** ── 2. capture: one-impl-two-callers, source user_statement, không internal ── */
const cap = await postRoute('capture', { statements: [{ statement: 'Ký ức tạo từ UI P2', type: 'preference', scope: 'life/thu-nghiem', confidence: 0.7, tags: ['ui', 'p2'] }] })
check('capture: 200 + created 1', cap.status === 200 && cap.body.created?.length === 1, JSON.stringify(cap.body))
const capId = cap.body.created?.[0]?.id
const capFile = capId ? await readRecord(capId) : null
check('capture: record ghi xuống FILE (git) đủ type/scope/confidence/tags', capFile?.type === 'preference' && capFile?.scope === 'life/thu-nghiem' && capFile?.confidence === 0.7 && JSON.stringify(capFile?.tags) === JSON.stringify(['ui', 'p2']), JSON.stringify(capFile))
check('capture: source.kind = user_statement (route KHÔNG truyền internal)', capFile?.source?.kind === 'user_statement', JSON.stringify(capFile?.source))
check('capture: status active (form UI là lời người dùng, không qua hàng chờ)', capFile?.status === 'active', capFile?.status)
check('capture: đồng bộ index dẫn xuất', capId !== undefined && indexer.getMeta(capId)?.statement === 'Ký ức tạo từ UI P2')
check('capture: digest dựng lại có record mới', String(readDigest()).includes('Ký ức tạo từ UI P2'))

const capInject = await postRoute('capture', { statements: [{ statement: 'Thử tiêm proposed và internal từ body', proposed: true, internal: { sourceKind: 'auto-capture' } }], internal: { sourceKind: 'auto-capture' } })
const injFile = capInject.body.created?.[0]?.id ? await readRecord(capInject.body.created[0].id) : null
check('capture: whitelist chặn proposed — vẫn active', capInject.status === 200 && injFile?.status === 'active', JSON.stringify({ s: capInject.status, st: injFile?.status }))
check('capture: whitelist chặn internal — source vẫn user_statement', injFile?.source?.kind === 'user_statement', JSON.stringify(injFile?.source))

const capSingle = await postRoute('capture', { statement: 'Dạng tắt một statement cũng nhận' })
check('capture: nhận dạng tắt {statement}', capSingle.status === 200 && capSingle.body.created?.length === 1, JSON.stringify(capSingle.body))
const capEmpty = await postRoute('capture', {})
check('capture: thiếu statement → 400', capEmpty.status === 400, String(capEmpty.status))
const capShort = await postRoute('capture', { statements: [{ statement: 'ngắn' }] })
check('capture: statement quá ngắn → failed (cổng quality của impl, không phải route riêng)', capShort.status === 200 && capShort.body.created?.length === 0 && capShort.body.failed?.length === 1, JSON.stringify(capShort.body))
const capPin = await postRoute('capture', { statements: [{ statement: 'Ký ức ghim ngay từ UI', pinned: true }] })
const pinFile = capPin.body.created?.[0]?.id ? await readRecord(capPin.body.created[0].id) : null
check('capture: pinned=true → ghim + confidence ≥0.9 (luật impl giữ nguyên)', pinFile?.pinned === true && pinFile?.confidence >= 0.9, JSON.stringify({ p: pinFile?.pinned, c: pinFile?.confidence }))

/** ── 3. supersede: đề xuất thay thế qua impl.proposeSupersede ── */
const C = 'mem_20260103_0001'
const sup = await postRoute('supersede', { old_id: C, statement: 'Record C bản mới đã sửa đúng', reason: 'bản cũ lỗi thời' })
check('supersede: 200 + proposed pending_review', sup.status === 200 && sup.body.proposed?.status === 'pending_review', JSON.stringify(sup.body))
const supId = sup.body.proposed?.id
const supFile = supId ? await readRecord(supId) : null
check('supersede: supersedes trỏ đúng record cũ', JSON.stringify(supFile?.supersedes) === JSON.stringify([C]), JSON.stringify(supFile?.supersedes))
check('supersede: record cũ VẪN active tới khi duyệt', (await readRecord(C)).status === 'active')
check('supersede: source user_statement + body ghi lý do', supFile?.source?.kind === 'user_statement' && String(supFile?.body).includes('bản cũ lỗi thời'), JSON.stringify(supFile?.source))
const supNoOld = await postRoute('supersede', { statement: 'x', reason: 'y' })
check('supersede: thiếu old_id → 400', supNoOld.status === 400, String(supNoOld.status))
const supNoReason = await postRoute('supersede', { old_id: C, statement: 'Bản mới thiếu lý do' })
check('supersede: thiếu reason → 400 gọn (impl bắt buộc reason)', supNoReason.status === 400, String(supNoReason.status))

/** ── 4. link: tạo cạnh từ UI (route hiện có, kiểm không phá) ── */
const A = 'mem_20260101_0001'; const B = 'mem_20260102_0001'
const lk = await postRoute('link', { a: A, b: B, kind: 'supports', note: 'nối từ UI P2' })
check('link: tạo cạnh supports 200', lk.status === 200 && lk.body.created?.kind === 'supports', JSON.stringify(lk.body))
const lkDup = await postRoute('link', { a: A, b: B, kind: 'related' })
check('link: cạnh trùng → 400 (chống trùng của impl giữ nguyên)', lkDup.status === 400, String(lkDup.status))
const lkRm = await postRoute('link', { a: A, b: B, remove: true })
check('link: xoá cạnh 200', lkRm.status === 200 && lkRm.body.removed === true, JSON.stringify(lkRm.body))

/** ── 5. report: GET đường đọc — log chưa có → report null, vẫn 200 ── */
const rep0 = await getRoute('report')
check('report: chưa có log → 200, report null, history rỗng', rep0.status === 200 && rep0.body.report === null && Array.isArray(rep0.body.history) && rep0.body.history.length === 0, JSON.stringify(rep0.body).slice(0, 200))
check('report: digest preview đúng nguồn readDigest', typeof rep0.body.digest === 'string' && rep0.body.digest.includes('Ký ức tạo từ UI P2'))
check('report: stats đi kèm (total là số)', typeof rep0.body.stats?.total === 'number', JSON.stringify(rep0.body.stats))
check('report: cờ readOnly=false trên máy ghi', rep0.body.readOnly === false)

// ghi log giả 2 dòng: dòng cũ thiếu cột GĐ C + dòng mới đủ cột (khuôn thật 11/11)
fs.mkdirSync(OPS, { recursive: true })
const oldLine = '2026-10-15T20:30:04.195Z nightly records=121 by_status={"active":108,"pending_review":10,"superseded":3} decayed=0 views_changed=2 overlap=3 dream=5 outbox=0 laptop_idle_days=1'
const newLine = '2026-11-11T15:22:26.484Z nightly records=394 by_status={"active":386,"superseded":8} decayed=0 views_changed=6 overlap=0 swept_gop=0 swept_xoa=0 dream=5 outbox=0 autocap=0 pending_duyet=10 pending_gop=1 pending_nhap=0 pending_giu=0 laptop_idle_days=11'
fs.writeFileSync(path.join(OPS, 'consolidation.log'), oldLine + '\n' + newLine + '\n')
const rep1 = await getRoute('report')
const r1 = rep1.body.report
check('report: đọc DÒNG CUỐI làm report gần nhất', rep1.status === 200 && r1?.when === '2026-11-11T15:22:26.484Z' && r1?.mode === 'nightly', JSON.stringify(r1))
check('report: records/decayed/dream parse thành số', r1?.records === 394 && r1?.decayed === 0 && r1?.dream === 5, JSON.stringify(r1))
check('report: by_status parse thành object', r1?.by_status?.active === 386 && r1?.by_status?.superseded === 8, JSON.stringify(r1?.by_status))
check('report: cột GĐ C (autocap, pending_*) parse đủ', r1?.autocap === 0 && r1?.pending_duyet === 10 && r1?.pending_gop === 1 && r1?.pending_nhap === 0 && r1?.pending_giu === 0, JSON.stringify(r1))
check('report: laptop_idle_days parse (11 ngày → UI cảnh báo)', r1?.laptop_idle_days === 11, String(r1?.laptop_idle_days))
check('report: history giữ cả 2 dòng', rep1.body.history?.length === 2 && rep1.body.history[0] === oldLine, JSON.stringify(rep1.body.history))
// chỉ dòng cũ → cột mới vắng mặt, không bịa số
fs.writeFileSync(path.join(OPS, 'consolidation.log'), oldLine + '\n')
const rep2 = await getRoute('report')
check('report: dòng cũ thiếu cột GĐ C → cột vắng mặt (không bịa)', rep2.body.report?.records === 121 && rep2.body.report?.pending_duyet === undefined && rep2.body.report?.autocap === undefined, JSON.stringify(rep2.body.report))
// giá trị chữ (loi) giữ nguyên chuỗi
fs.writeFileSync(path.join(OPS, 'consolidation.log'), newLine.replace('autocap=0', 'autocap=loi').replace('laptop_idle_days=11', 'laptop_idle_days=null') + '\n')
const rep3 = await getRoute('report')
check('report: autocap=loi giữ chuỗi, laptop null → null', rep3.body.report?.autocap === 'loi' && rep3.body.report?.laptop_idle_days === null, JSON.stringify(rep3.body.report))

/** ── 6. CHẾ ĐỘ CHỈ-ĐỌC: route ghi mới chặn 403, report vẫn đọc ── */
const nBeforeRO = (await listRecords()).length
configureMemory({ repoPath: REPO, readOnly: true })
const wRO = collectRoutes()
registerMemoryRoutes(wRO.ctx, tools, indexer, { readDigest })
const roPost = async (name, body) => {
  const res = await wRO.map.get(`/api/memory/${name}|POST`).fetch(new Request(`http://local/api/memory/${name}`, { method: 'POST', body: JSON.stringify(body) }))
  return { status: res.status, body: await res.json() }
}
const roCap = await roPost('capture', { statements: [{ statement: 'Thử ghi trên máy chỉ đọc' }] })
check('readOnly: POST capture chặn 403 (reg() nguyên vẹn)', roCap.status === 403 && roCap.body.error === 'read-only', JSON.stringify(roCap))
const roSup = await roPost('supersede', { old_id: C, statement: 'x', reason: 'y' })
check('readOnly: POST supersede chặn 403', roSup.status === 403, String(roSup.status))
const roLink = await roPost('link', { a: A, b: B, kind: 'related' })
check('readOnly: POST link chặn 403', roLink.status === 403, String(roLink.status))
const roRep = await (await wRO.map.get('/api/memory/report|GET').fetch(new Request('http://local/api/memory/report'))).json()
check('readOnly: GET report vẫn 200 + cờ readOnly=true', roRep.readOnly === true && roRep.report !== undefined, JSON.stringify(roRep.readOnly))
check('readOnly: không record nào bị ghi thêm', (await listRecords()).length === nBeforeRO, `${nBeforeRO} → ${(await listRecords()).length}`)
configureMemory({ repoPath: REPO, readOnly: false })

console.log(`\nKẾT QUẢ ui-p2: ${passed} OK / ${failed} FAIL`)
console.log(`(thư mục test: ${HOME})`)
if (failed > 0) process.exitCode = 1