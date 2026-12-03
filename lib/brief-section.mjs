/**
 * dsh-memory/lib/brief-section.mjs — section system prompt "brief đầu phiên" (13/11).
 *
 * Vì sao tách riêng khỏi index.js: DSH gọi `text(context)` lại **mỗi bước** của mỗi lượt
 * (xem dsh-system-prompt: `text: typeof section.text === 'function' ? section.text(ctx) : …`).
 * Nếu nội dung đổi giữa các bước thì prompt projection ghi thêm node system mới và model
 * thấy CẢ bản cũ lẫn bản mới. Nên: tính MỘT lần cho mỗi phiên, giữ nguyên chuỗi đó suốt phiên,
 * dọn khi phiên bị huỷ.
 *
 * Tách file để test được bằng context giả (không cần dựng cả plugin).
 */

/**
 * @param {{sessionBrief: (opts?: object) => {text: string, data: object}}} impl
 * @param {{maxChars?: number, logger?: (msg: string) => void}} [opts]
 * @returns {{name: string, order: number, interpolate: boolean, text: (context: object) => string, cacheSize: () => number, forget: (id: string) => void}}
 */
export function createSessionBriefSection (impl, opts = {}) {
  const logger = opts.logger ?? (() => {})
  const cache = new Map()
  const maxChars = Number.isFinite(opts.maxChars) ? opts.maxChars : 700

  return {
    name: 'memory-session-brief',
    order: 655,
    interpolate: false,
    text (context) {
      try {
        const sessionId = context?.agent?.session?.id ?? 'global'
        const hit = cache.get(sessionId)
        if (hit !== undefined) return hit
        const brief = impl.sessionBrief({ maxChars })
        const text = typeof brief?.text === 'string' ? brief.text : ''
        cache.set(sessionId, text)
        return text
      } catch (e) {
        logger(`không dựng được brief đầu phiên: ${e.message}`)
        return ''
      }
    },
    cacheSize: () => cache.size,
    forget: (id) => cache.delete(id ?? 'global')
  }
}
