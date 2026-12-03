# 05 · Claude Code Execution Engine

Thành phần duy nhất được phép chạy `claude`. Nằm ở `src/engine/`.

## Trách nhiệm
Khởi chạy Claude Code theo từng job → truyền prompt + ngữ cảnh → nạp CLAUDE.md/skills/agents của `runtime/` → giới hạn tool → thu stdout/stderr/mã thoát → kiểm soát timeout → nhận diện lỗi auth/giới hạn → validate đầu ra → trả kết quả cho workflow.

## Giao diện (TypeScript, dự kiến)
```ts
interface EngineRequest {
  jobId: number; step: 'analyze' | 'code-zalo' | 'code-native' | 'diagnose-test' | 'summarize-report';
  cwd: string;                  // workspace
  agent?: string;               // tên subagent trong runtime/.claude/agents
  promptFile: string;           // runtime/prompts/*.md đã điền biến
  allowedTools: string[]; disallowedTools: string[];
  maxTurns: number; timeoutMs: number;
  outputSchema?: string;        // schemas/*.json; có thì validate
}
interface EngineResult {
  ok: boolean; mode: 'claude' | 'mock';
  failure?: 'timeout' | 'rate_limited' | 'auth_failed' | 'bad_output' | 'nonzero_exit';
  output?: unknown; rawLogPath: string; durationMs: number;
}
```

## Xác thực & giới hạn – RỦI RO CẦN BẠN QUYẾT ĐỊNH (D-07)
Chủ dự án muốn dùng **Claude Pro** thay API trả phí. Những gì đã tìm thấy (nguồn bên thứ ba + issue GitHub, **chưa phải xác nhận chính thức**):

- Có lệnh `claude setup-token` sinh token OAuth dùng cho môi trường không giao diện, đặt vào biến `CLAUDE_CODE_OAUTH_TOKEN`. Một số nguồn nói token hiệu lực khoảng 1 năm.
- Có báo cáo: `claude -p` với token này vẫn có thể báo "Credit balance is too low" (yêu cầu API credit); và trên Linux headless có lỗi 401 khi access token hết hạn mà không tự làm mới. → Phải **thử thật ở M0**, không tin.
- Đặt `ANTHROPIC_API_KEY` sẽ **bỏ qua** gói thuê bao và tính phí API – không đặt biến này nếu muốn dùng Pro.
- Gói Pro có hạn mức dùng theo cửa sổ thời gian; job dài có thể dừng giữa chừng. Chưa xác minh được việc chạy tự động 24/7 bằng gói cá nhân có phù hợp **điều khoản sử dụng** hay không.

Vì vậy engine hỗ trợ 3 chế độ xác thực, chọn bằng cấu hình, không hardcode:
1. `subscription_login` – đã `claude` đăng nhập tương tác trên server (ưu tiên thử trước).
2. `subscription_token` – `CLAUDE_CODE_OAUTH_TOKEN`.
3. `api_key` – `ANTHROPIC_API_KEY` (phương án dự phòng hợp lệ nếu 1–2 không dùng được; cần chủ dự án đồng ý chi phí).

**Việc phải làm trước khi chạy tự động thật:** đọc điều khoản/chính sách Anthropic hiện hành cho gói đang dùng và ghi kết luận vào `DECISIONS.md` D-07. Không tìm cách vượt giới hạn hay dùng cơ chế đăng nhập không được hỗ trợ.

Khi chạm giới hạn: job chuyển `engine_rate_limited`, **không retry liên tục**; engine lùi theo thời gian (config), gửi cảnh báo Telegram, các job sau xếp hàng chờ. Có `max_jobs_per_day` để tự giới hạn tiêu thụ.

## Cờ CLI (ĐÃ XÁC MINH trên Claude Code 2.1.332, macOS, 2026-12-03)
Nguồn: `claude --help` và các lần chạy thật. Dùng trong `src/engine/runner.ts`.

| Mục đích | Cờ | Ghi chú đã quan sát |
|---|---|---|
| Không tương tác | `-p` / `--print` | Cần đóng stdin (runner dùng `stdio: ignore`); nếu để mở CLI chờ 3 giây rồi cảnh báo "no stdin data received" |
| Đầu ra JSON | `--output-format json` | Chỉ có tác dụng với `-p`. Một object: `result`, `is_error`, `subtype`, `terminal_reason`, `api_error_status`, `permission_denials[]`, `total_cost_usd`, `num_turns`, `session_id`, `usage` |
| Không lưu phiên | `--no-session-persistence` | Chỉ với `-p` |
| Cho/cấm công cụ | `--allowedTools`, `--disallowedTools` | Danh sách phân tách bằng dấu phẩy; mẫu dạng `Bash(git diff *)` |
| Tắt công cụ | `--tools ""` | Dùng cho lần thử "OK" |
| Chế độ quyền | `--permission-mode` | Giá trị: `acceptEdits, auto, bypassPermissions, manual, dontAsk, plan` |
| Số lượt tối đa | `--max-turns N` | **Không có trong `--help` nhưng được chấp nhận và thực thi**: vượt thì thoát mã 1, `subtype: error_max_turns`, `terminal_reason: max_turns`. Có thể bị đổi/bỏ ở bản sau → có test phát lại output thật |
| Thêm thư mục đọc được | `--add-dir` | Dạng biến-lượng (variadic): runner luôn đặt cờ khác ngay sau, prompt luôn đứng sau `--max-turns N` để không bị nuốt |
| Chọn subagent | `--agent <tên>` | Lấy từ `<cwd>/.claude/agents` |
| Thêm system prompt | `--append-system-prompt` | |
| Khác (chưa dùng) | `--json-schema`, `--max-budget-usd`, `--model`, `--fallback-model`, `--settings`, `--setting-sources`, `--bare` | `--bare` KHÔNG dùng: nó chỉ chấp nhận API key, không đọc đăng nhập thuê bao |
| Cờ lạ | — | CLI từ chối: `error: unknown option '...'`, thoát mã 1 |

