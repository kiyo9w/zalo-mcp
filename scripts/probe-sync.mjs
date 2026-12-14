import { ZaloSession } from "../dist/client.js";
import { syncFromPhone } from "../dist/sync.js";
import { openDb, searchMessages } from "../dist/db.js";
const s = new ZaloSession();
await s.login();
await s.refreshDirectory();
const rep = await syncFromPhone(s, { sinceMs: Date.now() - 7 * 86400_000, onStatus: (l) => console.log("·", l) });
console.log("REPORT", JSON.stringify(rep));
const d = openDb();
console.log("by kind:", JSON.stringify(d.prepare("select kind, count(*) n from messages group by kind order by n desc").all()));
console.log("named senders:", JSON.stringify(d.prepare("select sum(sender_name is not null) named, count(*) total from messages").get()));
console.log("files:", JSON.stringify(d.prepare("select file_name, file_path is not null as downloaded from messages where kind='file'").all()));
await new Promise((r) => setTimeout(r, 6000)); // let downloads finish
console.log("files after wait:", JSON.stringify(d.prepare("select file_name, file_path from messages where kind='file'").all().map(r => ({n: r.file_name, p: r.file_path}))));
console.log("fts 'chinh tri' hits:", searchMessages("chinh tri").length, "| 'kinh te':", searchMessages("kinh te").length);
s.stop();
process.exit(0);
