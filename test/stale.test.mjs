/**
 * Test CHÍNH SÁCH FACT LỖI THỜI (anh duyệt 12/11, UPGRADE-DESIGN §7.3) — autoSupersedeStale.
 * Chạy trong DSH_HOME tạm + repo tạm + DSH_SYNC_REPO tạm (KHÔNG đụng dữ liệu thật).
 * Embed mock offline có cosine điều khiển được; ngày tháng TƯƠNG ĐỐI theo lúc chạy
 * để decay không trôi khi test chạy ngày khác.
 *
 * Cô lập hàm cần test: sweepDuplicates (bước 2b của consolidate) gộp cặp trùng kỹ
 * thuật KHÔNG ghim/không cạnh trước — nên các cặp kỹ thuật ở đây GHIM BẢN MỚI
 * (sweepDuplicates bỏ qua 'có bản ghim', bản cũ không ghim vẫn bị autoSupersedeStale
 * supersede). Cặp ký ức người thì sweepDuplicates vốn luôn bỏ qua.
 *
 *   node test/stale.test.mjs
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

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-stale-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'
// outbox.js đọc DSH_SYNC_REPO lúc import — trỏ tạm TRƯỚC khi import tools.js.
process.env.DSH_SYNC_REPO = path.join(HOME, 'sync-repo')
delete process.env.DSH_MEMORY_AUTOCAP
delete process.env.DSH_MEMORY_AUTOCAP_DISTILL

const { configureMemory, ensureRepo, listRecords, readRecord, git, OPS } = await import('../lib/store.js')
const { createIndexer } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')

configureMemory({ repoPath: REPO, readOnly: false })
await ensureRepo()

/** ── Embed mock: mỗi kịch bản một phân không gian riêng, cosine điều khiển được ── */
const DIM = 16
const e = (i) => { const v = Array(DIM).fill(0); v[i] = 1; return v }
const mix = (c, i) => { const v = Array(DIM).fill(0); v[i] = c; v[i + 1] = Math.sqrt(1 - c * c); return v }
function hashVec (s) {
  let h = 2166136261
  for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) }
  const v = []
  for (let i = 0; i < DIM; i += 1) { h = Math.imul(h ^ (h >>> 13), 1274126177); v.push(((h >>> 8) & 255) / 255 - 0.5) }
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1
  return v.map((x) => x / n)
}
function vecFor (t) {
  const s = String(t).toLowerCase()
  if (s.includes('cà phê đen')) return mix(0.88, 2) // cos 0.88 với e(2) — TRONG [0.87, 0.9): người giữ, kỹ thuật supersede
  if (s.includes('cà phê')) return e(2)
  if (s.includes('trà đào ít')) return mix(0.95, 4) // cos 0.95 ≥ 0.9 — người được supersede
  if (s.includes('trà đào')) return e(4)
  if (s.includes('máy chủ mới')) return mix(0.88, 6)
  if (s.includes('máy chủ cũ')) return e(6)
  if (s.includes('alpha')) return e(0)
  if (s.includes('dell')) return e(8)
  if (s.includes('cơ sở dữ liệu')) return e(9)
  if (s.includes('mạng')) return e(10)
  if (s.includes('toà nhà trung tâm')) return e(11)
  if (s.includes('đà lạt')) return e(1)
  if (s.includes('máy lạnh')) return e(12)
  return hashVec(s)
}
const cos = (a, b) => { let d = 0; let na = 0; let nb = 0; for (let i = 0; i < a.length; i += 1) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] } return d / (Math.sqrt(na) * Math.sqrt(nb)) }
const embedMock = { embed: async (texts) => texts.map(vecFor), rerank: async () => { throw new Error('offline') } }
const indexer = createIndexer(embedMock)
const tools = createMemoryTools({}, indexer, embedMock)

