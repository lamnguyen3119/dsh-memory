/**
 * Test hai tính năng port từ ReMe (13/11):
 *   A. THẺ — bảng memory_tags, lọc any/all, facet đếm, backfill cho index dựng trước 13/11.
 *   B. BRIEF — memory_brief (ghim + liên quan + cảnh báo mâu thuẫn + mới), đường ĐỌC.
 *
 * Chạy trong DSH_HOME tạm + repo tạm — KHÔNG đụng dữ liệu thật, embed/rerank offline
 * (để đo đúng phần FTS + thẻ, không phụ thuộc AI BOX).
 *
 *   node test/tags-brief.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-tags-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'

const { configureMemory, ensureRepo, listRecords, writeRecordAndCommit } = await import('../lib/store.js')
const { createIndexer, ensureIndexFresh } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')

configureMemory({ repoPath: REPO, readOnly: false })
await ensureRepo()
const offline = { embed: async () => { throw new Error('offline') }, rerank: async () => { throw new Error('offline') } }
const indexer = createIndexer(offline)
const impl = createMemoryTools({}, indexer, offline, {})

const isoDaysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString()

const rec = (id, statement, extra = {}) => ({
  id,
  type: extra.type ?? 'fact',
  scope: extra.scope ?? 'self',
  statement,
  status: 'active',
  confidence: 0.8,
  observed_at: extra.observed_at ?? isoDaysAgo(3),
  tags: extra.tags ?? [],
  ...(extra.pinned === true ? { pinned: true } : {}),
  ...(extra.body !== undefined ? { body: extra.body } : {}),
  ...(extra.links !== undefined ? { links: extra.links } : {})
})

const R1 = rec('mem_20261110_0001', 'Máy may-a chạy trình diệt virus nên cài DSH phải lách', { tags: ['laptop', 'may-a', 'windows'] })
const R2 = rec('mem_20261110_0002', 'Laptop lap0300 cài DSH bằng installer /S là xong', { tags: ['laptop', 'lap0300', 'windows'] })
const R3 = rec('mem_20261110_0003', 'Anh Minh thích ăn sáng bằng phở bò', { tags: ['so-thich', 'an-uong'], observed_at: isoDaysAgo(1) })
const R4 = rec('mem_20261110_0004', 'Bộ nhớ có luật dọn dẹp riêng của chủ máy', { tags: ['dsh-memory'], pinned: true, links: [{ to: 'mem_20261110_0005', kind: 'contradicts', note: 'hai luật ngược nhau' }] })
const R5 = rec('mem_20261110_0005', 'Bộ nhớ cũ cho phép xoá thẳng mọi record', { tags: ['dsh-memory'] })

for (const r of [R1, R2, R3, R4, R5]) { await writeRecordAndCommit(r); indexer.upsert(r) }

console.log('\n── A1. bảng thẻ được ghi khi upsert')
check('memory_tags có 10 dòng thẻ (laptop/windows/dsh-memory ×2)', indexer.tagRowCount() === 10, `thực tế ${indexer.tagRowCount()}`)
check('tagsOf trả thẻ của record, sắp ABC', JSON.stringify(indexer.tagsOf('mem_20261110_0001')) === JSON.stringify(['laptop', 'may-a', 'windows']), JSON.stringify(indexer.tagsOf('mem_20261110_0001')))

console.log('\n── A2. lọc ANY (mặc định) và ALL')
const anyLaptop = indexer.listMeta({ tags: ['laptop'] }).map((m) => m.id).sort()
check('tags=[laptop] → 2 record laptop', JSON.stringify(anyLaptop) === JSON.stringify(['mem_20261110_0001', 'mem_20261110_0002']), JSON.stringify(anyLaptop))
const allLaptopWin = indexer.listMeta({ tags: ['laptop', 'may-a'], tagMode: 'all' }).map((m) => m.id)
check('tags=[laptop,may-a] mode=all → chỉ record may-a', JSON.stringify(allLaptopWin) === JSON.stringify(['mem_20261110_0001']), JSON.stringify(allLaptopWin))
const anyTwo = indexer.listMeta({ tags: ['may-a', 'an-uong'] }).map((m) => m.id).sort()
check('tags=[may-a,an-uong] mode=any → 2 record khác nhau', anyTwo.length === 2, JSON.stringify(anyTwo))
const upper = indexer.listMeta({ tags: ['LAPTOP'] }).length
check('thẻ lọc không phân biệt hoa/thường', upper === 2, `thực tế ${upper}`)
const asString = indexer.listMeta({ tags: 'laptop,may-a', tagMode: 'all' }).map((m) => m.id)
check('thẻ truyền dạng CHUỖI phân cách phẩy (route HTTP) vẫn lọc đúng', JSON.stringify(asString) === JSON.stringify(['mem_20261110_0001']), JSON.stringify(asString))

console.log('\n── A3. facet đếm theo thẻ')
const facets = indexer.tagFacets({})
const map = Object.fromEntries(facets.map((f) => [f.tag, f.count]))
check('facet: laptop = 2', map.laptop === 2, JSON.stringify(map))
check('facet: windows = 2', map.windows === 2, JSON.stringify(map))
check('facet: dsh-memory = 2', map['dsh-memory'] === 2, JSON.stringify(map))
check('facet xếp theo count giảm dần', facets[0].count >= facets[facets.length - 1].count)
const facetScoped = indexer.tagFacets({ scope: 'self' })
check('facet theo scope=self vẫn đếm đủ', facetScoped.length === facets.length)

console.log('\n── A4. search lọc theo thẻ (đường FTS, không cần AI BOX)')
const s1 = await impl.search({ query: 'DSH', tags: ['may-a'] })
check('search "DSH" + tags=[may-a] → 1 hit may-a', s1.hits.length === 1 && s1.hits[0].id === 'mem_20261110_0001', JSON.stringify(s1.hits.map((h) => h.id)))
const s2 = await impl.search({ query: 'DSH', tags: ['laptop', 'may-a'], tag_mode: 'all' })
check('search tag_mode=all vẫn đúng', s2.hits.length === 1 && s2.hits[0].id === 'mem_20261110_0001')
const s3 = await impl.search({ query: 'phở' })
check('search không truyền tags → vẫn như cũ (kết quả có thể nhiều hơn)', s3.hits.length >= 1)

console.log('\n── A5. memory_tags (facet qua tool)')
const t1 = await impl.tags({})
check('impl.tags trả danh sách thẻ + tổng', Array.isArray(t1.tags) && t1.tags.length === facets.length && t1.total_tags === facets.length, JSON.stringify(t1.total_tags))
const t2 = await impl.tags({ tags: ['laptop', 'may-a'], tag_mode: 'all' })
check('impl.tags có tags → matched = 1', t2.matched === 1, JSON.stringify(t2))
const t3 = await impl.tags({ tags: 'laptop,may-a' })
check('impl.tags nhận chuỗi phân cách phẩy, mode any → matched = 2', t3.matched === 2, JSON.stringify(t3))

console.log('\n── B1. memory_brief')
const b1 = await impl.brief({ limit: 5 })
check('brief có phần pinned (1 record ghim)', Array.isArray(b1.pinned) && b1.pinned.length === 1 && b1.pinned[0].id === 'mem_20261110_0004', JSON.stringify(b1.pinned.map((r) => r.id)))
check('brief có phần recent (record trong 14 ngày)', Array.isArray(b1.recent) && b1.recent.length >= 1)
check('brief không truyền about → không có relevant', b1.relevant === undefined)
check('brief: cờ pinned chuẩn hoá từ 0/1 của SQLite thành true', b1.pinned[0].pinned === true, JSON.stringify(b1.pinned[0]))
const b2 = await impl.brief({ about: 'cài DSH trên laptop bị chặn', limit: 5 })
check('brief có about → có relevant', Array.isArray(b2.relevant) && b2.relevant.length >= 1, JSON.stringify(b2.relevant?.map((r) => r.id)))
check('brief about + ghim → cảnh báo mâu thuẫn giữa 2 record đối lập', Array.isArray(b2.warnings) && b2.warnings.length >= 1, JSON.stringify(b2.warnings))
check('brief không gọi LLM (degraded có mặt, không có trường answer)', b2.answer === undefined && b2.degraded !== undefined)

console.log('\n── C. backfill cho index dựng TRƯỚC 13/11')
// Giả lập index cũ: xoá sạch bảng thẻ rồi gọi ensureIndexFresh với records/ trên đĩa.
const { REPO: REPO_PATH } = await import('../lib/store.js')
check('repo path đúng chỗ test', REPO_PATH === REPO, `${REPO_PATH} vs ${REPO}`)
const records = await listRecords()
indexer.dbTagReset = null
// xoá trực tiếp qua API: upsert lại không được (sẽ ghi lại thẻ) → dùng remove rồi backfill
// Cách sạch: tạo indexer THỨ HAI trên cùng DB? Không được (một owner một path).
// Nên: xoá thẻ bằng cách upsert record không có tags, sau đó backfill từ records/ trên đĩa.
for (const r of [R1, R2, R3, R4, R5]) indexer.upsert({ ...r, tags: [] })
check('sau khi xoá thẻ: bảng thẻ rỗng', indexer.tagRowCount() === 0, `thực tế ${indexer.tagRowCount()}`)
const fresh = await ensureIndexFresh(indexer, { records: async () => records })
check('ensureIndexFresh bù thẻ mà KHÔNG rebuild index', fresh.rebuilt === false, JSON.stringify(fresh))
check('sau backfill: bảng thẻ có dữ liệu trở lại', indexer.tagRowCount() === 10, `thực tế ${indexer.tagRowCount()}`)
check('sau backfill: lọc theo thẻ vẫn đúng', indexer.listMeta({ tags: ['may-a'] }).length === 1)

console.log('\n── D. đường ĐỌC vẫn chạy ở chế độ chỉ-đọc')
const { configureMemory: reconf } = await import('../lib/store.js')
reconf({ repoPath: REPO, readOnly: true })
const implRO = createMemoryTools({}, indexer, offline, {})
const roTags = await implRO.tags({})
const roBrief = await implRO.brief({ about: 'laptop', limit: 3 })
check('readOnly: memory_tags vẫn trả dữ liệu', roTags.total_tags > 0, JSON.stringify(roTags.total_tags))
check('readOnly: memory_brief vẫn trả dữ liệu', Array.isArray(roBrief.pinned) && roBrief.pinned.length >= 1)
reconf({ repoPath: REPO, readOnly: false })

console.log(`\nKẾT QUẢ tags-brief: ${passed} OK / ${failed} FAIL`)
fs.rmSync(HOME, { recursive: true, force: true })
process.exit(failed === 0 ? 0 : 1)
