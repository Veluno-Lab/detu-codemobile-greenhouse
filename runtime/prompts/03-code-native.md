# Bước: coding React Native (Job {{job_id}}) – TÙY CHỌN
Dùng vai trò `native-coder`. Chỉ chạy khi `apps/mobile/package.json` tồn tại, ngược lại trả `{"skipped":true,"reason":"native chưa khởi tạo"}`.

Bản phân tích ảnh hưởng (chỉ dòng `mobile_impact: "yes"` có `platforms` chứa "native"):
{{impact_json}}

Ghi chú Memory:
{{memory_notes}}

Quy tắc như bước coding Zalo nhưng trong `apps/mobile`; không commit/push; iOS không build được trên Linux nên ghi `not_run`.
Kết thúc bằng JSON `{"changed_files":[],"summary":"...","build":{"typecheck":"pass|fail|not_run","build":"pass|fail|not_run"},"open_questions":[]}`
