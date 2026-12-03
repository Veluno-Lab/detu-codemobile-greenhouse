# 02 · Tính năng & tiêu chí nghiệm thu

Mỗi tính năng có ID cố định (F01…). Nghiệm thu = mọi dòng AC đạt và có test tự động (trừ khi ghi "thủ công").

## F01 · GitHub Webhook Receiver
Nhận `push` và `pull_request` (closed + merged) của BE/FE.
- AC1: Chữ ký `X-Hub-Signature-256` sai/thiếu → 401, không tạo job, không log payload.
- AC2: Chỉ nhận ref `refs/heads/main`; nhánh khác → 202 "ignored".
- AC3: Cùng `X-GitHub-Delivery` hoặc cùng `(repo, head_sha)` gửi lại → không tạo job thứ hai (idempotent).
- AC4: Phản hồi < 1 s; xử lý nặng chạy nền qua hàng đợi.
- AC5: Push và PR-merge cùng sinh ra một SHA chỉ tạo **một** sự kiện.

## F02 · Hàng đợi job & khóa workspace
- AC1: Job có trạng thái `queued → running → succeeded|partial|failed|cancelled`, lưu bền (SQLite), khởi động lại không mất job.
- AC2: Tối đa 1 job chạy trên workspace mobile; các sự kiện đến khi đang chạy được **gom** thành một batch kế tiếp (giữ đủ danh sách SHA, dùng SHA cuối làm đích đồng bộ).
- AC3: Job `running` mà process chết → khi khởi động lại được phát hiện (heartbeat/lease hết hạn) và đưa về `queued` hoặc `failed` theo retry limit.
- AC4: Không tạo PR trùng cho cùng (repo, khoảng SHA).
- AC5: Có timeout tổng và retry limit cấu hình được.

## F03 · Phân tích thay đổi
- AC1: Lấy diff giữa SHA trước và sau; phân loại tệp theo module M01–M12 bằng quy tắc xác định (đường dẫn) trước, AI sau.
- AC2: Kết quả là JSON hợp lệ theo `schemas/impact-analysis.schema.json` (bảng Impact: module, thay đổi web, ảnh hưởng mobile yes/no/unsure, nền tảng, hành động, độ tin cậy, bằng chứng).
- AC3: Thay đổi không ảnh hưởng mobile (vd. test BE, dashboard web-only) → job kết thúc `no_mobile_change`, **không** tạo commit/PR mobile, vẫn ghi Execution Memory.
- AC4: Mục `unsure` hoặc nghiệp vụ mơ hồ vào danh sách `needs_human`, không tự đoán.
- AC5: Phát hiện riêng: đổi API contract, đổi schema DB, đổi auth/permission, đổi UI.

## F04 · Claude Code Execution Engine
- AC1: Spawn `claude` ở chế độ không tương tác với workspace, prompt, tool cho phép và `max-turns` theo job; thu stdout/stderr, mã thoát, thời gian.
- AC2: Timeout cưỡng chế (kill cả cây tiến trình); lỗi giới hạn dùng/auth được nhận diện và trả về trạng thái riêng (`engine_rate_limited`, `engine_auth_failed`), không retry mù.
- AC3: Đầu ra có cấu trúc được validate schema; sai → retry tối đa N lần kèm thông báo lỗi.
- AC4: Chế độ `mock` cho test, ghi `engine_mode` vào báo cáo.
- AC5: Không có secret trong prompt gửi đi và trong log.
- AC6: **Hết hạn mức Claude trước giờ reset** (hoặc hết credit / mất đăng nhập) được nhận diện (`src/engine/limits.ts`); job về hàng đợi không tính lần thử; hệ thống tạm dừng tới giờ reset (backoff nếu không có giờ); **Telegram nhận cảnh báo đúng một lần mỗi đợt** kèm giờ reset và số job chờ; khi chạy lại thành công có tin "đã hoạt động trở lại". Mẫu thông điệp là heuristic, phải bổ sung bằng thông điệp thật.

## F05 · Knowledge Base & Memory
- AC1: `memory/` chứa ghi chú Markdown có frontmatter `status: confirmed | inferred | needs-human`, `source`, `updated`.
- AC2: Truy xuất theo module/kịch bản (trả về tối đa K ghi chú liên quan nhất, ưu tiên `confirmed`).
- AC3: Execution Memory (SQLite) lưu: SHA đã xử lý, module ảnh hưởng, tệp mobile đổi, lỗi + cách xử lý, kết quả test.
- AC4: Mọi thay đổi Memory là một commit git trong `memory/` → có phiên bản và khôi phục được (`agent memory restore <commit>`).
- AC5: Thông tin `inferred` không bao giờ được nâng thành `confirmed` bởi AI; chỉ người xác nhận.

## F06 · Quy trình Coding Zalo Mini App
- AC1: Trên nhánh `agent/<job-id>-<slug>` của repo mobile, Claude sửa `apps/zalo-mini-app` (api hooks, trang, form) chỉ trong phạm vi ảnh hưởng đã phân tích.
- AC2: Theo quy ước hiện có (React 18, zmp-ui, TanStack Query, `src/api`, `src/pages/{dealer,staff,common}`); không thêm dependency nếu không cần.
- AC3: Diff không chạm tệp ngoài `apps/zalo-mini-app` (và `packages/shared` nếu được phép).
- AC4: Không xóa/vô hiệu test, không hardcode dữ liệu để qua build.
- AC5: Commit nhỏ, có thông điệp tham chiếu SHA web.

