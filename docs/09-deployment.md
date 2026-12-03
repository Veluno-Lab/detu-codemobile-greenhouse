# 09 · Triển khai & vận hành

Cập nhật theo mã thật (M8). Mỗi mục ghi rõ **đã thử thật** hay **chưa thử**.

| Cách chạy | Trạng thái |
|---|---|
| Chạy trực tiếp bằng Node trên máy (`npm run dev` / `node dist/main.js`) | **Đã chạy thật** trên macOS (máy dev, đóng vai server) |
| Docker Compose (`Dockerfile`, `docker-compose.yml`) | **Chưa build/chạy** (Docker daemon tắt khi phát triển). Cú pháp compose hợp lệ; `docker compose build` có thể lộ lỗi nhỏ lần đầu |

## 0. Yêu cầu
- Node ≥ 22.13 (dùng `node:sqlite` có sẵn), `git`, `ssh`, `npm`.
- Claude Code CLI đã đăng nhập (xem mục 3).
- Chromium cho Playwright: `npx playwright-core install chromium` (cache ngoài repo, ~150 MB). Thiếu thì bước chụp ảnh báo lỗi trong báo cáo, job không hỏng.
- (Tùy chọn) Telegram bot + group, GitHub token để mở PR.

## 1. Cài đặt (trực tiếp trên máy/server)
```bash
git clone git@github.com:Veluno-Lab/detu-codemobile-greenhouse.git && cd detu-codemobile-greenhouse
npm ci
npx playwright-core install chromium
cp .env.example .env && chmod 600 .env                         # điền secret, KHÔNG commit
cp config/agent.config.example.yaml config/agent.config.yaml   # xem mục 2
export AGENT_CONFIG=config/agent.config.yaml
npm run agent -- config check       # phải in "cấu hình hợp lệ"
npm run agent -- claude-status      # loggedIn: true
npm run dev                         # webhook + worker, cổng 8787
```
Chạy lâu dài: dùng `pm2`/`systemd`/Docker để tự khởi động lại; `node dist/main.js` sau `npm run build`.

## 2. Cấu hình quan trọng (`config/agent.config.yaml`)
| Khóa | Ý nghĩa |
|---|---|
| `github.repos.*.url` | URL SSH 3 repo. Dùng alias host (`git@gh-be:`…) nếu mỗi repo một deploy key |
| `github.pr.dry_run` | **`true` mặc định**: chạy hết quy trình nhưng không đẩy nhánh/không tạo PR. Chỉ đặt `false` khi đã có `GITHUB_TOKEN` và deploy key ghi cho repo mobile |
| `workflow.worker_enabled` | `false` mặc định: chỉ nhận webhook và xếp hàng. Đặt `true` để tự xử lý job |
| `workflow.platforms.zalo.enabled` | **Bắt buộc `true`** (đặt `false` sẽ báo lỗi cấu hình): Zalo Mini App luôn được code vì test local dễ, không cần build/giả lập |
| `workflow.platforms.native.enabled` | **Tùy chọn**: có code cho React Native không. Bật mà `apps/mobile/package.json` chưa có thì bước native bị bỏ qua kèm ghi chú, không làm job lỗi |
| `claude.auth_mode` | `subscription_login` (khuyên dùng, đã thử) / `subscription_token` / `api_key` |
| `claude.cli_path` hoặc env `CLAUDE_CLI_PATH` | Đường dẫn `claude` nếu không có trong PATH |
| `testing.real_env.mode` | `none` (E2E báo "bị chặn") hoặc `external` (chỉ kiểm tra kết nối tới BE test). **Docker tự dựng BE+Mongo chưa hỗ trợ** |
| `screenshots.routes` | Danh sách màn **không cần đăng nhập** để chụp trước/sau |
| `telegram.send_engine_alerts` | Báo khi Claude hết hạn mức / mất đăng nhập |

## 3. Claude Code trên server
```bash
npm install -g @anthropic-ai/claude-code      # hoặc: claude install
claude auth login                              # đăng nhập thuê bao (mở URL trên máy có trình duyệt nếu server không có)
claude auth status                             # loggedIn: true, subscriptionType, loginExpiresAt
```
- Dịch vụ tự kiểm tra `claude auth status` mỗi `auth_check_interval_minutes` (miễn phí): mất đăng nhập → tạm dừng + báo Telegram, đăng nhập lại → tự chạy tiếp; còn ≤ 3 ngày hết hạn đăng nhập → nhắc mỗi ngày.
- **Không** đặt `ANTHROPIC_API_KEY` khi dùng thuê bao (sẽ chuyển sang tính phí API; dịch vụ cũng bỏ biến này khỏi môi trường của Claude).
- Chưa xác minh: trần sử dụng khi chạy 24/7 và điều khoản cho chạy tự động bằng gói cá nhân (D-07). Khi chạm giới hạn: job được giữ lại, hàng đợi tạm dừng tới giờ reset, Telegram báo (xem `05-claude-engine.md`).

