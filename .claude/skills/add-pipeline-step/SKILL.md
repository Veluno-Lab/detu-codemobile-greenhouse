---
name: add-pipeline-step
description: Add or change a step of the job workflow (src/workflow) consistently with DB state, resumability and the report. Use when adding a platform, a test type or a new workflow step.
---
# Add a pipeline step

Một bước workflow phải:
1. Có tên ổn định trong enum `Step` và một dòng ở `docs/03-architecture.md` (luồng).
2. **Idempotent & tiếp tục được**: ghi `step_runs` (bắt đầu/kết thúc); chạy lại sau crash không tạo trùng (nhánh, commit, PR, tin Telegram).
3. Gia hạn lease job (heartbeat) khi chạy lâu; tôn trọng timeout tổng.
4. Trả kết quả có kiểu; mọi dữ liệu từ Claude đi qua validate schema.
5. Ghi kết quả test với nhãn `kind` (real/mock/simulated/not_run) nếu là bước kiểm thử.
6. Cập nhật quy tắc tính trạng thái ở `docs/07-testing-reporting.md` nếu bước là "bắt buộc".
7. Test: thành công, lỗi, timeout, chạy lại sau crash.
