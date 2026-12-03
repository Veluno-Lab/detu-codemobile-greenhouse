---
name: test-honesty
description: How to report test and build results truthfully (real/mock/simulated/not_run) and what is forbidden when fixing failures.
---
# Test honesty

Gắn mọi kết quả: loại `real | mock | simulated | not_run` + kết quả `pass | fail | skipped | blocked`.
- `real` chỉ khi chạy với BE thật + DB + seed. Mock/giả lập **không** được gọi là E2E.
- Không chạy được (thiếu môi trường, iOS trên Linux, Zalo thật) → `not_run` + lý do. Không tự đánh dấu đạt.
- **Cấm khi sửa lỗi**: xóa/skip test, nới assertion, tắt validation/lint, `any`/`@ts-ignore` để qua typecheck, hardcode dữ liệu, bắt lỗi rồi nuốt.
- Sau mỗi lần sửa, chạy lại **đúng lệnh** từng fail và lệnh liên quan; báo kết quả thật từ đầu ra, không ước đoán.
- Nếu 3 vòng không xong: dừng, báo `blocked` kèm nguyên nhân gốc và dữ liệu cần thêm.
- Với thay đổi chạm chức năng cần thiết bị/Zalo (ảnh chứng từ, đăng nhập Zalo, thông báo): thêm Manual Test (tên, các bước, kết quả mong đợi, lý do).
