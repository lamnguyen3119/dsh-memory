/**
 * Test GĐ C — auto-capture từ session event + tự xử pending_review.
 * Chạy trong DSH_HOME tạm + repo tạm + DSH_SYNC_REPO tạm (outbox thật KHÔNG đụng).
 * ctx.llm là mock (không gọi API thật); embed mock theo chủ đề để kiểm dedup cosine.
 *
 *   node test/autocap.test.mjs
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

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-autocap-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'
// outbox.js đọc DSH_SYNC_REPO lúc import — phải trỏ tạm TRƯỚC khi import tools.js,
// nếu không consolidate trong test sẽ hút pending.jsonl THẬT của VPS vào repo tạm.
process.env.DSH_SYNC_REPO = path.join(HOME, 'sync-repo')
delete process.env.DSH_MEMORY_AUTOCAP
delete process.env.DSH_MEMORY_AUTOCAP_DISTILL

const { configureMemory, ensureRepo, listRecords, readRecord, OPS } = await import('../lib/store.js')
const { createIndexer } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')
const { loadSettings } = await import('../lib/settings.js')
const {
  hasDurableSignal, extractMessageText, parseDistillFacts, CANDIDATES_FILE, MAX_CAND_BYTES
} = await import('../lib/autocap.js')

configureMemory({ repoPath: REPO, readOnly: false })
await ensureRepo()

/** Embed mock theo chủ đề: cùng chủ đề → cùng vector (cosine 1), khác chủ đề → gần trực giao. */
function vecFor (t) {
  const s = String(t).toLowerCase()
  if (s.includes('cà phê') || s.includes('ca phe')) return [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  if (s.includes('honda') || s.includes('xe máy')) return [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  if (s.includes('đà lạt')) return [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  let h = 2166136261
  for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) }
  const v = []
  for (let i = 0; i < 16; i += 1) { h = Math.imul(h ^ (h >>> 13), 1274126177); v.push(((h >>> 8) & 255) / 255 - 0.5) }
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1
  return v.map((x) => x / n)
}
const embedMock = { embed: async (texts) => texts.map(vecFor), rerank: async () => { throw new Error('offline') } }
const indexer = createIndexer(embedMock)

/** Mock ctx.llm đúng chữ ký thật (copy khuôn reason.test.mjs). */
function makeMockLlm (reply, opts = {}) {
  const calls = []
  return {
    calls,
    listProviders: () => [{ id: 'other', name: 'Other' }, { id: 'vilao', name: 'Vilao' }, { id: 'ai-box', name: 'AI BOX' }],
    listModels: async (provider) => provider === 'ai-box'
      ? [{ provider, id: 'glm-5.3-prime', name: 'glm' }, { provider, id: 'qwen3.8-flash', name: 'flash' }]
      : [{ provider, id: 'expensive-model', name: 'expensive' }],
    prepareCall: async (config, signal, configure) => {
      const { provider, model, ...controls } = config
      const modelInfo = { reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } }
      const selected = typeof configure === 'function' ? configure(controls, modelInfo) : controls
      const finalConfig = { provider, model, ...selected }
      const entry = { config: finalConfig, options: null }
      calls.push(entry)
      return {
        config: finalConfig,
        stream: async function * (options) {
          entry.options = options
          if (opts.mode === 'error-finish') {
            yield { type: 'finish', reason: { kind: 'error', failure: { message: 'mock lỗi provider' } } }
            return
          }
          const mid = Math.ceil(reply.length / 2)
          yield { type: 'text-delta', index: 0, text: reply.slice(0, mid) }
          yield { type: 'text-delta', index: 0, text: reply.slice(mid) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
    }
  }
}

const ctxRef = { llm: null } // getLlm đọc tại thời điểm gọi → test thay mock được
const tools = createMemoryTools(ctxRef, indexer, embedMock, { autocap: { enabled: true, distill: 'nightly' } })

const candLines = () => {
  try { return fs.readFileSync(CANDIDATES_FILE, 'utf8').split('\n').filter((l) => l.trim() !== '') } catch { return [] }
}
const readCands = () => candLines().map((l) => JSON.parse(l))

/** ── 1. heuristic: tín hiệu bền CÓ DẤU + KHÔNG DẤU, bỏ nhất thời ── */
console.log('\n── 1. heuristic gắn cờ ──')
check('sở thích có dấu → cờ', hasDurableSignal('Từ nay anh thích uống cà phê sữa đá') === true)
check('quyết định + dự án → cờ', hasDurableSignal('chốt dùng qwen3.8-flash cho dự án memory') === true)
check('nhắc nhớ + sinh nhật → cờ', hasDurableSignal('nhớ nhé: sinh nhật anh 29/10') === true)
check('tên người sau xưng hô (chị Lệ) → cờ', hasDurableSignal('chị Lệ là Trưởng xưởng may 5') === true)
check('không dấu: tu nay anh thich ca phe → cờ', hasDurableSignal('tu nay anh thich ca phe sua da') === true)
check('không dấu: nho nhe sinh nhat → cờ', hasDurableSignal('nho nhe sinh nhat anh 29/10') === true)
check('cam kết hứa → cờ', hasDurableSignal('anh hứa sẽ đưa em đi ăn tối thứ năm') === true)
check('nhất thời "hôm nay mệt quá" → KHÔNG cờ', hasDurableSignal('hôm nay mệt quá') === false)
check('nhất thời "buồn ngủ ghê, đói bụng quá" → KHÔNG cờ', hasDurableSignal('buồn ngủ ghê, đói bụng quá') === false)
check('ngắn vô nghĩa "ok em" → KHÔNG cờ', hasDurableSignal('ok em') === false)
check('kỹ thuật thuần "chạy lệnh git status đi" → KHÔNG cờ', hasDurableSignal('chạy lệnh git status đi') === false)
check('hỗn hợp mệt + cam kết "từ nay sẽ dậy sớm" → cờ (cam kết thắng)', hasDurableSignal('hôm nay mệt, từ nay anh sẽ dậy sớm lúc 5h') === true)

/** ── 2. extractMessageText: chỉ text, bỏ tool noise ── */
console.log('\n── 2. trích text message ──')
const mixedMsg = { role: 'user', content: [{ type: 'text', text: 'lời thật' }, { type: 'tool-use', id: 't1', name: 'bash', input: { command: 'ls' } }, { type: 'text', text: 'tiếp' }] }
check('chỉ giữ block text', extractMessageText(mixedMsg) === 'lời thật\ntiếp', extractMessageText(mixedMsg))
check('content rỗng → chuỗi rỗng', extractMessageText({ content: [] }) === '' && extractMessageText(null) === '')
check('block image/tool-result bị bỏ', extractMessageText({ content: [{ type: 'image', data: 'x' }, { type: 'tool-result', content: 'kết quả' }] }) === '')

/** ── 3. knob settings ── */
console.log('\n── 3. knob cấu hình autocap ──')
const sDefault = loadSettings({ env: {}, file: path.join(HOME, 'khong-co.json') })
check('mặc định: enabled=true, distill=nightly', sDefault.autocap.enabled === true && sDefault.autocap.distill === 'nightly', JSON.stringify(sDefault.autocap))
const sEnvOff = loadSettings({ env: { DSH_MEMORY_AUTOCAP: '0' }, file: path.join(HOME, 'khong-co.json') })
check('DSH_MEMORY_AUTOCAP=0 → tắt', sEnvOff.autocap.enabled === false)
const cfgFile = path.join(HOME, 'memory.config.test.json')
fs.writeFileSync(cfgFile, JSON.stringify({ autocap: { enabled: false, distill: 'off' } }))
const sFile = loadSettings({ env: {}, file: cfgFile })
check('file config: enabled=false + distill=off đọc đúng', sFile.autocap.enabled === false && sFile.autocap.distill === 'off', JSON.stringify(sFile.autocap))

/** ── 4. listener: đệm + gắn cờ + candidates file bền ── */
console.log('\n── 4. listener session/event + turn-stopping ──')
const listeners = new Map()
let effectCleanup = null
const mockCtx = {
  on: (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) },
  effect: (fn) => { effectCleanup = fn() }
}
check('attach gắn đủ 3 listener (event/turn-stopping/disposed)',
  tools.attachAutocap(mockCtx) === true && listeners.has('session/event') && listeners.has('agent/turn-stopping') && listeners.has('session/disposed'))
const session = { id: 'sess-test-1' }
const fire = (type, data) => listeners.get('session/event')(session, { type, data })
const stop = (turn) => listeners.get('agent/turn-stopping')({ agent: { id: 'sess-test-1', session }, turn, signal: AbortSignal.timeout(5000) })

fire('turn/start', { turn: 1 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'Từ nay anh thích uống cà phê sữa đá, nhớ nhé' }, { type: 'tool-use', id: 'x', name: 'bash', input: {} }] })
fire('user/message', { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'NOISE-RUNTIME-CONTEXT không được đệm' }] })
fire('assistant/message', { message: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'Em ghi nhớ: anh thích cà phê sữa đá.' }] } })
fire('tool/result', { message: { role: 'tool', content: [{ type: 'text', text: 'NOISE-TOOL' }] } })
stop(1)
check('lượt có tín hiệu → ghi 1 candidate vào file bền', candLines().length === 1, String(candLines().length))
const c1 = readCands()[0] ?? {}
check('candidate đúng session + đủ user/assistant', c1.session === 'sess-test-1' && c1.messages?.length === 2 && c1.messages[0].role === 'user' && c1.messages[1].role === 'assistant', JSON.stringify(c1).slice(0, 160))
check('candidate KHÔNG lẫn runtime-context / tool noise', !JSON.stringify(c1).includes('NOISE'), JSON.stringify(c1).slice(0, 200))
check('text user được giữ nguyên vẹn', String(c1.messages?.[0]?.text ?? '').includes('cà phê sữa đá'))

