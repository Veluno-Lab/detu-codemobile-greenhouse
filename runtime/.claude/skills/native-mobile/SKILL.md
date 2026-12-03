---
name: native-mobile
description: Rules for apps/mobile (React Native, Android + iOS) – only when initialized; keeps parity with the Zalo Mini App business behaviour.
---
# Native mobile (React Native)

- Chỉ làm khi `apps/mobile/package.json` tồn tại. Một codebase RN cho Android + iOS (không viết app native riêng).
- Cấu trúc dự kiến `src/{api,navigation,screens/{auth,dealer,staff},components,hooks,store,theme,utils}`. Tuân theo quy ước thực tế khi đã có code.
- Đồng bộ **nghiệp vụ** với Zalo Mini App (cùng API, cùng quyền, cùng trạng thái); khác biệt nền tảng (điều hướng, lưu token an toàn Keychain/Keystore, chụp ảnh) xử lý đúng cách RN.
- Đừng port thẳng từ thư viện `zmp-*`; thay bằng tương đương RN.
- Build: Android build được trên Linux; **iOS không build được trên Linux** → báo `not_run`, không giả vờ.
- Code dùng chung chỉ chuyển vào `packages/shared` khi cả hai app cùng cần và không phụ thuộc nền tảng.
