/**
 * dsh-memory/lib/web.js — API cho trang Web UI (SPEC §11).
 *
 * Đăng ký qua ctx.connection.fetch.register — kênh /api có sẵn auth/CSRF của app
 * ("the physical carrier has applied its trust and authentication policy").
 * Mọi route gọi ĐÚNG các hàm mà tool của model dùng (user-actions.md: one
 * operation, two callers) — không có logic rẽ nhánh riêng cho UI.
 */

import fs from 'node:fs'
import path from 'node:path'
import { isReadOnly, OPS } from './store.js'

const CT = { 'content-type': 'application/json; charset=utf-8' }
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: CT })

async function readBody (req) {
  try { return await req.json() ?? {} } catch { return {} }
}

function searchParam (req, key) {
  return new URL(req.url).searchParams.get(key)
}

/**
 * GĐ D (UI P2): đọc một dòng consolidation.log thành object cho panel báo cáo.
 * Khuôn dòng: `<ISO> <mode> key=value key=value …` (by_status là JSON không khoảng trắng).
 * Dòng cũ thiếu cột mới (pending_*, autocap) → cột đó vắng mặt, KHÔNG bịa số.
 */
function parseConsolidationLine (line) {
  const parts = String(line).trim().split(/\s+/)
  if (parts.length < 2 || !/^\d{4}-\d{2}-\d{2}T/.test(parts[0])) return null
  const out = { when: parts[0], mode: parts[1] }
  for (const p of parts.slice(2)) {
    const eq = p.indexOf('=')
    if (eq <= 0) continue
    const key = p.slice(0, eq)
    const val = p.slice(eq + 1)
    if (key === 'by_status') {
      try { out.by_status = JSON.parse(val) } catch { out.by_status = null }
      continue
    }
    out[key] = val === 'null' ? null : (Number.isFinite(Number(val)) ? Number(val) : val)
  }
  return out
}

