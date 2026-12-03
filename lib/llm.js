/**
 * dsh-memory/lib/llm.js — tầng gọi LLM dùng chung (GĐ A reason + GĐ C distill).
 *
 * Tách từ tools.js (11/11, GĐ C) để auto-capture TÁI DỤNG đúng đường chọn model rẻ
 * + gom stream của memory_reason, không nhân bản code. Chỉ nhận service `ctx.llm`
 * (inject 'llm') qua tham số; plugin link không có node_modules nên KHÔNG import
 * package core — từ 15/11 có thêm 2 module node: chuẩn (fs/path) cho SỔ ROUTE.
 */
import fs from 'node:fs'
import path from 'node:path'

function bad (message) { throw new Error(`memory: ${message}`) }

/** Model RẺ nhận diện theo tên (flash/mini/lite…) — cùng tinh thần chọn route của session-title-llm. */
export const CHEAP_MODEL_RE = /flash|mini|lite|haiku|nano|small|cheap|air/i

/**
 * Sổ đường dẫn LLM (15/11): ghi mỗi lần llmText thử một route vào
 * `storages/memory-ops/llm-routes.log` — để lần sau pool Google hết quota còn CÓ BẰNG
 * CHỨNG route nào chết, route nào đỡ, thay vì đoán. Append-only, lỗi ghi sổ thì THINH
 * LẶNG bỏ qua (sổ phụ, không được chặn câu trả lời).
 * @returns {(route:{provider:string,model:string}, attempt:number, errorText:string|null) => void}
 */
export function makeRouteLogger (opsDir) {
  const file = typeof opsDir === 'string' && opsDir !== '' ? path.join(opsDir, 'llm-routes.log') : null
  return (route, attempt, errorText) => {
    if (file === null || !route) return
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tail = errorText === null || errorText === undefined
        ? 'ok'
        : `error=${String(errorText).replace(/\s+/g, ' ').slice(0, 160)}`
      fs.appendFileSync(file, `${new Date().toISOString()} attempt=${attempt} ${route.provider}/${route.model} ${tail}\n`)
    } catch { /* sổ phụ — không báo lỗi, không chặn call */ }
  }
}

/**
 * Chọn route model rẻ từ các provider ĐÃ đăng ký trong ctx.llm (không import package
 * core — plugin link không có node_modules).
 *
 * 16/11/2026 (anh Minh chốt "chỉ dùng 2 model"): memory reason/distill CHỈ đi
 *   vilao/deepseek-v4.1-flash → ai-box/qwen4-max
 * (model flash rẻ/nhanh của Vilao trước, qwen4-max đỡ khi Vilao lỗi). Các provider
 * khác (gemini, ai-box model cũ) không còn là route TỰ ĐỘNG.
 */
/**
 * 15/11: TRƯỚC đây chỉ trả MỘT route — pool Google hết quota là memory_reason/distill
 * chết luôn (cùng bệnh đã làm chết 3 subagent research hôm 15/11). Nay trả DANH SÁCH
 * theo thứ tự ưu tiên để llmText thử cái kế tiếp khi cái trước hỏng.
 * @returns {Promise<Array<{provider: string, model: string}>>} 1–MAX_ROUTES route
 */
export async function pickReasonRoutes (llm) {
  const providers = typeof llm.listProviders === 'function' ? llm.listProviders() : []
  if (!Array.isArray(providers) || providers.length === 0) bad('không có provider LLM nào đang đăng ký')
  const ids = new Set(providers.map(p => p?.id))
  // Thứ tự ưu tiên cố định: Vilao (rẻ, ~290 tok/s) rồi AI BOX qwen4-max (đỡ khi hỏng).
  const PREFERRED = [
    { provider: 'vilao', model: 'deepseek-v4.1-flash' },
    { provider: 'ai-box', model: 'qwen4-max' }
  ]
  const routes = PREFERRED.filter(r => ids.has(r.provider))
  if (routes.length === 0) bad('không có provider vilao/ai-box đang đăng ký — không tổng hợp được câu trả lời')
  return routes
}

