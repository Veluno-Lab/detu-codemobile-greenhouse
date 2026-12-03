---
description: Build one milestone (M0–M9) of the agent service, following docs/08-milestones.md
argument-hint: <M0..M9>
---
Milestone cần làm: **$ARGUMENTS**

1. Đọc `CLAUDE.md`, `docs/DECISIONS.md`, `docs/PROGRESS.md`, mục tương ứng trong `docs/08-milestones.md` và các tính năng F* liên quan trong `docs/02-features.md`.
2. Nếu milestone phụ thuộc quyết định đang "mở" trong DECISIONS, **dừng và hỏi** thay vì tự chọn.
3. Tạo nhánh `feat/<milestone>-<slug>`. Viết test cùng lúc với mã. Mã nhỏ, commit nhỏ.
4. Chạy `npm run typecheck && npm test`. Sửa tới khi xanh, không xóa/bỏ qua test.
5. Với phần cần môi trường ngoài (Claude, GitHub, Telegram, Docker): thử thật nếu có, nếu không thì ghi **chưa chạy thật** và lý do.
6. Cập nhật `docs/PROGRESS.md` (đã chạy thật / chưa chạy thật / bị chặn) và `docs/DECISIONS.md`.
7. Tóm tắt cho tôi: đã làm gì, bằng chứng đã chạy, còn thiếu gì. Không bắt đầu milestone kế tiếp.