export function registerMemoryRoutes (ctx, impl, indexer, store) {
  const reg = (route) => {
    // Máy chỉ-đọc: chặn MỌI thao tác ghi từ trang Bộ nhớ, trả lời rõ ràng.
    const writes = (route.methods ?? []).some((method) => method !== 'GET')
    // `/api/memory/rebuild` chỉ dựng lại index dẫn xuất của máy này → cho phép cả khi chỉ-đọc.
    const allowedInReadOnly = route.path === '/api/memory/rebuild'
    const wrapped = !writes || allowedInReadOnly || !isReadOnly()
      ? route
      : {
          ...route,
          fetch: async () =>
            json(
              {
                error: 'read-only',
                message: 'Bộ nhớ trên máy này ở chế độ CHỈ-ĐỌC — sửa/duyệt/xoá phải làm trên VPS (hoặc dùng memory_outbox để gửi ký ức mới).',
              },
              403,
            ),
        }
    const dispose = ctx.connection.fetch.register(wrapped)
    return dispose
  }

  // Danh sách record (duyệt nhanh: từ index dẫn xuất, không đụng git).
  // GĐ B (UI P1): filter type/scope + sort tuỳ chọn + PHÂN TRANG (offset/limit, trả total).
  // Bỏ cap cứng 500 — UI lật trang bằng offset/limit; limit mặc định 50, trần 500/trang.
  reg({
    path: '/api/memory/records',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const status = searchParam(req, 'status') ?? 'active'
      const filter = {
        type: searchParam(req, 'type') ?? undefined,
        scope: searchParam(req, 'scope') ?? undefined,
        scopePrefix: searchParam(req, 'prefix') ?? undefined,
        include_inactive: status !== 'active'
      }
      // 13/11: lọc danh sách theo thẻ (?tags=laptop,may-a&tag_mode=all) — cùng metaWhere với search.
      const listTags = searchParam(req, 'tags')
      if (listTags !== null && listTags.trim() !== '') {
        filter.tags = listTags
        if (searchParam(req, 'tag_mode') === 'all') filter.tagMode = 'all'
      }
      // status='all' → không lọc status; còn lại lọc đúng status trong SQL (đếm total khớp).
      if (status !== 'all') filter.status = status
      const sort = searchParam(req, 'sort') ?? undefined
      if (sort) filter.sort = sort
      const limitRaw = Number(searchParam(req, 'limit') ?? 50)
      const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, Math.floor(limitRaw))) : 50
      const offsetRaw = Number(searchParam(req, 'offset') ?? 0)
      const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0
      filter.limit = limit
      filter.offset = offset
      const records = indexer.listMeta(filter)
      const total = indexer.countMeta(filter)
      return json({ records, total, offset, limit })
    }
  })

  // Một record đầy đủ + chuỗi liên kết (đúng memory_get, nguồn chung).
  reg({
    path: '/api/memory/record',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const id = searchParam(req, 'id')
      if (typeof id !== 'string' || id === '') return json({ error: 'thiếu ?id=' }, 400)
      const result = await impl.get({ ids: [id] })
      const rec = result.records?.[0]
      if (!rec || rec.missing) return json({ error: `không tìm thấy record ${id}` }, 404)
      // cạnh liên tưởng hai chiều (GĐ2.5 §4.4b) cho UI: cả cạnh record này giữ lẫn cạnh khác trỏ vào
      const edges = indexer.linksOf(id).slice(0, 50)
      return json({ record: rec, edges })
    }
  })

  // Tìm kiếm 3 tầng (FTS + vector + rerank) — đúng memory_search.
  reg({
    path: '/api/memory/search',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const q = searchParam(req, 'q') ?? ''
      if (q.trim() === '') return json({ hits: [], degraded: {} })
      const limit = Number(searchParam(req, 'limit') ?? 10)
      // 13/11: lọc theo thẻ qua query string (?tags=laptop,may-a&tag_mode=all) — cùng impl
      // với tool memory_search, để UI dựng chip thẻ mà không cần đường riêng.
      const tags = searchParam(req, 'tags')
      const tagMode = searchParam(req, 'tag_mode') === 'all' ? 'all' : 'any'
      return json(await impl.search({
        query: q,
        limit,
        ...(tags !== null && tags.trim() !== '' ? { tags, tag_mode: tagMode } : {}),
        ...(searchParam(req, 'detail') === '1' || searchParam(req, 'detail') === 'true' ? { detail: true } : {}),
        ...(searchParam(req, 'type') !== null && searchParam(req, 'type') !== '' ? { type: searchParam(req, 'type') } : {}),
        ...(searchParam(req, 'scope') !== null && searchParam(req, 'scope') !== '' ? { scope: searchParam(req, 'scope') } : {})
      }))
    }
  })

  // Thẻ + đếm (facet) — đúng memory_tags. Đường ĐỌC, chạy cả máy chỉ-đọc.
  reg({
    path: '/api/memory/tags',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const tags = searchParam(req, 'tags')
      const scope = searchParam(req, 'scope')
      const scopePrefix = searchParam(req, 'scope_prefix')
      const type = searchParam(req, 'type')
      const limit = Number(searchParam(req, 'limit') ?? 100)
      try {
        return json(await impl.tags({
          ...(tags !== null && tags.trim() !== '' ? { tags } : {}),
          ...(searchParam(req, 'tag_mode') === 'all' ? { tag_mode: 'all' } : {}),
          ...(scope !== null && scope !== '' ? { scope } : {}),
          ...(scopePrefix !== null && scopePrefix !== '' ? { scope_prefix: scopePrefix } : {}),
          ...(type !== null && type !== '' ? { type } : {}),
          ...(searchParam(req, 'include_inactive') === '1' ? { include_inactive: true } : {}),
          limit
        }))
      } catch (e) { return json({ error: String(e.message ?? e) }, 500) }
    }
  })

  // Brief trước khi làm việc (13/11) — đúng memory_brief. Đường ĐỌC.
  reg({
    path: '/api/memory/brief',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const about = searchParam(req, 'about')
      const days = searchParam(req, 'days')
      try {
        return json(await impl.brief({
          ...(about !== null && about.trim() !== '' ? { about } : {}),
          ...(days !== null && Number.isFinite(Number(days)) ? { days: Number(days) } : {})
        }))
      } catch (e) { return json({ error: String(e.message ?? e) }, 500) }
    }
  })

  // Hỏi bộ nhớ (dialectic-lite, GĐ A) — đúng memory_reason, chung impl với tool.
  // GET = đường ĐỌC: reg() không chặn readOnly → máy chỉ-đọc vẫn hỏi được.
  reg({
    path: '/api/memory/reason',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const q = searchParam(req, 'q') ?? ''
      if (q.trim() === '') return json({ error: 'thiếu ?q= (câu hỏi cho bộ nhớ)' }, 400)
      const scope = searchParam(req, 'scope')
      try {
        return json(await impl.reason({ query: q, ...(scope !== null && scope !== '' ? { scope } : {}) }))
      } catch (e) { return json({ error: String(e.message ?? e) }, 500) }
    }
  })

  // Hồ sơ người dùng (UPGRADE-DESIGN §7.1, 12/11) — chung impl.profile với nhau:
  // GET = ĐỌC cache (reg() không chặn → máy chỉ-đọc vẫn xem được hồ sơ đã sinh);
  // POST refresh = sinh lại bằng 1 LLM call → reg() chặn 403 khi máy chỉ-đọc.
  reg({
    path: '/api/memory/profile',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try { return json(await impl.profile({})) } catch (e) { return json({ error: String(e.message ?? e) }, 500) }
    }
  })
  reg({
    path: '/api/memory/profile/refresh',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => {
      try { return json(await impl.profile({ refresh: true })) } catch (e) { return json({ error: String(e.message ?? e) }, 500) }
    }
  })

  // Sức khoẻ + số liệu cho panel. GĐ B: kèm cờ readOnly để UI ẩn/disable nút ghi
  // (khỏi bấm mới nhận 403). byStatus.pending_review nuôi badge icon sidebar.
  reg({
    path: '/api/memory/stats',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      const stats = indexer.stats()
      const digest = store.readDigest()
      return json({ ...stats, digest_chars: digest ? digest.length : 0, readOnly: isReadOnly() })
    }
  })

  // Audit một record (git log + usage) — đúng memory_audit.
  reg({
    path: '/api/memory/audit',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const id = searchParam(req, 'id')
      if (typeof id !== 'string' || id === '') return json({ error: 'thiếu ?id=' }, 400)
      try { return json(await impl.audit({ id })) } catch (e) { return json({ error: String(e.message ?? e) }, 404) }
    }
  })

  // Sửa theo tay người dùng — đúng memory_correct.
  reg({
    path: '/api/memory/correct',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      try { return json(await impl.correct(await readBody(req))) } catch (e) { return json({ error: String(e.message ?? e) }, 400) }
    }
  })

  // Nhấn mạnh — đúng memory_emphasize (chỉ nhánh id).
  reg({
    path: '/api/memory/emphasize',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const body = await readBody(req)
      if (typeof body?.id !== 'string') return json({ error: 'thiếu id' }, 400)
      try { return json(await impl.emphasize({ id: body.id })) } catch (e) { return json({ error: String(e.message ?? e) }, 400) }
    }
  })

  // BỎ GHIM (GĐ B / UI P1) — đường ghi sạch, đảo của emphasize. Dùng CHUNG impl.correct
  // (pinned=false) nên one-impl-two-callers giữ nguyên; không đụng emphasize hiện có.
  // reg() tự chặn 403 khi máy chỉ-đọc (POST ≠ GET).
  reg({
    path: '/api/memory/unpin',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const body = await readBody(req)
      if (typeof body?.id !== 'string') return json({ error: 'thiếu id' }, 400)
      try {
        return json(await impl.correct({ id: body.id, pinned: false, reason: 'bỏ ghim trong Web UI' }))
      } catch (e) { return json({ error: String(e.message ?? e) }, 400) }
    }
  })

  // Xoá cứng 2 bước — đúng memory_forget (cổng #10: người dùng bấm nút, không phải model).
  reg({
    path: '/api/memory/forget',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      try { return json(await impl.forget(await readBody(req))) } catch (e) { return json({ error: String(e.message ?? e) }, 400) }
    }
  })

  // Duyệt đề xuất supersede — CHỈ qua UI (không có tool cho model).
  reg({
    path: '/api/memory/approve',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const body = await readBody(req)
      if (typeof body?.id !== 'string') return json({ error: 'thiếu id' }, 400)
      try { return json(await impl.approve({ id: body.id })) } catch (e) { return json({ error: String(e.message ?? e) }, 400) }
    }
  })

  // Rebuild index — đúng memory_rebuild.
  reg({
    path: '/api/memory/rebuild',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => {
      try { return json(await impl.rebuild()) } catch (e) { return json({ error: String(e.message ?? e) }, 500) }
    }
  })

  // Consolidation hằng đêm (GĐ2) — đúng memory_consolidate (ops + test tay).
  reg({
    path: '/api/memory/consolidate',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      try { return json(await impl.consolidate(await readBody(req))) } catch (e) { return json({ error: String(e.message ?? e) }, 500) }
    }
  })

  // Cạnh liên tưởng (GĐ2.5) — đúng memory_link; UI dùng để xoá cạnh bên trong trang chi tiết.
  reg({
    path: '/api/memory/link',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const body = await readBody(req)
      if (typeof body?.a !== 'string' || typeof body?.b !== 'string') return json({ error: 'thiếu a/b' }, 400)
      try { return json(await impl.link(body)) } catch (e) { return json({ error: String(e.message ?? e) }, 400) }
    }
  })

  // GĐ D (UI P2): TẠO KÝ ỨC TỪ UI — đúng memory_capture (one-impl-two-callers).
  // KHÔNG truyền `internal` và KHÔNG truyền exec → source.kind = 'user_statement'
  // (tham số internal chỉ dành cho auto-capture nội bộ, UI không được giả nguồn).
  // Whitelist trường: chặn `proposed`/`internal` lọt từ body — form UI là lời người
  // dùng, ghi thẳng active; hàng pending chỉ sinh từ phỏng vấn/outbox/đề xuất.
  // reg() tự chặn 403 khi máy chỉ-đọc (POST ≠ GET).
  reg({
    path: '/api/memory/capture',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const body = await readBody(req)
      const raw = Array.isArray(body?.statements)
        ? body.statements
        : (typeof body?.statement === 'string' ? [body] : null)
      if (raw === null || raw.length === 0) return json({ error: 'thiếu statements (mảng) hoặc statement (chuỗi)' }, 400)
      const statements = raw.slice(0, 20).map((s) => ({
        statement: s?.statement,
        ...(typeof s?.type === 'string' ? { type: s.type } : {}),
        ...(typeof s?.scope === 'string' ? { scope: s.scope } : {}),
        ...(typeof s?.confidence === 'number' ? { confidence: s.confidence } : {}),
        ...(Array.isArray(s?.tags) ? { tags: s.tags } : {}),
        ...(s?.pinned === true ? { pinned: true } : {}),
        ...(typeof s?.source_hint === 'string' ? { source_hint: s.source_hint } : {}),
        ...(typeof s?.expires_at === 'string' ? { expires_at: s.expires_at } : {})
      }))
      try { return json(await impl.capture({ statements })) } catch (e) { return json({ error: String(e.message ?? e) }, 400) }
    }
  })

  // GĐ D (UI P2): ĐỀ XUẤT THAY THẾ từ trang chi tiết — đúng memory_propose_supersede.
  // Record mới vào pending_review, record cũ vẫn active tới khi duyệt (hoặc consolidation
  // tự duyệt theo chính sách 11/11). reg() chặn 403 khi máy chỉ-đọc.
  reg({
    path: '/api/memory/supersede',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const body = await readBody(req)
      if (typeof body?.old_id !== 'string' || body.old_id === '') return json({ error: 'thiếu old_id' }, 400)
      try { return json(await impl.proposeSupersede(body)) } catch (e) { return json({ error: String(e.message ?? e) }, 400) }
    }
  })

  // GĐ D (UI P2): PANEL BÁO CÁO — đường ĐỌC (GET, chạy được cả máy chỉ-đọc).
  // (a) report consolidation gần nhất: dòng cuối storages/memory-ops/consolidation.log
  //     (log vận hành của MÁY NÀY, không nằm trong repo bộ nhớ) + 7 dòng gần đây;
  // (b) digest MEMORY.md preview (store.readDigest — đúng nguồn system prompt);
  // (c) số liệu index (indexer.stats — đúng nguồn /api/memory/stats).
  reg({
    path: '/api/memory/report',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      let lines = []
      try {
        lines = fs.readFileSync(path.join(OPS, 'consolidation.log'), 'utf8').split('\n').filter(Boolean)
      } catch { /* chưa có log — panel hiện "chưa có báo cáo" */ }
      const report = lines.length > 0 ? parseConsolidationLine(lines[lines.length - 1]) : null
      return json({
        report,
        history: lines.slice(-7),
        digest: store.readDigest(),
        stats: indexer.stats(),
        readOnly: isReadOnly()
      })
    }
  })

  /**
   * Toàn bộ đồ thị liên tưởng cho tab "Graph" của trang Bộ nhớ.
   *
   * Trả node + toàn bộ cạnh. Mặc định CHỈ trả node có ít nhất một cạnh — đồ thị 227
   * node rời rạc vẽ ra chỉ là một đám chấm, không đọc được. `?all=1` để xem cả node
   * cô lập.
   *
   * QUAN TRỌNG: node lấy từ DANH SÁCH ĐẦY ĐỦ (kể cả đã thay thế) — vì một cạnh có thể
   * trỏ tới record đã `superseded`, và nếu bỏ record đó khỏi node thì cạnh đó biến mất
   * khỏi hình (bug 20/10: API báo 4 cạnh mà client chỉ vẽ được 3 đường). Record không
   * active vẫn hiện, kèm `status` để client vẽ mờ.
   */
  reg({
    path: '/api/memory/graph',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (req) => {
      const includeAll = searchParam(req, 'all') === '1'
      const metas = indexer.listMeta({ include_inactive: true })
      const byId = new Map(metas.map((m) => [m.id, m]))
      const seen = new Set()
      const edges = []
      for (const meta of metas) {
        for (const l of indexer.linksOf(meta.id)) {
          const key = [l.src, l.dst, l.kind].sort().join('|')
          if (seen.has(key)) continue
          seen.add(key)
          edges.push({ src: l.src, dst: l.dst, kind: l.kind, note: l.note ?? null })
        }
      }
      const degree = new Map()
      for (const e of edges) {
        degree.set(e.src, (degree.get(e.src) ?? 0) + 1)
        degree.set(e.dst, (degree.get(e.dst) ?? 0) + 1)
      }
      const nodes = metas
        .filter((m) => includeAll || degree.has(m.id))
        .map((m) => ({
          id: m.id, type: m.type, scope: m.scope, confidence: m.confidence,
          status: m.status,
          active: m.status === 'active',
          pinned: m.pinned === 1 || m.pinned === true,
          label: String(m.statement ?? '').slice(0, 90),
          degree: degree.get(m.id) ?? 0
        }))
      // chỉ giữ cạnh mà CẢ HAI đầu đều có node — nếu không client không vẽ được đường
      const nodeIds = new Set(nodes.map((n) => n.id))
      const drawable = edges.filter((e) => nodeIds.has(e.src) && nodeIds.has(e.dst))
      const hidden = edges.length - drawable.length
      // nhóm theo scope để tô màu
      const groups = [...new Set(nodes.map((n) => n.scope))].sort()
      return json({
        nodes, edges: drawable, groups,
        stats: {
          nodes: nodes.length, edges: drawable.length,
          hidden_edges: hidden,
          isolated: metas.filter((m) => !degree.has(m.id)).length,
          by_kind: drawable.reduce((acc, e) => { acc[e.kind] = (acc[e.kind] ?? 0) + 1; return acc }, {})
        }
      })
    }
  })
}
