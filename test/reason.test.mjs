/**
 * Test GĐ A — dialectic-lite (memory_reason + route /api/memory/reason).
 * Chạy trong DSH_HOME tạm + repo tạm — KHÔNG đụng dữ liệu thật, KHÔNG gọi API thật
 * (ctx.llm là mock; embed/rerank offline để search lùi về FTS như máy thật mất mạng).
 *
 *   node test/reason.test.mjs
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

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-reason-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'

const { configureMemory, ensureRepo, listRecords } = await import('../lib/store.js')
const { createIndexer } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')
const { registerMemoryRoutes } = await import('../lib/web.js')

configureMemory({ repoPath: REPO, readOnly: false })
await ensureRepo()
const offline = { embed: async () => { throw new Error('offline') }, rerank: async () => { throw new Error('offline') } }
const indexer = createIndexer(offline)

/**
 * Mock ctx.llm phỏng theo chữ ký thật (dsh-llm LlmRuntime.prepareCall):
 * configure(controls, modelInfo) → config cuối; stream(options) yields StreamChunk.
 * opts.mode: 'delta' (mặc định) | 'block-only' (chỉ block-start/end) | 'error-finish'.
 */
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
          if (opts.mode === 'block-only') {
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          const mid = Math.ceil(reply.length / 2)
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: reply.slice(0, mid) }
          yield { type: 'reasoning-delta', index: 1, text: ' REASONING-PHẢI-BỊ-BỎ-QUA ' }
          yield { type: 'text-delta', index: 0, text: reply.slice(mid) }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
    }
  }
}

// ── seed record thật qua capture (đường ghi thật, git thật trong repo tạm) ──
const seedTools = createMemoryTools(null, indexer, offline)
const cap = await seedTools.capture({ statements: [
  { statement: 'Anh Minh thích uống cà phê sáng ở Đà Lạt', type: 'preference', scope: 'life/so-thich' },
  { statement: 'Anh Minh không thích UI kiểu chatbot nhiều thẻ màu', type: 'preference', scope: 'self' },
  { statement: 'Anh Minh tổ chức sinh nhật tối 29/10 tại quán quen', type: 'fact', scope: 'life/su-kien' }
] })
check('seed: capture tạo đủ 3 record', cap.created.length === 3, JSON.stringify(cap.failed))
const idCoffee = cap.created[0].id
const idUi = cap.created[1].id
await indexer.rebuild(await listRecords())

/** ── 1. search → reason: answer + dẫn id thật ── */
const llm1 = makeMockLlm(`Anh thích uống cà phê sáng ở Đà Lạt [${idCoffee}].`)
const tools = createMemoryTools({ llm: llm1 }, indexer, offline)
const r1 = await tools.reason({ query: 'anh thích uống gì buổi sáng' })
check('reason trả answer chứa nội dung tổng hợp', typeof r1.answer === 'string' && r1.answer.includes('cà phê'), JSON.stringify(r1.answer))
check('reason dẫn đúng id record đã search', Array.isArray(r1.records) && r1.records.includes(idCoffee), JSON.stringify(r1.records))
check('reason báo searched > 0 (đã qua search)', r1.searched > 0, String(r1.searched))
check('answer KHÔNG lẫn reasoning-delta', !r1.answer.includes('REASONING-PHẢI-BỊ-BỎ-QUA'), r1.answer)

/** ── 2. chọn route model RẺ + tắt reasoning ── */
check('route chọn provider vilao (ưu tiên 16/11: rẻ + nhanh nhất)', llm1.calls[0]?.config.provider === 'vilao', JSON.stringify(llm1.calls[0]?.config))
check('route chọn model deepseek-v4.1-flash', llm1.calls[0]?.config.model === 'deepseek-v4.1-flash', llm1.calls[0]?.config.model)
check('reasoningEffort = off khi model hỗ trợ', llm1.calls[0]?.config.reasoningEffort === 'off', JSON.stringify(llm1.calls[0]?.config))
const opt1 = llm1.calls[0]?.options
check('options có system prompt dẫn id + không bịa', typeof opt1?.system === 'string' && opt1.system.includes('mem_YYYYMMDD_NNNN') && opt1.system.includes('KHÔNG bịa'))
const userText = opt1?.messages?.[0]?.content?.[0]?.text ?? ''
check('user message chứa câu hỏi + statement record', userText.includes('anh thích uống gì buổi sáng') && userText.includes('cà phê sáng ở Đà Lạt'), userText.slice(0, 120))

/** ── 3. id bịa bị loại ── */
const llmFake = makeMockLlm(`Cà phê [${idCoffee}] và một id ma [mem_20990101_9999].`)
const toolsFake = createMemoryTools({ llm: llmFake }, indexer, offline)
const rFake = await toolsFake.reason({ query: 'cà phê' })
check('id bịa (không có trong tập search) bị loại khỏi records', rFake.records.includes(idCoffee) && !rFake.records.includes('mem_20990101_9999'), JSON.stringify(rFake.records))

/** ── 4. query rỗng xử lý gọn ── */
await assert.rejects(() => tools.reason({ query: '   ' }), /query không được rỗng/u)
check('query rỗng → lỗi gọn, không crash', true)
await assert.rejects(() => tools.reason({}), /query/u)
check('thiếu query → lỗi gọn', true)