fire('turn/start', { turn: 2 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'hôm nay mệt quá, thôi ngủ đây' }] })
stop(2)
check('lượt nhất thời → KHÔNG ghi candidate', candLines().length === 1, String(candLines().length))
stop(2)
check('turn-stopping lặp lại cùng lượt → không ghi trùng', candLines().length === 1, String(candLines().length))
check('stats đếm flagged/written', tools.autocapStats().flagged >= 1 && tools.autocapStats().written === 1, JSON.stringify(tools.autocapStats()))

/** ── 5. bền qua restart: instance mới đọc cùng file ── */
console.log('\n── 5. candidates sống sót restart ──')
const tools2 = createMemoryTools(ctxRef, indexer, embedMock)
check('instance mới thấy candidate cũ trên đĩa', tools2.autocapStats().pending_candidates === 1, JSON.stringify(tools2.autocapStats()))

/** ── 6. distill mock LLM → record ACTIVE, không proposed ── */
console.log('\n── 6. distill → ACTIVE ──')
const factReply = JSON.stringify([
  { statement: 'Anh Minh thích uống cà phê sữa đá', type: 'preference', scope: 'life/so-thich', basis: 'user', turn: 1, tags: ['ca-phe'] }
])
const llmDistill = makeMockLlm(factReply)
ctxRef.llm = llmDistill
const d1 = await tools.distillAutocap()
check('distill ok + tạo 1 record', d1.ok === true && d1.created?.length === 1, JSON.stringify(d1).slice(0, 200))
const rec1 = d1.created?.[0] ? await readRecord(d1.created[0].id) : null
check('record ACTIVE (không pending_review, không proposed)', rec1?.status === 'active', rec1?.status)
check('source.kind = auto-capture', rec1?.source?.kind === 'auto-capture', JSON.stringify(rec1?.source))
check('source.ref trỏ session gốc', rec1?.source?.ref === 'session/sess-test-1', rec1?.source?.ref)
check('confidence anh nói rõ = 0.5', rec1?.confidence === 0.5, String(rec1?.confidence))
check('type/scope/tags đúng cấu trúc LLM trả', rec1?.type === 'preference' && rec1?.scope === 'life/so-thich' && rec1?.tags?.includes('ca-phe'), JSON.stringify({ t: rec1?.type, s: rec1?.scope, tags: rec1?.tags }))
check('distill xong dọn candidates đã xử lý', candLines().length === 0, String(candLines().length))
check('distill chọn model rẻ vilao/deepseek-v4.1-flash + reasoning off', llmDistill.calls[0]?.config.provider === 'vilao' && llmDistill.calls[0]?.config.model === 'deepseek-v4.1-flash' && llmDistill.calls[0]?.config.reasoningEffort === 'off', JSON.stringify(llmDistill.calls[0]?.config))
const distillSystem = llmDistill.calls[0]?.options?.system ?? ''
check('prompt distill chặn quy trình + bắt tiếng Việt', distillSystem.includes('KHÔNG rút quy trình') && distillSystem.includes('tiếng Việt'), distillSystem.slice(0, 100))
check('transcript gửi LLM chứa lời user thật', String(llmDistill.calls[0]?.options?.messages?.[0]?.content?.[0]?.text ?? '').includes('cà phê sữa đá'))

