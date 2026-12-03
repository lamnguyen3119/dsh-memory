/**
 * dsh-memory/lib/tools.js — 9 tool cho model (SPEC v2 §7.1).
 * Mô tả theo hành vi (agent-experience): luật nằm ở tham số, không lặp với prompt section.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import {
  TYPES, runExclusive, ensureRepo, nextId, recordPath, readRecord, listRecords,
  writeRecordAndCommit, deleteRecordFile, regenerateDigest, git, isReadOnly,
  appendOpsFile, CORRECTIONS, DELETED_LOG, USAGE_LOG, OPS,
  RESOURCES, resourcePath, writeResourceAndCommit, listResources
} from './store.js'
// Sợi dây nằm trong câu văn (mức A): `[[mem_…]]` → cạnh `related` (xem lib/wikilink.js)
import { extractWikiTargets } from './wikilink.js'

/** Nhật ký consolidation hằng đêm (GĐ2) — mỗi đêm một dòng. */
const CONSOLIDATION_LOG = path.join(OPS, 'consolidation.log')

/**
 * Ngưỡng gộp TỰ ĐỘNG (sweep.js). Đo thật trên 233 record ngày 20/10: các cặp THẬT SỰ
 * trùng nằm ở 0,88–0,92; cặp 0,82–0,85 đều là hai record KHÁC nội dung cùng chủ đề
 * (vd. "Acme chia 2 khối" vs "Sale chia AGS/WGS"). 0,87 mặc định cũ đã an toàn, nhưng
 * đặt tên hằng ở đây để sau này chỉnh có chỗ để chỉnh — và gộp thì KHÔNG mất gì
 * (bản bị gộp vẫn nằm nguyên trong git, chỉ đổi trạng thái superseded).
 */
const SWEEP_THRESHOLD = 0.87
import { writeViewsAndCommit } from './views.js'
import { ingestOutboxQueue, peekOutbox } from './outbox.js'
import {
  sweepDuplicates, purgeTrash, appendSweepLog, summarizeSweep, isHumanMemory, sweepStale
} from './sweep.js'
// GĐ C (11/11): auto-capture + tầng LLM dùng chung (tách từ reason để distill tái dụng).
import { createAutocap } from './autocap.js'
import { pickReasonRoute, pickReasonRoutes, llmText, makeRouteLogger } from './llm.js'
import { fold } from './fold.js'

const MAX_STATEMENT = 600

/**
 * Sổ "cặp ngủ đã thử" (mức A, 20/10) — để đêm sau không đề xuất lại đúng cặp mà đêm
 * trước đã bỏ. Đo trước khi làm: 7 đêm × 5 cặp = 35 cặp đề xuất, chỉ 1 cạnh được tạo,
 * vì bản cũ không nhớ gì nên cặp bị bỏ lại quay về y nguyên đêm sau.
 *
 * Lưu ở `storages/memory-ops/dream-tried.json` (dữ liệu vận hành của MÁY NÀY, không
 * phải repo bộ nhớ). Quá DREAM_RETRY_DAYS ngày thì cho thử lại — nối được hay không có
 * thể đổi khi có ký ức mới làm cầu.
 */
const DREAM_TRIED = path.join(OPS, 'dream-tried.json')
const DREAM_RETRY_DAYS = 45

function readDreamTried () {
  try {
    const raw = JSON.parse(fs.readFileSync(DREAM_TRIED, 'utf8'))
    const cutoff = Date.now() - DREAM_RETRY_DAYS * 24 * 3600 * 1000
    const out = {}
    for (const [key, iso] of Object.entries(raw ?? {})) {
      if ((Date.parse(iso) || 0) >= cutoff) out[key] = iso
    }
    return out
  } catch { return {} }
}

function writeDreamTried (tried, pairs) {
  const now = new Date().toISOString()
  for (const p of pairs) {
    if (!p?.a?.id || !p?.b?.id) continue
    tried[[p.a.id, p.b.id].sort().join('|')] = now
  }
  try {
    fs.mkdirSync(OPS, { recursive: true })
    fs.writeFileSync(DREAM_TRIED, JSON.stringify(tried, null, 1))
  } catch { /* sổ này chỉ để đỡ lặp; ghi hỏng thì đêm sau cùng lắm đề xuất lại */ }
}

function nowIso () { return new Date().toISOString() }

function sessionRef (exec) {
  const agent = exec?.agent
  const id = agent?.id
  if (typeof id !== 'string' || id === '') return 'session/external'
  const seq = typeof agent?.session?.snapshotEvents === 'function'
    ? agent.session.snapshotEvents().length
    : null
  return seq === null ? `session/${id}` : `session/${id}#seq=${seq}`
}

function bad (message) { throw new Error(`memory: ${message}`) }

function cleanStatement (raw) {
  if (typeof raw !== 'string') bad('statement phải là chuỗi')
  const s = raw.replace(/\s+/g, ' ').trim()
  if (s === '') bad('statement không được rỗng')
  if (s.length > MAX_STATEMENT) bad(`statement dài quá ${MAX_STATEMENT} ký tự — tách thành nhiều record (quy tắc nguyên tử: 1 sự kiện = 1 record)`)
  return s
}

/**
 * Lọc chất lượng lúc GHI (4/11, học từ mneme quality-filter + auto-memory filterPoints):
 * chặn record rác trước khi nó thành một commit trong repo bộ nhớ và chiếm chỗ trong
 * digest 4.500 ký tự. Chỉ áp cho đường TẠO MỚI, không đụng record đã có.
 */
const MIN_STATEMENT = 8 // dưới mức này gần như chắc chắn là mẩu vụn
function checkQuality (s, opts = {}) {
  if (s.length < MIN_STATEMENT) {
    bad(`statement quá ngắn (${s.length} < ${MIN_STATEMENT} ký tự) — một ký ức cần đủ nghĩa để đứng riêng`)
  }
  // tự tham chiếu: "nhớ lại", "ghi nhớ rằng", "memory này"… không phải nội dung
  if (/^(nhớ lại|ghi nhớ|hãy nhớ|remember|note to self)\b/i.test(s)) {
    bad('statement là lời tự nhủ, không phải nội dung ký ức — viết thẳng điều cần nhớ')
  }
  // lặp ký tự: "aaaaaaa", "..........", "hahahaha"
  if (/(.)\1{5,}/.test(s)) bad('statement lặp ký tự vô nghĩa')
  // không có chữ/số nào (chỉ dấu câu, emoji, khoảng trắng)
  if (!/[\p{L}\p{N}]/u.test(s)) bad('statement không có chữ hoặc số')
  // trùng lặp trong CÙNG một lần gọi nhiều statement (so ở caller)
  if (opts.seen instanceof Set) {
    const key = s.toLowerCase()
    if (opts.seen.has(key)) bad('statement trùng với một statement khác trong cùng lần gọi')
    opts.seen.add(key)
  }
  return s
}

function checkType (raw) {
  if (raw === undefined || raw === null) return 'fact'
  if (!TYPES.includes(raw)) bad(`type phải thuộc: ${TYPES.join(', ')}`)
  return raw
}

function checkScope (raw) {
  if (raw === undefined || raw === null) return 'self'
  if (typeof raw !== 'string') bad('scope phải là chuỗi')
  if (raw === 'self') return raw
  if (/^(person|project|life|knowledge)\/[^\s/]+$/.test(raw)) return raw
  bad('scope phải là "self" hoặc "<nhóm>/<slug>" với nhóm ∈ person | project | life | knowledge')
}

function checkConfidence (raw) {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw)) bad('confidence phải là số 0–1')
  return Math.min(1, Math.max(0, raw))
}

/** tags cho đường SỬA (correct) — cùng khuôn capture: mảng chuỗi, tối đa 8. */
function checkTags (raw) {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) bad('tags phải là mảng chuỗi')
  return raw.map(String).slice(0, 8)
}

/**
 * Chuẩn hoá tham số lọc theo thẻ: chấp nhận mảng chuỗi HOẶC chuỗi phân cách phẩy
 * ("laptop,may-a"). Trim + lowercase + khử trùng, tối đa 8 — khớp cách indexer lưu thẻ.
 */
function normalizeTagsArg (raw) {
  if (raw === undefined || raw === null) return []
  const list = Array.isArray(raw) ? raw : String(raw).split(',')
  const out = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const tag = item.trim().toLowerCase()
    if (tag === '' || out.includes(tag)) continue
    out.push(tag)
    if (out.length >= 8) break
  }
  return out
}

/**
 * media: [{path, caption}] — ảnh/tệp đính kèm của ký ức (13/11). Tối đa 4 mục; `path` phải là
 * đường dẫn TUYỆT ĐỐI và tồn tại (agent đọc lại bằng read_image), caption ≤ 300 ký tự và được
 * đưa vào FTS để tìm bằng chữ. Sai thì báo lỗi rõ, không âm thầm bỏ.
 */
function checkMedia (raw) {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) bad('media phải là mảng [{path, caption}]')
  const out = []
  for (const item of raw.slice(0, 4)) {
    const filePath = typeof item?.path === 'string' ? item.path.trim() : ''
    if (filePath === '') bad('media[].path không được rỗng')
    if (!path.isAbsolute(filePath)) bad(`media path phải là đường dẫn tuyệt đối: ${filePath}`)
    if (!fs.existsSync(filePath)) bad(`media path không tồn tại: ${filePath}`)
    const caption = typeof item?.caption === 'string' ? item.caption.trim().slice(0, 300) : ''
    out.push({ path: filePath, ...(caption !== '' ? { caption } : {}) })
  }
  return out.length > 0 ? out : undefined
}

function checkExpires (raw) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(raw)) {
    bad('expires_at phải là ISO 8601, ví dụ 2026-12-31 hoặc 2026-12-31T23:59:59+07:00')
  }
  return raw
}

function briefRec (rec) {
  const out = {
    id: rec.id, statement: rec.statement, type: rec.type, scope: rec.scope,
    status: rec.status, confidence: rec.confidence,
    // SQLite trả 0/1 cho cột pinned, file record lại trả true/false → chuẩn hoá để model/UI
    // không thấy "pinned: false" trên record thật sự đã ghim (phát hiện 13/11 khi thử memory_brief).
    pinned: rec.pinned === true || rec.pinned === 1
  }
  // 4/11: model cần biết record CŨ hay MỚI để chấm độ tin — trước đây briefRec bỏ
  // mất observed_at nên mọi kết quả trông như nhau. Chỉ ngày (YYYY-MM-DD), không giờ.
  if (typeof rec.observed_at === 'string' && rec.observed_at.length >= 10) {
    out.observed_at = rec.observed_at.slice(0, 10)
  }
  // Ảnh đính kèm: bản gọn chỉ nêu số lượng + caption ngắn (đường dẫn đầy đủ ở detail/get),
  // để mỗi hit không phình thêm vài trăm ký tự.
  if (Array.isArray(rec.media) && rec.media.length > 0) {
    out.media_count = rec.media.length
    out.media = rec.media.slice(0, 2).map((m) => ({ path: m.path, ...(m.caption ? { caption: m.caption } : {}) }))
  }
  // ngữ cảnh gốc (source_hint) — cắt ngắn, chỉ khi có, để không phình kết quả
  if (typeof rec.body === 'string' && rec.body.trim() !== '') {
    out.body = rec.body.length > 180 ? `${rec.body.slice(0, 180)}…` : rec.body
  }
  return out
}

/**
 * briefRec nhưng tôn trọng tham số `detail` của memory_search (progressive disclosure,
 * học từ memsearch search→expand): mặc định gọn như trên; detail=true thì giữ thân
 * record ĐẦY ĐỦ — model tự xin khi bản gọn chưa đủ.
 */
function detailRec (rec) {
  const out = briefRec(rec)
  if (typeof rec.body === 'string' && rec.body.trim() !== '') out.body = rec.body
  if (Array.isArray(rec.tags) && rec.tags.length > 0) out.tags = rec.tags
  if (Array.isArray(rec.media) && rec.media.length > 0) out.media = rec.media
  if (rec.resource && typeof rec.resource === 'object') out.resource = rec.resource
  if (Array.isArray(rec.links) && rec.links.length > 0) out.links = rec.links
  if (rec.source !== undefined) out.source = rec.source
  return out
}

