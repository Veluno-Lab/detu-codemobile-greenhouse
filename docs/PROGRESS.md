# Tiến độ

Ngày cập nhật cuối: 2026-12-03

## Trạng thái hiện tại
Chưa bắt đầu code. Bộ khung (tài liệu, schema, fixture, runtime assets) đã có. Milestone tiếp theo: **M0**.

| Milestone | Trạng thái | Ghi chú |
|---|---|---|
| M0 Spike môi trường | xong một phần | Xem mục M0 bên dưới |
| M1 Khung dịch vụ | chưa làm | |
| M2 Webhook + hàng đợi | chưa làm | |
| M3 Workspace + diff | chưa làm | |
| M4 Engine + Analyzer | chưa làm | |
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
- Chạy thật: kiểm tra môi trường M0 ở trên.
- Chỉ viết tài liệu: toàn bộ thư mục này.

## Bị chặn
- `claude` CLI chưa cài ở nơi chạy dịch vụ → cờ CLI và thông điệp hết hạn mức chưa xác minh (mẫu nhận diện là heuristic).
- Docker daemon chưa chạy → chưa thử docker compose / BE test thật.
- D-07: chưa xác minh dùng Claude Pro cho chạy tự động (cần thử ở M0 và bạn đọc điều khoản).

## Nhật ký thay đổi
- 2026-12-03 v0.1: tạo bộ khung từ `prompts/claude-coding-agent-package.md`.
