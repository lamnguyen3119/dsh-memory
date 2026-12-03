/**
 * Test chế độ CHỈ-ĐỌC + cấu hình đường dẫn của dsh-memory (lib/settings.js, lib/store.js).
 * Chạy trong thư mục tạm — KHÔNG đụng repo bộ nhớ thật.
 *
 *   node test/readonly.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { configureMemory, deleteRecordFile, ensureRepo, git, gitCommit, isReadOnly, listRecords, REPO, writeRecordAndCommit } from '../lib/store.js'
import { loadSettings } from '../lib/settings.js'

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

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-readonly-'))
const MIRROR = path.join(WORK, 'memory-mirror')
fs.mkdirSync(path.join(MIRROR, 'records'), { recursive: true })
fs.writeFileSync(path.join(MIRROR, 'records', 'mem_20261013_0001.md'), '---\nid: mem_20261013_0001\n---\n\nthân record\n')
fs.writeFileSync(path.join(MIRROR, 'MEMORY.md'), '# MEMORY\n- một dòng\n')

// 0. Mặc định (không cấu hình) phải y như cũ: repo ~/.dsh/memory, không chỉ-đọc.
const defaults = loadSettings({ env: {}, file: path.join(WORK, 'khong-ton-tai.json') })
check('mặc định: không chỉ-đọc', defaults.readOnly === false, JSON.stringify(defaults))
check('mặc định: repoPath để trống (dùng $DSH_HOME/memory)', defaults.repoPath === '', JSON.stringify(defaults))

// 1. Bật chế độ chỉ-đọc trỏ vào mirror.
configureMemory({ repoPath: MIRROR, readOnly: true })
check('isReadOnly() = true', isReadOnly() === true)
check('REPO đã trỏ vào mirror', REPO === MIRROR, REPO)
await ensureRepo()
check('ensureRepo() đọc được mirror (không tạo gì)', fs.existsSync(path.join(MIRROR, 'records')))
check('ensureRepo() KHÔNG tạo .git trên máy chỉ-đọc', fs.existsSync(path.join(MIRROR, '.git')) === false)
const listed = await listRecords()
check('đọc được record từ mirror', listed.length === 1 && listed[0].id === 'mem_20261013_0001', JSON.stringify(listed.map((r) => r.id)))

await assert.rejects(() => writeRecordAndCommit({ id: 'mem_20261013_9999' }, 'thử ghi'), /chỉ-đọc/u)
check('ghi record bị từ chối', fs.existsSync(path.join(MIRROR, 'records', 'mem_20261013_9999.md')) === false)
await assert.rejects(() => deleteRecordFile('mem_20261013_0001', 'thử xoá'), /chỉ-đọc/u)
check('record vẫn còn sau khi thử xoá', fs.existsSync(path.join(MIRROR, 'records', 'mem_20261013_0001.md')))
await assert.rejects(() => git(['status']), /chỉ-đọc/u)
await assert.rejects(() => gitCommit('thử commit'), /chỉ-đọc/u)
check('git bị chặn ở chế độ chỉ-đọc', true)

// 2. Chế độ ghi bình thường vẫn nguyên vẹn (đây là đường của VPS).
const WRITABLE = path.join(WORK, 'memory-write')
fs.mkdirSync(WRITABLE, { recursive: true })
configureMemory({ repoPath: WRITABLE, readOnly: false })
check('isReadOnly() = false', isReadOnly() === false)
check('REPO đã đổi sang repo ghi được', REPO === WRITABLE, REPO)
await ensureRepo()
check('ensureRepo() khởi tạo .git ở chế độ ghi', fs.existsSync(path.join(WRITABLE, '.git')))
await writeRecordAndCommit(
  { id: 'mem_20261013_0001', type: 'fact', scope: 'self', statement: 'thử', confidence: 0.5, observed_at: new Date().toISOString(), status: 'active', supersedes: [], superseded_by: null, disputes_with: [], links: [], tags: [], source_hint: '', body: '' },
  'test: record thử',
)
check('ghi record ở chế độ ghi thành công', fs.existsSync(path.join(WRITABLE, 'records', 'mem_20261013_0001.md')))
const log = await git(['log', '--oneline'])
check('đã commit record', /test: record thử/u.test(log), log.trim())

// 3. Đổi lại mặc định để không ảnh hưởng gì khác (an toàn trong tiến trình test).
configureMemory({ readOnly: false })
check('trả về trạng thái mặc định', isReadOnly() === false)

assert.ok(passed > 0)
console.log(`\nKẾT QUẢ: ${passed} OK / ${failed} FAIL\n(thư mục test: ${WORK})`)
process.exit(failed === 0 ? 0 : 1)
