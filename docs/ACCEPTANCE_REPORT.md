# Báo cáo nghiệm thu (Output 4)

Ngày: 2026-12-03 · Phiên bản mã: nhánh `feat/m8-pipeline-report-ops` · 254 test tự động xanh (+2 opt-in) · chi tiết bằng chứng: `docs/PROGRESS.md`.

Chú giải: ✅ đã làm và đã chạy/kiểm thử đúng như tiêu chí · 🟡 làm một phần hoặc chưa kiểm chứng ở môi trường thật · ❌ chưa làm.

| ID | Tính năng | Kết quả | Ghi chú trung thực |
|---|---|---|---|
| F01 | Webhook receiver | ✅ | HMAC, chỉ `main`, dedupe, push+PR cùng SHA = 1 sự kiện. Test bằng payload giả lập; **chưa nhận webhook GitHub thật**. Thêm chế độ poll (đã chạy thật với git cục bộ) |
| F02 | Hàng đợi + khóa workspace | ✅ | Bền (SQLite), gom batch, lease + gia hạn, khôi phục sau crash, `max_jobs_per_day` |
| F03 | Phân tích thay đổi | ✅ | Quy tắc trước, Claude sau, kiểm tra schema, tín hiệu "không ảnh hưởng mobile" không tốn Claude. Đã chạy thật trên commit thật |
| F04 | Claude Execution Engine | ✅ / 🟡 | Đã chạy thật với CLI 2.1.332. **Thông điệp "hết hạn mức" chưa quan sát thật** (🟡) |
| F05 | Knowledge Base & Memory | ✅ | Có phiên bản git, restore, AI không tự `confirmed`, bootstrap chạy thật (8 ghi chú) |
| F06 | Coding Zalo Mini App | ✅ | Chạy thật, đúng phạm vi, sửa đúng một lỗi thật. 1 lần chạy thật, 1 cặp commit: chưa đủ để nói về độ ổn định chung |
| F07 | Coding React Native | 🟡 | Công tắc cấu hình + bỏ qua có ghi chú đã test; **chưa có `apps/mobile` để chạy thật** |
| F08 | Testing engine | ✅ / 🟡 | typecheck/build/hợp đồng chạy thật. **E2E với BE thật: chưa có (bị chặn, ghi rõ)**; Docker tự dựng BE chưa hỗ trợ |
| F09 | Screenshot | ✅ / 🟡 | Chromium + Vite thật trên Mini App thật. **Chỉ màn không cần đăng nhập** |
| F10 | PR mobile | ✅ / 🟡 | Logic đẩy nhánh/PR draft test với remote và API giả. **Chưa tạo PR thật** (cần token, `dry_run=0`) |
| F11 | Telegram reporting | 🟡 | Định dạng, chia tin, ảnh, retry, cảnh báo đã test với fetch giả. **Chưa gửi tin thật** (cần token của bạn). `run.sh check` sẽ gửi tin thử |
| F12 | Config & secret | ✅ | Validate khi khởi động, secret chỉ từ env, không in/ghi log |
| F13 | Vận hành (log/CLI/healthz) | ✅ | `agent status/jobs/retry/pause/resume/report/memory/...`, `/healthz`, giám sát đăng nhập |
| F14 | Đóng gói & triển khai | 🟡 | `run.sh` đã chạy thật; **Dockerfile/compose chưa build** |

## Điều kiện để đưa vào hoạt động thật
1. Bot Telegram + group (bước 3 trong `LOCAL_RUN.md`); chạy `./run.sh check` thấy tin thử.
2. Đọc điều khoản/giới hạn của gói Claude hiện hành cho chạy tự động (D-07).
3. Chạy `./run.sh try` và đọc báo cáo, rồi để agent chạy với `dry_run=1` một thời gian; so sánh với việc dev tự làm.
4. Khi tin cậy: token GitHub fine-grained (chỉ repo mobile) + `AGENT_DRY_RUN=0`.
5. (Khuyến nghị) môi trường BE test để có E2E; xác nhận các ghi chú Memory `needs-human`.

## Lỗi/giới hạn còn tồn tại
Xem mục "Chưa làm / chưa xác minh" trong `PROGRESS.md`. Các quyết định thiết kế đã chốt/đề xuất: `DECISIONS.md` (D-01…D-22).
