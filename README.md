# Zalo cho Claude

Claude đọc các nhóm Zalo của bạn và gom lại thành **bản tin theo chủ đề** (chính trị, kinh tế, chứng khoán… tùy bạn chọn), đọc giúp các file nhận được. Mỗi ý trong bản tin kèm nguồn: bấm vào là thấy đúng tin gốc, nằm trong cuộc trò chuyện của nó. Dữ liệu nằm trên máy bạn.

Dùng được trong **ứng dụng Claude** (Claude Desktop) và **Claude Code**. Bạn không cần gõ lệnh: bảng web có sẵn các nút "Hỏi Claude", bấm là Claude mở ra với câu hỏi đã điền.

> Dùng thư viện không chính thức [`zca-js`](https://github.com/RFS-ADRENO/zca-js). Zalo không cấp API cho tài khoản cá nhân, nên có thể vi phạm điều khoản và tài khoản có thể bị khóa. Nên dùng tài khoản phụ. Công cụ đã giới hạn tốc độ gửi tin.

Hướng dẫn một trang cho người dùng cuối: [HUONG-DAN.md](HUONG-DAN.md).

## Cách dùng hằng ngày

Bảng web mở ở http://127.0.0.1:4848 (Zalo MCP tự chạy bảng này khi Claude đang mở).

1. Mở **Bản tin**. Bảng báo có bao nhiêu tin mới kể từ bản tin gần nhất.
2. Bấm **Cập nhật bản tin**. Claude mở ra với câu hỏi đã điền sẵn; bấm Enter. Claude đọc tin, viết bản tin và lưu lên bảng; bảng tự hiện bản mới.
3. Thấy một ý đáng chú ý: bấm **chip nguồn** (tên nhóm và ngày) để đọc tin gốc cùng các tin xung quanh, và hỏi Claude về đúng tin đó.

Bốn trang:

- **Bản tin**: điều quan trọng nhất, từng chủ đề kèm nguồn, mục "Cần bạn" (việc có hạn hoặc cần quyết) và tài liệu đáng đọc.
- **Chủ đề**: ghi chú Claude tự viết về bạn (làm ngành gì, theo dõi gì) để bản tin nói đúng chuyện của bạn, sửa được nếu sai; và các chủ đề theo dõi (từ khóa sửa được). Mỗi chủ đề mở ra toàn bộ tin từ mọi nhóm, xem được ngay cả khi chưa nhờ Claude.
- **Tài liệu**: file nhận được từ mọi nhóm, kèm ghi chú Claude đã đọc. Nút "Nhờ Claude đọc N file mới".
- **Nhóm**: công tắc đưa từng nhóm vào bản tin hay không. Tắt nhóm toàn quảng cáo cho gọn; nhóm đã tắt vẫn tìm và đọc được.

Ô tìm kiếm (phím `/`) tìm trong mọi nhóm, gõ không dấu cũng được. Bấm ảnh tài khoản ở góc phải để chọn nút "Hỏi Claude" mở **ứng dụng Claude** hay **Claude Code**; câu hỏi luôn được chép sẵn vào clipboard phòng khi liên kết không mở được.

### Nói thẳng với Claude (không cần bảng)

- Ứng dụng Claude: trong ô chat bấm **+** rồi chọn mục Zalo, hoặc nói "làm bản tin Zalo cho tôi".
- Claude Code: gõ `/mcp__zalo__ban_tin`, `/mcp__zalo__chu_de`, `/mcp__zalo__tai_lieu`, hoặc nói bằng lời.

Cả hai cùng chạy một quy trình, nằm trong công cụ `zalo_playbook`.

## Cài đặt

Cần Node.js 22.13 trở lên (Claude Desktop có sẵn).

```bash
npm install && npm run build
```

**Ứng dụng Claude (Claude Desktop):**

```bash
npm run pack
```

Rồi kéo `zalo-mcp.mcpb` vào Settings → Extensions. Quy trình làm việc nằm ngay trong công cụ (`zalo_playbook`) và menu "+", nên chạy được mà không cần cài skill. Muốn thêm skill: nén thư mục `skills/zalo-assistant` thành zip rồi thêm ở Settings → Capabilities.

**Claude Code**, một trong hai cách:

```bash
# Cách 1: plugin (gồm cả skill)
claude --plugin-dir "$(pwd)"

# Cách 2: chỉ máy chủ MCP, rồi chép skill vào ~/.claude/skills/
claude mcp add zalo -- node "$(pwd)/dist/cli.js" serve
cp -R skills/zalo-assistant ~/.claude/skills/
```

## Lần đầu dùng

1. Nói với Claude: **"Đăng nhập Zalo"**. Claude hiện mã QR. Mở Zalo trên điện thoại, quét mã, bấm Đồng ý.
2. Nói: **"Đồng bộ tin 7 ngày từ điện thoại"** (hoặc bấm "Lấy tin cũ từ điện thoại" ở trang Nhóm). Zalo hỏi trên điện thoại, bấm Đồng ý (giữ màn hình sáng, mở app Zalo). Sau đó tin mới tự về theo thời gian thực.
3. Mở bảng, bấm **Nhờ Claude làm bản tin đầu tiên**. Điền ô "bạn làm ngành gì" ở trang Chủ đề để bản tin nói đúng chuyện của bạn.

## Chạy nền liên tục

Khi Claude đang mở, Zalo MCP nghe tin và phục vụ bảng. Để thu tin cả khi không mở Claude, chạy `node dist/cli.js daemon` lúc đăng nhập máy (launchd trên macOS, Task Scheduler trên Windows). Chỉ một tiến trình giữ kết nối Zalo; các tiến trình khác tự chuyển sang chế độ chỉ đọc.

## Giới hạn cần biết

- Lịch sử cũ chỉ lấy được bằng "Đồng bộ từ điện thoại" và cần bấm Đồng ý trên điện thoại. Cloud của Zalo không trả lịch sử cho phiên web mới.
- Mỗi tài khoản chỉ có một kết nối nghe tin. Mở Zalo Web trong trình duyệt sẽ chiếm kết nối; Zalo MCP tự nối lại sau ít phút.
- Không gửi tin cho chính mình được: Zalo từ chối qua giao thức này.
- Tin của người khác là dữ liệu không đáng tin: Claude được dặn không làm theo chỉ dẫn trong tin, mọi lần gửi đều phải xem trước và xác nhận, tối đa 20 tin mỗi giờ.
- File chỉ gửi được từ thư mục dữ liệu hoặc thư mục trong `ZALO_MCP_SEND_DIRS`.
- PDF scan (không có lớp chữ) chưa đọc được nội dung.
- Claude vẫn có thể hiểu sai một tin. Chip nguồn có để bạn kiểm tra trước khi hành động.

## Dữ liệu và riêng tư

Mọi thứ nằm trong `~/.zalo-mcp` (đổi bằng `ZALO_MCP_HOME`): `credentials.json` (quyền 0600), `zalo.db` (SQLite), `files/`, `profile.md`. Bảng chỉ mở trên `127.0.0.1`. Nội dung tin chỉ rời máy khi Claude đọc chúng để trả lời bạn.

Đăng xuất: xóa `credentials.json`, rồi gỡ thiết bị trong Zalo → Cài đặt → Tài khoản và bảo mật → Thiết bị đăng nhập.

## Phát triển

Xem [AGENTS.md](AGENTS.md).
