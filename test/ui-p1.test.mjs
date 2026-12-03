/**
 * Test GĐ B — UI P1 (đường API mới: correct đủ trường, unpin, records sort/offset/limit/total,
 * stats readOnly + byType/byScope). Chạy trong DSH_HOME tạm + repo tạm — KHÔNG đụng dữ
 * liệu thật, embed/rerank offline (theo đúng mẫu reason.test.mjs).
 *
 *   node test/ui-p1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-uip1-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'

const { configureMemory, ensureRepo, listRecords, readRecord, writeRecordAndCommit } = await import('../lib/store.js')
const { createIndexer } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')
const { registerMemoryRoutes } = await import('../lib/web.js')

configureMemory({ repoPath: REPO, readOnly: false })
await ensureRepo()
const offline = { embed: async () => { throw new Error('offline') }, rerank: async () => { throw new Error('offline') } }
const indexer = createIndexer(offline)
const tools = createMemoryTools(null, indexer, offline)

/** ── seed: 7 record ngày/type/scope/confidence/status khác nhau (ghi thẳng store, git thật) ── */
const seed = [
  { id: 'mem_20260101_0001', type: 'fact', scope: 'self', statement: 'Record A ngày một', confidence: 0.5, observed_at: '2026-01-01T08:00:00.000Z', status: 'active' },
  { id: 'mem_20260102_0001', type: 'preference', scope: 'life/so-thich', statement: 'Record B ngày hai có ghim', confidence: 0.9, observed_at: '2026-01-02T08:00:00.000Z', status: 'active', pinned: true },
  { id: 'mem_20260103_0001', type: 'insight', scope: 'project/acme', statement: 'Record C ngày ba', confidence: 0.7, observed_at: '2026-01-03T08:00:00.000Z', status: 'active' },
  { id: 'mem_20260104_0001', type: 'fact', scope: 'self', statement: 'Record D ngày tư', confidence: 0.6, observed_at: '2026-01-04T08:00:00.000Z', status: 'active' },
  { id: 'mem_20260105_0001', type: 'procedure', scope: 'knowledge/dsh', statement: 'Record E ngày năm', confidence: 0.8, observed_at: '2026-01-05T08:00:00.000Z', status: 'active' },
  { id: 'mem_20260106_0001', type: 'fact', scope: 'self', statement: 'Record P chờ duyệt', confidence: 0.5, observed_at: '2026-01-06T08:00:00.000Z', status: 'pending_review' },
  { id: 'mem_20260107_0001', type: 'fact', scope: 'self', statement: 'Record S đã thay thế', confidence: 0.5, observed_at: '2026-01-07T08:00:00.000Z', status: 'superseded' }
]
for (const r of seed) {
  await writeRecordAndCommit({ ...r, tags: [], source: { kind: 'user_statement', ref: 'session/test', at: r.observed_at }, body: '' }, `test: seed ${r.id}`)
}
await indexer.rebuild(await listRecords())
check('seed: index đủ 7 record', indexer.listMeta({ include_inactive: true }).length === 7)

function collectRoutes () {
  const map = new Map()
  const ctx = { connection: { fetch: { register: (r) => { map.set(`${r.path}|${(r.methods ?? []).join(',')}`, r); return () => {} } } } }
  return { map, ctx }
}
const w = collectRoutes()
registerMemoryRoutes(w.ctx, tools, indexer, { readDigest: () => '' })
const getRecords = async (qs) => {
  const res = await w.map.get('/api/memory/records|GET').fetch(new Request(`http://local/api/memory/records?${qs}`))
  return { status: res.status, body: await res.json() }
}
const postRoute = async (name, body) => {
  const res = await w.map.get(`/api/memory/${name}|POST`).fetch(new Request(`http://local/api/memory/${name}`, { method: 'POST', body: JSON.stringify(body) }))
  return { status: res.status, body: await res.json() }
}

