/**
 * dsh-memory/lib/autocap.js — GĐ C: AUTO-CAPTURE từ session event (UPGRADE-DESIGN §1).
 *
 * Bù lỗ hổng "em quên gọi memory_capture là mất": nghe hội thoại, gắn cờ lượt có tín
 * hiệu ký ức bền, chưng cất (distill) thành record ACTIVE trong consolidation đêm.
 *
 * Ba tầng, đúng ràng buộc của anh:
 *  1. `session/event` (emit, payload (session, event)) → đệm user/message +
 *     assistant/message theo session, ring buffer BOUNDED, chỉ text, bỏ tool noise.
 *  2. `agent/turn-stopping` (SERIAL — listener phải NHANH, không LLM/không I/O nặng):
 *     heuristic regex tiếng Việt + không dấu gắn cờ "lượt có tín hiệu ký ức bền".
 *     Có cờ → append nội dung lượt vào file bền `storages/memory-ops/autocap-candidates.json`
 *     (JSONL — mỗi dòng một candidate, append thật, sống sót restart). File bị giới hạn
 *     kích thước; readOnly thì vẫn đệm nhưng KHÔNG ghi file.
 *  3. `distillAutocap()` — gọi trong consolidation đêm (KHÔNG cron mới): đọc candidates
 *     → 1 LLM call model rẻ (tái dụng pickReasonRoute + llmText của GĐ A) → fact cấu
 *     trúc → dedup (trùng statement + cosine ≥0.87) → ghi qua impl.capture với
 *     proposed:false / ACTIVE, source "auto-capture", confidence anh nói rõ=0.5 /
 *     máy suy luận=0.3. Xong dọn candidates đã xử lý; LLM lỗi thì giữ, đêm sau thử lại.
 *
 * Ranh giới với plugin reflection tương lai: chỉ rút SỰ KIỆN đời sống/dự án/con người
 * (declarative); KHÔNG rút quy trình làm việc (procedural) — prompt + code cùng chặn.
 *
 * Event đã xác minh trong core DSH 0.2.1 (11/11):
 *  - session/event: dsh-session/lib/index.js ~1589 (commit → invokeContainedSessionObservers,
 *    payload [session, event]); mẫu listener thật: dsh-workspace-changes ~1055 và
 *    plugin link dsh-session-sync-lynn/index.mjs ~982 (đang chạy trên máy này).
 *  - agent/turn-stopping: dsh-agent-loop/lib/index.js ~1001 (dispatch.serial), payload
 *    {turn, signal, agent} — `agent` do agentEvents ghép (dsh-agent/lib/index.js ~242).
 *  - user/message: event.data LÀ message {role, source:{kind}, content:[blocks]};
 *    chat thật source.kind='user-rpc', context tiêm vào là 'runtime-context' (bỏ).
 *  - assistant/message: event.data.message mới là message.
 *
 * 0 import ngoài — chỉ builtin Node + service truyền qua deps.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { OPS, isReadOnly, listRecords, TYPES } from './store.js'
import { fold } from './fold.js'
import { pickReasonRoute, pickReasonRoutes, llmText, makeRouteLogger } from './llm.js'

/** File candidates BỀN (JSONL: mỗi dòng 1 object). Nằm ở storages/memory-ops như các sổ vận hành khác. */
export const CANDIDATES_FILE = path.join(OPS, 'autocap-candidates.json')
export const MAX_CAND_BYTES = 256 * 1024 // trần kích thước file — vượt thì cắt dòng cũ nhất
export const MAX_CANDS = 200 // trần số candidate chờ distill
const MAX_CAND_MSGS = 14 // số message tối đa giữ mỗi lượt
const CAND_TEXT = 1200 // cắt text mỗi message khi ghi candidate
const DISTILL_BATCH = 12 // số candidate xử lý mỗi đêm (phần dư để đêm sau)
const MAX_TRIES = 3 // candidate lỗi LLM/parse quá số lần này thì bỏ (tránh kẹt vĩnh viễn)

// Ring buffer hội thoại — bounded để không phình (design §6).
const MAX_SESSIONS = 24
const MAX_MSGS_PER_SESSION = 48
const MAX_TEXT_PER_MSG = 1500