// basis inferred → confidence 0.3
fire('turn/start', { turn: 3 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'tháng sau anh định mua xe Honda Wave, chưa nói với ai' }] })
stop(3)
ctxRef.llm = makeMockLlm(JSON.stringify([
  { statement: 'Anh Minh dự định mua xe Honda Wave tháng sau', type: 'commitment', scope: 'self', basis: 'inferred', turn: 1, tags: [] }
]))
const d2 = await tools.distillAutocap()
const rec2 = d2.created?.[0] ? await readRecord(d2.created[0].id) : null
check('máy suy luận → confidence 0.3', d2.created?.length === 1 && rec2?.confidence === 0.3, JSON.stringify({ c: d2.created?.length, conf: rec2?.confidence }))

/** ── 7. dedup: trùng statement + cosine ≥0.87 + chặn procedure ── */
console.log('\n── 7. dedup trước khi ghi ──')
const countBefore = (await listRecords()).length
fire('turn/start', { turn: 4 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'nhớ nhé anh thích cà phê sữa đá' }] })
stop(4)
ctxRef.llm = makeMockLlm(JSON.stringify([
  { statement: 'Anh Minh thích uống cà phê sữa đá', type: 'preference', scope: 'self', basis: 'user', turn: 1 }
]))
const d3 = await tools.distillAutocap()
check('trùng statement (kể cả khác scope) → chặn', d3.created?.length === 0 && d3.duplicates?.some((x) => x.why === 'trùng statement'), JSON.stringify(d3.duplicates))

