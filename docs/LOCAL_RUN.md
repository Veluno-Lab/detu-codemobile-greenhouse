# Chạy agent trên máy của bạn (từ đầu đến lúc push thử)

Mục tiêu: sau khi làm xong, bạn **push một commit lên `main` của BE hoặc FE** và trong vài chục giây agent tự phát hiện, phân tích, sửa Zalo Mini App, test, rồi báo cáo vào Telegram.

> Cách nhanh nhất: `./run.sh` (làm hết các bước 1–6 và tự hỏi những gì cần hỏi). Tài liệu này giải thích từng bước để bạn hiểu và xử lý khi có lỗi.

## Tổng quan 2 phút

```
Bạn push lên main của BE/FE
        │   (agent hỏi GitHub mỗi 60 giây: "main có commit mới không?")
        ▼
Agent phát hiện ──► phân tích (Claude Pro) ──► sửa Zalo Mini App (Claude Pro)
                                                      │
                  Telegram ◄── báo cáo ◄── test/typecheck/build ◄──┘
```
- **Mặc định `dry_run=1`**: agent làm hết nhưng **không đẩy nhánh và không tạo PR** trên `greenhouse-mobile`. Kết quả nằm trong báo cáo Telegram và thư mục `data/workspaces/jobs/job-N/mobile` (đã commit sẵn trên nhánh `agent/...`). Bật PR thật ở bước 8.
- Mini App được code **bắt buộc**. React Native (native) tùy chọn, mặc định tắt (xem bước 7).
- Agent **không bao giờ merge** và không bao giờ đẩy lên `main`.

---

## Bước 0 — Cần có sẵn trên máy
| Cần | Kiểm tra | Ghi chú |
|---|---|---|
| Node ≥ 22.13 | `node -v` | Máy bạn đang v26: đủ |
| git + SSH tới GitHub | `ssh -T git@github.com` | Phải clone được 3 repo (BE, FE, mobile). `run.sh check` sẽ thử |
| Claude Code đã đăng nhập gói **Pro** | xem bước 2 | Extension Claude Code trong VS Code là đủ |
| Telegram | điện thoại/PC | để tạo bot, bước 3 |

## Bước 1 — Lấy mã và cài đặt
```bash
cd newcode/detu-codemobile-greenhouse      # (hoặc git clone git@github.com:Veluno-Lab/detu-codemobile-greenhouse.git)
git branch --show-current                    # phải là feat/m8-pipeline-report-ops (chứa đủ M1-M8)
./run.sh setup
```
`setup` làm: kiểm tra công cụ → `npm ci` → tải Chromium (chụp ảnh giao diện, ~150 MB, một lần) → tạo `.env` (quyền 600) và `config/agent.config.yaml` → dò đường dẫn `claude` → hỏi token Telegram.
Hai tệp đó **không bao giờ được commit** (đã có trong `.gitignore`).

> Lưu ý: các nhánh `feat/m3…m8` xếp chồng nhau và **chưa merge vào `main`**; nhánh `feat/m8-pipeline-report-ops` chứa đủ mọi thứ (kể cả `run.sh`). Sau khi bạn merge, dùng `main`.

## Bước 2 — Claude Pro
Agent dùng **đăng nhập gói thuê bao** của Claude Code, không dùng API key.
```bash
npm run agent -- claude-status
```
Kết quả mong đợi: `"loggedIn": true`, `"subscriptionType": "pro"`. Nếu chưa:
```bash
"$(grep ^CLAUDE_CLI_PATH .env | cut -d= -f2-)" auth login     # đăng nhập, rồi chạy lại claude-status
```
Quan trọng:
- **Đừng đặt `ANTHROPIC_API_KEY`**: biến này chuyển sang tính phí API. Agent cũng tự bỏ nó khỏi môi trường của Claude.
- Mỗi job thật dùng khoảng **2–5 phút và vài lượt Claude** (lần chạy thử của tôi: phân tích ~1,3 phút, code ~0,5 phút). Job chỉ sửa tài liệu/test **không dùng Claude**.
- `claude.rate_limit.max_jobs_per_day` (mặc định 20 job/24 giờ) chặn agent đốt hạn mức khi nhiều người push liên tiếp.
- Hết hạn mức trước giờ reset ⇒ agent **tạm dừng, giữ job, báo Telegram** (kèm giờ reset nếu đọc được), rồi tự chạy lại.
- Phiên đăng nhập có hạn (`loginExpiresAt`): agent nhắc trên Telegram khi còn ≤ 3 ngày.

