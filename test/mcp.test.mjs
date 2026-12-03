/**
 * Test MCP server (bin/mcp-server.mjs) — 13/11, port từ ReMe ("một cửa MCP cho nhiều agent").
 *
 * Kiểm bằng cách CHẠY THẬT server như một tiến trình con, nói chuyện JSON-RPC qua stdio:
 * initialize / tools/list / tools/call (search, tags, brief, get) / ping / method lạ /
 * tool lạ / chế độ chỉ-đọc chặn capture / mở DSH_MEMORY_MCP_WRITE=1 thì capture xếp hàng
 * vào outbox (không ghi repo bộ nhớ).
 *
 * Chạy trong DSH_HOME tạm — KHÔNG đụng dữ liệu thật.
 *
 *   node test/mcp.test.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

const here = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.join(here, '..', 'bin', 'mcp-server.mjs')

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-mcp-'))
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })

const record = (id, statement, tags, extra = '') =>
  `---\nid: ${id}\ntype: fact\nscope: self\nstatus: active\nconfidence: 0.8\n` +
  `observed_at: 2026-11-10T00:00:00.000Z\nstatement: ${statement}\ntags: [${tags}]\n---\n\nthân ${id}\n${extra}`

fs.writeFileSync(path.join(REPO, 'records', 'mem_20261110_9001.md'), record('mem_20261110_9001', 'Máy may-a chạy trình diệt virus nên cài DSH phải lách', 'laptop, may-a'))
fs.writeFileSync(path.join(REPO, 'records', 'mem_20261110_9002.md'), record('mem_20261110_9002', 'Anh Minh thích ăn sáng bằng phô mai que', 'so-thich'))

/** Mở một server, trả {send(method, params) → Promise<result|error>} + log stderr. */
function startServer (env = {}) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, DSH_HOME: HOME, DSH_MEMORY_REPO: REPO, AI_BOX_API_KEY: '', ...env },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const pending = new Map()
  let nextId = 1
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += String(d) })
  const rl = readline.createInterface({ input: child.stdout })
  rl.on('line', (line) => {
    const t = line.trim()
    if (t === '') return
    let msg
    try { msg = JSON.parse(t) } catch { return }
    const waiter = pending.get(msg.id)
    if (waiter) { pending.delete(msg.id); waiter(msg) }
  })
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }) + '\n')
    setTimeout(() => reject(new Error(`timeout chờ ${method}`)), 15000)
  })
  const stop = () => new Promise((resolve) => { child.on('exit', resolve); child.stdin.end(); child.kill('SIGTERM') })
  return { send, stop, stderr: () => stderr, child }
}

console.log('\n── 1. bắt tay + danh sách tool (chế độ mặc định: chỉ-đọc)')
const s1 = startServer()
const init = await s1.send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
check('initialize trả protocolVersion', init.result?.protocolVersion === '2024-11-05', JSON.stringify(init))
check('initialize khai capabilities.tools', init.result?.capabilities?.tools !== undefined)
check('serverInfo tên dsh-memory', init.result?.serverInfo?.name === 'dsh-memory')
const list = await s1.send('tools/list')
const names = (list.result?.tools ?? []).map((t) => t.name).sort()
check('tools/list có 5 tool đọc', JSON.stringify(names) === JSON.stringify(['memory_brief', 'memory_get', 'memory_read_resource', 'memory_search', 'memory_tags']), JSON.stringify(names))
check('KHÔNG có memory_capture khi chưa bật ghi', !names.includes('memory_capture'))
check('inputSchema là JSON Schema thật (type/properties)', list.result.tools.every((t) => t.inputSchema?.type === 'object' && t.inputSchema?.properties !== undefined))

console.log('\n── 2. gọi tool thật')
const search = await s1.send('tools/call', { name: 'memory_search', arguments: { query: 'diet virus', limit: 3 } })
const searchPayload = JSON.parse(search.result?.content?.[0]?.text ?? '{}')
check('memory_search khớp không dấu ("diet virus" → trình diệt virus)', Array.isArray(searchPayload.hits) && searchPayload.hits.some((h) => h.id === 'mem_20261110_9001'), JSON.stringify(searchPayload.hits?.map((h) => h.id)))
check('isError=false khi thành công', search.result?.isError === false)
const searchTag = await s1.send('tools/call', { name: 'memory_search', arguments: { query: 'DSH', tags: ['laptop'], limit: 3 } })
const tagPayload = JSON.parse(searchTag.result.content[0].text)
check('memory_search lọc theo thẻ qua MCP', tagPayload.hits.length === 1 && tagPayload.hits[0].id === 'mem_20261110_9001', JSON.stringify(tagPayload.hits?.map((h) => h.id)))
const tags = await s1.send('tools/call', { name: 'memory_tags', arguments: {} })
const tagsPayload = JSON.parse(tags.result.content[0].text)
check('memory_tags trả facet có đếm', Array.isArray(tagsPayload.tags) && tagsPayload.tags.length >= 2, JSON.stringify(tagsPayload))
const brief = await s1.send('tools/call', { name: 'memory_brief', arguments: { about: 'cài DSH trên laptop' } })
const briefPayload = JSON.parse(brief.result.content[0].text)
check('memory_brief có relevant', Array.isArray(briefPayload.relevant) && briefPayload.relevant.length >= 1, JSON.stringify(briefPayload.relevant?.map((r) => r.id)))
const get = await s1.send('tools/call', { name: 'memory_get', arguments: { ids: ['mem_20261110_9001'] } })
const getPayload = JSON.parse(get.result.content[0].text)
check('memory_get trả record kèm thân', getPayload.records?.[0]?.id === 'mem_20261110_9001' && String(getPayload.records[0].body ?? '').includes('thân'), JSON.stringify(Object.keys(getPayload.records?.[0] ?? {})))

