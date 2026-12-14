#!/usr/bin/env node
// Serves the dashboard on made-up data, to check the page without a Zalo login.
//   npm run build && node scripts/fixture-dashboard.mjs [--empty] [--port 4318]
// Everything lives in a fresh temp folder; nothing touches ~/.zalo-mcp. Pictures come from a tiny local
// server, and a few links point at it on purpose broken, to check how the page treats a picture that fails.
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const args = process.argv.slice(2);
const EMPTY = args.includes("--empty");
const PORT = Number(args[args.indexOf("--port") + 1] || 4318);
const IMG_PORT = PORT + 1;
process.env.ZALO_MCP_HOME = mkdtempSync(join(tmpdir(), "zalo-fixture-"));

// ---- a minimal PNG writer, so the fixture needs no picture files ----
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
function png(w, h, px) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const [r, g, b] = px(x, y); const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; } }
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ih), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// A soft two-tone picture, different for every seed: stands in for a photo.
function picture(seed, w = 160, h = 160) {
  const hue = (seed * 67) % 360, f = (a) => { const k = (n) => (n + a / 30) % 12, s = 0.45, l = 0.55; return (n) => Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)))); };
  const c1 = f(hue), c2 = f(hue + 40);
  return png(w, h, (x, y) => { const t = (x + y) / (w + h), d = Math.hypot(x - w * 0.5, y - h * 0.42) / w; const face = d < 0.2 ? 0.25 : 0; return [0, 4, 8].map((n) => Math.min(255, Math.round(c1(n) * (1 - t) + c2(n) * t + face * 80))); });
}
const pics = new Map();
createServer((req, res) => {
  const m = req.url.match(/^\/p\/(\d+)\.png$/);
  if (!m) { res.writeHead(404).end(); return; }
  if (!pics.has(m[1])) pics.set(m[1], picture(Number(m[1])));
  res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=3600" }).end(pics.get(m[1]));
}).listen(IMG_PORT, "127.0.0.1");
const P = (n) => `http://127.0.0.1:${IMG_PORT}/p/${n}.png`;
const BROKEN = `http://127.0.0.1:${IMG_PORT}/expired/1.jpg`;

const db = await import("../dist/db.js");
const ws = await import("../dist/workspace.js");
const { FILES_DIR } = await import("../dist/paths.js");
const { startDashboard } = await import("../dist/dashboard.js");
const { createRuntime } = await import("../dist/runtime.js");

const now = Date.now(), H = 3600_000;
db.kvSet("self_avatar", P(1));
const people = [
  ["u2", "Trần Minh Đức", P(2)], ["u3", "Lê Thu Hà", P(3)], ["u4", "Phạm Quốc Bảo", null], ["u5", "Nguyễn Hải Yến", P(5)],
  ["u6", "Võ Thanh Tùng", BROKEN], ["u7", "Đặng Gia Huy", P(7)],
];
for (const [id, name, av] of people) { db.upsertPerson(id, name); db.setPersonAvatar(id, name, av); }
const chats = [
  ["g1", "Hội Đầu tư Chứng khoán VN", 1840, P(11), []],
  ["g2", "Doanh nhân Thiết bị Y tế", 312, null, [P(2), P(3), P(5)]],
  ["g3", "Tin vĩ mô mỗi ngày", 5200, BROKEN, []],
  ["g4", "Ban quản trị tòa nhà", 96, null, []],
  ["u2", "Trần Minh Đức", null, P(2), []],
];
for (const [id, name, n, av, mix] of chats) { db.upsertChat(id, id.startsWith("g") ? "group" : "user", { name, memberCount: n }); db.setChatAvatar(id, av, mix); }

