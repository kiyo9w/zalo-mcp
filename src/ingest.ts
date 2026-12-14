import type { GroupMessage, UserMessage } from "zca-js";
import type { MsgKind, NewMessage } from "./db.js";

type AnyMessage = UserMessage | GroupMessage;

const KIND_BY_TYPE: Record<string, MsgKind> = {
  webchat: "text",
  "chat.photo": "image",
  "chat.gif": "image",
  "share.file": "file",
  "chat.video.msg": "video",
  "chat.voice": "voice",
  "chat.sticker": "sticker",
  "chat.recommended": "link",
  "chat.link": "link",
};

function tryParse(s: unknown): Record<string, unknown> {
  if (typeof s !== "string") return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Flatten a zca-js message (live, old_messages or cloud history) into one DB-ready record. */
export function toNewMessage(m: AnyMessage): NewMessage {
  const d = m.data;
  const kind: MsgKind = typeof d.content === "string" ? "text" : (KIND_BY_TYPE[d.msgType] ?? "other");
  let text = "";
  let fileName: string | null = null;
  let fileUrl: string | null = null;

  if (typeof d.content === "string") {
    text = d.content;
  } else {
    const c = d.content as Record<string, unknown>;
    const title = typeof c.title === "string" ? c.title : "";
    const desc = typeof c.description === "string" ? c.description : "";
    const href = typeof c.href === "string" ? c.href : "";
    if (kind === "file") {
      fileName = title || null;
      fileUrl = href || null;
      text = title;
    } else if (kind === "image" || kind === "video" || kind === "voice") {
      fileUrl = href || null;
      text = title || tryParse(desc).title?.toString() || "";
    } else if (kind === "link") {
      fileUrl = href || null;
      text = [title, desc && !desc.startsWith("{") ? desc : "", href].filter(Boolean).join(" — ");
    } else if (kind === "sticker") {
      text = "[sticker]";
    } else {
      text = title || desc || "";
    }
  }

  const quote = d.quote;
  if (quote?.msg) text = `${text}\n  ↪ trả lời "${String(quote.msg).slice(0, 120)}"`.trim();

  const gid = d.msgId && d.msgId !== "0" ? d.msgId : `c${d.cliMsgId}`;
  return {
    chatId: m.threadId,
    chatType: m.type === 1 ? "group" : "user",
    key: gid,
    ts: Number(d.ts) || Date.now(),
    senderId: d.uidFrom,
    senderName: d.dName || null,
    isSelf: m.isSelf,
    kind,
    text,
    fileName,
    fileUrl,
    raw: { msgType: d.msgType, content: d.content },
  };
}

// ---- phone sync (syncMessages) records use numeric message types ----

type SyncedMsg = {
  msgId: string;
  cliMsgId: string;
  uidFrom: string | null;
  ts: number;
  msgType: number;
  content: string;
  meta?: { attachs?: unknown; quote?: { msg?: string } | null };
};

const SYNC_KIND: Record<number, MsgKind> = {
  0: "text", 3: "image", 4: "image", 10: "sticker", 12: "link", 19: "video", 22: "file",
};
/** 15 system notice, 20 group notice, 24 card, 26 poll, 33 deleted notice, 36 recalled: kept as "other" */

function firstAttach(meta: SyncedMsg["meta"]): Record<string, unknown> {
  const a = meta?.attachs as unknown;
  const a0 = Array.isArray(a) ? a[0] : a;
  return a0 && typeof a0 === "object" ? (a0 as Record<string, unknown>) : {};
}

export function syncedToNewMessage(
  chatId: string, chatType: "group" | "user", m: SyncedMsg, selfId: string,
): NewMessage {
  const kind = SYNC_KIND[m.msgType] ?? "other";
  const a = firstAttach(m.meta);
  const title = typeof a.title === "string" ? a.title : "";
  const desc = typeof a.description === "string" ? a.description : "";
  const href = typeof a.href === "string" ? a.href : "";
  let text = typeof m.content === "string" ? m.content : "";
  let fileName: string | null = null;
  let fileUrl: string | null = null;

  if (kind === "file") {
    fileName = title || null;
    fileUrl = href || null;
    text = title;
  } else if (kind === "image" || kind === "video") {
    fileUrl = href || null;
    if (text.startsWith("{")) text = String(tryParse(text).title ?? "");
  } else if (kind === "link") {
    fileUrl = href || null;
    text = [title, desc, href].filter(Boolean).join(" — ");
  } else if (kind === "sticker") {
    text = "[sticker]";
  } else if (kind === "other") {
    text = text || title || "";
    if (text.startsWith("{")) text = "";
  }

  const quote = m.meta?.quote;
  if (quote && typeof quote === "object" && quote.msg) text = `${text}\n  ↪ trả lời "${String(quote.msg).slice(0, 120)}"`.trim();

  const key = m.msgId && m.msgId !== "0" ? m.msgId : `c${m.cliMsgId}`;
  const sender = m.uidFrom ?? "";
  return {
    chatId, chatType, key, ts: Number(m.ts), senderId: sender, senderName: null,
    isSelf: sender !== "" && sender === selfId, kind, text, fileName, fileUrl,
    raw: { msgType: m.msgType, attach: kind === "file" || kind === "link" ? a : undefined },
  };
}
