/**
 * Chạy toàn bộ test của dsh-memory:  node test/run-all.mjs
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const suites = ['readonly.test.mjs', 'indexfresh.test.mjs', 'digest-budget.test.mjs', 'upgrade-4-11.test.mjs', 'reason.test.mjs', 'ui-p1.test.mjs', 'ui-smoke.test.mjs', 'ui-p2.test.mjs', 'ui-p2-smoke.test.mjs', 'ui-graph-canvas.test.mjs', 'autocap.test.mjs', 'profile.test.mjs', 'ui-redesign-smoke.test.mjs', 'stale.test.mjs', 'tags-brief.test.mjs', 'mcp.test.mjs', 'ingest.test.mjs', 'toon-ranking.test.mjs', 'llm-failover.test.mjs', 'cost-contract.mjs', 'edge-confidence.test.mjs']

let failed = 0
for (const suite of suites) {
  console.log(`\n=== ${suite}`)
  const res = spawnSync(process.execPath, [path.join(here, suite)], { stdio: 'inherit' })
  if (res.status !== 0) failed += 1
}

console.log(`\nTỔNG: ${suites.length - failed}/${suites.length} bộ test đạt`)
process.exit(failed === 0 ? 0 : 1)
