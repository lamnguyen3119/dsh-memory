/**
 * dsh-memory/lib/wikilink.js — sợi dây nằm NGAY TRONG câu văn (mức A, 20/10).
 *
 * Ý tưởng lấy từ ReMe / Obsidian: thay vì để máy đoán hai ký ức có liên quan không,
 * người viết (em) khai báo thẳng trong thân record:
 *
 *     "Chính sách dọn bộ nhớ ([[mem_20261018_0047]]) áp dụng cho cả mirror laptop."
 *     "Anh không muốn duyệt tay ([[mem_20261020_0007|thói quen duyệt bộ nhớ]])."
 *
 * Cú pháp:
 *   [[mem_20261020_0007]]                  → cạnh `related` tới record đó
 *   [[mem_20261020_0007|nhãn đọc được]]     → y hệt, phần sau dấu | chỉ để người đọc hiểu
 *
 * Vì sao KHÔNG cho chọn kind trong wikilink: `kind` là chuyện của máy (supports /
 * contradicts / insight_from) và đã có `memory_link` lo. Wikilink giữ đúng một nghĩa
 * "có nhắc tới" để không phải nhớ thêm cú pháp.
 *
 * Hàm ở đây THUẦN (không đọc/ghi đĩa) để test được không cần repo.
 */

/** Mã record: `mem_YYYYMMDD_NNNN` (store sinh ra đúng dạng này). */
const ID_RE = /mem_[0-9]{8}_[0-9]{4}/g
/** `[[id]]` hoặc `[[id|nhãn]]` — nhãn không được chứa `]]`. */
const WIKILINK_RE = /\[\[\s*(mem_[0-9]{8}_[0-9]{4})\s*(?:\|([^\]]{0,120}))?\]\]/g

/**
 * Trích mọi đích wikilink trong một chuỗi.
 * @returns {{id: string, label: string|null, raw: string}[]} đã khử trùng theo id, giữ thứ tự
 */
export function parseWikiLinks (text) {
  if (typeof text !== 'string' || text === '') return []
  const seen = new Set()
  const out = []
  // reset lastIndex vì WIKILINK_RE có cờ g và được dùng lại nhiều lần
  WIKILINK_RE.lastIndex = 0
  let m
  while ((m = WIKILINK_RE.exec(text)) !== null) {
    const id = m[1]
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ id, label: m[2] ? m[2].trim() : null, raw: m[0] })
  }
  return out
}

/**
 * Gom wikilink từ MỌI chỗ có thể nhắc tới record khác trong một record:
 * `statement`, `body`, và cả `statement` của từng phần tử `corroborated_by` (nếu có).
 * Không quét chính trường `links` — đó là nơi cạnh đã được lưu, quét lại sẽ tự nhân đôi.
 *
 * @returns {{id: string, label: string|null}[]} đã khử trùng, đã bỏ id trùng với `selfId`
 */
export function extractWikiTargets (rec, selfId) {
  if (!rec || typeof rec !== 'object') return []
  const buckets = []
  if (typeof rec.statement === 'string') buckets.push(rec.statement)
  if (typeof rec.body === 'string') buckets.push(rec.body)
  if (Array.isArray(rec.tags)) buckets.push(rec.tags.filter((t) => typeof t === 'string').join(' '))
  const merged = new Map()
  for (const text of buckets) {
    for (const link of parseWikiLinks(text)) {
      if (selfId !== undefined && link.id === selfId) continue
      if (merged.has(link.id)) continue
      merged.set(link.id, link)
    }
  }
  return [...merged.values()]
}

/** Có ít nhất một wikilink không (dùng để bỏ qua nhanh đường ghi). */
export function hasWikiLinks (rec, selfId) {
  return extractWikiTargets(rec, selfId).length > 0
}

/** Mọi mã record xuất hiện trong chuỗi (kể cả không bọc [[ ]]) — dùng cho chẩn đoán. */
export function bareIds (text) {
  if (typeof text !== 'string') return []
  ID_RE.lastIndex = 0
  return [...new Set(text.match(ID_RE) ?? [])]
}
