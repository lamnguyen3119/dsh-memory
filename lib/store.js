/**
 * dsh-memory/lib/store.js — repo records, git nguyên tử, frontmatter, digest.
 *
 * Quy ước (SPEC v2 §4):
 * - 1 record = 1 file records/<id>.md, frontmatter YAML hình dạng chặt + thân ngắn.
 * - 1 thao tác = 1 commit (convention §4.6). Git history = audit log.
 * - Mọi ghi qua runExclusive (một tiến trình, một hàng đợi — không xung đột).
 * - File vận hành (usage.log…) nằm NGOÀI repo (storages/memory-ops).
 * 0 import ngoài — chỉ builtin Node.
 */
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { loadSettings } from './settings.js'

// Tôn trọng DSH_HOME (laptop đặt DSH_HOME=D:\dsh) — trước 20/10 chỗ này hardcode
// os.homedir() nên trên máy có DSH_HOME khác, log vận hành (usage.log, consolidation.log,
// laptop-pull.log) ghi nhầm vào ~/.dsh. indexer.js đã tôn trọng từ trước; store.js thì chưa.
const DSH_HOME = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
  ? process.env.DSH_HOME
  : path.join(os.homedir(), '.dsh')

// Đường dẫn repo: mặc định ~/.dsh/memory, có thể trỏ nơi khác bằng Config
// `repoPath` (dùng cho máy chỉ-đọc: trỏ vào bản mirror).
export let REPO = path.join(DSH_HOME, 'memory')
export let RECORDS = path.join(REPO, 'records')
export let TRASH = path.join(REPO, '.trash')
export const OPS = path.join(DSH_HOME, 'storages', 'memory-ops')
export const USAGE_LOG = path.join(OPS, 'usage.log')
export let MEMORY_MD = path.join(REPO, 'MEMORY.md')
// 13/11 (auto_resource, học ReMe): tài liệu nuốt từ file (PDF/markdown/text) nằm trong repo,
// MỖI tài liệu 1 file + 1 commit — cùng quy ước với record, để git history là sổ nguồn.
export let RESOURCES = path.join(REPO, 'resources')
export let CORRECTIONS = path.join(REPO, 'corrections.md')
export let DELETED_LOG = path.join(REPO, 'deleted.log')

/** Chế độ chỉ-đọc (máy xem bộ nhớ, ghi qua outbox): chặn mọi thao tác ghi. */
let readOnly = false
export function isReadOnly () {
  return readOnly
}

/**
 * Áp cấu hình của plugin lên đường dẫn/khoá ghi. Gọi một lần trong apply().
 * @param {{repoPath?: string, readOnly?: boolean}} config
 */
export function configureMemory (config = {}) {
  if (typeof config.repoPath === 'string' && config.repoPath.trim() !== '') {
    REPO = path.resolve(config.repoPath)
    RECORDS = path.join(REPO, 'records')
    TRASH = path.join(REPO, '.trash')
    MEMORY_MD = path.join(REPO, 'MEMORY.md')
    RESOURCES = path.join(REPO, 'resources')
    CORRECTIONS = path.join(REPO, 'corrections.md')
    DELETED_LOG = path.join(REPO, 'deleted.log')
    repoReady = false
  }
  readOnly = config.readOnly === true
  return { repoPath: REPO, readOnly }
}

export const TYPES = ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure']
export const STATUSES = ['pending_review', 'active', 'disputed', 'superseded', 'expired', 'archived']

const GIT_IDENTITY = ['-c', 'user.name=dsh-memory', '-c', 'user.email=memory@dsh.local']

/** ─── Mutex: mọi thao tác ghi đi qua một hàng đợi ─── */
let chain = Promise.resolve()
export function runExclusive (fn) {
  const run = chain.then(fn, fn)
  chain = run.then(() => {}, () => {})
  return run
}

/** ─── YAML frontmatter: serialize hình dạng chặt, parse khoan dung ─── */

function yamlScalar (value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return String(value)
  const s = String(value)
  if (s === '') return "''"
  // An toàn tuyệt đối: quote JSON khi có ký tự YAML-đáng-ngại; identifier sạch thì để nguyên.
  if (/^[A-Za-z0-9_./@:+-]+$/.test(s) && !/^\d/.test(s)) return s
  return JSON.stringify(s)
}

function yamlList (items) {
  if (!Array.isArray(items) || items.length === 0) return '[]'
  return '[' + items.map((x) => yamlScalar(x)).join(', ') + ']'
}

