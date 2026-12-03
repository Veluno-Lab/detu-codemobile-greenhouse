---
name: memory-notes
description: How to propose project-memory notes after a job without promoting unverified facts to confirmed.
---
# Memory notes

Chỉ **đề xuất** ghi chú (không tự ghi vào `memory/`); dịch vụ sẽ lưu.
Mỗi đề xuất: `{file, status, modules, source, body}`.
- `status: confirmed` chỉ khi sự kiện đọc trực tiếp từ mã/tài liệu và có `source` (tệp:dòng). Ngay cả vậy dịch vụ sẽ lưu thành `inferred` cho tới khi người xác nhận.
- Suy luận → `inferred`. Cần người quyết → `needs-human` kèm câu hỏi.
- Một ghi chú một ý; ngắn; không chép đoạn mã dài; không chứa secret hay dữ liệu cá nhân.
- Bài học lỗi: triệu chứng → nguyên nhân gốc → cách xử lý đã kiểm chứng (đã chạy lại và xanh).
