/**
 * test/toon-ranking.test.mjs — 15/11 (nhóm 1 Omnigraph):
 *  1. TOON encoder: tabular đồng nhất, escape, dị thể lùi list, primitive inline.
 *  2. searchRender: TOON cho ≥3 hit thường, JSON cho detail/<3; tiết kiệm token thật.
 *  3. ranking object: by/order/exhaustive đúng theo degraded + limit; không chứa query.
 *
 *   node test/toon-ranking.test.mjs
 */
import { encode, encodeTable, cell, uniformCols } from '../lib/toon.js'
import { createMemoryTools } from '../lib/tools.js'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) }
  else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

// ── 1. encoder ──────────────────────────────────────────────────────────────
const rows = [
  { id: 'mem_1', statement: 'Anh Minh sinh 29/10/2001', confidence: 1 },
  { id: 'mem_2', statement: 'Thích trainer, không thích sửa save', confidence: 0.9 }
]
const tab = encode(rows)
check('tabular: header [2]{id,statement,confidence}:', tab.startsWith('[2]{id,statement,confidence}:'), tab)
check('tabular: mỗi record một dòng, không lặp tên trường', tab.split('\n').length === 3 && !tab.split('\n')[1].includes('statement:'), tab)
check('escape: comma trong statement được bọc quote', encode([{ s: 'a,b' }]).includes('"a,b"'), encode([{ s: 'a,b' }]))
check('escape: quote nhân đôi', cell('say "hi"') === '"say ""hi"""', cell('say "hi"'))
check('escape: newline → \\n', cell('a\nb') === '"a\\nb"', cell('a\nb'))
check('escape: ô trông như number bị quote', cell('123') === '"123"', cell('123'))
check('escape: unicode giữ nguyên', cell('tiếng Việt') === 'tiếng Việt', cell('tiếng Việt'))
check('dị thể → list form', encode([{ a: 1 }, { b: 2 }]).includes('- '), encode([{ a: 1 }, { b: 2 }]))
check('primitive array inline', encode([1, 2, 3]) === '[3]: 1,2,3', encode([1, 2, 3]))
check('mảng rỗng → []', encode([]) === '[]')
check('uniformCols: thiếu khoá → null', uniformCols([{ a: 1 }, { a: 1, b: 2 }]) === null)
check('encodeTable: chiếu cột cố định, thiếu → ô rỗng', encodeTable([{ id: 'x' }], ['id', 'scope']) === '[1]{id,scope}:\n  x,', encodeTable([{ id: 'x' }], ['id', 'scope']))

// ── 2. searchRender THẬT trong index.js (export để test đúng code chạy) ─────
const { searchRender } = await import('../index.js')
const jsonRender = (_a, v) => [{ type: 'text', text: JSON.stringify(v, null, 1) }]
const sampleHits = Array.from({ length: 6 }, (_, i) => ({
  id: `mem_2026111${i}_0001`, type: 'fact', scope: 'self', status: 'active',
  confidence: 0.9, pinned: i === 0, observed_at: '2026-11-15',
  statement: `Ký ức thử nghiệm số ${i} — tiếng Việt có dấu, comma, và "quote" để kiểm escape`
}))
const payload = { hits: sampleHits, via: [], degraded: { embed: false, rerank: false }, ranking: { by: 'fts+vector+rerank', order: 'descending', exhaustive: true, score_columns: [] } }
const toonText = searchRender({}, payload)[0].text
const jsonText = jsonRender({}, payload)[0].text
check('searchRender: ≥3 hit → TOON header', toonText.includes('[6]{id,type,scope,status,confidence,pinned,observed_at,statement}:'), toonText.slice(0, 120))
check('searchRender: nhẹ hơn JSON ≥20%', toonText.length < jsonText.length * 0.8, `toon=${toonText.length} json=${jsonText.length}`)
console.log(`  · đo thật: JSON ${jsonText.length} ký tự → TOON ${toonText.length} ký tự (giảm ${Math.round(100 - (toonText.length / jsonText.length) * 100)}%)`)
check('searchRender: detail=true → JSON', searchRender({ detail: true }, payload)[0].text === jsonText)
check('searchRender: <3 hit → JSON', searchRender({}, { hits: sampleHits.slice(0, 2) })[0].text.startsWith('{'))
check('searchRender: giữ ranking/degraded trong phần rest', toonText.includes('"ranking"') && toonText.includes('"degraded"'))

// ── 3. ranking object từ tools.search thật (indexer stub) ───────────────────
function stubTools (degraded, nHits, limit) {
  const hits = Array.from({ length: nHits }, (_, i) => ({ id: `m${i}`, statement: 'x', type: 'fact', scope: 'self', status: 'active', confidence: 0.5, pinned: false }))
  const indexer = { search: async () => ({ hits, via: [], resources: [], degraded }) }
  return createMemoryTools({}, indexer, {}, {})
}
const t1 = stubTools({ embed: false, rerank: false }, 3, 6)
const r1 = await t1.search({ query: 'thử', limit: 6 })
check('ranking: đủ tầng + chưa cắt → exhaustive true, by fts+vector+rerank', r1.ranking.exhaustive === true && r1.ranking.by === 'fts+vector+rerank', JSON.stringify(r1.ranking))
const t2 = stubTools({ embed: true, rerank: false }, 3, 6)
const r2 = await t2.search({ query: 'thử', limit: 6 })
check('ranking: embed lỗi → by fts, exhaustive false', r2.ranking.by === 'fts' && r2.ranking.exhaustive === false, JSON.stringify(r2.ranking))
const t3 = stubTools({ embed: false, rerank: false }, 6, 6)
const r3 = await t3.search({ query: 'thử', limit: 6 })
check('ranking: chạm limit → exhaustive false (có thể còn)', r3.ranking.exhaustive === false, JSON.stringify(r3.ranking))
check('ranking: không chứa query text', !JSON.stringify(r3.ranking).includes('thử'), JSON.stringify(r3.ranking))
check('ranking: order descending + score_columns mảng', r3.ranking.order === 'descending' && Array.isArray(r3.ranking.score_columns))

console.log(`\nKẾT QUẢ toon-ranking: ${passed} OK / ${failed} FAIL`)
process.exit(failed === 0 ? 0 : 1)