const FIELD_ORDER = [
  'id', 'type', 'scope', 'statement', 'confidence',
  'observed_at', 'status', 'supersedes', 'superseded_by', 'disputes_with', 'links',
  'expires_at', 'tags', 'pinned',
  // 13/11: record đa phương tiện (ảnh + caption) và con trỏ tới resource đã nuốt từ file.
  // Ghi dạng CHUỖI JSON trong frontmatter để không phải mở rộng parser YAML tự viết.
  'media', 'resource'
]

/** Các khoá lưu dạng chuỗi JSON (đối tượng/mảng lồng nhau) — serialize + parse đối xứng. */
const JSON_FIELDS = ['media', 'resource']

/** Cạnh liên tưởng (SPEC §4.4b) — ghi dòng inline map, đọc được tay + diff sạch.
 * 21/11 (học graphify): cạnh mang `confidence` (0–1) + `source_kind` (extracted/inferred)
 * để phân biệt "quan hệ đọc thẳng từ nguồn" với "model đoán". Cạnh cũ thiếu 2 trường → null. */
function formatLink (l) {
  const parts = [`to: ${yamlScalar(l?.to ?? '')}`, `kind: ${yamlScalar(l?.kind ?? 'related')}`]
  if (typeof l?.confidence === 'number' && Number.isFinite(l.confidence)) parts.push(`confidence: ${l.confidence}`)
  if (l?.source_kind === 'extracted' || l?.source_kind === 'inferred') parts.push(`source_kind: ${l.source_kind}`)
  if (l?.note) parts.push(`note: ${yamlScalar(String(l.note))}`)
  return `  - {${parts.join(', ')}}`
}

/** Sinh nội dung file cho một record. */
export function serializeRecord (rec) {
  const lines = []
  for (const key of FIELD_ORDER) {
    if (rec[key] === undefined || rec[key] === null) continue
    if (key === 'links') {
      if (!Array.isArray(rec.links) || rec.links.length === 0) continue
      lines.push('links:')
      for (const l of rec.links) lines.push(formatLink(l))
      continue
    }
    if (JSON_FIELDS.includes(key)) {
      const value = Array.isArray(rec[key]) && rec[key].length === 0 ? null : rec[key]
      if (value === null || value === undefined) continue
      lines.push(`${key}: ${yamlScalar(JSON.stringify(value))}`)
      continue
    }
    if (key === 'confidence' || key === 'pinned' || key === 'statement' ||
        key === 'id' || key === 'type' || key === 'scope' || key === 'status' ||
        key === 'observed_at' || key === 'expires_at' || key === 'superseded_by') {
      lines.push(`${key}: ${yamlScalar(rec[key])}`)
    } else {
      lines.push(`${key}: ${yamlList(rec[key])}`)
    }
  }
  // source: khối con
  const src = rec.source ?? {}
  lines.push('source:')
  lines.push(`  kind: ${yamlScalar(src.kind ?? 'user_statement')}`)
  lines.push(`  ref: ${yamlScalar(src.ref ?? '')}`)
  lines.push(`  at: ${yamlScalar(src.at ?? rec.observed_at ?? '')}`)
  if (Array.isArray(rec.corroborated_by) && rec.corroborated_by.length > 0) {
    lines.push('corroborated_by:')
    for (const ref of rec.corroborated_by) lines.push(`  - ${yamlScalar(ref)}`)
  }
  // giữ nguyên các khoá lạ người dùng tự thêm
  for (const key of Object.keys(rec)) {
    if (key === 'source' || key === 'corroborated_by' || FIELD_ORDER.includes(key)) continue
    lines.push(`${key}: ${yamlScalar(rec[key])}`)
  }
  return '---\n' + lines.join('\n') + '\n---\n\n' + String(rec.body ?? '').trim() + '\n'
}

function stripQuotes (raw) {
  const v = raw.trim()
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    const inner = v.slice(1, -1)
    return v[0] === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner
  }
  return v
}

function parseValue (raw) {
  const v = raw.trim()
  if (v === '' || v === 'null' || v === '~') return null
  if (v === 'true') return true
  if (v === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v)
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim()
    if (inner === '') return []
    return splitFlowItems(inner).map((x) => stripQuotes(x)).filter((x) => x !== '')
  }
  return stripQuotes(v)
}

