// lib/toon.js — TOON encoder (Token-Oriented Object Notation, spec 4.4).
//
// 15/11, học từ Omnigraph (crates/omnigraph-cli/src/toon.rs): output tool cho
// LLM đọc nhẹ token hơn JSON — mảng object ĐỒNG NHẤT trường ghi tên trường
// MỘT lần ở header `[N]{field1,field2,...}:`, mỗi dòng là các ô ngăn cách comma.
// Dữ liệu dị thể tự lùi về list form `- `; mảng primitive inline `[N]: a,b,c`.
// CHỈ dùng cho text render của tool (LLM input) — KHÔNG thay JSON lưu trữ/API.
//
// Escape ô: ô chứa comma/quote/newline/khoảng trắng đầu-cuối, ô rỗng, hoặc ô
// trông như number/bool/null → bọc quote kép, quote nhân đôi, newline → \n.

const NEEDS_QUOTE = /[",\n\r]|^\s|\s$/
const LOOKS_LITERAL = /^(true|false|null|-?\d+(\.\d+)?)$/

function isPrimitive (v) {
  return v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
}

/** Một ô giá trị primitive → text TOON an toàn. */
export function cell (v) {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'null'
  if (typeof v === 'boolean') return String(v)
  const s = String(v)
  if (s === '' || NEEDS_QUOTE.test(s) || LOOKS_LITERAL.test(s)) {
    return '"' + s.replace(/"/g, '""').replace(/\r/g, '\\r').replace(/\n/g, '\\n') + '"'
  }
  return s
}

/** Cột chung của mảng object đồng nhất (cùng tập khoá, giá trị primitive); null nếu không đồng nhất. */
export function uniformCols (rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  if (!rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) return null
  const keys = Object.keys(rows[0])
  if (keys.length === 0) return null
  for (const r of rows) {
    const ks = Object.keys(r)
    if (ks.length !== keys.length) return null
    for (const k of keys) {
      if (!(k in r) || !isPrimitive(r[k])) return null
    }
  }
  return keys
}

function indent (n) { return '  '.repeat(n) }

/**
 * Bảng cưỡng bức: chiếu rows lên cols cố định (thiếu → ô rỗng). Dùng cho
 * search render — briefRec có trường tuỳ chọn nên phải chuẩn hoá cột trước.
 */
export function encodeTable (rows, cols) {
  const lines = [`[${rows.length}]{${cols.join(',')}}:`]
  for (const r of rows) {
    // thiếu trường (undefined/null) → ô RỖNG, không quote — quy ước bảng.
    lines.push(indent(1) + cols.map((c) => (r?.[c] === undefined || r?.[c] === null ? '' : cell(r[c]))).join(','))
  }
  return lines.join('\n')
}

/** Encode giá trị JSON bất kỳ → TOON (đệ quy, indent 2 space). */
export function encode (value, depth = 0) {
  const pad = indent(depth)
  if (isPrimitive(value)) return pad + cell(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return pad + '[]'
    if (value.every(isPrimitive)) return pad + `[${value.length}]: ` + value.map(cell).join(',')
    const cols = uniformCols(value)
    if (cols) {
      const lines = [pad + `[${value.length}]{${cols.join(',')}}:`]
      for (const r of value) lines.push(indent(depth + 1) + cols.map((c) => cell(r[c])).join(','))
      return lines.join('\n')
    }
    const lines = [pad + `[${value.length}]:`]
    for (const item of value) {
      if (isPrimitive(item)) lines.push(indent(depth + 1) + '- ' + cell(item))
      else {
        const nested = encode(item, depth + 1).split('\n')
        lines.push(indent(depth + 1) + '- ' + nested[0].trimStart())
        lines.push(...nested.slice(1))
      }
    }
    return lines.join('\n')
  }
  // object
  const keys = Object.keys(value)
  if (keys.length === 0) return pad + '{}'
  const lines = []
  for (const k of keys) {
    const v = value[k]
    if (isPrimitive(v)) lines.push(pad + k + ': ' + cell(v))
    else if (Array.isArray(v) && v.length === 0) lines.push(pad + k + ': []')
    else {
      const nested = encode(v, depth + 1).split('\n')
      lines.push(pad + k + ': ' + nested[0].trimStart())
      lines.push(...nested.slice(1))
    }
  }
  return lines.join('\n')
}