## 4. SSH deploy key (mỗi repo một khóa)
```bash
for r in be fe mobile; do ssh-keygen -t ed25519 -N "" -C "gh-agent-$r" -f ~/.ssh/gh_$r; done
# GitHub → repo → Settings → Deploy keys: be, fe KHÔNG tick "Allow write access"; mobile tick write
```
`~/.ssh/config`: mỗi `Host gh-be|gh-fe|gh-mobile` một khối riêng (`HostName github.com`, `User git`, `IdentityFile`, `IdentitiesOnly yes`).
Kiểm tra: `git ls-remote git@gh-be:think-mercenary/green-house-erp-be.git`.
Mở PR cần token fine-grained **chỉ repo mobile**: Contents RW + Pull requests RW → `GITHUB_TOKEN`.

## 5. Telegram
@BotFather → `/newbot` → `TELEGRAM_BOT_TOKEN`. Thêm bot vào group, lấy id group (số âm) qua `getUpdates` → `TELEGRAM_CHAT_ID`.
Thử: `npm run agent -- test-telegram`.

## 6. Webhook GitHub (be và fe)
Repo → Settings → Webhooks: URL `https://<domain>/webhooks/github`, Content type `application/json`, Secret = `GITHUB_WEBHOOK_SECRET`, sự kiện **Push** + **Pull requests**. Đặt reverse proxy HTTPS (Caddy/Nginx) trước cổng 8787 và giữ nguyên body (HMAC tính trên byte gốc).

## 7. Docker Compose (chưa thử)
```bash
mkdir -p secrets/ssh secrets/claude data
cp ~/.ssh/gh_* ~/.ssh/config ~/.ssh/known_hosts secrets/ssh/ ; chmod 600 secrets/ssh/gh_*   # đường dẫn trong config trong container: /home/node/.ssh
cp config/agent.config.example.yaml config/agent.config.yaml
docker compose build
docker compose run --rm agent claude auth login      # đăng nhập Claude, lưu vào ./secrets/claude
docker compose up -d && docker compose logs -f agent
```
Dữ liệu cần backup: `./data` (SQLite + Memory + báo cáo) và `./secrets`.

## 8. Kiểm tra sau cài đặt
1. `/healthz` → `ok`, `claude.loggedIn: true`.
2. `npm run agent -- replay fixtures/github-push.sample.json --url http://localhost:8787` (payload **giả lập**, repo `think-mercenary/green-house-erp-be`): 202 queued; gửi lại → `duplicate`. Dùng cho kiểm tra đường ống, không phải kiểm thử nghiệp vụ.
3. **Chạy thử thật không đẩy gì:** `npm run agent -- run --be <base>..<head> [--fe <base>..<head>]` với `dry_run: true` (dùng commit thật của repo web). Xem báo cáo, nhánh nằm trong `data/workspaces/jobs/job-N/mobile`.
4. Telegram nhận báo cáo; ảnh Trước|Sau|Khác biệt khi có đổi UI.
5. Sau khi hài lòng: `dry_run: false`, `worker_enabled: true`, khởi động lại.

## 9. Vận hành
| Việc | Lệnh |
|---|---|
| Trạng thái | `agent status`, `agent jobs`, `agent job <id>`, `/healthz` |
| Tạm dừng/chạy tiếp | `agent pause` / `agent resume` (resume thả ngay các job đang chờ giờ reset) |
| Làm lại job lỗi | `agent retry <id>` |
| Xem/gửi lại báo cáo | `agent report <id> [--send]` |
| Memory | `agent memory list|show|confirm|history|restore|retrieve|bootstrap` |
| Backup | dừng dịch vụ, copy `data/` (hoặc `sqlite3 data/agent.db ".backup x.db"` + `git bundle` trong `data/memory`) |
| Khôi phục Memory | `agent memory history` rồi `agent memory restore <commit>` (tạo commit mới, không viết lại lịch sử) |
| Cập nhật | `git pull && npm ci && npm run build` rồi khởi động lại |

## 10. Lỗi thường gặp
| Hiện tượng | Nguyên nhân hay gặp | Xử lý |
|---|---|---|
| Webhook 401 | Sai secret / proxy sửa body | Kiểm tra secret; proxy phải giữ raw body |
| `Permission denied (publickey)` | Sai deploy key / alias | `ssh -T git@gh-mobile` |
| `claude-status` báo `loggedIn:false` hoặc job "Not logged in" | Hết phiên | `claude auth login`; hệ thống tự chạy tiếp |
| CLI chỉ báo chưa đăng nhập khi chạy từ dịch vụ | Môi trường thiếu `USER/LOGNAME/HOME` (đăng nhập nằm ở kho credential của hệ điều hành) | Chạy dịch vụ bằng đúng user đã đăng nhập |
| Job "paused" mãi | Claude hết hạn mức hoặc hết credit | `agent status` xem lý do/giờ reset; hết credit cần xử lý thủ công rồi `agent resume` |
| Báo cáo "Không có ảnh giao diện" | Chưa cấu hình `screenshots.routes` hoặc chưa cài Chromium | Xem mục 0 và 2 |
| Mobile repo đã có `CLAUDE.md`/`.claude/` | Agent từ chối ghi đè | Cần chiến lược gộp (xem `05-claude-engine.md`) |