/** Tách phần tử theo dấu phẩy ngoài ngoặc kép — dùng cho flow array & inline map. */
function splitFlowItems (inner) {
  const items = []
  let cur = ''; let inQ = null
  for (const ch of inner) {
    if (inQ) { cur += ch; if (ch === inQ) inQ = null; continue }
    if (ch === '"' || ch === "'") { inQ = ch; cur += ch; continue }
    if (ch === ',') { items.push(cur); cur = ''; continue }
    cur += ch
  }
  items.push(cur)
  return items
}

/** Parse một cạnh dạng inline map: {to: X, kind: Y, note: "Z"} — khoan dung với id trơn. */
function parseLinkItem (text) {
  const v = text.trim()
  const map = /^\{([\s\S]*)\}$/.exec(v)
  if (!map) {
    if (v === '' || v === 'null') return null
    return { to: stripQuotes(v), kind: 'related' }
  }
  const link = {}
  for (const pair of splitFlowItems(map[1])) {
    const kv = /^\s*([A-Za-z0-9_-]+)\s*:\s*([\s\S]*)$/.exec(pair)
    if (kv) link[kv[1]] = stripQuotes(kv[2])
  }
  if (!link.to) return null
  link.kind = link.kind || 'related'
  // 21/11: confidence phải là số 0–1 (khoan dung: kẹp biên, không số thì bỏ);
  // source_kind chỉ nhận extracted/inferred — giá trị lạ bỏ, không làm hỏng cả record.
  if (link.confidence !== undefined) {
    const c = Number(link.confidence)
    if (Number.isFinite(c)) link.confidence = Math.min(1, Math.max(0, c))
    else delete link.confidence
  }
  if (link.source_kind !== undefined && link.source_kind !== 'extracted' && link.source_kind !== 'inferred') delete link.source_kind
  return link
}

/**
 * Parse một file record. Khoan dung với tay người sửa: thiếu trường thì dùng mặc định,
 * thừa trường thì giữ nguyên trong record để serialize không mất.
 */
export function parseRecord (text, fileName) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!m) throw new Error(`record ${fileName}: thiếu khối frontmatter ---`)
  const rec = {}
  const lines = m[1].split(/\r?\n/)
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!kv || line.trim().startsWith('#')) { i += 1; continue }
    const key = kv[1]
    let raw = kv[2]
    if (key === 'source') {
      const src = {}
      i += 1
      while (i < lines.length) {
        const sub = /^\s+([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i])
        if (!sub) break
        src[sub[1]] = parseValue(sub[2])
        i += 1
      }
      rec.source = src
      continue
    }
    if (raw.trim() === '' && key === 'links') {
      // khối cạnh liên tưởng: "  - {to: X, kind: Y, note: Z}" (SPEC §4.4b)
      const links = []
      let j = i + 1
      while (j < lines.length) {
        const li = /^\s+-\s*(.*)$/.exec(lines[j])
        if (!li) break
        const l = parseLinkItem(li[1])
        if (l) links.push(l)
        j += 1
      }
      if (links.length > 0) { rec.links = links; i = j; continue }
    }
    if (raw.trim() === '') {
      // khối danh sách thẳng hàng "  - item"?
      const items = []
      let j = i + 1
      while (j < lines.length) {
        const li = /^\s+-\s*(.*)$/.exec(lines[j])
        if (!li) break
        items.push(stripQuotes(li[1]))
        j += 1
      }
      if (items.length > 0) { rec[key] = items; i = j; continue }
    }
    rec[key] = parseValue(raw)
    i += 1
  }
  // 13/11: khoá lưu dạng chuỗi JSON (media/resource) → trả về đối tượng như lúc ghi.
  for (const key of JSON_FIELDS) {
    if (typeof rec[key] !== 'string') continue
    try {
      const parsed = JSON.parse(rec[key])
      if (parsed !== null && typeof parsed === 'object') rec[key] = parsed
    } catch { /* chuỗi rác do người sửa tay — giữ nguyên, không làm hỏng record */ }
  }
  if (typeof rec.id !== 'string' || rec.id === '') throw new Error(`record ${fileName}: thiếu id`)
  if (typeof rec.statement !== 'string') throw new Error(`record ${fileName}: thiếu statement`)
  rec.type = rec.type ?? 'fact'
  rec.scope = rec.scope ?? 'self'
  rec.status = rec.status ?? 'active'
  rec.confidence = typeof rec.confidence === 'number' ? rec.confidence : 0.5
  rec.pinned = rec.pinned === true
  rec.body = m[2].trim()
  return rec
}

/** ─── Resource: tài liệu nuốt từ file (13/11, auto_resource) ─── */

