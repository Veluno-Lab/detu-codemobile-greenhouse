# 07 · Kiểm thử & báo cáo

## Nhãn bắt buộc cho mọi kết quả test
| Nhãn loại | Nghĩa |
|---|---|
| `real` | Lệnh/kiểm tra được **chạy thật**, không mock (typecheck, build, đối chiếu tĩnh với mã BE thật, kết nối tới BE test). **Không** có nghĩa là E2E với dữ liệu thật: E2E luôn ghi riêng và hiện là `blocked` nếu chưa có môi trường |
| `mock` | Chạy với API/response giả |
| `simulated` | Dữ liệu/trạng thái nghiệp vụ dựng tay |
| `not_run` | Không chạy được (ghi lý do) |

Kết quả: `pass | fail | skipped | blocked`. **Mock không bao giờ được báo là E2E thật.**

## Bộ test theo nền tảng
**Zalo Mini App** (`apps/zalo-mini-app`): `npm ci` → `npm run typecheck` → `npm run build` → (nếu có) test đơn vị → contract check → smoke qua trình duyệt với viewport di động.
**Contract check:** đối chiếu các endpoint/DTO mà `src/api/*` của mini app gọi với BE ở SHA đích (Swagger/OpenAPI của BE nếu bật, hoặc đọc controller/DTO). Lệch = `fail`.
**Native (RN):** khi bật: install, typecheck, build Android. iOS trên Linux = `not_run` (ghi rõ).
**Môi trường thật:** `newcode/scripts/reset-db.sh` và `start-all.sh` trong thư mục ERP là tham chiếu để dựng BE + Mongo replica set + seed; M7 viết lại thành compose cho test.

## Điều kiện kết luận
- **SUCCESS**: coding xong + mọi bước bắt buộc (typecheck, build, contract check) `pass`, không test quan trọng `fail`, không lỗi nghiêm trọng tồn đọng, `engine_mode = claude`.
- **PARTIAL SUCCESS**: có thay đổi hợp lệ nhưng còn hạng mục `blocked`/`not_run` bắt buộc hoặc `needs_human`.
- **FAILED**: không hoàn thành hoặc có lỗi nghiêm trọng.
- **NO MOBILE CHANGE** (thông tin): thay đổi web không ảnh hưởng mobile.
Mặc định iOS/Zalo thiết bị thật là `not_run` → trường hợp có UI mới thường là PARTIAL cho tới khi người xác nhận Manual Test.

## Manual Test (agent tự sinh)
Mỗi mục: tên chức năng · các bước · kết quả mong đợi · lý do cần thủ công (vd. đăng nhập Zalo thật, quyền camera cho chụp bill, thông báo, trải nghiệm máy thật).

## Báo cáo Telegram
Đối tượng đọc: PM/BA – nói ngôn ngữ nghiệp vụ, không liệt kê dòng code. Cấu trúc:
1. **Thông tin cập nhật**: repo web, SHA, thời gian phát hiện/xử lý, trạng thái, engine_mode.
2. **Thay đổi nghiệp vụ**: bảng Module | Trước | Sau.
3. **Kết quả cập nhật mobile**: Zalo đã đổi gì; Native; không cần đổi; chưa làm được.
4. **Kết quả test**: bảng hạng mục | loại | kết quả | ghi chú + tổng Passed/Failed/Skipped/Blocked.
5. **Manual Testing Required**.
6. **UI/UX**: ảnh Before/After (media group theo module+nền tảng, ghi môi trường chụp).
7. **Vấn đề tồn tại**: lỗi, câu hỏi nghiệp vụ, rủi ro.
8. **Kết luận** + link PR mobile.

Quy trình: `report-writer` (Claude) chỉ điền các đoạn tóm tắt vào `job-report.json` (schema `schemas/job-report.schema.json`); phần còn lại (bảng, số liệu, trạng thái) do **mã** lấy từ DB. Trạng thái do mã tính theo quy tắc trên, Claude không được tự đặt.
Giới hạn Telegram: 4096 ký tự/tin → tự chia. Token/Group ID từ env.
