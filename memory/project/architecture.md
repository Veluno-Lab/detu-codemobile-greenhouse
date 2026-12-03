---
status: inferred
source: review-docs/07_ARCHITECTURE.md; newcode/Backend/package.json; newcode/Frontend/package.json
modules: [M01]
updated: 2026-12-03
---
- Một Backend NestJS 11 + MongoDB (Mongoose, transaction) phục vụ cả Web và Zalo Mini App; nghiệp vụ (hạn mức, phân bổ tiền, giữ hàng, KCS, tồn kho) do BE tính, mobile không có DB riêng.
- API `/api/v1`, JWT Bearer; access token 30 phút; refresh token xoay vòng 30 ngày. Web: refresh qua cookie httpOnly; Mini App: header `X-Client: mini-app`, refresh token trong body → `nativeStorage`.
- Quyền: PermissionGuard mặc định từ chối; UI ẩn/hiện theo `user.permissions` do BE trả, BE luôn kiểm tra lại.
- Tồn kho và công nợ chỉ đổi qua service sổ cái trong transaction; sự kiện liên module chạy đồng bộ trong cùng transaction.
- FE web: React 18 + Vite + react-router + TanStack Query. Mini App: React 18 + zmp-ui + zmp-sdk + Vite.
