import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { unzipSync, strFromU8 } from "fflate";

export type FileContent =
  | { type: "text"; text: string; truncated: boolean; note?: string }
  | { type: "image"; mime: string; base64: string }
  | { type: "none"; reason: string };

const TEXT_EXT = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".log", ".yaml", ".yml", ".srt", ".rtf"]);
const IMAGE_MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp" };
const MAX_IMAGE = 4 * 1024 * 1024;

function xmlText(xml: string, para: RegExp): string {
  return xml
    .split(para)
    .map((chunk) => chunk.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim())
    .filter(Boolean)
    .join("\n");
}

function officeText(buf: Uint8Array, ext: string): string {
  const files = unzipSync(buf);
  const get = (name: string) => (files[name] ? strFromU8(files[name]) : "");
  if (ext === ".docx") return xmlText(get("word/document.xml"), /<\/w:p>/);
  if (ext === ".pptx") {
    return Object.keys(files)
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))
      .map((n, i) => `--- Slide ${i + 1} ---\n${xmlText(strFromU8(files[n]), /<\/a:p>/)}`)
      .join("\n\n");
  }
  if (ext === ".xlsx") {
    const shared = xmlText(get("xl/sharedStrings.xml"), /<\/si>/).split("\n");
    return Object.keys(files)
      .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
      .sort()
      .map((n) => {
        const xml = strFromU8(files[n]);
        const rows = [...xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) =>
          [...r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)]
            .map((c) => {
              const v = c[2]?.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? c[2]?.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1] ?? "";
              return /t="s"/.test(c[1]) ? (shared[Number(v)] ?? "") : v;
            })
            .join("\t"),
        );
        return `--- ${n.split("/").pop()} ---\n${rows.join("\n")}`;
      })
      .join("\n\n");
  }
  return "";
}

export async function readFileContent(path: string, maxChars = 60_000): Promise<FileContent> {
  const ext = extname(path).toLowerCase();
  const info = await stat(path);
  if (IMAGE_MIME[ext]) {
    if (info.size > MAX_IMAGE) return { type: "none", reason: `ảnh quá lớn (${Math.round(info.size / 1024)} KB)` };
    return { type: "image", mime: IMAGE_MIME[ext], base64: (await readFile(path)).toString("base64") };
  }
  let text = "";
  let note: string | undefined;
  if (ext === ".pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(await readFile(path)));
    const r = await extractText(pdf, { mergePages: true });
    text = String(r.text ?? "").trim();
    note = `${r.totalPages} trang`;
    if (!text) return { type: "none", reason: "PDF không có lớp chữ (có thể là bản scan). Cần OCR hoặc mở ảnh các trang." };
  } else if ([".docx", ".pptx", ".xlsx"].includes(ext)) {
    text = officeText(new Uint8Array(await readFile(path)), ext);
    if (!text) return { type: "none", reason: `không đọc được nội dung ${ext}` };
  } else if (TEXT_EXT.has(ext)) {
    text = (await readFile(path, "utf-8")).toString();
  } else {
    return { type: "none", reason: `chưa hỗ trợ đọc định dạng ${ext || "không rõ"} (${Math.round(info.size / 1024)} KB)` };
  }
  const truncated = text.length > maxChars;
  return { type: "text", text: truncated ? text.slice(0, maxChars) : text, truncated, note };
}
