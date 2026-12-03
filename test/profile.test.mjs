/**
 * Test tab HỒ SƠ (UPGRADE-DESIGN §7.1, 12/11) — impl.profile + 2 route /api/memory/profile.
 * Chạy trong DSH_HOME tạm + repo tạm — KHÔNG đụng dữ liệu thật, KHÔNG gọi API thật
 * (ctx.llm mock theo đúng chữ ký reason.test.mjs; embed/rerank offline).
 *
 * Kiểm: GET đọc cache (kể cả readOnly) / POST refresh chặn readOnly 403 / LLM mock →
 * JSON dẫn id thật / id bịa + nhận định KHÔNG dẫn chứng bị loại (không bịa tuổi) /
 * cache ghi-đọc / chọn đúng nguồn record (self+preference+life+person, trần 60) /
 * repo trống → không tốn LLM / lỗi LLM + thiếu ctx.llm → lỗi gọn.
 *
 *   node test/profile.test.mjs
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

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-profile-'))
fs.mkdirSync(path.join(HOME, 'storages'), { recursive: true })
const REPO = path.join(HOME, 'memory')
fs.mkdirSync(path.join(REPO, 'records'), { recursive: true })

process.env.DSH_HOME = HOME
process.env.DSH_MEMORY_REPO = REPO
process.env.DSH_MEMORY_READONLY = '0'

const { configureMemory, ensureRepo, listRecords, writeRecordAndCommit, OPS } = await import('../lib/store.js')
const { createIndexer } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')
const { registerMemoryRoutes } = await import('../lib/web.js')

configureMemory({ repoPath: REPO, readOnly: false })
await ensureRepo()
const offline = { embed: async () => { throw new Error('offline') }, rerank: async () => { throw new Error('offline') } }
const indexer = createIndexer(offline)

/** Mock ctx.llm phỏng theo chữ ký thật (như reason.test.mjs). */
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
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: reply.slice(0, mid) }
          yield { type: 'text-delta', index: 0, text: reply.slice(mid) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
    }
  }
}