/** Đường dẫn file resource theo id (đuôi .md để git/diff/đọc tay đều dễ). */
export function resourcePath (id) {
  return path.join(RESOURCES, `${id}.md`)
}

/**
 * Ghi một resource lên đĩa rồi commit. Frontmatter tối thiểu để còn tra được nguồn:
 * id, source_path, title, kind, bytes, lines, sha256, ingested_at.
 * @param {{id: string, source_path: string, title?: string, kind?: string, text: string}} res
 * @param {string} message thông điệp commit
 */
export async function writeResourceAndCommit (res, message) {
  if (readOnly) throw new Error('memory đang ở chế độ chỉ-đọc: không ghi resource')
  const sha = crypto.createHash('sha256').update(res.text).digest('hex')
  const lines = res.text.split('\n')
  const head = [
    '---',
    `id: ${res.id}`,
    `source_path: ${yamlScalar(res.source_path)}`,
    `title: ${yamlScalar(res.title ?? '')}`,
    `kind: ${res.kind ?? 'text'}`,
    `bytes: ${Buffer.byteLength(res.text, 'utf8')}`,
    `lines: ${lines.length}`,
    `sha256: ${sha}`,
    `ingested_at: ${yamlScalar(new Date().toISOString())}`,
    '---',
    ''
  ].join('\n')
  fs.mkdirSync(RESOURCES, { recursive: true })
  await fs.promises.writeFile(resourcePath(res.id), head + res.text, 'utf8')
  await git(['add', path.relative(REPO, resourcePath(res.id))])
  await gitCommit(message)
  return { id: res.id, path: path.relative(REPO, resourcePath(res.id)), lines: lines.length, sha256: sha, bytes: Buffer.byteLength(res.text, 'utf8') }
}

/** Parse một file resource: trả metadata frontmatter + text (bỏ khối ---). */
export function parseResourceFile (text, fileName) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  const meta = {}
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
      if (kv) meta[kv[1]] = parseValue(kv[2])
    }
  }
  const body = m ? m[2] : text
  return {
    ...meta,
    id: typeof meta.id === 'string' ? meta.id : path.basename(fileName, '.md'),
    body,
    lines: body.split('\n').length
  }
}

/** Mọi resource trên đĩa (đọc cả trên máy chỉ-đọc — index dựng lại được từ đây). */
export async function listResources () {
  let files
  try {
    files = await fs.promises.readdir(RESOURCES)
  } catch {
    return []
  }
  const out = []
  for (const file of files.filter((f) => f.endsWith('.md'))) {
    try {
      const text = await fs.promises.readFile(path.join(RESOURCES, file), 'utf8')
      out.push(parseResourceFile(text, file))
    } catch { /* file hỏng: bỏ qua, index sẽ thiếu tài liệu đó */ }
  }
  return out
}

/** ─── Repo: đảm bảo tồn tại + git ─── */

let repoReady = false
export async function ensureRepo () {
  if (repoReady) return
  if (readOnly) {
    // Không tạo/không commit gì trên máy chỉ-đọc: chỉ kiểm tra repo mirror có sẵn.
    if (!fs.existsSync(RECORDS)) throw new Error(`memory repo chỉ-đọc không có records/ ở ${RECORDS}`)
    repoReady = true
    return
  }
  fs.mkdirSync(RECORDS, { recursive: true })
  fs.mkdirSync(RESOURCES, { recursive: true })
  fs.mkdirSync(TRASH, { recursive: true })
  fs.mkdirSync(OPS, { recursive: true })
  if (!fs.existsSync(path.join(REPO, '.git'))) {
    await git(['init', '-b', 'main'])
    await fs.promises.writeFile(path.join(REPO, '.gitignore'), '.DS_Store\n', 'utf8')
    await git(['add', '.gitignore'])
    await gitCommit('init: memory repo (SPEC v2)')
  }
  repoReady = true
}

export function git (args) {
  if (readOnly) return Promise.reject(new Error('memory đang ở chế độ chỉ-đọc: git bị chặn'))
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', REPO, ...args], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]}: ${String(stderr || err.message).trim()}`))
      else resolve(String(stdout))
    })
  })
}

export async function gitCommit (message, addAll = true) {
  if (readOnly) throw new Error('memory đang ở chế độ chỉ-đọc: không commit')
  if (addAll) await git(['add', '-A'])
  await git([...GIT_IDENTITY, 'commit', '-m', message, '--no-gpg-sign'])
}

