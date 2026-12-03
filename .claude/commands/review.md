---
description: Review current changes with the read-only reviewer subagents before calling a milestone done
---
Xem `git diff` và `git status`. Giao song song cho hai subagent:
- `security-reviewer`: secret, quyền git, HMAC, injection, redact log.
- `qa-reviewer`: test đủ chưa, nhãn real/mock, tiêu chí nghiệm thu F* liên quan, báo cáo có trung thực không.

Gộp kết quả theo mức độ (Chặn / Nên sửa / Ghi nhận). Sửa mục "Chặn", rồi chạy lại `npm run typecheck && npm test`. Không coi milestone là xong khi còn mục "Chặn".
