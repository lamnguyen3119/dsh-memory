#!/usr/bin/env node
/**
 * dsh-memory/bin/mcp-server.mjs — MCP server (stdio) cho bộ nhớ dài hạn của DSH.
 *
 * Học từ ReMe: một cửa MCP/HTTP để NHIỀU agent (Claude Code, Codex, QwenPaw, editor…)
 * dùng CHUNG một bộ nhớ, thay vì mỗi tool một kho riêng.
 *
 * Nguyên tắc an toàn (quan trọng — đọc trước khi sửa):
 *  - Tiến trình này MỞ KHO Ở CHẾ ĐỘ CHỈ-ĐỌC (store.configureMemory({readOnly:true})):
 *    không bao giờ ghi repo git bộ nhớ. Chủ sở hữu duy nhất của repo vẫn là tiến trình
 *    dsh-web trên VPS (SPEC §7.3 P2) — tránh hai tiến trình cùng commit.
 *  - Ký ức mới đi qua HÀNG CHỜ OUTBOX (`memory-outbox/pending.jsonl`, đúng định dạng
 *    lib/outbox.js đọc): dsh-memory nhập lại thành record `pending_review`, rồi vòng
 *    consolidation đêm tự xử. Nhờ vậy agent ngoài KHÔNG ghi thẳng vào kho.
 *  - Không cần API key vẫn chạy: thiếu key thì indexer tự suy biến về FTS5 (bỏ dấu).
 *
 * Chạy:  DSH_HOME=~/.dsh node bin/mcp-server.mjs
 * Giao thức: JSON-RPC 2.0, mỗi message một dòng trên stdin/stdout (MCP stdio transport).
 * Ghi log: ra STDERR (stdout dành riêng cho giao thức).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import crypto from 'node:crypto'

const DSH_HOME = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
  ? process.env.DSH_HOME
  : path.join(os.homedir(), '.dsh')
process.env.DSH_HOME = DSH_HOME

const SERVER_NAME = 'dsh-memory'
const SERVER_VERSION = '1.1.0'
const PROTOCOL_VERSION = '2024-11-05'
const ENABLE_WRITE = process.env.DSH_MEMORY_MCP_WRITE === '1'

const log = (msg) => process.stderr.write(`[dsh-memory-mcp] ${msg}\n`)

/**
 * Đọc key AI BOX từ credential file của DSH (refs.<KEY>) — KHÔNG in giá trị ra đâu cả.
 * Ưu tiên biến môi trường; thiếu cả hai thì chạy FTS-only.
 */
function resolveApiKey () {
  if (typeof process.env.AI_BOX_API_KEY === 'string' && process.env.AI_BOX_API_KEY !== '') {
    return process.env.AI_BOX_API_KEY
  }
  const file = path.join(DSH_HOME, '.credentials.yaml')
  try {
    const text = fs.readFileSync(file, 'utf8')
    // Dạng: refs:\n  AI_BOX_API_KEY: "<scope>/<id>"  hoặc key nằm ở host store → không đọc được
    const m = /AI_BOX_API_KEY\s*:\s*["']?([^"'\n]+)["']?/.exec(text)
    const value = m?.[1]?.trim()
    // Giá trị dạng "<scope>/<id>" là CON TRỎ tới credential store của DSH, không phải key thật.
    if (value === undefined || value === '' || /^[a-z-]+\/[a-z0-9-]+$/i.test(value)) return null
    return value
  } catch {
    return null
  }
}

const apiKey = resolveApiKey()

const { createEmbedClient } = await import('../lib/embed.js')
const { createIndexer, ensureIndexFresh } = await import('../lib/indexer.js')
const { createMemoryTools } = await import('../lib/tools.js')
const { configureMemory, listRecords, REPO } = await import('../lib/store.js')

// Cùng layout với lib/outbox.js (nơi tiến trình dsh-web nhập hàng chờ) nhưng tính theo
// DSH_HOME của tiến trình này — outbox.js tự tính theo os.homedir() nên không dùng lại được.
const SYNC_REPO = process.env.DSH_SYNC_REPO ?? path.join(DSH_HOME, 'dsh-session-sync', 'repo')
const PENDING_FILE = path.join(SYNC_REPO, 'memory-outbox', 'pending.jsonl')

configureMemory({ repoPath: process.env.DSH_MEMORY_REPO ?? REPO, readOnly: true })
const embedClient = createEmbedClient(async () => apiKey)
const indexer = createIndexer(embedClient)
const impl = createMemoryTools({}, indexer, embedClient, {})

