# Bước: coding Zalo Mini App (Job {{job_id}})
Dùng subagent `zalo-coder`. Nền tảng: zalo. Nhánh hiện tại đã được tạo.

Bản phân tích ảnh hưởng (chỉ làm các dòng có `platforms` chứa "zalo" và `mobile_impact: yes`):
{{impact_json}}

Kịch bản liên quan: {{scenarios}}
Ghi chú Memory: {{memory_notes}}

Yêu cầu: sửa đúng phạm vi trong `apps/zalo-mini-app`, đối chiếu DTO/controller thật ở `../web-be`, commit nhỏ tham chiếu SHA web (`{{be_head}}`, `{{fe_head}}`), chạy `npm run typecheck && npm run build`. Dòng `unsure`/`needs_human`: không tự quyết, đưa vào `open_questions`.
Kết thúc bằng JSON `{changed_files, summary, build, open_questions}`.
