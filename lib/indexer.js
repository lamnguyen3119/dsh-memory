/**
 * dsh-memory/lib/indexer.js — index dẫn xuất: FTS5 + vector + hợp nhất RRF + rerank.
 *
 * - SQLite ở ~/.dsh/storages/memory-index.db (DB RIÊNG, một owner một path — bài học GĐ0).
 * - Vector thô ở ~/.dsh/storages/memory-vectors.jsonl (jsonl), duyệt cosine (quy mô cá nhân).
 * - Index là DẪN XUẤT: mất thì memory_rebuild sinh lại từ records/ (P3).
 * - Suy biến (P5): embed lỗi → chỉ FTS; rerank lỗi → giữ thứ tự RRF. Không bao giờ throw vì thiếu API.
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { USAGE_LOG, appendOpsFile } from './store.js'
import { fold } from './fold.js'

// Tôn trọng DSH_HOME như các module khác (laptop đặt DSH_HOME=D:\dsh).
const DSH = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
  ? process.env.DSH_HOME
  : path.join(os.homedir(), '.dsh')
const OPS_DIR = path.join(DSH, 'storages', 'memory-ops')
const DB_PATH = path.join(DSH, 'storages', 'memory-index.db')
const VEC_PATH = path.join(DSH, 'storages', 'memory-vectors.jsonl')

const FTS_LIMIT = 20
const RRF_K = 60
const DEFAULT_TOP = 6
const MAX_TOP = 10

/**
 * Ngưỡng weak-match (21/11, học graphify "query expansion có kiểm soát + dám nói không có").
 * ĐO THẬT 19 query trên corpus 538 record (test/probe-weak-real.mjs, sổ probe-weak-20261121.json):
 *   unrelated: rerank 0.29–0.435, vector 0.31–0.497
 *   related/paraphrase: rerank 0.574–0.977, vector 0.513–0.804
 * → rerank 0.50 nằm giữa khe tách (0.435 | 0.574); vector chỉ dùng kèm (AND) hoặc khi
 * rerank chết (ngưỡng riêng chặt hơn 0.45 vì vector tách kém: 0.497 | 0.513).
 * KHÔNG dùng số hit FTS làm tín hiệu: OR-match tiếng Việt dính từ phổ biến ("ngày", "không")
 * nên query unrelated vẫn cho 21–29 hit FTS. Corpus lớn hơn có thể phải đo lại ngưỡng.
 */
const RERANK_WEAK = 0.5
const VECTOR_WEAK = 0.55
const VECTOR_WEAK_ALONE = 0.45

/**
 * Index là DẪN XUẤT: máy chỉ-đọc KHÔNG bao giờ ghi record nên index của nó trống/lệch so với
 * `records/` trên đĩa (mirror kéo về) → trang Bộ nhớ hiện rỗng. Hàm này so số record trong
 * index với số file trên đĩa và dựng lại khi lệch. CHỈ đụng `storages/` (DB dẫn xuất + vector),
 * KHÔNG ghi vào repo bộ nhớ nên an toàn cả ở chế độ chỉ-đọc.
 *
 * @param {ReturnType<createIndexer>} indexer
 * @param {{records: Function, logger?: Function}} deps
 */
export async function ensureIndexFresh (indexer, deps) {
  const logger = deps?.logger ?? (() => {})
  const records = await deps.records()
  // Bù bảng thẻ cho index dựng trước 13/11 (index đúng số record nhưng memory_tags rỗng).
  if (typeof indexer.backfillTags === 'function' && typeof indexer.tagRowCount === 'function') {
    try {
      if (indexer.tagRowCount() === 0 && records.length > 0) {
        const n = indexer.backfillTags(records)
        if (n > 0) logger(`bù ${n} dòng thẻ vào index dẫn xuất (memory_tags)`)
      }
    } catch (e) {
      logger(`không bù được bảng thẻ: ${e.message}`)
    }
  }
  // 13/11: bù index cho TÀI LIỆU (resource) — cache theo sha256, chỉ nạp cái mới/đổi.
  let resourcesInfo = null
  if (typeof deps?.resources === 'function' && typeof indexer.backfillResources === 'function') {
    try {
      const resources = await deps.resources()
      resourcesInfo = indexer.backfillResources(resources)
      if (resourcesInfo.indexed > 0) logger(`nạp ${resourcesInfo.indexed} tài liệu vào index (chunk theo dòng)`)
    } catch (e) {
      logger(`không nạp được tài liệu: ${e.message}`)
    }
  }
  const indexed = indexer.listMeta({ include_inactive: true }).length
  if (indexed === records.length) {
    // 15/11 (Omnigraph merge_lineage=verify): DSH_MEMORY_INDEX_VERIFY=1 → so
    // NỘI DUNG (id + statement + status + confidence) chứ không chỉ số record;
    // lệch → rebuild toàn phần (self-heal). Mặc định TẮT — không đổi hành vi cũ.
    if (process.env.DSH_MEMORY_INDEX_VERIFY === '1') {
      const rows = indexer.listMeta({ include_inactive: true })
      const byId = new Map(rows.map((r) => [r.id, r]))
      let mismatch = rows.length !== records.length
      if (!mismatch) {
        for (const r of records) {
          const m = byId.get(r.id)
          if (!m || m.statement !== r.statement || m.status !== r.status || Number(m.confidence) !== Number(r.confidence)) { mismatch = true; break }
        }
      }
      if (mismatch) {
        const result = await indexer.rebuild(records)
        logger('verify mode: index lệch nội dung dù đúng số record — đã dựng lại toàn phần')
        return { indexed: result.indexed, records: records.length, rebuilt: true, verified: true, mismatch: true, resources: resourcesInfo }
      }
      return { indexed, records: records.length, rebuilt: false, verified: true, resources: resourcesInfo }
    }
    return { indexed, records: records.length, rebuilt: false, resources: resourcesInfo }
  }
  const result = await indexer.rebuild(records)
  logger(`index dẫn xuất lệch (${indexed} → ${result.indexed}/${records.length}) — đã dựng lại từ records/`)
  return { indexed: result.indexed, records: records.length, rebuilt: true, broken: result.broken, resources: resourcesInfo }
}