/** Ngưỡng cosine chặn trùng — đúng ngưỡng sweep đang đo thật (tools.js SWEEP_THRESHOLD). */
const DEDUP_COSINE = 0.87

/**
 * Heuristic "tín hiệu ký ức bền" — regex tiếng Việt CÓ DẤU + KHÔNG DẤU.
 * Chỉ dùng ở listener turn-stopping (serial) nên phải rẻ: không LLM, không I/O.
 * Boundary Unicode (lookaround \p{L}\p{N}) vì \b của JS chỉ hiểu ASCII — "vợ", "từ"
 * kết thúc bằng nguyên âm dấu sẽ trượt \b.
 */
function wordRe (words) {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join('|')})(?![\\p{L}\\p{N}_])`, 'iu')
}

const DURABLE_RES = [
  // sở thích
  wordRe(['không thích', 'khong thich', 'chẳng thích', 'chang thich', 'không ưa', 'khong ua', 'thích', 'thich', 'ghét', 'ghet', 'khoái', 'khoai', 'ưng', 'ung', 'mê', 'me', 'ưa', 'ua']),
  // quyết định / chốt
  wordRe(['quyết định', 'quyet dinh', 'chốt', 'chot', 'từ nay', 'tu nay', 'từ giờ', 'tu gio', 'kể từ', 'ke tu', 'đồng ý', 'dong y', 'nhất trí', 'nhat tri', 'thống nhất', 'thong nhat', 'không dùng', 'khong dung', 'chuyển sang', 'chuyen sang']),
  // cam kết / nhắc nhớ / hạn
  wordRe(['cam kết', 'cam ket', 'đừng quên', 'dung quen', 'nhớ nhé', 'nho nhe', 'nhớ cái này', 'nho cai nay', 'nhớ giùm', 'nho gium', 'nhớ giúp', 'nho giup', 'ghi nhớ', 'ghi nho', 'hứa', 'hua', 'remember', 'deadline', 'hạn chót', 'han chot', 'trước ngày', 'truoc ngay']),
  // danh tính / quan hệ người
  wordRe(['tên là', 'ten la', 'tôi tên', 'toi ten', 'tên tôi', 'ten toi', 'tên anh', 'ten anh', 'sinh năm', 'sinh nam', 'sinh sống', 'sinh song', 'quê quán', 'que quan', 'quê ở', 'que o', 'vợ', 'vo', 'chồng', 'chong', 'con trai', 'con gái', 'con gai', 'ba má', 'ba ma', 'bố mẹ', 'bo me', 'bạn gái', 'ban gai', 'bạn trai', 'ban trai', 'hôn thê', 'hon the', 'hôn phu', 'hon phu']),
  // dự án / công việc bền
  wordRe(['dự án', 'du an', 'project', 'công ty', 'cong ty', 'Acme', 'đồng nghiệp', 'dong nghiep', 'sếp', 'sep', 'chức vụ', 'chuc vu', 'bổ nhiệm', 'bo nhiem', 'thăng chức', 'thang chuc', 'lương', 'luong', 'thưởng', 'thuong', 'hợp đồng', 'hop dong', 'khách hàng', 'khach hang']),
  // mốc đời sống
  wordRe(['sinh nhật', 'sinh nhat', 'đám cưới', 'dam cuoi', 'mua nhà', 'mua nha', 'mua xe', 'chuyển nhà', 'chuyen nha', 'du lịch', 'du lich', 'bệnh viện', 'benh vien', 'nhập viện', 'nhap vien', 'kết hôn', 'ket hon', 'có bầu', 'co bau', 'tốt nghiệp', 'tot nghiep', 'đám tang', 'dam tang', 'giỗ', 'gio'])
]

/** Tên người sau từ xưng hô: "chị Lan", "anh Minh", "bé Bo"… (chữ hoa đầu tên). */
const NAME_RE = /(?<![\p{L}])(chị|chi|anh|cô|co|chú|chu|bác|bac|ông|ong|bà|ba|bé|be|em)\s+[A-ZÀ-Ỹ][\p{L}]+/u

/**
 * Lượt có tín hiệu ký ức bền? Trạng thái nhất thời ("hôm nay mệt", "đói bụng"…)
 * KHÔNG khớp mẫu nào nên tự loại. Hỗn hợp "mệt + từ nay sẽ…" vẫn cờ đúng (cam kết).
 * @param {string} text
 * @returns {boolean}
 */
export function hasDurableSignal (text) {
  const s = String(text ?? '')
  if (s.trim().length < 4) return false
  if (NAME_RE.test(s)) return true
  return DURABLE_RES.some((re) => re.test(s))
}

/** Chỉ giữ block text của message — bỏ tool-use/tool-result/image (tool noise). */
export function extractMessageText (message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const b of content) {
    if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim() !== '') parts.push(b.text)
  }
  return parts.join('\n').trim()
}

/** Chuẩn hoá statement để so trùng: gập dấu + thường + gọn khoảng trắng. */
function normStatement (s) {
  return fold(String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase())
}

/** Prompt distill — CHỈ declarative, KHÔNG quy trình (việc của reflection), bỏ nhất thời. */
export const DISTILL_SYSTEM = [
  'Bạn là tầng chưng cất ký ức dài hạn từ hội thoại. Đọc các lượt hội thoại và rút ra SỰ KIỆN BỀN về con người / đời sống / dự án của người dùng (anh Minh).',
  '- CHỈ rút thông tin declarative: sự thật, sở thích, quyết định, cam kết, mốc đời sống, quan hệ, dự án.',
  '- KHÔNG rút quy trình / thói quen làm việc (việc đó thuộc plugin reflection khác).',
  '- BỎ trạng thái nhất thời (mệt, đói, buồn ngủ, cảm xúc thoáng qua), chuyện phiếm, thao tác kỹ thuật thuần tuý của phiên.',
  '- Mỗi fact MỘT mệnh đề tiếng Việt, ≤600 ký tự, đủ nghĩa đứng một mình; ghi rõ chủ ngữ ("Anh Minh …") khi biết.',
  '- KHÔNG bịa điều không có trong hội thoại. Không có gì bền → trả [].',
  'Trả về DUY NHẤT một mảng JSON, mỗi phần tử đúng dạng:',
  '{"statement": "...", "type": "fact|preference|commitment|relationship|insight", "scope": "self|person/<slug>|project/<slug>|life/<slug>|knowledge/<slug>", "basis": "user|inferred", "turn": <số thứ tự lượt chứa fact>, "tags": ["slug-khong-dau"]}',
  '- basis="user": người dùng nói trực tiếp điều đó; basis="inferred": máy suy luận từ ngữ cảnh.',
  '- Không thêm chữ nào ngoài mảng JSON.'
].join('\n')

/** Tách mảng JSON từ trả lời LLM (khoan dung fence ```json```). Hỏng → throw. */
export function parseDistillFacts (raw) {
  let text = String(raw ?? '').trim()
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start === -1 || end <= start) throw new Error('distill: không tìm thấy mảng JSON trong trả lời LLM')
  let arr
  try { arr = JSON.parse(text.slice(start, end + 1)) } catch (e) {
    throw new Error(`distill: JSON không hợp lệ (${String(e.message ?? e).slice(0, 80)})`)
  }
  if (!Array.isArray(arr)) throw new Error('distill: trả lời không phải mảng')
  return arr.filter((f) => f !== null && typeof f === 'object' && typeof f.statement === 'string')
}

/**
 * Tạo bộ auto-capture. KHÔNG tự gắn listener — caller gọi attach(ctx) (index.js làm
 * việc đó trong apply, có dọn dẹp qua ctx.effect).
 *
 * @param {object} deps
 * @param {() => object} deps.getLlm lấy ctx.llm tại thời điểm gọi (inject 'llm')
 * @param {Function} deps.capture impl.capture(args, exec, internal) — đường ghi DUY NHẤT
 * @param {object} deps.indexer createIndexer (similarTo/vectorOf cho dedup cosine)
 * @param {object} deps.embedClient embed cho dedup cosine (lỗi → lùi về trùng statement)
 * @param {boolean} [deps.enabled=true] knob settings.autocap.enabled
 * @param {'nightly'|'off'} [deps.mode='nightly'] knob settings.autocap.distill
 * @param {Function} [deps.logger]
 */
export function createAutocap (deps) {
  const getLlm = typeof deps?.getLlm === 'function' ? deps.getLlm : () => undefined
  const capture = deps?.capture
  const indexer = deps?.indexer
  const embedClient = deps?.embedClient
  const enabled = deps?.enabled !== false
  const mode = deps?.mode === 'off' ? 'off' : 'nightly'
  const logger = typeof deps?.logger === 'function' ? deps.logger : () => {}
  if (typeof capture !== 'function') throw new Error('createAutocap cần deps.capture')

  /** sessionId → {seq, turnStartSeq, lastStopSeq, msgs:[{seq,role,text}], touched} */
  const buffers = new Map()
  const stats = { flagged: 0, written: 0, skipped_readonly: 0, distills: 0 }
  let recentKeys = null // Set khoá session#turn đã ghi — nạp lười từ file lần đầu
  let distilling = false

  function bufferFor (id) {
    let st = buffers.get(id)
    if (st === undefined) {
      st = { seq: 0, turnStartSeq: null, lastStopSeq: null, msgs: [], touched: Date.now() }
      buffers.set(id, st)
      // LRU: vượt trần session thì bỏ session cũ nhất (bounded, không phình)
      if (buffers.size > MAX_SESSIONS) {
        let oldest = null
        for (const [k, v] of buffers) if (oldest === null || v.touched < buffers.get(oldest).touched) oldest = k
        if (oldest !== null && oldest !== id) buffers.delete(oldest)
      }
    }
    st.touched = Date.now()
    return st
  }

  function pushMsg (id, role, text) {
    const t = String(text ?? '').trim()
    if (t === '') return
    const st = bufferFor(id)
    st.seq += 1
    st.msgs.push({ seq: st.seq, role, text: t.length > MAX_TEXT_PER_MSG ? t.slice(0, MAX_TEXT_PER_MSG) : t })
    if (st.msgs.length > MAX_MSGS_PER_SESSION) st.msgs.splice(0, st.msgs.length - MAX_MSGS_PER_SESSION)
  }

  /** Listener session/event — chỉ đệm, KHÔNG ghi gì ở đây. */
  function onSessionEvent (session, event) {
    if (!enabled) return
    const id = typeof session?.id === 'string' ? session.id : null
    if (id === null) return
    const type = event?.type
    if (type === 'turn/start') {
      bufferFor(id).turnStartSeq = bufferFor(id).seq
      return
    }
    if (type === 'user/message') {
      const msg = event.data // user/message: data CHÍNH LÀ message (đã xác minh core)
      // context tiêm tự động (runtime-context) không phải lời người dùng — bỏ.
      if (msg?.source?.kind === 'runtime-context') return
      pushMsg(id, 'user', extractMessageText(msg))
      return
    }
    if (type === 'assistant/message') {
      pushMsg(id, 'assistant', extractMessageText(event.data?.message))
    }
    // còn lại (tool/result, step/*, request/*…): tool noise — bỏ.
  }

  /** ─── Candidates file (JSONL bền) ─── */

  function readCandidates () {
    let text
    try { text = fs.readFileSync(CANDIDATES_FILE, 'utf8') } catch { return [] }
    const out = []
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (t === '') continue
      try {
        const c = JSON.parse(t)
        if (c !== null && typeof c === 'object' && typeof c.id === 'string' && Array.isArray(c.messages)) out.push(c)
      } catch { /* dòng hỏng bỏ qua */ }
    }
    return out
  }

  function writeCandidates (list) {
    try {
      fs.mkdirSync(OPS, { recursive: true })
      const tmp = `${CANDIDATES_FILE}.tmp`
      fs.writeFileSync(tmp, list.map((c) => JSON.stringify(c)).join('\n') + (list.length > 0 ? '\n' : ''), 'utf8')
      fs.renameSync(tmp, CANDIDATES_FILE)
    } catch (e) { logger(`không ghi được candidates: ${String(e.message ?? e)}`) }
  }

  function loadRecentKeys () {
    if (recentKeys !== null) return recentKeys
    recentKeys = new Set()
    for (const c of readCandidates()) recentKeys.add(`${c.session}#${c.turn}`)
    return recentKeys
  }

  /** Append 1 candidate (đồng bộ, NHANH — vài KB). Trần kích thước: vượt thì cắt dòng cũ. */
  function appendCandidate (cand) {
    const keys = loadRecentKeys()
    const key = `${cand.session}#${cand.turn}`
    if (keys.has(key)) return false // lượt này đã ghi rồi (turn-stopping lặp) — bỏ
    const line = JSON.stringify(cand)
    try {
      fs.mkdirSync(OPS, { recursive: true })
      fs.appendFileSync(CANDIDATES_FILE, line + '\n', 'utf8')
      keys.add(key)
      if (keys.size > 1000) {
        // sổ khoá chỉ để chống lặp gần đây — cắt bớt, giữ nửa mới
        const arr = [...keys].slice(-500)
        recentKeys = new Set(arr)
      }
      stats.written += 1
      // Giới hạn kích thước file: vượt trần thì giữ các dòng MỚI nhất vừa trần.
      let size = 0
      try { size = fs.statSync(CANDIDATES_FILE).size } catch { /* vừa ghi xong */ }
      if (size > MAX_CAND_BYTES) {
        const all = readCandidates()
        const kept = []
        let bytes = 0
        for (let i = all.length - 1; i >= 0; i -= 1) {
          const n = JSON.stringify(all[i]).length + 1
          if (bytes + n > MAX_CAND_BYTES || kept.length >= MAX_CANDS) break
          kept.unshift(all[i])
          bytes += n
        }
        writeCandidates(kept)
        recentKeys = new Set(kept.map((c) => `${c.session}#${c.turn}`))
      }
      return true
    } catch (e) {
      logger(`không append được candidate: ${String(e.message ?? e)}`)
      return false
    }
  }

  /** Listener agent/turn-stopping — SERIAL nên toàn bộ đường này ĐỒNG BỘ + nhẹ. */
  function onTurnStopping (payload) {
    if (!enabled) return
    const agent = payload?.agent
    const session = agent?.session
    const id = typeof session?.id === 'string' ? session.id : (typeof agent?.id === 'string' ? agent.id : null)
    if (id === null) return
    const st = buffers.get(id)
    if (st === undefined || st.msgs.length === 0) return
    // from = seq CỦA MESSAGE CUỐI lượt trước (turnStartSeq ghi lại st.seq lúc turn/start,
    // lastStopSeq ghi lại lúc stop) → lượt này là các message seq LỚN HƠN from.
    const from = st.turnStartSeq ?? st.lastStopSeq ?? 0
    const turnMsgs = st.msgs.filter((m) => m.seq > from)
    st.lastStopSeq = st.seq
    st.turnStartSeq = null
    if (turnMsgs.length === 0) return
    const allText = turnMsgs.map((m) => m.text).join('\n')
    if (!hasDurableSignal(allText)) return
    stats.flagged += 1
    // readOnly: vẫn đệm được nhưng KHÔNG ghi (laptop chỉ-đọc — đường ghi là outbox).
    if (isReadOnly()) { stats.skipped_readonly += 1; return }
    const turn = payload?.turn ?? st.lastStopSeq
    appendCandidate({
      id: randomUUID(),
      session: id,
      turn,
      at: new Date().toISOString(),
      tries: 0,
      messages: turnMsgs.slice(-MAX_CAND_MSGS).map((m) => ({ role: m.role, text: m.text.slice(0, CAND_TEXT) }))
    })
  }

  function onDisposed (session) {
    const id = typeof session?.id === 'string' ? session.id : null
    if (id !== null) buffers.delete(id)
  }

  /**
   * Gắn listener vào ctx cordis, CÓ dọn dẹp (ctx.effect): gỡ plugin thì gỡ listener
   * + xoá buffer. Mỗi listener bọc try/catch — không throw làm hỏng host (core vốn
   * đã contained, nhưng plugin tự chắn thêm cho chắc).
   */
  function attach (ctx) {
    if (typeof ctx?.on !== 'function' || typeof ctx?.effect !== 'function') {
      logger('ctx thiếu on/effect — không gắn được listener auto-capture')
      return false
    }
    ctx.effect(() => {
      const offs = []
      const wrap = (name, fn) => {
        try {
          const off = ctx.on(name, (...args) => { try { fn(...args) } catch (e) { logger(`listener ${name}: ${String(e.message ?? e)}`) } })
          if (typeof off === 'function') offs.push(off)
        } catch (e) { logger(`không gắn được ${name}: ${String(e.message ?? e)}`) }
      }
      wrap('session/event', onSessionEvent)
      wrap('agent/turn-stopping', onTurnStopping)
      wrap('session/disposed', onDisposed)
      return () => {
        for (const off of offs) { try { off() } catch { /* đã gỡ */ } }
        buffers.clear()
      }
    }, 'dsh-memory.autocap')
    return true
  }

  /** Tăng tries của các candidate lỗi; quá MAX_TRIES thì bỏ. Trả số đã bỏ. */
  function bumpTries (ids) {
    const set = new Set(ids)
    const all = readCandidates()
    let dropped = 0
    const kept = []
    for (const c of all) {
      if (!set.has(c.id)) { kept.push(c); continue }
      const tries = (Number.isFinite(c.tries) ? c.tries : 0) + 1
      if (tries >= MAX_TRIES) { dropped += 1; continue }
      kept.push({ ...c, tries })
    }
    writeCandidates(kept)
    recentKeys = new Set(kept.map((c) => `${c.session}#${c.turn}`))
    return dropped
  }

  function removeCandidates (ids) {
    const set = new Set(ids)
    const kept = readCandidates().filter((c) => !set.has(c.id))
    writeCandidates(kept)
    recentKeys = new Set(kept.map((c) => `${c.session}#${c.turn}`))
  }

  /**
   * Distill theo lô — GỌI TRONG CONSOLIDATION ĐÊM (không cron mới). Nằm NGOÀI
   * runExclusive của consolidate vì capture tự khoá (gọi trong sẽ deadlock — đúng
   * bài học outbox ingest). readOnly → bỏ qua hoàn toàn, không ghi không LLM.
   */
  async function distillAutocap () {
    if (isReadOnly()) return { ok: true, skipped: 'read-only', candidates: 0, created: [] }
    if (!enabled || mode === 'off') return { ok: true, skipped: 'disabled', candidates: 0, created: [] }
    if (distilling) return { ok: true, skipped: 'đang distill dở', candidates: 0, created: [] }
    const cands = readCandidates()
    if (cands.length === 0) return { ok: true, candidates: 0, created: [] }
    distilling = true
    try {
      const batch = cands.slice(0, DISTILL_BATCH)
      const llm = getLlm()
      if (!llm || typeof llm.prepareCall !== 'function') {
        return { ok: false, error: 'ctx.llm chưa sẵn sàng — distill để đêm sau', candidates: cands.length, created: [] }
      }
      let facts
      try {
        const route = await pickReasonRoutes(llm)
        const transcript = batch.map((c, i) =>
          `### Lượt ${i + 1} (session ${c.session}, ${c.at})\n` +
          c.messages.map((m) => `${m.role === 'user' ? 'NGƯỜI DÙNG' : 'TRỢ LÝ'}: ${m.text}`).join('\n')
        ).join('\n\n')
        const raw = await llmText(llm, route, { note: makeRouteLogger(OPS), system: DISTILL_SYSTEM, user: transcript, maxTokens: 2048, timeoutMs: 90000 })
        facts = parseDistillFacts(raw)
      } catch (e) {
        // LLM/parse lỗi: giữ candidates, đêm sau thử lại; quá MAX_TRIES thì bỏ.
        const dropped = bumpTries(batch.map((c) => c.id))
        return { ok: false, error: String(e.message ?? e), candidates: cands.length, tried: batch.length, dropped_expired: dropped, created: [] }
      }
      stats.distills += 1

      // Dedup TRƯỚC khi ghi: trùng statement (mọi status) + cosine ≥0.87 với index.
      const existing = await listRecords()
      const normSet = new Set(existing.filter((r) => !r.broken).map((r) => normStatement(r.statement)))
      let vecs = null
      if (facts.length > 0 && typeof embedClient?.embed === 'function') {
        try { vecs = await embedClient.embed(facts.map((f) => String(f.statement))) } catch { vecs = null /* offline → chỉ trùng statement */ }
      }
      const created = []
      const duplicates = []
      const dropped = []
      const failed = []
      const byCand = new Map()
      facts.forEach((f, i) => {
        const statement = String(f.statement).replace(/\s+/g, ' ').trim()
        if (statement.length < 8 || statement.length > 600) {
          dropped.push({ statement: statement.slice(0, 80), why: 'độ dài ngoài 8–600' })
          return
        }
        // Ranh giới reflection: quy trình làm việc KHÔNG nhận ở đây.
        if (f.type === 'procedure') {
          dropped.push({ statement: statement.slice(0, 80), why: 'quy trình (việc của reflection)' })
          return
        }
        const type = TYPES.includes(f.type) ? f.type : 'fact'
        const scope = /^(person|project|life|knowledge)\/[^\s/]+$/.test(String(f.scope ?? '')) ? f.scope : 'self'
        // confidence phân tầng cố định: anh nói rõ=0.5, máy suy luận=0.3 (không tin số LLM tự chấm).
        const confidence = f.basis === 'user' ? 0.5 : 0.3
        const tags = Array.isArray(f.tags) ? f.tags.map(String).slice(0, 8) : []
        const key = normStatement(statement)
        if (normSet.has(key)) {
          duplicates.push({ statement: statement.slice(0, 80), why: 'trùng statement' })
          return
        }
        if (vecs !== null && Array.isArray(vecs[i]) && typeof indexer?.similarTo === 'function') {
          const sim = indexer.similarTo(Float64Array.from(vecs[i]), DEDUP_COSINE, { includeInactive: true })
          if (sim.length > 0) {
            duplicates.push({ statement: statement.slice(0, 80), why: `cosine ${sim[0].similarity} với ${sim[0].id}` })
            return
          }
        }
        normSet.add(key) // chặn trùng trong cùng lô
        const turnIdx = Math.min(Math.max((Number(f.turn) || 1) - 1, 0), batch.length - 1)
        const cand = batch[turnIdx]
        if (!byCand.has(cand.id)) byCand.set(cand.id, { cand, statements: [] })
        byCand.get(cand.id).statements.push({
          statement, type, scope, confidence, tags,
          source_hint: `auto-capture từ session ${cand.session} (${cand.at})`.slice(0, 500)
        })
      })
      // Ghi ACTIVE qua impl.capture — proposed:false (anh không duyệt fact, chốt 11/11).
      // capture tự kiểm checkQuality; sourceKind 'auto-capture' qua tham số internal.
      for (const { cand, statements } of byCand.values()) {
        for (let i = 0; i < statements.length; i += 20) {
          try {
            const res = await capture({ statements: statements.slice(i, i + 20) }, null, {
              sourceKind: 'auto-capture',
              ref: `session/${cand.session}`
            })
            created.push(...res.created.map((r) => ({ id: r.id, statement: r.statement, confidence: r.confidence })))
            failed.push(...res.failed)
          } catch (e) {
            failed.push({ statement: '(cả lô)', error: String(e.message ?? e) })
          }
        }
      }
      // Xong xuôi mới dọn candidates đã xử lý (kể cả fact bị loại — đã được xem xét).
      removeCandidates(batch.map((c) => c.id))
      return {
        ok: true,
        candidates: cands.length,
        processed: batch.length,
        created, duplicates, dropped, failed,
        remaining: Math.max(0, cands.length - batch.length),
        degraded_embed: vecs === null && facts.length > 0
      }
    } finally {
      distilling = false
    }
  }

  return {
    attach,
    distillAutocap,
    stats: () => ({ ...stats, buffered_sessions: buffers.size, pending_candidates: readCandidates().length }),
    // bề mặt test nội bộ (không đăng ký tool/route)
    _onSessionEvent: onSessionEvent,
    _onTurnStopping: onTurnStopping
  }
}