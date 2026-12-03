# Tiến độ

Ngày cập nhật cuối: 2026-12-03

## Trạng thái hiện tại
M0 xong một phần, **M1, M2, M3 xong**, cộng phần engine cần cho yêu cầu "báo Telegram khi Claude hết hạn mức" (một phần của M4/M11). Milestone tiếp theo: **M4** (change-analyzer với Claude: prompt, validate schema, retry, chế độ mock) - cần `claude` CLI thật để nghiệm thu.

| Milestone | Trạng thái | Ghi chú |
|---|---|---|
| M0 Spike môi trường | xong một phần | Xem mục M0 bên dưới |
| M1 Khung dịch vụ | **xong** | config+validate, logger che secret, SQLite migration, CLI `agent` |
| M2 Webhook + hàng đợi | **xong** | HMAC, lọc ref, dedupe, batch, lease/khôi phục, healthz |
| M3 Workspace + diff | **xong** | Cache bare + checkout theo SHA, nhánh `agent/<job>-sync-<sha>`, diff/numstat, phân loại module+loại bằng quy tắc, shortcut không-AI cho docs/test/web-only, khóa workspace, `repo_heads` (base thật), lệnh `agent diff` |
| M4 Engine + Analyzer | một phần | Đã có: runner spawn CLI (timeout, env allow-list), phân loại hết hạn mức/đăng nhập, cảnh báo Telegram. Chưa có: change-analyzer, validate schema đầu ra, chế độ mock, thử với CLI thật |
| M5 Memory | chưa làm | |
| M6 Coding Zalo + PR | chưa làm | |
| M7 Test + ảnh | chưa làm | |
| M8 Báo cáo + Docker | chưa làm | |
| M9 React Native | hoãn | chờ `apps/mobile` khởi tạo |

## M0 – kết quả (2026-12-03)
| Hạng mục | Kết quả |
|---|---|
| Node ≥ 22 | OK (v26.13.1) |
| Docker | CLI có (29.9.3) nhưng **daemon chưa chạy** → chưa dựng được BE test |
| Playwright | Chưa cài (sẽ cài ở M7, kèm trình duyệt) |
| `claude` CLI | **Không có trong PATH** → chưa xác minh cờ, chưa thử đăng nhập/`-p` |
| `git ls-remote` BE / FE / mobile (SSH) | OK cả ba |
| Repo đích dịch vụ `Veluno-Lab/detu-codemobile-greenhouse` | Truy cập SSH OK, repo rỗng |

## Đã chạy thật / chưa chạy thật
- Chạy thật: kiểm tra môi trường M0; **106 test vitest** (`npm test`); smoke test server thật bằng webhook có chữ ký HMAC thật (payload giả lập): 401 khi sai chữ ký, vào hàng đợi khi đúng, gửi lại không tạo job trùng, log không chứa secret.
- **M3 chạy thật, chỉ đọc, trên repo BE/FE thật** (`agent diff be|fe`): fetch về cache, lấy commit gần nhất và khoảng 6 commit; phân loại hợp lý (vd. commit "Đơn hàng: trạng thái rút gọn cho đại lý…" → M04/M01/M11, api-contract + db-schema + business-rule; FE: 11 tệp UI). Lần chạy này lộ ra `src/lib/**` chưa có module → đã bổ sung vào cấu hình mẫu. Không ghi gì vào repo web.
- **M3 test trên repo git tạm** (nội dung bịa): checkout theo SHA, base theo `last_synced` > webhook `before` > parent, force-push → merge-base, SHA độc hại bị chặn trước khi gọi git, khóa workspace (kể cả chủ khóa đã chết), cleanup không ra khỏi `<root>/jobs`, ghi `step_runs`.
- Chạy bằng **CLI giả** (script `fake claude`, chứng minh xử lý tiến trình chứ không phải hành vi CLI thật): timeout kill cả nhóm tiến trình, spawn lỗi, thông điệp hết hạn mức → `EngineUnavailableError`.
- Mô phỏng bằng đồng hồ giả + notifier giả (`test/limit-alert-flow.test.ts`): toàn bộ vòng hết hạn mức → cảnh báo → tạm dừng → tới giờ reset chạy lại → báo hoạt động trở lại; không spam; gửi Telegram lỗi thì cảnh báo lại được lần sau.
- **CHƯA chạy thật**: clone/đẩy nhánh mobile thật (workspace mobile mới chỉ clone từ repo git tạm); gửi tin Telegram thật; `claude` CLI thật; thông điệp hết hạn mức thật của Claude Pro (mẫu nhận diện là heuristic); Docker; GitHub webhook thật.
- Chỉ viết tài liệu: toàn bộ thư mục này.

## Bị chặn
- `claude` CLI chưa cài ở nơi chạy dịch vụ → cờ CLI và thông điệp hết hạn mức chưa xác minh (mẫu nhận diện là heuristic).
- Chưa gửi được tin Telegram thật (cần bot token + group id của bạn): chạy `npm run agent -- test-telegram` sau khi điền `.env`.
- Docker daemon chưa chạy → chưa thử docker compose / BE test thật.
- D-07: chưa xác minh dùng Claude Pro cho chạy tự động (cần thử ở M0 và bạn đọc điều khoản).

## Nhật ký thay đổi
- 2026-12-03 v0.1: tạo bộ khung từ `prompts/claude-coding-agent-package.md`.
- 2026-12-03 v0.2: M0 (một phần), M1, M2, engine runner + cảnh báo hết hạn mức Claude qua Telegram; chuyển sang repo Veluno-Lab/detu-codemobile-greenhouse.
