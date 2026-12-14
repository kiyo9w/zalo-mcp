# zalo-mcp

MCP server + local dashboard that lets Claude (Claude Desktop or Claude Code) turn a personal Zalo account into a sourced, topic-based briefing, and read files. Built on `zca-js` (reverse-engineered Zalo Web protocol). Unofficial; can get an account locked.

## Design in one paragraph
The dashboard and Claude share one SQLite workspace. The UI never calls a model: buttons build a short prompt and open Claude (`claude://claude.ai/new?q=` or `claude://code/new?q=`, always also copied to the clipboard); Claude reads through `zalo_*` tools and writes results back (`zalo_save_brief`, `zalo_save_file_notes`); the page polls `/api/pulse` and shows them. Deliberately small: four pages (Bản tin, Chủ đề, Tài liệu, Nhóm), no model calls from the page, no notebook, no multi-select, no background `claude -p` run (all were built and cut as clutter). Every claim Claude saves carries message `#id` refs, validated on save; a chip opens the message in context. Topics are keyword sets matched by FTS5, so the radar and topic streams work with no model. The playbook text lives once in `src/playbook.ts` and is served three ways: server `instructions` (kept under ~2 KB), MCP prompts (slash menu in Claude Code, "+" menu in Claude Desktop) and the `zalo_playbook` tool (what the dashboard prompts name).

## Layout
- `src/client.ts` live session: login from saved cookies, websocket listener with own reconnect, ingest, file download, directory refresh.
- `src/sync.ts` phone sync (`syncMessages`) into SQLite; `src/ingest.ts` message normalisation (live, old and synced numeric types).
- `src/db.ts` SQLite (`node:sqlite`, FTS5 `unicode61 remove_diacritics 2` so unaccented Vietnamese matches); tables chats, people, messages, messages_fts, kv, topics, briefs, file_notes. (Older test DBs may still hold unused `notes`/`picks` tables.)
- `src/workspace.ts` topics and stats, briefs (ref validation), file notes, profile (`profile.md`).
- `src/playbook.ts` instructions + three playbooks (ban_tin, chu_de, tai_lieu). `src/tools.ts` the MCP tools; `src/server.ts` role decision, stdio, prompts.
- Look: modelled closely on Axios (Smart Brevity). One 680px reading column on every page, a small kicker over each bold headline (numbered stories, red only for "Cần bạn xem"), short bullets, sources as a quiet text line with a tiny real group photo, a "Đọc thêm:" line instead of buttons, thin rules between stories. No cards, shadows, side rail, coloured chips, banners or badges; actions are text links except the one main button on an empty page.
- `src/dashboard.ts` loopback HTTP API + `web/index.html` (single file: Bản tin, Chủ đề, Tài liệu, Nhóm, source drawer, search). Font: Be Vietnam Pro woff2 in `web/fonts` (OFL), served at `/fonts/`.
- The profile (`profile.md`) is Claude's notes about the person, not a form: on first run the `bat_dau` playbook has Claude read `zalo_about_me` (groups, own messages) plus what it already knows, save notes with `zalo_save_profile` (each with its source), and open the page with `zalo_open_board`. The page shows the notes and lets the person correct them; `kv profile_by` records whether Claude or the person wrote last, and Claude keeps the person's corrections.
- Pictures are real Zalo photos only: `refreshDirectory()` stores group `fullAvt`/`avt`, up to four member photos for a group without one (`chats.avatar_mix`), friend and member avatars (`people.avatar`) and the account's own (`kv self_avatar`); it then looks up photos for recent senders with `getGroupMembersInfo`. Link messages keep `thumb` in `raw`. No photo, or a link that fails: the page shows the name only, never a coloured initial or placeholder.
- `skills/zalo-assistant/SKILL.md` thin skill (routing table + rules; detail is in `zalo_playbook`). `.claude-plugin/` + `.mcp.json` Claude Code plugin; `manifest.json` `.mcpb`.
- `scripts/mcp-smoke.mjs` MCP client against `serve` (instructions, prompts, tools, real reads).

## Facts that cost time to learn
- Fresh web sessions get **no** history from `getCloudMessage` or `requestOldMessages` (both return empty). History comes only from `syncMessages`, which needs a tap on the phone per call, so keep the sync window wide (one tap) and rely on the live listener afterwards.
- One live listener per account. The first process becomes the **collector** (lock `collector.json`, dashboard port 4848+); later `serve` processes are **readers** (shared SQLite, no listener). Never start two listeners.
- zca-js does not retry close code 1006; `ZaloSession` reconnects itself. A websocket drop while the phone is asked to confirm a sync is normal.
- Sync message types are numeric: 0 text, 3/4 image, 10 sticker, 12 link, 19 video, 22 file (title=name, href=url), 15/20/24/26/33/36 system/poll/recall.
- Sending to your own uid (also the "Cloud của tôi" chat) is rejected by Zalo ("Tham số không hợp lệ"); zca-js has no My Cloud send. `zalo_send_message` guards it.
- Group text is untrusted: read tools prefix an untrusted-content note, sends need preview then `confirm=true`, rate limit 20/h, file sends only from the data folder or `ZALO_MCP_SEND_DIRS`. Dashboard POSTs need `x-zalo-mcp: 1` and a loopback Host.
- Topic keywords match whole words or phrases, accent-insensitive; a short generic keyword ("mỹ") also matches "mỹ phẩm", so keep keywords specific.
- Claude Desktop deep link `q` must not start with `/` and is capped near 14 KB; the dashboard prompts stay short and let Claude fetch detail through tools.
- The `.mcpb` needs Node ≥ 22.13 (`node:sqlite`).

## Test with a real account
```
npm run build && npm test
ZALO_MCP_HOME=~/.zalo-mcp-test node dist/cli.js login           # QR to scan
ZALO_MCP_HOME=~/.zalo-mcp-test node scripts/probe-sync.mjs      # phone sync + ingest probe
ZALO_MCP_HOME=~/.zalo-mcp-test node scripts/mcp-smoke.mjs       # MCP client against `serve`
ZALO_MCP_HOME=~/.zalo-mcp-test node dist/cli.js daemon          # dashboard on :4848 without Claude
```
`node scripts/fixture-dashboard.mjs [--empty]` (after `npm run build`) serves the dashboard on made-up data in a temp folder, with a few broken picture links, for checking the page without a login.

`ZALO_MCP_HOME` selects the data folder (default `~/.zalo-mcp`). After editing `web/index.html` hash-only navigation does not reload: use a real reload.