fire('turn/start', { turn: 5 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'anh khoái cà phê sữa đá lắm, ghi lại giùm' }] })
stop(5)
ctxRef.llm = makeMockLlm(JSON.stringify([
  { statement: 'Anh Minh khoái uống cà phê sữa đá mỗi sáng', type: 'preference', scope: 'self', basis: 'user', turn: 1 }
]))
const d4 = await tools.distillAutocap()
check('khác câu nhưng cosine ≥0.87 → chặn', d4.created?.length === 0 && d4.duplicates?.some((x) => String(x.why).startsWith('cosine')), JSON.stringify(d4.duplicates))
check('dedup không ghi thêm record nào', (await listRecords()).length === countBefore, `${(await listRecords()).length} vs ${countBefore}`)

fire('turn/start', { turn: 6 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'từ nay mỗi sáng anh dậy chạy bộ 30 phút rồi mới làm việc' }] })
stop(6)
ctxRef.llm = makeMockLlm(JSON.stringify([
  { statement: 'Quy trình buổi sáng của anh: dậy chạy bộ 30 phút rồi làm việc', type: 'procedure', scope: 'self', basis: 'user', turn: 1 },
  { statement: 'Anh Minh sẽ đi Đà Lạt công tác tháng 12', type: 'fact', scope: 'scope/rác không hợp lệ', basis: 'user', turn: 1 }
]))
const d5 = await tools.distillAutocap()
check('type procedure bị loại (ranh giới reflection)', d5.dropped?.some((x) => String(x.why).includes('quy trình')), JSON.stringify(d5.dropped))
const recDalat = d5.created?.length === 1 ? await readRecord(d5.created[0].id) : null
check('scope rác → chuẩn hoá về self, vẫn ghi ACTIVE', recDalat?.scope === 'self' && recDalat?.status === 'active', JSON.stringify({ s: recDalat?.scope, st: recDalat?.status }))