/** ── Ngày TƯƠNG ĐỐI (decay ổn định bất kể ngày chạy) ── */
const NOW = Date.now()
const DAY = 86400000
const iso = (ms) => new Date(ms).toISOString()
const OLD = iso(NOW - 300 * DAY)  // ~10 tháng idle → fact decay −0.45 (sàn 0.25)
const OLD2 = iso(NOW - 280 * DAY)
const MID = iso(NOW - 150 * DAY)  // ~5 tháng idle → fact decay −0.20
const NEW2 = iso(NOW - 40 * DAY)
const NEW = iso(NOW - 1 * DAY)    // chưa decay
const YESTERDAY = iso(NOW - DAY)
const FUTURE = iso(NOW + 200 * DAY)

/** Ghi record thẳng ra file (kiểm soát observed_at/expires_at/pinned/links — capture không lùi ngày được). */
function mk (id, o) {
  const lines = [
    `id: ${id}`, `type: ${o.type ?? 'fact'}`, `scope: ${o.scope ?? 'self'}`,
    `statement: ${JSON.stringify(o.statement)}`, `confidence: ${o.confidence ?? 0.5}`,
    `observed_at: ${o.observed_at}`, `status: ${o.status ?? 'active'}`
  ]
  if (o.expires_at !== undefined) lines.push(`expires_at: ${JSON.stringify(o.expires_at)}`)
  if (o.pinned) lines.push('pinned: true')
  if (Array.isArray(o.links) && o.links.length > 0) {
    lines.push('links:')
    for (const l of o.links) lines.push(`  - {to: ${l.to}, kind: ${l.kind}}`)
  }
  fs.writeFileSync(path.join(REPO, 'records', `${id}.md`), '---\n' + lines.join('\n') + '\n---\n\nthân test\n')
}

