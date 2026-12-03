# 04 · Mô hình dữ liệu & bố cục Memory

## SQLite (`data/agent.db`)

```sql
-- Sự kiện webhook thô đã chấp nhận (không lưu header bí mật)
CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  delivery_id TEXT UNIQUE,          -- X-GitHub-Delivery
  repo TEXT NOT NULL,               -- 'be' | 'fe'
  ref TEXT NOT NULL,
  before_sha TEXT, head_sha TEXT NOT NULL,
  kind TEXT NOT NULL,               -- 'push' | 'pr_merged'
  received_at TEXT NOT NULL,
  job_id INTEGER REFERENCES jobs(id),
  UNIQUE (repo, head_sha)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL,             -- queued|running|succeeded|partial|failed|cancelled|no_mobile_change
  not_before TEXT NOT NULL,         -- sớm nhất được nhận: cửa sổ gom batch, hoặc giờ reset khi Claude hết hạn mức
  last_failure TEXT,                -- engine_rate_limited | engine_auth_failed | engine_credit_balance
  worker_id TEXT,
  step TEXT,                        -- bước hiện tại của workflow
  be_base TEXT, be_head TEXT, fe_base TEXT, fe_head TEXT,   -- khoảng SHA đồng bộ
  branch TEXT, pr_url TEXT,
  attempts INTEGER DEFAULT 0,
  lease_until TEXT,                 -- heartbeat; hết hạn = tiến trình chết
  engine_mode TEXT,                 -- 'claude' | 'mock'
  created_at TEXT, started_at TEXT, finished_at TEXT,
  error TEXT
);

CREATE TABLE step_runs (            -- nhật ký từng bước, phục vụ khôi phục
  id INTEGER PRIMARY KEY, job_id INTEGER, step TEXT, status TEXT,
  started_at TEXT, finished_at TEXT, detail_json TEXT
);

CREATE TABLE test_results (
  id INTEGER PRIMARY KEY, job_id INTEGER, name TEXT,
  kind TEXT,                        -- real|mock|simulated|not_run
  result TEXT,                      -- pass|fail|skipped|blocked|not_run
  note TEXT
);

CREATE TABLE lessons (              -- Execution Memory có cấu trúc
  id INTEGER PRIMARY KEY, job_id INTEGER, module TEXT,
  kind TEXT,                        -- error|fix|pattern
  summary TEXT, created_at TEXT
);
```

Hai bảng vận hành: `engine_state(key,value)` (paused_until, paused_reason, manual_pause, recovery_pending) và `notifications_sent(key,sent_at)` (chống gửi trùng cảnh báo). Schema thực tế: `src/db/index.ts` (migration có `user_version`).

Tệp lớn (log Claude, ảnh, báo cáo) nằm ở `data/jobs/<id>/` và `data/reports/<id>/`; DB chỉ giữ đường dẫn.

## Memory dạng Markdown (`memory/`, là git repo riêng, bên trong thư mục này hoặc volume)

```
memory/
├── project/          # kiến thức dự án: architecture.md, modules.md, api-conventions.md, ui-guidelines.md, mobile-mapping.md
├── scenarios/        # kịch bản nghiệp vụ liên module: order-flow.md, debt-payment.md, ...
└── lessons/          # bài học rút ra từ job: YYYY-MM-DD-job-<id>-<slug>.md
```

Mỗi ghi chú:

```markdown
---
status: confirmed        # confirmed | inferred | needs-human
source: Backend/src/modules/orders/...   # tệp/tài liệu làm căn cứ
modules: [M04, M05]
updated: 2026-12-03
---
Nội dung ngắn, một ý chính một ghi chú.
```

Quy tắc: AI chỉ tạo ghi chú `inferred`/`needs-human`; người (hoặc lệnh `agent memory confirm <file>`) mới nâng lên `confirmed`. Truy xuất: lọc theo `modules` + từ khóa, ưu tiên `confirmed`, giới hạn K ghi chú và tổng ký tự để không tràn ngữ cảnh.

Bản hạt giống ban đầu trong `memory/project/` chỉ gồm sự kiện đã đọc được từ tài liệu/mã; phần còn lại do milestone M5 xây (đọc `review-docs/` và mã BE/FE).
