/**
 * dsh-memory/lib/fold.js — bỏ dấu tiếng Việt để tìm không cần dấu (4/11).
 *
 * Vì sao cần: tokenizer mặc định `unicode61` của FTS5 CÓ bỏ dấu nguyên âm
 * ("cà phê" → token ca|phe), nhưng nó KHÔNG gập đ→d, và tokenizer giữ nguyên dạng
 * ký tự dựng sẵn/tổ hợp khác nhau. Đo thật 4/11 trên node:sqlite 24.21:
 *   "ca phe"  → khớp "cà phê"
 *   "bo nho"  → TRƯỢT "bộ nhớ"   (bộ gõ dựng sẵn ≠ ộ tổ hợp)
 *   "da lat" → TRƯỢT "Đà Lạt"
 *   "duong"   → TRƯỢT cả "đường" và "dường"  (đ còn nguyên)
 * Không đụng API của plugin nào, và KHÔNG plugin DSH nào đã làm (đã đọc 6 repo
 * memory: chỉ seriousz158/dsh-memory xử lý CJK bigram, không có ca tiếng Việt).
 *
 * Cách làm: chuẩn hoá NFD → bỏ khối dấu tổ hợp (U+0300–U+036F) → đ→d, Đ→D.
 * Idempotent: fold(fold(x)) === fold(x).
 */

const MARKS = /[\u0300-\u036f]/g

export function fold (text) {
  if (typeof text !== 'string' || text === '') return ''
  return text
    .normalize('NFD')
    .replace(MARKS, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFC')
}

/** Có dấu khác bản gốc không — dùng để biết query đã là dạng không dấu chưa. */
export function hasMarks (text) {
  if (typeof text !== 'string') return false
  return fold(text) !== text.normalize('NFC')
}

export default { fold, hasMarks }
