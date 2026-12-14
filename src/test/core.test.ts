import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.ZALO_MCP_HOME = mkdtempSync(join(tmpdir(), "zalo-mcp-test-"));
const db = await import("../db.js");
const { syncedToNewMessage } = await import("../ingest.js");
const { resolveChat, fold } = await import("../chats.js");

const base = { cliMsgId: "1", uidFrom: "u1", ts: 1_700_000_000_000, content: "" };

test("synced file message keeps name, url and dedupes by key", () => {
  const nm = syncedToNewMessage("g1", "group", {
    ...base, msgId: "100", msgType: 22,
    meta: { attachs: [{ title: "Báo cáo quý 4.pdf", href: "https://cdn.example/x.pdf", params: "{}" }] },
  }, "me");
  assert.equal(nm.kind, "file");
  assert.equal(nm.fileName, "Báo cáo quý 4.pdf");
  assert.equal(nm.fileUrl, "https://cdn.example/x.pdf");
  db.upsertChat("g1", "group", { name: "Nhóm Kinh tế" });
  assert.ok(db.insertMessage(nm) !== null);
  assert.equal(db.insertMessage(nm), null, "same message must not insert twice");
});

test("synced types map to kinds; missing global id falls back to cliMsgId", () => {
  const text = syncedToNewMessage("g1", "group", { ...base, msgId: "0", cliMsgId: "77", msgType: 0, content: "xin chào" }, "u1");
  assert.equal(text.kind, "text");
  assert.equal(text.key, "c77");
  assert.equal(text.isSelf, true);
  assert.equal(syncedToNewMessage("g1", "group", { ...base, msgId: "2", msgType: 4 }, "me").kind, "image");
  assert.equal(syncedToNewMessage("g1", "group", { ...base, msgId: "3", msgType: 36 }, "me").kind, "other");
});

test("unaccented search finds accented Vietnamese and ranks the exact phrase first", () => {
  const add = (id: string, text: string) =>
    db.insertMessage(syncedToNewMessage("g1", "group", { ...base, msgId: id, msgType: 0, content: text }, "me"));
  add("201", "Nghị quyết mới về chính sách, và trì hoãn");
  add("202", "Phân tích chính trị kinh tế tuần này");
  const hits = db.searchMessages("chinh tri");
  assert.ok(hits.length >= 1);
  assert.match(hits[0].text, /chính trị/);
});

test("chat names resolve unaccented; ambiguity returns candidates, not a guess", () => {
  db.upsertChat("g2", "group", { name: "Nhóm Kinh tế Việt Nam" });
  db.upsertChat("g3", "group", { name: "Nhóm Kinh tế Nhật" });
  assert.equal(fold("Nhóm Đầu Tư"), "nhom dau tu");
  assert.equal(resolveChat("kinh te viet").chat?.id, "g2");
  const amb = resolveChat("kinh te");
  assert.equal(amb.chat, undefined);
  assert.ok(amb.candidates.length >= 2);
});

// ---- workspace: topics, sourced briefs, notebook ----
const ws = await import("../workspace.js");

test("topic keywords match whole words, accent-insensitive, and respect muted chats", () => {
  db.upsertChat("g2", "group", { name: "Nhóm Chứng khoán" });
  db.upsertChat("g3", "group", { name: "Nhóm quảng cáo" });
  const add = (chat: string, id: string, text: string) =>
    db.insertMessage(syncedToNewMessage(chat, "group", { ...base, ts: Date.now() - 3600_000, msgId: id, msgType: 0, content: text }, "me"));
  add("g2", "301", "VNINDEX giảm, thanh khoản thấp");
  add("g2", "302", "Mỹ phẩm giảm giá 50%");
  add("g3", "303", "Cổ phiếu ABC bơm thổi, mua ngay");
  const t = ws.saveTopic({ name: "Thị trường thử", keywords: ["vnindex", "co phieu"] });
  const hit = (chat?: string) => ws.topicMessages(t, { chatId: chat }).map((m) => m.text);
  assert.ok(hit().some((x) => x?.startsWith("VNINDEX")), "keyword matches regardless of case");
  assert.ok(hit().some((x) => x?.startsWith("Cổ phiếu")), "unaccented keyword matches accented text");
  assert.ok(!hit().some((x) => x?.startsWith("Mỹ phẩm")), "unrelated word must not match");
  db.setChatPref("g3", "mute");
  assert.ok(!hit().some((x) => x?.startsWith("Cổ phiếu")), "muted chat is excluded from topics");
});

test("a saved brief keeps only refs that exist and counts unsourced points", () => {
  const real = ws.topicMessages(ws.listTopics().find((x) => x.name === "Thị trường thử")!, { limit: 1 })[0]!.id;
  const r = ws.saveBrief({
    headline: "Thanh khoản mỏng",
    needs_you: [],
    topics: [{ name: "Thị trường thử", headline: "h", points: [{ text: "có nguồn", refs: [real] }, { text: "bịa nguồn", refs: [999999] }] }],
    files: [],
  });
  assert.deepEqual(r.badRefs, [999999]);
  assert.equal(r.unsourced, 1);
  const saved = ws.listBriefs(1)[0]!;
  assert.deepEqual(saved.payload.topics[0]!.points.map((p) => p.refs), [[real], []]);
  assert.equal(ws.freshness(saved.untilId).msgs, 0, "nothing is new right after saving");
});