/** ── 8. LLM lỗi → giữ candidates, đêm sau thử lại ── */
console.log('\n── 8. LLM lỗi không mất candidate ──')
fire('turn/start', { turn: 7 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'sinh nhật anh 29/10, nhớ đặt quán quen nhé' }] })
stop(7)
ctxRef.llm = makeMockLlm('', { mode: 'error-finish' })
const dErr = await tools.distillAutocap()
check('LLM lỗi → ok=false, không tạo record', dErr.ok === false && dErr.created?.length === 0 && /LLM lỗi/u.test(dErr.error ?? ''), JSON.stringify(dErr).slice(0, 160))
check('candidate giữ lại + tries tăng 1', candLines().length === 1 && readCands()[0].tries === 1, JSON.stringify(readCands()[0]?.tries))

/** ── 9. readOnly: đệm được nhưng KHÔNG ghi, distill bỏ qua ── */
console.log('\n── 9. readOnly ──')
configureMemory({ repoPath: REPO, readOnly: true })
const roBefore = candLines().length
const roRecords = (await listRecords()).length
fire('turn/start', { turn: 8 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'từ nay anh thích trà sữa ít đường' }] })
stop(8)
check('readOnly: listener gắn cờ nhưng KHÔNG ghi file', candLines().length === roBefore && tools.autocapStats().skipped_readonly >= 1, JSON.stringify({ lines: candLines().length, ro: tools.autocapStats().skipped_readonly }))
// candidate có sẵn từ trước (mô phỏng máy vừa chuyển chỉ-đọc)
fs.appendFileSync(CANDIDATES_FILE, JSON.stringify({ id: 'ro-cand', session: 'sess-ro', turn: 99, at: new Date().toISOString(), tries: 0, messages: [{ role: 'user', text: 'từ nay anh thích trà sữa ít đường' }] }) + '\n')
ctxRef.llm = makeMockLlm(JSON.stringify([{ statement: 'Anh Minh thích trà sữa ít đường', type: 'preference', scope: 'self', basis: 'user', turn: 1 }]))
const dRO = await tools.distillAutocap()
check('readOnly: distill bỏ qua (skipped read-only), không gọi LLM', dRO.skipped === 'read-only' && dRO.created?.length === 0, JSON.stringify(dRO))
check('readOnly: không ghi record mới, file candidate nguyên vẹn', (await listRecords()).length === roRecords && candLines().length === roBefore + 1)
configureMemory({ repoPath: REPO, readOnly: false })