### Hành vi quan trọng đã quan sát
- **Chưa đăng nhập:** JSON `result: "Not logged in · Please run /login"`, `is_error: true`, thoát mã 1, `subtype: "success"` (!), `terminal_reason: "api_error"`. Đừng dựa vào `subtype` để biết thành công.
- **Đăng nhập nằm trong kho credential của hệ điều hành, không phải biến môi trường.** Chạy với môi trường rỗng chỉ có `PATH`+`HOME` thì CLI báo chưa đăng nhập; thêm `USER, LOGNAME, SHELL, LANG, TERM, TMPDIR` thì đăng nhập được. Vì vậy allow-list env của runner có các biến này.
- **`claude auth status`**: JSON gồm `loggedIn, authMethod, subscriptionType, loginExpiresAt` (và e-mail, mã tổ chức: dịch vụ **không bao giờ lưu hoặc in** hai trường này). Không tốn hạn mức → dùng cho `/healthz`, giám sát định kỳ và cảnh báo sắp hết hạn đăng nhập.
- **Chế độ quyền cho chạy headless:** `dontAsk` từ chối công cụ không có trong danh sách cho phép mà **không treo** (thoát mã 0, ghi vào `permission_denials`); `acceptEdits` + `--allowedTools Write` cho phép tạo tệp. → bước phân tích dùng `dontAsk`, bước coding dùng `acceptEdits`. Engine luôn đưa `permission_denials` ra log/báo cáo.
- **Gói Pro:** lệnh `-p` nhỏ chạy thành công bằng đăng nhập thuê bao (không thấy lỗi "credit balance"). `total_cost_usd` vẫn được báo (giá trị tương đương API, chỉ để tham khảo). Hành vi dài hạn, trần sử dụng và điều khoản cho chạy tự động **vẫn chưa xác minh** (D-07).
- **Vị trí CLI:** không có trong PATH; bản tìm thấy là binary đi kèm extension VS Code (`~/.vscode/extensions/anthropic.claude-code-<version>-<platform>/resources/native-binary/claude`), đường dẫn đổi theo phiên bản. Trên "server": cài bản độc lập bằng `claude install` rồi đặt `CLAUDE_CLI_PATH`.
- **Chưa quan sát được:** thông điệp thật khi **hết hạn mức**. Trường `api_error_status` (kỳ vọng 429) và các mẫu chữ trong `src/engine/limits.ts` vẫn là phỏng đoán.

## Giới hạn dùng của Claude Pro & thông báo Telegram
Yêu cầu của chủ dự án: khi tài khoản Claude Pro hết hạn mức trước giờ reset, **báo ngay lên Telegram**.
Thiết kế:
1. Engine phân loại lỗi thành `rate_limited` (hết hạn mức/quota), `auth_failed`, `max_turns`, `other` bằng `src/engine/limits.ts`: **tín hiệu có cấu trúc trước** (`subtype`, `terminal_reason`, `api_error_status` - đã thấy ở output thật), sau đó mới tới mẫu chữ. Với `auth_failed` và `max_turns` đã có output thật làm fixture (`fixtures/real-cli/`). Với `rate_limited` mẫu vẫn là **heuristic chưa xác minh** vì chưa gặp thông điệp thật; phải bổ sung khi bắt được.
2. Nếu thông điệp có thời điểm reset (epoch hoặc giờ) thì parse thành `resetAt`; nếu không, dùng `claude.rate_limit.backoff_minutes`.
3. Job → `engine_rate_limited`, hàng đợi **tạm dừng tới `resetAt`** (bảng `engine_state`), không retry mù.
4. Gửi Telegram một lần cho mỗi cửa sổ giới hạn (dedupe theo `resetAt`): nội dung gồm job id, bước, thời điểm reset dự kiến (hoặc "chưa rõ, thử lại sau N phút") và số job đang chờ. Khi tới giờ reset và engine chạy lại thành công, gửi tin "đã hoạt động lại".
5. `auth_failed`: báo ngay. Ngoài ra `src/engine/auth-monitor.ts` chạy `claude auth status` định kỳ (mặc định 60 phút, miễn phí): mất đăng nhập → tạm dừng + báo; đăng nhập lại → **tự chạy tiếp**; còn ≤ 3 ngày hết hạn đăng nhập → nhắc mỗi ngày một lần.

## Nạp ngữ cảnh vào workspace job
Engine tạo workspace: `repos/` (mobile ghi được; be/fe chỉ đọc) và đồng bộ:
- `runtime/CLAUDE.mobile.md` → `<mobile>/CLAUDE.md` (hoặc `.claude/` cục bộ không commit – xem D-09)
- `runtime/.claude/agents/*`, `runtime/.claude/skills/*` → `<mobile>/.claude/…`
- `runtime/claude-settings.mobile.json` → `<mobile>/.claude/settings.json` (deny push, deny đọc `.env`, deny mạng)
- Các tệp này **không được commit vào PR** (engine thêm vào `.git/info/exclude`).

## Prompt theo bước
`runtime/prompts/*.md` có biến `{{job_id}} {{be_range}} {{fe_range}} {{impact_json}} {{memory_notes}} {{platform}}`. Điền bằng code, không để AI tự điền.

## Mock
`CLAUDE_MODE=mock` đọc đầu ra từ `fixtures/engine/*.json` (gắn nhãn giả lập). Chỉ dùng cho test của dịch vụ; báo cáo job ghi `engine_mode: mock` và không bao giờ cho SUCCESS thật.
