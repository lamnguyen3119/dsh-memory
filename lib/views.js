/**
 * dsh-memory/lib/views.js — views GENERATED từ records/ (SPEC §4.5, §8 GĐ2).
 *
 * - people/<slug>.md, projects/<slug>.md, life/<chủ-đề>.md, knowledge/<slug>.md:
 *   hồ sơ theo scope. timeline/<tháng>.md: dòng thời gian. insights/<tháng>.md.
 * - Chỉ ghi khi NỘI DUNG đổi (không commit rỗng mỗi đêm); file scope mất record
 *   thì xoá; xoá sạch khi scope không còn record active nào.
 * - Đầu mỗi file ghi rõ: sinh tự động, nguồn thật ở records/.
 */
import fs from 'node:fs'
import path from 'node:path'
import { REPO, git, gitCommit } from './store.js'

const HEADER = '> SINH TỰ ĐỘNG từ records/ (memory_consolidate) — đừng sửa tay; nguồn thật là records/<id>.md\n\n'

function line (r) {
  const mark = r.status === 'active' ? '' : ` [${r.status}]`
  const pin = r.pinned ? ' ⭐' : ''
  return `- **${r.statement}** (${r.confidence}${pin}) — ${r.id}${mark}`
}

/** Insight phải truy vết được cơ sở (SPEC §4.4b): ghi rõ các id nguồn insight_from. */
function insightLine (r) {
  const srcs = (Array.isArray(r.links) ? r.links : [])
    .filter((l) => l?.kind === 'insight_from' && l.to)
    .map((l) => l.to)
  return line(r) + (srcs.length > 0 ? ` ← suy từ: ${srcs.join(', ')}` : ' ← (chưa ghi nguồn — cần memory_link insight_from)')
}

function monthOf (r) {
  const d = new Date(r.observed_at ?? Date.now())
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

/** Ghi 1 file nếu đổi; trả true nếu có thay đổi trên đĩa. */
function writeFileIfChanged (file, text) {
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  if (old === text) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  return true
}

const SCOPE_DIRS = { person: 'people', project: 'projects', life: 'life', knowledge: 'knowledge' }

/**
 * Sinh toàn bộ views từ danh sách record. Trả { changed, files }.
 * Người gọi chịu trách nhiệm commit (git add + 1 commit "views: regenerate").
 */
export function renderViews (records) {
  const usable = records.filter((r) => !r.broken)
  const changed = []
  const written = new Set()

  // 1. hồ sơ theo scope
  for (const [prefix, dir] of Object.entries(SCOPE_DIRS)) {
    const groups = new Map()
    for (const r of usable) {
      if (!r.scope?.startsWith(prefix + '/')) continue
      const slug = r.scope.slice(prefix.length + 1)
      if (!groups.has(slug)) groups.set(slug, [])
      groups.get(slug).push(r)
    }
    const dirPath = path.join(REPO, dir)
    for (const [slug, list] of groups) {
      const sorted = list.sort((a, b) => (b.confidence - a.confidence))
      const file = path.join(dirPath, `${slug}.md`)
      const text = `# ${prefix === 'person' ? 'Người' : prefix === 'project' ? 'Dự án' : prefix === 'life' ? 'Đời sống' : 'Kiến thức'}: ${slug}\n\n` +
        HEADER + sorted.map(line).join('\n') + '\n'
      if (writeFileIfChanged(file, text)) changed.push(`${dir}/${slug}.md`)
      written.add(file)
    }
    // xoá file scope không còn record
    if (fs.existsSync(dirPath)) {
      for (const f of fs.readdirSync(dirPath)) {
        if (f.endsWith('.md') && !written.has(path.join(dirPath, f))) {
          fs.unlinkSync(path.join(dirPath, f))
          changed.push(`${dir}/${f} (xoá — scope trống)`)
        }
      }
    }
  }

  // 2. timeline theo tháng
  const months = new Map()
  for (const r of usable) {
    const m = monthOf(r)
    if (!months.has(m)) months.set(m, [])
    months.get(m).push(r)
  }
  for (const [m, list] of months) {
    const sorted = list.sort((a, b) => String(a.observed_at ?? '').localeCompare(String(b.observed_at ?? '')))
    const file = path.join(REPO, 'timeline', `${m}.md`)
    const text = `# Dòng thời gian ${m}\n\n` + HEADER + sorted.map(line).join('\n') + '\n'
    if (writeFileIfChanged(file, text)) changed.push(`timeline/${m}.md`)
    written.add(file)
  }

  // 3. insights (luôn ghi rõ là phỏng đoán)
  const insights = usable.filter((r) => r.type === 'insight')
  const insightMonths = new Map()
  for (const r of insights) {
    const m = monthOf(r)
    if (!insightMonths.has(m)) insightMonths.set(m, [])
    insightMonths.get(m).push(r)
  }
  for (const [m, list] of insightMonths) {
    const file = path.join(REPO, 'insights', `${m}.md`)
    const text = `# Suy luận ${m} — PHỎNG ĐOÁN, đối chiếu trước khi dùng\n\n` + HEADER +
      list.map((r) => insightLine(r) + ` — nguồn gốc: ${r.source?.ref ?? '?'}`).join('\n') + '\n'
    if (writeFileIfChanged(file, text)) changed.push(`insights/${m}.md`)
    written.add(file)
  }

  return { changed, files: written.size }
}

/** Sinh views + commit nếu có thay đổi. Trả số file đổi. */
export async function writeViewsAndCommit (records) {
  const { changed } = renderViews(records)
  // -A không kèm pathspec: tránh "pathspec did not match" khi một nhóm views chưa tồn tại.
  // Luôn add + soi status (kể cả changed=0) để hốt file views còn vương vất chưa
  // commit từ lần chạy bị gián đoạn — an toàn vì consolidate giữ mutex.
  await git(['add', '-A'])
  const staged = (await git(['status', '--porcelain'])).trim()
  if (staged !== '') {
    await gitCommit(`views: regenerate (${changed.length} file đổi)`)
    return { changed: Math.max(changed.length, staged.split('\n').length) }
  }
  return { changed: changed.length }
}
