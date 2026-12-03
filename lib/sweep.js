/**
 * dsh-memory/lib/sweep.js — dọn bộ nhớ tự động (CHÍNH SÁCH DỌN, anh chốt 20/10).
 *
 * Ba nguyên tắc, đọc AGENTS.md mục 6 "CHÍNH SÁCH DỌN BỘ NHỚ" trước khi sửa file này:
 *
 *   1. Dọn là việc của agent — gộp trùng, đem rác vào nháp, xoá rác kỹ thuật — KHÔNG hỏi.
 *      "Nháp" ở đây là .trash/ trong repo git: dù xoá phím khỏi records/ thì nội dung vẫn
 *      nằm trong lịch sử git, nên ĐẢO NGƯỢC ĐƯỢC. Đó là lý do không cần cổng duyệt cho dọn.
 *   2. Ký ức về con người (preference / relationship / commitment và mọi scope life|person)
 *      KHÔNG BAO GIỜ bị xoá thật. Chỉ gộp hoặc đem nháp.
 *   3. Hàng chờ pending_review phải luôn ~0. Thay vào đó agent BÁO CÁO một câu.
 *
 * Mọi hành động ghi vào memory/<SWEEP_LOG> để tra lại được khi chủ máy thắc mắc.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  REPO, RECORDS, TRASH, DELETED_LOG, readRecord, writeRecordAndCommit, git
} from './store.js'

/** Ngân sách của log dọn dẹp — chỉ để tra cứu, nên cắt bớt dòng cũ thay vì phình mãi. */
const MAX_LOG_LINES = 500
const DRAFT_DAYS = 30

export function sweepLogPath () { return path.join(REPO, 'dọn-dẹp.log') }

