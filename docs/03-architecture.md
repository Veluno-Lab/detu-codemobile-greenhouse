# 03 · Kiến trúc & lý do chọn công nghệ

## Nguyên tắc
1. **Orchestrator là mã thường (TypeScript), AI chỉ ở chỗ cần suy luận/viết code.** Trạng thái job nằm trong DB, không nằm trong "trí nhớ" của AI.
2. Một tiến trình dịch vụ + một worker, một máy. Đơn giản trước, mở rộng khi có số liệu.
3. Repo web chỉ đọc. Repo mobile chỉ ghi qua nhánh `agent/*` + PR.

## Luồng

```
GitHub (BE/FE main) ──webhook──▶ [Fastify] verify HMAC, dedupe
                                      │ enqueue
                                      ▼
                             [SQLite queue + lock] ── gom batch, lease/heartbeat
                                      │
                                      ▼ (worker, 1 job tại một thời điểm)
   1 Workspace   : fetch BE/FE tại SHA đích, clone/reset mobile → nhánh agent/<job>
   2 Diff        : git diff base..head, phân loại tệp→module bằng quy tắc (code)
   3 Phân tích   : Claude (change-analyzer) → impact.json (validate schema)
        └─ nếu mobile_change_required=false → ghi Memory, báo cáo NO MOBILE CHANGE, dừng
   4 Memory      : truy xuất ghi chú theo module/kịch bản → ngữ cảnh job
   5 Coding      : Claude (zalo-coder; native-coder nếu bật) trong workspace mobile
   6 Test        : build + test + contract check (code), qa-tester (Claude) chỉ để phân tích lỗi
   7 Ảnh         : Playwright before/after nếu có thay đổi UI
   8 PR          : engine push nhánh + mở PR (dry_run → bỏ qua)
   9 Memory      : ghi Execution Memory + đề xuất ghi chú mới (inferred)
  10 Báo cáo     : report-writer (Claude) tóm tắt nghiệp vụ → code định dạng → Telegram
```

## Thành phần (thư mục `src/`)
| Thư mục | Vai trò | Dùng AI? |
|---|---|---|
| `webhook/` | Fastify, HMAC, lọc ref, dedupe | Không |
| `queue/` | SQLite job, lease, gom batch, retry | Không |
| `workspace/` | git fetch/checkout/branch, khóa | Không |
| `analysis/` | diff, phân loại đường dẫn→module, gọi analyzer | Một phần |
| `engine/` | spawn `claude`, timeout, parse, phát hiện rate-limit | (là cầu nối) |
| `memory/` | đọc/ghi Markdown, truy xuất, commit, restore | Không |
| `workflow/` | máy trạng thái các bước 1–10 | Không |
| `testing/` | chạy build/test, nhãn real/mock | Không |
| `screenshot/` | Playwright, so sánh ảnh | Không |
| `report/` | định dạng, chia tin, Telegram | Một phần (tóm tắt) |
| `config/` | YAML+env, validate | Không |
| `cli/` | `agent …` | Không |

## Chọn công nghệ (xem `DECISIONS.md`)
| Hạng mục | Chọn | Vì sao | Phương án khác |
|---|---|---|---|
| Ngôn ngữ | Node 22 + TypeScript | Cả 3 repo đều Node ≥ 22/TS; Claude Code là CLI Node; cùng toolchain với team | Python |
| Web server | Fastify | Nhẹ, lấy raw body để tính HMAC dễ | Express |
| Queue + lịch sử | SQLite (better-sqlite3) | 1 máy, vài job/ngày; không cần dịch vụ ngoài; backup = copy file | Redis+BullMQ, Postgres (chỉ khi nhiều worker) |
| Memory | Markdown + git trong `memory/`; SQLite cho lịch sử thực thi | Dễ đọc/sửa tay, có phiên bản miễn phí | Vector DB (sau, khi cần) |
| Ảnh | Playwright | Chụp web mobile viewport, so ảnh | Appium (chỉ khi có emulator, M9) |
| Đóng gói | Docker Compose | Yêu cầu của chủ dự án | systemd |
| Test | vitest | TS native, nhanh | jest |

Không dùng: Redis, Postgres, Vector DB, Kubernetes ở giai đoạn đầu.

## Ranh giới Claude trong mỗi job
- Claude chạy **bên trong workspace job** với tool giới hạn (xem `05-claude-engine.md`), đọc `runtime/CLAUDE.mobile.md`, agents và skills đã được engine đồng bộ vào workspace.
- Claude **không** push, không gọi mạng ngoài, không đọc `.env`.
- BE/FE được mount **chỉ đọc** ở `../web-be`, `../web-fe` cạnh workspace mobile để Claude đối chiếu mã.

## Đa nền tảng
Mô hình "nền tảng" (`zalo`, `native`) là danh sách trong config; thêm nền tảng = thêm agent + skill + bước test, không đổi orchestrator.