/** ── seed: 7 record đủ nhóm nguồn + nhiễu (ghi thẳng store, git thật repo tạm) ── */
const seed = [
  { id: 'mem_20260101_0001', type: 'fact', scope: 'self', statement: 'Anh Minh thích cà phê sáng', confidence: 0.5, status: 'active' },
  { id: 'mem_20260102_0001', type: 'preference', scope: 'life/so-thich', statement: 'Anh không thích UI kiểu chatbot', confidence: 0.9, status: 'active', pinned: true },
  { id: 'mem_20260103_0001', type: 'fact', scope: 'life/su-kien', statement: 'Sinh nhật tối 29/10 tại quán quen', confidence: 0.6, status: 'active' },
  { id: 'mem_20260104_0001', type: 'relationship', scope: 'person/le', statement: 'Chị Lệ là Trưởng xưởng may 5', confidence: 0.7, status: 'active' },
  // nhiễu: project fact + knowledge procedure + pending — KHÔNG được vào hồ sơ
  { id: 'mem_20260105_0001', type: 'fact', scope: 'project/acme', statement: 'Acme chia hai khối AGS WGS', confidence: 0.95, status: 'active' },
  { id: 'mem_20260106_0001', type: 'procedure', scope: 'knowledge/dsh', statement: 'Quy trình dựng index dẫn xuất', confidence: 0.9, status: 'active' },
  { id: 'mem_20260107_0001', type: 'fact', scope: 'self', statement: 'Record chờ duyệt không vào hồ sơ', confidence: 0.9, status: 'pending_review' }
]
for (const r of seed) {
  await writeRecordAndCommit({ ...r, tags: [], observed_at: r.id.slice(4, 12).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') + 'T08:00:00.000Z', source: { kind: 'user_statement', ref: 'session/test', at: '2026-01-01T00:00:00.000Z' }, body: '' }, `test: seed ${r.id}`)
}
await indexer.rebuild(await listRecords())
const [idA, idB, idC, idD] = seed.map((r) => r.id)

function collectRoutes () {
  const map = new Map()
  const ctx = { connection: { fetch: { register: (r) => { map.set(`${r.path}|${(r.methods ?? []).join(',')}`, r); return () => {} } } } }
  return { map, ctx }
}

/** ── 1. GET khi chưa có cache → profile null, KHÔNG gọi LLM ── */
const llm0 = makeMockLlm('{}')
const tools0 = createMemoryTools({ llm: llm0 }, indexer, offline)
const w0 = collectRoutes()
registerMemoryRoutes(w0.ctx, tools0, indexer, { readDigest: () => '' })
const getRoute = w0.map.get('/api/memory/profile|GET')
const postRoute = w0.map.get('/api/memory/profile/refresh|POST')
check('route GET /api/memory/profile đã đăng ký', getRoute !== undefined)
check('route POST /api/memory/profile/refresh đã đăng ký', postRoute !== undefined)
const empty = await (await getRoute.fetch(new Request('http://local/api/memory/profile'))).json()
check('GET chưa cache: 200 + profile null + cached false', empty.profile === null && empty.cached === false, JSON.stringify(empty))
check('GET chưa cache: KHÔNG tốn LLM call', llm0.calls.length === 0, String(llm0.calls.length))

/** ── 2. POST refresh: LLM mock → JSON hồ sơ dẫn id thật, lọc id bịa + nhận định thiếu dẫn chứng ── */
const profileJson = {
  tong_quan: `Anh Minh thích cà phê sáng [${idA}] và ghét UI chatbot [${idB}].`,
  tinh_cach: [
    { nhan_dinh: 'Kỹ tính khi chọn công cụ', records: [idB] },
    { nhan_dinh: 'Nhận định không dẫn chứng', records: [] },
    { nhan_dinh: 'Nhận định dẫn id ma', records: ['mem_20990101_9999'] },
    'Nhận định dạng chuỗi trần không records'
  ],
  thoi_quen: [{ nhan_dinh: 'Uống cà phê buổi sáng', records: [idA, 'mem_20990101_9999'] }],
  so_thich: [],
  cong_viec: [{ nhan_dinh: 'Quản lý bộ phận IE & RD', records: [idC] }],
  doi_song: [{ nhan_dinh: 'Tổ chức sinh nhật tại quán quen', records: [idC] }],
  nhan_khau: [{ nhan_dinh: 'Năm nay 40 tuổi', records: [] }]
}
const llm1 = makeMockLlm(JSON.stringify(profileJson))
const tools1 = createMemoryTools({ llm: llm1 }, indexer, offline)
const w1 = collectRoutes()
registerMemoryRoutes(w1.ctx, tools1, indexer, { readDigest: () => '' })
const res1 = await w1.map.get('/api/memory/profile/refresh|POST').fetch(new Request('http://local/api/memory/profile/refresh', { method: 'POST', body: '{}' }))
const out1 = await res1.json()
check('refresh: 200 + có profile', res1.status === 200 && out1.profile !== null, JSON.stringify(out1).slice(0, 120))
check('refresh: tong_quan giữ nguyên văn', out1.profile.tong_quan.includes('cà phê sáng'), out1.profile.tong_quan)
check('refresh: nhận định hợp lệ giữ + dẫn đúng id', out1.profile.tinh_cach.length === 1 && out1.profile.tinh_cach[0].records[0] === idB, JSON.stringify(out1.profile.tinh_cach))
check('refresh: id bịa bị lọc khỏi records', out1.profile.thoi_quen[0].records.length === 1 && out1.profile.thoi_quen[0].records[0] === idA, JSON.stringify(out1.profile.thoi_quen))
check('KHÔNG bịa: nhan_khau đoán tuổi không dẫn chứng → mảng rỗng', Array.isArray(out1.profile.nhan_khau) && out1.profile.nhan_khau.length === 0, JSON.stringify(out1.profile.nhan_khau))
check('refresh: đủ 6 mục + tong_quan', ['tinh_cach', 'thoi_quen', 'so_thich', 'cong_viec', 'doi_song', 'nhan_khau'].every((k) => Array.isArray(out1.profile[k])), Object.keys(out1.profile).join(','))
check('refresh: record_count = 4 nguồn hợp lệ (self/preference/life/person)', out1.record_count === 4, String(out1.record_count))
check('refresh: generated_at là ISO hợp lệ', !Number.isNaN(Date.parse(out1.generated_at)), out1.generated_at)

/** ── 3. chọn model rẻ + reasoning off + prompt chống bịa + nguồn record đúng ── */
check('route chọn provider vilao + model rẻ deepseek-v4.1-flash', llm1.calls[0]?.config.provider === 'vilao' && llm1.calls[0]?.config.model === 'deepseek-v4.1-flash', JSON.stringify(llm1.calls[0]?.config))
check('reasoningEffort = off', llm1.calls[0]?.config.reasoningEffort === 'off', JSON.stringify(llm1.calls[0]?.config))
const sys = llm1.calls[0]?.options?.system ?? ''
check('system prompt: khuôn JSON + KHÔNG bịa + dẫn id', sys.includes('tong_quan') && sys.includes('KHÔNG bịa') && sys.includes('mem_YYYYMMDD_NNNN'), sys.slice(0, 100))
const userText = llm1.calls[0]?.options?.messages?.[0]?.content?.[0]?.text ?? ''
check('nguồn gồm record self/preference/life/person', userText.includes(idA) && userText.includes(idB) && userText.includes(idC) && userText.includes(idD))
check('nguồn KHÔNG lẫn project fact / knowledge / pending', !userText.includes('mem_20260105_0001') && !userText.includes('mem_20260106_0001') && !userText.includes('mem_20260107_0001'))
check('nguồn ưu tiên GHIM trước (B đứng đầu khối record)', userText.indexOf(`[${idB}]`) < userText.indexOf(`[${idA}]`), userText.slice(0, 120))

/** ── 4. cache ghi xuống storages + GET đọc lại KHÔNG gọi LLM ── */
const cachePath = path.join(OPS, 'profile.json')
check('cache ghi đúng storages/memory-ops/profile.json', fs.existsSync(cachePath))
const cacheRaw = JSON.parse(fs.readFileSync(cachePath, 'utf8'))
check('cache đủ {profile, generated_at, record_count}', cacheRaw.profile && cacheRaw.generated_at === out1.generated_at && cacheRaw.record_count === 4, JSON.stringify(Object.keys(cacheRaw)))
const callsBefore = llm1.calls.length
const cached = await (await w1.map.get('/api/memory/profile|GET').fetch(new Request('http://local/api/memory/profile'))).json()
check('GET đọc cache: profile + cached true', cached.cached === true && cached.profile.tinh_cach.length === 1 && cached.generated_at === out1.generated_at)
check('GET đọc cache: KHÔNG gọi thêm LLM', llm1.calls.length === callsBefore, `${llm1.calls.length} vs ${callsBefore}`)

/** ── 5. JSON lẫn fence ```json``` vẫn parse được ── */
const llmFence = makeMockLlm('```json\n' + JSON.stringify({ tong_quan: 'Tổng quan fenced', tinh_cach: [{ nhan_dinh: 'Có dẫn chứng', records: [idA] }], thoi_quen: [], so_thich: [], cong_viec: [], doi_song: [], nhan_khau: [] }) + '\n```')
const toolsFence = createMemoryTools({ llm: llmFence }, indexer, offline)
const fenced = await toolsFence.profile({ refresh: true })
check('fence ```json``` parse được', fenced.profile.tong_quan === 'Tổng quan fenced' && fenced.profile.tinh_cach[0].records[0] === idA, JSON.stringify(fenced.profile).slice(0, 120))

/** ── 6. LLM lỗi → lỗi gọn, cache KHÔNG bị đè ── */
const genBefore = JSON.parse(fs.readFileSync(cachePath, 'utf8')).generated_at
const toolsErr = createMemoryTools({ llm: makeMockLlm('', { mode: 'error-finish' }) }, indexer, offline)
await assert.rejects(() => toolsErr.profile({ refresh: true }), /LLM lỗi/u)
check('LLM finish error → lỗi gọn', true)
check('LLM lỗi: cache giữ nguyên bản trước', JSON.parse(fs.readFileSync(cachePath, 'utf8')).generated_at === genBefore)
const toolsBadJson = createMemoryTools({ llm: makeMockLlm('không phải json gì cả') }, indexer, offline)
await assert.rejects(() => toolsBadJson.profile({ refresh: true }), /hồ sơ/u)
check('LLM trả rác → lỗi gọn không crash', true)

/** ── 7. thiếu ctx.llm → lỗi gọn ── */
const toolsNoLlm = createMemoryTools(null, indexer, offline)
await assert.rejects(() => toolsNoLlm.profile({ refresh: true }), /ctx\.llm chưa sẵn sàng/u)
check('thiếu ctx.llm → lỗi gọn', true)
const noLlmRead = await toolsNoLlm.profile({})
check('thiếu ctx.llm vẫn ĐỌC cache được (đường đọc không cần LLM)', noLlmRead.cached === true && noLlmRead.profile !== null)

/** ── 8. CHẾ ĐỘ CHỈ-ĐỌC: GET vẫn 200, POST chặn 403, impl.refresh tự chặn ── */
configureMemory({ repoPath: REPO, readOnly: true })
const llmRO = makeMockLlm(JSON.stringify(profileJson))
const toolsRO = createMemoryTools({ llm: llmRO }, indexer, offline)
const wRO = collectRoutes()
registerMemoryRoutes(wRO.ctx, toolsRO, indexer, { readDigest: () => '' })
const roGet = await wRO.map.get('/api/memory/profile|GET').fetch(new Request('http://local/api/memory/profile'))
const roGetBody = await roGet.json()
check('readOnly: GET /profile vẫn 200 + đọc cache', roGet.status === 200 && roGetBody.cached === true, String(roGet.status))
const roPost = await wRO.map.get('/api/memory/profile/refresh|POST').fetch(new Request('http://local/api/memory/profile/refresh', { method: 'POST', body: '{}' }))
check('readOnly: POST refresh bị chặn 403 (reg() nguyên vẹn)', roPost.status === 403, String(roPost.status))
check('readOnly: refresh KHÔNG tốn LLM', llmRO.calls.length === 0, String(llmRO.calls.length))
await assert.rejects(() => toolsRO.profile({ refresh: true }), /chỉ-đọc/u)
check('readOnly: impl.profile(refresh) tự chặn ở tầng tool', true)
configureMemory({ repoPath: REPO, readOnly: false })

/** ── 8b. Hồ sơ TỰ làm mới trong consolidation đêm ("cập nhật định kỳ", 12/11) ── */
try { fs.unlinkSync(path.join(OPS, 'profile.json')) } catch {}
const llmNight = makeMockLlm(JSON.stringify(profileJson))
const toolsNight = createMemoryTools({ llm: llmNight }, indexer, offline)
const consNight = await toolsNight.consolidate({})
check('consolidate đêm có trường profile_refresh', consNight.profile_refresh != null, JSON.stringify(consNight.profile_refresh))
check('cache chưa có → đêm TỰ sinh lại hồ sơ (refreshed=true)', consNight.profile_refresh?.refreshed === true, JSON.stringify(consNight.profile_refresh))
check('hồ sơ đêm có gọi LLM (mock)', llmNight.calls.length >= 1, String(llmNight.calls.length))
check('cache hồ sơ ghi lại sau đêm', fs.existsSync(path.join(OPS, 'profile.json')))
check('hồ sơ đêm có nguồn record thật (không rỗng)', consNight.profile_refresh?.record_count >= 1, String(consNight.profile_refresh?.record_count))

/** ── 9. index trống → hồ sơ rỗng, KHÔNG gọi LLM, KHÔNG ghi cache ── */
await indexer.rebuild([]) // dọn SẠCH index (bước 8b consolidate có thể đã upsert thêm record)
const llmEmpty = makeMockLlm('{}')
const toolsEmpty = createMemoryTools({ llm: llmEmpty }, indexer, offline)
const genBefore9 = JSON.parse(fs.readFileSync(cachePath, 'utf8')).generated_at // mốc cache NGAY trước bước này (8b đã ghi cache mới)
const emptyOut = await toolsEmpty.profile({ refresh: true })
check('index trống: record_count 0 + các mục rỗng', emptyOut.record_count === 0 && emptyOut.profile.nhan_khau.length === 0 && emptyOut.profile.tong_quan === '', JSON.stringify(emptyOut).slice(0, 120))
check('index trống: KHÔNG tốn LLM call', llmEmpty.calls.length === 0, String(llmEmpty.calls.length))
check('index trống: KHÔNG ghi cache mới', JSON.parse(fs.readFileSync(cachePath, 'utf8')).generated_at === genBefore9)

/** ── 10. trần 60 record nguồn (upsert thẳng index — không cần git) ── */
for (let i = 0; i < 65; i++) {
  indexer.upsert({ id: `mem_202602${String(i + 1).padStart(2, '0')}_0001`, type: 'fact', scope: 'self', statement: `Ký ức self số ${i}`, status: 'active', confidence: 0.5, pinned: false, observed_at: '2026-02-01T00:00:00.000Z', tags: [], links: [] })
}
const llmCap = makeMockLlm(JSON.stringify({ tong_quan: 'x', tinh_cach: [], thoi_quen: [], so_thich: [], cong_viec: [], doi_song: [], nhan_khau: [] }))
const toolsCap = createMemoryTools({ llm: llmCap }, indexer, offline)
const capOut = await toolsCap.profile({ refresh: true })
check('trần 60 record nguồn khi có 65 record self', capOut.record_count === 60, String(capOut.record_count))
const capUser = llmCap.calls[0]?.options?.messages?.[0]?.content?.[0]?.text ?? ''
check('khối record gửi LLM đếm đúng 60', capUser.includes('(60)') && (capUser.match(/mem_2026/g) ?? []).length === 60, String((capUser.match(/mem_2026/g) ?? []).length))

console.log(`\nKẾT QUẢ profile: ${passed} OK / ${failed} FAIL`)
console.log(`(thư mục test: ${HOME})`)
if (failed > 0) process.exitCode = 1