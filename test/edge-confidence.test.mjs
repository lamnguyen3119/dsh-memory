/**
 * test/edge-confidence.test.mjs — 21/11 (học graphify, anh Minh duyệt):
 *  (a) cạnh liên tưởng mang confidence (0–1) + source_kind (extracted/inferred)
 *  (b) memory_search biết nói "có thể không liên quan" khi điểm ngữ nghĩa thấp (weak_match)
 *
 * Ngưỡng weak đo THẬT bằng test/probe-weak-real.mjs (19 query, corpus 538 record,
 * sổ …/probe-weak.json): unrelated rerank ≤ 0.435,
 * related ≥ 0.574 → ngưỡng 0.50. Test này dùng mock embed/rerank, KHÔNG gọi API.
 *
 *   node test/edge-confidence.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) }
  else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}
async function throws (fn, re, label) {
  try { await fn(); check(label, false, 'không throw') }
  catch (e) { check(label, re.test(String(e.message)), String(e.message)) }
}

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-edgeconf-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory-test')
process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = ''

const store = await import('../lib/store.js')
const { createIndexer } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')

// ── 1. store: serialize/parse cạnh có confidence + source_kind ────────────────
console.log('── 1. store roundtrip')
const rec = {
  id: 'mem_20261121_0001', type: 'fact', scope: 'self', statement: 'thử nghiệm cạnh',
  confidence: 0.8, status: 'active',
  links: [
    { to: 'mem_20261120_0002', kind: 'supports', confidence: 0.85, source_kind: 'inferred', note: 'bằng chứng củng cố' },
    { to: 'mem_20261119_0003', kind: 'related' }, // cạnh cũ — không có 2 trường mới
    { to: 'mem_20261118_0004', kind: 'contradicts', confidence: 1, source_kind: 'extracted' }
  ]
}
const text = store.serializeRecord(rec)
check('serialize: ghi confidence + source_kind vào inline map', text.includes('confidence: 0.85, source_kind: inferred'), text)
const back = store.parseRecord(text, 'mem_20261121_0001.md')
check('parse: giữ đủ 2 trường mới', back.links[0].confidence === 0.85 && back.links[0].source_kind === 'inferred', JSON.stringify(back.links[0]))
check('parse: cạnh cũ không tự bịa confidence', back.links[1].confidence === undefined && back.links[1].source_kind === undefined, JSON.stringify(back.links[1]))
check('parse: extracted + confidence 1 nguyên vẹn', back.links[2].confidence === 1 && back.links[2].source_kind === 'extracted')

const hand = `---\nid: mem_20261121_0009\ntype: fact\nscope: self\nstatement: "sửa tay"\nconfidence: 0.5\nstatus: active\nlinks:\n  - {to: mem_20261120_0002, kind: related, confidence: abc, source_kind: guessed}\n  - {to: mem_20261119_0003, kind: related, confidence: 1.7}\n  - {to: mem_20261118_0004, kind: related, confidence: -0.2}\n---\n\nthân\n`
const hp = store.parseRecord(hand, 'mem_20261121_0009.md')
check('khoan dung: confidence không phải số → bỏ', hp.links[0].confidence === undefined, JSON.stringify(hp.links[0]))
check('khoan dung: source_kind lạ → bỏ', hp.links[0].source_kind === undefined)
check('khoan dung: confidence > 1 kẹp về 1', hp.links[1].confidence === 1, JSON.stringify(hp.links[1]))
check('khoan dung: confidence < 0 kẹp về 0', hp.links[2].confidence === 0, JSON.stringify(hp.links[2]))

// ── 2. indexer: migration DB cũ + upsert + linksOf ────────────────────────────
console.log('── 2. indexer links')
const DBP = path.join(HOME, 'storages', 'memory-index.db')
const old = new DatabaseSync(DBP)
old.exec('CREATE TABLE links (src TEXT NOT NULL, dst TEXT NOT NULL, kind TEXT NOT NULL, note TEXT, PRIMARY KEY (src, dst, kind))')
old.prepare('INSERT INTO links (src, dst, kind, note) VALUES (?,?,?,?)').run('mem_20261101_0001', 'mem_20261101_0002', 'related', 'cạnh cũ trước nâng cấp')
old.close()

let embedImpl = async (texts) => texts.map(() => [1, 0])
let rerankImpl = async (q, docs) => docs.map((_, i) => ({ index: i, score: 0.9 }))
const mock = { embed: (t) => embedImpl(t), rerank: (q, d) => rerankImpl(q, d) }
const indexer = createIndexer(mock)
const legacy = indexer.linksOf('mem_20261101_0001')
check('migration: DB cũ được ALTER thêm cột, cạnh cũ đọc được', legacy.length === 1 && legacy[0].note === 'cạnh cũ trước nâng cấp', JSON.stringify(legacy))
check('migration: cạnh cũ confidence/source_kind = null (không bịa)', legacy[0].confidence === null && legacy[0].source_kind === null, JSON.stringify(legacy[0]))

const mk = (id, statement, links) => ({ id, type: 'fact', scope: 'self', statement, confidence: 0.8, status: 'active', observed_at: '2026-11-01T00:00:00Z', ...(links ? { links } : {}) })
const A = mk('mem_20261101_0001', 'Anh Minh thích trainer một game tu tiên')
const B = mk('mem_20261101_0002', 'Hoá đơn giấy của cửa hàng')
const C = mk('mem_20261101_0003', 'trình diệt virus chặn cài đặt trên laptop may-a')
const D = mk('mem_20261102_0002', 'Đồng bộ session qua hub git')
const E = mk('mem_20261102_0003', 'Backup đĩa đầy lúc ba giờ sáng')
for (const r of [A, B, C, D, E]) indexer.upsert(r)
// vector 2 chiều để điều khiển cosine chính xác: A=[1,0], B=[0,1], C=[0.6,0.8]
fs.writeFileSync(path.join(HOME, 'storages', 'memory-vectors.jsonl'), [
  JSON.stringify({ id: A.id, dim: 2, v: [1, 0] }),
  JSON.stringify({ id: B.id, dim: 2, v: [0, 1] }),
  JSON.stringify({ id: C.id, dim: 2, v: [0.6, 0.8] })
].join('\n') + '\n')

const X = mk('mem_20261103_0001', 'record kiểm kẹp biên', [
  { to: B.id, kind: 'related', confidence: 2.5, source_kind: 'bogus' }
])
indexer.upsert(X)
const xl = indexer.linksOf(X.id)
check('upsert: confidence ngoài biên kẹp về 1', xl[0].confidence === 1, JSON.stringify(xl[0]))
check('upsert: source_kind lạ → null', xl[0].source_kind === null, JSON.stringify(xl[0]))

// ── 3. weak-match (mock embed/rerank, ngưỡng đo thật 21/11) ───────────────────
console.log('── 3. weak_match')
const qUnrelated = 'công thức nấu phở bò Hà Nội'
embedImpl = async (texts) => texts.map(() => [0, -1]) // cosA=0, cosB=-1, cosC=-0.8 → best 0
rerankImpl = async () => [{ index: 0, score: 0.3 }]
let r = await indexer.search(qUnrelated, {}, 6)
check('rerank 0.30 < 0.50 → weak_match true', r.weak_match === true, JSON.stringify(r.signals))
check('signals trả điểm thật để audit', r.signals.best_rerank === 0.3 && r.signals.best_vector === 0, JSON.stringify(r.signals))
check('weak vẫn trả hits (không giấu kết quả)', r.hits.length > 0)

rerankImpl = async () => [{ index: 0, score: 0.9 }]
r = await indexer.search(qUnrelated, {}, 6)
check('rerank 0.90 → không weak', r.weak_match === false)

rerankImpl = async () => { throw new Error('mock rerank chết') }
r = await indexer.search(qUnrelated, {}, 6)
check('rerank chết + vector 0 < 0.45 → weak (chế độ lùi)', r.weak_match === true && r.degraded.rerank === true, JSON.stringify({ w: r.weak_match, d: r.degraded }))
embedImpl = async (texts) => texts.map(() => [0.7071, 0.7071]) // cosA=cosB=0.707
r = await indexer.search(qUnrelated, {}, 6)
check('rerank chết + vector 0.707 ≥ 0.45 → không weak', r.weak_match === false && r.degraded.rerank === true)

embedImpl = async () => { throw new Error('mock embed chết') }
r = await indexer.search('trainer', {}, 6)
check('embed chết (FTS thuần) → không phán weak, có cờ degraded', r.weak_match === false && r.degraded.embed === true && r.hits.length > 0, JSON.stringify(r.degraded))

embedImpl = async (texts) => texts.map(() => [0, -1])
rerankImpl = async () => [{ index: 0, score: 0.05 }]
r = await indexer.search('thích trainer', {}, 6)
check('khớp chữ nguyên văn trong statement → cứu, không weak dù rerank 0.05', r.weak_match === false && r.hits.some((h) => h.id === A.id), JSON.stringify(r.signals))

embedImpl = async () => { throw new Error('mock embed chết') }
r = await indexer.search('xyzabc khôngtồntại querty', {}, 6)
check('không hit nào → weak false (tầng tools sẽ ghi note riêng)', r.weak_match === false && r.hits.length === 0)

// ── 4. via: contradicts trước, confidence cao trước, trần 3 ───────────────────
console.log('── 4. via ordering')
const H = mk('mem_20261102_0001', 'Bản mod APK Tu Tiên Thế Gia đã giao', [
  { to: B.id, kind: 'contradicts', confidence: 0.4, source_kind: 'inferred', note: 'đối lập thử' },
  { to: C.id, kind: 'related', confidence: 0.9, source_kind: 'extracted' },
  { to: D.id, kind: 'related', confidence: 0.7, source_kind: 'inferred' },
  { to: E.id, kind: 'related' } // legacy null → hạng 0.5, bị trần 3 loại
])
indexer.upsert(H)
fs.writeFileSync(path.join(HOME, 'storages', 'memory-vectors.jsonl'), [
  JSON.stringify({ id: A.id, dim: 2, v: [1, 0] }),
  JSON.stringify({ id: B.id, dim: 2, v: [0, 1] }),
  JSON.stringify({ id: C.id, dim: 2, v: [0.6, 0.8] }),
  JSON.stringify({ id: H.id, dim: 2, v: [1, 0] })
].join('\n') + '\n')
// indexer cache vector sau lần tải đầu — dựng indexer mới để nạp lại vector file
const indexer2 = createIndexer(mock)
embedImpl = async (texts) => texts.map(() => [1, 0])
rerankImpl = async (q, docs) => {
  const i = docs.findIndex((d) => d.includes('APK Tu Tiên Thế Gia đã giao'))
  return docs.map((_, j) => ({ index: j, score: j === i ? 0.95 : 0.1 }))
}
r = await indexer2.search('Tu Tiên Thế Gia đã giao', {}, 1)
check('hit đầu là H (rerank chọn)', r.hits.length === 1 && r.hits[0].id === H.id, JSON.stringify(r.hits.map((h) => h.id)))
check('via đủ 3 (trần), loại E legacy hạng thấp', r.via.length === 3 && !r.via.some((v) => v.id === E.id), JSON.stringify(r.via.map((v) => v.id)))
check('via[0] = contradicts dù confidence thấp nhất (cảnh báo không chìm)', r.via[0].kind === 'contradicts' && r.via[0].id === B.id, JSON.stringify(r.via[0]))
check('via[1] = confidence 0.9 extracted', r.via[1].id === C.id && r.via[1].edge_confidence === 0.9 && r.via[1].source_kind === 'extracted', JSON.stringify(r.via[1]))
check('via[2] = confidence 0.7, source_kind inferred', r.via[2].id === D.id && r.via[2].edge_confidence === 0.7 && r.via[2].source_kind === 'inferred', JSON.stringify(r.via[2]))
check('via giữ nhãn via = id record kéo vào', r.via.every((v) => v.via === H.id))

// ── 5. tools.link: mặc định, extracted, tham số xấu, remove ───────────────────
console.log('── 5. tools.link')
store.configureMemory({ repoPath: REPO, readOnly: false })
const impl = createMemoryTools({}, indexer2, mock, {})
const r1 = mk('mem_20261120_0001', 'Quyết định cũ về giao diện chat')
const r2 = mk('mem_20261120_0002', 'Anh không thích thẻ UI màu mè trong khung chat')
r1.observed_at = '2026-11-20T00:00:00Z'
r2.observed_at = '2026-11-20T01:00:00Z' // r2 mới hơn → host
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })
fs.writeFileSync(path.join(REPO, 'records', `${r1.id}.md`), store.serializeRecord(r1))
fs.writeFileSync(path.join(REPO, 'records', `${r2.id}.md`), store.serializeRecord(r2))

let out = await impl.link({ a: r1.id, b: r2.id, kind: 'supports' })
check('mặc định: inferred 0.6', out.created.confidence === 0.6 && out.created.source_kind === 'inferred', JSON.stringify(out.created))
check('cạnh ghi vào record MỚI hơn (r2)', out.created.held_by === r2.id)
let disk = await store.readRecord(r2.id)
check('frontmatter trên đĩa có đủ 2 trường', disk.links[0].confidence === 0.6 && disk.links[0].source_kind === 'inferred', JSON.stringify(disk.links[0]))
await impl.link({ a: r1.id, b: r2.id, remove: true })
out = await impl.link({ a: r1.id, b: r2.id, kind: 'related', source_kind: 'extracted', note: 'anh nói thẳng hai điều này liên quan' })
check('extracted mặc định confidence 1.0', out.created.confidence === 1 && out.created.source_kind === 'extracted', JSON.stringify(out.created))
await impl.link({ a: r1.id, b: r2.id, remove: true })
out = await impl.link({ a: r1.id, b: r2.id, kind: 'related', confidence: 0.85, source_kind: 'inferred' })
check('confidence explicit 0.85 được giữ', out.created.confidence === 0.85)
await throws(() => impl.link({ a: r1.id, b: r2.id, kind: 'related', confidence: 0.5 }), /đã có cạnh/, 'chặn trùng cạnh (không đổi hành vi cũ)')
await impl.link({ a: r1.id, b: r2.id, remove: true })
await throws(() => impl.link({ a: r1.id, b: r2.id, kind: 'related', confidence: 1.5 }), /confidence phải là số trong 0–1/, 'confidence 1.5 bị chặn')
await throws(() => impl.link({ a: r1.id, b: r2.id, kind: 'related', confidence: 'cao' }), /confidence phải là số trong 0–1/, 'confidence chữ bị chặn')
await throws(() => impl.link({ a: r1.id, b: r2.id, kind: 'related', source_kind: 'guessed' }), /source_kind phải thuộc/, 'source_kind lạ bị chặn')
out = await impl.link({ a: r1.id, b: r2.id, kind: 'related' })
const rem = await impl.link({ a: r1.id, b: r2.id, remove: true })
check('remove vẫn chạy, trả removed true', rem.removed === true)
disk = await store.readRecord(r2.id)
check('remove dọn sạch links trên đĩa', disk.links === undefined, JSON.stringify(disk.links))

// wikilink trong capture → extracted 1.0
const cap = await impl.capture({ statements: [{ statement: `Chính sách giao diện mới nối tiếp quyết định cũ [[${r1.id}]] đã được anh chốt`, type: 'fact' }] })
const newRec = (await store.listRecords()).find((x) => String(x.statement).includes('Chính sách giao diện mới'))
check('capture tạo record có wikilink', newRec !== undefined, JSON.stringify(cap))
const wl = (newRec.links ?? []).find((l) => l.to === r1.id)
check('wikilink = extracted 1.0 (nhắc thẳng trong thân)', wl !== undefined && wl.confidence === 1 && wl.source_kind === 'extracted', JSON.stringify(wl))

// ── 6. tools.search: note weak + note rỗng ────────────────────────────────────
console.log('── 6. tools.search surface')
embedImpl = async (texts) => texts.map(() => [0, -1])
rerankImpl = async () => [{ index: 0, score: 0.3 }]
let sr = await impl.search({ query: qUnrelated })
check('search yếu → weak_match true + note tiếng Việt + signals', sr.weak_match === true && typeof sr.note === 'string' && sr.note.includes('CÓ THỂ không liên quan') && sr.signals.best_rerank === 0.3, JSON.stringify({ w: sr.weak_match, s: sr.signals }))
rerankImpl = async () => [{ index: 0, score: 0.95 }]
sr = await impl.search({ query: qUnrelated })
check('search mạnh → không weak, không note thừa', sr.weak_match === undefined && sr.note === undefined, JSON.stringify({ w: sr.weak_match, n: sr.note }))
embedImpl = async () => { throw new Error('mock embed chết') }
sr = await impl.search({ query: 'xyzabc khôngtồntại querty' })
check('0 hit → note "Không tìm thấy ký ức nào"', sr.hits.length === 0 && String(sr.note).includes('Không tìm thấy'), JSON.stringify(sr.note))

console.log(`\nKẾT QUẢ edge-confidence: ${passed} OK / ${failed} FAIL`)
process.exit(failed === 0 ? 0 : 1)