let k = 0;
const add = (chat, who, hoursAgo, text, extra = {}) => db.insertMessage({
  chatId: chat, chatType: chat.startsWith("g") ? "group" : "user", key: String(++k), ts: now - hoursAgo * H,
  senderId: who, senderName: people.find((p) => p[0] === who)?.[1] ?? null, isSelf: who === "me", kind: "text", text, ...extra,
});
const ids = {};
if (!EMPTY) {
  ids.rate = add("g1", "u2", 30, "NHNN giữ nguyên lãi suất điều hành, nhưng mấy ngân hàng lớn đã hạ lãi huy động kỳ hạn 12 tháng thêm 0,2 điểm.");
  add("g1", "u3", 29.5, "Vậy là dòng tiền sẽ quay lại chứng khoán, nhóm ngân hàng hưởng lợi trước.");
  add("g1", "u2", 29.4, "Chưa chắc, tín dụng tháng 11 mới tăng chậm.");
  ids.chart = add("g1", "u5", 29, "", { kind: "image" });
  ids.vn = add("g3", "u6", 20, "VN-Index mất mốc 1.250 điểm phiên chiều, khối ngoại bán ròng 640 tỷ, tập trung ở VHM và FPT.");
  ids.fx = add("g3", "u6", 18, "Tỷ giá USD/VND trên thị trường tự do lên 25.900, cao nhất từ đầu năm.");
  ids.tender = add("g2", "u3", 10, "Bệnh viện tỉnh Quảng Nam mở thầu máy siêu âm 4D, hạn nộp hồ sơ thứ sáu tuần này. Anh nào cần thì em gửi link.");
  add("g2", "u5", 9.8, "Em cần, gửi em với chị Hà ơi.");
  ids.price = add("g2", "u2", 9, "Hãng Mindray báo tăng giá 6% từ tháng 1, ai có hàng tồn nên giữ lại.");
  ids.tenderFile = add("g2", "u3", 9.5, "", { kind: "file", fileName: "HSMT siêu âm 4D - BV Quảng Nam.pdf", fileUrl: "https://example.invalid/x.pdf", raw: { content: { params: JSON.stringify({ fileSize: 2_350_000 }) } } });
  ids.report = add("g1", "u7", 26, "", { kind: "file", fileName: "Báo cáo chiến lược tháng 12.pdf", fileUrl: "https://example.invalid/y.pdf", raw: { content: { params: JSON.stringify({ fileSize: 4_100_000 }) } } });
  add("g1", "u4", 5, "", { kind: "file", fileName: "Danh mục khuyến nghị.xlsx", fileUrl: "https://example.invalid/z.xlsx" });
  ids.link = add("g3", "u7", 15, "Giá vàng SJC lập đỉnh mới — https://example.com/vang-sjc", { kind: "link", raw: { content: { thumb: P(40), href: "https://example.com/vang-sjc" } } });
  ids.building = add("g4", "u4", 6, "Thứ bảy này cắt nước từ 8 giờ đến 12 giờ để vệ sinh bể ngầm, các hộ chủ động trữ nước.");
  add("u2", "u2", 4, "Anh ơi, lô máy monitor tuần sau về, anh lấy 10 cái như cũ không?");
  add("u2", "me", 3.9, "Để anh xem tồn kho đã, tối anh trả lời nhé.");
  // a fresh stretch after the brief, so "tin mới" shows
  for (let i = 0; i < 60; i++) add(i % 2 ? "g1" : "g3", i % 3 ? "u2" : "u6", 30 + i * 0.4, `Bình luận thị trường số ${i + 1}: cổ phiếu ngân hàng và lãi suất vẫn là chủ đề chính.`);
  mkdirSync(join(FILES_DIR, "g1"), { recursive: true });
  const imgPath = join(FILES_DIR, "g1", "chart.png");
  writeFileSync(imgPath, picture(77, 640, 420));
  db.setFilePath(ids.chart, imgPath);

  ws.setProfile("- Điều hành công ty phân phối thiết bị y tế ở Đà Nẵng (từ các nhóm)\n- Có đầu tư chứng khoán, hay theo dõi nhóm ngân hàng (từ tin bạn gửi)\n- Có vẻ đang tìm gói thầu bệnh viện ở miền Trung (từ tin bạn gửi)", "claude");
  ws.saveBrief({
    headline: "Lãi huy động giảm nhẹ, chứng khoán chịu áp lực khối ngoại; có gói thầu siêu âm ở Quảng Nam hạn thứ sáu.",
    needs_you: [
      { text: "Gói thầu máy siêu âm 4D của bệnh viện tỉnh Quảng Nam nhận hồ sơ đến thứ sáu. Chị Hà trong nhóm thiết bị y tế có hồ sơ mời thầu.", refs: [ids.tender, ids.tenderFile] },
      { text: "Đức hỏi anh có lấy 10 máy monitor như lô trước không, anh hẹn tối nay trả lời.", refs: [] },
    ],
    topics: [
      { name: "Lãi suất & tiền tệ", headline: "Ngân hàng lớn hạ lãi huy động, tỷ giá tự do lên cao nhất năm", points: [
        { text: "Lãi điều hành giữ nguyên, nhưng các ngân hàng lớn hạ lãi huy động 12 tháng thêm 0,2 điểm. Nhóm cho rằng tiền sẽ chảy về chứng khoán, có người lưu ý tín dụng tăng chậm.", refs: [ids.rate, ids.chart] },
        { text: "USD trên thị trường tự do lên 25.900 đồng, cao nhất từ đầu năm, điều này đáng để ý nếu anh nhập hàng bằng USD.", refs: [ids.fx] },
      ] },
      { name: "Chứng khoán", headline: "VN-Index mất mốc 1.250, khối ngoại bán ròng 640 tỷ", points: [
        { text: "Khối ngoại bán mạnh VHM và FPT trong phiên chiều; giá vàng SJC cùng lúc lập đỉnh mới.", refs: [ids.vn, ids.link] },
      ] },
      { name: "Thiết bị y tế", headline: "Mindray tăng giá 6% từ tháng 1", points: [
        { text: "Một thành viên khuyên giữ hàng tồn vì giá nhập sắp tăng.", refs: [ids.price] },
      ] },
    ],
    files: [{ id: ids.tenderFile, note: "Hồ sơ mời thầu 4 máy siêu âm 4D, bảo hành 36 tháng, hạn nộp thứ sáu." }, { id: ids.report, note: "Chiến lược tháng 12: ưu tiên ngân hàng và bán lẻ." }],
  });
  for (let i = 0; i < 7; i++) add("g3", "u6", 1 + i * 0.1, `Tin nhanh lãi suất liên ngân hàng phiên ${i + 1}.`);
}

const rt = createRuntime();
rt.mode = "collector";
rt.session = { selfName: "Trung (dữ liệu mẫu)", connected: true, fetchFile: async () => null };
await startDashboard(rt, PORT);
console.log(`Fixture dashboard: http://127.0.0.1:${PORT}/  (data in ${process.env.ZALO_MCP_HOME})`);
