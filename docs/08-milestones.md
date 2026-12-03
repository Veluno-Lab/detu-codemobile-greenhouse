# 08 · Milestone

Làm tuần tự. Mỗi milestone kết thúc bằng: `npm run typecheck && npm test` xanh, cập nhật `PROGRESS.md`, chạy `/review`.

| ID | Tên | Nội dung | Nghiệm thu |
|---|---|---|---|
| **M0** | Spike môi trường | Xác minh `claude` CLI (cờ thật, đăng nhập, chạy `-p`), quyền `git ls-remote` 3 repo, Node/Docker/Playwright | Mục "Đã xác minh" trong `05` được điền; Bị chặn được ghi; **không viết mã dịch vụ** |
| **M1** | Khung dịch vụ | `package.json`, TS strict, vitest, cấu hình YAML+env (F12), logger có redact, SQLite + migration, `agent` CLI khung | Khởi động được; sai cấu hình báo rõ; test redact |
| **M2** | Webhook + hàng đợi | F01, F02: HMAC, lọc ref, dedupe, lease, gom batch, khôi phục sau crash | Test với payload giả lập trong `fixtures/`; ký HMAC thật bằng secret test; test kill-giữa-chừng |
| **M3** | Workspace + diff + phân loại | Clone/fetch, nhánh agent, diff, bản đồ đường dẫn→module (`config`), phát hiện loại thay đổi (API/DB/auth/UI) | Test trên repo git tạm có commit giả lập |
| **M4** | Engine + Change Analyzer | F04 + F03: spawn Claude, timeout, rate-limit, validate schema, retry; chế độ mock | Đầu ra qua `impact-analysis.schema.json`; test timeout/bad_output; **một lần chạy thật** ghi trong PROGRESS |
| **M5** | Memory | F05: bootstrap KB từ `review-docs/` + mã BE/FE (nhãn inferred), truy xuất, git, restore | Truy xuất theo module trả đúng; restore khôi phục |
| **M6** | Coding workflow Zalo + PR | F06, F10: nạp runtime vào workspace, chạy zalo-coder, kiểm tra phạm vi diff, quét secret, push + PR (dry_run mặc định) | Dry-run tạo nhánh/commit cục bộ; chặn push `main`; PR thật chỉ khi bạn bật |
| **M7** | Test + ảnh | F08, F09: build/test/contract check, nhãn real/mock, Playwright before/after, ảnh so sánh, Manual Test | Ảnh thật từ build thật; nhãn môi trường đúng |
| **M8** | Báo cáo + vận hành + Docker | F11, F13, F14: Telegram, CLI, healthz, Dockerfile/compose, viết lại `09-deployment.md` theo thực tế đã chạy | `docker compose up` chạy; gửi tin thử vào group test |
| **M9** | React Native (sau) | F07 khi `apps/mobile` đã khởi tạo; build Android | Chỉ làm khi bạn nói |

Mỗi milestone nên là một PR/nhánh `feat/mX-…` trong repo của dịch vụ này.
