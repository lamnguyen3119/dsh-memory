# MCP server cho bộ nhớ DSH — dùng chung với agent khác

> Dựng 13/11/2026 (port tính năng "một cửa MCP" của ReMe). Server: `bin/mcp-server.mjs`.

## Vì sao

Bộ nhớ dài hạn nằm trong repo git `~/.dsh/memory`, chỉ tiến trình `dsh-web` được ghi. Trước đây
chỉ trợ lý trong DSH tra được. MCP server này mở **đường đọc** cho mọi agent khác (Claude Code,
Codex, QwenPaw, editor có MCP client…) dùng **cùng một bộ nhớ** — không kho thứ hai, không copy.

## Nguyên tắc an toàn

| Quy tắc | Cơ chế |
|---|---|
| Một chủ sở hữu ghi | Server mở kho ở **chế độ chỉ-đọc** (`configureMemory({readOnly:true})`) — không commit gì vào repo bộ nhớ |
| Ký ức mới của agent ngoài | Xếp hàng vào `memory-outbox/pending.jsonl` (đúng định dạng `lib/outbox.js`) → dsh-memory nhập thành record `pending_review` → vòng consolidation đêm tự xử |
| Không lộ khoá | Key AI BOX đọc từ env `AI_BOX_API_KEY` hoặc `.credentials.yaml`; không in ra stdout/stderr |
| Index | Dùng index của `dsh-web`; chỉ khi index **rỗng** mới tự dựng một lần từ `records/` |
| Hỏng thì suy biến | Thiếu key/mất mạng → tự lùi về FTS5 bỏ dấu, không chết |

## Tool exposed

| Tool | Loại | Ghi chú |
|---|---|---|
| `memory_search` | đọc | FTS bỏ dấu + vector + rerank; **lọc theo thẻ** (`tags`, `tag_mode`), scope, type, `detail`; trả thêm mục `resources[]` với line-range của tài liệu |
| `memory_get` | đọc | đọc đầy đủ record theo id |
| `memory_brief` | đọc | brief trước khi làm việc: ghim + liên quan + cảnh báo mâu thuẫn + mới (không LLM) |
| `memory_tags` | đọc | facet thẻ kèm số record |
| `memory_read_resource` | đọc | đọc **line-range** của tài liệu đã nuốt (res_id + start_line/end_line) |
| `memory_capture` | **chỉ khi bật** | chỉ xếp hàng outbox, không ghi thẳng |

`memory_reason` (dialectic) **không** đưa ra MCP: nó cần `ctx.llm` của DSH.

## Chạy thử bằng tay

```bash
# 1) chỉ-đọc (mặc định) — an toàn để thử
DSH_HOME=~/.dsh node ~/dsh-plugins/dsh-memory/bin/mcp-server.mjs

# 2) cho phép xếp hàng ghi ký ức mới
DSH_HOME=~/.dsh DSH_MEMORY_MCP_WRITE=1 node ~/dsh-plugins/dsh-memory/bin/mcp-server.mjs
```

Nói chuyện bằng JSON-RPC, mỗi message một dòng:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"memory_brief","arguments":{"about":"cài DSH trên laptop"}}}
```

## Cấu hình cho client

**Claude Code** (`~/.claude.json` hoặc `.mcp.json` trong dự án):

```json
{
  "mcpServers": {
    "dsh-memory": {
      "command": "node",
      "args": ["~/dsh-plugins/dsh-memory/bin/mcp-server.mjs"],
      "env": { "DSH_HOME": "~/.dsh" }
    }
  }
}
```

**Codex / client khác**: cùng khuôn `command` + `args` + `env` (stdio transport, không cần cổng mạng,
không cần mở firewall — đây là lý do chọn stdio thay vì HTTP).

**Nếu muốn cho ghi** (agent ngoài tự đề xuất ký ức): thêm `"DSH_MEMORY_MCP_WRITE": "1"` vào `env`.
Ký ức vẫn phải qua hàng chờ của DSH, không vào thẳng bộ nhớ.

## Kiểm thử

```bash
cd ~/dsh-plugins/dsh-memory && node test/mcp.test.mjs   # 24 check, chạy server thật
```

Bộ test phủ: bắt tay, tools/list, gọi đủ 4 tool đọc, khớp không dấu, lọc thẻ, brief, get,
method/tool lạ không làm chết server, chặn capture khi chỉ-đọc, capture khi bật ghi thì
**không** ghi file nào vào repo bộ nhớ, index rỗng tự dựng lại.
