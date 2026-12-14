#!/usr/bin/env node
import { qrLogin } from "./login.js";
import { QR_PATH } from "./paths.js";

const cmd = process.argv[2] ?? "serve";
switch (cmd) {
  case "login":
    console.error(`Quét mã QR tại ${QR_PATH} bằng app Zalo trên điện thoại…`);
    await qrLogin();
    console.error("Đăng nhập xong.");
    process.exit(0);
    break;
  case "serve": {
    const { serveMcp } = await import("./server.js");
    await serveMcp();
    break;
  }
  case "daemon": {
    const { serveDaemon } = await import("./server.js");
    await serveDaemon();
    break;
  }
  default:
    console.error(`Dùng: zalo-mcp [serve|daemon|login]`);
    process.exit(1);
}
