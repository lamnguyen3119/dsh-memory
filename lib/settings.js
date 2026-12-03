/**
 * dsh-memory/lib/settings.js — cấu hình plugin từ FILE (không cần schemastery).
 *
 * Lý do không dùng `Config` của cordis: plugin này là `link:` và không có
 * `node_modules` riêng, import `@deepseek-ai/schemastery` sẽ làm hỏng cả plugin
 * (mất toàn bộ tool memory). File cấu hình cũng khớp cách làm của `ws-map.json`
 * trong fork session-sync nên script đồng bộ cấu hình chép được cho cả hai máy.
 *
 * Thứ tự ưu tiên: biến môi trường → `$DSH_HOME/memory.config.json` → mặc định.
 *   DSH_MEMORY_REPO      đường dẫn repo bộ nhớ
 *   DSH_MEMORY_READONLY  "1"/"true" = chế độ chỉ-đọc
 *   {"repoPath": "...", "readOnly": true}
 *
 * GĐ C (11/11) — knob auto-capture (mặc định BẬT, distill trong consolidation đêm):
 *   {"autocap": {"enabled": true, "distill": "nightly"}}
 *   DSH_MEMORY_AUTOCAP=0|false|off        tắt hẳn auto-capture
 *   DSH_MEMORY_AUTOCAP_DISTILL=off        vẫn đệm+gắn cờ nhưng không distill
 * ("nightly" là giá trị duy nhất hiện tại — không đẻ cron mới; distill nằm trong
 *  memory_consolidate. Muốn tươi hơn thì chỉnh sau, không thêm nhịp ở GĐ C.)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CONFIG_FILE = 'memory.config.json'

/** Thư mục DSH của máy này (tôn trọng DSH_HOME như các plugin khác). */
export function dshHome (env = process.env) {
  return env.DSH_HOME !== undefined && env.DSH_HOME !== '' ? env.DSH_HOME : path.join(os.homedir(), '.dsh')
}

export function configPath (env = process.env) {
  return path.join(dshHome(env), CONFIG_FILE)
}

/**
 * Đọc cấu hình. Hỏng/không có file thì dùng mặc định (không bao giờ ném).
 * @param {{env?: NodeJS.ProcessEnv, file?: string}} [options]
 * @returns {{repoPath: string, readOnly: boolean, source: string, autocap: {enabled: boolean, distill: string}}}
 */
export function loadSettings (options = {}) {
  const env = options.env ?? process.env
  const file = options.file ?? configPath(env)
  let repoPath = ''
  let readOnly = false
  let source = 'mặc định'
  let autocapEnabled = true
  let autocapDistill = 'nightly'
  let digestBudget = 14000

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      if (typeof parsed.repoPath === 'string' && parsed.repoPath.trim() !== '') repoPath = parsed.repoPath.trim()
      if (parsed.readOnly === true) readOnly = true
      if (parsed.autocap !== null && typeof parsed.autocap === 'object') {
        if (parsed.autocap.enabled === false) autocapEnabled = false
        if (parsed.autocap.distill === 'off') autocapDistill = 'off'
      }
      if (parsed.digest !== null && typeof parsed.digest === 'object' && Number.isFinite(parsed.digest.budget)) {
        digestBudget = Math.floor(parsed.digest.budget)
      }
      source = file
    }
  } catch {
    // không có file / JSON hỏng → mặc định
  }

  if (typeof env.DSH_MEMORY_REPO === 'string' && env.DSH_MEMORY_REPO.trim() !== '') {
    repoPath = env.DSH_MEMORY_REPO.trim()
    source = 'DSH_MEMORY_REPO'
  }
  if (/^(1|true|yes|on)$/iu.test(String(env.DSH_MEMORY_READONLY ?? ''))) {
    readOnly = true
    source = source === 'mặc định' ? 'DSH_MEMORY_READONLY' : `${source} + DSH_MEMORY_READONLY`
  }
  if (/^(0|false|no|off)$/iu.test(String(env.DSH_MEMORY_AUTOCAP ?? ''))) {
    autocapEnabled = false
    source = source === 'mặc định' ? 'DSH_MEMORY_AUTOCAP' : `${source} + DSH_MEMORY_AUTOCAP`
  }
  if (String(env.DSH_MEMORY_AUTOCAP_DISTILL ?? '').toLowerCase() === 'off') {
    autocapDistill = 'off'
    source = source === 'mặc định' ? 'DSH_MEMORY_AUTOCAP_DISTILL' : `${source} + DSH_MEMORY_AUTOCAP_DISTILL`
  }
  const envBudget = Number(env.DSH_MEMORY_DIGEST_BUDGET)
  if (Number.isFinite(envBudget) && envBudget > 0) {
    digestBudget = Math.floor(envBudget)
    source = source === 'mặc định' ? 'DSH_MEMORY_DIGEST_BUDGET' : `${source} + DSH_MEMORY_DIGEST_BUDGET`
  }
  return { repoPath, readOnly, source, autocap: { enabled: autocapEnabled, distill: autocapDistill }, digest: { budget: digestBudget } }
}
