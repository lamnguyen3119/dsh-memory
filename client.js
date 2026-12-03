/**
 * dsh-memory/client.js — trang "Bộ nhớ" trong Web UI (SPEC §11 + UI-DESIGN 12/11).
 *
 * - Panel `main` keyed 'memory' + icon `sidebar.panellist` — vào bằng icon cột trái.
 * - Dữ liệu qua /api/memory/* (fetch của host, đã có auth/CSRF của app).
 * - Không import package Client nào của DSH — React từ module table; nền/chữ/viền bám
 *   theme token DSH (tự đổi sáng/tối), accent riêng miền ký ức "Chòm sao" (UI-DESIGN §1).
 * - Lột xác 12/11: design system .mem-root (style tag), header sticky + tab segmented,
 *   card record lưới, Drawer chi tiết trượt phải, Graph bọc container + legend + controls
 *   (GraphEngine canvas GIỮ NGUYÊN từng byte), Báo cáo metric card, tab Hồ sơ (§7.1).
 * - Mỗi hành động gọi đúng route mà tool của model cũng dùng (one-impl-two-callers).
 */
window.__ModuleLoader__.load({
  id: 'dsh-memory',
  factory (require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    // 13/11: thẻ đang chọn khi lọc kết quả tìm kiếm. Để ở phạm vi module (không phải hook) vì
    // `doSearch` khai TRƯỚC các state mới — thêm hook vào giữa sẽ xê dịch vị trí hook và làm
    // hỏng bộ test UI giả lập hook theo vị trí (ui-smoke/ui-p2-smoke/ui-graph-canvas).
    let MEM_TAGS = []

    const NS = 'dsh-memory'
    const DICTS = {
      vi: {
        panel: 'Bộ nhớ', title: 'Bộ nhớ dài hạn',
        refresh: 'Làm mới', rebuild: 'Dựng lại index', rebuild_ok: 'Đã dựng lại',
        search_placeholder: 'Tìm trong bộ nhớ… (từ khoá hoặc ý nghĩa)',
        filter_active: 'Đang dùng', filter_pending: 'Chờ duyệt', filter_superseded: 'Đã thay thế', filter_expired: 'Hết hạn', filter_all: 'Tất cả',
        search_results: 'Kết quả tìm kiếm', clear_search: '← Thoát tìm kiếm',
        empty: 'Chưa có bản ghi nào.', loading: 'Đang tải…',
        back: '← Danh sách', edit: 'Sửa', save: 'Lưu', cancel: 'Huỷ', save_ok: 'Đã lưu',
        edit_reason: 'sửa tay trong Web UI',
        emphasize: 'Ghim lại', emphasize_ok: 'Đã ghim',
        approve: 'Duyệt', approve_ok: 'Đã duyệt',
        del: 'Xoá cứng', del_confirm: 'Xoá cứng? Git history vẫn giữ — git revert khôi phục được.',
        del_yes: 'Tôi chắc — xoá',
        open_session: 'Mở lượt hội thoại', copy_ref: 'Sao chép nguồn', copied: 'Đã sao chép',
        audit_show: 'Xem lịch sử thay đổi', audit_hide: 'Ẩn lịch sử',
        source: 'Nguồn', status: 'Trạng thái', confidence: 'Độ tin', observed_at: 'Ghi nhận',
        tags: 'Thẻ', links: 'Liên kết', body: 'Bối cảnh', error: 'Lỗi',
        edges: 'Liên tưởng (cạnh)', via_label: 'Kéo theo cạnh (khác chủ đề)',
        unlink: 'Xoá cạnh', unlink_ok: 'Đã xoá cạnh',
        tab_list: 'Danh sách', tab_graph: 'Graph',
        graph_title: 'Đồ thị liên tưởng', graph_empty: 'Chưa có cạnh liên tưởng nào — đồ thị trống.',
        graph_empty_hint: 'Cạnh sinh ra khi em phát hiện mối nối giữa hai ký ức (memory_link), hoặc trong vòng "ngủ" hằng đêm.',
        graph_show_all: 'Hiện cả ký ức cô lập', graph_show_linked: 'Chỉ hiện ký ức có liên kết',
        graph_nodes: 'nút', graph_edges: 'cạnh', graph_isolated: 'cô lập', graph_hidden: 'cạnh bị ẩn',
        graph_hint: 'Kéo nền: xoay 3D · kéo chuột phải: pan · lăn: zoom · kéo node: dời · bấm node: mở ký ức · hai ngón: zoom/pan',
        graph_legend: 'Loại cạnh', graph_reset: 'Về giữa', graph_recenter: 'Căn giữa',
        kind_related: 'liên quan', kind_supports: 'củng cố', kind_contradicts: 'đối lập', kind_insight_from: 'suy ra từ',
        group_by: 'Tô màu theo nhóm (scope)',
        reason_title: 'Hỏi bộ nhớ', reason_placeholder: 'Hỏi về anh… (bộ nhớ tự tổng hợp câu trả lời từ các record)',
        reason_ask: 'Hỏi', reason_asking: 'Đang tổng hợp…', reason_sources: 'Record dẫn chứng',
        unpin: 'Bỏ ghim', unpin_ok: 'Đã bỏ ghim',
        field_type: 'Loại', field_scope: 'Nhóm (scope)', tags_hint: 'ngăn cách bằng dấu phẩy, tối đa 8',
        confidence_hint: '0–1', scope_hint: 'self hoặc person/… project/… life/… knowledge/…',
        sort_label: 'Xếp theo', sort_pinned: 'Ghim + độ tin', sort_newest: 'Mới nhất', sort_oldest: 'Cũ nhất', sort_confidence: 'Độ tin cao',
        type_all: 'Mọi loại', scope_all: 'Mọi nhóm',
        page_prev: '← Trước', page_next: 'Sau →', page_records: 'record',
        readonly_note: 'Máy này CHỈ-ĐỌC — sửa/ghim/duyệt/xoá phải làm trên VPS (hoặc gửi ký ức mới bằng memory_outbox).',
        bad_confidence: 'Độ tin phải là số từ 0 đến 1',
        capture_new: 'Thêm ký ức', capture_title: 'Ghi ký ức mới (nguồn: lời người dùng)',
        capture_statement: 'Nội dung ký ức — một mệnh đề, tối đa 600 ký tự',
        capture_submit: 'Ghi vào bộ nhớ', capture_ok: 'Đã ghi ký ức mới',
        capture_pinned: 'Ghim ngay (điều đã chốt)', capture_failed: 'Không ghi được',
        link_new: 'Tạo cạnh', link_title: 'Nối ký ức này với một record khác',
        link_target: 'Record đích', link_pick: '— chọn record đích —',
        link_target_ph: 'mem_YYYYMMDD_NNNN (hoặc chọn ở danh sách trên)',
        link_kind: 'Loại cạnh', link_note: 'Ghi chú — vì sao có mối nối (tối đa 200 ký tự)',
        link_submit: 'Tạo cạnh', link_ok: 'Đã tạo cạnh',
        link_bad_target: 'Chưa chọn record đích (phải khác record này)',
        supersede_new: 'Đề xuất thay thế', supersede_title: 'Viết bản thay thế cho record này',
        supersede_reason: 'Lý do bản cũ lỗi thời (bắt buộc)',
        supersede_submit: 'Gửi đề xuất', supersede_ok: 'Đã tạo đề xuất thay thế — chờ duyệt',
        supersede_bad: 'Cần cả nội dung mới lẫn lý do',
        degraded_embed: 'Suy giảm: tầng embed lỗi — chỉ tìm bằng từ khoá (FTS)',
        degraded_rerank: 'Suy giảm: tầng rerank lỗi — thứ tự theo FTS/vector thô',
        del_ok: 'Đã xoá cứng (git vẫn giữ)',
        tab_report: 'Báo cáo', report_title: 'Consolidation gần nhất',
        report_empty: 'Chưa có báo cáo consolidation nào.',
        report_history: 'Các lần chạy gần đây', report_digest: 'Digest MEMORY.md (xem trước)',
        report_digest_empty: 'Chưa có digest.', report_stats: 'Số liệu index',
        report_when: 'Lúc', report_mode: 'Chế độ',
        report_decayed: 'Hạ độ tin', report_views: 'Views đổi',
        report_swept: 'Gộp trùng / xoá nháp', report_pending: 'Pending tự xử (duyệt/gộp/nháp/giữ)',
        report_autocap: 'Auto-capture mới', report_dream: 'Cặp ngủ đề xuất',
        report_outbox: 'Outbox nhập', report_laptop: 'Laptop idle (ngày)',
        report_laptop_warn: 'Bản sao laptop quá hạn hoặc chưa từng pull — mất VPS là mất sạch',
        graph_open: 'Mở ký ức này',
        tab_profile: 'Hồ sơ', subtitle_records: 'ký ức', subtitle_updated: 'cập nhật',
        search_short: 'Tìm ký ức…', drawer_title: 'Chi tiết ký ức', drawer_close: 'Đóng',
        toast_close: 'Đóng thông báo',
        profile_name: 'Anh Minh', profile_guess: 'suy đoán từ bộ nhớ',
        profile_refresh: 'Cập nhật hồ sơ', profile_refreshing: 'Đang tổng hợp…',
        profile_refresh_ok: 'Đã cập nhật hồ sơ',
        profile_empty: 'Chưa có hồ sơ — bấm Cập nhật hồ sơ để tổng hợp từ bộ nhớ.',
        profile_empty_ro: 'Máy này chưa có hồ sơ — hồ sơ được sinh trên VPS.',
        profile_no_data: 'chưa đủ dữ liệu', profile_count: 'record nguồn', profile_sources: 'Record dẫn chứng — bấm để mở',
        sec_tinh_cach: 'Tính cách', sec_thoi_quen: 'Thói quen', sec_so_thich: 'Sở thích',
        sec_cong_viec: 'Công việc', sec_doi_song: 'Đời sống', sec_nhan_khau: 'Nhân khẩu',
        graph_zoom_in: 'Phóng to', graph_zoom_out: 'Thu nhỏ',
        graph_pause: 'Tạm dừng chuyển động', graph_play: 'Chạy chuyển động',
        graph_labels_hide: 'Ẩn nhãn đại trà', graph_labels_show: 'Hiện nhãn đại trà',
        graph_legend_scope: 'Nhóm (scope)', graph_axes: 'Ẩn/hiện trục XYZ', graph_rotate: 'Bật/tắt xoay chậm khi idle', report_pending_now: 'Đang chờ duyệt'
      },
      en: {
        panel: 'Memory', title: 'Long-term memory',
        refresh: 'Refresh', rebuild: 'Rebuild index', rebuild_ok: 'Rebuilt',
        search_placeholder: 'Search memory… (keywords or meaning)',
        filter_active: 'Active', filter_pending: 'Pending', filter_superseded: 'Superseded', filter_expired: 'Expired', filter_all: 'All',
        search_results: 'Search results', clear_search: '← Clear search',
        empty: 'No records yet.', loading: 'Loading…',
        back: '← Back to list', edit: 'Edit', save: 'Save', cancel: 'Cancel', save_ok: 'Saved',
        edit_reason: 'manual edit in Web UI',
        emphasize: 'Pin', emphasize_ok: 'Pinned',
        approve: 'Approve replacement', approve_ok: 'Approved',
        del: 'Hard delete', del_confirm: 'Hard delete? Git history keeps it — git revert restores.',
        del_yes: "I'm sure — delete",
        open_session: 'Open conversation turn', copy_ref: 'Copy source', copied: 'Copied',
        audit_show: 'Show change history', audit_hide: 'Hide history',
        source: 'Source', status: 'Status', confidence: 'Confidence', observed_at: 'Observed',
        tags: 'Tags', links: 'Links', body: 'Context', error: 'Error',
        edges: 'Associations (edges)', via_label: 'Pulled in via edges (cross-topic)',
        unlink: 'Remove edge', unlink_ok: 'Edge removed',
        tab_list: 'List', tab_graph: 'Graph',
        graph_title: 'Association graph', graph_empty: 'No association edges yet — the graph is empty.',
        graph_empty_hint: 'Edges appear when a connection between two memories is found (memory_link), or in the nightly "sleep" pass.',
        graph_show_all: 'Show isolated memories too', graph_show_linked: 'Only linked memories',
        graph_nodes: 'nodes', graph_edges: 'edges', graph_isolated: 'isolated', graph_hidden: 'hidden edges',
        graph_hint: 'Drag background: orbit 3D · right-drag: pan · scroll: zoom · drag node: move · click node: open · two fingers: zoom/pan',
        graph_legend: 'Edge kinds', graph_reset: 'Recenter', graph_recenter: 'Recenter',
        kind_related: 'related', kind_supports: 'supports', kind_contradicts: 'contradicts', kind_insight_from: 'derived from',
        group_by: 'Colour by group (scope)',
        reason_title: 'Ask memory', reason_placeholder: 'Ask about the user… (memory synthesizes an answer from records)',
        reason_ask: 'Ask', reason_asking: 'Synthesizing…', reason_sources: 'Cited records',
        unpin: 'Unpin', unpin_ok: 'Unpinned',
        field_type: 'Type', field_scope: 'Scope', tags_hint: 'comma-separated, max 8',
        confidence_hint: '0–1', scope_hint: 'self or person/… project/… life/… knowledge/…',
        sort_label: 'Sort by', sort_pinned: 'Pinned + confidence', sort_newest: 'Newest', sort_oldest: 'Oldest', sort_confidence: 'Highest confidence',
        type_all: 'All types', scope_all: 'All scopes',
        page_prev: '← Prev', page_next: 'Next →', page_records: 'records',
        readonly_note: 'This machine is READ-ONLY — edit/pin/approve/delete must be done on the VPS (or send new memories via memory_outbox).',
        bad_confidence: 'Confidence must be a number from 0 to 1',
        capture_new: 'New memory', capture_title: 'Capture a new memory (source: user statement)',
        capture_statement: 'Memory statement — one assertion, max 600 chars',
        capture_submit: 'Save to memory', capture_ok: 'Memory captured',
        capture_pinned: 'Pin now (confirmed fact)', capture_failed: 'Could not save',
        link_new: 'New edge', link_title: 'Link this memory to another record',
        link_target: 'Target record', link_pick: '— pick a target record —',
        link_target_ph: 'mem_YYYYMMDD_NNNN (or pick from the list above)',
        link_kind: 'Edge kind', link_note: 'Note — why this connection (max 200 chars)',
        link_submit: 'Create edge', link_ok: 'Edge created',
        link_bad_target: 'Pick a target record (different from this one)',
        supersede_new: 'Propose replacement', supersede_title: 'Write a replacement for this record',
        supersede_reason: 'Why the old one is outdated (required)',
        supersede_submit: 'Submit proposal', supersede_ok: 'Replacement proposed — pending review',
        supersede_bad: 'Both a new statement and a reason are required',
        degraded_embed: 'Degraded: embed layer down — keyword search only (FTS)',
        degraded_rerank: 'Degraded: rerank layer down — raw FTS/vector order',
        del_ok: 'Hard-deleted (kept in git)',
        tab_report: 'Reports', report_title: 'Latest consolidation',
        report_empty: 'No consolidation report yet.',
        report_history: 'Recent runs', report_digest: 'MEMORY.md digest (preview)',
        report_digest_empty: 'No digest yet.', report_stats: 'Index stats',
        report_when: 'When', report_mode: 'Mode',
        report_decayed: 'Decayed', report_views: 'Views changed',
        report_swept: 'Merged / purged', report_pending: 'Pending auto-resolved (promoted/merged/drafted/kept)',
        report_autocap: 'Auto-captured', report_dream: 'Dream pairs suggested',
        report_outbox: 'Outbox imported', report_laptop: 'Laptop idle (days)',
        report_laptop_warn: 'Laptop mirror stale or never pulled — losing the VPS loses everything',
        graph_open: 'Open this memory',
        tab_profile: 'Profile', subtitle_records: 'memories', subtitle_updated: 'updated',
        search_short: 'Search memories…', drawer_title: 'Memory detail', drawer_close: 'Close',
        toast_close: 'Dismiss',
        profile_name: 'Anh Minh', profile_guess: 'inferred from memory',
        profile_refresh: 'Refresh profile', profile_refreshing: 'Synthesizing…',
        profile_refresh_ok: 'Profile updated',
        profile_empty: 'No profile yet — press Refresh profile to synthesize from memory.',
        profile_empty_ro: 'No profile on this machine — profiles are generated on the VPS.',
        profile_no_data: 'not enough data', profile_count: 'source records', profile_sources: 'Cited records — click to open',
        sec_tinh_cach: 'Personality', sec_thoi_quen: 'Habits', sec_so_thich: 'Preferences',
        sec_cong_viec: 'Work', sec_doi_song: 'Life', sec_nhan_khau: 'Demographics',
        graph_zoom_in: 'Zoom in', graph_zoom_out: 'Zoom out', graph_axes: 'Toggle XYZ axes', graph_rotate: 'Toggle idle auto-rotate',
        graph_pause: 'Pause motion', graph_play: 'Resume motion',
        graph_labels_hide: 'Hide bulk labels', graph_labels_show: 'Show bulk labels',
        graph_legend_scope: 'Scopes', report_pending_now: 'Pending review'
      }
    }

    async function api (path, opts) {
      const res = await fetch(path, opts)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      return body
    }
    const post = (path, body) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

    // ─── DESIGN SYSTEM "Chòm sao ký ức" (UI-DESIGN §1-2, 12/11) ───
    // Nền/chữ/viền = token DSH (tự đổi sáng/tối). Accent riêng scope .mem-root:
    // synapse teal (tương tác), warm amber (ghim), insight violet (suy luận).
    // Badge tint color-mix; scrollbar riêng 10px thumb synapse; transition 150–200ms.
    const MEM_CSS = `
.mem-root{--mem-synapse:#14b8a6;--mem-synapse-2:#22d3ee;--mem-warm:#f59e0b;--mem-insight:#a78bfa;
  display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit}
.mem-root,.mem-root *,.mem-root *::before,.mem-root *::after{box-sizing:border-box}
.mem-root ::-webkit-scrollbar{width:10px;height:10px}
.mem-root ::-webkit-scrollbar-track{background:transparent}
.mem-root ::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--mem-synapse) 40%,transparent);border-radius:999px;border:2px solid transparent;background-clip:padding-box}
.mem-root ::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--mem-synapse) 65%,transparent);border:2px solid transparent;background-clip:padding-box}
.mem-root ::-webkit-scrollbar-corner{background:transparent}
.mem-root *{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--mem-synapse) 40%,transparent) transparent}
.mem-header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:14px 20px 12px;flex:none;
  background:radial-gradient(560px 170px at 100% 0%,color-mix(in srgb,var(--mem-synapse) 9%,transparent),transparent 72%);
  border-bottom:1px solid var(--dsw-alias-border-l1)}
.mem-title{margin:0;font-size:20px;font-weight:700;letter-spacing:-.02em;line-height:1.2}
.mem-subtitle{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:2px}
.mem-searchbox{position:relative;display:flex;align-items:center;margin-left:auto;color:var(--dsw-alias-label-secondary)}
.mem-searchbox>svg{position:absolute;left:10px;pointer-events:none;opacity:.75}
.mem-searchbox .mem-input{padding-left:31px;width:250px;max-width:52vw}
/* 13/11: hàng chip thẻ (lọc kết quả tìm kiếm theo thẻ) */
.mem-tagrow{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0 2px}
.mem-tagrow-label{font-size:12px;color:var(--dsw-alias-label-secondary)}
.mem-chip.mem-tag{opacity:.85}
.mem-chip.mem-tag.on{opacity:1;border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
.mem-tabs{display:flex;gap:2px;padding:0 14px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1);overflow-x:auto;scrollbar-width:none}
.mem-tabs::-webkit-scrollbar{display:none}
.mem-tab{appearance:none;border:none;background:transparent;color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:13px;font-weight:500;
  padding:9px 14px 8px;cursor:pointer;border-bottom:2px solid transparent;display:inline-flex;align-items:center;gap:7px;white-space:nowrap;
  transition:color .16s ease,background .16s ease,border-color .16s ease}
.mem-tab:hover{color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--mem-synapse) 6%,transparent)}
.mem-tab.on{color:color-mix(in srgb,var(--mem-synapse) 72%,var(--dsw-alias-label-primary));border-bottom-color:var(--mem-synapse);
  background:color-mix(in srgb,var(--mem-synapse) 9%,transparent);font-weight:600}
.mem-tab:focus-visible{outline:2px solid var(--mem-synapse);outline-offset:-2px;border-radius:6px}
.mem-body{flex:1;min-height:0;overflow-y:auto;padding:16px 20px 24px}
.mem-body.graph{display:flex;flex-direction:column;padding:12px 16px 14px}
.mem-wrap{max-width:1100px;margin:0 auto;display:flex;flex-direction:column;gap:12px;width:100%}
.mem-ro-note{flex:none;padding:7px 20px;font-size:12px;color:var(--dsw-alias-state-warn-primary);
  background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 9%,transparent);border-bottom:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 28%,transparent)}
.mem-error{padding:9px 12px;border-radius:9px;font-size:12.5px;color:var(--dsw-alias-state-error-primary);
  background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 30%,transparent)}
.mem-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:8px;padding:5px 12px;font-size:12.5px;font-family:inherit;
  cursor:pointer;white-space:nowrap;transition:background .16s ease,border-color .16s ease,color .16s ease,box-shadow .16s ease}
.mem-btn:hover{border-color:color-mix(in srgb,var(--mem-synapse) 55%,var(--dsw-alias-border-l2));background:color-mix(in srgb,var(--mem-synapse) 8%,var(--dsw-alias-bg-layer-1))}
.mem-btn:focus-visible{outline:2px solid var(--mem-synapse);outline-offset:1px}
.mem-btn:disabled{opacity:.5;cursor:default}
.mem-btn.primary{background:var(--mem-synapse);border-color:transparent;color:#052723;font-weight:600}
.mem-btn.primary:hover{background:color-mix(in srgb,var(--mem-synapse) 86%,#ffffff);border-color:transparent}
.mem-btn.danger{background:var(--dsw-alias-state-error-primary);border-color:transparent;color:#fff}
.mem-btn.danger:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 86%,#ffffff)}
.mem-btn.icon{padding:5px 9px;font-size:13px;line-height:1}
.mem-input,.mem-select,.mem-textarea{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);
  border-radius:8px;padding:6px 10px;font-size:13px;font-family:inherit;transition:border-color .16s ease,box-shadow .16s ease}
.mem-input:focus,.mem-select:focus,.mem-textarea:focus{outline:none;border-color:var(--mem-synapse);box-shadow:0 0 0 3px color-mix(in srgb,var(--mem-synapse) 22%,transparent)}
.mem-input::placeholder,.mem-textarea::placeholder{color:var(--dsw-alias-label-secondary);opacity:.8}
.mem-select{cursor:pointer;max-width:240px}
.mem-textarea{width:100%;resize:vertical;line-height:1.5}
.mem-chip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--dsw-alias-border-l1);background:transparent;
  color:var(--dsw-alias-label-secondary);border-radius:999px;padding:3px 11px;font-size:12px;font-family:inherit;cursor:pointer;
  transition:border-color .16s ease,background .16s ease,color .16s ease}
.mem-chip:hover{border-color:color-mix(in srgb,var(--mem-synapse) 60%,transparent);color:var(--dsw-alias-label-primary)}
.mem-chip:focus-visible{outline:2px solid var(--mem-synapse);outline-offset:1px}
.mem-chip.on{border-color:color-mix(in srgb,var(--mem-synapse) 55%,transparent);background:color-mix(in srgb,var(--mem-synapse) 14%,transparent);
  color:color-mix(in srgb,var(--mem-synapse) 72%,var(--dsw-alias-label-primary));font-weight:600}
.mem-badge{display:inline-flex;align-items:center;gap:4px;border-radius:999px;padding:1px 9px;font-size:11px;font-weight:600;line-height:1.7;white-space:nowrap}
.mem-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.mem-count{margin-left:auto;font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.mem-grid{display:grid;grid-template-columns:1fr;gap:10px}
@media(min-width:920px){.mem-grid{grid-template-columns:1fr 1fr}}
.mem-card{position:relative;display:flex;gap:11px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
  border-radius:10px;padding:12px 14px;cursor:pointer;animation:mem-rise .32s ease backwards;
  transition:transform .18s ease,border-color .18s ease,box-shadow .18s ease}
.mem-card:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--mem-synapse) 55%,var(--dsw-alias-border-l1));box-shadow:0 6px 18px rgba(0,0,0,.14)}
.mem-card:focus-visible{outline:2px solid var(--mem-synapse);outline-offset:1px}
@keyframes mem-rise{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
@keyframes mem-fade{from{opacity:0}to{opacity:1}}
.mem-dot{flex:none;width:9px;height:9px;border-radius:999px;margin-top:6px;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 14%,transparent)}
.mem-statement{font-size:13.5px;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.mem-cardmeta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:7px;font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.mem-conf{width:48px;height:4px;border-radius:999px;background:var(--dsw-alias-border-l1);overflow:hidden;flex:none}
.mem-conf>i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,var(--dsw-alias-state-idle-primary),var(--dsw-alias-state-success-primary))}
.mem-pin{color:var(--mem-warm);font-size:12px}
.mem-pager{display:flex;gap:10px;align-items:center;justify-content:center;padding:6px 0 2px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary)}
.mem-panel{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:12px;padding:14px 16px}
.mem-h3{margin:0 0 10px;font-size:13.5px;font-weight:600}
.mem-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.mem-formgrid{display:grid;grid-template-columns:110px 1fr;gap:7px 10px;align-items:center;margin-top:10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.mem-formgrid .mem-input,.mem-formgrid .mem-select{width:100%;max-width:none;padding:5px 9px;font-size:12.5px}
.mem-kv{display:grid;grid-template-columns:110px 1fr;gap:4px 10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.mem-kv>b{color:var(--dsw-alias-label-primary);font-weight:500;word-break:break-all}
.mem-pre{margin:0;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);
  background:var(--dsw-alias-bg-layer-2);border-radius:8px;padding:10px 12px;max-height:220px;overflow-y:auto;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.mem-log{border-left:2px solid color-mix(in srgb,var(--mem-synapse) 55%,transparent);border-radius:0 8px 8px 0;line-height:1.8}
.mem-reason{border:1px solid color-mix(in srgb,var(--mem-insight) 30%,var(--dsw-alias-border-l1));border-radius:12px;
  background:color-mix(in srgb,var(--mem-insight) 5%,var(--dsw-alias-bg-layer-1));padding:0}
.mem-reason>summary{cursor:pointer;list-style:none;padding:10px 16px;font-size:13px;font-weight:600;
  color:color-mix(in srgb,var(--mem-insight) 70%,var(--dsw-alias-label-primary));display:flex;align-items:center;gap:8px;user-select:none}
.mem-reason>summary::-webkit-details-marker{display:none}
.mem-reason>summary::after{content:'▾';margin-left:auto;font-size:11px;opacity:.7;transition:transform .18s ease}
.mem-reason[open]>summary::after{transform:rotate(180deg)}
.mem-reason-body{padding:2px 16px 14px;display:flex;flex-direction:column;gap:8px}
.mem-answer{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:10px;padding:12px 14px;font-size:13.5px;line-height:1.55;white-space:pre-wrap}
.mem-scrim{position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.38);animation:mem-fade .18s ease}
.mem-drawer{position:fixed;top:0;right:0;bottom:0;z-index:50;width:min(420px,100vw);display:flex;flex-direction:column;
  background:var(--dsw-alias-bg-overlay);border-left:1px solid var(--dsw-alias-border-l1);box-shadow:-14px 0 36px rgba(0,0,0,.24);animation:mem-slide .2s ease}
@keyframes mem-slide{from{transform:translateX(30px);opacity:.5}to{transform:none;opacity:1}}
.mem-drawerhead{display:flex;align-items:center;gap:8px;padding:11px 14px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.mem-drawertitle{font-size:13px;font-weight:600;margin-right:auto}
.mem-drawerbody{flex:1;min-height:0;overflow-y:auto;padding:16px 16px 24px}
.mem-detail{display:flex;flex-direction:column;gap:13px}
.mem-detail-statement{font-size:14.5px;line-height:1.55;word-break:break-word}
.mem-section-label{font-size:11.5px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--dsw-alias-label-secondary);margin-bottom:5px}
.mem-toast{position:fixed;right:16px;bottom:16px;z-index:60;display:flex;align-items:center;gap:10px;max-width:min(420px,82vw);
  background:var(--dsw-alias-bg-overlay);border:1px solid color-mix(in srgb,var(--mem-synapse) 45%,var(--dsw-alias-border-l1));
  border-radius:10px;padding:9px 12px;font-size:12.5px;color:var(--dsw-alias-label-primary);box-shadow:0 8px 24px rgba(0,0,0,.26);animation:mem-rise .22s ease}
.mem-metrics{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}
.mem-metric{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:10px;padding:10px 13px;
  transition:border-color .16s ease,transform .16s ease}
.mem-metric:hover{border-color:color-mix(in srgb,var(--mem-synapse) 45%,var(--dsw-alias-border-l1));transform:translateY(-1px)}
.mem-metric .k{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.mem-metric .v{font-size:21px;font-weight:700;letter-spacing:-.01em;margin-top:2px}
.mem-metric.warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 60%,transparent)}
.mem-metric.warn .v{color:var(--dsw-alias-state-warn-primary)}
.mem-graph{display:flex;flex-direction:column;flex:1;min-height:0;gap:10px}
.mem-canvasbox{position:relative;flex:1;min-height:320px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;
  background:var(--dsw-alias-bg-layer-1);overflow:hidden;box-shadow:inset 0 0 60px color-mix(in srgb,var(--mem-synapse) 4%,transparent)}
.mem-gctrl{position:absolute;top:10px;right:10px;z-index:4;display:flex;flex-direction:column;gap:6px}
.mem-gbtn{width:32px;height:32px;display:flex;align-items:center;justify-content:center;border:1px solid var(--dsw-alias-border-l1);
  border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-bg-overlay) 90%,transparent);color:var(--dsw-alias-label-primary);
  font-size:14px;font-family:inherit;cursor:pointer;transition:border-color .15s ease,color .15s ease,background .15s ease}
.mem-gbtn:hover{border-color:var(--mem-synapse);color:color-mix(in srgb,var(--mem-synapse) 75%,var(--dsw-alias-label-primary))}
.mem-gbtn:focus-visible{outline:2px solid var(--mem-synapse);outline-offset:1px}
.mem-gbtn.on{border-color:color-mix(in srgb,var(--mem-synapse) 60%,transparent);background:color-mix(in srgb,var(--mem-synapse) 16%,transparent);
  color:color-mix(in srgb,var(--mem-synapse) 75%,var(--dsw-alias-label-primary))}
.mem-legend{display:flex;gap:12px;flex-wrap:wrap;align-items:center;font-size:11.5px;color:var(--dsw-alias-label-secondary);flex:none}
.mem-legend .lg-dot{width:8px;height:8px;border-radius:999px;display:inline-block;flex:none}
.mem-legend .lg-item{display:inline-flex;align-items:center;gap:5px}
.mem-legend .lg-sep{width:1px;height:14px;background:var(--dsw-alias-border-l2)}
.mem-hero{position:relative;display:flex;gap:15px;align-items:flex-start;border:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-1);border-radius:14px;padding:18px;overflow:hidden}
.mem-hero::before{content:'';position:absolute;inset:0;pointer-events:none;
  background:radial-gradient(460px 150px at 0% 0%,color-mix(in srgb,var(--mem-insight) 11%,transparent),transparent 70%),
             radial-gradient(420px 150px at 100% 100%,color-mix(in srgb,var(--mem-synapse) 9%,transparent),transparent 70%)}
.mem-avatar{position:relative;flex:none;width:56px;height:56px;border-radius:999px;display:flex;align-items:center;justify-content:center;
  font-size:24px;font-weight:700;color:#fff;background:linear-gradient(135deg,var(--mem-synapse),var(--mem-insight));
  box-shadow:0 4px 16px color-mix(in srgb,var(--mem-synapse) 38%,transparent)}
.mem-hero-name{position:relative;font-size:17px;font-weight:700}
.mem-hero-sum{position:relative;font-size:13px;font-style:italic;color:var(--dsw-alias-label-secondary);line-height:1.55;margin-top:4px;word-break:break-word}
.mem-hero-meta{position:relative;display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:11px;font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.mem-profilegrid{display:grid;grid-template-columns:1fr;gap:12px}
@media(min-width:860px){.mem-profilegrid{grid-template-columns:1fr 1fr}}
.mem-pitem{padding:9px 0;border-top:1px dashed var(--dsw-alias-border-l1);font-size:13px;line-height:1.5}
.mem-pitem:first-of-type{border-top:none;padding-top:0}
.mem-ref{display:inline-flex;align-items:center;border:none;border-radius:999px;padding:1px 8px;margin:3px 4px 0 0;font-size:10.5px;
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;cursor:pointer;
  background:color-mix(in srgb,var(--mem-synapse) 13%,transparent);color:color-mix(in srgb,var(--mem-synapse) 72%,var(--dsw-alias-label-primary));
  transition:background .15s ease}
.mem-ref:hover{background:color-mix(in srgb,var(--mem-synapse) 27%,transparent)}
.mem-ref:focus-visible{outline:2px solid var(--mem-synapse);outline-offset:1px}
.mem-nodata{font-size:12.5px;font-style:italic;color:var(--dsw-alias-label-secondary)}
.mem-empty{padding:36px 20px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px;
  border:1px dashed var(--dsw-alias-border-l2);border-radius:12px}
@media (prefers-reduced-motion: reduce){.mem-root *,.mem-root *::before,.mem-root *::after{animation:none!important;transition:none!important}}
`
    /** Inject style tag MỘT lần (id chặn trùng khi HMR nạp lại). Test không có document → bỏ qua. */
    function ensureStyles () {
      if (typeof document === 'undefined' || !document.head || !document.getElementById || !document.createElement) return
      try {
        if (document.getElementById('mem-design-css')) return
        const el = document.createElement('style')
        el.id = 'mem-design-css'
        el.textContent = MEM_CSS
        document.head.appendChild(el)
      } catch { /* môi trường không DOM thật — bỏ qua, UI vẫn chạy inline cơ bản */ }
    }

    // ─── màu TYPE / SCOPE (UI-DESIGN §1) — badge tint color-mix, chấm card, chip ───
    const TYPE_COLORS = { fact: '#38bdf8', preference: '#fb7185', procedure: '#34d399', insight: '#a78bfa', commitment: '#fbbf24', relationship: '#f472b6', event: '#94a3b8', history: '#94a3b8' }
    const typeColor = (ty) => TYPE_COLORS[ty] ?? '#94a3b8'
    const SCOPE_HUES = { self: '#14b8a6', knowledge: '#38bdf8', project: '#a78bfa', life: '#fb7185', person: '#f472b6' }
    const scopeColor = (sc) => SCOPE_HUES[String(sc ?? '').split('/')[0]] ?? '#f59e0b'
    // tint 16% theo spec; chữ pha label-primary để đủ tương phản cả nền sáng lẫn tối.
    const tint = (c) => ({ background: `color-mix(in srgb, ${c} 16%, transparent)`, color: `color-mix(in srgb, ${c} 78%, var(--dsw-alias-label-primary))` })
    const STATUS_COLOR = { active: 'var(--dsw-alias-state-success-primary)', pending_review: 'var(--dsw-alias-state-warn-primary)', disputed: 'var(--dsw-alias-state-warn-primary)', superseded: 'var(--dsw-alias-state-idle-primary)', expired: 'var(--dsw-alias-state-idle-primary)', archived: 'var(--dsw-alias-state-idle-primary)' }
    const statusLabelKey = (st) => 'filter_' + (st === 'pending_review' ? 'pending' : st === 'active' ? 'active' : st === 'expired' ? 'expired' : 'superseded')
    const dayOf = (rec) => (typeof rec.observed_at === 'string' && rec.observed_at.length >= 10 ? rec.observed_at.slice(0, 10) : '')
    const fmtClock = (ms) => { try { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } catch { return '' } }
    const fmtStamp = (iso) => { try { const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso ?? '') : d.toLocaleString([], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) } catch { return String(iso ?? '') } }
    const confBar = (t, v) => h('span', { className: 'mem-conf', title: `${t('confidence')}: ${v ?? '?'}` },
      h('i', { style: { width: `${Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 100)}%` } }))

    // Khớp TYPES trong lib/store.js — dùng cho dropdown lọc + ô sửa type.
    const TYPES = ['fact', 'preference', 'commitment', 'relationship', 'insight', 'procedure']
    const PAGE_SIZE = 50

    /**
     * GĐ B: badge số pending_review trên icon sidebar.
     * Contract `sidebar.panellist` của core KHÔNG có trường badge (owner props chỉ
     * {size, active}; metadata chỉ {id, order, label}) — nhưng Icon là component của
     * mình và wrapper .panelGlyph không clip overflow, nên vẽ bong bóng absolute
     * ngay trong icon: sạch, không sửa core, không slot mới. Số liệu từ
     * /api/memory/stats (byStatus.pending_review), tự cập nhật mỗi 60 giây.
     */
    function Icon ({ size } = {}) {
      const [pending, setPending] = useState(0)
      useEffect(() => {
        let alive = true
        const pull = () => api('/api/memory/stats')
          .then((st) => { if (alive) setPending(Number(st?.byStatus?.pending_review ?? 0)) })
          .catch(() => { /* stats lỗi thì ẩn badge, không chặn icon */ })
        pull()
        const timer = setInterval(pull, 60000)
        return () => { alive = false; clearInterval(timer) }
      }, [])
      const edge = size ?? 20
      return h('span', { style: { position: 'relative', display: 'inline-flex' } },
        h('svg', { viewBox: '0 0 24 24', width: edge, height: edge, 'aria-hidden': true, style: { display: 'block' } },
          h('path', { d: 'M4 6a2 2 0 0 1 2-2h5v16H6a2 2 0 0 1-2-2V6Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }),
          h('path', { d: 'M13 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5V4Z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }),
          h('path', { d: 'M7 8h3M7 12h3M16 8h2M16 12h2', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round' })),
        pending > 0
          ? h('span', {
            title: `${pending} pending_review`,
            style: { position: 'absolute', top: -5, right: -7, minWidth: 14, height: 14, borderRadius: 999, background: 'var(--dsh-alias-state-error-primary, var(--dsw-alias-state-error-primary, #e03131))', color: '#fff', fontSize: 9, fontWeight: 600, lineHeight: '14px', textAlign: 'center', padding: '0 3px', boxSizing: 'border-box', pointerEvents: 'none' }
          }, pending > 99 ? '99+' : String(pending))
          : null)
    }

    /** Hàng badge type/scope/status + confidence + ngày + sao ghim (dùng trong Drawer). */
    function Meta ({ t, rec }) {
      const day = dayOf(rec)
      return h('div', { className: 'mem-cardmeta', style: { marginTop: 0 } },
        h('span', { className: 'mem-badge', style: tint(typeColor(rec.type)) }, rec.type ?? ''),
        h('span', { className: 'mem-badge', style: tint(scopeColor(rec.scope)) }, rec.scope ?? ''),
        h('span', { className: 'mem-badge', style: tint(STATUS_COLOR[rec.status] ?? 'var(--dsw-alias-state-idle-primary)') }, t(statusLabelKey(rec.status))),
        confBar(t, rec.confidence),
        day ? h('span', { title: t('observed_at') }, day) : null,
        rec.pinned ? h('span', { className: 'mem-pin', title: t('emphasize') }, '★') : null)
    }

    /** Icon nhỏ trước chữ tab (14px, nét mảnh hợp hướng "tĩnh lặng, sâu"). */
    const TAB_ICONS = {
      list: h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': true },
        h('path', { d: 'M8 6h13M8 12h13M8 18h13', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' }),
        h('circle', { cx: 4, cy: 6, r: 1.4, fill: 'currentColor' }), h('circle', { cx: 4, cy: 12, r: 1.4, fill: 'currentColor' }), h('circle', { cx: 4, cy: 18, r: 1.4, fill: 'currentColor' })),
      graph: h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': true },
        h('path', { d: 'M6.5 17.5 12 6.5l5.5 11M6.5 17.5h11', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }),
        h('circle', { cx: 12, cy: 5.5, r: 2.2, fill: 'currentColor' }), h('circle', { cx: 5.5, cy: 18.5, r: 2.2, fill: 'currentColor' }), h('circle', { cx: 18.5, cy: 18.5, r: 2.2, fill: 'currentColor' })),
      profile: h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': true },
        h('circle', { cx: 12, cy: 8, r: 3.4, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }),
        h('path', { d: 'M5 20c.8-3.6 3.6-5.4 7-5.4s6.2 1.8 7 5.4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' })),
      report: h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': true },
        h('path', { d: 'M5 20V10M12 20V4M19 20v-7', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round' }))
    }

    /**
     * Drawer chi tiết (UI-DESIGN §3): trượt phải ~420px, scrim mờ, focus trap + Esc.
     * Chỉ quản khung + bàn phím; nội dung là children (Detail) — không đụng hook Detail.
     */
    function Drawer ({ t, onClose, onRefresh, content }) {
      const ref = React.useRef(null)
      useEffect(() => {
        if (typeof document === 'undefined' || !document.addEventListener) return
        const node = ref.current
        const prevFocus = document.activeElement
        const focusables = () => {
          if (!node || !node.querySelectorAll) return []
          return [...node.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled)
        }
        const onKey = (e) => {
          if (e.key === 'Escape') { if (e.preventDefault) e.preventDefault(); onClose(); return }
          if (e.key !== 'Tab') return
          const list = focusables()
          if (list.length === 0) return
          const first = list[0]; const last = list[list.length - 1]
          const active = document.activeElement
          const inside = node && node.contains ? node.contains(active) : false
          if (e.shiftKey && (active === first || !inside)) { if (e.preventDefault) e.preventDefault(); if (last.focus) last.focus() } else if (!e.shiftKey && (active === last || !inside)) { if (e.preventDefault) e.preventDefault(); if (first.focus) first.focus() }
        }
        document.addEventListener('keydown', onKey)
        const list = focusables()
        if (list.length > 0 && list[0].focus) list[0].focus()
        return () => {
          document.removeEventListener('keydown', onKey)
          if (prevFocus && prevFocus.focus) prevFocus.focus()
        }
      }, [onClose])
      return h('aside', { className: 'mem-drawer', role: 'dialog', 'aria-modal': true, 'aria-label': t('drawer_title'), ref },
        h('div', { className: 'mem-drawerhead' },
          h('span', { className: 'mem-drawertitle' }, t('drawer_title')),
          onRefresh ? h('button', { type: 'button', className: 'mem-btn icon', onClick: onRefresh, title: t('refresh'), 'aria-label': t('refresh') }, '⟳') : null,
          h('button', { type: 'button', className: 'mem-btn icon', onClick: onClose, title: t('drawer_close'), 'aria-label': t('drawer_close') }, '✕')),
        h('div', { className: 'mem-drawerbody' }, content))
    }

    /** Trang chính: header + 4 tab (Danh sách / Graph / Hồ sơ / Báo cáo) + Drawer. */
    function MemoryPage ({ t, openSession }) {
      const [tab, setTab] = useState('list')
      const [records, setRecords] = useState(null)
      const [stats, setStats] = useState(null)
      const [filter, setFilter] = useState('active')
      const [query, setQuery] = useState('')
      const [hits, setHits] = useState(null)
      const [viaHits, setViaHits] = useState([])
      const [selected, setSelected] = useState(null)
      const [detail, setDetail] = useState(null)
      const [edges, setEdges] = useState([])
      const [toast, setToast] = useState('')
      const [error, setError] = useState('')
      // GĐ B (UI P1): lọc type/scope + sort + phân trang (offset/limit, total từ API).
      const [typeF, setTypeF] = useState('')
      const [scopeF, setScopeF] = useState('')
      const [sort, setSort] = useState('pinned')
      const [offset, setOffset] = useState(0)
      const [total, setTotal] = useState(0)
      // GĐ A — ô "Hỏi bộ nhớ" (dialectic-lite): hỏi → /api/memory/reason → answer + record dẫn.
      const [reasonQ, setReasonQ] = useState('')
      const [reasonBusy, setReasonBusy] = useState(false)
      const [reasonOut, setReasonOut] = useState(null)
      const [reasonErr, setReasonErr] = useState('')
      // GĐ D (UI P2): form TẠO KÝ ỨC từ trang (ẩn khi máy chỉ-đọc). Hooks thêm CUỐI
      // danh sách để không đổi thứ tự hook cũ (test UI giả theo vị trí).
      const [capOpen, setCapOpen] = useState(false)
      const [capForm, setCapForm] = useState({ statement: '', type: 'fact', scope: 'self', confidence: '0.5', tags: '', pinned: false })
      const [capBusy, setCapBusy] = useState(false)
      // GĐ D: chống trả lời tìm kiếm về trễ ghi đè kết quả của từ khoá mới hơn.
      const searchSeq = React.useRef(0)
      // 12/11: dấu thời gian tải danh sách gần nhất (subtitle header) — ref, không re-render thừa.
      const loadedAt = React.useRef(null)

      const load = useCallback(async () => {
        try {
          setError('')
          const params = new URLSearchParams({ status: filter, sort, offset: String(offset), limit: String(PAGE_SIZE) })
          if (typeF !== '') params.set('type', typeF)
          if (scopeF !== '') params.set('scope', scopeF)
          // 13/11: thẻ đang chọn lọc CẢ danh sách (đọc biến module — xem ghi chú ở MEM_TAGS).
          if (MEM_TAGS.length > 0) params.set('tags', MEM_TAGS.join(','))
          const [list, st] = await Promise.all([
            api(`/api/memory/records?${params.toString()}`),
            api('/api/memory/stats')
          ])
          setRecords(list.records)
          setTotal(typeof list.total === 'number' ? list.total : list.records.length)
          setStats(st)
          loadedAt.current = Date.now()
        } catch (e) { setError(e.message) }
      }, [filter, typeF, scopeF, sort, offset])

      useEffect(() => { load() }, [load])
      useEffect(() => {
        if (toast === '') return
        const id = setTimeout(() => setToast(''), 3000)
        return () => clearTimeout(id)
      }, [toast])

      const openRecord = useCallback(async (id) => {
        try {
          setError('')
          const { record, edges } = await api(`/api/memory/record?id=${encodeURIComponent(id)}`)
          setSelected(id)
          setDetail(record)
          setEdges(edges ?? [])
        } catch (e) { setError(e.message) }
      }, [])

      const closeDrawer = useCallback(() => {
        setSelected(null)
        setDetail(null)
        setEdges([])
        load()
      }, [load])

      // GĐ D (UI P2): tìm kiếm LIVE — một đường duy nhất cho cả debounce lẫn submit,
      // giữ kết quả 3 tầng + chip via. searchSeq: đáp án cũ về trễ bị bỏ, không đè
      // kết quả mới; toast degraded dùng DICTS (hết chuỗi tiếng Anh thô).
      const doSearch = useCallback(async (raw) => {
        const seq = ++searchSeq.current
        const q = raw.trim()
        if (q === '') { setHits(null); setViaHits([]); return }
        try {
          const tagQs = MEM_TAGS.length > 0 ? `&tags=${encodeURIComponent(MEM_TAGS.join(','))}` : ''
          const out = await api(`/api/memory/search?q=${encodeURIComponent(q)}&limit=10${tagQs}`)
          if (seq !== searchSeq.current) return
          setError('')
          setHits(out.hits)
          setViaHits(out.via ?? [])
          if (out.degraded && (out.degraded.embed || out.degraded.rerank)) {
            setToast(out.degraded.embed ? t('degraded_embed') : t('degraded_rerank'))
          }
        } catch (err) { if (seq === searchSeq.current) setError(err.message) }
      }, [t])

      // debounce ~300ms: gõ tới đâu tìm tới đó (không cần bấm ↩); xoá ô → về danh sách.
      useEffect(() => {
        if (query.trim() === '') {
          searchSeq.current += 1
          setHits(null)
          setViaHits([])
          return
        }
        const id = setTimeout(() => { doSearch(query) }, 300)
        return () => clearTimeout(id)
      }, [query, doSearch])

      const runSearch = useCallback((e) => {
        e.preventDefault()
        doSearch(query)
      }, [query, doSearch])

      const runReason = useCallback(async (e) => {
        e.preventDefault()
        const q = reasonQ.trim()
        if (q === '' || reasonBusy) return
        setReasonBusy(true)
        setReasonErr('')
        setReasonOut(null)
        try {
          const out = await api(`/api/memory/reason?q=${encodeURIComponent(q)}`)
          setReasonOut(out)
        } catch (err) { setReasonErr(err.message) } finally { setReasonBusy(false) }
      }, [reasonQ, reasonBusy])

      // GĐ D (UI P2): ghi ký ức mới — POST /api/memory/capture (chung impl với tool
      // memory_capture; route KHÔNG truyền internal → source user_statement).
      const submitCapture = useCallback(async (e) => {
        e.preventDefault()
        if (capBusy) return
        const statement = capForm.statement.trim()
        if (statement === '') { setError(t('capture_statement')); return }
        const conf = Number(capForm.confidence)
        if (capForm.confidence.trim() === '' || !Number.isFinite(conf) || conf < 0 || conf > 1) { setError(t('bad_confidence')); return }
        const tags = capForm.tags.split(',').map((s) => s.trim()).filter((s) => s !== '').slice(0, 8)
        setCapBusy(true)
        try {
          const out = await post('/api/memory/capture', {
            statements: [{
              statement,
              type: capForm.type,
              scope: capForm.scope.trim() === '' ? 'self' : capForm.scope.trim(),
              confidence: conf,
              tags,
              pinned: capForm.pinned === true
            }]
          })
          if ((out.failed ?? []).length > 0) setError(`${t('capture_failed')}: ${out.failed[0].error}`)
          if ((out.created ?? []).length > 0) {
            setToast(t('capture_ok'))
            setCapOpen(false)
            setCapForm({ statement: '', type: 'fact', scope: 'self', confidence: '0.5', tags: '', pinned: false })
            load()
          }
        } catch (err) { setError(err.message) } finally { setCapBusy(false) }
      }, [capForm, capBusy, t, load])

      const rebuildIndex = useCallback(async () => {
        try { await post('/api/memory/rebuild', {}); setToast(t('rebuild_ok')); load() } catch (e) { setError(e.message) }
      }, [t, load])

      // 13/11 (port ReMe "Memory Tags"): hàng chip thẻ lấy từ /api/memory/tags (facet đếm).
      // Bấm chip = lọc kết quả tìm kiếm theo thẻ (gửi kèm &tags=… cho /api/memory/search).
      // Hook đặt CUỐI danh sách hook để không xê dịch vị trí hook cũ (test UI giả theo vị trí).
      const [facets, setFacets] = useState([])
      const [tagSel, setTagSel] = useState(() => MEM_TAGS.slice())
      useEffect(() => {
        let alive = true
        api('/api/memory/tags?limit=40')
          .then((out) => { if (alive && Array.isArray(out?.tags)) setFacets(out.tags) })
          .catch(() => { /* không có facet cũng không sao — chỉ mất hàng chip */ })
        return () => { alive = false }
      }, [total])

      // Chọn/bỏ thẻ: cập nhật biến module (doSearch đọc lúc gọi), state để re-render chip,
      // rồi tìm lại NGAY nếu đang có từ khoá — không cần đợi debounce.
      const toggleTag = useCallback((tag) => {
        const next = MEM_TAGS.includes(tag) ? MEM_TAGS.filter((x) => x !== tag) : [...MEM_TAGS, tag]
        MEM_TAGS = next
        setTagSel(next)
        setOffset(0)
        if (query.trim() !== '') doSearch(query)
        load()
      }, [query, doSearch, load])

      const clearTags = useCallback(() => {
        MEM_TAGS = []
        setTagSel([])
        setOffset(0)
        if (query.trim() !== '') doSearch(query)
        load()
      }, [query, doSearch, load])

      const shown = hits ?? records
      // GĐ B: máy chỉ-đọc → ẩn nút ghi (khỏi bấm mới nhận 403). Cờ từ /api/memory/stats.
      const readOnly = stats?.readOnly === true

      // ── header chung: tựa + subtitle + tìm live + Thêm + refresh (UI-DESIGN §2) ──
      const header = h('div', { className: 'mem-header' },
        h('div', null,
          h('h1', { className: 'mem-title' }, t('panel')),
          h('div', { className: 'mem-subtitle' },
            stats
              ? `${stats.total} ${t('subtitle_records')}${loadedAt.current ? ` · ${t('subtitle_updated')} ${fmtClock(loadedAt.current)}` : ''}`
              : t('loading'))),
        h('form', { className: 'mem-searchbox', onSubmit: runSearch, role: 'search' },
          h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': true },
            h('circle', { cx: 11, cy: 11, r: 7, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
            h('path', { d: 'm16.5 16.5 4.5 4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' })),
          h('input', { className: 'mem-input', type: 'search', placeholder: t('search_short'), 'aria-label': t('search_placeholder'), value: query, onChange: (e) => setQuery(e.target.value) })),
        !readOnly ? h('button', { type: 'button', className: 'mem-btn primary', onClick: () => { setTab('list'); setCapOpen(!capOpen) } }, '＋', t('capture_new')) : null,
        h('button', { type: 'button', className: 'mem-btn icon', onClick: load, title: t('refresh'), 'aria-label': t('refresh') }, '⟳'))

      const tabBar = h('div', { className: 'mem-tabs', role: 'tablist' },
        [['list', 'tab_list'], ['graph', 'tab_graph'], ['profile', 'tab_profile'], ['report', 'tab_report']].map(([k, key]) =>
          h('button', {
            key: 'tab-' + k,
            type: 'button',
            role: 'tab',
            'aria-selected': tab === k,
            className: 'mem-tab' + (tab === k ? ' on' : ''),
            onClick: () => setTab(k)
          }, TAB_ICONS[k], t(key))))

      const errorBanner = error ? h('div', { className: 'mem-error' }, `${t('error')}: ${error}`) : null

      // ── nội dung từng tab ──
      let body
      if (tab === 'graph') {
        body = h('div', { className: 'mem-body graph' },
          errorBanner,
          h(GraphTab, { t, onOpen: openRecord, onError: setError }))
      } else if (tab === 'profile') {
        body = h('div', { className: 'mem-body' },
          h('div', { className: 'mem-wrap' },
            errorBanner,
            h(ProfileTab, { t, readOnly, onOpen: openRecord, onToast: setToast, onError: setError })))
      } else if (tab === 'report') {
        body = h('div', { className: 'mem-body' },
          h('div', { className: 'mem-wrap' },
            errorBanner,
            h(ReportTab, { t, stats, onError: setError, onRebuild: rebuildIndex })))
      } else {
        // ── TAB DANH SÁCH: toolbar + capture + Hỏi bộ nhớ + lưới card + phân trang ──
        body = h('div', { className: 'mem-body' },
          h('div', { className: 'mem-wrap' },
            errorBanner,
            h('div', { className: 'mem-toolbar' },
              [['active', t('filter_active')], ['pending_review', t('filter_pending')], ['superseded', t('filter_superseded')], ['all', t('filter_all')]].map(([k, label]) =>
                h('button', { key: k, type: 'button', className: 'mem-chip' + (filter === k && !hits ? ' on' : ''), onClick: () => { setFilter(k); setOffset(0); setHits(null); setViaHits([]); setQuery('') } }, label)),
              !hits ? h('select', { className: 'mem-select', value: typeF, title: t('field_type'), 'aria-label': t('field_type'), onChange: (e) => { setTypeF(e.target.value); setOffset(0) } },
                h('option', { value: '' }, t('type_all')),
                TYPES.map((ty) => h('option', { key: 'ty-' + ty, value: ty }, `${ty}${stats?.byType?.[ty] !== undefined ? ` (${stats.byType[ty]})` : ''}`))) : null,
              !hits ? h('select', { className: 'mem-select', value: scopeF, title: t('field_scope'), 'aria-label': t('field_scope'), onChange: (e) => { setScopeF(e.target.value); setOffset(0) } },
                h('option', { value: '' }, t('scope_all')),
                Object.keys(stats?.byScope ?? {}).sort().map((sc) => h('option', { key: 'sc-' + sc, value: sc }, `${sc} (${stats.byScope[sc]})`))) : null,
              !hits ? h('select', { className: 'mem-select', value: sort, title: t('sort_label'), 'aria-label': t('sort_label'), onChange: (e) => { setSort(e.target.value); setOffset(0) } },
                [['pinned', t('sort_pinned')], ['newest', t('sort_newest')], ['oldest', t('sort_oldest')], ['confidence', t('sort_confidence')]].map(([k, label]) =>
                  h('option', { key: 'sort-' + k, value: k }, label))) : null,
              hits ? h('button', { type: 'button', className: 'mem-chip', onClick: () => { setHits(null); setViaHits([]); setQuery('') } }, t('clear_search')) : null,
              h('span', { className: 'mem-count' }, hits ? `${t('search_results')}: ${hits.length}` : `${total} ${t('page_records')}`)),
            // ── hàng chip THẺ (13/11, port ReMe Memory Tags): bấm để lọc kết quả tìm kiếm ──
            facets.length > 0
              ? h('div', { className: 'mem-tagrow', role: 'group', 'aria-label': t('tags') },
                h('span', { className: 'mem-tagrow-label' }, `${t('tags')}:`),
                facets.slice(0, 18).map((f) =>
                  h('button', {
                    key: 'tag-' + f.tag,
                    type: 'button',
                    className: 'mem-chip mem-tag' + (tagSel.includes(f.tag) ? ' on' : ''),
                    title: `${f.tag} · ${f.count}`,
                    onClick: () => toggleTag(f.tag)
                  }, `${f.tag} ${f.count}`)),
                tagSel.length > 0
                  ? h('button', { type: 'button', className: 'mem-chip mem-tag', onClick: clearTags }, t('clear_search'))
                  : null)
              : null,
            // ── form TẠO KÝ ỨC (GĐ D) — máy chỉ-đọc không render (đường ghi laptop là outbox) ──
            capOpen && !readOnly
              ? h('form', { className: 'mem-panel', onSubmit: submitCapture },
                h('div', { className: 'mem-h3' }, t('capture_title')),
                h('textarea', { className: 'mem-textarea', rows: 2, placeholder: t('capture_statement'), value: capForm.statement, onChange: (e) => setCapForm({ ...capForm, statement: e.target.value }) }),
                h('div', { className: 'mem-formgrid' },
                  h('span', null, t('field_type')),
                  h('select', { className: 'mem-select', value: capForm.type, onChange: (e) => setCapForm({ ...capForm, type: e.target.value }) },
                    TYPES.map((ty) => h('option', { key: 'cap-ty-' + ty, value: ty }, ty))),
                  h('span', null, t('field_scope')),
                  h('input', { className: 'mem-input', value: capForm.scope, placeholder: t('scope_hint'), onChange: (e) => setCapForm({ ...capForm, scope: e.target.value }) }),
                  h('span', null, t('confidence')),
                  h('input', { className: 'mem-input', style: { maxWidth: 120 }, type: 'number', min: 0, max: 1, step: 0.05, value: capForm.confidence, title: t('confidence_hint'), onChange: (e) => setCapForm({ ...capForm, confidence: e.target.value }) }),
                  h('span', null, t('tags')),
                  h('input', { className: 'mem-input', value: capForm.tags, placeholder: t('tags_hint'), onChange: (e) => setCapForm({ ...capForm, tags: e.target.value }) })),
                h('div', { className: 'mem-row', style: { marginTop: 12 } },
                  h('label', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', cursor: 'pointer', fontSize: 12.5, color: 'var(--dsw-alias-label-secondary)' } },
                    h('input', { type: 'checkbox', checked: capForm.pinned, onChange: (e) => setCapForm({ ...capForm, pinned: e.target.checked }) }),
                    t('capture_pinned')),
                  h('button', { className: 'mem-btn primary', type: 'submit', disabled: capBusy }, capBusy ? t('loading') : t('capture_submit')),
                  h('button', { className: 'mem-btn', type: 'button', onClick: () => setCapOpen(false) }, t('cancel'))))
              : null,
            // ── ô Hỏi bộ nhớ (GĐ A) — gấp gọn trong <details> cho đỡ nhồi nhét ──
            h('details', { className: 'mem-reason' },
              h('summary', null, '✦', t('reason_title')),
              h('div', { className: 'mem-reason-body' },
                h('form', { className: 'mem-row', onSubmit: runReason },
                  h('input', { className: 'mem-input', style: { flex: 1, minWidth: 180 }, placeholder: t('reason_placeholder'), value: reasonQ, onChange: (e) => setReasonQ(e.target.value) }),
                  h('button', { className: 'mem-btn primary', type: 'submit', disabled: reasonBusy }, reasonBusy ? t('reason_asking') : t('reason_ask'))),
                reasonErr ? h('div', { className: 'mem-error' }, `${t('error')}: ${reasonErr}`) : null,
                reasonOut
                  ? h('div', { className: 'mem-answer' },
                    reasonOut.answer,
                    (reasonOut.records ?? []).length > 0
                      ? h('div', { style: { marginTop: 9 } },
                        h('div', { className: 'mem-section-label' }, t('reason_sources')),
                        h('div', null, reasonOut.records.map((id) =>
                          h('button', { key: 'reason-' + id, type: 'button', className: 'mem-ref', onClick: () => openRecord(id) }, id))))
                      : null)
                  : null)),
            // ── kết quả tìm kiếm kéo theo cạnh (via) ──
            viaHits && viaHits.length > 0
              ? h('div', null,
                h('div', { className: 'mem-section-label' }, t('via_label')),
                h('div', { className: 'mem-row' },
                  viaHits.map((v) =>
                    h('button', { key: 'via-' + v.id, type: 'button', className: 'mem-chip', onClick: () => openRecord(v.id) },
                      `${v.kind === 'contradicts' ? '⚠ ' : ''}${v.kind} ← ${v.via}: ${String(v.statement).slice(0, 60)}…`))))
              : null,
            // ── lưới card record (UI-DESIGN §3) ──
            shown === null
              ? h('div', { className: 'mem-empty' }, t('loading'))
              : shown.length === 0
                ? h('div', { className: 'mem-empty' }, t('empty'))
                : h('div', { className: 'mem-grid' },
                  shown.map((rec, i) =>
                    h('div', {
                      key: rec.id,
                      className: 'mem-card',
                      role: 'button',
                      tabIndex: 0,
                      style: { animationDelay: `${Math.min(i, 12) * 20}ms` },
                      onClick: () => openRecord(rec.id),
                      onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRecord(rec.id) } }
                    },
                    h('span', { className: 'mem-dot', style: { background: typeColor(rec.type), color: typeColor(rec.type) } }),
                    h('div', { style: { flex: 1, minWidth: 0 } },
                      h('div', { className: 'mem-statement' }, rec.statement),
                      h('div', { className: 'mem-cardmeta' },
                        rec.status !== 'active'
                          ? h('span', { className: 'mem-badge', style: tint(STATUS_COLOR[rec.status] ?? 'var(--dsw-alias-state-idle-primary)') }, t(statusLabelKey(rec.status)))
                          : null,
                        h('span', { className: 'mem-badge', style: tint(scopeColor(rec.scope)) }, rec.scope ?? ''),
                        confBar(t, rec.confidence),
                        dayOf(rec) ? h('span', { title: t('observed_at') }, dayOf(rec)) : null,
                        rec.pinned ? h('span', { className: 'mem-pin', title: t('emphasize') }, '★') : null))))),
            // ── phân trang (GĐ B) — chỉ ở chế độ danh sách ──
            !hits && total > PAGE_SIZE
              ? h('div', { className: 'mem-pager' },
                h('button', { type: 'button', className: 'mem-btn', disabled: offset <= 0, onClick: () => setOffset(Math.max(0, offset - PAGE_SIZE)) }, t('page_prev')),
                h('span', null, `${Math.floor(offset / PAGE_SIZE) + 1} / ${Math.max(1, Math.ceil(total / PAGE_SIZE))} · ${offset + 1}–${Math.min(offset + PAGE_SIZE, total)} / ${total}`),
                h('button', { type: 'button', className: 'mem-btn', disabled: offset + PAGE_SIZE >= total, onClick: () => setOffset(offset + PAGE_SIZE) }, t('page_next')))
              : null))
      }

      return h('div', { className: 'mem-root', onDragOver: (e) => e.preventDefault() },
        header,
        readOnly ? h('div', { className: 'mem-ro-note' }, t('readonly_note')) : null,
        tabBar,
        body,
        // ── Drawer chi tiết (trượt phải + scrim) — danh sách/graph vẫn mounted bên dưới ──
        selected && detail
          ? h('div', { className: 'mem-scrim', onClick: closeDrawer, 'aria-hidden': true })
          : null,
        selected && detail
          ? h(Drawer, {
            t, onClose: closeDrawer, onRefresh: () => openRecord(detail.id),
            content: h(Detail, { t, rec: detail, edges, openSession, openRecord, readOnly, onToast: setToast, onError: setError, onChanged: () => openRecord(detail.id), onDeleted: closeDrawer })
          })
          : null,
        // ── toast góc phải dưới, tự tắt 3s (UI-DESIGN §7) ──
        toast
          ? h('div', { className: 'mem-toast', role: 'status' },
            h('span', null, toast),
            h('button', { type: 'button', className: 'mem-btn icon', onClick: () => setToast(''), title: t('toast_close'), 'aria-label': t('toast_close') }, '✕'))
          : null)
    }

    /** Chi tiết một record: xem / sửa / ghim / duyệt / xoá 2 bước / audit / deep-link. */
    function Detail ({ t, rec, edges, openSession, openRecord, readOnly, onToast, onError, onChanged, onDeleted }) {
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState(rec.statement)
      // GĐ B: sửa đủ confidence/scope/type/tags — nháp tách khỏi statement.
      const [fields, setFields] = useState({ confidence: String(rec.confidence ?? ''), scope: rec.scope ?? 'self', type: rec.type ?? 'fact', tags: (rec.tags ?? []).join(', ') })
      const [confirming, setConfirming] = useState(false)
      const [audit, setAudit] = useState(null)
      const [showAudit, setShowAudit] = useState(false)
      const [copied, setCopied] = useState(false)
      // GĐ D (UI P2): tạo cạnh + đề xuất thay thế. Hooks thêm CUỐI danh sách —
      // giữ nguyên thứ tự 7 hook cũ (test UI giả theo vị trí).
      const [linkOpen, setLinkOpen] = useState(false)
      const [linkForm, setLinkForm] = useState({ target: '', kind: 'related', note: '' })
      const [linkTargets, setLinkTargets] = useState([])
      const [supOpen, setSupOpen] = useState(false)
      const [supForm, setSupForm] = useState({ statement: '', reason: '' })

      useEffect(() => {
        setDraft(rec.statement)
        setFields({ confidence: String(rec.confidence ?? ''), scope: rec.scope ?? 'self', type: rec.type ?? 'fact', tags: (rec.tags ?? []).join(', ') })
        setEditing(false)
        setConfirming(false)
        setLinkOpen(false)
        setSupOpen(false)
      }, [rec.id])

      const sessionId = (typeof rec.source?.ref === 'string' && /^session\/([0-9a-f-]{36})/.exec(rec.source.ref)) ? /^session\/([0-9a-f-]{36})/.exec(rec.source.ref)[1] : null

      const unlink = async (otherId, kind) => {
        try {
          await post('/api/memory/link', { a: rec.id, b: otherId, remove: true })
          onToast(t('unlink_ok'))
          onChanged()
        } catch (e) { onError(`${kind}: ${e.message}`) }
      }

      // GĐ D (UI P2): mở form TẠO CẠNH — nạp sẵn 100 record mới nhất làm danh sách
      // chọn đích (vẫn gõ id tay được cho record cũ hơn). Route /link hiện có, chung impl.
      const openLinkForm = async () => {
        setLinkForm({ target: '', kind: 'related', note: '' })
        setLinkOpen(true)
        setSupOpen(false)
        try {
          const out = await api('/api/memory/records?status=active&sort=newest&limit=100')
          setLinkTargets((out.records ?? []).filter((r) => r.id !== rec.id))
        } catch { /* danh sách phụ trợ lỗi thì vẫn gõ id tay được */ }
      }

      const submitLink = async (e) => {
        e.preventDefault()
        const target = linkForm.target.trim()
        if (target === '' || target === rec.id) { onError(t('link_bad_target')); return }
        try {
          await post('/api/memory/link', {
            a: rec.id, b: target, kind: linkForm.kind,
            ...(linkForm.note.trim() !== '' ? { note: linkForm.note.trim() } : {})
          })
          onToast(t('link_ok'))
          setLinkOpen(false)
          onChanged()
        } catch (err) { onError(err.message) }
      }

      // GĐ D (UI P2): ĐỀ XUẤT THAY THẾ — route /supersede gọi impl.proposeSupersede;
      // record mới pending_review, bản cũ vẫn active tới khi duyệt/tự duyệt đêm.
      const openSupForm = () => {
        setSupForm({ statement: rec.statement, reason: '' })
        setSupOpen(true)
        setLinkOpen(false)
      }

      const submitSupersede = async (e) => {
        e.preventDefault()
        if (supForm.statement.trim() === '' || supForm.reason.trim() === '') { onError(t('supersede_bad')); return }
        try {
          await post('/api/memory/supersede', { old_id: rec.id, statement: supForm.statement.trim(), reason: supForm.reason.trim() })
          onToast(t('supersede_ok'))
          setSupOpen(false)
          onChanged()
        } catch (err) { onError(err.message) }
      }

      // ghi chú cạnh hiện cạnh chip (vì sao có mối nối này — §4.4b note)
      const edgeNotes = (Array.isArray(edges) ? edges : []).filter((e) => e.note)
      const edgeNotesBlock = edgeNotes.length > 0
        ? h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)', marginTop: 6, lineHeight: 1.5 } }, edgeNotes.map((e) => {
            const other = e.src === rec.id ? e.dst : e.src
            return `${other} (${e.kind}): ${e.note}`
          }).join(' · '))
        : null

      const save = async () => {
        try {
          const conf = Number(fields.confidence)
          if (fields.confidence.trim() === '' || !Number.isFinite(conf) || conf < 0 || conf > 1) throw new Error(t('bad_confidence'))
          const tags = fields.tags.split(',').map((s) => s.trim()).filter((s) => s !== '').slice(0, 8)
          await post('/api/memory/correct', {
            id: rec.id, statement: draft, reason: t('edit_reason'),
            confidence: conf, scope: fields.scope.trim(), type: fields.type, tags
          })
          onToast(t('save_ok'))
          setEditing(false)
          onChanged()
        } catch (e) { onError(e.message) }
      }

      // GĐ B: bỏ ghim — route /unpin dùng chung impl.correct (pinned=false), không đụng emphasize.
      const unpin = async () => {
        try {
          await post('/api/memory/unpin', { id: rec.id })
          onToast(t('unpin_ok'))
          onChanged()
        } catch (e) { onError(e.message) }
      }

      const del = async () => {
        try {
          const step1 = await post('/api/memory/forget', { ids: [rec.id] })
          if (step1.needs_confirm !== true || typeof step1.nonce !== 'string') throw new Error(String(step1.error ?? 'bước 1 không trả nonce'))
          await post('/api/memory/forget', { ids: [rec.id], confirm: step1.nonce })
          onToast(t('del_ok'))
          // 12/11: xoá xong đóng Drawer (record không còn — khỏi gọi lại ra 404).
          if (onDeleted) onDeleted()
          else onChanged()
        } catch (e) { onError(e.message) }
      }

      return h('div', { className: 'mem-detail' },
        editing
          ? h('div', null,
            h('textarea', { className: 'mem-textarea', rows: 3, value: draft, onChange: (e) => setDraft(e.target.value) }),
            // GĐ B: sửa đủ confidence / type / scope / tags (API correct đã nhận).
            h('div', { className: 'mem-formgrid' },
              h('span', null, t('confidence')),
              h('input', { className: 'mem-input', style: { maxWidth: 120 }, type: 'number', min: 0, max: 1, step: 0.05, value: fields.confidence, title: t('confidence_hint'), onChange: (e) => setFields({ ...fields, confidence: e.target.value }) }),
              h('span', null, t('field_type')),
              h('select', { className: 'mem-select', value: fields.type, onChange: (e) => setFields({ ...fields, type: e.target.value }) },
                TYPES.map((ty) => h('option', { key: 'edit-ty-' + ty, value: ty }, ty))),
              h('span', null, t('field_scope')),
              h('input', { className: 'mem-input', value: fields.scope, placeholder: t('scope_hint'), onChange: (e) => setFields({ ...fields, scope: e.target.value }) }),
              h('span', null, t('tags')),
              h('input', { className: 'mem-input', value: fields.tags, placeholder: t('tags_hint'), onChange: (e) => setFields({ ...fields, tags: e.target.value }) })),
            h('div', { className: 'mem-row', style: { marginTop: 12 } },
              h('button', { type: 'button', className: 'mem-btn primary', onClick: save }, t('save')),
              h('button', { type: 'button', className: 'mem-btn', onClick: () => { setDraft(rec.statement); setEditing(false) } }, t('cancel'))))
          : h('div', null,
            h('div', { className: 'mem-detail-statement' }, (rec.pinned ? h('span', { className: 'mem-pin' }, '★ ') : null), rec.statement),
            h('div', { style: { marginTop: 9 } }, h(Meta, { t, rec })),
            // GĐ B: máy chỉ-đọc → ẨN toàn bộ nút ghi (sửa/ghim/bỏ ghim/duyệt/xoá).
            readOnly ? null : h('div', { className: 'mem-row', style: { marginTop: 11 } },
              h('button', { type: 'button', className: 'mem-btn', onClick: () => {
                // lấy giá trị MỚI NHẤT từ rec mỗi lần mở sửa (emphasize có thể vừa đổi confidence)
                setDraft(rec.statement)
                setFields({ confidence: String(rec.confidence ?? ''), scope: rec.scope ?? 'self', type: rec.type ?? 'fact', tags: (rec.tags ?? []).join(', ') })
                setEditing(true)
              } }, t('edit')),
              rec.pinned
                ? h('button', { type: 'button', className: 'mem-btn', onClick: unpin }, t('unpin'))
                : h('button', { type: 'button', className: 'mem-btn', onClick: async () => { try { await post('/api/memory/emphasize', { id: rec.id }); onToast(t('emphasize_ok')); onChanged() } catch (e) { onError(e.message) } } }, t('emphasize')),
              rec.status === 'pending_review'
                ? h('button', { type: 'button', className: 'mem-btn primary', onClick: async () => { try { await post('/api/memory/approve', { id: rec.id }); onToast(t('approve_ok')); onChanged() } catch (e) { onError(e.message) } } }, t('approve'))
                : null,
              // GĐ D (UI P2): tạo cạnh + đề xuất thay thế (ẩn cùng khối nút ghi khi readOnly).
              h('button', { type: 'button', className: 'mem-btn' + (linkOpen ? ' primary' : ''), onClick: openLinkForm }, t('link_new')),
              h('button', { type: 'button', className: 'mem-btn' + (supOpen ? ' primary' : ''), onClick: openSupForm }, t('supersede_new')),
              confirming
                ? h('button', { type: 'button', className: 'mem-btn danger', onClick: del }, t('del_yes'))
                : h('button', { type: 'button', className: 'mem-btn', style: { color: 'var(--dsw-alias-state-error-primary)' }, onClick: () => setConfirming(true) }, t('del'))),
            !readOnly && confirming ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-warn-primary)', marginTop: 7 } }, t('del_confirm')) : null),
        // ── GĐ D: form TẠO CẠNH — chọn record đích + loại cạnh + ghi chú ──
        linkOpen && !readOnly
          ? h('form', { className: 'mem-panel', onSubmit: submitLink },
            h('div', { className: 'mem-h3' }, t('link_title')),
            h('div', { className: 'mem-formgrid', style: { marginTop: 0 } },
              h('span', null, t('link_target')),
              h('select', { className: 'mem-select', value: linkTargets.some((r) => r.id === linkForm.target) ? linkForm.target : '', onChange: (e) => setLinkForm({ ...linkForm, target: e.target.value }) },
                h('option', { value: '' }, t('link_pick')),
                linkTargets.map((r) => h('option', { key: 'lt-' + r.id, value: r.id }, `${r.id} — ${String(r.statement).slice(0, 60)}`))),
              h('span', null, ''),
              h('input', { className: 'mem-input', value: linkForm.target, placeholder: t('link_target_ph'), onChange: (e) => setLinkForm({ ...linkForm, target: e.target.value }) }),
              h('span', null, t('link_kind')),
              h('select', { className: 'mem-select', value: linkForm.kind, onChange: (e) => setLinkForm({ ...linkForm, kind: e.target.value }) },
                ['related', 'supports', 'contradicts', 'insight_from'].map((k) => h('option', { key: 'lk-' + k, value: k }, t('kind_' + k))))),
            h('input', { className: 'mem-input', style: { width: '100%', marginTop: 8 }, value: linkForm.note, placeholder: t('link_note'), onChange: (e) => setLinkForm({ ...linkForm, note: e.target.value }) }),
            h('div', { className: 'mem-row', style: { marginTop: 12 } },
              h('button', { className: 'mem-btn primary', type: 'submit' }, t('link_submit')),
              h('button', { className: 'mem-btn', type: 'button', onClick: () => setLinkOpen(false) }, t('cancel'))))
          : null,
        // ── GĐ D: form ĐỀ XUẤT THAY THẾ — bản mới + lý do (bắt buộc) ──
        supOpen && !readOnly
          ? h('form', { className: 'mem-panel', onSubmit: submitSupersede },
            h('div', { className: 'mem-h3' }, t('supersede_title')),
            h('textarea', { className: 'mem-textarea', rows: 2, value: supForm.statement, onChange: (e) => setSupForm({ ...supForm, statement: e.target.value }) }),
            h('input', { className: 'mem-input', style: { width: '100%', marginTop: 8 }, value: supForm.reason, placeholder: t('supersede_reason'), onChange: (e) => setSupForm({ ...supForm, reason: e.target.value }) }),
            h('div', { className: 'mem-row', style: { marginTop: 12 } },
              h('button', { className: 'mem-btn primary', type: 'submit' }, t('supersede_submit')),
              h('button', { className: 'mem-btn', type: 'button', onClick: () => setSupOpen(false) }, t('cancel'))))
          : null,
        h('div', { className: 'mem-kv' },
          h('span', null, 'id'), h('b', null, rec.id),
          h('span', null, t('status')), h('b', null, rec.status),
          h('span', null, t('field_type')), h('b', null, String(rec.type ?? '')),
          h('span', null, t('field_scope')), h('b', null, String(rec.scope ?? '')),
          h('span', null, t('confidence')), h('b', null, String(rec.confidence)),
          h('span', null, t('observed_at')), h('b', null, String(rec.observed_at ?? '')),
          h('span', null, t('tags')), h('b', null, (rec.tags ?? []).join(', '))),
        rec.body ? h('div', null, h('div', { className: 'mem-section-label' }, t('body')), h('pre', { className: 'mem-pre' }, rec.body)) : null,
        rec.source ? h('div', null,
          h('div', { className: 'mem-section-label' }, t('source')),
          h('div', { className: 'mem-kv' },
            h('span', null, 'kind'), h('b', null, String(rec.source.kind ?? '')),
            h('span', null, 'ref'), h('b', null, String(rec.source.ref ?? '')),
            h('span', null, 'at'), h('b', null, String(rec.source.at ?? ''))),
          h('div', { className: 'mem-row', style: { marginTop: 8 } },
            sessionId
              ? h('button', { type: 'button', className: 'mem-btn', onClick: () => { if (openSession) openSession(sessionId) } }, t('open_session'))
              : null,
            h('button', { type: 'button', className: 'mem-btn', onClick: async () => { try { await navigator.clipboard.writeText(String(rec.source?.ref ?? '')); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { } } }, copied ? t('copied') : t('copy_ref'))))
          : null,
        rec.links && Object.keys(rec.links).length > 0
          ? h('div', null,
            h('div', { className: 'mem-section-label' }, t('links')),
            h('div', { className: 'mem-row' },
              Object.entries(rec.links).map(([key, items]) =>
                items.map((item) =>
                  h('button', { key: key + item.id, type: 'button', className: 'mem-chip', onClick: () => openRecord(item.id) },
                    `${key}: ${item.id}${item.missing ? ' (?)' : ''}`)))))
          : null,
        edges && edges.length > 0
          ? h('div', null,
            h('div', { className: 'mem-section-label' }, t('edges')),
            h('div', { className: 'mem-row' },
              edges.map((e) => {
                const other = e.src === rec.id ? e.dst : e.src
                const mine = e.src === rec.id
                return h('span', { key: `edge-${e.src}-${e.dst}-${e.kind}`, style: { display: 'inline-flex', gap: 4, alignItems: 'center' } },
                  h('button', { type: 'button', className: 'mem-chip', onClick: () => openRecord(other) },
                    `${e.kind === 'contradicts' ? '⚠ ' : ''}${e.kind} ${mine ? '→' : '←'} ${other}`),
                  readOnly ? null : h('button', { type: 'button', className: 'mem-chip', style: { padding: '2px 8px' }, title: t('unlink'), onClick: () => unlink(other, e.kind) }, '×'))
              })),
            edgeNotesBlock)
          : null,
        h('div', null,
          h('button', { type: 'button', className: 'mem-btn', onClick: async () => {
            if (showAudit) { setShowAudit(false); return }
            try {
              const out = await api(`/api/memory/audit?id=${encodeURIComponent(rec.id)}`)
              setAudit(out)
              setShowAudit(true)
            } catch (e) { onError(e.message) }
          } }, showAudit ? t('audit_hide') : t('audit_show')),
          showAudit && audit
            ? h('pre', { className: 'mem-pre', style: { marginTop: 8 } },
              (audit.git_log ?? []).join('\n') + '\n\n' + (audit.usage ?? []).join('\n'))
            : null))
    }    /**
     * Tab Graph — đồ thị liên tưởng ĐỘNG kiểu Obsidian: canvas 2D + mô phỏng lực
     * (repulsion / spring / gravity, alpha cooling), KHÔNG import thư viện nào.
     *
     * Vì sao dựng lại (vá lỗi giật hover anh Minh gặp, bản SVG cũ):
     *   - Bản cũ gắn onMouseEnter/Leave → setHover trên TỪNG node: mỗi lần chuột
     *     nhích qua ranh giới node là một lần React re-render toàn bộ cây SVG
     *     (~394 node + hàng trăm cạnh ≈ 1200 phần tử) VÀ chạy lại buildLayout.
     *   - Card thông tin nằm trong flow bên dưới đổi chiều cao khung →
     *     ResizeObserver → setBox → re-render lần nữa (vòng lặp layout).
     *   Nay: canvas vẽ imperatively (requestAnimationFrame); hover/zoom/pan/drag
     *   KHÔNG đụng React (0 setState khi chuột nhích); hit-test bằng grid không
     *   gian; card là overlay absolute (không đổi layout). Mô phỏng chạy đến khi
     *   lắng (alpha < min) rồi DỪNG hẳn RAF — idle không đốt CPU; kéo node hâm
     *   lại alpha.
     *
     * Bố cục: seed TẤT ĐỊNH bằng buildLayout (cụm tròn theo scope — mở lại vẫn
     * thấy cùng một hình), lực mô phỏng nới lỏng cho tự nhiên. Màu node theo
     * scope (theme token resolve sang màu cụ thể cho canvas), cạnh theo loại
     * (contradicts nét đứt). Nhãn hiện khi zoom đủ gần / hover / chạm chọn /
     * tìm thấy, hoặc khi đồ thị ≤25 nút.
     */
    const KIND_COLOR = {
      related: 'var(--dsw-alias-label-secondary)',
      supports: 'var(--dsw-alias-state-success-primary, #2f9e44)',
      contradicts: 'var(--dsh-alias-state-error-primary, var(--dsw-alias-state-error-primary, #e03131))',
      insight_from: 'var(--dsw-alias-brand-primary)'
    }

    // Bảng màu nhóm (scope) — giữ nguyên bảng của bản SVG. Canvas không hiểu
    // CSS var nên resolveCssColor đổi thành màu cụ thể qua getComputedStyle.
    const SCOPE_COLORS = [
      'var(--dsw-alias-brand-primary)', 'var(--dsw-alias-state-success-primary, #2f9e44)',
      'var(--dsw-alias-state-warn-primary, #e8790c)', 'var(--dsh-alias-state-error-primary, var(--dsw-alias-state-error-primary, #e03131))',
      'var(--dsw-alias-label-secondary)', '#7048e8', '#0c8599', '#c2255c'
    ]

    /** 'var(--x, fallback)' → màu cụ thể (đệ quy qua fallback lồng nhau). */
    function resolveCssColor (spec, cs) {
      if (typeof spec !== 'string') return '#888888'
      const m = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]*))?\)$/.exec(spec.trim())
      if (!m) return spec
      let v = ''
      try { v = (cs && cs.getPropertyValue ? cs.getPropertyValue(m[1]) : '').trim() } catch { v = '' }
      if (v && !v.startsWith('var(')) return v
      if (v) return resolveCssColor(v, cs)
      return m[2] ? resolveCssColor(m[2].trim(), cs) : '#888888'
    }

    /**
     * Bố cục cụm tròn TẤT ĐỊNH theo scope — GIỮ NGUYÊN bản SVG, nay làm SEED
     * (điểm khởi đầu) cho mô phỏng lực: mở lại vẫn thấy cùng một hình, lực chỉ
     * nới lỏng chứ không xào lại từ đầu. Mỗi nhóm một góc riêng để nhìn ra ngay
     * "cụm nào đang rời rạc".
     */
    function buildLayout (nodes, edges) {
      const byGroup = new Map()
      for (const n of nodes) {
        if (!byGroup.has(n.scope)) byGroup.set(n.scope, [])
        byGroup.get(n.scope).push(n)
      }
      const groups = [...byGroup.keys()]
      const G = Math.max(1, groups.length)
      // bán kính vòng các cụm: đủ rộng để cụm không đè nhau
      const R = Math.max(200, Math.min(430, 120 + G * 46))
      const pos = new Map()
      groups.forEach((g, gi) => {
        const members = byGroup.get(g).sort((a, b) => (b.degree - a.degree) || a.id.localeCompare(b.id))
        // cụm đặt đều trên vòng lớn; nhóm đầu ở đỉnh
        const ga = (gi / G) * Math.PI * 2 - Math.PI / 2
        const gx = Math.cos(ga) * R
        const gy = Math.sin(ga) * R
        const m = members.length
        if (m === 1) {
          pos.set(members[0].id, { x: gx, y: gy, group: g })
          return
        }
        // bán kính vòng trong cụm — tăng theo số nút nhưng có trần để cụm không nuốt cả khung
        const rr = Math.min(150, 40 + m * 9)
        members.forEach((n, i) => {
          const a = (i / m) * Math.PI * 2 - Math.PI / 2
          pos.set(n.id, { x: gx + Math.cos(a) * rr, y: gy + Math.sin(a) * rr, group: g })
        })
      })
      return { pos, groups, R }
    }

    // Hằng số mô phỏng lực + tương tác (world units / tick).
    const GRAPH_TUNING = {
      alphaMin: 0.001,      // dưới mức này → lắng, DỪNG RAF
      alphaDecay: 0.028,    // ~250 tick (~4s @60fps) từ 1 → lắng
      velocityDecay: 0.6,   // damping vận tốc mỗi tick
      repulsion: 1500,      // lực đẩy cặp (inverse-square, cắt theo cutoff)
      repulseCutoff: 170,   // chỉ đẩy trong bán kính này → grid 3×3 đủ cặp
      cell: 170,            // ô grid không gian (repulsion + hit-test)
      springK: 0.055,       // độ cứng cạnh
      springLen: 95,        // chiều dài nghỉ của cạnh
      gravity: 0.012,       // hút tâm nhẹ (chống trôi)
      cohesion: 0.005,      // hút nhẹ về tâm cụm scope (giữ nhóm đọc được)
      maxV: 45,             // trần vận tốc (chống nổ)
      zoomMin: 0.2, zoomMax: 4,
      labelZoom: 0.9,       // zoom ≥ mức này → hiện nhãn đại trà
      dragAlpha: 0.3        // alpha giữ ấm khi kéo node
    }

    /**
     * Engine đồ thị canvas — vanilla JS, KHÔNG React, KHÔNG thư viện ngoài.
     * Sở hữu: vị trí/vận tốc node, mô phỏng lực, camera (zoom/pan), hover/picked,
     * kéo thả, hit-test grid, vòng RAF, card overlay. React chỉ dựng khung + gọi
     * setQuery/recenter/destroy. Gắn vào canvas.__graph để dò trong DevTools/test.
     */
    /**
     * Engine đồ thị 3D — vanilla JS, KHÔNG React, KHÔNG thư viện ngoài (15/11,
     * thay engine 2D theo yêu cầu anh Minh: "kiểu 3 trục xyz"). Software 3D trên
     * canvas 2D: node có (x,y,z), camera orbit (yaw/pitch) + perspective,
     * depth sort (painter) + fog cạnh, 3 trục XYZ + lưới sàn xz, force layout 3D.
     * Sở hữu: vị trí/vận tốc node, mô phỏng lực, camera, hover/picked, kéo thả,
     * hit-test, vòng RAF, card overlay. React chỉ dựng khung + gọi
     * setQuery/recenter/destroy. Gắn vào canvas.__graph để dò trong DevTools/test.
     * Camera: cam {x,y,k} = pan màn hình + zoom (neo mặt phẳng z2=0); orbit
     * {yaw,pitch} = xoay thế giới; dist = khoảng cách camera (perspective).
     */
    class GraphEngine {
      constructor (canvas, wrap, data, opts) {
        this.canvas = canvas
        this.wrap = wrap
        this.opts = opts ?? {}
        this.destroyed = false
        this.ctx = canvas.getContext ? canvas.getContext('2d') : null
        this.dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1
        this.w = 900; this.h = 620
        this.cam = { x: 0, y: 0, k: 1 }
        this.orbit = { yaw: 0.62, pitch: 0.34 }
        this.dist = 900
        this.baseScale = 1
        this.axesOn = true
        this.rotateOn = true
        this.lastInteract = 0
        this.alpha = 1; this.alphaTarget = 0
        this.dirty = true; this.raf = null
        this.hover = null; this.picked = null
        this.drag = null; this.pinch = null
        this.suppressUntil = 0; this.lastTouch = 0
        this.matched = null
        this._cardId = null; this._cardHover = false
        this._listeners = []; this._winAttached = false
        this._proj = new Map()
        this._frame = () => this.frame()
        this._theme = () => { this.resolveColors(); this.requestDraw() }

        // node động: thêm x/y/z/vx/vy/vz/fx/fy/fz/r/_i vào meta từ API (giữ contract).
        this.nodes = (data.nodes ?? []).map((n, i) => ({
          ...n, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: null, fy: null, fz: null, _i: i,
          r: (n.pinned ? 9 : 6) + Math.min(6, (n.degree ?? 0) * 1.5)
        }))
        this.byId = new Map(this.nodes.map((n) => [n.id, n]))
        this.edges = (data.edges ?? []).filter((e) => this.byId.has(e.src) && this.byId.has(e.dst))
        this.groups = (data.groups ?? []).length > 0 ? [...data.groups] : [...new Set(this.nodes.map((n) => n.scope))].sort()
        this.adj = new Map(this.nodes.map((n) => [n.id, new Set()]))
        for (const e of this.edges) { this.adj.get(e.src)?.add(e.dst); this.adj.get(e.dst)?.add(e.src) }

        // seed 3D tất định: cụm scope đặt trên hướng fibonacci sphere + jitter.
        this.seed3D()
        this.rebuildGrid()
        this.resolveColors()
        this.buildCard()
        this.bind()

        const rect = wrap.getBoundingClientRect ? wrap.getBoundingClientRect() : null
        this.resize((rect && rect.width) || wrap.clientWidth || 900, (rect && rect.height) || wrap.clientHeight || 620)
        this.fitCamera()
        if (typeof ResizeObserver !== 'undefined') {
          this.ro = new ResizeObserver((entries) => {
            const r = entries[0] && entries[0].contentRect
            if (r && r.width > 0 && r.height > 0) this.resize(r.width, r.height)
          })
          this.ro.observe(wrap)
        }
        if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
          this.mo = new MutationObserver(this._theme)
          const moOpts = { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] }
          if (document.documentElement) this.mo.observe(document.documentElement, moOpts)
          if (document.body) this.mo.observe(document.body, moOpts)
        }
        if (typeof window !== 'undefined' && window.matchMedia) {
          try {
            this.mq = window.matchMedia('(prefers-color-scheme: dark)')
            if (this.mq && this.mq.addEventListener) this.mq.addEventListener('change', this._theme)
          } catch { /* matchMedia lỗi thì bỏ qua, MutationObserver vẫn cân theme */ }
        }
        canvas.__graph = this
        this.requestDraw()
      }

      /** PRNG tất định (mulberry32) — seed layout không đổi giữa các lần dựng. */
      static rng (seed) {
        let a = seed >>> 0
        return () => {
          a |= 0; a = (a + 0x6D2B79F5) | 0
          let t = Math.imul(a ^ (a >>> 15), 1 | a)
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296
        }
      }
      seed3D () {
        const G = this.groups.length || 1
        const centers = new Map()
        const golden = Math.PI * (3 - Math.sqrt(5))
        this.groups.forEach((g, i) => {
          const y = 1 - (2 * (i + 0.5)) / G
          const rad = Math.sqrt(Math.max(0, 1 - y * y))
          const th = golden * i
          centers.set(g, { x: Math.cos(th) * rad * 235, y: y * 190, z: Math.sin(th) * rad * 235 })
        })
        for (const n of this.nodes) {
          const rnd = GraphEngine.rng((n._i + 1) * 2654435761)
          const c = centers.get(n.scope) ?? { x: 0, y: 0, z: 0 }
          n.x = c.x + (rnd() - 0.5) * 170
          n.y = c.y + (rnd() - 0.5) * 170
          n.z = c.z + (rnd() - 0.5) * 170
        }
      }

      // ── listener helpers (gỡ sạch khi destroy) ──
      on (target, type, fn, opts) {
        if (!target || !target.addEventListener) return
        target.addEventListener(type, fn, opts)
        this._listeners.push([target, type, fn, opts])
      }
      attachWindow () {
        if (this._winAttached || typeof window === 'undefined' || !window.addEventListener) return
        window.addEventListener('mousemove', this._winMove)
        window.addEventListener('mouseup', this._winUp)
        this._winAttached = true
      }
      detachWindow () {
        if (!this._winAttached || typeof window === 'undefined' || !window.removeEventListener) return
        window.removeEventListener('mousemove', this._winMove)
        window.removeEventListener('mouseup', this._winUp)
        this._winAttached = false
      }

      // ── toạ độ 3D → 2D ──
      local (p) {
        const r = this.canvas.getBoundingClientRect ? this.canvas.getBoundingClientRect() : { left: 0, top: 0 }
        return { x: (p.clientX ?? 0) - (r.left ?? 0), y: (p.clientY ?? 0) - (r.top ?? 0) }
      }
      /** Chiếu node: xoay yaw (quanh Y) → pitch (quanh X) → perspective. */
      project (n) {
        const cy = Math.cos(this.orbit.yaw); const sy = Math.sin(this.orbit.yaw)
        const cp = Math.cos(this.orbit.pitch); const sp = Math.sin(this.orbit.pitch)
        const x1 = n.x * cy + n.z * sy
        const z1 = -n.x * sy + n.z * cy
        const y2 = n.y * cp - z1 * sp
        const z2 = n.y * sp + z1 * cp
        const p = this.dist / Math.max(80, this.dist + z2)
        const S = this.baseScale * this.cam.k
        return {
          sx: this.w / 2 + this.cam.x + x1 * p * S,
          sy: this.h / 2 + this.cam.y - y2 * p * S,
          p, z2, sr: Math.max(1.5, n.r * p * S)
        }
      }
      toScreen (n) { const pr = this.project(n); return { x: pr.sx, y: pr.sy } }
      screenRadius (n) { return this.project(n).sr }
      /**
       * Nghịch chiếu điểm màn hình về world. node != null → nghịch tại độ sâu
       * của node đó (kéo node bám con trỏ); mặc định tại mặt phẳng z2=0
       * (neo zoom — mặt phẳng này affine theo cam.k nên anchor chính xác).
       */
      toWorld (p, node) {
        const z2 = node ? this.project(node).z2 : 0
        const pfac = this.dist / Math.max(80, this.dist + z2)
        const S = this.baseScale * this.cam.k * pfac
        const x1 = (p.x - this.w / 2 - this.cam.x) / S
        const y2 = -(p.y - this.h / 2 - this.cam.y) / S
        const cp = Math.cos(this.orbit.pitch); const sp = Math.sin(this.orbit.pitch)
        const cy = Math.cos(this.orbit.yaw); const sy = Math.sin(this.orbit.yaw)
        const y = y2 * cp + z2 * sp
        const z1 = -y2 * sp + z2 * cp
        return { x: x1 * cy - z1 * sy, y, z: x1 * sy + z1 * cy }
      }

      // ── grid không gian 3D: repulsion cutoff + hit-test ──
      rebuildGrid () {
        const g = new Map()
        const C = GRAPH_TUNING.cell
        for (const n of this.nodes) {
          const key = Math.floor(n.x / C) + ',' + Math.floor(n.y / C) + ',' + Math.floor(n.z / C)
          let arr = g.get(key)
          if (!arr) { arr = []; g.set(key, arr) }
          arr.push(n)
        }
        this.grid = g
      }
      hitTest (px, py) {
        // Ưu tiên node có TÂM gần con trỏ nhất (3D chiếu chồng nhau — chọn
        // theo độ sâu sẽ trượt node bị che); hòa khoảng cách thì lấy node gần camera.
        let best = null; let bestD = Infinity; let bestZ = Infinity
        for (const n of this.nodes) {
          const pr = this.project(n)
          const d = Math.hypot(pr.sx - px, pr.sy - py)
          if (d <= pr.sr + 4 && (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && pr.z2 < bestZ))) { best = n; bestD = d; bestZ = pr.z2 }
        }
        return best
      }

      // ── vòng RAF: chỉ chạy khi mô phỏng / xoay idle / có yêu cầu vẽ ──
      reheat (a) { this.alpha = Math.max(this.alpha, a); this.schedule() }
      requestDraw () { this.dirty = true; this.schedule() }
      schedule () {
        if (this.raf != null || this.destroyed || typeof requestAnimationFrame !== 'function') return
        this.raf = requestAnimationFrame(this._frame)
      }
      frame () {
        this.raf = null
        if (this.destroyed) return
        const sim = this.alpha > 0
        if (sim) this.tick()
        // xoay chậm khi idle (tắt bằng nút hoặc khi tương tác gần đây).
        const idleSpin = this.rotateOn && !sim && !this.drag && (Date.now() - this.lastInteract > 4000)
        if (idleSpin) { this.orbit.yaw += 0.0006; this.dirty = true }
        if (sim || this.dirty) { this.dirty = false; this.draw() }
        if (this.alpha > 0 || idleSpin) this.schedule()
      }

      /** Một tick mô phỏng lực 3D: alpha cooling → repulsion(grid 3D) → spring → gravity/cohesion → integrate. */
      tick () {
        if (this.alpha <= 0) return
        const T = GRAPH_TUNING
        this.alpha += (this.alphaTarget - this.alpha) * T.alphaDecay
        if (this.alpha < T.alphaMin && this.alphaTarget === 0) this.alpha = 0
        const a = this.alpha
        const nodes = this.nodes
        this.rebuildGrid()
        if (a <= 0) return
        const cent = new Map()
        for (const n of nodes) {
          let c = cent.get(n.scope)
          if (!c) { c = { x: 0, y: 0, z: 0, m: 0 }; cent.set(n.scope, c) }
          c.x += n.x; c.y += n.y; c.z += n.z; c.m++
        }
        for (const c of cent.values()) { c.x /= c.m; c.y /= c.m; c.z /= c.m }
        const cut2 = T.repulseCutoff * T.repulseCutoff
        const C = T.cell
        for (const n of nodes) {
          const cx = Math.floor(n.x / C); const cy = Math.floor(n.y / C); const cz = Math.floor(n.z / C)
          for (let gx = cx - 1; gx <= cx + 1; gx++) {
            for (let gy = cy - 1; gy <= cy + 1; gy++) {
              for (let gz = cz - 1; gz <= cz + 1; gz++) {
                const arr = this.grid.get(gx + ',' + gy + ',' + gz)
                if (!arr) continue
                for (const m of arr) {
                  if (m._i <= n._i) continue
                  let dx = m.x - n.x; let dy = m.y - n.y; let dz = m.z - n.z
                  let d2 = dx * dx + dy * dy + dz * dz
                  if (d2 > cut2) continue
                  if (d2 < 1e-6) { dx = 0.01 * ((n._i % 7) - 3); dy = 0.01 * ((m._i % 5) - 2); dz = 0.01 * ((n._i % 3) - 1); d2 = dx * dx + dy * dy + dz * dz || 1e-6 }
                  const d = Math.sqrt(d2)
                  const f = (T.repulsion * a) / d2
                  const ux = dx / d; const uy = dy / d; const uz = dz / d
                  n.vx -= ux * f; n.vy -= uy * f; n.vz -= uz * f
                  m.vx += ux * f; m.vy += uy * f; m.vz += uz * f
                }
              }
            }
          }
        }
        for (const e of this.edges) {
          const s = this.byId.get(e.src); const t2 = this.byId.get(e.dst)
          const dx = t2.x - s.x; const dy = t2.y - s.y; const dz = t2.z - s.z
          const d = Math.max(0.01, Math.sqrt(dx * dx + dy * dy + dz * dz))
          const f = T.springK * (d - T.springLen) * a
          const ux = dx / d; const uy = dy / d; const uz = dz / d
          s.vx += ux * f; s.vy += uy * f; s.vz += uz * f
          t2.vx -= ux * f; t2.vy -= uy * f; t2.vz -= uz * f
        }
        for (const n of nodes) {
          n.vx -= n.x * T.gravity * a
          n.vy -= n.y * T.gravity * a
          n.vz -= n.z * T.gravity * a
          const c = cent.get(n.scope)
          if (c) { n.vx += (c.x - n.x) * T.cohesion * a; n.vy += (c.y - n.y) * T.cohesion * a; n.vz += (c.z - n.z) * T.cohesion * a }
          n.vx *= T.velocityDecay; n.vy *= T.velocityDecay; n.vz *= T.velocityDecay
          const sp = Math.sqrt(n.vx * n.vx + n.vy * n.vy + n.vz * n.vz)
          if (sp > T.maxV) { const s2 = T.maxV / sp; n.vx *= s2; n.vy *= s2; n.vz *= s2 }
          n.x += n.vx; n.y += n.vy; n.z += n.vz
          if (n.fx != null) { n.x = n.fx; n.y = n.fy; n.z = n.fz; n.vx = 0; n.vy = 0; n.vz = 0 }
        }
      }

      // ── camera ──
      fitCamera () {
        this.cam.x = 0; this.cam.y = 0; this.cam.k = 1
        if (this.nodes.length === 0) { this.dist = 900; return }
        let R = 1
        for (const n of this.nodes) R = Math.max(R, Math.sqrt(n.x * n.x + n.y * n.y + n.z * n.z))
        this.dist = Math.max(420, R * 2.6)
        // fit zoom theo bbox CHIẾU (perspective) — chiếu ở k=1 rồi co về khung.
        let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity
        for (const n of this.nodes) {
          const pr = this.project(n)
          minX = Math.min(minX, pr.sx); maxX = Math.max(maxX, pr.sx)
          minY = Math.min(minY, pr.sy); maxY = Math.max(maxY, pr.sy)
        }
        const mx = Math.min(130, Math.round(this.w * 0.16))
        const my = Math.min(60, Math.round(this.h * 0.12))
        const bw = Math.max(1, maxX - minX); const bh = Math.max(1, maxY - minY)
        // trần 0.85: fit luôn dưới ngưỡng nhãn đại trà (0.9) + thoáng chỗ cho trục XYZ.
        const k = Math.min(0.85, (this.w - 2 * mx) / bw, (this.h - 2 * my) / bh)
        this.cam.k = Math.min(GRAPH_TUNING.zoomMax, Math.max(GRAPH_TUNING.zoomMin, k))
        this.cam.x = (this.w / 2 - (minX + maxX) / 2) * this.cam.k
        this.cam.y = (this.h / 2 - (minY + maxY) / 2) * this.cam.k
      }
      recenter () { this.orbit.yaw = 0.62; this.orbit.pitch = 0.34; this.fitCamera(); this.requestDraw() }
      toggleAxes () { this.axesOn = !this.axesOn; this.requestDraw(); return this.axesOn }
      toggleRotate () { this.rotateOn = !this.rotateOn; this.lastInteract = 0; this.requestDraw(); return this.rotateOn }
      zoomAt (px, py, factor) {
        const k0 = this.cam.k
        const k = Math.min(GRAPH_TUNING.zoomMax, Math.max(GRAPH_TUNING.zoomMin, k0 * factor))
        if (k === k0) return
        // neo mặt phẳng z2=0 (affine theo k) — điểm dưới con trỏ bất biến.
        this.cam.x = px - this.w / 2 - (px - this.w / 2 - this.cam.x) * (k / k0)
        this.cam.y = py - this.h / 2 - (py - this.h / 2 - this.cam.y) * (k / k0)
        this.cam.k = k
        this.requestDraw()
      }
      resize (w, h) {
        this.w = Math.max(320, Math.round(w || 900))
        this.h = Math.max(300, Math.round(h || 620))
        this.baseScale = Math.min(this.w, this.h) / 620
        this.dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1
        this.canvas.width = Math.round(this.w * this.dpr)
        this.canvas.height = Math.round(this.h * this.dpr)
        this.requestDraw()
      }

      // ── màu theme (canvas cần màu cụ thể, không dùng var()) ──
      resolveColors () {
        let cs = null
        try {
          if (typeof getComputedStyle === 'function' && typeof document !== 'undefined' && document.documentElement) {
            cs = getComputedStyle(document.documentElement)
          }
        } catch { cs = null }
        const get = (spec) => resolveCssColor(spec, cs)
        this.colors = {
          bg: get('var(--dsw-alias-bg-layer-1, #141414)'),
          label: get('var(--dsw-alias-label-primary, #e6e6e6)'),
          ring: get('var(--dsw-alias-label-primary, #e6e6e6)'),
          pinned: get('var(--dsw-alias-state-warn-primary, gold)'),
          edge: get('var(--dsw-alias-border-l1, #444444)'),
          kind: Object.fromEntries(Object.entries(KIND_COLOR).map(([k, v]) => [k, get(v)])),
          scope: SCOPE_COLORS.map(get),
          axisX: get('var(--dsw-alias-state-error-primary, #f87171)'),
          axisY: get('var(--dsw-alias-state-success-primary, #4ade80)'),
          axisZ: get('var(--dsw-alias-brand-primary, #60a5fa)')
        }
        this.scopeColor = new Map(this.groups.map((g, i) => [g, this.colors.scope[i % this.colors.scope.length]]))
      }

      // ── card overlay (DOM thuần, absolute → không đổi layout khung) ──
      buildCard () {
        if (typeof document === 'undefined' || !document.createElement) { this.card = null; return }
        const card = document.createElement('div')
        card.style.cssText = 'position:absolute;left:12px;bottom:12px;z-index:3;display:none;max-width:min(420px,72%);box-sizing:border-box;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:0 4px 16px rgba(0,0,0,.25);cursor:pointer;font-size:12px;line-height:1.45'
        const st = document.createElement('div')
        st.style.cssText = 'font-size:13px;line-height:1.45;max-height:4.35em;overflow:hidden'
        const meta = document.createElement('div')
        meta.style.cssText = 'margin-top:4px;color:var(--dsw-alias-label-secondary);display:flex;gap:8px;flex-wrap:wrap'
        const btn = document.createElement('button')
        btn.style.cssText = 'margin-top:8px;border:none;background:var(--dsw-alias-brand-primary);color:#fff;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer'
        card.appendChild(st); card.appendChild(meta); card.appendChild(btn)
        card.addEventListener('mouseenter', () => { this._cardHover = true })
        card.addEventListener('mouseleave', () => { this._cardHover = false; this.updateCard() })
        card.addEventListener('click', () => { if (this._cardId) this.opts.onOpen?.(this._cardId) })
        btn.addEventListener('click', (e) => { if (e && e.stopPropagation) e.stopPropagation(); if (this._cardId) this.opts.onOpen?.(this._cardId) })
        this.card = card; this.cardSt = st; this.cardMeta = meta; this.cardBtn = btn
        if (this.wrap && this.wrap.appendChild) this.wrap.appendChild(card)
      }
      updateCard () {
        if (!this.card) return
        const id = this.hover ?? this.picked ?? (this._cardHover ? this._cardId : null)
        const n = id ? this.byId.get(id) : null
        if (!n) { this.card.style.display = 'none'; this._cardId = null; return }
        if (this._cardId === n.id) return
        this._cardId = n.id
        const t = this.opts.t ?? ((k) => k)
        this.cardSt.textContent = n.label
        const statusKey = n.status === 'pending_review' ? 'filter_pending' : n.status === 'active' ? 'filter_active' : n.status === 'expired' ? 'filter_expired' : 'filter_superseded'
        this.cardMeta.textContent = `${t(statusKey)} · ${n.scope} · ${n.type} · ${t('confidence')}: ${n.confidence}`
        this.cardBtn.textContent = t('graph_open')
        this.card.style.display = 'block'
      }

      // ── gắn tương tác (mouse + touch + wheel) lên canvas, KHÔNG qua React ──
      bind () {
        const c = this.canvas
        this._winMove = (e) => this.dragMove(e)
        this._winUp = (e) => this.dragEnd(e)
        this.on(c, 'mousedown', (e) => this.mouseDown(e))
        this.on(c, 'mousemove', (e) => this.mouseMoveHover(e))
        this.on(c, 'mouseleave', (e) => this.mouseLeave(e))
        this.on(c, 'wheel', (e) => this.wheel(e), { passive: false })
        this.on(c, 'contextmenu', (e) => { if (e.preventDefault) e.preventDefault() })
        this.on(c, 'dblclick', (e) => this.dblClick(e))
        this.on(c, 'touchstart', (e) => this.touchStart(e), { passive: false })
        this.on(c, 'touchmove', (e) => this.touchMove(e), { passive: false })
        this.on(c, 'touchend', (e) => this.touchEnd(e))
        this.on(c, 'touchcancel', (e) => this.touchEnd(e))
      }

      mouseDown (e) {
        const btn = e.button ?? 0
        if (btn !== 0 && btn !== 1 && btn !== 2) return
        if (e.preventDefault) e.preventDefault()
        this.lastInteract = Date.now()
        const p = this.local(e)
        const n = btn === 0 ? this.hitTest(p.x, p.y) : null
        if (n) {
          this.drag = { mode: 'node', node: n, x0: p.x, y0: p.y, moved: false }
          n.fx = n.x; n.fy = n.y; n.fz = n.z
          this.alphaTarget = GRAPH_TUNING.dragAlpha
          this.reheat(GRAPH_TUNING.dragAlpha)
        } else if (btn === 0) {
          this.drag = { mode: 'orbit', x0: p.x, y0: p.y, yaw0: this.orbit.yaw, pitch0: this.orbit.pitch, moved: false }
        } else {
          this.drag = { mode: 'pan', x0: p.x, y0: p.y, cx0: this.cam.x, cy0: this.cam.y, moved: false }
        }
        this.canvas.style.cursor = 'grabbing'
        this.attachWindow()
      }
      dragMove (e) {
        const d = this.drag
        if (!d) return
        this.lastInteract = Date.now()
        const p = this.local(e)
        if (Math.abs(p.x - d.x0) + Math.abs(p.y - d.y0) > 3) d.moved = true
        if (d.mode === 'node') {
          const w = this.toWorld(p, d.node)
          d.node.fx = w.x; d.node.fy = w.y; d.node.fz = w.z
          d.node.x = w.x; d.node.y = w.y; d.node.z = w.z
          d.node.vx = 0; d.node.vy = 0; d.node.vz = 0
          this.rebuildGrid(); this.reheat(GRAPH_TUNING.dragAlpha); this.requestDraw()
        } else if (d.mode === 'orbit') {
          this.orbit.yaw = d.yaw0 + (p.x - d.x0) * 0.005
          this.orbit.pitch = Math.max(-1.45, Math.min(1.45, d.pitch0 + (p.y - d.y0) * 0.005))
          this.requestDraw()
        } else {
          this.cam.x = d.cx0 + (p.x - d.x0); this.cam.y = d.cy0 + (p.y - d.y0)
          this.requestDraw()
        }
      }
      dragEnd () {
        const d = this.drag
        this.detachWindow()
        this.drag = null
        this.canvas.style.cursor = this.hover ? 'pointer' : 'grab'
        if (!d) return
        if (d.mode === 'node') {
          d.node.fx = null; d.node.fy = null; d.node.fz = null
          this.alphaTarget = 0
          if (!d.moved) this.activate(d.node, false)
          else this.suppressUntil = Date.now() + 350
        } else {
          if (!d.moved && d.mode === 'orbit') { this.picked = null; this.updateCard(); this.requestDraw() }
          else this.suppressUntil = Date.now() + 350
        }
      }
      mouseMoveHover (e) {
        if (this.drag) return
        const p = this.local(e)
        const n = this.hitTest(p.x, p.y)
        const id = n ? n.id : null
        const cur = n ? 'pointer' : 'grab'
        if (this.canvas.style.cursor !== cur) this.canvas.style.cursor = cur
        if (id !== this.hover) { this.hover = id; this.updateCard(); this.requestDraw() }
      }
      mouseLeave (e) {
        if (this.drag) return
        const to = e && e.relatedTarget
        if (to && this.card && (this.card === to || (this.card.contains && this.card.contains(to)))) {
          this.hover = null; this.requestDraw(); return
        }
        if (this.hover !== null) { this.hover = null; this.updateCard(); this.requestDraw() }
        this.canvas.style.cursor = 'grab'
      }
      wheel (e) {
        if (e.preventDefault) e.preventDefault()
        this.lastInteract = Date.now()
        const p = this.local(e)
        this.zoomAt(p.x, p.y, e.deltaY < 0 ? 1.12 : 0.89)
      }
      dblClick (e) {
        const p = this.local(e)
        const n = this.hitTest(p.x, p.y)
        if (!n) return
        this.lastInteract = Date.now()
        // focus node vào giữa: pan màn hình bù đúng vị trí chiếu của node.
        const pr = this.project(n)
        this.cam.x += this.w / 2 - pr.sx
        this.cam.y += this.h / 2 - pr.sy
        this.picked = n.id
        this.updateCard(); this.requestDraw()
      }

      touchStart (e) {
        if (e.preventDefault) e.preventDefault()
        this.lastTouch = Date.now(); this.lastInteract = Date.now()
        const ts = e.touches ?? []
        if (ts.length === 1) {
          const p = this.local(ts[0])
          const n = this.hitTest(p.x, p.y)
          if (n) {
            this.drag = { mode: 'node', node: n, x0: p.x, y0: p.y, moved: false }
            n.fx = n.x; n.fy = n.y; n.fz = n.z
            this.alphaTarget = GRAPH_TUNING.dragAlpha
            this.reheat(GRAPH_TUNING.dragAlpha)
          } else {
            this.drag = { mode: 'orbit', x0: p.x, y0: p.y, yaw0: this.orbit.yaw, pitch0: this.orbit.pitch, moved: false }
          }
          this.pinch = null
        } else if (ts.length >= 2) {
          if (this.drag && this.drag.mode === 'node') { this.drag.node.fx = null; this.drag.node.fy = null; this.drag.node.fz = null; this.alphaTarget = 0 }
          this.drag = null
          const a = this.local(ts[0]); const b = this.local(ts[1])
          this.pinch = { dist0: Math.hypot(a.x - b.x, a.y - b.y) || 1, k0: this.cam.k, mx0: (a.x + b.x) / 2, my0: (a.y + b.y) / 2, cx0: this.cam.x, cy0: this.cam.y }
        }
      }
      touchMove (e) {
        if (e.preventDefault) e.preventDefault()
        this.lastTouch = Date.now(); this.lastInteract = Date.now()
        const ts = e.touches ?? []
        if (this.pinch && ts.length >= 2) {
          const a = this.local(ts[0]); const b = this.local(ts[1])
          const dist = Math.hypot(a.x - b.x, a.y - b.y)
          const mx = (a.x + b.x) / 2; const my = (a.y + b.y) / 2
          const k = Math.min(GRAPH_TUNING.zoomMax, Math.max(GRAPH_TUNING.zoomMin, this.pinch.k0 * (dist / this.pinch.dist0)))
          this.cam.x = mx - this.pinch.mx0 + this.pinch.cx0
          this.cam.y = my - this.pinch.my0 + this.pinch.cy0
          this.cam.k = k
          this.requestDraw()
        } else if (this.drag && ts.length === 1) {
          const p = this.local(ts[0])
          const d = this.drag
          if (Math.abs(p.x - d.x0) + Math.abs(p.y - d.y0) > 8) d.moved = true
          if (d.mode === 'node') {
            const w = this.toWorld(p, d.node)
            d.node.fx = w.x; d.node.fy = w.y; d.node.fz = w.z
            d.node.x = w.x; d.node.y = w.y; d.node.z = w.z
            d.node.vx = 0; d.node.vy = 0; d.node.vz = 0
            this.rebuildGrid(); this.reheat(GRAPH_TUNING.dragAlpha); this.requestDraw()
          } else if (d.mode === 'orbit') {
            this.orbit.yaw = d.yaw0 + (p.x - d.x0) * 0.005
            this.orbit.pitch = Math.max(-1.45, Math.min(1.45, d.pitch0 + (p.y - d.y0) * 0.005))
            this.requestDraw()
          } else {
            this.cam.x = d.cx0 + (p.x - d.x0); this.cam.y = d.cy0 + (p.y - d.y0)
            this.requestDraw()
          }
        }
      }
      touchEnd (e) {
        this.lastTouch = Date.now(); this.lastInteract = Date.now()
        const ts = e.touches ?? []
        if (this.pinch) {
          if (ts.length < 2) {
            this.pinch = null
            this.suppressUntil = Date.now() + 350
            if (ts.length === 1) {
              const p = this.local(ts[0])
              this.drag = { mode: 'pan', x0: p.x, y0: p.y, cx0: this.cam.x, cy0: this.cam.y, moved: true }
            }
          }
          return
        }
        const d = this.drag
        if (d && ts.length === 0) {
          this.drag = null
          if (d.mode === 'node') {
            d.node.fx = null; d.node.fy = null; d.node.fz = null; this.alphaTarget = 0
            if (!d.moved) this.activate(d.node, true)
            else this.suppressUntil = Date.now() + 350
          } else {
            if (!d.moved && d.mode === 'orbit') { this.picked = null; this.updateCard(); this.requestDraw() }
            else this.suppressUntil = Date.now() + 350
          }
        } else if (d && ts.length > 0) {
          const p = this.local(ts[0])
          if (d.mode === 'node') { d.node.fx = null; d.node.fy = null; d.node.fz = null; this.alphaTarget = 0 }
          this.drag = { mode: 'pan', x0: p.x, y0: p.y, cx0: this.cam.x, cy0: this.cam.y, moved: true }
        }
      }
      activate (node, isTouch) {
        if (Date.now() < this.suppressUntil) return
        if (isTouch || Date.now() - this.lastTouch < 500) {
          this.picked = node.id
          this.updateCard(); this.requestDraw()
        } else {
          this.opts.onOpen?.(node.id)
        }
      }

      setQuery (q) {
        const s = String(q ?? '').trim().toLowerCase()
        this.matched = s === '' ? null : new Set(this.nodes.filter((n) => `${n.label} ${n.scope} ${n.type} ${n.id}`.toLowerCase().includes(s)).map((n) => n.id))
        this.requestDraw()
      }

      // ── trục XYZ + lưới sàn (vẽ bằng strokeText để không lẫn nhãn node) ──
      drawAxes (ctx) {
        let R = 1
        for (const n of this.nodes) R = Math.max(R, Math.sqrt(n.x * n.x + n.y * n.y + n.z * n.z))
        R = Math.ceil(R / 100) * 100
        const P = (x, y, z) => this.project({ x, y, z })
        const step = R / 4
        // lưới sàn xz tại y = -R (mờ nhưng đọc được hình chiếu).
        ctx.globalAlpha = 0.14
        ctx.strokeStyle = this.colors.label
        ctx.lineWidth = 1
        for (let v = -R; v <= R + 1e-6; v += step) {
          let a = P(v, -R, -R); let b = P(v, -R, R)
          ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke()
          a = P(-R, -R, v); b = P(R, -R, v)
          ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke()
        }
        // 3 trục + ticks + nhãn.
        const axes = [
          { dir: [1, 0, 0], color: this.colors.axisX, label: 'X' },
          { dir: [0, 1, 0], color: this.colors.axisY, label: 'Y' },
          { dir: [0, 0, 1], color: this.colors.axisZ, label: 'Z' }
        ]
        ctx.font = '10px system-ui, -apple-system, sans-serif'
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'center'
        ctx.lineJoin = 'round'
        for (const ax of axes) {
          const [dx, dy, dz] = ax.dir
          const o = P(0, 0, 0); const e = P(dx * R, dy * R, dz * R)
          ctx.globalAlpha = 0.5
          ctx.strokeStyle = ax.color
          ctx.lineWidth = 1.4
          ctx.beginPath(); ctx.moveTo(o.sx, o.sy); ctx.lineTo(e.sx, e.sy); ctx.stroke()
          // mũi tên nhỏ ở đầu trục.
          const ang = Math.atan2(e.sy - o.sy, e.sx - o.sx)
          ctx.beginPath()
          ctx.moveTo(e.sx, e.sy)
          ctx.lineTo(e.sx - 7 * Math.cos(ang - 0.4), e.sy - 7 * Math.sin(ang - 0.4))
          ctx.moveTo(e.sx, e.sy)
          ctx.lineTo(e.sx - 7 * Math.cos(ang + 0.4), e.sy - 7 * Math.sin(ang + 0.4))
          ctx.stroke()
          // ticks.
          for (let v = step; v <= R + 1e-6; v += step) {
            const t1 = P(dx * v, dy * v, dz * v)
            ctx.globalAlpha = 0.3
            ctx.beginPath(); ctx.arc(t1.sx, t1.sy, 1.5, 0, Math.PI * 2); ctx.stroke()
          }
          ctx.globalAlpha = 0.75
          ctx.lineWidth = 3
          ctx.strokeStyle = this.colors.bg
          ctx.strokeText(ax.label, e.sx + 10 * Math.cos(ang), e.sy + 10 * Math.sin(ang))
          ctx.strokeStyle = ax.color
          ctx.lineWidth = 1.2
          ctx.strokeText(ax.label, e.sx + 10 * Math.cos(ang), e.sy + 10 * Math.sin(ang))
        }
        ctx.globalAlpha = 1
        ctx.textAlign = 'left'
      }

      // ── vẽ canvas 3D (chỉ gọi khi cần) ──
      draw () {
        const ctx = this.ctx
        if (!ctx || this.destroyed) return
        const W = this.w; const H = this.h
        const T = GRAPH_TUNING
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
        ctx.clearRect(0, 0, W, H)
        ctx.fillStyle = this.colors.bg
        ctx.fillRect(0, 0, W, H)
        if (this.axesOn && this.nodes.length > 0) this.drawAxes(ctx)
        const hoverId = this.hover ?? this.picked
        const hood = hoverId ? this.adj.get(hoverId) : null
        const matched = this.matched
        const TAU = Math.PI * 2
        // chiếu toàn bộ node một lần (cache cho draw + hit-test kế tiếp).
        const proj = new Map()
        for (const n of this.nodes) proj.set(n.id, this.project(n))
        this._proj = proj
        const pad = 80
        const inView = (pr) => pr.sx > -pad && pr.sx < W + pad && pr.sy > -pad && pr.sy < H + pad
        const fog = (z2) => Math.max(0.3, Math.min(1, 1.18 - z2 / (this.dist * 1.5)))
        // cạnh (dưới node, fog theo độ sâu trung bình).
        ctx.lineCap = 'round'
        for (const e of this.edges) {
          const a = proj.get(e.src); const b = proj.get(e.dst)
          if (!a || !b) continue
          if (!inView(a) && !inView(b)) continue
          let alpha = 0.7 * fog((a.z2 + b.z2) / 2)
          if (matched && !(matched.has(e.src) && matched.has(e.dst))) alpha = 0.08
          else if (hoverId && e.src !== hoverId && e.dst !== hoverId) alpha = 0.12
          ctx.globalAlpha = alpha
          ctx.strokeStyle = this.colors.kind[e.kind] ?? this.colors.edge
          ctx.lineWidth = e.kind === 'contradicts' ? 1.8 : (hoverId && (e.src === hoverId || e.dst === hoverId) ? 1.8 : 1.1)
          ctx.setLineDash(e.kind === 'contradicts' ? [4, 3] : [])
          ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke()
        }
        ctx.setLineDash([])
        // node: painter's algorithm — xa vẽ trước, gần vẽ sau.
        const ordered = [...this.nodes].sort((a, b) => proj.get(b.id).z2 - proj.get(a.id).z2)
        for (const n of ordered) {
          const pr = proj.get(n.id)
          if (!inView(pr)) continue
          const isFocus = n.id === hoverId
          let alpha = n.active === false ? 0.35 : 1
          if (matched && !matched.has(n.id)) alpha = 0.12
          else if (hoverId && !isFocus && !(hood && hood.has(n.id))) alpha = 0.25
          ctx.globalAlpha = alpha
          const fill = this.scopeColor.get(n.scope) ?? this.colors.edge
          const r = pr.sr
          if (n.pinned) {
            const glow = ctx.createRadialGradient ? ctx.createRadialGradient(pr.sx, pr.sy, r * 0.4, pr.sx, pr.sy, r * 2.4) : null
            if (glow) { glow.addColorStop(0, this.colors.pinned); glow.addColorStop(1, 'rgba(0,0,0,0)'); ctx.globalAlpha = alpha * 0.28; ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(pr.sx, pr.sy, r * 2.4, 0, TAU); ctx.fill(); ctx.globalAlpha = alpha }
          }
          ctx.beginPath(); ctx.arc(pr.sx, pr.sy, r + (isFocus ? 2 : 0), 0, TAU)
          ctx.fillStyle = fill
          ctx.fill()
          if (n.active === false) { ctx.setLineDash([2, 2]); ctx.lineWidth = 1.5; ctx.strokeStyle = fill; ctx.stroke(); ctx.setLineDash([]) }
          if (n.pinned) { ctx.lineWidth = 2.5; ctx.strokeStyle = this.colors.pinned; ctx.beginPath(); ctx.arc(pr.sx, pr.sy, r + (isFocus ? 2 : 0), 0, TAU); ctx.stroke() }
          if (isFocus || n.id === this.picked) { ctx.lineWidth = 2; ctx.strokeStyle = this.colors.ring; ctx.beginPath(); ctx.arc(pr.sx, pr.sy, r + 4, 0, TAU); ctx.stroke() }
        }
        // nhãn: zoom đủ gần / hover / chạm chọn / tìm thấy / đồ thị ≤25 nút.
        const showAll = this.nodes.length <= 25
        const cap = this.nodes.length <= 12 ? 46 : 26
        ctx.font = '11px system-ui, -apple-system, sans-serif'
        ctx.textBaseline = 'middle'
        ctx.lineJoin = 'round'
        const placed = []
        for (const n of ordered) {
          const isFocus = n.id === hoverId || n.id === this.picked
          const isMatch = matched && matched.has(n.id)
          if (!(isFocus || isMatch || showAll || this.cam.k >= T.labelZoom)) continue
          const pr = proj.get(n.id)
          if (!inView(pr)) continue
          const r = pr.sr
          const text = n.label.length > cap ? n.label.slice(0, cap) + '…' : n.label
          const tw = ctx.measureText(text).width
          const left = pr.sx > W / 2
          const lx = left ? pr.sx - r - 5 : pr.sx + r + 5
          const rect = { x: left ? lx - tw : lx, y: pr.sy - 7, w: tw, h: 14 }
          if (!isFocus && !isMatch && placed.length < 160) {
            let overlap = false
            for (const p of placed) {
              if (rect.x < p.x + p.w && rect.x + rect.w > p.x && rect.y < p.y + p.h && rect.y + rect.h > p.y) { overlap = true; break }
            }
            if (overlap) continue
          }
          if (placed.length < 160) placed.push(rect)
          let alpha = 1
          if (matched && !matched.has(n.id)) alpha = 0.25
          else if (hoverId && !isFocus && !(hood && hood.has(n.id))) alpha = 0.35
          ctx.globalAlpha = alpha
          ctx.textAlign = left ? 'right' : 'left'
          ctx.lineWidth = 3; ctx.strokeStyle = this.colors.bg
          ctx.strokeText(text, lx, pr.sy)
          ctx.fillStyle = this.colors.label
          ctx.fillText(text, lx, pr.sy)
        }
        ctx.globalAlpha = 1
        ctx.textAlign = 'left'
      }

      destroy () {
        this.destroyed = true
        if (this.raf != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.raf)
        this.raf = null
        this.detachWindow()
        for (const [target, type, fn, opts] of this._listeners) {
          if (target && target.removeEventListener) target.removeEventListener(type, fn, opts)
        }
        this._listeners = []
        if (this.ro) this.ro.disconnect()
        if (this.mo) this.mo.disconnect()
        if (this.mq && this.mq.removeEventListener) this.mq.removeEventListener('change', this._theme)
        if (this.card && this.card.remove) this.card.remove()
        if (this.canvas && this.canvas.__graph === this) delete this.canvas.__graph
      }
    }
    /**
     * GraphTab — khung React tối giản: 3 state gốc (data/showAll/query) + 4 ref giữ
     * nguyên thứ tự (test giả lập theo vị trí). Mọi tương tác chuột/chạm/zoom/pan nằm
     * trong GraphEngine (canvas) — rê chuột KHÔNG re-render React (vá lỗi giật).
     *
     * 12/11 (UI-DESIGN §4): bọc container bo góc nền layer-1 viền border-l1, legend
     * scope (chấm màu đúng bảng màu engine) + điều khiển góc trên-phải: zoom +/−,
     * căn giữa, tạm dừng/chạy physics, bật/tắt nhãn đại trà. Engine KHÔNG sửa —
     * pause chỉnh alpha/alphaTarget công khai, nhãn chỉnh GRAPH_TUNING.labelZoom
     * (hằng tuning runtime, khôi phục 0.9 khi unmount).
     */
    function GraphTab ({ t, onOpen, onError }) {
      const [data, setData] = useState(null)
      const [showAll, setShowAll] = useState(false)
      const [query, setQuery] = useState('')
      const canvasRef = React.useRef(null)
      const wrapRef = React.useRef(null)
      const engineRef = React.useRef(null)
      const cbRef = React.useRef({})
      // 12/11: state điều khiển MỚI — thêm sau cùng, không đổi vị trí hook/ref cũ.
      const [paused, setPaused] = useState(false)
      const [labelsOn, setLabelsOn] = useState(true)
      // 15/11 (3D): state điều khiển trục XYZ + xoay idle — thêm sau cùng, không đổi vị trí hook cũ.
      const [axesOn, setAxesOn] = useState(true)
      const [rotateOn, setRotateOn] = useState(true)
      cbRef.current = { t, onOpen }

      useEffect(() => {
        let alive = true
        // GraphTab KHÔNG giữ state lỗi riêng — báo lỗi lên trang cha qua onError.
        if (onError) onError('')
        api(`/api/memory/graph${showAll ? '?all=1' : ''}`)
          .then((d) => { if (alive) setData(d) })
          .catch((e) => { if (alive && onError) onError(e.message) })
        return () => { alive = false }
      }, [showAll])

      // Dựng engine khi có data + canvas đã mount; đổi data (showAll) → dựng lại.
      useEffect(() => {
        const canvas = canvasRef.current
        const wrap = wrapRef.current
        if (!data || !canvas || !wrap || (data.nodes ?? []).length === 0) return
        const engine = new GraphEngine(canvas, wrap, data, {
          t: (k) => cbRef.current.t(k),
          onOpen: (id) => cbRef.current.onOpen(id)
        })
        engineRef.current = engine
        return () => { engine.destroy(); engineRef.current = null }
      }, [data])

      // Ô tìm → engine tô sáng khớp (canvas tự vẽ lại, không re-render React).
      useEffect(() => { engineRef.current?.setQuery(query) }, [query, data])

      // 12/11: giữ trạng thái pause khi engine dựng lại (đổi showAll) — effect MỚI,
      // nằm sau effect dựng engine để engineRef đã có giá trị.
      useEffect(() => {
        const g = engineRef.current
        if (g && paused) { g.alpha = 0; g.alphaTarget = 0; g.requestDraw() }
      }, [paused, data])

      // 12/11: nhãn đại trà là tuning runtime — trả về mặc định khi rời tab.
      useEffect(() => () => { GRAPH_TUNING.labelZoom = 0.9 }, [])

      const zoomBy = (factor) => {
        const g = engineRef.current
        if (g) g.zoomAt(g.w / 2, g.h / 2, factor)
      }
      const togglePause = () => {
        const g = engineRef.current
        if (!g) return
        if (paused) { g.reheat(0.5); setPaused(false) } else { g.alpha = 0; g.alphaTarget = 0; g.requestDraw(); setPaused(true) }
      }
      const toggleLabels = () => {
        const next = !labelsOn
        GRAPH_TUNING.labelZoom = next ? 0.9 : Number.POSITIVE_INFINITY
        engineRef.current?.requestDraw()
        setLabelsOn(next)
      }
      // 15/11 (3D): bật/tắt trục XYZ + xoay chậm khi idle.
      const toggleAxes = () => { const g = engineRef.current; if (g) setAxesOn(g.toggleAxes()) }
      const toggleRotate = () => { const g = engineRef.current; if (g) setRotateOn(g.toggleRotate()) }

      // 15/11: giữ trạng thái trục/xoay khi engine dựng lại (đổi showAll).
      useEffect(() => {
        const g = engineRef.current
        if (!g) return
        if (g.axesOn !== axesOn) g.toggleAxes()
        if (g.rotateOn !== rotateOn) g.toggleRotate()
      }, [axesOn, rotateOn, data])

      if (!data) return h('div', { className: 'mem-empty' }, t('loading'))
      const nodes = data.nodes ?? []
      const edges = data.edges ?? []
      if (nodes.length === 0) {
        return h('div', { className: 'mem-empty' },
          h('div', { style: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, t('graph_empty')),
          h('div', { style: { marginTop: 6, maxWidth: 520, margin: '6px auto 0' } }, t('graph_empty_hint')))
      }

      // Legend scope dùng ĐÚNG bảng màu + thứ tự nhóm của engine (SCOPE_COLORS[i % 8])
      // để chấm chú giải khớp màu node trên canvas.
      const groups = (data.groups ?? []).length > 0 ? [...data.groups] : [...new Set(nodes.map((n) => n.scope))].sort()
      const gbtn = (key, label, glyph, onClick, on) => h('button', {
        key, type: 'button', className: 'mem-gbtn' + (on ? ' on' : ''), title: label, 'aria-label': label, onClick
      }, glyph)

      return h('div', { className: 'mem-graph' },
        // ── thanh trên: tìm trong đồ thị + đếm + lọc cô lập + gợi ý thao tác ──
        h('div', { className: 'mem-toolbar' },
          h('input', {
            className: 'mem-input',
            style: { maxWidth: 240, flex: 'none' },
            placeholder: t('search_placeholder'),
            'aria-label': t('search_placeholder'),
            value: query,
            onChange: (e) => setQuery(e.target.value)
          }),
          h('span', { className: 'mem-subtitle', style: { marginTop: 0 } },
            `${nodes.length} ${t('graph_nodes')} · ${edges.length} ${t('graph_edges')}` +
            (data.stats?.isolated ? ` · ${data.stats.isolated} ${t('graph_isolated')}` : '') +
            // cạnh không vẽ được vì một đầu không còn trong bộ nhớ — nói thẳng, đừng im
            (data.stats?.hidden_edges ? ` · ${data.stats.hidden_edges} ${t('graph_hidden')}` : '')),
          h('button', { type: 'button', className: 'mem-chip', onClick: () => setShowAll((v) => !v) },
            showAll ? t('graph_show_linked') : t('graph_show_all')),
          h('span', { className: 'mem-subtitle', style: { marginLeft: 'auto', marginTop: 0, fontSize: 11 } }, t('graph_hint'))),

        // ── khung vẽ: container bo góc + canvas đầy khung (engine tự quản tương tác,
        //    card overlay và controls nằm absolute bên trong, không đổi layout) ──
        h('div', { className: 'mem-canvasbox', ref: wrapRef },
          h('canvas', {
            ref: canvasRef,
            style: { width: '100%', height: '100%', display: 'block', touchAction: 'none', cursor: 'grab' }
          }),
          h('div', { className: 'mem-gctrl' },
            gbtn('gz-in', t('graph_zoom_in'), '＋', () => zoomBy(1.25)),
            gbtn('gz-out', t('graph_zoom_out'), '−', () => zoomBy(0.8)),
            gbtn('gz-fit', t('graph_recenter'), '◎', () => engineRef.current?.recenter()),
            gbtn('gz-pause', paused ? t('graph_play') : t('graph_pause'), paused ? '▶' : '❚❚', togglePause, paused),
            gbtn('gz-labels', labelsOn ? t('graph_labels_hide') : t('graph_labels_show'), 'Aa', toggleLabels, !labelsOn),
            gbtn('gz-axes', t('graph_axes'), 'XYZ', toggleAxes, !axesOn),
            gbtn('gz-rotate', t('graph_rotate'), '⟳', toggleRotate, !rotateOn))),

        // ── chú giải: chấm màu scope (khớp engine) + loại cạnh ──
        h('div', { className: 'mem-legend' },
          h('span', { style: { fontWeight: 600 } }, t('graph_legend_scope')),
          groups.map((g, i) =>
            h('span', { key: 'lg-s-' + g, className: 'lg-item' },
              h('span', { className: 'lg-dot', style: { background: SCOPE_COLORS[i % SCOPE_COLORS.length] } }),
              g)),
          h('span', { className: 'lg-sep' }),
          h('span', { style: { fontWeight: 600 } }, t('graph_legend')),
          Object.keys(KIND_COLOR).map((k) =>
            h('span', { key: 'lg-' + k, className: 'lg-item' },
              h('svg', { width: 22, height: 10, 'aria-hidden': true },
                h('line', {
                  x1: 0, y1: 5, x2: 22, y2: 5,
                  stroke: KIND_COLOR[k], strokeWidth: k === 'contradicts' ? 2 : 1.4,
                  strokeDasharray: k === 'contradicts' ? '4 3' : undefined
                })),
              `${t('kind_' + k)} (${(data.stats?.by_kind ?? {})[k] ?? 0})`))))
    }

    /**
     * Tab BÁO CÁO (lột xác 12/11, UI-DESIGN §6): hàng metric card (tổng / pending /
     * decay / autocap / dream / laptop idle — warn khi >7 ngày), consolidation gần
     * nhất + timeline các lần chạy, số liệu index (kèm nút dựng lại), digest preview
     * khung cuộn riêng. Đường ĐỌC thuần — máy chỉ-đọc vẫn xem được.
     */
    function ReportTab ({ t, stats, onError, onRebuild }) {
      const [rep, setRep] = useState(null)
      const [busy, setBusy] = useState(false)

      const pull = useCallback(async () => {
        setBusy(true)
        try {
          const out = await api('/api/memory/report')
          setRep(out)
          if (onError) onError('')
        } catch (e) { if (onError) onError(e.message) } finally { setBusy(false) }
      }, [onError])

      useEffect(() => { pull() }, [pull])

      if (!rep) return h('div', { className: 'mem-empty' }, t('loading'))
      const r = rep.report
      const st = rep.stats ?? stats ?? {}
      const num = (v) => (v === null || v === undefined ? '—' : String(v))
      const laptopWarn = r != null && (r.laptop_idle_days === null || (typeof r.laptop_idle_days === 'number' && r.laptop_idle_days > 7))
      const metric = (label, value, warn, key) => h('div', { key, className: 'mem-metric' + (warn ? ' warn' : '') },
        h('div', { className: 'k' }, label),
        h('div', { className: 'v' }, value))

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        // ── hàng metric card chính (UI-DESIGN §6) ──
        h('div', { className: 'mem-metrics' },
          metric(t('page_records'), num(st.total), false, 'm-total'),
          metric(t('report_pending_now'), num(st.byStatus?.pending_review), false, 'm-pending'),
          metric(t('report_decayed'), num(r?.decayed), false, 'm-decay'),
          metric(t('report_autocap'), num(r?.autocap), false, 'm-autocap'),
          metric(t('report_dream'), num(r?.dream), false, 'm-dream'),
          metric(t('report_laptop'), num(r?.laptop_idle_days), laptopWarn, 'm-laptop')),
        laptopWarn
          ? h('div', { className: 'mem-error', style: { color: 'var(--dsw-alias-state-warn-primary)', background: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent)', borderColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, transparent)' } }, t('report_laptop_warn'))
          : null,
        // ── consolidation gần nhất + timeline lịch sử ──
        h('div', { className: 'mem-panel' },
          h('div', { className: 'mem-row', style: { justifyContent: 'space-between' } },
            h('div', { className: 'mem-h3', style: { margin: 0 } }, t('report_title')),
            h('button', { type: 'button', className: 'mem-btn', onClick: pull, disabled: busy }, busy ? t('loading') : t('refresh'))),
          r
            ? h('div', { style: { marginTop: 10 } },
              h('div', { className: 'mem-kv' },
                h('span', null, t('report_when')), h('b', null, String(r.when ?? '')),
                h('span', null, t('report_mode')), h('b', null, String(r.mode ?? '')),
                h('span', null, t('status')), h('b', null, Object.entries(r.by_status ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · '))),
              h('div', { className: 'mem-metrics', style: { marginTop: 12 } },
                metric(t('report_views'), num(r.views_changed), false, 'm-views'),
                metric(t('report_swept'), `${num(r.swept_gop)} / ${num(r.swept_xoa)}`, false, 'm-swept'),
                metric(t('report_pending'), [r.pending_duyet, r.pending_gop, r.pending_nhap, r.pending_giu].map(num).join(' / '), false, 'm-pendres'),
                metric(t('report_outbox'), num(r.outbox), false, 'm-outbox')))
            : h('div', { className: 'mem-nodata', style: { marginTop: 8 } }, t('report_empty')),
          (rep.history ?? []).length > 0
            ? h('div', { style: { marginTop: 12 } },
              h('div', { className: 'mem-section-label' }, t('report_history')),
              h('pre', { className: 'mem-pre mem-log' }, rep.history.join('\n')))
            : null),
        // ── số liệu index + dựng lại (index dẫn xuất — máy chỉ-đọc vẫn được phép) ──
        h('div', { className: 'mem-panel' },
          h('div', { className: 'mem-row', style: { justifyContent: 'space-between' } },
            h('div', { className: 'mem-h3', style: { margin: 0 } }, t('report_stats')),
            onRebuild ? h('button', { type: 'button', className: 'mem-btn', onClick: onRebuild }, t('rebuild')) : null),
          h('div', { className: 'mem-kv', style: { marginTop: 10 } },
            h('span', null, t('page_records')), h('b', null, String(st.total ?? '—')),
            h('span', null, 'vector'), h('b', null, String(st.vectors ?? '—')),
            h('span', null, t('status')), h('b', null, Object.entries(st.byStatus ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ')),
            h('span', null, t('field_type')), h('b', null, Object.entries(st.byType ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ')),
            h('span', null, t('field_scope')), h('b', null, Object.entries(st.byScope ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ')),
            h('span', null, 'digest'), h('b', null, String(rep.digest ? rep.digest.length : (st.digest_chars ?? 0))))),
        // ── digest MEMORY.md preview — khung cuộn riêng, monospace nhẹ ──
        h('div', { className: 'mem-panel' },
          h('div', { className: 'mem-h3' }, t('report_digest')),
          rep.digest
            ? h('pre', { className: 'mem-pre', style: { maxHeight: 360 } }, rep.digest)
            : h('div', { className: 'mem-nodata' }, t('report_digest_empty'))))
    }

    /**
     * Tab HỒ SƠ (MỚI 12/11, UPGRADE-DESIGN §7.1 + UI-DESIGN §5): hồ sơ SUY ĐOÁN từ
     * bộ nhớ — hero (avatar gradient synapse→insight + tổng quan italic + nhãn suy
     * đoán + nút cập nhật) và lưới 6 mục, mỗi nhận định kèm chip dẫn record (bấm mở
     * Drawer). Mục thiếu dữ liệu ghi "chưa đủ dữ liệu" — KHÔNG bịa. readOnly ẩn nút
     * cập nhật (GET đọc cache vẫn chạy). Backend: impl.profile + /api/memory/profile.
     */
    const PROFILE_SECTIONS = [
      ['tinh_cach', 'sec_tinh_cach'], ['thoi_quen', 'sec_thoi_quen'], ['so_thich', 'sec_so_thich'],
      ['cong_viec', 'sec_cong_viec'], ['doi_song', 'sec_doi_song'], ['nhan_khau', 'sec_nhan_khau']
    ]
    const stripProfileIds = (s) => String(s ?? '').replace(/\s*\[mem_\d{8}_\d{4}\]/g, '').trim()
    const profileIdsIn = (s) => [...new Set(String(s ?? '').match(/mem_\d{8}_\d{4}/g) ?? [])]

    function ProfileTab ({ t, readOnly, onOpen, onToast, onError }) {
      const [data, setData] = useState(null)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')

      useEffect(() => {
        let alive = true
        api('/api/memory/profile')
          .then((d) => { if (alive) setData(d) })
          .catch((e) => { if (alive) setErr(e.message) })
        return () => { alive = false }
      }, [])

      const refresh = async () => {
        if (busy) return
        setBusy(true)
        setErr('')
        try {
          const out = await post('/api/memory/profile/refresh', {})
          setData(out)
          if (onToast) onToast(t('profile_refresh_ok'))
        } catch (e) {
          setErr(e.message)
          if (onError) onError(e.message)
        } finally { setBusy(false) }
      }

      if (!data) return h('div', { className: 'mem-empty' }, t('loading'))
      const p = data.profile
      const name = t('profile_name')
      const initial = (name.trim().split(/\s+/).pop() ?? '?').charAt(0).toUpperCase()
      const when = data.generated_at ? fmtStamp(data.generated_at) : ''
      const overview = p && typeof p.tong_quan === 'string' && p.tong_quan.trim() !== '' ? stripProfileIds(p.tong_quan) : ''
      const overviewIds = p ? profileIdsIn(p.tong_quan) : []

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        err ? h('div', { className: 'mem-error' }, `${t('error')}: ${err}`) : null,
        // ── hero card ──
        h('div', { className: 'mem-hero' },
          h('div', { className: 'mem-avatar', 'aria-hidden': true }, initial),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { className: 'mem-hero-name' }, name),
            h('div', { className: 'mem-hero-sum' }, overview !== '' ? overview : t(readOnly && !p ? 'profile_empty_ro' : 'profile_empty')),
            overviewIds.length > 0
              ? h('div', { style: { position: 'relative' } }, overviewIds.map((id) =>
                h('button', { key: 'hero-' + id, type: 'button', className: 'mem-ref', title: t('profile_sources'), onClick: () => onOpen(id) }, id)))
              : null,
            h('div', { className: 'mem-hero-meta' },
              h('span', { className: 'mem-badge', style: tint('#a78bfa') }, t('profile_guess')),
              when ? h('span', null, `${t('subtitle_updated')} ${when}`) : null,
              data.record_count ? h('span', null, `· ${data.record_count} ${t('profile_count')}`) : null,
              !readOnly
                ? h('button', { type: 'button', className: 'mem-btn', style: { marginLeft: 'auto' }, onClick: refresh, disabled: busy },
                  busy ? t('profile_refreshing') : t('profile_refresh'))
                : null))),
        // ── lưới 6 mục hồ sơ ──
        p
          ? h('div', { className: 'mem-profilegrid' },
            PROFILE_SECTIONS.map(([key, label]) => {
              const items = Array.isArray(p[key]) ? p[key] : []
              return h('div', { key, className: 'mem-panel' },
                h('div', { className: 'mem-h3' }, t(label)),
                items.length === 0
                  ? h('div', { className: 'mem-nodata' }, t('profile_no_data'))
                  : items.map((it, i) =>
                    h('div', { key: 'pi-' + i, className: 'mem-pitem' },
                      h('div', null, String(it?.nhan_dinh ?? '')),
                      (Array.isArray(it?.records) ? it.records : []).map((id) =>
                        h('button', { key: 'pr-' + id, type: 'button', className: 'mem-ref', title: t('profile_sources'), onClick: () => onOpen(id) }, id)))))
            }))
          : null)
    }

    return {
      inject: ['slots', 'uiWorkspace', 'locale'],
      apply (ctx) {
        ensureStyles()
        let t = (k) => DICTS.vi[k] ?? DICTS.en[k] ?? k
        if (ctx.locale?.register) ctx.locale.register(NS, DICTS)
        if (ctx.locale?.bind) {
          const bound = ctx.locale.bind(NS)
          if (typeof bound === 'function') t = bound
        }

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'memory',
          inject: () => ({ t, openSession: (id) => ctx.uiWorkspace?.openSession?.(id) })
        }, MemoryPage))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'memory',
          order: 20,
          label: () => t('panel')
        }, Icon))
      }
    }
  }
})