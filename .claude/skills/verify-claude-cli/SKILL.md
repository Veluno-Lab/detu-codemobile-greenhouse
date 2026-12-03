---
name: verify-claude-cli
description: Verify the real Claude Code CLI flags, auth state and headless behaviour on this machine before writing or changing src/engine. Use for milestone M0, M4 and whenever the CLI version changes.
---
# Verify Claude CLI

Không đoán cờ CLI. Làm theo thứ tự:

1. `claude --version`; `claude --help` (và `claude <subcommand> --help` nếu có). Ghi **nguyên văn** các cờ liên quan: chế độ in không tương tác, định dạng đầu ra, tool cho phép/cấm, số lượt tối đa, chế độ quyền, thêm system prompt.
2. Thử một lệnh nhỏ không tương tác bằng cờ vừa tìm thấy (prompt vô hại, vd. yêu cầu trả lời "OK"), với đầu ra JSON. Ghi: mã thoát, cấu trúc JSON (trường kết quả, chi phí/lượt nếu có), thời gian.
3. Thử giới hạn quyền: yêu cầu ghi tệp ngoài thư mục cho phép, xác nhận bị chặn.
4. Ghi lại cách lỗi xác thực và lỗi giới hạn hiện ra (mã thoát + thông điệp) để engine nhận diện.
5. Điền kết quả vào `docs/05-claude-engine.md` mục "Đã xác minh" kèm ngày + phiên bản CLI. Nếu một cờ không tồn tại, sửa `docs/05` và `src/engine` cho khớp, không giữ cờ tưởng tượng.
6. Không đặt `ANTHROPIC_API_KEY` trong lần thử trừ khi D-07 cho phép (nó chuyển sang tính phí API).
