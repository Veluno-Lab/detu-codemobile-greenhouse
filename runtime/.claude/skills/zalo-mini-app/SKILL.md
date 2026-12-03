---
name: zalo-mini-app
description: Conventions and pitfalls for editing apps/zalo-mini-app (React 18, zmp-ui, zmp-sdk, Vite, TanStack Query, react-router).
---
# Zalo Mini App

- Gốc: `apps/zalo-mini-app`. Mã trong `src/`: `api/` (client, hooks, session, storage, cart), `pages/{dealer,staff,common}`, `components/`, `lib/` (status, format, nav, icons, media).
- Lệnh: `npm ci` · `npm run typecheck` · `npm run build` (gồm `tsc --noEmit` + vite build + sync-app-config) · `npm run dev` (cổng 3001).
- API: `VITE_API_URL` (kết thúc `/api/v1`). Phiên: access token trong bộ nhớ; refresh token ở `nativeStorage` của `zmp-sdk`; header `X-Client: mini-app`. **Không** đổi cơ chế này nếu bản phân tích không yêu cầu.
- Dùng component `zmp-ui` và các helper có sẵn trước khi tự viết. Giữ màu chủ đạo xanh (#104E30).
- Một API gọi qua hook trong `src/api/hooks.ts` (TanStack Query); invalidate đúng key sau mutation.
- Ảnh chứng từ: dùng `lib/media.ts` (zmp-sdk chọn/chụp ảnh). Chức năng này **chưa test trên thiết bị thật** → luôn đưa vào Manual Test khi động tới.
- Không tạo state nghiệp vụ ở client (hạn mức, tồn, công nợ do BE tính).
- `www/`, `dist/`, `.env`, `zmp-cli.json` không commit. Không sửa `app-config.json` bằng tay (do script sinh).
- Kiểm tra trước khi xong: typecheck + build xanh; mọi trường/endpoint dùng đều tồn tại ở DTO BE.
