---
name: web-to-mobile-sync
description: "Procedure to map a Web diff (BE/FE) to concrete mobile changes: classify, find affected mobile code, decide yes/no/unsure, and verify against the real API contract."
---
# Web → Mobile sync

## 1. Phân loại thay đổi
Với mỗi tệp đổi, xếp vào: `api-contract` (controller, route, DTO, response, status code) · `db-schema` (schema Mongoose, enum, trạng thái) · `auth` (guard, permission, token, vai trò) · `business-rule` (service, state machine) · `ui` (chỉ FE web) · `infra` · `docs` · `test` · `other`.

## 2. Quyết định ảnh hưởng mobile
- `api-contract`/`db-schema`/`auth` → **mặc định có thể ảnh hưởng**; xác nhận bằng cách tìm nơi mini app dùng: `grep` endpoint/tên trường trong `apps/zalo-mini-app/src/api` và `src/pages`.
- Trường mới **tùy chọn** chưa dùng ở mobile → thường `no` (ghi lý do) trừ khi nghiệp vụ yêu cầu hiển thị.
- Trường bị **đổi tên/xóa/đổi kiểu**, enum trạng thái mới, endpoint đổi, quyền mới → `yes`.
- `ui` chỉ FE web, dashboard/báo cáo/admin nằm trong danh sách "chỉ web" → `no`.
- Không tìm thấy bằng chứng cả hai phía → `unsure` + `needs_human`.

## 3. Tìm mã mobile bị ảnh hưởng
Đi từ API → hook (`src/api/hooks.ts`, `client.ts`) → trang (`src/pages/{dealer,staff,common}`) → component/`lib/status.ts`, `lib/format.ts`. Với kịch bản liên module, rà cả chuỗi (xem skill `greenhouse-domain`).

## 4. Xác minh hợp đồng
Đọc DTO/controller thật ở `../web-be` (không tin tên trường từ trí nhớ). Mobile phải khớp request/response và mã lỗi.

## 5. Ghi bằng chứng
Mỗi dòng impact có `evidence` (tệp:dòng ở web và mobile). Không bằng chứng → hạ độ tin cậy.

## Lỗi hay gặp
Máy móc port UI web sang mobile; quên trạng thái đơn/enum mới ở `lib/status.ts`; quên quyền mới ở menu theo vai trò; sửa nhiều hơn phạm vi.
