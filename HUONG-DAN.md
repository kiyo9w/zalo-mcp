# Zalo cho Claude: hướng dẫn một trang

Claude đọc các nhóm Zalo của cậu, gom thành **bản tin theo chủ đề** (chính trị, kinh tế, chứng khoán…), đọc giúp các file nhận được. Mỗi ý có **nguồn**: bấm vào là thấy đúng tin gốc. Mọi thứ nằm trên máy cậu.

## Cài (một lần, khoảng 10 phút)

1. Mở **ứng dụng Claude** trên máy tính. Vào **Settings → Extensions** (Cài đặt → Tiện ích), kéo file **`zalo-mcp.mcpb`** vào, bấm Install.
2. Mở một cuộc trò chuyện mới trong Claude, gõ: **Đăng nhập Zalo**. Claude hiện mã QR. Trên điện thoại: mở Zalo → biểu tượng quét QR → quét mã → bấm Đồng ý.
3. Gõ: **Đồng bộ tin 7 ngày từ điện thoại**. Mở Zalo trên điện thoại, giữ màn hình sáng, thấy hỏi thì bấm **Đồng ý**. Chờ vài phút.
4. Mở trình duyệt vào địa chỉ **http://127.0.0.1:4848** (lưu lại làm dấu trang). Đó là bảng bản tin.

## Dùng hằng ngày

1. Vào bảng, bấm **Cập nhật bản tin**. Ứng dụng Claude mở ra với câu hỏi đã điền sẵn, cậu bấm **Enter**.
2. Chờ Claude đọc (vài phút). Quay lại bảng: bản tin tự hiện.
3. Muốn kiểm tra một ý: bấm vào **thẻ nhóm nhỏ dưới ý đó** để đọc tin gốc. Muốn hỏi sâu: bấm **Hỏi Claude thêm về chủ đề này**.

Bốn mục trên bảng: **Bản tin** · **Chủ đề** (sửa từ khóa, ghi cậu làm ngành gì để Claude nói đúng chuyện của cậu) · **Tài liệu** (file từ mọi nhóm, kèm tóm tắt) · **Nhóm** (tắt nhóm toàn quảng cáo).

Muốn hỏi tự do thì cứ nói với Claude, ví dụ: "Tìm trong Zalo các tin về lãi suất tuần này", "Đọc file mới nhất trong nhóm X".

## Lưu ý

- Dùng thư viện không chính thức nên **có thể bị Zalo khóa tài khoản**. Nên dùng tài khoản phụ.
- Claude **không tự gửi tin**: luôn cho cậu xem bản nháp và hỏi đồng ý trước.
- Bảng chỉ mở được trên máy cậu. Bản tin chỉ có tin trong thời gian máy bật và Claude đang mở (hoặc sau khi đồng bộ từ điện thoại).
- Mở Zalo Web trên trình duyệt sẽ làm mất kết nối nghe tin vài phút.