/** ── Seed ── */
// hết hạn
mk('mem_20261101_0001', { statement: 'Anh sẽ gửi báo cáo quý cho đối tác trước hạn', type: 'commitment', observed_at: NEW, expires_at: YESTERDAY })
mk('mem_20261101_0002', { statement: 'Máy đo nhiệt độ phòng khách hiển thị 25 độ', observed_at: NEW, confidence: 0.9, pinned: true, expires_at: YESTERDAY })
mk('mem_20261101_0003', { statement: 'Hạn nộp hồ sơ thầu năm sau vẫn còn xa', observed_at: NEW, expires_at: FUTURE })
mk('mem_20261101_0004', { statement: 'Record có trường hạn gõ tay sai định dạng', observed_at: NEW, expires_at: 'không-phải-ngày' })
// fold trùng khít — kỹ thuật (bản mới ghim để sweepDuplicates nhường việc cho autoSupersedeStale)
mk('mem_20260101_0011', { statement: 'Cấu hình alpha của hệ thống là bản 1.0', observed_at: OLD })
mk('mem_20261101_0012', { statement: 'cấu hình alpha của hệ thống là bản 1.0', observed_at: NEW, confidence: 0.9, pinned: true })
// fold trùng khít — CHỈ fold cứu (vector hai bên gần trực giao, có tiền đề kiểm tra)
mk('mem_20260101_0013', { statement: 'Anh đi Đà Lạt công tác tháng trước', observed_at: OLD })
mk('mem_20261101_0014', { statement: 'anh di da lat cong tac thang truoc', observed_at: NEW, confidence: 0.9, pinned: true })
// cosine 0.88 ≥ SWEEP_THRESHOLD — kỹ thuật
mk('mem_20260101_0021', { statement: 'Máy chủ cũ chạy bản vá 1.0 của hệ thống', scope: 'knowledge/ha-tang', observed_at: OLD })
mk('mem_20261101_0022', { statement: 'Máy chủ mới chạy bản vá 1.1 của hệ thống', scope: 'knowledge/ha-tang', observed_at: NEW, confidence: 0.9, pinned: true })
// ký ức người cosine 0.88 ∈ [0.87, 0.9) → PHẢI giữ
mk('mem_20260101_0031', { statement: 'Anh Minh thích uống cà phê sữa đá', type: 'preference', observed_at: OLD, confidence: 0.9 })
mk('mem_20261101_0032', { statement: 'Anh Minh khoái uống cà phê đen đá', type: 'preference', observed_at: NEW, confidence: 0.9 })
// ký ức người cosine 0.95 ≥ 0.9 + mới hơn + không ghim → supersede
mk('mem_20260201_0033', { statement: 'Anh Minh thích trà đào cam sả', type: 'preference', scope: 'life/so-thich', observed_at: OLD2, confidence: 0.7 })
mk('mem_20261101_0034', { statement: 'Anh Minh thích trà đào ít ngọt', type: 'preference', scope: 'life/so-thich', observed_at: NEW, confidence: 0.7 })
// ký ức người fold trùng khít + mới hơn + không ghim → supersede
mk('mem_20260201_0035', { statement: 'Anh Minh thích xem phim tài liệu về chiến tranh', type: 'preference', scope: 'life/so-thich', observed_at: OLD2, confidence: 0.7 })
mk('mem_20261001_0036', { statement: 'anh minh thích xem phim tài liệu về chiến tranh', type: 'preference', scope: 'life/so-thich', observed_at: NEW2, confidence: 0.7 })
// bản cũ GHIM → không bao giờ tự supersede
mk('mem_20260101_0041', { statement: 'Anh Minh dùng laptop Dell XPS 15 RAM 32GB', observed_at: OLD, confidence: 0.9, pinned: true })
mk('mem_20261101_0042', { statement: 'Anh Minh dùng laptop Dell XPS 15 RAM 32GB', observed_at: NEW, confidence: 0.9 })
// contradicts → giữ cả hai (mâu thuẫn cần phán đoán, không phải thay thế)
mk('mem_20260101_0051', { statement: 'Dự án dùng cơ sở dữ liệu PostgreSQL', scope: 'project/acme', observed_at: OLD })
mk('mem_20261101_0052', { statement: 'Dự án dùng cơ sở dữ liệu MySQL', scope: 'project/acme', observed_at: NEW, links: [{ to: 'mem_20260101_0051', kind: 'contradicts' }] })
// bản mới confidence THẤP hơn bản cũ → giữ (0.2 < cả sàn decay 0.25 của bản cũ,
// nên chạy consolidate lần 2 bản cũ decay xuống sàn vẫn KHÔNG bị supersede)
mk('mem_20260101_0061', { statement: 'Tốc độ mạng văn phòng là 100Mbps', scope: 'knowledge/mang', observed_at: OLD, confidence: 0.9 })
mk('mem_20261101_0062', { statement: 'tốc độ mạng văn phòng là 100mbps', scope: 'knowledge/mang', observed_at: NEW, confidence: 0.2, pinned: true })
// ba bản trùng: cũ A, giữa B (ghim), mới nhất C (ghim) → A trỏ THẲNG về C, không chuỗi
mk('mem_20260101_0071', { statement: 'Văn phòng Acme ở tầng 3 toà nhà trung tâm', observed_at: OLD })
mk('mem_20260601_0072', { statement: 'văn phòng Acme ở tầng 3 toà nhà trung tâm', observed_at: MID, pinned: true })
mk('mem_20261101_0073', { statement: 'VĂN PHÒNG Acme Ở TẦNG 3 TOÀ NHÀ TRUNG TÂM', observed_at: NEW, confidence: 0.9, pinned: true })
// observed_at BẰNG NHAU → không "mới hơn rõ" → giữ cả hai
mk('mem_20261101_0081', { statement: 'Văn phòng làm việc có máy lạnh mới', observed_at: NEW })
mk('mem_20261101_0082', { statement: 'văn phòng làm việc có máy lạnh mới', observed_at: NEW, pinned: true })
// fact đơn lẻ cũ + preference đơn lẻ cũ → GIỮ (decay hạ confidence, không supersede)
mk('mem_20250101_0091', { statement: 'Sự kiện đo đạc một lần ở nhà máy: nhiệt độ 25 độ', observed_at: OLD, confidence: 0.9 })
mk('mem_20250101_0092', { statement: 'Anh Minh thích đi bộ buổi sáng quanh hồ', type: 'preference', observed_at: OLD, confidence: 0.9 })

