# BOOTSTRAP PROMPT – dán vào Claude Code (mở trong thư mục này)

```
Đọc CLAUDE.md, docs/DECISIONS.md, docs/PROGRESS.md và docs/08-milestones.md.

Nhiệm vụ: xây dịch vụ "GreenHouse Mobile Agent" theo các milestone M0 → M8.

Làm ngay M0 (spike xác minh môi trường), theo docs/08-milestones.md:
- chạy `claude --version` và `claude --help`, ghi các cờ CLI THỰC SỰ có (print mode, output-format, allowed/disallowed tools, max-turns, permission-mode, append-system-prompt) vào docs/05-claude-engine.md, mục "Đã xác minh";
- kiểm tra `git ls-remote` tới 3 repo (xem .env.example, không đọc .env);
- kiểm tra Node ≥ 22, Docker, Playwright có chạy được không;
- ghi kết quả + phần BỊ CHẶN vào docs/PROGRESS.md.

Dừng sau M0, tóm tắt cho tôi: cái gì chạy được, cái gì bị chặn, và các câu hỏi trong docs/DECISIONS.md đang chờ xác nhận. Sau đó chờ tôi nói "tiếp M1".
Không tự bắt đầu milestone kế tiếp. Không đọc/ghi file .env. Không push bất kỳ repo nào.
```

## Thứ tự khuyến nghị
1. Mở thư mục này trong VS Code, `claude` trong terminal.
2. Dán prompt trên (M0). Đọc `docs/DECISIONS.md` và trả lời mục **Cần xác nhận**, đặc biệt D-07 (Claude Pro).
3. Lần lượt: `/build-milestone M1` … `/build-milestone M8`. Sau mỗi milestone chạy `/review`.
4. M9 (React Native) chỉ làm khi `greenhouse-mobile/apps/mobile` đã được khởi tạo.