## F07 · Quy trình Coding React Native (tùy chọn)
- AC1: Bật/tắt bằng `workflow.platforms.native.enabled` (mặc định tắt). Chỉ chạy khi bật **và** `apps/mobile/package.json` tồn tại; ngược lại ghi "bỏ qua" trong báo cáo, không phải lỗi. (Zalo Mini App thì luôn chạy, không tắt được.)
- AC2: Cùng quy tắc phạm vi/commit như F06 nhưng trong `apps/mobile`.
- AC3: Build Android chạy được trên Linux; iOS luôn `not_run` trên Linux và được ghi rõ trong báo cáo.

## F08 · Testing Engine
- AC1: Chạy theo cấu hình: typecheck + build Zalo Mini App; test đơn vị nếu có; kiểm tra API contract so với BE ở commit đích.
- AC2: Mỗi kết quả gắn nhãn `real | mock | simulated | not_run` và `pass | fail | skipped | blocked`.
- AC3: E2E với BE chạy thật: `real_env.mode=external` chỉ kiểm tra kết nối tới môi trường test có sẵn; `none` → ghi `blocked`. **Tự dựng BE + MongoDB bằng Docker chưa hỗ trợ.** Không bao giờ giả làm E2E.
- AC4: Sinh danh sách **Manual Test** (tên, bước, kết quả mong đợi, lý do) cho phần cần Zalo thật/thiết bị.
- AC5: Quy tắc kết luận: build bắt buộc fail hoặc test quan trọng fail → không bao giờ SUCCESS.

## F09 · Screenshot Engine
- AC1: Chỉ chạy khi phân tích chỉ ra thay đổi UI mobile.
- AC2: Chụp Before (`git worktree` của nhánh gốc) và After (nhánh agent) bằng Chromium thật + dev server thật mỗi bên, viewport di động (mặc định 390×844). **Chỉ chụp được màn không cần đăng nhập** (tự động đăng nhập chưa hỗ trợ); ngưỡng "đổi" là số điểm ảnh tuyệt đối (`change_threshold_pixels`).
- AC3: Sinh ảnh so sánh cạnh nhau + đánh dấu vùng khác biệt; lưu `data/reports/<job-id>/screens/`.
- AC4: Mỗi ảnh ghi môi trường chụp ("trình duyệt giả lập di động, không phải Zalo/thiết bị thật").
- AC5: Không có ảnh minh họa giả; không chụp được → ghi lý do.

## F10 · Tạo Pull Request mobile
- AC1: Engine (không phải Claude) push nhánh `agent/*` và mở PR bằng token có quyền giới hạn.
- AC2: PR mô tả: SHA web, bảng Impact, kết quả test (có nhãn real/mock), Manual Test cần làm.
- AC3: Chặn cứng push vào `main`/`master`; chế độ `dry_run` không push.
- AC4: Không tự merge; PR luôn là **draft**, nhãn `agent-generated` (+ `checks-failed` và tiêu đề `[CẦN XỬ LÝ]` khi kiểm tra bắt buộc đỏ để người tiếp quản).

## F11 · Telegram Reporting
- AC1: Báo cáo theo `docs/07-testing-reporting.md`, trạng thái chỉ `SUCCESS | PARTIAL SUCCESS | FAILED` (+ `NO MOBILE CHANGE` thông tin).
- AC2: Token/Group ID từ env; có cờ bật/tắt ảnh và thông báo lỗi.
- AC3: Tự cắt thành nhiều tin (< 4096 ký tự/tin), ảnh gửi dạng media group theo module+nền tảng.
- AC4: Job failed gửi thông báo ngay; không lộ secret.
- AC5: Gửi lỗi thì retry có backoff, không làm job đổi trạng thái.
- AC6: Cảnh báo sự cố Claude (hết hạn mức, hết credit, mất đăng nhập) gửi ngay, chống trùng, bật/tắt bằng `telegram.send_engine_alerts`.

## F12 · Cấu hình & secret
- AC1: Cấu hình YAML + env; validate khi khởi động, lỗi cấu hình dừng với thông báo rõ.
- AC2: Secret chỉ lấy từ env/secret file; không xuất hiện trong log hay `agent config show`.

## F13 · Vận hành: log, trạng thái, CLI
- AC1: Log JSON theo job id; xoay vòng.
- AC2: `agent status | jobs | job <id> | retry <id> | pause | resume | memory restore` hoạt động.
- AC3: Endpoint `/healthz` (process, hàng đợi, trạng thái đăng nhập Claude).
- AC4: Cảnh báo khi Claude chạm giới hạn dùng hoặc đăng nhập hết hạn.

## F14 · Đóng gói & triển khai
- AC1: `docker compose up` chạy được dịch vụ + volume cho `data/` và `memory/`.
- AC2: `docs/09-deployment.md` làm theo từng lệnh trên Ubuntu sạch ra dịch vụ chạy.
- AC3: Hướng dẫn backup/restore Memory và SQLite.

## Đề xuất mở rộng (chưa trong phạm vi)
- Vector search cho Memory khi số ghi chú vượt vài trăm.
- Duyệt PR bằng nút Telegram.
- Tự phát hiện sai lệch hợp đồng API bằng OpenAPI diff (BE có Swagger).