test("file notes attach only to file messages and show up in the notes map", () => {
  const fileMsg = db.insertMessage(syncedToNewMessage("g2", "group", {
    ...base, msgId: "401", msgType: 22, meta: { attachs: [{ title: "Bao cao.pdf", href: "https://cdn.example/b.pdf", params: "{}" }] },
  }, "me"))!;
  const textMsg = ws.topicMessages(ws.listTopics().find((x) => x.name === "Thị trường thử")!, { limit: 1 })[0]!.id;
  assert.equal(ws.saveFileNotes([{ id: fileMsg, note: "Báo cáo quý" }, { id: textMsg, note: "không phải file" }]), 1);
  assert.equal(ws.fileNotes().get(fileMsg)?.note, "Báo cáo quý");
  assert.ok(!ws.fileNotes().has(textMsg));
});

test("only real photo links are stored; a group without its own photo keeps up to four member photos", () => {
  db.upsertChat("g9", "group", { name: "Nhóm ảnh" });
  assert.equal(db.isImageUrl("https://s120-ava-talk.zadn.vn/a/b.jpg"), true);
  assert.equal(db.isImageUrl("https://s120-ava-talk.zadn.vn/avatar_default/x.png"), false);
  assert.equal(db.isImageUrl(""), false);
  db.setChatAvatar("g9", "", ["https://x.example/1.jpg", "", "https://x.example/2.jpg", "javascript:alert(1)", "https://x.example/3.jpg", "https://x.example/4.jpg", "https://x.example/5.jpg"]);
  assert.deepEqual(db.chatImage("g9"), { avatar: null, mix: ["https://x.example/1.jpg", "https://x.example/2.jpg", "https://x.example/3.jpg", "https://x.example/4.jpg"] });
  db.setChatAvatar("g9", "https://x.example/group.jpg");
  assert.equal(db.chatImage("g9").avatar, "https://x.example/group.jpg");
  assert.equal(db.chatImage("g9").mix.length, 4, "an empty update keeps what is stored");
  db.setPersonAvatar("u9", "Hà", "https://x.example/ha.jpg");
  db.setPersonAvatar("u9", null, "https://x.example/default.png");
  assert.equal(db.personAvatar("u9"), "https://x.example/ha.jpg");
  assert.equal(db.personName("u9"), "Hà");
});

test("Claude learns about the person through MCP: reads their groups and own messages, saves notes the page shows", async () => {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { registerTools } = await import("../tools.js");
  const { createRuntime } = await import("../runtime.js");
  const rt = createRuntime();
  rt.session = { selfName: "Chú Hùng", selfId: "me", status: () => ({ account: { id: "me", name: "Chú Hùng" }, listener: "connected", connectedSince: null, directoryRefreshed: null }) } as never;
  rt.dashboardUrl = "http://127.0.0.1:1";
  db.upsertChat("g7", "group", { name: "Hội Thiết bị Y tế Miền Trung", memberCount: 240 });
  db.insertMessage({ chatId: "g7", chatType: "group", key: "p1", ts: Date.now() - 3600_000, senderId: "me", isSelf: true, kind: "text", text: "Bên anh đang chào giá máy siêu âm cho bệnh viện Quảng Nam" });
  const server = new McpServer({ name: "t", version: "0" });
  registerTools(server, rt);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "c", version: "0" });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0].text;

  assert.match(await call("zalo_status"), /zalo_playbook bat_dau/);
  const about = await call("zalo_about_me");
  assert.match(about, /Chú Hùng/);
  assert.match(about, /Hội Thiết bị Y tế Miền Trung, nhóm 240 người: \d+ tin, họ gửi 1/);
  assert.match(about, /chào giá máy siêu âm/);
  assert.match(await call("zalo_playbook", { name: "bat_dau" }), /zalo_open_board/);
  await call("zalo_save_profile", { notes: ["Kinh doanh thiết bị y tế ở miền Trung (từ các nhóm)", "- Đang chào giá máy siêu âm cho bệnh viện (từ tin bạn gửi)"] });
  assert.equal(ws.getProfile(), "- Kinh doanh thiết bị y tế ở miền Trung (từ các nhóm)\n- Đang chào giá máy siêu âm cho bệnh viện (từ tin bạn gửi)");
  assert.equal(ws.profileMeta().by, "claude");
  assert.match(await call("zalo_about_me"), /Claude viết/);
  ws.setProfile("- Tôi bán thiết bị y tế, không đầu tư chứng khoán", "user");
  assert.match(await call("zalo_about_me"), /NGƯỜI DÙNG đã tự sửa/);
  assert.match(await call("zalo_status"), /không đầu tư chứng khoán/);
  await client.close();
});