/** ── 0. tiền đề vector (để hỏng thì biết do mock, không do chính sách) ── */
console.log('\n── 0. tiền đề embed mock ──')
const vF3 = vecFor('Anh đi Đà Lạt công tác tháng trước\nthân test')
const vF4 = vecFor('anh di da lat cong tac thang truoc\nthân test')
check('cặp fold-only Đà Lạt: cosine THẤP (<0.87) — chỉ fold cứu được', Math.abs(cos(vF3, vF4)) < 0.87, cos(vF3, vF4).toFixed(3))
check('cặp máy chủ: cosine đúng 0.88 (≥ ngưỡng chung 0.87, < ngưỡng người 0.9)', Math.abs(cos(vecFor('máy chủ cũ'), vecFor('máy chủ mới')) - 0.88) < 1e-9)
check('cặp trà đào: cosine đúng 0.95 (≥ ngưỡng người 0.9)', Math.abs(cos(vecFor('trà đào'), vecFor('trà đào ít')) - 0.95) < 1e-9)

await indexer.rebuild(await listRecords())
const cons = await tools.consolidate({})
const byId = Object.fromEntries((await listRecords()).map((r) => [r.id, r]))
const stale = cons.sweep_report?.stale ?? {}
const supIds = (stale.superseded ?? []).map((x) => x.id)
const expIds = (stale.expired ?? []).map((x) => x.id)
const keptIds = (stale.kept ?? []).map((x) => x.id)
const keptWhy = (id) => String((stale.kept ?? []).find((k) => k.id === id)?.why ?? '')

/** ── 1. HẾT HẠN RÕ ── */
console.log('\n── 1. hết hạn theo expires_at ──')
check('expires_at đã qua → expired', byId.mem_20261101_0001?.status === 'expired', byId.mem_20261101_0001?.status)
check('hết hạn vẫn GIỮ file (không xoá cứng)', fs.existsSync(path.join(REPO, 'records', 'mem_20261101_0001.md')))
check('record GHIM hết hạn → GIỮ active (ghim miễn MỌI dọn tự động, kể cả hết hạn)', byId.mem_20261101_0002?.status === 'active', byId.mem_20261101_0002?.status)
check('expires_at CHƯA qua → giữ active', byId.mem_20261101_0003?.status === 'active', byId.mem_20261101_0003?.status)
check('expires_at rác (không parse được) → giữ active', byId.mem_20261101_0004?.status === 'active', byId.mem_20261101_0004?.status)
check('report stale.expired đúng 1 id (bản ghim được miễn hết hạn)', expIds.length === 1 && expIds.includes('mem_20261101_0001') && !expIds.includes('mem_20261101_0002'), JSON.stringify(expIds))
const gitExp = await git(['log', '--format=%s', '--', 'records/mem_20261101_0001.md'])
check('git ghi vết hết hạn (mem: sweep expired)', gitExp.includes('mem: sweep expired mem_20261101_0001'), gitExp.trim())

/** ── 2. fold trùng khít (kỹ thuật) ── */
console.log('\n── 2. fold trùng khít → supersede bản cũ ──')
check('bản cũ superseded + superseded_by đúng bản mới', byId.mem_20260101_0011?.status === 'superseded' && byId.mem_20260101_0011?.superseded_by === 'mem_20261101_0012', JSON.stringify({ st: byId.mem_20260101_0011?.status, by: byId.mem_20260101_0011?.superseded_by }))
check('superseded_by là VÔ HƯỚNG (không phải mảng — hỏng file)', typeof byId.mem_20260101_0011?.superseded_by === 'string')
check('report ghi via=fold', (stale.superseded ?? []).find((x) => x.id === 'mem_20260101_0011')?.via === 'fold')
check('bản mới giữ active', byId.mem_20261101_0012?.status === 'active')
check('cặp CHỈ fold cứu (vector trực giao) vẫn supersede', byId.mem_20260101_0013?.status === 'superseded' && byId.mem_20260101_0013?.superseded_by === 'mem_20261101_0014', JSON.stringify({ st: byId.mem_20260101_0013?.status, by: byId.mem_20260101_0013?.superseded_by }))
check('cả hai file còn trong git (khôi phục được)', fs.existsSync(path.join(REPO, 'records', 'mem_20260101_0011.md')) && (await git(['ls-files', 'records/'])).includes('records/mem_20260101_0011.md') && (await git(['ls-files', 'records/'])).includes('records/mem_20261101_0012.md'))
const gitSup = await git(['log', '--format=%s', '--', 'records/mem_20260101_0011.md'])
check('git ghi vết supersede (mem: sweep stale)', gitSup.includes('mem: sweep stale mem_20260101_0011 -> mem_20261101_0012'), gitSup.trim())

