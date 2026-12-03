/**
 * dsh-memory/lib/embed.js — client AI BOX (embeddings + rerank).
 * Key lấy qua ctx.credentials.resolve('AI_BOX_API_KEY') — không bao giờ ghi key ra file/log.
 * Mọi lỗi throw; caller (indexer) tự suy biến về FTS (SPEC §5, P5).
 */

const API_BASE = 'https://api.ai-box.vn/v1'
const EMBED_MODEL = 'qwen3.7-text-embedding'
const RERANK_MODEL = 'qwen3-rerank'
const TIMEOUT_MS = 20000

export function createEmbedClient (resolveRef) {
  let cachedKey = null
  let keyAt = 0

  async function apiKey () {
    if (cachedKey && Date.now() - keyAt < 5 * 60 * 1000) return cachedKey
    const ref = typeof resolveRef === 'function' ? await resolveRef('AI_BOX_API_KEY') : undefined
    const value = ref && typeof ref === 'object' ? ref.value : ref
    if (typeof value !== 'string' || value === '') {
      throw new Error('credentials: AI_BOX_API_KEY chưa cấu hình')
    }
    cachedKey = value
    keyAt = Date.now()
    return value
  }

  async function post (endpoint, body) {
    const key = await apiKey()
    const res = await fetch(API_BASE + endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new Error(`AI BOX ${endpoint} HTTP ${res.status}: ${detail.slice(0, 200)}`)
    }
    return res.json()
  }

  /** Embed danh sách văn bản → mảng vector (cùng thứ tự). */
  async function embed (texts) {
    const data = await post('/embeddings', { model: EMBED_MODEL, input: texts })
    const rows = data?.data
    if (!Array.isArray(rows) || rows.length !== texts.length) {
      throw new Error('AI BOX /embeddings: phản hồi thiếu data')
    }
    return rows.map((r) => r.embedding)
  }

  /** Rerank: query + documents → [{index, relevance_score}] theo thứ tự giảm dần. */
  async function rerank (query, documents) {
    const data = await post('/rerank', { model: RERANK_MODEL, query, documents })
    const rows = data?.results
    if (!Array.isArray(rows)) throw new Error('AI BOX /rerank: phản hồi thiếu results')
    return rows
      .map((r) => ({ index: r.index, score: r.relevance_score }))
      .sort((a, b) => b.score - a.score)
  }

  return { embed, rerank }
}
