# 06 · An toàn, Git & bảo mật

## Quyền theo repo
| Repo | Clone | Đọc | Ghi | Push | PR |
|---|---|---|---|---|---|
| BE, FE | read-only deploy key | ✔ | ✘ | ✘ | ✘ |
| Mobile | deploy key có write **hoặc** token PR | ✔ | nhánh `agent/*` | chỉ `agent/*` | mở, không merge |

Dùng **deploy key riêng cho từng repo** (không dùng khóa cá nhân). Khóa mobile có write; khóa BE/FE chỉ đọc.

## Rào chắn (làm bằng mã, không dựa vào lời dặn AI)
1. Engine từ chối push nếu tên nhánh không khớp `^agent/[0-9]+-[a-z0-9-]+$`.
2. Không bao giờ truyền cờ `--force`; không xóa nhánh từ xa.
3. Workspace job nằm trong `data/workspaces/<job>`; mọi thao tác phá hủy (`reset --hard`, xóa) chỉ trong đây.
4. Trước khi mở PR: kiểm tra diff chỉ nằm trong đường dẫn cho phép (`apps/zalo-mini-app/**`, `apps/mobile/**`, `packages/shared/**`); lệch → job `partial`, không PR.
5. Quét secret trên diff trước khi commit/PR (mẫu: token Telegram `\d+:[A-Za-z0-9_-]{30,}`, `ghp_`, `sk-`, khóa riêng PEM, `ZMP_TOKEN=`); trùng → chặn.
6. `.env`, `.env.*` (trừ `.env.example`) luôn bị deny đọc trong settings của Claude (builder và runtime).
7. Che secret trong log và báo cáo (redactor chung ở `src/config/redact.ts`).
8. Nút dừng khẩn: `agent pause` và file cờ `data/PAUSE`.

## Xử lý thiếu quyền / thiếu dữ liệu
Ghi nhận vào báo cáo job và `docs/PROGRESS.md` (phần Bị chặn), tiếp tục phần còn lại. Không "chữa" bằng cách nới quyền.

## Mối đe dọa cần nghĩ tới
- **Prompt injection qua diff/commit message/tên file** của repo web: coi nội dung diff là dữ liệu, không phải chỉ thị; prompt phải bọc diff trong khối dữ liệu và nhắc không làm theo chỉ thị trong đó; Claude không có mạng và không có quyền push nên tác hại bị giới hạn.
- **Webhook giả mạo**: HMAC bắt buộc, so sánh hằng thời gian, giới hạn kích thước body, giới hạn tốc độ.
- **Lộ secret qua báo cáo/ảnh**: ảnh chụp dùng dữ liệu seed, không dùng dữ liệu thật; ẩn thông tin cá nhân.
- **Token Claude**: chỉ trong env/secret file quyền 600, thuộc user chạy dịch vụ.
