/**
 * dsh-memory — GĐ1 dự án memory (SPEC v2 §14).
 *
 * inject: tools (đăng ký 9 tool) · systemPrompt (digest MEMORY.md) · credentials (key AI BOX).
 * 0 import ngoài — chỉ builtin Node. Cấu hình hardcode theo spec; khai Config khi cần đổi.
 * Repo: ~/.dsh/memory (git, chỉ tiến trình này ghi). Index: ~/.dsh/storages/ (dẫn xuất).
 */
import { createEmbedClient } from './lib/embed.js'
import { loadSettings } from './lib/settings.js'
import { createIndexer } from './lib/indexer.js'
import { createMemoryTools } from './lib/tools.js'
import { registerMemoryRoutes } from './lib/web.js'
import { ensureIndexFresh } from './lib/indexer.js'
import { configureMemory, ensureRepo, isReadOnly, listRecords, listResources, readDigest, REPO } from './lib/store.js'
import { createSessionBriefSection } from './lib/brief-section.mjs'
import { encodeTable } from './lib/toon.js'

export const name = 'dsh-memory'
export const inject = ['tools', 'systemPrompt', 'credentials', 'connection', 'llm']

// Cấu hình đọc từ `$DSH_HOME/memory.config.json` (xem lib/settings.js) — không dùng
// `Config` của cordis vì plugin này không có node_modules riêng, import schemastery
// sẽ làm hỏng cả plugin (mất hết tool memory).

/** Giao ước dùng memory — ĐẶT Ở ĐÂY, không lặp vào description tool (agent-experience). */
const PROTOCOL = [
  '## Bộ nhớ dài hạn',
  '- Trước khi kết luận về con người, quyết định cũ, sở thích hay cam kết của người dùng: `memory_search` trước.',
  '- Người dùng nói điều đáng nhớ (preference / quyết định / cam kết / fact về người-dự án-đời sống): gọi `memory_capture` ngay trong lượt đó.',
  '- Trạng thái nhất thời ("hôm nay mệt") không ghi. "Nhớ cái này" = pinned.',
  '- Record mâu thuẫn nhau: giữ cả hai, nêu nhẹ khi liên quan; thay thế chỉ qua `memory_propose_supersede` (consolidation đêm tự duyệt nội bộ, không bắt chủ máy bấm).',
  '- `memory_forget` là xoá cứng: chỉ khi người dùng yêu cầu rõ ràng, rồi theo confirm 2 bước của tool.',
  '- Digest dưới đây sinh tự động từ records/; "(0.8)" là confidence, "⭐" là pinned. Tra sâu bằng `memory_get`/`memory_audit`.',
  ''
].join('\n')

const SIMPLE_OBJECT = { type: 'object' }
const jsonRender = (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 1) }]

// 15/11 (Omnigraph TOON): render memory_search cho LLM bằng TOON — tên trường
// ghi MỘT lần ở header, mỗi record một dòng → nhẹ token hơn JSON indent.
// Payload trả về vẫn là object đầy đủ (caller lập trình không đổi); detail=true
// hoặc <3 hit thì giữ JSON. Cột cố định vì briefRec có trường tuỳ chọn.
const SEARCH_COLS = ['id', 'type', 'scope', 'status', 'confidence', 'pinned', 'observed_at', 'statement']
export const searchRender = (args, value) => {
  const hits = Array.isArray(value?.hits) ? value.hits : []
  if (args?.detail === true || hits.length < 3) return jsonRender(args, value)
  const rows = hits.map((h) => Object.fromEntries(SEARCH_COLS.map((c) => [c, h?.[c]])))
  const rest = {}
  for (const [k, v] of Object.entries(value ?? {})) {
    if (k !== 'hits' && v !== undefined) rest[k] = v
  }
  const text = '# toon: header [N]{fields} — mỗi dòng 1 record, ô rỗng = trường thiếu\n'
    + encodeTable(rows, SEARCH_COLS)
    + (Object.keys(rest).length > 0 ? '\n' + JSON.stringify(rest) : '')
  return [{ type: 'text', text }]
}