/** ─── ID: mem_YYYYMMDD_NNNN, tăng đơn điệu trong ngày ─── */

export async function nextId () {
  await ensureRepo()
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  const prefix = `mem_${day}_`
  let max = 0
  for (const dir of [RECORDS, TRASH]) {
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (f.startsWith(prefix)) {
        const n = Number(f.slice(prefix.length, prefix.length + 4))
        if (Number.isFinite(n) && n > max) max = n
      }
    }
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`
}

export function recordPath (id) { return path.join(RECORDS, `${id}.md`) }

export async function readRecord (id) {
  const p = recordPath(id)
  if (!fs.existsSync(p)) return undefined
  return parseRecord(await fs.promises.readFile(p, 'utf8'), `${id}.md`)
}

export async function listRecords () {
  await ensureRepo()
  const out = []
  for (const f of fs.readdirSync(RECORDS)) {
    if (!f.endsWith('.md')) continue
    try {
      out.push(parseRecord(await fs.promises.readFile(path.join(RECORDS, f), 'utf8'), f))
    } catch (e) {
      // file hỏng không được làm chết cả repo — bỏ qua, memory_rebuild sẽ báo
      out.push({ id: f.replace(/\.md$/, ''), broken: String(e.message) })
    }
  }
  return out
}

/** Ghi nguyên tử: tmp → rename → commit (SPEC §7.2). */
export async function writeRecordAndCommit (rec, commitMessage) {
  if (readOnly) throw new Error('memory đang ở chế độ chỉ-đọc: không ghi record')
  await ensureRepo()
  const p = recordPath(rec.id)
  const tmp = `${p}.tmp`
  await fs.promises.writeFile(tmp, serializeRecord(rec), 'utf8')
  fs.renameSync(tmp, p)
  await git(['add', p])
  await git([...GIT_IDENTITY, 'commit', '-m', commitMessage, '--no-gpg-sign'])
}

export async function deleteRecordFile (id, commitMessage) {
  if (readOnly) throw new Error('memory đang ở chế độ chỉ-đọc: không xoá record')
  const p = recordPath(id)
  if (!fs.existsSync(p)) throw new Error(`không tìm thấy record ${id}`)
  await git(['rm', '-q', p])
  await git([...GIT_IDENTITY, 'commit', '-m', commitMessage, '--no-gpg-sign'])
}

export async function appendOpsFile (file, line) {
  await fs.promises.appendFile(file, line + '\n', 'utf8')
}

/** ─── Digest MEMORY.md — deterministic, ngân sách ký tự (SPEC §6) ─── */

// 13/11/2026 — anh Minh yêu cầu digest dài hơn cho trợ lý dùng: 4.500 → 14.000 ký tự.
// Chỉnh được không cần sửa code: memory.config.json {"digest":{"budget":N}} hoặc
// biến môi trường DSH_MEMORY_DIGEST_BUDGET=N (kẹp trong 2.000–40.000).
export const DIGEST_BUDGET_DEFAULT = 14000
export const DIGEST_BUDGET_MIN = 2000
export const DIGEST_BUDGET_MAX = 40000

function digestBudget () {
  try {
    const n = Number(loadSettings().digest?.budget)
    if (Number.isFinite(n) && n > 0) {
      return Math.min(DIGEST_BUDGET_MAX, Math.max(DIGEST_BUDGET_MIN, Math.floor(n)))
    }
  } catch {}
  return DIGEST_BUDGET_DEFAULT
}

// FORK local (18/10): gộp theo NHÓM thay vì mỗi scope một mục. Trước đây 23 mục
// ("## Kiến thức: zalo", "## Kiến thức: dsh", …) ăn ~25 ký tự tiêu đề mỗi mục và
// sàn (mỗi mục 1 dòng) đã 6.378 ký tự ⇒ 4.500 không bao giờ đủ, cuối digest bị
// cắt GIỮA CÂU. Nay: 5 nhóm, xếp dòng theo ưu tiên (ghim → confidence → mới),
// chỉ nhận dòng VỪA ngân sách, phần dư ghi rõ số lượng thay vì cắt ngang chữ.
const GROUPS = [
  { match: /^self$/, title: 'Về bạn', top: 16, quota: 0.30 },
  { match: /^person\//, title: 'Người', top: 10, quota: 0.12 },
  { match: /^project\//, title: 'Dự án', top: 22, quota: 0.26 },
  { match: /^life\//, title: 'Đời sống', top: 12, quota: 0.12 },
  { match: /^knowledge\//, title: 'Kiến thức', top: 22, quota: 0.20 },
]

/**
 * Quota theo nhóm (4/11, học từ auto-memory allocateTier0QuotaPre): ngân sách 4.500
 * ký tự trước đây chia theo thứ tự nhóm, nên "Dự án" 12 dòng có thể ăn gần hết và
 * "Kiến thức" đói. Nay mỗi nhóm có trần riêng; phần nhóm không dùng hết được dồn
 * lại cho các nhóm còn dòng chưa hiện (không bỏ phí ngân sách).
 */
export function renderDigest (records) {
  const CHAR_BUDGET = digestBudget()
  const active = records.filter((r) => !r.broken && r.status === 'active')
  const header = '# MEMORY — digest\n> Sinh tự động từ records/; mỗi dòng là một record (nguồn + confidence trong file gốc).\n\n'
  const sections = []
  for (const g of GROUPS) {
    const items = active.filter((r) => g.match.test(r.scope))
    if (items.length === 0) continue
    items.sort((a, b) =>
      (b.pinned - a.pinned) ||
      (b.confidence - a.confidence) ||
      String(b.observed_at ?? '').localeCompare(String(a.observed_at ?? '')))
    sections.push({ title: g.title, items: items.slice(0, g.top), total: items.length, quota: g.quota })
  }
  // Hai lượt: (1) mỗi nhóm trong trần quota của mình; (2) dồn ngân sách THỪA cho
  // các nhóm còn dòng chưa hiện, theo thứ tự nhóm. Ngân sách tính trên độ dài thật
  // của khối đã dựng, nên không bao giờ vượt CHAR_BUDGET.
  const chosen = new Map(sections.map((s) => [s.title, []]))
  const lineOf = (r) => `- ${r.statement} (${r.confidence}${r.pinned ? ' ⭐' : ''})`
  const blockLen = () => sections.reduce((n, s) => {
    const got = chosen.get(s.title)
    return got.length === 0 ? n : n + `## ${s.title}\n`.length + got.reduce((m, l) => m + l.length + 1, 0) + 1
  }, 0)
  const cursor = new Map(sections.map((s) => [s.title, 0])) // đã nhận tới đâu trong items

  // lượt 1 — trần quota
  for (const section of sections) {
    const cap = Math.floor(CHAR_BUDGET * section.quota)
    let usedHere = 0
    for (const r of section.items) {
      const line = lineOf(r)
      if (usedHere + line.length + 1 > cap) break
      chosen.get(section.title).push(line)
      usedHere += line.length + 1
      cursor.set(section.title, cursor.get(section.title) + 1)
    }
  }
  // lượt 2 — dồn phần thừa
  let progressed = true
  while (progressed) {
    progressed = false
    for (const section of sections) {
      const at = cursor.get(section.title)
      if (at >= section.items.length) continue
      const line = lineOf(section.items[at])
      const after = blockLen() + line.length + 1
      if (after > CHAR_BUDGET) continue
      chosen.get(section.title).push(line)
      cursor.set(section.title, at + 1)
      progressed = true
    }
  }
  let body = ''
  for (const section of sections) {
    const got = chosen.get(section.title)
    if (got.length === 0) continue
    body += `## ${section.title}\n` + got.join('\n') + '\n\n'
  }
  const shown = (body.match(/^- /gm) ?? []).length
  const totalActive = sections.reduce((n, s) => n + s.total, 0)
  const skipped = totalActive - shown
  const overflowNote = skipped > 0
    ? `> ${skipped} record không nằm trong digest (ngân sách ${CHAR_BUDGET} ký tự, đang hiện ${shown}) — dùng memory_search để tìm.`
    : ''
  return `${header}${body.trimEnd()}${overflowNote === '' ? '' : `\n\n${overflowNote}`}\n`
}

export async function regenerateDigest (records) {
  await ensureRepo()
  const text = renderDigest(records)
  await fs.promises.writeFile(MEMORY_MD, text, 'utf8')
  await git(['add', 'MEMORY.md'])
  const changed = (await git(['status', '--porcelain'])).trim() !== ''
  if (changed) {
    await git([...GIT_IDENTITY, 'commit', '-m', `digest: regenerate (${records.filter((r) => !r.broken).length} records)`, '--no-gpg-sign'])
  }
}

export function readDigest () {
  try { return fs.readFileSync(MEMORY_MD, 'utf8') } catch { return null }
}