/** ── 1. records: total + sort + offset/limit (bỏ cap cứng 500) ── */
const def = await getRecords('status=active')
check('records mặc định: total = 5 active (không đếm pending/superseded)', def.body.total === 5, JSON.stringify(def.body.total))
check('records mặc định: trả đủ 5 + offset/limit', def.body.records.length === 5 && def.body.offset === 0 && def.body.limit === 50, JSON.stringify({ n: def.body.records.length, o: def.body.offset, l: def.body.limit }))
check('sort mặc định giữ hành vi cũ: ghim trước (B đứng đầu)', def.body.records[0].id === 'mem_20260102_0001', def.body.records[0].id)

const newest = await getRecords('status=active&sort=newest&limit=2&offset=0')
check('sort=newest: trang 1 = E, D (mới trước)', newest.body.records.map((r) => r.id).join(',') === 'mem_20260105_0001,mem_20260104_0001', JSON.stringify(newest.body.records.map((r) => r.id)))
check('sort=newest: total vẫn là toàn tập lọc (5)', newest.body.total === 5, String(newest.body.total))
const page2 = await getRecords('status=active&sort=newest&limit=2&offset=2')
check('phân trang: offset=2 trả C, B', page2.body.records.map((r) => r.id).join(',') === 'mem_20260103_0001,mem_20260102_0001', JSON.stringify(page2.body.records.map((r) => r.id)))
const page3 = await getRecords('status=active&sort=newest&limit=2&offset=4')
check('phân trang: trang cuối chỉ còn 1 (A)', page3.body.records.length === 1 && page3.body.records[0].id === 'mem_20260101_0001', JSON.stringify(page3.body.records.map((r) => r.id)))
const oldest = await getRecords('status=active&sort=oldest')
check('sort=oldest: A đứng đầu, E cuối', oldest.body.records[0].id === 'mem_20260101_0001' && oldest.body.records[4].id === 'mem_20260105_0001', JSON.stringify(oldest.body.records.map((r) => r.id)))
const byConf = await getRecords('status=active&sort=confidence')
check('sort=confidence: B(0.9) E(0.8) C(0.7) D(0.6) A(0.5)', byConf.body.records.map((r) => r.id).join(',') === 'mem_20260102_0001,mem_20260105_0001,mem_20260103_0001,mem_20260104_0001,mem_20260101_0001', JSON.stringify(byConf.body.records.map((r) => r.id)))

const byType = await getRecords('status=active&type=preference')
check('filter type: chỉ B (preference), total=1', byType.body.total === 1 && byType.body.records[0].id === 'mem_20260102_0001', JSON.stringify(byType.body))
const byScope = await getRecords('status=active&scope=self')
check('filter scope=self: A + D, total=2', byScope.body.total === 2 && byScope.body.records.every((r) => r.scope === 'self'), JSON.stringify(byScope.body.records.map((r) => r.id)))
const byPrefix = await getRecords('status=active&prefix=project/')
check('filter prefix=project/: chỉ C', byPrefix.body.total === 1 && byPrefix.body.records[0].id === 'mem_20260103_0001', JSON.stringify(byPrefix.body))
const pending = await getRecords('status=pending_review')
check('status=pending_review: chỉ P, total=1', pending.body.total === 1 && pending.body.records[0].id === 'mem_20260106_0001', JSON.stringify(pending.body))
const all = await getRecords('status=all')
check('status=all: total=7 (cả pending + superseded)', all.body.total === 7 && all.body.records.length === 7, JSON.stringify(all.body.total))
const combo = await getRecords('status=active&type=fact&sort=newest')
check('filter type + sort kết hợp: D trước A', combo.body.records.map((r) => r.id).join(',') === 'mem_20260104_0001,mem_20260101_0001', JSON.stringify(combo.body.records.map((r) => r.id)))
const clamp = await getRecords('status=active&limit=9999&offset=-5')
check('limit trần 500/trang, offset âm về 0', clamp.body.limit === 500 && clamp.body.offset === 0, JSON.stringify({ l: clamp.body.limit, o: clamp.body.offset }))
const badLimit = await getRecords('status=active&limit=abc')
check('limit không phải số → mặc định 50', badLimit.body.limit === 50, String(badLimit.body.limit))

