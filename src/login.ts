import { writeFile } from "node:fs/promises";
import { LoginQRCallbackEventType, Zalo } from "zca-js";
import { saveCreds } from "./creds.js";
import { QR_PATH, ensureDirs } from "./paths.js";

export type LoginPhase = "idle" | "waiting_scan" | "scanned" | "ok" | "failed";

/** Shared state so a tool call can show the QR now and report progress on later calls. */
export const loginState = {
  phase: "idle" as LoginPhase,
  qrBase64: "",
  scannedBy: "",
  error: "",
};

let running: Promise<void> | null = null;

/** Start (or reuse) a QR login. Resolves when Zalo confirms; credentials are saved by then. */
export function startQrLogin(log: (s: string) => void = (s) => console.error(s)): Promise<void> {
  if (running) return running;
  ensureDirs();
  Object.assign(loginState, { phase: "waiting_scan", qrBase64: "", scannedBy: "", error: "" });
  const zalo = new Zalo({ logging: false });
  running = zalo
    .loginQR({ qrPath: QR_PATH }, (event) => {
      switch (event.type) {
        case LoginQRCallbackEventType.QRCodeGenerated:
          loginState.qrBase64 = event.data.image.replace(/^data:image\/\w+;base64,/, "");
          loginState.phase = "waiting_scan";
          void writeFile(QR_PATH, loginState.qrBase64, "base64").then(() => log(`QR_READY ${QR_PATH}`));
          break;
        case LoginQRCallbackEventType.QRCodeScanned:
          loginState.phase = "scanned";
          loginState.scannedBy = event.data.display_name;
          log(`SCANNED by "${event.data.display_name}" — confirm on the phone`);
          break;
        case LoginQRCallbackEventType.QRCodeExpired:
          log("QR expired, generating a new one");
          event.actions.retry();
          break;
        case LoginQRCallbackEventType.QRCodeDeclined:
          log("Login declined on the phone");
          loginState.phase = "failed";
          loginState.error = "Đã từ chối đăng nhập trên điện thoại";
          event.actions.abort();
          break;
        case LoginQRCallbackEventType.GotLoginInfo:
          saveCreds({ imei: event.data.imei, cookie: event.data.cookie, userAgent: event.data.userAgent });
          loginState.phase = "ok";
          log("LOGIN_OK credentials saved");
          break;
      }
    })
    .then(() => undefined)
    .catch((e) => {
      loginState.phase = "failed";
      loginState.error = e instanceof Error ? e.message : String(e);
    })
    .finally(() => {
      running = null;
    });
  return running;
}

export async function qrLogin(log?: (s: string) => void): Promise<void> {
  await startQrLogin(log);
  if (loginState.phase !== "ok") throw new Error(loginState.error || "Đăng nhập không thành công");
}
