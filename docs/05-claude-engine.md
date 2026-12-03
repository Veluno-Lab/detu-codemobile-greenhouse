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

## Cờ CLI
Dự kiến dùng (cần xác minh `claude --help` ở M0, điền kết quả vào mục "Đã xác minh"): chế độ in không tương tác `-p`; `--output-format json`; `--allowedTools` / `--disallowedTools`; `--max-turns`; `--permission-mode`; `--append-system-prompt`.
**Không được** dùng cờ bỏ qua toàn bộ kiểm soát quyền trên máy dùng chung; nếu workspace chạy trong container cô lập và M0 xác minh cờ tồn tại, ghi quyết định riêng vào DECISIONS.

### Đã xác minh (M0, 2026-12-03, máy dev macOS)
- **Chưa xác minh được cờ CLI**: lệnh `claude` không có trong PATH của môi trường chạy M0 (Claude Code chạy trong extension VS Code). Danh sách cờ ở trên vẫn là **dự kiến**.
- Việc cần làm trên máy/server sẽ chạy dịch vụ: cài CLI, chạy skill `verify-claude-cli`, điền kết quả vào đây.
- Hệ quả cho mã: `src/engine/` đọc tên cờ từ cấu hình (`claude.cli_flags`), không hardcode rải rác; nhận diện giới hạn dùng bằng bộ mẫu **có thể cập nhật** (xem mục dưới) vì thông điệp thật chưa được xác minh.

## Giới hạn dùng của Claude Pro & thông báo Telegram
Yêu cầu của chủ dự án: khi tài khoản Claude Pro hết hạn mức trước giờ reset, **báo ngay lên Telegram**.
Thiết kế:
1. Engine phân loại lỗi thành `rate_limited` (hết hạn mức/quota), `auth_failed` (chưa đăng nhập/token hết hạn), `other`, bằng `src/engine/limits.ts` (bộ mẫu regex trên stdout/stderr/JSON `is_error`). Các mẫu là **heuristic chưa xác minh với CLI thật**; test dùng mẫu tổng hợp (ghi rõ), và phải cập nhật bằng thông điệp thật khi M0 trên server bắt được.
2. Nếu thông điệp có thời điểm reset (epoch hoặc giờ) thì parse thành `resetAt`; nếu không, dùng `claude.rate_limit.backoff_minutes`.
3. Job → `engine_rate_limited`, hàng đợi **tạm dừng tới `resetAt`** (bảng `engine_state`), không retry mù.
4. Gửi Telegram một lần cho mỗi cửa sổ giới hạn (dedupe theo `resetAt`): nội dung gồm job id, bước, thời điểm reset dự kiến (hoặc "chưa rõ, thử lại sau N phút") và số job đang chờ. Khi tới giờ reset và engine chạy lại thành công, gửi tin "đã hoạt động lại".
5. Tương tự cho `auth_failed`: báo ngay, yêu cầu đăng nhập lại.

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
