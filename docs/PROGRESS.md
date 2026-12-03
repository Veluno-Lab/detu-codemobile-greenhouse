# Tiến độ

Ngày cập nhật cuối: 2026-12-03

## Trạng thái hiện tại
**M0–M8 đã code xong, có test và đã chạy thật ở những chỗ ghi bên dưới.** Việc còn lại là các giới hạn đã biết (mục "Chưa làm / chưa xác minh") và M9 (React Native, khi `apps/mobile` được khởi tạo). Cách chạy trên máy: `docs/LOCAL_RUN.md` (`./run.sh`).

| Milestone | Trạng thái | Ghi chú |
|---|---|---|
| M0 Spike môi trường | **xong** | CLI Claude 2.1.332 xác minh thật. Docker daemon tắt (không thử được Docker) |
| M1 Khung dịch vụ | **xong** | config, logger che secret, SQLite có migration, CLI `agent` |
| M2 Webhook + hàng đợi | **xong** | HMAC, lọc ref, dedupe, batch, lease/khôi phục, healthz. **Thêm chế độ poll** (không cần URL công khai) |
| M3 Workspace + diff | **xong** | checkout theo SHA, base thật (`repo_heads`), phân loại module/loại, shortcut không dùng Claude |
| M4 Engine + Analyzer | **xong** | runner với CLI thật, phân tích có kiểm tra schema, cảnh báo hết hạn mức/đăng nhập, giám sát `auth status` |
| M5 Memory | **xong** | kho Markdown có git, truy xuất theo module, AI chỉ đề xuất `inferred`; bootstrap bằng Claude chạy thật |
| M6 Coding Zalo (+native tùy chọn) + PR | **xong** | engine commit, chặn phạm vi/secret/xóa test, PR draft. **PR thật chưa tạo** (cần token của bạn) |
| M7 Test + ảnh | **xong** | lệnh test thật + vòng tự sửa, kiểm tra hợp đồng API, ảnh Chromium trước/sau |
| M8 Báo cáo + vận hành + Docker | **xong (Docker chưa build thử)** | trạng thái do mã tính, báo cáo Telegram (+ảnh), pipeline đầy đủ, `run.sh`, hướng dẫn |
| M9 React Native | hoãn | công tắc `platforms.native.enabled` đã có; chờ `apps/mobile` |

Số liệu: **254 test vitest xanh** (+2 test opt-in với CLI thật), `tsc` strict sạch.

## Đã chạy THẬT (bằng chứng)
| Việc | Kết quả |
|---|---|
| `claude -p` qua runner của dịch vụ, gói Pro | OK; `claude auth status` đọc được (không lưu e-mail) |
| Phân tích Claude trên commit thật BE `1253663..8b326a0` + FE `f6a4770..b4be1cf` | Hợp lệ ngay lần đầu, ~$0.49 tương đương API (không bị trừ tiền) |
| Bootstrap Memory bằng Claude trên `review-docs` + mã BE/FE/mobile | 8 ghi chú `inferred/needs-human`, ≈ $1.31, 0 bị từ chối, chất lượng tốt (đã kiểm chứng 1 khẳng định với mã thật) |
| **Một job trọn vẹn** (`agent run`, dry_run, Claude thật, repo thật qua SSH) | ~2,3 phút: phân tích 77 s → `npm ci` → code 33 s → typecheck, build, hợp đồng API (57 lời gọi / 187 route) đều **đạt thật** → commit → báo cáo `PARTIAL SUCCESS`. Claude sửa đúng lỗi thật `staff/Approvals.tsx` (bỏ đơn giá/tổng tiền ở PURCHASE), **không tự quyết** 3 câu hỏi nghiệp vụ, hỏi lại trong báo cáo |
| Chụp ảnh trên **Mini App thật** (Vite dev server + Chromium) | Không đổi → 0 điểm ảnh khác; sửa chữ tiêu đề → phát hiện 2.029 điểm, ảnh Trước\|Sau\|Khác biệt đúng giao diện thật |
| Tự động hóa end-to-end qua `main.js` thật (poll → job → báo cáo) | Với repo git cục bộ + commit chỉ sửa tài liệu: phát hiện trong ≤ 15 s, `NO MOBILE CHANGE`, chi phí Claude 0 |
| `run.sh setup` / `check` / `bg` / `status` / `stop` trên máy này | OK. `check` tất cả ✔ trừ Telegram (chưa có token của bạn) |
| Kiểm tra hợp đồng API trên mã thật | 0 báo sai (và có test chứng minh nó bắt được endpoint biến mất/đổi method) |

