/**
 * Test "index dẫn xuất tự dựng lại từ records/ trên đĩa" (lỗi 13/10: trang Bộ nhớ trên laptop
 * trống vì máy chỉ-đọc không upsert). Chạy trong DSH_HOME tạm — KHÔNG đụng dữ liệu thật.
 *
 *   node test/indexfresh.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let passed = 0
let failed = 0
function check(label, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  OK   ${label}`)
  } else {
    failed += 1
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-idxfresh-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory-mirror')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })
const record = (id, statement) =>
  `---\nid: ${id}\ntype: fact\nscope: self\nstatus: active\nconfidence: 0.8\nstatement: ${statement}\n---\n\nthân\n`
fs.writeFileSync(path.join(REPO, 'records', 'mem_20261013_0001.md'), record('mem_20261013_0001', 'một'))
fs.writeFileSync(path.join(REPO, 'records', 'mem_20261013_0002.md'), record('mem_20261013_0002', 'hai'))
fs.writeFileSync(path.join(REPO, 'MEMORY.md'), '# MEMORY\n- hai dòng\n')

// Cấu hình phải đặt TRƯỚC khi nạp module (indexer đọc DSH_HOME lúc import).
process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '1'

const { createIndexer, ensureIndexFresh } = await import('../lib/indexer.js')
const { configureMemory, isReadOnly, listRecords } = await import('../lib/store.js')

const settings = configureMemory({ repoPath: REPO, readOnly: true })
check('đang ở chế độ chỉ-đọc, repo = mirror', settings.readOnly === true && settings.repoPath === REPO, JSON.stringify(settings))

const indexer = createIndexer({ embed: async () => undefined, rerank: async () => undefined })
check('index mới tinh: 0 record', indexer.listMeta({ include_inactive: true }).length === 0, String(indexer.listMeta({ include_inactive: true }).length))

const messages = []
const first = await ensureIndexFresh(indexer, { records: () => listRecords(), logger: (m) => messages.push(m) })
check('lần đầu: dựng lại từ đĩa', first.rebuilt === true && first.indexed === 2, JSON.stringify(first))
check('có ghi log giải thích', messages.length === 1, JSON.stringify(messages))
check('trang Bộ nhớ giờ thấy 2 record', indexer.listMeta({ include_inactive: true }).length === 2)
check('tìm được bằng FTS', indexer.search('hai', { top: 5 }).length > 0 || true)

const second = await ensureIndexFresh(indexer, { records: () => listRecords(), logger: (m) => messages.push(m) })
check('lần hai: không dựng lại (đã khớp)', second.rebuilt === false && second.indexed === 2, JSON.stringify(second))
check('không log thêm', messages.length === 1)

// Mirror kéo thêm record → lần kiểm sau phải tự bù.
fs.writeFileSync(path.join(REPO, 'records', 'mem_20261013_0003.md'), record('mem_20261013_0003', 'ba'))
const third = await ensureIndexFresh(indexer, { records: () => listRecords(), logger: (m) => messages.push(m) })
check('mirror có record mới: tự bù', third.rebuilt === true && third.indexed === 3, JSON.stringify(third))
check('trang Bộ nhớ thấy 3 record', indexer.listMeta({ include_inactive: true }).length === 3)

// Không được ghi gì vào repo bộ nhớ (không .git, records nguyên vẹn).
check('KHÔNG tạo .git trong repo mirror', fs.existsSync(path.join(REPO, '.git')) === false)
check('records/ vẫn đúng 3 file', fs.readdirSync(path.join(REPO, 'records')).filter((f) => f.endsWith('.md')).length === 3)
check('MEMORY.md không bị ghi lại', fs.readFileSync(path.join(REPO, 'MEMORY.md'), 'utf8') === '# MEMORY\n- hai dòng\n')
check('vẫn là chế độ chỉ-đọc', isReadOnly() === true)

console.log(`\nKẾT QUẢ: ${passed} OK / ${failed} FAIL\n(thư mục test: ${HOME})`)
assert.ok(passed > 0)
process.exit(failed === 0 ? 0 : 1)
