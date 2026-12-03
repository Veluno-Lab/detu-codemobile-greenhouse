# CLAUDE.md – GreenHouse Mobile Agent

Dự án này là **một dịch vụ Node.js/TypeScript** theo dõi 2 repo Web (BE, FE) của GreenHouse ERP, phân tích ảnh hưởng và dùng **Claude Code CLI** để cập nhật repo mobile `greenhouse-mobile`, rồi test, chụp ảnh, mở PR và báo cáo Telegram.
Bạn (Claude Code) đang **xây dựng dịch vụ này**, không phải đang chạy một job. Phần việc của job runtime nằm ở `runtime/`.

## Đọc trước khi làm
1. `docs/DECISIONS.md` – quyết định đã chốt / đang chờ xác nhận (không đảo ngược nếu chưa hỏi).
2. `docs/PROGRESS.md` – đang ở milestone nào. Làm **một milestone mỗi lần** theo `docs/08-milestones.md`.
3. Theo nhu cầu: `docs/03-architecture.md`, `04-data-model.md`, `05-claude-engine.md`, `06-safety-git-policy.md`, `07-testing-reporting.md`, `09-deployment.md`.

## Stack (đã chốt, xem DECISIONS D-01…)
Node ≥ 22, TypeScript strict, Fastify (webhook), `node:sqlite` có sẵn của Node (job + lịch sử), Markdown trong `memory/` (kiến thức, có git), Playwright (ảnh), Docker Compose, vitest. Không thêm Redis/Postgres/Vector DB khi chưa có số liệu cho thấy cần.

## Cấu trúc
- `src/` mã dịch vụ: `config/ db/ queue/ webhook/ engine/ notify/ workspace/ analysis/ memory/ testing/ screenshot/ pr/ report/ workflow/ cli/`; `wire.ts` ghép pipeline thật, `workflow/pipeline.ts` là toàn bộ một job.
- `runtime/` tài sản nạp vào workspace mobile khi chạy job (CLAUDE.mobile.md, agents, skills, prompts). **Không** nhầm với `.claude/` (của bạn khi build).
- `schemas/` JSON Schema hợp đồng giữa các bước; `fixtures/` dữ liệu **giả lập, đã gắn nhãn**, phải qua validate.
- `memory/` kiến thức dự án (xem `docs/04-data-model.md`).

## Quy tắc code
- TypeScript strict, không `any` ngầm; hàm thuần cho logic phân loại/ghép dữ liệu, I/O tách riêng để test.
- Mọi đầu ra của Claude phải **parse + validate bằng schema** trước khi dùng; sai schema = job lỗi có thể retry, không đoán.
- Việc làm được bằng code thường (HMAC, dedupe, khóa, diff, build, test, ảnh, gửi Telegram) **không dùng AI**.
- Lỗi phải có ngữ cảnh (job id, bước). Log JSON có cấp độ; **không log secret** (che token, header Authorization).
- Mỗi tính năng có test vitest; test không được bỏ qua/xóa để "xanh".

## Quy tắc Claude Code engine (chi tiết: docs/05)
- Chỉ gọi qua `src/engine/` – một nơi duy nhất spawn `claude`. Cờ CLI đã xác minh ở `docs/05`; đổi phiên bản CLI thì xác minh lại (skill `verify-claude-cli`), không đoán.
- Mỗi job: workspace riêng, `--max-turns`, timeout, danh sách tool cho phép; **engine** (không phải Claude) commit, push branch `agent/*` và mở PR **draft**.
- Zalo Mini App luôn được code (bắt buộc, `platforms.zalo.enabled` chỉ được là true); native (React Native) là tùy chọn qua `platforms.native.enabled`.
- Trạng thái job chỉ do `report/status.ts` tính từ bằng chứng; Claude chỉ được sửa chữ trong báo cáo.
- Chế độ `mock` chỉ cho test của chính dự án; báo cáo job phải ghi rõ `engine_mode`.

## Git & an toàn (bắt buộc)
- Không push `main` của repo nào. Agent chỉ push nhánh `agent/<job-id>-<slug>` của repo mobile và mở PR; **không bao giờ merge**.
- Repo FE/BE chỉ **đọc** (clone/fetch). Không `--force`, không xóa nhánh, không `reset --hard` ngoài workspace tạm của job.
- Secret chỉ ở env / secret manager. `.env` bị chặn đọc trong `.claude/settings.json`. Không đưa secret vào log, báo cáo, Telegram, commit.
- Nếu thiếu quyền/dữ liệu: ghi vào `docs/PROGRESS.md` mục "Bị chặn", làm tiếp phần còn lại.

## Trung thực khi báo cáo
- Phân biệt test **real / mock / simulated / not-run**. Không gọi mock là E2E.
- SUCCESS chỉ khi build bắt buộc + test quan trọng đạt. iOS/Zalo thiết bị thật chưa test được → ghi `not_run`, không tự đánh dấu đạt.
- Không báo "xong" cho thứ chưa code/chưa chạy. Khi báo cáo tiến độ, nêu rõ cái gì đã chạy thật.

## Quy trình làm một milestone
1. Đọc milestone + tiêu chí nghiệm thu. 2. Viết/chạy test trước hoặc cùng lúc. 3. Code nhỏ, commit nhỏ trên nhánh `feat/<milestone>`. 4. Chạy `npm run typecheck && npm test`. 5. Cập nhật `docs/PROGRESS.md` (+ `DECISIONS.md` nếu có quyết định mới). 6. Dùng `/review` trước khi coi là xong.

## Lệnh
`/build-milestone <Mx>` · `/review` · subagent chỉ-đọc: `security-reviewer`, `qa-reviewer`.
Tin nhắn commit ngắn, tiếng Anh, thì hiện tại ("Add webhook HMAC verification").