// Index dẫn xuất RỖNG (máy chưa từng chạy dsh-web, hoặc storages bị xoá) → dựng một lần.
// Chỉ dựng khi rỗng: index đang có dữ liệu thì để tiến trình dsh-web làm chủ, tránh hai
// tiến trình cùng ghi DB.
try {
  if (indexer.listMeta({ include_inactive: true }).length === 0) {
    const r = await ensureIndexFresh(indexer, { records: () => listRecords(), logger: (m) => log(m) })
    log(`dựng index lần đầu: ${r.indexed} record`)
  }
} catch (e) {
  log(`không dựng được index (chạy tiếp bằng index hiện có): ${e.message}`)
}

log(`repo ${process.env.DSH_MEMORY_REPO ?? REPO} · chỉ-đọc · ${apiKey ? 'có key (FTS+vector)' : 'KHÔNG key (FTS bỏ dấu)'}${ENABLE_WRITE ? ' · cho phép xếp hàng ghi' : ''}`)

/** ─────────────── Định nghĩa tool (JSON Schema thật — MCP không dùng property-map) ─────────────── */
const TOOLS = [
  {
    name: 'memory_search',
    description: 'Tìm ký ức dài hạn đã lưu về người dùng/dự án (FTS bỏ dấu + vector + rerank). Trả về statement, ngày, confidence, thẻ.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Chuỗi tìm; tiếng Việt có dấu hay không dấu đều khớp.' },
        limit: { type: 'number', description: 'Số kết quả tối đa (mặc định 6, tối đa 10).' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Chỉ lấy record mang các thẻ này.' },
        tag_mode: { type: 'string', enum: ['any', 'all'], description: 'any (mặc định) | all.' },
        scope: { type: 'string', description: 'Lọc đúng scope, ví dụ "person/nam-nguyen".' },
        scope_prefix: { type: 'string', description: 'Lọc theo tiền tố scope, ví dụ "project/".' },
        type: { type: 'string', enum: ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure'] },
        detail: { type: 'boolean', description: 'Trả cả thân record (body/links/source).' }
      },
      required: ['query']
    }
  },
  {
    name: 'memory_get',
    description: 'Đọc đầy đủ record theo id (kèm nguồn, confidence, liên kết thay thế/mâu thuẫn).',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, description: '1–50 id.' } },
      required: ['ids']
    }
  },
  {
    name: 'memory_brief',
    description: 'Brief trước khi làm việc: ký ức ghim + liên quan tới chủ đề + cảnh báo mâu thuẫn + ký ức mới. Không gọi LLM.',
    inputSchema: {
      type: 'object',
      properties: {
        about: { type: 'string', description: 'Bạn sắp làm việc gì (bỏ trống thì chỉ trả ghim + mới).' },
        days: { type: 'number', description: 'Bao nhiêu ngày tính là "mới" (mặc định 14).' },
        limit: { type: 'number', description: 'Số item mỗi mục (mặc định 5, tối đa 10).' }
      }
    }
  },
  {
    name: 'memory_tags',
    description: 'Liệt kê thẻ của bộ nhớ kèm số record (facet) — biết nên lọc theo thẻ nào thay vì đoán từ.',
    inputSchema: {
      type: 'object',
      properties: {
        tags: { type: 'array', items: { type: 'string' }, description: 'Đếm số record khớp các thẻ này.' },
        tag_mode: { type: 'string', enum: ['any', 'all'] },
        scope: { type: 'string' },
        scope_prefix: { type: 'string' },
        limit: { type: 'number', description: 'Số thẻ trả về (mặc định 100).' }
      }
    }
  }
]

TOOLS.push({
  name: 'memory_read_resource',
  description: 'Đọc một khoảng dòng của tài liệu đã nuốt (line-range): lấy res_id từ mục `resources` của memory_search, kèm start_line/end_line.',
  inputSchema: {
    type: 'object',
    properties: {
      res_id: { type: 'string', description: 'res_YYYYMMDD_NNNN' },
      start_line: { type: 'number', description: 'Dòng đầu (1-based), mặc định 1.' },
      end_line: { type: 'number', description: 'Dòng cuối (tính cả), mặc định hết tài liệu.' }
    },
    required: ['res_id']
  }
})

