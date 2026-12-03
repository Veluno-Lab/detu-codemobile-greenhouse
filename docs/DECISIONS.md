# Quyết định

Trạng thái: **chốt** (theo brief), **đề xuất** (tôi chọn, chờ bạn xác nhận), **mở** (cần thông tin).

| ID | Quyết định | Trạng thái | Lý do / ghi chú |
|---|---|---|---|
| D-01 | Ngôn ngữ Node 22 + TypeScript | đề xuất | Cùng stack BE/FE/mini-app; Claude Code là CLI Node |
| D-02 | Fastify cho webhook | đề xuất | Raw body cho HMAC |
| D-03 | SQLite cho queue + lịch sử, không Redis/Postgres. Dùng `node:sqlite` có sẵn của Node (≥ 22.13), không dùng better-sqlite3 | **đã áp dụng (M1)** | 1 máy, tải thấp; không cần biên dịch native; `node:sqlite` còn mới nên theo dõi thay đổi API khi nâng Node |
| D-04 | Memory = Markdown trong git + SQLite lịch sử; chưa dùng vector DB | đề xuất | Dễ kiểm tra, có phiên bản; brief ưu tiên đơn giản |
| D-05 | Claude Code là engine AI duy nhất | **chốt** | Brief |
| D-06 | Orchestrator là mã thường; sub-agent chỉ cho phân tích/coding/tóm tắt | đề xuất | Brief: không dùng AI cho việc làm được bằng logic |
| D-07 | **Xác thực Claude**: thứ tự thử `subscription_login` → `subscription_token` → `api_key` | **một phần đã xác minh** | `subscription_login` đã chạy được trên máy dev (gói Pro): `claude -p` JSON thành công, `claude auth status` đọc được, một lần phân tích thật chạy xong (xem PROGRESS). **Chưa xác minh:** hạn mức khi chạy dài/24-7, hành vi khi hết hạn mức, điều khoản của Anthropic cho chạy tự động bằng gói cá nhân. Bạn cần tự đọc điều khoản hiện hành và ghi kết luận vào đây |
| D-08 | Repo mobile dùng `apps/zalo-mini-app` và `apps/mobile` (thực tế), không phải `zalo-mini-app/`, `mobile/` như prompt gốc | **chốt** | Đã push repo; đường dẫn đặt trong config |
| D-09 | Tài sản runtime (CLAUDE.mobile.md, agents, skills) giữ trong dịch vụ này và **đồng bộ vào workspace job, không commit vào PR mobile** | đề xuất | Tránh làm bẩn repo mobile; đổi nếu bạn muốn chúng nằm trong repo mobile |
| D-10 | "Native" = React Native (không viết Android/iOS riêng); F07 ngủ đông tới khi `apps/mobile` được khởi tạo | **chốt** | Chủ dự án |
| D-11 | Engine (mã) push + mở PR; Claude không có quyền push/mạng | đề xuất | Giảm bề mặt rủi ro |
| D-12 | Ảnh giao diện lấy từ trình duyệt giả lập di động (Playwright), ghi rõ "không phải Zalo thật" | đề xuất | Không thể chụp Zalo thật từ server |
| D-13 | iOS luôn `not_run` trên Linux | **chốt** | Xcode chỉ có trên macOS |
| D-15 | Khi Claude hết hạn mức trước giờ reset: job về hàng đợi (không tính lần thử), toàn hệ thống tạm dừng tới giờ reset (hoặc backoff nếu không đọc được giờ), **báo Telegram một lần mỗi đợt** + báo khi hoạt động trở lại. Hết credit hoặc mất đăng nhập: dừng tới khi người chạy `agent resume` | **chốt (theo yêu cầu chủ dự án)** | Cách nhận diện thông điệp là heuristic chưa xác minh với CLI thật |
| D-14 | Mặc định `dry_run: true` cho tới khi bạn bật PR thật | đề xuất | An toàn lần đầu |
| D-16 | **Zalo Mini App luôn được code (bắt buộc)**; React Native là tùy chọn qua `workflow.platforms.native.enabled`. Cấu hình `zalo.enabled=false` bị từ chối khi nạp | **chốt (theo yêu cầu chủ dự án)** | Mini App là web nên test local dễ, không cần build/giả lập. Native bật mà chưa có `apps/mobile/package.json` thì bỏ qua kèm ghi chú |
| D-17 | Engine (mã) commit, push `agent/*` và mở **PR draft**; Claude chỉ sửa tệp. Out-of-scope và xóa test bị hoàn tác, `.env` không bao giờ commit, diff giống secret chặn commit | **đã áp dụng (M6)** | Giảm bề mặt rủi ro (D-11) |
| D-18 | Khi kiểm tra bắt buộc vẫn đỏ sau 3 vòng tự sửa: trạng thái FAILED nhưng **vẫn mở PR draft** gắn `[CẦN XỬ LÝ]` + nhãn `checks-failed` để người tiếp quản | **đã áp dụng (M8), đề xuất** | Mất code còn tệ hơn có PR đỏ. Đổi nếu bạn muốn không đẩy khi đỏ |
| D-19 | Trạng thái job do mã tính (`report/status.ts`). Được SUCCESS chỉ khi: có commit, mọi kiểm tra bắt buộc xanh, không câu hỏi mở, không mục thủ công, không bị hoàn tác, không dry_run, engine thật, không phải "xanh nhờ tự sửa/sửa test" | **đã áp dụng (M8)** | Hệ quả: mọi thay đổi có UI mới đều là PARTIAL cho tới khi người kiểm tra trên Zalo thật |
| D-20 | Ngưỡng "ảnh đã đổi" là **số điểm ảnh tuyệt đối** (mặc định 30), không phải % trang | **đã áp dụng (M7)** | Thử thật: đổi một nhãn chữ chỉ là 0,09% trang nên ngưỡng % bỏ sót |
| D-21 | Chỉ chụp màn **không cần đăng nhập**; tự động đăng nhập chưa hỗ trợ | **giới hạn đã biết** | Cần BE test + tài khoản + selector đã kiểm chứng |
| D-22 | Tự dựng BE + MongoDB bằng Docker để chạy E2E **chưa hỗ trợ**; `real_env.mode` chỉ `none` / `external` | **giới hạn đã biết** | Docker daemon tắt khi phát triển nên không thể kiểm chứng; không khai khống |

## Câu hỏi cho chủ dự án
1. D-07 (quan trọng nhất).
2. Dịch vụ này sống trong repo riêng hay trong `greenhouse-mobile`? (Gợi ý: repo riêng `greenhouse-mobile-agent`.)
3. Có môi trường BE test (URL + tài khoản seed) hay để agent tự dựng bằng docker?
4. Telegram: một group cho mọi thông báo, hay tách kênh lỗi?
