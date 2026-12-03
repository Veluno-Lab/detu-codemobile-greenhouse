# greenhouse-mobile-agent-claude

Thư mục "vibe code": mọi thứ Claude Code cần để **xây dựng và vận hành** *GreenHouse Mobile Development Coding Agent* – dịch vụ tự theo dõi thay đổi của GreenHouse ERP Web (BE + FE, nhánh `main`) và đồng bộ sang repo mobile `greenhouse-mobile` (Zalo Mini App + React Native), kèm test, ảnh giao diện, PR và báo cáo Telegram.

> Dịch vụ đã được code (M0–M8). **Muốn chạy trên máy của bạn: [docs/LOCAL_RUN.md](docs/LOCAL_RUN.md) hoặc chạy `./run.sh`.** Trạng thái và những gì chưa xác minh: [docs/PROGRESS.md](docs/PROGRESS.md), [docs/ACCEPTANCE_REPORT.md](docs/ACCEPTANCE_REPORT.md).

## Bắt đầu
```bash
cd greenhouse-mobile-agent-claude
git init && git add -A && git commit -m "Initial scaffold"
claude                      # mở Claude Code tại đây
# rồi dán nội dung trong BOOTSTRAP_PROMPT.md
```

## Bản đồ thư mục
| Thư mục / file | Dùng để |
|---|---|
| `CLAUDE.md` | Chỉ dẫn trung tâm cho Claude Code khi build |
| `BOOTSTRAP_PROMPT.md` | Prompt đầu tiên để dán |
| `docs/` | Đặc tả: brief, tính năng, kiến trúc, dữ liệu, engine, an toàn, test/báo cáo, milestone, triển khai, quyết định, tiến độ |
| `.claude/` | Lệnh, subagent chỉ-đọc, skill **cho việc build** |
| `runtime/` | Tài sản nạp vào workspace mobile **khi chạy job** (CLAUDE.mobile.md, agents, skills, prompts) |
| `schemas/`, `fixtures/` | Hợp đồng dữ liệu giữa các bước + dữ liệu mẫu giả lập (đã validate) |
| `memory/` | Kho kiến thức dự án (Markdown, có git, có trạng thái xác nhận) |
| `config/` | Cấu hình mẫu (`agent.config.example.yaml`) |
| `checklists/` | Checklist code, test, bảo mật, triển khai, nghiệm thu |
| `scripts/` | Script tiện ích (validate fixtures) |

## Phát triển
```bash
npm install
npm run typecheck && npm test      # 254 test
cp .env.example .env && cp config/agent.config.example.yaml config/agent.config.yaml   # rồi điền
npm run agent -- config check
npm run dev                         # webhook server (cổng 8787)
npm run agent -- status | jobs | pause | resume | test-telegram
npm run agent -- diff be           # chỉ đọc: phân loại thay đổi mới nhất của repo BE (hoặc fe)
npm run agent -- claude-status     # đăng nhập Claude (miễn phí, không in e-mail)
npm run agent -- analyze --be <base>..<head> [--fe <base>..<head>]   # chạy thật phân tích bằng Claude (tốn hạn mức)
```
Cần Node ≥ 22.13 (dùng `node:sqlite` có sẵn). Trạng thái từng milestone: `docs/PROGRESS.md`.

## Cảnh báo Telegram khi Claude hết hạn mức
Khi Claude (Pro) hết hạn mức trước giờ reset, mất đăng nhập hoặc hết credit, dịch vụ tạm dừng hàng đợi, giữ job lại và báo Telegram (một lần mỗi đợt, kèm giờ reset nếu đọc được; có tin báo khi hoạt động trở lại). Chi tiết và giới hạn của cách nhận diện: `docs/05-claude-engine.md`.

## Điểm cần bạn quyết định trước khi chạy thật
Xem `docs/DECISIONS.md`. Quan trọng nhất: **dùng Claude Pro để chạy tự động 24/7 trên server có phù hợp điều khoản và giới hạn không** (D-07) – chưa được xác minh, cần bạn kiểm tra chính sách Anthropic hiện hành.

## Kiểm tra bộ khung
```bash
python3 scripts/validate_fixtures.py   # cần: pip install jsonschema pyyaml
```