/** ── 3. cosine ≥ ngưỡng chung (kỹ thuật) ── */
console.log('\n── 3. cosine 0.88 ≥ 0.87 (kỹ thuật) ──')
check('cặp cosine 0.88 kỹ thuật → supersede bản cũ', byId.mem_20260101_0021?.status === 'superseded' && byId.mem_20260101_0021?.superseded_by === 'mem_20261101_0022', JSON.stringify({ st: byId.mem_20260101_0021?.status, by: byId.mem_20260101_0021?.superseded_by }))
check('report ghi via=cosine similarity=0.88', (stale.superseded ?? []).find((x) => x.id === 'mem_20260101_0021')?.via === 'cosine' && (stale.superseded ?? []).find((x) => x.id === 'mem_20260101_0021')?.similarity === 0.88)

/** ── 4. ký ức người ── */
console.log('\n── 4. hàng rào ký ức người ──')
check('người cosine 0.88 (<0.9, fold khác) → GIỮ active', byId.mem_20260101_0031?.status === 'active', byId.mem_20260101_0031?.status)
check('người cosine thấp được kept kèm lý do', keptIds.includes('mem_20260101_0031') && keptWhy('mem_20260101_0031').includes('ký ức người'), keptWhy('mem_20260101_0031'))
check('người cosine 0.95 (≥0.9) + mới hơn + không ghim → supersede', byId.mem_20260201_0033?.status === 'superseded' && byId.mem_20260201_0033?.superseded_by === 'mem_20261101_0034', JSON.stringify({ st: byId.mem_20260201_0033?.status, by: byId.mem_20260201_0033?.superseded_by }))
check('người fold trùng khít + mới hơn + không ghim → supersede', byId.mem_20260201_0035?.status === 'superseded' && byId.mem_20260201_0035?.superseded_by === 'mem_20261001_0036', JSON.stringify({ st: byId.mem_20260201_0035?.status, by: byId.mem_20260201_0035?.superseded_by }))
check('preference đơn lẻ cũ KHÔNG bị supersede/decay (chỉ vì cũ thì giữ)', byId.mem_20250101_0092?.status === 'active' && byId.mem_20250101_0092?.confidence === 0.9 && !supIds.includes('mem_20250101_0092'), JSON.stringify({ st: byId.mem_20250101_0092?.status, c: byId.mem_20250101_0092?.confidence }))

/** ── 5. bản cũ ghim ── */
console.log('\n── 5. bản cũ GHIM ──')
check('bản cũ ghim + có bản thay thế rõ → GIỮ', byId.mem_20260101_0041?.status === 'active' && !supIds.includes('mem_20260101_0041'), byId.mem_20260101_0041?.status)
check('kept kèm lý do ghim', keptIds.includes('mem_20260101_0041') && /ghim/i.test(keptWhy('mem_20260101_0041')), keptWhy('mem_20260101_0041'))

/** ── 6. fact đơn lẻ cũ ── */
console.log('\n── 6. fact đơn lẻ cũ ──')
check('fact cũ đơn lẻ → GIỮ active (decay đã hạ confidence)', byId.mem_20250101_0091?.status === 'active' && byId.mem_20250101_0091?.confidence < 0.9 && !supIds.includes('mem_20250101_0091') && !expIds.includes('mem_20250101_0091'), JSON.stringify({ st: byId.mem_20250101_0091?.status, c: byId.mem_20250101_0091?.confidence }))

