/**
 * dsh-memory/lib/outbox.js — nhập hàng capture từ outbox của thiết bị client (SPEC §7.3).
 *
 * Luồng: laptop chat → tool memory_outbox (trong dsh-session-sync fork) nối dòng JSON
 * vào <repo sync>/memory-outbox/pending.jsonl → theo nhịp push lên hub → VPS pull về →
 * hàm này đọc, gọi capture với proposed:true (record vào pending_review) → ghi sổ
 * ingested-outbox.json (record nào đã nhập) để không nhập lặp.
 *
 * VPS vẫn là người ghi DUY NHẤT vào memory repo (P2) — laptop chỉ xếp hàng.
 * File sổ nằm trong memory repo (SPEC §7.3 vẽ vậy) → commit theo quy ước §4.6.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { REPO, runExclusive, gitCommit } from './store.js'

const DSH_HOME = path.join(os.homedir(), '.dsh')

/** Repo sync của dsh-session-sync (mặc định $DSH_HOME/dsh-session-sync/repo). */
export const SYNC_REPO = process.env.DSH_SYNC_REPO ?? path.join(DSH_HOME, 'dsh-session-sync', 'repo')
export const PENDING_FILE = path.join(SYNC_REPO, 'memory-outbox', 'pending.jsonl')
export const INGESTED_FILE = path.join(REPO, 'ingested-outbox.json')

async function readIngested () {
  try {
    const parsed = JSON.parse(await fs.readFile(INGESTED_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Đọc hàng đang chờ (không gọi capture) — dùng để xem trạng thái. */
export async function peekOutbox () {
  let text
  try {
    text = await fs.readFile(PENDING_FILE, 'utf8')
  } catch {
    return { available: false, queue: 0, fresh: 0, broken: 0, ingested: Object.keys(await readIngested()).length }
  }
  let queue = 0
  let broken = 0
  const lines = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      const parsed = JSON.parse(line)
      queue += 1
      lines.push(parsed)
    } catch {
      broken += 1
    }
  }
  const ingested = await readIngested()
  const fresh = lines.filter(l => typeof l.id === 'string' && l.id !== '' && typeof l.statement === 'string' && ingested[l.id] === undefined).length
  return { available: true, queue, fresh, broken, ingested: Object.keys(ingested).length }
}

/**
 * Nhập mọi dòng outbox chưa xử lý thành record pending_review.
 * @param {object} deps - {capture} — hàm capture của createMemoryTools.
 * @returns {Promise<object>} báo cáo nhập.
 */
export async function ingestOutboxQueue (deps) {
  const capture = deps?.capture
  if (typeof capture !== 'function') throw new Error('ingestOutboxQueue cần capture')
  let text
  try {
    text = await fs.readFile(PENDING_FILE, 'utf8')
  } catch {
    return { ok: true, available: false, ingested: [], note: 'chưa có file outbox (chưa thiết bị nào xếp hàng, hoặc VPS chưa pull lần nào)' }
  }
  let broken = 0
  const lines = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      lines.push(JSON.parse(line))
    } catch {
      broken += 1
    }
  }
  const ingested = await readIngested()
  const fresh = lines.filter(l => typeof l.id === 'string' && l.id !== '' && typeof l.statement === 'string' && l.statement.trim() !== '' && ingested[l.id] === undefined)
  if (fresh.length === 0) {
    return { ok: true, available: true, ingested: [], queue: lines.length, broken, note: 'không có dòng mới cần nhập' }
  }
  const res = await capture({
    statements: fresh.map(l => ({
      statement: String(l.statement).slice(0, 600),
      type: l.type,
      scope: l.scope,
      confidence: l.confidence,
      tags: l.tags,
      // proposed: true → pending_review; chỉ người dùng duyệt mới thành active.
      proposed: true,
      source_hint: [l.source_hint, `[outbox ${l.device ?? 'không rõ thiết bị'} · ${l.at ?? ''}]`]
        .filter(part => typeof part === 'string' && part !== '')
        .join(' ')
        .slice(0, 500),
    })),
  })
  const pairs = []
  res.created.forEach((rec, i) => {
    const src = fresh[i]
    if (src) pairs.push({ outbox: src.id, record: rec.id, device: src.device ?? null, statement: String(src.statement).slice(0, 80) })
  })
  await runExclusive(async () => {
    const map = await readIngested()
    for (const pair of pairs) map[pair.outbox] = { record: pair.record, at: new Date().toISOString(), device: pair.device }
    await fs.writeFile(INGESTED_FILE, JSON.stringify(map, null, 2) + '\n')
    await gitCommit(`mem: outbox ingest ${pairs.length} → pending_review`)
  })
  return { ok: true, available: true, ingested: pairs, failed: res.failed, queue: lines.length, broken, note: `${pairs.length} dòng vào hàng chờ duyệt` }
}