console.log('\n── 3. lỗi phải gọn, không chết server')
const badTool = await s1.send('tools/call', { name: 'memory_khong_ton_tai', arguments: {} })
check('tool lạ → isError=true + thông báo', badTool.result?.isError === true && String(badTool.result.content[0].text).includes('không tồn tại'), JSON.stringify(badTool))
const badMethod = await s1.send('khong/ho/tro', {})
check('method lạ → lỗi JSON-RPC -32601', badMethod.error?.code === -32601, JSON.stringify(badMethod))
const ping = await s1.send('ping')
check('ping vẫn trả lời sau lỗi (server còn sống)', ping.result !== undefined)
const captureReadOnly = await s1.send('tools/call', { name: 'memory_capture', arguments: { statement: 'thử ghi' } })
check('không bật ghi → capture bị từ chối', captureReadOnly.result?.isError === true && String(captureReadOnly.result.content[0].text).includes('chỉ-đọc'), JSON.stringify(captureReadOnly))
await s1.stop()
check('stderr báo chế độ chỉ-đọc', s1.stderr().includes('chỉ-đọc'), s1.stderr().slice(0, 200))

console.log('\n── 4. bật ghi: capture xếp hàng OUTBOX, không ghi repo')
const s2 = startServer({ DSH_MEMORY_MCP_WRITE: '1' })
await s2.send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test2', version: '0' } })
const list2 = await s2.send('tools/list')
check('bật ghi → có 6 tool (thêm memory_capture)', (list2.result?.tools ?? []).length === 6, JSON.stringify((list2.result?.tools ?? []).map((t) => t.name)))
const cap = await s2.send('tools/call', { name: 'memory_capture', arguments: { statement: 'Agent ngoài học được một điều mới', type: 'insight', tags: ['mcp'] } })
const capPayload = JSON.parse(cap.result.content[0].text)
check('capture trả queued=true', capPayload.queued === true && typeof capPayload.id === 'string', JSON.stringify(capPayload))
const pendingFile = path.join(HOME, 'dsh-session-sync', 'repo', 'memory-outbox', 'pending.jsonl')
check('outbox pending.jsonl được tạo', fs.existsSync(pendingFile), pendingFile)
const lines = fs.readFileSync(pendingFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
check('outbox có đúng 1 dòng, đủ trường lib/outbox.js cần', lines.length === 1 && typeof lines[0].statement === 'string' && typeof lines[0].id === 'string' && typeof lines[0].at === 'string', JSON.stringify(lines[0]))
const repoBefore = fs.readdirSync(path.join(REPO, 'records')).length
await s2.send('tools/call', { name: 'memory_capture', arguments: { statement: 'dòng thứ hai' } })
const repoAfter = fs.readdirSync(path.join(REPO, 'records')).length
check('repo bộ nhớ KHÔNG bị ghi thêm file (vẫn là của dsh-web)', repoBefore === repoAfter, `${repoBefore} → ${repoAfter}`)
await s2.stop()

console.log('\n── 5. index rỗng → server tự dựng từ records/')
const HOME3 = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-mcp3-'))
fs.cpSync(REPO, path.join(HOME3, 'memory'), { recursive: true })
const s3 = spawn(process.execPath, [SERVER], {
  env: { ...process.env, DSH_HOME: HOME3, DSH_MEMORY_REPO: path.join(HOME3, 'memory'), AI_BOX_API_KEY: '' },
  stdio: ['pipe', 'pipe', 'pipe']
})
let out3 = ''
let err3 = ''
s3.stdout.on('data', (d) => { out3 += String(d) })
s3.stderr.on('data', (d) => { err3 += String(d) })
await new Promise((r) => setTimeout(r, 2500))
s3.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_search', arguments: { query: 'phô mai' } } }) + '\n')
await new Promise((r) => setTimeout(r, 2500))
const line3 = out3.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).find((m) => m?.id === 1)
const payload3 = line3 ? JSON.parse(line3.result.content[0].text) : {}
check('index rỗng được dựng lại (log "dựng index lần đầu")', err3.includes('dựng index lần đầu'), err3.slice(0, 300))
check('search trên index mới dựng vẫn ra kết quả', payload3.hits?.some((h) => h.id === 'mem_20261110_9002') === true, JSON.stringify(payload3.hits?.map((h) => h.id)))
s3.kill('SIGTERM')

console.log(`\nKẾT QUẢ mcp: ${passed} OK / ${failed} FAIL`)
fs.rmSync(HOME, { recursive: true, force: true })
fs.rmSync(HOME3, { recursive: true, force: true })
process.exit(failed === 0 ? 0 : 1)
