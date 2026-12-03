/**
 * Test 3 tính năng thêm 13/11 (đợt 2):
 *   A. auto_resource — memory_ingest_file: file văn bản / PDF / ảnh → resource trong repo
 *      + chunk theo dòng vào index + search trả LINE-RANGE + memory_read_resource.
 *   B. Record đa phương tiện — capture({media:[{path,caption}]}) + caption vào FTS.
 *   C. sessionBrief — brief đầu phiên (hạn chót, ký ức mới, cảnh báo mâu thuẫn, ≤600 ký tự).
 *
 * Chạy trong DSH_HOME tạm + repo tạm; embed/rerank offline. KHÔNG đụng dữ liệu thật.
 *
 *   node test/ingest.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-ingest-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'

const store = await import('../lib/store.js')
const { createIndexer, ensureIndexFresh } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')

store.configureMemory({ repoPath: REPO, readOnly: false })
await store.ensureRepo()
const offline = { embed: async () => { throw new Error('offline') }, rerank: async () => { throw new Error('offline') } }
const indexer = createIndexer(offline)
const impl = createMemoryTools({}, indexer, offline, {})

const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-ingest-files-'))

/** File văn bản 120 dòng, có một dòng "đinh" ở dòng 91 để kiểm line-range. */
const txtLines = Array.from({ length: 120 }, (_, i) => `dòng ${i + 1}: nội dung thường`)
txtLines[90] = 'dòng 91: KIM CHỈ MAY ÁO khoác gió mã hàng TECH-2026'
const TXT = path.join(FILES, 'hop-dong.txt')
fs.writeFileSync(TXT, txtLines.join('\n') + '\n')

/** PDF tối giản tự sinh (không cần thư viện) — pdftotext đọc được. */
function makePdf (file, lines) {
  const content = 'BT /F1 12 Tf 72 720 Td 14 TL\n' + lines.map((l) => `(${l}) Tj T*\n`).join('') + 'ET'
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  fs.writeFileSync(file, out)
}
const PDF = path.join(FILES, 'toa-hang.pdf')
makePdf(PDF, ['Purchase order 2026', 'Buyer: Acme sewing', 'Item techpack jacket 1200 pcs'])

