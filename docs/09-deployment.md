# 09 · Triển khai trên Linux Server (BẢN NHÁP)

> Soạn trước khi có mã; **M8 phải chạy thử từng bước trên Ubuntu sạch rồi sửa lại**. Lệnh dưới đây là điểm xuất phát, chưa được kiểm chứng trên server của bạn.

Giả định: Ubuntu 22.04/24.04, user `agent` không phải root, có domain HTTPS cho webhook (vd. `agent.example.com`).

## 1. Chuẩn bị server
```bash
sudo apt update && sudo apt install -y git curl ca-certificates ufw
sudo adduser --disabled-password --gecos "" agent
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable
```

## 2. Docker + Node
```bash
# Docker: theo hướng dẫn chính thức https://docs.docker.com/engine/install/ubuntu/
sudo usermod -aG docker agent
# Node 22 (cài bằng nvm hoặc NodeSource), kiểm tra:
node -v    # >= 22
```

## 3. SSH deploy key (mỗi repo một khóa)
```bash
sudo -iu agent
mkdir -p ~/.ssh && chmod 700 ~/.ssh
for r in be fe mobile; do ssh-keygen -t ed25519 -N "" -C "gh-agent-$r" -f ~/.ssh/gh_$r; done
cat ~/.ssh/gh_*.pub   # thêm vào GitHub → repo → Settings → Deploy keys
# be, fe: KHÔNG tick "Allow write access". mobile: tick write.
```
`~/.ssh/config`:
```
Host gh-be     HostName github.com  User git  IdentityFile ~/.ssh/gh_be     IdentitiesOnly yes
Host gh-fe     HostName github.com  User git  IdentityFile ~/.ssh/gh_fe     IdentitiesOnly yes
Host gh-mobile HostName github.com  User git  IdentityFile ~/.ssh/gh_mobile IdentitiesOnly yes
```
(mỗi `Host` một khối nhiều dòng). Kiểm tra: `git ls-remote git@gh-be:think-mercenary/green-house-erp-be.git`.
Mở PR cần token GitHub quyền tối thiểu (fine-grained, chỉ repo mobile: Contents RW, Pull requests RW) → `GITHUB_TOKEN` trong env.

## 4. Claude Code CLI
```bash
npm install -g @anthropic-ai/claude-code
claude --version
claude            # đăng nhập tương tác lần đầu (mở URL trên máy có trình duyệt nếu server không có)
```
Sau đó **thử thật**: `claude -p "trả lời OK" --output-format json`. Ghi kết quả vào `docs/05-claude-engine.md`. Xem cảnh báo giới hạn/điều khoản ở đó (D-07). Phương án token: chạy `claude setup-token` trên máy có trình duyệt, đặt kết quả vào `CLAUDE_CODE_OAUTH_TOKEN`. **Không** đặt `ANTHROPIC_API_KEY` nếu muốn dùng gói thuê bao.

## 5. Telegram
1. Chat với @BotFather → `/newbot` → lấy token → `TELEGRAM_BOT_TOKEN`.
2. Thêm bot vào group; lấy group id (số âm) bằng `getUpdates` sau khi gửi một tin vào group → `TELEGRAM_CHAT_ID`.

## 6. Cài và chạy dịch vụ
```bash
git clone <repo-của-dịch-vụ-này> ~/greenhouse-mobile-agent && cd ~/greenhouse-mobile-agent
cp .env.example .env && chmod 600 .env && nano .env      # điền giá trị thật, KHÔNG commit
cp config/agent.config.example.yaml config/agent.config.yaml
docker compose up -d --build
curl -s localhost:8787/healthz
```

## 7. Webhook GitHub (làm cho be và fe)
Repo → Settings → Webhooks → Add: Payload URL `https://agent.example.com/webhooks/github`, Content type `application/json`, Secret = `GITHUB_WEBHOOK_SECRET`, events: **Push** và **Pull requests**. Reverse proxy HTTPS (Caddy/Nginx) trỏ về cổng 8787.

## 8. Kiểm tra sau cài
1. `GET /healthz` → ok, đăng nhập Claude ok.
2. Webhook → "Recent Deliveries" 2xx. Gửi lại delivery cũ → không tạo job thứ hai.
3. `agent job <id>`: chạy một thay đổi giả lập ở BE (nhánh thử, không phải `main` thật) hoặc replay payload mẫu bằng `agent replay fixtures/...` (chỉ để kiểm tra đường ống; nhãn mock).
4. Kiểm tra PR mobile, ảnh, tin Telegram.

## 9. Vận hành
- Khởi động lại: `docker compose restart`. Log: `docker compose logs -f agent`.
- Cập nhật: `git pull && docker compose up -d --build`.
- Backup: `data/agent.db` (dùng `sqlite3 .backup`) và `memory/` (git bundle). Restore: dừng dịch vụ, chép lại, khởi động.
- Claude hết phiên/giới hạn: xem `/healthz`; đăng nhập lại; job `engine_auth_failed` tự `queued` lại sau khi `agent resume`.

## 10. Lỗi thường gặp
| Hiện tượng | Nguyên nhân hay gặp | Cách xử lý |
|---|---|---|
| Webhook 401 | Sai secret / proxy sửa body | Kiểm tra secret; proxy phải giữ nguyên raw body |
| `Permission denied (publickey)` | Sai deploy key / Host alias | `ssh -T git@gh-mobile` |
| Claude 401 / "credit balance" | Token hết hạn hoặc print mode đòi credit | Xem `05-claude-engine.md`; đăng nhập lại hoặc chọn `api_key` nếu chủ dự án đồng ý |
| Job kẹt `running` | Process chết | Chờ lease hết hạn hoặc `agent retry <id>` |
