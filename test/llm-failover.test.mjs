/**
 * Test 15/11 — failover route LLM của memory (lib/llm.js).
 * Bối cảnh: pool Google 5 account hết quota làm memory_reason/distill chết hẳn
 * (cùng bệnh với 3 subagent research hôm 15/11). Từ 15/11 pickReasonRoutes trả
 * (cùng bệnh với 3 subagent research hôm 15/11). Từ 15/11 pickReasonRoutes trả danh
 * sách route và llmText tự thử route kế tiếp.
 * chạy mock, KHÔNG gọi API thật.
 *
 *   node test/llm-failover.test.mjs
 */
import assert from 'node:assert/strict'

let passed = 0
let failed = 0
function check (label, condition, detail) {
  if (condition) { passed += 1; console.log(`  OK   ${label}`) } else { failed += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

const { pickReasonRoutes, pickReasonRoute, llmText } = await import('../lib/llm.js')

/**
 * Mock ctx.llm. `broken` = tập provider luôn lỗi. Lỗi mô phỏng đúng hai dạng thật gặp:
 * prepareCall ném (429 quota) và finish reason kind='error'.
 */
function makeLlm ({ broken = [], finishError = [] } = {}) {
  const calls = []
  const providers = [
    { id: 'other', name: 'Other' },
    { id: 'gemini', name: 'Gemini (AI Pro)' },
    { id: 'ai-box', name: 'AI BOX' },
    { id: 'vilao', name: 'Vilao' }
  ]
  const models = {
    gemini: [
      { provider: 'gemini', id: 'claude-opus-4-6-thinking' },
      { provider: 'gemini', id: 'gemini-3.8-flash-tiered' },
      { provider: 'gemini', id: 'gemini-3-flash' }
    ],
    'ai-box': [
      { provider: 'ai-box', id: 'ds/deepseek-flash' },
      { provider: 'ai-box', id: 'qwen4-max-preview' },
      { provider: 'ai-box', id: 'qwen3.8-flash' }
    ],
    vilao: [{ provider: 'vilao', id: 'deepseek-v4.1-flash' }],
    other: [{ provider: 'other', id: 'expensive-model' }]
  }
  return {
    calls,
    listProviders: () => providers,
    listModels: async (provider) => models[provider] ?? [],
    prepareCall: async (config, signal, configure) => {
      const { provider, model, ...controls } = config
      const entry = { provider, model }
      calls.push(entry)
      if (broken.includes(provider)) throw new Error('429 quota exhausted')
      const modelInfo = { reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } }
      const selected = typeof configure === 'function' ? configure(controls, modelInfo) : controls
      const finalConfig = { provider, model, ...selected }
      return {
        config: finalConfig,
        stream: async function * () {
          if (finishError.includes(provider)) {
            yield { type: 'finish', reason: { kind: 'error', failure: { message: 'upstream unavailable' } } }
            return
          }
          yield { type: 'text-delta', index: 0, text: `tra-loi-tu:${provider}/${model}` }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
    }
  }
}

// 1 — pickReasonRoutes (16/11/2026: CHỈ 2 model) — Vilao flash trước, qwen4-max đỡ
{
  const llm = makeLlm()
  const routes = await pickReasonRoutes(llm)
  check('pickReasonRoutes tra dung 2 route', routes.length === 2, `duoc ${routes.length}`)
  check('route 1 = vilao/deepseek-v4.1-flash (re + nhanh nhat)', routes[0]?.provider === 'vilao' && routes[0]?.model === 'deepseek-v4.1-flash', JSON.stringify(routes[0]))
  check('route 2 = ai-box/qwen4-max (lop failover)', routes[1]?.provider === 'ai-box' && routes[1]?.model === 'qwen4-max', JSON.stringify(routes[1]))
  check('khong con route gemini / model cu nao', !routes.some(r => r.provider !== 'vilao' && r.provider !== 'ai-box'), JSON.stringify(routes))
  check('khong co route nao trung lap', new Set(routes.map(r => `${r.provider}/${r.model}`)).size === routes.length)
  const one = await pickReasonRoute(llm)
  check('pickReasonRoute (ten cu) van tra route dau — tuong thich nguoc', one?.provider === 'vilao' && one?.model === 'deepseek-v4.1-flash', JSON.stringify(one))
}

// 2 — failover khi provider đầu ném lỗi quota
{
  const llm = makeLlm({ broken: ['vilao'] })
  const routes = await pickReasonRoutes(llm)
  const text = await llmText(llm, routes, { system: 's', user: 'u' })
  check('vilao loi 429 → llmText van tra duoc text (roi sang AI BOX)', typeof text === 'string' && text.startsWith('tra-loi-tu:ai-box/'), text)
  check('goi dung 2 lan (vilao that bai, ai-box thanh cong)', llm.calls.length === 2, `calls=${llm.calls.length}`)
  check('lan goi thu hai la ai-box', llm.calls[1]?.provider === 'ai-box', JSON.stringify(llm.calls[1]))
}

// 3 — failover khi stream ket thuc bang finish kind='error' (khong phai throw)
{
  const llm = makeLlm({ finishError: ['vilao'] })
  const routes = await pickReasonRoutes(llm)
  const text = await llmText(llm, routes, { system: 's', user: 'u' })
  check('finish kind=error o route 1 → thu route 2', text.startsWith('tra-loi-tu:ai-box/'), text)
}

// 4 — tat ca cung loi: bao loi gom, khong im lang tra text rong
{
  const llm = makeLlm({ broken: ['vilao', 'ai-box'] })
  const routes = await pickReasonRoutes(llm)
  let msg = ''
  try { await llmText(llm, routes, { system: 's', user: 'u' }) } catch (e) { msg = String(e.message ?? e) }
  check('loi duoc giong lai du cac route da thu', /cả \d+ route đều lỗi/.test(msg), msg)
  check('thong bao loi co ten route', msg.includes('vilao/') && msg.includes('ai-box/'), msg)
  check('khong vo van tra text rong', msg !== '')
}

// 5 — tuong thich nguoc: truyen MOT route (kieu cu) van chay
{
  const llm = makeLlm()
  const text = await llmText(llm, { provider: 'ai-box', model: 'qwen3.8-flash' }, { system: 's', user: 'u' })
  check('llmText con nhan MOT route (caller cu)', text === 'tra-loi-tu:ai-box/qwen3.8-flash', text)
}

// 6 — chi co mot provider trong catalog: khong bi crash vi danh sach 1 phan tu
{
  const llm = makeLlm()
  llm.listProviders = () => [{ id: 'vilao', name: 'Vilao' }]
  const routes = await pickReasonRoutes(llm)
  // 16/11: danh sách ưu tiên cố định — chỉ provider đang đăng ký mới vào route.
  check('chi co Vilao → dung 1 route va la vilao', routes.length === 1 && routes[0].provider === 'vilao', JSON.stringify(routes))
  const text = await llmText(llm, routes, { system: 's', user: 'u' })
  check('route duy nhat thanh cong thi tra text', text.startsWith('tra-loi-tu:vilao/'), text)
  const llmNone = makeLlm()
  llmNone.listProviders = () => [{ id: 'gemini', name: 'Gemini' }]
  let msg = ''
  try { await pickReasonRoutes(llmNone) } catch (e) { msg = String(e.message ?? e) }
  check('khong co vilao/ai-box → bao loi ro rang (khong im lang)', /vilao\/ai-box/.test(msg), msg)
}

// 7 — so route (llm-routes.log): phai ghi duoc ca lan loi lan lan thanh cong
{
  const fs = await import('node:fs')
  const os = await import('node:os')
  const paths = await import('node:path')
  const dir = fs.mkdtempSync(paths.join(os.tmpdir(), 'mem-routes-'))
  const note = (await import('../lib/llm.js')).makeRouteLogger(dir)
  const llm = makeLlm({ broken: ['vilao'] })
  const routes = await pickReasonRoutes(llm)
  await llmText(llm, routes, { system: 's', user: 'u', note })
  const log = fs.readFileSync(paths.join(dir, 'llm-routes.log'), 'utf8')
  const lines = log.trim().split('\n')
  check('so route ghi 2 dong (1 loi + 1 ok)', lines.length === 2, JSON.stringify(lines))
  check('dong 1 = vilao voi error=...', /^\d{4}-.*attempt=1 vilao\/.+ error=/.test(lines[0]), lines[0])
  check('dong 2 = ai-box voi ok', /attempt=2 ai-box\/.+ ok$/.test(lines[1]), lines[1])
  check('ko dang chu xuong dong trong error', !/\n/.test(lines[0]))
  // makeRouteLogger khong duoc lam bai cuoc goi khi thu muc ghi hong
  const noteBad = (await import('../lib/llm.js')).makeRouteLogger(paths.join(dir, 'nope', 'deep'))
  fs.mkdirSync(paths.join(dir, 'nope'), { recursive: true })
  fs.writeFileSync(paths.join(dir, 'nope', 'deep'), 'not-a-dir')
  let threw = false
  try { await llmText(makeLlm(), [{ provider: 'ai-box', model: 'qwen3.8-flash' }], { system: 's', user: 'u', note: noteBad }) } catch (e) { threw = true }
  check('so route hong (duong ghi bi danh kiem) van KHONG lam chet cuoc goi LLM', !threw)
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(`\nKẾT QUẢ llm-failover: ${passed} OK / ${failed} FAIL`)
process.exit(failed === 0 ? 0 : 1)