/** ── 2. correct: sửa đủ type/tags/confidence/scope (một impl cho tool lẫn route) ── */
const A = 'mem_20260101_0001'
const corr = await tools.correct({ id: A, type: 'insight', tags: ['alpha', 'beta'], confidence: 0.7, scope: 'project/acme', reason: 'test sửa đủ trường' })
check('correct trả updated đủ type/confidence/scope', corr.updated.type === 'insight' && corr.updated.confidence === 0.7 && corr.updated.scope === 'project/acme', JSON.stringify(corr.updated))
const aFile = await readRecord(A)
check('correct ghi type/tags xuống FILE (git)', aFile.type === 'insight' && JSON.stringify(aFile.tags) === JSON.stringify(['alpha', 'beta']), JSON.stringify({ type: aFile.type, tags: aFile.tags }))
check('correct đồng bộ index (getMeta)', indexer.getMeta(A).type === 'insight' && indexer.getMeta(A).scope === 'project/acme', JSON.stringify(indexer.getMeta(A)))
const corrRoute = await postRoute('correct', { id: A, tags: ['gamma'], reason: 'test route' })
check('route correct cũng nhận tags (chung impl)', corrRoute.status === 200 && JSON.stringify((await readRecord(A)).tags) === JSON.stringify(['gamma']), JSON.stringify(corrRoute.body))
await assert.rejects(() => tools.correct({ id: A, type: 'sai-loai', reason: 'x' }), /type phải thuộc/u)
check('correct type sai → lỗi gọn', true)
await assert.rejects(() => tools.correct({ id: A, tags: 'không-phải-mảng', reason: 'x' }), /tags phải là mảng/u)
check('correct tags sai kiểu → lỗi gọn', true)
const clampConf = await tools.correct({ id: A, confidence: 2.5, reason: 'tin quá' })
check('correct confidence >1 → kẹp về 1 (luật cũ checkConfidence)', clampConf.updated.confidence === 1, JSON.stringify(clampConf.updated.confidence))
await assert.rejects(() => tools.correct({ id: A, confidence: 'không-phải-số', reason: 'x' }), /confidence phải là số/u)
check('correct confidence sai kiểu → lỗi gọn', true)
const manyTags = await tools.correct({ id: A, tags: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'], reason: 'quá 8 tags' })
check('correct tags >8 → cắt còn 8 (đúng khuôn capture)', (await readRecord(A)).tags.length === 8, JSON.stringify(manyTags.updated))

/** ── 3. emphasize nguyên vẹn + đường BỎ GHIM (impl + route) ── */
const D = 'mem_20260104_0001'
const emp = await tools.emphasize({ id: D })
check('emphasize vẫn ghim + nâng confidence ≥0.9 (không phá)', emp.updated.pinned === true && emp.updated.confidence >= 0.9, JSON.stringify(emp.updated))
const confAfterEmp = (await readRecord(D)).confidence
const unp = await tools.correct({ id: D, pinned: false, reason: 'bỏ ghim' })
check('correct pinned=false bỏ ghim được', unp.updated.pinned === false, JSON.stringify(unp.updated))
check('bỏ ghim KHÔNG hạ confidence', (await readRecord(D)).confidence === confAfterEmp, String((await readRecord(D)).confidence))
check('bỏ ghim đồng bộ index', indexer.getMeta(D).pinned === 0, JSON.stringify(indexer.getMeta(D).pinned))

const B = 'mem_20260102_0001'
const empRoute = await postRoute('emphasize', { id: D })
check('route emphasize vẫn chạy (200, pinned)', empRoute.status === 200 && empRoute.body.updated.pinned === true, JSON.stringify(empRoute.body))
const unpRoute = await postRoute('unpin', { id: B })
check('route /unpin bỏ ghim B (200)', unpRoute.status === 200 && unpRoute.body.updated.pinned === false, JSON.stringify(unpRoute.body))
check('route /unpin dùng chung impl.correct (có before)', typeof unpRoute.body.before === 'string', JSON.stringify(Object.keys(unpRoute.body)))
check('route /unpin không hạ confidence của B', (await readRecord(B)).confidence === 0.9, String((await readRecord(B)).confidence))
const unpNoId = await postRoute('unpin', {})
check('route /unpin thiếu id → 400', unpNoId.status === 400, String(unpNoId.status))
const unpGhost = await postRoute('unpin', { id: 'mem_20990101_9999' })
check('route /unpin id không tồn tại → 400 gọn', unpGhost.status === 400, String(unpGhost.status))

/** ── 4. stats: readOnly + byType/byScope (nuôi dropdown + badge) ── */
const statsRoute = w.map.get('/api/memory/stats|GET')
const st1 = await (await statsRoute.fetch(new Request('http://local/api/memory/stats'))).json()
check('stats máy ghi: readOnly=false', st1.readOnly === false, JSON.stringify(st1.readOnly))
check('stats có byType (A,C insight sau sửa)', st1.byType.insight === 2 && st1.byType.preference === 1, JSON.stringify(st1.byType))
check('stats có byScope (project/acme = A,C)', st1.byScope['project/acme'] === 2 && st1.byScope.self === 3, JSON.stringify(st1.byScope))
check('stats byStatus.pending_review = 1 (badge)', st1.byStatus.pending_review === 1, JSON.stringify(st1.byStatus))

/** ── 5. CHẾ ĐỘ CHỈ-ĐỌC: stats báo cờ, route ghi mới bị chặn, đọc vẫn thông ── */
configureMemory({ repoPath: REPO, readOnly: true })
const wRO = collectRoutes()
registerMemoryRoutes(wRO.ctx, tools, indexer, { readDigest: () => '' })
const stRO = await (await wRO.map.get('/api/memory/stats|GET').fetch(new Request('http://local/api/memory/stats'))).json()
check('readOnly: stats trả readOnly=true', stRO.readOnly === true, JSON.stringify(stRO.readOnly))
const roUnpin = await wRO.map.get('/api/memory/unpin|POST').fetch(new Request('http://local/api/memory/unpin', { method: 'POST', body: JSON.stringify({ id: B }) }))
check('readOnly: route /unpin bị chặn 403 (reg() nguyên vẹn)', roUnpin.status === 403, String(roUnpin.status))
const roCorrect = await wRO.map.get('/api/memory/correct|POST').fetch(new Request('http://local/api/memory/correct', { method: 'POST', body: JSON.stringify({ id: A, reason: 'thử' }) }))
check('readOnly: route correct vẫn chặn 403', roCorrect.status === 403, String(roCorrect.status))
const roRecords = await wRO.map.get('/api/memory/records|GET').fetch(new Request('http://local/api/memory/records?status=active&sort=newest&limit=2'))
const roRecordsBody = await roRecords.json()
check('readOnly: GET records vẫn 200 + sort/total chạy', roRecords.status === 200 && roRecordsBody.total === 5 && roRecordsBody.records.length === 2, JSON.stringify({ s: roRecords.status, t: roRecordsBody.total }))
const roRebuild = await wRO.map.get('/api/memory/rebuild|POST').fetch(new Request('http://local/api/memory/rebuild', { method: 'POST', body: '{}' }))
check('readOnly: rebuild vẫn được phép (index dẫn xuất)', roRebuild.status === 200, String(roRebuild.status))
configureMemory({ repoPath: REPO, readOnly: false })

console.log(`\nKẾT QUẢ ui-p1: ${passed} OK / ${failed} FAIL`)
console.log(`(thư mục test: ${HOME})`)
if (failed > 0) process.exitCode = 1