/** PNG 1x1 tối giản. */
const PNG = path.join(FILES, 'toa-hang.png')
fs.writeFileSync(PNG, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64'))

console.log('\n── A1. nuốt file văn bản')
const ing = await impl.ingestFile({ path: TXT, title: 'Hợp đồng may TECH-2026', scope: 'project/acme', tags: ['hop-dong', 'techpack'] })
check('trả về record + resource', typeof ing.record?.id === 'string' && typeof ing.resource?.id === 'string', JSON.stringify(ing).slice(0, 200))
check('resource id đúng khuôn res_YYYYMMDD_NNNN', /^res_\d{8}_\d{4}$/.test(ing.resource.id), ing.resource.id)
check('resource ghi 120 dòng (khớp file)', ing.resource.lines === 120, String(ing.resource.lines))
check('file resource tồn tại trong repo', fs.existsSync(path.join(REPO, ing.resource.path)), ing.resource.path)
check('record trỏ tới resource', ing.record.resource?.id === ing.resource.id, JSON.stringify(ing.record.resource))
check('record mang đúng scope + tags', ing.record.scope === 'project/acme' && ing.record.tags.includes('techpack'), JSON.stringify(ing.record))
check('chunk theo dòng: 120 dòng → 3 chunk (40/chunk)', ing.resource.chunks === 3, String(ing.resource.chunks))

console.log('\n── A2. tìm trong tài liệu trả LINE-RANGE, không nhồi cả file')
const found = await impl.search({ query: 'KIM CHỈ MAY ÁO' })
check('search có mục resources', Array.isArray(found.resources) && found.resources.length >= 1, JSON.stringify(found.resources))
const hit = found.resources?.[0] ?? {}
check('resource hit có start_line/end_line', Number.isFinite(hit.start_line) && Number.isFinite(hit.end_line), JSON.stringify(hit))
check('line-range phủ dòng 91', hit.start_line <= 91 && hit.end_line >= 91, JSON.stringify({ s: hit.start_line, e: hit.end_line }))
check('snippet ngắn (≤400 ký tự), không phải cả file', typeof hit.snippet === 'string' && hit.snippet.length <= 400, String(hit.snippet?.length))
check('snippet chứa câu đinh', String(hit.snippet).includes('KIM CHỈ'), hit.snippet?.slice(0, 80))
check('hit có tiêu đề + đường dẫn nguồn', hit.title === 'Hợp đồng may TECH-2026' && hit.source_path === TXT, JSON.stringify({ t: hit.title, p: hit.source_path }))

console.log('\n── A3. memory_read_resource đọc đúng khoảng dòng')
const range = await impl.readResource({ res_id: ing.resource.id, start_line: 90, end_line: 92 })
check('khoảng dòng 90–92 trả đúng 3 dòng', range.content.length === 3, JSON.stringify(range.content))
check('dòng 91 đúng nội dung', String(range.content.find((l) => l.n === 91)?.text ?? '').includes('KIM CHỈ'), JSON.stringify(range.content))
const whole = await impl.readResource({ res_id: ing.resource.id })
check('không truyền khoảng → đọc cả tài liệu (120 dòng)', whole.content.length === 120, String(whole.content.length))
let missingErr = ''
try { await impl.readResource({ res_id: 'res_20200101_9999' }) } catch (e) { missingErr = String(e.message) }
check('res_id không tồn tại → lỗi rõ', missingErr.includes('không có tài liệu'), missingErr)

console.log('\n── A4. nuốt PDF')
const ingPdf = await impl.ingestFile({ path: PDF, title: 'Toa hàng PDF', scope: 'project/acme' })
check('PDF nuốt được, kind=pdf', ingPdf.resource.lines >= 1 && fs.existsSync(path.join(REPO, ingPdf.resource.path)), JSON.stringify(ingPdf.resource))
const pdfHit = await impl.search({ query: 'techpack jacket' })
check('tìm trong PDF ra chunk có line-range', (pdfHit.resources ?? []).some((r) => r.res_id === ingPdf.resource.id), JSON.stringify(pdfHit.resources?.map((r) => r.res_id)))

console.log('\n── A5. nuốt ẢNH → record media (không OCR)')
const ingImg = await impl.ingestFile({ path: PNG, title: 'Ảnh toa hàng scan', caption: 'ảnh chụp toa hàng giấy', scope: 'project/acme', tags: ['toa-hang'] })
check('ảnh → record có media, không có resource', ingImg.record.media?.[0]?.path === PNG && ingImg.resource === null, JSON.stringify(ingImg.record))
check('ảnh: note nói rõ không OCR', String(ingImg.note ?? '').includes('không OCR'), ingImg.note)
const capSearch = await impl.search({ query: 'chụp toa hàng giấy' })
check('caption ảnh được index (tìm bằng chữ ra record)', capSearch.hits.some((h) => h.id === ingImg.record.id), JSON.stringify(capSearch.hits.map((h) => h.id)))

console.log('\n── A6. input sai phải báo lỗi gọn')
const bad = async (args) => { try { await impl.ingestFile(args); return '' } catch (e) { return String(e.message) } }
check('đường dẫn tương đối bị từ chối', (await bad({ path: 'hop-dong.txt' })).includes('tuyệt đối'))
check('file không tồn tại bị từ chối', (await bad({ path: '/khong/co/file.txt' })).includes('không thấy file'))
check('thư mục bị từ chối', (await bad({ path: FILES })).includes('không phải thư mục') || (await bad({ path: FILES })).includes('file'))

console.log('\n── B1. capture có media + caption vào FTS')
const capRec = await impl.capture({ statements: [{ statement: 'Toa hàng gió mã TECH-2026 có ảnh scan đính kèm', scope: 'project/acme', tags: ['toa-hang'], media: [{ path: PNG, caption: 'bản scan toa hàng giấy có dấu đỏ' }] }] })
const newId = capRec.created?.[0]?.id
check('capture nhận media', capRec.created?.[0]?.media?.[0]?.path === PNG, JSON.stringify(capRec.created?.[0]?.media))
check('briefRec có media_count', capRec.created?.[0]?.media_count === 1, JSON.stringify(capRec.created?.[0]))
const full = await impl.get({ ids: [newId] })
check('get trả đủ media + caption', full.records?.[0]?.media?.[0]?.caption === 'bản scan toa hàng giấy có dấu đỏ', JSON.stringify(full.records?.[0]?.media))
const capHit = await impl.search({ query: 'dấu đỏ scan' })
check('tìm bằng caption ra record đúng', capHit.hits.some((h) => h.id === newId), JSON.stringify(capHit.hits.map((h) => h.id)))
const badMedia = await (async () => { try { await impl.capture({ statements: [{ statement: 'thử media sai đường dẫn', media: [{ path: '/khong/co/anh.png' }] }] }); return '' } catch (e) { return String(e.message) } })()
check('media path không tồn tại → record vào failed, không ghi', badMedia === '' )

console.log('\n── C1. sessionBrief')
const bf = impl.sessionBrief()
check('brief là chuỗi, ≤600 ký tự', typeof bf.text === 'string' && bf.text.length <= 600, `${bf.text?.length} ký tự`)
check('brief nhắc cách tra cứu (memory_brief)', bf.text.includes('memory_brief'))
check('brief trả data có khoá deadlines/fresh/warnings', bf.data !== undefined && Array.isArray(bf.data.deadlines) && Array.isArray(bf.data.fresh))
// cam kết sắp tới hạn → phải hiện trong brief
const dueDate = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
await impl.capture({ statements: [{ statement: 'Nộp bảng lương tháng 11 cho phòng nhân sự', type: 'commitment', scope: 'project/acme', expires_at: dueDate }] })
const bf2 = impl.sessionBrief()
check('brief nêu cam kết sắp tới hạn', bf2.text.includes(dueDate) && bf2.data.deadlines.length >= 1, JSON.stringify(bf2.data))
check('brief cắt đúng trần ký tự tuỳ chọn', impl.sessionBrief({ maxChars: 80 }).text.length <= 80)

console.log('\n── C2. section brief đầu phiên: 1 lần/phiên, ổn định, dọn khi phiên chết')
const { createSessionBriefSection } = await import('../lib/brief-section.mjs')
let calls = 0
const spy = { sessionBrief: (o) => { calls += 1; return impl.sessionBrief(o) } }
const section = createSessionBriefSection(spy, { maxChars: 700 })
const ctxA = { agent: { session: { id: 'sess-A' } } }
const first = section.text(ctxA)
const second = section.text(ctxA)
check('section có tên + order cố định', section.name === 'memory-session-brief' && section.order === 655, JSON.stringify({ n: section.name, o: section.order }))
check('gọi 2 lần cùng phiên → cùng chuỗi, chỉ tính 1 lần', first === second && calls === 1, `calls=${calls}`)
check('interpolate=false (không render {{var}} trong ký ức)', section.interpolate === false)
const ctxB = { agent: { session: { id: 'sess-B' } } }
section.text(ctxB)
check('phiên khác → tính lại (2 lần)', calls === 2 && section.cacheSize() === 2, `calls=${calls}`)
section.forget('sess-A')
check('forget(phiên) xoá cache của phiên đó', section.cacheSize() === 1, String(section.cacheSize()))
const broken = createSessionBriefSection({ sessionBrief: () => { throw new Error('hỏng') } }, { logger: () => {} })
check('impl lỗi → trả chuỗi rỗng, không ném', broken.text(ctxA) === '')

console.log('\n── D. readOnly: nuốt file bị chặn, đọc vẫn được')
store.configureMemory({ repoPath: REPO, readOnly: true })
const roImpl = createMemoryTools({}, indexer, offline, {})
let roErr = ''
try { await roImpl.ingestFile({ path: TXT }) } catch (e) { roErr = String(e.message) }
check('readOnly: ingestFile bị chặn', roErr.includes('chỉ-đọc'), roErr)
const roRead = await roImpl.readResource({ res_id: ing.resource.id, start_line: 1, end_line: 2 })
check('readOnly: memory_read_resource vẫn đọc được', roRead.content.length === 2, JSON.stringify(roRead.content))
store.configureMemory({ repoPath: REPO, readOnly: false })

console.log('\n── E. git: mỗi tài liệu/record là một commit')
const log = execFileSync('git', ['-C', REPO, 'log', '--oneline'], { encoding: 'utf8' })
check('git log có commit resource', log.includes('+resource'), log.split('\n').slice(0, 3).join(' | '))
check('git log có commit record ingest', log.includes('ingest'), log.split('\n').slice(0, 3).join(' | '))

console.log('\n── F. index dựng lại từ đĩa: resource được nạp lại theo sha256')
const records = await store.listRecords()
const resources = await store.listResources()
check('listResources đọc được 2 tài liệu', resources.length === 2, JSON.stringify(resources.map((r) => r.id)))
const fresh = await ensureIndexFresh(indexer, { records: async () => records, resources: async () => resources })
check('ensureIndexFresh chạy được và không nạp lại cái đã có', fresh.rebuilt === false && fresh.resources?.indexed === 0, JSON.stringify(fresh))

console.log(`\nKẾT QUẢ ingest: ${passed} OK / ${failed} FAIL`)
fs.rmSync(HOME, { recursive: true, force: true })
fs.rmSync(FILES, { recursive: true, force: true })
process.exit(failed === 0 ? 0 : 1)