/** Loại "ký ức con người" — xem nguyên tắc số 2 ở đầu file. */
export function isHumanMemory (rec) {
  if (!rec) return false
  const scope = String(rec.scope ?? '')
  if (/^(life|person)\//.test(scope)) return true
  return ['preference', 'relationship', 'commitment'].includes(rec.type)
}

/**
 * Gộp dàn cặp trùng: giữ bản có confidence cao hơn (bằng nhau thì bản mới hơn),
 * bản kia sang status `superseded` + trỏ `superseded_by` — KHÔNG xoá file, để tra lại.
 *
 * Cố ý KHÔNG động vào cặp có bất kỳ bên nào là ký ức con người: gộp hai preference
 * thành một câu văn do máy viết là cách nhanh nhất để mất sắc thái. Cặp loại đó vẫn
 * lên báo cáo để agent tự đọc và tự viết bản gộp tử tế (memory_propose_supersede),
 * nhưng ở đây không có đường tự động.
 *
 * @param {Array<{a:{id:string}, b:{id:string}, similarity:number}>} pairs từ indexer.overlapPairs()
 */
export async function sweepDuplicates (pairs) {
  const merged = []
  const skipped = []
  for (const pair of pairs) {
    const ra = await readRecord(pair.a.id)
    const rb = await readRecord(pair.b.id)
    if (ra === undefined || rb === undefined) continue
    if (ra.status !== 'active' || rb.status !== 'active') continue
    if (ra.pinned || rb.pinned) { skipped.push({ ...pair, why: 'có bản ghim' }); continue }
    if (isHumanMemory(ra) || isHumanMemory(rb)) { skipped.push({ ...pair, why: 'ký ức con người' }); continue }

    const ta = Date.parse(ra.observed_at ?? '') || 0
    const tb = Date.parse(rb.observed_at ?? '') || 0
    const confA = typeof ra.confidence === 'number' ? ra.confidence : 0.5
    const confB = typeof rb.confidence === 'number' ? rb.confidence : 0.5
    const keepA = confA > confB || (confA === confB && ta >= tb)
    const keep = keepA ? ra : rb
    const drop = keepA ? rb : ra

    drop.status = 'superseded'
    // `superseded_by` là trường VÔ HƯỚNG (store.js serialize dạng scalar) — gán mảng là hỏng file.
    drop.superseded_by = keep.id
    await writeRecordAndCommit(drop, `mem: sweep gop ${drop.id} -> ${keep.id} (trung ${pair.similarity})`)
    merged.push({
      kept: keep.id, merged: drop.id, similarity: pair.similarity,
      statement: drop.statement
    })
  }
  return { merged, skipped }
}

/** Ghi trạng thái của record vào .trash/<id>.md (đảo ngược: mv lại + đổi status). */
async function moveToTrash (rec, why) {
  await fs.promises.mkdir(TRASH, { recursive: true })
  const target = path.join(TRASH, `${rec.id}.md`)
  const body = JSON.stringify({ id: rec.id, why, at: new Date().toISOString(), record: rec }, null, 2)
  await fs.promises.writeFile(target, body, 'utf8')
  const src = path.join(RECORDS, `${rec.id}.md`)
  // `git rm` trên file CÓ TRACK mới chạy được; nếu records/<id>.md chưa track (đầu đời repo)
  // thì chỉ xoá bằng fs. `.trash/` không được git theo dõi nên KHÔNG `git add` file nháp —
  // nó là vùng chờ 30 ngày, cố ý không đưa vào git (xem purgeTrash).
  try {
    await git(['rm', '-q', '--ignore-unmatch', src])
  } catch {
    await fs.promises.unlink(src).catch(() => {})
  }
  return target
}

/**
 * Đem record rác kỹ thuật đã quá hạn vào nháp (30 ngày).
 * Chỉ nhận record mà caller đã XÁC ĐỊNH là rác kỹ thuật — hàm này tự kiểm lại lần nữa
 * để không bao giờ xoá nhầm ký ức con người dù caller truyền sai.
 */
export async function sweepStale (ids, why = 'quá hạn dùng') {
  const moved = []
  for (const id of ids) {
    const rec = await readRecord(id)
    if (rec === undefined || rec.status === 'superseded' || rec.status === 'archived') continue
    if (rec.pinned || isHumanMemory(rec)) continue
    await moveToTrash(rec, why)
    await git(['-c', 'user.name=dsh-memory', '-c', 'user.email=memory@dsh.local',
      'commit', '-m', `mem: sweep nhap ${id} (${why})`, '--no-gpg-sign'])
    moved.push({ id, statement: rec.statement })
  }
  return moved
}

/**
 * Xoá cứng những gì đã nằm trong nháp quá DRAFT_DAYS ngày.
 *
 * `.trash/` là thư mục KHÔNG được git theo dõi (kiểm 20/10: `git ls-files .trash` rỗng),
 * nên `git rm` trên nó fail. Cách đúng: xoá bằng fs rồi commit phần còn lại — nội dung
 * file vẫn nằm trong lịch sử git nếu nó từng được add (trường hợp bình thường: không).
 * Vì vậy nháp là "xoá mềm 30 ngày": file biến mất, và danh tính record được ghi vào
 * deleted.log để tra lại được ai đã bị xoá.
 */
export async function purgeTrash (now = Date.now()) {
  let files = []
  try { files = await fs.promises.readdir(TRASH) } catch { return [] }
  const purged = []
  for (const f of files) {
    if (!f.endsWith('.md')) continue
    const p = path.join(TRASH, f)
    let entry
    try { entry = JSON.parse(await fs.promises.readFile(p, 'utf8')) } catch { continue }
    const at = Date.parse(entry.at ?? '') || 0
    if (now - at < DRAFT_DAYS * 86400000) continue
    await fs.promises.unlink(p).catch(() => {})
    try {
      const line = `${new Date().toISOString()} ${entry.id} ${String(entry.record?.statement ?? '').slice(0, 120)}`
      await fs.promises.appendFile(DELETED_LOG, line + '\n', 'utf8')
      await git(['add', DELETED_LOG])
      await git(['-c', 'user.name=dsh-memory', '-c', 'user.email=memory@dsh.local',
        'commit', '-m', `mem: sweep xoa ${entry.id} (nhap qua ${DRAFT_DAYS} ngay)`, '--no-gpg-sign']).catch(() => {})
    } catch { /* log hỏng không được làm hỏng việc xoá */ }
    purged.push({ id: entry.id, statement: String(entry.record?.statement ?? '').slice(0, 120) })
  }
  return purged
}

/** Ghi nhật ký dọn dẹp — cắt bớt dòng cũ khi vượt ngân sách. */
export async function appendSweepLog (rows) {
  if (rows.length === 0) return
  const p = sweepLogPath()
  try {
    let lines = []
    try { lines = (await fs.promises.readFile(p, 'utf8')).split('\n').filter(Boolean) } catch { /* chưa có */ }
    lines.push(...rows)
    if (lines.length > MAX_LOG_LINES) lines = lines.slice(-MAX_LOG_LINES)
    await fs.promises.writeFile(p, lines.join('\n') + '\n', 'utf8')
  } catch { /* log là phụ trợ */ }
}

/**
 * Một câu tổng kết cho chủ máy — chỉ trả khi CÓ việc đáng nói.
 * `expired`/`superseded` (12/11, UPGRADE-DESIGN §7.3): kết quả autoSupersedeStale
 * bên tools.js — hết hạn tự nhiên + thay thế bản cũ có bản thay thế RÕ. Mặc định
 * rỗng nên mọi caller cũ không đổi hành vi.
 */
export function summarizeSweep ({ merged = [], drafted = [], purged = [], skipped = [], expired = [], superseded = [] }) {
  const parts = []
  if (merged.length > 0) parts.push(`gộp ${merged.length} cặp trùng`)
  if (expired.length > 0) parts.push(`hết hạn ${expired.length} record`)
  if (superseded.length > 0) parts.push(`thay thế ${superseded.length} bản cũ`)
  if (drafted.length > 0) parts.push(`đem nháp ${drafted.length} record cũ`)
  if (purged.length > 0) parts.push(`xoá ${purged.length} đã quá hạn nháp`)
  if (parts.length === 0) {
    return skipped.length > 0
      ? `Không có gì đáng dọn (${skipped.length} cặp trùng nhưng là ký ức con người — giữ nguyên).`
      : null
  }
  return `${parts.join(', ')}.`
}