/** ── 10. tự xử pending_review trong consolidation ── */
console.log('\n── 10. tự xử pending_review (consolidate) ──')
// seed: 1 active làm đích gộp + 1 active bị supersede
const seed = await tools.capture({ statements: [
  { statement: 'Anh Minh dùng xe máy Honda Wave biển số 12A-34567', type: 'fact', scope: 'self' }
] })
const idHonda = seed.created[0].id
// pending hợp lý → promote
const pValid = await tools.capture({ statements: [
  { statement: 'Anh Minh dự định học tiếng Anh giao tiếp tối thứ ba hằng tuần', type: 'fact', scope: 'life/hoc-tap', proposed: true }
] })
const idValid = pValid.created[0].id
// pending trùng statement với active → gộp
const pDup = await tools.capture({ statements: [
  { statement: 'Anh Minh dùng xe máy Honda Wave biển số 12A-34567', type: 'fact', scope: 'self', proposed: true }
] })
const idDup = pDup.created[0].id
// pending rác kỹ thuật quality kém → nháp (viết file thẳng, capture sẽ chặn)
const mkPending = (id, statement, type, scope) => {
  fs.writeFileSync(path.join(REPO, 'records', `${id}.md`),
    `---\nid: ${id}\ntype: ${type}\nscope: ${scope}\nstatus: pending_review\nconfidence: 0.5\nobserved_at: ${new Date().toISOString()}\nstatement: ${JSON.stringify(statement)}\n---\n\nthân\n`)
}
mkPending('mem_20250102_0001', 'abc', 'fact', 'knowledge/test')
mkPending('mem_20250102_0002', 'ngắn', 'preference', 'self')
await indexer.rebuild(await listRecords())
// pending supersede → tự duyệt như approve
const sup = await tools.proposeSupersede({ old_id: idHonda, statement: 'Anh Minh dùng xe máy Honda Wave biển số 12A-99999', reason: 'đổi biển số mới' })
const idSup = sup.proposed.id

ctxRef.llm = makeMockLlm('[]') // distill trong consolidate: không rút gì thêm
const cons = await tools.consolidate({})
const byId = Object.fromEntries((await listRecords()).map((r) => [r.id, r]))
const pr = cons.pending_review ?? {}
check('consolidate có báo cáo pending_review', pr && Array.isArray(pr.promoted) && Array.isArray(pr.merged) && Array.isArray(pr.drafted) && Array.isArray(pr.kept), JSON.stringify(pr).slice(0, 200))
check('pending hợp lý → promote ACTIVE', byId[idValid]?.status === 'active' && pr.promoted.some((p) => p.id === idValid), byId[idValid]?.status)
check('pending trùng → gộp (superseded, trỏ bản giữ, file còn)', byId[idDup]?.status === 'superseded' && byId[idDup]?.superseded_by === idHonda && pr.merged.some((m) => m.merged === idDup), JSON.stringify({ st: byId[idDup]?.status, by: byId[idDup]?.superseded_by }))
check('pending rác kỹ thuật → đem nháp .trash (không xoá hẳn)', pr.drafted.some((d) => d.id === 'mem_20250102_0001') && fs.existsSync(path.join(REPO, '.trash', 'mem_20250102_0001.md')) && !fs.existsSync(path.join(REPO, 'records', 'mem_20250102_0001.md')))
check('pending ký ức người quality kém → GIỮ, không xoá', byId['mem_20250102_0002']?.status === 'pending_review' && pr.kept.some((k) => k.id === 'mem_20250102_0002'), JSON.stringify(pr.kept))
check('pending supersede → tự duyệt: mới active, cũ superseded', byId[idSup]?.status === 'active' && byId[idHonda]?.status === 'superseded' && byId[idHonda]?.superseded_by === idSup, JSON.stringify({ new: byId[idSup]?.status, old: byId[idHonda]?.status }))
check('pending_review còn lại ~0 (chỉ 1 ký ức người giữ có lý do)', (await listRecords()).filter((r) => r.status === 'pending_review').length === 1, String((await listRecords()).filter((r) => r.status === 'pending_review').length))
const sweepLog = fs.readFileSync(path.join(REPO, 'dọn-dẹp.log'), 'utf8')
check('dọn-dẹp.log ghi vết tự xử pending', sweepLog.includes('pending_review tự xử') && sweepLog.includes(idValid), sweepLog.slice(0, 120))
const consLog = fs.readFileSync(path.join(OPS, 'consolidation.log'), 'utf8')
check('consolidation.log có cột pending_* + autocap', consLog.includes('pending_duyet=') && consLog.includes('autocap='), consLog.split('\n').filter(Boolean).pop())
check('consolidate trả kết quả autocap (distill chạy trong đêm)', cons.autocap !== null && cons.autocap !== undefined && cons.autocap.ok === true, JSON.stringify(cons.autocap).slice(0, 120))
check('candidates còn tồn (kể cả ro-cand) được distill dọn', candLines().length === 0, String(candLines().length))

