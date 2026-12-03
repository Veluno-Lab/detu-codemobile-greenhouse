---
name: greenhouse-domain
description: GreenHouse ERP business map (modules M01–M12, roles, order→debt→inventory flows) and how to find the truth in code. Use when judging whether a Web change affects mobile business flows.
---
# GreenHouse domain

## Nguồn sự thật (theo thứ tự)
1. Mã BE `../web-be/src/{core,modules}/*` (controller, DTO, schema, state machine, permission).
2. Ghi chú Memory `confirmed` được đưa vào prompt.
3. Tài liệu `review-docs/` (nếu được đưa vào).
Không suy diễn ngoài các nguồn này; không chắc → `needs-human`.

## Module (theo kiến trúc đã xác minh)
M01 core: auth, users, settings, approvals, notifications, audit, files · M02 products · M03 crm · M04 orders · M05 debts · M06 inventory · M07 packaging · M08 lab (KCS) · M09 planning · M10 manufacturing · M11 purchasing · M12 reports.

## Kịch bản liên module hay gặp (kiểm tra cả chuỗi, không chỉ một màn)
- **Đặt hàng đại lý**: sản phẩm → giỏ (lưu server) → tạo đơn (địa chỉ, chia giao theo tuần, thanh toán công nợ/CK trước, hạn mức) → duyệt → giữ hàng → xuất giao → đại lý nhận hàng → công nợ.
- **Công nợ & thanh toán**: đơn → còn nợ/quá hạn → gửi bill (ảnh ≤ 3) → kế toán xác nhận → phân bổ.
- **Sản xuất → kho**: KHSX → lệnh SX → mẻ → KCS → nhập kho → giữ hàng cho đơn chờ.
- **Phê duyệt**: mọi loại yêu cầu qua `approvals`; thêm loại mới ảnh hưởng tab Phê duyệt của mobile.
- **Phân quyền**: ma trận quyền mặc định từ chối; giao diện ẩn/hiện theo `user.permissions` do BE trả. Đổi quyền ảnh hưởng mọi vai trò mobile.

## Điều khác biệt Web ↔ Mobile cần nhớ
- Mini App có ≤ 5 tab theo vai trò; thao tác nhiều cột (công thức, KHSX, mua hàng, báo cáo Excel…) cố ý để ở web. Thay đổi ở các chức năng "chỉ web" **không** kéo theo việc bắt buộc làm trên mobile.
- Đại lý và 6 vai trò nhân sự dùng mobile; admin hệ thống chỉ xem.
- Mini App không tự tính hạn mức/tồn/công nợ; BE tính. Thay đổi công thức ở BE thường không cần sửa mobile, trừ khi đổi trường trả về.