## Phát hiện từ chạy thật (đã sửa trong mã)
- Ngưỡng ảnh bằng % trang bỏ sót thay đổi chữ thật (0,09%) → dùng số điểm ảnh tuyệt đối.
- `npm run build` ghi đè `app-config.json` (mã băm đổi mỗi lần) và agent commit nó → tệp sinh ra được hoàn tác, không commit.
- `.env` đè biến môi trường đã đặt ngoài dòng lệnh → biến môi trường thắng.
- Lease job 120 s ngắn hơn một bước Claude → worker gia hạn lease trong lúc chạy.
- Bước "Không cần đổi" liệt kê cả module vừa sửa → chỉ liệt kê module chỉ có dòng "không ảnh hưởng".
- Claude **sửa nội dung test có sẵn** hoặc "đạt nhờ tự sửa" không được tính SUCCESS → PARTIAL kèm cờ cần review.

## Lỗi thật tìm thấy trên Zalo Mini App (do agent phát hiện, tôi đã đối chiếu mã)
1. `pages/staff/Approvals.tsx` nhánh `PURCHASE`: còn hiển thị đơn giá/tổng tiền mà BE đã bỏ → hiện sai. (Agent đã sửa trong lần chạy thử, **chưa merge vào repo mobile** vì chạy `dry_run`.)
2. `pages/common/OrderDetail.tsx:61`: kiểm quyền `order.handleRequest` không tồn tại ở BE (BE dùng `order.arrive`/`order.cancel`) → nút "Tiếp nhận / Từ chối yêu cầu" không bao giờ hiện. (Có trong ghi chú Memory `needs-human`.)
3. Mobile chưa dùng `dealerStage`/`orderTitle` của BE: cần quyết định sản phẩm.

## Chưa làm / chưa xác minh (nói thẳng)
- **Thông điệp hết hạn mức thật của Claude Pro**: chưa gặp nên cách nhận diện vẫn là phỏng đoán có cấu trúc. Nếu thông điệp thật khác, dịch vụ coi là lỗi thường (không báo "hết hạn mức"). Cần bạn gửi thông điệp thật khi gặp.
- **Telegram thật**: mọi đường gửi đã test với fetch giả và đường dẫn thật tới `api.telegram.org` chưa được gọi (cần token của bạn). `run.sh check` sẽ gửi tin thử.
- **PR thật trên `greenhouse-mobile`**: chưa tạo (cần `GITHUB_TOKEN`, và `dry_run=0`). Đã test `publish` với remote bare cục bộ + GitHub API giả (đẩy nhánh, PR draft, tái sử dụng PR, đổi tên khi trùng nhánh, từ chối `main`).
- **Docker**: `Dockerfile`/`docker-compose.yml` đã viết nhưng **chưa build/chạy** (daemon tắt). `compose config` hợp lệ.
- **E2E với BE chạy thật**: chưa có (D-22); báo cáo luôn ghi "bị chặn". Cần một môi trường BE test.
- **Màn cần đăng nhập** không chụp được ảnh (D-21).
- **Webhook GitHub thật**: chỉ test bằng payload giả lập + chữ ký HMAC thật; dùng poll cho máy cá nhân.
- **React Native (M9)**: chưa có `apps/mobile`, nên phần native chưa được chạy thử ngoài việc "bỏ qua kèm ghi chú".
- **Điều khoản / trần sử dụng Claude Pro khi chạy lâu dài** (D-07): chưa xác minh. Đã có `max_jobs_per_day` để tự giới hạn.
- Job lỗi giữa chừng được làm lại từ đầu (workspace dựng lại), không tiếp tục từ bước dở.

## Nhật ký thay đổi
- v0.5 (2026-12-03): M5–M8, chế độ poll, `run.sh`, hướng dẫn chạy local, chạy thật một job trọn vẹn.
- v0.4: M0 xác minh CLI thật; M4 (phân tích bằng Claude, giám sát đăng nhập).
- v0.3: M3 (workspace, diff, phân loại).
- v0.2: M0 (một phần), M1, M2, engine runner + cảnh báo hết hạn mức Claude qua Telegram.
- v0.1: bộ khung từ `prompts/claude-coding-agent-package.md`.