/** ── 5. không có record liên quan → nói không biết, KHÔNG gọi LLM ── */
const before = llm1.calls.length
const rNone = await tools.reason({ query: 'qqqqzzzzxxxxvvvv' })
check('không hit → answer nói không biết', /không biết|Không tìm thấy/u.test(rNone.answer), rNone.answer)
check('không hit → records rỗng + searched 0', rNone.records.length === 0 && rNone.searched === 0, JSON.stringify(rNone))
check('không hit → KHÔNG tốn LLM call', llm1.calls.length === before, `${llm1.calls.length} vs ${before}`)

/** ── 6. ctx.llm thiếu → lỗi gọn, không crash plugin ── */
const toolsNoLlm = createMemoryTools(null, indexer, offline)
await assert.rejects(() => toolsNoLlm.reason({ query: 'cà phê' }), /ctx\.llm chưa sẵn sàng/u)
check('ctx.llm thiếu (inject thiếu) → lỗi gọn', true)
const toolsEmptyCtx = createMemoryTools({}, indexer, offline)
await assert.rejects(() => toolsEmptyCtx.reason({ query: 'cà phê' }), /ctx\.llm/u)
check('ctx không có llm → lỗi gọn', true)

/** ── 7. LLM finish error → lỗi gọn ── */
const toolsErr = createMemoryTools({ llm: makeMockLlm('', { mode: 'error-finish' }) }, indexer, offline)
await assert.rejects(() => toolsErr.reason({ query: 'cà phê' }), /LLM lỗi/u)
check('LLM trả finish error → lỗi gọn, không trả answer rỗng', true)

/** ── 8. protocol chỉ block-end (không delta) vẫn gom được text ── */
const toolsBlock = createMemoryTools({ llm: makeMockLlm(`Trả lời từ block-end [${idUi}].`, { mode: 'block-only' }) }, indexer, offline)
const rBlock = await toolsBlock.reason({ query: 'anh có thích UI chatbot không' })
check('block-only protocol vẫn gom được answer', rBlock.answer.includes('block-end') && rBlock.records.includes(idUi), JSON.stringify(rBlock))

/** ── 9. scope filter ── */
const rScope = await tools.reason({ query: 'cà phê', scope: 'life/so-thich' })
check('scope đúng → vẫn trả answer + dẫn id', rScope.records.includes(idCoffee), JSON.stringify(rScope.records))
const rScopeNone = await tools.reason({ query: 'cà phê', scope: 'project/khong-ton-tai' })
check('scope không khớp → nhánh không biết, records rỗng', rScopeNone.records.length === 0 && rScopeNone.searched === 0, JSON.stringify(rScopeNone))

/** ── 10. route GET /api/memory/reason (chung impl, qua reg()) ── */
function collectRoutes () {
  const map = new Map()
  const ctx = { connection: { fetch: { register: (r) => { map.set(`${r.path}|${(r.methods ?? []).join(',')}`, r); return () => {} } } } }
  return { map, ctx }
}
const w1 = collectRoutes()
registerMemoryRoutes(w1.ctx, tools, indexer, { readDigest: () => '' })
const reasonRoute = w1.map.get('/api/memory/reason|GET')
check('route GET /api/memory/reason đã đăng ký', reasonRoute !== undefined)
const okRes = await reasonRoute.fetch(new Request(`http://local/api/memory/reason?q=${encodeURIComponent('anh thích uống gì')}`))
const okBody = await okRes.json()
check('route reason trả 200 + answer + records', okRes.status === 200 && typeof okBody.answer === 'string' && okBody.records.includes(idCoffee), JSON.stringify(okBody).slice(0, 160))
const emptyRes = await reasonRoute.fetch(new Request('http://local/api/memory/reason?q='))
check('route reason thiếu q → 400 gọn', emptyRes.status === 400, String(emptyRes.status))

/** ── 11. CHẾ ĐỘ CHỈ-ĐỌC: reason vẫn chạy (đường đọc), route ghi vẫn bị chặn ── */
configureMemory({ repoPath: REPO, readOnly: true })
const llmRO = makeMockLlm(`Chỉ-đọc vẫn trả lời được [${idCoffee}].`)
const toolsRO = createMemoryTools({ llm: llmRO }, indexer, offline)
const rRO = await toolsRO.reason({ query: 'anh thích uống gì' })
check('readOnly: impl.reason vẫn trả answer + dẫn id', rRO.answer.includes('Chỉ-đọc') && rRO.records.includes(idCoffee), JSON.stringify(rRO))
const wRO = collectRoutes()
registerMemoryRoutes(wRO.ctx, toolsRO, indexer, { readDigest: () => '' })
const roReason = wRO.map.get('/api/memory/reason|GET')
const roRes = await roReason.fetch(new Request(`http://local/api/memory/reason?q=${encodeURIComponent('cà phê')}`))
check('readOnly: GET /api/memory/reason KHÔNG bị chặn (200)', roRes.status === 200, String(roRes.status))
const roWrite = wRO.map.get('/api/memory/correct|POST')
const roWriteRes = await roWrite.fetch(new Request('http://local/api/memory/correct', { method: 'POST', body: JSON.stringify({ id: idCoffee, reason: 'thử' }) }))
check('readOnly: route GHI (POST correct) vẫn bị chặn 403 — reg() nguyên vẹn', roWriteRes.status === 403, String(roWriteRes.status))
configureMemory({ repoPath: REPO, readOnly: false })

console.log(`\nKẾT QUẢ reason: ${passed} OK / ${failed} FAIL`)
console.log(`(thư mục test: ${HOME})`)
if (failed > 0) process.exitCode = 1