/** ── 11. trần kích thước file candidates ── */
console.log('\n── 11. giới hạn kích thước candidates ──')
const bigLines = []
for (let i = 0; i < 320; i += 1) {
  bigLines.push(JSON.stringify({ id: `big-${i}`, session: `sess-big-${i}`, turn: i, at: new Date().toISOString(), tries: 0, messages: [{ role: 'user', text: 'x'.repeat(900) }] }))
}
fs.writeFileSync(CANDIDATES_FILE, bigLines.join('\n') + '\n')
check('file mồi vượt trần', fs.statSync(CANDIDATES_FILE).size > MAX_CAND_BYTES)
fire('turn/start', { turn: 50 })
fire('user/message', { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'từ nay anh thích uống trà đào cam sả' }] })
stop(50)
check('append vượt trần → tự cắt còn ≤ trần', fs.statSync(CANDIDATES_FILE).size <= MAX_CAND_BYTES, String(fs.statSync(CANDIDATES_FILE).size))
const afterTrim = readCands()
check('sau cắt: dòng mới nhất còn, JSONL vẫn đọc được', afterTrim.length > 0 && afterTrim[afterTrim.length - 1].session === 'sess-test-1' && afterTrim.length <= 200, JSON.stringify({ n: afterTrim.length, last: afterTrim[afterTrim.length - 1]?.session }))

/** ── 12. parseDistillFacts khoan dung + dọn dẹp listener + knob tắt ── */
console.log('\n── 12. parse + cleanup + disabled ──')
check('parse JSON có fence ```json```', parseDistillFacts('```json\n[{"statement":"x"}]\n```').length === 1)
check('parse JSON lẫn chữ thừa vẫn lấy mảng', parseDistillFacts('đây là kết quả: [{"statement":"x"}] hết').length === 1)
assert.throws(() => parseDistillFacts('không có json nào cả'), /JSON/u)
check('parse rác → throw gọn', true)
assert.throws(() => parseDistillFacts('[hỏng {'), /JSON/u)
check('parse hỏng → throw gọn', true)

effectCleanup()
check('effect cleanup gỡ sạch listener', listeners.size === 0, String(listeners.size))

const listenersOff = new Map()
const mockCtxOff = { on: (n, f) => { listenersOff.set(n, f); return () => listenersOff.delete(n) }, effect: (fn) => { fn() } }
const toolsOff = createMemoryTools(ctxRef, indexer, embedMock, { autocap: { enabled: false, distill: 'nightly' } })
toolsOff.attachAutocap(mockCtxOff)
const offBefore = candLines().length
const sessOff = { id: 'sess-off' }
listenersOff.get('session/event')(sessOff, { type: 'turn/start', data: { turn: 1 } })
listenersOff.get('session/event')(sessOff, { type: 'user/message', data: { role: 'user', source: { kind: 'user-rpc' }, content: [{ type: 'text', text: 'từ nay anh thích bún bò Huế' }] } })
listenersOff.get('agent/turn-stopping')({ agent: { id: 'sess-off', session: sessOff }, turn: 1 })
check('enabled=false → không ghi candidate', candLines().length === offBefore)
const dOff = await toolsOff.distillAutocap()
check('enabled=false → distill skipped disabled', dOff.skipped === 'disabled', JSON.stringify(dOff))
const toolsModeOff = createMemoryTools(ctxRef, indexer, embedMock, { autocap: { enabled: true, distill: 'off' } })
const dModeOff = await toolsModeOff.distillAutocap()
check('distill=off → skipped disabled (vẫn đệm được)', dModeOff.skipped === 'disabled', JSON.stringify(dModeOff))

console.log(`\nKẾT QUẢ autocap: ${passed} OK / ${failed} FAIL`)
console.log(`(thư mục test: ${HOME})`)
if (failed > 0) process.exitCode = 1