/** ── 7. contradicts ── */
console.log('\n── 7. cạnh contradicts ──')
check('cặp contradicts cosine 1.0 → GIỮ cả hai (không tự phán đúng/sai)', byId.mem_20260101_0051?.status === 'active' && byId.mem_20261101_0052?.status === 'active', JSON.stringify({ a: byId.mem_20260101_0051?.status, b: byId.mem_20261101_0052?.status }))
check('kept kèm lý do contradicts', keptIds.includes('mem_20260101_0051') && keptWhy('mem_20260101_0051').includes('contradicts'), keptWhy('mem_20260101_0051'))

/** ── 8. confidence bản mới thấp hơn ── */
console.log('\n── 8. bản mới confidence thấp hơn ──')
check('bản mới confidence 0.2 < bản cũ 0.45 (sau decay) → GIỮ bản cũ', byId.mem_20260101_0061?.status === 'active' && !supIds.includes('mem_20260101_0061'), JSON.stringify({ st: byId.mem_20260101_0061?.status, c: byId.mem_20260101_0061?.confidence }))
check('kept kèm lý do confidence', keptIds.includes('mem_20260101_0061') && keptWhy('mem_20260101_0061').includes('confidence'), keptWhy('mem_20260101_0061'))

/** ── 9. chọn bản thay thế mới nhất + mỗi record 1 lần ── */
console.log('\n── 9. chọn mới nhất, không chuỗi ──')
check('3 bản trùng: cũ nhất trỏ THẲNG về mới nhất (không qua bản giữa)', byId.mem_20260101_0071?.status === 'superseded' && byId.mem_20260101_0071?.superseded_by === 'mem_20261101_0073', JSON.stringify({ st: byId.mem_20260101_0071?.status, by: byId.mem_20260101_0071?.superseded_by }))
check('bản giữa GHIM → giữ active', byId.mem_20260601_0072?.status === 'active' && keptIds.includes('mem_20260601_0072'))
check('bản mới nhất giữ active', byId.mem_20261101_0073?.status === 'active')
check('observed_at BẰNG nhau → giữ cả hai (không mới hơn rõ)', byId.mem_20261101_0081?.status === 'active' && byId.mem_20261101_0082?.status === 'active')
check('tổng superseded đúng 6 (không làm trùng việc sweepDuplicates)', supIds.length === 6, JSON.stringify(supIds))
check('sweepDuplicates không gộp nhầm cặp nào của test (merged=0)', (cons.sweep_report?.merged ?? []).length === 0, JSON.stringify(cons.sweep_report?.merged ?? []))

/** ── 10. report + log + index + digest ── */
console.log('\n── 10. report/log/index/digest ──')
check('sweep_report.stale đủ 3 mảng {expired, superseded, kept}', Array.isArray(stale.expired) && Array.isArray(stale.superseded) && Array.isArray(stale.kept))
check('kept đúng 5 (người/ghim×2/confidence/contradicts)', keptIds.length === 5, JSON.stringify(keptIds))
check('summary một câu có hết hạn + thay thế', String(cons.sweep_report?.summary ?? '').includes('hết hạn 1') && String(cons.sweep_report?.summary ?? '').includes('thay thế 6'), cons.sweep_report?.summary)
const consLog = fs.readFileSync(path.join(OPS, 'consolidation.log'), 'utf8').split('\n').filter(Boolean).pop() ?? ''
check('consolidation.log có cột expired=1 superseded=6', consLog.includes('expired=1') && consLog.includes('superseded=6'), consLog)
const sweepLog = fs.readFileSync(path.join(REPO, 'dọn-dẹp.log'), 'utf8')
check('dọn-dẹp.log ghi header fact lỗi thời', sweepLog.includes('fact lỗi thời tự xử: expired=1 superseded=6 giu=5'), sweepLog.split('\n')[0])
check('dọn-dẹp.log ghi hành động expired kèm id', sweepLog.includes('stale expired mem_20261101_0001'))
check('dọn-dẹp.log ghi hành động supersede kèm cặp id + lý do', sweepLog.includes('stale supersede mem_20260101_0011 -> mem_20261101_0012 (fold 1)'))
check('dọn-dẹp.log ghi hành động giữ kèm lý do', sweepLog.includes('stale giu mem_20260101_0041'))
check('index cập nhật status superseded/expired', indexer.getMeta('mem_20260101_0011')?.status === 'superseded' && indexer.getMeta('mem_20261101_0001')?.status === 'expired')
check('index active không còn record đã supersede/expired', !indexer.listMeta({}).some((m) => m.id === 'mem_20260101_0011' || m.id === 'mem_20261101_0001'))
const digest = fs.readFileSync(path.join(REPO, 'MEMORY.md'), 'utf8')
check('digest không còn statement đã hết hạn', !digest.includes('Anh sẽ gửi báo cáo quý cho đối tác trước hạn'))

