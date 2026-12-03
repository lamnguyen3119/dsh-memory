/**
 * Test các nâng cấp 4/11 (học từ 6 plugin memory cộng đồng):
 *   1. decay theo LOẠI — preference/relationship không bao giờ bị hạ
 *   2. lọc chất lượng lúc capture
 *   3. tìm tiếng Việt KHÔNG DẤU (cột fold) + lùi instr()
 *   4. briefRec có observed_at, detail=true có thân đầy đủ
 * Chạy trong DSH_HOME tạm — KHÔNG đụng dữ liệu thật.
 *
 *   node test/upgrade-4-11.test.mjs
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

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-up411-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'

const { fold } = await import('../lib/fold.js')

/** ── 0. hàm bỏ dấu ── */
check('fold: bộ nhớ → bo nho', fold('bộ nhớ') === 'bo nho')
check('fold: đường → duong (đ quan trọng nhất)', fold('đường') === 'duong')
check('fold: Đà Lạt → Da Lat', fold('Đà Lạt') === 'Da Lat')
check('fold: idempotent', fold(fold('Đà Nẵng')) === fold('Đà Nẵng'))
check('fold: chuỗi rỗng an toàn', fold('') === '' && fold(null) === '')

const { configureMemory, listRecords } = await import('../lib/store.js')
const { createIndexer } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')

configureMemory({ repoPath: REPO, readOnly: false, git: { enabled: false, identity: { name: 'test', email: 't@t' } } })
const indexer = createIndexer({ embed: async () => { throw new Error('offline') }, rerank: async () => { throw new Error('offline') } })
const tools = createMemoryTools({}, indexer, { embed: async () => { throw new Error('offline') }, rerank: async () => { throw new Error('offline') } })

/** ── 1. lọc chất lượng lúc capture ── */
const badCases = [
  ['quá ngắn', 'ngắn'],
  ['chỉ dấu câu', '...'],
  ['lặp ký tự', 'aaaaaaaaaaaa'],
  ['lời tự nhủ', 'nhớ lại rằng cần kiểm tra']
]
let blocked = 0
for (const [label, statement] of badCases) {
  const r = await tools.capture({ statements: [{ statement }] })
  if (r.failed.length === 1 && r.created.length === 0) blocked += 1
  else console.log(`    (không chặn được: ${label} → ${JSON.stringify(r).slice(0, 120)})`)
}
check(`lọc chất lượng chặn đủ ${badCases.length} trường hợp rác`, blocked === badCases.length, `${blocked}/${badCases.length}`)

const good = await tools.capture({ statements: [{ statement: 'Anh Minh thích uống cà phê sáng ở Đà Lạt', scope: 'life/so-thich' }] })
check('capture statement hợp lệ vẫn chạy', good.created.length === 1, JSON.stringify(good.failed))

// record thứ hai chứa đúng các âm tiết hay trượt khi gõ không dấu: bộ nhớ, đường
const second = await tools.capture({ statements: [{ statement: 'Bộ nhớ dài hạn của em nằm ở đường Nguyễn Trãi' }] })
check('capture record chứa "bộ nhớ" + "đường"', second.created.length === 1, JSON.stringify(second.failed))

const dup = await tools.capture({ statements: [{ statement: 'cùng một câu' }, { statement: 'cùng một câu' }] })
check('chặn trùng trong CÙNG một lần gọi', dup.created.length === 1 && dup.failed.length === 1, JSON.stringify({ c: dup.created.length, f: dup.failed.length }))

/** ── 2. tìm không dấu ── */
check('index dựng lại OK', (await indexer.rebuild(await listRecords())).indexed >= 1)

for (const q of ['bo nho', 'da lat', 'duong', 'ca phe']) {
  const r = await tools.search({ query: q })
  const hit = r.hits.length > 0
  if (q === 'bo nho') check(`"${q}" khớp được (điểm yếu cũ: TRƯỢT)`, hit, JSON.stringify(r.hits.map(h => h.statement)))
  else if (q === 'duong') check(`"${q}" khớp được qua cột fold`, hit)
  else if (q === 'da lat') check(`"${q}" khớp "Đà Lạt" không dấu`, hit)
  else check(`"${q}" khớp "cà phê"`, hit)
}
const withMarks = await tools.search({ query: 'cà phê' })
check('query CÓ dấu vẫn khớp (không hồi quy)', withMarks.hits.length > 0)

/** ── 3. briefRec có ngày, detail có thân ── */
const s = await tools.search({ query: 'cà phê' })
check('kết quả search có observed_at (YYYY-MM-DD)', /^\d{4}-\d{2}-\d{2}$/.test(String(s.hits[0]?.observed_at)))
const d = await tools.search({ query: 'cà phê', detail: true })
check('detail=true trả thêm body/source', d.hits[0]?.source !== undefined || d.hits[0]?.body !== undefined)

/** ── 4. decay theo loại ── */
const OLD = new Date(Date.now() - 200 * 24 * 3600 * 1000).toISOString() // ~6,6 tháng trước
const mk = (id, type, conf) => {
  const f = path.join(REPO, 'records', `${id}.md`)
  fs.writeFileSync(f, `---\nid: ${id}\ntype: ${type}\nscope: self\nstatus: active\nconfidence: ${conf}\nobserved_at: ${OLD}\nstatement: record thử ${type} ${id}\n---\n\nthân\n`)
}
mk('mem_20250101_0001', 'preference', 0.9)
mk('mem_20250101_0002', 'relationship', 0.9)
mk('mem_20250101_0003', 'fact', 0.9)
mk('mem_20250101_0004', 'event', 0.9)
await indexer.rebuild(await listRecords())
const cons = await tools.consolidate({})
const byId = Object.fromEntries((await listRecords()).map(r => [r.id, r]))
check('preference KHÔNG bị decay sau 6 tháng', byId.mem_20250101_0001.confidence === 0.9, String(byId.mem_20250101_0001.confidence))
check('relationship KHÔNG bị decay', byId.mem_20250101_0002.confidence === 0.9, String(byId.mem_20250101_0002.confidence))
check('fact CÓ bị decay', byId.mem_20250101_0003.confidence < 0.9, String(byId.mem_20250101_0003.confidence))
check('event decay MẠNH hơn fact', byId.mem_20250101_0004.confidence < byId.mem_20250101_0003.confidence,
  `event=${byId.mem_20250101_0004.confidence} fact=${byId.mem_20250101_0003.confidence}`)
check('consolidate báo lại số record đã decay', Array.isArray(cons.decayed) && cons.decayed.length >= 2, JSON.stringify(cons.decayed))

console.log(`\nKẾT QUẢ upgrade-4-11: ${passed} OK / ${failed} FAIL`)
console.log(`(thư mục test: ${HOME})`)
if (failed > 0) process.exitCode = 1
