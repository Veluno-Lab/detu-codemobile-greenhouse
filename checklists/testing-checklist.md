# Checklist kiểm thử job
- [ ] Mọi kết quả có nhãn real/mock/simulated/not_run
- [ ] Không gọi mock là E2E
- [ ] Build bắt buộc (typecheck, build) đã chạy và pass trước khi SUCCESS
- [ ] Contract check so với BE ở SHA đích
- [ ] iOS/Zalo thiết bị thật ghi `not_run`
- [ ] Manual Test có đủ: tên, bước, kết quả mong đợi, lý do
- [ ] Ảnh Before/After chỉ khi có đổi UI; ghi môi trường chụp
- [ ] Trạng thái báo cáo do mã tính, khớp quy tắc `docs/07-testing-reporting.md`