/** Giữ tên cũ cho caller cũ: route ưa tiên số 1. */
export async function pickReasonRoute (llm) {
  return (await pickReasonRoutes(llm))[0]
}

/**
 * 1 LLM call → gom text trả về. Cách gọi copy từ dsh-session-title-llm (đã kiểm chứng
 * ở GĐ A): prepareCall(config, signal, configure) → stream(options). configure tắt
 * reasoning khi model hỗ trợ 'off' (rẻ + nhanh). Gom text-delta theo index (thứ tự
 * stream); block-end chỉ dùng khi protocol không gửi delta. finish error/aborted →
 * lỗi gọn; text rỗng → lỗi gọn. Ném Error khi hỏng — caller tự quyết định thử lại.
 *
 * @param {object} llm service ctx.llm
 * @param {{provider: string, model: string}|Array<{provider: string, model: string}>} route
 *   một route, hoặc DANH SÁCH route từ pickReasonRoutes (15/11: thử cái kế tiếp khi
 *   cái trước lỗi — pool Google hết quota thì tự rơi sang AI BOX, không chết cả lần)
 * @param {{system: string, user: string, maxTokens?: number, timeoutMs?: number}} opts
 * @returns {Promise<string>} text đã gom (trim)
 */
export async function llmText (llm, route, opts) {
  const maxTokens = Number.isFinite(opts?.maxTokens) ? opts.maxTokens : 1024
  const timeoutMs = Number.isFinite(opts?.timeoutMs) ? opts.timeoutMs : 60000
  const routes = (Array.isArray(route) ? route : [route]).filter(r => r && typeof r.provider === 'string' && typeof r.model === 'string')
  if (routes.length === 0) bad('không có route LLM hợp lệ để gọi')
  const failures = []
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i]
    try {
      const text = await llmTextOnce(llm, r, opts, maxTokens, timeoutMs)
      if (typeof opts?.note === 'function') opts.note(r, i + 1, null)
      return text
    } catch (e) {
      const msg = String(e?.message ?? e).slice(0, 160)
      failures.push(`${r.provider}/${r.model}: ${msg}`)
      if (typeof opts?.note === 'function') opts.note(r, i + 1, msg)
      // Thử route kế tiếp với MỌI lỗi của route trước (hết quota /
      // quá tải / từ chối / timeout), KHÔNG thử lại khi aborted theo ý người gọi.
      if (i >= routes.length - 1) break
    }
  }
  bad(`LLM cả ${failures.length} route đều lỗi — ${failures.join(' | ')}`)
}

/** Một lần gọi duy nhất trên một route; ném Error gọn khi hỏng để llmText thử route sau. */
async function llmTextOnce (llm, route, opts, maxTokens, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs)
  const call = await llm.prepareCall({ ...route, maxTokens }, signal, (controls, model) => {
    const efforts = model?.reasoning?.efforts
    if (Array.isArray(efforts) && efforts.some((e) => e?.id === 'off')) return { ...controls, reasoningEffort: 'off' }
    return controls
  })
  const options = {
    ...call.config,
    system: opts?.system,
    messages: [{ role: 'user', content: [{ type: 'text', text: String(opts?.user ?? '') }] }],
    signal
  }
  const parts = new Map()
  let finish = null
  for await (const chunk of call.stream(options)) {
    signal.throwIfAborted()
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
      parts.set(chunk.index, (parts.get(chunk.index) ?? '') + chunk.text)
    } else if (chunk?.type === 'block-end' && chunk.block?.type === 'text' && !parts.has(chunk.index)) {
      parts.set(chunk.index, String(chunk.block.text ?? ''))
    } else if (chunk?.type === 'finish') {
      finish = chunk.reason
    }
  }
  if (finish !== null && (finish.kind === 'error' || finish.kind === 'aborted')) {
    bad(`LLM lỗi: ${finish.failure?.message ?? finish.kind}`)
  }
  const text = [...parts.values()].join('\n').trim()
  if (text === '') bad('LLM trả về rỗng — thử lại hoặc kiểm tra provider')
  return text
}