/** ── 11. chạy lại lần 2: không supersede/expired lần nữa (decay vẫn chạy — đúng hành vi cũ) ── */
console.log('\n── 11. idempotent ──')
const sweepCommits = async () => (await git(['log', '--format=%s'])).split('\n').filter((s) => s.startsWith('mem: sweep stale') || s.startsWith('mem: sweep expired')).length
const sweepCommitsBefore = await sweepCommits()
const supLinesBefore = sweepLog.split('\n').filter((l) => l.includes('stale supersede')).length
const expLinesBefore = sweepLog.split('\n').filter((l) => l.includes('stale expired')).length
const cons2 = await tools.consolidate({})
const stale2 = cons2.sweep_report?.stale ?? {}
check('lần 2: không expired/superseded thêm', (stale2.expired ?? []).length === 0 && (stale2.superseded ?? []).length === 0, JSON.stringify({ e: stale2.expired, s: stale2.superseded }))
check('lần 2: không commit sweep stale/expired mới', (await sweepCommits()) === sweepCommitsBefore)
const sweepLog2 = fs.readFileSync(path.join(REPO, 'dọn-dẹp.log'), 'utf8')
check('lần 2: log không thêm dòng supersede/expired', sweepLog2.split('\n').filter((l) => l.includes('stale supersede')).length === supLinesBefore && sweepLog2.split('\n').filter((l) => l.includes('stale expired')).length === expLinesBefore)

/** ── 12. search chỉ trả active ── */
console.log('\n── 12. search hết lẫn ──')
const sr = await tools.search({ query: 'alpha' })
check('search không trả bản đã supersede', sr.hits.some((h) => h.id === 'mem_20261101_0012') && !sr.hits.some((h) => h.id === 'mem_20260101_0011'), JSON.stringify(sr.hits.map((h) => h.id)))

/** ── 13. readOnly chặn ghi ── */
console.log('\n── 13. readOnly ──')
mk('mem_20261112_0099', { statement: 'Record hết hạn dùng để thử khóa chỉ đọc', observed_at: NEW, expires_at: YESTERDAY })
const roFile = path.join(REPO, 'records', 'mem_20261112_0099.md')
const roFileBefore = fs.readFileSync(roFile, 'utf8')
const roLogBefore = fs.readFileSync(path.join(REPO, 'dọn-dẹp.log'), 'utf8')
configureMemory({ repoPath: REPO, readOnly: true })
await assert.rejects(tools.consolidate({}), /chỉ-đọc/u)
check('readOnly: consolidate bị chặn (throw chỉ-đọc)', true)
const roRec = await readRecord('mem_20261112_0099')
check('readOnly: record hết hạn KHÔNG bị đổi status', roRec?.status === 'active', roRec?.status)
check('readOnly: file record nguyên vẹn', fs.readFileSync(roFile, 'utf8') === roFileBefore)
check('readOnly: dọn-dẹp.log không ghi thêm', fs.readFileSync(path.join(REPO, 'dọn-dẹp.log'), 'utf8') === roLogBefore)
configureMemory({ repoPath: REPO, readOnly: false })

console.log(`\nKẾT QUẢ stale: ${passed} OK / ${failed} FAIL`)
console.log(`(thư mục test: ${HOME})`)
if (failed > 0) process.exitCode = 1