export function createIndexer (embedClient) {
  fs.mkdirSync(OPS_DIR, { recursive: true })
  const db = new DatabaseSync(DB_PATH)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(`CREATE TABLE IF NOT EXISTS meta (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    scope TEXT NOT NULL,
    statement TEXT NOT NULL,
    status TEXT NOT NULL,
    confidence REAL NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    updated_at TEXT,
    observed_at TEXT
  )`)
  // Nâng cấp 4/11: cột observed_at để kết quả search có NGÀY (model chấm được độ mới).
  // DB dựng trước bản này chưa có cột → ALTER bỏ qua nếu đã có.
  try {
    const cols = db.prepare('PRAGMA table_info(meta)').all().map((c) => c.name)
    if (!cols.includes('observed_at')) db.exec('ALTER TABLE meta ADD COLUMN observed_at TEXT')
  } catch { /* DB hỏng nhẹ — memory_rebuild dựng lại */ }
  db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(id UNINDEXED, text)')
  // Bảng `fold` (bản BỎ DẤU của text) — 4/11. Tách bảng riêng thay vì thêm cột vào
  // memory_fts để index cũ KHÔNG phải dựng lại: bảng rỗng thì lần search đầu tự bù
  // từ records/ (xem ensureFoldBackfill). Query được fold trước khi khớp.
  db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts_fold USING fts5(id UNINDEXED, text)')
  // Thẻ (13/11, học ReMe "Memory Tags"): bảng phụ (id, tag) để LỌC/ĐẾM theo thẻ, thay vì
  // chỉ nhét tags vào text của FTS. Index cũ chưa có bảng này → ensureIndexFresh tự bù
  // từ records/ trên đĩa (backfillTags), không phải rebuild cả index.
  db.exec(`CREATE TABLE IF NOT EXISTS memory_tags (
    id TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (id, tag)
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS memory_tags_tag ON memory_tags(tag)')
  // Tài liệu nuốt từ file (13/11): chunk theo DÒNG để trả về line-range thay vì nhồi cả file.
  // resource_chunks = bản thường (đọc lại theo khoảng dòng); resource_fts = bản CHỈ MỤC để tìm.
  db.exec(`CREATE TABLE IF NOT EXISTS resource_chunks (
    res_id TEXT NOT NULL,
    chunk_no INTEGER NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (res_id, chunk_no)
  )`)
  db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS resource_fts USING fts5(res_id UNINDEXED, chunk_no UNINDEXED, start_line UNINDEXED, end_line UNINDEXED, text)')
  db.exec('CREATE TABLE IF NOT EXISTS resource_meta (res_id TEXT PRIMARY KEY, sha256 TEXT, title TEXT, source_path TEXT, lines INTEGER, indexed_at TEXT)')
  // Cạnh liên tưởng (SPEC §4.4b) — src = record giữ cạnh (record mới hơn), dst = đầu kia.
  // Tra cứu LUÔN đi hai chiều (src=? OR dst=?).
  db.exec(`CREATE TABLE IF NOT EXISTS links (
    src TEXT NOT NULL,
    dst TEXT NOT NULL,
    kind TEXT NOT NULL,
    note TEXT,
    confidence REAL,
    source_kind TEXT,
    PRIMARY KEY (src, dst, kind)
  )`)
  // 21/11 (học graphify): cạnh mang confidence + source_kind. DB dựng trước bản này
  // chưa có 2 cột → ALTER bỏ qua nếu đã có (cùng mẫu observed_at ở trên).
  try {
    const lcols = db.prepare('PRAGMA table_info(links)').all().map((c) => c.name)
    if (!lcols.includes('confidence')) db.exec('ALTER TABLE links ADD COLUMN confidence REAL')
    if (!lcols.includes('source_kind')) db.exec('ALTER TABLE links ADD COLUMN source_kind TEXT')
  } catch { /* DB hỏng nhẹ — memory_rebuild dựng lại */ }

  let vectors = null // Map id → Float64Array; null = chưa tải

  function loadVectors () {
    if (vectors !== null) return vectors
    vectors = new Map()
    try {
      const text = fs.readFileSync(VEC_PATH, 'utf8')
      for (const line of text.split('\n')) {
        const t = line.trim()
        if (t === '') continue
        try {
          const row = JSON.parse(t)
          if (typeof row.id === 'string' && Array.isArray(row.v)) {
            vectors.set(row.id, Float64Array.from(row.v))
          }
        } catch { /* dòng hỏng bỏ qua */ }
      }
    } catch { /* chưa có file */ }
    return vectors
  }

  function saveVectors () {
    const lines = []
    for (const [id, v] of loadVectors()) lines.push(JSON.stringify({ id, dim: v.length, v: Array.from(v) }))
    const tmp = VEC_PATH + '.tmp'
    fs.writeFileSync(tmp, lines.join('\n') + '\n', 'utf8')
    fs.renameSync(tmp, VEC_PATH)
  }

  function metaRow (rec) {
    return [rec.id, rec.type ?? 'fact', rec.scope ?? 'self', rec.statement, rec.status ?? 'active',
      typeof rec.confidence === 'number' ? rec.confidence : 0.5, rec.pinned ? 1 : 0,
      rec.expires_at ?? null, new Date().toISOString(),
      typeof rec.observed_at === 'string' ? rec.observed_at : null]
  }

  /**
   * Chuẩn hoá thẻ: trim, lowercase, bỏ rỗng, khử trùng, tối đa 12.
   * Nhận MẢNG hoặc CHUỖI phân cách phẩy ("laptop,may-a") — route HTTP truyền chuỗi, còn tool
   * truyền mảng; trước 13/11 chỉ nhận mảng nên `?tags=laptop` bị bỏ qua âm thầm (total không đổi).
   */
  function normTags (list) {
    if (typeof list === 'string') list = list.split(',')
    if (!Array.isArray(list)) return []
    const out = []
    for (const raw of list) {
      if (typeof raw !== 'string') continue
      const tag = raw.trim().toLowerCase().slice(0, 40)
      if (tag === '' || out.includes(tag)) continue
      out.push(tag)
      if (out.length >= 12) break
    }
    return out
  }

  function upsert (rec) {
    db.prepare('INSERT OR REPLACE INTO meta (id, type, scope, statement, status, confidence, pinned, expires_at, updated_at, observed_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(...metaRow(rec))
    db.prepare('DELETE FROM memory_fts WHERE id = ?').run(rec.id)
    const tags = normTags(rec.tags)
    // 13/11: caption của ảnh đính kèm cũng vào FTS — tìm "ảnh toa hàng" là ra record có ảnh đó.
    const mediaText = Array.isArray(rec.media)
      ? rec.media.map((m) => (m && typeof m.caption === 'string' ? m.caption : '')).filter(Boolean).join(' ')
      : ''
    const text = [rec.statement, rec.body ?? '', tags.join(' '), mediaText].join('\n')
    db.prepare('INSERT INTO memory_fts (id, text) VALUES (?, ?)').run(rec.id, text)
    db.prepare('DELETE FROM memory_fts_fold WHERE id = ?').run(rec.id)
    db.prepare('INSERT INTO memory_fts_fold (id, text) VALUES (?, ?)').run(rec.id, fold(text))
    // đồng bộ thẻ (lọc/đếm theo thẻ — 13/11)
    db.prepare('DELETE FROM memory_tags WHERE id = ?').run(rec.id)
    if (tags.length > 0) {
      const insTag = db.prepare('INSERT OR IGNORE INTO memory_tags (id, tag) VALUES (?, ?)')
      for (const tag of tags) insTag.run(rec.id, tag)
    }
    // đồng bộ cạnh: record này là src (cạnh lưu ở record mới hơn, §4.4b)
    db.prepare('DELETE FROM links WHERE src = ?').run(rec.id)
    if (Array.isArray(rec.links)) {
      const ins = db.prepare('INSERT OR IGNORE INTO links (src, dst, kind, note, confidence, source_kind) VALUES (?,?,?,?,?,?)')
      for (const l of rec.links) {
        if (l && typeof l.to === 'string' && l.to !== rec.id) {
          const c = typeof l.confidence === 'number' && Number.isFinite(l.confidence) ? Math.min(1, Math.max(0, l.confidence)) : null
          const sk = l.source_kind === 'extracted' || l.source_kind === 'inferred' ? l.source_kind : null
          ins.run(rec.id, l.to, String(l.kind ?? 'related'), l.note ? String(l.note) : null, c, sk)
        }
      }
    }
  }

  /** Chia text thành chunk theo dòng: ~40 dòng/chunk, gộp chunk cuối nếu quá ngắn. */
  function chunkLines (text, maxLines = 40) {
    const lines = String(text ?? '').split('\n')
    const chunks = []
    for (let i = 0; i < lines.length; i += maxLines) {
      const slice = lines.slice(i, i + maxLines)
      if (slice.length === 0) continue
      chunks.push({ start_line: i + 1, end_line: i + slice.length, text: slice.join('\n') })
    }
    // chunk cuối < 3 dòng và có chunk trước → gộp vào cho khỏi vụn
    if (chunks.length > 1 && chunks[chunks.length - 1].end_line - chunks[chunks.length - 1].start_line < 2) {
      const last = chunks.pop()
      const prev = chunks[chunks.length - 1]
      prev.end_line = last.end_line
      prev.text = prev.text + '\n' + last.text
    }
    return chunks
  }

  /**
   * Đưa MỘT resource (đã đọc từ đĩa) vào index: chunk theo dòng + nạp FTS (bản thường và bản
   * bỏ dấu để tìm tiếng Việt không dấu như record). Idempotent theo res_id.
   */
  function indexResource (res) {
    if (!res || typeof res.id !== 'string' || typeof res.body !== 'string') return { chunks: 0 }
    const chunks = chunkLines(res.body)
    db.exec('BEGIN')
    try {
      db.prepare('DELETE FROM resource_chunks WHERE res_id = ?').run(res.id)
      db.prepare('DELETE FROM resource_fts WHERE res_id = ?').run(res.id)
      const ins = db.prepare('INSERT INTO resource_chunks (res_id, chunk_no, start_line, end_line, text) VALUES (?,?,?,?,?)')
      const insF = db.prepare('INSERT INTO resource_fts (res_id, chunk_no, start_line, end_line, text) VALUES (?,?,?,?,?)')
      chunks.forEach((c, idx) => {
        ins.run(res.id, idx, c.start_line, c.end_line, c.text)
        insF.run(res.id, idx, c.start_line, c.end_line, fold(c.text))
      })
      db.prepare('INSERT OR REPLACE INTO resource_meta (res_id, sha256, title, source_path, lines, indexed_at) VALUES (?,?,?,?,?,?)')
        .run(res.id, String(res.sha256 ?? ''), String(res.title ?? ''), String(res.source_path ?? ''), Number(res.lines ?? 0), new Date().toISOString())
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    return { chunks: chunks.length }
  }

  /** Bù resource cho index dựng trước 13/11 hoặc resource mới thêm vào repo bằng tay. */
  function backfillResources (resources) {
    if (!Array.isArray(resources)) return { indexed: 0, skipped: 0 }
    let indexed = 0
    let skipped = 0
    for (const res of resources) {
      try {
        const known = db.prepare('SELECT sha256 FROM resource_meta WHERE res_id = ?').get(res.id)
        if (known && String(known.sha256) === String(res.sha256 ?? '')) { skipped += 1; continue }
        indexResource(res)
        indexed += 1
      } catch { skipped += 1 }
    }
    return { indexed, skipped }
  }

  /** Đọc một khoảng dòng của resource từ index (đường line-range: trả đúng phần cần). */
  function resourceRange (resId, startLine, endLine) {
    const meta = db.prepare('SELECT * FROM resource_meta WHERE res_id = ?').get(String(resId))
    if (!meta) return null
    const chunks = db.prepare('SELECT start_line, end_line, text FROM resource_chunks WHERE res_id = ? ORDER BY chunk_no').all(String(resId))
    const from = Math.max(1, Math.trunc(startLine) || 1)
    const to = Math.trunc(endLine) || meta.lines
    const out = []
    for (const c of chunks) {
      if (c.end_line < from || c.start_line > to) continue
      for (const [offset, line] of c.text.split('\n').entries()) {
        const n = c.start_line + offset
        if (n < from || n > to) continue
        out.push({ n, text: line })
      }
    }
    return { id: resId, title: meta.title, source_path: meta.source_path, lines: meta.lines, range: { from, to }, content: out }
  }

  /** Tìm trong các TÀI LIỆU (chunk) — trả line-range + đoạn trích ngắn, không nhồi cả file. */
  function searchResources (query, limit = 3) {
    const terms = String(query ?? '').split(/\s+/).map((t) => t.replace(/["\\]/g, '')).filter((t) => t.length > 1)
    if (terms.length === 0) return []
    const match = terms.map((t) => `"${fold(t)}"`).join(' OR ')
    let rows = []
    try {
      // Cột UNINDEXED của FTS5 trả về CHUỖI → ép kiểu ngay trong SQL để bind/so sánh không lỗi.
      rows = db.prepare('SELECT res_id, CAST(chunk_no AS INTEGER) AS chunk_no, CAST(start_line AS INTEGER) AS start_line, CAST(end_line AS INTEGER) AS end_line, text, bm25(resource_fts) AS score FROM resource_fts WHERE resource_fts MATCH ? ORDER BY score LIMIT ?').all(match, Math.max(1, limit) * 3)
    } catch {
      return []
    }
    const seen = new Set()
    const out = []
    for (const r of rows) {
      const key = `${r.res_id}#${r.start_line}`
      if (seen.has(key)) continue
      seen.add(key)
      const meta = db.prepare('SELECT title, source_path, lines FROM resource_meta WHERE res_id = ?').get(r.res_id)
      // FTS chỉ để TÌM (đã fold, mất dấu) — trích đoạn phải lấy từ bản GỐC trong resource_chunks
      // để người đọc thấy đúng chữ tiếng Việt có dấu.
      const original = db.prepare('SELECT text FROM resource_chunks WHERE res_id = ? AND chunk_no = ?').get(r.res_id, r.chunk_no)
      const snippet = String(original?.text ?? r.text ?? '').slice(0, 400).trim()
      out.push({
        res_id: r.res_id,
        title: meta?.title ?? '',
        source_path: meta?.source_path ?? '',
        start_line: r.start_line,
        end_line: r.end_line,
        lines_total: meta?.lines ?? null,
        snippet
      })
      if (out.length >= limit) break
    }
    return out
  }

  function remove (id) {
    db.prepare('DELETE FROM meta WHERE id = ?').run(id)
    db.prepare('DELETE FROM memory_fts WHERE id = ?').run(id)
    db.prepare('DELETE FROM memory_fts_fold WHERE id = ?').run(id)
    db.prepare('DELETE FROM memory_tags WHERE id = ?').run(id)
    db.prepare('DELETE FROM links WHERE src = ? OR dst = ?').run(id, id)
    if (loadVectors().delete(id)) saveVectors()
  }

  /** Mọi cạnh chạm tới id, hai chiều (src→dst lẫn dst→src). */
  function linksOf (id) {
    return db.prepare('SELECT src, dst, kind, note, confidence, source_kind FROM links WHERE src = ? OR dst = ?').all(id, id)
  }

  function getMeta (id) {
    return db.prepare('SELECT * FROM meta WHERE id = ?').get(id)
  }

  /** Mệnh đề WHERE dùng chung cho listMeta + countMeta (phân trang phải đếm đúng tập lọc). */
  function metaWhere (filter = {}) {
    const where = []
    const params = []
    if (filter.type) { where.push('type = ?'); params.push(filter.type) }
    if (filter.scope) { where.push('scope = ?'); params.push(filter.scope) }
    if (filter.scopePrefix) { where.push('scope LIKE ?'); params.push(filter.scopePrefix + '%') }
    if (filter.status) { where.push('status = ?'); params.push(filter.status) }
    // Lọc theo THẺ (13/11, học ReMe Memory Tags):
    //  - mặc định "any": record mang ÍT NHẤT một thẻ trong danh sách;
    //  - filter.tagMode = 'all': phải mang ĐỦ mọi thẻ.
    const tags = normTags(filter.tags)
    if (tags.length > 0) {
      const holes = tags.map(() => '?').join(',')
      if (filter.tagMode === 'all') {
        where.push(`id IN (SELECT id FROM memory_tags WHERE tag IN (${holes}) GROUP BY id HAVING count(DISTINCT tag) = ${tags.length})`)
        params.push(...tags)
      } else {
        where.push(`id IN (SELECT id FROM memory_tags WHERE tag IN (${holes}))`)
        params.push(...tags)
      }
    }
    if (!filter.include_inactive && !filter.status) where.push("status = 'active'")
    return { clause: where.length > 0 ? ' WHERE ' + where.join(' AND ') : '', params }
  }

  /** Thẻ của một record (mảng đã chuẩn hoá, sắp theo ABC). */
  function tagsOf (id) {
    return db.prepare('SELECT tag FROM memory_tags WHERE id = ? ORDER BY tag').all(String(id)).map((r) => r.tag)
  }

  /**
   * Đếm số record theo từng thẻ (facet cho UI + cho model biết bộ nhớ có thẻ gì) —
   * chỉ đếm record khớp `filter` (scope/type/status), bỏ qua chính điều kiện thẻ.
   */
  function tagFacets (filter = {}, limit = 200) {
    const { clause, params } = metaWhere({ ...filter, tags: undefined })
    const n = Math.min(Math.max(1, Math.trunc(limit) || 200), 1000)
    return db.prepare(
      `SELECT t.tag AS tag, count(*) AS count
         FROM memory_tags t JOIN meta m ON m.id = t.id${clause}
        GROUP BY t.tag ORDER BY count DESC, t.tag ASC LIMIT ?`
    ).all(...params, n)
  }

  /** Số dòng bảng thẻ — 0 nghĩa là index dựng trước 13/11, cần backfill từ records/. */
  function tagRowCount () {
    return db.prepare('SELECT count(*) c FROM memory_tags').get().c
  }

  /**
   * Bù bảng thẻ cho index dựng TRƯỚC 13/11 (bảng memory_tags còn rỗng trong khi meta có
   * dữ liệu). Idempotent: chỉ chạy khi bảng rỗng. Không rebuild cả index.
   */
  function backfillTags (records) {
    if (!Array.isArray(records) || tagRowCount() > 0) return 0
    const ins = db.prepare('INSERT OR IGNORE INTO memory_tags (id, tag) VALUES (?, ?)')
    let n = 0
    db.exec('BEGIN')
    try {
      for (const rec of records) {
        const tags = normTags(rec?.tags)
        if (tags.length === 0 || typeof rec?.id !== 'string') continue
        for (const tag of tags) { ins.run(rec.id, tag); n += 1 }
      }
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    return n
  }

  /**
   * Sort tuỳ chọn (GĐ B / UI P1). Mặc định 'pinned' = đúng hành vi cũ
   * (ghim trước, rồi confidence) — mọi caller cũ không đổi kết quả.
   * observed_at có thể NULL ở index cũ → COALESCE sang updated_at, rồi id
   * (id dạng mem_YYYYMMDD_NNNN nên thứ tự id ≈ thứ tự ngày, tất định).
   */
  const META_SORTS = {
    pinned: 'pinned DESC, confidence DESC',
    newest: "COALESCE(observed_at, updated_at, '') DESC, id DESC",
    oldest: "COALESCE(observed_at, updated_at, '') ASC, id ASC",
    confidence: 'confidence DESC, pinned DESC, id DESC'
  }

  function listMeta (filter = {}) {
    const { clause, params } = metaWhere(filter)
    let sql = 'SELECT * FROM meta' + clause
    sql += ' ORDER BY ' + (META_SORTS[filter.sort] ?? META_SORTS.pinned)
    // offset/limit CHỈ áp khi caller truyền (UI phân trang) — không truyền thì trả cả tập như cũ.
    const limit = Number.isFinite(filter.limit) ? Math.max(1, Math.floor(filter.limit)) : null
    const offset = Number.isFinite(filter.offset) ? Math.max(0, Math.floor(filter.offset)) : 0
    if (limit !== null) { sql += ' LIMIT ? OFFSET ?'; params.push(limit, offset) }
    else if (offset > 0) { sql += ' LIMIT -1 OFFSET ?'; params.push(offset) }
    return db.prepare(sql).all(...params)
  }

  /** Tổng số record khớp filter (không phân trang) — để UI tính số trang. */
  function countMeta (filter = {}) {
    const { clause, params } = metaWhere(filter)
    return db.prepare('SELECT count(*) c FROM meta' + clause).get(...params).c
  }

  /**
   * FTS query: thuật ngữ quote, ghép OR; trống → không khớp gì.
   *
   * 4/11 — hai đường:
   *  1. `memory_fts` (bản gốc, giữ nguyên hành vi cũ);
   *  2. `memory_fts_fold` (bản bỏ dấu) — chạy LUÔN và hợp nhất, để "bo nho" khớp
   *     "bộ nhớ" và "duong" khớp "đường". Query cũng được fold trước khi khớp.
   * Nếu cả hai đều 0 kết quả → lùi về `instr()` quét thẳng trên meta.statement
   * (học từ memento: FTS5 không bao giờ là lời cuối), vẫn fold hai phía.
   */
  function ftsSearch (query) {
    const terms = String(query).split(/\s+/).map((t) => t.replace(/["\\]/g, '')).filter((t) => t.length > 0)
    if (terms.length === 0) return []
    const match = terms.map((t) => `"${t}"`).join(' OR ')
    const matchFold = terms.map((t) => `"${fold(t)}"`).join(' OR ')
    const scored = new Map() // id → điểm cộng dồn (đường gốc nặng hơn)
    const add = (rows, weight) => {
      rows.forEach((r, i) => scored.set(r.id, (scored.get(r.id) ?? 0) + weight * (FTS_LIMIT - i)))
    }
    try {
      add(db.prepare('SELECT id FROM memory_fts WHERE memory_fts MATCH ? ORDER BY rank LIMIT ?').all(match, FTS_LIMIT), 2)
    } catch { /* query hỏng cú pháp FTS — bỏ đường này */ }
    try {
      add(db.prepare('SELECT id FROM memory_fts_fold WHERE memory_fts_fold MATCH ? ORDER BY rank LIMIT ?').all(matchFold, FTS_LIMIT), 1)
    } catch { /* bảng fold chưa có (index cũ) — ensureFoldBackfill sẽ bù */ }
    if (scored.size > 0) {
      return [...scored.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)
    }
    return instrFallback(terms)
  }

  /** Lùi cuối: quét thẳng, fold hai phía, khớp khi ĐỦ mọi thuật ngữ (AND — chặt hơn FTS). */
  function instrFallback (terms) {
    const wanted = [...new Set(terms.map((t) => fold(t).toLowerCase()))]
    if (wanted.length === 0) return []
    const rows = db.prepare("SELECT id, statement FROM meta WHERE status = 'active'").all()
    const hits = []
    for (const r of rows) {
      const hay = fold(String(r.statement ?? '')).toLowerCase()
      if (wanted.every((t) => hay.includes(t))) hits.push(r.id)
      if (hits.length >= FTS_LIMIT) break
    }
    return hits
  }

  /**
   * Bù bảng fold cho index DỰNG TRƯỚC bản 4/11 (bảng memory_fts_fold còn rỗng trong
   * khi memory_fts có dữ liệu). Idempotent, chạy một lần ở lần search đầu.
   */
  let foldChecked = false
  function ensureFoldBackfill () {
    if (foldChecked) return
    foldChecked = true
    try {
      const a = db.prepare('SELECT count(*) c FROM memory_fts').get().c
      const b = db.prepare('SELECT count(*) c FROM memory_fts_fold').get().c
      if (a === 0 || b >= a) return
      const rows = db.prepare('SELECT id, statement FROM meta').all()
      const del = db.prepare('DELETE FROM memory_fts_fold WHERE id = ?')
      const ins = db.prepare('INSERT INTO memory_fts_fold (id, text) VALUES (?, ?)')
      db.exec('BEGIN')
      try {
        for (const r of rows) { del.run(r.id); ins.run(r.id, fold(String(r.statement ?? ''))) }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    } catch { /* index hỏng nhẹ — bỏ qua, memory_rebuild dựng lại sạch */ }
  }

  function cosine (a, b) {
    let dot = 0; let na = 0; let nb = 0
    const n = Math.min(a.length, b.length)
    for (let i = 0; i < n; i += 1) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
    if (na === 0 || nb === 0) return 0
    return dot / (Math.sqrt(na) * Math.sqrt(nb))
  }

  /** Tìm 3 tầng (SPEC §5). Trả {hits, via, resources, degraded, weak_match, signals}. */
  async function search (query, filter = {}, limit = DEFAULT_TOP, signal) {
    ensureFoldBackfill()
    const k = Math.min(Math.max(1, Math.trunc(limit) || DEFAULT_TOP), MAX_TOP)
    const degraded = { embed: false, rerank: false }
    const ftsIds = ftsSearch(query)

    // tầng 2: vector
    let vecIds = []
    let queryVec = null
    let bestVector = null
    try {
      const [qv] = await embedClient.embed([query])
      queryVec = Float64Array.from(qv)
      const allowed = new Set(listMeta(filter).map((r) => r.id))
      const vecs = loadVectors()
      const scored = []
      for (const [id, v] of vecs) {
        if (!allowed.has(id)) continue
        scored.push({ id, s: cosine(queryVec, v) })
      }
      scored.sort((a, b) => b.s - a.s)
      bestVector = scored.length > 0 ? scored[0].s : null
      vecIds = scored.slice(0, FTS_LIMIT).map((x) => x.id)
    } catch {
      degraded.embed = true
    }

    // hợp nhất RRF
    const scores = new Map()
    ftsIds.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + RRF_K / (RRF_K + rank + 1))
    })
    vecIds.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + RRF_K / (RRF_K + rank + 1))
    })
    let fused = [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)
    // áp filter lên cả kênh FTS (kênh vector đã lọc qua allowed)
    if (!filter.include_inactive || filter.type || filter.scope || filter.scopePrefix || (Array.isArray(filter.tags) && filter.tags.length > 0)) {
      const allowed = new Set(listMeta(filter).map((r) => r.id))
      fused = fused.filter((id) => allowed.has(id))
    }

    let ids = fused.slice(0, 12)

    // tầng 3: rerank
    let bestRerank = null
    if (ids.length > 1 && !degraded.embed) {
      try {
        const docs = ids.map((id) => getMeta(id)?.statement ?? '')
        const results = await embedClient.rerank(query, docs)
        bestRerank = results.length > 0 && typeof results[0].score === 'number' ? results[0].score : null
        const ranked = results.map((r) => ids[r.index]).filter((x) => x !== undefined)
        if (ranked.length > 0) ids = ranked
      } catch {
        degraded.rerank = true
      }
    }

    const hits = ids.slice(0, k).map((id) => getMeta(id)).filter(Boolean)
    // weak-match (21/11): điểm ngữ nghĩa THẤP → kết quả chỉ là "gần nhất", có thể không
    // liên quan. Rerank là tín hiệu tách tốt nhất (đo 19 query: unrelated ≤0.435, related
    // ≥0.574) → ngưỡng 0.50. Rerank chết thì lùi vector với ngưỡng chặt hơn (0.45).
    // Khớp chữ nguyên văn (query nằm trong statement, đã fold) thì KHÔNG weak — cứu
    // trường hợp tìm đúng id/cụm từ hiếm mà rerank chấm thấp. Embed chết hẳn (FTS thuần)
    // thì không phán weak được (đã có cờ degraded.embed báo hiệu).
    let weakMatch = false
    if (hits.length > 0 && !degraded.embed) {
      const fq = fold(String(query).trim()).toLowerCase()
      const literal = fq.length >= 5 && hits.some((h) => fold(String(h.statement ?? '')).toLowerCase().includes(fq))
      if (!literal) {
        weakMatch = degraded.rerank
          ? (bestVector !== null && bestVector < VECTOR_WEAK_ALONE)
          : (bestRerank !== null && bestRerank < RERANK_WEAK)
      }
    }
    // Vòng 5 (GĐ2.5, SPEC §5): lan truyền theo cạnh — record KHÁC chủ đề hiện ra
    // kèm nhãn via (cạnh nào kéo nó vào) + kind; contradicts luôn ghi rõ "đối lập".
    // 21/11 (học graphify): gom MỌI láng giềng rồi xếp theo sức cạnh — contradicts
    // trước (cảnh báo không được chìm), sau đó confidence cao trước; cạnh cũ thiếu
    // confidence coi như 0.5 (trung tính). Cùng một láng giềng nhiều cạnh → giữ cạnh mạnh nhất.
    const seen = new Set(hits.map((h) => h.id))
    const edgeRank = (l) => (l.kind === 'contradicts' ? 2 : 0) + (typeof l.confidence === 'number' ? l.confidence : 0.5)
    const cand = new Map() // otherId → {l, meta, from}
    for (const h of hits) {
      for (const l of linksOf(h.id)) {
        const other = l.src === h.id ? l.dst : l.src
        if (seen.has(other)) continue
        const meta = getMeta(other)
        if (!meta || meta.status !== 'active') continue
        const prev = cand.get(other)
        if (!prev || edgeRank(l) > edgeRank(prev.l)) cand.set(other, { l, meta, from: h.id })
      }
    }
    const via = [...cand.values()].sort((a, b) => edgeRank(b.l) - edgeRank(a.l)).slice(0, 3)
      .map(({ l, meta, from }) => ({
        id: meta.id, statement: meta.statement, scope: meta.scope,
        confidence: meta.confidence, kind: l.kind,
        edge_confidence: typeof l.confidence === 'number' ? l.confidence : null,
        source_kind: l.source_kind ?? null,
        via: from, note: l.note ?? null
      }))
    const now = new Date().toISOString()
    for (const h of hits) appendOpsFile(USAGE_LOG, `${now} ${h.id} search`)
    // cạnh phải nuôi record nó chạm tới (§5.6) — không thì cạnh rác khỏi decay
    for (const v of via) appendOpsFile(USAGE_LOG, `${now} ${v.id} search-via`)
    // 13/11: tầng TÀI LIỆU — tìm trong chunk của file đã nuốt, trả line-range + trích đoạn.
    let resources = []
    try { resources = searchResources(query, 3) } catch { resources = [] }
    return {
      hits, via, resources, degraded, weak_match: weakMatch,
      signals: { best_vector: bestVector, best_rerank: bestRerank }
    }
  }

  /**
   * Ngưỡng loại cặp gần trùng khỏi vòng "ngủ" — trên mức này là việc của sweep.js
   * (gộp), không phải việc của vòng tìm mối liên tưởng. Đo 20/10: cặp trùng thật ở
   * 0,88–0,92; nên 0,85 tách được "gần trùng" mà không cắt nhầm cặp khác chủ đề.
   */
  const DREAM_MAX_COSINE = 0.85

  /**
   * Chọn cặp "ngủ" (SPEC §7.4 bước 4b) — VIẾT LẠI 20/10 (mức A).
   *
   * Bản cũ chọn cặp theo cosine THẤP (< 0,5) tức là hai ký ức chẳng liên quan gì nhau,
   * rồi bảo model "tìm mối nối ẩn". Kết quả đo được: 7 đêm × 5 cặp = 35 cặp, chỉ 1 cạnh
   * được tạo — vì model không có ĐIỂM TỰA nào để nối hai thứ xa lạ.
   *
   * Bản mới chọn cặp có ĐIỂM TỰA CHUNG, theo thứ tự ưu tiên:
   *   1. TAM GIÁC: A nối với B và C, mà B–C chưa nối → "hai người bạn chung chưa quen
   *      nhau". Đây là loại đáng nối nhất vì đã có ngữ cảnh A làm cầu.
   *   2. THẺ HIẾM CHUNG: hai record cùng một thẻ hiếm (2–5 record) — thẻ hiếm là sợi dây
   *      ĐẶC THÙ; thẻ phổ biến (vd "dsh") thì gần như vô nghĩa nên xếp sau.
   * Mỗi record chỉ dùng 1 cặp để khỏi loãng. Trả tối đa n cặp.
   *
   * @param {number} n số cặp tối đa
   * @param {{records?: object[], exclude?: Set<string>}} opts `records` = listRecords() đầy
   *        đủ (để lấy tags/body — bảng meta không chứa chúng); `exclude` = tập khoá cặp
   *        `"a|b"` đã thử mà không nối được, để đêm sau không lặp lại y nguyên.
   */
  function pickDreamPairs (n = 5, opts = {}) {
    const records = Array.isArray(opts.records) ? opts.records : []
    const exclude = opts.exclude instanceof Set ? opts.exclude : new Set()
    const byId = new Map(records.map((r) => [r.id, r]))
    const metas = listMeta({})
    const metaById = new Map(metas.map((m) => [m.id, m]))
    if (metas.length < 2) return []

    const pairKey = (x, y) => [x, y].sort().join('|')
    const neighbours = new Map()
    for (const m of metas) {
      const set = new Set()
      for (const l of linksOf(m.id)) set.add(l.src === m.id ? l.dst : l.src)
      neighbours.set(m.id, set)
    }
    const linked = (x, y) => neighbours.get(x)?.has(y) === true || neighbours.get(y)?.has(x) === true

    const brief = (m) => {
      const full = byId.get(m.id)
      const tags = Array.isArray(full?.tags) ? full.tags : []
      const body = typeof full?.body === 'string' ? full.body.slice(0, 300) : ''
      return {
        id: m.id, statement: m.statement, scope: m.scope, type: m.type,
        tags,
        ...(body !== '' ? { body } : {}),
        ...(full?.observed_at ? { observed_at: full.observed_at } : {})
      }
    }

    const used = new Set()
    const pairs = []
    // Vector chỉ dùng để LOẠI cặp gần trùng — việc gộp trùng là của sweep.js, không phải
    // của vòng "ngủ". Đo 20/10: cặp "chức vụ" và "chức danh chính thức" (cùng nội dung)
    // lọt vào danh sách cặp ngủ vì cùng thẻ "chuc-vu" — bắt model đi tìm mối nối giữa hai
    // câu gần y hệt là lãng phí.
    const vecs = loadVectors()
    const tooSimilar = (aId, bId) => {
      const va = vecs.get(aId); const vb = vecs.get(bId)
      if (!va || !vb) return false
      return cosine(va, vb) >= DREAM_MAX_COSINE
    }
    const take = (aId, bId, extra) => {
      if (pairs.length >= n) return false
      if (aId === bId) return false
      const a = metaById.get(aId); const b = metaById.get(bId)
      if (!a || !b) return false
      if (used.has(aId) || used.has(bId)) return false
      if (exclude.has(pairKey(aId, bId))) return false
      if (linked(aId, bId)) return false
      if (tooSimilar(aId, bId)) return false
      used.add(aId); used.add(bId)
      pairs.push({ a: brief(a), b: brief(b), ...extra })
      return true
    }

    // ── 1. TAM GIÁC: A—B và A—C đã có, B—C chưa. Ưu tiên cặp khác scope (khác góc nhìn).
    const triangles = []
    for (const m of metas) {
      const nb = [...(neighbours.get(m.id) ?? [])].filter((id) => metaById.has(id))
      for (let i = 0; i < nb.length; i += 1) {
        for (let j = i + 1; j < nb.length; j += 1) {
          const b = metaById.get(nb[i]); const c = metaById.get(nb[j])
          if (!b || !c || linked(b.id, c.id)) continue
          triangles.push({ via: m, b, c, crossScope: b.scope !== c.scope ? 1 : 0 })
        }
      }
    }
    triangles.sort((x, y) => y.crossScope - x.crossScope)
    for (const t of triangles) {
      take(t.b.id, t.c.id, {
        reason: 'triangle',
        via: { id: t.via.id, statement: t.via.statement, scope: t.via.scope }
      })
      if (pairs.length >= n) return pairs
    }

    // ── 2. THẺ HIẾM CHUNG: gom theo thẻ, thẻ càng hiếm càng đặc thù nên xét trước.
    const byTag = new Map()
    for (const m of metas) {
      const tags = Array.isArray(byId.get(m.id)?.tags) ? byId.get(m.id).tags : []
      for (const tag of tags) {
        if (typeof tag !== 'string' || tag === '') continue
        if (!byTag.has(tag)) byTag.set(tag, [])
        byTag.get(tag).push(m)
      }
    }
    const tagGroups = [...byTag.entries()]
      // thẻ chỉ có 1 record thì không tạo được cặp; thẻ quá phổ biến thì gần như vô nghĩa
      .filter(([, list]) => list.length >= 2 && list.length <= 12)
      .sort((x, y) => x[1].length - y[1].length)
    for (const [tag, list] of tagGroups) {
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          take(list[i].id, list[j].id, {
            reason: 'shared-tag',
            shared_tags: [tag],
            cross_scope: list[i].scope !== list[j].scope
          })
          if (pairs.length >= n) return pairs
        }
      }
    }
    return pairs
  }

  /** Embed các record còn thiếu vector (batch 16). Trả số lượng đã embed + lỗi. */
  async function backfillEmbeddings (records) {
    const vecs = loadVectors()
    const missing = records.filter((r) => !r.broken && !vecs.has(r.id))
    if (missing.length === 0) return { embedded: 0, error: null }
    try {
      for (let i = 0; i < missing.length; i += 16) {
        const batch = missing.slice(i, i + 16)
        const embs = await embedClient.embed(batch.map((r) => `${r.statement}\n${r.body ?? ''}`))
        batch.forEach((r, j) => vecs.set(r.id, Float64Array.from(embs[j])))
      }
      saveVectors()
      return { embedded: missing.length, error: null }
    } catch (e) {
      return { embedded: 0, error: String(e.message ?? e) }
    }
  }

  /** Rebuild toàn bộ từ records/ (P3 — index luôn sinh lại được). Nguyên tử: transaction. */
  async function rebuild (records) {
    let broken = 0
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec('DELETE FROM meta')
      // FTS5 bảng regular: DELETE thường (lệnh đặc biệt 'delete-all' chỉ dành cho bảng contentless)
      db.exec('DELETE FROM memory_fts')
      db.exec('DELETE FROM memory_fts_fold')
      db.exec('DELETE FROM links')
      for (const r of records) {
        if (r.broken) { broken += 1; continue }
        upsert(r)
      }
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    const backfill = await backfillEmbeddings(records)
    const count = db.prepare('SELECT count(*) c FROM meta').get().c
    return { records: records.length, indexed: count, broken, ...backfill }
  }

  function stats () {
    const total = db.prepare('SELECT count(*) c FROM meta').get().c
    const byStatus = {}
    for (const row of db.prepare('SELECT status, count(*) c FROM meta GROUP BY status').all()) byStatus[row.status] = row.c
    // GĐ B: UI cần danh sách type/scope để dựng dropdown lọc (không đoán mò).
    const byType = {}
    for (const row of db.prepare('SELECT type, count(*) c FROM meta GROUP BY type').all()) byType[row.type] = row.c
    const byScope = {}
    for (const row of db.prepare('SELECT scope, count(*) c FROM meta GROUP BY scope').all()) byScope[row.scope] = row.c
    return { total, byStatus, byType, byScope, vectors: loadVectors().size }
  }

  /**
   * Cặp record active chồng chéo (cosine ≥ threshold).
   *
   * `limit` = số cặp tối đa trả về. Mặc định 20 vì report cho model đọc tay phải gọn;
   * nhưng bộ DỌN TỰ ĐỘNG (sweep.js) phải nhận `limit: Infinity` — nếu để 20 thì mỗi
   * đêm chỉ dọn 20 cặp đầu và phần còn lại kẹt vĩnh viễn (phát hiện 20/10).
   *
   * `excludeLinked` = bỏ cặp đã có cạnh liên tưởng (đã biết quan hệ, không phải trùng).
   * Không ghi usage.log (tránh tự làm tươi decay).
   */
  function overlapPairs (threshold = 0.87, { limit = 20, excludeLinked = false } = {}) {
    const metas = listMeta({}).map((m) => ({ ...m, vec: loadVectors().get(m.id) }))
    const pairs = []
    for (let i = 0; i < metas.length; i += 1) {
      for (let j = i + 1; j < metas.length; j += 1) {
        const a = metas[i]; const b = metas[j]
        if (!a.vec || !b.vec) continue
        const s = cosine(a.vec, b.vec)
        if (s >= threshold) {
          if (excludeLinked && linksOf(a.id).some((l) => l.src === b.id || l.dst === b.id)) continue
          pairs.push({
            a: { id: a.id, statement: a.statement, scope: a.scope, confidence: a.confidence },
            b: { id: b.id, statement: b.statement, scope: b.scope, confidence: b.confidence },
            similarity: Math.round(s * 1000) / 1000
          })
        }
      }
    }
    pairs.sort((x, y) => y.similarity - x.similarity)
    return Number.isFinite(limit) ? pairs.slice(0, limit) : pairs
  }

  /**
   * GĐ C (11/11): record MỚI (chưa vào index) giống record nào đã có?
   * So vector truyền vào với mọi vector đang lưu, trả cặp ≥ threshold.
   * Dùng cho dedup trước khi ghi auto-capture / tự xử pending. Mặc định chỉ so
   * record active; includeInactive=true so cả pending/superseded (chặn hồi sinh
   * nội dung đã gộp). Không ghi usage.log.
   */
  function similarTo (vec, threshold = 0.87, { includeInactive = false } = {}) {
    const allowed = includeInactive ? null : new Set(listMeta({}).map((m) => m.id))
    const out = []
    for (const [id, v] of loadVectors()) {
      if (allowed !== null && !allowed.has(id)) continue
      const s = cosine(vec, v)
      if (s >= threshold) out.push({ id, similarity: Math.round(s * 1000) / 1000 })
    }
    return out.sort((a, b) => b.similarity - a.similarity)
  }

  /** Vector đã lưu của record (null nếu chưa embed) — GĐ C dedup pending theo cosine. */
  function vectorOf (id) { return loadVectors().get(id) ?? null }

  return { upsert, remove, getMeta, listMeta, countMeta, search, rebuild, backfillEmbeddings, stats, overlapPairs, linksOf, pickDreamPairs, similarTo, vectorOf, tagsOf, tagFacets, tagRowCount, backfillTags, indexResource, backfillResources, resourceRange, searchResources, dbPath: DB_PATH }
}
