# Bước: dựng Knowledge Base ban đầu (Memory)
Dùng vai trò `domain-analyzer` (chỉ đọc). Bạn đang đọc dự án GreenHouse ERP để viết các ghi chú kiến thức ngắn, chính xác, giúp các lần đồng bộ Web → Mobile sau này.

Các thư mục được phép đọc (chỉ đọc):
- Tài liệu nghiệp vụ/kiến trúc: `{{docs_dir}}`
- Backend: `{{be_dir}}`
- Frontend web: `{{fe_dir}}`
- Mobile (Zalo Mini App ở `apps/zalo-mini-app`): `{{mobile_dir}}`

Các ghi chú đã có (không viết trùng; ghi chú `confirmed` do người xác nhận, không được ghi đè):
{{existing_notes}}

## Chủ đề cần phủ (mỗi chủ đề một ghi chú, ≤ 1800 ký tự, tiếng Việt, súc tích)
1. `project/api-conventions.md`: tiền tố API, xác thực, định dạng lỗi, phân quyền, phân trang.
2. `project/roles-permissions.md`: các vai trò và nguyên tắc phân quyền (không liệt kê hết ma trận).
3. `project/mobile-api-usage.md`: Zalo Mini App thực sự gọi những nhóm endpoint nào (đọc `apps/zalo-mini-app/src/api` và `src/pages`).
4. `project/ui-guidelines.md`: quy ước giao diện Mini App (tab theo vai trò, màu, component dùng chung).
5. `scenarios/order-flow.md`: chuỗi đặt hàng → duyệt → giữ hàng → giao → nhận → công nợ, kèm trạng thái và module liên quan.
6. `scenarios/debt-payment.md`: công nợ & thanh toán (gửi bill, xác nhận, phân bổ).
7. `scenarios/production-to-stock.md`: kế hoạch sản xuất → mẻ → KCS → nhập kho.
8. `scenarios/approvals.md`: luồng phê duyệt chung và các loại yêu cầu.

## Quy tắc
- **Chỉ ghi điều đọc được trực tiếp** từ tài liệu/mã; không suy diễn. Điều không chắc chắn đặt `status: needs-human` và nói rõ cần xác nhận gì.
- `status` chỉ được là `inferred` hoặc `needs-human`. Không bao giờ `confirmed`.
- `source`: tệp/tài liệu làm căn cứ (đường dẫn, có thể kèm dòng).
- `modules`: mã module liên quan dạng `M01`…`M12` (M01 core, M02 products, M03 crm, M04 orders, M05 debts, M06 inventory, M07 packaging, M08 lab, M09 planning, M10 manufacturing, M11 purchasing, M12 reports).
- Không chép đoạn mã dài, không đưa secret, mật khẩu hay dữ liệu cá nhân.
- Không sửa tệp nào.

## Định dạng trả lời
Trả **chỉ** một khối JSON:
```json
{"notes":[{"path":"project/api-conventions.md","status":"inferred","modules":["M01"],"source":"...","body":"..."}]}
```
