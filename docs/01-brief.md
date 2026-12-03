# 01 · Brief

Nguồn: `prompts/claude-coding-agent-package.md` (master prompt gốc của chủ dự án), đã chắt lọc. Chi tiết gốc vẫn là nguồn tham chiếu khi mơ hồ.

## Mục tiêu
Khi GreenHouse Web (BE hoặc FE, nhánh `main`) thay đổi, một dịch vụ tự động: nhận sự kiện → phân tích diff và ảnh hưởng nghiệp vụ → dùng **Claude Code** sửa mã mobile → build/test → chụp ảnh giao diện → mở PR vào repo mobile → báo cáo Telegram → lưu bài học vào Memory.

## Repo liên quan
| Vai trò | Repo | Quyền của agent |
|---|---|---|
| Backend (nguồn nghiệp vụ) | `git@github.com:think-mercenary/green-house-erp-be.git` | Chỉ đọc, theo dõi `main` |
| Frontend web | `git@github.com:think-mercenary/green-house-erp-fe.git` | Chỉ đọc, theo dõi `main` |
| Mobile | `git@github.com:think-mercenary/greenhouse-mobile.git` | Push nhánh `agent/*`, mở PR; không merge, không push `main` |

Cấu trúc repo mobile **thực tế** (đã push): `apps/zalo-mini-app/` (đang phát triển) và `apps/mobile/` (khung React Native, chưa có code). Đường dẫn trong prompt gốc (`zalo-mini-app/`, `mobile/`) chỉ là dự kiến – lấy theo thực tế, cấu hình ở `config/agent.config.example.yaml`.

## Người dùng
- **Chủ dự án / PM / BA**: đọc báo cáo Telegram, duyệt PR.
- **Dev**: xử lý ca agent dừng/lỗi, review PR.
- **Quản trị vận hành**: cài đặt server, secret, theo dõi job.

## Phạm vi
Trong phạm vi: F01–F14 (xem `02-features.md`).
Ngoài phạm vi: tự merge PR, sửa BE/FE web, tự phát hành lên Zalo/App Store/Google Play, test thiết bị thật.

## Bối cảnh nghiệp vụ đã xác minh từ mã nguồn (`newcode/`)
- BE: NestJS 11 + MongoDB (Mongoose), JWT; module lõi `core/` (auth, users, settings, approvals, notifications, audit, files) và `modules/` (products, crm, orders, debts, inventory, packaging, lab, planning, manufacturing, purchasing, reports). Mã module M01–M12 theo `review-docs/07_ARCHITECTURE.md`.
- FE web: React 18 + Vite + react-router + TanStack Query; trang theo nhóm trong `src/pages/*`.
- Zalo Mini App: React 18 + zmp-ui + Vite, dùng **chung Backend**, không có DB riêng; nghiệp vụ nằm ở BE. Auth mini app: header `X-Client: mini-app`, refresh token trong body → `nativeStorage`.
- Hệ quả cho agent: phần lớn ảnh hưởng tới mobile đến từ **thay đổi hợp đồng API** (controller/DTO/schema/permission) hơn là từ UI web.

## Ràng buộc từ chủ dự án
Claude Code là engine AI duy nhất; ưu tiên tài khoản Claude Pro; không mua API nếu chưa đánh giá; không né giới hạn; không merge tự động; không hardcode secret; không báo hoàn thành khi chưa chạy thật.