## Bước 3 — Telegram
1. Mở Telegram, nhắn **@BotFather** → `/newbot` → đặt tên → nhận **token** (dạng `123456789:AA…`).
2. Tạo một **group** (hoặc dùng group có sẵn), **thêm bot vào group**.
3. Gửi **một tin nhắn bất kỳ trong group** (hoặc `/start`). Bot chỉ thấy group sau khi có tin nhắn.
4. Chạy:
```bash
./run.sh telegram
```
Dán token (nhập ẩn, lưu vào `.env`), chọn đúng group trong danh sách (id âm, dạng `-100…`), agent lưu `TELEGRAM_CHAT_ID` và gửi một tin thử. **Điện thoại phải nhận được tin.**

Không muốn dùng Telegram lúc này: `AGENT_TELEGRAM=0 ./run.sh` (báo cáo vẫn nằm ở `data/reports/<job>/report.txt`).

## Bước 4 — Kiểm tra mọi thứ
```bash
./run.sh check
```
Phải thấy toàn dấu ✔: Node, `.env`, config, **SSH đọc được 3 repo**, **Claude đã đăng nhập: pro**, **Telegram gửi được**, cấu hình hợp lệ. Mỗi ✘ đều kèm cách sửa.

## Bước 5 — Chạy thử 1 job thật (khuyên làm trước khi push)
```bash
./run.sh try
```
Chạy trọn quy trình trên **commit mới nhất của BE và FE** (hiện có), `dry_run` nên không đẩy gì. Mất vài phút, tốn một ít hạn mức Claude, và bạn sẽ nhận **báo cáo Telegram đầu tiên**. Dữ liệu thử nằm ở `data/try/` (không lẫn với dữ liệu thật).

## Bước 6 — Chạy agent
```bash
./run.sh            # = setup + check + start, chạy ở foreground, Ctrl+C để dừng
# hoặc chạy nền:
./run.sh bg         # chạy nền
./run.sh logs       # xem log dễ đọc (Ctrl+C để thoát xem, agent vẫn chạy)
./run.sh status     # trạng thái + các job gần đây
./run.sh stop
```
Lần chạy đầu agent chỉ **ghi lại commit hiện tại làm mốc** (log `poll baseline`), không xử lý lịch sử. Từ đó, mỗi commit mới trên `main` của BE/FE sẽ được xử lý. Khi khởi động lại, agent tiếp tục từ commit nó thấy lần cuối (không bỏ sót commit push lúc agent tắt).

### Thử "push là agent tự chạy"
> ⚠️ **Push lên `main` của BE/FE kích hoạt CI/CD của dự án** (theo tài liệu kiến trúc: push `main` → build image → Argo CD triển khai). Hãy chọn thay đổi vô hại, hoặc làm trên môi trường dev.

Ba thử nghiệm, từ rẻ đến đắt:

| # | Bạn push | Agent làm | Kỳ vọng ở Telegram |
|---|---|---|---|
| 1 | Chỉ sửa một dòng trong `README.md` (BE hoặc FE) | Kết luận bằng quy tắc, **không gọi Claude** | `NO MOBILE CHANGE` sau ~1 phút |
| 2 | Sửa chữ hiển thị trong một trang **chỉ web** (vd. `src/pages/reports/...` hoặc `src/pages/system/...` của FE) | Quy tắc "chỉ-web" → không gọi Claude | `NO MOBILE CHANGE` |
| 3 | Đổi hợp đồng API mà Mini App có dùng (vd. thêm/đổi một trường trong DTO đơn hàng, hoặc đổi tên một trạng thái) | Claude phân tích, sửa Mini App, chạy typecheck/build/kiểm tra hợp đồng | `PARTIAL SUCCESS` kèm danh sách việc cần người xem; code đã commit trên nhánh `agent/…` |

Thời gian: tối đa ~60 giây để phát hiện (chu kỳ poll) + 1–5 phút xử lý.

