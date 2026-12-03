/**
 * test/cost-contract.mjs — 15/11 (nhóm 2 Omnigraph):
 *  1. Cost contract: bảng golden test/cost_table.json — số lần gọi records(),
 *     cờ rebuilt/verified cho từng kịch bản ensureIndexFresh. Đổi hành vi phải
 *     cập nhật golden (kỷ luật cost_table.txt của Omnigraph).
 *  2. Verify mode (DSH_MEMORY_INDEX_VERIFY=1): index hỏng NỘI DUNG dù đúng số
 *     record vẫn bị phát hiện và tự dựng lại.
 *  3. Atomic snapshot: vectors ghi tmp+rename (khoá regression bằng source),
 *     không còn file .tmp rơi rớt sau rebuild; rebuild nằm trong transaction.
 *
 * Chạy trong DSH_HOME tạm — KHÔNG đụng dữ liệu thật.
 *   node test/cost-contract.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) }
  else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

const here = path.dirname(fileURLToPath(import.meta.url))
const golden = JSON.parse(fs.readFileSync(path.join(here, 'cost_table.json'), 'utf8'))

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-cost-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory-mirror')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })
const record = (id, statement) =>
  `---\nid: ${id}\ntype: fact\nscope: self\nstatus: active\nconfidence: 0.8\nstatement: ${statement}\n---\n\nthân\n`
for (const [i, s] of ['một', 'hai', 'ba'].entries()) {
  fs.writeFileSync(path.join(REPO, 'records', `mem_20261115_000${i + 1}.md`), record(`mem_20261115_000${i + 1}`, s))
}
process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '1'
delete process.env.DSH_MEMORY_INDEX_VERIFY

const { createIndexer, ensureIndexFresh } = await import('../lib/indexer.js')
const { configureMemory, listRecords } = await import('../lib/store.js')
configureMemory({ repoPath: REPO, readOnly: true })
const indexer = createIndexer({ embed: async () => undefined, rerank: async () => undefined })

let recordsCalls = 0
const deps = { records: () => { recordsCalls += 1; return listRecords() }, logger: () => {} }

// ── 1. fresh + unchanged: đúng số đếm golden ────────────────────────────────
recordsCalls = 0
const first = await ensureIndexFresh(indexer, deps)
check('fresh: rebuilt=1, indexed=3', first.rebuilt === true && first.indexed === 3, JSON.stringify(first))
check(`cost: records() gọi đúng ${golden.ensureFresh.recordsCalls} lần`, recordsCalls === golden.ensureFresh.recordsCalls, String(recordsCalls))
recordsCalls = 0
const second = await ensureIndexFresh(indexer, deps)
check('unchanged: rebuilt=0', second.rebuilt === false, JSON.stringify(second))
check('cost: unchanged vẫn chỉ 1 lần records()', recordsCalls === golden.ensureFresh.recordsCalls, String(recordsCalls))
check('cost: rebuild indexed đúng 1 lần/record', first.indexed === 3 * golden.rebuildIndexedPerRecord, String(first.indexed))

// ── 2. verify mode ──────────────────────────────────────────────────────────
process.env.DSH_MEMORY_INDEX_VERIFY = '1'
const vOk = await ensureIndexFresh(indexer, deps)
check('verify unchanged: verified=1, rebuilt=0', vOk.verified === true && vOk.rebuilt === false, JSON.stringify(vOk))
check('cost: verifyUnchanged khớp golden', Number(vOk.rebuilt) === golden.verifyUnchanged.rebuilt && Number(vOk.verified) === golden.verifyUnchanged.verified)
// Phá NỘI DUNG index (số record vẫn đúng) — chỉ verify mode mới bắt được.
const db = new DatabaseSync(indexer.dbPath)
db.prepare("UPDATE meta SET statement = 'SAI LỆCH' WHERE id = 'mem_20261115_0001'").run()
db.close()
const vBad = await ensureIndexFresh(indexer, deps)
check('verify corrupt: phát hiện lệch nội dung → rebuild', vBad.rebuilt === true && vBad.mismatch === true, JSON.stringify(vBad))
check('cost: verifyCorrupt khớp golden', Number(vBad.rebuilt) === golden.verifyCorrupt.rebuilt && Number(vBad.mismatch) === golden.verifyCorrupt.mismatch)
const healed = indexer.listMeta({ include_inactive: true }).find((r) => r.id === 'mem_20261115_0001')
check('verify corrupt: self-heal đúng nội dung gốc', healed?.statement === 'một', healed?.statement)
// Tắt verify → hành vi cũ (chỉ so số record, không bắt lệch nội dung).
delete process.env.DSH_MEMORY_INDEX_VERIFY
const db2 = new DatabaseSync(indexer.dbPath)
db2.prepare("UPDATE meta SET statement = 'SAI LỆCH 2' WHERE id = 'mem_20261115_0002'").run()
db2.close()
const noVerify = await ensureIndexFresh(indexer, deps)
check('verify TẮT: giữ hành vi cũ (không rebuild khi đúng số)', noVerify.rebuilt === false && noVerify.verified === undefined, JSON.stringify(noVerify))
await indexer.rebuild(await listRecords()) // dọn lại cho sạch

// ── 3. atomic snapshot: tmp+rename, không .tmp rơi rớt ──────────────────────
const src = fs.readFileSync(path.join(here, '..', 'lib', 'indexer.js'), 'utf8')
check('atomic: vectors ghi tmp rồi renameSync (khoá regression)', /fs\.writeFileSync\(tmp,/.test(src) && /fs\.renameSync\(tmp, VEC_PATH\)/.test(src))
check('atomic: rebuild trong transaction BEGIN/COMMIT/ROLLBACK', /BEGIN IMMEDIATE/.test(src) && /ROLLBACK/.test(src))
const t0 = performance.now()
await indexer.rebuild(await listRecords())
const dt = performance.now() - t0
check(`cost: rebuild 3 record < ${golden.rebuildBudgetMs}ms`, dt < golden.rebuildBudgetMs, `${dt.toFixed(1)}ms`)
const stray = fs.readdirSync(path.join(HOME, 'storages')).filter((f) => f.endsWith('.tmp'))
check('atomic: không file .tmp rơi rớt sau rebuild', stray.length === 0, JSON.stringify(stray))

fs.rmSync(HOME, { recursive: true, force: true })
console.log(`\nKẾT QUẢ cost-contract: ${passed} OK / ${failed} FAIL`)
process.exit(failed === 0 ? 0 : 1)