# dsh-memory — bộ nhớ dài hạn cho DeepSeek Harness

Plugin bộ nhớ dài hạn cho [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness):
mỗi ký ức là **một file markdown = một commit git**, có chỉ mục tìm kiếm (FTS5 bỏ dấu + vector + rerank),
trang quản lý trong Web UI, và 18 tool `memory_*` cho agent dùng.

Viết cho máy chủ DSH cá nhân (VPS + laptop), chạy bằng `link:` trong profile — không cần build,
không import package ngoài (chỉ builtin Node: `fs`, `path`, `child_process`, `node:sqlite`/HTTP).

## Kiến trúc

```
~/.dsh/memory/                 repo git — NGUỒN SỰ THẬT, mỗi record 1 file 1 commit
├── records/<scope>/mem_YYYYMMDD_NNNN.md
├── views/                     GENERATED bởi memory_consolidate (đừng sửa tay)
├── MEMORY.md                  GENERATED — digest nạp vào system prompt
└── dọn-dẹp.log, deleted.log

~/.dsh/storages/               index dẫn xuất — xoá được, tự dựng lại
├── memory-index.db            FTS5 + bảng fold (gõ không dấu vẫn khớp)
├── memory-vectors.jsonl       embedding
└── memory-ops/llm-routes.log  sổ route LLM (failover)

~/.dsh/memory.config.json       {"repoPath": "...", "readOnly": true, "autocap": {...}, "digest": {"budget": N}}
```

- **Một chủ sở hữu ghi**: chỉ tiến trình `dsh-web` ghi repo bộ nhớ. Máy khác chạy `readOnly: true`
  trên mirror; ký ức mới đi qua `memory_outbox` → VPS → `memory_outbox_ingest`.
- **Index dẫn xuất tự dựng lại** (`ensureIndexFresh`): lệch số record thì rebuild, không đụng repo.
- **Hỏng thì suy biến**: mất key/mất mạng → lùi về FTS5 bỏ dấu, không chết.

## Tool

| Nhóm | Tool |
|---|---|
| Tra | `memory_search` (FTS + vector + rerank, lọc thẻ/scope/type), `memory_get`, `memory_reason` (tổng hợp bằng LLM, trích dẫn id), `memory_brief` (brief trước khi làm việc, không LLM), `memory_tags`, `memory_audit` |
| Ghi | `memory_capture`, `memory_emphasize`, `memory_correct`, `memory_link`, `memory_propose_supersede`, `memory_ingest_file`, `memory_read_resource`, `memory_rebuild` |
| Bảo trì | `memory_consolidate` (decay + sinh views + gộp trùng + distill đêm), `memory_outbox`, `memory_outbox_peek`, `memory_outbox_ingest`, `memory_forget` (xoá cứng, xác nhận 2 bước) |

Tầng liên tưởng: cạnh `related / supports / contradicts / insight_from` lưu ở record mới hơn;
`memory_search` lan một bước và hiện nhãn `via` (⚠ với `contradicts`).

## Web UI

Trang **Bộ nhớ** trong DSH: danh sách record, sửa/ghim/duyệt/xoá, liên tưởng, đồ thị ký ức,
API `/api/memory/*` đã qua auth của DSH. Client là `React.createElement` thuần — không JSX, không build.

## MCP server (dùng chung với agent khác)

`bin/mcp-server.mjs` mở **đường đọc** cho Claude Code / Codex / editor… trên cùng một bộ nhớ:
chế độ chỉ-đọc, ký ức mới xếp vào outbox, không ghi thẳng. Chạy:

```bash
DSH_HOME=~/.dsh node bin/mcp-server.mjs
```

Chi tiết trong [MCP.md](MCP.md).

## Cài đặt

```bash
git clone <repo> ~/dsh-plugins/dsh-memory
# thêm vào profile (cordis.patch.yml) — hoặc link vào node_modules của profile
#   - insert:
#       - id: dsh-memory
#         name: 'dsh-memory'
```

Cấu hình qua `$DSH_HOME/memory.config.json` hoặc biến môi trường `DSH_MEMORY_REPO`,
`DSH_MEMORY_READONLY`, `DSH_MEMORY_AUTOCAP`, `DSH_MEMORY_AUTOCAP_DISTILL`. Khoá LLM đọc từ
`refs.AI_BOX_API_KEY` / `refs.VILAO_API_KEY` trong `.credentials.yaml` — **không** nằm trong repo này.

Khoá tham chiếu (code, không phải config): `lib/*.js`, `test/*.mjs`.

## Test

```bash
node test/run-all.mjs        # 21 bộ: readonly, indexfresh, digest, reason, UI, MCP, ingest, failover…
```

Test dùng thư mục tạm, không đụng dữ liệu thật; bộ nào cần khoá LLM thì tự bỏ qua khi thiếu key.

## Bảo mật

- Không ghi mật khẩu/token vào record, log hay file trong repo.
- `memory_forget` xoá cứng nhưng vẫn nằm trong lịch sử git (khôi phục được bằng revert).
- Server MCP chỉ đọc; muốn ghi phải qua outbox của chủ sở hữu.

## Giấy phép

MIT — xem [LICENSE](LICENSE).