/** ───────────────────────────── Tools ───────────────────────────── */

/**
 * `ctx` là context cordis của plugin (trước 11/11 bỏ trống — tham số đầu từng tên
 * `store`, không dùng). GĐ A cần `ctx.llm` cho memory_reason; truyền cả ctx để
 * sau này thêm service khác không phải đổi chữ ký lần nữa.
 * `opts.autocap` (GĐ C): {enabled, distill} từ settings — mặc định bật, distill đêm.
 */
export function createMemoryTools (ctx, indexer, embedClient, opts = {}) {

  /**
   * capture: ghi 1–N record (SPEC §7.2 — nguyên tử từng record).
   * `internal` (GĐ C) chỉ dành cho caller NỘI BỘ (auto-capture): {sourceKind, ref}
   * để ghi nguồn "auto-capture" + ref session gốc. Tool/route không truyền tham số
   * này → hành vi cũ giữ nguyên (model không tự đặt được source kind).
   */
  async function capture (args, exec, internal = {}) {
    const list = Array.isArray(args?.statements) ? args.statements : bad('statements phải là mảng')
    if (list.length === 0) bad('statements không được rỗng')
    if (list.length > 20) bad('tối đa 20 statement mỗi lượt')
    const ref = typeof internal?.ref === 'string' && internal.ref !== '' ? internal.ref : sessionRef(exec)
    const created = []
    const failed = []
    const seen = new Set() // chặn trùng ngay trong một lần gọi
    await runExclusive(async () => {
      await ensureRepo()
      for (const raw of list) {
        try {
          const statement = checkQuality(cleanStatement(raw?.statement), { seen })
          const rec = {
            id: await nextId(),
            type: checkType(raw?.type),
            scope: checkScope(raw?.scope),
            statement,
            confidence: checkConfidence(raw?.confidence) ?? 0.5,
            observed_at: nowIso(),
            // proposed: true → đề xuất phỏng vấn/khởi tạo (SPEC §4.3b) — vào hàng chờ,
            // chỉ người dùng duyệt mới thành active. Model không thể tự ghi active qua nhánh này.
            status: raw?.proposed === true ? 'pending_review' : 'active',
            tags: Array.isArray(raw?.tags) ? raw.tags.map(String).slice(0, 8) : [],
            pinned: raw?.pinned === true,
            expires_at: checkExpires(raw?.expires_at),
            source: {
              kind: raw?.proposed === true
                ? 'interview'
                : (typeof internal?.sourceKind === 'string' && internal.sourceKind !== '' ? internal.sourceKind : 'user_statement'),
              ref,
              at: nowIso()
            },
            body: typeof raw?.source_hint === 'string' ? raw.source_hint.slice(0, 500) : ''
          }
          const media = checkMedia(raw?.media)
          if (media !== undefined) rec.media = media
          if (rec.pinned) rec.confidence = Math.max(rec.confidence, 0.9)
          await writeRecordAndCommit(rec, `mem: +${rec.id} ${rec.type} ${rec.scope}`)
          indexer.upsert(rec)
          try { await indexer.backfillEmbeddings([rec]) } catch { /* vector bù ở memory_rebuild */ }
          // mức A: `[[mem_…]]` trong statement/body → cạnh `related` ngay khi tạo
          const wire = await linkFromWikilinks(rec)
          created.push({ ...briefRec(rec), ...(wire.created.length > 0 ? { wikilinks: wire.created } : {}), ...(wire.missing.length > 0 ? { wikilinks_missing: wire.missing } : {}) })
        } catch (e) {
          failed.push({ statement: typeof raw?.statement === 'string' ? raw.statement.slice(0, 80) : '(sai định dạng)', error: String(e.message ?? e) })
        }
      }
      if (created.length > 0) {
        await regenerateDigest(await listRecords())
      }
    })
    return { created, failed }
  }

  /**
   * Sinh cạnh từ wikilink trong thân record (mức A, 20/10) — sợi dây nằm ngay trong câu văn.
   *
   * Gọi SAU khi record đã ghi xong (trong cùng runExclusive). Với mỗi `[[mem_…]]` tìm thấy:
   *  - record đích không tồn tại → trả `missing` để báo cho người viết, KHÔNG sinh cạnh ma;
   *  - đã có cạnh giữa hai bên (bất kể ai giữ) → bỏ qua;
   *  - còn lại → thêm cạnh `related` vào record MỚI HƠN (đúng quy ước §4.4b) rồi commit.
   *
   * Trả `{ created, missing }` để capture/correct báo lại được.
   */
  async function linkFromWikilinks (rec) {
    const targets = extractWikiTargets(rec, rec.id)
    const created = []
    const missing = []
    for (const target of targets) {
      try {
        const other = await readRecord(target.id)
        if (other === undefined) {
          missing.push({ id: target.id, label: target.label ?? null })
          continue
        }
        const ta = Date.parse(rec.observed_at ?? '') || 0
        const tb = Date.parse(other.observed_at ?? '') || 0
        const host = (tb > ta || (tb === ta && String(other.id) > String(rec.id))) ? other : rec
        const guest = host.id === rec.id ? other : rec
        const already = (Array.isArray(host.links) ? host.links : []).some((l) => l?.to === guest.id) ||
          (Array.isArray(guest.links) ? guest.links : []).some((l) => l?.to === host.id)
        if (already) continue
        // wikilink = lời nhắc ĐƯỢC VIẾT THẲNG trong thân record → extracted, chắc 1.0 (21/11)
        host.links = [...(Array.isArray(host.links) ? host.links : []), { to: guest.id, kind: 'related', confidence: 1, source_kind: 'extracted', note: 'wikilink trong thân record' }]
        await writeRecordAndCommit(host, `mem: link ${host.id} --related--> ${guest.id} (wikilink)`)
        indexer.upsert(host)
        created.push({ a: host.id, b: guest.id, kind: 'related' })
      } catch (e) {
        // một dây hỏng không được làm hỏng cả lần ghi record
        missing.push({ id: target.id, label: target.label ?? null, error: String(e.message ?? e) })
      }
    }
    return { created, missing }
  }

  /** search: 3 tầng + suy biến (SPEC §5). */
  async function search (args) {
    const query = typeof args?.query === 'string' ? args.query.trim() : bad('query phải là chuỗi không rỗng')
    if (query === '') bad('query không được rỗng')
    const limit = args?.limit === undefined ? 6 : (Number.isFinite(args.limit) ? args.limit : bad('limit phải là số'))
    // Lọc theo THẺ (13/11, học ReMe): `tags` = mảng thẻ; `tag_mode` = 'any' (mặc định) | 'all'.
    const tags = normalizeTagsArg(args?.tags)
    const tagMode = args?.tag_mode === 'all' ? 'all' : 'any'
    const filter = {
      type: typeof args?.type === 'string' ? args.type : undefined,
      scope: typeof args?.scope === 'string' ? args.scope : undefined,
      scopePrefix: typeof args?.scope_prefix === 'string' ? args.scope_prefix : undefined,
      include_inactive: args?.include_inactive === true,
      ...(tags.length > 0 ? { tags, tagMode } : {})
    }
    const { hits, via, resources, degraded, weak_match, signals } = await indexer.search(query, filter, limit)
    const detail = args?.detail === true
    const shaper = detail ? detailRec : briefRec
    // detail=true: hàng meta trong SQLite không giữ `body`/`links`/`source` — phải đọc
    // lại file record. Chỉ làm khi model xin (progressive disclosure), nên không tốn
    // I/O cho đường search thường.
    let shaped
    if (detail) {
      shaped = await Promise.all(hits.map(async (h) => {
        const full = await readRecord(h.id)
        return detailRec(full ?? h)
      }))
    } else {
      shaped = hits.map(shaper)
    }
    return {
      hits: shaped,
      // Vòng lan truyền (GĐ2.5): record khác chủ đề kéo vào theo cạnh — đọc `via` để biết
      // nó xuất hiện VÌ SAO; kind=contradicts → đối lập (#9), insight_from → cơ sở suy luận.
      via: via ?? [],
      // 13/11: tài liệu đã nuốt — mỗi mục là một LINE-RANGE (đọc tiếp bằng memory_read_resource).
      ...(Array.isArray(resources) && resources.length > 0 ? { resources } : {}),
      degraded,
      // 21/11 (học graphify): điểm ngữ nghĩa thấp → nói thẳng "có thể không liên quan",
      // đừng để model coi kết quả gần nhất là bằng chứng. Chỉ gắn khi weak thật.
      ...(weak_match ? {
        weak_match: true,
        note: 'Điểm khớp ngữ nghĩa THẤP — các kết quả chỉ là gần nhất, CÓ THỂ không liên quan. Đừng coi là bằng chứng: thử từ khoá khác, lọc bằng memory_tags, hoặc nói thẳng bộ nhớ chưa có điều này.',
        signals: signals ?? null
      } : {}),
      ...(hits.length === 0 ? { note: 'Không tìm thấy ký ức nào khớp truy vấn.' } : {}),
      // 15/11 (Omnigraph ranking object): tự mô tả cách xếp hạng — agent gọi
      // biết điểm nào tốt hơn và khi nào kết quả CÓ THỂ thiếu (exhaustive=false:
      // API embed/rerank lỗi lùi FTS, hoặc bị cắt bởi limit) để tìm rộng lại.
      // Không bao giờ chứa query text/parameter (riêng tư).
      ranking: {
        by: degraded?.embed ? 'fts' : (degraded?.rerank ? 'fts+vector' : 'fts+vector+rerank'),
        order: 'descending',
        exhaustive: !(degraded?.embed || degraded?.rerank) && hits.length < limit,
        score_columns: []
      }
    }
  }

  /**
   * ─── Thẻ (13/11, học ReMe "Memory Tags") ───
   * Đếm record theo thẻ để model biết bộ nhớ đang có những thẻ nào rồi lọc bằng
   * `memory_search(tags:[...])`. Đường ĐỌC nên chạy được cả máy chỉ-đọc.
   */
  async function tags (args) {
    const filter = {
      type: typeof args?.type === 'string' ? args.type : undefined,
      scope: typeof args?.scope === 'string' ? args.scope : undefined,
      scopePrefix: typeof args?.scope_prefix === 'string' ? args.scope_prefix : undefined,
      include_inactive: args?.include_inactive === true
    }
    const limit = args?.limit === undefined ? 100 : (Number.isFinite(args.limit) ? args.limit : bad('limit phải là số'))
    const rows = indexer.tagFacets(filter, limit)
    const matches = normalizeTagsArg(args?.tags)
    const out = { tags: rows, total_tags: rows.length }
    // Có truyền `tags` → trả luôn số record khớp kiểu any/all cho model biết ngay.
    if (matches.length > 0) {
      const mode = args?.tag_mode === 'all' ? 'all' : 'any'
      out.matched = indexer.countMeta({ ...filter, tags: matches, tagMode: mode })
      out.matched_query = { tags: matches, mode }
    }
    return out
  }

  /**
   * ─── Brief (13/11, học ReMe "proactive_read") ───
   * Một lượt gọi trả về đúng thứ cần nhớ TRƯỚC khi làm việc: ghim, liên quan tới chủ đề
   * đang làm, cảnh báo mâu thuẫn, và ký ức mới. Không gọi LLM → rẻ, chạy được mọi lúc.
   * Không truyền `about` thì bỏ phần search, chỉ trả ghim + mới + cảnh báo.
   */
  async function brief (args) {
    const about = typeof args?.about === 'string' && args.about.trim() !== '' ? args.about.trim() : null
    const days = Number.isFinite(args?.days) ? Math.max(1, Math.min(365, Math.trunc(args.days))) : 14
    const limit = Number.isFinite(args?.limit) ? Math.max(1, Math.min(10, Math.trunc(args.limit))) : 5
    const pinned = indexer.listMeta({ sort: 'pinned' }).filter((m) => m.pinned === 1).slice(0, limit).map(briefRec)
    const since = new Date(Date.now() - days * 86400000).toISOString()
    const recent = indexer.listMeta({ sort: 'newest' })
      .filter((m) => String(m.observed_at ?? m.updated_at ?? '') >= since)
      .slice(0, limit)
      .map(briefRec)
    let relevant = []
    let degraded = { embed: false, rerank: false }
    let relevantWeak = false
    if (about !== null) {
      const found = await indexer.search(about, {}, limit)
      relevant = (found.hits ?? []).map(briefRec)
      degraded = found.degraded ?? degraded
      relevantWeak = found.weak_match === true
    }
    // Cảnh báo mâu thuẫn (§4.4b): cạnh `contradicts` chạm tới bất kỳ record nào ở trên.
    const touched = new Set([...pinned, ...relevant, ...recent].map((r) => r.id))
    const warnings = []
    for (const r of [...relevant, ...pinned]) {
      for (const l of indexer.linksOf(r.id)) {
        if (String(l.kind) !== 'contradicts') continue
        const other = l.src === r.id ? l.dst : l.src
        if (!touched.has(other)) continue
        const key = [r.id, other].sort().join('|')
        if (warnings.some((w) => w.key === key)) continue
        warnings.push({ key, a: r.id, b: other, note: l.note ?? null })
      }
    }
    for (const w of warnings) delete w.key
    return {
      ...(about !== null ? { about } : {}),
      pinned,
      ...(relevant.length > 0 ? { relevant } : {}),
      ...(relevantWeak ? { relevant_weak: true, relevant_note: 'Mục relevant khớp ngữ nghĩa THẤP — có thể không liên quan, đừng coi là bằng chứng.' } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      recent,
      degraded
    }
  }

  /**
   * ─── auto_resource (13/11, học ReMe): nuốt MỘT file thành tài liệu trong repo ───
   * File văn bản/markdown/CSV/JSON → đọc thẳng; PDF → `pdftotext -layout`; ảnh → record
   * có `media` (không OCR). Mỗi tài liệu = 1 file `resources/<id>.md` = 1 commit; nội dung
   * được chunk theo DÒNG vào index nên search trả về line-range chứ không nhồi cả file.
   */
  const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.yml', '.yaml', '.log', '.ini', '.js', '.mjs', '.cjs', '.ts', '.py', '.sh', '.sql', '.html', '.css'])
  const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])
  const MAX_INGEST_BYTES = 20 * 1024 * 1024

  async function nextResourceId () {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const prefix = `res_${day}_`
    let max = 0
    for (const f of fs.existsSync(RESOURCES) ? fs.readdirSync(RESOURCES) : []) {
      if (!f.startsWith(prefix)) continue
      const n = Number(f.slice(prefix.length, prefix.length + 4))
      if (Number.isFinite(n) && n > max) max = n
    }
    return `${prefix}${String(max + 1).padStart(4, '0')}`
  }

  /** PDF → text bằng pdftotext (poppler). Ném lỗi rõ nếu máy thiếu công cụ. */
  function pdfToText (filePath) {
    return new Promise((resolve, reject) => {
      execFile('pdftotext', ['-layout', '-enc', 'UTF-8', filePath, '-'], { maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
        if (err) {
          reject(new Error(`pdftotext lỗi (cài poppler-utils?): ${String(err.message ?? err)}`))
          return
        }
        resolve(String(stdout ?? ''))
      })
    })
  }

  async function ingestFile (args) {
    const filePath = typeof args?.path === 'string' ? args.path.trim() : bad('path phải là chuỗi')
    if (!path.isAbsolute(filePath)) bad('path phải là đường dẫn tuyệt đối')
    if (!fs.existsSync(filePath)) bad(`không thấy file: ${filePath}`)
    const st = fs.statSync(filePath)
    if (!st.isFile()) bad('path phải là file, không phải thư mục')
    if (st.size > MAX_INGEST_BYTES) bad(`file quá lớn (${Math.round(st.size / 1048576)} MB > 20 MB)`)
    const ext = path.extname(filePath).toLowerCase()
    const title = typeof args?.title === 'string' && args.title.trim() !== ''
      ? args.title.trim().slice(0, 200)
      : path.basename(filePath)

    // Ảnh: không OCR — tạo record đa phương tiện để agent tự đọc bằng read_image khi cần.
    if (IMAGE_EXT.has(ext)) {
      const caption = typeof args?.caption === 'string' ? args.caption.trim().slice(0, 300) : ''
      const rec = {
        id: await nextId(),
        type: checkType(args?.type) ?? 'fact',
        scope: checkScope(args?.scope),
        statement: checkQuality(String(args?.statement ?? title), {}),
        confidence: checkConfidence(args?.confidence) ?? 0.6,
        observed_at: nowIso(),
        status: 'active',
        tags: Array.isArray(args?.tags) ? args.tags.map(String).slice(0, 8) : [],
        pinned: false,
        media: [{ path: filePath, ...(caption !== '' ? { caption } : {}) }],
        source: { kind: 'ingest', ref: filePath, at: nowIso() },
        body: caption
      }
      await writeRecordAndCommit(rec, `mem: +${rec.id} media ${path.basename(filePath)}`)
      indexer.upsert(rec)
      await regenerateDigest(await listRecords())
      return { record: detailRec(rec), resource: null, note: 'ảnh chỉ lưu đường dẫn + caption (không OCR); đọc nội dung bằng read_image khi cần' }
    }

    let text
    if (ext === '.pdf') {
      text = await pdfToText(filePath)
    } else if (TEXT_EXT.has(ext) || st.size < 512 * 1024) {
      text = await fs.promises.readFile(filePath, 'utf8')
    } else {
      bad(`định dạng chưa hỗ trợ: ${ext || '(không có đuôi)'} — hỗ trợ ảnh, .pdf, và file văn bản`)
    }
    text = String(text).replace(/\r\n/g, '\n').trim()
    if (text === '') bad('file không có nội dung văn bản (PDF scan ảnh cần OCR — chưa hỗ trợ)')

    let created = null
    let indexed = null
    await runExclusive(async () => {
      const resId = await nextResourceId()
      const written = await writeResourceAndCommit(
        { id: resId, source_path: filePath, title, kind: ext === '.pdf' ? 'pdf' : 'text', text },
        `mem: +resource ${resId} ${path.basename(filePath)}`
      )
      const chunksInfo = indexer.indexResource({
        id: resId, body: text, title, source_path: filePath, lines: written.lines, sha256: written.sha256
      })
      indexed = { ...written, chunks: chunksInfo.chunks }
      const excerpt = text.split('\n').filter((l) => l.trim() !== '').slice(0, 3).join(' ').slice(0, 300)
      const rec = {
        id: await nextId(),
        type: checkType(args?.type) ?? 'fact',
        scope: checkScope(args?.scope),
        statement: String(args?.statement ?? `Tài liệu: ${title}`).slice(0, 600),
        confidence: checkConfidence(args?.confidence) ?? 0.7,
        observed_at: nowIso(),
        status: 'active',
        tags: Array.isArray(args?.tags) ? args.tags.map(String).slice(0, 8) : [],
        pinned: false,
        resource: { id: resId, path: written.path, lines: written.lines, sha256: written.sha256 },
        source: { kind: 'ingest', ref: filePath, at: nowIso() },
        body: excerpt
      }
      await writeRecordAndCommit(rec, `mem: +${rec.id} fact (ingest ${resId})`)
      indexer.upsert(rec)
      created = rec
      await regenerateDigest(await listRecords())
    })
    return {
      record: detailRec(created),
      resource: indexed,
      note: 'tìm bằng memory_search (mục resources trả line-range); đọc cả khoảng bằng memory_read_resource'
    }
  }

  /** Đọc một khoảng dòng của tài liệu đã nuốt — đường "line-range" khi cần xem thêm. */
  async function readResource (args) {
    const resId = typeof args?.res_id === 'string' ? args.res_id.trim() : bad('res_id phải là chuỗi (res_YYYYMMDD_NNNN)')
    const from = Number.isFinite(args?.start_line) ? args.start_line : undefined
    const to = Number.isFinite(args?.end_line) ? args.end_line : undefined
    const out = indexer.resourceRange(resId, from ?? 1, to ?? undefined)
    if (out === null) bad(`không có tài liệu ${resId} trong index (nạp lại bằng memory_rebuild)`)
    return out
  }

  /**
   * ─── Brief ĐẦU PHIÊN (13/11): nội dung được chèn vào system prompt MỘT lần mỗi phiên ───
   * Khác digest (MEMORY.md: ghim + điểm cao) — phần này trả những thứ digest KHÔNG nói:
   * cam kết sắp tới hạn, ký ức mới trong 24h, cảnh báo mâu thuẫn đang mở, và một câu nhắc
   * cách tra cứu. Không gọi LLM, không gọi embed; giới hạn ≤ 600 ký tự để không phình prompt.
   * @param {{now?: number, maxChars?: number}} opts
   * @returns {{text: string, data: object}}
   */
  function sessionBrief (opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : Date.now()
    const maxChars = Number.isFinite(opts.maxChars) ? opts.maxChars : 600
    const soon = new Date(now + 7 * 86400000).toISOString().slice(0, 10)
    const today = new Date(now).toISOString().slice(0, 10)
    const since24 = new Date(now - 86400000).toISOString().slice(0, 10)
    let deadlines = []
    let fresh = []
    let warnings = 0
    try {
      deadlines = indexer.listMeta({ type: 'commitment', sort: 'newest' })
        .filter((m) => typeof m.expires_at === 'string' && m.expires_at !== '' && m.expires_at.slice(0, 10) <= soon)
        .slice(0, 3)
      fresh = indexer.listMeta({ sort: 'newest' })
        .filter((m) => String(m.observed_at ?? '').slice(0, 10) >= since24)
        .slice(0, 3)
      for (const m of indexer.listMeta({ sort: 'pinned' }).slice(0, 40)) {
        if (indexer.linksOf(m.id).some((l) => String(l.kind) === 'contradicts')) warnings += 1
      }
    } catch { /* index hỏng: brief rỗng, không làm hỏng prompt */ }

    const lines = [`Đầu phiên ${today} — bộ nhớ dài hạn:`]
    if (deadlines.length > 0) {
      lines.push('· Cam kết sắp tới hạn (≤7 ngày):')
      for (const d of deadlines) lines.push(`  - ${String(d.expires_at).slice(0, 10)}: ${String(d.statement).slice(0, 110)} [${d.id}]`)
    }
    if (fresh.length > 0) {
      lines.push('· Ký ức mới 24h qua:')
      for (const f of fresh) lines.push(`  - ${String(f.statement).slice(0, 100)} [${f.id}]`)
    }
    if (warnings > 0) lines.push(`· Có ${warnings} ký ức đang mâu thuẫn với ký ức khác — nêu cả hai phía khi liên quan.`)
    lines.push('· Việc lớn: gọi memory_brief(about=…) trước; tìm nhanh thì memory_search(tags=…) hoặc memory_tags().')
    let text = lines.join('\n')
    if (text.length > maxChars) text = text.slice(0, maxChars - 1) + '…'
    return { text, data: { deadlines: deadlines.map((d) => d.id), fresh: fresh.map((f) => f.id), warnings } }
  }

  /** ─── Dialectic-lite (GĐ A, UPGRADE-DESIGN §2): hỏi bộ nhớ → 1 LLM call tổng hợp ─── */

  /** System prompt: chỉ dựa record được đưa, dẫn id làm bằng chứng, không biết thì nói. */
  const REASON_SYSTEM = [
    'Bạn là tầng tổng hợp của bộ nhớ dài hạn cá nhân. Dựa CHỈ trên các record bộ nhớ được cung cấp, trả lời câu hỏi về người dùng.',
    '- Dẫn id record (dạng mem_YYYYMMDD_NNNN) ngay trong câu trả lời làm bằng chứng, ví dụ: "Anh thích cà phê sáng [mem_20261111_0001]".',
    '- Không có dữ kiện trong các record thì nói thẳng là không biết, KHÔNG bịa.',
    '- Các record mâu thuẫn nhau: nêu cả hai phía kèm id, không tự chọn một bên.',
    '- Trả lời bằng tiếng Việt, ngắn gọn, thẳng vào câu hỏi.'
  ].join('\n')
  const REASON_MAX_TOKENS = 1024
  const REASON_TIMEOUT_MS = 60000
  // GĐ C (11/11): CHEAP_MODEL_RE + pickReasonRoute + gom stream đã chuyển sang
  // lib/llm.js (pickReasonRoute, llmText) — reason và distill dùng CHUNG một đường.

  /**
   * reason: search record liên quan → 1 LLM call model rẻ → câu trả lời dẫn id.
   * Đường ĐỌC (không ghi repo) nên chạy được cả máy chỉ-đọc. ctx.llm thiếu → báo lỗi gọn.
   * Gom text chunk qua llmText (lib/llm.js — không BlockAssembler, package core không import được).
   */
  async function reason (args) {
    const query = typeof args?.query === 'string' ? args.query.trim() : bad('query phải là chuỗi không rỗng')
    if (query === '') bad('query không được rỗng')
    const scope = typeof args?.scope === 'string' && args.scope.trim() !== '' ? args.scope.trim() : undefined
    const llm = ctx?.llm
    if (!llm || typeof llm.prepareCall !== 'function') {
      bad('ctx.llm chưa sẵn sàng (inject thiếu llm?) — không tổng hợp được câu trả lời')
    }
    // detail=true: lấy cả thân record (bối cảnh) cho model đọc — progressive disclosure sẵn có.
    const found = await search({ query, ...(scope !== undefined ? { scope } : {}), limit: 8, detail: true })
    const hits = found.hits ?? []
    if (hits.length === 0) {
      return {
        answer: 'Không tìm thấy dữ kiện nào trong bộ nhớ liên quan đến câu hỏi này — không biết.',
        records: [], searched: 0, degraded: found.degraded
      }
    }
    const route = await pickReasonRoutes(llm)
    const recordsBlock = hits.map((h) => {
      const meta = [h.type, h.scope, h.observed_at ?? '?', `độ tin ${h.confidence ?? '?'}`].join(', ')
      const body = typeof h.body === 'string' && h.body.trim() !== '' ? `\n  bối cảnh: ${h.body}` : ''
      return `[${h.id}] (${meta}) ${h.statement}${body}`
    }).join('\n')
    // GĐ C: đường gọi LLM (prepareCall + gom stream) nằm ở lib/llm.js — distill tái dụng.
    const answer = await llmText(llm, route, {
      note: makeRouteLogger(OPS),
      system: REASON_SYSTEM,
      user: `Câu hỏi: ${query}\n\nCác record bộ nhớ:\n${recordsBlock}`,
      maxTokens: REASON_MAX_TOKENS,
      timeoutMs: REASON_TIMEOUT_MS
    })
    // Chỉ nhận id THẬT trong tập đã tìm — model bịa id thì loại, không trả id ma cho UI.
    const hitIds = new Set(hits.map((h) => h.id))
    const cited = [...new Set((answer.match(/mem_\d{8}_\d{4}/g) ?? []).filter((id) => hitIds.has(id)))]
    return { answer, records: cited, searched: hits.length, degraded: found.degraded }
  }

  /** ─── Hồ sơ người dùng (UPGRADE-DESIGN §7.1, 12/11): suy luận CÓ DẪN CHỨNG từ bộ nhớ ─── */

  /** Cache hồ sơ: dữ liệu vận hành của MÁY NÀY (storages), KHÔNG nằm trong repo bộ nhớ. */
  const PROFILE_CACHE = path.join(OPS, 'profile.json')
  const PROFILE_MAX_RECORDS = 60
  const PROFILE_MAX_TOKENS = 2048
  const PROFILE_TIMEOUT_MS = 90000
  const PROFILE_SECTIONS = ['tinh_cach', 'thoi_quen', 'so_thich', 'cong_viec', 'doi_song', 'nhan_khau']

  const PROFILE_SYSTEM = [
    'Bạn là tầng hồ sơ của bộ nhớ dài hạn cá nhân. Đọc các record được cung cấp và suy luận hồ sơ người dùng.',
    'Trả về DUY NHẤT một object JSON (không kèm chữ khác) đúng khuôn:',
    '{"tong_quan":"1-3 câu tổng quan","tinh_cach":[{"nhan_dinh":"…","records":["mem_YYYYMMDD_NNNN"]}],"thoi_quen":[],"so_thich":[],"cong_viec":[],"doi_song":[],"nhan_khau":[]}',
    'Mỗi nhận định (nhan_dinh) là MỘT câu tiếng Việt ngắn, BẮT BUỘC dẫn ít nhất một id record THẬT trong danh sách (trường records). Nhận định không dẫn được record thì KHÔNG viết.',
    'KHÔNG bịa: không có record nói về tuổi/tên/ngày sinh thì nhan_khau để mảng rỗng — tuyệt đối không đoán tuổi. Mục nào thiếu dữ liệu thì để mảng rỗng.',
    'Chỉ suy luận từ các record được đưa; record mâu thuẫn thì nêu cả hai phía trong cùng nhận định. Hồ sơ là SUY ĐOÁN từ bộ nhớ, không phải sự thật tuyệt đối.'
  ].join('\n')

  /** Gom record nguồn: scope self + type preference + life/* + person/* — active, ưu tiên ghim + độ tin cao, trần 60. */
  function pickProfileRecords () {
    const byId = new Map()
    const add = (rows) => { for (const r of rows) if (r && !byId.has(r.id)) byId.set(r.id, r) }
    add(indexer.listMeta({ scope: 'self', status: 'active', sort: 'pinned', limit: PROFILE_MAX_RECORDS }))
    add(indexer.listMeta({ type: 'preference', status: 'active', sort: 'pinned', limit: 40 }))
    add(indexer.listMeta({ scopePrefix: 'life/', status: 'active', sort: 'pinned', limit: 40 }))
    add(indexer.listMeta({ scopePrefix: 'person/', status: 'active', sort: 'pinned', limit: 40 }))
    const all = [...byId.values()]
    all.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || ((b.confidence ?? 0) - (a.confidence ?? 0)) || String(b.observed_at ?? '').localeCompare(String(a.observed_at ?? '')))
    return all.slice(0, PROFILE_MAX_RECORDS)
  }

  /** Tách object JSON từ trả lời LLM (khoan dung fence ```json``` + chữ thừa quanh). Hỏng → lỗi gọn. */
  function parseProfileJson (raw) {
    let text = String(raw ?? '').trim()
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
    if (fence) text = fence[1].trim()
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start === -1 || end <= start) bad('hồ sơ: không tìm thấy object JSON trong trả lời LLM')
    try { return JSON.parse(text.slice(start, end + 1)) } catch (e) { bad(`hồ sơ: JSON không hợp lệ (${String(e.message ?? e).slice(0, 80)})`) }
  }

  /**
   * Chuẩn hoá hồ sơ: mỗi nhận định phải dẫn ÍT NHẤT một id THẬT trong tập nguồn —
   * nhận định không dẫn chứng bị loại (chống bịa, nhất là tuổi/nhân khẩu); id bịa bị lọc.
   */
  function shapeProfile (raw, sourceIds) {
    const obj = raw !== null && typeof raw === 'object' ? raw : {}
    const cleanItems = (v) => (Array.isArray(v) ? v : []).map((it) => {
      const text = typeof it === 'string' ? it.trim() : (it !== null && typeof it === 'object' && typeof it.nhan_dinh === 'string' ? it.nhan_dinh.trim() : '')
      const ids = [...new Set(((it !== null && typeof it === 'object' && Array.isArray(it.records)) ? it.records : []).filter((id) => typeof id === 'string' && sourceIds.has(id)))]
      if (text === '' || ids.length === 0) return null
      return { nhan_dinh: text.slice(0, 400), records: ids.slice(0, 6) }
    }).filter(Boolean).slice(0, 12)
    const out = { tong_quan: typeof obj.tong_quan === 'string' ? obj.tong_quan.trim().slice(0, 600) : '' }
    for (const k of PROFILE_SECTIONS) out[k] = cleanItems(obj[k])
    return out
  }

  /**
   * profile: mặc định ĐỌC cache (chạy được cả máy chỉ-đọc); refresh:true = sinh lại
   * (đường GHI: chặn readOnly, 1 LLM call model rẻ qua llmText/pickReasonRoute — dùng
   * chung tầng LLM với reason/distill, không nhân bản). Cache ghi ở storages, không đụng repo.
   */
  async function profile (args = {}) {
    if (args?.refresh !== true) {
      try {
        const raw = JSON.parse(fs.readFileSync(PROFILE_CACHE, 'utf8'))
        return { profile: raw.profile ?? null, generated_at: raw.generated_at ?? null, record_count: raw.record_count ?? 0, cached: true }
      } catch { return { profile: null, generated_at: null, record_count: 0, cached: false } }
    }
    if (isReadOnly()) bad('máy chỉ-đọc — không sinh lại hồ sơ ở đây (làm trên VPS)')
    const llm = ctx?.llm
    if (!llm || typeof llm.prepareCall !== 'function') bad('ctx.llm chưa sẵn sàng (inject thiếu llm?) — không tổng hợp được hồ sơ')
    const picked = pickProfileRecords()
    if (picked.length === 0) {
      // Chưa có ký ức nào về người dùng → hồ sơ rỗng, KHÔNG gọi LLM, KHÔNG ghi cache.
      const empty = { tong_quan: '', ...Object.fromEntries(PROFILE_SECTIONS.map((k) => [k, []])) }
      return { profile: empty, generated_at: nowIso(), record_count: 0, cached: false }
    }
    const route = await pickReasonRoutes(llm)
    const recordsBlock = picked.map((m) => `[${m.id}] (${m.type}, ${m.scope}, ${String(m.observed_at ?? '?').slice(0, 10)}, độ tin ${m.confidence ?? '?'}${m.pinned ? ', GHIM' : ''}) ${m.statement}`).join('\n')
    const text = await llmText(llm, route, {
      note: makeRouteLogger(OPS),
      system: PROFILE_SYSTEM,
      user: `Các record bộ nhớ (${picked.length}):\n${recordsBlock}\n\nTrả về JSON hồ sơ đúng khuôn, mỗi nhận định dẫn id record thật.`,
      maxTokens: PROFILE_MAX_TOKENS,
      timeoutMs: PROFILE_TIMEOUT_MS
    })
    const shaped = shapeProfile(parseProfileJson(text), new Set(picked.map((m) => m.id)))
    const payload = { profile: shaped, generated_at: nowIso(), record_count: picked.length }
    try {
      fs.mkdirSync(OPS, { recursive: true })
      fs.writeFileSync(PROFILE_CACHE, JSON.stringify(payload, null, 1))
    } catch { /* cache hỏng thì lần sau sinh lại — không chặn trả kết quả */ }
    return { ...payload, cached: false }
  }

  /** get: đọc full + giải chuỗi liên kết. */
  async function get (args) {
    const ids = Array.isArray(args?.ids) ? args.ids : bad('ids phải là mảng')
    if (ids.length === 0 || ids.length > 50) bad('1–50 id mỗi lượt')
    const out = []
    for (const id of ids) {
      if (typeof id !== 'string') bad('mỗi id phải là chuỗi')
      const rec = await readRecord(id)
      if (rec === undefined) { out.push({ id, missing: true }); continue }
      const links = {}
      for (const key of ['supersedes', 'superseded_by', 'disputes_with']) {
        const vals = Array.isArray(rec[key]) ? rec[key] : (rec[key] ? [rec[key]] : [])
        if (vals.length > 0) {
          links[key] = []
          for (const lid of vals.slice(0, 10)) {
            const other = await readRecord(lid)
            links[key].push(other ? briefRec(other) : { id: lid, missing: true })
          }
        }
      }
      out.push({ ...rec, links })
    }
    return { records: out }
  }

  /** emphasize: nhấn mạnh record có sẵn (hoặc capture mới kèm pinned). */
  async function emphasize (args, exec) {
    if (typeof args?.id === 'string') {
      return runExclusive(async () => {
        const rec = await readRecord(args.id)
        if (rec === undefined) bad(`không tìm thấy record ${args.id}`)
        rec.pinned = true
        rec.confidence = Math.max(typeof rec.confidence === 'number' ? rec.confidence : 0.5, 0.9)
        await writeRecordAndCommit(rec, `mem: ~${rec.id} emphasize (pinned)`)
        indexer.upsert(rec)
        await regenerateDigest(await listRecords())
        return { updated: briefRec(rec) }
      })
    }
    if (typeof args?.statement === 'string' && args.statement.trim() !== '') {
      const result = await capture({ statements: [{ ...args, pinned: true }] }, exec)
      return result
    }
    bad('cần id (record có sẵn) hoặc statement (ghi mới kèm nhấn mạnh)')
  }

  /** correct: sửa theo chỉ dẫn của người dùng + học loại sai (SPEC §7.5). */
  async function correct (args) {
    const id = typeof args?.id === 'string' ? args.id : bad('id bắt buộc')
    const reason = typeof args?.reason === 'string' && args.reason.trim() !== ''
      ? args.reason.trim().slice(0, 300) : bad('reason bắt buộc — ghi rõ sai gì để học (trích nhầm / tin quá / scope sai / trùng lặp)')
    return runExclusive(async () => {
      const rec = await readRecord(id)
      if (rec === undefined) bad(`không tìm thấy record ${id}`)
      const before = rec.statement
      if (typeof args?.statement === 'string') rec.statement = cleanStatement(args.statement)
      if (args?.confidence !== undefined) rec.confidence = checkConfidence(args.confidence)
      if (args?.scope !== undefined) rec.scope = checkScope(args.scope)
      // GĐ B (UI P1): sửa đủ type/tags/pinned — cùng một impl cho tool lẫn route UI.
      // pinned=false là đường BỎ GHIM sạch (route /unpin gọi vào đây), không đụng emphasize.
      if (args?.type !== undefined) rec.type = checkType(args.type)
      if (args?.tags !== undefined) rec.tags = checkTags(args.tags)
      if (args?.pinned !== undefined) rec.pinned = args.pinned === true
      rec.source = { ...rec.source, kind: 'user_edit', at: nowIso() }
      await writeRecordAndCommit(rec, `user: ~${id} correct (${reason.slice(0, 60)})`)
      indexer.upsert(rec)
      // mức A: người dùng sửa câu có thể thêm `[[mem_…]]` → sinh cạnh tương ứng
      const wire = await linkFromWikilinks(rec)
      await appendOpsFile(CORRECTIONS, `${nowIso()} ${id} ${reason}`)
      await git(['add', CORRECTIONS]).catch(() => {})
      await git(['-c', 'user.name=dsh-memory', '-c', 'user.email=memory@dsh.local', 'commit', '-m', `user: ~${id} corrections log`, '--no-gpg-sign']).catch(() => {})
      await regenerateDigest(await listRecords())
      return {
        updated: briefRec(rec),
        before,
        ...(wire.created.length > 0 ? { wikilinks: wire.created } : {}),
        ...(wire.missing.length > 0 ? { wikilinks_missing: wire.missing } : {})
      }
    })
  }

  /** propose_supersede: đề xuất thay thế — hàng chờ, bạn chốt (SPEC §4.3). */
  async function proposeSupersede (args, exec) {
    const oldId = typeof args?.old_id === 'string' ? args.old_id : bad('old_id bắt buộc')
    const statement = cleanStatement(args?.statement)
    const reason = typeof args?.reason === 'string' ? args.reason.trim().slice(0, 300) : bad('reason bắt buộc')
    return runExclusive(async () => {
      const old = await readRecord(oldId)
      if (old === undefined) bad(`không tìm thấy record ${oldId}`)
      const rec = {
        id: await nextId(),
        type: checkType(args?.type ?? old.type),
        scope: checkScope(args?.scope ?? old.scope),
        statement,
        confidence: checkConfidence(args?.confidence) ?? 0.5,
        observed_at: nowIso(),
        status: 'pending_review',
        supersedes: [oldId],
        tags: old.tags ?? [],
        source: { kind: 'user_statement', ref: sessionRef(exec), at: nowIso() },
        body: `Đề xuất thay thế cho ${oldId}. Lý do: ${reason}`
      }
      await writeRecordAndCommit(rec, `mem: sup ${oldId} ← ${rec.id} (đề xuất, chờ duyệt)`)
      indexer.upsert(rec)
      return {
        proposed: briefRec(rec),
        note: `record mới ở trạng thái pending_review; ${oldId} vẫn active cho tới khi bạn duyệt`
      }
    })
  }

  /** forget: xoá cứng — cổng #10, confirm 2 bước (SPEC §7.1). */
  const forgetNonces = new Map()
  async function forget (args) {
    const ids = Array.isArray(args?.ids) ? args.ids : bad('ids phải là mảng')
    if (ids.length === 0 || ids.length > 50) bad('1–50 id')
    if (typeof args?.confirm === 'string') {
      const entry = forgetNonces.get(args.confirm)
      if (entry === undefined || Date.now() > entry.exp || entry.ids.join(',') !== ids.join(',')) {
        bad('confirm không hợp lệ hoặc đã hết hạn (5 phút) — gọi lại bước 1 để lấy nonce mới')
      }
      forgetNonces.delete(args.confirm)
      return runExclusive(async () => {
        const deleted = []
        for (const id of ids) {
          const rec = await readRecord(id)
          if (rec === undefined) { deleted.push({ id, missing: true }); continue }
          await deleteRecordFile(id, `mem: forget ${id} (xoá cứng, cổng #10)`)
          await appendOpsFile(DELETED_LOG, `${nowIso()} ${id} ${rec.statement.slice(0, 120)}`)
          indexer.remove(id)
          deleted.push({ id, deleted: true })
        }
        await git(['add', DELETED_LOG]).catch(() => {})
        await git(['-c', 'user.name=dsh-memory', '-c', 'user.email=memory@dsh.local', 'commit', '-m', `mem: forget tombstone (${deleted.length})`, '--no-gpg-sign']).catch(() => {})
        await regenerateDigest(await listRecords())
        return { deleted, note: 'đã xoá khỏi file + index; git history vẫn giữ — git revert để khôi phục' }
      })
    }
    // bước 1: preview + nonce
    const preview = []
    for (const id of ids) {
      const rec = await readRecord(id)
      preview.push(rec ? { ...briefRec(rec), file: recordPath(id) } : { id, missing: true })
    }
    const nonce = randomUUID()
    forgetNonces.set(nonce, { ids: [...ids], exp: Date.now() + 5 * 60 * 1000 })
    if (forgetNonces.size > 20) {
      const now = Date.now()
      for (const [k, v] of forgetNonces) if (now > v.exp) forgetNonces.delete(k)
    }
    return {
      needs_confirm: true,
      nonce,
      preview,
      note: 'xoá cứng (cổng #10). Chỉ tiếp tục khi người dùng đã yêu cầu rõ ràng. Gọi lại với ids y hệt + confirm=nonce trong 5 phút.'
    }
  }

  /** audit: "sao nó lại nghĩ vậy?" (SPEC §13) — gồm cả cạnh liên tưởng hai chiều (§4.4b). */
  async function audit (args) {
    const id = typeof args?.id === 'string' ? args.id : bad('id bắt buộc')
    const rec = await readRecord(id)
    if (rec === undefined) bad(`không tìm thấy record ${id}`)
    const log = await git(['log', '--follow', '--format=%h %ad %s', '--date=iso-strict', '--', `records/${id}.md`]).catch(() => '')
    const usage = []
    try {
      const text = fs.readFileSync(USAGE_LOG, 'utf8')
      for (const line of text.split('\n')) if (line.includes(` ${id} `)) usage.push(line)
    } catch { /* chưa có log */ }
    // mọi cạnh chạm tới record (hai chiều) — kể cả kết luận do liên tưởng cũng truy được nguồn
    const links = indexer.linksOf(id).slice(0, 30)
    return { record: rec, links, git_log: log.split('\n').filter(Boolean).slice(0, 30), usage: usage.slice(-20) }
  }

  /**
   * link (GĐ2.5, SPEC §4.4b): tạo/xoá cạnh liên tưởng giữa 2 record.
   * Cạnh là metadata YẾU hơn record (P1): không pending, không decay — ghi thẳng
   * vào frontmatter của record MỚI HƠN (quan sát sau), một cạnh một commit.
   */
  async function link (args) {
    const a = typeof args?.a === 'string' ? args.a : bad('a (id record 1) bắt buộc')
    const b = typeof args?.b === 'string' ? args.b : bad('b (id record 2) bắt buộc')
    if (a === b) bad('không được tự nối chính mình')
    const KINDS = ['related', 'supports', 'contradicts', 'insight_from']
    return runExclusive(async () => {
      await ensureRepo()
      const ra = await readRecord(a)
      const rb = await readRecord(b)
      if (ra === undefined) bad(`không tìm thấy record ${a}`)
      if (rb === undefined) bad(`không tìm thấy record ${b}`)

      // cạnh lưu ở record MỚI hơn (observed_at; bằng điểm nhau thì so id)
      const ta = Date.parse(ra.observed_at ?? '') ?? 0
      const tb = Date.parse(rb.observed_at ?? '') ?? 0
      const host = (tb > ta || (tb === ta && String(b) > String(a))) ? rb : ra
      const other = host === ra ? rb : ra

      if (args?.remove === true) {
        const before = Array.isArray(host.links) ? host.links : []
        const kept = before.filter((l) => !(l?.to === other.id))
        if (kept.length === before.length) {
          // cạnh có thể nằm ở đầu bên kia (do tay hoặc dữ liệu cũ) — thử cả hai
          const beforeB = Array.isArray(other.links) ? other.links : []
          const keptB = beforeB.filter((l) => !(l?.to === host.id))
          if (keptB.length === beforeB.length) bad('không có cạnh nào giữa hai record này')
          other.links = keptB
          if (other.links.length === 0) delete other.links
          await writeRecordAndCommit(other, `mem: unlink ${a} --${beforeB.find((l) => l?.to === host.id)?.kind ?? 'edge'}--> ${b}`)
          indexer.upsert(other)
          await regenerateDigest(await listRecords())
          return { removed: true, a, b }
        }
        host.links = kept
        if (host.links.length === 0) delete host.links
        await writeRecordAndCommit(host, `mem: unlink ${a} --${(before.find((l) => l?.to === other.id) ?? {}).kind ?? 'edge'}--> ${b}`)
        indexer.upsert(host)
        await regenerateDigest(await listRecords())
        return { removed: true, a, b }
      }

      const kind = KINDS.includes(args?.kind) ? args.kind : bad(`kind phải thuộc ${KINDS.join(' | ')}`)
      const note = typeof args?.note === 'string' ? args.note.slice(0, 200) : undefined
      // 21/11 (học graphify): cạnh có NGUỒN GỐC + ĐỘ CHẮC — extracted = quan hệ nói thẳng
      // trong nguồn/lời anh (mặc định 1.0); inferred = em suy ra (mặc định 0.6, thang rời
      // 0.95/0.85/0.75/0.65/0.55 khi có căn cứ rõ). Cạnh cũ không có 2 trường này → null.
      const SOURCE_KINDS = ['extracted', 'inferred']
      let sourceKind = args?.source_kind
      if (sourceKind !== undefined && !SOURCE_KINDS.includes(sourceKind)) bad(`source_kind phải thuộc ${SOURCE_KINDS.join(' | ')}`)
      sourceKind = sourceKind ?? 'inferred'
      let edgeConfidence = args?.confidence
      if (edgeConfidence !== undefined) {
        if (typeof edgeConfidence !== 'number' || !Number.isFinite(edgeConfidence) || edgeConfidence < 0 || edgeConfidence > 1) bad('confidence phải là số trong 0–1')
      } else {
        edgeConfidence = sourceKind === 'extracted' ? 1.0 : 0.6
      }
      const links = Array.isArray(host.links) ? host.links : []
      // chống trùng: cạnh cùng cặp đã tồn tại ở BẤT KỲ record nào (hai chiều)
      for (const r of [host, other]) {
        for (const l of (Array.isArray(r.links) ? r.links : [])) {
          if ((l?.to === other.id && r === host) || (l?.to === host.id && r === other)) {
            bad(`đã có cạnh ${r.id} --${l.kind}--> ${l.to}; muốn đổi thì remove rồi tạo lại`)
          }
        }
      }
      links.push({ to: other.id, kind, confidence: edgeConfidence, source_kind: sourceKind, ...(note ? { note } : {}) })
      host.links = links
      await writeRecordAndCommit(host, `mem: link ${a} --${kind}--> ${b} (${sourceKind} ${edgeConfidence})`)
      indexer.upsert(host)
      await regenerateDigest(await listRecords())
      return { created: { a, b, kind, held_by: host.id, confidence: edgeConfidence, source_kind: sourceKind, note: note ?? null } }
    })
  }

  /** rebuild: dựng lại index từ records/ (P3). */
  async function rebuild () {
    return runExclusive(async () => {
      const records = await listRecords()
      const result = await indexer.rebuild(records)
      // Máy chỉ-đọc: KHÔNG ghi lại MEMORY.md (repo là mirror kéo về, git bị chặn) —
      // rebuild ở đó chỉ dựng index dẫn xuất của máy, đúng ngoại lệ đã khai ở reg()/WRITE_TOOLS.
      if (!isReadOnly()) await regenerateDigest(records)
      return { ...result, db: indexer.dbPath }
    })
  }

  /**
   * approve: duyệt một đề xuất (hành động CHỈ người dùng — UI route, không phải
   * tool cho model; SPEC §4.3 "model đề xuất, người dùng chốt"). Hai loại:
   * (a) đề xuất supersede — record mới active, record cũ superseded;
   * (b) đề xuất phỏng vấn/khởi tạo đơn lẻ — chỉ chuyển pending_review → active.
   */
  async function approve (args) {
    const id = typeof args?.id === 'string' ? args.id : bad('id bắt buộc')
    return runExclusive(async () => {
      const rec = await readRecord(id)
      if (rec === undefined) bad(`không tìm thấy record ${id}`)
      if (rec.status !== 'pending_review') bad(`record ${id} không ở trạng thái pending_review`)
      const oldIds = Array.isArray(rec.supersedes) ? rec.supersedes : []
      if (oldIds.length === 0) {
        // (b) đề xuất đơn lẻ (phỏng vấn bootstrap)
        rec.status = 'active'
        await writeRecordAndCommit(rec, `mem: ~${rec.id} approve (bootstrap)`)
        indexer.upsert(rec)
        await regenerateDigest(await listRecords())
        return { approved: briefRec(rec) }
      }
      // (a) đề xuất supersede
      if (oldIds.length !== 1) bad('record đề xuất phải supersedes đúng 1 record cũ')
      const old = await readRecord(oldIds[0])
      if (old === undefined) bad(`record cũ ${oldIds[0]} không còn tồn tại`)
      old.status = 'superseded'
      old.superseded_by = [rec.id]
      rec.status = 'active'
      await writeRecordAndCommit(old, `mem: ~${old.id} superseded by ${rec.id}`)
      await writeRecordAndCommit(rec, `mem: sup ${old.id} ← ${rec.id} (duyệt)`)
      indexer.upsert(old)
      indexer.upsert(rec)
      await regenerateDigest(await listRecords())
      return { approved: briefRec(rec), superseded: briefRec(old) }
    })
  }

  /**
   * GĐ C — bộ auto-capture (UPGRADE-DESIGN §1). Listener gắn ở index.js qua
   * impl.attachAutocap(ctx); distill gọi trong consolidate đêm. capture ở đây là
   * đường ghi DUY NHẤT của distill (proposed:false → ACTIVE, anh không duyệt fact).
   */
  const autocap = createAutocap({
    getLlm: () => ctx?.llm,
    capture,
    indexer,
    embedClient,
    enabled: opts?.autocap?.enabled !== false,
    mode: opts?.autocap?.distill === 'off' ? 'off' : 'nightly',
    logger: (msg) => console.error(`[dsh-memory] autocap: ${msg}`)
  })

  /**
   * GĐ C (anh chốt 11/11 — BỎ bắt buộc user duyệt memory fact): TỰ XỬ hàng
   * pending_review hiện có (phỏng vấn / outbox / phân tích sâu Chủ nhật), không chờ anh.
   *
   * Chính sách dọn 20/10 giữ nguyên làm hàng rào:
   *  - record hợp lý (quality đạt, không trùng) → promote pending_review → active;
   *  - đề xuất supersede (supersedes đúng 1) → tự duyệt như approve(): bản cũ
   *    superseded (file còn nguyên trong git), bản mới active;
   *  - trùng record đã có (statement gập dấu hoặc cosine ≥ SWEEP_THRESHOLD) → gộp:
   *    pending thành superseded trỏ về bản giữ, KHÔNG xoá file;
   *  - rác kỹ thuật quality kém → sweepStale đem nháp .trash 30 ngày (cơ chế sweep sẵn);
   *  - ký ức người (isHumanMemory) hoặc ghim mà quality kém → GIỮ, không tự xoá hẳn.
   * Mọi hành động ghi dọn-dẹp.log qua appendSweepLog. Chạy TRONG runExclusive của
   * consolidate (ghi trực tiếp writeRecordAndCommit, không gọi capture → không deadlock).
   */
  async function autoResolvePending () {
    const all = await listRecords()
    const pending = all.filter((r) => !r.broken && r.status === 'pending_review')
    const result = { promoted: [], merged: [], drafted: [], kept: [] }
    if (pending.length === 0) return result
    const byId = new Map(all.filter((r) => !r.broken).map((r) => [r.id, r]))
    const normStmt = (s) => fold(String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase())
    const byNorm = new Map()
    for (const r of all) {
      if (r.broken || r.status === 'pending_review') continue
      byNorm.set(normStmt(r.statement), r)
    }
    const logRows = []
    for (const rec of pending) {
      // 1. cổng chất lượng (checkQuality sẵn có của đường capture)
      let qualityOk = true
      try { checkQuality(cleanStatement(rec.statement)) } catch { qualityOk = false }
      if (!qualityOk) {
        if (rec.pinned || isHumanMemory(rec)) {
          result.kept.push({ id: rec.id, why: 'chất lượng kém nhưng là ký ức người/ghim — giữ, không tự xoá' })
          logRows.push(`${nowIso()}   pending giu ${rec.id} (ký ức người quality kém — chờ sửa, không xoá)`)
          continue
        }
        const moved = await sweepStale([rec.id], 'pending chất lượng kém (rác kỹ thuật)')
        for (const m of moved) {
          result.drafted.push(m)
          indexer.remove(m.id)
          logRows.push(`${nowIso()}   pending nhap ${m.id} (rác kỹ thuật quality kém)`)
        }
        if (moved.length === 0) result.kept.push({ id: rec.id, why: 'sweep từ chối dọn — giữ' })
        continue
      }
      // 2. đề xuất supersede → tự duyệt (đúng ngữ nghĩa approve, không bắt anh bấm)
      const oldIds = Array.isArray(rec.supersedes) ? rec.supersedes : []
      if (oldIds.length === 1) {
        const old = await readRecord(oldIds[0])
        if (old !== undefined && old.status !== 'superseded') {
          old.status = 'superseded'
          old.superseded_by = rec.id
          await writeRecordAndCommit(old, `mem: ~${old.id} superseded by ${rec.id} (tự duyệt)`)
          indexer.upsert(old)
        }
        rec.status = 'active'
        await writeRecordAndCommit(rec, `mem: sup ${oldIds[0]} ← ${rec.id} (tự duyệt, consolidation)`)
        indexer.upsert(rec)
        byNorm.set(normStmt(rec.statement), rec)
        result.promoted.push({ id: rec.id, superseded: oldIds[0] })
        logRows.push(`${nowIso()}   pending duyet ${rec.id} (supersede ${oldIds[0]})`)
        continue
      }
      if (oldIds.length > 1) {
        result.kept.push({ id: rec.id, why: 'supersedes >1 bất thường — giữ' })
        continue
      }
      // 3. trùng record đã có → gộp (pending thành superseded, bản giữ nguyên)
      let dup = byNorm.get(normStmt(rec.statement))
      if (dup === undefined && typeof indexer.vectorOf === 'function') {
        const vec = indexer.vectorOf(rec.id)
        if (vec !== null && typeof indexer.similarTo === 'function') {
          const sim = indexer.similarTo(vec, SWEEP_THRESHOLD)
          if (sim.length > 0) dup = byId.get(sim[0].id)
        }
      }
      if (dup !== undefined && dup.id !== rec.id) {
        rec.status = 'superseded'
        rec.superseded_by = dup.id
        await writeRecordAndCommit(rec, `mem: sweep gop pending ${rec.id} -> ${dup.id} (tự xử pending)`)
        indexer.upsert(rec)
        result.merged.push({ merged: rec.id, kept: dup.id })
        logRows.push(`${nowIso()}   pending gop ${rec.id} -> ${dup.id}`)
        continue
      }
      // 4. hợp lý → promote active
      rec.status = 'active'
      await writeRecordAndCommit(rec, `mem: ~${rec.id} tự duyệt pending (consolidation)`)
      indexer.upsert(rec)
      byNorm.set(normStmt(rec.statement), rec)
      result.promoted.push({ id: rec.id })
      logRows.push(`${nowIso()}   pending duyet ${rec.id} ${rec.statement.slice(0, 80)}`)
    }
    if (logRows.length > 0) {
      await appendSweepLog([
        `${nowIso()} pending_review tự xử: duyet=${result.promoted.length} gop=${result.merged.length} nhap=${result.drafted.length} giu=${result.kept.length}`,
        ...logRows
      ])
    }
    return result
  }

  /**
   * CHÍNH SÁCH FACT LỖI THỜI (anh duyệt 12/11, UPGRADE-DESIGN §7.3): tự xử record
   * active đã hết hạn hoặc có bản thay thế RÕ — SUPERSEDE, KHÔNG BAO GIỜ xoá cứng.
   * Thuần deterministic, KHÔNG LLM, chạy trong mutex của consolidate NGAY SAU
   * autoResolvePending. Nguyên tắc VÀNG: thà giữ nhầm còn hơn supersede nhầm ký ức
   * đúng của anh — mọi nhánh không chắc chắn đều GIỮ.
   *
   *  1. HẾT HẠN RÕ: expires_at (chuỗi ISO) hợp lệ < now → status 'expired' (store
   *     chấp nhận 'expired' trong STATUSES). Giữ file/git. Đây là hạn chót NGƯỜI
   *     DÙNG đặt cho commitment/fact có hạn — hết hạn tự nhiên. Record GHIM được
   *     miễn (ghim = bảo vệ khỏi MỌI dọn tự động; muốn hết hạn thì bỏ ghim).
   *  2. CÓ BẢN THAY THẾ RÕ: cặp cùng chủ đề — statement fold TRÙNG KHÍT hoặc cosine
   *     ≥ SWEEP_THRESHOLD (indexer.vectorOf/similarTo). Bản cũ hơn (observed_at sớm
   *     hơn HẲN) bị bản mới hơn (confidence ≥ bản cũ) thay thế → 'superseded' +
   *     superseded_by trỏ bản mới; writeRecordAndCommit giữ cả hai trong git.
   *     - Ký ức người (isHumanMemory bản cũ): CHỈ khi fold trùng khít hoặc cosine
   *       ≥ 0.9, mới hơn rõ, không ghim. KHÔNG bao giờ supersede chỉ vì cũ/decay thấp.
   *     - Bản cũ GHIM → không bao giờ tự supersede.
   *     - Cặp có cạnh contradicts → GIỮ: mâu thuẫn cần phán đoán đúng/sai, không
   *       phải thay thế — vẫn là cảnh báo trong dream report.
   *     - Fact đơn lẻ không bản thay thế → GIỮ (decay đã hạ confidence).
   *     - Mỗi record chỉ supersede 1 lần; chọn bản thay thế MỚI nhất rồi confidence
   *       cao nhất. Xét bản cũ trước + bản thay thế phải còn active nên không sinh
   *       chuỗi superseded_by lòng vòng (A→B→C); A và B cùng trỏ thẳng về C.
   *  3. Mọi hành động ghi dọn-dẹp.log qua appendSweepLog + commit 'mem: sweep …'.
   *
   * Lưu ý tích hợp: sweepDuplicates (bước 2b) đã gộp cặp trùng KỸ THUẬT không ghim/
   * không cạnh trước đó — hàm này thấy chúng superseded sẵn thì bỏ qua, không làm
   * trùng. Phần việc riêng của hàm: hết hạn, ký ức người (sweepDuplicates từ chối),
   * và cặp có bản mới ghim (sweepDuplicates bỏ qua vì 'có bản ghim').
   *
   * readOnly: tầng tool (WRITE_TOOLS) + writeRecordAndCommit/git đã chặn — không cần thêm.
   * Trả {expired, superseded, kept} cho report consolidation.
   */
  async function autoSupersedeStale () {
    const result = { expired: [], superseded: [], kept: [] }
    const all = (await listRecords()).filter((r) => !r.broken)
    const now = Date.now()
    const logRows = []
    const normStmt = (s) => fold(String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase())

    // ── 1. HẾT HẠN RÕ: expires_at hợp lệ đã qua ──
    for (const rec of all) {
      if (rec.status !== 'active') continue
      if (rec.pinned) continue // GHIM được bảo vệ khỏi MỌI dọn tự động — không tự hết hạn (muốn hết hạn thì bỏ ghim)
      // Chỉ nhận CHUỖI ISO — expires_at gõ tay thành số/rác thì GIỮ, không đoán.
      if (typeof rec.expires_at !== 'string') continue
      const exp = Date.parse(rec.expires_at)
      if (!Number.isFinite(exp) || exp >= now) continue
      rec.status = 'expired'
      await writeRecordAndCommit(rec, `mem: sweep expired ${rec.id} (hết hạn ${rec.expires_at})`)
      indexer.upsert(rec)
      result.expired.push({ id: rec.id, expires_at: rec.expires_at, statement: rec.statement.slice(0, 120) })
      logRows.push(`${nowIso()}   stale expired ${rec.id} (expires_at ${rec.expires_at} đã qua) ${rec.statement.slice(0, 80)}`)
    }

    // ── 2. CÓ BẢN THAY THẾ RÕ ──
    const HUMAN_COSINE = 0.9 // hàng rào ký ức người — chặt hơn SWEEP_THRESHOLD (0.87)
    const active = all.filter((r) => r.status === 'active')
    const byId = new Map(active.map((r) => [r.id, r]))
    const timeOf = (r) => Date.parse(r.observed_at ?? '') || 0
    const confOf = (r) => (typeof r.confidence === 'number' ? r.confidence : 0.5)
    // cạnh contradicts giữa hai record, xét HAI CHIỀU (cạnh lưu ở record mới hơn)
    const contradicts = (a, b) =>
      (Array.isArray(a.links) ? a.links : []).some((l) => l?.kind === 'contradicts' && l.to === b.id) ||
      (Array.isArray(b.links) ? b.links : []).some((l) => l?.kind === 'contradicts' && l.to === a.id)
    // bản cũ xét trước (observed_at tăng dần, rồi id) — tất định, không chuỗi lòng vòng
    const olds = [...active].sort((a, b) => (timeOf(a) - timeOf(b)) || String(a.id).localeCompare(String(b.id)))
    for (const old of olds) {
      if (old.status !== 'active') continue // đã supersede/expired trong lượt này
      const tOld = timeOf(old)
      // ứng viên: record active MỚI HƠN RÕ (observed_at muộn hơn hẳn; bằng nhau → giữ cả hai)
      const newer = active.filter((r) => r.id !== old.id && r.status === 'active' && timeOf(r) > tOld)
      if (newer.length === 0) continue // fact đơn lẻ / bản mới nhất — GIỮ, không nhiễu log
      const human = isHumanMemory(old)
      const foldOld = normStmt(old.statement)
      const cand = new Map() // id → {rec, similarity, via}
      for (const r of newer) {
        if (normStmt(r.statement) === foldOld) cand.set(r.id, { rec: r, similarity: 1, via: 'fold' })
      }
      // cosine: gom ở ngưỡng CHUNG 0.87; hàng rào 0.9 của ký ức người lọc từng ứng viên bên dưới
      const vec = typeof indexer.vectorOf === 'function' ? indexer.vectorOf(old.id) : null
      if (vec !== null && typeof indexer.similarTo === 'function') {
        for (const s of indexer.similarTo(vec, SWEEP_THRESHOLD)) {
          const r = byId.get(s.id)
          if (r === undefined || r.id === old.id || r.status !== 'active' || timeOf(r) <= tOld) continue
          if (!cand.has(r.id)) cand.set(r.id, { rec: r, similarity: s.similarity, via: 'cosine' })
        }
      }
      if (cand.size === 0) continue // không có bản thay thế rõ — GIỮ (decay lo phần cũ)
      if (old.pinned) {
        result.kept.push({ id: old.id, why: 'bản cũ GHIM — không bao giờ tự supersede' })
        logRows.push(`${nowIso()}   stale giu ${old.id} (ghim — có bản thay thế nhưng không đụng)`)
        continue
      }
      // chọn bản thay thế MỚI nhất → confidence cao nhất → id (tất định)
      const candidates = [...cand.values()].sort((x, y) =>
        (timeOf(y.rec) - timeOf(x.rec)) || (confOf(y.rec) - confOf(x.rec)) || String(y.rec.id).localeCompare(String(x.rec.id)))
      let best = null
      let whyKept = null
      for (const c of candidates) {
        const r = c.rec
        if (contradicts(old, r)) { whyKept = whyKept ?? 'có cạnh contradicts — cần phán đoán đúng/sai, không tự supersede'; continue }
        if (confOf(r) < confOf(old)) { whyKept = whyKept ?? 'bản mới confidence thấp hơn bản cũ — chưa đủ rõ'; continue }
        if (human && c.via !== 'fold' && c.similarity < HUMAN_COSINE) { whyKept = whyKept ?? 'ký ức người: fold khác và cosine < 0.9 — giữ'; continue }
        best = c
        break
      }
      if (best === null) {
        result.kept.push({ id: old.id, why: whyKept ?? 'không có bản thay thế đủ rõ — giữ' })
        logRows.push(`${nowIso()}   stale giu ${old.id} (${whyKept ?? 'không rõ bản thay thế'})`)
        continue
      }
      old.status = 'superseded'
      // `superseded_by` là trường VÔ HƯỚNG (store serialize scalar) — gán mảng là hỏng file.
      old.superseded_by = best.rec.id
      await writeRecordAndCommit(old, `mem: sweep stale ${old.id} -> ${best.rec.id} (${best.via} ${best.similarity}, bản mới hơn)`)
      indexer.upsert(old)
      result.superseded.push({ id: old.id, superseded_by: best.rec.id, via: best.via, similarity: best.similarity, statement: old.statement.slice(0, 120) })
      logRows.push(`${nowIso()}   stale supersede ${old.id} -> ${best.rec.id} (${best.via} ${best.similarity}) ${old.statement.slice(0, 80)}`)
    }

    if (logRows.length > 0) {
      await appendSweepLog([
        `${nowIso()} fact lỗi thời tự xử: expired=${result.expired.length} superseded=${result.superseded.length} giu=${result.kept.length}`,
        ...logRows
      ])
    }
    return result
  }

  /**
   * consolidate (GĐ2, SPEC §4.2 + §8 + GĐ C 11/11): decay confidence theo loại
   * (pinned miễn), sinh views GENERATED, sweep rác kỹ thuật, TỰ XỬ pending_review
   * (anh chốt 11/11 — bỏ duyệt tay) và distill auto-capture thành record ACTIVE.
   * + CHÍNH SÁCH FACT LỖI THỜI (anh duyệt 12/11, §7.3): autoSupersedeStale hết hạn
   * theo expires_at + supersede bản cũ có bản thay thế rõ — không xoá cứng.
   * Phần gộp ký ức con người còn lại: model đọc report rồi tự viết bản gộp tử tế
   * qua memory_propose_supersede — đêm sau consolidation tự duyệt, không bắt anh bấm.
   */
  async function consolidate (args) {
    const mode = args?.mode === 'weekly' ? 'weekly' : 'nightly'
    // Outbox §7.3: nhập hàng capture từ thiết bị client TRƯỚC khi nắm mutex
    // (capture tự khoá runExclusive — gọi trong đây sẽ deadlock).
    let outbox = null
    try {
      outbox = await ingestOutboxQueue({ capture })
    } catch (e) {
      outbox = { ok: false, error: String(e.message ?? e) }
    }
    // GĐ C: distill auto-capture cũng TRƯỚC mutex (capture tự khoá — cùng bài học
    // outbox). Lỗi distill không chặn consolidation; candidates giữ lại đêm sau.
    let autocapReport = null
    try {
      autocapReport = await autocap.distillAutocap()
    } catch (e) {
      autocapReport = { ok: false, error: String(e.message ?? e) }
    }
    return runExclusive(async () => {
      await ensureRepo()
      // 1. decay theo LOẠI (4/11): −0.05/tháng không truy cập × hệ số loại, grace 1 tháng,
      // sàn 0.25, pinned miễn. Decay phẳng cũ bào cả preference/relationship đã chốt
      // (0.9 → 0.65 sau 6 tháng) y như một sự kiện vụn — sai với ký ức về con người.
      const DECAY_FACTOR = {
        preference: 0, relationship: 0, // ký ức về anh/người khác: KHÔNG tự hạ
        insight: 0.5,
        fact: 1, procedure: 1,
        event: 2, history: 2
      }
      const lastTouch = {}
      try {
        const text = fs.readFileSync(USAGE_LOG, 'utf8')
        for (const l of text.split('\n')) {
          const m = /^(\S+)\s+(\S+)\s/.exec(l)
          if (m) lastTouch[m[2]] = Math.max(lastTouch[m[2]] ?? 0, Date.parse(m[1]) || 0)
        }
      } catch { /* chưa có log — mọi record tính từ observed_at */ }
      const MONTH = 30 * 24 * 3600 * 1000
      const now = Date.now()
      const decayed = []
      for (const r of await listRecords()) {
        if (r.broken || r.status !== 'active' || r.pinned) continue
        const last = Math.max(lastTouch[r.id] ?? 0, Date.parse(r.observed_at ?? '') || 0)
        const idleMonths = Math.floor((now - last) / MONTH)
        if (idleMonths <= 1) continue
        const factor = DECAY_FACTOR[r.type] ?? 1
        if (factor === 0) continue
        const target = Math.max(0.25, Math.round((r.confidence - 0.05 * factor * (idleMonths - 1)) * 100) / 100)
        if (target < r.confidence) {
          r.confidence = target
          await writeRecordAndCommit(r, `mem: ~${r.id} decay → ${r.confidence} (${idleMonths} tháng không truy cập, hệ số ${r.type}×${factor})`)
          indexer.upsert(r)
          decayed.push({ id: r.id, confidence: r.confidence, idle_months: idleMonths, type: r.type })
        }
      }
      // 2. views GENERATED (đọc lại records sau decay để lấy confidence mới)
      const views = await writeViewsAndCommit(await listRecords())
      // 2b. DỌN BỘ NHỚ (chính sách 20/10): gộp cặp trùng rác kỹ thuật + xoá nháp quá hạn.
      //     Ký ức con người không bao giờ bị đụng ở đây (sweep.js tự kiểm lại lần nữa).
      const pairsForSweep = indexer.overlapPairs(SWEEP_THRESHOLD, { limit: Infinity, excludeLinked: true })
      const swept = await sweepDuplicates(pairsForSweep)
      const purged = await purgeTrash()
      if (swept.merged.length > 0 || purged.length > 0) {
        await appendSweepLog([
          `${nowIso()} ${mode} gop=${swept.merged.length} nhap=${purged.length} bo_qua=${swept.skipped.length}`,
          ...swept.merged.map((m) => `${nowIso()}   gop ${m.merged} -> ${m.kept} (${m.similarity}) ${m.statement.slice(0, 80)}`),
          ...purged.map((p) => `${nowIso()}   xoa ${p.id} ${p.statement}`)
        ])
        for (const m of swept.merged) {
          const kept = await readRecord(m.kept)
          const merged = await readRecord(m.merged)
          if (kept !== undefined) indexer.upsert({ ...kept, status: 'active' })
          if (merged !== undefined) indexer.upsert(merged)
        }
        await regenerateDigest(await listRecords())
      }
      // 2c. GĐ C (anh chốt 11/11): TỰ XỬ pending_review — promote record hợp lý,
      //     gộp trùng, dọn rác kỹ thuật theo sweep. Ký ức người KHÔNG tự xoá hẳn.
      //     Hàng pending về ~0 không cần chủ máy duyệt; kept là lý do thật (nếu có).
      const pendingResolved = await autoResolvePending()
      // 2d. CHÍNH SÁCH FACT LỖI THỜI (anh duyệt 12/11, UPGRADE-DESIGN §7.3): hết hạn
      //     theo expires_at + supersede bản cũ có bản thay thế RÕ. KHÔNG xoá cứng,
      //     KHÔNG LLM; ký ức người/bản ghim có hàng rào riêng (xem autoSupersedeStale).
      const stale = await autoSupersedeStale()
      if (pendingResolved.promoted.length + pendingResolved.merged.length + pendingResolved.drafted.length + stale.expired.length + stale.superseded.length > 0) {
        // trạng thái đổi → views + digest phải dựng lại theo tập active mới
        await writeViewsAndCommit(await listRecords())
        await regenerateDigest(await listRecords())
      }
      // 3. report cho model: cặp nghi vấn chồng chéo + cặp "ngủ" (§7.4 bước 4b) + sức khoẻ
      const pairs = indexer.overlapPairs()
      // Cặp "ngủ" (mức A): chọn theo ĐIỂM TỰA CHUNG (tam giác / thẻ hiếm), không theo
      // cosine thấp nữa. Truyền records để có tags+body, và tập cặp đã thử để đêm sau
      // không đề xuất lại y nguyên cặp mà đêm trước đã bỏ (trước đây lặp 35 cặp → 1 cạnh).
      let dream = []
      if (mode !== 'weekly') {
        const tried = readDreamTried()
        dream = indexer.pickDreamPairs(5, { records: await listRecords(), exclude: new Set(Object.keys(tried)) })
        if (dream.length > 0) writeDreamTried(tried, dream)
      }
      // cặp trùng còn lại sau khi gộp TỰ ĐỘNG: chỉ còn loại ký ức con người — model đọc
      // và tự viết bản gộp tử tế, KHÔNG bắt chủ máy duyệt từng cái.
      const sweep_report = {
        summary: summarizeSweep({ merged: swept.merged, drafted: [], purged, skipped: swept.skipped, expired: stale.expired, superseded: stale.superseded }),
        merged: swept.merged,
        purged,
        kept_for_human: swept.skipped,
        // 12/11 §7.3: fact lỗi thời đã TỰ XỬ — expired (hết hạn theo expires_at),
        // superseded (bản cũ có bản thay thế rõ), kept (giữ có lý do: ghim / ký ức
        // người chưa đủ rõ / contradicts / confidence thấp). File còn nguyên trong git.
        stale: { expired: stale.expired, superseded: stale.superseded, kept: stale.kept }
      }
      // nhịp tim laptop (§10.3): quá 7 ngày không pull → báo thẳng, đừng để chủ máy tưởng có bản sao
      let laptopPull = null
      try {
        const text = fs.readFileSync(path.join(OPS, 'laptop-pull.log'), 'utf8').trim()
        const last = text.split('\n').filter(Boolean).pop() ?? ''
        const t = Date.parse((last.split(/\s+/)[0] ?? '').replace(/([+-]\d{2}):?(\d{2})$/, '$1:$2')) || 0
        laptopPull = { last_line: last, days_idle: t ? Math.floor((Date.now() - t) / 86400000) : null }
      } catch { /* chưa có log — laptop chưa từng pull */ }
      // 2d. Hồ sơ người dùng (12/11, "cập nhật định kỳ"): tự làm mới trong đêm khi
      //     máy GHI + có LLM + (cache chưa có / cũ ≥ 20h / đêm nay record đổi). Dùng
      //     chung profile({refresh:true}) — 1 LLM call model rẻ, không nhân bản logic.
      let profileRefresh = null
      if (!isReadOnly() && ctx?.llm && typeof ctx.llm.prepareCall === 'function') {
        let cacheAge = Infinity
        try { cacheAge = Date.now() - Date.parse(JSON.parse(fs.readFileSync(PROFILE_CACHE, 'utf8')).generated_at ?? '') } catch { /* chưa có cache */ }
        const changed = decayed.length + swept.merged.length + purged.length + stale.expired.length + stale.superseded.length + pendingResolved.promoted.length + pendingResolved.merged.length + pendingResolved.drafted.length + (autocapReport.created?.length ?? 0) > 0
        if (!Number.isFinite(cacheAge) || cacheAge >= 20 * 3600000 || changed) {
          try {
            const pr = await profile({ refresh: true })
            profileRefresh = { refreshed: true, record_count: pr.record_count, generated_at: pr.generated_at }
          } catch (e) { profileRefresh = { refreshed: false, error: String(e?.message ?? e) } }
        } else {
          profileRefresh = { refreshed: false, reason: 'cache còn mới + record không đổi — bỏ qua cho rẻ' }
        }
      }
      const result = {
        mode,
        when: nowIso(),
        decayed,
        views: views.changed,
        overlap_suspects: pairs,
        sweep_report,
        // GĐ C: kết quả chưng cất auto-capture + tự xử pending_review (anh không duyệt tay).
        autocap: autocapReport,
        pending_review: pendingResolved,
        dream_pairs: dream,
        laptop_pull: laptopPull,
        outbox: outbox,
        profile_refresh: profileRefresh,
        note: [
          'sweep_report: phần DỌN ĐÃ TỰ LÀM (gộp cặp trùng rác kỹ thuật + xoá nháp quá hạn). Ký ức con người nằm trong kept_for_human — đọc rồi tự viết bản gộp TỬ TẾ qua memory_propose_supersede (nghĩa là gộp lại thành một câu đúng ý, KHÔNG để chủ máy phải tự đọc/duyệt). Chủ máy chỉ cần đọc sweep_report.summary — một câu, không cần duyệt từng record.',
          'sweep_report.stale (anh duyệt 12/11, §7.3): expired = hết hạn tự nhiên theo expires_at; superseded = bản cũ có bản thay thế RÕ (fold trùng khít hoặc cosine ≥ 0.87, mới hơn hẳn, confidence ≥ — ký ức người cần fold trùng hoặc cosine ≥ 0.9 và không ghim; bản cũ ghim không bao giờ đụng; cặp contradicts giữ nguyên chờ phán đoán); kept = giữ có lý do. KHÔNG xoá cứng — file còn nguyên trong git, khôi phục bằng đổi status. Chỉ báo anh một câu khi expired/superseded > 0.',
          'pending_review (GĐ C, anh chốt 11/11): hàng chờ ĐÃ TỰ XỬ — promoted (duyệt nội bộ), merged (gộp trùng), drafted (rác kỹ thuật vào nháp 30 ngày); kept là ký ức người quality kém còn giữ (lý do thật, không phải chờ duyệt). KHÔNG báo anh duyệt từng record.',
          'autocap (GĐ C): chưng cất ký ức bền từ hội thoại — created là record ACTIVE mới (source auto-capture, không proposed), duplicates bị chặn trước khi ghi, ok=false thì candidates giữ lại đêm sau thử lại. Chỉ báo anh một câu khi created > 0.',
          'overlap_suspects: cặp còn trùng sau khi gộp tự động — nếu KHÔNG phải ký ức con người thì còn sót; kiểm vì sao sweep bỏ qua.',
          'dream_pairs (vòng "ngủ" §7.4b) — MỖI CẶP CÓ LÝ DO, đọc `reason` trước: reason="triangle" = A đã nối với cả hai, đây là "hai người bạn chung chưa quen nhau" → hỏi thẳng hai cái đó có quan hệ gì, dùng `via` làm ngữ cảnh. reason="shared-tag" = cùng một thẻ hiếm (`shared_tags`), tức cùng một sợi dây đặc thù → tìm chỗ hai ký ức BỔ SUNG hoặc MÂU THUẪN cho nhau. Mỗi cặp còn kèm `tags` và `body` (bối cảnh) — đọc hết rồi mới phán, đừng chỉ đọc statement. Nối được thật → memory_link; insight thật → memory_capture {type: insight, confidence ≤ 0.5} + memory_link (kind insight_from). Cặp không nối được → bỏ, đừng ép; đêm sau máy không đề xuất lại cặp đó nữa.',
          'laptop_pull: nếu days_idle > 7 hoặc null → nói thẳng trong báo cáo: "bản sao laptop quá hạn/chưa từng pull — mất VPS là mất sạch".',
          'profile_refresh (12/11): hồ sơ người dùng TỰ làm mới định kỳ trong đêm (refreshed=true khi sinh lại; chỉ chạy máy ghi + có LLM + cache cũ ≥20h hoặc record đổi). Không báo anh trừ khi lỗi.'
        ].join('\n'),
        stats: indexer.stats()
      }
      // Nhật ký đêm (GĐ2 "log đủ mỗi đêm"): 1 dòng/dễ đọc bằng máy, để nghiệm thu
      // "7 đêm liên tục không tay" mà không phải mò lại transcript phiên.
      try {
        const s0 = result.stats ?? {}
        await appendOpsFile(CONSOLIDATION_LOG, [
          nowIso(),
          mode,
          `records=${s0.total ?? '?'}`,
          `by_status=${JSON.stringify(s0.byStatus ?? {})}`,
          `decayed=${result.decayed.length}`,
          `views_changed=${result.views}`,
          `overlap=${result.overlap_suspects.length}`,
          `swept_gop=${swept.merged.length}`,
          `swept_xoa=${purged.length}`,
          `dream=${result.dream_pairs.length}`,
          `outbox=${result.outbox?.ok === false ? 'loi' : (result.outbox?.imported ?? 0)}`,
          `autocap=${result.autocap?.ok === false ? 'loi' : (result.autocap?.created?.length ?? 0)}`,
          `pending_duyet=${pendingResolved.promoted.length}`,
          `pending_gop=${pendingResolved.merged.length}`,
          `pending_nhap=${pendingResolved.drafted.length}`,
          `pending_giu=${pendingResolved.kept.length}`,
          `expired=${stale.expired.length}`,
          `superseded=${stale.superseded.length}`,
          `laptop_idle_days=${result.laptop_pull?.days_idle ?? 'null'}`,
          `profile_refreshed=${profileRefresh?.refreshed ? 1 : 0}`
        ].join(' '))
      } catch { /* log hỏng không được làm hỏng consolidation */ }
      return result
    })
  }

  /** outbox_ingest: nhập hàng capture từ laptop/mobile (§7.3) theo yêu cầu. */
  async function outboxIngest () {
    return ingestOutboxQueue({ capture })
  }

  /** outbox_peek: xem hàng đang chờ (không nhập). */
  async function outboxPeek () {
    return peekOutbox()
  }

  return {
    capture, search, reason, profile, get, emphasize, correct, proposeSupersede, forget, audit, rebuild, approve, consolidate, link, outboxIngest, outboxPeek,
    // 13/11 (port ReMe): thẻ + brief — cả hai là đường ĐỌC.
    tags, brief,
    // 13/11 (auto_resource): nuốt file thành tài liệu + đọc theo khoảng dòng.
    ingestFile, readResource,
    // 13/11: brief đầu phiên (index.js chèn vào system prompt 1 lần/phiên).
    sessionBrief,
    // GĐ C: index.js gắn listener qua attachAutocap(ctx); distillAutocap gọi thẳng
    // được để kiểm chứng live (không cần chờ đêm). Không đăng ký tool mới.
    attachAutocap: (targetCtx) => autocap.attach(targetCtx),
    distillAutocap: () => autocap.distillAutocap(),
    autocapStats: () => autocap.stats()
  }
}