if (ENABLE_WRITE) {
  TOOLS.push({
    name: 'memory_capture',
    description: 'Xếp hàng một ký ức mới vào outbox của bộ nhớ DSH (chủ kho sẽ nhập thành record chờ duyệt). KHÔNG ghi thẳng vào kho.',
    inputSchema: {
      type: 'object',
      properties: {
        statement: { type: 'string', description: 'Một mệnh đề duy nhất, tiếng Việt, ≤600 ký tự.' },
        type: { type: 'string', enum: ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure'] },
        scope: { type: 'string', description: '"self" | person/<slug> | project/<slug> | life/<slug> | knowledge/<slug>' },
        tags: { type: 'array', items: { type: 'string' } },
        confidence: { type: 'number', description: '0–1.' }
      },
      required: ['statement']
    }
  })
}

/** Xếp hàng ghi: một dòng JSONL đúng định dạng lib/outbox.js đọc. */
function queueCapture (args) {
  const statement = String(args?.statement ?? '').trim()
  if (statement === '') throw new Error('statement không được rỗng')
  const line = {
    id: `mcp-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    statement: statement.slice(0, 600),
    type: args?.type ?? 'fact',
    scope: args?.scope ?? 'self',
    confidence: Number.isFinite(args?.confidence) ? args.confidence : 0.5,
    tags: Array.isArray(args?.tags) ? args.tags.map(String).slice(0, 8) : [],
    source_hint: 'MCP client ngoài (mcp-server.mjs)',
    device: process.env.DSH_MEMORY_MCP_DEVICE ?? os.hostname(),
    at: new Date().toISOString()
  }
  fs.mkdirSync(path.dirname(PENDING_FILE), { recursive: true })
  fs.appendFileSync(PENDING_FILE, JSON.stringify(line) + '\n')
  return { queued: true, id: line.id, note: 'đã xếp hàng outbox; dsh-memory sẽ nhập thành record chờ duyệt' }
}

/** ─────────────── Giao thức ─────────────── */
// Client đóng ống giữa chừng (thoát, restart) → EPIPE là bình thường, không phải sự cố.
process.stdout.on('error', (e) => {
  if (e?.code === 'EPIPE') process.exit(0)
  log(`lỗi stdout: ${e?.message ?? e}`)
})

function send (msg) {
  try {
    process.stdout.write(JSON.stringify(msg) + '\n')
  } catch (e) {
    log(`không ghi được response: ${e?.message ?? e}`)
  }
}

const ok = (id, result) => send({ jsonrpc: '2.0', id, result })
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

async function callTool (name, args) {
  if (name === 'memory_search') return impl.search(args ?? {})
  if (name === 'memory_get') return impl.get(args ?? {})
  if (name === 'memory_brief') return impl.brief(args ?? {})
  if (name === 'memory_tags') return impl.tags(args ?? {})
  if (name === 'memory_read_resource') return impl.readResource(args ?? {})
  if (name === 'memory_capture') {
    if (!ENABLE_WRITE) throw new Error('server chạy chỉ-đọc: bật DSH_MEMORY_MCP_WRITE=1 để xếp hàng ghi')
    return queueCapture(args ?? {})
  }
  throw new Error(`tool không tồn tại: ${name}`)
}

async function handle (msg) {
  const { id, method, params } = msg ?? {}
  const isNotification = id === undefined || id === null
  try {
    switch (method) {
      case 'initialize':
        ok(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
        })
        return
      case 'notifications/initialized':
      case 'initialized':
        return
      case 'ping':
        ok(id, {})
        return
      case 'tools/list':
        ok(id, { tools: TOOLS })
        return
      case 'tools/call': {
        const name = params?.name
        const args = params?.arguments ?? {}
        const result = await callTool(name, args)
        ok(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }], isError: false })
        return
      }
      default:
        if (!isNotification) fail(id, -32601, `method không hỗ trợ: ${method}`)
        return
    }
  } catch (e) {
    const message = String(e?.message ?? e)
    if (isNotification) { log(`lỗi (notification ${method}): ${message}`); return }
    // Lỗi tool trả trong content để client hiển thị được (chuẩn MCP), không phải JSON-RPC error.
    if (method === 'tools/call') {
      ok(id, { content: [{ type: 'text', text: `LỖI: ${message}` }], isError: true })
      return
    }
    fail(id, -32603, message)
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
let queue = Promise.resolve()
rl.on('line', (line) => {
  const text = line.trim()
  if (text === '') return
  let msg
  try {
    msg = JSON.parse(text)
  } catch {
    log('bỏ qua dòng không phải JSON')
    return
  }
  // Xử lý TUẦN TỰ để giữ thứ tự response (MCP cho phép song song, nhưng tuần tự dễ kiểm).
  queue = queue.then(() => handle(msg)).catch((e) => log(`lỗi xử lý: ${e.message}`))
})
rl.on('close', () => {
  queue.finally(() => process.exit(0))
})
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