### Đọc báo cáo
- **SUCCESS**: có commit, mọi kiểm tra bắt buộc đạt, không còn gì để người xem. Hiếm gặp khi có đổi giao diện.
- **PARTIAL SUCCESS**: có việc hữu ích nhưng cần người (kiểm thử thủ công trên Zalo thật, câu hỏi nghiệp vụ, đang `dry_run`...). **Đây là kết quả bình thường.**
- **FAILED**: kiểm tra bắt buộc đỏ sau 3 vòng tự sửa, hoặc diff lộ secret.
- **NO MOBILE CHANGE**: thay đổi web không ảnh hưởng mobile.
- Dòng `[thật]` nghĩa là lệnh được chạy thật. **Không phải E2E với dữ liệu thật**: mục E2E luôn là `bị chặn` cho tới khi có môi trường BE test.

## Bước 7 — Bật/tắt phần native (React Native)
Trong `config/agent.config.yaml`:
```yaml
workflow:
  platforms:
    zalo:   { enabled: true }    # BẮT BUỘC, không tắt được
    native: { enabled: false }   # đổi thành true khi muốn agent cũng code React Native
```
Bật `native` mà `apps/mobile/package.json` chưa có thì agent **bỏ qua bước native và ghi chú trong báo cáo**, không báo lỗi. iOS luôn là "chưa chạy" trên Linux/máy không có Xcode.

## Bước 8 — Bật tạo PR thật (khi đã tin báo cáo)
1. Tạo token: GitHub → Settings → Developer settings → **Fine-grained tokens** → chỉ chọn repo **greenhouse-mobile** → quyền **Contents: Read and write** + **Pull requests: Read and write**.
2. Trong `.env`: `GITHUB_TOKEN=<token>` và `AGENT_DRY_RUN=0`.
3. `./run.sh stop && ./run.sh bg`.

Từ giờ mỗi job có thay đổi sẽ: đẩy nhánh `agent/<job>-sync-<sha>` và mở **PR draft** vào `main` của `greenhouse-mobile`, gắn nhãn `agent-generated`. Đẩy dùng khóa SSH của máy bạn. Không bao giờ force-push, không bao giờ đẩy lên `main`, không tự merge.

## Gỡ lỗi nhanh
| Hiện tượng | Cách xử lý |
|---|---|
| `check`: SSH không đọc được repo | `ssh -T git@github.com`; thêm khóa SSH vào GitHub; đảm bảo tài khoản có quyền đọc 3 repo |
| `check`: Claude chưa đăng nhập | `"$CLAUDE_CLI_PATH" auth login` rồi `./run.sh check` |
| Không thấy `claude` | Mở VS Code có extension Claude Code, hoặc `npm install -g @anthropic-ai/claude-code`; rồi `./run.sh setup` |
| `telegram` không thấy group | Đã thêm bot vào group chưa? Đã gửi tin trong group sau khi thêm chưa? Nếu group bật chế độ riêng tư của bot, gõ `/start@tên_bot` |
| Push xong 2 phút vẫn không thấy gì | `./run.sh logs` xem có dòng `poll detected new commits`. Poll chỉ xem nhánh `main`. Khởi động lần đầu chỉ ghi mốc |
| Telegram báo "Claude đã hết hạn mức" | Bình thường: agent tự dừng, giữ job và chạy lại sau giờ reset. `./run.sh status` xem giờ |
| Muốn xử lý lại một commit đã xử lý | `npm run agent -- run --be <base>..<head>` dùng `DATA_DIR` khác, hoặc xóa `data/agent.db` (xóa cả lịch sử job) |
| Dừng hẳn việc tự xử lý, chỉ theo dõi | `AGENT_WORKER=0 ./run.sh start` |
| Muốn xem agent đã làm gì | `data/reports/<job>/report.txt`, `data/jobs/<job>/` (prompt và câu trả lời của Claude), `data/workspaces/jobs/job-N/mobile` (git log trên nhánh agent) |

## Điều agent KHÔNG làm (để bạn không bất ngờ)
- Không test E2E với BE chạy thật, không kiểm thử trên Zalo thật/iOS: các mục đó luôn nằm trong "cần kiểm thử thủ công".
- Chỉ chụp ảnh giao diện các màn **không cần đăng nhập** (cấu hình `screenshots.routes`); chưa tự đăng nhập để chụp màn trong.
- Không tự quyết các câu hỏi nghiệp vụ: nó hỏi trong báo cáo thay vì đoán.
- Chưa chạy bằng Docker (đã viết Dockerfile/compose nhưng chưa build thử).