export function apply (ctx) {
  const loaded = loadSettings()
  const settings = configureMemory(loaded)
  if (settings.readOnly) {
    console.error(`[dsh-memory] CHẾ ĐỘ CHỈ-ĐỌC — repo ${settings.repoPath} (ghi qua memory_outbox)`)
  }

  // Khởi động kho: nếu hỏng filesystem thì tool sẽ báo lỗi rõ khi được gọi, không chết cả host.
  ensureRepo().catch((e) => {
    console.error(`[dsh-memory] không khởi tạo được repo ${REPO}: ${e.message}`)
  })

  const embedClient = createEmbedClient((ref) => ctx.credentials?.resolve?.(ref))
  const indexer = createIndexer(embedClient)

  // Index dẫn xuất có thể lệch với `records/` trên đĩa: máy chỉ-đọc không bao giờ ghi record
  // nên trang Bộ nhớ sẽ rỗng nếu không ai dựng index. Kiểm & dựng lại từ đĩa (chỉ đụng
  // storages/, không ghi repo bộ nhớ).
  const syncIndex = () =>
    ensureIndexFresh(indexer, {
      records: () => listRecords(),
      // 13/11: tài liệu nuốt từ file nằm ở repo/resources — index tự bù chunk theo sha256.
      resources: () => listResources(),
      logger: (msg) => console.error(`[dsh-memory] ${msg}`)
    }).catch((e) => console.error(`[dsh-memory] không đồng bộ được index dẫn xuất: ${e.message}`))
  syncIndex()
  if (isReadOnly()) {
    // Bản mirror được kéo về lúc app đang mở (Task Scheduler 09:00) → kiểm lại định kỳ.
    ctx.effect(() => {
      const timer = setInterval(syncIndex, 5 * 60 * 1000)
      timer.unref?.()
      return () => clearInterval(timer)
    })
  }

  // GĐ A: truyền ctx để impl.reason dùng ctx.llm (1 LLM call model rẻ, đường đọc).
  // GĐ C: opts.autocap = knob {enabled, distill} từ settings (mặc định bật, đêm).
  const impl = createMemoryTools(ctx, indexer, embedClient, { autocap: loaded.autocap })

  // GĐ C (UPGRADE-DESIGN §1): listener auto-capture — session/event (đệm) +
  // agent/turn-stopping (gắn cờ, SERIAL nên handler đồng bộ + nhẹ) + session/disposed.
  // attach tự bọc try/catch từng listener và dọn dẹp qua ctx.effect; hỏng ở đây
  // chỉ mất auto-capture, KHÔNG được làm hỏng tool/route memory đang chạy.
  try {
    impl.attachAutocap(ctx)
  } catch (e) {
    console.error(`[dsh-memory] không gắn được listener auto-capture: ${e.message}`)
  }

  // API cho trang Web UI: chung nguồn thao tác với tool của model (user-actions.md).
  registerMemoryRoutes(ctx, impl, indexer, { readDigest })

  // Lưu ý: `memory_rebuild` KHÔNG bị chặn — nó chỉ dựng lại index dẫn xuất của
  // chính máy này (storages/memory-index.db), không ghi vào repo bộ nhớ.
  const WRITE_TOOLS = new Set([
    'memory_capture', 'memory_emphasize', 'memory_correct', 'memory_propose_supersede',
    'memory_forget', 'memory_consolidate', 'memory_link', 'memory_outbox_ingest',
    // 13/11: nuốt file = ghi resource vào repo → chặn ở máy chỉ-đọc.
    'memory_ingest_file'
  ])
  const reg = (def) => {
    if (isReadOnly() && WRITE_TOOLS.has(def.name)) {
      // Vẫn đăng ký (model biết vì sao bị từ chối) nhưng không cho ghi.
      ctx.tools.register({
        ...def,
        description: `${def.description} [Máy này CHỈ-ĐỌC: gọi sẽ bị từ chối — dùng memory_outbox để gửi ký ức mới về VPS.]`,
        execute: async () => ({
          ok: false,
          readOnly: true,
          error: 'Bộ nhớ trên máy này ở chế độ CHỈ-ĐỌC. Không ghi trực tiếp: hãy dùng tool memory_outbox để gửi ký ức mới về VPS cho chủ máy duyệt.'
        })
      })
      return
    }
    ctx.tools.register(def)
  }

  reg({
    name: 'memory_capture',
    description: 'Store durable memories from this conversation: preferences, decisions, commitments, facts about people, projects, or the user\'s life. Each statement becomes one record with source and confidence — evidence, not unquestionable truth. Transient states are not stored. WIKILINK: write `[[mem_YYYYMMDD_NNNN]]` (or `[[mem_…|label]]`) inside a statement or source_hint to declare that this memory is tied to that one — the edge is created immediately as `related`, no extra call needed. Use it whenever you can name the memory you are building on; that is how the association graph grows.',
    parameters: {
      type: 'object',
      properties: {
        statements: {
          type: 'array',
          description: '1–20 items. One atomic fact each; split compound statements.',
          items: {
            type: 'object',
            properties: {
              statement: { type: 'string', description: 'The fact, in Vietnamese, ≤600 chars, one assertion.' },
              type: { type: 'string', enum: ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure'], description: 'Default fact.' },
              scope: { type: 'string', description: '"self" (default) or "person/<slug>" | "project/<slug>" | "life/<slug>" | "knowledge/<slug>".' },
              confidence: { type: 'number', description: '0–1. Default 0.5 (clear user statement); 0.3 for inference or hearsay.' },
              pinned: { type: 'boolean', description: 'True only when the user explicitly said to remember this.' },
              proposed: { type: 'boolean', description: 'True for interview/bootstrap proposals: record enters pending_review and only the user can approve it. Never for things the user just said in chat.' },
              expires_at: { type: 'string', description: 'ISO 8601, for commitments only.' },
              tags: { type: 'array', items: { type: 'string' }, description: '≤8 lowercase slugs.' },
              media: {
                type: 'array',
                description: 'Optional attachments (max 4): images/files already on this machine. Path must be absolute and exist; caption becomes searchable text.',
                items: {
                  type: 'object',
                  properties: {
                    path: { type: 'string', description: 'Absolute path.' },
                    caption: { type: 'string', description: '≤300 chars, indexed for search.' }
                  },
                  required: ['path']
                }
              },
              source_hint: { type: 'string', description: 'Optional ≤500 chars of surrounding context.' }
            },
            required: ['statement']
          }
        }
      },
      required: ['statements']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args, exec) => impl.capture(args, exec)
  })

  reg({
    name: 'memory_search',
    description: 'Search stored memories by keyword and meaning; returns top records with statement, observed_at (date), confidence, and status. Returns fewer results when the embedding/rerank API is down (degraded flag). When semantic match scores are low the result carries weak_match=true plus a note: those hits are only the nearest neighbours and MAY be irrelevant — do not treat them as evidence; rephrase, filter by tags, or say the memory does not exist.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text. Vietnamese with or without tone marks both work (fold column).' },
        limit: { type: 'number', description: 'Max results, default 6, max 10.' },
        type: { type: 'string', enum: ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure'] },
        scope: { type: 'string', description: 'Exact scope, e.g. "person/nam-nguyen".' },
        scope_prefix: { type: 'string', description: 'Scope prefix, e.g. "person/".' },
        include_inactive: { type: 'boolean', description: 'Also return superseded/expired/pending records. Default false.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Chỉ lấy record mang các thẻ này (slug, không phân biệt hoa/thường). Mặc định khớp MỘT trong các thẻ.' },
        tag_mode: { type: 'string', enum: ['any', 'all'], description: '"any" (mặc định) = có ít nhất một thẻ; "all" = phải có đủ mọi thẻ.' },
        detail: { type: 'boolean', description: 'Return full body, tags, links and source instead of the compact line. Use when the compact snippet is not enough.' }
      },
      required: ['query']
    },
    output: { schema: SIMPLE_OBJECT, render: searchRender },
    execute: (args) => impl.search(args)
  })

  reg({
    name: 'memory_get',
    description: 'Read full memory records by id, with provenance: source, confidence, body, and resolved supersedes/superseded_by/disputes_with links.',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: '1–50 record ids.' }
      },
      required: ['ids']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.get(args)
  })

  // 13/11 (port ReMe): thẻ là bản đồ nhanh của bộ nhớ — model gọi trước khi search để
  // biết nên lọc theo thẻ nào thay vì đoán từ. Đường ĐỌC, chạy cả máy chỉ-đọc.
  reg({
    name: 'memory_tags',
    description: 'List memory tags with record counts (facet), so you can narrow memory_search by tag instead of guessing words. Pass `tags` to also get how many records match them.',
    parameters: {
      type: 'object',
      properties: {
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional: tags to count matches for.' },
        tag_mode: { type: 'string', enum: ['any', 'all'], description: 'Only with `tags`: "any" (default) or "all".' },
        scope: { type: 'string', description: 'Count only within this exact scope.' },
        scope_prefix: { type: 'string', description: 'Count only within scopes with this prefix.' },
        type: { type: 'string', enum: ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure'] },
        include_inactive: { type: 'boolean', description: 'Include superseded/expired/pending. Default false.' },
        limit: { type: 'number', description: 'Max tags returned, default 100.' }
      }
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.tags(args)
  })

  // 13/11 (port ReMe proactive_read): một lượt gọi trả đúng thứ cần nhớ trước khi làm việc.
  reg({
    name: 'memory_brief',
    description: 'One-shot brief before starting a task: pinned memories, memories relevant to `about`, contradiction warnings, and recent memories. No LLM call — cheap and always available. Use at the start of a non-trivial task instead of three separate searches.',
    parameters: {
      type: 'object',
      properties: {
        about: { type: 'string', description: 'What you are about to work on (free text). Omit to skip the relevance search.' },
        days: { type: 'number', description: 'How many days back counts as "recent", default 14.' },
        limit: { type: 'number', description: 'Max items per section, default 5 (max 10).' }
      }
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.brief(args)
  })

  // 13/11 (auto_resource, học ReMe): nuốt file thành tài liệu — trả line-range thay vì cả file.
  reg({
    name: 'memory_ingest_file',
    description: 'Ingest ONE local file into long-term memory as a document (1 file = 1 commit): text/markdown/csv/json/yml/log/code read directly, PDF via pdftotext, images stored as a media record (path + caption, no OCR). Content is chunked by line into the index, so memory_search returns line ranges instead of the whole file. Visible in the UI as a record with `resource`.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the file to ingest (max 20 MB).' },
        title: { type: 'string', description: 'Human title (defaults to the file name).' },
        statement: { type: 'string', description: 'One-line claim for the record that points at the document (defaults to "Tài liệu: <title>").' },
        type: { type: 'string', enum: ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure'] },
        scope: { type: 'string', description: '"self" | person/<slug> | project/<slug> | life/<slug> | knowledge/<slug>"' },
        tags: { type: 'array', items: { type: 'string' }, description: '≤8 lowercase slugs.' },
        caption: { type: 'string', description: 'Images only: short caption that becomes searchable text.' },
        confidence: { type: 'number', description: '0–1, default 0.7 (0.6 for images).' }
      },
      required: ['path']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.ingestFile(args)
  })

  reg({
    name: 'memory_read_resource',
    description: 'Read a line range of an ingested document (line-range retrieval): give res_id from a search result `resources[]` plus start_line/end_line to get exactly that part, with line numbers.',
    parameters: {
      type: 'object',
      properties: {
        res_id: { type: 'string', description: 'Document id (res_YYYYMMDD_NNNN).' },
        start_line: { type: 'number', description: 'First line (1-based); default 1.' },
        end_line: { type: 'number', description: 'Last line inclusive; default end of document.' }
      },
      required: ['res_id']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.readResource(args)
  })

  reg({
    name: 'memory_emphasize',
    description: 'Mark a memory as emphasized by the user ("nhớ cái này"): pins it against forgetting and raises confidence to ≥0.9. Either an existing record id or a new statement.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Existing record id.' },
        statement: { type: 'string', description: 'New statement to capture with pinned=true; other capture fields allowed alongside.' }
      }
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args, exec) => impl.emphasize(args, exec)
  })

  reg({
    name: 'memory_correct',
    description: 'Apply the user\'s correction to one record (statement, confidence, scope, type, tags, or pinned). Set pinned=false to unpin. Logs what was wrong so future capture improves.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        statement: { type: 'string', description: 'Corrected statement.' },
        confidence: { type: 'number', description: 'Corrected confidence 0–1.' },
        scope: { type: 'string', description: 'Corrected scope.' },
        type: { type: 'string', enum: ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure'], description: 'Corrected record type.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Replacement tags, ≤8 lowercase slugs.' },
        pinned: { type: 'boolean', description: 'Set false to unpin (remove emphasis); true to pin.' },
        reason: { type: 'string', description: 'Required. What was wrong: trích nhầm / tin quá / scope sai / trùng lặp…' }
      },
      required: ['id', 'reason']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.correct(args)
  })

  reg({
    name: 'memory_propose_supersede',
    description: 'Propose that a new statement replaces an outdated record. Creates a pending_review record; the old record stays active until the user approves. Do not use for mere contradictions — store both and mention gently instead.',
    parameters: {
      type: 'object',
      properties: {
        old_id: { type: 'string', description: 'Record to be replaced.' },
        statement: { type: 'string', description: 'The replacement statement.' },
        reason: { type: 'string', description: 'Why the old one is outdated.' },
        type: { type: 'string', enum: ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure'] },
        scope: { type: 'string' }
      },
      required: ['old_id', 'statement', 'reason']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args, exec) => impl.proposeSupersede(args, exec)
  })

  reg({
    name: 'memory_forget',
    description: 'Hard-delete records (approval gate). Only after the user explicitly asked. Two-step: first call returns a preview and nonce; second call with the same ids and confirm=nonce deletes. Survives in git history — recoverable by revert.',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Record ids to delete, identical in both steps.' },
        confirm: { type: 'string', description: 'Nonce from step 1; omit on the first call.' }
      },
      required: ['ids']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.forget(args)
  })

  reg({
    name: 'memory_audit',
    description: 'Explain one record: its full change history (git), retrieval usage, and current content. Use to answer "why does it think that?"',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.audit(args)
  })

  reg({
    name: 'memory_rebuild',
    description: 'Rebuild derived indexes (FTS, vectors, digest) from record files. Use after manual file edits or when search results look stale. Safe: reads records/, rewrites derived data only.',
    parameters: { type: 'object', properties: {} },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: () => impl.rebuild()
  })

  reg({
    name: 'memory_consolidate',
    description: 'Run the nightly memory consolidation (GĐ2+C): mechanically decays confidence of records untouched for months (pinned exempt, floor 0.25), regenerates the generated views (people/projects/timeline/insights), auto-merges duplicate technical records and purges expired drafts, SELF-RESOLVES pending_review (promotes sound records, merges duplicates, drafts technical trash — human memories are never hard-deleted; no user approval needed, policy 11/11), distills auto-captured conversation candidates into ACTIVE records via one cheap LLM call (source auto-capture), and reports dream pairs + index health. Read sweep_report.summary, pending_review and autocap.created for the one-line report to the user.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['nightly', 'weekly'], description: 'Informational label for the run log. Default nightly.' }
      }
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.consolidate(args)
  })

  reg({
    name: 'memory_link',
    description: 'Create or remove an associative link (edge) between two memory records (SPEC §4.4b). kinds: related (hidden topical link), supports (reinforcing evidence), contradicts (opposition — surfaces with a warning tag), insight_from (sources an insight record is derived from). Links are weaker metadata than records: written immediately (no pending queue), stored in the NEWER record frontmatter, one commit per edge, traversed in BOTH directions by memory_search (results appear with a via tag). Every edge carries confidence (0–1) and source_kind: extracted = the relationship is explicit in the user\'s words or source text (default confidence 1.0); inferred = your own proposal (default 0.6; use the discrete rubric 0.95 near-certain / 0.85 strong / 0.75 reasonable / 0.65 weak / 0.55 speculative when you have grounds). Search via-results are ordered contradicts-first, then by edge confidence; legacy edges have null confidence. Use after a dream-pairs report or when you notice a cross-topic connection.',
    parameters: {
      type: 'object',
      properties: {
        a: { type: 'string', description: 'First record id.' },
        b: { type: 'string', description: 'Second record id.' },
        kind: { type: 'string', enum: ['related', 'supports', 'contradicts', 'insight_from'], description: 'Edge kind.' },
        note: { type: 'string', description: '≤200 chars: why this edge exists — shows in search via-tags and audit.' },
        confidence: { type: 'number', description: 'Edge confidence 0–1. Default: 1.0 when source_kind=extracted, 0.6 when inferred.' },
        source_kind: { type: 'string', enum: ['extracted', 'inferred'], description: 'extracted = relationship explicit in user statement/source text; inferred = model proposal. Default inferred.' },
        remove: { type: 'boolean', description: 'True to remove the edge between a and b instead of creating it.' }
      },
      required: ['a', 'b']
    },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: (args) => impl.link(args)
  })

  reg({
    name: 'memory_outbox_ingest',
    description: 'Import queued captures from client devices (laptop/mobile outbox, SPEC §7.3) into the memory store as pending_review records. Entries travel through the session-sync git repo; the VPS is the only writer. Run this when the user asks to pull in outbox entries — the nightly consolidation also runs it automatically.',
    parameters: { type: 'object', properties: {} },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: () => impl.outboxIngest()
  })

  reg({
    name: 'memory_outbox_peek',
    description: 'Show the client-device outbox queue without importing: how many entries are waiting, how many are new, and how many were already ingested. Read-only.',
    parameters: { type: 'object', properties: {} },
    output: { schema: SIMPLE_OBJECT, render: jsonRender },
    execute: () => impl.outboxPeek()
  })

  // GĐ A — dialectic-lite (UPGRADE-DESIGN §2). Đường ĐỌC: KHÔNG nằm trong WRITE_TOOLS,
  // chạy được cả máy chỉ-đọc. try/catch RIÊNG: một định nghĩa sai không được làm cordis
  // rollback cả fiber (mất hết tool memory). parameters cùng dạng object-root như 12 tool
  // trên — ctx.tools.register nhận raw JSON Schema (plugin link không import được defineTool).
  try {
    reg({
      name: 'memory_reason',
      description: 'Ask the long-term memory a question about the user (dialectic-lite): searches relevant records, then ONE cheap LLM call synthesizes an answer citing record ids as evidence; says it does not know when no record supports an answer. Read-only — safe on read-only machines. Use for questions needing synthesis across records ("what does the user prefer for X?"), not a single lookup. Returns {answer, records:[cited ids], searched}.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The question about the user, in Vietnamese. Must be non-empty.' },
          scope: { type: 'string', description: 'Optional exact scope filter, e.g. "self" or "person/nam-nguyen".' }
        },
        required: ['query']
      },
      output: { schema: SIMPLE_OBJECT, render: jsonRender },
      execute: (args) => impl.reason(args)
    })
  } catch (e) {
    console.error(`[dsh-memory] không đăng ký được memory_reason: ${e.message}`)
  }

  // Digest nạp vào system prompt mỗi lần assembly — đọc file sống, cập nhật ngay sau capture.
  if (ctx.systemPrompt?.section) {
    ctx.systemPrompt.section({
      name: 'memory',
      order: 650,
      interpolate: false,
      text: () => PROTOCOL + (readDigest() ?? '(chưa có ký ức nào — memory repo trống)')
    })

    // 13/11 (brief đầu phiên): section NGẮN, chỉ tính MỘT lần cho mỗi phiên (xem lib/brief-section.mjs).
    try {
      const briefSection = createSessionBriefSection(impl, { logger: (msg) => console.error(`[dsh-memory] ${msg}`) })
      ctx.systemPrompt.section(briefSection)
      // Dọn cache khi phiên chết (mỗi phiên giữ 1 chuỗi ~700B).
      try {
        ctx.effect(() => {
          const off = ctx.on('session/disposed', (session) => {
            try { briefSection.forget(session?.id) } catch { /* bỏ qua */ }
          })
          return () => { try { off?.() } catch { /* bỏ qua */ } }
        }, 'dsh-memory.session-brief-cache')
      } catch (e) {
        console.error(`[dsh-memory] không gắn được listener session/disposed: ${e.message}`)
      }
    } catch (e) {
      console.error(`[dsh-memory] không đăng ký được section brief đầu phiên: ${e.message}`)
    }
  }
}
