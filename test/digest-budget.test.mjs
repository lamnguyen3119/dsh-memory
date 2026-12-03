/**
 * Test hồi quy cho digest MEMORY.md (phương án 18/10):
 *  - tổng digest KHÔNG vượt ngân sách, không cắt giữa câu;
 *  - thiếu chỗ thì ghi rõ "N record không nằm trong digest" thay vì cắt ngang;
 *  - ghim + confidence cao được ưu tiên khi thiếu chỗ;
 *  - tất định (cùng input → cùng output).
 *
 *   node test/digest-budget.test.mjs
 */
import assert from 'node:assert/strict'
import { renderDigest, DIGEST_BUDGET_DEFAULT } from '../lib/store.js'

let passed = 0
let failed = 0
function check(label, cond, detail) {
  if (cond) { passed += 1; console.log(`  OK   ${label}`) }
  else { failed += 1; console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`) }
}

function rec(i, scope, statement, { confidence = 0.9, pinned = false, status = 'active', at = '2026-10-01T00:00:00.000Z' } = {}) {
  return { id: `mem_test_${String(i).padStart(4, '0')}`, scope, statement, confidence, pinned, status, observed_at: at, broken: false }
}

const wide = []
for (let i = 0; i < 40; i += 1) {
  wide.push(rec(i, `knowledge/topic-${i}`, `Mục kiến thức số ${i}: ${'nội dung '.repeat(12)}kết thúc rõ ràng.`))
}
wide.push(rec(100, 'self', 'Trợ lý tên Mai.', { confidence: 0.95, pinned: true }))
wide.push(rec(101, 'project/dsh', 'Dự án DSH dùng 3 máy.', { confidence: 0.9 }))

const text = renderDigest(wide)
const lines = text.split('\n').filter((l) => l.startsWith('- '))

check('digest không cắt giữa câu (mọi dòng kết thúc bằng "(số confidence)")', lines.every((l) => /\(\d(\.\d+)?\s*⭐?\)$/.test(l)), lines.at(-1))
check('có ghi rõ số record ngoài digest', /không nằm trong digest/.test(text))
check('không còn cảnh báo cũ "DIGEST VƯỢT NGÂN SÁCH"', !text.includes('VƯỢT NGÂN SÁCH'))
check(`phần thân không vượt ngân sách (${DIGEST_BUDGET_DEFAULT} ký tự)`, text.length <= DIGEST_BUDGET_DEFAULT + 200, `text=${text.length}`)
check('record ghim vẫn có mặt', lines.some((l) => l.includes('Trợ lý tên Mai')))
check('đủ ngân sách thì không dòng nào bị bỏ lửng (không cắt mid-word)', !/…$/.test(text))

const small = [rec(1, 'self', 'Một ký ức duy nhất.'), rec(2, 'life/gia-dinh', 'Ba má bán rau.')]
const smallText = renderDigest(small)
check('ít record → không có dòng "ngoài digest"', !/không nằm trong digest/.test(smallText))
check('ít record → hiện đủ cả 2', (smallText.match(/^- /gm) ?? []).length === 2)

const inactive = [rec(1, 'self', 'Đã bị thay thế.', { status: 'superseded' }), rec(2, 'self', 'Đang hiệu lực.')]
const inactiveText = renderDigest(inactive)
check('bỏ record không active', inactiveText.includes('Đang hiệu lực.') && !inactiveText.includes('Đã bị thay thế.'))

check('tất định: hai lần render giống nhau', renderDigest(wide) === text)

// 13/11/2026: ngân sách chỉnh được bằng biến môi trường (anh Minh xin digest dài hơn)
const keep = process.env.DSH_MEMORY_DIGEST_BUDGET
process.env.DSH_MEMORY_DIGEST_BUDGET = '3000'
const narrowText = renderDigest(wide)
if (keep === undefined) delete process.env.DSH_MEMORY_DIGEST_BUDGET
else process.env.DSH_MEMORY_DIGEST_BUDGET = keep
check('DSH_MEMORY_DIGEST_BUDGET thu nhỏ digest được', narrowText.length < text.length && narrowText.length <= 3000 + 200, `narrow=${narrowText.length} full=${text.length}`)
check('đổi ngân sách vẫn không cắt giữa câu', narrowText.split('\n').filter((l) => l.startsWith('- ')).every((l) => /\(\d(\.\d+)?\s*⭐?\)$/.test(l)))

console.log(`\nKẾT QUẢ digest-budget: ${passed} OK / ${failed} FAIL`)
assert.ok(failed === 0)
